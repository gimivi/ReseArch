<?php
// =============================================================================
// api/auth.php — accesso con token personale (Bearer rat_…) agli endpoint del browser
// =============================================================================
// _doc/arch-mcp.md §5.2. Va incluso PRIMA di session_start() negli endpoint che accettano
// il token (oggi: quelli usati dagli strumenti di lettura di api/mcp.php).
//
// Senza intestazione «Authorization: Bearer rat_…» non fa nulla: sessione del browser come sempre.
// Con il token:
//   - sessione SOLO per questa richiesta: nessun cookie, nulla salvato (gestore che non scrive);
//   - $_SESSION['user'] = riga di users dell'utente del token (senza password_hash), come al login;
//   - $_SESSION['paths'] come in researches.php;
//   - con l'intestazione X-RA-WP: <wp_id> → ricerca e WP verificati come in dashboard.php
//     ($_SESSION res_id, research, wp_id, workpackage), altrimenti 403;
//   - scope del token: 'read' obbligatorio; senza 'write' solo GET/HEAD (lo scope restringe,
//     non estende: i controlli degli endpoint restano tutti);
//   - mai «Accedi come», mai ospiti, solo utenti verificati; abilitazione 'mcp' («Assistenti esterni»,
//     arch-mcp.md §5.3), la stessa per i token personali e per quelli rilasciati via OAuth.
// I token sono quelli di ai_user_tokens (api/ai_tokens.php, account.php), con scopes ed expires_at.
// =============================================================================
declare(strict_types=1);

