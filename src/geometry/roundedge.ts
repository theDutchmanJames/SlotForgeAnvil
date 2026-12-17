// Round an edge: brush along a sharp edge (a cut, a window, an arch lip, a
// panel's corner) and it is softened to a round of the size set, so it
// prints cleanly and looks pressed rather than cut. Only edges sharper than
// the angle set, inside the brushed spots, are rounded; open edges (the rim
// of an opening in a single skin) stay where they are.
// The spots are places in space, so the step finds its edge again after the
// steps before it change.
import { refineNear } from './detail.ts';
import { pairEdges } from './topology.ts';
import type { Mesh, Vec3 } from './types.ts';

export interface RoundStroke {
  at: Vec3;
  radius: number;
}
export interface RoundParams {
  strokes: RoundStroke[];
  /** How big the round is, in mm. */
  size: number;
  /** Edges sharper than this (degrees between the faces) are rounded. */
  angle?: number;
  /** Anvil 2.0 (the engine): a true round, or a flat chamfer. */
  profile?: 'round' | 'chamfer';
}

const BUDGET = 150000;

export function checkRound(p: RoundParams): void {
  if (!Array.isArray(p.strokes) || !p.strokes.every((s) => s && Array.isArray(s.at) && s.at.length === 3 && s.at.every(Number.isFinite) && s.radius > 0)) throw Error('This round is damaged. Remove the step and brush again.');
  if (!p.strokes.length) throw Error('Brush along the edge to round it.');
  if (!(p.size >= 0.05 && p.size <= 10)) throw Error('Give the round a size between 0.05 and 10 mm.');
  if (p.angle !== undefined && !(p.angle >= 5 && p.angle <= 170)) throw Error('Give an angle between 5° and 170°.');
}

const sub = (a: ArrayLike<number>, b: ArrayLike<number>) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

// The sharp edges inside the spots: pairs of corners, with their faces meeting at more than the angle.
function sharpEdges(m: Mesh, inSpots: (p: ArrayLike<number>) => boolean, cosMax: number, twins = pairEdges(m.indices, m.positions.length / 3, m.positions).twins) {
  const P = m.positions, T = m.indices;
  // Facings worked out only for the triangles on an edge in the spots.
  const fn = new Float64Array((T.length / 3) * 3).fill(NaN);
  const facing = (f: number) => {
    if (Number.isNaN(fn[f * 3])) {
      const a = T[f * 3] * 3, b = T[f * 3 + 1] * 3, c = T[f * 3 + 2] * 3;
      const n = cross(sub([P[b], P[b + 1], P[b + 2]], [P[a], P[a + 1], P[a + 2]]), sub([P[c], P[c + 1], P[c + 2]], [P[a], P[a + 1], P[a + 2]]));
      const l = Math.hypot(n[0], n[1], n[2]) || 1;
      for (let k = 0; k < 3; k++) fn[f * 3 + k] = n[k] / l;
    }
    return f * 3;
  };
  const segs: number[][] = [];
  const corner = (v: number) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
  for (let e = 0; e < twins.length; e++) {
    const t = twins[e];
    if (t < 0 || t < e) continue;
    const f = Math.floor(e / 3), g = Math.floor(t / 3);
    const a = T[e], b = T[f * 3 + ((e % 3) + 1) % 3];
    const pa = corner(a), pb = corner(b);
    if (!inSpots(pa) && !inSpots(pb)) continue;
    const i = facing(f), j = facing(g);
    const cos = fn[i] * fn[j] + fn[i + 1] * fn[j + 1] + fn[i + 2] * fn[j + 2];
    if (cos > cosMax) continue;
    segs.push([...pa, ...pb]);
  }
  return segs;
}

