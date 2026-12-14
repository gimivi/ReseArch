// app/shared/remote-hub.mjs — telecomando dal cellulare, a livello di PAGINA (_doc/arch-iot-dispositivi.md §13.7)
//
// Il QR code si apre dal menu di destra di un pannello (qualsiasi App, voce aggiunta da
// template_XXX.mjs) e all'inizio il cellulare comanda quel pannello. Il collegamento però
// appartiene alla pagina: se il pannello si chiude o si carica un'altra configurazione della
// dashboard il cellulare resta collegato e sceglie un altro pannello (con un solo pannello lo
// riprende da solo). Più cellulari: uno per pannello.
//
// Cosa offre un pannello:
//   panel.dataset.raRemote, panel._raRemoteMenus      menu (template_XXX.mjs, tutte le App)
//   panel._raRemoteController                         movimento e puntatore (per ora solo TJS:
//                                                     TJS_sub_modules/TJS-remote-orient.mjs)
// Il controller riceve un "collegamento" proprio (proxy): on('orient'|'state'), setMode, close
// (= scollega il cellulare) e detachPanel (= il pannello se ne va, il cellulare resta).
//
//   remotePanelReady(panel)      da template_XXX.mjs dopo ogni render
//   remoteOpenDialog(panel)      finestra: QR code o stato e comandi
//   remoteResumeAfterReload()    da dashboard.php all'avvio: ricollega i cellulari (§13.8)
//
// Tasti F1-F4 (§13.10): per tutte le App, nodi ReseArch/Remote/Button dei flow del pannello
// comandato (panel-flow.mjs → flowRemoteButtons). Le pressioni arrivano come contatori nel
// messaggio veloce (un tocco non si perde); le etichette dei nodi vanno al cellulare.
//
// Ripresa (§13.8): appena collegato, il computer manda al cellulare un codice di ripresa (sul
// canale cifrato) e lo tiene in sessionStorage. Se la pagina si ricarica (cambio di ricerca o WP
// dal telefono, F5) il computer deposita una nuova offerta con quel codice e il cellulare, che lo
// conosce, la trova e risponde: nessun nuovo QR code. Il codice cambia a ogni collegamento.

import { t } from "./i18n.mjs";
import qrcode from "../../lib/qrcode/qrcode.mjs";
import { remoteApi } from "./remote-proto.mjs";
import { RemoteLink } from "./remote-input.mjs";
import { remoteBuildMenus, remoteCreateEcho } from "./remote-menus.mjs";
import { flowRemoteButtons } from "./panel-flow.mjs";

const POLL_MS = 1000;
const RESUME_KEY  = 'raRemoteResume';     // sessionStorage: codici di ripresa dei cellulari collegati
const RESUME_WAIT = 90000;                // il cellulare riprova per 90 s
let unloading = false;
window.addEventListener('pagehide', () => { unloading = true; });

const _hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
function _resumeList() {
  try { const a = JSON.parse(sessionStorage.getItem(RESUME_KEY) || '[]'); return Array.isArray(a) ? a.filter((k) => /^[0-9a-f]{64}$/.test(k)) : []; }
  catch { return []; }
}
function _resumeSave(list) {
  try { sessionStorage.setItem(RESUME_KEY, JSON.stringify([...new Set(list)])); } catch { /* noop */ }
}
const sessions = new Set();
const _ids = new WeakMap();
let _idSeq = 0;
let _tick = 0;

// ─────────────────────────────────────────────────────────────────────────────
// Pannelli della pagina
// ─────────────────────────────────────────────────────────────────────────────
function panelId(panel) {
  if (!_ids.has(panel)) _ids.set(panel, `p${++_idSeq}`);
  return _ids.get(panel);
}
const panelLabel = (panel) => panel?.dataset?.currentObjectName || panel?.dataset?.currentApp || '';
const panelApp = (panel) => panel?.dataset?.currentApp || '';
const panelBody = (panel) => panel?.querySelector?.(':scope .panel-body') ?? null;

/** Pannelli che si possono comandare (in pagina, con un oggetto aperto). */
export function remotePanels() {
  return [...document.querySelectorAll('[data-ra-remote]')].filter((p) => p.isConnected && p._raRemoteMenus);
}
const sessionOf = (panel) => [...sessions].find((s) => s.panel === panel) ?? null;

