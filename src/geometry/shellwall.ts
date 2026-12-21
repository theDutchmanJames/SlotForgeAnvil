// The stepped Hollow: a clean shell for a slot car, in four steps.
//
// 1. Openings. Looked at from both true sides, the front, the rear, the top and
//    from below, an opening is where the body's surface is broken and what is
//    seen through it lies deeper than the rim round it: the wheel arches and
//    side windows (from the true side), the windscreen and rear window (along
//    their own facing, when they are not straight on), a grille, the open
//    underside. Each gets a block: its outline pushed straight in, at 90° to it.
// 2. The outside. The space round the car is filled with air on a grid, with
//    every block sealed so the air cannot get in through an opening, and gaps
//    narrower than about a millimetre (a shut line cut through the wall)
//    closed. Every triangle the air touches is outer skin and stays exactly as
//    it is. The rest (seats, a dashboard, an old inner skin, a floor) goes.
// 3. The wall. The original body together with all of the car's inside is the
//    solid to cut from. Out of it go, in one cut: the cavity, everything more
//    than the wall in from the outer skin (so the inside follows the outside
//    and the wall is as thick as asked), and every opening's block. Nothing of the
//    old inside is used, so nothing of it can be left over.
//    A block never cuts the outside skin seen across its opening (beside a
//    front arch, the bonnet seen from above): a wall deep under that skin
//    stays. Under masking tape nothing is cut, hollowed or filled.
// 4. The checks: every block empty, the outer skin where it was.
//
// The geometry library (manifold-3d's wasm module) is handed in by the worker
// (setSolidLibrary), as it loads asynchronously.
// Car frame: X along (front at low X), Y across, Z up, standing on Z = 0.
import { bounds } from './bounds.ts';
import { findArches, type Arch } from './chassis.ts';
import { rayCaster, rayCasterFacing} from './rays.ts';
import { classifySkins, wallEstimate, type HollowDetail, type WallSpec } from './shell.ts';
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import type { Mesh, Vec3 } from './types.ts';

let lib: ManifoldToplevel | null = null;
/** The geometry library, once loaded (the worker sets it before building). */
export function setSolidLibrary(wasm: ManifoldToplevel) {
  lib = wasm;
}
export function solids(): ManifoldToplevel {
  if (!lib) throw Error('The geometry library is still loading. Try again in a moment.');
  return lib;
}

// ---------------------------------------------------------------- types

export type OpeningKind = 'arch' | 'side window' | 'front' | 'rear' | 'top' | 'angled' | 'underside';
/** How far an opening's block goes in: to the centre line, right across the car, or just through the wall. */
export type OpeningDepth = 'centre' | 'across' | 'wall';
/** What the user chose for one opening: left out, or a depth of its own. */
export interface OpeningChoice {
  off?: boolean;
  depth?: OpeningDepth;
}
/** The stepped Hollow's fine-tuning: each left out is as it always was. */
export interface SteppedTune {
  /** How fine the grid is: faster and rougher, or slower and finer. */
  detail?: HollowDetail;
  /** The air does not pass a gap narrower than this (mm): narrower slots are filled. */
  gap?: number;
  /** The inside rounded off: its corners rounded to this many walls (0.5: half a wall). 0: the inside follows the outside. */
  smooth?: number;
  /** false: a closed floor stays (only the open underside is cut). */
  floor?: boolean;
}
/** The stepped Hollow's settings (the Hollow step with method 'stepped'). */
export interface SteppedHollowParams extends Partial<WallSpec>, SteppedTune {
  method: 'stepped';
  wall: number;
  /** Per opening (by its key): left out, or its depth. */
  openings?: Record<string, OpeningChoice>;
}

interface DepthMap {
  d: Vec3;
  r: Vec3;
  u: Vec3;
  /** Pixel (0, 0) on the start plane, in front of the car. */
  origin: Vec3;
  h: number;
  W: number;
  H: number;
  /** Depth from the start plane to the first surface seen (Infinity: nothing). */
  D: Float32Array;
  /** Facing of the surface seen, turned towards the viewer. */
  N: Float32Array;
  /** The triangle seen (-1: nothing). */
  T: Int32Array;
}
interface Opening {
  key: string;
  kind: OpeningKind;
  view: string;
  map: DepthMap;
  mask: Uint8Array;
  /** Depth of the rim round the opening (a high share of it). */
  rim: number;
  /** The near side of the rim. */
  rimNear: number;
  /** Where its block starts: just in front of the nearest the car comes in that view. */
  front: number;
  facing: Vec3;
  angle: number;
  pixels: number;
  widthMM: number;
  heightMM: number;
  centre: Vec3;
  /** The underside: per pixel, the height of the lower edge that closes it in. */
  baseAt?: Float32Array;
  /** The views (one bit each) whose outside skin its block keeps clear of, a wall deep: those across it (for an arch, from above). */
  guardBy?: number;
  /** The view it was found in (an angled one: the view before it was looked at again). */
  foundIn?: string;
  dropped?: string;
}
/** An opening with its depth settled (for a wall and the user's choice). */
interface Placed extends Opening {
  depth: OpeningDepth | null;
  deep: number;
  /** The underside: the seal's depth per pixel; the cut (pulled in by the wall) and its depth. */
  deepAt?: Float32Array;
  cutMask?: Uint8Array;
  cutDeepAt?: Float32Array;
}

const norm = (v: readonly number[]): Vec3 => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
type Box = { min: readonly number[]; max: readonly number[] };

// ---------------------------------------------------------------- 1. openings

function depthMap(cast: ReturnType<typeof rayCasterFacing>, box: Box, dIn: readonly number[], upIn: readonly number[], h: number, clip?: Box): DepthMap {
  const d = norm(dIn),
    r = norm(cross(d, upIn)),
    u = cross(r, d);
  const corners = (b: Box) => {
    const out: number[][] = [];
    for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) out.push([x, y, z]);
    return out;
  };
  const cs = corners(clip ?? box),
    bc = corners(box);
  const a0 = Math.min(...cs.map((c) => dot(c, r))) - 3 * h,
    a1 = Math.max(...cs.map((c) => dot(c, r))) + 3 * h;
  const b0 = Math.min(...cs.map((c) => dot(c, u))) - 3 * h,
    b1 = Math.max(...cs.map((c) => dot(c, u))) + 3 * h;
  const s0 = Math.min(...bc.map((c) => dot(c, d))) - 1;
  const W = Math.ceil((a1 - a0) / h),
    H = Math.ceil((b1 - b0) / h);
  const origin = [0, 1, 2].map((k) => r[k] * a0 + u[k] * b0 + d[k] * s0) as Vec3;
  const D = new Float32Array(W * H),
    N = new Float32Array(W * H * 3),
    T = new Int32Array(W * H).fill(-1);
  const o = [0, 0, 0];
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      for (let k = 0; k < 3; k++) o[k] = origin[k] + r[k] * (i + 0.5) * h + u[k] * (j + 0.5) * h;
      const hit = cast(o, d);
      const p = j * W + i;
      if (!hit) {
        D[p] = Infinity;
        continue;
      }
      D[p] = hit.t;
      T[p] = hit.f;
      const s = dot(hit.n, d) > 0 ? -1 : 1;
      N[p * 3] = hit.n[0] * s;
      N[p * 3 + 1] = hit.n[1] * s;
      N[p * 3 + 2] = hit.n[2] * s;
    }
  return { d, r, u, origin, h, W, H, D, N, T };
}
const pixelPoint = (m: DepthMap, i: number, j: number, t: number): Vec3 =>
  [0, 1, 2].map((k) => m.origin[k] + m.r[k] * (i + 0.5) * m.h + m.u[k] * (j + 0.5) * m.h + m.d[k] * t) as Vec3;
// The pixel and depth of a point in a map.
function project(m: DepthMap, p: ArrayLike<number>) {
  const q = [p[0] - m.origin[0], p[1] - m.origin[1], p[2] - m.origin[2]];
  return { i: dot(q, m.r) / m.h - 0.5, j: dot(q, m.u) / m.h - 0.5, t: dot(q, m.d) };
}

function components(mask: Uint8Array, W: number, H: number): number[][] {
  const seen = new Uint8Array(W * H),
    out: number[][] = [];
  for (let s = 0; s < W * H; s++) {
    if (!mask[s] || seen[s]) continue;
    const list = [s];
    seen[s] = 1;
    for (let k = 0; k < list.length; k++) {
      const p = list[k],
        i = p % W;
      for (const q of [i > 0 ? p - 1 : -1, i < W - 1 ? p + 1 : -1, p - W, p + W])
        if (q >= 0 && q < W * H && mask[q] && !seen[q]) {
          seen[q] = 1;
          list.push(q);
        }
    }
    out.push(list);
  }
  return out;
}
// Pixels that can get out to the picture's edge through pixels that are not blocked.
function reachEdge(blocked: Uint8Array, W: number, H: number): Uint8Array {
  const out = new Uint8Array(W * H),
    st: number[] = [];
  const go = (p: number) => {
    if (!blocked[p] && !out[p]) {
      out[p] = 1;
      st.push(p);
    }
  };
  for (let i = 0; i < W; i++) {
    go(i);
    go((H - 1) * W + i);
  }
  for (let j = 0; j < H; j++) {
    go(j * W);
    go(j * W + W - 1);
  }
  while (st.length) {
    const p = st.pop()!,
      i = p % W;
    if (i > 0) go(p - 1);
    if (i < W - 1) go(p + 1);
    if (p >= W) go(p - W);
    if (p < (H - 1) * W) go(p + W);
  }
  return out;
}

