<?php
// =============================================================================
// api/ai_tools.php — pacchetti scaricabili del menu «AI tools» (programmi portable)
// =============================================================================
// Catalogo: tools/catalog.json (sorgenti in tools/packages/ e integrations/; la cartella tools/
// non è raggiungibile direttamente: tools/web.config, tools/.htaccess). Abilitazione 'ai_server'.
// Vale con la sessione del browser o con un token personale (Bearer rat_…, per il futuro gestore).
//
//   GET action=list                → [{id, name, version, description, size, sha256}]
//   GET action=download&id=<id>    → lo zip <id>-<version>.zip  (intestazione X-Content-SHA256)
//
// Lo zip si costruisce alla prima richiesta e resta in una cartella temporanea finché i file
// non cambiano (chiave: nomi, date e dimensioni dei file).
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
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/log_tool.php';

$uid = ai_require_user($pdo);
session_write_close();

require_once __DIR__ . '/ai_tools_lib.php';
$root = realpath(__DIR__ . '/..');

$action = (string)($_GET['action'] ?? '');
$byId = ai_tools_by_id();

switch ($action) {
  case 'list': {
    $lang = ra_lang();
    $out = [];
    foreach ($byId as $id => $p) {
      [, $sha, $size] = ai_tools_zip($p, $root);
      $d = $p['description'] ?? '';
      $out[] = ['id' => $id, 'name' => (string)($p['name'] ?? $id), 'version' => (string)($p['version'] ?? ''),
                'description' => is_array($d) ? (string)($d[$lang] ?? $d['en'] ?? reset($d)) : (string)$d,
                'size' => $size, 'sha256' => $sha,
                // target comfyui: si installa in ComfyUI/custom_nodes; role: bridge | nodes; flows: flussi che lo usano
                'target' => (string)($p['target'] ?? ''), 'role' => (string)($p['role'] ?? ''),
                'flows' => array_values(array_map('strval', (array)($p['flows'] ?? []))),
                // tab: scheda di AI tools in cui compare (ollama; vuoto = Programmi, o ComfyUI per role nodes)
                'tab' => (string)($p['tab'] ?? ''),
                // sistemi operativi su cui gira (icone in AI tools), 2026-12-31
                'os' => array_values(array_intersect(['windows', 'linux', 'macos'], array_map('strval', (array)($p['os'] ?? []))))];
    }
    ai_json_ok($out);
  }

  case 'download': {
    $p = $byId[(string)($_GET['id'] ?? '')] ?? null;
    if (!$p) ai_json_err(t('ai_tools.err.not_found'), 404);
    [$zip, $sha, $size] = ai_tools_zip($p, $root);
    ai_log($uid, 'ai:tool_download', 'ai_tool', null, (string)$p['id'], ['version' => (string)($p['version'] ?? '')]);
    $fname = preg_replace('/[^A-Za-z0-9_.-]/', '', $p['id'] . '-' . ($p['version'] ?? '')) . '.zip';
    header('Content-Type: application/zip');
    header('Content-Length: ' . $size);
    header('Content-Disposition: attachment; filename="' . $fname . '"');
    header('X-Content-SHA256: ' . $sha);
    readfile($zip);
    exit;
  }
}
ai_json_err(t('ai.err.unknown_action', ['action' => $action]));
