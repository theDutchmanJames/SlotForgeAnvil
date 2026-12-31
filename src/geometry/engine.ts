// Anvil's geometry engine: replays a project's steps over the imported mesh.
// Pure functions on indexed meshes { positions: Float32Array, indices: Uint32Array },
// so the same code runs in the worker and in Node tests.
//
// Anvil's car frame: Z is up, the car stands on Z = 0, its centre line is Y = 0,
// and X runs from the front (low X) to the back (high X).
import { meshEdges } from './mesh-topology.ts';
import { bounds } from './bounds.ts';

export { bounds };
import type { Tape, TapeSpot } from './tape.ts';
import type { Bounds } from './bounds.ts';
import type { AreaMark, PartPlaces } from './drawnarea.ts';
import type { GlueShape, GlueTab } from './gluetabs.ts';
import type { Mesh } from './types.ts';
import type { Step } from '../project.ts';
import { STEP_NAMES } from '../project.ts';
import { part, progress } from './progress.ts';

/** A 3 × 3 rotation, by rows. */
export type Matrix3 = number[][];
/** The fine angles of an orientation, in degrees. */
export interface OrientAngles {
  turn: number;
  tilt: number;
  lean: number;
}
/** The Orient step: which axes of the file point to the front and the roof, the fine angles, and a mirror. */
export interface OrientParams {
  front: string;
  up: string;
  turn?: number;
  tilt?: number;
  lean?: number;
  mirror?: boolean;
  /** Moved by this after the turn, as another body was (its step's info.shift), instead of stood on the ground. */
  at?: readonly number[];
}
/** Which way the file is turned, as the engine finds it ("orientguess"). */
export interface Orientation extends OrientAngles {
  front: string;
  up: string;
}
/** The Scale step: one factor, along one axis ('x', 'y', 'z') or all three. */
export interface ScaleParams {
  factor: number;
  along?: string | null;
}
/** Where a slice cuts: axis = at, tilted by `tilt` degrees along `lean` about lean = pivot. */
export interface SlicePlaneSpec {
  axis: string;
  at: number;
  tilt?: number;
  lean?: string;
  pivot?: number;
}
/** Glue tabs on a slice: on which piece ('below' or 'above' the plane), where along the cut, their shape, and how the car was turned since. */
export interface SliceGlue extends Partial<GlueShape> {
  on?: string;
  tabs?: GlueTab[] | null;
  turned?: Matrix3;
}
/** The Slice step. */
export interface SliceParams extends SlicePlaneSpec {
  keep: string;
  cap?: boolean;
  gap?: number;
  /** How the two join when both are kept ('plain', 'lap' or 'pins'); left out: the glue tabs, if any. */
  joint?: string;
  glue?: SliceGlue | null;
}
/** The Delete step: the area that was picked, or parts by the places on them, and how to close the openings. */
export interface DeleteParams {
  marks?: AreaMark[];
  pieces?: PartPlaces[];
  /** An older project: the triangles, as runs (see encodeRuns). */
  faces?: number[];
  patch?: string;
  /** Through the whole wall, with closed sides; and how thick a wall it may go through, the way he looked (mm). */
  wall?: boolean;
  wallMax?: number;
}
/** What some steps need besides their own numbers. */
export interface StepContext {
  /** The files of added parts, by id. */
  parts?: Map<string, Mesh>;
  /** The masking tape, for the steps that keep it. */
  tape?: Tape;
  /** The chassis where it sits on the car: for what lies behind a lamp. */
  around?: { positions: ArrayLike<number>; indices: ArrayLike<number> } | null;
}
/** What a step gives back: the new mesh, and what it says about it. */
export type StepOutput = Mesh & { info?: object };
/** How a step came out, one per step. */
export interface StepReport {
  id: string;
  state: 'off' | 'ok' | 'error';
  info?: object;
  error?: string;
}
/** What replay keeps after each step (see replay's cache). */
export interface ReplayCacheEntry {
  mesh: Mesh;
  original: Mesh;
  results: StepReport[];
}
export type ReplayCache = Map<string, ReplayCacheEntry>;
export interface ReplayResult {
  mesh: Mesh;
  /** The imported mesh with only the Orient and Scale steps. */
  original: Mesh;
  results: StepReport[];
}
export interface MeshStats {
  triangles: number;
  vertices: number;
  bounds: Bounds;
  openEdges: number;
  faultyEdges: number;
  parts: number;
  twins: Int32Array;
}