if (!function_exists('ra_auth_bearer')) {

  /** Gestore di sessione che non legge e non salva nulla: la sessione vive solo nella richiesta. */
  final class RaNoStoreSession implements SessionHandlerInterface {
    public function open(string $path, string $name): bool { return true; }
    public function close(): bool { return true; }
    public function read(string $id): string { return ''; }
    public function write(string $id, string $data): bool { return true; }
    public function destroy(string $id): bool { return true; }
    public function gc(int $max_lifetime): int|false { return 0; }
  }

  function ra_auth_fail(int $code, string $msg): never {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    if ($code === 401) {
      // dove trovare il server di autorizzazione (OAuth, RFC 9728): i client MCP partono da qui
      require_once __DIR__ . '/oauth_common.php';
      header('WWW-Authenticate: Bearer realm="ReseArch", resource_metadata="' . oauth_resource_metadata_url() . '"');
    }
    // 'ok' e 'success': gli endpoint usano l'una o l'altra forma
    echo json_encode(['success' => false, 'ok' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
  }

  /** Token rat_ dall'intestazione Authorization, o null (nessun token / altro schema). */
  function ra_auth_bearer(): ?string {
    $h = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
    if (!preg_match('/^Bearer\s+(\S+)$/', trim($h), $m)) return null;
    if (!str_starts_with($m[1], 'rat_')) return null;
    return $m[1];
  }

  function ra_auth_scopes(string $s): array {
    return array_values(array_filter(preg_split('/[\s,]+/', strtolower($s)) ?: []));
  }

  /**
   * Utente del token: riga di users (senza password_hash) + '_token' = {id, name, scopes}.
   * null se il token non esiste, è revocato o scaduto, o se l'utente è sospeso (api/user_status.php).
   */
  function ra_auth_token_user(PDO $pdo, string $token): ?array {
    require_once __DIR__ . '/user_status.php';   // utente sospeso: la chiave non vale finché dura
    if (!preg_match('/^rat_[a-f0-9]{48}$/', $token)) return null;
    $st = $pdo->prepare("SELECT t.token_id, t.grant_id AS token_grant, t.name AS token_name, t.scopes AS token_scopes, u.*
                         FROM ai_user_tokens t JOIN users u ON u.id = t.user_id
                         WHERE t.token_sha256 = ? AND t.revoked_at IS NULL
                           AND (t.expires_at IS NULL OR t.expires_at > NOW())
                           AND NOT " . ra_sql_locked('u') . "
                         LIMIT 1");
    $st->execute([hash('sha256', $token)]);
    $r = $st->fetch(PDO::FETCH_ASSOC);
    if (!$r) return null;
    $tok = ['id' => (int)$r['token_id'], 'name' => (string)$r['token_name'],
            'scopes' => ra_auth_scopes((string)$r['token_scopes']), 'grant_id' => $r['token_grant'] !== null ? (int)$r['token_grant'] : null];
    unset($r['token_id'], $r['token_grant'], $r['token_name'], $r['token_scopes'], $r['password_hash']);
    // token rilasciato via OAuth: «ultimo uso» dell'autorizzazione, visibile in account.php
    if ($tok['grant_id'] !== null) {
      $pdo->prepare("UPDATE oauth_grants SET last_used_at = NOW()
                     WHERE grant_id = ? AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL 5 MINUTE)")
          ->execute([$tok['grant_id']]);
    }
    $r['_token'] = $tok;
    $pdo->prepare("UPDATE ai_user_tokens SET last_used_at = NOW()
                   WHERE token_id = ? AND (last_used_at IS NULL OR last_used_at < NOW() - INTERVAL 5 MINUTE)")
        ->execute([$tok['id']]);
    return $r;
  }

  /**
   * Ricerca e WP di lavoro per la richiesta (stesse query e regole di workpackages.php e
   * dashboard.php). false se il WP non esiste o l'utente non lo vede.
   */
  function ra_auth_set_wp(PDO $pdo, array $user, int $wpId): bool {
    if ($wpId <= 0) return false;
    $uid = (int)$user['id'];
    $st = $pdo->prepare("SELECT wp.*, COALESCE(uwp.perm, 'V') AS wp_perm
                         FROM workpackages AS wp
                         LEFT JOIN users_wp_permissions AS uwp ON uwp.wp_id = wp.wp_id AND uwp.user_id = :uid
                         WHERE wp.wp_id = :wp LIMIT 1");
    $st->execute([':uid' => $uid, ':wp' => $wpId]);
    $wp = $st->fetch(PDO::FETCH_ASSOC);
    if (!$wp) return false;
    $st = $pdo->prepare("
      SELECT r.*, ur.perm AS res_perm, f.folder_name AS res_folder_name,
        (SELECT GROUP_CONCAT(CONCAT(u.first_name,' ',u.last_name) ORDER BY u.last_name SEPARATOR ', ')
           FROM users_res_permissions urp JOIN users u ON u.id = urp.user_id
          WHERE urp.res_id = r.res_id AND urp.perm IN ('P')) AS res_pi,
        (SELECT GROUP_CONCAT(CONCAT(u.first_name,' ',u.last_name) ORDER BY u.last_name SEPARATOR ', ')
           FROM users_res_permissions urp JOIN users u ON u.id = urp.user_id
          WHERE urp.res_id = r.res_id AND urp.perm IN ('W','I')) AS res_investigator
      FROM researches r
      LEFT JOIN users_res_permissions ur ON ur.res_id = r.res_id AND ur.user_id = :uid
      LEFT JOIN folders f ON f.folder_id = r.res_folder_id
      WHERE r.res_id = :res LIMIT 1");
    $st->execute([':uid' => $uid, ':res' => (int)$wp['res_id']]);
    $research = $st->fetch(PDO::FETCH_ASSOC);
    if (!$research || !ra_can_see_research($user, (int)$research['res_show'], $research['res_perm'] ?? null)) return false;
    $wpPermReal = ($wp['wp_perm'] !== 'V') ? $wp['wp_perm'] : null;
    if (!ra_can_see_wp($user, $research['res_perm'] ?? null, (int)$wp['wp_show'], $wpPermReal)) return false;
    $_SESSION['res_id']      = (int)$research['res_id'];
    $_SESSION['research']    = $research;
    $_SESSION['wp_id']       = (int)$wp['wp_id'];
    $_SESSION['workpackage'] = $wp;
    return true;
  }

  /** Scope del token della richiesta (vuoto se la richiesta usa la sessione del browser). */
  function ra_auth_token_scopes(): array {
    return defined('RA_AUTH_TOKEN') ? (array)($_SESSION['user']['_token']['scopes'] ?? []) : [];
  }
}

// ── richiesta con token ──────────────────────────────────────────────────────
if (!defined('RA_AUTH_TOKEN') && ($raAuthTok = ra_auth_bearer()) !== null) {
  define('RA_AUTH_TOKEN', true);
  ini_set('display_errors', '0');   // un avviso nell'output romperebbe il JSON degli endpoint
  if (session_status() === PHP_SESSION_ACTIVE) ra_auth_fail(500, 'auth.php must be included before session_start()');
  ini_set('session.use_cookies', '0');
  ini_set('session.use_only_cookies', '0');
  ini_set('session.use_trans_sid', '0');
  session_set_save_handler(new RaNoStoreSession(), true);
  session_id('rat' . bin2hex(random_bytes(16)));
  session_start();

  require_once __DIR__ . '/db.php';
  require_once __DIR__ . '/visibility.php';
  require_once __DIR__ . '/app_catalog.php';

  $raAuthUser = ra_auth_token_user($pdo, $raAuthTok);
  unset($raAuthTok);
  if (!$raAuthUser) ra_auth_fail(401, 'Invalid, revoked or expired token.');
  if ((int)($raAuthUser['is_verified'] ?? 0) !== 1 || (int)($raAuthUser['id'] ?? 0) <= 0) ra_auth_fail(403, 'Account not verified.');
  $raScopes = $raAuthUser['_token']['scopes'];
  if (!in_array('read', $raScopes, true)) ra_auth_fail(403, 'This token is not enabled for the platform API (scope "read").');
  $raMethod = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
  // RA_AUTH_READONLY_POST: endpoint che riceve in POST solo richieste di lettura (api/mcp.php: JSON-RPC)
  if (!in_array($raMethod, ['GET', 'HEAD'], true) && !in_array('write', $raScopes, true) && !defined('RA_AUTH_READONLY_POST')) {
    ra_auth_fail(403, 'Read-only token: only GET requests are allowed.');
  }
  if (!user_has_perm(user_caps($pdo, $raAuthUser), 'mcp')) ra_auth_fail(403, 'Permission "External AI assistants (MCP)" required.');

  $_SESSION['user']  = $raAuthUser;
  $_SESSION['paths'] = require __DIR__ . '/../cfg/cfg_ini.php';

  $raWp = (string)($_SERVER['HTTP_X_RA_WP'] ?? '');
  if ($raWp !== '') {
    if (!ctype_digit($raWp) || !ra_auth_set_wp($pdo, $raAuthUser, (int)$raWp)) {
      ra_auth_fail(403, 'Work package not found or not visible.');
    }
  }
  unset($raAuthUser, $raScopes, $raMethod, $raWp);
}
