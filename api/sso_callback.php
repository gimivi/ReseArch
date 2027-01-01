<?php
// api/sso_callback.php — ritorno dal fornitore dopo l'accesso con un account esterno
// (_doc/arch-sso-ospiti.md §3). Indirizzo da registrare presso ogni fornitore.
//
//   mode=link  → collega l'identità al membro già entrato        → account.php?sso=linked
//   mode=reauth → conferma l'identità del membro (account collegato) → account.php?sso=reauth
//   mode=register → identità non collegata: dati in sessione     → sso_register.php (§3.5)
//   identità collegata a un membro → entra come quel membro       → researches.php
//   (da remote.php, il telecomando del cellulare: si torna a remote.php, vedi sso_after_login)
//   altrimenti                     → entra come OSPITE (non in users, riga in guest_access_log)
// Errori → index.php?sso_error=<codice> (messaggio dal catalogo auth.sso.err.<codice>).
declare(strict_types=1);
session_start();

require_once __DIR__ . '/sso_lib.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/session_user.php';
require_once __DIR__ . '/log_tool.php';
require_once __DIR__ . '/guest_log.php';

function sso_go(string $to): never {
    header('Cache-Control: no-store');
    header('Location: ' . $to);
    exit;
}
/** Dopo l'accesso: di norma l'elenco delle ricerche; dalla pagina del telecomando (remote.php) si torna lì. */
function sso_after_login(): string {
    $to = (string)($_SESSION['ra_after_login'] ?? '');
    unset($_SESSION['ra_after_login']);
    return preg_match('/^(remote\.php\?k=[0-9a-f]{64}|oauth_consent\.php\?req=[0-9a-f]{24})$/', $to) ? '../' . $to : '../researches.php';
}
function sso_fail(string $code, string $back = '../index.php'): never {
    sso_go($back . (str_contains($back, '?') ? '&' : '?') . 'sso_error=' . rawurlencode($code));
}

$modeBefore = $_SESSION['sso']['mode'] ?? 'login';
try {
    $id = ra_sso_finish($_GET);
} catch (Throwable $e) {
    $code = in_array($e->getMessage(), ['state', 'denied', 'token'], true) ? $e->getMessage() : 'provider_error';
    if ($code === 'provider_error') error_log('sso_callback: ' . $e->getMessage());
    sso_fail($code, in_array($modeBefore, ['link', 'reauth'], true) ? '../account.php' : '../index.php');
}

try {
    // ── collegamento a un membro già entrato ──────────────────────────────────
    if ($id['mode'] === 'link') {
        $u = $_SESSION['user'] ?? null;
        if (!is_array($u) || empty($u['id']) || !empty($u['guest'])) sso_fail('state');
        if (isset($_SESSION['impersonator'])) sso_fail('impersonating', '../account.php');
        $st = $pdo->prepare("SELECT user_id FROM users_identities WHERE provider = ? AND subject = ?");
        $st->execute([$id['provider'], $id['subject']]);
        $owner = $st->fetchColumn();
        if ($owner !== false && (int)$owner !== (int)$u['id']) sso_fail('taken', '../account.php');
        $pdo->prepare("INSERT INTO users_identities (provider, subject, user_id, email, display_name)
                       VALUES (?, ?, ?, ?, ?)
                       ON DUPLICATE KEY UPDATE email = VALUES(email), display_name = VALUES(display_name)")
            ->execute([$id['provider'], $id['subject'], (int)$u['id'], $id['email'], mb_substr($id['name'], 0, 190)]);
        log_activity('auth:sso_link', 'user', (int)$u['id'], '', ['provider' => $id['provider']]);
        sso_go('../account.php?sso=linked');
    }

    // ── conferma dell'identità al posto della password attuale (account.php, §3.6) ──
    // Vale 10 minuti, solo per questo utente e solo con un account esterno già collegato a lui.
    if ($id['mode'] === 'reauth') {
        $u = $_SESSION['user'] ?? null;
        if (!is_array($u) || empty($u['id']) || !empty($u['guest'])) sso_fail('state');
        if (isset($_SESSION['impersonator'])) sso_fail('impersonating', '../account.php');
        $st = $pdo->prepare("SELECT user_id FROM users_identities WHERE provider = ? AND subject = ?");
        $st->execute([$id['provider'], $id['subject']]);
        if ((int)$st->fetchColumn() !== (int)$u['id']) sso_fail('reauth_other', '../account.php');
        $_SESSION['sso_reauth'] = ['uid' => (int)$u['id'], 't' => time(), 'provider' => $id['provider']];
        log_activity('auth:sso_reauth', 'user', (int)$u['id'], '', ['provider' => $id['provider']]);
        sso_go('../account.php?sso=reauth');
    }

    // ── membro con l'account collegato ────────────────────────────────────────
    $st = $pdo->prepare("SELECT u.* FROM users_identities i JOIN users u ON u.id = i.user_id
                         WHERE i.provider = ? AND i.subject = ? LIMIT 1");
    $st->execute([$id['provider'], $id['subject']]);
    $user = $st->fetch(PDO::FETCH_ASSOC);
    if ($user) {
        if ((int)$user['is_verified'] !== 1) sso_fail('not_verified');
        require_once __DIR__ . '/user_status.php';   // sospeso dall'amministratore (arch-permessi.md §11.10)
        if (ra_user_lock($pdo, (int)$user['id'])) sso_fail('locked');
        ra_session_set_user($user, true);
        $pdo->prepare("UPDATE users_identities SET last_login_at = NOW() WHERE provider = ? AND subject = ?")
            ->execute([$id['provider'], $id['subject']]);
        session_heartbeat('login');
        log_activity('auth:login', 'user', (int)$user['id'], '', ['provider' => $id['provider']]);
        sso_go(sso_after_login());
    }

    // ── registrazione con l'account esterno (sso_register.php, §3.5) ─────────
    // L'identità non è collegata a nessuno: i dati del fornitore restano in sessione 15 minuti,
    // l'utente li controlla e conferma. La sessione da ospite (se c'è) resta finché non conferma.
    if ($id['mode'] === 'register') {
        $_SESSION['sso_register'] = [
            'provider' => $id['provider'], 'subject' => $id['subject'], 'name' => $id['name'],
            'email' => $id['email'], 'first' => $id['first'], 'last' => $id['last'], 'login' => $id['login'],
            't' => time(),
        ];
        sso_go('../sso_register.php');
    }

    // ── ospite ───────────────────────────────────────────────────────────────
    if (!ra_sso_guests_enabled()) sso_fail('no_account');
    ra_session_set_user([
        'id'          => 0,
        'user_type'   => 'G',
        'guest'       => true,
        'first_name'  => $id['name'] !== '' ? $id['name'] : $id['subject'],
        'last_name'   => '',
        'user_name'   => '',
        'email'       => $id['email'],
        'is_verified' => 1,
        'provider'    => $id['provider'],
        'subject'     => $id['subject'],
    ], true);
    ra_guest_log('login');
    session_heartbeat('login');
    sso_go(sso_after_login());
} catch (Throwable $e) {
    error_log('sso_callback: ' . $e->getMessage());
    sso_fail('provider_error');
}
