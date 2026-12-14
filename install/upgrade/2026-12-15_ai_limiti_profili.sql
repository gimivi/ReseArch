-- =============================================================================
-- ReseArch - Limiti del server AI nei profili delle abilitazioni - 2026-12-15
-- =============================================================================
-- Da eseguire PRIMA di caricare i nuovi api/ai_common.php, api/ai_jobs.php,
-- ui/modal_capabilities_tools.php. Da eseguire UNA volta sola.
-- Documentazione: _doc/arch-server-ai-spark.md §17
--
-- Limiti per persona del server AI, prima in cfg/cfg_ai_workers.php (batch_parallel.users).
-- NULL = valore predefinito di cfg_ai_workers.php. Chi è in più profili (compresi quelli che
-- valgono per tutti) ha il valore più alto. Valgono anche per gli amministratori.
--   ai_batch_parallel  lavori batch in esecuzione insieme, su tutte le macchine
--   ai_max_active      lavori realtime in coda o in esecuzione insieme
--   ai_max_batch       lavori batch in coda o in esecuzione insieme
-- =============================================================================

SET NAMES utf8mb4;

ALTER TABLE `cap_profiles`
  ADD COLUMN `ai_batch_parallel` smallint DEFAULT NULL AFTER `is_default`,
  ADD COLUMN `ai_max_active`     smallint DEFAULT NULL AFTER `ai_batch_parallel`,
  ADD COLUMN `ai_max_batch`      int      DEFAULT NULL AFTER `ai_max_active`;
