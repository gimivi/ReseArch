<?php
// =============================================================================
// api/mcp_live.php — dashboard collegata all'assistente (interruttore «Assistente collegato»)
// =============================================================================
// _doc/arch-mcp.md §9. Usato SOLO dalla pagina della dashboard, con la sessione del browser
// (un token qui non vale): l'utente acceso l'interruttore dà il consenso. I comandi li scrive
// api/mcp.php (strumenti live_*) per lo stesso utente; la pagina li esegue e risponde.
//
//   POST action=connect                     → {live_id, page_key}   (chiude le sessioni precedenti dell'utente)
//   POST action=disconnect {live_id, page_key}
//   POST action=poll {live_id, page_key, panels}  → {command|null}   ogni ~1,5 s; panels = pannelli della pagina
//   POST action=result {live_id, page_key, cmd_id, status: done|error, result}
//   POST action=data_write {live_id, page_key, cmd_id, confirm: true|false}  → esegue (o annulla) la scrittura
//        sul database dei dati che il comando data_write porta con sé (api/mcp_data.php, arch-mcp.md §25)
//
// Permesso: utente registrato con 'mcp' («Assistenti esterni»), mai ospiti, mai durante «Accedi come».
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

// solo sessione del browser: un'intestazione Bearer qui non vale (come api/ai_tokens.php)
unset($_SERVER['HTTP_AUTHORIZATION'], $_SERVER['REDIRECT_HTTP_AUTHORIZATION']);
if (session_status() === PHP_SESSION_NONE) session_start();
require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/visibility.php';
require_once __DIR__ . '/app_catalog.php';

