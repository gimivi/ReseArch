// ui/modal_workpackages.js
// Richiede global: Tabulator, Bootstrap (Modal), user, research

(function () {
  "use strict";

  const t = window.t;

  const modalEl = document.getElementById("modalWorkpackages");
  const tableEl = document.getElementById("workpackagesTable");
  const btnAdd = document.getElementById("btnWpAdd");
  const btnDel = document.getElementById("btnWpDelete");

  const modalLongEl = document.getElementById("modalWpLongTextEditor");
  const longTitleEl = document.getElementById("wpLongTextTitle");
  const longValueEl = document.getElementById("wpLongTextValue");
  const longHintEl  = document.getElementById("wpLongTextHint");
  const btnLongSave = document.getElementById("btnWpLongTextSave");

  const modalCreateEl = document.getElementById("modalWpCreate");
  const btnCreate = document.getElementById("btnCreateWp");
  const newErrEl = document.getElementById("newWpError");

  if (!modalEl || !tableEl) return;

  const API_URL = "ui/modal_workpackages_tools.php";

  let table = null;
  let longEditCtx = null; // {row, field}

  const WP_SHOW_LABELS = {
    0: t("visibility.author.@"),
    1: t("visibility.workgroup"),
    2: t("visibility.research.@"),
    3: t("visibility.dissemination"),
    4: t("visibility.public"),
    5: t("visibility.guests"),
  };

  function apiFetch(opts = {}) {
    return fetch(API_URL, {
      credentials: "same-origin",
      method: opts.method || "POST",
      headers: { "Content-Type": "application/json" },
      body: opts.body ? JSON.stringify(opts.body) : null,
    }).then(async (r) => {
      const data = await r.json().catch(() => null);
      if (!r.ok || !data) throw new Error((data && data.error) || t("errors.server_status", { status: r.status }));
      if (!data.success) throw new Error(data.error || t("modal.workpackages.error.failed"));
      return data;
    });
  }

  function apiList() {
    const url = `${API_URL}?action=list`;
    return fetch(url, { credentials: "same-origin" })
      .then(r => r.json())
      .then(j => {
        if (!j || !j.success) throw new Error((j && j.error) || t("modal.workpackages.error.list"));
        return j.data || [];
      });
  }

  // folder_name: max 30, no spazi, solo A-Z a-z 0-9 _
  function normalizeFolderNameClient(name) {
    if (name == null) return "";
    name = String(name).trim();
    if (name === "") return null;
    if (/\s/.test(name)) return null;
    if (!/^[A-Za-z0-9_]{1,30}$/.test(name)) return null;

    const first = name.charAt(0);
    if (/[a-z]/.test(first)) name = first.toUpperCase() + name.slice(1);
    return name;
  }

  function escapeHtml(s) {
    return String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function previewFormatter(cell) {
    const v = cell.getValue();
    if (v == null) return "";
    const s = String(v);
    const max = 60;
    const short = s.length > max ? (s.slice(0, max) + "…") : s;
    return `<div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(short)}</div>`;
  }

  function tooltipFull(cell) {
    const v = cell.getValue();
    return (v == null || v === "") ? "" : String(v);
  }

  function showLongEditor(row, field, title, hint) {
    longEditCtx = { row, field };
    longTitleEl.textContent = title || t("modal.workpackages.long.title");
    longValueEl.value = row.getData()[field] ?? "";
    longHintEl.textContent = hint || "";
    new bootstrap.Modal(modalLongEl).show();
  }

  async function saveRowUpdate(row) {
    const d = row.getData();

    // normalize wp_folder_name
    if (typeof d.wp_folder_name === "string") {
      const norm = normalizeFolderNameClient(d.wp_folder_name);
      if (norm === null) throw new Error(t("modal.workpackages.error.folder_invalid.@"));
      if (norm !== d.wp_folder_name) await row.update({ wp_folder_name: norm });
    }

    await apiFetch({
      body: {
        action: "update",
        wp_id: d.wp_id,
        wp_folder_name: d.wp_folder_name,
        wp_title: d.wp_title ?? "",
        wp_subtitle: d.wp_subtitle ?? "",
        wp_abstract: d.wp_abstract ?? "",
        wp_caption: d.wp_caption ?? "",
        wp_ord: Number(d.wp_ord ?? 0),
        wp_show: Number(d.wp_show ?? 0),
        wp_share: Number(d.wp_share ?? 0),
      },
    });
  }

  function initTable() {
    table = new Tabulator(tableEl, {
      layout: "fitColumns",
      height: "60vh",
      placeholder: t("workpackages.none.@"),
      reactiveData: true,
      index: "wp_id",      // per table.selectRow(wp_id) dopo la creazione
      selectableRows: 1,   // Tabulator 6: «selectable» non esiste più

      columns: [
        { title: "wp_id", field: "wp_id", width: 90, hozAlign: "right", headerSort: true },

        {
          title: t("common.folder"),
          field: "wp_folder_name",
          editor: "input",
          validator: [
            { type: "required" },
            { type: (cell, value) => normalizeFolderNameClient(value) !== null },
          ],
          tooltip: tooltipFull,
          cellEdited: async (cell) => {
            try { await saveRowUpdate(cell.getRow()); }
            catch (e) { alert(e.message); cell.restoreOldValue(); }
          },
        },

        { title: t("common.order"), field: "wp_ord", width: 90, editor: "number", headerSort: true,
          cellEdited: async (cell) => {
            try { await saveRowUpdate(cell.getRow()); }
            catch (e) { alert(e.message); cell.restoreOldValue(); }
          }
        },

        {
          title: t("common.visibility"),
          field: "wp_show",
          width: 150,
          editor: "list",
          editorParams: {
            values: [
              { label: WP_SHOW_LABELS[0], value: 0 },
              { label: WP_SHOW_LABELS[1], value: 1 },
              { label: WP_SHOW_LABELS[2], value: 2 },
              { label: WP_SHOW_LABELS[3], value: 3 },
              { label: WP_SHOW_LABELS[4], value: 4 },
              { label: WP_SHOW_LABELS[5], value: 5 },
            ]
          },
          formatter: (cell) => WP_SHOW_LABELS[Number(cell.getValue())] ?? "",
          cellEdited: async (cell) => {
            try { await saveRowUpdate(cell.getRow()); }
            catch (e) { alert(e.message); cell.restoreOldValue(); }
          },
        },

        { title: t("common.title"), field: "wp_title", editor: "input", headerSort: true, tooltip: tooltipFull,
          cellEdited: async (cell) => {
            try { await saveRowUpdate(cell.getRow()); }
            catch (e) { alert(e.message); cell.restoreOldValue(); }
          }
        },

        {
          title: t("common.subtitle"),
          field: "wp_subtitle",
          formatter: previewFormatter,
          tooltip: tooltipFull,
          cellClick: (e, cell) => showLongEditor(cell.getRow(), "wp_subtitle", t("modal.workpackages.long.edit_subtitle"), t("modal.workpackages.long.hint")),
        },

        {
          title: t("modal.workpackages.col.abstract"),
          field: "wp_abstract",
          formatter: previewFormatter,
          tooltip: tooltipFull,
          cellClick: (e, cell) => showLongEditor(cell.getRow(), "wp_abstract", t("modal.workpackages.long.edit_abstract"), t("modal.workpackages.long.hint")),
        },

        {
          title: t("modal.workpackages.col.caption"),
          field: "wp_caption",
          formatter: previewFormatter,
          tooltip: tooltipFull,
          cellClick: (e, cell) => showLongEditor(cell.getRow(), "wp_caption", t("modal.workpackages.long.edit_caption"), t("modal.workpackages.long.hint")),
        },

        { title: t("modal.workpackages.col.wpl.@"), field: "wpl_name", width: 170, headerSort: true, tooltip: tooltipFull },
        { title: "wp_perm", field: "wp_perm", width: 110, headerSort: true },
      ],
    });

    // Tabulator 6: i callback di selezione sono eventi (table.on), non opzioni del costruttore
    table.on("rowSelectionChanged", (data, rows) => {
      const one = !!(rows && rows.length === 1);
      btnDel.disabled = !one;
      if (btnMove) btnMove.disabled = !one;
      if (btnSetWpl) btnSetWpl.disabled = !one;
    });
  }

  // Save long text
  btnLongSave?.addEventListener("click", async () => {
    if (!longEditCtx) return;
    const { row, field } = longEditCtx;
    try {
      await row.update({ [field]: longValueEl.value });
      await saveRowUpdate(row);
      bootstrap.Modal.getInstance(modalLongEl)?.hide();
    } catch (e) {
      alert(e.message);
    }
  });

  function resetCreateForm() {
    newErrEl.classList.add("d-none");
    newErrEl.textContent = "";
    document.getElementById("newWpFolderName").value = "";
    document.getElementById("newWpTitle").value = "";
    document.getElementById("newWpSubtitle").value = "";
    document.getElementById("newWpAbstract").value = "";
    document.getElementById("newWpCaption").value = "";
    document.getElementById("newWpOrd").value = "0";
    document.getElementById("newWpShow").value = "0";
  }

  btnAdd?.addEventListener("click", () => {
    resetCreateForm();
    new bootstrap.Modal(modalCreateEl).show();
  });

  btnCreate?.addEventListener("click", async () => {
    const folder = normalizeFolderNameClient(document.getElementById("newWpFolderName").value);
    const wp_title = document.getElementById("newWpTitle").value || "";
    const wp_subtitle = document.getElementById("newWpSubtitle").value || "";
    const wp_abstract = document.getElementById("newWpAbstract").value || "";
    const wp_caption = document.getElementById("newWpCaption").value || "";
    const wp_ord = Number(document.getElementById("newWpOrd").value || 0);
    const wp_show = Number(document.getElementById("newWpShow").value || 0);

    if (folder === null) {
      newErrEl.textContent = t("modal.workpackages.error.folder_invalid.@");
      newErrEl.classList.remove("d-none");
      return;
    }
    if (!wp_title.trim()) {
      newErrEl.textContent = t("modal.workpackages.error.title_required");
      newErrEl.classList.remove("d-none");
      return;
    }

    try {
      const res = await apiFetch({
        body: {
          action: "create",
          wp_folder_name: folder,
          wp_title,
          wp_subtitle,
          wp_abstract,
          wp_caption,
          wp_ord,
          wp_show,
        },
      });

      if (table) {
        table.addData([res.data], true);
        table.selectRow(res.data.wp_id);
      }
      bootstrap.Modal.getInstance(modalCreateEl)?.hide();
    } catch (e) {
      newErrEl.textContent = e.message;
      newErrEl.classList.remove("d-none");
    }
  });

  btnDel?.addEventListener("click", async () => {
    if (!table) return;
    const rows = table.getSelectedRows();
    if (!rows || rows.length !== 1) return;

    const row = rows[0];
    const d = row.getData();

    const ok = confirm(t("modal.workpackages.confirm_delete.@", { title: d.wp_title ?? "" }));
    if (!ok) return;

    try {
      await apiFetch({ body: { action: "delete", wp_id: d.wp_id } });
      row.delete();
      btnDel.disabled = true;
    } catch (e) {
      alert(e.message);
    }
  });

  // ---------------- Sposta in… ----------------
  // Il pulsante «Sposta» resta spento finché un controllo bloccante non è risolto
  // (i controlli li fa ui/modal_workpackages_tools.php, action move_check, e li rifà al momento di spostare).

  const btnMove = document.getElementById("btnWpMove");
  const modalMoveEl = document.getElementById("modalWpMove");
  const moveWpNameEl = document.getElementById("wpMoveWpName");
  const moveTargetEl = document.getElementById("wpMoveTarget");
  const moveChecksEl = document.getElementById("wpMoveChecks");
  const moveErrEl = document.getElementById("wpMoveError");
  const btnMoveRecheck = document.getElementById("btnWpMoveRecheck");
  const btnMoveDo = document.getElementById("btnWpMoveDo");

  const canMoveWp = (window.user?.user_type === "X") || (window.research?.res_perm === "P");
  if (btnMove && canMoveWp) btnMove.classList.remove("d-none");

  let moveCtx = null;   // { row, wp_id }
  let moveSeq = 0;      // risposte vecchie dei controlli da scartare

  const MOVE_STATUS = {
    ok:    { icon: "bi-check-circle-fill", cls: "text-success" },
    block: { icon: "bi-x-circle-fill", cls: "text-danger" },
    warn:  { icon: "bi-exclamation-triangle-fill", cls: "text-warning" },
  };

  function moveShowError(msg) {
    moveErrEl.textContent = msg || "";
    moveErrEl.classList.toggle("d-none", !msg);
  }

  function moveKind(k) {
    return t(`modal.workpackages.move.kind.${k}`);
  }

  function moveUserItem(it) {
    const perm = it.perm ? t("modal.workpackages.move.item.has_perm.@", { role: t(`role.${it.perm}.@`) })
                         : t("modal.workpackages.move.item.no_perm.@");
    return `${escapeHtml(it.name)} <span class="text-muted">— ${escapeHtml(perm)}</span>`;
  }

  function moveLinkItem(it) {
    return escapeHtml(t("modal.workpackages.move.item.link.@", {
      kind: moveKind(it.kind), item: it.item ?? "",
      other_kind: moveKind(it.other_kind), other: it.other ?? "",
      wp: it.wp ?? "", res: it.res ?? "",
    }));
  }

  function moveItemsHtml(c) {
    let list = c.items || [];
    let head = "";
    switch (c.id) {
      case "pi": case "pi_admin": case "wpl": case "members": case "authors":
        list = list.map(moveUserItem); break;
      case "folder":
        list = list.map(it => escapeHtml(t(`modal.workpackages.move.item.folder_${it.kind}`, { name: it.name }))); break;
      case "links_in": case "links_in_other": case "links_out": case "links_out_other":
        list = list.map(moveLinkItem); break;
      case "urls":
        if (c.status !== "ok") head = `<div class="small">${escapeHtml(t("modal.workpackages.move.item.url_path"))} <code>${escapeHtml(c.items.path)}</code></div>`;
        list = (c.items.list || []).map(it => escapeHtml(t("modal.workpackages.move.item.url.@", {
          kind: moveKind(it.kind), name: it.name ?? "", wp: it.wp ?? "", res: it.res ?? "",
        })));
        break;
      case "source_dir":
        list = list.map(it => `<code>${escapeHtml(it.name)}</code>`); break;
      case "live":
        list = list.map(it => `${escapeHtml(it.name)} <span class="text-muted">— ${escapeHtml(it.last_seen ?? "")}</span>`); break;
      default:
        list = [];
    }
    if (!list.length) return head;
    return head + `<ul class="small mb-0 mt-1">${list.map(li => `<li>${li}</li>`).join("")}</ul>`;
  }

  function renderMoveChecks(res) {
    const html = (res.checks || []).map(c => {
      const st = MOVE_STATUS[c.status] || MOVE_STATUS.warn;
      const fix = c.status === "ok" ? "" :
        `<div class="small text-muted mt-1">${escapeHtml(t(`modal.workpackages.move.fix.${c.id}.@`))}</div>`;
      return `
        <li class="list-group-item">
          <div class="d-flex gap-2 align-items-start">
            <i class="bi ${st.icon} ${st.cls}" aria-hidden="true"></i>
            <div class="flex-grow-1">
              <span class="visually-hidden">${escapeHtml(t(`modal.workpackages.move.status.${c.status}`))}:</span>
              ${escapeHtml(t(`modal.workpackages.move.check.${c.id}.@`))}
              ${fix}
              ${moveItemsHtml(c)}
            </div>
          </div>
        </li>`;
    }).join("");
    const summary = res.can_move
      ? `<div class="alert alert-success mt-3 mb-0">${escapeHtml(t("modal.workpackages.move.ready.@"))}</div>`
      : `<div class="alert alert-warning mt-3 mb-0">${escapeHtml(t("modal.workpackages.move.not_ready"))}</div>`;
    moveChecksEl.innerHTML = `<ul class="list-group">${html}</ul>${summary}`;
  }

  async function runMoveCheck() {
    btnMoveDo.disabled = true;
    moveShowError("");
    const target = Number(moveTargetEl.value || 0);
    btnMoveRecheck.disabled = !target;
    if (!moveCtx || !target) { moveChecksEl.innerHTML = ""; return; }

    const seq = ++moveSeq;
    moveChecksEl.innerHTML = `<div class="small text-muted">${escapeHtml(t("modal.workpackages.move.checking"))}</div>`;
    try {
      const res = await apiFetch({ body: { action: "move_check", wp_id: moveCtx.wp_id, target_res_id: target } });
      if (seq !== moveSeq) return;
      renderMoveChecks(res.data || {});
      btnMoveDo.disabled = !(res.data && res.data.can_move);
    } catch (e) {
      if (seq !== moveSeq) return;
      moveChecksEl.innerHTML = "";
      moveShowError(e.message);
    }
  }

  btnMove?.addEventListener("click", async () => {
    if (!table) return;
    const rows = table.getSelectedRows();
    if (!rows || rows.length !== 1) return;
    const d = rows[0].getData();
    moveCtx = { row: rows[0], wp_id: d.wp_id };
    moveWpNameEl.textContent = `${d.wp_title ?? ""} (${d.wp_folder_name ?? ""})`;
    moveChecksEl.innerHTML = "";
    moveShowError("");
    btnMoveDo.disabled = true;
    btnMoveRecheck.disabled = true;
    moveTargetEl.innerHTML = "";

    try {
      const r = await fetch(`${API_URL}?action=move_targets`, { credentials: "same-origin" }).then(x => x.json());
      if (!r || !r.success) throw new Error((r && r.error) || t("modal.workpackages.error.failed"));
      const opts = [`<option value="">${escapeHtml(t("modal.workpackages.move.choose.@"))}</option>`]
        .concat((r.data || []).map(x => `<option value="${Number(x.res_id)}">${escapeHtml(`${x.res_year ?? ""} — ${x.res_title ?? ""}`)}</option>`));
      moveTargetEl.innerHTML = opts.join("");
      if (!(r.data || []).length) moveShowError(t("modal.workpackages.move.no_targets.@"));
    } catch (e) {
      moveShowError(e.message);
    }
    new bootstrap.Modal(modalMoveEl).show();
  });

  moveTargetEl?.addEventListener("change", runMoveCheck);
  btnMoveRecheck?.addEventListener("click", runMoveCheck);

  btnMoveDo?.addEventListener("click", async () => {
    if (!moveCtx) return;
    const target = Number(moveTargetEl.value || 0);
    if (!target) return;
    const targetLabel = moveTargetEl.options[moveTargetEl.selectedIndex]?.text ?? "";
    if (!confirm(t("modal.workpackages.move.confirm.@", { wp: moveWpNameEl.textContent, res: targetLabel }))) return;

    btnMoveDo.disabled = true;
    try {
      const res = await apiFetch({ body: { action: "move", wp_id: moveCtx.wp_id, target_res_id: target } });
      moveCtx.row.delete();
      btnDel.disabled = true;
      btnMove.disabled = true;
      bootstrap.Modal.getInstance(modalMoveEl)?.hide();
      alert(t("modal.workpackages.move.done.@", { res: res.data?.res_title ?? targetLabel }));
      moveCtx = null;
    } catch (e) {
      runMoveCheck();   // la situazione può essere cambiata: controlli di nuovo
      moveShowError(e.message);
    }
  });

  // ---------------- Cambia WP Leader ----------------
  // Amministratore o PI. Un solo WP Leader: il nuovo diventa W sul WP (e sulla ricerca, se era I);
  // il precedente diventa I sul WP e resta W sulla ricerca (modal_workpackages_tools.php, set_wpl).

  const btnSetWpl = document.getElementById("btnWpSetWpl");
  const modalSetWplEl = document.getElementById("modalWpSetWpl");
  const setWplWpTitleEl = document.getElementById("setWplWpTitle");
  const setWplCurrentEl = document.getElementById("setWplCurrent");
  const setWplUserEl = document.getElementById("setWplUser");
  const setWplErrEl = document.getElementById("setWplError");
  const btnSetWplSave = document.getElementById("btnSetWplSave");
  let setWplRow = null;

  if (btnSetWpl && canMoveWp) btnSetWpl.classList.remove("d-none");

  function setWplError(msg) {
    setWplErrEl.textContent = msg || "";
    setWplErrEl.classList.toggle("d-none", !msg);
  }

  btnSetWpl?.addEventListener("click", async () => {
    if (!table) return;
    const rows = table.getSelectedRows();
    if (!rows || rows.length !== 1) return;
    setWplRow = rows[0];
    const d = setWplRow.getData();
    setWplWpTitleEl.textContent = `${d.wp_title ?? ""} (${d.wp_folder_name ?? ""})`;
    setWplCurrentEl.textContent = d.wpl_name || t("modal.workpackages.wpl.none.@");
    setWplUserEl.innerHTML = "";
    btnSetWplSave.disabled = true;
    setWplError("");
    try {
      const r = await fetch(`${API_URL}?action=wpl_candidates`, { credentials: "same-origin" }).then(x => x.json());
      if (!r || !r.success) throw new Error((r && r.error) || t("modal.workpackages.error.failed"));
      const list = r.data || [];
      setWplUserEl.innerHTML = [`<option value="">${escapeHtml(t("modal.workpackages.wpl.choose"))}</option>`]
        .concat(list.map(u => {
          const note = u.res_perm === "I" ? ` — ${t("modal.workpackages.wpl.will_promote.@")}` : "";
          const cur = Number(u.user_id) === Number(d.wpl_id) ? " disabled" : "";
          return `<option value="${Number(u.user_id)}"${cur}>${escapeHtml((u.name || ("#" + u.user_id)) + note)}</option>`;
        }))
        .join("");
      if (!list.length) setWplError(t("modal.workpackages.wpl.no_candidates.@"));
    } catch (e) {
      setWplError(e.message);
    }
    new bootstrap.Modal(modalSetWplEl).show();
  });

  setWplUserEl?.addEventListener("change", () => { btnSetWplSave.disabled = !setWplUserEl.value; });

  btnSetWplSave?.addEventListener("click", async () => {
    if (!setWplRow || !setWplUserEl.value) return;
    const d = setWplRow.getData();
    const newName = setWplUserEl.options[setWplUserEl.selectedIndex]?.text ?? "";
    if (!confirm(t("modal.workpackages.wpl.confirm.@", { title: d.wp_title ?? "", name: newName }))) return;
    btnSetWplSave.disabled = true;
    try {
      const res = await apiFetch({ body: { action: "set_wpl", wp_id: d.wp_id, user_id: Number(setWplUserEl.value) } });
      await setWplRow.update({ wpl_id: res.data.wpl_id, wpl_name: res.data.wpl_name });
      bootstrap.Modal.getInstance(modalSetWplEl)?.hide();
    } catch (e) {
      setWplError(e.message);
      btnSetWplSave.disabled = false;
    }
  });

  modalEl.addEventListener("shown.bs.modal", async () => {
    try {
      if (!table) initTable();
      const rows = await apiList();
      table.replaceData(rows);
      setTimeout(() => table && table.redraw(true), 60);
    } catch (e) {
      alert(e.message);
    }
  });

})();
