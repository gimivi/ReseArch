// model_PSG.mjs — Panorama Sferica Gigapixel (obj_app = PSG)
//
// Su Photo Sphere Viewer 5 (PSV, three.js; _doc/arch-psg-photo-sphere-viewer.md, _doc/module-psg-panorama.md).
// Il file del modello è il panorama: immagine equirettangolare (jpg/png) oppure descrittore DeepZoom
// .dzi con la cartella <nome>_files accanto (piramide di tasselli, per immagini oltre il limite della scheda).
//
// Interfaccia (2026-12-08): niente barra di PSV; comandi nella toolbar; letture angolari sopra il footer;
// colonna destra come OLY (Filtri, Viste, Punti); modalità punti (clic/tocco, Spazio = centro vista).
//
// mod_spec del modello, blocco "psg" (tutto facoltativo):
//   "start":  { "yaw": 0, "pitch": 0, "zoom": 30 }        gradi, gradi, 0…100
//   "views":  [ { "name", "yaw", "pitch", "zoom" } ]      viste salvate
//   "filters": { "brightness": 110, "contrast": 120, … }   filtri immagine (solo i valori diversi dal neutro)
//   "points": [ { "id", "name", "az", "ze", "x", "y" } ]  punti: azimut/zenit in gradi, pixel dell'immagine
//   "annotations": [ W3C Web Annotation ]                 annotazioni (PSG_sub_modules/PSG-annotations.mjs)
// mod_spec del modello, fuori dal blocco "psg" (regola di piattaforma, shared/model-css.mjs):
//   "css": ["annotazioni.css"]   file nella cartella del modello (accanto al .dzi); "cssText": "…"
//   Classi utili: .psg-anno .psg-anno-point|rect|polygon|line .psg-layer-<livello> .psg-tag-<tag>,
//   .psg-anno-tip (riquadro al passaggio), .psg-point, .psg-link, .psg-hud. Radice: .psg-viewer.
//   "resolution": 256                                     spicchi della sfera (potenza di 2, ≥ colonne del livello più fine)
//   "minFov": 5                                           campo visivo minimo in gradi (zoom massimo)

import { Viewer, EquirectangularAdapter } from "@photo-sphere-viewer/core";
import { EquirectangularTilesAdapter } from "@photo-sphere-viewer/equirectangular-tiles-adapter";
import { MarkersPlugin } from "@photo-sphere-viewer/markers-plugin";
import { MapPlugin } from "@photo-sphere-viewer/map-plugin";
import { t, te } from "./shared/i18n.mjs";
import { panelLevel } from "./shared/ui_level.mjs";
import { sideDockRegister } from "./shared/side-dock.mjs";
import { applyModelCss, modelFolderUrl } from "./shared/model-css.mjs";
import { el, iconBtn, setWindowVisible, toggleWindow, syncToolbar } from "./OLY_sub_modules/OLY-tools.mjs";
import { createAnnotations, ANNO_SHAPES, geomOf, annoText } from "./PSG_sub_modules/PSG-annotations.mjs";
import { createTour } from "./PSG_sub_modules/PSG-tour.mjs";
import { openPlanEditor, resectPlanar } from "./PSG_sub_modules/PSG-plan-editor.mjs";
import { tjsLoadDepthMap, tjsSampleDepth } from "./TJS_sub_modules/TJS-pano-depth.mjs";
import { dirFromAzZe } from "./shared/survey-math.mjs";
import { psgLoadFlows } from "./PSG_sub_modules/PSG-flow-runner.mjs";

const STATE_KEY = "__PSG_RENDER_STATE__";
const ACTIVE_BODIES = new Set();
const DEG = Math.PI / 180;
let _uid = 0;

// Filtri CSS sul canvas del viewer
const PSG_FILTERS = [
  { key: "brightness", label: "app.psg.flt.brightness", min: 0,    max: 200, def: 100, css: (v) => `brightness(${v}%)` },
  { key: "contrast",   label: "app.psg.flt.contrast",   min: 0,    max: 200, def: 100, css: (v) => `contrast(${v}%)` },
  { key: "saturation", label: "app.psg.flt.saturation", min: 0,    max: 200, def: 100, css: (v) => `saturate(${v}%)` },
  { key: "hue",        label: "app.psg.flt.hue",        min: -180, max: 180, def: 0,   css: (v) => `hue-rotate(${v}deg)` },
  { key: "grayscale",  label: "app.psg.flt.grayscale",  min: 0,    max: 100, def: 0,   css: (v) => `grayscale(${v}%)` },
  { key: "sepia",      label: "app.psg.flt.sepia",      min: 0,    max: 100, def: 0,   css: (v) => `sepia(${v}%)` },
  { key: "invert",     label: "app.psg.flt.invert",     min: 0,    max: 100, def: 0,   css: (v) => `invert(${v}%)` },
];

// Finestre della colonna destra (ordine = ordine nella colonna), stesse funzioni di OLY
const WINDOW_DEFS = {
  filters: { icon: "bi-sliders", color: "#a78bfa", title: "app.psg.filters_title", btn: "btnPsgFilters", render: renderFilters },
  views:   { icon: "bi-bookmark", color: "#38bdf8", title: "app.psg.views.title", btn: "btnPsgViews", render: renderViews },
  points:  { icon: "bi-crosshair", color: "#f87171", title: "app.psg.points.title", btn: "btnPsgPoints", render: renderPoints,
             onClose: (st) => setPickMode(st, false) },
  annotations: { icon: "bi-chat-square-text", color: "#facc15", title: "app.psg.anno.title", btn: "btnPsgAnnoWin",
             render: (st) => st.anno?.render(), onClose: (st) => st.anno?.stopDraw() },
  tour:    { icon: "bi-signpost-split", color: "#34d399", title: "app.psg.tour.title", btn: "btnPsgTour",
             render: (st) => st.tour?.render() },
};