// Distance to the nearest sharp edge, found through a grid of cells.
function nearSharp(segs: number[][], cell: number) {
  const grid = new Map<number, number[]>();
  // A number per cell (cells within ±2^20 of the origin each way).
  const key = (i: number, j: number, k: number) => ((i + 1048576) * 2097152 + (j + 1048576)) * 2097152 + (k + 1048576);
  segs.forEach((s, n) => {
    const lo = [0, 1, 2].map((c) => Math.floor(Math.min(s[c], s[c + 3]) / cell)), hi = [0, 1, 2].map((c) => Math.floor(Math.max(s[c], s[c + 3]) / cell));
    for (let i = lo[0]; i <= hi[0]; i++) for (let j = lo[1]; j <= hi[1]; j++) for (let k = lo[2]; k <= hi[2]; k++) (grid.get(key(i, j, k)) ?? grid.set(key(i, j, k), []).get(key(i, j, k))!).push(n);
  });
  return (p: ArrayLike<number>) => {
    const i = Math.floor(p[0] / cell), j = Math.floor(p[1] / cell), k = Math.floor(p[2] / cell);
    let best = Infinity;
    for (let a = i - 1; a <= i + 1; a++)
      for (let b = j - 1; b <= j + 1; b++)
        for (let c = k - 1; c <= k + 1; c++)
          for (const n of grid.get(key(a, b, c)) ?? []) {
            const s = segs[n], e = [s[3] - s[0], s[4] - s[1], s[5] - s[2]];
            const t = Math.max(0, Math.min(1, ((p[0] - s[0]) * e[0] + (p[1] - s[1]) * e[1] + (p[2] - s[2]) * e[2]) / (e[0] * e[0] + e[1] * e[1] + e[2] * e[2] || 1)));
            best = Math.min(best, Math.hypot(p[0] - s[0] - t * e[0], p[1] - s[1] - t * e[1], p[2] - s[2] - t * e[2]));
          }
    return best;
  };
}

