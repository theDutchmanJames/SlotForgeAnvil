// Cut along a line: a line drawn on the body from the side, the top or the
// front, cut straight through the body along the view. An open line takes
// away everything on one side of it (the roof, for a convertible); a closed
// outline takes away what is inside it (an open cockpit). The cut edge is
// closed into a clean wall where the body is hollow (the outer and inner
// skins joined along the cut), and capped flat where it is solid.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import { clip } from './arches.ts';
import { fillLoop } from './fill.ts';
import { BufferAttribute, BufferGeometry, DoubleSide, Ray, ShapeUtils, Vector2, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { keepTaped } from './tape.ts';
import { boundaryLoops, loopLength, pairEdges, partsOf } from './topology.ts';
import { zip } from './windows.ts';
import type { Field, Tape } from './tape.ts';
import type { Mesh } from './types.ts';

export type LineView = 'side' | 'top' | 'front';
/** The cut: the view it was drawn in, its points in that view (see VIEW_AXES), and how it cuts. */
export interface LineCutParams {
  view: LineView;
  points: number[][];
  /** A closed outline: what is inside it goes. */
  closed?: boolean;
  /** Take away the other side. */
  flip?: boolean;
  /** The same line on the other side of the centre line too (top and front only). */
  mirror?: boolean;
  /** Close the cut edge (default on). */
  rim?: boolean;
  /** A smooth curve through the points (else straight from point to point). */
  smooth?: boolean;
}
export interface LineCutResult extends Mesh {
  info: { removed: number; rims: number; caps: number; open: number; crumbs: number };
}

/** Which coordinates a view's points are in: [across the screen, up it, into it]. */
export const VIEW_AXES: Record<LineView, [number, number, number]> = { side: [0, 2, 1], top: [0, 1, 2], front: [1, 2, 0] };
// An open line runs on this far past its ends, and the side it takes away
// reaches this far: well past any body.
const FAR = 5000;
// Two cut edges further apart than this are not the two skins of one wall.
const MAX_WALL = 6;

export function checkLineCut(p: LineCutParams): void {
  if (!(p.view in VIEW_AXES)) throw Error('Choose the view the line is drawn in.');
  const pts = p.points ?? [];
  if (!pts.every((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite))) throw Error('The line is damaged: draw it again.');
  if (pts.length < (p.closed ? 3 : 2)) throw Error(p.closed ? 'An outline needs at least 3 points.' : 'A line needs at least 2 points.');
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (!(length > 0.5)) throw Error('The line is too short: draw it across the body.');
}

const unit = (x: number, y: number): [number, number] => {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
};

/** A smooth curve (Catmull-Rom) through the points, in steps of about `step` mm; round to the start when closed. */
export function smoothLine(pts: number[][], closed: boolean, step = 0.5): number[][] {
  const n = pts.length;
  if (n < 3) return pts.map((q) => [q[0], q[1]]);
  const at = (i: number) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const out: number[][] = [[pts[0][0], pts[0][1]]];
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = at(i - 1), a = at(i), b = at(i + 1), p3 = at(i + 2);
    const m = Math.max(1, Math.min(64, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)));
    for (let k = 1; k <= m; k++) {
      if (closed && i === n - 1 && k === m) break; // back at the start
      const t = k / m, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((c) => 0.5 * (2 * a[c] + (-p0[c] + b[c]) * t + (2 * p0[c] - 5 * a[c] + 4 * b[c] - p3[c]) * t2 + (-p0[c] + 3 * a[c] - 3 * b[c] + p3[c]) * t3)));
    }
  }
  return out;
}

/** The line as it cuts: the points, or a smooth curve through them. */
export const cutLine = (p: LineCutParams): number[][] => (p.smooth ? smoothLine(p.points, !!p.closed) : p.points.map((q) => [q[0], q[1]]));

