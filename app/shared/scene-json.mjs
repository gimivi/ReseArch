// app/shared/scene-json.mjs
// "Scene JSON" (2026-11-25): descrizione di una scena 3D in JSON — solidi elementari, rivoluzioni,
// estrusioni, gruppi, ripetizioni e parametri — pensata per essere scritta da un modello linguistico
// (Ollama Chat con "format") o a mano. Documentazione: _doc/arch-scene-json.md.
//
// Questo file è PURO (nessuna libreria): lettura e controllo, espressioni, ripetizioni, curve dei
// profili, mesh di rivoluzione, schema JSON e istruzioni per il modello. Le due uscite partono dallo
// stesso albero: mesh Three.js (TJS_sub_modules/TJS-flow-nodes-scene.mjs) e .3dm (scene-3dm.mjs).
//
// Convenzioni: metri, Z in alto, angoli in gradi. Rotazioni [rx,ry,rz] attorno agli assi fissi,
// prima X, poi Y, poi Z (M = Rz·Ry·Rx). Matrici 4×4 per RIGHE (array di 16).
//
// Sicurezza: il JSON arriva da un modello, quindi non è fidato. Le espressioni hanno un interprete
// proprio (niente eval/Function) e ci sono limiti su ripetizioni, oggetti e punti.

const MAX_LEAVES = 20000;     // oggetti finali, dopo le ripetizioni
const MAX_REPEAT = 2000;      // copie di una ripetizione
const MAX_POINTS = 20000;     // punti di un profilo o vertici di una mesh
const MAX_DEPTH  = 12;        // gruppi annidati
const MAX_ERRORS = 20;
const MAX_PARTS  = 500;       // solidi di una booleana
const BOOLEAN_OPS = ['subtract', 'union', 'intersect'];

export const SCENE_KINDS = ['box', 'cylinder', 'sphere', 'torus', 'lathe', 'extrude', 'sweep', 'boolean', 'line', 'mesh', 'group'];

// ── Espressioni ──────────────────────────────────────────────────────────────
const D2R = Math.PI / 180;
const EXPR_FN = {
    sin: a => Math.sin(a * D2R), cos: a => Math.cos(a * D2R), tan: a => Math.tan(a * D2R),
    asin: a => Math.asin(a) / D2R, acos: a => Math.acos(a) / D2R, atan: a => Math.atan(a) / D2R,
    sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor, ceil: Math.ceil, round: Math.round,
    min: Math.min, max: Math.max, pow: Math.pow,
};
const EXPR_CONST = { pi: Math.PI };

/**
 * Valore di un'espressione aritmetica: numeri, nomi (parametri, i j k), + - * / % ^, parentesi e le
 * funzioni di EXPR_FN (angoli in gradi). Lancia un errore con messaggio chiaro.
 */
export function sceneEval(text, vars = {}) {
    const src = String(text).trim().replace(/^=/, '');
    const re = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)|([A-Za-z_][A-Za-z0-9_]*)|(\*\*|[-+*/%^(),]))/y;
    const tok = [];
    while (re.lastIndex < src.length) {
        const at = re.lastIndex, m = re.exec(src);
        if (!m) throw new Error(`"${src}": unexpected "${src.slice(at).trim().slice(0, 8)}"`);
        tok.push(m[1] != null ? { n: Number(m[1]) } : m[2] != null ? { id: m[2] } : { op: m[3] === '**' ? '^' : m[3] });
        if (tok.length > 500) throw new Error('expression too long');
    }
    if (!tok.length) throw new Error('empty expression');
    let p = 0, depth = 0;
    const isOp = (o) => tok[p]?.op === o;
    const need = (o) => { if (!isOp(o)) throw new Error(`"${src}": missing "${o}"`); p++; };
    const add = () => {
        if (++depth > 60) throw new Error('expression too deep');
        let v = mul();
        while (isOp('+') || isOp('-')) v = tok[p++].op === '+' ? v + mul() : v - mul();
        depth--;
        return v;
    };
    const mul = () => {
        let v = unary();
        while (isOp('*') || isOp('/') || isOp('%')) {
            const o = tok[p++].op, b = unary();
            v = o === '*' ? v * b : o === '/' ? v / b : v % b;
        }
        return v;
    };
    const unary = () => {
        if (++depth > 60) throw new Error('expression too deep');
        let v;
        if (isOp('-')) { p++; v = -unary(); }
        else if (isOp('+')) { p++; v = unary(); }
        else { v = atom(); if (isOp('^')) { p++; v = Math.pow(v, unary()); } }
        depth--;
        return v;
    };
    const atom = () => {
        const t = tok[p];
        if (!t) throw new Error(`"${src}": incomplete expression`);
        if (t.n != null) { p++; return t.n; }
        if (t.id != null) {
            p++;
            if (isOp('(')) {
                if (!Object.hasOwn(EXPR_FN, t.id)) throw new Error(`"${src}": unknown function "${t.id}"`);
                p++;
                const args = [];
                if (!isOp(')')) { args.push(add()); while (isOp(',')) { p++; args.push(add()); } }
                need(')');
                return EXPR_FN[t.id](...args);
            }
            if (Object.hasOwn(vars, t.id)) return vars[t.id];
            if (Object.hasOwn(EXPR_CONST, t.id)) return EXPR_CONST[t.id];
            throw new Error(`"${src}": unknown name "${t.id}" (not in params)`);
        }
        if (t.op === '(') { p++; const v = add(); need(')'); return v; }
        throw new Error(`"${src}": unexpected "${t.op}"`);
    };
    const v = add();
    if (p < tok.length) throw new Error(`"${src}": unexpected "${tok[p].op ?? tok[p].id ?? tok[p].n}"`);
    if (!Number.isFinite(v)) throw new Error(`"${src}": the result is not a finite number`);
    return v;
}

// ── Matrici (16 numeri, per righe) ───────────────────────────────────────────
export const MAT_ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function matMul(a, b) {
    const o = new Array(16).fill(0);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
    return o;
}
export function matApply(m, [x, y, z = 0]) {
    return [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
}
const matT = ([x, y, z]) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const matS = ([x, y, z]) => [x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1];
function matRz(d) { const c = Math.cos(d * D2R), s = Math.sin(d * D2R); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
function matRx(d) { const c = Math.cos(d * D2R), s = Math.sin(d * D2R); return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1]; }
function matRy(d) { const c = Math.cos(d * D2R), s = Math.sin(d * D2R); return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1]; }
function matTRS(pos, rot, scale) {
    let m = matT(pos);
    if (rot[2]) m = matMul(m, matRz(rot[2]));
    if (rot[1]) m = matMul(m, matRy(rot[1]));
    if (rot[0]) m = matMul(m, matRx(rot[0]));
    if (scale.some(s => s !== 1)) m = matMul(m, matS(scale));
    return m;
}

// ── Curve dei profili ────────────────────────────────────────────────────────
const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const samePt = (a, b) => dist(a, b) < 1e-9;

/**
 * Curva che PASSA per i punti (Catmull-Rom centripeta) come tratti di Bézier cubici
 * [[p0,c1,c2,p3], …]: la stessa curva è campionata per la mesh ed esatta nel .3dm.
 */
