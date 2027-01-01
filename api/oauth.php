<?php
// =============================================================================
// api/oauth.php — server di autorizzazione OAuth 2.1 di ReseArch per i client MCP
// =============================================================================
// _doc/arch-mcp.md §5.3. Azioni (gli endpoint dei client hanno file propri, con indirizzi puliti):
//   meta_resource   GET  metadati della risorsa protetta (RFC 9728)       ← /.well-known/oauth-protected-resource…
//   meta_as         GET  metadati del server di autorizzazione (RFC 8414) ← /.well-known/oauth-authorization-server…
//   register        POST registrazione dinamica del client (RFC 7591)     ← api/oauth_register.php
//   authorize       GET  inizio del dialogo: controlli, poi pagina di consenso  ← api/oauth_authorize.php
//   token           POST codice → token; rinnovo (PKCE S256 obbligatorio) ← api/oauth_token.php
//   revoke          POST revoca di un token (RFC 7009)                    ← api/oauth_revoke.php
//   grants          GET  (sessione) autorizzazioni dell'utente, per account.php
//   grant_revoke    POST (sessione) revoca di un'autorizzazione dell'utente
// I token d'accesso rilasciati sono righe di ai_user_tokens (grant_id): api/auth.php li tratta come gli altri.
// =============================================================================
declare(strict_types=1);

if (!defined('OAUTH_ACTION')) define('OAUTH_ACTION', (string)($_GET['action'] ?? ''));
$action = OAUTH_ACTION;
$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));

require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/oauth_common.php';

function oa_json($data, int $code = 200): never {
  http_response_code($code);
  header('Content-Type: application/json; charset=utf-8');
  header('Cache-Control: no-store');
  header('Pragma: no-cache');
  // metadati e registrazione si leggono anche da pagine web dei client (es. ispettori MCP)
  header('Access-Control-Allow-Origin: *');
  echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}
function oa_error(string $error, string $desc, int $code = 400): never {
  oa_json(['error' => $error, 'error_description' => $desc], $code);
}

if ($method === 'OPTIONS') {   // anteprima CORS dei client web
  header('Access-Control-Allow-Origin: *');
  header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
  header('Access-Control-Allow-Headers: Content-Type, Authorization, MCP-Protocol-Version');
  http_response_code(204);
  exit;
}

/** Corpo della richiesta: form (standard OAuth) o JSON. */
function oa_body(): array {
  $ct = strtolower((string)($_SERVER['CONTENT_TYPE'] ?? ''));
  if (str_contains($ct, 'application/json')) return json_decode((string)file_get_contents('php://input'), true) ?: [];
  return $_POST;
}

