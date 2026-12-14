-- =============================================================================
-- ReseArch - Token personali per i programmi che usano il server AI - 2026-12-12
-- =============================================================================
-- Da eseguire PRIMA di caricare api/ai_tokens.php e il nuovo api/ai_common.php. Si può rieseguire.
-- Documentazione: _doc/arch-server-ai-spark.md §13
--
--   ai_user_tokens  token di un utente per programmi (es. lettore.py): danno accesso SOLO alla
--                   coda AI (api/ai_jobs.php, api/stream/ai_job.php), con l'abilitazione ai_server
--                   dell'utente. Si conserva solo l'impronta SHA-256: il token si vede una volta.
-- =============================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `ai_user_tokens` (
  `token_id`     int NOT NULL AUTO_INCREMENT,
  `user_id`      int NOT NULL,
  `name`         varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `token_sha256` char(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `hint`         varchar(12) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',   -- ultimi caratteri, per riconoscerlo
  `created_at`   datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_used_at` datetime DEFAULT NULL,
  `revoked_at`   datetime DEFAULT NULL,
  PRIMARY KEY (`token_id`),
  UNIQUE KEY `uq_ai_user_tokens_sha` (`token_sha256`),
  KEY `idx_ai_user_tokens_user` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
