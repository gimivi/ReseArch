"""ReseArch Tools — gestore dei programmi portable della piattaforma (Windows).

Icona vicino all'orologio (pystray) e finestra di gestione nel browser, servita solo su 127.0.0.1.
Scarica i pacchetti dal menu «AI tools» della piattaforma (api/ai_tools.php) con il token personale,
ne controlla l'impronta SHA-256, li installa in pacchetti\\<id>\\ e i loro moduli Python nel Python
portable della cartella. Avvia e ferma il worker (prestito della macchina al server AI).

I token stanno in dati\\impostazioni.json cifrati con DPAPI (legati all'utente Windows).
Avvio: ReseArchTools.cmd (al primo avvio prepara il Python portable).
"""
import base64
import ctypes
import ctypes.wintypes as wt
import hashlib
import http.server
import io
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
import zipfile

VERSIONE = "2026-12-30e"
ID_GESTORE = "ReseArchTools"     # id del gestore nel catalogo (tools/catalog.json)
BASE = os.path.dirname(os.path.abspath(__file__))
PYDIR = os.path.dirname(sys.executable)
PYTHON = os.path.join(PYDIR, "python.exe")
DATI = os.path.join(BASE, "dati")
PACCHETTI = os.path.join(BASE, "pacchetti")
F_IMP = os.path.join(DATI, "impostazioni.json")
F_STATO = os.path.join(DATI, "stato.json")
F_LOG = os.path.join(DATI, "gestore.log")
F_WLOG = os.path.join(DATI, "worker.log")
F_STOP = os.path.join(DATI, "worker.stop")
F_CMD = os.path.join(DATI, "comando.json")             # richiesta del worker: comando da remoto (2026-12-30)
F_ESITO = os.path.join(DATI, "comando_esito.json")     # esiti per il worker, che li manda alla piattaforma
PORTA = 47811                          # finestra di gestione: http://127.0.0.1:47811
NO_WINDOW = 0x08000000                 # CREATE_NO_WINDOW
NEW_CONSOLE = 0x00000010               # CREATE_NEW_CONSOLE
TASK_VECCHIO = "ReseArch AI worker"    # attività pianificata della guida, da togliere

os.makedirs(DATI, exist_ok=True)
os.makedirs(PACCHETTI, exist_ok=True)

try:                                   # certificati aggiornati, indipendenti dall'archivio di Windows
    import certifi
    os.environ["SSL_CERT_FILE"] = certifi.where()
except ImportError:
    pass

_log_lock = threading.Lock()


def log(testo):
    riga = time.strftime("%Y-%m-%d %H:%M:%S ") + str(testo)
    with _log_lock:
        try:
            if os.path.exists(F_LOG) and os.path.getsize(F_LOG) > 2_000_000:
                os.replace(F_LOG, F_LOG + ".1")
            with open(F_LOG, "a", encoding="utf-8") as f:
                f.write(riga + "\n")
        except OSError:
            pass


# ── DPAPI: cifratura legata all'utente Windows ───────────────────────────────
class _BLOB(ctypes.Structure):
    _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _blob(b):
    buf = ctypes.create_string_buffer(b, len(b))
    return _BLOB(len(b), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))), buf


def _dpapi(dati, cifra):
    inp, _keep = _blob(dati)
    out = _BLOB()
    f = ctypes.windll.crypt32.CryptProtectData if cifra else ctypes.windll.crypt32.CryptUnprotectData
    if cifra:
        ok = f(ctypes.byref(inp), "ReseArch Tools", None, None, None, 0x1, ctypes.byref(out))
    else:
        ok = f(ctypes.byref(inp), None, None, None, None, 0x1, ctypes.byref(out))
    if not ok:
        raise OSError("DPAPI non riuscita")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out.pbData)


def cifra(testo):
    return base64.b64encode(_dpapi(testo.encode("utf-8"), True)).decode("ascii") if testo else ""


def decifra(testo):
    if not testo:
        return ""
    try:
        return _dpapi(base64.b64decode(testo), False).decode("utf-8")
    except Exception:  # noqa: BLE001  (file copiato da un altro utente o macchina)
        return ""


# ── Impostazioni e stato ─────────────────────────────────────────────────────
def leggi_json(p, predef):
    try:
        with open(p, encoding="utf-8") as f:
            return {**predef, **json.load(f)}
    except (OSError, ValueError):
        return dict(predef)


def scrivi_json(p, d):
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    os.replace(tmp, p)


IMP_PREDEF = {"url": "", "token": "", "worker_nome": "", "worker_token": "", "worker_classi": ["batch"],
              "worker_slots": 1, "worker_modelli": [], "worker_avvio": False, "avvio_windows": False,
              "worker_ollama": True, "worker_comfy": False, "worker_comfy_url": "http://127.0.0.1:8188",
              "comfy_dir": "", "worker_remoto": True, "ollama_remoto": True}
IMP = leggi_json(F_IMP, IMP_PREDEF)
STATO = leggi_json(F_STATO, {"installati": {}})
_stato_lock = threading.Lock()


def salva_imp():
    scrivi_json(F_IMP, IMP)


def salva_stato():
    with _stato_lock:
        scrivi_json(F_STATO, STATO)