interface Pit {
  view: string;
  map: DepthMap;
  mask: Uint8Array;
  rim: number;
  /** The near side of the rim (a quarter of it is nearer): where glass across the opening would be. */
  rimNear: number;
  px: number[];
  touchesFloor: boolean;
  touchesEnd: boolean;
}
// What is seen deeper than the rim round it, in one view. sealFloor (the
// side views): the floor line and the car's ends count as rim, so an arch is
// closed in.
function pits(m: DepthMap, view: string, box: Box, sealFloor: boolean): Pit[] {
  const { W, H, D, h } = m;
  const jump = 2.5; // what is seen through an opening lies at least this much deeper than its rim
  // 1: the floor; 2: the car's ends.
  const seal = new Uint8Array(W * H);
  if (sealFloor) {
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const p = pixelPoint(m, i, j, 0);
        if (p[2] < box.min[2] + h * 1.5) seal[j * W + i] = 1;
        else if (p[0] < box.min[0] + h * 0.5 || p[0] > box.max[0] - h * 0.5) seal[j * W + i] = 2;
      }
    // Under the lower edge, where it comes within 3 mm of the floor: a sill
    // that sits a little higher than the lowest point (a body not quite level,
    // or not quite the same both sides) would otherwise leave a gap along the
    // floor that joins an arch to the car's end.
    const low = new Float32Array(W).fill(Infinity),
      zAt = new Float32Array(H);
    for (let j = 0; j < H; j++) zAt[j] = pixelPoint(m, 0, j, 0)[2];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) if (Number.isFinite(D[j * W + i]) && zAt[j] < low[i]) low[i] = zAt[j];
    for (let i = 0; i < W; i++)
      if (low[i] < box.min[2] + 3) for (let j = 0; j < H; j++) if (zAt[j] < low[i] && !seal[j * W + i]) seal[j * W + i] = 1;
  }
  // The main body: the visible surface, joined wherever neighbouring pixels
  // run on smoothly (the step between them no more than its own slope gives).
  // Where the depth jumps, another surface begins.
  const tn = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++) {
    if (!Number.isFinite(D[p])) continue;
    const c = Math.abs(m.N[p * 3] * m.d[0] + m.N[p * 3 + 1] * m.d[1] + m.N[p * 3 + 2] * m.d[2]);
    tn[p] = Math.sqrt(Math.max(0, 1 - c * c)) / Math.max(c, 0.08);
  }
  const parent = new Int32Array(W * H);
  for (let p = 0; p < W * H; p++) parent[p] = p;
  const find = (p: number): number => {
    while (parent[p] !== p) {
      parent[p] = parent[parent[p]];
      p = parent[p];
    }
    return p;
  };
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const p = j * W + i;
      if (seal[p] || !Number.isFinite(D[p])) continue;
      for (const q of [i + 1 < W ? p + 1 : -1, j + 1 < H ? p + W : -1]) {
        if (q < 0 || seal[q] || !Number.isFinite(D[q])) continue;
        if (Math.abs(D[p] - D[q]) <= h * Math.min(tn[p], tn[q]) * 1.5 + 0.25) {
          const a = find(p),
            b = find(q);
          if (a !== b) parent[a] = b;
        }
      }
    }
  const count = new Map<number, number>();
  for (let p = 0; p < W * H; p++)
    if (!seal[p] && Number.isFinite(D[p])) {
      const r = find(p);
      count.set(r, (count.get(r) ?? 0) + 1);
    }
  let main = -1,
    best = 0;
  for (const [r, n] of count)
    if (n > best) {
      best = n;
      main = r;
    }
  const body = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) if (seal[p] || (Number.isFinite(D[p]) && find(p) === main)) body[p] = 1;
  // Holes in the body: what is not body and cannot get out to the picture's edge.
  const out = reachEdge(body, W, H);
  const mask = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) if (!body[p] && !out[p]) mask[p] = 1;
  // Only holes deeper than the body round them (not a mirror, a badge, a shallow recess).
  for (const list of components(mask, W, H)) {
    const own = new Set(list),
      rimD: number[] = [];
    for (const p of list) for (const q of [p - 1, p + 1, p - W, p + W]) if (q >= 0 && q < W * H && !own.has(q) && body[q] && !seal[q]) rimD.push(D[q]);
    rimD.sort((a, b) => a - b);
    const rim = rimD.length ? rimD[Math.floor(rimD.length * 0.75)] : -Infinity;
    let deep = 0;
    for (const p of list) if (!Number.isFinite(D[p]) || D[p] > rim + jump) deep++;
    if (deep < list.length * 0.5) for (const p of list) mask[p] = 0;
  }
  // Thin strips (along the floor line, a panel gap) are not openings: opened by a couple of pixels.
  const R = Math.max(2, Math.round(0.35 / h));
  const morph = (src: Uint8Array, erode: boolean) => {
    const tmp = new Uint8Array(W * H),
      res = new Uint8Array(W * H);
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        let v = erode ? 1 : 0;
        for (let d = -R; d <= R; d++) {
          const x = i + d,
            s = x >= 0 && x < W ? src[j * W + x] : 0;
          if (erode ? !s : s) {
            v = erode ? 0 : 1;
            break;
          }
        }
        tmp[j * W + i] = v;
      }
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        let v = erode ? 1 : 0;
        for (let d = -R; d <= R; d++) {
          const y = j + d,
            s = y >= 0 && y < H ? tmp[y * W + i] : 0;
          if (erode ? !s : s) {
            v = erode ? 0 : 1;
            break;
          }
        }
        res[j * W + i] = v;
      }
    return res;
  };
  const opened = morph(morph(mask, true), false);
  for (let p = 0; p < W * H; p++) mask[p] &= opened[p];
  const minPx = Math.max(6, (1.5 / h) ** 2);
  const found: Pit[] = [];
  for (let list of components(mask, W, H)) {
    if (list.length < minPx) continue;
    const own = new Uint8Array(W * H);
    for (const p of list) own[p] = 1;
    let touchesFloor = false,
      touchesEnd = false,
      rimD: number[] = [];
    for (const p of list) {
      const i = p % W,
        j = (p - i) / W;
      for (const [di, dj] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const x = i + di,
          y = j + dj;
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const q = y * W + x;
        if (own[q]) continue;
        if (seal[q]) {
          if (seal[q] === 1) touchesFloor = true;
          else touchesEnd = true;
        } else if (Number.isFinite(D[q])) rimD.push(D[q]);
      }
    }
    if (touchesFloor && sealFloor) {
      // An arch: the columns at least a quarter as tall as its tallest, in one
      // run round the tallest. The low gap under a spoiler or a sill that joins
      // it to the car's end is not part of it.
      const col = new Map<number, number>();
      for (const p of list) col.set(p % W, (col.get(p % W) ?? 0) + 1);
      let top = -1,
        tall = 0;
      for (const [i, n] of col)
        if (n > tall) {
          tall = n;
          top = i;
        }
      let a = top,
        b = top;
      while ((col.get(a - 1) ?? 0) >= tall * 0.25) a--;
      while ((col.get(b + 1) ?? 0) >= tall * 0.25) b++;
      list = list.filter((p) => {
        const i = p % W;
        if (i >= a && i <= b) return true;
        own[p] = 0;
        return false;
      });
      touchesEnd = false;
      for (const p of list) for (const q of [p - 1, p + 1]) if (seal[q] === 2) touchesEnd = true;
    }
    // How deep the rim goes: all but the deepest few pixels round it (one
    // looking past a thin rim far into the car would send a block right through).
    rimD.sort((a, b) => a - b);
    const rim = rimD.length ? rimD[Math.floor((rimD.length - 1) * 0.95)] : -Infinity;
    const rimNear = rimD.length ? rimD[Math.floor((rimD.length - 1) * 0.25)] : -Infinity;
    found.push({ view, map: m, mask: own, rim, rimNear, px: list, touchesFloor, touchesEnd });
  }
  return found;
}

// The way an opening faces: a plane fitted to the rim round it, turned towards the viewer.
function rimFacing(m: DepthMap, mask: Uint8Array) {
  const { W, H, D } = m,
    pts: Vec3[] = [];
  for (let p = 0; p < W * H; p++) {
    if (mask[p] || !Number.isFinite(D[p])) continue;
    const i = p % W,
      j = (p - i) / W;
    let edge = false;
    for (let dj = -2; dj <= 2 && !edge; dj++)
      for (let di = -2; di <= 2 && !edge; di++) {
        const x = i + di,
          y = j + dj;
        if (x >= 0 && y >= 0 && x < W && y < H && mask[y * W + x]) edge = true;
      }
    if (edge) pts.push(pixelPoint(m, i, j, D[p]));
  }
  const c = [0, 1, 2].map((k) => pts.reduce((s, q) => s + q[k], 0) / Math.max(1, pts.length)) as Vec3;
  const C = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const q of pts) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a][b] += (q[a] - c[a]) * (q[b] - c[b]);
  const tr = C[0][0] + C[1][1] + C[2][2] || 1;
  for (let a = 0; a < 3; a++) C[a][a] += tr * 1e-6;
  // The smallest eigenvector, by inverse power iteration.
  const [[a, b, cc], [d, e, f], [g, hh, i]] = C;
  const A = e * i - f * hh,
    B = -(d * i - f * g),
    Cf = d * hh - e * g;
  const det = a * A + b * B + cc * Cf || 1e-30;
  const inv = [
    [A / det, -(b * i - cc * hh) / det, (b * f - cc * e) / det],
    [B / det, (a * i - cc * g) / det, -(a * f - cc * d) / det],
    [Cf / det, -(a * hh - b * g) / det, (a * e - b * d) / det],
  ];
  let v: Vec3 = [-m.d[0], -m.d[1], -m.d[2]];
  for (let it = 0; it < 30; it++) v = norm(inv.map((row) => dot(row, v)));
  if (dot(v, m.d) > 0) v = [-v[0], -v[1], -v[2]];
  return { facing: v, centre: c, pts };
}

