// js/ai-assistant.mjs
// Finestra Assistente (ui/modal_ai_assistant.php): domanda → api/ai_help.php?action=ask
// → risposta in streaming da api/stream/ai_job.php, con le fonti delle guide.
// Cronologia solo in questa pagina; niente sul server oltre alla coda (che non conserva).

const tr = (k, p) => (typeof window.t === 'function' ? window.t(k, p) : k);
const STREAM = 'api/stream/ai_job.php';

const $ = (id) => document.getElementById(id);
const log = $('aiAsstLog'), live = $('aiAsstLive'), form = $('aiAsstForm');
const input = $('aiAsstQuestion'), btnSend = $('aiAsstSend'), btnStop = $('aiAsstStop');
const modal = $('modalAiAssistant');

let current = null;   // { ctrl, jobId }

async function postJson(url, body) {
    let res;
    try {
        res = await fetch(url, { method: 'POST', cache: 'no-store', credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch { throw new Error(tr('modal.ai_assistant.unreachable')); }
    const raw = await res.text();
    let j = null;
    try { j = JSON.parse(raw); } catch { /* risposta non JSON */ }
    if (!j?.success) throw new Error(j?.error || `HTTP ${res.status}: ${raw.replace(/<[^>]+>/g, '').trim().slice(0, 300)}`);
    return j.data;
}

async function streamJob(id, signal, onText) {
    let text = '', o = 0, ot = 0;
    for (;;) {
        const res = await fetch(`${STREAM}?id=${id}&o=${o}&ot=${ot}`, { cache: 'no-store', credentials: 'same-origin', signal });
        if (!res.ok || !(res.headers.get('content-type') || '').includes('ndjson')) {
            const j = await res.json().catch(() => null);
            throw new Error(j?.error || `HTTP ${res.status}`);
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
                if (ev.t === 'text') { text += ev.d; onText(text); }
                else if (ev.t === 'think') { ot += new TextEncoder().encode(ev.d).length; }
                else if (ev.t === 'reconnect') { o = ev.o; ot = ev.ot; again = true; }
                else if (ev.t === 'end') {
                    reader.cancel().catch(() => {});
                    if (ev.status === 'done') {
                        const c = ev.result?.message?.content;
                        return typeof c === 'string' && c ? c : text;
                    }
                    if (ev.status === 'cancelled') throw new DOMException('Aborted', 'AbortError');
                    throw new Error(ev.message || ev.status);
                }
            }
            if (done) break;
        }
        if (!again) throw new Error(tr('modal.ai_assistant.interrupted'));
    }
}

function addBubble(cls, text) {
    const el = document.createElement('div');
    el.className = cls;
    el.textContent = text;
    log.appendChild(el);
    el.scrollIntoView({ block: 'end' });
    return el;
}

function addSources(el, sources) {
    if (!Array.isArray(sources) || !sources.length) return;
    const ol = document.createElement('ol');
    ol.className = 'ai-src';
    const title = document.createElement('div');
    title.className = 'small fw-semibold mt-2';
    title.textContent = tr('modal.ai_assistant.sources');
    for (const s of sources) {
        const li = document.createElement('li');
        li.value = s.n;
        // le schede dei nodi dei flow non hanno una pagina da aprire (url vuoto): solo testo
        const a = document.createElement(s.url ? 'a' : 'span');
        if (s.url) {
            a.href = s.url;
            a.target = '_blank';
            a.rel = 'noopener';
        }
        a.textContent = [s.title, s.section].filter(Boolean).join(' — ') || s.file;
        li.appendChild(a);
        ol.appendChild(li);
    }
    el.append(title, ol);
}

function setBusy(b) {
    btnSend.disabled = b;
    input.disabled = b;
    btnStop.classList.toggle('d-none', !b);
}

async function ask(question) {
    addBubble('ai-q', question);
    const ans = addBubble('ai-a', tr('modal.ai_assistant.searching'));
    const ctrl = new AbortController();
    current = { ctrl, jobId: 0 };
    setBusy(true);
    live.textContent = tr('modal.ai_assistant.searching');
    try {
        const { job_id, sources } = await postJson('api/ai_help.php?action=ask', { question });
        current.jobId = job_id;
        if (ctrl.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        ans.textContent = tr('modal.ai_assistant.waiting');
        const text = await streamJob(job_id, ctrl.signal, (t) => {
            ans.textContent = t;
            ans.scrollIntoView({ block: 'end' });
        });
        ans.textContent = text;
        addSources(ans, sources);
        live.textContent = text;
    } catch (e) {
        if (e?.name === 'AbortError') {
            const placeholder = [tr('modal.ai_assistant.searching'), tr('modal.ai_assistant.waiting')].includes(ans.textContent);
            ans.textContent = (placeholder ? '' : ans.textContent + '\n') + tr('modal.ai_assistant.stopped');
        } else {
            ans.classList.add('ai-err');
            ans.textContent = e?.message || String(e);
            live.textContent = ans.textContent;
        }
    } finally {
        current = null;
        setBusy(false);
        input.focus();
    }
}

function stop() {
    if (!current) return;
    const { ctrl, jobId } = current;
    ctrl.abort();
    if (jobId) postJson('api/ai_jobs.php?action=cancel', { id: jobId }).catch(() => {});
}

form?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const q = input.value.trim();
    if (!q || current) return;
    input.value = '';
    ask(q);
});

input?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault();
        form.requestSubmit();
    }
});

btnStop?.addEventListener('click', stop);
$('aiAsstClear')?.addEventListener('click', () => { if (!current) log.replaceChildren(); });
modal?.addEventListener('shown.bs.modal', () => input?.focus());
