// app/shared/scene-check.mjs
// Controllo geometrico di una "Scene JSON" (2026-12-21): compenetrazioni e oggetti sospesi.
// File PURO (nessuna libreria), usato dal nodo Params/Scene/Check. Documentazione: _doc/arch-scene-json.md.
//
// Ogni solido è una DISTANZA CON SEGNO d(p): negativa dentro, positiva fuori, mai più ripida di 1.
// Per due solidi, m = minimo di max(dA, dB):
//   m < 0  si compenetrano: -m è il raggio della sfera più grande contenuta nella parte comune;
//   m ≈ 0  si toccano;       m > 0  sono staccati di circa 2m.
// Il minimo si cerca dividendo in otto la scatola comune e scartando le celle che non possono
// contenerlo (il valore al centro meno mezza diagonale è un limite sicuro).
//
// Un oggetto è sospeso se nessuna catena di contatti lo lega al suolo (z = 0, o il punto più basso
// della scena se è più in alto). Le linee e le mesh valgono come appoggio, ma non sono giudicate.

import { sceneExpand, railPoint, samplePath, sampleBeziers, curveBeziers, matMul, matApply, MAT_ID } from './scene-json.mjs';

const MAX_EVALS = 6000;       // valutazioni per coppia: oltre, vale il minimo trovato
const D2R = Math.PI / 180;

// ── Distanze con segno, nelle coordinate dell'oggetto ────────────────────────
function segDist2(px, py, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
    const t = l > 0 ? Math.min(1, Math.max(0, ((px - a[0]) * dx + (py - a[1]) * dy) / l)) : 0;
    return (px - a[0] - t * dx) ** 2 + (py - a[1] - t * dy) ** 2;
}
/** Contorni 2D chiusi (pari-dispari: i fori si sottraggono). skip(a, b): lati da non contare. */
function polyDist(rings, skip = null) {
    const sides = [];
    for (const r of rings) r.forEach((a, i) => { const b = r[(i + 1) % r.length]; sides.push([a, b, skip?.(a, b) ?? false]); });
    return (x, y) => {
        let d = Infinity, inside = false;
        for (const [a, b, no] of sides) {
            if (!no) d = Math.min(d, segDist2(x, y, a, b));
            if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
        }
        return inside ? -Math.sqrt(d) : Math.sqrt(d);
    };
}
const both = (a, b) => a < 0 && b < 0 ? Math.max(a, b) : Math.hypot(Math.max(a, 0), Math.max(b, 0));

