// js/remote-pad.mjs — pagina del telecomando sul cellulare (remote.php)
// _doc/arch-iot-dispositivi.md §13. Protocollo: app/shared/remote-proto.mjs.
//
// 1. Al tocco di "Collega e attiva i sensori" (il browser vuole un gesto, su iPhone anche per il
//    permesso): avvia i sensori, legge l'offerta del pannello, risponde, attende il canale.
// 2. Manda l'orientamento (quaternione dispositivo → Terra) fino a 60 volte al secondo, solo se
//    cambia; ogni 250 ms comunque, perché ogni messaggio porta anche pausa e "zero".
// 3. Pad (2026-12-05): joystick (avanti/lato), Su/Giù e zoom mandano VELOCITÀ da -1 a 1 nello
//    stesso messaggio; mentre si muove (e per 300 ms dopo il rilascio) si manda ogni 50 ms, così
//    il pannello si ferma subito anche se un messaggio va perso. Inquadra tutto, Vista ◀ ▶ e
//    F1-F4 sono contatori (un messaggio perso non fa perdere il tocco).
//    Senza sensori (permesso negato, computer) resta il pad.
// 4. Schede (2026-12-05, §13.7): Muovi (giroscopio + pad), Puntatore (laser col giroscopio +
//    touchpad, tasti sinistro/destro/doppio clic/Shift, nel messaggio veloce con contatori),
//    Menu (toolbar e menu del pannello, configurazioni della dashboard: canale affidabile 'rel').
//    Il collegamento è della pagina: si può comandare un altro pannello (elenco in alto).
// Sensori, in ordine: AbsoluteOrientationSensor (Chrome Android: quaternione con bussola),
// deviceorientationabsolute (angoli con bussola), deviceorientation (iPhone: bussola a parte in
// webkitCompassHeading; altrove senza bussola).

import {
  RTC_CONFIG, LOST_AFTER_MS, REL_MAX, waitIceComplete, waitChannelOpen, parseMsg, remoteApi,
} from "../app/shared/remote-proto.mjs";

const tr = (key, params) => (typeof window.t === 'function' ? window.t(key, params) : key);
const $  = (id) => document.getElementById(id);

const K = $('rpScript')?.dataset.k || '';
const MIN_SEND_MS  = 15;      // al massimo ~60 messaggi al secondo
const KEEPALIVE_MS = 250;
const MIN_CHANGE   = 4e-7;    // 1 − |q1·q2| ≈ angolo²/8: 4e-7 ≈ 0,1°, sotto non si invia
const PAD_FAST_MS  = 50;      // invio mentre il pad si muove
const PAD_TAIL_MS  = 300;     // … e per un po' dopo il rilascio
const DEAD_ZONE    = 0.12;
const MENU_POLL_MS = 3000;    // con la scheda Menu aperta: menu aggiornati (pulsanti accesi/spenti)

const ui = {
  label: $('rpLabel'), status: $('rpStatus'), connect: $('rpConnect'), pad: $('rpPad'),
  heading: $('rpHeading'), tilt: $('rpTilt'), info: $('rpInfo'), panel: $('rpPanel'),
  menuOnly: $('rpMenuOnly'), modeBox: $('rpModeBox'),
  tabs: [...document.querySelectorAll('[data-tab]')],
  tabMove: $('rpTabMove'), tabPointer: $('rpTabPointer'), tabMenu: $('rpTabMenu'),
  touch: $('rpTouch'), laser: $('rpLaser'), mouseL: $('rpMouseL'), mouseR: $('rpMouseR'),
  dbl: $('rpDbl'), shift: $('rpShift'), full: $('rpFull'),
  app: $('rpApp'), dot: $('rpDot'), rtt: $('rpRtt'), rtt2: $('rpRtt2'),
  gear: $('rpGear'), sheet: $('rpSettings'), sheetClose: $('rpSetClose'),
  menuGroups: $('rpMenuGroups'), menuList: $('rpMenuList'),
  navs: [...document.querySelectorAll('[data-nav]')],
  active: $('rpActive'), zero: $('rpZero'), close: $('rpClose'),
  needle: $('rpNeedle'), bubble: $('rpBubble'),
  joy: $('rpJoy'), joyKnob: $('rpJoyKnob'), zoom: $('rpZoom'), zoomKnob: $('rpZoomKnob'),
  up: $('rpUp'), down: $('rpDown'), fit: $('rpFit'), prev: $('rpPrev'), next: $('rpNext'),
  fkeys: [...document.querySelectorAll('[data-fkey]')],
};

const S = {
  pc: null, dc: null, sensor: null,
  q: null, h: null,             // ultimo orientamento letto
  sentQ: null, sentAt: 0, seq: 0,
  active: 1, zero: 0,
  v: [0, 0, 0, 0],              // pad: avanti, destra, su, zoom
  b: 0, p: [0, 0, 0, 0],        // F1-F4: tenuti premuti (bit), quante pressioni
  e: [0, 0, 0],                 // Inquadra tutto, vista precedente, vista successiva
  padUntil: 0, sentV: [0, 0, 0, 0],                  // fino a quando inviare ogni PAD_FAST_MS
  rel: null,                    // canale affidabile
  tab: 'move', laser: 1,
  tp: [0, 0], sentTp: [0, 0],   // touchpad: spostamento totale
  mb: 0, mc: [0, 0, 0],         // tasti del puntatore (1 sinistro, 2 destro, 4 Shift), pressioni
  mode: 'view',                 // dal pannello: view | model | none
  menu: null, group: null, openSub: null, hl: { id: null, idx: -1 }, dashes: null,
  gen: 0, resume: '', bye: false, resuming: false,   // ripresa dopo il ricaricamento della dashboard
  where: { res: null, wp: null }, navRes: null, researches: null, wps: null,
  lastMsgAt: 0, rtt: null, pingN: 0,
  timers: [], wakeLock: null, src: '', closed: false,
};

