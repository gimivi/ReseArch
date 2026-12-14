<?php
// =============================================================================
// api/remote_pair.php — abbinamento cellulare ↔ pannello con un QR code
// =============================================================================
// _doc/arch-iot-dispositivi.md §13. Il PHP fa solo da "centralino" per pochi secondi: il pannello
// (app/shared/remote-input.mjs) deposita la sua offerta WebRTC, il cellulare (remote.php) la legge
// e lascia la risposta, il pannello la ritira. Poi i due browser parlano direttamente e la riga
// sparisce. I dati dei sensori non passano mai di qui.
//
//   POST action=create  offer, label, mode   (pannello) → {token, expires_in}
//                       [resume]             ripresa dopo il ricaricamento della pagina (§13.8): il
//                                            codice è quello già scambiato col cellulare sul canale
//                                            diretto, il cellulare lo cerca con action=offer
//   GET  action=poll    k                    (pannello) → {taken, answer|null}; con la risposta la riga si cancella
//   POST action=cancel  k                    (pannello) → la riga si cancella (finestra chiusa)
//   GET  action=offer   k                    (cellulare) → {offer, label, mode}
//   POST action=answer  k, answer            (cellulare) → la risposta è depositata (una volta sola)
//
// Regole: codice di 64 cifre esadecimali, conservato solo come impronta SHA-256; vale 5 minuti;
// cellulare e pannello devono essere lo STESSO utente (membro con id, o ospite SSO con
// fornitore + soggetto). Tabella: remote_pairings
// (_doc/sql-da-eseguire/migration_remote_pairings_2026-12-05.sql).
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

if (session_status() === PHP_SESSION_NONE) {
  session_start();
}
require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/visibility.php';   // ra_session_user_ok, ra_is_guest

const RP_TTL_S      = 300;      // validità del QR code
const RP_MAX_SDP    = 65536;    // un'offerta WebRTC senza server ICE sta in pochi KB
const RP_MAX_ACTIVE = 10;       // abbinamenti aperti insieme per utente

