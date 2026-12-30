// Making a body fit its chassis: stretch or shorten it between the wheel
// arches, widen it, and flare the arches out. (The engine cuts the arches: engine/src/cuts.cpp.)
// Car frame: front at low X, Z up, centre line Y = 0.
import type { HammerBlow } from './hammer.ts';
import type { Vec3 } from './types.ts';

/** Stretch: along the car (x) between `from` and `to`, or across it (y) by `amount` in total. */
// The engine does it (engine/src/stretch.cpp): `where` puts the length where the body is plainest (or evenly);
// `widen` widens the whole body, only the middle, or only the wings round the arches.
// (A step of Anvil 1 has neither: it is left out when its project is opened, see project.ts.)
export type StretchParams =
  | { axis: 'x'; amount: number; from: number; to: number; where?: 'plain' | 'even'; zone?: [number, number] }
  | { axis: 'y'; amount: number; from?: number; to?: number; widen?: 'whole' | 'middle' | 'wings'; arches?: { x: number; width: number; top: number }[] };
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
