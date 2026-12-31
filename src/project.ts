// A project is the imported file plus the list of steps taken on it.
// Everything else (the shape you see) is rebuilt from these.

import { cleanGuide, type GuideState } from './guide.ts';
import type { Variant } from './variants.ts';
import type { Chassis } from './geometry/chassis.ts';
import { roomFile } from './geometry/clearance.ts';
import { cleanGlass, type GlassChoices } from './geometry/glass.ts';
import { cleanChoices, type WindowChoices } from './geometry/windowlist.ts';
import { cleanLampChoices, cleanLampsStep, type LampChoices } from './geometry/lamplist.ts';

/** Lengths are kept in mm; this is only how they are shown and typed in. */
export type Units = 'mm' | 'in';

/** What you named a step and noted on it (the editor panel). */
export interface StepEditor {
  name?: string;
  notes?: string;
}
/**
 * A step's settings. Their shape depends on the step type, and the module that
 * runs that type defines it; read from a project file, they are only checked
 * when the step runs.
 */
export type StepParams = Record<string, unknown>;
/** One step taken on the imported model. `type` is a key of STEP_NAMES. */
export interface Step<P extends object = StepParams> {
  id: string;
  type: string;
  enabled: boolean;
  params: P;
  editor?: StepEditor;
}

/** A model file kept in the project: the imported car, an added part, a chassis. */
export interface ProjectFile {
  fileName: string;
  bytes: ArrayBuffer;
  /** A chassis built from Frame's design: what it was built for (not saved; built again after opening). */
  builtFor?: string;
}

/** How the body will be printed. */
export interface PrintSettings {
  process: string;
  material: string;
  nozzle: number;
  /** Anvil 2.0: the printer's bed, width × depth × height in mm (to check the body fits). */
  bed?: [number, number, number] | null;
  /** How the export sits: as modelled, roof down (resin), open side down on the bed (FDM). */
  place?: 'model' | 'roofdown' | 'opendown';
  /** The file: STL, or 3MF (millimetres, each piece its own object). */
  format?: 'stl' | '3mf';
}

// The chassis the body fits: its type lives with the chassis geometry.
export type { Chassis, Wheels } from './geometry/chassis.ts';

/** A project: the imported file plus the list of steps taken on it. */
export interface Project {
  /** Set once the body is kept on this device. */
  id?: string;
  name: string;
  units: Units;
  mirror: boolean;
  /** Protect the outside. */
  protect: boolean;
  print: PrintSettings;
  chassis: Chassis | null;
  /** A chassis STL shown as the ghost. */
  chassisMesh: ProjectFile | null;
  /** Added parts' files, by id. */
  parts: Record<string, ProjectFile>;
  /** How the glass is made, and the sizes typed for it (the glass itself is made when it is asked for, never stored). */
  glass: GlassChoices | null;
  variants?: Variant[];
  /** Pictures of the real car behind the body, by view (side, top, front, rear). They never change the body. */
  blueprints?: Partial<Record<BlueprintView, Blueprint>>;
  source: ProjectFile;
  steps: Step[];
  /** What the user answered and chose in the Windows panel (geometry/windowlist.ts). */
  windows?: WindowChoices | null;
  /** What the user answered and chose in the Lamps panel (geometry/lamplist.ts). */
  lamps?: LampChoices | null;
  /** The guided setup (guide.ts): where you are in it. Not part of undo. */
  guide?: GuideState;
}

export type BlueprintView = 'side' | 'top' | 'front' | 'rear';
/** A picture of the real car, shown behind the body in its view. */
export interface Blueprint {
  fileName: string;
  /** Its type: image/png, image/jpeg or image/webp. */
  type: string;
  bytes: ArrayBuffer;
  /** Its width as a share of the body's length (side, top) or width (front, rear). */
  size: number;
  /** Moved across and up the view, in mm. */
  dx: number;
  dy: number;
  /** How solid it shows, 0.1 to 1. */
  opacity: number;
  /** Turned round left to right (a side view drawn nose to the right). */
  flip: boolean;
  /** Shown see-through over the body instead of behind it. */
  over?: boolean;
  /** The body shown only as its outline from this view, over the picture. */
  outline?: boolean;
}
const BLUEPRINT_VIEWS: BlueprintView[] = ['side', 'top', 'front', 'rear'];
const BLUEPRINT_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const num = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);