const VIEWS: { name: string; d: Vec3; up: Vec3; floor: boolean }[] = [
  { name: 'right', d: [0, -1, 0], up: [0, 0, 1], floor: true },
  { name: 'left', d: [0, 1, 0], up: [0, 0, 1], floor: true },
  { name: 'front', d: [1, 0, 0], up: [0, 0, 1], floor: false },
  { name: 'rear', d: [-1, 0, 0], up: [0, 0, 1], floor: false },
  { name: 'top', d: [0, 0, -1], up: [-1, 0, 0], floor: false },
];
const SNAP = 10; // openings this close to straight on are cut straight along the view

// Whether a pit's mask holds the point (seen in its view), give or take 3 pixels.
function pitCovers(p: Pit, c: Vec3) {
  const q = project(p.map, c),
    i = Math.round(q.i),
    j = Math.round(q.j);
  for (let dj = -3; dj <= 3; dj++)
    for (let di = -3; di <= 3; di++) {
      const x = i + di,
        y = j + dj;
      if (x >= 0 && y >= 0 && x < p.map.W && y < p.map.H && p.mask[y * p.map.W + x]) return true;
    }
  return false;
}
// An arch from the body's lower edge, looked for in its window of a side view:
// what lies deeper than the wing above it (by the same jump as any opening),
// from the floor up to its top. Null when little of the window is that deep.
function archPit(m: DepthMap, view: string, a: Arch, box: Box): Pit | null {
  const { W, H, D } = m;
  const x0 = a.x - a.width / 2 - 1,
    x1 = a.x + a.width / 2 + 1,
    zTop = a.top + 1;
  const inWin = (p: Vec3) => p[0] >= x0 && p[0] <= x1 && p[2] <= zTop;
  const rimD: number[] = [];
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const p = pixelPoint(m, i, j, 0);
      if (p[0] >= x0 && p[0] <= x1 && p[2] > a.top + 0.5 && p[2] < a.top + 2.5 && Number.isFinite(D[j * W + i])) rimD.push(D[j * W + i]);
    }
  if (rimD.length < 8) return null;
  rimD.sort((u, v) => u - v);
  const rim = rimD[Math.floor(rimD.length * 0.75)],
    rimNear = rimD[Math.floor(rimD.length * 0.25)];
  const deep = new Uint8Array(W * H);
  let win = 0;
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const p = pixelPoint(m, i, j, 0);
      if (!inWin(p) || p[2] < box.min[2]) continue;
      win++;
      const q = j * W + i;
      if (!Number.isFinite(D[q]) || D[q] > rim + 2.5) deep[q] = 1;
    }
  let best: number[] = [];
  for (const list of components(deep, W, H)) if (list.length > best.length) best = list;
  if (!win || best.length < win * 0.3) return null;
  const mask = new Uint8Array(W * H);
  for (const q of best) mask[q] = 1;
  return { view, map: m, mask, rim, rimNear, px: best, touchesFloor: true, touchesEnd: false };
}
let archMemo: { mesh: Mesh; arches: Arch[] } | null = null;
let archMesh: Mesh | null = null;
const bodyArches = () => {
  if (!archMesh) return [];
  if (archMemo?.mesh !== archMesh) archMemo = { mesh: archMesh, arches: findArches(archMesh).arches };
  return archMemo.arches;
};

// Every opening of the body, before any wall is chosen.
function findOpenings(mesh: Mesh): Opening[] {
  archMesh = mesh;
  const box = bounds(mesh.positions);
  const cast = rayCasterFacing(mesh.positions, mesh.indices);
  const h = Math.max(...box.size) / 700;
  type Raw = Pit & { facing: Vec3; centre: Vec3; angle: number; rimPts: Vec3[] };
  const raw: Raw[] = [];
  // The skin seen from outside: in each view (one bit each), what is seen anywhere but through an opening.
  const seen = new Uint8Array(mesh.indices.length / 3);
  for (const [vi, v] of VIEWS.entries()) {
    const m = depthMap(cast, box, v.d, v.up, h);
    const found = pits(m, v.name, box, v.floor);
    // An arch the pits miss (its well wall runs on smoothly into the body round
    // it, so it is taken for the body): found from the body's lower edge, as the
    // chassis finds its arches, and looked for again in its own window.
    if (v.floor)
      for (const a of bodyArches()) {
        if (a.open || found.some((p) => pitCovers(p, [a.x, 0, box.min[2] + (a.top - box.min[2]) * 0.4]))) continue;
        const p = archPit(m, v.name, a, box);
        if (p) found.push(p);
      }
    const through = new Uint8Array(m.W * m.H);
    for (const f of found) for (const p of f.px) through[p] = 1;
    // (Pixels next to an opening count as through it: its own rim.)
    for (let p = 0; p < m.W * m.H; p++) {
      if (m.T[p] < 0 || through[p]) continue;
      const i = p % m.W;
      if ((i > 0 && through[p - 1]) || (i < m.W - 1 && through[p + 1]) || (p >= m.W && through[p - m.W]) || (p + m.W < m.W * m.H && through[p + m.W])) continue;
      seen[m.T[p]] |= 1 << vi;
    }
    for (const f of found) {
      const { facing, centre, pts } = rimFacing(m, f.mask);
      raw.push({ ...f, facing, centre, angle: (Math.acos(Math.min(1, -dot(facing, m.d))) * 180) / Math.PI, rimPts: pts });
    }
  }
  // The same opening seen in more than one view: the true side wins, then the view it faces most squarely.
  const inMask = (a: Raw, c: Vec3) => {
    const q = project(a.map, c),
      i = Math.round(q.i),
      j = Math.round(q.j);
    for (let dj = -3; dj <= 3; dj++)
      for (let di = -3; di <= 3; di++) {
        const x = i + di,
          y = j + dj;
        if (x >= 0 && y >= 0 && x < a.map.W && y < a.map.H && a.mask[y * a.map.W + x]) return true;
      }
    return false;
  };
  const size = (a: Raw) => Math.sqrt(a.px.length) * a.map.h;
  const same = (a: Raw, b: Raw) => Math.hypot(a.centre[0] - b.centre[0], a.centre[1] - b.centre[1], a.centre[2] - b.centre[2]) < Math.max(size(a), size(b)) * 0.6 && (inMask(a, b.centre) || inMask(b, a.centre));
  const isSide = (f: Raw) => f.view === 'left' || f.view === 'right';
  const order = raw.map((_, k) => k).sort((a, b) => Number(isSide(raw[b])) - Number(isSide(raw[a])) || raw[a].angle - raw[b].angle);
  const kept: Raw[] = [];
  for (const k of order) if (!kept.some((q) => same(raw[k], q))) kept.push(raw[k]);
  const out: Opening[] = [];
  for (const f of kept) {
    const side = isSide(f);
    let kind: OpeningKind = side ? (f.touchesFloor && size(f) > box.size[0] * 0.08 ? 'arch' : 'side window') : (f.view as OpeningKind);
    let map = f.map,
      mask = f.mask,
      rim = f.rim,
      rimNear = f.rimNear;
    // Not straight on (front, rear, top) by more than the snap: looked at again along its own facing.
    if (!side && f.angle > SNAP) {
      const lo = [0, 1, 2].map((c) => Math.min(...f.rimPts.map((q) => q[c])) - 4),
        hi = [0, 1, 2].map((c) => Math.max(...f.rimPts.map((q) => q[c])) + 4);
      const dir: Vec3 = [-f.facing[0], -f.facing[1], -f.facing[2]];
      const m2 = depthMap(cast, box, dir, Math.abs(dir[2]) > 0.9 ? [-1, 0, 0] : [0, 0, 1], h * 0.75, { min: lo, max: hi });
      const c2 = project(m2, f.centre);
      let best: Pit | null = null,
        bd = Infinity;
      for (const p of pits(m2, 'own facing', box, false))
        for (const q of p.px) {
          const i = q % m2.W,
            dd = Math.hypot(i - c2.i, (q - i) / m2.W - c2.j);
          if (dd < bd) {
            bd = dd;
            best = p;
          }
        }
      // Only the same opening seen again: near its centre, and not much smaller
      // (a small pit beside it would leave the opening itself uncut).
      if (best && bd * m2.h < 6 && best.px.length * m2.h ** 2 >= f.px.length * h ** 2 * 0.5) {
        map = m2;
        mask = best.mask;
        rim = best.rim;
        rimNear = best.rimNear;
        kind = 'angled';
      }
    }
    let n = 0,
      i0 = Infinity,
      i1 = -Infinity,
      j0 = Infinity,
      j1 = -Infinity;
    for (let p = 0; p < mask.length; p++)
      if (mask[p]) {
        n++;
        const i = p % map.W,
          j = (p - i) / map.W;
        i0 = Math.min(i0, i);
        i1 = Math.max(i1, i);
        j0 = Math.min(j0, j);
        j1 = Math.max(j1, j);
      }
    const o: Opening = {
      key: '',
      kind,
      view: kind === 'angled' ? 'own facing' : f.view,
      map,
      mask,
      rim,
      rimNear,
      front: 0,
      facing: f.facing,
      angle: f.angle,
      pixels: n,
      widthMM: (i1 - i0 + 1) * map.h,
      heightMM: (j1 - j0 + 1) * map.h,
      centre: f.centre,
    };
    if (f.touchesEnd && side) o.dropped = 'under an overhang at the end of the car';
    o.foundIn = f.view;
    // The views across it: for an arch or a side window, from above; for an
    // opening on top, from the sides and the ends; at the front or the rear,
    // from the sides and above. One at an angle (a windscreen): the views at
    // least 70° from the way it faces (from the sides, not from the front).
    const bit = (name: string) => 1 << VIEWS.findIndex((v) => v.name === name);
    o.guardBy = 0;
    if (kind === 'angled')
      VIEWS.forEach((v, vi) => {
        if (Math.abs(dot(v.d, o.facing)) < 0.35) o.guardBy! |= 1 << vi;
      });
    else o.guardBy = side ? bit('top') : f.view === 'top' ? bit('left') | bit('right') | bit('front') | bit('rear') : bit('left') | bit('right') | bit('top');
    out.push(o);
  }
  // The underside: from below, what the car's lower edge closes in (the
  // arches count as edge). The edge is what lies within B of the bottom; B is
  // raised step by step, and each part of the underside is taken at the
  // lowest B that closes it in.
  {
    const m = depthMap(cast, box, [0, 0, 1], [-1, 0, 0], h);
    const { W, H, D } = m;
    let D0 = Infinity,
      foot = 0;
    for (let p = 0; p < W * H; p++)
      if (Number.isFinite(D[p])) {
        D0 = Math.min(D0, D[p]);
        foot++;
      }
    const arches = out.filter((o) => o.kind === 'arch' && !o.dropped).map((o) => place(o, null, 1, box));
    const inArch = new Uint8Array(W * H);
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const p = pixelPoint(m, i, j, D0 + 0.3);
        if (arches.some((o) => inSeal(o, p))) inArch[j * W + i] = 1;
      }
    const hole = new Uint8Array(W * H),
      baseAt = new Float32Array(W * H);
    let n = 0,
      rimAll = 0;
    // Up to half the car's height: a notch in the lower edge (where a chassis
    // or an axle comes through) only closes in once B passes the notch's top.
    for (const B of [0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20].filter((x) => x < box.size[2] * 0.5)) {
      const low = new Uint8Array(W * H);
      for (let p = 0; p < W * H; p++) low[p] = inArch[p] || (Number.isFinite(D[p]) && D[p] < D0 + B) ? 1 : 0;
      const outside = reachEdge(low, W, H);
      const fresh = new Uint8Array(W * H);
      for (let p = 0; p < W * H; p++) if (!low[p] && !outside[p] && !hole[p]) fresh[p] = 1;
      for (const list of components(fresh, W, H)) {
        if (list.length < Math.max(30, foot * 0.002)) continue;
        for (const p of list) {
          hole[p] = 1;
          baseAt[p] = D0 + B;
        }
        n += list.length;
        rimAll = Math.max(rimAll, D0 + B);
      }
    }
    // Always there: a slot car body is open underneath, a closed floor too.
    if (foot) {
      const { facing, centre } = rimFacing(m, hole);
      out.push({ key: '', kind: 'underside', view: 'below', map: m, mask: hole, rim: rimAll, rimNear: rimAll, front: 0, facing, angle: 0, pixels: n, widthMM: box.size[0], heightMM: box.size[1], centre, baseAt });
    }
  }
  // Each block starts just in front of the nearest the car comes in its view.
  for (const q of out) {
    let lo = Infinity;
    for (let p = 0; p < q.map.W * q.map.H; p++) if (q.map.D[p] < lo) lo = q.map.D[p];
    q.front = lo - 0.3;
  }
  // Keys that stay the same for the same body: the kind, the view and where it is.
  const used = new Set<string>();
  for (const q of out) {
    let k = `${q.kind}:${q.view}:${q.centre.map((v) => Math.round(v)).join(',')}`;
    while (used.has(k)) k += '+';
    used.add(k);
    q.key = k;
  }
  seenMemo = { mesh, seen };
  return out;
}
// The skin seen from outside, per triangle (one bit per view), for the last body.
let seenMemo: { mesh: Mesh; seen: Uint8Array } | null = null;