/** { d(x,y,z), min, max, thin (spessore minore), solid } di una geometria. */
function shapeOf(g) {
    const bounds = (pts) => [0, 1].map(k => pts.reduce((m, p) => p.map((v, i) => (k ? Math.max : Math.min)(m[i], v)), pts[0].slice()));
    if (g.kind === 'box') {
        const [a, b, c] = g.size.map(s => s / 2);
        return {
            min: [-a, -b, 0], max: [a, b, 2 * c], thin: 2 * Math.min(a, b, c), solid: true,
            d: (x, y, z) => {
                const u = Math.abs(x) - a, v = Math.abs(y) - b, w = Math.abs(z - c) - c;
                return Math.min(0, Math.max(u, v, w)) + Math.hypot(Math.max(u, 0), Math.max(v, 0), Math.max(w, 0));
            },
        };
    }
    if (g.kind === 'sphere') {
        const r = g.radius;
        return { min: [-r, -r, -r], max: [r, r, r], thin: 2 * r, solid: true, d: (x, y, z) => Math.hypot(x, y, z) - r };
    }
    if (g.kind === 'torus') {
        const R = g.radius, t = g.tube;
        return { min: [-R - t, -R - t, -t], max: [R + t, R + t, t], thin: 2 * t, solid: true, d: (x, y, z) => Math.hypot(Math.hypot(x, y) - R, z) - t };
    }
    if (g.kind === 'lathe') {
        const pts = samplePath(g.path, 24).map(([r, z]) => [Math.max(0, r), z]);
        const ring = g.closed ? pts.slice(0, -1) : [...pts, [0, pts[pts.length - 1][1]], [0, pts[0][1]]];
        const d2 = polyDist([ring], (a, b) => a[0] < 1e-9 && b[0] < 1e-9);   // l'asse non è una superficie
        const [[r0, z0], [r1, z1]] = bounds(pts);
        const half = g.angle < 360 - 1e-9 ? g.angle / 2 : null;
        return {
            min: [-r1, -r1, z0], max: [r1, r1, z1], thin: Math.min(z1 - z0, g.closed ? r1 - r0 : 2 * r1), solid: true,
            d: (x, y, z) => {
                const r = Math.hypot(x, y), d = d2(r, z);
                if (half == null) return d;
                const c = Math.cos(half * D2R), s = Math.sin(half * D2R);   // settore, ruotato sul suo asse di simmetria
                const u = x * c + y * s, v = Math.abs(y * c - x * s);
                const side = v * c - u * s, out = Math.atan2(v, u) > half * D2R;
                const along = u * c + v * s;
                return both(d, along > 0 ? (out ? Math.abs(side) : -Math.abs(side)) : (out ? r : -r));
            },
        };
    }
    if (g.kind === 'extrude') {
        const ring = (s) => samplePath(s, 24).slice(0, -1);
        const outer = ring(g.outer), d2 = polyDist([outer, ...g.holes.map(ring)]);
        const [[x0, y0], [x1, y1]] = bounds(outer);
        return {
            min: [x0, y0, 0], max: [x1, y1, g.depth], thin: Math.min(x1 - x0, y1 - y0, g.depth), solid: true,
            d: (x, y, z) => both(d2(x, y), Math.max(-z, z - g.depth)),
        };
    }
    if (g.kind === 'sweep') {
        // prismi fra una stazione e l'altra, tagliati dai piani di giunto
        const sec = samplePath(g.section, 12).slice(0, -1), d2 = polyDist([sec]), [[u0, v0], [u1, v1]] = bounds(sec);
        const reach = Math.hypot(Math.max(-u0, u1), Math.max(-v0, v1));
        const all = g.rail.flatMap(s => sec.map(q => railPoint(s, q))), [min, max] = bounds(all);
        const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], unit = (a) => { const l = Math.hypot(...a) || 1; return a.map(v => v / l); };
        const st = g.closed ? [...g.rail, g.rail[0]] : g.rail;
        const legs = st.slice(1).map((b, i) => {
            const a = st[i], t = unit(b.p.map((v, k) => v - a.p[k])), y = unit(a.y.map((v, k) => v - t[k] * dot(a.y, t))), x = cross(t, y);
            const na = unit(cross(a.y, a.x)), nb = unit(cross(b.y, b.x));   // normali dei giunti, nel verso del percorso
            return { a: a.p, b: b.p, x, y, na, nb, len: Math.hypot(...b.p.map((v, k) => v - a.p[k])), mid: a.p.map((v, k) => (v + b.p[k]) / 2) };
        });
        return {
            min, max, thin: Math.min(u1 - u0, v1 - v0), solid: true,
            d: (...p) => {
                let m = Infinity;
                for (const l of legs) {
                    if (Math.hypot(p[0] - l.mid[0], p[1] - l.mid[1], p[2] - l.mid[2]) - l.len / 2 - 2 * reach > m) continue;
                    const q = p.map((v, k) => v - l.a[k]), r = p.map((v, k) => v - l.b[k]);
                    const side = d2(dot(q, l.x), dot(q, l.y)), ends = Math.max(-dot(q, l.na), dot(r, l.nb));
                    m = Math.min(m, Math.max(side, ends));
                }
                return m;
            },
        };
    }
    if (g.kind === 'boolean') {
        const parts = [];
        const walk = (nodes, parent, base) => {
            for (const n of nodes) {
                const matrix = matMul(parent, n.matrix), first = base ?? n.src === g.base;
                if (n.children) walk(n.children, matrix, first);
                else parts.push({ ...placed(shapeOf(n.geom), matrix), first, src: n.src, label: n.base });
            }
        };
        walk(g.parts, MAT_ID, null);
        const body = g.op === 'subtract' ? parts.filter(q => q.first) : parts, cut = g.op === 'subtract' ? parts.filter(q => !q.first) : [];
        const pick = (f, k, list) => [0, 1, 2].map(i => f(...list.map(q => q[k][i])));
        const [min, max] = g.op === 'intersect'
            ? [0, 1, 2].map(i => i).reduce(([a, b], i) => { const src = [...new Set(parts.map(q => q.src))]; a[i] = Math.max(...src.map(s => Math.min(...parts.filter(q => q.src === s).map(q => q.min[i])))); b[i] = Math.min(...src.map(s => Math.max(...parts.filter(q => q.src === s).map(q => q.max[i])))); return [a, b]; }, [[], []])
            : [pick(Math.min, 'min', body), pick(Math.max, 'max', body)];
        const groups = [...new Set(parts.map(q => q.src))].map(s => parts.filter(q => q.src === s));
        const least = (list, p) => { let m = Infinity; for (const q of list) m = Math.min(m, q.d(...p)); return m; };
        return {
            min, max, thin: Math.min(...body.map(q => q.thin)), solid: true, body, cut,
            d: (...p) => g.op === 'intersect' ? Math.max(...groups.map(l => least(l, p))) : cut.length ? Math.max(least(body, p), -least(cut, p)) : least(body, p),
        };
    }
    if (g.kind === 'line') {
        const pts = g.smooth ? sampleBeziers(curveBeziers(g.points, g.closed), 12) : g.points;
        const [min, max] = bounds(pts);
        return {
            min, max, thin: 0, solid: false,
            d: (...p) => {
                let m = Infinity;
                for (let i = 0; i < pts.length - 1; i++) {
                    const a = pts[i], v = pts[i + 1].map((q, k) => q - a[k]), w = p.map((q, k) => q - a[k]);
                    const t = Math.min(1, Math.max(0, (w[0] * v[0] + w[1] * v[1] + w[2] * v[2]) / (v[0] ** 2 + v[1] ** 2 + v[2] ** 2)));
                    m = Math.min(m, Math.hypot(w[0] - t * v[0], w[1] - t * v[1], w[2] - t * v[2]));
                }
                return m;
            },
        };
    }
    // mesh: la sua scatola, solo come appoggio
    const [min, max] = bounds(g.vertices), h = min.map((v, i) => (max[i] - v) / 2), c = min.map((v, i) => (v + max[i]) / 2);
    return {
        min, max, thin: 0, solid: false,
        d: (...p) => { const q = p.map((v, i) => Math.abs(v - c[i]) - h[i]); return Math.min(0, Math.max(...q)) + Math.hypot(...q.map(v => Math.max(v, 0))); },
    };
}

