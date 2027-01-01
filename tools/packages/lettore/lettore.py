"""Lettura delle fonti per l'ontologia SCAENAE.

Uso (dalla cartella Glossario):
    py lettore.py carandini                 tutte le fasi, riprende da dove si era fermato
    py lettore.py carandini --pagine 140-150   solo le pagine stampate (o PDF) indicate
    py lettore.py carandini --fase pagina   solo una fase: testo, lettura, verifica, pagina
    py lettore.py carandini --rifai         rilegge anche le pagine già lette
    py lettore.py carandini --paralleli auto   più domande insieme (solo col server AI di ReseArch)

Fasi: testo (estrazione o trascrizione) → lettura (sei domande per pagina) → controlli →
verifica (secondo modello) → pagina HTML di revisione. Ogni risultato è salvato subito in
lavoro/<id>/: un'interruzione (Ctrl+C) non perde nulla.
Avanzamento: riga in fondo al terminale e lavoro/avanzamento.html (si aggiorna da sola).

Servizio (voce "servizio" in fonti.json; senza la voce: Ollama locale come prima):
    "servizio": {"tipo": "ollama", "url": "http://localhost:11434"}
    "servizio": {"tipo": "research", "url": "https://…/ReseArch", "token": "rat_…", "classe": "batch"}
Con "research" le domande vanno nella coda del server AI di ReseArch (api/ai_jobs.php), che le
passa alle macchine collegate (Spark, 1080 Ti). Il token si crea nella pagina del profilo
(«Token per programmi»); invece di scriverlo in fonti.json si può mettere nella variabile
d'ambiente RESEARCH_AI_TOKEN. A lavoro concluso il contenuto viene tolto subito dalla coda.

--paralleli (fasi lettura e verifica): 1 = una domanda alla volta (predefinito); N = al più N insieme;
auto = quante ne permettono le macchine accese che hanno il modello (posti batch) e il tetto personale
fissato dal server, ricalcolato ogni minuto. Il tetto lo impone comunque la coda di ReseArch.
Messaggi: macchine accese/spente, modelli caricati/scaricati, cambi del numero di domande insieme.
"""
import argparse, base64, difflib, hashlib, html, json, os, re, socket, sys, threading, time, unicodedata
import urllib.error, urllib.request

import pymupdf as fitz

QUI = os.path.dirname(os.path.abspath(__file__))
OLLAMA = "http://localhost:11434"
SERVIZIO = {"tipo": "ollama"}     # impostato in main() dalla voce "servizio" di fonti.json
fitz.TOOLS.mupdf_display_errors(False)


# ─── utilità ──────────────────────────────────────────────────────────────────

def percorso(*p):
    return os.path.normpath(os.path.join(QUI, *(x.replace("\\", os.sep) for x in p)))   # «\» anche su Linux

def leggi(p):
    with open(percorso(p), encoding="utf-8") as f:
        return f.read()

def leggi_json(p, predefinito=None):
    try:
        with open(percorso(p), encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return predefinito

def scrivi(p, testo):
    p = percorso(p)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(testo)
    os.replace(tmp, p)

def scrivi_json(p, dati):
    scrivi(p, json.dumps(dati, ensure_ascii=False, indent=1))

def impronta(*parti):
    return hashlib.sha1("\x1f".join(map(str, parti)).encode("utf-8")).hexdigest()[:10]

def norm(s):
    """Per confrontare citazioni: minuscole, niente accenti, punteggiatura, a capo e sillabazione."""
    s = re.sub(r"-\s*\n\s*", "", s or "")
    s = unicodedata.normalize("NFKD", s.lower().replace("ſ", "s"))
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^\w]+", " ", s).strip()

def durata(sec):
    sec = int(sec)
    return f"{sec // 3600}h{sec % 3600 // 60:02d}m" if sec >= 3600 else f"{sec // 60}m{sec % 60:02d}s"


# ─── avanzamento ──────────────────────────────────────────────────────────────

