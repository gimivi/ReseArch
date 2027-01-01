-- =============================================================================
-- 2026-12-30_ai_offerte.sql — procedure e flussi ComfyUI offerti dal proprietario della macchina
-- Database: piattaforma (Sql380631_1). _doc/arch-server-ai-spark.md §6-20.4
-- =============================================================================
-- ai_machine_offers: a chi il proprietario rende disponibile una procedura (kind 'proc', name = id del
-- catalogo) o un flusso ComfyUI (kind 'comfy', name = nome del flusso) sulla sua macchina.
--   scope owner    = solo il proprietario            (scope_id 0)
--   scope wp       = i membri del gruppo di lavoro   (scope_id = wp_id)
--   scope research = i membri della ricerca          (scope_id = res_id)
--   scope platform = tutti gli utenti del server AI  (scope_id 0)
-- Più righe = più gruppi; nessuna riga = installata ma non offerta.
-- ai_jobs.workers_ok: macchine ammesse per un lavoro (elenco separato da virgole), calcolato all'invio;
-- NULL = qualunque macchina (chat, testo, embedding: come prima).
-- =============================================================================

CREATE TABLE IF NOT EXISTS `ai_machine_offers` (
  `offer_id`   int          NOT NULL AUTO_INCREMENT,
  `worker`     varchar(64)  COLLATE utf8mb4_unicode_ci NOT NULL,
  `kind`       enum('proc','comfy') COLLATE utf8mb4_unicode_ci NOT NULL,
  `name`       varchar(80)  COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope`      enum('owner','wp','research','platform') COLLATE utf8mb4_unicode_ci NOT NULL,
  `scope_id`   int          NOT NULL DEFAULT 0,
  `created_by` int          NOT NULL,
  `created_at` datetime(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`offer_id`),
  UNIQUE KEY `uq_ai_offer` (`worker`, `kind`, `name`, `scope`, `scope_id`),
  KEY `idx_ai_offer_name` (`kind`, `name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `ai_jobs`
  ADD COLUMN `workers_ok` varchar(1000) COLLATE utf8mb4_unicode_ci DEFAULT NULL
      COMMENT 'macchine ammesse (offerte, §20.4); NULL = qualunque' AFTER `worker`;

-- i flussi ComfyUI di oggi restano disponibili a tutti sulle macchine che hanno ComfyUI (comportamento attuale);
-- created_by = proprietario della macchina
INSERT IGNORE INTO `ai_machine_offers` (`worker`, `kind`, `name`, `scope`, `scope_id`, `created_by`)
SELECT w.worker, 'comfy', f.name, 'platform', 0, COALESCE(m.owner_user_id, 1)
FROM ai_workers w
JOIN ai_flows f ON f.enabled = 1
LEFT JOIN ai_machines m ON m.worker = w.worker
WHERE FIND_IN_SET('comfy', w.kinds);

-- controllo: SELECT worker, kind, name, scope FROM ai_machine_offers ORDER BY worker, name;
