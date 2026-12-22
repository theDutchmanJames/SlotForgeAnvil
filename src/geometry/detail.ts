// Fine detail that survives printing. Both tools move the surface itself
// (no pieces added or cut out), so a closed body stays closed:
//   Panel lines: narrow grooves found on the outside are made deeper, as
//                shallow ones vanish in a 0.4 mm nozzle or a resin layer.
//   Text:        numbers and letters raised out of the surface or cut into
//                it, following its curve. The body's triangles are made fine
//                under the text first, finest where the outline runs.
import { rayCaster } from './rays.ts';
import type { Mesh, Vec2, Vec3 } from './types.ts';

/** Says whether the edge a–b is split; n is the facing of a triangle on it. */
export type SplitTest = (a: Vec3, b: Vec3, n: Vec3, ia: number, ib: number) => boolean;
/** Per corner: how far below the surface round it (0: not a groove), and that surface's normal. */
export interface Grooves {
  depth: Float32Array;
  up: Float32Array;
}
export interface GrooveOptions {
  radius?: number;
  min?: number;
  /** Anvil 2.0: the shortest groove taken for a panel line (mm). */
  shortest?: number;
}
export interface PanelLineOptions extends GrooveOptions {
  depth?: number;
  /** Anvil 2.0 (the engine): the groove cut as a clean V or U of this width (a step without it deepens as Anvil 1 did). */
  profile?: 'v' | 'u';
  width?: number;
  /** Anvil 2.0: the shortest groove taken for a panel line (mm); shorter dips are left alone. */
  shortest?: number;
  /** Anvil 2.0: an even layer kept behind the groove, at least minWall (mm). */
  backing?: boolean;
  minWall?: number;
  /** Pairs of first face and face count (a selection), or null for the whole body. */
  faces?: ArrayLike<number> | null;
  /** How many triangles the body had when the selection was made (a change before it is noticed). */
  facesOf?: number;
}
/** Where a text sits on the body. */
export interface TextPlacement {
  at: Vec3;
  normal: Vec3;
  up?: Vec3;
  angle?: number;
}
export interface TextItem extends TextPlacement {
  flip?: boolean;
  /** Outlines in mm round the middle. */
  polys?: Vec2[][];
  mode?: 'raise' | 'cut';
  depth: number;
}
export interface TextOptions {
  texts?: TextItem[];
  grain?: number | null;
  edge?: number;
  /** Less wall than this left behind something cut in is warned about (mm). */
  minWall?: number;
  /** What a warning calls item i (Text 1, Text 2… to start with). */
  name?: (i: number) => string;
}
/** A text's frame: middle o, facing n, letters along u, upright along v. */
export interface TextFrame {
  o: Vec3;
  n: Vec3;
  u: Vec3;
  v: Vec3;
}

// ------------------------------------------------------------ shared

function normals(P: ArrayLike<number>, T: ArrayLike<number>): Float64Array {
  const V = P.length / 3;
  const N = new Float64Array(V * 3);
  for (let f = 0; f < T.length; f += 3) {
    const a = T[f] * 3, b = T[f + 1] * 3, c = T[f + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const i of [a, b, c]) (N[i] += nx), (N[i + 1] += ny), (N[i + 2] += nz);
  }
  for (let v = 0; v < V; v++) {
    const l = Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]) || 1;
    for (let k = 0; k < 3; k++) N[v * 3 + k] /= l;
  }
  return N;
}

