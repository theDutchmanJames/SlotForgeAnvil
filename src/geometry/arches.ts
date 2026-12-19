// Making a body fit its chassis: stretch or shorten it between the wheel
// arches, widen it, cut the arches round the tyres, and flare them out.
// Car frame: front at low X, Z up, centre line Y = 0.
import { Vector2 } from 'three';
import { bounds } from './bounds.ts';
import { capLoops } from './finish.ts';
import { rayCaster } from './rays.ts';
import { boundaryLoops, pairEdges } from './topology.ts';
import { keepTaped } from './tape.ts';
import type { CapResult } from './finish.ts';
import type { HammerBlow } from './hammer.ts';
import type { Field, Tape } from './tape.ts';
import type { Mesh, Vec3 } from './types.ts';

/** Stretch: along the car (x) between `from` and `to`, or across it (y) by `amount` in total. */
// Anvil 2.0 (the engine): `where` puts the length where the body is plainest (or evenly);
// `widen` widens the whole body, only the middle, or only the wings round the arches.
// A step without them is Anvil 1's, built as it always was.
export type StretchParams =
  | { axis: 'x'; amount: number; from: number; to: number; where?: 'plain' | 'even'; zone?: [number, number] }
  | { axis: 'y'; amount: number; from?: number; to?: number; widen?: 'whole' | 'middle' | 'wings'; arches?: { x: number; width: number; top: number }[] };
export interface StretchResult extends Mesh {
  info: { axis: 'x' | 'y'; amount: number };
}
/** A cylinder across the car: centre x, z and radius r. */
export interface ArchCut {
  x: number;
  z: number;
  r: number;
}
export interface ArchCutParams {
  cuts?: ArchCut[];
  closeWalls?: boolean;
  fine?: boolean;
}
/** What a cut did: triangles cut or removed, and walls closed along it. */
export interface CutInfo {
  removed: number;
  walls: number;
}
export interface CutResult extends Mesh {
  info: CutInfo;
}
/** The round zone round the guide post at (x, y), from below up to `top`. */
export interface GuideZone {
  x: number;
  y: number;
  r: number;
  top: number;
}
export interface GuideCutParams extends Omit<GuideZone, 'y'> {
  y?: number;
  closeWalls?: boolean;
}
/** The tools after a step: masking tape. */
export interface CutContext {
  tape?: Tape;
}
/** A clipped mesh, and how many triangles were cut or removed. */
export interface ClipResult extends Mesh {
  removed: number;
}
/** One arch to flare: its cut (x, z, r), the side (y) and how far out. */
export interface FlareParams {
  x: number;
  z: number;
  r: number;
  side: number;
  amount: number;
  head: number;
}

// ------------------------------------------------------------ stretch

// Along the car: everything ahead of `from` stays, everything behind `to`
// moves back by `amount` as one piece, and the part in between stretches with
// a smooth blend. The arches sit outside that zone, so they stay round.
// Across the car: the body is made wider (or narrower) by `amount` in total.
export function applyStretch(mesh: Mesh, { axis, amount, from, to }: StretchParams): StretchResult {
  if (!Number.isFinite(amount)) throw Error('Enter how much longer or wider.');
  const p = Float32Array.from(mesh.positions);
  if (axis === 'x') {
    if (!(to > from)) throw Error('There is no room between the arches to stretch.');
    const span = to - from;
    if (amount <= -span * 0.6) throw Error('That would squeeze the middle of the body too much.');
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i];
      if (x <= from) continue;
      if (x >= to) {
        p[i] += amount;
        continue;
      }
      const s = (x - from) / span;
      p[i] += amount * blend(s);
    }
  } else if (axis === 'y') {
    const w = bounds(p).size[1];
    if (!(w + amount > w * 0.5)) throw Error('That would make the body far too narrow.');
    const k = (w + amount) / w;
    for (let i = 1; i < p.length; i += 3) p[i] *= k;
  } else throw Error('Choose along or across the car.');
  return { positions: p, indices: mesh.indices, info: { axis, amount } };
}

