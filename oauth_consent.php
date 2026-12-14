<?php
// oauth_consent.php — pagina di consenso di ReseArch per gli assistenti AI esterni (OAuth, _doc/arch-mcp.md §5.3)
//
// Si apre in una finestra di ReseArch (non dentro il client): l'utente entra con il login di ReseArch, legge chi
// chiede l'accesso, cosa potrà fare, per quanto tempo, dove tornerà la risposta e a quale fornitore andranno i dati
// letti; poi Autorizza o Rifiuta. La richiesta arriva da api/oauth_authorize.php (già controllata) in sessione.
declare(strict_types=1);

if (session_status() === PHP_SESSION_NONE) session_start();
require_once __DIR__ . '/api/i18n.php';
require_once __DIR__ . '/api/oauth_common.php';
ra_i18n_set_research(null);

$rid = preg_replace('/[^0-9a-f]/', '', (string)($_GET['req'] ?? $_POST['req'] ?? ''));
$req = $_SESSION['oauth_req'][$rid] ?? null;

function oc_page_error(string $msg): never {
  http_response_code(400);
  $pageTitle = 'ReseArch';
  echo '<!DOCTYPE html><html lang="' . htmlspecialchars(ra_lang()) . '"><head>';
  require __DIR__ . '/partials/head.php';
  echo '</head><body class="bg-light"><main class="container py-5" style="max-width:560px"><div class="card shadow-sm"><div class="card-body">'
     . '<h1 class="h5">' . te('oauth.title') . '</h1><p class="mb-0">' . htmlspecialchars($msg) . '</p></div></div></main></body></html>';
  exit;
}

if (!$req || (time() - (int)$req['at']) > 900) oc_page_error(t('oauth.err.request'));

// Ritorno al client: errore o codice
function oc_back(array $req, array $params): never {
  $sep = str_contains($req['redirect_uri'], '?') ? '&' : '?';
  header('Cache-Control: no-store');
  header('Location: ' . $req['redirect_uri'] . $sep . http_build_query($params + ['state' => $req['state'], 'iss' => oauth_issuer()]));
  exit;
}

// Login di ReseArch (password o SSO), poi di nuovo qui
$user = $_SESSION['user'] ?? null;
if (!is_array($user) || (int)($user['id'] ?? 0) <= 0 || !empty($user['guest'])) {
  $_SESSION['ra_after_login'] = 'oauth_consent.php?req=' . $rid;
  header('Location: index.php');
  exit;
}
if (isset($_SESSION['impersonator'])) oc_page_error(t('oauth.err.impersonating'));

require_once __DIR__ . '/api/db.php';
require_once __DIR__ . '/api/app_catalog.php';
if (!user_has_perm(user_caps($pdo, $user), 'mcp')) oc_page_error(t('oauth.err.no_perm'));

$provider = oauth_provider_label((string)$req['provider'], (string)$req['client_name']);
$clientName = (string)$req['client_name'] !== '' ? (string)$req['client_name'] : (string)parse_url($req['redirect_uri'], PHP_URL_HOST);
$backHost = (string)parse_url($req['redirect_uri'], PHP_URL_HOST) . ((string)$req['provider'] === '' ? ' (' . t('oauth.local') . ')' : '');
$_SESSION['oauth_csrf'] ??= bin2hex(random_bytes(16));

// ── risposta dell'utente ────────────────────────────────────────────────────
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
  if (!hash_equals((string)$_SESSION['oauth_csrf'], (string)($_POST['csrf'] ?? ''))) oc_page_error(t('oauth.err.request'));
  unset($_SESSION['oauth_req'][$rid]);
  if (($_POST['decision'] ?? '') !== 'allow') oc_back($req, ['error' => 'access_denied', 'error_description' => 'The user refused']);

  $dur = (string)($_POST['duration'] ?? OAUTH_DEFAULT_DURATION);
  $secs = OAUTH_DURATIONS[$dur] ?? OAUTH_DURATIONS[OAUTH_DEFAULT_DURATION];
  $scopes = !empty($_POST['write']) ? 'read write' : 'read';
  $pdo->prepare("INSERT INTO oauth_grants (user_id, client_id, client_name, provider, scopes, redirect_uri, expires_at)
                 VALUES (?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))")
      ->execute([(int)$user['id'], $req['client_id'], mb_substr($clientName, 0, 190), mb_substr($provider, 0, 100),
                 $scopes, $req['redirect_uri'], $secs]);
  $gid = (int)$pdo->lastInsertId();
  $code = oauth_random('');
  $pdo->prepare("INSERT INTO oauth_codes (code_hash, grant_id, client_id, redirect_uri, code_challenge, resource, expires_at)
                 VALUES (?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? SECOND))")
      ->execute([hash('sha256', $code), $gid, $req['client_id'], $req['redirect_uri'], $req['code_challenge'], $req['resource'], OAUTH_CODE_SECONDS]);

  require_once __DIR__ . '/api/log_tool.php';
  log_activity('oauth:grant', 'oauth_grant', $gid, $clientName, ['scopes' => $scopes, 'duration' => $dur, 'provider' => $provider]);
  // e-mail di avviso: se non è stato l'utente, revoca da account.php
  try {
    require_once __DIR__ . '/api/mail_helper.php';
    $to = (string)($user['email'] ?? '');
    if ($to !== '') {
      $link = oauth_issuer() . '/account.php';
      $vars = ['client' => $clientName, 'provider' => $provider, 'scopes' => t($scopes === 'read' ? 'oauth.scope_read_short' : 'oauth.scope_write_short'), 'link' => $link];
      mail_send_one($to, t('oauth.mail.subject', $vars),
                    '<p>' . htmlspecialchars(t('oauth.mail.body', $vars)) . '</p><p><a href="' . htmlspecialchars($link) . '">' . htmlspecialchars($link) . '</a></p>',
                    t('oauth.mail.body', $vars) . "\n\n" . $link);
    }
  } catch (Throwable $e) {
    error_log('oauth_consent mail: ' . $e->getMessage());   // l'avviso non blocca l'autorizzazione
  }
  oc_back($req, ['code' => $code]);
}

