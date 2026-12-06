// Make solid: a hollow shell (an outer and an inner skin a wall apart)
// becomes a solid. The inner skin goes, with anything closed in by the body
// (seats, a dashboard), and the openings that leaves are closed: windows with
// a patch, the underside with walls straight down to a flat bottom.
import { ShapeUtils, Vector2 } from 'three';
import { bounds } from './bounds.ts';
import { applySlice } from './engine.ts';
import { fillLoop } from './fill.ts';
import { faceFrame, rayCaster, rayCounter, sampleFaces } from './rays.ts';
import { classifySkins, wallEstimate } from './shell.ts';
import { boundaryLoops, detachCrowded, loopLength, pairEdges, partsOf, splitTouching } from './topology.ts';
import type { Mesh } from './types.ts';

/** Which triangles go (faces[f] = 1), the wall found, and how many go. */
export interface SolidPlan {
  faces: Uint8Array;
  wall: number;
  gone: number;
}
/** For the panel: the plan and the share of the model that goes, or what is wrong. */
export type SolidPreview =
  | (SolidPlan & { share: number; error?: undefined })
  | { error: string; faces?: undefined; wall?: undefined; gone?: undefined; share?: undefined };
/** bottom: a height to cut the underside off flat at, or null to close it at the lowest point of its edge. */
export interface SolidParams {
  bottom?: number | null;
}
/** What Make solid did: triangles removed, the wall, openings closed, loose pieces taken out from inside. */
export interface SolidInfo {
  removed: number;
  wall: number;
  closed: number;
  inside: number;
}
export interface SolidResult extends Mesh {
  info: SolidInfo;
}

export const NOT_HOLLOW = 'No inner skin found: this model is already solid, or a single surface.';

// Which triangles go (1) and which stay (0), without changing anything.
export function solidPlan(mesh: Mesh): SolidPlan {
  const { positions, indices } = mesh;
  const cast = rayCaster(positions, indices);
  const b = bounds(positions);
  const wall: number | null = wallEstimate(mesh, cast);
  if (wall == null || wall >= b.size[2] * 0.2) throw Error(NOT_HOLLOW);
  const label: ArrayLike<number> = classifySkins(mesh, cast);
  const faces = new Uint8Array(label.length);
  let gone = 0;
  for (let f = 0; f < label.length; f++)
    if (label[f] === 0) {
      faces[f] = 1;
      gone++;
    }
  if (!gone) throw Error(NOT_HOLLOW);
  return { faces, wall, gone };
}

// For the panel: never throws.
export function solidPreview(mesh: Mesh): SolidPreview {
  try {
    const { faces, wall, gone } = solidPlan(mesh);
    // The share by area: the inner skin may be made of many more, smaller triangles than the outside.
    let all = 0, inner = 0;
    for (let f = 0; f < faces.length; f++) {
      const a = faceFrame(mesh.positions, mesh.indices, f).area;
      all += a;
      if (faces[f]) inner += a;
    }
    return { faces, wall, gone, share: all ? inner / all : gone / faces.length };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

const loopArea = (p: ArrayLike<number>, loop: number[]) => {
  const n = [0, 0, 0];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i] * 3, b = loop[(i + 1) % loop.length] * 3;
    n[0] += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
    n[1] += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
    n[2] += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
  }
  return Math.hypot(...n) / 2;
};

