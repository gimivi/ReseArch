<?php
// api/sso_register.php — conferma della registrazione con un account esterno (sso_register.php).
// _doc/arch-sso-ospiti.md §3.5. Risposta JSON {success, message, redirect?}.
//
// L'identità viene SOLO da $_SESSION['sso_register'], scritta da api/sso_callback.php dopo un giro
// appena fatto dal fornitore (state, PKCE, 15 minuti): dal modulo arrivano solo nome, cognome,
// nome utente, l'email quando il fornitore non l'ha data, e la richiesta di passaggio a U.
//   - utente V, senza password (password_hash vuota: il login con password e il reset per email
//     lo escludono già), account esterno collegato subito;
//   - email verificata dal fornitore (Google, GitHub) → attivo subito, la sessione da ospite diventa
//     da membro; altrimenti (ORCID) → mail di conferma come nella registrazione normale;
//   - email già usata da un altro utente → nessuna unione: entrare con la password e collegare
//     l'account dal Profilo.
declare(strict_types=1);
session_start();
header('Content-Type: application/json; charset=utf-8');

require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/sso_lib.php';

function sr_json(bool $ok, string $msg, array $extra = []): never {
    echo json_encode(array_merge(['success' => $ok, 'message' => $msg], $extra), JSON_UNESCAPED_UNICODE);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    http_response_code(405);
    sr_json(false, t('errors.method_not_allowed'));
}

$p = $_SESSION['sso_register'] ?? null;
if (!is_array($p) || time() - (int)($p['t'] ?? 0) > 900 || !isset(RA_SSO_PROVIDERS[$p['provider'] ?? ''])) {
    unset($_SESSION['sso_register']);
    sr_json(false, t('auth.sso_register.expired'));
}
$u = $_SESSION['user'] ?? null;
if (is_array($u) && !empty($u['id'])) sr_json(false, t('auth.sso_register.already_member'));

$provLabel = RA_SSO_PROVIDERS[$p['provider']]['label'];
$clip = static fn(string $s): string => mb_substr(trim($s), 0, 100);
$firstName = $clip((string)($_POST['first_name'] ?? ''));
$lastName  = $clip((string)($_POST['last_name'] ?? ''));
$userName  = $clip((string)($_POST['user_name'] ?? ''));
$requestU  = ($_POST['request_u'] ?? '') === '1';

$verified = (string)$p['email'] !== '';
if ($verified) {
    $email = (string)$p['email'];
} else {
    $email   = trim((string)($_POST['email'] ?? ''));
    $confirm = trim((string)($_POST['confirm_email'] ?? ''));
    if ($email === '' || $confirm === '') sr_json(false, t('validation.fill_required'));
    if (!filter_var($email, FILTER_VALIDATE_EMAIL)) sr_json(false, t('validation.email_invalid'));
    if ($email !== $confirm) sr_json(false, t('validation.email_mismatch'));
}

try {
    $st = $pdo->prepare("SELECT user_id FROM users_identities WHERE provider = ? AND subject = ?");
    $st->execute([$p['provider'], $p['subject']]);
    if ($st->fetchColumn() !== false) {
        unset($_SESSION['sso_register']);
        sr_json(false, t('auth.sso.err.taken'));
    }
    $st = $pdo->prepare("SELECT id FROM users WHERE email = ? LIMIT 1");
    $st->execute([$email]);
    if ($st->fetchColumn() !== false) sr_json(false, t('auth.sso_register.email_exists', ['provider' => $provLabel]));
    if ($userName !== '') {
        $st = $pdo->prepare("SELECT id FROM users WHERE user_name = ? OR email = ? LIMIT 1");
        $st->execute([$userName, $userName]);
        if ($st->fetchColumn() !== false) sr_json(false, t('auth.sso_register.username_taken'));
    }

    $pdo->beginTransaction();
    $pdo->prepare("INSERT INTO users (first_name, last_name, user_name, email, password_hash, is_verified, created_at, user_type, u_request_at)
                   VALUES (?, ?, ?, ?, '', ?, NOW(), 'V', " . ($requestU ? 'NOW()' : 'NULL') . ")")
        ->execute([$firstName !== '' ? $firstName : null, $lastName !== '' ? $lastName : null,
                   $userName !== '' ? $userName : null, $email, $verified ? 1 : 0]);
    $userId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO users_identities (provider, subject, user_id, email, display_name, last_login_at)
                   VALUES (?, ?, ?, ?, ?, " . ($verified ? 'NOW()' : 'NULL') . ")")
        ->execute([$p['provider'], $p['subject'], $userId, $verified ? $email : '', mb_substr((string)$p['name'], 0, 190)]);
    $token = null;
    if (!$verified) {
        $token = bin2hex(random_bytes(32));
        $pdo->prepare("INSERT INTO email_verification_tokens (user_id, token, expires_at) VALUES (?, ?, ?)")
            ->execute([$userId, $token, (new DateTime('+24 hours'))->format('Y-m-d H:i:s')]);
    }
    $pdo->commit();
    unset($_SESSION['sso_register']);

    require_once __DIR__ . '/log_tool.php';
    log_activity_user($userId, 'auth:register_sso', ['provider' => $p['provider'], 'request_u' => $requestU]);

    // ORCID e simili: email da confermare (verify_email.php; la richiesta U parte alla conferma)
    if (!$verified) {
        require_once __DIR__ . '/url_helper.php';
        require_once __DIR__ . '/mail_helper.php';
        [$subject, $html, $text] = ra_verification_email(app_base_url() . '/verify_email.php?token=' . urlencode($token), 'register');
        $sent = mail_send_one($email, $subject, $html, $text);
        sr_json(true, t($sent ? 'auth.sso_register.success_verify' : 'auth.register.success_no_mail', ['provider' => $provLabel]));
    }

    // email verificata dal fornitore: si entra subito come membro (sessione nuova)
    require_once __DIR__ . '/guest_log.php';
    require_once __DIR__ . '/session_user.php';
    ra_guest_log('register');
    $st = $pdo->prepare("SELECT * FROM users WHERE id = ?");
    $st->execute([$userId]);
    ra_session_set_user($st->fetch(PDO::FETCH_ASSOC), true);
    session_heartbeat('login');
    log_activity('auth:login', 'user', $userId, '', ['provider' => $p['provider']]);
    if ($requestU) {
        require_once __DIR__ . '/user_status.php';
        ra_u_request_notify($pdo, $userId);
    }
    sr_json(true, t('auth.sso_register.success'), ['redirect' => 'researches.php']);

} catch (Throwable $e) {
    if ($pdo->inTransaction()) $pdo->rollBack();
    error_log('sso_register: ' . $e->getMessage());
    http_response_code(500);
    sr_json(false, t('errors.internal'));
}
