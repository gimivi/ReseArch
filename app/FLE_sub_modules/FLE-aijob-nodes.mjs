// app/FLE_sub_modules/FLE-aijob-nodes.mjs
// Lavori sul server AI condiviso della piattaforma (2026-12-11) — _doc/arch-server-ai-spark.md
//
//   AI/Job/Submit  — mette un lavoro nella coda (classe batch o realtime) → job_id
//   AI/Job/Status  — segue uno o più lavori finché finiscono → risultato/i; poi ne fa
//                    cancellare il contenuto dal server (forget, se attivo)
//   AI/Job/Servers — macchine attive e modelli che offrono (per classe)
//   AI/Job/Mine    — i lavori dell'utente in coda e in esecuzione, uno per riga (2027-01-01)
//   AI/Job/Retry Failed — lotti in errore dei propri gruppi di nuovo in coda (2027-01-01)
//   AI/Job/Cancel  — annulla un lavoro in coda o in corso
//   AI/Help/Ask    — aiuto sulla piattaforma: domanda → risposta dalle guide + fonti (api/ai_help.php)
//   AI/Help/Rebuild— (admin) ricostruisce l'indice delle guide
//   AI/Procedure/List — procedure certificate disponibili per l'utente e su quali macchine (2026-12-30, §20)
//   AI/Procedure/Run  — manda file e valori a una procedura, la segue, dà i link ai risultati (2026-12-30)
//
// A differenza di AI/Ollama/Chat (risposta subito, in streaming) questi nodi servono per i lavori
// lunghi o numerosi: il lavoro resta nella coda anche se la pagina si chiude, e il risultato dei
// lavori batch resta sul server 7 giorni (realtime: 10 minuti). Serve l'abilitazione «Server AI».
// Regole dei nodi: _doc/guide-fle-regole-nodi.md

import { aiUploadFlowImage } from "./FLE-comfyui-client.mjs";
import { helpApi, helpStatus, helpRebuild } from "../shared/ai-help-rebuild.mjs";   // anche AI tools → Amministrazione

const API = 'api/ai_jobs.php';
const KINDS = ['chat', 'generate', 'embed', 'comfy'];   // comfy: flusso ComfyUI del catalogo (§15); le procedure (proc) con AI/Procedure/Run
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