// Split edges in halves while split(a, b, n) says so (a, b: corner points; n:
// the facing of a triangle on that edge), up to `rounds` times. An edge is
// split when any triangle on it asks; neighbours share the new corners.
export function refine(mesh: Mesh, split: SplitTest, rounds = 12): Mesh {
  let pos = Array.from(mesh.positions), tri = Array.from(mesh.indices);
  const P = (v: number): Vec3 => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
  for (let r = 0; r < rounds; r++) {
    const mid = new Map<number, number>();
    // A number per edge, unique for any model size (corners this round are all below V).
    const V = pos.length / 3;
    const key = (a: number, b: number) => (a < b ? a * V + b : b * V + a);
    let any = false;
    for (let i = 0; i < tri.length; i += 3) {
      const A = P(tri[i]), B = P(tri[i + 1]), C = P(tri[i + 2]);
      const n: Vec3 = unit(cross(sub(B, A), sub(C, A))) ?? [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const a = tri[i + k], b = tri[i + ((k + 1) % 3)];
        const kk = key(a, b);
        if ((mid.get(kk) as number) >= 0) continue; // not there yet: undefined >= 0 is false
        if (split(P(a), P(b), n, a, b)) {
          mid.set(kk, pos.length / 3);
          const pa = P(a), pb = P(b);
          pos.push((pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2);
          any = true;
        } else if (!mid.has(kk)) mid.set(kk, -1);
      }
    }
    if (!any) break;
    const out: number[] = [];
    for (let i = 0; i < tri.length; i += 3) {
      const v = [tri[i], tri[i + 1], tri[i + 2]];
      const m = [0, 1, 2].map((k) => mid.get(key(v[k], v[(k + 1) % 3]))!); // every edge was visited above
      const n = m.filter((x) => x >= 0).length;
      if (!n) out.push(...v);
      else if (n === 3) out.push(v[0], m[0], m[2], m[0], v[1], m[1], m[2], m[1], v[2], m[0], m[1], m[2]);
      else if (n === 1) {
        const k = m.findIndex((x) => x >= 0);
        out.push(v[k], m[k], v[(k + 2) % 3], m[k], v[(k + 1) % 3], v[(k + 2) % 3]);
      } else {
        const k = m.findIndex((x) => x < 0); // the whole edge v[k]→v[k+1]
        const a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3];
        const mb = m[(k + 1) % 3], mc = m[(k + 2) % 3];
        out.push(c, mc, mb, a, b, mb, a, mb, mc);
      }
    }
    tri = out;
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(tri) };
}

// refine, but only on the triangles that reach into the box lo..hi: on a big
// model this is far quicker than going over every triangle each round. The
// edges where those triangles meet the rest are never split, so the two
// stay joined; the rest of the model keeps its corners and triangles.
// keep (optional) narrows the triangles in the box further, given their corners.
export function refineNear(mesh: Mesh, lo: ArrayLike<number>, hi: ArrayLike<number>, split: SplitTest, rounds = 12, keep?: (a: Vec3, b: Vec3, c: Vec3) => boolean): Mesh {
  const P = mesh.positions, T = mesh.indices, F = T.length / 3;
  const inBox = new Uint8Array(F);
  let count = 0;
  const corner = (v: number): Vec3 => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
  for (let f = 0; f < F; f++) {
    let ok = true;
    for (let c = 0; c < 3 && ok; c++) {
      const x0 = P[T[f * 3] * 3 + c], x1 = P[T[f * 3 + 1] * 3 + c], x2 = P[T[f * 3 + 2] * 3 + c];
      if (Math.max(x0, x1, x2) < lo[c] || Math.min(x0, x1, x2) > hi[c]) ok = false;
    }
    if (ok && keep) ok = keep(corner(T[f * 3]), corner(T[f * 3 + 1]), corner(T[f * 3 + 2]));
    if (ok) (inBox[f] = 1), count++;
  }
  if (!count) return mesh;
  // The part in the box, its corners numbered afresh.
  const local = new Map<number, number>(), back: number[] = [], sub: number[] = [];
  for (let f = 0; f < F; f++)
    if (inBox[f])
      for (let k = 0; k < 3; k++) {
        const v = T[f * 3 + k];
        let l = local.get(v);
        if (l === undefined) local.set(v, (l = back.length)), back.push(v);
        sub.push(l);
      }
  // Its edges that a triangle outside the box also has: left whole.
  const V0 = back.length, key = (a: number, b: number) => (a < b ? a * V0 + b : b * V0 + a);
  const outer = new Set<number>(), seen = new Set<number>();
  for (let f = 0; f < F; f++)
    if (!inBox[f])
      for (let k = 0; k < 3; k++) {
        const a = local.get(T[f * 3 + k]), b = local.get(T[f * 3 + ((k + 1) % 3)]);
        if (a !== undefined && b !== undefined) seen.add(key(a, b));
      }
  for (let i = 0; i < sub.length; i += 3) for (let k = 0; k < 3; k++) {
    const kk = key(sub[i + k], sub[i + ((k + 1) % 3)]);
    if (seen.has(kk)) outer.add(kk);
  }
  const pos = new Float32Array(V0 * 3);
  back.forEach((v, l) => pos.set(P.subarray(v * 3, v * 3 + 3), l * 3));
  const r = refine({ positions: pos, indices: Uint32Array.from(sub) }, (a, b, n, ia, ib) => !(ia < V0 && ib < V0 && outer.has(key(ia, ib))) && split(a, b, n, ia, ib), rounds);
  // Put back: the old corners as they were, the new ones after them.
  const V = P.length / 3, added = r.positions.length / 3 - V0;
  const positions = new Float32Array((V + added) * 3);
  positions.set(P);
  positions.set(r.positions.subarray(V0 * 3), V * 3);
  const glob = (l: number) => (l < V0 ? back[l] : V + l - V0);
  const indices = new Uint32Array((F - count) * 3 + r.indices.length);
  let n = 0;
  for (let f = 0; f < F; f++) if (!inBox[f]) indices.set(T.subarray(f * 3, f * 3 + 3), (n++) * 3);
  for (let i = 0; i < r.indices.length; i++) indices[n * 3 + i] = glob(r.indices[i]);
  return { positions, indices };
}