export function curveBeziers(points, closed = false) {
    const pts = points.slice();
    if (closed && pts.length > 2 && samePt(pts[0], pts[pts.length - 1])) pts.pop();
    const n = pts.length;
    if (n < 2) return [];
    const ext = (a, b) => a.map((v, i) => 2 * v - b[i]);   // punto riflesso, agli estremi di una curva aperta
    const at = (i) => closed ? pts[((i % n) + n) % n] : i < 0 ? ext(pts[0], pts[1]) : i >= n ? ext(pts[n - 1], pts[n - 2]) : pts[i];
    const out = [];
    for (let i = 0; i < (closed ? n : n - 1); i++) {
        const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
        const d1 = Math.sqrt(dist(p0, p1)) || 1e-6, d2 = Math.sqrt(dist(p1, p2)) || 1e-6, d3 = Math.sqrt(dist(p2, p3)) || 1e-6;
        const tan = (a, b, c, da, db) => b.map((_, k) => ((b[k] - a[k]) / da - (c[k] - a[k]) / (da + db) + (c[k] - b[k]) / db));
        const t1 = tan(p0, p1, p2, d1, d2), t2 = tan(p1, p2, p3, d2, d3);
        out.push([p1, p1.map((v, k) => v + t1[k] * d2 / 3), p2.map((v, k) => v - t2[k] * d2 / 3), p2]);
    }
    return out;
}
/** Punti campionati sui tratti di Bézier (n per tratto, estremi compresi una volta sola). */
export function sampleBeziers(beziers, n = 8) {
    const out = [];
    beziers.forEach((b, s) => {
        for (let k = s === 0 ? 0 : 1; k <= n; k++) {
            const t = k / n, u = 1 - t;
            out.push(b[0].map((_, i) => u * u * u * b[0][i] + 3 * u * u * t * b[1][i] + 3 * u * t * t * b[2][i] + t * t * t * b[3][i]));
        }
    });
    return out;
}

// Un profilo (estrusioni e rivoluzioni) è una lista di tratti 2D consecutivi:
//   { t: 'l', p: [a, b] }          segmento
//   { t: 'c', p: [a, m, b], w }    arco di cerchio esatto (conica razionale, al più 90°)
//   { t: 'b', p: [a, c1, c2, b] }  Bézier cubica (profili smooth)
/** Tratti → punti campionati (estremi compresi una volta sola). */
export function samplePath(segs, n = 8) {
    const out = [];
    segs.forEach((s, i) => {
        if (i === 0) out.push(s.p[0]);
        if (s.t === 'l') { out.push(s.p[1]); return; }
        if (s.t === 'b') { out.push(...sampleBeziers([s.p], n).slice(1)); return; }
        for (let k = 1; k <= n; k++) {
            const t = k / n, u = 1 - t, b0 = u * u, b1 = 2 * u * t * s.w, b2 = t * t, d = b0 + b1 + b2;
            out.push([0, 1].map(c => (b0 * s.p[0][c] + b1 * s.p[1][c] + b2 * s.p[2][c]) / d));
        }
    });
    return out;
}
const reversePath = (segs) => segs.slice().reverse().map(s => ({ ...s, p: s.p.slice().reverse() }));
/** Arco di cerchio → coniche di al più 90°. Angoli in gradi; to < from = verso orario. */
function arcSegs(c, r, from, to) {
    const n = Math.max(1, Math.ceil(Math.abs(to - from) / 90 - 1e-9)), step = (to - from) / n, out = [];
    const on = (a, k = 1) => [c[0] + r * k * Math.cos(a * D2R), c[1] + r * k * Math.sin(a * D2R)];
    const w = Math.cos((step / 2) * D2R);
    for (let i = 0; i < n; i++) {
        const a = from + i * step;
        out.push({ t: 'c', p: [on(a), on(a + step / 2, 1 / w), on(a + step)], w });
    }
    return out;
}

/**
 * Mesh di rivoluzione attorno a Z di un profilo (tratti [r,z] dal basso in alto, già orientati):
 * { positions, normals, uvs, indices }. Normali continue lungo le curve, spigoli vivi agli angoli.
 * Con angolo 360 e profilo aperto aggiunge i dischi di chiusura: solido chiuso.
 */
export function latheMesh(g, segments = 48) {
    const full = g.angle >= 360 - 1e-9;
    const pts = samplePath(g.path, 10);
    // facce: elenco di strisce [(r,z) a, (r,z) b, normale a, normale b]
    const strips = [];
    const nrm = (a, b) => { const dr = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dr, dz) || 1; return [dz / l, -dr / l]; };
    const raw = [];
    for (let i = 0; i < pts.length - 1; i++) if (!samePt(pts[i], pts[i + 1])) raw.push([pts[i], pts[i + 1], nrm(pts[i], pts[i + 1])]);
    const mid = (a, b) => { const x = a[0] + b[0], y = a[1] + b[1], l = Math.hypot(x, y); return l > 1e-9 ? [x / l, y / l] : a; };
    const soft = (a, b) => a && b && (g.smooth || a[0] * b[0] + a[1] * b[1] > 0.94);   // piega sotto i 20°: curva
    raw.forEach(([a, b, n], i) => {
        const prev = raw[i - 1]?.[2] ?? (g.closed ? raw[raw.length - 1][2] : null), next = raw[i + 1]?.[2] ?? (g.closed ? raw[0][2] : null);
        strips.push([a, b, soft(prev, n) ? mid(prev, n) : n, soft(n, next) ? mid(n, next) : n]);
    });
    if (full && !g.closed) {
        const a = pts[0], b = pts[pts.length - 1];
        if (a[0] > 1e-9) strips.push([[0, a[1]], a, [0, -1], [0, -1]]);
        if (b[0] > 1e-9) strips.push([b, [0, b[1]], [0, 1], [0, 1]]);
    }
    const seg = Math.max(3, Math.round(segments * (full ? 1 : g.angle / 360)));
    const positions = [], normals = [], uvs = [], indices = [];
    for (const [a, b, na, nb] of strips) {
        const base = positions.length / 3;
        for (let k = 0; k <= seg; k++) {
            const t = (g.angle * D2R * k) / seg, c = full && k === seg ? 1 : Math.cos(t), s = full && k === seg ? 0 : Math.sin(t);
            positions.push(a[0] * c, a[0] * s, a[1], b[0] * c, b[0] * s, b[1]);
            normals.push(na[0] * c, na[0] * s, na[1], nb[0] * c, nb[0] * s, nb[1]);
            uvs.push(k / seg, 0, k / seg, 1);
        }
        for (let k = 0; k < seg; k++) {
            const i = base + k * 2;
            if (a[0] > 1e-9) indices.push(i, i + 2, i + 1);
            if (b[0] > 1e-9) indices.push(i + 2, i + 3, i + 1);
        }
    }
    return { positions, normals, uvs, indices };
}

