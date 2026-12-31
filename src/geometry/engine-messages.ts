// The messages between the page (src/main.ts) and the geometry worker (engine.worker.ts).
// Type-only, and apart from the worker, so the page can use them without the worker's globals.
import type { Progress } from './progress.ts';
import type { JoinInfo } from '../engine-native/join.ts';
import type { MeshStats, OrientParams, StepReport } from './engine.ts';
import type { GlassAsk } from './glass.ts';
import type { GrooveOptions } from './detail.ts';
import type { Mesh, Vec3 } from './types.ts';
import type { ChassisAsk } from './clearance.ts';
import type { Step } from '../project.ts';
import type { LaidOutline, LaidSpot } from '../engine-native/lay.ts';
import type { OpeningChoice, SteppedTune } from './shellwall.ts';
import type { FinderSettings, FitAnswer, GlassAnswer, GlassOutline, LampsInfo, LampsParams, LedSize } from './trace.ts';

/** What "lampfit" is asked (fitQuery in lamplist.ts). */
export type LampFitQuery = LampsParams & { leds: (LedSize & { key: string })[]; together?: true };
/** The lamps' glass: what "lampglass" says, and each piece on the car, in the same order. */
export interface LampGlassMade {
  answer: GlassAnswer;
  meshes: Mesh[];
}
export interface LampCut extends Mesh {
  info: LampsInfo | null;
}
export type { FitAnswer };

/** What each method is sent (see call in main.ts): the method's name, and its arguments. */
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
/** Tyres that fit: the largest of each pair, or how far the body goes up (below 0: down) to stand as low as they clear. */
export interface TyreFit {
  front?: { diameter: number };
  rear?: { diameter: number };
  up?: number;
}

export interface WorkerArgs {
  previewSteps: { steps: Step[] };
  /** known: a project that says itself how the car stands: nothing is looked for. */
  load: { bytes: ArrayBuffer; known?: boolean };
  straighten: { params: Pick<OrientParams, 'front' | 'up'>; level?: 'resting' | 'keep' };
  /** A chassis file (or, with like, a part of it) turned like the car and stood on the ground. */
  stand: { mesh: Mesh; like?: { orient: OrientParams; shift: readonly number[] } };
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
  /** The largest tyres, or the lowest ride (at most `down` lower than now), that keep the gap from the real body. */
  tyrefit: { mode: 'largest' | 'lowest'; chassis: ChassisAsk; down?: number };
  /** The chassis's own file in its own frame, kept by its name for the two that follow and for Make room. */
  setChassis: { id: string; mesh: Mesh };
  /** The body measured against the whole chassis. */
  clearance: { ask: ChassisAsk };
  /** A question for the engine about the glass (geometry/glass.ts, GlassAsks): each on the body it needs. */
  glass: { ask: GlassAsk; params: object };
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
  /** Outlines and spots that go along when the body changes (engine, "carry"): how they lay on the body these steps gave, before anything was cut in it. was null: that body is not known. */
  carry: { was: Step[] | null; outlines: LaidOutline[]; spots: LaidSpot[] };
  /** The body before Hollow and before anything was cut. */
  wholeBody: undefined;
  /** The car's lamps (the engine's "lampset"), on the body before Hollow and before anything was cut. */
  findLamps: undefined;
  /** Which LEDs and lenses fit; this and the next two on the body as it is before the lamps are cut. */
  lampFit: { params: LampFitQuery };
  lampGlass: { params: LampsParams };
  /** The body with these lamps cut in it, to look at: the car as built stays as it is. */
  lampCut: { params: LampsParams };
  /** The chassis on the car, for what lies behind a lamp; null: none is set. */
  setAround: { mesh: Mesh | null };
  setPart: { id: string; bytes: ArrayBuffer };
  skins: undefined;
  /** scale: how much bigger than the car on screen; the chassis behind its lamps grows with it. */
  variant: { steps: Step[]; fresh: boolean; scale: number };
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
  stats: Omit<MeshStats, 'twins'> & { twins: undefined; volume?: number; /** Its centre of weight. */ centre?: Vec3 };
}
