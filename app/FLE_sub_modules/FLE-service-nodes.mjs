// app/FLE_sub_modules/FLE-service-nodes.mjs
// Servizi esterni nei flow (2026-10-04) — _doc/arch-servizi-esterni.md, _doc/integrazione-ollama.md
//
//   ReseArch/Context/Service — definisce la connessione a un servizio (Ollama o ComfyUI, modalità
//                              direct) e la registra con un NOME di contesto in
//                              graph._fleServices[name]; gli altri nodi la usano senza fili
//   AI/Ollama/Chat           — chat con un modello Ollama; la memoria della conversazione è
//                              tenuta dal nodo (l'API di Ollama è senza stato)
//   AI/Ollama/Status         — versione, modelli caricati in memoria, VRAM occupata
//   AI/Ollama/Model Info     — capacità (vision…), contesto massimo, dimensione di un modello
//   AI/Transform             — dato + istruzione → testo o oggetto (schema), senza memoria (2026-12-11)
//
// Uso da un altro nodo: widget "service" con il nome, poi
//   const svc = await fleUseService(this, this.properties.service, 'ollama');
//
// Sicurezza: Service apre una connessione verso un indirizzo scelto nel flow → NODO CRITICO
// (FV_CRITICAL_TYPES in api/flow_validation.php, property url). I nodi che lo usano no.
// Modalità proxy (2026-12-11): server AI condiviso della piattaforma, coda di lavori
// api/ai_jobs.php + streaming api/stream/ai_job.php (_doc/arch-server-ai-spark.md); solo Ollama.
//
// Regole dei nodi: _doc/guide-fle-regole-nodi.md

import { createComfyClient, createAiComfyClient } from "./FLE-comfyui-client.mjs";

const SERVICE_TYPES = ['ollama', 'comfyui'];
const SERVICE_MODES = ['direct', 'proxy'];
const DEFAULT_URLS  = { ollama: 'http://localhost:11434', comfyui: 'http://127.0.0.1:8188' };

// ── Client Ollama ───────────────────────────────────────────────────────────
function createOllamaClient(baseUrl) {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    const origin = (typeof window !== 'undefined' && window.location?.origin) || '';
    /** Risposta HTTP già controllata (errori con messaggio chiaro). */
    async function send(path, init = {}) {
        let res;
        try {
            res = await fetch(base + path, init);
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            throw new Error(`Ollama not reachable at ${base}: is it running? It must allow the origin ${origin} (variable OLLAMA_ORIGINS)`);
        }
        if (!res.ok) {
            let msg = '';
            try { msg = (await res.json())?.error || ''; } catch { /* corpo non JSON */ }
            throw new Error(`Ollama ${res.status}${msg ? ': ' + msg : ''}`);
        }
        return res;
    }
    async function request(path, init = {}) { return (await send(path, init)).json(); }
    // Elenco dei modelli: richieste contemporanee unite in una sola, risultato tenuto per qualche
    // secondo (all'apertura di un flow lo chiedono il Service e ogni Chat)
    const MODELS_TTL = 5000;
    let models = [], modelsAt = 0, modelsInflight = null;
    const shown = new Map();   // nome modello → Promise di /api/show (le capacità non cambiano)
    const cards = new Map();   // nome modello → scheda già letta (sincrona, per i menu a tendina)
    return {
        type: 'ollama',
        url: base,
        /** Ultimo elenco dei modelli ottenuto (sincrono, per i menu a tendina). */
        get cachedModels() { return models; },
        /** Scheda di un modello se già letta con show() (sincrono, per i menu a tendina). */
        cachedShow(model) { return cards.get(String(model || '')) ?? null; },
        /** Versione di Ollama. */
        async version() { return (await request('/api/version'))?.version ?? '?'; },
        /** Modelli caricati in memoria (/api/ps): [{ name, size, size_vram, expires_at, details }]. */
        async running() { return (await request('/api/ps'))?.models ?? []; },
        /** Nomi dei modelli installati. */
        listModels() {
            if (modelsInflight) return modelsInflight;
            if (modelsAt && Date.now() - modelsAt < MODELS_TTL) return Promise.resolve(models);
            modelsInflight = request('/api/tags')
                .then(j => { models = (j?.models ?? []).map(m => m.name).filter(Boolean); modelsAt = Date.now(); return models; })
                .finally(() => { modelsInflight = null; });
            return modelsInflight;
        },
        /**
         * Scheda di un modello (/api/show), tenuta in memoria: { capabilities, family, parameters,
         * quantization, context_length, thinking }. capabilities = ["completion", "vision", "tools",
         * "thinking", …]; vuoto con versioni di Ollama che non le riportano. thinking = valori ammessi
         * per "think" ({ values: [false, "low", …], default }), null se Ollama non li riporta.
         */
        show(model) {
            const name = String(model || '');
            if (!shown.has(name)) {
                const p = request('/api/show', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: name }) })
                    .then(j => {
                        const info = j?.model_info ?? {};
                        const ctxKey = Object.keys(info).find(k => k.endsWith('.context_length'));
                        return {
                            capabilities:   Array.isArray(j?.capabilities) ? j.capabilities : [],
                            family:         j?.details?.family ?? '',
                            parameters:     j?.details?.parameter_size ?? '',
                            quantization:   j?.details?.quantization_level ?? '',
                            context_length: ctxKey ? Number(info[ctxKey]) || null : null,
                            thinking:       Array.isArray(j?.thinking?.values) ? j.thinking : null,
                        };
                    })
                    .then(card => { cards.set(name, card); return card; });
                p.catch(() => shown.delete(name));   // errore (es. Ollama spento): si riprova la volta dopo
                shown.set(name, p);
            }
            return shown.get(name);
        },
        /**
         * Una richiesta di chat in streaming: Ollama manda la risposta a pezzi (una riga JSON per
         * pezzo); onChunk(testoFinora, pezzo) è chiamata a ogni pezzo. Restituisce il testo completo.
         * onThinking(testoFinora) è chiamata a ogni pezzo del ragionamento (modelli "thinking").
         * onStats({ duration_s, tokens, tokens_per_s, done_reason }) con i dati dell'ultimo pezzo;
         * done_reason = "length" se la risposta è stata troncata.
         * think: undefined (decide Ollama) | true | false | livello ("low", …). format: "json" o schema JSON.
         */
        async chat({ model, messages, temperature, numCtx, think, format, signal, onChunk, onThinking, onStats }) {
            const body = { model, messages, stream: true, options: {} };
            if (think !== undefined) body.think = think;
            if (format) body.format = format;
            if (Number.isFinite(temperature)) body.options.temperature = temperature;
            if (numCtx > 0) body.options.num_ctx = Math.round(numCtx);   // contesto: il valore di base di Ollama è piccolo
            const res = await send('/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal,
            });
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buf = '', text = '', thought = '';
            const handle = (line) => {
                if (!line.trim()) return false;
                const j = JSON.parse(line);
                if (j.error) throw new Error('Ollama: ' + j.error);
                const piece = j.message?.content ?? '';
                if (j.message?.thinking) { thought += j.message.thinking; onThinking?.(thought); }
                if (piece) { text += piece; onChunk?.(text, piece); }
                if (j.done && onStats) {
                    // durate in nanosecondi (API di Ollama)
                    const tokens = Number(j.eval_count) || 0, evalNs = Number(j.eval_duration) || 0;
                    onStats({
                        duration_s:   j.total_duration ? Math.round(j.total_duration / 1e8) / 10 : null,
                        tokens,
                        tokens_per_s: evalNs > 0 ? Math.round(tokens / (evalNs / 1e9) * 10) / 10 : null,
                        done_reason:  j.done_reason ?? '',
                    });
                }
                return !!j.done;
            };
            for (;;) {
                const { value, done } = await reader.read();
                if (value) buf += decoder.decode(value, { stream: true });
                let nl;
                while ((nl = buf.indexOf('\n')) !== -1) {
                    const line = buf.slice(0, nl);
                    buf = buf.slice(nl + 1);
                    if (handle(line)) { reader.cancel().catch(() => {}); return text; }
                }
                if (done) { handle(buf); return text; }
            }
        },
    };
}