const setStatus = (text) => { ui.status.textContent = text; };

// ── matematica minima dei quaternioni [x,y,z,w] ─────────────────────────────
/** Angoli W3C (alpha Z, beta X', gamma Y'') → quaternione dispositivo → Terra. */
function eulerToQ(alpha, beta, gamma) {
  const d = Math.PI / 180;
  const x = beta * d / 2, y = gamma * d / 2, z = alpha * d / 2;
  const cX = Math.cos(x), cY = Math.cos(y), cZ = Math.cos(z);
  const sX = Math.sin(x), sY = Math.sin(y), sZ = Math.sin(z);
  return [
    sX * cY * cZ - cX * sY * sZ,
    cX * sY * cZ + sX * cY * sZ,
    cX * cY * sZ + sX * sY * cZ,
    cX * cY * cZ - sX * sY * sZ,
  ];
}
/** Ruota il vettore v con il quaternione q. */
function rotate(q, v) {
  const [qx, qy, qz, qw] = q, [vx, vy, vz] = v;
  const ix = qw * vx + qy * vz - qz * vy, iy = qw * vy + qz * vx - qx * vz;
  const iz = qw * vz + qx * vy - qy * vx, iw = -qx * vx - qy * vy - qz * vz;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}
const qDiff = (a, b) => (a && b) ? 1 - Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]) : 1;

/** Direzione della bussola (gradi da nord) e inclinazione, comunque si tenga il cellulare. */
function describe(q) {
  const zW = rotate(q, [0, 0, 1]);
  const flat = Math.abs(zW[2]) > 0.7;
  const f = flat ? rotate(q, [0, 1, 0]) : zW.map((c) => -c);
  const heading = (Math.atan2(f[0], f[1]) * 180 / Math.PI + 360) % 360;
  const yW = rotate(q, [0, 1, 0]), xW = rotate(q, [1, 0, 0]);
  const pitch = Math.asin(Math.max(-1, Math.min(1, yW[2]))) * 180 / Math.PI;
  const roll  = Math.asin(Math.max(-1, Math.min(1, xW[2]))) * 180 / Math.PI;
  return { heading, pitch, roll, flat };
}

// ── sensori ─────────────────────────────────────────────────────────────────
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function tryGenericSensor(onReading) {
  return new Promise((resolve) => {
    let s;
    try { s = new window.AbsoluteOrientationSensor({ frequency: 60, referenceFrame: 'device' }); }
    catch { resolve(null); return; }
    let got = false;
    const timer = setTimeout(() => { if (!got) { try { s.stop(); } catch { /* noop */ } resolve(null); } }, 1500);
    s.addEventListener('reading', () => {
      if (!got) { got = true; clearTimeout(timer); resolve({ src: 'abs', stop: () => s.stop() }); }
      onReading(Array.from(s.quaternion), null);
    });
    s.addEventListener('error', () => { if (!got) { clearTimeout(timer); resolve(null); } });
    try { s.start(); } catch { clearTimeout(timer); resolve(null); }
  });
}

function tryEvents(onReading) {
  return new Promise((resolve) => {
    const abs  = 'ondeviceorientationabsolute' in window;
    const name = abs ? 'deviceorientationabsolute' : 'deviceorientation';
    let got = false;
    const h = (e) => {
      if (e.alpha == null) return;
      if (!got) { got = true; clearTimeout(timer); resolve({ src: abs ? 'abs-ev' : (isIOS ? 'ios' : 'rel'), stop: () => window.removeEventListener(name, h) }); }
      const hd = Number.isFinite(e.webkitCompassHeading) ? e.webkitCompassHeading : null;
      onReading(eulerToQ(e.alpha, e.beta ?? 0, e.gamma ?? 0), hd);
    };
    const timer = setTimeout(() => { if (!got) { window.removeEventListener(name, h); resolve(null); } }, 2500);
    window.addEventListener(name, h);
  });
}

/**
 * Avvia i sensori. Su iPhone il permesso va chiesto SUBITO nel gesto: la chiamata a
 * requestPermission è la prima istruzione, prima di qualsiasi await.
 */
async function startSensors(onReading) {
  const DOE = window.DeviceOrientationEvent;
  if (DOE && typeof DOE.requestPermission === 'function') {
    const r = await DOE.requestPermission();
    if (r !== 'granted') throw new Error(tr('remote.pad.err_permission'));
  }
  if (window.isSecureContext === false) throw new Error(tr('remote.pad.err_https'));
  if ('AbsoluteOrientationSensor' in window) {
    const s = await tryGenericSensor(onReading);
    if (s) return s;
  }
  const s = await tryEvents(onReading);
  if (s) return s;
  throw new Error(tr('remote.pad.err_no_sensor'));
}

// ── invio ──────────────────────────────────────────────────────────────────
function send(obj) {
  if (S.dc?.readyState === 'open') {
    try { S.dc.send(JSON.stringify(obj)); } catch { /* canale in chiusura */ }
  }
}

/** A cosa serve il giroscopio: 1 gira la scena (Muovi, attivo), 2 laser (Puntatore), 0 niente. */
function gyroUse() {
  if (!S.sensor) return 0;
  if (S.tab === 'move') return S.active ? 1 : 0;
  if (S.tab === 'pointer') return S.laser ? 2 : 0;
  return 0;
}

function sendRel(obj) {
  if (S.rel?.readyState === 'open') {
    try { S.rel.send(JSON.stringify(obj)); } catch { /* canale in chiusura */ }
  }
}