/** The depth an opening gets unless the user chooses another. */
export function defaultDepth(kind: OpeningKind): OpeningDepth | null {
  return kind === 'arch' || kind === 'side window' ? 'centre' : kind === 'underside' ? null : 'wall';
}
function depthOf(o: Opening, depth: OpeningDepth, wall: number, box: Box): number {
  if (depth === 'centre') return project(o.map, [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]).t;
  if (depth === 'across') {
    let far = -Infinity;
    for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) far = Math.max(far, project(o.map, [x, y, z]).t);
    return far + 0.5;
  }
  return o.rim + wall + 1;
}
// An opening placed for a wall and a choice: how deep its block goes.
function place(o: Opening, choice: OpeningChoice | null, wall: number, box: Box, floor = true): Placed {
  if (o.kind !== 'underside') {
    const depth = choice?.depth ?? defaultDepth(o.kind)!;
    return { ...o, depth, deep: depthOf(o, depth, wall, box) };
  }
  // The underside: sealed a wall (and a millimetre) above the lower edge; cut
  // open inside the car's outline pulled in by the wall, so the wall stays
  // full down to the floor line.
  const { W, H, D, h } = o.map;
  const deepAt = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++) if (o.mask[p]) deepAt[p] = o.baseAt![p] + wall + 1;
  const foot = new Uint8Array(W * H);
  for (let p = 0; p < W * H; p++) foot[p] = Number.isFinite(D[p]) ? 1 : 0;
  const outside = reachEdge(foot, W, H);
  // Pulled in by the wall, measured straight (not pixel by pixel along the
  // rows, which comes out pixels too far on a slant, in steps): so the cut's
  // edge runs parallel to the car's.
  const rIn = (wall + 0.3) / h;
  const dist = distanceTo((p) => outside[p] === 1, [W, H, 1]);
  let D0 = Infinity;
  for (let p = 0; p < W * H; p++) if (D[p] < D0) D0 = D[p];
  // Outside the opening itself a closed floor is cut open: through the wall,
  // wherever the bottom faces down and lies low (within a sixth of the car's
  // height of its lowest point) a wall's width all round. A side that tucks
  // in under the car does not face down, and stays.
  const floorBand = Math.max(1, (box.max[2] - box.min[2]) / 6);
  // Which way the bottom faces, evened out over about a millimetre: a body
  // made of flat triangles turns in steps, a row of triangles at a time, and
  // the edge of the floor's cut would step with them. Only neighbours on the
  // same surface count (at about the same depth): a part lower down, like a
  // valance in front of the floor, is never mixed with the floor behind it.
  const facing = new Float32Array(W * H);
  {
    const ok = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++)
      if (Number.isFinite(D[p])) {
        ok[p] = 1;
        facing[p] = Math.abs(o.map.N[p * 3 + 2]);
      }
    const r = Math.max(1, Math.round(0.6 / h));
    const run = (along: boolean) => {
      const out = new Float32Array(W * H);
      for (let p = 0; p < W * H; p++) {
        if (!ok[p]) continue;
        const i = p % W,
          j = (p - i) / W;
        let sum = 0,
          n = 0;
        for (let k = -r; k <= r; k++) {
          const a = along ? i + k : i,
            b = along ? j : j + k;
          if (a < 0 || b < 0 || a >= W || b >= H) continue;
          const q = b * W + a;
          // (Same surface: no further in depth than a 45° slope and a bit.)
          if (!ok[q] || Math.abs(D[q] - D[p]) > 0.3 + Math.abs(k) * h) continue;
          sum += facing[q];
          n++;
        }
        out[p] = sum / n;
      }
      facing.set(out);
    };
    for (let pass = 0; pass < 2; pass++) {
      run(true);
      run(false);
    }
  }
  // The floor: low and facing down, in one stretch with no sudden jump in
  // depth (a step up from a valance, a bumper or a sill to the car behind
  // it). Only a large stretch is a floor to cut open (a tenth of the car's
  // outline from below, or more): the underside of a valance, a bumper or a
  // sill also faces down and lies low, and must stay.
  const isFloor = new Uint8Array(W * H);
  if (floor) {
    const cand = new Uint8Array(W * H);
    let footN = 0;
    for (let p = 0; p < W * H; p++) {
      if (Number.isFinite(D[p])) footN++;
      if (!o.mask[p] && D[p] < D0 + floorBand && facing[p] > 0.85) cand[p] = 1;
    }
    const jump = 0.5 + h;
    const seen = new Uint8Array(W * H);
    for (let s = 0; s < W * H; s++) {
      if (!cand[s] || seen[s]) continue;
      const part = [s];
      seen[s] = 1;
      for (let k = 0; k < part.length; k++) {
        const p = part[k],
          i = p % W,
          j = (p - i) / W;
        for (const q of [i + 1 < W ? p + 1 : -1, i > 0 ? p - 1 : -1, j + 1 < H ? p + W : -1, j > 0 ? p - W : -1])
          if (q >= 0 && cand[q] && !seen[q] && Math.abs(D[p] - D[q]) <= jump) {
            seen[q] = 1;
            part.push(q);
          }
      }
      if (part.length >= footN * 0.1) for (const p of part) isFloor[p] = 1;
    }
  }
  // (A jump in depth inside the floor is an edge too: the cut keeps a wall's width from it.)
  const floorAt = distanceTo((p) => {
    if (o.mask[p]) return false;
    if (!isFloor[p]) return true;
    const i = p % W,
      j = (p - i) / W;
    for (const q of [i + 1 < W ? p + 1 : -1, i > 0 ? p - 1 : -1, j + 1 < H ? p + W : -1, j > 0 ? p - W : -1])
      if (q >= 0 && isFloor[q] && Math.abs(D[p] - D[q]) > 0.5 + h) return true;
    return false;
  }, [W, H, 1]);
  const cutMask = new Uint8Array(W * H),
    cutDeepAt = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++)
    if (!outside[p] && dist[p] >= rIn && (o.mask[p] || floorAt[p] >= rIn)) {
      cutMask[p] = 1;
      // (Not in steps: the cut's roof follows the floor smoothly.)
      cutDeepAt[p] = o.mask[p] ? o.baseAt![p] + 1 : D[p] + wall + 0.5;
    }
  return { ...o, depth: null, deep: o.rim + wall + 1, deepAt, cutMask, cutDeepAt };
}
// Inside an opening's seal: within its outline, from in front of the car to its depth.
function inSeal(o: Placed, p: ArrayLike<number>, slack = 0) {
  const { i, j, t } = project(o.map, p);
  const x = Math.round(i),
    y = Math.round(j);
  if (x < 0 || y < 0 || x >= o.map.W || y >= o.map.H || !o.mask[y * o.map.W + x]) return false;
  return t >= o.front - slack && t <= (o.deepAt ? o.deepAt[y * o.map.W + x] : o.deep);
}
// Inside what an opening's block cuts away (the underside: its cut, pulled in by the wall).
function inCut(o: Placed, p: ArrayLike<number>, slack = 0) {
  if (!o.cutMask) return inSeal(o, p, slack);
  const { i, j, t } = project(o.map, p);
  const x = Math.round(i),
    y = Math.round(j);
  if (x < 0 || y < 0 || x >= o.map.W || y >= o.map.H || !o.cutMask[y * o.map.W + x]) return false;
  return t >= o.front - slack && t <= o.cutDeepAt![y * o.map.W + x];
}

