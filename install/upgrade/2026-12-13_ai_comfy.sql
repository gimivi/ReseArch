-- =============================================================================
-- ReseArch - Flussi ComfyUI nella coda del server AI - 2026-12-13
-- =============================================================================
-- Da eseguire PRIMA di caricare i nuovi api/ai_common.php, api/ai_jobs.php, api/ai_flows.php,
-- api/ai_file.php. Si può rieseguire. Documentazione: _doc/arch-server-ai-spark.md §15
--
--   ai_flows  flussi ComfyUI forniti da ReseArch (pubblicati con ReseArch Publish e caricati
--             dall'amministratore in AI tools): solo questi si eseguono nella coda (kind 'comfy')
--   ai_files  file dei lavori: immagini di ingresso (tenute fino alla fine del lavoro) e risultati
--             (tenuti 7 giorni, con un'e-mail 2 giorni prima della scadenza)
-- =============================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `ai_flows` (
  `flow_id`     int NOT NULL AUTO_INCREMENT,
  `name`        varchar(80)  COLLATE utf8mb4_unicode_ci NOT NULL,          -- nome di ReseArch Publish
  `description` varchar(1000) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `prompt`      mediumtext   COLLATE utf8mb4_unicode_ci NOT NULL,          -- formato API, senza Publish
  `inputs`      text         COLLATE utf8mb4_unicode_ci NOT NULL,          -- JSON [{key, kind, node}]
  `outputs`     text         COLLATE utf8mb4_unicode_ci NOT NULL,          -- JSON [{key, kind, node}]
  `requires`    text         COLLATE utf8mb4_unicode_ci NOT NULL,          -- JSON {nodes:[…], files:[…]}
  `version`     int          NOT NULL DEFAULT 1,                           -- +1 a ogni nuovo caricamento
  `enabled`     tinyint(1)   NOT NULL DEFAULT 1,
  `updated_by`  int          DEFAULT NULL,
  `updated_at`  datetime     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`flow_id`),
  UNIQUE KEY `uq_ai_flows_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_files` (
  `file_id`    int NOT NULL AUTO_INCREMENT,
  `token`      char(32)     COLLATE utf8mb4_unicode_ci NOT NULL,           -- nell'URL di download
  `user_id`    int          NOT NULL,
  `job_id`     int          DEFAULT NULL,
  `role`       varchar(8)   COLLATE utf8mb4_unicode_ci NOT NULL,           -- input | output
  `out_key`    varchar(80)  COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '', -- key del flusso
  `kind`       varchar(16)  COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '', -- image, model, depth
  `name`       varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL,           -- nome con estensione
  `path`       varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,           -- relativo a files_dir
  `size`       bigint       NOT NULL DEFAULT 0,
  `complete`   tinyint(1)   NOT NULL DEFAULT 0,                            -- caricato per intero
  `created_at` datetime     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at` datetime     NOT NULL,
  `warned_at`  datetime     DEFAULT NULL,                                  -- e-mail di scadenza mandata
  PRIMARY KEY (`file_id`),
  UNIQUE KEY `uq_ai_files_token` (`token`),
  KEY `idx_ai_files_job` (`job_id`),
  KEY `idx_ai_files_user` (`user_id`),
  KEY `idx_ai_files_expires` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