# ── Piattaforma ──────────────────────────────────────────────────────────────
def piattaforma(azione, extra="", grezzo=False, timeout=60):
    url = IMP["url"].rstrip("/")
    tok = decifra(IMP["token"])
    if not url or not tok:
        raise RuntimeError("indirizzo della piattaforma o token personale mancanti (Impostazioni)")
    req = urllib.request.Request(f"{url}/api/ai_tools.php?action={azione}{extra}",
                                 headers={"Authorization": "Bearer " + tok, "User-Agent": f"ReseArchTools/{VERSIONE}"})
    try:
        r = urllib.request.urlopen(req, timeout=timeout)
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode("utf-8")).get("error", "")
        except Exception:  # noqa: BLE001
            msg = ""
        raise RuntimeError(f"piattaforma: HTTP {e.code} {msg}".strip()) from None
    with r:
        if grezzo:
            return r.read(), r.headers
        j = json.loads(r.read().decode("utf-8"))
    if not j.get("success"):
        raise RuntimeError("piattaforma: " + str(j.get("error")))
    return j["data"]


CATALOGO = {"t": 0, "lista": [], "errore": ""}


def aggiorna_catalogo():
    try:
        # le procedure certificate (target procedure) le installa il worker, su richiesta da AI tools
        CATALOGO["lista"] = [p for p in piattaforma("list") if p.get("target") != "procedure"]
        CATALOGO["errore"] = ""
    except Exception as e:  # noqa: BLE001
        CATALOGO["errore"] = str(e)
        log(f"catalogo: {e}")
    CATALOGO["t"] = time.time()
    return CATALOGO


def aggiornamenti():
    inst = STATO["installati"]
    return [p for p in CATALOGO["lista"] if p["id"] in inst and inst[p["id"]] != p["version"]]


# ── ComfyUI: pacchetti installati in custom_nodes (bridge e nodi per i flussi) ─
def comfy_valida(cart):
    """Cartella di ComfyUI (quella con main.py e custom_nodes), normalizzata; errore se non lo è."""
    cart = os.path.normpath(str(cart or "").strip().strip('"'))
    if not os.path.isfile(os.path.join(cart, "main.py")) or not os.path.isdir(os.path.join(cart, "custom_nodes")):
        raise RuntimeError("la cartella di ComfyUI è quella che contiene main.py e custom_nodes "
                           "(nella versione portable: ComfyUI_windows_portable\\ComfyUI)")
    return cart


def comfy_python():
    """Python usato da ComfyUI (portable: python_embeded; altrimenti venv), per i requirements dei nodi."""
    c = IMP["comfy_dir"]
    for p in (os.path.join(os.path.dirname(c), "python_embeded", "python.exe"),
              os.path.join(c, "venv", "Scripts", "python.exe"), os.path.join(c, ".venv", "Scripts", "python.exe")):
        if os.path.isfile(p):
            return p
    return None


def cartella_pacchetto(p_or_id):
    """Dove sta un pacchetto installato: custom_nodes di ComfyUI per i pacchetti con target comfyui."""
    p = p_or_id if isinstance(p_or_id, dict) else next((x for x in CATALOGO["lista"] if x["id"] == p_or_id), {"id": p_or_id})
    if p.get("target") == "comfyui":
        return os.path.join(IMP["comfy_dir"], "custom_nodes", p["id"]) if IMP["comfy_dir"] else ""
    return os.path.join(PACCHETTI, p["id"])


# ── Installazione dei pacchetti ──────────────────────────────────────────────
_inst_lock = threading.Lock()
LAVORO = {"testo": ""}                 # operazione in corso, mostrata nella finestra


def installa(pid):
    with _inst_lock:
        p = next((x for x in CATALOGO["lista"] if x["id"] == pid), None)
        if not p:
            raise RuntimeError(f"pacchetto {pid} non nel catalogo")
        if pid == ID_GESTORE:
            raise RuntimeError("il gestore si aggiorna scaricandolo di nuovo dalla piattaforma (AI tools)")
        LAVORO["testo"] = f"scarico {p['name']} {p['version']}…"
        dati, h = piattaforma("download", "&id=" + urllib.parse.quote(pid), grezzo=True, timeout=300)
        sha = hashlib.sha256(dati).hexdigest()
        if sha != p["sha256"] or (h.get("X-Content-SHA256") and h["X-Content-SHA256"] != sha):
            raise RuntimeError(f"impronta SHA-256 diversa da quella del catalogo: file scartato ({pid})")
        comfy = p.get("target") == "comfyui"
        if comfy and not IMP["comfy_dir"]:
            raise RuntimeError("indicare prima la cartella di ComfyUI (Impostazioni, Macchina)")
        if pid == "worker" and WORKER.attivo():
            WORKER.ferma()
            riavvia = True
        else:
            riavvia = False
        LAVORO["testo"] = f"estraggo {p['name']}…"
        # pacchetti di ComfyUI in custom_nodes\<id>\ (published\ e gli altri file restano)
        dest = os.path.realpath(os.path.join(IMP["comfy_dir"], "custom_nodes") if comfy else PACCHETTI)
        with zipfile.ZipFile(io.BytesIO(dati)) as z:
            for n in z.namelist():           # niente percorsi fuori dalla cartella di destinazione
                if not os.path.realpath(os.path.join(dest, n)).startswith(dest + os.sep):
                    raise RuntimeError(f"percorso non valido nello zip: {n}")
            z.extractall(dest)               # i file dell'utente (fonti.json, lavoro\…) restano
        req = os.path.join(dest, pid, "requirements.txt")
        py = comfy_python() if comfy else PYTHON
        if os.path.exists(req):
            if not py:
                raise RuntimeError(f"Python di ComfyUI non trovato: installare a mano {req}")
            LAVORO["testo"] = f"installo i moduli di {p['name']}…"
            r = subprocess.run([py, "-m", "pip", "install", "--no-warn-script-location", "-r", req],
                               capture_output=True, text=True, creationflags=NO_WINDOW)
            log(f"pip {pid}: {r.returncode}\n{r.stdout[-2000:]}{r.stderr[-2000:]}")
            if r.returncode != 0:
                raise RuntimeError(f"moduli di {pid} non installati (vedi Registro)")
        STATO["installati"][pid] = p["version"]
        salva_stato()
        log(f"installato {pid} {p['version']} (sha256 {sha})" + (" in ComfyUI: riavviare ComfyUI per caricarlo" if comfy else ""))
        LAVORO["testo"] = ""
        if riavvia:
            WORKER.avvia()


