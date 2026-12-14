// HYS_sub_modules/HYS_voice.mjs
//
// Voce sintetizzata di HySpace (2026-12-07, richiesta dell'utente): legge la didascalia
// dell'immagine che l'osservatore guarda da vicino e, entrando in una stanza, titolo e autore
// dell'esercitazione. Sintesi vocale del browser (Web Speech API, anche nei visori): nessun
// servizio esterno. Configurata dal nodo HYS/Settings/Voice; senza il nodo resta muta.
// Si accende e spegne dal menu come la musica (setEnabled).
//
// Testo dell'immagine: le immagini dei pannelli portano userData.hysImageUrl (HYS_panel.mjs); si
// leggono titolo e corpo del paragrafo con quella immagine (per URL, non per posizione), senza HTML.
// Sguardo (rivisto 2026-12-07): raggio dal centro della vista (in VR = la testa) sulle immagini
// della stanza centrale, a qualsiasi distanza. Se lo sguardo resta sulla stessa immagine e
// l'osservatore resta fermo (posizione e direzione) per `dwell` secondi, legge il TITOLO del
// paragrafo; se in quel momento è anche entro `distance` dal centro dell'immagine, dopo il titolo
// legge il CORPO. Avvicinandosi a un'immagine di cui ha letto solo il titolo, legge poi il corpo.
// I testi lunghi sono divisi in frasi (Chrome interrompe gli enunciati lunghi dopo ~15 s).

import * as THREE from "three";

export const HYS_VOICE_DEFAULTS = {
  captions: true,       // legge le didascalie guardate
  roomTitle: true,      // legge titolo e autore entrando in una stanza
  distance: 1.5,        // m dal centro dell'immagine entro cui, dopo il titolo, si legge il corpo
  dwell: 1,             // s di sguardo e osservatore fermi prima di leggere
  rate: 1,              // velocità della voce (0.5…2)
  voice: "",            // nome (o parte del nome) della voce; vuoto = prima voce italiana
  lang: "it-IT",
  musicDuck: 0.3,       // volume della musica mentre la voce parla (0…1 del volume impostato)
};

const CHECK_MS = 200;
const STILL_MOVE = 0.15;                      // m: oltre, l'osservatore non è fermo
const STILL_TURN = Math.cos(6 * Math.PI / 180); // gradi: oltre, lo sguardo non è fermo

