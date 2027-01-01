// app/shared/sqlite-new.mjs
// Finestra «Nuovo database SQLite» (2026-12-31, App SQT — _doc/module-sqt-sqlite.md §6), usata dalla finestra
// Modelli (ui/modal_models.js) e dal menu destro del pannello SQT (app/model_SQT.mjs, con l'oggetto: il modello
// nuovo si collega all'oggetto). Il server (ui/modal_models_tools.php, action sqlite_new) copia il file di
// partenza nella sottocartella del WP e crea il modello.
//
//   openSqliteNewDialog({ objId?, onCreated?(data) })   data = { mod_id, filename, linked }

import { t, te } from './i18n.mjs';

const API = 'ui/modal_models_tools.php';
const FOLDERS_API = 'ui/modal_sub_folders_tools.php?action=list';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Nome del file dal nome del modello: lettere senza accenti, cifre, trattino basso. */
function fileFromName(name) {
  const base = String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
  return base ? `${base}.sqlite` : '';
}

export async function openSqliteNewDialog({ objId = 0, onCreated = null } = {}) {
  let folders = [];
  try {
    const r = await fetch(FOLDERS_API, { credentials: 'same-origin' });
    const j = await r.json();
    folders = j?.data?.items || [];
  } catch { /* elenco vuoto: messaggio sotto */ }

  const uid = `sqtNew${Date.now()}`;
  const el = document.createElement('div');
  el.className = 'modal fade';
  el.tabIndex = -1;
  el.setAttribute('aria-labelledby', `${uid}Title`);
  el.innerHTML = `
    <div class="modal-dialog">
      <div class="modal-content bg-body text-body">
        <div class="modal-header">
          <h5 class="modal-title" id="${uid}Title">${te('sqlite_new.title')}</h5>
          <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="${te('common.close')}"></button>
        </div>
        <form class="modal-body" novalidate>
          <div class="mb-2">
            <label class="form-label small" for="${uid}Type">${te('sqlite_new.type')}</label>
            <select class="form-select form-select-sm" id="${uid}Type">
              <option value="lettura">${te('sqlite_new.type.lettura')}</option>
              <option value="glossario">${te('sqlite_new.type.glossario')}</option>
              <option value="vuoto">${te('sqlite_new.type.vuoto')}</option>
            </select>
            <div class="form-text text-muted" id="${uid}TypeHelp"></div>
          </div>
          <div class="mb-2">
            <label class="form-label small" for="${uid}Name">${te('sqlite_new.name')}</label>
            <input type="text" class="form-control form-control-sm" id="${uid}Name" maxlength="200" required>
          </div>
          <div class="mb-2">
            <label class="form-label small" for="${uid}Folder">${te('sqlite_new.folder')}</label>
            <select class="form-select form-select-sm" id="${uid}Folder">
              ${folders.map(f => `<option value="${esc(f.folder_id)}">${esc(f.folder_name)}</option>`).join('')}
            </select>
            ${folders.length ? '' : `<div class="form-text text-danger">${te('sqlite_new.no_folders.@')}</div>`}
          </div>
          <div class="mb-2">
            <label class="form-label small" for="${uid}File">${te('sqlite_new.file')}</label>
            <input type="text" class="form-control form-control-sm" id="${uid}File" maxlength="120" required
                   pattern="[A-Za-z0-9_\\-\\.]+" aria-describedby="${uid}FileHelp">
            <div class="form-text text-muted" id="${uid}FileHelp">${te('sqlite_new.file_help')}</div>
          </div>
          ${objId ? `<div class="small text-muted">${te('sqlite_new.linked_hint')}</div>` : ''}
          <div class="small text-danger mt-2" role="alert" id="${uid}Err"></div>
        </form>
        <div class="modal-footer">
          <button type="button" class="btn btn-secondary btn-sm" data-bs-dismiss="modal">${te('common.cancel')}</button>
          <button type="button" class="btn btn-primary btn-sm" id="${uid}Ok" ${folders.length ? '' : 'disabled'}>${te('sqlite_new.create')}</button>
        </div>
      </div>
    </div>`;
  document.body.appendChild(el);

  const $ = (id) => el.querySelector(`#${uid}${id}`);
  const typeEl = $('Type'), nameEl = $('Name'), fileEl = $('File'), errEl = $('Err'), okBtn = $('Ok');
  let fileTouched = false;
  const showTypeHelp = () => { $('TypeHelp').textContent = t(`sqlite_new.type_help.${typeEl.value}`); };
  showTypeHelp();
  typeEl.addEventListener('change', showTypeHelp);
  nameEl.addEventListener('input', () => { if (!fileTouched) fileEl.value = fileFromName(nameEl.value); });
  fileEl.addEventListener('input', () => { fileTouched = true; });

  const modal = new window.bootstrap.Modal(el);
  el.addEventListener('shown.bs.modal', () => nameEl.focus(), { once: true });
  el.addEventListener('hidden.bs.modal', () => el.remove(), { once: true });

  const submit = async () => {
    errEl.textContent = '';
    const body = {
      action: 'sqlite_new',
      type: typeEl.value,
      mod_name: nameEl.value.trim(),
      folder_id: Number($('Folder').value) || 0,
      filename: fileEl.value.trim(),
      obj_id: objId || 0,
    };
    if (!body.mod_name) { errEl.textContent = t('sqlite_new.err.name'); nameEl.focus(); return; }
    if (!body.filename) { errEl.textContent = t('sqlite_new.err.file'); fileEl.focus(); return; }
    okBtn.disabled = true;
    try {
      const r = await fetch(API, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.success) throw new Error(j?.error || j?.message || `HTTP ${r.status}`);
      modal.hide();
      onCreated?.(j.data);
    } catch (e) {
      errEl.textContent = e.message;
      okBtn.disabled = false;
    }
  };
  okBtn.addEventListener('click', submit);
  el.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  modal.show();
}
