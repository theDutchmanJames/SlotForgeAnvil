// The Glass panel's data: what the engine's glass queries are asked and answer (engine/src/glasscar.cpp
// and beside it), the sizes, the user's choices, and which window gets which kind of glass. Nothing is
// measured or made here: that is the engine's.
// Car frame, mm: x along (front low), y across (left is y < 0), z up.
import { glassFor, windowOutlines, windowState } from './windows.ts';
import type { WindowsParams } from './windows.ts';
import type { StepWindow } from './windowlist.ts';
import type { Mesh, Vec2, Vec3 } from './types.ts';

// ------------------------------------------------------------ words of the data

/** How the user makes glass. */
export type CarWay = 'buck' | 'flat' | 'print';
/** How one window's glass is made: with the cabin's, on a buck of its own, from flat sheet, printed, or not at all. */
export type GlassWay = 'cabin' | 'buck' | 'flat' | 'print' | 'none';
export type MadeWay = Exclude<GlassWay, 'none'>;
export const MADE_WAYS: readonly MadeWay[] = ['cabin', 'buck', 'flat', 'print'];
/** Where the glass sits, from the Windows step. */
export type GlassSits = 'inside' | 'flush' | 'top' | 'setin';
export type PrintIn = 'resin' | 'fdm';
/** One opening: its window's id and side, `screen:C`. */
export type GlassKey = string;
/** What is made: `cabin`, or a way and an opening, `flat:side1-:L`. */
export type GlassPiece = string;
export const pieceOf = (way: MadeWay, key: GlassKey): GlassPiece => (way === 'cabin' ? 'cabin' : `${way}:${key}`);
/** (Split at the first colon: the key has one of its own.) */
export function readPiece(piece: GlassPiece): { way: MadeWay; key: GlassKey } {
  const at = piece.indexOf(':');
  return at < 0 ? { way: piece as MadeWay, key: '' } : { way: piece.slice(0, at) as MadeWay, key: piece.slice(at + 1) };
}
export const idOf = (key: GlassKey) => key.slice(0, key.lastIndexOf(':'));
export const sideOf = (key: GlassKey) => key.slice(key.lastIndexOf(':') + 1) as 'L' | 'R' | 'C';

// ------------------------------------------------------------ sizes