/** The area that goes, as closed polygons in the view's coordinates. */
export function cutRegions(p: LineCutParams): number[][][] {
  const pts = cutLine(p);
  let poly: number[][];
  if (p.closed) poly = pts;
  else {
    const n = pts.length;
    const d0 = unit(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]);
    const d1 = unit(pts[n - 1][0] - pts[n - 2][0], pts[n - 1][1] - pts[n - 2][1]);
    const a = [pts[0][0] + d0[0] * FAR, pts[0][1] + d0[1] * FAR];
    const b = [pts[n - 1][0] + d1[0] * FAR, pts[n - 1][1] + d1[1] * FAR];
    // The side that goes: up the screen to start with (the roof, from the side).
    let side = unit(-(b[1] - a[1]), b[0] - a[0]);
    if (side[1] < 0 || (side[1] === 0 && side[0] < 0)) side = [-side[0], -side[1]];
    if (p.flip) side = [-side[0], -side[1]];
    poly = [a, ...pts, b, [b[0] + side[0] * FAR * 2, b[1] + side[1] * FAR * 2], [a[0] + side[0] * FAR * 2, a[1] + side[1] * FAR * 2]];
  }
  const out = [poly];
  if (p.mirror && p.view !== 'side') {
    // Y is up the screen from the top, across it from the front.
    const k = p.view === 'top' ? 1 : 0;
    out.push(poly.map((q) => (k ? [q[0], -q[1]] : [-q[0], q[1]])).reverse());
  }
  return out;
}

/** A polygon's distance and inside test, in the plane. */
function signed(poly: number[][], x: number, y: number): number {
  let odd = false, best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
    const ex = xi - xj, ey = yi - yj;
    const t = Math.max(0, Math.min(1, ((x - xj) * ex + (y - yj) * ey) / (ex * ex + ey * ey || 1)));
    best = Math.min(best, Math.hypot(x - xj - t * ex, y - yj - t * ey));
  }
  return odd ? best : -best;
}

/** > 0 where the cut takes the body away, by the distance to the cut. */
export function lineField(p: LineCutParams): Field {
  const regions = cutRegions(p);
  const [ia, ib] = VIEW_AXES[p.view];
  const inside = (x: number, y: number) => regions.reduce((m, r) => Math.max(m, signed(r, x, y)), -Infinity);
  // A closed outline swapped: everything outside it goes.
  const s = p.closed && p.flip ? -1 : 1;
  return (q) => s * inside(q[ia], q[ib]);
}

const totalArea = (P: ArrayLike<number>, T: ArrayLike<number>) => {
  let a = 0;
  for (let f = 0; f < T.length; f += 3) {
    const i = T[f] * 3, j = T[f + 1] * 3, k = T[f + 2] * 3;
    const ux = P[j] - P[i], uy = P[j + 1] - P[i + 1], uz = P[j + 2] - P[i + 2];
    const vx = P[k] - P[i], vy = P[k + 1] - P[i + 1], vz = P[k + 2] - P[i + 2];
    a += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
  }
  return a;
};

export function applyLineCut(mesh: Mesh, params: LineCutParams, { tape }: { tape?: Tape } = {}): LineCutResult {
  checkLineCut(params);
  const f0 = lineField(params);
  const r = clip(mesh, keepTaped(f0, tape), true);
  if (!r.removed) throw Error('The line does not cut the body. Draw it right across the body, starting and ending outside it.');
  if (totalArea(r.positions, r.indices) < totalArea(mesh.positions, mesh.indices) * 0.25)
    throw Error('This would take away most of the body. Swap the side that goes, or draw the line again.');
  let m: Mesh = { positions: r.positions, indices: r.indices };
  let rims = 0, caps = 0, open = 0;
  if (params.rim !== false) {
    const along = alongCut(params);
    const depth = VIEW_AXES[params.view][2];
    // The cut laid flat: how far along the line, and how deep into the view.
    const sheet = { flat: (q: ArrayLike<number>): [number, number] => [along(q), q[depth]], period: params.closed && !params.mirror ? along.period : 0 };
    // A body closed all round: what the cut leaves inside its outline is its
    // own material, so no rays are needed (they can be fooled in a thin spot).
    const closedBody = pairEdges(mesh.indices, mesh.positions.length / 3, mesh.positions).twins.every((t) => t >= 0);
    const solid = solidAt(mesh);
    ({ mesh: m, rims, caps, open } = closeCutEdge(m, f0, along, solid, 1e-3, { ...sheet, solid: closedBody ? () => true : solid }));
  }
  const crumbs = dropCrumbs(m, f0);
  const sealed = params.rim !== false ? fillPinholes(crumbs.mesh, f0) : { mesh: crumbs.mesh, filled: 0 };
  return { ...sealed.mesh, info: { removed: r.removed, rims, caps, open: Math.max(0, open - sealed.filled), crumbs: crumbs.dropped } };
}

