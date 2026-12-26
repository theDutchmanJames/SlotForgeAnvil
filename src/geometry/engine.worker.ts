// Geometry runs here so the window stays responsive on dense car models.
import { readSTLMesh } from './stl-mesh.ts';
import { angleMatrix, applyOrient, guessOrient, matrixAngles, meshStats, mul, squareAngles } from './engine.ts';
import type { Matrix3, OrientAngles, OrientParams } from './engine.ts';
import { checkModel, listOpenings } from './repair.ts';
import { classifySkins, volume, wallThickness } from './shell.ts';
import { nearestPoint, rayCaster } from './rays.ts';
import type { NearestPoint, RayCast } from './rays.ts';
import { findArches, finishArches } from './chassis.ts';
import type { Arch } from './chassis.ts';
import { makeLenses, makeWindowBucks } from './lenses.ts';
import type { EngineEdge, EngineWindow, WindowGlass, WindowSet } from './trace.ts';
import { CUTTING_STEPS, glassCurve, glassFor, windowOutlines, windowState, windowsForEngine } from './windows.ts';
import { layOut } from './lenses.ts';
const EMPTY_MESH = (): Mesh => ({ positions: new Float32Array(0), indices: new Uint32Array(0) });
import type { LensesResult } from './lenses.ts';
import { solidPreview } from './solid.ts';
import { symmetryReport } from './symmetry.ts';
import { grooves } from './detail.ts';
import { setSolidLibrary, type OpeningPreview } from './shellwall.ts';
import type { SteppedHollowPreview } from './shellwall.ts';
import { onProgress, progressSink } from './progress.ts';
import { attachEnginePort, engineFor, engineState, nativeEngine, nativeSteps, noEnginePort, whenEngineCloses } from '../engine-native/link.ts';
import { replayNative } from '../engine-native/replay.ts';
import { asStl, joinPieces } from '../engine-native/join.ts';
import type { JoinInfo } from '../engine-native/join.ts';
import Module from 'manifold-3d';
import wasmURL from 'manifold-3d/manifold.wasm?url&inline';
import type { MeshStats, ReplayCache } from './engine.ts';
import type { ModelCheck, Opening } from './repair.ts';
import type { BuckInfo } from './buck.ts';
import type { SolidPreview } from './solid.ts';
import type { SymmetryReport } from './symmetry.ts';
import type { CarWindow, WindowsParams } from './windows.ts';
import type { Mesh, Vec3 } from './types.ts';
import type { Step } from '../project.ts';
import type { BuiltShape, WorkerArgs, WorkerMethod, WorkerRequest } from './engine-messages.ts';
export type { BuckRequest, BuiltShape, LensRequest, WorkerArgs, WorkerMethod, WorkerRequest, WorkerResponse } from './engine-messages.ts';

/** A value with the buffers to hand over with it (they are not copied). */
interface Sent<T> {
  value: T;
  transfer: (v: T) => ArrayBufferLike[];
}

let source: Mesh | null = null;
let current: Mesh | null = null; // the last built shape
let body: Mesh | null = null; // the same before its posts
let lastSteps: Step[] | null = null;
let cache: ReplayCache = new Map();
const ctx: { parts: Map<string, Mesh> } = { parts: new Map() }; // added parts' files, by id
let variantCache: ReplayCache = new Map();
// Square a car up (Scale › Orient): the outline-based angles first, then the
// engine's fine ones (Anvil 2.0: the car's own mirror plane made upright, and
// the line it rests on front and rear made level).
async function squareUp(mesh: Mesh, o: Pick<OrientParams, 'front' | 'up'>, level: string): Promise<OrientAngles> {
  const coarse = squareAngles(applyOrient(mesh, { front: o.front, up: o.up }));
  const engine = nativeEngine();
  if (!engine) return coarse;
  try {
    const A = angleMatrix(coarse.turn, coarse.tilt, coarse.lean);
    const r = await engine.query('square', applyOrient(mesh, { front: o.front, up: o.up, ...coarse }), { level });
    return matrixAngles(mul((r.value as { matrix: Matrix3 }).matrix, A));
  } catch {
    return coarse;
  }
}
let buildSeq = 0;
// One solid (engine-native/join.ts), for the final check and the export: the
// built body with its posts, parts and the like joined in. The body being
// worked on keeps its pieces (the tools pick them); each built mesh is joined
// once.
const joinedOf = new WeakMap<Mesh, { mesh: Mesh; info: JoinInfo }>();
async function oneSolid(mesh: Mesh): Promise<{ mesh: Mesh; info: JoinInfo | null }> {
  const engine = nativeEngine();
  if (!engine) return { mesh, info: null };
  const known = joinedOf.get(mesh);
  if (known) return known;
  try {
    const done = await joinPieces(mesh, engine);
    joinedOf.set(mesh, done);
    return done;
  } catch (e) {
    // The body as built, unjoined; the reason shows in the final check.
    return { mesh, info: { joined: 0, solids: 0, left: 0, why: `The engine could not join the pieces: ${(e as Error).message}` } };
  }
}
let skins: Int8Array | null = null,
  solidView: SolidPreview | null = null,
  symmetryView: SymmetryReport | null = null;