def togli_pacchetto(pid):
    """Toglie un pacchetto di ComfyUI installato da qui (custom_nodes\\<id>), mai il Bridge (2026-12-30)."""
    with _inst_lock:
        p = next((x for x in CATALOGO["lista"] if x["id"] == pid), None)
        if not p or p.get("target") != "comfyui" or p.get("role") == "bridge":
            raise RuntimeError(f"{pid}: si possono togliere solo i pacchetti di nodi di ComfyUI")
        if pid not in STATO["installati"]:
            raise RuntimeError(f"{pid} non è stato installato da ReseArch Tools: va tolto a mano")
        cart = cartella_pacchetto(p)
        if cart and os.path.isdir(cart):
            shutil.rmtree(cart)
        STATO["installati"].pop(pid, None)
        salva_stato()
        log(f"tolto {pid} da ComfyUI: riavviare ComfyUI")


# ── Worker ───────────────────────────────────────────────────────────────────
class Worker:
    def __init__(self):
        self.proc = None
        self.lock = threading.Lock()

    def attivo(self):
        return self.proc is not None and self.proc.poll() is None

    def avvia(self):
        with self.lock:
            if self.attivo():
                return
            cart = os.path.join(PACCHETTI, "worker")
            if not os.path.exists(os.path.join(cart, "worker.py")):
                raise RuntimeError("pacchetto worker non installato")
            tok = decifra(IMP["worker_token"])
            if not IMP["worker_ollama"] and not IMP["worker_comfy"]:
                raise RuntimeError("scegliere almeno Ollama o ComfyUI (Impostazioni, Macchina)")
            if not IMP["worker_nome"] or not tok or not IMP["url"]:
                raise RuntimeError("nome o token della macchina mancanti (Impostazioni)")
            if task_vecchio(subito=True):
                raise RuntimeError(f"c'è ancora l'attività pianificata «{TASK_VECCHIO}»: toglierla prima (vedi la finestra)")
            cfg = {"name": IMP["worker_nome"], "research_url": IMP["url"].rstrip("/"),
                   "ollama": "http://127.0.0.1:11434" if IMP["worker_ollama"] else "",
                   "comfyui": IMP["worker_comfy_url"] if IMP["worker_comfy"] else "",
                   "classes": IMP["worker_classi"] or ["batch"],
                   "kinds": ["chat", "generate", "embed"], "slots": int(IMP["worker_slots"] or 1),
                   "models_allow": IMP["worker_modelli"] or [],
                   # cartella di ComfyUI: per lo spazio del disco dei modelli in AI tools → Server (2026-12-30)
                   "comfyui_dir": IMP["comfy_dir"] if IMP["worker_comfy"] else ""}
            scrivi_json(os.path.join(cart, "worker.json"), cfg)     # senza token
            if os.path.exists(F_STOP):
                os.remove(F_STOP)
            env = {**os.environ, "AI_WORKER_TOKEN": tok, "AI_WORKER_STOPFILE": F_STOP, "PYTHONUNBUFFERED": "1",
                   "PYTHONUTF8": "1",   # uscita su file: UTF-8, non cp1252
                   # comandi da remoto del proprietario (AI tools): il worker li riceve, riavvio e
                   # aggiornamenti li fa il gestore (comandi_worker); si spengono nelle Impostazioni
                   "AI_WORKER_REMOTE": "1" if IMP.get("worker_remoto", True) else "0",
                   "AI_WORKER_CMDFILE": F_CMD, "AI_WORKER_ESITO": F_ESITO,
                   # anche la versione del gestore: AI tools → Server la confronta con il catalogo (2026-12-30)
                   "AI_WORKER_PACKAGES": json.dumps({**STATO["installati"], ID_GESTORE: VERSIONE}),
                   # aggiornare Ollama da remoto (installatore ufficiale): si spegne nelle Impostazioni
                   "AI_WORKER_OLLAMA_UPD": "1" if IMP.get("ollama_remoto", True) and IMP["worker_ollama"] else "0"}
            # registro del worker: oltre 5 MB si mette da parte (worker.log.1, sostituito) e se ne apre uno nuovo
            try:
                if os.path.exists(F_WLOG) and os.path.getsize(F_WLOG) > 5_000_000:
                    os.replace(F_WLOG, F_WLOG + ".1")
            except OSError:
                pass
            out = open(F_WLOG, "a", encoding="utf-8")
            self.proc = subprocess.Popen([PYTHON, "worker.py", "worker.json"], cwd=cart, env=env,
                                         stdout=out, stderr=subprocess.STDOUT, creationflags=NO_WINDOW)
            log(f"worker avviato (pid {self.proc.pid})")

    def ferma(self):
        with self.lock:
            if not self.attivo():
                return
            open(F_STOP, "w").close()
            try:
                self.proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.proc.terminate()
            log("worker fermato")
            self.proc = None