/** Manda lo stato intero (orientamento + pad + puntatore) se è cambiato, o se è passato KEEPALIVE_MS. */
function sendState(force = false) {
  if (S.dc?.readyState !== 'open') return;
  const now = performance.now();
  if (!force && now - S.sentAt < MIN_SEND_MS) return;
  const padBusy = now < S.padUntil;
  const changed = (S.q && qDiff(S.q, S.sentQ) >= MIN_CHANGE) || S.v.some((v, i) => v !== S.sentV[i])
    || S.tp[0] !== S.sentTp[0] || S.tp[1] !== S.sentTp[1];
  // −8 ms: il timer da 50 ms non scatta mai esatto, senza margine salterebbe un giro su due
  if (!force && !changed && now - S.sentAt < (padBusy ? PAD_FAST_MS : KEEPALIVE_MS) - 8) return;
  S.sentQ = S.q;
  S.sentV = S.v.slice();
  S.sentTp = S.tp.slice();
  S.sentAt = now;
  send({
    t: 'o', s: ++S.seq,
    q: S.q ? S.q.map((v) => Math.round(v * 1e6) / 1e6) : null,
    h: S.h, a: gyroUse(), z: S.zero,
    v: S.v.map((v) => Math.round(v * 100) / 100), b: S.b, p: S.p, e: S.e,
    pm: S.tab === 'pointer' ? 1 : 0, tp: S.tp.map((v) => Math.round(v * 10) / 10), mb: S.mb, mc: S.mc,
  });
}

let paintPending = false;
function onReading(q, compass) {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  if (!n) return;
  S.q = q.map((v) => v / n);
  const d = describe(S.q);
  // bussola: iPhone la dà a parte; altrove solo se la sorgente è assoluta
  S.h = compass != null ? Math.round(compass * 10) / 10
      : (S.src === 'abs' || S.src === 'abs-ev') ? Math.round(d.heading * 10) / 10 : null;
  sendState();
  if (!paintPending) {
    paintPending = true;
    requestAnimationFrame(() => { paintPending = false; paint(d); });
  }
}

function paint(d) {
  ui.heading.textContent = S.h != null ? `${Math.round(S.h)}°` : tr('remote.pad.no_compass');
  ui.tilt.textContent = `${Math.round(d.pitch)}° / ${Math.round(d.roll)}°`;
  ui.needle.style.transform = S.h != null ? `rotate(${-S.h}deg)` : '';
  const bx = 50 + Math.max(-30, Math.min(30, d.roll * 0.6));
  const by = 50 - Math.max(-30, Math.min(30, d.pitch * 0.6));
  ui.bubble.setAttribute('cx', bx.toFixed(1));
  ui.bubble.setAttribute('cy', by.toFixed(1));
}

function paintInfo() {
  const src = S.src ? tr(`remote.pad.src.${S.src}`) : '';
  ui.info.textContent = src + (ui.info.dataset.extra ? ` · ${ui.info.dataset.extra}` : '');
  // ritardo in alto (stato) e nel pannello dati del tema C
  const ms = S.rtt != null ? `${S.rtt} ms` : '';
  if (ui.rtt) ui.rtt.textContent = ms;
  if (ui.rtt2) ui.rtt2.textContent = ms || '—';
}

function setActive(on) {
  S.active = on ? 1 : 0;
  ui.active.setAttribute('aria-pressed', on ? 'true' : 'false');
  // stile da aria-pressed (css/remote-pad.css)
  // testo lungo in verticale, breve in orizzontale (css/remote-pad.css: .rp-long / .rp-short)
  const long = document.createElement('span'), short = document.createElement('span');
  long.className = 'rp-long'; short.className = 'rp-short';
  long.textContent = on ? tr('remote.pad.active') : tr('remote.pad.paused');
  short.textContent = on ? tr('remote.pad.active_s') : tr('remote.pad.paused_s');
  ui.active.replaceChildren(long, short);
  ui.active.setAttribute('aria-label', long.textContent);
  sendState(true);
}

// ── pad ────────────────────────────────────────────────────────────────────
/** Cambia una velocità del pad e la manda subito. */
function setVel(i, val) {
  if (S.v[i] === val) return;
  const edge = !S.v[i] || !val;               // partenza o arresto: subito, il resto al ritmo normale
  S.v[i] = val;
  S.padUntil = performance.now() + (S.v.some(Boolean) ? 1e9 : PAD_TAIL_MS);
  sendState(edge);
}

const buzz = () => { try { navigator.vibrate?.(8); } catch { /* noop */ } };

/** Curva: zona morta al centro, poi quadratica (movimenti fini vicino al centro). */
function curve(x) {
  const a = Math.abs(x);
  if (a < DEAD_ZONE) return 0;
  const k = (a - DEAD_ZONE) / (1 - DEAD_ZONE);
  return Math.sign(x) * k * k;
}

/** Area da trascinare col dito: onMove(dx, dy) in -1..1 rispetto al centro, onEnd al rilascio. */
function dragArea(el, knob, { axis = 'xy', onMove }) {
  let id = null;
  const place = (dx, dy) => { knob.style.transform = `translate(${dx * 50}%, ${dy * 50}%)`; };
  const read = (e) => {
    const r = el.getBoundingClientRect();
    let dx = axis === 'y' ? 0 : (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
    // striscia dello zoom: il fondo corsa arriva un po' prima del bordo
    let dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2 * (axis === 'y' ? 0.75 : 1));
    const n = Math.hypot(dx, dy);
    if (n > 1) { dx /= n; dy /= n; }
    // il pomello si ferma sul bordo dell'area
    const kx = dx * (r.width / 2 - knob.offsetWidth / 2) / (knob.offsetWidth / 2);
    const ky = dy * (r.height / 2 - knob.offsetHeight / 2) / (knob.offsetHeight / 2);
    place(kx, ky);
    onMove(dx, dy);
  };
  el.addEventListener('pointerdown', (e) => {
    if (id !== null) return;
    id = e.pointerId;
    try { el.setPointerCapture(id); } catch { /* puntatore non più attivo */ }
    buzz();
    read(e);
  });
  el.addEventListener('pointermove', (e) => { if (e.pointerId === id) read(e); });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    place(0, 0);
    onMove(0, 0);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('lostpointercapture', end);
}

