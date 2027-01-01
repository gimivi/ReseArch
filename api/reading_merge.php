<?php
// =============================================================================
// api/reading_merge.php — aggiunta di risultati.sqlite (procedura Lettore) al file di lettura
// =============================================================================
// _doc/arch-lettore-procedura.md §6. Le regole stanno in install/sqlite/aggiungi_risultati.sql (le stesse provate
// in Python): fonte aggiornata, esecuzione registrata, pagine sostituite, proposte nuove aggiunte (le presenti restano),
// nelle pagine rilette tolte solo le proposte mai toccate che la lettura non dà più, evidenziazioni delle proposte
// nuove, termini raccolti. Prima una copia di sicurezza automatica del file (sqt_backup, ultime 3).
//   rl_merge($db, $fsLettura, $fsRisultati) → ['backup' => nome, 'fonti' => [chiavi], conteggi per voce]
// Lo usano api/sqlite_grid.php (action merge, «Aggiungi letture da un file…») e, al passo 4, la fine del lavoro.
// =============================================================================
declare(strict_types=1);

require_once __DIR__ . '/sqlite_lib.php';

/**
 * Profilo del file di lettura per la procedura (profilo.json, _doc/arch-lettore-procedura.md §4.1): stessa forma di
 * profilo_da_sqlite() di tools/packages/lettore/procedura.py. Il file deve essere già al formato 3 (sqt_upgrade).
 */
function rl_profile_export(PDO $db): array {
  $meta = $db->query('SELECT key, value FROM meta')->fetchAll(PDO::FETCH_KEY_PAIR) ?: [];
  if (($meta['kind'] ?? '') !== 'lettura') throw new InvalidArgumentException('Il modello indicato come lettura non è un file di lettura.');
  if ((int)($meta['format'] ?? 0) < 3) throw new InvalidArgumentException('Il file di lettura va aggiornato al formato 3: aprilo una volta con l\'App SQT.');
  return [
    'format' => 3, 'meta' => $meta,
    'profile' => $db->query('SELECT key, value FROM profile')->fetchAll(PDO::FETCH_KEY_PAIR) ?: [],
    'classes' => $db->query('SELECT * FROM class ORDER BY sort_order, code')->fetchAll(PDO::FETCH_ASSOC),
    'properties' => $db->query('SELECT * FROM property ORDER BY code')->fetchAll(PDO::FETCH_ASSOC),
    'readings' => $db->query('SELECT * FROM reading ORDER BY sort_order, code')->fetchAll(PDO::FETCH_ASSOC),
  ];
}

/** Voci del glossario (v_glossario) per la procedura: id, voce, varianti, definizione_breve, classe, usa. */
function rl_glossary_export(PDO $db): array {
  $meta = $db->query('SELECT key, value FROM meta')->fetchAll(PDO::FETCH_KEY_PAIR) ?: [];
  if (($meta['kind'] ?? '') !== 'glossario') throw new InvalidArgumentException('Il modello indicato come glossario non è un file di glossario.');
  return $db->query('SELECT * FROM v_glossario')->fetchAll(PDO::FETCH_ASSOC);
}

/** Istruzioni di aggiungi_risultati.sql: [[nome del conteggio, SQL], …]. */
function rl_merge_statements(): array {
  static $out = null;
  if ($out !== null) return $out;
  $sql = @file_get_contents(__DIR__ . '/../install/sqlite/aggiungi_risultati.sql');
  if ($sql === false || $sql === '') throw new RuntimeException('install/sqlite/aggiungi_risultati.sql mancante sul server.');
  $out = [];
  foreach (preg_split('/^;\s*$/m', str_replace("\r\n", "\n", $sql)) as $b) {
    if (!preg_match('/^-- conta:\s*(\w+)/m', $b, $m)) continue;
    $body = trim(implode("\n", array_filter(explode("\n", $b), fn($l) => !str_starts_with(ltrim($l), '--'))));
    if ($body !== '') $out[] = [$m[1], $body];
  }
  return $out;
}

/** È un file di risultati della procedura? (meta.kind = risultati) */
function rl_is_results(PDO $db, string $alias = 'r'): bool {
  try {
    $kind = $db->query("SELECT value FROM $alias.meta WHERE key = 'kind'")->fetchColumn();
    return $kind === 'risultati';
  } catch (Throwable $e) {
    return false;
  }
}

function rl_merge(PDO $db, string $fsLettura, string $fsRisultati): array {
  if (!sqt_is_sqlite($fsRisultati)) throw new InvalidArgumentException('Il file caricato non è un database SQLite.');
  $meta = $db->query('SELECT key, value FROM meta')->fetchAll(PDO::FETCH_KEY_PAIR) ?: [];
  if (($meta['kind'] ?? '') !== 'lettura') throw new InvalidArgumentException('Questo database non è un file di lettura.');
  if ((int)($meta['format'] ?? 0) < 3) throw new InvalidArgumentException('Il file di lettura va prima aggiornato al formato 3 (si aggiorna aprendolo).');
  $stmts = rl_merge_statements();

  $db->exec('ATTACH DATABASE ' . $db->quote($fsRisultati) . ' AS r');
  try {
    if (!rl_is_results($db)) throw new InvalidArgumentException('Il file caricato non contiene risultati di una lettura (meta.kind = risultati).');
    $keys = $db->query('SELECT source_key FROM r.source')->fetchAll(PDO::FETCH_COLUMN);
    if (!$keys) throw new InvalidArgumentException('Il file dei risultati non contiene fonti.');
    $backup = sqt_backup($db, $fsLettura, true);
    $stats = ['backup' => $backup, 'fonti' => $keys];
    $db->exec('BEGIN IMMEDIATE');
    try {
      foreach ($keys as $k) {
        $st = $db->prepare('SELECT pages_read FROM r.run WHERE source_key = ? ORDER BY id DESC LIMIT 1');
        $st->execute([$k]);
        $pages = (string)($st->fetchColumn() ?: '[]');
        foreach ($stmts as [$name, $sql]) {
          $q = $db->prepare($sql);
          if (str_contains($sql, ':k')) $q->bindValue(':k', (string)$k, PDO::PARAM_STR);
          if (str_contains($sql, ':pages')) $q->bindValue(':pages', $pages, PDO::PARAM_STR);
          $q->execute();
          $stats[$name] = ($stats[$name] ?? 0) + $q->rowCount();
        }
      }
      $db->prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('merged_at', ?)")->execute([date('Y-m-d\TH:i:s')]);
      $db->exec('COMMIT');
    } catch (Throwable $e) {
      $db->exec('ROLLBACK');
      throw $e;
    }
  } finally {
    try { $db->exec('DETACH DATABASE r'); } catch (Throwable $e) { /* già staccato */ }
  }
  return $stats;
}
