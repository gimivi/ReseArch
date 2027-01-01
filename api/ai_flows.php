<?php
// =============================================================================
// api/ai_flows.php — catalogo dei flussi ComfyUI forniti da ReseArch
// =============================================================================
// _doc/arch-server-ai-spark.md §5. Nella coda si eseguono SOLO questi flussi (kind 'comfy').
// Un flusso nasce in ComfyUI con i nodi del pacchetto research_bridge e ReseArch Publish
// (file in custom_nodes/research_bridge/published/); l'amministratore lo carica qui da AI tools.
//
//   GET  action=list                         → [{name, description, version, inputs, outputs, workers}]
//                                              (amministratore: anche disattivati, requisiti, ambiente di
//                                              pubblicazione, URL dei modelli, stato di ogni macchina)
//   POST action=upload   (multipart: file, description)  solo amministratore → {name, version}
//   POST action=enable   {name, enabled}                 solo amministratore
//   POST action=delete   {name}                          solo amministratore
//   POST action=sources  {name, sources:{file: url}}     solo amministratore: URL di download dei modelli (§15.2)
//   GET  action=workflow&name=…                          solo amministratore: workflow da aprire in ComfyUI
//   GET  action=queue_state                              solo amministratore → pausa, worker, lavori in corso
//   POST action=pause    {minutes}  /  action=resume     solo amministratore: pausa della coda per
//        caricare i file della coda (api/ai_jobs.php…) senza l'errore FTP 550 (§16)
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

$isToken = str_starts_with((string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''), 'Bearer rat_');
if (!$isToken && session_status() === PHP_SESSION_NONE) session_start();

require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/visibility.php';
require_once __DIR__ . '/app_catalog.php';
require_once __DIR__ . '/ai_common.php';
require_once __DIR__ . '/ai_offers_lib.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/log_tool.php';

$cfg = ai_cfg();
if (!$cfg) ai_json_err(t('ai.err.unavailable'), 503);
$uid = ai_require_user($pdo);
// amministratore della piattaforma, solo con la sessione del browser (un token non gestisce il catalogo)
$isAdmin = !$isToken && (($_SESSION['user']['user_type'] ?? '') === 'X') && !isset($_SESSION['impersonator']);
session_write_close();

$action = (string)($_GET['action'] ?? '');
$isPost = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';
$in = ($isPost && str_contains((string)($_SERVER['CONTENT_TYPE'] ?? ''), 'application/json'))
    ? (json_decode((string)file_get_contents('php://input'), true) ?: []) : [];
$needAdmin = function () use ($isAdmin, $isPost, $action) {
  if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
  if (!$isAdmin) ai_json_err(t('ai.err.admin_only'), 403);
};

