<?php
// api/pdf_highlights_tool.php
// CRUD per pdf_highlights + lettura pdf_highlights_type.
//
// GET  ?action=types&mod_id=N                  → tipi (hlt_*) delle tabelle del modello
// GET  ?action=context                         → { user_id, can_edit_all }
// GET  ?action=load&mod_id=N                  → highlights del modello (join type + autore)
// GET  ?action=search&mod_id=N&q=testo        → fulltext search nel modello
// POST { action:'save',   mod_id, hlt_id, hl_* } → inserisce annotazione (hl_origin 'manual', hl_ref facoltativo)
// POST { action:'update', hl_id, mod_id, hlt_id, hl_label, hl_note, hl_tags } → aggiorna
// POST { action:'delete', hl_id, mod_id }        → cancella annotazione
//
// Tabelle: quelle scelte dal mod_spec del modello ("highlights" → cfg/pdf_highlights_schema.php),
// altrimenti pdf_highlights / pdf_highlights_type (api/pdf_highlights_tables.php). Gli autori
// vengono da users del database della piattaforma (stessa connessione).
//
// Sicurezza: autenticazione sessione + wp_id check tramite models.
// Scrittura/cancellazione: chi modifica il modello (api/edit_rights.php).

declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');

if (session_status() === PHP_SESSION_NONE) session_start();

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/log_tool.php';
require_once __DIR__ . '/edit_rights.php';
require_once __DIR__ . '/pdf_highlights_tables.php';

// ── Helpers ───────────────────────────────────────────────────────────────────

function hl_ok(mixed $data = null): never {
    echo json_encode(['ok' => true, 'data' => $data], JSON_UNESCAPED_UNICODE);
    exit;
}