class Avanzamento:
    """Riga di stato nel terminale (aggiornata ogni secondo) e pagina avanzamento.html."""

    def __init__(self):
        self.s = {"fonte": "", "fase": "", "pagina": "", "n": 0, "tot": 0, "lettura": "", "token": 0,
                  "t_unita": time.time(), "t_token": None, "t0": time.time(), "fatte": 0, "sec_fatte": 0.0,
                  "nota": "", "errori": [], "ultime": [], "macchina": "", "avvisi": []}
        self.lavori = {}          # domande in corso: chiave → {etichetta, macchina, stato}
        self.macchine = {}        # servizio research: nome → {n, sec, token, tps_somma, tps_n}
        self.lock = threading.Lock()
        self.attivo = True
        threading.Thread(target=self._ciclo, daemon=True).start()

    def imposta(self, **kw):
        with self.lock:
            self.s.update(kw)

    def nuova_unita(self, **kw):
        with self.lock:
            self.s.update(kw, token=0, t_unita=time.time(), t_token=None)

    def token(self, n=1):
        with self.lock:
            self.s["token"] += n
            self.s["t_token"] = time.time()

    def lavoro_inizio(self, chiave, etichetta):
        LOCALE.chiave = chiave
        with self.lock:
            self.lavori[chiave] = {"etichetta": etichetta, "macchina": "", "stato": "invio"}

    def lavoro_stato(self, **kw):
        k = getattr(LOCALE, "chiave", None)
        with self.lock:
            if k in self.lavori:
                self.lavori[k].update(kw)
            if "macchina" in kw:
                self.s["macchina"] = kw["macchina"]

    def lavoro_fine(self):
        k = getattr(LOCALE, "chiave", None)
        with self.lock:
            self.lavori.pop(k, None)
        LOCALE.chiave = None

    def lavoro_misura(self, macchina, sec, token, tps):
        """Domanda finita su una macchina della coda: messaggio con i tempi e somma per macchina."""
        k = getattr(LOCALE, "chiave", None)
        macchina = macchina or "?"
        with self.lock:
            et = (self.lavori.get(k) or {}).get("etichetta", "")
            m = self.macchine.setdefault(macchina, {"n": 0, "sec": 0.0, "token": 0, "tps_somma": 0.0, "tps_n": 0})
            m["n"] += 1
            m["sec"] += sec
            m["token"] += token
            if tps:
                m["tps_somma"] += tps
                m["tps_n"] += 1
        vel = f", {tps:.0f} token/s" if tps else ""
        self.avviso(f"{macchina}: {et} in {sec:.0f} s, {token} token{vel}")

    def righe_macchine(self):
        """Riepilogo per macchina: domande, tempo medio, token/s medi."""
        with self.lock:
            dati = {k: dict(v) for k, v in self.macchine.items()}
        righe = []
        for nome, m in sorted(dati.items(), key=lambda x: -x[1]["n"]):
            tps = f"{m['tps_somma'] / m['tps_n']:.1f}" if m["tps_n"] else "—"
            righe.append((nome, m["n"], m["sec"] / m["n"], tps, m["sec"]))
        return righe

    def avviso(self, testo):
        """Messaggio su una riga sua, sopra la riga di stato; anche nel registro e nella pagina."""
        with self.lock:
            self.s["avvisi"] = (self.s["avvisi"] + [time.strftime("%H:%M ") + testo])[-12:]
        if sys.stdout.isatty():
            larg = max(40, os.get_terminal_size().columns - 1)
            sys.stdout.write("\r" + (time.strftime("%H:%M ") + testo).ljust(larg) + "\n")
            sys.stdout.flush()
        else:
            print(time.strftime("%H:%M ") + testo, flush=True)
        registra(testo)

    def unita_finita(self, sec):
        with self.lock:
            self.s["fatte"] += 1
            self.s["sec_fatte"] += sec

    def errore(self, testo):
        with self.lock:
            self.s["errori"] = (self.s["errori"] + [time.strftime("%H:%M ") + testo])[-8:]
        registra(testo)

    def ultime(self, righe):
        with self.lock:
            self.s["ultime"] = (righe + self.s["ultime"])[:8]

    def _stima(self, s):
        if s["fatte"] == 0 or s["tot"] == 0:
            return "", ""
        resto = (s["tot"] - s["n"]) * s["sec_fatte"] / s["fatte"] / max(1, s.get("insieme", 1))
        return durata(resto), time.strftime("%H:%M", time.localtime(time.time() + resto))

    def riga(self):
        with self.lock:
            s = dict(self.s)
            lavori = [dict(v) for v in self.lavori.values()]
        s["insieme"] = max(1, len(lavori))
        ora = time.time()
        if len(lavori) > 1 or PARALLELI != "1":
            dove = {}
            for v in lavori:
                m = v["macchina"] or v["stato"]
                dove[m] = dove.get(m, 0) + 1
            vel = s["token"] / max(ora - s["t_unita"], 0.1) if s["t_token"] else 0
            elenco = ", ".join(f"{m}×{n}" for m, n in sorted(dove.items())) or "—"
            lim = f"/{SORV.obiettivo}" if SORV and PARALLELI == "auto" else ""
            pct = f"{100 * s['n'] / s['tot']:.1f}%" if s["tot"] else ""
            resto, fine = self._stima(s)
            stima = f" | resta ~{resto}, fine ~{fine}" if resto else ""
            return (f"[{s['fonte']}] {s['fase']} {pct} ({s['n']}/{s['tot']}) | {len(lavori)}{lim} in corso: {elenco} "
                    f"| {vel:.0f} token/s | trascorso {durata(ora - s['t0'])}{stima}"), s
        if s["t_token"]:
            vel = s["token"] / max(ora - s["t_unita"], 0.1)
            vivo = f"{s['token']} token, {vel:.0f}/s, ultimo {ora - s['t_token']:.0f}s fa"
        else:
            vivo = f"attendo il modello da {ora - s['t_unita']:.0f}s"
        resto, fine = self._stima(s)
        pct = f"{100 * s['n'] / s['tot']:.1f}%" if s["tot"] else ""
        stima = f" | resta ~{resto}, fine ~{fine}" if resto else ""
        su = f" su {s['macchina']}" if s["macchina"] else ""
        return (f"[{s['fonte']}] {s['fase']} {pct} ({s['n']}/{s['tot']}) pag. {s['pagina']} "
                f"{s['lettura']}{su} | {vivo} | trascorso {durata(ora - s['t0'])}{stima}"), s

    def _ciclo(self):
        ultimo_html = ultima_riga = 0
        while self.attivo:
            r, s = self.riga()
            if sys.stdout.isatty():
                larg = max(40, os.get_terminal_size().columns - 1)
                sys.stdout.write("\r" + r[:larg].ljust(larg))
                sys.stdout.flush()
            elif time.time() - ultima_riga > 30:      # output rediretto su file: una riga ogni 30 s
                print(r, flush=True)
                ultima_riga = time.time()
            if time.time() - ultimo_html > 4:
                self._html(r, s)
                ultimo_html = time.time()
            time.sleep(1)

    def _html(self, riga, s):
        pct = 100 * s["n"] / s["tot"] if s["tot"] else 0
        err = "".join(f"<li>{html.escape(e)}</li>" for e in s["errori"]) or "<li>nessuno</li>"
        ult = "".join(f"<li>{html.escape(u)}</li>" for u in s["ultime"]) or "<li>—</li>"
        avv = "".join(f"<li>{html.escape(u)}</li>" for u in reversed(s["avvisi"])) or "<li>—</li>"
        mac = ""
        if self.macchine:
            mac = ("<h2>Macchine</h2><table><thead><tr><th scope='col'>Macchina</th><th scope='col'>Domande</th>"
                   "<th scope='col'>Tempo medio</th><th scope='col'>Token/s medi</th><th scope='col'>Tempo totale</th></tr></thead><tbody>"
                   + "".join(f"<tr><td>{html.escape(n)}</td><td>{q}</td><td>{med:.0f} s</td><td>{tps}</td><td>{durata(tot)}</td></tr>"
                             for n, q, med, tps, tot in self.righe_macchine()) + "</tbody></table>")
        bloccato = ""
        if s["t_token"] and time.time() - s["t_token"] > 90:
            bloccato = "<p class='alert'>Nessun token da più di 90 secondi: il modello potrebbe essere bloccato.</p>"
        scrivi(r"lavoro\avanzamento.html", f"""<!doctype html><html lang="it"><head><meta charset="utf-8">
<meta http-equiv="refresh" content="5"><title>{pct:.0f}% {html.escape(s['fonte'])}</title>
<style>body{{font:16px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem;color:#1b1b1b}}
.barra{{height:1.6rem;background:#e6e6e6;border-radius:.4rem;overflow:hidden}}
.barra div{{height:100%;background:#0b6e4f;width:{pct:.1f}%}}code{{background:#f2f2f2;padding:.2rem .4rem;border-radius:.3rem;display:block;white-space:pre-wrap}}
.alert{{background:#fde8e8;color:#8a1c1c;padding:.6rem;border-radius:.4rem}}h2{{font-size:1.05rem;margin-top:1.5rem}}
table{{border-collapse:collapse}}th,td{{border:1px solid #ccc;padding:.25rem .6rem;text-align:left}}</style></head><body>
<h1>Lettura in corso: {html.escape(s['fonte'])}</h1>
<div class="barra" role="progressbar" aria-valuenow="{pct:.0f}" aria-valuemin="0" aria-valuemax="100"><div></div></div>
<p><b>{pct:.1f}%</b> della fase <b>{html.escape(s['fase'])}</b>. Pagina <b>{html.escape(str(s['pagina']))}</b> {html.escape(s['lettura'])}.</p>
{bloccato}<code>{html.escape(riga)}</code>
<p>{html.escape(s['nota'])}</p>
{mac}<h2>Ultime proposte</h2><ul>{ult}</ul><h2>Messaggi</h2><ul>{avv}</ul><h2>Errori recenti</h2><ul>{err}</ul>
<p><small>Aggiornata alle {time.strftime('%H:%M:%S')}. Se l'ora non cambia, il programma non è più in esecuzione.</small></p></body></html>""")

    def chiudi(self):
        self.attivo = False
        r, s = self.riga()
        self._html(r + " | FERMO", s)
        print()
        righe = self.righe_macchine()
        if righe:
            print("Macchine:")
            for n, q, med, tps, tot in righe:
                t = f"  {n}: {q} domande, media {med:.0f} s, {tps} token/s, totale {durata(tot)}"
                print(t)
                registra("macchine:" + t)


AV = None
REGISTRO = None

VERSIONE_PROGRAMMA = "2026-12-31 (profilo in memoria: istruzioni/ oppure il file SQLite di lettura, procedura.py)"
PARALLELI = "1"                   # da --paralleli: "1", "N" o "auto"
FERMA = threading.Event()         # Ctrl+C: le domande in corso si annullano
LOCALE = threading.local()        # chiave della domanda del thread corrente (riga di stato)
SORV = None                       # Sorveglianza delle macchine (solo servizio research)


def registra(testo):
    if REGISTRO:
        with open(REGISTRO, "a", encoding="utf-8") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + testo + "\n")


# ─── profilo (istruzioni della lettura) ───────────────────────────────────────
# (2026-12-31) Le istruzioni stanno in un dizionario: di serie si leggono da istruzioni/ e schema/ come prima
# (SCAENAE, nulla cambia); la procedura certificata (procedura.py) lo riempie dal file SQLite di lettura
# (_doc/arch-lettore-procedura.md §3) con imposta_profilo().
#   comuni, trascrizione, verifica   testi
#   letture   {codice: {domanda, classi, relazioni, attiva, …}}     (come istruzioni/letture.json)
#   cr        {"classi": {codice: definizione}, "relazioni": {codice: definizione}}
#   speciali  [{code, hint, use}]   classi del lettore (DA_CLASSIFICARE, VALORE, NESSUNO)
#   schemi    {codice: schema JSON della risposta}; schema_verifica
#   campi_verifica  [(campo, etichetta)] riportati nell'affermazione da verificare
#   impronta_extra  testo in più per l'impronta (vuoto per SCAENAE: le versioni di oggi non cambiano)

SPECIALI_SCAENAE = [
    {"code": "DA_CLASSIFICARE", "hint": "nessuna delle precedenti", "use": "both"},
    {"code": "VALORE", "hint": "solo come oggetto di MISURA", "use": "object"},
    {"code": "NESSUNO", "hint": "solo come oggetto di ESISTE", "use": "object"},
]
PROFILO = None