// ── Sezione lungo un percorso (sweep) ────────────────────────────────────────
// Stazione del percorso: { p, x, y, b, k }: punto, asse a destra e asse in alto della sezione, direzione della
// piega e suo allungamento (giunto a 45° e simili). Un punto [u,v] della sezione va in p + u·x + v·y, allungato
// di k lungo b. corner: true = spigolo.
const v3 = {
    sub: (a, b) => a.map((v, i) => v - b[i]), dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    unit: (a) => { const l = Math.hypot(...a); return l > 1e-12 ? a.map(v => v / l) : null; },
    mix: (a, b, k) => a.map((v, i) => v + k * b[i]),
};
/** Punto della sezione nella stazione. */
export function railPoint(s, [u, v]) {
    const o = [0, 1, 2].map(i => u * s.x[i] + v * s.y[i]);
    const e = s.k ? v3.dot(o, s.b) * s.k : 0;
    return o.map((q, i) => s.p[i] + q + (e ? e * s.b[i] : 0));
}
/** Punti 3D → stazioni; normal = asse in alto fisso (percorso piano) o null. Lancia un errore se il percorso torna indietro. */
function makeRail(pts, closed, normal) {
    const n = pts.length, dirs = [];
    for (let i = 0; i < (closed ? n : n - 1); i++) dirs.push(v3.unit(v3.sub(pts[(i + 1) % n], pts[i])));
    const at = pts.map((p, i) => {
        const a = i > 0 ? dirs[i - 1] : closed ? dirs[n - 1] : dirs[0], b = i < dirs.length ? dirs[i] : a;
        const c = Math.max(-1, Math.min(1, v3.dot(a, b))), half = Math.sqrt((1 + c) / 2);
        if (half < 0.1) throw new Error('the path turns back on itself');
        return { p, t: v3.unit(v3.mix(a, b, 1)), b: v3.unit(v3.sub(b, a)) ?? [0, 0, 0], k: 1 / half - 1, corner: c < 0.966 };   // oltre 15°
    });
    const up = normal ?? (at.every(s => Math.abs(s.t[2]) < 0.98) && dirs.every(d => Math.abs(d[2]) < 0.98) ? [0, 0, 1] : null);
    if (up) for (const s of at) { s.x = v3.unit(v3.cross(s.t, up)); s.y = v3.cross(s.x, s.t); }
    else {   // tratti verticali: la sezione è trasportata lungo il percorso senza ruotare su sé stessa
        const t0 = at[0].t;
        let x = v3.unit(v3.cross(t0, [0, 0, 1])) ?? [1, 0, 0], t = t0;
        const carry = (v, from, to) => {
            const ax = v3.cross(from, to), c = v3.dot(from, to);
            return v3.mix(v3.mix(v.map(q => q * c), v3.cross(ax, v), 1), ax, v3.dot(ax, v) / (1 + c));
        };
        if (Math.abs(v3.dot(x, t0)) > 1e-6) x = v3.unit(v3.mix(x, t0, -v3.dot(x, t0)));
        for (const s of at) { x = v3.unit(carry(x, t, s.t)); t = s.t; s.x = x; s.y = v3.cross(x, t); }
        if (closed) {   // la torsione che resta alla chiusura si distribuisce
            const e = carry(x, t, t0), w = Math.atan2(v3.dot(e, at[0].y), v3.dot(e, at[0].x));
            at.forEach((s, i) => { const a = -w * i / n, c = Math.cos(a), q = Math.sin(a), X = s.x, Y = s.y; s.x = X.map((v, j) => c * v + q * Y[j]); s.y = Y.map((v, j) => c * v - q * X[j]); });
        }
    }
    return at.map(({ p, x, y, b, k, corner }) => ({ p, x, y, b, k, corner: corner && (closed || p !== pts[0] && p !== pts[n - 1]) }));
}
/**
 * Mesh chiusa di uno sweep: { positions, indices } con vertici in comune. triangulate(punti 2D antiorari) → terne
 * di indici, per i due tappi (THREE.ShapeUtils o Manifold).
 */
export function sweepMesh(g, triangulate, n = 8) {
    const ring = samplePath(g.section, n).slice(0, -1), m = ring.length, st = g.rail, positions = [], tri = [];
    for (const s of st) for (const q of ring) positions.push(...railPoint(s, q));
    for (let i = 0; i < (g.closed ? st.length : st.length - 1); i++) {
        const a = i * m, b = ((i + 1) % st.length) * m;
        for (let k = 0; k < m; k++) { const l = (k + 1) % m; tri.push([a + k, a + l, b + l], [a + k, b + l, b + k]); }
    }
    if (!g.closed) for (const [i, j, k] of triangulate(ring)) { const e = (st.length - 1) * m; tri.push([i, k, j], [e + i, e + j, e + k]); }
    // x = destra e y = alto visti nel verso del percorso: x × y punta all'indietro, quindi le facce si girano
    return { positions, indices: tri.flatMap(([a, b, c]) => [a, c, b]) };
}

// ── Colori ───────────────────────────────────────────────────────────────────
let _colorCtx = null;
/** "#rrggbb" da "#rgb", "rrggbb", "#rrggbb" o (nel browser) un nome CSS; null se non è un colore. */
export function sceneColor(c) {
    let s = String(c ?? '').trim().toLowerCase();
    let m = /^#?([0-9a-f]{6})$/.exec(s);
    if (m) return '#' + m[1];
    m = /^#?([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
    if (m) return '#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3];
    if (!s || typeof document === 'undefined') return null;
    try {
        _colorCtx ??= document.createElement('canvas').getContext('2d');
        _colorCtx.fillStyle = '#010203'; _colorCtx.fillStyle = s;
        const v = _colorCtx.fillStyle;
        return v !== '#010203' && /^#[0-9a-f]{6}$/.test(v) ? v : null;
    } catch { return null; }
}

// ── Lettura ──────────────────────────────────────────────────────────────────
/**
 * Scena da un testo o da un oggetto: accetta il JSON anche dentro un blocco ```json, e il messaggio
 * di App Bus non filtrato ({ value, … }). Lancia un errore se non è una scena.
 */
export function sceneParse(input) {
    let v = input;
    if (v && typeof v === 'object' && !Array.isArray(v) && !Array.isArray(v.objects) && v.value != null) v = v.value;
    if (typeof v === 'string') {
        const block = /```(?:json)?\s*([\s\S]*?)```/i.exec(v);
        const s = (block ? block[1] : v).trim();
        if (!s) throw new Error('empty scene');
        try { v = JSON.parse(s); } catch (e) { throw new Error(`the scene is not valid JSON: ${e.message}`); }
    }
    if (!v || typeof v !== 'object' || !Array.isArray(v.objects)) throw new Error('not a scene: an object with an "objects" array is needed');
    return v;
}

/**
 * Controlla ed espande la scena: parametri, espressioni e ripetizioni diventano un albero di nodi
 *   { name, src, base, kind, layer, color, opacity, matrix (locale), geom, children }
 * src = percorso nella scena, base = nome scritto nella scena: uguali per tutte le copie di una ripetizione.
 * Tutti gli errori trovati (al più 20) in un solo Error con .errors = [testi].
 * params: valori che sostituiscono quelli della scena (nomi uguali).
 */
