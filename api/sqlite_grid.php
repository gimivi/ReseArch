<?php
// =============================================================================
// api/sqlite_grid.php — griglia di un file SQLite che è il modello di un oggetto (App SQT)
// =============================================================================
// _doc/module-sqt-sqlite.md §4. Stesso protocollo di api/grid.php, così il motore di MYS (model_MYS.mjs con
// mod_spec.apiUrl) e i nodi DBS/MYS/* funzionano anche sui file SQLite:
//
// POST { action, mod_id, table?, ... }
//   action='tables' → { file, meta, tables: [{name, type, columns, pk, rows, writable, actions, editable}] }
//   action='list'   → { fields?, where?, orderBy?, limit?, offset?, q? } → { rows, fields, pkField, writable, actions, editable }
//   action='insert' → { data: {col: val} }        → { insertId }
//   action='update' → { pk, data: {col: val} }    → { affected }
//   action='delete' → { pk }                      → { affected }
//   action='backup' → {}                          → { name }  copia di sicurezza datata accanto al file
//   action='merge'  → modulo multipart: mod_id, file (risultati.sqlite della procedura Lettore)
//                     → conteggi dell'aggiunta (api/reading_merge.php); prima una copia automatica
//
// Differenze da grid.php: tabelle, colonne e permessi vengono dal FILE (sqlite_master, PRAGMA table_info) e dal
// MODELLO, non da cfg/grid_schema.php: legge chi vede il modello del WP corrente, scrive chi può modificare il
// modello (autori, collaboratori, WP Leader, PI, amministratore). Nomi di tabelle e colonne solo fra quelli del file;
// valori sempre come parametri. Viste scrivibili solo con trigger INSTEAD OF. q = ricerca nel testo con FTS5 se la
// tabella ne ha una (<tabella>_fts, content_rowid = chiave). Errori dei vincoli del file restituiti in chiaro (409).
//
// mod_spec (facoltativo): table (aperta all'inizio), tables (menu), where, orderBy, limit, readonly, e per tabella
// (oggetto {tabella: valore}) o per la tabella principale (valore semplice): editable, stamp {col: user|user_name|now},
// actions. Ogni lettura e scrittura in activity_log (sqt:list|insert|update|delete).
// =============================================================================
declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

if (session_status() === PHP_SESSION_NONE) session_start();

function ok(mixed $data = null): never {
    echo json_encode(['success' => true, 'data' => $data], JSON_UNESCAPED_UNICODE);
    exit;
}

