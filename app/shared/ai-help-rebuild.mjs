// app/shared/ai-help-rebuild.mjs
// Indice dell'Assistente e catalogo dei nodi (2026-12-30): codice comune al nodo AI/Help/Rebuild
// (FLE-aijob-nodes.mjs) e al pulsante «Ricostruisci» di AI tools → Amministrazione (ui/modal_ai_tools.php).
// Spostato dal nodo, senza cambiarne il comportamento. _doc/arch-server-ai-spark.md §12, arch-mcp.md §6.3.
//
//   collectNodeCards(LG) — una scheda per ogni nodo registrato nella pagina: descrizione, porte con il tipo
//                          vero (dall'istanza) e l'aiuto, proprietà, valori predefiniti e widget
//   helpStatus()         — stato dell'indice in uso (api/ai_help.php?action=status)
//   helpRebuild(LG, onInfo) — prepare (guide help-*.html + schede) → step ripetuto (vettori) → finish;
//                          onInfo(testo, percentuale 0-100) a ogni passo; ritorna il riepilogo finale
// Le schede vengono dai nodi registrati nella pagina: chi chiama si assicura che ci siano tutti.

const HELP_API = 'api/ai_help.php';

export async function helpApi(action, body) {
    const init = body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : {};
    let res;
    try { res = await fetch(`${HELP_API}?action=${action}`, { cache: 'no-store', credentials: 'same-origin', ...init }); }
    catch { throw new Error('ReseArch AI server not reachable'); }
    const j = await res.json().catch(() => null);
    if (!j?.success) throw new Error(j?.error || `AI help: HTTP ${res.status}`);
    return j.data;
}

function helpTypeName(LG, ty) {
    if (ty === LG.EVENT || ty === LG.ACTION) return 'event';
    if (ty === 0 || ty === '0' || ty === '*' || ty === '' || ty == null) return 'any';
    return String(ty);
}

/** Copia JSON delle proprietà (solo valori serializzabili e non enormi), o null. */
function jsonSafe(obj) {
    if (!obj || typeof obj !== 'object') return null;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        try {
            const s = JSON.stringify(v);
            if (s !== undefined && s.length <= 2000) out[k] = JSON.parse(s);
        } catch { /* valori circolari o non serializzabili: si saltano */ }
    }
    return out;
}

export function collectNodeCards(LG) {
    const cards = [];
    const reg = LG.registered_node_types || {};
    for (const [type, ctor] of Object.entries(reg)) {
        if (typeof ctor !== 'function' || type.includes('─')) continue;   // separatori del menu
        if (ctor.type && ctor.type !== type) continue;                     // stesso costruttore con un altro nome
        if (ctor.skip_list) continue;                                      // nodi nascosti dal menu
        let node = null;
        try { node = LG.createNode(type); } catch { node = null; }
        const ph = ctor.portHelp || {};
        const ports = (list, help) => (list || []).map(p => ({
            name: String(p.name ?? ''), type: helpTypeName(LG, p.type), help: String(help?.[p.name] ?? ''),
        }));
        cards.push({
            type,
            title: String(ctor.title || node?.title || type.split('/').pop()),
            desc: String(ctor.desc || ''),
            inputs: ports(node?.inputs, ph.inputs),
            outputs: ports(node?.outputs, ph.outputs),
            properties: Object.entries(ph.properties || {}).map(([name, help]) => ({ name, help: String(help) })),
            // per il server MCP (fle_node_catalog, arch-mcp.md §6.3): valori predefiniti e widget
            defaults: jsonSafe(node?.properties),
            widgets: (node?.widgets || []).map(w => ({
                name: String(w.name ?? ''), type: String(w.type ?? ''),
                property: w.options?.property != null ? String(w.options.property) : '',
                values: Array.isArray(w.options?.values) ? w.options.values.slice(0, 50).map(String) : undefined,
            })),
        });
    }
    return cards;
}

export async function helpStatus() {
    return helpApi('status');
}

export async function helpRebuild(LG, onInfo = () => {}) {
    onInfo('reading the guides and the nodes…', 0);
    const nodes = collectNodeCards(LG);
    const p = await helpApi('prepare', { nodes });
    // progress 0-100: vettori fino a 97, il resto è la messa in uso (finish)
    onInfo(`${p.pages} pages, ${p.nodes} nodes, ${p.chunks} passages: computing vectors…`, 1);
    const t0 = performance.now();
    for (;;) {
        const st = await helpApi('step', { build_id: p.build_id });
        const doneN = st.total - st.remaining;
        const frac = st.total ? doneN / st.total : 1;
        onInfo(`vectors ${doneN}/${st.total} · last group ${st.done} passages in ${(st.ms_embed / 1000).toFixed(1)} s`,
               Math.round(1 + 96 * frac));
        if (st.remaining === 0) break;
    }
    const secVec = ((performance.now() - t0) / 1000).toFixed(0);
    onInfo(`vectors done (${secVec} s): putting the new index in use, deleting the old one…`, 97);
    const f = await helpApi('finish', { build_id: p.build_id });
    const summary = `ready: ${p.pages} pages, ${p.nodes} nodes, ${p.chunks} passages · vectors ${secVec} s, `
                  + `old index (${f.deleted} passages) removed in ${(f.ms / 1000).toFixed(1)} s`;
    onInfo(summary, 100);
    return { pages: p.pages, nodes: p.nodes, chunks: p.chunks, seconds: Number(secVec), summary };
}