// Displacement share across the stretch zone. Linear in the middle keeps
// straight lines straight; the ends ease in so there is no visible kink.
function blend(s: number): number {
  const e = 0.2; // share of the zone used to ease in and out
  if (s <= 0) return 0;
  if (s >= 1) return 1;
  // Ease-in over [0, e], straight over [e, 1 - e], ease-out over [1 - e, 1].
  const slope = 1 / (1 - e); // speed of the straight part
  if (s < e) return (slope * s * s) / (2 * e);
  if (s > 1 - e) return 1 - (slope * (1 - s) * (1 - s)) / (2 * e);
  return slope * (s - e / 2);
}

// ------------------------------------------------------------ cutting the arches

// Remove everything inside a cylinder running across the car (x, z centre,
// radius r), keeping the rest. Where the cut goes through a shell's wall, the
// wall is closed along the cut so it stays solid between its skins; a solid
// body's cut stays open for Hollow, which closes it with the new wall.
export function applyArchCut(mesh: Mesh, { cuts, closeWalls = true, fine = false }: ArchCutParams, { tape }: CutContext = {}): CutResult {
  let m: Mesh = mesh;
  let removed = 0,
    walls = 0;
  for (const c of cuts ?? []) {
    if (!(c.r > 0) || !Number.isFinite(c.x) || !Number.isFinite(c.z)) throw Error('An arch cut is damaged. Remove the step and cut again.');
    const inside = (x: number, z: number) => c.r * c.r - ((x - c.x) ** 2 + (z - c.z) ** 2); // > 0 inside
    const out = clip(m, keepTaped((p) => inside(p[0], p[2]), tape), fine); // keep where inside <= 0: outside the circle (and under tape)
    removed += out.removed;
    m = out;
    if (closeWalls && out.removed) {
      const closed = closeCylinderCut(m, c);
      walls += closed.capped;
      m = closed.mesh;
    }
  }
  return { positions: m.positions, indices: m.indices, info: { removed, walls } };
}

// The openings a cut left on the arch cylinder, closed where they are a wall.
// The cylinder is unrolled flat (round the axle, and across the car); the
// seam is straight down from the axle, where a body has no wall.
function closeCylinderCut(mesh: Mesh, c: ArchCut): CapResult {
  const P = mesh.positions;
  const { twins } = pairEdges(mesh.indices, P.length / 3, P);
  const tol = c.r * 1e-4 + 1e-4;
  const onCut = (v: number) => Math.abs(Math.hypot(P[v * 3] - c.x, P[v * 3 + 2] - c.z) - c.r) < tol;
  const loops = boundaryLoops(mesh.indices, twins).filter((l) => l.every(onCut));
  if (!loops.length) return { mesh, capped: 0 };
  const flatten = (v: number) => {
    let a = Math.atan2(P[v * 3 + 2] - c.z, P[v * 3] - c.x);
    if (a < -Math.PI / 2) a += 2 * Math.PI;
    return new Vector2(a * c.r, P[v * 3 + 1]);
  };
  const first = capLoops(mesh, loops, flatten, true);
  // A cut that ends inside the wall (only the inner skin cut through) leaves
  // an opening that is neither a strip nor a ring: close it too when the
  // outer skin is right behind it. A solid body's cut stays open for Hollow.
  const m = first.mesh;
  const Q = m.positions;
  const left = boundaryLoops(m.indices, pairEdges(m.indices, Q.length / 3, Q).twins).filter((l) => l.every((v) => Math.abs(Math.hypot(Q[v * 3] - c.x, Q[v * 3 + 2] - c.z) - c.r) < tol));
  if (!left.length) return first;
  const cast = rayCaster(Q, m.indices);
  const inWall = left.filter((l) => {
    const mid = [0, 1, 2].map((k) => l.reduce((s, v) => s + Q[v * 3 + k], 0) / l.length);
    const out = [mid[0] - c.x, 0, mid[2] - c.z];
    const len = Math.hypot(out[0], out[2]) || 1;
    const dir = [out[0] / len, 0, out[2] / len];
    // From the cut, outwards (away from the axle): the outer skin, close by?
    const start = [c.x + dir[0] * c.r, mid[1], c.z + dir[2] * c.r].map((x, k) => x + dir[k] * 1e-3);
    return cast(start, dir) < 4;
  });
  if (!inWall.length) return first;
  const second = capLoops(m, inWall, flatten, false);
  return { mesh: second.mesh, capped: first.capped + second.capped };
}

