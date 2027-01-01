<?php
// =============================================================================
// api/mcp_data.php — accesso dell'assistente al database dei dati (strumenti MCP data_query, data_execute)
// =============================================================================
// _doc/arch-mcp.md §25. Incluso da api/mcp.php (lettura) e da api/mcp_live.php (scrittura confermata).
//
//  - Chi: solo gli utenti elencati in cfg/mcp_data.php (escluso da git; modello cfg/mcp_data.example.php).
//    Senza il file gli strumenti non esistono.
//  - Dove: il database della ricerca del WP indicato (wp_id, visibile all'utente): registro di cfg_MYSQL.php
//    (api/db_registry.php: research_db → databases). Mai quello della piattaforma né di altre ricerche.
//  - Lettura (data_query): UNA istruzione SELECT / WITH / SHOW / DESCRIBE / EXPLAIN, in una transazione
//    READ ONLY (il server rifiuta qualunque scrittura), con un tempo massimo e un tetto di righe.
//  - Scrittura (data_execute): il testo SQL resta sul server (mcp_live_commands); la pagina dell'utente,
//    con l'interruttore «Assistente collegato» acceso, lo mostra per intero e lo esegue SOLO se l'utente
//    preme «Esegui». Le istruzioni girano una alla volta, in una transazione (le istruzioni DDL, come
//    CREATE VIEW, la chiudono da sole: lo si dice nel resoconto).
// =============================================================================
declare(strict_types=1);
require_once __DIR__ . '/db_registry.php';

/** Configurazione (cfg/mcp_data.php) o null se l'accesso ai dati non è attivo. */
function mcp_data_cfg(): ?array {
  static $cfg = false;
  if ($cfg === false) {
    $f = __DIR__ . '/../cfg/mcp_data.php';
    $c = is_file($f) ? require $f : null;
    $cfg = is_array($c) ? $c + ['users' => [], 'max_rows' => 2000, 'timeout_ms' => 10000, 'max_sql_bytes' => 60000] : null;
  }
  return $cfg;
}

/** L'utente può usare gli strumenti sui dati? */
function mcp_data_allowed(int $uid): bool {
  $c = mcp_data_cfg();
  return $c !== null && in_array($uid, array_map('intval', (array)$c['users']), true);
}

/** Connessione al database (nome logico del registro). */
function mcp_data_pdo(string $code): PDO {
  return ra_db_pdo($code, true);
}

/**
 * Divide un testo SQL in istruzioni, rispettando stringhe ('…', "…"), nomi (`…`) e commenti (-- , #, /* … *\/).
 * Restituisce le istruzioni senza il ';' finale e senza i commenti fuori dalle stringhe.
 */
function mcp_data_split(string $sql): array {
  $out = []; $cur = ''; $n = strlen($sql); $i = 0;
  while ($i < $n) {
    $c = $sql[$i];
    if ($c === "'" || $c === '"' || $c === '`') {                  // stringa o nome fra apici
      $j = $i + 1;
      while ($j < $n) {
        if ($sql[$j] === '\\' && $c !== '`') { $j += 2; continue; }
        if ($sql[$j] === $c) { if ($j + 1 < $n && $sql[$j + 1] === $c) { $j += 2; continue; } break; }
        $j++;
      }
      $cur .= substr($sql, $i, $j - $i + 1); $i = $j + 1; continue;
    }
    if ($c === '#' || (substr($sql, $i, 2) === '--' && ($i + 2 >= $n || ctype_space($sql[$i + 2])))) {   // commento di riga
      $j = strpos($sql, "\n", $i); $i = $j === false ? $n : $j; continue;
    }
    if ($c === '/' && ($sql[$i + 1] ?? '') === '*') {
      $j = strpos($sql, '*/', $i + 2); $i = $j === false ? $n : $j + 2; $cur .= ' '; continue;
    }
    if ($c === ';') { if (trim($cur) !== '') $out[] = trim($cur); $cur = ''; $i++; continue; }
    $cur .= $c; $i++;
  }
  if (trim($cur) !== '') $out[] = trim($cur);
  return $out;
}