// ─────────────────────────────────────────────────────────────────────────────
// Collegamento visto dal controller del pannello
// ─────────────────────────────────────────────────────────────────────────────
function makeProxy(s) {
  const ls = { orient: new Set(), state: new Set() };
  let released = false;
  const unO = s.link.on('orient', (o) => { for (const cb of [...ls.orient]) cb(o); });
  const unS = s.link.on('state', (st) => { for (const cb of [...ls.state]) cb(st); });
  const proxy = {
    get state() { return released ? 'closed' : s.link.state; },
    get rtt() { return s.link.rtt; },
    get last() { return s.link.last; },
    get info() { return s.link.info; },
    on(type, cb) { ls[type]?.add(cb); return () => ls[type]?.delete(cb); },
    setMode(m) { if (!released) { s.link.setMode(m); } },
    send(obj) { if (!released) s.link.send(obj); },
    /** Scollega il cellulare (pulsante Scollega). */
    close() { if (!released) disconnect(s, { bye: true }); },
    /** Il pannello se ne va: il cellulare resta collegato alla pagina. */
    detachPanel() { if (!released) controllerGone(s); },
    _release() {
      if (released) return;
      released = true;
      unO(); unS();
      for (const cb of [...ls.state]) cb('closed');
    },
  };
  return proxy;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sessioni (un cellulare collegato)
// ─────────────────────────────────────────────────────────────────────────────
function addSession(link) {
  const s = {
    link, panel: null, proxy: null, badge: null, menus: null, rev: 0, lastMenuJson: '', echo: remoteCreateEcho(), closed: false,
    fkB: 0, fkP: null, fkHeld: [null, null, null, null], fkJson: '',   // tasti F1-F4
  };
  sessions.add(s);
  // codice di ripresa: al cellulare (canale cifrato) e nella sessione della scheda
  s.resume = _hex(32);
  _resumeSave([..._resumeList(), s.resume]);
  link.sendRel({ t: 'resume', key: s.resume });
  link.sendRel({ t: 'where', ...where() });
  link.on('rel', (m) => onRel(s, m));
  link.on('orient', (o) => onFKeys(s, o));
  link.on('state', (st) => { if (st === 'closed') disconnect(s); else s.badge?.paint(); });
  if (!_tick) _tick = setInterval(prune, 1000);
  return s;
}

function disconnect(s, { bye = false } = {}) {
  if (s.closed) return;
  // pagina che si ricarica: il codice di ripresa resta, il cellulare si ricollegherà
  if (unloading) return;
  if (bye) s.link.sendRel({ t: 'bye' });     // scollegato da qui: il cellulare non riprova
  fkReleaseAll(s);
  s.closed = true;
  _resumeSave(_resumeList().filter((k) => k !== s.resume));
  releaseTarget(s);
  sessions.delete(s);
  s.link.close();
  if (!sessions.size) { clearInterval(_tick); _tick = 0; }
}

/** Il cellulare comanda questo pannello. */
function attachTarget(s, panel) {
  if (s.closed) return;
  if (s.panel !== panel) {
    releaseTarget(s);
    const other = sessionOf(panel);          // un pannello, un cellulare
    if (other) { releaseTarget(other); sendPanels(other); }
    s.panel = panel;
  }
  bindPanel(s);
  sendPanels(s);
  sendMenu(s, true);
}

/** Controller ed etichetta del pannello comandato (anche dopo un nuovo render dello stesso pannello). */
function bindPanel(s) {
  const panel = s.panel;
  if (!panel) return;
  const c = panel._raRemoteController ?? null;
  if (c && !s.proxy) {
    s.proxy = makeProxy(s);
    c.attach(s.proxy);
  }
  if (!s.badge || !s.badge.isConnected()) {
    s.badge?.remove();
    const body = panelBody(panel);
    s.badge = body ? remoteBadge(body, s, () => remoteOpenDialog(panel)) : null;
  }
  s.link.setTarget(panelLabel(panel), c ? c.mode : 'none', panelApp(panel));
  sendFKeys(s, true);
}

function releaseTarget(s) {
  fkReleaseAll(s);
  s.fkP = null; s.fkJson = '';
  s.echo.close();
  if (s.proxy) { const p = s.proxy; s.proxy = null; p._release(); }
  s.badge?.remove();
  s.badge = null;
  s.panel = null;
  s.menus = null;
  s.lastMenuJson = '';
  if (!s.closed) s.link.setTarget('', 'none', '');
}

/** Il controller del pannello è stato distrutto (pannello chiuso o ridisegnato). */
function controllerGone(s) {
  if (s.proxy) { const p = s.proxy; s.proxy = null; p._release(); }
  s.badge?.remove();
  s.badge = null;
  if (!s.closed) s.link.setTarget(panelLabel(s.panel), 'none', panelApp(s.panel));
}

// ─────────────────────────────────────────────────────────────────────────────
// Tasti F1-F4 → nodi ReseArch/Remote/Button del pannello comandato
// ─────────────────────────────────────────────────────────────────────────────
function fkPress(s, i) {
  const nodes = s.panel ? flowRemoteButtons(panelBody(s.panel))[i].nodes : [];
  s.fkHeld[i] = nodes;                     // al rilascio gli stessi nodi, anche se i flow cambiano
  for (const n of nodes) { try { n.press?.(); } catch (e) { console.warn('[remote] Remote Button', e); } }
}
function fkRelease(s, i) {
  const nodes = s.fkHeld[i];
  s.fkHeld[i] = null;
  for (const n of nodes ?? []) { try { n.release?.(); } catch (e) { console.warn('[remote] Remote Button', e); } }
}
function fkReleaseAll(s) { for (let i = 0; i < 4; i++) if (s.fkHeld[i]) fkRelease(s, i); }

/** Pressioni e rilasci dal messaggio veloce: b tasti tenuti (bit), p pressioni (contatori). */
function onFKeys(s, o) {
  if (!s.fkP) { s.fkB = o.b; s.fkP = o.p.slice(); return; }   // il primo messaggio fissa i contatori
  for (let i = 0; i < 4; i++) {
    const held = (o.b >> i) & 1;
    const presses = Math.max(0, o.p[i] - s.fkP[i]);
    // un tocco rapido può cadere fra due messaggi: il contatore lo fa vedere comunque
    for (let n = 0; n < Math.min(presses, 4); n++) {
      if (s.fkHeld[i]) fkRelease(s, i);
      fkPress(s, i);
    }
    if (!held && s.fkHeld[i]) fkRelease(s, i);
  }
  s.fkB = o.b;
  s.fkP = o.p.slice();
}

/** Etichette dei tasti al cellulare (solo se cambiate). */
function sendFKeys(s, force = false) {
  if (s.closed) return;
  const keys = (s.panel ? flowRemoteButtons(panelBody(s.panel)) : [0, 1, 2, 3].map(() => ({ label: '', nodes: [] })))
    .map((b) => ({ label: b.label, used: b.nodes.length > 0 }));
  const json = JSON.stringify(keys);
  if (!force && json === s.fkJson) return;
  s.fkJson = json;
  s.link.sendRel({ t: 'fkeys', keys });
}

/** Pannelli spariti; un solo pannello in pagina = lo si riprende da solo. */
function prune() {
  const panels = remotePanels();
  for (const s of sessions) sendFKeys(s);      // flow caricati o cambiati dopo il render
  for (const s of sessions) {
    if (s.panel && !s.panel.isConnected) { releaseTarget(s); sendPanels(s); }
    if (!s.panel && !s.closed && s.link.state !== 'pairing') {
      const free = panels.filter((p) => !sessionOf(p));
      if (panels.length === 1 && free.length === 1) attachTarget(s, free[0]);
    }
  }
}

/** Da template_XXX.mjs dopo ogni render di un pannello. */
export function remotePanelReady(panel) {
  if (!sessions.size) return;
  for (const s of sessions) {
    if (s.panel === panel) { bindPanel(s); sendMenu(s, true); }
  }
  prune();
  for (const s of sessions) sendPanels(s);
}

// ─────────────────────────────────────────────────────────────────────────────
// Canale affidabile: menu, pannelli, configurazioni
// ─────────────────────────────────────────────────────────────────────────────
function sendPanels(s) {
  if (s.closed) return;
  const list = remotePanels().map((p) => ({ id: panelId(p), label: panelLabel(p), app: panelApp(p), busy: !!(sessionOf(p) && sessionOf(p) !== s) }));
  s.link.sendRel({ t: 'panels', current: s.panel ? panelId(s.panel) : null, list });
}

function sendMenu(s, force = false) {
  if (s.closed) return;
  if (!s.panel) { s.link.sendRel({ t: 'menu', rev: ++s.rev, groups: [] }); return; }
  const m = remoteBuildMenus(s.panel);
  const json = JSON.stringify(m.groups);
  s.menus = m;
  if (!force && json === s.lastMenuJson) return;
  s.lastMenuJson = json;
  s.link.sendRel({ t: 'menu', rev: ++s.rev, groups: m.groups });
}

async function onRel(s, m) {
  switch (m.t) {
    case 'sync':
      s.link.sendRel({ t: 'where', ...where() });
      sendFKeys(s, true);
      sendPanels(s);
      sendMenu(s, true);
      break;
    case 'go': {
      // cambio di ricerca e WP: il computer imposta la sessione e ricarica la dashboard;
      // il cellulare si ricollega da solo con il codice di ripresa
      try {
        const fd = new FormData();
        fd.append('action', 'go');
        fd.append('res_id', String(Number(m.res) || 0));
        fd.append('wp_id', String(Number(m.wp) || 0));
        const res = await fetch('api/remote_nav.php', { method: 'POST', body: fd, credentials: 'same-origin', cache: 'no-store' });
        const j = await res.json().catch(() => null);
        if (!j?.success) throw new Error(j?.error || `HTTP ${res.status}`);
        s.link.sendRel({ t: 'going' });
        setTimeout(() => { window.location.href = j.data?.url || 'dashboard.php'; }, 300);
      } catch (e) {
        s.link.sendRel({ t: 'done', ok: false, msg: e?.message || String(e) });
      }
      break;
    }
    case 'target': {
      const p = remotePanels().find((x) => panelId(x) === m.id);
      if (p) attachTarget(s, p);
      else sendPanels(s);
      break;
    }
    case 'mode':
      if (m.mode === 'view' || m.mode === 'model') s.panel?._raRemoteController?.setMode(m.mode);
      break;
    case 'menu?':
      sendMenu(s);
      break;
    case 'exec': {
      if (m.rev !== s.rev || !s.menus) { sendMenu(s, true); s.link.sendRel({ t: 'done', ok: false, msg: t('remote.menu.changed') }); break; }
      const run = s.menus.actions.get(String(m.id));
      if (!run) { s.link.sendRel({ t: 'done', ok: false, msg: t('remote.menu.unavailable') }); break; }
      s.echo.close();
      try { run(); s.link.sendRel({ t: 'done', ok: true }); }
      catch (e) { s.link.sendRel({ t: 'done', ok: false, msg: e?.message || String(e) }); }
      setTimeout(() => sendMenu(s), 400);   // pulsanti accesi/spenti, voci cambiate
      break;
    }
    case 'echo': {
      if (m.id == null) { s.echo.close(); break; }
      if (!s.menus) sendMenu(s, true);
      const e = s.menus?.echoes.get(String(m.id));
      if (!e) { s.echo.close(); break; }
      const idx = s.echo.show(e.toggle);
      s.link.sendRel({ t: 'hl', id: m.id, idx });
      break;
    }
    case 'nav': {
      if (!s.echo.open) { s.link.sendRel({ t: 'done', ok: false, msg: t('remote.menu.no_open') }); break; }
      if (m.key === 'up' || m.key === 'down') {
        s.link.sendRel({ t: 'hl', idx: s.echo.move(m.key === 'up' ? -1 : 1) });
      } else if (m.key === 'enter') {
        const ok = s.echo.enter();
        s.link.sendRel({ t: 'hl', idx: -1 });
        if (ok) setTimeout(() => sendMenu(s), 400);
      } else if (m.key === 'esc') {
        s.echo.close();
        s.link.sendRel({ t: 'hl', idx: -1 });
      }
      break;
    }
    case 'dash?':
      try {
        const cfg = await import("../dashboard_cfg.mjs");
        const list = await cfg.listConfigs();
        s.link.sendRel({ t: 'dashes', current: cfg.getCurrentDshp()?.dshpId ?? null, list: list.map((r) => ({ id: r.dshp_id, name: r.dshp_name })) });
      } catch (e) {
        s.link.sendRel({ t: 'dashes', current: null, list: [], error: e?.message || String(e) });
      }
      break;
    case 'dash': {
      const id = Number(m.id);
      if (!(id > 0)) break;
      try {
        const cfg = await import("../dashboard_cfg.mjs");
        await cfg.restoreConfig(id);
        s.link.sendRel({ t: 'done', ok: true });
      } catch (e) {
        s.link.sendRel({ t: 'done', ok: false, msg: e?.message || String(e) });
      }
      // i pannelli nuovi arrivano con remotePanelReady; per sicurezza si riguarda fra poco
      setTimeout(() => { prune(); sendPanels(s); }, 1500);
      break;
    }
  }
}

/** Ricerca e WP aperti nella dashboard (globali di dashboard.php). */
function where() {
  let r = null, w = null;
  try { r = research; } catch { /* non in dashboard.php */ }     // eslint-disable-line no-undef
  try { w = workpackage; } catch { /* non in dashboard.php */ }  // eslint-disable-line no-undef
  return {
    res: r ? { id: Number(r.res_id), title: String(r.res_title ?? '') } : null,
    wp:  w ? { id: Number(w.wp_id),  title: String(w.wp_title ?? '') } : null,
  };
}

/**
 * All'avvio della dashboard: i cellulari collegati prima del ricaricamento si ricollegano.
 * Per ogni codice di ripresa: nuova offerta col codice, attesa della risposta del cellulare.
 */
export function remoteResumeAfterReload() {
  const keys = _resumeList();
  if (!keys.length || typeof RTCPeerConnection !== 'function') return;
  _resumeSave([]);                         // ogni codice si usa una volta
  for (const key of keys) _resumeOne(key);
}

async function _resumeOne(key) {
  const link = new RemoteLink();
  try {
    await link.create('', 'none', key);
  } catch (e) {
    console.warn('[remote] ripresa', e);
    link.close();
    return;
  }
  const t0 = Date.now();
  while (Date.now() - t0 < RESUME_WAIT && !unloading) {
    await new Promise((r) => setTimeout(r, 700));
    let d = null;
    try { d = await remoteApi('poll', { params: { k: key } }); }
    catch (e) { if (e.status === 404) break; continue; }
    if (!d?.answer) continue;
    try {
      await link.accept(d.answer);
    } catch {
      link.close();
      return;
    }
    const s = addSession(link);
    prune();                                 // un solo pannello: lo riprende subito
    sendPanels(s);
    return;
  }
  remoteApi('cancel', { body: { k: key } }).catch(() => {});
  link.close();
}

// ─────────────────────────────────────────────────────────────────────────────
// Finestra e etichetta
// ─────────────────────────────────────────────────────────────────────────────
function _el(tag, attrs = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v);
  }
  for (const c of children) if (c) e.append(c);
  return e;
}

