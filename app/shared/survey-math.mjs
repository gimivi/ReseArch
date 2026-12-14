// app/shared/survey-math.mjs — calcoli topografici per i "teodoliti virtuali" (2026-12-08)
//
// Convenzioni:
//   - mondo: X = Est, Y = Nord, Z = Alto (metri o unità del rilievo);
//   - stazione (panorama): az = azimut orario dallo 0° del panorama, ze = angolo zenitale (0 = zenit,
//     90 = orizzonte), come nelle letture di PSG. Direzione locale d = (sin ze·sin az, sin ze·cos az, cos ze);
//   - orientamento della stazione: R (3×3, row-major) porta le direzioni locali nel mondo: D = R·d.
//     Panorama in bolla: R = rotazione attorno a Z con heading = azimut geografico dello 0° del panorama.
// Algebra 3×3, Kabsch e punto più vicino a più rette: stessi algoritmi di TJS/Align/SphereToCloud
// (TJS-flow-nodes.mjs), copiati qui per l'uso generale senza three.js.

const DEG = Math.PI / 180;

function _m3mul(A, B) {
    const C = new Array(9).fill(0);
    for (let i = 0; i < 3; i++)
        for (let k = 0; k < 3; k++) {
            if (A[i*3+k] === 0) continue;
            for (let j = 0; j < 3; j++) C[i*3+j] += A[i*3+k] * B[k*3+j];
        }
    return C;
}

/** Trasposta 3×3 (row-major) */
function _m3T(A) {
    return [A[0],A[3],A[6], A[1],A[4],A[7], A[2],A[5],A[8]];
}

/** Determinante 3×3 (row-major) */
function _m3det(A) {
    return A[0]*(A[4]*A[8]-A[5]*A[7]) - A[1]*(A[3]*A[8]-A[5]*A[6]) + A[2]*(A[3]*A[7]-A[4]*A[6]);
}

/**
 * Risolve il sistema lineare 3×3  A·x = b
 * con eliminazione gaussiana e pivot parziale.
 * Restituisce [x0, x1, x2].
 */
function _solve3(A, b) {
    const M = [
        [A[0], A[1], A[2], b[0]],
        [A[3], A[4], A[5], b[1]],
        [A[6], A[7], A[8], b[2]],
    ];
    for (let c = 0; c < 3; c++) {
        let mp = c;
        for (let r = c+1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[mp][c])) mp = r;
        [M[c], M[mp]] = [M[mp], M[c]];
        for (let r = c+1; r < 3; r++) {
            if (Math.abs(M[c][c]) < 1e-14) continue;
            const f = M[r][c] / M[c][c];
            for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
        }
    }
    const x = [0, 0, 0];
    for (let i = 2; i >= 0; i--) {
        if (Math.abs(M[i][i]) < 1e-14) continue;
        x[i] = M[i][3] / M[i][i];
        for (let k = i-1; k >= 0; k--) M[k][3] -= M[k][i] * x[i];
    }
    return x;
}

/**
 * Decomposizione spettrale di una matrice simmetrica 3×3 (row-major)
 * tramite iterazioni di Jacobi.
 * Restituisce { V, eigs } dove V ha gli autovettori come colonne (row-major)
 * ed eigs è l'array dei relativi autovalori.
 */
function _symeig3(A) {
    let a = [...A];
    let V = [1,0,0, 0,1,0, 0,0,1];  // accumulatore di rotazioni
    for (let iter = 0; iter < 60; iter++) {
        // Trova l'elemento fuori diagonale di valore massimo
        let p = 0, q = 1, mx = Math.abs(a[1]);
        if (Math.abs(a[2]) > mx) { mx = Math.abs(a[2]); p = 0; q = 2; }
        if (Math.abs(a[5]) > mx) { mx = Math.abs(a[5]); p = 1; q = 2; }
        if (mx < 1e-14) break;
        // Rotazione di Jacobi
        const apq = a[p*3+q], app = a[p*3+p], aqq = a[q*3+q];
        const tau = (aqq - app) / (2 * apq);
        const t   = (tau >= 0 ? 1 : -1) / (Math.abs(tau) + Math.sqrt(1 + tau*tau));
        const c   = 1 / Math.sqrt(1 + t*t), s = t * c;
        // Aggiorna a
        const na = [...a];
        na[p*3+p] = app - t*apq;  na[q*3+q] = aqq + t*apq;
        na[p*3+q] = na[q*3+p] = 0;
        for (let r = 0; r < 3; r++) {
            if (r === p || r === q) continue;
            na[r*3+p] = na[p*3+r] = c*a[r*3+p] - s*a[r*3+q];
            na[r*3+q] = na[q*3+r] = s*a[r*3+p] + c*a[r*3+q];
        }
        a = na;
        // Aggiorna V
        for (let r = 0; r < 3; r++) {
            const vp = V[r*3+p], vq = V[r*3+q];
            V[r*3+p] = c*vp - s*vq;
            V[r*3+q] = s*vp + c*vq;
        }
    }
    return { V, eigs: [a[0], a[4], a[8]] };
}

