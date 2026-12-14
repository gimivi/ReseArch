-- =============================================================================
-- ReseArch - Server MCP: l'assistente lavora nella dashboard dell'utente - 2026-12-13
-- =============================================================================
-- Da eseguire PRIMA di caricare api/mcp_live.php e il nuovo api/mcp.php. Si può rieseguire.
-- Documentazione: _doc/arch-mcp.md §9
--
--   mcp_live_sessions  una dashboard con l'interruttore «Assistente collegato» acceso
--                      (una per utente; chiusa allo spegnimento o dopo 20 s senza notizie)
--   mcp_live_commands  comandi dell'assistente (api/mcp.php) per quella dashboard e loro esito
-- =============================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `mcp_live_sessions` (
  `live_id`    int NOT NULL AUTO_INCREMENT,
  `user_id`    int NOT NULL,
  `wp_id`      int NOT NULL,
  `page_key`   char(32) COLLATE utf8mb4_unicode_ci NOT NULL,      -- segreto della pagina (non del token)
  `panels`     text COLLATE utf8mb4_unicode_ci DEFAULT NULL,      -- ultimo elenco dei pannelli mandato dalla pagina
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_seen`  datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `closed_at`  datetime DEFAULT NULL,
  PRIMARY KEY (`live_id`),
  KEY `idx_mcp_live_user` (`user_id`, `closed_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `mcp_live_commands` (
  `cmd_id`     int NOT NULL AUTO_INCREMENT,
  `live_id`    int NOT NULL,
  `user_id`    int NOT NULL,
  `command`    varchar(40) COLLATE utf8mb4_unicode_ci NOT NULL,   -- open_dashboard | open_object | test_flow | report
  `payload`    text COLLATE utf8mb4_unicode_ci NOT NULL,
  `status`     varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending',   -- pending | taken | done | error | expired
  `result`     mediumtext COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `taken_at`   datetime DEFAULT NULL,
  `done_at`    datetime DEFAULT NULL,
  PRIMARY KEY (`cmd_id`),
  KEY `idx_mcp_live_cmd` (`live_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
