#!/usr/bin/env python3
"""ReseArch — lavoratore del server AI condiviso.

Va a prendere i lavori dalla coda di ReseArch (api/ai_jobs.php) con connessioni HTTPS in uscita,
li esegue con l'Ollama locale e rimanda testo parziale, risultato e misure.
Nessuna porta aperta sulla macchina. Documentazione: _doc/arch-server-ai-spark.md

Uso:   python3 worker.py [worker.json]
Solo libreria standard di Python 3.9+.

Tipi di lavoro (kind):
  chat      params = {messages, options?, think?, format?, keep_alive?, tools?}  → /api/chat
  generate  params = {prompt, system?, options?, think?, format?, keep_alive?, images?} → /api/generate
  embed     params = {input}  (stringa o lista)                                  → /api/embed
  comfy     params = {flow, prompt, images:[{node, file_id, name}], outputs}     → ComfyUI /prompt
            (flussi forniti da ReseArch, §15 di _doc/arch-server-ai-spark.md; serve il pacchetto
            research_bridge in ComfyUI)

Configurazione: "ollama": "" per non offrire Ollama; "comfyui": "http://127.0.0.1:8188" per offrire
ComfyUI; "gpu_exclusive": true (predefinito) = un lavoro alla volta sulla scheda, con la memoria
liberata quando si passa da Ollama a ComfyUI e viceversa (false sulla Spark, dove stanno insieme).

Comandi da remoto (2026-12-30, api/ai_machines.php, §19 di _doc/arch-server-ai-spark.md): ogni 30 s il
worker chiede i comandi che il PROPRIETARIO della macchina ha dato da AI tools (elenco chiuso, nessuna
shell): ollama_pull / ollama_rm (modelli), update (worker o pacchetti di ComfyUI, con controllo SHA-256),
restart, log (ultime righe del registro). "remote": false in worker.json (o AI_WORKER_REMOTE=0 dal
gestore) li rifiuta tutti. Riavvio e aggiornamento del worker solo se qualcuno lo riavvia: systemd
(Restart=always) o il gestore ReseArch Tools su Windows (che riceve la richiesta in un file).
"comfyui_dir": cartella di ComfyUI, per aggiornare i suoi pacchetti su Linux (custom_nodes).
"""
import collections
import hashlib
import importlib.util
import io
import platform
import re
import shutil
import subprocess
import zipfile
import json
import os
import uuid
import signal
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

VERSION = "2026-12-31d"
STOP = threading.Event()
LOGBUF = collections.deque(maxlen=500)     # ultime righe del registro, per il comando «log»
BASE = os.path.dirname(os.path.abspath(__file__))


def log(*a):
    riga = time.strftime("%Y-%m-%d %H:%M:%S") + " " + " ".join(str(x) for x in a)
    LOGBUF.append(riga)
    print(riga, flush=True)


# ── Configurazione ───────────────────────────────────────────────────────────
def load_config(path):
    with open(path, encoding="utf-8") as f:
        c = json.load(f)
    c.setdefault("ollama", "http://127.0.0.1:11434")
    c.setdefault("classes", ["realtime"])
    c.setdefault("kinds", ["chat", "generate", "embed"])
    c.setdefault("slots", 2)                 # lavori contemporanei (≤ OLLAMA_NUM_PARALLEL)
    c.setdefault("models_allow", [])         # vuoto = tutti i modelli di Ollama
    c.setdefault("update_interval_s", 0.4)   # ogni quanto si manda il testo parziale
    c.setdefault("heartbeat_s", 10)
    c.setdefault("comfyui", "")               # es. http://127.0.0.1:8188; vuoto = ComfyUI non offerto
    c.setdefault("gpu_exclusive", True)
    c.setdefault("remote", True)              # comandi da remoto del proprietario (AI tools)
    c.setdefault("comfyui_dir", "")           # cartella di ComfyUI: aggiornare i suoi pacchetti (Linux)
    # token di Hugging Face per i modelli riservati (licenza da accettare): solo verso huggingface.co, mai alla
    # piattaforma; anche dalla variabile AI_WORKER_HF_TOKEN (2026-12-31)
    c.setdefault("hf_token", os.environ.get("AI_WORKER_HF_TOKEN", ""))
    if os.environ.get("AI_WORKER_REMOTE") in ("0", "1"):     # dal gestore ReseArch Tools (Windows)
        c["remote"] = os.environ["AI_WORKER_REMOTE"] == "1"
    c["comfyui"] = (c["comfyui"] or "").rstrip("/")
    # tipi offerti: quelli di Ollama solo se c'è Ollama, comfy solo se c'è ComfyUI
    ks = [k for k in c["kinds"] if k not in ("comfy", "proc") and c["ollama"]]
    if c["comfyui"]:
        ks.append("comfy")
    c.setdefault("procedures", True)          # procedure certificate installate in procedure/ (§20)
    if c["procedures"]:
        ks.append("proc")
    c["kinds"] = ks
    c["research_url"] = c["research_url"].rstrip("/")
    # avviato dal gestore ReseArch Tools: il token arriva dall'ambiente, non sta scritto nel file
    if not c.get("token") and os.environ.get("AI_WORKER_TOKEN"):
        c["token"] = os.environ["AI_WORKER_TOKEN"]
    if not c.get("token"):
        raise SystemExit("token mancante (voce token in worker.json o variabile AI_WORKER_TOKEN)")
    return c


CFG = None


# ── HTTP ─────────────────────────────────────────────────────────────────────
def http_json(url, body=None, headers=None, timeout=60):
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, method="POST" if data is not None else "GET")
    req.add_header("Content-Type", "application/json")
    req.add_header("User-Agent", f"ReseArch-ai-worker/{VERSION}")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def research_bin(action, query="", data=None, body=None, timeout=300, api="ai_jobs.php"):
    """Chiamata a api/ai_jobs.php con corpo binario (data) o JSON (body); risposta binaria se non JSON."""
    url = f"{CFG['research_url']}/api/{api}?action={action}{query}"
    raw = data if data is not None else json.dumps(body or {}).encode("utf-8")
    req = urllib.request.Request(url, data=raw, method="POST")
    req.add_header("Content-Type", "application/octet-stream" if data is not None else "application/json")
    req.add_header("User-Agent", f"ReseArch-ai-worker/{VERSION}")
    req.add_header("X-AI-Worker", CFG["name"])
    req.add_header("Authorization", "Bearer " + CFG["token"])
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            out = r.read()
            ctype = r.headers.get("Content-Type") or ""
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode("utf-8")).get("error", "")
        except Exception:  # noqa: BLE001
            msg = ""
        raise RuntimeError(f"ReseArch {action}: HTTP {e.code} {msg}") from None
    if "application/json" in ctype:
        j = json.loads(out.decode("utf-8"))
        if not j.get("success"):
            raise RuntimeError(f"ReseArch {action}: {j.get('error')}")
        return j.get("data")
    return out


def research(action, body, timeout=60, api="ai_jobs.php"):
    """Chiamata a api/ai_jobs.php (o api/ai_machines.php) come lavoratore. Ritorna data o solleva RuntimeError."""
    url = f"{CFG['research_url']}/api/{api}?action={action}"
    h = {"X-AI-Worker": CFG["name"], "Authorization": "Bearer " + CFG["token"], "X-AI-Token": CFG["token"]}
    try:
        res = http_json(url, body, h, timeout)
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read().decode("utf-8")).get("error", "")
        except Exception:  # noqa: BLE001
            msg = ""
        raise RuntimeError(f"ReseArch {action}: HTTP {e.code} {msg}") from None
    if not res.get("success"):
        raise RuntimeError(f"ReseArch {action}: {res.get('error')}")
    return res.get("data")


# ── Modelli disponibili (aggiornati ogni minuto) ─────────────────────────────
_models = {"t": 0.0, "list": []}
_models_lock = threading.Lock()


def models():
    with _models_lock:
        if time.time() - _models["t"] < 60:
            return _models["list"]
        if not CFG["ollama"]:
            _models["list"] = comfy_flows() + procedure_eseguibili(set())
            _models["t"] = time.time()
            return _models["list"]
        try:
            tags = http_json(CFG["ollama"] + "/api/tags", timeout=10).get("models", [])
            allow = set(CFG["models_allow"])
            out = []
            for m in tags:
                if allow and m.get("name") not in allow:
                    continue
                d = m.get("details") or {}
                card = {"name": m.get("name"), "size": m.get("size"),
                        "parameters": d.get("parameter_size"), "quantization": d.get("quantization_level"),
                        "family": d.get("family")}
                card.update(show_card(m.get("name")))
                out.append(card)
            _models["list"] = out + comfy_flows() + procedure_eseguibili({m.get("name") for m in tags}, True)
        except Exception as e:  # noqa: BLE001
            log("Ollama non raggiungibile:", e)
            _models["list"] = comfy_flows() + procedure_eseguibili(set())
        _models["t"] = time.time()
        return _models["list"]


_cards = {}


def show_card(name):
    """Capacità, contesto massimo e livelli di thinking di un modello (/api/show), tenuti in memoria."""
    if name in _cards:
        return _cards[name]
    try:
        j = http_json(CFG["ollama"] + "/api/show", {"model": name}, timeout=20)
        info = j.get("model_info") or {}
        ctx = next((v for k, v in info.items() if k.endswith(".context_length")), None)
        th = j.get("thinking")
        th = th if isinstance(th, dict) and isinstance(th.get("values"), list) else None
        _cards[name] = {"capabilities": j.get("capabilities") or [], "context_length": ctx, "thinking": th}
    except Exception as e:  # noqa: BLE001
        log(f"/api/show {name}: {e}")
        return {}
    return _cards[name]


