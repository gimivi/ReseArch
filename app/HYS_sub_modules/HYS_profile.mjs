// HYS_sub_modules/HYS_profile.mjs
//
// Misura dei tempi all'ingresso in una stanza (2026-12-06): perché la vista "inciampa"?
// Piano in _doc/module-hys-hyspace.md (blocco all'ingresso). Spento di serie: da console
//   __hysProf(true)   accende (resta acceso anche dopo il ricaricamento: localStorage)
//   __hysProf(false)  spegne
//   __hysProf()       ristampa l'ultima misura
//   __hysProf("all")  riassunto di tutte le misure della sessione (una riga per ingresso);
//                     restituisce l'array: copy(__hysProf("all")) lo copia negli appunti (Chrome)
//   __hysProf("last") l'ultima misura completa come oggetto: copy(__hysProf("last"))
//
// Una misura parte con begin() (inizio della transizione), raccoglie i mark() delle fasi
// (tempo dall'inizio e dal mark precedente) e i fotogrammi; end() segna la fine della
// transizione, poi si osservano ancora TAIL_MS di fotogrammi (foto dei pannelli e modelli
// che arrivano dopo). Per ogni fotogramma: intervallo dal precedente (= blocco percepito),
// durata di renderer.render() (lato CPU: compilazione shader e invio texture alla scheda
// avvengono lì, in modo sincrono), programmi shader e texture nuovi, ombre ricalcolate.
// "intervallo" = tempo fra la fine del render precedente e la fine di questo (= quanto è
// rimasta ferma l'immagine), diviso in "prima" (JS fra i due render: transizione, caricamenti,
// attesa del vsync) e "render".
// I "long task" del browser (> 50 ms, Chrome/Edge) dicono quanto JS blocca fuori dal render.

const LS_KEY = "hysProf";
const TAIL_MS = 3000;       // osservazione dopo la fine della transizione
const SLOW_MS = 25;         // fotogramma "lento" (a 60 Hz uno normale dura ~16,7 ms)
const MAX_REPORTS = 20;