export const AXES = ['+x', '-x', '+y', '-y', '+z', '-z'];
const unitOf = (axis: string) => {
  const v = [0, 0, 0];
  v['xyz'.indexOf(axis[1])] = axis[0] === '-' ? -1 : 1;
  return v;
};
const cross = (a: readonly number[], b: readonly number[]) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// ---------------------------------------------------------------- helpers

// Selections are stored as runs: [start, length, start, length, ...].
export function encodeRuns(faces: Iterable<number>): number[] {
  const sorted = [...new Set(faces)].sort((a, b) => a - b);
  const runs: number[] = [];
  for (const f of sorted) {
    const last = runs.length - 2;
    if (last >= 0 && runs[last] + runs[last + 1] === f) runs[last + 1]++;
    else runs.push(f, 1);
  }
  return runs;
}
export function decodeRuns(runs: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < runs.length; i += 2)
    for (let f = runs[i]; f < runs[i] + runs[i + 1]; f++) out.push(f);
  return out;
}
export const runCount = (runs: readonly number[]) => runs.reduce((n, v, i) => (i % 2 ? n + v : n), 0);

// ---------------------------------------------------------------- orient
// (The engine turns the bodies, engine/src/place.cpp. Here only the rotation itself, for places that go along with a body.)

// front / up: the direction in the imported file that points to the car's
// front / roof. Rows of the rotation are the new X (towards the back), Y, Z.
export function orientMatrix(front: string, up: string): Matrix3 {
  if (!AXES.includes(front) || !AXES.includes(up))
    throw Error('Choose a direction for the front and for the top.');
  if (front[1] === up[1]) throw Error('Front and top must be different axes.');
  const r1 = unitOf(front).map((v) => -v);
  const r3 = unitOf(up);
  const r2 = cross(r3, r1);
  return [r1, r2, r3];
}

// Fine angles in degrees, after the front and roof are chosen: turn about
// the roof axis (seen from above), tilt about the width (plus lifts the nose)
// and lean about the length (plus lifts the right side, +Y). The rotation is
// turn · tilt · lean. mirror swaps left and right.
const rad = (d: number) => (d * Math.PI) / 180;
export function angleMatrix(turn = 0, tilt = 0, lean = 0): Matrix3 {
  const ca = Math.cos(rad(turn)), sa = Math.sin(rad(turn));
  const cb = Math.cos(rad(tilt)), sb = Math.sin(rad(tilt));
  const cc = Math.cos(rad(lean)), sc = Math.sin(rad(lean));
  return [
    [ca * cb, ca * sb * sc - sa * cc, ca * sb * cc + sa * sc],
    [sa * cb, sa * sb * sc + ca * cc, sa * sb * cc - ca * sc],
    [-sb, cb * sc, cb * cc],
  ];
}
export const mul = (A: Matrix3, B: Matrix3): Matrix3 => A.map((row) => [0, 1, 2].map((j) => row[0] * B[0][j] + row[1] * B[1][j] + row[2] * B[2][j]));

// ---------------------------------------------------------------- delete

// ---------------------------------------------------------------- replay