switch ($action) {

  // ── metadati ───────────────────────────────────────────────────────────────
  case 'meta_resource':
    oa_json([
      'resource'                 => oauth_resource(),
      'authorization_servers'    => [oauth_issuer()],
      'scopes_supported'         => ['read', 'write'],
      'bearer_methods_supported' => ['header'],
      'resource_name'            => 'ReseArch',
    ]);

  case 'meta_as':
    $base = oauth_issuer() . '/api/';
    oa_json([
      'issuer'                                => oauth_issuer(),
      'authorization_endpoint'                => $base . 'oauth_authorize.php',
      'token_endpoint'                        => $base . 'oauth_token.php',
      'registration_endpoint'                 => $base . 'oauth_register.php',
      'revocation_endpoint'                   => $base . 'oauth_revoke.php',
      'response_types_supported'              => ['code'],
      'grant_types_supported'                 => ['authorization_code', 'refresh_token'],
      'code_challenge_methods_supported'      => ['S256'],
      'token_endpoint_auth_methods_supported' => ['none', 'client_secret_post', 'client_secret_basic'],
      'scopes_supported'                      => ['read', 'write'],
      'client_id_metadata_document_supported' => true,
    ]);

  // ── registrazione dinamica del client (RFC 7591) ──────────────────────────
  case 'register': {
    if ($method !== 'POST') oa_error('invalid_request', 'POST only', 405);
    require_once __DIR__ . '/db.php';
    $in = oa_body();
    $uris = array_values(array_filter((array)($in['redirect_uris'] ?? []), 'is_string'));
    if (!$uris || count($uris) > 10) oa_error('invalid_redirect_uri', 'redirect_uris required');
    foreach ($uris as $u) {
      if (oauth_redirect_provider($u) === null) {
        error_log('oauth register: redirect_uri non ammesso: ' . $u);   // per aggiungerlo a cfg/cfg_oauth.php se è un client vero
        oa_error('invalid_redirect_uri', 'This redirect URI is not allowed by ReseArch: ' . $u);
      }
    }
    $authMethod = (string)($in['token_endpoint_auth_method'] ?? 'client_secret_basic');
    if (!in_array($authMethod, ['none', 'client_secret_post', 'client_secret_basic'], true)) oa_error('invalid_client_metadata', 'token_endpoint_auth_method not supported');
    $name = mb_substr(trim((string)($in['client_name'] ?? '')), 0, 190);
    $clientId = 'rac_' . bin2hex(random_bytes(16));
    $secret = $authMethod === 'none' ? null : 'racs_' . bin2hex(random_bytes(24));
    $pdo->prepare("INSERT INTO oauth_clients (client_id, client_secret_hash, client_name, redirect_uris, auth_method, kind)
                   VALUES (?, ?, ?, ?, ?, 'dcr')")
        ->execute([$clientId, $secret ? hash('sha256', $secret) : null, $name, json_encode($uris, JSON_UNESCAPED_SLASHES), $authMethod]);
    $out = ['client_id' => $clientId, 'client_id_issued_at' => time(), 'client_name' => $name, 'redirect_uris' => $uris,
            'grant_types' => ['authorization_code', 'refresh_token'], 'response_types' => ['code'],
            'token_endpoint_auth_method' => $authMethod];
    if ($secret) { $out['client_secret'] = $secret; $out['client_secret_expires_at'] = 0; }
    oa_json($out, 201);
  }

  // ── inizio del dialogo: controlli, poi la pagina di consenso ──────────────
  case 'authorize': {
    require_once __DIR__ . '/db.php';
    $q = $_GET;
    $clientId = (string)($q['client_id'] ?? '');
    $redirect = (string)($q['redirect_uri'] ?? '');
    $client = oauth_client($pdo, $clientId);
    // errori PRIMA di poter fidarsi dell'indirizzo di ritorno: pagina d'errore, nessun reindirizzamento
    $bad = function (string $msg) {
      http_response_code(400);
      header('Content-Type: text/html; charset=utf-8');
      echo '<!doctype html><meta charset="utf-8"><title>ReseArch</title><body style="font-family:sans-serif;max-width:40rem;margin:3rem auto">'
         . '<h1>ReseArch</h1><p>' . htmlspecialchars($msg) . '</p></body>';
      exit;
    };
    if (!$client) $bad(t('oauth.err.client'));
    if ($redirect === '' && count($client['redirect_uris']) === 1) $redirect = (string)$client['redirect_uris'][0];
    if (!in_array($redirect, $client['redirect_uris'], true) || oauth_redirect_provider($redirect) === null) $bad(t('oauth.err.redirect'));
    // da qui gli errori tornano al client
    $state = (string)($q['state'] ?? '');
    $back = function (string $err, string $desc) use ($redirect, $state) {
      $sep = str_contains($redirect, '?') ? '&' : '?';
      header('Location: ' . $redirect . $sep . http_build_query(['error' => $err, 'error_description' => $desc, 'state' => $state, 'iss' => oauth_issuer()]));
      exit;
    };
    if (($q['response_type'] ?? '') !== 'code') $back('unsupported_response_type', 'response_type must be code');
    $challenge = (string)($q['code_challenge'] ?? '');
    if (($q['code_challenge_method'] ?? '') !== 'S256' || !preg_match('/^[A-Za-z0-9_-]{43,128}$/', $challenge)) $back('invalid_request', 'PKCE with S256 is required');
    $resource = (string)($q['resource'] ?? '');
    if ($resource !== '' && rtrim($resource, '/') !== oauth_resource()) $back('invalid_target', 'unknown resource');
    $scopes = oauth_scopes_norm((string)($q['scope'] ?? 'read'));
    if (!$scopes) $scopes = ['read'];
    if (session_status() === PHP_SESSION_NONE) session_start();
    $rid = bin2hex(random_bytes(12));
    $_SESSION['oauth_req'] = array_slice((array)($_SESSION['oauth_req'] ?? []), -5, null, true);   // al massimo qualche richiesta aperta
    $_SESSION['oauth_req'][$rid] = ['client_id' => $clientId, 'client_name' => (string)$client['client_name'],
      'redirect_uri' => $redirect, 'state' => $state, 'code_challenge' => $challenge, 'resource' => $resource,
      'scopes' => $scopes, 'provider' => (string)oauth_redirect_provider($redirect), 'at' => time()];
    header('Location: ../oauth_consent.php?req=' . $rid);
    exit;
  }

  // ── codice → token; rinnovo ───────────────────────────────────────────────
  case 'token': {
    if ($method !== 'POST') oa_error('invalid_request', 'POST only', 405);
    require_once __DIR__ . '/db.php';
    $in = oa_body();
    // autenticazione del client: Basic, oppure client_id (+ client_secret) nel corpo
    $cid = (string)($in['client_id'] ?? ''); $csec = (string)($in['client_secret'] ?? '');
    $hdr = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
    if (preg_match('/^Basic\s+(\S+)$/i', $hdr, $m)) {
      [$bu, $bp] = array_pad(explode(':', (string)base64_decode($m[1]), 2), 2, '');
      $cid = rawurldecode($bu); $csec = rawurldecode($bp);
    }
    $client = oauth_client($pdo, $cid);
    if (!$client) oa_error('invalid_client', 'unknown client', 401);
    if ($client['auth_method'] !== 'none' && !hash_equals((string)$client['client_secret_hash'], hash('sha256', $csec))) {
      oa_error('invalid_client', 'client authentication failed', 401);
    }
    $pdo->prepare("UPDATE oauth_clients SET last_used_at = NOW() WHERE client_id = ?")->execute([$cid]);
    $grantType = (string)($in['grant_type'] ?? '');

    if ($grantType === 'authorization_code') {
      $code = (string)($in['code'] ?? '');
      $st = $pdo->prepare("SELECT * FROM oauth_codes WHERE code_hash = ?");
      $st->execute([hash('sha256', $code)]);
      $c = $st->fetch(PDO::FETCH_ASSOC);
      if (!$c || $c['client_id'] !== $cid || $c['used_at'] !== null || strtotime((string)$c['expires_at']) < time()) {
        if ($c && $c['used_at'] !== null) oauth_revoke_grant($pdo, (int)$c['grant_id']);   // codice riusato: concessione revocata
        oa_error('invalid_grant', 'code invalid, expired or already used');
      }
      if ((string)($in['redirect_uri'] ?? $c['redirect_uri']) !== $c['redirect_uri']) oa_error('invalid_grant', 'redirect_uri mismatch');
      $verifier = (string)($in['code_verifier'] ?? '');
      $calc = rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '=');
      if (!preg_match('/^[A-Za-z0-9._~-]{43,128}$/', $verifier) || !hash_equals($c['code_challenge'], $calc)) oa_error('invalid_grant', 'PKCE verification failed');
      $pdo->prepare("UPDATE oauth_codes SET used_at = NOW() WHERE code_hash = ?")->execute([$c['code_hash']]);
      $st = $pdo->prepare("SELECT * FROM oauth_grants WHERE grant_id = ? AND revoked_at IS NULL AND expires_at > NOW()");
      $st->execute([(int)$c['grant_id']]);
      $g = $st->fetch(PDO::FETCH_ASSOC);
      if (!$g) oa_error('invalid_grant', 'authorization revoked or expired');
      require_once __DIR__ . '/user_status.php';   // utente sospeso: niente token (arch-permessi.md §11.10)
      if (ra_user_lock($pdo, (int)$g['user_id'])) oa_error('invalid_grant', 'account suspended');
      oa_json(oauth_issue_tokens($pdo, $g));
    }

    if ($grantType === 'refresh_token') {
      $rt = (string)($in['refresh_token'] ?? '');
      $st = $pdo->prepare("SELECT r.*, g.client_id, g.revoked_at AS g_revoked FROM oauth_refresh r JOIN oauth_grants g ON g.grant_id = r.grant_id WHERE r.token_hash = ?");
      $st->execute([hash('sha256', $rt)]);
      $r = $st->fetch(PDO::FETCH_ASSOC);
      if (!$r || $r['client_id'] !== $cid) oa_error('invalid_grant', 'refresh token invalid');
      if ($r['used_at'] !== null) {                       // ripresentato: forse rubato → concessione revocata
        oauth_revoke_grant($pdo, (int)$r['grant_id']);
        oa_error('invalid_grant', 'refresh token already used: authorization revoked');
      }
      if ($r['g_revoked'] !== null || strtotime((string)$r['expires_at']) < time()) oa_error('invalid_grant', 'authorization revoked or expired');
      $st = $pdo->prepare("SELECT * FROM oauth_grants WHERE grant_id = ?");
      $st->execute([(int)$r['grant_id']]);
      $g = $st->fetch(PDO::FETCH_ASSOC);
      // utente sospeso: il rinnovo non si consuma, così alla riattivazione l'assistente riprende da solo
      require_once __DIR__ . '/user_status.php';
      if ($g && ra_user_lock($pdo, (int)$g['user_id'])) oa_error('invalid_grant', 'account suspended');
      $pdo->prepare("UPDATE oauth_refresh SET used_at = NOW() WHERE token_hash = ?")->execute([$r['token_hash']]);
      oa_json(oauth_issue_tokens($pdo, $g));
    }
    oa_error('unsupported_grant_type', 'grant_type not supported');
  }

  // ── revoca di un token (RFC 7009): risponde sempre 200 ────────────────────
  case 'revoke': {
    if ($method !== 'POST') oa_error('invalid_request', 'POST only', 405);
    require_once __DIR__ . '/db.php';
    $tok = (string)(oa_body()['token'] ?? '');
    $h = hash('sha256', $tok);
    $st = $pdo->prepare("SELECT grant_id FROM ai_user_tokens WHERE token_sha256 = ? AND grant_id IS NOT NULL
                         UNION SELECT grant_id FROM oauth_refresh WHERE token_hash = ?");
    $st->execute([$h, $h]);
    $gid = $st->fetchColumn();
    if ($gid) oauth_revoke_grant($pdo, (int)$gid);
    oa_json(['revoked' => true]);
  }

  // ── per account.php (sessione del browser) ────────────────────────────────
  case 'grants':
  case 'grant_revoke': {
    unset($_SERVER['HTTP_AUTHORIZATION'], $_SERVER['REDIRECT_HTTP_AUTHORIZATION']);   // solo sessione
    if (session_status() === PHP_SESSION_NONE) session_start();
    $uid = (int)($_SESSION['user']['id'] ?? 0);
    session_write_close();
    if ($uid <= 0) oa_json(['success' => false, 'error' => t('errors.not_authenticated')], 401);
    require_once __DIR__ . '/db.php';
    if ($action === 'grants') {
      $st = $pdo->prepare("SELECT grant_id, client_name, provider, scopes, created_at, expires_at, last_used_at
                           FROM oauth_grants WHERE user_id = ? AND revoked_at IS NULL AND expires_at > NOW() ORDER BY grant_id DESC");
      $st->execute([$uid]);
      oa_json(['success' => true, 'data' => $st->fetchAll(PDO::FETCH_ASSOC)]);
    }
    if ($method !== 'POST') oa_json(['success' => false, 'error' => 'POST only'], 405);
    $gid = (int)((json_decode((string)file_get_contents('php://input'), true) ?: [])['grant_id'] ?? 0);
    $st = $pdo->prepare("SELECT grant_id FROM oauth_grants WHERE grant_id = ? AND user_id = ?");
    $st->execute([$gid, $uid]);
    if (!$st->fetchColumn()) oa_json(['success' => false, 'error' => t('errors.not_authorized')], 404);
    oauth_revoke_grant($pdo, $gid);
    require_once __DIR__ . '/log_tool.php';
    log_activity('oauth:revoke', 'oauth_grant', $gid, '');
    oa_json(['success' => true, 'data' => ['revoked' => true]]);
  }
}
oa_error('invalid_request', 'unknown action', 404);