const MARKER_SVG = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
  <circle cx="12" cy="12" r="9" fill="none" stroke="#fff" stroke-width="3"/>
  <circle cx="12" cy="12" r="9" fill="none" stroke="#f43f5e" stroke-width="1.6"/>
  <path d="M12 1v7M12 16v7M1 12h7M16 12h7" stroke="#f43f5e" stroke-width="1.6"/></svg>`;

function parseSpec(row) {
  const s = row?.mod_spec;
  if (!s) return {};
  if (typeof s === "object") return s;
  try { return JSON.parse(s) || {}; } catch { return {}; }
}

function ext(url) {
  const clean = String(url || "").split("?")[0].split("#")[0];
  const i = clean.lastIndexOf(".");
  return i >= 0 ? clean.slice(i + 1).toLowerCase() : "";
}

const r2 = (v) => Math.round(v * 100) / 100;
const r4 = (v) => Math.round(v * 1e4) / 1e4;
const az360 = (yawRad) => ((yawRad / DEG) % 360 + 360) % 360;

/**
 * Legge un .dzi e costruisce la configurazione dell'adattatore a tasselli di PSV.
 * Livello DZI k: larghezza ceil(W / 2^(max−k)); si tengono quelli con colonne e righe potenze di 2
 * (tasselli tutti interi); il livello a un solo tassello largo fa da immagine di base sfocata.
 */
async function psgLoadDzi(dziUrl, signal) {
  const res = await fetch(dziUrl, { signal });
  if (!res.ok) throw new Error(`DZI ${res.status}: ${dziUrl}`);
  const xml = new DOMParser().parseFromString(await res.text(), "application/xml");
  const img = xml.querySelector("Image"), size = xml.querySelector("Size");
  if (!img || !size) throw new Error(`DZI non valido: ${dziUrl}`);
  const tile = Number(img.getAttribute("TileSize"));
  const overlap = Number(img.getAttribute("Overlap") || 0);
  const format = img.getAttribute("Format") || "jpg";
  const W = Number(size.getAttribute("Width")), H = Number(size.getAttribute("Height"));
  if (overlap) throw new Error(te("app.psg.err_dzi_overlap.@"));
  if (W !== 2 * H) throw new Error(te("app.psg.err_dzi_ratio.@", { w: W, h: H }));

  const maxLevel = Math.ceil(Math.log2(Math.max(W, H)));
  const isPow2 = (n) => n >= 1 && (n & (n - 1)) === 0;
  const levels = [];
  let baseLevel = -1;
  for (let k = 0; k <= maxLevel; k++) {
    const w = Math.ceil(W / 2 ** (maxLevel - k));
    if (w % tile) continue;                                    // tasselli non interi
    const cols = w / tile, rows = cols / 2;
    if (cols === 1) { baseLevel = k; continue; }                  // 1 tassello: immagine di base
    if (!isPow2(cols) || !isPow2(rows)) continue;
    levels.push({ width: w, cols, rows, dziLevel: k });
  }
  if (!levels.length) throw new Error(te("app.psg.err_dzi_levels.@", { w: W, tile }));

  const root = dziUrl.replace(/\.dzi(\?.*)?$/i, "_files/");
  const maxCols = levels[levels.length - 1].cols;
  return {
    panorama: {
      levels: levels.map(({ width, cols, rows }) => ({ width, cols, rows })),
      tileUrl: (col, row, level) => `${root}${levels[level].dziLevel}/${col}_${row}.${format}`,
      ...(baseLevel >= 0 ? { baseUrl: `${root}${baseLevel}/0_0.${format}` } : {}),
    },
    resolution: maxCols,
    info: { W, H, tile, levels: levels.length },
  };
}

export default {
  async renderBody({ panel, headerEl, bodyEl, object, models, cmdUI, signal }) {
    if (!bodyEl) throw new Error("PSG.renderBody: bodyEl mancante");
    destroyBodyInstance(bodyEl);

    const prevBodyStyle = { position: bodyEl.style.position, overflow: bodyEl.style.overflow };
    bodyEl.style.position = bodyEl.style.position || "relative";
    bodyEl.style.overflow = "hidden";

    const host = document.createElement("div");
    host.className = "psg-viewer";
    host.style.cssText = "position:absolute;left:0;top:0;bottom:0;width:100%;";
    bodyEl.appendChild(host);

    const rpanel = document.createElement("div");
    rpanel.className = "tjs-rpanel";
    bodyEl.appendChild(rpanel);
    sideDockRegister(bodyEl, { main: host, dock: rpanel });

    const st = {
      uid: ++_uid, bodyEl, host, rpanel, prevBodyStyle, viewer: null, markers: null, cmdUI, object, signal,
      stopped: false, localEvents: new EventTarget(),
      toolbarRoot: headerEl ?? panel, models: Array.isArray(models) ? models : [],
      windowDefs: WINDOW_DEFS, win: {},
      rowIdx: 0, kind: null, sources: [],
      start: { yaw: 0, pitch: 0, zoom: 50 }, startDirty: false,
      filters: Object.fromEntries(PSG_FILTERS.map((f) => [f.key, f.def])),
      views: [], viewsDirty: false,
      points: [], pointsDirty: false, pick: false,
      hudEl: null, crossEl: null,
    };
    st.emit = (name, detail) => {
      try { st.localEvents.dispatchEvent(new CustomEvent(name, { detail })); } catch (e) { console.warn("[PSG] event:", e); }
    };
    bodyEl[STATE_KEY] = st;
    ACTIVE_BODIES.add(bodyEl);
    signal?.addEventListener?.("abort", () => destroyBodyInstance(bodyEl), { once: true });

    if (!st.models.length) { cmdUI?.show?.({ status: te("app.psg.no_model.@") }); return; }
    const psg0 = parseSpec(st.models[0]).psg || {};

    cmdUI?.show?.({ status: t("app.psg.loading"), hints: t("app.psg.hints") });

    // Sorgenti di tutti i modelli (nodi della visita): i .dzi si leggono subito (pochi byte) perché
    // l'adattatore del viewer è unico. Si possono visitare solo i nodi dello stesso tipo del primo.
    st.sources = await Promise.all(st.models.map((row) => psgSource(row, signal).catch((e) => ({ ok: false, error: e }))));
    if (signal?.aborted) return;
    const first = st.sources[0];
    if (!first?.ok) {
      console.warn("[PSG] primo modello:", st.models[0], first?.error);
      cmdUI?.show?.({ status: first?.error?.noUrl ? te("app.psg.no_url.@") : `${t("app.psg.error")}: ${first?.error?.message ?? first?.error}` });
      return;
    }
    st.kind = first.kind;
    st.sources.forEach((src, i) => {
      if (src.ok && src.kind !== st.kind) {
        st.sources[i] = { ok: false, error: new Error(t("app.psg.tour.mixed")) };
        console.warn(`[PSG] ${st.models[i]?.mod_filename}: tipo diverso dal primo panorama, escluso dalla visita`);
      }
    });

    // (2026-12-08) Sfera a 256 spicchi (PSV: 64 → facce piane di 5,6°, rette che ondeggiano con lo zoom
    // spinto; a 256 lo scarto è sotto il pixel a FOV 5°). Potenza di 2, ≥ colonne del livello più fine.
    const res = 2 ** Math.round(Math.log2(Math.max(16, Number(psg0.resolution) || 256)));
    const maxCols = Math.max(0, ...st.sources.filter((x) => x.ok).map((x) => x.resolution || 0));
    const adapter = st.kind === "dzi"
      ? EquirectangularTilesAdapter.withConfig({ resolution: Math.max(maxCols, res) })
      : EquirectangularAdapter.withConfig({ resolution: res });
    st.start = readStart(psg0, Math.max(0.5, Number(psg0.minFov) || 5));

    st.adapter = adapter;
    st.setPickMode = (on) => setPickMode(st, on);
    st.onAnnoChange = () => updatePlanSpots(st);
    st.anno = createAnnotations(st, { savePsg, actionsBar, get sourceUrl() { return st.sources[st.rowIdx]?.url ?? ""; },
      get layerStyles() { return st.layerStyles; },
      mediaUrl: (src, type) => mediaUrl(st, src, type),
      cleanHtml: (h) => cleanHtmlNode(st, h),
      toSph: (x, y) => { try { return st.viewer.dataHelper.textureCoordsToSphericalCoords({ textureX: x, textureY: y }); } catch { return null; } },
      texPerScreenPx: () => { const ov = overScale(st); return ov > 0 ? 1 / ov * (window.devicePixelRatio || 1) : 1; },
      get imageWidth() { return st.sources[st.rowIdx]?.width || st.viewer?.state?.textureData?.panoData?.fullWidth || 0; } });
    st.tour = createTour(st, { parseSpec, savePsg, actionsBar, goNode, nodeName });
    st.tour.load();
    loadNodeData(st, { draw: false });
    st.flowApi = makeFlowApi(st);

    // Letture sopra il footer: Az / Ze / FOV / livello di tasselli
    const hud = document.createElement("div");
    hud.className = "psg-hud";   // stile modificabile dal CSS del modello
    hud.style.cssText = "position:absolute;left:50%;bottom:36px;transform:translateX(-50%);z-index:4;"
      + "pointer-events:none;white-space:nowrap;font:12px monospace;color:#fff;text-shadow:0 0 3px #000,0 0 3px #000;";
    host.appendChild(hud);
    st.hudEl = hud;

    buildViewer(st).then(() => applySavedPlan(st)).catch((e) => console.warn("[PSG] pianta:", e));

    // Strumenti (disegno, punti, posa di un collegamento): col mouse il tasto SINISTRO posa soltanto
    // (non arriva a PSV, quindi non ruota) e il DESTRO trascinato ruota (PSV lo fa già); col tocco
    // resta il click di PSV (tocco = posa, trascinamento = ruota).
    st.toScreen = (x, y) => {
      const v = st.viewer;
      try { return v.dataHelper.sphericalCoordsToViewerCoords(v.dataHelper.textureCoordsToSphericalCoords({ textureX: x, textureY: y })); }
      catch { return null; }
    };
    st.onToolChange = () => syncTool(st);
    st.toggleTip = () => psgToggleTip(st);
    installToolInput(st, signal);
    document.addEventListener("keydown", (e) => {
      const viewer = st.viewer;
      if (!viewer) return;
      if (e.target?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (!host.matches(":hover") && !host.contains(document.activeElement)) return;
      if (st.anno?.drawing && st.anno.onKey(e)) { e.preventDefault(); return; }
      if (e.key === "Escape" && st.tour?.placing) { e.preventDefault(); st.tour.cancelPlace(); return; }
      if (e.key === "Escape" && st.pick) { e.preventDefault(); setPickMode(st, false); return; }
      if (!st.pick || e.code !== "Space") return;
      e.preventDefault();
      const p = viewer.getPosition();
      let tex = {};
      try { tex = viewer.dataHelper.sphericalCoordsToTextureCoords(p); } catch {}
      addPoint(st, p.yaw, p.pitch, tex.textureX, tex.textureY);
    }, { signal });

    // flow dell'oggetto (senza await: il panorama non aspetta la lettura dei flow dal server)
    psgLoadFlows(st, object, signal).catch((e) => console.warn("[PSG] flow:", e));
  },

  getLeftMenu({ object, bodyEl }) {
    return {
      title: object?.obj_name || t("app.psg.object.@"),
      items: [
        { id: "psg-home", label: t("app.psg.home"), onClick: () => psgGoHome(bodyEl?.[STATE_KEY]) },
      ],
    };
  },

  getRightMenu({ bodyEl }) {
    const st = () => bodyEl?.[STATE_KEY];
    return {
      title: "☰",
      items: [
        { id: "psg-filters", label: t("app.psg.filters_title"), onClick: () => st() && toggleWindow(st(), "filters") },
        { id: "psg-views", label: t("app.psg.views.title"), onClick: () => st() && toggleWindow(st(), "views") },
        { id: "psg-start-save", label: t("app.psg.start_save"), onClick: () => st() && saveStartView(st()), minLevel: 30 },
        { id: "psg-points", label: t("app.psg.points.title"), onClick: () => st() && toggleWindow(st(), "points") },
        { id: "psg-anno", label: t("app.psg.anno.title"), onClick: () => st() && toggleWindow(st(), "annotations") },
        { id: "psg-tour", label: t("app.psg.tour.title"), onClick: () => st() && toggleWindow(st(), "tour") },
      ],
    };
  },

  getToolbar({ bodyEl }) {
    const st = () => bodyEl?.[STATE_KEY];
    const btn = (id, icon, label, fn) => ({
      type: "button", id, iconClass: `bi ${icon}`, className: "icon-only",
      title: t(label), attrs: { "aria-label": t(label) }, onClick: fn,
    });
    return {
      items: [
        btn("btnPsgHome", "bi-house", "app.psg.home", () => psgGoHome(st())),
        btn("btnPsgZoomIn", "bi-zoom-in", "app.psg.tb.zoom_in", () => st()?.viewer?.zoomIn(5)),
        btn("btnPsgZoomOut", "bi-zoom-out", "app.psg.tb.zoom_out", () => st()?.viewer?.zoomOut(5)),
        btn("btnPsgFull", "bi-arrows-fullscreen", "app.psg.tb.fullscreen", () => st()?.viewer?.toggleFullscreen()),
        btn("btnPsgInfo", "bi-info-circle", "app.psg.tb.info", () => st() && toggleDescription(st())),
        { type: "spacer", width: 6 },
        btn("btnPsgPick", "bi-crosshair", "app.psg.tb.pick", () => st() && setPickMode(st(), !st().pick)),
        {
          type: "dropdown", id: "btnPsgAnno", iconClass: "bi bi-pencil-square", className: "icon-only",
          title: t("app.psg.tb.annotate"),
          items: [
            ...Object.entries(ANNO_SHAPES).map(([kind, s]) => ({
              iconClass: `bi ${s.icon}`, label: t(s.label), onClick: () => st()?.anno?.startDraw(kind),
            })),
            { type: "divider" },
            { iconClass: "bi bi-stop-circle", label: t("app.psg.anno.stop"), onClick: () => st()?.anno?.stopDraw() },
          ],
        },
        { type: "spacer", width: 6 },
        btn("btnPsgFilters", "bi-sliders", "app.psg.filters_title", () => st() && toggleWindow(st(), "filters")),
        btn("btnPsgViews", "bi-bookmark", "app.psg.views.title", () => st() && toggleWindow(st(), "views")),
        btn("btnPsgPoints", "bi-list-ol", "app.psg.points.title", () => st() && toggleWindow(st(), "points")),
        btn("btnPsgAnnoWin", "bi-chat-square-text", "app.psg.anno.title", () => st() && toggleWindow(st(), "annotations")),
        btn("btnPsgTour", "bi-signpost-split", "app.psg.tour.title", () => st() && toggleWindow(st(), "tour")),
        { ...btn("btnPsgPlanEd", "bi-map", "app.psg.pe.title", () => st() && psgOpenPlanEditor(st())), minLevel: 30 },
      ],
    };
  },

  destroy() {
    for (const bodyEl of Array.from(ACTIVE_BODIES)) destroyBodyInstance(bodyEl);
  },
};

// -------------------------------
// HELPERS
// -------------------------------

function destroyBodyInstance(bodyEl) {
  const st = bodyEl?.[STATE_KEY];
  if (!st) return;
  st.stopped = true;
  try { st.viewer?.destroy(); } catch (e) { console.warn("[PSG] destroy:", e); }
  st.viewer = null;
  st.host?.remove();
  st.rpanel?.remove();
  bodyEl.style.position = st.prevBodyStyle?.position ?? "";
  bodyEl.style.overflow = st.prevBodyStyle?.overflow ?? "";
  delete bodyEl[STATE_KEY];
  ACTIVE_BODIES.delete(bodyEl);
}

function showHud(st) {
  const v = st?.viewer;
  if (!v || !st.hudEl) return;
  const p = v.getPosition();
  const lvl = v.adapter?.state?.tileConfig?.level;
  const d = (x) => x.toFixed(2).padStart(6, "0") + "°";
  const s = `Az ${d(az360(p.yaw))}   Ze ${d(90 - p.pitch / DEG)}   FOV ${d(v.state.vFov)}`
    + (Number.isInteger(lvl) ? `   ${t("app.psg.hud_level")} ${lvl}` : "");
  if (!st.hudText) {
    st.hudText = document.createElement("span");
    st.hudDot = document.createElement("span");
    st.hudDot.textContent = " ●";
    st.hudDot.style.cssText = "color:#ef4444;display:none";
    st.hudEl.append(st.hudText, st.hudDot);
  }
  if (s !== st.hudText.textContent) st.hudText.textContent = s;
  // Oltre 1:1 (pixel dello schermo più fitti dei pixel dell'immagine: si sgrana): puntino rosso discreto
  const over = overScale(st) > 1.0;
  if (over !== st.hudOver) { st.hudOver = over; st.hudDot.style.display = over ? "" : "none"; }
}

/** Pixel fisici dello schermo per pixel dell'immagine al centro della vista (>1 = oltre 1:1). */
function overScale(st) {
  const v = st.viewer;
  const W = st.sources[st.rowIdx]?.width || v.state.textureData?.panoData?.fullWidth;
  const h = v.state.size?.height;
  if (!W || !h || !v.state.vFov) return 0;
  const screenPxPerDeg = (h * (window.devicePixelRatio || 1)) / v.state.vFov;
  return screenPxPerDeg / (W / 360);
}

function psgGoHome(st) {
  if (!st?.viewer) return;
  st.viewer.animate({ yaw: st.start.yaw * DEG, pitch: st.start.pitch * DEG, zoom: st.start.zoom, speed: "4rpm" });
}

/** Scrive nel mod_spec del modello il blocco psg aggiornato (pulsante solo dal livello autore). */
async function savePsg(st, patch, okMsg, row = st.models[st.rowIdx]) {
  if (!row?.mod_id) return false;
  const spec = parseSpec(row);
  const next = { ...spec, psg: { ...(spec.psg || {}), ...patch } };
  st.cmdUI?.update?.({ status: t("app.psg.saving") });
  try {
    const res = await fetch("api/mod_spec_tool.php", {
      method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
      body: JSON.stringify({ action: "save", mod_id: row.mod_id, mod_spec: next }),
    });
    const data = await res.json().catch(() => null);
    if (data?.ok) { row.mod_spec = next; st.cmdUI?.update?.({ status: okMsg }); return true; }
    st.cmdUI?.update?.({ status: t("app.psg.save_error", { msg: data?.error || `HTTP ${res.status}` }) });
  } catch {
    st.cmdUI?.update?.({ status: t("errors.network") });
  }
  return false;
}

function actionsBar(st, dirty, onSave) {
  if (panelLevel(st.bodyEl) >= 30) {
    const bar = el("div", "oly-actions");
    const b = el("button", "tjs-rpanel-addbar-btn");
    b.type = "button";
    b.innerHTML = `<i class="bi bi-cloud-upload" aria-hidden="true"></i> `;
    b.appendChild(document.createTextNode(t("app.psg.save")));
    b.addEventListener("click", onSave);
    bar.appendChild(b);
    if (dirty) bar.appendChild(el("span", "oly-hint", t("app.psg.unsaved")));
    return bar;
  }
  return dirty ? el("p", "oly-hint", t("app.psg.memory_only")) : null;
}

/** Avviso "Modifiche non salvate" aggiunto senza ridisegnare la finestra (cursori in trascinamento). */
function markUnsaved(box) {
  if (!box || box.querySelector(".oly-hint")) return;
  const bar = box.querySelector(".oly-actions");
  if (bar) bar.appendChild(el("span", "oly-hint", t("app.psg.unsaved")));
  else box.appendChild(el("p", "oly-hint", t("app.psg.memory_only")));
}

// ── Filtri ──────────────────────────────────────────────────────────────────

function applyFilters(st) {
  const canvas = st?.host?.querySelector("canvas");
  if (!canvas) return;
  canvas.style.filter = PSG_FILTERS
    .filter((f) => st.filters[f.key] !== f.def)
    .map((f) => f.css(st.filters[f.key])).join(" ");
}

function renderFilters(st) {
  const w = st.win.filters;
  if (!w?.visible) return;
  const form = el("form", "oly-form");
  form.addEventListener("submit", (e) => e.preventDefault());
  for (const f of PSG_FILTERS) {
    const id = `psgF_${st.uid}_${f.key}`;
    const lbl = el("label", "d-flex justify-content-between");
    lbl.htmlFor = id;
    const out = el("output", "", String(st.filters[f.key]));
    lbl.append(el("span", "", t(f.label)), out);
    const inp = el("input");
    Object.assign(inp, { type: "range", id, min: f.min, max: f.max, step: 1, value: st.filters[f.key] });
    inp.style.width = "100%";
    inp.addEventListener("input", () => {
      st.filters[f.key] = Number(inp.value);
      out.textContent = inp.value;
      if (!st.filtersDirty) { st.filtersDirty = true; markUnsaved(saveBox); }
      applyFilters(st);
    });
    form.append(lbl, inp);
  }
  const bar = el("div", "oly-actions");
  bar.appendChild(iconBtn("bi-arrow-counterclockwise", t("app.psg.reset"), () => {
    for (const f of PSG_FILTERS) st.filters[f.key] = f.def;
    st.filtersDirty = true;
    applyFilters(st); renderFilters(st);
  }));
  const nodes = [form, bar];
  const saveBox = el("div");
  // salvati in psg.filters (solo i valori diversi dal neutro), dal livello autore
  const save = actionsBar(st, st.filtersDirty, async () => {
    const out = {};
    for (const f of PSG_FILTERS) if (st.filters[f.key] !== f.def) out[f.key] = st.filters[f.key];
    if (await savePsg(st, { filters: out }, t("app.psg.filters_saved"))) st.filtersDirty = false;
    renderFilters(st);
  });
  if (save) saveBox.appendChild(save);
  nodes.push(saveBox);
  w.list.replaceChildren(...nodes);
}

// ── Viste ───────────────────────────────────────────────────────────────────

function currentView(st, name) {
  const p = st.viewer.getPosition();
  return { name, yaw: r2(p.yaw / DEG), pitch: r2(p.pitch / DEG), zoom: r2(st.viewer.getZoomLevel()) };
}

function goToView(st, v) {
  st.viewer?.animate({ yaw: (Number(v.yaw) || 0) * DEG, pitch: (Number(v.pitch) || 0) * DEG,
    zoom: Number.isFinite(Number(v.zoom)) ? Number(v.zoom) : 50, speed: "4rpm" });
  st.cmdUI?.update?.({ status: t("app.psg.views.went", { name: v.name }) });
}

function renderViews(st) {
  const w = st.win.views;
  if (!w?.visible) return;
  const id = `psgV_${st.uid}`;
  const form = el("form", "oly-form");
  const lbl = el("label", "", t("app.psg.views.name")); lbl.htmlFor = id;
  const row = el("div", "oly-form-row");
  const inp = el("input"); inp.type = "text"; inp.id = id; inp.required = true; inp.autocomplete = "off";
  const add = el("button", "tjs-rpanel-addbar-btn"); add.type = "submit";
  add.innerHTML = `<i class="bi bi-plus-lg" aria-hidden="true"></i>&nbsp;${te("app.psg.views.add")}`;
  row.append(inp, add);
  form.append(lbl, row);
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = inp.value.trim();
    if (!name || !st.viewer) return;
    const v = currentView(st, name);
    const i = st.views.findIndex((x) => x.name === name);
    if (i >= 0) st.views[i] = v; else st.views.push(v);
    st.viewsDirty = true;
    renderViews(st);
  });
  const list = el("ul", "oly-results");
  list.setAttribute("aria-label", t("app.psg.views.title"));
  if (!st.views.length) list.appendChild(el("li", "oly-empty", t("app.psg.views.empty")));
  st.views.forEach((v, i) => {
    const li = el("li", "oly-view-row");
    const go = el("button", "oly-result"); go.type = "button";
    go.append(el("span", "oly-result-name", v.name));
    go.addEventListener("click", () => goToView(st, v));
    li.append(go,
      iconBtn("bi-house-check", t("app.psg.views.as_start", { name: v.name }), () => {
        st.start = { yaw: Number(v.yaw) || 0, pitch: Number(v.pitch) || 0, zoom: Number(v.zoom) };
        st.startDirty = true; st.viewsDirty = true; renderViews(st);
        st.cmdUI?.update?.({ status: t("app.psg.views.start_set", { name: v.name }) });
      }),
      iconBtn("bi-x-lg", t("app.psg.views.remove", { name: v.name }), () => {
        st.views.splice(i, 1); st.viewsDirty = true; renderViews(st);
      }));
    list.appendChild(li);
  });
  const nodes = [form, list];
  if (panelLevel(st.bodyEl) >= 30) {
    const sb = el("div", "oly-actions");
    const b = el("button", "tjs-rpanel-addbar-btn"); b.type = "button";
    b.innerHTML = `<i class="bi bi-house-down" aria-hidden="true"></i> `;
    b.appendChild(document.createTextNode(t("app.psg.start_save")));
    b.title = t("app.psg.start_save_hint");
    b.addEventListener("click", () => saveStartView(st));
    const s0 = startToSave(st);
    sb.append(b, el("span", "oly-hint", `Az ${s0.az}° · Ze ${s0.ze}° · FOV ${s0.fov}°`));
    nodes.push(sb);
  }
  const bar = actionsBar(st, st.viewsDirty, async () => {
    const patch = { views: st.views.map((v) => ({ ...v })) };
    if (st.startDirty) patch.start = startToSave(st);
    if (await savePsg(st, patch, t("app.psg.views.saved", { n: st.views.length }))) {
      st.viewsDirty = false; st.startDirty = false;
    }
    renderViews(st);
  });
  if (bar) nodes.push(bar);
  w.list.replaceChildren(...nodes);
}

// ── Punti (modalità di individuazione) ──────────────────────────────────────

function setPickMode(st, on) {
  st.pick = !!on;
  if (st.pick) {
    if (st.anno?.drawing) st.anno.stopDraw();
    st.tour?.cancelPlace?.();
    if (!st.win.points?.visible) setWindowVisible(st, "points", true);
    if (!st.crossEl && st.host) {
      const c = document.createElement("div");
      c.className = "psg-cross";
      c.setAttribute("aria-hidden", "true");
      c.style.cssText = "position:absolute;left:50%;top:50%;width:32px;height:32px;margin:-16px 0 0 -16px;"
        + "pointer-events:none;z-index:4;opacity:.85;";
      c.innerHTML = MARKER_SVG.replace('width="24" height="24"', 'width="32" height="32"');
      st.host.appendChild(c);
      st.crossEl = c;
    }
    st.cmdUI?.update?.({ status: t("app.psg.points.pick_on") });
  } else {
    st.crossEl?.remove();
    st.crossEl = null;
  }
  st.onToolChange?.();
  const b = st.toolbarRoot?.querySelector?.("#btnPsgPick");
  if (b) { b.classList.toggle("active", st.pick); b.setAttribute("aria-pressed", String(st.pick)); }
  renderPoints(st);
}

function addPoint(st, yaw, pitch, x, y) {
  const n = st.points.reduce((m, p) => Math.max(m, Number(String(p.id).replace(/\D/g, "")) || 0), 0) + 1;
  const p = {
    id: `P${n}`, name: `P${n}`,
    az: r4(az360(yaw)),
    ze: r4(90 - pitch / DEG),
    ...(Number.isFinite(x) ? { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 } : {}),
  };
  st.points.push(p);
  st.pointsDirty = true;
  drawPoints(st);
  renderPoints(st);
  st.emit?.("pick", { ...p, node: nodeInfo(st, st.rowIdx) });
  st.cmdUI?.update?.({ status: t("app.psg.points.added", { name: p.name, az: p.az.toFixed(4), ze: p.ze.toFixed(4) }) });
}

function pointPos(p) {
  return { yaw: Number(p.az) * DEG, pitch: (90 - Number(p.ze)) * DEG };
}

function drawPoints(st) {
  const m = st.markers;
  if (!m) return;
  for (const mk of m.getMarkers?.() ?? []) if (String(mk.id).startsWith("psgpt_")) m.removeMarker(mk.id, false);
  for (const p of st.points) {
    m.addMarker({ id: `psgpt_${p.id}`, className: "psg-point", position: pointPos(p), html: MARKER_SVG,
      size: { width: 24, height: 24 }, anchor: "center center",
      tooltip: { content: `${esc(p.name)}<br>Az ${Number(p.az).toFixed(4)}° · Ze ${Number(p.ze).toFixed(4)}°`, trigger: "hover" } }, false);
  }
  m.renderMarkers?.();
}

function renderPoints(st) {
  const w = st.win.points;
  if (!w?.visible) return;
  const head = el("div", "oly-actions");
  const toggle = el("button", "tjs-rpanel-addbar-btn" + (st.pick ? " active" : ""));
  toggle.type = "button";
  toggle.setAttribute("aria-pressed", String(st.pick));
  toggle.innerHTML = `<i class="bi bi-crosshair" aria-hidden="true"></i> `;
  toggle.appendChild(document.createTextNode(t(st.pick ? "app.psg.points.pick_stop" : "app.psg.points.pick_start")));
  toggle.addEventListener("click", () => setPickMode(st, !st.pick));
  head.appendChild(toggle);
  head.appendChild(el("span", "oly-hint", t("app.psg.points.hint")));

  const list = el("ul", "oly-results");
  list.setAttribute("aria-label", t("app.psg.points.title"));
  if (!st.points.length) list.appendChild(el("li", "oly-empty", t("app.psg.points.empty")));
  st.points.forEach((p, i) => {
    const li = el("li", "oly-view-row");
    const name = el("input");
    Object.assign(name, { type: "text", value: p.name, title: t("app.psg.points.rename") });
    name.setAttribute("aria-label", t("app.psg.points.rename"));
    name.style.cssText = "width:70px;flex:none;background:#1e1e32;border:1px solid #2e2e4a;color:#e6e6f0;font-size:12px;padding:1px 4px;";
    name.addEventListener("change", () => {
      p.name = name.value.trim() || p.id; st.pointsDirty = true; drawPoints(st); renderPoints(st);
    });
    const go = el("button", "oly-result"); go.type = "button";
    go.title = t("app.psg.points.look");
    const dm = depthOfPoint(st, p);
    go.append(el("span", "oly-result-name",
      `Az ${Number(p.az).toFixed(4)}°  Ze ${Number(p.ze).toFixed(4)}°` + (p.x != null ? `  (${p.x}, ${p.y}) px` : "")
      + (dm ? `  d ${dm.distance.toFixed(3)}` + (dm.world ? `  X ${dm.world.x.toFixed(3)} Y ${dm.world.y.toFixed(3)} Z ${dm.world.z.toFixed(3)}` : "") : "")));
    go.style.fontFamily = "monospace";
    go.addEventListener("click", () => st.viewer?.animate({ ...pointPos(p), speed: "4rpm" }));
    if (p.x != null) li.append(name, go, iconBtn("bi-chat-square-text", t("app.psg.points.annotate", { name: p.name }), () => st.anno?.fromPoint(p)));
    else li.append(name, go);
    li.append(iconBtn("bi-x-lg", t("app.psg.points.remove", { name: p.name }), () => {
      st.points.splice(i, 1); st.pointsDirty = true; drawPoints(st); renderPoints(st);
    }));
    list.appendChild(li);
  });

  const nodes = [head, list];
  const bar = el("div", "oly-actions");
  bar.appendChild(iconBtn("bi-clipboard", t("app.psg.points.copy"), async () => {
    const row = (p) => { const d = depthOfPoint(st, p);
      return [p.name, p.az, p.ze, p.x ?? "", p.y ?? "", d ? r4(d.distance) : "", d?.world ? r4(d.world.x) : "", d?.world ? r4(d.world.y) : "", d?.world ? r4(d.world.z) : ""].join("\t"); };
    const tsv = ["name\taz\tze\tx\ty\td\tX\tY\tZ", ...st.points.map(row)].join("\n");
    try { await navigator.clipboard.writeText(tsv); st.cmdUI?.update?.({ status: t("app.psg.points.copied", { n: st.points.length }) }); } catch {}
  }));
  if (st.points.length) bar.appendChild(iconBtn("bi-trash", t("app.psg.points.clear"), () => {
    if (!confirm(t("app.psg.points.clear_confirm"))) return;
    st.points.splice(0); st.pointsDirty = true; drawPoints(st); renderPoints(st);
  }));
  nodes.push(bar);
  const dbar = depthBar(st);
  if (dbar) nodes.push(dbar);
  const save = actionsBar(st, st.pointsDirty, async () => {
    if (await savePsg(st, { points: st.points.map((p) => ({ ...p })) }, t("app.psg.points.saved", { n: st.points.length }))) {
      st.pointsDirty = false;
    }
    renderPoints(st);
  });
  if (save) nodes.push(save);
  w.list.replaceChildren(...nodes);
  syncToolbar(st);
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ── Nodi (modelli dell'oggetto) ─────────────────────────────────────────────

/** Sorgente PSV di un modello: { ok, kind: "dzi"|"img", panorama, resolution, url }. */
async function psgSource(row, signal) {
  if (!row?.mod_abs_url || !String(row.mod_filename || "").trim()) {
    const e = new Error("no url"); e.noUrl = true; throw e;
  }
  const url = new URL(row.mod_abs_url, location.href).href;   // mod_abs_url è relativo al sito
  if (ext(url) === "dzi") {
    const d = await psgLoadDzi(url, signal);
    console.info(`[PSG] ${row.mod_filename}: DZI ${d.info.W}×${d.info.H}, tasselli ${d.info.tile}, ${d.info.levels} livelli`);
    return { ok: true, kind: "dzi", panorama: d.panorama, resolution: d.resolution, url, width: d.info.W };
  }
  return { ok: true, kind: "img", panorama: url, url };
}

/**
 * Vista iniziale: psg.start = { az, ze, fov } (gradi, come le letture del footer), oppure
 * { yaw, pitch, zoom } (formato di PSV). FOV → zoom: lineare fra maxFov 90° e minFov del panorama.
 */
function readStart(psg, minFov = 5) {
  const s0 = psg?.start || {};
  if (Number.isFinite(Number(s0.az)) || Number.isFinite(Number(s0.fov))) {
    const fov = Number(s0.fov);
    const zoom = Number.isFinite(fov) ? Math.min(100, Math.max(0, (90 - fov) / (90 - minFov) * 100)) : 50;
    return { yaw: Number(s0.az) || 0, pitch: 90 - (Number.isFinite(Number(s0.ze)) ? Number(s0.ze) : 90), zoom };
  }
  return { yaw: Number(s0.yaw) || 0, pitch: Number(s0.pitch) || 0, zoom: Number.isFinite(Number(s0.zoom)) ? Number(s0.zoom) : 50 };
}

const minFovOf = (st) => Math.max(0.5, Number(parseSpec(st.models[0]).psg?.minFov) || 5);

/** st.start (yaw, pitch, zoom) → { az, ze, fov } da salvare. */
function startToSave(st) {
  const fov = 90 + (Number(st.start.zoom) / 100) * (minFovOf(st) - 90);
  return { az: r2(((st.start.yaw % 360) + 360) % 360), ze: r2(90 - st.start.pitch), fov: r2(fov) };
}

/** Salva la vista attuale come vista iniziale del panorama (Az, Ze, FOV), dal livello autore. */
async function saveStartView(st) {
  const v = st.viewer;
  if (!v) return;
  const p = v.getPosition();
  st.start = { yaw: p.yaw / DEG, pitch: p.pitch / DEG, zoom: v.getZoomLevel() };
  const s0 = startToSave(st);
  if (await savePsg(st, { start: s0 }, t("app.psg.start_saved", { az: s0.az, ze: s0.ze, fov: s0.fov }))) st.startDirty = false;
  if (st.win.views?.visible) renderViews(st);
}

function nodeName(row) {
  return row?.mod_name || String(row?.mod_filename || "").replace(/\.[^.]+$/, "") || `#${row?.mod_id ?? "?"}`;
}