function rp_ok($data = null): never {
  echo json_encode(['success' => true, 'data' => $data], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}
function rp_err(string $msg, int $code = 400): never {
  http_response_code($code);
  echo json_encode(['success' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
  exit;
}

$user = $_SESSION['user'] ?? null;
if (!ra_session_user_ok($user)) rp_err(t('remote.err.login'), 401);

/** Chi è l'utente, in una stringa: lo stesso sul PC e sul cellulare. */
function rp_user_key(array $u): string {
  if ((int)($u['id'] ?? 0) > 0) return 'u:' . (int)$u['id'];
  return 'g:' . (string)($u['provider'] ?? '') . ':' . (string)($u['subject'] ?? '');
}
$userKey = rp_user_key($user);
if ($userKey === 'g::') rp_err(t('remote.err.login'), 401);

// la sessione non serve più: liberarla subito, così le richieste ripetute del pannello non
// bloccano le altre richieste della stessa sessione
session_write_close();

require_once __DIR__ . '/db.php';

$action = (string)($_REQUEST['action'] ?? '');
$isPost = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';

/** Legge e controlla un SDP (offerta o risposta) dal POST. */
function rp_sdp(string $field): string {
  $sdp = (string)($_POST[$field] ?? '');
  if ($sdp === '' || strlen($sdp) > RP_MAX_SDP || !str_starts_with($sdp, 'v=0')) rp_err(t('remote.err.bad_request'));
  return $sdp;
}

/** Riga dell'abbinamento dal codice k, solo se è dell'utente e non è scaduta. */
function rp_row(PDO $pdo, string $userKey): array {
  $k = (string)($_REQUEST['k'] ?? '');
  if (!preg_match('/^[0-9a-f]{64}$/', $k)) rp_err(t('remote.err.bad_code'));
  $st = $pdo->prepare("SELECT rp_id, user_key, label, mode, offer, answer, taken_at, (expires_at <= NOW()) AS expired
                       FROM remote_pairings WHERE token_hash = ? LIMIT 1");
  $st->execute([hash('sha256', $k)]);
  $row = $st->fetch(PDO::FETCH_ASSOC);
  if (!$row || (int)$row['expired'] === 1) rp_err(t('remote.err.expired'), 404);
  if (!hash_equals((string)$row['user_key'], $userKey)) rp_err(t('remote.err.other_user'), 403);
  return $row;
}

try {
  // ── pannello: nuovo QR code ──────────────────────────────────────────────
  if ($action === 'create') {
    if (!$isPost) rp_err(t('errors.method_not_allowed'), 405);
    $offer = rp_sdp('offer');
    $label = mb_substr(trim((string)($_POST['label'] ?? '')), 0, 200);
    $mode  = in_array($_POST['mode'] ?? '', ['model', 'view', 'none'], true) ? (string)$_POST['mode'] : 'none';   // none: pannello con i soli menu

    $pdo->exec("DELETE FROM remote_pairings WHERE expires_at <= NOW()");
    $st = $pdo->prepare("SELECT COUNT(*) FROM remote_pairings WHERE user_key = ?");
    $st->execute([$userKey]);
    if ((int)$st->fetchColumn() >= RP_MAX_ACTIVE) rp_err(t('remote.err.too_many'), 429);

    // ripresa: codice già noto al cellulare (scambiato sul canale cifrato), una riga sola
    $resume = (string)($_POST['resume'] ?? '');
    if ($resume !== '' && !preg_match('/^[0-9a-f]{64}$/', $resume)) rp_err(t('remote.err.bad_code'));
    $token = $resume !== '' ? $resume : bin2hex(random_bytes(32));
    if ($resume !== '') {
      $pdo->prepare("DELETE FROM remote_pairings WHERE token_hash = ? AND user_key = ?")
          ->execute([hash('sha256', $token), $userKey]);
    }
    $pdo->prepare("INSERT INTO remote_pairings (token_hash, user_key, label, mode, offer, expires_at)
                   VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL " . RP_TTL_S . " SECOND))")
        ->execute([hash('sha256', $token), $userKey, $label, $mode, $offer]);
    rp_ok(['token' => $token, 'expires_in' => RP_TTL_S]);
  }

  // ── pannello: c'è la risposta? ───────────────────────────────────────────
  if ($action === 'poll') {
    $row = rp_row($pdo, $userKey);
    if ($row['answer'] === null) rp_ok(['taken' => $row['taken_at'] !== null, 'answer' => null]);
    $pdo->prepare("DELETE FROM remote_pairings WHERE rp_id = ?")->execute([(int)$row['rp_id']]);
    rp_ok(['taken' => true, 'answer' => $row['answer']]);
  }

  // ── pannello: finestra chiusa senza abbinamento ──────────────────────────
  if ($action === 'cancel') {
    if (!$isPost) rp_err(t('errors.method_not_allowed'), 405);
    $k = (string)($_POST['k'] ?? '');
    if (preg_match('/^[0-9a-f]{64}$/', $k)) {
      $pdo->prepare("DELETE FROM remote_pairings WHERE token_hash = ? AND user_key = ?")
          ->execute([hash('sha256', $k), $userKey]);
    }
    rp_ok();
  }

  // ── cellulare: legge l'offerta ───────────────────────────────────────────
  if ($action === 'offer') {
    $row = rp_row($pdo, $userKey);
    if ($row['answer'] !== null) rp_err(t('remote.err.used'), 409);
    if ($row['taken_at'] === null) {
      $pdo->prepare("UPDATE remote_pairings SET taken_at = NOW() WHERE rp_id = ?")->execute([(int)$row['rp_id']]);
    }
    rp_ok(['offer' => $row['offer'], 'label' => $row['label'], 'mode' => $row['mode']]);
  }

  // ── cellulare: deposita la risposta (una volta sola) ─────────────────────
  if ($action === 'answer') {
    if (!$isPost) rp_err(t('errors.method_not_allowed'), 405);
    $answer = rp_sdp('answer');
    $row = rp_row($pdo, $userKey);
    $st = $pdo->prepare("UPDATE remote_pairings SET answer = ? WHERE rp_id = ? AND answer IS NULL");
    $st->execute([$answer, (int)$row['rp_id']]);
    if ($st->rowCount() !== 1) rp_err(t('remote.err.used'), 409);
    rp_ok();
  }

  rp_err(t('remote.err.bad_request'));
} catch (Throwable $e) {
  error_log('remote_pair: ' . $e->getMessage());
  rp_err(t('errors.internal'), 500);
}
