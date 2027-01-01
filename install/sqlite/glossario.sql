-- =============================================================================
-- glossario.sql — file SQLite di un glossario condiviso da più letture, formato 1 (2026-12-31)
-- =============================================================================
-- _doc/arch-letture-fonti.md §10.10. Erede semplificato delle tabelle gl_* di SCAENAE (MySQL): stessi nomi di
-- colonna. Le fonti sono indicate con source_key (e il file di lettura da cui viene l'attestazione), non con id
-- di tabelle della ricerca. La vista v_glossario ha le colonne che il lettore legge oggi (come gl_v_foglio).
-- Ogni connessione: PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL.
-- =============================================================================

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,           -- format, kind (= glossario), research, created_at
  value TEXT
);

CREATE TABLE class (                -- classi a cui appartengono le voci (stessi codici dei profili di lettura)
  code        TEXT PRIMARY KEY,
  label_it    TEXT NOT NULL,
  label_en    TEXT,
  parent_code TEXT REFERENCES class(code) ON UPDATE CASCADE,
  definition  TEXT,
  kind        TEXT NOT NULL DEFAULT 'term' CHECK (kind IN ('entity', 'record', 'term')),
  standard    INTEGER NOT NULL DEFAULT 0 CHECK (standard IN (0, 1)),
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE gl_entry (
  id               INTEGER PRIMARY KEY,
  lemma            TEXT NOT NULL,
  lang             TEXT NOT NULL DEFAULT 'it',
  class_code       TEXT REFERENCES class(code) ON UPDATE CASCADE,
  short_definition TEXT,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'reviewed', 'published')),
  use_in_reading   INTEGER NOT NULL DEFAULT 1 CHECK (use_in_reading IN (0, 1)),   -- va al modello durante la lettura
  note             TEXT,
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now')),
  UNIQUE (lemma, lang, class_code)
);
CREATE TRIGGER gl_entry_au AFTER UPDATE ON gl_entry WHEN old.updated_at = new.updated_at BEGIN
  UPDATE gl_entry SET updated_at = strftime('%Y-%m-%dT%H:%M:%S', 'now') WHERE id = new.id;
END;

CREATE TABLE gl_variant (
  id           INTEGER PRIMARY KEY,
  entry_id     INTEGER NOT NULL REFERENCES gl_entry(id) ON DELETE CASCADE,
  form         TEXT NOT NULL,
  lang         TEXT NOT NULL DEFAULT 'it',
  kind         TEXT NOT NULL DEFAULT 'spelling'
               CHECK (kind IN ('spelling', 'plural', 'synonym', 'historical', 'regional', 'translation', 'other')),
  is_preferred INTEGER NOT NULL DEFAULT 0 CHECK (is_preferred IN (0, 1)),
  note         TEXT,
  UNIQUE (entry_id, form, lang)
);
CREATE INDEX idx_gl_variant_form ON gl_variant(form);

CREATE TABLE gl_definition (
  id          INTEGER PRIMARY KEY,
  entry_id    INTEGER NOT NULL REFERENCES gl_entry(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL DEFAULT 'reworked' CHECK (kind IN ('source', 'reworked')),
  lang        TEXT NOT NULL DEFAULT 'it',
  text        TEXT NOT NULL,
  source_key  TEXT,                             -- fonte da cui viene la definizione
  source_text TEXT,                             -- riferimento leggibile (autore, titolo)
  locator     TEXT,                             -- pagina o altro
  sort_order  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE gl_attestation (
  id          INTEGER PRIMARY KEY,
  entry_id    INTEGER NOT NULL REFERENCES gl_entry(id) ON DELETE CASCADE,
  reading_ref TEXT,                             -- file di lettura da cui viene (mod_id o nome del file)
  source_key  TEXT NOT NULL,
  source_text TEXT,
  page_key    TEXT,
  form_used   TEXT,                             -- forma trovata nel testo
  quote       TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%S', 'now'))
);
CREATE INDEX idx_gl_attestation_entry ON gl_attestation(entry_id);

CREATE TABLE gl_relation (
  id               INTEGER PRIMARY KEY,
  entry_id         INTEGER NOT NULL REFERENCES gl_entry(id) ON DELETE CASCADE,
  related_entry_id INTEGER NOT NULL REFERENCES gl_entry(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('synonym', 'part_of', 'broader', 'see_also')),
  note             TEXT,
  UNIQUE (entry_id, related_entry_id, kind)
);

-- colonne che il lettore legge (come gl_v_foglio di SCAENAE): id, voce, varianti (separate da ;, lingua fra parentesi
-- se non italiano), definizione_breve, classe, usa
CREATE VIEW v_glossario AS
SELECT e.id, e.lemma AS voce,
       (SELECT group_concat(v.form || CASE WHEN v.lang <> 'it' THEN ' (' || v.lang || ')' ELSE '' END, '; ')
          FROM gl_variant v WHERE v.entry_id = e.id) AS varianti,
       e.short_definition AS definizione_breve, e.class_code AS classe,
       CASE WHEN e.use_in_reading = 1 THEN 'sì' ELSE 'no' END AS usa,
       e.status AS stato,
       (SELECT count(*) FROM gl_attestation a WHERE a.entry_id = e.id) AS attestazioni
FROM gl_entry e;