// ---------------------------------------------------------------- 2. the outside


// A model that is already hollow, a thin shell closed all round and turned the
// right way out: which of its triangles are its inner skin (1). Null for
// anything else (a solid, a single skin, a model with open edges, whose faces'
// facing cannot be trusted). Kept for the last body.
let innerMemo: { mesh: Mesh; inner: Uint8Array | null } | null = null;
export function innerSkinOf(mesh: Mesh): Uint8Array | null {
  if (innerMemo?.mesh === mesh) return innerMemo.inner;
  if (!closedOutwards(mesh)) {
    innerMemo = { mesh, inner: null };
    return null;
  }
  const cast = rayCaster(mesh.positions, mesh.indices);
  const wall = wallEstimate(mesh, cast);
  let inner: Uint8Array | null = null;
  if (wall != null && wall < bounds(mesh.positions).size[2] * 0.2) {
    const label = classifySkins(mesh, cast, true);
    inner = new Uint8Array(label.length);
    let any = false;
    for (let f = 0; f < label.length; f++)
      if (label[f] === 0) {
        inner[f] = 1;
        any = true;
      }
    if (!any) inner = null;
  }
  innerMemo = { mesh, inner };
  return inner;
}


// Closed (every edge once each way) and with its faces turned outwards (a volume above 0).
export function closedOutwards(mesh: Mesh) {
  const I = mesh.indices,
    P = mesh.positions;
  const edges = new Map<number, number>();
  const V = P.length / 3;
  for (let f = 0; f < I.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = I[f + k],
        b = I[f + ((k + 1) % 3)];
      const key = a * V + b;
      if (edges.has(key)) return false;
      edges.set(key, 1);
    }
  for (const key of edges.keys()) {
    const a = Math.floor(key / V),
      b = key % V;
    if (!edges.has(b * V + a)) return false;
  }
  let vol = 0;
  for (let f = 0; f < I.length; f += 3) {
    const a = I[f] * 3,
      b = I[f + 1] * 3,
      c = I[f + 2] * 3;
    vol += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return vol > 0;
}

// The triangles (all, or those keep marks) sampled onto the grid, finely enough that the air cannot slip through.
export function rasterise(mesh: Mesh, keep: Uint8Array | null, o: Vec3, h: number, n: readonly number[], out: Uint8Array) {
  const P = mesh.positions,
    I = mesh.indices;
  const [nx, ny] = n;
  for (let f = 0; f < I.length / 3; f++) {
    if (keep && !keep[f]) continue;
    const a = I[f * 3] * 3,
      b = I[f * 3 + 1] * 3,
      c = I[f * 3 + 2] * 3;
    const l = Math.max(
      Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]),
      Math.hypot(P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]),
      Math.hypot(P[c] - P[b], P[c + 1] - P[b + 1], P[c + 2] - P[b + 2]),
    );
    const s = Math.max(1, Math.ceil(l / (h * 0.4)));
    for (let u = 0; u <= s; u++)
      for (let v = 0; v <= s - u; v++) {
        const w = s - u - v;
        const i = Math.floor(((P[a] * w + P[b] * u + P[c] * v) / s - o[0]) / h),
          j = Math.floor(((P[a + 1] * w + P[b + 1] * u + P[c + 1] * v) / s - o[1]) / h),
          k = Math.floor(((P[a + 2] * w + P[b + 2] * u + P[c + 2] * v) / s - o[2]) / h);
        out[(k * ny + j) * nx + i] = 1;
      }
  }
}

// ---------------------------------------------------------------- 3. the wall

// Euclidean distance (in cells) from each cell to the nearest seed cell (Felzenszwalb & Huttenlocher).
export function distanceTo(seed: (g: number) => boolean, n: readonly number[]): Float32Array {
  const [nx, ny, nz] = n,
    sxy = nx * ny,
    N = sxy * nz;
  const g = new Float32Array(N);
  for (let p = 0; p < N; p++) g[p] = seed(p) ? 0 : Infinity;
  const m = Math.max(nx, ny, nz);
  const f = new Float64Array(m),
    d = new Float64Array(m),
    v = new Int32Array(m),
    z = new Float64Array(m + 1);
  const line = (n1: number) => {
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n1; q++) {
      if (f[q] === Infinity) continue;
      if (f[v[k]] === Infinity) {
        v[k] = q;
        continue;
      }
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    if (f[v[0]] === Infinity) {
      d.fill(Infinity, 0, n1);
      return;
    }
    k = 0;
    for (let q = 0; q < n1; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
    }
  };
  const pass = (len: number, stride: number, starts: Iterable<number>) => {
    for (const s0 of starts) {
      for (let q = 0; q < len; q++) f[q] = g[s0 + q * stride];
      line(len);
      for (let q = 0; q < len; q++) g[s0 + q * stride] = d[q];
    }
  };
  pass(nx, 1, (function* () {
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) yield (k * ny + j) * nx;
  })());
  pass(ny, nx, (function* () {
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) yield k * sxy + i;
  })());
  pass(nz, sxy, (function* () {
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) yield j * nx + i;
  })());
  for (let p = 0; p < N; p++) g[p] = Math.sqrt(g[p]);
  return g;
}

