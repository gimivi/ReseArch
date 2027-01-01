// app/shared/mcp-live.mjs — la dashboard collegata all'assistente (_doc/arch-mcp.md §9)
//
// Interruttore «Assistente collegato» (#btnMcpLive, ui/foother.php). Acceso: la pagina apre una sessione
// live (api/mcp_live.php connect), chiede i comandi ogni ~1,5 s mandando l'elenco dei pannelli, li esegue
// e risponde. I comandi li scrive api/mcp.php (strumenti live_*) per lo STESSO utente; accendere
// l'interruttore è il consenso. Spento (o pagina chiusa) = sessione chiusa.
//
// Comandi: open_dashboard {dshp_id} · open_object {obj_id, panel, models} ·
//          test_flow {flow_id, panel, obj_id?, wait_s} · report {panel?, screenshot} ·
//          data_write {sql, reason, statements}: l'assistente chiede di modificare il database dei dati
//          (strumento MCP data_execute, arch-mcp.md §25). La finestra mostra la spiegazione e il testo SQL
//          per intero; «Esegui» manda SOLO la conferma (api/mcp_live.php data_write): il server esegue il
//          testo che ha conservato lui, non quello della pagina. «Annulla» o Esc: nulla cambia.
//
// Prova di un flow: il flow (anche una bozza) si legge con fleLoad (regole di flows_tool.php load) e si
// aggiunge alla PROSSIMA apertura dell'oggetto (FLE-api.mjs fleListForObject, __raTrialFlows); l'oggetto
// si riapre (openObjectInPanel force). Durante la prova le scritture della pagina (fetch non GET) si
// fermano su una conferma: Procedi · Salta · Procedi tutte · Salta tutte. È una protezione pratica, non
// una barriera: un nodo Script può fare richieste in altri modi; il codice gira comunque con i permessi
// dell'utente, come quando apre un flow a mano.

import { openObjectInPanel } from "./panel-flow.mjs";

const EP = 'api/mcp_live.php';
const POLL_MS = 1500;
// richieste di servizio della pagina che non sono «scritture» del flow
// (log_view: registro dell'apertura di un oggetto nel pannello, template_XXX.mjs)
const WRITE_EXEMPT = /\/api\/(mcp_live|heartbeat|active_users|csp_report|log_tool|log_view|a11y_feedback)\.php/;

const tr = (k, p) => (typeof window.t === 'function' ? window.t(k, p) : k);

const state = {
  on: false, liveId: 0, pageKey: '', timer: null, busy: false,
  errors: [],                 // [{t, level, msg}] dal collegamento o dall'ultimo report
  footers: new Map(),         // panel → [{t, status, hints}]
  trial: null,                // {flowName} durante una prova
  policy: 'ask',              // 'ask' | 'all' | 'none' per le scritture durante la prova
  origFetch: null,
  btn: null, banner: null,
};

