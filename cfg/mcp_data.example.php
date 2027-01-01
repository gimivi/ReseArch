<?php
// cfg/mcp_data.example.php — accesso dell'assistente (MCP) al database dei dati: strumenti data_query e data_execute
// (api/mcp_data.php, _doc/arch-mcp.md §25). Copiare in cfg/mcp_data.php (escluso da git) e scegliere gli utenti.
// Il database è quello della ricerca del WP indicato dallo strumento (registro di cfg_MYSQL.php: research_db).
// Senza cfg/mcp_data.php gli strumenti non esistono.
return [
  'users'         => [3],        // users.id ammessi (es. l'utente dell'assistente); i token restano quelli di api/ai_tokens.php
  'max_rows'      => 2000,       // righe massime restituite da data_query
  'timeout_ms'    => 10000,      // tempo massimo di una lettura (MySQL 8: MAX_EXECUTION_TIME)
  'max_sql_bytes' => 60000,      // testo massimo di data_execute (al massimo 60000: attende in mcp_live_commands.payload)
];
