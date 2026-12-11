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
// 4. The checks: every block empty, the outer skin where it was.
//
// The geometry library (manifold-3d's wasm module) is handed in by the worker
// (setSolidLibrary), as it loads asynchronously.
// Car frame: X along (front at low X), Y across, Z up, standing on Z = 0.
import { bounds } from './bounds.ts';
import { nearestPoint, rayCasterFacing, rayCounter } from './rays.ts';
import { closeOpenings } from './solid.ts';
import { DETAIL_SCALE, thicknessAt, type HollowDetail, type WallSpec } from './shell.ts';
import type { CrossSection, Manifold, ManifoldToplevel } from 'manifold-3d';
import type { Mesh, Vec3 } from './types.ts';

let lib: ManifoldToplevel | null = null;
/** The geometry library, once loaded (the worker sets it before building). */
export function setSolidLibrary(wasm: ManifoldToplevel) {
  lib = wasm;
}
function solids(): ManifoldToplevel {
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
/** The settings the preview (the outside and the openings) depends on. */
type PreviewParams = { wall: number; openings?: Record<string, OpeningChoice>; detail?: HollowDetail; gap?: number; floor?: boolean };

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
}
interface Opening {
  key: string;
  kind: OpeningKind;
  view: string;
  map: DepthMap;
  mask: Uint8Array;
  /** Depth of the rim round the opening (a high share of it). */
  rim: number;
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
    N = new Float32Array(W * H * 3);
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
      const s = dot(hit.n, d) > 0 ? -1 : 1;
      N[p * 3] = hit.n[0] * s;
      N[p * 3 + 1] = hit.n[1] * s;
      N[p * 3 + 2] = hit.n[2] * s;
    }
  return { d, r, u, origin, h, W, H, D, N };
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
  const seal = new Uint8Array(W * H);
  if (sealFloor)
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++) {
        const p = pixelPoint(m, i, j, 0);
        if (p[2] < box.min[2] + h * 1.5 || p[0] < box.min[0] + h * 0.5 || p[0] > box.max[0] - h * 0.5) seal[j * W + i] = 1;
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
          if (pixelPoint(m, x, y, 0)[2] < box.min[2] + h * 1.5) touchesFloor = true;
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
      for (const p of list) {
        const j = Math.floor(p / W);
        for (const q of [p - 1, p + 1]) if (seal[q] && pixelPoint(m, q % W, j, 0)[2] >= box.min[2] + h * 1.5) touchesEnd = true;
      }
    }
    // How deep the rim goes: all but the deepest few pixels round it (one
    // looking past a thin rim far into the car would send a block right through).
    rimD.sort((a, b) => a - b);
    const rim = rimD.length ? rimD[Math.floor((rimD.length - 1) * 0.95)] : -Infinity;
    found.push({ view, map: m, mask: own, rim, px: list, touchesFloor, touchesEnd });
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