/** Which way the imported file is turned, as first guessed. */
export interface OrientGuess {
  front: string;
  up: string;
  turn?: number;
  tilt?: number;
  lean?: number;
}

/** The light record Home shows for a body kept on this device. */
export interface BodyListing {
  id: string;
  name: string;
  fileName: string;
  steps: number;
  chassis: string | null;
  size: number;
  saved: number;
  opened?: number;
  thumb?: string;
  length?: number;
  /** Measured when it was last kept (mm). */
  width?: number;
  /** From its chassis and steps: wheelbase (mm), body posts, shell wall (mm). */
  wheelbase?: number | null;
  posts?: number;
  wall?: number | null;
}

/** What undo restores (see snapshot). */
interface Snapshot {
  name: string;
  units: Units;
  mirror: boolean;
  protect: boolean;
  print?: PrintSettings;
  chassis?: Chassis | null;
  glass?: GlassChoices | null;
  variants?: Variant[];
  steps: Step[];
  windows?: WindowChoices | null;
  lamps?: LampChoices | null;
}

export const FORMAT = 'slotforge-anvil-project';
// The newest project format this Anvil reads. Version 2 adds body shaping: an
// older Anvil refuses such a file instead of skipping the step and exporting
// the wrong shape. Projects without it are still written as version 1, so
// older Anvils keep opening them.
// Version 3 adds tilt, lean and mirror to Orient, which an older Anvil would
// skip without a word; version 4 adds Smooth scan; version 5 adds where a
// window's glass sits (outside, set in, set back, its own thickness);
// version 6 adds Hollow's Clean out the inside.
// Version 10 adds Raise or sink, Chop top, Cut along a line, Add or cut a shape, Tube along a line, Detail stamps, Round an edge, and the hammer's Flatten, Crease and Move.
// Version 11 is Anvil 2.0's: Make printable, the Wrap and Scan Hollows, and the settings
// only its engine knows (an Anvil 1 would skip or misread them and export the wrong shape).
// Version 12 is Anvil 2.2's: Arch extensions, Remove posts, Remove axle ends, and windows rounded by a radius.
// Version 13 adds Thicken, the Master Hollow, and windows with a rounding for each corner or a level edge for the glass.
// Version 14 adds how the car's glass is made, which an older Anvil would lose.
// Version 15 adds the lamps made in one step (glass, LEDs, lenses, paint marks) and Make room, which an older Anvil would skip.
export const VERSION = 15;
// (15 too: areas, parts and openings kept by their place, of which an older Anvil would find nothing.)
const placed = (s: Step) => (s.type !== 'raise' && !!s.params.marks) || (s.type === 'delete' && !!s.params.pieces) || (s.type === 'fill' && !!s.params.openings);
const after22 = (s: Step) => s.type === 'thicken' || (s.type === 'hollow' && s.params.method === 'master') || (s.type === 'windows' && (!!s.params.seat || (!!s.params.band && !(s.params.band as { off?: boolean }).off) || ((s.params.windows ?? []) as { rounds?: number[]; band?: boolean }[]).some((w) => w.band || w.rounds?.some((r) => r > 0))));
const anvil22 = (s: Step) =>
  s.type === 'unpost' ||
  s.type === 'unaxle' ||
  s.type === 'archflare' ||
  (s.type === 'windows' && ((s.params.windows ?? []) as { round?: number }[]).some((w) => (w.round ?? 0) > 0));
