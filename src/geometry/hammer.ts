// The body panel hammer. Each blow pushes the surface in or out along its
// own facing, strongest under the middle of the head and fading to nothing
// at its edge. Planishing blows smooth instead of push; flattening blows
// draw the surface under the head onto one flat plane; crease blows pinch
// the panel in towards the line they are struck along and raise it into a
// sharp ridge (or sink it into a groove); a move takes hold of the panel
// under the head and carries it by an offset, the rest following with a
// smooth fall-off (soft move). A dolly marks areas
// the hammer leaves alone. Where blows land, long edges are split first, so
// a stretched panel stays smooth instead of turning into large flat facets.
//
// blow: { at: [x,y,z], radius, depth, kind: 'in' | 'out' | 'planish' | 'flatten' | 'ridge' | 'groove' }
// dolly: { at: [x,y,z], radius }
import type { Vec3 } from './types.ts';

export interface HammerBlow {
  at: Vec3;
  radius: number;
  depth: number;
  kind: 'in' | 'out' | 'planish' | 'flatten' | 'ridge' | 'groove' | 'move';
  /** Move: how far, and which way, the middle of the head is carried. */
  move?: Vec3;
  /** Move: the other side of the centre line (y = 0) is carried the mirrored way, as one move. */
  mirror?: boolean;
  /** Flatten: false files to a flat plane; otherwise the panel's own gentle curve (its crown) is kept and only the waves go. */
  curve?: boolean;
}
export interface Dolly {
  at: Vec3;
  radius: number;
}
export interface HammerOptions {
  blows?: HammerBlow[];
  dollies?: Dolly[];
}