let checked: ModelCheck | null = null,
  openings: Opening[] | null = null,
  walls: Float32Array | null = null;

const copy = <T extends { slice(): T }>(a: T) => a.slice();

// The geometry library, for the stepped Hollow: loaded once, before any job runs.
const ready = (async () => {
  try {
    const wasmBinary = await (await fetch(wasmURL)).arrayBuffer();
    // (manifold-3d's types leave out the Emscripten options, such as wasmBinary.)
    const wasm = await Module({ wasmBinary, locateFile: () => wasmURL } as Parameters<typeof Module>[0]);
    wasm.setup();
    setSolidLibrary(wasm);
  } catch {
    // Without it, only the stepped Hollow is missing: it says so when it is used.
  }
})();

// The body before it was hollowed and before anything was cut or fitted, as the windows are looked for on it.
async function wholeBody(): Promise<Mesh> {
  if (!source || !lastSteps) throw Error('No model is built yet.');
  const at = lastSteps.findIndex((s) => CUTTING_STEPS.has(s.type) && s.enabled);
  return at < 0 ? current! : (await replayNative(source!, lastSteps!.slice(0, at), cache, ctx, nativeEngine(), await nativeSteps())).mesh;
}

// Rays at a body and its nearest points: made once for each.
const surfaces = new WeakMap<Mesh, { cast: RayCast; near: NearestPoint }>();
function surfaceOf(m: Mesh) {
  const known = surfaces.get(m) ?? { cast: rayCaster(m.positions, m.indices), near: nearestPoint(m.positions, m.indices) };
  surfaces.set(m, known);
  return known;
}
function windowsEngine() {
  const engine = nativeEngine();
  if (!engine) throw Error(`Looking for the windows needs Anvil's engine, which is not running: ${engineState().why || 'restart Anvil.'}`);
  return engine;
}