// bottom: a height to cut the underside off flat at, or null to close the
// underside at the lowest point of its edge.
export function applySolid(mesh: Mesh, { bottom = null }: SolidParams = {}): SolidResult {
  if (bottom != null && !Number.isFinite(bottom)) throw Error('Enter the height of the flat bottom.');
  const { faces, wall, gone } = solidPlan(mesh);
  let { positions } = mesh;
  const keep: number[] = [];
  for (let f = 0; f < faces.length; f++) if (!faces[f]) keep.push(mesh.indices[f * 3], mesh.indices[f * 3 + 1], mesh.indices[f * 3 + 2]);
  let indices: Uint32Array = Uint32Array.from(keep);

  // Openings that touch at one corner each get their own corner; then drop
  // the scraps the inner skin leaves behind.
  {
    const { twins } = pairEdges(indices, positions.length / 3, positions);
    ({ positions, indices } = splitTouching(positions, indices, twins));
    const t2 = pairEdges(indices, positions.length / 3, positions).twins;
    const { part, sizes } = partsOf(indices.length / 3, t2);
    const biggest = Math.max(...sizes);
    const kept: number[] = [];
    for (let f = 0; f < part.length; f++)
      if (sizes[part[f]] >= Math.max(4, biggest * 0.002)) kept.push(indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]);
    indices = Uint32Array.from(kept);
  }

  const info: SolidInfo = { removed: gone, wall, closed: 0, inside: 0 };
  // The flat bottom: cut the outer skin there first, so the underside's edge
  // runs along that height and its walls drop down to it.
  if (bottom != null) {
    const b = bounds(positions);
    if (bottom >= b.max[2]) throw Error('The flat bottom is above the car: lower it.');
    if (bottom > b.min[2]) ({ positions, indices } = applySlice({ positions, indices }, { axis: 'z', at: bottom, keep: 'above' }));
  }
  {
    const diag = Math.hypot(...bounds(positions).size);
    const { twins } = pairEdges(indices, positions.length / 3, positions);
    const loops = boundaryLoops(indices, twins).filter((l) => loopArea(positions, l) > diag * diag * 1e-9);
    if (loops.length) {
      const edges = new Set<number>();
      for (let f = 0; f < indices.length; f += 3)
        for (let k = 0; k < 3; k++) edges.add(edgeKey(indices[f + k], indices[f + ((k + 1) % 3)]));
      const pos = Array.from(positions);
      const add: number[] = [];
      // The underside: a large opening that reaches down to the bottom of the car.
      const zmin = bounds(positions).min[2];
      const underside = (loop: number[]) => loopLength(positions, loop) > diag * 0.04 && loop.some((v) => positions[v * 3 + 2] - zmin < diag * 1e-4);
      for (const loop of loops) for (const f of patch(pos, loop, edges, underside(loop))) add.push(...f);
      positions = Float32Array.from(pos);
      indices = detachCrowded(positions, Uint32Array.from([...indices, ...add])).indices;
      info.closed = loops.length;
      // Small gaps left where an outline folds back on itself: close them too.
      for (let round = 0; round < 2; round++) {
        const t2 = pairEdges(indices, positions.length / 3, positions).twins;
        const rest = boundaryLoops(indices, t2);
        if (!rest.length) break;
        const pos2 = Array.from(positions);
        const more: number[] = [];
        for (const loop of rest) for (const f of patch(pos2, loop, edges, false)) more.push(...f);
        positions = Float32Array.from(pos2);
        indices = detachCrowded(positions, Uint32Array.from([...indices, ...more])).indices;
      }
      // A gap whose edge is wound both ways (a triangle turned over on it).
      {
        const pos3 = Array.from(positions);
        const more: number[] = [];
        for (const loop of unevenLoops(Array.from(indices))) for (const f of patch(pos3, loop, edges, false)) more.push(...f);
        if (more.length) {
          positions = Float32Array.from(pos3);
          indices = detachCrowded(positions, Uint32Array.from([...indices, ...more])).indices;
        }
      }
    }
  }
  ({ indices } = dropInside(positions, indices, info));
  return { ...compact(positions, indices), info };
}

const edgeKey = (a: number, b: number) => (a < b ? a * 4194304 + b : b * 4194304 + a);