def runtime_info():
    """Versione di Ollama e modelli in memoria (/api/ps), da mandare con ogni claim."""
    out = {"comfyui": bool(CFG["comfyui"])}
    if CFG["comfyui"]:
        # per AI tools → Flussi ComfyUI: versione e, per ogni flusso non eseguibile, cosa manca
        out["comfyui_version"] = _comfy["version"]
        out["comfy_missing"] = {n: m[:30] for n, m in _comfy["mancanze"].items()}
    # comandi da remoto: che cosa accetta questa macchina, sistema, versioni dei pacchetti installati
    out["remote"] = remote_caps()
    out["os"] = platform.system()
    out["packages"] = versioni_pacchetti()
    try:
        out["hw"] = hw_info()
    except Exception as e:  # noqa: BLE001
        log(f"hw: {e}")
    if not CFG["ollama"]:
        return out
    try:
        out["ollama_version"] = http_json(CFG["ollama"] + "/api/version", timeout=5).get("version")
        out["running"] = [{"name": m.get("name"), "size": m.get("size"), "size_vram": m.get("size_vram"),
                           "expires_at": m.get("expires_at")}
                          for m in http_json(CFG["ollama"] + "/api/ps", timeout=5).get("models", [])]
    except Exception:  # noqa: BLE001
        pass
    return out


# ── Hardware: GPU, CPU e memoria, per AI tools → Server ────────────────────
# Solo libreria standard: nvidia-smi per le GPU NVIDIA, /proc o le chiamate di sistema per CPU e RAM.
# Nome della CPU e core una volta sola; memoria al più ogni 15 s (runtime_info va con ogni claim).
# Byte ovunque. GPU senza VRAM propria (DGX Spark: memoria unificata) → vram_total None.
_hw = {"t": 0.0, "fisso": None, "dati": None}


def _esegui(args, timeout=5):
    try:
        r = subprocess.run(args, capture_output=True, text=True, timeout=timeout,
                           env={**os.environ, "LC_ALL": "C"},
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return r.stdout if r.returncode == 0 else ""
    except (OSError, subprocess.SubprocessError):
        return ""


def _cpu_nome():
    sistema = platform.system()
    if sistema == "Windows":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as k:
                return " ".join(str(winreg.QueryValueEx(k, "ProcessorNameString")[0]).split())
        except OSError:
            return platform.processor()
    if sistema == "Linux":
        try:
            with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as f:
                for riga in f:
                    if riga.lower().startswith("model name"):
                        return " ".join(riga.split(":", 1)[1].split())
        except OSError:
            pass
        # ARM (DGX Spark): /proc/cpuinfo non ha il nome; lscpu elenca i gruppi di core (es. X925 + A725)
        nomi = []
        for riga in _esegui(["lscpu"]).splitlines():
            if riga.strip().startswith("Model name:"):
                n = riga.split(":", 1)[1].strip()
                if n and n not in nomi:
                    nomi.append(n)
        if nomi:
            return " + ".join(nomi)
    if sistema == "Darwin":
        n = _esegui(["sysctl", "-n", "machdep.cpu.brand_string"]).strip()
        if n:
            return n
    return platform.processor() or platform.machine()


def _ram():
    """(totale, libera) in byte, o (None, None)."""
    sistema = platform.system()
    if sistema == "Linux":
        v = {}
        with open("/proc/meminfo", encoding="utf-8") as f:
            for riga in f:
                k, _, resto = riga.partition(":")
                p = resto.split()
                if p and p[0].isdigit():
                    v[k] = int(p[0]) * 1024
        return v.get("MemTotal"), v.get("MemAvailable", v.get("MemFree"))
    if sistema == "Windows":
        import ctypes

        class MemStatus(ctypes.Structure):
            _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                        ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                        ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                        ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                        ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]
        m = MemStatus()
        m.dwLength = ctypes.sizeof(MemStatus)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)):
            return m.ullTotalPhys, m.ullAvailPhys
    if sistema == "Darwin":
        t = _esegui(["sysctl", "-n", "hw.memsize"]).strip()
        return (int(t) if t.isdigit() else None), None
    return None, None


def _gpu():
    """GPU NVIDIA da nvidia-smi: nome, VRAM totale e libera (byte), uso in %."""
    exe = shutil.which("nvidia-smi")
    if not exe:
        return []
    out = []
    for riga in _esegui([exe, "--query-gpu=name,memory.total,memory.free,utilization.gpu",
                         "--format=csv,noheader,nounits"]).splitlines():
        p = [x.strip() for x in riga.split(",")]
        if len(p) < 4 or not p[0]:
            continue
        num = lambda s: int(float(s)) if re.fullmatch(r"\d+(\.\d+)?", s) else None   # «[N/A]», «[Not Supported]» → None
        tot, lib = num(p[1]), num(p[2])
        out.append({"name": p[0], "vram_total": tot * 1048576 if tot else None,
                    "vram_free": lib * 1048576 if tot and lib is not None else None, "util": num(p[3])})
    return out


def _cartella_ollama():
    """Dove Ollama tiene i modelli: "ollama_models_dir" in worker.json, OLLAMA_MODELS, o le cartelle predefinite."""
    if CFG.get("ollama_models_dir"):
        return CFG["ollama_models_dir"]
    if os.environ.get("OLLAMA_MODELS"):
        return os.environ["OLLAMA_MODELS"]
    cand = ["/usr/share/ollama/.ollama/models", "/var/lib/ollama/models"] if platform.system() == "Linux" else []
    cand.append(os.path.join(os.path.expanduser("~"), ".ollama", "models"))
    return next((c for c in cand if os.path.isdir(c)), None)


def _disco(path):
    """Spazio del disco di una cartella: {path, total, free} in byte, o None (2026-12-30)."""
    if not path:
        return None
    try:
        u = shutil.disk_usage(path)
        return {"path": path, "total": u.total, "free": u.free}
    except OSError:
        return None


def hw_info():
    if _hw["fisso"] is None:
        _hw["fisso"] = {"cpu": _cpu_nome(), "cores": os.cpu_count()}
    if _hw["dati"] is None or time.time() - _hw["t"] >= 15:
        _hw["t"] = time.time()
        try:
            tot, lib = _ram()
        except (OSError, ValueError):
            tot, lib = None, None
        dischi = {}
        if CFG["ollama"]:
            dischi["ollama"] = _disco(_cartella_ollama())
        if CFG["comfyui_dir"]:
            m = os.path.join(CFG["comfyui_dir"], "models")
            dischi["comfyui"] = _disco(m if os.path.isdir(m) else CFG["comfyui_dir"])
        _hw["dati"] = {**_hw["fisso"], "ram_total": tot, "ram_free": lib, "gpus": _gpu(),
                       "disks": {k: v for k, v in dischi.items() if v}}
    return _hw["dati"]


# ── ComfyUI: flussi eseguibili (requisiti: nodi e file dei modelli) ─────────
_comfy = {"t": 0.0, "flows": [], "mancanze": {}, "version": None}


def comfy_get(path, timeout=30):
    with urllib.request.urlopen(CFG["comfyui"] + path, timeout=timeout) as r:
        return r.read()


def comfy_post(path, body, timeout=60):
    req = urllib.request.Request(CFG["comfyui"] + path, data=json.dumps(body).encode("utf-8"), method="POST")
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        t = r.read()
    return json.loads(t.decode("utf-8")) if t.strip() else {}


def comfy_flows():
    """Modelli comfy:<flusso> dei flussi di ReseArch che questo ComfyUI sa eseguire (ogni 5 minuti)."""
    if not CFG["comfyui"]:
        return []
    if time.time() - _comfy["t"] < 300:
        return _comfy["flows"]
    _comfy["t"] = time.time()
    try:
        flows = research("flows", {}) or []
        info = json.loads(comfy_get("/object_info", timeout=60).decode("utf-8"))
        try:
            _comfy["version"] = json.loads(comfy_get("/system_stats", timeout=10).decode("utf-8")).get("system", {}).get("comfyui_version")
        except Exception:  # noqa: BLE001
            pass
        valori = set()      # nomi dei file proposti dai menu dei nodi (checkpoint, LoRA, pesi…)
        for nodo in info.values():
            for gruppo in ((nodo.get("input") or {}).get("required") or {}, (nodo.get("input") or {}).get("optional") or {}):
                for spec in gruppo.values():
                    if not isinstance(spec, list) or not spec:
                        continue
                    if isinstance(spec[0], list):                 # formato classico: [[opzioni], {...}]
                        valori.update(v for v in spec[0] if isinstance(v, str))
                    elif spec[0] == "COMBO" and len(spec) > 1 and isinstance(spec[1], dict):   # nodi V3
                        valori.update(v for v in spec[1].get("options") or [] if isinstance(v, str))
        out, manca = [], {}
        for f in flows:
            req = f.get("requires") or {}
            m = [f"nodo {n}" for n in req.get("nodes", []) if n not in info]
            m += [f"file {x}" for x in req.get("files", []) if x not in valori]
            if m:
                manca[f["name"]] = m
            else:
                out.append({"name": "comfy:" + f["name"], "flow_version": f.get("version")})
        if manca != _comfy["mancanze"]:
            for n, m in manca.items():
                log(f"flusso {n}: non eseguibile qui, manca {', '.join(m[:6])}{'…' if len(m) > 6 else ''}")
        _comfy.update(flows=out, mancanze=manca)
        if out:
            log("flussi ComfyUI eseguibili:", ", ".join(x["name"][6:] for x in out))
    except Exception as e:  # noqa: BLE001
        log("ComfyUI o catalogo dei flussi non raggiungibili:", e)
        _comfy["flows"] = []
    return _comfy["flows"]


