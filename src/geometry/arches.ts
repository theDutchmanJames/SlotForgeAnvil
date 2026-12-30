// Making a body fit its chassis: stretch or shorten it between the wheel
// arches, widen it, and flare the arches out. (The engine cuts the arches: engine/src/cuts.cpp.)
// Car frame: front at low X, Z up, centre line Y = 0.
import { bounds } from './bounds.ts';
import type { HammerBlow } from './hammer.ts';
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
