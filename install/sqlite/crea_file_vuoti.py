#!/usr/bin/env python3
"""Genera i file SQLite vuoti di partenza (2026-12-31): _doc/arch-letture-fonti.md §10.7-10.10.

  lettura_vuoto.sqlite   — formato 3: lettura.sql + lettura_viste.sql + profilo standard (anche profilo_standard/): classi di base, relazioni, quattro letture
                           standard (persone, luoghi, eventi, opere e documenti) e due opzionali spente (misure,
                           dominio: le classi del dominio si aggiungono come sottoclassi di quelle di base)
  glossario_vuoto.sqlite — formato 1: glossario.sql + le stesse classi di base

    python crea_file_vuoti.py [cartella di uscita]     (predefinita: la cartella di questo file)

Solo libreria standard di Python. I file esistenti si sostituiscono.
"""
import json
import os
import sqlite3
import sys
import time

QUI = os.path.dirname(os.path.abspath(__file__))
# formato del file per tipo (meta.format): api/sqlite_lib.php (sqt_upgrade) aggiorna i file più vecchi
FORMATO = {"lettura": "3", "glossario": "1"}

# classi di base delle letture standard: (codice, italiano, inglese, genitore, definizione)
CLASSI = [
    ("Person", "Persona", "Person", None, "Essere umano nominato nella fonte."),
    ("Organization", "Organizzazione", "Organization", None, "Gruppo con un nome: compagnia, accademia, istituzione, famiglia."),
    ("Place", "Luogo", "Place", None, "Luogo geografico: città, quartiere, via, regione."),
    ("Building", "Edificio", "Building", "Place", "Costruzione con un nome o una funzione: palazzo, chiesa, teatro."),
    ("Space", "Spazio", "Space", "Place", "Parte di un edificio o di un luogo: sala, cortile, ambiente."),
    ("Event", "Evento", "Event", None, "Ciò che accade in un tempo e in un luogo: festa, inaugurazione, incendio."),
    ("Activity", "Attività", "Activity", "Event", "Azione di qualcuno: costruzione, restauro, progetto, viaggio."),
    ("Work", "Opera", "Work", None, "Creazione intellettuale o artistica: dramma, libretto, musica, dipinto."),
    ("Document", "Documento", "Document", None, "Testimonianza materiale citata: lettera, disegno, cronaca, inventario, stampa."),
    ("Measure", "Misura", "Measure", None, "Quantità con unità riferita a qualcosa: lunghezza, numero, costo."),
]

# relazioni di base: (codice, italiano, inglese, tipo, dominio, codominio, definizione)
RELAZIONI = [
    ("PARTECIPA", "partecipa a", "participates in", "object", "Person", "Event",
     "Una persona o organizzazione ha un ruolo in un evento, un'attività o un'opera (il ruolo nel campo role)."),
    ("createdContent", "crea", "created", "object", "Person", "Work",
     "Una persona o organizzazione è autrice di un'opera o di un documento."),
    ("takesPlaceAt", "avviene in", "takes place at", "object", "Event", "Place",
     "Un evento o un'attività avviene in un luogo, edificio o spazio."),
    ("locatedIn", "si trova in", "located in", "object", "Building", "Place",
     "Un edificio o uno spazio si trova in un luogo."),
    ("hasSpatialPart", "comprende", "has spatial part", "object", "Building", "Space",
     "Un edificio o uno spazio comprende un altro spazio."),
    ("documents", "documenta", "documents", "object", "Document", None,
     "Un documento testimonia qualcosa (persona, evento, opera, edificio)."),
    ("MISURA", "misura", "measures", "data", None, "Measure",
     "Valore numerico con unità riferito a qualcosa: il valore com'è scritto in object.name, la grandezza in role."),
    ("ESISTE", "esiste", "exists", "data", None, None,
     "La fonte attesta che qualcosa esisteva (senza altra relazione)."),
    ("ALTRO", "altro", "other", "object", None, None,
     "Relazione che non rientra nelle altre: spiegarla a parole nel campo note."),
]

