// PSG_sub_modules/PSG-plan-editor.mjs — editor della pianta della visita (2026-12-08)
//
// Pianta o mappa a grande formato (il panorama resta visibile a sinistra), per collocare i panorami:
//   - fonte (nel PRIMO modello): psg.tour.plan = { type: "image", image: "pianta.svg" }
//                                              | { type: "geo", base: "osm" }
//   - per ogni modello: psg.plan = { x, y, rotation }  (pixel della pianta; rotation = direzione sulla
//                       pianta, gradi orari dall'alto, verso cui guarda lo 0° del panorama)
//                     | psg.geo  = { lon, lat, bearing } (bearing = azimut geografico dello 0°)
// Strumenti: Posiziona (clic = posizione del panorama corrente); Orienta (gira il panorama verso un
// riferimento, poi clic sul riferimento nella pianta: rotation/bearing = direzione − az della vista);
// Resezione (punti collimati ↔ punti sulla pianta, posizione + azzeramento ai minimi quadrati).
// Pianta da immagine: visore SVG proprio (pan con trascinamento, zoom con la rotella). Mappa: Leaflet.

import { t, te } from "../shared/i18n.mjs";
import { el, iconBtn } from "../OLY_sub_modules/OLY-tools.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const DEG = Math.PI / 180;
const norm360 = (a) => ((a % 360) + 360) % 360;
const r2 = (v) => Math.round(v * 100) / 100;
const r7 = (v) => Math.round(v * 1e7) / 1e7;

/**
 * @param st   stato PSG
 * @param api  { parseSpec, savePsg, nodeName, folderUrl(row), planLayers(base), ensureCss(href), az(),
 *               onSaved(), resection(pairs, geo) }
 */