def profilo_da_istruzioni():
    letture = leggi_json(r"istruzioni\letture.json")
    return {
        "comuni": leggi(r"istruzioni\00_comuni.md"), "trascrizione": leggi(r"istruzioni\trascrizione.md"),
        "verifica": leggi(r"istruzioni\verifica.md"), "letture": letture,
        "cr": leggi_json(r"istruzioni\classi_relazioni.json"), "speciali": SPECIALI_SCAENAE,
        "schemi": {k: leggi_json(rf"schema\proposte-{k}.schema.json") for k, v in letture.items() if v.get("attiva", True)},
        "schema_verifica": leggi_json(r"schema\verifica.schema.json"),
        "campi_verifica": [("role", "ruolo"), ("when", "quando"), ("theatre", "teatro"), ("cited_source", "fonte citata")],
        "impronta_extra": "",
    }


def imposta_profilo(p):
    global PROFILO
    PROFILO = p


def P():
    global PROFILO
    if PROFILO is None:
        PROFILO = profilo_da_istruzioni()
    return PROFILO


# ─── Ollama ───────────────────────────────────────────────────────────────────

class RispostaFallita(RuntimeError):
    """Nessun tentativo è riuscito. parziale = la parte buona dell'ultima risposta interrotta per ripetizione."""
    def __init__(self, msg, parziale=""):
        super().__init__(msg)
        self.parziale = parziale


def inizio_ripetizione(t):
    """Se il testo finisce in un ciclo (stessa riga o stesso pezzo ripetuto), ritorna dove comincia; altrimenti None."""
    coda = t[-3000:]
    m = re.search(r"(.{8,300}?)(?:\s*\1){5,}\s*$", coda, re.S)
    if m and len(m.group(0)) >= 150:
        return len(t) - len(coda) + m.start()
    righe = [r.strip() for r in coda.splitlines()[-40:] if len(r.strip()) >= 3]
    if len(righe) >= 20 and max(righe.count(r) for r in set(righe)) >= 10:
        doppia = max(set(righe), key=righe.count)
        return t.find(doppia)
    return None


def chiedi(modello, messaggi, schema=None, opzioni=None, max_token=4000, tentativi=3, ripetizioni=False):
    """Chiamata in streaming: ogni token aggiorna l'avanzamento. Ritorna (testo, info).
    ripetizioni=True (testo libero, es. trascrizioni): se il modello entra in un ciclo, la risposta si interrompe.
    Dal secondo tentativo repeat_penalty e un po' di temperatura, perché con temperatura 0 rifarebbe lo stesso."""
    parziale = ""
    for n in range(1, tentativi + 1):
        opz = {**(opzioni or {}), "num_predict": max_token}
        if n > 1:
            opz |= {"repeat_penalty": 1.15, "temperature": 0.3, "seed": n}
        corpo = {"model": modello, "messages": messaggi, "think": False, "stream": True, "keep_alive": "30m", "options": opz}
        if schema:
            corpo["format"] = schema
        testo, info, t0 = [], {}, time.time()
        flusso = pezzi_research(corpo) if SERVIZIO["tipo"] == "research" else pezzi_ollama(corpo)
        try:
            try:
                for pezzo, fine in flusso:
                    if pezzo:
                        testo.append(pezzo)
                        AV.token()
                        if ripetizioni and len(testo) % 40 == 0:
                            i = inizio_ripetizione("".join(testo))
                            if i is not None:
                                parziale = "".join(testo)[:i].rstrip()
                                raise RuntimeError("il modello ripete lo stesso testo: risposta interrotta")
                    if fine is not None:
                        info = fine
            finally:
                flusso.close()   # con la coda di ReseArch: annulla il lavoro se non è finito
            info["secondi"] = round(time.time() - t0, 1)
            if info.get("done_reason") == "length":
                raise RuntimeError(f"risposta troncata a {max_token} token")
            return "".join(testo), info
        except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, RuntimeError, json.JSONDecodeError) as e:
            if FERMA.is_set():
                raise KeyboardInterrupt from None
            AV.errore(f"{modello}: tentativo {n}/{tentativi} fallito: {e}")
            if n < tentativi:
                time.sleep(5 * n)
    raise RispostaFallita("Il modello non ha dato una risposta valida dopo più tentativi", parziale)


# ─── servizi: Ollama locale o coda del server AI di ReseArch ─────────────────

