// Smooth scan: takes the grain out of a scanned surface and straightens the
// ragged rims around openings and cut edges, without rounding creases or
// shrinking the body. No point moves further than it is allowed to, the
// triangles stay as they are (a closed mesh stays closed) and none turns over.
//
// 1. Bilateral normal filtering: each triangle's direction becomes the
//    average of its neighbours' that already point about the same way. Grain
//    goes, a crease keeps its two sides apart.
// 2. Crease lines (where the cleaned directions meet at an angle), such as
//    rims, are straightened across the line only, and the surface beside them
//    follows, fading out.
// 3. The points move to fit the cleaned directions (Sun et al. 2007).
//
// Every move is checked: one that would turn a triangle over, or stand it on
// edge, is halved or left out.
//
// params: { strength (1-10), tolerance (mm, the surface), rim (mm, rims and
//           creases), edges (straighten rims), protect }
import type { Mesh } from './types.ts';

/** What Smooth scan is set to (see the top of this file). */
export interface ScanSmoothParams {
  strength?: number;
  tolerance?: number;
  rim?: number;
  edges?: boolean;
  protect?: boolean;
}
export interface ScanSmoothInfo {
  moved: number;
  most: number;
  mean: number;
  creasePoints: number;
  refused: number;
  restored: number;
}
export interface ScanSmoothResult extends Mesh {
  info: ScanSmoothInfo;
}


export function checkScanSmooth({ strength, tolerance, rim = tolerance }: { strength: number; tolerance: number; rim?: number }): void {
  if (!(strength >= 1 && strength <= 10)) throw Error('Choose a strength from 1 to 10.');
  if (!(tolerance > 0) || !Number.isFinite(tolerance)) throw Error('Enter how far the surface may move, above 0.');
  if (!(rim > 0) || !Number.isFinite(rim)) throw Error('Enter how far the rims may move, above 0.');
}
