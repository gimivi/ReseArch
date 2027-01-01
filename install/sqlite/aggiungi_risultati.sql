-- =============================================================================
-- aggiungi_risultati.sql — aggiunta di risultati.sqlite (procedura.py) al file di lettura (2026-12-31)
-- =============================================================================
-- _doc/arch-lettore-procedura.md §6. Lo esegue api/reading_merge.php (rl_merge) con il file dei risultati
-- collegato come «r» (ATTACH … AS r), dentro una transazione, una volta per ogni fonte di r.source.
-- Parametri: :k = source_key della fonte; :pages = JSON con le pagine del PDF rilette (r.run.pages_read).
-- Un'istruzione per blocco, separate da una riga con solo «;» (niente «;» dentro le istruzioni).
-- Ogni istruzione dice quante righe tocca: rl_merge le conta con il nome dopo «-- conta:».
-- =============================================================================

-- conta: fonte
INSERT INTO source (source_key, title, author, year, kind, text_mode, double_page, pdf_sha256, pdf_name, mod_id, pages)
SELECT source_key, title, author, year, kind, text_mode, double_page, pdf_sha256, pdf_name, mod_id, pages
FROM r.source WHERE source_key = :k AND true
ON CONFLICT (source_key) DO UPDATE SET
  title       = coalesce(excluded.title, source.title),
  author      = coalesce(excluded.author, source.author),
  year        = coalesce(excluded.year, source.year),
  kind        = coalesce(excluded.kind, source.kind),
  text_mode   = excluded.text_mode,
  double_page = excluded.double_page,
  pdf_sha256  = coalesce(excluded.pdf_sha256, source.pdf_sha256),
  pdf_name    = coalesce(excluded.pdf_name, source.pdf_name),
  mod_id      = coalesce(excluded.mod_id, source.mod_id),
  pages       = coalesce(excluded.pages, source.pages)
;
-- conta: esecuzioni
INSERT INTO run (source_key, reading_code, model, verify_model, profile_hash, run_on, started_at, finished_at, outcome,
                 pages_done, message)
SELECT source_key, reading_code, model, verify_model, profile_hash, run_on, coalesce(started_at, strftime('%Y-%m-%dT%H:%M:%S', 'now')),
       finished_at, outcome, pages_done, message
FROM r.run WHERE source_key = :k
;
-- conta: pagine
INSERT INTO page (source_key, page_pdf, page_printed, text)
SELECT source_key, page_pdf, page_printed, text FROM r.page WHERE source_key = :k AND true
ON CONFLICT (source_key, page_pdf) DO UPDATE SET page_printed = excluded.page_printed, text = excluded.text
WHERE page.text IS NOT excluded.text OR page.page_printed IS NOT excluded.page_printed
;
-- conta: tolte
-- nelle pagine rilette, le proposte mai toccate che la lettura non dà più (con la loro evidenziazione, a cascata).
-- :pages = chiavi delle mezze pagine (page_key, es. «0054b»): con le pagine doppie una pagina del PDF ne ha due
DELETE FROM proposal
WHERE source_key = :k
  AND page_key IN (SELECT value FROM json_each(:pages))
  AND status = 'proposed' AND review_comment IS NULL AND reviewed_at IS NULL
  AND subject_id IS NULL AND object_entity_id IS NULL
  AND proposal_hash NOT IN (SELECT proposal_hash FROM r.proposal WHERE source_key = :k)
;
-- conta: proposte
INSERT OR IGNORE INTO proposal (source_key, proposal_hash, page_key, page_pdf, page_printed, readings, model, quote,
  subject_name, subject_class, relation, object_name, object_class, mode, role, when_text, place_text, term, cited_source,
  model_note, quote_match, quote_gaps, missing_names, verify_outcome, verify_reason, verify_model, position_precision,
  original)
SELECT source_key, proposal_hash, page_key, page_pdf, page_printed, readings, model, quote,
  subject_name, subject_class, relation, object_name, object_class, mode, role, when_text, place_text, term, cited_source,
  model_note, quote_match, quote_gaps, missing_names, verify_outcome, verify_reason, verify_model, position_precision,
  original
FROM r.proposal WHERE source_key = :k
;
-- conta: verifiche
-- proposte già presenti e mai toccate: la verifica arrivata dopo (o rifatta) si aggiorna
UPDATE proposal SET
  verify_outcome = (SELECT x.verify_outcome FROM r.proposal x WHERE x.source_key = proposal.source_key AND x.proposal_hash = proposal.proposal_hash),
  verify_reason  = (SELECT x.verify_reason  FROM r.proposal x WHERE x.source_key = proposal.source_key AND x.proposal_hash = proposal.proposal_hash),
  verify_model   = (SELECT x.verify_model   FROM r.proposal x WHERE x.source_key = proposal.source_key AND x.proposal_hash = proposal.proposal_hash)
WHERE source_key = :k AND status = 'proposed' AND reviewed_at IS NULL
  AND EXISTS (SELECT 1 FROM r.proposal x WHERE x.source_key = proposal.source_key AND x.proposal_hash = proposal.proposal_hash
              AND x.verify_outcome IS NOT NULL AND x.verify_outcome IS NOT proposal.verify_outcome)
;
-- conta: evidenziazioni
INSERT INTO highlight (proposal_id, source_key, page, rects, text, origin)
SELECT p.id, h.source_key, h.page, h.rects, h.text, 'import'
FROM r.highlight h
JOIN proposal p ON p.source_key = h.source_key AND p.proposal_hash = h.proposal_hash
WHERE h.source_key = :k AND NOT EXISTS (SELECT 1 FROM highlight x WHERE x.proposal_id = p.id)
;
-- conta: termini
-- termini raccolti: conteggi e pagine sostituiti (i risultati contengono tutte le pagine lette); la decisione resta
INSERT INTO term_candidate (term, norm, source_key, pages, count, match, entry_id, entry_lemma)
SELECT term, norm, source_key, pages, count, match, entry_id, entry_lemma FROM r.term_candidate WHERE source_key = :k AND true
ON CONFLICT (norm, source_key) DO UPDATE SET
  term = excluded.term, pages = excluded.pages, count = excluded.count, match = excluded.match,
  entry_lemma = coalesce(term_candidate.entry_lemma, excluded.entry_lemma)
