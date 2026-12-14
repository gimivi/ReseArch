<?php
// =============================================================================
// api/ai_tokens.php — token personali per i programmi che usano il server AI
// =============================================================================
// _doc/arch-server-ai-spark.md §13, _doc/arch-mcp.md §5.3. Solo con la sessione del browser (un token non crea
// token), mai ospiti, mai durante «Accedi come». Scope 'ai' con l'abilitazione 'ai_server'; scope 'read'/'write'
// (assistenti esterni, MCP) con l'abilitazione 'mcp'. I token rilasciati via OAuth (grant_id) non si vedono qui:
// stanno in «Applicazioni autorizzate».
//
//   GET  action=list                     → [{token_id, name, hint, scopes, created_at, last_used_at}]
//   POST action=create  {name, mcp?, write?, days?} → {token_id, token, expires_at}   il token in chiaro, mostrato UNA volta;
//                                          days = giorni di validità (30, 90, 180, 365; 0 = nessuna scadenza;
//                                          predefinito 90, _doc/arch-mcp.md §5.2);
//                                          mcp = true: scope 'ai read' (anche API della piattaforma e server
//                                          MCP in sola lettura, _doc/arch-mcp.md §5.2), altrimenti 'ai'
//   POST action=revoke  {token_id}       → {revoked}
//
// Il token (rat_ + 48 cifre esadecimali) vale per la coda AI (scope 'ai') e, se creato con mcp,
// anche per api/mcp.php e gli endpoint che includono api/auth.php (scope 'read');
// sul server resta solo la sua impronta SHA-256.
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

if (session_status() === PHP_SESSION_NONE) session_start();
require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/visibility.php';
require_once __DIR__ . '/app_catalog.php';
require_once __DIR__ . '/ai_common.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/log_tool.php';

const AI_MAX_TOKENS_PER_USER = 10;
const AI_TOKEN_DAYS = [30, 90, 180, 365, 0];   // scelte di validità in giorni; 0 = nessuna scadenza

// solo sessione: un'intestazione Bearer qui non vale
unset($_SERVER['HTTP_AUTHORIZATION'], $_SERVER['REDIRECT_HTTP_AUTHORIZATION']);
$tkUser = $_SESSION['user'] ?? null;
if (!ra_session_user_ok($tkUser) || !empty($tkUser['guest']) || (int)($tkUser['id'] ?? 0) <= 0) ai_json_err(t('ai.err.login'), 401);
$tkCaps = user_caps($pdo, $tkUser);
$hasAi  = ai_cfg() !== null && user_has_perm($tkCaps, 'ai_server');
$hasMcp = user_has_perm($tkCaps, 'mcp');
if (!$hasAi && !$hasMcp) ai_json_err(t('ai.err.no_perm'), 403);
$uid = (int)$tkUser['id'];
if (isset($_SESSION['impersonator'])) ai_json_err(t('ai.err.token_impersonating'), 403);
session_write_close();

$action = (string)($_GET['action'] ?? '');
$isPost = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';
$in = $isPost ? (json_decode((string)file_get_contents('php://input'), true) ?: []) : [];

switch ($action) {
  case 'list': {
    // anche i token scaduti (non revocati): si vedono come tali e si possono togliere
    $st = $pdo->prepare("SELECT token_id, name, hint, scopes, created_at, last_used_at, expires_at,
                                (expires_at IS NOT NULL AND expires_at <= NOW()) AS expired
                         FROM ai_user_tokens WHERE user_id = ? AND grant_id IS NULL AND revoked_at IS NULL ORDER BY token_id DESC");
    $st->execute([$uid]);
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);
    foreach ($rows as &$r) $r['expired'] = (bool)$r['expired'];
    unset($r);
    ai_json_ok($rows);
  }

  case 'create': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $name = trim((string)($in['name'] ?? ''));
    if ($name === '' || mb_strlen($name) > 100) ai_json_err(t('ai.err.token_name'));
    $days = array_key_exists('days', $in) ? (int)$in['days'] : 90;
    if (!in_array($days, AI_TOKEN_DAYS, true)) ai_json_err(t('ai.err.token_days'));
    // nel limite contano solo i token ancora validi
    $st = $pdo->prepare("SELECT COUNT(*) FROM ai_user_tokens WHERE user_id = ? AND grant_id IS NULL AND revoked_at IS NULL
                         AND (expires_at IS NULL OR expires_at > NOW())");
    $st->execute([$uid]);
    if ((int)$st->fetchColumn() >= AI_MAX_TOKENS_PER_USER) ai_json_err(t('ai.err.token_too_many', ['n' => AI_MAX_TOKENS_PER_USER]), 429);
    $token = 'rat_' . bin2hex(random_bytes(24));
    // mcp: anche lettura della piattaforma; write (solo con mcp): anche gli strumenti di scrittura (arch-mcp.md §18)
    $wantMcp = !empty($in['mcp']);
    if ($wantMcp && !$hasMcp) ai_json_err(t('oauth.err.no_perm'), 403);
    if (!$wantMcp && !$hasAi) ai_json_err(t('ai.err.no_perm'), 403);
    $scopes = trim(($hasAi ? 'ai ' : '') . ($wantMcp ? (!empty($in['write']) ? 'read write' : 'read') : ''));
    // scadenza con l'orologio di MySQL, lo stesso dei controlli (expires_at > NOW()): niente scarti di fuso
    $pdo->prepare("INSERT INTO ai_user_tokens (user_id, name, token_sha256, hint, scopes, expires_at)
                   VALUES (?, ?, ?, ?, ?, IF(? > 0, DATE_ADD(NOW(), INTERVAL ? DAY), NULL))")
        ->execute([$uid, $name, hash('sha256', $token), substr($token, -4), $scopes, $days, $days]);
    $id = (int)$pdo->lastInsertId();
    $st = $pdo->prepare("SELECT expires_at FROM ai_user_tokens WHERE token_id = ?");
    $st->execute([$id]);
    $expires = $st->fetchColumn() ?: null;
    log_activity('ai:token_create', 'ai_token', $id, $name, ['scopes' => $scopes, 'days' => $days]);
    ai_json_ok(['token_id' => $id, 'token' => $token, 'expires_at' => $expires]);
  }

  case 'revoke': {
    if (!$isPost) ai_json_err(t('ai.err.post_only', ['action' => $action]), 405);
    $id = (int)($in['token_id'] ?? 0);
    $st = $pdo->prepare("UPDATE ai_user_tokens SET revoked_at = NOW()
                         WHERE token_id = ? AND user_id = ? AND grant_id IS NULL AND revoked_at IS NULL");
    $st->execute([$id, $uid]);
    if ($st->rowCount() === 1) log_activity('ai:token_revoke', 'ai_token', $id, '');
    ai_json_ok(['revoked' => $st->rowCount() === 1]);
  }
}
ai_json_err(t('ai.err.unknown_action', ['action' => $action]));