// ── pannelli ─────────────────────────────────────────────────────────────────
function panelEls() {
  const root = document.getElementById('panelRoot') || document;
  return [...root.querySelectorAll('.panel')].map(el => ({ el, r: el.getBoundingClientRect() }))
    .filter(p => p.r.width > 0 && p.r.height > 0)
    .sort((a, b) => (Math.round(a.r.top / 10) - Math.round(b.r.top / 10)) || (a.r.left - b.r.left))
    .map(p => p.el);
}
function panelInfo() {
  return panelEls().map((el, i) => {
    const s = el._wmLeaf?.savedState ?? {};
    const r = el.getBoundingClientRect();
    return { index: i, obj_id: s.objectId ?? null, app: el.dataset.currentApp || '', name: el.dataset.currentObjectName || '',
             models: Array.isArray(s.selectedModelIds) ? s.selectedModelIds : null,
             x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  });
}
function panelAt(i) {
  const el = panelEls()[Number(i) || 0];
  if (!el) throw new Error(`panel ${i} not found (see live_status)`);
  return el;
}

// ── raccolta di errori e messaggi del footer ─────────────────────────────────
function pushError(level, args) {
  const msg = args.map(a => (a instanceof Error ? (a.stack || a.message) : (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })()))).join(' ');
  state.errors.push({ t: new Date().toISOString().slice(11, 19), level, msg: msg.slice(0, 800) });
  if (state.errors.length > 100) state.errors.splice(0, state.errors.length - 100);
}
let hooksInstalled = false;
function installHooks() {
  if (hooksInstalled) return;
  hooksInstalled = true;
  for (const level of ['error', 'warn']) {
    const orig = console[level].bind(console);
    console[level] = (...args) => { if (state.on) pushError(level, args); orig(...args); };
  }
  window.addEventListener('error', (e) => { if (state.on) pushError('page', [e.message + (e.filename ? ` (${e.filename}:${e.lineno})` : '')]); });
  window.addEventListener('unhandledrejection', (e) => { if (state.on) pushError('promise', [e.reason]); });
  // footer dei pannelli: i messaggi spariscono dopo 15 s, si tiene la storia
  new MutationObserver(() => {
    if (!state.on) return;
    for (const el of panelEls()) {
      const st = el.querySelector('.pf-status')?.textContent?.trim() || '';
      const hi = el.querySelector('.pf-hints')?.textContent?.trim() || '';
      if (!st && !hi) continue;
      const log = state.footers.get(el) ?? [];
      const last = log[log.length - 1];
      if (!last || last.status !== st || last.hints !== hi) {
        log.push({ t: new Date().toISOString().slice(11, 19), status: st, hints: hi });
        if (log.length > 30) log.shift();
        state.footers.set(el, log);
      }
    }
  }).observe(document.getElementById('panelRoot') || document.body, { subtree: true, childList: true, characterData: true });
  // scritture durante la prova: conferma
  state.origFetch = window.fetch.bind(window);
  window.fetch = guardedFetch;
}

// ── scritture con conferma ───────────────────────────────────────────────────
async function guardedFetch(input, init) {
  const orig = state.origFetch;
  if (!state.on || !state.trial) return orig(input, init);
  const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (method === 'GET' || method === 'HEAD') return orig(input, init);
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (url.origin === location.origin && WRITE_EXEMPT.test(url.pathname)) return orig(input, init);
  let action = url.searchParams.get('action') || '';
  if (!action && typeof init?.body === 'string') { try { action = JSON.parse(init.body)?.action || ''; } catch { /* non JSON */ } }
  const what = `${method} ${url.origin === location.origin ? url.pathname.replace(/^.*\/(api|ui)\//, '$1/') : url.host}${action ? ' · ' + action : ''}`;
  let go = state.policy === 'all';
  if (state.policy === 'ask') {
    const ans = await askWrite(what);
    if (ans === 'all') state.policy = 'all';
    if (ans === 'none') state.policy = 'none';
    go = ans === 'yes' || ans === 'all';
  }
  pushError('write', [`${go ? 'allowed' : 'skipped'}: ${what}`]);
  if (go) return orig(input, init);
  return new Response(JSON.stringify({ ok: false, success: false, error: tr('mcp_live.skipped') }),
                      { status: 409, headers: { 'Content-Type': 'application/json' } });
}

