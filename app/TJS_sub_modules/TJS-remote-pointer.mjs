// TJS-remote-pointer.mjs — puntatore nel pannello comandato dal cellulare (_doc/arch-iot-dispositivi.md §13.7)
// Usato da TJS-remote-orient.mjs (stesso collegamento, scheda «Puntatore» del cellulare).
//
// Una pagina web non può muovere il puntatore del computer: il pannello disegna un puntatore
// suo e manda gli eventi del mouse all'elemento che sta sotto. Il puntatore si muove su TUTTO il
// corpo del pannello (2026-12-05): disegno 3D e finestre degli strumenti che vi si aprono
// (oggetti della scena, luci, taglio, collima, misura…). Solo con Orbit.
//
// Sul disegno 3D: selezione, misure e punti collimati (Shift + clic) come col mouse; destro tenuto
// = sposta la vista (la scena segue il puntatore); doppio clic = «centra qui» (il punto indicato
// diventa il centro dell'orbita, la direzione resta). Il sinistro tenuto non gira la camera.
// Su una finestra: clic all'elemento sotto il puntatore (pulsanti, caselle, righe, campioni);
// sinistro tenuto su un cursore (input range) = il valore segue il puntatore; destro tenuto =
// la finestra scorre; doppio clic = dblclick. Limiti del browser: un <select> nativo non si apre
// con un clic simulato, nei campi di testo non si può scrivere.
//
// Movimento, insieme:
//   - laser: il giroscopio come un puntatore laser, ±20° dal centro = metà larghezza del pannello;
//   - touchpad: il dito sposta il puntatore (somma totale nel messaggio: nessun movimento perso).
// Zero (sul cellulare): puntatore al centro del disegno, la direzione attuale del telefono = lì.
// Alla pressione di un tasto il laser si ferma per FREEZE_MS: il dito che preme fa sobbalzare
// il telefono e il clic cadrebbe accanto.

import { THREE } from "./TJS-loaders.mjs";
import { resolveHit } from "./TJS-hit-utils.mjs";

const LASER_HALF = 20 * Math.PI / 180;   // ±20° = metà larghezza
const FREEZE_MS  = 150;
const TP_GAIN    = 1.6;                  // pixel del pannello per pixel del touchpad
const TAU_S      = 0.03;
const MOUSE_ID   = 1;                    // id del mouse in Chrome: setPointerCapture non fallisce

/**
 * opts.userFrame(q) → riferimento dell'utente (TJS-remote-orient.mjs);
 * opts.onCameraMoved() → la camera è stata spostata da qui (pan, centra qui).
 */