// Close one opening without laying a patch edge on top of an edge the model
// already has (a narrow slit would otherwise get a third triangle on an
// edge). If that happens, fan out from the middle of the opening instead.
function patch(pos: number[], loop: number[], edges: Set<number>, big: boolean, style: 'smooth' | 'flat' = 'smooth'): number[][] {
  const rim = new Set(loop.map((v, i) => edgeKey(v, loop[(i + 1) % loop.length])));
  const clashes = (faces: number[][]) =>
    faces.some((f) => [0, 1, 2].some((k) => {
      const e = edgeKey(f[k], f[(k + 1) % 3]);
      return !rim.has(e) && edges.has(e);
    }));
  let faces: number[][] | null = big && facesDown(pos, loop) ? plinth(pos, loop) : null;
  if (!faces || clashes(faces)) faces = fillLoop(pos, loop, loop.length > 8 ? style : 'flat');
  if (clashes(faces)) {
    const c = [0, 0, 0];
    for (const v of loop) for (let k = 0; k < 3; k++) c[k] += pos[v * 3 + k] / loop.length;
    const id = pos.length / 3;
    pos.push(...c);
    faces = loop.map((v, i) => [id, v, loop[(i + 1) % loop.length]]);
  }
  for (const f of faces) for (let k = 0; k < 3; k++) edges.add(edgeKey(f[k], f[(k + 1) % 3]));
  return faces;
}

/**
 * Every opening closed, as Make solid closes them (the underside with walls
 * straight down to a flat bottom, each other opening with a patch that
 * carries the skin across it). The triangles come back in order: the
 * model's own, then each patch; lidOf gives, per triangle, the opening it
 * closes (its corner loop in loops), or -1 for the model's own; a small gap
 * closed afterwards belongs to the opening whose patch it touches (-2 if none).
 */
export function closeOpenings(mesh: Mesh): Mesh & { lidOf: Int32Array; loops: number[][]; flatBottom: boolean[] } {
  let positions = mesh.positions;
  const base = Array.from(mesh.indices);
  const diag = Math.hypot(...bounds(positions).size);
  const { twins } = pairEdges(base, positions.length / 3, positions);
  const loops = boundaryLoops(base, twins).filter((l) => loopArea(positions, l) > diag * diag * 1e-9);
  const edges = new Set<number>();
  for (let f = 0; f < base.length; f += 3) for (let k = 0; k < 3; k++) edges.add(edgeKey(base[f + k], base[f + ((k + 1) % 3)]));
  const pos = Array.from(positions);
  const tri = [...base];
  const lid: number[] = new Array(base.length / 3).fill(-1);
  const zmin = bounds(positions).min[2];
  const underside = (loop: number[]) => loopLength(positions, loop) > diag * 0.04 && loop.some((v) => positions[v * 3 + 2] - zmin < diag * 1e-4);
  // Which openings get walls down to a flat bottom (the underside).
  const flatBottom = loops.map((loop) => underside(loop) && facesDown(pos, loop));
  loops.forEach((loop, j) => {
    for (const f of patch(pos, loop, edges, underside(loop), 'flat')) {
      tri.push(...f);
      lid.push(j);
    }
  });
  for (let round = 0; round < 2; round++) {
    const t2 = pairEdges(tri, pos.length / 3, pos).twins;
    const rest = boundaryLoops(tri, t2);
    if (!rest.length) break;
    for (const loop of rest)
      for (const f of patch(pos, loop, edges, false, 'flat')) {
        tri.push(...f);
        lid.push(-2);
      }
  }
  // An opening whose edge is wound both ways (a triangle of the scan turned
  // over on it) is not found above; closed here all the same, its way round
  // taken from most of its edges.
  for (const loop of unevenLoops(tri))
    for (const f of patch(pos, loop, edges, false, 'flat')) {
      tri.push(...f);
      lid.push(-2);
    }
  // A small gap's patch belongs to the opening whose patch it touches.
  for (let round = 0; round < 8; round++) {
    const owner = new Map<number, number>();
    lid.forEach((j, f) => {
      if (j < 0) return;
      for (let k = 0; k < 3; k++) owner.set(edgeKey(tri[f * 3 + k], tri[f * 3 + ((k + 1) % 3)]), j);
    });
    let changed = false;
    lid.forEach((j, f) => {
      if (j !== -2) return;
      for (let k = 0; k < 3 && lid[f] === -2; k++) {
        const o = owner.get(edgeKey(tri[f * 3 + k], tri[f * 3 + ((k + 1) % 3)]));
        if (o !== undefined) ((lid[f] = o), (changed = true));
      }
    });
    if (!changed) break;
  }
  positions = Float32Array.from(pos);
  return { positions, indices: Uint32Array.from(tri), lidOf: Int32Array.from(lid), loops, flatBottom };
}

