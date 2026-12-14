-- =============================================================================
-- ReseArch - Server AI condiviso: coda di lavori, lavoratori, registro - 2026-12-11
-- =============================================================================
-- Da eseguire sul database esistente PRIMA di caricare api/ai_jobs.php e api/stream/ai_job.php.
-- Si può rieseguire (CREATE TABLE IF NOT EXISTS). Documentazione: _doc/arch-server-ai-spark.md
--
--   ai_jobs     coda dei lavori: il browser li crea, i lavoratori (Spark, server 1080 Ti…) li
--               prendono con connessioni in uscita, scrivono il testo parziale e il risultato
--   ai_workers  ultimo contatto di ogni lavoratore e cosa sa fare (classi, tipi, modelli)
--   ai_calls    onere computazionale di ogni lavoro concluso (token, durate); l'esistenza della
--               chiamata va anche in activity_log
--
-- L'abilitazione «Server AI» è un permesso di profilo (cap_grants kind='perm', ref='ai_server'):
-- nessuna tabella nuova, si assegna dalla modale Profili.
-- =============================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `ai_jobs` (
  `job_id`        int NOT NULL AUTO_INCREMENT,
  `user_id`       int NOT NULL,
  `job_class`     varchar(16)  COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'realtime',  -- realtime | batch
  `kind`          varchar(32)  COLLATE utf8mb4_unicode_ci NOT NULL,                     -- chat, generate, embed, …
  `model`         varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `params`        mediumtext   COLLATE utf8mb4_unicode_ci NOT NULL,                     -- JSON
  `status`        varchar(16)  COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'queued',    -- queued|running|done|error|cancelled
  `progress`      tinyint unsigned NOT NULL DEFAULT 0,                                  -- 0-100 (lavori lunghi)
  `partial`       mediumtext   COLLATE utf8mb4_unicode_ci DEFAULT NULL,                 -- testo della risposta finora (cresce soltanto)
  `partial_think` mediumtext   COLLATE utf8mb4_unicode_ci DEFAULT NULL,                 -- ragionamento finora (modelli con thinking)
  `result`        mediumtext   COLLATE utf8mb4_unicode_ci DEFAULT NULL,                 -- JSON finale
  `message`       varchar(1000) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',         -- stato leggibile o errore
  `worker`        varchar(64)  COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `attempts`      tinyint unsigned NOT NULL DEFAULT 0,                                  -- prese in carico (ripresa dopo un lavoratore caduto)
  `created_at`    datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `started_at`    datetime(3) DEFAULT NULL,
  `heartbeat_at`  datetime(3) DEFAULT NULL,
  `finished_at`   datetime(3) DEFAULT NULL,
  PRIMARY KEY (`job_id`),
  KEY `idx_ai_jobs_queue` (`status`, `job_class`, `job_id`),
  KEY `idx_ai_jobs_user` (`user_id`, `job_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_workers` (
  `worker`        varchar(64)  COLLATE utf8mb4_unicode_ci NOT NULL,
  `classes`       varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',   -- es. "realtime,batch"
  `kinds`         varchar(500) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',   -- es. "chat,generate"
  `models`        text         COLLATE utf8mb4_unicode_ci,                      -- JSON: [ {name, size, …} ]
  `info`          text         COLLATE utf8mb4_unicode_ci,                      -- JSON: versione, macchina…
  `last_seen_at`  datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`worker`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_calls` (
  `call_id`            int NOT NULL AUTO_INCREMENT,
  `job_id`             int NOT NULL,
  `user_id`            int NOT NULL,
  `worker`             varchar(64)  COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `job_class`          varchar(16)  COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `kind`               varchar(32)  COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `model`              varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `outcome`            varchar(16)  COLLATE utf8mb4_unicode_ci NOT NULL,          -- done | error | cancelled
  `prompt_tokens`      int DEFAULT NULL,
  `prompt_cached`      int DEFAULT NULL,
  `output_tokens`      int DEFAULT NULL,
  `queue_ms`           int DEFAULT NULL,      -- dalla creazione alla presa in carico
  `load_ms`            int DEFAULT NULL,      -- caricamento del modello in memoria
  `prompt_ms`          int DEFAULT NULL,      -- lettura del prompt
  `gen_ms`             int DEFAULT NULL,      -- generazione
  `total_ms`           int DEFAULT NULL,      -- sul lavoratore, dalla presa in carico alla fine
  `detail`             text COLLATE utf8mb4_unicode_ci,   -- JSON con altre misure del lavoratore
  `created_at`         datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`call_id`),
  KEY `idx_ai_calls_user` (`user_id`, `created_at`),
  KEY `idx_ai_calls_model` (`model`, `created_at`),
  KEY `idx_ai_calls_job` (`job_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
