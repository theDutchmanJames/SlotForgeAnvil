// The Clay Hollow: the outside found by pressing clay on it, the wall carved
// behind it.
//
// 1. The table. The car stands on a table that fills the space under it, up
//    to the lowest of the car above, inside its outline at the floor (its
//    lower edge, the arches' gaps bridged), kept a ball and a millimetre in
//    from that outline: the clay cannot get in underneath through an arch, but
//    still comes down beside a door to the floor.
// 2. The clay. A big slab (8% of the car's length across) rolls over the car
//    from above and every side: too big for a window or a cockpit, it says
//    which side of the skin is the outside. A small ball (Clay size, 6 mm
//    across unless set) presses into panel lines, grilles and every gap wider
//    than itself. Neither gets under the table or through a gap narrower than
//    itself. Every triangle the clay touches is outer skin. On a body closed
//    all round and turned the right way out, a face's own front is the
//    outside; on a model that is already a thin shell, its old inner skin is
//    the inside, even where the clay reaches it.
// 3. The wall, carved. The car with all of its inside filled (what neither
//    the clay nor the space under the car reaches) less everything more than
//    the wall in from the outer skin. On a thin shell the wall also goes into
//    the shell's hollow (only space closed in all round). Where the clay got
//    in (a window, an arch, under the car) there is no inside: the opening is
//    simply there. The wheel arches are cut right across to the centre line,
//    as the stepped Hollow cuts them, so no wheel tub is left. The outer skin
//    is the model's own; under masking tape nothing changes.
// Car frame: X along, Y across, Z up, standing on Z = 0.
import { type HollowDetail, type WallSpec } from './shell.ts';

/** The Clay Hollow's settings (the Hollow step with method 'clay'). */
export interface ClayHollowParams extends Partial<WallSpec> {
  method: 'clay';
  wall: number;
  /** The small ball of clay, across (mm): it gets into no gap narrower than this. 6 unless set. */
  clay?: number;
  /** How fine the grid is. */
  detail?: HollowDetail;
  /** The inside rounded off: 0 off, 1 by about a wall, 2 more. The wall never comes out thinner. */
  smooth?: number;
  /** false: the wheel arches are not cut across (a wheel tub stays as the model has it). */
  arches?: boolean;
}
/** What the Clay Hollow says about its result. */
export interface ClayHollowInfo {
  method: 'clay';
  /** 'scan': the model was already a thin open shell, built the Scan Hollow's way. */
  builtAs?: 'scan';
  /** How much of the model (by area) is sheet thinner than 0.6 of the wall. */
  thinShare?: number;
  /** Triangles the clay touched (the outer skin), of all. */
  outer: number;
  triangles: number;
  /** The model was already a thin shell: its old inner skin was found. */
  shell: boolean;
  /** Loose bits dropped. */
  loose: number;
}
export const CLAY_USUAL = 6;