const anvil2 = (s: Step) => {
  const p = s.params as Record<string, unknown>;
  return (
    s.type === 'printable' ||
    (s.type === 'hollow' && (p.method === 'field' || p.method === 'scan')) ||
    (s.type === 'symmetrize' && p.keep === 'average') ||
    (s.type === 'stretch' && (p.where != null || p.widen != null)) ||
    (s.type === 'slice' && (p.joint === 'lap' || p.joint === 'pins')) ||
    (s.type === 'delete' && p.patch === 'curve') ||
    (s.type === 'fill' && p.density != null) ||
    (s.type === 'repair' && (p.slivers === true || p.stitch === true)) ||
    (s.type === 'floor' && (p.atRear != null || p.lip != null || p.openTo != null)) ||
    (s.type === 'panellines' && p.profile != null) ||
    ((s.type === 'text' || s.type === 'stamp') && (p.edges === 'chamfer' || p.edges === 'round')) ||
    (s.type === 'addshape' && p.kind === 'rbox')
  );
};
const newHammer = (s: Step) => s.type === 'hammer' && ((s.params.blows ?? []) as { kind?: string }[]).some((b) => !['in', 'out', 'planish'].includes(b.kind!));
const glassUsed = (s: Step) => s.type === 'windows' && ((s.params.windows ?? []) as { glass?: string; depth: number; thick: number }[]).some((w) => (w.glass && w.glass !== 'inside') || w.depth > 0 || w.thick > 0);
export const fileVersion = (p: Pick<Project, 'steps'> & { glass?: GlassChoices | null; lamps?: LampChoices | null }) =>
  p.lamps || p.steps.some((s) => s.type === 'lamps' || s.type === 'makeroom') || p.steps.some(placed) ? 15 : p.glass ? 14 : p.steps.some(after22) ? 13 : p.steps.some(anvil22)
    ? 12
    : p.steps.some(anvil2)
    ? 11
    : p.steps.some((s) => s.type === 'raise' || s.type === 'chop' || s.type === 'linecut' || s.type === 'addshape' || s.type === 'tube' || s.type === 'stamp' || s.type === 'round' || newHammer(s))
    ? 10
    : p.steps.some((s) => s.type === 'mounts' && ((s.params.tabs ?? []) as { kind?: string }[]).some((t) => t.kind === 'afx'))
    ? 9
    : p.steps.some((s) => s.type === 'scale' && s.params.along)
    ? 8
    : p.steps.some((s) => s.type === 'tape')
    ? 7
    : p.steps.some((s) => s.type === 'hollow' && s.params.clean)
    ? 6
    : p.steps.some(glassUsed)
    ? 5
    : p.steps.some((s) => s.type === 'scansmooth')
    ? 4
    : p.steps.some((s) => s.type === 'orient' && (s.params.tilt || s.params.lean || s.params.mirror))
      ? 3
      : p.steps.some((s) => s.type === 'bodyshape')
        ? 2
        : 1;

let counter = 0;
export const newId = () => `s${Date.now().toString(36)}${(counter++).toString(36)}`;

export function newProject(fileName: string, bytes: ArrayBuffer, guess: OrientGuess): Project {
  return {
    name: fileName.replace(/\.stl$/i, '') || 'New body',
    units: 'mm',
    mirror: true,
    protect: true, // Protect the outside
    print: { ...DEFAULT_PRINT },
    chassis: null,
    chassisMesh: null, // { fileName, bytes }: a chassis STL shown as the ghost
    parts: {}, // added parts' files: { [id]: { fileName, bytes } }
    glass: null, // the Glass panel's choices (the glass itself is made on request, never stored)
    source: { fileName, bytes },
    steps: [{ id: newId(), type: 'orient', enabled: true, params: { front: guess.front, up: guess.up, turn: guess.turn ?? 0, tilt: guess.tilt ?? 0, lean: guess.lean ?? 0 } }],
  };
}

// How the body will be printed: sets default walls and the weight estimate.
export const DEFAULT_PRINT: PrintSettings = { process: 'resin', material: 'resin', nozzle: 0.4 };
export const MATERIALS: Record<string, { name: string; density: number; process: string }> = {
  resin: { name: 'Resin (standard)', density: 1.15, process: 'resin' },
  tough: { name: 'Resin (tough / ABS-like)', density: 1.12, process: 'resin' },
  pla: { name: 'PLA', density: 1.24, process: 'fdm' },
  petg: { name: 'PETG', density: 1.27, process: 'fdm' },
  abs: { name: 'ABS / ASA', density: 1.05, process: 'fdm' },
};
export const PRINT_WALLS: Record<string, { wall: number; top: number; min: number }> = {
  resin: { wall: 1.0, top: 0.7, min: 0.6 },
  fdm: { wall: 1.2, top: 0.8, min: 0.8 },
};