// Whether a point lies inside the body as it was before the cut: rays from it
// cross the surface an odd number of times whichever way they go. Inside a
// hollow or open body some way out crosses nothing (or twice). A ray through
// a shared edge meets each triangle there: those count once.
export function solidAt(mesh: Mesh): (p: number[]) => boolean {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(mesh.positions, 3));
  geo.setIndex(new BufferAttribute(Uint32Array.from(mesh.indices), 1));
  const bvh = new MeshBVH(geo);
  const ray = new Ray(), o = new Vector3(), d = new Vector3();
  const dirs = [[0.12, 0.34, 0.93], [-0.13, -0.31, -0.94], [0.95, 0.21, -0.17], [-0.93, -0.27, 0.19], [0.22, 0.96, 0.11], [-0.18, -0.95, -0.24]];
  const crossings = (p: number[], dir: number[]) => {
    ray.set(o.set(p[0], p[1], p[2]), d.set(dir[0], dir[1], dir[2]).normalize());
    const ts = bvh.raycast(ray, DoubleSide).map((h) => h.distance).sort((a, b) => a - b);
    let n = 0, last = -Infinity;
    for (const t of ts) if (t - last > 1e-4) (n++, (last = t));
    return n;
  };
  return (p) => dirs.every((dir) => crossings(p, dir) % 2 === 1);
}

// Where along the cut a point lies: how far round the cut's outline (to tell
// which loops run along the same stretch of the cut).
function alongCut(p: LineCutParams) {
  const regions = cutRegions(p);
  const [ia, ib] = VIEW_AXES[p.view];
  let offset = 0;
  const segs: { ax: number; ay: number; ex: number; ey: number; t0: number; len: number }[] = [];
  for (const poly of regions) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      segs.push({ ax: a[0], ay: a[1], ex: b[0] - a[0], ey: b[1] - a[1], t0: offset, len });
      offset += len;
    }
    offset += FAR; // a gap between a line and its mirror copy
  }
  const at = (q: ArrayLike<number>) => {
    const x = q[ia], y = q[ib];
    let best = Infinity, t = 0;
    for (const s of segs) {
      const k = Math.max(0, Math.min(1, ((x - s.ax) * s.ex + (y - s.ay) * s.ey) / (s.ex * s.ex + s.ey * s.ey || 1)));
      const d = Math.hypot(x - s.ax - k * s.ex, y - s.ay - k * s.ey);
      if (d < best) (best = d), (t = s.t0 + k * s.len);
    }
    return t;
  };
  // Once round the first outline (for a closed one).
  let period = 0;
  for (let i = 0; i < regions[0].length; i++) period += Math.hypot(regions[0][(i + 1) % regions[0].length][0] - regions[0][i][0], regions[0][(i + 1) % regions[0].length][1] - regions[0][i][1]);
  return Object.assign(at, { period });
}