export function sceneExpand(input, params = null) {
    const scene = sceneParse(input);
    const errors = [];
    const err = (path, msg) => { if (errors.length < MAX_ERRORS) errors.push(`${path}: ${msg}`); };

    // parametri: in ordine, ognuno può usare i precedenti; quelli esterni prevalgono
    // un parametro può essere anche un colore "#rrggbb", richiamato per nome nei campi color
    const vars = Object.create(null), colors = Object.create(null);
    const colorOf = (c) => colors[String(c ?? '').trim()] ?? sceneColor(c);
    const own = (scene.params && typeof scene.params === 'object' && !Array.isArray(scene.params)) ? scene.params
        : Array.isArray(scene.params) ? Object.fromEntries(scene.params.filter(p => p && p.name != null).map(p => [p.name, p.value])) : {};
    const over = (params && typeof params === 'object') ? params : {};
    for (const [k, raw] of Object.entries({ ...own, ...Object.fromEntries(Object.entries(over).filter(([k]) => Object.hasOwn(own, k))) })) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) { err(`params.${k}`, 'name not allowed (letters, digits, _)'); continue; }
        const text = typeof raw === 'string' ? raw.trim() : '';
        if (text.startsWith('#') || Object.hasOwn(colors, text)) {
            const hex = colors[text] ?? sceneColor(text);
            if (hex) colors[k] = hex; else err(`params.${k}`, `"${text.slice(0, 40)}" is not a color: write it as "#rrggbb"`);
            continue;
        }
        try { vars[k] = typeof raw === 'number' && Number.isFinite(raw) ? raw : sceneEval(raw, vars); }
        catch (e) { err(`params.${k}`, `${e.message}. A param is a number, an expression with the params before it, or a color "#rrggbb"; other texts are not allowed`); vars[k] = 1; }
    }

    let leaves = 0;
    const BAD = Symbol('bad');
    const num = (v, path, scope) => {
        if (typeof v === 'number' && Number.isFinite(v)) return v;
        if (typeof v === 'string' && v.trim()) { try { return sceneEval(v, scope); } catch (e) { err(path, e.message); return BAD; } }
        err(path, 'a number (or an expression) is needed');
        return BAD;
    };
    const positive = (v, path, scope, zero = false) => {
        const n = num(v, path, scope);
        if (n !== BAD && (zero ? n < 0 : n <= 0)) { err(path, `must be ${zero ? '≥' : '>'} 0 (it is ${n})`); return BAD; }
        return n;
    };
    const vec = (v, path, scope, dim, dflt = null) => {
        if (v == null && dflt) return dflt;
        const a = Array.isArray(v) ? v : (v && typeof v === 'object') ? ['x', 'y', 'z'].slice(0, dim).map(k => v[k]) : null;
        if (!a || a.length < dim) { err(path, `${dim} numbers are needed`); return BAD; }
        const o = a.slice(0, dim).map((x, i) => num(x, `${path}[${i}]`, scope));
        return o.includes(BAD) ? BAD : o;
    };
    const points = (v, path, scope, dim, min) => {
        if (!Array.isArray(v) || v.length < min) { err(path, `at least ${min} points are needed`); return BAD; }
        if (v.length > MAX_POINTS) { err(path, `too many points (${v.length})`); return BAD; }
        const o = v.map((p, i) => vec(p, `${path}[${i}]`, scope, dim));
        return o.includes(BAD) ? BAD : o;
    };
    const dedupe = (a) => a.filter((p, i) => i === 0 || !samePt(p, a[i - 1]));
    const area = (a) => { let s = 0; for (let i = 0; i < a.length; i++) { const p = a[i], q = a[(i + 1) % a.length]; s += p[0] * q[1] - q[0] * p[1]; } return s / 2; };
    /** Profilo: punti [x,y] e archi { arc: [cx,cy], r, from, to } → tratti (BAD se errato). */
    const profile = (v, path, scope, min, smooth, close) => {
        if (!Array.isArray(v) || !v.length) { err(path, 'a list of points is needed'); return BAD; }
        if (v.length > MAX_POINTS) { err(path, `too many points (${v.length})`); return BAD; }
        const arcs = v.some(q => q && typeof q === 'object' && !Array.isArray(q) && q.arc);
        if (!arcs) {
            let a = points(v, path, scope, 2, min);
            if (a === BAD) return BAD;
            a = dedupe(a);
            const ringed = a.length > 3 && samePt(a[0], a[a.length - 1]);
            if (ringed) a.pop();
            if (a.length < min) { err(path, `at least ${min} different points are needed`); return BAD; }
            const shut = close || ringed;
            if (smooth && a.length > 2) return curveBeziers(a, shut).map(p => ({ t: 'b', p }));
            const segs = [];
            for (let i = 0; i < a.length - 1; i++) segs.push({ t: 'l', p: [a[i], a[i + 1]] });
            if (shut) segs.push({ t: 'l', p: [a[a.length - 1], a[0]] });
            return segs;
        }
        const segs = [];
        let first = null, cur = null, bad = false;
        const to = (q) => { if (!first) first = q; if (cur && !samePt(cur, q)) segs.push({ t: 'l', p: [cur, q] }); cur = q; };
        v.forEach((q, i) => {
            const at = `${path}[${i}]`;
            if (!q || typeof q !== 'object' || Array.isArray(q) || !q.arc) {
                const p = vec(q, at, scope, 2);
                if (p === BAD) bad = true; else to(p);
                return;
            }
            const c = vec(q.arc, `${at}.arc`, scope, 2), r = positive(q.r, `${at}.r`, scope), a0 = num(q.from, `${at}.from`, scope), a1 = num(q.to, `${at}.to`, scope);
            if (c === BAD || r === BAD || a0 === BAD || a1 === BAD) { bad = true; return; }
            if (Math.abs(a1 - a0) < 1e-6 || Math.abs(a1 - a0) > 360 + 1e-6) { err(at, 'from and to must differ by at most 360 degrees'); bad = true; return; }
            for (const s of arcSegs(c, r, a0, a1)) { to(s.p[0]); s.p[0] = cur; segs.push(s); cur = s.p[2]; }
        });
        if (bad) return BAD;
        if (close && cur && first && !samePt(cur, first)) segs.push({ t: 'l', p: [cur, first] });
        if (!segs.length) { err(path, 'the profile is empty'); return BAD; }
        return segs;
    };
    const ring = (v, path, scope, ccw, smooth) => {
        const segs = profile(v, path, scope, 3, smooth, true);
        if (segs === BAD) return BAD;
        const s = area(samplePath(segs, 8).slice(0, -1));
        if (Math.abs(s) < 1e-12) { err(path, 'the polygon has no area'); return BAD; }
        return (s > 0) === ccw ? segs : reversePath(segs);
    };

    /** Geometria del nodo (null se errata) e matrice propria da premettere. */
    function geometry(o, kind, path, scope) {
        if (kind === 'box') {
            const size = vec(o.size, `${path}.size`, scope, 3);
            if (size === BAD) return null;
            if (size.some(s => s <= 0)) { err(`${path}.size`, 'the three sizes must be > 0'); return null; }
            return { geom: { kind, size } };
        }
        if (kind === 'cylinder') {   // cilindro, tronco di cono, cono: una rivoluzione
            const r = o.radius ?? o.radiusBottom;
            const r0 = positive(o.radiusBottom ?? r, `${path}.radius`, scope, true), h = positive(o.height, `${path}.height`, scope);
            const r1 = o.radiusTop == null ? r0 : positive(o.radiusTop, `${path}.radiusTop`, scope, true);
            if (r0 === BAD || r1 === BAD || h === BAD) return null;
            if (r0 + r1 <= 0) { err(path, 'both radii are 0'); return null; }
            return { geom: { kind: 'lathe', path: [{ t: 'l', p: [[r0, 0], [r1, h]] }], angle: 360, smooth: false, closed: false } };
        }
        if (kind === 'sphere') {
            const radius = positive(o.radius, `${path}.radius`, scope);
            return radius === BAD ? null : { geom: { kind, radius } };
        }
        if (kind === 'torus') {
            const radius = positive(o.radius, `${path}.radius`, scope), tube = positive(o.tube, `${path}.tube`, scope);
            if (radius === BAD || tube === BAD) return null;
            if (tube >= radius) { err(`${path}.tube`, 'must be smaller than radius'); return null; }
            return { geom: { kind, radius, tube } };
        }
        if (kind === 'lathe') {
            let segs = profile(o.profile, `${path}.profile`, scope, 2, !!o.smooth, false);
            const angle = o.angle == null ? 360 : positive(o.angle, `${path}.angle`, scope);
            if (segs === BAD || angle === BAD) return null;
            // i punti di controllo possono uscire di pochissimo dall'asse: si guardano i punti della curva
            const pts = samplePath(segs, 10);
            if (pts.some(p => p[0] < -1e-6)) { err(`${path}.profile`, 'the radius (first number of each point) must be ≥ 0'); return null; }
            if (pts.every(p => p[0] < 1e-9)) { err(`${path}.profile`, 'the profile lies on the axis'); return null; }
            const a0 = pts[0], a1 = pts[pts.length - 1];
            for (const e of [segs[0].p[0], segs[segs.length - 1].p[segs[segs.length - 1].p.length - 1]]) if (Math.abs(e[0]) < 1e-9) e[0] = 0;
            const closed = pts.length > 3 && samePt(a0, a1);
            // orientamento: dal basso in alto, con l'asse a sinistra (normali verso l'esterno)
            const s = closed ? area(pts.slice(0, -1)) : area([...pts, [0, a1[1]], [0, a0[1]]]);
            if (s < 0) segs = reversePath(segs);
            return { geom: { kind, path: segs, angle: Math.min(360, angle), smooth: !!o.smooth, closed } };
        }
        if (kind === 'extrude') {
            const outer = ring(o.profile, `${path}.profile`, scope, true, !!o.smooth);
            const depth = positive(o.depth ?? o.height, `${path}.depth`, scope);
            const holes = (Array.isArray(o.holes) ? o.holes : []).map((h, i) => ring(h, `${path}.holes[${i}]`, scope, false, !!o.smooth));
            const plane = o.plane ?? 'xy';
            if (!['xy', 'xz', 'yz'].includes(plane)) { err(`${path}.plane`, 'must be xy, xz or yz'); return null; }
            if (outer === BAD || depth === BAD || holes.includes(BAD)) return null;
            // il profilo è costruito in XY ed estruso lungo +Z, poi portato nel suo piano:
            // xz → estrusione verso +Y, yz → verso +X
            const pre = plane === 'xz' ? [1, 0, 0, 0, 0, 0, -1, depth, 0, 1, 0, 0, 0, 0, 0, 1]
                : plane === 'yz' ? [0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1] : null;
            return { geom: { kind, outer, holes, depth }, pre };
        }
        if (kind === 'sweep') {
            // sezione: raggio (tubo) o profilo chiuso [destra, alto], visto nel verso del percorso
            let section;
            if (o.profile == null || (Array.isArray(o.profile) && !o.profile.length)) {
                if (o.radius == null) { err(path, 'the section is missing: give "radius" (round) or "profile"'); return null; }
                const r = positive(o.radius, `${path}.radius`, scope);
                section = r === BAD ? BAD : arcSegs([0, 0], r, 0, 360);
            } else section = ring(o.profile, `${path}.profile`, scope, true, false);
            if (section === BAD) return null;
            if (!Array.isArray(o.path) || !o.path.length) { err(`${path}.path`, 'a list of points is needed'); return null; }
            // percorso: punti [x,y,z], oppure nel piano "plane" punti [a,b] e archi
            const flat = o.path.some(q => q && typeof q === 'object' && !Array.isArray(q) && q.arc) || o.path.every(q => Array.isArray(q) && q.length === 2);
            let pts, normal = null, shut = false;
            if (flat) {
                const plane = o.plane ?? 'xy', put = { xy: ([a, b]) => [a, b, 0], xz: ([a, b]) => [a, 0, b], yz: ([a, b]) => [0, a, b] }[plane];
                if (!put) { err(`${path}.plane`, 'must be xy, xz or yz'); return null; }
                const segs = profile(o.path, `${path}.path`, scope, 2, !!o.smooth, false);
                if (segs === BAD) return null;
                pts = samplePath(segs, 12).map(put);
                normal = { xy: [0, 0, 1], xz: [0, -1, 0], yz: [1, 0, 0] }[plane];
            } else {
                pts = points(o.path, `${path}.path`, scope, 3, 2);
                if (pts === BAD) return null;
                pts = dedupe(pts);
                if (o.smooth && pts.length > 2) pts = sampleBeziers(curveBeziers(pts, samePt(pts[0], pts[pts.length - 1])), 12);
            }
            pts = dedupe(pts);
            if (pts.length > 3 && dist(pts[0], pts[pts.length - 1]) < 1e-6) { shut = true; pts.pop(); }
            if (pts.length < 2) { err(`${path}.path`, 'the points coincide'); return null; }
            let rail;
            try { rail = makeRail(pts, shut, normal); } catch (e) { err(`${path}.path`, e.message); return null; }
            // piega troppo stretta: la sezione tornerebbe indietro, il solido si attraverserebbe
            const out = samplePath(section, 4);
            for (let i = 0; i < (shut ? rail.length : rail.length - 1); i++) {
                const a = rail[i], b = rail[(i + 1) % rail.length], d = v3.sub(b.p, a.p);
                if (out.some(q => v3.dot(v3.sub(railPoint(b, q), railPoint(a, q)), d) < -1e-9)) {
                    err(`${path}.path`, `the bend near [${a.p.map(v => tidy(v.toFixed(2) * 1)).join(', ')}] is too tight for the section: use a smaller section or a wider curve`);
                    return null;
                }
            }
            return { geom: { kind, section, rail, closed: shut } };
        }
        if (kind === 'line') {
            let pts = points(o.points, `${path}.points`, scope, 3, 2);
            if (pts === BAD) return null;
            pts = dedupe(pts);
            if (pts.length < 2) { err(`${path}.points`, 'the points coincide'); return null; }
            return { geom: { kind, points: pts, smooth: !!o.smooth, closed: pts.length > 3 && samePt(pts[0], pts[pts.length - 1]) } };
        }
        if (kind === 'mesh') {
            const vertices = points(o.vertices, `${path}.vertices`, scope, 3, 3);
            if (vertices === BAD) return null;
            if (!Array.isArray(o.faces) || !o.faces.length || o.faces.length > MAX_POINTS) { err(`${path}.faces`, 'a list of faces [a,b,c] or [a,b,c,d] is needed'); return null; }
            const faces = [];
            for (let i = 0; i < o.faces.length; i++) {
                const f = o.faces[i];
                if (!Array.isArray(f) || f.length < 3 || f.length > 4 || f.some(k => !Number.isInteger(k) || k < 0 || k >= vertices.length)) {
                    err(`${path}.faces[${i}]`, `3 or 4 vertex indices from 0 to ${vertices.length - 1} are needed`);
                    return null;
                }
                faces.push(f.slice());
            }
            return { geom: { kind, vertices, faces } };
        }
        return null;
    }

    const IDX = ['i', 'j', 'k'];
    function expandList(list, path, scope, inherited, depth) {
        const out = [];
        list.forEach((o, n) => {
            const p = `${path}[${n}]` + (o && typeof o.name === 'string' ? ` (${o.name.slice(0, 40)})` : '');
            if (!o || typeof o !== 'object' || Array.isArray(o)) { err(p, 'an object is needed'); return; }
            if (!SCENE_KINDS.includes(o.kind)) { err(p, `unknown kind "${o.kind}": ${SCENE_KINDS.join(', ')}`); return; }
            const reps = (o.repeat == null ? [] : Array.isArray(o.repeat) ? o.repeat : [o.repeat]).slice(0, 3);
            const base = String(o.name || o.kind).trim();
            const counts = [];
            for (let r = 0; r < reps.length; r++) {
                const c = num(reps[r]?.count, `${p}.repeat[${r}].count`, scope);
                if (c === BAD) return;
                if (Math.round(c) < 0 || c > MAX_REPEAT) { err(`${p}.repeat[${r}].count`, `from 0 to ${MAX_REPEAT}`); return; }
                counts.push(Math.round(c));
            }
            if (counts.reduce((a, b) => a * b, 1) > MAX_LEAVES) { err(p, 'too many copies'); return; }
            // passo scritto due volte: offset sommato a una position che cresce già con i (errore tipico dei modelli)
            reps.forEach((rep, r) => {
                const id = IDX[r], pos = Array.isArray(o.position) ? o.position : [];
                if (counts[r] < 2 || !Array.isArray(rep.offset)) return;
                pos.slice(0, 3).forEach((v, a) => {
                    if (typeof v !== 'string' || !new RegExp(`\\b${id}\\b`).test(v) || Object.hasOwn(scope, id)) return;
                    try {
                        const at = (k) => sceneEval(v, Object.assign(Object.create(null), scope, { i: 0, j: 0, k: 0, [id]: k }));
                        const [p0, p1, p2] = [at(0), at(1), at(2)], off = typeof rep.offset[a] === 'number' ? rep.offset[a] : sceneEval(rep.offset[a], Object.assign(Object.create(null), scope, { i: 0, j: 0, k: 0 }));
                        if (Math.abs(off) > 1e-9 && Math.abs(p1 - p0) > 1e-9 && Math.abs(p2 - 2 * p1 + p0) < 1e-9) err(`${p}.position[${a}]`, `the step is given twice: "${id}" in position and repeat[${r}].offset[${a}] add up. Keep only one: remove "${id}" from position or set that offset to 0`);
                    } catch { /* espressione errata: la segnala la lettura normale */ }
                });
            });
            const before = errors.length;
            const walk = (r, sc, m, suffix) => {
                if (errors.length > before) return;   // l'errore di una copia si ripeterebbe in tutte
                if (r < reps.length) {
                    for (let k = 0; k < counts[r]; k++) {
                        const s2 = Object.assign(Object.create(null), sc, { [IDX[r]]: k });
                        const off = vec(reps[r].offset, `${p}.repeat[${r}].offset`, s2, 3, [0, 0, 0]);
                        const ang = reps[r].angle == null ? 0 : num(reps[r].angle, `${p}.repeat[${r}].angle`, s2);
                        if (off === BAD || ang === BAD) return;
                        let m2 = m;
                        if (ang) m2 = matMul(m2, matRz(ang * k));
                        if (off.some(Boolean)) m2 = matMul(m2, matT(off.map(x => x * k)));
                        walk(r + 1, s2, m2, `${suffix}_${k + 1}`);
                    }
                    return;
                }
                const pos = vec(o.position, `${p}.position`, sc, 3, [0, 0, 0]);
                const rot = vec(o.rotation ?? o.rotationDeg, `${p}.rotation`, sc, 3, [0, 0, 0]);
                const scl = typeof o.scale === 'number' || typeof o.scale === 'string'
                    ? (() => { const s = num(o.scale, `${p}.scale`, sc); return s === BAD ? BAD : [s, s, s]; })()
                    : vec(o.scale, `${p}.scale`, sc, 3, [1, 1, 1]);
                if (pos === BAD || rot === BAD || scl === BAD) return;
                if (scl.some(s => s <= 0)) { err(`${p}.scale`, 'must be > 0'); return; }
                const opacity = o.opacity == null ? inherited.opacity : num(o.opacity, `${p}.opacity`, sc);
                if (opacity === BAD) return;
                const node = {
                    name: base + suffix,
                    src: p,
                    base,
                    kind: o.kind,
                    layer: String(o.layer ?? inherited.layer ?? '').trim(),
                    color: colorOf(o.color) ?? inherited.color,
                    opacity: Math.min(1, Math.max(0, opacity)),
                    matrix: matMul(m, matTRS(pos, rot, scl)),
                    geom: null,
                    children: null,
                };
                if (o.kind === 'group') {
                    if (depth >= MAX_DEPTH) { err(p, 'too many nested groups'); return; }
                    if (!Array.isArray(o.children)) { err(`${p}.children`, 'a list of objects is needed'); return; }
                    node.children = expandList(o.children, `${p}.children`, sc, node, depth + 1);
                } else if (o.kind === 'boolean') {
                    if (depth >= MAX_DEPTH) { err(p, 'too many nested groups'); return; }
                    if (!BOOLEAN_OPS.includes(o.op)) { err(`${p}.op`, `must be ${BOOLEAN_OPS.join(', ')}`); return; }
                    if (!Array.isArray(o.children) || o.children.length < 2) { err(`${p}.children`, 'at least two objects are needed'); return; }
                    const was = leaves, bad = errors.length;
                    const parts = expandList(o.children, `${p}.children`, sc, node, depth + 1);
                    if (errors.length > bad) return;
                    if (leaves - was > MAX_PARTS) { err(p, `more than ${MAX_PARTS} solids in a boolean`); return; }
                    leaves = was + 1;      // per la scena è un solo oggetto
                    const noSolid = (l) => l.find(q => q.children ? noSolid(q.children) : q.geom.kind === 'line' || q.geom.kind === 'mesh');
                    if (noSolid(parts)) { err(`${p}.children`, 'lines and meshes cannot be used in a boolean'); return; }
                    const base = parts[0]?.src;
                    if (!base?.startsWith(`${p}.children[0]`)) { err(`${p}.children[0]`, 'the first child has no copies'); return; }
                    // solo ciò che conta per la forma: scene uguali danno lo stesso testo (scene-solids.mjs)
                    const slim = (l) => l.map(q => ({ src: q.src, base: q.base, matrix: q.matrix, ...(q.children ? { children: slim(q.children) } : { geom: q.geom }) }));
                    node.geom = { kind: 'boolean', op: o.op, base, parts: slim(parts) };
                } else {
                    if (++leaves > MAX_LEAVES) { if (leaves === MAX_LEAVES + 1) err('scene', `more than ${MAX_LEAVES} objects`); return; }
                    const g = geometry(o, o.kind, p, sc);
                    if (!g) return;
                    node.geom = g.geom;
                    if (g.pre) node.matrix = matMul(node.matrix, g.pre);
                }
                out.push(node);
            };
            walk(0, scope, MAT_ID, '');
        });
        return out;
    }
    const root = { layer: '', color: colorOf(scene.color) ?? '#c8c2b4', opacity: 1 };
    const children = expandList(scene.objects, 'objects', vars, root, 0);
    if (!errors.length && !leaves) errors.push('scene: no objects');
    if (errors.length) {
        const e = new Error(`scene not valid — ${errors.slice(0, 6).join(' · ')}${errors.length > 6 ? ` · and ${errors.length - 6} more` : ''}`);
        e.errors = errors;
        throw e;
    }
    return { name: String(scene.name || 'Scene').trim(), params: { ...vars }, children, count: leaves };
}

