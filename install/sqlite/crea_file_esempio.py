#!/usr/bin/env python3
"""Genera lettura_esempio.sqlite: il file di lettura vuoto (formato 2) con pochi dati INVENTATI, per provare l'App SQT
(_doc/module-sqt-sqlite.md): due fonti, alcune pagine, proposte da rivedere, schede con nomi e Wikidata, termini.

    python crea_file_esempio.py [cartella di uscita]     (predefinita: la cartella di questo file)

Le citazioni sono inventate: le fonti si chiamano «[ESEMPIO] …» e meta.example = 1, perché il file non si confonda
con una lettura vera (né finisca importato in una ricerca). Parte da lettura_vuoto.sqlite (crea_file_vuoti.py).
"""
import json
import os
import shutil
import sqlite3
import sys

QUI = os.path.dirname(os.path.abspath(__file__))

FONTI = [
    ("esempio_a", "[ESEMPIO] Cronaca teatrale immaginaria", "Autore di esempio", 1700),
    ("esempio_b", "[ESEMPIO] Trattato di scenografia immaginario", "Altro autore di esempio", 1711),
]

PAGINE = [
    ("esempio_a", 1, "1", "Nell'anno 1652 si rappresentò nel teatro della città una favola in musica con macchine "
                         "e mutazioni di scena, inventate dall'ingegnere della corte."),
    ("esempio_a", 2, "2", "Il palcoscenico aveva sette quinte per parte e un fondale dipinto con la veduta del porto."),
    ("esempio_b", 1, "11", "Le quinte si muovono sui carretti sotto il palco, tirate da un solo argano."),
    ("esempio_b", 2, "12", "La sala misura sessanta braccia di lunghezza e ventiquattro di larghezza."),
]

SCHEDE = [  # (classe, nome, descrizione, nomi alternativi)
    ("Person", "Ingegnere della corte (esempio)", "Persona inventata per la prova.", ["l'ingegnere", "ingegnere della corte"]),
    ("Building", "Teatro della città (esempio)", "Edificio inventato per la prova.", ["teatro della città"]),
    ("Event", "Favola in musica del 1652 (esempio)", None, ["favola in musica"]),
]

# (fonte, hash, pagina_pdf, pagina, letture, citazione, soggetto, classe, relazione, oggetto, classe_oggetto,
#  ruolo, quando, luogo, citazione_trovata, verifica, stato)
PROPOSTE = [
    ("esempio_a", "a1", 1, "1", "eventi", "si rappresentò nel teatro della città una favola in musica",
     "favola in musica", "Event", "takesPlaceAt", "teatro della città", "Building", None, "1652", "teatro della città",
     "exact", "ok", "proposed"),
    ("esempio_a", "a2", 1, "1", "persone", "macchine e mutazioni di scena, inventate dall'ingegnere della corte",
     "ingegnere della corte", "Person", "PARTECIPA", "favola in musica", "Event", "inventore delle macchine", "1652",
     None, "exact", "ok", "proposed"),
    ("esempio_a", "a3", 2, "2", "luoghi", "Il palcoscenico aveva sette quinte per parte",
     "teatro della città", "Building", "hasSpatialPart", "palcoscenico", "Space", None, None, None,
     "exact", "ok", "accepted"),
    ("esempio_b", "b1", 1, "11", "dominio", "Le quinte si muovono sui carretti sotto il palco",
     "quinte", "Space", "ALTRO", "carretti", None, None, None, None, "near", "dubbio", "doubtful"),
    ("esempio_b", "b2", 2, "12", "misure", "La sala misura sessanta braccia di lunghezza",
     "sala", "Space", "MISURA", "60 braccia (lunghezza)", "Measure", None, None, None, "exact", "ok", "proposed"),
    ("esempio_b", "b3", 2, "12", "persone", "ventiquattro di larghezza",
     "ventiquattro", "Person", "ESISTE", None, None, None, None, None, "not_found", "errata", "rejected"),
]

