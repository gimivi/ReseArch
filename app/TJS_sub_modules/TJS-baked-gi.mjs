// TJS_sub_modules/TJS-baked-gi.mjs
//
// Illuminazione "cotta" (baked) da una texture impacchettata sul secondo set di UV (uv1):
//   R = occlusione ambientale (AO) → aoMap standard di three.js
//   G = una prima luce cotta ("luce G") → G² sommata all'irradianza, × colore/intensità G
//   B = una seconda luce cotta ("luce B") → B² sommata all'irradianza, × colore/intensità B
// G e B sono salvati come RADICE QUADRATA della luce (codifica sqrt, 2026-12-06): a 8 bit
// lineari le zone in penombra avrebbero pochi livelli di grigio e bande visibili; lo shader
// rifà il quadrato. Chi prepara la mappa salva sqrt(luce × scala) e l'intensità del nodo
// compensa la scala. Il significato di G e B lo decide chi prepara la mappa: nelle stanze di
// HySpace G = torcia (la PointLight in 0, 2, 0), B = fasce luminose
// (_doc/Claude Desktop/HySpace_baked_GI_handoff.md, procedura di bake e valori del nodo).
// Rilievo (relief, 2026-12-06): la luce cotta non conosce la normal map; con relief > 0 la luce
// B è modulata dall'inclinazione della normale perturbata rispetto a quella geometrica, verso
// l'alto (k = clamp(1 + relief · dot(nGeo − n, su), 0, 2)): le micro-facce che guardano in basso
// ricevono più luce dalle fasce, che illuminano dal basso. 0 = nessun effetto.
// Colori e intensità sono uniform CONDIVISE fra tutti i materiali del gruppo: cambiarli
// (anche a ogni frame, es. un ciclo di colore) non ricompila gli shader.
//
// Materiali supportati: quelli con luci (Standard, Physical, Lambert, Phong, Toon: hanno
// RE_IndirectDiffuse e <lights_fragment_maps>). MeshBasicMaterial non ha luci → ignorato.
// Nota: la luce aggiunta passa poi per l'AO (canale R) e per il colore del materiale, come
// ogni luce indiretta di three.js.
//
// La mappa: se non se ne passa una, si usa l'aoMap già presente nel materiale (es. la
// "occlusion texture" del GLB esportato da Blender, già con channel = TEXCOORD e flipY
// corretti). Nata per HySpace (nodo HYS/Material/Baked GI), generica.
//
// Riflessi dell'environment (2026-12-06, CC-007): envSpecular moltiplica la sola parte speculare
// (radiance) dell'environment nei materiali del gruppo — material.envMapIntensity non serve: con
// scene.environment three lo ignora e usa scene.environmentIntensity. envBox = correzione di
// parallasse ("box projection"): la direzione riflessa si proietta sul parallelepipedo della stanza
// { min:[x,y,z], max:[x,y,z], center:[x,y,z] } in coordinate mondo (center = punto di ripresa della
// mappa), così i riflessi di pareti, porte e soffitto cadono al posto giusto; null = all'infinito.

import { THREE } from "./TJS-loaders.mjs";

export const TJS_BAKED_GI_DEFAULTS = {
  gColor: 0xffffff,
  gIntensity: 1.0,
  bColor: 0xffffff,
  bIntensity: 1.0,
  aoIntensity: 1.0,
  relief: 0,
  envDiffuse: 1,
  envSpecular: 1,
  envBox: null,
};

const CACHE_KEY = "tjs-baked-gi-v5";   // v2 = G e B al quadrato, v3 = rilievo su B, v4 = env diffuse, v5 = env specular + box

// getIBLRadiance di three con la proiezione sul box (uniform tjsGiBox*): sostituisce il chunk
// envmap_physical_pars_fragment. Se three cambiasse il testo, la proiezione non si applica (avviso).
const IBL_REFLECT_LINE = "reflectVec = transformDirectionByInverseViewMatrix( reflectVec, viewMatrix );";
function boxProjectedEnvChunk() {
  const src = THREE.ShaderChunk.envmap_physical_pars_fragment;
  if (!src.includes(IBL_REFLECT_LINE)) {
    console.warn("[TJS-baked-gi] envmap_physical_pars_fragment cambiato: correzione di parallasse non applicata");
    return src;
  }
  return src.replace(IBL_REFLECT_LINE, IBL_REFLECT_LINE + `
      if ( tjsGiBoxOn > 0.5 ) {
        vec3 tjsDir = reflectVec + vec3( 1e-6 );
        vec3 tjsRbMax = ( tjsGiBoxMax - vTjsWorldPos ) / tjsDir;
        vec3 tjsRbMin = ( tjsGiBoxMin - vTjsWorldPos ) / tjsDir;
        vec3 tjsRb = mix( tjsRbMin, tjsRbMax, step( vec3( 0.0 ), tjsDir ) );
        float tjsFa = min( min( tjsRb.x, tjsRb.y ), tjsRb.z );
        reflectVec = normalize( vTjsWorldPos + tjsDir * tjsFa - tjsGiBoxCenter );
      }`);
}

