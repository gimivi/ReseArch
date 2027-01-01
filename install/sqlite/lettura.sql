-- =============================================================================
-- lettura.sql — file SQLite di una lettura delle fonti: tabelle (formato 3, 2026-12-31)
-- =============================================================================
-- _doc/arch-letture-fonti.md §10.7-10.10. Erede semplificato delle tabelle di SCAENAE (MySQL bt_*, pdf_highlights):
-- stessi nomi di colonna dove il significato è lo stesso, così l'importazione in una ricerca (§10.8) è un passaggio
-- di colonne. Niente di specifico del teatro (theatre → place_text). Chiavi intere locali al file.
-- Date ISO come testo ('2026-12-31T10:00:00'); JSON come testo (json_valid / json_extract).
-- Il glossario sta in un file a parte (glossario.sql): qui solo quale si è usato (meta) e i termini raccolti.
-- Ogni connessione: PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL.
-- Le viste per le griglie (modificabili con trigger INSTEAD OF) sono in lettura_viste.sql: crea_file_vuoti.py esegue
-- i due file; api/sqlite_lib.php (sqt_upgrade) ricrea le viste nei file di formato 1 quando si aprono.
-- Formato 3 (2026-12-31): tabella profile con le istruzioni della lettura (_doc/arch-lettore-procedura.md §3);
-- i file di formato 2 la ricevono da profilo_standard.sql (crea_file_vuoti.py).
-- =============================================================================

-- ── profilo usato (copia, per leggere il file anche da solo) ─────────────────
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,           -- format, kind, profile_key, profile_version, profile_hash, research,
  value TEXT                        -- glossary_mod_id, glossary_hash, created_at
);

