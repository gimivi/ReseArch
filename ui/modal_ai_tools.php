<?php
// ui/modal_ai_tools.php
// Finestra «AI tools», a schede: Server (macchine in un'unica lista, e per il proprietario la gestione
// da remoto: api/ai_machines.php, 2026-12-30),
// Programmi (catalogo tools/catalog.json, api/ai_tools.php), Ollama (pacchetti con tab "ollama"),
// ComfyUI (flussi da api/ai_flows.php + pacchetti di nodi, con etichetta e filtro),
// Amministrazione (pausa della coda, solo amministratore). Inclusa da ui/header.php solo con il
// permesso 'ai_server'. Ogni scheda si carica quando la si apre; si ricorda l'ultima aperta.
require_once __DIR__ . '/../api/i18n.php';
// stessa regola di api/ai_flows.php: amministratore con la propria sessione (non impersonato)
$aiToolsAdmin = (($_SESSION['user']['user_type'] ?? '') === 'X') && !isset($_SESSION['impersonator']);
?>
<div class="modal fade" id="modalAiTools" tabindex="-1" aria-labelledby="modalAiToolsLabel" aria-hidden="true">
  <div class="modal-dialog modal-fullscreen-lg-down modal-xl modal-dialog-scrollable">
    <div class="modal-content" style="color:#212529;">

      <div class="modal-header">
        <h5 class="modal-title" id="modalAiToolsLabel">
          <i class="bi bi-box-seam me-2" aria-hidden="true"></i><?= te('modal.ai_tools.title') ?>
        </h5>
        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="<?= te('common.close') ?>"></button>
      </div>

      <div class="modal-body">
        <ul class="nav nav-tabs mb-3" id="aiToolsTabs" role="tablist">
          <li class="nav-item" role="presentation">
            <button class="nav-link active" id="aiTabServersBtn" data-bs-toggle="tab" data-bs-target="#aiTabServers" type="button" role="tab" aria-controls="aiTabServers" aria-selected="true">
              <i class="bi bi-hdd-stack me-1" aria-hidden="true"></i><?= te('modal.ai_tools.tab_servers') ?>
              <span class="badge rounded-pill text-bg-secondary ms-1 d-none" id="aiTabServersCount"></span></button>
          </li>
          <li class="nav-item" role="presentation">
            <button class="nav-link" id="aiTabPackagesBtn" data-bs-toggle="tab" data-bs-target="#aiTabPackages" type="button" role="tab" aria-controls="aiTabPackages" aria-selected="false" tabindex="-1">
              <i class="bi bi-download me-1" aria-hidden="true"></i><?= te('modal.ai_tools.tab_packages') ?></button>
          </li>
          <li class="nav-item" role="presentation">
            <button class="nav-link" id="aiTabOllamaBtn" data-bs-toggle="tab" data-bs-target="#aiTabOllama" type="button" role="tab" aria-controls="aiTabOllama" aria-selected="false" tabindex="-1">
              <i class="bi bi-chat-dots me-1" aria-hidden="true"></i>Ollama</button>
          </li>
          <li class="nav-item" role="presentation">
            <button class="nav-link" id="aiTabFlowsBtn" data-bs-toggle="tab" data-bs-target="#aiTabFlows" type="button" role="tab" aria-controls="aiTabFlows" aria-selected="false" tabindex="-1">
              <i class="bi bi-diagram-3 me-1" aria-hidden="true"></i>ComfyUI
              <span class="badge rounded-pill text-bg-secondary ms-1 d-none" id="aiTabFlowsCount"></span></button>
          </li>
<?php if ($aiToolsAdmin): ?>
          <li class="nav-item" role="presentation">
            <button class="nav-link" id="aiTabAdminBtn" data-bs-toggle="tab" data-bs-target="#aiTabAdmin" type="button" role="tab" aria-controls="aiTabAdmin" aria-selected="false" tabindex="-1">
              <i class="bi bi-shield-lock me-1" aria-hidden="true"></i><?= te('modal.ai_tools.tab_admin') ?></button>
          </li>
<?php endif; ?>
        </ul>

        <div class="tab-content">

          <!-- ============================== SERVER: macchine in linea (Ollama, ComfyUI) -->
          <div class="tab-pane fade show active" id="aiTabServers" role="tabpanel" aria-labelledby="aiTabServersBtn" tabindex="0">
            <div class="d-flex align-items-start gap-2 mb-2">
              <p class="small text-muted mb-0 flex-grow-1"><?= te('modal.ai_tools.servers_intro') ?></p>
              <button type="button" class="btn btn-sm btn-outline-secondary text-nowrap" id="aiServersRefresh">
                <i class="bi bi-arrow-clockwise me-1" aria-hidden="true"></i><?= te('modal.ai_tools.srv_refresh') ?></button>
            </div>
            <div id="aiServersStatus" class="small text-muted mb-2" role="status" aria-live="polite"></div>
            <div class="d-flex flex-column gap-2" id="aiServersList"></div>
          </div>

          <!-- ============================== PROGRAMMI da scaricare -->
          <div class="tab-pane fade" id="aiTabPackages" role="tabpanel" aria-labelledby="aiTabPackagesBtn" tabindex="0">
            <p class="small text-muted"><?= te('modal.ai_tools.intro') ?></p>
            <div id="aiToolsStatus" class="small text-muted" role="status" aria-live="polite"></div>
            <div class="table-responsive">
              <table class="table table-sm align-middle d-none" id="aiToolsTable">
                <caption class="visually-hidden"><?= te('modal.ai_tools.tab_packages') ?></caption>
                <thead>
                  <tr>
                    <th scope="col"><?= te('modal.ai_tools.col_os') ?></th>
                    <th scope="col"><?= te('modal.ai_tools.col_name') ?></th>
                    <th scope="col"><?= te('modal.ai_tools.col_version') ?></th>
                    <th scope="col"><?= te('modal.ai_tools.col_description') ?></th>
                    <th scope="col"><span class="visually-hidden"><?= te('modal.ai_tools.download') ?></span></th>
                  </tr>
                </thead>
                <tbody id="aiToolsBody"></tbody>
              </table>
            </div>
          </div>

          <!-- ============================== OLLAMA: programmi che usano i modelli di Ollama attraverso la coda -->
          <div class="tab-pane fade" id="aiTabOllama" role="tabpanel" aria-labelledby="aiTabOllamaBtn" tabindex="0">
            <!-- procedure certificate: installate dal proprietario sulle sue macchine e offerte ai gruppi (§20) -->
            <section class="mb-4" aria-labelledby="aiProcTitle">
              <div class="d-flex align-items-start gap-2 mb-1">
                <h6 id="aiProcTitle" class="mb-0 flex-grow-1"><?= te('modal.ai_tools.proc_title') ?></h6>
                <button type="button" class="btn btn-sm btn-outline-secondary text-nowrap" id="aiProcRefresh">
                  <i class="bi bi-arrow-clockwise me-1" aria-hidden="true"></i><?= te('modal.ai_tools.srv_refresh') ?></button>
              </div>
              <p class="small text-muted mb-2"><?= te('modal.ai_tools.proc_intro') ?></p>
              <div id="aiProcStatus" class="small text-muted mb-2" role="status" aria-live="polite"></div>
              <div class="d-flex flex-column gap-2" id="aiProcList"></div>
            </section>
            <h6><?= te('modal.ai_tools.ollama_programs') ?></h6>
            <p class="small text-muted"><?= te('modal.ai_tools.ollama_intro') ?></p>
            <div id="aiOllamaStatus" class="small text-muted" role="status" aria-live="polite"></div>
            <!-- programmi da scaricare (es. Lettore): schede come le procedure (2026-12-30) -->
            <div class="d-flex flex-column gap-2" id="aiOllamaList"></div>
          </div>
          </div>

          <!-- ============================== COMFYUI: flussi (api/ai_flows.php, _doc/arch-server-ai-spark.md §5) -->
          <div class="tab-pane fade" id="aiTabFlows" role="tabpanel" aria-labelledby="aiTabFlowsBtn" tabindex="0">
            <p class="small text-muted"><?= te('modal.ai_tools.flows_intro') ?></p>
            <div class="btn-group btn-group-sm mb-2" role="group" aria-label="<?= te('modal.ai_tools.comfy_filter') ?>" id="aiComfyFilter">
              <input type="radio" class="btn-check" name="aiComfyFilter" id="aiComfyAll" value="" checked>
              <label class="btn btn-outline-secondary" for="aiComfyAll"><?= te('modal.ai_tools.comfy_all') ?></label>
              <input type="radio" class="btn-check" name="aiComfyFilter" id="aiComfyFlows" value="flow">
              <label class="btn btn-outline-secondary" for="aiComfyFlows"><?= te('modal.ai_tools.tag_flow') ?></label>
              <input type="radio" class="btn-check" name="aiComfyFilter" id="aiComfyNodes" value="nodes">
              <label class="btn btn-outline-secondary" for="aiComfyNodes"><?= te('modal.ai_tools.tag_nodes') ?></label>
            </div>
            <div id="aiFlowsStatus" class="small text-muted" role="status" aria-live="polite"></div>
            <!-- una scheda per flusso (2026-12-30): descrizione, requisiti e dettagli, disponibilità sulle macchine -->
            <div class="d-flex flex-column gap-2 d-none" id="aiFlowsList" aria-labelledby="aiTabFlowsBtn"></div>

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
          </div>

<?php if ($aiToolsAdmin): ?>
          <!-- ============================== AMMINISTRAZIONE: pausa della coda (_doc/arch-server-ai-spark.md §3) -->
          <div class="tab-pane fade" id="aiTabAdmin" role="tabpanel" aria-labelledby="aiTabAdminBtn" tabindex="0">
            <section id="aiQueueBox" class="border rounded p-2" aria-labelledby="aiQueueTitle">
              <h6 id="aiQueueTitle" class="mb-1"><?= te('modal.ai_tools.queue_title') ?></h6>
              <p class="small text-muted mb-2"><?= te('modal.ai_tools.queue_intro') ?></p>
              <div id="aiQueueState" class="small mb-2" role="status" aria-live="polite"></div>
              <button type="button" class="btn btn-sm btn-warning" id="aiQueuePause"><i class="bi bi-pause-circle me-1" aria-hidden="true"></i><?= te('modal.ai_tools.queue_pause') ?></button>
              <button type="button" class="btn btn-sm btn-success d-none" id="aiQueueResume"><i class="bi bi-play-circle me-1" aria-hidden="true"></i><?= te('modal.ai_tools.queue_resume') ?></button>
            </section>
            <!-- indice dell'Assistente e catalogo dei nodi per MCP (app/shared/ai-help-rebuild.mjs, 2026-12-30) -->
            <section id="aiHelpBox" class="border rounded p-2 mt-3" aria-labelledby="aiHelpTitle">
              <h6 id="aiHelpTitle" class="mb-1"><?= te('modal.ai_tools.help_title') ?></h6>
              <p class="small text-muted mb-2"><?= te('modal.ai_tools.help_intro') ?></p>
              <div id="aiHelpState" class="small mb-2" role="status" aria-live="polite"></div>
              <div class="progress mb-2 d-none" style="height:6px" id="aiHelpBar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-labelledby="aiHelpTitle"><div class="progress-bar" style="width:0%"></div></div>
              <button type="button" class="btn btn-sm btn-primary" id="aiHelpRebuild"><i class="bi bi-arrow-repeat me-1" aria-hidden="true"></i><?= te('modal.ai_tools.help_rebuild') ?></button>
            </section>
          </div>
