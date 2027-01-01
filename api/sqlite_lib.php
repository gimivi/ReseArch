<?php
// =============================================================================
// api/sqlite_lib.php — file SQLite che sono modelli di un oggetto (App SQT, letture delle fonti)
// =============================================================================
// _doc/module-sqt-sqlite.md §4. Solo funzioni, nessuna risposta HTTP: le usano api/sqlite_grid.php e, più avanti,
// l'aggiunta delle proposte di una procedura e i comandi del file.
//   sqt_model_file($pdo, $modId, $wpId)  → ['fs', 'name', 'url', 'res_id'] del file del modello (del WP), o null
//   sqt_open($fs)                        → PDO con foreign_keys, WAL e attesa sui blocchi (5 s)
//   sqt_schema($db)                      → tabelle e viste visibili, con colonne, chiave e che cosa si può scrivere
//   sqt_qi($name)                        → nome SQL fra virgolette doppie (solo per nomi già presi dallo schema)
//   sqt_upgrade($db)                     → porta i file di lettura di formato 1 al formato 2 (viste modificabili)
//   sqt_new_file($fs, $type)             → crea un database nuovo: lettura, glossario (dai file di partenza) o vuoto
//   sqt_backup($db, $fs, $auto)          → copia di sicurezza datata accanto al file (le automatiche: ultime 3)
// Il percorso su disco lo risolve il server (cartelle di ricerca, WP e modello), mai il browser.
// =============================================================================
declare(strict_types=1);

const SQT_EXT = ['sqlite', 'sqlite3', 'db'];

/** File del modello sul disco (deve essere del WP $wpId e avere un'estensione SQLite). */
function sqt_model_file(PDO $pdo, int $modId, int $wpId): ?array {
  $f = sqt_model_path($pdo, $modId, $wpId);
  if (!$f || !in_array(strtolower(pathinfo($f['name'], PATHINFO_EXTENSION)), SQT_EXT, true)) return null;
  return $f;
}

/** File di un modello qualunque del WP $wpId sul disco (anche il PDF di una fonte): ['fs', 'name', 'url', 'res_id', 'mod_name']. */
function sqt_model_path(PDO $pdo, int $modId, int $wpId): ?array {
  $st = $pdo->prepare("SELECT m.mod_id, m.mod_name, m.mod_filename, w.res_id, rf.folder_name AS rf, wf.folder_name AS wf, sf.folder_name AS sf
                       FROM models m
                       JOIN workpackages w ON w.wp_id = m.wp_id
                       JOIN researches r   ON r.res_id = w.res_id
                       JOIN folders rf ON rf.folder_id = r.res_folder_id
                       JOIN folders wf ON wf.folder_id = w.wp_folder_id
                       JOIN folders sf ON sf.folder_id = m.mod_folder_id
                       WHERE m.mod_id = ? AND m.wp_id = ?");
  $st->execute([$modId, $wpId]);
  $r = $st->fetch(PDO::FETCH_ASSOC);
  if (!$r) return null;
  // senza sessione (richieste del worker, fine di un lavoro della coda): cfg/cfg_ini.php, come api/auth.php
  $paths = $_SESSION['paths'] ?? null;
  if (!is_array($paths)) {
    $f = __DIR__ . '/../cfg/cfg_ini.php';
    $paths = is_file($f) ? (require $f) : [];
  }
  $dataPath = (string)($paths['data_path'] ?? '');
  if ($dataPath === '') return null;
  $rel = array_values(array_filter(explode('/', str_replace('\\', '/', ltrim((string)$r['mod_filename'], '/'))), 'strlen'));
  $segs = array_merge([(string)$r['rf'], (string)$r['wf'], (string)$r['sf']], $rel);
  foreach ($segs as $s) if ($s === '' || preg_match('#[\\\\/]|^\.+$#', $s)) return null;
  $name = (string)end($segs);
  $fs = rtrim((string)$_SERVER['DOCUMENT_ROOT'], '\\/') . $dataPath . DIRECTORY_SEPARATOR . implode(DIRECTORY_SEPARATOR, $segs);
  return ['fs' => $fs, 'name' => $name, 'res_id' => (int)$r['res_id'], 'mod_name' => (string)$r['mod_name'],
          'url' => rtrim($dataPath, '/') . '/' . implode('/', array_map('rawurlencode', $segs))];
}

/** È davvero un file SQLite? (intestazione «SQLite format 3\0») */
function sqt_is_sqlite(string $fs): bool {
  $h = @fopen($fs, 'rb');
  if (!$h) return false;
  $head = fread($h, 16);
  fclose($h);
  return $head === "SQLite format 3\0";
}

function sqt_open(string $fs): PDO {
  $db = new PDO('sqlite:' . $fs, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 5]);
  $db->exec('PRAGMA foreign_keys = ON');
  $db->exec('PRAGMA busy_timeout = 5000');
  $db->exec('PRAGMA journal_mode = WAL');
  return $db;
}

function sqt_qi(string $name): string {
  return '"' . str_replace('"', '""', $name) . '"';
}