// untrusted: a step's params come from the project file; each step reads and checks its own.
type StepOp = (mesh: Mesh, params: any, ctx?: StepContext) => StepOutput;
/** The Wrap Hollow lives only in the native engine. */
// Steps that only Anvil's engine does (Anvil 2.0): their Anvil 1 code is gone. Without
// the engine (it stopped, or was not found) such a step says so.
const ENGINE_MISSING = /needs Anvil's engine, and it is not running/;
const needsEngine = (name: string): StepOp => () => {
  throw new Error(`${name} needs Anvil's engine, and it is not running. Restart Anvil.`);
};
const OPS: Record<string, StepOp> = {
  bodyshape: needsEngine('Body shaping'),
  orient: needsEngine('Orient'),
  scale: needsEngine('Scale'),
  slice: needsEngine('Slice'),
  cutoff: needsEngine('Cut off'),
  delete: needsEngine('Delete'),
  raise: needsEngine('Raise or sink'),
  chop: needsEngine('Chop top'),
  linecut: needsEngine('Cut along a line'),
  addshape: needsEngine('Add or cut a shape'),
  tube: needsEngine('Tube along a line'),
  stamp: needsEngine('Detail stamps'),
  round: needsEngine('Round an edge'),
  repair: needsEngine('Light fix'),
  fill: needsEngine('Close openings'),
  solid: needsEngine('Make solid'),
  reduce: needsEngine('Reduce'),
  scansmooth: needsEngine('Smooth scan'),
  floor: needsEngine('Floor line'),
  hollow: needsEngine('Hollow'),
  hammer: needsEngine('Hammer'),
  stretch: needsEngine('Stretch'),
  arches: needsEngine('Wheel arches'),
  guidecut: needsEngine('Guide room'),
  makeroom: needsEngine('Make room'),
  mounts: needsEngine('Tabs'),
  rebuild: needsEngine('Rebuild'),
  printable: needsEngine('Make printable'),
  symmetrize: needsEngine('Symmetry'),
  panellines: needsEngine('Panel lines'),
  text: needsEngine('Text'),
  interior: needsEngine('Interior'),
  lamps: needsEngine('Lamps'),
  posts: needsEngine('Posts'),
  unpost: needsEngine('Remove posts'),
  unaxle: needsEngine('Remove axle ends'),
  thicken: needsEngine('Thicken'),
  archflare: needsEngine('Arch extensions'),
  windows: needsEngine('Windows'),
  smooth: needsEngine('Smooth'),
  addpart: needsEngine('Add part'),
  // Masking tape changes nothing itself: the steps after it see it (see replay).
  tape: (mesh: Mesh, { spots = [] }: { spots?: TapeSpot[] }) => ({ positions: mesh.positions, indices: mesh.indices, info: { spots: spots.length } }),
};
/** Every kind of step there is. */
export const STEP_TYPES: readonly string[] = Object.keys(OPS);
const SHAPES_ONLY = new Set(['orient', 'scale']);
// Steps that keep what lies under masking tape: they are given the tape (ctx.tape), and the engine keeps it.
const TAPE_KEPT = new Set(['smooth', 'scansmooth', 'hammer', 'raise', 'windows', 'arches', 'guidecut', 'makeroom', 'lamps', 'hollow', 'delete', 'linecut', 'addshape', 'tube', 'addpart', 'interior', 'reduce', 'slice', 'cutoff', 'floor', 'chop', 'posts', 'mounts', 'text', 'stamp', 'panellines']);

// cache (optional): a Map kept between calls. Steps are only redone from the
// first one that changed, so a slow step (reduce, repair) is not repeated
// when a later step is edited.
// ctx: what some steps need besides their own numbers (ctx.parts: the files
// of added parts, by id; ctx.tape: the masking tape, for the steps that keep it).
export function replay(source: Mesh, steps: readonly Step[], cache: ReplayCache | null = null, ctx: StepContext = {}): ReplayResult {
  const run = replaySteps(source, steps, cache, ctx);
  let r = run.next();
  while (!r.done) {
    let out: StepOutput;
    try {
      out = runStep(r.value);
    } catch (e) {
      r = run.throw(e);
      continue;
    }
    r = run.next(out);
  }
  return r.value;
}

/**
 * One step's work, asked for by replaySteps: the step's own code runs it
 * (runStep), or Anvil's native engine does (engine-native/replay.ts).
 * quiet: the Orient or Scale step on the original, off the progress bar.
 */
export interface StepCall {
  type: string;
  mesh: Mesh;
  params: any;
  ctx: StepContext;
  from: number;
  to: number;
  name: string;
  quiet?: boolean;
}

/** Runs a step with its own code here. */
export function runStep(c: StepCall): StepOutput {
  const op = OPS[c.type];
  if (!op) throw Error('Unknown step.');
  return c.quiet ? op(c.mesh, c.params) : part(c.from, c.to, c.name, () => op(c.mesh, c.params, c.ctx));
}

/**
 * replay, as the steps of work it asks for (StepCall); whoever drives it runs
 * each and sends the result back with next, or the error with throw.
 */