function ml_out(bool $ok, $data = null, string $err = '', int $code = 200): never {
  http_response_code($code);
  echo json_encode($ok ? ['success' => true, 'data' => $data] : ['success' => false, 'error' => $err],
                   JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}

$user = $_SESSION['user'] ?? null;
$wpId = (int)($_SESSION['wp_id'] ?? 0);
$impersonating = isset($_SESSION['impersonator']);
session_write_close();   // il polling non deve bloccare le altre richieste della pagina

if (!ra_session_user_ok($user) || ra_is_guest($user) || (int)($user['id'] ?? 0) <= 0) ml_out(false, null, t('ai.err.login'), 401);
if ($impersonating) ml_out(false, null, t('ai.err.token_impersonating'), 403);
if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') ml_out(false, null, 'POST only', 405);

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/log_tool.php';
if (!user_has_perm(user_caps($pdo, $user), 'mcp')) ml_out(false, null, t('oauth.err.no_perm'), 403);

$uid = (int)$user['id'];
$in = json_decode((string)file_get_contents('php://input'), true) ?: [];
$action = (string)($in['action'] ?? '');

/** Sessione live della pagina (verifica utente e chiave), o errore. */
function ml_session(PDO $pdo, int $uid, array $in): array {
  $st = $pdo->prepare("SELECT * FROM mcp_live_sessions WHERE live_id = ? AND user_id = ? AND closed_at IS NULL LIMIT 1");
  $st->execute([(int)($in['live_id'] ?? 0), $uid]);
  $s = $st->fetch(PDO::FETCH_ASSOC);
  if (!$s || !hash_equals((string)$s['page_key'], (string)($in['page_key'] ?? ''))) ml_out(false, null, 'live session closed', 409);
  return $s;
}

switch ($action) {
  case 'connect': {
    if ($wpId <= 0) ml_out(false, null, 'no work package open', 400);
    $pdo->prepare("UPDATE mcp_live_sessions SET closed_at = NOW() WHERE user_id = ? AND closed_at IS NULL")->execute([$uid]);
    $pdo->prepare("UPDATE mcp_live_commands SET status = 'expired' WHERE user_id = ? AND status IN ('pending','taken')")->execute([$uid]);
    $key = bin2hex(random_bytes(16));
    $pdo->prepare("INSERT INTO mcp_live_sessions (user_id, wp_id, page_key) VALUES (?, ?, ?)")->execute([$uid, $wpId, $key]);
    $id = (int)$pdo->lastInsertId();
    log_activity('mcp:live_connect', 'mcp_live', $id, '', ['wp_id' => $wpId]);
    ml_out(true, ['live_id' => $id, 'page_key' => $key]);
  }
  case 'disconnect': {
    $s = ml_session($pdo, $uid, $in);
    $pdo->prepare("UPDATE mcp_live_sessions SET closed_at = NOW() WHERE live_id = ?")->execute([(int)$s['live_id']]);
    $pdo->prepare("UPDATE mcp_live_commands SET status = 'expired' WHERE live_id = ? AND status IN ('pending','taken')")->execute([(int)$s['live_id']]);
    log_activity('mcp:live_disconnect', 'mcp_live', (int)$s['live_id'], '');
    ml_out(true, ['closed' => true]);
  }
  case 'poll': {
    $s = ml_session($pdo, $uid, $in);
    $panels = json_encode(array_slice(is_array($in['panels'] ?? null) ? $in['panels'] : [], 0, 30), JSON_UNESCAPED_UNICODE);
    $pdo->prepare("UPDATE mcp_live_sessions SET last_seen = NOW(), panels = ? WHERE live_id = ?")->execute([$panels, (int)$s['live_id']]);
    // comandi rimasti in attesa troppo a lungo: scaduti (lo strumento ha già smesso di aspettare)
    $pdo->prepare("UPDATE mcp_live_commands SET status = 'expired' WHERE live_id = ? AND status = 'pending' AND created_at < NOW() - INTERVAL 5 MINUTE")
        ->execute([(int)$s['live_id']]);
    $st = $pdo->prepare("SELECT cmd_id, command, payload FROM mcp_live_commands WHERE live_id = ? AND status = 'pending' ORDER BY cmd_id LIMIT 1");
    $st->execute([(int)$s['live_id']]);
    $c = $st->fetch(PDO::FETCH_ASSOC);
    if (!$c) ml_out(true, ['command' => null]);
    $up = $pdo->prepare("UPDATE mcp_live_commands SET status = 'taken', taken_at = NOW() WHERE cmd_id = ? AND status = 'pending'");
    $up->execute([(int)$c['cmd_id']]);
    if ($up->rowCount() !== 1) ml_out(true, ['command' => null]);
    ml_out(true, ['command' => ['cmd_id' => (int)$c['cmd_id'], 'command' => $c['command'],
                                'payload' => json_decode((string)$c['payload'], true) ?: new stdClass()]]);
  }
  case 'data_write': {
    // Conferma dell'utente a una scrittura sul database dei dati (strumento MCP data_execute, arch-mcp.md §25).
    // Il testo SQL NON arriva dalla pagina: è quello salvato nel comando dal server MCP.
    require_once __DIR__ . '/mcp_data.php';
    $s = ml_session($pdo, $uid, $in);
    $st = $pdo->prepare("SELECT cmd_id, payload FROM mcp_live_commands
                         WHERE cmd_id = ? AND live_id = ? AND user_id = ? AND status = 'taken' AND command = 'data_write'");
    $st->execute([(int)($in['cmd_id'] ?? 0), (int)$s['live_id'], $uid]);
    $c = $st->fetch(PDO::FETCH_ASSOC);
    if (!$c) ml_out(false, null, 'command not found or already answered', 409);
    $p = json_decode((string)$c['payload'], true) ?: [];
    $save = function (string $status, array $res) use ($pdo, $c, $s) {
      $pdo->prepare("UPDATE mcp_live_commands SET status = ?, result = ?, done_at = NOW() WHERE cmd_id = ? AND live_id = ? AND status = 'taken'")
          ->execute([$status, json_encode($res, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR),
                     (int)$c['cmd_id'], (int)$s['live_id']]);
    };
    if (empty($in['confirm'])) {
      $save('error', ['error' => "Cancelled by the user: nothing was changed."]);
      log_activity('mcp:data_write_cancel', 'mcp_live', (int)$c['cmd_id'], '', ['statements' => (int)($p['statements'] ?? 0)]);
      ml_out(true, ['cancelled' => true]);
    }
    if (!mcp_data_allowed($uid)) { $save('error', ['error' => 'data tools not enabled for this user']); ml_out(false, null, 'not enabled', 403); }
    try {
      $res = mcp_data_execute((string)($p['db'] ?? ''), (string)($p['sql'] ?? ''));
    } catch (Throwable $e) {
      $res = ['ok' => false, 'error' => $e->getMessage(), 'note' => 'nothing was changed'];
    }
    $save('done', $res);
    log_activity('mcp:data_write', 'mcp_live', (int)$c['cmd_id'], '', ['ok' => $res['ok'] ?? false,
                 'statements' => $res['statements'] ?? 0, 'rows' => $res['rows'] ?? null, 'reason' => mb_substr((string)($p['reason'] ?? ''), 0, 300)]);
    ml_out(true, $res);
  }
  case 'result': {
    $s = ml_session($pdo, $uid, $in);
    $status = ($in['status'] ?? '') === 'done' ? 'done' : 'error';
    $res = json_encode($in['result'] ?? null, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR);
    if ($res === false || strlen($res) > 4_000_000) { $status = 'error'; $res = json_encode(['error' => 'result too large']); }
    $pdo->prepare("UPDATE mcp_live_commands SET status = ?, result = ?, done_at = NOW()
                   WHERE cmd_id = ? AND live_id = ? AND status = 'taken'")
        ->execute([$status, $res, (int)($in['cmd_id'] ?? 0), (int)$s['live_id']]);
    ml_out(true, ['saved' => true]);
  }
}
ml_out(false, null, 'unknown action', 400);
