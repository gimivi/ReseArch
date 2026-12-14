// app/FLE_sub_modules/FLE-comfyui-client.mjs
// Client di un server ComfyUI (2026-10-04) — usato da ReseArch/Context/Service (type comfyui) e
// dai nodi AI/ComfyUI/Run e Receive. Richiede sul server il pacchetto research_bridge
// (integrations/comfyui/research_bridge) e l'avvio con --enable-cors-header <origine>.
// Specifica: _doc/integrazione-comfyui.md §9.

const WORKFLOWS_TTL = 5000;

/** Identificativo casuale del client (ComfyUI manda gli eventi di esecuzione a chi ha messo in coda). */
function newClientId() {
    const a = new Uint8Array(16);
    (globalThis.crypto || window.crypto).getRandomValues(a);
    return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * JSON di ComfyUI letto in modo tollerante: Python scrive NaN / Infinity (es. "is_changed": [NaN]
 * nella storia dei prompt, da IS_CHANGED di nodi qualsiasi), che il JSON del browser rifiuta.
 * Fuori dalle stringhe diventano null; il resto del testo non viene toccato.
 */
export function parseComfyJSON(text) {
    try { return JSON.parse(text); } catch { /* prova a ripulire */ }
    let out = '', inStr = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inStr) {
            out += c;
            if (c === '\\') { out += text[++i] ?? ''; continue; }
            if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') { inStr = true; out += c; continue; }
        if (text.startsWith('NaN', i)) { out += 'null'; i += 2; continue; }
        if (text.startsWith('-Infinity', i)) { out += 'null'; i += 8; continue; }
        if (text.startsWith('Infinity', i)) { out += 'null'; i += 7; continue; }
        out += c;
    }
    return JSON.parse(out);
}

/** Immagine (HTMLImageElement, canvas, video) → PNG, rimpicciolita se il lato più lungo supera maxSide (> 0). */
async function imageToPng(img, maxSide = 0) {
    const w0 = img.naturalWidth || img.videoWidth || img.width, h0 = img.naturalHeight || img.videoHeight || img.height;
    if (!w0 || !h0) throw new Error('image empty or not loaded yet');
    const k = maxSide > 0 ? Math.min(1, maxSide / Math.max(w0, h0)) : 1;
    const w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    try {
        const blob = await new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error(`PNG conversion failed (${w}×${h}): image too large for the browser, lower maxImageSide`)), 'image/png'));
        return { blob, w, h };
    } catch (err) {
        if (err?.name === 'SecurityError') throw new Error('image from another site without CORS permission: in Image Load use crossOrigin "anonymous" with a server that allows it');
        throw err;
    }
}