// Testo in pezzi da ~220 caratteri, tagliati a fine frase (poi a virgola, poi a spazio)
function chunks(text, max = 220) {
  const out = [];
  let rest = text;
  while (rest.length > max) {
    const slice = rest.slice(0, max);
    let cut = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("! "), slice.lastIndexOf("? "), slice.lastIndexOf("; "));
    if (cut < max * 0.4) cut = slice.lastIndexOf(", ");
    if (cut < max * 0.4) cut = slice.lastIndexOf(" ");
    if (cut <= 0) cut = max - 1;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// HTML → testo semplice da leggere: tag tolti (a capo e paragrafi diventano pause), entità
// decodificate (&egrave; → è, &nbsp; → spazio), script/stili scartati. DOMParser non esegue nulla.
function plainText(html) {
  const src = String(html ?? "");
  if (!src.trim()) return "";
  const withBreaks = src.replace(/<\s*(br|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/gi, "$&\n");
  const doc = new DOMParser().parseFromString(withBreaks, "text/html");
  doc.querySelectorAll("script, style, noscript").forEach((n) => n.remove());
  return (doc.body?.textContent ?? "")
    .split(/\n+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean)
    .map((l) => /[.!?:;…]$/.test(l) ? l : l + ".").join(" ");
}

export function HYS_createVoice({ getCamera, getPictures, getCaption, audio = null }) {
  const synth = window.speechSynthesis ?? null;
  let cfg = null;              // null = nessun nodo: muta
  let enabled = true;          // interruttore del menu
  let timer = null;
  let gazeTarget = null, gazeSince = 0;
  const gazePos = new THREE.Vector3(), gazeDir = new THREE.Vector3(), d = new THREE.Vector3();
  let last = null, lastLevel = 0;   // ultima immagine letta: 1 = solo titolo, 2 = titolo e corpo
  let speaking = 0;            // enunciati in corso
  let gen = 0;                 // lettura corrente: gli eventi delle letture interrotte si ignorano
  const ray = new THREE.Raycaster();
  const v = new THREE.Vector3(), c = new THREE.Vector3();
  const CENTER = new THREE.Vector2(0, 0);

  function pickVoice() {
    const all = synth?.getVoices?.() ?? [];
    const want = String(cfg?.voice ?? "").trim().toLowerCase();
    if (want) { const m = all.find((x) => x.name.toLowerCase().includes(want)); if (m) return m; }
    const lang = String(cfg?.lang || "it-IT").toLowerCase();
    return all.find((x) => x.lang?.toLowerCase() === lang)
        ?? all.find((x) => x.lang?.toLowerCase().startsWith(lang.slice(0, 2))) ?? null;
  }

  function stop() {
    if (!synth) return;
    gen++;
    synth.cancel();
    speaking = 0;
    audio?.duck?.(1);
  }

  /** Legge uno o più testi in sequenza (HTML ripulito), interrompendo la lettura in corso. */
  function say(...texts) {
    const parts = texts.map(plainText).filter(Boolean).flatMap((t) => chunks(t));
    if (!synth || !parts.length || !cfg || !enabled) return;
    stop();                    // un testo nuovo interrompe il precedente
    const voice = pickVoice();
    const rate = Math.min(2, Math.max(0.5, Number(cfg.rate) || 1));
    audio?.duck?.(Math.min(1, Math.max(0, Number(cfg.musicDuck ?? 0.3))));
    // Chrome: speak subito dopo cancel a volte viene scartato → piccolo ritardo
    const my = gen;
    setTimeout(() => {
      if (my !== gen) return;
      for (const s of parts) {
        const u = new SpeechSynthesisUtterance(s);
        u.lang = cfg?.lang || "it-IT";
        if (voice) u.voice = voice;
        u.rate = rate;
        const end = () => { if (my !== gen) return; speaking = Math.max(0, speaking - 1); if (!speaking) audio?.duck?.(1); };
        u.onend = end; u.onerror = end;
        speaking++;
        synth.speak(u);
      }
    }, 60);
  }

  function check() {
    if (!cfg?.captions || !enabled) return;
    const cam = getCamera?.();
    const pics = getPictures?.() ?? [];
    if (!cam || !pics.length) { gazeTarget = null; return; }
    cam.getWorldPosition(v);
    cam.getWorldDirection(d);
    ray.setFromCamera(CENTER, cam);
    ray.far = 50;
    const hit = ray.intersectObjects(pics, false)[0]?.object ?? null;
    const now = performance.now();
    // sguardo su un'altra immagine, o osservatore che si muove/gira: si ricomincia a contare
    const moved = v.distanceTo(gazePos) > STILL_MOVE || d.dot(gazeDir) < STILL_TURN;
    if (hit !== gazeTarget || moved) {
      gazeTarget = hit; gazeSince = now; gazePos.copy(v); gazeDir.copy(d);
      return;
    }
    if (!hit || now - gazeSince < (Number(cfg.dwell) || 0) * 1000) return;
    const near = hit.getWorldPosition(c).distanceTo(v) <= (Number(cfg.distance) || 1.5);
    const level = near ? 2 : 1;
    if (hit === last && lastLevel >= level) return;      // già letto (così o di più)
    const txt = getCaption?.(hit.userData.hysImageUrl) ?? {};
    const onlyBody = hit === last && lastLevel === 1;     // titolo già letto: ora il corpo
    last = hit; lastLevel = level;
    if (onlyBody) say(txt.body);
    else if (near) say(txt.title, txt.body);
    else say(txt.title);
  }

  function start() { if (!timer) timer = setInterval(check, CHECK_MS); }
  function halt() { clearInterval(timer); timer = null; gazeTarget = null; }

  /** Configurazione del nodo (null = muta). */
  function configure(opts) {
    if (!opts) { cfg = null; stop(); halt(); last = null; return; }
    cfg = { ...HYS_VOICE_DEFAULTS, ...opts };
    synth?.getVoices?.();      // alcuni browser caricano le voci al primo accesso
    if (enabled) start();
  }

  /** Ingresso in una stanza. */
  function roomEnter(title, author) {
    last = null; gazeTarget = null;
    stop();
    if (!cfg?.roomTitle || !enabled) return;
    const t = String(title ?? "").trim(), a = String(author ?? "").trim();
    if (!t && !a) return;
    setTimeout(() => say(a ? `${t}, di ${a}.` : t), 600);
  }

  /** Interruttore del menu. */
  function setEnabled(on) {
    enabled = !!on;
    if (!enabled) { stop(); halt(); }
    else if (cfg) start();
  }

  function dispose() { configure(null); }

  return {
    configure, roomEnter, setEnabled, stop, dispose, say,
    get configured() { return !!cfg; },
    get on() { return enabled; },
    get supported() { return !!synth; },
  };
}