export const STEP_NAMES: Record<string, string> = {
  raise: 'Raise or sink',
  chop: 'Chop top',
  linecut: 'Cut along a line',
  addshape: 'Add or cut a shape',
  tube: 'Tube along a line',
  stamp: 'Detail stamp',
  round: 'Round an edge',
  bodyshape: 'Body shaping',
  orient: 'Orient',
  scale: 'Scale',
  slice: 'Slice',
  cutoff: 'Cut off',
  delete: 'Delete selection',
  floor: 'Floor line',
  hollow: 'Hollow',
  hammer: 'Hammer',
  stretch: 'Stretch',
  arches: 'Wheel arches',
  guidecut: 'Guide room',
  makeroom: 'Make room',
  posts: 'Posts',
  mounts: 'Tabs',
  unpost: 'Remove posts',
  unaxle: 'Remove axle ends',
  thicken: 'Thicken',
  archflare: 'Arch extensions',
  windows: 'Windows',
  smooth: 'Smooth',
  addpart: 'Add part',
  tape: 'Masking tape',
  repair: 'Light fix',
  fill: 'Close openings',
  solid: 'Make solid',
  rebuild: 'Rebuild',
  printable: 'Make printable',
  symmetrize: 'Symmetrize',
  panellines: 'Panel lines',
  text: 'Text',
  interior: 'Interior',
  lamps: 'Lamps',
  reduce: 'Reduce',
  scansmooth: 'Smooth scan',
};

// ------------------------------------------------------------ units

/** digits: decimals in mm. An inch is 25 times as long, so it gets two more, or 0.4 mm would read 0.0 in. */
export function fmtLen(mm: number, units: Units, digits?: number) {
  if (!Number.isFinite(mm)) return '–';
  if (units === 'in') return `${(mm / 25.4).toFixed(Math.min(3, (digits ?? 1) + 2))} in`;
  return `${mm.toFixed(digits ?? (Math.abs(mm) >= 100 ? 1 : 2))} mm`;
}
/** A round size in a sentence, such as "about 0.3 mm": as short as it is meant. */
export const shortLen = (mm: number, units: Units) => (units === 'in' ? `${Number((mm / 25.4).toPrecision(2))} in` : `${Math.round(mm * 100) / 100} mm`);
/** A piece of surface. */
export const fmtArea = (mm2: number, units: Units) => (units === 'in' ? `${Number((mm2 / 645.16).toPrecision(2))} in²` : `${mm2 < 10 ? Math.round(mm2 * 10) / 10 : Math.round(mm2)} mm²`);
export const toUnits = (mm: number, units: Units) => (units === 'in' ? mm / 25.4 : mm);
export const fromUnits = (v: number, units: Units) => (units === 'in' ? v * 25.4 : v);

// ------------------------------------------------------------ undo / redo

/** Undo and redo over snapshots (see snapshot). */
export interface History<T = string> {
  push(state: T): void;
  undo(current: T): T | null;
  redo(current: T): T | null;
  clear(): void;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}
export function createHistory<T = string>(limit = 60): History<T> {
  const past: T[] = [],
    future: T[] = [];
  return {
    push(state) {
      past.push(state);
      if (past.length > limit) past.shift();
      future.length = 0;
    },
    undo(current) {
      if (!past.length) return null;
      future.push(current);
      return past.pop()!;
    },
    redo(current) {
      if (!future.length) return null;
      past.push(current);
      return future.pop()!;
    },
    clear() {
      past.length = future.length = 0;
    },
    get canUndo() {
      return past.length > 0;
    },
    get canRedo() {
      return future.length > 0;
    },
  };
}