/** Every size, mm (draft: degrees, forwardShare: a share). */
export interface GlassSizes {
  sheet: number;
  /** Room between the glass and the wall: formed, flat, printed. */
  room: number;
  gapFlat: number;
  gapPrint: number;
  glueCabin: number;
  glueOne: number;
  glueWarn: number;
  forward: number;
  forwardShare: number;
  flatLimit: number;
  skirt: number;
  draft: number;
  plate: number;
  border: number;
  airTop: number;
  airBelow: number;
  airGroove: number;
  thick: number;
  least: number;
  apart: number;
  pillarWarn: number;
  template: number;
  play: number;
  /** Between two bucks on one sheet; 0: Anvil's own. */
  space: number;
}
const AT32: GlassSizes = {
  sheet: 0.5, room: 0.1, gapFlat: 0.15, gapPrint: 0.2, glueCabin: 3, glueOne: 1.5, glueWarn: 1, forward: 0.2, forwardShare: 0.9, flatLimit: 0.25,
  skirt: 6, draft: 5, plate: 3, border: 4, airTop: 1, airBelow: 2.5, airGroove: 0.8, thick: 0.8, least: 0.4, apart: 0.3, pillarWarn: 1.5, template: 1.2, play: 0.2, space: 0,
};
const AT24: Partial<GlassSizes> = { gapFlat: 0.2, gapPrint: 0.25, glueCabin: 4, glueOne: 2, flatLimit: 0.3, skirt: 8, border: 5, thick: 1, apart: 0.4, pillarWarn: 2 };
/** The starting values: scale 32 or 24, and what the glass or templates are printed in. */
export function glassSizes(scale: 24 | 32, print: PrintIn): GlassSizes {
  const z = { ...AT32, ...(scale === 24 ? AT24 : {}) };
  // (glass is thinner where the wall leans: thick enough to stay printable there)
  return print === 'fdm' ? { ...z, thick: 1, least: 0.8, pillarWarn: z.pillarWarn + 0.5 } : z;
}
/** How far the sheet's edge may be pressed in on its way in. */
export const mayBend = (sheet: number) => (sheet <= 0.5 ? 0.9 : 0.5);
/** 1:24 or 1:32: what the last Scale step made it, else by its length. */
export function glassScale(steps: readonly { type: string; enabled: boolean; params: object }[], length: number): 24 | 32 {
  const last = [...steps].reverse().find((s) => s.enabled && s.type === 'scale')?.params as { to?: unknown } | undefined;
  const to = Number(last?.to);
  return to === 24 || to === 32 ? to : length > 160 ? 24 : 32;
}
/** The least room to the wall: closer, the glass runs into it. */
export const ROOM = 0.05;
// What each size may be, for what is typed and what is read from a file.
const RANGE: Record<keyof GlassSizes, [number, number]> = {
  sheet: [0.1, 3], room: [ROOM, 3], gapFlat: [ROOM, 3], gapPrint: [ROOM, 3], glueCabin: [0.3, 20], glueOne: [0.3, 20], glueWarn: [0, 10], forward: [0, 5], forwardShare: [0, 1.01], flatLimit: [0.01, 5],
  skirt: [0, 60], draft: [0, 45], plate: [0.4, 30], border: [0, 50], airTop: [0, 10], airBelow: [0, 10], airGroove: [0, 10], thick: [0.2, 10], least: [0.05, 5], apart: [0, 10], pillarWarn: [0, 20], template: [0.4, 10], play: [0, 3], space: [0, 100],
};
export const sizeRange = (name: keyof GlassSizes) => RANGE[name];
export const SIZE_NAMES = Object.keys(RANGE) as (keyof GlassSizes)[];
/** A size as it may be used, or null when it is none. */
export function sizeIn(name: keyof GlassSizes, v: unknown): number | null {
  const [lo, hi] = RANGE[name];
  return typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v * 1000) / 1000 : null;
}
// raw: untrusted (a file, the library).
export function cleanSizes(raw: any): Partial<GlassSizes> {
  const out: Partial<GlassSizes> = {};
  if (raw && typeof raw === 'object')
    for (const k of SIZE_NAMES) {
      const v = sizeIn(k, raw[k]);
      if (v != null) out[k] = v;
    }
  return out;
}

// ------------------------------------------------------------ the user's choices