/** Inversa di una matrice affine 4×4 per righe. */
function matInv(m) {
    const [a, b, c, x, d, e, f, y, g, h, i, z] = m;
    const A = e * i - f * h, B = c * h - b * i, C = b * f - c * e, det = a * A + d * B + g * C;
    const r = [A, B, C, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d].map(v => v / det);
    return [r[0], r[1], r[2], -(r[0] * x + r[1] * y + r[2] * z), r[3], r[4], r[5], -(r[3] * x + r[4] * y + r[5] * z), r[6], r[7], r[8], -(r[6] * x + r[7] * y + r[8] * z), 0, 0, 0, 1];
}

/** Forma messa al suo posto da una matrice: scatola e distanza nello spazio di arrivo. */
function placed(s, matrix) {
    const inv = matInv(matrix), scale = Math.min(...[0, 1, 2].map(k => Math.hypot(matrix[k], matrix[4 + k], matrix[8 + k])));
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k < 8; k++) {
        const p = matApply(matrix, [k & 1 ? s.max[0] : s.min[0], k & 2 ? s.max[1] : s.min[1], k & 4 ? s.max[2] : s.min[2]]);
        p.forEach((v, i) => { min[i] = Math.min(min[i], v); max[i] = Math.max(max[i], v); });
    }
    return {
        matrix, inv, scale, min, max, shape: s, solid: s.solid, thin: s.thin * scale,
        d: (x, y, z) => scale * s.d(inv[0] * x + inv[1] * y + inv[2] * z + inv[3], inv[4] * x + inv[5] * y + inv[6] * z + inv[7], inv[8] * x + inv[9] * y + inv[10] * z + inv[11]),
    };
}