WORKER = Worker()


# ── Comandi da remoto ricevuti dal worker (2026-12-30) ───────────────────────
def esito_comando(c, ok, msg):
    if not c.get("cmd_id"):
        return
    esiti = []
    try:
        with open(F_ESITO, encoding="utf-8") as f:
            esiti = json.load(f)
    except (OSError, ValueError):
        pass
    esiti.append({"cmd_id": c["cmd_id"], "ok": ok, "message": str(msg)[:900]})
    scrivi_json(F_ESITO, esiti)


def comandi_worker():
    """Il worker chiede un riavvio o un aggiornamento (comando del proprietario dalla piattaforma)."""
    while True:
        time.sleep(2)
        if not os.path.exists(F_CMD):
            continue
        c = leggi_json(F_CMD, {})
        try:
            os.remove(F_CMD)
        except OSError:
            pass
        log(f"comando da remoto: {c}")
        try:
            if not IMP.get("worker_remoto", True):
                raise RuntimeError("comandi da remoto disattivati in ReseArch Tools")
            if c.get("cmd") == "restart":
                WORKER.ferma()
                WORKER.avvia()
            elif c.get("cmd") == "update" and str(c.get("package", "")) == ID_GESTORE:
                aggiorna_se_stesso(c)              # l'esito si scrive prima del riavvio
            elif c.get("cmd") == "ollama_update":
                aggiorna_ollama(c, str(c.get("version") or ""))
            elif c.get("cmd") == "uninstall":
                togli_pacchetto(str(c.get("package", "")))
                esito_comando(c, True, f"{c.get('package')} tolto da ComfyUI: riavviare ComfyUI")
            elif c.get("cmd") == "update":
                pid = str(c.get("package", ""))
                aggiorna_catalogo()
                p = next((x for x in CATALOGO["lista"] if x["id"] == pid), None)
                if not p or not (pid == "worker" or p.get("target") == "comfyui"):
                    raise RuntimeError(f"pacchetto {pid} non aggiornabile da remoto")
                installa(pid)
                esito_comando(c, True, f"installato {pid} {p['version']}"
                              + (": riavviare ComfyUI per caricarlo" if p.get("target") == "comfyui" else ""))
            else:
                raise RuntimeError(f"comando sconosciuto: {c.get('cmd')}")
        except Exception as e:  # noqa: BLE001
            log(f"comando da remoto: errore: {e}")
            esito_comando(c, False, e)


# ── ReseArch Tools si aggiorna da sé (2026-12-30, _doc/arch-server-ai-spark.md §4) ───────────────
# Scarica lo zip del catalogo (impronta SHA-256), salva i file attuali in dati\precedente\ (per tornare
# indietro a mano), sostituisce i propri file (mai python\, dati\, pacchetti\), ferma il worker e avvia
# la nuova versione, che aspetta la chiusura di questa e riaccende il worker se era acceso all'avvio.
F_PRECEDENTE = os.path.join(DATI, "precedente")
NON_TOCCARE = ("python/", "dati/", "pacchetti/")
ICONA = {"i": None}


def aggiorna_se_stesso(c=None, apri=False):
    with _inst_lock:
        aggiorna_catalogo()
        p = next((x for x in CATALOGO["lista"] if x["id"] == ID_GESTORE), None)
        if not p:
            raise RuntimeError("ReseArch Tools non è nel catalogo")
        if p["version"] == VERSIONE:
            raise RuntimeError(f"ReseArch Tools è già alla versione {VERSIONE}")
        LAVORO["testo"] = f"scarico ReseArch Tools {p['version']}…"
        dati, h = piattaforma("download", "&id=" + ID_GESTORE, grezzo=True, timeout=300)
        sha = hashlib.sha256(dati).hexdigest()
        if sha != p["sha256"] or (h.get("X-Content-SHA256") and h["X-Content-SHA256"] != sha):
            raise RuntimeError("impronta SHA-256 diversa da quella del catalogo: ReseArch Tools non aggiornato")
        pref = ID_GESTORE + "/"
        with zipfile.ZipFile(io.BytesIO(dati)) as z:
            nomi = [n for n in z.namelist() if not n.endswith("/")]
            for n in nomi:
                rel = n[len(pref):] if n.startswith(pref) else ""
                if not rel or "\\" in n or ".." in rel.split("/") or rel.startswith(NON_TOCCARE):
                    raise RuntimeError(f"percorso non valido nello zip: {n}")
            shutil.rmtree(F_PRECEDENTE, ignore_errors=True)
            for n in nomi:
                rel = n[len(pref):]
                dest = os.path.join(BASE, *rel.split("/"))
                if os.path.exists(dest):
                    copia = os.path.join(F_PRECEDENTE, *rel.split("/"))
                    os.makedirs(os.path.dirname(copia), exist_ok=True)
                    shutil.copy2(dest, copia)
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                with z.open(n) as src, open(dest + ".nuovo", "wb") as dst:
                    dst.write(src.read())
                os.replace(dest + ".nuovo", dest)
        req = os.path.join(BASE, "requirements-gestore.txt")
        if os.path.exists(req):                 # moduli nuovi della versione nuova (già presenti: pochi secondi)
            LAVORO["testo"] = "controllo i moduli di ReseArch Tools…"
            r = subprocess.run([PYTHON, "-m", "pip", "install", "--no-warn-script-location", "-q", "-r", req],
                               capture_output=True, text=True, creationflags=NO_WINDOW, timeout=600)
            log(f"pip gestore: {r.returncode} {r.stderr[-1000:]}")
        log(f"ReseArch Tools {p['version']} installato (sha256 {sha}); copia della versione {VERSIONE} in {F_PRECEDENTE}")
        if c:
            esito_comando(c, True, f"ReseArch Tools {p['version']} installato: riavvio del gestore")
        LAVORO["testo"] = "riavvio di ReseArch Tools…"
    riavvia_gestore(apri)


