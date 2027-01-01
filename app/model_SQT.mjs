// model_SQT.mjs
// App SQT — database SQLite che sono modelli di un oggetto (_doc/module-sqt-sqlite.md).
//
// Usa il motore di MYS (model_MYS.mjs): griglia, modifica a doppio clic, ricerca, colonne, footer e i nodi dei
// flow DBS/MYS/*. Il server è api/sqlite_grid.php (stesso protocollo di api/grid.php, più action 'tables').
// Qui si aggiunge solo:
//   - il menu delle tabelle e delle viste del file (MYS: un modello per tabella; SQT: le legge dal file);
//   - colonne predefinite dallo schema (anche per le tabelle vuote) e busKey predefinito = chiave della tabella;
//   - il menu destro: informazioni sul file (formato, tipo, profilo, righe per tabella), scarica il file, copia di
//     sicurezza, nuovo database collegato a questo oggetto (app/shared/sqlite-new.mjs).
//
// mod_spec (tutto facoltativo):
// {
//   "table":   "v_proposte",                         // tabella aperta all'inizio (senza: la prima)
//   "tables":  ["v_proposte", "entity", ...],        // voci del menu (senza: tutte, tranne quelle interne)
//   "pageSize": 50, "limit": 2000,                   // per tutte le tabelle
//   "where": [...], "orderBy": [...],                // solo per la tabella principale (le applica il server)
//   per una tabella, come oggetto {tabella: valore}, o come valore semplice per la tabella principale:
//   "columns", "fields", "searchFields", "busKey", "editable", "stamp", "actions" (questi tre li usa il server)
//   "readonly": true                                 // nessuna modifica, anche per chi potrebbe
// }

import MYS from './model_MYS.mjs';
import { t, te, formatNumber } from './shared/i18n.mjs';
import { openSqliteNewDialog } from './shared/sqlite-new.mjs';
import { reloadObjectPanel } from './template_XXX.mjs';

const SQT_KEY  = '__SQT_STATE__';
const API_URL  = 'api/sqlite_grid.php';

export default {

  async renderBody(ctx) {
    const { bodyEl, models, signal } = ctx;
    const arr = Array.isArray(models) ? models : [];
    if (!arr.length) { bodyEl.textContent = t('app.sqt.no_models.@'); return; }

    // ── Schema di ogni file: tabelle, colonne, chiave, permessi ─────────────
    const files = [];
    for (const m of arr) {
      const spec   = _parseSpec(m);
      const apiUrl = spec.apiUrl || API_URL;
      try {
        files.push({ model: m, spec, apiUrl, info: await _tables(apiUrl, m.mod_id, signal) });
      } catch (e) {
        if (signal?.aborted || e?.name === 'AbortError') return;
        files.push({ model: m, spec, apiUrl, error: e.message });
      }
    }

    // ── Un modello «virtuale» per tabella: il motore MYS li mostra nel menu sinistro ─
    const many = files.length > 1;
    const pseudo = [];
    for (const f of files) {
      if (!f.info) continue;
      const main = f.info.table;
      const tabs = [...f.info.tables].sort((a, b) => (a.name === main ? -1 : b.name === main ? 1 : 0));
      for (const tb of tabs) {
        const label = (many ? `${f.model.mod_name || f.info.file?.name}: ` : '')
                    + tb.name + (tb.type === 'view' ? ` (${t('app.sqt.view')})` : '');
        pseudo.push({ mod_id: f.model.mod_id, mod_name: label, mod_spec: _tableSpec(f, tb, main) });
      }
    }

    bodyEl[SQT_KEY] = { files, pseudo };
    if (!pseudo.length) {
      const errs = files.map(f => `${f.model.mod_name || f.model.mod_id}: ${f.error || t('app.sqt.no_tables')}`);
      bodyEl.innerHTML = `<div class="p-3 text-warning">${errs.map(_esc).join('<br>')}</div>`;
      return;
    }

    await MYS.renderBody({ ...ctx, models: pseudo, appCode: 'SQT' });

    // file che non si sono aperti (con altri che si aprono): avviso nella barra di stato
    const bad = files.filter(f => f.error);
    if (bad.length) bodyEl[MYS_KEY()]?.setStatus?.(bad.map(f => `${f.model.mod_name || f.model.mod_id}: ${f.error}`).join(' · '), true);
  },

  // Menu sinistro: le tabelle e le viste del file (motore MYS)
  getLeftMenu(ctx) {
    return MYS.getLeftMenu({ ...ctx, models: ctx.bodyEl?.[SQT_KEY]?.pseudo ?? [] });
  },

  getToolbar(ctx) {
    return MYS.getToolbar(ctx);
  },

  // Menu destro: informazioni sul file e scarica
  getRightMenu({ bodyEl, panel, object }) {
    const s = bodyEl?.[SQT_KEY];
    const items = [];
    if (s?.files?.length) {
      const many = s.files.length > 1;
      items.push({ id: 'sqt-info', label: t('app.sqt.menu.info'), onClick: () => _showInfo(s) });
      s.files.forEach((f, i) => {
        if (!f.info?.file?.url) return;
        const name = f.info.file.name;
        items.push({
          id: `sqt-dl-${i}`,
          label: many ? t('app.sqt.menu.download_n', { name }) : t('app.sqt.menu.download'),
          onClick: () => _download(f.info.file.url, name),
        });
        if (f.info.can_edit) items.push({
          id: `sqt-bk-${i}`,
          label: many ? t('app.sqt.menu.backup_n', { name }) : t('app.sqt.menu.backup'),
          onClick: () => _backup(bodyEl, f),
        });
        // file di lettura: risultati.sqlite della procedura Lettore (anche dal modo locale)
        if (f.info.can_edit && f.info.meta?.kind === 'lettura') items.push({
          id: `sqt-merge-${i}`,
          label: many ? t('app.sqt.menu.merge_n', { name }) : t('app.sqt.menu.merge'),
          onClick: () => _merge(bodyEl, f),
        });
      });
    }
    // nuovo database collegato a questo oggetto (il server controlla i permessi di creazione e collegamento)
    if (object?.obj_id) items.push({
      id: 'sqt-new', label: t('app.sqt.menu.new'),
      onClick: () => openSqliteNewDialog({ objId: object.obj_id, onCreated: () => reloadObjectPanel(panel) }),
    });
    return { title: '☰', items };
  },

  destroy() {},
};

