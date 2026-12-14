-- =============================================================================
-- ReseArch - Server MCP: OAuth per claude.ai, ChatGPT, Gemini - 2026-12-14
-- =============================================================================
-- Da eseguire PRIMA di caricare api/oauth.php, api/oauth_common.php e oauth_consent.php. Si può rieseguire.
-- Documentazione: _doc/arch-mcp.md §5.3
--
--   oauth_clients   client registrati (registrazione dinamica o documento dei metadati del client)
--   oauth_grants    autorizzazioni date dagli utenti (pagina di consenso), con scadenza scelta e revoca
--   oauth_codes     codici monouso del ritorno al client (10 minuti, PKCE)
--   oauth_refresh   token di rinnovo (cambiano a ogni uso; solo l'impronta)
--   ai_user_tokens.grant_id   i token d'accesso rilasciati via OAuth sono righe di ai_user_tokens
--                             legate alla concessione (NULL = token personale creato in account.php)
-- =============================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `oauth_clients` (
  `client_id`          varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `client_secret_hash` char(64) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `client_name`        varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `redirect_uris`      text COLLATE utf8mb4_unicode_ci NOT NULL,          -- JSON
  `auth_method`        varchar(30) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'none',
  `kind`               varchar(10) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'dcr',   -- dcr | cimd
  `created_at`         datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_used_at`       datetime DEFAULT NULL,
  PRIMARY KEY (`client_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `oauth_grants` (
  `grant_id`     int NOT NULL AUTO_INCREMENT,
  `user_id`      int NOT NULL,
  `client_id`    varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `client_name`  varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `provider`     varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',   -- a chi vanno i dati letti
  `scopes`       varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'ai read',
  `redirect_uri` varchar(1000) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `created_at`   datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at`   datetime NOT NULL,
  `last_used_at` datetime DEFAULT NULL,
  `revoked_at`   datetime DEFAULT NULL,
  PRIMARY KEY (`grant_id`),
  KEY `idx_oauth_grants_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `oauth_codes` (
  `code_hash`      char(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `grant_id`       int NOT NULL,
  `client_id`      varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `redirect_uri`   varchar(1000) COLLATE utf8mb4_unicode_ci NOT NULL,
  `code_challenge` varchar(128) COLLATE utf8mb4_unicode_ci NOT NULL,
  `resource`       varchar(500) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `expires_at`     datetime NOT NULL,
  `used_at`        datetime DEFAULT NULL,
  PRIMARY KEY (`code_hash`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `oauth_refresh` (
  `token_hash` char(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `grant_id`   int NOT NULL,
  `expires_at` datetime NOT NULL,
  `used_at`    datetime DEFAULT NULL,
  PRIMARY KEY (`token_hash`),
  KEY `idx_oauth_refresh_grant` (`grant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ai_user_tokens' AND COLUMN_NAME = 'grant_id');
SET @s := IF(@c = 0,
  'ALTER TABLE `ai_user_tokens` ADD COLUMN `grant_id` int DEFAULT NULL AFTER `user_id`, ADD KEY `idx_ai_user_tokens_grant` (`grant_id`)',
  'SELECT 1');
PREPARE q FROM @s; EXECUTE q; DEALLOCATE PREPARE q;