const STREAM = 'api/stream/ai_job.php';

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
    // AI/Job/Mine (2027-01-01) — i lavori dell'utente in coda e in esecuzione, una riga per lavoro
    // (per macchina al lavoro: lotto, percentuale del lotto, messaggio). api/ai_jobs.php action=list&active=1
    // ─────────────────────────────────────────────────────────────────────────
    function JobMine() {
        this.addProperty('show', 'running', 'string');
        this.addProperty('title', 'lines', 'string');
        this.addWidget('combo', 'show', 'running', v => { this.properties.show = v; }, { values: ['running', 'all'], property: 'show' });
        this.addWidget('combo', 'title', 'lines', v => { this.properties.title = v; }, { values: ['lines', 'one line'], property: 'title' });
        this.addProperty('totals', true, 'boolean');
        this.addWidget('toggle', 'totals', true, v => { this.properties.totals = !!v; }, { property: 'totals' });
        // colori (2027-01-01): uno per tipo di lavoro; le macchine con lo stesso colore meno saturo (HSV: S − desat
        // punti su 0-100, stessa tinta e luminosità); i falliti in giallo
        this.addProperty('colors', '#1c7ed6,#2b8a3e,#ae3ec9,#0c8599,#c2255c,#5c7cfa', 'string');
        this.addProperty('desat', 30, 'number');
        this.addProperty('failed_color', '#fab005', 'string');
        this.addWidget('text', 'colors', '#1c7ed6,#2b8a3e,#ae3ec9,#0c8599,#c2255c,#5c7cfa', v => { this.properties.colors = String(v ?? ''); }, { property: 'colors' });
        this.addWidget('number', 'desat', 30, v => { this.properties.desat = Math.min(100, Math.max(0, Number(v) || 0)); }, { min: 0, max: 100, step: 10, precision: 0, property: 'desat' });
        this.addWidget('text', 'failed_color', '#fab005', v => { this.properties.failed_color = String(v ?? '').trim(); }, { property: 'failed_color' });
        this.addInput('trigger', LG.ACTION);
        this.addOutput('done',    LG.EVENT);
        this.addOutput('jobs',    'array');
        this.addOutput('running', 'number');
        this.addOutput('queued',  'number');
        this.addOutput('summary', 'string');
        this._status = '';
        this.color   = '#1a2a4a';   // famiglia Get
        this.bgcolor = '#1e3a5f';
        this.size    = [260, 210];
    }
    JobMine.error_output = true;
    JobMine.title = 'AI My Jobs';
    JobMine.desc  = 'On trigger reads your jobs on the platform AI server that are running or queued (only yours): one row per job, with the machine, the procedure, the lot and the progress of that job (e.g. the lot a machine is working on). With Flow/Events/Every and ECH/Chart/SetData it becomes a chart of your machines at work';
    JobMine.portHelp = {
        inputs: {
            trigger: 'event — reads the list again (e.g. from Flow/Events/Every, every 10 s)',
        },
        outputs: {
            done:    'event — list read',
            jobs:    'array — one row per job { job_id, name, kind, model, worker, status, progress, message, label, lot, lots_total, group_id, title, elapsed_s, last_s, eta_s, eta_at, bar_label, started_at }: name = procedure or model; label = "lot 12/35" or the source of a reading; progress = 0-100 of that job; title = machine, name and label on three lines (or on one, see "title"), ready for a chart category; last_s = seconds of the last lot of the same group finished by that machine; eta_s / eta_at = seconds left and local time (HH:MM) to finish this job, from its progress (or from the last lot while progress is 0); bar_label = e.g. "last 14 min · ends in ~6 min (01:42)", for the label field of a bar chart. Rows sorted by kind of work (name), then group and machine. After the jobs of each group of lots: with "totals" one row status "total" (progress = % of the whole group: finished lots + the part done of the running ones; bar_label = lots finished, running, queued and the estimated end: lots left ÷ the sum of the speeds of the machines at work, one lot per "last lot" each); if some lots are in error, one row status "failed" (progress = % of lots in error; click on it + AI/Job/Retry Failed with rows and index = queue them again). Also the groups already ended "partial" in the last 7 days show their failed row. color = color of the row: the kind of work in "colors" (total), the same less saturated by "desat" (machines), "failed_color" (failed). Categories of total/failed end with #group',
            running: 'number — your jobs running now',
            queued:  'number — your jobs waiting in the queue',
            summary: 'string — e.g. "3 running · 28 queued · 2 failed"',
            error:   'event — the list cannot be read (not logged in, server not reachable). Port hidden by default: right click → Show error',
        },
        properties: {
            show:  'running = only the jobs running now (one per machine slot); all = also those in the queue',
            title:  'lines = machine, name and lot on three lines (chart categories); one line = joined with " · "',
            totals: 'on = after the jobs of each group of lots (e.g. Persone e Wikidata, 35 lots) a row with the total of the group',
            colors: 'colors of the kinds of work, comma-separated (#rrggbb), given in the order of the names: the total row has it full, the machines faded',
            desat:  'machine rows: the color of their total less saturated — HSV saturation lowered by these points (0-100, default 30), same hue and brightness, opaque',
            failed_color: 'color of the rows of failed lots (default yellow #fab005)',
        },
    };
    JobMine.prototype.onAction = async function () {
        this.clearError?.();
        try {
            const all = await aiApi('list', null, '&active=1');
            const now = Date.now();
            const sep = this.properties.title === 'one line' ? ' · ' : '\n';
            const hhmm = (sec) => new Date(now + sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            // colore per tipo di lavoro (nell'ordine dei nomi): totale pieno, macchine più tenui, falliti in giallo
            const names = [...new Set((all || []).map(j => String(j.name)))].sort((a, b) => a.localeCompare(b));
            const palette = String(this.properties.colors || '').split(',').map(c => c.trim()).filter(Boolean);
            const base = (name) => palette.length ? palette[names.indexOf(String(name)) % palette.length] : '';
            const rows = (all || []).map(j => {
                const label = j.label || (j.lot ? `lot ${j.lot}${j.lots_total ? '/' + j.lots_total : ''}` : '');
                const parts = [j.status === 'running' ? (j.worker || '?') : j.status, j.name, label].filter(Boolean);
                // (2027-01-01) durata dell'ultimo lotto finito da questa macchina nel gruppo (altrimenti da qualunque)
                const lastMine = j.last_s ?? null;
                const last = lastMine ?? j.last_group_s ?? null;
                const p = Number(j.progress) || 0;
                let eta = null;
                if (j.status === 'running' && j.elapsed_s != null) {
                    if (p > 0 && p < 100) eta = Math.round(j.elapsed_s * (100 - p) / p);
                    else if (last) eta = Math.max(0, last - j.elapsed_s);
                }
                const bits = [];
                if (lastMine) bits.push(`last ${fmtDur(lastMine)}`);
                if (eta != null) bits.push(`ends in ~${fmtDur(eta)} (${hhmm(eta)})`);
                return { ...j, label, last_s: lastMine, eta_s: eta, eta_at: eta != null ? hhmm(eta) : '',
                         bar_label: bits.join(' · '), title: parts.join(sep), color: desaturate(base(j.name), this.properties.desat) };
            });
            const active = rows.filter(j => j.status === 'running' || j.status === 'queued');
            const running = active.filter(j => j.status === 'running').length;
            const queued = active.length - running;
            // gruppi (un lancio = un gruppo; un lavoro singolo è un gruppo da solo), per tipo di lavoro
            const groups = new Map();
            for (const j of rows) {
                const k = j.group_id ? 'g' + j.group_id : 'j' + j.job_id;
                if (!groups.has(k)) groups.set(k, []);
                groups.get(k).push(j);
            }
            const order = [...groups.values()].sort((a, b) => String(a[0].name).localeCompare(String(b[0].name))
                || (a[0].group_id ?? 0) - (b[0].group_id ?? 0) || a[0].job_id - b[0].job_id);
            const list = [];
            for (const g of order) {
                const j0 = g[0];
                const run = g.filter(x => x.status === 'running');
                const shown = g.filter(x => x.status === 'running' || (this.properties.show === 'all' && x.status === 'queued'))
                    .sort((a, b) => (a.status === 'running' ? 0 : 1) - (b.status === 'running' ? 0 : 1)
                        || String(a.worker ?? '').localeCompare(String(b.worker ?? '')) || a.job_id - b.job_id);
                list.push(...shown);
                if (!j0.group_id || !j0.lots_total) continue;
                const total = j0.lots_total, done = j0.lots_done ?? 0, failed = j0.lots_failed ?? 0;
                const tag = `#${j0.group_id}`;   // categorie diverse anche per due lanci della stessa procedura
                if (this.properties.totals) {
                    const part = run.reduce((t, x) => t + Math.min(100, Math.max(0, Number(x.progress) || 0)) / 100, 0);
                    const pct = Math.round(Math.min(100, (done + part) / total * 100));
                    // velocità di adesso: ogni macchina al lavoro fa un lotto ogni «ultimo lotto» (suo, o del gruppo)
                    const rate = run.reduce((t, x) => { const d = x.last_s ?? x.last_group_s; return t + (d > 0 ? 1 / d : 0); }, 0);
                    const left = Math.max(0, total - done - failed - part);
                    const eta = rate > 0 ? Math.round(left / rate) : null;
                    const nq = g.filter(x => x.status === 'queued').length;
                    const bits = [`${done}/${total} done`, `${run.length} running`, `${nq} queued`];
                    if (eta != null) bits.push(`ends ~${fmtDur(eta)} (${hhmm(eta)})`);
                    list.push({ job_id: null, group_id: j0.group_id, name: j0.name, kind: j0.kind, model: j0.model, worker: '',
                                status: 'total', progress: pct, lots_total: total, lots_done: done, lots_failed: failed,
                                eta_s: eta, label: `${done}/${total}`, bar_label: bits.join(' · '), color: base(j0.name),
                                title: ['Σ total', j0.name, `${done}/${total} lots ${tag}`].join(sep) });
                }
                if (failed > 0) {
                    list.push({ job_id: null, group_id: j0.group_id, name: j0.name, kind: j0.kind, model: j0.model, worker: '',
                                status: 'failed', progress: Math.round(failed / total * 100), lots_total: total, lots_failed: failed,
                                label: `${failed}/${total}`, color: this.properties.failed_color || '',
                                bar_label: `${failed} failed · click to queue them again`,
                                title: ['⚠ failed', j0.name, `${failed}/${total} lots ${tag}`].join(sep) });
                }
            }
            const out = (n, v) => this.setOutputData(this.findOutputSlot(n), v);
            out('jobs', list);
            out('running', running);
            out('queued', queued);
            const nFailed = order.reduce((t, g) => t + (g[0].group_id ? (g[0].lots_failed ?? 0) : 0), 0);
            const summary = `${running} running · ${queued} queued` + (nFailed ? ` · ${nFailed} failed` : '');
            out('summary', summary);
            this._status = summary;
            this.setDirtyCanvas(true, false);
            this.triggerSlot(this.findOutputSlot('done'));
        } catch (err) { this._status = ''; this.triggerError?.(err); }
    };
    /** Colore meno saturo (2027-01-01): in HSV la S scende di `points` su 0-100 (minimo 0), H e V restano.
     *  #rgb / #rrggbb → #rrggbb opaco (niente trasparenza: lo sfondo non deve cambiare il colore). Altri formati: come sono. */
    function desaturate(col, points) {
        let hex = String(col || '').trim();
        if (/^#[0-9a-f]{3}$/i.test(hex)) hex = '#' + [...hex.slice(1)].map(c => c + c).join('');
        const m = /^#([0-9a-f]{6})$/i.exec(hex);
        if (!m) return col || '';
        const n = parseInt(m[1], 16);
        const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
        const v = Math.max(r, g, b), d = v - Math.min(r, g, b);
        let h = 0;
        if (d) h = v === r ? ((g - b) / d) % 6 : v === g ? (b - r) / d + 2 : (r - g) / d + 4;
        h = (h * 60 + 360) % 360;
        const sat = Math.max(0, (v ? d / v : 0) - Math.min(100, Math.max(0, Number(points) || 0)) / 100);
        const c = v * sat, x = c * (1 - Math.abs((h / 60) % 2 - 1)), o = v - c;
        const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
        return '#' + [r1, g1, b1].map(u => Math.round((u + o) * 255).toString(16).padStart(2, '0')).join('');
    }
    /** 45 s · 12 min · 1 h 05 */
    function fmtDur(sec) {
        const v = Math.max(0, Math.round(Number(sec) || 0));
        if (v < 60) return `${v} s`;
        if (v < 3600) return `${Math.round(v / 60)} min`;
        return `${Math.floor(v / 3600)} h ${String(Math.floor((v % 3600) / 60)).padStart(2, '0')}`;
    }
    JobMine.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Job/Mine', JobMine);

    // ─────────────────────────────────────────────────────────────────────────
    // AI/Job/Retry Failed (2027-01-01) — lotti in errore dei propri gruppi di nuovo in coda (action retry_failed)
    // ─────────────────────────────────────────────────────────────────────────
    function JobRetryFailed() {
        this.addInput('trigger',  LG.ACTION);
        this.addInput('group_id', 'number');
        this.addInput('rows',     'array');
        this.addInput('index',    'number');
        this.addOutput('done',    LG.EVENT);
        this.addOutput('count',   'number');
        this.addOutput('groups',  'array');
        this.addOutput('message', 'string');
        this._status = '';
        this.color   = '#2a1a4a';   // famiglia Set (modifica)
        this.bgcolor = '#4a1d96';
        this.size    = [230, 110];
    }
    JobRetryFailed.error_output = true;
    JobRetryFailed.title = 'AI Job Retry Failed';
    JobRetryFailed.desc  = 'On trigger puts back in the queue your lots in error (not those you cancelled) of your groups of jobs still running or ended "partial" — all of them, or only one group. The finished lots stay; the machines take the lots again as usual (also the one where they failed). E.g. from ReseArch/Menu/Command "Retry failed lots", or from a click on the yellow bar of failed lots in the chart of AI/Job/Mine (ECH/Events/OnClick: dataIndex → index, jobs → rows)';
    JobRetryFailed.portHelp = {
        inputs: {
            trigger:  'event — puts the lots in error back in the queue',
            group_id: 'number — only this group (e.g. group_id of a row of AI/Job/Mine); not connected or 0 = all your groups with lots in error',
            rows:     'array — with "index": the rows of a chart (e.g. "jobs" of AI/Job/Mine given to ECH/Chart/SetData)',
            index:    'number — with "rows": the clicked bar (dataIndex of ECH/Events/OnClick). Only a row with status "failed" acts, on its group; a click on any other bar does nothing (no done)',
        },
        outputs: {
            done:    'event — done (also when there was nothing to retry: count 0)',
            count:   'number — lots put back in the queue',
            groups:  'array — the groups that had lots in error',
            message: 'string — e.g. "3 failed lots queued again" or "no failed lots"',
            error:   'event — the request failed (not logged in, server not reachable). Port hidden by default: right click → Show error',
        },
    };
    JobRetryFailed.prototype.onAction = async function () {
        this.clearError?.();
        try {
            let gid = Number(this.getInputData(this.findInputSlot('group_id'))) || 0;
            const rows = this.getInputData(this.findInputSlot('rows'));
            const idx = this.getInputData(this.findInputSlot('index'));
            if (Array.isArray(rows) && idx != null) {
                const row = rows[Number(idx)];
                if (!row || row.status !== 'failed' || !row.group_id) { this._status = 'not a row of failed lots'; this.setDirtyCanvas(true, false); return; }
                gid = Number(row.group_id);
            }
            const r = await aiApi('retry_failed', gid > 0 ? { id: gid } : {});
            const n = Number(r?.changed) || 0;
            const msg = n ? `${n} failed lot${n === 1 ? '' : 's'} queued again` : 'no failed lots';
            this.setOutputData(this.findOutputSlot('count'), n);
            this.setOutputData(this.findOutputSlot('groups'), Array.isArray(r?.groups) ? r.groups : []);
            this.setOutputData(this.findOutputSlot('message'), msg);
            this._status = msg;
            this.setDirtyCanvas(true, false);
            this.triggerSlot(this.findOutputSlot('done'));
        } catch (err) { this._status = ''; this.triggerError?.(err); }
    };
    JobRetryFailed.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Job/Retry Failed', JobRetryFailed);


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
    // raccolta delle schede e passi della ricostruzione: app/shared/ai-help-rebuild.mjs (2026-12-30)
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
                const s = await helpStatus();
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
            await helpRebuild(LG, (text, pct) => this._info(text, pct));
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


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Procedure/List (2026-12-30) — procedure certificate disponibili per l'utente (§20)
    // ─────────────────────────────────────────────────────────────────────────
    function ProcList() {
        this.addInput('trigger', LG.ACTION);
        this.addOutput('done',       LG.EVENT);
        this.addOutput('procedures', 'array');
        this.addOutput('names',      'array');
        this.addOutput('count',      'number');
        this._status = '';
        this.color   = '#1a2a4a';   // famiglia Get
        this.bgcolor = '#1e3a5f';
        this.size    = [240, 110];
    }
    ProcList.error_output = true;
    ProcList.title = 'AI Procedure List';
    ProcList.desc  = 'On trigger lists the certified procedures of the catalog (AI tools → Ollama) with the machines where you can use them: those whose owner installed the procedure and made it available to you, your work package, your research or the whole platform';
    ProcList.portHelp = {
        inputs: {
            trigger: 'event — reads the list again',
        },
        outputs: {
            done:       'event — list read',
            procedures: 'array — per procedure: {id, name, version, description, engine, inputs, outputs, models, workers, online}; inputs/outputs as in its procedure.json; workers = machines available to you, online = those of them active now',
            names:      'array — ids of the procedures you can use on at least one machine (e.g. for the "procedure" input of AI Procedure Run)',
            count:      'number — procedures you can use',
            error:      'event — the list cannot be read (no "AI server" permission, server not reachable). Port hidden by default: right click → Show error',
        },
    };
    ProcList.prototype.onAction = async function () {
        this.clearError?.();
        this._status = 'reading…';
        this.setDirtyCanvas(true, false);
        try {
            const list = await getProcedures(true);
            const usable = list.filter(p => p.workers.length);
            const out = (n, v) => this.setOutputData(this.findOutputSlot(n), v);
            out('procedures', list);
            out('names', usable.map(p => p.id));
            out('count', usable.length);
            this._status = usable.length ? usable.map(p => `${p.id} (${p.online.length}/${p.workers.length})`).join(' · ') : 'no procedure available to you';
            this.setDirtyCanvas(true, false);
            this.triggerSlot(this.findOutputSlot('done'));
        } catch (err) { this._status = ''; this.triggerError?.(err); }
    };
    ProcList.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Procedure/List', ProcList);


    // ─────────────────────────────────────────────────────────────────────────
    // AI/Procedure/Run (2026-12-30) — manda i dati a una procedura e la segue fino alla fine (§20.5)
    // ─────────────────────────────────────────────────────────────────────────
    const RUN_FINAL = ['done', 'error', 'cancelled'];
    function ProcRun() {
        this.addProperty('procedure', '', 'string');
        this.addProperty('poll_s',    10, 'number');
        this.addProperty('machine',   '', 'string');
        this.addWidget('combo',  'procedure', '', v => { this.properties.procedure = String(v ?? '').trim(); }, { values: () => this._procValues(), property: 'procedure' });
        this.addWidget('number', 'poll_s', 10, v => { this.properties.poll_s = Math.max(2, Math.round(Number(v) || 10)); }, { min: 2, max: 600, step: 10, precision: 0, property: 'poll_s' });
        // machine in fondo: i flow salvati tengono i valori dei widget per posizione (widgets_values)
        this.addWidget('text',   'machine',   '', v => { this.properties.machine = String(v ?? '').trim(); }, { property: 'machine' });
        // item_key in fondo (2026-12-31), per lo stesso motivo
        this.addProperty('item_key', 'item', 'string');
        this.addWidget('text',   'item_key',  'item', v => { this.properties.item_key = String(v ?? '').trim(); }, { property: 'item_key' });
        this.addInput('trigger', LG.ACTION);
        this.addInput('resume',  LG.ACTION);
        this.addInput('stop',    LG.ACTION);
        this.addInput('values',  'object');
        this.addInput('files',   'object');
        this.addInput('items',   'array');     // (2026-12-31) in fondo, sempre visibile: i flow scritti via MCP lo collegano
        this.addInput('retry',   LG.ACTION);   // (2027-01-01) in fondo: rimette in coda i lotti in errore del gruppo
        this.addOutput('done',     LG.EVENT);
        this.addOutput('change',   LG.EVENT);
        this.addOutput('job_id',   'number');
        this.addOutput('status',   'string');
        this.addOutput('progress', 'number');
        this.addOutput('message',  'string');
        this.addOutput('log',      'string');
        this.addOutput('urls',     'object');
        this.addOutput('result',   'object');
        this.addOutput('jobs',     'array');    // (2026-12-31) in fondo: i flow salvati non si spostano
        this._status = '';
        this._seq = 0;
        this._timer = null;
        this._procs = null;
        this.color   = '#1e3a5f';   // famiglia Calcolo
        this.bgcolor = '#1e40af';
        this.size    = [270, 300];
    }
    ProcRun.error_output = true;
    ProcRun.title = 'AI Procedure Run';
    ProcRun.desc  = 'Runs a certified procedure of the AI server (AI tools → Ollama) on a machine that makes it available to you: sends the files and the values, follows progress and log until the end and gives the links to the result files (kept 7 days, with an e-mail before they expire). The job goes on even if the page is closed: "resume" follows it again. A procedure divided into lots (e.g. Persone e Wikidata, 100 names per lot) becomes a group of jobs that the machines share as they come (add a machine by turning it on, remove it by pausing it): the node follows the whole group and at the end gives the merged file';
    ProcRun.portHelp = {
        inputs: {
            trigger: 'event — sends "files" and "values" and starts a new job of the procedure',
            resume:  'event — follows again your last job of this procedure, from any browser (e.g. from Flow/Events/OnStart, to see the progress as soon as the panel opens). No job: nothing happens (the node writes "no job")',
            stop:    'event — stops following (the job goes on on the server; to cancel it use AI Job Cancel with job_id)',
            values:  'object — {key: value} for the value inputs of the procedure (see AI tools → Ollama → Inputs, outputs, requirements); missing keys take the default of the procedure',
            files:   'object — {key: text} for the file inputs of the procedure: the content as text (e.g. "text" of Params/Data/Rows To CSV); the file gets the name <key>.<first extension allowed>',
            machine: 'string — machine where to run, e.g. chosen in the page; when connected and not empty it overrides the "machine" widget (optional: right click → Inputs)',
            items:   'array — one job for each item, all in one group (the machines share them, as the lots): each job gets "values" plus {<item_key>: item}, e.g. the mod_id of the PDF sources chosen with HTM/DOM/Check List and item_key "fonte". The node follows the whole group. Not connected = one job',
            retry:   'event — puts back in the queue the lots (or items) in error or cancelled of the group the node follows (else of your last group of this procedure) and follows the group again; the finished lots are kept. A lot that fails on a machine is already retried once by itself on another machine',
        },
        outputs: {
            done:     'event — the procedure has ended successfully: urls and result ready',
            change:   'event — status, progress or message changed (every few seconds while it runs)',
            job_id:   'number — the job (with lots: the first lot), e.g. for AI Job Cancel',
            status:   'string — queued · running · done · error · cancelled',
            progress: 'number — 0-100, as written by the procedure',
            message:  'string — last message of the procedure (e.g. "120/3468 nomi · mancano ~4.1 h") or of the queue (machine, waiting); with lots: lots done, running, in error and the machines at work',
            log:      'string — last lines written by the procedure (up to 100 while it runs)',
            urls:     'object — {key: address} of the result files, to download (e.g. with Web/Open Window)',
            result:   'object — full result: {outputs: {key: {kind, url | value}}, stats: {duration_s}}',
            jobs:     'array — with items or lots: one entry per job { job_id, n, label, status, progress, worker, message }, updated while they run (e.g. for ECH/Chart/SetData or a table); empty for a single job',
            error:    'event — procedure unknown or not available to you, file input missing, server not reachable, procedure ended with error or cancelled. Port hidden by default: right click → Show error',
        },
        properties: {
            procedure: 'id of the procedure (e.g. persone_wikidata), from the list of those available to you',
            poll_s:    'seconds between two readings of the job (2-600)',
            machine:   'name of the machine where to run (e.g. gtx1080), among those that make the procedure available to you (AI Procedure List → workers); empty = any of them',
            item_key:  'with the "items" input: name of the input of the procedure that receives each item (e.g. "fonte" for Lettura delle fonti)',
        },
    };
    ProcRun.prototype._procValues = function () {
        if (!this._procs) { this._procs = []; getProcedures(false).then(l => { this._procs = l.filter(p => p.workers.length).map(p => p.id); this.setDirtyCanvas(true, true); }).catch(() => {}); }
        return this._procs.length ? this._procs : [this.properties.procedure || ''];
    };
    ProcRun.prototype._out = function (n, v) { const i = this.findOutputSlot(n); if (i !== -1) this.setOutputData(i, v); };
    ProcRun.prototype._stopPoll = function () { clearTimeout(this._timer); this._timer = null; };
    ProcRun.prototype._show = function (s) { this._status = s; this.setDirtyCanvas(true, false); };
    ProcRun.prototype.onAction = async function (name) {
        if (name === 'stop') { this._stopPoll(); this._seq++; this._show('stopped (the job goes on)'); return; }
        this._stopPoll();
        this.clearError?.();
        const seq = ++this._seq;
        const pid = this.properties.procedure;
        const fail = (msg) => { if (seq !== this._seq) return; this._show(''); this.triggerError?.(new Error(msg)); };
        if (!pid) { fail('choose the procedure (widget "procedure")'); return; }
        if (name === 'retry') {
            // (2027-01-01) lotti in errore o annullati del gruppo seguito (o dell'ultimo gruppo): di nuovo in coda
            try {
                let gid = this._gid;
                if (!gid) {
                    const last = await aiApi('last', null, '&model=' + encodeURIComponent('proc:' + pid));
                    gid = last?.group_id || null;
                }
                if (seq !== this._seq) return;
                if (!gid) { this._show(`no group of ${pid} to retry (a single job: run it again)`); return; }
                const r = await aiApi('group_retry', { id: gid });
                if (seq !== this._seq) return;
                this._show(`${r?.changed ?? 0} lots queued again`);
                const st = await aiApi('group_status', null, '&id=' + gid);
                if (seq !== this._seq) return;
                this._follow(st?.jobs?.[0]?.job_id ?? 0, seq, gid);
            } catch (err) { fail(err?.message || String(err)); }
            return;
        }
        if (name === 'resume') {
            // ultimo lavoro dell'utente per questa procedura, chiesto alla piattaforma (da qualunque browser)
            try {
                const last = await aiApi('last', null, '&model=' + encodeURIComponent('proc:' + pid));
                if (seq !== this._seq) return;
                if (!last?.job_id) { this._show(`no job of ${pid}`); return; }
                this._follow(last.job_id, seq, last.group_id || null);
            } catch (err) { fail(err?.message || String(err)); }
            return;
        }
        try {
            const p = (await getProcedures(false)).find(x => x.id === pid);
            if (!p) throw new Error(`procedure ${pid} not in the catalog`);
            if (!p.workers.length) throw new Error(`no machine makes ${p.name} available to you`);
            const filesIn = this.getInputData(this.findInputSlot('files')) || {};
            const valuesIn = this.getInputData(this.findInputSlot('values')) || {};
            if (typeof filesIn !== 'object' || Array.isArray(filesIn)) throw new Error('files must be an object {key: text}');
            if (typeof valuesIn !== 'object' || Array.isArray(valuesIn)) throw new Error('values must be an object {key: value}');
            const files = {};
            for (const inp of (p.inputs || []).filter(i => i.kind === 'file')) {
                const text = filesIn[inp.key];
                if (text == null || text === '') { if (inp.required) throw new Error(`file "${inp.key}" missing`); continue; }
                if (typeof text !== 'string') throw new Error(`file "${inp.key}" must be text`);
                const ext = [].concat(inp.ext || 'txt')[0];
                this._show(`sending ${inp.key}.${ext} (${Math.round(text.length / 1024)} kB)…`);
                files[inp.key] = await uploadText(text, `${inp.key}.${ext}`);
                if (seq !== this._seq) return;
            }
            const mi = this.findInputSlot('machine');
            const machine = (mi !== -1 ? String(this.getInputData(mi) ?? '').trim() : '') || this.properties.machine || '';
            if (machine && !p.workers.includes(machine)) throw new Error(`machine ${machine} does not make ${p.name} available to you (available: ${p.workers.join(', ') || 'none'})`);
            this._show('submitting…');
            // elenco (2026-12-31): un lavoro per elemento, in un gruppo
            const ii = this.findInputSlot('items');
            const itemsIn = ii !== -1 ? this.getInputData(ii) : null;
            if (itemsIn != null && !Array.isArray(itemsIn)) throw new Error('items must be an array');
            if (Array.isArray(itemsIn) && !itemsIn.length) throw new Error('items is empty: choose at least one');
            const params = { procedure: pid, values: valuesIn, files };
            if (Array.isArray(itemsIn)) { params.items = itemsIn; params.item_key = this.properties.item_key || 'item'; }
            const sub = await aiApi('submit', { kind: 'proc', worker: machine || undefined, params });
            if (seq !== this._seq) return;
            // procedura divisa in lotti (2026-12-31): si segue il gruppo, non il primo lotto
            this._follow(sub.job_id, seq, sub.group_id || null);
        } catch (err) { fail(err?.message || String(err)); }
    };
    ProcRun.prototype._follow = function (id, seq, gid = null) {
        this._gid = gid;
        this._out('job_id', id);
        this._sig = '';
        this._show(gid ? `lots group ${gid}…` : `job ${id}…`);
        this._poll(id, seq);
    };
    ProcRun.prototype._poll = async function (id, seq) {
        let j;
        try { j = this._gid ? await aiApi('group_status', null, '&id=' + this._gid) : await aiApi('status', null, '&id=' + id); }
        catch (err) {
            if (seq !== this._seq) return;
            this.triggerError?.(err);
            this._timer = setTimeout(() => this._poll(id, seq), Math.max(2, this.properties.poll_s) * 2000);
            return;
        }
        if (seq !== this._seq) return;
        const progress = Number(j.progress) || 0;
        const message = String(j.message ?? '');
        this._out('status', j.status);
        this._out('jobs', Array.isArray(j.jobs) ? j.jobs : []);
        this._out('progress', progress);
        this._out('message', message);
        this._out('log', String(j.partial ?? ''));
        const sig = `${j.status}|${progress}|${message}`;
        if (sig !== this._sig) {
            this._sig = sig;
            const what = this._gid ? `lots ${j.counts?.done ?? 0}/${j.total ?? '?'}` : `job ${id}`;
            this._show(`${what}: ${j.status}${j.worker ? ' on ' + j.worker : ''} ${progress}%`);
            this.triggerSlot(this.findOutputSlot('change'));
        }
        if (!RUN_FINAL.includes(j.status)) {
            this._timer = setTimeout(() => this._poll(id, seq), Math.max(2, this.properties.poll_s) * 1000);
            return;
        }
        const res = j.result || {};
        const urls = {};
        for (const [k, o] of Object.entries(res.outputs || {})) {
            if (o?.url) urls[k] = new URL(o.url, location.href).href;
        }
        // un gruppo con lotti in errore ha comunque il file unito dei lotti riusciti: urls e result escono lo stesso
        this._out('urls', urls);
        this._out('result', res);
        if (j.status !== 'done') { this.triggerError?.(new Error(`${this._gid ? 'lots group ' + this._gid : 'job ' + id} ${j.status}: ${message || '—'}`)); return; }
        this.triggerSlot(this.findOutputSlot('done'));
    };
    ProcRun.prototype.onConfigure = function () {
        for (const sl of this.inputs ?? []) if (sl.name === 'machine' || sl.name === 'items') sl.removable = true;
    };
    ProcRun.prototype.onGetInputs = function () {
        const out = [];
        if (this.findInputSlot('machine') === -1) out.push(['machine', 'string', { removable: true }]);
        if (this.findInputSlot('items') === -1) out.push(['items', 'array', { removable: true }]);
        if (this.findInputSlot('retry') === -1) out.push(['retry', LG.ACTION, { removable: true }]);
        return out;
    };
    // flow salvati prima del 2026-12-31: l'ingresso items (sopra) e l'uscita jobs si aggiungono dal menu (tasto destro)
    ProcRun.prototype.onGetOutputs = function () {
        return this.findOutputSlot('jobs') === -1 ? [['jobs', 'array']] : [];
    };
    ProcRun.prototype.onStop = function () { this._stopPoll(); };
    ProcRun.prototype.onRemoved = function () { this._stopPoll(); this._seq++; };
    ProcRun.prototype.onDrawForeground = function (ctx2d) { drawText(this, ctx2d, this._status); };
    LG.registerNodeType('AI/Procedure/Run', ProcRun);
}

// ── procedure certificate: elenco (api/ai_machines.php?action=offers) e caricamento dei file ──
let _procCache = null, _procAt = 0;
async function getProcedures(fresh) {
    if (!fresh && _procCache && Date.now() - _procAt < 60000) return _procCache;
    let res;
    try { res = await fetch('api/ai_machines.php?action=offers', { cache: 'no-store', credentials: 'same-origin' }); }
    catch { throw new Error('ReseArch AI server not reachable'); }
    const j = await res.json().catch(() => null);
    if (!j?.success) throw new Error(j?.error || `AI server: HTTP ${res.status}`);
    const d = j.data, online = new Set(d.online || []);
    _procCache = (d.procedures || []).map(p => {
        const workers = (d.available || {})['proc|' + p.id] || [];
        return { id: p.id, name: p.name, version: p.version, description: p.description, engine: p.engine,
                 inputs: p.inputs || [], outputs: p.outputs || [], models: p.models || [],
                 workers, online: workers.filter(w => online.has(w)) };
    });
    _procAt = Date.now();
    return _procCache;
}

async function uploadText(text, name) {
    let res;
    try {
        res = await fetch(`${API}?action=upload_input&kind=file&name=${encodeURIComponent(name)}`, {
            method: 'POST', cache: 'no-store', credentials: 'same-origin',
            body: new Blob([text], { type: 'text/plain;charset=utf-8' }) });
    } catch { throw new Error('ReseArch AI server not reachable'); }
    const j = await res.json().catch(() => null);
    if (!j?.success) throw new Error(j?.error || `AI server: HTTP ${res.status}`);
    return j.data.file_id;
}
