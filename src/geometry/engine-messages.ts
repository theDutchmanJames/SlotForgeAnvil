// The messages between the page (src/main.ts) and the geometry worker (engine.worker.ts).
// Type-only, and apart from the worker, so the page can use them without the worker's globals.
import type { Progress } from './progress.ts';
import type { JoinInfo } from '../engine-native/join.ts';
import type { MeshStats, OrientParams, StepReport } from './engine.ts';
import type { BuckParams } from './buck.ts';
import type { LensParams } from './lenses.ts';
import type { GrooveOptions } from './detail.ts';
import type { Mesh, Vec3 } from './types.ts';
import type { Step } from '../project.ts';
import type { OpeningChoice, SteppedTune } from './shellwall.ts';
import type { FinderSettings, GlassOutline } from './trace.ts';

/** The bucks' settings from the page: the cabin buck's (the engine's) and the window bucks' (makeWindowBucks). */
export type BuckRequest = Omit<BuckParams, 'plate'> & LensParams & { mode?: string };
/** The clear parts' settings from the page; skip: the ids of the windows left out. */
export type LensRequest = LensParams & { skip?: string[] };

/** What each method is sent (see call in main.ts): the method's name, and its arguments. */
/** One tyre measured against the body: its gap (negative: into the body), where, and the closest point. */
export interface TyreGap {
  tyre: string;
  gap: number | null;
  at: [number, number, number];
  where: string;
}
/** A thin spot in the wall: its size (mm²), its thinnest wall, a point in it and its box. */
export interface WallSpot {
  area: number;
  wall: number;
  at: Vec3;
  lo: Vec3;
  hi: Vec3;
}
export interface WallSpots {
  median: number;
  /** What the thinnest 2% of the surface stays under. */
  thin: number;
  count: number;
  area: number;
  min: number;
  /** The worst first (at most 60). */
  spots: WallSpot[];
}
export interface TyreFit {
  gaps: TyreGap[];
  front?: { diameter: number; width: number; inOut: number };
  rear?: { diameter: number; width: number; inOut: number };
  clearance?: number;
}

export interface WorkerArgs {
  previewSteps: { steps: Step[] };
  load: { bytes: ArrayBuffer };
  straighten: { params: Pick<OrientParams, 'front' | 'up'>; level?: 'resting' | 'keep' };
  build: { steps: Step[] };
  check: undefined;
  thickness: undefined;
  /** The wall by its surface: its middle, its thinnest, and the spots under `min` (engine, wallthick.cpp). */
  wallSpots: { min: number };
  arches: undefined;
  /** A question for the engine about the body as built (Anvil 2.0): its answer, and its first buffer as numbers. */
  engineQuery: { name: string; params: object };
  /** The Master Hollow's openings, found on the body as these steps leave it (the steps before the Hollow). */
  masterOpenings: { steps: Step[]; params: object };
  /** Chassis and Tyres (Anvil 2.0, the engine): each tyre's gap to the real body; the largest tyres or lowest ride that keep a gap. */
  tyrefit: { mode: 'check' | 'largest' | 'lowest'; chassis: object; gap: number };
  buck: { opts: BuckRequest };
  /** The car's windows (the engine's "windowset"). This and the next four work on the body before Hollow and before anything is cut. */
  findWindows: FinderSettings;
  /** The window under a click (its ray): every edge round it, the nearest first. */
  windowAt: { from: Vec3; dir: Vec3 } & FinderSettings;
  /** The glass to show for outlines the user made or changed. */
  windowGlass: { outlines: GlassOutline[] };
  /** Points laid on the outside of the body along a facing. */
  drape: { points: Vec3[]; normal: Vec3 };
  pointsUnder: { points: Vec3[]; normal: Vec3 };
  /** How far each outline now lies off the body (mm). */
  outlinesOff: { outlines: Vec3[][] };
  /** The body before Hollow and before anything was cut. */
  wholeBody: undefined;
  lenses: { opts: LensRequest };
  setPart: { id: string; bytes: ArrayBuffer };
  skins: undefined;
  variant: { steps: Step[]; fresh: boolean };
  grooves: GrooveOptions;
  symmetry: undefined;
  solid: undefined;
  openings: undefined;
  /** The native engine (Anvil 2.0): whether it runs, its version and memory. */
  engineInfo: undefined;
  /** The export joined into one solid (engine-native/join.ts): how it went, its pieces and volume. */
  oneSolid: undefined;
  /** The body as exported: joined into one solid when the engine runs. */
  solidMesh: undefined;
  hollowPreview: { steps: Step[]; wall: number; openings?: Record<string, OpeningChoice> } & Pick<SteppedTune, 'detail' | 'gap' | 'floor'>;
}
export type WorkerMethod = keyof WorkerArgs;
/** A message from the page: a job number, the method and its arguments. */
export type WorkerRequest = { [M in WorkerMethod]: { id: number; method: M; args: WorkerArgs[M] } }[WorkerMethod];
/** The answer: the job number with the method's value, or the error's message. */
export type WorkerResponse =
  | { id: number; value: unknown; error?: undefined; progress?: undefined }
  | { id: number; error: string; value?: undefined; progress?: undefined }
  /** On the way: how far the job is (0 to 1) and what it is doing; the answer follows. */
  | { id: number; progress: Progress; value?: undefined; error?: undefined };
/** A built shape, as build and previewSteps send it. */
/** What the final check is told about the export joined into one solid. */
export interface OneSolid {
  /** null without the native engine (nothing was joined). */
  info: JoinInfo | null;
  parts: number;
  /** mm³, when the joined body is closed. */
  volume: number | null;
  /** The STL as a slicer reads it back: corners at the same spot become one. */
  file: { parts: number; openEdges: number; faultyEdges: number };
}
export interface BuiltShape {
  positions: Float32Array;
  indices: Uint32Array;
  twins: Int32Array;
  original: Mesh;
  results: StepReport[];
  stats: Omit<MeshStats, 'twins'> & { twins: undefined; volume?: number };
}
