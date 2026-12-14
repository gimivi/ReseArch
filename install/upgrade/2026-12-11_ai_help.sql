-- =============================================================================
-- ReseArch - Aiuto sulla piattaforma con il server AI (RAG sulle guide) - 2026-12-11
-- =============================================================================
-- Da eseguire PRIMA di caricare api/ai_help.php. Si può rieseguire.
-- Documentazione: _doc/arch-server-ai-spark.md §12
--
--   ai_help_builds  una costruzione dell'indice (modello di incorporazione, stato, numero di passi)
--   ai_help_chunks  i passi delle guide (help-*.html) con il loro vettore (float32, little-endian)
--
-- Contiene solo il testo delle guide, già leggibile dagli utenti: nessun dato personale.
-- =============================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `ai_help_builds` (
  `build_id`     int NOT NULL AUTO_INCREMENT,
  `embed_model`  varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL,
  `dims`         int DEFAULT NULL,
  `status`       varchar(16)  COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'building',   -- building | ready | replaced
  `pages`        int NOT NULL DEFAULT 0,
  `chunks`       int NOT NULL DEFAULT 0,
  `created_by`   int NOT NULL,
  `created_at`   datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `finished_at`  datetime DEFAULT NULL,
  PRIMARY KEY (`build_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_help_chunks` (
  `chunk_id`   int NOT NULL AUTO_INCREMENT,
  `build_id`   int NOT NULL,
  `mod_id`     int NOT NULL,
  `file`       varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,      -- help-ui-TJS.html
  `page_key`   varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL,      -- help-ui-TJS (senza lingua)
  `lang`       varchar(8)   COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'it',
  `page_title` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `section`    varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `anchor`     varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `url`        varchar(1000) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `body`       text COLLATE utf8mb4_unicode_ci NOT NULL,
  `embedding`  mediumblob DEFAULT NULL,
  PRIMARY KEY (`chunk_id`),
  KEY `idx_ai_help_chunks_build` (`build_id`, `chunk_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
