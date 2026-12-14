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
//   POST action=cancel   id                                 → annulla (in coda o in corso)
//   GET  action=workers                                     → lavoratori attivi, modelli, posti (slots, batch_slots)
//   GET  action=limits                                      → tetto batch dell'utente (batch_parallel) e lavori in corso
//   POST action=upload_input&name=x.png  (corpo = file)     → {file_id}  immagine di ingresso di un flusso ComfyUI
//   submit con kind 'comfy': params {flow, values:{key: testo|numero}, files:{key: file_id}}  (§15)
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

      // lavori rimasti "running" di un lavoratore caduto: di nuovo in coda (o errore dopo troppi tentativi)
      $pdo->prepare("UPDATE ai_jobs
                     SET status = IF(attempts >= ?, 'error', 'queued'),
                         message = IF(attempts >= ?, 'worker lost', ''), worker = NULL,
                         finished_at = IF(attempts >= ?, NOW(3), NULL)
                     WHERE status = 'running' AND heartbeat_at < NOW(3) - INTERVAL ? SECOND")
          ->execute([(int)$cfg['max_attempts'], (int)$cfg['max_attempts'], (int)$cfg['max_attempts'],
                     (int)($cfg['job_stale_s'] ?? 90)]);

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
      // limiti dei lavori batch (_doc/arch-server-ai-spark.md §14):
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
                   . " ORDER BY job_class = 'realtime' DESC" . ($prefer ? ", kind = ? DESC" : "") . ", job_id LIMIT 5";
          $pick = $pdo->prepare($sqlPick);
          $pick->execute(array_merge($cls, $kinds, $mNames, $full, $prefer ? [$prefer] : []));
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
          if ($j['kind'] === 'comfy' && is_array($res['outputs'] ?? null)) {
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
        }
        $vals[] = (int)$j['job_id'];
        $pdo->prepare("UPDATE ai_jobs SET $sets WHERE job_id = ? AND status = 'running'")->execute($vals);
        $outcome = $action === 'complete' ? 'done' : 'error';
      } else {
        $outcome = $j['status'] === 'cancelled' ? 'cancelled' : $j['status'];
      }
      if (in_array($outcome, AI_FINAL, true)) $logCall($j, $outcome, $metrics);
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
    // immagine di ingresso di un flusso ComfyUI: tenuta finché il lavoro finisce (al più un giorno)
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $maxIn = (int)($cfg['max_input_bytes'] ?? 104857600);
    $len = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($len <= 0) ai_json_err(t('ai.err.empty_file'));
    if ($len > $maxIn) ai_json_err(t('ai.err.too_big'), 413);
    [$fid, , $path] = ai_file_new($pdo, $cfg, $uid, null, 'input', '', 'image', (string)($_GET['name'] ?? 'input.png'), 86400);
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
    if ((int)$st->fetchColumn() >= $max) ai_json_err(t('ai.err.too_many', ['n' => $max]), 429);

    if (!ai_worker_available(ai_active_workers($pdo, $cfg), $class, $kind, $model)) {
      ai_json_err(t('ai.err.no_worker', ['class' => $class, 'model' => $model !== '' ? $model : '—']), 503);
    }

    $pdo->prepare("INSERT INTO ai_jobs (user_id, job_class, kind, model, params) VALUES (?,?,?,?,?)")
        ->execute([$uid, $class, $kind, $model, $pjson]);
    $id = (int)$pdo->lastInsertId();
    if ($inFiles) {
      $pdo->prepare("UPDATE ai_files SET job_id = ? WHERE user_id = ? AND file_id IN (" . implode(',', array_fill(0, count($inFiles), '?')) . ")")
          ->execute(array_merge([$id, $uid], $inFiles));
    }
    ai_log($uid, 'ai:submit', 'ai_job', $id, trim("$kind $model"), ['class' => $class]);
    ai_json_ok(['job_id' => $id]);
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
    $st = $pdo->prepare("SELECT job_id, job_class, kind, model, status, progress, message, worker,
                                created_at, started_at, finished_at
                         FROM ai_jobs WHERE user_id = ? ORDER BY job_id DESC LIMIT 50");
    $st->execute([$uid]);
    ai_json_ok($st->fetchAll(PDO::FETCH_ASSOC));
  }

  case 'cancel': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $st = $pdo->prepare("UPDATE ai_jobs SET status = 'cancelled', finished_at = NOW(3)
                         WHERE job_id = ? AND user_id = ? AND status IN ('queued','running')");
    $st->execute([(int)($in['id'] ?? 0), $uid]);
    ai_json_ok(['cancelled' => $st->rowCount() === 1]);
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
