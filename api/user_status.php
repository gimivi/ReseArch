<?php
// api/user_status.php — stato dell'utente oltre al ruolo: sospensione e richiesta di passaggio a U.
// Solo funzioni, non un endpoint. Colonne: install/upgrade/2027-01-01_utenti_richiesta_U_sospensione.sql.
//
// Sospensione (_doc/arch-permessi.md §11.10): il ruolo e i permessi restano intatti; l'utente non
// entra (password, account esterni), le sue chiavi (MCP, AI, OAuth) non valgono, le sessioni aperte
// si chiudono. Sospeso = locked_at pieno e locked_until vuoto o futuro: alla data di fine si
// riattiva da solo, senza che nessuno tocchi la riga.
//
// Richiesta U (_doc/arch-sso-ospiti.md §3.5): l'Osservatore chiede di diventare Utente; parte una
// mail agli amministratori (X). La richiesta resta finché l'amministratore non cambia il ruolo.
declare(strict_types=1);

/** Condizione SQL «utente sospeso» sulla tabella users con alias $a. */
function ra_sql_locked(string $a = 'u'): string {
    return "($a.locked_at IS NOT NULL AND ($a.locked_until IS NULL OR $a.locked_until > NOW()))";
}

/**
 * Sospensione dell'utente: null se attivo, altrimenti ['until' => 'AAAA-MM-GG HH:MM' o ''].
 * Confronto fatto dal database (stesso orologio di NOW() usato altrove).
 */
function ra_user_lock(PDO $pdo, int $uid): ?array {
    if ($uid <= 0) return null;
    $st = $pdo->prepare("SELECT u.locked_until FROM users u WHERE u.id = ? AND " . ra_sql_locked('u'));
    $st->execute([$uid]);
    $r = $st->fetch(PDO::FETCH_ASSOC);
    if (!$r) return null;
    return ['until' => $r['locked_until'] ? substr((string)$r['locked_until'], 0, 16) : ''];
}

/** Messaggio per chi è sospeso (accesso, pagine, API), con la data di fine se c'è. */
function ra_user_lock_message(?array $lock): string {
    if (!function_exists('t')) require_once __DIR__ . '/i18n.php';
    return ($lock && $lock['until'] !== '') ? t('auth.locked.until', ['date' => $lock['until']]) : t('auth.locked.msg');
}

/**
 * Chiude tutte le sessioni aperte dell'utente (righe di users_sessions, api/log_tool.php), tranne
 * quella della richiesta corrente. Serve alla sospensione: chi è dentro esce subito.
 * Durante il giro i cookie sono spenti, così la risposta non cambia il cookie di chi chiama.
 */
function ra_user_kill_sessions(PDO $pdo, int $uid): int {
    $st = $pdo->prepare("SELECT session_id FROM users_sessions WHERE user_id = ?");
    $st->execute([$uid]);
    $sids = $st->fetchAll(PDO::FETCH_COLUMN);

    $own = session_status() === PHP_SESSION_ACTIVE ? session_id() : '';
    if ($own !== '') session_write_close();
    $cookies = ini_get('session.use_cookies');
    ini_set('session.use_cookies', '0');
    $n = 0;
    foreach ($sids as $sid) {
        $sid = (string)$sid;
        if ($sid === '' || $sid === $own || !preg_match('/^[A-Za-z0-9,-]{16,256}$/', $sid)) continue;
        session_id($sid);
        if (@session_start()) {
            $_SESSION = [];
            session_destroy();
            $n++;
        }
    }
    ini_set('session.use_cookies', (string)$cookies);
    $pdo->prepare("DELETE FROM users_sessions WHERE user_id = ?" . ($own !== '' ? " AND session_id <> ?" : ''))
        ->execute($own !== '' ? [$uid, $own] : [$uid]);
    if ($own !== '') {
        session_id($own);
        session_start();
    }
    return $n;
}

/**
 * Controllo a ogni richiesta con sessione (chiamato da api/db.php): se l'utente della sessione è
 * stato sospeso, la sessione si chiude e la richiesta finisce qui. Il database si interroga al
 * massimo ogni 30 secondi per sessione. Non vale per gli ospiti (id 0) né durante «Accedi come»
 * (l'amministratore può guardare com'era la situazione dell'utente).
 */
