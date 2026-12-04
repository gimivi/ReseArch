// PDF-core.mjs
// Wrapper minimale attorno a window.pdfjsLib (caricato come script globale in dashboard.php).
//
// Funzioni esportate:
//   pdfEnsureWorker()                          → imposta workerSrc se non già fatto
//   pdfLoad(url, { signal })                   → Promise<PDFDocumentProxy>
//   pdfGetPageDims(doc, pageNum)               → Promise<{width, height}> in CSS pt (scale=1)
//   pdfRenderPage(doc, pageNum, canvas, scale) → Promise<void> — renderizza sul canvas
//   pdfCancelTask(task)                        → annulla un RenderTask in sicurezza
//   pdfSearchText(doc, query, opts)            → Promise<{page,index,snippet}[]> — ricerca full-text

// Versione del worker allineata alla lib caricata in dashboard.php
const WORKER_SRC = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Assicura che il workerSrc sia impostato prima di qualsiasi caricamento.
 * Chiamare una sola volta, prima di pdfLoad.
 */
export function pdfEnsureWorker() {
  const lib = _lib();
  if (!lib.GlobalWorkerOptions.workerSrc) {
    lib.GlobalWorkerOptions.workerSrc = WORKER_SRC;
  }
}

/**
 * Carica un documento PDF dall'URL.
 * @param {string} url
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {Promise<PDFDocumentProxy>}
 */
export async function pdfLoad(url, { signal } = {}) {
  pdfEnsureWorker();
  const lib = _lib();
  const task = lib.getDocument({ url, withCredentials: false });
  if (signal) {
    signal.addEventListener('abort', () => { try { task.destroy(); } catch {} }, { once: true });
  }
  return task.promise;
}

/**
 * Restituisce le dimensioni in CSS-point (scale=1, 72 dpi) della pagina indicata.
 * @param {PDFDocumentProxy} doc
 * @param {number} pageNum 1-based
 * @returns {Promise<{width: number, height: number}>}
 */
export async function pdfGetPageDims(doc, pageNum) {
  const page = await doc.getPage(pageNum);
  const vp   = page.getViewport({ scale: 1 });
  page.cleanup();
  return { width: vp.width, height: vp.height };
}

/**
 * Renderizza la pagina indicata sul canvas fornito alla scala CSS data.
 * Gestisce HiDPI: il canvas fisico è scale * dpr, il CSS width/height è scale.
 * @param {PDFDocumentProxy} doc
 * @param {number}           pageNum 1-based
 * @param {HTMLCanvasElement} canvas
 * @param {number}           scale CSS-pixel scale (es: 1.5 = 150%)
 * @returns {RenderTask} — task.promise è una Promise; task.cancel() per annullare
 */
export function pdfRenderPage(doc, pageNum, canvas, scale, rotation = 0) {
  // Restituisce la RenderTask immediatamente (non la promise),
  // così il chiamante può annullarla se cambia scala prima che finisca.
  let task = null;

  const run = async () => {
    const page  = await doc.getPage(pageNum);
    const vp    = page.getViewport({ scale, rotation });
    const dpr   = Math.min(window.devicePixelRatio || 1, 2);

    // Canvas fisico in pixel reali (HiDPI)
    canvas.width  = Math.round(vp.width  * dpr);
    canvas.height = Math.round(vp.height * dpr);
    // Canvas CSS in pixel logici
    canvas.style.width  = Math.round(vp.width)  + 'px';
    canvas.style.height = Math.round(vp.height) + 'px';

    const ctx      = canvas.getContext('2d');
    const renderVp = page.getViewport({ scale: scale * dpr, rotation });

    task = page.render({ canvasContext: ctx, viewport: renderVp });
    await task.promise;
    page.cleanup();
  };

  // Wrapper con .cancel() verso il RenderTask interno
  const wrapper = {
    promise: run(),
    cancel() { try { task?.cancel(); } catch {} },
  };
  return wrapper;
}

/**
 * Annulla un task (da pdfRenderPage) ignorando l'eccezione RenderingCancelledException.
 */
export function pdfCancelTask(task) {
  try { task?.cancel(); } catch {}
}

/**
 * Renderizza il text layer trasparente sopra il canvas di una pagina.
 * Richiede che pdfjsLib.renderTextLayer sia disponibile (PDF.js 3.x+).
 *
 * @param {PDFDocumentProxy} doc
 * @param {number}           pageNum 1-based
 * @param {HTMLElement}      tlDiv   div contenitore (class="textLayer")
 * @param {number}           scale   stessa scala CSS usata per il canvas
 * @returns {{ promise: Promise, cancel: () => void }}
 */
export function pdfRenderTextLayer(doc, pageNum, tlDiv, scale, rotation = 0) {
  const lib = _lib();

  if (typeof lib.renderTextLayer !== 'function') {
    console.warn('[PDF-core] renderTextLayer non disponibile in questa versione di PDF.js');
    return { promise: Promise.resolve(), cancel() {} };
  }

  let task = null;

  const run = async () => {
    const page = await doc.getPage(pageNum);
    // Il viewport per il text layer usa la scala CSS (NON moltiplicata per DPR):
    // le posizioni degli span devono corrispondere ai px CSS del canvas.
    const vp   = page.getViewport({ scale, rotation });

    // Dimensiona il div esattamente come il canvas CSS
    tlDiv.style.width  = Math.round(vp.width)  + 'px';
    tlDiv.style.height = Math.round(vp.height) + 'px';
    // PDF.js 3.x richiede --scale-factor sul container del text layer
    tlDiv.style.setProperty('--scale-factor', String(scale));
    tlDiv.innerHTML    = '';

    const textContent = await page.getTextContent();

    task = lib.renderTextLayer({
      textContentSource: textContent,
      container:         tlDiv,
      viewport:          vp,
      textDivs:          [],
    });

    await task.promise;
    page.cleanup();
  };

  return {
    promise: run(),
    cancel() { try { task?.cancel(); } catch {} },
  };
}