/** Foglie della scena con matrice, scatola nel mondo e distanza. */
function leavesOf(scene) {
    const shapes = new Map(), out = [];
    const walk = (nodes, parent, path, label) => {
        for (const n of nodes) {
            const matrix = matMul(parent, n.matrix), name = path ? `${path}/${n.name}` : n.name, tag = label ? `${label}/${n.base}` : n.base;
            if (n.children) { walk(n.children, matrix, name, tag); continue; }
            const key = JSON.stringify(n.geom);
            if (!shapes.has(key)) shapes.set(key, { ...shapeOf(n.geom), id: shapes.size });
            out.push({ ...placed(shapes.get(key), matrix), name, label: tag, src: n.src });
        }
    };
    walk(scene.children, MAT_ID, '', '');
    return out;
}

/**
 * Minimo di max(dA, dB) nella scatola comune, con errore al più eps se il lavoro basta.
 * Si ferma prima se il minimo è certamente sopra "far" (staccati), o appena trova un contatto se la
 * parte comune non può contenere una sfera di raggio "deep" (la compenetrazione più piccola da dire).
 */
function common(a, b, eps, far, deep) {
    const thin = a.min.some((v, i) => Math.min(a.max[i], b.max[i]) - Math.max(v, b.min[i]) <= 2 * deep);
    const lo = a.min.map((v, i) => Math.max(v, b.min[i]) - eps), hi = a.max.map((v, i) => Math.min(v, b.max[i]) + eps);
    const f = (p) => Math.max(a.d(...p), b.d(...p));
    let best = Infinity, evals = 0;
    const cell = (c, h) => { const v = f(c); evals++; if (v < best) best = v; return { c, h, v, low: v - Math.hypot(...h) }; };
    const limit = () => Math.min(best - eps, best <= far ? -deep : far);   // toccano: interessa solo se entrano
    const split = ({ c, h }, out) => {
        // si divide solo dove la cella è lunga: le scatole comuni sono spesso lastre sottili
        const long = Math.max(...h) / 2, cut = h.map(v => v >= long);
        for (let k = 0; k < 8; k++) {
            if ([0, 1, 2].some(i => !cut[i] && (k >> i) & 1)) continue;
            const q = cell(c.map((v, i) => cut[i] ? v + ((k >> i) & 1 ? 1 : -1) * h[i] / 2 : v), h.map((v, i) => cut[i] ? v / 2 : v));
            if (q.low <= limit()) out.push(q);
        }
    };
    let front = [cell(lo.map((v, i) => (v + hi[i]) / 2), lo.map((v, i) => Math.max(0, hi[i] - v) / 2))];
    // 1. si toccano? si scende sempre nella cella dal valore più basso
    while (best > far && front.length && evals < MAX_EVALS / 2) {
        let k = 0;
        for (let i = 1; i < front.length; i++) if (front[i].v < front[k].v) k = i;
        const q = front[k];
        front[k] = front[front.length - 1]; front.pop();
        if (q.low <= limit()) split(q, front);
    }
    if (best > far || thin) return best;
    // 2. quanto entrano? un livello alla volta, dalle celle più promettenti
    while (front.length && evals < MAX_EVALS) {
        const next = [];
        front.sort((p, q) => p.low - q.low);
        for (const q of front) if (q.low <= limit() && evals < MAX_EVALS) split(q, next);
        front = next;
    }
    return best;
}

const round = (v) => Number(v.toFixed(3)) + 0;