// A closed surface round the cells where val > 0 (values at cell centres), by
// marching tetrahedra (each cube cut the same way into six): always closed,
// never folded over itself. Cells on the grid's edge count as outside.
export function isoSurface(val: Float32Array, n: readonly number[], o: Vec3, h: number): Mesh {
  const [nx, ny, nz] = n,
    sxy = nx * ny,
    N = sxy * nz;
  const pos: number[] = [],
    idx: number[] = [];
  const vid = new Map<number, number>();
  const v = (g: number) => {
    const i = g % nx,
      j = ((g - i) / nx) % ny,
      k = Math.floor(g / sxy);
    return i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1 ? -1 : val[g];
  };
  const at = (g: number, c: number) => {
    const i = g % nx,
      j = ((g - i) / nx) % ny,
      k = Math.floor(g / sxy);
    return o[c] + ([i, j, k][c] + 0.5) * h;
  };
  const edgeVert = (a: number, b: number) => {
    const key = a < b ? a * N + b : b * N + a;
    let id = vid.get(key);
    if (id !== undefined) return id;
    // Never right on a grid point: corners of different edges would meet there and pinch the surface.
    const va = v(a),
      t = Math.min(0.999, Math.max(0.001, va / (va - v(b))));
    for (let c = 0; c < 3; c++) pos.push(at(a, c) + (at(b, c) - at(a, c)) * t);
    id = pos.length / 3 - 1;
    vid.set(key, id);
    return id;
  };
  // Facing out: from the inside corners towards the outside ones. Which way
  // a triangle faces is decided on its edges' midpoints (fixed by the grid,
  // never squashed flat), then given to the corners on those edges.
  const mid = (e: number[], c: number) => (at(e[0], c) + at(e[1], c)) / 2;
  const tri = (e1: number[], e2: number[], e3: number[], ins: number[], outs: number[]) => {
    const A = [0, 1, 2].map((c) => mid(e1, c)),
      B = [0, 1, 2].map((c) => mid(e2, c)),
      C = [0, 1, 2].map((c) => mid(e3, c));
    const nrm = cross([B[0] - A[0], B[1] - A[1], B[2] - A[2]], [C[0] - A[0], C[1] - A[1], C[2] - A[2]]);
    let s = 0;
    for (let k = 0; k < 3; k++) s += nrm[k] * (outs.reduce((x, g) => x + at(g, k), 0) / outs.length - ins.reduce((x, g) => x + at(g, k), 0) / ins.length);
    const a = edgeVert(e1[0], e1[1]),
      b = edgeVert(e2[0], e2[1]),
      c = edgeVert(e3[0], e3[1]);
    if (s < 0) idx.push(a, c, b);
    else idx.push(a, b, c);
  };
  const off = [1, nx, sxy];
  const perms = [
    [0, 1],
    [0, 2],
    [1, 0],
    [1, 2],
    [2, 0],
    [2, 1],
  ];
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const g0 = (k * ny + j) * nx + i,
          g7 = g0 + 1 + nx + sxy;
        let inside = 0;
        for (const g of [g0, g0 + 1, g0 + nx, g0 + 1 + nx, g0 + sxy, g0 + 1 + sxy, g0 + nx + sxy, g7]) if (v(g) > 0) inside++;
        if (inside === 0 || inside === 8) continue;
        for (const [a, b] of perms) {
          const t4 = [g0, g0 + off[a], g0 + off[a] + off[b], g7];
          const ins = t4.filter((g) => v(g) > 0),
            outs = t4.filter((g) => v(g) <= 0);
          if (!ins.length || !outs.length) continue;
          if (ins.length !== 2) {
            const lone = ins.length === 1 ? ins[0] : outs[0],
              rest = ins.length === 1 ? outs : ins;
            tri([lone, rest[0]], [lone, rest[1]], [lone, rest[2]], ins, outs);
          } else {
            const [p, q] = ins,
              [r, s] = outs;
            tri([p, r], [p, s], [q, s], ins, outs);
            tri([p, r], [q, s], [q, r], ins, outs);
          }
        }
      }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

// merge: join corners that lie on the same spot (a model's mesh); a grid surface shares its corners already.
export function toSolid(m: Mesh, merge = true): Manifold {
  const w = solids();
  const mesh = new w.Mesh({ numProp: 3, vertProperties: m.positions, triVerts: m.indices });
  if (merge) mesh.merge();
  let s: Manifold;
  try {
    s = new w.Manifold(mesh);
  } catch (e) {
    throw Error(`not a closed solid (${(e as Error).message ?? e})`);
  }
  if (s.status() !== 'NoError' || s.isEmpty()) {
    const why = s.status();
    s.delete();
    throw Error(`not a closed solid (${why})`);
  }
  return s;
}
export function fromSolid(s: Manifold): Mesh {
  const raw = s.getMesh();
  const positions = new Float32Array(raw.numVert * 3);
  for (let i = 0; i < raw.numVert; i++) positions.set(raw.vertProperties.subarray(i * raw.numProp, i * raw.numProp + 3), i * 3);
  return { positions, indices: new Uint32Array(raw.triVerts) };
}

