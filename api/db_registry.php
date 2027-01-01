<?php
// =============================================================================
// api/db_registry.php — registro dei database dei dati delle ricerche (2026-12-29)
// =============================================================================
// I nomi fisici dei database (es. Sql380631_2) stanno SOLO in cfg/cfg_MYSQL.php:
//
//   'databases'   => ['scaenae' => 'Sql380631_2', 'ricerche' => 'Sql380631_3', 'hyspace' => 'Sql380631_5'],
//   'research_db' => [16 => 'scaenae', 15 => 'ricerche', 14 => 'ricerche'],
//
// Tutti gli altri file di configurazione (grid_schema, pdf_highlights_schema, reading_profiles, mcp_data)
// usano il NOME LOGICO ("db" => "scaenae") o niente: senza nome vale il database della ricerca del WP.
// Così su un'altra installazione (QNAP…) si cambia solo cfg_MYSQL.php.
// Stesso server e stesso utente MySQL della piattaforma: l'utente deve avere i privilegi su questi database.
// =============================================================================
declare(strict_types=1);

/** cfg/cfg_MYSQL.php (una sola lettura per richiesta). */
function ra_db_cfg(): array {
  static $cfg = null;
  if ($cfg === null) $cfg = require __DIR__ . '/../cfg/cfg_MYSQL.php';
  return $cfg;
}

/** Nome fisico del database con quel nome logico; eccezione se non è nel registro. */
function ra_db_physical(string $code): string {
  $name = (string)(ra_db_cfg()['databases'][$code] ?? '');
  if ($name === '' || !preg_match('/^[A-Za-z0-9_]{1,64}$/', $name))
    throw new RuntimeException("Database '$code' non configurato in cfg_MYSQL.php ('databases').");
  return $name;
}

/** Nome logico del database di una ricerca, o null se la ricerca non ne ha uno. */
function ra_db_of_research(int $resId): ?string {
  $c = ra_db_cfg()['research_db'][$resId] ?? null;
  return is_string($c) && $c !== '' ? $c : null;
}

/** Nome logico del database della ricerca di un WP (letto dal database della piattaforma), o null. */
function ra_db_of_wp(PDO $pdoMain, int $wpId): ?string {
  $st = $pdoMain->prepare('SELECT res_id FROM workpackages WHERE wp_id = ? LIMIT 1');
  $st->execute([$wpId]);
  $res = $st->fetchColumn();
  return $res === false ? null : ra_db_of_research((int)$res);
}

/** Connessione a un database del registro (nome logico), una per richiesta. */
function ra_db_pdo(string $code, bool $emulatePrepares = false): PDO {
  static $pool = [];
  $key = $code . ($emulatePrepares ? ':e' : '');
  if (isset($pool[$key])) return $pool[$key];
  $db = ra_db_cfg();
  return $pool[$key] = new PDO(
    sprintf('mysql:host=%s;port=%d;dbname=%s;charset=%s', $db['host'], (int)$db['port'], ra_db_physical($code), $db['charset']),
    $db['user'], $db['pass'],
    [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
     PDO::ATTR_EMULATE_PREPARES => $emulatePrepares]);
}

/** Tutti i nomi fisici noti alla configurazione (piattaforma e registro), in minuscolo. */
function ra_db_all_physical(): array {
  $db = ra_db_cfg();
  $out = [];
  if (!empty($db['db_main'])) $out[] = strtolower((string)$db['db_main']);
  foreach ((array)($db['databases'] ?? []) as $n) if (is_string($n) && $n !== '') $out[] = strtolower($n);
  return array_values(array_unique($out));
}