function _stateText(link) {
  if (!link) return t('remote.state.none');
  const ms = link.rtt != null ? ` · ${link.rtt} ms` : '';
  return t(`remote.state.${link.state}`) + (link.state === 'open' ? ms : '');
}

function _modeRadios(controller, name) {
  const wrap = _el('fieldset', { class: 'mb-3' }, [
    _el('legend', { class: 'form-label fs-6 mb-1', text: t('remote.dlg.moves') }),
  ]);
  for (const m of controller.modes) {
    const id = `${name}-${m.id}`;
    const input = _el('input', { class: 'form-check-input', type: 'radio', name, id, value: m.id });
    input.checked = controller.mode === m.id;
    input.addEventListener('change', () => { if (input.checked) controller.setMode(m.id); });
    wrap.append(_el('div', { class: 'form-check form-check-inline' }, [
      input, _el('label', { class: 'form-check-label', for: id, text: m.label }),
    ]));
  }
  return wrap;
}

function remoteBadge(bodyEl, s, onClick) {
  const b = _el('button', {
    type: 'button',
    class: 'btn btn-sm btn-dark position-absolute',
    style: 'right:6px; bottom:6px; z-index:31; opacity:.85; font-size:.75rem;',
  });
  b.addEventListener('click', () => onClick?.());
  bodyEl.append(b);
  const paint = () => {
    const link = s.link;
    const paused = link.last && link.last.a === 0 && !link.last.pm;
    b.textContent = `📱 ${paused && s.proxy ? t('remote.state.paused') : _stateText(link)}`;
    b.title = t('remote.dlg.title');
    b.setAttribute('aria-label', `${t('remote.dlg.title')}: ${b.textContent}`);
  };
  paint();
  const timer = setInterval(paint, 1000);
  return {
    paint,
    isConnected: () => b.isConnected,
    remove() { clearInterval(timer); b.remove(); },
  };
}

