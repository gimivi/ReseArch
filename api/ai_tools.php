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

const AI_TOOLS_ROOTS = ['tools/packages/', 'integrations/'];
$root = realpath(__DIR__ . '/..');

/** Catalogo letto da tools/catalog.json. */
function ai_tools_catalog(): array {
  $f = __DIR__ . '/../tools/catalog.json';
  $c = is_file($f) ? json_decode((string)file_get_contents($f), true) : null;
  return is_array($c['packages'] ?? null) ? $c['packages'] : [];
}

/** File del pacchetto: [nome nello zip => percorso assoluto]. Solo dentro AI_TOOLS_ROOTS. */
function ai_tools_files(array $pkg, string $root): array {
  $out = [];
  foreach ((array)($pkg['files'] ?? []) as $name => $rel) {
    $rel = str_replace('\\', '/', (string)$rel);
    $name = str_replace('\\', '/', (string)$name);
    if (str_contains($rel, '..') || str_contains($name, '..')) continue;
    $ok = false;
    foreach (AI_TOOLS_ROOTS as $r) if (str_starts_with($rel, $r)) $ok = true;
    if (!$ok) continue;
    $abs = $root . '/' . $rel;
    if (str_ends_with($rel, '/')) {
      if (!is_dir($abs)) continue;
      $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($abs, FilesystemIterator::SKIP_DOTS));
      foreach ($it as $f) {
        if (!$f->isFile()) continue;
        // niente cache di Python né flussi pubblicati della macchina di sviluppo
        if (preg_match('~[\\\\/](__pycache__|published)[\\\\/]|\.pyc$~', $f->getPathname())) continue;
        $sub = str_replace('\\', '/', substr($f->getPathname(), strlen($abs)));
        $out[rtrim($name, '/') . '/' . ltrim($sub, '/')] = $f->getPathname();
      }
    } elseif (is_file($abs)) {
      $out[$name] = $abs;
    }
  }
  ksort($out);
  return $out;
}

/** Zip del pacchetto (costruito se manca): [percorso, sha256, dimensione]. */
function ai_tools_zip(array $pkg, string $root): array {
  if (!class_exists('ZipArchive')) ai_json_err(t('ai_tools.err.zip'), 500);
  $files = ai_tools_files($pkg, $root);
  if (!$files) ai_json_err(t('ai_tools.err.not_found'), 404);
  $key = (string)$pkg['id'] . '|' . (string)($pkg['version'] ?? '');
  foreach ($files as $n => $p) $key .= "|$n:" . filemtime($p) . ':' . filesize($p);
  $dir = sys_get_temp_dir() . '/research_ai_tools';
  if (!is_dir($dir)) @mkdir($dir, 0700, true);
  $zip = $dir . '/' . preg_replace('/[^A-Za-z0-9_-]/', '', (string)$pkg['id']) . '-' . sha1($key) . '.zip';
  if (!is_file($zip)) {
    $tmp = $zip . '.' . bin2hex(random_bytes(4)) . '.tmp';
    $z = new ZipArchive();
    if ($z->open($tmp, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) ai_json_err(t('ai_tools.err.zip'), 500);
    $top = preg_replace('/[^A-Za-z0-9_-]/', '', (string)$pkg['id']) . '/';
    foreach ($files as $n => $p) $z->addFile($p, $top . $n);
    $z->close();
    @rename($tmp, $zip);
  }
  return [$zip, hash_file('sha256', $zip), filesize($zip)];
}

$action = (string)($_GET['action'] ?? '');
$byId = [];
foreach (ai_tools_catalog() as $p) if (is_array($p) && !empty($p['id'])) $byId[(string)$p['id']] = $p;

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
                'flows' => array_values(array_map('strval', (array)($p['flows'] ?? [])))];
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
