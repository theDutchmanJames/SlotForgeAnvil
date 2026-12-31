// What Repair's reports say: Check, the light fix and the list of openings. The engine makes them
// (engine/src/queries.cpp, lightfix.cpp, steps.cpp); here is only how they are read.
import type { FillMode } from './fill.ts';
import type { Mesh, Vec3 } from './types.ts';
import type { OpeningPlaces } from './drawnarea.ts';

/** A loose part in the check's report. */
export interface CheckedPart {
  id: number;
  triangles: number;
  size: Vec3;
  closed: boolean | undefined;
  speck: boolean | undefined;
  insideOut: boolean;
}
/** An opening in the check's report: once round, how many edges, and whether it is a crack with no area. */
export interface CheckedLoop {
  id: number;
  length: number;
  edges: number;
  crack: boolean;
}
export type ModelKind = 'many' | 'shell' | 'solid' | 'skin';
/** What the check found in a model. */
export interface ModelCheck {
  triangles: number;
  kind: ModelKind;
  overlap: boolean;
  wall: number | null;
  collapsed: number;
  doubled: number;
  crowded: number;
  flipped: number;
  insideOutParts: number;
  parts: CheckedPart[];
  partOf: Int32Array;
  specks: number;
  speckTriangles: number;
  loops: CheckedLoop[];
  smallHoles: number;
  openEdges: number;
  /** From the engine (Anvil 2.0): triangles that cut through other surfaces, and which. */
  crossing?: number;
  crossingFaces?: Uint8Array;
}
/** So near below the outside there is a second surface: the body has a wall. */
const thinWall = (wall: number | null, height: number) => wall != null && wall < height * 0.2;
/**
 * What the body itself is, whatever lies loose beside it: the biggest piece counts. An open one is never a solid that can
 * be hollowed as it is: with a second surface close behind it, it is a shell, else a skin without thickness.
 */
export function bodyKind(c: Pick<ModelCheck, 'kind' | 'wall'> & { parts: readonly Pick<CheckedPart, 'closed'>[] }, height: number): Exclude<ModelKind, 'many'> {
  if (c.kind !== 'many') return c.kind;
  return c.parts[0]?.closed ? 'solid' : thinWall(c.wall, height) ? 'shell' : 'skin';
}
/** Which parts of the light fix to do (all, when left out). */
export interface RepairOptions {
  clean?: boolean;
  untangle?: boolean;
  winding?: boolean;
  specks?: boolean;
  holes?: boolean;
}
/** What the light fix did. */
export interface RepairInfo {
  collapsed: number;
  doubled: number;
  flipped: number;
  split: number;
  specks: number;
  holes: number;
}
export interface RepairResult extends Mesh {
  info: RepairInfo;
}
/** params: the openings to close by places on their edges, and how. In an older project by number in boundary-loop order, and how many there were. */
export interface FillParams {
  openings?: OpeningPlaces[];
  loops?: number[];
  mode?: FillMode;
  count?: number | null;
}
export interface FillResult extends Mesh {
  info: { closed: number };
}
/** An opening for the list and for drawing: its outline points, three floats each. */
export interface Opening {
  id: number;
  edges: number;
  length: number;
  small: boolean;
  points: Float32Array;
}