export function HYS_createProfiler() {
  let enabled = false;
  try { enabled = localStorage.getItem(LS_KEY) === "1"; } catch { /* storage non disponibile */ }

  let cur = null;           // misura in corso
  const reports = [];
  let lastFrameEnd = 0;
  let observer = null;

  const now = () => performance.now();

  function startObserver() {
    if (observer || typeof PerformanceObserver === "undefined") return;
    try {
      observer = new PerformanceObserver((list) => {
        if (!cur) return;
        for (const e of list.getEntries()) {
          if (e.startTime + e.duration < cur.t0) continue;
          cur.longTasks.push({ at: Math.round(e.startTime - cur.t0), ms: Math.round(e.duration) });
        }
      });
      observer.observe({ type: "longtask", buffered: false });
    } catch { observer = null; /* longtask non supportato (Firefox, Safari) */ }
  }

  function info(renderer) {
    const i = renderer?.info;
    return {
      programs: i?.programs?.length ?? 0,
      textures: i?.memory?.textures ?? 0,
      geometries: i?.memory?.geometries ?? 0,
    };
  }

  /** Inizio di una transizione (kind = "F"|"L"|"B"|"R"|"U"|"D"|"start"…). */
  function begin(kind, renderer) {
    if (!enabled) return;
    if (cur) finish();      // la precedente non aveva finito di osservare
    startObserver();
    const t = now();
    cur = {
      kind, t0: t, last: t, endAt: Infinity, done: false,
      marks: [], frames: [], longTasks: [],
      before: info(renderer), after: null,
    };
  }

  /** Fase della transizione (o evento asincrono legato a essa, es. foto arrivate). */
  function mark(label) {
    if (!cur) return;
    const t = now();
    cur.marks.push({ label, at: Math.round(t - cur.t0), dt: Math.round(t - cur.last) });
    cur.last = t;
  }

  /** Fine della parte sincrona/attesa della transizione: si osserva ancora per TAIL_MS. */
  function end() {
    if (!cur) return;
    mark("fine transizione");
    cur.endAt = now() + TAIL_MS;
  }

  /**
   * Da chiamare a ogni fotogramma attorno a renderer.render():
   *   const f = prof.frameStart(renderer); render(); prof.frameEnd(f, renderer, shadowsWereDirty)
   */
  function frameStart(renderer) {
    if (!cur) return null;
    return { t: now(), inf: info(renderer) };
  }

  function frameEnd(f, renderer, shadows = false) {
    const t = now();
    const prevEnd = lastFrameEnd;
    lastFrameEnd = t;
    if (!cur || !f) return;
    const inf = info(renderer);
    cur.frames.push({
      at: Math.round(f.t - cur.t0),
      gap: prevEnd ? Math.round(t - prevEnd) : 0,
      before: prevEnd ? Math.round(f.t - prevEnd) : 0,
      render: Math.round((t - f.t) * 10) / 10,
      newPrograms: inf.programs - f.inf.programs,
      newTextures: inf.textures - f.inf.textures,
      shadows,
    });
    if (t > cur.endAt) { cur.after = inf; finish(); }
  }

  function finish() {
    if (!cur) return;
    cur.after ??= cur.before;
    cur.done = true;
    reports.push(cur);
    if (reports.length > MAX_REPORTS) reports.shift();
    const r = cur;
    cur = null;
    print(r);
  }

  function summary(r) {
    const fr = r.frames;
    const slow = fr.filter((f) => f.gap > SLOW_MS);
    const worst = fr.reduce((a, f) => (f.gap > (a?.gap ?? -1) ? f : a), null);
    const endMark = r.marks.find((m) => m.label === "fine transizione");
    return {
      ingresso: r.kind,
      "transizione ms": endMark?.at ?? null,
      fotogrammi: fr.length,
      "lenti (>25ms)": slow.length,
      "peggiore ms": worst?.gap ?? 0,
      "peggiore a ms": worst?.at ?? null,
      "somma lenti ms": slow.reduce((s, f) => s + f.gap, 0),
      "render max ms": fr.reduce((m, f) => Math.max(m, f.render), 0),
      "shader nuovi": r.after.programs - r.before.programs,
      "texture nuove": r.after.textures - r.before.textures,
      "long task": r.longTasks.length,
      "long task ms": r.longTasks.reduce((s, x) => s + x.ms, 0),
    };
  }

  function print(r) {
    if (!r) { console.info("[HYS prof] nessuna misura (accendi con __hysProf(true) ed entra in una stanza)"); return; }
    const s = summary(r);
    console.groupCollapsed(`[HYS prof] ingresso ${r.kind}: peggiore ${s["peggiore ms"]} ms, ${s["lenti (>25ms)"]} fotogrammi lenti, ${s["shader nuovi"]} shader nuovi, ${s["texture nuove"]} texture nuove`);
    console.log("riassunto"); console.table([s]);
    console.log("fasi (at = ms dall'inizio, dt = dalla fase precedente)"); console.table(r.marks);
    // fotogrammi lenti + quello che è successo poco prima (mark tra il fotogramma precedente e questo)
    const slow = r.frames.filter((f) => f.gap > SLOW_MS || f.newPrograms || f.newTextures).map((f) => {
      const near = r.marks.filter((m) => m.at <= f.at && m.at > f.at - Math.max(f.before, 1)).map((m) => m.label).join(" · ");
      return { ...f, "fasi appena prima": near };
    });
    console.log(`fotogrammi lenti (gap > ${SLOW_MS} ms) o con shader/texture nuovi — gap = immagine ferma (ms), before = JS prima del render, render = durata di render() lato CPU`);
    console.table(slow);
    if (r.longTasks.length) { console.log("long task del browser (JS che blocca > 50 ms)"); console.table(r.longTasks); }
    console.groupEnd();
  }

  /** Funzione per la console: __hysProf(true|false|"all"|undefined). */
  function consoleFn(arg) {
    if (arg === true || arg === false) {
      enabled = arg;
      try { localStorage.setItem(LS_KEY, arg ? "1" : "0"); } catch { /* */ }
      if (!arg) cur = null;
      return `[HYS prof] ${arg ? "acceso: entra in qualche stanza, il resoconto compare qui da solo" : "spento"}`;
    }
    if (arg === "all") { const rows = reports.map(summary); console.table(rows); return rows; }
    if (arg === "last") { const r = reports[reports.length - 1]; return r ? { summary: summary(r), marks: r.marks, slowFrames: r.frames.filter((f) => f.gap > SLOW_MS || f.newPrograms || f.newTextures), longTasks: r.longTasks } : null; }
    print(reports[reports.length - 1]);
    return `[HYS prof] ${reports.length} misure in memoria`;
  }

  return {
    begin, mark, end, frameStart, frameEnd, consoleFn,
    get enabled() { return enabled; },
    get active() { return !!cur; },
    dispose() { observer?.disconnect(); observer = null; cur = null; },
  };
}
