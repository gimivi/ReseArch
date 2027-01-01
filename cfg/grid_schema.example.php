<?php
// cfg/grid_schema.example.php — MODELLO dell'elenco delle tabelle leggibili dall'App MYS.
//
// Copiarlo in cfg/grid_schema.php (escluso da git: ogni installazione ha le sue tabelle)
// e scrivere una voce per ogni tabella dei database dei dati (registro 'databases' di cfg_MYSQL.php).
// Una tabella che non è in questo elenco non si può leggere (api/grid.php risponde 403).
//
// columns:    campi SELECT consentiti ('*' = tutti)
// filterable: campi WHERE  consentiti ('*' = tutti)
// sortable:   campi ORDER  consentiti ('*' = tutti)
// writable:   true  = INSERT / UPDATE / DELETE abilitati
// id:         nome del campo chiave primaria (per UPDATE / DELETE)
// maxLimit:   limite massimo righe per singola query
// db:         (facoltativo) nome LOGICO del database della tabella, dal registro 'databases' di
//             cfg_MYSQL.php (api/db_registry.php), es. "db" => "scaenae". Senza: il database della ricerca
//             del WP in cui si apre il modello ('research_db'). L'utente MySQL deve avere i privilegi
//             anche su quel database.
//
// actions:  (facoltativo) azioni di scrittura ammesse, es. ["update"] (predefinito: tutte)
// editable: (facoltativo) colonne modificabili; le altre in sola lettura (predefinito: columns)
// stamp:    (facoltativo) colonne scritte dal server a ogni insert/update:
//            "user" = id dell'utente, "now" = data e ora. Esempio:
//            "stamp" => ["reviewed_by" => "user", "reviewed_at" => "now"],
//
// Il modello MYS indica la tabella in mod_spec.table.

return [

  // Esempio
  "Esempio_Luoghi" => [
    "id"         => "id",
    "columns"    => ["id", "Nome", "Citta", "Anno", "Latitudine", "Longitudine"],
    "filterable" => ["Nome", "Citta", "Anno"],
    "sortable"   => ["id", "Nome", "Anno"],
    "maxLimit"   => 1000,
    "writable"   => false,
  ],

  // Esempio con database indicato per nome logico (registro 'databases' di cfg_MYSQL.php) e correzioni ammesse
  "Esempio_Schede" => [
    "db"         => "scaenae",
    "id"         => "id",
    "columns"    => ["*"],
    "filterable" => ["*"],
    "sortable"   => ["*"],
    "maxLimit"   => 5000,
    "writable"   => true,
    "actions"    => ["update"],
    "editable"   => ["nome", "nota"],
    "stamp"      => ["corretto_da" => "user", "corretto_il" => "now"],
  ],

];
