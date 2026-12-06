// The shell: the floor line, and a new wall built inwards from the outer
// skin. The outer skin never moves. For a model that is already hollow, its
// old inner skin is taken away first; for a solid or a single skin, the
// outer surface is used as it is.
import { bounds } from './bounds.ts';
import { cleanOut } from './cleanout.ts';
import { applySlice } from './engine.ts';
import { faceFrame, nearestPoint, rayCaster, rayCasterFacing, sampleFaces } from './rays.ts';
import { next, pairEdges, partsOf, splitTouching } from './topology.ts';
import type { RayCast } from './rays.ts';
import type { Tape } from './tape.ts';
import type { Mesh, Vec3 } from './types.ts';

/** The floor line: its height, and whether to cut there or squish the lower body up onto it. */
export interface FloorParams {
  mode?: string;
  at: number;
  blend?: number;
  closeWalls?: boolean;
}
export interface FloorResult extends Mesh {
  info: { pressed?: number; walls: number };
}
/** A painted stroke of wall thickness: soft-edged, within radius of at. */
export interface WallStroke {
  at: readonly number[];
  radius: number;
  wall: number;
}
/** How thick the wall is: the base wall, towards top at the roof if set, and painted strokes. */
export interface WallSpec {
  wall: number;
  top?: number | null;
  strokes?: readonly WallStroke[] | null;
}
/** The Hollow step. clean: clean out first (see cleanout.ts). */
export interface HollowParams extends Partial<WallSpec> {
  clean?: boolean;
}
export interface HollowInfo {
  cleaned?: number;
  oldWall?: number;
  scraps?: number;
  solid?: number;
}
export interface HollowResult extends Mesh {
  info: HollowInfo;
}

// ------------------------------------------------------------ floor line

// at: height of the floor line. cut: remove what is below. squish: press the
// lower body up onto the line over a blend zone above it, then open it there.
export function applyFloor(mesh: Mesh, { mode = 'cut', at, blend = 6, closeWalls = true }: FloorParams): FloorResult {
  if (!Number.isFinite(at)) throw Error('Set the height of the floor line.');
  const b = bounds(mesh.positions);
  if (at <= b.min[2] + 1e-6 && mode === 'cut') throw Error('The floor line is below the car: raise it to open the underside.');
  let m = mesh;
  let info: { pressed?: number } = {};
  if (mode === 'squish') {
    if (!(blend > 0)) throw Error('Enter how high the squish reaches.');
    const zb = at + blend,
      z0 = b.min[2];
    if (at > z0) {
      const ratio = (zb - z0) / (zb - at); // how much the zone is pressed together
      const p = Float32Array.from(mesh.positions);
      for (let i = 2; i < p.length; i += 3) {
        if (p[i] >= zb) continue;
        const s = (p[i] - z0) / (zb - z0);
        // Smooth at the top of the zone where possible, straight if pressed hard.
        const f = ratio <= 2 ? (ratio - 1) * s * s + (2 - ratio) * s : s;
        p[i] = at + (zb - at) * f;
      }
      m = { positions: p, indices: mesh.indices };
      info.pressed = Math.round((1 - 1 / ratio) * 100);
    }
    // Open the underside just above the pressed-flat bottom.
    const cut = applySlice(m, { axis: 'z', at: at + Math.min(0.05, blend * 0.01), keep: 'above', cap: closeWalls, walls: true });
    return { positions: cut.positions, indices: cut.indices, info: { ...info, walls: cut.info.capped ?? 0 } };
  }
  // A shell's wall is closed along the cut, so it stays solid between its
  // skins; the inside of the body stays open underneath.
  const cut = applySlice(m, { axis: 'z', at, keep: 'above', cap: closeWalls, walls: true });
  return { positions: cut.positions, indices: cut.indices, info: { ...info, walls: cut.info.capped ?? 0 } };
}

// ------------------------------------------------------------ which skin is which

// Already hollow? From outward-looking faces, the next surface inwards is
// close by in a shell, far away in a solid.
export function wallEstimate(mesh: Mesh, cast: RayCast): number | null {
  const { positions, indices } = mesh;
  const n = indices.length / 3;
  const diag = Math.hypot(...bounds(positions).size);
  const eps = diag * 1e-5;
  const all = Array.from({ length: n }, (_, i) => i);
  const walls: number[] = [];
  for (const f of sampleFaces(all, 500)) {
    const { centre, normal } = faceFrame(positions, indices, f);
    if (!normal) continue;
    if (cast(centre.map((x, k) => x + normal[k] * eps), normal) !== Infinity) continue;
    const d = cast(centre.map((x, k) => x - normal[k] * eps), normal.map((x) => -x));
    if (d !== Infinity) walls.push(d + eps);
  }
  walls.sort((a, b) => a - b);
  return walls.length ? walls[Math.floor(walls.length / 2)] : null;
}