function askWrite(what) {
  return new Promise((resolve) => {
    const dlg = document.createElement('div');
    dlg.className = 'mcp-live-ask';
    dlg.setAttribute('role', 'alertdialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'mcpLiveAskT');
    dlg.style.cssText = 'position:fixed;left:50%;top:20%;transform:translateX(-50%);z-index:3000;max-width:min(520px,92vw);'
      + 'background:var(--bs-body-bg);color:var(--bs-body-color);border:1px solid var(--bs-border-color);border-radius:8px;'
      + 'box-shadow:0 8px 30px rgba(0,0,0,.35);padding:14px 16px';
    const h = document.createElement('div');
    h.id = 'mcpLiveAskT'; h.className = 'fw-semibold mb-1';
    h.textContent = tr('mcp_live.ask_title', { flow: state.trial?.flowName || '' });
    const p = document.createElement('code');
    p.className = 'd-block small text-break mb-2';
    p.textContent = what;
    const row = document.createElement('div');
    row.className = 'd-flex flex-wrap gap-2';
    const mk = (label, cls, val) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-sm ' + cls; b.textContent = tr(label);
      b.addEventListener('click', () => { dlg.remove(); resolve(val); });
      row.appendChild(b);
      return b;
    };
    const first = mk('mcp_live.ask_yes', 'btn-primary', 'yes');
    mk('mcp_live.ask_no', 'btn-outline-secondary', 'no');
    mk('mcp_live.ask_all', 'btn-outline-primary', 'all');
    mk('mcp_live.ask_none', 'btn-outline-danger', 'none');
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') { dlg.remove(); resolve('no'); } });
    dlg.append(h, p, row);
    document.body.appendChild(dlg);
    first.focus();
  });
}

function askData(p) {
  return new Promise((resolve) => {
    const dlg = document.createElement('div');
    dlg.className = 'mcp-live-ask';
    dlg.setAttribute('role', 'alertdialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-labelledby', 'mcpLiveDataT');
    dlg.setAttribute('aria-describedby', 'mcpLiveDataR');
    dlg.style.cssText = 'position:fixed;left:50%;top:10%;transform:translateX(-50%);z-index:3000;width:min(760px,94vw);'
      + 'background:var(--bs-body-bg);color:var(--bs-body-color);border:1px solid var(--bs-border-color);border-radius:8px;'
      + 'box-shadow:0 8px 30px rgba(0,0,0,.35);padding:14px 16px';
    const h = document.createElement('div');
    h.id = 'mcpLiveDataT'; h.className = 'fw-semibold mb-1';
    h.textContent = tr('mcp_live.data_title');
    const r = document.createElement('p');
    r.id = 'mcpLiveDataR'; r.className = 'mb-1';
    r.textContent = String(p.reason || '');
    const info = document.createElement('div');
    info.className = 'small text-body-secondary mb-1';
    info.textContent = tr('mcp_live.data_info', { n: Number(p.statements) || 0, db: String(p.database || p.db || '') });
    const ta = document.createElement('textarea');
    ta.readOnly = true; ta.className = 'form-control form-control-sm font-monospace mb-2';
    ta.style.cssText = 'height:min(45vh,420px);white-space:pre;font-size:.8rem';
    ta.value = String(p.sql || '');
    ta.setAttribute('aria-label', tr('mcp_live.data_sql'));
    const row = document.createElement('div');
    row.className = 'd-flex flex-wrap gap-2 justify-content-end';
    const mk = (label, cls, val) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-sm ' + cls; b.textContent = tr(label);
      b.addEventListener('click', () => { dlg.remove(); resolve(val); });
      row.appendChild(b);
      return b;
    };
    const no = mk('mcp_live.data_cancel', 'btn-outline-secondary', false);
    mk('mcp_live.data_run', 'btn-danger', true);
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape') { dlg.remove(); resolve(false); } });
    dlg.append(h, r, info, ta, row);
    document.body.appendChild(dlg);
    no.focus();                         // il tasto predefinito è «Annulla»: eseguire richiede un clic voluto
  });
}

function setTrial(flowName) {
  state.trial = flowName ? { flowName } : null;
  state.policy = 'ask';
  if (!state.banner) {
    const b = document.createElement('div');
    b.setAttribute('role', 'status');
    b.style.cssText = 'position:fixed;left:50%;bottom:44px;transform:translateX(-50%);z-index:2500;display:none;gap:8px;align-items:center;'
      + 'background:var(--bs-warning-bg-subtle,#fff3cd);color:var(--bs-body-color);border:1px solid var(--bs-warning-border-subtle,#ffe69c);'
      + 'border-radius:6px;padding:4px 10px;font-size:.85rem';
    const span = document.createElement('span');
    const end = document.createElement('button');
    end.type = 'button'; end.className = 'btn btn-sm btn-outline-secondary py-0';
    end.textContent = tr('mcp_live.end_trial');
    end.addEventListener('click', () => setTrial(null));
    b.append(span, end);
    document.body.appendChild(b);
    state.banner = b;
  }
  state.banner.style.display = state.trial ? 'flex' : 'none';
  if (state.trial) state.banner.firstChild.textContent = tr('mcp_live.trial_banner', { flow: flowName });
}