/**
 * Cerca una stringa nel testo del documento, pagina per pagina (page.getTextContent(), la stessa API
 * del text layer). Usata dalla finestra di ricerca della toolbar e dai nodi PDF/Search/* (2026-12-03).
 *
 * Ogni risultato ha i rettangoli del testo trovato, in coordinate 0-1 della pagina a rotazione 0
 * (stesso formato di hl_rects): calcolati dagli elementi di testo di PDF.js, in proporzione ai
 * caratteri dentro ciascun elemento (approssimati per i caratteri di larghezza diversa).
 * Gli spazi sono ignorati, nel testo e nella ricerca: nei PDF passati all'OCR le parole sono spesso
 * spezzate («Fa no», «T orelli»), e un a capo con sillabazione («Torel- li») perde il trattino.
 * Le stampe scansionate senza strato di testo non danno risultati: `textChars` lo dice al chiamante.
 *
 * @param {PDFDocumentProxy} doc
 * @param {string} query
 * @param {{ caseSensitive?: boolean, maxResults?: number,
 *           onProgress?: (info:{page:number, pages:number, results:object[]}) => void,
 *           signal?: AbortSignal }} [opts]
 * @returns {Promise<{page:number, index:number, snippet:string, before:string, text:string, after:string,
 *                    rects:{x,y,w,h}[]}[] & {textChars:number}>}
 */
export async function pdfSearchText(doc, query, { caseSensitive = false, maxResults = 500, onProgress, signal } = {}) {
  const results = [];
  results.textChars = 0;
  const fold = (t) => caseSensitive ? t : t.toLowerCase();
  const q = fold(String(query ?? '')).replace(/\s+/g, '');
  if (!q) return results;

  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    if (signal?.aborted || results.length >= maxResults) break;

    const page = await doc.getPage(pageNum);
    const vp   = page.getViewport({ scale: 1, rotation: 0 });   // come il visualizzatore a rotazione 0
    const tc   = await page.getTextContent();

    // Testo della pagina: elementi uniti da uno spazio, con l'inizio di ciascuno
    const starts = [];
    let pageText = '';
    for (const it of tc.items) {
      if (typeof it.str !== 'string') { starts.push(-1); continue; }
      if (pageText) pageText += ' ';
      starts.push(pageText.length);
      pageText += it.str;
    }
    // Testo compatto (senza spazi e senza «- » di fine riga), con la posizione di ogni carattere nel testo pieno
    const low = fold(pageText);
    let comp = '';
    const map = [];
    for (let i = 0; i < low.length; i++) {
      const c = low[i];
      if (/\s/.test(c)) continue;
      if (c === '-' && /\s/.test(low[i + 1] ?? '') && /\p{L}/u.test(low[i - 1] ?? '')) continue;
      comp += c;
      map.push(i);
    }
    results.textChars += comp.length;

    let from = 0;
    while (results.length < maxResults) {
      const ci = comp.indexOf(q, from);
      if (ci === -1) break;
      const idx = map[ci];
      const end = map[ci + q.length - 1] + 1;
      const rects = [];
      tc.items.forEach((it, k) => {
        const s0 = starts[k];
        if (s0 < 0 || !it.str) return;
        const s1 = s0 + it.str.length;
        if (s1 <= idx || s0 >= end) return;
        const a = Math.max(idx, s0) - s0, b = Math.min(end, s1) - s0;
        const [ta, tb, tcc, td, e, f] = it.transform;
        const h  = it.height || Math.hypot(tcc, td) || 10;
        const w  = it.width || 0;
        const len = it.str.length || 1;
        // solo testo orizzontale (tb e tcc nulli): per il testo ruotato basta la pagina
        if (Math.abs(tb) > 0.01 || Math.abs(tcc) > 0.01) return;
        const x0 = e + w * (a / len), x1 = e + w * (b / len);
        const [vx0, vy0, vx1, vy1] = vp.convertToViewportRectangle([x0, f - h * 0.2, x1, f + h * 0.85]);
        const L = Math.min(vx0, vx1), T = Math.min(vy0, vy1);
        rects.push({ x: L / vp.width, y: T / vp.height,
                     w: Math.abs(vx1 - vx0) / vp.width, h: Math.abs(vy1 - vy0) / vp.height });
      });
      results.push({
        page:    pageNum,
        index:   idx,
        snippet: pageText.slice(Math.max(0, idx - 40), Math.min(pageText.length, end + 40)).trim(),
        before:  pageText.slice(Math.max(0, idx - 40), idx).replace(/\s+/g, ' ').trimStart(),
        text:    pageText.slice(idx, end).replace(/\s+/g, ' '),
        after:   pageText.slice(end, Math.min(pageText.length, end + 40)).replace(/\s+/g, ' ').trimEnd(),
        rects,
      });
      from = ci + q.length;
    }
    page.cleanup();
    onProgress?.({ page: pageNum, pages: doc.numPages, results });
  }
  return results;
}

// ─────────────────────────────────────────────────────────────────────────────

function _lib() {
  const lib = window.pdfjsLib;
  if (!lib) throw new Error('[PDF-core] pdfjsLib non trovata — aggiungere il <script> in dashboard.php');
  return lib;
}