// Every opening of the body, before any wall is chosen.
function findOpenings(mesh: Mesh): Opening[] {
  const box = bounds(mesh.positions);
  const cast = rayCasterFacing(mesh.positions, mesh.indices);
  const h = Math.max(...box.size) / 700;
  type Raw = Pit & { facing: Vec3; centre: Vec3; angle: number; rimPts: Vec3[] };
  const raw: Raw[] = [];
  for (const v of VIEWS) {
    const m = depthMap(cast, box, v.d, v.up, h);
    for (const f of pits(m, v.name, box, v.floor)) {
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
      rim = f.rim;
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
      front: 0,
      facing: f.facing,
      angle: f.angle,
      pixels: n,
      widthMM: (i1 - i0 + 1) * map.h,
      heightMM: (j1 - j0 + 1) * map.h,
      centre: f.centre,
    };
    if (f.touchesEnd && side) o.dropped = 'under an overhang at the end of the car';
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
      out.push({ key: '', kind: 'underside', view: 'below', map: m, mask: hole, rim: rimAll, front: 0, facing, angle: 0, pixels: n, widthMM: box.size[0], heightMM: box.size[1], centre, baseAt });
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
  return out;
}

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
  const rIn = Math.ceil((wall + 0.3) / h);
  const dist = new Float32Array(W * H).fill(Infinity),
    q: number[] = [];
  for (let p = 0; p < W * H; p++)
    if (outside[p]) {
      dist[p] = 0;
      q.push(p);
    }
  for (let k = 0; k < q.length; k++) {
    const p = q[k],
      i = p % W;
    for (const r of [i > 0 ? p - 1 : -1, i < W - 1 ? p + 1 : -1, p - W, p + W])
      if (r >= 0 && r < W * H && dist[r] === Infinity) {
        dist[r] = dist[p] + 1;
        if (dist[r] < rIn * 1.5) q.push(r);
      }
  }
  let D0 = Infinity;
  for (let p = 0; p < W * H; p++) if (D[p] < D0) D0 = D[p];
  // Outside the opening itself a closed floor is cut open: through the wall,
  // wherever the bottom faces down and lies low (within a sixth of the car's
  // height of its lowest point) a wall's width all round. A side that tucks
  // in under the car does not face down, and stays.
  const floorBand = Math.max(1, (box.max[2] - box.min[2]) / 6);
  const floorAt = new Float32Array(W * H).fill(Infinity),
    fq: number[] = [];
  for (let p = 0; p < W * H; p++)
    if (!o.mask[p] && !(floor && D[p] < D0 + floorBand && Math.abs(o.map.N[p * 3 + 2]) > 0.85)) {
      floorAt[p] = 0;
      fq.push(p);
    }
  for (let k = 0; k < fq.length; k++) {
    const p = fq[k],
      i = p % W;
    for (const r of [i > 0 ? p - 1 : -1, i < W - 1 ? p + 1 : -1, p - W, p + W])
      if (r >= 0 && r < W * H && floorAt[r] === Infinity) {
        floorAt[r] = floorAt[p] + 1;
        if (floorAt[r] < rIn) fq.push(r);
      }
  }
  const cutMask = new Uint8Array(W * H),
    cutDeepAt = new Float32Array(W * H);
  for (let p = 0; p < W * H; p++)
    if (!outside[p] && dist[p] >= rIn && (o.mask[p] || floorAt[p] >= rIn)) {
      cutMask[p] = 1;
      // (In half millimetres: one block per depth.)
      cutDeepAt[p] = o.mask[p] ? o.baseAt![p] + 1 : Math.ceil((D[p] + wall + 0.5) * 2) / 2;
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

interface Grid {
  n: [number, number, number];
  o: Vec3;
  h: number;
  /** The outside air, gaps under GAP closed. */
  air: Uint8Array;
  /** 1 the surface, 2 an opening's seal. */
  solid: Uint8Array;
  /** The outside air with no gaps closed: into every panel line and shut line. */
  rawAir: Uint8Array;
}
interface Outside {
  /** Per triangle: 1 outer skin (stays), 0 goes. */
  outer: Uint8Array;
  grid: Grid;
}
const GAP = 1.2; // the air does not pass a gap narrower than this (mm), unless set

function findOutside(mesh: Mesh, openings: Placed[], h: number, gap?: number): Outside {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const b = bounds(P);
  const r = Math.max(1, Math.round((gap ?? GAP) / 2 / h));
  // Room round the car: more than the surface is thickened by, so the air always gets all round.
  const pad = 2 * r + 6;
  const o = b.min.map((v) => v - pad * h) as Vec3;
  const n = b.size.map((s) => Math.ceil(s / h) + 2 * pad) as [number, number, number];
  const [nx, ny, nz] = n,
    sxy = nx * ny,
    N = sxy * nz;
  const solid = new Uint8Array(N);
  rasterise(mesh, null, o, h, n, solid);
  // The seals.
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const g = (k * ny + j) * nx + i;
        if (solid[g]) continue;
        const p = [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
        for (const q of openings)
          if (inSeal(q, p)) {
            solid[g] = 2;
            break;
          }
      }
  const nbr = (p: number, f: (q: number) => void) => {
    const i = p % nx,
      j = ((p - i) / nx) % ny,
      k = Math.floor(p / sxy);
    if (i > 0) f(p - 1);
    if (i < nx - 1) f(p + 1);
    if (j > 0) f(p - nx);
    if (j < ny - 1) f(p + nx);
    if (k > 0) f(p - sxy);
    if (k < nz - 1) f(p + sxy);
  };
  const flood = (blocked: (g: number) => boolean) => {
    const out = new Uint8Array(N),
      st: number[] = [];
    const seed = (g: number) => {
      if (!blocked(g) && !out[g]) {
        out[g] = 1;
        st.push(g);
      }
    };
    for (let k = 0; k < nz; k++)
      for (let j = 0; j < ny; j++) {
        seed((k * ny + j) * nx);
        seed((k * ny + j) * nx + nx - 1);
      }
    for (let k = 0; k < nz; k++)
      for (let i = 0; i < nx; i++) {
        seed(k * sxy + i);
        seed(k * sxy + (ny - 1) * nx + i);
      }
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        seed(j * nx + i);
        seed((nz - 1) * sxy + j * nx + i);
      }
    while (st.length) nbr(st.pop()!, seed);
    return out;
  };
  // The air cannot pass a gap narrower than GAP: the surface thickened by
  // half that (a cube), the air filled in, then let back up to the real
  // surface by the same amount.
  const thick = boxDilate(solid, n, r);
  const air = flood((g) => thick[g] === 1);
  const rawAir = flood((g) => solid[g] !== 0);
  let wave: number[] = [];
  for (let g = 0; g < N; g++) if (air[g]) wave.push(g);
  for (let s = 0; s <= r; s++) wave = grow26(wave, n, (q) => !air[q] && !solid[q], air);
  // Each triangle: outer skin if the air touches it, on either face.
  const isAir = (x: number, y: number, z: number) => {
    const i = Math.floor((x - o[0]) / h),
      j = Math.floor((y - o[1]) / h),
      k = Math.floor((z - o[2]) / h);
    return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz && air[(k * ny + j) * nx + i] === 1;
  };
  // On a body that is closed and turned the right way out only a face's own
  // outer side counts: the air just behind the inner face of a wall thinner
  // than the samples reach would make it outside too.
  const sides = closedOutwards(mesh) ? [1, 1.7] : [1, 1.7, -1, -1.7];
  const outer = new Uint8Array(F);
  for (let f = 0; f < F; f++) {
    const a = I[f * 3] * 3,
      c1 = I[f * 3 + 1] * 3,
      c2 = I[f * 3 + 2] * 3;
    const e1 = [P[c1] - P[a], P[c1 + 1] - P[a + 1], P[c1 + 2] - P[a + 2]],
      e2 = [P[c2] - P[a], P[c2 + 1] - P[a + 1], P[c2 + 2] - P[a + 2]];
    const nn = cross(e1, e2),
      l = Math.hypot(...nn);
    if (!l) continue;
    const nv = nn.map((x) => (x / l) * h);
    const s = Math.max(1, Math.min(6, Math.ceil(Math.max(Math.hypot(e1[0], e1[1], e1[2]), Math.hypot(e2[0], e2[1], e2[2])) / h)));
    found: for (let u = 0; u <= s; u++)
      for (let v = 0; v <= s - u; v++) {
        const w = s - u - v;
        const p = [0, 1, 2].map((c) => (P[a + c] * w + P[c1 + c] * u + P[c2 + c] * v) / s);
        for (const k of sides)
          if (isAir(p[0] + nv[0] * k, p[1] + nv[1] * k, p[2] + nv[2] * k)) {
            outer[f] = 1;
            break found;
          }
      }
  }
  return { outer, grid: { n, o, h, air, solid, rawAir } };
}

// Closed (every edge once each way) and with its faces turned outwards (a volume above 0).
function closedOutwards(mesh: Mesh) {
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
function rasterise(mesh: Mesh, keep: Uint8Array | null, o: Vec3, h: number, n: readonly number[], out: Uint8Array) {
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
// Grown by a cube of r cells each way (along each axis in turn).
function boxDilate(src: Uint8Array, n: readonly number[], r: number): Uint8Array {
  const [nx, ny, nz] = n;
  let cur = src;
  for (const [stride, len] of [
    [1, nx],
    [nx, ny],
    [nx * ny, nz],
  ]) {
    const next = new Uint8Array(cur.length);
    const pre = new Int32Array(len + 1);
    for (let base = 0; base < cur.length; base++) {
      if (Math.floor(base / stride) % len !== 0) continue;
      for (let t = 0; t < len; t++) pre[t + 1] = pre[t] + (cur[base + t * stride] ? 1 : 0);
      for (let t = 0; t < len; t++) if (pre[Math.min(len, t + r + 1)] - pre[Math.max(0, t - r)] > 0) next[base + t * stride] = 1;
    }
    cur = next;
  }
  return cur;
}
// One step out to the 26 neighbours that may be taken; marks them in mark; returns them.
// One step out from the wave: to all 26 neighbours, or (faces) only the 6
// that share a face, so it cannot slip diagonally through a skin one cell thick.
function grow26(wave: number[], n: readonly number[], may: (g: number) => boolean, mark: Uint8Array, faces = false): number[] {
  const [nx, ny, nz] = n,
    sxy = nx * ny,
    next: number[] = [];
  for (const g of wave) {
    const i = g % nx,
      j = ((g - i) / nx) % ny,
      k = Math.floor(g / sxy);
    for (let dk = -1; dk <= 1; dk++)
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) {
          if (faces && Math.abs(di) + Math.abs(dj) + Math.abs(dk) !== 1) continue;
          const x = i + di,
            y = j + dj,
            z = k + dk;
          if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) continue;
          const q = (z * ny + y) * nx + x;
          if (!mark[q] && may(q)) {
            mark[q] = 1;
            next.push(q);
          }
        }
  }
  return next;
}

// ---------------------------------------------------------------- 3. the wall

// Euclidean distance (in cells) from each cell to the nearest seed cell (Felzenszwalb & Huttenlocher).
function distanceTo(seed: (g: number) => boolean, n: readonly number[]): Float32Array {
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
function isoSurface(val: Float32Array, n: readonly number[], o: Vec3, h: number): Mesh {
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
function toSolid(m: Mesh, merge = true): Manifold {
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
function fromSolid(s: Manifold): Mesh {
  const raw = s.getMesh();
  const positions = new Float32Array(raw.numVert * 3);
  for (let i = 0; i < raw.numVert; i++) positions.set(raw.vertProperties.subarray(i * raw.numProp, i * raw.numProp + 3), i * 3);
  return { positions, indices: new Uint32Array(raw.triVerts) };
}

// An opening's cut as an outline (rows of pixels joined, the steps smoothed
// off, grown by most of a pixel so it covers every sealed spot), one per depth.
function cutOutlines(o: Placed): { deep: number; cs: CrossSection }[] {
  const w = solids();
  const { map } = o,
    { W, H } = map;
  const mask = o.cutMask ?? o.mask,
    deepOf = o.cutMask ? o.cutDeepAt! : o.deepAt;
  const groups = new Map<number, number[][][]>();
  for (let j = 0; j < H; j++) {
    let i = 0;
    while (i < W) {
      if (!mask[j * W + i]) {
        i++;
        continue;
      }
      const deep = deepOf ? deepOf[j * W + i] : o.deep;
      let e = i;
      while (e + 1 < W && mask[j * W + e + 1] && (deepOf ? deepOf[j * W + e + 1] : o.deep) === deep) e++;
      const x0 = i * map.h,
        x1 = (e + 1) * map.h,
        y0 = j * map.h,
        y1 = (j + 1) * map.h;
      if (!groups.has(deep)) groups.set(deep, []);
      groups.get(deep)!.push([
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ]);
      i = e + 1;
    }
  }
  const out: { deep: number; cs: CrossSection }[] = [];
  for (const [deep, rects] of groups) {
    const pieces = rects.map((r) => new w.CrossSection([r as [number, number][]]));
    const joined = w.CrossSection.union(pieces);
    for (const p of pieces) p.delete();
    const a = joined.offset(map.h, 'Round'),
      b = a.offset(-map.h, 'Round'),
      c = b.simplify(map.h * 0.6),
      cs = c.offset(map.h * 0.8, 'Round');
    for (const x of [joined, a, b, c]) x.delete();
    if (cs.isEmpty()) cs.delete();
    else out.push({ deep, cs });
  }
  return out;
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
let memoOutside: { mesh: Mesh; key: string; outside: Outside; placed: Placed[] } | null = null;
function openingsOf(mesh: Mesh): Opening[] {
  if (memo?.mesh !== mesh) memo = { mesh, openings: findOpenings(mesh) };
  return memo.openings;
}
// The grid's cell: fine enough for the wall (a fifth of it), but never more
// than about 14 million cells in all, so a big car fits in memory.
const MAX_CELLS = 14e6;
// Detail: Fast takes a coarser grid, Fine a finer one (and room for more cells).
function cellFor(mesh: Mesh, wall: number, detail: HollowDetail = 'normal') {
  const b = bounds(mesh.positions);
  const fine = Math.min(Math.max(...b.size) / 500, Math.max(wall, 0.4) / 5) * DETAIL_SCALE[detail];
  const room = (h: number) => (b.size[0] + 8 * h) * (b.size[1] + 8 * h) * (b.size[2] + 8 * h);
  return Math.max(fine, Math.cbrt(room(fine) / (MAX_CELLS * (detail === 'fine' ? 1.5 : 1))));
}
function outsideOf(mesh: Mesh, params: PreviewParams) {
  const box = bounds(mesh.positions);
  // Every opening is sealed for the air (one left out too, so the air cannot
  // get in through it); only those not left out are cut.
  const sealed: Placed[] = [];
  for (const o of openingsOf(mesh)) {
    if (o.dropped) continue;
    sealed.push(place(o, params.openings?.[o.key] ?? null, params.wall, box, params.floor !== false));
  }
  const placed = sealed.filter((o) => !params.openings?.[o.key]?.off);
  const key = JSON.stringify([params.wall, params.detail ?? 'normal', params.gap ?? GAP, sealed.map((o) => [o.key, o.depth])]);
  if (memoOutside?.mesh !== mesh || memoOutside.key !== key)
    memoOutside = { mesh, key, outside: findOutside(mesh, sealed, cellFor(mesh, params.wall, params.detail), params.gap), placed: sealed };
  return { outside: memoOutside.outside, placed, sealed: memoOutside.placed, leftOut: memoOutside.placed.filter((o) => params.openings?.[o.key]?.off) };
}

/** The stepped Hollow (the Hollow step with method 'stepped'). */
export function applySteppedHollow(mesh: Mesh, params: SteppedHollowParams): Mesh & { info: SteppedHollowInfo } {
  const t = params.wall;
  if (!(t > 0)) throw Error('Enter a wall thickness above 0.');
  const w = solids();
  const { outside, placed, sealed, leftOut: offs } = outsideOf(mesh, params);
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const { n, o, h, air, rawAir } = outside.grid;
  const [nx, ny, nz] = n,
    sxy = nx * ny,
    N = sxy * nz;
  const box = bounds(P);
  const spec: WallSpec = { wall: t, top: params.top ?? null, strokes: params.strokes ?? [] };
  const varies = Number.isFinite(spec.top) || !!spec.strokes?.length;
  const live: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(x: T) => (live.push(x), x);
  try {
    // 1. The solid to cut from: the original body (its outside is the outer
    // skin, exactly) with all of the car's inside.
    let body: Manifold;
    try {
      body = keep(toSolid(mesh));
    } catch {
      const closed = closeOpenings(mesh);
      try {
        body = keep(toSolid({ positions: closed.positions, indices: closed.indices }));
      } catch {
        throw Error('Hollow needs a closed body to build the wall from. Run Repair › Fix first.');
      }
    }
    // The car's inside: what the air does not reach, kept a little in from the
    // air. The air here also runs into every groove it opens onto (a panel
    // line, a shut line), up to 0.8 mm, step by step through the groove (so
    // a slot through the wall cannot lead it round into the cabin), face to
    // face (so it cannot slip through a thin skin).
    const airX = air.slice();
    // An opening left out is not cut: its seal is no part of the car (a hole
    // the model has there stays as it is).
    if (offs.length)
      for (let g = 0; g < N; g++) {
        if (outside.grid.solid[g] !== 2) continue;
        const i = g % nx,
          j = ((g - i) / nx) % ny,
          k = Math.floor(g / sxy);
        const p = [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
        if (offs.some((q) => inSeal(q, p)) && !placed.some((q) => inSeal(q, p))) airX[g] = 1;
      }
    let wave: number[] = [];
    for (let g = 0; g < N; g++) if (air[g]) wave.push(g);
    for (let s = 0, k = Math.max(1, Math.round(0.8 / h)); s < k; s++) wave = grow26(wave, n, (q) => rawAir[q] === 1, airX, true);
    wave = [];
    // The distance to the outer skin, for the inside and the cavity.
    const skinCells = new Uint8Array(N);
    rasterise(mesh, outside.outer, o, h, n, skinCells);
    const dSkin = distanceTo((g) => skinCells[g] === 1, n);
    // Near the wall, the distance measured exactly to the outer skin's
    // triangles (the grid alone is only good to half a cell), and which side
    // of it the cell lies: behind it (in the car) or in front.
    const behind = new Uint8Array(N);
    const band = (Math.max(t, Number.isFinite(spec.top) ? spec.top! : 0, ...(spec.strokes ?? []).map((st) => st.wall)) + 2 * h) / h;
    {
      const keepTri: number[] = [];
      for (let f = 0; f < F; f++) if (outside.outer[f]) keepTri.push(I[f * 3], I[f * 3 + 1], I[f * 3 + 2]);
      const nearSkin = nearestPoint(P, keepTri);
      for (let g = 0; g < N; g++) {
        if (air[g] || dSkin[g] > band) continue;
        const i = g % nx,
          j = ((g - i) / nx) % ny,
          k = Math.floor(g / sxy);
        const q = nearSkin([o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h], (band + 1) * h);
        if (!q) continue;
        dSkin[g] = q.d / h;
        const c = [o[0] + (i + 0.5) * h - q.at[0], o[1] + (j + 0.5) * h - q.at[1], o[2] + (k + 0.5) * h - q.at[2]];
        if (c[0] * q.n[0] + c[1] * q.n[1] + c[2] * q.n[2] < 0) behind[g] = 1;
      }
    }
    const dAir = distanceTo((g) => airX[g] === 1, n);
    // Kept a little in from the air; near the outer skin, from just behind it
    // (so a body that is only a thin skin is filled right up to that skin).
    const field = new Float32Array(N);
    for (let g = 0; g < N; g++)
      field[g] = airX[g] ? -3 : dSkin[g] <= band ? (behind[g] ? Math.min(3, (dSkin[g] * h - 0.05) / h) : -Math.min(3, dSkin[g] + 0.2)) : Math.min(3, dAir[g] - 1.6);
    // (Not simplified: it lies just under the outer skin, and simplifying it would move that.)
    let inside: Manifold;
    try {
      inside = keep(toSolid(isoSurface(field, n, o, h), false));
    } catch (e) {
      throw Error(`The car's inside: ${(e as Error).message}`);
    }
    const solid = keep(body.add(inside));
    // 2. The cavity: further than the wall from the outer skin, measured exactly
    // near it. Less a third of a cell, which the grid and the simplifying
    // below put back on average: the wall comes out as asked, not thicker.
    const extra = -h * 0.3;
    const zmin = box.min[2],
      zmax = box.max[2];
    const wallAt = (g: number) => {
      if (!varies) return t;
      const i = g % nx,
        j = ((g - i) / nx) % ny,
        k = Math.floor(g / sxy);
      return thicknessAt([o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h], spec, zmin, zmax);
    };
    for (let g = 0; g < N; g++) field[g] = air[g] ? -3 : Math.max(-3, Math.min(3, (dSkin[g] * h - wallAt(g) - extra) / h));
    // Smooth inside: the cavity rounded off (what a ball of the set size
    // cannot reach stays wall), then softened a little. It only ever takes
    // less out: the wall never comes out thinner, only thicker in corners.
    const rv = ((params.smooth ?? 0) * t) / h;
    if (rv > 0.5) {
      const toWall = distanceTo((g) => field[g] <= 0, n);
      const toCore = distanceTo((g) => toWall[g] > rv, n);
      const round = new Float32Array(N);
      for (let g = 0; g < N; g++) round[g] = Math.max(-3, Math.min(3, rv - toCore[g]));
      const tmp = new Float32Array(N);
      for (let pass = 0; pass < 2; pass++)
        for (const [st, len] of [
          [1, nx],
          [nx, ny],
          [sxy, nz],
        ]) {
          for (let g = 0; g < N; g++) {
            const at = Math.floor(g / st) % len;
            tmp[g] = ((at > 0 ? round[g - st] : round[g]) + round[g] * 2 + (at < len - 1 ? round[g + st] : round[g])) / 4;
          }
          round.set(tmp);
        }
      for (let g = 0; g < N; g++) field[g] = Math.min(field[g], round[g]);
    }
    let cavity: Manifold;
    try {
      cavity = keep(keep(toSolid(isoSurface(field, n, o, h), false)).simplify(h * 0.4));
    } catch (e) {
      throw Error(`The cavity: ${(e as Error).message}`);
    }
    // 3. The blocks.
    const cuts: Manifold[] = [cavity];
    for (const q of placed)
      for (const { deep, cs } of cutOutlines(q)) {
        keep(cs);
        cuts.push(keep(prism(q, cs, deep)));
      }
    // 4. One cut; then nothing below the car's lowest point (the underside's
    // seal, where its cut is pulled in for the wall, reaches just below it),
    // and no loose crumbs.
    const all = keep(w.Manifold.union(cuts));
    const cut = keep(solid.subtract(all));
    const trimmed = keep(cut.trimByPlane([0, 0, 1], box.min[2]));
    const parts = trimmed.decompose();
    const vols = parts.map((s) => s.volume());
    const kept = parts.filter((_, k) => vols[k] > 0.05);
    const shell = keep(w.Manifold.compose(kept));
    for (const p of parts) p.delete();
    const out = fromSolid(shell);
    // The checks.
    const info = checks(mesh, out, outside, placed, h);
    const kinds: Partial<Record<OpeningKind, number>> = {};
    for (const q of placed) kinds[q.kind] = (kinds[q.kind] ?? 0) + 1;
    let removed = 0;
    for (let f = 0; f < F; f++) if (!outside.outer[f]) removed++;
    // A gap narrower than usual: did the air get into the car? Its inside is
    // then much smaller than with the usual gap.
    let leaked = false;
    if (params.gap != null && params.gap < GAP) {
      const ref = findOutside(mesh, sealed, h);
      let mine = 0,
        theirs = 0;
      for (let g = 0; g < N; g++) {
        if (!air[g]) mine++;
        if (!ref.grid.air[g]) theirs++;
      }
      leaked = mine < theirs * 0.85;
    }
    return { ...out, info: { method: 'stepped', openings: kinds, leftOut: offs.length, removed, ...info, loose: parts.length - kept.length, ...(leaked ? { leaked } : {}) } };
  } finally {
    for (const x of live) x.delete();
  }
}

// Every block empty (points inside each one tested against the shell), and
// the outer skin still where it was (away from the openings' cut edges).
function checks(mesh: Mesh, shell: Mesh, outside: Outside, placed: Placed[], h: number) {
  const P = mesh.positions,
    I = mesh.indices,
    F = I.length / 3;
  const count = rayCounter(shell.positions, shell.indices);
  const near = nearestPoint(shell.positions, shell.indices);
  const b = bounds(shell.positions);
  const { n, o } = outside.grid;
  const step = Math.max(1, Math.round(1 / h));
  let blockPoints = 0,
    blockLeft = 0;
  for (let k = 0; k < n[2]; k += step)
    for (let j = 0; j < n[1]; j += step)
      for (let i = 0; i < n[0]; i += step) {
        const p = [o[0] + (i + 0.5) * h, o[1] + (j + 0.5) * h, o[2] + (k + 0.5) * h];
        if (p[0] < b.min[0] || p[0] > b.max[0] || p[1] < b.min[1] || p[1] > b.max[1] || p[2] < b.min[2] || p[2] > b.max[2]) continue;
        if (!placed.some((q) => inCut(q, p))) continue;
        blockPoints++;
        if (count(p, [0.123, 0.456, 0.88]) % 2 === 1) {
          const on = near(p, 0.2);
          if (!on || on.d >= 0.15) blockLeft++; // not just on a cut face
        }
      }
  let skin = 0,
    kept = 0;
  const every = Math.max(1, Math.floor(F / 40000));
  for (let f = 0; f < F; f += every) {
    if (!outside.outer[f]) continue;
    const c = [0, 1, 2].map((k) => (P[I[f * 3] * 3 + k] + P[I[f * 3 + 1] * 3 + k] + P[I[f * 3 + 2] * 3 + k]) / 3);
    // Not counted: what a cut takes, within three pixels of its edge (the face it replaces).
    if (
      placed.some((q) => {
        const e = q.map.h * 3;
        for (const [x, y] of [
          [0, 0],
          [e, 0],
          [-e, 0],
          [0, e],
          [0, -e],
        ])
          if (inCut(q, [c[0] + q.map.r[0] * x + q.map.u[0] * y, c[1] + q.map.r[1] * x + q.map.u[1] * y, c[2] + q.map.r[2] * x + q.map.u[2] * y], 0.3)) return true;
        return false;
      })
    )
      continue;
    skin++;
    const on = near(c, 1);
    if (on && on.d <= 0.01) kept++;
  }
  return { blockPoints, blockLeft, skinKept: skin ? kept / skin : 1 };
}

// ---------------------------------------------------------------- the panel's preview

// How deep the near part of an opening's rim lies in its view (a tenth of the rim is nearer).
function mouthOf(o: Opening) {
  const { W, H, D } = o.map,
    m = o.mask,
    rim: number[] = [];
  for (let p = 0; p < W * H; p++) {
    if (m[p] || !Number.isFinite(D[p])) continue;
    const i = p % W;
    if ((i > 0 && m[p - 1]) || (i < W - 1 && m[p + 1]) || (p >= W && m[p - W]) || (p < W * (H - 1) && m[p + W])) rim.push(D[p]);
  }
  rim.sort((a, b) => a - b);
  return rim.length ? rim[Math.floor(rim.length * 0.1)] - 0.2 : o.front;
}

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
export function steppedHollowPreview(mesh: Mesh, params: PreviewParams): SteppedHollowPreview {
  const box = bounds(mesh.positions);
  const list: OpeningPreview[] = [];
  for (const o of openingsOf(mesh)) {
    if (o.dropped) continue;
    const blocks: OpeningPreview['blocks'] = {};
    const depths: (OpeningDepth | null)[] = o.kind === 'underside' ? [null] : o.kind === 'arch' || o.kind === 'side window' ? ['centre', 'across', 'wall'] : ['wall', 'centre', 'across'];
    for (const depth of depths) {
      const q = place(o, depth ? { depth } : null, params.wall, box, params.floor !== false);
      // Drawn from the opening's mouth (the near part of the rim round it), not from out in front of the car.
      const pieces = cutOutlines(q).map(({ deep, cs }) => {
        const s = prism(q, cs, deep, Math.min(mouthOf(q), deep - 0.5));
        cs.delete();
        return s;
      });
      const one = solids().Manifold.union(pieces);
      for (const p of pieces) p.delete();
      blocks[depth ?? 'cut'] = fromSolid(one);
      one.delete();
    }
    list.push({ key: o.key, kind: o.kind, view: o.view, widthMM: o.widthMM, heightMM: o.heightMM, angle: o.angle, depth: defaultDepth(o.kind), blocks });
  }
  const { outside } = outsideOf(mesh, params);
  const I = mesh.indices,
    goes: number[] = [];
  let kept = 0;
  for (let f = 0; f < I.length / 3; f++) {
    if (outside.outer[f]) kept++;
    else goes.push(I[f * 3], I[f * 3 + 1], I[f * 3 + 2]);
  }
  return { openings: list, goes: { positions: mesh.positions.slice(), indices: Uint32Array.from(goes) }, kept, removed: I.length / 3 - kept };
}
