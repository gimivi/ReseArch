// TJS-remote-orient.mjs — il cellulare orienta il modello o la vista di un pannello TJS
// _doc/arch-iot-dispositivi.md §13. Collegamento, finestra e menu: app/shared/remote-hub.mjs.
//
// Il cellulare manda il suo orientamento assoluto (quaternione dispositivo → Terra). Qui si usa
// solo la ROTAZIONE DALLO "ZERO": quando si collega, si tocca Zero o si riprende dopo la pausa,
// la posa del cellulare in quel momento diventa il punto di partenza e il modello (o la vista)
// riparte da dove si trova. La bussola serve quindi solo a tenere ferma la direzione
// orizzontale (senza, ruotando il cellulare in piano la vista deriverebbe).
//
// Corrispondenza intuitiva, comunque si tenga il cellulare:
//   - in piano (schermo in alto): "avanti" è la punta del cellulare;
//   - in verticale (schermo verso di sé): "avanti" è il retro del cellulare;
//   "avanti" corrisponde alla direzione in cui guarda la camera, l'alto all'alto della scena.
// Modo "model": il modello gira come il cellulare, attorno al centro dell'orbita.
// Modo "view": la camera gira attorno al centro dell'orbita in senso opposto (il modello SEMBRA
// girare come il cellulare, ma le sue coordinate non cambiano: misure e tagli restano validi).
//
// Fluidità: ogni messaggio aggiorna solo la rotazione "obiettivo"; a ogni fotogramma la rotazione
// mostrata la raggiunge con un filtro di ~30 ms (frame(dt), chiamata dal ciclo di model_TJS.mjs).
//
// Pad (2026-12-05): il cellulare manda anche VELOCITÀ (joystick, Su/Giù, zoom), non spostamenti:
// a ogni fotogramma la camera si muove di velocità × dt, finché arrivano messaggi (dopo
// PAD_STOP_MS di silenzio si ferma). La velocità è proporzionale alla distanza dal centro
// dell'orbita, così lo stesso pad va bene per un edificio e per un dettaglio. Solo con Orbit.
//   avanti/destra: camera e centro si spostano insieme in orizzontale (si cammina);
//   su/giù: lungo l'alto della scena; zoom: la camera si avvicina al centro (ortografica: zoom).
// Tocchi singoli (contatori, un messaggio perso non li perde): Inquadra tutto, vista
// precedente/successiva (le viste principali). I tasti F1-F4 non passano di qui: valgono per
// tutte le App, nodi ReseArch/Remote/Button (app/shared/remote-hub.mjs, §13.10).
//
// Puntatore (scheda «Puntatore» del cellulare): TJS-remote-pointer.mjs. Il giroscopio gira la
// scena solo con a = 1 (scheda «Muovi», attivo); con a = 2 fa da laser per il puntatore.
// Il collegamento arriva da app/shared/remote-hub.mjs (uno per pagina): dispose() lascia il
// cellulare collegato alla pagina (detachPanel), Scollega lo chiude (close).

import { THREE } from "./TJS-loaders.mjs";
import { t } from "../shared/i18n.mjs";
import { PAD_STOP_MS } from "../shared/remote-proto.mjs";
import { tjsCreateRemotePointer } from "./TJS-remote-pointer.mjs";

