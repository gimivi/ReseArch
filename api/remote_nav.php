<?php
// =============================================================================
// api/remote_nav.php — ricerche e workpackage per il telecomando (_doc/arch-iot-dispositivi.md §13.8)
// =============================================================================
// Il cellulare legge gli elenchi con la SUA sessione (stesso utente del computer); la scelta la
// esegue il computer (app/shared/remote-hub.mjs), che poi apre dashboard.php e si ricollega al
// cellulare con il codice di ripresa (api/remote_pair.php, resume).
//
//   GET  action=researches              → [{id, title, year}]   ricerche visibili
//   GET  action=wps       res_id        → [{id, title}]         WP visibili della ricerca
//   POST action=go        res_id, wp_id → ricerca e WP in sessione (come researches.php +
//                                          workpackages.php); poi il computer apre dashboard.php
//
// Visibilità: le stesse funzioni delle pagine (api/visibility.php, _doc/arch-permessi.md §11.5).
// dashboard.php ricontrolla comunque il WP all'apertura.
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

// token personale (Bearer rat_…, scope read): sessione solo per questa richiesta — _doc/arch-mcp.md §5.2
require_once __DIR__ . '/auth.php';
if (session_status() === PHP_SESSION_NONE) {
  session_start();
}
require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/visibility.php';

function rn_ok($data = null): never {
  echo json_encode(['success' => true, 'data' => $data], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}
function rn_err(string $msg, int $code = 400): never {
  http_response_code($code);
  echo json_encode(['success' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
  exit;
}

$user = $_SESSION['user'] ?? null;
if (!ra_session_user_ok($user)) rn_err(t('remote.err.login'), 401);
$userId = (int)($user['id'] ?? 0);

require_once __DIR__ . '/db.php';

$action = (string)($_REQUEST['action'] ?? '');
$isPost = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';

/** Riga completa della ricerca (stessa query di workpackages.php), solo se visibile. */
function rn_research(PDO $pdo, array $user, int $userId, int $resId): ?array {
  $st = $pdo->prepare("
    SELECT
        r.*,
        ur.perm AS res_perm,
        f.folder_name AS res_folder_name,
        (
            SELECT GROUP_CONCAT(CONCAT(u.first_name,' ',u.last_name) ORDER BY u.last_name SEPARATOR ', ')
            FROM users_res_permissions urp
            JOIN users u ON u.id = urp.user_id
            WHERE urp.res_id = r.res_id
              AND urp.perm IN ('P')
        ) AS res_pi,
        (
            SELECT GROUP_CONCAT(CONCAT(u.first_name,' ',u.last_name) ORDER BY u.last_name SEPARATOR ', ')
            FROM users_res_permissions urp
            JOIN users u ON u.id = urp.user_id
            WHERE urp.res_id = r.res_id
              AND urp.perm IN ('W','I')
        ) AS res_investigator
    FROM researches r
    LEFT JOIN users_res_permissions ur
      ON ur.res_id = r.res_id
     AND ur.user_id = :user_id
    LEFT JOIN folders f
      ON f.folder_id = r.res_folder_id
    WHERE r.res_id = :res_id
    LIMIT 1");
  $st->execute([':res_id' => $resId, ':user_id' => $userId]);
  $r = $st->fetch(PDO::FETCH_ASSOC);
  if (!$r || !ra_can_see_research($user, (int)$r['res_show'], $r['res_perm'] ?? null)) return null;
  return $r;
}

/** WP visibili della ricerca (stesse regole di workpackages.php). */
function rn_wps(PDO $pdo, array $user, int $userId, array $research): array {
  $st = $pdo->prepare("
    SELECT wp.wp_id, wp.wp_title, wp.wp_show, uwp.perm AS wp_perm
    FROM workpackages wp
    LEFT JOIN users_wp_permissions uwp
      ON uwp.wp_id = wp.wp_id
     AND uwp.user_id = :user_id
    WHERE wp.res_id = :res_id
    ORDER BY wp.wp_ord, wp.wp_title ASC");
  $st->execute([':user_id' => $userId, ':res_id' => (int)$research['res_id']]);
  $resPerm = $research['res_perm'] ?? null;
  return array_values(array_filter(
    $st->fetchAll(PDO::FETCH_ASSOC),
    fn(array $wp): bool => ra_can_see_wp($user, $resPerm, (int)$wp['wp_show'], $wp['wp_perm'] ?? null)
  ));
}

try {
  // ── elenco delle ricerche ────────────────────────────────────────────────
  if ($action === 'researches') {
    session_write_close();
    $st = $pdo->prepare("
      SELECT r.res_id, r.res_title, r.res_year, r.res_show, ur.perm AS res_perm
      FROM researches AS r
      LEFT JOIN users_res_permissions AS ur
        ON ur.res_id = r.res_id
       AND ur.user_id = :user_id
      ORDER BY r.res_year DESC, r.res_title ASC");
    $st->execute([':user_id' => $userId]);
    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
      if (!ra_can_see_research($user, (int)$r['res_show'], $r['res_perm'] ?? null)) continue;
      $out[] = ['id' => (int)$r['res_id'], 'title' => (string)$r['res_title'], 'year' => $r['res_year'] !== null ? (string)$r['res_year'] : ''];
    }
    rn_ok($out);
  }

  // ── WP di una ricerca ────────────────────────────────────────────────────
  if ($action === 'wps') {
    session_write_close();
    $research = rn_research($pdo, $user, $userId, (int)($_GET['res_id'] ?? 0));
    if (!$research) rn_err(t('remote.nav.err_research'), 404);
    $out = array_map(fn(array $wp): array => ['id' => (int)$wp['wp_id'], 'title' => (string)$wp['wp_title']],
                     rn_wps($pdo, $user, $userId, $research));
    rn_ok($out);
  }

  // ── il computer apre ricerca e WP ────────────────────────────────────────
  if ($action === 'go') {
    if (!$isPost) rn_err(t('errors.method_not_allowed'), 405);
    $resId = (int)($_POST['res_id'] ?? 0);
    $wpId  = (int)($_POST['wp_id'] ?? 0);
    $research = rn_research($pdo, $user, $userId, $resId);
    if (!$research) rn_err(t('remote.nav.err_research'), 404);
    $ok = false;
    foreach (rn_wps($pdo, $user, $userId, $research) as $wp) {
      if ((int)$wp['wp_id'] === $wpId) { $ok = true; break; }
    }
    if (!$ok) rn_err(t('remote.nav.err_wp'), 404);

    require_once __DIR__ . '/log_tool.php';
    // ospiti: registro degli accessi alla ricerca (come workpackages.php; il WP lo registra dashboard.php)
    if (!empty($user['guest']) && (int)($_SESSION['research']['res_id'] ?? 0) !== (int)$research['res_id']) {
      require_once __DIR__ . '/guest_log.php';
      ra_guest_log('research', (int)$research['res_id']);
    }
    $_SESSION['res_id'] = $resId;
    $_SESSION['research'] = $research;
    $_SESSION['wp_id'] = $wpId;
    unset($_SESSION['workpackage']);   // dashboard.php la rilegge e la ricontrolla
    log_activity('research:select', 'research', $resId, 'remote');
    log_activity('workpackage:select', 'workpackage', $wpId, 'remote');
    rn_ok(['url' => 'dashboard.php']);
  }

  rn_err(t('remote.err.bad_request'));
} catch (Throwable $e) {
  error_log('remote_nav: ' . $e->getMessage());
  rn_err(t('errors.internal'), 500);
}
