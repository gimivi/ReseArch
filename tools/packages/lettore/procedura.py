r"""Lettura di una fonte con il profilo di un file SQLite di lettura → risultati.sqlite (2026-12-31).

Procedura certificata «lettore» della coda di ReseArch e uso locale, con lo stesso codice di lettore.py
(_doc/arch-lettore-procedura.md). Una fonte per volta; il risultato ha il formato del file di lettura (solo le
tabelle source, run, page, proposal, highlight, term_candidate di questa fonte) e la piattaforma lo aggiunge al
file con «Aggiungi letture da un file…» o da sola alla fine del lavoro.

Uso locale (Ollama del computer):
    py procedura.py --lettura mia_lettura.sqlite --pdf Fonti\libro.pdf --fonte libro --pagine 140-150
        [--titolo "…"] [--autore "…"] [--anno 1638] [--immagine] [--doppia] [--glossario glossario.sqlite]
        [--letture persone,luoghi] [--modello qwen3.8:27b] [--verifica gemma4:26b] [--termini] [--rifai]
        [--ollama http://localhost:11434] [--lavoro cartella] [--uscita risultati.sqlite]
Dalla coda (worker, run_proc): --input in --output out --params params.json --ollama URL
    params.json  values: fonte {source_key, title, author, year, kind, method, double_page, mod_id}, pagine, letture,
                         modello, modello_verifica, termini_nuovi, rifai, run_on
                 files:  profilo (profilo.json, estratto dal file di lettura), fonte (il PDF), glossario (facoltativo)
Il lavoro di ogni fase resta nella cartella di lavoro: rilanciando si riprende da dove si era fermato.
Righe «PROGRESS n messaggio» per la barra della piattaforma.
"""
import argparse, hashlib, json, os, socket, sqlite3, sys, threading, time

QUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, QUI)
import lettore as L

VERSIONE = "2026-12-31b"
CAMPI_ETICHETTE = {"role": "ruolo", "when": "quando", "theatre": "teatro", "place": "luogo", "cited_source": "fonte citata"}


# ─── profilo ──────────────────────────────────────────────────────────────────