let _dlgSeq = 0;
let _dlgStyled = false;

/** Stile della finestra (come la finestra di accesso: scheda chiara, logo, QR code al centro). */
function _dlgStyle() {
  if (_dlgStyled) return;
  _dlgStyled = true;
  const st = document.createElement('style');
  st.textContent = `
.ra-rdlg .modal-dialog{max-width:400px}
.ra-rdlg .modal-content{border:var(--bs-border-width) solid var(--bs-border-color-translucent);border-radius:var(--bs-border-radius);box-shadow:var(--bs-box-shadow-sm)}
.ra-rdlg .modal-body{padding:1rem 1rem 1.25rem;text-align:center}
.ra-rdlg .ra-rdlg-x{position:absolute;top:12px;right:12px}
.ra-rdlg-qr{display:flex;justify-content:center;align-items:center;min-height:200px;margin:0 auto .75rem}
.ra-rdlg-qr svg{display:block}
.ra-rdlg-name{margin:0 0 .35rem}
.ra-rdlg-state{display:flex;align-items:center;justify-content:center;gap:8px;margin:0 0 .35rem;color:var(--bs-secondary-color);min-height:1.5em}
.ra-rdlg-dot{width:8px;height:8px;border-radius:4px;background:#fd7e14;box-shadow:0 0 0 4px rgba(253,126,20,.18);flex:none}
.ra-rdlg-dot.is-ok{background:#198754;box-shadow:0 0 0 4px rgba(25,135,84,.18)}
.ra-rdlg-dot.is-off{background:#adb5bd;box-shadow:none}
.ra-rdlg-hint{margin:0 0 .5rem;color:var(--bs-secondary-color)}
.ra-rdlg details{text-align:left;font-size:.875rem;color:var(--bs-secondary-color)}
.ra-rdlg summary{cursor:pointer;min-height:32px;display:flex;align-items:center;justify-content:center}
.ra-rdlg-url{display:flex;gap:8px;align-items:center;margin:6px 0 8px}
.ra-rdlg-url code{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.8rem}
.ra-rdlg-btns{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin:.75rem 0}
.ra-rdlg-btns .btn{min-height:44px}
.ra-rdlg-others{display:flex;flex-direction:column;gap:8px;margin-bottom:.75rem}
.ra-rdlg fieldset{margin:.5rem 0 0}
`;
  document.head.append(st);
}