// ------------------------------------------------------------ panel lines

// How far each corner lies below the surface round it. The surface round it
// is a ring of nearby corners (between r/2 and r away); it must be smooth (a
// groove in a panel, not a corner between two panels). Returns per corner the
// depth below that surface (0 when not a groove) and the surface's normal.
export function grooves(mesh: Mesh, { radius = 1, min = 0.04 }: GrooveOptions = {}): Grooves {
  const P = mesh.positions, T = mesh.indices;
  const V = P.length / 3;
  const N = normals(P, T);
  const nb = Array.from({ length: V }, (): number[] => []);
  for (let f = 0; f < T.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = T[f + k], b = T[f + ((k + 1) % 3)];
      nb[a].push(b);
      nb[b].push(a);
    }
  const depth = new Float32Array(V);
  const up = new Float32Array(V * 3);
  const seen = new Int32Array(V).fill(-1);
  const r2 = radius * radius;
  for (let v = 0; v < V; v++) {
    const p: Vec3 = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
    // Corners within the radius, over the surface.
    const ring: number[] = [];
    const stack = [v];
    seen[v] = v;
    let count = 0;
    while (stack.length && count < 400) {
      const w = stack.pop()!;
      count++;
      for (const x of nb[w]) {
        if (seen[x] === v) continue;
        seen[x] = v;
        const d2 = (P[x * 3] - p[0]) ** 2 + (P[x * 3 + 1] - p[1]) ** 2 + (P[x * 3 + 2] - p[2]) ** 2;
        if (d2 > r2) continue;
        stack.push(x);
        if (d2 >= r2 * 0.25) ring.push(x);
      }
    }
    if (ring.length < 4) continue;
    const c: Vec3 = [0, 0, 0], n: Vec3 = [0, 0, 0];
    for (const x of ring) for (let k = 0; k < 3; k++) (c[k] += P[x * 3 + k]), (n[k] += N[x * 3 + k]);
    const nl = Math.hypot(...n);
    if (nl < ring.length * 0.85) continue; // the ring bends: a corner, not a panel
    for (let k = 0; k < 3; k++) (c[k] /= ring.length), (n[k] /= nl);
    // The surface's height: the upper part of the ring (the groove itself,
    // running through the ring, would pull an average down).
    const hs = ring.map((x) => (P[x * 3] - p[0]) * n[0] + (P[x * 3 + 1] - p[1]) * n[1] + (P[x * 3 + 2] - p[2]) * n[2]).sort((a, b) => a - b);
    const d = hs[Math.floor(hs.length * 0.7)];
    if (d < min) continue;
    // The ring itself flat (one panel), to well within the groove's depth.
    let res = 0;
    for (const x of ring) res += ((P[x * 3] - c[0]) * n[0] + (P[x * 3 + 1] - c[1]) * n[1] + (P[x * 3 + 2] - c[2]) * n[2]) ** 2;
    // (The groove itself runs through the ring, so allow up to its own depth.)
    if (Math.sqrt(res / ring.length) > d) continue;
    depth[v] = d;
    up.set(n, v * 3);
  }
  return { depth, up };
}