def profilo_da_sqlite(percorso_db):
    """Il profilo del file di lettura (formato 3) nella forma di profilo.json, la stessa che prepara la piattaforma."""
    db = sqlite3.connect(f"file:{percorso_db}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    try:
        meta = {r["key"]: r["value"] for r in db.execute("SELECT key, value FROM meta")}
        if meta.get("kind") != "lettura":
            sys.exit(f"{percorso_db}: non è un file di lettura (meta.kind = {meta.get('kind')!r}).")
        if int(meta.get("format") or 0) < 3:
            sys.exit(f"{percorso_db}: formato {meta.get('format')}, serve il 3 (si aggiorna da solo aprendolo con l'App SQT).")
        return {
            "format": 3, "meta": meta,
            "profile": {r["key"]: r["value"] for r in db.execute("SELECT key, value FROM profile")},
            "classes": [dict(r) for r in db.execute("SELECT * FROM class ORDER BY sort_order, code")],
            "properties": [dict(r) for r in db.execute("SELECT * FROM property ORDER BY code")],
            "readings": [dict(r) for r in db.execute("SELECT * FROM reading ORDER BY sort_order, code")],
        }
    finally:
        db.close()


def _schema(v, speciali, campi, massimo):
    """Schema JSON della risposta di una lettura: stessa logica di build() (profilo_da_file.py, api/reading_profile.php)."""
    sogg = v["classi"] + [s["code"] for s in speciali if s["use"] in ("both", "subject")]
    ogg = v["classi"] + [s["code"] for s in speciali if s["use"] in ("both", "object")]
    ent = lambda enum: {"type": "object", "properties": {"name": {"type": "string"}, "class": {"type": "string", "enum": enum}},
                        "required": ["name", "class"]}
    props = {"quote": {"type": "string"}, "subject": ent(sogg), "relation": {"type": "string", "enum": v["relazioni"]},
             "object": ent(ogg)}
    for f in campi:
        props[f["name"]] = {"type": "string", "enum": f["values"]} if f["type"] == "enum" else {"type": "string"}
    return {"type": "object", "properties": {"proposals": {"type": "array", "maxItems": massimo,
            "items": {"type": "object", "properties": props, "required": list(props)}}}, "required": ["proposals"]}


def profilo_lettore(pj):
    """Dal profilo.json al dizionario del lettore (L.imposta_profilo)."""
    pr = pj["profile"]
    js = lambda k, d: json.loads(pr[k]) if pr.get(k) else d
    speciali, campi = js("special_classes", []), js("fields", [])
    massimo = int(pr.get("max_proposals") or 25)
    letture = {}
    for r in pj["readings"]:
        letture[r["code"]] = {"titolo": r["title"], "domanda": r["question"], "classi": json.loads(r["classes"] or "[]"),
                              "relazioni": json.loads(r["relations"] or "[]"), "attiva": bool(r["active"])}
    cr = {"classi": {c["code"]: c.get("definition") or c.get("label_it") or "" for c in pj["classes"]},
          "relazioni": {p["code"]: p.get("definition") or p.get("label_it") or "" for p in pj["properties"]}}
    with open(os.path.join(QUI, "schema", "verifica.schema.json"), encoding="utf-8") as f:
        schema_verifica = json.load(f)
    nomi = [f["name"] for f in campi]
    return {
        "comuni": pr.get("rules", ""), "trascrizione": pr.get("transcription", ""), "verifica": pr.get("verification", ""),
        "letture": letture, "cr": cr, "speciali": speciali,
        "schemi": {k: _schema(v, speciali, campi, massimo) for k, v in letture.items()},
        "schema_verifica": schema_verifica,
        "campi_verifica": [(k, CAMPI_ETICHETTE[k]) for k in nomi if k in CAMPI_ETICHETTE],
        "impronta_extra": json.dumps([speciali, campi, massimo, pr.get("transcription", ""), pr.get("verification", "")],
                                     ensure_ascii=False, sort_keys=True),
        "_campi": campi, "_modelli": js("models", {}), "_opzioni": js("ollama_options", {}),
    }


def termini_glossario(righe):
    """Voci del glossario (righe di v_glossario: id, voce, varianti, definizione_breve, classe, usa) per il lettore."""
    import re
    termini = []
    for r in righe:
        voce = (r.get("voce") or "").strip()
        if not voce:
            continue
        forme = [voce] + [re.sub(r"\s*\([a-z]{2,3}\)\s*$", "", v).strip() for v in (r.get("varianti") or "").split(";")]
        termini.append({"id": str(r.get("id") or ""), "voce": voce,
                        "varianti": sorted({f.lower().strip(" .'’") for f in forme if len(f.strip()) > 2}),
                        "classe": r.get("classe") or "", "definizione": r.get("definizione_breve") or "", "fonte": "",
                        "lettura": str(r.get("usa") or "sì").lower() not in ("no", "n", "0", "false", "falso")})
    return termini


def glossario_da_sqlite(percorso_db):
    db = sqlite3.connect(f"file:{percorso_db}?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in db.execute("SELECT * FROM v_glossario")]
    finally:
        db.close()


# ─── avanzamento per la piattaforma ───────────────────────────────────────────

class Progress:
    """Ogni 5 secondi «PROGRESS n messaggio» (run_proc del worker lo mostra nella barra del lavoro)."""
    PESI = {"testo": (0, 10), "lettura": (10, 85), "verifica": (85, 100)}

    def __init__(self, immagine):
        if immagine:
            self.PESI = {"testo": (0, 40), "lettura": (40, 90), "verifica": (90, 100)}
        self.attivo = True
        threading.Thread(target=self._ciclo, daemon=True).start()

    def _ciclo(self):
        while self.attivo:
            time.sleep(5)
            s = dict(L.AV.s) if L.AV else {}
            a, b = self.PESI.get(s.get("fase", ""), (0, 0))
            frac = s["n"] / s["tot"] if s.get("tot") else 0
            print(f"PROGRESS {int(a + (b - a) * frac)} {s.get('fase', '')} {s.get('n', 0)}/{s.get('tot', 0)} "
                  f"pag. {s.get('pagina', '')} {s.get('lettura', '')}".rstrip(), flush=True)


# ─── risultati.sqlite ─────────────────────────────────────────────────────────

DDL = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE source (source_key TEXT PRIMARY KEY, title TEXT NOT NULL, author TEXT, year INTEGER, kind TEXT,
  text_mode TEXT NOT NULL DEFAULT 'pdf', double_page INTEGER NOT NULL DEFAULT 0, pdf_sha256 TEXT, pdf_name TEXT,
  mod_id INTEGER, pages INTEGER);
CREATE TABLE run (id INTEGER PRIMARY KEY, source_key TEXT NOT NULL, reading_code TEXT, model TEXT, verify_model TEXT,
  profile_hash TEXT, run_on TEXT, started_at TEXT, finished_at TEXT, outcome TEXT NOT NULL, pages_done INTEGER, message TEXT,
  pages_read TEXT);
CREATE TABLE page (id INTEGER PRIMARY KEY, source_key TEXT NOT NULL, page_pdf INTEGER NOT NULL, page_printed TEXT,
  text TEXT NOT NULL DEFAULT '', UNIQUE (source_key, page_pdf));
CREATE TABLE proposal (id INTEGER PRIMARY KEY, source_key TEXT NOT NULL, proposal_hash TEXT NOT NULL, page_key TEXT,
  page_pdf INTEGER, page_printed TEXT, readings TEXT, model TEXT, quote TEXT NOT NULL, subject_name TEXT,
  subject_class TEXT, relation TEXT, object_name TEXT, object_class TEXT, mode TEXT, role TEXT, when_text TEXT,
  place_text TEXT, term TEXT, cited_source TEXT, model_note TEXT, quote_match TEXT, quote_gaps INTEGER NOT NULL DEFAULT 0,
  missing_names TEXT, verify_outcome TEXT, verify_reason TEXT, verify_model TEXT, position_precision TEXT,
  original TEXT, UNIQUE (source_key, proposal_hash));
CREATE TABLE highlight (id INTEGER PRIMARY KEY, proposal_hash TEXT, source_key TEXT NOT NULL, page INTEGER NOT NULL,
  rects TEXT, text TEXT, origin TEXT NOT NULL DEFAULT 'import');
CREATE TABLE term_candidate (id INTEGER PRIMARY KEY, term TEXT NOT NULL, norm TEXT NOT NULL, source_key TEXT NOT NULL,
  pages TEXT NOT NULL DEFAULT '[]', count INTEGER NOT NULL DEFAULT 1, match TEXT NOT NULL DEFAULT 'nuovo',
  entry_id INTEGER, entry_lemma TEXT, UNIQUE (norm, source_key));
"""
COLONNE_FISSE = {"quote", "subject", "relation", "object"}


def scrivi_risultati(dest, fonte, info, indice, testi, proposte, verifiche, termini_n, campi, run):
    if os.path.exists(dest):
        os.remove(dest)
    db = sqlite3.connect(dest)
    db.executescript(DDL)
    q = lambda sql, *a: db.execute(sql, a)
    for k, v in (("kind", "risultati"), ("format", "3"), ("program", f"procedura.py {VERSIONE} / lettore.py {L.VERSIONE_PROGRAMMA}"),
                 ("profile_hash", run["profile_hash"]), ("created_at", time.strftime("%Y-%m-%dT%H:%M:%S"))):
        q("INSERT INTO meta VALUES (?, ?)", k, v)
    q("INSERT INTO source VALUES (?,?,?,?,?,?,?,?,?,?,?)", fonte["id"], info.get("title") or fonte["id"], info.get("author"),
      info.get("year"), info.get("kind"), fonte["testo"], 1 if fonte.get("doppia_pagina") else 0, info["pdf_sha256"],
      os.path.basename(fonte["file"]), info.get("mod_id"), len({p["pdf"] for p in indice}))
    # pagine: le due metà di una pagina doppia stanno in una riga (page_pdf è il numero della pagina del file)
    per_pdf = {}
    for p in indice:
        per_pdf.setdefault(p["pdf"], []).append(p)
    for pdf, parti in per_pdf.items():
        q("INSERT INTO page (source_key, page_pdf, page_printed, text) VALUES (?,?,?,?)", fonte["id"], pdf,
          "/".join(x["stampata"] for x in parti if x["stampata"]) or None, "\n\n".join(testi[x["id"]] for x in parti))
    colonna = {f["name"]: f.get("column") for f in campi if f.get("column")}
    for x in proposte:
        v = verifiche.get(x["id"]) or {}
        trov = x.get("trovata", 0)
        nomi = [a.split(": ", 1)[1] for a in x.get("avvisi", []) if a.startswith("nome non nel testo")]
        riga = {"source_key": fonte["id"], "proposal_hash": x["id"], "page_key": x["pagina"], "page_pdf": x["pdf"],
                "page_printed": next((p["stampata"] for p in indice if p["id"] == x["pagina"]), None) or None,
                "readings": ",".join(x["letture"]), "model": run["model"], "quote": x["quote"],
                "subject_name": x["subject"]["name"], "subject_class": x["subject"]["class"], "relation": x["relation"],
                "object_name": x["object"]["name"], "object_class": x["object"]["class"],
                "quote_match": "exact" if trov >= 1 else ("near" if trov >= .9 else "not_found"),
                "quote_gaps": 1 if any("salti" in a for a in x.get("avvisi", [])) else 0,
                "missing_names": "; ".join(nomi) or None, "verify_outcome": v.get("esito"), "verify_reason": v.get("motivo"),
                "verify_model": v.get("modello"), "position_precision": (x.get("posizione") or {}).get("precisione"),
                "original": json.dumps({k: x[k] for k in x if k in COLONNE_FISSE or k in colonna or k in
                                        {f["name"] for f in campi}}, ensure_ascii=False)}
        for nome, col in colonna.items():
            if x.get(nome) not in (None, ""):
                riga[col] = x[nome]
        q(f"INSERT OR IGNORE INTO proposal ({', '.join(riga)}) VALUES ({', '.join('?' * len(riga))})", *riga.values())
        pos = x.get("posizione") or {}
        if pos.get("rects"):
            q("INSERT INTO highlight (proposal_hash, source_key, page, rects, text) VALUES (?,?,?,?,?)", x["id"], fonte["id"],
              pos["pagina_pdf"], json.dumps(pos["rects"]), x["quote"])
    STATI = {"glossario": "presente", "contiene": "contiene", "nuovo": "nuovo"}
    for t in termini_n:
        q("INSERT OR IGNORE INTO term_candidate (term, norm, source_key, pages, count, match, entry_lemma) VALUES (?,?,?,?,?,?,?)",
          t["forma"], L.norm(t["forma"]), fonte["id"], json.dumps(sorted({o["pdf"] for o in t["occorrenze"]})),
          len(t["occorrenze"]), STATI.get(t["stato"], "nuovo"), t["voce"] or None)
    q("INSERT INTO run (source_key, reading_code, model, verify_model, profile_hash, run_on, started_at, finished_at, outcome,"
      " pages_done, message, pages_read) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", fonte["id"], run["readings"], run["model"],
      run["verify_model"], run["profile_hash"], run["run_on"], run["started_at"], time.strftime("%Y-%m-%dT%H:%M:%S"), "done",
      run["pages_done"], run["message"], json.dumps(run["pages_read"]))
    db.commit()
    db.close()


def sha256(percorso_file):
    h = hashlib.sha256()
    with open(percorso_file, "rb") as f:
        for pezzo in iter(lambda: f.read(1 << 20), b""):
            h.update(pezzo)
    return h.hexdigest()


# ─── principale ───────────────────────────────────────────────────────────────

def leggi_argomenti():
    ap = argparse.ArgumentParser(description="Lettura di una fonte con il profilo di un file SQLite di lettura")
    ap.add_argument("--params"); ap.add_argument("--input"); ap.add_argument("--output")
    ap.add_argument("--ollama", default="")
    ap.add_argument("--lettura", help="file SQLite di lettura (profilo)"); ap.add_argument("--pdf"); ap.add_argument("--fonte")
    ap.add_argument("--titolo"); ap.add_argument("--autore"); ap.add_argument("--anno", type=int)
    ap.add_argument("--immagine", action="store_true"); ap.add_argument("--doppia", action="store_true")
    ap.add_argument("--glossario"); ap.add_argument("--pagine", default=""); ap.add_argument("--letture", default="")
    ap.add_argument("--modello"); ap.add_argument("--verifica"); ap.add_argument("--termini", action="store_true")
    ap.add_argument("--rifai", action="store_true"); ap.add_argument("--lavoro"); ap.add_argument("--uscita")
    return ap.parse_args()


def main():
    a = leggi_argomenti()
    print(f"procedura.py {VERSIONE} (lettore.py {L.VERSIONE_PROGRAMMA})", flush=True)
    if a.params:                                       # dalla coda: run_proc del worker
        with open(a.params, encoding="utf-8") as f:
            par = json.load(f)
        val, files = par.get("values") or {}, par.get("files") or {}
        with open(files["profilo"], encoding="utf-8") as f:
            pj = json.load(f)
        glossario = []
        if files.get("glossario"):
            with open(files["glossario"], encoding="utf-8") as f:
                glossario = json.load(f)
        info = dict(val.get("fonte") or {})
        pdf, lavoro = files["fonte"], os.getcwd()
        uscita = os.path.join(a.output, "risultati.sqlite")
        opz_pag, opz_let = str(val.get("pagine") or ""), str(val.get("letture") or "")
        modello, verifica = val.get("modello"), val.get("modello_verifica")
        termini_on, rifai, run_on = bool(val.get("termini_nuovi")), bool(val.get("rifai")), val.get("run_on") or socket.gethostname()
    else:                                              # uso locale
        if not (a.lettura and a.pdf and a.fonte):
            sys.exit("Uso locale: --lettura file.sqlite --pdf file.pdf --fonte chiave (vedi l'intestazione del programma).")
        pj = profilo_da_sqlite(a.lettura)
        glossario = glossario_da_sqlite(a.glossario) if a.glossario else []
        info = {"source_key": a.fonte, "title": a.titolo, "author": a.autore, "year": a.anno,
                "method": "immagine" if a.immagine else "pdf", "double_page": a.doppia}
        pdf = os.path.abspath(a.pdf)
        lavoro = os.path.abspath(a.lavoro or os.path.join(os.path.dirname(os.path.abspath(a.lettura)), "lavoro_lettura"))
        uscita = os.path.abspath(a.uscita or os.path.join(lavoro, f"risultati_{a.fonte}.sqlite"))
        opz_pag, opz_let, modello, verifica = a.pagine, a.letture, a.modello, a.verifica
        termini_on, rifai, run_on = a.termini, a.rifai, "locale"

    chiave = str(info.get("source_key") or "")
    if not chiave or not all(c.isalnum() or c in "_-" for c in chiave):
        sys.exit(f"Chiave della fonte non valida: {chiave!r} (lettere, cifre, _ e -).")
    if not os.path.isfile(pdf):
        sys.exit(f"PDF non trovato: {pdf}")
    prof = profilo_lettore(pj)
    if opz_let:
        scelte = [x.strip() for x in opz_let.split(",") if x.strip()]
        ignote = [x for x in scelte if x not in prof["letture"]]
        if ignote:
            sys.exit("Letture sconosciute nel profilo: " + ", ".join(ignote))
        for k, v in prof["letture"].items():
            v["attiva"] = k in scelte
    if not any(v["attiva"] for v in prof["letture"].values()):
        sys.exit("Nessuna lettura attiva nel profilo.")
    prof["schemi"] = {k: s for k, s in prof["schemi"].items() if prof["letture"][k]["attiva"]}
    L.imposta_profilo(prof)

    # il lettore lavora nella cartella di lavoro: lavoro\<fonte>\… (ripresa da lì)
    os.makedirs(lavoro, exist_ok=True)
    L.QUI = lavoro
    mod = prof["_modelli"]
    cfg = {"modelli": {"lettura": modello or mod.get("reading") or "qwen3.8:27b",
                       "verifica": verifica or mod.get("verification") or "gemma4:26b",
                       "trascrizione": mod.get("transcription") or modello or "qwen3.8:27b"}}
    opz = prof["_opzioni"] or {"num_ctx": 8192, "temperature": 0, "seed": 1}
    fonte = {"id": chiave, "file": pdf, "testo": "immagine" if info.get("method") == "immagine" else "pdf",
             "doppia_pagina": bool(info.get("double_page"))}
    L.imposta_servizio({"tipo": "ollama", "url": a.ollama or "http://localhost:11434"})
    servono = {cfg["modelli"]["lettura"], cfg["modelli"]["verifica"]}
    if fonte["testo"] == "immagine":
        servono.add(cfg["modelli"]["trascrizione"])
    L.controlla_ollama(servono)
    os.makedirs(L.percorso("lavoro", chiave), exist_ok=True)
    L.REGISTRO = L.percorso("lavoro", chiave, "registro.log")
    info["pdf_sha256"] = sha256(pdf)
    L.AV = L.Avanzamento()
    L.AV.imposta(fonte=chiave)
    prog = Progress(fonte["testo"] == "immagine")
    inizio = time.strftime("%Y-%m-%dT%H:%M:%S")
    L.registra(f"procedura: pagine {opz_pag or 'tutte'}, letture {opz_let or 'attive'}, modelli {cfg['modelli']}")
    try:
        indice = L.fase_testo(fonte, cfg, opz)
        filtro = L.filtro_pagine(opz_pag)
        versione = L.fase_lettura(fonte, cfg, opz, indice, filtro, rifai, termini_glossario(glossario))
        proposte, testi = L.raccogli(fonte, indice)
        verifiche = L.fase_verifica(fonte, cfg, opz, proposte, testi) if proposte else {}
        termini_n = L.termini_nuovi(proposte, termini_glossario(glossario)) if termini_on else []
        lette = [p for p in indice if filtro(p)]
        run = {"readings": opz_let or None, "model": cfg["modelli"]["lettura"], "verify_model": cfg["modelli"]["verifica"],
               "profile_hash": versione, "run_on": run_on, "started_at": inizio, "pages_done": len(lette),
               # mezze pagine rilette (chiavi come «0054b»: con le pagine doppie il numero del PDF non basta)
               "pages_read": sorted(p["id"] for p in lette),
               "message": f"{len(proposte)} proposte da {len(lette)} pagine"}
        os.makedirs(os.path.dirname(uscita), exist_ok=True)
        scrivi_risultati(uscita, fonte, info, indice, testi, proposte, verifiche, termini_n, prof["_campi"], run)
        prog.attivo = False
        L.AV.chiudi()
        print(f"PROGRESS 100 {len(proposte)} proposte", flush=True)
        print(f"Fatto: {len(proposte)} proposte da {len(lette)} pagine → {uscita}", flush=True)
        L.registra(f"fine: {len(proposte)} proposte → {uscita}")
    except KeyboardInterrupt:
        L.FERMA.set()
        prog.attivo = False
        L.AV.chiudi()
        print("Interrotto: il lavoro fatto è salvato, rilanciando si riprende.", flush=True)
        sys.exit(130)


if __name__ == "__main__":
    main()
