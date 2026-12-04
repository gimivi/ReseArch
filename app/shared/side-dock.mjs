// side-dock.mjs — colonna laterale affiancata (2026-12-03), per tutte le App.
//
// Le finestre di destra delle App (ricerca e annotazioni del PDF, finestre di TJS/IFC/OLY, filtri OSD)
// stanno sopra il contenuto. Con l'opzione «Colonna laterale affiancata» (menu Opzioni del pannello,
// template_XXX.mjs) l'area del documento si restringe della larghezza della colonna, quando la colonna
// mostra almeno una finestra: tutto il documento resta visibile a sinistra.
//
// Uso nelle App, dopo aver creato gli elementi (anche più volte, anche più tardi):
//   sideDockRegister(bodyEl, { main: elementoDelDocumento, dock: colonnaDestra })
//   - main: elemento che occupa il pannello (assoluto con left:0, oppure a larghezza piena);
//           con l'opzione attiva prende width: calc(100% - larghezza della colonna). L'App deve
//           ridimensionarsi quando cambia la larghezza di main (ResizeObserver su main).
//   - dock: colonna destra; conta come visibile se mostra almeno un figlio (o, senza figli, se è visibile).
// Il template chiama sideDockReset all'inizio di ogni render, con la preferenza salvata nel pannello
// (savedState.sideDock della configurazione della dashboard).

const KEY = "__raSideDock";

function _st(bodyEl) {
  return bodyEl?.[KEY] ?? null;
}

/** Nuovo render del pannello: dimentica gli elementi del render precedente, imposta l'opzione. */
export function sideDockReset(bodyEl, on) {
  const old = _st(bodyEl);
  if (old) {
    old.mo.disconnect();
    old.ro.disconnect();
    if (old.raf) cancelAnimationFrame(old.raf);
  }
  if (!bodyEl) return;
  const st = {
    on: !!on,
    mains: new Set(),
    docks: new Set(),
    raf: 0,
    mo: new MutationObserver(() => _schedule(bodyEl)),
    ro: new ResizeObserver(() => _schedule(bodyEl)),
  };
  bodyEl[KEY] = st;
  bodyEl.classList.toggle("ra-dock-on", st.on);
  bodyEl.style.setProperty("--ra-dock-w", "0px");
}

/** L'App indica il suo elemento del documento e/o la sua colonna laterale. */
export function sideDockRegister(bodyEl, { main = null, dock = null } = {}) {
  let st = _st(bodyEl);
  if (!st) { sideDockReset(bodyEl, false); st = _st(bodyEl); }
  if (main && !st.mains.has(main)) {
    st.mains.add(main);
    main.classList.add("ra-dock-main");
  }
  if (dock && !st.docks.has(dock)) {
    st.docks.add(dock);
    st.mo.observe(dock, { childList: true, subtree: true, attributes: true,
                          attributeFilter: ["style", "class", "hidden"] });
    st.ro.observe(dock);
  }
  _schedule(bodyEl);
}

/** Il pannello ha una colonna laterale (la voce di menu compare solo allora). */
export function sideDockHas(bodyEl) {
  const st = _st(bodyEl);
  return !!(st && st.docks.size && st.mains.size);
}

export function sideDockIsOn(bodyEl) {
  return !!_st(bodyEl)?.on;
}

export function sideDockSet(bodyEl, on) {
  const st = _st(bodyEl);
  if (!st) return;
  st.on = !!on;
  bodyEl.classList.toggle("ra-dock-on", st.on);
  _schedule(bodyEl);
}

function _schedule(bodyEl) {
  const st = _st(bodyEl);
  if (!st || st.raf) return;
  st.raf = requestAnimationFrame(() => {
    st.raf = 0;
    _apply(bodyEl, st);
  });
}

function _shown(el) {
  return el.offsetWidth > 0 && el.offsetHeight > 0;
}

function _apply(bodyEl, st) {
  let w = 0;
  if (st.on) {
    for (const dock of st.docks) {
      if (!dock.isConnected || !_shown(dock)) continue;
      const kids = Array.from(dock.children);
      if (kids.length && !kids.some(_shown)) continue;
      w = Math.max(w, dock.offsetWidth);
    }
  }
  bodyEl.style.setProperty("--ra-dock-w", `${w}px`);
}