function fail(string $msg, int $code = 400): never {
    http_response_code($code);
    echo json_encode(['success' => false, 'message' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

require_once __DIR__ . '/db.php';           // → $pdo (database della piattaforma)
require_once __DIR__ . '/log_tool.php';
require_once __DIR__ . '/visibility.php';   // ra_session_user_ok, ra_is_guest
require_once __DIR__ . '/edit_rights.php';  // ra_edit_scope, ra_scope_can_edit
require_once __DIR__ . '/sqlite_lib.php';

$user = $_SESSION['user'] ?? null;
if (!ra_session_user_ok($user)) fail('Non autenticato.', 401);
$userId = (int)$user['id'];
$userName = trim(((string)($user['first_name'] ?? '')) . ' ' . ((string)($user['last_name'] ?? ''))) ?: (string)($user['user_name'] ?? '');

$workpackage = $_SESSION['workpackage'] ?? null;
if (!is_array($workpackage)) fail('Contesto workpackage mancante.', 500);
$wp_id = (int)($workpackage['wp_id'] ?? 0);
if ($wp_id <= 0) fail('wp_id non disponibile.', 500);

if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail('Metodo HTTP non supportato.', 405);
// (2026-12-31) action merge: modulo multipart con il file; tutte le altre: JSON
$req = !empty($_FILES) ? $_POST : json_decode((string)file_get_contents('php://input'), true);
if (!is_array($req)) fail('Body JSON non valido.', 400);

$action = (string)($req['action'] ?? '');
if (!in_array($action, ['tables', 'list', 'insert', 'update', 'delete', 'backup', 'merge'], true)) fail('Azione non supportata.', 400);
$isRead = in_array($action, ['tables', 'list'], true);
if (ra_is_guest($user) && !$isRead) fail('Gli ospiti possono solo consultare.', 403);

// ── modello del WP corrente, suo file, diritto di modifica ────────────────────
$mod_id = (int)($req['mod_id'] ?? 0);
if ($mod_id <= 0) fail('mod_id mancante.', 400);
$st = $pdo->prepare("SELECT mod_spec FROM models WHERE mod_id = ? AND wp_id = ? LIMIT 1");
$st->execute([$mod_id, $wp_id]);
$modelRow = $st->fetch(PDO::FETCH_ASSOC);
if (!$modelRow) fail('Modello non trovato o accesso negato.', 403);
$modSpec = is_string($modelRow['mod_spec'] ?? null) ? (json_decode($modelRow['mod_spec'], true) ?: []) : [];

$file = sqt_model_file($pdo, $mod_id, $wp_id);
if (!$file) fail('Il modello non è un file SQLite (.sqlite, .sqlite3, .db) o la sua cartella non è valida.', 400);
if (!is_file($file['fs'])) fail('File del database non trovato: ' . $file['name'], 404);
if (!sqt_is_sqlite($file['fs'])) fail('Il file ' . $file['name'] . ' non è un database SQLite.', 400);

$canEdit = !ra_is_guest($user) && empty($modSpec['readonly'])
        && ra_scope_can_edit(ra_edit_scope($pdo, $user), 'model', $mod_id, $wp_id, (int)$file['res_id']);
if (!$isRead && !$canEdit) fail('Non hai il diritto di modificare questo database.', 403);

try {
    $db = sqt_open($file['fs']);
    // file di formato vecchio: aggiornato da chi può modificarlo (passo 3 di module-sqt-sqlite.md §8)
    if ($canEdit && ($fmt = sqt_upgrade($db)) !== null) {
        log_activity('sqt:upgrade', 'model', $mod_id, $file['name'], ['format' => $fmt]);
    }
    $schema = sqt_schema($db);
} catch (Throwable $e) {
    error_log('[sqlite_grid.php] apertura ' . $file['name'] . ': ' . $e->getMessage());
    fail('Il database non si apre: ' . $e->getMessage(), 500);
}

/** Opzione del mod_spec per una tabella: {tabella: valore} oppure valore semplice per la tabella principale. */
$specFor = function (string $key, string $table) use ($modSpec) {
    $v = $modSpec[$key] ?? null;
    if (!is_array($v)) return null;
    if (array_is_list($v)) return $table === (string)($modSpec['table'] ?? '') ? $v : null;
    if (isset($v[$table]) && is_array($v[$table])) return $v[$table];
    // stamp semplice {col: tipo} per la tabella principale
    if ($key === 'stamp' && $table === (string)($modSpec['table'] ?? '') && !array_filter($v, 'is_array')) return $v;
    return null;
};
$menu = is_array($modSpec['tables'] ?? null) ? array_values(array_filter($modSpec['tables'], fn($t) => is_string($t) && isset($schema[$t]))) : [];

// ── elenco delle tabelle ──────────────────────────────────────────────────────
if ($action === 'tables') {
    $list = [];
    foreach ($menu ?: array_keys($schema) as $t) {
        $s = $schema[$t];
        $n = null;
        try { $n = (int)$db->query('SELECT count(*) FROM ' . sqt_qi($t))->fetchColumn(); } catch (Throwable $e) { /* vista con errori */ }
        $acts = $canEdit ? array_values(array_intersect($s['actions'], $specFor('actions', $t) ?? $s['actions'])) : [];
        $edit = $specFor('editable', $t);
        $list[] = ['name' => $t, 'type' => $s['type'], 'columns' => $s['columns'], 'pk' => $s['pk'], 'rows' => $n,
                   'writable' => (bool)$acts, 'actions' => $acts,
                   'editable' => $acts ? array_values($edit !== null ? array_intersect($s['editable'], $edit) : $s['editable']) : [],
                   'search' => $s['fts'] !== null];
    }
    ok(['file' => ['name' => $file['name'], 'size' => (float)filesize($file['fs']), 'url' => $file['url']],
        'meta' => sqt_meta($db, $schema), 'tables' => $list,
        'table' => (string)($modSpec['table'] ?? ($list[0]['name'] ?? '')), 'can_edit' => $canEdit]);
}

// ── copia di sicurezza (chi può modificare) ───────────────────────────────────
if ($action === 'backup') {
    try {
        $name = sqt_backup($db, $file['fs']);
    } catch (Throwable $e) {
        error_log('[sqlite_grid.php] copia di ' . $file['name'] . ': ' . $e->getMessage());
        fail('Copia di sicurezza non riuscita: ' . $e->getMessage(), 500);
    }
    log_activity('sqt:backup', 'model', $mod_id, $file['name'], ['copy' => $name]);
    ok(['name' => $name]);
}

// ── aggiunta dei risultati di una lettura (chi può modificare) ───────────────
if ($action === 'merge') {
    require_once __DIR__ . '/reading_merge.php';
    $up = $_FILES['file'] ?? null;
    if (!is_array($up) || ($up['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
        $err = (int)($up['error'] ?? UPLOAD_ERR_NO_FILE);
        fail(in_array($err, [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true)
             ? 'Il file è più grande di quanto il server accetta in un caricamento.' : 'File non ricevuto.', 400);
    }
    if (!is_uploaded_file((string)$up['tmp_name'])) fail('File non ricevuto.', 400);
    try {
        $stats = rl_merge($db, $file['fs'], (string)$up['tmp_name']);
    } catch (InvalidArgumentException $e) {
        fail($e->getMessage(), 400);
    } catch (Throwable $e) {
        error_log('[sqlite_grid.php] aggiunta a ' . $file['name'] . ': ' . $e->getMessage());
        fail('Aggiunta non riuscita: ' . $e->getMessage(), 500);
    }
    log_activity('sqt:merge', 'model', $mod_id, $file['name'], $stats);
    ok($stats);
}

// ── tabella della richiesta ───────────────────────────────────────────────────
$table = (string)($req['table'] ?? ($modSpec['table'] ?? ''));
if ($table === '' && $schema) $table = (string)array_key_first($schema);
if (!isset($schema[$table])) fail("Tabella o vista '$table' non presente nel file.", 404);
if ($menu && !in_array($table, $menu, true)) fail("Tabella '$table' non fra quelle del modello.", 403);
$S = $schema[$table];
$colNames = array_column($S['columns'], 'name');
$pkField = $S['pk'];
$acts = $canEdit ? array_values(array_intersect($S['actions'], $specFor('actions', $table) ?? $S['actions'])) : [];
$editSpec = $specFor('editable', $table);
$editable = $acts ? array_values($editSpec !== null ? array_intersect($S['editable'], $editSpec) : $S['editable']) : [];
$stampCols = array_filter((array)($specFor('stamp', $table) ?? []), fn($k, $c) => is_string($c) && in_array($c, $colNames, true)
                          && in_array($k, ['user', 'user_name', 'now'], true), ARRAY_FILTER_USE_BOTH);
// le colonne firmate le scrive il server: nella griglia non si modificano
$editable = array_values(array_diff($editable, array_keys($stampCols)));
$T = sqt_qi($table);

/**
 * Esegue con i valori del loro tipo. PDOStatement::execute([...]) li passerebbe tutti come testo, e nelle viste
 * una colonna calcolata (es. v_termini.id = min(t.id)) non ha affinità: '1' (testo) non è uguale a 1 e la riga
 * non si trova, senza errori. Un testo di sole cifre (senza zeri iniziali, entro 9 cifre: PHP a 32 bit) diventa
 * numero; le colonne con un tipo dichiarato lo riconvertono da sole dove serve.
 */
function sqt_run(PDOStatement $st, array $vals): PDOStatement {
    $i = 0;
    foreach ($vals as $k => $v) {
        $key = is_int($k) ? ++$i : $k;
        if ($key !== ':q' && is_string($v) && preg_match('/^(0|-?[1-9][0-9]{0,8})$/', $v)) $v = (int)$v;   // q: testo da cercare, resta testo
        if ($v === null)       $st->bindValue($key, null, PDO::PARAM_NULL);
        elseif (is_int($v))    $st->bindValue($key, $v, PDO::PARAM_INT);
        elseif (is_float($v))  $st->bindValue($key, (string)$v, PDO::PARAM_STR);
        else                   $st->bindValue($key, (string)$v, PDO::PARAM_STR);
    }
    $st->execute();
    return $st;
}
$isCol = fn(string $c) => in_array($c, $colNames, true) || ($c === 'rowid' && $pkField === 'rowid');

try {
    // ── lettura ───────────────────────────────────────────────────────────────
    if ($action === 'list') {
        $fields = is_array($req['fields'] ?? null) ? $req['fields'] : (is_array($modSpec['fields'] ?? null) && ($table === ($modSpec['table'] ?? '')) ? $modSpec['fields'] : ['*']);
        if (count($fields) === 1 && $fields[0] === '*') {
            $select = ($pkField === 'rowid' ? 'rowid AS rowid, ' : '') . '*';
        } else {
            $clean = [];
            foreach ($fields as $c) {
                if (!is_string($c) || !$isCol($c)) fail("Colonna non presente: $c", 400);
                $clean[] = sqt_qi($c);
            }
            if (!in_array($pkField, $fields, true) && $isCol($pkField)) array_unshift($clean, sqt_qi($pkField));
            $select = implode(', ', $clean);
        }
        $sql = "SELECT $select FROM $T";
        $params = []; $clauses = [];
        $where = array_merge(($table === ($modSpec['table'] ?? '') && is_array($modSpec['where'] ?? null)) ? $modSpec['where'] : [],
                             is_array($req['where'] ?? null) ? $req['where'] : []);
        foreach ($where as $i => $w) {
            if (!is_array($w)) continue;
            $f = (string)($w['field'] ?? ''); $op = strtolower(trim((string)($w['op'] ?? '=')));
            if ($f === '') continue;
            if (!$isCol($f)) fail("Filtro su una colonna che non c'è: $f", 400);
            if (!in_array($op, ['=', 'like', '!=', '<', '<=', '>', '>='], true)) fail("Operatore non supportato: $op", 400);
            $clauses[] = sqt_qi($f) . ' ' . strtoupper($op) . " :w$i";
            $params[":w$i"] = is_bool($w['value'] ?? null) ? (int)$w['value'] : ($w['value'] ?? null);
        }
        // ricerca nel testo (FTS5): solo sulle tabelle che ne hanno una
        $q = trim((string)($req['q'] ?? ''));
        if ($q !== '') {
            if (!$S['fts']) fail("La tabella '$table' non ha la ricerca nel testo.", 400);
            $clauses[] = sqt_qi($pkField) . ' IN (SELECT rowid FROM ' . sqt_qi($S['fts']) . ' WHERE ' . sqt_qi($S['fts']) . ' MATCH :q)';
            $params[':q'] = $q;
        }
        if ($clauses) $sql .= ' WHERE ' . implode(' AND ', $clauses);
        $order = array_merge(($table === ($modSpec['table'] ?? '') && is_array($modSpec['orderBy'] ?? null)) ? $modSpec['orderBy'] : [],
                             is_array($req['orderBy'] ?? null) ? $req['orderBy'] : []);
        $parts = [];
        foreach ($order as $o) {
            if (!is_array($o) || !$isCol((string)($o['field'] ?? ''))) continue;
            $parts[] = sqt_qi((string)$o['field']) . (strtolower((string)($o['dir'] ?? 'asc')) === 'desc' ? ' DESC' : ' ASC');
        }
        if ($parts) $sql .= ' ORDER BY ' . implode(', ', $parts);
        $limit = max(1, min(5000, (int)($req['limit'] ?? ($modSpec['limit'] ?? 500))));
        $offset = max(0, (int)($req['offset'] ?? 0));
        $sql .= " LIMIT $limit OFFSET $offset";
        $stmt = sqt_run($db->prepare($sql), $params);
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);
        log_activity('sqt:list', 'model', $mod_id, $table, ['rows' => count($rows)]);
        ok(['rows' => $rows, 'fields' => $colNames, 'pkField' => $pkField, 'writable' => (bool)$acts,
            'actions' => $acts, 'editable' => $editable]);
    }

    // ── scritture ─────────────────────────────────────────────────────────────
    if (!in_array($action, $acts, true)) fail("Azione '$action' non ammessa su '$table'.", 403);
    /** Colonne e valori dei dati inviati: solo colonne modificabili; le colonne firmate le scrive il server. */
    $prepare = function (array $data) use ($editable, $stampCols, $pkField, $userId, $userName): array {
        $cols = []; $vals = [];
        foreach ($data as $c => $v) {
            $c = (string)$c;
            if ($c === '' || $c === $pkField || str_starts_with($c, '_') || isset($stampCols[$c])) continue;
            if (!in_array($c, $editable, true)) fail("Colonna non modificabile: $c", 403);
            $cols[] = $c;
            $vals[] = ($v === '' || $v === null) ? null : (is_bool($v) ? (int)$v : (is_array($v) ? json_encode($v, JSON_UNESCAPED_UNICODE) : $v));
        }
        foreach ($stampCols as $c => $kind) {
            $cols[] = $c;
            $vals[] = $kind === 'user' ? $userId : ($kind === 'user_name' ? $userName : date('Y-m-d\TH:i:s'));
        }
        return [$cols, $vals];
    };

    if ($action === 'insert') {
        $data = is_array($req['data'] ?? null) ? $req['data'] : [];
        [$cols, $vals] = $prepare($data);
        $sql = $cols ? "INSERT INTO $T (" . implode(', ', array_map('sqt_qi', $cols)) . ') VALUES (' . implode(', ', array_fill(0, count($cols), '?')) . ')'
                     : "INSERT INTO $T DEFAULT VALUES";
        sqt_run($db->prepare($sql), $vals);
        $id = (int)$db->lastInsertId();
        log_activity('sqt:insert', 'model', $mod_id, $table, ['insertId' => $id]);
        ok(['insertId' => $id]);
    }

    $pk = $req['pk'] ?? null;
    if ($pk === null || $pk === '') fail('pk mancante.', 400);

    if ($action === 'update') {
        $data = is_array($req['data'] ?? null) ? $req['data'] : [];
        if (!$data) fail('Nessun dato da aggiornare.', 400);
        [$cols, $vals] = $prepare($data);
        if (!$cols) fail('Nessuna colonna valida.', 400);
        $vals[] = $pk;
        $stmt = sqt_run($db->prepare("UPDATE $T SET " . implode(', ', array_map(fn($c) => sqt_qi($c) . ' = ?', $cols)) . ' WHERE ' . sqt_qi($pkField) . ' = ?'), $vals);
        log_activity('sqt:update', 'model', $mod_id, $table, ['pk' => $pk, 'cols' => $cols]);
        ok(['affected' => $stmt->rowCount()]);
    }

    if ($action === 'delete') {
        $stmt = sqt_run($db->prepare("DELETE FROM $T WHERE " . sqt_qi($pkField) . ' = ?'), [$pk]);
        log_activity('sqt:delete', 'model', $mod_id, $table, ['pk' => $pk]);
        ok(['affected' => $stmt->rowCount()]);
    }
} catch (PDOException $e) {
    // vincoli del file (CHECK, UNIQUE, NOT NULL, chiavi esterne): messaggio in chiaro, è un errore dei dati
    $m = $e->getMessage();
    if (preg_match('/constraint|UNIQUE|CHECK|NOT NULL|FOREIGN KEY/i', $m)) fail('Il database rifiuta il valore: ' . preg_replace('/^SQLSTATE\[\w+\]:\s*/', '', $m), 409);
    if (stripos($m, 'locked') !== false || stripos($m, 'busy') !== false) fail('Il database è occupato da un\'altra scrittura: riprova fra poco.', 409);
    error_log('[sqlite_grid.php] ' . $file['name'] . ': ' . $m);
    fail('Errore del database.', 500);
} catch (Throwable $e) {
    error_log('[sqlite_grid.php] ' . $file['name'] . ': ' . $e->getMessage());
    fail('Errore server.', 500);
}