// Label each triangle: 1 outer skin, 0 inner skin. From just in front of a
// surface, look around, but only sideways and upwards: the underside of a
// body is open, and looking down through it would make the inside look like
// the outside. Outside surfaces reach open air in a good share of those
// directions; the inside of the body only through a window. Where a surface
// is closed in (the cabin, a wheel well, a vent) the two sides of the wall
// are compared instead. Spread-out samples decide; every other triangle takes
// the answer of the nearest sample across its own surface.
export const LOOK = (() => {
  const dirs: Vec3[] = [];
  const count = 96;
  for (let i = 0; i < count; i++) {
    const z = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(1 - z * z);
    const a = i * Math.PI * (3 - Math.sqrt(5));
    if (z >= -0.1) dirs.push([r * Math.cos(a), r * Math.sin(a), z]);
  }
  return dirs;
})();

export function openAir(cast: RayCast, centre: readonly number[], normal: readonly number[], gap: number): number | null {
  const q = centre.map((x, k) => x + normal[k] * gap);
  let seen = 0,
    out = 0;
  for (const d of LOOK) {
    if (d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2] < 0.15) continue;
    seen++;
    if (cast(q, d) === Infinity) out++;
  }
  return seen >= 3 ? out / seen : null;
}

export function classifySkins(mesh: Mesh, cast: RayCast): Int8Array {
  const { positions, indices } = mesh;
  const n = indices.length / 3;
  const b = bounds(positions);
  const { twins } = pairEdges(indices, positions.length / 3, positions);
  const gap = Math.hypot(...b.size) * 2e-4;
  const label = new Int8Array(n).fill(-1);
  const step = Math.max(1, Math.floor(n / 9000));
  const queue: number[] = [];
  const mid = b.min.map((v, k) => (v + b.max[k]) / 2);
  const half = b.size.map((s) => Math.max(s / 2, 1e-6));
  const reach = (p: readonly number[]) => Math.hypot(...p.map((x, k) => (x - mid[k]) / half[k]));
  for (let f = 0; f < n; f += step) {
    const { centre, normal } = faceFrame(positions, indices, f);
    if (!normal) continue;
    // Clearly in the open: outside.
    const s = normal[2] < -0.6 ? null : openAir(cast, centre, normal, gap);
    if (s != null && s > 0.25) label[f] = 1;
    else {
      // Closed in (the cabin, but also a wheel well or a vent): across the
      // wall, the side further out from the middle of the car is outside.
      const back = normal.map((x) => -x);
      const d = cast(centre.map((x, k) => x + back[k] * gap), back);
      if (d === Infinity) label[f] = 1;
      else label[f] = reach(centre) >= reach(centre.map((x, k) => x + back[k] * (d + gap))) ? 1 : 0;
    }
    queue.push(f);
  }
  for (let i = 0; i < queue.length; i++) {
    const f = queue[i];
    for (let e = f * 3; e < f * 3 + 3; e++) {
      const t2 = twins[e];
      if (t2 < 0) continue;
      const g = Math.floor(t2 / 3);
      if (label[g] >= 0) continue;
      label[g] = label[f];
      queue.push(g);
    }
  }
  for (let f = 0; f < n; f++) if (label[f] < 0) label[f] = 1;
  return label;
}

// ------------------------------------------------------------ the new wall

// Wall thickness for a point: the base wall, thinning towards the roof if
// asked, then any painted strokes on top (soft-edged, last one wins).
export function thicknessAt(p: ArrayLike<number>, opts: WallSpec, zmin: number, zmax: number): number {
  let t = opts.wall;
  if (Number.isFinite(opts.top)) {
    const h = Math.min(1, Math.max(0, (p[2] - zmin) / Math.max(zmax - zmin, 1e-6)));
    t = opts.wall + (opts.top! - opts.wall) * h;
  }
  for (const s of opts.strokes ?? []) {
    const d = Math.hypot(p[0] - s.at[0], p[1] - s.at[1], p[2] - s.at[2]);
    if (d >= s.radius) continue;
    const x = d / s.radius;
    const w = 1 - x * x * (3 - 2 * x); // soft edge
    t = t + (s.wall - t) * w;
  }
  return t;
}