// The openings a cut made (where |f| is 0): where the body is hollow, an
// outer and an inner loop run side by side along the same stretch of the cut
// (along: where on the cut a point lies), and a strip joins them. A loop with
// no partner is capped flat where the body was solid, else left open.
export function closeCutEdge(
  m: Mesh,
  f: Field,
  along: (q: ArrayLike<number>) => number,
  solid: (p: number[]) => boolean,
  tol = 1e-3,
  sheet?: { flat: (q: ArrayLike<number>) => [number, number]; period: number; solid?: (p: number[]) => boolean },
): { mesh: Mesh; rims: number; caps: number; open: number } {
  const P = m.positions;
  const pt = (v: number) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
  const { twins } = pairEdges(m.indices, P.length / 3, P);
  const loops = boundaryLoops(m.indices, twins).filter((l) => l.filter((v) => Math.abs(f(pt(v))) < tol).length >= l.length * 0.8);
  if (!loops.length) return { mesh: m, rims: 0, caps: 0, open: 0 };
  // The cut laid flat: where the body was solid (a solid body, or the wall of
  // a closed hollow one), the areas the loops bound are filled, holes and all.
  // However the wall's section breaks up, it is closed exactly.
  const filled = sheet ? fillSections(P, loops, sheet, sheet.solid ?? solid) : { faces: [] as number[], used: new Set<number>(), rims: 0, caps: 0 };
  // Each loop's stretch of the cut, in bins.
  const ts = loops.map((l) => l.map((v) => along(pt(v))));
  let lo = Infinity, hi = -Infinity;
  for (const t of ts) for (const x of t) (lo = Math.min(lo, x)), (hi = Math.max(hi, x));
  const BINS = 240;
  const bins = ts.map((t) => new Set(t.map((x) => Math.min(BINS - 1, Math.floor(((x - lo) / (hi - lo || 1)) * BINS)))));
  // How far apart two loops run: from points along one to the nearest corner of the other.
  const gap = (a: number[], b: number[]) => {
    const step = Math.max(1, Math.floor(a.length / 120));
    let sum = 0, n = 0;
    for (let i = 0; i < a.length; i += step) {
      const p = pt(a[i]);
      let best = Infinity;
      for (const v of b) {
        const q = pt(v);
        best = Math.min(best, (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2);
      }
      sum += Math.sqrt(best);
      n++;
    }
    return sum / n;
  };
  const pairs: { i: number; j: number; g: number }[] = [];
  for (let i = 0; i < loops.length; i++)
    for (let j = i + 1; j < loops.length; j++) {
      let both = 0;
      for (const x of bins[i]) if (bins[j].has(x)) both++;
      if (both < Math.min(bins[i].size, bins[j].size) * 0.6) continue;
      const li = loopLength(P, loops[i]), lj = loopLength(P, loops[j]);
      if (Math.max(li, lj) > Math.min(li, lj) * 2.5) continue;
      // A wall's width apart: not the two sides of the car.
      const g = Math.max(gap(loops[i], loops[j]), gap(loops[j], loops[i]));
      if (g <= MAX_WALL) pairs.push({ i, j, g });
    }
  pairs.sort((a, b) => a.g - b.g);
  const used = new Set<number>(filled.used);
  const faces: number[] = [...filled.faces];
  let rims = filled.rims, caps = filled.caps, open = 0;
  for (const { i, j } of pairs) {
    if (used.has(i) || used.has(j)) continue;
    used.add(i);
    used.add(j);
    faces.push(...zip(P, loops[i], loops[j]));
    rims++;
  }
  const pos = Array.from(P);
  // A loop with no partner is capped only where the body was solid: on an
  // open skin a cap would be a lid over the opening.
  for (let i = 0; i < loops.length; i++) {
    if (used.has(i)) continue;
    const before = pos.length;
    const patch = fillLoop(pos, loops[i], 'flat');
    let inside = false;
    if (patch.length) {
      let best = -1, at: number[] = [];
      for (const t of patch) {
        const a = t.map((v) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]]);
        const u = a[1].map((x, k) => x - a[0][k]), w = a[2].map((x, k) => x - a[0][k]);
        const area = Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]);
        if (area > best) (best = area), (at = [0, 1, 2].map((k) => (a[0][k] + a[1][k] + a[2][k]) / 3));
      }
      inside = best > 0 && solid(at);
    }
    if (!inside) {
      pos.length = before;
      open++;
      continue;
    }
    for (const t of patch) faces.push(...t);
    caps++;
  }
  const idx = new Uint32Array(m.indices.length + faces.length);
  idx.set(m.indices);
  idx.set(faces, m.indices.length);
  return { mesh: { positions: pos.length > P.length ? Float32Array.from(pos) : P, indices: idx }, rims, caps, open };
}