// ─────────────────────────────────────────────────────────────────────────────
// Internals
// ─────────────────────────────────────────────────────────────────────────────

const MYS_KEY = () => '__MYS_STATE__';

async function _tables(apiUrl, modId, signal) {
  const resp = await fetch(apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'tables', mod_id: modId }),
    signal,
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || !json?.success) throw new Error(json?.message || t('app.mys.err.api', { status: resp.status }));
  return json.data;
}

/** mod_spec per il motore MYS di una tabella del file. */
function _tableSpec(f, tb, main) {
  const spec = f.spec;
  // valore per questa tabella: {tabella: valore}, oppure valore semplice = per la tabella principale
  const pick = (key) => {
    const v = spec[key];
    if (v == null) return undefined;
    if (Array.isArray(v) || typeof v !== 'object') return tb.name === main ? v : undefined;
    return v[tb.name];
  };
  const cols = pick('columns');
  return {
    apiUrl:       f.apiUrl,
    table:        tb.name,
    pkField:      tb.pk,
    busKey:       pick('busKey') ?? tb.pk,
    fields:       pick('fields'),
    searchFields: pick('searchFields'),
    // colonne dallo schema se il mod_spec non le indica: la griglia le mostra anche con la tabella vuota
    columns:      Array.isArray(cols) && cols.length ? cols
                  : tb.columns.map(c => ({ field: c.name, title: c.name })),
    pageSize:     spec.pageSize,
    limit:        spec.limit,
  };
}

/** Copia di sicurezza datata accanto al file (api/sqlite_grid.php action backup); esito nella barra di stato. */
async function _backup(bodyEl, f) {
  const status = (msg, err) => bodyEl?.[MYS_KEY()]?.setStatus?.(msg, err);
  status(t('app.sqt.backup.running'));
  try {
    const r = await fetch(f.apiUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'backup', mod_id: f.model.mod_id }),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.success) throw new Error(j?.message || t('app.mys.err.api', { status: r.status }));
    status(t('app.sqt.backup.done', { name: j.data.name }));
  } catch (e) {
    status(e.message, true);
  }
}

