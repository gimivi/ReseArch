<?php
// =============================================================================
// api/ai_file.php — scarica un file della coda AI (risultato di un flusso ComfyUI)
// =============================================================================
// _doc/arch-server-ai-spark.md §15.  GET ?t=<token>&n=<nome.ext>
// Solo il proprietario (sessione o token personale Bearer rat_…). L'URL finisce con il nome vero
// del file: i caricatori 3D (glb, obj, ply…) riconoscono il formato dall'estensione.
// I file restano files_retention_days giorni (7), poi spariscono.
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');

$isToken = str_starts_with((string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? ''), 'Bearer rat_');
if (!$isToken && session_status() === PHP_SESSION_NONE) session_start();

require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/visibility.php';
require_once __DIR__ . '/app_catalog.php';
require_once __DIR__ . '/ai_common.php';
require_once __DIR__ . '/db.php';

$cfg = ai_cfg();
if (!$cfg) ai_json_err(t('ai.err.unavailable'), 503);
$uid = ai_require_user($pdo);
session_write_close();

$token = (string)($_GET['t'] ?? '');
if (!preg_match('/^[a-f0-9]{32}$/', $token)) ai_json_err(t('ai.err.not_found'), 404);
$st = $pdo->prepare("SELECT path, name, size FROM ai_files WHERE token = ? AND user_id = ? AND complete = 1 AND expires_at > NOW()");
$st->execute([$token, $uid]);
$f = $st->fetch(PDO::FETCH_ASSOC);
$p = $f ? ai_files_dir($cfg) . '/' . $f['path'] : '';
if (!$f || !is_file($p)) ai_json_err(t('ai.err.file_gone'), 404);

$ext  = strtolower(pathinfo($f['name'], PATHINFO_EXTENSION));
$mime = ['png' => 'image/png', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'webp' => 'image/webp',
         'glb' => 'model/gltf-binary', 'gltf' => 'model/gltf+json', 'obj' => 'text/plain', 'ply' => 'application/octet-stream',
         'exr' => 'image/x-exr', 'mp4' => 'video/mp4', 'webm' => 'video/webm'][$ext] ?? 'application/octet-stream';
header('Content-Type: ' . $mime);
header('Content-Length: ' . filesize($p));
header('Content-Disposition: inline; filename="' . $f['name'] . '"');
header('Cache-Control: private, max-age=3600');
header('X-Content-Type-Options: nosniff');
readfile($p);