/** Tabelle interne: mai mostrate né scritte (SQLite, tabelle ombra della ricerca nel testo). */
function sqt_hidden(string $name, array $fts): bool {
  if (str_starts_with($name, 'sqlite_')) return true;
  foreach ($fts as $f) if ($name === $f || str_starts_with($name, $f . '_')) return true;
  return false;
}

/**
 * Schema del file: [nome => ['name', 'type' (table|view), 'columns' [{name, type, pk, notnull}], 'pk',
 * 'actions' [insert, update, delete], 'editable' [colonne], 'fts' (tabella FTS5 collegata o null)]].
 * Tabelle: tutte le azioni, colonne modificabili tutte tranne la chiave. Viste: solo ciò che i trigger INSTEAD OF
 * permettono; colonne modificabili quelle che il trigger di UPDATE usa (new.<colonna>). meta: sola lettura.
 */
function sqt_schema(PDO $db): array {
  $objs = $db->query("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('table','view','trigger') ORDER BY name")
             ->fetchAll(PDO::FETCH_ASSOC);
  $fts = [];
  foreach ($objs as $o) {
    if ($o['type'] === 'table' && preg_match('/CREATE\s+VIRTUAL\s+TABLE\s+\S+\s+USING\s+fts[345]/i', (string)$o['sql'])) $fts[] = $o['name'];
  }
  $out = [];
  foreach ($objs as $o) {
    if (!in_array($o['type'], ['table', 'view'], true) || sqt_hidden($o['name'], $fts)) continue;
    $name = (string)$o['name'];
    $cols = [];
    foreach ($db->query('PRAGMA table_info(' . sqt_qi($name) . ')')->fetchAll(PDO::FETCH_ASSOC) as $c) {
      $cols[] = ['name' => (string)$c['name'], 'type' => (string)$c['type'], 'pk' => (int)$c['pk'], 'notnull' => (int)$c['notnull']];
    }
    $names = array_column($cols, 'name');
    $pks = array_values(array_filter($cols, fn($c) => $c['pk'] > 0));
    $isTable = $o['type'] === 'table';
    $pk = count($pks) === 1 ? $pks[0]['name'] : (in_array('id', $names, true) ? 'id' : ($isTable ? 'rowid' : ($names[0] ?? 'id')));
    $actions = []; $editable = [];
    if ($isTable && $name !== 'meta') {
      $actions = ['insert', 'update', 'delete'];
      $editable = array_values(array_filter($names, fn($c) => $c !== $pk));
    } elseif (!$isTable) {
      foreach ($objs as $t) {
        if ($t['type'] !== 'trigger' || $t['tbl_name'] !== $name) continue;
        if (!preg_match('/INSTEAD\s+OF\s+(INSERT|UPDATE|DELETE)/i', (string)$t['sql'], $m)) continue;
        $actions[] = strtolower($m[1]);
        if (strtoupper($m[1]) === 'UPDATE' && preg_match_all('/\bnew\s*\.\s*"?([A-Za-z_][A-Za-z0-9_]*)"?/i', (string)$t['sql'], $mm)) {
          foreach ($mm[1] as $c) if (in_array($c, $names, true) && $c !== $pk && !in_array($c, $editable, true)) $editable[] = $c;
        }
      }
      $actions = array_values(array_unique($actions));
    }
    $out[$name] = ['name' => $name, 'type' => $o['type'], 'columns' => $cols, 'pk' => $pk,
                   'actions' => $actions, 'editable' => $editable,
                   'fts' => ($isTable && in_array($name . '_fts', $fts, true)) ? $name . '_fts' : null];
  }
  return $out;
}

/** Contenuto della tabella meta (chiave → valore), se c'è. */
function sqt_meta(PDO $db, array $schema): array {
  if (!isset($schema['meta'])) return [];
  try {
    return $db->query('SELECT key, value FROM meta')->fetchAll(PDO::FETCH_KEY_PAIR) ?: [];
  } catch (Throwable $e) {
    return [];
  }
}

/**
 * Aggiorna il formato dei file conosciuti (meta.kind, meta.format), un passo alla volta, ciascuno in una
 * transazione. Restituisce il formato raggiunto, o null se non c'era niente da fare.
 *   lettura 1 → 2: viste ricreate da install/sqlite/lettura_viste.sql (trigger INSTEAD OF UPDATE); tabelle uguali.
 *   lettura 2 → 3: tabella profile con il profilo standard (install/sqlite/profilo_standard.sql, generato da
 *                  crea_file_vuoti.py); le chiavi già presenti restano (INSERT OR IGNORE).
 * Lo chiama api/sqlite_grid.php solo per chi può modificare il modello: chi legge vede il file com'è.
 */
const SQT_UPGRADES = [
  'lettura' => [
    '1' => ['to' => '2', 'file' => 'lettura_viste.sql', 'drop_views' => ['v_proposte', 'v_schede', 'v_termini']],
    '2' => ['to' => '3', 'file' => 'profilo_standard.sql', 'drop_views' => []],
  ],
];