/** Pulsante da tenere premuto (dito, mouse, tastiera). */
function holdButton(el, onDown, onUp) {
  let on = false;
  const down = () => { if (on) return; on = true; el.classList.add('rp-held'); buzz(); onDown(); };
  const up = () => { if (!on) return; on = false; el.classList.remove('rp-held'); onUp(); };
  el.addEventListener('pointerdown', (e) => {
    try { el.setPointerCapture(e.pointerId); } catch { /* puntatore non più attivo */ }
    down();
  });
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('lostpointercapture', up);
  el.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); down(); } });
  el.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); up(); } });
  el.addEventListener('blur', up);
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}

function setupPad() {
  if (!ui.joy) return;
  dragArea(ui.joy, ui.joyKnob, {
    onMove: (dx, dy) => { setVel(0, curve(-dy)); setVel(1, curve(dx)); },
  });
  dragArea(ui.zoom, ui.zoomKnob, { axis: 'y', onMove: (_, dy) => setVel(3, curve(-dy)) });
  holdButton(ui.up,   () => setVel(2, 1),  () => setVel(2, 0));
  holdButton(ui.down, () => setVel(2, -1), () => setVel(2, 0));
  const once = (i) => () => { buzz(); S.e[i]++; sendState(true); };
  ui.fit.addEventListener('click', once(0));
  ui.prev.addEventListener('click', once(1));
  ui.next.addEventListener('click', once(2));
  for (const el of ui.fkeys) {
    const i = Number(el.dataset.fkey);
    holdButton(el,
      () => { S.p[i]++; S.b |= (1 << i); sendState(true); },
      () => { S.b &= ~(1 << i); sendState(true); });
  }
}

// ── schede ──────────────────────────────────────────────────────────────────
function setTab(tab) {
  if (S.tab === 'menu' && tab !== 'menu') sendRel({ t: 'echo', id: null });
  S.tab = tab;
  for (const b of ui.tabs) {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    if (ui.app) ui.app.dataset.tab = tab;
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  }
  ui.tabMove.classList.toggle('d-none', tab !== 'move');
  ui.tabPointer.classList.toggle('d-none', tab !== 'pointer');
  ui.tabMenu.classList.toggle('d-none', tab !== 'menu');
  // il pad si ferma cambiando scheda
  for (let i = 0; i < 4; i++) setVel(i, 0);
  if (tab !== 'pointer' && S.mb & 3) { S.mb &= 4; }
  paintMenuOnly();
  if (tab === 'menu') { sendRel({ t: 'menu?' }); renderMenu(); }
  sendState(true);
}

/** Cosa sa fare il pannello: view | model (movimento e puntatore) o none (solo menu). */
function setPanelMode(mode) {
  if (S.mode === mode) return;
  S.mode = mode;
  if (ui.app) ui.app.dataset.mode = mode;   // none: restano F1-F4 e la scheda Menu (css)
  ui.modeBox.classList.toggle('d-none', mode === 'none');
  if (mode !== 'none') {
    const r = mode === 'model' ? $('rpModeModel') : $('rpModeView');
    if (r) r.checked = true;
  }
  paintMenuOnly();
}
function paintMenuOnly() {
  ui.menuOnly.classList.toggle('d-none', !(S.mode === 'none' && S.tab !== 'menu'));
}

// ── puntatore ───────────────────────────────────────────────────────────────
function setupPointer() {
  if (!ui.touch) return;
  // touchpad: spostamento con accelerazione; un tocco breve = clic sinistro
  let id = null, lx = 0, ly = 0, lt = 0, downAt = 0, travel = 0;
  ui.touch.addEventListener('pointerdown', (e) => {
    if (id !== null) return;
    id = e.pointerId;
    try { ui.touch.setPointerCapture(id); } catch { /* noop */ }
    lx = e.clientX; ly = e.clientY; lt = performance.now(); downAt = lt; travel = 0;
  });
  ui.touch.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const now = performance.now();
    const dx = e.clientX - lx, dy = e.clientY - ly;
    const dt = Math.max(1, now - lt);
    const speed = Math.hypot(dx, dy) / dt;                 // px/ms
    const gain = 1 + Math.min(2.5, speed * 1.2);
    S.tp[0] += dx * gain; S.tp[1] += dy * gain;
    travel += Math.hypot(dx, dy);
    lx = e.clientX; ly = e.clientY; lt = now;
    S.padUntil = now + PAD_TAIL_MS;
    sendState();
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    if (e.type === 'pointerup' && performance.now() - downAt < 250 && travel < 10) {
      S.mc[0]++; buzz();                                   // tocco = clic sinistro
    }
    sendState(true);
  };
  ui.touch.addEventListener('pointerup', end);
  ui.touch.addEventListener('pointercancel', end);

  holdButton(ui.mouseL, () => { S.mc[0]++; S.mb |= 1; sendState(true); }, () => { S.mb &= ~1; sendState(true); });
  holdButton(ui.mouseR, () => { S.mc[1]++; S.mb |= 2; sendState(true); }, () => { S.mb &= ~2; sendState(true); });
  ui.dbl.addEventListener('click', () => { buzz(); S.mc[2]++; sendState(true); });
  ui.shift.addEventListener('click', () => {
    S.mb ^= 4;
    const on = !!(S.mb & 4);
    ui.shift.setAttribute('aria-pressed', on ? 'true' : 'false');
    // stile da aria-pressed (css/remote-pad.css)
    sendState(true);
  });
  ui.laser.addEventListener('click', () => setLaser(!S.laser));
}

function setLaser(on) {
  S.laser = on && S.sensor ? 1 : 0;
  ui.laser.setAttribute('aria-pressed', S.laser ? 'true' : 'false');
  // stile da aria-pressed (css/remote-pad.css)
  ui.laser.textContent = !S.sensor ? tr('remote.pad.no_sensor_pad') : tr(S.laser ? 'remote.ptr.laser_on' : 'remote.ptr.laser_off');
  ui.laser.disabled = !S.sensor;
  sendState(true);
}