/**
 * Algoritmo di Kabsch: trova la rotazione R che minimizza Σ|dst_i − R·src_i|²
 * tramite SVD della matrice di cross-covarianza H = Σ src_i · dst_iᵀ.
 * src, dst: array di [x,y,z] normalizzati.
 * Restituisce R come matrice 3×3 row-major.
 */
function _kabsch(src, dst) {
    // H = Σ src·dst^T  (3×3 row-major)
    const H = new Array(9).fill(0);
    for (let i = 0; i < src.length; i++) {
        const s = src[i], d = dst[i];
        for (let r = 0; r < 3; r++)
            for (let c = 0; c < 3; c++) H[r*3+c] += s[r] * d[c];
    }
    // SVD via eigen-decomposizione di HᵀH = V·S²·Vᵀ
    const HtH = _m3mul(_m3T(H), H);
    const { V, eigs } = _symeig3(HtH);
    // Ordina le colonne di V per autovalore decrescente
    const ord = [0,1,2].sort((a,b) => eigs[b] - eigs[a]);
    const Vs  = new Array(9);
    for (let j = 0; j < 3; j++) for (let r = 0; r < 3; r++) Vs[r*3+j] = V[r*3+ord[j]];
    // U_j = H·V_j / σ_j  (σ_j = sqrt(autovalore))
    const S = ord.map(i => Math.sqrt(Math.max(0, eigs[i])));
    const U = new Array(9).fill(0);
    for (let j = 0; j < 3; j++) {
        if (S[j] < 1e-10) continue;
        for (let i = 0; i < 3; i++) {
            let sum = 0;
            for (let k = 0; k < 3; k++) sum += H[i*3+k] * Vs[k*3+j];
            U[i*3+j] = sum / S[j];
        }
    }
    // R = V·Uᵀ
    let R = _m3mul(Vs, _m3T(U));
    // Correzione riflessione: se det(R)<0 cambia segno all'ultima colonna di V
    if (_m3det(R) < 0) {
        for (let r = 0; r < 3; r++) Vs[r*3+2] *= -1;
        R = _m3mul(Vs, _m3T(U));
    }
    return R;
}

/**
 * Trova il punto C più vicino a N rette {P_i, direzione r_i}.
 * Risolve il sistema lineare [Σ(I−rᵢrᵢᵀ)]·C = [Σ(I−rᵢrᵢᵀ)·Pᵢ].
 * Ps: array di [x,y,z];  Rs: array di [x,y,z] normalizzati.
 */
function _closestToLines(Ps, Rs) {
    const A = new Array(9).fill(0), b = [0, 0, 0];
    for (let i = 0; i < Ps.length; i++) {
        const r = Rs[i], p = Ps[i];
        // Proiettore Πᵢ = I − r·rᵀ  (row-major 3×3)
        const Pi = [
            1-r[0]*r[0], -r[0]*r[1], -r[0]*r[2],
           -r[1]*r[0],  1-r[1]*r[1], -r[1]*r[2],
           -r[2]*r[0],  -r[2]*r[1],  1-r[2]*r[2],
        ];
        for (let j = 0; j < 9; j++) A[j] += Pi[j];
        for (let j = 0; j < 3; j++) {
            let s = 0;
            for (let k = 0; k < 3; k++) s += Pi[j*3+k] * p[k];
            b[j] += s;
        }
    }
    return _solve3(A, b);
}

// ── API ──────────────────────────────────────────────────────────────────────

/** Direzione locale (unitaria) da azimut e zenit in gradi. */
export function dirFromAzZe(az, ze) {
  const a = Number(az) * DEG, z = Number(ze) * DEG;
  return [Math.sin(z) * Math.sin(a), Math.sin(z) * Math.cos(a), Math.cos(z)];
}

