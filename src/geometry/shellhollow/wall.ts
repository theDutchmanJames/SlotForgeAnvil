// Shell, step 4: the wall in two parts.
//  1. The bulk, from a field on a fine grid. Every face within reach counts:
//     a point is in the wall if it lies behind some face (straight behind it,
//     or behind the edge or corner it shares with its neighbours) from eps to
//     the wall, and never if it lies straight in front of a face (air), except
//     in a gap narrower than the wall between two parts (welded: filled). At an
//     open edge a face's wall stops on the plane through the edge square to the
//     face. The grid surface is never in front of eps under the skin.
//  2. The outside, from a thin exact layer: a prism under each kept face only
//     `layer` deep, tapered to nothing at a corner where a neighbour folds back
//     sharper than square, the gap under each valley edge filled, and at an
//     edge seated on another part (a wing post under the blade) a short step on
//     into that part.
// The two are joined in one union. Nothing reaches further out than the skin.
import type { Manifold } from 'manifold-3d';
import { progress } from '../progress.ts';
import { nearestPoint, rayCasterFacing } from '../rays.ts';
import { distanceTo, isoSurface, rasterise, solids, toSolid } from '../shellwall.ts';
import type { Mesh, Vec3 } from '../types.ts';

type V3 = number[];
const sub = (a: V3, b: V3) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const hk = (x: number, y: number, z: number) => x + ',' + y + ',' + z;
const angleAt = (A: V3, B: V3, C: V3) => {
  const e1 = sub(B, A),
    e2 = sub(C, A);
  return Math.acos(Math.max(-1, Math.min(1, dot(e1, e2) / (Math.hypot(...e1) * Math.hypot(...e2) || 1))));
};

interface SkinFace {
  f: number;
  /** Its corners (distinct positions). */
  c: number[];
  /** Inwards. */
  n: V3;
  panel: number;
  /** Per corner, the way in and how deep the layer goes there. */
  dir: V3[];
  d: number[];
}

function skinOf(mesh: Mesh, keep: ArrayLike<number>, side: Int8Array) {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const vid = new Map<string, number>(),
    id = new Int32Array(P.length / 3),
    VP: V3[] = [];
  for (let v = 0; v < id.length; v++) {
    const k = `${P[v * 3]},${P[v * 3 + 1]},${P[v * 3 + 2]}`;
    let x = vid.get(k);
    if (x === undefined) {
      vid.set(k, (x = vid.size));
      VP.push([P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
    }
    id[v] = x;
  }
  const faces: SkinFace[] = [],
    twice = new Set<string>();
  for (let f = 0; f < F; f++) {
    if (!keep[f] || !side[f]) continue;
    const c = [id[I[f * 3]], id[I[f * 3 + 1]], id[I[f * 3 + 2]]];
    if (c[0] === c[1] || c[1] === c[2] || c[0] === c[2]) continue;
    // a sheet drawn twice (the same face both ways round): one is enough
    const key = c
      .slice()
      .sort((x, y) => x - y)
      .join(',');
    if (twice.has(key)) continue;
    twice.add(key);
    const [A, B, C] = c.map((v) => VP[v]);
    const nn = cross(sub(B, A), sub(C, A)),
      l = Math.hypot(...nn);
    if (l < 1e-9) continue;
    faces.push({ f, c, n: nn.map((x) => (-x / l) * side[f]), panel: 0, dir: [], d: [] }); // n: inwards
  }
  const ek = (a: number, b: number) => (a < b ? a + ',' + b : b + ',' + a);
  const edges = new Map<string, number[]>();
  faces.forEach((q, g) => {
    for (let k = 0; k < 3; k++) {
      const e = ek(q.c[k], q.c[(k + 1) % 3]);
      let l = edges.get(e);
      if (!l) edges.set(e, (l = []));
      l.push(g);
    }
  });
  return { VP, faces, edges, ek };
}

// nearest point on a triangle (into out), and where on it: 0 inside, 1..3 an edge (ab, bc, ca), 4..6 a corner (a, b, c)
function closest(p: V3, A: V3, B: V3, C: V3, out: V3): number {
  const ab = sub(B, A),
    ac = sub(C, A),
    ap = sub(p, A);
  const d1 = dot(ab, ap),
    d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) {
    out[0] = A[0];
    out[1] = A[1];
    out[2] = A[2];
    return 4;
  }
  const bp = sub(p, B),
    d3 = dot(ab, bp),
    d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) {
    out[0] = B[0];
    out[1] = B[1];
    out[2] = B[2];
    return 5;
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    for (let k = 0; k < 3; k++) out[k] = A[k] + v * ab[k];
    return 1;
  }
  const cq = sub(p, C),
    d5 = dot(ab, cq),
    d6 = dot(ac, cq);
  if (d6 >= 0 && d5 <= d6) {
    out[0] = C[0];
    out[1] = C[1];
    out[2] = C[2];
    return 6;
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w2 = d2 / (d2 - d6);
    for (let k = 0; k < 3; k++) out[k] = A[k] + w2 * ac[k];
    return 3;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w2 = (d4 - d3) / (d4 - d3 + (d5 - d6));
    for (let k = 0; k < 3; k++) out[k] = B[k] + w2 * (C[k] - B[k]);
    return 2;
  }
  const den = 1 / (va + vb + vc),
    v = vb * den,
    w2 = vc * den;
  for (let k = 0; k < 3; k++) out[k] = A[k] + ab[k] * v + ac[k] * w2;
  return 0;
}

