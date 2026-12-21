// The shell: the floor line, and a new wall built inwards from the outer
// skin. The outer skin never moves. For a model that is already hollow, its
// old inner skin is taken away first; for a solid or a single skin, the
// outer surface is used as it is.
import { bounds } from './bounds.ts';
import { applySlice } from './engine.ts';
import { faceFrame, rayCasterFacing, sampleFaces } from './rays.ts';
import { pairEdges} from './topology.ts';
import type { RayCast } from './rays.ts';
import type { Mesh, Vec3 } from './types.ts';

/** The floor line: its height, and whether to cut there or squish the lower body up onto it. */
export interface FloorParams {
  mode?: string;
  at: number;
  /** Anvil 2.0, in the engine: the line at the back (a rake), a lip kept and how high the floor is opened. */
  atRear?: number;
  lip?: number;
  openTo?: number;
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
/** How finely a Hollow works: faster and rougher, or slower and finer. */
export type HollowDetail = 'fast' | 'normal' | 'fine';
/** Each detail's grid, against Normal's. */
export const DETAIL_SCALE: Record<HollowDetail, number> = { fast: 1.5, normal: 1, fine: 0.7 };
/** The Hollow step. clean: clean out first (see cleanout.ts). */
export interface HollowParams extends Partial<WallSpec> {
  clean?: boolean;
  /** Fine-tuning; each left out is as it always was. */
  detail?: HollowDetail;
  /** The inside evened out: 0 off, 1 a little, 2 more. */
  smooth?: number;
}
export interface HollowInfo {
  cleaned?: number;
  oldWall?: number;
  scraps?: number;
  solid?: number;
  /** Openings smaller than the wall allows, closed. */
  closed?: number;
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
// As LOOK, all round (down too).
const LOOK_ALL: Vec3[] = Array.from({ length: 96 }, (_, i) => {
  const z = 1 - (2 * (i + 0.5)) / 96;
  const r = Math.sqrt(1 - z * z);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return [r * Math.cos(a), r * Math.sin(a), z] as Vec3;
});

export function openAir(cast: RayCast, centre: readonly number[], normal: readonly number[], gap: number, look: readonly Vec3[] = LOOK): number | null {
  const q = centre.map((x, k) => x + normal[k] * gap);
  let seen = 0,
    out = 0;
  for (const d of look) {
    if (d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2] < 0.15) continue;
    seen++;
    if (cast(q, d) === Infinity) out++;
  }
  return seen >= 3 ? out / seen : null;
}

export function classifySkins(mesh: Mesh, cast: RayCast, shell = false): Int8Array {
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
  const thin = Math.max(...b.size) * 0.03;
  const wide = thin * 3;
  for (let f = 0; f < n; f += step) {
    const { centre, normal } = faceFrame(positions, indices, f);
    if (!normal) continue;
    // Clearly in the open: outside.
    const s = normal[2] < -0.6 ? null : openAir(cast, centre, normal, gap);
    if (s != null && s > 0.25) {
      // In the open, unless (a model already hollow) the other side of the
      // wall is far more so: in a body with no glass and no floor the inside
      // of a door looks out through the windows and underneath, though much
      // less than its outside.
      let inside = false;
      // (Across the inside: a lamp's underside looks down onto the wing.)
      if (shell && s < 0.6 && cast(centre.map((x, k) => x + normal[k] * gap), normal) > wide) {
        const back = normal.map((x) => -x);
        const d = cast(centre.map((x, k) => x + back[k] * gap), back);
        if (d < wide) {
          const sB = openAir(cast, centre.map((x, k) => x + back[k] * (d + gap)), back, gap);
          inside = sB != null && sB - s > 0.3;
        }
      }
      label[f] = inside ? 0 : 1;
    } else {
      // Closed in (the cabin, but also a wheel well or a vent): across the
      // wall, the side further out from the middle of the car is outside.
      // Across a thin skin, the side clearly more in the open is outside: a
      // nose below the car's middle height is further out on its inside.
      const back = normal.map((x) => -x);
      const d = cast(centre.map((x, k) => x + back[k] * gap), back);
      if (d === Infinity) label[f] = 1;
      else {
        const across = centre.map((x, k) => x + back[k] * (d + gap));
        // (Looking all round: the faces here may face down.)
        const sF = d < thin ? openAir(cast, centre, normal, gap, LOOK_ALL) : null;
        const sB = sF != null ? openAir(cast, across, back, gap, LOOK_ALL) : null;
        if (sF != null && sB != null && Math.abs(sF - sB) > 0.3) label[f] = sF > sB ? 1 : 0;
        else label[f] = reach(centre) >= reach(across) ? 1 : 0;
      }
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
  // (A model already hollow.) A small patch of outer skin with only inner
  // skin all round, and little open air in sight, is inside too: the step on
  // a block inside the body (a wheel tub, a mounting post), too narrow to
  // look across.
  if (shell) {
    const seen = new Uint8Array(n);
    const patch: number[] = [];
    for (let f0 = 0; f0 < n; f0++) {
      if (label[f0] !== 1 || seen[f0]) continue;
      patch.length = 0;
      patch.push(f0);
      seen[f0] = 1;
      let open = false,
        inner = false;
      for (let i = 0; i < patch.length; i++)
        for (let e = patch[i] * 3; e < patch[i] * 3 + 3; e++) {
          const t2 = twins[e];
          if (t2 < 0) {
            open = true;
            continue;
          }
          const g = Math.floor(t2 / 3);
          if (label[g] === 0) inner = true;
          else if (!seen[g]) {
            seen[g] = 1;
            patch.push(g);
          }
        }
      if (!inner || open || patch.length > n * 0.01) continue;
      // ...and shut in: a lamp or a pipe on top is in the open.
      const air: number[] = [];
      for (let i = 0; i < patch.length; i += Math.max(1, Math.floor(patch.length / 12))) {
        const { centre, normal } = faceFrame(positions, indices, patch[i]);
        const a = normal ? openAir(cast, centre, normal, gap, LOOK_ALL) : null;
        if (a != null) air.push(a);
      }
      air.sort((x, y) => x - y);
      if (air.length && air[Math.floor(air.length / 2)] < 0.4) for (const f of patch) label[f] = 0;
    }
  }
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
