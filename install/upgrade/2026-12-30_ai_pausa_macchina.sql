-- =============================================================================
-- 2026-12-30_ai_pausa_macchina.sql — macchina in pausa (nessun lavoro nuovo)
-- Database: piattaforma (Sql380631_1). _doc/arch-server-ai-spark.md §4
-- =============================================================================
-- Il proprietario mette la macchina in pausa da AI tools → Server: il worker resta acceso e in linea,
-- finisce i lavori che ha già preso, ma la coda non gliene dà di nuovi finché la pausa resta.
-- Una macchina in pausa non conta fra le macchine attive (ai_active_workers): chi invia un lavoro che
-- potrebbe andare solo lì riceve «nessun server attivo».
-- DA ESEGUIRE PRIMA di caricare api/ai_common.php (che legge la colonna paused).
-- =============================================================================

ALTER TABLE `ai_machines`
  ADD COLUMN `paused`    tinyint(1)  NOT NULL DEFAULT 0 COMMENT '1 = non prende lavori nuovi',
  ADD COLUMN `paused_at` datetime(3) DEFAULT NULL,
  ADD COLUMN `paused_by` int         DEFAULT NULL;