-- istruzioni del profilo (formato 3): chiave → testo. Chiavi: title, rules, transcription, verification (testo),
-- max_proposals (numero), special_classes, reader_relations, fields, models, ollama_options (JSON).
-- Classi, relazioni e letture sono nelle tabelle class, property, reading; le loro definizioni vanno nei prompt.
CREATE TABLE profile (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE class (
  code        TEXT PRIMARY KEY,
  label_it    TEXT NOT NULL,
  label_en    TEXT,
  parent_code TEXT REFERENCES class(code) ON UPDATE CASCADE,
  definition  TEXT,
  kind        TEXT NOT NULL DEFAULT 'entity' CHECK (kind IN ('entity', 'record', 'term')),
  standard    INTEGER NOT NULL DEFAULT 0 CHECK (standard IN (0, 1)),     -- classi di base delle letture standard
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE property (
  code         TEXT PRIMARY KEY,
  label_it     TEXT NOT NULL,
  label_en     TEXT,
  kind         TEXT NOT NULL DEFAULT 'object' CHECK (kind IN ('object', 'data')),
  domain_class TEXT,
  range_class  TEXT,
  inverse_code TEXT,
  definition   TEXT,
  standard     INTEGER NOT NULL DEFAULT 0 CHECK (standard IN (0, 1))
);

CREATE TABLE reading (
  code       TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  question   TEXT NOT NULL,                                   -- che cosa cercare, per il modello
  classes    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(classes)),     -- codici di class ammessi
  relations  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(relations)),   -- codici di property ammessi
  standard   INTEGER NOT NULL DEFAULT 0 CHECK (standard IN (0, 1)),
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- ── fonti, letture eseguite, testo delle pagine ──────────────────────────────
CREATE TABLE source (
  source_key  TEXT PRIMARY KEY,                 -- come bt_proposal.source_key (es. carandini)
  title       TEXT NOT NULL,
  author      TEXT,
  year        INTEGER,
  kind        TEXT,                             -- studio, stampa, manoscritto, …
  text_mode   TEXT NOT NULL DEFAULT 'pdf' CHECK (text_mode IN ('pdf', 'immagine')),
  double_page INTEGER NOT NULL DEFAULT 0 CHECK (double_page IN (0, 1)),
  pdf_sha256  TEXT,                             -- riconosce il PDF anche se non è sulla piattaforma
  pdf_name    TEXT,
  mod_id      INTEGER,                          -- modello PDF sulla piattaforma, se c'è
  pages       INTEGER,
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now'))
);
CREATE INDEX idx_source_sha ON source(pdf_sha256);

CREATE TABLE run (
  id            INTEGER PRIMARY KEY,
  source_key    TEXT NOT NULL REFERENCES source(source_key) ON DELETE CASCADE ON UPDATE CASCADE,
  reading_code  TEXT,                           -- NULL = tutte le letture attive
  model         TEXT,
  verify_model  TEXT,
  profile_hash  TEXT,
  run_on        TEXT,                           -- macchina della coda (es. spark) o 'locale'
  started_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now')),
  finished_at   TEXT,
  outcome       TEXT NOT NULL DEFAULT 'running' CHECK (outcome IN ('running', 'done', 'error', 'cancelled')),
  pages_done    INTEGER NOT NULL DEFAULT 0,
  message       TEXT
);
CREATE INDEX idx_run_source ON run(source_key);

CREATE TABLE page (
  id           INTEGER PRIMARY KEY,
  source_key   TEXT NOT NULL REFERENCES source(source_key) ON DELETE CASCADE ON UPDATE CASCADE,
  page_pdf     INTEGER NOT NULL,                -- pagina del file (da 1)
  page_printed TEXT,                            -- numero stampato, se riconosciuto
  text         TEXT NOT NULL DEFAULT '',
  UNIQUE (source_key, page_pdf)
);
-- ricerca nel testo delle pagine (senza accenti: «città» trova «citta»)
CREATE VIRTUAL TABLE page_fts USING fts5(text, content='page', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER page_ai AFTER INSERT ON page BEGIN
  INSERT INTO page_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER page_ad AFTER DELETE ON page BEGIN
  INSERT INTO page_fts(page_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER page_au AFTER UPDATE OF text ON page BEGIN
  INSERT INTO page_fts(page_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO page_fts(rowid, text) VALUES (new.id, new.text);
END;

-- ── schede (persone, luoghi, opere… riconosciute in revisione) ───────────────
CREATE TABLE entity (
  id          INTEGER PRIMARY KEY,
  class_code  TEXT NOT NULL REFERENCES class(code) ON UPDATE CASCADE,
  label       TEXT NOT NULL,
  iri         TEXT UNIQUE,
  description TEXT,
  place_name  TEXT,
  latitude    REAL,
  longitude   REAL,
  note        TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now'))
);
CREATE INDEX idx_entity_class ON entity(class_code);
CREATE TRIGGER entity_au AFTER UPDATE ON entity WHEN old.updated_at = new.updated_at BEGIN
  UPDATE entity SET updated_at = strftime('%Y-%m-%dT%H:%M:%S', 'now') WHERE id = new.id;
END;

CREATE TABLE entity_name (
  id         INTEGER PRIMARY KEY,
  entity_id  INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  source_key TEXT NOT NULL DEFAULT '',          -- '' = vale per tutte le fonti
  note       TEXT,
  UNIQUE (name, source_key)
);
CREATE INDEX idx_entity_name_entity ON entity_name(entity_id);

CREATE TABLE entity_external (
  id              INTEGER PRIMARY KEY,
  entity_id       INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  authority       TEXT NOT NULL,                -- wikidata, viaf, getty_tgn, …
  ext_id          TEXT,                         -- NULL = nessuna corrispondenza trovata
  match_type      TEXT CHECK (match_type IN ('exact', 'close', 'related')),
  status          TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'confirmed', 'rejected')),
  confidence      TEXT CHECK (confidence IN ('alta', 'media', 'bassa')),
  method          TEXT,
  data            TEXT CHECK (data IS NULL OR json_valid(data)),
  retrieved_at    TEXT,
  checked_by      INTEGER,                      -- utente della piattaforma
  checked_by_name TEXT,
  checked_at      TEXT,
  note            TEXT,
  UNIQUE (entity_id, authority)
);

-- ── proposte e loro posizione nel PDF ────────────────────────────────────────
CREATE TABLE proposal (
  id                 INTEGER PRIMARY KEY,
  source_key         TEXT NOT NULL REFERENCES source(source_key) ON DELETE CASCADE ON UPDATE CASCADE,
  proposal_hash      TEXT NOT NULL,             -- impronta corta: la stessa proposta riletta non si duplica
  page_key           TEXT,
  page_pdf           INTEGER,
  page_printed       TEXT,
  readings           TEXT,                      -- letture che l'hanno proposta (codici separati da virgola)
  model              TEXT,
  quote              TEXT NOT NULL,
  subject_name       TEXT,
  subject_class      TEXT,
  relation           TEXT,
  object_name        TEXT,
  object_class       TEXT,
  mode               TEXT,
  role               TEXT,
  when_text          TEXT,                      -- data come scritta (si struttura solo nella ricerca condivisa)
  place_text         TEXT,                      -- luogo (in SCAENAE: theatre)
  term               TEXT,
  cited_source       TEXT,
  model_note         TEXT,
  quote_match        TEXT CHECK (quote_match IN ('exact', 'near', 'not_found')),
  quote_gaps         INTEGER NOT NULL DEFAULT 0 CHECK (quote_gaps IN (0, 1)),
  missing_names      TEXT,
  verify_outcome     TEXT,
  verify_reason      TEXT,
  verify_model       TEXT,
  position_precision TEXT CHECK (position_precision IN ('esatta', 'approssimata', 'pagina')),
  status             TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'accepted', 'rejected', 'doubtful')),
  review_comment     TEXT,
  reviewed_by        INTEGER,                   -- utente della piattaforma (login)
  reviewed_by_name   TEXT,                      -- nome leggibile anche fuori dalla piattaforma
  reviewed_at        TEXT,
  original           TEXT CHECK (original IS NULL OR json_valid(original)),   -- risposta del modello com'era
  subject_id         INTEGER REFERENCES entity(id) ON DELETE SET NULL,        -- scheda scelta in revisione
  object_entity_id   INTEGER REFERENCES entity(id) ON DELETE SET NULL,
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now')),
  UNIQUE (source_key, proposal_hash)
);
CREATE INDEX idx_proposal_page    ON proposal(source_key, page_pdf);
CREATE INDEX idx_proposal_status  ON proposal(status);
CREATE INDEX idx_proposal_subject ON proposal(subject_name);
CREATE INDEX idx_proposal_object  ON proposal(object_name);
CREATE INDEX idx_proposal_sid     ON proposal(subject_id);
CREATE INDEX idx_proposal_oid     ON proposal(object_entity_id);

