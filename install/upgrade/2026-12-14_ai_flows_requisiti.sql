-- =============================================================================
-- ReseArch - Requisiti dei flussi ComfyUI - 2026-12-14
-- =============================================================================
-- Da eseguire PRIMA di caricare i nuovi api/ai_flows.php e ui/modal_ai_tools.php.
-- Da eseguire UNA volta sola (una seconda volta dà "Duplicate column": innocuo).
-- Documentazione: _doc/arch-server-ai-spark.md §15.2
--
--   env       requisiti letti da ReseArch Publish nel ComfyUI dove si pubblica: versione di
--             ComfyUI, nodi del nucleo, pacchetti di nodi personalizzati (con l'URL git),
--             cartella e dimensione di ogni file di modello
--   workflow  il workflow completo (formato UI) da aprire in ComfyUI su un'altra macchina
--   sources   URL di download dei file di modello, indicati dall'amministratore in AI tools
-- =============================================================================

SET NAMES utf8mb4;

ALTER TABLE `ai_flows`
  ADD COLUMN `env`      mediumtext COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `requires`,
  ADD COLUMN `workflow` mediumtext COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `env`,
  ADD COLUMN `sources`  text       COLLATE utf8mb4_unicode_ci DEFAULT NULL AFTER `workflow`;
