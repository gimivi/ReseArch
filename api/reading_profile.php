<?php
// api/reading_profile.php
// Profili di lettura delle fonti (prova 2026-12-23, _doc/arch-letture-fonti.md).
//
// GET  ?action=profiles                       → [{key, title, version, created_at}]
// GET  ?action=versions&key=K                 → [{version, spec_hash, note, created_by, created_at}]
// GET  ?action=load&key=K[&version=N]         → {version, spec, spec_hash, note, created_at}
// GET  ?action=vocabulary&key=K               → {classes:[…], relations:[…]} dal vocabolario della ricerca
// POST {action:"build", key, spec}            → {readings:{code:{system, prompt, schema}}, transcription, verification}
// POST {action:"save", key, spec, note, base_version} → {version, spec_hash}; mai sovrascrive: versione nuova
// GET  ?action=glossary&key=K                 → [{id, voce, varianti, definizione, classe}] voci da usare nella lettura
// GET  ?action=pdf_models                     → [{mod_id, name, file, research, wp, url}] modelli PDF della piattaforma
//
// Il profilo è un documento JSON (formato 1), una riga per versione in `versions`.
// build riproduce prompt_lettura() di lettore.py: le due logiche vanno tenute uguali finché
// il lettore non legge il profilo da qui (_doc/Scaenae/tools/profilo_da_file.py le confronta).
// Tabelle da cfg/reading_profiles.php; il database è un nome logico del registro di cfg_MYSQL.php.
// Per la prova: solo amministratori (user_type X), mai durante «Accedi come».

declare(strict_types=1);
header('Content-Type: application/json; charset=utf-8');
if (session_status() === PHP_SESSION_NONE) session_start();