EVIDENZE = [  # (proposta, pagina, (x, y, w, h), testo): una per stato, più una senza proposta
    ("a1", 1, (0.12, 0.20, 0.70, 0.03), "si rappresentò nel teatro della città una favola in musica"),
    ("a2", 1, (0.12, 0.26, 0.62, 0.03), "macchine e mutazioni di scena, inventate dall'ingegnere della corte"),
    ("a3", 2, (0.12, 0.18, 0.55, 0.03), "Il palcoscenico aveva sette quinte per parte"),
    (None, 2, (0.12, 0.30, 0.40, 0.03), "un fondale dipinto con la veduta del porto"),
]

TERMINI = [  # (termine, norm, fonte, pagine, conteggio, confronto)
    ("quinte", "quinte", "esempio_a", "[2]", 1, "presente"),
    ("quinte", "quinte", "esempio_b", "[1]", 1, "presente"),
    ("mutazioni di scena", "mutazioni di scena", "esempio_a", "[1]", 1, "nuovo"),
    ("carretti", "carretti", "esempio_b", "[1]", 1, "nuovo"),
    ("argano", "argano", "esempio_b", "[1]", 1, "contiene"),
]


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else QUI
    dest = os.path.join(out, "lettura_esempio.sqlite")
    shutil.copyfile(os.path.join(QUI, "lettura_vuoto.sqlite"), dest)
    db = sqlite3.connect(dest)
    db.execute("PRAGMA foreign_keys = ON")
    db.execute("INSERT OR REPLACE INTO meta (key, value) VALUES ('example', '1')")
    for k, t, a, y in FONTI:
        db.execute("INSERT INTO source (source_key, title, author, year) VALUES (?, ?, ?, ?)", (k, t, a, y))
    db.executemany("INSERT INTO page (source_key, page_pdf, page_printed, text) VALUES (?, ?, ?, ?)", PAGINE)
    ids = []
    for cl, nome, desc, alt in SCHEDE:
        cur = db.execute("INSERT INTO entity (class_code, label, description) VALUES (?, ?, ?)", (cl, nome, desc))
        ids.append(cur.lastrowid)
        db.executemany("INSERT INTO entity_name (entity_id, name) VALUES (?, ?)", [(cur.lastrowid, n) for n in alt])
    db.execute("INSERT INTO entity_external (entity_id, authority, ext_id, status, confidence, method) "
               "VALUES (?, 'wikidata', NULL, 'proposed', NULL, 'esempio')", (ids[0],))
    for p in PROPOSTE:
        db.execute("INSERT INTO proposal (source_key, proposal_hash, page_pdf, page_printed, readings, quote, "
                   "subject_name, subject_class, relation, object_name, object_class, role, when_text, place_text, "
                   "quote_match, verify_outcome, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", p)
    # una proposta già collegata alle schede (come dopo una revisione)
    db.execute("UPDATE proposal SET subject_id = ?, object_entity_id = ? WHERE proposal_hash = 'a1'", (ids[2], ids[1]))
    # evidenziazioni (rettangoli normalizzati 0-1 sulla pagina, come hl_rects): si vedono in un PDF qualunque il cui
    # modello abbia "readings": [{"mod_id": <questo file>, "source_key": "esempio_a"}] (api/pdf_reading_highlights.php)
    pid = {h: i for i, h in db.execute("SELECT id, proposal_hash FROM proposal")}
    for ph, pag, rect, testo in EVIDENZE:
        db.execute("INSERT INTO highlight (proposal_id, source_key, page, rects, text) VALUES (?, ?, ?, ?, ?)",
                   (pid.get(ph), "esempio_a" if (ph or "a").startswith("a") else "esempio_b", pag,
                    json.dumps([dict(zip("xywh", rect))]), testo))
    db.executemany("INSERT INTO term_candidate (term, norm, source_key, pages, count, match) VALUES (?, ?, ?, ?, ?, ?)",
                   TERMINI)
    db.commit()
    db.execute("VACUUM")
    db.close()
    print(f"{dest}  ({os.path.getsize(dest)} byte)")


if __name__ == "__main__":
    main()