export function* replaySteps(source: Mesh, steps: readonly Step[], cache: ReplayCache | null = null, ctx: StepContext = {}): Generator<StepCall, ReplayResult, StepOutput> {
  let mesh = source,
    original = source;
  let results: StepReport[] = [];
  let start = 0;
  const keys: string[] = [];
  let key = '';
  for (const step of steps) keys.push((key += JSON.stringify(step) + '|'));
  if (cache) {
    for (let i = steps.length - 1; i >= 0; i--) {
      const hit = cache.get(keys[i]);
      if (!hit) continue;
      ({ mesh, original } = hit);
      results = hit.results.slice();
      start = i + 1;
      cache.delete(keys[i]);
      cache.set(keys[i], hit); // most recently used last
      break;
    }
  }
  // The masking tape each step sees: every spot of the Tape steps before it.
  const tapes: TapeSpot[][] = [];
  let tape: TapeSpot[] = [];
  for (const step of steps) {
    tapes.push(tape);
    if (step.enabled && step.type === 'tape') tape = [...tape, ...((step.params.spots ?? []) as TapeSpot[])];
  }
  const todo = steps.slice(start).filter((s) => s.enabled).length;
  let done = 0;
  // Once a step failed only because the engine was not there, nothing from it on is
  // remembered: the next build, with the engine back, does it again.
  let noCache = false;
  for (let i = start; i < steps.length; i++) {
    const step = steps[i];
    if (!step.enabled) results.push({ id: step.id, state: 'off' });
    else {
      const op = OPS[step.type];
      // On the progress bar: this step's share of the build, under its name.
      const name = todo > 1 ? `Step ${done + 1} of ${todo}: ${STEP_NAMES[step.type] ?? step.type}` : (STEP_NAMES[step.type] ?? step.type);
      progress(done / Math.max(1, todo), name);
      const from = done / Math.max(1, todo),
        to = (done + 1) / Math.max(1, todo);
      done++;
      try {
        if (!op) throw Error('Unknown step.');
        const taped = tapes[i].length && TAPE_KEPT.has(step.type) ? tapes[i] : null;
        const next: StepOutput = yield { type: step.type, mesh, params: step.params, ctx: taped ? { ...ctx, tape: taped } : ctx, from, to, name };
        const alike = mesh === original;
        mesh = { positions: next.positions, indices: next.indices };
        // (Until another step has worked on it the body is the original: turned and sized once for both.)
        if (SHAPES_ONLY.has(step.type) && alike) original = mesh;
        else if (SHAPES_ONLY.has(step.type)) {
          const o: StepOutput = yield { type: step.type, mesh: original, params: step.params, ctx: {}, from, to, name, quiet: true };
          original = { positions: o.positions, indices: o.indices };
        }
        results.push({ id: step.id, state: 'ok', info: taped ? { ...next.info, taped: taped.length } : next.info });
      } catch (e) {
        if ((e as { gone?: boolean }).gone || ENGINE_MISSING.test((e as Error).message)) noCache = true;
        results.push({ id: step.id, state: 'error', error: (e as Error).message });
      }
    }
    if (cache && !noCache) {
      cache.set(keys[i], { mesh, original, results: results.slice() });
      while (cache.size > 8) cache.delete(cache.keys().next().value!);
    }
  }
  return { mesh, original: { positions: original.positions, indices: original.indices }, results };
}

// ---------------------------------------------------------------- stats

export function meshStats(mesh: Mesh): MeshStats {
  const { positions, indices } = mesh;
  const { twins } = meshEdges(indices, positions.length / 3);
  let open = 0,
    faulty = 0;
  for (const t of twins) {
    if (t === -1) open++;
    else if (t === -2) faulty++;
  }
  // Loose pieces: faces joined through shared edges.
  const faces = indices.length / 3,
    seen = new Uint8Array(faces),
    stack: number[] = [];
  let parts = 0;
  for (let f = 0; f < faces; f++) {
    if (seen[f]) continue;
    parts++;
    seen[f] = 1;
    stack.push(f);
    while (stack.length) {
      const g = stack.pop()!;
      for (let e = g * 3; e < g * 3 + 3; e++) {
        const t = twins[e];
        if (t >= 0) {
          const h = Math.floor(t / 3);
          if (!seen[h]) {
            seen[h] = 1;
            stack.push(h);
          }
        }
      }
    }
  }
  return {
    triangles: faces,
    vertices: positions.length / 3,
    bounds: bounds(positions),
    openEdges: open,
    faultyEdges: faulty,
    parts,
    twins,
  };
}