// Anvil 2.0: the grooves' bottom lines, for the engine to cut a clean groove
// along: each point where a groove runs (on the surface round it, so the cut
// is measured from the panel) and the surface's facing, as x y z ux uy uz.
// The bottom is where a corner lies deepest among its neighbours; points are
// added along the bottom's edges until they are no more than `spacing` apart.
// outer (optional): per face, 1 on the outer skin: a hollow body's inner wall has
// a groove under every ridge of the outside, and those are left alone.
export function grooveLine(mesh: Mesh, { radius = 1, min = 0.04, faces = null, shortest = 3 }: PanelLineOptions, spacing: number, outer: ArrayLike<number> | null = null): number[] {
  const g = grooves(mesh, { radius, min });
  const P = mesh.positions, T = mesh.indices, V = P.length / 3;
  let only: Uint8Array | null = null;
  if (faces) {
    only = new Uint8Array(V);
    for (let i = 0; i < faces.length; i += 2) for (let f = faces[i]; f < faces[i] + faces[i + 1]; f++) for (let k = 0; k < 3; k++) only[T[f * 3 + k]] = 1;
  }
  if (outer) {
    const out = new Uint8Array(V);
    for (let f = 0; f < T.length / 3; f++) if (outer[f] === 1) for (let k = 0; k < 3; k++) out[T[f * 3 + k]] = 1;
    if (only) for (let v = 0; v < V; v++) only[v] &= out[v];
    else only = out;
  }
  const deep = new Float32Array(V);
  for (let f = 0; f < T.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = T[f + k], b = T[f + ((k + 1) % 3)];
      deep[a] = Math.max(deep[a], g.depth[b]);
      deep[b] = Math.max(deep[b], g.depth[a]);
    }
  // (The surface round it must face the way the corner does: at a lip that curls, it does not.)
  const N = normals(P, T);
  const agrees = (v: number) => g.up[v * 3] * N[v * 3] + g.up[v * 3 + 1] * N[v * 3 + 1] + g.up[v * 3 + 2] * N[v * 3 + 2] > 0.7;
  const isBottom = (v: number) => g.depth[v] > 0 && (!only || only[v]) && g.depth[v] >= 0.6 * Math.max(deep[v], g.depth[v]) && agrees(v);
  // A panel line is long and narrow: the bottom corners joined by edges into
  // chains, and only chains at least `shortest` long and five times longer than
  // wide are kept (a dent, a rivet or the dip between two bumps is not a line).
  const parent = new Int32Array(V).map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (let f = 0; f < T.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = T[f + k], b = T[f + ((k + 1) % 3)];
      if (isBottom(a) && isBottom(b)) parent[find(a)] = find(b);
    }
  const groups = new Map<number, number[]>();
  for (let v = 0; v < V; v++) if (isBottom(v)) (groups.get(find(v)) ?? groups.set(find(v), []).get(find(v))!).push(v);
  const keep = new Uint8Array(V);
  for (const vs of groups.values()) {
    if (vs.length < 3) continue;
    // Its spread: the principal axes of its corners.
    const m = [0, 0, 0];
    for (const v of vs) for (let k = 0; k < 3; k++) m[k] += P[v * 3 + k] / vs.length;
    const C = [0, 0, 0, 0, 0, 0]; // xx xy xz yy yz zz
    for (const v of vs) {
      const d = [0, 1, 2].map((k) => P[v * 3 + k] - m[k]);
      C[0] += d[0] * d[0], C[1] += d[0] * d[1], C[2] += d[0] * d[2], C[3] += d[1] * d[1], C[4] += d[1] * d[2], C[5] += d[2] * d[2];
    }
    // The largest axis by power iteration, then what is left across it.
    let e = [1, 0.7, 0.3];
    for (let it = 0; it < 30; it++) {
      const n = [C[0] * e[0] + C[1] * e[1] + C[2] * e[2], C[1] * e[0] + C[3] * e[1] + C[4] * e[2], C[2] * e[0] + C[4] * e[1] + C[5] * e[2]];
      const l = Math.hypot(...n) || 1;
      e = n.map((x) => x / l);
    }
    let along = 0, across = 0, lo = Infinity, hi = -Infinity;
    for (const v of vs) {
      const d = [0, 1, 2].map((k) => P[v * 3 + k] - m[k]);
      const t = d[0] * e[0] + d[1] * e[1] + d[2] * e[2];
      lo = Math.min(lo, t), hi = Math.max(hi, t);
      along += t * t;
      across += d[0] * d[0] + d[1] * d[1] + d[2] * d[2] - t * t;
    }
    // (A line that bends, round a wheel arch, is long by its corners' count too.)
    const length = Math.max(hi - lo, vs.length * spacing * 0.5);
    if (length >= shortest && along >= 25 * across) for (const v of vs) keep[v] = 1;
  }
  const bottom = (v: number) => keep[v] === 1;
  const out: number[] = [];
  const at = (v: number): number[] => [0, 1, 2].map((k) => P[v * 3 + k] + g.up[v * 3 + k] * g.depth[v]);
  for (let v = 0; v < V; v++) if (bottom(v)) out.push(...at(v), g.up[v * 3], g.up[v * 3 + 1], g.up[v * 3 + 2]);
  const seen = new Set<number>();
  for (let f = 0; f < T.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = T[f + k], b = T[f + ((k + 1) % 3)];
      if (!bottom(a) || !bottom(b)) continue;
      const key = Math.min(a, b) * V + Math.max(a, b);
      if (seen.has(key)) continue;
      seen.add(key);
      const pa = at(a), pb = at(b);
      const n = Math.ceil(Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]) / spacing);
      for (let i = 1; i < n; i++) {
        const t = i / n;
        const up = [0, 1, 2].map((q) => g.up[a * 3 + q] * (1 - t) + g.up[b * 3 + q] * t), l = Math.hypot(...up) || 1;
        out.push(...[0, 1, 2].map((q) => pa[q] + (pb[q] - pa[q]) * t), ...up.map((x) => x / l));
      }
    }
  return out;
}

