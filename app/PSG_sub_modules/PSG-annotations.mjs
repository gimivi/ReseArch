// PSG_sub_modules/PSG-annotations.mjs — annotazioni sui panorami PSG (2026-12-08)
//
// Dati: W3C Web Annotation (come Annotorious/IIIF) in mod_spec.psg.annotations, coordinate in pixel
// dell'immagine intera (indipendenti da yaw/pitch e dal livello di tasselli):
//   punto       FragmentSelector "xywh=pixel:x,y,0,0"
//   rettangolo  FragmentSelector "xywh=pixel:x,y,w,h"
//   poligono    SvgSelector "<svg><polygon points='x,y x,y …'/></svg>"
//   linea       SvgSelector "<svg><polyline points='…'/></svg>"
//   corpo: TextualBody describing (testo), tagging (tag), SpecificResource linking ("obj:<id>")
//   estensione non standard "psg": { layer, shape, style }
//     shape: "segment" | "arrow" | "freehand" (forme che il W3C salva come polyline)
//     style: { stroke, strokeWidth, strokeOpacity, dash, fill, fillOpacity, size } (stile della forma);
//     vale prima lo stile dell'annotazione, poi quello del Layer (psg.layerStyles), poi il predefinito.
// Disegno: plugin Markers di PSV (polygonPixels/polylinePixels, html con textureX/Y).
// Strumenti: clic/tocco; rettangolo 2 clic; poligono/linea clic successivi, doppio clic o Invio chiude,
// Esc annulla.

import { t, te } from "../shared/i18n.mjs";
import { el, iconBtn, setWindowVisible } from "../OLY_sub_modules/OLY-tools.mjs";

// Strumenti: geom = geometria W3C (point, rect, polygon, line); need = vertici minimi; auto = chiude da sé
export const ANNO_SHAPES = {
  point:    { icon: "bi-geo-alt",       label: "app.psg.anno.shape.point",    geom: "point",   need: 1, auto: 1 },
  segment:  { icon: "bi-slash-lg",      label: "app.psg.anno.shape.segment",  geom: "line",    need: 2, auto: 2 },
  arrow:    { icon: "bi-arrow-up-right", label: "app.psg.anno.shape.arrow",   geom: "line",    need: 2, auto: 2 },
  line:     { icon: "bi-bezier2",       label: "app.psg.anno.shape.line",     geom: "line",    need: 2 },
  freehand: { icon: "bi-pencil",        label: "app.psg.anno.shape.freehand", geom: "line",    need: 2 },
  rect:     { icon: "bi-bounding-box",  label: "app.psg.anno.shape.rect",     geom: "rect",    need: 2, auto: 2 },
  polygon:  { icon: "bi-pentagon",      label: "app.psg.anno.shape.polygon",  geom: "polygon", need: 3 },
  media:    { icon: "bi-image",         label: "app.psg.anno.shape.media",    geom: "polygon", need: 4, auto: 4 },
};

export const DEF_STYLE = { stroke: "#facc15", strokeWidth: 2, strokeOpacity: 1, dash: "solid", fill: "#facc15", fillOpacity: 0.2, pattern: "none", size: 30, hoverScale: false };
export const PATTERNS = ["none", "hatch45", "hatch135", "cross", "dots"];
const SVG_NS = "http://www.w3.org/2000/svg";
export const DASHES = { solid: null, dashed: "10 6", dotted: "2 5", dashdot: "10 5 2 5" };
const PFX = "psgan_";

const pinSvg = (c) => `<svg viewBox="0 0 24 32" width="22" height="30" aria-hidden="true">
  <path d="M12 1C6 1 2 5.5 2 11c0 7.5 10 20 10 20s10-12.5 10-20C22 5.5 18 1 12 1z" fill="${c}" stroke="#000" stroke-width="1.2"/>
  <circle cx="12" cy="11" r="3.5" fill="#000"/></svg>`;

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
const r1 = (v) => Math.round(v * 10) / 10;
/** Nome di classe CSS da un livello o tag: minuscole, lettere/cifre/trattini ("Degrado 2" → "degrado-2"). */
const slug = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x";

// ── Geometria ⇄ selettore W3C ──────────────────────────────────────────────

function toSelector(kind, pts) {
  if (kind === "point") {
    const [x, y] = pts[0];
    return { type: "FragmentSelector", conformsTo: "http://www.w3.org/TR/media-frags/", value: `xywh=pixel:${r1(x)},${r1(y)},0,0` };
  }
  if (kind === "rect") {
    const x = Math.min(pts[0][0], pts[1][0]), y = Math.min(pts[0][1], pts[1][1]);
    const w = Math.abs(pts[1][0] - pts[0][0]), h = Math.abs(pts[1][1] - pts[0][1]);
    return { type: "FragmentSelector", conformsTo: "http://www.w3.org/TR/media-frags/", value: `xywh=pixel:${r1(x)},${r1(y)},${r1(w)},${r1(h)}` };
  }
  const tag = kind === "polygon" ? "polygon" : "polyline";
  return { type: "SvgSelector", value: `<svg><${tag} points="${pts.map(([x, y]) => `${r1(x)},${r1(y)}`).join(" ")}"/></svg>` };
}

/** { kind, pts:[[x,y]…] } dal selettore (null se non riconosciuto). */
export function geomOf(a) {
  const sel = a?.target?.selector;
  if (!sel) return null;
  if (sel.type === "FragmentSelector") {
    const m = /xywh=(?:pixel:)?([\d.\-]+),([\d.\-]+),([\d.\-]+),([\d.\-]+)/.exec(sel.value || "");
    if (!m) return null;
    const [x, y, w, h] = m.slice(1).map(Number);
    return (w === 0 && h === 0) ? { kind: "point", pts: [[x, y]] } : { kind: "rect", pts: [[x, y], [x + w, y + h]] };
  }
  if (sel.type === "SvgSelector") {
    const m = /<(polygon|polyline)[^>]*points=["']([^"']+)["']/i.exec(sel.value || "");
    if (!m) return null;
    const pts = m[2].trim().split(/\s+/).map((p) => p.split(",").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
    return pts.length >= 2 ? { kind: m[1].toLowerCase() === "polygon" ? "polygon" : "line", pts } : null;
  }
  return null;
}

/** Lati densificati: i lati lunghi seguono le righe/colonne dell'immagine anche sulla sfera. */
function densify(pts, closed, step = 256) {
  const out = [];
  const n = pts.length;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % n];
    const k = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
    for (let j = 0; j < k; j++) out.push([x0 + (x1 - x0) * j / k, y0 + (y1 - y0) * j / k]);
  }
  if (!closed) out.push(pts[n - 1]);
  return out;
}

