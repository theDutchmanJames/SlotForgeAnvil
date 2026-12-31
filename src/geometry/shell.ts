// The shell: what the floor line is set with (the engine makes it, engine/src/cuts.cpp and
// squish.cpp), and a new wall built inwards from the outer
// skin. The outer skin never moves. For a model that is already hollow, its
// old inner skin is taken away first; for a solid or a single skin, the
// outer surface is used as it is.
import type { Mesh } from './types.ts';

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