// Make the grooves `depth` deep (measured from the surface round them).
// faces (optional): only grooves in these faces (a selection).
export function applyPanelLines(mesh: Mesh, { depth = 0.4, radius = 1, min = 0.04, faces = null }: PanelLineOptions): Mesh & { info: { moved: number } } {
  if (!(depth > 0)) throw Error('Enter how deep the panel lines should be.');
  const g = grooves(mesh, { radius, min });
  const P = Float32Array.from(mesh.positions);
  let only: Uint8Array | null = null;
  if (faces) {
    only = new Uint8Array(P.length / 3);
    for (let i = 0; i < faces.length; i += 2) for (let f = faces[i]; f < faces[i] + faces[i + 1]; f++) for (let k = 0; k < 3; k++) only[mesh.indices[f * 3 + k]] = 1;
  }
  let moved = 0;
  for (let v = 0; v < g.depth.length; v++) {
    const d = g.depth[v];
    if (!d || (only && !only[v])) continue;
    const push = depth - d;
    if (push <= 0) continue;
    for (let k = 0; k < 3; k++) P[v * 3 + k] -= g.up[v * 3 + k] * push;
    moved++;
  }
  if (!moved) throw Error('No panel lines found to deepen. Try a wider search or a smaller minimum depth.');
  return { positions: P, indices: mesh.indices, info: { moved } };
}

// ------------------------------------------------------------ text