function ra_user_lock_guard(PDO $pdo): void {
    static $done = false;
    if ($done || session_status() !== PHP_SESSION_ACTIVE) return;
    $done = true;
    $u = $_SESSION['user'] ?? null;
    if (!is_array($u) || (int)($u['id'] ?? 0) <= 0 || !empty($u['guest']) || isset($_SESSION['impersonator'])) return;
    if (!empty($u['_token'])) return;   // chiave personale: già controllata da api/auth.php
    $now = time();
    if ((int)($_SESSION['ra_lock_checked'] ?? 0) > $now - 30) return;
    try {
        $lock = ra_user_lock($pdo, (int)$u['id']);
    } catch (Throwable $e) {
        return;   // colonne non ancora create (migrazione 2027-01-01): nessun blocco
    }
    if ($lock === null) {
        $_SESSION['ra_lock_checked'] = $now;
        return;
    }
    $msg = ra_user_lock_message($lock);
    $_SESSION = [];
    session_destroy();
    http_response_code(403);
    header('Cache-Control: no-store');
    $accept = (string)($_SERVER['HTTP_ACCEPT'] ?? '');
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'GET' && str_contains($accept, 'text/html')) {
        $base = str_contains((string)($_SERVER['SCRIPT_NAME'] ?? ''), '/api/') || str_contains((string)($_SERVER['SCRIPT_NAME'] ?? ''), '/ui/') ? '../' : '';
        header('Location: ' . $base . 'index.php?locked=1');
        exit;
    }
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['success' => false, 'ok' => false, 'locked' => true, 'error' => $msg, 'message' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

/**
 * Registra la richiesta di passaggio a U (solo per un Osservatore V senza richiesta aperta).
 * true se è nuova: allora il chiamante manda la mail agli amministratori (ra_u_request_notify).
 */
function ra_u_request_set(PDO $pdo, int $uid): bool {
    $st = $pdo->prepare("UPDATE users SET u_request_at = NOW() WHERE id = ? AND user_type = 'V' AND u_request_at IS NULL");
    $st->execute([$uid]);
    return $st->rowCount() > 0;
}

/**
 * Mail agli amministratori (X verificati) per una richiesta di passaggio a U. Niente se l'utente
 * non ha una richiesta aperta o non ha ancora verificato l'email (account non confermati non
 * disturbano l'amministratore: la mail parte alla conferma, verify_email.php).
 */
function ra_u_request_notify(PDO $pdo, int $uid): bool {
    if (!function_exists('t')) require_once __DIR__ . '/i18n.php';
    $st = $pdo->prepare("SELECT first_name, last_name, user_name, email, u_request_at FROM users
                         WHERE id = ? AND user_type = 'V' AND u_request_at IS NOT NULL AND is_verified = 1");
    $st->execute([$uid]);
    $u = $st->fetch(PDO::FETCH_ASSOC);
    if (!$u) return false;
    $admins = $pdo->query("SELECT email, TRIM(CONCAT(COALESCE(first_name,''),' ',COALESCE(last_name,''))) AS name
                           FROM users WHERE user_type = 'X' AND is_verified = 1 AND email <> ''")->fetchAll(PDO::FETCH_ASSOC);
    if (!$admins) return false;

    require_once __DIR__ . '/url_helper.php';
    require_once __DIR__ . '/mail_helper.php';
    $e = static fn(string $s): string => htmlspecialchars($s, ENT_QUOTES, 'UTF-8');
    $name = trim(($u['first_name'] ?? '') . ' ' . ($u['last_name'] ?? '')) ?: ((string)($u['user_name'] ?? '') ?: (string)$u['email']);
    $link = app_base_url() . '/researches.php';
    $html = '<p>' . $e(t('mail.u_request.intro', ['name' => $name])) . '</p>'
          . '<ul><li>' . $e(t('user.email')) . ': ' . $e((string)$u['email']) . '</li>'
          . ($u['user_name'] ? '<li>' . $e(t('user.username')) . ': ' . $e((string)$u['user_name']) . '</li>' : '')
          . '<li>' . $e(t('mail.u_request.date', ['date' => substr((string)$u['u_request_at'], 0, 16)])) . '</li></ul>'
          . '<p>' . $e(t('mail.u_request.how')) . '</p>'
          . '<p><a href="' . $e($link) . '" target="_blank">' . $e($link) . '</a></p>';
    $res = mail_send_bulk($admins, t('mail.u_request.subject', ['name' => $name]), $html);
    return ($res['sent'] ?? 0) > 0;
}