function nodeInfo(st, i) {
  const row = st.models[i];
  return row ? { index: i, mod_id: row.mod_id, name: nodeName(row) } : null;
}

/** Carica nello stato i dati del nodo corrente (vista iniziale, viste, punti, annotazioni). */
function loadNodeData(st, { draw = true } = {}) {
  const psg = parseSpec(st.models[st.rowIdx]).psg || {};
  st.start = readStart(psg, minFovOf(st));
  st.startDirty = false;
  st.views = (Array.isArray(psg.views) ? psg.views : []).filter((v) => v && typeof v.name === "string");
  st.viewsDirty = false;
  st.points = (Array.isArray(psg.points) ? psg.points : []).filter((p) => p && Number.isFinite(Number(p.az)));
  st.pointsDirty = false;
  st.layerStyles = psg.layerStyles && typeof psg.layerStyles === "object" ? JSON.parse(JSON.stringify(psg.layerStyles)) : {};
  st.anno?.load(psg.annotations, { hiddenLayers: psg.hiddenLayers, allHidden: psg.annotationsHidden });
  if (st.anno) st.anno.state.dirty = false;
  const fl = psg.filters && typeof psg.filters === "object" ? psg.filters : {};
  for (const f of PSG_FILTERS) {
    const v = Number(fl[f.key]);
    st.filters[f.key] = Number.isFinite(v) ? Math.min(f.max, Math.max(f.min, v)) : f.def;
  }
  st.filtersDirty = false;
  applyFilters(st);
  applyNodeCss(st);
  if (draw) drawAll(st);
  for (const key of Object.keys(WINDOW_DEFS)) if (st.win[key]?.visible) WINDOW_DEFS[key].render(st);
}

