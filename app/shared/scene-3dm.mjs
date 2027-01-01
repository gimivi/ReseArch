// app/shared/scene-3dm.mjs
// Scene JSON → file .3dm (2026-11-25) con rhino3dm: solidi come Brep (superfici NURBS), non mesh.
// rh = modulo rhino3dm già inizializzato (contesto ReseArch/Context/Library del flow).
// Linguaggio e albero di nodi: scene-json.mjs. Documentazione: _doc/arch-scene-json.md.
//
// Gli oggetti rhino3dm vivono nella memoria WASM: si liberano con delete() alla fine.

import { curveBeziers, railPoint, matMul, MAT_ID } from "./scene-json.mjs";
import { booleanMesh } from "./scene-solids.mjs";

/**
 * { bytes: Uint8Array, count, skipped: [nomi], name } da una scena espansa (sceneExpand; con booleane anche
 * sceneSolve). skipped = oggetti che rhino3dm non è riuscito a costruire. Le booleane diventano mesh; uno sweep
 * è una superficie NURBS più i due tappi, tre oggetti da unire in Rhino (Join).
 */
export function sceneTo3dm(rh, scene) {
    const bin = [];                                   // da liberare
    const keep = (o) => { if (o && typeof o.delete === 'function') bin.push(o); return o; };
    const doc = keep(new rh.File3dm());
    try {
        const settings = keep(doc.settings());
        settings.modelUnitSystem = rh.UnitSystem.Meters;
        settings.modelAbsoluteTolerance = 0.001;

        const xform = (m) => {
            const t = keep(rh.Transform.identity());
            for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) t[`m${r}${c}`] = m[r * 4 + c];
            return t;
        };
        /** Punti 3D (spezzata o curva che passa per i punti) → curva Rhino. */
        const curve = (pts, smooth, closed) => {
            if (!smooth || pts.length < 3) {
                const list = keep(new rh.Point3dList());
                for (const p of pts) list.add(p[0], p[1], p[2]);
                if (closed && pts.length > 2) list.add(pts[0][0], pts[0][1], pts[0][2]);
                return keep(new rh.PolylineCurve(list));
            }
            return bezierCurve(curveBeziers(pts, closed));
        };
        /** Bézier cubiche consecutive (punti 3D) → una sola NURBS. */
        const bezierCurve = (bz) => {
            const n = bz.length;
            const nc = keep(new rh.NurbsCurve(3, 3 * n + 1)), cv = keep(nc.points()), kn = keep(nc.knots());
            bz.forEach((b, s) => { for (let k = s === 0 ? 0 : 1; k < 4; k++) cv.set(3 * s + k, [b[k][0], b[k][1], b[k][2], 1]); });
            for (let k = 0; k < 3 * n + 3; k++) kn.set(k, Math.floor(k / 3));
            return nc;
        };
        /** Tratti 2D di un profilo → curva Rhino; put porta [a,b] nello spazio. */
        const pathCurve = (segs, put) => {
            const pt = (q) => put(q[0], q[1]);
            if (segs.every(s => s.t === 'l')) return curve([pt(segs[0].p[0]), ...segs.map(s => pt(s.p[1]))], false, false);
            if (segs.every(s => s.t === 'b')) return bezierCurve(segs.map(s => s.p.map(pt)));
            const pc = keep(new rh.PolyCurve());
            for (const s of segs) {
                if (s.t === 'l') pc.appendLine(keep(new rh.Line(pt(s.p[0]), pt(s.p[1]))));
                else if (s.t === 'b') pc.appendCurve(bezierCurve([s.p.map(pt)]));
                else {   // arco esatto: conica razionale
                    const nc = keep(new rh.NurbsCurve(3, true, 3, 3)), cv = keep(nc.points()), kn = keep(nc.knots());
                    s.p.forEach((q, i) => { const a = pt(q), w = i === 1 ? s.w : 1; cv.set(i, [a[0] * w, a[1] * w, a[2] * w, w]); });
                    [0, 0, 1, 1].forEach((k, i) => kn.set(i, k));
                    pc.appendCurve(nc);
                }
            }
            return keep(pc.toNurbsCurve());
        };
        const revolve = (crv, angleDeg, cap) => {
            const axis = keep(new rh.Line([0, 0, 0], [0, 0, 1]));
            const srf = keep(rh.RevSurface.create(crv, axis, 0, (angleDeg * Math.PI) / 180));
            return srf && keep(rh.Brep.createFromRevSurface(srf, cap, cap));
        };
        /**
         * Sezione lungo un percorso: una superficie (u = sezione, v = percorso) e i tappi. La sezione è esatta (archi
         * razionali); il percorso è esatto se è una spezzata, altrimenti cubico fra le stazioni.
         */
        const sweep = (g) => {
            const cubic = g.section.some(s => s.t === 'b'), arcs = g.section.some(s => s.t === 'c'), du = cubic ? 3 : arcs ? 2 : 1;
            const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            const cu = [];                            // punti di controllo della sezione: { q: [u,v], w }
            g.section.forEach((s, i) => {
                const c = s.t === 'l' ? Array.from({ length: du + 1 }, (_, k) => ({ q: mix(s.p[0], s.p[1], k / du), w: 1 }))
                    : s.p.map((q, k) => ({ q, w: s.t === 'c' && k === 1 ? s.w : 1 }));
                cu.push(...(i ? c.slice(1) : c));
            });
            const st = g.closed ? [...g.rail, g.rail[0]] : g.rail, last = st.length - 1;
            const cuts = [0, ...st.map((s, i) => i).filter(i => i > 0 && i < last && st[i].corner), last];
            const curved = cuts.some((c, i) => i && c - cuts[i - 1] > 1), dv = curved ? 3 : 1;
            const tracks = cu.map(({ q }) => {        // cammino di ogni punto di controllo
                const pts = st.map(s => railPoint(s, q));
                if (!curved) return pts;
                const out = [pts[0]];
                for (let i = 1; i < cuts.length; i++) {
                    const run = pts.slice(cuts[i - 1], cuts[i] + 1);
                    const bz = run.length > 2 ? curveBeziers(run, g.closed && cuts.length === 2)
                        : [[0, 1, 2, 3].map(k => run[0].map((v, j) => v + (run[1][j] - v) * k / 3))];
                    for (const b of bz) out.push(b[1], b[2], b[3]);
                }
                return out;
            });
            const nu = cu.length, nv = tracks[0].length, rational = arcs && !cubic;
            const srf = keep(rh.NurbsSurface.create(3, rational, du + 1, dv + 1, nu, nv));
            const cv = keep(srf.points()), ku = keep(srf.knotsU()), kv = keep(srf.knotsV());
            for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const p = tracks[i][j], w = rational ? cu[i].w : 1; cv.set(i, j, [p[0] * w, p[1] * w, p[2] * w, w]); }
            for (let k = 0; k < nu + du - 1; k++) ku.set(k, Math.floor(k / du));
            for (let k = 0; k < nv + dv - 1; k++) kv.set(k, Math.floor(k / dv));
            const out = [keep(rh.Brep.createFromSurface(srf))];
            if (!g.closed) for (const s of [st[0], st[last]]) {
                const crv = pathCurve(g.section, (u, v) => railPoint(s, [u, v]));
                const plane = { origin: s.p, xAxis: s.x, yAxis: s.y, zAxis: [0, 1, 2].map(i => s.x[(i + 1) % 3] * s.y[(i + 2) % 3] - s.x[(i + 2) % 3] * s.y[(i + 1) % 3]) };
                out.push(keep(rh.Brep.createTrimmedPlane(plane, crv)));
            }
            return out;
        };
        const build = (g) => {
            if (g.kind === 'box') {
                const [a, b, c] = g.size;
                return keep(rh.Brep.createFromBoundingBox(keep(new rh.BoundingBox([-a / 2, -b / 2, 0], [a / 2, b / 2, c]))));
            }
            if (g.kind === 'sphere') return keep(rh.Brep.createFromSphere(keep(new rh.Sphere([0, 0, 0], g.radius))));
            if (g.kind === 'torus') {
                const c = keep(keep(new rh.Circle(g.tube)).toNurbsCurve());
                c.transform(xform([1, 0, 0, g.radius, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]));   // cerchio nel piano XZ
                return revolve(c, 360, false);
            }
            if (g.kind === 'lathe') {
                return revolve(pathCurve(g.path, (r, z) => [r, 0, z]), g.angle, g.angle >= 360 - 1e-9 && !g.closed);
            }
            if (g.kind === 'extrude') {
                const flat = (segs) => pathCurve(segs, (x, y) => [x, y, 0]);
                // piano esplicito: con Extrusion.create i fori sarebbero relativi al primo punto del profilo
                const plane = { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] };
                const e = keep(rh.Extrusion.createWithPlane(flat(g.outer), plane, g.depth, true));
                if (!e) return null;
                for (const h of g.holes) e.addInnerProfile(flat(h));
                return keep(e.toBrep(true));   // Brep: accetta qualunque trasformazione
            }
            if (g.kind === 'sweep') return sweep(g);
            if (g.kind === 'boolean') {
                const b = booleanMesh(g), m = keep(new rh.Mesh()), v = keep(m.vertices()), f = keep(m.faces());
                for (let i = 0; i < b.positions.length; i += 3) v.add(b.positions[i], b.positions[i + 1], b.positions[i + 2]);
                for (let i = 0; i < b.indices.length; i += 3) f.addTriFace(b.indices[i], b.indices[i + 1], b.indices[i + 2]);
                keep(m.normals()).computeNormals();
                return m;
            }
            if (g.kind === 'line') return curve(g.closed ? g.points.slice(0, -1) : g.points, g.smooth, g.closed);
            if (g.kind === 'mesh') {
                const m = keep(new rh.Mesh()), v = keep(m.vertices()), f = keep(m.faces());
                for (const p of g.vertices) v.add(p[0], p[1], p[2]);
                for (const q of g.faces) { if (q.length === 3) f.addTriFace(q[0], q[1], q[2]); else f.addQuadFace(q[0], q[1], q[2], q[3]); }
                keep(m.normals()).computeNormals();
                return m;
            }
            return null;
        };
        const rgba = (hex) => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16), a: 255 });

        const layers = keep(doc.layers()), objects = keep(doc.objects());
        const layerIndex = new Map();
        const layerOf = (name, hex) => {
            const key = name || scene.name || 'Scene';
            if (!layerIndex.has(key)) {
                const l = keep(new rh.Layer());
                l.name = key;
                l.color = rgba(hex);
                layerIndex.set(key, layers.add(l));
            }
            return layerIndex.get(key);
        };

        let count = 0;
        const skipped = [];
        const walk = (nodes, parent, prefix) => {
            for (const n of nodes) {
                const m = matMul(parent, n.matrix);
                if (n.children) { walk(n.children, m, `${prefix}${n.name}/`); continue; }
                let g = null;
                try { g = [build(n.geom)].flat(); for (const q of g) q?.transform(xform(m)); }
                catch (e) { console.warn('[scene-3dm]', n.name, e); g = null; }
                if (!g?.length || g.some(q => !q || q.isValid === false)) { skipped.push(prefix + n.name); continue; }
                const at = keep(new rh.ObjectAttributes());
                at.name = prefix + n.name;   // gruppi nel nome: colonna_1/fusto
                at.layerIndex = layerOf(n.layer, n.color);
                at.objectColor = rgba(n.color);
                at.colorSource = rh.ObjectColorSource.ColorFromObject;
                for (const q of g) objects.add(q, at);
                count++;
            }
        };
        walk(scene.children, MAT_ID, '');
        if (!count) throw new Error('rhino3dm built no object of the scene');
        const bytes = Uint8Array.from(doc.toByteArray());   // copia fuori dalla memoria WASM
        return { bytes, count, skipped, name: scene.name };
    } finally {
        for (const o of bin.reverse()) { try { o.delete(); } catch { /* già liberato */ } }
    }
}