// An opening's cut as outlines, one per depth: smooth curves, not the
// pixels' steps. The picture of the opening is softened by about a pixel and
// its edge traced where the softened picture is half way, between pixels
// (marching squares), so the cut's edge runs as smoothly as the opening's
// own; then grown by most of a pixel so it covers every sealed spot. Where
// the depth varies (the underside), the outline for a depth holds every
// pixel at least that deep: the outermost, the edge that shows, is the
// whole opening, in one smooth curve.
function cutOutlines(o: Placed): { deep: number; cs: CrossSection }[] {
  const { W, H } = o.map;
  const mask = o.cutMask ?? o.mask,
    deepOf = o.cutMask ? o.cutDeepAt! : o.deepAt;
  const depths = new Set<number>();
  for (let p = 0; p < W * H; p++) if (mask[p]) depths.add(deepOf ? deepOf[p] : o.deep);
  const out: { deep: number; cs: CrossSection }[] = [];
  for (const deep of [...depths].sort((a, b) => a - b)) {
    const cs = smoothOutline(o, (p) => mask[p] === 1 && (deepOf ? deepOf[p] : o.deep) >= deep);
    if (cs) out.push({ deep, cs });
  }
  return out;
}
// The smooth outline round the pixels of an opening's picture that pass a test.
function smoothOutline(o: Placed, inside: (p: number) => boolean): CrossSection | null {
  const loops = outlineLoops(o, inside);
  if (!loops) return null;
  const w = solids();
  const raw = new w.CrossSection(loops, 'EvenOdd');
  const cs = raw.offset(o.map.h * 0.8, 'Round');
  raw.delete();
  if (cs.isEmpty()) {
    cs.delete();
    return null;
  }
  return cs;
}
// The smooth outline's loops (in millimetres, in the opening's picture), before it is grown.
function outlineLoops(o: Placed, inside: (p: number) => boolean): [number, number][][] | null {
  const { map } = o,
    { W, H } = map;
  // (A picture with a pixel of room all round, so every outline closes.)
  const W2 = W + 4,
    H2 = H + 4;
  const soft = new Float32Array(W2 * H2),
    tmp = new Float32Array(W2 * H2);
  {
    let any = false;
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        if (inside(j * W + i)) {
          soft[(j + 2) * W2 + i + 2] = 1;
          any = true;
        }
      }
    if (!any) return null;
    // Softened: a small blur, twice along and twice across.
    for (let pass = 0; pass < 2; pass++) {
      for (let j = 0; j < H2; j++)
        for (let i = 0; i < W2; i++) tmp[j * W2 + i] = ((i > 0 ? soft[j * W2 + i - 1] : 0) + soft[j * W2 + i] * 2 + (i < W2 - 1 ? soft[j * W2 + i + 1] : 0)) / 4;
      for (let j = 0; j < H2; j++)
        for (let i = 0; i < W2; i++) soft[j * W2 + i] = ((j > 0 ? tmp[(j - 1) * W2 + i] : 0) + tmp[j * W2 + i] * 2 + (j < H2 - 1 ? tmp[(j + 1) * W2 + i] : 0)) / 4;
    }
    // Traced at one half, between the pixels' middles.
    // Then the line itself evened out over long stretches: along a gentle
    // curve the pixels run straight for many in a row and then step one, and
    // that step must go too. Each round moves every point towards the middle
    // of its neighbours, and never more than a pixel from where it was traced: a real corner
    // stays, only the pixels' steps (never more than a pixel) are ironed out.
    const loops = traceHalf(soft, W2, H2).map((loop) => {
      const n = loop.length;
      let pts = loop.map(([x, y]) => [x, y] as [number, number]);
      const step = (f: number) => {
        pts = pts.map(([x, y], k) => {
          const [ax, ay] = pts[(k + n - 1) % n],
            [bx, by] = pts[(k + 1) % n];
          let nx = x + f * ((ax + bx) / 2 - x),
            ny = y + f * ((ay + by) / 2 - y);
          const [ox, oy] = loop[k];
          const d = Math.hypot(nx - ox, ny - oy);
          if (d > 1) (nx = ox + ((nx - ox) / d) * 1), (ny = oy + ((ny - oy) / d) * 1);
          return [nx, ny] as [number, number];
        });
      };
      // (Plain averaging, many rounds: it irons out every wave shorter than
      // a few millimetres. The pixels' steps along a gentle curve come a
      // millimetre or two apart, and a gentler smoothing that keeps the
      // shape's longer waves keeps those too.)
      for (let pass = 0; pass < 700; pass++) step(0.5);
      return pts.map(([x, y]) => [(x - 2 + 0.5) * map.h, (y - 2 + 0.5) * map.h] as [number, number]);
    });
    return loops.length ? loops : null;
  }
}
// The underside's cut as one solid: the whole cut's smooth outline, pushed up
// to a smooth roof that follows the floor a wall (and a bit) above it,
// instead of blocks in half-millimetre steps, so the line where the cut meets
// the inside of the wall runs as smoothly as the floor itself.
function undersideCut(o: Placed, from = o.front - 0.5): Manifold | null {
  const w = solids();
  const { map } = o,
    { W, H, h } = map;
  const mask = o.cutMask!,
    roof = o.cutDeepAt!;
  const cs = smoothOutline(o, (p) => mask[p] === 1);
  if (!cs) return null;
  // The roof over the pixels round the cut (the outline runs up to about a
  // pixel and a half beyond them): each outside pixel takes the highest of
  // its neighbours, a few rounds out.
  let i0 = W,
    i1 = -1,
    j0 = H,
    j1 = -1,
    top = -Infinity;
  const f = new Float32Array(W * H).fill(NaN);
  for (let p = 0; p < W * H; p++)
    if (mask[p] && Number.isFinite(roof[p])) {
      f[p] = roof[p];
      const i = p % W,
        j = (p - i) / W;
      i0 = Math.min(i0, i);
      i1 = Math.max(i1, i);
      j0 = Math.min(j0, j);
      j1 = Math.max(j1, j);
      top = Math.max(top, roof[p]);
    }
  if (i1 < 0) {
    cs.delete();
    return null;
  }
  let low = Infinity;
  for (let p = 0; p < W * H; p++) if (mask[p] && Number.isFinite(roof[p])) low = Math.min(low, roof[p]);
  from = Math.min(from, low - 0.5);
  const pad = 4;
  i0 = Math.max(0, i0 - pad);
  j0 = Math.max(0, j0 - pad);
  i1 = Math.min(W - 1, i1 + pad);
  j1 = Math.min(H - 1, j1 + pad);
  for (let round = 0; round < pad + 6; round++) {
    const g = f.slice();
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const p = j * W + i;
        if (!Number.isNaN(f[p])) continue;
        let best = NaN;
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          const a = i + di,
            b = j + dj;
          if (a < 0 || b < 0 || a >= W || b >= H) continue;
          const v = f[b * W + a];
          if (!Number.isNaN(v) && !(v <= best)) best = v;
        }
        g[p] = best;
      }
    f.set(g);
  }
  // A block on the grid of pixel middles: the roof on top, flat underneath.
  const nx = i1 - i0 + 1;
  const pos: number[] = [];
  const tri: number[] = [];
  const at = (i: number, j: number) => (j - j0) * nx + (i - i0);
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      const v = f[j * W + i];
      pos.push((i + 0.5) * h, (j + 0.5) * h, (Number.isNaN(v) ? from + 0.1 : v) - from);
    }
  for (let j = j0; j < j1; j++)
    for (let i = i0; i < i1; i++) {
      const a = at(i, j),
        b = at(i + 1, j),
        c = at(i + 1, j + 1),
        d = at(i, j + 1);
      tri.push(a, b, c, a, c, d);
    }
  // Underneath: the ring round the edge, at the bottom, fanned from a middle point.
  const ring: number[] = [];
  for (let i = i0; i < i1; i++) ring.push(at(i, j0));
  for (let j = j0; j < j1; j++) ring.push(at(i1, j));
  for (let i = i1; i > i0; i--) ring.push(at(i, j1));
  for (let j = j1; j > j0; j--) ring.push(at(i0, j));
  const base = pos.length / 3;
  for (const k of ring) pos.push(pos[k * 3], pos[k * 3 + 1], 0);
  const mid = pos.length / 3;
  pos.push(((i0 + i1) / 2 + 0.5) * h, ((j0 + j1) / 2 + 0.5) * h, 0);
  const n = ring.length;
  for (let k = 0; k < n; k++) {
    const a = ring[k],
      b = ring[(k + 1) % n],
      A = base + k,
      B = base + ((k + 1) % n);
    // The side: top edge a→b runs with the block on its left.
    tri.push(b, a, A, b, A, B);
    tri.push(mid, B, A);
  }
  const mesh = new w.Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: new Uint32Array(tri) });
  let block = new w.Manifold(mesh);
  if (block.volume() < 0) {
    // (Wound the other way: turn it round.)
    for (let k = 0; k < tri.length; k += 3) [tri[k + 1], tri[k + 2]] = [tri[k + 2], tri[k + 1]];
    block.delete();
    block = new w.Manifold(new w.Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts: new Uint32Array(tri) }));
  }
  const ext = w.Manifold.extrude(cs, top - from + 1);
  cs.delete();
  const local = ext.intersect(block);
  ext.delete();
  block.delete();
  const { r, u, d } = map;
  const T = [0, 1, 2].map((k) => map.origin[k] + d[k] * from);
  const out = local.transform([r[0], r[1], r[2], 0, u[0], u[1], u[2], 0, d[0], d[1], d[2], 0, T[0], T[1], T[2], 1]);
  local.delete();
  return out;
}
// The closed lines where a picture (values on a grid) is one half: marching
// squares, each crossing put where the values between two neighbours pass
// one half, so the lines are smooth. In pixel units.
function traceHalf(v: Float32Array, W: number, H: number): [number, number][][] {
  const at = (i: number, j: number) => v[j * W + i] - 0.5;
  // A crossing on an edge, keyed by the edge.
  const pts = new Map<number, [number, number]>();
  const hKey = (i: number, j: number) => (j * W + i) * 2; // from (i,j) to (i+1,j)
  const vKey = (i: number, j: number) => (j * W + i) * 2 + 1; // from (i,j) to (i,j+1)
  const cross = (k: number, i: number, j: number, horizontal: boolean): number => {
    if (!pts.has(k)) {
      const a = at(i, j),
        b = horizontal ? at(i + 1, j) : at(i, j + 1);
      const t = a / (a - b);
      pts.set(k, horizontal ? [i + t, j] : [i, j + t]);
    }
    return k;
  };
  const next = new Map<number, number>();
  for (let j = 0; j < H - 1; j++)
    for (let i = 0; i < W - 1; i++) {
      const a = at(i, j) > 0,
        b = at(i + 1, j) > 0,
        c = at(i + 1, j + 1) > 0,
        d = at(i, j + 1) > 0;
      const top = () => cross(hKey(i, j), i, j, true),
        right = () => cross(vKey(i + 1, j), i + 1, j, false),
        bottom = () => cross(hKey(i, j + 1), i, j + 1, true),
        left = () => cross(vKey(i, j), i, j, false);
      // Each segment runs with the inside on its left.
      const seg = (p: number, q: number) => next.set(p, q);
      const code = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0);
      const centre = (at(i, j) + at(i + 1, j) + at(i + 1, j + 1) + at(i, j + 1)) / 4 > 0;
      switch (code) {
        case 1: seg(left(), top()); break;
        case 2: seg(top(), right()); break;
        case 3: seg(left(), right()); break;
        case 4: seg(right(), bottom()); break;
        case 5: if (centre) { seg(left(), bottom()); seg(right(), top()); } else { seg(left(), top()); seg(right(), bottom()); } break;
        case 6: seg(top(), bottom()); break;
        case 7: seg(left(), bottom()); break;
        case 8: seg(bottom(), left()); break;
        case 9: seg(bottom(), top()); break;
        case 10: if (centre) { seg(top(), left()); seg(bottom(), right()); } else { seg(top(), right()); seg(bottom(), left()); } break;
        case 11: seg(bottom(), right()); break;
        case 12: seg(right(), left()); break;
        case 13: seg(right(), top()); break;
        case 14: seg(top(), left()); break;
      }
    }
  const loops: [number, number][][] = [];
  const used = new Set<number>();
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop: [number, number][] = [];
    let k: number | undefined = start;
    while (k != null && !used.has(k)) {
      used.add(k);
      loop.push(pts.get(k)!);
      k = next.get(k);
    }
    if (loop.length >= 3) loops.push(loop);
  }
  return loops;
}
// The outline pushed along the view, from in front of the car to its depth, as a solid in the car frame.
function prism(o: Placed, cs: CrossSection, deep: number, from = o.front - 0.5): Manifold {
  const w = solids();
  const t0 = from;
  const ext = w.Manifold.extrude(cs, deep - t0 + 0.3);
  const { r, u, d, origin } = o.map;
  const T = [0, 1, 2].map((k) => origin[k] + d[k] * t0);
  const out = ext.transform([r[0], r[1], r[2], 0, u[0], u[1], u[2], 0, d[0], d[1], d[2], 0, T[0], T[1], T[2], 1]);
  ext.delete();
  return out;
}

/** What the stepped Hollow says about its result. */
export interface SteppedHollowInfo {
  method: 'stepped';
  /** The openings cut, by kind. */
  openings: Partial<Record<OpeningKind, number>>;
  /** Openings the user left out. */
  leftOut: number;
  /** Triangles of the old inside that went. */
  removed: number;
  /** Points tested inside the openings' blocks, and how many of them were still in the shell (should be none). */
  blockPoints: number;
  blockLeft: number;
  /** Share of the outer skin still exactly where it was (away from the openings' cut edges). */
  skinKept: number;
  /** Loose bits dropped. */
  loose: number;
  /** A narrowest gap under the usual let the air into the car (through a seam wider than it): much of the old inside was taken for the outside. */
  leaked?: boolean;
}

// The work that does not depend on the user's choices, kept for the last body seen.
let memo: { mesh: Mesh; openings: Opening[] } | null = null;
function openingsOf(mesh: Mesh): Opening[] {
  if (memo?.mesh !== mesh) memo = { mesh, openings: findOpenings(mesh) };
  return memo.openings;
}

