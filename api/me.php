<?php
// api/me.php
// token personale (Bearer rat_…, scope read): sessione solo per questa richiesta — _doc/arch-mcp.md §5.2
require_once __DIR__ . '/auth.php';
if (session_status() === PHP_SESSION_NONE) session_start();
header('Content-Type: application/json; charset=utf-8');
require_once __DIR__ . '/i18n.php';

function send_json($statusCode, $success, $message, $extra = []) {
    http_response_code($statusCode);
    echo json_encode(array_merge([
        'success' => $success,
        'message' => $message
    ], $extra));
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    send_json(405, false, t('errors.method_not_allowed'));
}

if (!isset($_SESSION['user']) || !is_array($_SESSION['user'])) {
    send_json(401, false, t('errors.not_authenticated'));
}

// Solo i campi che servono alle pagine (account.php): niente email, hash, codici di verifica o
// di recupero, né dati del token (2026-12-13: con i token personali anche un programma legge qui)
$u = $_SESSION['user'];
$user = [];
foreach (['id', 'first_name', 'last_name', 'user_name', 'user_type', 'user_lang', 'is_verified'] as $k) {
    if (array_key_exists($k, $u)) $user[$k] = $u[$k];
}

send_json(200, true, 'OK', ['user' => $user]);