// ── menu ────────────────────────────────────────────────────────────────────
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

function groupLabel(g) {
  if (g.id === 'tb') return tr('remote.menu.toolbar');
  if (g.id === 'right') return g.label || tr('remote.menu.options');
  if (g.id === 'left') return `☰ ${g.label || tr('remote.menu.object')}`;
  return g.label;
}

function renderGroups() {
  ui.menuGroups.replaceChildren();
  // dall'alto in basso: ricerca › WP › configurazione, poi i menu del pannello
  const groups = [
    { id: 'res', label: tr('remote.nav.research') },
    { id: 'wp', label: tr('remote.nav.wp') },
    { id: 'dash', label: tr('remote.menu.dashboard') },
    ...(S.menu?.groups ?? []).map((g) => ({ id: g.id, label: groupLabel(g) })),
  ];
  if (!groups.some((g) => g.id === S.group)) S.group = groups.find((g) => g.id === 'tb')?.id ?? 'dash';
  for (const g of groups) {
    const b = el('button', 'rp-chip', g.label);
    b.type = 'button';
    b.setAttribute('aria-pressed', g.id === S.group ? 'true' : 'false');
    b.addEventListener('click', () => selectGroup(g.id));
    ui.menuGroups.append(b);
  }
}

function selectGroup(id) {
  S.group = id;
  S.openSub = null;
  S.hl = { id: null, idx: -1 };
  // menu sinistro e destro: si aprono anche sullo schermo
  sendRel({ t: 'echo', id: id === 'left' || id === 'right' ? id : null });
  if (id === 'dash') sendRel({ t: 'dash?' });
  if (id === 'res') loadResearches();
  if (id === 'wp') loadWps(S.navRes ?? S.where.res?.id);
  renderMenu();
}

// ── ricerche e workpackage (elenchi letti con la sessione del telefono, scelta eseguita dal computer)
async function navApi(params) {
  const res = await fetch(`api/remote_nav.php?${new URLSearchParams(params)}`, { credentials: 'same-origin', cache: 'no-store' });
  const j = await res.json().catch(() => null);
  if (!j?.success) throw new Error(j?.error || `HTTP ${res.status}`);
  return j.data;
}
async function loadResearches() {
  S.researches = null;
  try { S.researches = { list: await navApi({ action: 'researches' }) }; }
  catch (e) { S.researches = { list: [], error: e.message }; }
  if (S.tab === 'menu' && S.group === 'res') renderMenu();
}
async function loadWps(resId) {
  S.wps = null;
  if (!resId) { S.wps = { resId: null, list: [] }; renderMenu(); return; }
  try { S.wps = { resId, list: await navApi({ action: 'wps', res_id: resId }) }; }
  catch (e) { S.wps = { resId, list: [], error: e.message }; }
  if (S.tab === 'menu' && S.group === 'wp') renderMenu();
}
function renderNav() {
  const info = (text, cls = 'text-secondary') => ui.menuList.append(el('div', `list-group-item ${cls}`, text));
  if (S.group === 'res') {
    const d = S.researches;
    if (!d) return info(tr('remote.menu.loading'));
    if (d.error) info(d.error, 'text-danger');
    for (const r of d.list) {
      ui.menuList.append(itemRow({ label: r.year ? `${r.title} (${r.year})` : r.title, active: r.id === S.where.res?.id, icon: 'bi-journal-text' }, () => {
        buzz();
        S.navRes = r.id;
        S.navResTitle = r.title;
        selectGroup('wp');                    // poi si sceglie il WP
      }));
    }
    return;
  }
  // WP della ricerca scelta (o di quella aperta)
  const resTitle = S.navRes && S.navRes !== S.where.res?.id ? S.navResTitle : S.where.res?.title;
  const back = itemRow({ label: `‹ ${resTitle || tr('remote.nav.research')}`, icon: 'bi-journal-text' }, () => selectGroup('res'));
  back.classList.add('fw-semibold');
  ui.menuList.append(back);
  const d = S.wps;
  if (!d) return info(tr('remote.menu.loading'));
  if (d.error) info(d.error, 'text-danger');
  if (!d.list.length && !d.error) info(tr('remote.nav.no_wp'));
  const resId = d.resId;
  for (const w of d.list) {
    const here = resId === S.where.res?.id && w.id === S.where.wp?.id;
    ui.menuList.append(itemRow({ label: w.title, active: here, icon: 'bi-folder2-open', sub: undefined }, () => {
      if (here) return;
      if (!window.confirm(tr('remote.nav.confirm', { wp: w.title, res: resTitle || '' }))) return;
      buzz();
      sendRel({ t: 'go', res: resId, wp: w.id });
      setStatus(tr('remote.nav.going'));
    }));
  }
}

function itemRow(it, onClick, { sub = false, hl = false } = {}) {
  const b = el('button', `list-group-item list-group-item-action d-flex align-items-center gap-2 ${sub ? 'rp-sub' : ''} ${it.active ? 'active' : ''} ${hl ? 'rp-hl' : ''}`);
  b.type = 'button';
  if (it.disabled) b.disabled = true;
  if (it.icon && /^bi-[\w-]+$/.test(it.icon)) { const i = el('i', `bi ${it.icon}`); i.setAttribute('aria-hidden', 'true'); b.append(i); }
  b.append(el('span', 'flex-grow-1 text-start', it.label || '—'));
  if (it.active) b.setAttribute('aria-current', 'true');
  b.addEventListener('click', onClick);
  return b;
}

const exec = (id) => { buzz(); sendRel({ t: 'exec', rev: S.menu?.rev, id }); };