function sqt_upgrade(PDO $db): ?string {
  try {
    $meta = $db->query('SELECT key, value FROM meta')->fetchAll(PDO::FETCH_KEY_PAIR) ?: [];
  } catch (Throwable $e) {
    return null;                                   // non è un file della piattaforma: niente da aggiornare
  }
  $steps = SQT_UPGRADES[(string)($meta['kind'] ?? '')] ?? [];
  $fmt = (string)($meta['format'] ?? '');
  $done = null;
  while (isset($steps[$fmt])) {
    $st = $steps[$fmt];
    $sql = @file_get_contents(__DIR__ . '/../install/sqlite/' . $st['file']);
    if ($sql === false || $sql === '') throw new RuntimeException("install/sqlite/{$st['file']} mancante sul server.");
    $db->beginTransaction();
    try {
      foreach ($st['drop_views'] as $v) $db->exec('DROP VIEW IF EXISTS ' . sqt_qi($v));
      $db->exec($sql);
      $db->prepare("UPDATE meta SET value = ? WHERE key = 'format'")->execute([$st['to']]);
      $db->prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('upgraded_at', ?)")->execute([date('Y-m-d\TH:i:s')]);
      $db->commit();
    } catch (Throwable $e) {
      $db->rollBack();
      throw $e;
    }
    $fmt = $done = $st['to'];
  }
  return $done;
}

/**
 * Tipi di database nuovo (finestra Modelli, menu del pannello SQT): file di partenza in install/sqlite/
 * (crea_file_vuoti.py) e mod_spec del modello. «vuoto» = solo la tabella meta: le tabelle si aggiungono con un
 * programma esterno (DB Browser for SQLite, DBeaver) e poi si ricarica il file.
 */
const SQT_NEW_TYPES = [
  'lettura'   => ['file' => 'lettura_vuoto.sqlite',
                  'spec' => ['table' => 'v_proposte', 'pageSize' => 50, 'limit' => 2000,
                             'searchFields' => ['soggetto', 'oggetto', 'citazione'],
                             'stamp' => ['v_proposte' => ['rivisto_da_id' => 'user', 'rivisto_da' => 'user_name', 'rivisto_il' => 'now']]]],
  'glossario' => ['file' => 'glossario_vuoto.sqlite', 'spec' => ['table' => 'v_glossario', 'pageSize' => 50, 'limit' => 2000]],
  'vuoto'     => ['file' => null, 'spec' => ['pageSize' => 50, 'limit' => 2000]],
];

/** Crea il file $fs (che non deve esistere) del tipo $type; restituisce il mod_spec del modello. */
function sqt_new_file(string $fs, string $type): array {
  if (!isset(SQT_NEW_TYPES[$type])) throw new InvalidArgumentException("Tipo di database sconosciuto: $type");
  if (file_exists($fs)) throw new RuntimeException('Esiste già un file con questo nome nella cartella.');
  $def = SQT_NEW_TYPES[$type];
  $now = date('Y-m-d\TH:i:s');
  if ($def['file'] !== null) {
    $src = __DIR__ . '/../install/sqlite/' . $def['file'];
    if (!is_file($src)) throw new RuntimeException("install/sqlite/{$def['file']} mancante sul server.");
    if (!@copy($src, $fs)) throw new RuntimeException('Copia del file di partenza non riuscita (permessi della cartella?).');
  }
  try {
    $db = sqt_open($fs);
    if ($def['file'] === null) {
      $db->exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
      $db->prepare("INSERT INTO meta (key, value) VALUES ('format', '1'), ('kind', 'altro')")->execute();
    }
    $db->prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('created_at', ?)")->execute([$now]);
    $db = null;
  } catch (Throwable $e) {
    @unlink($fs);
    throw $e;
  }
  return $def['spec'];
}

/**
 * Copia di sicurezza accanto al file: <nome>_copia_AAAA-MM-GG_hhmmss.<est> (a comando) o <nome>_auto_… (prima di
 * un'aggiunta da una procedura; si tengono le ultime 3 automatiche). VACUUM INTO dà una copia coerente, con quanto
 * sta ancora nel file -wal. Restituisce il nome del file creato.
 */
function sqt_backup(PDO $db, string $fs, bool $auto = false): string {
  $dir = dirname($fs);
  $ext = pathinfo($fs, PATHINFO_EXTENSION);
  $base = pathinfo($fs, PATHINFO_FILENAME);
  $tag = $auto ? '_auto_' : '_copia_';
  $name = $base . $tag . date('Y-m-d_His') . '.' . $ext;
  $dest = $dir . DIRECTORY_SEPARATOR . $name;
  if (file_exists($dest)) throw new RuntimeException('Una copia con lo stesso nome esiste già: riprova fra un secondo.');
  $db->exec('VACUUM INTO ' . $db->quote($dest));
  if ($auto) {
    $old = glob($dir . DIRECTORY_SEPARATOR . $base . '_auto_*.' . $ext) ?: [];
    sort($old);                                     // nomi datati: in ordine di tempo
    foreach (array_slice($old, 0, max(0, count($old) - 3)) as $f) @unlink($f);
  }
  return $name;
}