/** Testo senza il contenuto delle stringhe ('…', "…"): per cercare parole chiave e nomi. */
function mcp_data_plain(string $s): string {
  return preg_replace(["/'(?:[^'\\\\]|\\\\.|'')*'/s", '/"(?:[^"\\\\]|\\\\.|"")*"/s'], "''", $s);
}

/**
 * Rifiuta un'istruzione che nomina un altro database (es. quello della piattaforma, con utenti e password):
 * nessuna parola del testo, fuori dalle stringhe, può essere il nome di un database diverso da quello dei dati
 * (information_schema è ammesso: descrive le tabelle, non contiene dati).
 */
function mcp_data_check_dbs(PDO $pdo, string $plain): void {
  static $others = null, $mine = '';
  if ($others === null) {
    $mine = strtolower((string)$pdo->query('SELECT DATABASE()')->fetchColumn());
    // gli altri database della configurazione (piattaforma, altre ricerche, HySpace) e quelli di sistema; più,
    // se il server lo permette (sugli hosting condivisi spesso no), quelli che MySQL mostra
    $others = array_fill_keys(ra_db_all_physical(), true);
    foreach (['mysql', 'performance_schema', 'sys'] as $d) $others[$d] = true;
    try {
      foreach ($pdo->query('SHOW DATABASES')->fetchAll(PDO::FETCH_COLUMN) as $d) $others[strtolower((string)$d)] = true;
    } catch (Throwable $e) { /* SHOW DATABASES non permesso: bastano i nomi della configurazione */ }
    unset($others[$mine], $others['information_schema']);
  }
  if (preg_match_all('/`([^`]+)`|\b([A-Za-z_][A-Za-z0-9_$]*)\b/', $plain, $m, PREG_SET_ORDER))
    foreach ($m as $x) {
      $w = strtolower(($x[1] ?? '') !== '' ? $x[1] : ($x[2] ?? ''));
      // nomi del tipo SqlNNN_N diversi da quello dei dati: altri database dello stesso hosting
      if ($w !== '' && (isset($others[$w]) || (preg_match('/^sql\d+_\d+$/', $w) && $w !== $mine)))
        throw new InvalidArgumentException("statement names another database ($w): only the research data database is allowed");
    }
}

/** Controlla che il testo sia UNA istruzione di sola lettura; la restituisce pulita. */
function mcp_data_read_sql(string $sql): string {
  $st = mcp_data_split($sql);
  if (count($st) !== 1) throw new InvalidArgumentException('data_query takes exactly one statement (found ' . count($st) . ')');
  $s = $st[0];
  if (!preg_match('/^\s*(SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN)\b/i', $s))
    throw new InvalidArgumentException('data_query is read-only: SELECT, WITH, SHOW, DESCRIBE or EXPLAIN only (use data_execute to change data)');
  // fuori dalle stringhe: niente scritture su file, variabili, blocchi o attese
  $plain = mcp_data_plain($s);
  if (preg_match('/\bINTO\s+(OUTFILE|DUMPFILE|@)|\bFOR\s+UPDATE\b|\bLOCK\s+IN\s+SHARE\b|\b(SLEEP|BENCHMARK|GET_LOCK|LOAD_FILE)\s*\(/i', $plain))
    throw new InvalidArgumentException('data_query: INTO, FOR UPDATE, locks, SLEEP/BENCHMARK and LOAD_FILE are not allowed');
  return $s;
}