export function openPlanEditor(st, api) {
  if (st.planEd) { st.planEd.close(); return; }
  const tp0 = api.parseSpec(st.models[0]).psg?.tour?.plan || {};
  const E = {
    type: tp0.type === "geo" ? "geo" : "image",
    image: tp0.image || "",
    base: tp0.base || "osm",
    pos: {},            // mod_id → { x, y, rotation } | { lon, lat, bearing }
    dirty: new Set(),   // mod_id modificati (+ "_src" per la fonte)
    tool: "place",
    pairs: [],          // resezione: { name, az, x, y } | { name, az, lon, lat }
    pairPick: null,     // nome del punto da posare sulla pianta
    wide: false,
  };
  for (const row of st.models) {
    const p = api.parseSpec(row).psg || {};
    const v = E.type === "geo" ? p.geo : p.plan;
    if (v) E.pos[String(row.mod_id)] = { ...v };
  }

  // ── contenitore: copre la parte destra del pannello (o tutto) ──
  const box = el("div", "psg-plan-editor");
  box.style.cssText = "position:absolute;top:0;right:0;bottom:0;width:62%;z-index:20;display:flex;flex-direction:column;"
    + "background:#0e0e16;border-left:1px solid #2a2a3e;color:#e6e6f0;font-size:12px;";
  const bar = el("div", "oly-actions"); bar.style.flexWrap = "wrap";
  const area = el("div"); area.style.cssText = "position:relative;flex:1;overflow:hidden;background:#1a1a24;";
  const side = el("div"); side.style.cssText = "max-height:38%;overflow:auto;border-top:1px solid #2a2a3e;";
  box.append(bar, area, side);
  st.host.appendChild(box);

  const curId = () => String(st.models[st.rowIdx]?.mod_id ?? "");
  let view = null;   // visore attivo: { draw(), destroy() }

  // ── barra ──
  function renderBar() {
    bar.replaceChildren();
    const typeSel = el("select");
    typeSel.setAttribute("aria-label", t("app.psg.pe.type"));
    for (const k of ["image", "geo"]) { const o = el("option", "", t(`app.psg.pe.type_${k}`)); o.value = k; typeSel.appendChild(o); }
    typeSel.value = E.type;
    typeSel.addEventListener("change", () => {
      if (Object.keys(E.pos).length && !confirm(t("app.psg.pe.type_confirm"))) { typeSel.value = E.type; return; }
      E.type = typeSel.value; E.pos = {}; E.pairs = []; E.dirty.add("_src");
      for (const row of st.models) E.dirty.add(String(row.mod_id));
      mountView();
    });
    const src = el("input"); src.type = "text"; src.style.width = "160px";
    src.value = E.type === "geo" ? E.base : E.image;
    src.placeholder = t(E.type === "geo" ? "app.psg.pe.base_ph" : "app.psg.pe.image_ph");
    src.setAttribute("aria-label", t(E.type === "geo" ? "app.psg.pe.base" : "app.psg.pe.image"));
    src.addEventListener("change", () => {
      if (E.type === "geo") E.base = src.value.trim() || "osm"; else E.image = src.value.trim();
      E.dirty.add("_src"); mountView();
    });
    bar.append(typeSel, src);
    for (const [k, icon] of [["place", "bi-geo-alt"], ["orient", "bi-compass"], ["resect", "bi-triangle"]]) {
      const b = iconBtn(icon, t(`app.psg.pe.tool_${k}`), () => { E.tool = k; E.pairPick = null; renderBar(); renderSide(); });
      b.classList.toggle("active", E.tool === k); b.setAttribute("aria-pressed", String(E.tool === k));
      bar.appendChild(b);
    }
    bar.appendChild(iconBtn(E.wide ? "bi-layout-split" : "bi-arrows-angle-expand", t("app.psg.pe.wide"), () => {
      E.wide = !E.wide; box.style.width = E.wide ? "100%" : "62%"; renderBar(); view?.resize?.();
    }));
    const save = el("button", "tjs-rpanel-addbar-btn"); save.type = "button";
    save.innerHTML = `<i class="bi bi-cloud-upload" aria-hidden="true"></i> `;
    save.appendChild(document.createTextNode(t("app.psg.save")));
    save.addEventListener("click", saveAll);
    bar.appendChild(save);
    if (E.dirty.size) bar.appendChild(el("span", "oly-hint", t("app.psg.unsaved")));
    bar.appendChild(iconBtn("bi-x-lg", t("app.psg.pe.close"), close));
  }

  // ── pannello sotto: aiuto dello strumento, panorami, coppie della resezione ──
  function renderSide() {
    side.replaceChildren();
    side.appendChild(el("p", "oly-hint px-2 pt-2 mb-1", t(`app.psg.pe.hint_${E.tool}`)));
    if (E.tool === "resect") return renderPairs();
    const ul = el("ul", "oly-results");
    st.models.forEach((row, i) => {
      const id = String(row.mod_id), p = E.pos[id];
      const li = el("li", "oly-view-row");
      const go = el("button", "oly-result" + (i === st.rowIdx ? " active" : "")); go.type = "button";
      const where = !p ? t("app.psg.pe.unplaced")
        : E.type === "geo" ? `${r7(p.lon)}, ${r7(p.lat)} · ${r2(p.bearing ?? 0)}°` : `${r2(p.x)}, ${r2(p.y)} px · ${r2(p.rotation ?? 0)}°`;
      go.append(el("span", "oly-result-name", `${api.nodeName(row)} — ${where}`));
      go.disabled = i === st.rowIdx;
      go.addEventListener("click", () => api.goNode(st, i).then(() => { renderSide(); view?.draw(); }));
      li.appendChild(go);
      if (p) li.appendChild(iconBtn("bi-x-lg", t("app.psg.pe.unplace"), () => { delete E.pos[id]; E.dirty.add(id); changed(); }));
      ul.appendChild(li);
    });
    side.appendChild(ul);
  }

  function renderPairs() {
    const pts = st.points || [];
    if (!pts.length) { side.appendChild(el("p", "oly-empty", t("app.psg.pe.no_points"))); return; }
    const ul = el("ul", "oly-results");
    for (const p of pts) {
      const pr = E.pairs.find((x) => x.name === p.name);
      const li = el("li", "oly-view-row");
      const b = el("button", "oly-result" + (E.pairPick === p.name ? " active" : "")); b.type = "button";
      const where = !pr ? t("app.psg.pe.pair_none") : E.type === "geo" ? `${r7(pr.lon)}, ${r7(pr.lat)}` : `${r2(pr.x)}, ${r2(pr.y)} px`;
      const res = E.resid?.[p.name];
      b.append(el("span", "oly-result-name", `${p.name} · Az ${Number(p.az).toFixed(3)}° → ${where}${res != null ? ` · Δ ${res.toFixed(3)}°` : ""}`));
      b.title = t("app.psg.pe.pair_pick");
      b.addEventListener("click", () => { E.pairPick = p.name; renderSide(); });
      li.appendChild(b);
      if (pr) li.appendChild(iconBtn("bi-x-lg", t("app.psg.pe.pair_remove"), () => { E.pairs = E.pairs.filter((x) => x !== pr); E.resid = null; renderSide(); view?.draw(); }));
      ul.appendChild(li);
    }
    side.appendChild(ul);
    const act = el("div", "oly-actions");
    const n = E.pairs.length, known = !!E.pos[curId()];
    const calc = el("button", "tjs-rpanel-addbar-btn"); calc.type = "button";
    calc.textContent = t("app.psg.pe.resect_run", { n });
    calc.disabled = n < 2 || (n === 2 && !known);
    calc.addEventListener("click", runResection);
    act.appendChild(calc);
    act.appendChild(el("span", "oly-hint", t(n >= 3 ? "app.psg.pe.resect_full" : known ? "app.psg.pe.resect_orient" : "app.psg.pe.resect_need")));
    if (E.resInfo) act.appendChild(el("span", "oly-hint", E.resInfo));
    side.appendChild(act);
  }

  function runResection() {
    const pairs = E.pairs.map((pr) => ({ ...pr, az: Number((st.points || []).find((p) => p.name === pr.name)?.az) }))
      .filter((pr) => Number.isFinite(pr.az));
    const known = E.pos[curId()];
    const r = api.resection(pairs, E.type === "geo", pairs.length >= 3 ? null : known);
    if (!r) { E.resInfo = t("app.psg.pe.resect_fail"); renderSide(); return; }
    const id = curId();
    E.pos[id] = E.type === "geo" ? { lon: r7(r.lon), lat: r7(r.lat), bearing: r2(norm360(r.theta)) }
      : { x: r2(r.x), y: r2(r.y), rotation: r2(norm360(r.theta)) };
    E.dirty.add(id);
    E.resid = Object.fromEntries(r.residuals.map((d, i) => [pairs[i].name, d]));
    E.resInfo = t("app.psg.pe.resect_ok", { rms: r.rms.toFixed(3) });
    changed();
  }

  // ── clic sulla pianta/mappa: secondo lo strumento ──
  function onPick(pt) {   // pt = { x, y } | { lon, lat }
    const id = curId();
    if (E.tool === "place") {
      const old = E.pos[id] || {};
      E.pos[id] = E.type === "geo" ? { lon: r7(pt.lon), lat: r7(pt.lat), bearing: old.bearing ?? 0 }
        : { x: r2(pt.x), y: r2(pt.y), rotation: old.rotation ?? 0 };
      E.dirty.add(id); changed();
    } else if (E.tool === "orient") {
      const p = E.pos[id];
      if (!p) { st.cmdUI?.update?.({ status: t("app.psg.pe.place_first") }); return; }
      const dir = direction(p, pt);
      const theta = r2(norm360(dir - api.az()));
      if (E.type === "geo") p.bearing = theta; else p.rotation = theta;
      E.dirty.add(id); changed();
      st.cmdUI?.update?.({ status: t("app.psg.pe.oriented", { deg: theta }) });
    } else if (E.tool === "resect" && E.pairPick) {
      E.pairs = E.pairs.filter((x) => x.name !== E.pairPick);
      E.pairs.push({ name: E.pairPick, ...(E.type === "geo" ? { lon: pt.lon, lat: pt.lat } : { x: pt.x, y: pt.y }) });
      const names = (st.points || []).map((p) => p.name);
      const next = names.find((n) => !E.pairs.some((x) => x.name === n));
      E.pairPick = next || null; E.resid = null;
      renderSide(); view?.draw();
    }
  }

  /** Direzione da a verso b, gradi orari dall'alto (pianta, y verso il basso) o dal nord (mappa). */
  function direction(a, b) {
    if (E.type === "geo") {
      const k = Math.cos(a.lat * DEG);
      return norm360(Math.atan2((b.lon - a.lon) * k, b.lat - a.lat) / DEG);
    }
    return norm360(Math.atan2(b.x - a.x, -(b.y - a.y)) / DEG);
  }

  function changed() { renderBar(); renderSide(); view?.draw(); }

  // ── visori ──
  async function mountView() {
    view?.destroy(); view = null;
    area.replaceChildren();
    renderBar(); renderSide();
    try {
      view = E.type === "geo" ? await geoView() : await imageView();
    } catch (e) {
      area.appendChild(el("p", "oly-empty", `${t("app.psg.error")}: ${e?.message ?? e}`));
    }
  }

  async function imageView() {
    if (!E.image) { area.appendChild(el("p", "oly-empty", t("app.psg.pe.image_missing"))); return null; }
    const url = /^https?:/i.test(E.image) ? E.image : new URL(E.image, new URL(api.folderUrl(st.models[0]), location.href)).href;
    const size = await new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res({ w: im.naturalWidth || 1000, h: im.naturalHeight || 1000 });
      im.onerror = () => rej(new Error(t("app.psg.pe.image_error", { name: E.image })));
      im.src = url;
    });
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.style.cssText = "width:100%;height:100%;display:block;cursor:crosshair;touch-action:none;";
    const g = document.createElementNS(SVG_NS, "g");
    const img = document.createElementNS(SVG_NS, "image");
    img.setAttribute("href", url); img.setAttribute("width", size.w); img.setAttribute("height", size.h);
    const ov = document.createElementNS(SVG_NS, "g");
    g.append(img, ov); svg.appendChild(g); area.appendChild(svg);
    const T = { s: 1, x: 0, y: 0 };
    const fit = () => {
      const r = area.getBoundingClientRect();
      T.s = Math.min(r.width / size.w, r.height / size.h) * 0.95 || 1;
      T.x = (r.width - size.w * T.s) / 2; T.y = (r.height - size.h * T.s) / 2;
      apply();
    };
    const apply = () => { g.setAttribute("transform", `translate(${T.x},${T.y}) scale(${T.s})`); draw(); };
    const toImg = (e) => { const r = svg.getBoundingClientRect(); return { x: (e.clientX - r.left - T.x) / T.s, y: (e.clientY - r.top - T.y) / T.s }; };
    svg.addEventListener("wheel", (e) => {
      e.preventDefault();
      const r = svg.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      const k = Math.exp(-e.deltaY * 0.0015);
      T.x = mx - (mx - T.x) * k; T.y = my - (my - T.y) * k; T.s *= k; apply();
    }, { passive: false });
    let drag = null;
    svg.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, tx: T.x, ty: T.y, moved: false }; svg.setPointerCapture(e.pointerId); });
    svg.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.hypot(dx, dy) > 4) drag.moved = true;
      if (drag.moved) { T.x = drag.tx + dx; T.y = drag.ty + dy; apply(); }
    });
    svg.addEventListener("pointerup", (e) => { if (drag && !drag.moved) onPick(toImg(e)); drag = null; });

    function draw() {
      ov.replaceChildren();
      const u = 1 / T.s;   // dimensioni costanti sullo schermo
      const mk = (tag, attrs) => { const n = document.createElementNS(SVG_NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); ov.appendChild(n); return n; };
      for (const row of st.models) {
        const id = String(row.mod_id), p = E.pos[id];
        if (!p) continue;
        const cur = id === curId();
        if (cur) {
          // direzione dello 0° (tratteggiata) e cono della vista attuale
          const a0 = (p.rotation || 0) * DEG, av = ((p.rotation || 0) + api.az()) * DEG, L = 60 * u;
          mk("line", { x1: p.x, y1: p.y, x2: p.x + Math.sin(a0) * L, y2: p.y - Math.cos(a0) * L, stroke: "#fff", "stroke-width": 1.5 * u, "stroke-dasharray": `${4 * u} ${3 * u}` });
          const hf = (st.viewer?.state?.hFov || 60) / 2 * DEG, Lc = 90 * u;
          mk("path", { d: `M${p.x},${p.y} L${p.x + Math.sin(av - hf) * Lc},${p.y - Math.cos(av - hf) * Lc} L${p.x + Math.sin(av + hf) * Lc},${p.y - Math.cos(av + hf) * Lc} Z`,
            fill: "rgba(30,120,230,.35)", stroke: "#1E78E6", "stroke-width": u });
        }
        mk("circle", { cx: p.x, cy: p.y, r: (cur ? 7 : 5) * u, fill: cur ? "#f43f5e" : "#fff", stroke: "#000", "stroke-width": 1.5 * u });
        const lab = mk("text", { x: p.x + 9 * u, y: p.y - 9 * u, "font-size": 12 * u, fill: "#fff", stroke: "#000", "stroke-width": 3 * u, "paint-order": "stroke" });
        lab.textContent = api.nodeName(row);
      }
      for (const pr of E.pairs) {
        mk("path", { d: `M${pr.x - 6 * u},${pr.y} h${12 * u} M${pr.x},${pr.y - 6 * u} v${12 * u}`, stroke: "#facc15", "stroke-width": 2 * u });
        const lab = mk("text", { x: pr.x + 7 * u, y: pr.y + 14 * u, "font-size": 11 * u, fill: "#facc15", stroke: "#000", "stroke-width": 3 * u, "paint-order": "stroke" });
        lab.textContent = pr.name;
      }
    }
    fit();
    const ro = new ResizeObserver(() => fit()); ro.observe(area);
    return { draw, resize: fit, destroy: () => ro.disconnect() };
  }

  async function geoView() {
    api.ensureCss("https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css");
    const L = await import("leaflet");
    const layers = await api.planLayers(E.base);
    const div = el("div"); div.style.cssText = "position:absolute;inset:0;cursor:crosshair;";
    area.appendChild(div);
    const first = Object.values(E.pos)[0];
    const map = new L.Map(div, { center: first ? [first.lat, first.lon] : [41.8902, 12.4924], zoom: first ? 18 : 15, maxZoom: 22 });
    const tl = layers.map((ly) => new L.TileLayer(ly.urlTemplate, { attribution: ly.attribution, maxZoom: 22, maxNativeZoom: 19 }));
    tl[0].addTo(map);
    if (tl.length > 1) new L.Control.Layers(Object.fromEntries(layers.map((ly, i) => [ly.name, tl[i]]))).addTo(map);
    const grp = new L.LayerGroup().addTo(map);
    map.on("click", (e) => onPick({ lon: e.latlng.lng, lat: e.latlng.lat }));
    const at = (p, deg, m) => {   // punto a m metri in direzione deg
      const k = Math.cos(p.lat * DEG), R = 6371008.8;
      return [p.lat + (m * Math.cos(deg * DEG) / R) / DEG, p.lon + (m * Math.sin(deg * DEG) / (R * k)) / DEG];
    };
    function draw() {
      grp.clearLayers();
      const mpp = 156543.03 * Math.cos(map.getCenter().lat * DEG) / 2 ** map.getZoom();   // metri per pixel
      for (const row of st.models) {
        const id = String(row.mod_id), p = E.pos[id];
        if (!p) continue;
        const cur = id === curId();
        if (cur) {
          const b0 = p.bearing || 0, av = b0 + api.az(), hf = (st.viewer?.state?.hFov || 60) / 2;
          new L.Polyline([[p.lat, p.lon], at(p, b0, 60 * mpp)], { color: "#fff", weight: 1.5, dashArray: "4 3" }).addTo(grp);
          new L.Polygon([[p.lat, p.lon], at(p, av - hf, 90 * mpp), at(p, av + hf, 90 * mpp)], { color: "#1E78E6", weight: 1, fillOpacity: 0.35 }).addTo(grp);
        }
        new L.CircleMarker([p.lat, p.lon], { radius: cur ? 7 : 5, color: "#000", weight: 1.5, fillColor: cur ? "#f43f5e" : "#fff", fillOpacity: 1 })
          .bindTooltip(api.nodeName(row), { permanent: true, direction: "right", offset: [8, -8] }).addTo(grp);
      }
      for (const pr of E.pairs) {
        new L.CircleMarker([pr.lat, pr.lon], { radius: 4, color: "#facc15", weight: 2, fill: false })
          .bindTooltip(pr.name, { permanent: true, direction: "bottom" }).addTo(grp);
      }
    }
    map.on("zoomend", draw);
    draw();
    return { draw, resize: () => map.invalidateSize(), destroy: () => map.remove() };
  }

  // ── salvataggio: fonte nel primo modello, posizioni nel modello di ciascun panorama ──
  async function saveAll() {
    const first = st.models[0];
    const firstId = String(first.mod_id);
    let ok = true;
    for (const row of st.models) {
      const id = String(row.mod_id);
      if (!E.dirty.has(id) && !(id === firstId && E.dirty.has("_src"))) continue;
      const spec = api.parseSpec(row).psg || {};
      const patch = {};
      if (E.type === "geo") { patch.geo = E.pos[id] ?? null; patch.plan = null; }
      else { patch.plan = E.pos[id] ?? null; patch.geo = null; }
      if (id === firstId) patch.tour = { ...(spec.tour || {}), plan: E.type === "geo" ? { type: "geo", base: E.base } : { type: "image", image: E.image } };
      ok = (await api.savePsg(st, patch, t("app.psg.pe.saved"), row)) && ok;
    }
    if (ok) E.dirty.clear();
    renderBar();
    api.onSaved();
  }

  function close() {
    if (E.dirty.size && !confirm(t("app.psg.pe.close_confirm"))) return;
    view?.destroy();
    box.remove();
    st.planEd = null;
    st.onViewForPlan = null;
  }

  // la vista del panorama cambia → cono aggiornato
  st.onViewForPlan = () => view?.draw();
  st.planEd = { close, redraw: () => { renderSide(); view?.draw(); } };
  mountView();
  return st.planEd;
}