// ── Parametri modificabili ───────────────────────────────────────────────────
const paramList = (scene) => Array.isArray(scene.params) ? scene.params.filter(p => p && p.name != null)
    : Object.entries(scene.params && typeof scene.params === 'object' ? scene.params : {}).map(([name, value]) => ({ name, value }));
const plainNumber = (v) => typeof v === 'number' ? v : (typeof v === 'string' && v.trim() ? Number(v) : NaN);
const tidy = (n) => Number(n.toPrecision(12));

/**
 * Cursori dei parametri scritti come numero: [{ name, label, value, min, max, step }]. I parametri
 * ricavati da altri (espressioni) non hanno cursore: seguono. Un intero usato come numero di copie
 * ("count" di una ripetizione) va a passi di 1. I limiti sono proposte, ricavate dal valore.
 */
export function sceneSliders(scene) {
    const counts = new Set();
    const walk = (list) => {
        for (const o of Array.isArray(list) ? list : []) {
            for (const r of o?.repeat == null ? [] : Array.isArray(o.repeat) ? o.repeat : [o.repeat]) {
                if (typeof r?.count === 'string') for (const w of r.count.match(/[A-Za-z_]\w*/g) ?? []) counts.add(w);
            }
            walk(o?.children);
        }
    };
    walk(scene.objects);
    const out = [];
    for (const p of paramList(scene)) {
        const name = String(p.name), v = plainNumber(p.value);
        if (!Number.isFinite(v)) continue;
        let min, max, step;
        if (counts.has(name) && Number.isInteger(v) && v >= 1) { step = 1; min = 1; max = Math.max(2 * v, v + 6); }
        else if (v === 0) { step = 0.01; min = -1; max = 1; }
        else {
            step = 10 ** (Math.floor(Math.log10(Math.abs(v)) + 1e-9) - 2);
            const a = Math.max(1, Math.round(Math.abs(v) * 0.2 / step)) * step, b = Math.round(Math.abs(v) * 2.5 / step) * step;
            [min, max] = v > 0 ? [a, b] : [-b, -a];
        }
        out.push({ name, label: name, value: v, min: tidy(min), max: tidy(max), step: tidy(step) });
    }
    return out;
}