def riavvia_gestore(apri=False):
    WORKER.ferma()
    argv = [sys.executable, os.path.join(BASE, "gestore.py"), "--attendi", str(os.getpid())] + (["--apri"] if apri else [])
    subprocess.Popen(argv, cwd=BASE, creationflags=NO_WINDOW | 0x00000008)   # DETACHED_PROCESS
    log("gestore: riavvio per l'aggiornamento")
    try:
        if ICONA["i"]:
            ICONA["i"].stop()
    except Exception:  # noqa: BLE001
        pass
    threading.Timer(1.5, lambda: os._exit(0)).start()


def attendi_processo(pid, secondi=60):
    """La nuova versione aspetta che la vecchia sia chiusa (porta della finestra, icona, worker)."""
    k = ctypes.windll.kernel32
    h = k.OpenProcess(0x00100000, False, int(pid))          # SYNCHRONIZE
    if h:
        k.WaitForSingleObject(h, int(secondi * 1000))
        k.CloseHandle(h)


# ── Ollama per Windows da remoto (2026-12-30): installatore ufficiale, firma controllata ─────────────
RE_VER = re.compile(r"^\d{1,3}\.\d{1,3}\.\d{1,3}(-rc\d{1,3})?$")


def ollama_versione():
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/version", timeout=5) as r:
            return json.loads(r.read().decode("utf-8")).get("version") or ""
    except Exception:  # noqa: BLE001
        return ""


def aggiorna_ollama(c, ver=""):
    if not IMP.get("ollama_remoto", True):
        raise RuntimeError("aggiornamento di Ollama da remoto disattivato in ReseArch Tools (Impostazioni)")
    if ver and not RE_VER.match(ver):
        raise RuntimeError(f"versione non valida: {ver}")
    url = (f"https://github.com/ollama/ollama/releases/download/v{ver}/OllamaSetup.exe" if ver
           else "https://ollama.com/download/OllamaSetup.exe")
    prima = ollama_versione()
    f = os.path.join(DATI, "OllamaSetup.exe")
    LAVORO["testo"] = f"scarico Ollama {ver or '(ultima)'}…"
    req = urllib.request.Request(url, headers={"User-Agent": f"ReseArchTools/{VERSIONE}"})
    with urllib.request.urlopen(req, timeout=900) as r, open(f + ".part", "wb") as out:
        shutil.copyfileobj(r, out)
    os.replace(f + ".part", f)
    try:
        # firma Authenticode valida e intestata a Ollama, prima di eseguirlo
        q = f.replace("'", "''")
        r = subprocess.run(["powershell", "-NoProfile", "-Command",
                            f"$s = Get-AuthenticodeSignature -LiteralPath '{q}'; $s.Status.ToString() + '|' + $s.SignerCertificate.Subject"],
                           capture_output=True, text=True, creationflags=NO_WINDOW, timeout=120)
        stato, _, soggetto = r.stdout.strip().partition("|")
        if stato != "Valid" or "ollama" not in soggetto.lower():
            raise RuntimeError(f"firma dell'installatore di Ollama non valida ({stato or '?'}; {soggetto[:120]}): non eseguito")
        LAVORO["testo"] = "installo Ollama…"
        r = subprocess.run([f, "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-"],
                           creationflags=NO_WINDOW, timeout=1800)
        if r.returncode != 0:
            raise RuntimeError(f"installatore di Ollama: codice {r.returncode}")
    finally:
        try:
            os.remove(f)
        except OSError:
            pass
    # Ollama di nuovo in ascolto (se l'installatore non l'ha riavviato, lo si avvia)
    dopo = ""
    for i in range(45):
        dopo = ollama_versione()
        if dopo:
            break
        if i == 10:
            app = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Ollama", "ollama app.exe")
            if os.path.exists(app):
                subprocess.Popen([app], creationflags=0x00000008)
        time.sleep(2)
    LAVORO["testo"] = ""
    msg = f"Ollama {prima or '?'} → {dopo or 'non risponde: avviarlo a mano'}"
    log(msg)
    esito_comando(c, bool(dopo), msg)


_task = {"t": 0, "c": False}


def task_vecchio(subito=False):
    """C'è ancora l'attività pianificata della guida? (controllo al più ogni 30 s)"""
    if subito or time.time() - _task["t"] > 30:
        r = subprocess.run(["schtasks", "/Query", "/TN", TASK_VECCHIO], capture_output=True, creationflags=NO_WINDOW)
        _task.update(t=time.time(), c=r.returncode == 0)
    return _task["c"]


