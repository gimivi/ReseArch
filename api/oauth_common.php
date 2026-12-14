<?php
// =============================================================================
// api/oauth_common.php — funzioni comuni del server di autorizzazione OAuth di ReseArch
// =============================================================================
// _doc/arch-mcp.md §5.3. Usato da api/oauth.php (metadati, registrazione, token) e da oauth_consent.php
// (pagina di consenso). I token d'accesso rilasciati sono righe di ai_user_tokens (grant_id): api/auth.php
// li tratta come i token personali, un solo canale.
//
// Elenco dei client ammessi: per INDIRIZZO DI RITORNO (redirect_uri). Predefiniti qui sotto; si possono
// sostituire con cfg/cfg_oauth.php (modello: cfg/cfg_oauth.example.php), es. per aggiungere l'indirizzo
// esatto dell'app Gemini dopo la prima prova.
// =============================================================================
declare(strict_types=1);

require_once __DIR__ . '/url_helper.php';

const OAUTH_ACCESS_SECONDS = 3600;                      // token d'accesso: 1 ora (rinnovati dal client)
const OAUTH_CODE_SECONDS   = 600;                       // codice monouso del ritorno: 10 minuti
const OAUTH_DURATIONS = [                               // durate scelte dall'utente nel consenso (secondi)
  '1h' => 3600, '6h' => 21600, '12h' => 43200, '1d' => 86400, '7d' => 604800, '30d' => 2592000,
];
const OAUTH_DEFAULT_DURATION = '1d';

/** Configurazione: indirizzi di ritorno ammessi e fornitore a cui vanno i dati. */
function oauth_cfg(): array {
  static $cfg = null;
  if ($cfg !== null) return $cfg;
  $cfg = [
    // [espressione regolare sull'indirizzo di ritorno, fornitore mostrato nel consenso]
    'redirects' => [
      ['#^https://claude\.ai/api/mcp/auth_callback$#',                     'Anthropic (Claude)'],
      ['#^https://claude\.com/api/mcp/auth_callback$#',                    'Anthropic (Claude)'],
      ['#^https://chatgpt\.com/connector_platform_oauth_redirect$#',       'OpenAI (ChatGPT)'],
      ['#^https://chat\.openai\.com/connector_platform_oauth_redirect$#',  'OpenAI (ChatGPT)'],
      // forma attuale dei connettori ChatGPT: un identificativo per ogni connettore creato
      ['#^https://chatgpt\.com/connector/oauth/[A-Za-z0-9_-]{1,128}$#',      'OpenAI (ChatGPT)'],
      // programmi sul computer dell'utente (Claude Code, Claude Desktop, Gemini CLI…): indirizzo locale
      ['#^http://(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(/[^\s]*)?$#', ''],
      // app Gemini: indirizzo esatto da aggiungere in cfg/cfg_oauth.php dopo la prima prova
    ],
  ];
  $f = __DIR__ . '/../cfg/cfg_oauth.php';
  if (is_file($f)) {
    $over = require $f;
    if (is_array($over) && is_array($over['redirects'] ?? null)) $cfg['redirects'] = $over['redirects'];
  }
  return $cfg;
}

/** Fornitore per un indirizzo di ritorno ammesso, '' per i programmi locali, null se NON ammesso. */
function oauth_redirect_provider(string $uri): ?string {
  if (strlen($uri) > 1000) return null;
  foreach (oauth_cfg()['redirects'] as [$re, $provider]) {
    if (@preg_match($re, $uri) === 1) return (string)$provider;
  }
  return null;
}

/** Indirizzi pubblici: emittente (issuer), risorsa MCP, endpoint. */
function oauth_issuer(): string {
  $u = app_base_url();   // con base_url in cfg_ini.php vale quello; altrimenti è giusto per gli script in api/
  $cfg = require __DIR__ . '/../cfg/cfg_ini.php';
  $dir = str_replace('\\', '/', dirname((string)($_SERVER['SCRIPT_NAME'] ?? '/')));
  if (empty($cfg['base_url']) && basename($dir) !== 'api') {
    // script nella radice dell'app (oauth_consent.php): app_base_url è salito di un livello di troppo
    $p = parse_url($u);
    return ($p['scheme'] ?? 'https') . '://' . ($p['host'] ?? '') . (isset($p['port']) ? ':' . $p['port'] : '') . rtrim($dir, '/');
  }
  return $u;
}
function oauth_resource(): string { return oauth_issuer() . '/api/mcp.php'; }
function oauth_endpoint(string $action): string { return oauth_issuer() . '/api/oauth.php?action=' . $action; }
/** Metadati della risorsa nella radice del dominio, con il percorso inserito (RFC 9728 §3.1). */
function oauth_resource_metadata_url(): string {
  $p = parse_url(oauth_resource());
  return ($p['scheme'] ?? 'https') . '://' . ($p['host'] ?? '') . (isset($p['port']) ? ':' . $p['port'] : '')
       . '/.well-known/oauth-protected-resource' . ($p['path'] ?? '');
}

function oauth_scopes_norm(string $s): array {
  $ok = ['read', 'write'];
  return array_values(array_intersect($ok, preg_split('/[\s,]+/', strtolower($s)) ?: []));
}

/**
 * Client per client_id: registrato (DCR) oppure documento dei metadati del client (CIMD: client_id è un
 * indirizzo https che restituisce il documento). null se sconosciuto o non valido.
 */