export function applyHollow(mesh: Mesh, opts: HollowParams, { tape }: { tape?: Tape } = {}): HollowResult {
  const o = { wall: 1, top: null, strokes: [], ...opts };
  if (!(o.wall > 0)) throw Error('Enter a wall thickness above 0.');
  const info: HollowInfo = {};
  // Clean out first (see cleanout.js): what is not the outside goes, and
  // all below the shrunk car, so the shell is empty and open underneath.
  if (o.clean) {
    const thickest = Math.max(o.wall, Number.isFinite(o.top) ? o.top! : 0, ...(o.strokes ?? []).map((s) => s.wall ?? 0));
    const c = cleanOut(mesh, { wall: thickest, tape });
    mesh = c.mesh;
    info.cleaned = c.info.removed;
  }
  let { positions, indices } = mesh;
  let cast = rayCaster(positions, indices);
  const b0 = bounds(positions);

  // A model that is already hollow: keep only its outer skin (cleaned out,
  // there is only the outer skin left).
  const wall = o.clean ? null : wallEstimate(mesh, cast);
  if (wall != null && wall < b0.size[2] * 0.2) {
    const label = classifySkins(mesh, cast);
    const keep = [];
    for (let f = 0; f < label.length; f++) if (label[f] === 1) keep.push(indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]);
    info.oldWall = wall;
    indices = Uint32Array.from(keep);
    ({ positions, indices } = compact(positions, indices));
  }

  // Where two openings touch at one corner, give each its own corner, so
  // the band along the openings never doubles up. Then drop stray scraps.
  {
    const { twins } = pairEdges(indices, positions.length / 3, positions);
    ({ positions, indices } = splitTouching(positions, indices, twins));
    const t2 = pairEdges(indices, positions.length / 3, positions).twins;
    const { part, sizes } = partsOf(indices.length / 3, t2);
    const biggest = Math.max(...sizes);
    const keep = [];
    for (let f = 0; f < part.length; f++)
      if (sizes[part[f]] >= Math.max(4, biggest * 0.002)) keep.push(indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]);
    info.scraps = indices.length / 3 - keep.length / 3;
    ({ positions, indices } = compact(positions, Uint32Array.from(keep)));
    cast = rayCaster(positions, indices);
  }

  const V = positions.length / 3,
    F = indices.length / 3;
  const { twins } = pairEdges(indices, V);
  let open = 0;
  for (const t of twins) if (t < 0) open++;
  if (!open) throw Error('The body is closed all round. Set the floor line first, so the underside is open.');

  // Smoothed vertex normals, so the inner wall does not crease where the outer one does.
  const normals = new Float64Array(V * 3);
  for (let f = 0; f < F; f++) {
    const { normal, area } = faceFrame(positions, indices, f);
    if (!normal) continue;
    for (let k = 0; k < 3; k++) {
      const v = indices[f * 3 + k] * 3;
      for (let c = 0; c < 3; c++) normals[v + c] += normal[c] * area;
    }
  }
  const nb = Array.from({ length: V }, (): number[] => []);
  for (let f = 0; f < F; f++)
    for (let k = 0; k < 3; k++) nb[indices[f * 3 + k]].push(indices[f * 3 + ((k + 1) % 3)]);
  const unit = (arr: Float64Array) => {
    for (let v = 0; v < V; v++) {
      const l = Math.hypot(arr[v * 3], arr[v * 3 + 1], arr[v * 3 + 2]) || 1;
      for (let c = 0; c < 3; c++) arr[v * 3 + c] /= l;
    }
  };
  unit(normals);
  for (let it = 0; it < 3; it++) {
    const copy = normals.slice();
    for (let v = 0; v < V; v++) {
      const s = [copy[v * 3], copy[v * 3 + 1], copy[v * 3 + 2]];
      for (const w of nb[v]) for (let c = 0; c < 3; c++) s[c] += copy[w * 3 + c];
      for (let c = 0; c < 3; c++) normals[v * 3 + c] = s[c];
    }
    unit(normals);
  }

  // Inner points: straight in by the wall, but never past half the space
  // to the other side of the body. Then, where the point is still closer than
  // the wall to some other part of the outside (a pillar, a lip, a bumper
  // beside it, the inside of a tight curve), it is moved away from that until
  // it is a wall away. A point is only ever put where the straight line from
  // its own outer corner reaches without passing through the skin, and never
  // below the bottom of the car, so the inner skin cannot come out on the
  // outside (through a window, under a sill or into an arch).
  const b = bounds(positions);
  const inner = new Float32Array(V * 3);
  const want = new Float32Array(V);
  const rimCorner = new Uint8Array(V);
  for (let e = 0; e < indices.length; e++) if (twins[e] < 0) rimCorner[indices[e]] = rimCorner[indices[next(e)]] = 1;
  const meets = new Uint8Array(V); // thinner than two walls: the inner walls meet in the middle
  let thinned = 0;
  const eps = Math.hypot(...b.size) * 1e-5;
  const nearest = nearestPoint(positions, indices);
  const reaches = (p: readonly number[], x: readonly number[]) => {
    const d = x.map((q, c) => q - p[c]);
    const l = Math.hypot(...d);
    if (l < eps) return true;
    const u = d.map((q) => q / l);
    return cast(p.map((q, c) => q + u[c] * eps), u) >= l - eps;
  };
  // Inside the body and above its lowest point; else as far along the way there as it can go.
  const allowed = (p: readonly number[], x: number[]) => {
    if (x[2] < b.min[2]) {
      const k = p[2] > b.min[2] ? (p[2] - b.min[2]) / (p[2] - x[2]) : 0;
      x = p.map((q, c) => q + (x[c] - q) * k);
    }
    return reaches(p, x) ? x : null;
  };
  for (let v = 0; v < V; v++) {
    const p = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
    const n = [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]];
    let t = thicknessAt(p, o, b.min[2], b.max[2]);
    const room = cast(p.map((x, c) => x - n[c] * eps), n.map((x) => -x));
    // Thinner than two walls (a wing, a flare, a mirror): stop halfway. The
    // inner walls from both sides meet in the middle and the part stays solid.
    if (room !== Infinity && room < t * 2.1) {
      t = room * 0.5;
      thinned++;
      meets[v] = 1;
    }
    want[v] = t;
    let x = allowed(p, p.map((q, c) => q - n[c] * t)) ?? [...p];
    // A corner on the edge of an opening goes straight in, so the band across
    // the wall there stays square to it.
    for (let i = 0; i < 6 && !rimCorner[v]; i++) {
      const near = nearest(x);
      if (!near || near.d >= t * 0.97) break;
      // Close to the edge of an opening is not close to another part of the skin.
      if (rimCorner[near.tri[0]] || rimCorner[near.tri[1]] || rimCorner[near.tri[2]]) break;
      let dir = x.map((q, c) => q - near.at[c]);
      const dl = Math.hypot(...dir);
      if (dl < eps) break;
      dir = dir.map((q) => q / dl);
      // On the outer side of that part of the skin: leave it where it is.
      if (dir[0] * near.n[0] + dir[1] * near.n[1] + dir[2] * near.n[2] > 0) break;
      const y = allowed(p, near.at.map((q, c) => q + dir[c] * t));
      if (!y) break;
      x = y;
    }
    for (let c = 0; c < 3; c++) inner[v * 3 + c] = x[c];
  }
  // Even out the inner skin where offsetting bunched it up, but keep each
  // corner's own wall: only the direction is shared with the neighbours. A
  // point that would come closer to the skin than its wall, out through it or
  // below the car stays where it was.
  for (let it = 0; it < 2; it++) {
    const copy = inner.slice();
    for (let v = 0; v < V; v++) {
      if (!nb[v].length) continue;
      const s = [0, 0, 0];
      for (const w of nb[v]) for (let c = 0; c < 3; c++) s[c] += copy[w * 3 + c] - positions[w * 3 + c];
      const own = [0, 1, 2].map((c) => copy[v * 3 + c] - positions[v * 3 + c]);
      const len = Math.hypot(...own);
      const avg = s.map((x) => x / nb[v].length);
      const dir = own.map((x, c) => x + avg[c]);
      const dl = Math.hypot(...dir) || 1;
      const p = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
      const y = p.map((q, c) => q + (dir[c] / dl) * len);
      if (y[2] < b.min[2] || !reaches(p, y)) continue;
      const before = nearest([copy[v * 3], copy[v * 3 + 1], copy[v * 3 + 2]])?.d ?? 0;
      if ((nearest(y)?.d ?? 0) < Math.min(before, want[v] * 0.97)) continue;
      for (let c = 0; c < 3; c++) inner[v * 3 + c] = y[c];
    }
  }
  // Where the inner skin still folds over itself (the outside curves in
  // tighter than the wall, or has fine detail), first slide those corners
  // sideways towards the middle of their neighbours, then bring any still
  // folded a little way back towards their outer corner. Along that line the
  // point cannot leave the body; the wall there is thinner, and the thickness
  // view shows it.
  const turnedAt = (f: number) => {
    const a = indices[f * 3], bb = indices[f * 3 + 1], c = indices[f * 3 + 2];
    const fo = faceFrame(positions, indices, f).normal;
    if (!fo) return false;
    const u = [0, 1, 2].map((k) => inner[bb * 3 + k] - inner[a * 3 + k]);
    const w = [0, 1, 2].map((k) => inner[c * 3 + k] - inner[a * 3 + k]);
    return (u[1] * w[2] - u[2] * w[1]) * fo[0] + (u[2] * w[0] - u[0] * w[2]) * fo[1] + (u[0] * w[1] - u[1] * w[0]) * fo[2] < 0;
  };
  // Ten sideways passes, then up to eight steps back of a tenth each.
  const SLIDES = 10, BACKS = 8, BACKF = 0.9;
  for (let it = 0; it < SLIDES + BACKS; it++) {
    const folded = new Uint8Array(V);
    let any = false;
    for (let f = 0; f < F; f++) if (turnedAt(f)) for (let k = 0; k < 3; k++) (folded[indices[f * 3 + k]] = 1), (any = true);
    if (!any) break;
    const copy = inner.slice();
    for (let v = 0; v < V; v++) {
      // Where the walls meet in the middle of a thin part, the fold is meant: leave it.
      if (!folded[v] || meets[v]) continue;
      const p = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
      if (it < SLIDES) {
        const n = [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]];
        const x = [copy[v * 3], copy[v * 3 + 1], copy[v * 3 + 2]];
        const d = [0, 0, 0];
        for (const w of nb[v]) for (let c = 0; c < 3; c++) d[c] += copy[w * 3 + c] / nb[v].length;
        for (let c = 0; c < 3; c++) d[c] -= x[c];
        const along = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
        const y = x.map((q, c) => q + d[c] - along * n[c]);
        if (y[2] < b.min[2] || !reaches(p, y)) continue;
        for (let c = 0; c < 3; c++) inner[v * 3 + c] = y[c];
      } else for (let c = 0; c < 3; c++) inner[v * 3 + c] = p[c] + (copy[v * 3 + c] - p[c]) * BACKF;
    }
  }
  // Outer skin, inner skin (turned inside out) and a band along every opening.
  const pos = new Float32Array(V * 6);
  pos.set(positions);
  pos.set(inner, V * 3);
  const tri: number[] = [];
  for (let f = 0; f < F; f++) tri.push(indices[f * 3], indices[f * 3 + 1], indices[f * 3 + 2]);
  for (let f = 0; f < F; f++) tri.push(indices[f * 3] + V, indices[f * 3 + 2] + V, indices[f * 3 + 1] + V);
  for (let e = 0; e < indices.length; e++) {
    if (twins[e] >= 0) continue;
    const a = indices[e], c = indices[next(e)];
    tri.push(c, a, a + V, c, a + V, c + V);
  }
  info.solid = thinned; // corners where the body stays solid
  return { positions: pos, indices: Uint32Array.from(tri), info };
}