export function applyRound(mesh: Mesh, params: RoundParams): Mesh & { info: { edges: number; moved: number } } {
  checkRound(params);
  const { strokes, size } = params;
  const cosMax = Math.cos((((params.angle ?? 40) as number) * Math.PI) / 180);
  const inSpots = (p: ArrayLike<number>) => strokes.some((s) => Math.hypot(p[0] - s.at[0], p[1] - s.at[1], p[2] - s.at[2]) <= s.radius);
  const first = sharpEdges(mesh, inSpots, cosMax);
  if (!first.length) return { ...mesh, info: { edges: 0, moved: 0 } };
  // Fine round the edges first: a round needs a few triangles across it.
  // Many edges under the brush (a faceted game model) could make millions
  // of triangles: then they are kept larger (at most about BUDGET new ones),
  // and smoothed over fewer passes to the same round.
  const band = size * 1.6;
  const near0 = nearSharp(first, band);
  // Edges far from every brush spot are passed over at once.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const st of strokes) for (let c = 0; c < 3; c++) (lo[c] = Math.min(lo[c], st.at[c] - st.radius - band)), (hi[c] = Math.max(hi[c], st.at[c] + st.radius + band));
  const outside = (a: Vec3, b: Vec3) => [0, 1, 2].some((c) => Math.max(a[c], b[c]) < lo[c] || Math.min(a[c], b[c]) > hi[c]);
  // How fine to start: the triangles a band along the brushed edges takes,
  // kept to about BUDGET, so the first try is usually the one that fits.
  // (Halving edges leaves triangles smaller than the limit and the band
  // wider than its middle: measured, about 8 times a plain area count.)
  let edgeLength = 0;
  for (const g of first) edgeLength += Math.hypot(g[3] - g[0], g[4] - g[1], g[5] - g[2]);
  let fine = Math.min(size, Math.max(size / 4, Math.sqrt((8 * edgeLength * 2 * band) / (0.43 * BUDGET)))), m: Mesh = mesh;
  // Only triangles that reach near a sharp edge (a round's width to spare, so
  // the edge where they meet the rest is clear of the part that moves).
  const nearBand = (a: Vec3, b: Vec3, c: Vec3) => Math.min(near0(a), near0(b), near0(c), near0([(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3])) < band + size;
  for (let tries = 0; tries < 3; tries++) {
    const h = fine;
    m = refineNear(mesh, lo, hi, (a, b) => !outside(a, b) && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > h && Math.min(near0(a), near0(b), near0([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2])) < band, 10, nearBand);
    const added = (m.indices.length - mesh.indices.length) / 3;
    if (added <= BUDGET || fine >= size) break;
    // New triangles go with 1 / their size squared: straight to the size that fits.
    fine = Math.min(size, fine * Math.sqrt(added / BUDGET) * 1.1);
  }
  const P = Float64Array.from(m.positions), T = m.indices, V = P.length / 3;
  const { twins } = pairEdges(T, V, m.positions);
  const segs = sharpEdges(m, inSpots, cosMax, twins);
  const near = nearSharp(segs, size * 1.2);
  // How much each corner may move: fully on the edge, nothing a round's width away.
  const w = new Float64Array(V);
  const open = new Uint8Array(V);
  for (let e = 0; e < twins.length; e++) if (twins[e] < 0) (open[T[e]] = 1), (open[T[Math.floor(e / 3) * 3 + ((e % 3) + 1) % 3]] = 1);
  let moved = 0;
  for (let v = 0; v < V; v++) {
    if (open[v]) continue;
    const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
    if (p[0] < lo[0] || p[0] > hi[0] || p[1] < lo[1] || p[1] > hi[1] || p[2] < lo[2] || p[2] > hi[2] || !inSpots(p)) continue;
    const d = near(p);
    if (d < size) (w[v] = 1 - d / size), moved++;
  }
  // Corners on one spot count as one (a model's split corners stay joined).
  // Only corners near the brush can move, so only they are looked at.
  const same = new Int32Array(V);
  const at = new Map<string, number>();
  for (let v = 0; v < V; v++) {
    same[v] = v;
    if ([0, 1, 2].some((c) => P[v * 3 + c] < lo[c] || P[v * 3 + c] > hi[c])) continue;
    const k = `${Math.round(P[v * 3] * 1e4)},${Math.round(P[v * 3 + 1] * 1e4)},${Math.round(P[v * 3 + 2] * 1e4)}`;
    const c = at.get(k);
    same[v] = c ?? v;
    if (c === undefined) at.set(k, v);
    else if (w[v] !== w[c] || open[v]) (w[c] = open[v] ? 0 : Math.min(w[c], w[v])), (w[v] = 0);
  }
  // The neighbours of the corners that move (and of those next to them).
  const nb = new Map<number, Set<number>>();
  const link = (a: number, b: number) => (nb.get(a) ?? nb.set(a, new Set()).get(a)!).add(b);
  for (let f = 0; f < T.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = same[T[f + k]], b = same[T[f + ((k + 1) % 3)]];
      if (a !== b && (w[a] || w[b])) link(a, b), link(b, a);
    }
  const moving = [...nb.keys()].filter((v) => same[v] === v && w[v]);
  // Smoothed over the band, a little at a time: the sharp edge pulls in to a round.
  // Measured on a square edge: 92 passes cut it in as far as a true round of
  // the size set with triangles a quarter of the size across; how far a
  // pass reaches goes with the triangles' size squared.
  const rounds = Math.max(6, Math.round(92 * ((size / fine) / 4) ** 2));
  const next = new Float64Array(P);
  for (let r = 0; r < rounds; r++) {
    for (const v of moving) {
      const ring = nb.get(v)!;
      const avg = [0, 0, 0];
      for (const n of ring) for (let c = 0; c < 3; c++) avg[c] += P[n * 3 + c];
      for (let c = 0; c < 3; c++) next[v * 3 + c] = P[v * 3 + c] + w[v] * 0.5 * (avg[c] / ring.size - P[v * 3 + c]);
    }
    P.set(next);
  }
  for (let v = 0; v < V; v++) if (same[v] !== v) for (let c = 0; c < 3; c++) P[v * 3 + c] = P[same[v] * 3 + c];
  return { positions: Float32Array.from(P), indices: T, info: { edges: first.length, moved } };
}