/**
 * Controlla la scena. { problems, complete, objects }
 *   { type: 'overlap',  a, b, copies, times, depth, axis, amount, aRange, bRange }   a e b si compenetrano; i due
 *        intervalli sono gli ingombri lungo "axis", la direzione in cui basta lo spostamento minore
 *   { type: 'floating', a, times, bottom, below, gap, beside }   non poggia su nulla; below = oggetto sotto
 *        (null = suolo); beside = { name, axis, aRange, bRange } oggetto con la cima a quella quota, ma non sotto
 *   { type: 'useless', a, b, times }   in una booleana, a non toglie nulla da b
 *   { type: 'hidden',  a, b, times }   a è tutto dentro b: fa un vuoto che da fuori non si vede
 * a, b, below: nomi scritti nella scena (gruppo/oggetto). Le copie di una ripetizione sono riunite: times = quante,
 * valori della peggiore; copies = si sovrappongono copie dello stesso oggetto.
 * complete false: tempo finito, non tutte le coppie sono state guardate.
 */
export function sceneCheck(input, { params = null, budget = 400 } = {}) {
    const t0 = Date.now();
    const list = leavesOf(sceneExpand(input, params));
    const min = [0, 1, 2].map(i => list.reduce((m, o) => Math.min(m, o.min[i]), Infinity));
    const size = Math.max(...[0, 1, 2].map(i => list.reduce((m, o) => Math.max(m, o.max[i]), -Infinity) - min[i]));
    const tol = Math.min(0.005, Math.max(1e-5, size * 1e-3));      // contatto: 1 mm ogni metro, al più 5 mm
    const ground = Math.max(0, min[2]);

    // contatti: insiemi di oggetti legati fra loro (union-find); 0 = suolo
    const up = [0, ...list.map((_, i) => i + 1)];
    const find = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    list.forEach((o, i) => { o.i = i + 1; if (o.min[2] <= ground + tol) up[find(i + 1)] = find(0); });

    const overlaps = new Map(), cache = new Map();
    let complete = true;
    const order = list.slice().sort((p, q) => p.min[0] - q.min[0]);
    let open = [];
    scan: for (const b of order) {
        open = open.filter(a => a.max[0] >= b.min[0] - tol);
        for (const a of open) {
            if (a.min[1] > b.max[1] + tol || b.min[1] > a.max[1] + tol || a.min[2] > b.max[2] + tol || b.min[2] > a.max[2] + tol) continue;
            if (!a.solid && !b.solid) { up[find(a.i)] = find(b.i); continue; }
            if (Date.now() - t0 > budget) { complete = false; break scan; }
            // le copie di una ripetizione danno coppie uguali: stessa forma e stessa posizione relativa
            const rel = matMul(a.inv, b.matrix).map(v => Math.round(v * 1e6)).join();
            const key = `${a.shape.id}|${b.shape.id}|${rel}|${Math.round(a.scale * 1e6)}`;
            const least = a.solid && b.solid ? Math.max(tol, 0.025 * Math.min(a.thin, b.thin)) : Infinity;
            let m = cache.get(key);
            if (m == null) { m = common(a, b, tol / 2, tol, least); cache.set(key, m); }
            if (m > tol) continue;
            up[find(a.i)] = find(b.i);
            if (-m <= least) continue;
            // direzione in cui gli ingombri si separano con lo spostamento minore; a parità, la verticale
            let axis = 2, amount = Infinity;
            for (const k of [2, 0, 1]) {
                const s = Math.min(a.max[k] - b.min[k], b.max[k] - a.min[k]);
                if (s < amount - 1e-9) { amount = s; axis = k; }
            }
            const [p, q] = a.i < b.i ? [a, b] : [b, a];
            const fam = `${p.src}|${q.src}`, was = overlaps.get(fam);
            const item = { type: 'overlap', a: p.label, b: q.label, copies: p.src === q.src, times: (was?.times ?? 0) + 1, depth: round(-2 * m), axis: 'xyz'[axis], amount: round(amount), aRange: [round(p.min[axis]), round(p.max[axis])], bRange: [round(q.min[axis]), round(q.max[axis])] };
            overlaps.set(fam, was && was.depth >= item.depth ? { ...was, times: item.times } : item);
        }
        open.push(b);
    }

    // sottrazioni che non tolgono nulla: una volta per forma
    const useless = new Map(), seen = new Set();
    for (const o of list) {
        if (!o.shape.cut?.length || seen.has(o.shape)) continue;
        seen.add(o.shape);
        const { body, cut } = o.shape, touch = (a, b, d) => a.min.every((v, i) => v <= b.max[i] + d && b.min[i] <= a.max[i] + d);
        const out = (c) => common(c, { min: c.min, max: c.max, d: (...p) => -Math.min(...body.map(b => b.d(...p))) }, tol / 2, tol, tol / 2) < -tol / 10;
        const open = cut.map(out);
        cut.forEach((c, n) => {      // vuoto chiuso: non esce dal pieno, né tocca un altro taglio che ne esce
            if (open[n] || !body.some(b => touch(b, c, 0)) || cut.some((q, k) => open[k] && touch(q, c, tol) && common(q, c, tol / 2, tol, tol / 2) <= tol)) return;
            const k = `${o.src}|${c.src}|in`;
            useless.set(k, { type: 'hidden', a: `${o.label}/${c.label}`, b: `${o.label}/${body[0].label}`, times: (useless.get(k)?.times ?? 0) + 1 });
        });
        for (const c of cut) {
            const hit = o.shape.body.some(b => b.min.every((v, i) => v < c.max[i] && c.min[i] < b.max[i]) && common(b, c, tol / 2, tol, tol / 2) < -tol / 10);
            if (hit) continue;
            const k = `${o.src}|${c.src}`;
            useless.set(k, { type: 'useless', a: `${o.label}/${c.label}`, b: `${o.label}/${o.shape.body[0].label}`, times: (useless.get(k)?.times ?? 0) + 1 });
        }
    }

    const floating = new Map();
    if (complete) {   // con coppie non guardate un oggetto appoggiato sembrerebbe sospeso
        const loose = new Map();
        for (const o of list) { const r = find(o.i); if (r !== find(0)) loose.set(r, [...(loose.get(r) ?? []), o]); }
        for (const set of loose.values()) {
            const solids = set.filter(o => o.solid);
            if (!solids.length) continue;
            // di un gruppo di oggetti legati fra loro si nomina il più basso
            const o = solids.reduce((m, q) => q.min[2] < m.min[2] ? q : m), own = new Set(set);
            let below = null;
            for (const q of list) {
                if (own.has(q) || q.max[2] > o.min[2] + tol || (below && q.max[2] <= below.max[2])) continue;
                if (q.min[0] < o.max[0] && q.max[0] > o.min[0] && q.min[1] < o.max[1] && q.max[1] > o.min[1]) below = q;
            }
            // alla quota giusta ma fuori dal suo appoggio (colonna oltre il bordo del basamento)
            let beside = null, away = Infinity;
            for (const q of list) {
                if (own.has(q) || !q.solid || Math.abs(q.max[2] - o.min[2]) > 5 * tol) continue;
                const out = [0, 1].map(k => Math.max(q.min[k] - o.max[k], o.min[k] - q.max[k]));
                const k = out[0] >= out[1] ? 0 : 1;
                if (out[k] >= 0 && out[k] < away) { away = out[k]; beside = { name: q.label, axis: 'xy'[k], aRange: [round(o.min[k]), round(o.max[k])], bRange: [round(q.min[k]), round(q.max[k])] }; }
            }
            const gap = o.min[2] - (below ? below.max[2] : ground), fam = o.src, was = floating.get(fam);
            const item = { type: 'floating', a: o.label, times: (was?.times ?? 0) + 1, bottom: round(o.min[2]), below: below?.label ?? null, gap: round(gap), beside };
            floating.set(fam, was && was.gap >= item.gap ? { ...was, times: item.times } : item);
        }
    }
    const problems = [...[...overlaps.values()].sort((p, q) => q.depth - p.depth), ...floating.values(), ...useless.values()];
    return { problems, complete, objects: list.length };
}
