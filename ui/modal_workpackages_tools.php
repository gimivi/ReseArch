<?php
// ui/modal_workpackages_tools.php
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');

require_once __DIR__ . '/../api/db.php';
require_once __DIR__ . '/../api/folders_tools.php';   // avvia anche la sessione
require_once __DIR__ . '/../api/i18n.php';

function wp_json_ok($data = null): void {
  echo json_encode(['success' => true, 'data' => $data], JSON_UNESCAPED_UNICODE);
  exit;
}
function wp_json_err(string $msg, int $code = 400): void {
  http_response_code($code);
  echo json_encode(['success' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
  exit;
}

function wp_read_json_body(): array {
  $raw = file_get_contents('php://input');
  if (!$raw) return [];
  $j = json_decode($raw, true);
  return is_array($j) ? $j : [];
}

function wp_require_session_user(): array {
  if (session_status() === PHP_SESSION_NONE) @session_start();
  if (!isset($_SESSION['user']) || !is_array($_SESSION['user'])) wp_json_err(t('errors.not_authenticated'), 401);
  return $_SESSION['user'];
}

function wp_res_base_path(string $BASE_FS, string $res_folder_name): string {
  folders_assert_safe_segment($res_folder_name);
  return rtrim($BASE_FS, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . $res_folder_name;
}

function wp_wp_path(string $BASE_FS, string $res_folder_name, string $wp_folder_name): string {
  folders_assert_safe_segment($res_folder_name);
  folders_assert_safe_segment($wp_folder_name);
  return rtrim($BASE_FS, DIRECTORY_SEPARATOR)
       . DIRECTORY_SEPARATOR . $res_folder_name
       . DIRECTORY_SEPARATOR . $wp_folder_name;
}

function wp_dir_is_empty(string $path): bool {
  if (!is_dir($path)) return true;
  $it = @scandir($path);
  if ($it === false) wp_json_err(t('modal.workpackages.error.dir_read.@'));
  foreach ($it as $e) {
    if ($e === '.' || $e === '..') continue;
    return false;
  }
  return true;
}
function wp_dir_create(string $path): void {
  if (is_dir($path)) wp_json_err(t('modal.workpackages.error.dir_exists_fs.@'));
  if (!@mkdir($path, 0775, true)) wp_json_err(t('modal.workpackages.error.dir_create.@'));
}
function wp_dir_rename(string $oldPath, string $newPath): void {
  if (!is_dir($oldPath)) wp_json_err(t('modal.workpackages.error.dir_rename_missing.@'));
  if (is_dir($newPath)) wp_json_err(t('modal.workpackages.error.dir_rename_exists.@'));
  if (!@rename($oldPath, $newPath)) wp_json_err(t('modal.workpackages.error.dir_rename.@'));
}
function wp_dir_remove(string $path): void {
  if (!is_dir($path)) return;
  if (!@rmdir($path)) wp_json_err(t('modal.workpackages.error.dir_remove.@'));
}

// ---------------- SPOSTA IN… (WP in un'altra ricerca) ----------------
// I controlli tornano come dati ({id, status, items}): i testi li scrive modal_workpackages.js.
// status: ok | block (impedisce lo spostamento) | warn (solo avviso).

/** Ricerca di destinazione con la sua cartella; null se non esiste. */
function wp_move_target(PDO $pdo, int $resId): ?array {
  $st = $pdo->prepare("
    SELECT r.res_id, r.res_title, r.res_year, r.res_folder_id, f.folder_name AS res_folder_name
    FROM researches r
    LEFT JOIN folders f ON f.folder_id = r.res_folder_id
    WHERE r.res_id = ?
    LIMIT 1
  ");
  $st->execute([$resId]);
  $r = $st->fetch(PDO::FETCH_ASSOC);
  return $r ?: null;
}

/** Nome leggibile dell'utente (SQL): u = alias della tabella users. */
const WP_MOVE_UNAME = "TRIM(CONCAT(COALESCE(u.first_name,''), ' ', COALESCE(u.last_name,'')))";

/** Utenti di $sql (colonne user_id, name) che non hanno nella ricerca di destinazione uno dei permessi $perms. */
function wp_move_users_missing(PDO $pdo, string $sql, array $params, int $targetResId, array $perms): array {
  $st = $pdo->prepare($sql);
  $st->execute($params);
  $rows = $st->fetchAll(PDO::FETCH_ASSOC);
  $q = $pdo->prepare("SELECT perm FROM users_res_permissions WHERE user_id = ? AND res_id = ? LIMIT 1");
  $out = [];
  foreach ($rows as $r) {
    $uid = (int)$r['user_id'];
    if (isset($out[$uid])) continue;
    $q->execute([$uid, $targetResId]);
    $perm = (string)($q->fetchColumn() ?: '');
    if ($perms ? in_array($perm, $perms, true) : $perm !== '') continue;
    $out[$uid] = ['user_id' => $uid, 'name' => $r['name'] !== '' ? $r['name'] : ('#' . $uid), 'perm' => $perm];
  }
  return array_values($out);
}

/**
 * Tutti i controlli prima di spostare il WP $wp (riga di workpackages + folder_name) dalla ricerca
 * $src (res_id, res_folder_name) alla ricerca $dst (da wp_move_target).
 * $isAdmin: l'amministratore sposta anche tra ricerche con PI diversi (il controllo dei PI diventa un avviso).
 * @return array{checks: array<int, array{id:string, status:string, items:array}>, can_move: bool}
 */
function wp_move_checks(PDO $pdo, string $BASE_FS, string $dataPath, array $wp, array $src, array $dst, bool $isAdmin): array {
  $wpId = (int)$wp['wp_id'];
  $srcResId = (int)$src['res_id'];
  $dstResId = (int)$dst['res_id'];
  $wpFolder = (string)$wp['folder_name'];
  $U = WP_MOVE_UNAME;
  $checks = [];
  $add = function (string $id, string $status, array $items = []) use (&$checks): void {
    $checks[] = ['id' => $id, 'status' => $status, 'items' => $items];
  };

  // 1. PI: ogni PI della ricerca di partenza è PI anche in quella di destinazione
  //    (per l'amministratore solo avviso: può spostare tra PI diversi, purché i WP leader restino)
  $miss = wp_move_users_missing($pdo,
    "SELECT u.id AS user_id, $U AS name FROM users_res_permissions p JOIN users u ON u.id = p.user_id
     WHERE p.res_id = ? AND p.perm = 'P' ORDER BY u.last_name, u.first_name",
    [$srcResId], $dstResId, ['P']);
  if ($isAdmin) { if ($miss) $add('pi_admin', 'warn', $miss); }
  else $add('pi', $miss ? 'block' : 'ok', $miss);

  // 2. WP leader: ogni W del WP è W (o P) nella ricerca di destinazione
  $miss = wp_move_users_missing($pdo,
    "SELECT u.id AS user_id, $U AS name FROM users_wp_permissions p JOIN users u ON u.id = p.user_id
     WHERE p.wp_id = ? AND p.perm = 'W' ORDER BY u.last_name, u.first_name",
    [$wpId], $dstResId, ['W', 'P']);
  $add('wpl', $miss ? 'block' : 'ok', $miss);

  // 3. Altri membri del WP: hanno un permesso qualsiasi nella ricerca di destinazione
  $miss = wp_move_users_missing($pdo,
    "SELECT u.id AS user_id, $U AS name FROM users_wp_permissions p JOIN users u ON u.id = p.user_id
     WHERE p.wp_id = ? AND p.perm <> 'W' ORDER BY u.last_name, u.first_name",
    [$wpId], $dstResId, []);
  $add('members', $miss ? 'block' : 'ok', $miss);

  // 4. Cartella con lo stesso nome nella ricerca di destinazione (DB e disco)
  $items = [];
  $st = $pdo->prepare("SELECT 1 FROM folders WHERE folder_parent_id = ? AND folder_name = ? LIMIT 1");
  $st->execute([(int)$dst['res_folder_id'], $wpFolder]);
  if ($st->fetchColumn()) $items[] = ['kind' => 'db', 'name' => $wpFolder];
  if (is_dir(wp_wp_path($BASE_FS, (string)$dst['res_folder_name'], $wpFolder))) $items[] = ['kind' => 'fs', 'name' => $wpFolder];
  $add('folder', $items ? 'block' : 'ok', $items);

  // Collegamenti oggetto↔modello e oggetto/dashboard↔flow che escono dal WP
  $other = "ow.wp_title AS wp, orr.res_id AS res_id, orr.res_title AS res";
  $linkSql = [
    // in entrata: un altro WP usa un modello o un flow di questo WP
    'in' => [
      "SELECT 'model' AS kind, m.mod_name AS item, 'object' AS other_kind, o.obj_name AS other, $other
       FROM object_models_connections c
       JOIN models m ON m.mod_id = c.mod_id
       JOIN objects o ON o.obj_id = c.obj_id
       JOIN workpackages ow ON ow.wp_id = o.wp_id JOIN researches orr ON orr.res_id = ow.res_id
       WHERE m.wp_id = ? AND o.wp_id <> ?",
      "SELECT 'flow' AS kind, f.flow_name AS item, 'object' AS other_kind, o.obj_name AS other, $other
       FROM object_flows_connections c
       JOIN flows f ON f.flow_id = c.flow_id
       JOIN objects o ON c.flow_type = 'object' AND o.obj_id = c.target_id
       JOIN workpackages ow ON ow.wp_id = o.wp_id JOIN researches orr ON orr.res_id = ow.res_id
       WHERE f.flow_wp = ? AND o.wp_id <> ?",
      "SELECT 'flow' AS kind, f.flow_name AS item, 'dashboard' AS other_kind, d.dshp_name AS other, $other
       FROM object_flows_connections c
       JOIN flows f ON f.flow_id = c.flow_id
       JOIN wp_dashboard_configs d ON c.flow_type = 'dashboard' AND d.dshp_id = c.target_id
       JOIN workpackages ow ON ow.wp_id = d.dshp_wp JOIN researches orr ON orr.res_id = ow.res_id
       WHERE f.flow_wp = ? AND d.dshp_wp <> ?",
    ],
    // in uscita: un oggetto o una dashboard di questo WP usa un modello o un flow di un altro WP
    'out' => [
      "SELECT 'object' AS kind, o.obj_name AS item, 'model' AS other_kind, m.mod_name AS other, $other
       FROM object_models_connections c
       JOIN objects o ON o.obj_id = c.obj_id
       JOIN models m ON m.mod_id = c.mod_id
       JOIN workpackages ow ON ow.wp_id = m.wp_id JOIN researches orr ON orr.res_id = ow.res_id
       WHERE o.wp_id = ? AND m.wp_id <> ?",
      "SELECT 'object' AS kind, o.obj_name AS item, 'flow' AS other_kind, f.flow_name AS other, $other
       FROM object_flows_connections c
       JOIN objects o ON c.flow_type = 'object' AND o.obj_id = c.target_id
       JOIN flows f ON f.flow_id = c.flow_id
       JOIN workpackages ow ON ow.wp_id = f.flow_wp JOIN researches orr ON orr.res_id = ow.res_id
       WHERE o.wp_id = ? AND f.flow_wp <> ?",
      "SELECT 'dashboard' AS kind, d.dshp_name AS item, 'flow' AS other_kind, f.flow_name AS other, $other
       FROM object_flows_connections c
       JOIN wp_dashboard_configs d ON c.flow_type = 'dashboard' AND d.dshp_id = c.target_id
       JOIN flows f ON f.flow_id = c.flow_id
       JOIN workpackages ow ON ow.wp_id = f.flow_wp JOIN researches orr ON orr.res_id = ow.res_id
       WHERE d.dshp_wp = ? AND f.flow_wp <> ?",
    ],
  ];
  $links = ['in' => [], 'out' => []];
  foreach ($linkSql as $dir => $list) {
    foreach ($list as $sql) {
      $st = $pdo->prepare($sql);
      $st->execute(array_fill(0, substr_count($sql, '?'), $wpId));
      foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $links[$dir][] = $r;
    }
  }

  // 5-6. Con altri WP della ricerca di partenza diventerebbero collegamenti tra ricerche (bloccano);
  //      con la ricerca di destinazione diventano interni, con altre ricerche restano come sono (avviso)
  foreach (['in', 'out'] as $dir) {
    $fromSrc = array_values(array_filter($links[$dir], fn($r) => (int)$r['res_id'] === $srcResId));
    $fromOther = array_values(array_filter($links[$dir], fn($r) => (int)$r['res_id'] !== $srcResId));
    $add("links_$dir", $fromSrc ? 'block' : 'ok', $fromSrc);
    if ($fromOther) $add("links_{$dir}_other", 'warn', $fromOther);
  }

  // 7. Percorsi assoluti alla cartella del WP scritti dentro modelli, flow, dashboard e disegni
  //    (dopo lo spostamento non funzionano più): in qualsiasi WP
  $like = '%/' . str_replace('_', '\\_', (string)$src['res_folder_name']) . '/' . str_replace('_', '\\_', $wpFolder) . '/%';
  $urlSql = [
    "SELECT 'model' AS kind, m.mod_name AS name, w.wp_title AS wp, r.res_title AS res
     FROM models m JOIN workpackages w ON w.wp_id = m.wp_id JOIN researches r ON r.res_id = w.res_id
     WHERE CAST(m.mod_spec AS CHAR) LIKE ?",
    "SELECT 'flow' AS kind, f.flow_name AS name, w.wp_title AS wp, r.res_title AS res
     FROM flows f JOIN workpackages w ON w.wp_id = f.flow_wp JOIN researches r ON r.res_id = w.res_id
     WHERE CAST(f.flow_fle AS CHAR) LIKE ? OR CAST(f.flow_fle_published AS CHAR) LIKE ?",
    "SELECT 'dashboard' AS kind, d.dshp_name AS name, w.wp_title AS wp, r.res_title AS res
     FROM wp_dashboard_configs d JOIN workpackages w ON w.wp_id = d.dshp_wp JOIN researches r ON r.res_id = w.res_id
     WHERE CAST(d.dshp_cfg AS CHAR) LIKE ?",
    "SELECT 'drawing' AS kind, g.dwg_name AS name, w.wp_title AS wp, r.res_title AS res
     FROM drawings_osd_pjs g JOIN models m ON m.mod_id = g.mod_id
     JOIN workpackages w ON w.wp_id = m.wp_id JOIN researches r ON r.res_id = w.res_id
     WHERE CAST(g.dwg_sce_json AS CHAR) LIKE ?",
  ];
  $items = [];
  foreach ($urlSql as $sql) {
    $st = $pdo->prepare($sql);
    $st->execute(array_fill(0, substr_count($sql, '?'), $like));
    foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) $items[] = $r;
  }
  $add('urls', $items ? 'block' : 'ok', ['path' => rtrim($dataPath, '/') . '/' . $src['res_folder_name'] . '/' . $wpFolder . '/', 'list' => $items]);

  // Avvisi ------------------------------------------------------------------

  // Autori e collaboratori di oggetti e modelli, autori di flow e configurazioni della dashboard
  // senza permessi nella ricerca di destinazione: restano autori, ma non arrivano più al WP
  $miss = wp_move_users_missing($pdo,
    "SELECT u.id AS user_id, $U AS name FROM authors_objects a JOIN objects o ON o.obj_id = a.obj_id JOIN users u ON u.id = a.auth_id WHERE o.wp_id = ?
     UNION SELECT u.id, $U FROM authors_models a JOIN models m ON m.mod_id = a.mod_id JOIN users u ON u.id = a.auth_id WHERE m.wp_id = ?
     UNION SELECT u.id, $U FROM flows f JOIN users u ON u.id = f.author_id WHERE f.flow_wp = ?
     UNION SELECT u.id, $U FROM wp_dashboard_configs d JOIN users u ON u.id = d.dshp_usr WHERE d.dshp_wp = ?
     ORDER BY name",
    array_fill(0, 4, $wpId), $dstResId, []);
  if ($miss) $add('authors', 'warn', $miss);

  // Cartella del WP assente sul disco: si sposta solo nel database
  if (!is_dir(wp_wp_path($BASE_FS, (string)$src['res_folder_name'], $wpFolder))) $add('source_dir', 'warn', [['name' => $wpFolder]]);

  // Assistente (MCP) collegato a una dashboard di questo WP negli ultimi 10 minuti
  $st = $pdo->prepare("
    SELECT $U AS name, l.last_seen FROM mcp_live_sessions l JOIN users u ON u.id = l.user_id
    WHERE l.wp_id = ? AND l.closed_at IS NULL AND l.last_seen > NOW() - INTERVAL 10 MINUTE
  ");
  $st->execute([$wpId]);
  $live = $st->fetchAll(PDO::FETCH_ASSOC);
  if ($live) $add('live', 'warn', $live);

  $canMove = true;
  foreach ($checks as $c) if ($c['status'] === 'block') $canMove = false;
  return ['checks' => $checks, 'can_move' => $canMove];
}

try {
  /** @var PDO $pdo */
  if (!isset($pdo) || !($pdo instanceof PDO)) wp_json_err(t('modal.workpackages.error.db_unavailable'), 500);

  $user = wp_require_session_user();
  $userId = (int)($user['id'] ?? $user['user_id'] ?? 0);
  $userType = (string)($user['user_type'] ?? '');

  if ($userId <= 0) wp_json_err(t('modal.workpackages.error.session_invalid'), 401);

  if (!isset($_SESSION['res_id'])) wp_json_err(t('modal.workpackages.error.no_research.@'), 400);
  $resId = (int)$_SESSION['res_id'];

  // Ricavo res_perm, res_folder_name e res_folder_id dalla sessione research se presente, altrimenti query
  $resPerm = '';
  $resFolderName = '';
  $resFolderId = 0;

  if (isset($_SESSION['research']) && is_array($_SESSION['research'])) {
    $resPerm = (string)($_SESSION['research']['res_perm'] ?? $_SESSION['research']['perm'] ?? '');
    $resFolderName = (string)($_SESSION['research']['res_folder_name'] ?? '');
    $resFolderId = (int)($_SESSION['research']['res_folder_id'] ?? 0);
  }

  if ($resFolderName === '' || $resFolderId <= 0) {
    $st = $pdo->prepare("
      SELECT r.res_folder_id, f.folder_name
      FROM researches r
      LEFT JOIN folders f ON f.folder_id = r.res_folder_id
      WHERE r.res_id = ?
      LIMIT 1
    ");
    $st->execute([$resId]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    $resFolderId = (int)($row['res_folder_id'] ?? 0);
    $resFolderName = (string)($row['folder_name'] ?? '');
  }

  if ($resPerm === '' && $userType !== 'X') {
    $st = $pdo->prepare("SELECT perm FROM users_res_permissions WHERE res_id=? AND user_id=? LIMIT 1");
    $st->execute([$resId, $userId]);
    $resPerm = (string)($st->fetchColumn() ?: '');
  }

  if ($resFolderName === '' || $resFolderId <= 0) wp_json_err(t('modal.workpackages.error.res_folder.@'), 500);

  $BASE_FS = folders_get_base_fs();
  $resBasePath = wp_res_base_path($BASE_FS, $resFolderName);

  $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
  $actionGet = $_GET['action'] ?? '';

  // ---------------- LIST ----------------
  if ($method === 'GET' && $actionGet === 'list') {
    // WP Leader del WP (uno solo; GROUP_CONCAT per i WP che ne avessero più d'uno da prima)
    $WPL_COLS = "(SELECT GROUP_CONCAT(TRIM(CONCAT(COALESCE(u.first_name,''),' ',COALESCE(u.last_name,''))) ORDER BY u.last_name SEPARATOR ', ')
                  FROM users_wp_permissions p JOIN users u ON u.id = p.user_id
                  WHERE p.wp_id = w.wp_id AND p.perm = 'W') AS wpl_name,
                 (SELECT MIN(p.user_id) FROM users_wp_permissions p WHERE p.wp_id = w.wp_id AND p.perm = 'W') AS wpl_id";
    $canSeeAll = ($userType === 'X' || $resPerm === 'P');

    if ($canSeeAll) {
      $sql = "
        SELECT
          w.*,
          uw.perm AS wp_perm,
          f.folder_name AS wp_folder_name,
          $WPL_COLS
        FROM workpackages w
        LEFT JOIN users_wp_permissions uw
          ON uw.wp_id = w.wp_id AND uw.user_id = :uid
        LEFT JOIN folders f
          ON f.folder_id = w.wp_folder_id
        WHERE w.res_id = :rid
        ORDER BY w.wp_ord ASC, w.wp_title ASC
      ";
      $st = $pdo->prepare($sql);
      $st->execute([':uid' => $userId, ':rid' => $resId]);
      wp_json_ok($st->fetchAll(PDO::FETCH_ASSOC));
    } else {
      $sql = "
        SELECT
          w.*,
          uw.perm AS wp_perm,
          f.folder_name AS wp_folder_name,
          $WPL_COLS
        FROM workpackages w
        JOIN users_wp_permissions uw
          ON uw.wp_id = w.wp_id
         AND uw.user_id = :uid
         AND uw.perm = 'W'
        LEFT JOIN folders f
          ON f.folder_id = w.wp_folder_id
        WHERE w.res_id = :rid
        ORDER BY w.wp_ord ASC, w.wp_title ASC
      ";
      $st = $pdo->prepare($sql);
      $st->execute([':uid' => $userId, ':rid' => $resId]);
      wp_json_ok($st->fetchAll(PDO::FETCH_ASSOC));
    }
  }

  // Sposta in…: solo l'amministratore o il PI della ricerca corrente, verso una ricerca di cui è PI
  $canMoveFrom = ($userType === 'X' || $resPerm === 'P');
  $canMoveTo = function (int $targetResId) use ($pdo, $userId, $userType): bool {
    if ($userType === 'X') return true;
    $st = $pdo->prepare("SELECT 1 FROM users_res_permissions WHERE user_id = ? AND res_id = ? AND perm = 'P' LIMIT 1");
    $st->execute([$userId, $targetResId]);
    return (bool)$st->fetchColumn();
  };

  // ---------------- WPL CANDIDATES ----------------
  // Amministratore o PI. Possono diventare WP Leader i W della ricerca e gli I (promossi a W sulla
  // ricerca al momento del cambio); gli utenti U (solo collaboratori) no.
  if ($method === 'GET' && $actionGet === 'wpl_candidates') {
    if (!$canMoveFrom) wp_json_err(t('modal.workpackages.wpl.err.denied.@'), 403);
    $st = $pdo->prepare("
      SELECT u.id AS user_id, TRIM(CONCAT(COALESCE(u.first_name,''), ' ', COALESCE(u.last_name,''))) AS name, p.perm AS res_perm
      FROM users_res_permissions p JOIN users u ON u.id = p.user_id
      WHERE p.res_id = ? AND p.perm IN ('W','I') AND u.user_type IN ('I','P') AND u.is_verified = 1
      ORDER BY u.last_name, u.first_name
    ");
    $st->execute([$resId]);
    wp_json_ok($st->fetchAll(PDO::FETCH_ASSOC));
  }

  // ---------------- MOVE TARGETS ----------------
  if ($method === 'GET' && $actionGet === 'move_targets') {
    if (!$canMoveFrom) wp_json_err(t('modal.workpackages.move.err.denied.@'), 403);
    if ($userType === 'X') {
      $st = $pdo->prepare("SELECT res_id, res_title, res_year FROM researches WHERE res_id <> ? ORDER BY res_year DESC, res_title");
      $st->execute([$resId]);
    } else {
      $st = $pdo->prepare("
        SELECT r.res_id, r.res_title, r.res_year
        FROM researches r JOIN users_res_permissions p ON p.res_id = r.res_id AND p.user_id = ? AND p.perm = 'P'
        WHERE r.res_id <> ?
        ORDER BY r.res_year DESC, r.res_title
      ");
      $st->execute([$userId, $resId]);
    }
    wp_json_ok($st->fetchAll(PDO::FETCH_ASSOC));
  }

  // ---------------- POST ROUTER ----------------
  $body = ($method === 'POST') ? wp_read_json_body() : [];
  $action = (string)($body['action'] ?? '');
  if ($method !== 'POST' || $action === '') wp_json_err(t('errors.invalid_request'), 400);

  $canEditAll = ($userType === 'X' || $resPerm === 'P');

  //Questo Flag lo hai aggiunto tu perchè il WP Leader poteva editare e cancellare WP ma non crearli. Vedi inserimento del Flag in Create
  // Solo che tutte le policy di accesso andrebbero riviste nel loro insieme.
  $isWpLeader = ($resPerm === 'W');

  $requireWpLeader = function(int $wpId) use ($pdo, $userId, $canEditAll): void {
    if ($canEditAll) return;
    $st = $pdo->prepare("SELECT 1 FROM users_wp_permissions WHERE user_id=? AND wp_id=? AND perm='W' LIMIT 1");
    $st->execute([$userId, $wpId]);
    if (!$st->fetchColumn()) wp_json_err(t('modal.workpackages.error.need_wpl.@'), 403);
  };

  // ---------------- CREATE ----------------
  if ($action === 'create') {
    //if (!$canEditAll ) wp_json_err('Permesso negato: solo Admin o PI possono creare WP.', 403);
    if (!$canEditAll && !$isWpLeader) wp_json_err(t('modal.workpackages.error.create_denied.@'), 403);

    $wp_title    = (string)($body['wp_title'] ?? '');
    $wp_subtitle = (string)($body['wp_subtitle'] ?? '');
    $wp_abstract = (string)($body['wp_abstract'] ?? '');
    $wp_caption  = (string)($body['wp_caption'] ?? '');
    $wp_ord      = (int)($body['wp_ord'] ?? 0);
    $wp_show     = max(0, min(5, (int)($body['wp_show'] ?? 1)));  // scala 0-5 (5 = ospiti)
    $wp_share    = (int)($body['wp_share'] ?? 0);

    $wp_folder_name_raw = (string)($body['wp_folder_name'] ?? '');
    $wp_folder_name = folders_normalize_name($wp_folder_name_raw, 30);

    // Unicità tra i figli della folder della research
    $st = $pdo->prepare("SELECT 1 FROM folders WHERE folder_parent_id=? AND folder_name=? LIMIT 1");
    $st->execute([$resFolderId, $wp_folder_name]);
    if ($st->fetchColumn()) wp_json_err(t('modal.workpackages.error.folder_exists_db.@'));

    $wpPath = wp_wp_path($BASE_FS, $resFolderName, $wp_folder_name);
    if (is_dir($wpPath)) wp_json_err(t('modal.workpackages.error.dir_exists_server.@'));

    $pdo->beginTransaction();
    try {
      // folder_parent_id = res_folder_id
      $st = $pdo->prepare("
        INSERT INTO folders (folder_name, folder_description, creator_id, folder_parent_id)
        VALUES (?, ?, ?, ?)
      ");
      $st->execute([$wp_folder_name, '', $userId, $resFolderId]);
      $folder_id = (int)$pdo->lastInsertId();

      if (!is_dir($resBasePath)) {
        if (!@mkdir($resBasePath, 0775, true)) wp_json_err(t('modal.workpackages.error.res_dir_create.@'));
      }
      wp_dir_create($wpPath);

      $st = $pdo->prepare("
        INSERT INTO workpackages
          (res_id, wp_folder_id, wp_title, wp_subtitle, wp_abstract, wp_caption, wp_ord, wp_show, wp_share)
        VALUES
          (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ");
      $st->execute([$resId, $folder_id, $wp_title, $wp_subtitle, $wp_abstract, $wp_caption, $wp_ord, $wp_show, $wp_share]);
      $wp_id = (int)$pdo->lastInsertId();

      $st = $pdo->prepare("INSERT INTO users_wp_permissions (user_id, wp_id, perm) VALUES (?, ?, 'W')");
      $st->execute([$userId, $wp_id]);

      $pdo->commit();

      $st = $pdo->prepare("
        SELECT w.*, 'W' AS wp_perm, f.folder_name AS wp_folder_name
        FROM workpackages w
        LEFT JOIN folders f ON f.folder_id = w.wp_folder_id
        WHERE w.wp_id = ?
        LIMIT 1
      ");
      $st->execute([$wp_id]);
      $row = $st->fetch(PDO::FETCH_ASSOC);
      wp_json_ok($row ?: ['wp_id' => $wp_id]);
    } catch (Throwable $e) {
      if ($pdo->inTransaction()) $pdo->rollBack();
      wp_json_err(t('modal.workpackages.error.create_failed.@', ['msg' => $e->getMessage()]), 500);
    }
  }

  // ---------------- UPDATE ----------------
  if ($action === 'update') {
    $wp_id = (int)($body['wp_id'] ?? 0);
    if ($wp_id <= 0) wp_json_err(t('modal.workpackages.error.missing_wp_id'));

    $requireWpLeader($wp_id);

    $st = $pdo->prepare("
      SELECT w.wp_id, w.res_id, w.wp_folder_id, f.folder_name
      FROM workpackages w
      LEFT JOIN folders f ON f.folder_id = w.wp_folder_id
      WHERE w.wp_id = ?
      LIMIT 1
    ");
    $st->execute([$wp_id]);
    $cur = $st->fetch(PDO::FETCH_ASSOC);
    if (!$cur) wp_json_err(t('modal.workpackages.error.wp_not_found.@'));
    if ((int)$cur['res_id'] !== $resId) wp_json_err(t('modal.workpackages.error.wp_other_research.@'), 403);

    $old_folder_name = (string)($cur['folder_name'] ?? '');
    $folder_id = (int)($cur['wp_folder_id'] ?? 0);

    $wp_title    = (string)($body['wp_title'] ?? '');
    $wp_subtitle = (string)($body['wp_subtitle'] ?? '');
    $wp_abstract = (string)($body['wp_abstract'] ?? '');
    $wp_caption  = (string)($body['wp_caption'] ?? '');
    $wp_ord      = (int)($body['wp_ord'] ?? 0);
    $wp_show     = max(0, min(5, (int)($body['wp_show'] ?? 1)));  // scala 0-5 (5 = ospiti)
    $wp_share    = (int)($body['wp_share'] ?? 0);

    $new_folder_raw = (string)($body['wp_folder_name'] ?? $old_folder_name);
    $new_folder_name = folders_normalize_name($new_folder_raw, 30);

    if ($new_folder_name !== $old_folder_name) {
      $st = $pdo->prepare("
        SELECT 1 FROM folders
        WHERE folder_parent_id=? AND folder_name=? AND folder_id<>?
        LIMIT 1
      ");
      $st->execute([$resFolderId, $new_folder_name, $folder_id]);
      if ($st->fetchColumn()) wp_json_err(t('modal.workpackages.error.folder_exists_db.@'));

      $newPath = wp_wp_path($BASE_FS, $resFolderName, $new_folder_name);
      if (is_dir($newPath)) wp_json_err(t('modal.workpackages.error.dir_exists_server.@'));
    }

    $pdo->beginTransaction();
    try {
      $st = $pdo->prepare("
        UPDATE workpackages
        SET wp_title=?, wp_subtitle=?, wp_abstract=?, wp_caption=?, wp_ord=?, wp_show=?, wp_share=?
        WHERE wp_id=?
      ");
      $st->execute([$wp_title, $wp_subtitle, $wp_abstract, $wp_caption, $wp_ord, $wp_show, $wp_share, $wp_id]);

      if ($new_folder_name !== $old_folder_name) {
        $oldPath = wp_wp_path($BASE_FS, $resFolderName, $old_folder_name);
        $newPath = wp_wp_path($BASE_FS, $resFolderName, $new_folder_name);
        wp_dir_rename($oldPath, $newPath);

        $st = $pdo->prepare("UPDATE folders SET folder_name=? WHERE folder_id=?");
        $st->execute([$new_folder_name, $folder_id]);
      }

      $pdo->commit();
      wp_json_ok(['wp_id' => $wp_id]);
    } catch (Throwable $e) {
      if ($pdo->inTransaction()) $pdo->rollBack();
      wp_json_err(t('modal.workpackages.error.update_failed.@', ['msg' => $e->getMessage()]), 500);
    }
  }

  // ---------------- DELETE ----------------
  if ($action === 'delete') {
    $wp_id = (int)($body['wp_id'] ?? 0);
    if ($wp_id <= 0) wp_json_err(t('modal.workpackages.error.missing_wp_id'));

    $requireWpLeader($wp_id);

    $st = $pdo->prepare("
      SELECT w.wp_id, w.res_id, w.wp_folder_id, f.folder_name
      FROM workpackages w
      LEFT JOIN folders f ON f.folder_id = w.wp_folder_id
      WHERE w.wp_id = ?
      LIMIT 1
    ");
    $st->execute([$wp_id]);
    $cur = $st->fetch(PDO::FETCH_ASSOC);
    if (!$cur) wp_json_err(t('modal.workpackages.error.wp_not_found.@'));
    if ((int)$cur['res_id'] !== $resId) wp_json_err(t('modal.workpackages.error.wp_other_research.@'), 403);

    $folder_id = (int)($cur['wp_folder_id'] ?? 0);
    $folder_name = (string)($cur['folder_name'] ?? '');
    if ($folder_id <= 0 || $folder_name === '') wp_json_err(t('modal.workpackages.error.wp_folder_invalid.@'));

    // NEW: blocco se esistono subfolder figlie nel DB
    $st = $pdo->prepare("SELECT 1 FROM folders WHERE folder_parent_id=? LIMIT 1");
    $st->execute([$folder_id]);
    if ($st->fetchColumn()) {
      wp_json_err(t('modal.workpackages.error.delete_has_subfolders.@'));
    }

    $st = $pdo->prepare("SELECT COUNT(*) FROM objects WHERE wp_id=?");
    $st->execute([$wp_id]);
    $objCount = (int)$st->fetchColumn();

    $st = $pdo->prepare("SELECT COUNT(*) FROM models WHERE wp_id=?");
    $st->execute([$wp_id]);
    $modCount = (int)$st->fetchColumn();

    if ($objCount > 0 && $modCount > 0) {
      wp_json_err(t('modal.workpackages.error.delete_linked_both.@', ['objects' => $objCount, 'models' => $modCount]));
    } elseif ($objCount > 0) {
      wp_json_err(t('modal.workpackages.error.delete_linked_objects.@', ['objects' => $objCount]));
    } elseif ($modCount > 0) {
      wp_json_err(t('modal.workpackages.error.delete_linked_models.@', ['models' => $modCount]));
    }

    // I flow sono contenuti come oggetti e modelli: vanno eliminati (o spostati) prima
    $st = $pdo->prepare("SELECT COUNT(*) FROM flows WHERE flow_wp=?");
    $st->execute([$wp_id]);
    $flowCount = (int)$st->fetchColumn();
    if ($flowCount > 0) {
      wp_json_err(t('modal.workpackages.error.delete_linked_flows.@', ['flows' => $flowCount]));
    }

    $wpPath = wp_wp_path($BASE_FS, $resFolderName, $folder_name);
    if (!wp_dir_is_empty($wpPath)) {
      wp_json_err(t('modal.workpackages.error.delete_dir_not_empty.@'));
    }

    wp_dir_remove($wpPath);

    $pdo->beginTransaction();
    try {
      $st = $pdo->prepare("DELETE FROM users_wp_permissions WHERE wp_id=?");
      $st->execute([$wp_id]);

      // Configurazioni della dashboard, loro collegamenti ai flow ed eventi del WP
      // (nessuna FOREIGN KEY: altrimenti restano orfani, vedi api/db_maintenance_tool.php)
      $pdo->prepare("DELETE c FROM object_flows_connections c JOIN wp_dashboard_configs d ON d.dshp_id = c.target_id
                     WHERE c.flow_type = 'dashboard' AND d.dshp_wp = ?")->execute([$wp_id]);
      $pdo->prepare("DELETE FROM wp_dashboard_configs WHERE dshp_wp=?")->execute([$wp_id]);
      $pdo->prepare("DELETE FROM events WHERE wp_id=?")->execute([$wp_id]);

      $st = $pdo->prepare("DELETE FROM workpackages WHERE wp_id=?");
      $st->execute([$wp_id]);

      $st = $pdo->prepare("DELETE FROM folders WHERE folder_id=?");
      $st->execute([$folder_id]);

      $pdo->commit();
      wp_json_ok(['wp_id' => $wp_id]);
    } catch (Throwable $e) {
      if ($pdo->inTransaction()) $pdo->rollBack();
      wp_json_err(t('modal.workpackages.error.delete_failed.@', ['msg' => $e->getMessage()]), 500);
    }
  }

  // ---------------- SET WPL ----------------
  // Un solo WP Leader per WP: il nuovo diventa W sul WP (e W sulla ricerca, se era I);
  // il precedente diventa I sul WP e resta W sulla ricerca (può guidare altri WP o crearne).
  if ($action === 'set_wpl') {
    if (!$canMoveFrom) wp_json_err(t('modal.workpackages.wpl.err.denied.@'), 403);

    $wp_id = (int)($body['wp_id'] ?? 0);
    $newWpl = (int)($body['user_id'] ?? 0);
    if ($wp_id <= 0) wp_json_err(t('modal.workpackages.error.missing_wp_id'));
    if ($newWpl <= 0) wp_json_err(t('modal.workpackages.wpl.err.user_missing'));

    $st = $pdo->prepare("SELECT wp_id, res_id, wp_title FROM workpackages WHERE wp_id = ? LIMIT 1");
    $st->execute([$wp_id]);
    $wp = $st->fetch(PDO::FETCH_ASSOC);
    if (!$wp) wp_json_err(t('modal.workpackages.error.wp_not_found.@'));
    if ((int)$wp['res_id'] !== $resId) wp_json_err(t('modal.workpackages.error.wp_other_research.@'), 403);

    $st = $pdo->prepare("
      SELECT p.perm, TRIM(CONCAT(COALESCE(u.first_name,''), ' ', COALESCE(u.last_name,''))) AS name
      FROM users_res_permissions p JOIN users u ON u.id = p.user_id
      WHERE p.res_id = ? AND p.user_id = ? AND p.perm IN ('W','I') AND u.user_type IN ('I','P') AND u.is_verified = 1
      LIMIT 1
    ");
    $st->execute([$resId, $newWpl]);
    $cand = $st->fetch(PDO::FETCH_ASSOC);
    if (!$cand) wp_json_err(t('modal.workpackages.wpl.err.not_candidate.@'));

    $st = $pdo->prepare("SELECT user_id FROM users_wp_permissions WHERE wp_id = ? AND perm = 'W' AND user_id <> ?");
    $st->execute([$wp_id, $newWpl]);
    $oldWpls = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));

    $pdo->beginTransaction();
    try {
      $pdo->prepare("UPDATE users_wp_permissions SET perm = 'I' WHERE wp_id = ? AND perm = 'W' AND user_id <> ?")
          ->execute([$wp_id, $newWpl]);
      $pdo->prepare("
        INSERT INTO users_wp_permissions (user_id, wp_id, perm) VALUES (?, ?, 'W')
        ON DUPLICATE KEY UPDATE perm = 'W'
      ")->execute([$newWpl, $wp_id]);
      if ($cand['perm'] === 'I') {
        $pdo->prepare("UPDATE users_res_permissions SET perm = 'W' WHERE res_id = ? AND user_id = ? AND perm = 'I'")
            ->execute([$resId, $newWpl]);
      }
      $pdo->commit();
    } catch (Throwable $e) {
      if ($pdo->inTransaction()) $pdo->rollBack();
      wp_json_err(t('modal.workpackages.wpl.err.failed.@', ['msg' => $e->getMessage()]), 500);
    }

    require_once __DIR__ . '/../api/log_tool.php';
    log_activity('workpackage:set_wpl', 'workpackage', $wp_id, (string)$wp['wp_title'],
      ['new_wpl' => $newWpl, 'old_wpl_to_I' => $oldWpls, 'promoted_on_research' => $cand['perm'] === 'I']);

    wp_json_ok(['wp_id' => $wp_id, 'wpl_id' => $newWpl, 'wpl_name' => (string)$cand['name'],
                'promoted' => $cand['perm'] === 'I']);
  }

  // ---------------- MOVE CHECK / MOVE ----------------
  if ($action === 'move_check' || $action === 'move') {
    if (!$canMoveFrom) wp_json_err(t('modal.workpackages.move.err.denied.@'), 403);

    $wp_id = (int)($body['wp_id'] ?? 0);
    $targetResId = (int)($body['target_res_id'] ?? 0);
    if ($wp_id <= 0) wp_json_err(t('modal.workpackages.error.missing_wp_id'));
    if ($targetResId <= 0 || $targetResId === $resId) wp_json_err(t('modal.workpackages.move.err.target.@'));
    if (!$canMoveTo($targetResId)) wp_json_err(t('modal.workpackages.move.err.denied_target.@'), 403);

    $st = $pdo->prepare("
      SELECT w.wp_id, w.res_id, w.wp_title, w.wp_folder_id, f.folder_name
      FROM workpackages w
      LEFT JOIN folders f ON f.folder_id = w.wp_folder_id
      WHERE w.wp_id = ?
      LIMIT 1
    ");
    $st->execute([$wp_id]);
    $wp = $st->fetch(PDO::FETCH_ASSOC);
    if (!$wp) wp_json_err(t('modal.workpackages.error.wp_not_found.@'));
    if ((int)$wp['res_id'] !== $resId) wp_json_err(t('modal.workpackages.error.wp_other_research.@'), 403);
    if ((int)$wp['wp_folder_id'] <= 0 || (string)$wp['folder_name'] === '') wp_json_err(t('modal.workpackages.error.wp_folder_invalid.@'));

    $dst = wp_move_target($pdo, $targetResId);
    if (!$dst) wp_json_err(t('modal.workpackages.move.err.target.@'));
    if ((int)$dst['res_folder_id'] <= 0 || (string)$dst['res_folder_name'] === '') wp_json_err(t('modal.workpackages.move.err.target_folder.@'), 500);

    $src = ['res_id' => $resId, 'res_folder_name' => $resFolderName];
    $dataPath = (string)($_SESSION['paths']['data_path'] ?? '');
    $result = wp_move_checks($pdo, $BASE_FS, $dataPath, $wp, $src, $dst, $userType === 'X');

    if ($action === 'move_check') wp_json_ok($result);

    // Spostamento: i controlli si rifanno qui, la finestra può essere vecchia
    if (!$result['can_move']) wp_json_err(t('modal.workpackages.move.err.blocked.@'), 409);

    $wpFolder = (string)$wp['folder_name'];
    $oldPath = wp_wp_path($BASE_FS, $resFolderName, $wpFolder);
    $dstResPath = wp_res_base_path($BASE_FS, (string)$dst['res_folder_name']);
    $newPath = wp_wp_path($BASE_FS, (string)$dst['res_folder_name'], $wpFolder);
    $moveDir = is_dir($oldPath);
    $dirMoved = false;

    $pdo->beginTransaction();
    try {
      // In coda ai WP della ricerca di destinazione (wp_ord è un tinyint)
      $st = $pdo->prepare("SELECT COALESCE(MAX(wp_ord), 0) + 1 FROM workpackages WHERE res_id = ?");
      $st->execute([$targetResId]);
      $newOrd = min(127, (int)$st->fetchColumn());

      $pdo->prepare("UPDATE workpackages SET res_id = ?, wp_ord = ? WHERE wp_id = ?")->execute([$targetResId, $newOrd, $wp_id]);
      $pdo->prepare("UPDATE folders SET folder_parent_id = ? WHERE folder_id = ?")->execute([(int)$dst['res_folder_id'], (int)$wp['wp_folder_id']]);
      $pdo->prepare("UPDATE events SET res_id = ? WHERE wp_id = ?")->execute([$targetResId, $wp_id]);

      if ($moveDir) {
        if (!is_dir($dstResPath) && !@mkdir($dstResPath, 0775, true)) throw new RuntimeException(t('modal.workpackages.error.res_dir_create.@'));
        if (is_dir($newPath)) throw new RuntimeException(t('modal.workpackages.error.dir_rename_exists.@'));
        if (!@rename($oldPath, $newPath)) throw new RuntimeException(t('modal.workpackages.move.err.dir_move.@'));
        $dirMoved = true;
      }

      $pdo->commit();
    } catch (Throwable $e) {
      if ($pdo->inTransaction()) $pdo->rollBack();
      if ($dirMoved) @rename($newPath, $oldPath);
      wp_json_err(t('modal.workpackages.move.err.failed.@', ['msg' => $e->getMessage()]), 500);
    }

    // Il WP non è più della ricerca corrente: via dalla sessione, se era quello aperto
    if ((int)($_SESSION['workpackage']['wp_id'] ?? 0) === $wp_id) unset($_SESSION['workpackage']);

    require_once __DIR__ . '/../api/log_tool.php';
    log_activity('workpackage:move', 'workpackage', $wp_id, (string)$wp['wp_title'],
      ['from_res_id' => $resId, 'to_res_id' => $targetResId, 'folder_moved' => $moveDir]);

    wp_json_ok(['wp_id' => $wp_id, 'res_id' => $targetResId, 'res_title' => (string)$dst['res_title'], 'folder_moved' => $moveDir]);
  }

  wp_json_err(t('errors.invalid_request'), 400);

} catch (Throwable $e) {
  wp_json_err(t('modal.workpackages.error.server', ['msg' => $e->getMessage()]), 500);
}