export interface GlassCut {
  /** Heights in the car. */
  front?: number;
  rear?: number;
  /** Measured from the nose. */
  from?: number;
  to?: number;
}
export type Templates = 'both' | 'print' | 'paper';
/** What the user chose for this car, kept in the project. The glass itself is never stored. */
export interface GlassChoices {
  /** This car's; none: the one the app remembers. */
  way?: CarWay;
  /** With a buck: one for the cabin (none), or one per window. */
  per?: 'cabin' | 'window';
  /** No glass on this car. */
  off?: true;
  /** By window id, or by opening with Only this side. */
  windows?: Record<string, GlassWay>;
  /** Only what was typed. */
  sizes?: Partial<GlassSizes>;
  cut?: GlassCut;
  templates?: Templates;
  /** Bucks apart instead of on one plate. */
  loose?: true;
  /** "Keep one" was the answer to the offer of a buck per window. */
  kept?: true;
  /** "Leave it" was the answer to the offer of a level edge. */
  uneven?: true;
  /** The last answer to "how did it fit": kept here so Undo takes it back; the app remembers it itself. */
  fit?: { name: string; room: number };
}
const oneOf = <T extends string>(v: unknown, list: readonly T[]) => (list.includes(v as T) ? (v as T) : undefined);
const CAR_WAYS: readonly CarWay[] = ['buck', 'flat', 'print'];
// raw: untrusted, read from a file.
export function cleanGlass(raw: any): GlassChoices | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: GlassChoices = {}, way = oneOf(raw.way, CAR_WAYS), per = oneOf(raw.per, ['cabin', 'window'] as const), templates = oneOf(raw.templates, ['both', 'print', 'paper'] as const);
  if (way) out.way = way;
  if (per) out.per = per;
  if (raw.off === true) out.off = true;
  if (raw.kept === true) out.kept = true;
  if (raw.uneven === true) out.uneven = true;
  if (raw.loose === true) out.loose = true;
  if (templates) out.templates = templates;
  if (raw.windows && typeof raw.windows === 'object') {
    const all = Object.entries(raw.windows).flatMap(([id, w]) => (oneOf(w, [...MADE_WAYS, 'none'] as const) && id !== '__proto__' ? [[id, w as GlassWay] as const] : []));
    if (all.length) out.windows = Object.fromEntries(all);
  }
  if (typeof raw.fit?.name === 'string' && typeof raw.fit.room === 'number' && raw.fit.room >= ROOM && raw.fit.room <= 3) out.fit = { name: raw.fit.name.slice(0, 60), room: raw.fit.room };
  const sizes = cleanSizes(raw.sizes);
  if (Object.keys(sizes).length) out.sizes = sizes;
  const cut = Object.fromEntries((['front', 'rear', 'from', 'to'] as const).flatMap((k) => (typeof raw.cut?.[k] === 'number' && Math.abs(raw.cut[k]) < 2000 ? [[k, raw.cut[k]]] : []))) as GlassCut;
  if (Object.keys(cut).length) out.cut = cut;
  return Object.keys(out).length ? out : null;
}

/** What the app remembers from car to car. room: by sheet or print (roomName). */
export interface GlassMemory {
  way: CarWay | null;
  sheet: string;
  former: Vec2 | null;
  room: Record<string, number>;
  /** The names of those rooms that did fit. */
  tried: string[];
  templates: Templates;
  print: PrintIn | null;
}
export const SHEETS = [0.25, 0.5, 0.75];
export const sheetName = (mm: number) => `PETG ${mm}`;
export const sheetOf = (name: string) => sizeIn('sheet', Number(/([\d.]+)$/.exec(name)?.[1])) ?? 0.5;
// raw: untrusted, read from the app's own storage.
export function cleanMemory(raw: any): GlassMemory {
  const r = raw && typeof raw === 'object' ? raw : {}, f = r.former;
  const good = (v: unknown) => typeof v === 'number' && v >= 20 && v <= 2000;
  return {
    way: oneOf(r.way, CAR_WAYS) ?? null,
    sheet: typeof r.sheet === 'string' ? sheetName(sheetOf(r.sheet)) : 'PETG 0.5',
    former: Array.isArray(f) && good(f[0]) && good(f[1]) ? [f[0], f[1]] : null,
    room: Object.fromEntries(Object.entries(r.room ?? {}).filter(([k, v]) => k !== '__proto__' && typeof v === 'number' && v >= ROOM && v <= 3)) as Record<string, number>,
    tried: Array.isArray(r.tried) ? r.tried.filter((n: unknown) => typeof n === 'string').slice(0, 50) : [],
    templates: oneOf(r.templates, ['both', 'print', 'paper'] as const) ?? 'both',
    print: oneOf(r.print, ['resin', 'fdm'] as const) ?? null,
  };
}
/** Which size "Too tight" and "Too loose" change, and the name it is remembered under. */
export function roomFor(way: CarWay, sheet: number, print: PrintIn): { size: 'room' | 'gapFlat' | 'gapPrint'; name: string } {
  if (way === 'print') return { size: 'gapPrint', name: `print ${print}` };
  return way === 'flat' ? { size: 'gapFlat', name: `flat ${sheetName(sheet)}` } : { size: 'room', name: sheetName(sheet) };
}
/** All sizes in use: Anvil's own, then what was learned for this sheet, then what was typed for this car. */
export function sizesNow(scale: 24 | 32, c: GlassChoices, m: GlassMemory, print: PrintIn): GlassSizes {
  const z = glassSizes(scale, print), sheet = c.sizes?.sheet ?? sheetOf(m.sheet);
  for (const way of CAR_WAYS) {
    const r = roomFor(way, sheet, print), v = m.room[r.name];
    if (v != null) z[r.size] = v;
  }
  return { ...z, sheet, ...c.sizes };
}