/** Copia della scena con altri valori dei parametri ({ nome: numero }); i nomi non dichiarati si ignorano. */
export function sceneSetParams(scene, values) {
    const val = (name, old) => {
        const n = values && Object.hasOwn(values, name) ? Number(values[name]) : NaN;
        return Number.isFinite(n) ? n : old;
    };
    return { ...scene, params: paramList(scene).map(p => ({ ...p, value: val(String(p.name), p.value) })) };
}

/** JSON leggibile: le parti brevi restano su una riga. */
export function sceneText(v, indent = '') {
    const flat = JSON.stringify(v);
    if (flat == null || !v || typeof v !== 'object' || (indent && flat.length + indent.length <= 100)) return flat ?? 'null';
    const inner = indent + '  ';
    if (Array.isArray(v)) return v.length ? `[\n${v.map(x => inner + sceneText(x, inner)).join(',\n')}\n${indent}]` : '[]';
    const keys = Object.keys(v).filter(k => v[k] !== undefined);
    return keys.length ? `{\n${keys.map(k => `${inner}${JSON.stringify(k)}: ${sceneText(v[k], inner)}`).join(',\n')}\n${indent}}` : '{}';
}

// ── Schema e istruzioni per il modello ───────────────────────────────────────
/**
 * Schema JSON per l'ingresso "format" di Ollama Chat (un livello di gruppi, per tenerlo semplice).
 * Un livello di booleane, fatte di soli solidi. maxItems: senza, ogni tanto il modello allunga un elenco all'infinito (visto con i params).
 */
