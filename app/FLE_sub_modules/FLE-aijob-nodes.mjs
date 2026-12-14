// app/FLE_sub_modules/FLE-aijob-nodes.mjs
// Lavori sul server AI condiviso della piattaforma (2026-12-11) — _doc/arch-server-ai-spark.md
//
//   AI/Job/Submit  — mette un lavoro nella coda (classe batch o realtime) → job_id
//   AI/Job/Status  — segue uno o più lavori finché finiscono → risultato/i; poi ne fa
//                    cancellare il contenuto dal server (forget, se attivo)
//   AI/Job/Servers — macchine attive e modelli che offrono (per classe)
//   AI/Job/Cancel  — annulla un lavoro in coda o in corso
//   AI/Help/Ask    — aiuto sulla piattaforma: domanda → risposta dalle guide + fonti (api/ai_help.php)
//   AI/Help/Rebuild— (admin) ricostruisce l'indice delle guide
//
// A differenza di AI/Ollama/Chat (risposta subito, in streaming) questi nodi servono per i lavori
// lunghi o numerosi: il lavoro resta nella coda anche se la pagina si chiude, e il risultato dei
// lavori batch resta sul server 7 giorni (realtime: 10 minuti). Serve l'abilitazione «Server AI».
// Regole dei nodi: _doc/guide-fle-regole-nodi.md

import { aiUploadFlowImage } from "./FLE-comfyui-client.mjs";

const API = 'api/ai_jobs.php';
const KINDS = ['chat', 'generate', 'embed', 'comfy'];   // comfy: flusso ComfyUI del catalogo (§15)
const CLASSES = ['batch', 'realtime'];
const FINAL = ['done', 'error', 'cancelled', 'gone'];

async function aiApi(action, body, query = '') {
    const init = body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {};
    let res;
    try { res = await fetch(`${API}?action=${action}${query}`, { cache: 'no-store', credentials: 'same-origin', ...init }); }
    catch { throw new Error('ReseArch AI server not reachable'); }
    const j = await res.json().catch(() => null);
    if (!j?.success) throw new Error(j?.error || `AI server: HTTP ${res.status}`);
    return j.data;
}

const HELP_API = 'api/ai_help.php', STREAM = 'api/stream/ai_job.php';

async function helpApi(action, body) {
    const init = body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {};
    let res;
    try { res = await fetch(`${HELP_API}?action=${action}`, { cache: 'no-store', credentials: 'same-origin', ...init }); }
    catch { throw new Error('ReseArch AI server not reachable'); }
    const j = await res.json().catch(() => null);
    if (!j?.success) throw new Error(j?.error || `AI help: HTTP ${res.status}`);
    return j.data;
}

/** Legge in streaming la risposta di un lavoro (api/stream/ai_job.php); onText(testoFinora). */
async function streamJob(id, { signal, onText } = {}) {
    let text = '', o = 0, ot = 0;
    for (;;) {
        const res = await fetch(`${STREAM}?id=${id}&o=${o}&ot=${ot}`, { cache: 'no-store', credentials: 'same-origin', signal });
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
                if (ev.t === 'text') { text += ev.d; onText?.(text); }
                else if (ev.t === 'think') { ot += ev.d.length ? new TextEncoder().encode(ev.d).length : 0; }
                else if (ev.t === 'reconnect') { o = ev.o; ot = ev.ot; again = true; }
                else if (ev.t === 'end') {
                    reader.cancel().catch(() => {});
                    if (ev.status === 'done') return { text, result: ev.result };
                    if (ev.status === 'cancelled') throw new DOMException('Aborted', 'AbortError');
                    throw new Error('AI server: ' + (ev.message || ev.status));
                }
            }
            if (done) break;
        }
        if (!again) throw new Error('AI server: stream interrupted');
    }
}

/** Testo leggibile del risultato di un lavoro (chat → message.content, generate → response). */
function resultText(r) {
    if (!r || typeof r !== 'object') return '';
    if (typeof r.message?.content === 'string') return r.message.content;
    if (typeof r.response === 'string') return r.response;
    return '';
}