/** CSS del modello del panorama corrente (mod_spec.css / cssText), rifatto a ogni cambio di nodo. */
function applyNodeCss(st) {
  st.cssCtrl?.abort();
  st.cssCtrl = null;
  const row = st.models[st.rowIdx];
  const spec = parseSpec(row);
  const files = (Array.isArray(spec.css) ? spec.css : spec.css ? [spec.css] : []).map(String);
  const text = (Array.isArray(spec.cssText) ? spec.cssText.join("\n") : String(spec.cssText ?? "")).trim();
  if (text) files.push({ name: "(mod_spec.cssText)", text });
  if (!files.length || !st.host) return;
  st.cssCtrl = new AbortController();
  st.signal?.addEventListener?.("abort", () => st.cssCtrl?.abort(), { once: true });
  const css = applyModelCss({ root: st.host, rootClass: "psg-viewer", baseUrl: modelFolderUrl(row), files, signal: st.cssCtrl.signal });
  css.ready.then((r) => { if (r?.errors?.length) console.warn("[PSG] css:", r.errors); });
}

function drawAll(st) {
  drawNadir(st);
  drawPoints(st);
  st.anno?.draw();
  st.tour?.draw();
}

/** Passa al panorama del modello idx (visita virtuale). Risolve true a panorama caricato. */
/** Direzione nel mondo dello 0° del panorama i (gradi orari): station.heading, poi plan.rotation, poi geo.bearing. */
function nodeHeading(st, i) {
  const p = parseSpec(st.models[i]).psg || {};
  for (const v of [p.station?.heading, p.plan?.rotation, p.geo?.bearing]) {
    if (v != null && v !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return null;
}

/**
 * Visita: vista d'arrivo che conserva la direzione nel mondo, l'inclinazione e lo zoom della vista attuale
 * (sembra un passo avanti). null se psg.tour.keepView === false nel primo modello o se uno dei due panorami
 * non ha orientamento: allora vale la vista iniziale del nodo.
 */
function keptView(st, idx) {
  if (parseSpec(st.models[0]).psg?.tour?.keepView === false) return null;
  const h0 = nodeHeading(st, st.rowIdx), h1 = nodeHeading(st, idx);
  if (h0 == null || h1 == null) return null;
  const p = st.viewer.getPosition();
  return { yaw: (((p.yaw / DEG + h0 - h1) % 360) + 360) % 360, pitch: p.pitch / DEG, zoom: st.viewer.getZoomLevel() };
}

async function goNode(st, idx) {
  if (!st?.viewer || idx === st.rowIdx || idx < 0 || idx >= st.models.length) return false;
  const src = st.sources[idx];
  if (!src?.ok) { st.cmdUI?.update?.({ status: t("app.psg.tour.unusable_node", { name: nodeName(st.models[idx]) }) }); return false; }
  if ((st.viewsDirty || st.pointsDirty || st.filtersDirty || st.anno?.state.dirty) && !confirm(t("app.psg.tour.unsaved_confirm"))) return false;
  setPickMode(st, false);
  st.anno?.stopDraw();
  const from = nodeInfo(st, st.rowIdx);
  const start = keptView(st, idx) || readStart(parseSpec(st.models[idx]).psg, minFovOf(st));
  st.cmdUI?.update?.({ status: t("app.psg.tour.going", { name: nodeName(st.models[idx]) }) });
  const psgN = parseSpec(st.models[idx]).psg || {};
  const ok = await st.viewer.setPanorama(src.panorama, {
    ...(st.kind === "img" && psgN.panoData ? { panoData: psgN.panoData } : {}),
    position: { yaw: start.yaw * DEG, pitch: start.pitch * DEG }, zoom: start.zoom, showLoader: true,
    // dissolvenza; con psg.tour.rotate === false la vista non ruota durante il passaggio
    transition: { speed: 1000, effect: "fade", rotation: st.tour?.rotate !== false },
  }).catch((e) => { console.error("[PSG] setPanorama:", e); return false; });
  if (!ok || !st.viewer) return false;
  st.rowIdx = idx;
  loadNodeData(st);
  applyPlan(st);
  st.planEd?.redraw();
  showHud(st);
  st.cmdUI?.update?.({ status: t("app.psg.tour.arrived", { name: nodeName(st.models[idx]) }) });
  st.emit("nodeChange", { node: nodeInfo(st, idx), from });
  return true;
}

// ── API per i nodi dei flow (st.flowApi → ctx.psg in PSG-flow-runner.mjs) ──

function makeFlowApi(st) {
  const view = () => {
    const p = st.viewer.getPosition();
    return { yaw: r4(p.yaw / DEG), pitch: r4(p.pitch / DEG), zoom: r2(st.viewer.getZoomLevel()),
      az: r4(az360(p.yaw)), ze: r4(90 - p.pitch / DEG), fov: r2(st.viewer.state.vFov), hfov: r2(st.viewer.state.hFov) };
  };
  const findNode = (ref) => {
    if (ref == null || ref === "") return -1;
    const s = String(ref).trim().toLowerCase();
    let i = st.models.findIndex((m) => String(m.mod_id) === s);
    if (i < 0) i = st.models.findIndex((m) => nodeName(m).toLowerCase() === s);
    if (i < 0 && /^\d+$/.test(s) && Number(s) < st.models.length && !st.models.some((m) => String(m.mod_id) === s)) i = Number(s);
    return i;
  };
  return {
    getView: view,
    async setView({ yaw, pitch, az, ze, zoom } = {}, animate = true) {
      const cur = view();
      const y = Number.isFinite(Number(az)) ? Number(az) : Number.isFinite(Number(yaw)) ? Number(yaw) : cur.yaw;
      const pi = Number.isFinite(Number(ze)) ? 90 - Number(ze) : Number.isFinite(Number(pitch)) ? Number(pitch) : cur.pitch;
      const z = Number.isFinite(Number(zoom)) ? Number(zoom) : cur.zoom;
      if (!animate) { st.viewer.rotate({ yaw: y * DEG, pitch: pi * DEG }); st.viewer.zoom(z); return; }
      await st.viewer.animate({ yaw: y * DEG, pitch: pi * DEG, zoom: z, speed: "4rpm" });
    },
    async goToView(name) {
      const v = st.views.find((x) => x.name.toLowerCase() === String(name ?? "").trim().toLowerCase());
      if (!v) return false;
      await st.viewer.animate({ yaw: (Number(v.yaw) || 0) * DEG, pitch: (Number(v.pitch) || 0) * DEG, zoom: Number(v.zoom) || 50, speed: "4rpm" });
      return true;
    },
    listViews: () => st.views.map((v) => ({ ...v })),
    listPoints(ref) {
      // panorama corrente: i punti in memoria (anche non salvati); un altro panorama: quelli salvati
      const i = ref == null || ref === "" ? st.rowIdx : findNode(ref);
      if (i < 0) return null;
      if (i === st.rowIdx) return st.points.map((p) => ({ ...p }));
      const pts = parseSpec(st.models[i]).psg?.points;
      return Array.isArray(pts) ? pts.map((p) => ({ ...p })) : [];
    },
    listAnnotations: (layer) => st.anno.list(layer),
    addAnnotation: (a) => st.anno.add(a),
    removeAnnotation: (id) => st.anno.remove(id),
    showAnnotations: (layer, on) => st.anno.setLayerVisible(layer, on),
    focusAnnotation: (id) => st.anno.focusId(id),
    tourNodes: () => st.models.map((_, i) => ({ ...nodeInfo(st, i), usable: !!st.sources[i]?.ok })),
    tourCurrent: () => nodeInfo(st, st.rowIdx),
    async tourGo(ref) { const i = findNode(ref); if (i < 0) return false; if (i === st.rowIdx) return true; return goNode(st, i); },
    setArrows: (on) => st.tour?.setArrows(on),
    planImage: (cfg) => { st.planFromFlow = true; return setPlanImage(st, { ...cfg, positions: Array.isArray(cfg.positions) ? cfg.positions : savedPositions(st, "image") }); },
    planGeo: (cfg) => { st.planFromFlow = true; return setPlanGeo(st, { ...cfg, positions: Array.isArray(cfg.positions) ? cfg.positions : savedPositions(st, "geo") }); },
    planHide: () => { st.planFromFlow = true; st.plan = null; applyPlan(st); },
    savedGeoPositions: () => savedPositions(st, "geo"),
    // mappa delle distanze (adattatore PSG di Tools/Survey/Depth Point e Depth Scale)
    async depthPoint({ point, label, target, url, scale } = {}) {
      const i = target == null || target === "" ? st.rowIdx : findNode(target);
      if (i < 0) return { found: false };
      const cfg = depthCfg(st, i);
      const map = await depthMapOf(st, i, url ? depthUrl(st, i, url) : null);
      const p = depthPointRef(st, i, point, label);
      const r = depthMeasure(st, i, map, p, scale ?? cfg?.scale ?? 1);
      return r ? { found: true, point: r.world || r.local, local: r.local, distance: r.distance, raw: r.raw } : { found: false };
    },
    async depthScale({ pointA, pointB, labelA, labelB, known, target, apply } = {}) {
      const i = target == null || target === "" ? st.rowIdx : findNode(target);
      if (i < 0 || !(known > 0)) return { found: false };
      const map = await depthMapOf(st, i);
      const a = depthMeasure(st, i, map, depthPointRef(st, i, pointA, labelA), 1);
      const b = depthMeasure(st, i, map, depthPointRef(st, i, pointB, labelB), 1);
      if (!a || !b) return { found: false };
      const rawLength = Math.hypot(a.local.x - b.local.x, a.local.y - b.local.y, a.local.z - b.local.z);
      if (!(rawLength > 1e-9)) return { found: false };
      const scale = known / rawLength;
      if (apply) {
        const spec = parseSpec(st.models[i]).psg || {};
        await savePsg(st, { depth: { ...(spec.depth || {}), scale } }, t("app.psg.depth.calibrated", { scale: r4(scale) }), st.models[i]);
        if (i === st.rowIdx && st.win.points?.visible) renderPoints(st);
      }
      return { found: true, scale, rawLength };
    },
    // stazione del panorama (teodoliti virtuali): psg.station = {x, y, z, R, heading, tilt, tiltDir}
    getStation(ref) {
      const i = ref == null || ref === "" ? st.rowIdx : findNode(ref);
      if (i < 0) return null;
      const s0 = parseSpec(st.models[i]).psg?.station;
      return s0 && Array.isArray(s0.R) ? { ...s0, node: nodeInfo(st, i) } : null;
    },
    async saveStation(station) {
      if (!station || !Array.isArray(station.R) || ![station.x, station.y, station.z].every((v) => Number.isFinite(Number(v)))) {
        throw new Error("station must be {x, y, z, R} (from Survey Resection 3D)");
      }
      const keep = ["x", "y", "z", "R", "heading", "tilt", "tiltDir"];
      const s1 = Object.fromEntries(keep.filter((k) => station[k] != null).map((k) => [k, station[k]]));
      return savePsg(st, { station: s1 }, t("app.psg.station_saved"));
    },
    get node() { return nodeInfo(st, st.rowIdx); },
  };
}

// ── Strumenti: tasti del mouse, cursore, aiuto ──────────────────────────────

const TOOL_CURSOR = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><g stroke="#000" stroke-width="3"><path d="M16 2v10M16 20v10M2 16h10M20 16h10"/></g><g stroke="#fff" stroke-width="1.4"><path d="M16 2v10M16 20v10M2 16h10M20 16h10"/></g><circle cx="16" cy="16" r="1.6" fill="#f43f5e"/></svg>')}") 16 16, crosshair`;

function toolActive(st) {
  return !!(st.anno?.drawing || st.pick || st.tour?.placing);
}

/** Posa con lo strumento attivo: collegamento della visita, poi annotazione, poi punto. */
function toolDispatch(st, data, sx, sy) {
  if (st.tour?.onClick(data.yaw, data.pitch)) return true;
  if (st.anno?.onClick(data.textureX, data.textureY, sx, sy)) return true;
  if (st.pick) { addPoint(st, data.yaw, data.pitch, data.textureX, data.textureY); return true; }
  return false;
}

/** Coordinate (sfera e immagine) del punto dello schermo sotto il mouse. */
function screenData(st, e) {
  const v = st.viewer;
  if (!v) return null;
  const r = v.container.getBoundingClientRect();
  const sx = e.clientX - r.left, sy = e.clientY - r.top;
  try {
    const v3 = v.dataHelper.viewerCoordsToVector3({ x: sx, y: sy });
    if (!v3) return null;
    const sph = v.dataHelper.vector3ToSphericalCoords(v3);
    let tex = {};
    try { tex = v.dataHelper.sphericalCoordsToTextureCoords(sph); } catch {}
    return { data: { yaw: sph.yaw, pitch: sph.pitch, textureX: tex.textureX, textureY: tex.textureY }, sx, sy };
  } catch { return null; }
}

function installToolInput(st, signal) {
  const host = st.host;
  let raf = 0, last = null;
  // tasto sinistro: fermato in cattura prima del contenitore di PSV
  host.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || !toolActive(st) || e.target.closest?.(".tjs-rpanel, .psg-plan-editor")) return;
    e.stopPropagation(); e.preventDefault();
    st._lmbDown = true;
    if (st.anno?.isFreehand()) { const h = screenData(st, e); st._free = !!st.anno.freeStart(h?.data.textureX, h?.data.textureY); }
  }, { capture: true, signal });
  host.addEventListener("mouseup", (e) => {
    if (e.button !== 0 || !st._lmbDown) return;
    st._lmbDown = false;
    if (!toolActive(st)) return;
    e.stopPropagation();
    if (st._free) { st._free = false; st.anno.freeEnd(); updateTip(st, e); return; }
    const h = screenData(st, e);
    if (h && Number.isFinite(h.data.yaw)) toolDispatch(st, h.data, h.sx, h.sy);
    updateTip(st, e);
  }, { capture: true, signal });
  // tasto destro senza trascinamento = chiude poligono/linea (trascinato ruota, come sempre)
  let rmb = null;
  host.addEventListener("mousedown", (e) => { if (e.button === 2) rmb = { x: e.clientX, y: e.clientY }; }, { capture: true, signal });
  host.addEventListener("mouseup", (e) => {
    if (e.button !== 2 || !rmb) return;
    const still = Math.hypot(e.clientX - rmb.x, e.clientY - rmb.y) < 4;
    rmb = null;
    if (still && st.anno?.drawing && st.anno.onDblClick()) { syncTool(st); updateTip(st, e); }
  }, { capture: true, signal });
  host.addEventListener("dblclick", (e) => { if (toolActive(st)) { e.stopPropagation(); st.anno?.onDblClick(); syncTool(st); } }, { capture: true, signal });
  host.addEventListener("contextmenu", (e) => { if (toolActive(st)) e.preventDefault(); }, { signal });
  // tracciamento in tempo reale: al massimo una volta per fotogramma
  host.addEventListener("mousemove", (e) => {
    if (!toolActive(st)) return;
    if (st._free) { const h = screenData(st, e); st.anno.freeMove(h?.data.textureX, h?.data.textureY); }
    last = e;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!last || !toolActive(st)) return;
      if (st.anno?.drawing) {
        const h = screenData(st, last);
        st.anno.onHover(h?.data.textureX, h?.data.textureY, h?.sx, h?.sy);
      }
      updateTip(st, last);
    });
  }, { signal });
  host.addEventListener("mouseleave", () => { if (st.tipEl) st.tipEl.style.display = "none"; st.anno?.onHover(NaN); }, { signal });
}