function hl_err(string $msg, int $code = 400): never {
    http_response_code($code);
    echo json_encode(['ok' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

function hl_body(): array {
    $raw = file_get_contents('php://input');
    if (!$raw) return [];
    $j = json_decode($raw, true);
    return is_array($j) ? $j : [];
}

// ── Auth ──────────────────────────────────────────────────────────────────────

$user = $_SESSION['user'] ?? null;
if (!ra_session_user_ok($user)) hl_err('Non autenticato.', 401);
if (ra_is_guest($user) && ($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') hl_err('Gli ospiti possono solo consultare.', 403);
$userId = (int)$user['id'];

$workpackage = $_SESSION['workpackage'] ?? null;
if (!is_array($workpackage)) hl_err('Contesto workpackage mancante.', 500);
$wp_id = (int)($workpackage['wp_id'] ?? 0);
if ($wp_id <= 0) hl_err('wp_id non disponibile.', 500);

// FIX (2026-09-16): stesso bug di ui/modal_sub_folders_tools.php — la sessione
// porta il permesso nella chiave 'perm', non 'res_perm'/'wp_perm'. Senza
// fallback, isPI/isWPL erano sempre false: solo l'amministratore poteva
// creare/modificare/cancellare annotazioni PDF. Vedi lì per i dettagli.
$research  = $_SESSION['research'] ?? [];
$isAdmin   = ($user['user_type'] ?? '') === 'X';
$isPI      = ($research['res_perm'] ?? $research['perm'] ?? '') === 'P';
$res_id    = (int)($research['res_id'] ?? 0);
// Scrittura (2026-10-10, passo 4 di _doc/arch-permessi.md §11.9): chi modifica il
// modello PDF — X, P della ricerca, W del WP, autori e collaboratori (api/edit_rights.php).
// Le annotazioni degli altri restano modificabili solo da X e P (can_edit_all).

if (!isset($pdo) || !($pdo instanceof PDO)) hl_err('DB non disponibile.', 500);

// ── Helper: verifica che mod_id appartenga al wp corrente ────────────────────

function hl_check_mod(PDO $pdo, int $mod_id, int $wp_id): bool {
    $st = $pdo->prepare("SELECT 1 FROM models WHERE mod_id = ? AND wp_id = ? LIMIT 1");
    $st->execute([$mod_id, $wp_id]);
    return (bool)$st->fetchColumn();
}

// Riga completa (join tipo + autore) per le risposte di save/update.
function hl_fetch_row(PDO $pdo, array $T, int $hl_id): ?array {
    $st = $pdo->prepare("
        SELECT h.*,
               t.hlt_title, t.hlt_color, t.hlt_is_view,
               COALESCE(NULLIF(TRIM(CONCAT(u.first_name,' ',u.last_name)),''), u.user_name, '?') AS hl_author
        FROM   {$T['hl']} h
        JOIN   {$T['types']} t ON t.hlt_id = h.hlt_id
        LEFT JOIN users u ON u.id = h.hl_user_id
        WHERE  h.hl_id = ?
    ");
    $st->execute([$hl_id]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if (!$row) return null;
    return hl_cast($row);
}

function hl_cast(array $row): array {
    if (isset($row['hl_rects']) && is_string($row['hl_rects'])) {
        $row['hl_rects'] = json_decode($row['hl_rects'], true);
    }
    foreach (['hl_id','mod_id','hlt_id','hl_page','hl_rotation','hl_spread','hl_user_id','hlt_is_view'] as $k) {
        if (isset($row[$k])) $row[$k] = (int)$row[$k];
    }
    foreach (['hl_scale','hl_scroll_top','hl_scroll_left','hl_marker_x','hl_marker_y'] as $k) {
        if (array_key_exists($k, $row)) $row[$k] = $row[$k] !== null ? (float)$row[$k] : null;
    }
    return $row;
}

// ── Router ────────────────────────────────────────────────────────────────────

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

try {

    // ── GET ───────────────────────────────────────────────────────────────────

    if ($method === 'GET') {
        $action = $_GET['action'] ?? '';

        // ── context: info utente corrente ────────────────────────────────────
        if ($action === 'context') {
            hl_ok([
                'user_id'      => $userId,
                'can_edit_all' => $isAdmin || $isPI,
            ]);
        }

        $mod_id = (int)(filter_input(INPUT_GET, 'mod_id', FILTER_VALIDATE_INT) ?: 0);

        // ── types: tipi delle tabelle del modello (senza mod_id: tabelle di base) ──
        if ($action === 'types') {
            if ($mod_id > 0 && !hl_check_mod($pdo, $mod_id, $wp_id)) hl_err('Modello non trovato.', 404);
            $T  = $mod_id > 0 ? ra_pdf_hl_tables($pdo, $mod_id) : ra_pdf_hl_base_tables();
            $st = $pdo->query("SELECT * FROM {$T['types']} ORDER BY hlt_order, hlt_id");
            $rows = $st->fetchAll(PDO::FETCH_ASSOC);
            foreach ($rows as &$r) { $r['hlt_id'] = (int)$r['hlt_id']; $r['hlt_is_view'] = (int)$r['hlt_is_view']; }
            unset($r);
            hl_ok($rows);
        }

        if ($mod_id <= 0) hl_err('mod_id non valido.', 400);
        if (!hl_check_mod($pdo, $mod_id, $wp_id)) hl_err('Modello non trovato.', 404);
        $T = ra_pdf_hl_tables($pdo, $mod_id);

        // ── load: highlights del modello ─────────────────────────────────────
        if ($action === 'load') {
            $st = $pdo->prepare("
                SELECT h.*,
                       t.hlt_title, t.hlt_color, t.hlt_is_view,
                       COALESCE(NULLIF(TRIM(CONCAT(u.first_name,' ',u.last_name)),''), u.user_name, '?')
                           AS hl_author
                FROM   {$T['hl']} h
                JOIN   {$T['types']} t ON t.hlt_id  = h.hlt_id
                LEFT JOIN users       u ON u.id      = h.hl_user_id
                WHERE  h.mod_id = ?
                ORDER  BY h.hl_page, h.hl_created_at
            ");
            $st->execute([$mod_id]);
            hl_ok(array_map('hl_cast', $st->fetchAll(PDO::FETCH_ASSOC)));
        }

        // ── search: fulltext nel modello ─────────────────────────────────────
        if ($action === 'search') {
            $q = trim((string)($_GET['q'] ?? ''));
            if ($q === '') hl_err('Parametro q mancante.', 400);
            $st = $pdo->prepare("
                SELECT h.*, t.hlt_title, t.hlt_color, t.hlt_is_view,
                       MATCH(h.hl_text, h.hl_label, h.hl_note, h.hl_tags) AGAINST (? IN BOOLEAN MODE) AS score
                FROM   {$T['hl']} h
                JOIN   {$T['types']} t ON t.hlt_id = h.hlt_id
                WHERE  h.mod_id = ?
                  AND  MATCH(h.hl_text, h.hl_label, h.hl_note, h.hl_tags) AGAINST (? IN BOOLEAN MODE)
                ORDER  BY score DESC, h.hl_page
                LIMIT  50
            ");
            $st->execute([$q, $mod_id, $q]);
            hl_ok(array_map('hl_cast', $st->fetchAll(PDO::FETCH_ASSOC)));
        }

        hl_err('Azione GET non riconosciuta.', 400);
    }

    // ── POST ──────────────────────────────────────────────────────────────────

    if ($method === 'POST') {
        $body   = hl_body();
        $action = (string)($body['action'] ?? '');
        $mod_id = (int)($body['mod_id'] ?? 0);
        if (!ra_scope_can_edit(ra_edit_scope($pdo, $user), 'model', $mod_id, $wp_id, $res_id)) {
            hl_err('Permesso negato.', 403);
        }
        if ($mod_id <= 0) hl_err('mod_id mancante.', 400);
        if (!hl_check_mod($pdo, $mod_id, $wp_id)) hl_err('Modello non trovato.', 404);
        $T = ra_pdf_hl_tables($pdo, $mod_id);

        // Autore o admin/PI (update e delete)
        $checkOwner = function (int $hl_id) use ($pdo, $T, $mod_id, $isAdmin, $isPI, $userId): void {
            $st = $pdo->prepare("SELECT hl_user_id FROM {$T['hl']} WHERE hl_id = ? AND mod_id = ?");
            $st->execute([$hl_id, $mod_id]);
            $rec = $st->fetch(PDO::FETCH_ASSOC);
            if (!$rec) hl_err('Annotazione non trovata.', 404);
            if (!$isAdmin && !$isPI && (int)$rec['hl_user_id'] !== $userId) hl_err('Permesso negato.', 403);
        };

        // ── save: inserisce nuova annotazione ────────────────────────────────
        if ($action === 'save') {
            $hlt_id = (int)($body['hlt_id'] ?? 0);
            if ($hlt_id <= 0) hl_err('hlt_id mancante.', 400);

            $st = $pdo->prepare("SELECT 1 FROM {$T['types']} WHERE hlt_id = ? LIMIT 1");
            $st->execute([$hlt_id]);
            if (!$st->fetchColumn()) hl_err('hlt_id non valido.', 400);

            $rects = isset($body['hl_rects']) ? json_encode($body['hl_rects']) : null;
            $ref   = trim((string)($body['hl_ref'] ?? ''));

            $st = $pdo->prepare("
                INSERT INTO {$T['hl']}
                    (mod_id, hlt_id, hl_text, hl_label, hl_note, hl_tags,
                     hl_page, hl_scale, hl_rotation, hl_spread,
                     hl_scroll_top, hl_scroll_left,
                     hl_rects, hl_marker_x, hl_marker_y, hl_user_id, hl_origin, hl_ref)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,CAST(? AS JSON),?,?,?,'manual',?)
            ");
            $st->execute([
                $mod_id,
                $hlt_id,
                $body['hl_text']        ?? null,
                $body['hl_label']       ?? null,
                $body['hl_note']        ?? null,
                $body['hl_tags']        ?? null,
                (int)($body['hl_page']        ?? 1),
                (float)($body['hl_scale']     ?? 1.0),
                (int)($body['hl_rotation']    ?? 0),
                (int)($body['hl_spread']      ?? 0),
                (float)($body['hl_scroll_top']  ?? 0),
                (float)($body['hl_scroll_left'] ?? 0),
                $rects,
                isset($body['hl_marker_x']) ? (float)$body['hl_marker_x'] : null,
                isset($body['hl_marker_y']) ? (float)$body['hl_marker_y'] : null,
                $userId,
                $ref !== '' ? mb_substr($ref, 0, 255) : null,
            ]);

            $newId = (int)$pdo->lastInsertId();
            log_activity('pdf_highlight:save', 'model', $mod_id, '', ['hl_id' => $newId, 'tables' => $T['key']]);
            hl_ok(hl_fetch_row($pdo, $T, $newId) ?? ['hl_id' => $newId]);
        }

        // ── update: modifica etichetta / nota / tipo ─────────────────────────
        if ($action === 'update') {
            $hl_id  = (int)($body['hl_id']  ?? 0);
            $hlt_id = isset($body['hlt_id']) ? (int)$body['hlt_id'] : null;
            if ($hl_id <= 0) hl_err('hl_id mancante.', 400);
            $checkOwner($hl_id);

            $st = $pdo->prepare("
                UPDATE {$T['hl']}
                SET    hlt_id    = COALESCE(?, hlt_id),
                       hl_label  = ?,
                       hl_note   = ?,
                       hl_tags   = ?
                WHERE  hl_id = ? AND mod_id = ?
            ");
            $st->execute([
                $hlt_id,
                $body['hl_label'] ?? null,
                $body['hl_note']  ?? null,
                $body['hl_tags']  ?? null,
                $hl_id, $mod_id,
            ]);
            log_activity('pdf_highlight:update', 'model', $mod_id, '', ['hl_id' => $hl_id, 'tables' => $T['key']]);
            hl_ok(hl_fetch_row($pdo, $T, $hl_id) ?? ['hl_id' => $hl_id]);
        }

        // ── delete: cancella annotazione ─────────────────────────────────────
        if ($action === 'delete') {
            $hl_id = (int)($body['hl_id'] ?? 0);
            if ($hl_id <= 0) hl_err('hl_id mancante.', 400);
            $checkOwner($hl_id);

            $st = $pdo->prepare("DELETE FROM {$T['hl']} WHERE hl_id = ? AND mod_id = ?");
            $st->execute([$hl_id, $mod_id]);
            log_activity('pdf_highlight:delete', 'model', $mod_id, '', ['hl_id' => $hl_id, 'tables' => $T['key']]);
            hl_ok(['deleted' => $hl_id]);
        }

        hl_err('Azione POST non riconosciuta.', 400);
    }

    hl_err('Metodo HTTP non supportato.', 405);

} catch (Throwable $e) {
    hl_err('Errore server: ' . $e->getMessage(), 500);
}
