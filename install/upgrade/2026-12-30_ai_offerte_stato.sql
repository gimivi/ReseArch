-- =============================================================================
-- 2026-12-30_ai_offerte_stato.sql — disponibilità ricordate anche quando sono spente
-- Database: piattaforma (Sql380631_1). _doc/arch-server-ai-spark.md §6
-- =============================================================================
-- active    = l'icona di quel tipo (solo tu · piattaforma · ricerche · work package) è accesa
-- suspended = l'interruttore della riga (macchina × flusso o procedura) è spento: le scelte restano e
--             tornano come prima alla riaccensione
-- Una disponibilità vale solo con active = 1 e suspended = 0. Le righe di oggi restano accese.
-- DA ESEGUIRE PRIMA di caricare api/ai_offers_lib.php e api/ai_machines.php.
-- =============================================================================

ALTER TABLE `ai_machine_offers`
  ADD COLUMN `active`    tinyint(1) NOT NULL DEFAULT 1 COMMENT 'icona del tipo accesa' AFTER `scope_id`,
  ADD COLUMN `suspended` tinyint(1) NOT NULL DEFAULT 0 COMMENT 'interruttore della riga spento' AFTER `active`;