// What undo restores: everything except the imported file.
export const snapshot = (p: Project) =>
  JSON.stringify({ name: p.name, units: p.units, mirror: p.mirror, protect: p.protect !== false, print: p.print, chassis: p.chassis ?? null, glass: p.glass ?? null, lamps: p.lamps ?? null, variants: p.variants ?? [], steps: p.steps, windows: p.windows ?? null });
export function restore(project: Project, snap: string): Project {
  const s: Snapshot = JSON.parse(snap);
  return { ...project, name: s.name, units: s.units, mirror: s.mirror, protect: s.protect !== false, print: s.print ?? { ...DEFAULT_PRINT }, chassis: s.chassis ?? null, glass: s.glass ?? null, lamps: s.lamps ?? null, variants: s.variants ?? [], steps: s.steps, windows: s.windows ?? null };
}

// ------------------------------------------------------------ project files

/**
 * What an older Anvil made and no Anvil makes any more is left out: lamps as they were (LED light steps, windows
 * marked as a lamp: Lamps makes them now). Of the Lamps step of today what is damaged is left out.
 * A Stretch of Anvil 1 says neither where the length goes nor what gets wider: it went evenly, and over the whole
 * width. Now it says so: the car keeps the size it was saved with, and what comes after it still lies in its place.
 */
export function withoutOldLamps(steps: Step[]): Step[] {
  return steps.flatMap((s) => {
    if (s?.type === 'lights') return [];
    if (s?.type === 'stretch' && s.params?.where == null && s.params?.widen == null) return [{ ...s, params: { ...s.params, ...(s.params?.axis === 'y' ? { widen: 'whole' } : { where: 'even' }) } }];
    if (s?.type === 'lamps') {
      const params = cleanLampsStep(s.params);
      return params ? [{ ...s, params: params as unknown as StepParams }] : [];
    }
    const windows = s?.type === 'windows' && Array.isArray(s.params?.windows) ? (s.params.windows as { lens?: unknown }[]) : null;
    if (!windows?.some((w) => w?.lens)) return [s];
    const left = windows.filter((w) => !w?.lens);
    return left.length ? [{ ...s, params: { ...s.params, windows: left } }] : [];
  });
}

function toBase64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(s);
}
function fromBase64(text: string) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// The files the steps need. (A chassis that Make room was made for stays in memory for Undo, and is saved only while that step is there.)
const filesOf = (p: Project) => Object.fromEntries(Object.entries(p.parts ?? {}).filter(([id]) => !id.startsWith(roomFile('')) || p.steps.some((s) => s.type === 'makeroom' && roomFile((s.params.file as { id?: string } | undefined)?.id ?? '') === id)));
export function encodeProjectFile(p: Project) {
  return JSON.stringify({
    format: FORMAT,
    version: fileVersion(p),
    name: p.name,
    units: p.units,
    mirror: p.mirror,
    protect: p.protect !== false,
    print: p.print,
    chassis: p.chassis ?? null,
    glass: p.glass ?? null,
    variants: p.variants ?? [],
    blueprints: Object.fromEntries(Object.entries(p.blueprints ?? {}).map(([v, b]) => [v, { ...b, bytes: undefined, data: toBase64(new Uint8Array(b!.bytes)) }])),
    parts: Object.fromEntries(Object.entries(filesOf(p)).map(([id, f]) => [id, { fileName: f.fileName, stl: toBase64(new Uint8Array(f.bytes)) }])),
    chassisMesh: p.chassisMesh ? { fileName: p.chassisMesh.fileName, stl: toBase64(new Uint8Array(p.chassisMesh.bytes)) } : null,
    source: { fileName: p.source.fileName, stl: toBase64(new Uint8Array(p.source.bytes)) },
    steps: p.steps,
    windows: p.windows ?? null,
    lamps: p.lamps ?? null,
    guide: p.guide,
  });
}

