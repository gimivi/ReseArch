-- =============================================================================
-- 2026-12-30 — macchine del server AI: proprietario e comandi da remoto
-- (_doc/arch-server-ai-spark.md §4, passi 1-2). Database della PIATTAFORMA (Sql380631_1).
--
--   ai_machines      chi ha prestato la macchina (proprietario): solo lui la comanda da AI tools;
--                    l'amministratore vede lo stato, non comanda. I token restano per ora in
--                    cfg/cfg_ai_workers.php (passaggio al database: dopo, §19.1).
--   ai_machine_cmds  comandi da eseguire una sola volta (elenco chiuso, nessuna shell): li prende il
--                    worker con action=poll di api/ai_machines.php, ne manda avanzamento ed esito.
--
-- Si può rieseguire (IF NOT EXISTS). In fondo: i proprietari delle macchine di oggi — controllare
-- l'id dell'utente prima di eseguire.
-- =============================================================================

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS `ai_machines` (
  `worker`         varchar(64)  COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'nome del lavoratore (cfg_ai_workers.php)',
  `owner_user_id`  int          DEFAULT NULL COMMENT 'chi presta la macchina: solo lui la comanda',
  `note`           varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `created_at`     timestamp    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`     timestamp    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`worker`),
  KEY `idx_ai_machines_owner` (`owner_user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Macchine del server AI e loro proprietario';

CREATE TABLE IF NOT EXISTS `ai_machine_cmds` (
  `cmd_id`       int          NOT NULL AUTO_INCREMENT,
  `worker`       varchar(64)  COLLATE utf8mb4_unicode_ci NOT NULL,
  `user_id`      int          NOT NULL COMMENT 'chi ha dato il comando',
  `cmd`          varchar(32)  COLLATE utf8mb4_unicode_ci NOT NULL COMMENT 'ollama_pull, ollama_rm, update, restart, log',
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

-- Proprietari delle macchine già collegate: tutte a un utente (CONTROLLARE l'id: 1 = amministratore?)
-- SELECT id, user_name, first_name, last_name FROM users WHERE user_type = 'X';
INSERT IGNORE INTO ai_machines (worker, owner_user_id, note)
SELECT worker, 1, 'macchina collegata prima del 2026-12-30' FROM ai_workers;