/** Cursore, hint del footer e aiuto accanto al cursore secondo lo strumento attivo. */
function syncTool(st) {
  const on = toolActive(st);
  // PSV scrive il cursore ("move") sul suo contenitore: si cambia con setCursor
  try { st.viewer?.setCursor(on ? TOOL_CURSOR : null); } catch {}
  st.cmdUI?.update?.({ hints: t(on ? "app.psg.tip.hints_tool" : "app.psg.hints") });
  if (!on && st.tipEl) st.tipEl.style.display = "none";
  if (on && st.win.points?.visible) renderPoints(st);
}

function tipOn() {
  try { return localStorage.getItem("psg.tip") !== "0"; } catch { return true; }
}

function updateTip(st, e) {
  if (!tipOn() || !toolActive(st)) { if (st.tipEl) st.tipEl.style.display = "none"; return; }
  if (!st.tipEl) {
    const d = document.createElement("div");
    d.className = "psg-tip";
    d.setAttribute("aria-hidden", "true");
    d.style.cssText = "position:absolute;z-index:6;pointer-events:none;white-space:nowrap;font:11px system-ui,sans-serif;"
      + "color:#fff;background:rgba(0,0,0,.55);padding:2px 6px;border-radius:3px;";
    st.host.appendChild(d);
    st.tipEl = d;
  }
  const text = st.anno?.drawing ? st.anno.tipText()
    : st.tour?.placing ? t("app.psg.tip.place") : t("app.psg.tip.pick");
  const r = st.host.getBoundingClientRect();
  st.tipEl.textContent = text;
  st.tipEl.style.display = "";
  st.tipEl.style.left = `${e.clientX - r.left + 18}px`;
  st.tipEl.style.top = `${e.clientY - r.top + 18}px`;
}