function oauth_client(PDO $pdo, string $clientId): ?array {
  if ($clientId === '' || strlen($clientId) > 255) return null;
  $st = $pdo->prepare("SELECT * FROM oauth_clients WHERE client_id = ?");
  $st->execute([$clientId]);
  $c = $st->fetch(PDO::FETCH_ASSOC);
  if ($c && $c['kind'] === 'cimd' && strtotime((string)($c['last_used_at'] ?? $c['created_at'])) > time() - 86400) {
    $c['redirect_uris'] = json_decode((string)$c['redirect_uris'], true) ?: [];
    return $c;
  }
  if ($c && $c['kind'] === 'dcr') {
    $c['redirect_uris'] = json_decode((string)$c['redirect_uris'], true) ?: [];
    return $c;
  }
  // CIMD: si legge (o rilegge dopo un giorno) il documento all'indirizzo client_id
  if (!preg_match('#^https://[^\s/]+/\S+$#', $clientId)) return null;
  $doc = oauth_fetch_json($clientId);
  if (!is_array($doc) || ($doc['client_id'] ?? '') !== $clientId) return null;
  $uris = array_values(array_filter((array)($doc['redirect_uris'] ?? []), 'is_string'));
  if (!$uris) return null;
  $name = mb_substr(trim((string)($doc['client_name'] ?? '')), 0, 190) ?: (string)parse_url($clientId, PHP_URL_HOST);
  $pdo->prepare("REPLACE INTO oauth_clients (client_id, client_name, redirect_uris, auth_method, kind, last_used_at)
                 VALUES (?, ?, ?, 'none', 'cimd', NOW())")
      ->execute([$clientId, $name, json_encode($uris, JSON_UNESCAPED_SLASHES)]);
  return ['client_id' => $clientId, 'client_name' => $name, 'redirect_uris' => $uris, 'auth_method' => 'none',
          'kind' => 'cimd', 'client_secret_hash' => null];
}

/** Documento JSON da un indirizzo https (CIMD): al massimo 64 KB, 5 secondi, niente reindirizzamenti. */
function oauth_fetch_json(string $url) {
  $ch = curl_init($url);
  curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 5, CURLOPT_CONNECTTIMEOUT => 3,
                          CURLOPT_FOLLOWLOCATION => false, CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
                          CURLOPT_HTTPHEADER => ['Accept: application/json'], CURLOPT_MAXFILESIZE => 65536]);
  $ca = realpath(__DIR__ . '/../cfg/cacert.pem');
  if ($ca) curl_setopt($ch, CURLOPT_CAINFO, $ca);
  $body = curl_exec($ch);
  $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
  curl_close($ch);
  if ($body === false || $code !== 200 || strlen((string)$body) > 65536) return null;
  return json_decode((string)$body, true);
}

/** Nome del fornitore da mostrare (a chi vanno i dati letti dall'assistente). */
function oauth_provider_label(string $provider, string $clientName): string {
  if ($provider !== '') return $provider;
  return t('oauth.provider_local', ['client' => $clientName !== '' ? $clientName : 'client']);
}

/** Token casuali: rat_ (accesso, come i token personali), rrt_ (rinnovo), codice monouso. */
function oauth_random(string $prefix): string { return $prefix . bin2hex(random_bytes(24)); }

/**
 * Rilascia un token d'accesso (riga di ai_user_tokens legata alla concessione) e un token di rinnovo.
 * La scadenza del token d'accesso non supera quella della concessione.
 */
function oauth_issue_tokens(PDO $pdo, array $grant): array {
  $grantEnd = strtotime((string)$grant['expires_at']);
  $access = oauth_random('rat_');
  $life = max(60, min(OAUTH_ACCESS_SECONDS, $grantEnd - time()));
  $pdo->prepare("INSERT INTO ai_user_tokens (user_id, grant_id, name, token_sha256, hint, scopes, expires_at)
                 VALUES (?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))")
      ->execute([(int)$grant['user_id'], (int)$grant['grant_id'], mb_substr('OAuth: ' . $grant['client_name'], 0, 100),
                 hash('sha256', $access), substr($access, -4), 'ai ' . $grant['scopes'], $life]);
  $refresh = oauth_random('rrt_');
  $pdo->prepare("INSERT INTO oauth_refresh (token_hash, grant_id, expires_at) VALUES (?, ?, ?)")
      ->execute([hash('sha256', $refresh), (int)$grant['grant_id'], $grant['expires_at']]);
  // token d'accesso scaduti della stessa concessione: si tolgono (la tabella non cresce)
  $pdo->prepare("DELETE FROM ai_user_tokens WHERE grant_id = ? AND expires_at < NOW() - INTERVAL 1 DAY")->execute([(int)$grant['grant_id']]);
  return ['access_token' => $access, 'token_type' => 'Bearer', 'expires_in' => $life,
          'refresh_token' => $refresh, 'scope' => $grant['scopes']];
}

/** Revoca una concessione e tutti i suoi token. */
function oauth_revoke_grant(PDO $pdo, int $grantId): void {
  $pdo->prepare("UPDATE oauth_grants SET revoked_at = NOW() WHERE grant_id = ? AND revoked_at IS NULL")->execute([$grantId]);
  $pdo->prepare("UPDATE ai_user_tokens SET revoked_at = NOW() WHERE grant_id = ? AND revoked_at IS NULL")->execute([$grantId]);
  $pdo->prepare("UPDATE oauth_refresh SET used_at = NOW() WHERE grant_id = ? AND used_at IS NULL")->execute([$grantId]);
}