// A text's frame on the body: middle `at`, facing out along `normal`, its
// letters upright along `up`, turned by `angle` degrees.
export function textFrame(t: TextPlacement): TextFrame {
  const n = unit(t.normal)!;
  let up: Vec3 = t.up ?? [0, 0, 1];
  let v = unit(sub(up, scale(n, dot(up, n))));
  if (!v) v = unit(sub([1, 0, 0], scale(n, n[0])));
  let u = cross(v!, n);
  const a = ((t.angle ?? 0) * Math.PI) / 180;
  if (a) {
    const ca = Math.cos(a), sa = Math.sin(a);
    const u2 = add(scale(u, ca), scale(v!, sa)), v2 = add(scale(v!, ca), scale(u, -sa));
    u = u2;
    v = v2;
  }
  return { o: t.at, n, u, v: v! };
}
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 | null => {
  const l = Math.hypot(...a);
  return l > 1e-12 ? (a.map((x) => x / l) as Vec3) : null;
};

// Does the segment a–b (2D) cross any outline?
function crossesOutline(polys: Vec2[][], a: readonly number[], b: readonly number[]): boolean {
  const minx = Math.min(a[0], b[0]), maxx = Math.max(a[0], b[0]), miny = Math.min(a[1], b[1]), maxy = Math.max(a[1], b[1]);
  const side = (p: readonly number[], q: readonly number[], r: readonly number[]) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (const ring of polys)
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const c = ring[j], d = ring[i];
      if (Math.max(c[0], d[0]) < minx || Math.min(c[0], d[0]) > maxx || Math.max(c[1], d[1]) < miny || Math.min(c[1], d[1]) > maxy) continue;
      const s1 = side(a, b, c), s2 = side(a, b, d), s3 = side(c, d, a), s4 = side(c, d, b);
      if (s1 * s2 <= 0 && s3 * s4 <= 0) return true;
    }
  return false;
}

// Inside the letters: an odd number of outlines round the point.
function insideText(polys: Vec2[][], x: number, y: number): boolean {
  let odd = false;
  for (const ring of polys)
    for (let a = 0, b = ring.length - 1; a < ring.length; b = a++)
      if (ring[a][1] > y !== ring[b][1] > y && x < ((ring[b][0] - ring[a][0]) * (y - ring[a][1])) / (ring[b][1] - ring[a][1]) + ring[a][0]) odd = !odd;
  return odd;
}

