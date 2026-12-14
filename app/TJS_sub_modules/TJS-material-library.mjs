// TJS_sub_modules/TJS-material-library.mjs
//
// Libreria di materiali condivisi (2026-12-07, richiesta CD-008 di Claude Desktop, resa generale per
// tutte le App che caricano glTF con TJS-loaders: TJS, HYS, PSG). Un file JSON con materiali PBR e le
// loro texture; i modelli lo dichiarano nel mod_spec e, dopo il caricamento del GLB, i materiali con lo
// stesso NOME di una voce della libreria vengono sostituiti da quella voce:
//
//   mod_spec: { "materialLibrary": "../HYS_materiali/HYS_materiali.json",   // relativo al GLB, o assoluto
//               "materialMap": { "Pedana": "Pedana_Microcemento" } }         // facoltativo: riassegnazioni
//
// Formato del JSON:
//   { "version": 1, "materials": { "<Nome>": {
//       "type": "standard" | "physical",              // predefinito standard; altri tipi: voce ignorata
//       "color": [r,g,b] (lineare 0…1) | "#rrggbb",
//       "map", "roughnessMap", "metalnessMap", "normalMap", "emissiveMap", "alphaMap", "bumpMap": percorsi
//                                                     // relativi al JSON (.jpg/.png/.webp, .ktx2 se c'è il KTX2Loader)
//       "roughness", "metalness", "normalScale", "bumpScale", "emissive": [r,g,b], "emissiveIntensity",
//       "envMapIntensity", "opacity", "transparent", "side": "front"|"back"|"double",
//       "tileMeters": 2 | "repeat": [x, y] | "offset": [x, y], "rotation": gradi } } }
//   Le altre chiavi (desc, note per il bake…) sono ignorate. Mappa colore e emissiva in sRGB, le altre
//   lineari; normal map in convenzione OpenGL. tileMeters = 1/repeat (UV in metri, come esporta CD).
//
// Del materiale originale resta ciò che appartiene al MODELLO: aoMap (es. la luce cotta su TEXCOORD_1,
// letta dal nodo Baked GI), lightMap, colori per vertice, nome. Le texture della libreria si creano una
// volta per pagina e sono condivise da tutti i modelli (un dispose le scarica dalla GPU, three le ricarica
// al primo uso). I cloni di un modello condividono i materiali sostituiti.

import * as THREE from "three";

const libraries = new Map();   // url → Promise<lib|null>
let ktx2 = null;               // KTX2Loader della pagina (TJS-loaders)
let maxAniso = 1;

/** Chiamato da TJS-loaders quando un renderer si registra. */
export function TJS_materialLibrarySetup({ ktx2Loader = null, renderer = null } = {}) {
  if (ktx2Loader) ktx2 = ktx2Loader;
  const a = renderer?.capabilities?.getMaxAnisotropy?.();
  if (a > maxAniso) maxAniso = a;
}

const MAP_KEYS = ["map", "roughnessMap", "metalnessMap", "normalMap", "emissiveMap", "alphaMap", "bumpMap"];
const SRGB_KEYS = new Set(["map", "emissiveMap"]);
const KEEP_KEYS = ["aoMap", "aoMapIntensity", "lightMap", "lightMapIntensity", "vertexColors"];

const norm = (s) => String(s ?? "").trim().replace(/\.\d{3}$/, "").toLowerCase();   // "Muro.001" = "muro"

function toColor(v) {
  if (Array.isArray(v) && v.length >= 3) return new THREE.Color(v[0], v[1], v[2]);   // lineare
  if (typeof v === "string" || typeof v === "number") { try { return new THREE.Color(v); } catch { /* */ } }
  return null;
}

function loadLibrary(url) {
  if (!libraries.has(url)) {
    const p = fetch(url, { cache: "no-cache" })
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((json) => buildLibrary(json, url))
      .catch((e) => { console.warn(`[TJS] libreria materiali non caricata (${url}):`, e?.message ?? e); return null; });
    libraries.set(url, p);
  }
  return libraries.get(url);
}