/** A saved set of the user's own (library-db.ts). */
export interface GlassSetData {
  sizes: Partial<GlassSizes>;
  sheet: string;
  former: Vec2 | null;
  way: CarWay | null;
  per: 'cabin' | 'window';
}
// raw: untrusted, from the library.
export function readGlassSet(raw: any): GlassSetData | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = cleanMemory(raw);
  return { sizes: cleanSizes(raw.sizes), sheet: m.sheet, former: m.former, way: m.way, per: raw.per === 'window' ? 'window' : 'cabin' };
}

// ------------------------------------------------------------ the openings

/** One opening as the engine is told of it (glasscar). */
export interface GlassOpening {
  key: GlassKey;
  id: string;
  /** The same window on the other side. */
  pair: GlassKey | null;
  role: string;
  name: string;
  /** Cut into what is printed. */
  label: string;
  kind: GlassSits;
  thick: number;
  setback: number;
  overlap: number;
  points: Vec3[];
  normal: Vec3;
  /** Spots on the glass the model had (glasscurve). */
  curve: Vec3[];
}
const mean = (l: readonly Vec3[], k: number) => l.reduce((s, p) => s + p[k]!, 0) / l.length;
/** The open windows of the Windows step, each side for itself, and the open lamps' outlines. */
export function glassOpenings(step: WindowsParams | null | undefined): { openings: GlassOpening[]; lamps: Vec3[][] } {
  const open = ((step?.windows ?? []) as StepWindow[]).filter((w) => windowState(w) === 'open');
  const openings = windowOutlines(open.filter((w) => !w.lens), 0.4).map((o): GlassOpening => {
    const w = o.window as StepWindow, y = mean(o.points, 1), g = glassFor(w, step ?? {}), side = Math.abs(y) < 1 ? 'C' : y < 0 ? 'L' : 'R';
    return { key: `${w.id}:${side}`, id: w.id, pair: w.mirror && side !== 'C' ? `${w.id}:${side === 'L' ? 'R' : 'L'}` : null, role: w.role ?? 'other', name: w.name, label: '', kind: g.kind, thick: g.thick, setback: g.depth, overlap: g.overlap, points: o.points, normal: o.normal, curve: [] };
  });
  // (A window over the middle that is mirrored all the same is one window.)
  const seen = new Set<string>(), all = openings.filter((o) => !seen.has(o.key) && seen.add(o.key));
  const n: Record<string, number> = {}, next = (l: string) => `${l}${(n[l] = (n[l] ?? 0) + 1)}`;
  for (const o of [...all].sort((a, b) => mean(a.points, 0) - mean(b.points, 0))) {
    const side = sideOf(o.key), first = (l: string) => (all.some((x) => x.label === l) ? next('W') : l);
    o.label = o.role === 'windscreen' ? first('FRONT') : o.role === 'rear' ? first('REAR') : side !== 'C' ? next(side) : o.role === 'roof' ? first('TOP') : next('W');
  }
  return { openings: all, lamps: windowOutlines(open.filter((w) => w.lens), 0.4).map((o) => o.points) };
}

/** One row of the panel: a window, on one side or both. */
export interface GlassRow {
  id: string;
  name: string;
  keys: GlassKey[];
}
const many = (name: string) => (/window$/i.test(name) ? `${name}s` : name);
export function glassRows(openings: readonly GlassOpening[]): GlassRow[] {
  const rows = new Map<string, GlassRow>();
  for (const o of openings) {
    const r = rows.get(o.id);
    if (r) r.keys.push(o.key), (r.name = many(o.name));
    else rows.set(o.id, { id: o.id, name: o.name, keys: [o.key] });
  }
  return [...rows.values()];
}

// ------------------------------------------------------------ which window gets which glass

