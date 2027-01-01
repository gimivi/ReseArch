-- =============================================================================
-- 2026-12-31_ai_lotti.sql — procedure divise in lotti (gruppi di lavori)
-- Database: piattaforma (Sql380631_1). _doc/arch-server-ai-spark.md §6
-- =============================================================================
-- Una procedura con "split" nel manifesto (es. Persone e Wikidata: 100 nomi per lotto) diventa un gruppo di
-- lavori, uno per lotto: le macchine che la offrono si prendono i lotti man mano (si aggiungono accendendole, si
-- tolgono mettendole in pausa). Quando tutti i lotti sono finiti la piattaforma unisce i CSV d'uscita in uno.
-- DA ESEGUIRE PRIMA di caricare api/ai_jobs.php e api/ai_tools_lib.php.
-- =============================================================================

ALTER TABLE `ai_jobs`
  ADD COLUMN `group_id` int DEFAULT NULL COMMENT 'gruppo di lotti (ai_job_groups), NULL = lavoro singolo',
  ADD COLUMN `lot`      int DEFAULT NULL COMMENT 'numero del lotto nel gruppo, da 1',
  ADD KEY `idx_ai_jobs_group` (`group_id`, `lot`);

CREATE TABLE `ai_job_groups` (
  `group_id`       int          NOT NULL AUTO_INCREMENT,
  `user_id`        int          NOT NULL,
  `model`          varchar(190) NOT NULL COMMENT 'proc:<procedura>',
  `total`          int          NOT NULL COMMENT 'lotti',
  `rows_total`     int          NOT NULL DEFAULT 0 COMMENT 'righe del file diviso',
  `out_key`        varchar(80)  NOT NULL COMMENT 'uscita da unire (chiave del manifesto)',
  `out_name`       varchar(190) NOT NULL COMMENT 'nome del file unito',
  `result_file_id` int          DEFAULT NULL COMMENT 'file unito (ai_files), quando tutti i lotti sono finiti',
  `merged_lots`    int          NOT NULL DEFAULT 0 COMMENT 'lotti riusciti nel file unito',
  `status`         enum('running','done','partial','cancelled') NOT NULL DEFAULT 'running',
  `message`        varchar(1000) NOT NULL DEFAULT '',
  `created_at`     datetime(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `finished_at`    datetime(3)  DEFAULT NULL,
  PRIMARY KEY (`group_id`),
  KEY `idx_ai_groups_user` (`user_id`, `group_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
