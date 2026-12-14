// app/shared/remote-menus.mjs — i menu di un pannello per il cellulare (_doc/arch-iot-dispositivi.md §13.7)
//
// Uguale per tutte le App: toolbar, menu sinistro e menu destro li costruisce template_XXX.mjs.
//   - toolbar: letta dal DOM (.panel-toolbar), così ha anche lo stato attuale dei pulsanti
//     (classe active, disabled); eseguire = clic sull'elemento vero;
//   - menu sinistro e destro: dalle stesse funzioni che li ricostruiscono a ogni apertura
//     (panel._raRemoteMenus.left()/right(), messe da template_XXX.mjs); eseguire = onClick.
// Eco sullo schermo: il menu aperto sul cellulare si apre anche sul pannello (dropdown Bootstrap)
// con la voce evidenziata; ▲ ▼ Invio Esc del cellulare lo scorrono.

const _txt = (el) => (el?.getAttribute?.('aria-label') || el?.title || el?.textContent || '').replace(/\s+/g, ' ').trim();

function _icon(el) {
  const i = el?.querySelector?.('i.bi, i[class*="bi-"]');
  const cls = [...(i?.classList ?? [])].find((c) => c.startsWith('bi-'));
  return cls ?? '';
}

/**
 * Menu del pannello: { groups, actions, echoes }.
 *   groups  per il cellulare (solo testo e stato);
 *   actions Map id → funzione che esegue la voce;
 *   echoes  Map id → { toggle } per aprire quel menu sullo schermo.
 */
export function remoteBuildMenus(panel) {
  const groups = [];
  const actions = new Map();
  const echoes = new Map();
  const host = panel?._raRemoteMenus;

  // ── toolbar ────────────────────────────────────────────────────────────
  const tb = host?.toolbarEl ?? panel?.querySelector?.('.panel-toolbar');
  const tbItems = [];
  let n = 0;
  for (const el of tb?.children ?? []) {
    if (el.classList.contains('toolbar-divider')) { tbItems.push({ sep: true }); continue; }
    if (el.classList.contains('toolbar-spacer')) continue;
    if (el.classList.contains('dropdown')) {
      const toggle = el.querySelector(':scope > button');
      if (!toggle) continue;
      const id = `tb.${n++}`;
      const sub = [];
      let k = 0;
      for (const a of el.querySelectorAll(':scope > ul a.dropdown-item')) {
        const sid = `${id}.${k++}`;
        sub.push({ id: sid, label: _txt(a), icon: _icon(a), active: a.classList.contains('active'), disabled: a.classList.contains('disabled') });
        actions.set(sid, () => a.click());
      }
      tbItems.push({ id, label: _txt(toggle), icon: _icon(toggle), disabled: !!toggle.disabled, sub });
      echoes.set(id, { toggle });
      continue;
    }
    if (el.tagName === 'BUTTON') {
      const id = `tb.${n++}`;
      tbItems.push({
        id, label: _txt(el), icon: _icon(el),
        active: el.classList.contains('active') || el.getAttribute('aria-pressed') === 'true',
        disabled: !!el.disabled,
      });
      actions.set(id, () => el.click());
    }
  }
  while (tbItems.length && tbItems[0].sep) tbItems.shift();
  while (tbItems.length && tbItems.at(-1).sep) tbItems.pop();
  if (tbItems.length) groups.push({ id: 'tb', label: '', items: tbItems });

  // ── menu sinistro e destro ─────────────────────────────────────────────
  for (const side of ['left', 'right']) {
    let menu = null;
    try { menu = host?.[side]?.(); } catch (e) { console.warn('[remote] menu', side, e); }
    if (!menu) continue;
    const items = [];
    let k = 0;
    for (const it of menu.items ?? []) {
      if (!it) continue;
      if (it.type === 'divider') { if (items.length && !items.at(-1).sep) items.push({ sep: true }); continue; }
      const id = `${side}.${k++}`;
      let label = it.label ?? it.id ?? '';
      if (typeof it.getValue === 'function') {
        try { const v = it.getValue(); if (v != null) label = `${it.label}: ${v}`; } catch { /* noop */ }
      }
      items.push({ id, label: String(label), active: !!it.active, disabled: !!it.disabled });
      if (typeof it.onClick === 'function') actions.set(id, () => it.onClick());
    }
    while (items.length && items.at(-1).sep) items.pop();
    groups.push({ id: side, label: String(menu.title ?? ''), items });
    const toggle = host?.[`${side}El`]?.querySelector?.('button.dropdown-toggle');
    if (toggle) echoes.set(side, { toggle });
  }
  return { groups, actions, echoes };
}

// ─────────────────────────────────────────────────────────────────────────────
// Eco sullo schermo
// ─────────────────────────────────────────────────────────────────────────────
let _styled = false;
function _style() {
  if (_styled) return;
  _styled = true;
  const st = document.createElement('style');
  st.textContent = '.ra-remote-hl{outline:3px solid #fd7e14 !important;outline-offset:-3px;background:var(--bs-dropdown-link-hover-bg,#e9ecef);}';
  document.head.append(st);
}

/** Menu aperto sullo schermo per un collegamento: open(toggle), move(step), enter(), close(). */
export function remoteCreateEcho() {
  let toggle = null, idx = -1;
  const Dropdown = () => window.bootstrap?.Dropdown;
  const menuEl = () => toggle?.parentElement?.querySelector(':scope > .dropdown-menu');
  const anchors = () => [...(menuEl()?.querySelectorAll('a.dropdown-item') ?? [])];
  const paint = () => {
    anchors().forEach((a, i) => a.classList.toggle('ra-remote-hl', i === idx));
    anchors()[idx]?.scrollIntoView?.({ block: 'nearest' });
  };
  const isOpen = () => !!toggle && toggle.isConnected && toggle.getAttribute('aria-expanded') === 'true';
  const api = {
    get open() { return isOpen(); },
    get index() { return idx; },
    show(t) {
      _style();
      if (toggle && toggle !== t) api.close();
      toggle = t;
      idx = -1;
      try { Dropdown()?.getOrCreateInstance(t).show(); } catch (e) { console.warn('[remote] eco', e); }
      return api.move(1);
    },
    /** Sposta l'evidenza saltando le voci disabilitate. Restituisce l'indice. */
    move(step) {
      const list = anchors();
      if (!list.length) return -1;
      let i = idx === -1 ? (step > 0 ? -1 : 0) : idx;
      for (let n = 0; n < list.length; n++) {
        i = (i + step + list.length) % list.length;
        if (!list[i].classList.contains('disabled')) break;
      }
      idx = i;
      paint();
      return idx;
    },
    enter() {
      const a = anchors()[idx];
      if (!a || a.classList.contains('disabled')) return false;
      a.classList.remove('ra-remote-hl');
      a.click();                 // Bootstrap chiude il menu dopo il clic su una voce
      toggle = null; idx = -1;
      return true;
    },
    close() {
      anchors().forEach((a) => a.classList.remove('ra-remote-hl'));
      if (toggle?.isConnected) { try { Dropdown()?.getInstance(toggle)?.hide(); } catch { /* noop */ } }
      toggle = null; idx = -1;
    },
  };
  return api;
}