/**
 * Cucitura a 0°/360° (2026-12-08): rende continue le x dei vertici (salti > W/2 → ±W), così i lati
 * attraversano il bordo dell'immagine per la via breve. PSV riporta poi gli angoli in 0–360°.
 */
function unwrap(pts, W) {
  if (!W || pts.length < 2) return pts;
  const out = [[pts[0][0], pts[0][1]]];
  for (let i = 1; i < pts.length; i++) {
    let x = pts[i][0];
    const prev = out[i - 1][0];
    while (x - prev > W / 2) x -= W;
    while (prev - x > W / 2) x += W;
    out.push([x, pts[i][1]]);
  }
  return out;
}
const wrapX = (x, W) => (W ? ((x % W) + W) % W : x);

function rectPts(p) {
  const [[x0, y0], [x1, y1]] = p;
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

const bodyOf = (a, purpose) => (Array.isArray(a.body) ? a.body : a.body ? [a.body] : []).filter((b) => b.purpose === purpose);
export const annoText = (a) => bodyOf(a, "describing")[0]?.value ?? "";
const annoTags = (a) => bodyOf(a, "tagging").map((b) => b.value).filter(Boolean);
const annoLink = (a) => String(bodyOf(a, "linking")[0]?.source ?? "").replace(/^obj:/, "");
const annoLayer = (a) => a.psg?.layer || "";
const annoShape = (a) => (ANNO_SHAPES[a.psg?.shape] ? a.psg.shape : geomOf(a)?.kind);

/** Douglas-Peucker: semplifica il tratto a mano libera (tol in pixel dell'immagine). */
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop();
    const [ax, ay] = pts[i0], [bx, by] = pts[i1];
    const L = Math.hypot(bx - ax, by - ay) || 1;
    let dmax = 0, imax = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = Math.abs((bx - ax) * (ay - pts[i][1]) - (ax - pts[i][0]) * (by - ay)) / L;
      if (d > dmax) { dmax = d; imax = i; }
    }
    if (dmax > tol && imax > 0) { keep[imax] = 1; stack.push([i0, imax], [imax, i1]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Punta della freccia (triangolo in pixel dell'immagine) alla fine della linea. */
function arrowHead(pts, width) {
  const n = pts.length;
  const [x1, y1] = pts[n - 1], [x0, y0] = pts[n - 2];
  const L = Math.hypot(x1 - x0, y1 - y0) || 1;
  const len = Math.min(L * 0.45, Math.max(12, width * 6));
  const ux = (x1 - x0) / L, uy = (y1 - y0) / L;
  const bx = x1 - ux * len, by = y1 - uy * len, w = len * 0.45;
  return [[x1, y1], [bx - uy * w, by + ux * w], [bx + uy * w, by - ux * w]];
}

function setBody(a, { text, tags, link }) {
  const body = [];
  if (text) body.push({ type: "TextualBody", value: text, format: "text/plain", purpose: "describing" });
  for (const tg of tags || []) body.push({ type: "TextualBody", value: tg, purpose: "tagging" });
  if (link) body.push({ type: "SpecificResource", source: `obj:${link}`, purpose: "linking" });
  a.body = body;
}

// ── Gestore per pannello ────────────────────────────────────────────────────

/**
 * @param st   stato PSG del pannello (viewer, markers, win, cmdUI, models…)
 * @param api  { savePsg(st, patch, okMsg), actionsBar(st, dirty, onSave), sourceUrl, creator }
 */
export function createAnnotations(st, api) {
  const A = {
    list: [],
    dirty: false,
    selected: null,
    hidden: new Set(),       // livelli spenti
    filter: "",
    draw: null,              // { kind, pts:[] } durante il disegno
  };

  function nextId() {
    const n = A.list.reduce((m, a) => Math.max(m, Number(String(a.id).replace(/\D/g, "")) || 0), 0) + 1;
    return `a${n}`;
  }

  /** Annotazioni del panorama e visibilità salvata (Layer spenti, tutte nascoste). */
  function load(arr, { hiddenLayers = [], allHidden = false } = {}) {
    A.list = (Array.isArray(arr) ? arr : []).filter((a) => a && a.id && geomOf(a)).map((a) => JSON.parse(JSON.stringify(a)));
    A.selected = null;
    A.hidden = new Set((Array.isArray(hiddenLayers) ? hiddenLayers : []).map(String));
    A.allHidden = !!allHidden;
  }
  const isHidden = (a) => A.allHidden || A.hidden.has(annoLayer(a));

  // ── Disegno sul panorama ──
  /** Stile effettivo: annotazione > Layer > predefinito. */
  function styleOf(a) {
    return { ...DEF_STYLE, ...((api.layerStyles || {})[annoLayer(a)] || {}), ...(a.psg?.style || {}) };
  }

  /** Motivo di riempimento (tratteggio, incrocio, puntinato) nell'SVG del plugin Markers; restituisce l'id. */
  function patternId(type, color) {
    const svg = st.markers?.svgContainer;
    if (!svg || !PATTERNS.includes(type) || type === "none") return null;
    const id = `psgpat-${type}-${String(color).replace(/[^0-9a-z]/gi, "")}`;
    if (svg.querySelector(`#${id}`)) return id;
    let defs = svg.querySelector("defs");
    if (!defs) { defs = document.createElementNS(SVG_NS, "defs"); svg.prepend(defs); }
    const pat = document.createElementNS(SVG_NS, "pattern");
    Object.entries({ id, width: 10, height: 10, patternUnits: "userSpaceOnUse" }).forEach(([k, v]) => pat.setAttribute(k, v));
    const line = (d) => { const e = document.createElementNS(SVG_NS, "path"); e.setAttribute("d", d); e.setAttribute("stroke", color); e.setAttribute("stroke-width", "1.5"); pat.appendChild(e); };
    if (type === "hatch45" || type === "cross") line("M-1,1 l2,-2 M0,10 l10,-10 M9,11 l2,-2");
    if (type === "hatch135" || type === "cross") line("M-1,9 l2,2 M0,0 l10,10 M9,-1 l2,2");
    if (type === "dots") { const c = document.createElementNS(SVG_NS, "circle"); c.setAttribute("cx", 5); c.setAttribute("cy", 5); c.setAttribute("r", 1.6); c.setAttribute("fill", color); pat.appendChild(c); }
    defs.appendChild(pat);
    return id;
  }

  function svgStyleOf(sty, kind, sel) {
    const o = { stroke: sty.stroke, strokeWidth: `${Number(sty.strokeWidth) + (sel ? 2 : 0)}px`, strokeOpacity: String(sty.strokeOpacity),
      strokeLinecap: "round", strokeLinejoin: "round", cursor: "pointer",
      fill: kind === "line" ? "none" : sty.fill, fillOpacity: String(sty.fillOpacity) };
    if (DASHES[sty.dash]) o.strokeDasharray = DASHES[sty.dash];
    const pid = kind !== "line" ? patternId(sty.pattern, sty.fill) : null;
    if (pid) o.fill = `url(#${pid})`;
    return o;
  }

  // ── Media: immagine o video proiettati nel panorama sui 4 angoli, oppure video web (2026-12-08) ──
  // psg.media = { type: "image"|"video"|"web", src, chromaKey: { enabled, color, similarity, smoothness },
  //               loop, muted, width, height }
  // Angoli: i 4 vertici del poligono, in senso orario dall'alto a sinistra (come imageLayer/videoLayer).

  function mediaMarkers(a, g, base) {
    const md = a.psg?.media || {};
    const src = api.mediaUrl?.(md.src, md.type);
    const pts = unwrap(g.pts, api.imageWidth).slice(0, 4);
    const corners = pts.map(([x, y]) => api.toSph?.(x, y)).filter(Boolean);
    if (!src || corners.length !== 4) {
      // senza sorgente: solo il contorno tratteggiato, da completare nella scheda
      return [{ ...base, polygonPixels: densify(pts, true),
        svgStyle: { stroke: "#ffffff", strokeWidth: "2px", strokeDasharray: "6 4", fill: "rgba(255,255,255,.08)", cursor: "pointer" } }];
    }
    if (md.type === "web") {
      const cx = pts.reduce((s0, p) => s0 + p[0], 0) / 4, cy = pts.reduce((s0, p) => s0 + p[1], 0) / 4;
      const w = Math.max(160, Number(md.width) || 480), h = Math.max(90, Number(md.height) || 270);
      const f = document.createElement("iframe");
      Object.assign(f, { src, width: w, height: h, title: annoText(a) || a.id, referrerPolicy: "strict-origin-when-cross-origin" });
      f.setAttribute("allow", "autoplay; fullscreen; picture-in-picture; encrypted-media");
      f.setAttribute("allowfullscreen", "");
      f.style.border = "0";
      return [{ ...base, element: f, position: { textureX: cx, textureY: cy }, size: { width: w, height: h }, anchor: "center center" }];
    }
    if (md.type === "video") {
      const ck = md.chromaKey?.enabled ? { enabled: true, color: md.chromaKey.color || "#00ff00",
        similarity: Number(md.chromaKey.similarity ?? 0.2), smoothness: Number(md.chromaKey.smoothness ?? 0.2) } : undefined;
      return [{ ...base, videoLayer: src, position: corners, autoplay: true, ...(ck ? { chromaKey: ck } : {}) }];
    }
    return [{ ...base, imageLayer: src, position: corners }];
  }

  // ── Riquadro (tooltip) dell'annotazione (2026-12-08, passo 5) ──
  // psg.tip = { kind: "text"|"html"|"card"|"gallery", html, title, image, images: [..], position, trigger }
  //   text: il testo dell'annotazione (predefinito); html: HTML ripulito; card: titolo + immagine + testo;
  //   gallery: miniature (file della cartella del modello). position: "top center", "bottom left"…;
  //   trigger: "hover" (predefinito) o "click". Classi: .psg-anno-tip, .psg-tip-card, .psg-tip-gallery.
  const TIP_POSITIONS = ["top center", "top left", "top right", "center left", "center right", "bottom center", "bottom left", "bottom right"];

  function tipConfig(a) {
    const tp = a.psg?.tip || {};
    const text = annoText(a);
    const img = (src) => { const u = api.mediaUrl?.(src, "image"); return u ? `<img src="${esc(u)}" alt="" loading="lazy">` : ""; };
    let content;
    if (tp.kind === "html" && tp.html) content = api.cleanHtml ? api.cleanHtml(tp.html) : esc(tp.html);
    else if (tp.kind === "card") {
      content = `<div class="psg-tip-card">${tp.title ? `<strong>${esc(tp.title)}</strong>` : ""}${tp.image ? img(tp.image) : ""}`
        + `${text ? `<p>${esc(text).replace(/\n/g, "<br>")}</p>` : ""}</div>`;
    } else if (tp.kind === "gallery") {
      const list = (Array.isArray(tp.images) ? tp.images : []).map(img).filter(Boolean).join("");
      content = `<div class="psg-tip-gallery">${list}${text ? `<p>${esc(text)}</p>` : ""}</div>`;
    } else content = esc(text.slice(0, 300) || a.id).replace(/\n/g, "<br>");
    return { content, trigger: tp.trigger === "click" ? "click" : "hover", className: "psg-anno-tip",
      ...(TIP_POSITIONS.includes(tp.position) ? { position: tp.position } : {}) };
  }

  function markerConfigs(a) {
    const g = geomOf(a);
    const sty = styleOf(a);
    const shape = annoShape(a);
    const tip = tipConfig(a);
    // classi per il CSS del modello (mod_spec.css): forma, livello, tag, selezione
    const className = ["psg-anno", `psg-anno-${shape}`, annoLayer(a) && `psg-layer-${slug(annoLayer(a))}`,
      ...annoTags(a).map((x) => `psg-tag-${slug(x)}`), a.id === A.selected && "psg-anno-selected"].filter(Boolean).join(" ");
    const sel = a.id === A.selected;
    if (shape === "media") return mediaMarkers(a, g, { id: PFX + a.id, className, tooltip: tip });
    const style = svgStyleOf(sty, g.kind, sel);
    if (g.kind === "point") {
      const h = Math.max(12, Number(sty.size) || 30);
      return [{ id: PFX + a.id, className, position: { textureX: g.pts[0][0], textureY: g.pts[0][1] }, html: pinSvg(sty.fill),
        size: { width: Math.round(h * 0.73), height: h }, anchor: "bottom center", tooltip: tip,
        ...(sty.hoverScale ? { hoverScale: true } : {}) }];
    }
    const W = api.imageWidth;
    if (g.kind === "line") {
      const pts = unwrap(g.pts, W);
      const out = [{ id: PFX + a.id, className, polylinePixels: shape === "freehand" ? pts : densify(pts, false), svgStyle: style, tooltip: tip }];
      if (shape === "arrow") {
        out.push({ id: PFX + a.id + "~head", className: className + " psg-anno-arrowhead",
          polygonPixels: arrowHead(pts, (api.texPerScreenPx?.() || 1) * Number(sty.strokeWidth)),
          svgStyle: { ...style, fill: sty.stroke, fillOpacity: String(sty.strokeOpacity), strokeDasharray: "none" }, tooltip: tip });
      }
      return out;
    }
    const poly = g.kind === "rect" ? rectPts(g.pts) : unwrap(g.pts, W);
    return [{ id: PFX + a.id, className, polygonPixels: densify(poly, true), svgStyle: style, tooltip: tip }];
  }

  function draw() {
    const m = st.markers;
    if (!m) return;
    // i Media invariati restano (un video non riparte, un iframe non si ricarica)
    A.mediaSig ||= new Map();
    const keep = new Set();
    for (const a of A.list) {
      if (annoShape(a) !== "media" || isHidden(a)) continue;
      const sig = JSON.stringify([a.psg?.media, a.target?.selector?.value, st.rowIdx]);
      if (A.mediaSig.get(a.id) === sig && m.getMarkers?.().some((mk) => mk.id === PFX + a.id)) keep.add(PFX + a.id);
      A.mediaSig.set(a.id, sig);
    }
    for (const mk of m.getMarkers?.() ?? []) if (String(mk.id).startsWith(PFX) && !keep.has(mk.id)) m.removeMarker(mk.id, false);
    for (const a of A.list) {
      if (isHidden(a) || keep.has(PFX + a.id)) continue;
      try { for (const cfg of markerConfigs(a)) m.addMarker(cfg, false); } catch (e) { console.warn("[PSG] annotazione", a.id, e); }
    }
    drawTemp(false);
    m.renderMarkers?.();
    st.onAnnoChange?.();
  }

  // Bozza: vertici posati + posizione del mouse (tracciamento in tempo reale); anello sul primo
  // vertice quando un clic chiuderebbe il poligono.
  function drawTemp(render = true) {
    const m = st.markers;
    if (!m) return;
    for (const id of [PFX + "_draft", PFX + "_snap"]) { try { m.removeMarker(id, false); } catch {} }
    const d = A.draw;
    const geom = d ? ANNO_SHAPES[d.kind].geom : null;
    if (d && d.pts.length) {
      const live = A.hover && !A.snapFirst && d.kind !== "freehand" ? [...d.pts, A.hover] : d.pts;
      const pts = unwrap(geom === "rect" ? (live.length === 1 ? [live[0], live[0]] : live.slice(0, 2)) : live, api.imageWidth);
      const style = { stroke: "#ffffff", strokeWidth: "2px", strokeDasharray: "6 4", fill: "rgba(255,255,255,.08)" };
      let cfg;
      if (pts.length === 1) {
        cfg = { position: { textureX: pts[0][0], textureY: pts[0][1] }, html: pinSvg("#ffffff"), size: { width: 22, height: 30 }, anchor: "bottom center" };
      } else if (geom === "rect") {
        cfg = { polygonPixels: densify(rectPts(pts), true), svgStyle: style };
      } else if (geom === "polygon" && pts.length > 2) {
        cfg = { polygonPixels: densify(pts, true), svgStyle: style };
      } else {
        cfg = { polylinePixels: densify(pts, false), svgStyle: { ...style, fill: "none" } };
      }
      try { m.addMarker({ id: PFX + "_draft", className: "psg-anno-draft", ...cfg }, false); } catch {}
      if (A.snapFirst) {
        try {
          m.addMarker({ id: PFX + "_snap", className: "psg-anno-snap", position: { textureX: d.pts[0][0], textureY: d.pts[0][1] },
            html: '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="#22d3ee" stroke-width="3"/></svg>',
            size: { width: 20, height: 20 }, anchor: "center center" }, false);
        } catch {}
      }
    }
    if (render) m.renderMarkers?.();
  }

  /** Mouse sopra il panorama mentre si disegna (x, y pixel immagine; sx, sy schermo). */
  function onHover(x, y, sx, sy) {
    const d = A.draw;
    if (!d || !d.pts.length || !Number.isFinite(x)) { if (A.hover) { A.hover = null; drawTemp(); } return; }
    A.hover = [x, y];
    A.snapFirst = d.kind === "polygon" && d.pts.length >= 3 && nearScreen(d.pts[0], sx, sy, 10);
    drawTemp();
  }

  function nearScreen(pt, sx, sy, tol) {
    const p = st.toScreen?.(pt[0], pt[1]);
    return !!p && Number.isFinite(sx) && Math.hypot(p.x - sx, p.y - sy) <= tol;
  }

  /** Testo dell'aiuto accanto al cursore. */
  function tipText() {
    const d = A.draw;
    if (!d) return "";
    const shape = t(ANNO_SHAPES[d.kind].label);
    if (d.kind === "point") return t("app.psg.tip.point", { shape });
    if (d.kind === "rect") return t(d.pts.length ? "app.psg.tip.rect2" : "app.psg.tip.rect1", { shape });
    if (d.kind === "segment" || d.kind === "arrow") return t(d.pts.length ? "app.psg.tip.seg2" : "app.psg.tip.seg1", { shape });
    if (d.kind === "freehand") return t("app.psg.tip.freehand", { shape });
    if (d.kind === "media") return t("app.psg.tip.media", { shape, n: d.pts.length + 1 });
    if (A.snapFirst) return t("app.psg.tip.close", { shape });
    return t(d.kind === "polygon" ? "app.psg.tip.polygon" : "app.psg.tip.line", { shape, n: d.pts.length + 1 });
  }

  // ── Strumenti ──
  function startDraw(kind) {
    st.setPickMode?.(false);
    st.tour?.cancelPlace?.();
    A.draw = { kind, pts: [] };
    A.hover = null; A.snapFirst = false;
    setWindowVisible(st, "annotations", true);
    st.cmdUI?.update?.({ status: t(`app.psg.anno.draw_hint.${kind}`) });
    syncBtn();
    st.onToolChange?.();
  }

  function stopDraw() {
    if (!A.draw) return;
    A.draw = null;
    A.hover = null; A.snapFirst = false;
    drawTemp();
    syncBtn();
    render();
    st.onToolChange?.();
  }

  function syncBtn() {
    const b = st.toolbarRoot?.querySelector?.("#btnPsgAnno");
    if (b) {
      b.classList.toggle("active", !!A.draw);
      const ic = b.querySelector("i");
      if (ic) ic.className = `bi ${A.draw ? ANNO_SHAPES[A.draw.kind].icon : "bi-pencil-square"}`;
    }
  }

  function finish() {
    const d = A.draw;
    if (!d) return;
    const def = ANNO_SHAPES[d.kind];
    if (d.pts.length < def.need) { d.pts = []; drawTemp(); return; }
    const a = {
      id: nextId(), type: "Annotation", motivation: "describing", created: new Date().toISOString(),
      ...(api.creator ? { creator: api.creator } : {}),
      body: [],
      target: { source: api.sourceUrl, selector: toSelector(def.geom, normPts(def.geom, d.pts)) },
      psg: { ...(def.geom !== d.kind ? { shape: d.kind } : {}), ...(A.lastLayer ? { layer: A.lastLayer } : {}),
        ...(d.kind === "media" ? { media: { type: "image", src: "" } } : {}),
        ...(A.lastStyle ? { style: { ...A.lastStyle } } : {}) },
    };
    A.list.push(a);
    A.dirty = true;
    A.selected = a.id;
    const kind = d.kind;
    A.draw = { kind, pts: [] };   // lo strumento resta attivo per la prossima forma
    A.hover = null; A.snapFirst = false;
    draw();
    render();
    st.cmdUI?.update?.({ status: t("app.psg.anno.added", { id: a.id }) });
  }

  /** Clic/tocco sul panorama (da model_PSG): true se consumato dallo strumento. */
  function onClick(x, y, sx, sy) {
    const d = A.draw;
    if (!d || !Number.isFinite(x)) return false;
    if (d.kind === "freehand") return true;   // si disegna trascinando (freeStart/Move/End)
    // clic sul primo vertice = chiude il poligono; secondo clic del doppio clic = nessun vertice nuovo
    if (d.kind === "polygon" && d.pts.length >= 3 && nearScreen(d.pts[0], sx, sy, 10)) { finish(); return true; }
    if (d.pts.length && nearScreen(d.pts[d.pts.length - 1], sx, sy, 4)) return true;
    d.pts.push([x, y]);
    A.snapFirst = false;
    if (ANNO_SHAPES[d.kind].auto === d.pts.length) finish();
    else drawTemp();
    return true;
  }

  // ── Mano libera: tasto sinistro premuto e trascinato ──
  function freeStart(x, y) {
    if (A.draw?.kind !== "freehand" || !Number.isFinite(x)) return false;
    A.draw.pts = [[x, y]];
    return true;
  }
  function freeMove(x, y) {
    const d = A.draw;
    if (d?.kind !== "freehand" || !d.pts.length || !Number.isFinite(x)) return;
    const W = api.imageWidth;
    const prev = d.pts[d.pts.length - 1];
    let px = x;
    if (W) { while (px - prev[0] > W / 2) px -= W; while (prev[0] - px > W / 2) px += W; }
    if (Math.hypot(px - prev[0], y - prev[1]) < (api.texPerScreenPx?.() || 1) * 1.5) return;
    d.pts.push([px, y]);
    drawTemp();
  }
  function freeEnd() {
    const d = A.draw;
    if (d?.kind !== "freehand") return;
    d.pts = simplify(d.pts, (api.texPerScreenPx?.() || 1) * 1.2);
    finish();
  }
  const isFreehand = () => A.draw?.kind === "freehand";

  function onDblClick() {
    if (A.draw && (A.draw.kind === "polygon" || A.draw.kind === "line" || A.draw.kind === "arrow")) { finish(); return true; }
    return false;
  }

  function onKey(e) {
    if (!A.draw) return false;
    if (e.key === "Escape") { if (A.draw.pts.length) { A.draw.pts = []; drawTemp(); } else stopDraw(); return true; }
    if (e.key === "Enter") { finish(); return true; }
    if (e.key === "Backspace" && A.draw.pts.length) { A.draw.pts.pop(); drawTemp(); return true; }
    return false;
  }

  /** Clic su un marker (da model_PSG): seleziona l'annotazione. */
  function onSelectMarker(id) {
    if (!String(id).startsWith(PFX) || A.draw) return false;
    A.selected = String(id).slice(PFX.length).replace(/~head$/, "");
    setWindowVisible(st, "annotations", true);
    draw();
    render();
    const a = A.list.find((x) => x.id === A.selected);
    if (a) st.emit?.("annotationClick", info(a));
    return true;
  }

  /** Dati di un'annotazione per i flow. */
  function info(a) {
    const g = geomOf(a);
    return { id: a.id, text: annoText(a), tags: annoTags(a), layer: annoLayer(a), objId: annoLink(a) ? Number(annoLink(a)) : null,
      shape: g?.kind ?? null, annotation: JSON.parse(JSON.stringify(a)) };
  }

  // ── API per i flow ──
  function list(layer) {
    const ly = layer == null ? null : String(layer);
    return A.list.filter((a) => ly == null || ly === "" || annoLayer(a) === ly).map((a) => JSON.parse(JSON.stringify(a)));
  }

  /** Aggiunge (o sostituisce, stesso id) un'annotazione W3C; restituisce l'id. */
  function add(a) {
    const x = typeof a === "string" ? JSON.parse(a) : JSON.parse(JSON.stringify(a ?? null));
    if (!x || !geomOf(x)) throw new Error("annotation: W3C Web Annotation with a FragmentSelector (xywh) or SvgSelector target");
    if (!x.id) x.id = nextId();
    x.id = String(x.id).replace(/^.*#/, "");
    x.type ||= "Annotation";
    x.target = { ...(x.target || {}), source: x.target?.source || api.sourceUrl };
    const i = A.list.findIndex((y) => y.id === x.id);
    if (i >= 0) A.list[i] = x; else A.list.push(x);
    A.dirty = true;
    draw(); render();
    return x.id;
  }

  function remove(id) {
    const n = A.list.length;
    A.list = A.list.filter((a) => a.id !== String(id));
    if (A.list.length === n) return false;
    if (A.selected === String(id)) A.selected = null;
    A.dirty = true;
    draw(); render();
    return true;
  }

  function setLayerVisible(layer, on) {
    const ly = String(layer ?? "");
    if (on) A.hidden.delete(ly); else A.hidden.add(ly);
    draw(); render();
  }

  function focusId(id) {
    const a = A.list.find((x) => x.id === String(id));
    if (!a) return false;
    A.selected = a.id;
    focus(a);
    draw(); render();
    return true;
  }

  function centerOf(a) {
    const g = geomOf(a);
    const pts = g.kind === "rect" ? rectPts(g.pts) : unwrap(g.pts, api.imageWidth);
    const x = pts.reduce((s, p) => s + p[0], 0) / pts.length, y = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    return { textureX: wrapX(x, api.imageWidth), textureY: y };
  }

  /**
   * Geometria da salvare: vertici continui (via breve sulla cucitura). Rettangolo: x in [0, W),
   * la larghezza può superare il bordo destro (x + w > W = attraversa 360°). Poligono/linea: il primo
   * vertice in [0, W), gli altri continui (possono uscire da 0…W).
   */
  function normPts(kind, pts) {
    const W = api.imageWidth;
    if (kind === "point") return [[wrapX(pts[0][0], W), pts[0][1]]];
    const u = unwrap(pts, W);
    const shift = W ? wrapX(u[0][0], W) - u[0][0] : 0;
    let out = u.map(([x, y]) => [x + shift, y]);
    if (kind === "rect") {
      const x0 = Math.min(out[0][0], out[1][0]), x1 = Math.max(out[0][0], out[1][0]);
      const s2 = W ? wrapX(x0, W) - x0 : 0;
      out = [[x0 + s2, out[0][1]], [x1 + s2, out[1][1]]];
    }
    return out;
  }

  function focus(a) {
    const v = st.viewer;
    if (!v) return;
    try { v.animate({ ...v.dataHelper.textureCoordsToSphericalCoords(centerOf(a)), speed: "4rpm" }); } catch {}
  }

  /** Nuova annotazione puntuale da un punto della finestra Punti (x, y in pixel). */
  function fromPoint(p) {
    if (!Number.isFinite(Number(p?.x))) return;
    A.draw = { kind: "point", pts: [] };
    onClick(Number(p.x), Number(p.y));
    stopDraw();
    const a = A.list.find((x) => x.id === A.selected);
    if (a && p.name) { setBody(a, { text: p.name, tags: annoTags(a), link: annoLink(a) }); draw(); render(); }
    setWindowVisible(st, "annotations", true);
  }

  // ── Finestra ──
  function layers() {
    return [...new Set(A.list.map(annoLayer))].sort();
  }

  function render() {
    const w = st.win.annotations;
    if (!w?.visible) return;
    const uid = `psgA_${st.uid}`;
    const nodes = [];

    // strumenti
    const tools = el("div", "oly-actions");
    for (const [kind, s] of Object.entries(ANNO_SHAPES)) {
      const b = iconBtn(s.icon, t(s.label), () => (A.draw?.kind === kind ? stopDraw() : startDraw(kind)));
      b.classList.toggle("active", A.draw?.kind === kind);
      b.setAttribute("aria-pressed", String(A.draw?.kind === kind));
      tools.appendChild(b);
    }
    const allB = iconBtn(A.allHidden ? "bi-eye-slash" : "bi-eye", t(A.allHidden ? "app.psg.anno.show_all" : "app.psg.anno.hide_all"), () => {
      A.allHidden = !A.allHidden; A.dirty = true; draw(); render();
    });
    allB.setAttribute("aria-pressed", String(!A.allHidden));
    tools.appendChild(allB);
    const tipB = iconBtn("bi-info-circle", t("app.psg.tip.toggle"), () => { st.toggleTip?.(); render(); });
    tipB.setAttribute("aria-pressed", String(localStorage.getItem("psg.tip") !== "0"));
    tipB.classList.toggle("active", localStorage.getItem("psg.tip") !== "0");
    tools.appendChild(tipB);
    tools.appendChild(el("span", "oly-hint", A.draw ? t(`app.psg.anno.draw_hint.${A.draw.kind}`) : t("app.psg.anno.tools_hint")));
    nodes.push(tools);

    // livelli
    const lys = layers();
    if (lys.length > 1 || (lys.length === 1 && lys[0])) {
      const lb = el("div", "oly-actions");
      for (const ly of lys) {
        const off = A.hidden.has(ly);
        const b = el("button", "tjs-rpanel-addbar-btn" + (off ? "" : " active"));
        b.type = "button";
        b.setAttribute("aria-pressed", String(!off));
        b.innerHTML = `<i class="bi ${off ? "bi-eye-slash" : "bi-eye"}" aria-hidden="true"></i> `;
        b.appendChild(document.createTextNode(ly || t("app.psg.anno.no_layer")));
        b.addEventListener("click", () => { off ? A.hidden.delete(ly) : A.hidden.add(ly); A.dirty = true; draw(); render(); });
        lb.appendChild(b);
      }
      nodes.push(lb);
    }

    // ricerca
    const sf = el("form", "oly-form");
    sf.addEventListener("submit", (e) => e.preventDefault());
    const sl = el("label", "", t("app.psg.anno.search")); sl.htmlFor = `${uid}_q`;
    const q = el("input"); Object.assign(q, { type: "search", id: `${uid}_q`, value: A.filter, autocomplete: "off" });
    q.addEventListener("input", () => { A.filter = q.value; renderList(); });
    sf.append(sl, q);
    nodes.push(sf);

    const list = el("ul", "oly-results");
    list.setAttribute("aria-label", t("app.psg.anno.title"));
    nodes.push(list);

    function renderList() {
      const f = A.filter.trim().toLowerCase();
      const items = A.list.filter((a) => !f || annoText(a).toLowerCase().includes(f)
        || annoTags(a).some((x) => x.toLowerCase().includes(f)) || annoLayer(a).toLowerCase().includes(f) || a.id === f);
      list.replaceChildren();
      if (!items.length) list.appendChild(el("li", "oly-empty", t(A.list.length ? "app.psg.anno.none_found" : "app.psg.anno.empty")));
      for (const a of items) {
        const g = geomOf(a);
        const li = el("li", "oly-view-row");
        const go = el("button", "oly-result" + (a.id === A.selected ? " active" : "")); go.type = "button";
        if (a.id === A.selected) go.setAttribute("aria-current", "true");
        go.innerHTML = `<i class="bi ${ANNO_SHAPES[annoShape(a)]?.icon ?? ANNO_SHAPES[g.kind].icon}" style="color:${esc(styleOf(a).stroke)}" aria-hidden="true"></i> `;
        go.append(el("span", "oly-result-name", `${a.id} · ${annoText(a).slice(0, 50) || t("app.psg.anno.untitled")}`));
        if (A.hidden.has(annoLayer(a))) go.style.opacity = ".5";
        go.addEventListener("click", () => { A.selected = a.id; focus(a); draw(); render(); });
        li.append(go, iconBtn("bi-x-lg", t("app.psg.anno.remove", { id: a.id }), () => {
          A.list = A.list.filter((x) => x !== a);
          if (A.selected === a.id) A.selected = null;
          A.dirty = true; draw(); render();
        }));
        list.appendChild(li);
      }
    }
    renderList();

    // scheda dell'annotazione selezionata
    const a = A.list.find((x) => x.id === A.selected);
    if (a) {
      const form = el("form", "oly-form");
      form.setAttribute("aria-label", t("app.psg.anno.edit", { id: a.id }));
      const fld = (key, labelKey, input) => {
        const l = el("label", "", t(labelKey)); l.htmlFor = `${uid}_${key}`; input.id = `${uid}_${key}`;
        form.append(l, input);
        return input;
      };
      const txt = fld("t", "app.psg.anno.text", el("textarea"));
      txt.rows = 4; txt.value = annoText(a);
      txt.style.cssText = "background:#1e1e32;border:1px solid #2e2e4a;color:#e6e6f0;font-size:12px;resize:vertical;";
      const tags = fld("g", "app.psg.anno.tags", el("input")); tags.type = "text"; tags.value = annoTags(a).join(", ");
      const link = fld("o", "app.psg.anno.link", el("input")); link.type = "text"; link.inputMode = "numeric"; link.value = annoLink(a);
      const layer = fld("l", "app.psg.anno.layer", el("input")); layer.type = "text"; layer.value = annoLayer(a);
      const dl = el("datalist"); dl.id = `${uid}_ll`;
      for (const ly of lys.filter(Boolean)) { const o = el("option"); o.value = ly; dl.appendChild(o); }
      layer.setAttribute("list", dl.id); form.appendChild(dl);
      // stile: campi compilati = stile dell'annotazione; "Stile del Layer" li toglie (vale quello del Layer)
      const sty = styleOf(a);
      const kind = geomOf(a).kind;
      const isMedia = annoShape(a) === "media";
      let mType = null, mSrc = null, ckOn = null, ckCol = null, ckSim = null, mW = null, mH = null;
      if (isMedia) {
        const md = a.psg?.media || {};
        form.appendChild(el("p", "oly-hint mt-2 mb-0", t("app.psg.media.title")));
        mType = fld("mt", "app.psg.media.type", el("select"));
        for (const k of ["image", "video", "web"]) { const o = el("option", "", t(`app.psg.media.type_${k}`)); o.value = k; mType.appendChild(o); }
        mType.value = md.type || "image";
        mSrc = fld("ms", "app.psg.media.src", el("input")); mSrc.type = "text"; mSrc.value = md.src || "";
        mSrc.placeholder = t(mType.value === "web" ? "app.psg.media.src_web" : "app.psg.media.src_file");
        if (mType.value === "video") {
          const r = el("div", "oly-form-row"); r.style.alignItems = "center"; form.appendChild(r);
          ckOn = el("input"); ckOn.type = "checkbox"; ckOn.id = `${uid}_ck`; ckOn.checked = !!md.chromaKey?.enabled;
          const l = el("label", "", t("app.psg.media.chroma")); l.htmlFor = ckOn.id; l.style.margin = "0 6px 0 4px";
          ckCol = el("input"); ckCol.type = "color"; ckCol.value = md.chromaKey?.color || "#00ff00"; ckCol.setAttribute("aria-label", t("app.psg.media.chroma_color"));
          ckSim = el("input"); Object.assign(ckSim, { type: "number", min: 0, max: 1, step: 0.05, value: md.chromaKey?.similarity ?? 0.2 });
          ckSim.setAttribute("aria-label", t("app.psg.media.chroma_sim")); ckSim.title = t("app.psg.media.chroma_sim");
          ckSim.style.cssText = "background:#1e1e32;border:1px solid #2e2e4a;color:#e6e6f0;font-size:12px;width:56px;";
          r.append(ckOn, l, ckCol, ckSim);
        }
        if (mType.value === "web") {
          const r = el("div", "oly-form-row"); r.style.alignItems = "center"; form.appendChild(r);
          const num = (v, lab) => { const i = el("input"); Object.assign(i, { type: "number", min: 90, max: 1920, step: 10, value: v });
            i.setAttribute("aria-label", t(lab)); i.title = t(lab);
            i.style.cssText = "background:#1e1e32;border:1px solid #2e2e4a;color:#e6e6f0;font-size:12px;width:64px;"; return i; };
          mW = num(md.width || 480, "app.psg.media.width"); mH = num(md.height || 270, "app.psg.media.height");
          r.append(el("span", "oly-hint", t("app.psg.media.size") + " "), mW, el("span", "oly-hint", " × "), mH);
        }
      }
      // riquadro (tooltip)
      const tp = a.psg?.tip || {};
      form.appendChild(el("p", "oly-hint mt-2 mb-0", t("app.psg.tipbox.title")));
      const tKind = fld("tk", "app.psg.tipbox.kind", el("select"));
      for (const k of ["text", "html", "card", "gallery"]) { const o = el("option", "", t(`app.psg.tipbox.kind_${k}`)); o.value = k; tKind.appendChild(o); }
      tKind.value = tp.kind || "text";
      let tHtml = null, tTitle = null, tImg = null, tImgs = null;
      if (tKind.value === "html") {
        tHtml = fld("th", "app.psg.tipbox.html", el("textarea")); tHtml.rows = 4; tHtml.value = tp.html || "";
        tHtml.style.cssText = "background:#1e1e32;border:1px solid #2e2e4a;color:#e6e6f0;font-size:12px;resize:vertical;font-family:monospace;";
      }
      if (tKind.value === "card") {
        tTitle = fld("tt", "app.psg.tipbox.card_title", el("input")); tTitle.type = "text"; tTitle.value = tp.title || "";
        tImg = fld("ti", "app.psg.tipbox.image", el("input")); tImg.type = "text"; tImg.value = tp.image || ""; tImg.placeholder = t("app.psg.media.src_file");
      }
      if (tKind.value === "gallery") {
        tImgs = fld("tg", "app.psg.tipbox.images", el("input")); tImgs.type = "text"; tImgs.value = (tp.images || []).join(", ");
      }
      const tr = el("div", "oly-form-row"); tr.style.alignItems = "center"; form.appendChild(tr);
      const tPos = el("select"); tPos.id = `${uid}_tp`; tPos.setAttribute("aria-label", t("app.psg.tipbox.position"));
      { const o = el("option", "", t("app.psg.tipbox.pos_auto")); o.value = ""; tPos.appendChild(o); }
      for (const k of TIP_POSITIONS) { const o = el("option", "", k); o.value = k; tPos.appendChild(o); }
      tPos.value = tp.position || "";
      const tTrig = el("select"); tTrig.id = `${uid}_tr`; tTrig.setAttribute("aria-label", t("app.psg.tipbox.trigger"));
      for (const k of ["hover", "click"]) { const o = el("option", "", t(`app.psg.tipbox.trig_${k}`)); o.value = k; tTrig.appendChild(o); }
      tTrig.value = tp.trigger === "click" ? "click" : "hover";
      tr.append(tPos, tTrig);
      const readTip = () => {
        const o = { kind: tKind.value };
        if (tHtml) o.html = tHtml.value;
        if (tTitle) { o.title = tTitle.value.trim(); o.image = tImg.value.trim(); }
        if (tImgs) o.images = tImgs.value.split(",").map((x) => x.trim()).filter(Boolean);
        if (tPos.value) o.position = tPos.value;
        if (tTrig.value === "click") o.trigger = "click";
        return o;
      };

      form.appendChild(el("p", "oly-hint mt-2 mb-0", t("app.psg.style.title")));
      const row = () => { const r = el("div", "oly-form-row"); r.style.alignItems = "center"; form.appendChild(r); return r; };
      const small = (key, labelKey, input, r) => {
        const l = el("label", "", t(labelKey)); l.htmlFor = `${uid}_${key}`; input.id = `${uid}_${key}`;
        l.style.margin = "0 4px 0 0"; r.append(l, input); return input;
      };
      const inStyle = "background:#1e1e32;border:1px solid #2e2e4a;color:#e6e6f0;font-size:12px;width:56px;";
      const r1 = row();
      const stroke = small("sc", "app.psg.style.stroke", el("input"), r1); stroke.type = "color"; stroke.value = sty.stroke;
      const sw = small("sw", "app.psg.style.width", el("input"), r1);
      Object.assign(sw, { type: "number", min: 0.5, max: 30, step: 0.5, value: sty.strokeWidth }); sw.style.cssText = inStyle;
      const r2 = row();
      const dash = small("sd", "app.psg.style.dash", el("select"), r2);
      for (const k of Object.keys(DASHES)) { const o = el("option", "", t(`app.psg.style.dash_${k}`)); o.value = k; dash.appendChild(o); }
      dash.value = sty.dash;
      const so = small("so", "app.psg.style.opacity", el("input"), r2);
      Object.assign(so, { type: "number", min: 0, max: 1, step: 0.05, value: sty.strokeOpacity }); so.style.cssText = inStyle;
      let fill = null, fo = null, size = null, hov = null, pat = null;
      if (kind !== "line") {
        const r3 = row();
        fill = small("fc", "app.psg.style.fill", el("input"), r3); fill.type = "color"; fill.value = sty.fill;
        if (kind !== "point") {
          fo = small("fo", "app.psg.style.opacity", el("input"), r3);
          Object.assign(fo, { type: "number", min: 0, max: 1, step: 0.05, value: sty.fillOpacity }); fo.style.cssText = inStyle;
        } else {
          size = small("sz", "app.psg.style.size", el("input"), r3);
          Object.assign(size, { type: "number", min: 12, max: 120, step: 2, value: sty.size }); size.style.cssText = inStyle;
          hov = small("hv", "app.psg.style.hover", el("input"), r3); hov.type = "checkbox"; hov.checked = !!sty.hoverScale;
        }
        if (kind !== "point") {
          const r4 = row();
          pat = small("pt", "app.psg.style.pattern", el("select"), r4);
          for (const k of PATTERNS) { const o = el("option", "", t(`app.psg.style.pat_${k}`)); o.value = k; pat.appendChild(o); }
          pat.value = PATTERNS.includes(sty.pattern) ? sty.pattern : "none";
        }
      }
      const readStyle = () => {
        const o = { stroke: stroke.value, strokeWidth: Number(sw.value) || 2, dash: dash.value, strokeOpacity: Number(so.value) };
        if (fill) o.fill = fill.value;
        if (fo) o.fillOpacity = Number(fo.value);
        if (size) o.size = Number(size.value) || 30;
        if (hov) o.hoverScale = hov.checked;
        if (pat) o.pattern = pat.value;
        return o;
      };
      const apply = () => {
        setBody(a, { text: txt.value.trim(), tags: tags.value.split(",").map((s) => s.trim()).filter(Boolean),
          link: link.value.replace(/\D/g, "") });
        a.psg = { ...(a.psg || {}), style: readStyle(), tip: readTip() };
        if (a.psg.tip.kind === "text" && !a.psg.tip.position && !a.psg.tip.trigger) delete a.psg.tip;
        if (isMedia) {
          const md = { type: mType.value, src: mSrc.value.trim() };
          if (ckOn) md.chromaKey = { enabled: ckOn.checked, color: ckCol.value, similarity: Number(ckSim.value), smoothness: 0.2 };
          if (mW) { md.width = Number(mW.value) || 480; md.height = Number(mH.value) || 270; }
          a.psg.media = md;
        }
        if (layer.value.trim()) a.psg.layer = layer.value.trim(); else delete a.psg.layer;
        a.modified = new Date().toISOString();
        A.lastStyle = { ...a.psg.style }; A.lastLayer = a.psg.layer || "";
        A.dirty = true;
        draw();
      };
      for (const i of [txt, tags, link, layer, tKind, tHtml, tTitle, tImg, tImgs, tPos, tTrig, mType, mSrc, ckOn, ckCol, ckSim, mW, mH, stroke, sw, dash, so, fill, fo, size, hov, pat].filter(Boolean)) {
        i.addEventListener("change", () => { apply(); render(); });
      }
      form.addEventListener("submit", (e) => { e.preventDefault(); apply(); render(); });
      nodes.push(form);
      const fb = el("div", "oly-actions");
      fb.appendChild(iconBtn("bi-eye", t("app.psg.anno.focus"), () => focus(a)));
      // stile del Layer: lo stile di questa annotazione diventa quello di tutto il suo Layer
      fb.appendChild(iconBtn("bi-layers", t("app.psg.style.to_layer", { layer: annoLayer(a) || t("app.psg.anno.no_layer") }), () => {
        const ls = api.layerStyles;
        ls[annoLayer(a)] = { ...DEF_STYLE, ...(ls[annoLayer(a)] || {}), ...readStyle() };
        for (const x of A.list) if (annoLayer(x) === annoLayer(a)) { if (x.psg) delete x.psg.style; }
        A.lastStyle = null; A.layerStylesDirty = true; A.dirty = true;
        draw(); render();
        st.cmdUI?.update?.({ status: t("app.psg.style.layer_set", { layer: annoLayer(a) || t("app.psg.anno.no_layer") }) });
      }));
      fb.appendChild(iconBtn("bi-eraser", t("app.psg.style.reset"), () => {
        if (a.psg) delete a.psg.style;
        A.lastStyle = null; A.dirty = true; draw(); render();
      }));
      if (annoLink(a)) fb.appendChild(el("span", "oly-hint", t("app.psg.anno.linked", { id: annoLink(a) })));
      nodes.push(fb);
    }

    // esporta e salva
    const bar = el("div", "oly-actions");
    bar.appendChild(iconBtn("bi-download", t("app.psg.anno.export"), exportJson));
    nodes.push(bar);
    const save = api.actionsBar(st, A.dirty, async () => {
      if (await api.savePsg(st, { annotations: A.list.map((x) => JSON.parse(JSON.stringify(x))), layerStyles: { ...api.layerStyles },
        hiddenLayers: [...A.hidden], annotationsHidden: A.allHidden },
        t("app.psg.anno.saved", { n: A.list.length }))) A.dirty = false;
      render();
    });
    if (save) nodes.push(save);
    w.list.replaceChildren(...nodes);
  }

  function exportJson() {
    const page = { "@context": "http://www.w3.org/ns/anno.jsonld", type: "AnnotationPage",
      items: A.list.map((a) => ({ ...a, id: `${api.sourceUrl}#${a.id}` })) };
    const blob = new Blob([JSON.stringify(page, null, 2)], { type: "application/ld+json" });
    const u = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = u;
    link.download = `${(st.models[st.rowIdx ?? 0]?.mod_filename || "panorama").replace(/\.[^.]+$/, "")}-annotations.jsonld`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(u), 1000);
  }

  return {
    state: A, load, draw, render, onHover, tipText, freeStart, freeMove, freeEnd, isFreehand, list, add, remove, setLayerVisible, focusId, startDraw, stopDraw, onClick, onDblClick, onKey, onSelectMarker, fromPoint, focus,
    get drawing() { return !!A.draw; },
  };
}