<?php endif; ?>

        </div>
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
  const size = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' kB';
  const gb = (n) => n == null ? '' : (n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : size(n));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fJson = async (url, init) => {
    const res = await fetch(url, { credentials: 'same-origin', ...init });
    const txt = await res.text();
    let j; try { j = JSON.parse(txt); } catch { throw new Error(`HTTP ${res.status}: ${txt.slice(0, 300)}`); }
    if (!j.success) { const err = new Error(j.error || `HTTP ${res.status}`); err.code = j.code; err.data = j; throw err; }
    return j.data;
  };
  let isOpen = false;   // la classe .show arriva dopo l'animazione: non basta per i timer
  const badge = (el, n) => { el.textContent = n; el.classList.toggle('d-none', n == null); };

  // ── scheda Server: macchine in linea con Ollama e/o ComfyUI ──
  const sStatus = document.getElementById('aiServersStatus');
  const sList = document.getElementById('aiServersList');
  const sCount = document.getElementById('aiTabServersCount');
  let sTimer = null, sLast = 0;
  const OLLAMA_KINDS = ['chat', 'generate', 'embed'];
// Una sola lista (2026-12-30): una riga per macchina, una sotto l'altra. Per il proprietario della
  // macchina anche la gestione da remoto (api/ai_machines.php: modelli di Ollama, aggiornamento di
  // worker e pacchetti di ComfyUI, riavvio, registro); l'amministratore vede lo stato, non comanda.
  let sCatalog = {};
  let sReq = {};   // modelli che servono alla piattaforma: {nome: [motivi]} (2026-12-30)
  const fullName = (m) => String(m).includes(':') ? String(m) : m + ':latest';
  const reqFor = (m) => (sReq[fullName(m)] || []).join(' · ');
  // stato dei comandi con un'icona quadrata (motivo nel tooltip) — 2026-12-30
  const CMD_ICON = { queued: ['bi-clock-fill', 'text-secondary'], running: ['bi-arrow-repeat', 'text-primary'], done: ['bi-check-square-fill', 'text-success'],
                     error: ['bi-x-square-fill', 'text-danger'], expired: ['bi-exclamation-square-fill', 'text-warning'], cancelled: ['bi-dash-square', 'text-secondary'] };
  const ago = (s) => s < 120 ? tr('modal.ai_tools.srv_ago_s', { n: s }) : s < 7200 ? tr('modal.ai_tools.srv_ago_m', { n: Math.round(s / 60) })
                   : s < 172800 ? tr('modal.ai_tools.srv_ago_h', { n: Math.round(s / 3600) }) : tr('modal.ai_tools.srv_ago_d', { n: Math.round(s / 86400) });
  // testo breve visibile, testo intero nel tooltip e per i lettori di schermo; vis è già HTML
  const tip = (vis, full, cls = '', style = '') =>
    `<span class="${cls}"${style ? ` style="${style}"` : ''} title="${esc(full)}"><span aria-hidden="true">${vis}</span><span class="visually-hidden">${esc(full)}</span></span>`;
  const nf1 = new Intl.NumberFormat(document.documentElement.lang || undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  // GB da 1024³ byte, come df -h, free e Esplora risorse; sopra i 100 GB senza decimali (2026-12-30)
  const nf0 = new Intl.NumberFormat(document.documentElement.lang || undefined, { maximumFractionDigits: 0 });
  const g1 = (n) => n == null ? '?' : (n / 1073741824 >= 100 ? nf0 : nf1).format(n / 1073741824);
  const gb1 = (n) => g1(n) + ' GB';
  const freeTot = (f, t) => `${g1(f)}/${g1(t)} GB`;
  // nomi di GPU e CPU senza marchi e sigle ripetute: «NVIDIA GeForce RTX 5080 Laptop GPU» → «RTX 5080 Laptop»
  const shortHw = (s) => String(s || '?').replace(/\((R|TM)\)/gi, '').replace(/\b(NVIDIA|GeForce|Intel|AMD|Processor|CPU|GPU)\b/gi, '')
                                         .replace(/\b\d+-Core\b/gi, '').replace(/@.*$/, '').replace(/\s+/g, ' ').trim() || String(s || '?');
  const cmdLabel = (c) => {
    const a = c.args || {};
    if (c.cmd === 'ollama_pull') return tr('modal.ai_tools.cmd_pull', { model: a.model });
    if (c.cmd === 'ollama_rm') return tr('modal.ai_tools.cmd_rm', { model: a.model });
    if (c.cmd === 'update') return tr('modal.ai_tools.cmd_update', { pkg: (sCatalog[a.package]?.name || a.package), version: a.version || '' });
    if (c.cmd === 'restart') return tr('modal.ai_tools.cmd_restart');
    if (c.cmd === 'ollama_update') return tr('modal.ai_tools.cmd_ollama_update', { version: a.version || tr('modal.ai_tools.srv_ollama_latest') });
    if (c.cmd === 'comfyui_restart') return tr('modal.ai_tools.cmd_comfyui_restart');
    if (c.cmd === 'comfy_model') return tr('modal.ai_tools.cmd_comfy_model', { file: a.file, folder: a.folder });
    if (c.cmd === 'comfy_env') return tr('modal.ai_tools.cmd_comfy_env', { flow: a.flow });
    if (c.cmd === 'uninstall') return tr('modal.ai_tools.cmd_uninstall', { pkg: (sCatalog[a.package]?.name || a.package) });
    if (c.cmd === 'log') return tr('modal.ai_tools.cmd_log');
    return c.cmd;
  };
  function manageHtml(w) {
    const can = w.mine;                                  // comanda solo il proprietario
    const r = w.remote;
    const acc = (cmd) => can && w.online !== undefined && r?.enabled && (r.cmds || []).includes(cmd);
    const titolo = can ? tr('modal.ai_tools.srv_manage_mine')
                 : w.owner ? tr('modal.ai_tools.srv_manage_other', { name: w.owner }) : tr('modal.ai_tools.srv_manage_noowner');
    const outdated = w.version && sCatalog.worker && (w.packages?.worker || w.version) !== sCatalog.worker.version;
    let h = `<details class="small mt-1 border-top pt-1" data-sec="manage"><summary><strong>${esc(titolo)}</strong>`
      + (outdated ? ` <span class="badge text-bg-warning">${esc(tr('modal.ai_tools.srv_outdated'))}</span>` : '') + '</summary><div class="mt-1">';
    h += `<div class="text-muted">${esc(tr('modal.ai_tools.srv_machine_info', { version: w.version || '?', host: w.host || '?', os: w.os || '?' }))}</div>`;
    if (can) {
      const pid = 'aiPause_' + w.worker.replace(/[^A-Za-z0-9_-]/g, '');
      h += `<div class="form-check form-switch my-1"><input class="form-check-input" type="checkbox" role="switch" id="${pid}" data-act="pause" data-worker="${esc(w.worker)}"${w.paused ? ' checked' : ''} aria-describedby="${pid}_h">
        <label class="form-check-label" for="${pid}">${esc(tr('modal.ai_tools.srv_pause'))}</label>
        <div class="form-text mt-0" id="${pid}_h">${esc(tr('modal.ai_tools.srv_pause_help'))}</div></div>`;
    }
    if (!r) h += `<div class="alert alert-warning py-1 px-2 my-1">${esc(tr('modal.ai_tools.srv_remote_old'))}</div>`;
    else if (!r.enabled) h += `<div class="alert alert-secondary py-1 px-2 my-1">${esc(tr('modal.ai_tools.srv_remote_off'))}</div>`;
    else if (!(r.cmds || []).includes('update')) h += `<div class="text-muted my-1">${esc(tr('modal.ai_tools.srv_remote_manual'))}</div>`;
    if (!can && w.remote) h += `<div class="text-muted my-1">${esc(tr('modal.ai_tools.srv_not_owner'))}</div>`;

    // tabella (2026-12-30): Server Ollama e Server ComfyUI per primi, poi worker e pacchetti; comandi con le icone
    const targets = r?.update_targets || [];
    const tgtOf = (id) => id === 'worker' ? 'worker' : id === 'ReseArchTools' ? 'tools' : 'comfyui';
    const pk = Object.entries(sCatalog).filter(([id, p]) => id === 'worker' || (id === 'ReseArchTools' && targets.includes('tools'))
                                                         || (p.target === 'comfyui' && (w.kinds || []).includes('comfy')));
    const hasOllama = (w.kinds || []).some(k => OLLAMA_KINDS.includes(k)) || !!w.ollama_version;
    const hasComfy = (w.kinds || []).includes('comfy');
    const unknown = `<span class="text-muted" title="${esc(tr('modal.ai_tools.srv_version_unknown_tip'))}">${esc(tr('modal.ai_tools.srv_version_unknown'))}</span>`;
    const tr2 = (name, inst, cat, actions) => `<tr><td>${name}</td><td>${inst}</td><td>${cat}</td><td class="text-end text-nowrap">${actions}</td></tr>`;
    let rows = '';
    if (hasOllama) {
      let act = '';
      if (acc('ollama_update')) {
        const fid = 'aiOllUpd_' + w.worker.replace(/[^A-Za-z0-9_-]/g, '');
        act = `<form class="d-inline-flex gap-1 align-items-center" data-act="ollama_update" data-worker="${esc(w.worker)}">
          <label class="visually-hidden" for="${fid}">${esc(tr('modal.ai_tools.srv_ollama_version_label'))}</label>
          <input type="text" class="form-control form-control-sm py-0" style="width:7rem" id="${fid}" placeholder="${esc(tr('modal.ai_tools.srv_ollama_latest'))}" pattern="\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}(-rc\\d{1,3})?" autocomplete="off">
          <button type="submit" class="btn btn-sm btn-outline-primary py-0 px-1" title="${esc(tr('modal.ai_tools.srv_ollama_update'))}" aria-label="${esc(tr('modal.ai_tools.srv_ollama_update'))}"><i class="bi bi-arrow-up-circle" aria-hidden="true"></i></button></form>`;
      }
      rows += tr2(esc(tr('modal.ai_tools.srv_row_ollama')), w.ollama_version ? esc(w.ollama_version) : unknown, '—', act);
    }
    if (hasComfy) {
      rows += tr2(esc(tr('modal.ai_tools.srv_row_comfy')), w.comfyui_version ? esc(w.comfyui_version) : unknown, '—',
        acc('comfyui_restart') ? iconBtn('bi-arrow-clockwise', tr('modal.ai_tools.srv_comfy_restart'), 'btn-outline-warning', `data-act="comfyui_restart" data-worker="${esc(w.worker)}"`) : '');
    }
    for (const [id, p] of pk) {
      const inst = (w.packages || {})[id] || (id === 'worker' ? w.version : '') || '';
      const old = inst !== p.version;
      let act = acc('update') && targets.includes(tgtOf(id))
        ? iconBtn(old ? 'bi-arrow-up-circle' : 'bi-arrow-repeat', tr(old ? 'modal.ai_tools.srv_update' : 'modal.ai_tools.srv_reinstall'), old ? 'btn-primary' : 'btn-outline-secondary', `data-act="update" data-worker="${esc(w.worker)}" data-pkg="${esc(id)}"`) : '';
      if (id === 'worker' && acc('restart')) act += ' ' + iconBtn('bi-bootstrap-reboot', tr('modal.ai_tools.srv_restart'), 'btn-outline-warning', `data-act="restart" data-worker="${esc(w.worker)}"`);
      if (id === 'worker' && acc('log')) act += ' ' + iconBtn('bi-journal-text', tr('modal.ai_tools.srv_log'), 'btn-outline-secondary', `data-act="log" data-worker="${esc(w.worker)}"`);
      rows += tr2(esc(p.name), inst ? esc(inst) : unknown, esc(p.version), act);
    }
    if (rows) {
      h += `<table class="table table-sm align-middle my-1"><thead><tr><th scope="col">${esc(tr('modal.ai_tools.col_name'))}</th>
        <th scope="col">${esc(tr('modal.ai_tools.srv_col_installed'))}</th><th scope="col">${esc(tr('modal.ai_tools.srv_col_catalog'))}</th><th scope="col"><span class="visually-hidden">${esc(tr('modal.ai_tools.flow_actions_col'))}</span></th></tr></thead><tbody>${rows}</tbody></table>`;
    }
    if (can && r?.enabled && r.admin === false && !acc('ollama_update')) h += `<div class="text-muted my-1">${esc(tr('modal.ai_tools.srv_admin_hint'))}</div>`;
    // ultimi comandi, una riga ciascuno: stato · comando · ora · messaggio (intero nel tooltip) · avanzamento
    const cmds = w.cmds || [];
    if (cmds.length) {
      const today = new Date().toISOString().slice(0, 10);
      const bad = cmds.filter(c => c.status === 'error' || c.status === 'expired').length;
      h += `<details class="mt-1" data-sec="cmds"><summary><strong>${esc(tr('modal.ai_tools.srv_cmds'))}</strong> <span class="text-muted">(${cmds.length})</span>`
        + (bad ? ` <i class="bi bi-x-square-fill text-danger" aria-hidden="true"></i><span class="visually-hidden">${esc(tr('modal.ai_tools.srv_cmds_bad', { n: bad }))}</span>` : '')
        + `</summary><ul class="list-unstyled mb-1">`;
      for (const c of cmds) {
        const when = c.created_at.slice(0, 10) === today ? c.created_at.slice(11, 16) : c.created_at.slice(5, 16);
        const [ic, col] = CMD_ICON[c.status] || ['bi-question-square', 'text-secondary'];
        const stTip = tr('modal.ai_tools.cmd_status_' + c.status) + (c.message && (c.status === 'error' || c.status === 'expired') ? ': ' + c.message : '');
        h += `<li class="d-flex align-items-center gap-2 border-bottom py-0" style="min-height:1.6rem">
          ${tip(`<i class="bi ${ic} ${col}"></i>`, stTip)}
          <span class="text-nowrap">${esc(cmdLabel(c))}</span><span class="text-muted text-nowrap">${esc(when)}</span>`
          + (c.status === 'running' && c.progress != null ? `<span class="progress flex-shrink-0" style="height:6px;width:5rem" role="progressbar" aria-valuenow="${c.progress}" aria-valuemin="0" aria-valuemax="100" aria-label="${esc(cmdLabel(c))}"><span class="progress-bar" style="width:${c.progress}%"></span></span>` : '')
          + (c.message ? `<span class="text-muted text-truncate" style="min-width:0" title="${esc(c.message)}">${esc(c.message)}</span>` : '')
          + (c.status === 'queued' && can ? `<button type="button" class="btn btn-link btn-sm p-0 ms-auto" data-act="cancel" data-cmd="${c.cmd_id}">${esc(tr('modal.ai_tools.srv_cancel'))}</button>` : '')
          + '</li>'
          + (c.cmd === 'log' && Array.isArray(c.result) ? `<li><details><summary class="small">${esc(tr('modal.ai_tools.srv_log_show', { n: c.result.length }))}</summary><pre class="small bg-light border p-1 mb-0" style="max-height:300px;overflow:auto">${esc(c.result.join('\n'))}</pre></details></li>` : '');
      }
      h += '</ul></details>';
    }
    return h + '</div></details>';
  }
  function serverCard(w) {
    const all = w.models || [];
    const comfy = all.filter(m => String(m?.name ?? m).startsWith('comfy:'));
    const ollama = all.filter(m => !/^(comfy|proc):/.test(String(m?.name ?? m)));   // proc: procedure (§20), nella scheda Ollama
    const hasOllama = w.kinds.some(k => OLLAMA_KINDS.includes(k)) || !!w.ollama_version;
    const hasComfy = w.kinds.includes('comfy');
    const canModels = w.mine && w.remote?.enabled && (w.remote.cmds || []).includes('ollama_pull');
    const hw = w.hw;
    // prima riga: led, nome (12 caratteri), bth/rlt, GPU e CPU con memoria libera/totale; il testo intero nel tooltip
    const cls = (c, lab, slots) => {
      const on = w.classes.includes(c);
      const full = on ? tr('modal.ai_tools.srv_' + lab + '_on', { slots: tr('modal.ai_tools.srv_slots', { n: slots }) }) : tr('modal.ai_tools.srv_' + lab + '_off');
      // attivo: lo stesso verde del led (tinta 152°), molto chiaro e poco saturo → #badecd, testo verde scuro
      return tip(lab, full, `badge border ${on ? '' : 'bg-light text-secondary'}`,
                 'width:3rem' + (on ? ';background-color:#badecd;color:#0b3d2a;border-color:#a6d3bd !important' : ''));
    };
    // in pausa (2026-12-30): led giallo, in linea ma senza lavori nuovi
    let row1 = `<i class="bi bi-circle-fill ${!w.online ? 'text-secondary' : w.paused ? 'text-warning' : 'text-success'} small" aria-hidden="true"></i>
      <h6 class="mb-0 text-truncate" style="width:12ch" title="${esc(w.worker)}">${esc(w.worker)}</h6>
      ${w.paused ? tip(esc(tr('modal.ai_tools.srv_paused')), tr('modal.ai_tools.srv_paused_tip'), 'badge text-bg-warning') : ''}
      ${cls('realtime', 'rlt', w.slots)} ${cls('batch', 'bth', w.batch_slots)}`;
    if (!w.online) row1 += `<span class="small text-muted">${esc(tr('modal.ai_tools.srv_offline', { ago: ago(w.age_s) }))}</span>`;
    else if (hw) {
      // GPU uguali in una voce sola («2× GTX 1080 Ti», VRAM sommata: è quella di un modello diviso fra le schede)
      const gruppi = [];
      for (const g of hw.gpus || []) {
        const x = gruppi.find(y => y.name === g.name && !!y.vram_total === !!g.vram_total);
        if (x) { x.n++; x.vram_total += g.vram_total || 0; x.vram_free += g.vram_free || 0; x.util = Math.max(x.util ?? 0, g.util ?? 0); }
        else gruppi.push({ ...g, n: 1, vram_total: g.vram_total || 0, vram_free: g.vram_free || 0 });
      }
      for (const g of gruppi) {
        const nome = (g.n > 1 ? g.n + '× ' : '') + shortHw(g.name);
        if (g.vram_total) {
          const full = tr('modal.ai_tools.srv_gpu_tip', { name: (g.n > 1 ? g.n + '× ' : '') + g.name, free: gb1(g.vram_free), total: gb1(g.vram_total), util: g.util ?? '?' });
          row1 += tip(`<strong>GPU</strong> ${esc(nome)} — ${esc(freeTot(g.vram_free, g.vram_total))}`, full, 'small text-truncate d-inline-block align-middle', 'max-width:22rem');
        } else {
          // memoria unificata (DGX Spark): la GPU usa la RAM, che è nella voce della CPU
          row1 += tip(`<strong>GPU</strong> ${esc(nome)} — ${esc(tr('modal.ai_tools.srv_gpu_unified'))}`,
                      tr('modal.ai_tools.srv_gpu_unified_tip', { name: g.name, free: gb1(hw.ram_free), total: gb1(hw.ram_total) }),
                      'small text-truncate d-inline-block align-middle', 'max-width:22rem');
        }
      }
      if (!(hw.gpus || []).length) row1 += `<span class="small text-muted">${esc(tr('modal.ai_tools.srv_gpu_none'))}</span>`;
      if (hw.ram_total) {
        const full = tr('modal.ai_tools.srv_cpu_tip', { name: hw.cpu || '?', cores: hw.cores ?? '?', free: gb1(hw.ram_free), total: gb1(hw.ram_total) });
        row1 += tip(`<strong>CPU</strong> ${esc(shortHw(hw.cpu))} — ${esc(freeTot(hw.ram_free, hw.ram_total))}`, full, 'small text-truncate d-inline-block align-middle', 'max-width:22rem');
      }
    }
    let h = `<section class="card" aria-label="${esc(w.worker)}" data-worker="${esc(w.worker)}"><div class="card-body p-2">
      <div class="d-flex flex-wrap align-items-center gap-2">${row1}</div>`;
    // seconda riga: modelli in memoria e lavori in corso
    if (w.online) {
      const run = w.running || [], jobs = w.jobs || [];
      const nJobs = jobs.reduce((a, j) => a + j.n, 0);
      h += `<div class="small mt-1">`
        + (hasOllama ? `<strong>${esc(tr('modal.ai_tools.srv_running'))}:</strong> `
            + (run.length ? run.map(r => `<code>${esc(r.name)}</code>${r.size_vram ? ` <span class="text-muted">(${esc(tr('modal.ai_tools.srv_vram'))} ${esc(gb(r.size_vram))})</span>` : ''}`).join(', ')
                          : `<span class="text-muted">${esc(tr('modal.ai_tools.srv_running_none'))}</span>`) + ' · ' : '')
        + `<strong>${esc(tr('modal.ai_tools.srv_jobs'))}:</strong> `
        + (nJobs ? jobs.map(j => `${esc(j.kind)} <code>${esc(j.model)}</code>${j.n > 1 ? ' ×' + j.n : ''} <span class="text-muted">(${j.class === 'batch' ? 'bth' : 'rlt'})</span>`).join(', ')
                 : `<span class="text-muted">${esc(tr('modal.ai_tools.srv_jobs_none'))}</span>`)
        + '</div>';
    }
    // Ollama e ComfyUI con la stessa forma (2026-12-30): versione · disco dei modelli · elenco apribile
    const disk = (d) => d ? ' · ' + tip(`<i class="bi bi-hdd me-1"></i>${esc(tr('modal.ai_tools.srv_disk_short', { free: gb1(d.free), total: g1(d.total) }))}`, tr('modal.ai_tools.srv_disk_tip', { free: gb1(d.free), total: gb1(d.total) })) : '';
    if (hasOllama) {
      h += `<details class="small mt-1 border-top pt-1" data-sec="models"><summary><strong>Ollama${w.ollama_version ? ' ' + esc(w.ollama_version) : ''}</strong>${disk(hw?.disks?.ollama)} · ${esc(tr('modal.ai_tools.srv_models', { n: ollama.length }))}</summary>`;
      if (ollama.length) {
        h += `<div class="table-responsive"><table class="table table-sm mb-0 mt-1"><thead><tr>
            <th scope="col">${esc(tr('modal.ai_tools.col_name'))}</th><th scope="col">${esc(tr('modal.ai_tools.srv_col_params'))}</th>
            <th scope="col">${esc(tr('modal.ai_tools.srv_col_quant'))}</th><th scope="col" class="text-end">${esc(tr('modal.ai_tools.srv_col_size'))}</th>${canModels ? '<th scope="col"><span class="visually-hidden">' + esc(tr('modal.ai_tools.srv_model_rm')) + '</span></th>' : ''}</tr></thead><tbody>`
          + ollama.map(m => {
              const name = typeof m === 'string' ? m : m.name;
              const rm = canModels ? `<td class="text-end">${iconBtn('bi-trash', tr('modal.ai_tools.srv_model_rm_of', { model: name, worker: w.worker }), 'btn-outline-danger', `data-act="ollama_rm" data-worker="${esc(w.worker)}" data-model="${esc(name)}"`)}</td>` : '';
              return typeof m === 'string' ? `<tr><td colspan="4"><code>${esc(m)}</code></td>${rm}</tr>`
                : `<tr><td><code>${esc(m.name)}</code>${reqFor(m.name) ? ' ' + tip('<i class="bi bi-lock-fill text-warning"></i>', tr('modal.ai_tools.srv_model_required', { why: reqFor(m.name) })) : ''}</td><td>${esc(m.parameters || '')}</td><td>${esc(m.quantization || '')}</td><td class="text-end text-nowrap">${esc(gb(m.size))}</td>${rm}</tr>`;
            }).join('')
          + '</tbody></table></div>';
      } else h += `<div class="text-muted">${esc(tr('modal.ai_tools.srv_models_none'))}</div>`;
      if (canModels) {
        const fid = 'aiPull_' + w.worker.replace(/[^A-Za-z0-9_-]/g, '');
        h += `<form class="d-flex flex-wrap gap-2 align-items-center mt-1" data-act="ollama_pull" data-worker="${esc(w.worker)}">
          <label class="visually-hidden" for="${fid}">${esc(tr('modal.ai_tools.srv_model_add_label'))}</label>
          <input type="text" class="form-control form-control-sm" style="max-width:18rem" id="${fid}" placeholder="qwen3.8:27b" required pattern="[A-Za-z0-9][A-Za-z0-9._:/\\-]{0,127}" autocomplete="off">
          <button type="submit" class="btn btn-sm btn-outline-primary py-0">${esc(tr('modal.ai_tools.srv_model_add'))}</button>
          <a class="small" href="https://ollama.com/search" target="_blank" rel="noopener">${esc(tr('modal.ai_tools.srv_model_library'))}</a></form>`;
      }
      h += '</details>';
    }
    if (hasComfy) {
      // sintesi di quello che si gestisce nella scheda ComfyUI: flussi pronti (verde) e non pronti con che cosa manca
      // (giallo; il proprietario e l'amministratore lo sanno dal worker)
      const ready = comfy.map(m => String(m?.name ?? m).slice(6));
      const missing = Object.entries(w.comfy_missing || {}).filter(([n]) => !ready.includes(n));
      const led = (ok, why) => tip(`<i class="bi bi-circle-fill ${ok ? 'text-success' : 'text-warning'}"></i>`, why);
      h += `<details class="small mt-1 border-top pt-1" data-sec="comfy"><summary><strong>ComfyUI${w.comfyui_version ? ' ' + esc(w.comfyui_version) : ''}</strong>${disk(hw?.disks?.comfyui)} · ${esc(tr('modal.ai_tools.srv_comfy_ready', { n: ready.length, m: ready.length + missing.length }))}</summary>`
        + `<table class="table table-sm mb-0 mt-1"><tbody>`
        + ready.map(n => `<tr><td style="width:1.5rem">${led(true, tr('modal.ai_tools.led_ready'))}</td><td><code>${esc(n)}</code></td></tr>`).join('')
        + missing.map(([n, what]) => `<tr><td style="width:1.5rem">${led(false, tr('modal.ai_tools.flow_missing') + ': ' + [].concat(what).join(', '))}</td><td><code>${esc(n)}</code> <span class="text-muted">${esc(tr('modal.ai_tools.flow_missing'))}: ${esc([].concat(what).slice(0, 4).join(', '))}</span></td></tr>`).join('')
        + (ready.length + missing.length ? '' : `<tr><td class="text-muted">${esc(tr('modal.ai_tools.srv_comfy_none'))}</td></tr>`)
        + `</tbody></table>${w.mine ? `<button type="button" class="btn btn-link btn-sm p-0 mt-1" data-act="goto_comfy">${esc(tr('modal.ai_tools.srv_comfy_goto'))}</button>` : ''}</details>`;
    }
    if (w.mine || w.owner !== undefined) h += manageHtml(w);
    return h + '</div></section>';
  }
  async function loadServers() {
    clearTimeout(sTimer); sTimer = null; sLast = Date.now();
    if (!sList.children.length) sStatus.textContent = tr('modal.ai_tools.loading');
    let busy = false;
    try {
      const d = await fJson('api/ai_machines.php?action=list');
      sCatalog = d.catalog || {};
      sReq = d.required || {};
      const list = d.machines || [];
      const online = list.filter(m => m.online).length;
      badge(sCount, online);
      sStatus.textContent = online ? tr('modal.ai_tools.servers_online', { n: online }) : tr('modal.ai_tools.servers_empty');
      busy = list.some(m => (m.cmds || []).some(c => c.status === 'queued' || c.status === 'running'));
      // sezioni aperte e testo che si sta scrivendo restano dopo l'aggiornamento
      const open = new Set([...sList.querySelectorAll('section details[open]')].map(x => x.closest('section').dataset.worker + '|' + x.dataset.sec));
      const typed = new Map([...sList.querySelectorAll('form[data-act] input')].filter(i => i.value).map(i => [i.id, i.value]));
      const focus = document.activeElement?.id;
      sList.innerHTML = list.map(serverCard).join('');
      sList.querySelectorAll('section details[data-sec]').forEach(x => { if (open.has(x.closest('section').dataset.worker + '|' + x.dataset.sec)) x.open = true; });
      typed.forEach((v, id) => { const i = document.getElementById(id); if (i) i.value = v; });
      if (focus) document.getElementById(focus)?.focus();
    } catch (e) {
      sStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message;
    }
    // ogni 30 s finché la scheda è visibile; ogni 3 s mentre un comando è in attesa o in corso
    if (isOpen && activeTab() === 'aiTabServers') sTimer = setTimeout(loadServers, busy ? 3000 : 30000);
  }
  async function machineCmd(worker, cmd, args = {}) {
    try {
      await fJson('api/ai_machines.php?action=cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                                     body: JSON.stringify({ worker, cmd, args }) });
      sStatus.textContent = tr('modal.ai_tools.srv_cmd_sent', { worker });
    } catch (e) {
      sStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message;
    }
    loadServers();
  }
  sList.addEventListener('click', (ev) => {
    const b = ev.target.closest('button[data-act]');
    if (!b) return;
    const { act, worker } = b.dataset;
    if (act === 'cancel') {
      fJson('api/ai_machines.php?action=cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                                  body: JSON.stringify({ cmd_id: Number(b.dataset.cmd) }) })
        .catch(e => { sStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }).then(loadServers);
    } else if (act === 'ollama_rm') {
      const m = b.dataset.model, why = reqFor(m);
      if (confirm(why ? tr('modal.ai_tools.srv_model_rm_confirm_req', { model: m, worker, why }) : tr('modal.ai_tools.srv_model_rm_confirm', { model: m, worker }))) rmModel(worker, m, false);
    } else if (act === 'update') {
      if (b.dataset.pkg === 'ReseArchTools' && !confirm(tr('modal.ai_tools.srv_tools_update_confirm', { worker }))) return;
      machineCmd(worker, 'update', { package: b.dataset.pkg });
    } else if (act === 'restart') {
      if (confirm(tr('modal.ai_tools.srv_restart_confirm', { worker }))) machineCmd(worker, 'restart');
    } else if (act === 'comfyui_restart') {
      if (confirm(tr('modal.ai_tools.srv_comfy_restart_confirm', { worker }))) machineCmd(worker, 'comfyui_restart');
    } else if (act === 'log') {
      machineCmd(worker, 'log', { lines: 200 });
    } else if (act === 'goto_comfy') {
      bootstrap.Tab.getOrCreateInstance(document.getElementById('aiTabFlowsBtn')).show();
    }
  });
  // togliere un modello: se serve alla piattaforma ed è l'ultima macchina che lo ha, la piattaforma chiede una
  // seconda conferma (errore model_required_last) e solo allora si rimanda con force
  async function rmModel(worker, model, force) {
    try {
      await fJson('api/ai_machines.php?action=cmd', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                                     body: JSON.stringify({ worker, cmd: 'ollama_rm', args: { model, force } }) });
      sStatus.textContent = tr('modal.ai_tools.srv_cmd_sent', { worker });
    } catch (e) {
      if (e.code === 'model_required_last' && !force) {
        if (confirm(tr('modal.ai_tools.srv_model_rm_last', { model, worker, why: (e.data?.reasons || []).join(' · ') }))) return rmModel(worker, model, true);
        sStatus.textContent = '';
      } else sStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message;
    }
    loadServers();
  }
  sList.addEventListener('change', async (ev) => {
    const sw = ev.target.closest('input[data-act="pause"]');
    if (!sw) return;
    try {
      await fJson('api/ai_machines.php?action=pause', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                                                       body: JSON.stringify({ worker: sw.dataset.worker, paused: sw.checked }) });
      sStatus.textContent = tr(sw.checked ? 'modal.ai_tools.srv_paused_done' : 'modal.ai_tools.srv_resumed_done', { worker: sw.dataset.worker });
    } catch (e) { sStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
    loadServers();
  });
  sList.addEventListener('submit', (ev) => {
    const fu = ev.target.closest('form[data-act="ollama_update"]');
    if (fu) {
      ev.preventDefault();
      const version = fu.querySelector('input').value.trim();
      if (confirm(tr('modal.ai_tools.srv_ollama_update_confirm', { worker: fu.dataset.worker, version: version || tr('modal.ai_tools.srv_ollama_latest') }))) {
        machineCmd(fu.dataset.worker, 'ollama_update', version ? { version } : {});
      }
      return;
    }
    const f = ev.target.closest('form[data-act="ollama_pull"]');
    if (!f) return;
    ev.preventDefault();
    const inp = f.querySelector('input');
    const model = inp.value.trim();
    if (!model) return;
    inp.value = '';
    machineCmd(f.dataset.worker, 'ollama_pull', { model });
  });
  document.getElementById('aiServersRefresh').addEventListener('click', loadServers);

  // ── scheda Programmi ──
  const status = document.getElementById('aiToolsStatus');
  const table = document.getElementById('aiToolsTable');
  const body = document.getElementById('aiToolsBody');
  // il catalogo serve a tre schede (Programmi, Ollama, ComfyUI): una richiesta per apertura della finestra
  let pkgP = null;
  const getPackages = () => (pkgP ??= fJson('api/ai_tools.php?action=list').catch(e => { pkgP = null; throw e; }));
  // le procedure certificate non si scaricano: le installa il worker (sezione Procedure della scheda Ollama)
  const pkgTab = (p) => p.target === 'procedure' ? 'procedure' : p.tab || (p.target === 'comfyui' && p.role === 'nodes' ? 'comfyui' : '');
  const shaHtml = (p) => `<details class="text-muted mt-1" style="font-size:.75rem"><summary>${esc(tr('modal.ai_tools.sha'))}</summary>
      <code style="word-break:break-all">${esc(p.sha256)}</code></details>`;
  // scarica: solo l'icona, la scritta nel tooltip (2026-12-31)
  const dlHtml = (p) => `<a class="btn btn-sm btn-outline-primary py-0 px-1" href="api/ai_tools.php?action=download&amp;id=${encodeURIComponent(p.id)}"
       download title="${esc(tr('modal.ai_tools.download_of', { name: p.name, size: size(p.size) }))}" aria-label="${esc(tr('modal.ai_tools.download_of', { name: p.name, size: size(p.size) }))}">
      <i class="bi bi-download" aria-hidden="true"></i></a> <span class="small text-muted">${size(p.size)}</span>`;
  // sistemi operativi su cui gira un pacchetto (catalogo: os)
  const OS_ICON = { windows: ['bi-windows', 'Windows'], linux: ['bi-ubuntu', 'Linux'], macos: ['bi-apple', 'macOS'] };
  const osIcons = (p) => (p.os || []).map(o => OS_ICON[o] ? tip(`<i class="bi ${OS_ICON[o][0]}"></i>`, tr('modal.ai_tools.os_runs_on', { os: OS_ICON[o][1] }), 'text-secondary ms-1') : '').join('');
  // prima colonna: i sistemi operativi, uno sotto l'altro (2026-12-31)
  const osCol = (p) => `<td class="text-center text-secondary" style="width:3rem">${(p.os || []).map(o => OS_ICON[o]
      ? `<div>${tip(`<i class="bi ${OS_ICON[o][0]}"></i>`, tr('modal.ai_tools.os_runs_on', { os: OS_ICON[o][1] }))}</div>` : '').join('')}</td>`;
  const pkgRow = (p) => `<tr>${osCol(p)}<th scope="row">${esc(p.name)}</th><td class="text-nowrap">${esc(p.version)}</td>
      <td class="small">${esc(p.description)}${shaHtml(p)}</td><td class="text-nowrap">${dlHtml(p)}</td></tr>`;
  async function loadPkgTable(tab, st, tb, bd) {
    st.textContent = tr('modal.ai_tools.loading');
    st.classList.remove('d-none', 'text-danger');
    tb.classList.add('d-none');
    try {
      // Programmi: prima il worker (aggiunge un computer alla rete), poi il Bridge (serve per ComfyUI), poi ReseArch Tools
      const ORDER = ['worker', 'research_bridge', 'ReseArchTools'];
      const pos = (p) => { const i = ORDER.indexOf(p.id); return i === -1 ? ORDER.length : i; };
      const list = (await getPackages()).filter(p => pkgTab(p) === tab).sort((a, b) => pos(a) - pos(b));
      if (!list.length) { st.textContent = tr('modal.ai_tools.empty'); return; }
      bd.innerHTML = list.map(pkgRow).join('');
      st.classList.add('d-none');
      tb.classList.remove('d-none');
    } catch (e) {
      st.classList.add('text-danger');
      st.textContent = tr('modal.ai_tools.error') + ' ' + e.message;
    }
  }
  const loadPackages = () => loadPkgTable('', status, table, body);
  // programmi della scheda Ollama (es. Lettore): una scheda come le procedure, con il download in alto
  const progCard = (p) => `<section class="card" aria-labelledby="aiProg_${esc(p.id)}"><div class="card-body p-2 small">
      <div class="d-flex flex-wrap align-items-center gap-2">${tag('prog')} <h6 class="mb-0" id="aiProg_${esc(p.id)}">${esc(p.name)}</h6>${osIcons(p)}
        <span class="text-muted">${esc(p.version)}</span><span class="ms-auto text-nowrap">${dlHtml(p)}</span></div>
      <div class="mt-1">${esc(p.description)}</div>
      <details class="small mt-1"><summary>${esc(tr('modal.ai_tools.flow_requires'))}</summary><div class="border rounded p-2 mt-1">
        <div>${esc(tr('modal.ai_tools.prog_how'))}</div>${shaHtml(p)}</div></details></div></section>`;
  async function loadOllamaPkgs() {
    const st = document.getElementById('aiOllamaStatus'), list = document.getElementById('aiOllamaList');
    st.textContent = tr('modal.ai_tools.loading');
    try {
      const l = (await getPackages()).filter(p => pkgTab(p) === 'ollama');
      list.innerHTML = l.map(progCard).join('');
      st.textContent = l.length ? '' : tr('modal.ai_tools.empty');
    } catch (e) { st.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  }
  const loadOllama = () => { loadProcs(); loadOllamaPkgs(); };

  // ── disponibilità di procedure e flussi sulle macchine (api/ai_machines.php?action=offers, §20) ──
  let offersP = null;
  const getOffers = (fresh) => { if (fresh) offersP = null; return (offersP ??= fJson('api/ai_machines.php?action=offers').catch(e => { offersP = null; throw e; })); };
  const postMachines = (action, body) => fJson('api/ai_machines.php?action=' + action,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const lbl = (x) => typeof x === 'object' && x ? (x[document.documentElement.lang] || x.en || Object.values(x)[0] || '') : String(x ?? '');
  let offerSeq = 0;
  // Disponibilità su una riga (2026-12-30, §19.14): interruttore (spento = sospesa, le scelte restano), quattro
  // icone che sono tasti on/off — «solo tu» e «piattaforma» escludono le altre; «ricerche» e «work package» si
  // accendono solo se nel menu c'è almeno un gruppo scelto — e il menu «Rendi disponibile a:» (solo gruppi).
  const OFFER_ICONS = { owner: 'bi-person-fill', platform: 'bi-people-fill', research: 'bi-journal-bookmark-fill', wp: 'bi-folder-fill' };
  const OFFER_TIPS  = { owner: 'modal.ai_tools.offer_tip_owner', platform: 'modal.ai_tools.offer_tip_platform',
                        research: 'modal.ai_tools.offer_tip_research', wp: 'modal.ai_tools.offer_tip_wp' };
  const offersOf = (od, kind, name, worker) => (od?.offers || []).filter(o => o.worker === worker && o.kind === kind && o.name === name);
  function offerState(offs) {
    const on = (s) => offs.some(o => o.scope === s && o.active);
    const picked = (s) => offs.filter(o => o.scope === s);
    return { switchOn: offs.length > 0 && !offs[0].suspended, on, picked,
             names: (s) => picked(s).map(o => o.label || '#' + o.scope_id).join(', ') };
  }
  function offerIcons(offs, can) {
    const st = offerState(offs);
    return ['owner', 'platform', 'research', 'wp'].map(s => {
      const on = st.on(s);
      let why = '';
      if (!st.switchOn) why = tr('modal.ai_tools.offer_why_switch');
      else if (!on && (s === 'owner' || s === 'platform') && ['owner', 'platform', 'research', 'wp'].some(x => x !== s && st.on(x))) why = tr('modal.ai_tools.offer_why_exclusive');
      else if (!on && (s === 'research' || s === 'wp') && (st.on('owner') || st.on('platform'))) why = tr('modal.ai_tools.offer_why_exclusive');
      else if (!on && (s === 'research' || s === 'wp') && !st.picked(s).length) why = tr('modal.ai_tools.offer_why_pick');
      const full = tr(OFFER_TIPS[s], { list: st.names(s) || '—' }) + ' — ' + tr(on ? 'modal.ai_tools.offer_on' : 'modal.ai_tools.offer_off') + (why ? ' · ' + why : '');
      const cls = `btn btn-sm py-0 px-1 ${on ? 'btn-primary' : 'btn-outline-secondary'}${st.switchOn ? '' : ' opacity-50'}`;
      // un tasto disabilitato non mostra il tooltip: il title sta sul contenitore
      return `<span class="d-inline-block" title="${esc(full)}">` + (can
        ? `<button type="button" class="${cls}" data-offer-icon="${s}" aria-pressed="${on}"${why ? ' disabled' : ''}><i class="bi ${OFFER_ICONS[s]}" aria-hidden="true"></i><span class="visually-hidden">${esc(full)}</span></button>`
        : `<span class="${cls} disabled"><i class="bi ${OFFER_ICONS[s]}" aria-hidden="true"></i><span class="visually-hidden">${esc(full)}</span></span>`) + '</span>';
    }).join('');
  }
  function offerChecks(od, offs, key) {
    const has = (scope, id) => offs.some(o => o.scope === scope && Number(o.scope_id) === Number(id));
    // gruppi sceglibili, più quelli già scelti (anche se nel frattempo non ne fai più parte)
    const groups = (scope) => {
      const out = (od?.scopes || []).filter(s => s.scope === scope).map(s => ({ id: s.id, label: s.label }));
      for (const o of offs) if (o.scope === scope && !out.some(x => Number(x.id) === Number(o.scope_id))) out.push({ id: o.scope_id, label: o.label || '#' + o.scope_id });
      return out;
    };
    const check = (scope, id, label) => {
      const cid = `aiOffC${key}_${scope}_${id}`;
      return `<div class="form-check"><input class="form-check-input" type="checkbox" id="${cid}" data-offer-pick data-scope="${scope}" data-scope-id="${id}"${has(scope, id) ? ' checked' : ''}>
        <label class="form-check-label" for="${cid}">${esc(label)}</label></div>`;
    };
    const res = groups('research'), wps = groups('wp');
    return `<h6 class="dropdown-header px-0"><i class="bi ${OFFER_ICONS.research} me-1" aria-hidden="true"></i>${esc(tr('modal.ai_tools.offer_group_research'))}</h6>`
      + (res.length ? res.map(s => check('research', s.id, s.label)).join('') : `<div class="text-muted">${esc(tr('modal.ai_tools.offer_none_groups'))}</div>`)
      + `<h6 class="dropdown-header px-0 mt-1"><i class="bi ${OFFER_ICONS.wp} me-1" aria-hidden="true"></i>${esc(tr('modal.ai_tools.offer_group_wp'))}</h6>`
      + (wps.length ? wps.map(s => check('wp', s.id, s.label)).join('') : `<div class="text-muted">${esc(tr('modal.ai_tools.offer_none_groups'))}</div>`);
  }
  /** Interruttore, icone e menu della disponibilità di kind/name su worker; can = macchina tua (modificabile). */
  function offerControls(od, kind, name, worker, can) {
    const offs = offersOf(od, kind, name, worker), key = ++offerSeq;
    let h = `<span class="d-inline-flex flex-wrap align-items-center gap-1" data-offer-ctl data-key="${key}" data-worker="${esc(worker)}" data-kind="${kind}" data-name="${esc(name)}">`;
    if (can) h += `<span class="form-check form-switch mb-0 d-inline-block"><input class="form-check-input" type="checkbox" role="switch" data-offer-toggle id="aiOffT${key}"${offerState(offs).switchOn ? ' checked' : ''}>
        <label class="visually-hidden" for="aiOffT${key}">${esc(tr('modal.ai_tools.offer_active_on', { worker }))}</label></span>`;
    h += `<span class="d-inline-flex gap-1" data-offer-icons>${offerIcons(offs, can)}</span>`;
    if (can) h += `<span class="dropdown d-inline-block"><button type="button" class="btn btn-sm btn-outline-secondary py-0 dropdown-toggle" data-bs-toggle="dropdown" data-bs-auto-close="outside" aria-expanded="false">${esc(tr('modal.ai_tools.offer_menu'))}</button>
        <div class="dropdown-menu p-2 small" style="min-width:17rem;max-height:22rem;overflow:auto" data-offer-menu>${offerChecks(od, offs, key)}</div></span>`;
    return h + '</span>';
  }
  function refreshOfferCtl(ctl, od) {
    const { worker, kind, name, key } = ctl.dataset;
    const offs = offersOf(od, kind, name, worker);
    const t = ctl.querySelector('[data-offer-toggle]');
    if (t) t.checked = offerState(offs).switchOn;
    ctl.querySelector('[data-offer-icons]').innerHTML = offerIcons(offs, !!t);
    const menu = ctl.querySelector('[data-offer-menu]');
    if (menu) menu.innerHTML = offerChecks(od, offs, key);
  }
  /** Tasto a icona con etichetta per i lettori di schermo e tooltip (installa, aggiorna, cestino). */
  const iconBtn = (icon, label, cls, attrs) => `<button type="button" class="btn btn-sm py-0 px-1 ${cls}" ${attrs} title="${esc(label)}" aria-label="${esc(label)}"><i class="bi ${icon}" aria-hidden="true"></i></button>`;
  // ── riga di un server, uguale per procedure e flussi (2026-12-30): led · nome · interruttore · icone · menu ·
  // installa/aggiorna · togli · versione. Led: verde = pronto, acceso e in linea; giallo = manca o da aggiornare
  // (si può installare); rosso = il server non può riceverlo; grigio = spento dall'interruttore o fuori linea.
  const LED = { ok: 'text-success', missing: 'text-warning', blocked: 'text-danger', off: 'text-secondary' };
  function ledOf(base, why, switchOn, online) {
    if (base !== 'ok') return [base, why];
    if (!switchOn) return ['off', tr('modal.ai_tools.led_switch_off')];
    if (!online) return ['off', tr('modal.ai_tools.led_offline')];
    return ['ok', why];
  }
  const ledHtml = ([k, why]) => `<span class="d-inline-block" data-led title="${esc(why)}"><i class="bi bi-circle-fill ${LED[k]}" aria-hidden="true"></i><span class="visually-hidden">${esc(why)}</span></span>`;
  function paintLed(row, od) {
    const { worker, kind, name, base, why, online } = row.dataset;
    const on = offerState(offersOf(od, kind, name, worker)).switchOn;
    row.querySelector('[data-led]').outerHTML = ledHtml(ledOf(base, why, on, online === '1'));
  }
  function serverRow(od, m, kind, name, base, why, actions, version) {
    const on = offerState(offersOf(od, kind, name, m.worker)).switchOn;
    return `<div class="d-flex flex-wrap align-items-center gap-2 py-1 border-bottom" data-mrow data-worker="${esc(m.worker)}" data-kind="${kind}" data-name="${esc(name)}"
        data-base="${base}" data-why="${esc(why)}" data-online="${m.online ? 1 : 0}">
      ${ledHtml(ledOf(base, why, on, m.online))}
      <span class="fw-semibold text-truncate" style="width:12ch" title="${esc(m.worker)}">${esc(m.worker)}</span>
      ${offerControls(od, kind, name, m.worker, true)}${actions}${version ? `<span class="text-muted">${esc(version)}</span>` : ''}</div>`;
  }
  /** «Disponibilità server»: le righe dei propri server, apribile come i requisiti. */
  const availHtml = (id, open, rows) => `<details class="small mt-1" data-avail="${esc(id)}"${open ? ' open' : ''}><summary>${esc(tr('modal.ai_tools.avail_title'))}</summary>
      <div class="border rounded px-2 py-1 mt-1">${rows || `<div class="text-muted py-1">${esc(tr('modal.ai_tools.avail_none'))}</div>`}</div></details>`;
  /** A chi è disponibile ora, in una frase (avvisi dell'interruttore e delle icone). */
  function offerDescribe(offs, kind, name, worker) {
    const st = offerState(offs);
    const what = tr(kind === 'proc' ? 'modal.ai_tools.offer_what_proc' : 'modal.ai_tools.offer_what_flow', { name, worker });
    if (!st.switchOn) return what + ' ' + tr('modal.ai_tools.offer_desc_off');
    if (st.on('owner')) return what + ' ' + tr('modal.ai_tools.offer_desc_owner');
    if (st.on('platform')) return what + ' ' + tr('modal.ai_tools.offer_desc_platform');
    const parts = [];
    if (st.on('research')) parts.push(tr('modal.ai_tools.offer_desc_research', { list: st.names('research') }));
    if (st.on('wp')) parts.push(tr('modal.ai_tools.offer_desc_wp', { list: st.names('wp') }));
    return what + ' ' + (parts.length ? tr('modal.ai_tools.offer_desc_groups', { list: parts.join(tr('modal.ai_tools.offer_desc_and')) })
                                       : tr('modal.ai_tools.offer_desc_none'));
  }
  // cambi di disponibilità, uguali nelle schede Ollama e ComfyUI: si aggiorna solo la riga (il menu resta aperto)
  function bindOffers(root, statusEl) {
    const apply = async (ctl, body, focusId, tell) => {
      const { worker, kind, name } = ctl.dataset;
      try { await postMachines('offer_set', { worker, kind, name, ...body }); }
      catch (e) { statusEl.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
      try {
        const od = await getOffers(true);
        root.querySelectorAll('[data-offer-ctl]').forEach(c => {
          if (c.dataset.worker === worker && c.dataset.kind === kind && c.dataset.name === name) {
            refreshOfferCtl(c, od);
            const row = c.closest('[data-mrow]');
            if (row) paintLed(row, od);
          }
        });
        if (focusId) document.getElementById(focusId)?.focus();
        if (tell) alert(offerDescribe(offersOf(od, kind, name, worker), kind, name, worker));
      } catch (e) { statusEl.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
    };
    root.addEventListener('change', (ev) => {
      const inp = ev.target, ctl = inp.closest('[data-offer-ctl]');
      if (!ctl) return;
      if (inp.matches('[data-offer-toggle]')) apply(ctl, { op: 'switch', on: inp.checked }, inp.id, inp.checked);
      else if (inp.matches('[data-offer-pick]')) apply(ctl, { op: 'pick', scope: inp.dataset.scope, scope_id: Number(inp.dataset.scopeId), on: inp.checked }, inp.id, false);
    });
    root.addEventListener('click', (ev) => {
      const b = ev.target.closest('button[data-offer-icon]'), ctl = b?.closest('[data-offer-ctl]');
      if (!b || !ctl) return;
      const s = b.dataset.offerIcon, turnOn = b.getAttribute('aria-pressed') !== 'true';
      apply(ctl, { op: 'icon', scope: s, on: turnOn }, null, turnOn && (s === 'research' || s === 'wp'));
    });
  }

  // ── procedure certificate (scheda Ollama) ──
  const pStatus = document.getElementById('aiProcStatus');
  const pList = document.getElementById('aiProcList');
  let pTimer = null;
  function procCard(p, d, openReq, openAvail) {
    const inputs = (p.inputs || []).map(i => `<li>${esc(lbl(i.label) || i.key)} <span class="text-muted">(${esc(i.kind)}${i.ext ? ': ' + esc([].concat(i.ext).join(', ')) : ''}${i.default != null ? ' · ' + esc(tr('modal.ai_tools.proc_default', { v: i.default })) : ''})</span></li>`).join('');
    const outputs = (p.outputs || []).map(o => `<li>${esc(lbl(o.label) || o.key)} <span class="text-muted">(${esc(o.kind)}${o.ext ? ': ' + esc([].concat(o.ext).join(', ')) : ''})</span></li>`).join('');
    const rows = d.machines.map(m => {
      const inst = m.packages?.[p.id] || '';
      const can = !!(m.remote?.enabled && (m.remote.update_targets || []).includes('procedure'));
      const missing = (p.models || []).filter(x => !m.models.includes(x) && !m.models.includes(x + ':latest'));
      const [base, why] = !can ? ['blocked', tr(m.remote ? 'modal.ai_tools.proc_no_remote' : 'modal.ai_tools.srv_remote_old')]
        : !inst ? ['missing', tr('modal.ai_tools.led_not_installed')]
        : inst !== p.version ? ['missing', tr('modal.ai_tools.led_outdated', { v: p.version })]
        : missing.length ? ['missing', tr('modal.ai_tools.proc_missing_models', { models: missing.join(', ') })]
        : ['ok', tr('modal.ai_tools.led_ready')];
      const upd = !inst || inst !== p.version;
      const actions = can
        ? iconBtn(!inst ? 'bi-download' : upd ? 'bi-arrow-up-circle' : 'bi-arrow-repeat',
                  tr(!inst ? 'modal.ai_tools.proc_install_on' : upd ? 'modal.ai_tools.proc_update_on' : 'modal.ai_tools.proc_reinstall_on', { worker: m.worker }),
                  upd ? 'btn-primary' : 'btn-outline-secondary', `data-proc-cmd="update" data-worker="${esc(m.worker)}" data-pkg="${esc(p.id)}"`)
          + (inst ? iconBtn('bi-trash', tr('modal.ai_tools.proc_rm_on', { worker: m.worker }), 'btn-outline-danger', `data-proc-cmd="uninstall" data-worker="${esc(m.worker)}" data-pkg="${esc(p.id)}"`) : '')
        : '';
      return serverRow(d, m, 'proc', p.id, base, why, actions, inst);
    }).join('');
    return `<section class="card" aria-labelledby="aiProc_${esc(p.id)}"><div class="card-body p-2 small">
      <div class="d-flex flex-wrap align-items-center gap-2">${tag('proc')} <h6 class="mb-0" id="aiProc_${esc(p.id)}">${esc(p.name)}</h6>
        <span class="text-muted">${esc(p.version)}</span>${p.engine ? `<span class="badge text-bg-light border">${esc(p.engine)}</span>` : ''}</div>
      <div class="mt-1">${esc(p.description)}</div>
      <details class="small mt-1" data-req="${esc(p.id)}"${openReq.has(p.id) ? ' open' : ''}><summary>${esc(tr('modal.ai_tools.flow_requires'))}</summary><div class="border rounded p-2 mt-1">
        <strong>${esc(tr('modal.ai_tools.flow_in'))}</strong><ul class="mb-1">${inputs || '<li>—</li>'}</ul>
        <strong>${esc(tr('modal.ai_tools.flow_out'))}</strong><ul class="mb-1">${outputs || '<li>—</li>'}</ul>
        ${p.models?.length ? `<div><strong>${esc(tr('modal.ai_tools.proc_models'))}:</strong> ${p.models.map(m => `<code>${esc(m)}</code>`).join(', ')}</div>` : ''}
        ${p.internet?.length ? `<div><strong>${esc(tr('modal.ai_tools.proc_internet'))}:</strong> ${p.internet.map(esc).join(', ')}</div>` : ''}
      </div></details>
      ${availHtml(p.id, openAvail.has(p.id), rows)}</div></section>`;
  }
  async function loadProcs(fresh) {
    clearTimeout(pTimer); pTimer = null;
    if (!pList.children.length) pStatus.textContent = tr('modal.ai_tools.loading');
    try {
      const d = await getOffers(fresh);
      if (!d.procedures.length) { pStatus.textContent = tr('modal.ai_tools.proc_empty'); pList.innerHTML = ''; return; }
      const openReq = new Set([...pList.querySelectorAll('details[data-req][open]')].map(x => x.dataset.req));
      const openAvail = new Set([...pList.querySelectorAll('details[data-avail][open]')].map(x => x.dataset.avail));
      pList.innerHTML = d.procedures.map(p => procCard(p, d, openReq, openAvail)).join('');
      if (pStatus.dataset.keep !== '1') pStatus.textContent = '';
    } catch (e) { pStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  }
  bindOffers(pList, pStatus);
  pList.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button[data-proc-cmd]');
    if (!b) return;
    const { procCmd: cmd, worker, pkg } = b.dataset;
    if (cmd === 'uninstall' && !confirm(tr('modal.ai_tools.proc_rm_confirm', { name: pkg, worker }))) return;
    try {
      await postMachines('cmd', { worker, cmd, args: { package: pkg } });
      pStatus.textContent = tr('modal.ai_tools.srv_cmd_sent', { worker });
      pStatus.dataset.keep = '1';
      // la macchina prende il comando entro 30 s: si ricarica per un paio di minuti
      let n = 0;
      const again = () => { if (++n > 12 || !isOpen) { pStatus.dataset.keep = ''; return; } loadProcs(true).then(() => { pTimer = setTimeout(again, 10000); }); };
      pTimer = setTimeout(again, 10000);
    } catch (e) { pStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  });
  document.getElementById('aiProcRefresh').addEventListener('click', () => { pStatus.dataset.keep = ''; loadProcs(true); });

  // ── scheda ComfyUI: flussi e pacchetti di nodi, una scheda ciascuno, con etichetta e filtro (2026-12-30) ──
  const fStatus = document.getElementById('aiFlowsStatus');
  const fBody = document.getElementById('aiFlowsList');
  const fForm = document.getElementById('aiFlowUpload');
  const fCount = document.getElementById('aiTabFlowsCount');
  // etichetta delle schede: flusso, pacchetto di nodi, procedura certificata, programma da scaricare
  const TAGS = { flow: ['text-bg-primary', 'tag_flow'], nodes: ['text-bg-info', 'tag_nodes'], proc: ['text-bg-success', 'tag_proc'], prog: ['text-bg-secondary', 'tag_prog'] };
  const tag = (kind) => `<span class="badge ${TAGS[kind][0]}">${esc(tr('modal.ai_tools.' + TAGS[kind][1]))}</span>`;
  const comfyFilter = () => document.querySelector('#aiComfyFilter input:checked')?.value || '';
  const applyComfyFilter = () => {
    const k = comfyFilter();
    fBody.querySelectorAll(':scope > [data-kind]').forEach(r => r.classList.toggle('d-none', !!k && r.dataset.kind !== k));
  };
  document.getElementById('aiComfyFilter').addEventListener('change', applyComfyFilter);
  // scheda di un pacchetto di nodi (ComfyUI-DA2…): si installa in ComfyUI/custom_nodes
  const nodesCard = (p) => `<section class="card" data-kind="nodes" aria-labelledby="aiNodes_${esc(p.id)}"><div class="card-body p-2 small">
      <div class="d-flex flex-wrap align-items-center gap-2">${tag('nodes')} <h6 class="mb-0" id="aiNodes_${esc(p.id)}">${esc(p.name)}</h6>${osIcons(p)}
        <span class="text-muted">${esc(p.version)}</span><span class="ms-auto text-nowrap">${dlHtml(p)}</span></div>
      <div class="mt-1">${esc(p.description)}</div>
      <div class="mt-1">${esc(tr('modal.ai_tools.nodes_for'))}: ${p.flows.length ? p.flows.map(f => `<code>${esc(f)}</code>`).join(', ') : '—'}
        <span class="text-muted ms-2">custom_nodes/${esc(p.id)}</span></div>${shaHtml(p)}</div></section>`;
  const ports = (list) => (list || []).map(x => `<code>${esc(x.key)}</code> <span class="text-muted">${esc(x.kind)}</span>`).join(', ') || '—';
  // pacchetti di nodi forniti da ReseArch (integrations/comfyui/ nel repository)
  const RA_PACKS = ['research_bridge', 'ComfyUI-DA2'];
  const verLess = (a, b) => {   // a < b fra versioni "0.41.2"
    const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number);
    for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d < 0; }
    return false;
  };
  // requisiti e dettagli del flusso: ingressi e uscite per tutti; per l'amministratore anche «attivo nel catalogo»,
  // versione di ComfyUI, pacchetti, modelli con URL, workflow e istruzioni
  function reqHtml(f, admin, open, od) {
    const e = f.env, files = f.requires?.files || [];
    let h = `<details class="small mt-1" data-flow-req="${esc(f.name)}"${open ? ' open' : ''}><summary>${esc(tr('modal.ai_tools.flow_requires'))}</summary><div class="border rounded p-2 mt-1">
      <div>${esc(tr('modal.ai_tools.flow_in'))}: ${ports(f.inputs)}</div><div class="mb-1">${esc(tr('modal.ai_tools.flow_out'))}: ${ports(f.outputs)}</div>`;
    if (!admin) return h + '</div></details>';
    // requisiti ricavati da remoto (2026-12-31): da una propria macchina su cui il flusso è pronto
    const src = (od?.machines || []).filter(m => m.models.includes('comfy:' + f.name) && (m.remote?.cmds || []).includes('comfy_env'));
    const envBtns = src.map(m => `<button type="button" class="btn btn-sm ${e ? 'btn-outline-secondary' : 'btn-primary'} py-0" data-flow-env="${esc(f.name)}" data-worker="${esc(m.worker)}">
        <i class="bi bi-cpu me-1" aria-hidden="true"></i>${esc(tr(e ? 'modal.ai_tools.flow_env_update' : 'modal.ai_tools.flow_env_from', { worker: m.worker }))}</button>`).join(' ');
    if (!e) {
      h += `<div class="text-warning-emphasis mb-1">${esc(tr('modal.ai_tools.req_no_env'))}</div>`
        + `<div class="mb-1">${envBtns || `<span class="text-muted">${esc(tr('modal.ai_tools.flow_env_none'))}</span>`}</div>
        `;
      h += `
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
    if (e && envBtns) h += `<div class="mt-2">${envBtns}</div>`;
    if (f.has_workflow) h += `<a class="btn btn-sm btn-outline-secondary mt-2" href="api/ai_flows.php?action=workflow&amp;name=${encodeURIComponent(f.name)}" download><i class="bi bi-download me-1" aria-hidden="true"></i>${esc(tr('modal.ai_tools.req_workflow'))}</a>`;
    return h + '</div></details>';
  }
  // «Disponibilità server»: solo i propri server con ComfyUI (gli altri possono diventare molti)
  function flowMachinesHtml(f, od, open) {
    const rows = (od?.machines || []).filter(m => m.kinds.includes('comfy')).map(m => {
      const ready = m.models.includes('comfy:' + f.name);
      const canInst = !!(m.remote?.enabled && (m.remote.update_targets || []).includes('comfyui'));
      const am = (f.machines || []).find(x => x.worker === m.worker);      // l'amministratore sa che cosa manca
      const [base, why] = ready ? ['ok', tr('modal.ai_tools.led_ready')]
        : !canInst ? ['blocked', tr('modal.ai_tools.flow_install_no')]
        : ['missing', am?.missing ? tr('modal.ai_tools.flow_missing') + ': ' + am.missing.join(', ') : tr('modal.ai_tools.led_flow_missing')];
      const actions = canInst
        // pronto: icona grigia (resta premibile per aggiornare i pacchetti di nodi se ne esce una versione nuova)
        ? iconBtn('bi-download', tr(ready ? 'modal.ai_tools.flow_install_ready' : 'modal.ai_tools.flow_install_on', { worker: m.worker }),
                  ready ? 'btn-light text-secondary border' : 'btn-primary', `data-flow-install="${esc(f.name)}" data-worker="${esc(m.worker)}"`)
          + iconBtn('bi-trash', tr('modal.ai_tools.flow_uninstall_on', { worker: m.worker }), 'btn-outline-danger', `data-flow-uninstall="${esc(f.name)}" data-worker="${esc(m.worker)}"`)
        : '';
      return serverRow(od, m, 'comfy', f.name, base, why, actions, m.comfyui_version ? 'ComfyUI ' + m.comfyui_version : '');
    }).join('');
    return availHtml(f.name, open, rows);
  }
  function flowCard(f, d, od, openReq, openAvail) {
    return `<section class="card${d.admin && !f.enabled ? ' opacity-75' : ''}" data-kind="flow" aria-labelledby="aiFlow_${esc(f.name)}"><div class="card-body p-2 small">
      <div class="d-flex flex-wrap align-items-center gap-2">${tag('flow')} <h6 class="mb-0" id="aiFlow_${esc(f.name)}">${esc(f.name)}</h6>
        <span class="text-muted">v${f.version}</span>
        ${d.admin && !f.enabled ? `<span class="badge text-bg-secondary">${esc(tr('modal.ai_tools.flow_disabled'))}</span>` : ''}
        ${d.admin ? `<span class="form-check form-switch mb-0 ms-auto" title="${esc(tr('modal.ai_tools.flow_enabled_help'))}"><input class="form-check-input" type="checkbox" role="switch" id="aiFlowOn_${esc(f.name)}" data-flow-on="${esc(f.name)}" ${f.enabled ? 'checked' : ''}>
            <label class="form-check-label" for="aiFlowOn_${esc(f.name)}">${esc(tr('modal.ai_tools.flow_enabled'))}</label></span>
          <button type="button" class="btn btn-sm btn-outline-danger py-0" data-flow-del="${esc(f.name)}" aria-label="${esc(tr('modal.ai_tools.flow_delete_of', { name: f.name }))}"><i class="bi bi-trash" aria-hidden="true"></i></button>` : ''}</div>
      ${f.description ? `<div class="mt-1">${esc(f.description)}</div>` : ''}
      ${reqHtml(f, d.admin, openReq.has(f.name), od)}
      ${flowMachinesHtml(f, od, openAvail.has(f.name))}</div></section>`;
  }
  async function loadFlows(fresh) {
    fStatus.textContent = tr('modal.ai_tools.loading');
    const openReq = new Set([...fBody.querySelectorAll('details[data-flow-req][open]')].map(x => x.dataset.flowReq));
    const openAvail = new Set([...fBody.querySelectorAll('details[data-avail][open]')].map(x => x.dataset.avail));
    try {
      const [d, pk, od] = await Promise.all([fJson('api/ai_flows.php?action=list'), getPackages().catch(() => []), getOffers(fresh === true).catch(() => null)]);
      const nodePk = pk.filter(p => pkgTab(p) === 'comfyui');
      fForm.classList.toggle('d-none', !d.admin);
      badge(fCount, d.flows.length + nodePk.length);
      if (!d.flows.length && !nodePk.length) { fStatus.textContent = tr('modal.ai_tools.flows_empty'); fBody.classList.add('d-none'); return; }
      fBody.innerHTML = d.flows.map(f => flowCard(f, d, od, openReq, openAvail)).join('')
        + (nodePk.length ? `<h6 class="mt-3 mb-0" data-kind="nodes">${esc(tr('modal.ai_tools.nodes_local_title'))}</h6>` : '')
        + nodePk.map(nodesCard).join('');
      applyComfyFilter();
      fStatus.textContent = '';
      fBody.classList.remove('d-none');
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
  bindOffers(fBody, fStatus);
  fBody.addEventListener('change', async (ev) => {
    const sw = ev.target.closest('[data-flow-on]'); if (!sw) return;
    try { await fJson('api/ai_flows.php?action=enable', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: sw.dataset.flowOn, enabled: sw.checked }) }); await loadFlows(); }
    catch (e) { fStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  });
  fBody.addEventListener('click', async (ev) => {
    const fe = ev.target.closest('[data-flow-env]');
    if (fe) {
      try {
        await postMachines('flow_env', { worker: fe.dataset.worker, flow: fe.dataset.flowEnv });
        fStatus.textContent = tr('modal.ai_tools.flow_env_sent', { worker: fe.dataset.worker });
        // il worker prende il comando entro 30 s: si ricarica dopo 40 e 80 s
        setTimeout(() => isOpen && loadFlows(true), 40000);
        setTimeout(() => isOpen && loadFlows(true), 80000);
      } catch (e) { fStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
      return;
    }
    const fi = ev.target.closest('[data-flow-install], [data-flow-uninstall]');
    if (fi) {
      const install = fi.hasAttribute('data-flow-install'), flow = fi.dataset.flowInstall || fi.dataset.flowUninstall, worker = fi.dataset.worker;
      if (!install && !confirm(tr('modal.ai_tools.flow_uninstall_confirm', { flow, worker }))) return;
      try {
        const r = await postMachines(install ? 'flow_install' : 'flow_uninstall', { worker, flow });
        // installazione: pacchetti di nodi, modelli scaricati da remoto, modelli da copiare a mano (2026-12-31)
        const parts = [];
        if (install) {
          if (r.packages?.length) parts.push(tr('modal.ai_tools.flow_install_pkgs', { list: r.packages.join(', ') }));
          if (r.models?.length) parts.push(tr('modal.ai_tools.flow_install_models', { list: r.models.join(', ') }));
          if (r.manual?.length) parts.push(tr('modal.ai_tools.flow_install_manual', { list: r.manual.join(', ') }));
          alert(parts.length ? tr('modal.ai_tools.flow_install_head', { worker }) + '\n\n' + parts.join('\n\n')
                             : tr('modal.ai_tools.flow_install_nothing', { worker, flow }));
        } else {
          alert(r.queued ? tr('modal.ai_tools.flow_uninstall_sent', { worker, list: r.packages.join(', ') })
                         : tr('modal.ai_tools.flow_uninstall_nothing', { worker, flow }));
        }
      } catch (e) { fStatus.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
      loadFlows(true);
      return;
    }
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

  // ── scheda Amministrazione: pausa della coda (presente solo per l'amministratore) ──
  const qState = document.getElementById('aiQueueState');
  const qPause = document.getElementById('aiQueuePause'), qResume = document.getElementById('aiQueueResume');
  let qTimer = null;
  async function loadQueue() {
    if (!qState) return;
    clearTimeout(qTimer);
    try {
      const q = await fJson('api/ai_flows.php?action=queue_state');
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
        if (isOpen) qTimer = setTimeout(loadQueue, 3000);
      }
    } catch (e) { qState.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  }
  if (qState) {
    const qAct = async (action) => {
      try { await fJson('api/ai_flows.php?action=' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ minutes: 15 }) }); }
      catch (e) { qState.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
      loadQueue();
    };
    qPause.addEventListener('click', () => qAct('pause'));
    qResume.addEventListener('click', () => qAct('resume'));
  }

  // ── scheda Amministrazione: indice dell'Assistente e catalogo dei nodi (2026-12-30) ──
  const hState = document.getElementById('aiHelpState'), hBar = document.getElementById('aiHelpBar'), hBtn = document.getElementById('aiHelpRebuild');
  let hRunning = false;
  const hBarSet = (pct) => { hBar.classList.remove('d-none'); hBar.setAttribute('aria-valuenow', String(pct)); hBar.firstElementChild.style.width = pct + '%'; };
  async function loadHelpState() {
    if (!hState || hRunning) return;
    try {
      const { helpStatus } = await import('./app/shared/ai-help-rebuild.mjs');
      const s = await helpStatus(), r = s.ready;
      hState.textContent = (r ? tr('modal.ai_tools.help_ready', { pages: r.pages ?? '?', chunks: r.chunks ?? '?', model: r.embed_model || s.embed_model, date: String(r.finished_at || '').slice(0, 16) })
                              : tr('modal.ai_tools.help_none'))
        + (s.building ? ' · ' + tr('modal.ai_tools.help_building', { n: s.building.remaining }) : '');
    } catch (e) { hState.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
  }
  // tutti i nodi della piattaforma registrati in questa pagina, come nell'Editor dei flow (model_FLE.mjs)
  async function ensureAllNodes() {
    if (!window.LiteGraph) throw new Error(tr('modal.ai_tools.help_no_lg'));
    const { registerFlowNodes } = await import('./app/FLE_sub_modules/FLE-nodes.mjs');
    registerFlowNodes();
    try { const { ensureLibraryNodes } = await import('./app/FLE_sub_modules/FLE-library-nodes.mjs'); await ensureLibraryNodes(); }
    catch (e) { console.warn('[AI tools] nodi di libreria:', e); }
    try { const { registerTJSFlowNodes } = await import('./app/TJS_sub_modules/TJS-flow-nodes.mjs'); registerTJSFlowNodes(); }
    catch (e) { console.warn('[AI tools] nodi TJS:', e); }
  }
  hBtn?.addEventListener('click', async () => {
    if (hRunning || !confirm(tr('modal.ai_tools.help_confirm'))) return;
    hRunning = true; hBtn.disabled = true;
    try {
      await ensureAllNodes();
      const { helpRebuild } = await import('./app/shared/ai-help-rebuild.mjs');
      const r = await helpRebuild(window.LiteGraph, (text, pct) => { hState.textContent = text; if (pct != null) hBarSet(pct); });
      hState.textContent = tr('modal.ai_tools.help_done', { pages: r.pages, nodes: r.nodes, chunks: r.chunks, s: r.seconds });
    } catch (e) { hState.textContent = tr('modal.ai_tools.error') + ' ' + e.message; }
    finally { hRunning = false; hBtn.disabled = false; }
  });

  // ── schede: caricate alla prima apertura, ricordata l'ultima ──
  const TAB_KEY = 'research.aiTools.tab';
  const loaders = { aiTabServers: loadServers, aiTabPackages: loadPackages, aiTabOllama: loadOllama, aiTabFlows: loadFlows, aiTabAdmin: () => { loadQueue(); loadHelpState(); } };
  const loaded = new Set();
  const activeTab = () => modal.querySelector('#aiToolsTabs .nav-link.active')?.dataset.bsTarget.slice(1);
  const loadTab = (id) => { if (!id || loaded.has(id)) return; loaded.add(id); loaders[id]?.(); };
  modal.addEventListener('shown.bs.tab', (ev) => {
    const id = ev.target.dataset.bsTarget.slice(1);
    try { localStorage.setItem(TAB_KEY, id); } catch {}
    // tornando sulla scheda Server la si aggiorna (e riparte l'aggiornamento periodico)
    if (id === 'aiTabServers' && loaded.has(id)) { if (Date.now() - sLast > 3000) loadServers(); }
    else loadTab(id);
  });
  modal.addEventListener('hide.bs.tab', (ev) => {
    if (ev.target.dataset.bsTarget === '#aiTabServers') { clearTimeout(sTimer); sTimer = null; }
  });
  modal.addEventListener('show.bs.modal', (ev) => {
    if (ev.target !== modal) return;
    loaded.clear();
    pkgP = null; offersP = null;
    isOpen = true;
    let id = null; try { id = localStorage.getItem(TAB_KEY); } catch {}
    const btn = (id && modal.querySelector(`#aiToolsTabs [data-bs-target="#${id}"]`)) || modal.querySelector('#aiToolsTabs .nav-link');
    bootstrap.Tab.getOrCreateInstance(btn).show();
    loadTab(btn.dataset.bsTarget.slice(1));
    // il numero di macchine in linea sulla scheda Server serve sempre
    if (!loaded.has('aiTabServers')) fJson('api/ai_jobs.php?action=workers').then(l => badge(sCount, l.length)).catch(() => {});
  });
  modal.addEventListener('hidden.bs.modal', (ev) => {
    if (ev.target !== modal) return;
    isOpen = false;
    clearTimeout(qTimer); clearTimeout(sTimer); sTimer = null; clearTimeout(pTimer); pTimer = null;
  });
})();
</script>
