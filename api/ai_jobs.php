<?php
// =============================================================================
// api/ai_jobs.php — coda di lavori del server AI condiviso
// =============================================================================
// _doc/arch-server-ai-spark.md §2. Due facce:
//
// UTENTE (sessione, oppure token personale Bearer rat_… per i programmi; abilitazione 'ai_server';
//         ospiti SSO esclusi)
//   POST action=submit   class, kind, model, params (JSON)  → {job_id}
//   GET  action=status   id                                 → stato, testo parziale, risultato
//   GET  action=statuses ids=1,2,3                          → stato di più lavori (risultato se conclusi)
//   POST action=forget   ids:[…]                            → cancella subito il contenuto di lavori conclusi
//   GET  action=list                                        → ultimi lavori propri
//   GET  action=last     model                              → ultimo lavoro proprio con quel modello (o null)
//   POST action=cancel   id                                 → annulla (in coda o in corso)
//   GET  action=workers                                     → lavoratori attivi, modelli, posti (slots, batch_slots)
//   GET  action=limits                                      → tetto batch dell'utente (batch_parallel) e lavori in corso
//   POST action=upload_input&name=x.png  (corpo = file)     → {file_id}  immagine di ingresso di un flusso ComfyUI
//   submit con kind 'comfy': params {flow, values:{key: testo|numero}, files:{key: file_id}}  (§15)
//   submit con worker:       solo quella macchina (fra quelle ammesse dalle offerte, se il tipo le usa)
//   submit con kind 'proc':  params {procedure, values:{key: valore}, files:{key: file_id}} (§20): classe batch,
//        ingressi controllati con procedure.json, solo macchine che offrono la procedura all'utente;
//        i file si caricano prima con action=upload_input&kind=file&name=…
//   Lo streaming della risposta è in api/stream/ai_job.php (cartella con web.config proprio).
//
// LAVORATORE (intestazioni X-AI-Worker + Authorization: Bearer <token>, cfg/cfg_ai_workers.php;
//             corpo JSON; nessuna sessione)
//   POST action=claim     {classes, kinds, models, info}    → {job|null}  (long polling)
//                                                             in pausa (§16): {job: null, pause: secondi da aspettare}
//   POST action=update    {job_id, partial?, partial_think?, progress?, message?} → {cancelled}
//   POST action=complete  {job_id, result, partial?, partial_think?, metrics}
//   POST action=fail      {job_id, message, metrics?}
//   POST action=flows     {}                                → flussi ComfyUI attivi {name, version, requires}
//   POST action=input_file {job_id, file_id}                → il file di ingresso (binario)
//   POST action=output_chunk&job_id&key&kind&name[&file_id][&final=1]  (corpo = pezzo di file) → {file_id}
//
// Registro: ogni lavoro concluso → ai_calls (onere computazionale); ogni lavoro creato →
// activity_log ('ai:submit'). Tabelle: install/upgrade/2026-12-11_ai_server.sql
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$isWorker = isset($_SERVER['HTTP_X_AI_WORKER']);
// token personale di un programma (Bearer rat_…): niente sessione, vedi ai_token_user()
$isToken  = str_starts_with((string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''), 'Bearer rat_');
if (!$isWorker && !$isToken && session_status() === PHP_SESSION_NONE) session_start();

require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/visibility.php';    // ra_session_user_ok
require_once __DIR__ . '/app_catalog.php';   // user_caps, user_has_perm
require_once __DIR__ . '/ai_common.php';
require_once __DIR__ . '/ai_offers_lib.php';
require_once __DIR__ . '/ai_tools_lib.php';    // procedure certificate: catalogo e procedure.json (§20)

$cfg = ai_cfg();
if (!$cfg) ai_json_err(t('ai.err.unavailable'), 503);

// la sessione serve solo a sapere chi è l'utente: liberarla subito
if (!$isWorker) session_write_close();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/log_tool.php';

$isPost = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';
$ctype  = (string)($_SERVER['CONTENT_TYPE'] ?? '');
$maxB   = (int)($cfg['max_params_bytes'] ?? 4194304);
// caricamenti di file (§15): il corpo è il file, letto a pezzi dall'azione stessa
$binary = in_array((string)($_GET['action'] ?? ''), ['upload_input', 'output_chunk'], true);
$raw    = ($isPost && !$binary) ? (string)file_get_contents('php://input') : '';
if (strlen($raw) > $maxB + 65536) ai_json_err(t('ai.err.too_big'), 413);
$in = str_contains($ctype, 'application/json') ? (json_decode($raw, true) ?: []) : ($isPost ? $_POST : []);
$action = (string)($_GET['action'] ?? $in['action'] ?? '');

