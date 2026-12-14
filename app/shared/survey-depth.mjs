// app/shared/survey-depth.mjs — misura con la mappa delle distanze (EXR), uguale per più App (2026-12-08)
//
// I nodi Tools/Survey/Depth Point e Depth Scale (FLE-survey-nodes.mjs) non conoscono le App: chiedono
// all'adattatore dell'App del flow (graph._appContext). Ogni App registra il suo:
//   TJS (TJS-flow-nodes-panorama.mjs): sfera panoramica marcata, uv, punti collimati di Pick;
//   PSG (PSG-flow-nodes.mjs): panorama corrente o della visita, punti Az/Ze della finestra Punti.
//
// Adattatore: {
//   id, accepts(ctx) → boolean,
//   point(node, ctx, { point, label, target, url, scale })
//       → Promise<{ found, point:{x,y,z}, local:{x,y,z}, distance, raw }>
//         point = posizione nel mondo/rilievo; local = dalla stazione (centro della sfera), stesse unità
//   scale(node, ctx, { pointA, pointB, labelA, labelB, known, target, apply })
//       → Promise<{ found, scale, rawLength }>
// }

const ADAPTERS = [];

export function registerDepthAdapter(adapter) {
  if (!adapter?.id || ADAPTERS.some((a) => a.id === adapter.id)) return;
  ADAPTERS.push(adapter);
}

export function findDepthAdapter(ctx) {
  return ADAPTERS.find((a) => { try { return a.accepts(ctx); } catch { return false; } }) ?? null;
}