export function createComfyClient(baseUrl) {
    const base = String(baseUrl || '').trim().replace(/\/+$/, '');
    const origin = (typeof window !== 'undefined' && window.location?.origin) || '';
    const clientId = newClientId();

    async function send(path, init = {}) {
        let res;
        try {
            res = await fetch(base + path, init);
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            const e = new Error(`ComfyUI not reachable at ${base}: is it running? Start it with --enable-cors-header ${origin}`);
            e.network = true;   // errore di rete (o risposta senza CORS): uploadImage lo rilegge
            throw e;
        }
        if (!res.ok) {
            let j = null;
            try { j = parseComfyJSON(await res.text()); } catch { /* corpo non JSON */ }
            const e = j?.error;
            let msg = typeof e === 'string' ? e : (e?.message || '');
            if (e?.details) msg += ` (${e.details})`;
            // errori di validazione del workflow: un riassunto per nodo
            for (const [id, ne] of Object.entries(j?.node_errors ?? {})) {
                const first = ne?.errors?.[0];
                if (first) msg += ` · nodo ${id} ${ne.class_type || ''}: ${first.message}${first.details ? ' — ' + first.details : ''}`;
            }
            if (res.status === 404 && path.startsWith('/research/')) {
                msg = msg || 'research_bridge package not installed in ComfyUI (custom_nodes/research_bridge)';
            }
            throw new Error(`ComfyUI ${res.status}${msg ? ': ' + msg : ''}`);
        }
        return res;
    }
    const getJSON  = async (path, init) => parseComfyJSON(await (await send(path, init)).text());
    const postJSON = (path, body) => getJSON(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    // ── WebSocket condiviso (eventi di esecuzione e annunci research.output) ──
    let ws = null, wsOpen = null, reconnectTimer = null;
    const listeners = new Set();
    function ensureSocket() {
        if (ws && ws.readyState === 1) return Promise.resolve();
        if (wsOpen) return wsOpen;
        wsOpen = new Promise((resolve, reject) => {
            let sock;
            try { sock = new WebSocket(base.replace(/^http/i, 'ws') + '/ws?clientId=' + clientId); }
            catch (err) { wsOpen = null; reject(err); return; }
            ws = sock;
            sock.onopen = () => { wsOpen = null; resolve(); };
            sock.onerror = () => { if (wsOpen) { wsOpen = null; reject(new Error('ComfyUI WebSocket not available')); } };
            sock.onclose = () => {
                if (ws === sock) ws = null;
                if (wsOpen) { wsOpen = null; reject(new Error('ComfyUI WebSocket closed')); }
                // ricollega da solo finché qualcuno ascolta (es. ComfyUI riavviato)
                if (listeners.size && !reconnectTimer) {
                    reconnectTimer = setTimeout(() => { reconnectTimer = null; if (listeners.size) ensureSocket().catch(() => {}); }, 3000);
                }
            };
            sock.onmessage = (ev) => {
                if (typeof ev.data !== 'string') return;          // anteprime binarie: ignorate
                let msg; try { msg = parseComfyJSON(ev.data); } catch { return; }
                for (const fn of [...listeners]) { try { fn(msg); } catch (e) { console.error('[ComfyUI client]', e); } }
            };
        });
        return wsOpen;
    }

    // ── Stato dei Run di questo flow (2026-10-17): avvisi locali, senza WebSocket ──
    // ComfyUI Run → emitRun a ogni cambio di stato; ComfyUI Progress → onRun
    const runListeners = new Set();

    let workflows = [], workflowsAt = 0, workflowsInflight = null;

    return {
        type: 'comfyui',
        url: base,
        clientId,

        /** Versione di ComfyUI (verifica della connessione) + presenza del pacchetto research_bridge. */
        async check() {
            const stats = await getJSON('/system_stats');
            await getJSON('/research/info');
            return { version: stats?.system?.comfyui_version || '?' };
        },

        get cachedWorkflows() { return workflows; },
        /** Workflow pubblicati con ReseArch Publish: [{ name, inputs:[{key,kind,node}], outputs:[…] }]. */
        listWorkflows(force = false) {
            if (workflowsInflight) return workflowsInflight;
            if (!force && workflowsAt && Date.now() - workflowsAt < WORKFLOWS_TTL) return Promise.resolve(workflows);
            workflowsInflight = getJSON('/research/workflows')
                .then(j => { workflows = j?.workflows ?? []; workflowsAt = Date.now(); return workflows; })
                .finally(() => { workflowsInflight = null; });
            return workflowsInflight;
        },
        getWorkflow(name) { return getJSON('/research/workflows/' + encodeURIComponent(name)); },

        /**
         * Carica un'immagine (HTMLImageElement, canvas, video) nella cartella input; restituisce il nome per LoadImage.
         * maxSide > 0: se il lato più lungo lo supera, l'immagine viene rimpicciolita (proporzioni invariate).
         * (2026-10-14) Oltre --max-upload-size (100 MB di base) ComfyUI rifiuta l'invio con una risposta
         * senza CORS: il browser la vede come errore di rete. Qui il messaggio dice peso e motivo probabile.
         */
        async uploadImage(img, filename, { maxSide = 0 } = {}) {
            const { blob, w, h } = await imageToPng(img, maxSide);
            const fd = new FormData();
            fd.append('image', blob, filename);
            fd.append('overwrite', 'true');
            fd.append('type', 'input');
            let j;
            try { j = await getJSON('/upload/image', { method: 'POST', body: fd }); }
            catch (err) {
                if (err?.network || /^ComfyUI 413/.test(err?.message || '')) {
                    const mb = (blob.size / 1048576).toFixed(1);
                    throw new Error(`image upload failed (PNG ${mb} MB, ${w}×${h}): probably above ComfyUI's limit ` +
                        `(--max-upload-size, 100 MB by default). Lower maxImageSide on the node or start ComfyUI with --max-upload-size 500`);
                }
                throw err;
            }
            return j.subfolder ? `${j.subfolder}/${j.name}` : j.name;
        },

        /** Mette in coda un workflow (formato API): restituisce prompt_id. */
        async queuePrompt(prompt) {
            const j = await postJSON('/prompt', { prompt, client_id: clientId });
            if (!j?.prompt_id) throw new Error('ComfyUI did not return a prompt_id');
            return j.prompt_id;
        },
        /** Ferma un'esecuzione (se è in corso) o la toglie dalla coda (se è in attesa). */
        async cancel(promptId) {
            await Promise.allSettled([
                postJSON('/interrupt', { prompt_id: promptId }),
                postJSON('/queue', { delete: [promptId] }),
            ]);
        },
        async history(promptId) { return (await getJSON('/history/' + encodeURIComponent(promptId)))?.[promptId] ?? null; },

        /** Coda attuale: job in esecuzione e in attesa (nell'ordine), con mine = messo in coda da questo client. */
        async getQueue() {
            const j = await getJSON('/queue');
            const norm = (arr, status) => (arr ?? [])
                .map(it => ({ id: it?.[1], number: it?.[0], status, mine: it?.[3]?.client_id === clientId, created: it?.[3]?.create_time ?? null }))
                .sort((a, b) => a.number - b.number)
                .map((x, i) => ({ ...x, position: i + 1 }));
            return { running: norm(j?.queue_running, 'in_progress'), pending: norm(j?.queue_pending, 'pending') };
        },
        /** Job recenti con i tempi (ComfyUI recente: /api/jobs). status: '' (tutti) | 'completed' | 'failed' | … */
        async getJobs({ limit = 20, status = '' } = {}) {
            const q = new URLSearchParams({ limit: String(limit), sort_order: 'desc' });
            if (status) q.set('status', status);
            try {
                return (await getJSON('/api/jobs?' + q))?.jobs ?? [];
            } catch (err) {
                if (/ComfyUI 404/.test(err?.message)) throw new Error('this ComfyUI version has no job list (/api/jobs): please update it');
                throw err;
            }
        },
        /** Risorse del server: sistema (RAM, versioni) e dispositivi (GPU, VRAM). */
        systemStats() { return getJSON('/system_stats'); },
        /** Tempi di un prompt dalla sua storia: istanti (ms) di invio, inizio e fine esecuzione. */
        timing(historyItem) {
            const t = { created: historyItem?.prompt?.[3]?.create_time ?? null, start: null, end: null };
            for (const m of historyItem?.status?.messages ?? []) {
                const [name, data] = m || [];
                if (name === 'execution_start') t.start = data?.timestamp ?? null;
                else if (name === 'execution_success' || name === 'execution_error' || name === 'execution_interrupted') t.end = data?.timestamp ?? null;
            }
            return t;
        },

        /** URL di un file con il suo nome vero nel percorso (research_bridge): i caricatori 3D
         *  riconoscono il formato dall'estensione e un OBJ trova .mtl e texture accanto. */
        fileUrl({ filename, subfolder = '', type = 'output' }) {
            const rel = [subfolder, filename].filter(Boolean).join('/').split('/').map(encodeURIComponent).join('/');
            return `${base}/research/file/${encodeURIComponent(type)}/${rel}`;
        },
        viewUrl({ filename, subfolder = '', type = 'output' }) {
            return `${base}/view?filename=${encodeURIComponent(filename)}&subfolder=${encodeURIComponent(subfolder)}&type=${encodeURIComponent(type)}`;
        },
        loadImage(entry) {
            return new Promise((resolve, reject) => {
                const img = new Image();
                img.crossOrigin = 'anonymous';
                img.onload = () => resolve(img);
                img.onerror = () => reject(new Error(`ComfyUI image not loaded (${entry.filename})`));
                img.src = this.viewUrl(entry);
            });
        },

        ensureSocket,
        /** Ascolta i messaggi del WebSocket (apre la connessione se serve); restituisce la funzione per smettere. */
        on(fn) {
            listeners.add(fn);
            ensureSocket().catch(() => {});
            return () => listeners.delete(fn);
        },
        /** Ascolta lo stato dei Run: fn({ workflow, node, phase, text, position, percent, wait_s, exec_s }). */
        onRun(fn) {
            runListeners.add(fn);
            return () => runListeners.delete(fn);
        },
        emitRun(info) {
            for (const fn of [...runListeners]) { try { fn(info); } catch (e) { console.error('[ComfyUI client]', e); } }
        },
        /** Chiude la connessione e dimentica gli ascoltatori (chi ascolta si riaggancia in onStart). */
        close() {
            listeners.clear();
            runListeners.clear();
            clearTimeout(reconnectTimer); reconnectTimer = null;
            try { ws?.close(); } catch { /* ignora */ }
            ws = null; wsOpen = null;
        },
    };
}


// ═════════════════════════════════════════════════════════════════════════════
// Client «ReseArch AI server» per ComfyUI (2026-12-13, _doc/arch-server-ai-spark.md §15)
// ═════════════════════════════════════════════════════════════════════════════
// Context/Service type comfyui, mode proxy. Flussi del catalogo della piattaforma (api/ai_flows.php),
// eseguiti dalle macchine con ComfyUI attraverso la coda (api/ai_jobs.php, kind 'comfy'): il browser
// non parla con nessun ComfyUI. Stesse funzioni del client diretto usate da AI/ComfyUI/Run e Progress,
// più runFlow(); coda, job e risorse del singolo ComfyUI (Queue, Jobs, System) non ci sono.
const AI_JOBS = 'api/ai_jobs.php', AI_FLOWS = 'api/ai_flows.php';

/** Carica un'immagine come ingresso di un flusso ComfyUI della coda (AI/Job/Submit kind comfy): file_id. */
export async function aiUploadFlowImage(img, key = 'image', maxSide = 2048) {
    const { blob } = await imageToPng(img, maxSide);
    let res;
    try {
        res = await fetch(`${AI_JOBS}?action=upload_input&name=${encodeURIComponent(`${key}.png`)}`,
                          { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: blob });
    } catch { throw new Error('ReseArch AI server not reachable'); }
    const j = await res.json().catch(() => null);
    if (!j?.success) throw new Error(j?.error || `AI server: HTTP ${res.status}`);
    return j.data.file_id;
}

export function createAiComfyClient(jobClass = 'batch') {
    async function api(url, init = {}) {
        let res;
        try { res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...init }); }
        catch (err) { if (err?.name === 'AbortError') throw err; throw new Error('ReseArch AI server not reachable'); }
        const j = await res.json().catch(() => null);
        if (!j?.success) throw new Error(j?.error || `AI server: HTTP ${res.status}`);
        return j.data;
    }
    const post = (action, body) => api(`${AI_JOBS}?action=${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const runListeners = new Set();
    let workflows = [], workflowsAt = 0, workflowsInflight = null;
    const absUrl = (u) => new URL(u, (typeof window !== 'undefined' && window.location?.href) || 'http://localhost/').href;
    const notHere = (what) => () => Promise.reject(new Error(`${what}: not available with the ReseArch AI server (only with a ComfyUI of your own, mode direct)`));

    const client = {
        type: 'comfyui',
        url: 'ReseArch AI server',
        proxy: true,

        async check() {
            const l = await client.listWorkflows(true);
            const machines = new Set(l.flatMap(f => f.workers || []));
            return { version: `ReseArch AI server — ${l.length} flows, ${machines.size} machines` };
        },
        get cachedWorkflows() { return workflows; },
        /** Flussi del catalogo: [{ name, description, version, inputs, outputs, workers }]. */
        listWorkflows(force = false) {
            if (workflowsInflight) return workflowsInflight;
            if (!force && workflowsAt && Date.now() - workflowsAt < WORKFLOWS_TTL) return Promise.resolve(workflows);
            workflowsInflight = api(`${AI_FLOWS}?action=list`)
                .then(d => { workflows = (d?.flows ?? []).filter(f => f.enabled !== false); workflowsAt = Date.now(); return workflows; })
                .finally(() => { workflowsInflight = null; });
            return workflowsInflight;
        },
        async getWorkflow(name) {
            const f = (await client.listWorkflows()).find(x => x.name === name)
                   ?? (await client.listWorkflows(true)).find(x => x.name === name);
            if (!f) throw new Error(`flow "${name}" not in the ReseArch catalog (AI tools → ComfyUI flows)`);
            return f;
        },

        /**
         * Esegue un flusso nella coda. values: { key: testo | numero | immagine }; un valore null resta quello
         * di prova del flusso. onStatus({ phase, text, worker, wait_s, exec_s }). Ritorna { key: valore pronto }
         * (immagine caricata, URL per modelli 3D e profondità, testo, numero). signal annulla il lavoro.
         */
        async runFlow(name, values, { maxSide = 0, signal, onStatus, onJob } = {}) {
            const def = await client.getWorkflow(name);
            const plain = {}, files = {};
            for (const inp of def.inputs) {
                const v = values[inp.key];
                if (v == null) continue;
                if (inp.kind === 'image') {
                    onStatus?.({ phase: 'preparing', text: `sending image "${inp.key}"…` });
                    const { blob } = await imageToPng(v, maxSide);
                    const d = await api(`${AI_JOBS}?action=upload_input&name=${encodeURIComponent(`${inp.key}.png`)}`,
                                        { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: blob, signal });
                    files[inp.key] = d.file_id;
                } else if (inp.kind === 'number') {
                    const n = Number(v);
                    if (!Number.isFinite(n)) throw new Error(`"${inp.key}" is not a number`);
                    plain[inp.key] = n;
                } else {
                    plain[inp.key] = String(v);
                }
            }
            if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
            const { job_id: id } = await post('submit', { class: jobClass, kind: 'comfy', model: 'comfy:' + name,
                                                          params: { flow: name, values: plain, files } });
            onJob?.(id);
            const cancel = () => { post('cancel', { id }).catch(() => {}); };
            signal?.addEventListener('abort', cancel, { once: true });
            try {
                const t0 = Date.now();
                let startedAt = null;
                for (;;) {
                    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
                    const [s] = await api(`${AI_JOBS}?action=statuses&ids=${id}`, { signal });
                    if (s.status === 'queued') {
                        onStatus?.({ phase: 'queued', text: `queued ${Math.round((Date.now() - t0) / 1000)} s`, wait_s: (Date.now() - t0) / 1000 });
                    } else if (s.status === 'running') {
                        startedAt ??= Date.now();
                        onStatus?.({ phase: 'running', worker: s.worker, text: `running on ${s.worker} · ${Math.round((Date.now() - startedAt) / 1000)} s`,
                                     wait_s: (startedAt - t0) / 1000, exec_s: (Date.now() - startedAt) / 1000 });
                    } else if (s.status === 'done') {
                        const outs = s.result?.outputs ?? {};
                        const ready = {};
                        for (const o of def.outputs) {
                            const r = outs[o.key];
                            if (!r || r.error) { ready[o.key] = null; continue; }
                            if (o.kind === 'image') ready[o.key] = await client.loadImage(r);
                            else if (o.kind === 'model' || o.kind === 'depth') ready[o.key] = absUrl(r.url);
                            else if (o.kind === 'number') ready[o.key] = Number(r.value);
                            else ready[o.key] = String(r.value ?? '');
                        }
                        const execS = startedAt ? (Date.now() - startedAt) / 1000 : (s.result?.stats?.duration_s ?? null);
                        return { outputs: ready, worker: s.worker, wait_s: startedAt ? (startedAt - t0) / 1000 : null, exec_s: execS };
                    } else if (s.status === 'cancelled') {
                        throw new DOMException('Aborted', 'AbortError');
                    } else {
                        throw new Error(`AI server: ${s.message || s.status}`);
                    }
                    await new Promise(r => setTimeout(r, 1500));
                }
            } finally {
                signal?.removeEventListener('abort', cancel);
            }
        },
        cancelJob(id) { return post('cancel', { id }).catch(() => {}); },
        loadImage(r) {
            return new Promise((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = () => reject(new Error(`result image not loaded (${r.name || r.url})`));
                img.src = absUrl(r.url);
            });
        },

        // nodi che parlano con un ComfyUI preciso: non con la coda
        getQueue: notHere('ComfyUI queue'), getJobs: notHere('ComfyUI jobs'), systemStats: notHere('ComfyUI system'),
        history: notHere('ComfyUI history'), queuePrompt: notHere('ComfyUI queue'),
        cancel() { return Promise.resolve(); },
        ensureSocket() { return Promise.reject(new Error('no WebSocket with the ReseArch AI server')); },
        on() { return () => {}; },
        onRun(fn) { runListeners.add(fn); return () => runListeners.delete(fn); },
        emitRun(info) { for (const fn of [...runListeners]) { try { fn(info); } catch (e) { console.error('[AI ComfyUI client]', e); } } },
        close() { runListeners.clear(); },
    };
    return client;
}