export function decodeProjectFile(text: string): Project {
  // untrusted: a project file from disk, checked below as far as Anvil checks
  // it (the steps' settings are checked when they run).
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw Error('This is not an Anvil project file.');
  }
  if (data?.format !== FORMAT) throw Error('This is not an Anvil project file.');
  if (!(data.version <= VERSION)) throw Error('This project was made by a newer Anvil. Update Anvil to open it.');
  if (!Array.isArray(data.steps) || typeof data.source?.stl !== 'string')
    throw Error('This project file is damaged.');
  return {
    name: String(data.name || 'Body'),
    units: data.units === 'in' ? 'in' : 'mm',
    mirror: data.mirror !== false,
    protect: data.protect !== false,
    print: { ...DEFAULT_PRINT, ...(data.print ?? {}) },
    chassis: data.chassis ?? null,
    glass: cleanGlass(data.glass),
    variants: Array.isArray(data.variants) ? data.variants : [],
    blueprints: Object.fromEntries(
      Object.entries(data.blueprints ?? {})
        .filter(([v, b]: [string, any]) => BLUEPRINT_VIEWS.includes(v as BlueprintView) && typeof b?.data === 'string' && BLUEPRINT_TYPES.includes(b.type))
        .map(([v, b]: [string, any]) => [v, { fileName: String(b.fileName || 'blueprint'), type: b.type, bytes: fromBase64(b.data).buffer, size: num(b.size, 0.2, 5, 1), dx: num(b.dx, -1000, 1000, 0), dy: num(b.dy, -1000, 1000, 0), opacity: num(b.opacity, 0.1, 1, 0.6), flip: b.flip === true, over: b.over === true, outline: b.outline === true }]),
    ),
    parts: Object.fromEntries(Object.entries(data.parts ?? {}).map(([id, f]: [string, any]) => [id, { fileName: String(f.fileName || 'part.stl'), bytes: fromBase64(f.stl).buffer }])),
    chassisMesh: data.chassisMesh?.stl ? { fileName: String(data.chassisMesh.fileName || 'chassis.stl'), bytes: fromBase64(data.chassisMesh.stl).buffer } : null,
    source: { fileName: String(data.source.fileName || 'model.stl'), bytes: fromBase64(data.source.stl).buffer },
    steps: withoutOldLamps(data.steps),
    windows: cleanChoices(data.windows),
    lamps: cleanLampChoices(data.lamps),
    guide: cleanGuide(data.guide),
  };
}

// ------------------------------------------------------------ autosave (this device)
// Every body you work on is kept here under its own id: the whole project in
// "bodies", and a light record (name, picture, facts) in "list" for Home.
// They have a database of their own. The library shares "slotforge-anvil"
// (store "projects", key "library"), which before Home also held the one last
// body under "current": that body moves over once, and that store and the
// library's key are never touched here.

const DB = 'slotforge-anvil-bodies',
  BODIES = 'bodies',
  LIST = 'list';