export interface Planned {
  /** ask: flat sheet does not follow this window, and the user has not said what else. */
  way: GlassWay | 'ask';
  /** It sits on the outside, so the car's own way does not do. */
  forced?: true;
}
export type GlassPlan = Record<GlassKey, Planned>;
/** What a window gets when nothing was said about it. */
export const usualWay = (way: CarWay, c: GlassChoices): MadeWay => (way !== 'buck' ? way : c.per === 'window' ? 'buck' : 'cabin');
export function glassPlan(openings: readonly GlassOpening[], c: GlassChoices, way: CarWay, facts: GlassFacts | null): GlassPlan {
  const out: GlassPlan = {};
  for (const o of openings) {
    const said = c.windows?.[o.key] ?? c.windows?.[o.id], want = said ?? usualWay(way, c);
    if (o.kind !== 'inside' && (want === 'cabin' || want === 'flat')) out[o.key] = { way: way === 'print' ? 'print' : 'buck', forced: true };
    else out[o.key] = { way: want === 'flat' && facts?.windows.find((f) => f.key === o.key)?.why.flat === 'curved' ? 'ask' : want };
  }
  return out;
}
export const keysOf = (plan: GlassPlan, way: GlassWay | 'ask') => Object.keys(plan).filter((k) => plan[k]!.way === way);
/** The answer for a window kept: for both its sides, or for one. No answer when it is what the car gives anyway. */
export function setWindowWay(c: GlassChoices, key: GlassKey, way: GlassWay, oneSide: boolean): GlassChoices {
  const windows = { ...c.windows }, id = idOf(key);
  if (oneSide) windows[key] = way;
  else {
    for (const s of ['L', 'R', 'C']) delete windows[`${id}:${s}`];
    windows[id] = way;
  }
  return withWindows(c, windows);
}
export const withWindows = (c: GlassChoices, windows: Record<string, GlassWay>): GlassChoices => {
  const { windows: _, ...rest } = c;
  return Object.keys(windows).length ? { ...rest, windows } : rest;
};
/** Are left and right of a window said apart? */
export const sidesApart = (c: GlassChoices, id: string) => ['L', 'R'].some((s) => c.windows?.[`${id}:${s}`] != null);

/** A buck per window is offered when the side glass of the cabin's sits this deep, and a buck of its own brings it this much nearer. */
export const OFFER = { deep: 1, better: 0.5 };
export function offerPerWindow(openings: readonly GlassOpening[], plan: GlassPlan, c: GlassChoices, cabin: GlassCabin, facts: GlassFacts): { to: number; keys: GlassKey[] } | null {
  if (c.kept || c.per === 'window') return null;
  const deep = cabin.windows.flatMap((w) => {
    const o = openings.find((x) => x.key === w.key), own = facts.windows.find((f) => f.key === w.key)?.depth.buck;
    return o && sideOf(o.key) !== 'C' && plan[w.key]?.way === 'cabin' && own != null && w.depth.median > OFFER.deep && w.depth.median - own >= OFFER.better ? [{ key: w.key, own }] : [];
  });
  return deep.length ? { to: Math.max(...deep.map((d) => d.own)), keys: deep.map((d) => d.key) } : null;
}

// ------------------------------------------------------------ the engine's questions and answers (BRIEF of step 8, section 1)

/** What was not made says why, as a code. */
export type WhyCode = 'solid' | 'no-hole' | 'not-closed' | 'no-room' | 'too-long' | 'no-windows' | 'kind' | 'curved' | 'thin';
export interface Why {
  code: WhyCode | string;
  /** curved: how far off, and where. */
  off?: number;
  lines?: Vec3[][];
}
export type WarningCode =
  | 'solid' | 'no-hole' | 'forgotten' | 'pillar' | 'behind'
  | 'room-tight' | 'dent' | 'cut-near' | 'cut-moved' | 'cut-level' | 'thin-sheet' | 'steep' | 'former' | 'no-air'
  | 'no-edge' | 'weak-edge' | 'unread' | 'bed' | 'gap-wide' | 'thin-print' | 'touch' | 'sheets';