function rp_ok(mixed $data = null): never {
    echo json_encode(['success' => true, 'data' => $data], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
function rp_fail(string $msg, int $code = 400): never {
    http_response_code($code);
    echo json_encode(['success' => false, 'message' => $msg], JSON_UNESCAPED_UNICODE);
    exit;
}

$user = $_SESSION['user'] ?? null;
if (!is_array($user) || (int)($user['id'] ?? 0) <= 0) rp_fail('Non autenticato.', 401);
if (($user['user_type'] ?? '') !== 'X' || isset($_SESSION['impersonator'])) rp_fail('Solo per gli amministratori.', 403);
$userId = (int)$user['id'];

// ── Configurazione ───────────────────────────────────────────────────────────

$cfgFile = __DIR__ . '/../cfg/reading_profiles.php';
$cfgAll  = is_file($cfgFile) ? (require $cfgFile) : [];
if (!is_array($cfgAll)) $cfgAll = [];

$isName = static fn($s) => is_string($s) && preg_match('/^[A-Za-z0-9_]{1,64}$/', $s);

function rp_cfg(array $cfgAll, string $key, callable $isName): array {
    $c = $cfgAll[$key] ?? null;
    if (!is_array($c)) rp_fail("Profilo '$key' assente da cfg/reading_profiles.php.", 404);
    foreach (['db', 'versions', 'classes', 'relations', 'glossary'] as $k) {
        if (isset($c[$k]) && $c[$k] !== '' && !$isName($c[$k])) rp_fail("Configurazione del profilo '$key' non valida.", 500);
    }
    if (empty($c['versions'])) rp_fail("Il profilo '$key' non indica la tabella delle versioni.", 500);
    // "db" = nome logico del registro di cfg_MYSQL.php (api/db_registry.php): le tabelle si qualificano col nome fisico
    $db = (string)($c['db'] ?? '') !== '' ? ra_db_physical((string)$c['db']) : '';
    $q  = static fn($t) => ($db !== '' ? "`$db`." : '') . "`$t`";
    return [
        'title'     => (string)($c['title'] ?? $key),
        'versions'  => $q($c['versions']),
        'classes'   => !empty($c['classes'])   ? $q($c['classes'])   : null,
        'relations' => !empty($c['relations']) ? $q($c['relations']) : null,
        'glossary'  => !empty($c['glossary'])  ? $q($c['glossary'])  : null,
    ];
}

require_once __DIR__ . '/db_registry.php';
require __DIR__ . '/db.php';            // → $pdo; le tabelle dei profili sono qualificate col nome fisico del database
$pdoData = $pdo;

// ── Profilo: controllo e generazione ─────────────────────────────────────────

/** Controlla la forma del documento; restituisce il documento normalizzato. */
function rp_check_spec($spec): array {
    if (!is_array($spec)) rp_fail('Profilo mancante o non valido.');
    $str = static fn($v) => is_string($v) ? $v : '';
    $code = static fn($v) => is_string($v) && preg_match('/^[A-Za-z0-9_]{1,64}$/', $v);
    $codes = static function ($a) use ($code) {
        if (!is_array($a)) return [];
        $out = [];
        foreach ($a as $c) if ($code($c) && !in_array($c, $out, true)) $out[] = $c;
        return $out;
    };
    $hints = static function ($h) use ($code) {
        $out = [];
        if (is_array($h)) foreach ($h as $k => $v) if ($code((string)$k) && is_string($v)) $out[(string)$k] = $v;
        return $out;
    };
    $max = (int)($spec['max_proposals'] ?? 25);
    if ($max < 1 || $max > 100) rp_fail('max_proposals deve stare fra 1 e 100.');

    $special = [];
    foreach (($spec['special_classes'] ?? []) as $s) {
        if (!is_array($s) || !$code($s['code'] ?? null)) continue;
        $use = in_array($s['use'] ?? '', ['both', 'subject', 'object'], true) ? $s['use'] : 'both';
        $special[] = ['code' => $s['code'], 'hint' => $str($s['hint'] ?? ''), 'use' => $use];
    }
    $fields = [];
    $fixed  = ['quote', 'subject', 'relation', 'object'];
    foreach (($spec['fields'] ?? []) as $f) {
        if (!is_array($f) || !$code($f['name'] ?? null)) rp_fail('Campo senza nome valido.');
        if (in_array($f['name'], $fixed, true)) rp_fail("Il campo '{$f['name']}' è fisso, non va fra i campi in più.");
        if (in_array($f['name'], array_column($fields, 'name'), true)) rp_fail("Campo '{$f['name']}' ripetuto.");
        if (($f['type'] ?? '') === 'enum') {
            $vals = array_values(array_filter(array_map('strval', (array)($f['values'] ?? [])), static fn($v) => $v !== ''));
            if (!$vals) rp_fail("Il campo '{$f['name']}' è un elenco senza valori.");
            $fields[] = ['name' => $f['name'], 'type' => 'enum', 'values' => $vals];
        } else {
            $fields[] = ['name' => $f['name'], 'type' => 'string'];
        }
    }
    $readings = [];
    foreach (($spec['readings'] ?? []) as $r) {
        if (!is_array($r) || !preg_match('/^[a-z0-9_]{1,32}$/', (string)($r['code'] ?? ''))) {
            rp_fail('Ogni lettura ha un codice di lettere minuscole, cifre e _.');
        }
        if (in_array($r['code'], array_column($readings, 'code'), true)) rp_fail("Lettura '{$r['code']}' ripetuta.");
        $readings[] = [
            'code'      => $r['code'],
            'title'     => $str($r['title'] ?? $r['code']),
            'question'  => $str($r['question'] ?? ''),
            'active'    => (bool)($r['active'] ?? true),
            'classes'   => $codes($r['classes'] ?? []),
            'relations' => $codes($r['relations'] ?? []),
        ];
    }
    if (!$readings) rp_fail('Il profilo non ha letture.');
    return [
        'format'           => 1,
        'key'              => $str($spec['key'] ?? ''),
        'title'            => $str($spec['title'] ?? ''),
        'rules'            => $str($spec['rules'] ?? ''),
        'transcription'    => $str($spec['transcription'] ?? ''),
        'verification'     => $str($spec['verification'] ?? ''),
        'max_proposals'    => $max,
        'special_classes'  => $special,
        'reader_relations' => $codes($spec['reader_relations'] ?? []),
        'class_hints'      => $hints($spec['class_hints'] ?? []),
        'relation_hints'   => $hints($spec['relation_hints'] ?? []),
        'hints_note'       => $str($spec['hints_note'] ?? ''),
        'fields'           => $fields,
        'readings'         => $readings,
    ];
}

/** JSON compatto come lo scrive Python (separatori senza spazi, Unicode e / non sostituiti). */
function rp_json(array $spec): string {
    foreach (['class_hints', 'relation_hints'] as $k) $spec[$k] = (object)$spec[$k];   // {} e non [] se vuoti
    return json_encode($spec, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
}

/** Prompt e schema di una lettura: stessa logica di prompt_lettura() di lettore.py. */
function rp_build_reading(array $spec, array $r): array {
    $ch = $spec['class_hints']; $rh = $spec['relation_hints'];
    $lc = [];
    foreach ($r['classes'] as $c) $lc[] = "- $c: " . ($ch[$c] ?? '');
    foreach ($spec['special_classes'] as $s) $lc[] = "- {$s['code']}: {$s['hint']}";
    $lr = [];
    foreach ($r['relations'] as $x) $lr[] = "- $x: " . ($rh[$x] ?? '');
    $prompt = "DOMANDA DI QUESTA LETTURA: {$r['question']}\n\nCLASSI AMMESSE\n" . implode("\n", $lc)
            . "\n\nRELAZIONI AMMESSE (soggetto → oggetto)\n" . implode("\n", $lr);

    $subj = $r['classes']; $obj = $r['classes'];
    foreach ($spec['special_classes'] as $s) {
        if ($s['use'] !== 'object')  $subj[] = $s['code'];
        if ($s['use'] !== 'subject') $obj[]  = $s['code'];
    }
    $ent = static fn(array $enum) => [
        'type' => 'object',
        'properties' => ['name' => ['type' => 'string'], 'class' => ['type' => 'string', 'enum' => $enum]],
        'required' => ['name', 'class'],
    ];
    $props = [
        'quote'    => ['type' => 'string'],
        'subject'  => $ent($subj),
        'relation' => ['type' => 'string', 'enum' => $r['relations']],
        'object'   => $ent($obj),
    ];
    foreach ($spec['fields'] as $f) {
        $props[$f['name']] = $f['type'] === 'enum' ? ['type' => 'string', 'enum' => $f['values']] : ['type' => 'string'];
    }
    $schema = [
        'type' => 'object',
        'properties' => ['proposals' => [
            'type' => 'array', 'maxItems' => $spec['max_proposals'],
            'items' => ['type' => 'object', 'properties' => $props, 'required' => array_keys($props)],
        ]],
        'required' => ['proposals'],
    ];
    return ['system' => $spec['rules'], 'prompt' => $prompt, 'schema' => $schema];
}

// ── Azioni ───────────────────────────────────────────────────────────────────

$method = $_SERVER['REQUEST_METHOD'];
$req    = $method === 'POST' ? (json_decode((string)file_get_contents('php://input'), true) ?: []) : $_GET;
$action = (string)($req['action'] ?? '');
$key    = (string)($req['key'] ?? '');

try {
    if ($action === 'profiles') {
        $out = [];
        foreach ($cfgAll as $k => $c) {
            if (!$isName((string)$k)) continue;
            $t = rp_cfg($cfgAll, (string)$k, $isName);
            $row = null;
            try {
                $st = $pdoData->prepare("SELECT version, created_at FROM {$t['versions']} WHERE profile_key = ? ORDER BY version DESC LIMIT 1");
                $st->execute([$k]);
                $row = $st->fetch(PDO::FETCH_ASSOC) ?: null;
            } catch (PDOException $e) {
                error_log('[reading_profile] ' . $e->getMessage());
            }
            $out[] = ['key' => $k, 'title' => $t['title'], 'version' => $row ? (int)$row['version'] : null,
                      'created_at' => $row['created_at'] ?? null];
        }
        rp_ok($out);
    }

    if ($action === 'pdf_models') {
        // Stesso percorso di resolve_model_web_url (ui/modal_tree_obj_tools.php): base/ricerca/WP/sottocartella/file.
        // Solo amministratori, quindi senza filtri di visibilità.
        require __DIR__ . '/db.php';   // → $pdo della piattaforma ($pdoData resta quello dei dati)
        $base = rtrim(str_replace('\\', '/', (string)($_SESSION['paths']['data_path'] ?? '')), '/');
        $rows = $pdo->query("SELECT m.mod_id, m.mod_name, m.mod_filename, r.res_title, w.wp_title,
                                    fr.folder_name AS f_res, fw.folder_name AS f_wp, fs.folder_name AS f_sub
                             FROM models m
                             JOIN workpackages w ON w.wp_id = m.wp_id
                             JOIN researches r   ON r.res_id = w.res_id
                             JOIN folders fr     ON fr.folder_id = r.res_folder_id
                             JOIN folders fw     ON fw.folder_id = w.wp_folder_id
                             JOIN folders fs     ON fs.folder_id = m.mod_folder_id AND fs.folder_parent_id = w.wp_folder_id
                             WHERE LOWER(m.mod_filename) LIKE '%.pdf'
                             ORDER BY r.res_title, w.wp_title, m.mod_name")->fetchAll(PDO::FETCH_ASSOC);
        $seg = static fn($s) => implode('/', array_map('rawurlencode', array_filter(explode('/', str_replace('\\', '/', (string)$s)),
                                        static fn($p) => $p !== '' && $p !== '.' && $p !== '..')));
        $out = [];
        foreach ($rows as $m) {
            $out[] = ['mod_id' => (int)$m['mod_id'], 'name' => (string)$m['mod_name'], 'file' => (string)$m['mod_filename'],
                      'research' => (string)$m['res_title'], 'wp' => (string)$m['wp_title'],
                      'url' => $base . '/' . $seg($m['f_res']) . '/' . $seg($m['f_wp']) . '/' . $seg($m['f_sub']) . '/' . $seg($m['mod_filename'])];
        }
        rp_ok($out);
    }

    if (!$isName($key)) rp_fail('Profilo non indicato.');
    $t = rp_cfg($cfgAll, $key, $isName);

    if ($action === 'versions') {
        $st = $pdoData->prepare("SELECT version, spec_hash, note, created_by, created_at FROM {$t['versions']}
                                 WHERE profile_key = ? ORDER BY version DESC");
        $st->execute([$key]);
        rp_ok($st->fetchAll(PDO::FETCH_ASSOC));
    }

    if ($action === 'load') {
        $v = (int)($req['version'] ?? 0);
        $sql = "SELECT version, spec, spec_hash, note, created_at FROM {$t['versions']} WHERE profile_key = ?"
             . ($v > 0 ? ' AND version = ?' : ' ORDER BY version DESC LIMIT 1');
        $st = $pdoData->prepare($sql);
        $st->execute($v > 0 ? [$key, $v] : [$key]);
        $row = $st->fetch(PDO::FETCH_ASSOC);
        if (!$row) rp_fail('Nessuna versione del profilo.', 404);
        $row['version'] = (int)$row['version'];
        $row['spec'] = json_decode($row['spec'], true);
        rp_ok($row);
    }

    if ($action === 'vocabulary') {
        $classes = $relations = [];
        if ($t['classes']) {
            $classes = $pdoData->query("SELECT code, label_it, label_en, parent_code, definition FROM {$t['classes']} ORDER BY code")
                               ->fetchAll(PDO::FETCH_ASSOC);
        }
        if ($t['relations']) {
            $relations = $pdoData->query("SELECT code, label_it, label_en, domain_class, range_class, definition FROM {$t['relations']} ORDER BY code")
                                 ->fetchAll(PDO::FETCH_ASSOC);
        }
        rp_ok(['classes' => $classes, 'relations' => $relations]);
    }

    if ($action === 'glossary') {
        // Vista con le colonne del foglio di lavoro (gl_v_foglio): la ricerca delle voci nella pagina
        // la fa il browser, con le regole di termini_pagina() di lettore.py.
        if (!$t['glossary']) rp_ok([]);
        $rows = $pdoData->query("SELECT id, voce, varianti, definizione_breve, classe, usa FROM {$t['glossary']}")->fetchAll(PDO::FETCH_ASSOC);
        $out = [];
        foreach ($rows as $r) {
            if (in_array(mb_strtolower(trim((string)$r['usa'])), ['no', 'n', '0', 'false', 'falso'], true)) continue;
            $out[] = ['id' => (string)$r['id'], 'voce' => (string)$r['voce'], 'varianti' => (string)$r['varianti'],
                      'definizione' => (string)$r['definizione_breve'], 'classe' => (string)$r['classe']];
        }
        rp_ok($out);
    }

    if ($method !== 'POST') rp_fail('Metodo non ammesso.', 405);

    if ($action === 'build') {
        $spec = rp_check_spec($req['spec'] ?? null);
        $out = [];
        foreach ($spec['readings'] as $r) $out[$r['code']] = rp_build_reading($spec, $r);
        rp_ok(['readings' => $out, 'transcription' => $spec['transcription'], 'verification' => $spec['verification'],
               'spec_hash' => substr(hash('sha256', rp_json($spec)), 0, 16)]);
    }

    if ($action === 'save') {
        $spec = rp_check_spec($req['spec'] ?? null);
        $spec['key'] = $key;
        $json = rp_json($spec);
        if (strlen($json) > 2_000_000) rp_fail('Profilo troppo grande.');
        $hash = substr(hash('sha256', $json), 0, 16);
        $note = mb_substr(trim((string)($req['note'] ?? '')), 0, 500);
        $base = (int)($req['base_version'] ?? 0);

        $pdoData->beginTransaction();
        $st = $pdoData->prepare("SELECT version, spec_hash FROM {$t['versions']} WHERE profile_key = ? ORDER BY version DESC LIMIT 1 FOR UPDATE");
        $st->execute([$key]);
        $last = $st->fetch(PDO::FETCH_ASSOC) ?: null;
        $lastV = $last ? (int)$last['version'] : 0;
        if ($lastV !== $base) {
            $pdoData->rollBack();
            rp_fail("Nel frattempo è stata salvata la versione $lastV: ricarica il profilo prima di salvare.", 409);
        }
        if ($last && $last['spec_hash'] === $hash) {
            $pdoData->rollBack();
            rp_fail('Nessuna modifica rispetto alla versione ' . $lastV . '.', 409);
        }
        $ins = $pdoData->prepare("INSERT INTO {$t['versions']} (profile_key, version, spec, spec_hash, note, created_by)
                                  VALUES (?, ?, ?, ?, ?, ?)");
        $ins->execute([$key, $lastV + 1, $json, $hash, $note !== '' ? $note : null, $userId]);
        $pdoData->commit();
        rp_ok(['version' => $lastV + 1, 'spec_hash' => $hash]);
    }

    rp_fail('Azione sconosciuta.');
} catch (PDOException $e) {
    if ($pdoData->inTransaction()) $pdoData->rollBack();
    error_log('[reading_profile] ' . $e->getMessage());
    rp_fail('Errore del database (vedi il registro del server).', 500);
}