const TAU_S  = 0.03;                       // costante di tempo del filtro (secondi)
const WALK_RATE = 0.8;                     // a fondo corsa: 0,8 × distanza dal centro al secondo
const ZOOM_RATE = 1.2;                     // a fondo corsa: distanza × e^(−1,2) al secondo
const VIEW_CYCLE = ['Front', 'Right', 'Back', 'Left', 'Top'];
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Riferimento dell'utente (x destra, y alto, z verso di sé) in coordinate della Terra, dallo zero q0. */
function _userFrame(q0) {
  const yW = new THREE.Vector3(0, 1, 0).applyQuaternion(q0);   // punta del cellulare
  const zW = new THREE.Vector3(0, 0, 1).applyQuaternion(q0);   // uscente dallo schermo
  const flat = Math.abs(zW.z) > 0.7;
  const fwd = flat ? yW : zW.clone().negate();
  const f = new THREE.Vector3(fwd.x, fwd.y, 0);
  if (f.lengthSq() < 1e-6) f.set(yW.x, yW.y, 0);
  if (f.lengthSq() < 1e-6) f.set(0, 1, 0);
  f.normalize();
  const up = new THREE.Vector3(0, 0, 1);
  const right = new THREE.Vector3(f.y, -f.x, 0);
  const m = new THREE.Matrix4().makeBasis(right, up, f.clone().negate());
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/** Rotazione attorno all'asse verticale della scena che porta -Z nella direzione orizzontale della camera. */
function _cameraYaw(cam) {
  const d = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
  d.y = 0;
  if (d.lengthSq() < 1e-6) {            // camera verticale: vale l'alto dello schermo
    d.copy(new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion));
    d.y = 0;
  }
  if (d.lengthSq() < 1e-6) return new THREE.Quaternion();
  return new THREE.Quaternion().setFromAxisAngle(Y_AXIS, Math.atan2(-d.x, -d.z));
}

/**
 * opts: onChange(c) quando cambia il collegamento o il modo; setView(name) vista principale
 * (TJS-mainviews: Front, Right, …); fitAll() inquadra tutto dalla direzione attuale.
 */
