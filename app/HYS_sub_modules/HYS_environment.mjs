// HYS_sub_modules/HYS_environment.mjs
//
// Environment map della stanza centrale (2026-12-06, richiesta CD-003 di Claude Desktop).
// Ogni tipologia di stanza può avere una mappa HDR equirettangolare cotta in Blender dal centro
// della stanza, indicata nel mod_spec del modello di stanza:
//   "hys": { "envMap": "Room_01_env.hdr", "envMapIntensity": 1,
//            "envMapBox": { "min": [-5,0,-5], "max": [5,4,5], "center": [0,1.6,0] } }
// envMap: percorso relativo al GLB (o assoluto). Convenzione three.js: centro dell'immagine = +X,
// alto = +Y. envMapBox (facoltativo) = correzione di parallasse dei riflessi nei materiali con la
// luce cotta (coordinate della stanza centrale, che sta sempre nell'origine): passato a onBox(box|null).
// Diventa scene.environment (PMREM) quando la stanza di quella tipologia è la centrale: illumina
// gli oggetti dinamici (plinto, esposti, tasti, porte con materiali Standard) con luce diffusa e
// riflessi coerenti con la luce cotta. Nei materiali con la luce cotta il nodo Baked GI toglie la
// parte diffusa e lascia i riflessi (proprietà "env diffuse", TJS-baked-gi.mjs).
// Una mappa per URL, preparata in anticipo quando il browser è libero (prepare) e tenuta per
// tutta la vita del pannello (le tipologie sono poche). Senza envMap: nessun environment.

import { THREE } from "../TJS_sub_modules/TJS-loaders.mjs";
import { HDRLoader } from "three/addons/loaders/HDRLoader.js";

export function HYS_createRoomEnvironment({ renderer, scene, onBox = null }) {
  const cache = new Map();   // url -> Promise<WebGLRenderTarget|null>
  let currentUrl = null;
  let intensity = 1;         // del modello
  let multiplier = 1;        // del nodo HYS/Settings/Render
  let disposed = false;

  function specOf(modelRow) {
    const h = modelRow?.mod_spec?.hys ?? {};
    const rel = String(h.envMap ?? "").trim();
    if (!rel) return null;
    const base = modelRow?.mod_abs_url || modelRow?.url || "";
    let url;
    try { url = new URL(rel, new URL(base, location.href)).href; } catch { return null; }
    const k = Number(h.envMapIntensity);
    return { url, intensity: Number.isFinite(k) && k >= 0 ? k : 1, box: h.envMapBox ?? null };
  }

  function load(url) {
    if (!cache.has(url)) {
      const p = new HDRLoader().loadAsync(url).then((hdr) => {
        if (disposed) { hdr.dispose(); return null; }
        hdr.mapping = THREE.EquirectangularReflectionMapping;
        const pmrem = new THREE.PMREMGenerator(renderer);
        const rt = pmrem.fromEquirectangular(hdr);
        pmrem.dispose();
        hdr.dispose();
        return rt;
      }).catch((e) => {
        console.warn(`[HYS] environment map non caricata (${url}):`, e?.message ?? e);
        return null;
      });
      cache.set(url, p);
    }
    return cache.get(url);
  }

  /** Prepara in anticipo la mappa della tipologia (quando il browser è libero). */
  function prepare(modelRow) {
    const s = specOf(modelRow);
    if (!s || cache.has(s.url)) return;
    const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 200));
    idle(() => { if (!disposed) load(s.url); }, { timeout: 4000 });
  }

  function applyIntensity() { scene.environmentIntensity = intensity * multiplier; }

  /** La stanza centrale è di questa tipologia: usa la sua mappa (o nessuna). */
  function apply(modelRow) {
    const s = specOf(modelRow);
    currentUrl = s?.url ?? null;
    onBox?.(s?.box ?? null);
    if (!s) { scene.environment = null; return; }
    intensity = s.intensity;
    load(s.url).then((rt) => {
      if (disposed || currentUrl !== s.url) return;
      scene.environment = rt?.texture ?? null;
      applyIntensity();
    });
  }

  /** Moltiplicatore dell'intensità (nodo HYS/Settings/Render). */
  function setMultiplier(k) {
    const n = Number(k);
    multiplier = Number.isFinite(n) && n >= 0 ? n : 1;
    applyIntensity();
  }

  function dispose() {
    disposed = true;
    scene.environment = null;
    for (const p of cache.values()) p.then((rt) => rt?.dispose());
    cache.clear();
  }

  return { apply, prepare, setMultiplier, dispose };
}
