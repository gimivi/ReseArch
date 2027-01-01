// app/shared/scene-solids.mjs
// Operazioni booleane della "Scene JSON" (2026-12-21) con Manifold (lib/manifold, Apache-2.0, WASM).
// La libreria si carica solo se la scena contiene un oggetto "boolean".
//
//   const scene = sceneExpand(testo, params);
//   if (sceneHasBooleans(scene)) await sceneSolve(scene);     // errori come sceneExpand (Error con .errors)
//   booleanMesh(nodo.geom)  →  { positions: Float32Array, indices: Uint32Array }
//
// I risultati restano in memoria (al più 200), così Scene Read e il pannello TJS non rifanno lo stesso conto.

import { samplePath, sweepMesh, matMul, MAT_ID } from './scene-json.mjs';

let _lib = null;
/** Manifold inizializzato, uno per pagina. */
function manifold() {
    _lib ??= import('../../lib/manifold/manifold.js').then(async m => { const w = await m.default(); w.setup(); return w; })
        .catch(e => { _lib = null; throw new Error(`Manifold library not loaded (lib/manifold): ${e.message}`); });
    return _lib;
}

const _done = new Map();      // testo della geometria → mesh o Error
const keyOf = (g) => JSON.stringify(g);
const each = (nodes, fn) => { for (const n of nodes) { if (n.children) each(n.children, fn); else if (n.geom?.kind === 'boolean') fn(n); } };

export function sceneHasBooleans(scene) { let yes = false; each(scene.children, () => { yes = true; }); return yes; }

export function booleanMesh(geom) {
    const m = _done.get(keyOf(geom));
    if (!m || m instanceof Error) throw new Error('boolean not calculated: call sceneSolve first');
    return m;
}

function solve(M, geom) {
    const bin = [];
    const keep = (o) => { bin.push(o); return o; };
    const columns = (m) => [0, 1, 2, 3].flatMap(c => [0, 1, 2, 3].map(r => m[r * 4 + c]));   // Manifold: per colonne
    const solid = (g) => {
        const { Manifold } = M, ring = (s) => samplePath(s, 12).slice(0, -1);
        if (g.kind === 'box') return keep(keep(Manifold.cube(g.size, true)).translate([0, 0, g.size[2] / 2]));
        if (g.kind === 'extrude') return keep(Manifold.extrude([ring(g.outer), ...g.holes.map(ring)], g.depth));
        if (g.kind === 'sphere' || g.kind === 'torus') {   // rivoluzione di un cerchio (o mezzo)
            const n = 32, R = g.kind === 'torus' ? g.radius : 0, r = g.kind === 'torus' ? g.tube : g.radius, all = g.kind === 'torus';
            const pts = Array.from({ length: all ? n : n + 1 }, (_, k) => { const a = all ? 2 * Math.PI * k / n : Math.PI * (k / n - 0.5); return [Math.max(0, R + r * Math.cos(a)), r * Math.sin(a)]; });
            return keep(Manifold.revolve([pts], 48));
        }
        if (g.kind === 'lathe') {
            const pts = samplePath(g.path, 10).map(([r, z]) => [Math.max(0, r), z]);
            const ringed = g.closed ? pts.slice(0, -1) : [...pts, [0, pts[pts.length - 1][1]], [0, pts[0][1]]];
            const clean = ringed.filter((p, i) => { const q = ringed[(i + 1) % ringed.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-9; });
            const seg = Math.max(4, Math.round(48 * g.angle / 360));
            return keep(Manifold.revolve([clean], seg, g.angle));
        }
        if (g.kind === 'sweep') {
            const m = sweepMesh(g, (pts) => M.triangulate([pts]));
            return keep(new Manifold(new M.Mesh({ numProp: 3, vertProperties: Float32Array.from(m.positions), triVerts: Uint32Array.from(m.indices) })));
        }
        if (g.kind === 'boolean') return combine(g);
        throw new Error(`${g.kind} cannot be used in a boolean`);
    };
    const combine = (g) => {
        const parts = [[], []];
        const walk = (nodes, parent, side) => {
            for (const n of nodes) {
                const m = matMul(parent, n.matrix), s = side ?? (g.op === 'subtract' && n.src !== g.base ? 1 : 0);
                if (n.children) walk(n.children, m, s);
                else parts[s].push(keep(solid(n.geom).transform(columns(m))));
            }
        };
        walk(g.parts, MAT_ID, null);
        const { Manifold } = M, one = (l) => l.length === 1 ? l[0] : keep(Manifold.union(l));
        if (g.op === 'intersect') {   // le copie di uno stesso oggetto valgono come un solo solido
            const bySrc = new Map();
            g.parts.forEach(n => bySrc.set(n.src, (bySrc.get(n.src) ?? 0) + count(n)));
            let at = 0;
            const groups = [...bySrc.values()].map(k => one(parts[0].slice(at, at += k)));
            return keep(Manifold.intersection(groups));
        }
        const a = one(parts[0]);
        return parts[1].length ? keep(Manifold.difference([a, ...parts[1]])) : a;
    };
    const count = (n) => n.children ? n.children.reduce((s, c) => s + count(c), 0) : 1;
    try {
        const r = combine(geom), status = r.status();
        if (status !== 'NoError') throw new Error(`the boolean failed (${status})`);
        if (r.isEmpty()) throw new Error(geom.op === 'intersect' ? 'the solids have no part in common: nothing is left' : 'nothing is left: the solids to subtract cover the whole first child');
        const m = r.getMesh(), n = m.numProp, positions = new Float32Array(m.vertProperties.length / n * 3);
        for (let i = 0, k = 0; i < m.vertProperties.length; i += n) for (let c = 0; c < 3; c++) positions[k++] = m.vertProperties[i + c];
        return { positions, indices: Uint32Array.from(m.triVerts) };
    } finally {
        for (const o of new Set(bin)) { try { o.delete(); } catch { /* già liberato */ } }
    }
}

/** Calcola tutte le booleane della scena espansa; dopo, booleanMesh(geom) dà le mesh. */
export async function sceneSolve(scene) {
    const M = await manifold(), errors = new Map();
    each(scene.children, n => {
        const k = keyOf(n.geom);
        let r = _done.get(k);
        if (!r) { try { r = solve(M, n.geom); } catch (e) { r = e instanceof Error ? e : new Error(String(e)); } }
        _done.delete(k); _done.set(k, r);     // il più recente in fondo
        if (r instanceof Error) errors.set(n.src, `${n.src}: ${r.message}`);
    });
    // mai sotto le booleane di questa scena, che servono subito dopo
    const keep = new Set(); each(scene.children, n => keep.add(keyOf(n.geom)));
    for (const k of _done.keys()) { if (_done.size <= 200) break; if (!keep.has(k)) _done.delete(k); }
    if (errors.size) {
        const list = [...errors.values()], e = new Error(`scene not valid — ${list.slice(0, 6).join(' · ')}`);
        e.errors = list;
        throw e;
    }
}