// the same as closest(), on a flat array of corners (T at offset t: ax ay az bx by bz cx cy cz), no allocations
function closestFlat(px: number, py: number, pz: number, T: Float64Array, t: number, out: Float64Array): number {
  const ax = T[t],
    ay = T[t + 1],
    az = T[t + 2],
    abx = T[t + 3] - ax,
    aby = T[t + 4] - ay,
    abz = T[t + 5] - az,
    acx = T[t + 6] - ax,
    acy = T[t + 7] - ay,
    acz = T[t + 8] - az;
  const apx = px - ax,
    apy = py - ay,
    apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz,
    d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    out[0] = ax;
    out[1] = ay;
    out[2] = az;
    return 4;
  }
  const bpx = px - T[t + 3],
    bpy = py - T[t + 4],
    bpz = pz - T[t + 5];
  const d3 = abx * bpx + aby * bpy + abz * bpz,
    d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    out[0] = T[t + 3];
    out[1] = T[t + 4];
    out[2] = T[t + 5];
    return 5;
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    out[0] = ax + v * abx;
    out[1] = ay + v * aby;
    out[2] = az + v * abz;
    return 1;
  }
  const cpx = px - T[t + 6],
    cpy = py - T[t + 7],
    cpz = pz - T[t + 8];
  const d5 = abx * cpx + aby * cpy + abz * cpz,
    d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    out[0] = T[t + 6];
    out[1] = T[t + 7];
    out[2] = T[t + 8];
    return 6;
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w2 = d2 / (d2 - d6);
    out[0] = ax + w2 * acx;
    out[1] = ay + w2 * acy;
    out[2] = az + w2 * acz;
    return 3;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w2 = (d4 - d3) / (d4 - d3 + (d5 - d6));
    out[0] = T[t + 3] + w2 * (T[t + 6] - T[t + 3]);
    out[1] = T[t + 4] + w2 * (T[t + 7] - T[t + 4]);
    out[2] = T[t + 5] + w2 * (T[t + 8] - T[t + 5]);
    return 2;
  }
  const den = 1 / (va + vb + vc),
    v = vb * den,
    w2 = vc * den;
  out[0] = ax + abx * v + acx * w2;
  out[1] = ay + aby * v + acy * w2;
  out[2] = az + abz * v + acz * w2;
  return 0;
}

/** An open edge of the kept skin: the wall stops on the plane through it square to its face. */
interface OpenEdge {
  a: number;
  c: number;
  A: V3;
  u: V3;
  len: number;
  /** Outwards from the face, in its plane, square to the edge. */
  m: V3;
  n: V3;
  key: string;
  face: number;
  panel: number;
  reflex: boolean[];
}
interface FaceData {
  A: V3;
  B: V3;
  C: V3;
  n: V3;
  open: boolean[];
  openV: boolean[];
  en: V3[];
  vn: V3[];
  panel: number;
}

export interface WallOptions {
  wall: number;
  /** The grid cell, mm. */
  h: number;
  layer?: number;
  tol?: number;
  eps?: number;
  seatStep?: number;
  /** Solid parts of the stock thinner than T stay solid; allowed: the faces whose parts may. */
  thin?: { T: number; allowed: Uint8Array } | null;
  /** Blocks cut out of the finished solid (the arches). */
  cut?: Manifold[] | null;
}

// A piece of the layer: a block kept as its corner points until its batch is joined, or a solid.
type Piece = number[][] | Manifold;

