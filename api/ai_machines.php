<?php
// =============================================================================
// api/ai_machines.php — macchine del server AI: elenco, proprietario e comandi da remoto
// =============================================================================
// _doc/arch-server-ai-spark.md §4 (passi 1-2, 2026-12-30). Il canale è il worker (decisione
// 2026-12-30): la piattaforma non chiama le macchine, è il worker che ogni ~30 s chiede i comandi in
// attesa (action=poll) e ne manda avanzamento ed esito. Elenco chiuso di comandi, nessuna shell.
// La macchina decide che cosa accetta (worker.json "remote"; su Windows le impostazioni del gestore)
// e lo dichiara in info.remote a ogni contatto: la piattaforma non manda ciò che la macchina rifiuta.
//
// UTENTE (sessione o token personale rat_…, abilitazione 'ai_server')
//   GET  action=list                       → macchine: in linea (tutti), anche fuori linea (proprietario, admin);
//                                             per il proprietario e l'admin anche gli ultimi comandi
//   POST action=cmd    {worker, cmd, args} → {cmd_id}   solo il proprietario della macchina
//   POST action=cancel {cmd_id}            → comando ancora in attesa annullato (proprietario)
//   GET  action=offers                     → procedure del catalogo (con procedure.json), le proprie macchine,
//                                             le loro offerte, i gruppi sceglibili, dove l'utente può usare cosa (§20)
//   POST action=offer_set {worker, kind, name, op, …}            → {offers}     proprietario (§19.14):
//        op icon {scope, on}: solo tu / piattaforma escludono le altre; ricerche e work package solo se scelti
//        op pick {scope, scope_id, on}: sceglie o toglie una ricerca / un work package (acceso se l'icona lo è)
//        op switch {on}: spento = sospeso (le scelte restano); acceso = come prima (la prima volta: solo tu)
//   POST action=flow_install   {worker, flow}  → {queued, packages, models, manual}  pacchetti di nodi del catalogo
//        che servono al flusso e modelli mancanti da scaricare (comfy_model, URL dei requisiti, siti ammessi)
//   POST action=flow_uninstall {worker, flow}  → {queued}  sospende il flusso e toglie i pacchetti solo suoi
//   POST action=flow_env {worker, flow}  → {cmd_id}  amministratore, sulla propria macchina dove il flusso è pronto:
//        il worker ricava i requisiti (pacchetti, cartelle e dimensioni dei modelli) e la piattaforma li salva
//   POST action=pause     {worker, paused}                       → {paused}     proprietario: niente lavori nuovi
//
// LAVORATORE (intestazioni X-AI-Worker + Authorization: Bearer <token>, come api/ai_jobs.php)
//   POST action=poll       {}                                → {cmds: [{cmd_id, cmd, args}]}
//   POST action=cmd_update {cmd_id, progress?, message?}     → {cancelled}
//   POST action=cmd_done   {cmd_id, ok, message, result?}    → {}
//   POST action=package    {id}                              → zip del pacchetto (X-Content-SHA256)
//
// Comandi: ollama_pull {model} · ollama_rm {model} · ollama_update {version?} · comfyui_restart (§19.12:
// Linux con research-admin, Windows dal gestore; rifiutati se la macchina ha lavori in corso) · update {package} (worker, pacchetti di ComfyUI o
// procedure certificate; versione e impronta del catalogo scritte dalla piattaforma) · uninstall {package}
// (solo procedure) · restart · log {lines}.
// Ogni comando dato va in activity_log ('ai:machine_cmd'). Tabelle: install/upgrade/2026-12-30_ai_macchine.sql
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$isWorker = isset($_SERVER['HTTP_X_AI_WORKER']);
$isToken  = str_starts_with((string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''), 'Bearer rat_');
if (!$isWorker && !$isToken && session_status() === PHP_SESSION_NONE) session_start();

require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/visibility.php';
require_once __DIR__ . '/app_catalog.php';
require_once __DIR__ . '/ai_common.php';
require_once __DIR__ . '/ai_tools_lib.php';
require_once __DIR__ . '/ai_offers_lib.php';

$cfg = ai_cfg();
if (!$cfg) ai_json_err(t('ai.err.unavailable'), 503);
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/log_tool.php';

const AI_MACHINE_CMDS   = ['ollama_pull', 'ollama_rm', 'ollama_update', 'comfyui_restart', 'update', 'uninstall', 'restart', 'log'];
const AI_CMD_TAKE_S     = 600;    // un comando non preso entro 10 minuti scade
const AI_CMD_STALE_S    = 7200;   // un comando preso e mai concluso (worker caduto) dopo 2 ore è un errore
// siti da cui il worker scarica i modelli dei flussi ComfyUI (cfg model_hosts per cambiarli), 2026-12-31
const AI_MODEL_HOSTS    = ['huggingface.co', 'hf.co', 'github.com', 'githubusercontent.com'];
const AI_CMD_KEEP_DAYS  = 60;   // fase di prova (2026-12-30): due mesi; poi forse un anno

$isPost = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';
$raw    = $isPost ? (string)file_get_contents('php://input') : '';
if (strlen($raw) > 1048576) ai_json_err(t('ai.err.too_big'), 413);
$in     = $raw !== '' ? (json_decode($raw, true) ?: []) : [];
$action = (string)($_GET['action'] ?? $in['action'] ?? '');
$root   = realpath(__DIR__ . '/..');

/** Pacchetti installabili da remoto: worker, ReseArch Tools (si aggiorna da sé), pacchetti di ComfyUI, procedure. */
function ai_machine_pkg_ok(array $p): bool {
  return in_array($p['id'] ?? '', ['worker', 'ReseArchTools'], true) || in_array($p['target'] ?? '', ['comfyui', 'procedure'], true);
}