/** Esegue una lettura e restituisce colonne e righe (al massimo $maxRows; testi lunghi tagliati). */
function mcp_data_query(string $code, string $sql, int $maxRows): array {
  $c = mcp_data_cfg();
  $s = mcp_data_read_sql($sql);
  $maxRows = max(1, min($maxRows, (int)$c['max_rows']));
  $pdo = mcp_data_pdo($code);
  mcp_data_check_dbs($pdo, mcp_data_plain($s));
  try { $pdo->exec('SET SESSION MAX_EXECUTION_TIME = ' . max(1000, (int)$c['timeout_ms'])); } catch (Throwable $e) { /* non MySQL 8 */ }
  $pdo->exec('START TRANSACTION READ ONLY');
  try {
    $t0 = microtime(true);
    $q = $pdo->query($s);
    $rows = []; $more = false;
    while (($r = $q->fetch(PDO::FETCH_ASSOC)) !== false) {
      if (count($rows) >= $maxRows) { $more = true; break; }
      foreach ($r as $k => $v) if (is_string($v) && mb_strlen($v) > 2000) $r[$k] = mb_substr($v, 0, 2000) . '…';
      $rows[] = $r;
    }
    $cols = [];
    for ($i = 0; $i < $q->columnCount(); $i++) $cols[] = $q->getColumnMeta($i)['name'] ?? ('col' . $i);
    $q->closeCursor();
  } finally {
    $pdo->exec('ROLLBACK');
  }
  return ['columns' => $cols, 'rows' => $rows, 'row_count' => count($rows), 'truncated' => $more,
          'ms' => (int)round((microtime(true) - $t0) * 1000)];
}

/** Controlli sul testo da scrivere (prima di metterlo in attesa di conferma). */
function mcp_data_write_sql(string $code, string $sql, ?PDO $pdo = null): array {
  $c = mcp_data_cfg();
  // il testo aspetta la conferma in mcp_live_commands.payload (TEXT, 64 KB): i caricamenti grandi restano file SQL
  $max = min((int)$c['max_sql_bytes'], 60000);
  if (strlen($sql) > $max) throw new InvalidArgumentException("SQL too long (max $max bytes): split it, or give the user an SQL file for phpMyAdmin");
  $st = mcp_data_split($sql);
  if (!$st) throw new InvalidArgumentException('no SQL statement');
  $pdo ??= mcp_data_pdo($code);
  foreach ($st as $s) {
    $plain = mcp_data_plain($s);
    if (preg_match('/^\s*(USE|GRANT|REVOKE|CREATE\s+USER|DROP\s+USER|ALTER\s+USER|SET\s+PASSWORD|DROP\s+DATABASE|CREATE\s+DATABASE|LOAD\s+DATA|SHUTDOWN|KILL)\b/i', $plain)
        || preg_match('/\bINTO\s+(OUTFILE|DUMPFILE)\b/i', $plain))
      throw new InvalidArgumentException('statement not allowed: ' . mb_substr($s, 0, 80));
    mcp_data_check_dbs($pdo, $plain);
  }
  return $st;
}

/** Esegue le istruzioni confermate dall'utente, una alla volta; si ferma al primo errore. */
function mcp_data_execute(string $code, string $sql): array {
  $pdo = mcp_data_pdo($code);
  $st = mcp_data_write_sql($code, $sql, $pdo);
  $done = []; $ddl = false;
  $pdo->beginTransaction();
  try {
    foreach ($st as $i => $s) {
      $n = $pdo->exec($s);
      if (preg_match('/^\s*(CREATE|ALTER|DROP|RENAME|TRUNCATE)\b/i', $s)) $ddl = true;
      $done[] = ['n' => $i + 1, 'statement' => mb_substr(preg_replace('/\s+/', ' ', $s), 0, 120), 'rows' => (int)$n];
    }
    if ($pdo->inTransaction()) $pdo->commit();
  } catch (Throwable $e) {
    $rolled = false;
    if ($pdo->inTransaction()) { $pdo->rollBack(); $rolled = true; }
    return ['ok' => false, 'error' => $e->getMessage(), 'failed_at' => count($done) + 1, 'statements' => count($st),
            'done' => $done, 'rolled_back' => $rolled,
            'note' => $rolled ? 'nothing was changed' : 'DDL statements commit on their own: the statements before the error stay'];
  }
  return ['ok' => true, 'statements' => count($st), 'rows' => array_sum(array_column($done, 'rows')), 'done' => array_slice($done, 0, 50),
          'note' => $ddl ? 'contains DDL (committed on its own)' : ''];
}