async function buildLibrary(json, url) {
  const textures = new Map();   // "url|rx|ry|ox|oy|rot|srgb" → Promise<Texture|null>
  const texLoader = new THREE.TextureLoader();

  function texture(rel, key, entry) {
    const abs = new URL(rel, url).href;
    const rep = Array.isArray(entry.repeat) ? entry.repeat
      : Number(entry.tileMeters) > 0 ? [1 / Number(entry.tileMeters), 1 / Number(entry.tileMeters)] : [1, 1];
    const off = Array.isArray(entry.offset) ? entry.offset : [0, 0];
    const rot = Number(entry.rotation) || 0;
    const srgb = SRGB_KEYS.has(key);
    const id = [abs, rep[0], rep[1], off[0], off[1], rot, srgb].join("|");
    if (!textures.has(id)) {
      const isKtx2 = /\.ktx2(\?|#|$)/i.test(abs);
      const loader = isKtx2 ? ktx2 : texLoader;
      const p = !loader
        ? Promise.resolve(null).then(() => { console.warn(`[TJS] libreria materiali: ${rel} è KTX2 ma il KTX2Loader non è pronto`); return null; })
        : loader.loadAsync(abs).then((t) => {
            t.wrapS = t.wrapT = THREE.RepeatWrapping;
            t.repeat.set(Number(rep[0]) || 1, Number(rep[1]) || 1);
            t.offset.set(Number(off[0]) || 0, Number(off[1]) || 0);
            t.rotation = rot * Math.PI / 180;
            t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
            t.anisotropy = maxAniso;
            if (!isKtx2) t.flipY = false;   // convenzione glTF, come le texture dentro i GLB
            t.name = rel;
            return t;
          }).catch((e) => { console.warn(`[TJS] libreria materiali: texture ${rel} non caricata:`, e?.message ?? e); return null; });
      textures.set(id, p);
    }
    return textures.get(id);
  }

  const materials = new Map();   // nome normalizzato → materiale base
  const list = json?.materials && typeof json.materials === "object" ? json.materials : {};
  await Promise.all(Object.entries(list).map(async ([name, e]) => {
    if (!e || typeof e !== "object") return;
    const type = String(e.type ?? "standard").toLowerCase();
    if (type !== "standard" && type !== "physical") return;   // es. "basic" degli aloni: li gestisce l'App
    const m = type === "physical" ? new THREE.MeshPhysicalMaterial() : new THREE.MeshStandardMaterial();
    m.name = name;
    const c = toColor(e.color); if (c) m.color.copy(c);
    const em = toColor(e.emissive); if (em) m.emissive.copy(em);
    for (const k of ["roughness", "metalness", "emissiveIntensity", "envMapIntensity", "opacity", "bumpScale"]) {
      if (Number.isFinite(Number(e[k])) && e[k] !== null && e[k] !== "") m[k] = Number(e[k]);
    }
    if (Number.isFinite(Number(e.normalScale))) m.normalScale.set(Number(e.normalScale), Number(e.normalScale));
    if (e.transparent === true) m.transparent = true;
    if (e.side) m.side = { front: THREE.FrontSide, back: THREE.BackSide, double: THREE.DoubleSide }[String(e.side).toLowerCase()] ?? THREE.FrontSide;
    const maps = await Promise.all(MAP_KEYS.map((k) => (typeof e[k] === "string" && e[k].trim()) ? texture(e[k].trim(), k, e) : null));
    MAP_KEYS.forEach((k, i) => { if (maps[i]) m[k] = maps[i]; });
    m.userData.tjsLibrary = url;
    materials.set(norm(name), m);
  }));
  console.info(`[TJS] libreria materiali ${url}: ${materials.size} materiali, ${textures.size} texture`);
  return { url, materials };
}

/**
 * Sostituisce i materiali di `root` con quelli della libreria dichiarata nel mod_spec del modello.
 * @returns {Promise<number>} materiali sostituiti
 */
export async function TJS_applyMaterialLibrary(root, modelRow, modelUrl) {
  const spec = modelRow?.mod_spec;
  const rel = String(spec?.materialLibrary ?? "").trim();
  if (!root || !rel) return 0;
  let url;
  try { url = new URL(rel, new URL(modelUrl || modelRow?.mod_abs_url || modelRow?.url || "", location.href)).href; }
  catch { return 0; }
  const lib = await loadLibrary(url);
  if (!lib) return 0;

  const remap = new Map();
  if (spec.materialMap && typeof spec.materialMap === "object") {
    for (const [from, to] of Object.entries(spec.materialMap)) remap.set(norm(from), norm(to));
  }
  const swaps = new Map();   // materiale originale → nuovo (i cloni del modello condividono gli originali)
  const missing = new Set();

  function swap(old) {
    if (!old) return old;
    if (swaps.has(old)) return swaps.get(old);
    const n = norm(old.name);
    const key = remap.get(n) ?? n;
    const base = lib.materials.get(key);
    if (!base) { if (remap.has(n)) missing.add(key); swaps.set(old, old); return old; }
    const m = base.clone();   // condivide le texture della libreria
    m.name = old.name;
    for (const k of KEEP_KEYS) if (old[k] !== undefined && old[k] !== null) m[k] = old[k];
    m.userData = { ...old.userData, tjsLibrary: lib.url, tjsLibraryEntry: base.name };
    swaps.set(old, m);
    old.dispose();             // le sue texture di materiale (eventuali) restano a chi le usa ancora
    return m;
  }

  root.traverse((o) => {
    if (!o.isMesh || !o.material) return;
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
  });
  if (missing.size) console.warn(`[TJS] materialMap: voci assenti nella libreria ${url}:`, [...missing]);
  let count = 0;
  for (const [a, b] of swaps) if (a !== b) count++;
  return count;
}