export interface GlassWarning {
  code: WarningCode | string;
  keys?: GlassKey[];
  at?: Vec3;
  [data: string]: unknown;
}
export interface Depth {
  p5: number;
  median: number;
  p95: number;
}
/** A mesh as the worker hands it on. off: the whole formed sheet before it is cut; print: lying on z = 0. */
export interface GlassMeshPart extends Mesh {
  piece: GlassPiece;
  what: 'buck' | 'glass' | 'off' | 'print';
}
interface Timed {
  ms?: number;
  reused?: string[];
  /** The engine does not know this car (any more). */
  gone?: true;
}
interface WithMeshes {
  meshes: GlassMeshPart[];
}
export interface Air {
  top: number;
  below: number;
  groove: number;
}

export interface GlassCurve extends Timed {
  curves: Record<GlassKey, Vec3[]>;
}
export interface CarFact {
  key: GlassKey;
  pair: GlassKey | null;
  middle: Vec3;
  normal: Vec3;
  area: number;
  size: Vec2;
  open: number;
  solid: number;
  wall: { least: number; median: number; most: number } | null;
  uneven: number | null;
  pillars: { to: GlassKey; width: number }[];
  clear: number;
  line: Vec3[];
}
export interface GlassCar extends Timed {
  car: string;
  hollow: boolean;
  skin: { lo: Vec3; hi: Vec3 };
  windows: CarFact[];
  forgotten: { where: 'left' | 'right' | 'top' | 'front' | 'rear'; at: Vec3; area: number }[];
  warnings: GlassWarning[];
}
export interface WindowFacts {
  key: GlassKey;
  follows: number;
  followsOwn?: number;
  forward: boolean;
  flat: { off: number; level?: boolean; limit: number; type: 'plane' | 'cylinder' | 'cone' };
  depth: Partial<Record<MadeWay, number | null>>;
  can: Record<MadeWay, boolean>;
  why: Partial<Record<MadeWay, WhyCode>>;
}
export interface GlassFacts extends Timed {
  windows: WindowFacts[];
}
export interface CabinWindow {
  key: GlassKey;
  forward: boolean;
  follows: number;
  depth: Depth;
  room: { least: number; median: number; p99: number };
  glue: { least: number; median: number };
  dent: { deep: number; area: number; at: Vec3 } | null;
}
interface CutAt {
  front: number;
  rear: number;
  from: number;
  to: number;
}
export interface GlassCabin extends Timed, WithMeshes {
  made: boolean;
  why?: Why | null;
  size: Vec3;
  height: number;
  windows: CabinWindow[];
  room: { least: number; median: number; p99: number };
  thin: number;
  ratio: number;
  cut: CutAt & { own: CutAt; line: Vec3[]; levelAt: Vec3[][] };
  warnings: GlassWarning[];
}
export interface GlueEdge {
  least: number;
  p5?: number;
  median: number;
  /** The share under the weak width, and where. */
  weak: number;
  lines: Vec3[][];
}
export interface OnePiece {
  key: GlassKey;
  made: boolean;
  why?: Why | null;
  size: Vec3;
  depth: Depth;
  glue: GlueEdge;
}
export interface BuckPiece extends OnePiece {
  thin: number;
  holes: number;
}
export interface FlatPiece extends OnePiece {
  off: number;
  /** It lies on a level edge. */
  level?: boolean;
  type: 'plane' | 'cylinder' | 'cone';
  radius: number | null;
  gap: { median: number; p95: number; most: number; lines: Vec3[][] };
  cut: Vec2[];
  window: Vec2[];
  up: Vec2;
}
export interface PrintPiece extends OnePiece {
  /** The share you see straight through. */
  through: number;
  rim: { width: number; step: number };
  least: number;
}
export interface GlassPieces<P extends OnePiece = OnePiece> extends Timed, WithMeshes {
  pieces: P[];
  warnings: GlassWarning[];
}
export interface WayFacts {
  can: boolean;
  why?: WhyCode | null;
  depth: Depth | number | null;
  glue?: { weak: number } | null;
  gapMost?: number;
  through?: number;
  estimate?: boolean;
  /** mm; x outwards (0: the skin), y up (0: the lower edge). */
  section: { body: Vec2[][]; glass: Vec2[][] } | null;
}
export interface GlassWindow extends Timed {
  ways: Record<MadeWay, WayFacts>;
}
export interface GoesPiece {
  piece: GlassPiece;
  /** The engine no longer holds this piece: it has to be made again. */
  missing?: true;
  how: 'straight' | 'bend' | 'tilt' | 'no';
  alsoTilt?: boolean;
  bend: number;
  places: { at: Vec3; side: 'L' | 'R' | 'C'; in: number }[];
  turn: number;
  /** Poses from below to in place: 3 × 4 by rows. */
  path: number[][];
  blocker?: { kind: 'bottom' | 'known' | 'body' | 'in-place'; id?: string; at: Vec3; size: Vec3 | number; area: number } | null;
  small: { at: Vec3; area: number }[];
}
export interface GlassGoes extends Timed {
  bottom: { open: boolean; sure: boolean };
  pieces: GoesPiece[];
}
/** What stands in the car, by the step that put it there. */
export interface KnownThing {
  id: string;
  what: 'post' | 'mount' | 'interior';
  name: string;
  at: Vec3;
  r: number;
}
export interface SheetItem {
  piece: GlassPiece;
  at: Vec2;
  turn: number;
  /** Paper: page mm, y down. */
  cut?: Vec2[];
  window?: Vec2[];
  up?: Vec2;
  label?: string;
}
export interface GlassSheet {
  size: Vec2;
  fits: boolean | null;
  items: SheetItem[];
  /** Paper: a line of a known length, to check the print. */
  check?: [Vec2, Vec2];
}
export interface GlassLayout extends Timed, WithMeshes {
  sheets: GlassSheet[];
  /** Too large for the sheet asked for: each is there on a sheet of its own (fits: false). */
  loose: GlassPiece[];
  missing?: GlassPiece[];
  warnings: GlassWarning[];
}