export function psgToggleTip(st) {
  try { localStorage.setItem("psg.tip", tipOn() ? "0" : "1"); } catch {}
  if (!tipOn() && st?.tipEl) st.tipEl.style.display = "none";
  return tipOn();
}

// ── Opzioni del panorama: hover scale, nadir, descrizione (2026-12-08) ─────

/** psg.hoverScale: true (×2), numero (fattore) o false/assente (spento). */
function hoverScaleOf(psg) {
  const h = psg?.hoverScale;
  if (h === true) return { amount: 2, duration: 100 };
  if (Number.isFinite(Number(h)) && Number(h) > 1) return { amount: Number(h), duration: 100 };
  return null;
}

/**
 * psg.nadir = { image, size }: immagine al posto del treppiede, un imageLayer centrato in basso.
 * image: nome di file nella cartella del modello; size: diametro in gradi (predefinito 30).
 */
function drawNadir(st) {
  const m = st.markers;
  if (!m) return;
  try { m.removeMarker("psgnadir", false); } catch {}
  const row = st.models[st.rowIdx];
  const nad = parseSpec(row).psg?.nadir;
  if (!nad?.image) return;
  const name = String(nad.image);
  if (/^[a-z]+:|^\/|\.\./i.test(name)) { console.warn("[PSG] nadir: solo un file della cartella del modello", name); return; }
  const url = new URL(name, new URL(modelFolderUrl(row), location.href)).href;
  const r = Math.min(80, Math.max(2, Number(nad.size) || 30)) / 2;
  const pitch = (-90 + r) * DEG, rot = (Number(nad.rotation) || 0) * DEG;
  // quattro angoli in senso orario, attorno al nadir
  const corners = [315, 45, 135, 225].map((a) => ({ yaw: a * DEG + rot, pitch }));
  try {
    m.addMarker({ id: "psgnadir", className: "psg-nadir", imageLayer: url, position: corners }, false);
  } catch (e) { console.warn("[PSG] nadir:", e); }
  m.renderMarkers?.();
}

/** HTML ammesso nella descrizione: pochi tag, link http(s), immagini della stessa origine. */
function cleanHtml(html) {
  const ALLOWED = new Set(["P", "BR", "B", "STRONG", "I", "EM", "U", "UL", "OL", "LI", "H3", "H4", "A", "IMG", "BLOCKQUOTE", "SMALL"]);
  const doc = new DOMParser().parseFromString(`<div>${String(html ?? "")}</div>`, "text/html");
  const walk = (node) => {
    for (const ch of [...node.children]) {
      if (!ALLOWED.has(ch.tagName)) { ch.replaceWith(...ch.childNodes); continue; }
      for (const at of [...ch.attributes]) {
        const keep = (ch.tagName === "A" && at.name === "href" && /^https?:/i.test(at.value))
          || (ch.tagName === "IMG" && (at.name === "alt" || (at.name === "src" && !/^[a-z]+:/i.test(at.value) && !at.value.startsWith("//"))));
        if (!keep) ch.removeAttribute(at.name);
      }
      if (ch.tagName === "A") { ch.target = "_blank"; ch.rel = "noopener noreferrer"; }
      walk(ch);
    }
  };
  const root = doc.body.firstElementChild;
  walk(root);
  return root.innerHTML;
}

/** Pulsante Informazioni: pannello laterale di PSV con psg.description, o la descrizione del modello/oggetto. */
function toggleDescription(st) {
  const v = st.viewer;
  if (!v) return;
  if (v.panel.isVisible?.("psg-desc")) { v.panel.hide("psg-desc"); return; }
  const row = st.models[st.rowIdx];
  const d = parseSpec(row).psg?.description;
  const plain = (x) => String(x ?? "").trim();
  let html;
  if (d) {
    html = cleanHtmlNode(st, Array.isArray(d) ? d.join("") : d);
  } else {
    const txt = plain(row?.mod_description) || plain(st.object?.obj_description);
    html = txt ? `<p>${esc(txt).replace(/\n/g, "<br>")}</p>` : `<p>${esc(t("app.psg.info_none"))}</p>`;
  }
  v.panel.show({ id: "psg-desc", content: `<h3>${esc(nodeName(row))}</h3>${html}` });
}

// ── Viewer (creato all'apertura; ricreato una volta se un flow chiede la mappa geografica) ─────

const BLANK_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/**
 * Crea il viewer sul panorama corrente. Plugin: Markers; Map (pianta da immagine, sempre presente e
 * nascosto finché un nodo PSG/Plan/Image non lo configura); Plan (mappa geografica con Leaflet) solo
 * dopo PSG/Plan/Geo, perché i plugin di PSV si dichiarano alla creazione e Plan carica Leaflet.
 */
function buildViewer(st, { position = null } = {}) {
  const psg0 = parseSpec(st.models[0]).psg || {};
  const psgN = parseSpec(st.models[st.rowIdx]).psg || {};
  const src = st.sources[st.rowIdx];
  const start = position || { yaw: st.start.yaw * DEG, pitch: st.start.pitch * DEG, zoom: st.start.zoom };
  const plugins = [
    MarkersPlugin.withConfig({ defaultHoverScale: hoverScaleOf(psg0) }),
    MapPlugin.withConfig({ imageUrl: BLANK_PNG, center: { x: 0, y: 0 }, visibleOnLoad: false, position: "bottom left", size: "240px" }),
  ];
  if (st.PlanPlugin && st.planGeoCfg) plugins.push(st.PlanPlugin.withConfig(st.planGeoCfg));
  // Tocco: un dito ruota, due dita zoom (pinch); rotella senza Ctrl. Nessuna barra di PSV.
  const viewer = new Viewer({
    container: st.host,
    adapter: st.adapter,
    panorama: src.panorama,
    ...(st.kind === "img" && psgN.panoData ? { panoData: psgN.panoData } : {}),   // panorama ritagliato
    plugins,
    defaultYaw: start.yaw,
    defaultPitch: start.pitch,
    defaultZoomLvl: start.zoom,
    minFov: Math.max(0.5, Number(psg0.minFov) || 5),   // PSV: 30° predefinito, la bozza precedente arrivava a 5°
    navbar: false,
    loadingTxt: t("app.psg.loading"),
    mousewheelCtrlKey: false,
    touchmoveTwoFingers: false,
  });
  st.viewer = viewer;
  st.markers = viewer.getPlugin(MarkersPlugin);
  st.mapPlugin = viewer.getPlugin(MapPlugin);
  st.planPlugin = st.PlanPlugin ? viewer.getPlugin(st.PlanPlugin) : null;

  st.markers.addEventListener("select-marker", ({ marker }) => {
    if (st.tour?.onSelectMarker(marker?.id)) return;
    st.anno?.onSelectMarker(marker?.id);
  });
  for (const pl of [st.mapPlugin, st.planPlugin].filter(Boolean)) {
    pl.addEventListener("select-hotspot", ({ hotspotId }) => onPlanHotspot(st, hotspotId));
  }

  let moveTimer = 0;
  const moved = () => {
    showHud(st);
    st.onViewForPlan?.();
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => { if (st.viewer === viewer) st.emit("viewChange", st.flowApi.getView()); }, 300);
  };
  const ready = new Promise((res) => viewer.addEventListener("ready", () => {
    applyFilters(st); drawAll(st); showHud(st); applyPlan(st); res();
  }, { once: true }));
  viewer.addEventListener("position-updated", moved);
  viewer.addEventListener("zoom-updated", moved);
  viewer.addEventListener("panorama-error", (e) => {
    console.error("[PSG]", e?.error ?? e);
    st.cmdUI?.update?.({ status: `${t("app.psg.error")}: ${e?.error?.message ?? ""}` });
  });
  viewer.addEventListener("click", ({ data }) => {
    if (data?.rightclick || !Number.isFinite(data?.yaw)) return;
    const tch = data.originalEvent?.type?.startsWith?.("touch");
    if (!tch && toolActive(st)) return;          // col mouse gli strumenti usano installToolInput
    toolDispatch(st, data, data.viewerX, data.viewerY);
  });
  viewer.addEventListener("dblclick", () => { st.anno?.onDblClick(); });
  return ready;
}

