// Symmetry: one side of the car mirrored over the other, and how well the two match. The engine does both
// (engine/src/symmetry.cpp); these are its settings and its answer.

export type SymmetrySide = 'left' | 'right' | 'average';
export interface SymmetrizeParams {
  keep: SymmetrySide;
  at?: number;
  /** Anvil 2.0 (the engine): the mirror plane turned about the vertical and tilted about the length, degrees. */
  turn?: number;
  tilt?: number;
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
