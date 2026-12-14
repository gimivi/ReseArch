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
"""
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

VERSION = "2026-12-14"
STOP = threading.Event()


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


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
    c["comfyui"] = (c["comfyui"] or "").rstrip("/")
    # tipi offerti: quelli di Ollama solo se c'è Ollama, comfy solo se c'è ComfyUI
    ks = [k for k in c["kinds"] if k != "comfy" and c["ollama"]]
    if c["comfyui"]:
        ks.append("comfy")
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


def research_bin(action, query="", data=None, body=None, timeout=300):
    """Chiamata a api/ai_jobs.php con corpo binario (data) o JSON (body); risposta binaria se non JSON."""
    url = f"{CFG['research_url']}/api/ai_jobs.php?action={action}{query}"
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


def research(action, body, timeout=60):
    """Chiamata a api/ai_jobs.php come lavoratore. Ritorna data o solleva RuntimeError."""
    url = f"{CFG['research_url']}/api/ai_jobs.php?action={action}"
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
            _models["list"] = comfy_flows()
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
            _models["list"] = out + comfy_flows()
        except Exception as e:  # noqa: BLE001
            log("Ollama non raggiungibile:", e)
            _models["list"] = comfy_flows()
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
        th = j.get("thinking") if isinstance((j.get("thinking") or {}).get("values"), list) else None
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
    with urllib.request.urlopen(req, timeout=600) as r:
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
    jid = job["job_id"]
    log(f"lavoro {jid}: {job['kind']} {job['model']} (utente {job['user_id']}, tentativo {job.get('attempts')})")
    t0 = time.time()
    esclusiva = CFG["gpu_exclusive"] and CFG["comfyui"] and CFG["ollama"]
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


# ── Ciclo di uno slot ────────────────────────────────────────────────────────
def slot_loop(n):
    backoff = 5
    info = {"version": VERSION, "host": socket.gethostname(), "slot": n, "slots": CFG["slots"]}
    while not STOP.is_set():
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
