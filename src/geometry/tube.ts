// Tube along a line: a round tube following a line drawn in a straight-on
// view (Side, Top or Front), at a depth set by hand. Added, it is a roll bar,
// a cage, an exhaust, an aerial; cut, a channel or a hole along the line.
// Joined to or cut from the body as Add or cut a shape does.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import { applyPieces } from './addshape.ts';
import { VIEW_AXES } from './linecut.ts';
import type { ShapeInfo } from './addshape.ts';
import type { LineView } from './linecut.ts';
import type { Field, Tape } from './tape.ts';
import type { Mesh, Vec3 } from './types.ts';

export interface TubeParams {
  view: LineView;
  /** The line, in the view's own coordinates (see VIEW_AXES). */
  points: number[][];
  /** Where the line lies into the view: across from the side, up from the top, along from the front. */
  depth: number;
  diameter: number;
  mode: 'add' | 'cut';
  /** A smooth curve through the points (else straight from point to point). */
  smooth?: boolean;
  /** Round ends (else flat). */
  round?: boolean;
  /** The same on the other side of the centre line. */
  pair?: boolean;
  /** Anvil 2.0: each end carried on along the tube until it meets the body. */
  reach?: boolean;
  /** Anvil 2.0: a round of this size where an added tube meets the body (0: none). */
  fillet?: number;
}

const SIDES = 24;

export function checkTube(p: TubeParams): void {
  if (!(p.view in VIEW_AXES)) throw Error('Choose the view the line is drawn in.');
  if (p.mode !== 'add' && p.mode !== 'cut') throw Error('Choose whether the tube is added or cut.');
  const pts = p.points ?? [];
  if (!pts.every((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite))) throw Error('The line is damaged: draw it again.');
  if (pts.length < 2) throw Error('A tube needs a line of at least 2 points.');
  if (!Number.isFinite(p.depth)) throw Error('Set where the tube lies.');
  if (!(p.diameter >= 0.2 && p.diameter <= 20)) throw Error('Give the tube a diameter between 0.2 and 20 mm.');
}

/** The tube's middle line in space: the points, or a smooth curve through them, in short steps. */
export function tubePath(p: TubeParams): Vec3[] {
  const [ia, ib, id] = VIEW_AXES[p.view];
  const pts = p.points.map((q) => {
    const v = [0, 0, 0];
    v[ia] = q[0];
    v[ib] = q[1];
    v[id] = p.depth;
    return v as Vec3;
  });
  // Points on top of each other add nothing.
  const clean = pts.filter((q, i) => i === 0 || Math.hypot(q[0] - pts[i - 1][0], q[1] - pts[i - 1][1], q[2] - pts[i - 1][2]) > 1e-3);
  const step = Math.max(0.2, Math.min(1, p.diameter * 0.4));
  const out: Vec3[] = [clean[0]];
  for (let i = 0; i + 1 < clean.length; i++) {
    const a = clean[i], b = clean[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / step));
    const p0 = clean[Math.max(0, i - 1)], p3 = clean[Math.min(clean.length - 1, i + 2)];
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      if (!p.smooth || clean.length < 3) {
        out.push([0, 1, 2].map((c) => a[c] + (b[c] - a[c]) * t) as Vec3);
        continue;
      }
      // Catmull-Rom through the points.
      const t2 = t * t, t3 = t2 * t;
      out.push([0, 1, 2].map((c) => 0.5 * (2 * a[c] + (-p0[c] + b[c]) * t + (2 * p0[c] - 5 * a[c] + 4 * b[c] - p3[c]) * t2 + (-p0[c] + 3 * a[c] - 3 * b[c] + p3[c]) * t3)) as Vec3);
    }
  }
  return out;
}

const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: number[]) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

