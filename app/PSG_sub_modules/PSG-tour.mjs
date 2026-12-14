// PSG_sub_modules/PSG-tour.mjs — visita virtuale fra i panorami dell'oggetto PSG (2026-12-08)
//
// I nodi della visita sono i modelli dell'oggetto (stesso ordine di `models`, nome = mod_name): nessun
// file nuovo. I collegamenti stanno nel mod_spec del PRIMO modello:
//   "psg": { "tour": { "links": { "<mod_id>": [ { "to": <mod_id>, "az": 12.5, "ze": 95.0, "label": "…" } ] } } }
// Sul panorama ogni collegamento è una freccia (marker) in Az/Ze; clic = vai al nodo.
// Punti, viste e annotazioni restano nel mod_spec del modello del nodo corrente.
// Implementazione propria (non il plugin VirtualTour di PSV): i nodi riusano l'adattatore del viewer.

import { t, te } from "../shared/i18n.mjs";
import { el, iconBtn } from "../OLY_sub_modules/OLY-tools.mjs";

const PFX = "psgtl_";
const DEG = Math.PI / 180;

const arrowHtml = (label) => `<div style="display:flex;flex-direction:column;align-items:center;gap:2px;cursor:pointer">
  <svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true">
    <circle cx="20" cy="20" r="18" fill="rgba(0,0,0,.55)" stroke="#fff" stroke-width="2"/>
    <path d="M20 9 L31 23 L24 23 L24 31 L16 31 L16 23 L9 23 Z" fill="#fff"/></svg>
  <span style="font:12px system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.6);padding:1px 6px;border-radius:3px;white-space:nowrap">${label}</span></div>`;

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/**
 * @param st   stato PSG del pannello
 * @param api  { parseSpec(row), savePsg(st, patch, msg, row), actionsBar(st, dirty, onSave), goNode(st, idx), nodeName(row) }
 */