/** Azimut (0–360) e zenit di una direzione [x, y, z]. */
export function azZeFromDir(d) {
  const L = Math.hypot(d[0], d[1], d[2]) || 1;
  return { az: ((Math.atan2(d[0], d[1]) / DEG) % 360 + 360) % 360, ze: Math.acos(Math.max(-1, Math.min(1, d[2] / L))) / DEG };
}

const mv = (R, d) => [R[0] * d[0] + R[1] * d[1] + R[2] * d[2], R[3] * d[0] + R[4] * d[1] + R[5] * d[2], R[6] * d[0] + R[7] * d[1] + R[8] * d[2]];
const unit = (v) => { const L = Math.hypot(v[0], v[1], v[2]); return L > 1e-12 ? [v[0] / L, v[1] / L, v[2] / L] : [0, 0, 1]; };

/** Heading (azimut geografico dello 0° del panorama), inclinazione e sua direzione, da R. */
export function stationAngles(R) {
  const y = mv(R, [0, 1, 0]), z = mv(R, [0, 0, 1]);
  return {
    heading: ((Math.atan2(y[0], y[1]) / DEG) % 360 + 360) % 360,
    tilt: Math.acos(Math.max(-1, Math.min(1, z[2]))) / DEG,
    tiltDir: ((Math.atan2(z[0], z[1]) / DEG) % 360 + 360) % 360,
  };
}

/** Accoppia punti noti e osservazioni per nome (maiuscole/spazi non contano). */
function pairByName(known, obs) {
  const key = (s) => String(s ?? "").trim().toLowerCase();
  const K = new Map((known || []).map((p) => [key(p.name), p]));
  const out = [];
  for (const o of obs || []) {
    const k = K.get(key(o.name));
    if (!k || ![k.x, k.y, k.z, o.az, o.ze].every((v) => Number.isFinite(Number(v)))) continue;
    out.push({ name: o.name, P: [Number(k.x), Number(k.y), Number(k.z)], d: dirFromAzZe(o.az, o.ze) });
  }
  return out;
}

function solveFrom(pairs, C0, maxIter) {
  let C = C0.slice(), R = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const Ds = pairs.map((p) => p.d), Ps = pairs.map((p) => p.P);
  for (let it = 0; it < maxIter; it++) {
    const Qs = Ps.map((p) => unit([p[0] - C[0], p[1] - C[1], p[2] - C[2]]));
    R = _kabsch(Ds, Qs);
    const newC = _closestToLines(Ps, Ds.map((d) => mv(R, d)));
    if (!newC || !newC.every(Number.isFinite)) return null;
    const diff = Math.hypot(newC[0] - C[0], newC[1] - C[1], newC[2] - C[2]);
    C = newC;
    if (diff < 1e-9) break;
  }
  const res = pairs.map((p) => {
    const want = unit([p.P[0] - C[0], p.P[1] - C[1], p.P[2] - C[2]]), got = mv(R, p.d);
    const ang = Math.acos(Math.max(-1, Math.min(1, want[0] * got[0] + want[1] * got[1] + want[2] * got[2]))) / DEG;
    const dist = Math.hypot(p.P[0] - C[0], p.P[1] - C[1], p.P[2] - C[2]);
    return { name: p.name, deg: ang, offset: dist * Math.sin(ang * DEG) };   // scarto angolare e laterale (unità del rilievo)
  });
  const rms = Math.sqrt(res.reduce((s, r) => s + r.deg * r.deg, 0) / res.length);
  return { C, R, res, rms };
}

/**
 * Resezione 3D (intersezione all'indietro): posizione e orientamento della stazione da punti noti
 * [{name, x, y, z}] e osservazioni [{name, az, ze}] accoppiate per nome. Almeno 3 punti (con 3 la
 * soluzione è esatta; con 5–6 si vedono gli scarti). Iterazione alternata Kabsch / punto più vicino
 * alle rette, da più punti di partenza; vince lo scarto minore.
 * Restituisce { x, y, z, R, heading, tilt, tiltDir, residuals: [{name, deg, offset}], rms, used } o null.
 */