/** Destinazione di un pacchetto come la dichiara la macchina in info.remote.update_targets. */
function ai_machine_pkg_target(array $p): string {
  return match ($p['id'] ?? '') { 'worker' => 'worker', 'ReseArchTools' => 'tools', default => (string)($p['target'] ?? '') };
}

// ═════════════════════════════════════════════════════════════════════════════
// LAVORATORE
// ═════════════════════════════════════════════════════════════════════════════
if ($isWorker) {
  [$wName] = ai_require_worker($cfg);
  if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);

  /** Comando preso da questo lavoratore (o 404). */
  $ownCmd = function (int $id) use ($pdo, $wName): array {
    $st = $pdo->prepare("SELECT cmd_id, cmd, args, status, user_id FROM ai_machine_cmds WHERE cmd_id = ? AND worker = ?");
    $st->execute([$id, $wName]);
    $c = $st->fetch(PDO::FETCH_ASSOC);
    if (!$c) ai_json_err(t('ai.err.not_found'), 404);
    return $c;
  };

  switch ($action) {
    case 'poll': {
      $pdo->prepare("UPDATE ai_machine_cmds SET status = 'expired', finished_at = NOW(3)
                     WHERE status = 'queued' AND expires_at < NOW(3)")->execute();
      $pdo->prepare("UPDATE ai_machine_cmds SET status = 'error', message = 'worker lost', finished_at = NOW(3)
                     WHERE status = 'running' AND COALESCE(updated_at, taken_at) < NOW(3) - INTERVAL ? SECOND")
          ->execute([AI_CMD_STALE_S]);
      $pdo->prepare("DELETE FROM ai_machine_cmds WHERE created_at < NOW(3) - INTERVAL ? DAY")->execute([AI_CMD_KEEP_DAYS]);

      $st = $pdo->prepare("SELECT cmd_id, cmd, args FROM ai_machine_cmds
                           WHERE worker = ? AND status = 'queued' ORDER BY cmd_id LIMIT 5");
      $st->execute([$wName]);
      $take = $pdo->prepare("UPDATE ai_machine_cmds SET status = 'running', taken_at = NOW(3), updated_at = NOW(3)
                             WHERE cmd_id = ? AND status = 'queued'");
      $out = [];
      foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $c) {
        $take->execute([(int)$c['cmd_id']]);
        if ($take->rowCount() !== 1) continue;
        $out[] = ['cmd_id' => (int)$c['cmd_id'], 'cmd' => $c['cmd'], 'args' => json_decode((string)$c['args'], true) ?: []];
      }
      ai_json_ok(['cmds' => $out]);
    }

    case 'cmd_update': {
      $c = $ownCmd((int)($in['cmd_id'] ?? 0));
      if ($c['status'] !== 'running') ai_json_ok(['cancelled' => $c['status'] === 'cancelled']);
      $p = isset($in['progress']) && is_numeric($in['progress']) ? max(0, min(100, (int)$in['progress'])) : null;
      $pdo->prepare("UPDATE ai_machine_cmds SET progress = COALESCE(?, progress), message = COALESCE(?, message),
                       updated_at = NOW(3) WHERE cmd_id = ?")
          ->execute([$p, isset($in['message']) ? mb_substr((string)$in['message'], 0, 1000) : null, (int)$c['cmd_id']]);
      ai_json_ok(['cancelled' => false]);
    }

    case 'cmd_done': {
      $c = $ownCmd((int)($in['cmd_id'] ?? 0));
      $ok = !empty($in['ok']);
      $res = $in['result'] ?? null;
      $pdo->prepare("UPDATE ai_machine_cmds SET status = ?, progress = IF(? , 100, progress), message = ?, result = ?,
                       updated_at = NOW(3), finished_at = NOW(3) WHERE cmd_id = ? AND status IN ('running','queued')")
          ->execute([$ok ? 'done' : 'error', $ok ? 1 : 0, mb_substr((string)($in['message'] ?? ''), 0, 1000),
                     $res === null ? null : mb_substr(json_encode($res, JSON_UNESCAPED_UNICODE), 0, 1000000),
                     (int)$c['cmd_id']]);
      // requisiti di un flusso ricavati dal worker (comfy_env, 2026-12-31): si salvano nel flusso come se fosse stato
      // ripubblicato con ReseArch Publish, solo se il comando l'ha dato un amministratore
      if ($ok && $c['cmd'] === 'comfy_env' && is_array($res) && $c['status'] === 'running') {
        $st = $pdo->prepare("SELECT user_type FROM users WHERE id = ?");
        $st->execute([(int)$c['user_id']]);
        $flow = (string)((json_decode((string)$c['args'], true) ?: [])['flow'] ?? '');
        if ($st->fetchColumn() === 'X' && $flow !== '') {
          $pdo->prepare("UPDATE ai_flows SET env = ? WHERE name = ?")
              ->execute([json_encode(ai_flow_env($res), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $flow]);
          ai_log((int)$c['user_id'], 'ai:flow_env', 'ai_flow', null, $flow, ['worker' => $wName]);
        }
      }
      ai_json_ok([]);
    }

    case 'package': {
      $p = ai_tools_by_id()[(string)($in['id'] ?? '')] ?? null;
      if (!$p || !ai_machine_pkg_ok($p)) ai_json_err(t('ai_tools.err.not_found'), 404);
      [$zip, $sha, $size] = ai_tools_zip($p, $root);
      header('Content-Type: application/zip');
      header('Content-Length: ' . $size);
      header('X-Content-SHA256: ' . $sha);
      readfile($zip);
      exit;
    }
  }
  ai_json_err(t('ai.err.unknown_action', ['action' => $action]));
}

// ═════════════════════════════════════════════════════════════════════════════
// UTENTE
// ═════════════════════════════════════════════════════════════════════════════
$uid = ai_require_user($pdo);
$isAdmin = !ai_via_token() && (($_SESSION['user']['user_type'] ?? '') === 'X');
session_write_close();

/** Proprietario della macchina (null se non registrata). */
function ai_machine_owner(PDO $pdo, string $worker): ?int {
  $st = $pdo->prepare("SELECT owner_user_id FROM ai_machines WHERE worker = ?");
  $st->execute([$worker]);
  $v = $st->fetchColumn();
  return ($v === false || $v === null) ? null : (int)$v;
}

/**
 * Modelli di Ollama che servono alla piattaforma (2026-12-30): [nome => [motivi]]. Fonti: l'Assistente
 * (cfg help: embed_model, chat_model), le procedure del catalogo (models di procedure.json) e la lista
 * dell'amministratore (cfg required_models: {modello: motivo}). Nomi senza «:» → «:latest», come Ollama.
 */
function ai_required_models(array $cfg, string $root): array {
  $out = [];
  $add = function ($m, string $why) use (&$out) {
    $m = trim((string)$m);
    if ($m === '') return;
    if (!str_contains($m, ':')) $m .= ':latest';
    if (!in_array($why, $out[$m] ?? [], true)) $out[$m][] = $why;
  };
  $help = (array)($cfg['help'] ?? []);
  $add($help['embed_model'] ?? AI_HELP_EMBED_MODEL, t('ai_machines.req.help_index'));
  $add($help['chat_model'] ?? '', t('ai_machines.req.help_chat'));
  foreach (ai_tools_by_id() as $p) {
    if (($p['target'] ?? '') !== 'procedure') continue;
    foreach ((array)((ai_procedure_manifest($p, $root) ?? [])['models'] ?? []) as $m) {
      $add($m, t('ai_machines.req.procedure', ['name' => (string)($p['name'] ?? $p['id'])]));
    }
  }
  foreach ((array)($cfg['required_models'] ?? []) as $m => $why) $add($m, (string)$why);
  return $out;
}

/** GPU, CPU e RAM dichiarate dal worker (info.hw), solo i campi noti e con il tipo giusto. */
function ai_machine_hw($h): ?array {
  if (!is_array($h)) return null;
  // byte come float: il PHP di Aruba è a 32 bit e (int) oltre 2^31 (2 GB) trabocca in numeri sbagliati
  // (2026-12-30: RAM e dischi negativi); un float tiene esatti gli interi fino a 2^53. Core e uso % restano interi.
  $n = fn($v) => is_int($v) || is_float($v) ? (float)$v : null;
  $i = fn($v) => is_int($v) || is_float($v) ? (int)$v : null;
  $gpus = [];
  foreach (array_slice(is_array($h['gpus'] ?? null) ? $h['gpus'] : [], 0, 8) as $g) {
    if (!is_array($g)) continue;
    $gpus[] = ['name' => mb_substr((string)($g['name'] ?? ''), 0, 120), 'vram_total' => $n($g['vram_total'] ?? null),
               'vram_free' => $n($g['vram_free'] ?? null), 'util' => $i($g['util'] ?? null)];
  }
  // spazio del disco delle cartelle dei modelli di Ollama e di ComfyUI (2026-12-30)
  $disks = [];
  foreach (['ollama', 'comfyui'] as $k) {
    $d = $h['disks'][$k] ?? null;
    if (is_array($d) && $n($d['total'] ?? null)) $disks[$k] = ['total' => $n($d['total']), 'free' => $n($d['free'] ?? null)];
  }
  return ['cpu' => mb_substr((string)($h['cpu'] ?? ''), 0, 160), 'cores' => $i($h['cores'] ?? null),
          'ram_total' => $n($h['ram_total'] ?? null), 'ram_free' => $n($h['ram_free'] ?? null), 'gpus' => $gpus,
          'disks' => (object)$disks];
}

switch ($action) {
  case 'list': {
    $timeout = (int)($cfg['worker_timeout_s'] ?? 60);
    $rows = $pdo->query("SELECT w.worker, w.classes, w.kinds, w.models, w.info, w.last_seen_at,
                                TIMESTAMPDIFF(SECOND, w.last_seen_at, NOW(3)) AS age_s,
                                m.owner_user_id, m.paused, u.first_name, u.last_name, u.user_name
                         FROM ai_workers w
                         LEFT JOIN ai_machines m ON m.worker = w.worker
                         LEFT JOIN users u ON u.id = m.owner_user_id
                         ORDER BY w.worker")->fetchAll(PDO::FETCH_ASSOC);
    $byId = ai_tools_by_id();
    $catalog = [];   // versioni del catalogo dei pacchetti aggiornabili da remoto
    foreach ($byId as $id => $p) if (ai_machine_pkg_ok($p)) $catalog[$id] = ['name' => (string)($p['name'] ?? $id), 'version' => (string)($p['version'] ?? ''), 'target' => (string)($p['target'] ?? '')];

    // lavori in corso per macchina (dalla coda): numero, classe, tipo e modello
    $jobs = [];
    foreach ($pdo->query("SELECT worker, job_class, kind, model, COUNT(*) AS n FROM ai_jobs
                          WHERE status = 'running' AND worker IS NOT NULL GROUP BY worker, job_class, kind, model") as $j) {
      $jobs[$j['worker']][] = ['class' => $j['job_class'], 'kind' => $j['kind'], 'model' => $j['model'], 'n' => (int)$j['n']];
    }

    $cmdsSt = $pdo->prepare("SELECT cmd_id, cmd, args, status, progress, message, result, created_at, finished_at
                             FROM ai_machine_cmds WHERE worker = ? ORDER BY cmd_id DESC LIMIT 10");
    $out = [];
    foreach ($rows as $r) {
      $online = (int)$r['age_s'] <= $timeout;
      $mine   = $r['owner_user_id'] !== null && (int)$r['owner_user_id'] === $uid;
      if (!$online && !$mine && !$isAdmin) continue;
      if (!$online && (int)$r['age_s'] > 30 * 86400) continue;     // macchine sparite da un mese: fuori elenco
      $info   = json_decode((string)$r['info'], true) ?: [];
      $models = json_decode((string)$r['models'], true) ?: [];
      $m = [
        'worker' => $r['worker'], 'online' => $online, 'last_seen_at' => $r['last_seen_at'], 'age_s' => (int)$r['age_s'],
        'classes' => array_values(array_filter(explode(',', (string)$r['classes']))),
        'kinds'   => array_values(array_filter(explode(',', (string)$r['kinds']))),
        'models'  => $models,
        'slots'   => (int)($info['slots'] ?? 1),
        'batch_slots' => ai_worker_batch_slots($cfg, $r['worker'], (int)($info['slots'] ?? 1)),
        'ollama_version' => (string)($info['ollama_version'] ?? ''),
        'running' => is_array($info['running'] ?? null) ? $info['running'] : [],
        'comfyui_version' => (string)($info['comfyui_version'] ?? ''),
        'hw'      => ai_machine_hw($info['hw'] ?? null),          // GPU, CPU, RAM: visibili a chi vede la macchina
        'jobs'    => $online ? ($jobs[$r['worker']] ?? []) : [],
        'mine'    => $mine,
        'paused'  => (int)($r['paused'] ?? 0) === 1,                  // in pausa: in linea ma senza lavori nuovi
      ];
      if ($mine || $isAdmin) {
        $name = trim(($r['first_name'] ?? '') . ' ' . ($r['last_name'] ?? ''));
        $m += [
          'owner'    => $r['owner_user_id'] === null ? null : ($name !== '' ? $name : (string)$r['user_name']),
          'version'  => (string)($info['version'] ?? ''),
          'host'     => (string)($info['host'] ?? ''),
          'os'       => (string)($info['os'] ?? ''),
          'remote'   => is_array($info['remote'] ?? null) ? $info['remote'] : null,   // che cosa accetta la macchina
          'packages' => is_array($info['packages'] ?? null) ? $info['packages'] : [],  // versioni installate
          'comfy_missing' => is_array($info['comfy_missing'] ?? null) ? $info['comfy_missing'] : (object)[],   // flussi non pronti
        ];
        $cmdsSt->execute([$r['worker']]);
        $m['cmds'] = array_map(fn($c) => [
          'cmd_id' => (int)$c['cmd_id'], 'cmd' => $c['cmd'], 'args' => json_decode((string)$c['args'], true) ?: [],
          'status' => $c['status'], 'progress' => $c['progress'] === null ? null : (int)$c['progress'],
          'message' => (string)$c['message'], 'created_at' => $c['created_at'], 'finished_at' => $c['finished_at'],
          'result' => $c['cmd'] === 'log' ? (json_decode((string)$c['result'], true) ?: null) : null,
        ], $cmdsSt->fetchAll(PDO::FETCH_ASSOC));
      }
      $out[] = $m;
    }
    ai_json_ok(['machines' => $out, 'catalog' => $catalog, 'admin' => $isAdmin,
                'required' => (object)ai_required_models($cfg, $root)]);   // modelli protetti e perché
  }

  case 'cmd': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $worker = (string)($in['worker'] ?? '');
    $cmd    = (string)($in['cmd'] ?? '');
    $args   = is_array($in['args'] ?? null) ? $in['args'] : [];
    if (!in_array($cmd, AI_MACHINE_CMDS, true)) ai_json_err(t('ai_machines.err.cmd'), 400);
    // solo il proprietario: l'amministratore guarda, non comanda (§19.1)
    if (ai_machine_owner($pdo, $worker) !== $uid) ai_json_err(t('ai_machines.err.not_owner'), 403);

    // che cosa accetta la macchina (lo dichiara lei a ogni contatto)
    $st = $pdo->prepare("SELECT info FROM ai_workers WHERE worker = ?");
    $st->execute([$worker]);
    $remote = (json_decode((string)$st->fetchColumn(), true) ?: [])['remote'] ?? null;
    if (!is_array($remote) || empty($remote['enabled'])) ai_json_err(t('ai_machines.err.remote_off'), 409);
    if (!in_array($cmd, (array)($remote['cmds'] ?? []), true)) ai_json_err(t('ai_machines.err.cmd_refused', ['cmd' => $cmd]), 409);

    $clean = [];
    if ($cmd === 'ollama_pull' || $cmd === 'ollama_rm') {
      $model = trim((string)($args['model'] ?? ''));
      if (!preg_match('~^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$~', $model)) ai_json_err(t('ai_machines.err.model'), 400);
      $clean = ['model' => $model];
      // modello che serve alla piattaforma, sull'ultima macchina che lo ha: solo con una seconda conferma (force)
      $full = str_contains($model, ':') ? $model : $model . ':latest';
      $why  = ai_required_models($cfg, $root)[$full] ?? null;
      if ($cmd === 'ollama_rm' && $why && empty($args['force'])) {
        $others = 0;
        foreach ($pdo->query("SELECT worker, models FROM ai_workers")->fetchAll(PDO::FETCH_ASSOC) as $w) {
          if ($w['worker'] === $worker) continue;
          $names = ai_model_names(json_decode((string)$w['models'], true) ?: []);
          if (in_array($full, $names, true) || in_array($model, $names, true)) $others++;
        }
        if ($others === 0) {
          http_response_code(409);
          echo json_encode(['success' => false, 'code' => 'model_required_last', 'reasons' => $why,
                            'error' => t('ai_machines.err.model_required_last', ['model' => $model, 'why' => implode(' · ', $why)])],
                           JSON_UNESCAPED_UNICODE);
          exit;
        }
      }
      if ($cmd === 'ollama_rm' && $why) $logForce = !empty($args['force']);
    } elseif ($cmd === 'update' || $cmd === 'uninstall') {
      $p = ai_tools_by_id()[(string)($args['package'] ?? '')] ?? null;
      if (!$p || !ai_machine_pkg_ok($p)) ai_json_err(t('ai_tools.err.not_found'), 404);
      $tgt = ai_machine_pkg_target($p);
      // la macchina dice dove sa installare (es. il worker avviato a mano: solo procedure)
      if (!in_array($tgt, (array)($remote['update_targets'] ?? []), true)) ai_json_err(t('ai_machines.err.target', ['target' => $tgt]), 409);
      if ($cmd === 'uninstall') {
        // procedure e pacchetti di ComfyUI (mai il Bridge, che serve a tutti i flussi)
        if (!in_array($tgt, ['procedure', 'comfyui'], true) || ($p['role'] ?? '') === 'bridge') ai_json_err(t('ai_machines.err.uninstall'), 400);
        $clean = ['package' => (string)$p['id'], 'target' => $tgt];
        // una procedura tolta non resta offerta: la riga si sospende (le scelte restano per la reinstallazione)
        if ($tgt === 'procedure') {
          $pdo->prepare("UPDATE ai_machine_offers SET suspended = 1 WHERE worker = ? AND kind = 'proc' AND name = ?")
              ->execute([$worker, (string)$p['id']]);
        }
      } else {
        [, $sha] = ai_tools_zip($p, $root);
        $clean = ['package' => (string)$p['id'], 'version' => (string)($p['version'] ?? ''), 'sha256' => $sha,
                  'target' => (string)($p['target'] ?? '')];
      }
    } elseif ($cmd === 'log') {
      $clean = ['lines' => max(20, min(500, (int)($args['lines'] ?? 200)))];
    } elseif ($cmd === 'ollama_update') {
      $ver = trim((string)($args['version'] ?? ''));
      if ($ver !== '' && !preg_match('/^\d{1,3}\.\d{1,3}\.\d{1,3}(-rc\d{1,3})?$/', $ver)) ai_json_err(t('ai_machines.err.version'), 400);
      $clean = $ver !== '' ? ['version' => $ver] : [];
    }

    // aggiornare Ollama, riavviare ComfyUI, aggiornare ReseArch Tools interrompono i lavori in corso:
    // si rifiutano finché la macchina ne ha uno (prima la pausa, poi si aspetta la fine) — 2026-12-30
    if (in_array($cmd, ['ollama_update', 'comfyui_restart'], true) || ($cmd === 'update' && ($clean['package'] ?? '') === 'ReseArchTools')
        || ($cmd === 'uninstall' && ($clean['target'] ?? '') === 'comfyui')) {
      $st = $pdo->prepare("SELECT COUNT(*) FROM ai_jobs WHERE worker = ? AND status = 'running'");
      $st->execute([$worker]);
      if ((int)$st->fetchColumn() > 0) ai_json_err(t('ai_machines.err.busy', ['worker' => $worker]), 409);
    }

    // un comando uguale già in attesa o in corso: non si ripete
    $dup = $pdo->prepare("SELECT cmd_id FROM ai_machine_cmds WHERE worker = ? AND cmd = ? AND args = ?
                            AND status IN ('queued','running') LIMIT 1");
    $argsJson = json_encode($clean, JSON_UNESCAPED_UNICODE);
    $dup->execute([$worker, $cmd, $argsJson]);
    if ($id = $dup->fetchColumn()) ai_json_ok(['cmd_id' => (int)$id, 'duplicate' => true]);

    $pdo->prepare("INSERT INTO ai_machine_cmds (worker, user_id, cmd, args, expires_at)
                   VALUES (?, ?, ?, ?, NOW(3) + INTERVAL ? SECOND)")
        ->execute([$worker, $uid, $cmd, $argsJson, AI_CMD_TAKE_S]);
    $id = (int)$pdo->lastInsertId();
    ai_log($uid, 'ai:machine_cmd', 'ai_machine', $id, $worker, ['cmd' => $cmd] + $clean + (!empty($logForce) ? ['force' => true] : []));
    ai_json_ok(['cmd_id' => $id]);
  }

  case 'cancel': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $st = $pdo->prepare("SELECT worker FROM ai_machine_cmds WHERE cmd_id = ?");
    $st->execute([(int)($in['cmd_id'] ?? 0)]);
    $worker = $st->fetchColumn();
    if ($worker === false) ai_json_err(t('ai.err.not_found'), 404);
    if (ai_machine_owner($pdo, (string)$worker) !== $uid) ai_json_err(t('ai_machines.err.not_owner'), 403);
    $pdo->prepare("UPDATE ai_machine_cmds SET status = 'cancelled', finished_at = NOW(3)
                   WHERE cmd_id = ? AND status = 'queued'")->execute([(int)($in['cmd_id'] ?? 0)]);
    ai_json_ok([]);
  }

  // ── pausa: la macchina finisce i lavori presi e non ne prende di nuovi (2026-12-30) ──
  case 'pause': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $worker = (string)($in['worker'] ?? '');
    if (ai_machine_owner($pdo, $worker) !== $uid) ai_json_err(t('ai_machines.err.not_owner'), 403);
    $p = !empty($in['paused']) ? 1 : 0;
    $pdo->prepare("UPDATE ai_machines SET paused = ?, paused_at = IF(? = 1, NOW(3), NULL), paused_by = IF(? = 1, ?, NULL) WHERE worker = ?")
        ->execute([$p, $p, $p, $uid, $worker]);
    ai_log($uid, $p ? 'ai:machine_pause' : 'ai:machine_resume', 'ai_machine', null, $worker);
    ai_json_ok(['paused' => (bool)$p]);
  }

  // ── procedure certificate e disponibilità (§20) ──
  case 'offers': {
    $lang = ra_lang();
    $timeout = (int)($cfg['worker_timeout_s'] ?? 60);
    $procs = [];
    foreach (ai_tools_by_id() as $id => $p) {
      if (($p['target'] ?? '') !== 'procedure') continue;
      $d = $p['description'] ?? '';
      $mf = ai_procedure_manifest($p, $root) ?? [];
      $procs[] = ['id' => $id, 'name' => (string)($p['name'] ?? $id), 'version' => (string)($p['version'] ?? ''),
                  'description' => is_array($d) ? (string)($d[$lang] ?? $d['en'] ?? reset($d)) : (string)$d,
                  'engine' => (string)($mf['engine'] ?? ''), 'inputs' => $mf['inputs'] ?? [], 'outputs' => $mf['outputs'] ?? [],
                  'models' => $mf['models'] ?? [], 'internet' => $mf['internet'] ?? [], 'ui' => $mf['ui'] ?? null];
    }
    // le proprie macchine, anche fuori linea
    $st = $pdo->prepare("SELECT m.worker, w.kinds, w.models, w.info, TIMESTAMPDIFF(SECOND, w.last_seen_at, NOW(3)) AS age_s
                         FROM ai_machines m LEFT JOIN ai_workers w ON w.worker = m.worker
                         WHERE m.owner_user_id = ? ORDER BY m.worker");
    $st->execute([$uid]);
    $mine = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
      $info = json_decode((string)$r['info'], true) ?: [];
      $mine[] = ['worker' => $r['worker'], 'online' => $r['age_s'] !== null && (int)$r['age_s'] <= $timeout,
                 'kinds' => array_values(array_filter(explode(',', (string)$r['kinds']))),
                 'models' => ai_model_names(json_decode((string)$r['models'], true) ?: []),
                 'remote' => is_array($info['remote'] ?? null) ? $info['remote'] : null,
                 'packages' => is_array($info['packages'] ?? null) ? $info['packages'] : [],
                 'comfyui_version' => (string)($info['comfyui_version'] ?? '')];       // per la riga dei flussi
    }
    // offerte sulle proprie macchine, con il nome del gruppo
    $offers = [];
    if ($mine) {
      $names = array_column($mine, 'worker');
      $st = $pdo->prepare("SELECT o.offer_id, o.worker, o.kind, o.name, o.scope, o.scope_id, o.active, o.suspended,
                                  CASE o.scope WHEN 'wp' THEN w.wp_title WHEN 'research' THEN r.res_title ELSE NULL END AS label
                           FROM ai_machine_offers o
                           LEFT JOIN workpackages w ON o.scope = 'wp' AND w.wp_id = o.scope_id
                           LEFT JOIN researches r ON o.scope = 'research' AND r.res_id = o.scope_id
                           WHERE o.worker IN (" . implode(',', array_fill(0, count($names), '?')) . ")
                           ORDER BY o.worker, o.kind, o.name, FIELD(o.scope, 'owner','wp','research','platform'), label");
      $st->execute($names);
      foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $o) {
        $offers[] = ['offer_id' => (int)$o['offer_id'], 'worker' => $o['worker'], 'kind' => $o['kind'], 'name' => $o['name'],
                     'scope' => $o['scope'], 'scope_id' => (int)$o['scope_id'], 'label' => $o['label'],
                     'active' => (int)$o['active'] === 1, 'suspended' => (int)$o['suspended'] === 1];
      }
    }
    // dove l'utente può usare che cosa, e quali di quelle macchine sono in linea
    $online = array_column(ai_active_workers($pdo, $cfg), 'worker');
    ai_json_ok(['procedures' => $procs, 'machines' => $mine, 'offers' => $offers,
                'scopes' => ai_offer_scope_choices($pdo, $uid),
                'available' => (object)ai_offer_available($pdo, $uid), 'online' => $online]);
  }

  // ── disponibilità di una riga (macchina × flusso o procedura) con le regole delle icone (2026-12-30, §19.14) ──
  case 'offer_set': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $worker = (string)($in['worker'] ?? '');
    $kind   = (string)($in['kind'] ?? '');
    $name   = (string)($in['name'] ?? '');
    $op     = (string)($in['op'] ?? '');
    $on     = !empty($in['on']);
    if (ai_machine_owner($pdo, $worker) !== $uid) ai_json_err(t('ai_machines.err.not_owner'), 403);
    if (!in_array($kind, AI_OFFER_KINDS, true)) ai_json_err(t('ai_machines.err.offer'), 400);
    if ($kind === 'proc') {
      $p = ai_tools_by_id()[$name] ?? null;
      if (!$p || ($p['target'] ?? '') !== 'procedure') ai_json_err(t('ai_tools.err.not_found'), 404);
    } else {
      $st = $pdo->prepare("SELECT 1 FROM ai_flows WHERE name = ?");
      $st->execute([$name]);
      if (!$st->fetchColumn()) ai_json_err(t('ai.err.not_found'), 404);
    }
    $rowsSt = $pdo->prepare("SELECT offer_id, scope, scope_id, active, suspended FROM ai_machine_offers WHERE worker = ? AND kind = ? AND name = ?");
    $rowsSt->execute([$worker, $kind, $name]);
    $rows = $rowsSt->fetchAll(PDO::FETCH_ASSOC);
    $susp = $rows ? (int)$rows[0]['suspended'] : 0;                     // lo stato dell'interruttore è di tutta la riga
    $act  = fn($scope) => (bool)array_filter($rows, fn($r) => $r['scope'] === $scope && (int)$r['active'] === 1);
    $ins  = $pdo->prepare("INSERT INTO ai_machine_offers (worker, kind, name, scope, scope_id, active, suspended, created_by)
                           VALUES (?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE active = VALUES(active)");
    $setScope = $pdo->prepare("UPDATE ai_machine_offers SET active = ? WHERE worker = ? AND kind = ? AND name = ? AND scope = ?");
    $setOthers = $pdo->prepare("UPDATE ai_machine_offers SET active = 0 WHERE worker = ? AND kind = ? AND name = ? AND scope <> ?");

    if ($op === 'icon') {
      $scope = (string)($in['scope'] ?? '');
      if (!in_array($scope, AI_OFFER_SCOPES, true)) ai_json_err(t('ai_machines.err.offer'), 400);
      if ($on) {
        // solo tu e piattaforma escludono tutto il resto; ricerche e work package escludono solo tu e piattaforma
        if (($scope === 'research' || $scope === 'wp') && ($act('owner') || $act('platform'))) ai_json_err(t('ai_machines.err.offer_exclusive'), 409);
        if (($scope === 'owner' || $scope === 'platform') && array_filter(AI_OFFER_SCOPES, fn($x) => $x !== $scope && $act($x))) ai_json_err(t('ai_machines.err.offer_exclusive'), 409);
        if ($scope === 'owner' || $scope === 'platform') {
          $ins->execute([$worker, $kind, $name, $scope, 0, 1, $susp, $uid]);
        } else {
          if (!array_filter($rows, fn($r) => $r['scope'] === $scope)) ai_json_err(t('ai_machines.err.offer_pick_first'), 409);
          $setScope->execute([1, $worker, $kind, $name, $scope]);
        }
      } else {
        $setScope->execute([0, $worker, $kind, $name, $scope]);
      }
    } elseif ($op === 'pick') {
      $scope = (string)($in['scope'] ?? '');
      $sid   = (int)($in['scope_id'] ?? 0);
      if ($scope !== 'research' && $scope !== 'wp') ai_json_err(t('ai_machines.err.offer'), 400);
      if ($on) {
        // il proprietario sceglie solo i gruppi di cui fa parte; il gruppo nuovo è acceso se l'icona lo è
        if (!in_array($sid, ai_offer_memberships($pdo, $uid)[$scope], true)) ai_json_err(t('ai_machines.err.offer_scope'), 403);
        $ins->execute([$worker, $kind, $name, $scope, $sid, $act($scope) ? 1 : 0, $susp, $uid]);
      } else {
        $pdo->prepare("DELETE FROM ai_machine_offers WHERE worker = ? AND kind = ? AND name = ? AND scope = ? AND scope_id = ?")
            ->execute([$worker, $kind, $name, $scope, $sid]);
      }
    } elseif ($op === 'switch') {
      if ($on && !$rows) {
        $ins->execute([$worker, $kind, $name, 'owner', 0, 1, 0, $uid]);         // prima accensione: solo tu
      } else {
        $pdo->prepare("UPDATE ai_machine_offers SET suspended = ? WHERE worker = ? AND kind = ? AND name = ?")
            ->execute([$on ? 0 : 1, $worker, $kind, $name]);
      }
    } else {
      ai_json_err(t('ai_machines.err.offer'), 400);
    }
    ai_log($uid, 'ai:offer_set', 'ai_machine', null, $worker, compact('kind', 'name', 'op', 'on') + array_intersect_key($in, ['scope' => 1, 'scope_id' => 1]));
    ai_json_ok([]);
  }

  // ── requisiti di un flusso ricavati da una macchina dove è pronto (2026-12-31, §19.19) ──
  case 'flow_env': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    if (!$isAdmin) ai_json_err(t('ai.err.admin_only'), 403);
    $worker = (string)($in['worker'] ?? '');
    $flow   = (string)($in['flow'] ?? '');
    if (ai_machine_owner($pdo, $worker) !== $uid) ai_json_err(t('ai_machines.err.not_owner'), 403);
    $st = $pdo->prepare("SELECT 1 FROM ai_flows WHERE name = ?");
    $st->execute([$flow]);
    if (!$st->fetchColumn()) ai_json_err(t('ai.err.not_found'), 404);
    $st = $pdo->prepare("SELECT info, models FROM ai_workers WHERE worker = ?");
    $st->execute([$worker]);
    $w = $st->fetch(PDO::FETCH_ASSOC) ?: [];
    $remote = (json_decode((string)($w['info'] ?? ''), true) ?: [])['remote'] ?? null;
    if (!is_array($remote) || empty($remote['enabled']) || !in_array('comfy_env', (array)($remote['cmds'] ?? []), true)) {
      ai_json_err(t('ai_machines.err.cmd_refused', ['cmd' => 'comfy_env']), 409);
    }
    if (!in_array('comfy:' . $flow, ai_model_names(json_decode((string)($w['models'] ?? ''), true) ?: []), true)) {
      ai_json_err(t('ai_machines.err.flow_not_ready', ['flow' => $flow, 'worker' => $worker]), 409);
    }
    $pdo->prepare("INSERT INTO ai_machine_cmds (worker, user_id, cmd, args, expires_at) VALUES (?, ?, 'comfy_env', ?, NOW(3) + INTERVAL ? SECOND)")
        ->execute([$worker, $uid, json_encode(['flow' => $flow], JSON_UNESCAPED_UNICODE), AI_CMD_TAKE_S]);
    $id = (int)$pdo->lastInsertId();
    ai_log($uid, 'ai:machine_cmd', 'ai_machine', $id, $worker, ['cmd' => 'comfy_env', 'flow' => $flow]);
    ai_json_ok(['cmd_id' => $id]);
  }

  // ── nodi di un flusso ComfyUI su una macchina propria: installare / togliere (2026-12-30, §19.14) ──
  case 'flow_install':
  case 'flow_uninstall': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $worker = (string)($in['worker'] ?? '');
    $flow   = (string)($in['flow'] ?? '');
    if (ai_machine_owner($pdo, $worker) !== $uid) ai_json_err(t('ai_machines.err.not_owner'), 403);
    $st = $pdo->prepare("SELECT info FROM ai_workers WHERE worker = ?");
    $st->execute([$worker]);
    $info = json_decode((string)$st->fetchColumn(), true) ?: [];
    $remote = $info['remote'] ?? null;
    if (!is_array($remote) || empty($remote['enabled'])) ai_json_err(t('ai_machines.err.remote_off'), 409);
    if (!in_array('comfyui', (array)($remote['update_targets'] ?? []), true)) ai_json_err(t('ai_machines.err.target', ['target' => 'comfyui']), 409);
    $installed = is_array($info['packages'] ?? null) ? $info['packages'] : [];
    $all = ai_tools_by_id();
    $forFlow = array_filter($all, fn($p) => ($p['target'] ?? '') === 'comfyui' && in_array($flow, array_map('strval', (array)($p['flows'] ?? [])), true));
    $queue = []; $models = []; $manual = [];
    if ($action === 'flow_install') {
      // il Bridge (serve a tutti i flussi) e i pacchetti di nodi del flusso, se mancano o sono vecchi
      foreach ($all as $id => $p) {
        if (($p['target'] ?? '') === 'comfyui' && ($p['role'] ?? '') === 'bridge') $forFlow[$id] = $p;
      }
      foreach ($forFlow as $id => $p) if (($installed[$id] ?? '') !== (string)($p['version'] ?? '')) $queue[] = ['update', $p];
      // modelli che il worker dice mancanti («file X»): si scaricano se c'è l'URL nei requisiti, il sito è ammesso e
      // ReseArch Publish ha registrato la cartella; altrimenti si copiano a mano (2026-12-31)
      $missing = [];
      foreach ((array)(($info['comfy_missing'] ?? [])[$flow] ?? []) as $m) {
        if (is_string($m) && str_starts_with($m, 'file ')) $missing[] = substr($m, 5);
      }
      if ($missing) {
        $st = $pdo->prepare("SELECT env, sources FROM ai_flows WHERE name = ?");
        $st->execute([$flow]);
        $fr = $st->fetch(PDO::FETCH_ASSOC) ?: [];
        $env = json_decode((string)($fr['env'] ?? ''), true) ?: [];
        $src = json_decode((string)($fr['sources'] ?? ''), true) ?: [];
        $hosts = array_map('strtolower', (array)($cfg['model_hosts'] ?? AI_MODEL_HOSTS));
        $okHost = function (string $url) use ($hosts): bool {
          $h = strtolower((string)parse_url($url, PHP_URL_HOST));
          foreach ($hosts as $x) if ($h === $x || str_ends_with($h, '.' . $x)) return true;
          return false;
        };
        $canDl = in_array('comfy_model', (array)($remote['cmds'] ?? []), true);
        foreach ($missing as $file) {
          $folder = $env['files'][$file]['folder'] ?? null;
          $url = (string)($src[$file] ?? '');
          if (!$canDl || !$folder || $url === '' || !str_starts_with($url, 'https://') || !$okHost($url)) { $manual[] = $file; continue; }
          $models[] = ['file' => $file, 'folder' => (string)$folder, 'url' => $url,
                       'size' => is_numeric($env['files'][$file]['size'] ?? null) ? (float)$env['files'][$file]['size'] : null];
        }
      }
    } else {
      $pdo->prepare("UPDATE ai_machine_offers SET suspended = 1 WHERE worker = ? AND kind = 'comfy' AND name = ?")->execute([$worker, $flow]);
      // solo i pacchetti che servono a questo flusso e a nessun altro (mai il Bridge)
      foreach ($forFlow as $id => $p) {
        $fl = array_map('strval', (array)($p['flows'] ?? []));
        if (($p['role'] ?? '') !== 'bridge' && $fl === [$flow] && isset($installed[$id])) $queue[] = ['uninstall', $p];
      }
      if ($queue) {
        $st = $pdo->prepare("SELECT COUNT(*) FROM ai_jobs WHERE worker = ? AND status = 'running'");
        $st->execute([$worker]);
        if ((int)$st->fetchColumn() > 0) ai_json_err(t('ai_machines.err.busy', ['worker' => $worker]), 409);
      }
    }
    $insCmd = $pdo->prepare("INSERT INTO ai_machine_cmds (worker, user_id, cmd, args, expires_at) VALUES (?, ?, ?, ?, NOW(3) + INTERVAL ? SECOND)");
    foreach ($queue as [$c, $p]) {
      if ($c === 'update') {
        [, $sha] = ai_tools_zip($p, $root);
        $args = ['package' => (string)$p['id'], 'version' => (string)($p['version'] ?? ''), 'sha256' => $sha, 'target' => 'comfyui'];
      } else {
        $args = ['package' => (string)$p['id'], 'target' => 'comfyui'];
      }
      $insCmd->execute([$worker, $uid, $c, json_encode($args, JSON_UNESCAPED_UNICODE), AI_CMD_TAKE_S]);
      ai_log($uid, 'ai:machine_cmd', 'ai_machine', (int)$pdo->lastInsertId(), $worker, ['cmd' => $c, 'flow' => $flow] + $args);
    }
    // i download possono restare in fila a lungo (un file alla volta): scadenza di un giorno invece di 10 minuti
    foreach ($models as $m) {
      $insCmd->execute([$worker, $uid, 'comfy_model', json_encode(['flow' => $flow] + $m, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), 86400]);
      ai_log($uid, 'ai:machine_cmd', 'ai_machine', (int)$pdo->lastInsertId(), $worker, ['cmd' => 'comfy_model', 'flow' => $flow, 'file' => $m['file']]);
    }
    ai_json_ok(['queued' => count($queue) + count($models), 'packages' => array_map(fn($q) => (string)$q[1]['id'], $queue),
                'models' => array_column($models, 'file'), 'manual' => $manual]);
  }
}
ai_json_err(t('ai.err.unknown_action', ['action' => $action]));