# ── Scheda condivisa fra Ollama e ComfyUI ────────────────────────────────────
GPU = threading.Lock()
ULTIMO = {"kind": ""}            # tipo dell'ultimo lavoro (per liberare la memoria al cambio)


def libera_memoria(kind):
    """Prima di un lavoro di tipo diverso dal precedente libera la memoria dell'altro programma."""
    prima = ULTIMO["kind"]
    ULTIMO["kind"] = kind
    if not prima or (prima == "comfy") == (kind == "comfy"):
        return
    try:
        if kind == "comfy" and CFG["ollama"]:
            for m in http_json(CFG["ollama"] + "/api/ps", timeout=5).get("models", []):
                http_json(CFG["ollama"] + "/api/generate", {"model": m.get("name"), "keep_alive": 0}, timeout=60)
            log("memoria: modelli di Ollama scaricati per ComfyUI")
        elif kind != "comfy" and CFG["comfyui"]:
            comfy_post("/free", {"unload_models": True, "free_memory": True})
            log("memoria: ComfyUI ha liberato la scheda per Ollama")
    except Exception as e:  # noqa: BLE001
        log("memoria non liberata:", e)


def multipart(campi, file_campo, file_nome, file_dati):
    b = "----research" + uuid.uuid4().hex
    parti = []
    for k, v in campi.items():
        parti.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode("utf-8"))
    parti.append(f'--{b}\r\nContent-Disposition: form-data; name="{file_campo}"; filename="{file_nome}"\r\n'
                 f'Content-Type: application/octet-stream\r\n\r\n'.encode("utf-8") + file_dati + b"\r\n")
    parti.append(f"--{b}--\r\n".encode("utf-8"))
    return b"".join(parti), "multipart/form-data; boundary=" + b


def run_comfy(job):
    """Esegue un flusso ComfyUI di ReseArch: immagini di ingresso, /prompt, attesa, risultati caricati."""
    jid, p = job["job_id"], job.get("params") or {}
    prompt = p.get("prompt") or {}
    t0 = time.time()
    for im in p.get("images") or []:
        dati = research_bin("input_file", body={"job_id": jid, "file_id": im["file_id"]})
        nome = f"research_{jid}_{im['name']}"
        corpo, ctype = multipart({"overwrite": "true", "type": "input"}, "image", nome, dati)
        req = urllib.request.Request(CFG["comfyui"] + "/upload/image", data=corpo, method="POST")
        req.add_header("Content-Type", ctype)
        with urllib.request.urlopen(req, timeout=120) as r:
            up = json.loads(r.read().decode("utf-8"))
        prompt[im["node"]]["inputs"]["image"] = (up.get("subfolder") + "/" if up.get("subfolder") else "") + up["name"]
    res = comfy_post("/prompt", {"prompt": prompt, "client_id": "research-" + CFG["name"]})
    if res.get("node_errors"):
        raise RuntimeError("ComfyUI: " + json.dumps(res["node_errors"])[:800])
    pid = res["prompt_id"]
    ultimo_hb, storia = 0.0, None
    while True:
        if STOP.is_set():
            comfy_post("/interrupt", {}); comfy_post("/queue", {"delete": [pid]})
            raise Cancelled("worker stopping")
        h = json.loads(comfy_get("/history/" + pid).decode("utf-8")).get(pid)
        if h:
            st = h.get("status") or {}
            if st.get("status_str") == "error":
                m = next((x[1] for x in st.get("messages", []) if x and x[0] == "execution_error"), {})
                raise RuntimeError(f"ComfyUI ({m.get('node_type', '?')}): {m.get('exception_message', 'errore')}"[:900])
            if st.get("completed") or st.get("status_str") == "success":
                storia = h
                break
        if time.time() - ultimo_hb >= CFG["heartbeat_s"]:
            up = research("update", {"job_id": jid, "message": f"ComfyUI: {int(time.time() - t0)} s"})
            if up.get("cancelled"):
                try:
                    comfy_post("/interrupt", {}); comfy_post("/queue", {"delete": [pid]})
                except Exception:  # noqa: BLE001
                    pass
                raise Cancelled("cancelled by user")
            ultimo_hb = time.time()
        time.sleep(1)

    voci = []
    for out in (storia.get("outputs") or {}).values():
        voci.extend(out.get("research") or [])
    risultati = {}
    for o in p.get("outputs") or []:
        e = next((v for v in voci if v.get("key") == o["key"] and v.get("kind") == o["kind"]), None)
        if e is None:
            risultati[o["key"]] = {"kind": o["kind"], "error": "no output"}
        elif o["kind"] in ("text", "number"):
            risultati[o["key"]] = {"kind": o["kind"], "value": e.get("value")}
        else:
            q = urllib.parse.urlencode({"filename": e["filename"], "subfolder": e.get("subfolder", ""), "type": e.get("type", "output")})
            fid = 0
            with urllib.request.urlopen(CFG["comfyui"] + "/view?" + q, timeout=300) as r:
                pezzo = r.read(8 * 1024 * 1024)
                while True:
                    dopo = r.read(8 * 1024 * 1024)
                    query = urllib.parse.urlencode({"job_id": jid, "key": o["key"], "kind": o["kind"], "name": e["filename"],
                                                    "file_id": fid, "final": 0 if dopo else 1})
                    fid = research_bin("output_chunk", "&" + query, data=pezzo)["file_id"]
                    if not dopo:
                        break
                    pezzo = dopo
            extra = {k: e[k] for k in ("format", "width", "height", "units", "source", "valid") if k in e}
            risultati[o["key"]] = {"kind": o["kind"], "file_id": fid, **extra}
    ms = int((time.time() - t0) * 1000)
    return {"outputs": risultati, "stats": {"duration_s": round(ms / 1000, 1)}}, None, None, {"total_ms": ms}


# ── Procedure certificate (§20): programma del catalogo in un processo a parte ─
# Contratto: python <entry> --input <cartella> --output <cartella> --params <file.json> --ollama <url>
#   params.json = {"values": {...}, "files": {key: percorso}, "outputs": [...], "job_id": n}
#   stdout: righe «PROGRESS <0-100> <testo>» per l'avanzamento; il resto è il registro del lavoro;
#   uscita 0 = riuscito; le uscite di tipo file sono in --output con il nome dato da procedure.json
#   ("file"); i valori, se ci sono, in --output/values.json.
PROC_ATTIVE = {"n": 0}                    # procedure in corso: il riavvio le aspetta (possono durare ore)
RE_PROGRESS = re.compile(r"^PROGRESS\s+(\d{1,3})(?:\s+(.*))?$")


def _manifesto(pid):
    try:
        with open(os.path.join(PROC_DIR, pid, "procedure.json"), encoding="utf-8") as f:
            m = json.load(f)
        return m if isinstance(m, dict) else None
    except (OSError, ValueError):
        return None


def procedure_eseguibili(tags, ollama_ok=False):
    """Modelli proc:<id> delle procedure installate che questa macchina può eseguire (requisiti presenti)."""
    if not CFG.get("procedures", True):
        return []
    out = []
    for pid, ver in _versioni_procedure().items():
        m = _manifesto(pid)
        if not m or not m.get("entry"):
            continue
        if m.get("engine") == "ollama":
            mancano = [x for x in m.get("models") or [] if x not in tags and x + ":latest" not in tags]
            if not ollama_ok or mancano:
                continue
        elif m.get("engine") == "comfyui" and not CFG["comfyui"]:
            continue
        # moduli Python richiesti (2026-12-31, es. pymupdf per il Lettore): senza, la procedura non si dichiara
        mancano_py = [x for x in m.get("python") or [] if isinstance(x, str) and importlib.util.find_spec(x) is None]
        if mancano_py:
            if _avvisi_py.get(pid) != mancano_py:
                _avvisi_py[pid] = mancano_py
                log(f"procedura {pid}: mancano i moduli Python {', '.join(mancano_py)} "
                    f"(installarli: {sys.executable} -m pip install {' '.join(mancano_py)})")
            continue
        out.append({"name": "proc:" + pid, "version": ver})
    return out


_avvisi_py = {}
RIPRESA_GIORNI = 30           # cartelle dei lavori interrotti (ripresa e interrotti): poi si cancellano
PROC_RETE_MAX = 1800          # secondi senza risposta della piattaforma prima di arrendersi (procedure)


def pulisci_ripresa():
    limite = time.time() - RIPRESA_GIORNI * 86400
    for sotto in ("ripresa", "interrotti"):
        base = os.path.join(BASE, "lavori", sotto)
        if not os.path.isdir(base):
            continue
        for n in os.listdir(base):
            c = os.path.join(base, n)
            try:
                if os.path.isdir(c) and os.path.getmtime(c) < limite:
                    shutil.rmtree(c, ignore_errors=True)
                    log(f"cartella {sotto}/{n} cancellata (più vecchia di {RIPRESA_GIORNI} giorni)")
            except OSError:
                pass


