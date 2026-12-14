<?php
// ui/modal_ai_tools.php
// Finestra «AI tools»: pacchetti portable da scaricare (catalogo tools/catalog.json,
// api/ai_tools.php). Inclusa da ui/header.php solo con il permesso 'ai_server'.
require_once __DIR__ . '/../api/i18n.php';
?>
<div class="modal fade" id="modalAiTools" tabindex="-1" aria-labelledby="modalAiToolsLabel" aria-hidden="true">
  <div class="modal-dialog modal-fullscreen-md-down modal-lg modal-dialog-scrollable">
    <div class="modal-content" style="color:#212529;">

      <div class="modal-header">
        <h5 class="modal-title" id="modalAiToolsLabel">
          <i class="bi bi-box-seam me-2" aria-hidden="true"></i><?= te('modal.ai_tools.title') ?>
        </h5>
        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="<?= te('common.close') ?>"></button>
      </div>

      <div class="modal-body">
        <p class="small text-muted"><?= te('modal.ai_tools.intro') ?></p>
        <div id="aiToolsStatus" class="small text-muted" role="status"><?= te('modal.ai_tools.loading') ?></div>
        <div class="table-responsive">
          <table class="table table-sm align-middle d-none" id="aiToolsTable">
            <caption class="visually-hidden"><?= te('modal.ai_tools.title') ?></caption>
            <thead>
              <tr>
                <th scope="col"><?= te('modal.ai_tools.col_name') ?></th>
                <th scope="col"><?= te('modal.ai_tools.col_version') ?></th>
                <th scope="col"><?= te('modal.ai_tools.col_description') ?></th>
                <th scope="col"><span class="visually-hidden"><?= te('modal.ai_tools.download') ?></span></th>
              </tr>
            </thead>
            <tbody id="aiToolsBody"></tbody>
          </table>
        </div>

        <!-- Flussi ComfyUI forniti da ReseArch (api/ai_flows.php, _doc/arch-server-ai-spark.md §15) -->
        <h6 class="mt-4 border-bottom pb-1" id="aiFlowsTitle"><?= te('modal.ai_tools.flows_title') ?></h6>
        <p class="small text-muted"><?= te('modal.ai_tools.flows_intro') ?></p>
        <div id="aiFlowsStatus" class="small text-muted" role="status" aria-live="polite"></div>
        <div class="table-responsive">
          <table class="table table-sm align-middle d-none" id="aiFlowsTable" aria-labelledby="aiFlowsTitle">
            <thead>
              <tr>
                <th scope="col"><?= te('modal.ai_tools.col_name') ?></th>
                <th scope="col"><?= te('modal.ai_tools.flow_ports') ?></th>
                <th scope="col"><?= te('modal.ai_tools.flow_machines') ?></th>
                <th scope="col" class="ai-flow-admin"><span class="visually-hidden"><?= te('modal.ai_tools.flow_actions') ?></span></th>
              </tr>
            </thead>
            <tbody id="aiFlowsBody"></tbody>
          </table>
        </div>

        <form id="aiFlowUpload" class="border rounded p-2 mt-3 d-none" aria-labelledby="aiFlowUploadLegend">
          <div id="aiFlowUploadLegend" class="fw-semibold small mb-2"><?= te('modal.ai_tools.flow_upload') ?></div>
          <div class="mb-2">
            <label for="aiFlowFile" class="form-label small mb-1"><?= te('modal.ai_tools.flow_file') ?></label>
            <input type="file" id="aiFlowFile" class="form-control form-control-sm" accept=".json,application/json" required aria-describedby="aiFlowFileHelp">
            <div id="aiFlowFileHelp" class="form-text"><?= te('modal.ai_tools.flow_file_help') ?></div>
          </div>
          <div class="mb-2">
            <label for="aiFlowDesc" class="form-label small mb-1"><?= te('modal.ai_tools.flow_desc') ?></label>
            <input type="text" id="aiFlowDesc" class="form-control form-control-sm" maxlength="1000">
          </div>
          <button type="submit" class="btn btn-sm btn-primary"><i class="bi bi-upload me-1" aria-hidden="true"></i><?= te('modal.ai_tools.flow_upload_btn') ?></button>
        </form>

        <!-- Pausa della coda per aggiornare i file (solo amministratore, _doc/arch-server-ai-spark.md §16) -->
        <section id="aiQueueBox" class="border rounded p-2 mt-4 d-none" aria-labelledby="aiQueueTitle">
          <h6 id="aiQueueTitle" class="mb-1"><?= te('modal.ai_tools.queue_title') ?></h6>
          <p class="small text-muted mb-2"><?= te('modal.ai_tools.queue_intro') ?></p>
          <div id="aiQueueState" class="small mb-2" role="status" aria-live="polite"></div>
          <button type="button" class="btn btn-sm btn-warning" id="aiQueuePause"><i class="bi bi-pause-circle me-1" aria-hidden="true"></i><?= te('modal.ai_tools.queue_pause') ?></button>
          <button type="button" class="btn btn-sm btn-success d-none" id="aiQueueResume"><i class="bi bi-play-circle me-1" aria-hidden="true"></i><?= te('modal.ai_tools.queue_resume') ?></button>
        </section>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal"><?= te('common.close') ?></button>
      </div>
    </div>
  </div>