// Un materiale può appartenere a UN solo gruppo Baked GI: due iniezioni dello stesso
// codice dichiarerebbero due volte le stesse uniform e lo shader non compilerebbe.
const OWNER = new WeakMap();   // material → gruppo che lo ha modificato
const WARNED = new WeakSet();  // materiali già segnalati come contesi fra due gruppi

/** Gruppo Baked GI che ha già modificato il materiale (o null). */
export function TJS_bakedGIOwner(material) { return OWNER.get(material) ?? null; }

/**
 * @param {object} [values]  gColor, bColor (numero 0xRRGGBB, "#rrggbb", nome CSS, THREE.Color),
 *                           gIntensity, bIntensity, aoIntensity, relief, envDiffuse (0…1, quota della
 *                           luce diffusa dell'environment map: la luce cotta la contiene già),
 *                           envSpecular (moltiplicatore dei riflessi), envBox ({min,max,center} o null)
 * apply() ritorna false anche se il materiale è già di un altro gruppo (TJS_bakedGIOwner).
 * @returns {{ apply(material, packedMap?): boolean, set(values): void, remove(): void,
 *             readonly count: number, uniforms: object }}
 */
export function TJS_createBakedGI(values = {}) {
  const v = { ...TJS_BAKED_GI_DEFAULTS, ...values };
  const uniforms = {
    tjsGiGColor:     { value: new THREE.Color(v.gColor) },
    tjsGiGIntensity: { value: Number(v.gIntensity) },
    tjsGiBColor:     { value: new THREE.Color(v.bColor) },
    tjsGiBIntensity: { value: Number(v.bIntensity) },
    tjsGiRelief:     { value: Number(v.relief) || 0 },
    tjsGiEnvDiffuse: { value: Number.isFinite(Number(v.envDiffuse)) ? Number(v.envDiffuse) : 1 },
    tjsGiEnvSpecular:{ value: Number.isFinite(Number(v.envSpecular)) ? Number(v.envSpecular) : 1 },
    tjsGiBoxOn:      { value: 0 },
    tjsGiBoxMin:     { value: new THREE.Vector3(-5, 0, -5) },
    tjsGiBoxMax:     { value: new THREE.Vector3(5, 4, 5) },
    tjsGiBoxCenter:  { value: new THREE.Vector3(0, 1.6, 0) },
  };
  setBox(v.envBox);

  /** Box della correzione di parallasse: { min, max, center } (array di 3 numeri) o null. */
  function setBox(b) {
    const ok = (a) => Array.isArray(a) && a.length === 3 && a.every((x) => Number.isFinite(Number(x)));
    if (!b || !ok(b.min) || !ok(b.max)) { uniforms.tjsGiBoxOn.value = 0; return; }
    uniforms.tjsGiBoxMin.value.fromArray(b.min.map(Number));
    uniforms.tjsGiBoxMax.value.fromArray(b.max.map(Number));
    if (ok(b.center)) uniforms.tjsGiBoxCenter.value.fromArray(b.center.map(Number));
    else uniforms.tjsGiBoxCenter.value.addVectors(uniforms.tjsGiBoxMin.value, uniforms.tjsGiBoxMax.value).multiplyScalar(0.5);
    uniforms.tjsGiBoxOn.value = 1;
  }
  let aoIntensity = Number(v.aoIntensity);
  const patched = new Map();   // material → stato precedente (per remove)
  let self = null;             // l'oggetto restituito (proprietario in OWNER)

  function supportsLights(m) {
    return !!(m && (m.isMeshStandardMaterial || m.isMeshLambertMaterial || m.isMeshPhongMaterial || m.isMeshToonMaterial));
  }

  /** Applica al materiale; false se non ha una mappa o non ha luci. Idempotente. */
  function apply(material, packedMap = null) {
    if (!supportsLights(material) || patched.has(material)) return patched.has(material);
    if (OWNER.has(material)) {                       // già di un altro gruppo: avviso, una volta per materiale
      if (!WARNED.has(material)) {
        WARNED.add(material);
        console.warn(`[TJS] Baked GI: il materiale "${material.name}" è già di un altro nodo Baked GI (forse in un altro flow attivo): resta con i valori di quello. Restringi il campo "materials" di uno dei due.`);
      }
      return false;
    }
    const map = packedMap ?? material.aoMap;
    if (!map) return false;

    if (packedMap) {                     // mappa passata a parte: impostazioni del codice originale
      packedMap.flipY = false;
      packedMap.channel = 1;             // uv1
      packedMap.colorSpace = THREE.NoColorSpace;
      packedMap.needsUpdate = true;
    }

    const prev = {
      aoMap: material.aoMap,
      aoMapIntensity: material.aoMapIntensity,
      onBeforeCompile: material.onBeforeCompile,
      customProgramCacheKey: material.customProgramCacheKey,
    };
    patched.set(material, prev);
    OWNER.set(material, self);

    material.aoMap = map;
    material.aoMapIntensity = aoIntensity;

    material.onBeforeCompile = function (shader, renderer) {
      prev.onBeforeCompile?.call(this, shader, renderer);   // non cancella altre modifiche
      shader.uniforms.tjsGiMap = { value: map };
      Object.assign(shader.uniforms, uniforms);             // stesse istanze: aggiornamento al volo

      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <common>",
        `#include <common>
        uniform sampler2D tjsGiMap;
        uniform vec3 tjsGiGColor;
        uniform float tjsGiGIntensity;
        uniform vec3 tjsGiBColor;
        uniform float tjsGiBIntensity;
        uniform float tjsGiRelief;
        uniform float tjsGiEnvDiffuse;
        uniform float tjsGiEnvSpecular;
        uniform float tjsGiBoxOn;
        uniform vec3 tjsGiBoxMin;
        uniform vec3 tjsGiBoxMax;
        uniform vec3 tjsGiBoxCenter;
        varying vec3 vTjsWorldPos;`
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <envmap_physical_pars_fragment>", boxProjectedEnvChunk());
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>
        varying vec3 vTjsWorldPos;`)
        .replace("#include <worldpos_vertex>", `#include <worldpos_vertex>
        vTjsWorldPos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`);
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <lights_fragment_maps>",
        `#include <lights_fragment_maps>
        #if defined( RE_IndirectDiffuse ) && defined( USE_AOMAP )
          vec4 tjsGiTexel = texture2D( tjsGiMap, vAoMapUv );
          // rilievo: inclinazione della normale perturbata (normal map) verso il basso, in view space
          vec3 tjsGiUp = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
          float tjsGiKB = clamp( 1.0 + tjsGiRelief * dot( nonPerturbedNormal - normal, tjsGiUp ), 0.0, 2.0 );
          // G e B salvati come radice quadrata (precisione in penombra a 8 bit): qui il quadrato
          irradiance += tjsGiTexel.g * tjsGiTexel.g * tjsGiGColor * tjsGiGIntensity
                      + tjsGiKB * tjsGiTexel.b * tjsGiTexel.b * tjsGiBColor * tjsGiBIntensity;
          // environment map: la parte diffusa (iblIrradiance) è già nella luce cotta → quota
          // tjsGiEnvDiffuse (0 = niente); i riflessi (radiance, speculare) restano
          #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_CUBE_UV )
            iblIrradiance *= tjsGiEnvDiffuse;
          #endif
          // riflessi dell'environment: quota tjsGiEnvSpecular (scelta artistica, es. 2–4 sui pavimenti)
          #if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
            radiance *= tjsGiEnvSpecular;
          #endif
        #endif`
      );
    };
    const prevKey = prev.customProgramCacheKey;
    material.customProgramCacheKey = function () {
      return (prevKey ? prevKey.call(this) + "|" : "") + CACHE_KEY;
    };
    material.needsUpdate = true;
    return true;
  }

  /** Nuovi colori/intensità (solo i campi passati). */
  function set(nv = {}) {
    const num = (x) => x !== "" && x != null && Number.isFinite(Number(x));
    if (nv.gColor != null) uniforms.tjsGiGColor.value.set(nv.gColor);
    if (nv.bColor != null) uniforms.tjsGiBColor.value.set(nv.bColor);
    if (num(nv.gIntensity)) uniforms.tjsGiGIntensity.value = Number(nv.gIntensity);
    if (num(nv.bIntensity)) uniforms.tjsGiBIntensity.value = Number(nv.bIntensity);
    if (num(nv.relief)) uniforms.tjsGiRelief.value = Number(nv.relief);
    if (num(nv.envDiffuse)) uniforms.tjsGiEnvDiffuse.value = Number(nv.envDiffuse);
    if (num(nv.envSpecular)) uniforms.tjsGiEnvSpecular.value = Number(nv.envSpecular);
    if ("envBox" in nv) setBox(nv.envBox);
    if (num(nv.aoIntensity)) {
      aoIntensity = Number(nv.aoIntensity);
      for (const m of patched.keys()) m.aoMapIntensity = aoIntensity;
    }
  }

  /** Riporta tutti i materiali com'erano (ricompilati al prossimo disegno). */
  function remove() {
    for (const [m, prev] of patched) {
      m.aoMap = prev.aoMap;
      m.aoMapIntensity = prev.aoMapIntensity;
      m.onBeforeCompile = prev.onBeforeCompile;
      m.customProgramCacheKey = prev.customProgramCacheKey;
      m.needsUpdate = true;
      OWNER.delete(m);
    }
    patched.clear();
  }

  self = { apply, set, remove, uniforms, get count() { return patched.size; } };
  return self;
}
