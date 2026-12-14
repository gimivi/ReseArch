-- =============================================================================
-- ReseArch - Server MCP, prima tappa (lettura) - 2026-12-13
-- =============================================================================
-- Da eseguire PRIMA di caricare api/auth.php, api/mcp.php e il nuovo api/ai_common.php.
-- Si può rieseguire. Documentazione: _doc/arch-mcp.md §5.2 e §6.3
--
--   ai_user_tokens.scopes      ambiti del token: 'ai' (coda AI, come finora), 'read' (API della
--                              piattaforma e server MCP in sola lettura), 'write' (in futuro).
--                              I token esistenti restano 'ai'.
--   ai_user_tokens.expires_at  scadenza facoltativa (NULL = nessuna)
--   fle_node_catalog           schede strutturate dei nodi dei flow, scritte dal nodo
--                              AI/Help/Rebuild (api/ai_help.php prepare): le legge api/mcp.php
-- =============================================================================

SET NAMES utf8mb4;

-- colonne nuove di ai_user_tokens (solo se mancano: MySQL 8 non ha ADD COLUMN IF NOT EXISTS)
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ai_user_tokens' AND COLUMN_NAME = 'scopes');
SET @s := IF(@c = 0,
  "ALTER TABLE `ai_user_tokens` ADD COLUMN `scopes` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'ai' AFTER `hint`",
  'SELECT 1');
PREPARE q FROM @s; EXECUTE q; DEALLOCATE PREPARE q;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ai_user_tokens' AND COLUMN_NAME = 'expires_at');
SET @s := IF(@c = 0,
  'ALTER TABLE `ai_user_tokens` ADD COLUMN `expires_at` datetime DEFAULT NULL AFTER `last_used_at`',
  'SELECT 1');
PREPARE q FROM @s; EXECUTE q; DEALLOCATE PREPARE q;

CREATE TABLE IF NOT EXISTS `fle_node_catalog` (
  `node_type`   varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL,     -- es. TJS/Pick/GetAll
  `title`       varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `family`      varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',   -- tipo senza l'ultima parte
  `descr`       text COLLATE utf8mb4_unicode_ci NOT NULL,
  `card`        mediumtext COLLATE utf8mb4_unicode_ci NOT NULL,        -- JSON: porte, proprietà, widget
  `updated_at`  datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`node_type`),
  KEY `idx_fle_node_catalog_family` (`family`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
