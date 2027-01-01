<?php
// api/role_request.php — l'Osservatore (V) chiede dal Profilo il passaggio a Utente (U).
// POST, JSON {action:"request"} → {ok, date}. Una richiesta aperta alla volta; parte la mail agli
// amministratori (api/user_status.php). _doc/arch-sso-ospiti.md §3.5
declare(strict_types=1);
session_start();
header('Content-Type: application/json; charset=utf-8');

require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/user_status.php';

function rr_json(int $code, array $data): never {
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') rr_json(405, ['ok' => false, 'error' => t('errors.method_not_allowed')]);
$u = $_SESSION['user'] ?? null;
if (!is_array($u) || (int)($u['id'] ?? 0) <= 0 || !empty($u['guest'])) rr_json(401, ['ok' => false, 'error' => t('errors.not_authenticated')]);
if (isset($_SESSION['impersonator'])) rr_json(403, ['ok' => false, 'error' => t('roles.levels.err.impersonating')]);

$in = json_decode((string)file_get_contents('php://input'), true) ?: [];
if (($in['action'] ?? '') !== 'request') rr_json(400, ['ok' => false, 'error' => t('errors.invalid_request')]);

try {
    $uid = (int)$u['id'];
    if (!ra_u_request_set($pdo, $uid)) rr_json(409, ['ok' => false, 'error' => t('roles.levels.err.not_possible')]);
    require_once __DIR__ . '/log_tool.php';
    log_activity('user:u_request', 'user', $uid);
    $sent = ra_u_request_notify($pdo, $uid);
    $st = $pdo->prepare("SELECT u_request_at FROM users WHERE id = ?");
    $st->execute([$uid]);
    rr_json(200, ['ok' => true, 'date' => substr((string)$st->fetchColumn(), 0, 16), 'mailed' => $sent]);
} catch (Throwable $e) {
    error_log('role_request: ' . $e->getMessage());
    rr_json(500, ['ok' => false, 'error' => t('errors.internal')]);
}