export function tjsCreateRemotePointer(state, { userFrame, onCameraMoved } = {}) {
  let active = false;
  const pos    = { x: 0, y: 0 };          // mostrato (pixel del corpo del pannello)
  const base   = { x: 0, y: 0 };          // posizione senza laser
  const laser  = { x: 0, y: 0 };          // scostamento del laser
  let laserOn = false, laserZeroPending = false;
  const q0inv = new THREE.Quaternion(), U = new THREE.Quaternion(), Uinv = new THREE.Quaternion();
  let lastTp = null, lastMc = null, lastMb = 0, lastZ = null;
  let freezeUntil = 0;
  let lDown = false, rDown = false, shift = false;
  let lOn = null;                         // sinistro premuto su: { kind: 'canvas' | 'dom', el, range }
  let rOn = null;                         // destro tenuto su: { kind: 'canvas' } | { kind: 'dom', scroll }
  let orbitWas = null;
  const lastPos = { x: 0, y: 0 };
  let el = null;

  const canvas = () => state.renderer?.domElement ?? null;
  /** Corpo del pannello: disegno 3D e finestre degli strumenti. */
  const region = () => state.bodyEl ?? canvas()?.parentElement ?? null;
  const size = () => { const r = region(); return { w: r?.clientWidth || 1, h: r?.clientHeight || 1 }; };
  const orbitOk = () => state.activeControls === 'orbit' && !!state.orbitControls;
  /** Punto del puntatore in coordinate della finestra del browser. */
  const client = () => { const r = region().getBoundingClientRect(); return { x: r.left + pos.x, y: r.top + pos.y }; };

  /** Che cosa c'è sotto il puntatore: il disegno 3D, un elemento del pannello o niente. */
  function under() {
    const reg = region(), c = canvas();
    if (!reg) return { kind: 'none', el: null };
    const p = client();
    const hit = document.elementFromPoint(p.x, p.y);      // il puntatore disegnato non intercetta (pointer-events: none)
    if (!hit || !reg.contains(hit)) return { kind: 'none', el: null };
    if (hit === c) return { kind: 'canvas', el: c };
    return { kind: 'dom', el: hit };
  }

  // ── puntatore disegnato ────────────────────────────────────────────────
  function ensureEl() {
    const reg = region();
    if (!reg) return null;
    if (el?.isConnected) return el;
    el = document.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = 'position:absolute;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;'
      + 'border-radius:50%;border:3px solid #fff;box-shadow:0 0 0 2px #000,0 0 8px rgba(0,0,0,.6);'
      + 'pointer-events:none;z-index:1040;display:none;';
    reg.append(el);
    return el;
  }
  function paintEl() {
    const e = ensureEl();
    if (!e) return;
    e.style.display = active ? 'block' : 'none';
    if (active) {
      // posizione rispetto al contenitore posizionato del puntatore (di solito il corpo stesso)
      const rr = region().getBoundingClientRect();
      const par = (e.offsetParent ?? document.body).getBoundingClientRect();
      const ox = rr.left - par.left, oy = rr.top - par.top;
      e.style.transform = `translate(${(ox + pos.x).toFixed(1)}px, ${(oy + pos.y).toFixed(1)}px)`;
    }
    e.style.background = lDown ? 'rgba(13,110,253,.85)' : rDown ? 'rgba(25,135,84,.85)' : 'transparent';
    e.style.borderColor = shift ? '#fd7e14' : '#fff';
  }

  // ── eventi ─────────────────────────────────────────────────────────────
  function fireOn(target, type, button, buttons, Ctor = PointerEvent) {
    if (!target) return;
    const p = client();
    target.dispatchEvent(new Ctor(type, {
      bubbles: true, cancelable: true, composed: true, view: window,
      clientX: p.x, clientY: p.y, screenX: p.x, screenY: p.y,
      button, buttons, shiftKey: shift, detail: type === 'dblclick' ? 2 : 1,
      pointerId: MOUSE_ID, pointerType: 'mouse', isPrimary: true,
    }));
  }

  /** Cursore (input range): il valore dalla posizione del puntatore. */
  function setRange(input) {
    const r = input.getBoundingClientRect();
    const p = client();
    const min = Number(input.min || 0), max = Number(input.max || 100);
    const step = input.step === 'any' ? 0 : Number(input.step || 1);
    let v = min + (max - min) * Math.max(0, Math.min(1, (p.x - r.left) / Math.max(1, r.width)));
    if (step > 0) v = min + Math.round((v - min) / step) * step;
    const s = String(Math.max(min, Math.min(max, v)));
    if (input.value === s) return;
    input.value = s;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  /** Il contenitore che scorre sotto il puntatore (dentro il pannello). */
  function scrollable(node) {
    const reg = region();
    for (let n = node; n && n !== reg; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (/(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1) return n;
    }
    return null;
  }

  function leftDown() {
    if (lDown) return;
    lDown = true;
    const u = under();
    if (u.kind === 'canvas') {
      // la camera non gira trascinando: lo fa già il giroscopio
      const oc = state.orbitControls;
      if (oc) { orbitWas = oc.enabled; oc.enabled = false; }
      lOn = { kind: 'canvas', el: u.el };
      fireOn(u.el, 'pointerdown', 0, 1);
      fireOn(u.el, 'mousedown', 0, 1, MouseEvent);
      return;
    }
    if (u.kind === 'dom') {
      const range = u.el.closest?.('input[type="range"]') ?? null;
      lOn = { kind: 'dom', el: u.el, range };
      fireOn(u.el, 'pointerdown', 0, 1);
      fireOn(u.el, 'mousedown', 0, 1, MouseEvent);
      const f = u.el.closest?.('button, a[href], input, select, textarea, [tabindex]');
      try { f?.focus({ preventScroll: true }); } catch { /* noop */ }
      if (range && !range.disabled) setRange(range);
      return;
    }
    lOn = { kind: 'none' };
  }

  function leftUp() {
    if (!lDown) return;
    lDown = false;
    const on = lOn;
    lOn = null;
    if (on?.kind === 'canvas') {
      fireOn(on.el, 'pointerup', 0, 0);
      fireOn(on.el, 'mouseup', 0, 0, MouseEvent);
      fireOn(on.el, 'click', 0, 0, MouseEvent);
      const oc = state.orbitControls;
      if (oc && orbitWas !== null) oc.enabled = orbitWas;
      orbitWas = null;
      return;
    }
    if (on?.kind === 'dom') {
      const u = under();
      const upEl = u.kind === 'dom' ? u.el : on.el;
      fireOn(upEl, 'pointerup', 0, 0);
      fireOn(upEl, 'mouseup', 0, 0, MouseEvent);
      if (on.range) {
        on.range.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      // clic solo se si lascia sullo stesso elemento (o dentro): click() vero, così caselle,
      // etichette e pulsanti si comportano come col mouse
      if (upEl === on.el || on.el.contains(upEl) || upEl.contains(on.el)) {
        const tgt = on.el;
        if (typeof tgt.click === 'function') tgt.click();
        else fireOn(tgt, 'click', 0, 0, MouseEvent);
      }
    }
  }

  function rightDown() {
    const u = under();
    if (u.kind === 'canvas' && orbitOk()) rOn = { kind: 'canvas' };
    else if (u.kind === 'dom') rOn = { kind: 'dom', scroll: scrollable(u.el) };
    else rOn = null;
  }

  // ── camera ─────────────────────────────────────────────────────────────
  function worldPerPixel() {
    const cam = state.camera, oc = state.orbitControls;
    const h = canvas()?.clientHeight || 1;
    if (cam.isOrthographicCamera) return Math.abs(cam.top - cam.bottom) / Math.max(1e-6, cam.zoom) / h;
    const dist = cam.position.distanceTo(oc.target);
    return 2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) / h;
  }
  function pan(dx, dy) {
    const cam = state.camera, oc = state.orbitControls;
    const k = worldPerPixel();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    const d = right.multiplyScalar(-dx * k).addScaledVector(up, dy * k);   // la scena segue il puntatore
    cam.position.add(d);
    oc.target.add(d);
    oc._tjsCodeMoveAt = performance.now();
    try { oc.update(); } catch { /* noop */ }
    onCameraMoved?.();
  }
  /** Doppio clic sul disegno: il punto indicato diventa il centro dell'orbita, la direzione resta. */
  function centerHere() {
    const cam = state.camera, oc = state.orbitControls, c = canvas();
    if (!cam || !oc || !c || !state.modelsRoot) return false;
    const cr = c.getBoundingClientRect(), p = client();
    const ndc = new THREE.Vector2(((p.x - cr.left) / cr.width) * 2 - 1, -((p.y - cr.top) / cr.height) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, cam);
    const hit = resolveHit(rc, [state.modelsRoot], false, state.pointHitFilter);
    if (!hit?.point) return false;
    const d = hit.point.clone().sub(oc.target);
    cam.position.add(d);
    oc.target.copy(hit.point);
    oc._tjsCodeMoveAt = performance.now();
    try { oc.update(); } catch { /* noop */ }
    // il punto ora è al centro del disegno: anche il puntatore
    toCenter();
    onCameraMoved?.();
    state.markDirty?.();
    return true;
  }
  function doubleClick() {
    const u = under();
    if (u.kind === 'canvas') { if (orbitOk()) centerHere(); return; }
    if (u.kind === 'dom') fireOn(u.el, 'dblclick', 0, 0, MouseEvent);
  }

  /** Centro del disegno 3D, in coordinate del pannello. */
  function toCenter() {
    const c = canvas(), reg = region();
    if (c && reg) {
      const cr = c.getBoundingClientRect(), rr = reg.getBoundingClientRect();
      base.x = cr.left - rr.left + cr.width / 2;
      base.y = cr.top - rr.top + cr.height / 2;
    } else {
      const { w, h } = size();
      base.x = w / 2; base.y = h / 2;
    }
    laser.x = laser.y = 0;
    laserZeroPending = true;
  }

  function clampBase() {
    const { w, h } = size();
    base.x = Math.max(-laser.x, Math.min(w - laser.x, base.x));
    base.y = Math.max(-laser.y, Math.min(h - laser.y, base.y));
  }

  function activate() {
    active = true;
    toCenter();
    pos.x = base.x; pos.y = base.y;
    lastPos.x = pos.x; lastPos.y = pos.y;
    lastTp = null; lastMc = null; lastMb = 0; laserOn = false;
    paintEl();
  }

  function deactivate() {
    leftUp();
    rDown = false; rOn = null; shift = false;
    active = false;
    laserOn = false;
    paintEl();
  }

  // ── messaggi ───────────────────────────────────────────────────────────
  function onMsg(o) {
    if (!o.pm || !orbitOk()) { if (active) deactivate(); lastZ = o.z; return; }
    if (!active) activate();
    const now = performance.now();

    // Zero: centro
    if (lastZ !== null && o.z !== lastZ) toCenter();
    lastZ = o.z;

    // touchpad (somma totale: si usa la differenza)
    if (lastTp) {
      base.x += (o.tp[0] - lastTp[0]) * TP_GAIN;
      base.y += (o.tp[1] - lastTp[1]) * TP_GAIN;
      clampBase();
    }
    lastTp = o.tp.slice();

    // laser
    const useLaser = o.a === 2 && !!o.q;
    if (useLaser) {
      const q = new THREE.Quaternion(o.q[0], o.q[1], o.q[2], o.q[3]).normalize();
      if (!laserOn || laserZeroPending) {
        base.x += laser.x; base.y += laser.y;
        laser.x = laser.y = 0;
        q0inv.copy(q).invert();
        U.copy(userFrame(q));
        Uinv.copy(U).invert();
        laserOn = true;
        laserZeroPending = false;
      } else if (now >= freezeUntil) {
        const rel = q.multiply(q0inv).premultiply(Uinv).multiply(U);   // rotazione nel riferimento dell'utente
        const d = new THREE.Vector3(0, 0, -1).applyQuaternion(rel);
        const yaw = Math.atan2(d.x, -d.z);
        const pitch = Math.asin(Math.max(-1, Math.min(1, d.y)));
        const k = (size().w / 2) / LASER_HALF;
        laser.x = k * yaw;
        laser.y = -k * pitch;
      }
    } else if (laserOn) {
      base.x += laser.x; base.y += laser.y;     // il puntatore resta dov'è
      laser.x = laser.y = 0;
      laserOn = false;
      clampBase();
    }

    // tasti
    const mc = o.mc, mb = o.mb;
    shift = !!(mb & 4);
    if (lastMc) {
      const presses = Math.max(0, mc[0] - lastMc[0]);
      const held = !!(mb & 1);
      if (presses || held !== !!(lastMb & 1)) freezeUntil = now + FREEZE_MS;
      for (let n = 0; n < Math.min(presses, 3); n++) {
        if (n > 0 || lDown) leftUp();
        leftDown();
      }
      if (!held && lDown) leftUp();
      const r = !!(mb & 2);
      if (r !== rDown || mc[1] !== lastMc[1]) freezeUntil = now + FREEZE_MS;
      if (r && !rDown) rightDown();
      if (!r) rOn = null;
      rDown = r;
      if (mc[2] !== lastMc[2]) { freezeUntil = now + FREEZE_MS; doubleClick(); }
    }
    lastMc = mc.slice();
    lastMb = mb;
    paintEl();
  }

  /** Dal ciclo di disegno. true = la camera si è mossa (pan). */
  function frame(dt) {
    if (!active) return false;
    const { w, h } = size();
    const tx = Math.max(0, Math.min(w, base.x + laser.x));
    const ty = Math.max(0, Math.min(h, base.y + laser.y));
    const k = 1 - Math.exp(-Math.min(dt, 0.1) / TAU_S);
    pos.x += (tx - pos.x) * k;
    pos.y += (ty - pos.y) * k;
    if (Math.abs(tx - pos.x) < 0.2) pos.x = tx;
    if (Math.abs(ty - pos.y) < 0.2) pos.y = ty;
    const dx = pos.x - lastPos.x, dy = pos.y - lastPos.y;
    if (!dx && !dy) return false;
    lastPos.x = pos.x; lastPos.y = pos.y;
    paintEl();
    if (lDown && lOn) {
      if (lOn.kind === 'canvas') fireOn(lOn.el, 'pointermove', -1, 1);
      else if (lOn.kind === 'dom') {
        if (lOn.range && !lOn.range.disabled) setRange(lOn.range);
        else { const u = under(); if (u.el) fireOn(u.el, 'pointermove', -1, 1); }
      }
    }
    if (rDown && rOn?.kind === 'canvas' && orbitOk()) { pan(dx, dy); return true; }
    if (rDown && rOn?.kind === 'dom' && rOn.scroll) rOn.scroll.scrollTop -= dy;   // il contenuto segue il puntatore
    return false;
  }

  return {
    get active() { return active; },
    get position() { return { ...pos }; },
    onMsg,
    frame,
    reset: deactivate,
    dispose() { deactivate(); el?.remove(); el = null; },
  };
}