</div>

<script>
(() => {
  const modal = document.getElementById('modalAiTools');
  if (!modal) return;
  const tr = (k, v) => window.t ? window.t(k, v) : k;
  const status = document.getElementById('aiToolsStatus');
  const table = document.getElementById('aiToolsTable');
  const body = document.getElementById('aiToolsBody');
  const size = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' kB';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  // ── flussi ComfyUI ──
  const fStatus = document.getElementById('aiFlowsStatus');
  const fTable = document.getElementById('aiFlowsTable');
  const fBody = document.getElementById('aiFlowsBody');
  const fForm = document.getElementById('aiFlowUpload');
  const fJson = async (url, init) => {
    const res = await fetch(url, { credentials: 'same-origin', ...init });
    const txt = await res.text();
    let j; try { j = JSON.parse(txt); } catch { throw new Error(`HTTP ${res.status}: ${txt.slice(0, 300)}`); }
    if (!j.success) throw new Error(j.error || `HTTP ${res.status}`);
    return j.data;
  };
  const ports = (list) => (list || []).map(x => `<code>${esc(x.key)}</code> <span class="text-muted">${esc(x.kind)}</span>`).join(', ') || '—';
  // pacchetti di nodi forniti da ReseArch (integrations/comfyui/ nel repository)
  const RA_PACKS = ['research_bridge', 'ComfyUI-DA2'];
  const verLess = (a, b) => {   // a < b fra versioni "0.41.2"
    const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d < 0; }
    return false;
  };
  const gb = (n) => n == null ? '' : (n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : size(n));
  // requisiti del flusso (amministratore): versione di ComfyUI, pacchetti, modelli con URL, workflow
  function reqHtml(f, open) {
    const e = f.env, files = f.requires?.files || [];
    let h = `<details class="small mt-1" data-flow-req="${esc(f.name)}"${open ? ' open' : ''}><summary>${esc(tr('modal.ai_tools.flow_requires'))}</summary><div class="border rounded p-2 mt-1">`;
    if (!e) {
      h += `<div class="text-warning-emphasis mb-1">${esc(tr('modal.ai_tools.req_no_env'))}</div>
        <div>${esc(tr('modal.ai_tools.req_nodes'))}: <span class="text-muted">${(f.requires?.nodes || []).map(esc).join(', ') || '—'}</span></div>`;
    } else {
      h += `<div><strong>ComfyUI</strong> ≥ ${esc(e.comfyui || '?')}${e.core?.length ? ` <span class="text-muted">(${esc(tr('modal.ai_tools.req_core'))}: ${e.core.map(esc).join(', ')})</span>` : ''}</div>`;
      const packs = Object.entries(e.packs || {});
      h += `<div class="mt-1"><strong>${esc(tr('modal.ai_tools.req_packs'))}</strong>`;
      h += packs.length ? '<ul class="mb-1 ps-3">' + packs.map(([n, p]) => {
        const src = RA_PACKS.includes(n) ? `<span class="badge text-bg-secondary">${esc(tr('modal.ai_tools.req_pack_ra'))}</span>`
          : p.repo ? `<a href="${esc(p.repo)}" target="_blank" rel="noopener">${esc(p.repo)}</a>` : `<span class="text-danger">${esc(tr('modal.ai_tools.req_pack_unknown'))}</span>`;
        return `<li><code>custom_nodes/${esc(n)}</code> ${src} <span class="text-muted">— ${(p.nodes || []).map(esc).join(', ')}</span></li>`;
      }).join('') + '</ul>' : ` — ${esc(tr('modal.ai_tools.req_none'))}</div>`;
      if (packs.length) h += '</div>';
    }
    h += `<div class="mt-1"><strong>${esc(tr('modal.ai_tools.req_models'))}</strong>`;
    if (files.length) {
      h += `<table class="table table-sm mb-1"><thead><tr><th scope="col">${esc(tr('modal.ai_tools.req_file'))}</th><th scope="col">${esc(tr('modal.ai_tools.req_folder'))}</th><th scope="col">${esc(tr('modal.ai_tools.req_url'))}</th></tr></thead><tbody>`;
      files.forEach((fn, i) => {
        const info = e?.files?.[fn] || {}, id = `aiSrc_${esc(f.name)}_${i}`;
        h += `<tr><td><code>${esc(fn)}</code><div class="text-muted">${esc(gb(info.size))}</div></td>
          <td>${info.folder ? `<code>models/${esc(info.folder)}/</code>` : '<span class="text-muted">?</span>'}</td>
          <td><label class="visually-hidden" for="${id}">${esc(tr('modal.ai_tools.req_url_of', { file: fn }))}</label>
            <input type="url" class="form-control form-control-sm" id="${id}" data-src-file="${esc(fn)}" value="${esc(f.sources?.[fn] || '')}" placeholder="https://huggingface.co/…" pattern="https://.*"></td></tr>`;
      });
      h += `</tbody></table><button type="button" class="btn btn-sm btn-outline-primary" data-flow-src-save="${esc(f.name)}"><i class="bi bi-save me-1" aria-hidden="true"></i>${esc(tr('modal.ai_tools.req_url_save'))}</button>`;
    } else h += ` — ${esc(tr('modal.ai_tools.req_none'))}`;
    h += '</div>';
    if (f.has_workflow) h += `<a class="btn btn-sm btn-outline-secondary mt-2" href="api/ai_flows.php?action=workflow&amp;name=${encodeURIComponent(f.name)}" download><i class="bi bi-download me-1" aria-hidden="true"></i>${esc(tr('modal.ai_tools.req_workflow'))}</a>`;
    h += `<div class="mt-2"><strong>${esc(tr('modal.ai_tools.req_howto'))}</strong><ol class="mb-0 ps-3">
      <li>${esc(tr('modal.ai_tools.req_step_comfy', { v: e?.comfyui || '?' }))}</li>
      <li>${esc(tr('modal.ai_tools.req_step_packs'))}</li>
      <li>${esc(tr('modal.ai_tools.req_step_models'))}</li>
      <li>${esc(tr('modal.ai_tools.req_step_restart'))}</li></ol></div>`;
    return h + '</div></details>';
  }
  // stato di ogni macchina con ComfyUI per un flusso (amministratore)
  function machinesHtml(f) {
    if (!f.machines?.length) return `<span class="text-danger">${esc(tr('modal.ai_tools.flow_no_comfy'))}</span>`;
    return f.machines.map(m => {
      const old = f.env?.comfyui && m.comfyui && verLess(m.comfyui, f.env.comfyui);
      const ver = m.comfyui ? ` <span class="${old ? 'text-danger' : 'text-muted'}">ComfyUI ${esc(m.comfyui)}${old ? ' ' + esc(tr('modal.ai_tools.flow_old')) : ''}</span>` : '';
      if (m.ready) return `<div><i class="bi bi-check-circle-fill text-success" aria-hidden="true"></i> ${esc(m.worker)}${ver} <span class="visually-hidden">${esc(tr('modal.ai_tools.flow_ready'))}</span></div>`;
      const what = m.missing ? `${esc(tr('modal.ai_tools.flow_missing'))}: ${m.missing.map(esc).join(', ')}` : esc(tr('modal.ai_tools.flow_unchecked'));
      return `<div><i class="bi bi-x-circle-fill text-danger" aria-hidden="true"></i> ${esc(m.worker)}${ver}<div class="text-muted ms-3">${what}</div></div>`;
    }).join('');
  }
  async function loadFlows() {
    fStatus.textContent = tr('modal.ai_tools.loading');
    const openReq = new Set([...fBody.querySelectorAll('details[data-flow-req][open]')].map(x => x.dataset.flowReq));
    try {
      const d = await fJson('api/ai_flows.php?action=list');
      fForm.classList.toggle('d-none', !d.admin);
      fTable.querySelectorAll('.ai-flow-admin').forEach(el => el.classList.toggle('d-none', !d.admin));
      if (!d.flows.length) { fStatus.textContent = tr('modal.ai_tools.flows_empty'); fTable.classList.add('d-none'); return; }
      fBody.innerHTML = d.flows.map(f => {
        const req = d.admin ? reqHtml(f, openReq.has(f.name)) : '';
        const adm = d.admin ? `<td class="text-nowrap">
            <div class="form-check form-switch"><input class="form-check-input" type="checkbox" role="switch" id="aiFlowOn_${esc(f.name)}" data-flow-on="${esc(f.name)}" ${f.enabled ? 'checked' : ''}>
              <label class="form-check-label small" for="aiFlowOn_${esc(f.name)}">${esc(tr('modal.ai_tools.flow_enabled'))}</label></div>
            <button type="button" class="btn btn-sm btn-outline-danger mt-1" data-flow-del="${esc(f.name)}" aria-label="${esc(tr('modal.ai_tools.flow_delete_of', { name: f.name }))}"><i class="bi bi-trash" aria-hidden="true"></i></button></td>` : '';
        return `<tr${d.admin && !f.enabled ? ' class="text-muted"' : ''}>
          <th scope="row">${esc(f.name)} <span class="small text-muted fw-normal">v${f.version}</span>
            <div class="small fw-normal">${esc(f.description)}</div>${req}</th>
          <td class="small">${esc(tr('modal.ai_tools.flow_in'))}: ${ports(f.inputs)}<br>${esc(tr('modal.ai_tools.flow_out'))}: ${ports(f.outputs)}</td>
          <td class="small">${d.admin ? machinesHtml(f) : (f.workers.length ? f.workers.map(esc).join('<br>') : `<span class="text-danger">${esc(tr('modal.ai_tools.flow_no_machine'))}</span>`)}</td>${adm}</tr>`;
      }).join('');
      fStatus.textContent = '';
      fTable.classList.remove('d-none');
    } catch (e) { fStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  }
  fForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const file = document.getElementById('aiFlowFile').files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    fd.append('description', document.getElementById('aiFlowDesc').value);
    fStatus.textContent = tr('modal.ai_tools.flow_uploading');
    try {
      const r = await fJson('api/ai_flows.php?action=upload', { method: 'POST', body: fd });
      fForm.reset();
      await loadFlows();
      fStatus.textContent = tr('modal.ai_tools.flow_uploaded', { name: r.name, version: r.version });
    } catch (e) { fStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  });
  fBody.addEventListener('change', async (ev) => {
    const sw = ev.target.closest('[data-flow-on]'); if (!sw) return;
    try { await fJson('api/ai_flows.php?action=enable', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: sw.dataset.flowOn, enabled: sw.checked }) }); await loadFlows(); }
    catch (e) { fStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  });
  fBody.addEventListener('click', async (ev) => {
    const sv = ev.target.closest('[data-flow-src-save]');
    if (sv) {
      const box = sv.closest('details'), sources = {};
      for (const inp of box.querySelectorAll('[data-src-file]')) {
        if (!inp.checkValidity()) { inp.reportValidity(); return; }
        sources[inp.dataset.srcFile] = inp.value.trim();
      }
      try {
        await fJson('api/ai_flows.php?action=sources', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: sv.dataset.flowSrcSave, sources }) });
        await loadFlows();
        fStatus.textContent = tr('modal.ai_tools.req_url_saved', { name: sv.dataset.flowSrcSave });
      } catch (e) { fStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
      return;
    }
    const b = ev.target.closest('[data-flow-del]'); if (!b) return;
    if (!confirm(tr('modal.ai_tools.flow_confirm_delete', { name: b.dataset.flowDel }))) return;
    try { await fJson('api/ai_flows.php?action=delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: b.dataset.flowDel }) }); await loadFlows(); }
    catch (e) { fStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  });

  // ── pausa della coda ──
  const qBox = document.getElementById('aiQueueBox'), qState = document.getElementById('aiQueueState');
  const qPause = document.getElementById('aiQueuePause'), qResume = document.getElementById('aiQueueResume');
  let qTimer = null;
  async function loadQueue() {
    clearTimeout(qTimer);
    try {
      const q = await fJson('api/ai_flows.php?action=queue_state');
      qBox.classList.remove('d-none');
      const paused = q.paused_left_s > 0;
      qPause.classList.toggle('d-none', paused);
      qResume.classList.toggle('d-none', !paused);
      if (!paused) {
        qState.textContent = tr('modal.ai_tools.queue_active', { workers: q.workers.length, running: q.running, queued: q.queued });
      } else {
        const quiet = q.last_worker_request_s != null && q.last_worker_request_s >= 25;
        qState.innerHTML = `<strong>${esc(tr('modal.ai_tools.queue_paused', { min: Math.ceil(q.paused_left_s / 60) }))}</strong><br>`
          + esc(tr('modal.ai_tools.queue_last', { s: q.last_worker_request_s ?? '—', running: q.running }))
          + `<br><span class="${quiet ? 'text-success fw-semibold' : 'text-muted'}">${esc(tr(quiet ? 'modal.ai_tools.queue_ready' : 'modal.ai_tools.queue_wait'))}</span>`;
        if (modal.classList.contains('show')) qTimer = setTimeout(loadQueue, 3000);
      }
    } catch { qBox.classList.add('d-none'); }   // non amministratore
  }
  const qAct = async (action) => {
    try { await fJson('api/ai_flows.php?action=' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ minutes: 15 }) }); }
    catch (e) { qState.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
    loadQueue();
  };
  qPause.addEventListener('click', () => qAct('pause'));
  qResume.addEventListener('click', () => qAct('resume'));
  modal.addEventListener('hidden.bs.modal', () => clearTimeout(qTimer));

  modal.addEventListener('show.bs.modal', () => { loadFlows(); loadQueue(); });
  modal.addEventListener('show.bs.modal', async () => {
    status.textContent = tr('modal.ai_tools.loading');
    status.classList.remove('d-none', 'text-danger');
    table.classList.add('d-none');
    try {
      const res = await fetch('api/ai_tools.php?action=list', { credentials: 'same-origin' });
      const txt = await res.text();
      let j; try { j = JSON.parse(txt); } catch { throw new Error(`HTTP ${res.status}: ${txt.slice(0, 300)}`); }
      if (!j.success) throw new Error(j.error || `HTTP ${res.status}`);
      if (!j.data.length) { status.textContent = tr('modal.ai_tools.empty'); return; }
      body.innerHTML = j.data.map(p => `
        <tr>
          <th scope="row">${esc(p.name)}</th>
          <td class="text-nowrap">${esc(p.version)}</td>
          <td class="small">${esc(p.description)}
            <div class="text-muted mt-1" style="font-size:.75rem;word-break:break-all">
              ${esc(tr('modal.ai_tools.sha'))}: <code>${esc(p.sha256)}</code></div></td>
          <td class="text-nowrap">
            <a class="btn btn-sm btn-outline-primary" href="api/ai_tools.php?action=download&amp;id=${encodeURIComponent(p.id)}"
               download aria-label="${esc(tr('modal.ai_tools.download_of', { name: p.name, size: size(p.size) }))}">
              <i class="bi bi-download" aria-hidden="true"></i> ${esc(tr('modal.ai_tools.download'))}</a>
            <div class="small text-muted text-center">${size(p.size)}</div>
          </td>
        </tr>`).join('');
      status.classList.add('d-none');
      table.classList.remove('d-none');
    } catch (e) {
      status.classList.add('text-danger');
      status.textContent = tr('modal.ai_tools.error') + ' ' + e.message;
    }
  });
})();
</script>
