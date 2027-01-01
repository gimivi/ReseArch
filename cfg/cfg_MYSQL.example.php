<?php
// cfg/cfg_MYSQL.example.php — MODELLO della connessione MySQL.
// Copiarlo in cfg/cfg_MYSQL.php (escluso da git: contiene la password) e compilarlo.
// Utente MySQL con i soli privilegi SELECT/INSERT/UPDATE/DELETE (install/03_ReseArch_Users.sql).
return [
    'host'       => 'localhost',
    'port'       => 3306,
    'db_main'    => 'ReseArch',   // database della piattaforma (install/01-05)
    // Registro dei database dei dati (api/db_registry.php): nome logico → nome fisico. Gli altri file di
    // configurazione (grid_schema, pdf_highlights_schema, reading_profiles, mcp_data) usano SOLO il nome logico.
    'databases'  => [
        // 'scaenae'  => 'nome_database_scaenae',
        // 'hyspace'  => 'nome_database_hyspace',   // HySpace (api/hys_common.php)
    ],
    // Ricerca (researches.res_id) → nome logico del suo database dei dati (griglie MYS senza "db", strumenti MCP sui dati)
    'research_db' => [
        // 16 => 'scaenae',
    ],
    'user'       => '',
    'pass'       => '',
    'charset'    => 'utf8mb4',
];
