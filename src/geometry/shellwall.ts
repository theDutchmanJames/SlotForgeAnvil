// The stepped Hollow: a clean shell for a slot car. Its openings (the wheel arches, the
// windows, a grille, the open underside) are found, each gets a block pushed straight in,
// and the wall is built between the outer skin and what the blocks leave. The engine does
// all of it (engine/src/steppedwrap.cpp); here are its settings and what its preview tells.
// Car frame: X along (front at low X), Y across, Z up, standing on Z = 0.
import { type HollowDetail, type WallSpec } from './shell.ts';
import type { Mesh } from './types.ts';

// ---------------------------------------------------------------- types

export type OpeningKind = 'arch' | 'side window' | 'front' | 'rear' | 'top' | 'angled' | 'underside';
/** How far an opening's block goes in: to the centre line, right across the car, or just through the wall. */
export type OpeningDepth = 'centre' | 'across' | 'wall';
/** What the user chose for one opening: left out, or a depth of its own. */
export interface OpeningChoice {
  off?: boolean;
  depth?: OpeningDepth;
}
/** The stepped Hollow's fine-tuning: each left out is as it always was. */
export interface SteppedTune {
  /** How fine the grid is: faster and rougher, or slower and finer. */
  detail?: HollowDetail;
  /** The air does not pass a gap narrower than this (mm): narrower slots are filled. */
  gap?: number;
  /** The inside rounded off: its corners rounded to this many walls (0.5: half a wall). 0: the inside follows the outside. */
  smooth?: number;
  /** false: a closed floor stays (only the open underside is cut). */
  floor?: boolean;
}
/** The stepped Hollow's settings (the Hollow step with method 'stepped'). */
export interface SteppedHollowParams extends Partial<WallSpec>, SteppedTune {
  method: 'stepped';
  wall: number;
  /** Per opening (by its key): left out, or its depth. */
  openings?: Record<string, OpeningChoice>;
}

// ---------------------------------------------------------------- 1. openings

// ---------------------------------------------------------------- 2. the outside

// ---------------------------------------------------------------- 3. the wall

/** What the stepped Hollow says about its result. */
export interface SteppedHollowInfo {
  method: 'stepped';
  /** The openings cut, by kind. */
  openings: Partial<Record<OpeningKind, number>>;
  /** Openings the user left out. */
  leftOut: number;
  /** Triangles of the old inside that went. */
  removed: number;
  /** Points tested inside the openings' blocks, and how many of them were still in the shell (should be none). */
  blockPoints: number;
  blockLeft: number;
  /** Share of the outer skin still exactly where it was (away from the openings' cut edges). */
  skinKept: number;
  /** Loose bits dropped. */
  loose: number;
  /** A narrowest gap under the usual let the air into the car (through a seam wider than it): much of the old inside was taken for the outside. */
  leaked?: boolean;
}

// ---------------------------------------------------------------- the panel's preview

/** One opening as the panel shows it. */
export interface OpeningPreview {
  key: string;
  kind: OpeningKind;
  /** The view it is cut along: right, left, front, rear, top, below or its own facing. */
  view: string;
  widthMM: number;
  heightMM: number;
  /** Degrees off the view it was found in (the windscreen, a corner grille). */
  angle: number;
  /** The depth it gets unless chosen otherwise (none for the underside). */
  depth: OpeningDepth | null;
  /** Its block, as it would be cut at each depth (the underside: as it is). */
  blocks: Partial<Record<OpeningDepth | 'cut', Mesh>>;
}
/** What the stepped Hollow would do to the body: its openings, and what of the body goes. */
export interface SteppedHollowPreview {
  openings: OpeningPreview[];
  /** The triangles that go (the old inside), as a mesh of their own. */
  goes: Mesh;
  kept: number;
  removed: number;
}
