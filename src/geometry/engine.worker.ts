// Geometry runs here so the window stays responsive on dense car models.
import { readSTLMesh } from './stl-mesh.ts';
import { meshStats } from './engine.ts';
import type { Orientation, OrientParams } from './engine.ts';
import type { EngineClient } from '../engine-native/client.ts';
import { checkModel, listOpenings } from './repair.ts';
import { classifySkins, volume, wallThickness } from './shell.ts';
import { rayCaster } from './rays.ts';
import { carryOver, layOn } from '../engine-native/lay.ts';
import { findArches, finishArches } from './chassis.ts';
import type { Arch } from './chassis.ts';
import type { EngineEdge, EngineWindow, FitAnswer, GlassAnswer, LampSet, LampsInfo, WindowSet } from './trace.ts';
import { CUTTING_STEPS } from './windows.ts';
import { lampsPlace, notMade } from './lamplist.ts';
const EMPTY_MESH = (): Mesh => ({ positions: new Float32Array(0), indices: new Uint32Array(0) });
import type { GlassMeshPart } from './glass.ts';
import { symmetryReport } from './symmetry.ts';
import type { OpeningPreview } from './shellwall.ts';
import type { SteppedHollowPreview } from './shellwall.ts';
import { onProgress, progressSink } from './progress.ts';
import { asJob, attachEnginePort, engineFor, engineState, nativeEngine, nativeSteps, noEnginePort, stopJob, whenEngineCloses } from '../engine-native/link.ts';
import { replayNative } from '../engine-native/replay.ts';
import { asStl, joinPieces } from '../engine-native/join.ts';
import type { JoinInfo } from '../engine-native/join.ts';
import type { MeshStats, ReplayCache, StepContext } from './engine.ts';
import type { ModelCheck, Opening } from './repair.ts';
import type { SolidPreview } from './solid.ts';
import type { SymmetryReport } from './symmetry.ts';
import type { TapeSpot } from './tape.ts';
import type { Mesh, Vec3 } from './types.ts';
import type { Step } from '../project.ts';
import type { BuiltShape, WorkerArgs, WorkerMethod, WorkerRequest } from './engine-messages.ts';
export type { BuiltShape, WorkerArgs, WorkerMethod, WorkerRequest, WorkerResponse } from './engine-messages.ts';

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
const ctx: StepContext & { parts: Map<string, Mesh> } = { parts: new Map() }; // added parts' files, by id, and the chassis
let variantCache: ReplayCache = new Map();
// Which way a car lies in its file, and the angles that square it up (Scale › Orient). `level`: 'resting' makes the line it
// rests on level, 'keep' keeps the file's pitch; with the front and the top given only the angles are looked for.
async function standOf(engine: Promise<EngineClient | null>, mesh: Mesh, params: { level: string; front?: string; up?: string }): Promise<Orientation> {
  const e = await engine;
  if (!e) throw Error(`Standing a car right needs Anvil's engine, which is not running: ${engineState().why || 'restart Anvil.'}`);
  return (await e.query('orientguess', mesh, params)).value as Orientation;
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

// The body before it was hollowed and before anything was cut or fitted, as the windows are looked for on it.
async function wholeBody(): Promise<Mesh> {
  if (!source || !lastSteps) throw Error('No model is built yet.');
  const at = lastSteps.findIndex((s) => CUTTING_STEPS.has(s.type) && s.enabled);
  return at < 0 ? current! : (await replayNative(source!, lastSteps!.slice(0, at), cache, ctx, nativeEngine(), await nativeSteps())).mesh;
}

// The bodies on the way to the last two whole ones, after each of their steps: what was made on the
// one before is taken along to the next (carry). By the steps that are on, before anything is cut.
const ways = new Map<string, (Mesh | undefined)[]>();
const uncut = (steps: readonly Step[]) => {
  const on = steps.filter((s) => s.enabled), at = on.findIndex((s) => CUTTING_STEPS.has(s.type));
  return at < 0 ? on : on.slice(0, at);
};
const wayKey = (steps: readonly Step[]) => JSON.stringify(steps.map((s) => [s.type, s.params]));
function keepWay(steps: readonly Step[]) {
  const on = uncut(steps), key = wayKey(on), was = ways.get(key), after: (Mesh | undefined)[] = [];
  let k = '';
  for (const s of steps) {
    k += JSON.stringify(s) + '|';
    if (s.enabled && after.length < on.length) after.push(cache.get(k)?.mesh ?? was?.[after.length]);
  }
  ways.delete(key);
  ways.set(key, after);
  while (ways.size > 2) ways.delete(ways.keys().next().value!);
}
/** The whole body after each of these steps; the file as it came first. */
async function wayOf(steps: readonly Step[]): Promise<Mesh[]> {
  const on = uncut(steps), known = ways.get(wayKey(on)) ?? [], out = [source!], engine = nativeEngine(), has = await nativeSteps();
  // (A copy of the cache: what is made again for this takes no place of the car's own steps.)
  const own: ReplayCache = new Map(cache);
  for (let i = 0; i < on.length; i++) out.push(known[i] ?? (await replayNative(source!, on.slice(0, i + 1), own, ctx, engine, has)).mesh);
  return out;
}
const evenScale = (steps: readonly Step[]) => steps.reduce((f, s) => (s.type === 'scale' && !(s.params as { along?: unknown }).along ? f * (Number((s.params as { factor?: number }).factor) || 1) : f), 1);
// The glass: the body it is made for, and the curve of the glass the model had.
const FITTED_LATER = new Set(['posts', 'mounts', 'lamps', 'interior']);
let glassCar: { car: string; mesh: Mesh; params: object } | null = null;
const curves = new WeakMap<Mesh, Map<string, unknown>>();
function windowsEngine() {
  const engine = nativeEngine();
  if (!engine) throw Error(`Looking for the windows needs Anvil's engine, which is not running: ${engineState().why || 'restart Anvil.'}`);
  return engine;
}

function lampsEngine() {
  const engine = nativeEngine();
  if (!engine) throw Error(`The lamps need Anvil's engine, which is not running: ${engineState().why || 'restart Anvil.'}`);
  return engine;
}
// The body the lamps are cut in: hollowed, its windows cut, and nothing fitted yet; and the tape on it.
async function beforeLamps(): Promise<{ mesh: Mesh; tape: TapeSpot[] }> {
  if (!current || !source || !lastSteps) throw Error('No model is built yet.');
  const steps = lastSteps, to = lampsPlace(steps), before = steps.slice(0, to);
  const mesh = to === steps.length ? current : (await replayNative(source, before, cache, ctx, nativeEngine(), await nativeSteps())).mesh;
  return { mesh, tape: before.flatMap((s) => (s.enabled && s.type === 'tape' ? ((s.params.spots ?? []) as TapeSpot[]) : [])) };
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
  // bytes: the STL file. Returns how the car stands in it, squared up finely (known: a project that has its Orient step already, nothing to look for).
  async load({ bytes, known }) {
    const engine = engineFor('orientguess');
    // A build still running on the old model must not set its body.
    ++buildSeq;
    source = readSTLMesh(bytes);
    cache = new Map();
    ways.clear();
    glassCar = null;
    current = body = lastSteps = checked = openings = walls = skins = solidView = symmetryView = null;
    ctx.parts.clear();
    // (The chassis was of the car before this one.)
    ctx.around = null;
    const mesh = source;
    return { guess: known ? null : await standOf(engine, mesh, { level: 'resting' }), triangles: mesh.indices.length / 3 };
  },
  // The turn, tilt and lean that square the car up, from the file as imported.
  // level: 'resting' levels the line it rests on, 'keep' keeps the file's pitch.
  async straighten({ params, level }) {
    if (!source) throw Error('No model is loaded.');
    const { turn, tilt, lean } = await standOf(engineFor('orientguess'), source, { front: params.front, up: params.up, level: level ?? 'resting' });
    return { turn, tilt, lean };
  },
  // Another file (a chassis, a part of it) turned like the car and stood on the ground: as it lies in its own file, or exactly along with `like`.
  async stand({ mesh, like }) {
    const engine = engineFor('orientguess'), orient: OrientParams = like?.orient ?? (await standOf(engine, mesh, { level: 'rough' }));
    const r = await (await engine)!.step('orient', like ? { ...orient, at: like.shift } : orient, [], mesh);
    return { value: { mesh: { positions: r.positions, indices: r.indices }, orient, shift: (r.info as { shift: number[] }).shift }, transfer: (v: { mesh: Mesh }) => [v.mesh.positions.buffer, v.mesh.indices.buffer] };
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
    keepWay(steps);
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
  // The Glass panel (src/glasspanel.ts). The car is looked at once, as the Windows step left it; the
  // questions after that only name it, and the engine works on what it kept.
  async glass({ ask, params }) {
    const engine = nativeEngine();
    if (!engine) throw Error(`Making the glass needs Anvil's engine, which is not running: ${engineState().why || 'restart Anvil.'}`);
    if (!current || !source || !lastSteps) throw Error('No model is built yet.');
    const send = (name: string, mesh: Mesh, p: object) => engine.query(`glass${name}`, mesh, p) as Promise<{ value: Record<string, unknown>; buffers: ArrayBuffer[] }>;
    let r;
    if (ask === 'curve') {
      const whole = await wholeBody(), known = curves.get(whole) ?? new Map<string, unknown>(), key = JSON.stringify(params);
      curves.set(whole, known);
      if (!known.has(key)) known.set(key, (await send(ask, whole, params)).value);
      return { value: known.get(key), transfer: () => [] };
    }
    if (ask === 'car') {
      const last = lastSteps.findLastIndex((s) => s.type === 'windows' && s.enabled), later = lastSteps.findIndex((s) => FITTED_LATER.has(s.type) && s.enabled);
      const to = last >= 0 ? last + 1 : later >= 0 ? later : lastSteps.length;
      const mesh = to === lastSteps.length ? current : (await replayNative(source, lastSteps.slice(0, to), cache, ctx, engine, await nativeSteps())).mesh;
      r = await send(ask, mesh, params);
      glassCar = { car: String(r.value.car), mesh, params };
    } else {
      const mesh = ask === 'goes' ? current : EMPTY_MESH();
      r = await send(ask, mesh, params);
      // (The engine keeps the last two cars: an older one is looked at again.)
      if (r.value.gone && glassCar && glassCar.car === (params as { car?: string }).car) {
        await send('car', glassCar.mesh, glassCar.params);
        r = await send(ask, mesh, params);
      }
      if (r.value.gone) throw Error('The engine no longer knows this body. Open the Glass panel again.');
    }
    const { value, buffers } = r, parts = value.meshes as { piece: string; what: GlassMeshPart['what'] }[] | undefined;
    if (parts) value.meshes = parts.map((m, i): GlassMeshPart => ({ piece: m.piece, what: m.what, positions: new Float32Array(buffers[i * 2]!), indices: new Uint32Array(buffers[i * 2 + 1]!) }));
    return { value: value as unknown, transfer: () => (parts ? buffers : []) };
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
    const engine = windowsEngine();
    return { glass: (await layOn(engine, await wholeBody(), { glass: args.outlines })).glass! };
  },
  // A ready window shape, or one that was changed: its points back on the body.
  async drape({ points, normal }) {
    const engine = windowsEngine();
    return (await layOn(engine, await wholeBody(), { drape: { points, normal } })).drape!;
  },
  // The body's own points under a shape, only where it lies on the car: they tell which way the car faces there.
  async pointsUnder({ points, normal }) {
    const engine = windowsEngine();
    return (await layOn(engine, await wholeBody(), { under: { points, normal } })).under!;
  },
  // How far the outlines lie off the body: the third furthest point tells it.
  async outlinesOff({ outlines }) {
    const engine = windowsEngine();
    return (await layOn(engine, await wholeBody(), { off: outlines })).off!;
  },
  // What was made on the body before goes along to the one that is there now.
  async carry({ was, outlines, spots }) {
    const engine = windowsEngine(), to = await wholeBody();
    if (!was) return carryOver(engine, [to], outlines, spots, false);
    // The steps both have in common gave the same body; from there on the ones of before are gone back over.
    const now = uncut(lastSteps!), key = (s: Step) => wayKey([s]);
    let same = 0;
    while (same < was.length && same < now.length && key(was[same]!) === key(now[same]!)) same++;
    const old = await wayOf(was), next = await wayOf(now);
    const over = [...old.slice(same).reverse(), ...next.slice(same + 1, -1), to];
    // A Scale that was put in has grown them already, but one that is switched off or on has not: they lie on the old body one way or the other.
    const f = evenScale(now) / evenScale(was), back = (p: Vec3) => p.map((v) => v / f) as Vec3;
    if (f !== 1) {
      const all = [...outlines.map((o) => o.points), ...spots.map((s) => [s.at])], off = (await layOn(engine, over[0]!, { off: [...all, ...all.map((l) => l.map(back))] })).off!, sum = (l: number[]) => l.reduce((t, d) => t + Math.min(d, 5), 0);
      if (sum(off.slice(all.length)) < sum(off.slice(0, all.length))) {
        outlines = outlines.map((o) => ({ ...o, points: o.points.map(back), rounds: o.rounds.map((r) => r / f) }));
        spots = spots.map((s) => ({ ...s, at: back(s.at) }));
      }
    }
    return carryOver(engine, over, outlines, spots);
  },
  async wholeBody() {
    const { positions, indices } = await wholeBody();
    return { value: { positions: copy(positions), indices: copy(indices) }, transfer: (v: Mesh) => [v.positions.buffer, v.indices.buffer] };
  },
  // The Lamps panel (src/lampspanel.ts): its lamps are looked for on the body before Hollow, like the windows.
  async findLamps() {
    return (await lampsEngine().query('lampset', await wholeBody(), {})).value as LampSet;
  },
  async lampFit({ params }) {
    const engine = lampsEngine();
    return (await engine.query('lampfit', (await beforeLamps()).mesh, { ...params, ...(ctx.around ? { around: ctx.around } : {}) })).value as FitAnswer;
  },
  async lampGlass({ params }) {
    const engine = lampsEngine(), r = await engine.query('lampglass', (await beforeLamps()).mesh, params), answer = r.value as GlassAnswer;
    const P = new Float32Array(r.buffers[0]!), I = new Uint32Array(r.buffers[1]!);
    let v = 0, t = 0;
    const meshes = answer.parts.map((p): Mesh => {
      const from = v, m = { positions: P.slice(v * 3, (v + p.verts) * 3), indices: I.slice(t * 3, (t + p.tris) * 3).map((i) => i - from) };
      v += p.verts;
      t += p.tris;
      return m;
    });
    return { value: { answer, meshes }, transfer: () => meshes.flatMap((m) => [m.positions.buffer, m.indices.buffer]) };
  },
  async lampCut({ params }) {
    const engine = lampsEngine(), { mesh, tape } = await beforeLamps();
    const r = await engine.step('lamps', { ...params, ...(ctx.around ? { around: ctx.around } : {}) }, tape, mesh);
    return { value: { positions: r.positions, indices: r.indices, info: (r.info ?? null) as LampsInfo | null }, transfer: (m: Mesh) => [m.positions.buffer, m.indices.buffer] };
  },
  setAround({ mesh }) {
    // (Three digits: it goes to the engine as text.)
    ctx.around = mesh && { positions: Array.from(mesh.positions, (x) => Math.round(x * 1000) / 1000), indices: Array.from(mesh.indices) };
    return null;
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
  async variant({ steps, fresh, scale }) {
    if (!source) throw Error('No model is loaded.');
    if (fresh) variantCache = new Map();
    const around = ctx.around && scale !== 1 ? { ...ctx.around, positions: ctx.around.positions.map((v) => v * scale) } : ctx.around;
    const built = await replayNative(source, steps, variantCache, { ...ctx, around }, nativeEngine(), await nativeSteps());
    const { results } = built;
    const { mesh } = await oneSolid(built.mesh);
    const failed = results.filter((r) => r.state === 'error'), lit = steps.find((s) => s.enabled && s.type === 'lamps')?.id;
    return {
      value: { positions: copy(mesh.positions), indices: copy(mesh.indices), failed: failed.map((r) => r.error), lamps: notMade(results.find((r) => r.id === lit)?.info as LampsInfo | undefined) },
      transfer: (v: Mesh) => [v.positions.buffer, v.indices.buffer],
    };
  },
  // Panel lines found: the faces they run through, for the red preview.
  async grooves({ radius, min, shortest }) {
    if (!current) throw Error('No model is built yet.');
    // The lines the engine finds, as the step will cut them.
    const engine = nativeEngine();
    if (engine) {
      const mesh = current;
      const r = await engine.query('panelgrooves', mesh, { radius, min, shortest: shortest ?? 3 });
      const faces = new Uint8Array(r.buffers[0]!);
      return { value: { faces, count: (r.value as { count: number }).count }, transfer: (v: { faces: Uint8Array }) => [v.faces.buffer] };
    }
    throw Error('Panel lines needs Anvil\'s engine, and it is not running. Restart Anvil.');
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
  async solid() {
    if (!current) throw Error('No model is built yet.');
    const mesh = current;
    let v = solidView;
    if (!v) {
      const engine = await engineFor('solidpreview');
      if (!engine) throw Error(`Make solid needs Anvil's engine, which is not running: ${engineState().why || 'restart Anvil.'}`);
      const r = await engine.query('solidpreview', mesh);
      v = { ...(r.value as object), ...(r.buffers[0] ? { faces: new Uint8Array(r.buffers[0]) } : {}) } as SolidPreview;
      if (current === mesh) solidView = v;
    }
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

onmessage = async ({ data }: MessageEvent<WorkerRequest | { enginePort: MessagePort } | { noEngine: string } | { stop: number }>) => {
  // The desktop side's line to this worker's own native engine (engine-native/link.ts).
  if ('enginePort' in data) return attachEnginePort(data.enginePort);
  if ('noEngine' in data) return noEnginePort(data.noEngine);
  // Stop, for one job: it answers at once, and the engine keeps the body.
  if ('stop' in data) return stopJob(data.stop);
  const { id, method, args } = data;
  // (The line to the engine comes a moment after the worker starts: a job takes its engine at once, so it waits for that.)
  await nativeSteps();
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
    const out = await asJob(id, () => (methods[method] as (args: WorkerArgs[WorkerMethod]) => MethodOut | Promise<MethodOut>)(args));
    if (out && out.transfer) postMessage({ id, value: out.value }, out.transfer(out.value) as Transferable[]);
    else postMessage({ id, value: out });
  } catch (e) {
    postMessage({ id, error: (e as Error | null)?.message ?? String(e) });
  } finally {
    if (progressSink() === sink) onProgress(null);
  }
};