export function sceneSchema() {
    const N = { anyOf: [{ type: 'number' }, { type: 'string' }] };
    const V = (n) => ({ type: 'array', items: N, minItems: n, maxItems: n });
    const P = (n, min) => ({ type: 'array', items: V(n), minItems: min });
    const T = { type: 'string' }, B = { type: 'boolean' };
    const ARC = { type: 'object', properties: { arc: V(2), r: N, from: N, to: N }, required: ['arc', 'r', 'from', 'to'] };
    const PA = (min) => ({ type: 'array', items: { anyOf: [V(2), ARC] }, minItems: min });   // punti e archi
    const repeat = { type: 'array', maxItems: 2, items: { type: 'object', properties: { count: N, angle: N, offset: V(3) }, required: ['count'] } };
    const SW_PLANE = { type: 'string', enum: ['xy', 'xz', 'yz'] }, SW_PATH = { type: 'array', items: { anyOf: [V(3), V(2), ARC] }, minItems: 1 };
    // ordine dei campi = ordine in cui un modello li scrive: i figli di gruppi e booleane in fondo
    const make = (kind, own, req, last = {}) => ({
        type: 'object',
        properties: { kind: { type: 'string', enum: [kind] }, name: T, ...own, position: V(3), rotation: V(3), color: T, layer: T, repeat, ...last },
        required: ['kind', 'name', ...req, 'position', ...Object.keys(last)],
    });
    const solids = [
        make('box',      { size: V(3) }, ['size']),
        make('cylinder', { radius: N, radiusTop: N, height: N }, ['radius', 'height']),
        make('sphere',   { radius: N }, ['radius']),
        make('torus',    { radius: N, tube: N }, ['radius', 'tube']),
        make('lathe',    { profile: PA(1), smooth: B, angle: N }, ['profile']),
        make('extrude',  { plane: { type: 'string', enum: ['xy', 'xz', 'yz'] }, profile: PA(1), depth: N, holes: { type: 'array', items: PA(1) }, smooth: B }, ['plane', 'profile', 'depth']),
        // due varianti: la sezione è obbligatoria e viene PRIMA del percorso (alcune versioni di Ollama impongono
        // l'ordine dei campi dello schema: un campo saltato non si può più scrivere, 2026-12-21)
        make('sweep',    { radius: N, plane: SW_PLANE, path: SW_PATH, smooth: B }, ['radius', 'path']),
        make('sweep',    { profile: PA(1), plane: SW_PLANE, path: SW_PATH, smooth: B }, ['profile', 'path']),
        make('line',     { points: P(3, 2), smooth: B }, ['points']),
    ];
    const boolean = make('boolean', { op: { type: 'string', enum: BOOLEAN_OPS } }, ['op'], { children: { type: 'array', items: { anyOf: solids.filter(s => s.properties.kind.enum[0] !== 'line') }, minItems: 2, maxItems: 20 } });
    const group = make('group', {}, [], { children: { type: 'array', items: { anyOf: [...solids, boolean] }, minItems: 1, maxItems: 40 } });
    return {
        type: 'object',
        properties: {
            name: T,
            params: { type: 'array', maxItems: 24, items: { type: 'object', properties: { name: T, value: N }, required: ['name', 'value'] } },
            objects: { type: 'array', items: { anyOf: [...solids, boolean, group] }, minItems: 1, maxItems: 80 },
        },
        required: ['name', 'params', 'objects'],
    };
}