/** Ricrea il viewer conservando panorama, vista e zoom (filtri, marker e annotazioni si ridisegnano). */
async function rebuildViewer(st) {
  const old = st.viewer;
  const pos = old ? { ...old.getPosition(), zoom: old.getZoomLevel() } : null;
  try { old?.destroy(); } catch (e) { console.warn("[PSG] destroy:", e); }
  await buildViewer(st, { position: pos });
}

// ── Pianta e mappa (solo da flow: nodi PSG/Plan/*) ─────────────────────────

/**
 * st.plan = { kind: "image"|"geo", positions: [{ mod_id, x, y, rotation } | { mod_id, lon, lat, bearing }], … }
 * Il panorama corrente è il centro della pianta/mappa; gli altri panorami sono hotspot (clic = vai).
 */
function planNodePos(st) {
  const id = String(st.models[st.rowIdx]?.mod_id ?? "");
  return (st.plan?.positions || []).find((p) => String(p.mod_id) === id) || null;
}

/**
 * Annotazioni puntuali sulla pianta/mappa (opzione "annotations" dei nodi Plan): una direzione dal
 * panorama corrente, perché un'annotazione dà solo l'azimut. Pianta: yaw + distanza in pixel della
 * pianta. Mappa: punto a distanza in metri lungo az + bearing.
 */
function planAnnoSpots(st, geo, pos) {
  const P = st.plan;
  if (!P?.annotations || !st.anno || !pos) return [];
  const W = st.sources[st.rowIdx]?.width || st.viewer?.state?.textureData?.panoData?.fullWidth;
  if (!W) return [];
  const d = Number(P.annoDistance) || (geo ? 20 : 60);
  return st.anno.list().map((a) => ({ a, g: geomOf(a) })).filter(({ g }) => g?.kind === "point").map(({ a, g }) => {
    const az = ((g.pts[0][0] / W) * 360 + 360) % 360;
    const base = { id: `psgann_${a.id}`, tooltip: esc(annoText(a).slice(0, 120) || a.id),
      style: { color: a.psg?.style?.fill || P.annoColor || "#facc15", size: 10 } };
    if (!geo) return { ...base, yaw: `${az}deg`, distance: d };
    const t0 = (az + (Number(pos.bearing ?? P.bearing) || 0)) * DEG, R = 6371008.8, lat = Number(pos.lat);
    return { ...base, coordinates: [Number(pos.lon) + (d * Math.sin(t0) / (R * Math.cos(lat * DEG))) / DEG, lat + (d * Math.cos(t0) / R) / DEG] };
  });
}

/** Stile dei punti della pianta/mappa (spotStyle dei plugin). */
function planSpotStyle(st, P) {
  const img = P.spotImage ? planImageUrl(st, P.spotImage) : null;
  return { size: Number(P.spotSize) || 15, color: P.spotColor || "white", ...(img ? { image: img } : {}),
    borderSize: 2, borderColor: "rgba(0,0,0,.6)" };
}

/** Immagine di un nodo Plan: file della cartella del modello del panorama corrente, o URL http(s). */
function planImageUrl(st, name) {
  const n = String(name ?? "").trim();
  if (!n) return undefined;
  if (/^https?:/i.test(n)) return n;
  if (/^[a-z]+:|^\/|\.\./i.test(n)) return undefined;
  return new URL(n, new URL(modelFolderUrl(st.models[st.rowIdx]), location.href)).href;
}

function planHotspots(st, geo) {
  const cur = String(st.models[st.rowIdx]?.mod_id ?? "");
  return (st.plan?.positions || [])
    .filter((p) => String(p.mod_id) !== cur && st.models.some((m) => String(m.mod_id) === String(p.mod_id)))
    .map((p) => {
      const row = st.models.find((m) => String(m.mod_id) === String(p.mod_id));
      const base = { id: `psgnode_${p.mod_id}`, tooltip: esc(nodeName(row)) };
      return geo ? { ...base, coordinates: [Number(p.lon), Number(p.lat)] } : { ...base, x: Number(p.x), y: Number(p.y) };
    })
    .filter((h) => geo ? h.coordinates.every(Number.isFinite) : Number.isFinite(h.x) && Number.isFinite(h.y));
}

/** Applica la pianta/mappa al panorama corrente (dopo ready e a ogni cambio di nodo). */
function applyPlan(st) {
  const P = st.plan;
  const map = st.mapPlugin, plan = st.planPlugin;
  if (!P) { map?.hide(); plan?.hide(); return; }
  const pos = planNodePos(st);
  if (!pos) console.warn("[PSG] pianta: nessuna posizione per il panorama corrente (mod_id " + st.models[st.rowIdx]?.mod_id + ")");
  if (P.kind === "image" && map) {
    plan?.hide();
    const rot = `${Number(pos?.rotation ?? P.rotation) || 0}deg`;
    map.setOptions({ size: `${P.size}px`, position: P.corner, coneColor: P.coneColor || "#1E78E6", coneSize: Number(P.coneSize) || 40,
      pinSize: Number(P.pinSize) || 35, spotStyle: planSpotStyle(st, P),
      ...(P.pin ? { pinImage: planImageUrl(st, P.pin) } : {}), overlayImage: P.overlay ? planImageUrl(st, P.overlay) : undefined });
    map.setImage(P.image, pos ? { x: Number(pos.x), y: Number(pos.y) } : undefined, rot);
    map.setHotspots([...planHotspots(st, false), ...planAnnoSpots(st, false, pos)]);
    map.show();
    if (P.open) map.open?.(); else map.close?.();
  } else if (P.kind === "geo" && plan) {
    map?.hide();
    if (pos) plan.setCoordinates([Number(pos.lon), Number(pos.lat)]);
    plan.setOptions({ bearing: `${Number(pos?.bearing ?? P.bearing) || 0}deg`, pinSize: Number(P.pinSize) || 35, spotStyle: planSpotStyle(st, P),
      ...(P.pin ? { pinImage: planImageUrl(st, P.pin) } : {}) });
    plan.setHotspots([...planHotspots(st, true), ...planAnnoSpots(st, true, pos)]);
    applyGeoOverlay(st);
    plan.show();
    if (P.open) plan.open?.(); else plan.close?.();
  }
}

/**
 * Immagine georiferita sulla mappa (Leaflet ImageOverlay): overlay = file o URL,
 * overlayBounds = [[latSud, lonOvest], [latNord, lonEst]], overlayOpacity 0–1.
 */
async function applyGeoOverlay(st) {
  const P = st.plan, plan = st.planPlugin;
  const lmap = plan?.getLeaflet?.();
  if (st.geoOverlay) { try { st.geoOverlay.remove(); } catch {} st.geoOverlay = null; }
  if (!lmap || !P?.overlay || !Array.isArray(P.overlayBounds)) return;
  const url = planImageUrl(st, P.overlay);
  if (!url) return;
  const { ImageOverlay } = await import("leaflet");
  st.geoOverlay = new ImageOverlay(url, P.overlayBounds, { opacity: Number.isFinite(Number(P.overlayOpacity)) ? Number(P.overlayOpacity) : 0.7 }).addTo(lmap);
}

/** Solo i punti (panorami e annotazioni) della pianta/mappa, dopo una modifica delle annotazioni. */
function updatePlanSpots(st) {
  const P = st.plan;
  if (!P?.annotations) return;
  const pos = planNodePos(st);
  if (P.kind === "image") st.mapPlugin?.setHotspots([...planHotspots(st, false), ...planAnnoSpots(st, false, pos)]);
  else st.planPlugin?.setHotspots([...planHotspots(st, true), ...planAnnoSpots(st, true, pos)]);
}

function onPlanHotspot(st, hotspotId) {
  const an = /^psgann_(.+)$/.exec(String(hotspotId ?? ""));
  if (an) { st.anno?.focusId(an[1]); return; }
  const m = /^psgnode_(.+)$/.exec(String(hotspotId ?? ""));
  if (!m) return;
  const idx = st.models.findIndex((r) => String(r.mod_id) === m[1]);
  if (idx < 0) return;
  st.emit("planHotspot", { node: nodeInfo(st, idx) });
  goNode(st, idx);
}