function renderMenu() {
  if (!ui.menuList) return;
  renderGroups();
  ui.menuList.replaceChildren();
  if (S.group === 'res' || S.group === 'wp') { renderNav(); return; }
  if (S.group === 'dash') {
    const d = S.dashes;
    if (!d) { ui.menuList.append(el('div', 'list-group-item text-secondary', tr('remote.menu.loading'))); return; }
    if (d.error) ui.menuList.append(el('div', 'list-group-item text-danger', d.error));
    if (!d.list.length && !d.error) ui.menuList.append(el('div', 'list-group-item text-secondary', tr('remote.menu.no_dash')));
    for (const r of d.list) {
      ui.menuList.append(itemRow({ label: r.name, active: r.id === d.current, icon: 'bi-layout-three-columns' }, () => {
        if (!window.confirm(tr('remote.menu.dash_confirm', { name: r.name }))) return;
        buzz();
        sendRel({ t: 'dash', id: r.id });
        setStatus(tr('remote.menu.dash_loading'));
      }));
    }
    return;
  }
  const g = S.menu?.groups.find((x) => x.id === S.group);
  if (!g) { ui.menuList.append(el('div', 'list-group-item text-secondary', S.menu ? tr('remote.menu.empty') : tr('remote.menu.loading'))); return; }
  let idx = 0;
  for (const it of g.items) {
    if (it.sep) {
      const hr = el('div', 'list-group-item p-0 bg-secondary-subtle');
      hr.style.height = '4px';
      hr.setAttribute('aria-hidden', 'true');
      ui.menuList.append(hr);
      continue;
    }
    if (Array.isArray(it.sub)) {
      const open = S.openSub === it.id;
      const row = itemRow({ ...it, label: `${it.label}  ${open ? '▾' : '▸'}` }, () => {
        S.openSub = open ? null : it.id;
        S.hl = { id: null, idx: -1 };
        sendRel({ t: 'echo', id: S.openSub });        // il menu della toolbar si apre anche sullo schermo
        renderMenu();
      });
      row.setAttribute('aria-expanded', open ? 'true' : 'false');
      ui.menuList.append(row);
      if (open) {
        it.sub.forEach((sb, k) => ui.menuList.append(itemRow(sb, () => exec(sb.id), { sub: true, hl: S.hl.id === it.id && S.hl.idx === k })));
      }
      continue;
    }
    const k = idx++;
    const hl = (S.group === 'left' || S.group === 'right') && S.hl.id === S.group && S.hl.idx === k;
    ui.menuList.append(itemRow(it, () => exec(it.id), { hl }));
  }
}

function onRel(data) {
  const m = parseMsg(data, REL_MAX);
  if (!m) return;
  S.lastMsgAt = performance.now();
  switch (m.t) {
    case 'panels': {
      const sel = ui.panel;
      sel.replaceChildren();
      if (!m.current) sel.append(new Option(tr('remote.page.choose_panel'), '', true, true));
      for (const p of m.list ?? []) {
        const o = new Option(`${p.label || p.app}${p.app ? ` (${p.app})` : ''}${p.busy ? ' · 📱' : ''}`, p.id, false, p.id === m.current);
        sel.append(o);
      }
      sel.disabled = !(m.list ?? []).length;
      if (!m.current) setStatus((m.list ?? []).length ? tr('remote.page.choose_panel') : tr('remote.page.no_panels'));
      else setStatus(tr('remote.pad.connected'));
      break;
    }
    case 'menu':
      S.menu = { rev: m.rev, groups: Array.isArray(m.groups) ? m.groups : [] };
      if (S.tab === 'menu') renderMenu();
      break;
    case 'hl':
      S.hl = { id: m.id ?? S.hl.id, idx: Number.isInteger(m.idx) ? m.idx : -1 };
      if (S.tab === 'menu') renderMenu();
      break;
    case 'dashes':
      S.dashes = { current: m.current ?? null, list: Array.isArray(m.list) ? m.list : [], error: m.error || '' };
      if (S.tab === 'menu') renderMenu();
      break;
    case 'done':
      if (!m.ok && m.msg) setStatus(String(m.msg));
      break;
    case 'resume':
      if (/^[0-9a-f]{64}$/.test(m.key ?? '')) S.resume = m.key;
      break;
    case 'bye':
      S.bye = true;
      break;
    case 'where':
      S.where = { res: m.res ?? null, wp: m.wp ?? null };
      if (S.navRes == null || S.navRes === S.where.res?.id) S.navRes = null;
      paintWhere();
      if (S.tab === 'menu') renderMenu();
      break;
    case 'going':
      setStatus(tr('remote.nav.going'));
      break;
    case 'fkeys':
      paintFKeys(Array.isArray(m.keys) ? m.keys : []);
      break;
  }
}

/** Tasti F1-F4: etichetta dal nodo Remote Button del flow, attenuati se nessun nodo li usa. */
function paintFKeys(keys) {
  for (const b of ui.fkeys) {
    const i = Number(b.dataset.fkey);
    const k = keys[i] ?? {};
    const name = `F${i + 1}`;
    const label = typeof k.label === 'string' ? k.label.slice(0, 24) : '';
    b.textContent = label || name;
    b.title = label ? `${name}: ${label}` : name;
    b.setAttribute('aria-label', b.title);
    b.classList.toggle('rp-unused', !k.used);
  }
}

/** Ricerca › WP in alto. */
function paintWhere() {
  const w = $('rpWhere');
  if (!w) return;
  const parts = [S.where.res?.title, S.where.wp?.title].filter(Boolean);
  w.textContent = parts.join(' › ');
  w.classList.toggle('d-none', !parts.length);
}

function setupTabsAndMenu() {
  for (const b of ui.tabs) b.addEventListener('click', () => setTab(b.dataset.tab));
  ui.panel.addEventListener('change', () => {
    if (ui.panel.value) sendRel({ t: 'target', id: ui.panel.value });
  });
  for (const r of document.querySelectorAll('input[name="rpMoveMode"]')) {
    r.addEventListener('change', () => { if (r.checked) sendRel({ t: 'mode', mode: r.value }); });
  }
  for (const b of ui.navs) {
    b.addEventListener('click', () => {
      buzz();
      sendRel({ t: 'nav', key: b.dataset.nav });
    });
  }
}

