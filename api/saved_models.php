<?php
// api/saved_models.php (2026-12-21)
// Dati salvati dagli utenti da una pagina o da un flow (nodi ReseArch/Model/Save e Model/Load), es. i modelli
// parametrici della pagina "Modella" (_doc/arch-scene-json.md §4.4).
//
// Ogni salvataggio è una riga di `models` senza file, collegata all'oggetto del pannello:
//   mod_spec = {"type": "saved", "saved": {"kind": "<tipo>", "data": "<JSON come testo>"}}
// "data" è testo perché il tipo JSON di MySQL riordina le chiavi, e l'ordine può contare.
// Autori, visibilità (mod_show) e condivisione (mod_share) sono quelli di ogni modello: si cambiano, come il
// resto, dalla finestra Modelli. Un modello nuovo nasce con show 0 (Autore) e share 0.
//
//   GET  ?action=list&obj_id=N&kind=K           → [{mod_id, name, description, authors, can_edit}]
//   GET  ?action=load&obj_id=N&kind=K&mod_id=M  → {mod_id, name, description, can_edit, data}
//   POST {action:"save", obj_id, kind, name, data, description?, mod_id?}  → {mod_id, name, created}
//        mod_id modificabile dall'utente: si aggiorna; di altri: si salva una copia propria (created: true)
//
// Permessi: leggere = vedere l'oggetto E il modello; creare = ra_scope_can_create + l'oggetto accetta
// collegamenti (obj_share); aggiornare = ra_scope_can_edit. Regole in visibility.php e edit_rights.php.

declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

if (session_status() === PHP_SESSION_NONE) session_start();

require_once __DIR__ . '/i18n.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/log_tool.php';
require_once __DIR__ . '/visibility.php';
require_once __DIR__ . '/edit_rights.php';
require_once __DIR__ . '/order_tools.php';

const SM_MAX_DATA = 1048576;   // 1 MB di dati per modello