/** Each question by its name without `glass`: what is sent, and what comes back. */
export interface GlassAsks {
  curve: [{ windows: { key: GlassKey; points: Vec3[]; normal: Vec3 }[] }, GlassCurve];
  car: [{ wall: number; windows: GlassOpening[]; lamps: Vec3[][]; pillarWarn: number }, GlassCar];
  facts: [{ car: string; sheet: number; room: number; gap: { flat: number; print: number }; glue: { cabin: number; one: number }; forward: number; forwardShare: number; flatLimit: number; thick: number; least: number }, GlassFacts];
  cabin: [CabinAsk, GlassCabin];
  buck: [{ car: string; keys: GlassKey[]; sheet: number; room: number; glue: number; glueWarn: number; forward: number; skirt: number; draft: number; plate: number; border: number; air: Air; apart: number; pillarWarn: number }, GlassPieces<BuckPiece>];
  flat: [{ car: string; keys: GlassKey[]; sheet: number; gap: number; glue: number; glueWarn: number; apart: number; flatLimit: number; template: number }, GlassPieces<FlatPiece>];
  print: [{ car: string; keys: GlassKey[]; thick: number; least: number; gap: number; glue: number; glueWarn: number; apart: number; pillarWarn: number }, GlassPieces<PrintPiece>];
  window: [{ car: string; key: GlassKey; sheet: number; room: number; gap: { flat: number; print: number }; glue: { cabin: number; one: number }; glueWarn: number; forward: number; forwardShare: number; flatLimit: number; thick: number; least: number; skirt: number; draft: number; plate: number; border: number; air: Air; apart: number; pillarWarn: number; template: number; cabin: CabinAsk | null }, GlassWindow];
  goes: [{ car: string; pieces: GlassPiece[]; play: number; mayBend: number; known: KnownThing[] }, GlassGoes];
  layout: [{ car: string; pieces: GlassPiece[]; for: 'former' | 'bed' | 'paper'; size: Vec2 | null; space: number | null; border: number; plate: number; air: Air; joined: boolean; page?: 'a4' | 'letter' }, GlassLayout];
}
export interface CabinAsk {
  car: string;
  keys: GlassKey[];
  sheet: number;
  room: number;
  glue: number;
  glueWarn: number;
  forward: number;
  forwardShare: number;
  skirt: number;
  draft: number;
  plate: number;
  border: number;
  air: Air;
  /** x and z of the car; each may be left to Anvil. */
  cut: { front: number | null; rear: number | null; from: number | null; to: number | null } | null;
  former: Vec2 | null;
  cell: number | null;
}
export type GlassAsk = keyof GlassAsks;