// texts: [{ at, normal, up, angle, flip, polys (outlines in mm round the
// middle), mode: 'raise' | 'cut', depth }]. Each text moves the outside of
// the body under it out (raise) or in (cut) by its depth.
// grain: how fine the body's triangles under the letters must be at least, so
// none can hold a whole letter part unseen (from the letters' size unless
// given). edge: how fine along the outline, which is how steep the letters'
// sides come out (0.1 mm: steeper than any printer shows). Only edges that
// cross the outline are made that fine: inside a letter, all moves together.
export function applyText(mesh: Mesh, { texts = [], grain = null, edge = 0.1, minWall = 0.5, name = (i) => `Text ${i + 1}` }: TextOptions): Mesh & { info: { moved: number; warnings: string[] } } {
  let m: Mesh = mesh;
  const warnings: string[] = [];
  let moved = 0;
  for (const [i, t] of texts.entries()) {
    if (!t.polys?.length) throw Error('A text has no letters. Type it again.');
    if (!(t.depth > 0)) throw Error('Enter how far the text stands out or goes in.');
    const fr = textFrame(t);
    const polys: Vec2[][] = t.flip ? t.polys.map((r) => r.map(([x, y]): Vec2 => [-x, y])) : t.polys;
    let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const r of polys) for (const [x, y] of r) (lo = [Math.min(lo[0], x), Math.min(lo[1], y)]), (hi = [Math.max(hi[0], x), Math.max(hi[1], y)]);
    // About a sixth of the letters' height: the width of a letter's stroke.
    const g = grain ?? Math.min(1.5, Math.max(0.5, (hi[1] - lo[1]) / 6));
    const pad = g * 2;
    const reach = Math.max(hi[0] - lo[0], hi[1] - lo[1]) * 0.6 + 3; // how far round the frame's middle the body counts
    const local = (p: Vec3): Vec3 => {
      const r = sub(p, fr.o);
      return [dot(r, fr.u), dot(r, fr.v), dot(r, fr.n)];
    };
    const near = (q: Vec3) => q[0] >= lo[0] - pad && q[0] <= hi[0] + pad && q[1] >= lo[1] - pad && q[1] <= hi[1] + pad && Math.abs(q[2]) < reach;
    // Does the edge pass over the text's box (a long edge can, with both ends far off)?
    const over = (qa: Vec3, qb: Vec3) =>
      Math.max(qa[0], qb[0]) >= lo[0] - pad && Math.min(qa[0], qb[0]) <= hi[0] + pad && Math.max(qa[1], qb[1]) >= lo[1] - pad && Math.min(qa[1], qb[1]) <= hi[1] + pad && Math.min(Math.abs(qa[2]), Math.abs(qb[2])) < reach;
    // Fine under the text, finest where the outline crosses an edge.
    m = refine(m, (a, b, fn) => {
      // Only the outside facing the text.
      if (fn[0] * fr.n[0] + fn[1] * fr.n[1] + fn[2] * fr.n[2] < 0.2) return false;
      const qa = local(a), qb = local(b);
      if (!over(qa, qb)) return false;
      const len = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      if (len > g) return true;
      return len > edge && crossesOutline(polys, qa, qb);
    });
    const P = Float32Array.from(m.positions);
    const N = normals(P, m.indices);
    const sign = t.mode === 'cut' ? -1 : 1;
    let count = 0;
    // Cut in: how much wall is left behind it. Measured over a grid of spots
    // inside the outline, before it moves: a ray from outside, along the way
    // it moves, to the outer skin and on to the next surface behind it.
    const walls: number[] = [];
    if (t.mode === 'cut') {
      const cast = rayCaster(P, m.indices);
      const step = Math.max(0.15, Math.min(0.5, Math.max(hi[0] - lo[0], hi[1] - lo[1]) / 24));
      const back = [-fr.n[0], -fr.n[1], -fr.n[2]];
      for (let x = lo[0] + step / 2; x < hi[0]; x += step)
        for (let y = lo[1] + step / 2; y < hi[1]; y += step) {
          if (!insideText(polys, x, y)) continue;
          const o = [0, 1, 2].map((k) => fr.o[k] + fr.u[k] * x + fr.v[k] * y + fr.n[k] * reach);
          const t1 = cast(o, back);
          if (!Number.isFinite(t1) || t1 > reach * 2) continue;
          const t2 = cast(o.map((c, k) => c + back[k] * (t1 + 0.02)), back);
          if (Number.isFinite(t2)) walls.push(t2 + 0.02);
        }
    }
    for (let v = 0; v < P.length / 3; v++) {
      const p: Vec3 = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
      const q = local(p);
      if (!near(q)) continue;
      // Only the outside facing the text (not the inside of the wall, nor the far side).
      if (N[v * 3] * fr.n[0] + N[v * 3 + 1] * fr.n[1] + N[v * 3 + 2] * fr.n[2] < 0.3) continue;
      if (!insideText(polys, q[0], q[1])) continue;
      for (let k = 0; k < 3; k++) P[v * 3 + k] += fr.n[k] * sign * t.depth;
      count++;
    }
    // The thin end of the wall under it, past the odd spot on a crease.
    walls.sort((a, b) => a - b);
    const wallThere = walls.length ? walls[Math.floor(walls.length * 0.05)] : Infinity;
    const thinnest = wallThere - t.depth;
    if (!count) warnings.push(`${name(i)} is not on the body: place it again.`);
    else if (thinnest < 0.05) warnings.push(`${name(i)} goes in ${t.depth} mm, deeper than the wall (${wallThere.toFixed(2)} mm there): it breaks through. Make it shallower.`);
    else if (thinnest < minWall) warnings.push(`${name(i)} leaves only ${thinnest.toFixed(2)} mm of wall behind it (the wall is ${wallThere.toFixed(2)} mm there): under ${minWall} mm it may break when printed. Make it shallower.`);
    moved += count;
    m = { positions: P, indices: m.indices };
  }
  return { positions: m.positions, indices: m.indices, info: { moved, warnings } };
}