function sm_ok(mixed $data = null): never {
    echo json_encode(['success' => true, 'data' => $data], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
function sm_err(string $msg, int $code = 400): never {
    http_response_code($code);
    echo json_encode(['success' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

/** {kind, data} di un mod_spec scritto da qui, o null. */
function sm_saved(mixed $spec): ?array {
    if (is_string($spec)) $spec = json_decode($spec, true);
    $s = is_array($spec) ? ($spec['saved'] ?? null) : null;
    return is_array($s) && is_string($s['kind'] ?? null) && is_string($s['data'] ?? null) ? $s : null;
}

$user = $_SESSION['user'] ?? null;
if (!ra_session_user_ok($user)) sm_err(t('errors.not_authenticated'), 401);

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$in     = $_GET;
if ($method === 'POST') {
    $raw = (string)file_get_contents('php://input');
    if (strlen($raw) > 2 * SM_MAX_DATA + 65536) sm_err(t('saved_models.err.too_big'), 413);
    $in = json_decode($raw, true);
    if (!is_array($in)) sm_err(t('errors.invalid_request'));
}
$action = is_string($in['action'] ?? null) ? $in['action'] : '';

$research    = $_SESSION['research'] ?? null;
$workpackage = $_SESSION['workpackage'] ?? null;
$resId = (int)($research['res_id'] ?? 0);
$wpId  = (int)($workpackage['wp_id'] ?? 0);
if ($resId <= 0 || $wpId <= 0) sm_err(t('saved_models.err.no_context.@'), 409);
$resPerm = $research['res_perm'] ?? $research['perm'] ?? null;
$wpPerm  = $workpackage['wp_perm'] ?? $workpackage['perm'] ?? null;
if ($wpPerm === 'V') $wpPerm = null;
$userId = (int)($user['id'] ?? 0);

$kind = is_string($in['kind'] ?? null) ? $in['kind'] : '';
if (!preg_match('/^[A-Za-z0-9_-]{1,40}$/', $kind)) sm_err(t('saved_models.err.kind'));

try {
    // l'oggetto del pannello: nel WP aperto e visibile all'utente
    $objId = (int)($in['obj_id'] ?? 0);
    $st = $pdo->prepare("SELECT obj_share FROM objects WHERE obj_id = ? AND wp_id = ? LIMIT 1");
    $st->execute([$objId, $wpId]);
    $objShare = $st->fetchColumn();
    if ($objShare === false || !ra_can_see_object($pdo, $user, $objId, $resPerm, $wpPerm)) {
        sm_err(t('saved_models.err.object.@'), 404);
    }

    $scope = ra_edit_scope($pdo, $user);

    /** Modelli di questo tipo collegati all'oggetto e visibili all'utente (tutti, o solo $modId). */
    $visible = function (int $modId = 0) use ($pdo, $objId, $kind, $user, $resPerm, $wpPerm, $scope): array {
        $st = $pdo->prepare("
            SELECT m.mod_id, m.wp_id, w.res_id, m.mod_name, m.mod_description, m.mod_spec, m.mod_show
            FROM object_models_connections c
            INNER JOIN models m ON m.mod_id = c.mod_id
            INNER JOIN workpackages w ON w.wp_id = m.wp_id
            WHERE c.obj_id = ?" . ($modId > 0 ? " AND m.mod_id = ?" : "") . "
            ORDER BY m.mod_name, m.mod_id");
        $st->execute($modId > 0 ? [$objId, $modId] : [$objId]);
        $out = [];
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r) {
            $saved = sm_saved($r['mod_spec']);
            $id = (int)$r['mod_id'];
            if ($saved === null || $saved['kind'] !== $kind) continue;
            if (!ra_can_see_item($user, (int)$r['mod_show'], $resPerm, $wpPerm, isset($scope['model'][$id]))) continue;
            $out[$id] = [
                'mod_id'      => $id,
                'name'        => (string)$r['mod_name'],
                'description' => (string)$r['mod_description'],
                'can_edit'    => !ra_is_guest($user) && ra_scope_can_edit($scope, 'model', $id, (int)$r['wp_id'], (int)$r['res_id']),
                'data'        => $saved['data'],
            ];
        }
        return $out;
    };

    if ($method === 'GET' && $action === 'list') {
        $rows    = $visible();
        $authors = $rows ? ra_authors_of($pdo, 'model', array_keys($rows)) : [];
        $out = [];
        foreach ($rows as $id => $r) {
            unset($r['data']);
            $r['authors'] = array_column($authors[$id] ?? [], 'name');
            $out[] = $r;
        }
        sm_ok($out);
    }

    if ($method === 'GET' && $action === 'load') {
        $modId = (int)($in['mod_id'] ?? 0);
        $r = $modId > 0 ? ($visible($modId)[$modId] ?? null) : null;
        if (!$r) sm_err(t('saved_models.err.not_found.@'), 404);
        sm_ok($r);
    }

    if ($method === 'POST' && $action === 'save') {
        if (ra_is_guest($user) || $userId <= 0) sm_err(t('errors.not_authorized'), 403);
        $name = is_string($in['name'] ?? null) ? trim($in['name']) : '';
        if ($name === '' || mb_strlen($name) > 190) sm_err(t('saved_models.err.name'));
        $data = $in['data'] ?? null;
        if (!is_string($data) || strlen($data) > SM_MAX_DATA) sm_err(t('saved_models.err.too_big'), 413);
        json_decode($data);
        if (json_last_error() !== JSON_ERROR_NONE) sm_err(t('saved_models.err.data'));
        $descr = is_string($in['description'] ?? null) ? mb_substr(trim($in['description']), 0, 255) : null;
        $spec  = json_encode(['type' => 'saved', 'saved' => ['kind' => $kind, 'data' => $data]],
                             JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);

        $modId = (int)($in['mod_id'] ?? 0);
        $old   = $modId > 0 ? ($visible($modId)[$modId] ?? null) : null;
        if ($modId > 0 && !$old) sm_err(t('saved_models.err.not_found.@'), 404);

        if ($old && $old['can_edit']) {
            $pdo->prepare("UPDATE models SET mod_name = ?, mod_description = ?, mod_spec = ? WHERE mod_id = ?")
                ->execute([$name, $descr ?? $old['description'], $spec, $modId]);
            log_activity('model:edit', 'model', $modId, $name, ['obj_id' => $objId, 'kind' => $kind]);
            sm_ok(['mod_id' => $modId, 'name' => $name, 'created' => false]);
        }

        $canEditObj = ra_scope_can_edit($scope, 'object', $objId, $wpId, $resId);
        if (!ra_scope_can_create($scope, $wpId, $resId)
            || !ra_obj_accepts_link($canEditObj, (int)$objShare, $resPerm, $wpPerm)) {
            sm_err(t('saved_models.err.cannot_create.@'), 403);
        }
        $pdo->beginTransaction();
        $pdo->prepare("INSERT INTO models (wp_id, mod_folder_id, mod_name, mod_description, mod_filename, mod_spec, mod_show, mod_share)
                       VALUES (?, 0, ?, ?, '', ?, 0, 0)")
            ->execute([$wpId, $name, $descr ?? '', $spec]);
        $newId = (int)$pdo->lastInsertId();
        ra_add_author($pdo, 'model', $newId, $userId);
        // in fondo ai modelli dell'oggetto (api/order_tools.php)
        $pdo->prepare("INSERT INTO object_models_connections (obj_id, mod_id, sort_order) VALUES (?, ?, ?)")
            ->execute([$objId, $newId, ra_link_next_sort($pdo, $objId)]);
        $pdo->commit();
        log_activity('model:create', 'model', $newId, $name, ['obj_id' => $objId, 'kind' => $kind]);
        sm_ok(['mod_id' => $newId, 'name' => $name, 'created' => true]);
    }

    sm_err(t('errors.invalid_request'));

} catch (Throwable $e) {
    if (isset($pdo) && $pdo instanceof PDO && $pdo->inTransaction()) $pdo->rollBack();
    error_log('[saved_models] ' . $e->getMessage());
    sm_err(t('saved_models.err.server'), 500);
}