// A frame along the path that does not twist: each point's facing across
// the tube carried on from the one before.
function frames(path: Vec3[]) {
  const n = path.length;
  const tan = path.map((_, i) => unit(sub(path[Math.min(n - 1, i + 1)], path[Math.max(0, i - 1)])));
  const u: number[][] = [], v: number[][] = [];
  const t0 = tan[0];
  let a = unit(cross(t0, Math.abs(t0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  for (let i = 0; i < n; i++) {
    const t = tan[i];
    a = unit(sub(a, t.map((x) => x * dot(a, t))));
    u.push(a);
    v.push(cross(t, a));
  }
  return { tan, u, v };
}

/** The tube as closed meshes (one, or two with pair). */
// reach (Anvil 2.0): how far from a point along a direction the body is (Infinity: not there);
// with it, each end goes on until it meets the body, 0.3 into it (up to 40 mm).
export function tubeMeshes(p: TubeParams, reach: ((from: Vec3, dir: Vec3) => number) | null = null): Mesh[] {
  const path = tubePath(p);
  if (reach && path.length >= 2) {
    for (const [i, j] of [[0, 1], [path.length - 1, path.length - 2]] as const) {
      const d = unit(sub(path[i]!, path[j]!)) as Vec3;
      const t = reach(path[i]!, d);
      if (Number.isFinite(t) && t > 0.05 && t < 40) {
        const end = path[i]!.map((x, k) => x + d[k]! * (t + 0.3)) as Vec3;
        if (i === 0) path.unshift(end);
        else path.push(end);
      }
    }
  }
  const r = p.diameter / 2;
  const { tan, u, v } = frames(path);
  const pos: number[] = [], tri: number[] = [];
  const ring = (c: number[], uu: number[], vv: number[], rad: number) => {
    const at = pos.length / 3;
    for (let k = 0; k < SIDES; k++) {
      const a = (k / SIDES) * Math.PI * 2, ca = Math.cos(a) * rad, sa = Math.sin(a) * rad;
      pos.push(c[0] + uu[0] * ca + vv[0] * sa, c[1] + uu[1] * ca + vv[1] * sa, c[2] + uu[2] * ca + vv[2] * sa);
    }
    return at;
  };
  const join = (a: number, b: number) => {
    for (let k = 0; k < SIDES; k++) {
      const k1 = (k + 1) % SIDES;
      tri.push(a + k, b + k, b + k1, a + k, b + k1, a + k1);
    }
  };
  const point = (c: number[]) => (pos.push(c[0], c[1], c[2]), pos.length / 3 - 1);
  // An end: a dome of rings (round) or a flat disc, closed by a point.
  const end = (i: number, dir: number, ringAt: number) => {
    const c = path[i], t = tan[i].map((x) => x * dir);
    let last = ringAt;
    if (p.round) {
      for (let s = 1; s < 5; s++) {
        const a = (s / 5) * (Math.PI / 2);
        const next = ring(c.map((x, k) => x + t[k] * r * Math.sin(a)), u[i], v[i], r * Math.cos(a));
        if (dir > 0) join(last, next);
        else join(next, last);
        last = next;
      }
    }
    const tip = point(p.round ? c.map((x, k) => x + t[k] * r) : c);
    for (let k = 0; k < SIDES; k++) {
      const k1 = (k + 1) % SIDES;
      if (dir > 0) tri.push(last + k, tip, last + k1);
      else tri.push(last + k1, tip, last + k);
    }
  };
  const rings = path.map((c, i) => ring(c, u[i], v[i], r));
  for (let i = 0; i + 1 < rings.length; i++) join(rings[i], rings[i + 1]);
  end(0, -1, rings[0]);
  end(path.length - 1, 1, rings[rings.length - 1]);
  const one: Mesh = { positions: Float32Array.from(pos), indices: Uint32Array.from(tri) };
  // Facing out: a ring runs one way round, the join faces along it; check the volume and turn it over if needed.
  if (volume(one) < 0) for (let k = 0; k < one.indices.length; k += 3) [one.indices[k + 1], one.indices[k + 2]] = [one.indices[k + 2], one.indices[k + 1]];
  if (!p.pair) return [one];
  const mp = Float32Array.from(one.positions, (x, k) => (k % 3 === 1 ? -x : x));
  const mi = Uint32Array.from(one.indices);
  for (let k = 0; k < mi.length; k += 3) [mi[k + 1], mi[k + 2]] = [mi[k + 2], mi[k + 1]];
  return [one, { positions: mp, indices: mi }];
}

function volume(m: Mesh) {
  const P = m.positions, T = m.indices;
  let vol = 0;
  for (let f = 0; f < T.length; f += 3) {
    const a = T[f] * 3, b = T[f + 1] * 3, c = T[f + 2] * 3;
    vol += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return vol / 6;
}

// Nearest point of the middle line: how far, which step, and how far along it.
function nearest(path: Vec3[], q: ArrayLike<number>) {
  let best = Infinity, seg = 0, at = 0;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i], e = sub(path[i + 1], a);
    const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * e[0] + (q[1] - a[1]) * e[1] + (q[2] - a[2]) * e[2]) / (dot(e, e) || 1)));
    const d = Math.hypot(q[0] - a[0] - t * e[0], q[1] - a[1] - t * e[1], q[2] - a[2] - t * e[2]);
    if (d < best) (best = d), (seg = i), (at = t);
  }
  return { d: best, seg, at };
}

/** > 0 inside the tube (or its pair), by the distance to its surface. */
export function tubeField(p: TubeParams): Field {
  const path = tubePath(p);
  const r = p.diameter / 2;
  const last = path.length - 2;
  const one = (q: ArrayLike<number>) => {
    const n = nearest(path, q);
    let f = r - n.d;
    if (!p.round) {
      // Flat ends: nothing past the end of the line.
      if (n.seg === 0 && n.at === 0) f = Math.min(f, dot(sub([q[0], q[1], q[2]], path[0]), unit(sub(path[1], path[0]))));
      if (n.seg === last && n.at === 1) f = Math.min(f, dot(sub(path[last + 1], [q[0], q[1], q[2]]), unit(sub(path[last + 1], path[last]))));
    }
    return f;
  };
  return p.pair ? (q) => Math.max(one(q), one([q[0], -q[1], q[2]])) : one;
}

// Where round the tube a point lies, to tell the outer and inner edges of one opening.
function aroundTube(p: TubeParams) {
  const path = tubePath(p);
  const { u, v } = frames(path);
  return (q: ArrayLike<number>) => {
    const my = p.pair && q[1] * (path[0][1] || 1) < 0 && Math.abs(q[1]) > 1e-6 ? -1 : 1;
    const qq = [q[0], q[1] * my, q[2]];
    const n = nearest(path, qq);
    const d = sub(qq, path[n.seg]);
    return Math.atan2(dot(d, v[n.seg]), dot(d, u[n.seg])) + (my < 0 ? 10 : 0);
  };
}

export function applyTube(mesh: Mesh, params: TubeParams, { tape }: { tape?: Tape } = {}): Mesh & { info: ShapeInfo } {
  checkTube(params);
  // The tube's sides are flat facets: a point on them lies up to this far inside the round.
  const tol = (params.diameter / 2) * (1 - Math.cos(Math.PI / SIDES)) + 1e-3;
  return applyPieces(mesh, tubeMeshes(params), tubeField(params), aroundTube(params), params.mode, tape, 'The tube', tol);
}
