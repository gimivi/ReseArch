-- =============================================================================
-- ReseArch - 01 - Creazione struttura database (tabelle vuote)
-- =============================================================================
-- Origine: struttura del database in produzione (phpMyAdmin 5.2.3, MySQL 8.0),
-- 2026-11-14, senza le tabelle di uso specifico dei progetti.
-- Requisiti: MySQL 8.x (o MariaDB >= 10.5), charset utf8mb4.
--
-- Prima di importare: creare il database (o usare quello assegnato dal provider,
-- es. Sql123456_1 su hosting condiviso) e SELEZIONARLO in phpMyAdmin.
-- Lo script non crea né seleziona database.
-- Il nome usato deve coincidere con 'db_main' in cfg/cfg_MYSQL.php.
--
-- Le tabelle di dati dei singoli progetti (App MYS, cfg 'db_data') vanno in un
-- database separato: non fanno parte dell'installazione della piattaforma.
--
-- Dopo questo script: 02_ReseArch_Append_App.sql (dati iniziali),
-- 03_ReseArch_Users.sql (utente MySQL dell'app + amministratore) e
-- 04_ReseArch_Templates.sql (template dei mod_spec).
-- =============================================================================

SET SQL_MODE = "NO_AUTO_VALUE_ON_ZERO";
START TRANSACTION;
SET time_zone = "+00:00";


/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!40101 SET NAMES utf8mb4 */;

-- --------------------------------------------------------

--
-- Struttura della tabella `a11y_feedback`
--

CREATE TABLE `a11y_feedback` (
  `fb_id` int UNSIGNED NOT NULL,
  `fb_created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `fb_user_id` int DEFAULT NULL,
  `fb_name` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `fb_email` varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `fb_page` varchar(500) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `fb_message` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `fb_lang` varchar(5) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `fb_status` enum('new','done') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'new'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `activity_log`
--

CREATE TABLE `activity_log` (
  `id` bigint UNSIGNED NOT NULL,
  `user_id` int NOT NULL,
  `action` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `entity_type` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `entity_id` int DEFAULT NULL,
  `entity_name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `detail` json DEFAULT NULL,
  `ip` varchar(45) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `app`
--

CREATE TABLE `app` (
  `app_id` int NOT NULL,
  `app_cod` varchar(3) COLLATE utf8mb4_unicode_ci NOT NULL,
  `app_title` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `app_description` varchar(1000) COLLATE utf8mb4_unicode_ci NOT NULL,
  `app_access` enum('all','granted','admin') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'all',
  `app_status` enum('active','beta','hidden') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'active',
  `app_sort` int NOT NULL DEFAULT '0'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `authors_flows`
--

CREATE TABLE `authors_flows` (
  `flow_id` int NOT NULL,
  `auth_id` int NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `authors_models`
--

CREATE TABLE `authors_models` (
  `mod_id` int NOT NULL,
  `auth_id` int NOT NULL,
  `auth_role` char(1) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'A',
  `auth_ord` smallint UNSIGNED NOT NULL DEFAULT '0'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `authors_objects`
--

CREATE TABLE `authors_objects` (
  `obj_id` int NOT NULL,
  `auth_id` int NOT NULL,
  `auth_role` char(1) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'A',
  `auth_ord` smallint UNSIGNED NOT NULL DEFAULT '0'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `cap_grants`
--

CREATE TABLE `cap_grants` (
  `profile_id` int NOT NULL,
  `kind` enum('app','template_level','perm') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `ref` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `cap_profiles`
--

CREATE TABLE `cap_profiles` (
  `profile_id` int NOT NULL,
  `profile_name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `profile_desc` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `is_default` tinyint(1) NOT NULL DEFAULT '0',
  `ai_batch_parallel` smallint DEFAULT NULL,   -- limiti del server AI (NULL = cfg_ai_workers.php)
  `ai_max_active` smallint DEFAULT NULL,
  `ai_max_batch` int DEFAULT NULL,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `csp_reports`
--

CREATE TABLE `csp_reports` (
  `csp_id` int NOT NULL,
  `directive` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `blocked` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `page` varchar(190) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `hits` int NOT NULL DEFAULT '1',
  `sample` varchar(1000) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `first_seen` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_seen` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `drawings_osd_pjs`
--

CREATE TABLE `drawings_osd_pjs` (
  `dwg_id` int NOT NULL,
  `mod_id` int NOT NULL,
  `dwg_name` varchar(50) COLLATE utf8mb4_unicode_ci NOT NULL,
  `dwg_description` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `dwg_version` varchar(30) COLLATE utf8mb4_unicode_ci NOT NULL,
  `dwg_author_id` int NOT NULL,
  `dwg_time_first` datetime NOT NULL,
  `dwg_time_last` datetime NOT NULL,
  `dwg_sce_json` json NOT NULL,
  `dwg_show` int NOT NULL DEFAULT '1',
  `dwg_share` int NOT NULL DEFAULT '1',
  `dwg_delete` int NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `email_verification_tokens`
--

CREATE TABLE `email_verification_tokens` (
  `id` int NOT NULL,
  `user_id` int NOT NULL,
  `token` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `expires_at` datetime NOT NULL,
  `used_at` datetime DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `events`
--

CREATE TABLE `events` (
  `id` bigint UNSIGNED NOT NULL,
  `created_at` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `res_id` int DEFAULT NULL,
  `wp_id` int NOT NULL,
  `topic` varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL,
  `source` varchar(80) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `payload` json NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `fle_library_nodes`
--

CREATE TABLE `fle_library_nodes` (
  `lib_id` int NOT NULL,
  `lib_category` varchar(60) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `lib_name` varchar(60) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `lib_version` int NOT NULL DEFAULT '1',
  `lib_desc` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `lib_inputs` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `lib_outputs` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `lib_code` mediumtext CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `lib_status` enum('approved','retired') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'approved',
  `source_flow_id` int DEFAULT NULL,
  `approved_by` int NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `flows`
--

CREATE TABLE `flows` (
  `flow_id` int NOT NULL,
  `flow_wp` int NOT NULL,
  `flow_type` enum('object','dashboard') COLLATE utf8mb4_unicode_ci NOT NULL,
  `flow_role` enum('behavior','config') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'behavior',
  `flow_name` varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'Nuovo flusso',
  `flow_description` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `flow_fle` json DEFAULT NULL,
  `flow_fle_published` json DEFAULT NULL,
  `flow_hash_published` char(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `flow_review` enum('none','pending','approved') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'none',
  `flow_show` tinyint NOT NULL DEFAULT '1',
  `flow_share` tinyint NOT NULL DEFAULT '1',
  `flow_edit` tinyint(1) NOT NULL DEFAULT '1',
  `author_id` int DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

-- --------------------------------------------------------

--
-- Struttura della tabella `flow_validations`
--

CREATE TABLE `flow_validations` (
  `val_id` int NOT NULL,
  `flow_id` int NOT NULL,
  `flow_hash` char(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `flow_fle` json NOT NULL,
  `validated_by` int NOT NULL,
  `validated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `note` varchar(500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `revoked_at` datetime DEFAULT NULL,
  `revoked_by` int DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `folders`
--

CREATE TABLE `folders` (
  `folder_id` int NOT NULL,
  `folder_name` varchar(30) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `folder_description` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `creator_id` int NOT NULL,
  `folder_parent_id` int DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `guest_access_log`
--

CREATE TABLE `guest_access_log` (
  `ga_id` bigint UNSIGNED NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `provider` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL,
  `subject` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `display_name` varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `email` varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `ip` varchar(45) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `event` varchar(32) COLLATE utf8mb4_unicode_ci NOT NULL,
  `ref_id` int DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `json_template`
--

CREATE TABLE `json_template` (
  `template_id` int NOT NULL,
  `template_name` varchar(30) COLLATE utf8mb4_unicode_ci NOT NULL,
  `template_description` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `template_help` varchar(1500) COLLATE utf8mb4_unicode_ci NOT NULL,
  `template_json` json NOT NULL,
  `template_extension` varchar(60) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `models`
--

CREATE TABLE `models` (
  `mod_id` int NOT NULL,
  `wp_id` int NOT NULL,
  `mod_folder_id` int NOT NULL,
  `mod_name` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `mod_description` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `mod_filename` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `mod_spec` json NOT NULL,
  `mod_show` tinyint NOT NULL DEFAULT '0',
  `mod_share` tinyint NOT NULL DEFAULT '0'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `mod_spec_templates`
--

CREATE TABLE `mod_spec_templates` (
  `tpl_id` int NOT NULL,
  `app_cod` varchar(3) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `tpl_name` varchar(190) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `tpl_level` enum('base','advanced') CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'base',
  `tpl_help` text CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `tpl_spec` json NOT NULL,
  `tpl_sort` int NOT NULL DEFAULT '0',
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `objects`
--

CREATE TABLE `objects` (
  `obj_id` int NOT NULL,
  `wp_id` int NOT NULL,
  `obj_name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `obj_description` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `obj_type_A` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `obj_type_B` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `obj_order` int NOT NULL DEFAULT '0',
  `obj_app` varchar(3) COLLATE utf8mb4_unicode_ci NOT NULL,
  `obj_show` tinyint NOT NULL DEFAULT '0',
  `obj_share` tinyint DEFAULT '0'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `object_flows_connections`
--

CREATE TABLE `object_flows_connections` (
  `id` int NOT NULL,
  `flow_id` int NOT NULL,
  `flow_type` enum('object','dashboard') COLLATE utf8mb4_unicode_ci NOT NULL,
  `target_id` int NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `object_models_connections`
--

CREATE TABLE `object_models_connections` (
  `id` int NOT NULL,
  `obj_id` int NOT NULL,
  `mod_id` int NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `password_reset_tokens`
--

CREATE TABLE `password_reset_tokens` (
  `prt_id` int NOT NULL,
  `user_id` int NOT NULL,
  `token_hash` char(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `expires_at` datetime NOT NULL,
  `used_at` datetime DEFAULT NULL,
  `request_ip` varchar(45) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `remote_pairings` (abbinamento cellulare ↔ pannello con QR code,
-- righe di pochi minuti: _doc/arch-iot-dispositivi.md §13)
--

CREATE TABLE `remote_pairings` (
  `rp_id` int NOT NULL AUTO_INCREMENT,
  `token_hash` char(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_key` varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL,
  `label` varchar(200) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `mode` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'model',
  `offer` mediumtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `answer` mediumtext COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `taken_at` datetime DEFAULT NULL,
  `expires_at` datetime NOT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`rp_id`),
  UNIQUE KEY `uq_remote_pairings_token` (`token_hash`),
  KEY `idx_remote_pairings_expires` (`expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Server AI condiviso: coda di lavori, lavoratori, registro dell'onere computazionale
-- (install/upgrade/2026-12-11_ai_server.sql, _doc/arch-server-ai-spark.md)
--

CREATE TABLE `ai_jobs` (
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
  `workers_ok`    varchar(1000) COLLATE utf8mb4_unicode_ci DEFAULT NULL,                -- vincoli di chi lancia sulle macchine (elenco); NULL = qualunque (2026-12-30)
  `attempts`      tinyint unsigned NOT NULL DEFAULT 0,                                  -- prese in carico (ripresa dopo un lavoratore caduto)
  `created_at`    datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `started_at`    datetime(3) DEFAULT NULL,
  `heartbeat_at`  datetime(3) DEFAULT NULL,
  `finished_at`   datetime(3) DEFAULT NULL,
  `group_id`      int DEFAULT NULL,                                                     -- gruppo di lotti (ai_job_groups), NULL = lavoro singolo (2026-12-31)
  `lot`           int DEFAULT NULL,                                                     -- numero del lotto nel gruppo, da 1
  PRIMARY KEY (`job_id`),
  KEY `idx_ai_jobs_queue` (`status`, `job_class`, `job_id`),
  KEY `idx_ai_jobs_user` (`user_id`, `job_id`),
  KEY `idx_ai_jobs_group` (`group_id`, `lot`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- Procedure divise in lotti: un gruppo di lavori, uno per lotto; a fine gruppo i CSV d'uscita si uniscono
-- (install/upgrade/2026-12-31_ai_lotti.sql, _doc/arch-server-ai-spark.md §6)
--

CREATE TABLE `ai_job_groups` (
  `group_id`       int          NOT NULL AUTO_INCREMENT,
  `user_id`        int          NOT NULL,
  `model`          varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL,                    -- proc:<procedura>
  `total`          int          NOT NULL,                                               -- lotti
  `rows_total`     int          NOT NULL DEFAULT 0,                                     -- righe del file diviso
  `out_key`        varchar(80)  COLLATE utf8mb4_unicode_ci NOT NULL,                    -- uscita da unire (chiave del manifesto)
  `out_name`       varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL,                    -- nome del file unito
  `result_file_id` int          DEFAULT NULL,                                           -- file unito (ai_files), a lotti finiti
  `merged_lots`    int          NOT NULL DEFAULT 0,                                     -- lotti riusciti nel file unito
  `status`         enum('running','done','partial','cancelled') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'running',
  `message`        varchar(1000) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `created_at`     datetime(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `finished_at`    datetime(3)  DEFAULT NULL,
  PRIMARY KEY (`group_id`),
  KEY `idx_ai_groups_user` (`user_id`, `group_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ai_workers` (
  `worker`        varchar(64)  COLLATE utf8mb4_unicode_ci NOT NULL,
  `classes`       varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',   -- es. "realtime,batch"
  `kinds`         varchar(500) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',   -- es. "chat,generate"
  `models`        text         COLLATE utf8mb4_unicode_ci,                      -- JSON: [ {name, size, …} ]
  `info`          text         COLLATE utf8mb4_unicode_ci,                      -- JSON: versione, macchina…
  `last_seen_at`  datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`worker`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- Macchine del server AI: proprietario, pausa, comandi da remoto, disponibilità offerte
-- (install/upgrade/2026-12-30_ai_macchine.sql, _ai_pausa_macchina.sql, _ai_offerte.sql, _ai_offerte_stato.sql;
--  _doc/arch-server-ai-spark.md §4-6). Solo il proprietario comanda la sua macchina; l'amministratore vede lo stato.
--

CREATE TABLE `ai_machines` (
  `worker`         varchar(64)  COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'nome del lavoratore (cfg_ai_workers.php)',
  `owner_user_id`  int          DEFAULT NULL COMMENT 'chi presta la macchina: solo lui la comanda',
  `note`           varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at`     timestamp    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     timestamp    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `paused`         tinyint(1)   NOT NULL DEFAULT 0 COMMENT '1 = non prende lavori nuovi',
  `paused_at`      datetime(3)  DEFAULT NULL,
  `paused_by`      int          DEFAULT NULL,
  PRIMARY KEY (`worker`),
  KEY `idx_ai_machines_owner` (`owner_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Macchine del server AI e loro proprietario';

CREATE TABLE `ai_machine_cmds` (
  `cmd_id`       int          NOT NULL AUTO_INCREMENT,
  `worker`       varchar(64)  COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id`      int          NOT NULL COMMENT 'chi ha dato il comando',
  `cmd`          varchar(32)  COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'elenco chiuso, nessuna shell (ollama_pull, ollama_rm, update, restart, log…)',
  `args`         text         COLLATE utf8mb4_unicode_ci COMMENT 'JSON',
  `status`       enum('queued','running','done','error','expired','cancelled') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'queued',
  `progress`     tinyint      DEFAULT NULL COMMENT '0-100, se noto',
  `message`      varchar(1000) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `result`       mediumtext   COLLATE utf8mb4_unicode_ci COMMENT 'JSON (es. righe del registro)',
  `created_at`   datetime(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `expires_at`   datetime(3)  NOT NULL COMMENT 'non preso entro questa ora → expired',
  `taken_at`     datetime(3)  DEFAULT NULL,
  `updated_at`   datetime(3)  DEFAULT NULL,
  `finished_at`  datetime(3)  DEFAULT NULL,
  PRIMARY KEY (`cmd_id`),
  KEY `idx_ai_cmds_worker` (`worker`, `status`),
  KEY `idx_ai_cmds_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Comandi da remoto alle macchine del server AI';

-- Procedure (kind proc) e flussi ComfyUI (kind comfy) che il proprietario offre sulla sua macchina:
-- scope owner (scope_id 0) · wp (wp_id) · research (res_id) · platform (0). Vale solo con active = 1 e suspended = 0.
CREATE TABLE `ai_machine_offers` (
  `offer_id`   int          NOT NULL AUTO_INCREMENT,
  `worker`     varchar(64)  COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind`       enum('proc','comfy') COLLATE utf8mb4_unicode_ci NOT NULL,
  `name`       varchar(80)  COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope`      enum('owner','wp','research','platform') COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope_id`   int          NOT NULL DEFAULT 0,
  `active`     tinyint(1)   NOT NULL DEFAULT 1 COMMENT 'icona del tipo accesa',
  `suspended`  tinyint(1)   NOT NULL DEFAULT 0 COMMENT 'interruttore della riga spento',
  `created_by` int          NOT NULL,
  `created_at` datetime(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`offer_id`),
  UNIQUE KEY `uq_ai_offer` (`worker`, `kind`, `name`, `scope`, `scope_id`),
  KEY `idx_ai_offer_name` (`kind`, `name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ai_calls` (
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

--
-- Aiuto sulla piattaforma: indice delle guide per il server AI (install/upgrade/2026-12-11_ai_help.sql)
--

CREATE TABLE `ai_help_builds` (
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

CREATE TABLE `ai_help_chunks` (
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

-- Token personali per i programmi che usano il server AI (solo impronta SHA-256)
CREATE TABLE `ai_user_tokens` (
  `token_id`     int NOT NULL AUTO_INCREMENT,
  `user_id`      int NOT NULL,
  `grant_id`     int DEFAULT NULL,                                    -- concessione OAuth (NULL = token personale)
  `name`         varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `token_sha256` char(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `hint`         varchar(12) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `scopes`       varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'ai',   -- ai | read | write (arch-mcp.md §5.2)
  `created_at`   datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_used_at` datetime DEFAULT NULL,
  `expires_at`   datetime DEFAULT NULL,
  `revoked_at`   datetime DEFAULT NULL,
  PRIMARY KEY (`token_id`),
  UNIQUE KEY `uq_ai_user_tokens_sha` (`token_sha256`),
  KEY `idx_ai_user_tokens_user` (`user_id`),
  KEY `idx_ai_user_tokens_grant` (`grant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Server MCP: l'assistente nella dashboard dell'utente (_doc/arch-mcp.md §9)
CREATE TABLE `mcp_live_sessions` (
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

CREATE TABLE `mcp_live_commands` (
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

-- OAuth per i client MCP (claude.ai, ChatGPT, Gemini…): _doc/arch-mcp.md §5.3
CREATE TABLE `oauth_clients` (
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

CREATE TABLE `oauth_grants` (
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

CREATE TABLE `oauth_codes` (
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

CREATE TABLE `oauth_refresh` (
  `token_hash` char(64) COLLATE utf8mb4_unicode_ci NOT NULL,
  `grant_id`   int NOT NULL,
  `expires_at` datetime NOT NULL,
  `used_at`    datetime DEFAULT NULL,
  PRIMARY KEY (`token_hash`),
  KEY `idx_oauth_refresh_grant` (`grant_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Schede dei nodi dei flow per il server MCP (scritte da AI/Help/Rebuild; _doc/arch-mcp.md §6.3)
CREATE TABLE `fle_node_catalog` (
  `node_type`   varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL,
  `title`       varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `family`      varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `descr`       text COLLATE utf8mb4_unicode_ci NOT NULL,
  `card`        mediumtext COLLATE utf8mb4_unicode_ci NOT NULL,
  `updated_at`  datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`node_type`),
  KEY `idx_fle_node_catalog_family` (`family`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Flussi ComfyUI forniti da ReseArch e file dei lavori della coda AI (_doc/arch-server-ai-spark.md §5)
CREATE TABLE `ai_flows` (
  `flow_id`     int NOT NULL AUTO_INCREMENT,
  `name`        varchar(80)  COLLATE utf8mb4_unicode_ci NOT NULL,          -- nome di ReseArch Publish
  `description` varchar(1000) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `prompt`      mediumtext   COLLATE utf8mb4_unicode_ci NOT NULL,          -- formato API, senza Publish
  `inputs`      text         COLLATE utf8mb4_unicode_ci NOT NULL,          -- JSON [{key, kind, node}]
  `outputs`     text         COLLATE utf8mb4_unicode_ci NOT NULL,          -- JSON [{key, kind, node}]
  `requires`    text         COLLATE utf8mb4_unicode_ci NOT NULL,          -- JSON {nodes:[…], files:[…]}
  `env`         mediumtext   COLLATE utf8mb4_unicode_ci DEFAULT NULL,      -- JSON da ReseArch Publish: {comfyui, core, packs, files}
  `workflow`    mediumtext   COLLATE utf8mb4_unicode_ci DEFAULT NULL,      -- workflow da aprire in ComfyUI (formato UI)
  `sources`     text         COLLATE utf8mb4_unicode_ci DEFAULT NULL,      -- JSON {file: URL di download} dall'amministratore
  `version`     int          NOT NULL DEFAULT 1,                           -- +1 a ogni nuovo caricamento
  `enabled`     tinyint(1)   NOT NULL DEFAULT 1,
  `updated_by`  int          DEFAULT NULL,
  `updated_at`  datetime     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`flow_id`),
  UNIQUE KEY `uq_ai_flows_name` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE `ai_files` (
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

-- --------------------------------------------------------

--
-- Struttura della tabella `pdf_highlights`
--

CREATE TABLE `pdf_highlights` (
  `hl_id` int NOT NULL,
  `mod_id` int NOT NULL,
  `hlt_id` int NOT NULL,
  `hl_text` text COLLATE utf8mb4_unicode_ci,
  `hl_label` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `hl_note` text COLLATE utf8mb4_unicode_ci,
  `hl_tags` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `hl_page` int NOT NULL DEFAULT '1',
  `hl_scale` float NOT NULL DEFAULT '1',
  `hl_rotation` int NOT NULL DEFAULT '0',
  `hl_spread` tinyint NOT NULL DEFAULT '0',
  `hl_scroll_top` float NOT NULL DEFAULT '0',
  `hl_scroll_left` float NOT NULL DEFAULT '0',
  `hl_rects` json DEFAULT NULL,
  `hl_marker_x` float DEFAULT NULL,
  `hl_marker_y` float DEFAULT NULL,
  `hl_created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `hl_user_id` int DEFAULT NULL,
  `hl_origin` enum('manual','import') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'manual',
  `hl_ref` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `pdf_highlights_type`
--

CREATE TABLE `pdf_highlights_type` (
  `hlt_id` int NOT NULL,
  `hlt_title` varchar(30) COLLATE utf8mb4_unicode_ci NOT NULL,
  `hlt_color` varchar(20) COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'hex con alpha, es. #ffff0066',
  `hlt_is_view` tinyint NOT NULL DEFAULT '0' COMMENT '1 = tipo vista, 0 = evidenziazione',
  `hlt_order` int NOT NULL DEFAULT '0'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `researches`
--

CREATE TABLE `researches` (
  `res_id` int NOT NULL,
  `res_folder_id` int NOT NULL,
  `res_year` year NOT NULL,
  `res_title` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `res_subtitle` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `res_abstract` varchar(1500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `res_caption` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `res_color` char(7) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '#555555',
  `res_show` tinyint NOT NULL,
  `res_lang` varchar(5) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'it',
  `res_profile` varchar(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'research'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `res_res_permissions`
--

CREATE TABLE `res_res_permissions` (
  `res_requester` int NOT NULL,
  `res_granter` int NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

-- --------------------------------------------------------

--
-- Struttura della tabella `users`
--

CREATE TABLE `users` (
  `id` int NOT NULL,
  `first_name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `last_name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `user_name` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `email` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `password_hash` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `is_verified` tinyint(1) NOT NULL DEFAULT '0',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `user_type` varchar(1) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'V',
  `user_lang` varchar(5) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `u_request_at` datetime DEFAULT NULL COMMENT 'richiesta di passaggio a U (vuota = nessuna)',
  `locked_at` datetime DEFAULT NULL COMMENT 'sospeso da (vuota = attivo)',
  `locked_until` datetime DEFAULT NULL COMMENT 'fine della sospensione (vuota = finché non si riattiva)',
  `locked_by` int DEFAULT NULL COMMENT 'amministratore che ha sospeso',
  `locked_reason` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'motivo, visibile solo agli amministratori'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `users_cap_profiles`
--

CREATE TABLE `users_cap_profiles` (
  `user_id` int NOT NULL,
  `profile_id` int NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `users_identities`
--

CREATE TABLE `users_identities` (
  `provider` varchar(16) COLLATE utf8mb4_unicode_ci NOT NULL,
  `subject` varchar(191) COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id` int NOT NULL,
  `email` varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `display_name` varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `linked_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `last_login_at` datetime DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `users_res_permissions`
--

CREATE TABLE `users_res_permissions` (
  `user_id` int NOT NULL,
  `res_id` int NOT NULL,
  `perm` enum('X','A','E','G','P','I','T','V','W','C') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'G'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `users_sessions`
--

CREATE TABLE `users_sessions` (
  `session_id` varchar(128) COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id` int NOT NULL,
  `last_activity` datetime NOT NULL,
  `ip` varchar(45) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `current_page` varchar(64) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `guest_label` varchar(190) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `users_wp_permissions`
--

CREATE TABLE `users_wp_permissions` (
  `user_id` int NOT NULL,
  `wp_id` int NOT NULL,
  `perm` enum('X','A','E','G','P','I','T','V','W','C') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'V'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `workpackages`
--

CREATE TABLE `workpackages` (
  `wp_id` int NOT NULL,
  `res_id` int NOT NULL,
  `wp_folder_id` int NOT NULL,
  `wp_title` varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `wp_subtitle` varchar(120) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `wp_abstract` varchar(1500) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `wp_caption` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL,
  `wp_ord` tinyint NOT NULL,
  `wp_show` tinyint NOT NULL DEFAULT '0',
  `wp_share` tinyint NOT NULL DEFAULT '0',
  `wp_default_dshp_id` int DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- --------------------------------------------------------

--
-- Struttura della tabella `wp_dashboard_configs`
--

CREATE TABLE `wp_dashboard_configs` (
  `dshp_id` int NOT NULL,
  `dshp_name` varchar(30) COLLATE utf8mb4_unicode_ci NOT NULL,
  `dshp_description` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT '',
  `dshp_wp` int NOT NULL,
  `dshp_usr` int NOT NULL,
  `dshp_show` tinyint NOT NULL DEFAULT '1',
  `dshp_share` tinyint NOT NULL DEFAULT '1',
  `dshp_cfg` json NOT NULL,
  `dshp_ico` mediumblob,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- Indici per le tabelle scaricate
--

--
-- Indici per le tabelle `a11y_feedback`
--
ALTER TABLE `a11y_feedback`
  ADD PRIMARY KEY (`fb_id`),
  ADD KEY `idx_fb_status` (`fb_status`,`fb_created_at`);

--
-- Indici per le tabelle `activity_log`
--
ALTER TABLE `activity_log`
  ADD PRIMARY KEY (`id`),
  ADD KEY `idx_al_user_id` (`user_id`),
  ADD KEY `idx_al_action` (`action`),
  ADD KEY `idx_al_created_at` (`created_at`),
  ADD KEY `idx_al_entity` (`entity_type`,`entity_id`);

--
-- Indici per le tabelle `app`
--
ALTER TABLE `app`
  ADD PRIMARY KEY (`app_id`),
  ADD UNIQUE KEY `uk_app_cod` (`app_cod`);

--
-- Indici per le tabelle `authors_flows`
--
ALTER TABLE `authors_flows`
  ADD UNIQUE KEY `uq_obj_auth` (`flow_id`,`auth_id`),
  ADD KEY `idx_auth` (`auth_id`);

--
-- Indici per le tabelle `authors_models`
--
ALTER TABLE `authors_models`
  ADD UNIQUE KEY `uq_mod_auth` (`mod_id`,`auth_id`),
  ADD KEY `idx_auth` (`auth_id`);

--
-- Indici per le tabelle `authors_objects`
--
ALTER TABLE `authors_objects`
  ADD UNIQUE KEY `uq_obj_auth` (`obj_id`,`auth_id`),
  ADD KEY `idx_auth` (`auth_id`);

--
-- Indici per le tabelle `cap_grants`
--
ALTER TABLE `cap_grants`
  ADD PRIMARY KEY (`profile_id`,`kind`,`ref`);

--
-- Indici per le tabelle `cap_profiles`
--
ALTER TABLE `cap_profiles`
  ADD PRIMARY KEY (`profile_id`),
  ADD UNIQUE KEY `uk_profile_name` (`profile_name`);

--
-- Indici per le tabelle `csp_reports`
--
ALTER TABLE `csp_reports`
  ADD PRIMARY KEY (`csp_id`),
  ADD UNIQUE KEY `uk_csp` (`directive`,`blocked`,`page`);

--
-- Indici per le tabelle `drawings_osd_pjs`
--
ALTER TABLE `drawings_osd_pjs`
  ADD PRIMARY KEY (`dwg_id`);

--
-- Indici per le tabelle `email_verification_tokens`
--
ALTER TABLE `email_verification_tokens`
  ADD PRIMARY KEY (`id`),
  ADD UNIQUE KEY `unique_token` (`token`),
  ADD KEY `fk_evt_user` (`user_id`);

--
-- Indici per le tabelle `events`
--
ALTER TABLE `events`
  ADD PRIMARY KEY (`id`),
  ADD KEY `idx_events_wp_id_id` (`wp_id`,`id`),
  ADD KEY `idx_events_topic_id` (`topic`,`id`),
  ADD KEY `idx_events_created_at` (`created_at`);

--
-- Indici per le tabelle `fle_library_nodes`
--
ALTER TABLE `fle_library_nodes`
  ADD PRIMARY KEY (`lib_id`),
  ADD UNIQUE KEY `uk_lib_version` (`lib_category`,`lib_name`,`lib_version`);

--
-- Indici per le tabelle `flows`
--
ALTER TABLE `flows`
  ADD PRIMARY KEY (`flow_id`),
  ADD KEY `idx_flows_wp` (`flow_wp`);

--
-- Indici per le tabelle `flow_validations`
--
ALTER TABLE `flow_validations`
  ADD PRIMARY KEY (`val_id`),
  ADD KEY `idx_fv_flow_hash` (`flow_id`,`flow_hash`);

--
-- Indici per le tabelle `folders`
--
ALTER TABLE `folders`
  ADD PRIMARY KEY (`folder_id`),
  ADD UNIQUE KEY `uq_folders_parent_name` (`folder_parent_id`,`folder_name`),
  ADD KEY `idx_folders_parent` (`folder_parent_id`);

--
-- Indici per le tabelle `guest_access_log`
--
ALTER TABLE `guest_access_log`
  ADD PRIMARY KEY (`ga_id`),
  ADD KEY `idx_ga_created` (`created_at`),
  ADD KEY `idx_ga_who` (`provider`,`subject`);

--
-- Indici per le tabelle `json_template`
--
ALTER TABLE `json_template`
  ADD PRIMARY KEY (`template_id`);

--
-- Indici per le tabelle `models`
--
ALTER TABLE `models`
  ADD PRIMARY KEY (`mod_id`);

--
-- Indici per le tabelle `mod_spec_templates`
--
ALTER TABLE `mod_spec_templates`
  ADD PRIMARY KEY (`tpl_id`),
  ADD KEY `idx_tpl_app` (`app_cod`,`tpl_sort`);

--
-- Indici per le tabelle `objects`
--
ALTER TABLE `objects`
  ADD PRIMARY KEY (`obj_id`);

--
-- Indici per le tabelle `object_flows_connections`
--
ALTER TABLE `object_flows_connections`
  ADD PRIMARY KEY (`id`),
  ADD UNIQUE KEY `uq_flow_target` (`flow_id`,`target_id`),
  ADD KEY `idx_ofc_target` (`flow_type`,`target_id`);

--
-- Indici per le tabelle `object_models_connections`
--
ALTER TABLE `object_models_connections`
  ADD PRIMARY KEY (`id`),
  ADD UNIQUE KEY `uq_obj_mod` (`obj_id`,`mod_id`);

--
-- Indici per le tabelle `password_reset_tokens`
--
ALTER TABLE `password_reset_tokens`
  ADD PRIMARY KEY (`prt_id`),
  ADD UNIQUE KEY `uq_prt_token` (`token_hash`),
  ADD KEY `idx_prt_user` (`user_id`,`created_at`),
  ADD KEY `idx_prt_ip` (`request_ip`,`created_at`);

--
-- Indici per le tabelle `pdf_highlights`
--
ALTER TABLE `pdf_highlights`
  ADD PRIMARY KEY (`hl_id`),
  ADD KEY `idx_hl_mod` (`mod_id`),
  ADD KEY `idx_hl_page` (`mod_id`,`hl_page`),
  ADD KEY `idx_hl_ref` (`hl_ref`),
  ADD KEY `fk_hl_type` (`hlt_id`);
ALTER TABLE `pdf_highlights` ADD FULLTEXT KEY `ft_hl` (`hl_text`,`hl_label`,`hl_note`,`hl_tags`);

--
-- Indici per le tabelle `pdf_highlights_type`
--
ALTER TABLE `pdf_highlights_type`
  ADD PRIMARY KEY (`hlt_id`);

--
-- Indici per le tabelle `researches`
--
ALTER TABLE `researches`
  ADD PRIMARY KEY (`res_id`);

--
-- Indici per le tabelle `res_res_permissions`
--
ALTER TABLE `res_res_permissions`
  ADD PRIMARY KEY (`res_requester`,`res_granter`);

--
-- Indici per le tabelle `users`
--
ALTER TABLE `users`
  ADD PRIMARY KEY (`id`),
  ADD UNIQUE KEY `email` (`email`);

--
-- Indici per le tabelle `users_cap_profiles`
--
ALTER TABLE `users_cap_profiles`
  ADD PRIMARY KEY (`user_id`,`profile_id`),
  ADD KEY `idx_ucp_profile` (`profile_id`);

--
-- Indici per le tabelle `users_identities`
--
ALTER TABLE `users_identities`
  ADD PRIMARY KEY (`provider`,`subject`),
  ADD KEY `idx_ui_user` (`user_id`);

--
-- Indici per le tabelle `users_res_permissions`
--
ALTER TABLE `users_res_permissions`
  ADD PRIMARY KEY (`user_id`,`res_id`);

--
-- Indici per le tabelle `users_sessions`
--
ALTER TABLE `users_sessions`
  ADD PRIMARY KEY (`session_id`),
  ADD KEY `idx_us_user_id` (`user_id`),
  ADD KEY `idx_us_last_activity` (`last_activity`);

--
-- Indici per le tabelle `users_wp_permissions`
--
ALTER TABLE `users_wp_permissions`
  ADD PRIMARY KEY (`user_id`,`wp_id`);

--
-- Indici per le tabelle `workpackages`
--
ALTER TABLE `workpackages`
  ADD PRIMARY KEY (`wp_id`);

--
-- Indici per le tabelle `wp_dashboard_configs`
--
ALTER TABLE `wp_dashboard_configs`
  ADD PRIMARY KEY (`dshp_id`),
  ADD KEY `idx_dshp_wp` (`dshp_wp`),
  ADD KEY `idx_dshp_usr` (`dshp_usr`);

--
-- AUTO_INCREMENT per le tabelle scaricate
--

--
-- AUTO_INCREMENT per la tabella `a11y_feedback`
--
ALTER TABLE `a11y_feedback`
  MODIFY `fb_id` int UNSIGNED NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `activity_log`
--
ALTER TABLE `activity_log`
  MODIFY `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `app`
--
ALTER TABLE `app`
  MODIFY `app_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `cap_profiles`
--
ALTER TABLE `cap_profiles`
  MODIFY `profile_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `csp_reports`
--
ALTER TABLE `csp_reports`
  MODIFY `csp_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `drawings_osd_pjs`
--
ALTER TABLE `drawings_osd_pjs`
  MODIFY `dwg_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `email_verification_tokens`
--
ALTER TABLE `email_verification_tokens`
  MODIFY `id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `events`
--
ALTER TABLE `events`
  MODIFY `id` bigint UNSIGNED NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `fle_library_nodes`
--
ALTER TABLE `fle_library_nodes`
  MODIFY `lib_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `flows`
--
ALTER TABLE `flows`
  MODIFY `flow_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `flow_validations`
--
ALTER TABLE `flow_validations`
  MODIFY `val_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `folders`
--
ALTER TABLE `folders`
  MODIFY `folder_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `guest_access_log`
--
ALTER TABLE `guest_access_log`
  MODIFY `ga_id` bigint UNSIGNED NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `json_template`
--
ALTER TABLE `json_template`
  MODIFY `template_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `models`
--
ALTER TABLE `models`
  MODIFY `mod_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `mod_spec_templates`
--
ALTER TABLE `mod_spec_templates`
  MODIFY `tpl_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `objects`
--
ALTER TABLE `objects`
  MODIFY `obj_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `object_flows_connections`
--
ALTER TABLE `object_flows_connections`
  MODIFY `id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `object_models_connections`
--
ALTER TABLE `object_models_connections`
  MODIFY `id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `password_reset_tokens`
--
ALTER TABLE `password_reset_tokens`
  MODIFY `prt_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `pdf_highlights`
--
ALTER TABLE `pdf_highlights`
  MODIFY `hl_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `pdf_highlights_type`
--
ALTER TABLE `pdf_highlights_type`
  MODIFY `hlt_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `researches`
--
ALTER TABLE `researches`
  MODIFY `res_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `users`
--
ALTER TABLE `users`
  MODIFY `id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `workpackages`
--
ALTER TABLE `workpackages`
  MODIFY `wp_id` int NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT per la tabella `wp_dashboard_configs`
--
ALTER TABLE `wp_dashboard_configs`
  MODIFY `dshp_id` int NOT NULL AUTO_INCREMENT;

--
-- Limiti per le tabelle scaricate
--

--
-- Limiti per la tabella `cap_grants`
--
ALTER TABLE `cap_grants`
  ADD CONSTRAINT `fk_cap_grants_profile` FOREIGN KEY (`profile_id`) REFERENCES `cap_profiles` (`profile_id`) ON DELETE CASCADE;

--
-- Limiti per la tabella `flow_validations`
--
ALTER TABLE `flow_validations`
  ADD CONSTRAINT `fk_fv_flow` FOREIGN KEY (`flow_id`) REFERENCES `flows` (`flow_id`) ON DELETE CASCADE;

--
-- Limiti per la tabella `folders`
--
ALTER TABLE `folders`
  ADD CONSTRAINT `fk_folders_parent` FOREIGN KEY (`folder_parent_id`) REFERENCES `folders` (`folder_id`) ON DELETE RESTRICT ON UPDATE CASCADE;

--
-- Limiti per la tabella `object_flows_connections`
--
ALTER TABLE `object_flows_connections`
  ADD CONSTRAINT `fk_ofc_flow` FOREIGN KEY (`flow_id`) REFERENCES `flows` (`flow_id`) ON DELETE CASCADE;

--
-- Limiti per la tabella `password_reset_tokens`
--
ALTER TABLE `password_reset_tokens`
  ADD CONSTRAINT `fk_prt_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE;

--
-- Limiti per la tabella `pdf_highlights`
--
ALTER TABLE `pdf_highlights`
  ADD CONSTRAINT `fk_hl_type` FOREIGN KEY (`hlt_id`) REFERENCES `pdf_highlights_type` (`hlt_id`);

--
-- Limiti per la tabella `users_cap_profiles`
--
ALTER TABLE `users_cap_profiles`
  ADD CONSTRAINT `fk_ucp_profile` FOREIGN KEY (`profile_id`) REFERENCES `cap_profiles` (`profile_id`) ON DELETE CASCADE,
  ADD CONSTRAINT `fk_ucp_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE;

--
-- Limiti per la tabella `users_identities`
--
ALTER TABLE `users_identities`
  ADD CONSTRAINT `fk_ui_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE;
COMMIT;

/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