// ── Client del server AI della piattaforma (modalità proxy, 2026-12-11) ───────
// _doc/arch-server-ai-spark.md. Stessa interfaccia del client Ollama (type 'ollama'), così i nodi
// AI/Ollama/* non cambiano: la richiesta diventa un lavoro nella coda di ReseArch
// (api/ai_jobs.php), un lavoratore (Spark, …) lo esegue con il suo Ollama e la risposta torna a
// pezzi da api/stream/ai_job.php. Serve l'abilitazione «Server AI»; il browser non conosce
// l'indirizzo dei lavoratori.
const AI_API = 'api/ai_jobs.php', AI_STREAM = 'api/stream/ai_job.php';

function createAiServerClient(jobClass = 'realtime') {
    async function api(action, body) {
        const init = body
            ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
            : {};
        let res;
        try { res = await fetch(`${AI_API}?action=${action}`, { cache: 'no-store', credentials: 'same-origin', ...init }); }
        catch { throw new Error('ReseArch AI server not reachable'); }
        const j = await res.json().catch(() => null);
        if (!j?.success) throw new Error(j?.error || `AI server: HTTP ${res.status}`);
        return j.data;
    }
    // lavoratori attivi: richieste contemporanee unite, risultato tenuto per qualche secondo
    const TTL = 5000;
    let workers = [], workersAt = 0, inflight = null;
    const cards = new Map();
    function getWorkers() {
        if (inflight) return inflight;
        if (workersAt && Date.now() - workersAt < TTL) return Promise.resolve(workers);
        inflight = api('workers')
            .then(ws => {
                workers = (ws || []).filter(w => w.classes?.includes(jobClass));
                workersAt = Date.now();
                cards.clear();
                for (const w of workers) for (const m of w.models || []) {
                    // i lavoratori offrono anche flussi di ComfyUI ("comfy:nome") e procedure ("proc:id"): non sono modelli linguistici
                    if (m?.name && !/^(comfy|proc):/.test(m.name) && !cards.has(m.name)) cards.set(m.name, {
                        capabilities:   Array.isArray(m.capabilities) ? m.capabilities : [],
                        family:         m.family ?? '',
                        parameters:     m.parameters ?? '',
                        quantization:   m.quantization ?? '',
                        context_length: Number(m.context_length) || null,
                        thinking:       Array.isArray(m.thinking?.values) ? m.thinking : null,
                    });
                }
                return workers;
            })
            .finally(() => { inflight = null; });
        return inflight;
    }
    // senza i modelli che non scrivono testo (solo incorporazioni); capacità ignote = si lasciano
    const names = () => [...cards].filter(([, c]) => !c.capabilities.length || c.capabilities.includes('completion')).map(([n]) => n).sort();
    return {
        type: 'ollama',
        url: 'ReseArch AI server',
        proxy: true,
        get cachedModels() { return names(); },
        cachedShow(model) { return cards.get(String(model || '')) ?? null; },
        async version() {
            const ws = await getWorkers();
            if (!ws.length) throw new Error(`no active AI server (class ${jobClass})`);
            return ws.map(w => `${w.ollama_version || '?'} on ${w.worker}`).join(', ');
        },
        async running() {
            return (await getWorkers()).flatMap(w => (w.running || []).map(m => ({ ...m, name: `${m.name} (${w.worker})` })));
        },
        async listModels() {
            const ws = await getWorkers();
            if (!ws.length) throw new Error(`no active AI server (class ${jobClass})`);
            return names();
        },
        async show(model) {
            await getWorkers();
            const card = cards.get(String(model || ''));
            if (!card) throw new Error(`model ${model} not offered by the AI server`);
            return card;
        },
        /** Come il client Ollama: lavoro "chat" nella coda, risposta in streaming. */
        async chat({ model, messages, temperature, numCtx, think, format, signal, onChunk, onThinking, onStats }) {
            const params = { messages, options: {} };
            if (think !== undefined) params.think = think;
            if (format) params.format = format;
            if (Number.isFinite(temperature)) params.options.temperature = temperature;
            if (numCtx > 0) params.options.num_ctx = Math.round(numCtx);
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            const { job_id: id } = await api('submit', { class: jobClass, kind: 'chat', model, params });
            const cancel = () => { api('cancel', { id }).catch(() => {}); };
            signal?.addEventListener('abort', cancel, { once: true });
            let text = '', thought = '', o = 0, ot = 0;
            try {
                for (;;) {                                   // si riapre dopo un "reconnect"
                    let res;
                    try { res = await fetch(`${AI_STREAM}?id=${id}&o=${o}&ot=${ot}`, { cache: 'no-store', credentials: 'same-origin', signal }); }
                    catch (err) { if (err?.name === 'AbortError') throw err; throw new Error('AI server: stream interrupted'); }
                    if (!res.ok || !(res.headers.get('content-type') || '').includes('ndjson')) {
                        const j = await res.json().catch(() => null);
                        throw new Error(j?.error || `AI server stream: HTTP ${res.status}`);
                    }
                    const reader = res.body.getReader(), dec = new TextDecoder();
                    let buf = '', again = false;
                    for (;;) {
                        const { value, done } = await reader.read();
                        if (value) buf += dec.decode(value, { stream: true });
                        let nl;
                        while ((nl = buf.indexOf('\n')) !== -1) {
                            const ev = JSON.parse(buf.slice(0, nl));
                            buf = buf.slice(nl + 1);
                            if (ev.t === 'think') { thought += ev.d; onThinking?.(thought); }
                            else if (ev.t === 'text') { text += ev.d; onChunk?.(text, ev.d); }
                            else if (ev.t === 'reconnect') { o = ev.o; ot = ev.ot; again = true; }
                            else if (ev.t === 'end') {
                                reader.cancel().catch(() => {});
                                if (ev.status === 'done') {
                                    if (ev.result?.stats) onStats?.(ev.result.stats);
                                    return text;
                                }
                                if (ev.status === 'cancelled') throw new DOMException('Aborted', 'AbortError');
                                throw new Error('AI server: ' + (ev.message || ev.status));
                            }
                        }
                        if (done) break;
                    }
                    if (!again) throw new Error('AI server: stream interrupted');
                }
            } finally {
                signal?.removeEventListener('abort', cancel);
            }
        },
    };
}

/**
 * Client del servizio `name` nel grafo del nodo (Promise). Rifiuta con un messaggio chiaro se
 * nessun nodo Context/Service del grafo usa quel nome, o se il servizio è di un altro tipo.
 */
export function fleUseService(node, name, type) {
    name = String(name ?? '').trim();
    if (!name) return Promise.reject(new Error('set the service name ("service" widget)'));
    const entry = node?.graph?._fleServices?.[name];
    if (!entry) {
        return Promise.reject(new Error(`service "${name}" not defined: add to the flow a ReseArch/Context/Service node with name = ${name}`));
    }
    return entry.then(client => {
        if (type && client.type !== type) throw new Error(`the service "${name}" is of type ${client.type}, ${type} is needed`);
        return client;
    });
}

/**
 * Messaggio di stato di un nodo: scritto sul nodo, nell'uscita opzionale "status" (testo) e annunciato
 * dall'uscita opzionale "progress" (evento) — al più una volta al secondo (l'ultimo messaggio arriva
 * comunque), subito se force (fine, errore). Per mostrare l'avanzamento in una pagina HTM.
 */
export function fleReportStatus(node, text, force = false) {
    node._status = text ?? '';
    node.setDirtyCanvas?.(true, false);
    const si = node.findOutputSlot('status'), pi = node.findOutputSlot('progress');
    if (si !== -1) node.setOutputData(si, node._status);
    if (pi === -1) return;
    clearTimeout(node._progressTimer);
    node._progressTimer = null;
    const wait = 1000 - (Date.now() - (node._progressAt || 0));
    const emit = () => { node._progressTimer = null; node._progressAt = Date.now(); node.triggerSlot(pi); };
    if (force || wait <= 0) emit();
    else node._progressTimer = setTimeout(emit, wait);
}

