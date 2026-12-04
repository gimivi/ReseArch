<?php
// cfg/pdf_highlights_schema.example.php
// Modello: copiare in cfg/pdf_highlights_schema.php (escluso da git) e adattare.
// Tabelle di annotazione PDF per ricerca (2026-12-01).
//
// Il modello PDF sceglie le sue tabelle con la chiave "highlights" del mod_spec,
// es. {"highlights": "ricerca"}. Qui la chiave diventa database e tabelle.
// Il nome del database viene solo da questo file, mai dal browser.
// Senza chiave (o con una chiave assente da qui) si usano le tabelle di base
// della piattaforma: pdf_highlights e pdf_highlights_type.
//
// db:     database (stesso server e stesso utente MySQL della piattaforma,
//         con i privilegi anche su questo database)
// table:  tabella delle annotazioni (stesse colonne di pdf_highlights)
// types:  tabella dei tipi (stesse colonne di pdf_highlights_type)
//
// SQL per creare le tabelle di una ricerca: _doc/sql-da-eseguire/pdf_highlights_ricerca_modello.sql

return [

  // Esempio: annotazioni delle fonti di una ricerca, anche quelle caricate da letture automatiche
  "ricerca" => [
    "db"    => "nome_database_ricerca",
    "table" => "pdf_highlights",
    "types" => "pdf_highlights_type",
  ],

];