def scarica_modello_piattaforma(jid, mm, dest):
    """File di un modello della piattaforma dato alla procedura (action input_model), a pezzi da 8 MB."""
    offset, totale = 0, None
    with open(dest + ".part", "wb") as fh:
        while totale is None or offset < totale:
            url = f"{CFG['research_url']}/api/ai_jobs.php?action=input_model"
            req = urllib.request.Request(url, data=json.dumps({"job_id": jid, "key": mm["key"], "offset": offset,
                                                               "length": 8 * 1024 * 1024}).encode("utf-8"), method="POST")
            req.add_header("Content-Type", "application/json")
            req.add_header("User-Agent", f"ReseArch-ai-worker/{VERSION}")
            req.add_header("X-AI-Worker", CFG["name"])
            req.add_header("Authorization", "Bearer " + CFG["token"])
            try:
                with urllib.request.urlopen(req, timeout=300) as r:
                    totale = int(float(r.headers.get("X-File-Size") or 0))
                    dati = r.read()
            except urllib.error.HTTPError as e:
                raise RuntimeError(f"ReseArch input_model {mm.get('key')}: HTTP {e.code}") from None
            if not dati:
                break
            fh.write(dati)
            offset += len(dati)
    if totale is not None and offset != totale:
        raise RuntimeError(f"{mm.get('name')}: scaricati {offset} byte su {totale}")
    os.replace(dest + ".part", dest)
    return dest


