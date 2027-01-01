-- =============================================================================
-- lettura_viste.sql — viste del file di lettura per le griglie dell'App SQT, formato 2 (2026-12-31)
-- =============================================================================
-- _doc/module-sqt-sqlite.md §4 e §8 passo 3. Nomi di colonna in italiano, per chi rivede.
-- SQLite non scrive nelle viste: i trigger INSTEAD OF UPDATE riportano le modifiche nelle tabelle.
-- api/sqlite_lib.php (sqt_schema) considera modificabili proprio le colonne che i trigger usano (new.<colonna>).
-- Eseguito da crea_file_vuoti.py dopo lettura.sql, e da sqt_upgrade() sui file di formato 1 (dopo DROP VIEW).
-- =============================================================================

-- ── proposte: revisione (stato, commento, schede), correzioni di soggetto, relazione e oggetto ──────────────
CREATE VIEW v_proposte AS
SELECT p.id, p.source_key, s.title AS fonte, p.page_printed AS pagina, p.page_pdf AS pagina_pdf, p.readings AS letture,
       p.subject_name AS soggetto, p.subject_class AS classe_soggetto, p.relation AS relazione,
       p.object_name AS oggetto, p.object_class AS classe_oggetto, p.role AS ruolo, p.when_text AS quando,
       p.place_text AS luogo, p.quote AS citazione, p.quote_match AS citazione_trovata,
       p.verify_outcome AS verifica, p.verify_reason AS motivo_verifica, p.status AS stato,
       p.review_comment AS commento, p.reviewed_by AS rivisto_da_id, p.reviewed_by_name AS rivisto_da,
       p.reviewed_at AS rivisto_il,
       p.subject_id AS scheda_soggetto, es.label AS nome_scheda_soggetto,
       p.object_entity_id AS scheda_oggetto, eo.label AS nome_scheda_oggetto,
       s.mod_id, (s.mod_id IS NOT NULL) AS pdf_condiviso
FROM proposal p
JOIN source s ON s.source_key = p.source_key
LEFT JOIN entity es ON es.id = p.subject_id
LEFT JOIN entity eo ON eo.id = p.object_entity_id;

CREATE TRIGGER v_proposte_upd INSTEAD OF UPDATE ON v_proposte
BEGIN
  UPDATE proposal SET
    subject_name     = new.soggetto,
    subject_class    = new.classe_soggetto,
    relation         = new.relazione,
    object_name      = new.oggetto,
    object_class     = new.classe_oggetto,
    role             = new.ruolo,
    when_text        = new.quando,
    place_text       = new.luogo,
    status           = new.stato,
    review_comment   = new.commento,
    reviewed_by      = new.rivisto_da_id,
    reviewed_by_name = new.rivisto_da,
    reviewed_at      = new.rivisto_il,
    subject_id       = new.scheda_soggetto,
    object_entity_id = new.scheda_oggetto
  WHERE id = old.id;
END;

-- ── schede: classe, nome, descrizione, nota; corrispondenza Wikidata ────────────────────────────────────────
CREATE VIEW v_schede AS
SELECT e.id, e.class_code AS classe, c.label_it AS nome_classe, e.label AS scheda, e.description AS descrizione,
       (SELECT group_concat(n.name, '; ') FROM entity_name n WHERE n.entity_id = e.id) AS nomi,
       x.ext_id AS wikidata, x.status AS stato_wikidata, x.confidence AS confidenza,
       CASE WHEN x.ext_id IS NOT NULL THEN 'https://www.wikidata.org/wiki/' || x.ext_id END AS link_wikidata,
       (SELECT count(*) FROM proposal p WHERE p.subject_id = e.id OR p.object_entity_id = e.id) AS proposte,
       e.note AS nota
FROM entity e
LEFT JOIN class c ON c.code = e.class_code
LEFT JOIN entity_external x ON x.entity_id = e.id AND x.authority = 'wikidata';

CREATE TRIGGER v_schede_upd INSTEAD OF UPDATE ON v_schede
BEGIN
  UPDATE entity SET class_code = new.classe, label = new.scheda, description = new.descrizione, note = new.nota
  WHERE id = old.id;
  -- Wikidata: solo se cambia qualcosa (ext_id vuoto = «nessuna corrispondenza», resta come riga)
  INSERT INTO entity_external (entity_id, authority, ext_id, status, confidence, method)
  SELECT old.id, 'wikidata', new.wikidata, coalesce(new.stato_wikidata, 'proposed'), new.confidenza, 'manuale'
  WHERE new.wikidata IS NOT old.wikidata OR new.stato_wikidata IS NOT old.stato_wikidata
     OR new.confidenza IS NOT old.confidenza
  ON CONFLICT (entity_id, authority) DO UPDATE SET
    ext_id = excluded.ext_id, status = excluded.status, confidence = excluded.confidence;
END;

-- ── termini raccolti (uno per forma normalizzata): decisione e voce del glossario ───────────────────────────
CREATE VIEW v_termini AS
SELECT min(t.id) AS id, t.norm, min(t.term) AS termine, sum(t.count) AS occorrenze,
       group_concat(t.source_key, ', ') AS fonti, max(t.match) AS confronto, max(t.entry_lemma) AS voce_glossario,
       min(t.decision) AS decisione
FROM term_candidate t
GROUP BY t.norm;

CREATE TRIGGER v_termini_upd INSTEAD OF UPDATE ON v_termini
BEGIN
  UPDATE term_candidate SET decision = new.decisione
  WHERE norm = old.norm AND new.decisione IS NOT old.decisione;
  UPDATE term_candidate SET entry_lemma = new.voce_glossario
  WHERE norm = old.norm AND new.voce_glossario IS NOT old.voce_glossario;
END;
