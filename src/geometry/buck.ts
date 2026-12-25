// The glazing buck's settings, as kept in the project. The cabin buck itself is made in
// the engine (engine/src/glassparts.cpp); the window bucks are in lenses.ts.
// Car frame: X along (front low), Y across, Z up.
import type { Vec3 } from './types.ts';

/** The vacuum-forming buck's settings, as kept in the project. */
export interface BuckOptions {
  sheet: number;
  allowance: number;
  margin: number;
  /** The cabin buck: how far it goes on below the trim line, and its plate. */
  skirt: number;
  plinth: number;
  /** The skirt's lean, degrees. */
  draft: number;
  formerW: number;
  formerL: number;
  /** The window bucks. */
  guide: number;
  upright: boolean;
  step: number;
  plate: boolean;
  plateThick: number;
  plateBorder: number;
  plateGap: number;
  plateHole: number;
}
export const BUCK_DEFAULTS: BuckOptions = { sheet: 0.5, allowance: 0.1, margin: 3, skirt: 6, plinth: 3, draft: 5, formerW: 0, formerL: 0, guide: 0.15, upright: true, step: 2, plate: false, plateThick: 2.4, plateBorder: 5, plateGap: 4, plateHole: 3 };

/** What the engine is asked for the cabin buck. */
export interface BuckParams extends Partial<BuckOptions> {
  wall?: number;
  trim?: { front: number; rear: number };
  cabin?: { from: number; to: number };
}
/** The cabin buck, as the engine reports it. */
export interface BuckInfo {
  size: Vec3;
  triangles: number;
  trim: { front: number; rear: number };
  cabin: { from: number; to: number };
  height: number;
  /** The formed sheet's distance to the wall, mm: the closest, 1%, the middle, 99%. */
  room: { least: number; p1: number; median: number; p99: number };
  /** Height over width: above 1 the sheet may get very thin. */
  ratio: number;
  /** The sheet's thickness once formed, on average. */
  thin: number;
  /** Each window: whether its glass stands forward in its opening. dent: where something small of the body pushes a forward one in (mm, mm²). */
  windows: { name: string; forward: boolean; follows: number; clear: number; wall: number; dent?: { deep: number; area: number; at: Vec3 } | null }[];
  /** The outline of the insert at the trim line. */
  foot: [number, number][];
  /** Whether it goes in from below: the share shut off, and the small things (posts) in its way. */
  goesIn: { shut: number; small: { at: [number, number]; area: number }[] };
  warnings: string[];
}
/** A piece built up in plain arrays. */
export interface TubeMesh {
  positions: number[];
  indices: number[];
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: readonly number[]): readonly number[] => {
  const l = Math.hypot(...a);
  return l ? a.map((x) => x / l) : a;
};

// A thin closed tube along a line (closed, or open with its ends capped): a
// raised guide line once it sits half in the buck's surface.
export function tube(points: readonly (readonly number[])[], radius: number, sides = 6, closed = true): TubeMesh {
  if (!closed) return openTube(points, radius, sides);
  // Even spacing, so the rings do not bunch up.
  const pts: (readonly number[])[] = [];
  const spacing = Math.max(radius * 1.5, 0.2);
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (!pts.length || Math.hypot(a[0] - pts.at(-1)![0], a[1] - pts.at(-1)![1], a[2] - pts.at(-1)![2]) >= spacing) pts.push(a);
    for (let s = spacing; s < L; s += spacing) {
      const t = s / L;
      const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
      if (Math.hypot(q[0] - pts.at(-1)![0], q[1] - pts.at(-1)![1], q[2] - pts.at(-1)![2]) >= spacing) pts.push(q);
    }
  }
  const n = pts.length;
  const pos: number[] = [], idx: number[] = [];
  let prevN: readonly number[] | null = null;
  for (let i = 0; i < n; i++) {
    const t = norm(pts[(i + 1) % n].map((x, k) => x - pts[(i - 1 + n) % n][k]));
    let N: readonly number[] = prevN ? norm(prevN.map((x, k) => x - t[k] * dot(prevN!, t))) : norm(cross(t, Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    if (!Number.isFinite(N[0]) || Math.hypot(...N) < 0.5) N = norm(cross(t, [0, 1, 0]));
    prevN = N;
    const Bv = cross(t, N);
    for (let s = 0; s < sides; s++) {
      const a = (2 * Math.PI * s) / sides;
      pos.push(...[0, 1, 2].map((k) => pts[i][k] + radius * (Math.cos(a) * N[k] + Math.sin(a) * Bv[k])));
    }
  }
  for (let i = 0; i < n; i++)
    for (let s = 0; s < sides; s++) {
      const a0 = i * sides + s, a1 = i * sides + ((s + 1) % sides);
      const b0 = ((i + 1) % n) * sides + s, b1 = ((i + 1) % n) * sides + ((s + 1) % sides);
      idx.push(a0, b0, b1, a0, b1, a1);
    }
  return { positions: pos, indices: idx };
}

function openTube(points: readonly (readonly number[])[], radius: number, sides: number): TubeMesh {
  const pts: (readonly number[])[] = [points[0]];
  const spacing = Math.max(radius * 1.5, 0.2);
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    for (let s = spacing; s <= L; s += spacing) {
      const t = s / L;
      pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  if (Math.hypot(...pts.at(-1)!.map((x, k) => x - points.at(-1)![k])) > 1e-6) pts.push(points.at(-1)!);
  const n = pts.length;
  const pos: number[] = [], idx: number[] = [];
  let prevN: readonly number[] | null = null;
  for (let i = 0; i < n; i++) {
    const t = norm(pts[Math.min(n - 1, i + 1)].map((x, k) => x - pts[Math.max(0, i - 1)][k]));
    let N: readonly number[] = prevN ? norm(prevN.map((x, k) => x - t[k] * dot(prevN!, t))) : norm(cross(t, Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    if (!Number.isFinite(N[0]) || Math.hypot(...N) < 0.5) N = norm(cross(t, [0, 1, 0]));
    prevN = N;
    const Bv = cross(t, N);
    for (let s = 0; s < sides; s++) {
      const a = (2 * Math.PI * s) / sides;
      pos.push(...[0, 1, 2].map((k) => pts[i][k] + radius * (Math.cos(a) * N[k] + Math.sin(a) * Bv[k])));
    }
  }
  for (let i = 0; i + 1 < n; i++)
    for (let s = 0; s < sides; s++) {
      const a0 = i * sides + s, a1 = i * sides + ((s + 1) % sides);
      const b0 = (i + 1) * sides + s, b1 = (i + 1) * sides + ((s + 1) % sides);
      idx.push(a0, b0, b1, a0, b1, a1);
    }
  // The ends: a cap each, a fan to the line's end point.
  pos.push(...pts[0]);
  const c0 = pos.length / 3 - 1;
  pos.push(...pts[n - 1]);
  const c1 = pos.length / 3 - 1;
  for (let s = 0; s < sides; s++) {
    const s1 = (s + 1) % sides;
    idx.push(c0, s1, s);
    idx.push(c1, (n - 1) * sides + s, (n - 1) * sides + s1);
  }
  return { positions: pos, indices: idx };
}