// The triangulation leaves out points on a straight stretch of a loop (they
// add nothing flat), but each is a corner of the body there: a triangle along
// that stretch is fanned out through them, so the loop's every edge is met.
// rings: how many points each loop has, in order (as the triangles count them).
function restore(tris: number[][], rings: number[]): number[][] {
  const start: number[] = [];
  let n = 0;
  for (const r of rings) start.push(n), (n += r);
  const ringOf = (i: number) => {
    let k = rings.length - 1;
    while (start[k] > i) k--;
    return k;
  };
  const seen = new Uint8Array(n);
  for (const t of tris) for (const i of t) seen[i] = 1;
  if (seen.every(Boolean)) return tris;
  // The points left out between a and b, going along their loop from a.
  const between = (a: number, b: number): number[] | null => {
    const k = ringOf(a);
    if (ringOf(b) !== k) return null;
    const len = rings[k], s0 = start[k];
    const out: number[] = [];
    for (let i = (a - s0 + 1) % len; i !== b - s0; i = (i + 1) % len) {
      if (seen[s0 + i]) return null;
      out.push(s0 + i);
      if (out.length > len) return null;
    }
    return out.length ? out : null;
  };
  const out: number[][] = [];
  for (const t of tris) {
    let done = false;
    for (let e = 0; e < 3 && !done; e++) {
      const a = t[e], b = t[(e + 1) % 3], c = t[(e + 2) % 3];
      const mid = between(a, b) ?? between(b, a)?.slice().reverse() ?? null;
      if (!mid) continue;
      const chain = [a, ...mid, b];
      for (let i = 0; i + 1 < chain.length; i++) out.push([chain[i], chain[i + 1], c]);
      for (const m of mid) seen[m] = 1;
      done = true;
    }
    if (!done) out.push(t);
  }
  return out;
}

// The cut's loops laid flat on the cut (sheet.flat), nested: a loop inside an
// odd number of others is a hole in the one round it. Each area (an outer
// loop and its holes) is filled when a point inside it lies in the body's
// material. A loop that winds round a closed outline (sheet.period) has no
// inside here: it is left to be paired.
function fillSections(P: ArrayLike<number>, loops: number[][], sheet: { flat: (q: ArrayLike<number>) => [number, number]; period: number }, solid: (p: number[]) => boolean) {
  const pt = (v: number) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
  const T = sheet.period;
  const flat = loops.map((l) => {
    let prev: number | null = null, shift = 0, turn = 0;
    const pts = l.map((v) => {
      let [t, s] = sheet.flat(pt(v));
      if (T > 0 && prev !== null) {
        while (t + shift - prev > T / 2) shift -= T;
        while (t + shift - prev < -T / 2) shift += T;
      }
      t += shift;
      if (prev !== null) turn += t - prev;
      prev = t;
      return [t, s];
    });
    if (T > 0) {
      let back = pts[0][0] - prev!;
      while (back > T / 2) back -= T;
      while (back < -T / 2) back += T;
      turn += back;
    }
    return { pts, winds: T > 0 && Math.abs(turn) > T / 2 };
  });
  const area2 = (q: number[][]) => {
    let a = 0;
    for (let i = 0; i < q.length; i++) a += q[i][0] * q[(i + 1) % q.length][1] - q[(i + 1) % q.length][0] * q[i][1];
    return a / 2;
  };
  const inside = (q: number[][], x: number, y: number) => {
    let odd = false;
    for (let i = 0, j = q.length - 1; i < q.length; j = i++) if (q[i][1] > y !== q[j][1] > y && x < ((q[j][0] - q[i][0]) * (y - q[i][1])) / (q[j][1] - q[i][1]) + q[i][0]) odd = !odd;
    return odd;
  };
  const ids = loops.map((_, i) => i).filter((i) => !flat[i].winds && loops[i].length >= 3);
  // Which loops each lies in (tested at its first corner, nudged off the line).
  const within = new Map<number, number[]>();
  for (const i of ids) {
    const [x, y] = flat[i].pts[0];
    within.set(i, ids.filter((j) => j !== i && inside(flat[j].pts, x + 1e-7, y + 1e-7)));
  }
  const faces: number[] = [], used = new Set<number>();
  let rims = 0, caps = 0;
  for (const i of ids) {
    if (within.get(i)!.length % 2) continue; // a hole: filled with the loop round it
    // Its holes: the loops just one deeper, inside it.
    const holes = ids.filter((j) => within.get(j)!.length === within.get(i)!.length + 1 && within.get(j)!.includes(i));
    const contour = flat[i].pts.map(([x, y]) => new Vector2(x, y));
    const hs = holes.map((h) => flat[h].pts.map(([x, y]) => new Vector2(x, y)));
    let tris: number[][];
    try {
      tris = restore(ShapeUtils.triangulateShape(contour, hs), [contour.length, ...hs.map((h) => h.length)]);
    } catch {
      continue;
    }
    if (!tris.length) continue;
    const order = [loops[i], ...holes.map((h) => loops[h])].flat();
    const flatAll = [flat[i].pts, ...holes.map((h) => flat[h].pts)].flat();
    // Inside the material? At the middle of the biggest triangle.
    let best = -1, at: number[] = [];
    for (const t of tris) {
      const a = flatAll[t[0]], b = flatAll[t[1]], c = flatAll[t[2]];
      const ar = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
      if (ar > best) (best = ar), (at = [0, 1, 2].map((k) => (pt(order[t[0]])[k] + pt(order[t[1]])[k] + pt(order[t[2]])[k]) / 3));
    }
    if (!(best > 0) || !solid(at)) continue;
    // Running the way the outer loop asks (its own order).
    const sign = Math.sign(area2(flat[i].pts));
    for (const t of tris) {
      const a = flatAll[t[0]], b = flatAll[t[1]], c = flatAll[t[2]];
      const s = Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
      if (s === sign) faces.push(order[t[0]], order[t[1]], order[t[2]]);
      else faces.push(order[t[0]], order[t[2]], order[t[1]]);
    }
    used.add(i);
    for (const h of holes) used.add(h);
    if (holes.length) rims++;
    else caps++;
  }
  return { faces, used, rims, caps };
}