export function tjsCreateRemoteOrient(state, { onChange, setView, fitAll } = {}) {
  const c = {
    link:   null,
    mode:   'view',
    modes:  [
      { id: 'view',  label: t('remote.mode.view') },
      { id: 'model', label: t('remote.mode.model') },
    ],
    actions: [],
  };

  let unOrient = null, unState = null;
  let qPhone   = null;                  // ultimo orientamento ricevuto
  let needZero = true;
  let lastA    = 0, lastZ = null;
  let dragging = false;
  let origModel = null;                 // posa del modello al collegamento (per "Rimetti com'era")
  // pad
  const vel  = [0, 0, 0, 0];            // avanti, destra, su, zoom
  let velAt  = 0;                       // quando è arrivato l'ultimo messaggio
  let lastE  = null;
  let viewIdx = -1;
  // puntatore: la camera spostata da lì (pan, centra qui) = nuovo zero per la rotazione
  const pointer = tjsCreateRemotePointer(state, {
    userFrame: (q) => _userFrame(q),
    onCameraMoved: () => { needZero = true; haveZero = false; },
  });

  // stato dello zero
  const q0inv  = new THREE.Quaternion();
  const U      = new THREE.Quaternion();
  const Uinv   = new THREE.Quaternion();
  const C      = new THREE.Quaternion();
  const Cinv   = new THREE.Quaternion();
  const pivot  = new THREE.Vector3();
  const base   = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
  const wTarget = new THREE.Quaternion();
  const wCur    = new THREE.Quaternion();
  let haveZero = false;

  const tmpQ = new THREE.Quaternion();
  const tmpV = new THREE.Vector3();

  const orbit = () => state.orbitControls;
  const orbitActive = () => state.activeControls === 'orbit' && !!orbit();

  function _rezero() {
    if (!qPhone) { needZero = true; return; }
    q0inv.copy(qPhone).invert();
    U.copy(_userFrame(qPhone));
    Uinv.copy(U).invert();
    C.copy(_cameraYaw(state.camera));
    Cinv.copy(C).invert();
    pivot.copy(orbit()?.target ?? new THREE.Vector3());
    if (c.mode === 'model') {
      base.pos.copy(state.modelsRoot.position);
      base.quat.copy(state.modelsRoot.quaternion);
    } else {
      base.pos.copy(state.camera.position);
      base.quat.copy(state.camera.quaternion);
    }
    wTarget.identity();
    wCur.identity();
    haveZero = true;
    needZero = false;
  }

  /** Rotazione del cellulare dallo zero, nel riferimento della scena. */
  function _updateTarget() {
    tmpQ.copy(qPhone).multiply(q0inv);                 // rotazione nel riferimento della Terra
    tmpQ.premultiply(Uinv).multiply(U);                // … nel riferimento dell'utente
    wTarget.copy(C).multiply(tmpQ).multiply(Cinv);     // … nella scena (alto = alto)
  }

  function _apply() {
    if (c.mode === 'model') {
      const root = state.modelsRoot;
      tmpV.copy(base.pos).sub(pivot).applyQuaternion(wCur).add(pivot);
      root.position.copy(tmpV);
      root.quaternion.copy(wCur).multiply(base.quat);
      root.updateMatrixWorld(true);
      return;
    }
    // vista: la camera gira attorno al centro in senso opposto
    const inv = tmpQ.copy(wCur).invert();
    const cam = state.camera;
    cam.position.copy(base.pos).sub(pivot).applyQuaternion(inv).add(pivot);
    cam.quaternion.copy(inv).multiply(base.quat);
    const oc = orbit();
    if (oc) {
      oc._tjsCodeMoveAt = performance.now();   // OnCameraSettled: movimento "da codice"
      try { oc.update(); } catch { /* noop */ }
    }
  }

  function _onOrient(o) {
    _onPad(o);
    pointer.onMsg(o);
    if (!o.q) return;                            // cellulare senza sensori: solo il pad
    qPhone = new THREE.Quaternion(o.q[0], o.q[1], o.q[2], o.q[3]).normalize();
    const rot = o.a === 1 ? 1 : 0;               // 2 = laser del puntatore, non gira la scena
    if (rot && !lastA) needZero = true;          // ripresa dopo la pausa
    if (lastZ !== null && o.z !== lastZ) needZero = true;   // "Zero" toccato sul cellulare
    lastA = rot;
    lastZ = o.z;
    if (!rot || dragging) return;
    if (c.mode === 'view' && !orbitActive()) return;
    if (needZero || !haveZero) _rezero();
    _updateTarget();
  }

  // ── pad ──────────────────────────────────────────────────────────────────
  function _onPad(o) {
    for (let i = 0; i < 4; i++) vel[i] = o.v?.[i] ?? 0;
    velAt = o.at ?? performance.now();
    // tocchi singoli: il primo messaggio fissa solo i contatori
    if (lastE) {
      if (o.e[0] !== lastE[0]) _command(() => fitAll?.());
      if (o.e[1] !== lastE[1]) _command(() => _cycleView(-1));
      if (o.e[2] !== lastE[2]) _command(() => _cycleView(1));
    }
    lastE = o.e.slice();
  }

  function _command(fn) {
    if (!orbitActive()) return;
    try { fn(); } catch (e) { console.warn('[remote]', e); }
    needZero = true; haveZero = false;           // la camera è cambiata: riparte da qui
    state.markDirty?.();
  }

  function _cycleView(step) {
    if (!setView) return;
    viewIdx = (viewIdx + step + VIEW_CYCLE.length) % VIEW_CYCLE.length;
    setView(VIEW_CYCLE[viewIdx]);
  }

  /** Movimento del pad per questo fotogramma. true = la camera si è mossa. */
  function _padFrame(dt) {
    if (performance.now() - velAt > PAD_STOP_MS) vel.fill(0);   // collegamento muto: ci si ferma
    const [vf, vs, vu, vz] = vel;
    if (!vf && !vs && !vu && !vz) return false;
    if (dragging || !orbitActive()) return false;
    const cam = state.camera, oc = orbit();
    const h = Math.min(dt, 0.1);
    const offset = tmpV.copy(cam.position).sub(oc.target);
    const dist = Math.max(1e-4, offset.length());
    const ortho = !!cam.isOrthographicCamera;
    const scale = ortho ? Math.abs(cam.top - cam.bottom) / Math.max(1e-6, cam.zoom) : dist;

    // camminare: avanti e destra in orizzontale, su lungo Y
    if (vf || vs || vu) {
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
      fwd.y = 0;
      if (fwd.lengthSq() < 1e-8) { fwd.set(0, 1, 0).applyQuaternion(cam.quaternion); fwd.y = 0; }
      if (fwd.lengthSq() < 1e-8) fwd.set(0, 0, -1);
      fwd.normalize();
      const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
      const d = new THREE.Vector3()
        .addScaledVector(fwd, vf).addScaledVector(right, vs).addScaledVector(Y_AXIS, vu)
        .multiplyScalar(scale * WALK_RATE * h);
      cam.position.add(d);
      oc.target.add(d);
      // modo vista: la rotazione del cellulare segue il centro; modo modello: il modello continua
      // a girare attorno al suo punto (spostarlo ora lo farebbe saltare)
      if (c.mode === 'view') { pivot.add(d); base.pos.add(d); }
    }

    // zoom: avanti = più vicino
    if (vz) {
      const k = Math.exp(-vz * ZOOM_RATE * h);
      if (ortho) {
        const z = cam.zoom / k;
        cam.zoom = Math.min(oc.maxZoom ?? Infinity, Math.max(oc.minZoom ?? 0, z));
        cam.updateProjectionMatrix();
      } else {
        const nd = Math.min(oc.maxDistance ?? Infinity, Math.max(oc.minDistance ?? 0, 1e-3, dist * k));
        const f = nd / dist;
        tmpV.copy(cam.position).sub(oc.target);
        cam.position.copy(oc.target).addScaledVector(tmpV, f);
        if (c.mode === 'view') base.pos.sub(pivot).multiplyScalar(f).add(pivot);
        if (cam.near > nd / 4) { cam.near = nd / 100; cam.updateProjectionMatrix(); }
      }
    }
    oc._tjsCodeMoveAt = performance.now();
    try { oc.update(); } catch { /* noop */ }
    return true;
  }

  // trascinamento col mouse durante il controllo: il cellulare si ferma, poi riparte da lì
  const onStart = () => { dragging = true; };
  const onEnd   = () => { dragging = false; needZero = true; };

  c.attach = (link) => {
    c.detach();
    c.link = link;
    origModel = { pos: state.modelsRoot.position.clone(), quat: state.modelsRoot.quaternion.clone() };
    needZero = true; haveZero = false; lastA = 0; lastZ = null; qPhone = null;
    vel.fill(0); velAt = 0; lastE = null; viewIdx = -1;
    unOrient = link.on('orient', _onOrient);
    unState  = link.on('state', (s) => {
      if (s === 'closed') { c.detach(); }
      onChange?.(c);
    });
    orbit()?.addEventListener('start', onStart);
    orbit()?.addEventListener('end', onEnd);
    link.setMode(c.mode);
    onChange?.(c);
  };

  /** keepLink: il pannello se ne va ma il cellulare resta collegato alla pagina. */
  c.detach = ({ keepLink = false } = {}) => {
    unOrient?.(); unState?.();
    unOrient = unState = null;
    orbit()?.removeEventListener('start', onStart);
    orbit()?.removeEventListener('end', onEnd);
    const l = c.link;
    c.link = null;
    haveZero = false;
    dragging = false;
    vel.fill(0);
    pointer.reset();
    if (l) {
      if (keepLink && l.detachPanel) l.detachPanel(); else l.close();
      onChange?.(c);
    }
  };

  c.setMode = (m) => {
    if (m !== 'model' && m !== 'view') return;
    c.mode = m;
    needZero = true;
    haveZero = false;
    c.link?.setMode(m);
    onChange?.(c);
  };

  c.zero = () => { needZero = true; haveZero = false; };

  c.actions = [{
    label: t('remote.dlg.reset_model'),
    onClick: () => {
      if (!origModel) return;
      state.modelsRoot.position.copy(origModel.pos);
      state.modelsRoot.quaternion.copy(origModel.quat);
      state.modelsRoot.updateMatrixWorld(true);
      needZero = true; haveZero = false;
      state.markDirty?.();
    },
  }];

  /** Dal ciclo di disegno: pad e rotazione mostrata verso l'obiettivo. true = ridisegnare. */
  c.frame = (dt) => {
    if (!c.link) return false;
    const moved = _padFrame(dt);
    const panned = pointer.frame(dt);
    return _gyroFrame(dt) || moved || panned;
  };

  function _gyroFrame(dt) {
    if (!haveZero || dragging || !lastA) return false;
    if (c.mode === 'view' && !orbitActive()) return false;
    const angle = wCur.angleTo(wTarget);
    if (angle < 1e-5) return false;
    const k = 1 - Math.exp(-Math.min(dt, 0.1) / TAU_S);
    wCur.slerp(wTarget, angle < 1e-3 ? 1 : k);
    _apply();
    return true;
  }

  c.dispose = () => { c.detach({ keepLink: true }); pointer.dispose(); };

  return c;
}