/** Istruzioni (messaggio "system") che spiegano il linguaggio al modello. */
export const SCENE_INSTRUCTIONS = `You model 3D scenes. Answer ONLY with the scene as JSON.
Units: metres. Z is up; X is right, Y goes away from the viewer (the front faces -Y). Angles in degrees.
Every number can also be a string with an expression, e.g. "H/2 + 0.1": operators + - * / ^ ( ), functions sin cos tan sqrt abs min max (degrees), the names declared in "params" and, inside a repeat, i (first repeat) and j (second repeat), counting from 0.
params: list of { name, value }, the main measures and the derived heights. A param can use the previous ones. Use params instead of repeating numbers, at most 24: only the ones that matter. A param can also be a color "#rrggbb": then write its name in the color field of the objects.
OBJECTS (kind):
- box: size [x,y,z]. position = centre of the bottom face: x and y are the CENTRE, not a corner.
- cylinder: radius, height; radiusTop for a tapered shaft or a cone (0). position = centre of the bottom face.
- sphere: radius. position = centre.
- torus: radius (to the centre of the tube), tube (radius of the tube), ring lying horizontally. position = centre.
- lathe: solid of revolution around the vertical axis. profile = [[radius, z], ...] from BOTTOM to TOP, z from 0. The profile is the outer silhouette: never end it at radius 0 unless the shape is really pointed or domed. smooth true = the curve passes through the points. position = where the axis meets z = 0 of the profile.
- extrude: closed polygon "profile" in a plane, extruded by "depth". plane xy: points [x,y], extruded upwards. plane xz: points [x,z], a vertical front extruded towards +Y (pediments, arches, walls with openings). plane yz: points [y,z], extruded towards +X. holes = list of polygons cut out. position = origin of the profile.
- sweep: a constant section carried along a path: cornices, skirtings, handrails, pipes, cables, archivolts, ribs. Section: "radius" for a round one, or "profile" = closed polygon [[right, up], ...] seen looking along the path; the section is required and comes BEFORE path, [0,0] = the path. path = points [[x,y,z], ...]; or, with "plane" (xy, xz, yz) like extrude, points [a,b] and arcs, e.g. a moulding around an arch: plane xz, path [{"arc":[0,"zs"],"r":"r","from":180,"to":0}]. smooth true = the path is a curve through its points. Repeat the first point at the end to close it. Corners are mitred. "up" of the section is +Z (for plane xz it is towards the viewer, -Y; for yz it is +X).
- boolean: op "subtract" = the FIRST child minus all the others; "intersect" = only the part common to all; "union" = one solid. children = solids, with positions relative to the boolean; it takes the color of the boolean. The first child exists only inside the boolean: do not draw it again as another object. Use it only when hole, outline or a lathe profile cannot do it: openings in curved walls, niches, flutes, excavations, vaults (cloister vault = intersect of two crossing barrels; groin vault = a block minus both barrels). A solid to subtract must come out of a face of the first child: a niche in the front of a wall of thickness t centred on y 0 is centred on y "-t/2", its front face. If it stays inside, it makes a hidden void; if it ends exactly on a face, move it out by 0.01.
- Profiles and holes can contain circular arcs among the points: {"arc":[cx,cy],"r":radius,"from":deg,"to":deg}; 0° = +first axis, 90° = +second axis; to < from = clockwise. The arc is joined to the previous and next points. A full circle is one arc from 0 to 360. Use arcs for round arches, vaults, niches, and for mouldings (quarter circles) in lathe profiles.
- line: points [[x,y,z], ...].
- group: children with positions relative to the group; use it for something made of parts that repeats (e.g. a column: base, shaft, capital).
COMMON FIELDS: name, position [x,y,z], rotation [rx,ry,rz], color "#rrggbb" (or the name of a color param), layer, repeat.
repeat: list of { count, offset [x,y,z] } for copies in a row (two entries = a grid), or { count, angle } for copies around the vertical axis of the parent: then position must be at the wanted distance from that axis, e.g. 6 stools around a table: position ["R",0,0], repeat [{"count":6,"angle":60}]. Do not list equal objects one by one: use repeat. The step goes EITHER in offset OR in position with i, never in both: they would add up.
One entry can have both angle and offset, in this order: { count, angle, offset }: e.g. spiral steps rising by h each, [{"count":15,"angle":21,"offset":[0,0,"h"]}]. Write the fields of every object in the order of this description.
RULES: the z of a box, cylinder, lathe or xy extrude is its BOTTOM, never its middle: do not add half of its height. Parts that rest on each other must touch exactly: the z of an object is the top of the one below. Stacked steps shrink upwards, each narrower than the one below. Nothing floats, nothing overlaps. Supports stay within what supports them. Check symmetric sizes: centre rows with "-(n-1)/2*step".
An opening in a flat wall is a hole, or part of the outline, of an extrude (a hole touching the ground must be part of the outline); in a curved wall it is a boolean subtract. Never draw an opening as an object.
EXAMPLE of a wall W wide and H high with a round arched opening of width 2*r, springing at zs (plane xz, going around the outline): {"kind":"extrude","name":"wall","plane":"xz","profile":[["-W/2",0],["-r",0],{"arc":[0,"zs"],"r":"r","from":180,"to":0},["r",0],["W/2",0],["W/2","H"],["-W/2","H"]],"depth":"t","position":[0,"-t/2",0]}
Anything with the same section that follows a line (cornice around a volume, handrail, pipe, moulding) is a sweep, never a box, a cylinder or an extrude.
EXAMPLE of a cornice around a W x D volume, sticking out by s, high h, with its top at z H (the path runs on the faces of the volume, not at a distance s: the profile sticks out by itself; counterclockwise seen from above, so the right side is outside): {"kind":"sweep","name":"cornice","profile":[[0,0],["s*0.3",0],{"arc":["s",0],"r":"s*0.7","from":180,"to":90},["s","h"],[0,"h"]],"path":[["-W/2","-D/2",0],["W/2","-D/2",0],["W/2","D/2",0],["-W/2","D/2",0],["-W/2","-D/2",0]],"position":[0,0,"H-h"]}
EXAMPLE of a handrail along n steps (riser a, tread p, going up towards +Y) on posts hp high: {"kind":"cylinder","name":"post","radius":0.015,"height":"hp-1.15*r","position":["x","p/2","a"],"repeat":[{"count":"n","offset":[0,"p","a"]}]}, {"kind":"sweep","name":"handrail","radius":"r","path":[["x","p/2","a+hp"],["x","p/2+(n-1)*p","n*a+hp"]],"position":[0,0,0]}
EXAMPLE of a wall (W x t x H) with an apsidal niche of radius r in its front, from height z0 to the half dome springing at z0+hn: {"kind":"boolean","name":"wall","op":"subtract","position":[0,0,0],"children":[{"kind":"box","name":"body","size":["W","t","H"],"position":[0,0,0]},{"kind":"cylinder","name":"niche","radius":"r","height":"hn","position":[0,"-t/2","z0"]},{"kind":"sphere","name":"dome","radius":"r","position":[0,"-t/2","z0+hn"]}]}
EXAMPLE of a groin vault on a square of side L, in a block high H, on 4 pillars high hp and wide q (L/2-q = radius of the barrels, H > L/2-q): {"kind":"boolean","name":"vault","op":"subtract","position":[0,0,"hp"],"children":[{"kind":"box","name":"block","size":["L","L","H"],"position":[0,0,0]},{"kind":"cylinder","name":"barrel_y","radius":"L/2-q","height":"L+0.2","position":[0,"L/2+0.1",0],"rotation":[90,0,0]},{"kind":"cylinder","name":"barrel_x","radius":"L/2-q","height":"L+0.2","position":["-L/2-0.1",0,0],"rotation":[0,90,0]}]}, {"kind":"box","name":"pillar","size":["q","q","hp"],"position":["-(L-q)/2","-(L-q)/2",0],"repeat":[{"count":2,"offset":["L-q",0,0]},{"count":2,"offset":[0,"L-q",0]}]}
EXAMPLE of a semicircular wall (radius R, thickness t) with 5 arched windows: {"kind":"boolean","name":"apse","op":"subtract","position":[0,0,0],"children":[{"kind":"lathe","name":"wall","profile":[["R-t",0],["R",0],["R","H"],["R-t","H"],["R-t",0]],"angle":180,"position":[0,0,0]},{"kind":"extrude","name":"window","plane":"yz","profile":[["-w/2",0],["w/2",0],["w/2","hw"],{"arc":[0,"hw"],"r":"w/2","from":0,"to":180},["-w/2",0]],"depth":"t+0.4","position":["(R-t-0.2)*cos(30+30*i)","(R-t-0.2)*sin(30+30*i)","sill"],"rotation":[0,0,"30+30*i"],"repeat":[{"count":5}]}]}
EXAMPLE of a row of 4 columns: {"kind":"group","name":"column","position":["-1.5*step",0,"z0"],"repeat":[{"count":4,"offset":["step",0,0]}],"children":[{"kind":"cylinder","name":"shaft","radius":"D/2","radiusTop":"D*0.4","height":"H-hcap","position":[0,0,0]},{"kind":"lathe","name":"echinus","profile":[["D*0.4",0],["D*0.52","hcap*0.3"],["D*0.6","hcap*0.5"]],"smooth":true,"position":[0,0,"H-hcap"]},{"kind":"box","name":"abacus","size":["D*1.2","D*1.2","hcap*0.5"],"position":[0,0,"H-hcap*0.5"]}]}`;