$pageTitle = t('oauth.title');
$who = trim(($user['first_name'] ?? '') . ' ' . ($user['last_name'] ?? '')) ?: (string)($user['user_name'] ?? '');
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars(ra_lang()) ?>">
<head>
<?php require __DIR__ . '/partials/head.php'; ?>
</head>
<body class="bg-light">
<main class="flex-grow-1 d-flex">
<div class="container d-flex align-items-center justify-content-center py-4">
  <div class="card shadow-sm" style="max-width: 560px; width: 100%;">
    <div class="card-body">
      <h1 class="text-center mb-2">
        <img src="img/Logo_Research.svg" alt="<?= te('app.name') ?>" width="96" height="96">
      </h1>
      <h2 class="h5 text-center mb-3"><?= te('oauth.title') ?></h2>

      <p class="fs-6"><?= t('oauth.asks', ['client' => '<strong>' . htmlspecialchars($clientName) . '</strong>', 'user' => '<strong>' . htmlspecialchars($who) . '</strong>']) ?></p>

      <form method="post" action="oauth_consent.php">
        <input type="hidden" name="req" value="<?= htmlspecialchars($rid) ?>">
        <input type="hidden" name="csrf" value="<?= htmlspecialchars((string)$_SESSION['oauth_csrf']) ?>">

        <fieldset class="mb-3">
          <legend class="h6"><?= te('oauth.can') ?></legend>
          <div class="form-check">
            <input class="form-check-input" type="checkbox" checked disabled id="ocRead">
            <label class="form-check-label" for="ocRead"><?= te('oauth.scope_read') ?></label>
          </div>
          <div class="form-check">
            <input class="form-check-input" type="checkbox" name="write" value="1" id="ocWrite">
            <label class="form-check-label" for="ocWrite"><?= te('oauth.scope_write') ?></label>
          </div>
        </fieldset>

        <div class="mb-3">
          <label class="form-label h6" for="ocDur"><?= te('oauth.duration') ?></label>
          <select class="form-select" name="duration" id="ocDur">
            <?php foreach (array_keys(OAUTH_DURATIONS) as $d): ?>
              <option value="<?= $d ?>"<?= $d === OAUTH_DEFAULT_DURATION ? ' selected' : '' ?>><?= te('oauth.dur.' . $d) ?></option>
            <?php endforeach; ?>
          </select>
        </div>

        <ul class="list-unstyled small mb-3">
          <li class="mb-1"><i class="bi bi-arrow-return-left me-1" aria-hidden="true"></i><?= te('oauth.back_to') ?> <strong><?= htmlspecialchars($backHost) ?></strong></li>
          <li class="mb-1"><i class="bi bi-info-circle me-1" aria-hidden="true"></i><?= t('oauth.data_notice', ['provider' => '<strong>' . htmlspecialchars($provider) . '</strong>']) ?></li>
          <li><i class="bi bi-shield-check me-1" aria-hidden="true"></i><?= te('oauth.revoke_hint') ?></li>
        </ul>

        <div class="d-flex gap-2 justify-content-end">
          <button type="submit" name="decision" value="deny" class="btn btn-outline-secondary"><?= te('oauth.deny') ?></button>
          <button type="submit" name="decision" value="allow" class="btn btn-primary"><?= te('oauth.allow') ?></button>
        </div>
      </form>
    </div>
  </div>
</div>
</main>
<?php require __DIR__ . '/partials/a11y_footer.php'; ?>
</body>
</html>