function drawText(node, ctx2d, text, color) {
    if (!text || node.research_error || node.flags.collapsed) return;
    ctx2d.save();
    ctx2d.font = '9px monospace';
    ctx2d.fillStyle = color || 'rgba(255,255,255,0.45)';
    const max = Math.max(10, Math.floor((node.size[0] - 12) / 5.4));
    ctx2d.fillText(text.length > max ? text.slice(0, max - 1) + '…' : text, 6, node.size[1] - 6);
    ctx2d.restore();
}

export function registerServiceNodes(LG) {
    if (!LG) return;

    // ─────────────────────────────────────────────────────────────────────────
    // ReseArch/Context/Service
    // ─────────────────────────────────────────────────────────────────────────
    function ContextService() {
        this.addProperty('name', '',       'string');
        this.addProperty('type', 'ollama', 'string');
        this.addProperty('mode', 'direct', 'string');
        this.addProperty('url',  'http://localhost:11434', 'string');
        this.addWidget('text',  'name', '',       v => { this.properties.name = String(v ?? '').trim(); this._connect(); }, { property: 'name' });
        this.addWidget('combo', 'type', 'ollama', v => {
            // cambiando tipo, se l'url è ancora quello predefinito dell'altro tipo, passa al predefinito di questo
            if (Object.values(DEFAULT_URLS).includes(this.properties.url) && DEFAULT_URLS[v]) {
                this.properties.url = DEFAULT_URLS[v];
                const w = this.widgets?.find(x => x.name === 'url');
                if (w) w.value = DEFAULT_URLS[v];
            }
            this.properties.type = v; this._connect();
        }, { values: SERVICE_TYPES, property: 'type' });
        this.addWidget('combo', 'mode', 'direct', v => { this.properties.mode = v; this._connect(); }, { values: SERVICE_MODES, property: 'mode' });
        this.addWidget('text',  'url',  'http://localhost:11434', v => { this.properties.url = String(v ?? '').trim(); this._connect(); }, { property: 'url' });
        this.addInput('trigger',  LG.ACTION);
        this.addOutput('done',    LG.EVENT);
        this.addOutput('service', 'service');
        this._status = '';
        this._registered = null;
        this._seq = 0;
        this.color   = '#14532d';   // famiglia Creazione astratta
        this.bgcolor = '#166534';
        this.size    = [300, 150];
    }
    ContextService.error_output = true;
    ContextService.title = 'Context Service';
    ContextService.desc  = 'Defines the connection to an external service (Ollama or ComfyUI) and makes it available to the other nodes of the flow under a context name, without links (critical node: requires flow validation)';
    ContextService.portHelp = {
        inputs: {
            trigger: 'event — checks the connection again (e.g. after starting the service), with the current "mode"',
            mode:    'text — direct or proxy, e.g. from a menu of the page; read at every trigger, when connected and not empty it overrides the widget. The address stays the one of the node (optional: right click → Inputs)',
        },
        outputs: {
            done:    'event — service reachable (checked when the flow opens, at every change and at every trigger)',
            service: 'service — reference to the client, for those who prefer to connect it with a link',
            error:   'event — service not reachable or invalid configuration. Port hidden by default: right click → Show error',
        },
        properties: {
            name: 'context name, e.g. ollama: the other nodes write it in their "service" widget',
            type: 'service type: ollama (language models) · comfyui (image workflows; requires the research_bridge package in ComfyUI)',
            mode: 'direct: the browser calls the service (Ollama on your own PC, or on the network with HTTPS) · proxy: the shared AI server of the platform (requests queued on ReseArch and run by its AI machines; requires the "AI server" permission; url not used). comfyui: only the flows of the ReseArch catalog (AI tools → ComfyUI flows)',
            url:  'direct only: service address, e.g. http://localhost:11434 (Ollama) or http://127.0.0.1:8188 (ComfyUI). The service must be started allowing the platform origin: OLLAMA_ORIGINS for Ollama, --enable-cors-header for ComfyUI',
        },
    };
    /** Crea il client, lo registra con il nome e verifica la connessione. */
    ContextService.prototype._connect = function () {
        const g = this.graph;
        if (!g) return;
        g._fleServices = g._fleServices || {};
        const seq = ++this._seq;
        if (this._registered && g._fleServices[this._registered]?._owner === this) delete g._fleServices[this._registered];
        this._registered = null;
        this.clearError?.();
        this.setOutputData(this.findOutputSlot('service'), null);
        const { name, type, url } = this.properties;
        const mi = this.findInputSlot('mode');   // ingresso opzionale (2026-12-21): prevale sul widget
        const mode = (mi !== -1 ? String(this.getInputData(mi) ?? '').trim() : '') || this.properties.mode;
        const fail = (msg) => { this._status = ''; this.triggerError?.(new Error(msg)); };
        if (!name) { this._status = 'set name'; this.setDirtyCanvas(true, false); return; }
        if (!/^[A-Za-z_$][\w$]*$/.test(name)) { fail('invalid name (letters, digits, _)'); return; }
        if (!SERVICE_TYPES.includes(type)) { fail(`type "${type}" not available`); return; }
        const proxy = mode === 'proxy';
        if (!SERVICE_MODES.includes(mode)) { fail(`mode "${mode}" not available`); return; }
        if (!proxy && !/^https?:\/\//i.test(url || '')) { fail('url must start with http:// or https://'); return; }

        // stesso tipo, modalità e indirizzo: si tiene il client (e la sua connessione), si ripete solo la verifica
        let client = this._client;
        const changed = !client || client.type !== type || !!client.proxy !== proxy
            || (!proxy && client.url !== url.trim().replace(/\/+$/, ''));
        if (changed) {
            this._client?.close?.();
            // proxy comfyui: lavori batch (le macchine con ComfyUI sono di solito solo batch; i risultati sono file)
            client = proxy ? (type === 'comfyui' ? createAiComfyClient('batch') : createAiServerClient('realtime'))
                   : type === 'comfyui' ? createComfyClient(url) : createOllamaClient(url);
            this._client = client;
        }
        const entry = Promise.resolve(client);
        entry._owner = this;
        entry._client = client;             // accesso sincrono (menu "model" di Ollama Chat)
        g._fleServices[name] = entry;
        this._registered = name;
        this.setOutputData(this.findOutputSlot('service'), client);
        // chi ascolta il servizio (es. AI/ComfyUI/Receive) si riaggancia al client nuovo
        if (changed) for (const n of g._nodes ?? []) { if (n !== this) try { n.onServiceChanged?.(name); } catch (e) { console.error(e); } }

        this._status = 'checking connection…';
        this.setDirtyCanvas(true, false);
        const check = type === 'comfyui'
            ? client.check().then(i => `connected — ComfyUI ${i.version}`)
            : client.listModels().then(m => `connected${proxy ? ' to the ReseArch AI server' : ''} — ${m.length} models`);
        check.then(text => {
            if (seq !== this._seq) return;
            this._status = text;
            this.setDirtyCanvas(true, false);
            this.triggerSlot(this.findOutputSlot('done'));
        }).catch(err => {
            if (seq !== this._seq) return;
            fail(err?.message || String(err));
        });
    };
    ContextService.prototype.onAction    = function () { this._connect(); };
    ContextService.prototype.onAdded     = function () { this._connect(); };
    ContextService.prototype.onConfigure = function () {
        for (const s of this.inputs ?? []) if (s.name === 'mode') s.removable = true;
        this._connect();
    };
    ContextService.prototype.onGetInputs = function () {
        return this.findInputSlot('mode') === -1 ? [['mode', 'string', { removable: true }]] : [];
    };
    // grafo fermato (runner, editor): chiude le connessioni aperte; chi ascolta si riaggancia in onStart
    ContextService.prototype.onStop = function () { this._client?.close?.(); };
    ContextService.prototype.onRemoved = function () {
        this._client?.close?.();
        this._client = null;
        const g = this.graph;
        if (g?._fleServices && this._registered && g._fleServices[this._registered]?._owner === this) delete g._fleServices[this._registered];
        this._registered = null;
    };
    ContextService.prototype.onDrawForeground = function (ctx2d) {
        drawText(this, ctx2d, this._status, this._status.startsWith('connected') ? 'rgba(120,255,120,0.8)' : null);
    };
    LG.registerNodeType('ReseArch/Context/Service', ContextService);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Ollama/Chat
    // ─────────────────────────────────────────────────────────────────────────
    const CHAT_OPT_INPUTS  = [['history', 'array'], ['model', 'string'], ['context', 'string'], ['images', 'array'], ['system', 'string'], ['format', 'object'], ['think', 'string']];
    /** Valori di "think" ammessi dal modello (scheda di /api/show; null = scheda non nota). */
    function thinkValues(card) {
        if (card?.thinking) return ['default', ...card.thinking.values.map(v => v === false ? 'off' : v === true ? 'on' : String(v))];
        if (card?.capabilities?.length && !card.capabilities.includes('thinking')) return ['default'];
        return ['default', 'off', 'on'];
    }
    /**
     * Risposta di un modello senza i segni di fine turno rimasti in coda (es. muse-glimmer con lo schema
     * e il ragionamento spento: `{…}<|eot|>`, che non è più JSON). 2026-12-21
     */
    const stripEndTokens = (text) => String(text ?? '').replace(/(\s*<\|[^|<>]*\|>)+\s*$/, '');
    /**
     * JSON dentro una risposta (2026-12-21): alcuni modelli ignorano lo schema e scrivono il JSON in un blocco
     * ```json … ``` o con del testo prima o dopo. { data, text } o null se non c'è un JSON completo.
     */
    function extractJson(text) {
        const tries = [];
        const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
        if (fence) tries.push(fence[1].trim());
        for (const [a, b] of [['{', '}'], ['[', ']']]) {
            const i = text.indexOf(a), j = text.lastIndexOf(b);
            if (i !== -1 && j > i) tries.push(text.slice(i, j + 1));
        }
        for (const t of tries) { try { return { data: JSON.parse(t), text: t }; } catch { /* la prossima */ } }
        return null;
    }
    const IMG_MAX_SIDE = 1536;   // immagini per i modelli vision: oltre, Ollama le riduce comunque

    /** Immagine (HTMLImageElement, canvas, video) → base64 JPEG senza prefisso, come vuole Ollama. */
    function imageToBase64(img) {
        const w0 = img.naturalWidth || img.videoWidth || img.width, h0 = img.naturalHeight || img.videoHeight || img.height;
        if (!w0 || !h0) throw new Error('image empty or not loaded yet');
        const k = Math.min(1, IMG_MAX_SIDE / Math.max(w0, h0));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);   // JPEG: niente trasparenza
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, c.width, c.height);
        try { return c.toDataURL('image/jpeg', 0.9).split(',')[1]; }
        catch (err) {
            if (err?.name === 'SecurityError') throw new Error('image from another site without CORS permission: it cannot be sent to the model');
            throw err;
        }
    }
    const CHAT_OPT_OUTPUTS = [['chunk', LG.EVENT], ['partial', 'string'], ['history', 'array'], ['duration_s', 'number'], ['tokens_per_s', 'number'], ['status', 'string'], ['progress', LG.EVENT], ['data', 0], ['thinking', 'string']];
    const CHUNK_MS = 80;   // al più un evento chunk ogni 80 ms (Ollama manda decine di pezzi al secondo)

    function OllamaChat() {
        this.addProperty('service',     'ollama', 'string');
        this.addProperty('model',       '',       'string');
        this.addProperty('system',      '',       'string');
        this.addProperty('temperature', 0.7,      'number');
        this.addProperty('max_turns',   20,       'number');
        this.addProperty('num_ctx',     0,        'number');
        this.addProperty('think',       'default', 'string');
        this.addWidget('text',   'service',     'ollama', v => { this.properties.service = String(v ?? '').trim(); }, { property: 'service' });
        this.addWidget('combo',  'model',       '',       v => { this.properties.model = v; }, { values: () => this._modelValues(), property: 'model' });
        this.addWidget('text',   'system',      '',       v => { this.properties.system = String(v ?? ''); }, { property: 'system' });
        this.addWidget('number', 'temperature', 0.7,      v => { this.properties.temperature = v; }, { min: 0, max: 2, step: 0.1, precision: 2, property: 'temperature' });
        this.addWidget('number', 'max_turns',   20,       v => { this.properties.max_turns = Math.max(1, Math.round(v)); }, { min: 1, max: 200, step: 10, precision: 0, property: 'max_turns' });
        this.addWidget('number', 'num_ctx',     0,        v => { this.properties.num_ctx = Math.max(0, Math.round(v)); }, { min: 0, max: 262144, step: 20480, precision: 0, property: 'num_ctx' });
        this.addWidget('combo',  'think',       'default', v => { this.properties.think = v; }, { values: () => this._thinkValues(), property: 'think' });
        this.addInput('trigger', LG.ACTION);
        this.addInput('reset',   LG.ACTION);
        this.addInput('prompt',  'string');
        this.addOutput('done',     LG.EVENT);
        this.addOutput('response', 'string');
        // history (ingresso e uscita): opzionali, tasto destro → Inputs / Outputs
        this._history = [];        // memoria della conversazione: NON salvata nel flow
        this._lastHistoryIn = null;
        this._models = [];
        this._status = '';
        this._seq = 0;
        this._abort = null;
        this.color   = '#1e3a5f';   // famiglia Calcolo
        this.bgcolor = '#1e40af';
        this.size    = [280, 236];
    }
    OllamaChat.error_output = true;
    OllamaChat.title = 'Ollama Chat';
    OllamaChat.desc  = 'Chat with an Ollama model: on trigger sends the prompt and returns the response. The node keeps the conversation memory (Ollama remembers nothing between requests); reset clears it';
    OllamaChat.portHelp = {
        inputs: {
            trigger: 'event — sends "prompt" as a new message; if it arrives while a response is in progress, it stops it and the new question starts',
            reset:   'event — clears the conversation memory (the "system" instructions stay)',
            prompt:  'text — the question',
            history: 'array of { role, content } — conversation to resume from: replaces the node memory at the first trigger after it arrives (optional: right click → Inputs)',
            model:   'text — model to query, e.g. chosen from a menu of the page (DOM Set Options + DOM Get Value); when connected and not empty it overrides the "model" widget (optional: right click → Inputs)',
            context: 'text — documents to send with the question (e.g. "text" of HTM/DOM/Get Files): added to the message and kept in the conversation memory, so follow-up questions can refer to them. Read when the trigger arrives (optional: right click → Inputs)',
            images:  'array of images — sent with the question to models with the "vision" capability (e.g. "images" of HTM/DOM/Get Files); with other models the node gives an error. Only for this question: the memory keeps a note, not the images (optional: right click → Inputs)',
            system:  'text — initial instructions, e.g. "instructions" of Params/Scene/Format; when connected and not empty it overrides the "system" widget (optional: right click → Inputs)',
            format:  'object — JSON schema: the answer can only be JSON with that shape (e.g. "format" of Params/Scene/Format, or a schema written in Params/Data/Json Data). It guarantees the shape, not the correctness of the content. The answer is also read as JSON: see the "data" output. With "think" off it is usually faster. Empty = free text (optional: right click → Inputs)',
            think:   'text — reasoning, with the values of the "think" widget (default, off, on, or a level), e.g. chosen from a menu of the page filled with "think_values" of AI/Ollama/Model Info; when connected and not empty it overrides the widget (optional: right click → Inputs)',
        },
        outputs: {
            done:     'event — response complete',
            response: 'text — the model response',
            chunk:    'event — the response is arriving: fired while the model writes (at most every 80 ms; "partial" is already updated). To see the text grow, e.g. in a text node (optional: right click → Outputs)',
            partial:  'text — the response received so far, updated at every "chunk"; when complete it equals "response" (optional)',
            duration_s:   'number — total duration of the last response in seconds, measured by Ollama (including model loading) (optional)',
            tokens_per_s: 'number — generation speed of the last response, in tokens per second (optional)',
            status:       'text — the state written on the node: "waiting for <model>…", "generating… N characters", "N exchanges in memory · <model>", "error: …" (optional)',
            progress:     'event — the state changed (at most once per second; immediately at the end of the response and on error): connect it with "status" to DOM Set Text to show progress in a page (optional)',
            data:         'object or array — the response read as JSON, when the "format" input is connected; null otherwise (optional)',
            thinking:     'text — the reasoning of the model before the response, updated while it thinks; empty with "think" off or with models that do not reason. It does not enter the conversation memory (optional)',
            history:  'array of { role, content } — the conversation updated after the response, without the system message (optional: right click → Outputs)',
            error:    'event — service not reachable, missing model, empty prompt, or (with "format") response that is not complete JSON, e.g. cut off because the context is too small; then "response" holds the text received, e.g. to show it for a correction by hand. A JSON inside a ```json block or with text around it is accepted and extracted. Port hidden by default: right click → Show error',
        },
        properties: {
            service:     'name of a ReseArch/Context/Service node of type ollama',
            model:       'Ollama model (list of installed models); the first use of a model is slow because it must be loaded into memory',
            system:      'initial instructions for the model, e.g. "Answer in Italian, concisely"; empty = none',
            temperature: 'creativity of the response: 0 = more predictable, 1 and above = more varied',
            max_turns:   'how many question/answer exchanges to keep in memory: the oldest are dropped (the model reads a limited number of words anyway)',
            num_ctx:     'context size in tokens (how much text the model reads at once: memory + documents + question); 0 = the Ollama default, which is small (a few thousand tokens). Raise it for long documents, e.g. 32768: it uses more VRAM. The model maximum is given by AI/Ollama/Model Info (context_length)',
            think:       'reasoning of the model before answering: default = Ollama decides (with most thinking models it is on) · off = answers at once, faster · on, or a level (low, medium, …) = reasons first, useful for problems in several steps, slower and it uses up the context. The menu shows the values of the chosen model; ignored by models that do not reason',
        },
    };
    /** Valori del menu "model": l'ultimo elenco noto del servizio; intanto lo aggiorna (per la prossima apertura). */
    OllamaChat.prototype._modelValues = function () {
        const client = this.graph?._fleServices?.[this.properties.service]?._client;
        if (client) { this._models = client.cachedModels; this._refreshModels(); }
        const cur = this.properties.model;
        return (cur && !this._models.includes(cur)) ? [cur, ...this._models] : (this._models.length ? this._models : [cur || '']);
    };
    /** Valori del menu "think": quelli del modello scelto (dalla sua scheda), altrimenti default/off/on. */
    OllamaChat.prototype._thinkValues = function () {
        const client = this.graph?._fleServices?.[this.properties.service]?._client;
        const model = this._activeModel || this.properties.model;
        const card = model ? client?.cachedShow?.(model) : null;
        if (client && model && !card) client.show(model).catch(() => {});   // pronta alla prossima apertura
        const list = thinkValues(card);
        const cur = this.properties.think;
        return cur && !list.includes(cur) ? [cur, ...list] : list;
    };
    /** Valore di "think" per la richiesta: undefined = non si manda (decide Ollama). */
    OllamaChat.prototype._thinkFor = async function (svc, model, think) {
        const t = String(think || 'default');
        if (t === 'default') return undefined;
        const card = await svc.show(model).catch(() => null);
        if (card?.capabilities?.length && !card.capabilities.includes('thinking')) return undefined;   // non ragiona
        if (t === 'off') return false;
        const vals = card?.thinking?.values;
        if (t === 'on') return vals && !vals.includes(true) ? (vals.find(v => v === card.thinking.default && v !== false) ?? undefined) : true;
        return vals && !vals.includes(t) ? (vals.includes(true) ? true : undefined) : t;   // livello di un altro modello
    };
    OllamaChat.prototype._refreshModels = async function () {
        try {
            const svc = await fleUseService(this, this.properties.service, 'ollama');
            this._models = await svc.listModels();
            if (!this.properties.model && this._models.length) {
                this.properties.model = this._models[0];
                const w = this.widgets?.find(x => x.name === 'model');
                if (w) w.value = this.properties.model;
            }
            this.setDirtyCanvas(true, false);
        } catch { /* servizio non ancora pronto: l'elenco si riprova al prossimo trigger */ }
    };
    // Nessuna richiesta all'apertura del flow: l'elenco dei modelli si chiede all'apertura del menu
    // "model" o al primo trigger senza modello scelto
    OllamaChat.prototype.onConfigure = function () {
        for (const s of this.inputs  ?? []) if (CHAT_OPT_INPUTS.some(([n]) => n === s.name))  s.removable = true;
        for (const s of this.outputs ?? []) if (CHAT_OPT_OUTPUTS.some(([n]) => n === s.name)) s.removable = true;
        this.size[1] = Math.max(this.size[1], this.computeSize()[1] + 16);   // flow salvati prima del widget "think"
    };
    OllamaChat.prototype.onGetInputs = function () {
        return CHAT_OPT_INPUTS.filter(([n]) => this.findInputSlot(n) === -1).map(([n, t]) => [n, t, { removable: true }]);
    };
    OllamaChat.prototype.onGetOutputs = function () {
        return CHAT_OPT_OUTPUTS.filter(([n]) => this.findOutputSlot(n) === -1).map(([n, t]) => [n, t, { removable: true }]);
    };
    OllamaChat.prototype._turnsText = function () {
        const n = Math.floor(this._history.length / 2);
        return `${n} ${n === 1 ? 'exchange' : 'exchanges'} in memory · ${this._activeModel || this.properties.model || 'no model'}`;
    };
    OllamaChat.prototype._trim = function () {
        const max = Math.max(1, Math.round(this.properties.max_turns || 20)) * 2;
        if (this._history.length > max) this._history = this._history.slice(this._history.length - max);
    };
    OllamaChat.prototype._setOut = function (name, value) {
        const i = this.findOutputSlot(name);
        if (i !== -1) this.setOutputData(i, value);
    };
    OllamaChat.prototype.onAction = async function (action) {
        if (action === 'reset') {
            this._abort?.abort();
            this._seq++;
            this._history = [];
            this.clearError?.();
            fleReportStatus(this, this._turnsText(), true);
            this._setOut('history', []);
            this.setDirtyCanvas(true, false);
            return;
        }
        // trigger
        const seq = ++this._seq;
        this._abort?.abort();               // interrompe la risposta in corso
        const abort = new AbortController();
        this._abort = abort;
        this.clearError?.();

        // conversazione da cui ripartire (ingresso opzionale): adottata una volta, al suo arrivo
        const hi = this.findInputSlot('history');
        const histIn = hi !== -1 ? this.getInputData(hi) : null;
        if (Array.isArray(histIn) && histIn !== this._lastHistoryIn) {
            this._lastHistoryIn = histIn;
            this._history = histIn
                .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
                .map(m => ({ role: m.role, content: m.content }));
        }

        const prompt = String(this.getInputData(this.findInputSlot('prompt')) ?? '').trim();
        // documenti e immagini (ingressi opzionali): letti SUBITO, prima di ogni attesa, perché il
        // flow può svuotarli appena dopo il trigger (allegati che valgono per una sola domanda)
        const ci = this.findInputSlot('context'), ii = this.findInputSlot('images');
        const context = ci !== -1 ? String(this.getInputData(ci) ?? '').trim() : '';
        const imagesIn = ii !== -1 ? this.getInputData(ii) : null;
        const images = Array.isArray(imagesIn) ? imagesIn.filter(Boolean) : [];
        // istruzioni e schema JSON della risposta (ingressi opzionali)
        const si = this.findInputSlot('system'), fi = this.findInputSlot('format');
        const system = (si !== -1 ? String(this.getInputData(si) ?? '').trim() : '') || this.properties.system;
        const formatIn = fi !== -1 ? this.getInputData(fi) : null;
        const format = formatIn && typeof formatIn === 'object' ? formatIn : null;
        const ti = this.findInputSlot('think');
        const thinkMode = (ti !== -1 ? String(this.getInputData(ti) ?? '').trim().toLowerCase() : '') || this.properties.think;
        const fail = (err) => {
            if (seq !== this._seq) return;
            this._abort = null;
            fleReportStatus(this, 'error: ' + (err?.message || err), true);
            this.triggerError?.(err);
        };
        if (!prompt) { fail(new Error('empty prompt')); return; }

        let svc;
        try { svc = await fleUseService(this, this.properties.service, 'ollama'); }
        catch (err) { fail(err); return; }
        if (seq !== this._seq) return;
        // modello: dall'ingresso "model" (es. menu della pagina) se collegato e non vuoto, altrimenti dal widget
        const mi = this.findInputSlot('model');
        const modelIn = mi !== -1 ? String(this.getInputData(mi) ?? '').trim() : '';
        if (!modelIn && !this.properties.model) {
            await this._refreshModels();
            if (seq !== this._seq) return;
            if (!this.properties.model) { fail(new Error('no model: install one in Ollama (ollama pull <name>) and choose it in the "model" widget')); return; }
        }
        const model = modelIn || this.properties.model;
        this._activeModel = model;

        // immagini: solo ai modelli con la capacità "vision" (se Ollama non riporta le capacità, si prova)
        let b64 = [];
        if (images.length) {
            try {
                const info = await svc.show(model).catch(() => null);
                if (info?.capabilities?.length && !info.capabilities.includes('vision')) {
                    throw new Error(`the model ${model} does not accept images (no "vision" capability): choose a vision model, e.g. gemma3, llava, qwen2.5vl`);
                }
                b64 = images.map(imageToBase64);
            } catch (err) { fail(err); return; }
            if (seq !== this._seq) return;
        }

        const content = context ? `${prompt}\n\n---\nAttached documents:\n\n${context}` : prompt;
        const user = { role: 'user', content };
        this._trim();
        const messages = [];
        if (system) messages.push({ role: 'system', content: system });
        messages.push(...this._history, b64.length ? { ...user, images: b64 } : user);
        // in memoria le immagini restano solo come nota (pesano troppo per rimandarle a ogni domanda)
        if (b64.length) user.content += `\n\n[${b64.length} ${b64.length === 1 ? 'image' : 'images'} attached to this question]`;

        const numCtx = Math.max(0, Math.round(Number(this.properties.num_ctx) || 0));
        const estTokens = Math.round(messages.reduce((a, m) => a + m.content.length, 0) / 4);
        const ctxWarn = estTokens > (numCtx || 4096) ? ` · ~${estTokens} tokens: may exceed the context, raise num_ctx` : '';

        fleReportStatus(this, `waiting for ${model}… (the first use of the model can take time)${ctxWarn}`, true);
        this._setOut('partial', '');
        this._setOut('thinking', '');
        this._setOut('data', null);
        this.setDirtyCanvas(true, false);
        // streaming: "partial" aggiornato a ogni pezzo, "chunk" al più ogni CHUNK_MS
        let lastChunk = 0, pendingChunk = null;
        const emitChunk = () => {
            pendingChunk = null;
            if (seq !== this._seq) return;
            lastChunk = Date.now();
            const ci = this.findOutputSlot('chunk');
            if (ci !== -1) this.triggerSlot(ci);
        };
        const onChunk = (sofar) => {
            if (seq !== this._seq) return;
            fleReportStatus(this, `generating… ${sofar.length} characters`);
            this._setOut('partial', sofar);
            this.setDirtyCanvas(true, false);
            if (pendingChunk) return;
            const wait = CHUNK_MS - (Date.now() - lastChunk);
            if (wait <= 0) emitChunk(); else pendingChunk = setTimeout(emitChunk, wait);
        };
        const onThinking = (sofar) => {
            if (seq !== this._seq) return;
            fleReportStatus(this, `thinking… ${sofar.length} characters`);
            this._setOut('thinking', sofar);
            this.setDirtyCanvas(true, false);
        };
        let text, stats = null;
        try {
            const think = await this._thinkFor(svc, model, thinkMode);
            if (seq !== this._seq) return;
            text = await svc.chat({ model, messages, temperature: Number(this.properties.temperature), numCtx, think, format, signal: abort.signal, onChunk, onThinking, onStats: (st) => { stats = st; } });
        } catch (err) {
            if (err?.name === 'AbortError') return;   // interrotta da un nuovo trigger o da reset
            fail(err);
            return;
        }
        if (seq !== this._seq) return;
        if (pendingChunk) { clearTimeout(pendingChunk); emitChunk(); }   // ultimo pezzo, prima di done
        this._abort = null;
        // con "format": la risposta deve essere JSON completo (se è troncata non lo è)
        let data = null;
        if (format) {
            text = stripEndTokens(text);
            try { data = JSON.parse(text); }
            catch {
                const found = extractJson(text);
                if (found) { data = found.data; text = found.text; }
            }
            if (data == null) {
                this._setOut('response', text);   // resta leggibile: il flow può mostrarla per correggerla a mano
                fail(new Error(stats?.done_reason === 'length' && !text.trim()
                    ? `the reasoning used up the whole context (${stats.tokens} tokens) before the response: raise num_ctx, or choose a lower level of think (off = no reasoning)`
                    : stats?.done_reason === 'length'
                    ? `response cut off after ${stats.tokens} tokens: raise num_ctx${thinkMode === 'off' ? '' : ', or set think to off'}`
                    : `the response is not valid JSON (${text.length} characters): the model may have ignored the format, or stopped too early`));
                return;
            }
        }
        this._history.push(user, { role: 'assistant', content: text });
        this._trim();
        fleReportStatus(this, this._turnsText(), true);
        this._setOut('response', text);
        this._setOut('data', data);
        this._setOut('partial', text);
        this._setOut('duration_s', stats?.duration_s ?? null);
        this._setOut('tokens_per_s', stats?.tokens_per_s ?? null);
        this._setOut('history', this._history.map(m => ({ ...m })));
        this.setDirtyCanvas(true, false);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    OllamaChat.prototype.onRemoved = function () { this._abort?.abort(); this._seq++; };
    OllamaChat.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Ollama/Chat', OllamaChat);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Transform (2026-12-11) — un dato + un'istruzione → testo o oggetto strutturato
    // Senza memoria: ogni trigger è una trasformazione a sé. Passa dal Context Service, quindi
    // funziona sia con il server AI della piattaforma (proxy) sia con Ollama locale (direct).
    // ─────────────────────────────────────────────────────────────────────────
    const TRANSFORM_SYSTEM = 'You transform the input following the instruction. Reply ONLY with the result: no introduction, no explanation, no comments. Keep the language of the input unless the instruction says otherwise.';
    function AiTransform() {
        this.addProperty('service',     'ollama', 'string');
        this.addProperty('model',       '',       'string');
        this.addProperty('instruction', '',       'string');
        this.addProperty('schema',      '',       'string');
        this.addProperty('temperature', 0.2,      'number');
        this.addProperty('num_ctx',     0,        'number');
        this.addWidget('text',   'service',     'ollama', v => { this.properties.service = String(v ?? '').trim(); }, { property: 'service' });
        this.addWidget('combo',  'model',       '',       v => { this.properties.model = v; }, { values: () => this._modelValues(), property: 'model' });
        this.addWidget('text',   'instruction', '',       v => { this.properties.instruction = String(v ?? ''); }, { property: 'instruction' });
        this.addWidget('text',   'schema',      '',       v => { this.properties.schema = String(v ?? '').trim(); this._schemaErr = ''; this.setDirtyCanvas(true, false); }, { property: 'schema' });
        this.addWidget('number', 'temperature', 0.2,      v => { this.properties.temperature = v; }, { min: 0, max: 2, step: 0.1, precision: 2, property: 'temperature' });
        this.addWidget('number', 'num_ctx',     0,        v => { this.properties.num_ctx = Math.max(0, Math.round(v)); }, { min: 0, max: 262144, step: 20480, precision: 0, property: 'num_ctx' });
        this.addInput('trigger',     LG.ACTION);
        this.addInput('text',        'string');
        this.addInput('data',        'object');
        this.addInput('instruction', 'string');
        this.addOutput('done',   LG.EVENT);
        this.addOutput('text',   'string');
        this.addOutput('result', 'object');
        this._models = [];
        this._status = '';
        this._seq = 0;
        this._abort = null;
        this.color   = '#1e3a5f';   // famiglia Calcolo
        this.bgcolor = '#1e40af';
        this.size    = [300, 216];
    }
    AiTransform.error_output = true;
    AiTransform.title = 'AI Transform';
    AiTransform.desc  = 'Applies an instruction in natural language to a text and/or a data object (summarize, translate, extract fields, normalize…) with a language model, and returns text or, with a schema, a structured object. No memory: every trigger is an independent transformation. Works with any Context Service of type ollama (proxy = platform AI server, direct = your Ollama)';
    AiTransform.portHelp = {
        inputs: {
            trigger:     'event — runs the transformation (a new trigger cancels the one still running)',
            text:        'string — text to transform (optional if data is connected)',
            data:        'object — data to transform, given to the model as JSON (optional if text is connected; both can be used)',
            instruction: 'string — instruction; if connected and not empty it replaces the widget',
        },
        outputs: {
            done:   'event — result ready',
            text:   'string — the answer as text (with a schema: the JSON text)',
            result: 'object — the answer as an object, only with a schema (null otherwise)',
            error:  'event — service not available, invalid schema, or answer not matching the schema. Port hidden by default: right click → Show error',
        },
        properties: {
            service:     'name of the Context Service (type ollama, mode proxy or direct)',
            model:       'model; the menu lists those of the service',
            instruction: 'what to do, e.g. "Summarize in two lines", "Translate into English", "Extract places and dates"',
            schema:      'optional JSON schema of the result, e.g. {"type":"object","properties":{"places":{"type":"array","items":{"type":"string"}}},"required":["places"]}: the model is forced to answer in that form and the node checks the required fields',
            temperature: '0 = always the same answer · higher = more varied (default 0.2, good for transformations)',
            num_ctx:     'context in tokens (0 = service default); raise it for long texts',
        },
    };
    // menu dei modelli: stesse funzioni di Ollama Chat
    AiTransform.prototype._modelValues  = OllamaChat.prototype._modelValues;
    AiTransform.prototype._refreshModels = OllamaChat.prototype._refreshModels;
    AiTransform.prototype._thinkFor     = OllamaChat.prototype._thinkFor;
    AiTransform.prototype.onAction = async function () {
        const seq = ++this._seq;
        this._abort?.abort();
        const ac = this._abort = new AbortController();
        this.clearError?.();
        const fail = (err) => {
            if (seq !== this._seq || err?.name === 'AbortError') return;
            fleReportStatus(this, '', true);
            this.triggerError?.(err instanceof Error ? err : new Error(String(err)));
        };
        const inp = (n) => { const i = this.findInputSlot(n); return i === -1 ? undefined : this.getInputData(i); };
        const text = inp('text');
        const data = inp('data');
        const instruction = String(inp('instruction') ?? '').trim() || String(this.properties.instruction ?? '').trim();
        if (!instruction) { fail(new Error('no instruction: write it in the widget or connect the input')); return; }
        const hasText = typeof text === 'string' && text.trim() !== '';
        const hasData = data != null && typeof data === 'object';
        if (!hasText && !hasData) { fail(new Error('nothing to transform: connect text and/or data')); return; }

        let schema = null;
        if (this.properties.schema) {
            try { schema = JSON.parse(this.properties.schema); }
            catch { fail(new Error('the schema is not valid JSON')); return; }
            if (!schema || typeof schema !== 'object' || Array.isArray(schema)) { fail(new Error('the schema must be a JSON object')); return; }
        }

        let svc;
        try { svc = await fleUseService(this, this.properties.service, 'ollama'); }
        catch (err) { fail(err); return; }
        if (seq !== this._seq) return;
        if (!this.properties.model) {
            await this._refreshModels();
            if (seq !== this._seq) return;
            if (!this.properties.model) { fail(new Error('no model: choose it in the "model" widget')); return; }
        }
        const model = this.properties.model;
        const think = await this._thinkFor(svc, model, 'off');   // trasformazioni: niente ragionamento
        if (seq !== this._seq) return;

        const parts = [`Instruction:\n${instruction}`];
        if (hasText) parts.push(`Input text:\n${text}`);
        if (hasData) {
            let json;
            try { json = JSON.stringify(data, null, 2); } catch { fail(new Error('data cannot be converted to JSON')); return; }
            parts.push(`Input data (JSON):\n${json}`);
        }
        if (schema) parts.push('Answer with JSON matching the given schema.');
        const messages = [{ role: 'system', content: TRANSFORM_SYSTEM }, { role: 'user', content: parts.join('\n\n') }];

        fleReportStatus(this, `transforming with ${model}…`, true);
        const out = (n, v) => { const i = this.findOutputSlot(n); if (i !== -1) this.setOutputData(i, v); };
        let answer;
        try {
            answer = await svc.chat({
                model, messages, think, format: schema || undefined, signal: ac.signal,
                temperature: Number(this.properties.temperature),
                numCtx: Math.max(0, Math.round(Number(this.properties.num_ctx) || 0)),
            });
        } catch (err) { fail(err); return; }
        if (seq !== this._seq) return;
        answer = String(answer ?? '').trim();

        let result = null;
        if (schema) {
            try { result = JSON.parse(answer); }
            catch { out('text', answer); fail(new Error('the answer is not valid JSON')); return; }
            const missing = (Array.isArray(schema.required) ? schema.required : [])
                .filter(k => !result || typeof result !== 'object' || !(k in result));
            if (missing.length) { out('text', answer); fail(new Error(`the answer lacks required fields: ${missing.join(', ')}`)); return; }
        }
        out('text', answer);
        out('result', result);
        fleReportStatus(this, `done — ${answer.length} characters`, true);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    AiTransform.prototype.onRemoved = function () { this._abort?.abort(); this._seq++; };
    AiTransform.prototype.onStop = function () { this._abort?.abort(); this._seq++; };
    AiTransform.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Transform', AiTransform);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Ollama/Status — versione, modelli caricati in memoria, VRAM occupata
    // ─────────────────────────────────────────────────────────────────────────
    const GB = (b) => (b == null ? null : Math.round(b / 1e8) / 10);
    function OllamaStatus() {
        this.addProperty('service', 'ollama', 'string');
        this.addWidget('text', 'service', 'ollama', v => { this.properties.service = String(v ?? '').trim(); }, { property: 'service' });
        this.addInput('trigger', LG.ACTION);
        this.addOutput('done',         LG.EVENT);
        this.addOutput('server',       'string');
        this.addOutput('vram_used_gb', 'number');
        this.addOutput('loaded',       'string');
        this.addOutput('models',       'array');
        this.addOutput('installed',    'array');
        this.addOutput('address',      'string');
        this._status = '';
        this.color   = '#1a2a4a';   // famiglia Get
        this.bgcolor = '#1e3a5f';
        this.size    = [250, 150];
    }
    OllamaStatus.error_output = true;
    OllamaStatus.title = 'Ollama Status';
    OllamaStatus.desc  = 'On trigger reads the state of the Ollama server: version and address, models loaded in memory, VRAM they use and GPU share. Ollama reports neither a job queue nor the GPU name';
    OllamaStatus.portHelp = {
        inputs: { trigger: 'event — reads the state (e.g. from the done of Context Service on opening and from the done of Ollama Chat after every response)' },
        outputs: {
            done:         'event — state read',
            server:       'text — program, version and address, e.g. "Ollama 0.12.3 · localhost:11434" (address as written in Context Service)',
            vram_used_gb: 'number — VRAM used by the loaded models, in GB (0 if no model is in memory)',
            loaded:       'text — models in memory, with size and split between graphics card memory and RAM, e.g. "gemma3:12b · 9.1 GB · 76% in VRAM, 24% in RAM" (the RAM part is processed by the CPU, slower). It is NOT the GPU load. If memory is empty: "none (Ollama loads the model at the first question)" — Ollama unloads models after about 5 minutes of inactivity',
            installed:    'array of texts — models installed in Ollama (for a choice menu: DOM Set Options)',
            address:      'text — only the address, e.g. "localhost:11434" (as written in Context Service); set also when Ollama does not answer, before error (e.g. next to a connection light in the page)',
            models:       'array of { name, size_gb, vram_gb, gpu_pct, expires } — details of the loaded models; expires = when Ollama will unload them from memory',
            error:        'event — missing service or Ollama not reachable. Port hidden by default: right click → Show error',
        },
        properties: { service: 'name of a ReseArch/Context/Service node of type ollama' },
    };
    OllamaStatus.prototype.onAction = async function () {
        this.clearError?.();
        let svc, version, running, installed, host = '';
        try {
            svc = await fleUseService(this, this.properties.service, 'ollama');
            host = svc.url;
            try { host = new URL(svc.url).host; } catch { /* resta l'url */ }
            this.setOutputData(this.findOutputSlot('address'), host);   // anche se il server non risponde
            [version, running, installed] = await Promise.all([svc.version(), svc.running(), svc.listModels().catch(() => [])]);
        } catch (err) { this._status = ''; this.triggerError?.(err); return; }
        const models = running.map(m => ({
            name:    m.name || m.model,
            size_gb: GB(m.size),
            vram_gb: GB(m.size_vram),
            gpu_pct: m.size ? Math.round((m.size_vram || 0) / m.size * 100) : null,
            expires: m.expires_at || null,
        }));
        const vram = Math.round(running.reduce((a, m) => a + (m.size_vram || 0), 0) / 1e8) / 10;
        const where = (m) => m.gpu_pct == null ? '' : m.gpu_pct >= 100 ? ' · all in VRAM' : m.gpu_pct <= 0 ? ' · all in RAM (CPU)' : ` · ${m.gpu_pct}% in VRAM, ${100 - m.gpu_pct}% in RAM`;
        const loaded = models.length
            ? models.map(m => `${m.name}${m.size_gb != null ? ` · ${m.size_gb} GB` : ''}${where(m)}`).join(' | ')
            : 'none (Ollama loads the model at the first question)';
        const out = (n, v) => this.setOutputData(this.findOutputSlot(n), v);
        out('server', `Ollama ${version} · ${host}`);
        out('vram_used_gb', vram);
        out('loaded', loaded);
        out('models', models);
        out('installed', installed);
        this._status = `${models.length} ${models.length === 1 ? 'model' : 'models'} in memory · VRAM ${vram} GB`;
        this.setDirtyCanvas(true, false);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    OllamaStatus.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Ollama/Status', OllamaStatus);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Ollama/Model Info (2026-10-15) — capacità e contesto di un modello (/api/show)
    // ─────────────────────────────────────────────────────────────────────────
    const INFO_OPT_OUTPUTS = [['think_values', 'array']];
    function OllamaModelInfo() {
        this.addProperty('service', 'ollama', 'string');
        this.addProperty('model',   '',       'string');
        this.addWidget('text', 'service', 'ollama', v => { this.properties.service = String(v ?? '').trim(); }, { property: 'service' });
        this.addWidget('text', 'model',   '',       v => { this.properties.model = String(v ?? '').trim(); }, { property: 'model' });
        this.addInput('trigger', LG.ACTION);
        this.addInput('model',   'string');
        this.addOutput('done',           LG.EVENT);
        this.addOutput('summary',        'string');
        this.addOutput('capabilities',   'array');
        this.addOutput('vision',         'boolean');
        this.addOutput('context_length', 'number');
        this.addOutput('parameters',     'string');
        this.addOutput('family',         'string');
        this._status = '';
        this.color   = '#1a2a4a';   // famiglia Get
        this.bgcolor = '#1e3a5f';
        this.size    = [250, 190];
    }
    OllamaModelInfo.error_output = true;
    OllamaModelInfo.title = 'Ollama Model Info';
    OllamaModelInfo.desc  = 'On trigger reads what a model can do: capabilities (text, images, tools…), maximum context, size and family. Useful to show it in the page or to send images only to vision models';
    OllamaModelInfo.portHelp = {
        inputs: {
            trigger: 'event — reads the model information',
            model:   'text — model name (e.g. from the menu of the page via DOM Get Value); when connected and not empty it overrides the widget',
        },
        outputs: {
            done:           'event — information read',
            summary:        'text — one line, e.g. "gemma3:12b · 12.2B · Q4_K_M · context 131072 · completion, vision"',
            capabilities:   'array of texts — e.g. ["completion", "vision"]: completion = writes text, vision = accepts images, tools = calls functions, thinking = reasons before answering, embedding = only vectors. Empty with Ollama versions that do not report them',
            vision:         'boolean — true if the model accepts images; also true when Ollama does not report the capabilities (old versions): then Ollama Chat simply tries',
            context_length: 'number — maximum context of the model in tokens (the num_ctx of Ollama Chat can go up to this value); null if unknown',
            parameters:     'text — size of the model, e.g. "12.2B" (billions of parameters)',
            family:         'text — model family, e.g. "gemma3"',
            think_values:   'array of texts — values accepted by "think" of Ollama Chat with this model, e.g. ["default", "off", "low", "medium", "xhigh"]; only ["default"] if it does not reason. For a menu of the page: DOM Set Options (optional: right click → Outputs)',
            error:          'event — missing service, Ollama not reachable, model not installed. Port hidden by default: right click → Show error',
        },
        properties: {
            service: 'name of a ReseArch/Context/Service node of type ollama',
            model:   'model name, used when the "model" input is not connected',
        },
    };
    OllamaModelInfo.prototype.onGetOutputs = function () {
        return INFO_OPT_OUTPUTS.filter(([n]) => this.findOutputSlot(n) === -1).map(([n, t]) => [n, t, { removable: true }]);
    };
    OllamaModelInfo.prototype.onConfigure = function () {
        for (const o of this.outputs ?? []) if (INFO_OPT_OUTPUTS.some(([n]) => n === o.name)) o.removable = true;
    };
    OllamaModelInfo.prototype.onAction = async function () {
        this.clearError?.();
        const mi = this.findInputSlot('model');
        const model = String((mi !== -1 ? this.getInputData(mi) : null) ?? '').trim() || this.properties.model;
        let info;
        try {
            if (!model) throw new Error('no model: connect "model" or write it in the widget');
            const svc = await fleUseService(this, this.properties.service, 'ollama');
            info = await svc.show(model);
        } catch (err) { this._status = ''; this.triggerError?.(err); return; }
        const caps = info.capabilities;
        const summary = [model, info.parameters, info.quantization,
            info.context_length ? `context ${info.context_length}` : '', caps.length ? caps.join(', ') : 'capabilities not reported'].filter(Boolean).join(' · ');
        const out = (n, v) => this.setOutputData(this.findOutputSlot(n), v);
        out('summary', summary);
        out('capabilities', caps);
        out('vision', !caps.length || caps.includes('vision'));   // capacità non riportate: si prova, come Ollama Chat
        out('context_length', info.context_length);
        out('parameters', info.parameters);
        out('family', info.family);
        if (this.findOutputSlot('think_values') !== -1) out('think_values', thinkValues(info));
        this._status = caps.length ? caps.join(', ') : 'capabilities not reported';
        this.setDirtyCanvas(true, false);
        this.triggerSlot(this.findOutputSlot('done'));
    };
    OllamaModelInfo.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Ollama/Model Info', OllamaModelInfo);
}