/**
 * Finestra del telecomando per un pannello: stato e comandi se un cellulare lo comanda,
 * altrimenti il QR code (e i cellulari già collegati alla pagina, da spostare qui).
 * Disegno come la finestra di accesso (2026-12-05, §13.9): stessi raggio, logo (128 px) e titolo
 * (h6, come «Accedi»); QR code senza bordo; sotto: nome dell'oggetto, stato, una riga, «Dettagli»
 * (indirizzo e consigli sulla rete).
 */
export function remoteOpenDialog(panel) {
  const Modal = window.bootstrap?.Modal;
  if (!Modal || !panel) { console.warn('[remote] Bootstrap o pannello non disponibile'); return; }
  _dlgStyle();
  const uid = `raRemoteDlg${++_dlgSeq}`;
  const label = panelLabel(panel);

  const body   = _el('div', { class: 'modal-body' });
  const dialog = _el('div', { class: 'modal fade ra-rdlg', id: uid, tabindex: '-1', 'aria-labelledby': `${uid}-title`, 'aria-hidden': 'true' }, [
    _el('div', { class: 'modal-dialog modal-dialog-centered' }, [
      _el('div', { class: 'modal-content text-body bg-body position-relative' }, [
        _el('button', { type: 'button', class: 'btn-close ra-rdlg-x', 'data-bs-dismiss': 'modal', 'aria-label': t('common.close') }),
        body,
      ]),
    ]),
  ]);
  document.body.append(dialog);
  const modal = new Modal(dialog);

  let closed  = false;
  let pairing = null;    // {link, token, timer, expireTimer}
  let unState = null;
  let rttTimer = 0;

  const stopPairing = (cancel) => {
    if (!pairing) return;
    clearInterval(pairing.timer);
    clearTimeout(pairing.expireTimer);
    if (cancel) {
      if (pairing.token) remoteApi('cancel', { body: { k: pairing.token } }).catch(() => {});
      pairing.link.close();
    }
    pairing = null;
  };

  /** Logo e titolo, come la finestra di accesso (index.php). */
  const top = (title) => [
    _el('div', { class: 'mb-2' }, [_el('img', { src: 'img/Logo_Research.svg', alt: '', width: '128', height: '128' })]),
    _el('h2', { class: 'h6 text-center mb-3', id: `${uid}-title`, text: title }),
  ];
  /** Nome dell'oggetto del pannello. */
  const nameRow = () => (label ? _el('p', { class: 'ra-rdlg-name', text: label }) : null);
  /** Riga di stato con il pallino. */
  const stateRow = (text, kind = '') => {
    const dot = _el('span', { class: `ra-rdlg-dot ${kind}`, 'aria-hidden': 'true' });
    const txt = _el('span', { text });
    const row = _el('p', { class: 'ra-rdlg-state', role: 'status', 'aria-live': 'polite' }, [dot, txt]);
    row.set = (tx, k = '') => { txt.textContent = tx; dot.className = `ra-rdlg-dot ${k}`; };
    return row;
  };

  // ── vista "collegato": stato e comandi ───────────────────────────────────
  const renderLinked = (s) => {
    body.replaceChildren();
    const controller = panel._raRemoteController ?? null;
    const status = stateRow(_stateText(s.link), 'is-ok');
    body.append(...top(t('remote.dlg.linked_title')), ...[nameRow()].filter(Boolean), status);
    if (controller) body.append(_modeRadios(controller, `${uid}-mode`));
    const btns = _el('div', { class: 'ra-rdlg-btns' });
    const btn = (text, cls, onClick) => {
      const b = _el('button', { type: 'button', class: `btn ${cls}`, text });
      b.addEventListener('click', onClick);
      btns.append(b);
    };
    if (controller) {
      btn(t('remote.dlg.zero'), 'btn-primary', () => controller.zero());
      for (const a of controller.actions ?? []) btn(a.label, 'btn-outline-secondary', a.onClick);
    }
    btn(t('remote.dlg.disconnect'), 'btn-outline-danger', () => {
      unState?.(); unState = null;   // la chiusura non deve ridisegnare due volte
      disconnect(s, { bye: true });
      renderPairing();
    });
    body.append(btns);
    body.append(_el('details', {}, [
      _el('summary', { text: t('remote.dlg.details') }),
      _el('p', { class: 'mb-0 mt-1', text: t(controller ? 'remote.dlg.linked_help' : 'remote.dlg.linked_help_menu') }),
    ]));

    unState?.();
    unState = s.link.on('state', (st) => {
      if (st === 'closed') { unState?.(); unState = null; if (!closed) renderPairing(); return; }
      status.set(_stateText(s.link), st === 'open' ? 'is-ok' : '');
    });
    clearInterval(rttTimer);
    rttTimer = setInterval(() => { status.set(_stateText(s.link), s.link.state === 'open' ? 'is-ok' : ''); }, 1000);
  };

  // ── vista "abbinamento": logo, QR code, una riga, stato ──────────────────
  const renderPairing = async () => {
    clearInterval(rttTimer);
    unState?.(); unState = null;
    stopPairing(true);
    body.replaceChildren();
    body.append(...top(t('remote.dlg.connect_title')));

    // cellulari già collegati alla pagina: comandano questo pannello con un clic
    const others = [...sessions].filter((x) => !x.closed && x.link.state !== 'closed');
    if (others.length) {
      const box = _el('div', { class: 'ra-rdlg-others' });
      for (const x of others) {
        const where = x.panel ? panelLabel(x.panel) : t('remote.dlg.no_panel');
        const b = _el('button', { type: 'button', class: 'btn btn-outline-primary w-100', text: t('remote.dlg.use_linked', { panel: where }) });
        b.addEventListener('click', () => { attachTarget(x, panel); renderLinked(x); });
        box.append(b);
      }
      body.append(box);
    }

    const qrBox  = _el('div', { class: 'ra-rdlg-qr' }, [_el('span', { class: 'spinner-border text-secondary', role: 'presentation' })]);
    const hint   = _el('p', { class: 'ra-rdlg-hint', text: t('remote.dlg.scan_short') });
    const status = stateRow(t('remote.dlg.preparing'));
    const urlCode = _el('code', {});
    const copyBtn = _el('button', { type: 'button', class: 'btn btn-sm btn-outline-secondary', text: t('remote.dlg.copy') });
    copyBtn.addEventListener('click', () => { navigator.clipboard?.writeText(urlCode.textContent).catch(() => {}); });
    const details = _el('details', {}, [
      _el('summary', { text: t('remote.dlg.details') }),
      _el('div', { class: 'ra-rdlg-url' }, [urlCode, copyBtn]),
      _el('p', { class: 'mb-0', text: t('remote.dlg.network_help') }),
    ]);
    // sotto il QR code: nome dell'oggetto, stato, una riga, Dettagli
    body.append(...[qrBox, nameRow(), status, hint, details].filter(Boolean));

    if (typeof RTCPeerConnection !== 'function') {
      qrBox.replaceChildren();
      status.set(t('remote.err.no_webrtc'), 'is-off');
      return;
    }
    const link = new RemoteLink();
    const p = { link, token: null, timer: 0, expireTimer: 0 };
    pairing = p;
    try {
      p.token = await link.create(label, panel._raRemoteController?.mode ?? 'none');
    } catch (e) {
      if (pairing !== p) return;
      qrBox.replaceChildren();
      status.set(t('remote.err.create', { msg: e.message }), 'is-off');
      return;
    }
    if (pairing !== p || closed) { if (pairing === p) stopPairing(true); return; }

    const url = new URL(`remote.php?k=${p.token}`, window.location.href).href;
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const holder = _el('div', { role: 'img', 'aria-label': t('remote.dlg.qr_alt') });
    // margine bianco nel codice (zona di quiete per la fotocamera), nessun bordo attorno
    holder.innerHTML = qr.createSvgTag(5, 10);   // SVG generato dalla libreria, nessun testo esterno
    holder.querySelector('svg')?.setAttribute('aria-hidden', 'true');
    qrBox.replaceChildren(holder);
    urlCode.textContent = url;
    status.set(t('remote.dlg.waiting'));

    p.expireTimer = setTimeout(() => {
      if (pairing !== p) return;
      stopPairing(true);
      qrBox.replaceChildren();
      urlCode.textContent = '';
      status.set(t('remote.dlg.expired'), 'is-off');
      const again = _el('button', { type: 'button', class: 'btn btn-primary', text: t('remote.dlg.new_code') });
      again.addEventListener('click', () => renderPairing());
      qrBox.append(again);
    }, 295000);

    let busy = false;
    p.timer = setInterval(async () => {
      if (busy || pairing !== p) return;
      busy = true;
      try {
        const d = await remoteApi('poll', { params: { k: p.token } });
        if (pairing !== p) return;
        if (d.taken && !d.answer) status.set(t('remote.dlg.phone_opened'));
        if (d.answer) {
          clearInterval(p.timer);
          clearTimeout(p.expireTimer);
          status.set(t('remote.dlg.connecting'));
          try {
            await link.accept(d.answer);
          } catch {
            if (pairing === p) { stopPairing(true); status.set(t('remote.err.p2p'), 'is-off'); qrBox.replaceChildren(); }
            return;
          }
          if (pairing !== p) return;
          pairing = null;
          const s = addSession(link);
          attachTarget(s, panel);
          if (closed) return;
          renderLinked(s);
          setTimeout(() => { if (!closed) modal.hide(); }, 900);
        }
      } catch (e) {
        if (pairing !== p) return;
        if (e.status === 404) {   // scaduto o cancellato
          stopPairing(false);
          status.set(t('remote.dlg.expired'), 'is-off');
        }
      } finally {
        busy = false;
      }
    }, POLL_MS);
  };

  dialog.addEventListener('hidden.bs.modal', () => {
    closed = true;
    clearInterval(rttTimer);
    unState?.();
    stopPairing(true);
    modal.dispose();
    dialog.remove();
  });

  const s = sessionOf(panel);
  if (s) renderLinked(s);
  else renderPairing();
  modal.show();
}