switch ($action) {
  case 'list': {
    // macchine attive che sanno eseguire ogni flusso (dichiarano il modello comfy:<nome>)
    $by = [];
    $comfyWorkers = [];   // macchine attive con ComfyUI (per lo stato di ogni flusso)
    foreach (ai_active_workers($pdo, $cfg) as $w) {
      foreach (ai_model_names($w['models']) as $m) {
        if (str_starts_with($m, 'comfy:')) $by[substr($m, 6)][] = $w['worker'];
      }
      if (!empty($w['info']['comfyui'])) $comfyWorkers[] = $w;
    }
    // per chi usa i flussi: solo le macchine che lo offrono a lui (§20.3); l'amministratore vede le macchine pronte
    $avail = ai_offer_available($pdo, $uid);
    $sql = "SELECT name, description, inputs, outputs, requires, env, sources, workflow IS NOT NULL AS has_workflow,
                   version, enabled, updated_at FROM ai_flows"
         . ($isAdmin ? "" : " WHERE enabled = 1") . " ORDER BY name";
    $out = [];
    foreach ($pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC) as $f) {
      $r = ['name' => $f['name'], 'description' => $f['description'], 'version' => (int)$f['version'],
            'inputs' => json_decode((string)$f['inputs'], true) ?: [], 'outputs' => json_decode((string)$f['outputs'], true) ?: [],
            'workers' => array_values(array_intersect($by[$f['name']] ?? [], $avail['comfy|' . $f['name']] ?? []))];
      if ($isAdmin) {
        $r['enabled'] = (bool)$f['enabled'];
        $r['requires'] = json_decode((string)$f['requires'], true) ?: [];
        $r['env'] = json_decode((string)$f['env'], true) ?: null;
        $r['sources'] = json_decode((string)$f['sources'], true) ?: (object)[];
        $r['has_workflow'] = (bool)$f['has_workflow'];
        $r['updated_at'] = $f['updated_at'];
        // stato per macchina: pronta, mancanze dichiarate dal lavoratore, oppure non ancora controllato
        $r['machines'] = [];
        foreach ($comfyWorkers as $w) {
          $miss = $w['info']['comfy_missing'][$f['name']] ?? null;
          $r['machines'][] = ['worker' => $w['worker'], 'comfyui' => $w['info']['comfyui_version'] ?? null,
                              'ready' => in_array($w['worker'], $by[$f['name']] ?? [], true),
                              'missing' => is_array($miss) ? array_values(array_slice($miss, 0, 30)) : null];
        }
      }
      $out[] = $r;
    }
    ai_json_ok(['flows' => $out, 'admin' => $isAdmin]);
  }

  case 'upload': {
    $needAdmin();
    $file = $_FILES['file'] ?? null;
    if (!$file || ($file['error'] ?? 1) !== UPLOAD_ERR_OK) ai_json_err(t('ai.flows.err.file'));
    if ((int)$file['size'] > 8 * 1024 * 1024) ai_json_err(t('ai.err.too_big'), 413);
    $data = json_decode((string)file_get_contents($file['tmp_name']), true);
    if (!is_array($data)) ai_json_err(t('ai.flows.err.json'));
    // copia pubblicata di research_bridge ({name, saved, prompt}) oppure il solo formato API
    $prompt = is_array($data['prompt'] ?? null) ? $data['prompt'] : $data;
    if (isset($prompt['nodes']) && isset($prompt['links'])) ai_json_err(t('ai.flows.err.ui_format'));
    $name = (string)($data['name'] ?? '');
    if ($name === '') {
      foreach ($prompt as $n) if (is_array($n) && ($n['class_type'] ?? '') === AI_FLOW_PUBLISH) $name = (string)($n['inputs']['name'] ?? '');
    }
    if ($name === '') $name = pathinfo((string)$file['name'], PATHINFO_FILENAME);
    $name = trim((string)preg_replace('/[^A-Za-z0-9._-]+/', '-', $name), '-.');   // anche nel nome del modello comfy:<nome>
    if ($name === '' || strlen($name) > 80) ai_json_err(t('ai.flows.err.name'));
    try {
      [$prompt, $inputs, $outputs, $req] = ai_flow_parse($prompt);
    } catch (RuntimeException $e) {
      ai_json_err(t('ai.flows.err.parse', ['msg' => $e->getMessage()]));
    }
    $desc = mb_substr(trim((string)($_POST['description'] ?? '')), 0, 1000);
    $j = fn($v) => json_encode($v, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    // requisiti e workflow UI scritti da ReseArch Publish (versioni recenti di research_bridge); senza, NULL
    $env = is_array($data['env'] ?? null) ? ai_flow_env($data['env']) : null;
    $wf  = is_array($data['workflow'] ?? null) && isset($data['workflow']['nodes']) ? $j($data['workflow']) : null;
    $pdo->prepare("INSERT INTO ai_flows (name, description, prompt, inputs, outputs, requires, env, workflow, version, updated_by)
                   VALUES (?,?,?,?,?,?,?,?,1,?)
                   ON DUPLICATE KEY UPDATE description = IF(VALUES(description) = '', description, VALUES(description)),
                     prompt = VALUES(prompt), inputs = VALUES(inputs), outputs = VALUES(outputs),
                     requires = VALUES(requires), env = VALUES(env), workflow = VALUES(workflow),
                     version = version + 1, updated_by = VALUES(updated_by)")
        ->execute([$name, $desc, $j($prompt), $j($inputs), $j($outputs), $j($req), $env ? $j($env) : null, $wf, $uid]);
    $st = $pdo->prepare("SELECT version FROM ai_flows WHERE name = ?");
    $st->execute([$name]);
    $ver = (int)$st->fetchColumn();
    log_activity('ai:flow_upload', 'ai_flow', null, $name, ['version' => $ver]);
    ai_json_ok(['name' => $name, 'version' => $ver, 'inputs' => $inputs, 'outputs' => $outputs, 'requires' => $req]);
  }

  case 'enable': {
    $needAdmin();
    $st = $pdo->prepare("UPDATE ai_flows SET enabled = ? WHERE name = ?");
    $st->execute([!empty($in['enabled']) ? 1 : 0, (string)($in['name'] ?? '')]);
    ai_json_ok(['changed' => $st->rowCount()]);
  }

  case 'queue_state': {
    if (!$isAdmin) ai_json_err(t('ai.err.admin_only'), 403);
    $running = (int)$pdo->query("SELECT COUNT(*) FROM ai_jobs WHERE status = 'running'")->fetchColumn();
    $queued  = (int)$pdo->query("SELECT COUNT(*) FROM ai_jobs WHERE status = 'queued'")->fetchColumn();
    ai_json_ok(ai_queue_pause_state($cfg) + ['running' => $running, 'queued' => $queued,
               'workers' => array_column(ai_active_workers($pdo, $cfg), 'worker')]);
  }

  case 'pause': {
    $needAdmin();
    $min = max(1, min(60, (int)($in['minutes'] ?? 15)));
    ai_queue_pause_set($cfg, $min * 60);
    log_activity('ai:queue_pause', 'ai_queue', null, 'pause', ['minutes' => $min]);
    ai_json_ok(ai_queue_pause_state($cfg));
  }

  case 'resume': {
    $needAdmin();
    ai_queue_pause_set($cfg, 0);
    log_activity('ai:queue_pause', 'ai_queue', null, 'resume', null);
    ai_json_ok(ai_queue_pause_state($cfg));
  }

  case 'sources': {
    // URL di download dei file di modello del flusso (solo https, solo file fra i requisiti; vuoto = tolto)
    $needAdmin();
    $st = $pdo->prepare("SELECT requires, sources FROM ai_flows WHERE name = ?");
    $st->execute([(string)($in['name'] ?? '')]);
    $f = $st->fetch(PDO::FETCH_ASSOC);
    if (!$f) ai_json_err(t('ai.flows.err.not_found'), 404);
    $files = (json_decode((string)$f['requires'], true) ?: [])['files'] ?? [];
    $src = json_decode((string)$f['sources'], true) ?: [];
    foreach ((array)($in['sources'] ?? []) as $file => $url) {
      $file = (string)$file; $url = trim((string)$url);
      if (!in_array($file, $files, true)) continue;
      if ($url === '') { unset($src[$file]); continue; }
      if (strlen($url) > 1000 || !str_starts_with($url, 'https://') || !filter_var($url, FILTER_VALIDATE_URL)) {
        ai_json_err(t('ai.flows.err.url', ['file' => $file]));
      }
      $src[$file] = $url;
    }
    $pdo->prepare("UPDATE ai_flows SET sources = ? WHERE name = ?")
        ->execute([$src ? json_encode($src, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) : null, (string)$in['name']]);
    log_activity('ai:flow_sources', 'ai_flow', null, (string)$in['name'], ['files' => array_keys($src)]);
    ai_json_ok(['sources' => $src ?: (object)[]]);
  }

  case 'workflow': {
    // workflow completo (formato UI) da aprire in ComfyUI: trascinare il file nella finestra
    if (!$isAdmin) ai_json_err(t('ai.err.admin_only'), 403);
    $st = $pdo->prepare("SELECT name, workflow FROM ai_flows WHERE name = ? AND workflow IS NOT NULL");
    $st->execute([(string)($_GET['name'] ?? '')]);
    $f = $st->fetch(PDO::FETCH_ASSOC);
    if (!$f) ai_json_err(t('ai.flows.err.not_found'), 404);
    header('Content-Disposition: attachment; filename="' . $f['name'] . '.json"');
    echo $f['workflow'];
    exit;
  }

  case 'delete': {
    $needAdmin();
    $st = $pdo->prepare("DELETE FROM ai_flows WHERE name = ?");
    $st->execute([(string)($in['name'] ?? '')]);
    if ($st->rowCount()) log_activity('ai:flow_delete', 'ai_flow', null, (string)$in['name'], null);
    ai_json_ok(['deleted' => $st->rowCount()]);
  }
}
ai_json_err(t('ai.err.unknown_action', ['action' => $action]));