# ── Avvio con Windows: collegamento nella cartella Esecuzione automatica ─────
def collegamento():
    return os.path.join(os.environ["APPDATA"], r"Microsoft\Windows\Start Menu\Programs\Startup", "ReseArch Tools.lnk")


F_ICO = os.path.join(DATI, "ReseArchTools.ico")


def crea_collegamento(lnk):
    """Collegamento che avvia il gestore senza finestra nera, con l'icona RA."""
    pyw = os.path.join(PYDIR, "pythonw.exe")
    ps = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:L);$s.TargetPath=$env:T;"
          "$s.Arguments='\"'+$env:A+'\"';$s.WorkingDirectory=$env:W;$s.IconLocation=$env:I;"
          "$s.Description='ReseArch AI Tools';$s.Save()")
    env = {**os.environ, "L": lnk, "T": pyw, "A": os.path.join(BASE, "gestore.py"), "W": BASE, "I": F_ICO}
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], env=env, creationflags=NO_WINDOW, check=True)


def collegamenti_menu():
    """Icona .ico e collegamenti «ReseArch AI Tools» su Desktop e menu Start (rifatti a ogni avvio:
    seguono la cartella se viene spostata)."""
    try:
        immagine(piccola=False).save(F_ICO, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64)])
        for cart in (os.path.join(os.environ["USERPROFILE"], "Desktop"),
                     os.path.join(os.environ["APPDATA"], r"Microsoft\Windows\Start Menu\Programs")):
            if os.path.isdir(cart):
                crea_collegamento(os.path.join(cart, "ReseArch AI Tools.lnk"))
        if os.path.exists(collegamento()):
            crea_collegamento(collegamento())
    except Exception as e:  # noqa: BLE001
        log(f"collegamenti: {e}")


def imposta_avvio(si):
    lnk = collegamento()
    if not si:
        if os.path.exists(lnk):
            os.remove(lnk)
        return
    crea_collegamento(lnk)


# ── Terminale per un pacchetto (lettore) ─────────────────────────────────────
def terminale(pid):
    cart = os.path.join(PACCHETTI, pid)
    if not os.path.isdir(cart):
        raise RuntimeError(f"pacchetto {pid} non installato")
    env = {**os.environ, "PYTHONUTF8": "1", "PATH": PYDIR + os.pathsep + os.path.join(PYDIR, "Scripts") + os.pathsep + os.environ.get("PATH", "")}
    tok = decifra(IMP["token"])
    if tok:
        env["RESEARCH_AI_TOKEN"] = tok
    msg = f"ReseArch Tools - {pid}: usare  python <programma>.py ...   (token personale gia' impostato)"
    subprocess.Popen(["cmd", "/k", f"title ReseArch Tools - {pid} & echo {msg}"], cwd=cart, env=env,
                     creationflags=NEW_CONSOLE)


# ── Finestra di gestione (http://127.0.0.1:PORTA, con chiave segreta) ────────
CHIAVE = secrets.token_urlsafe(24)
F_CHIAVE = os.path.join(DATI, "finestra.key")   # per riaprire la finestra da una seconda copia


def stato_pubblico():
    inst = STATO["installati"]
    pacc = []
    visti = set()
    for p in CATALOGO["lista"]:
        visti.add(p["id"])
        pacc.append({**p, "installata": inst.get(p["id"], ""),
                     "terminale": p["id"] not in ("worker", ID_GESTORE) and p["id"] in inst
                                  and p.get("target") != "comfyui"})
    for pid, v in inst.items():
        if pid not in visti:
            pacc.append({"id": pid, "name": pid, "version": "", "description": "(non più nel catalogo)",
                         "installata": v, "terminale": False})
    def coda(p, n=40):
        try:
            with open(p, encoding="utf-8", errors="replace") as f:
                return "".join(f.readlines()[-n:])
        except OSError:
            return ""
    primi = {ID_GESTORE: 0, "worker": 1}
    pacc.sort(key=lambda x: (primi.get(x["id"], 2), x["name"].lower()))
    return {"versione": VERSIONE, "pacchetti": pacc, "errore_catalogo": CATALOGO["errore"],
            "lavoro": LAVORO["testo"], "worker_attivo": WORKER.attivo(), "task_vecchio": task_vecchio(),
            "imp": {"url": IMP["url"], "token": bool(IMP["token"]), "worker_nome": IMP["worker_nome"],
                    "worker_token": bool(IMP["worker_token"]), "worker_classi": IMP["worker_classi"],
                    "worker_slots": IMP["worker_slots"], "worker_modelli": IMP["worker_modelli"],
                    "worker_avvio": IMP["worker_avvio"], "avvio_windows": os.path.exists(collegamento()),
                    "worker_ollama": IMP["worker_ollama"], "worker_comfy": IMP["worker_comfy"],
                    "worker_comfy_url": IMP["worker_comfy_url"], "comfy_dir": IMP["comfy_dir"],
                    "worker_remoto": IMP.get("worker_remoto", True), "ollama_remoto": IMP.get("ollama_remoto", True)},
            "log_worker": coda(F_WLOG), "log": coda(F_LOG)}