/** «Aggiungi letture da un file…»: sceglie risultati.sqlite e lo manda ad api/sqlite_grid.php (action merge). */
function _merge(bodyEl, f) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.sqlite,.sqlite3,.db';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    const st = () => bodyEl?.[MYS_KEY()];
    st()?.setStatus?.(t('app.sqt.merge.running', { name: file.name }));
    try {
      const fd = new FormData();
      fd.append('action', 'merge');
      fd.append('mod_id', String(f.model.mod_id));
      fd.append('file', file);
      const r = await fetch(f.apiUrl, { method: 'POST', body: fd, credentials: 'same-origin' });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.success) throw new Error(j?.message || t('app.mys.err.api', { status: r.status }));
      const d = j.data || {};
      await st()?.refresh?.();
      st()?.setStatus?.(t('app.sqt.merge.done', {
        sources: (d.fonti || []).join(', '), added: d.proposte ?? 0, removed: d.tolte ?? 0,
        pages: d.pagine ?? 0, highlights: d.evidenziazioni ?? 0, backup: d.backup ?? '',
      }));
    } catch (e) {
      st()?.setStatus?.(e.message, true);
    }
  }, { once: true });
  input.click();
}

function _download(url, name) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name || '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function _fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1048576) return `${formatNumber(n / 1048576, { maximumFractionDigits: 1 })} MB`;
  return `${formatNumber(Math.max(1, Math.round(n / 1024)))} KB`;
}

/** Finestra con le informazioni dei file: formato, tipo, profilo, tabelle con righe e permessi. */
function _showInfo(s) {
  const KIND = { lettura: t('app.sqt.kind.lettura'), glossario: t('app.sqt.kind.glossario') };
  const body = s.files.map(f => {
    const title = _esc(f.model.mod_name || f.info?.file?.name || `#${f.model.mod_id}`);
    if (!f.info) return `<h6 class="mt-2">${title}</h6><p class="text-danger">${_esc(f.error || '')}</p>`;
    const m = f.info.meta || {};
    const facts = [
      [t('app.sqt.info.file'), `${_esc(f.info.file?.name || '')} · ${_fmtSize(f.info.file?.size)}`],
      [t('app.sqt.info.kind'), _esc(KIND[m.kind] || m.kind || t('app.sqt.kind.other'))],
      m.format       ? [t('app.sqt.info.format'),  _esc(m.format)] : null,
      m.profile_key  ? [t('app.sqt.info.profile'), _esc(`${m.profile_key}${m.profile_version ? ' v' + m.profile_version : ''}`)] : null,
      m.created_at   ? [t('app.sqt.info.created'), _esc(m.created_at)] : null,
      [t('app.sqt.info.rights'), f.info.can_edit ? t('app.sqt.info.can_edit') : t('app.sqt.info.read_only')],
    ].filter(Boolean);
    const rows = f.info.tables.map(tb => `
      <tr>
        <td>${_esc(tb.name)}</td>
        <td>${tb.type === 'view' ? te('app.sqt.view') : te('app.sqt.table')}</td>
        <td class="text-end">${tb.rows == null ? '—' : formatNumber(tb.rows)}</td>
        <td>${tb.writable ? _esc(tb.actions.map(a => t(`app.sqt.act.${a}`)).join(', ')) : te('app.sqt.info.read_only')}</td>
        <td>${tb.search ? '✓' : ''}</td>
      </tr>`).join('');
    return `
      <h6 class="mt-2">${title}</h6>
      <dl class="row small mb-2">${facts.map(([k, v]) => `<dt class="col-4">${_esc(k)}</dt><dd class="col-8 mb-1">${v}</dd>`).join('')}</dl>
      <table class="table table-sm small mb-3">
        <thead><tr><th>${te('app.sqt.info.name')}</th><th>${te('app.sqt.info.type')}</th><th class="text-end">${te('app.sqt.info.rows')}</th>
          <th>${te('app.sqt.info.changes')}</th><th>${te('app.sqt.info.search')}</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }).join('');

  const el = document.createElement('div');
  el.className = 'modal fade';
  el.tabIndex = -1;
  el.setAttribute('aria-labelledby', 'sqtInfoTitle');
  el.innerHTML = `
    <div class="modal-dialog modal-lg modal-dialog-scrollable">
      <div class="modal-content bg-body text-body">
        <div class="modal-header">
          <h5 class="modal-title" id="sqtInfoTitle">${te('app.sqt.menu.info')}</h5>
          <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="${te('common.close')}"></button>
        </div>
        <div class="modal-body">${body}</div>
      </div>
    </div>`;
  document.body.appendChild(el);
  el.addEventListener('hidden.bs.modal', () => el.remove(), { once: true });
  window.bootstrap?.Modal ? new window.bootstrap.Modal(el).show() : el.remove();
}

function _parseSpec(m) {
  if (!m?.mod_spec) return {};
  try {
    return typeof m.mod_spec === 'string' ? JSON.parse(m.mod_spec) : (m.mod_spec || {});
  } catch { return {}; }
}

function _esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