export const bodyId = () => `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const record = (p: Project) => ({ name: p.name, units: p.units, mirror: p.mirror, protect: p.protect !== false, print: p.print, chassis: p.chassis ?? null, chassisMesh: p.chassisMesh ?? null, glass: p.glass ?? null, lamps: p.lamps ?? null, variants: p.variants ?? [], blueprints: p.blueprints ?? {}, parts: filesOf(p), source: p.source, steps: p.steps, windows: p.windows ?? null, guide: p.guide });
const sizeOf = (p: Project) => (p.source?.bytes?.byteLength ?? 0) + Object.values(p.parts ?? {}).reduce((n, f) => n + (f.bytes?.byteLength ?? 0), 0) + (p.chassisMesh?.bytes?.byteLength ?? 0);
// The light record Home shows.
export function listing(id: string, p: Project, extra: Partial<BodyListing> = {}): BodyListing {
  return {
    id,
    name: p.name || 'Body',
    fileName: p.source?.fileName ?? '',
    steps: p.steps.length,
    chassis: p.chassis?.name ?? null,
    wheelbase: p.chassis?.wheelbase ?? null,
    posts: p.steps.filter((s) => s.enabled && s.type === 'posts').reduce((n, s) => n + (((s.params as { posts?: unknown[] }).posts ?? []).length), 0),
    wall: (p.steps.find((s) => s.enabled && s.type === 'hollow')?.params as { wall?: number } | undefined)?.wall ?? null,
    size: sizeOf(p),
    saved: Date.now(),
    ...extra,
  };
}
function openDB() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(BODIES);
      req.result.createObjectStore(LIST);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
// The last body from before Home, read from the shared database the way the
// library opens it (same version, same store), then its key alone removed.
function oldStore<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T | undefined>((resolve, reject) => {
    const req = indexedDB.open('slotforge-anvil', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('projects');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('projects', mode);
      const r = fn(tx.objectStore('projects'));
      tx.oncomplete = () => (db.close(), resolve(r?.result));
      tx.onerror = tx.onabort = () => (db.close(), reject(tx.error));
    };
  });
}
let moved: Promise<void> | null = null;
function moveOld() {
  moved ??= (async () => {
    // untrusted: whatever an older Anvil kept on this device, checked below.
    const old: any = await oldStore('readonly', (s) => s.get('current'));
    if (!old?.source?.bytes || !Array.isArray(old.steps)) return;
    const id = bodyId();
    await run([BODIES, LIST], 'readwrite', (tx) => {
      tx.objectStore(BODIES).put(record(old), id);
      tx.objectStore(LIST).put({ ...listing(id, old), saved: old.saved ?? Date.now(), opened: old.saved ?? Date.now() }, id);
    });
    await oldStore('readwrite', (s) => s.delete('current'));
  })().catch(() => {});
  return moved;
}
async function run<T = undefined>(stores: string[], mode: IDBTransactionMode, fn: (tx: IDBTransaction) => IDBRequest<T> | void) {
  const db = await openDB();
  return new Promise<T | undefined>((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    const req = fn(tx);
    tx.oncomplete = () => {
      db.close();
      resolve(req?.result);
    };
    tx.onerror = tx.onabort = () => {
      db.close();
      reject(tx.error);
    };
  });
}
// Keep a body (p.id must be set). extra: { thumb } and the like, kept in its
// listing; unchanged: true keeps the time it was last changed.
export async function saveLocal(p: Project, { unchanged = false, ...extra }: { unchanged?: boolean } & Partial<BodyListing> = {}) {
  const old: Partial<BodyListing> = (await run<BodyListing>([LIST], 'readonly', (tx) => tx.objectStore(LIST).get(p.id!))) ?? {};
  const saved = unchanged && old.saved ? old.saved : Date.now();
  return run([BODIES, LIST], 'readwrite', (tx) => {
    tx.objectStore(BODIES).put(record(p), p.id!);
    tx.objectStore(LIST).put({ ...old, ...listing(p.id!, p), saved, opened: old.opened ?? Date.now(), ...extra }, p.id!);
  });
}
// Every kept body, last changed first (light records, no model files).
export async function listLocal(): Promise<BodyListing[]> {
  await moveOld();
  const l = await run<BodyListing[]>([LIST], 'readonly', (tx) => tx.objectStore(LIST).getAll());
  return (l ?? []).sort((a, b) => b.saved - a.saved);
}
export async function loadLocal(id: string): Promise<Project | null> {
  // untrusted: what is kept on this device may be from any Anvil, checked below.
  const p: any = await run([BODIES], 'readonly', (tx) => tx.objectStore(BODIES).get(id));
  return p?.source?.bytes && Array.isArray(p.steps) ? { ...p, id, steps: withoutOldLamps(p.steps), windows: cleanChoices(p.windows), lamps: cleanLampChoices(p.lamps), guide: cleanGuide(p.guide) } : null;
}
export const touchLocal = (id: string) =>
  run([LIST], 'readwrite', (tx) => {
    const s = tx.objectStore(LIST), g = s.get(id);
    g.onsuccess = () => g.result && s.put({ ...g.result, opened: Date.now() }, id);
  });
export const removeLocal = (id: string) =>
  run([BODIES, LIST], 'readwrite', (tx) => {
    tx.objectStore(BODIES).delete(id);
    tx.objectStore(LIST).delete(id);
  });