def esegui(azione, d):
    if azione == "catalogo":
        aggiorna_catalogo()
    elif azione == "installa":
        installa(str(d.get("id", "")))
    elif azione == "aggiorna_gestore":
        # dalla finestra: la nuova versione riapre la finestra (la chiave cambia a ogni avvio)
        threading.Thread(target=lambda: _prova(lambda: aggiorna_se_stesso(apri=True)), daemon=True).start()
    elif azione == "worker":
        (WORKER.avvia if d.get("attivo") else WORKER.ferma)()
        IMP["worker_avvio"] = bool(d.get("attivo"))
        salva_imp()
    elif azione == "terminale":
        terminale(str(d.get("id", "")))
    elif azione == "apri":
        cart = cartella_pacchetto(str(d["id"])) if d.get("id") else DATI
        if not cart or not os.path.isdir(cart):
            raise RuntimeError("cartella non trovata")
        os.startfile(cart)
    elif azione == "svuota_registro":
        f = F_WLOG if d.get("quale") == "worker" else F_LOG
        open(f, "w", encoding="utf-8").close()
    elif azione == "togli_task":
        subprocess.run(["schtasks", "/End", "/TN", TASK_VECCHIO], capture_output=True, creationflags=NO_WINDOW)
        r = subprocess.run(["schtasks", "/Delete", "/TN", TASK_VECCHIO, "/F"], capture_output=True, text=True,
                           creationflags=NO_WINDOW)
        task_vecchio(subito=True)
        if r.returncode != 0:
            raise RuntimeError("attività non tolta: " + (r.stderr or r.stdout).strip())
    elif azione == "impostazioni":
        url = str(d.get("url", IMP["url"])).strip().rstrip("/")
        if url and not url.startswith("https://"):
            raise RuntimeError("l'indirizzo della piattaforma deve iniziare con https://")
        IMP["url"] = url
        if "worker_nome" in d:
            IMP["worker_nome"] = str(d["worker_nome"]).strip()
        for k in ("token", "worker_token"):
            if d.get(k + "_togli"):
                if k == "worker_token":
                    WORKER.ferma()           # senza token il worker non può restare acceso
                IMP[k] = ""
            elif d.get(k):                   # vuoto = lascia quello salvato
                IMP[k] = cifra(str(d[k]).strip())
        if "worker_classi" in d:
            IMP["worker_classi"] = [c for c in d["worker_classi"] if c in ("batch", "realtime")] or ["batch"]
        if "worker_slots" in d:
            IMP["worker_slots"] = max(1, min(8, int(d["worker_slots"] or 1)))
        if "worker_modelli" in d:
            IMP["worker_modelli"] = [m.strip() for m in str(d["worker_modelli"]).split(",") if m.strip()]
        for k in ("worker_ollama", "worker_comfy", "worker_remoto", "ollama_remoto"):
            if k in d:
                IMP[k] = bool(d[k])
        if "worker_comfy_url" in d:
            u = str(d["worker_comfy_url"]).strip().rstrip("/")
            if u and not (u.startswith("http://127.0.0.1:") or u.startswith("http://localhost:")):
                raise RuntimeError("ComfyUI va raggiunto solo su questo computer (http://127.0.0.1:porta)")
            IMP["worker_comfy_url"] = u or "http://127.0.0.1:8188"
        if "comfy_dir" in d:
            IMP["comfy_dir"] = comfy_valida(d["comfy_dir"]) if str(d["comfy_dir"]).strip() else ""
        if "avvio_windows" in d:
            imposta_avvio(bool(d["avvio_windows"]))
        salva_imp()
        threading.Thread(target=aggiorna_catalogo, daemon=True).start()
    else:
        raise RuntimeError(f"azione sconosciuta: {azione}")


