// Cut off: what the step is set with. The engine takes the part off, or splits it off with
// pins and glue tabs, and says for the view what will go (engine/src/cuts.cpp).
// Car frame: X along (front low), Y across (centre line 0), Z up.
import type { Matrix3 } from './engine.ts';
import type { GlueShape, GlueTab } from './gluetabs.ts';

/** A cutting rectangle: its middle, its normal (to the side to remove), a direction along it, width and height. */
export interface Cut {
  at: number[];
  normal: number[];
  up?: number[];
  w: number;
  h: number;
}
/** A glue tab of a split, on cut k (0 when not given). */
export type CutGlueTab = GlueTab & { k?: number };
/** Glue tabs for a split: the tabs, which piece they go on, their shape, and how the car was turned since. */
export type CutGlue = Partial<GlueShape> & { tabs?: CutGlueTab[]; on?: 'body' | 'part'; turned?: Matrix3 };
/** Pins and the gap for Split off: how many, their size, which piece gets the hole, and how far the part moves away. */
export interface PinOptions {
  count: number;
  diameter: number;
  length: number;
  clearance: number;
  on: 'auto' | 'body' | 'part';
  gap: number;
}
/** Split off instead of cut off: pins (to start with PIN_DEFAULTS) and glue tabs. */
export type SplitOptions = Partial<PinOptions> & { glue?: CutGlue | null };
/** The cut off step: its cuts, mirrored copies, an open cut, or a split. */
export interface CutoffParams {
  cuts: Cut[];
  mirror?: boolean;
  open?: boolean;
  split?: SplitOptions | null;
}

export const PIN_DEFAULTS: PinOptions = { count: 1, diameter: 1.5, length: 3, clearance: 0.1, on: 'auto', gap: 10 };
