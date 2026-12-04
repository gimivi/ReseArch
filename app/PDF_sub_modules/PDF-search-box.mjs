// PDF-search-box.mjs
// Finestra di ricerca nel testo del documento (2026-12-03): pulsante con la lente nella toolbar o Ctrl+F
// con il puntatore sul pannello. Riquadro della colonna laterale (.pdf-side), sopra le annotazioni se aperte.
//
// API pubblica:
//   show() / hide() / toggle() / isVisible()
//   setResults(results, { done, page, pages, current, noText, reset })  → aggiorna conteggio, elenco, stato;
//                                  reset: true svuota tutto (nuovo documento)
//   setCurrent(i)                  → segna il risultato corrente nell'elenco
//   onRun(query, { caseSensitive }) → callback: avvia la ricerca (il chiamante richiama setResults)
//   onStop()                       → callback: interrompe la ricerca in corso
//   onSelect(i)                    → callback: vai al risultato i
//   onClose()                      → callback: finestra chiusa (togliere i rettangoli)
//   dispose()

import { t, te } from "../shared/i18n.mjs";

const MAX_LIST = 300;   // righe dell'elenco (i risultati oltre restano raggiungibili con ◀ ▶)

export function pdfCreateSearchBox({ containerEl, signal } = {}) {
  let visible  = false;
  let results  = [];
  let current  = -1;
  let running  = false;

  const box = document.createElement('div');
  box.className = 'pdf-search-box';
  box.setAttribute('role', 'search');
  box.setAttribute('aria-label', t('app.pdf.search.title'));
  box.style.display = 'none';
  box.innerHTML = `
    <div class="pdf-search-hdr">
      <span class="pdf-search-hdr-title">${te('app.pdf.search.heading')}</span>
      <button type="button" class="pdf-hl-panel-close pdf-search-close" title="${te('common.close')}" aria-label="${te('common.close')}"><span aria-hidden="true">✕</span></button>
    </div>
    <div class="pdf-search-box-row">
      <input type="search" class="pdf-search-input" placeholder="${te('app.pdf.search.placeholder')}" aria-label="${te('app.pdf.search.placeholder')}">
      <button type="button" class="pdf-search-go" title="${te('app.pdf.search.go')}" aria-label="${te('app.pdf.search.go')}"><i class="bi bi-search" aria-hidden="true"></i></button>
    </div>
    <div class="pdf-search-box-row">
      <label><input type="checkbox" class="pdf-search-case"> ${te('app.pdf.search.case')}</label>
    </div>
    <div class="pdf-search-box-row">
      <span class="pdf-search-status" role="status" aria-live="polite"></span>
      <button type="button" class="pdf-search-prev" title="${te('app.pdf.search.prev')}" aria-label="${te('app.pdf.search.prev')}" disabled><i class="bi bi-chevron-up" aria-hidden="true"></i></button>
      <button type="button" class="pdf-search-next" title="${te('app.pdf.search.next')}" aria-label="${te('app.pdf.search.next')}" disabled><i class="bi bi-chevron-down" aria-hidden="true"></i></button>
    </div>
    <ul class="pdf-search-list" aria-label="${te('app.pdf.search.results')}"></ul>
  `;
  containerEl.appendChild(box);

  const input    = box.querySelector('.pdf-search-input');
  const btnGo    = box.querySelector('.pdf-search-go');
  const btnClose = box.querySelector('.pdf-search-close');
  const chkCase  = box.querySelector('.pdf-search-case');
  const statusEl = box.querySelector('.pdf-search-status');
  const btnPrev  = box.querySelector('.pdf-search-prev');
  const btnNext  = box.querySelector('.pdf-search-next');
  const listEl   = box.querySelector('.pdf-search-list');

  const api = { onRun: null, onStop: null, onSelect: null, onClose: null, onVisibilityChange: null };

  function _run() {
    if (running) { api.onStop?.(); return; }
    const q = input.value.trim();
    if (!q) return;
    api.onRun?.(q, { caseSensitive: chkCase.checked });
  }

  btnGo.addEventListener('click', _run);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      // Invio con risultati già trovati per lo stesso testo: successivo (come nei browser)
      if (results.length && !running && input.dataset.last === input.value.trim() + '|' + chkCase.checked) {
        _step(e.shiftKey ? -1 : +1);
      } else {
        _run();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      hide();
    }
  });
  btnClose.addEventListener('click', () => hide());
  btnPrev.addEventListener('click', () => _step(-1));
  btnNext.addEventListener('click', () => _step(+1));

  function _step(d) {
    if (!results.length) return;
    api.onSelect?.((current + d + results.length) % results.length);
  }

  function show() {
    if (!visible) {
      visible = true;
      box.style.display = 'flex';
      api.onVisibilityChange?.(true);
    }
    input.focus();
    input.select();
  }

  function hide() {
    if (!visible) return;
    visible = false;
    box.style.display = 'none';
    if (running) api.onStop?.();
    api.onClose?.();
    api.onVisibilityChange?.(false);
  }

  function toggle() { visible ? hide() : show(); }
  function isVisible() { return visible; }

  function setResults(arr, { done = true, page = 0, pages = 0, current: cur = -1, noText = false, reset = false } = {}) {
    if (reset) {
      results = []; current = -1; running = false;
      listEl.innerHTML = ''; statusEl.textContent = '';
      delete input.dataset.last;
      btnPrev.disabled = btnNext.disabled = true;
      btnGo.innerHTML = '<i class="bi bi-search" aria-hidden="true"></i>';
      btnGo.title = t('app.pdf.search.go');
      btnGo.setAttribute('aria-label', btnGo.title);
      return;
    }
    results = Array.isArray(arr) ? arr : [];
    running = !done;
    if (done) input.dataset.last = input.value.trim() + '|' + chkCase.checked;
    btnGo.innerHTML = running
      ? '<i class="bi bi-stop-fill" aria-hidden="true"></i>'
      : '<i class="bi bi-search" aria-hidden="true"></i>';
    btnGo.title = running ? t('app.pdf.search.stop') : t('app.pdf.search.go');
    btnGo.setAttribute('aria-label', btnGo.title);

    const nPages = new Set(results.map(r => r.page)).size;
    let msg;
    if (noText)              msg = t('app.pdf.search.no_text');
    else if (!results.length) msg = running ? t('app.pdf.search.searching', { page, pages }) : t('app.pdf.search.none');
    else                      msg = t('app.pdf.search.count', { n: results.length, p: nPages })
                                    + (running ? ' · ' + t('app.pdf.search.searching', { page, pages }) : '');
    statusEl.textContent = msg;
    btnPrev.disabled = btnNext.disabled = !results.length;

    // Elenco: aggiunge solo le righe nuove (la ricerca procede per pagine)
    if (listEl.children.length > results.length) listEl.innerHTML = '';
    for (let i = listEl.children.length; i < Math.min(results.length, MAX_LIST); i++) {
      listEl.appendChild(_row(results[i], i));
    }
    setCurrent(cur >= 0 ? cur : current < results.length ? current : -1);
  }

  function setCurrent(i) {
    current = i;
    for (const b of listEl.querySelectorAll('button[aria-current]')) b.removeAttribute('aria-current');
    const btn = listEl.children[i]?.querySelector('button');
    if (btn) {
      btn.setAttribute('aria-current', 'true');
      btn.scrollIntoView({ block: 'nearest' });
    }
    if (results.length && i >= 0) {
      const nPages = new Set(results.map(r => r.page)).size;
      statusEl.textContent = t('app.pdf.search.position', { i: i + 1, n: results.length, p: nPages })
        + (running ? ' · …' : '');
    }
  }

  function _row(r, i) {
    const li  = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    const b = document.createElement('b');
    b.textContent = t('app.pdf.search.page', { n: r.page });
    const mark = document.createElement('mark');
    mark.textContent = r.text ?? '';
    btn.append(b, document.createTextNode(r.before ? '…' + r.before : ''), mark,
               document.createTextNode(r.after ? r.after + '…' : ''));
    btn.addEventListener('click', () => api.onSelect?.(i));
    li.appendChild(btn);
    return li;
  }

  function dispose() { box.remove(); }

  if (signal) signal.addEventListener('abort', dispose, { once: true });

  Object.assign(api, { show, hide, toggle, isVisible, setResults, setCurrent, dispose });
  return api;
}