export function resection3D(known, obs, { maxIter = 60 } = {}) {
  const pairs = pairByName(known, obs);
  if (pairs.length < 3) return null;
  const n = pairs.length;
  const c = [0, 1, 2].map((i) => pairs.reduce((s, p) => s + p.P[i], 0) / n);
  const span = Math.max(...[0, 1, 2].map((i) => Math.max(...pairs.map((p) => p.P[i])) - Math.min(...pairs.map((p) => p.P[i])))) || 1;
  const starts = [c];
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    starts.push([c[0] + dx * span, c[1] + dy * span, c[2]]);
  }
  let best = null;
  for (const s of starts) {
    const r = solveFrom(pairs, s, maxIter);
    if (r && Number.isFinite(r.rms) && (!best || r.rms < best.rms)) best = r;
  }
  if (!best) return null;
  return { x: best.C[0], y: best.C[1], z: best.C[2], R: best.R, ...stationAngles(best.R), residuals: best.res, rms: best.rms, used: n };
}

/**
 * Intersezione in avanti: punti osservati da due o più stazioni orientate.
 * sets = [{ station: {x, y, z, R}, observations: [{name, az, ze}] }, …]
 * Per ogni nome visto da almeno 2 stazioni: punto più vicino ai raggi, con la distanza di ciascun
 * raggio dal punto (scarto) e l'angolo fra i raggi (geometria: sotto ~10° l'intersezione è debole).
 * Restituisce [{ name, x, y, z, rays, rms, max, angle }].
 */
export function intersect(sets) {
  const key = (s) => String(s ?? "").trim().toLowerCase();
  const byName = new Map();
  for (const set of sets || []) {
    const S = set?.station;
    if (!S || !Array.isArray(S.R) || ![S.x, S.y, S.z].every((v) => Number.isFinite(Number(v)))) continue;
    for (const o of set.observations || []) {
      if (!Number.isFinite(Number(o.az)) || !Number.isFinite(Number(o.ze))) continue;
      const k = key(o.name);
      if (!byName.has(k)) byName.set(k, { name: o.name, rays: [] });
      byName.get(k).rays.push({ P: [Number(S.x), Number(S.y), Number(S.z)], D: unit(mv(S.R, dirFromAzZe(o.az, o.ze))) });
    }
  }
  const out = [];
  for (const { name, rays } of byName.values()) {
    if (rays.length < 2) continue;
    const X = _closestToLines(rays.map((r) => r.P), rays.map((r) => r.D));
    if (!X || !X.every(Number.isFinite)) continue;
    const dists = rays.map((r) => {
      const v = [X[0] - r.P[0], X[1] - r.P[1], X[2] - r.P[2]];
      const t = v[0] * r.D[0] + v[1] * r.D[1] + v[2] * r.D[2];
      return Math.hypot(v[0] - t * r.D[0], v[1] - t * r.D[1], v[2] - t * r.D[2]);
    });
    let angle = 180;
    for (let i = 0; i < rays.length; i++) for (let j = i + 1; j < rays.length; j++) {
      const c = rays[i].D[0] * rays[j].D[0] + rays[i].D[1] * rays[j].D[1] + rays[i].D[2] * rays[j].D[2];
      const a = Math.acos(Math.max(-1, Math.min(1, c))) / DEG;
      angle = Math.min(angle, Math.min(a, 180 - a));
    }
    out.push({ name, x: X[0], y: X[1], z: X[2], rays: rays.length,
      rms: Math.sqrt(dists.reduce((s, d) => s + d * d, 0) / dists.length), max: Math.max(...dists), angle });
  }
  return out;
}

/** Punti noti da testo: righe "nome, x, y, z" (separatori , ; tab o spazi; # = commento) o JSON. */
export function parseKnownPoints(text) {
  const s = String(text ?? "").trim();
  if (!s) return [];
  if (s.startsWith("[")) {
    const a = JSON.parse(s);
    return a.map((p) => ({ name: String(p.name ?? p.id ?? ""), x: Number(p.x), y: Number(p.y), z: Number(p.z ?? 0) }))
      .filter((p) => p.name && [p.x, p.y, p.z].every(Number.isFinite));
  }
  const out = [];
  for (const line of s.split(/\r?\n/)) {
    const l = line.replace(/#.*/, "").trim();
    if (!l) continue;
    const f = l.split(/[;,\t]|\s+/).map((x) => x.trim()).filter(Boolean);
    if (f.length < 3) continue;
    const [name, x, y, z] = [f[0], Number(f[1]), Number(f[2]), Number(f[3] ?? 0)];
    if ([x, y, z].every(Number.isFinite)) out.push({ name, x, y, z });   // le righe d'intestazione non sono numeri: scartate
  }
  return out;
}