# letture: (codice, titolo, domanda, classi, relazioni, standard, attiva)
LETTURE = [
    ("persone", "Persone e organizzazioni",
     "Cerca solo PERSONE E ORGANIZZAZIONI nominate nella pagina e ciò che fecero: con quale ruolo, in quale evento, "
     "attività o opera. Non inventare nomi che non sono nel testo.",
     ["Person", "Organization", "Event", "Activity", "Work", "Document", "Building"],
     ["PARTECIPA", "createdContent", "ALTRO"], 1, 1),
    ("luoghi", "Luoghi ed edifici",
     "Cerca solo LUOGHI, EDIFICI E SPAZI: città, vie, edifici, ambienti, con dove si trovano e di che cosa fanno "
     "parte.",
     ["Place", "Building", "Space"],
     ["locatedIn", "hasSpatialPart", "ESISTE", "ALTRO"], 1, 1),
    ("eventi", "Eventi e date",
     "Cerca solo EVENTI E ATTIVITÀ con la loro data (come è scritta) e il loro luogo: costruzioni, modifiche, "
     "inaugurazioni, rappresentazioni, feste, incendi.",
     ["Event", "Activity", "Work", "Place", "Building", "Space", "Person", "Organization"],
     ["takesPlaceAt", "PARTECIPA", "ALTRO"], 1, 1),
    ("opere_documenti", "Opere e documenti",
     "Cerca solo OPERE E DOCUMENTI citati: titoli di opere, libretti, disegni, lettere, cronache, inventari, "
     "archivi, con chi li fece e che cosa testimoniano.",
     ["Work", "Document", "Person", "Organization", "Event", "Building"],
     ["documents", "createdContent", "ALTRO"], 1, 1),
    ("misure", "Misure e quantità",
     "Cerca solo MISURE, NUMERI E QUANTITÀ con la loro unità, riferiti a edifici, spazi, oggetti o eventi: "
     "riporta il valore com'è scritto.",
     ["Measure", "Building", "Space", "Event", "Activity"],
     ["MISURA"], 0, 0),
    ("dominio", "Oggetti e tecniche del dominio",
     "Lettura del dominio della ricerca: le sue classi si aggiungono come sottoclassi di quelle di base e la "
     "domanda si scrive nel profilo.",
     [], [], 0, 0),
]


def righe_profilo():
    """Profilo standard (cartella profilo_standard/): righe (chiave, valore) della tabella profile."""
    d = os.path.join(QUI, "profilo_standard")
    with open(os.path.join(d, "profilo.json"), encoding="utf-8") as f:
        p = json.load(f)
    testo = lambda n: open(os.path.join(d, n), encoding="utf-8").read().strip()
    righe = [("title", p["title"]), ("rules", testo("regole.md")), ("transcription", testo("trascrizione.md")),
             ("verification", testo("verifica.md")), ("max_proposals", str(p["max_proposals"]))]
    righe += [(k, json.dumps(p[k], ensure_ascii=False)) for k in
              ("special_classes", "reader_relations", "fields", "models", "ollama_options")]
    return righe


def scrivi_sql_profilo():
    """profilo_standard.sql: le stesse righe, per api/sqlite_lib.php (aggiornamento dei file di formato 2 al 3)."""
    q = lambda s: "'" + s.replace("'", "''") + "'"
    corpo = ["-- profilo_standard.sql — GENERATO da crea_file_vuoti.py (non modificare a mano: cambiare profilo_standard/)",
             "CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);"]
    corpo += [f"INSERT OR IGNORE INTO profile (key, value) VALUES ({q(k)}, {q(v)});" for k, v in righe_profilo()]
    with open(os.path.join(QUI, "profilo_standard.sql"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(corpo) + "\n")


def crea(percorso, schemi, kind, letture=True):
    if os.path.exists(percorso):
        os.remove(percorso)
    db = sqlite3.connect(percorso)
    db.execute("PRAGMA foreign_keys = ON")
    for schema in schemi:
        with open(os.path.join(QUI, schema), encoding="utf-8") as f:
            db.executescript(f.read())
    adesso = time.strftime("%Y-%m-%dT%H:%M:%S")
    db.executemany("INSERT INTO meta (key, value) VALUES (?, ?)",
                   [("format", FORMATO[kind]), ("kind", kind), ("created_at", adesso), ("profile_key", "standard"),
                    ("profile_version", "1")])
    if letture:
        db.executemany("INSERT INTO profile (key, value) VALUES (?, ?)", righe_profilo())
    db.executemany("INSERT INTO class (code, label_it, label_en, parent_code, definition, kind, standard, sort_order) "
                   "VALUES (?, ?, ?, ?, ?, ?, 1, ?)",
                   [(c, it, en, par, d, "entity", i) for i, (c, it, en, par, d) in enumerate(CLASSI)])
    if letture:
        db.executemany("INSERT INTO property (code, label_it, label_en, kind, domain_class, range_class, definition, standard) "
                       "VALUES (?, ?, ?, ?, ?, ?, ?, 1)", RELAZIONI)
        db.executemany("INSERT INTO reading (code, title, question, classes, relations, standard, active, sort_order) "
                       "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                       [(c, t, q, json.dumps(cl), json.dumps(rl), st, at, i)
                        for i, (c, t, q, cl, rl, st, at) in enumerate(LETTURE)])
    db.commit()
    db.execute("PRAGMA journal_mode = DELETE")     # file unico, senza -wal accanto (la piattaforma passa a WAL all'uso)
    db.execute("VACUUM")
    db.close()
    return percorso


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else QUI
    os.makedirs(out, exist_ok=True)
    scrivi_sql_profilo()
    for p in (crea(os.path.join(out, "lettura_vuoto.sqlite"), ["lettura.sql", "lettura_viste.sql"], "lettura"),
              crea(os.path.join(out, "glossario_vuoto.sqlite"), ["glossario.sql"], "glossario", letture=False)):
        print(f"{p}  ({os.path.getsize(p)} byte)")


if __name__ == "__main__":
    main()