// Every edge used by only one triangle, followed round into closed loops
// whichever way each triangle is wound; each loop runs the way most of its
// triangles want a patch to run (against their own edge).
function unevenLoops(tri: number[]): number[][] {
  const count = new Map<number, number>();
  const directed = new Set<string>();
  for (let f = 0; f < tri.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = tri[f + k], b = tri[f + ((k + 1) % 3)];
      const key = edgeKey(a, b);
      count.set(key, (count.get(key) ?? 0) + 1);
      directed.add(a + '>' + b);
    }
  const next = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    const l = next.get(a);
    if (l) l.push(b);
    else next.set(a, [b]);
  };
  for (let f = 0; f < tri.length; f += 3)
    for (let k = 0; k < 3; k++) {
      const a = tri[f + k], b = tri[f + ((k + 1) % 3)];
      if (count.get(edgeKey(a, b)) !== 1) continue;
      link(a, b);
      link(b, a);
    }
  const used = new Set<number>();
  const loops: number[][] = [];
  for (const v0 of next.keys()) {
    for (const first of next.get(v0)!) {
      if (used.has(edgeKey(v0, first))) continue;
      used.add(edgeKey(v0, first));
      const loop = [v0];
      let v = first, ok = true;
      while (v !== v0) {
        loop.push(v);
        const w = (next.get(v) ?? []).find((x) => !used.has(edgeKey(v, x)));
        if (w === undefined || loop.length > tri.length) {
          ok = false;
          break;
        }
        used.add(edgeKey(v, w));
        v = w;
      }
      if (!ok || loop.length < 3) continue;
      let along = 0;
      for (let i = 0; i < loop.length; i++) along += directed.has(loop[(i + 1) % loop.length] + '>' + loop[i]) ? 1 : -1;
      loops.push(along >= 0 ? loop : loop.reverse());
    }
  }
  return loops;
}

// Does the patch for this opening face down (the underside of the car)?
function facesDown(pos: number[], loop: number[]): boolean {
  const n = [0, 0, 0];
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i] * 3, b = loop[(i + 1) % loop.length] * 3;
    n[0] += (pos[a + 1] - pos[b + 1]) * (pos[a + 2] + pos[b + 2]);
    n[1] += (pos[a + 2] - pos[b + 2]) * (pos[a] + pos[b]);
    n[2] += (pos[a] - pos[b]) * (pos[a + 1] + pos[b + 1]);
  }
  const l = Math.hypot(...n);
  return l > 0 && n[2] / l < -0.5;
}

// The underside: walls straight down from its edge to the lowest point of
// that edge, and a flat bottom there. A patch spanning the opening would rise
// into the car round the wheel arches; this never goes inside the body, so a
// slice later cuts it cleanly.
function plinth(pos: number[], loop: number[]): number[][] | null {
  let z0 = Infinity;
  for (const v of loop) z0 = Math.min(z0, pos[v * 3 + 2]);
  const tol = 1e-4;
  const low = loop.map((v) => {
    if (pos[v * 3 + 2] - z0 < tol) return v;
    const id = pos.length / 3;
    pos.push(pos[v * 3], pos[v * 3 + 1], z0);
    return id;
  });
  const faces: number[][] = [];
  const add = (a: number, b: number, c: number) => {
    if (a !== b && b !== c && a !== c) faces.push([a, b, c]);
  };
  for (let i = 0; i < loop.length; i++) {
    const j = (i + 1) % loop.length;
    add(loop[i], loop[j], low[j]);
    add(loop[i], low[j], low[i]);
  }
  // The bottom: flat at z0, running the same way round as the opening did.
  const pts = low.map((v) => new Vector2(pos[v * 3], pos[v * 3 + 1]));
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area += a.x * b.y - b.x * a.y;
  }
  const tris = keepAllPoints(ShapeUtils.triangulateShape(pts, []), pts.length);
  if (!tris.length) return null;
  for (const [a, b, c] of tris) {
    const s = (pts[b].x - pts[a].x) * (pts[c].y - pts[a].y) - (pts[b].y - pts[a].y) * (pts[c].x - pts[a].x);
    if (Math.sign(s) === Math.sign(area) || s === 0) add(low[a], low[b], low[c]);
    else add(low[a], low[c], low[b]);
  }
  return faces;
}