def pezzi_ollama(corpo):
    """Ollama diretto: produce (pezzo di testo, info finale o None)."""
    req = urllib.request.Request(OLLAMA + "/api/chat", json.dumps(corpo).encode(), {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as r:   # 300 s senza dati = bloccato
        for riga in r:
            if not riga.strip():
                continue
            d = json.loads(riga)
            if d.get("error"):
                raise RuntimeError(d["error"])
            fine = None
            if d.get("done"):
                fine = {k: d.get(k) for k in ("done_reason", "eval_count", "prompt_eval_count", "total_duration")}
            yield d.get("message", {}).get("content", ""), fine


def research_api(azione, corpo=None, timeout=60):
    """Chiamata JSON a api/ai_jobs.php col token personale. Ritorna data; errore → RuntimeError."""
    url = f"{SERVIZIO['url']}/api/ai_jobs.php?action={azione}"
    req = urllib.request.Request(url, json.dumps(corpo).encode() if corpo is not None else None,
                                 {"Content-Type": "application/json", "Authorization": "Bearer " + SERVIZIO["token"],
                                  "User-Agent": "lettore.py"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            j = json.load(r)
    except urllib.error.HTTPError as e:
        try:
            j = json.load(e)
        except Exception:
            raise RuntimeError(f"ReseArch: HTTP {e.code}") from None
    except json.JSONDecodeError:
        raise RuntimeError("ReseArch: risposta non valida (non JSON)") from None
    if not j.get("success"):
        raise RuntimeError("ReseArch: " + str(j.get("error")))
    return j.get("data")


def pezzi_research(corpo):
    """Coda del server AI di ReseArch: manda il lavoro, legge la risposta in streaming
    (api/stream/ai_job.php, righe NDJSON) e produce (pezzo, info finale o None).
    Se il ciclo si interrompe prima della fine (ripetizioni, errore, Ctrl+C) il lavoro viene annullato;
    a lavoro finito il contenuto viene tolto subito dalla coda (forget)."""
    params = {k: corpo[k] for k in ("messages", "think", "options", "format", "keep_alive") if k in corpo}
    job = research_api("submit", {"class": SERVIZIO.get("classe", "batch"), "kind": "chat",
                                  "model": corpo["model"], "params": params})["job_id"]
    AV.lavoro_stato(stato="in coda", macchina="")
    finito, o, ot, macchina = False, 0, 0, ""
    try:
        while True:
            url = f"{SERVIZIO['url']}/api/stream/ai_job.php?id={job}&o={o}&ot={ot}"
            req = urllib.request.Request(url, headers={"Authorization": "Bearer " + SERVIZIO["token"], "User-Agent": "lettore.py"})
            ancora = False
            # il server manda un ping ogni ~10 s anche mentre il lavoro aspetta in coda
            with urllib.request.urlopen(req, timeout=300) as r:
                if "ndjson" not in (r.headers.get("Content-Type") or ""):
                    raise RuntimeError("ReseArch: " + str(json.load(r).get("error")))
                for riga in r:
                    if FERMA.is_set():
                        raise RuntimeError("interrotto")
                    if not riga.strip():
                        continue
                    ev = json.loads(riga)
                    t = ev.get("t")
                    if t == "text":
                        yield ev["d"], None
                    elif t == "think":
                        ot += len(ev["d"].encode("utf-8"))
                    elif t == "status" and ev.get("status") == "running" and ev.get("worker"):
                        macchina = ev["worker"]
                        AV.lavoro_stato(macchina=macchina, stato="in corso")
                        if SORV:
                            SORV.uso_modello(ev["worker"], corpo["model"])
                    elif t == "reconnect":
                        o, ot, ancora = ev["o"], ev["ot"], True
                    elif t == "end":
                        finito = True
                        if ev.get("status") != "done":
                            raise RuntimeError(f"lavoro {job}: {ev.get('status')} {ev.get('message') or ''}".strip())
                        s = (ev.get("result") or {}).get("stats") or {}
                        AV.lavoro_misura(macchina or ev.get("worker") or "", s.get("duration_s") or 0,
                                         s.get("tokens") or 0, s.get("tokens_per_s"))
                        yield "", {"done_reason": s.get("done_reason"), "eval_count": s.get("tokens"),
                                   "prompt_eval_count": None,
                                   "total_duration": int((s.get("duration_s") or 0) * 1e9), "lavoro": job}
                        return
            if not ancora:
                raise RuntimeError(f"lavoro {job}: collegamento interrotto")
    finally:
        try:
            if not finito:
                research_api("cancel", {"id": job}, timeout=15)
            research_api("forget", {"ids": [job]}, timeout=15)
        except Exception:
            pass


class Sorveglianza:
    """Ogni minuto chiede alla coda le macchine accese e il tetto personale: avvisa dei cambi
    (macchine accese/spente, modelli caricati/scaricati) e calcola quante domande mandare insieme."""

    def __init__(self):
        self.lock = threading.Lock()
        self.macchine = {}        # nome → riga di action=workers
        self.tetto = 1
        self.modello = ""         # modello della fase in corso
        self.obiettivo = 1
        self.avvisati = set()     # (macchina, modello) di cui si è già detto «carico»
        self.aggiorna(primo=True)
        threading.Thread(target=self._ciclo, daemon=True).start()

    @staticmethod
    def _nomi(lista):
        return {(m.get("name") if isinstance(m, dict) else m) for m in (lista or [])}

    def aggiorna(self, primo=False):
        try:
            righe = research_api("workers", timeout=30)
            lim = research_api("limits", timeout=30)
        except Exception as e:  # noqa: BLE001
            if not primo:
                AV.avviso(f"Server AI: non riesco a leggere lo stato delle macchine ({e}); riprovo fra un minuto.")
            return
        classe = SERVIZIO.get("classe", "batch")
        nuove = {w["worker"]: w for w in righe if classe in (w.get("classes") or [])}
        msg = []
        with self.lock:
            vecchie, self.macchine = self.macchine, nuove
            vecchio_tetto, self.tetto = self.tetto, max(1, int(lim.get("batch_parallel") or 1))
        for n, w in nuove.items():
            ora = self._nomi(w.get("running"))
            if n not in vecchie:
                posti = w.get("batch_slots", w.get("slots", 1)) if classe == "batch" else w.get("slots", 1)
                msg.append(f"Macchina {n}: accesa, {posti} posti per la classe {classe}"
                           + (f", in memoria: {', '.join(sorted(ora))}" if ora else ", nessun modello in memoria") + ".")
                continue
            prima = self._nomi(vecchie[n].get("running"))
            for m in sorted(ora - prima):
                msg.append(f"Macchina {n}: modello {m} caricato in memoria.")
            for m in sorted(prima - ora):
                msg.append(f"Macchina {n}: modello {m} scaricato dalla memoria.")
                self.avvisati.discard((n, m))
        for n in vecchie:
            if n not in nuove:
                msg.append(f"Macchina {n}: spenta o non raggiungibile.")
        if not primo and self.tetto != vecchio_tetto:
            msg.append(f"Il tuo tetto di domande insieme è ora {self.tetto}.")
        for m in msg:
            if AV:
                AV.avviso(m)
            else:
                print(m)
        self.ricalcola()

    def posti(self, modello):
        """Posti utili per un modello: macchine della classe che lo hanno, entro il tetto personale."""
        classe = SERVIZIO.get("classe", "batch")
        with self.lock:
            tot = sum((w.get("batch_slots", w.get("slots", 1)) if classe == "batch" else w.get("slots", 1))
                      for w in self.macchine.values() if modello in self._nomi(w.get("models")))
            return max(1, min(tot, self.tetto)) if tot else 1

    def ricalcola(self):
        if not self.modello:
            return
        nuovo = self.posti(self.modello) if PARALLELI == "auto" else max(1, int(PARALLELI))
        if nuovo != self.obiettivo and AV and PARALLELI == "auto":
            AV.avviso(f"Domande insieme per {self.modello}: {nuovo} (posti delle macchine accese, tetto {self.tetto}).")
        self.obiettivo = nuovo

    def fase(self, modello):
        self.modello = modello
        self.obiettivo = 0
        self.ricalcola()

    def uso_modello(self, macchina, modello):
        """Una domanda è partita su una macchina: se il modello non è in memoria, la prima risposta tarda."""
        with self.lock:
            w = self.macchine.get(macchina)
            in_memoria = w is not None and modello in self._nomi(w.get("running"))
            nuovo = (macchina, modello) not in self.avvisati
            self.avvisati.add((macchina, modello))
        if not in_memoria and nuovo:
            AV.avviso(f"Macchina {macchina}: carico il modello {modello} (la prima risposta può tardare qualche minuto).")

    def _ciclo(self):
        while not FERMA.is_set():
            FERMA.wait(60)
            if not FERMA.is_set():
                self.aggiorna()


def quanti_insieme(modello):
    """Numero di domande da tenere aperte insieme ora."""
    if SORV:
        return max(1, SORV.obiettivo)
    return 1 if PARALLELI == "auto" else max(1, int(PARALLELI))


def in_parallelo(unita, lavora, modello):
    """Esegue lavora(u) per ogni unità tenendo aperte al più quanti_insieme(modello) domande.
    Il numero si adegua mentre gira (macchine accese o spente). Ctrl+C: annulla le domande in corso."""
    if SORV:
        SORV.fase(modello)
    unita = list(unita)
    if quanti_insieme(modello) == 1 and PARALLELI == "1":
        for u in unita:
            if FERMA.is_set():
                raise KeyboardInterrupt
            try:
                lavora(u)
            finally:
                AV.lavoro_fine()
        return
    cond = threading.Condition()
    attivi = [0]
    errori = []

    def corri(u):
        try:
            lavora(u)
        except KeyboardInterrupt:
            pass
        except Exception as e:  # noqa: BLE001
            errori.append(e)
        finally:
            AV.lavoro_fine()
            with cond:
                attivi[0] -= 1
                cond.notify_all()

    try:
        for u in unita:
            if FERMA.is_set():
                raise KeyboardInterrupt
            with cond:
                while attivi[0] >= quanti_insieme(modello) and not FERMA.is_set():
                    cond.wait(1)
                if FERMA.is_set():
                    raise KeyboardInterrupt
                attivi[0] += 1
            threading.Thread(target=corri, args=(u,), daemon=True).start()
        with cond:
            while attivi[0] > 0:
                cond.wait(1)
    except KeyboardInterrupt:
        FERMA.set()
        AV.avviso("Interruzione: annullo le domande in corso…")
        fine = time.time() + 30
        with cond:
            while attivi[0] > 0 and time.time() < fine:
                cond.wait(1)
        raise
    if errori:
        raise errori[0]


def imposta_servizio(voce):
    """Legge la voce "servizio" di fonti.json (assente = Ollama locale)."""
    global OLLAMA, SERVIZIO
    voce = dict(voce or {})
    tipo = voce.get("tipo", "ollama")
    if tipo == "ollama":
        OLLAMA = (voce.get("url") or OLLAMA).rstrip("/")
        SERVIZIO = {"tipo": "ollama"}
        print(f"Servizio: Ollama {OLLAMA}")
    elif tipo == "research":
        url = (voce.get("url") or "").rstrip("/")
        token = os.environ.get("RESEARCH_AI_TOKEN") or voce.get("token") or ""
        if not url.startswith("https://") and not url.startswith("http://localhost"):
            sys.exit('Servizio research: in fonti.json "url" deve essere l\'indirizzo https della cartella di ReseArch.')
        if not token.startswith("rat_"):
            sys.exit('Servizio research: manca il token (voce "token" in fonti.json o variabile RESEARCH_AI_TOKEN).\n'
                     'Si crea nella pagina del profilo di ReseArch, sezione «Token per programmi».')
        classe = voce.get("classe", "batch")
        if classe not in ("batch", "realtime"):
            sys.exit('Servizio research: "classe" deve essere batch o realtime.')
        SERVIZIO = {"tipo": "research", "url": url, "token": token, "classe": classe}
        print(f"Servizio: server AI di ReseArch {url} (classe {classe})")
    else:
        sys.exit(f'Servizio sconosciuto in fonti.json: "{tipo}" (ollama o research).')


def controlla_servizio(modelli):
    if SERVIZIO["tipo"] == "research":
        try:
            macchine = research_api("workers")
        except (urllib.error.URLError, socket.timeout, RuntimeError) as e:
            sys.exit(f"Il server AI di ReseArch non risponde ({e}).\nControlla url e token in fonti.json (voce \"servizio\").")
        classe = SERVIZIO.get("classe", "batch")
        presenti = {m["name"] if isinstance(m, dict) else m
                    for w in macchine if classe in (w.get("classes") or []) for m in (w.get("models") or [])}
        if not presenti:
            sys.exit(f"Nessuna macchina accesa per la classe {classe} sul server AI di ReseArch.")
        mancanti = [m for m in modelli if m not in presenti]
        if mancanti:
            sys.exit("Modelli non offerti dalle macchine del server AI (classe " + classe + "): " + ", ".join(mancanti)
                     + "\nDisponibili: " + ", ".join(sorted(presenti)))
        return
    controlla_ollama(modelli)


def controlla_ollama(modelli):
    try:
        presenti = {m["name"] for m in json.load(urllib.request.urlopen(OLLAMA + "/api/tags", timeout=10))["models"]}
    except Exception as e:
        sys.exit(f"Ollama non risponde su {OLLAMA} ({e}). Avvialo e riprova.")
    mancanti = [m for m in modelli if m not in presenti]
    if mancanti:
        sys.exit("Modelli mancanti in Ollama: " + ", ".join(mancanti) + ". Scaricali con: ollama pull <nome>")


# ─── glossario manuale ────────────────────────────────────────────────────────

def indirizzo_csv(g):
    """Il link del Google Sheet (…/spreadsheets/d/ID/edit#gid=N) diventa il link che scarica il CSV."""
    m = re.search(r"docs\.google\.com/spreadsheets/d/([\w-]+)", g)
    if not m:
        return g
    gid = re.search(r"[#&?]gid=(\d+)", g)
    return f"https://docs.google.com/spreadsheets/d/{m.group(1)}/export?format=csv&gid={gid.group(1) if gid else 0}"

def carica_termini(cfg):
    """Il glossario di lavoro: Google Sheet (letto come CSV, «chiunque abbia il link») o file CSV.
    Colonne usate: id, voce, varianti («telaro; doppio; châssis (fre)»), definizione_breve, classe, usa.
    Si tengono tutte le voci: quelle con usa = no non vanno al modello (campo «lettura» falso), ma servono a
    riconoscere i termini già noti nella scheda «Termini nuovi».
    Se il foglio non si scarica, usa l'ultima copia salvata in lavoro\\glossario.csv."""
    import csv, io
    g = cfg.get("glossario", "")
    copia = r"lavoro\glossario.csv"
    if not g:
        sys.exit("Manca il glossario: in fonti.json aggiungi \"glossario\": \"glossario_iniziale.csv\" "
                 "(oppure il link del Google Sheet).")
    if g.startswith("http"):
        try:
            with urllib.request.urlopen(indirizzo_csv(g), timeout=30) as r:
                testo = r.read().decode("utf-8-sig")
            if "<html" in testo[:500].lower():
                raise RuntimeError("il foglio non è condiviso con «chiunque abbia il link»")
            scrivi(copia, testo)
            fonte_g = f"Google Sheet scaricato ora ({g})"
        except Exception as e:
            if not os.path.exists(percorso(copia)):
                sys.exit(f"Glossario non scaricato ({e}) e nessuna copia precedente in {copia}.")
            print(f"Glossario non scaricato ({e}): uso la copia del {time.strftime('%d/%m/%Y %H:%M', time.localtime(os.path.getmtime(percorso(copia))))}.")
            testo = leggi(copia).lstrip("﻿")
            fonte_g = f"copia locale {percorso(copia)} (il foglio non si è scaricato)"
    else:
        if not os.path.exists(percorso(g)):
            sys.exit(f"Glossario non trovato: {percorso(g)}")
        testo = leggi(g).lstrip("﻿")
        fonte_g = f"file CSV {percorso(g)}"
    termini = []
    for r in csv.DictReader(io.StringIO(testo)):
        r = {(k or "").strip().lower(): (v or "").strip() for k, v in r.items()}
        voce = r.get("voce", "")
        if not voce:
            continue
        lettura = r.get("usa", "sì").lower() not in ("no", "n", "0", "false", "falso")
        forme = [voce] + [re.sub(r"\s*\([a-z]{2,3}\)\s*$", "", v).strip() for v in r.get("varianti", "").split(";")]
        varianti = sorted({f.lower().strip(" .'’") for f in forme if len(f.strip()) > 2})
        termini.append({"id": r.get("id", ""), "voce": voce, "varianti": varianti, "classe": r.get("classe", ""),
                        "definizione": r.get("definizione_breve", ""), "fonte": "", "lettura": lettura})
    if not termini:
        sys.exit(f"Il glossario {g} non contiene voci: servono le colonne id, voce, varianti, definizione_breve, classe, usa "
                 "(riga 1 = nomi delle colonne).")
    scrivi_json(r"lavoro\termini.json", termini)
    n = sum(1 for t in termini if t["lettura"])
    print(f"Glossario: {len(termini)} voci ({n} date al modello), da {fonte_g}.")
    registra(f"glossario: {len(termini)} voci ({n} date al modello), da {fonte_g}")
    return termini

def regex_variante(v):
    """Variante con plurale semplice: telaio/telai, quinta/quinte, argano/argani."""
    parole = v.split()
    ultima = parole[-1]
    if len(ultima) > 3 and ultima[-1] in "aeio":
        ultima = re.escape(ultima[:-1]) + "[aeio]"
    else:
        ultima = re.escape(ultima)
    return r"\b" + r"\s+".join([re.escape(p) for p in parole[:-1]] + [ultima]) + r"\b"


# ─── fase 1: testo ────────────────────────────────────────────────────────────

def numero_stampato(testo):
    """Numero di pagina stampato: riga fatta solo di cifre in fondo (o in cima) alla pagina."""
    righe = [r.strip() for r in testo.splitlines() if r.strip()]
    for r in righe[-3:][::-1] + righe[:2]:
        if re.fullmatch(r"\d{1,4}", r):
            return r
    return ""

def pulisci(t):
    t = re.sub(r"-[ \t]*\n[ \t]*(?=[a-zàèéìòù])", "", t)     # sillabazione a capo
    return re.sub(r"[ \t]+\n", "\n", t).strip()

def fase_testo(fonte, cfg, opz):
    cartella = rf"lavoro\{fonte['id']}\pagine"
    doc = fitz.open(percorso(fonte["file"]))
    unita = []
    for i, p in enumerate(doc):
        if fonte.get("doppia_pagina") and p.rect.width > p.rect.height:
            m = (p.rect.x0 + p.rect.x1) / 2
            unita += [(i, "a", fitz.Rect(p.rect.x0, p.rect.y0, m, p.rect.y1)), (i, "b", fitz.Rect(m, p.rect.y0, p.rect.x1, p.rect.y1))]
        else:
            unita.append((i, "", None))
    istr = P()["trascrizione"]
    AV.imposta(fase="testo", tot=len(unita), lettura="")
    indice = []
    for n, (i, lato, clip) in enumerate(unita, 1):
        pid = f"{i + 1:04d}{lato}"
        dest = rf"{cartella}\{pid}.json"
        AV.nuova_unita(pagina=f"PDF {i + 1}{lato}", n=n)
        dati = leggi_json(dest)
        if dati is not None and dati.get("metodo") == "trascrizione non riuscita":
            dati = None                                   # ritentata a ogni avvio
        if dati is None:
            t0 = time.time()
            if fonte["testo"] == "immagine":
                img = base64.b64encode(doc[i].get_pixmap(dpi=200, clip=clip).tobytes("png")).decode()
                try:
                    testo, info = chiedi(cfg["modelli"]["trascrizione"], [{"role": "user", "content": istr, "images": [img]}],
                                         opzioni=opz, max_token=3000, ripetizioni=True)
                    metodo = "trascrizione " + cfg["modelli"]["trascrizione"]
                except RispostaFallita as e:
                    # una pagina che non si trascrive non ferma il libro
                    if len(e.parziale) >= 200:
                        testo, metodo = e.parziale, "trascrizione parziale (ripetizione interrotta) " + cfg["modelli"]["trascrizione"]
                        AV.errore(f"pag. PDF {i + 1}{lato}: trascrizione interrotta per ripetizione, tenuti {len(testo)} caratteri.")
                    else:
                        testo, metodo = "", "trascrizione non riuscita"
                        AV.errore(f"pag. PDF {i + 1}{lato}: trascrizione non riuscita ({e}). Sarà ritentata al prossimo avvio.")
                testo = pulisci(testo)
            else:
                testo, metodo = pulisci(doc[i].get_text(clip=clip)), "testo del PDF"
            dati = {"id": pid, "pdf": i + 1, "lato": lato, "stampata": numero_stampato(testo), "metodo": metodo, "testo": testo}
            scrivi_json(dest, dati)
            if fonte["testo"] == "immagine":
                AV.unita_finita(time.time() - t0)
        indice.append({k: dati[k] for k in ("id", "pdf", "lato", "stampata")} | {"caratteri": len(dati["testo"])})
    scrivi_json(rf"lavoro\{fonte['id']}\indice.json", indice)
    return indice


# ─── fase 2: lettura ──────────────────────────────────────────────────────────

def etichetta(pag):
    return pag["stampata"] or f"PDF {pag['pdf']}{pag['lato']}"

MAX_VOCI = 40          # voci del glossario date al modello per pagina, al massimo

def rx_termini(termini):
    """Una espressione per voce, con tutte le varianti; «palco scenico» trova anche «palcoscenico»."""
    return [(t, re.compile("|".join(regex_variante(v).replace(r"\s+", r"\s*") for v in t["varianti"]), re.I))
            for t in termini if t["varianti"]]

def termini_pagina(rx, testo, intorno):
    """Solo le voci del glossario che compaiono nella pagina (prima) o nel contesto vicino (dopo)."""
    trovati = []
    for t, r in rx:
        m = r.search(testo)
        if m:
            trovati.append((0, m.start(), t))
        elif r.search(intorno):
            trovati.append((1, 0, t))
    trovati.sort(key=lambda x: (x[0], x[1]))
    return [t for _, _, t in trovati[:MAX_VOCI]]

def prompt_lettura(v, cr, voci):
    a = "\n".join(f"- {c}: {cr['classi'][c]}" for c in v["classi"])
    b = "\n".join(f"- {r}: {cr['relazioni'][r]}" for r in v["relazioni"])
    t = ""
    if voci:
        t = ("\n\nTERMINI DEL GLOSSARIO DEL PROGETTO CHE COMPAIONO IN QUESTA PAGINA O VICINO (aiutano a capire di che cosa "
             "si parla; la classe va comunque scelta dall'elenco)\n"
             + "\n".join(f"- {x['voce']}" + (f" [classe suggerita: {x['classe']}]" if x.get("classe") else "")
                         + (f": {x['definizione'][:400]}" if x["definizione"] else "") for x in voci))
    sp = "".join(f"\n- {x['code']}: {x['hint']}" for x in P()["speciali"])
    return (f"DOMANDA DI QUESTA LETTURA: {v['domanda']}\n\nCLASSI AMMESSE\n{a}{sp}"
            f"\n\nRELAZIONI AMMESSE (soggetto → oggetto)\n{b}{t}")

def parole_nuove(nome, testo_norm):
    """Parole con iniziale maiuscola del nome che non compaiono nel testo (nomi completati dal modello)."""
    return [w for w in re.findall(r"\b[A-ZÀ-Ý][\wà-ÿ']+", nome or "") if len(w) > 2 and norm(w) not in testo_norm]

def citazione_trovata(q, testo):
    q, t = norm(q), norm(testo)
    if not q:
        return 0.0
    if q in t:
        return 1.0
    sm = difflib.SequenceMatcher(None, q, t, autojunk=False)
    return round(sum(b.size for b in sm.get_matching_blocks() if b.size > 3) / len(q) * .99, 2)

def fase_lettura(fonte, cfg, opz, indice, filtro, rifai, termini):
    com = P()["comuni"]
    letture = {k: v for k, v in P()["letture"].items() if v.get("attiva", True)}
    cr = P()["cr"]
    schemi = P()["schemi"]
    modello = cfg["modelli"]["lettura"]
    termini = [t for t in termini if t.get("lettura", True)]      # al modello solo le voci «usa»
    versione = impronta(modello, com, json.dumps(letture, sort_keys=True), json.dumps(cr, sort_keys=True), len(termini),
                        "glossario per pagina", MAX_VOCI, *([P()["impronta_extra"]] if P().get("impronta_extra") else []))
    rx = rx_termini(termini)
    testi = {p["id"]: leggi_json(rf"lavoro\{fonte['id']}\pagine\{p['id']}.json")["testo"] for p in indice}
    pagine = [p for p in indice if filtro(p)]
    da_fare = [(p, k) for p in pagine for k in letture]
    AV.imposta(fase="lettura", tot=len(da_fare), fatte=0, sec_fatte=0.0,
               nota=f"Modello {modello}; versione istruzioni {versione}. Pagine con meno di 150 caratteri saltate.")
    pos = {p["id"]: i for i, p in enumerate(indice)}
    # già lette e pagine quasi vuote: subito, senza domande
    restano, n = [], 0
    for p, k in da_fare:
        dest = rf"lavoro\{fonte['id']}\letture\{p['id']}_{k}.json"
        if leggi_json(dest) and not rifai:
            n += 1
        elif len(testi[p["id"]]) < 150:
            scrivi_json(dest, {"pagina": p["id"], "lettura": k, "versione": versione, "saltata": "pagina quasi vuota", "proposte": []})
            n += 1
        else:
            restano.append((p, k))
    AV.imposta(n=n)
    if n:
        AV.avviso(f"Lettura: {n} letture già fatte o pagine quasi vuote, ne restano {len(restano)}.")
    contatore = threading.Lock()

    def una(pk):
        p, k = pk
        dest = rf"lavoro\{fonte['id']}\letture\{p['id']}_{k}.json"
        AV.nuova_unita(pagina=etichetta(p), lettura=f"· lettura {k} ({list(letture).index(k) + 1}/{len(letture)})")
        AV.lavoro_inizio(f"{p['id']}_{k}", f"p. {etichetta(p)} {k}")
        testo = testi[p["id"]]
        i = pos[p["id"]]
        prima = testi[indice[i - 1]["id"]][-900:] if i > 0 else ""
        dopo = testi[indice[i + 1]["id"]][:500] if i + 1 < len(indice) else ""
        voci = termini_pagina(rx, testo, prima + "\n" + dopo)
        u = (f"{prompt_lettura(letture[k], cr, voci)}\n\nCONTESTO PRIMA:\n…{prima}\n\nCONTESTO DOPO:\n{dopo}…\n\n"
             f"PAGINA {etichetta(p)} (estrai solo da qui):\n{testo}")
        t0 = time.time()
        try:
            risposta, info = chiedi(modello, [{"role": "system", "content": com}, {"role": "user", "content": u}], schemi[k], opz)
            proposte = json.loads(risposta)["proposals"]
        except KeyboardInterrupt:
            raise
        except Exception as e:
            AV.errore(f"pag. {etichetta(p)} lettura {k}: {e}. Sarà ripetuta al prossimo avvio.")
            return
        finally:
            with contatore:
                AV.imposta(n=AV.s["n"] + 1)
        scrivi_json(dest, {"pagina": p["id"], "lettura": k, "versione": versione, "modello": modello, "info": info,
                           "glossario": [x["voce"] for x in voci], "proposte": proposte})
        AV.unita_finita(time.time() - t0)
        AV.ultime([f"p. {etichetta(p)} [{k}] {x['subject']['name']} — {x['relation']} — {x['object']['name']}" for x in proposte[:3]])

    in_parallelo(restano, una, modello)
    return versione


# ─── fase 3: controlli e unione ───────────────────────────────────────────────

class Posizioni:
    """Dove sta una citazione nel PDF: rettangoli in coordinate 0-1 della pagina intera, uno per riga,
    nello stesso formato di hl_rects dell'App PDF di ReseArch ({x, y, w, h}, rotazione 0).
    Stampe lette per immagine: solo la pagina (la trascrizione non ha posizioni)."""

    def __init__(self, fonte):
        self.immagine = fonte["testo"] == "immagine"
        self.doc = None if self.immagine else fitz.open(percorso(fonte["file"]))
        self.cache = {}

    @staticmethod
    def _n(s):
        s = unicodedata.normalize("NFKD", s.lower())
        return re.sub(r"[^\w]", "", "".join(c for c in s if not unicodedata.combining(c)))

    def _parole(self, pdf, lato):
        if (pdf, lato) not in self.cache:
            p = self.doc[pdf - 1]
            r, clip = p.rect, None
            if lato:
                m = (r.x0 + r.x1) / 2
                clip = fitz.Rect(r.x0, r.y0, m, r.y1) if lato == "a" else fitz.Rect(m, r.y0, r.x1, r.y1)
            w = p.get_text("words", clip=clip, sort=True)
            tok, i = [], 0
            while i < len(w):                     # «tea-» a fine riga + «tro» = «teatro»
                t = w[i][4]
                if t.endswith("-") and i + 1 < len(w) and w[i + 1][6] != w[i][6]:
                    tok.append((self._n(t[:-1] + w[i + 1][4]), [i, i + 1])); i += 2
                else:
                    tok.append((self._n(t), [i])); i += 1
            self.cache[(pdf, lato)] = (p.rect, w, tok)
        return self.cache[(pdf, lato)]

    def _rettangoli(self, R, w, indici):
        righe = {}
        for k in indici:
            x0, y0, x1, y1, _t, b, l, _n = w[k]
            a = righe.get((b, l))
            righe[(b, l)] = [min(a[0], x0), min(a[1], y0), max(a[2], x1), max(a[3], y1)] if a else [x0, y0, x1, y1]
        return [{"x": round((a[0] - R.x0) / R.width, 5), "y": round((a[1] - R.y0) / R.height, 5),
                 "w": round((a[2] - a[0]) / R.width, 5), "h": round((a[3] - a[1]) / R.height, 5)} for a in righe.values()]

    def _pezzo(self, R, w, tok, testo):
        cerca = [t for t in (self._n(x) for x in testo.split()) if t]
        seq = [t for t, _ in tok]
        L = len(cerca)
        if not L:
            return None, None
        for s in range(len(seq) - L + 1):
            if seq[s:s + L] == cerca:
                return self._rettangoli(R, w, [k for _, ks in tok[s:s + L] for k in ks]), "esatta"
        # approssimata: le parti in comune, se coprono almeno il 60% della citazione in uno spazio contenuto
        sm = difflib.SequenceMatcher(None, seq, cerca, autojunk=False)
        blocchi = [b for b in sm.get_matching_blocks() if b.size]
        if blocchi and sum(b.size for b in blocchi) >= .6 * L:
            ini, fin = blocchi[0].a, blocchi[-1].a + blocchi[-1].size
            if fin - ini <= 1.5 * L:
                return self._rettangoli(R, w, [k for _, ks in tok[ini:fin] for k in ks]), "approssimata"
        return None, None

    def trova(self, pagina, citazione):
        pos = {"pagina_pdf": pagina["pdf"], "lato": pagina["lato"], "precisione": "pagina", "rects": []}
        if self.immagine:
            return pos
        R, w, tok = self._parole(pagina["pdf"], pagina["lato"])
        rects, precisioni = [], []
        for pezzo in (x for x in re.split(r"\[\.\.\.\]|\.\.\.|…", citazione) if len(self._n(x)) > 3):
            r, prec = self._pezzo(R, w, tok, pezzo)
            if not r:
                return pos
            rects += r
            precisioni.append(prec)
        if rects:
            pos.update(rects=rects, precisione="esatta" if all(p == "esatta" for p in precisioni) else "approssimata")
        return pos


def raccogli(fonte, indice):
    """Unisce le letture, controlla citazioni e nomi, toglie i doppioni, trova la posizione nel PDF."""
    testi = {p["id"]: leggi_json(rf"lavoro\{fonte['id']}\pagine\{p['id']}.json")["testo"] for p in indice}
    posiz = Posizioni(fonte)
    pos = {p["id"]: i for i, p in enumerate(indice)}
    tutte, viste = [], {}
    for p in indice:
        for f in sorted(os.listdir(percorso(rf"lavoro\{fonte['id']}\letture"))) if os.path.isdir(percorso(rf"lavoro\{fonte['id']}\letture")) else []:
            if not f.startswith(p["id"] + "_") or not f.endswith(".json"):
                continue
            d = leggi_json(rf"lavoro\{fonte['id']}\letture\{f}")
            testo = testi[p["id"]]
            i = pos[p["id"]]
            vicino = norm(testo + " " + (testi[indice[i - 1]["id"]] if i else "") + " " + (testi[indice[i + 1]["id"]] if i + 1 < len(indice) else ""))
            for x in d.get("proposte", []):
                chiave = (p["id"], norm(x["subject"]["name"]), x["relation"], norm(x["object"]["name"]))
                if chiave in viste:
                    viste[chiave]["letture"].append(d["lettura"])
                    continue
                avvisi = []
                trov = citazione_trovata(x["quote"], testo)
                if trov < 1:
                    avvisi.append("citazione non identica" if trov >= .9 else "citazione non trovata")
                if "[...]" in x["quote"] or "..." in x["quote"] or "…" in x["quote"]:
                    avvisi.append("citazione con salti")
                for lato in ("subject", "object"):
                    nuove = parole_nuove(x[lato]["name"], vicino)
                    if nuove:
                        avvisi.append(f"nome non nel testo: {', '.join(nuove)}")
                r = {"id": impronta(fonte["id"], *chiave, x["quote"]), "pagina": p["id"], "etichetta": etichetta(p), "pdf": p["pdf"],
                     "letture": [d["lettura"]], "trovata": trov, "avvisi": avvisi,
                     "posizione": posiz.trova(p, x["quote"]), **x}
                viste[chiave] = r
                tutte.append(r)
    return tutte, testi


# ─── fase 4: verifica ─────────────────────────────────────────────────────────

MODI = {"attested": "attestato", "prescribed": "prescritto", "possible": "possibile", "negated": "negato"}

def fase_verifica(fonte, cfg, opz, proposte, testi):
    dest = rf"lavoro\{fonte['id']}\verifiche.json"
    fatte = leggi_json(dest, {})
    cr = P()["cr"]["relazioni"]
    istr = P()["verifica"]
    schema = P()["schema_verifica"]
    modello = cfg["modelli"]["verifica"]
    da_fare = [x for x in proposte if x["id"] not in fatte]
    AV.imposta(fase="verifica", tot=len(da_fare), fatte=0, sec_fatte=0.0, lettura="", nota=f"Secondo modello: {modello}.")
    salva = threading.Lock()
    conto = [0]

    def una(x):
        AV.nuova_unita(pagina=x["etichetta"])
        AV.lavoro_inizio(x["id"], f"verifica p. {x['etichetta']}")
        aff = (f"{x['subject']['name']} ({x['subject']['class']}) — {x['relation']} [{cr.get(x['relation'], '')}] — "
               f"{x['object']['name']} ({x['object']['class']})")
        for k, nome in P()["campi_verifica"]:
            if x.get(k):
                aff += f"; {nome}: {x[k]}"
        if x.get("mode"):
            aff += f"; modo: {MODI.get(x['mode'], x['mode'])}"
        u = f"PAGINA:\n{testi[x['pagina']][:6000]}\n\nCITAZIONE: «{x['quote']}»\n\nAFFERMAZIONE: {aff}"
        t0 = time.time()
        try:
            r, _ = chiedi(modello, [{"role": "system", "content": istr}, {"role": "user", "content": u}], schema, opz, max_token=300)
            esito = json.loads(r) | {"modello": modello}
        except KeyboardInterrupt:
            raise
        except Exception as e:
            AV.errore(f"verifica pag. {x['etichetta']}: {e}")
            return
        finally:
            with salva:
                conto[0] += 1
                AV.imposta(n=conto[0])
        AV.unita_finita(time.time() - t0)
        with salva:
            fatte[x["id"]] = esito
            if len(fatte) % 10 == 0:
                scrivi_json(dest, fatte)

    try:
        in_parallelo(da_fare, una, modello)
    finally:
        with salva:
            scrivi_json(dest, fatte)
    return fatte


# ─── fase 5: pagina di revisione ──────────────────────────────────────────────

def attestazioni_termini(termini, indice, testi):
    out = []
    for t in termini:
        rx = re.compile("|".join(regex_variante(v) for v in t["varianti"]), re.I) if t["varianti"] else None
        if not rx:
            continue
        luoghi = []
        for p in indice:
            testo = testi[p["id"]]
            m = rx.search(testo)
            if m:
                a, b = max(0, m.start() - 90), min(len(testo), m.end() + 90)
                luoghi.append({"pagina": etichetta(p), "pdf": p["pdf"], "brano": re.sub(r"\s+", " ", testo[a:b]), "forma": m.group(0)})
        out.append({"voce": t["voce"], "definizione": t["definizione"], "fonte": t["fonte"], "luoghi": luoghi})
    return out

def radice(termine):
    """Chiave per unire forme e plurali semplici: «Telari», «telaro» → «telar»; «palchi», «palco» → «palc»."""
    parole = []
    for w in norm(termine).split():
        if len(w) > 3 and w[-1] in "aeio":
            w = w[:-1]
            if w.endswith(("ch", "gh")):
                w = w[:-1]
        parole.append(w)
    return " ".join(parole)

def termini_nuovi(proposte, termini):
    """Raccoglie i termini indicati dal modello (campo «term») e li confronta con il glossario manuale."""
    voci = {}                                   # radice di ogni variante → voce del glossario
    for t in termini:
        for v in t["varianti"]:
            voci[radice(v)] = t["voce"]
            voci[radice(v.replace(" ", ""))] = t["voce"]      # «palco scenico» = «palcoscenico»
    rx = [(re.compile(regex_variante(v), re.I), t["voce"]) for t in termini for v in t["varianti"]]
    gruppi = {}
    for x in proposte:
        termine = re.sub(r"\s+", " ", (x.get("term") or "").strip(" «»\"'.,;:"))
        if len(termine) < 3:
            continue
        g = gruppi.setdefault(radice(termine), {"forme": {}, "occorrenze": [], "classi": {}})
        g["forme"][termine] = g["forme"].get(termine, 0) + 1
        cl = x["subject"]["class"]
        g["classi"][cl] = g["classi"].get(cl, 0) + 1
        g["occorrenze"].append({"pagina": x["etichetta"], "pdf": x["pdf"], "citazione": x["quote"], "proposta": x["id"],
                                "affermazione": f"{x['subject']['name']} — {x['relation']} — {x['object']['name']}"})
    out = []
    for chiave, g in gruppi.items():
        forma = max(g["forme"], key=lambda f: (g["forme"][f], -len(f)))
        if chiave in voci or radice(forma.replace(" ", "")) in voci:
            stato, voce = "glossario", voci.get(chiave) or voci[radice(forma.replace(" ", ""))]
        else:
            dentro = next((v for r, v in rx if r.search(forma)), "")
            stato, voce = ("contiene", dentro) if dentro else ("nuovo", "")
        pagine = list(dict.fromkeys(o["pagina"] for o in g["occorrenze"]))
        out.append({"id": impronta("termine", chiave), "forma": forma, "forme": sorted(g["forme"]), "stato": stato,
                    "voce": voce, "pagine": pagine, "classe": max(g["classi"], key=g["classi"].get),
                    "occorrenze": g["occorrenze"]})
    out.sort(key=lambda t: (-len(t["pagine"]), t["forma"].lower()))
    return out

def fase_pagina(fonte, cfg, proposte, testi, verifiche, indice, termini):
    for x in proposte:
        x["verifica"] = verifiche.get(x["id"])
    dati = {"fonte": {k: fonte.get(k) for k in ("id", "titolo", "autore", "anno", "tipo", "file")},
            "modelli": cfg["modelli"], "generata": time.strftime("%Y-%m-%d %H:%M"),
            "pagine": [{"id": p["id"], "etichetta": etichetta(p), "pdf": p["pdf"], "testo": testi[p["id"]],
                        "lette": sum(1 for x in proposte if x["pagina"] == p["id"]) } for p in indice],
            "proposte": proposte, "termini": attestazioni_termini([t for t in termini if t.get("lettura", True)], indice, testi),
            "nuovi": termini_nuovi(proposte, termini),
            "classi": leggi_json(r"istruzioni\classi_relazioni.json")}
    modello = leggi(r"revisione_modello.html")
    js = json.dumps(dati, ensure_ascii=False).replace("</", "<\\/")
    dest = rf"lavoro\revisione_{fonte['id']}.html"
    scrivi(dest, modello.replace("/*DATI*/null", js))
    return percorso(dest)


# ─── principale ───────────────────────────────────────────────────────────────

def filtro_pagine(spec):
    if not spec:
        return lambda p: True
    a, _, b = spec.partition("-")
    a, b = int(a), int(b or a)
    return lambda p: a <= int(p["stampata"] or p["pdf"]) <= b if (p["stampata"] or "").isdigit() else a <= p["pdf"] <= b

def main():
    global AV, REGISTRO, PARALLELI, SORV
    ap = argparse.ArgumentParser(description="Lettura delle fonti per l'ontologia SCAENAE")
    ap.add_argument("fonte", help="id della fonte in fonti.json")
    ap.add_argument("--pagine", help="intervallo di pagine stampate, es. 140-150")
    ap.add_argument("--fase", choices=["testo", "lettura", "verifica", "pagina"], help="esegue solo questa fase")
    ap.add_argument("--rifai", action="store_true", help="rilegge anche le pagine già lette")
    ap.add_argument("--paralleli", default="1",
                    help="domande insieme nelle fasi lettura e verifica: 1 (predefinito), un numero, o auto (solo server AI)")
    a = ap.parse_args()
    PARALLELI = a.paralleli.strip().lower()
    if PARALLELI != "auto" and not (PARALLELI.isdigit() and int(PARALLELI) >= 1):
        sys.exit("--paralleli: 1, un numero più grande, oppure auto.")
    print(f"lettore.py versione {VERSIONE_PROGRAMMA}")
    cfg = leggi_json("fonti.json")
    imposta_servizio(cfg.get("servizio"))
    fonte = next((f for f in cfg["fonti"] if f["id"] == a.fonte), None)
    if not fonte:
        sys.exit("Fonte sconosciuta. Disponibili: " + ", ".join(f["id"] for f in cfg["fonti"]))
    if not os.path.exists(percorso(fonte["file"])):
        sys.exit(f"Non trovo il PDF della fonte: {percorso(fonte['file'])}\nCorreggi la riga \"file\" in fonti.json.")
    os.makedirs(percorso(rf"lavoro\{fonte['id']}"), exist_ok=True)
    REGISTRO = percorso(rf"lavoro\{fonte['id']}\registro.log")
    opz = cfg.get("opzioni_ollama", {})
    fasi = [a.fase] if a.fase else ["testo", "lettura", "verifica", "pagina"]
    servono = set()
    if "lettura" in fasi: servono.add(cfg["modelli"]["lettura"])
    if "verifica" in fasi: servono.add(cfg["modelli"]["verifica"])
    if "testo" in fasi and fonte["testo"] == "immagine": servono.add(cfg["modelli"]["trascrizione"])
    if servono:
        controlla_servizio(servono)
    if PARALLELI != "1" and SERVIZIO["tipo"] != "research":
        print("Nota: con l'Ollama locale le domande insieme servono a poco (OLLAMA_NUM_PARALLEL); uso comunque", PARALLELI if PARALLELI != "auto" else "1")
        if PARALLELI == "auto":
            PARALLELI = "1"
    AV = Avanzamento()
    if SERVIZIO["tipo"] == "research":
        SORV = Sorveglianza()
    AV.imposta(fonte=fonte["id"])
    registra(f"avvio: fasi {fasi}, pagine {a.pagine or 'tutte'}")
    try:
        termini = carica_termini(cfg)
        indice = leggi_json(rf"lavoro\{fonte['id']}\indice.json")
        if "testo" in fasi or indice is None:
            indice = fase_testo(fonte, cfg, opz)
        if "lettura" in fasi:
            fase_lettura(fonte, cfg, opz, indice, filtro_pagine(a.pagine), a.rifai, termini)
        proposte, testi = raccogli(fonte, indice)
        verifiche = leggi_json(rf"lavoro\{fonte['id']}\verifiche.json", {})
        if "verifica" in fasi and proposte:
            verifiche = fase_verifica(fonte, cfg, opz, proposte, testi)
        if "pagina" in fasi:
            dest = fase_pagina(fonte, cfg, proposte, testi, verifiche, indice, termini)
            AV.imposta(nota=f"Pagina di revisione: {dest}")
        AV.chiudi()
        print(f"Fatto. {len(proposte)} proposte. Revisione: {percorso('lavoro', 'revisione_' + fonte['id'] + '.html')}")
        registra("fine")
    except KeyboardInterrupt:
        FERMA.set()
        AV.chiudi()
        print("Interrotto. Il lavoro fatto è salvato: rilancia lo stesso comando per riprendere.")
        registra("interrotto dall'utente")

if __name__ == "__main__":
    main()