// ── resoconto ────────────────────────────────────────────────────────────────
async function screenshot(el) {
  try {
    if (!window.html2canvas) {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';
        s.onload = resolve; s.onerror = () => reject(new Error('html2canvas not loaded'));
        document.head.appendChild(s);
      });
    }
    const full = await window.html2canvas(el, { scale: 1, useCORS: true, allowTaint: true, logging: false });
    // canvas WebGL (TJS…): html2canvas li vede vuoti; quelli con l'aggancio _raCapture() danno il loro
    // fotogramma, che si disegna nella stessa posizione (model_TJS.mjs)
    const er = el.getBoundingClientRect();
    const k = full.width / Math.max(1, er.width);
    const ctx = full.getContext('2d');
    for (const c of el.querySelectorAll('canvas')) {
      if (typeof c._raCapture !== 'function') continue;
      const r = c.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      try {
        const url = c._raCapture('image/png');
        if (!url) continue;
        const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
        ctx.drawImage(img, (r.left - er.left) * k, (r.top - er.top) * k, r.width * k, r.height * k);
      } catch (e) { /* un canvas che non si lascia leggere resta come l'ha disegnato html2canvas */ }
    }
    const W = Math.min(1000, full.width), H = Math.round(W * full.height / full.width);
    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    out.getContext('2d').drawImage(full, 0, 0, W, H);
    return out.toDataURL('image/jpeg', 0.7);
  } catch (e) {
    return null;
  }
}
async function report(panelIdx, withShot) {
  const el = panelIdx == null ? null : panelAt(panelIdx);
  const out = { panels: panelInfo(), errors: state.errors.splice(0) };
  if (el) {
    out.panel = panelInfo().find(p => p.index === Number(panelIdx)) ?? null;
    out.footer = { status: el.querySelector('.pf-status')?.textContent?.trim() || '',
                   hints: el.querySelector('.pf-hints')?.textContent?.trim() || '',
                   history: state.footers.get(el) ?? [] };
  }
  if (withShot) out.screenshot = await screenshot(el || document.getElementById('panelRoot') || document.body);
  return out;
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ── comandi ──────────────────────────────────────────────────────────────────
async function run(cmd) {
  const p = cmd.payload || {};
  switch (cmd.command) {
    case 'open_dashboard': {
      const m = await import('../dashboard_cfg.mjs');
      await m.restoreConfig(Number(p.dshp_id));
      await sleep(2500);
      return { opened: Number(p.dshp_id), panels: panelInfo() };
    }
    case 'open_object': {
      const el = panelAt(p.panel);
      const ok = await openObjectInPanel(el, Number(p.obj_id), Array.isArray(p.models) && p.models.length ? p.models : null);
      await sleep(1500);
      return { opened: ok, note: ok ? '' : 'already open with the same models, or not visible', panels: panelInfo() };
    }
    case 'test_flow': {
      const el = panelAt(p.panel);
      const saved = el._wmLeaf?.savedState ?? {};
      const objId = Number(p.obj_id || saved.objectId || 0);
      if (!(objId > 0)) throw new Error('the panel has no object: open one first (live_open_object)');
      const { fleLoad } = await import('../FLE_sub_modules/FLE-api.mjs');
      const res = await fleLoad(Number(p.flow_id));
      if (!res?.ok) throw new Error(res?.error || 'flow not readable');
      const f = res.data || {};
      if (!f.flow_fle) throw new Error(f.flow_unavailable_reason || 'flow has no runnable version for you');
      globalThis.__raTrialFlows ??= new Map();
      globalThis.__raTrialFlows.set(objId, { flow_id: Number(f.flow_id), flow_name: f.flow_name, flow_role: 'behavior',
                                             flow_fle: f.flow_fle, flow_version: f.flow_version });
      state.errors.length = 0;
      state.footers.delete(el);
      setTrial(String(f.flow_name || ('#' + f.flow_id)));
      const models = Array.isArray(saved.selectedModelIds) ? saved.selectedModelIds : null;
      const opened = await openObjectInPanel(el, objId, models, { force: true });
      if (!opened) globalThis.__raTrialFlows.delete(objId);
      await sleep(Math.max(1, Math.min(30, Number(p.wait_s) || 5)) * 1000);
      return { flow_id: Number(f.flow_id), obj_id: objId, opened, writes_policy: state.policy, ...(await report(p.panel, true)) };
    }
    case 'report':
      return await report(p.panel ?? null, p.screenshot !== false);
    case 'data_write': {
      const ok = await askData(p);
      // la risposta la salva il server (esito della scrittura o annullamento): niente «result» dalla pagina
      await post({ action: 'data_write', live_id: state.liveId, page_key: state.pageKey, cmd_id: cmd.cmd_id, confirm: ok });
      return { __handled: true };
    }
  }
  throw new Error('unknown command ' + cmd.command);
}

// ── collegamento ─────────────────────────────────────────────────────────────
async function post(body) {
  const r = await (state.origFetch || window.fetch)(EP, { method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!j?.success) { const e = new Error(j?.error || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return j.data;
}

async function poll() {
  state.timer = null;
  if (!state.on) return;
  if (!state.busy) {
    try {
      const d = await post({ action: 'poll', live_id: state.liveId, page_key: state.pageKey, panels: panelInfo() });
      const cmd = d?.command;
      if (cmd) {
        state.busy = true;
        let status = 'done', result;
        try { result = await run(cmd); }
        catch (e) { status = 'error'; result = { error: e.message || String(e) }; }
        finally { state.busy = false; }
        if (!result?.__handled) {
          try { await post({ action: 'result', live_id: state.liveId, page_key: state.pageKey, cmd_id: cmd.cmd_id, status, result }); }
          catch (e) { console.warn('[mcp-live] result:', e.message); }
        }
      }
    } catch (e) {
      if (e.status === 409 || e.status === 401 || e.status === 403) { setOn(false, true); return; }
    }
  }
  if (state.on) state.timer = setTimeout(poll, POLL_MS);
}

function paint() {
  const b = state.btn;
  if (!b) return;
  b.classList.toggle('text-success', state.on);
  b.setAttribute('aria-pressed', state.on ? 'true' : 'false');
  const label = tr(state.on ? 'mcp_live.on' : 'mcp_live.off');
  b.title = label;
  b.setAttribute('aria-label', label);
}

async function setOn(on, silent = false) {
  if (on) {
    try {
      installHooks();
      const d = await post({ action: 'connect' });
      state.liveId = d.live_id; state.pageKey = d.page_key; state.on = true;
      state.errors.length = 0;
      paint();
      poll();
    } catch (e) {
      alert(tr('mcp_live.err_connect', { msg: e.message }));
    }
    return;
  }
  const was = state.on;
  state.on = false;
  setTrial(null);
  if (state.timer) clearTimeout(state.timer);
  paint();
  if (was && !silent) { try { await post({ action: 'disconnect', live_id: state.liveId, page_key: state.pageKey }); } catch { /* già chiusa */ } }
}

export function initMcpLive() {
  const b = document.getElementById('btnMcpLive');
  if (!b) return;
  state.btn = b;
  paint();
  b.addEventListener('click', () => setOn(!state.on));
  // pagina chiusa o ricaricata: sessione chiusa (altrimenti scade da sola dopo 20 s)
  window.addEventListener('pagehide', () => {
    if (!state.on) return;
    try {
      navigator.sendBeacon(EP, new Blob([JSON.stringify({ action: 'disconnect', live_id: state.liveId, page_key: state.pageKey })],
                                        { type: 'application/json' }));
    } catch { /* niente */ }
  });
}