const airOf = (z: GlassSizes): Air => ({ top: z.airTop, below: z.airBelow, groove: z.airGroove });
/** What each question is sent, from the sizes in use. nose: where the car starts. */
export const asks = {
  facts: (car: string, z: GlassSizes): GlassAsks['facts'][0] => ({ car, sheet: z.sheet, room: z.room, gap: { flat: z.gapFlat, print: z.gapPrint }, glue: { cabin: z.glueCabin, one: z.glueOne }, forward: z.forward, forwardShare: z.forwardShare, flatLimit: z.flatLimit, thick: z.thick, least: z.least }),
  cabin: (car: string, keys: GlassKey[], z: GlassSizes, cut: GlassCut | undefined, nose: number, former: Vec2 | null): CabinAsk => ({
    car, keys, sheet: z.sheet, room: z.room, glue: z.glueCabin, glueWarn: z.glueWarn, forward: z.forward, forwardShare: z.forwardShare, skirt: z.skirt, draft: z.draft, plate: z.plate, border: z.border, air: airOf(z),
    cut: cut && Object.keys(cut).length ? { front: cut.front ?? null, rear: cut.rear ?? null, from: cut.from == null ? null : nose + cut.from, to: cut.to == null ? null : nose + cut.to } : null,
    former, cell: null,
  }),
  buck: (car: string, keys: GlassKey[], z: GlassSizes): GlassAsks['buck'][0] => ({ car, keys, sheet: z.sheet, room: z.room, glue: z.glueOne, glueWarn: z.glueWarn, forward: z.forward, skirt: z.skirt, draft: z.draft, plate: z.plate, border: z.border, air: airOf(z), apart: z.apart, pillarWarn: z.pillarWarn }),
  flat: (car: string, keys: GlassKey[], z: GlassSizes): GlassAsks['flat'][0] => ({ car, keys, sheet: z.sheet, gap: z.gapFlat, glue: z.glueOne, glueWarn: z.glueWarn, apart: z.apart, flatLimit: z.flatLimit, template: z.template }),
  print: (car: string, keys: GlassKey[], z: GlassSizes): GlassAsks['print'][0] => ({ car, keys, thick: z.thick, least: z.least, gap: z.gapPrint, glue: z.glueOne, glueWarn: z.glueWarn, apart: z.apart, pillarWarn: z.pillarWarn }),
  window: (car: string, key: GlassKey, z: GlassSizes, cabin: CabinAsk | null): GlassAsks['window'][0] => ({ ...asks.facts(car, z), key, glueWarn: z.glueWarn, skirt: z.skirt, draft: z.draft, plate: z.plate, border: z.border, air: airOf(z), apart: z.apart, pillarWarn: z.pillarWarn, template: z.template, cabin }),
  layout: (car: string, pieces: GlassPiece[], z: GlassSizes, to: 'former' | 'bed' | 'paper', size: Vec2 | null, loose: boolean, page: 'a4' | 'letter'): GlassAsks['layout'][0] => ({ car, pieces, for: to, size, space: to === 'former' && z.space > 0 ? z.space : null, border: z.border, plate: z.plate, air: airOf(z), joined: !loose, ...(to === 'paper' ? { page } : {}) }),
};
export const middleOf = (d: Depth | number | null | undefined) => (d == null ? null : typeof d === 'number' ? d : d.median);