// Room for the guide: remove the body inside a round zone round the guide
// post (x, y), from below up to `top`. Where that cuts a shell's wall, the
// wall is closed along the cut.
export function applyGuideCut(mesh: Mesh, { x, y = 0, r, top, closeWalls = true }: GuideCutParams, { tape }: CutContext = {}): CutResult {
  if (!(r > 0) || !Number.isFinite(x) || !Number.isFinite(top)) throw Error('The guide cut is damaged. Remove the step and cut again.');
  const out = clip(mesh, keepTaped((p) => Math.min(r - Math.hypot(p[0] - x, p[1] - y), top - p[2]), tape));
  if (!out.removed) return { positions: mesh.positions, indices: mesh.indices, info: { removed: 0, walls: 0 } };
  let m: Mesh = out,
    walls = 0;
  if (closeWalls) {
    const closed = closeCupCut(m, { x, y, r, top });
    m = closed.mesh;
    walls = closed.capped;
  }
  return { positions: m.positions, indices: m.indices, info: { removed: out.removed, walls } };
}

// The cut surface of the guide zone is a cup upside down: its round side and
// its flat top. Laid flat like a squashed cup, the top stays as it is and the
// side folds out round it (lower down = further out), with no seam, so a wall
// cut that runs over both, or right round the zone, still lies flat.
function closeCupCut(mesh: Mesh, { x, y, r, top }: GuideZone): CapResult {
  const P = mesh.positions;
  const { twins } = pairEdges(mesh.indices, P.length / 3, P);
  const tol = r * 1e-4 + 1e-4;
  const onCut = (v: number) => {
    const d = Math.hypot(P[v * 3] - x, P[v * 3 + 1] - y), z = P[v * 3 + 2];
    return (Math.abs(d - r) < tol && z <= top + tol) || (Math.abs(z - top) < tol && d <= r + tol);
  };
  const loops = boundaryLoops(mesh.indices, twins).filter((l) => l.every(onCut));
  if (!loops.length) return { mesh, capped: 0 };
  const flatten = (v: number) => {
    const dx = P[v * 3] - x, dy = P[v * 3 + 1] - y, z = P[v * 3 + 2];
    if (Math.abs(z - top) < tol) return new Vector2(dx, dy);
    const d = Math.hypot(dx, dy) || 1;
    const out = r + (top - z);
    return new Vector2((dx / d) * out, (dy / d) * out);
  };
  const first = capLoops(mesh, loops, flatten, true);
  // An opening left only in the inner skin (the zone's top lies inside the
  // wall): a pocket straight up from its edge to the top, with a flat roof.
  let m = first.mesh;
  const Q0 = m.positions;
  const left = boundaryLoops(m.indices, pairEdges(m.indices, Q0.length / 3, Q0).twins).filter((l) =>
    l.every((v) => {
      const d = Math.hypot(Q0[v * 3] - x, Q0[v * 3 + 1] - y), z = Q0[v * 3 + 2];
      return (Math.abs(d - r) < tol && z <= top + tol) || (Math.abs(z - top) < tol && d <= r + tol);
    }),
  );
  let capped = first.capped;
  for (const loop of left) {
    m = pocketUp(m, loop, top);
    capped++;
  }
  return { mesh: m, capped };
}