def run_proc(job):
    jid, p = job["job_id"], job.get("params") or {}
    pid = p.get("procedure", "")
    if not RE_PID.match(pid):
        raise RuntimeError(f"procedura non valida: {pid}")
    cart = os.path.join(PROC_DIR, pid)
    inst = _versioni_procedure().get(pid)
    if not inst:
        raise RuntimeError(f"procedura {pid} non installata su questa macchina")
    if p.get("version") and inst != p["version"]:
        raise RuntimeError(f"procedura {pid}: installata {inst}, richiesta {p['version']} (aggiornarla da AI tools)")
    m = _manifesto(pid) or {}
    entry = os.path.realpath(os.path.join(cart, m.get("entry", "")))
    if not entry.startswith(os.path.realpath(cart) + os.sep) or not os.path.isfile(entry):
        raise RuntimeError(f"procedura {pid}: programma {m.get('entry')} non trovato")
    valori = p.get("values") or {}
    if m.get("engine") == "ollama":
        for inp in m.get("inputs") or []:
            v = valori.get(inp.get("key"))
            if inp.get("kind") == "ollama_model" and v:
                nomi = {x.get("name") for x in http_json(CFG["ollama"] + "/api/tags", timeout=10).get("models", [])}
                if v not in nomi and v + ":latest" not in nomi:
                    raise RuntimeError(f"modello {v} non presente su questa macchina")

    # ripresa (2026-12-31): con "resume" la cartella ha il nome della chiave del lavoro e resta se il lavoro non
    # finisce (errore, annullato, macchina spenta): rilanciando la stessa fonte il programma riprende da lì
    rk = str(p.get("resume_key") or "")
    ripresa = bool(m.get("resume")) and re.fullmatch(r"[A-Za-z0-9_-]{1,120}", rk) is not None
    pulisci_ripresa()
    if ripresa:
        lavoro = os.path.join(BASE, "lavori", "ripresa", rk)
    else:
        lavoro = os.path.join(BASE, "lavori", f"proc_{jid}")
        shutil.rmtree(lavoro, ignore_errors=True)
    d_in, d_out = os.path.join(lavoro, "in"), os.path.join(lavoro, "out")
    shutil.rmtree(d_in, ignore_errors=True)
    shutil.rmtree(d_out, ignore_errors=True)
    os.makedirs(d_in)
    os.makedirs(d_out)
    riuscito = False
    t0 = time.time()
    try:
        files = {}
        for f in p.get("files") or []:
            dati = research_bin("input_file", body={"job_id": jid, "file_id": f["file_id"]})
            ext = os.path.splitext(f.get("name") or "")[1].lower()
            if not re.fullmatch(r"\.[a-z0-9]{1,10}", ext or ".x"):
                ext = ""
            percorso = os.path.join(d_in, re.sub(r"[^A-Za-z0-9_]", "_", f["key"]) + ext)
            with open(percorso, "wb") as fh:
                fh.write(dati)
            files[f["key"]] = percorso
        for mm in p.get("models") or []:     # modelli della piattaforma (es. il PDF della fonte), 2026-12-31
            k = str(mm.get("key") or "")
            if not re.fullmatch(r"[A-Za-z0-9_]{1,40}", k):
                continue
            ext = os.path.splitext(str(mm.get("name") or ""))[1].lower()
            if not re.fullmatch(r"\.[a-z0-9]{1,10}", ext or ".x"):
                ext = ""
            stato_msg = f"scarico {mm.get('name')} ({(mm.get('size') or 0) / 1048576:.0f} MB)"
            research("update", {"job_id": jid, "progress": 0, "message": stato_msg})
            files[k] = scarica_modello_piattaforma(jid, mm, os.path.join(d_in, k + ext))
        f_par = os.path.join(lavoro, "params.json")
        with open(f_par, "w", encoding="utf-8") as fh:
            json.dump({"values": valori, "files": files, "outputs": p.get("outputs") or [], "job_id": jid},
                      fh, ensure_ascii=False)

        cmd = [sys.executable, entry, "--input", d_in, "--output", d_out, "--params", f_par,
               "--ollama", CFG["ollama"] or ""]
        env = {**os.environ, "PYTHONUNBUFFERED": "1", "PYTHONUTF8": "1"}
        for k in ("AI_WORKER_TOKEN", "AI_WORKER_CMDFILE", "AI_WORKER_ESITO", "AI_WORKER_STOPFILE"):
            env.pop(k, None)                  # il programma non riceve il token né i canali del gestore
        proc = subprocess.Popen(cmd, cwd=lavoro, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace", bufsize=1,
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        righe = collections.deque(maxlen=300)
        stato = {"progress": 0, "msg": ""}

        def leggi():
            for riga in proc.stdout:
                riga = riga.rstrip("\r\n")
                mm = RE_PROGRESS.match(riga)
                if mm:
                    stato["progress"] = max(0, min(100, int(mm.group(1))))
                    stato["msg"] = (mm.group(2) or "")[:300]
                else:
                    righe.append(riga[:2000])
        lettore = threading.Thread(target=leggi, daemon=True)
        lettore.start()

        def ferma(motivo):
            proc.terminate()
            try:
                proc.wait(timeout=15)
            except subprocess.TimeoutExpired:
                proc.kill()
            raise Cancelled(motivo)

        limite = t0 + float(p.get("max_hours") or 48) * 3600
        with _att_lock:
            PROC_ATTIVE["n"] += 1
        ultimo_ok = time.time()
        try:
            while proc.poll() is None:
                if STOP.is_set():
                    ferma("worker stopping")
                if time.time() > limite:
                    raise RuntimeError(f"procedura oltre il tempo massimo ({p.get('max_hours') or 48} ore)")
                # al più le ultime 100 righe (60 000 caratteri) a ogni battito
                # (2026-12-31d) un errore di rete non ferma il lavoro: il programma continua, si ritenta al battito
                # dopo; ci si arrende solo dopo PROC_RETE_MAX secondi senza risposta (la piattaforma aspetta le
                # procedure per proc_stale_s, cfg_ai_workers.php)
                try:
                    up = research("update", {"job_id": jid, "progress": stato["progress"],
                                             "message": stato["msg"] or f"{pid}: {int(time.time() - t0)} s",
                                             "partial": "\n".join(list(righe)[-100:])[-60000:]})
                    ultimo_ok = time.time()
                except Exception as e:  # noqa: BLE001
                    if time.time() - ultimo_ok > PROC_RETE_MAX:
                        raise RuntimeError(f"piattaforma irraggiungibile da {int(time.time() - ultimo_ok)} s: {e}") from None
                    log(f"lavoro {jid}: avanzamento non inviato ({e}), ritento")
                    up = {}
                if up.get("cancelled"):
                    ferma("cancelled by user")
                try:
                    proc.wait(timeout=CFG["heartbeat_s"])
                except subprocess.TimeoutExpired:
                    pass
        finally:
            if proc.poll() is None:           # errore della piattaforma o tempo scaduto: niente processi orfani
                proc.kill()
            with _att_lock:
                PROC_ATTIVE["n"] -= 1
        lettore.join(timeout=5)
        registro = "\n".join(righe)[-200000:]
        if proc.returncode != 0:
            coda = " | ".join(list(righe)[-5:])
            raise RuntimeError(f"procedura {pid} uscita con codice {proc.returncode}: {coda}"[:900])

        risultati = {}
        for o in p.get("outputs") or []:
            k = o.get("key")
            if o.get("kind") != "file":
                continue
            nome = os.path.basename(o.get("file") or "")
            percorso = os.path.join(d_out, nome) if nome else ""
            if not nome or not os.path.isfile(percorso):
                risultati[k] = {"kind": "file", "error": "no output"}
                continue
            fid = 0
            with open(percorso, "rb") as fh:
                pezzo = fh.read(8 * 1024 * 1024)
                while True:
                    dopo = fh.read(8 * 1024 * 1024)
                    q = urllib.parse.urlencode({"job_id": jid, "key": k, "kind": "file", "name": nome,
                                                "file_id": fid, "final": 0 if dopo else 1})
                    fid = research_bin("output_chunk", "&" + q, data=pezzo)["file_id"]
                    if not dopo:
                        break
                    pezzo = dopo
            risultati[k] = {"kind": "file", "file_id": fid, "size": os.path.getsize(percorso)}
        try:
            with open(os.path.join(d_out, "values.json"), encoding="utf-8") as fh:
                for k, v in (json.load(fh) or {}).items():
                    risultati.setdefault(str(k)[:80], {"kind": "value", "value": v})
        except (OSError, ValueError, AttributeError):
            pass
        ms = int((time.time() - t0) * 1000)
        riuscito = True
        return ({"outputs": risultati, "stats": {"duration_s": round(ms / 1000, 1)}}, registro, None, {"total_ms": ms})
    finally:
        if riuscito:
            shutil.rmtree(lavoro, ignore_errors=True)
        elif not ripresa:
            # (2026-12-31d) lavoro non finito: la cartella (con le uscite parziali, es. il CSV già scritto) resta
            # in lavori/interrotti/ per 30 giorni, per recuperare il lavoro fatto
            dest = os.path.join(BASE, "lavori", "interrotti", f"proc_{jid}")
            try:
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                shutil.rmtree(dest, ignore_errors=True)
                os.replace(lavoro, dest)
                log(f"lavoro {jid} non finito: cartella tenuta in {dest}")
            except OSError as e:
                log(f"lavoro {jid}: cartella non spostata ({e})")


# ── Esecuzione di un lavoro ──────────────────────────────────────────────────
class Cancelled(Exception):
    pass


def ns_ms(v):
    return int(v / 1e6) if isinstance(v, (int, float)) else None


def metrics_from(final, t_start):
    return {
        "prompt_tokens": final.get("prompt_eval_count"),
        "output_tokens": final.get("eval_count"),
        "load_ms": ns_ms(final.get("load_duration")),
        "prompt_ms": ns_ms(final.get("prompt_eval_duration")),
        "gen_ms": ns_ms(final.get("eval_duration")),
        "total_ms": int((time.time() - t_start) * 1000),
        "ollama_total_ms": ns_ms(final.get("total_duration")),
        "done_reason": final.get("done_reason"),
    }


def stats_from(m):
    """Statistiche per il client (stesse del nodo Ollama Chat in modalità direct)."""
    tok, gen = m.get("output_tokens") or 0, m.get("gen_ms") or 0
    return {"duration_s": round((m.get("ollama_total_ms") or m.get("total_ms") or 0) / 1000, 1),
            "tokens": tok, "tokens_per_s": round(tok / (gen / 1000), 1) if gen > 0 else None,
            "done_reason": m.get("done_reason") or ""}


def ollama_error(e):
    """Motivo scritto da Ollama nel corpo di un errore HTTP (altrimenti resta solo "HTTP Error 400")."""
    try:
        testo = e.read().decode("utf-8", "replace").strip()
    except Exception:  # noqa: BLE001
        testo = ""
    try:
        j = json.loads(testo)
        testo = j.get("error") or testo if isinstance(j, dict) else testo
    except ValueError:
        pass
    return RuntimeError(f"Ollama {e.code}: {str(testo)[:600] or e.reason}")


def run_stream(job, path, body, pick):
    """Chiamata in streaming a Ollama; pick(chunk) → (testo, ragionamento) del pezzo."""
    jid = job["job_id"]
    t_start = time.time()
    text, think = [], []
    sent = ("", "")
    last_up = last_hb = time.time()
    final = {}
    req = urllib.request.Request(CFG["ollama"] + path, data=json.dumps(body).encode("utf-8"), method="POST")
    req.add_header("Content-Type", "application/json")
    try:
        risposta = urllib.request.urlopen(req, timeout=600)
    except urllib.error.HTTPError as e:
        raise ollama_error(e) from None
    with risposta as r:
        for line in r:
            if STOP.is_set():
                raise Cancelled("worker stopping")
            line = line.strip()
            if not line:
                continue
            chunk = json.loads(line)
            if chunk.get("error"):
                raise RuntimeError(chunk["error"])
            t, th = pick(chunk)
            if t:
                text.append(t)
            if th:
                think.append(th)
            if chunk.get("done"):
                final = chunk
                break
            now = time.time()
            cur = ("".join(text), "".join(think))
            if (cur != sent and now - last_up >= CFG["update_interval_s"]) or now - last_hb >= CFG["heartbeat_s"]:
                up = research("update", {"job_id": jid, "partial": cur[0], "partial_think": cur[1]})
                if up.get("cancelled"):
                    raise Cancelled("cancelled by user")
                sent, last_up, last_hb = cur, now, now
    return "".join(text), "".join(think), final, t_start


def handle(job):
    kind, model, p = job["kind"], job["model"], job.get("params") or {}
    if kind == "comfy":
        return run_comfy(job)
    if kind == "proc":
        return run_proc(job)
    if not model:
        raise ValueError("model required")
    common = {k: p[k] for k in ("options", "think", "format", "keep_alive", "tools") if k in p}

    if kind == "chat":
        if not isinstance(p.get("messages"), list):
            raise ValueError("messages required")
        body = {"model": model, "messages": p["messages"], "stream": True, **common}
        text, think, final, t0 = run_stream(job, "/api/chat", body,
                                            lambda c: ((c.get("message") or {}).get("content", ""),
                                                       (c.get("message") or {}).get("thinking", "")))
        msg = {"role": "assistant", "content": text}
        if think:
            msg["thinking"] = think
        if (final.get("message") or {}).get("tool_calls"):
            msg["tool_calls"] = final["message"]["tool_calls"]
        met = metrics_from(final, t0)
        return {"message": msg, "stats": stats_from(met)}, text, think, met

    if kind == "generate":
        body = {"model": model, "prompt": str(p.get("prompt", "")), "stream": True, **common}
        for k in ("system", "images"):
            if k in p:
                body[k] = p[k]
        text, think, final, t0 = run_stream(job, "/api/generate", body,
                                            lambda c: (c.get("response", ""), c.get("thinking", "")))
        met = metrics_from(final, t0)
        return {"response": text, "thinking": think or None, "stats": stats_from(met)}, text, think, met

    if kind == "embed":
        t0 = time.time()
        res = http_json(CFG["ollama"] + "/api/embed", {"model": model, "input": p.get("input", "")}, timeout=300)
        m = {"prompt_tokens": res.get("prompt_eval_count"), "load_ms": ns_ms(res.get("load_duration")),
             "total_ms": int((time.time() - t0) * 1000)}
        return {"embeddings": res.get("embeddings", [])}, None, None, m

    raise ValueError(f"unknown kind {kind}")


def run_job(job):
    with _att_lock:
        ATTIVI["n"] += 1
    try:
        _run_job(job)
    finally:
        with _att_lock:
            ATTIVI["n"] -= 1


def _run_job(job):
    jid = job["job_id"]
    log(f"lavoro {jid}: {job['kind']} {job['model']} (utente {job['user_id']}, tentativo {job.get('attempts')})")
    t0 = time.time()
    # una procedura (ore) non tiene la scheda: le sue chiamate a Ollama passano dalla coda di Ollama
    esclusiva = CFG["gpu_exclusive"] and CFG["comfyui"] and CFG["ollama"] and job["kind"] != "proc"
    try:
        if esclusiva:
            # un lavoro alla volta sulla scheda: chi aspetta tiene vivo il lavoro preso
            while not GPU.acquire(timeout=CFG["heartbeat_s"]):
                if research("update", {"job_id": jid, "message": "waiting for the GPU"}).get("cancelled"):
                    raise Cancelled("cancelled by user")
        try:
            if esclusiva:
                libera_memoria(job["kind"])
            else:
                ULTIMO["kind"] = job["kind"]
            result, text, think, metrics = handle(job)
        finally:
            if esclusiva:
                GPU.release()
        body = {"job_id": jid, "result": result, "metrics": metrics}
        if text is not None:
            body["partial"] = text
        if think is not None:
            body["partial_think"] = think
        research("complete", body)
        log(f"lavoro {jid}: fatto in {time.time() - t0:.1f} s, {metrics.get('output_tokens')} token")
    except Cancelled as e:
        log(f"lavoro {jid}: annullato ({e})")
        try:
            research("fail", {"job_id": jid, "message": str(e), "metrics": {"total_ms": int((time.time() - t0) * 1000)}})
        except Exception:  # noqa: BLE001
            pass
    except Exception as e:  # noqa: BLE001
        log(f"lavoro {jid}: errore: {e}")
        try:
            research("fail", {"job_id": jid, "message": str(e)[:900],
                              "metrics": {"total_ms": int((time.time() - t0) * 1000)}})
        except Exception as e2:  # noqa: BLE001
            log(f"lavoro {jid}: impossibile segnalare l'errore: {e2}")


# ── Comandi da remoto (api/ai_machines.php) ──────────────────────────────────
ATTIVI = {"n": 0}                 # lavori in corso (per riavviare solo a lavori finiti)
_att_lock = threading.Lock()
SVUOTA = threading.Event()        # riavvio in arrivo: gli slot non prendono lavori nuovi
F_VERSIONI = os.path.join(BASE, "pacchetti_versioni.json")
# procedure certificate del catalogo (§20): procedure/<id>/ accanto al worker, versione in .research_version.
# Gli aggiornamenti del worker (anche dal gestore) estraggono sopra senza cancellare: la cartella resta.
PROC_DIR = os.path.join(BASE, "procedure")
RE_PID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def modo_avvio():
    """Chi riavvia il worker: il gestore ReseArch Tools (Windows), systemd (Linux) o nessuno."""
    if os.environ.get("AI_WORKER_CMDFILE"):
        return "gestore"
    if os.environ.get("INVOCATION_ID"):      # impostata da systemd per i suoi servizi
        return "systemd"
    return "manuale"


def remote_caps():
    """Che cosa accetta la macchina: la piattaforma manda solo questi comandi."""
    if not CFG["remote"]:
        return {"enabled": False}
    modo = modo_avvio()
    cmds = ["log", "update", "uninstall"]      # procedure: le installa il worker stesso, senza riavvio
    if CFG["ollama"]:
        cmds += ["ollama_pull", "ollama_rm"]
    targets = ["procedure"]
    if modo != "manuale":
        cmds += ["restart"]
        targets += ["worker"] + (["comfyui"] if modo == "gestore" or CFG["comfyui_dir"] else [])
    # aggiornare Ollama e riavviare ComfyUI (§19.12): su Linux solo se il proprietario ha installato
    # research-admin (installa-admin.sh); su Windows lo fa il gestore, se la sua spunta lo permette;
    # il gestore si aggiorna anche da sé (destinazione «tools»)
    admin = admin_ok()
    if CFG["ollama"] and (admin or (modo == "gestore" and os.environ.get("AI_WORKER_OLLAMA_UPD") == "1")):
        cmds += ["ollama_update"]
    if CFG["comfyui"] and admin:
        cmds += ["comfyui_restart"]
    if CFG["comfyui"] and CFG["comfyui_dir"]:
        cmds += ["comfy_model"]                # modelli dei flussi scaricati in ComfyUI/models (2026-12-31)
    if CFG["comfyui"]:
        cmds += ["comfy_env"]                  # requisiti di un flusso ricavati da questo ComfyUI (2026-12-31)
    if modo == "gestore":
        targets += ["tools"]
    return {"enabled": True, "cmds": cmds, "mode": modo, "update_targets": targets,
            "admin": admin if platform.system() == "Linux" else None}


# ── research-admin (Linux, facoltativo): i soli comandi da root permessi al worker ──
ADMIN = "/usr/local/lib/research/research-admin"
_admin = {"t": 0.0, "ok": False}


def admin_ok():
    """La regola sudoers di installa-admin.sh c'è? (sudo -n: mai una richiesta di password; al più ogni 5 minuti)"""
    if platform.system() != "Linux" or not os.path.exists(ADMIN):
        return False
    if time.time() - _admin["t"] > 300:
        _admin["t"] = time.time()
        r = _esegui(["sudo", "-n", ADMIN, "check"], timeout=10)
        _admin["ok"] = r.strip() == "ok"
    return _admin["ok"]


def esegui_admin(cid, args, timeout):
    """research-admin con sudo -n: l'uscita va nel comando (avanzamento ogni 3 s); errore se il codice non è 0."""
    proc = subprocess.Popen(["sudo", "-n", ADMIN] + args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            stdin=subprocess.DEVNULL, text=True, encoding="utf-8", errors="replace")
    righe, ultimo, fine = collections.deque(maxlen=200), 0.0, time.time() + timeout
    for riga in proc.stdout:
        riga = riga.rstrip()
        if riga:
            righe.append(riga[:500])
        if time.time() - ultimo > 3:
            comando_avanza(cid, None, riga[:300])
            ultimo = time.time()
        if time.time() > fine:
            proc.kill()
            raise RuntimeError(f"research-admin {args[0]}: oltre {timeout} s")
    proc.wait()
    if proc.returncode != 0:
        raise RuntimeError(f"research-admin {args[0]}: codice {proc.returncode}: " + " | ".join(list(righe)[-4:]))
    return list(righe)


def _versioni_procedure():
    v = {}
    try:
        for d in os.listdir(PROC_DIR):
            fv = os.path.join(PROC_DIR, d, ".research_version")
            if RE_PID.match(d) and os.path.isfile(fv):
                with open(fv, encoding="utf-8") as f:
                    v[d] = f.read().strip()
    except OSError:
        pass
    return v


def versioni_pacchetti():
    """Versioni (del catalogo) dei pacchetti installati: dal gestore, o scritte dagli aggiornamenti."""
    # la versione del worker è sempre la sua (un file rimasto da un aggiornamento precedente può essere vecchio)
    if os.environ.get("AI_WORKER_PACKAGES"):
        try:
            return {**json.loads(os.environ["AI_WORKER_PACKAGES"]), **_versioni_procedure(), "worker": VERSION}
        except ValueError:
            pass
    v = {}
    try:
        with open(F_VERSIONI, encoding="utf-8") as f:
            v = json.load(f)
    except (OSError, ValueError):
        pass
    v.update(_versioni_procedure())
    v["worker"] = VERSION
    if CFG["comfyui_dir"]:
        cn = os.path.join(CFG["comfyui_dir"], "custom_nodes")
        try:
            for d in os.listdir(cn):
                fv = os.path.join(cn, d, ".research_version")
                if os.path.isfile(fv):
                    with open(fv, encoding="utf-8") as f:
                        v[d] = f.read().strip()
        except OSError:
            pass
    return v


def comando_fine(cid, ok, msg, result=None):
    body = {"cmd_id": cid, "ok": ok, "message": str(msg)[:900]}
    if result is not None:
        body["result"] = result
    research("cmd_done", body, api="ai_machines.php")


def comando_avanza(cid, progress=None, msg=None):
    body = {"cmd_id": cid}
    if progress is not None:
        body["progress"] = progress
    if msg is not None:
        body["message"] = str(msg)[:900]
    try:
        research("cmd_update", body, api="ai_machines.php")
    except Exception as e:  # noqa: BLE001
        log(f"comando {cid}: avanzamento non inviato: {e}")


def ollama_pull(cid, model):
    req = urllib.request.Request(CFG["ollama"] + "/api/pull", method="POST",
                                 data=json.dumps({"model": model, "stream": True}).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    stato, ultimo = "", 0.0
    with urllib.request.urlopen(req, timeout=900) as r:
        for riga in r:
            if not riga.strip():
                continue
            j = json.loads(riga.decode("utf-8"))
            if j.get("error"):
                raise RuntimeError(j["error"])
            stato = j.get("status", stato)
            tot, fatto = j.get("total"), j.get("completed")
            if time.time() - ultimo > 3:
                comando_avanza(cid, int(fatto * 100 / tot) if tot and fatto else None, stato)
                ultimo = time.time()
    if stato != "success":
        raise RuntimeError(stato or "scaricamento non concluso")
    _models["t"] = 0.0                 # il prossimo claim manda l'elenco nuovo


def ollama_rm(model):
    req = urllib.request.Request(CFG["ollama"] + "/api/delete", method="DELETE",
                                 data=json.dumps({"model": model}).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120):
        pass
    _models["t"] = 0.0


def riavvia():
    """Il gestore riavvia il worker su richiesta; con systemd basta uscire, a lavori finiti (max 10 min)."""
    if modo_avvio() == "gestore":
        with open(os.environ["AI_WORKER_CMDFILE"], "w", encoding="utf-8") as f:
            json.dump({"cmd": "restart"}, f)
        return
    SVUOTA.set()
    fine = time.time() + 600
    # i lavori brevi al più 10 minuti; le procedure (anche ore) si aspettano fino alla fine
    while ATTIVI["n"] > 0 and (time.time() < fine or PROC_ATTIVE["n"] > 0):
        time.sleep(2)
    log("riavvio richiesto da remoto")
    STOP.set()


def aggiorna(cid, a):
    pid, ver, sha_att = a.get("package", ""), a.get("version", ""), a.get("sha256", "")
    if a.get("target") == "procedure":
        return installa_procedura(cid, pid, ver, sha_att)
    if modo_avvio() == "gestore":
        # su Windows installa il gestore (impronta del suo catalogo, riavvio del worker): l'esito torna
        # in un file che il worker legge (anche dopo il riavvio) e manda alla piattaforma
        with open(os.environ["AI_WORKER_CMDFILE"], "w", encoding="utf-8") as f:
            json.dump({"cmd": "update", "package": pid, "cmd_id": cid}, f)
        comando_avanza(cid, None, "affidato a ReseArch Tools")
        return None
    comando_avanza(cid, None, f"scarico {pid} {ver}")
    dati = research_bin("package", body={"id": pid}, api="ai_machines.php")
    if not isinstance(dati, (bytes, bytearray)) or hashlib.sha256(dati).hexdigest() != sha_att:
        raise RuntimeError(f"impronta SHA-256 diversa da quella del catalogo: pacchetto {pid} scartato")
    comfy = a.get("target") == "comfyui"
    if comfy and not CFG["comfyui_dir"]:
        raise RuntimeError("cartella di ComfyUI non indicata (comfyui_dir in worker.json)")
    if comfy:
        dest = os.path.realpath(os.path.join(CFG["comfyui_dir"], "custom_nodes"))
    else:
        dest = os.path.realpath(os.path.dirname(BASE))      # lo zip contiene la cartella worker/
    with zipfile.ZipFile(io.BytesIO(dati)) as z:
        nomi = [n for n in z.namelist() if not n.endswith("/")]
        for n in nomi:
            if not n.startswith(pid + "/") or ".." in n:
                raise RuntimeError(f"percorso non valido nello zip: {n}")
        for n in nomi:
            rel = n[len(pid) + 1:]
            if not comfy and rel == "worker.json":
                continue                       # la configurazione della macchina resta
            out = os.path.join(BASE if not comfy else os.path.join(dest, pid), rel)
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with z.open(n) as src, open(out + ".nuovo", "wb") as dst:
                dst.write(src.read())
            os.replace(out + ".nuovo", out)
    if comfy:
        with open(os.path.join(dest, pid, ".research_version"), "w", encoding="utf-8") as f:
            f.write(ver)
        extra = " — c'è un requirements.txt: installare i moduli nel Python di ComfyUI" \
            if os.path.exists(os.path.join(dest, pid, "requirements.txt")) else ""
        return f"installato {pid} {ver}: riavviare ComfyUI per caricarlo{extra}"
    v = {}
    try:
        with open(F_VERSIONI, encoding="utf-8") as f:
            v = json.load(f)
    except (OSError, ValueError):
        pass
    v[pid] = ver
    with open(F_VERSIONI, "w", encoding="utf-8") as f:
        json.dump(v, f)
    return "riavvio"


def installa_procedura(cid, pid, ver, sha_att):
    """Procedura del catalogo in procedure/<id>/: cartella nuova al posto della vecchia (niente file rimasti)."""
    if not RE_PID.match(pid):
        raise RuntimeError(f"nome di procedura non valido: {pid}")
    comando_avanza(cid, None, f"scarico {pid} {ver}")
    dati = research_bin("package", body={"id": pid}, api="ai_machines.php")
    if not isinstance(dati, (bytes, bytearray)) or hashlib.sha256(dati).hexdigest() != sha_att:
        raise RuntimeError(f"impronta SHA-256 diversa da quella del catalogo: procedura {pid} scartata")
    os.makedirs(PROC_DIR, exist_ok=True)
    nuova, dest = os.path.join(PROC_DIR, pid + ".nuova"), os.path.join(PROC_DIR, pid)
    shutil.rmtree(nuova, ignore_errors=True)
    with zipfile.ZipFile(io.BytesIO(dati)) as z:
        for n in z.namelist():
            if n.endswith("/"):
                continue
            if not n.startswith(pid + "/") or ".." in n or "\\" in n:
                raise RuntimeError(f"percorso non valido nello zip: {n}")
            out = os.path.join(nuova, n[len(pid) + 1:])
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with z.open(n) as src, open(out, "wb") as dst:
                shutil.copyfileobj(src, dst)
    with open(os.path.join(nuova, ".research_version"), "w", encoding="utf-8") as f:
        f.write(ver)
    shutil.rmtree(dest, ignore_errors=True)
    os.replace(nuova, dest)
    _models["t"] = 0.0                 # il prossimo claim dichiara le procedure eseguibili
    return f"procedura {pid} {ver} installata"


# ── modelli dei flussi ComfyUI scaricati da remoto (2026-12-31, _doc/arch-server-ai-spark.md §19.18) ─────
# URL dai requisiti del flusso (salvati dall'amministratore, solo https da siti ammessi: lo controlla la
# piattaforma), cartella e dimensione da ReseArch Publish. Un file alla volta; .part rinominato solo se la
# dimensione torna; spazio controllato prima di cominciare.
DL_LOCK = threading.Lock()
RE_FILE = re.compile(r"^[A-Za-z0-9 ._()+,\-]+(/[A-Za-z0-9 ._()+,\-]+)*$")
HF_HOSTS = ("huggingface.co", "hf.co")


def scarica_modello(cid, a):
    # nomi pubblicati da Windows possono usare «\\» fra le sottocartelle
    fn, folder, url, size = str(a.get("file") or "").replace("\\", "/"), str(a.get("folder") or ""), str(a.get("url") or ""), a.get("size")
    size = int(size) if isinstance(size, (int, float)) and size > 0 else None
    if not CFG["comfyui_dir"]:
        raise RuntimeError("cartella di ComfyUI non indicata (comfyui_dir)")
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", folder) or not RE_FILE.match(fn) or ".." in fn.split("/"):
        raise RuntimeError(f"nome di file o cartella non valido: {folder}/{fn}")
    if not url.startswith("https://"):
        raise RuntimeError("indirizzo non https")
    base = os.path.realpath(os.path.join(CFG["comfyui_dir"], "models"))
    dest = os.path.realpath(os.path.join(base, folder, *fn.split("/")))
    if not dest.startswith(base + os.sep):
        raise RuntimeError(f"percorso fuori da ComfyUI/models: {fn}")
    if os.path.isfile(dest) and (not size or os.path.getsize(dest) == size):
        _comfy["t"] = 0.0
        comando_fine(cid, True, f"{fn} c'è già in models/{folder}")
        return
    if not DL_LOCK.acquire(blocking=False):
        comando_avanza(cid, 0, "in fila: un altro modello si sta scaricando")
        DL_LOCK.acquire()
    try:
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        libero = shutil.disk_usage(os.path.dirname(dest)).free
        if size and libero < size + 2 * 1073741824:
            raise RuntimeError(f"spazio insufficiente: servono {size / 1073741824:.1f} GB più 2 di margine, liberi {libero / 1073741824:.1f} GB")
        h = {"User-Agent": f"ReseArch-ai-worker/{VERSION}"}
        host = urllib.parse.urlparse(url).hostname or ""
        if CFG.get("hf_token") and any(host == x or host.endswith("." + x) for x in HF_HOSTS):
            h["Authorization"] = "Bearer " + CFG["hf_token"]
        part, fatto, ultimo = dest + ".part", 0, 0.0
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=120) as r:
                if not r.geturl().startswith("https://"):
                    raise RuntimeError("il download è stato rediretto fuori da https")
                totale = int(r.headers.get("Content-Length") or 0) or size or 0
                with open(part, "wb") as out:
                    while True:
                        pezzo = r.read(8 * 1024 * 1024)
                        if not pezzo:
                            break
                        out.write(pezzo)
                        fatto += len(pezzo)
                        if STOP.is_set():
                            raise RuntimeError("worker in arresto: download interrotto")
                        if time.time() - ultimo > 3:
                            pct = int(fatto * 100 / totale) if totale else None
                            comando_avanza(cid, pct, f"{fn}: {fatto / 1073741824:.1f}"
                                                     + (f"/{totale / 1073741824:.1f}" if totale else "") + " GB")
                            ultimo = time.time()
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                raise RuntimeError(f"{fn}: accesso negato ({e.code}) — modello riservato: accettare la licenza su Hugging Face "
                                   "e mettere \"hf_token\" in worker.json") from None
            raise RuntimeError(f"{fn}: HTTP {e.code}") from None
        except BaseException:
            try:
                os.remove(part)
            except OSError:
                pass
            raise
        if size and fatto != size:
            os.remove(part)
            raise RuntimeError(f"{fn}: dimensione {fatto} byte, attesa {size}: file scartato")
        os.replace(part, dest)
    finally:
        DL_LOCK.release()
    _comfy["t"] = 0.0                  # il prossimo controllo dei flussi vede il file nuovo
    log(f"modello {folder}/{fn} scaricato ({fatto / 1073741824:.2f} GB)")
    comando_fine(cid, True, f"{fn} scaricato in models/{folder} ({fatto / 1073741824:.1f} GB)")


def requisiti_flusso(cid, a):
    """Requisiti di un flusso pronto qui, come li scrive ReseArch Publish (§19.19): versione di ComfyUI, nodi del
    nucleo, pacchetti di custom_nodes con le classi usate e l'URL git, cartella e dimensione di ogni modello."""
    nome = str(a.get("flow") or "")
    f = next((x for x in (research("flows", {}) or []) if x.get("name") == nome), None)
    if not f:
        raise RuntimeError(f"flusso {nome} non nel catalogo")
    req = f.get("requires") or {}
    info = json.loads(comfy_get("/object_info", timeout=60).decode("utf-8"))
    try:
        ver = json.loads(comfy_get("/system_stats", timeout=10).decode("utf-8")).get("system", {}).get("comfyui_version")
    except Exception:  # noqa: BLE001
        ver = None
    core, packs = [], {}
    for cls in req.get("nodes") or []:
        mod = str((info.get(cls) or {}).get("python_module") or "")
        if mod.startswith("custom_nodes."):
            pk = mod.split(".", 1)[1].split(".")[0]
            packs.setdefault(pk, {"nodes": [], "repo": None})["nodes"].append(cls)
        else:
            core.append(cls)
    for pk, d in packs.items():               # URL del repository, come Publish (.git/config del pacchetto)
        if not CFG["comfyui_dir"] or not RE_PID.match(pk.replace(".", "_")):
            continue
        try:
            with open(os.path.join(CFG["comfyui_dir"], "custom_nodes", pk, ".git", "config"), encoding="utf-8") as fh:
                m = re.search(r"^\s*url\s*=\s*(\S+)", fh.read(), re.M)
            if m and re.match(r"(https://|git@)", m.group(1)):
                d["repo"] = m.group(1)
        except OSError:
            pass
    # cartella di ogni modello: le liste di ComfyUI (/models e /models/<cartella>); dimensione dal disco
    cartelle, elenchi, files = [], {}, {}
    try:
        cartelle = json.loads(comfy_get("/models", timeout=20).decode("utf-8")) or []
    except Exception as e:  # noqa: BLE001
        log(f"requisiti {nome}: /models non disponibile ({e})")
    for fn in req.get("files") or []:
        cartella = None
        for c in cartelle:
            if c not in elenchi:
                try:
                    elenchi[c] = {x.replace("\\", "/") for x in json.loads(comfy_get("/models/" + urllib.parse.quote(c), timeout=20).decode("utf-8")) or []}
                except Exception:  # noqa: BLE001
                    elenchi[c] = set()
            if fn.replace("\\", "/") in elenchi[c]:
                cartella = c
                break
        dim = None
        if cartella and CFG["comfyui_dir"]:
            pth = os.path.join(CFG["comfyui_dir"], "models", cartella, *fn.replace("\\", "/").split("/"))
            if os.path.isfile(pth):
                dim = os.path.getsize(pth)
        files[fn] = {"folder": cartella, "size": dim}
    env = {"comfyui": ver, "core": sorted(set(core)), "packs": packs, "files": files}
    senza = [fn for fn, x in files.items() if not x["folder"]]
    comando_fine(cid, True, f"requisiti di {nome}: {len(packs)} pacchetti, {len(files)} modelli"
                 + (f" ({len(senza)} senza cartella: li scarica il nodo)" if senza else ""), env)


def togli_pacchetto_comfy(pid):
    """Toglie custom_nodes/<id> di ComfyUI, solo se l'ha installato ReseArch (.research_version) — 2026-12-30."""
    if not RE_PID.match(pid):
        raise RuntimeError(f"nome di pacchetto non valido: {pid}")
    if not CFG["comfyui_dir"]:
        raise RuntimeError("cartella di ComfyUI non indicata (comfyui_dir in worker.json)")
    dest = os.path.join(os.path.realpath(os.path.join(CFG["comfyui_dir"], "custom_nodes")), pid)
    if not os.path.isfile(os.path.join(dest, ".research_version")):
        raise RuntimeError(f"{pid} non è stato installato da ReseArch: va tolto a mano")
    shutil.rmtree(dest)
    _comfy["t"] = 0.0


def togli_procedura(pid):
    if not RE_PID.match(pid):
        raise RuntimeError(f"nome di procedura non valido: {pid}")
    dest = os.path.join(PROC_DIR, pid)
    if not os.path.isdir(dest):
        raise RuntimeError(f"procedura {pid} non installata")
    shutil.rmtree(dest)
    _models["t"] = 0.0


def esegui_comando(c):
    cid, cmd, a = c["cmd_id"], c["cmd"], c.get("args") or {}
    log(f"comando {cid}: {cmd} {json.dumps(a, ensure_ascii=False)}")
    try:
        if cmd not in remote_caps().get("cmds", []):
            raise RuntimeError("comando non accettato da questa macchina")
        if cmd == "log":
            n = int(a.get("lines") or 200)
            comando_fine(cid, True, f"ultime {n} righe", list(LOGBUF)[-n:])
        elif cmd == "ollama_pull":
            ollama_pull(cid, a["model"])
            comando_fine(cid, True, f"{a['model']} scaricato")
        elif cmd == "ollama_rm":
            ollama_rm(a["model"])
            comando_fine(cid, True, f"{a['model']} tolto")
        elif cmd == "restart":
            comando_fine(cid, True, "riavvio (a lavori finiti)")
            riavvia()
        elif cmd == "update":
            esito = aggiorna(cid, a)
            if esito == "riavvio":
                comando_fine(cid, True, f"worker {a.get('version')} installato: riavvio (a lavori finiti)")
                riavvia()
            elif esito:
                comando_fine(cid, True, esito)
        elif cmd == "comfy_model":
            scarica_modello(cid, a)
        elif cmd == "comfy_env":
            requisiti_flusso(cid, a)
        elif cmd == "uninstall" and a.get("target") == "comfyui":
            pid = a.get("package", "")
            if modo_avvio() == "gestore":
                # Windows: lo toglie il gestore dalla sua cartella di ComfyUI (esito nel file)
                with open(os.environ["AI_WORKER_CMDFILE"], "w", encoding="utf-8") as f:
                    json.dump({"cmd": "uninstall", "package": pid, "cmd_id": cid}, f)
                comando_avanza(cid, None, "affidato a ReseArch Tools")
            else:
                togli_pacchetto_comfy(pid)
                comando_fine(cid, True, f"{pid} tolto da ComfyUI: riavviare ComfyUI")
        elif cmd == "uninstall":
            togli_procedura(a.get("package", ""))
            comando_fine(cid, True, f"procedura {a.get('package')} tolta")
        elif cmd == "ollama_update":
            ver = str(a.get("version") or "")
            if ver and not re.fullmatch(r"\d{1,3}\.\d{1,3}\.\d{1,3}(-rc\d{1,3})?", ver):
                raise RuntimeError(f"versione non valida: {ver}")
            if modo_avvio() == "gestore":
                # Windows: installatore ufficiale eseguito dal gestore (esito nel file, come gli aggiornamenti)
                with open(os.environ["AI_WORKER_CMDFILE"], "w", encoding="utf-8") as f:
                    json.dump({"cmd": "ollama_update", "version": ver, "cmd_id": cid}, f)
                comando_avanza(cid, None, "affidato a ReseArch Tools")
            else:
                righe = esegui_admin(cid, ["ollama-update"] + ([ver] if ver else []), 1800)
                _models["t"] = 0.0
                comando_fine(cid, True, "Ollama aggiornato: " + (righe[-1] if righe else ""), righe[-60:])
        elif cmd == "comfyui_restart":
            righe = esegui_admin(cid, ["comfyui-restart"], 180)
            _comfy["t"] = 0.0
            comando_fine(cid, True, "ComfyUI riavviato: " + (righe[-1] if righe else ""), righe[-60:])
        else:
            raise RuntimeError(f"comando sconosciuto {cmd}")
        log(f"comando {cid}: fatto")
    except Exception as e:  # noqa: BLE001
        log(f"comando {cid}: errore: {e}")
        try:
            comando_fine(cid, False, e)
        except Exception as e2:  # noqa: BLE001
            log(f"comando {cid}: esito non inviato: {e2}")


def esiti_gestore():
    """Esiti dei comandi eseguiti dal gestore ReseArch Tools (Windows), da mandare alla piattaforma."""
    f = os.environ.get("AI_WORKER_ESITO")
    if not f or not os.path.exists(f):
        return
    try:
        with open(f, encoding="utf-8") as fh:
            esiti = json.load(fh)
        os.remove(f)
    except (OSError, ValueError) as e:
        log(f"esiti del gestore illeggibili: {e}")
        return
    for e in esiti if isinstance(esiti, list) else [esiti]:
        if e.get("cmd_id"):
            comando_fine(e["cmd_id"], bool(e.get("ok")), e.get("message", ""))


def comandi_loop():
    errore = ""
    while not STOP.is_set():
        try:
            esiti_gestore()
            if CFG["remote"]:
                for c in (research("poll", {}, api="ai_machines.php") or {}).get("cmds", []):
                    threading.Thread(target=esegui_comando, args=(c,), daemon=True).start()
            errore = ""
        except Exception as e:  # noqa: BLE001
            if str(e) != errore:           # lo stesso errore una volta sola (es. piattaforma non aggiornata)
                log(f"comandi da remoto: {e}")
                errore = str(e)
        STOP.wait(30)


# ── Ciclo di uno slot ────────────────────────────────────────────────────────
def slot_loop(n):
    backoff = 5
    info = {"version": VERSION, "host": socket.gethostname(), "slot": n, "slots": CFG["slots"]}
    while not STOP.is_set():
        if SVUOTA.is_set():          # riavvio in arrivo: nessun lavoro nuovo
            STOP.wait(1)
            continue
        try:
            data = research("claim", {"classes": CFG["classes"], "kinds": CFG["kinds"], "prefer_kind": ULTIMO["kind"],
                                      "models": models(), "info": {**info, **runtime_info()}}, timeout=60)
            backoff = 5
            if (data or {}).get("pause"):
                # coda in pausa per un aggiornamento della piattaforma: nessuna richiesta per un po'
                if n == 1:
                    log(f"coda in pausa (aggiornamento della piattaforma): riprovo fra {int(data['pause'])} s")
                STOP.wait(float(data["pause"]))
                continue
            job = (data or {}).get("job")
            if job:
                run_job(job)
        except Exception as e:  # noqa: BLE001
            log(f"slot {n}: {e} — nuovo tentativo fra {backoff} s")
            STOP.wait(backoff)
            backoff = min(backoff * 2, 120)


def main():
    global CFG
    path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "worker.json")
    CFG = load_config(path)
    log(f"lavoratore {CFG['name']} → {CFG['research_url']}  classi {CFG['classes']}  tipi {CFG['kinds']}  "
        f"slot {CFG['slots']}  Ollama {CFG['ollama']}")
    log("modelli:", ", ".join(m["name"] for m in models()) or "(nessuno)")

    def stop(*_):
        log("arresto…")
        STOP.set()
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    threads = [threading.Thread(target=slot_loop, args=(i + 1,), daemon=True) for i in range(int(CFG["slots"]))]
    for t in threads:
        t.start()
        time.sleep(0.5)
    threading.Thread(target=comandi_loop, daemon=True).start()
    log("comandi da remoto:", json.dumps(remote_caps(), ensure_ascii=False))
    # il gestore ReseArch Tools chiede l'arresto creando questo file (su Windows non ci sono segnali gentili)
    stopfile = os.environ.get("AI_WORKER_STOPFILE")
    while not STOP.is_set():
        STOP.wait(1)
        if stopfile and os.path.exists(stopfile):
            stop()
    for t in threads:
        t.join(timeout=5)


if __name__ == "__main__":
    main()