function drawText(node, ctx2d, text) {
    if (!text || node.research_error || node.flags.collapsed) return;
    ctx2d.save();
    ctx2d.font = '9px monospace';
    ctx2d.fillStyle = 'rgba(255,255,255,0.45)';
    ctx2d.fillText(String(text).slice(0, 60), 6, node.size[1] - 6);
    ctx2d.restore();
}

export function registerAiJobNodes(LG) {
    if (!LG) return;

    // ─────────────────────────────────────────────────────────────────────────
    // AI/Job/Submit
    // ─────────────────────────────────────────────────────────────────────────
    function JobSubmit() {
        this.addProperty('kind',  'chat',  'string');
        this.addProperty('class', 'batch', 'string');
        this.addProperty('model', '',      'string');
        this.addWidget('combo', 'kind',  'chat',  v => { this.properties.kind = v; },  { values: KINDS, property: 'kind' });
        this.addWidget('combo', 'class', 'batch', v => { this.properties.class = v; }, { values: CLASSES, property: 'class' });
        this.addWidget('text',  'model', '',      v => { this.properties.model = String(v ?? '').trim(); }, { property: 'model' });
        this.addInput('trigger', LG.ACTION);
        this.addInput('params',  'object');
        this.addInput('model',   'string');
        this.addOutput('done',   LG.EVENT);
        this.addOutput('job_id', 'number');
        this._status = '';
        this.color   = '#1e3a5f';   // famiglia Calcolo
        this.bgcolor = '#1e40af';
        this.size    = [260, 130];
    }
    JobSubmit.error_output = true;
    JobSubmit.title = 'AI Job Submit';
    JobSubmit.desc  = 'Puts a job in the queue of the platform AI server (requires the "AI server" permission). batch: long or numerous jobs, run by the machines of the batch class, result kept 7 days; realtime: short jobs. Follow it with AI Job Status';
    JobSubmit.portHelp = {
        inputs: {
            trigger: 'event — submits one job (for a list: one trigger per element, e.g. with a loop node)',
            params:  'object — parameters of the job. chat: {messages:[{role, content}], think?, format?, options?} · generate: {prompt, system?, images?, think?, format?, options?} · embed: {input: text or array of texts} · comfy: {flow: name in the catalog (AI tools → ComfyUI flows), values: {key: text, number or image}} (images are sent first; result.outputs.<key> has value, or url of the file kept 7 days)',
            model:   'string — model name; if connected and not empty it replaces the widget (comfy: not needed, it is the flow)',
        },
        outputs: {
            done:   'event — job queued',
            job_id: 'number — number of the job, for AI Job Status and AI Job Cancel',
            error:  'event — not queued (no permission, no active AI server for class and model, too many jobs). Port hidden by default: right click → Show error',
        },
        properties: {
            kind:  'type of job: chat · generate · embed · comfy (ComfyUI flow of the ReseArch catalog)',
            class: 'batch (long jobs, may wait in queue, result kept 7 days) · realtime (short jobs, result kept 10 minutes)',
            model: 'model name as listed by the AI server (e.g. from AI Ollama Status with a proxy Service)',
        },
    };
    JobSubmit.prototype.onAction = async function () {
        this.clearError?.();
        const mi = this.findInputSlot('model');
        const model = (mi !== -1 ? String(this.getInputData(mi) ?? '').trim() : '') || this.properties.model;
        const params = this.getInputData(this.findInputSlot('params'));
        const fail = (msg) => { this._status = ''; this.setDirtyCanvas(true, false); this.triggerError?.(new Error(msg)); };
        if (!params || typeof params !== 'object' || Array.isArray(params)) { fail('params must be an object'); return; }
        const kind = this.properties.kind;
        let send = params, mdl = model;
        this._status = 'submitting…';
        this.setDirtyCanvas(true, false);
        try {
            if (kind === 'comfy') {
                // flusso del catalogo: le immagini fra i valori si caricano prima (file_id), il resto va com'è
                const flow = String(params.flow ?? '').trim();
                if (!flow) throw new Error('params.flow: name of the ComfyUI flow (AI tools → ComfyUI flows)');
                const values = {}, files = {};
                for (const [k, v] of Object.entries(params.values ?? {})) {
                    const isImg = v && typeof v === 'object' && (v.naturalWidth || v.videoWidth || (v.width && v.getContext));
                    if (isImg) { this._status = `sending image "${k}"…`; this.setDirtyCanvas(true, false); files[k] = await aiUploadFlowImage(v, k); }
                    else values[k] = v;
                }
                send = { flow, values, files };
                mdl = 'comfy:' + flow;
            } else if (!model) { throw new Error('no model: set the "model" widget or input'); }
            const { job_id } = await aiApi('submit', { class: this.properties.class, kind, model: mdl, params: send });
            this._status = `job ${job_id} queued (${this.properties.class})`;
            this.setOutputData(this.findOutputSlot('job_id'), job_id);
            this.setDirtyCanvas(true, false);
            this.triggerSlot(this.findOutputSlot('done'));
        } catch (err) { fail(err?.message || String(err)); }
    };
    JobSubmit.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Job/Submit', JobSubmit);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Job/Status
    // ─────────────────────────────────────────────────────────────────────────
    function JobStatus() {
        this.addProperty('poll_s', 3,    'number');
        this.addProperty('forget', true, 'boolean');
        this.addWidget('number', 'poll_s', 3, v => { this.properties.poll_s = Math.max(1, Number(v) || 3); }, { min: 1, max: 600, step: 10, precision: 0, property: 'poll_s' });
        this.addWidget('toggle', 'forget', true, v => { this.properties.forget = !!v; }, { property: 'forget' });
        this.addInput('trigger', LG.ACTION);
        this.addInput('stop',    LG.ACTION);
        this.addInput('job_id',  'number');
        this.addInput('job_ids', 'array');
        this.addOutput('done',     LG.EVENT);
        this.addOutput('change',   LG.EVENT);
        this.addOutput('result',   'object');
        this.addOutput('text',     'string');
        this.addOutput('results',  'array');
        this.addOutput('texts',    'array');
        this.addOutput('status',   'string');
        this.addOutput('progress', 'number');
        this.addOutput('jobs',     'array');
        this._status = '';
        this._timer = null;
        this.color   = '#1a2a4a';   // famiglia Get
        this.bgcolor = '#1e3a5f';
        this.size    = [260, 230];
    }
    JobStatus.error_output = true;
    JobStatus.title = 'AI Job Status';
    JobStatus.desc  = 'Follows one job (job_id) or many (job_ids) on the platform AI server until they end, and gives their results. The jobs stay in the queue even if the page is closed: trigger again with the same numbers to resume';
    JobStatus.portHelp = {
        inputs: {
            trigger: 'event — starts following the jobs of job_ids (if connected and not empty) or job_id',
            stop:    'event — stops following (the jobs go on on the server)',
            job_id:  'number — one job (from AI Job Submit)',
            job_ids: 'array — many jobs (numbers, e.g. collected from AI Job Submit in a loop); has priority over job_id',
        },
        outputs: {
            done:     'event — all the jobs have ended (done, error or cancelled)',
            change:   'event — status, worker or progress of a job has changed',
            result:   'object — result of the job (job_id): chat {message:{content, thinking?}, stats} · generate {response, stats} · embed {embeddings}',
            text:     'string — text of the answer (job_id; chat and generate)',
            results:  'array — results of job_ids, same order (null for jobs not done)',
            texts:    'array — texts of the answers of job_ids, same order ("" for jobs not done)',
            status:   'string — summary, e.g. "3 done, 1 running, 6 queued"',
            progress: 'number — share of ended jobs, 0-100',
            jobs:     'array — per job: {job_id, status, worker, progress, message, model, created_at, started_at, finished_at}',
            error:    'event — the server cannot be read, or some job ended with error (see jobs). Port hidden by default: right click → Show error',
        },
        properties: {
            poll_s: 'seconds between two readings of the queue (1-600; for long batch jobs 10-60 is enough)',
            forget: 'on: once the results have been given, the server deletes question and answer at once (privacy); off: they stay until the automatic deletion (batch 7 days, realtime 10 minutes)',
        },
    };
    JobStatus.prototype._stop = function () { clearTimeout(this._timer); this._timer = null; };
    JobStatus.prototype.onAction = function (name) {
        if (name === 'stop') { this._stop(); this._seq = (this._seq || 0) + 1; this._status = 'stopped'; this.setDirtyCanvas(true, false); return; }
        const many = this.getInputData(this.findInputSlot('job_ids'));
        const one  = this.getInputData(this.findInputSlot('job_id'));
        const list = Array.isArray(many) && many.length;
        const ids = (list ? many : [one]).map(v => Math.round(Number(v))).filter(v => v > 0);
        this._stop();
        this.clearError?.();
        if (!ids.length) { this.triggerError?.(new Error('no job: connect job_id or job_ids')); return; }
        this._ids = ids;
        this._many = !!list;
        this._sig = '';
        const seq = (this._seq = (this._seq || 0) + 1);
        this._poll(seq);
    };
    JobStatus.prototype._poll = async function (seq) {
        let jobs;
        try { jobs = await aiApi('statuses', null, '&ids=' + this._ids.join(',')); }
        catch (err) {
            if (seq !== this._seq) return;
            this._status = '';
            this.triggerError?.(err);
            this._timer = setTimeout(() => this._poll(seq), Math.max(1, this.properties.poll_s) * 1000 * 2);
            return;
        }
        if (seq !== this._seq) return;
        const count = {};
        for (const j of jobs) count[j.status] = (count[j.status] || 0) + 1;
        const ended = jobs.filter(j => FINAL.includes(j.status)).length;
        const progress = jobs.length ? Math.round(ended / jobs.length * 100) : 0;
        const summary = Object.entries(count).map(([k, n]) => `${n} ${k}`).join(', ');
        const out = (n, v) => { const i = this.findOutputSlot(n); if (i !== -1) this.setOutputData(i, v); };
        const brief = jobs.map(j => ({ job_id: j.job_id, status: j.status, worker: j.worker ?? null, progress: Number(j.progress) || 0,
                                       message: j.message ?? '', model: j.model ?? '', created_at: j.created_at ?? null,
                                       started_at: j.started_at ?? null, finished_at: j.finished_at ?? null }));
        out('status', summary);
        out('progress', progress);
        out('jobs', brief);
        const sig = brief.map(j => `${j.job_id}:${j.status}:${j.worker}:${j.progress}`).join('|');
        if (sig !== this._sig) {
            this._sig = sig;
            this._status = (this._many ? '' : `job ${this._ids[0]}: `) + summary;
            this.setDirtyCanvas(true, false);
            this.triggerSlot(this.findOutputSlot('change'));
        }
        if (ended < jobs.length) {
            this._timer = setTimeout(() => this._poll(seq), Math.max(1, this.properties.poll_s) * 1000);
            return;
        }
        // tutti conclusi: risultati, poi (forget) cancellazione del contenuto sul server
        const results = jobs.map(j => j.status === 'done' ? (j.result ?? null) : null);
        const texts = jobs.map((j, k) => j.status === 'done' ? (resultText(results[k]) || String(j.text ?? '')) : '');
        out('result', this._many ? null : results[0]);
        out('text', this._many ? '' : texts[0]);
        out('results', this._many ? results : null);
        out('texts', this._many ? texts : null);
        this.triggerSlot(this.findOutputSlot('done'));
        const failed = jobs.filter(j => j.status === 'error');
        if (failed.length) this.triggerError?.(new Error(`${failed.length} ${failed.length === 1 ? 'job' : 'jobs'} with error: ${failed[0].message || 'error'}`));
        if (this.properties.forget) aiApi('forget', { ids: this._ids }).catch(() => {});
    };
    JobStatus.prototype.onStop = function () { this._stop(); };
    JobStatus.prototype.onRemoved = function () { this._stop(); this._seq = (this._seq || 0) + 1; };
    JobStatus.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Job/Status', JobStatus);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Job/Servers — macchine attive del server AI e modelli che offrono
    // ─────────────────────────────────────────────────────────────────────────
    const SERVER_CLASSES = ['all', ...CLASSES];
    function JobServers() {
        this.addProperty('class', 'all', 'string');
        this.addWidget('combo', 'class', 'all', v => { this.properties.class = v; }, { values: SERVER_CLASSES, property: 'class' });
        this.addInput('trigger', LG.ACTION);
        this.addOutput('done',    LG.EVENT);
        this.addOutput('servers', 'array');
        this.addOutput('models',  'array');
        this.addOutput('names',   'array');
        this.addOutput('count',   'number');
        this._status = '';
        this.color   = '#1a2a4a';   // famiglia Get
        this.bgcolor = '#1e3a5f';
        this.size    = [240, 150];
    }
    JobServers.error_output = true;
    JobServers.title = 'AI Job Servers';
    JobServers.desc  = 'On trigger lists the machines of the platform AI server that are active now (seen in the last minute), with their classes and the models they offer';
    JobServers.portHelp = {
        inputs: {
            trigger: 'event — reads the list again',
        },
        outputs: {
            done:    'event — list read',
            servers: 'array — per machine: {worker, classes, kinds, models, ollama_version, running, last_seen_at}; running = models in memory now',
            models:  'array — per model and machine: {name, worker, classes, parameters, quantization, family, capabilities, context_length, size}',
            names:   'array — model names without repetitions, sorted (e.g. for a menu, or the model input of AI Job Submit)',
            count:   'number — active machines',
            error:   'event — the list cannot be read (no permission, server not reachable). Port hidden by default: right click → Show error',
        },
        properties: {
            class: 'all · realtime (machines for short jobs, e.g. the proxy Service) · batch (machines for long jobs)',
        },
    };
    JobServers.prototype.onAction = async function () {
        this.clearError?.();
        this._status = 'reading…';
        this.setDirtyCanvas(true, false);
        try {
            const cls = this.properties.class;
            const all = await aiApi('workers');
            const servers = (all || []).filter(w => cls === 'all' || w.classes?.includes(cls));
            const models = servers.flatMap(w => (w.models || []).map(m => ({
                name: m.name, worker: w.worker, classes: w.classes,
                parameters: m.parameters ?? '', quantization: m.quantization ?? '', family: m.family ?? '',
                capabilities: Array.isArray(m.capabilities) ? m.capabilities : [],
                context_length: m.context_length ?? null, size: m.size ?? null,
            })));
            const names = [...new Set(models.map(m => m.name).filter(Boolean))].sort();
            const out = (n, v) => this.setOutputData(this.findOutputSlot(n), v);
            out('servers', servers);
            out('models', models);
            out('names', names);
            out('count', servers.length);
            this._status = servers.length
                ? servers.map(w => `${w.worker} (${(w.models || []).length})`).join(' · ')
                : 'no active machine';
            this.setDirtyCanvas(true, false);
            this.triggerSlot(this.findOutputSlot('done'));
        } catch (err) { this._status = ''; this.triggerError?.(err); }
    };
    JobServers.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Job/Servers', JobServers);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Help/Ask — aiuto sulla piattaforma: domanda → risposta dalle guide, con le fonti
    // ─────────────────────────────────────────────────────────────────────────
    function HelpAsk() {
        this.addProperty('model', '', 'string');
        this.addWidget('text', 'model', '', v => { this.properties.model = String(v ?? '').trim(); }, { property: 'model' });
        this.addInput('trigger',  LG.ACTION);
        this.addInput('question', 'string');
        this.addOutput('done',    LG.EVENT);
        this.addOutput('chunk',   LG.EVENT);
        this.addOutput('answer',  'string');
        this.addOutput('sources', 'array');
        this._status = '';
        this._seq = 0;
        this._abort = null;
        this._chunkAt = 0;
        this.color   = '#1e3a5f';   // famiglia Calcolo
        this.bgcolor = '#1e40af';
        this.size    = [240, 110];
    }
    HelpAsk.error_output = true;
    HelpAsk.title = 'AI Help Ask';
    HelpAsk.desc  = 'Help on the platform: answers a question using only the ReseArch guides (help pages), through the platform AI server, and gives the guide sections used as sources. The answer arrives a piece at a time';
    HelpAsk.portHelp = {
        inputs: {
            trigger:  'event — asks the question (a new trigger cancels the answer still arriving)',
            question: 'string — the question, in Italian or English',
        },
        outputs: {
            done:    'event — answer complete',
            chunk:   'event — a new piece of the answer has arrived (at most a few times per second): read answer to show it growing',
            answer:  'string — the answer so far (complete at done); cites the sources as [1], [2]…',
            sources: 'array — guide sections and node cards given to the model, same numbers as in the answer: {n, title, section, file, page_key, lang, url, score}. Node cards have page_key "fle-nodes", section = node type and an empty url',
            error:   'event — no permission, index not built yet, AI server not available. Port hidden by default: right click → Show error',
        },
        properties: {
            model: 'chat model for the answer; empty = the one set on the server (cfg_ai_workers.php, help.chat_model)',
        },
    };
    HelpAsk.prototype.onAction = async function () {
        const seq = ++this._seq;
        this._abort?.abort();
        const ac = this._abort = new AbortController();
        this.clearError?.();
        const q = String(this.getInputData(this.findInputSlot('question')) ?? '').trim();
        const out = (n, v) => this.setOutputData(this.findOutputSlot(n), v);
        const fail = (err) => {
            if (seq !== this._seq || err?.name === 'AbortError') return;
            this._status = ''; this.setDirtyCanvas(true, false);
            this.triggerError?.(err instanceof Error ? err : new Error(String(err)));
        };
        if (!q) { fail(new Error('empty question')); return; }
        this._status = 'searching the guides…';
        out('answer', ''); out('sources', null);
        this.setDirtyCanvas(true, false);
        let job;
        try { job = await helpApi('ask', { question: q, model: this.properties.model }); }
        catch (err) { fail(err); return; }
        if (seq !== this._seq) { aiApi('cancel', { id: job.job_id }).catch(() => {}); return; }
        out('sources', job.sources);
        ac.signal.addEventListener('abort', () => { aiApi('cancel', { id: job.job_id }).catch(() => {}); }, { once: true });
        this._status = 'answering…';
        this.setDirtyCanvas(true, false);
        try {
            const { text } = await streamJob(job.job_id, {
                signal: ac.signal,
                onText: (t) => {
                    if (seq !== this._seq) return;
                    out('answer', t);
                    const now = Date.now();
                    if (now - this._chunkAt > 150) { this._chunkAt = now; this.triggerSlot(this.findOutputSlot('chunk')); }
                },
            });
            if (seq !== this._seq) return;
            out('answer', text);
            this._status = `done — ${job.sources.length} sources`;
            this.setDirtyCanvas(true, false);
            this.triggerSlot(this.findOutputSlot('chunk'));
            this.triggerSlot(this.findOutputSlot('done'));
        } catch (err) { fail(err); }
    };
    HelpAsk.prototype.onRemoved = function () { this._abort?.abort(); this._seq++; };
    HelpAsk.prototype.onStop = function () { this._abort?.abort(); this._seq++; };
    HelpAsk.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Help/Ask', HelpAsk);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Help/Rebuild — (amministratori) ricostruisce l'indice delle guide
    // ─────────────────────────────────────────────────────────────────────────
    // Schede dei nodi (2026-12-13): oltre alle guide help-*.html l'indice contiene una scheda per
    // ogni nodo registrato in questa pagina, con gli stessi dati del pannello Help del nodo
    // (FLE-help-panel.mjs): desc, porte con il tipo vero (dall'istanza) e testo di portHelp,
    // proprietà documentate. Così l'Assistente può dire se un'uscita si collega a un ingresso.
    // Va lanciato dall'editor dei flow, dove sono registrati i nodi di tutte le App.
    function helpTypeName(ty) {
        if (ty === LG.EVENT || ty === LG.ACTION) return 'event';
        if (ty === 0 || ty === '0' || ty === '*' || ty === '' || ty == null) return 'any';
        return String(ty);
    }
    /** Copia JSON delle proprietà (solo valori serializzabili e non enormi), o null. */
    function jsonSafe(obj) {
        if (!obj || typeof obj !== 'object') return null;
        const out = {};
        for (const [k, v] of Object.entries(obj)) {
            try {
                const s = JSON.stringify(v);
                if (s !== undefined && s.length <= 2000) out[k] = JSON.parse(s);
            } catch { /* valori circolari o non serializzabili: si saltano */ }
        }
        return out;
    }
    function collectNodeCards() {
        const cards = [];
        const reg = LG.registered_node_types || {};
        for (const [type, ctor] of Object.entries(reg)) {
            if (typeof ctor !== 'function' || type.includes('─')) continue;   // separatori del menu
            if (ctor.type && ctor.type !== type) continue;                     // stesso costruttore con un altro nome
            if (ctor.skip_list) continue;                                      // nodi nascosti dal menu
            let node = null;
            try { node = LG.createNode(type); } catch { node = null; }
            const ph = ctor.portHelp || {};
            const ports = (list, help) => (list || []).map(p => ({
                name: String(p.name ?? ''), type: helpTypeName(p.type), help: String(help?.[p.name] ?? ''),
            }));
            cards.push({
                type,
                title: String(ctor.title || node?.title || type.split('/').pop()),
                desc: String(ctor.desc || ''),
                inputs: ports(node?.inputs, ph.inputs),
                outputs: ports(node?.outputs, ph.outputs),
                properties: Object.entries(ph.properties || {}).map(([name, help]) => ({ name, help: String(help) })),
                // per il server MCP (fle_node_catalog, arch-mcp.md §6.3): valori predefiniti e widget
                defaults: jsonSafe(node?.properties),
                widgets: (node?.widgets || []).map(w => ({
                    name: String(w.name ?? ''), type: String(w.type ?? ''),
                    property: w.options?.property != null ? String(w.options.property) : '',
                    values: Array.isArray(w.options?.values) ? w.options.values.slice(0, 50).map(String) : undefined,
                })),
            });
        }
        return cards;
    }

    function HelpRebuild() {
        this.addInput('trigger', LG.ACTION);
        this.addInput('status',  LG.ACTION);
        this.addOutput('done',     LG.EVENT);
        this.addOutput('change',   LG.EVENT);
        this.addOutput('progress', 'number');
        this.addOutput('info',     'string');
        this._status = '';
        this._running = false;
        this.color   = '#1e3a5f';   // famiglia Calcolo
        this.bgcolor = '#1e40af';
        this.size    = [240, 110];
    }
    HelpRebuild.error_output = true;
    HelpRebuild.title = 'AI Help Rebuild';
    HelpRebuild.desc  = 'Administrators only: rebuilds the index used by AI Help Ask: the help guides (models with help-*.html files) and one card per flow node registered in this page (description, ports with their types, properties). Run it from the Flow Editor, where the nodes of all the Apps are registered, after changing the guides, the nodes or the embedding model. The old index stays in use until the new one is complete';
    HelpRebuild.portHelp = {
        inputs: {
            trigger: 'event — rebuilds the index (a few minutes for all the guides)',
            status:  'event — only reads the state of the index (also for non-administrators)',
        },
        outputs: {
            done:     'event — index complete (or state read)',
            change:   'event — progress',
            progress: 'number — 0-100 (100 = index ready and in use). Up to 97 while computing the vectors, then the new index is put in use and the old one deleted',
            info:     'string — phase and counts, e.g. "vectors 640/1087 · last group 24 passages in 3.1 s"; at the end pages, nodes, passages and the time of each phase',
            error:    'event — not an administrator, embedding model missing on the AI server, guides not found. Port hidden by default: right click → Show error',
        },
    };
    HelpRebuild.prototype._info = function (text, pct) {
        this._status = text;
        this.setOutputData(this.findOutputSlot('info'), text);
        if (pct != null) this.setOutputData(this.findOutputSlot('progress'), pct);
        this.setDirtyCanvas(true, false);
        this.triggerSlot(this.findOutputSlot('change'));
    };
    HelpRebuild.prototype.onAction = async function (name) {
        this.clearError?.();
        if (name === 'status') {
            try {
                const s = await helpApi('status');
                const r = s.ready;
                this._info(r ? `ready: ${r.pages} pages, ${r.chunks} passages, ${r.embed_model} (${String(r.finished_at || '').slice(0, 10)})`
                             : 'no index yet', r ? 100 : 0);
                this.triggerSlot(this.findOutputSlot('done'));
            } catch (err) { this.triggerError?.(err); }
            return;
        }
        if (this._running) return;
        this._running = true;
        try {
            this._info('reading the guides and the nodes…', 0);
            const nodes = collectNodeCards();
            const p = await helpApi('prepare', { nodes });
            // progress 0-100: vettori fino a 97, il resto è la messa in uso (finish)
            this._info(`${p.pages} pages, ${p.nodes} nodes, ${p.chunks} passages: computing vectors…`, 1);
            const t0 = performance.now();
            for (;;) {
                const st = await helpApi('step', { build_id: p.build_id });
                const doneN = st.total - st.remaining;
                const frac = st.total ? doneN / st.total : 1;
                this._info(`vectors ${doneN}/${st.total} · last group ${st.done} passages in ${(st.ms_embed / 1000).toFixed(1)} s`,
                           Math.round(1 + 96 * frac));
                if (st.remaining === 0) break;
            }
            const secVec = ((performance.now() - t0) / 1000).toFixed(0);
            this._info(`vectors done (${secVec} s): putting the new index in use, deleting the old one…`, 97);
            const f = await helpApi('finish', { build_id: p.build_id });
            this._info(`ready: ${p.pages} pages, ${p.nodes} nodes, ${p.chunks} passages · vectors ${secVec} s, `
                     + `old index (${f.deleted} passages) removed in ${(f.ms / 1000).toFixed(1)} s`, 100);
            this.triggerSlot(this.findOutputSlot('done'));
        } catch (err) {
            this._status = '';
            this.triggerError?.(err);
        } finally { this._running = false; }
    };
    HelpRebuild.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Help/Rebuild', HelpRebuild);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Job/Cancel
    // ─────────────────────────────────────────────────────────────────────────
    function JobCancel() {
        this.addInput('trigger', LG.ACTION);
        this.addInput('job_id',  'number');
        this.addInput('job_ids', 'array');
        this.addOutput('done',      LG.EVENT);
        this.addOutput('cancelled', 'number');
        this._status = '';
        this.color   = '#1e3a5f';   // famiglia Calcolo
        this.bgcolor = '#1e40af';
        this.size    = [220, 90];
    }
    JobCancel.error_output = true;
    JobCancel.title = 'AI Job Cancel';
    JobCancel.desc  = 'Cancels jobs of the platform AI server that are still queued or running (a running job stops on the machine within a second)';
    JobCancel.portHelp = {
        inputs: {
            trigger: 'event — cancels the jobs of job_ids (if connected and not empty) or job_id',
            job_id:  'number — one job',
            job_ids: 'array — many jobs (numbers)',
        },
        outputs: {
            done:      'event — request sent',
            cancelled: 'number — how many jobs were actually cancelled (already ended ones are not counted)',
            error:     'event — the server cannot be reached. Port hidden by default: right click → Show error',
        },
    };
    JobCancel.prototype.onAction = async function () {
        this.clearError?.();
        const many = this.getInputData(this.findInputSlot('job_ids'));
        const one  = this.getInputData(this.findInputSlot('job_id'));
        const ids = (Array.isArray(many) && many.length ? many : [one]).map(v => Math.round(Number(v))).filter(v => v > 0);
        if (!ids.length) { this.triggerError?.(new Error('no job: connect job_id or job_ids')); return; }
        try {
            const res = await Promise.all(ids.map(id => aiApi('cancel', { id }).catch(() => ({ cancelled: false }))));
            const n = res.filter(r => r?.cancelled).length;
            this._status = `${n} cancelled`;
            this.setOutputData(this.findOutputSlot('cancelled'), n);
            this.setDirtyCanvas(true, false);
            this.triggerSlot(this.findOutputSlot('done'));
        } catch (err) { this.triggerError?.(err); }
    };
    JobCancel.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Job/Cancel', JobCancel);
}