// ═════════════════════════════════════════════════════════════════════════════
// LAVORATORE
// ═════════════════════════════════════════════════════════════════════════════
if ($isWorker) {
  [$wName, $wCfg] = ai_require_worker($cfg);
  if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);

  // pausa per aggiornamento (§16): niente long polling; i lavori in corso continuano (update, complete…)
  $pauseLeft = ai_queue_pause_left($cfg);
  if ($pauseLeft > 0) {
    if ($action === 'claim') {
      ai_queue_pause_touch($cfg);   // solo le richieste lunghe contano per il «via libera» della finestra
      $pdo->prepare("UPDATE ai_workers SET last_seen_at = NOW(3) WHERE worker = ?")->execute([$wName]);
      sleep(1);   // i worker senza la pausa (versioni vecchie) non ripetono la richiesta a raffica
      ai_json_ok(['job' => null, 'pause' => min(AI_PAUSE_WORKER_WAIT, $pauseLeft)]);
    }
  }

  // un lavoratore occupato non chiede lavori (claim) ma manda update: anche questi lo tengono "visto",
  // altrimenti dopo worker_timeout_s risulterebbe spento mentre lavora (al più una scrittura ogni 10 s)
  if ($action !== 'claim') {
    $pdo->prepare("UPDATE ai_workers SET last_seen_at = NOW(3)
                   WHERE worker = ? AND last_seen_at < NOW(3) - INTERVAL 10 SECOND")->execute([$wName]);
  }

  /** Lavoro in corso di questo lavoratore (o esce con 404). */
  $ownJob = function (int $id) use ($pdo, $wName): array {
    $st = $pdo->prepare("SELECT job_id, user_id, job_class, kind, model, status, worker,
                                TIMESTAMPDIFF(MICROSECOND, created_at, started_at) DIV 1000 AS queue_ms
                         FROM ai_jobs WHERE job_id = ? AND worker = ?");
    $st->execute([$id, $wName]);
    $j = $st->fetch(PDO::FETCH_ASSOC);
    if (!$j) ai_json_err(t('ai.err.not_found'), 404);
    return $j;
  };

  /** Riga di ai_calls per un lavoro concluso. */
  $logCall = function (array $j, string $outcome, array $m) use ($pdo, $wName): void {
    $int = fn($k) => isset($m[$k]) && is_numeric($m[$k]) ? (int)$m[$k] : null;
    $known = ['prompt_tokens', 'prompt_cached', 'output_tokens', 'load_ms', 'prompt_ms', 'gen_ms', 'total_ms'];
    $extra = array_diff_key($m, array_flip($known));
    $pdo->prepare("INSERT INTO ai_calls (job_id, user_id, worker, job_class, kind, model, outcome,
                     prompt_tokens, prompt_cached, output_tokens, queue_ms, load_ms, prompt_ms, gen_ms, total_ms, detail)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        ->execute([(int)$j['job_id'], (int)$j['user_id'], $wName, $j['job_class'], $j['kind'], $j['model'], $outcome,
                   $int('prompt_tokens'), $int('prompt_cached'), $int('output_tokens'),
                   $j['queue_ms'] !== null ? (int)$j['queue_ms'] : null,
                   $int('load_ms'), $int('prompt_ms'), $int('gen_ms'), $int('total_ms'),
                   $extra ? json_encode($extra, JSON_UNESCAPED_UNICODE) : null]);
  };

  $str = fn($v, int $max) => is_string($v) ? substr($v, 0, $max) : null;

  switch ($action) {

    case 'claim': {
      // classi: quelle dichiarate, entro quelle permesse dalla configurazione
      $allowed = array_values(array_intersect(AI_CLASSES, (array)($wCfg['classes'] ?? [])));
      $classes = array_values(array_intersect($allowed, (array)($in['classes'] ?? $allowed)));
      $kinds   = array_values(array_intersect(AI_KINDS, (array)($in['kinds'] ?? [])));
      $models  = is_array($in['models'] ?? null) ? $in['models'] : [];
      $mNames  = ai_model_names($models);
      $info    = is_array($in['info'] ?? null) ? $in['info'] : [];

      $pdo->prepare("INSERT INTO ai_workers (worker, classes, kinds, models, info, last_seen_at)
                     VALUES (?,?,?,?,?, NOW(3))
                     ON DUPLICATE KEY UPDATE classes = VALUES(classes), kinds = VALUES(kinds),
                       models = VALUES(models), info = VALUES(info), last_seen_at = NOW(3)")
          ->execute([$wName, implode(',', $classes), implode(',', $kinds),
                     json_encode($models, JSON_UNESCAPED_UNICODE), json_encode($info, JSON_UNESCAPED_UNICODE)]);

      if (!$classes || !$kinds) ai_json_ok(['job' => null]);

      // macchina in pausa dal proprietario (2026-12-30): resta in linea e finisce i lavori presi, ma non ne
      // prende di nuovi; si aspetta come un long polling vuoto, per non ricevere richieste a raffica
      $pz = $pdo->prepare("SELECT paused FROM ai_machines WHERE worker = ?");
      $pz->execute([$wName]);
      if ((int)$pz->fetchColumn() === 1) {
        session_write_close();
        sleep(max(1, min(20, (int)($cfg['claim_wait_s'] ?? 20))));
        ai_json_ok(['job' => null, 'paused' => true]);
      }

      // lavori rimasti "running" di un lavoratore caduto: di nuovo in coda (o errore dopo troppi tentativi)
      $pdo->prepare("UPDATE ai_jobs
                     SET status = IF(attempts >= ?, 'error', 'queued'),
                         message = IF(attempts >= ?, 'worker lost', ''), worker = NULL,
                         finished_at = IF(attempts >= ?, NOW(3), NULL)
                     WHERE status = 'running' AND heartbeat_at < NOW(3) - INTERVAL IF(kind = 'proc', ?, ?) SECOND")
          ->execute([(int)$cfg['max_attempts'], (int)$cfg['max_attempts'], (int)$cfg['max_attempts'],
                     // procedure (2026-12-31): lavori di ore, un'interruzione di rete passeggera non le rimette in coda
                     (int)($cfg['proc_stale_s'] ?? 1200), (int)($cfg['job_stale_s'] ?? 90)]);

      // privacy (_doc/arch-server-ai-spark.md §9): la coda trasporta i contenuti, non li conserva.
      // Domanda, risposta, ragionamento e risultato si svuotano poco dopo la fine (tempo per la
      // ripresa dello streaming); le righe spariscono dopo qualche giorno. Le misure restano in ai_calls.
      // realtime: pochi minuti; batch: più a lungo (l'utente può non essere davanti alla pagina),
      // salvo che lo faccia dimenticare prima (action=forget, nodo AI/Job/Status)
      $purge = $pdo->prepare("UPDATE ai_jobs SET params = '{}', partial = NULL, partial_think = NULL, result = NULL
                     WHERE status IN ('done','error','cancelled') AND job_class = ? AND finished_at < NOW(3) - INTERVAL ? SECOND
                       AND (params <> '{}' OR partial IS NOT NULL OR partial_think IS NOT NULL OR result IS NOT NULL)");
      $purge->execute(['realtime', max(60, (int)($cfg['content_retention_s'] ?? 600))]);
      $purge->execute(['batch',    max(60, (int)($cfg['batch_content_retention_s'] ?? 604800))]);
      $pdo->prepare("DELETE FROM ai_jobs WHERE status IN ('done','error','cancelled')
                       AND finished_at < NOW(3) - INTERVAL ? DAY")
          ->execute([max(1, (int)($cfg['job_retention_days'] ?? 7))]);
      try { ai_files_housekeeping($pdo, $cfg); }   // file scaduti, e-mail di scadenza (§15)
      catch (Throwable $e) { error_log('ai_files_housekeeping: ' . $e->getMessage()); }

      // il lavoratore preferisce lo stesso tipo dell'ultimo lavoro (Ollama ↔ ComfyUI: cambiare costa memoria)
      $prefer = in_array($in['prefer_kind'] ?? '', AI_KINDS, true) ? (string)$in['prefer_kind'] : '';

      $ph = fn(array $a) => implode(',', array_fill(0, count($a), '?'));
      $take  = $pdo->prepare("UPDATE ai_jobs SET status = 'running', worker = ?, started_at = NOW(3),
                                heartbeat_at = NOW(3), attempts = attempts + 1, message = ''
                              WHERE job_id = ? AND status = 'queued'");
      $untake = $pdo->prepare("UPDATE ai_jobs SET status = 'queued', worker = NULL, started_at = NULL,
                                 attempts = GREATEST(attempts - 1, 0) WHERE job_id = ? AND status = 'running'");
      // limiti dei lavori batch (_doc/arch-server-ai-spark.md §3):
      //   batch_slots del lavoratore — posti che può dare al batch (il resto resta al realtime)
      //   ai_batch_cap() per utente   — lavori batch in esecuzione insieme, su tutte le macchine
      $wBatchSlots = isset($wCfg['batch_slots']) ? max(0, (int)$wCfg['batch_slots']) : null;
      $runWorker = $pdo->prepare("SELECT COUNT(*) FROM ai_jobs WHERE status = 'running' AND job_class = 'batch' AND worker = ?");
      $runUsers  = $pdo->prepare("SELECT user_id, COUNT(*) FROM ai_jobs WHERE status = 'running' AND job_class = 'batch' GROUP BY user_id");

      $wait = max(0, min(25, (int)($cfg['claim_wait_s'] ?? 20)));
      @set_time_limit($wait + 30);
      ignore_user_abort(false);
      $deadline = microtime(true) + $wait;
      do {
        if (ai_queue_pause_left($cfg) > 0) ai_json_ok(['job' => null, 'pause' => AI_PAUSE_WORKER_WAIT]);   // pausa arrivata durante l'attesa
        $cls = $classes;
        if ($wBatchSlots !== null && in_array('batch', $cls, true)) {
          $runWorker->execute([$wName]);
          if ((int)$runWorker->fetchColumn() >= $wBatchSlots) $cls = array_values(array_diff($cls, ['batch']));
        }
        $full = [];   // utenti al loro tetto batch
        if (in_array('batch', $cls, true)) {
          $runUsers->execute();
          foreach ($runUsers->fetchAll(PDO::FETCH_NUM) as [$u, $n]) {
            if ((int)$n >= ai_batch_cap($pdo, $cfg, (int)$u)) $full[] = (int)$u;
          }
        }
        $ids = [];
        if ($cls) {
          $sqlPick = "SELECT job_id FROM ai_jobs
                      WHERE status = 'queued' AND job_class IN (" . $ph($cls) . ")
                        AND kind IN (" . $ph($kinds) . ")"
                   . ($mNames ? " AND (model = '' OR model IN (" . $ph($mNames) . "))" : " AND model = ''")
                   . ($full ? " AND NOT (job_class = 'batch' AND user_id IN (" . $ph($full) . "))" : "")
                   . " AND (workers_ok IS NULL OR FIND_IN_SET(?, workers_ok))"     // vincoli di chi ha lanciato (solo i miei, macchina scelta)
                   . " AND " . AI_LIVE_OFFER_SQL                                      // offerta del proprietario ADESSO (§20.4, 2026-12-31)
                   . " ORDER BY job_class = 'realtime' DESC" . ($prefer ? ", kind = ? DESC" : "") . ", job_id LIMIT 20";
          $pick = $pdo->prepare($sqlPick);
          $pick->execute(array_merge($cls, $kinds, $mNames, $full, [$wName, $wName], $prefer ? [$prefer] : []));
          $ids = $pick->fetchAll(PDO::FETCH_COLUMN);
        }
        foreach ($ids as $id) {
          $take->execute([$wName, (int)$id]);
          if ($take->rowCount() !== 1) continue;
          $st = $pdo->prepare("SELECT job_id, user_id, job_class, kind, model, params, attempts FROM ai_jobs WHERE job_id = ?");
          $st->execute([(int)$id]);
          $job = $st->fetch(PDO::FETCH_ASSOC);
          if ($job['job_class'] === 'batch') {
            // due prese quasi insieme possono superare i limiti: si ricontrolla e, se serve, si rimette in coda
            $runWorker->execute([$wName]);
            $overW = $wBatchSlots !== null && (int)$runWorker->fetchColumn() > $wBatchSlots;
            $cu = $pdo->prepare("SELECT COUNT(*) FROM ai_jobs WHERE status = 'running' AND job_class = 'batch' AND user_id = ?");
            $cu->execute([(int)$job['user_id']]);
            if ($overW || (int)$cu->fetchColumn() > ai_batch_cap($pdo, $cfg, (int)$job['user_id'])) {
              $untake->execute([(int)$id]);
              break;
            }
          }
          $job['params'] = json_decode((string)$job['params'], true) ?: [];
          // procedure (2026-12-31): i modelli di Ollama scelti devono essere su questa macchina, altrimenti lo lascia
          // a un'altra (prima si toglievano all'invio le macchine in linea senza il modello: l'elenco restava fisso)
          $need = is_array($job['params']['ollama'] ?? null) ? $job['params']['ollama'] : [];
          $miss = array_filter($need, fn($m) => !in_array($m, $mNames, true) && !in_array($m . ':latest', $mNames, true));
          if ($miss) { $untake->execute([(int)$id]); continue; }
          // fallito prima su questa macchina (2027-01-01): lo lascia a un'altra
          if (in_array($wName, (array)($job['params']['failed_on'] ?? []), true)) { $untake->execute([(int)$id]); continue; }
          ai_json_ok(['job' => $job]);
        }
        if (microtime(true) >= $deadline) break;
        usleep(1000000);
      } while (true);
      ai_json_ok(['job' => null]);
    }

    case 'update': {
      $j = $ownJob((int)($in['job_id'] ?? 0));
      if ($j['status'] !== 'running') ai_json_ok(['cancelled' => true, 'status' => $j['status']]);
      $sets = ['heartbeat_at = NOW(3)']; $vals = [];
      foreach (['partial' => $maxB, 'partial_think' => $maxB, 'message' => 1000] as $f => $max) {
        if (array_key_exists($f, $in)) { $sets[] = "$f = ?"; $vals[] = $str($in[$f], $max) ?? ''; }
      }
      if (isset($in['progress']) && is_numeric($in['progress'])) { $sets[] = 'progress = ?'; $vals[] = max(0, min(100, (int)$in['progress'])); }
      $vals[] = (int)$j['job_id'];
      $pdo->prepare("UPDATE ai_jobs SET " . implode(', ', $sets) . " WHERE job_id = ? AND status = 'running'")->execute($vals);
      ai_json_ok(['cancelled' => false]);
    }

    case 'complete':
    case 'fail': {
      $j = $ownJob((int)($in['job_id'] ?? 0));
      $metrics = is_array($in['metrics'] ?? null) ? $in['metrics'] : [];
      if ($j['status'] === 'running') {
        if ($action === 'complete') {
          $res = $in['result'] ?? null;
          if (in_array($j['kind'], ['comfy', 'proc'], true) && is_array($res['outputs'] ?? null)) {
            // uscite su file: solo file di questo lavoro, completi; il client riceve l'URL
            $fq = $pdo->prepare("SELECT token, name FROM ai_files WHERE file_id = ? AND job_id = ? AND role = 'output' AND complete = 1");
            foreach ($res['outputs'] as $k => $o) {
              if (!is_array($o) || !isset($o['file_id'])) continue;
              $fq->execute([(int)$o['file_id'], (int)$j['job_id']]);
              $f = $fq->fetch(PDO::FETCH_ASSOC);
              $res['outputs'][$k] = $f ? array_merge($o, ['name' => $f['name'], 'url' => ai_file_url($f['token'], $f['name'])])
                                       : ['kind' => $o['kind'] ?? '', 'error' => 'file missing'];
            }
          }
          $result = json_encode($res, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
          $sets = "status = 'done', progress = 100, result = ?, finished_at = NOW(3), heartbeat_at = NOW(3)";
          $vals = [$result];
          foreach (['partial', 'partial_think'] as $f) {
            if (array_key_exists($f, $in)) { $sets .= ", $f = ?"; $vals[] = $str($in[$f], $maxB) ?? ''; }
          }
        } else {
          $sets = "status = 'error', message = ?, finished_at = NOW(3)";
          $vals = [$str($in['message'] ?? 'error', 1000) ?? 'error'];
          // procedure (2027-01-01): un lavoro fallito su una macchina torna in coda per UN'ALTRA macchina (fino a
          // proc_retry_other volte, di serie 1), se un'altra lo può prendere; la macchina che ha fallito va in
          // params.failed_on e non lo riprende (controllo alla presa). Un errore dei dati fallirà anche altrove:
          // allora resta in errore come prima.
          if ($j['kind'] === 'proc') {
            $retry = ai_proc_retry_other($pdo, $cfg, (int)$j['job_id'], $wName, (string)$vals[0]);
            if ($retry !== null) {
              $sets = "status = 'queued', worker = NULL, started_at = NULL, heartbeat_at = NULL, progress = 0, params = ?, message = ?";
              $vals = [$retry['params'], mb_substr($retry['message'], 0, 1000)];
            }
          }
        }
        $vals[] = (int)$j['job_id'];
        $pdo->prepare("UPDATE ai_jobs SET $sets WHERE job_id = ? AND status = 'running'")->execute($vals);
        $outcome = $action === 'complete' ? 'done' : 'error';   // anche se torna in coda: in ai_calls resta il fallimento su questa macchina
        // procedura con "merge" (2026-12-31, procedura Lettore): risultati aggiunti al file indicato, a nome di chi
        // ha lanciato il lavoro; un errore non cambia l'esito del lavoro (il file resta fra i risultati)
        if ($action === 'complete' && $j['kind'] === 'proc') {
          try {
            $msg = ai_proc_merge($pdo, $cfg, (int)$j['job_id'], (int)$j['user_id'], is_array($res) ? $res : []);
          } catch (Throwable $e) {
            error_log('[ai_jobs] aggiunta dei risultati del lavoro ' . $j['job_id'] . ': ' . $e->getMessage());
            $msg = t('ai.msg.merge_failed', ['msg' => $e->getMessage()]);
          }
          if ($msg !== null) $pdo->prepare("UPDATE ai_jobs SET message = ? WHERE job_id = ?")->execute([mb_substr($msg, 0, 1000), (int)$j['job_id']]);
        }
      } else {
        $outcome = $j['status'] === 'cancelled' ? 'cancelled' : $j['status'];
      }
      if (in_array($outcome, AI_FINAL, true)) $logCall($j, $outcome, $metrics);
      // lotto di un gruppo (§20.10): stato del gruppo e, con l'ultimo lotto, unione dei risultati
      $gq = $pdo->prepare("SELECT group_id FROM ai_jobs WHERE job_id = ?");
      $gq->execute([(int)$j['job_id']]);
      if (($gid = (int)$gq->fetchColumn()) > 0) {
        try { ai_group_refresh($pdo, $cfg, $gid); } catch (Throwable $e) { error_log('[ai_jobs] gruppo ' . $gid . ': ' . $e->getMessage()); }
      }
      ai_json_ok(['status' => $outcome]);
    }

    case 'flows': {
      // flussi ComfyUI attivi con i requisiti: il lavoratore dichiara (modelli comfy:<nome>) quelli che sa eseguire
      $out = [];
      foreach ($pdo->query("SELECT name, version, requires FROM ai_flows WHERE enabled = 1 ORDER BY name")->fetchAll(PDO::FETCH_ASSOC) as $f) {
        $out[] = ['name' => $f['name'], 'version' => (int)$f['version'], 'requires' => json_decode((string)$f['requires'], true) ?: []];
      }
      ai_json_ok($out);
    }

    case 'input_file': {
      $j = $ownJob((int)($in['job_id'] ?? 0));
      $st = $pdo->prepare("SELECT path, name FROM ai_files WHERE file_id = ? AND job_id = ? AND role = 'input' AND complete = 1");
      $st->execute([(int)($in['file_id'] ?? 0), (int)$j['job_id']]);
      $f = $st->fetch(PDO::FETCH_ASSOC);
      $p = $f ? ai_files_dir($cfg) . '/' . $f['path'] : '';
      if (!$f || !is_file($p)) ai_json_err(t('ai.err.not_found'), 404);
      header('Content-Type: application/octet-stream');
      header('Content-Length: ' . filesize($p));
      readfile($p);
      exit;
    }

    case 'input_model': {
      // file di un modello della piattaforma dato alla procedura (params.models, 2026-12-31): solo al worker del
      // lavoro, solo mentre lavora, solo i modelli scritti nei parametri; a pezzi con Range (PDF grandi)
      $j = $ownJob((int)($in['job_id'] ?? 0));
      if ($j['status'] !== 'running') ai_json_err(t('ai.err.not_found'), 404);
      $st = $pdo->prepare("SELECT params FROM ai_jobs WHERE job_id = ?");
      $st->execute([(int)$j['job_id']]);
      $pp = json_decode((string)$st->fetchColumn(), true) ?: [];
      $want = (string)($in['key'] ?? '');
      $mm = null;
      foreach ((array)($pp['models'] ?? []) as $x) if (is_array($x) && ($x['key'] ?? '') === $want) $mm = $x;
      if (!$mm) ai_json_err(t('ai.err.not_found'), 404);
      require_once __DIR__ . '/sqlite_lib.php';
      $f = sqt_model_path($pdo, (int)$mm['mod_id'], (int)$mm['wp_id']);
      if (!$f || !is_file($f['fs'])) ai_json_err(t('ai.err.not_found'), 404);
      $size = (float)filesize($f['fs']);                       // float: PHP a 32 bit
      $from = max(0.0, (float)($in['offset'] ?? 0));
      $len = min(max(1.0, (float)($in['length'] ?? 8388608)), 33554432.0, max(0.0, $size - $from));
      $h = fopen($f['fs'], 'rb');
      if (!$h) ai_json_err(t('ai.err.not_found'), 404);
      if ($from > 0) fseek($h, (int)$from);                    // pezzi sotto 2 GB per volta
      header('Content-Type: application/octet-stream');
      header('X-File-Size: ' . sprintf('%.0f', $size));
      header('Content-Length: ' . sprintf('%.0f', $len));
      $left = $len;
      while ($left > 0 && !feof($h)) {
        $buf = fread($h, (int)min(1048576, $left));
        if ($buf === false || $buf === '') break;
        echo $buf;
        $left -= strlen($buf);
      }
      fclose($h);
      $pdo->prepare("UPDATE ai_jobs SET heartbeat_at = NOW(3) WHERE job_id = ?")->execute([(int)$j['job_id']]);
      exit;
    }

    case 'output_chunk': {
      // un risultato su file, a pezzi (il limite di PHP sul corpo vale per ogni pezzo, non per il file)
      $j = $ownJob((int)($_GET['job_id'] ?? 0));
      if ($j['status'] !== 'running') ai_json_ok(['cancelled' => true]);
      // limite sotto 2^31: con PHP a 32 bit (Aruba) 2147483648 non è un intero e il controllo rifiuterebbe tutto
      $maxOut = (int)($cfg['max_output_bytes'] ?? 2000000000);
      if ($maxOut <= 0 || $maxOut > 2000000000) $maxOut = 2000000000;
      $fid = (int)($_GET['file_id'] ?? 0);
      if ($fid === 0) {
        $ttl = max(1, (int)($cfg['files_retention_days'] ?? 7)) * 86400;
        [$fid, , $path] = ai_file_new($pdo, $cfg, (int)$j['user_id'], (int)$j['job_id'], 'output',
                                      (string)($_GET['key'] ?? ''), (string)($_GET['kind'] ?? ''), (string)($_GET['name'] ?? 'output.bin'), $ttl);
      } else {
        $st = $pdo->prepare("SELECT path FROM ai_files WHERE file_id = ? AND job_id = ? AND role = 'output' AND complete = 0");
        $st->execute([$fid, (int)$j['job_id']]);
        $rel = $st->fetchColumn();
        if ($rel === false) ai_json_err(t('ai.err.not_found'), 404);
        $path = ai_files_dir($cfg) . '/' . $rel;
      }
      $src = fopen('php://input', 'rb');
      $dst = fopen($path, 'ab');
      if (!$src || !$dst) ai_json_err(t('ai.err.files_dir'), 500);
      stream_copy_to_stream($src, $dst);
      fclose($src); fclose($dst);
      clearstatcache(true, $path);
      $size = (int)filesize($path);
      if ($size > $maxOut) { @unlink($path); ai_json_err(t('ai.err.too_big'), 413); }
      $pdo->prepare("UPDATE ai_files SET size = ?, complete = ? WHERE file_id = ?")
          ->execute([$size, !empty($_GET['final']) ? 1 : 0, $fid]);
      $pdo->prepare("UPDATE ai_jobs SET heartbeat_at = NOW(3) WHERE job_id = ?")->execute([(int)$j['job_id']]);
      ai_json_ok(['file_id' => $fid, 'size' => $size]);
    }
  }
  ai_json_err(t('ai.err.unknown_action', ['action' => $action]));
}

// ═════════════════════════════════════════════════════════════════════════════
// UTENTE
// ═════════════════════════════════════════════════════════════════════════════
$uid = ai_require_user($pdo);

switch ($action) {

  case 'upload_input': {
    // immagine di ingresso di un flusso ComfyUI, o file di una procedura (&kind=file): tenuto finché il
    // lavoro finisce (al più un giorno prima dell'invio; una procedura lo allunga a 7 giorni, §20.4)
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $maxIn = (int)($cfg['max_input_bytes'] ?? 104857600);
    $len = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($len <= 0) ai_json_err(t('ai.err.empty_file'));
    if ($len > $maxIn) ai_json_err(t('ai.err.too_big'), 413);
    $fKind = ($_GET['kind'] ?? '') === 'file' ? 'file' : 'image';
    [$fid, , $path] = ai_file_new($pdo, $cfg, $uid, null, 'input', '', $fKind,
                                  (string)($_GET['name'] ?? ($fKind === 'file' ? 'input.bin' : 'input.png')), 86400);
    $src = fopen('php://input', 'rb'); $dst = fopen($path, 'wb');
    if (!$src || !$dst) ai_json_err(t('ai.err.files_dir'), 500);
    $size = stream_copy_to_stream($src, $dst, $maxIn + 1);
    fclose($src); fclose($dst);
    if ($size <= 0 || $size > $maxIn) { @unlink($path); ai_json_err(t('ai.err.too_big'), 413); }
    $pdo->prepare("UPDATE ai_files SET size = ?, complete = 1 WHERE file_id = ?")->execute([$size, $fid]);
    ai_json_ok(['file_id' => $fid]);
  }

  case 'submit': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $class = (string)($in['class'] ?? 'realtime');
    $kind  = (string)($in['kind'] ?? '');
    $model = trim((string)($in['model'] ?? ''));
    $params = $in['params'] ?? null;
    if (is_string($params)) $params = json_decode($params, true);
    if (!in_array($class, AI_CLASSES, true)) ai_json_err(t('ai.err.bad_class', ['class' => $class, 'valid' => implode(', ', AI_CLASSES)]));
    if (!in_array($kind, AI_KINDS, true))    ai_json_err(t('ai.err.bad_kind',  ['kind' => $kind,  'valid' => implode(', ', AI_KINDS)]));
    $inFiles = [];
    $workersOk = null;   // vincoli di chi lancia salvati nel lavoro (solo i miei, macchina scelta); null = nessuno
    $offerOk = null;     // macchine che offrono ADESSO la procedura o il flusso: solo per i controlli dell'invio;
                         // alla presa il server ricontrolla le offerte (AI_LIVE_OFFER_SQL), così accenderle o
                         // spegnerle vale anche per i lavori già in coda (2026-12-31)
    $waitOk = false;     // procedura con "wait": resta in coda anche se nessuna macchina adatta è accesa
    $split = null;       // procedura con "split": un lavoro per lotto (§20.10)
    if ($kind === 'comfy') {
      // solo flussi forniti da ReseArch (ai_flows): il server compone il flusso con i valori dati
      if (!is_array($params)) ai_json_err(t('ai.err.params_object'));
      $flow = ai_flow_by_name($pdo, (string)($params['flow'] ?? ''));
      if (!$flow) ai_json_err(t('ai.err.flow_unknown', ['flow' => (string)($params['flow'] ?? '')]), 404);
      $prompt = $flow['prompt'];
      $values = is_array($params['values'] ?? null) ? $params['values'] : [];
      $fileIn = is_array($params['files'] ?? null) ? $params['files'] : [];
      $images = [];
      $fq = $pdo->prepare("SELECT file_id, name FROM ai_files WHERE file_id = ? AND user_id = ? AND role = 'input' AND complete = 1 AND job_id IS NULL");
      foreach ($flow['inputs'] as $inp) {
        $k = $inp['key']; $n = $inp['node'];
        if (!isset($prompt[$n]['inputs'])) continue;
        if ($inp['kind'] === 'image') {
          if (!isset($fileIn[$k])) continue;                       // resta l'immagine di prova del flusso
          $fq->execute([(int)$fileIn[$k], $uid]);
          $f = $fq->fetch(PDO::FETCH_ASSOC);
          if (!$f) ai_json_err(t('ai.err.input_file', ['key' => $k]));
          $images[] = ['node' => $n, 'file_id' => (int)$f['file_id'], 'name' => $f['name']];
          $inFiles[] = (int)$f['file_id'];
        } elseif (array_key_exists($k, $values) && $values[$k] !== null) {
          if ($inp['kind'] === 'number') {
            if (!is_numeric($values[$k])) ai_json_err(t('ai.err.not_number', ['key' => $k]));
            $prompt[$n]['inputs']['value'] = $values[$k] + 0;
          } else {
            $prompt[$n]['inputs']['value'] = (string)$values[$k];
          }
        }
      }
      $model  = 'comfy:' . $flow['name'];
      $params = ['flow' => $flow['name'], 'version' => (int)$flow['version'], 'prompt' => $prompt,
                 'images' => $images, 'outputs' => $flow['outputs']];
      // solo le macchine il cui proprietario offre il flusso a questo utente (§20.3)
      $offerOk = ai_offer_workers($pdo, $uid, 'comfy', $flow['name']);
      if (!$offerOk) ai_json_err(t('ai.err.no_offer', ['name' => $flow['name']]), 403);
    } elseif ($kind === 'proc') {
      // procedura certificata del catalogo (§20): valori e file controllati con il suo procedure.json
      if (!is_array($params)) ai_json_err(t('ai.err.params_object'));
      $pid = (string)($params['procedure'] ?? '');
      $pkg = ai_tools_by_id()[$pid] ?? null;
      $mf  = ($pkg && ($pkg['target'] ?? '') === 'procedure') ? ai_procedure_manifest($pkg, (string)realpath(__DIR__ . '/..')) : null;
      if (!$mf) ai_json_err(t('ai.err.proc_unknown', ['name' => $pid]), 404);
      // (2026-12-31) items: un lavoro per elemento, con values + {item_key: elemento}, nello stesso gruppo (§20.11);
      // ogni elemento passa gli stessi controlli e la stessa preparazione di un lancio singolo
      $valuesIn = is_array($params['values'] ?? null) ? $params['values'] : [];
      $filesIn  = is_array($params['files'] ?? null) ? $params['files'] : [];
      $itemsIn  = $params['items'] ?? null;
      $itemKey  = (string)($params['item_key'] ?? '');
      $itemList = [null];
      if ($itemsIn !== null) {
        if (!is_array($itemsIn) || !array_is_list($itemsIn) || !$itemsIn) ai_json_err(t('ai.err.items_list'));
        if (count($itemsIn) > 200) ai_json_err(t('ai.err.items_many', ['n' => 200]));
        if (!preg_match('/^[A-Za-z0-9_]{1,40}$/', $itemKey)) ai_json_err(t('ai.err.items_key'));
        if ($filesIn) ai_json_err(t('ai.err.items_files'));
        $itemList = $itemsIn;
      }
      $variants = [];
      foreach ($itemList as $ii => $item) {
      $vals = $valuesIn;
      if ($itemsIn !== null) $vals[$itemKey] = $item;
      [$clean, $files, $inFiles, $ollamaModels, $platModels, $onlyMine] = ai_proc_check_inputs($pdo, $uid, $mf, $vals, $filesIn);
      $class  = 'batch';                      // lavori lunghi: classe batch (risultati tenuti 7 giorni)
      $model  = 'proc:' . $pid;
      if ($ii === 0) {                        // macchine ammesse: le stesse per tutti gli elementi
      $offerOk = ai_offer_workers($pdo, $uid, 'proc', $pid);
      if (!$offerOk) ai_json_err(t('ai.err.no_offer', ['name' => (string)($pkg['name'] ?? $pid)]), 403);
      // «solo i miei server» (2026-12-31): le macchine di cui l'utente è proprietario, salvate nel lavoro come vincolo
      if ($onlyMine) {
        $om = $pdo->prepare("SELECT worker FROM ai_machines WHERE owner_user_id = ?");
        $om->execute([$uid]);
        $workersOk = $om->fetchAll(PDO::FETCH_COLUMN);
        $offerOk = array_values(array_intersect($offerOk, $workersOk));
        if (!$offerOk) ai_json_err(t('ai.err.proc_only_mine'), 403);
      }
      // fra le macchine in linea, solo quelle che hanno i modelli di Ollama scelti (quelle spente restano: lo dirà il
      // worker); alla presa si ricontrolla con params.ollama
      foreach ($ollamaModels as $ollamaModel) {
        foreach (ai_active_workers($pdo, $cfg) as $w) {
          $names = ai_model_names($w['models']);
          if (in_array($w['worker'], $offerOk, true) && !in_array($ollamaModel, $names, true) && !in_array($ollamaModel . ':latest', $names, true)) {
            $offerOk = array_values(array_diff($offerOk, [$w['worker']]));
          }
        }
        if (!$offerOk) ai_json_err(t('ai.err.proc_model', ['model' => $ollamaModel]), 503);
      }
      }
      // modelli della piattaforma (2026-12-31): profilo e glossario come file d'ingresso, il PDF lo scarica il worker
      $download = [];
      if ($platModels) {
        [$mFiles, $mIds, $download, $clean] = ai_proc_models_prepare($pdo, $cfg, $uid, $platModels, $clean);
        $files = array_merge($files, $mFiles);
        $inFiles = array_merge($inFiles, $mIds);
      }
      $params = ['procedure' => $pid, 'version' => (string)($pkg['version'] ?? ''), 'values' => $clean, 'files' => $files,
                 'outputs' => array_values(array_filter((array)($mf['outputs'] ?? []), 'is_array')),
                 'max_hours' => max(1, min(168, (int)($mf['max_hours'] ?? 48)))];
      if ($download) $params['models'] = $download;
      if ($ollamaModels) $params['ollama'] = array_values(array_unique(array_map('strval', $ollamaModels)));
      // ripresa dopo un'interruzione (§4.4): cartella di lavoro con un nome fisso per procedura e ingressi principali
      if (!empty($mf['resume'])) {
        $rk = $pid;
        foreach ($platModels as $pm) $rk .= '_' . (is_array($clean[$pm['key']] ?? null) ? ($clean[$pm['key']]['source_key'] ?? '') : $pm['mod_id']);
        $params['resume_key'] = substr(preg_replace('/[^A-Za-z0-9_-]/', '_', $rk), 0, 120);
      }
      // aggiunta automatica dei risultati alla fine (§6): quale uscita in quale modello
      if (is_array($mf['merge'] ?? null)) $params['merge'] = ['output' => (string)($mf['merge']['output'] ?? ''), 'into' => (string)($mf['merge']['into'] ?? '')];
      $waitOk = !empty($mf['wait']);
      if ($itemsIn !== null) {
        $lab = is_array($clean[$itemKey] ?? null) ? (string)($clean[$itemKey]['title'] ?? $clean[$itemKey]['source_key'] ?? '')
             : (is_scalar($item) ? (string)$item : '');
        $params['lot'] = ['n' => $ii + 1, 'of' => count($itemList), 'label' => mb_substr($lab, 0, 120)];
      }
      $variants[] = [$params, $inFiles];
      }
      $params = $variants[0][0];
      $inFiles = $variants[0][1];
      if ($itemsIn === null && is_array($mf['split'] ?? null)) {
        $sk = (string)($mf['split']['input'] ?? '');
        $fi = array_values(array_filter($files, fn($f) => $f['key'] === $sk));
        $out0 = array_values(array_filter((array)($mf['outputs'] ?? []), fn($o) => is_array($o) && ($o['kind'] ?? '') === 'file'))[0] ?? null;
        if ($fi && $out0) $split = ['key' => $sk, 'file' => $fi[0], 'rows' => max(1, min(100000, (int)($mf['split']['rows'] ?? 100))),
                                    'out_key' => (string)$out0['key'], 'out_name' => basename((string)($out0['file'] ?? 'risultati.csv'))];
      }
    }
    if ($model === '' || !preg_match('#^[A-Za-z0-9._:/@+-]{1,190}$#', $model)) ai_json_err(t('ai.err.bad_model', ['model' => $model]));
    if (!is_array($params) || (array_is_list($params) && $params !== [])) ai_json_err(t('ai.err.params_object'));
    // i parametri devono corrispondere al tipo di lavoro (errore subito, non dopo il passaggio in coda)
    $pOk = match ($kind) {
      'chat'     => is_array($params['messages'] ?? null) && $params['messages'] !== [],
      'generate' => is_string($params['prompt'] ?? null) && trim($params['prompt']) !== '',
      'embed'    => (is_string($params['input'] ?? null) && $params['input'] !== '') || (is_array($params['input'] ?? null) && $params['input'] !== []),
      default    => true,
    };
    if (!$pOk) ai_json_err(t('ai.err.params_' . $kind));
    $pjson = json_encode($params, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if (strlen($pjson) > $maxB) ai_json_err(t('ai.err.too_big'), 413);

    // realtime: pochi lavori insieme; batch: si possono accodare molti lavori (es. un elenco di pagine)
    $lim = ai_user_limits($pdo, $cfg, $uid);
    $max = $class === 'batch' ? $lim['max_batch'] : $lim['max_active'];
    $st = $pdo->prepare("SELECT COUNT(*) FROM ai_jobs WHERE user_id = ? AND job_class = ? AND status IN ('queued','running')");
    $st->execute([$uid, $class]);
    $nNow = (int)$st->fetchColumn();
    if ($nNow >= $max) ai_json_err(t('ai.err.too_many', ['n' => $max]), 429);

    // macchina scelta da chi invia (es. widget machine di AI/Procedure/Run): fra quelle ammesse
    $want = trim((string)($in['worker'] ?? ''));
    if ($want !== '') {
      if (!preg_match('/^[A-Za-z0-9._-]{1,64}$/', $want)) ai_json_err(t('ai.err.worker_bad'), 400);
      if ($offerOk !== null && !in_array($want, $offerOk, true)) ai_json_err(t('ai.err.worker_not_offered', ['worker' => $want]), 403);
      $workersOk = [$want];
      if ($offerOk !== null) $offerOk = [$want];
    }
    $active = ai_active_workers($pdo, $cfg);
    if ($offerOk !== null) $active = array_values(array_filter($active, fn($w) => in_array($w['worker'], $offerOk, true)));
    elseif ($workersOk !== null) $active = array_values(array_filter($active, fn($w) => in_array($w['worker'], $workersOk, true)));
    $waiting = false;
    if (!ai_worker_available($active, $class, $kind, $model)) {
      if (!$waitOk) ai_json_err(t('ai.err.no_worker', ['class' => $class, 'model' => $model !== '' ? $model : '—']), 503);
      $waiting = true;                       // resta in coda: parte quando una macchina adatta si collega
    }

    if (isset($variants) && $itemsIn !== null) {
      // elementi (§20.11): un lavoro per elemento nello stesso gruppo; nessun file da unire (out_key vuoto)
      if ($nNow + count($variants) > $max) ai_json_err(t('ai.err.too_many_lots', ['n' => count($variants), 'max' => $max - $nNow]), 429);
      $pdo->prepare("INSERT INTO ai_job_groups (user_id, model, total, rows_total, out_key, out_name) VALUES (?,?,?,?,'','')")
          ->execute([$uid, $model, count($variants), count($variants)]);
      $gid = (int)$pdo->lastInsertId();
      $ins = $pdo->prepare("INSERT INTO ai_jobs (user_id, job_class, kind, model, params, workers_ok, group_id, lot, message) VALUES (?,?,?,?,?,?,?,?,?)");
      $first = 0;
      foreach ($variants as $i => [$pp, $vFiles]) {
        $pj = json_encode($pp, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if (strlen($pj) > $maxB) ai_json_err(t('ai.err.too_big'), 413);
        $ins->execute([$uid, $class, $kind, $model, $pj, $workersOk !== null ? implode(',', $workersOk) : null, $gid, $i + 1,
                       t('ai.msg.item', ['n' => $i + 1, 'of' => count($variants), 'label' => $pp['lot']['label'] ?? ''])
                       . ($waiting ? ' · ' . t('ai.msg.waiting_machine') : '')]);
        $jid = (int)$pdo->lastInsertId();
        if (!$first) $first = $jid;
        if ($vFiles) {
          $pdo->prepare("UPDATE ai_files SET job_id = ?, expires_at = GREATEST(expires_at, NOW() + INTERVAL 7 DAY)
                         WHERE user_id = ? AND file_id IN (" . implode(',', array_fill(0, count($vFiles), '?')) . ")")
              ->execute(array_merge([$jid, $uid], $vFiles));
        }
      }
      ai_log($uid, 'ai:submit', 'ai_job', $first, trim("$kind $model"), ['class' => $class, 'group' => $gid, 'items' => count($variants)]);
      ai_json_ok(['job_id' => $first, 'group_id' => $gid, 'items' => count($variants), 'waiting' => $waiting]);
    }

    if ($split !== null) {
      // lotti (§20.10): il file d'ingresso si divide, un lavoro per lotto nello stesso gruppo
      [$parts, $rowsTotal] = ai_proc_split_file($pdo, $cfg, $uid, (int)$split['file']['file_id'], $split['rows']);
      if ($nNow + count($parts) > $max) ai_json_err(t('ai.err.too_many_lots', ['n' => count($parts), 'max' => $max - $nNow]), 429);
      $pdo->prepare("INSERT INTO ai_job_groups (user_id, model, total, rows_total, out_key, out_name) VALUES (?,?,?,?,?,?)")
          ->execute([$uid, $model, count($parts), $rowsTotal, $split['out_key'], $split['out_name']]);
      $gid = (int)$pdo->lastInsertId();
      $ins = $pdo->prepare("INSERT INTO ai_jobs (user_id, job_class, kind, model, params, workers_ok, group_id, lot, message) VALUES (?,?,?,?,?,?,?,?,?)");
      $first = 0;
      foreach ($parts as $i => [$fid, $fname, $nRows]) {
        $pp = $params;
        foreach ($pp['files'] as &$pf) if ($pf['key'] === $split['key']) $pf = ['key' => $split['key'], 'file_id' => $fid, 'name' => $fname];
        unset($pf);
        $pp['lot'] = ['n' => $i + 1, 'of' => count($parts), 'rows' => $nRows];
        $ins->execute([$uid, $class, $kind, $model, json_encode($pp, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                       $workersOk !== null ? implode(',', $workersOk) : null, $gid, $i + 1,
                       t('ai.msg.lot', ['n' => $i + 1, 'of' => count($parts), 'rows' => $nRows]) . ($waiting ? ' · ' . t('ai.msg.waiting_machine') : '')]);
        $jid = (int)$pdo->lastInsertId();
        if (!$first) $first = $jid;
        $pdo->prepare("UPDATE ai_files SET job_id = ? WHERE file_id = ?")->execute([$jid, $fid]);
      }
      $others = array_values(array_diff($inFiles, [(int)$split['file']['file_id']]));
      if ($others) {
        // gli altri file d'ingresso valgono per tutti i lotti: legati al primo, tenuti 7 giorni
        $pdo->prepare("UPDATE ai_files SET job_id = ?, expires_at = GREATEST(expires_at, NOW() + INTERVAL 7 DAY)
                       WHERE user_id = ? AND file_id IN (" . implode(',', array_fill(0, count($others), '?')) . ")")
            ->execute(array_merge([$first, $uid], $others));
      }
      ai_log($uid, 'ai:submit', 'ai_job', $first, trim("$kind $model"), ['class' => $class, 'group' => $gid, 'lots' => count($parts)]);
      ai_json_ok(['job_id' => $first, 'group_id' => $gid, 'lots' => count($parts), 'rows' => $rowsTotal, 'waiting' => $waiting]);
    }

    $pdo->prepare("INSERT INTO ai_jobs (user_id, job_class, kind, model, params, workers_ok) VALUES (?,?,?,?,?,?)")
        ->execute([$uid, $class, $kind, $model, $pjson, $workersOk !== null ? implode(',', $workersOk) : null]);
    $id = (int)$pdo->lastInsertId();
    if ($waiting) $pdo->prepare("UPDATE ai_jobs SET message = ? WHERE job_id = ?")->execute([t('ai.msg.waiting_machine'), $id]);
    if ($inFiles) {
      // una procedura può restare in coda a lungo: il suo ingresso si tiene fino a 7 giorni
      $pdo->prepare("UPDATE ai_files SET job_id = ?" . ($kind === 'proc' ? ", expires_at = GREATEST(expires_at, NOW() + INTERVAL 7 DAY)" : "")
                    . " WHERE user_id = ? AND file_id IN (" . implode(',', array_fill(0, count($inFiles), '?')) . ")")
          ->execute(array_merge([$id, $uid], $inFiles));
    }
    ai_log($uid, 'ai:submit', 'ai_job', $id, trim("$kind $model"), ['class' => $class]);
    ai_json_ok(['job_id' => $id, 'waiting' => $waiting]);
  }

  case 'status': {
    $st = $pdo->prepare("SELECT job_id, job_class, kind, model, status, progress, partial, partial_think,
                                result, message, worker, created_at, started_at, finished_at
                         FROM ai_jobs WHERE job_id = ? AND user_id = ?");
    $st->execute([(int)($_GET['id'] ?? $in['id'] ?? 0), $uid]);
    $j = $st->fetch(PDO::FETCH_ASSOC);
    if (!$j) ai_json_err(t('ai.err.not_found'), 404);
    $j['result'] = $j['result'] !== null ? json_decode((string)$j['result'], true) : null;
    ai_json_ok($j);
  }

  case 'statuses': {
    // stato di più lavori insieme (nodo AI/Job/Status); il risultato solo per quelli conclusi
    $ids = $in['ids'] ?? ($_GET['ids'] ?? '');
    if (is_string($ids)) $ids = explode(',', $ids);
    $ids = array_slice(array_values(array_unique(array_filter(array_map('intval', (array)$ids), fn($v) => $v > 0))), 0, 500);
    if (!$ids) ai_json_ok([]);
    $st = $pdo->prepare("SELECT job_id, job_class, kind, model, status, progress, message, worker,
                                IF(status = 'done', result, NULL) AS result,
                                IF(status IN ('done','error','cancelled'), partial, NULL) AS text,
                                created_at, started_at, finished_at
                         FROM ai_jobs WHERE user_id = ? AND job_id IN (" . implode(',', array_fill(0, count($ids), '?')) . ")");
    $st->execute(array_merge([$uid], $ids));
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $j) {
      $j['result'] = $j['result'] !== null ? json_decode((string)$j['result'], true) : null;
      $out[(int)$j['job_id']] = $j;
    }
    // stesso ordine della richiesta; i lavori non più presenti (cancellati) risultano "gone"
    ai_json_ok(array_map(fn($id) => $out[$id] ?? ['job_id' => $id, 'status' => 'gone'], $ids));
  }

  case 'forget': {
    // il contenuto di lavori propri conclusi si cancella subito (il flow lo ha già salvato)
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $ids = array_slice(array_values(array_filter(array_map('intval', (array)($in['ids'] ?? [])), fn($v) => $v > 0)), 0, 500);
    if (!$ids) ai_json_ok(['forgotten' => 0]);
    $st = $pdo->prepare("UPDATE ai_jobs SET params = '{}', partial = NULL, partial_think = NULL, result = NULL
                         WHERE user_id = ? AND status IN ('done','error','cancelled')
                           AND job_id IN (" . implode(',', array_fill(0, count($ids), '?')) . ")");
    $st->execute(array_merge([$uid], $ids));
    ai_json_ok(['forgotten' => $st->rowCount()]);
  }

  case 'list': {
    // lavori propri (gli ultimi 50); con active=1 quelli in coda o in esecuzione, più i lotti IN ERRORE dei gruppi ancora
    // in corso o «parziali» degli ultimi 7 giorni (per la barra dei falliti e il recupero), per il nodo AI/Job/Mine
    // (2027-01-01): gruppo, lotto ed etichetta (es. «12/35», o il titolo della fonte), nome della procedura
    $active = !empty($_GET['active'] ?? $in['active'] ?? null);
    // tempi (2027-01-01): elapsed_s del lavoro in corso; avg_s = durata media dei lotti finiti dello stesso gruppo
    // su quella macchina (avg_group_s: su tutte); last_s / last_group_s = durata dell'ultimo lotto finito del gruppo su quella
    // macchina / su qualunque; lots_total / lots_done / lots_failed / lots_cancelled = lotti del gruppo (totale, finiti,
    // in errore, annullati). Calcolati dal database (stesso orologio)
    $st = $pdo->prepare("SELECT j.job_id, j.job_class, j.kind, j.model, j.status, j.progress, j.message, j.worker, j.group_id, j.lot,
                                JSON_UNQUOTE(JSON_EXTRACT(j.params, '$.lot.label')) AS label,
                                j.created_at, j.started_at, j.finished_at,
                                IF(j.status = 'running', TIMESTAMPDIFF(SECOND, j.started_at, NOW(3)), NULL) AS elapsed_s,
                                g.total AS lots_total,
                                (SELECT COUNT(*) FROM ai_jobs d WHERE j.group_id IS NOT NULL AND d.group_id = j.group_id AND d.status = 'done') AS lots_done,
                                (SELECT COUNT(*) FROM ai_jobs d WHERE j.group_id IS NOT NULL AND d.group_id = j.group_id AND d.status = 'error') AS lots_failed,
                                (SELECT COUNT(*) FROM ai_jobs d WHERE j.group_id IS NOT NULL AND d.group_id = j.group_id AND d.status = 'cancelled') AS lots_cancelled,
                                (SELECT ROUND(AVG(TIMESTAMPDIFF(SECOND, d.started_at, d.finished_at))) FROM ai_jobs d
                                  WHERE j.group_id IS NOT NULL AND d.group_id = j.group_id AND d.worker = j.worker AND d.status = 'done') AS avg_s,
                                (SELECT ROUND(AVG(TIMESTAMPDIFF(SECOND, d.started_at, d.finished_at))) FROM ai_jobs d
                                  WHERE j.group_id IS NOT NULL AND d.group_id = j.group_id AND d.status = 'done') AS avg_group_s,
                                (SELECT TIMESTAMPDIFF(SECOND, d.started_at, d.finished_at) FROM ai_jobs d
                                  WHERE j.group_id IS NOT NULL AND d.group_id = j.group_id AND d.worker = j.worker AND d.status = 'done'
                                  ORDER BY d.finished_at DESC LIMIT 1) AS last_s,
                                (SELECT TIMESTAMPDIFF(SECOND, d.started_at, d.finished_at) FROM ai_jobs d
                                  WHERE j.group_id IS NOT NULL AND d.group_id = j.group_id AND d.status = 'done'
                                  ORDER BY d.finished_at DESC LIMIT 1) AS last_group_s
                         FROM ai_jobs j LEFT JOIN ai_job_groups g ON g.group_id = j.group_id
                         WHERE j.user_id = ?" . ($active ? " AND (j.status IN ('queued','running')
                           OR (j.status = 'error' AND j.group_id IN (SELECT gg.group_id FROM ai_job_groups gg WHERE gg.user_id = ?
                                 AND gg.status IN ('running','partial') AND gg.created_at > NOW(3) - INTERVAL 7 DAY)))" : "") . "
                         ORDER BY j.status = 'running' DESC, j.job_id " . ($active ? "ASC" : "DESC") . " LIMIT " . ($active ? 500 : 50));
    $st->execute($active ? [$uid, $uid] : [$uid]);
    $tools = ai_tools_by_id();
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $j) {
      $id = str_contains((string)$j['model'], ':') ? substr((string)$j['model'], strpos((string)$j['model'], ':') + 1) : (string)$j['model'];
      $j['name'] = $j['kind'] === 'proc' ? (string)($tools[$id]['name'] ?? $id) : ($j['kind'] === 'comfy' ? $id : (string)$j['model']);
      foreach (['job_id', 'progress', 'group_id', 'lot', 'elapsed_s', 'lots_total', 'lots_done', 'lots_failed', 'lots_cancelled', 'avg_s', 'avg_group_s', 'last_s', 'last_group_s'] as $k) $j[$k] = $j[$k] !== null ? (int)$j[$k] : null;
      $out[] = $j;
    }
    ai_json_ok($out);
  }

  case 'last': {
    // ultimo lavoro proprio con un modello (es. proc:persone_wikidata): per riprendere a seguirlo da qualunque
    // browser (AI/Procedure/Run, resume — 2026-12-30); null se non ce n'è (o è già stato cancellato)
    $model = trim((string)($_GET['model'] ?? ''));
    if ($model === '' || !preg_match('#^[A-Za-z0-9._:/@+-]{1,190}$#', $model)) ai_json_err(t('ai.err.bad_model', ['model' => $model]));
    $st = $pdo->prepare("SELECT job_id, group_id, status, worker, created_at, finished_at FROM ai_jobs
                         WHERE user_id = ? AND model = ? ORDER BY job_id DESC LIMIT 1");
    $st->execute([$uid, $model]);
    $j = $st->fetch(PDO::FETCH_ASSOC);
    ai_json_ok($j ? ['job_id' => (int)$j['job_id']] + $j : null);
  }

  case 'cancel': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $st = $pdo->prepare("UPDATE ai_jobs SET status = 'cancelled', finished_at = NOW(3)
                         WHERE job_id = ? AND user_id = ? AND status IN ('queued','running')");
    $st->execute([(int)($in['id'] ?? 0), $uid]);
    ai_json_ok(['cancelled' => $st->rowCount() === 1]);
  }

  case 'group_status': {
    // gruppo di lotti (§20.10): conteggi, avanzamento, macchine al lavoro, file unito
    $gid = (int)($_GET['id'] ?? $in['id'] ?? 0);
    $ow = $pdo->prepare("SELECT group_id FROM ai_job_groups WHERE group_id = ? AND user_id = ?");
    $ow->execute([$gid, $uid]);
    if (!$ow->fetchColumn()) ai_json_err(t('ai.err.not_found'), 404);
    $g = ai_group_refresh($pdo, $cfg, $gid);
    $c = $g['counts'];
    $status = $g['status'] === 'running' ? ($c['running'] > 0 ? 'running' : 'queued')
            : ($g['status'] === 'done' ? 'done' : ($g['status'] === 'cancelled' ? 'cancelled' : 'error'));
    $msg = $g['status'] === 'running'
         ? t((string)$g['out_key'] === '' ? 'ai.msg.items_running' : 'ai.msg.group_running', ['done' => $c['done'], 'total' => (int)$g['total'], 'running' => $c['running'],
                                       'error' => $c['error'], 'workers' => implode(', ', array_keys($g['workers'])) ?: '—'])
         : (string)$g['message'];
    $result = null;
    if ((int)$g['result_file_id'] > 0) {
      $fq = $pdo->prepare("SELECT token, name FROM ai_files WHERE file_id = ? AND complete = 1");
      $fq->execute([(int)$g['result_file_id']]);
      if ($f = $fq->fetch(PDO::FETCH_ASSOC)) {
        $result = ['outputs' => [$g['out_key'] => ['kind' => 'file', 'name' => $f['name'], 'url' => ai_file_url($f['token'], $f['name'])]],
                   'lots' => ['done' => $c['done'], 'total' => (int)$g['total']]];
      }
    }
    $log = [];
    foreach ($g['jobs'] as $jj) if (in_array($jj['status'], ['running', 'error'], true)) {
      $log[] = t('ai.msg.lot_line', ['n' => (int)$jj['lot'], 'status' => $jj['status'], 'worker' => $jj['worker'] ?: '—', 'progress' => (int)$jj['progress']])
             . ($jj['message'] !== '' ? ': ' . $jj['message'] : '');
    }
    $jobsOut = array_map(fn($jj) => ['job_id' => (int)$jj['job_id'], 'n' => (int)$jj['lot'], 'label' => (string)($jj['label'] ?? ''),
                                     'status' => $jj['status'], 'progress' => (int)$jj['progress'], 'worker' => $jj['worker'] ?: '',
                                     'message' => (string)$jj['message']], $g['jobs']);
    ai_json_ok(['group_id' => $gid, 'status' => $status, 'progress' => $g['progress'], 'message' => $msg,
                'partial' => implode("\n", $log), 'worker' => implode(', ', array_keys($g['workers'])),
                'counts' => $c, 'total' => (int)$g['total'], 'rows' => (int)$g['rows_total'], 'result' => $result, 'jobs' => $jobsOut]);
  }

  case 'retry_failed': {
    // (2027-01-01) lotti IN ERRORE (non quelli annullati) dei gruppi propri ancora in corso o finiti «parziali»,
    // di nuovo in coda; con id solo quel gruppo. Nodo AI/Job/Retry Failed.
    // ripresa a mano: si azzera params.failed_on (chi la chiede ha forse sistemato la macchina), tutte possono riprenderli.
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $gid = (int)($in['id'] ?? 0);
    $gq = $pdo->prepare("SELECT group_id FROM ai_job_groups WHERE user_id = ? AND status IN ('running','partial')" . ($gid > 0 ? " AND group_id = ?" : ""));
    $gq->execute($gid > 0 ? [$uid, $gid] : [$uid]);
    $gids = array_map('intval', $gq->fetchAll(PDO::FETCH_COLUMN));
    $up = $pdo->prepare("UPDATE ai_jobs SET status = 'queued', worker = NULL, started_at = NULL, finished_at = NULL, heartbeat_at = NULL,
                           attempts = 0, progress = 0, message = '', params = JSON_REMOVE(params, '$.failed_on')
                         WHERE group_id = ? AND user_id = ? AND status = 'error' AND params <> '{}' AND JSON_VALID(params)");
    $n = 0; $groups = [];
    foreach ($gids as $g) {
      $up->execute([$g, $uid]);
      if (($c = $up->rowCount()) > 0) { $n += $c; $groups[] = $g; ai_group_refresh($pdo, $cfg, $g); }
    }
    ai_json_ok(['changed' => $n, 'groups' => $groups]);
  }

  case 'group_cancel':
  case 'group_retry': {
    // annulla i lotti non ancora finiti, oppure rimette in coda quelli in errore o annullati
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $gid = (int)($in['id'] ?? 0);
    $ow = $pdo->prepare("SELECT group_id FROM ai_job_groups WHERE group_id = ? AND user_id = ?");
    $ow->execute([$gid, $uid]);
    if (!$ow->fetchColumn()) ai_json_err(t('ai.err.not_found'), 404);
    $st = $action === 'group_cancel'
        ? $pdo->prepare("UPDATE ai_jobs SET status = 'cancelled', finished_at = NOW(3) WHERE group_id = ? AND status IN ('queued','running')")
        : $pdo->prepare("UPDATE ai_jobs SET status = 'queued', worker = NULL, started_at = NULL, finished_at = NULL, heartbeat_at = NULL,
                           attempts = 0, progress = 0, message = '', params = JSON_REMOVE(params, '$.failed_on')
                           WHERE group_id = ? AND status IN ('error','cancelled') AND params <> '{}' AND JSON_VALID(params)");
    $st->execute([$gid]);
    $n = $st->rowCount();
    ai_group_refresh($pdo, $cfg, $gid);
    ai_json_ok(['changed' => $n]);
  }

  case 'limits': {
    // per i programmi (lettore.py --paralleli auto): tetto batch dell'utente e quanti ne ha ora
    $st = $pdo->prepare("SELECT status, COUNT(*) FROM ai_jobs WHERE user_id = ? AND job_class = 'batch'
                           AND status IN ('queued','running') GROUP BY status");
    $st->execute([$uid]);
    $n = ['queued' => 0, 'running' => 0];
    foreach ($st->fetchAll(PDO::FETCH_NUM) as [$s, $c]) $n[$s] = (int)$c;
    $lim = ai_user_limits($pdo, $cfg, $uid);
    ai_json_ok(['batch_parallel' => $lim['batch_parallel'], 'batch_running' => $n['running'],
                'batch_queued' => $n['queued'], 'max_batch_per_user' => $lim['max_batch']]);
  }

  case 'workers': {
    $out = [];
    foreach (ai_active_workers($pdo, $cfg) as $w) {
      // dell'info del lavoratore solo versione di Ollama e modelli in memoria (nodo AI/Ollama/Status)
      $out[] = ['worker' => $w['worker'], 'classes' => $w['classes'], 'kinds' => $w['kinds'],
                'models' => $w['models'], 'last_seen_at' => $w['last_seen_at'],
                'slots' => (int)($w['info']['slots'] ?? 1),
                'batch_slots' => ai_worker_batch_slots($cfg, $w['worker'], (int)($w['info']['slots'] ?? 1)),
                'ollama_version' => (string)($w['info']['ollama_version'] ?? ''),
                'running' => is_array($w['info']['running'] ?? null) ? $w['info']['running'] : []];
    }
    ai_json_ok($out);
  }
}
ai_json_err(t('ai.err.unknown_action', ['action' => $action]));