class Finestra(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _ok_origine(self):
        host = self.headers.get("Host", "")
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        return host in (f"127.0.0.1:{PORTA}", f"localhost:{PORTA}") and q.get("k", [""])[0] == CHIAVE

    def _manda(self, codice, corpo, tipo="application/json; charset=utf-8"):
        b = corpo if isinstance(corpo, bytes) else json.dumps(corpo, ensure_ascii=False).encode("utf-8")
        self.send_response(codice)
        self.send_header("Content-Type", tipo)
        self.send_header("Content-Length", str(len(b)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if not self._ok_origine():
            return self._manda(403, {"errore": "accesso negato"})
        percorso = urllib.parse.urlparse(self.path).path
        if percorso == "/":
            with open(os.path.join(BASE, "finestra.html"), "rb") as f:
                return self._manda(200, f.read(), "text/html; charset=utf-8")
        if percorso == "/logo.png":
            with open(os.path.join(BASE, "logo.png"), "rb") as f:
                return self._manda(200, f.read(), "image/png")
        if percorso == "/stato":
            return self._manda(200, stato_pubblico())
        self._manda(404, {"errore": "non trovato"})

    def do_POST(self):
        if not self._ok_origine() or "application/json" not in (self.headers.get("Content-Type") or ""):
            return self._manda(403, {"errore": "accesso negato"})
        n = int(self.headers.get("Content-Length") or 0)
        try:
            d = json.loads(self.rfile.read(min(n, 65536)) or b"{}")
            esegui(urllib.parse.urlparse(self.path).path.strip("/"), d)
            self._manda(200, {"ok": True})
        except Exception as e:  # noqa: BLE001
            LAVORO["testo"] = ""
            log(f"errore: {e}")
            self._manda(200, {"ok": False, "errore": str(e)})


def apri_finestra(sezione=""):
    webbrowser.open(f"http://127.0.0.1:{PORTA}/?k={CHIAVE}" + (f"#{sezione}" if sezione else ""))


# ── Icona vicino all'orologio ────────────────────────────────────────────────
def icona_orologio():
    """Icona vicino all'orologio: «R» nera e «A» rosso Sapienza su fondo bianco."""
    from PIL import Image, ImageDraw
    L = 256
    img = Image.new("RGBA", (L, L), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((4, 4, L - 4, L - 4), 40, fill=(255, 255, 255, 255))
    dim = 150
    lr, la = d.textlength("R", font_size=dim), d.textlength("A", font_size=dim)
    x = (L - lr - la) / 2
    d.text((x, L / 2 + 4), "R", fill=(0, 0, 0, 255), font_size=dim, anchor="lm")
    d.text((x + lr, L / 2 + 4), "A", fill=(130, 36, 51, 255), font_size=dim, anchor="lm")   # #822433
    return img.resize((64, 64), Image.LANCZOS)


def immagine(piccola=True):
    from PIL import Image, ImageDraw
    L = 256
    img = Image.new("RGBA", (L, L), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((4, 4, L - 4, L - 4), 48, fill=(0, 0, 0, 179))     # nero al 70%
    dim = 144
    lr, la = d.textlength("R", font_size=dim), d.textlength("A", font_size=dim)
    x = (L - lr - la) / 2
    d.text((x, L / 2 + 4), "R", fill="white", font_size=dim, anchor="lm")
    d.text((x + lr, L / 2 + 4), "A", fill=(130, 36, 51, 255), font_size=dim, anchor="lm")   # rosso Sapienza #822433
    return img.resize((64, 64), Image.LANCZOS) if piccola else img


def _prova(f):
    try:
        f()
    except Exception as e:  # noqa: BLE001
        log(f"aggiornamento di ReseArch Tools: {e}")
        LAVORO["testo"] = f"Aggiornamento di ReseArch Tools non riuscito: {e}"   # resta nella finestra


def main():
    # avviato dalla versione precedente dopo un aggiornamento: aspetta che si chiuda
    if "--attendi" in sys.argv:
        try:
            attendi_processo(int(sys.argv[sys.argv.index("--attendi") + 1]))
        except (ValueError, IndexError):
            pass
    # una sola copia: se la porta è occupata il gestore è già acceso
    s = socket.socket()
    try:
        s.bind(("127.0.0.1", PORTA))
    except OSError:
        try:
            with open(F_CHIAVE, encoding="ascii") as f:
                webbrowser.open(f"http://127.0.0.1:{PORTA}/?k={f.read().strip()}")
        except OSError:
            pass
        return
    s.close()
    with open(F_CHIAVE, "w", encoding="ascii") as f:
        f.write(CHIAVE)
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORTA), Finestra)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    log(f"gestore {VERSIONE} avviato")
    threading.Thread(target=collegamenti_menu, daemon=True).start()
    threading.Thread(target=comandi_worker, daemon=True).start()

    import pystray

    def controllo():
        while True:
            aggiorna_catalogo()
            n = len(aggiornamenti())
            try:
                icona.title = "ReseArch Tools" + (f" — {n} aggiornamenti" if n else "")
                icona.update_menu()
                if n:
                    icona.notify(f"{n} aggiornamenti disponibili: apri ReseArch Tools", "ReseArch Tools")
            except Exception:  # noqa: BLE001
                pass
            time.sleep(3600)

    def cambia_worker(icon, item):
        try:
            esegui("worker", {"attivo": not WORKER.attivo()})
        except Exception as e:  # noqa: BLE001
            log(f"worker: {e}")
            icon.notify(str(e), "ReseArch Tools")
        icon.update_menu()

    def esci(icon, item):
        WORKER.ferma()
        log("gestore chiuso")
        icon.stop()
        srv.shutdown()

    menu = pystray.Menu(
        pystray.MenuItem("Apri ReseArch Tools", lambda i, it: apri_finestra(), default=True),
        pystray.MenuItem("Worker attivo", cambia_worker, checked=lambda it: WORKER.attivo()),
        pystray.MenuItem(lambda it: f"Aggiornamenti ({len(aggiornamenti())})" if aggiornamenti() else "Nessun aggiornamento",
                         lambda i, it: apri_finestra("pacchetti")),
        pystray.MenuItem("Impostazioni…", lambda i, it: apri_finestra("impostazioni")),
        pystray.MenuItem("Registro", lambda i, it: os.startfile(F_LOG) if os.path.exists(F_LOG) else None),
        pystray.Menu.SEPARATOR,
        pystray.MenuItem("Esci", esci),
    )
    icona = pystray.Icon("ReseArchTools", icona_orologio(), "ReseArch Tools", menu)
    ICONA["i"] = icona

    def all_avvio(icon):
        icon.visible = True
        threading.Thread(target=controllo, daemon=True).start()
        if IMP["worker_avvio"]:
            try:
                WORKER.avvia()
            except Exception as e:  # noqa: BLE001
                log(f"worker all'avvio: {e}")
        if not IMP["url"] or not IMP["token"]:
            apri_finestra("impostazioni")
        elif "--apri" in sys.argv:          # riavvio dopo un aggiornamento chiesto dalla finestra
            apri_finestra("pacchetti")

    icona.run(setup=all_avvio)


if __name__ == "__main__":
    main()