const methods = {
  // A preview of steps not yet committed: replayed with a cache of its own, so
  // the current body, its checks and the exports stay as they are.
  async previewSteps({ steps }) {
    if (!source) throw Error('No model is loaded.');
    const { mesh, original, results } = await replayNative(source, steps, new Map(), ctx, nativeEngine(), await nativeSteps());
    const stats = meshStats(mesh);
    return {
      value: {
        positions: copy(mesh.positions),
        indices: copy(mesh.indices),
        twins: stats.twins,
        original: { positions: copy(original.positions), indices: copy(original.indices) },
        results,
        stats: { ...stats, twins: undefined },
      },
      transfer: (v: BuiltShape) => [v.positions.buffer, v.indices.buffer, v.twins.buffer, v.original.positions.buffer, v.original.indices.buffer],
    };
  },
  // bytes: the STL file. Returns the guessed orientation, squared up finely by the engine.
  async load({ bytes }) {
    // A build still running on the old model must not set its body.
    ++buildSeq;
    source = readSTLMesh(bytes);
    cache = new Map();
    current = body = lastSteps = checked = openings = walls = skins = solidView = symmetryView = null;
    ctx.parts.clear();
    const mesh = source;
    const guess = guessOrient(mesh);
    return { guess: { ...guess, ...(await squareUp(mesh, guess, 'resting')) }, triangles: mesh.indices.length / 3 };
  },
  // The turn, tilt and lean that square the car up, from the file as imported.
  // level: 'resting' levels the line it rests on, 'keep' keeps the file's pitch.
  async straighten({ params, level }) {
    if (!source) throw Error('No model is loaded.');
    return squareUp(source, params, level ?? 'resting');
  },
  async build({ steps }) {
    if (!source) throw Error('No model is loaded.');
    // Builds can overlap while the engine works (the page starts a new one on
    // each change and keeps the newest): only the newest sets the body here.
    const seq = ++buildSeq;
    const { mesh, original, results } = await replayNative(source, steps, cache, ctx, nativeEngine(), await nativeSteps());
    if (seq !== buildSeq) {
      const stats = meshStats(mesh);
      return { value: { positions: copy(mesh.positions), indices: copy(mesh.indices), twins: stats.twins, original: { positions: copy(original.positions), indices: copy(original.indices) }, results, stats: { ...stats, twins: undefined } }, transfer: (v: BuiltShape) => [v.positions.buffer, v.indices.buffer, v.twins.buffer, v.original.positions.buffer, v.original.indices.buffer] };
    }
    current = mesh;
    lastSteps = steps;
    // The body without its posts, for finding the arches: a post hanging below
    // the sills must not look like part of the body. Comes from the cache.
    const at = steps.findIndex((s) => (s.type === 'posts' || s.type === 'mounts' || s.type === 'interior') && s.enabled);
    const bodyNow = at < 0 ? mesh : (await replayNative(source, steps.slice(0, at), cache, ctx, nativeEngine(), await nativeSteps())).mesh;
    // A newer build may have finished meanwhile: it set the body, so this one stops here.
    if (seq !== buildSeq) {
      const stats = meshStats(mesh);
      return { value: { positions: copy(mesh.positions), indices: copy(mesh.indices), twins: stats.twins, original: { positions: copy(original.positions), indices: copy(original.indices) }, results, stats: { ...stats, twins: undefined } }, transfer: (v: BuiltShape) => [v.positions.buffer, v.indices.buffer, v.twins.buffer, v.original.positions.buffer, v.original.indices.buffer] };
    }
    body = bodyNow;
    checked = openings = walls = skins = solidView = symmetryView = null;
    const stats: MeshStats & { volume?: number } = meshStats(mesh);
    // Weight needs a closed body.
    if (stats.openEdges === 0 && stats.faultyEdges === 0) stats.volume = volume(mesh);
    // Copies: the worker keeps its own for the cache and later checks.
    return {
      value: {
        positions: copy(mesh.positions),
        indices: copy(mesh.indices),
        twins: stats.twins,
        original: { positions: copy(original.positions), indices: copy(original.indices) },
        results,
        stats: { ...stats, twins: undefined },
      },
      transfer: (v: BuiltShape) => [v.positions.buffer, v.indices.buffer, v.twins.buffer, v.original.positions.buffer, v.original.indices.buffer],
    };
  },
  // What is wrong with the shape as it stands now.
  async check() {
    if (!current) throw Error('No model is built yet.');
    // (The body may be built again while the engine answers: keep the answer only for the body it is about.)
    const mesh = current;
    let c = checked;
    if (!c) {
      const engine = await engineFor('check');
      try {
        if (!engine) throw Error('no engine');
        const r = await engine.query('check', mesh);
        c = { ...(r.value as Omit<ModelCheck, 'partOf'>), partOf: new Int32Array(r.buffers[0]), crossingFaces: r.buffers[1] ? new Uint8Array(r.buffers[1]) : undefined };
      } catch {
        // (no engine, or it could not answer: the page's own check)
        c = checkModel(mesh);
      }
      if (current === mesh) checked = c;
    }
    return { value: { ...c, partOf: copy(c.partOf), crossingFaces: c.crossingFaces ? copy(c.crossingFaces) : undefined }, transfer: (v: ModelCheck) => [v.partOf.buffer, ...(v.crossingFaces ? [v.crossingFaces.buffer] : [])] };
  },
  // Wall thickness at every corner of the shape.
  async thickness() {
    if (!current) throw Error('No model is built yet.');
    // (The body may be built again while the engine measures: keep the answer only for the body it is about.)
    const mesh = current;
    let w = walls;
    if (!w) {
      const engine = nativeEngine();
      try {
        w = engine ? new Float32Array((await engine.query('walls', mesh)).buffers[0]) : wallThickness(mesh);
      } catch {
        w = wallThickness(mesh);
      }
      if (current === mesh) walls = w;
    }
    return { value: copy(w), transfer: (v: Float32Array) => [v.buffer] };
  },
  // The wall by its surface, and where it is thinner than the printer makes.
  async wallSpots({ min }: WorkerArgs['wallSpots']) {
    if (!current) throw Error('No model is built yet.');
    const engine = nativeEngine();
    if (!engine) throw Error(`Measuring the wall needs Anvil's engine, which is not running: ${engineState().why || 'restart Anvil.'}`);
    return (await engine.query('wallspots', current, { min })).value;
  },
  // Chassis and Tyres: the tyres measured against the body (without its posts), in the engine; none without it.
  async tyrefit(args: WorkerArgs['tyrefit']) {
    if (!current) throw Error('No model is built yet.');
    const engine = nativeEngine();
    if (!engine) return null;
    return (await engine.query('tyrefit', body ?? current, args)).value;
  },
  // A question for the engine about the body as built; none without it.
  async engineQuery({ name, params }: WorkerArgs['engineQuery']) {
    if (!current) throw Error('No model is built yet.');
    if (!current) throw Error('No model is built yet.');
    const engine = nativeEngine();
    if (!engine) return null;
    const r = await engine.query(name, current, params);
    const last = r.buffers[r.buffers.length - 1];
    return { value: r.value, numbers: last ? new Float32Array(last) : null, bytes: r.buffers[0] ? new Uint8Array(r.buffers[0]) : null };
  },
  // Where the wheel arches are, and how wide the body is there.
  async arches() {
    if (!current) throw Error('No model is built yet.');
    const mesh = body ?? current;
    const engine = nativeEngine();
    if (!engine) return findArches(mesh);
    try {
      const r = await engine.query('arches', mesh);
      return finishArches(mesh, (r.value as { arches: Arch[] }).arches);
    } catch {
      return findArches(mesh);
    }
  },
  // The glazing buck, from the body before its windows are cut and its posts
  // added. The windows and posts of the last build go in as outlines and
  // checks. opts.mode: 'cabin' (one insert for the windows with their glass
  // inside; glass on the outside gets a buck per window) or 'each' (a buck
  // per window; lights with glass inside get theirs under Clear parts).
  async buck({ opts }) {
    if (!source || !lastSteps) throw Error('No model is built yet.');
    const at = lastSteps.findIndex((s) => (s.type === 'windows' || s.type === 'posts') && s.enabled);
    const uncut = at < 0 ? current! : (await replayNative(source, lastSteps.slice(0, at), cache, ctx, nativeEngine(), await nativeSteps())).mesh;
    const win = lastSteps.find((s) => s.type === 'windows' && s.enabled) as Step<WindowsParams> | undefined;
    const gp = win?.params ?? {};
    const name = (o: { window: { name: string }; mirrored?: boolean }) => `${o.window.name}${o.mirrored ? ' (mirrored)' : ''}`;
    const outside = (w: CarWindow) => windowState(w) === 'open' && glassFor(w, gp).kind !== 'inside';
    const each = (w: CarWindow) => windowState(w) === 'open' && (outside(w) || (opts.mode === 'each' && !w.lens));
    const all = win?.params.windows ?? [];
    // The insert: for the open windows with their glass inside, made by the engine from
    // the body as the windows left it.
    const cabinWins = opts.mode === 'each' ? [] : all.filter((w) => windowState(w) === 'open' && !outside(w) && !w.lens);
    let cabin: { mesh: Mesh; info: BuckInfo } | null = null;
    if (cabinWins.length) {
      const engine = nativeEngine();
      if (!engine) throw Error('The glazing buck needs the Anvil engine.');
      const last = lastSteps.findIndex((s) => s.id === win!.id);
      const cut = (await replayNative(source, lastSteps.slice(0, last + 1), cache, ctx, engine, await nativeSteps())).mesh;
      // (The Master Hollow cuts the model's glass out: its curve is read from the body as it was before.)
      const whole = await wholeBody(), glass = rayCaster(whole.positions, whole.indices);
      const outlines = windowOutlines(cabinWins, 0.4).map((o) => ({ name: name(o), points: o.points, normal: o.normal, curve: glassCurve(glass, o.points, o.normal) }));
      const { sheet, allowance, margin, skirt, plinth, draft, wall, trim, cabin: ends, formerW, formerL } = opts;
      // (the other windows cut out: their glass is made another way, so they are no opening forgotten)
      const elsewhere = windowOutlines(all.filter((w) => windowState(w) === 'open' && !cabinWins.includes(w)), 1).map((o) => o.points);
      const r = await engine.query('cabinbuck', cut, { sheet, allowance, margin, skirt, plinth, draft, wall, trim, cabin: ends, formerW, formerL, outlines, elsewhere });
      cabin = { mesh: { positions: new Float32Array(r.buffers[0]), indices: new Uint32Array(r.buffers[1]) }, info: r.value as BuckInfo };
      // (on the finished body: with its posts, mounts and arches)
      cabin.info.goesIn = (await engine.query('buckgoesin', current!, { foot: cabin.info.foot, trim: cabin.info.trim })).value as BuckInfo['goesIn'];
    }
    const own = windowOutlines(all.filter(each), 0.25).map((o) => ({ name: name(o), points: o.points, normal: o.normal, glass: glassFor(o.window, gp) }));
    const windows = own.length ? makeWindowBucks(uncut, own, opts) : null;
    if (!cabin && !windows) throw Error('No window to make a buck for: open the windows first (Windows).');
    const value = {
      positions: cabin?.mesh.positions ?? new Float32Array(0),
      indices: cabin?.mesh.indices ?? new Uint32Array(0),
      info: cabin?.info ?? null,
      windows,
    };
    const bufs = (v: Mesh) => [v.positions.buffer, v.indices.buffer];
    return { value, transfer: (v: typeof value) => [...bufs(v), ...(v.windows ? [...bufs(v.windows.car), ...bufs(v.windows.print)] : [])] };
  },
  // The Windows panel (src/windowspanel.ts): all on the body before Hollow, where the
  // model's own edges are clean and nothing is cut yet.
  async findWindows(settings: WorkerArgs['findWindows']) {
    return (await windowsEngine().query('windowset', await wholeBody(), settings)).value as WindowSet;
  },
  async windowAt(args: WorkerArgs['windowAt']) {
    return (await windowsEngine().query('windowat', await wholeBody(), args)).value as { edges: (EngineEdge & Partial<EngineWindow>)[] };
  },
  async windowGlass(args: WorkerArgs['windowGlass']) {
    return (await windowsEngine().query('windowglass', await wholeBody(), args)).value as WindowGlass;
  },
  // A ready window shape, or one that was changed: its points back on the body.
  async drape({ points, normal }) {
    const { cast } = surfaceOf(await wholeBody());
    const far = 12;
    // Over an opening nothing is near: the points that did land tell how high the rest lie.
    const deep = points.map((p) => cast(p.map((q, k) => q + normal[k] * far), normal.map((q) => -q)) - far);
    const landed = deep.filter((d) => Math.abs(d) < far).sort((a, b) => a - b);
    const mid = landed[landed.length >> 1] ?? 0;
    return points.map((p, i) => p.map((q, k) => Math.round((q - normal[k] * (Math.abs(deep[i] - mid) < far / 2 ? deep[i] : mid)) * 1000) / 1000) as Vec3);
  },
  // The body's own points under a shape, only where it lies on the car: they tell which way the car faces there.
  async pointsUnder({ points, normal }) {
    const { cast } = surfaceOf(await wholeBody());
    const far = 30;
    return points.flatMap((p) => {
      const d = cast(p.map((q, k) => q + normal[k] * far), normal.map((q) => -q)) - far;
      return Math.abs(d) < far ? [p.map((q, k) => q - normal[k] * d) as Vec3] : [];
    });
  },
  // After a step before the windows changed the body: how far the outlines lie off it now. The third furthest
  // point tells it: one or two points may lie over an opening or a step beside the frame.
  async outlinesOff({ outlines }) {
    const { near } = surfaceOf(await wholeBody());
    return outlines.map((points) => {
      const d = points.map((p) => near(p)?.d ?? 0).sort((a, b) => b - a);
      return d[Math.min(2, d.length - 1)] ?? 0;
    });
  },
  async wholeBody() {
    const { positions, indices } = await wholeBody();
    return { value: { positions: copy(positions), indices: copy(indices) }, transfer: (v: Mesh) => [v.positions.buffer, v.indices.buffer] };
  },
  // Clear parts (printed, and bucks to vac-form the lights), from the body
  // before its windows are cut, for every open window not left out, each
  // shaped for where its glass sits.
  async lenses({ opts }) {
    if (!source || !lastSteps) throw Error('No model is built yet.');
    const at = lastSteps.findIndex((s) => (s.type === 'windows' || s.type === 'posts') && s.enabled);
    const uncut = at < 0 ? current! : (await replayNative(source, lastSteps.slice(0, at), cache, ctx, nativeEngine(), await nativeSteps())).mesh;
    const win = lastSteps.find((s) => s.type === 'windows' && s.enabled) as Step<WindowsParams> | undefined;
    const lights = (win?.params.windows ?? []).filter((w) => !(opts.skip ?? []).includes(w.id) && windowState(w) === 'open');
    const gp = win?.params ?? {};
    const outlines = windowOutlines(lights, 0.25).map((o) => ({
      name: `${o.window.name}${o.mirrored ? ' (mirrored)' : ''}`,
      points: o.points,
      normal: o.normal,
      glass: { ...glassFor(o.window, gp), minWall: gp.minWall ?? 0.6 },
    }));
    // The printed parts from the engine (Anvil 2.0), made from the same surfaces that cut
    // each opening and trimmed to the cut body, so they fit by construction. The lens
    // bucks (and every part when the body is not one closed solid) as before.
    let out: LensesResult;
    let made: LensesResult | null = null;
    let pageError: unknown = null;
    try {
      made = makeLenses(uncut, outlines, opts);
    } catch (e) {
      if (!nativeEngine()) throw e;
      pageError = e;
    }
    let engineMade = false;
    out = made ?? { car: { lenses: EMPTY_MESH(), plugs: EMPTY_MESH() }, print: { lenses: EMPTY_MESH(), plugs: EMPTY_MESH() }, info: { lights: [], warnings: [], notes: [], offset: 0 } };
    const engine = nativeEngine();
    if (engine && lights.length) {
      try {
        const { params } = windowsForEngine({ ...gp, windows: lights });
        const r = await engine.query('clearparts', uncut, { ...params, clearance: opts.clearance, lip: opts.lip, lipWidth: opts.lipWidth, minThick: opts.minThick });
        const v = r.value as { fitted: boolean; warnings: string[]; parts: { name: string; kind: string; verts: number; tris: number; frame: { o: number[]; u: number[]; v: number[]; w: number[] } }[] };
        if (v.fitted && v.parts.length) {
          const P = new Float32Array(r.buffers[0]), I = new Uint32Array(r.buffers[1]);
          const flat: Mesh[] = [];
          const lightsInfo: LensesResult['info']['lights'] = [];
          let pv = 0, pt = 0;
          for (const part of v.parts) {
            const { o, u, v: vv, w } = part.frame;
            const pos = new Float32Array(part.verts * 3);
            let lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
            for (let k = 0; k < part.verts; k++) {
              const d = [0, 1, 2].map((j) => P[(pv + k) * 3 + j] - o[j]);
              const x = d[0] * u[0] + d[1] * u[1] + d[2] * u[2], y = d[0] * vv[0] + d[1] * vv[1] + d[2] * vv[2];
              pos.set([x, y, -(d[0] * w[0] + d[1] * w[1] + d[2] * w[2])], k * 3);
              lo = [Math.min(lo[0], x), Math.min(lo[1], y)];
              hi = [Math.max(hi[0], x), Math.max(hi[1], y)];
            }
            // (u, v, -w) turns the part over against the car when u × v = w: turn its triangles round.
            const cr = [u[1] * vv[2] - u[2] * vv[1], u[2] * vv[0] - u[0] * vv[2], u[0] * vv[1] - u[1] * vv[0]];
            const flip = cr[0] * w[0] + cr[1] * w[1] + cr[2] * w[2] > 0;
            const idx = new Uint32Array(part.tris * 3);
            for (let t = 0; t < part.tris; t++) {
              const a = I[(pt + t) * 3] - pv, b = I[(pt + t) * 3 + 1] - pv, c = I[(pt + t) * 3 + 2] - pv;
              idx.set(flip ? [a, c, b] : [a, b, c], t * 3);
            }
            flat.push({ positions: pos, indices: idx });
            lightsInfo.push({ name: part.name, kind: part.kind as LensesResult['info']['lights'][number]['kind'], size: [hi[0] - lo[0], hi[1] - lo[1]] });
            pv += part.verts;
            pt += part.tris;
          }
          out = {
            car: { lenses: { positions: P, indices: I }, plugs: out.car.plugs },
            print: { lenses: layOut(flat, opts.gap ?? 4) ?? EMPTY_MESH(), plugs: out.print.plugs },
            info: {
              lights: lightsInfo,
              warnings: [...v.warnings, ...out.info.warnings.filter((x) => /lens buck/.test(x))],
              notes: ['Made from the same surfaces that cut each opening, and fitted to the cut body.'],
              offset: out.info.offset,
            },
          };
          engineMade = true;
        }
      } catch (e) {
        if (!made) throw e;
      }
    }
    // (neither made the parts: the page's own reason)
    if (!made && !engineMade && pageError) throw pageError;
    const meshes = [out.car.lenses, out.car.plugs, out.print.lenses, out.print.plugs];
    return { value: out, transfer: () => meshes.flatMap((m) => [m.positions.buffer, m.indices.buffer]) };
  },
  // An added part's file, read once and kept by its id.
  setPart({ id, bytes }) {
    const m = readSTLMesh(bytes);
    ctx.parts.set(id, m);
    return { triangles: m.indices.length / 3 };
  },
  // Which triangles are the outer skin (1) and which the inner (0): for
  // Protect the outside.
  async skins() {
    if (!current) throw Error('No model is built yet.');
    const mesh = current;
    let s = skins;
    if (!s) {
      const engine = nativeEngine();
      try {
        s = engine ? new Int8Array((await engine.query('skins', mesh)).buffers[0]) : classifySkins(mesh, rayCaster(mesh.positions, mesh.indices));
      } catch {
        s = classifySkins(mesh, rayCaster(mesh.positions, mesh.indices));
      }
      if (current === mesh) skins = s;
    }
    return { value: copy(s), transfer: (v: Int8Array) => [v.buffer] };
  },
  // A variant: the steps it is made of, built on their own (the model shown
  // stays as it is). Its own cache, emptied when an export run starts.
  async variant({ steps, fresh }) {
    if (!source) throw Error('No model is loaded.');
    if (fresh) variantCache = new Map();
    const built = await replayNative(source, steps, variantCache, ctx, nativeEngine(), await nativeSteps());
    const { results } = built;
    const { mesh } = await oneSolid(built.mesh);
    const failed = results.filter((r) => r.state === 'error');
    return {
      value: { positions: copy(mesh.positions), indices: copy(mesh.indices), failed: failed.map((r) => r.error) },
      transfer: (v: Mesh) => [v.positions.buffer, v.indices.buffer],
    };
  },
  // Panel lines found: the faces they run through, for the red preview.
  async grooves({ radius, min, shortest }) {
    if (!current) throw Error('No model is built yet.');
    // With the engine: the grooves its rolling ball finds, as the step will cut them.
    const engine = nativeEngine();
    if (engine) {
      const mesh = current;
      const r = await engine.query('panelgrooves', mesh, { radius, min, shortest: shortest ?? 3 });
      const faces = new Uint8Array(r.buffers[0]!);
      return { value: { faces, count: (r.value as { count: number }).count }, transfer: (v: { faces: Uint8Array }) => [v.faces.buffer] };
    }
    const g = grooves(current, { radius, min });
    const T = current.indices;
    const faces = new Uint8Array(T.length / 3);
    let count = 0;
    for (let v = 0; v < g.depth.length; v++) if (g.depth[v]) count++;
    for (let f = 0; f < faces.length; f++) if (g.depth[T[f * 3]] || g.depth[T[f * 3 + 1]] || g.depth[T[f * 3 + 2]]) faces[f] = 1;
    return { value: { faces, count }, transfer: (v: { faces: Uint8Array }) => [v.faces.buffer] };
  },
  // How well the two sides match, and where the centre line fits best.
  async symmetry() {
    if (!current) throw Error('No model is built yet.');
    const mesh = current;
    let v = symmetryView;
    if (!v) {
      const engine = await engineFor('symmetry');
      v = engine ? ((await engine.query('symmetry', mesh)).value as SymmetryReport) : symmetryReport(mesh);
      if (current === mesh) symmetryView = v;
    }
    return v;
  },
  // Make solid: which triangles would go (the inner skin), or why none.
  solid() {
    if (!current) throw Error('No model is built yet.');
    solidView ??= solidPreview(current);
    const v = solidView;
    return v.faces ? { value: { ...v, faces: copy(v.faces) }, transfer: (x: { faces: Uint8Array }) => [x.faces.buffer] } : v;
  },
  // The stepped Hollow's preview: its openings and what of the body goes, for
  // the body as it is before the Hollow step (steps: the ones before it).
  async hollowPreview({ steps, wall }) {
    if (!source) throw Error('No model is loaded.');
    const engine = nativeEngine();
    let pv: SteppedHollowPreview;
    if (engine) {
      // With the engine, what it will do: the body as the engine builds it, each opening's
      // block at each depth, and what the Wrap Hollow's wall does not take as the outer skin.
      const { mesh } = await replayNative(source, steps, cache, ctx, engine, await nativeSteps());
      const r = await engine.query('steppedpreview', mesh, { wall });
      const v = r.value as { openings: (Omit<OpeningPreview, 'blocks'> & { blocks: Record<string, number> })[]; kept: number; removed: number; goes: number };
      const b = r.buffers as ArrayBuffer[];
      pv = {
        openings: v.openings.map((o) => ({ ...o, blocks: Object.fromEntries(Object.entries(o.blocks).map(([d, i]) => [d, { positions: new Float32Array(b[i]), indices: new Uint32Array(b[i + 1]) }])) })),
        goes: { positions: mesh.positions.slice(), indices: new Uint32Array(b[v.goes]) },
        kept: v.kept,
        removed: v.removed,
      };
    } else throw Error(`The stepped Hollow's preview needs Anvil's engine, which is not running: ${engineState().why || 'restart Anvil.'}`);
    const buffers = (v: SteppedHollowPreview) => [v.goes.positions.buffer, v.goes.indices.buffer, ...v.openings.flatMap((o) => Object.values(o.blocks).flatMap((m) => [m!.positions.buffer, m!.indices.buffer]))];
    return { value: pv, transfer: buffers };
  },
  // The Master Hollow's windows, wheel arches and lower edge, on the body before it.
  async masterOpenings({ steps, params }) {
    if (!source) throw Error('No model is loaded.');
    const engine = nativeEngine();
    if (!engine) throw Error(`Finding the openings needs Anvil's engine, which is not running: ${engineState().why || 'restart Anvil.'}`);
    const { mesh } = await replayNative(source, steps, cache, ctx, engine, await nativeSteps());
    return (await engine.query('masteropenings', mesh, params)).value;
  },
  // The final check's view of the export: joined into one solid when the engine runs.
  async oneSolid() {
    if (!current) throw Error('No model is built yet.');
    const { mesh, info } = await oneSolid(current);
    const stats = meshStats(mesh);
    const closed = stats.openEdges === 0 && stats.faultyEdges === 0;
    // The file as a slicer reads it back (corners at the same spot joined).
    const file = meshStats(asStl(mesh));
    return { info, parts: stats.parts, volume: closed ? volume(mesh) : null, file: { parts: file.parts, openEdges: file.openEdges, faultyEdges: file.faultyEdges } };
  },
  // The body as it is exported: one solid when the engine runs.
  async solidMesh() {
    if (!current) throw Error('No model is built yet.');
    const { mesh } = await oneSolid(current);
    return { value: { positions: copy(mesh.positions), indices: copy(mesh.indices) }, transfer: (v: Mesh) => [v.positions.buffer, v.indices.buffer] };
  },
  async engineInfo() {
    const engine = nativeEngine();
    if (!engine) return { running: false, why: engineState().why };
    const [hello, stats] = await Promise.all([engine.hello(), engine.stats()]);
    return { running: true, ...hello, peakMemory: stats.peakMemory };
  },
  async openings() {
    if (!current) throw Error('No model is built yet.');
    const mesh = current;
    let list = openings;
    if (!list) {
      const engine = await engineFor('openings');
      if (engine) {
        const r = await engine.query('openings', mesh);
        const all = new Float32Array(r.buffers[0]);
        let at = 0;
        list = (r.value as Omit<Opening, 'points'>[]).map((o) => ({ ...o, points: all.slice(at, (at += o.edges * 3)) }));
      } else list = listOpenings(mesh);
      if (current === mesh) openings = list;
    }
    return { value: list.map((o) => ({ ...o, points: copy(o.points) })), transfer: (v: Opening[]) => v.map((o) => o.points.buffer) };
  },
} satisfies { [M in WorkerMethod]: (args: WorkerArgs[M]) => unknown };