export function createTour(st, api) {
  const T = { links: {}, dirty: false, show: true, placeTo: null, rotate: true };

  const curId = () => String(st.models[st.rowIdx]?.mod_id ?? "");
  const idxOf = (modId) => st.models.findIndex((m) => String(m.mod_id) === String(modId));

  function load() {
    const tour = api.parseSpec(st.models[0])?.psg?.tour;
    T.links = {};
    T.rotate = tour?.rotate !== false;   // rotazione della vista durante la dissolvenza (psg.tour.rotate)
    for (const [k, arr] of Object.entries(tour?.links || {})) {
      T.links[k] = (Array.isArray(arr) ? arr : []).filter((l) => l && l.to != null && Number.isFinite(Number(l.az)));
    }
  }

  function draw() {
    const m = st.markers;
    if (!m) return;
    for (const mk of m.getMarkers?.() ?? []) if (String(mk.id).startsWith(PFX)) m.removeMarker(mk.id, false);
    if (T.show) {
      (T.links[curId()] || []).forEach((l, i) => {
        if (idxOf(l.to) < 0) return;
        try {
          m.addMarker({ id: `${PFX}${i}`, className: "psg-link", position: { yaw: Number(l.az) * DEG, pitch: (90 - Number(l.ze)) * DEG },
            html: arrowHtml(esc(l.label || api.nodeName(st.models[idxOf(l.to)]))), anchor: "center center",
            size: { width: 40, height: 40 } }, false);
        } catch (e) { console.warn("[PSG] collegamento", l, e); }
      });
    }
    m.renderMarkers?.();
  }

  function onSelectMarker(id) {
    if (!String(id).startsWith(PFX)) return false;
    const l = (T.links[curId()] || [])[Number(String(id).slice(PFX.length))];
    if (l) api.goNode(st, idxOf(l.to));
    return true;
  }

  /** Clic sul panorama mentre si posiziona un collegamento: true se consumato. */
  function onClick(yaw, pitch) {
    if (T.placeTo == null) return false;
    const to = T.placeTo;
    T.placeTo = null;
    st.onToolChange?.();
    const az = Math.round((((yaw / DEG) % 360 + 360) % 360) * 1e4) / 1e4;
    const ze = Math.round((90 - pitch / DEG) * 1e4) / 1e4;
    (T.links[curId()] ||= []).push({ to: Number(to) || to, az, ze, label: api.nodeName(st.models[idxOf(to)]) });
    T.dirty = true;
    draw();
    render();
    st.cmdUI?.update?.({ status: t("app.psg.tour.link_added") });
    return true;
  }

  function render() {
    const w = st.win.tour;
    if (!w?.visible) return;
    const nodes = [];
    if (st.models.length < 2) {
      w.list.replaceChildren(el("p", "oly-empty", t("app.psg.tour.need_models")));
      return;
    }
    const uid = `psgT_${st.uid}`;

    // nodi della visita
    nodes.push(el("p", "oly-hint px-2 pt-2 mb-0", t("app.psg.tour.nodes")));
    const nl = el("ul", "oly-results");
    nl.setAttribute("aria-label", t("app.psg.tour.nodes"));
    st.models.forEach((row, i) => {
      const li = el("li", "oly-view-row");
      const go = el("button", "oly-result" + (i === st.rowIdx ? " active" : "")); go.type = "button";
      if (i === st.rowIdx) go.setAttribute("aria-current", "true");
      go.append(el("span", "oly-result-name", api.nodeName(row) + (st.sources?.[i]?.ok === false ? ` — ${t("app.psg.tour.unusable")}` : "")));
      go.disabled = i === st.rowIdx || st.sources?.[i]?.ok === false;
      go.addEventListener("click", () => api.goNode(st, i));
      li.appendChild(go);
      nl.appendChild(li);
    });
    nodes.push(nl);

    // collegamenti del nodo corrente
    nodes.push(el("p", "oly-hint px-2 pt-2 mb-0", t("app.psg.tour.links_here", { name: api.nodeName(st.models[st.rowIdx]) })));
    const ll = el("ul", "oly-results");
    const links = T.links[curId()] || [];
    if (!links.length) ll.appendChild(el("li", "oly-empty", t("app.psg.tour.no_links")));
    links.forEach((l, i) => {
      const li = el("li", "oly-view-row");
      const name = el("input");
      Object.assign(name, { type: "text", value: l.label || "" });
      name.setAttribute("aria-label", t("app.psg.tour.label"));
      name.style.cssText = "flex:1;min-width:0;background:#1e1e32;border:1px solid #2e2e4a;color:#e6e6f0;font-size:12px;padding:1px 4px;";
      name.addEventListener("change", () => { l.label = name.value.trim(); T.dirty = true; draw(); });
      li.append(name,
        iconBtn("bi-eye", t("app.psg.tour.look"), () => st.viewer?.animate({ yaw: Number(l.az) * DEG, pitch: (90 - Number(l.ze)) * DEG, speed: "4rpm" })),
        iconBtn("bi-box-arrow-in-right", t("app.psg.tour.go"), () => api.goNode(st, idxOf(l.to))),
        iconBtn("bi-x-lg", t("app.psg.tour.remove"), () => { links.splice(i, 1); T.dirty = true; draw(); render(); }));
      ll.appendChild(li);
    });
    nodes.push(ll);

    // nuovo collegamento
    const form = el("form", "oly-form");
    const lbl = el("label", "", t("app.psg.tour.add_to")); lbl.htmlFor = `${uid}_to`;
    const row = el("div", "oly-form-row");
    const sel = el("select"); sel.id = `${uid}_to`;
    st.models.forEach((m, i) => {
      if (i === st.rowIdx) return;
      const o = el("option", "", api.nodeName(m)); o.value = String(m.mod_id); sel.appendChild(o);
    });
    const place = el("button", "tjs-rpanel-addbar-btn" + (T.placeTo != null ? " active" : "")); place.type = "submit";
    place.innerHTML = `<i class="bi bi-cursor" aria-hidden="true"></i>&nbsp;${te(T.placeTo != null ? "app.psg.tour.placing" : "app.psg.tour.place")}`;
    row.append(sel, place);
    form.append(lbl, row);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (T.placeTo != null) { cancelPlace(); return; }
      if (!sel.value) return;
      st.setPickMode?.(false);
      st.anno?.stopDraw();
      T.placeTo = sel.value;
      st.onToolChange?.();
      st.cmdUI?.update?.({ status: t("app.psg.tour.place_hint") });
      render();
    });
    nodes.push(form);

    const bar = el("div", "oly-actions");
    const tg = el("button", "tjs-rpanel-addbar-btn" + (T.show ? " active" : "")); tg.type = "button";
    tg.setAttribute("aria-pressed", String(T.show));
    tg.innerHTML = `<i class="bi ${T.show ? "bi-signpost-2" : "bi-signpost"}" aria-hidden="true"></i> `;
    tg.appendChild(document.createTextNode(t("app.psg.tour.arrows")));
    tg.addEventListener("click", () => { T.show = !T.show; draw(); render(); });
    const rt = el("button", "tjs-rpanel-addbar-btn" + (T.rotate ? " active" : "")); rt.type = "button";
    rt.setAttribute("aria-pressed", String(T.rotate));
    rt.title = t("app.psg.tour.rotate_hint");
    rt.innerHTML = `<i class="bi ${T.rotate ? "bi-arrow-repeat" : "bi-circle-half"}" aria-hidden="true"></i> `;
    rt.appendChild(document.createTextNode(t("app.psg.tour.rotate")));
    rt.addEventListener("click", () => { T.rotate = !T.rotate; T.dirty = true; render(); });
    bar.append(tg, rt);
    nodes.push(bar);

    const save = api.actionsBar(st, T.dirty, async () => {
      // si conserva il resto di psg.tour (plan, keepView…): savePsg fonde solo il primo livello di psg
      const tour0 = api.parseSpec(st.models[0])?.psg?.tour || {};
      const tour = { ...tour0, links: T.links, rotate: T.rotate };
      if (await api.savePsg(st, { tour }, t("app.psg.tour.saved"), st.models[0])) T.dirty = false;
      render();
    });
    if (save) nodes.push(save);
    w.list.replaceChildren(...nodes);
  }

  function cancelPlace() {
    if (T.placeTo == null) return;
    T.placeTo = null;
    st.onToolChange?.();
    render();
  }

  return {
    state: T, load, draw, render, onClick, onSelectMarker, cancelPlace,
    setArrows(on) { T.show = !!on; draw(); },
    get placing() { return T.placeTo != null; },
    get rotate() { return T.rotate; },
  };
}