CREATE TABLE highlight (                        -- come pdf_highlights, senza il prefisso hl_
  id          INTEGER PRIMARY KEY,
  proposal_id INTEGER REFERENCES proposal(id) ON DELETE CASCADE,
  source_key  TEXT NOT NULL REFERENCES source(source_key) ON DELETE CASCADE ON UPDATE CASCADE,
  page        INTEGER NOT NULL,
  rects       TEXT CHECK (rects IS NULL OR json_valid(rects)),   -- rettangoli sulla pagina (come hl_rects)
  text        TEXT,
  label       TEXT,
  note        TEXT,
  tags        TEXT,
  marker_x    REAL,
  marker_y    REAL,
  origin      TEXT NOT NULL DEFAULT 'import' CHECK (origin IN ('manual', 'import')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now'))
);
CREATE INDEX idx_highlight_page ON highlight(source_key, page);
CREATE INDEX idx_highlight_prop ON highlight(proposal_id);

-- ── termini nuovi raccolti (facoltativo) ─────────────────────────────────────
CREATE TABLE term_candidate (
  id          INTEGER PRIMARY KEY,
  term        TEXT NOT NULL,
  norm        TEXT NOT NULL,                    -- forma normalizzata (minuscole, senza accenti)
  source_key  TEXT NOT NULL REFERENCES source(source_key) ON DELETE CASCADE ON UPDATE CASCADE,
  pages       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pages)),
  count       INTEGER NOT NULL DEFAULT 1,
  match       TEXT NOT NULL DEFAULT 'nuovo' CHECK (match IN ('nuovo', 'contiene', 'presente')),
  entry_id    INTEGER,                          -- voce del glossario condiviso (altro file)
  entry_lemma TEXT,
  decision    TEXT NOT NULL DEFAULT 'da_decidere' CHECK (decision IN ('da_decidere', 'aggiungi', 'scarta')),
  note        TEXT,
  UNIQUE (norm, source_key)
);