// ── schermo sempre acceso ───────────────────────────────────────────────────
async function keepAwake() {
  try { S.wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* non disponibile */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && S.dc?.readyState === 'open') keepAwake();
});

// ── collegamento ───────────────────────────────────────────────────────────
function shutdown(text) {
  if (S.closed) return;
  S.closed = true;
  for (const id of S.timers) clearInterval(id);
  S.timers = [];
  try { S.sensor?.stop(); } catch { /* noop */ }
  try { S.dc?.close(); } catch { /* noop */ }
  try { S.rel?.close(); } catch { /* noop */ }
  try { S.pc?.close(); } catch { /* noop */ }
  try { S.wakeLock?.release(); } catch { /* noop */ }
  ui.pad.classList.add('d-none');
  if (ui.dot) ui.dot.dataset.state = 'idle';
  setStatus(text);
}

function onMessage(data) {
  const m = parseMsg(data);
  if (!m) return;
  S.lastMsgAt = performance.now();
  if (m.t === 'hb') {
    if (typeof m.label === 'string' && m.label && !ui.panel.options.length) ui.label.textContent = m.label;
    setPanelMode(m.mode === 'model' || m.mode === 'view' ? m.mode : 'none');
  } else if (m.t === 'ping') {
    send({ t: 'pong', n: m.n, ts: m.ts });
  } else if (m.t === 'pong') {
    if (m.n === S.pingN && Number.isFinite(m.ts)) { S.rtt = Math.round(performance.now() - m.ts); paintInfo(); }
  }
}

/**
 * Collegamento WebRTC a un'offerta del computer (k = codice del QR o di ripresa).
 * Restituisce quando i due canali sono aperti; lancia un errore se non riesce.
 */
async function openLink(offerSdp, k) {
  const gen = ++S.gen;                       // eventi del collegamento precedente: ignorati
  const pc = new RTCPeerConnection(RTC_CONFIG);
  S.pc = pc;
  const chans = {};
  const gotChannel = new Promise((resolve) => {
    pc.addEventListener('datachannel', (e) => {
      chans[e.channel.label] = e.channel;
      if (chans.ra && chans.rel) resolve(chans);
    });
  });
  await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
  await pc.setLocalDescription(await pc.createAnswer());
  await waitIceComplete(pc);
  await remoteApi('answer', { body: { k, answer: pc.localDescription.sdp } });
  const got = await Promise.race([
    gotChannel,
    new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000)),
  ]).catch(() => { throw new Error(tr('remote.err.p2p')); });
  const lost = () => { if (gen === S.gen) onLinkLost(); };
  got.ra.addEventListener('message', (e) => onMessage(e.data));
  got.rel.addEventListener('message', (e) => onRel(e.data));
  got.ra.addEventListener('close', lost);
  got.rel.addEventListener('close', lost);
  pc.addEventListener('connectionstatechange', () => {
    if (pc.connectionState === 'failed' || pc.connectionState === 'closed') lost();
  });
  await Promise.all([waitChannelOpen(got.ra), waitChannelOpen(got.rel)]).catch(() => { throw new Error(tr('remote.err.p2p')); });
  S.dc = got.ra;
  S.rel = got.rel;
  S.lastMsgAt = performance.now();
  S.bye = false;
  sendRel({ t: 'sync' });
  sendState(true);
}

/**
 * Collegamento caduto. Con un codice di ripresa (la dashboard si sta ricaricando: cambio di
 * ricerca o WP) si riprova per 90 s; altrimenti è finita.
 */
async function onLinkLost() {
  if (S.closed || S.resuming) return;
  const key = S.resume;
  if (!key || S.bye) { shutdown(tr('remote.pad.closed')); return; }
  S.resuming = true;
  S.gen++;
  try { S.pc?.close(); } catch { /* noop */ }
  S.dc = null; S.rel = null;
  setStatus(tr('remote.nav.reconnecting'));
  if (ui.dot) ui.dot.dataset.state = 'lost';
  const t0 = Date.now();
  while (!S.closed && Date.now() - t0 < 90000) {
    await new Promise((r) => setTimeout(r, 1000));
    let offer = null;
    try { offer = await remoteApi('offer', { params: { k: key } }); } catch { continue; }   // non ancora pronta
    try {
      await openLink(offer.offer, key);
      S.resuming = false;
      setStatus(tr('remote.pad.connected'));
      return;
    } catch {
      try { S.pc?.close(); } catch { /* noop */ }
    }
  }
  S.resuming = false;
  shutdown(tr('remote.nav.reconnect_failed'));
}