/**
 * Resezione piana (intersezione all'indietro) ai minimi quadrati sulle direzioni.
 * pairs: [{ az, x, y } | { az, lon, lat }] (az = azimut nel panorama, gradi).
 * Incognite: posizione (X, Y) e azzeramento θ (direzione sulla pianta/mappa dello 0° del panorama).
 * Con 2 coppie e posizione nota (known) stima solo θ.
 * Restituisce { x, y | lon, lat, theta, residuals: [gradi], rms } oppure null.
 */
export function resectPlanar(pairs, geo, known = null) {
  if (!Array.isArray(pairs) || pairs.length < 2) return null;
  // coordinate locali: pianta (x a destra, y in basso) → (E, N) = (x, -y); mappa → metri attorno al baricentro
  const lat0 = geo ? pairs.reduce((s, p) => s + p.lat, 0) / pairs.length : 0;
  const lon0 = geo ? pairs.reduce((s, p) => s + p.lon, 0) / pairs.length : 0;
  const R = 6371008.8, k = Math.cos(lat0 * DEG);
  const toL = (p) => geo ? [(p.lon - lon0) * DEG * R * k, (p.lat - lat0) * DEG * R] : [p.x, -p.y];
  const fromL = ([e, n]) => geo ? { lon: lon0 + e / (R * k) / DEG, lat: lat0 + n / R / DEG } : { x: e, y: -n };
  const P = pairs.map((p) => ({ e: toL(p)[0], n: toL(p)[1], az: p.az }));
  const wrap = (a) => { let d = ((a + 180) % 360 + 360) % 360 - 180; return d; };
  const dirTo = (E0, N0, q) => Math.atan2(q.e - E0, q.n - N0) / DEG;
  const bestTheta = (E0, N0) => {   // media circolare di (direzione − az)
    let sx = 0, sy = 0;
    for (const q of P) { const d = (dirTo(E0, N0, q) - q.az) * DEG; sx += Math.sin(d); sy += Math.cos(d); }
    return Math.atan2(sx, sy) / DEG;
  };
  const cost = (E0, N0, th) => P.reduce((s, q) => s + wrap(dirTo(E0, N0, q) - q.az - th) ** 2, 0);

  let E0, N0, th;
  if (P.length < 3 || known) {
    if (!known) return null;
    [E0, N0] = toL(known);
    th = bestTheta(E0, N0);
  } else {
    // stima iniziale su griglia attorno ai punti, poi Gauss-Newton su (E, N, θ)
    const es = P.map((q) => q.e), ns = P.map((q) => q.n);
    const minE = Math.min(...es), maxE = Math.max(...es), minN = Math.min(...ns), maxN = Math.max(...ns);
    const span = Math.max(maxE - minE, maxN - minN) || 1;
    let best = { c: Infinity };
    for (let i = 0; i <= 40; i++) for (let j = 0; j <= 40; j++) {
      const e = minE - span + (3 * span) * i / 40, n = minN - span + (3 * span) * j / 40;
      if (P.some((q) => Math.hypot(q.e - e, q.n - n) < span * 1e-3)) continue;
      const t0 = bestTheta(e, n), c = cost(e, n, t0);
      if (c < best.c) best = { c, e, n, t0 };
    }
    E0 = best.e; N0 = best.n; th = best.t0;
    for (let it = 0; it < 30; it++) {
      // J: derivate della direzione (gradi) rispetto a E, N, θ
      let A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
      for (const q of P) {
        const de = q.e - E0, dn = q.n - N0, d2 = de * de + dn * dn || 1e-12;
        const r = wrap(dirTo(E0, N0, q) - q.az - th);
        // d(atan2(de, dn))/dE0 = -dn/d2 ; /dN0 = de/d2 (radianti → gradi); d/dθ del residuo = -1 (vedi sotto)
        const j = [(-dn / d2) / DEG, (de / d2) / DEG, -1];
        for (let a = 0; a < 3; a++) { b[a] += j[a] * r; for (let c = 0; c < 3; c++) A[a][c] += j[a] * j[c]; }
      }
      const dx = solve3(A, b);
      if (!dx) break;
      // Gauss-Newton: (JᵀJ)·Δ = −Jᵀr
      E0 -= dx[0]; N0 -= dx[1]; th -= dx[2];
      if (Math.abs(dx[0]) + Math.abs(dx[1]) < span * 1e-9 && Math.abs(dx[2]) < 1e-9) break;
    }
  }
  const residuals = P.map((q) => wrap(dirTo(E0, N0, q) - q.az - th));
  const rms = Math.sqrt(residuals.reduce((s, d) => s + d * d, 0) / residuals.length);
  if (!Number.isFinite(rms)) return null;
  return { ...fromL([E0, N0]), theta: ((th % 360) + 360) % 360, residuals, rms };
}

/** Sistema 3×3 (Cramer): A·x = b. */
function solve3(A, b) {
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(A);
  if (!Number.isFinite(D) || Math.abs(D) < 1e-18) return null;
  return [0, 1, 2].map((c) => det(A.map((row, i) => row.map((v, j) => (j === c ? b[i] : v)))) / D);
}
