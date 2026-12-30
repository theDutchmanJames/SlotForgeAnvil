// Body shaping: taper or widen a stretch of the car, raise or lower it above a
// chosen height, and bend it by its outline. The engine does the work
// (engine/src/bodyshape.cpp); here is what the step holds, and what the form checks.
import type { Vec3 } from './types.ts';

/** Where to shape ({ from, to, blend, base } in mm) and by how much ({ front, rear, height } in percent). */
export interface BodyShapeParams {
  from: number;
  to: number;
  blend: number;
  base: number;
  front: number;
  rear: number;
  height: number;
}
/** The bend, in the same step: points of the body and where they were dragged to, how far it reaches (mm), and whether the wheel arches, which the engine looks for, stay as they are. (pins: points along them, in a step of an earlier Anvil; it stands for keep.) */
export interface BendParams {
  handles?: { from: Vec3; to: Vec3 }[];
  reach?: number;
  keep?: boolean;
  pins?: Vec3[];
}

// untrusted: the fields come from the form or a saved project.
export function checkBodyShape(p: any): BodyShapeParams {
  for (const k of ['from', 'to', 'blend', 'base', 'front', 'rear', 'height'])
    if (!Number.isFinite(p?.[k])) throw Error('Enter a number in every body shaping field.');
  if (p.to - p.from < 0.1) throw Error('The shaping region must be at least 0.1 mm long, and end after it starts.');
  if (p.blend < 0.05 || p.blend > (p.to - p.from) / 2) throw Error('The blend must be at least 0.05 mm and no more than half the region.');
  if (['front', 'rear', 'height'].some((k) => p[k] < -75 || p[k] > 100)) throw Error('Width and height changes must be between -75% and +100%.');
  return p;
}