// One method's answer: a value, or a value with buffers to hand over (Sent).
type MethodOut = Partial<Sent<unknown>> | null | undefined;

// The engine stopped on its own: the page closes this worker and starts a new
// one (with a new engine) for the next job.
whenEngineCloses((why) => postMessage({ engineClosed: why }));

onmessage = async ({ data }: MessageEvent<WorkerRequest | { enginePort: MessagePort } | { noEngine: string }>) => {
  // The desktop side's line to this worker's own native engine (engine-native/link.ts).
  if ('enginePort' in data) return attachEnginePort(data.enginePort);
  if ('noEngine' in data) return noEnginePort(data.noEngine);
  const { id, method, args } = data;
  await ready;
  // How far it is, for the page's progress bar: at most five times a second,
  // or when it starts on something new.
  let last = 0,
    lastLabel = '';
  // Jobs can overlap (the engine works while the next arrives): each clears only its own sink.
  const sink = ({ done, label }: { done: number; label: string }) => {
    const now = performance.now();
    if (now - last < 200 && label === lastLabel) return;
    last = now;
    lastLabel = label;
    postMessage({ id, progress: { done, label } });
  };
  onProgress(sink);
  try {
    const out = await (methods[method] as (args: WorkerArgs[WorkerMethod]) => MethodOut | Promise<MethodOut>)(args);
    if (out && out.transfer) postMessage({ id, value: out.value }, out.transfer(out.value) as Transferable[]);
    else postMessage({ id, value: out });
  } catch (e) {
    postMessage({ id, error: (e as Error | null)?.message ?? String(e) });
  } finally {
    if (progressSink() === sink) onProgress(null);
  }
};