async function connect() {
  ui.connect.disabled = true;
  // schermo intero: va chiesto subito nel tocco (su iPhone prima viene il permesso dei sensori)
  if (typeof window.DeviceOrientationEvent?.requestPermission !== 'function') enterFullscreen();
  try {
    // 1. sensori (permesso nel gesto)
    setStatus(tr('remote.pad.starting'));
    try {
      S.sensor = await startSensors(onReading);
      S.src = S.sensor.src;
    } catch (e) {
      // senza sensori resta il pad (https resta obbligatorio: lo chiede anche il collegamento)
      if (window.isSecureContext === false) throw e;
      S.sensor = null;
      S.src = 'none';
      S.noSensorMsg = e?.message || '';
    }

    // 2. offerta del pannello → risposta → canali aperti
    setStatus(tr('remote.pad.connecting'));
    const offer = await remoteApi('offer', { params: { k: K } });
    if (offer.label) ui.label.textContent = offer.label;
    await openLink(offer.offer, K);
  } catch (e) {
    try { S.sensor?.stop(); } catch { /* noop */ }
    try { S.pc?.close(); } catch { /* noop */ }
    S.sensor = null; S.pc = null;
    setStatus(e?.message || String(e));
    // il codice è ancora buono solo se la risposta non è stata depositata
    ui.connect.disabled = false;
    return;
  }

  // collegato
  ui.connect.classList.add('d-none');
  ui.pad.classList.remove('d-none');
  if (ui.dot) ui.dot.dataset.state = 'open';
  setStatus(tr('remote.pad.connected'));
  setActive(!!S.sensor);
  setLaser(true);
  S.timers.push(setInterval(() => { if (S.tab === 'menu') sendRel({ t: 'menu?' }); }, MENU_POLL_MS));
  if (!S.sensor) {
    ui.active.disabled = true;
    ui.zero.disabled = true;
    ui.active.textContent = tr('remote.pad.no_sensor_pad');
    if (S.noSensorMsg) ui.info.dataset.extra = S.noSensorMsg;
  }
  keepAwake();
  paintInfo();
  const hello = () => send({ t: 'hello', src: S.src, ua: isIOS ? 'iOS' : (/Android/.test(navigator.userAgent) ? 'Android' : 'web') });
  hello();
  S.timers.push(setInterval(hello, 1000));
  S.timers.push(setInterval(() => sendState(), PAD_FAST_MS));   // decide sendState se è ora
  S.timers.push(setInterval(() => send({ t: 'ping', n: ++S.pingN, ts: performance.now() }), 2000));
  S.timers.push(setInterval(() => {
    if (S.resuming) return;
    const quiet = performance.now() - S.lastMsgAt > LOST_AFTER_MS;
    // solo al cambio: gli altri avvisi (scegli un pannello, esito dei comandi) restano visibili
    if (quiet !== !!S.wasQuiet) setStatus(quiet ? tr('remote.state.lost') : tr('remote.pad.connected'));
    S.wasQuiet = quiet;
    if (ui.dot) ui.dot.dataset.state = quiet ? 'lost' : 'open';
  }, 1000));
}

// ── impostazioni: tema e mano (localStorage) ────────────────────────────────
const THEMES = ['a', 'b', 'c'];
const THEME_COLOR = { a: '#0B0C0E', b: '#F4F1EC', c: '#0E1216' };
function applyLook(theme, hand) {
  const root = document.documentElement;
  if (THEMES.includes(theme)) {
    root.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
    try { localStorage.setItem('raRemoteTheme', theme); } catch { /* noop */ }
  }
  if (hand === 'right' || hand === 'left') {
    root.dataset.hand = hand;
    try { localStorage.setItem('raRemoteHand', hand); } catch { /* noop */ }
  }
}
function setupSettings() {
  if (!ui.gear || !ui.sheet) return;
  const root = document.documentElement;
  const sync = () => {
    for (const r of document.querySelectorAll('input[name="rpTheme"]')) r.checked = r.value === (root.dataset.theme || 'a');
    for (const r of document.querySelectorAll('input[name="rpHand"]')) r.checked = r.value === (root.dataset.hand || 'right');
  };
  const open = () => { sync(); ui.sheet.hidden = false; ui.sheetClose?.focus(); };
  const close = () => { ui.sheet.hidden = true; ui.gear.focus(); };
  ui.gear.addEventListener('click', open);
  ui.sheetClose?.addEventListener('click', close);
  ui.sheet.addEventListener('click', (e) => { if (e.target === ui.sheet) close(); });
  ui.sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  for (const r of document.querySelectorAll('input[name="rpTheme"]')) r.addEventListener('change', () => { if (r.checked) applyLook(r.value, null); });
  for (const r of document.querySelectorAll('input[name="rpHand"]')) r.addEventListener('change', () => { if (r.checked) applyLook(null, r.value); });
  applyLook(root.dataset.theme || 'a', null);   // colore della barra del browser
}

// ── schermo intero (barra del browser nascosta) ─────────────────────────────
const fsEl = () => document.fullscreenElement ?? document.webkitFullscreenElement ?? null;
function enterFullscreen() {
  const el = document.documentElement;
  const req = el.requestFullscreen ?? el.webkitRequestFullscreen;
  if (!req || fsEl()) return;
  try { const p = req.call(el, { navigationUI: 'hide' }); p?.catch?.(() => {}); } catch { /* non permesso */ }
}
function toggleFullscreen() {
  if (fsEl()) { (document.exitFullscreen ?? document.webkitExitFullscreen)?.call(document)?.catch?.(() => {}); }
  else enterFullscreen();
}
function paintFullscreen() {
  if (!ui.full) return;
  const on = !!fsEl();
  ui.full.setAttribute('aria-pressed', on ? 'true' : 'false');
  ui.full.setAttribute('aria-label', tr(on ? 'remote.pad.fullscreen_exit' : 'remote.pad.fullscreen'));
  ui.full.title = ui.full.getAttribute('aria-label');
  ui.full.querySelector('i')?.setAttribute('class', on ? 'bi bi-fullscreen-exit' : 'bi bi-arrows-fullscreen');
}
function setupFullscreen() {
  if (!ui.full) return;
  const can = document.fullscreenEnabled ?? document.webkitFullscreenEnabled ?? false;
  ui.full.classList.toggle('d-none', !can);
  ui.full.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', paintFullscreen);
  document.addEventListener('webkitfullscreenchange', paintFullscreen);
  paintFullscreen();
}

if (K && ui.connect) {
  if (typeof RTCPeerConnection !== 'function') {
    setStatus(tr('remote.err.no_webrtc'));
    ui.connect.disabled = true;
  }
  ui.connect.addEventListener('click', connect);
  ui.active.addEventListener('click', () => setActive(!S.active));
  ui.zero.addEventListener('click', () => { S.zero++; sendState(true); });
  setupPad();
  setupPointer();
  setupTabsAndMenu();
  setupFullscreen();
  setupSettings();
  ui.close.addEventListener('click', () => { S.bye = true; sendRel({ t: 'bye' }); shutdown(tr('remote.pad.closed')); });
  window.addEventListener('pagehide', () => shutdown(''));
}