// A pocket from an opening's edge straight up to height `top`, roofed flat.
function pocketUp(mesh: Mesh, loop: number[], top: number): Mesh {
  const pos = Array.from(mesh.positions), idx = Array.from(mesh.indices);
  const used = new Set<string>();
  for (let f = 0; f < idx.length; f += 3) for (let e = 0; e < 3; e++) used.add(`${idx[f + e]}>${idx[f + ((e + 1) % 3)]}`);
  const forward = used.has(`${loop[0]}>${loop[1]}`);
  const roof = loop.map((v) => {
    const id = pos.length / 3;
    pos.push(pos[v * 3], pos[v * 3 + 1], top);
    return id;
  });
  const mid = pos.length / 3;
  pos.push(loop.reduce((s, v) => s + pos[v * 3], 0) / loop.length, loop.reduce((s, v) => s + pos[v * 3 + 1], 0) / loop.length, top);
  for (let i = 0; i < loop.length; i++) {
    const j = (i + 1) % loop.length;
    let [p, q, pr, qr] = [loop[i], loop[j], roof[i], roof[j]];
    if (!forward) [p, q, pr, qr] = [q, p, qr, pr];
    idx.push(q, p, pr, q, pr, qr, mid, qr, pr);
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

// A long edge can run right through the region a cut removes with both its
// ends outside it (the thin triangles that close a wall along a floor cut).
// The cut only sees the ends, so split such edges first, in halves, until
// every edge that passes through the region has an end in it.
function refineFor(mesh: Mesh, f: Field, rounds = 8): Mesh {
  let pos = Array.from(mesh.positions),
    tri = Array.from(mesh.indices);
  const P = (v: number) => [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
  const crosses = (a: number, b: number) => {
    const A = P(a), B = P(b);
    const fa = f(A) > 0, fb = f(B) > 0;
    if (fa || fb) return false; // a corner is in the region: the cut sees it
    for (let k = 1; k < 8; k++) {
      const t = k / 8;
      if (f(A.map((x, c) => x + t * (B[c] - x))) > 0) return true;
    }
    return false;
  };
  for (let round = 0; round < rounds; round++) {
    const mid = new Map<string, number>();
    const key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
    for (let i = 0; i < tri.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const a = tri[i + k], b = tri[i + ((k + 1) % 3)];
        const kk = key(a, b);
        if (mid.has(kk)) continue;
        mid.set(kk, crosses(a, b) ? -2 : -1);
      }
    let any = false;
    for (const [kk, v] of mid) {
      if (v !== -2) continue;
      const [a, b] = kk.split(',').map(Number);
      const id = pos.length / 3;
      pos.push(...P(a).map((x, c) => (x + P(b)[c]) / 2));
      mid.set(kk, id);
      any = true;
    }
    if (!any) break;
    const out: number[] = [];
    for (let i = 0; i < tri.length; i += 3) {
      const v = [tri[i], tri[i + 1], tri[i + 2]];
      const m = [0, 1, 2].map((k) => mid.get(key(v[k], v[(k + 1) % 3]))!); // every edge is in the map
      const split = m.map((x) => x >= 0);
      const n = split.filter(Boolean).length;
      if (!n) out.push(...v);
      else if (n === 3) out.push(v[0], m[0], m[2], m[0], v[1], m[1], m[2], m[1], v[2], m[0], m[1], m[2]);
      else if (n === 1) {
        const k = split.indexOf(true);
        const a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3], x = m[k];
        out.push(a, x, c, x, b, c);
      } else {
        // Two edges split: the corner between them gets its own triangle.
        const k = split.indexOf(false); // edge v[k]→v[k+1] stays whole
        const a = v[k], b = v[(k + 1) % 3], c = v[(k + 2) % 3];
        const mb = m[(k + 1) % 3], mc = m[(k + 2) % 3]; // on b→c and c→a
        out.push(c, mc, mb, a, b, mb, a, mb, mc);
      }
    }
    tri = out;
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(tri) };
}

// Keep the part of the mesh where f(p) <= 0. Triangles crossing the surface
// f = 0 are clipped, with the crossing found along each edge by bisection.
// fine: split long edges that pass through the region first (see refineFor).
// Steps saved before that existed leave it off, so they build as they did.
// The mesh given is never changed. compact: false keeps every corner of the
// mesh given, at its own number, the new ones after (for working on a patch).
export function clip(mesh: Mesh, f: Field, fine = true, compact = true): ClipResult {
  const src = fine ? refineFor(mesh, f) : mesh;
  const p = src.positions,
    idx = src.indices;
  const V = p.length / 3;
  const val = new Float64Array(V);
  for (let v = 0; v < V; v++) val[v] = f([p[v * 3], p[v * 3 + 1], p[v * 3 + 2]]);
  const pos = Array.from(p);
  const cut = new Map<number, number>();
  const onEdge = (a: number, b: number): number => {
    const key = a < b ? a * V + b : b * V + a;
    let id = cut.get(key);
    if (id !== undefined) return id;
    const A = [p[a * 3], p[a * 3 + 1], p[a * 3 + 2]], B = [p[b * 3], p[b * 3 + 1], p[b * 3 + 2]];
    // Bisection between the kept end (f <= 0) and the removed end.
    let lo = 0, hi = 1;
    const at = (t: number) => A.map((x, k) => x + t * (B[k] - x));
    const keepA = val[a] <= 0;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      const kept = f(at(mid)) <= 0;
      if (kept === keepA) lo = mid;
      else hi = mid;
    }
    id = pos.length / 3;
    pos.push(...at(keepA ? lo : hi));
    cut.set(key, id);
    return id;
  };
  const out: number[] = [];
  let removed = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const t = [idx[i], idx[i + 1], idx[i + 2]];
    const keep = t.map((v) => val[v] <= 0);
    const n = keep.filter(Boolean).length;
    if (n === 3) {
      out.push(...t);
      continue;
    }
    removed++;
    if (!n) continue;
    const poly: number[] = [];
    for (let k = 0; k < 3; k++) {
      const a = t[k], b = t[(k + 1) % 3];
      if (keep[k]) poly.push(a);
      if (keep[k] !== keep[(k + 1) % 3]) poly.push(onEdge(a, b));
    }
    for (let k = 1; k + 1 < poly.length; k++) out.push(poly[0], poly[k], poly[k + 1]);
  }
  if (!compact) return { positions: Float32Array.from(pos), indices: Uint32Array.from(out), removed };
  // Drop corners no triangle uses.
  const map = new Int32Array(pos.length / 3).fill(-1);
  let m = 0;
  for (const v of out) if (map[v] < 0) map[v] = m++;
  const positions = new Float32Array(m * 3);
  for (let v = 0; v < map.length; v++) if (map[v] >= 0) positions.set(pos.slice(v * 3, v * 3 + 3), map[v] * 3);
  return { positions, indices: Uint32Array.from(out, (v) => map[v]), removed };
}

// ------------------------------------------------------------ flaring an arch

// Hammer blows along the arch edge on both sides: from just above the axle
// on one side, over the top, to the other side. For the Hammer step.
export function flareBlows({ x, z, r, side, amount, head }: FlareParams): HammerBlow[] {
  const blows: HammerBlow[] = [];
  const count = Math.max(5, Math.round((Math.PI * r) / (head * 0.45)));
  for (let i = 0; i <= count; i++) {
    const a = Math.PI * (0.1 + (0.8 * i) / count); // 18° to 162° above the axle line
    const at = [x - Math.cos(a) * (r + head * 0.3), side, z + Math.sin(a) * (r + head * 0.3)];
    // Overlapping blows add up: each one does a share.
    blows.push({ at: at.map((v) => Number(v.toFixed(3))) as Vec3, radius: head, depth: Number((amount * 0.45).toFixed(3)), kind: 'out' });
    blows.push({ at: [at[0], -at[1], at[2]].map((v) => Number(v.toFixed(3))) as Vec3, radius: head, depth: Number((amount * 0.45).toFixed(3)), kind: 'out' });
  }
  return blows;
}