function compact(positions: Float32Array, indices: Uint32Array) {
  const map = new Int32Array(positions.length / 3).fill(-1);
  let n = 0;
  for (const v of indices) if (map[v] < 0) map[v] = n++;
  const out = new Float32Array(n * 3);
  for (let v = 0; v < map.length; v++) if (map[v] >= 0) out.set(positions.subarray(v * 3, v * 3 + 3), map[v] * 3);
  return { positions: out, indices: indices.map((v) => map[v]) };
}

// ------------------------------------------------------------ measuring the wall

// Two inner walls closer than this have met in the middle of a solid part.
const MEETING = 0.06;

// Wall thickness at every corner: inwards along the corner's normal to the next surface.
export function wallThickness(mesh: Mesh): Float32Array {
  const { positions, indices } = mesh;
  const V = positions.length / 3;
  const normals = new Float64Array(V * 3);
  for (let f = 0; f < indices.length / 3; f++) {
    const { normal, area } = faceFrame(positions, indices, f);
    if (!normal) continue;
    for (let k = 0; k < 3; k++) {
      const v = indices[f * 3 + k] * 3;
      for (let c = 0; c < 3; c++) normals[v + c] += normal[c] * area;
    }
  }
  const cast = rayCasterFacing(positions, indices);
  const eps = Math.hypot(...bounds(positions).size) * 1e-5;
  const out = new Float32Array(V).fill(Infinity);
  // The faces round each corner, for the corners on a sharp edge.
  const F = indices.length / 3;
  const fn = new Float32Array(F * 3);
  const start = new Int32Array(V + 1);
  for (let f = 0; f < F; f++) {
    const { normal } = faceFrame(positions, indices, f);
    if (normal) fn.set(normal, f * 3);
    for (let k = 0; k < 3; k++) start[indices[f * 3 + k] + 1]++;
  }
  for (let v = 0; v < V; v++) start[v + 1] += start[v];
  const ring = new Int32Array(F * 3), at = start.slice(0, V);
  for (let f = 0; f < F; f++) for (let k = 0; k < 3; k++) ring[at[indices[f * 3 + k]]++] = f;
  const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  // Straight in along d from p, to the far side of the wall: the first
  // surface facing the way the ray goes (where it leaves the material). A
  // surface facing back at it is the same side again (a fold of a grainy
  // inner wall, the next bump of a scan's outside) and is looked through.
  const through = (p: readonly number[], d: readonly number[]) => {
    let q = p.map((x, c) => x + d[c] * eps),
      total = eps;
    for (let i = 0; i < 8; i++) {
      const hit = cast(q, d);
      if (!hit) return i ? total : Infinity;
      total += hit.t + eps;
      q = q.map((x, c) => x + d[c] * (hit.t + eps));
      if (dot(hit.n, d) <= 0) continue;
      // Where inner walls meet in the middle of a solid part, look through
      // the meeting point: the material carries on behind it. And leaving
      // twice in a row means the first was a fold of a wall crossing itself
      // (a grainy inner wall): the far side is the second.
      const behind = cast(q, d);
      if (!behind) return total;
      const leavesAgain = dot(behind.n, d) > 0;
      if (behind.t > MEETING && !leavesAgain) return total;
      if (leavesAgain && behind.t > 4) return total;
      total += behind.t + eps;
      q = q.map((x, c) => x + d[c] * (behind.t + eps));
      if (leavesAgain) {
        // That second leaving is the far side, unless more of the same follows.
        const next = cast(q, d);
        if (!next || dot(next.n, d) <= 0 || next.t > MEETING) return total;
      }
    }
    return total;
  };
  for (let v = 0; v < V; v++) {
    const n = [normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]];
    const l = Math.hypot(...n);
    if (!l) continue;
    const d = n.map((x) => -x / l);
    const p = [positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]];
    // On a sharp edge (the rim round an opening: the outside turning into
    // the band across the wall) the mean facing points across the corner and
    // a ray along it cuts the corner short. There: straight in from each face
    // round it, and the middle of those, so a rim reads its wall; a thin
    // flange still reads thin across its faces.
    let sharp = false;
    for (let a = start[v]; a < start[v + 1] && !sharp; a++) {
      const f = ring[a];
      if (-(fn[f * 3] * d[0] + fn[f * 3 + 1] * d[1] + fn[f * 3 + 2] * d[2]) < 0.7) sharp = true;
    }
    const each: number[] = [];
    if (sharp) {
      const seen: number[][] = [];
      for (let a = start[v]; a < start[v + 1]; a++) {
        const f = ring[a];
        const m = [-fn[f * 3], -fn[f * 3 + 1], -fn[f * 3 + 2]];
        if (!(m[0] || m[1] || m[2]) || seen.some((s2) => dot(s2, m) > 0.98)) continue;
        seen.push(m);
        each.push(through(p, m));
      }
    }
    // The larger of that and straight in along the corner's own facing: on
    // a grainy wall the faces round a corner tilt a lot, and rays along
    // them graze the surface and read short.
    const straight = through(p, d);
    if (each.length) {
      each.sort((x, y) => x - y);
      out[v] = Math.max(straight, each[Math.floor((each.length - 1) / 2)]);
    } else out[v] = straight;
  }
  return out;
}

// Volume of a closed mesh, in mm³.
export function volume({ positions: p, indices: t }: Mesh): number {
  let v = 0;
  for (let f = 0; f < t.length; f += 3) {
    const a = t[f] * 3, b = t[f + 1] * 3, c = t[f + 2] * 3;
    v +=
      p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
      p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
      p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}