// Pinholes along a cut (a few corners each, where the closing missed a
// triangle or two): filled flat.
export function fillPinholes(m: Mesh, f: Field): { mesh: Mesh; filled: number } {
  const P = m.positions;
  const small = boundaryLoops(m.indices, pairEdges(m.indices, P.length / 3, P).twins).filter((l) => {
    // A few corners, or a hole well under a millimetre round.
    if (l.length > 12 && !(l.length <= 60 && loopLength(P, l) < 1.5)) return false;
    const c = [0, 1, 2].map((k) => l.reduce((a, v) => a + P[v * 3 + k], 0) / l.length);
    return f(c) > -0.5;
  });
  if (!small.length) return { mesh: m, filled: 0 };
  const pos = Array.from(P), faces: number[] = [];
  for (const l of small) for (const t of fillLoop(pos, l, 'flat')) faces.push(...t);
  const idx = new Uint32Array(m.indices.length + faces.length);
  idx.set(m.indices);
  idx.set(faces, m.indices.length);
  return { mesh: { positions: pos.length > P.length ? Float32Array.from(pos) : P, indices: idx }, filled: small.length };
}

// Crumbs the cut left loose (a few triangles at the cut): they go. Parts the
// body had elsewhere stay, however small.
export function dropCrumbs(m: Mesh, f: Field): { mesh: Mesh; dropped: number } {
  const { twins } = pairEdges(m.indices, m.positions.length / 3, m.positions);
  const { part, sizes } = partsOf(m.indices.length / 3, twins);
  if (sizes.length < 2) return { mesh: m, dropped: 0 };
  const total = m.indices.length / 3;
  const near = new Uint8Array(sizes.length);
  const P = m.positions, T = m.indices;
  for (let t = 0; t < part.length; t++) {
    const v = T[t * 3] * 3;
    if (Math.abs(f([P[v], P[v + 1], P[v + 2]])) < 1) near[part[t]] = 1;
  }
  const small = sizes.map((x, i) => x < Math.max(24, total * 2e-4) && !!near[i]);
  if (!small.some(Boolean)) return { mesh: m, dropped: 0 };
  const keep: number[] = [];
  let dropped = 0;
  for (let t = 0; t < part.length; t++) {
    if (small[part[t]]) dropped++;
    else keep.push(T[t * 3], T[t * 3 + 1], T[t * 3 + 2]);
  }
  return { mesh: { positions: P, indices: Uint32Array.from(keep) }, dropped };
}
