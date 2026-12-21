// Round an edge: brush along a sharp edge (a cut, a window, an arch lip, a
// panel's corner) and it is softened to a round of the size set, so it
// prints cleanly and looks pressed rather than cut. Only edges sharper than
// the angle set, inside the brushed spots, are rounded; open edges (the rim
// of an opening in a single skin) stay where they are.
// The spots are places in space, so the step finds its edge again after the
// steps before it change.
import type { Vec3 } from './types.ts';

export interface RoundStroke {
  at: Vec3;
  radius: number;
}
export interface RoundParams {
  strokes: RoundStroke[];
  /** How big the round is, in mm. */
  size: number;
  /** Edges sharper than this (degrees between the faces) are rounded. */
  angle?: number;
  /** Anvil 2.0 (the engine): a true round, or a flat chamfer. */
  profile?: 'round' | 'chamfer';
}


export function checkRound(p: RoundParams): void {
  if (!Array.isArray(p.strokes) || !p.strokes.every((s) => s && Array.isArray(s.at) && s.at.length === 3 && s.at.every(Number.isFinite) && s.radius > 0)) throw Error('This round is damaged. Remove the step and brush again.');
  if (!p.strokes.length) throw Error('Brush along the edge to round it.');
  if (!(p.size >= 0.05 && p.size <= 10)) throw Error('Give the round a size between 0.05 and 10 mm.');
  if (p.angle !== undefined && !(p.angle >= 5 && p.angle <= 170)) throw Error('Give an angle between 5° and 170°.');
}



