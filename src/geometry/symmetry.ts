// Symmetrize: keep one side of the car and mirror it over the other, so both
// sides match exactly. The model is cut on the centre line (Y = at), the side
// that goes is dropped, and the mirrored copy is joined to the kept side
// along the cut, so a closed model stays closed. Car frame: +Y right.
import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { HitPointInfo } from 'three-mesh-bvh';
import { bounds } from './engine.ts';
import type { Mesh } from './types.ts';

export type SymmetrySide = 'left' | 'right' | 'average';
export interface SymmetrizeParams {
  keep: SymmetrySide;
  at?: number;
  /** Anvil 2.0 (the engine): the mirror plane turned about the vertical and tilted about the length, degrees. */
  turn?: number;
  tilt?: number;
}
export interface SymmetrizeResult extends Mesh {
  info: { kept: SymmetrySide; at: number };
}
/** How far the sides differ about one centre line (mm). */
export interface SymmetryMismatch {
  mean: number;
  typical: number;
  most: number;
}
export interface SymmetryReport {
  best: number;
  atBest: SymmetryMismatch;
  atZero: SymmetryMismatch;
  /** From the engine: the best plane's turn and tilt (degrees). */
  turn?: number;
  tilt?: number;
}

// How well the two sides match about the line Y = at: corners of one side,
// mirrored, against the surface. Returns the typical and the largest
// difference (mm), from a spread of samples.
function mismatch(bvh: MeshBVH, P: Float32Array, at: number, samples: readonly number[]): SymmetryMismatch {
  const p = new Vector3(), target = {} as HitPointInfo;
  const d: number[] = [];
  for (const v of samples) {
    const hit = bvh.closestPointToPoint(p.set(P[v * 3], 2 * at - P[v * 3 + 1], P[v * 3 + 2]), target);
    if (hit) d.push(hit.distance);
  }
  const mean = d.reduce((s, x) => s + x, 0) / Math.max(d.length, 1);
  d.sort((a, b) => a - b);
  return { mean, typical: d[Math.floor(d.length / 2)] ?? 0, most: d[Math.floor(d.length * 0.98)] ?? 0 };
}

// The centre line where the two sides match best, near Y = 0, and how much
// the sides differ about it and about Y = 0.
export function symmetryReport(mesh: Mesh, count = 1500): SymmetryReport {
  const P = mesh.positions;
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(P, 3));
  geo.setIndex(new BufferAttribute(Uint32Array.from(mesh.indices), 1));
  const bvh = new MeshBVH(geo);
  const V = P.length / 3;
  const step = Math.max(1, Math.floor(V / count));
  const samples: number[] = [];
  for (let v = 0; v < V; v += step) samples.push(v);
  const w = bounds(P).size[1];
  // Coarse search over ±5% of the width, then finer round the best.
  // The average difference: the middle one is often 0 whatever the line, as
  // the roof and the ends mirror onto themselves.
  let best = 0, bestScore = mismatch(bvh, P, 0, samples).mean;
  for (let span = w * 0.05, round = 0; round < 3; round++, span /= 8) {
    const centre = best;
    for (let i = -8; i <= 8; i++) {
      const c = centre + (span * i) / 8;
      const s = mismatch(bvh, P, c, samples).mean;
      if (s < bestScore - 1e-9) {
        bestScore = s;
        best = c;
      }
    }
  }
  return { best, atBest: mismatch(bvh, P, best, samples), atZero: mismatch(bvh, P, 0, samples) };
}