/**
 * Slabs that close the slit between the outer skin and the car's inside.
 * The inside is built a hair behind the outer skin (so it never shows through
 * it); where the model's own skin is thinner than that hair (a bonnet
 * modelled as a sheet of nothing), a slit of air is left between the skin and
 * the wall under it, and the two never join. A thin slab behind each such bit
 * of skin closes it: only where the skin's back is no outer skin itself (a
 * fin with the outside on both faces is left as it is) and the car's inside
 * lies behind. outward: per triangle, 1 outer skin facing as wound, -1 facing
 * the other way, 0 not outer skin. inside: whether a grid cell is the car's
 * inside. Options: deep, how far in the slab goes (past where the inside
 * starts); thin, the thickest skin that gets one; backOuter, the skin's back
 * may be outer skin too, as long as the car's inside lies behind it; most,
 * the most faces that get one (with more, none do: joining that many runs
 * the geometry library out of memory on finely detailed models).
 * Null when there is nothing to close.
 */
export function slitSlabs(mesh: Mesh, outward: (f: number) => number, inside: (g: number) => boolean, grid: { n: readonly number[]; o: Vec3 | number[]; h: number }, { deep = 0.08, thin = 0.1, backOuter = false, most = Infinity } = {}): Manifold | null {
  const w = solids();
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const { n, o, h } = grid;
  const [nx, ny, nz] = n;
  const cast = rayCasterFacing(P, I);
  // The faces that get one, with the direction into the car.
  const picked: { f: number; nv: number[] }[] = [];
  for (let f = 0; f < F; f++) {
    const side = outward(f);
    if (!side) continue;
    const a = I[f * 3] * 3,
      b = I[f * 3 + 1] * 3,
      c = I[f * 3 + 2] * 3;
    const nn = cross([P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]]);
    const l = Math.hypot(...nn);
    if (l < 1e-9) continue;
    const nv = nn.map((x) => (x / l) * side);
    const ctr = [0, 1, 2].map((k) => (P[a + k] + P[b + k] + P[c + k]) / 3);
    const back = cast([ctr[0] - nv[0] * 1e-4, ctr[1] - nv[1] * 1e-4, ctr[2] - nv[2] * 1e-4], [-nv[0], -nv[1], -nv[2]]);
    if (!back || back.t >= thin || (!backOuter && outward(back.f))) continue;
    // (A cell further in than the slab: the cell's centre, not the point, is what is tested.)
    const at = [ctr[0] - nv[0] * (deep + 0.05 + h), ctr[1] - nv[1] * (deep + 0.05 + h), ctr[2] - nv[2] * (deep + 0.05 + h)];
    const gi = Math.floor((at[0] - o[0]) / h),
      gj = Math.floor((at[1] - o[1]) / h),
      gk = Math.floor((at[2] - o[2]) / h);
    if (gi < 0 || gj < 0 || gk < 0 || gi >= nx || gj >= ny || gk >= nz || !inside((gk * ny + gj) * nx + gi)) continue;
    picked.push({ f, nv });
    if (picked.length > most) return null;
  }
  const slabs: Manifold[] = [];
  let batch: Manifold[] = [];
  const flush = () => {
    if (!batch.length) return;
    slabs.push(w.Manifold.union(batch));
    for (const x of batch) x.delete();
    batch = [];
  };
  for (const { f, nv } of picked) {
    const a = I[f * 3] * 3,
      b = I[f * 3 + 1] * 3,
      c = I[f * 3 + 2] * 3;
    const pts: Vec3[] = [];
    for (const v of [a, b, c]) {
      pts.push([P[v], P[v + 1], P[v + 2]]);
      pts.push([P[v] - nv[0] * deep, P[v + 1] - nv[1] * deep, P[v + 2] - nv[2] * deep]);
    }
    try {
      batch.push(w.Manifold.hull(pts));
    } catch {
      /* a sliver too thin to hull: nothing to close */
    }
    // (Joined a thousand at a time: many small solids at once run the geometry library out of memory.)
    if (batch.length >= 1000) flush();
  }
  flush();
  if (!slabs.length) return null;
  const all = w.Manifold.union(slabs);
  for (const x of slabs) x.delete();
  return all;
}

/** The wheel arches as the stepped Hollow finds them, each placed to the car's centre line. */
export function archesOf(mesh: Mesh, wall: number): Placed[] {
  const box = bounds(mesh.positions);
  return openingsOf(mesh)
    .filter((q) => q.kind === 'arch' && !q.dropped)
    .map((q) => place(q, null, wall, box));
}
// The openings' blocks, ready to cut: each keeps clear of the outside skin
// seen across it (beside a front arch, the bonnet seen from above), a wall
// deep under that skin, everywhere past the opening's own mouth (so glass
// across a window is still cut). outer: per triangle, 1 outer skin. Also
// which cells were kept that way (for the checks).
export function openingBlocks(
  mesh: Mesh,
  placed: Placed[],
  outer: ArrayLike<number>,
  grid: { n: readonly number[]; o: Vec3; h: number },
  wallAt: (g: number) => number,
  t: number,
  keep: <T extends { delete(): void }>(x: T) => T,
): { cuts: Manifold[]; guarded: Uint8Array } {
  const w = solids();
  const { n, o, h } = grid;
  const [nx, ny, nz] = n,
    sxy = nx * ny,
    N = sxy * nz;
  const F = mesh.indices.length / 3;
  // Each keeps clear of the outside skin seen across it
  // (beside a front arch, the bonnet seen from above): a wall deep under
  // that skin stays, everywhere past the opening's own mouth (so glass
  // across a window is still cut).
  const cuts: Manifold[] = [];
  const seen = seenMemo?.mesh === mesh ? seenMemo.seen : null;
  const guarded = new Uint8Array(N);
  const groups = new Map<number, Placed[]>();
  for (const q of placed) {
    if (seen && q.kind !== 'underside' && q.guardBy) groups.set(q.guardBy, [...(groups.get(q.guardBy) ?? []), q]);
    else if (q.cutMask) {
      const c = undersideCut(q);
      if (c) cuts.push(keep(c));
    } else
      for (const { deep, cs } of cutOutlines(q)) {
        keep(cs);
        cuts.push(keep(prism(q, cs, deep)));
      }
  }
  const mouth = (q: Placed) => q.rimNear + t + 1;
  for (const [bits, qs] of groups) {
    const blocks: Manifold[] = [];
    for (const q of qs)
      for (const { deep, cs } of cutOutlines(q)) {
        keep(cs);
        blocks.push(keep(prism(q, cs, deep)));
      }
    const union = keep(w.Manifold.union(blocks));
    const keepTri = new Uint8Array(F);
    let any = false;
    for (let f = 0; f < F; f++)
      if (outer[f] && seen![f] & bits) {
        keepTri[f] = 1;
        any = true;
      }
    if (any) {
      const cells = new Uint8Array(N);
      rasterise(mesh, keepTri, o, h, n, cells);
      const dG = distanceTo((g) => cells[g] === 1, n);
      const gf = new Float32Array(N).fill(-3);
      any = false;
      // (Out into the air too: the grid would otherwise leave the kept layer's
      // top up to half a cell under the skin, and the block would shave it.)
      for (let g = 0; g < N; g++) {
        const v = (wallAt(g) + 0.3 - dG[g] * h) / h;
        if (v <= -1.5) continue;
        const i = g % nx,
          j = ((g - i) / nx) % ny,
          k = Math.floor(g / sxy);
        const p = [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
        // (A pixel and a half round too: the block's outline is rounded off a little wider than its pixels.)
        const inBlock = (q: Placed) => {
          if (project(q.map, p).t <= mouth(q)) return false;
          const e = q.map.h * 1.5;
          for (const [x, y] of [
            [0, 0],
            [e, 0],
            [-e, 0],
            [0, e],
            [0, -e],
          ])
            if (inCut(q, [p[0] + q.map.r[0] * x + q.map.u[0] * y, p[1] + q.map.r[1] * x + q.map.u[1] * y, p[2] + q.map.r[2] * x + q.map.u[2] * y], 1)) return true;
          return false;
        };
        if (!qs.some(inBlock)) continue;
        gf[g] = Math.max(-3, Math.min(3, v));
        if (v > 0) {
          guarded[g] = 1;
          any = true;
        }
      }
      if (any) {
        let guard: Manifold;
        try {
          guard = keep(toSolid(isoSurface(gf, n, o, h), false));
        } catch (e) {
          throw Error(`The skin kept beside the openings: ${(e as Error).message}`);
        }
        cuts.push(keep(union.subtract(guard)));
        continue;
      }
    }
    cuts.push(union);
  }
  return { cuts, guarded };
}


// ---------------------------------------------------------------- the panel's preview


/** One opening as the panel shows it. */
export interface OpeningPreview {
  key: string;
  kind: OpeningKind;
  /** The view it is cut along: right, left, front, rear, top, below or its own facing. */
  view: string;
  widthMM: number;
  heightMM: number;
  /** Degrees off the view it was found in (the windscreen, a corner grille). */
  angle: number;
  /** The depth it gets unless chosen otherwise (none for the underside). */
  depth: OpeningDepth | null;
  /** Its block, as it would be cut at each depth (the underside: as it is). */
  blocks: Partial<Record<OpeningDepth | 'cut', Mesh>>;
}
/** What the stepped Hollow would do to the body: its openings, and what of the body goes. */
export interface SteppedHollowPreview {
  openings: OpeningPreview[];
  /** The triangles that go (the old inside), as a mesh of their own. */
  goes: Mesh;
  kept: number;
  removed: number;
}