export function buildWall(mesh: Mesh, keep: ArrayLike<number>, side: Int8Array, { wall, h, layer = 0.2, tol = 0.04, eps = 0.12, seatStep = 0.1, thin: thinOpt = null, cut: cutBlocks = null }: WallOptions): { solid: Manifold; sections: number } {
  const w = solids();
  let zGround = Infinity;
  for (let i = 2; i < mesh.positions.length; i += 3) zGround = Math.min(zGround, mesh.positions[i]);
  const { VP, faces, edges, ek } = skinOf(mesh, keep, side);
  const pos = Float32Array.from(VP.flat()),
    idx = Uint32Array.from(faces.flatMap((q) => q.c));
  const cast = rayCasterFacing(pos, idx);
  const near = nearestPoint(pos, idx);
  const fIndex = new Map(faces.map((q, i) => [q.c.join(','), i]));
  // panels: faces joined by shared edges
  const comp = Int32Array.from(faces.keys());
  const find = (x: number) => {
    while (comp[x] !== x) x = comp[x] = comp[comp[x]];
    return x;
  };
  for (const list of edges.values())
    for (let i = 1; i < list.length; i++) {
      const a = find(list[0]),
        b = find(list[i]);
      if (a !== b) comp[a] = b;
    }
  for (let g = 0; g < faces.length; g++) faces[g].panel = find(g);
  // ---- the edges with one face: an opening (cut square), a seam (another face carries on), or seated (past it lies inside another part)
  const open: OpenEdge[] = [],
    seated: OpenEdge[] = [];
  for (const [e, list] of edges) {
    if (list.length !== 1) continue;
    const q = faces[list[0]],
      [a, c] = e.split(',').map(Number);
    const A = VP[a],
      C = VP[c],
      dir = sub(C, A),
      len = Math.hypot(...dir);
    if (len < 1e-9) continue;
    const u = dir.map((x) => x / len);
    let m = cross(u, q.n);
    const third = q.c.find((v) => v !== a && v !== c)!;
    if (dot(m, sub(VP[third], A)) > 0) m = m.map((x) => -x);
    const E: OpenEdge = { a, c, A, u, len, m, n: q.n, key: e, face: list[0], panel: q.panel, reflex: [] };
    const nudge = Math.min(0.02, len * 0.2);
    const onSeam = [0.25, 0.5, 0.75].every((t) => {
      const r = near(
        A.map((x, k) => x + u[k] * len * t + m[k] * nudge),
        nudge,
      );
      return r && r.d < nudge * 0.5;
    });
    if (onSeam) continue;
    // seated: just past the edge, and a step further, we are behind another part's face (inside it)
    const inside = (t: number, s: number) => {
      const p = A.map((x, k) => x + u[k] * len * t + m[k] * s + q.n[k] * 0.01);
      const r = near(p, 0.5);
      if (!r) return false;
      const fi = fIndex.get(r.tri.join(','));
      if (fi === undefined || faces[fi].panel === q.panel) return false;
      return dot(sub(p, r.at), faces[fi].n) > 0;
    };
    if ([0.25, 0.5, 0.75].every((t) => inside(t, 0.03) && inside(t, seatStep))) {
      seated.push(E);
      continue;
    }
    open.push(E);
  }
  const isOpenE = new Set(open.map((e) => e.key));
  const openV = new Set(open.flatMap((e) => [e.a, e.c]));
  // ---- 2. the exact layer
  const vFaces = new Map<number, number[]>();
  faces.forEach((q, g) =>
    q.c.forEach((v) => {
      let l = vFaces.get(v);
      if (!l) vFaces.set(v, (l = []));
      l.push(g);
    }),
  );
  // at each corner, the faces' ways in added by angle: a way in that is behind every face there
  // (the bulk below uses the same sums for its corners)
  const vN = new Map<number, V3>();
  for (const q of faces)
    for (let k = 0; k < 3; k++) {
      const v = q.c[k],
        ang = angleAt(VP[v], VP[q.c[(k + 1) % 3]], VP[q.c[(k + 2) % 3]]);
      let t = vN.get(v);
      if (!t) vN.set(v, (t = [0, 0, 0]));
      for (let c = 0; c < 3; c++) t[c] += q.n[c] * ang;
    }
  for (const q of faces) {
    q.dir = [];
    q.d = q.c.map((v, k) => {
      // straight in, unless a neighbour folds back sharper than square: then along the corner's own way in
      let mm = 1;
      for (const g of vFaces.get(v)!) mm = Math.min(mm, dot(q.n, faces[g].n));
      let dir = q.n;
      if (mm < -1e-6) {
        const t = vN.get(v)!,
          l = Math.hypot(...t);
        const pn = l > 1e-9 ? t.map((x) => x / l) : null;
        const worst = pn ? Math.min(...vFaces.get(v)!.map((g) => dot(pn, faces[g].n))) : -1;
        if (worst < 0.05 || !pn) {
          q.dir[k] = q.n;
          return 0;
        }
        dir = pn;
      }
      q.dir[k] = dir;
      const o = VP[v].map((x, c) => x + dir[c] * 1e-4);
      let travelled = 0;
      for (let tries = 0; tries < 4; tries++) {
        const r = cast(
          o.map((x, c) => x + dir[c] * travelled),
          dir,
        );
        if (!r || travelled + r.t > layer) return layer;
        const hit = faces[r.f];
        if (dot(hit.n, dir) < 0 && !hit.c.includes(v) && travelled + r.t > 1e-3) return travelled + r.t;
        travelled += r.t + 1e-4;
      }
      return layer;
    });
  }
  const off = (v: number, q: SkinFace, k: number) => {
    const r = VP[v].map((x, a) => x + q.dir[k][a] * q.d[k]);
    r[2] = Math.max(r[2], zGround);
    return r;
  };
  // a block is kept as its corner points only and made just before its batch is joined:
  // holding every block at once runs past the geometry library's 4 GB on big models
  const hulls: number[][][] = [];
  const makeHull = (pts: number[][]): Manifold | null => {
    try {
      const m = w.Manifold.hull(pts as Vec3[]);
      if (m.isEmpty() || m.volume() < 1e-10) {
        m.delete();
        return null;
      }
      return m;
    } catch {
      return null; // flat
    }
  };
  const real = (list: Piece[]): Manifold[] => {
    const out: Manifold[] = [];
    for (const x of list) {
      const m = Array.isArray(x) ? makeHull(x) : x;
      if (m) out.push(m);
    }
    return out;
  };
  // the layer: a prism under each face
  for (const q of faces) hulls.push([...q.c.map((v) => VP[v]), ...q.c.map((v, k) => off(v, q, k))]);
  // the gap under each valley edge
  for (const [e, list] of edges) {
    if (list.length !== 2) continue;
    const [g1, g2] = list,
      q1 = faces[g1],
      q2 = faces[g2];
    const [a, b] = e.split(',').map(Number);
    const third = q2.c.find((v) => v !== a && v !== b)!;
    if (dot(sub(VP[third], VP[a]), q1.n) >= -1e-6) continue; // not a valley
    if (dot(q1.n, q2.n) > 0.99999) continue;
    const pts = [VP[a], VP[b]];
    for (const q of [q1, q2]) for (const v of [a, b]) pts.push(off(v, q, q.c.indexOf(v)));
    hulls.push(pts);
  }
  // a short step on into the part an edge is seated on
  for (const E of seated) {
    const q = faces[E.face];
    const quad = [VP[E.a], VP[E.c], off(E.a, q, q.c.indexOf(E.a)), off(E.c, q, q.c.indexOf(E.c))];
    hulls.push([...quad, ...quad.map((p) => p.map((x, k) => x + E.m[k] * seatStep))]);
  }
  // ---- 1. the bulk
  progress(0.02, 'wall field');
  const bmin = [Infinity, Infinity, Infinity],
    bmax = [-Infinity, -Infinity, -Infinity];
  for (const p of VP)
    for (let k = 0; k < 3; k++) {
      bmin[k] = Math.min(bmin[k], p[k]);
      bmax[k] = Math.max(bmax[k], p[k]);
    }
  const pd = Math.ceil(wall / h) + 4;
  const o = bmin.map((v) => v - pd * h) as Vec3;
  const n = [0, 1, 2].map((k) => Math.ceil((bmax[k] - bmin[k]) / h) + 2 * pd);
  const [nx, ny, nz] = n,
    sxy = nx * ny,
    N = sxy * nz;
  const skinCells = new Uint8Array(N);
  rasterise({ positions: pos, indices: idx }, null, o, h, n, skinCells);
  const dS = distanceTo((g) => skinCells[g] === 1, n);
  // each end of an open edge: does the opening turn into the material there (a reflex corner)?
  const ends = new Map<number, number[]>();
  open.forEach((e, i) => {
    for (const v of [e.a, e.c]) {
      let l = ends.get(v);
      if (!l) ends.set(v, (l = []));
      l.push(i);
    }
  });
  for (const e of open) {
    e.reflex = [e.a, e.c].map((v) => {
      const other = (ends.get(v) ?? []).map((i) => open[i]).find((x) => x !== e);
      if (!other) return false;
      const far = other.a === v ? other.c : other.a;
      return dot(sub(VP[far], VP[v]), e.m) > 1e-9;
    });
  }
  const R = wall + 3 * h,
    range = 3 * h;
  // the open edges into buckets
  const HS = R,
    hash = new Map<string, number[]>();
  open.forEach((e, i) => {
    const steps = Math.max(1, Math.ceil(e.len / (HS * 0.5)));
    const seen = new Set<string>();
    for (let t = 0; t <= steps; t++) {
      const p = e.A.map((x, k) => x + (e.u[k] * e.len * t) / steps);
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
          for (let dz = -1; dz <= 1; dz++) {
            const key = hk(Math.floor(p[0] / HS) + dx, Math.floor(p[1] / HS) + dy, Math.floor(p[2] / HS) + dz);
            if (seen.has(key)) continue;
            seen.add(key);
            let l = hash.get(key);
            if (!l) hash.set(key, (l = []));
            l.push(i);
          }
    }
  });
  // edge e's cut at p: signed distance in from its plane (positive: the material's side) and the nearest point on the edge, or null
  const cutOf = (e: OpenEdge, p: V3) => {
    const ap = sub(p, e.A),
      along = dot(ap, e.u);
    if (along < 0 && e.reflex[0]) return null;
    if (along > e.len && e.reflex[1]) return null;
    const s = Math.max(0, Math.min(e.len, along));
    const q = e.A.map((x, k) => x + e.u[k] * s),
      pq = sub(p, q);
    const depth = dot(pq, e.n);
    if (depth < -range || depth > wall + range) return null;
    const lat = dot(pq, e.m);
    if (along >= 0 && along <= e.len) return { c: -lat, q };
    const inPlane = pq.map((x, k) => x - depth * e.n[k]);
    return { c: lat > 0 ? -Math.hypot(...inPlane) : -lat, q };
  };
  // the way in at each shared edge (the faces' own ways in, added) and corner (vN, by angle)
  const eN = new Map<string, V3>();
  for (const [e, list] of edges) {
    const t = [0, 0, 0];
    for (const g of list) for (let c = 0; c < 3; c++) t[c] += faces[g].n[c];
    eN.set(e, t);
  }
  const FD: FaceData[] = faces.map((q) => {
    const [A, B, C] = q.c.map((v) => VP[v]);
    const ke = [ek(q.c[0], q.c[1]), ek(q.c[1], q.c[2]), ek(q.c[2], q.c[0])];
    return { A, B, C, n: q.n, open: ke.map((k) => isOpenE.has(k)), openV: q.c.map((v) => openV.has(v)), en: ke.map((k) => eN.get(k)!), vn: q.c.map((v) => vN.get(v)!), panel: q.panel };
  });
  const TF = new Float64Array(FD.length * 9);
  FD.forEach((t, g) => TF.set([...t.A, ...t.B, ...t.C], g * 9));
  const BS = R,
    buckets = new Map<number, number[]>();
  const nk = (x: number, y: number, z: number) => ((x + 4096) * 8192 + (y + 4096)) * 8192 + (z + 4096);
  FD.forEach((t, g) => {
    const lo = [0, 1, 2].map((k) => Math.floor((Math.min(t.A[k], t.B[k], t.C[k]) - R) / BS));
    const hi = [0, 1, 2].map((k) => Math.floor((Math.max(t.A[k], t.B[k], t.C[k]) + R) / BS));
    for (let x = lo[0]; x <= hi[0]; x++)
      for (let y = lo[1]; y <= hi[1]; y++)
        for (let z = lo[2]; z <= hi[2]; z++) {
          const key = nk(x, y, z);
          let l = buckets.get(key);
          if (!l) buckets.set(key, (l = []));
          l.push(g);
        }
  });
  const band = wall / h + 3;
  const field = new Float32Array(N).fill(-3);
  const cutIn = 0.06; // the bulk's cut a hair inside the layer's (the grid surface is simplified by tol)
  const cp = new Float64Array(3);
  const NP = faces.length,
    seen = new Int32Array(NP),
    bestD = new Float64Array(NP),
    bestF = new Int32Array(NP),
    bestW = new Int8Array(NP),
    bestP = new Float64Array(NP * 3),
    used: number[] = [];
  let stamp = 0;
  const tick = Math.max(1, Math.floor(nz / 20));
  for (let g = 0; g < N; g++) {
    if (g % sxy === 0 && (g / sxy) % tick === 0) progress(0.02 + (0.3 * g) / N, 'wall field');
    if (dS[g] > band) continue;
    const i = g % nx,
      j = ((g - i) / nx) % ny,
      k = Math.floor(g / sxy);
    const p = [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
    const list = buckets.get(nk(Math.floor(p[0] / BS), Math.floor(p[1] / BS), Math.floor(p[2] / BS)));
    if (!list) continue;
    // the cuts near here
    const el = hash.get(hk(Math.floor(p[0] / HS), Math.floor(p[1] / HS), Math.floor(p[2] / HS)));
    const cuts: [number, number, V3][] = [];
    if (el)
      for (const ei of el) {
        const r = cutOf(open[ei], p);
        if (r) cuts.push([open[ei].panel, r.c - cutIn, r.q]);
      }
    // per panel, its nearest point (the sign there is right: the panel is one surface)
    stamp++;
    let dmin = Infinity;
    used.length = 0;
    for (const fi of list) {
      const where = closestFlat(p[0], p[1], p[2], TF, fi * 9, cp);
      const ex = p[0] - cp[0],
        ey = p[1] - cp[1],
        ez = p[2] - cp[2],
        d = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (d > R) continue;
      const pn = FD[fi].panel;
      if (seen[pn] !== stamp) {
        seen[pn] = stamp;
        bestD[pn] = Infinity;
        used.push(pn);
      }
      if (d < bestD[pn]) {
        bestD[pn] = d;
        bestF[pn] = fi;
        bestW[pn] = where;
        bestP[pn * 3] = cp[0];
        bestP[pn * 3 + 1] = cp[1];
        bestP[pn * 3 + 2] = cp[2];
      }
      if (d < dmin) dmin = d;
    }
    let Bv = -Infinity;
    const behind: [V3, number, V3][] = [],
      front: [V3, number][] = [];
    for (const pn of used) {
      const fi = bestF[pn],
        t = FD[fi],
        where = bestW[pn],
        d = bestD[pn];
      const at = [bestP[pn * 3], bestP[pn * 3 + 1], bestP[pn * 3 + 2]],
        pc = sub(p, at);
      let nn = t.n,
        onOpen = false;
      if (where >= 1 && where <= 3) {
        onOpen = t.open[where - 1];
        if (!onOpen) nn = t.en[where - 1];
      } else if (where >= 4) {
        onOpen = t.openV[where - 4];
        if (!onOpen) nn = t.vn[where - 4];
      }
      if (onOpen && dot(pc, t.n) < 0.999 * d) continue; // past an opening: the cut decides
      const dt = dot(pc, nn);
      if (dt > 0) {
        let slab = Math.min(d - eps, wall - d);
        for (const [cpn, c, q] of cuts) if (cpn === pn && c < slab && Math.hypot(at[0] - q[0], at[1] - q[1], at[2] - q[2]) < range + h) slab = c;
        if (slab > Bv) Bv = slab;
        behind.push([at, d, nn]);
      } else front.push([at, d]);
    }
    if (dmin === Infinity) continue;
    // air in front of a face counts, unless that face stands outside a skin we are behind (a spoiler over the
    // deck), or we are in a gap between a skin's back and that face (filled to the wall's depth); a gap
    // narrower than the wall between two faces' fronts is filled too
    let Cv = Infinity,
      Gv = -Infinity;
    for (const [bt, dB] of front) {
      let counts = true;
      for (const [aa, , nA] of behind) {
        const inA = dot(sub(bt, aa), nA) > 0; // the face lies on A's inside
        const sameSide = dot(sub(aa, p), sub(bt, p)) > 0; // A's skin and the face on the same side of us
        if (!inA || !sameSide) {
          counts = false;
          break;
        }
      }
      if (counts && -dB < Cv) Cv = -dB;
      for (const [ct, dC] of front) if (ct !== bt && dot(sub(bt, p), sub(ct, p)) < 0) Gv = Math.max(Gv, (wall - dB - dC) / 2);
    }
    let val = Math.max(Math.min(Bv, Cv), Gv);
    if (!(val > -3 * h)) val = -3 * h;
    field[g] = Math.max(-3, Math.min(3, val / h));
  }
  // solid parts of the stock thinner than thinOpt.T (pillars, sills, the shell itself) stay solid, as in the stock
  if (thinOpt) {
    progress(0.32, 'thin parts');
    const SP = mesh.positions,
      SI = mesh.indices,
      SF = SI.length / 3;
    // inside the stock: what a fill from outside cannot reach past the stock's surface (an open skin lets
    // it in everywhere: then nothing is inside); next to the surface, the side of the nearest face decides
    const surf = new Uint8Array(N);
    rasterise(mesh, null, o, h, n, surf);
    const wallC = new Uint8Array(N); // the surface, a cell thicker each way (no gaps for the fill to slip through)
    const six = [
      [0, 0, 0],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 1, 0],
      [0, -1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    for (let g = 0; g < N; g++)
      if (surf[g]) {
        const i = g % nx,
          j = ((g - i) / nx) % ny,
          k = Math.floor(g / sxy);
        for (const [di, dj, dk] of six) {
          const ii = i + di,
            jj = j + dj,
            kk = k + dk;
          if (ii >= 0 && jj >= 0 && kk >= 0 && ii < nx && jj < ny && kk < nz) wallC[(kk * ny + jj) * nx + ii] = 1;
        }
      }
    const reached = new Uint8Array(N),
      queue = new Int32Array(N);
    let qh = 0,
      qt = 0;
    for (let g = 0; g < N; g++) {
      const i = g % nx,
        j = ((g - i) / nx) % ny,
        k = Math.floor(g / sxy);
      if ((i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) && !wallC[g]) {
        reached[g] = 1;
        queue[qt++] = g;
      }
    }
    const nb6 = (g: number) => {
      const i = g % nx,
        j = ((g - i) / nx) % ny,
        k = Math.floor(g / sxy);
      return [i > 0 ? g - 1 : -1, i < nx - 1 ? g + 1 : -1, j > 0 ? g - nx : -1, j < ny - 1 ? g + nx : -1, k > 0 ? g - sxy : -1, k < nz - 1 ? g + sxy : -1];
    };
    while (qh < qt) {
      const g = queue[qh++];
      for (const r of nb6(g))
        if (r >= 0 && !reached[r] && !wallC[r]) {
          reached[r] = 1;
          queue[qt++] = r;
        }
    }
    // the stock's own way out at its edges and corners (it is wound outside out)
    const sN = (f: number): [V3, V3, V3, V3] => {
      const A = [SP[SI[f * 3] * 3], SP[SI[f * 3] * 3 + 1], SP[SI[f * 3] * 3 + 2]],
        B = [SP[SI[f * 3 + 1] * 3], SP[SI[f * 3 + 1] * 3 + 1], SP[SI[f * 3 + 1] * 3 + 2]],
        C = [SP[SI[f * 3 + 2] * 3], SP[SI[f * 3 + 2] * 3 + 1], SP[SI[f * 3 + 2] * 3 + 2]];
      return [A, B, C, cross(sub(B, A), sub(C, A))];
    };
    const svN = new Map<number, V3>(),
      seN = new Map<string, V3>();
    for (let f = 0; f < SF; f++) {
      const [A, B, C, nn] = sN(f),
        l = Math.hypot(...nn);
      if (l < 1e-12) continue;
      const u = nn.map((x) => x / l),
        Vs = [A, B, C];
      for (let k = 0; k < 3; k++) {
        const v = SI[f * 3 + k],
          ang = angleAt(Vs[k], Vs[(k + 1) % 3], Vs[(k + 2) % 3]);
        let t = svN.get(v);
        if (!t) svN.set(v, (t = [0, 0, 0]));
        for (let c = 0; c < 3; c++) t[c] += u[c] * ang;
        const w2 = SI[f * 3 + ((k + 1) % 3)],
          key = v < w2 ? v + ',' + w2 : w2 + ',' + v;
        let te = seN.get(key);
        if (!te) seN.set(key, (te = [0, 0, 0]));
        for (let c = 0; c < 3; c++) te[c] += u[c];
      }
    }
    const nearAll = nearestPoint(SP, SI);
    const triF = new Map<string, number>();
    for (let f = 0; f < SF; f++) triF.set(SI[f * 3] + ',' + SI[f * 3 + 1] + ',' + SI[f * 3 + 2], f);
    const inside = new Uint8Array(N),
      cq = [0, 0, 0];
    for (let g = 0; g < N; g++) {
      if (reached[g]) continue;
      if (!wallC[g]) {
        inside[g] = 1;
        continue;
      }
      const i = g % nx,
        j = ((g - i) / nx) % ny,
        k = Math.floor(g / sxy),
        q = [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
      const r = nearAll(q, 3 * h);
      if (!r) continue;
      const f = triF.get(r.tri.join(','))!,
        [A, B, C, fn] = sN(f),
        where = closest(q, A, B, C, cq);
      let nn: V3 | undefined = fn;
      if (where >= 1 && where <= 3) {
        const v = SI[f * 3 + where - 1],
          w2 = SI[f * 3 + (where % 3)];
        nn = seN.get(v < w2 ? v + ',' + w2 : w2 + ',' + v);
      } else if (where >= 4) nn = svN.get(SI[f * 3 + where - 4]);
      if (nn && dot(sub(q, cq), nn) < 0) inside[g] = 2; // inside by its face: kept only if joined to a real inside
    }
    {
      let h2 = 0,
        t2 = 0;
      for (let g = 0; g < N; g++) if (inside[g] === 1) queue[t2++] = g;
      while (h2 < t2) {
        const g = queue[h2++];
        for (const r of nb6(g))
          if (r >= 0 && inside[r] === 2) {
            inside[r] = 1;
            queue[t2++] = r;
          }
      }
      for (let g = 0; g < N; g++) if (inside[g] === 2) inside[g] = 0;
    }
    const Din = distanceTo((g) => !inside[g], n);
    const half = thinOpt.T / 2 / h;
    const Dseed = distanceTo((g) => !!inside[g] && Din[g] > half, n);
    const Dout = distanceTo((g) => inside[g] === 1, n);
    for (let g = 0; g < N; g++) {
      if (Din[g] > half + 3 || Dout[g] > 2 || (!inside[g] && field[g] > 0)) continue;
      const i = g % nx,
        j = ((g - i) / nx) % ny,
        k = Math.floor(g / sxy);
      const p = [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
      const r = nearAll(p, 3 * h + thinOpt.T);
      if (!r) continue;
      const f = triF.get(r.tri.join(','));
      if (f === undefined || !thinOpt.allowed[f]) continue;
      const sd = inside[g] ? r.d : -r.d;
      if (!inside[g] && r.d > 3 * h) continue;
      const v = Math.min(sd - eps, Dseed[g] * h - thinOpt.T / 2);
      const fv = Math.max(-3, Math.min(3, v / h));
      if (fv > field[g]) field[g] = fv;
    }
    // where a part stays solid, its own hidden faces get the exact layer too (the stock's inside, exactly)
    progress(0.4, 'thin parts');
    const sel: number[] = [],
      selDep = new Map<number, number>(),
      selN = new Map<number, V3>();
    const cellOf = (q: V3) => {
      const i = Math.floor((q[0] - o[0]) / h),
        j = Math.floor((q[1] - o[1]) / h),
        k = Math.floor((q[2] - o[2]) / h);
      return i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? -1 : (k * ny + j) * nx + i;
    };
    for (let f = 0; f < SF; f++) {
      if (keep[f] || !thinOpt.allowed[f]) continue;
      const Vs = [0, 1, 2].map((t) => [SP[SI[f * 3 + t] * 3], SP[SI[f * 3 + t] * 3 + 1], SP[SI[f * 3 + t] * 3 + 2]]);
      const nn = cross(sub(Vs[1], Vs[0]), sub(Vs[2], Vs[0])),
        l = Math.hypot(...nn);
      if (l < 1e-9) continue;
      const nin = nn.map((x) => -x / l); // the stock is wound outside out
      const c = [0, 1, 2].map((t) => (Vs[0][t] + Vs[1][t] + Vs[2][t]) / 3);
      const g = cellOf(c.map((x, t) => x + nin[t] * 0.3));
      if (g < 0 || !inside[g] || Dseed[g] * h <= thinOpt.T / 2) continue;
      const dep = Math.min(layer, 0.45 * Din[g] * h);
      if (dep < 0.02) continue;
      sel.push(f);
      selDep.set(f, dep);
      selN.set(f, nin);
    }
    // a prism per face, taken group by group (faces joined by clean edges), the last group first
    {
      const par = new Map(sel.map((f) => [f, f]));
      const fnd = (x: number) => {
        while (par.get(x) !== x) {
          par.set(x, par.get(par.get(x)!)!);
          x = par.get(x)!;
        }
        return x;
      };
      const eF = new Map<string, [number, number, number][]>();
      for (const f of sel)
        for (let k = 0; k < 3; k++) {
          const a = SI[f * 3 + k],
            b = SI[f * 3 + ((k + 1) % 3)],
            key = a < b ? a + ',' + b : b + ',' + a;
          let l = eF.get(key);
          if (!l) eF.set(key, (l = []));
          l.push([f, a, b]);
        }
      for (const l of eF.values())
        if (l.length === 2 && l[0][1] === l[1][2] && l[0][2] === l[1][1]) {
          const x = fnd(l[0][0]),
            y = fnd(l[1][0]);
          if (x !== y) par.set(x, y);
        }
      const groups = new Map<number, number[]>();
      for (const f of sel) {
        const r = fnd(f);
        let l = groups.get(r);
        if (!l) groups.set(r, (l = []));
        l.push(f);
      }
      const innerWork = [...groups.values()];
      while (innerWork.length) {
        for (const f of innerWork.pop()!) {
          const Vs = [0, 1, 2].map((t) => [SP[SI[f * 3 + t] * 3], SP[SI[f * 3 + t] * 3 + 1], SP[SI[f * 3 + t] * 3 + 2]]),
            nin = selN.get(f)!,
            dep = selDep.get(f)!;
          hulls.push([
            ...Vs,
            ...Vs.map((p) => {
              const r = p.map((x, t) => x + nin[t] * dep);
              r[2] = Math.max(r[2], zGround);
              return r;
            }),
          ]);
        }
      }
    }
    // gaps between stacked layers of the skin (a copy of the skin just under the outer one): a cell not
    // solid and shut off from the outside air, in front of a kept skin that has another kept skin less
    // than a wall in front of it, seen the same way, is solid, kept eps under that cover. (A groove, or
    // the gap under a spoiler, has a skin facing the other way across it: it stays open.)
    {
      const kIdx: number[] = [],
        kIds: number[] = [];
      for (let f = 0; f < SF; f++)
        if (keep[f] && side[f]) {
          kIds.push(f);
          kIdx.push(SI[f * 3], SI[f * 3 + 1], SI[f * 3 + 2]);
        }
      const nearK = nearestPoint(SP, kIdx),
        castK = rayCasterFacing(SP, Uint32Array.from(kIdx));
      const seenN = (f: number) => {
        const nn = sN(f)[3],
          l = Math.hypot(...nn);
        return l ? nn.map((x) => (x / l) * side[f]) : null;
      };
      for (let g = 0; g < N; g++) {
        if (field[g] > 0 || reached[g]) continue;
        const i = g % nx,
          j = ((g - i) / nx) % ny,
          k = Math.floor(g / sxy),
          q = [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
        const r = nearK(q, wall);
        if (!r) continue;
        const f = triF.get(r.tri.join(','));
        if (f === undefined) continue;
        const nf = seenN(f);
        if (!nf) continue;
        const front = dot(sub(q, r.at), nf);
        if (front < -1e-6) continue;
        const hit = castK(
          r.at.map((x, c) => x + nf[c] * 1e-3),
          nf,
        );
        if (!hit || hit.t >= wall) continue;
        const n2 = seenN(kIds[hit.f]);
        if (!n2 || dot(n2, nf) <= 0.5) continue;
        const under = hit.t - front;
        if (under < eps) continue;
        const v = Math.min(3, (under - eps) / h);
        if (v > field[g]) field[g] = v;
      }
    }
  }
  // nothing below the stock's lowest point: the body stands on the ground
  for (let g = 0; g < N; g++) {
    const k = Math.floor(g / sxy),
      z = o[2] + (k + 0.5) * h;
    const v = (z - zGround) / h;
    if (v < field[g]) field[g] = Math.max(-3, v);
  }
  progress(0.5, 'inner wall');
  const iso = isoSurface(field, n, o, h);
  // the inside smoothed (Taubin: no shrinking); only what lies deeper than 'deep' behind the skin moves, fully from twice that
  const deep = 0.3,
    rounds = 12;
  {
    const IP = iso.positions,
      II = iso.indices,
      NV = IP.length / 3;
    const wgt = new Float32Array(NV);
    for (let v = 0; v < NV; v++) {
      const r = near([IP[v * 3], IP[v * 3 + 1], IP[v * 3 + 2]], 2 * deep);
      wgt[v] = !r ? 1 : Math.max(0, Math.min(1, (r.d - deep) / deep));
    }
    // neighbours as flat lists (each edge once per side)
    const deg = new Int32Array(NV + 1);
    const ekeys = new Set<number>();
    const pairs: number[] = [];
    for (let f = 0; f < II.length / 3; f++)
      for (let k = 0; k < 3; k++) {
        const a = II[f * 3 + k],
          c = II[f * 3 + ((k + 1) % 3)],
          key = a < c ? a * NV + c : c * NV + a;
        if (ekeys.has(key)) continue;
        ekeys.add(key);
        pairs.push(a, c);
        deg[a + 1]++;
        deg[c + 1]++;
      }
    for (let v = 0; v < NV; v++) deg[v + 1] += deg[v];
    const adj = new Int32Array(deg[NV]),
      fill = deg.slice(0, NV);
    for (let e = 0; e < pairs.length; e += 2) {
      adj[fill[pairs[e]]++] = pairs[e + 1];
      adj[fill[pairs[e + 1]]++] = pairs[e];
    }
    const tmp = new Float32Array(IP.length);
    for (let it = 0; it < rounds * 2; it++) {
      const lam = it % 2 ? -0.53 : 0.5;
      for (let v = 0; v < NV; v++) {
        const m = deg[v + 1] - deg[v];
        if (!wgt[v] || !m) {
          tmp[v * 3] = IP[v * 3];
          tmp[v * 3 + 1] = IP[v * 3 + 1];
          tmp[v * 3 + 2] = IP[v * 3 + 2];
          continue;
        }
        let sx = 0,
          sy = 0,
          sz = 0;
        for (let e = deg[v]; e < deg[v + 1]; e++) {
          const u = adj[e];
          sx += IP[u * 3];
          sy += IP[u * 3 + 1];
          sz += IP[u * 3 + 2];
        }
        const t = lam * wgt[v];
        tmp[v * 3] = IP[v * 3] + t * (sx / m - IP[v * 3]);
        tmp[v * 3 + 1] = IP[v * 3 + 1] + t * (sy / m - IP[v * 3 + 1]);
        tmp[v * 3 + 2] = IP[v * 3 + 2] + t * (sz / m - IP[v * 3 + 2]);
      }
      IP.set(tmp);
    }
  }
  const raw = toSolid(iso, false);
  const core = raw.simplify(tol);
  raw.delete();
  core.numTri();
  // the arch blocks to cut out (given by the caller), as one
  let cutU: Manifold | null = null;
  if (cutBlocks && cutBlocks.length) {
    cutU = w.Manifold.union(cutBlocks);
    cutU.numTri();
  }
  // A big model is built in sections along the car: each section's layer joined on its own, cut to
  // the section, joined with the core's part there (and the arch blocks cut out), and only the finished
  // sections joined at the end. (All at once, the join runs past the geometry library's 4 GB.)
  const secN = hulls.length > 150000 ? Math.ceil(hulls.length / 70000) : 1;
  const BATCH = 1500;
  // the pieces joined, batch by batch, each worked out before the next; the joined pieces then 8 at a time
  const joinAll = (pieces: Piece[], label: string, at: number, span: number): Manifold | null => {
    let lev: Piece[] = pieces,
      b2 = BATCH;
    if (lev.length === 1) lev = real(lev);
    let round = 0;
    while (lev.length > 1) {
      const next: Manifold[] = [];
      for (let i = 0; i < lev.length; i += b2) {
        if (round === 0) progress(at + (span * i) / lev.length, label);
        const part = real(lev.slice(i, i + b2));
        if (!part.length) continue;
        const u = w.Manifold.union(part);
        u.numTri();
        for (const m of part) m.delete();
        next.push(u);
      }
      lev = next;
      b2 = 8;
      round++;
    }
    return (lev[0] as Manifold | undefined) ?? null;
  };
  let solid: Manifold;
  if (secN > 1) {
    const ranges = hulls.map((pts) => {
      let a = Infinity,
        b = -Infinity;
      for (const p of pts) {
        a = Math.min(a, p[0]);
        b = Math.max(b, p[0]);
      }
      return [a, b];
    });
    const mids = ranges.map((r) => (r[0] + r[1]) / 2).sort((a, b) => a - b);
    const BIG = 1e4,
      cx = [-BIG];
    for (let k = 1; k < secN; k++) cx.push(mids[Math.floor((mids.length * k) / secN)]);
    cx.push(BIG);
    const slabs: Manifold[] = [];
    for (let k = 0; k < secN; k++) {
      const lo = cx[k],
        hi = cx[k + 1];
      const label = `joining, section ${k + 1} of ${secN}`;
      // (neighbours overlap a little: sections that only touch along the cut are not always joined)
      const ov = 0.1,
        box = w.Manifold.cube([hi - lo + 2 * ov, 2 * BIG, 2 * BIG]).translate([lo - ov, -BIG, -BIG]);
      const lev: Piece[] = [];
      ranges.forEach((r, i) => {
        if (r[1] >= lo - 0.2 && r[0] <= hi + 0.2) lev.push(hulls[i]);
      });
      const layer0 = joinAll(lev, label, 0.55 + (0.4 * k) / secN, 0.4 / secN);
      const coreC = core.intersect(box);
      coreC.numTri();
      let sl = coreC;
      if (layer0) {
        const layC = layer0.intersect(box);
        layC.numTri();
        layer0.delete();
        sl = w.Manifold.union(layC, coreC);
        sl.numTri();
        layC.delete();
        coreC.delete();
      }
      if (cutU) {
        const c2 = sl.subtract(cutU);
        c2.numTri();
        sl.delete();
        sl = c2;
      }
      box.delete();
      slabs.push(sl);
    }
    core.delete();
    // the sections joined, neighbours first
    progress(0.95, 'joining the sections');
    let lv = slabs;
    while (lv.length > 1) {
      const nx2: Manifold[] = [];
      for (let i = 0; i < lv.length; i += 2) {
        if (i + 1 >= lv.length) {
          nx2.push(lv[i]);
          continue;
        }
        const u = w.Manifold.union(lv[i], lv[i + 1]);
        u.numTri();
        lv[i].delete();
        lv[i + 1].delete();
        nx2.push(u);
      }
      lv = nx2;
    }
    solid = lv[0];
  } else {
    const layer0 = joinAll(hulls, 'joining', 0.55, 0.35);
    progress(0.92, 'joining');
    if (layer0) {
      solid = w.Manifold.union(layer0, core);
      solid.numTri();
      layer0.delete();
      core.delete();
    } else solid = core;
    if (cutU) {
      const c2 = solid.subtract(cutU);
      c2.numTri();
      solid.delete();
      solid = c2;
    }
  }
  if (cutU) cutU.delete();
  return { solid, sections: secN };
}
