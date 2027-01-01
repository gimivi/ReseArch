<?php
// cfg/reading_profiles.example.php → copiare in cfg/reading_profiles.php (escluso da git)
// Profili di lettura delle fonti (prova 2026-12-23, _doc/arch-letture-fonti.md).
//
// Ogni chiave è un profilo. Il database viene solo dalla configurazione del server, mai dal browser.
// db:        nome LOGICO del database dei dati (registro 'databases' di cfg_MYSQL.php, api/db_registry.php);
//            stesso server e stesso utente MySQL della piattaforma
// versions:  tabella delle versioni del profilo (SQL: _doc/Scaenae/sql/12_profilo_lettura.sql)
// classes:   tabella o vista del vocabolario, classi, con le colonne
//            code, label_it, label_en, parent_code, definition
// relations: tabella o vista del vocabolario, relazioni, con le colonne
//            code, label_it, label_en, domain_class, range_class, definition
// glossary:  vista del glossario con le colonne del foglio di lavoro id, voce, varianti,
//            definizione_breve, classe, usa (SCAENAE: gl_v_foglio, 06_glossario_schema.sql)
// Una ricerca senza ontologia può omettere classes e relations: il vocabolario è allora
// solo quello scritto nei suggerimenti del profilo.

return [

  "scaenae" => [
    "title"     => "SCAENAE – teatro barocco",
    "db"        => "scaenae",   // nome logico (registro 'databases' di cfg_MYSQL.php)
    "versions"  => "rl_profile_version",
    "classes"   => "bt_class",
    "relations" => "bt_property",
    "glossary"  => "gl_v_foglio",
  ],

];