/** Basi della mappa dal catalogo di OLY (lib/map-services.json): solo servizi a tessere (osm, xyz). */
async function planLayers(bases) {
  const res = await fetch("lib/map-services.json", { credentials: "same-origin" });
  if (!res.ok) throw new Error(`lib/map-services.json: HTTP ${res.status}`);
  const all = await res.json();
  const list = Array.isArray(all) ? all : (all.services || []);
  const ids = String(bases || "osm").split(",").map((x) => x.trim()).filter(Boolean);
  return ids.map((id) => {
    const s = list.find((x) => x.id === id && x.enabled !== false);
    if (!s) throw new Error(`map service "${id}" not in lib/map-services.json`);
    if (s.type === "osm") return { name: s.title || id, urlTemplate: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' };
    if (s.type === "xyz" && s.url) return { name: s.title || id, urlTemplate: String(s.url).replace("{a-c}", "{s}"), attribution: s.attributions || "" };
    throw new Error(`map service "${id}" (${s.type}): the plan shows only tile services (osm, xyz)`);
  });
}

function ensureCss(href) {
  if ([...document.styleSheets].some((x) => x.href === href) || document.querySelector(`link[href="${href}"]`)) return;
  const l = document.createElement("link");
  l.rel = "stylesheet"; l.href = href;
  document.head.appendChild(l);
}

/** Opzioni comuni dei nodi Plan: segnaposto, cono, punti, annotazioni. */
function planExtras(cfg) {
  return { pin: cfg.pin || "", pinSize: cfg.pinSize, coneColor: cfg.coneColor, coneSize: cfg.coneSize,
    spotColor: cfg.spotColor, spotSize: cfg.spotSize, spotImage: cfg.spotImage || "",
    annotations: !!cfg.annotations, annoDistance: cfg.annoDistance };
}

async function setPlanImage(st, cfg) {
  const row = st.models[st.rowIdx];
  const name = String(cfg.image || "").trim();
  if (!name) throw new Error("image: file name of the plan (in the folder of the model) or URL");
  const image = /^https?:/i.test(name) ? name : new URL(name, new URL(modelFolderUrl(row), location.href)).href;
  st.plan = { kind: "image", image, positions: Array.isArray(cfg.positions) ? cfg.positions : [],
    rotation: Number(cfg.rotation) || 0, size: Number(cfg.size) || 240, corner: cfg.corner || "bottom left", open: cfg.open !== false,
    ...planExtras(cfg), overlay: cfg.overlay || "" };
  applyPlan(st);
}

async function setPlanGeo(st, cfg) {
  const layers = await planLayers(cfg.base);
  const P = { kind: "geo", positions: Array.isArray(cfg.positions) ? cfg.positions : [], bearing: Number(cfg.bearing) || 0,
    size: Number(cfg.size) || 260, corner: cfg.corner || "bottom left", open: cfg.open !== false,
    ...planExtras(cfg), overlay: cfg.overlay || "", overlayBounds: cfg.overlayBounds || null, overlayOpacity: cfg.overlayOpacity };
  if (!st.planPlugin) {
    // primo uso: Leaflet + plugin Plan, poi il viewer si ricrea con il plugin
    ensureCss("https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css");
    ensureCss("https://cdn.jsdelivr.net/npm/@photo-sphere-viewer/plan-plugin@5.15.1/index.css");
    const mod = await import("@photo-sphere-viewer/plan-plugin");
    st.PlanPlugin = mod.PlanPlugin;
    const first = P.positions.find((p) => String(p.mod_id) === String(st.models[st.rowIdx]?.mod_id)) || P.positions[0];
    st.planGeoCfg = { coordinates: first ? [Number(first.lon), Number(first.lat)] : [12.4924, 41.8902], layers,
      defaultZoom: Number(cfg.zoom) || 17, size: { width: `${P.size}px`, height: `${P.size}px` }, position: P.corner, visibleOnLoad: true };
    st.plan = P;
    await rebuildViewer(st);
    return;
  }
  st.plan = P;
  // "layers" del plugin Plan si fissa alla creazione: fondo diverso = viewer ricreato
  if (JSON.stringify(layers) !== JSON.stringify(st.planGeoCfg.layers)) {
    st.planGeoCfg = { ...st.planGeoCfg, layers, size: { width: `${P.size}px`, height: `${P.size}px` }, position: P.corner };
    await rebuildViewer(st);
    return;
  }
  applyPlan(st);
}

/**
 * Sorgente di un'annotazione Media.
 * - image/video: file nella cartella del modello (niente percorsi) oppure URL https (serve CORS per WebGL).
 * - web: solo video di YouTube o Vimeo, trasformati nell'indirizzo di incorporamento (youtube-nocookie).
 */
function mediaUrl(st, src, type) {
  const s0 = String(src ?? "").trim();
  if (!s0) return null;
  if (type === "web") {
    let m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/i.exec(s0);
    if (m) return `https://www.youtube-nocookie.com/embed/${m[1]}?rel=0`;
    m = /vimeo\.com\/(?:video\/)?(\d+)/i.exec(s0);
    if (m) return `https://player.vimeo.com/video/${m[1]}`;
    console.warn("[PSG] video web: solo YouTube o Vimeo", s0);
    return null;
  }
  if (/^https:\/\//i.test(s0)) return s0;
  if (/^[a-z]+:|^\/|\.\./i.test(s0)) { console.warn("[PSG] media: solo un file della cartella del modello o un URL https", s0); return null; }
  return new URL(s0, new URL(modelFolderUrl(st.models[st.rowIdx]), location.href)).href;
}

/** HTML ripulito con le immagini relative risolte nella cartella del modello del panorama corrente. */
function cleanHtmlNode(st, html) {
  const base = new URL(modelFolderUrl(st.models[st.rowIdx]), location.href);
  return cleanHtml(html).replace(/(<img[^>]*src=")([^"]+)"/g, (m0, a, src) => `${a}${new URL(src, base).href}"`);
}

// ── Pianta salvata nei modelli (editor della pianta, 2026-12-08) ───────────

/** Posizioni salvate nei modelli: psg.plan {x, y, rotation} oppure psg.geo {lon, lat, bearing}. */
function savedPositions(st, kind) {
  return st.models.map((row) => {
    const p = parseSpec(row).psg || {};
    const v = kind === "geo" ? p.geo : p.plan;
    return v ? { mod_id: row.mod_id, ...v } : null;
  }).filter(Boolean);
}

/** Minimappa dai dati salvati (psg.tour.plan del primo modello), se un flow non la comanda. */
async function applySavedPlan(st) {
  if (st.planFromFlow || !st.viewer) return;
  const tp = parseSpec(st.models[0]).psg?.tour?.plan;
  if (!tp) { st.plan = null; applyPlan(st); return; }
  if (tp.type === "geo") {
    const positions = savedPositions(st, "geo");
    if (!positions.length) return;
    await setPlanGeo(st, { base: tp.base || "osm", positions, zoom: 17, size: 260, corner: "bottom left", open: true });
  } else if (tp.image) {
    const name = String(tp.image);
    const image = /^https?:/i.test(name) ? name : new URL(name, new URL(modelFolderUrl(st.models[0]), location.href)).href;
    st.plan = { kind: "image", image, positions: savedPositions(st, "image"), rotation: 0, size: 240, corner: "bottom left", open: true };
    applyPlan(st);
  }
}

function psgOpenPlanEditor(st) {
  if (!st.viewer) return;
  openPlanEditor(st, {
    parseSpec, savePsg, nodeName, goNode, ensureCss, planLayers, resection: resectPlanar,
    folderUrl: (row) => modelFolderUrl(row),
    az: () => az360(st.viewer.getPosition().yaw),
    onSaved: () => applySavedPlan(st),
  });
}

// ── Mappa delle distanze (EXR di MoGe / DA2), 2026-12-08 ───────────────────
// psg.depth = { file: "pano_depth.exr", scale: 1 } nel modello di ogni panorama. Pixel (u, v) della
// mappa = pixel (x/W, y/H) del panorama; distanza = valore × scala. Punto locale = direzione(Az, Ze) ×
// distanza (stessa convenzione di survey-math: X a destra dello 0°, Y verso lo 0°, Z alto); con la
// stazione salvata (psg.station) anche le coordinate del rilievo: stazione + R·locale.
// Lettura dell'EXR: TJS-pano-depth.mjs (la stessa di TJS).

function depthCfg(st, i) {
  const d = parseSpec(st.models[i]).psg?.depth;
  return d && (d.file || d.url) ? { file: String(d.file || d.url), scale: Number(d.scale) > 0 ? Number(d.scale) : 1 } : null;
}

function depthUrl(st, i, file) {
  const n = String(file || "").trim();
  if (!n) return null;
  if (/^https?:/i.test(n)) return n;
  if (/^[a-z]+:|^\/|\.\./i.test(n)) return null;
  return new URL(n, new URL(modelFolderUrl(st.models[i]), location.href)).href;
}

/** Mappa del panorama i (Promise, in cache per URL in TJS-pano-depth). */
function depthMapOf(st, i, url) {
  const u = url || depthUrl(st, i, depthCfg(st, i)?.file);
  return u ? tjsLoadDepthMap(u) : Promise.resolve(null);
}

/** Misura sincrona di un punto con una mappa già caricata. */
function depthMeasure(st, i, map, p, scale) {
  if (!map || !p) return null;
  const W = st.sources[i]?.width || (i === st.rowIdx ? st.viewer?.state?.textureData?.panoData?.fullWidth : 0);
  let u, v;
  if (W && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y))) { u = Number(p.x) / W; v = 1 - Number(p.y) / (W / 2); }
  else { u = ((Number(p.az) / 360) + 0.5) % 1; v = 1 - Number(p.ze) / 180; }   // yaw 0 = centro dell'immagine
  const raw = tjsSampleDepth(map, u, v);
  if (raw == null) return null;
  const distance = raw * scale;
  const d = dirFromAzZe(p.az, p.ze);
  const local = { x: d[0] * distance, y: d[1] * distance, z: d[2] * distance };
  const S = parseSpec(st.models[i]).psg?.station;
  const world = S && Array.isArray(S.R) ? {
    x: S.x + S.R[0] * local.x + S.R[1] * local.y + S.R[2] * local.z,
    y: S.y + S.R[3] * local.x + S.R[4] * local.y + S.R[5] * local.z,
    z: S.z + S.R[6] * local.x + S.R[7] * local.y + S.R[8] * local.z,
  } : null;
  return { raw, distance, local, world };
}

/** Distanza e coordinate di un punto del panorama corrente per la finestra Punti (mappa caricata in background). */
function depthOfPoint(st, p) {
  const cfg = depthCfg(st, st.rowIdx);
  if (!cfg) return null;
  const key = `${st.rowIdx}|${cfg.file}`;
  if (st.depthKey !== key) {
    st.depthKey = key; st.depthMap = null;
    depthMapOf(st, st.rowIdx).then((m) => { if (st.depthKey === key) { st.depthMap = m; renderPoints(st); } })
      .catch((e) => console.warn("[PSG] mappa delle distanze:", e?.message ?? e));
    return null;
  }
  return depthMeasure(st, st.rowIdx, st.depthMap, p, cfg.scale);
}

/** Finestra Punti: misura fra due punti e calibrazione della scala (con una mappa associata). */
function depthBar(st) {
  const cfg = depthCfg(st, st.rowIdx);
  if (!cfg || st.points.length < 2) return cfg ? el("p", "oly-hint px-2 mb-1", t("app.psg.depth.info", { file: cfg.file, scale: r4(cfg.scale) })) : null;
  const box = el("div", "oly-form");
  box.appendChild(el("p", "oly-hint mb-0", t("app.psg.depth.info", { file: cfg.file, scale: r4(cfg.scale) })));
  const row = el("div", "oly-form-row"); row.style.alignItems = "center";
  const sel = (id) => { const s0 = el("select"); s0.id = `${id}_${st.uid}`; for (const p of st.points) { const o = el("option", "", p.name); o.value = p.name; s0.appendChild(o); } return s0; };
  const a = sel("psgDa"), b = sel("psgDb"); b.selectedIndex = 1;
  a.setAttribute("aria-label", t("app.psg.depth.point_a")); b.setAttribute("aria-label", t("app.psg.depth.point_b"));
  const out = el("span", "oly-hint");
  const measure = () => {
    const pa = st.points.find((p) => p.name === a.value), pb = st.points.find((p) => p.name === b.value);
    const da = depthOfPoint(st, pa), db = depthOfPoint(st, pb);
    if (!da || !db) { out.textContent = t("app.psg.depth.no_value"); return null; }
    const L = Math.hypot(da.local.x - db.local.x, da.local.y - db.local.y, da.local.z - db.local.z);
    out.textContent = t("app.psg.depth.length", { d: L.toFixed(3) });
    return { L, raw: L / cfg.scale };
  };
  a.addEventListener("change", measure); b.addEventListener("change", measure);
  row.append(a, el("span", "oly-hint", "↔"), b, out);
  box.appendChild(row);
  if (panelLevel(st.bodyEl) >= 30) {
    const r2w = el("div", "oly-form-row"); r2w.style.alignItems = "center";
    const known = el("input"); Object.assign(known, { type: "number", min: 0, step: 0.001, placeholder: t("app.psg.depth.known") });
    known.setAttribute("aria-label", t("app.psg.depth.known"));
    known.style.cssText = "width:90px;background:#1e1e32;border:1px solid #2e2e4a;color:#e6e6f0;font-size:12px;";
    const cal = el("button", "tjs-rpanel-addbar-btn"); cal.type = "button"; cal.textContent = t("app.psg.depth.calibrate");
    cal.addEventListener("click", async () => {
      const m = measure(), k = Number(known.value);
      if (!m || !(k > 0) || !(m.raw > 0)) return;
      const scale = k / m.raw;
      const spec = parseSpec(st.models[st.rowIdx]).psg || {};
      if (await savePsg(st, { depth: { ...(spec.depth || {}), scale } }, t("app.psg.depth.calibrated", { scale: r4(scale) }))) renderPoints(st);
    });
    r2w.append(known, cal);
    box.appendChild(r2w);
  }
  setTimeout(measure, 0);
  return box;
}

/** Punto del panorama i: oggetto {az, ze, x?, y?} oppure nome di un punto collimato. */
function depthPointRef(st, i, point, label) {
  if (point && Number.isFinite(Number(point.az)) && Number.isFinite(Number(point.ze))) return point;
  const name = String(label || point?.name || "").trim();
  if (!name) return null;
  const list = i === st.rowIdx ? st.points : (parseSpec(st.models[i]).psg?.points || []);
  return list.find((p) => p.name === name) || null;
}