// Earcut leaves out points that lie in a straight line along the outline (the
// foot of a wall under a wheel arch). Their triangles would leave a crack
// along the wall: put each left-out point back into the triangle edge it lies on.
function keepAllPoints(tris: number[][], n: number): number[][] {
  const used = new Uint8Array(n);
  for (const t of tris) for (const i of t) used[i] = 1;
  if (used.every(Boolean)) return tris;
  // The points left out between outline points a and b, walking forward.
  const between = (a: number, b: number): number[] | null => {
    const out: number[] = [];
    for (let i = (a + 1) % n; i !== b; i = (i + 1) % n) {
      if (used[i]) return null;
      out.push(i);
    }
    return out;
  };
  const out: number[][] = [];
  const queue = tris.map((t) => [...t]);
  while (queue.length) {
    const t = queue.pop()!;
    let split = false;
    for (let k = 0; k < 3 && !split; k++) {
      const a = t[k], b = t[(k + 1) % 3], o = t[(k + 2) % 3];
      let chain = between(a, b);
      if (!chain?.length) {
        const back = between(b, a);
        chain = back?.length ? back.reverse() : null;
      }
      if (!chain?.length) continue;
      const run = [a, ...chain, b];
      for (let i = 0; i < run.length - 1; i++) queue.push([run[i], run[i + 1], o]);
      for (const i of chain) used[i] = 1;
      split = true;
    }
    if (!split) out.push(t);
  }
  return out;
}

// Pieces of the interior that were not joined to the inner skin (a seat, a
// steering wheel) end up inside the solid: take them out. A piece is inside
// when most rays from it, sideways and upwards, cross the body an odd number
// of times. Downwards is left out: the underside may still be open.
const DIRS: number[][] = [[0.31, 0.17, 0.93], [0.83, -0.41, 0.38], [-0.62, 0.71, 0.33], [-0.27, -0.88, 0.39], [0.97, 0.21, 0.12]];
function dropInside(positions: Float32Array, indices: Uint32Array, info: SolidInfo): { indices: Uint32Array } {
  const { twins } = pairEdges(indices, positions.length / 3, positions);
  const { part, sizes } = partsOf(indices.length / 3, twins);
  if (sizes.length < 2) return { indices };
  const main = sizes.indexOf(Math.max(...sizes));
  const mainTris: number[] = [];
  const byPart = sizes.map((): number[] => []);
  for (let f = 0; f < part.length; f++) {
    if (part[f] === main) mainTris.push(indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]);
    else byPart[part[f]].push(f);
  }
  const count = rayCounter(positions, Uint32Array.from(mainTris));
  const drop = new Set<number>();
  byPart.forEach((faces, p) => {
    if (p === main || !faces.length) return;
    let inside = 0, votes = 0;
    for (const f of sampleFaces(faces, 3)) {
      const { centre } = faceFrame(positions, indices, f);
      for (const d of DIRS) {
        votes++;
        if (count(centre, d) % 2) inside++;
      }
    }
    if (inside > votes / 2) drop.add(p);
  });
  if (!drop.size) return { indices };
  info.inside = drop.size;
  const keep: number[] = [];
  for (let f = 0; f < part.length; f++) if (!drop.has(part[f])) keep.push(indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]);
  return { indices: Uint32Array.from(keep) };
}

function compact(positions: Float32Array, indices: Uint32Array): Mesh {
  const map = new Int32Array(positions.length / 3).fill(-1);
  let n = 0;
  for (const v of indices) if (map[v] < 0) map[v] = n++;
  const out = new Float32Array(n * 3);
  for (let v = 0; v < map.length; v++) if (map[v] >= 0) out.set(positions.subarray(v * 3, v * 3 + 3), map[v] * 3);
  return { positions: out, indices: indices.map((v) => map[v]) };
}
