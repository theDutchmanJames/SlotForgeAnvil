// The Windows panel's thinking, without the page: one list with every window of the
// car, what the user said about each, what the red button does next, what goes to
// Master Hollow and to the Windows step, and changing an outline by its dots and bars.
// Everything here is a pure function. The user's own answers (WindowChoices) are kept
// in the project; the list is made again from them and the engine's "windowset" each time.
// Car frame: X along (front low), Y across (centre line 0, left below it), Z up.
import { mirrorPoint, roundedClosedCurve } from './curve.ts';
import { PLACE_NAMES, isLamp, windowFromEdge, windowsFromSet } from './trace.ts';
import type { EngineEdge, EngineWindow, FinderSettings, GlassMesh, TracedWindow, WindowPlace, WindowRole, WindowSet } from './trace.ts';
import { USUAL_BAND, readBand, readEdge } from './windows.ts';
import type { BandMade, CarWindow, GlassKind, LevelEdge, RaisedEdge, WindowState } from './windows.ts';
import type { MasterInfo } from './masterhollow.ts';
import type { Vec2, Vec3 } from './types.ts';

export type { GlassMesh } from './trace.ts';

// ------------------------------------------------------------ what it works with

/** A window's outline: corners at the even points, after each the middle of the side that follows it. */
export interface Outline {
  points: Vec3[];
  /** Per point: how far before and past a corner its rounding starts (mm; 0 at the sides' middles). */
  rounds: number[];
  /** The way it faces, out of the car. */
  normal: Vec3;
}
export type Side = 'left' | 'right' | 'centre';
export type Sides = Side | 'both';
export type WindowMake = 'open' | 'painted' | 'leave';
export type WindowFrom = 'found' | 'click' | 'shape' | 'corners' | 'guess';
/** Where a window's glass sits, when it is not as the others. */
export interface GlassSeat {
  glass?: GlassKind;
  thick?: number;
  depth?: number;
}

/** A strip slimmer than the setting, which would go with the glass. */
export interface EngineStrip {
  id: string;
  windows: string[];
  width: number;
  /** Closed outline. */
  points: Vec3[];
  /** 'both': the same strip is on the other side too, and points is the left one. */
  sides?: Sides;
  normal?: Vec3;
  /** Holds both sides of a pair. */
  glass?: GlassMesh;
}
/** "windowset", with what the panel needs of it. */
export type PanelSet = Omit<WindowSet, 'windows' | 'others' | 'strips' | 'kept'> & {
  others: (EngineEdge & Partial<EngineWindow>)[];
  windows: (EngineWindow & { glass?: GlassMesh })[];
  strips?: EngineStrip[];
  /** Strips that stay because the user said so. */
  kept?: EngineStrip[];
};

/** What the user said about one window. Only what differs from Anvil's own choice is set. */
export interface SavedWindow {
  /** The engine's id when it was said, or the window's own ("own1") for one the user added. */
  id: string;
  /** Where that window was (its middle) and how big: ids are numbered along the car, so they can shift. */
  at: Vec3;
  size: number;
  role: WindowRole;
  /** Added by the user (from: how), not found by itself. */
  own?: boolean;
  from?: WindowFrom;
  /** The middle of the suggestion it was made from: that one is not made again. */
  guess?: Vec3;
  /** Yes or no; left out: as Anvil would. */
  tick?: boolean;
  make?: WindowMake;
  name?: string;
  sides?: Sides;
  /** The changed outline, or an added window's. */
  outline?: Outline;
  glass?: GlassSeat;
  /** The raised edge round this one, when it is not as the others. */
  band?: boolean;
  /** A window in the middle whose two halves are changed each by itself. */
  apart?: boolean;
  /** The body the outline was laid on (the page's own mark for it): on another one the page measures whether it still fits. */
  on?: string;
  /** Anvil kept it by itself when the body changed (geometry/windowcarry.ts): let go once it is found again. */
  carried?: boolean;
  /** It stayed when the body changed, but may not fit any more: the user is asked, and it stays meanwhile. */
  check?: boolean;
  /** Anvil found it only after the body had changed under windows that were made: it is not cut until the user says it is one. */
  fresh?: boolean;
}
/** Everything the user chose in the Windows panel. Kept in the project; undo restores it. */
export interface WindowChoices {
  windows: SavedWindow[];
  /** Places the car has no window. */
  none: WindowPlace[];
  /** The slimmest strip that stays (mm); null: as usual for this car. */
  strip: number | null;
  /** Slimmer strips that stay all the same. */
  keepStrips: string[];
  /** For the suggestions: the body between two windows (mm), and how many side windows a side. Left out: by itself. */
  guessPillar?: number;
  guessSides?: number;
  /** Where the glass sits, for every window without its own. */
  sits: GlassKind;
  /** The user's own measurements for all windows; left out: the starting values. */
  sizes?: WindowSizes;
}
/** Measurements for all windows (mm), as the Windows step has them. */
export interface WindowSizes {
  /** How far painted windows sink. */
  recess?: number;
  /** Glass on the outside: its thickness, how far it overlaps the body, the wall behind it, and pockets at sharp corners. */
  glassThick?: number;
  overlap?: number;
  minWall?: number;
  relief?: number;
  /** Outside glass round a hole the model has: on its lip, or the frame made wider. */
  openSeat?: 'lip' | 'frame';
  /** A level edge inside round the windows this step opens; null: none; left out: as Master Hollow has it. */
  seat?: LevelEdge | null;
  /** A raised edge outside round the windows, like a rubber seal; left out: none. */
  band?: RaisedEdge;
}

/** A window for the Windows step. openedBy: Master Hollow cut it, so it is only passed on. */
export type StepWindow = CarWindow & { openedBy?: 'master'; role?: WindowRole };

/** The body as it is built now. */
export interface BodyNow {
  /** Windows can be cut through it: some Hollow ran, or the model is a shell or a skin. */
  hollow: boolean;
  /** It is a skin without thickness: nothing can be held in it. */
  skin?: true;
  /** Not known yet: 'build' while it is being built, 'look' while Anvil still looks whether the model is a shell. */
  waiting?: 'build' | 'look';
  /** Windows of the step (by id) with another skin of the car close behind their opening. */
  shut?: readonly string[];
  /** What the last cut said about each of the step's windows (its warnings). */
  said?: readonly string[];
  /** The Master Hollow it was built with: what it reports, and the strip settings it was given. */
  master?: { windows?: MasterInfo['windows']; strip?: number | null; keepStrips?: readonly string[] } | null;
  /** The windows in the Windows step the body was built with. */
  step?: readonly StepWindow[] | null;
}
/** What the page may know besides. */
export interface ListExtras {
  /** Meshes from "windowglass" for changed and added outlines, by outlineKey. */
  glass?: ReadonlyMap<string, GlassMesh>;
  /** By window key: how far (mm) a changed or added outline now lies off the body, measured by the page. */
  away?: Readonly<Record<string, number>>;
  /** From this distance the outline no longer fits the body. */
  awayFrom?: number;
  /** Keys of the changed and added windows that lie partly beside the car. */
  offCar?: ReadonlySet<string>;
}

export type WindowListState = 'ticked' | 'off' | 'unsure' | 'missing' | 'none';
/** One line of the list. A left and right pair is one. */
export interface ListWindow {
  /** Stays the same while the body and the strips do. "place:rear" for a place without a window. */
  key: string;
  /** The engine's ids, by side of the car. Empty for an added window. */
  ids: Partial<Record<Side, string>>;
  name: string;
  role: WindowRole;
  place: WindowPlace | null;
  sides: Sides;
  state: WindowListState;
  /** Why it is unsure or missing. */
  why: string;
  make: WindowMake;
  from: WindowFrom;
  own: boolean;
  /** Only a suggestion, by the form of the body: no window until the user says so. */
  guess: boolean;
  /** The user put a window of his own over it: no line in the list, and off. */
  replaced: boolean;
  changed: boolean;
  /** The body under a changed or added outline is no longer the same. */
  bodyChanged: boolean;
  /** It stays as it was made, but the body changed and it may not fit any more. */
  check: boolean;
  /** Part of it lies beside the car: not cut. */
  offCar: boolean;
  /** Already a hole in the model. */
  hole: boolean;
  /** The sides Master Hollow opened. */
  opened: Side[];
  /** The body has it as it is asked now. */
  done: boolean;
  /** It was cut, but the car's own skin still closes it behind the opening. */
  shut: boolean;
  /** Null: no window there, or its edge gave no clean outline. */
  outline: Outline | null;
  /** The outline as found, for "Follow the edge". */
  found: Outline | null;
  /** Spots where something lies over the model's edge. */
  doubt: Vec3[];
  glass: { side: Side; mesh: GlassMesh }[];
  seat: GlassSeat;
  centre: Vec3;
  size: number;
  facing: Vec3;
  /** Where the engine found it, however it was changed since. */
  spot: { at: Vec3; size: number };
  /** What Anvil itself calls it, and the sides it found it on; null for one it does not find. */
  seen: { name: string; sides: Sides } | null;
  /** The user's answer this came from. */
  saved: SavedWindow | null;
}
export interface ListStrip {
  /** The engine's ids: a strip and the same on the other side are one. */
  ids: string[];
  width: number;
  /** Its closed outline on each side it is, and the meshes to show it (one may hold both sides). */
  points: Vec3[][];
  meshes: GlassMesh[];
  /** The window it is in, or lies beside. */
  window: string;
  name: string;
}
export type BodyKind = 'looking' | 'closed' | 'opencar' | 'smooth';
export interface WindowList {
  kind: BodyKind;
  windows: ListWindow[];
  /** Strips that go with the glass now. */
  strips: ListStrip[];
  /** Strips the user keeps. */
  kept: ListStrip[];
  /** The starting value of the strip setting for this car (mm). */
  usualStrip: number | null;
  /** The suggestions no window was made of, also those that wait behind "Put one on". */
  guesses: ListWindow[];
  /** Which settings of the suggestions there is a use for, and the starting pillar width (mm). */
  guessing: { pillar: boolean; sides: boolean; usual: number | null };
  /** Other shapes with an edge, not in the list yet. (The lamps have their own panel: geometry/lamplist.ts.) */
  others: TracedWindow[];
  /** Keys of the windows with a slim strip in them, whether it goes or stays. */
  thin: string[];
  notes: string[];
  body: BodyNow;
  choices: WindowChoices;
}

// ------------------------------------------------------------ small sums

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const fine = (v: number) => Math.round(v * 1e4) / 1e4;
export const middleOf = (points: readonly Vec3[]): Vec3 => [0, 1, 2].map((k) => points.reduce((s, p) => s + p[k]!, 0) / Math.max(1, points.length)) as Vec3;
const flip = <T,>(l: readonly T[]) => l.map((_, i) => l[(l.length - i) % l.length]!);
const n2 = (a: Vec2) => Math.hypot(a[0], a[1]);
const sub2 = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];

const sidesOf = (s: Sides): Side[] => (s === 'both' ? ['left', 'right'] : [s]);
const idList = (w: Pick<ListWindow, 'ids'>) => Object.values(w.ids) as string[];
const PLACES: readonly string[] = ['windscreen', 'rear', 'side', 'roof'];
const placeOf = (role: WindowRole) => (PLACES.includes(role) ? (role as WindowPlace) : null);
/** A window, not just a place without one or a suggestion for it. */
export const isWindow = (w: Pick<ListWindow, 'key' | 'guess'>) => !w.guess && !w.key.startsWith('place:');
/** The largest distance across. */
export const sizeOf = (o: Outline) => {
  let d = 0;
  for (const p of o.points) for (const q of o.points) d = Math.max(d, apart(p, q));
  return d;
};
export const outlineCorners = (o: Outline) => o.points.map((_, i) => i % 2 === 0);
/** The outline as a closed curve. */
export const outlineCurve = (o: Outline, step = 0.3): Vec3[] => roundedClosedCurve(o.points, outlineCorners(o), o.rounds, step);
/** The same on the other side of the car; a corner still comes first. */
export const mirrorOutline = (o: Outline): Outline => ({ points: flip(o.points.map(mirrorPoint)), rounds: flip(o.rounds), normal: mirrorPoint(o.normal) });
/** Glass whose border is not known: only the part inside it is drawn. */
type Shown = GlassMesh & { torn?: true };
const checked = new WeakMap<GlassMesh, Shown>();
/** Glass as it can be drawn: everything that comes from the engine goes through here first. Where the engine found no body beside the outline it may send no place for a corner: what hangs on that is left out, not drawn to the middle of the car. */
export function soundGlass(g: GlassMesh): GlassMesh {
  let s = checked.get(g);
  if (!s) {
    const ok = Array.from({ length: g.v.length / 3 }, (_, i) => [0, 1, 2].every((k) => Number.isFinite(g.v[3 * i + k])));
    s = g;
    if (ok.includes(false)) {
      s = { v: [], t: [], torn: true };
      const at = ok.map((o, i) => (o ? s!.v.push(g.v[3 * i]!, g.v[3 * i + 1]!, g.v[3 * i + 2]!) / 3 - 1 : -1));
      for (let i = 0; i < g.t.length; i += 3) if ([0, 1, 2].every((k) => ok[g.t[i + k]!])) s.t.push(at[g.t[i]!]!, at[g.t[i + 1]!]!, at[g.t[i + 2]!]!);
    }
    checked.set(g, s);
  }
  return s;
}
/** The same for all that has glass. */
export const withSoundGlass = <T extends { glass?: GlassMesh }>(l: readonly T[]): T[] => l.map((x) => (x.glass ? { ...x, glass: soundGlass(x.glass) } : x));
export const mirrorGlass = (g: GlassMesh): GlassMesh => ({ ...((g as Shown).torn ? { torn: true } : {}), v: g.v.map((x, i) => (i % 3 === 1 ? -x : x)), t: g.t.map((_, i) => g.t[i - (i % 3) + ((2 * (i % 3)) % 3)]!) });
/** The side of the car an outline lies on. */
export const homeSide = (o: Outline): 'left' | 'right' => (middleOf(o.points)[1] < 0 ? 'left' : 'right');
/** A window's outline on one side of the car. */
export const outlineOn = (o: Outline, side: Side): Outline => (side === 'centre' || side === homeSide(o) ? o : mirrorOutline(o));
/** The same, in the numbers it is kept in. */
export const fineOutline = (o: Outline): Outline => tidy(o);
const tidy = (o: Outline): Outline => ({ points: o.points.map((p) => p.map(fine) as Vec3), rounds: o.points.map((_, i) => (i % 2 ? 0 : fine(Math.max(0, o.rounds[i] ?? 0)))), normal: unit(o.normal).map(fine) as Vec3 });
export const sameOutline = (a: Outline | null, b: Outline | null, by = 0.002) =>
  a === b || (!!a && !!b && a.points.length === b.points.length && a.points.every((p, i) => apart(p, b.points[i]!) <= by && Math.abs((a.rounds[i] ?? 0) - (b.rounds[i] ?? 0)) <= by));
/** Names an outline by its shape: the same shape, the same key. */
export const outlineKey = (o: Outline) => {
  const t = tidy(o);
  return JSON.stringify([t.points, t.rounds]);
};

// ------------------------------------------------------------ the user's answers

export const newChoices = (): WindowChoices => ({ windows: [], none: [], strip: null, keepStrips: [], sits: 'inside' });
const clone = (c: WindowChoices): WindowChoices => structuredClone(c);
const near = (a: { at: Vec3; size: number }, b: { at: Vec3; size: number }) => apart(a.at, b.at) < 0.35 * Math.max(a.size, b.size);
const isSaved = (a: SavedWindow, b: SavedWindow) => a.id === b.id && apart(a.at, b.at) < 1e-3;

// A saved window without what no longer says anything.
function trimmed(s: SavedWindow): SavedWindow | null {
  const q = Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as unknown as SavedWindow;
  if (q.glass && !Object.values(q.glass).some((v) => v !== undefined)) delete q.glass;
  return q.own || ['tick', 'make', 'name', 'sides', 'outline', 'glass', 'band', 'apart', 'fresh'].some((k) => k in q) ? q : null;
}
// One window's answer changed; all others stay as they are.
// (An answer of the user's: so it is looked at, and it is his own from now on.)
const patch = (c: WindowChoices, w: ListWindow, change: Partial<SavedWindow>) => patchWindow(c, w, { carried: undefined, check: undefined, fresh: undefined, ...change });
export function patchWindow(c: WindowChoices, w: ListWindow, change: Partial<SavedWindow>): WindowChoices {
  const out = clone(c);
  if (w.key.startsWith('place:')) return out;
  const base: SavedWindow = w.own ? { ...w.saved! } : { ...(w.saved ?? {}), id: w.key, at: w.spot.at.map(fine) as Vec3, size: fine(w.spot.size), role: w.role };
  const next = trimmed(structuredClone({ ...base, ...change }));
  const at = w.saved ? out.windows.findIndex((s) => isSaved(s, w.saved!)) : -1;
  if (at >= 0) out.windows.splice(at, 1, ...(next ? [next] : []));
  else if (next) out.windows.push(next);
  return out;
}

/** The tick in the list. */
export const tickWindow = (c: WindowChoices, w: ListWindow, on: boolean) => patch(c, w, { tick: w.own || w.state === 'unsure' || !sureOf(w) ? on : on ? undefined : false });
/** "It is a window" and "It is not". */
export const answerWindow = (c: WindowChoices, w: ListWindow, yes: boolean) => patch(c, w, { tick: yes });
const sureOf = (w: ListWindow) => !w.why;
/** "Has none", and taking that back. */
export function placeHasNone(c: WindowChoices, place: WindowPlace, none = true): WindowChoices {
  const out = clone(c);
  out.none = out.none.filter((p) => p !== place);
  if (none) out.none.push(place);
  return out;
}
/** "Has none" for one suggestion, and taking that back. */
export function guessHasNone(list: WindowList, w: ListWindow, none = true): WindowChoices {
  const place = w.role as WindowPlace;
  if (!none) return patch(placeHasNone(list.choices, place, false), w, { tick: undefined });
  // (The only one there: then that place has none.)
  return list.windows.some((x) => x !== w && x.place === place) ? patch(list.choices, w, { tick: false }) : placeHasNone(list.choices, place);
}
/** "Use it": the suggestion becomes a window of the user's own. key: the new window's. */
export const useGuess = (list: WindowList, w: ListWindow) => addWindow(list, { outline: w.outline!, from: 'guess', role: w.role, name: w.name, sides: w.sides, guess: w.spot.at });
/** The suggestions in the list that wait for an answer. */
export const openGuesses = (list: WindowList | null) => (list?.windows ?? []).filter((w) => w.guess && w.state === 'unsure');
/** "Use all": all of those at once. */
export const useAllGuesses = (list: WindowList): WindowChoices => openGuesses(list).reduce((c, w) => useGuess({ ...list, choices: c }, w).choices, list.choices);
/** Only an added window can be removed; a found one is unticked. What it was put over is as it was found again. */
export function removeWindow(list: WindowList, w: ListWindow): WindowChoices {
  let c = clone(list.choices);
  if (!w.own) return c;
  for (const x of list.windows) if (x.replaced && over(w.outline!, x)) c = patch(c, x, { tick: undefined });
  c.windows = c.windows.filter((s) => !isSaved(s, w.saved!));
  return c;
}
// Is an outline put over a found window (or where one without a clear edge was seen).
const over = (o: Outline, w: ListWindow) =>
  !w.own && isWindow(w) && (w.outline ? overlap(o, w.outline) > 0.6 : w.role === placeOfOutline(o, w) && apart(w.centre, middleOf(outlineOn(o, homeSideAt(w.centre)).points)) < 0.6 * w.size);
// (Without an edge to compare: facing the same way.)
const placeOfOutline = (o: Outline, w: ListWindow) => (dot(outlineOn(o, homeSideAt(w.centre)).normal, w.facing) > 0.5 ? w.role : null);
export const setStrip = (c: WindowChoices, mm: number | null): WindowChoices => ({ ...clone(c), strip: mm == null || !Number.isFinite(mm) || mm < 0 ? null : mm });
export const setSize = (c: WindowChoices, change: WindowSizes): WindowChoices => ({ ...clone(c), sizes: { ...c.sizes, ...change } });
export function setGuessing(c: WindowChoices, change: { pillar?: number | null; sides?: number | null }): WindowChoices {
  const out = clone(c);
  if (change.pillar !== undefined) out.guessPillar = good(change.pillar) && change.pillar > 0 ? change.pillar : undefined;
  if (change.sides !== undefined) out.guessSides = GUESS_SIDES.includes(change.sides!) ? change.sides! : undefined;
  for (const k of ['guessPillar', 'guessSides'] as const) if (out[k] === undefined) delete out[k];
  return out;
}
/** How many side windows a side can be asked for. */
export const GUESS_SIDES = [1, 2, 3];
const good = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e5;
export const setSits = (c: WindowChoices, sits: GlassKind): WindowChoices => ({ ...clone(c), sits });
/** What "windowset" and "windowat" are asked with. Search again when this changes. (keepStrips also when empty: without it a click gets the settings of the last search.) */
export const finderSettings = (c: WindowChoices | null | undefined): FinderSettings => ({ ...(c?.strip != null ? { strip: c.strip } : {}), keepStrips: [...(c?.keepStrips ?? [])], ...(c?.guessPillar ? { guessPillar: c.guessPillar } : {}), ...(c?.guessSides ? { guessSides: c.guessSides } : {}) });
/** "Keep the strip": the ids of a ListStrip. */
export function keepStrip(c: WindowChoices, ids: readonly string[], keep = true): WindowChoices {
  const out = clone(c);
  out.keepStrips = out.keepStrips.filter((id) => !ids.includes(id));
  if (keep) out.keepStrips.push(...ids);
  return out;
}

/** After a Scale put in before the windows: the outlines grow or shrink with the body. */
export function scaleChoices(c: WindowChoices, f: number): WindowChoices {
  const out = clone(c);
  if (!(f > 0) || f === 1) return out;
  const P = (p: Vec3) => p.map((v) => fine(v * f)) as Vec3;
  for (const s of out.windows) {
    s.at = P(s.at);
    s.size = fine(s.size * f);
    if (s.guess) s.guess = P(s.guess);
    if (s.outline) s.outline = { ...s.outline, points: s.outline.points.map(P), rounds: s.outline.rounds.map((r) => fine(r * f)) };
  }
  return out;
}

/** The measurements from a project file or a saved set: what is damaged is left out. Null: nothing is left. */
export function readSizes(d: unknown): WindowSizes | null {
  // untrusted: checked here, field by field.
  const q = d as any, sizes: WindowSizes = {};
  if (!q || typeof q !== 'object') return null;
  for (const k of ['recess', 'glassThick', 'overlap', 'minWall', 'relief'] as const) if (good(q[k]) && (k === 'relief' ? q[k] >= 0 : q[k] > 0)) sizes[k] = q[k];
  if (q.openSeat === 'frame') sizes.openSeat = 'frame';
  if ('seat' in q) sizes.seat = readEdge(q.seat);
  const band = readBand(q.band);
  if (band) sizes.band = band;
  return Object.keys(sizes).length ? sizes : null;
}
/** All measurements of a saved set or of this car. usual: the starting values. */
export type AllSizes = Required<WindowSizes>;
export const allSizes = (usual: Omit<AllSizes, 'band'>, own?: WindowSizes | null): AllSizes => ({ band: { ...USUAL_BAND, off: true }, ...usual, ...own });
export function sameSizes(a: AllSizes, b: AllSizes): boolean {
  const l = (s: AllSizes) => [s.recess, s.glassThick, s.overlap, s.minWall, s.relief, +(s.openSeat === 'frame'), s.seat?.width ?? 0, s.seat?.wall ?? 0, s.seat?.depth ?? 0, ...(s.band.off ? [0, 0] : [s.band.width, s.band.height])], m = l(b);
  return l(a).every((v, i) => Math.abs(v - m[i]!) < 0.0015);
}
/** Read back from a project file or this device: what is damaged is left out. Null: nothing was chosen. */
export function cleanChoices(d: unknown): WindowChoices | null {
  // untrusted: checked here, field by field.
  const q = d as any;
  if (!q || typeof q !== 'object') return null;
  const vec = (v: any): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(good);
  const oneOf = <T extends string>(v: unknown, l: readonly T[]) => (l.includes(v as T) ? (v as T) : undefined);
  const outline = (o: any): Outline | undefined =>
    o && Array.isArray(o.points) && o.points.length >= 6 && o.points.length <= 400 && o.points.length % 2 === 0 && o.points.every(vec) && vec(o.normal) && Math.hypot(...(o.normal as Vec3)) > 0.01
      ? tidy({ points: o.points, rounds: o.points.map((_: Vec3, i: number) => (good(o.rounds?.[i]) ? o.rounds[i] : 0)), normal: o.normal })
      : undefined;
  const c = newChoices();
  for (const s of Array.isArray(q.windows) ? q.windows : []) {
    const role = oneOf<WindowRole>(s?.role, ['windscreen', 'rear', 'side', 'roof', 'other']);
    // (A lamp of an older Anvil is left out: Lamps makes them now.)
    if (!s || s.lamp === true || typeof s.id !== 'string' || !vec(s.at) || !good(s.size) || !role) continue;
    const shape = outline(s.outline);
    if (s.own === true && !shape) continue;
    const seat = s.glass && typeof s.glass === 'object' ? { glass: oneOf<GlassKind>(s.glass.glass, ['inside', 'flush', 'top', 'setin']), thick: good(s.glass.thick) && s.glass.thick > 0 ? s.glass.thick : undefined, depth: good(s.glass.depth) && s.glass.depth >= 0 ? s.glass.depth : undefined } : undefined;
    const one = trimmed({
      id: s.id,
      at: [...s.at] as Vec3,
      size: s.size,
      role,
      own: s.own === true || undefined,
      from: oneOf<WindowFrom>(s.from, ['found', 'click', 'shape', 'corners', 'guess']),
      guess: s.own === true && vec(s.guess) ? ([...s.guess] as Vec3) : undefined,
      tick: typeof s.tick === 'boolean' ? s.tick : undefined,
      make: oneOf<WindowMake>(s.make, ['open', 'painted', 'leave']),
      name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 60) : undefined,
      sides: oneOf<Sides>(s.sides, ['both', 'left', 'right', 'centre']),
      outline: shape,
      glass: seat && (Object.fromEntries(Object.entries(seat).filter(([, v]) => v !== undefined)) as GlassSeat),
      band: typeof s.band === 'boolean' ? s.band : undefined,
      apart: s.apart === true || undefined,
      on: shape && typeof s.on === 'string' ? s.on.slice(0, 40) : undefined,
      carried: s.carried === true || undefined,
      check: s.check === true || undefined,
      fresh: s.fresh === true || undefined,
    });
    if (one && !(one.own && c.windows.some((x) => x.own && x.id === one.id))) c.windows.push(one);
  }
  c.none = [...new Set((Array.isArray(q.none) ? q.none : []).filter((p: unknown) => PLACES.includes(p as string)))] as WindowPlace[];
  c.strip = good(q.strip) && q.strip >= 0 ? q.strip : null;
  c.keepStrips = [...new Set((Array.isArray(q.keepStrips) ? q.keepStrips : []).filter((x: unknown) => typeof x === 'string'))] as string[];
  Object.assign(c, setGuessing(c, { pillar: q.guessPillar, sides: q.guessSides }));
  c.sits = oneOf<GlassKind>(q.sits, ['inside', 'flush', 'top', 'setin']) ?? 'inside';
  const sizes = readSizes(q.sizes);
  if (sizes) c.sizes = sizes;
  return c.windows.length || c.none.length || c.keepStrips.length || c.strip != null || c.sits !== 'inside' || c.sizes || c.guessPillar || c.guessSides ? c : null;
}

// ------------------------------------------------------------ the list

const NO_OUTLINE = 'Anvil sees it, but its edge is not clear enough to follow.';
const FRESH = 'Anvil sees it only since the body changed.';
export const ROLE_NAMES: Record<WindowRole, string> = { windscreen: 'Windscreen', rear: 'Rear window', side: 'Side window', roof: 'Roof window', headlamp: 'Headlight', taillamp: 'Taillight', other: 'Window' };
const RANK: Record<WindowRole, number> = { windscreen: 0, rear: 1, side: 2, roof: 3, other: 4, headlamp: 5, taillamp: 6 };

interface Found {
  id: string;
  ids: Partial<Record<Side, string>>;
  traced: TracedWindow | null;
  first: EngineWindow;
  at: Vec3;
  size: number;
  role: WindowRole;
  sides: Sides;
  glass: Partial<Record<Side, GlassMesh>>;
}
// The engine's windows, a pair as one (the left one first, as its outline is kept).
function foundOf(windows: PanelSet['windows']): Found[] {
  const used = new Set<object>(), out: Found[] = [];
  for (const e of windows) {
    if (used.has(e)) continue;
    const twin = e.twin ? windows.find((x) => x !== e && !used.has(x) && x.id === e.twin) : undefined;
    const [a, b] = twin && twin.centre[1] < e.centre[1] ? [twin, e] : [e, twin];
    used.add(a);
    if (b) used.add(b);
    const both = [a, ...(b ? [b] : [])];
    // (The two of a pair by where they are; an engine's word for one alone.)
    const side = (w: EngineWindow): Side => (b ? (w === a ? 'left' : 'right') : w.side);
    out.push({
      id: a.id,
      ids: Object.fromEntries(both.map((w) => [side(w), w.id])),
      traced: windowFromEdge(a, b ?? null),
      first: a,
      at: a.centre,
      size: a.size,
      role: a.role,
      sides: b ? 'both' : a.side,
      glass: Object.fromEntries(both.filter((w) => w.glass).map((w) => [side(w), w.glass!])),
    });
  }
  return out;
}
// Which saved answer belongs to which found window: the one at the same place, else the one with the same id.
function matchSaved(found: Found[], saved: SavedWindow[]): Map<Found, SavedWindow> {
  const out = new Map<Found, SavedWindow>(), taken = new Set<SavedWindow>();
  // (Of a pair the left one names the place, but on a car that was turned about or mirrored it is the right one now.)
  const here = (f: Found, s: SavedWindow) => (f.sides === 'both' && f.at[1] * s.at[1] < -1 ? { ...s, at: mirrorPoint(s.at) } : s);
  const pairs = saved.flatMap((s) => found.filter((f) => f.role === s.role && near(f, here(f, s)) && f.at[1] * here(f, s).at[1] >= -1).map((f) => ({ s, f, d: apart(f.at, here(f, s).at) - (f.id === s.id ? 0.01 : 0) }))).sort((a, b) => a.d - b.d);
  for (const { s, f } of pairs) if (!out.has(f) && !taken.has(s)) out.set(f, s), taken.add(s);
  for (const s of saved) {
    if (taken.has(s)) continue;
    const f = found.find((x) => x.id === s.id && x.role === s.role && !out.has(x));
    if (f) out.set(f, s), taken.add(s);
  }
  return out;
}

// How much of the smaller of two outlines the other covers, seen along the first one's facing.
const covers = (a: Outline, b: Outline) => coverOf(a, b).ofSmaller;
/** How much two outlines share, as a part of the first, of the smaller, and of the two together. */
export function coverOf(a: Outline, b: Outline): { ofFirst: number; ofSmaller: number; both: number } {
  const none = { ofFirst: 0, ofSmaller: 0, both: 0 };
  if (dot(a.normal, b.normal) < 0.5) return none;
  const f = planeOf(a.normal), A = a.points.map(f.flat), B = b.points.map(f.flat);
  if (Math.abs(dot(middleOf(a.points), a.normal) - dot(middleOf(b.points), a.normal)) > 0.5 * Math.max(sizeOf(a), sizeOf(b))) return none;
  const all = [...A, ...B], x0 = Math.min(...all.map((p) => p[0])), x1 = Math.max(...all.map((p) => p[0])), y0 = Math.min(...all.map((p) => p[1])), y1 = Math.max(...all.map((p) => p[1]));
  let inA = 0, inB = 0, both = 0;
  for (let i = 0; i < 40; i++)
    for (let j = 0; j < 40; j++) {
      const p: Vec2 = [x0 + ((x1 - x0) * (i + 0.5)) / 40, y0 + ((y1 - y0) * (j + 0.5)) / 40], a1 = insideOf(A, p), b1 = insideOf(B, p);
      inA += +a1, inB += +b1, both += +(a1 && b1);
    }
  return { ofFirst: both / Math.max(1, inA), ofSmaller: both / Math.max(1, Math.min(inA, inB)), both: both / Math.max(1, inA + inB - both) };
}
const insideOf = (poly: readonly Vec2[], [x, y]: Vec2) => {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!, [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
  }
  return odd;
};
const overlap = (a: Outline, b: Outline) => Math.max(covers(a, b), covers(a, mirrorOutline(b)));
const outlineOf = (w: TracedWindow): Outline => tidy({ points: w.points, rounds: w.rounds, normal: w.normal });

// A line without a window: a place where none was found, or a suggestion.
const bareLine = (line: Pick<ListWindow, 'key' | 'name' | 'role' | 'sides' | 'state'> & Partial<ListWindow>): ListWindow => ({ ids: {}, place: placeOf(line.role), why: '', make: 'open', from: 'found', own: false, guess: false, replaced: false, changed: false, bodyChanged: false, check: false, offCar: false, hole: false, opened: [], done: true, shut: false, outline: null, found: null, doubt: [], glass: [], seat: {}, centre: [0, 0, 0], size: 0, facing: [0, 0, 1], spot: { at: [0, 0, 0], size: 0 }, seen: null, saved: null, ...line });
/** The suggestions no window was made of yet. */
function guessLines(list: WindowList, set: PanelSet): ListWindow[] {
  const c = list.choices, windows = list.windows.filter((w) => w.outline);
  const all = list.kind === 'opencar' ? [] : foundOf(set.guesses ?? []).filter((g) => g.traced);
  // (The only one a side is another window than the ones a "Has none" was said of when there were more.)
  const alike = all.filter((g) => g.role === 'side').length === 1 ? 0.8 : 0.5;
  const out = all.flatMap((g) => {
    const outline = outlineOf(g.traced!), at = { at: g.at, size: g.size }, place = placeOf(g.role);
    // A car has one windscreen and one rear window. On its sides: is this spot taken, or was it used and dragged away?
    if (windows.some((w) => (w.saved?.guess && w.role === g.role && near(at, { at: w.saved.guess, size: g.size })) || (place !== 'side' && w.role === g.role) || overlap(outline, w.outline!) > 0.2)) return [];
    const saved = c.windows.find((s) => !s.own && s.role === g.role && s.tick === false && near(at, s) && (g.role !== 'side' || Math.min(g.size, s.size) > alike * Math.max(g.size, s.size))) ?? null;
    const glass = sidesOf(g.sides).flatMap((side) => (g.glass[side] ? [{ side, mesh: g.glass[side]! }] : []));
    return [bareLine({ key: g.id, name: g.first.name, role: g.role, sides: g.sides, guess: true, from: 'guess', state: saved || (place && c.none.includes(place)) ? 'none' : 'unsure', outline, glass, centre: g.at, size: g.size, facing: outline.normal, spot: at, saved })];
  });
  const side = (l: readonly { role: WindowRole }[]) => l.some((g) => g.role === 'side');
  // (A setting that leaves no suggestion at all can be taken back.)
  list.guessing = { pillar: out.length > 0 || (!!c.guessPillar && !all.length), sides: side(out) || (!!c.guessSides && !side(all)), usual: set.usual?.guessPillar ?? null };
  return out;
}

/** The whole list. set: null while Anvil is still looking. */
export function windowList(set: PanelSet | null, choices: WindowChoices | null | undefined, body: BodyNow, more: ListExtras = {}): WindowList {
  const c = choices ?? newChoices();
  const list: WindowList = { kind: 'looking', windows: [], strips: [], kept: [], usualStrip: set?.usual?.strip ?? null, guesses: [], guessing: { pillar: false, sides: false, usual: null }, others: [], thin: [], notes: set?.notes ?? [], body, choices: c };
  if (!set) return list;
  list.kind = set.openCar ? 'opencar' : set.windows.length ? 'closed' : 'smooth';
  const isOpen = new Set((body.master?.windows ?? []).filter((w) => w.opened).map((w) => w.id));
  const found = foundOf(set.windows), saved = matchSaved(found, c.windows.filter((s) => !s.own));

  const add = (f: Found | null, s: SavedWindow | null) => {
    const own = !f, shape = f?.traced ? outlineOf(f.traced) : null;
    const outline = s?.outline ?? shape;
    const ids = f?.ids ?? {}, role = f?.role ?? s!.role;
    const opened = (Object.keys(ids) as Side[]).filter((k) => isOpen.has(ids[k]!));
    const key = f?.id ?? (list.windows.some((w) => w.key === s!.id) ? `${s!.id}~` : s!.id);
    const sure = f ? f.first.sure && (f.traced?.sure ?? true) : true;
    const off = (more.away?.[key] ?? 0) > (more.awayFrom ?? 0.3) && !!s?.outline;
    let why = !f ? '' : !outline ? NO_OUTLINE : sure ? (s?.fresh ? FRESH : '') : (f.traced?.why ?? f.first.why ?? 'Anvil is not sure this is a window.');
    // (An unsure one that Master Hollow opened was ticked there.)
    const tick = s?.tick ?? (opened.length > 0 && !sure ? true : undefined);
    let state: WindowListState = tick === false ? 'off' : tick || !why ? 'ticked' : 'unsure';
    if (!outline) state = tick === false ? 'off' : opened.length ? 'ticked' : 'missing';
    if (off && state === 'ticked') (state = 'unsure'), (why = 'The body changed here.');
    // (What stayed open through a change of the body stays so until the user says otherwise.)
    const beside = !!s?.outline && !s.check && !!more.offCar?.has(key);
    if (beside && state === 'ticked') (state = 'unsure'), (why = 'Part of it lies beside the car.');
    list.windows.push({
      key,
      ids,
      name: s?.name ?? f?.first.name ?? ROLE_NAMES[role],
      role,
      place: placeOf(role),
      sides: s?.sides ?? f?.sides ?? 'centre',
      state,
      why,
      make: s?.make ?? 'open',
      from: s?.from ?? 'found',
      own,
      guess: false,
      replaced: false,
      changed: !!s?.outline && !own && !sameOutline(s.outline, shape),
      bodyChanged: off && !beside,
      check: !!s?.check && state === 'ticked',
      offCar: beside,
      hole: f?.first.kind === 'opening',
      opened,
      done: false,
      shut: false,
      outline,
      found: shape,
      doubt: f?.traced && !s?.outline ? f.traced.doubt : [],
      glass: [],
      seat: s?.glass ?? {},
      centre: s?.outline ? middleOf(s.outline.points) : f!.at,
      size: s?.outline ? sizeOf(s.outline) : f!.size,
      facing: outline?.normal ?? f!.first.normal,
      spot: f ? { at: f.at, size: f.size } : { at: s!.at, size: s!.size },
      seen: f && { name: f.first.name, sides: f.sides },
      saved: s,
    });
    const w = list.windows.at(-1)!;
    if (outline) {
      const made = more.glass?.get(outlineKey(outline)), home = homeSide(outline);
      for (const side of sidesOf(w.sides)) {
        const other = side === 'left' ? 'right' : 'left';
        const mesh = w.changed || own ? (made && (side === 'centre' || side === home ? made : mirrorGlass(made))) : (f!.glass[side] ?? (side !== 'centre' && f!.glass[other] ? mirrorGlass(f!.glass[other]!) : undefined));
        if (mesh) w.glass.push({ side, mesh });
      }
    }
  };
  for (const f of found) add(f, saved.get(f) ?? null);
  // Added windows, and changed ones the finder no longer sees.
  const matched = new Set(saved.values());
  for (const s of c.windows) if (s.own || (!matched.has(s) && s.outline)) add(null, s);

  // On a smooth body its suggestions are in the list; on another car they wait behind "Put one on", until one of that place is used.
  list.guesses = guessLines(list, set);
  list.windows.push(...list.guesses.filter((g) => list.kind === 'smooth' || c.windows.some((s) => s.guess && s.role === g.role)));

  // Places without a window.
  const has = (p: WindowPlace) => list.windows.some((w) => w.place === p);
  const gone: WindowPlace[] = list.kind === 'opencar' ? ['windscreen'] : list.kind === 'smooth' ? ['windscreen', 'side', 'rear'] : set.missing;
  for (const p of gone) {
    if (has(p)) continue;
    // (An open car needs no windscreen: a quiet offer, nothing to answer.)
    const none = c.none.includes(p) || list.kind === 'opencar';
    const why = list.kind === 'opencar' ? '' : list.kind === 'smooth' ? (p === 'side' ? 'They go on both sides at once.' : 'A ready shape goes on; you drag it to fit.') : 'Anvil sees no edge there. Click its glass, or put a ready shape on and drag it to fit.';
    list.windows.push(bareLine({ key: `place:${p}`, name: PLACE_NAMES[p], role: p, sides: p === 'side' ? 'both' : 'centre', state: none ? 'none' : 'missing', why }));
  }
  list.windows = list.windows.map((w, i) => ({ w, i })).sort((a, b) => RANK[a.w.role] - RANK[b.w.role] || (a.w.role === 'side' && b.w.role === 'side' ? a.w.centre[0] - b.w.centre[0] : 0) || a.i - b.i).map((x) => x.w);

  const taken = list.windows.filter((w) => w.own && w.outline).map((w) => w.outline!);
  for (const w of windowsFromSet({ openCar: set.openCar, missing: set.missing, notes: set.notes, others: set.others, windows: [], strips: [], kept: [], usual: { strip: 0 } }).others) if (!taken.some((o) => overlap(o, outlineOf(w)) > 0.6)) if (!isLamp(w)) list.others.push(w);
  for (const w of list.windows) w.replaced = w.state === 'off' && taken.some((o) => over(o, w));
  list.strips = stripsOf(list, set.strips ?? [], false);
  list.kept = stripsOf(list, set.kept ?? [], true);
  const thin = [...(set.strips ?? []), ...(set.kept ?? [])].flatMap((x) => x.windows);
  list.thin = list.windows.filter((w) => idList(w).some((id) => thin.includes(id))).map((w) => w.key);
  for (const w of list.windows)
    if (isWindow(w)) {
      w.done = isDone(list, w);
      w.shut = w.done && w.make !== 'leave' && wanted(w) && !!body.shut?.some((id) => id === w.key || id.startsWith(`${w.key}/`));
    }
  return list;
}

// The strips in windows that are to be opened as they were found, or the kept ones; the same on both sides counts once.
function stripsOf(list: WindowList, strips: EngineStrip[], kept: boolean): ListStrip[] {
  const out: ListStrip[] = [];
  for (const s of strips) {
    const w = list.windows.find((x) => idList(x).some((id) => s.windows.includes(id)));
    if (!kept && (!w || w.state !== 'ticked' || w.make !== 'open' || w.changed || !sidesOf(w.sides).some((k) => w.ids[k] && s.windows.includes(w.ids[k]!)))) continue;
    const key = w?.key ?? '', at = middleOf(s.points), twin = out.find((o) => o.window === key && o.points.length === 1 && apart(mirrorPoint(at), middleOf(o.points[0]!)) < Math.max(1.5, 0.1 * (w?.size ?? 0)));
    const both = s.sides === 'both', points = [s.points, ...(both ? [s.points.map(mirrorPoint).reverse()] : [])], meshes = s.glass ? [s.glass] : [];
    if (twin) twin.ids.push(s.id), twin.points.push(...points), twin.meshes.push(...meshes), (twin.width = Math.max(twin.width, s.width));
    else out.push({ ids: [s.id], width: s.width, points, meshes, window: key, name: w?.name ?? '' });
  }
  return out;
}

// ------------------------------------------------------------ to Master Hollow and the Windows step

const seatOf = (list: WindowList, w: ListWindow) => w.seat.glass ?? list.choices.sits;
const wanted = (w: ListWindow) => w.state === 'ticked' && !!w.outline;
// Can Master Hollow open this side by itself: as found, and with the glass behind the wall.
const forMaster = (list: WindowList, w: ListWindow, side: Side) => w.state === 'ticked' && w.make === 'open' && !w.changed && !!w.ids[side] && sidesOf(w.sides).includes(side) && seatOf(list, w) === 'inside';

/** Master Hollow's settings about windows. Lay them over the panel's: { ...params, ...masterWindows(list) }. */
export interface MasterWindows {
  openWindows: boolean;
  windowsOff: string[];
  windowsOn: string[];
  strip: number | null;
  keepStrips: string[];
}
export function masterWindows(list: WindowList): MasterWindows {
  // (Also on for the user's own windows: the Windows step cuts those together with it.)
  const out: MasterWindows = { openWindows: list.windows.some((w) => wanted(w) && w.make === 'open'), windowsOff: [], windowsOn: [], strip: list.choices.strip, keepStrips: [...list.choices.keepStrips] };
  for (const w of list.windows)
    for (const side of Object.keys(w.ids) as Side[]) {
      const opens = forMaster(list, w, side);
      if (opens && w.why) out.windowsOn.push(w.ids[side]!);
      if (!opens) out.windowsOff.push(w.ids[side]!);
    }
  return out;
}
/** Windows Master Hollow leaves to the Windows step, by engine id, with the words for its own list. */
export function notForMaster(list: WindowList): Record<string, string> {
  const out: Record<string, string> = {};
  for (const w of list.windows)
    if (w.state === 'ticked')
      for (const side of Object.keys(w.ids) as Side[])
        if (sidesOf(w.sides).includes(side) && !forMaster(list, w, side)) out[w.ids[side]!] = w.make === 'painted' ? 'Painted, see Windows' : w.make === 'leave' ? 'Left as it is, see Windows' : 'You changed it: Windows cuts it afterwards';
  return out;
}
/** Back from Master Hollow's own panel or step: the ticks and strips the user set there. */
export function readMaster(list: WindowList, p: { openWindows?: boolean; windowsOff?: readonly string[]; windowsOn?: readonly string[]; strip?: number | null; keepStrips?: readonly string[] }): WindowChoices {
  let c = clone(list.choices);
  if (p.openWindows !== false)
    for (const w of list.windows) {
      const has = Object.keys(w.ids) as Side[];
      // (What the Windows step makes itself is always off there: that says nothing.)
      if (!has.length || !w.outline || w.bodyChanged || (w.state === 'ticked' && !has.some((s) => forMaster(list, w, s)))) continue;
      const said = (id: string, l?: readonly string[]) => !!l?.includes(id);
      const on = has.filter((s) => !said(w.ids[s]!, p.windowsOff) && (!w.why || said(w.ids[s]!, p.windowsOn)));
      const was = has.filter((s) => forMaster(list, w, s));
      if (on.length === was.length && on.every((s) => was.includes(s))) continue;
      if (!on.length) c = patch(c, w, { tick: false });
      else c = patch(c, w, { tick: w.why ? true : undefined, sides: on.length < has.length ? on[0]! : has.length > 1 ? undefined : w.saved?.sides });
    }
  c.strip = p.strip ?? null;
  c.keepStrips = [...(p.keepStrips ?? [])];
  return c;
}

/** The hole the model has where a window is; the step closes it when the window gets another shape. (Also under a window of the user's own.) */
export const holeUnder = (list: WindowList, w: ListWindow, outline = w.outline): Outline | null => (w.own ? list.windows.find((x) => x.replaced && x.hole && outline && over(outline, x))?.found : w.hole ? w.found : null) ?? null;
/** The spots of an outline that have to lie on the body: all but those within a hole that is closed first. */
export function onBodyOf(points: readonly Vec3[], hole: Outline | null): Vec3[] {
  if (!hole) return [...points];
  const f = planeOf(hole.normal), rim = outlineCurve(hole, 0.5), flat = rim.map(f.flat), high = rim.map((p) => dot(p, f.n)), near = 0.25 * sizeOf(hole), lo = Math.min(...high) - near, hi = Math.max(...high) + near;
  return points.filter((p) => { const h = dot(p, f.n); return h < lo || h > hi || !insideOf(flat, f.flat(p)); });
}

/** opened: what Master Hollow has opened ('asked': all it is asked to; for the step made together with it). */
function windowSteps(list: WindowList, w: ListWindow, hollow: boolean, opened: 'asked' | null): StepWindow[] {
  if (!wanted(w)) return [];
  // An open window in a solid body waits for Hollow.
  if (!hollow && w.make === 'open') return [];
  const byMaster = (s: Side) => forMaster(list, w, s) && (opened === 'asked' || w.opened.includes(s));
  const sides = sidesOf(w.sides), did = sides.filter(byMaster), rest = sides.filter((s) => !byMaster(s));
  // Another shape where the model has a hole: that hole is closed first.
  const hole = w.own || w.changed ? holeUnder(list, w) : null;
  const state: WindowState = w.make === 'open' ? 'open' : w.make === 'leave' ? 'solid' : w.hole ? 'fill' : 'recess';
  const one = (part: Side[], id: string, master: boolean): StepWindow => {
    const o = part.length > 1 ? w.outline! : outlineOn(w.outline!, part[0]!), was = hole && (part.length > 1 ? outlineOn(hole, homeSide(o)) : outlineOn(hole, part[0]!));
    return {
      id,
      name: w.name,
      points: o.points.map((p) => [...p] as Vec3),
      corners: outlineCorners(o),
      rounds: [...o.rounds],
      normals: o.points.map(() => [...o.normal] as Vec3),
      normal: [...o.normal] as Vec3,
      mirror: part.length > 1,
      shape: true,
      state,
      ...(w.make === 'open' ? { ...w.seat, glass: seatOf(list, w) } : {}),
      ...(w.saved?.band !== undefined && w.make !== 'leave' ? { band: w.saved.band } : {}),
      role: w.role,
      ...(was && !master && w.make !== 'leave' ? { was: { points: was.points, corners: outlineCorners(was), rounds: was.rounds, normal: was.normal } } : {}),
      ...(master ? { openedBy: 'master' as const } : {}),
    };
  };
  if (!did.length || !rest.length) return [one(sides, w.key, !rest.length)];
  return [one(did, w.key, true), one(rest, `${w.key}/${rest[0]}`, false)];
}
/**
 * The windows for the Windows step. as: 'now' for the body as it is built (a solid one gets
 * its painted windows only), 'master' for the step made together with a Master Hollow run.
 * After that run, ask 'now' again: a window it could not open is then cut by the step.
 */
export const stepWindows = (list: WindowList, as: 'now' | 'master' = 'now'): StepWindow[] => list.windows.flatMap((w) => windowSteps(list, w, as === 'master' || list.body.hollow, as === 'master' ? 'asked' : null));

const cutKey = (w: StepWindow) => JSON.stringify([w.points.map((p) => p.map((v) => Math.round(v * 500))), (w.rounds ?? []).map((v) => Math.round(v * 500)), !!w.mirror, w.state, w.state === 'open' ? [w.glass ?? 'inside', w.thick ?? 0, w.depth ?? 0] : 0, w.openedBy ?? '', ...(w.band === undefined ? [] : [w.band])]);
/** The windows for the step made together with a Master Hollow run. openWindows false: it leaves every window closed, so only the painted ones are made; the rest wait for the Windows panel. */
export const stepWithMaster = (list: WindowList, openWindows: boolean): StepWindow[] => (openWindows ? stepWindows(list, 'master') : stepWindows({ ...list, body: { hollow: false } }));

/**
 * Feature layout moved or repeated windows in the Windows step: the same said in the user's own
 * choices, so the panel builds what the layout shows. was: the step's windows before it.
 */
export function layoutChoices(list: WindowList, was: readonly StepWindow[], now: readonly StepWindow[]): WindowChoices {
  let c = clone(list.choices);
  const of = (s: StepWindow): Outline => tidy({ points: s.points, rounds: s.rounds ?? [], normal: s.normal });
  now.forEach((s, i) => {
    const old = was[i], outline = of(s);
    if (old && sameOutline(outline, of(old))) return;
    // (A copy is called after the window it came from: "Rear side window copy 1".)
    const from = old ?? was.filter((x) => s.name.startsWith(`${x.name} copy `)).sort((a, b) => b.name.length - a.name.length)[0];
    const w = list.windows.find((x) => from && (x.key === from.id || from.id.startsWith(`${x.key}/`)));
    if (old && w) {
      const saved = c.windows.find((x) => w.saved && isSaved(x, w.saved)) ?? null;
      c = patch(c, { ...w, saved }, { outline: w.outline ? outlineOn(outline, homeSide(w.outline)) : outline, tick: true, sides: w.sides, ...(w.own ? { at: middleOf(outline.points).map(fine) as Vec3, size: fine(sizeOf(outline)) } : {}) });
    } else if (!old) {
      let no = 1;
      while (c.windows.some((x) => x.id === `own${no}`)) no++;
      const side = homeSideAt(middleOf(outline.points));
      c.windows.push({ id: `own${no}`, at: middleOf(outline.points).map(fine) as Vec3, size: fine(sizeOf(outline)), role: w?.role ?? 'other', own: true, from: 'shape', tick: true, name: s.name, sides: s.mirror ? 'both' : side, outline, ...(w && w.make !== 'open' ? { make: w.make } : {}), ...(w && Object.keys(w.seat).length ? { glass: { ...w.seat } } : {}), ...(w?.saved?.band !== undefined ? { band: w.saved.band } : {}) });
    }
  });
  return c;
}

/** Do two lists of step windows cut the same? names: and are they called the same. */
export const sameStep = (a: readonly StepWindow[], b: readonly StepWindow[], names = false) =>
  a.length === b.length && a.every((w) => b.some((x) => x.id === w.id && cutKey(x) === cutKey(w) && (!names || x.name === w.name)));

const inStep = (list: WindowList, s: StepWindow) => (list.body.step ?? []).some((x) => x.id === s.id && cutKey(x) === cutKey(s));
// Is there nothing left to do for it?
function isDone(list: WindowList, w: ListWindow): boolean {
  if (!wanted(w)) return w.state !== 'ticked' || w.opened.length > 0;
  if (!list.body.hollow && w.make === 'open') return false;
  // (A hole in the model, left as found, is open already; so is what Master Hollow opened.)
  const asIs = w.hole && w.make === 'open' && !w.changed && seatOf(list, w) === 'inside' && sidesOf(w.sides).every((s) => w.ids[s]);
  return windowSteps(list, w, list.body.hollow, null).every((s) => s.openedBy || s.state === 'solid' || asIs || inStep(list, s));
}

/** What has to be built to get the body as the list asks. */
export interface WindowPlan {
  /** Master Hollow must run again: one it opened was changed, painted, left or unticked, or a strip setting is another. */
  again: boolean;
  /** Give this to the Windows step (with `again`: together with masterWindows). */
  step: StepWindow[];
  /** The Windows step is not like that yet (also when only names or passed-on windows differ). */
  stepChanged: boolean;
  /** Windows still to be cut open, painted, or closed again; a pair is one. */
  open: ListWindow[];
  paint: ListWindow[];
  close: number;
}
export function windowPlan(list: WindowList): WindowPlan {
  const m = list.body.master;
  const opened = (m?.windows ?? []).filter((w) => w.opened).map((w) => w.id);
  const mine = new Set(list.windows.flatMap((w) => w.opened.filter((s) => forMaster(list, w, s)).map((s) => w.ids[s]!)));
  const known = new Set(list.windows.flatMap(idList));
  const strips = !!m && opened.length > 0 && ((m.strip !== undefined && !near1(m.strip, list.choices.strip)) || (!!m.keepStrips && !sameSet(m.keepStrips, list.choices.keepStrips)));
  const again = list.kind !== 'looking' && list.body.hollow && (strips || opened.some((id) => known.has(id) && !mine.has(id)));
  const step = stepWindows(list, again ? 'master' : 'now');
  const todo = list.windows.filter((w) => wanted(w) && !w.done);
  const ids = new Set(step.map((s) => s.id));
  return {
    again,
    step,
    stepChanged: !sameStep(step, list.body.step ?? [], true),
    open: todo.filter((w) => w.make === 'open'),
    paint: todo.filter((w) => w.make === 'painted'),
    close: (list.body.step ?? []).filter((s) => !ids.has(s.id) && !s.openedBy && s.state !== 'solid').length,
  };
}
const near1 = (a: number | null, b: number | null) => (a == null || b == null ? a == b : Math.abs(a - b) < 0.0015);
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Outlines whose glass the engine still has to make ("windowglass"): put each answer in the map under its id. */
export function glassWanted(list: WindowList, have: ReadonlyMap<string, GlassMesh>) {
  const out = new Map<string, ReturnType<typeof glassQuery>>();
  for (const w of list.windows) if (w.outline && (w.own || w.changed)) out.set(outlineKey(w.outline), glassQuery(w.outline));
  return [...out.values()].filter((q) => !have.has(q.id));
}
/** One outline as "windowglass" wants it; its id is its outlineKey. */
export const glassQuery = (o: Outline) => ({ id: outlineKey(o), points: o.points, corners: outlineCorners(o), rounds: o.rounds, normal: o.normal });

// ------------------------------------------------------------ the raised edge

/** Is the raised edge on for all windows. */
export const bandForAll = (c: WindowChoices) => !!c.sizes?.band && !c.sizes.band.off;
/** Does a window get one, by its own answer or that for all. */
export const hasBand = (c: WindowChoices, w: { make: WindowMake; band?: boolean }) => w.make !== 'leave' && (w.band ?? bandForAll(c));
/** Its sizes show: it is on for all, or for one of the windows. */
export const bandInUse = (list: WindowList) => bandForAll(list.choices) || list.windows.some((w) => wanted(w) && w.make !== 'leave' && w.saved?.band);
/**
 * The raised edge as it will lie: from the glass's own border out along the glass, that wide and
 * that high. For the view only; the engine lays the real one on the body.
 */
export function bandMesh(glass: GlassMesh, e: RaisedEdge): GlassMesh {
  const g = soundGlass(glass);
  if ((g as Shown).torn) return { v: [], t: [] };
  const at = (i: number): Vec3 => [g.v[3 * i]!, g.v[3 * i + 1]!, g.v[3 * i + 2]!], next = new Map<number, { to: number; n: Vec3 }>(), twice = new Set<string>();
  // (The same corner may be there twice: by its place.)
  const same = new Map<string, number>(), id = g.v.length ? Array.from({ length: g.v.length / 3 }, (_, i) => { const k = at(i).map((v) => v.toFixed(4)).join(); if (!same.has(k)) same.set(k, i); return same.get(k)!; }) : [];
  for (let i = 0; i < g.t.length; i += 3) for (let k = 0; k < 3; k++) twice.add(`${id[g.t[i + k]!]}>${id[g.t[i + ((k + 1) % 3)]!]}`);
  for (let i = 0; i < g.t.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => id[g.t[i + k]!]!) as [number, number, number], A = at(a), B = at(b), C = at(c), n = unit(cross([B[0] - A[0], B[1] - A[1], B[2] - A[2]], [C[0] - A[0], C[1] - A[1], C[2] - A[2]]));
    for (const [p, q] of [[a, b], [b, c], [c, a]] as const) if (p !== q && !twice.has(`${q}>${p}`)) next.set(p, { to: q, n });
  }
  const out: GlassMesh = { v: [], t: [] };
  while (next.size) {
    const loop: { p: Vec3; n: Vec3; o: Vec3 }[] = [], first = next.keys().next().value!;
    for (let i = first; next.has(i); ) {
      const { to, n } = next.get(i)!, p = at(i), q = at(to);
      next.delete(i);
      if (apart(p, q) > 1e-5) loop.push({ p, n, o: unit(cross([q[0] - p[0], q[1] - p[1], q[2] - p[2]], n)) });
      i = to;
    }
    if (loop.length < 3) continue;
    const from = out.v.length / 3, m = loop.length;
    loop.forEach(({ p, n, o }, i) => {
      const was = loop[(i + m - 1) % m]!, sum: Vec3 = [o[0] + was.o[0], o[1] + was.o[1], o[2] + was.o[2]], up = unit([n[0] + was.n[0], n[1] + was.n[1], n[2] + was.n[2]]), s = (2 * e.width) / Math.max(1, dot(sum, sum));
      for (const [far, high] of [[0, 0], [0, e.height], [s, e.height], [s, 0]] as const) out.v.push(...([0, 1, 2].map((k) => p[k]! + far * sum[k]! + high * up[k]!) as Vec3));
      for (let k = 0; k < 3; k++) {
        const a = from + 4 * i + k, b = from + 4 * ((i + 1) % m) + k;
        out.t.push(a, a + 1, b, b, a + 1, b + 1);
      }
    });
  }
  return out;
}

// ------------------------------------------------------------ the words

/** A line with its first words in bold. */
export interface Line {
  bold: string;
  text: string;
}
export type AskAct = 'use' | 'yes' | 'no' | 'click' | 'put' | 'none' | 'some' | 'fits' | 'change';
export interface Row {
  key: string;
  name: string;
  /** '?' and '!' are amber questions; 'tick': a checkbox; 'open': a green tick; 'none': quiet. */
  mark: '?' | '!' | 'tick' | 'open' | 'none';
  checked: boolean;
  /** At the right of the name. */
  right: string;
  text: string;
  /** The first one is the main one. */
  buttons: { act: AskAct; text: string }[];
  /** A click on the line opens the window's own page. */
  page: boolean;
}
export type NextKind = 'busy' | 'master' | 'again' | 'cut' | 'glass' | 'next';
/** The button at the bottom. */
export interface NextStep {
  kind: NextKind;
  text: string;
  red: boolean;
  /** Above the button. */
  hint: Line | null;
}
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const s = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const counted = (l: readonly ListWindow[]) => s(l.length, 'window');
export const isAsk = (w: ListWindow) => w.state === 'unsure' || w.state === 'missing' || w.check;
// Amber, and not cut.
const waits = (w: ListWindow) => isAsk(w) && !w.check;
/** How many lines want an answer. */
export const toCheck = (list: WindowList) => list.windows.filter(isAsk).length;

/** The first line under the title. */
export function headLine(list: WindowList): Line {
  const w = list.windows.filter((x) => !x.replaced), asks = toCheck(list), real = w.filter((x) => isWindow(x) && !waits(x));
  if (list.kind === 'looking') return { bold: 'Looking for the windows\u2026', text: 'You can turn the car meanwhile.' };
  if (list.body.waiting) return { bold: list.body.waiting === 'build' ? 'Working on the car\u2026' : 'Looking at the car\u2026', text: 'You can turn it meanwhile.' };
  if (!w.some(isWindow)) {
    if (list.kind === 'opencar') return { bold: 'This is an open car.', text: 'It has no roof, so it needs no side or rear windows.' };
    if (list.kind === 'smooth') return { bold: 'No window lines on this body.', text: openGuesses(list).length ? 'These are suggestions: drag them to fit.' : 'So Anvil cannot see where the windows go.' };
  }
  const on = real.filter((x) => x.state === 'ticked'), check = asks ? `, ${asks} to check` : '';
  const shut = on.filter((x) => x.shut).length, bare = on.filter((x) => x.shut && x.make === 'painted').length;
  const still = [shut > bare && `${shut - bare} still closed`, bare && `${bare} not painted`].filter(Boolean).join(', ');
  const made = on.filter((x) => x.done && !x.shut && x.make !== 'leave'), open = made.filter((x) => x.make === 'open').length, painted = made.length - open;
  const plan = windowPlan(list), left = plan.open.length + plan.paint.length;
  if (made.length || shut) {
    const bold = shut && !made.length ? `${still.replace(/^(\d+)/, (_, n: string) => s(+n, 'window'))}${check}` : left || asks || shut ? (open ? `${s(open, 'window')} open${painted ? `, ${painted} painted` : ''}` : `${s(painted, 'window')} painted`) + (shut ? `, ${still}` : '') + check : painted ? `${open ? `${s(open, 'window')} open, ` : ''}${open ? `${painted} painted` : `${s(painted, 'window')} painted`}` : open === 1 ? 'The window is open' : `All ${open} windows are open`;
    return { bold: `${bold}.`, text: plan.again ? 'Master Hollow has to run again.' : left ? `${left} still to ${list.body.hollow ? 'cut' : 'open'}.` : plan.close ? `${plan.close} to close again.` : asks || shut ? '' : 'Nothing left to cut.' };
  }
  const added = real.some((x) => x.own);
  const bold = `${s(real.length, 'window')}${added ? '' : ' found'}${on.length < real.length ? `, ${on.length} ticked` : ''}${check}.`;
  return { bold, text: plan.again ? 'Master Hollow has to run again.' : 'Nothing is cut yet.' };
}

/** The list's lines: questions first. */
export function listRows(list: WindowList): Row[] {
  const row = (w: ListWindow): Row => {
    const both = w.sides === 'both' ? 'both sides' : w.sides === 'left' ? 'left only' : w.sides === 'right' ? 'right only' : '';
    const say = (...l: string[]) => l.filter(Boolean).join(', ');
    const base = { key: w.key, name: w.name, checked: w.state === 'ticked', text: '', buttons: [], page: !!w.outline };
    if (w.state === 'none' && list.kind === 'opencar') return { ...base, name: `Does it have a ${w.name.toLowerCase()}?`, mark: 'none', right: '', buttons: [{ act: 'click', text: 'Add one' }] };
    if (w.state === 'none') return { ...base, page: false, mark: 'none', right: 'has none', buttons: [{ act: 'some', text: 'It has one' }] };
    if (w.guess) return { ...base, mark: '?', right: both || 'suggested', buttons: [{ act: 'use', text: 'Use it' }, { act: 'change', text: 'Change it' }, { act: 'none', text: 'Has none' }] };
    if (w.state === 'missing') {
      const seen = isWindow(w);
      return { ...base, mark: list.kind === 'smooth' && !seen ? '?' : '!', right: seen ? 'edge not clear' : 'not found', text: w.why, page: false,
        buttons: [...(list.kind === 'smooth' && !seen ? [] : [{ act: 'click' as const, text: 'Click it' }]), { act: 'put', text: 'Put one on' }, seen ? { act: 'no', text: 'It is not a window' } : { act: 'none', text: 'Has none' }] };
    }
    if (w.offCar) return { ...base, mark: '?', right: 'off the car', text: OFF_CAR, buttons: [{ act: 'change', text: 'Change it' }, { act: 'no', text: 'Leave it out' }] };
    if (w.check) return { ...base, mark: '?', right: w.done ? `still ${w.make === 'painted' ? 'painted' : 'open'}` : 'check it', text: 'The body changed here. Does the window still fit?', buttons: [{ act: 'fits', text: 'It fits' }, { act: 'change', text: 'Change it' }, { act: 'no', text: 'Leave it out' }] };
    if (w.state === 'unsure')
      return w.bodyChanged
        ? { ...base, mark: '?', right: 'check it', text: 'The body changed here. Does the window still fit?', buttons: [{ act: 'fits', text: 'It fits' }, { act: 'change', text: 'Change it' }, { act: 'no', text: 'Leave it out' }] }
        : { ...base, mark: '?', right: 'not sure', text: w.why, buttons: [{ act: 'yes', text: 'It is a window' }, { act: 'no', text: 'It is not' }] };
    if (w.state === 'off') return { ...base, mark: 'tick', right: 'stays as it is' };
    if (w.make === 'leave') return { ...base, mark: 'tick', right: say('left as it is', both) };
    if (w.shut) return { ...base, mark: '!', right: w.make === 'painted' ? 'not painted' : 'still closed', text: whyShut(list, w), buttons: [{ act: 'change', text: 'Change it' }, { act: 'put', text: 'Put one on again' }] };
    if (w.done) return { ...base, mark: 'open', right: say(w.make === 'painted' ? 'painted' : 'open', both) };
    // What Master Hollow was asked for but could not open.
    const id = idList(w).find((x) => list.body.master?.windows?.some((m) => m.id === x && !m.opened && m.why));
    return { ...base, mark: 'tick', right: say(w.make === 'painted' ? 'painted' : '', both), text: id && list.body.hollow && !w.changed && w.make === 'open' ? list.body.master!.windows!.find((m) => m.id === id)!.why! : '' };
  };
  const rows = list.windows.filter((w) => !w.replaced).map((w) => ({ w, r: row(w) }));
  const rank = (w: ListWindow) => (w.state === 'unsure' || w.check ? 0 : w.state === 'missing' ? 1 : w.state === 'none' ? 3 : 2);
  return rows.map((x, i) => ({ ...x, i })).sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i).map((x) => x.r);
}

/** The red button. */
export function nextStep(list: WindowList): NextStep {
  if (list.kind === 'looking' || list.body.waiting === 'look') return { kind: 'busy', text: 'Looking\u2026', red: false, hint: null };
  if (list.body.waiting) return { kind: 'busy', text: 'Working\u2026', red: true, hint: null };
  const plan = windowPlan(list), asks = list.windows.filter(waits).length;
  const on = list.windows.filter(wanted), used = on.filter((w) => w.make !== 'leave');
  const without = (): NextStep => {
    const bare = list.kind === 'smooth' && !on.length;
    return { kind: 'next', text: used.length ? 'Go on' : 'Go on without windows', red: !bare, hint: bare ? { bold: '', text: openGuesses(list).length ? 'Amber windows stay closed.' : 'Nothing is cut where you have not put a window.' } : asks && list.kind === 'closed' ? { bold: '', text: 'Amber windows stay closed.' } : null };
  };
  if (!list.body.hollow) {
    if (!used.length && !list.windows.some((w) => w.state === 'ticked')) return without();
    const open = on.filter((w) => w.make === 'open'), painted = used.length - open.length;
    // (An edge it could not follow is nothing to open here.)
    const blue = open.length === 0 ? '' : ` and opens ${open.length === 1 ? `the ${asks ? 'blue ' : ''}window` : asks ? `the ${counted(open).replace(/^(\d+) /, (_, n: string) => (n === '1' ? 'blue ' : `${n} blue `))}` : `these ${counted(open)}`}`;
    const rest = painted ? ` ${painted === 1 ? 'The painted one stays' : `The ${painted} painted ones stay`} closed.` : '';
    return { kind: 'master', text: 'Go to Master Hollow', red: true, hint: { bold: 'The body is still solid.', text: `Master Hollow makes it hollow${blue}.${rest}` } };
  }
  if (plan.again) return { kind: 'again', text: 'Run Master Hollow again', red: true, hint: { bold: '', text: 'Master Hollow cut these windows. It runs again, which takes a moment.' } };
  const lines = [plan.open.length && `cut ${counted(plan.open)}`, plan.paint.length && `paint ${plan.open.length ? plan.paint.length : counted(plan.paint)}`, plan.close && `close ${plan.open.length || plan.paint.length ? plan.close : s(plan.close, 'window')}`].filter(Boolean) as string[];
  if (lines.length) {
    const t = lines.length > 2 ? `${lines[0]}, ${lines[1]} and ${lines[2]}` : lines.join(' and ');
    return { kind: 'cut', text: t[0]!.toUpperCase() + t.slice(1), red: true, hint: asks ? { bold: '', text: 'Amber windows stay closed.' } : null };
  }
  return on.some((w) => w.make === 'open') ? { kind: 'glass', text: 'Go on to Glass', red: true, hint: null } : without();
}

/** The line at the foot of the 3D view. */
export function viewLine(list: WindowList): Line {
  const asks = toCheck(list), any = list.windows.some(isWindow) || openGuesses(list).length > 0;
  if (list.kind === 'looking') return { bold: 'Looking for the windows\u2026', text: 'You can turn the car meanwhile.' };
  if (!any && list.kind === 'opencar') return { bold: 'Open car.', text: 'The cockpit is not a window: Anvil leaves it as it is.' };
  if (!any && list.kind === 'smooth') return { bold: 'No window lines here.', text: 'Choose where this car has windows.' };
  if (asks && !list.windows.some(waits)) return { bold: asks === 1 ? 'One window may not fit any more.' : `${WORDS[asks] ?? asks} windows may not fit any more.`, text: 'Nothing is closed. Look at the amber glass.' };
  if (asks) return { bold: `${WORDS[asks] ?? asks} window${asks === 1 ? ' needs' : 's need'} your answer.`, text: 'Amber glass stays closed until you say so.' };
  const used = list.windows.filter((w) => wanted(w) && w.make !== 'leave');
  if (used.some((w) => w.shut)) return { bold: used.some((w) => w.shut && w.make === 'open') ? 'Not every window is open.' : 'Not every window is painted.', text: 'The list says which one.' };
  if (used.length && used.every((w) => w.done && w.make === 'open')) return { bold: used.length === 1 ? 'This window is open.' : 'These windows are open.', text: used.length === 1 ? 'Click it to change it.' : 'Click one to change it.' };
  if (used.length && used.every((w) => w.done)) return { bold: used.length === 1 ? 'This window is done.' : 'These windows are done.', text: used.length === 1 ? 'Click it to change it.' : 'Click one to change it.' };
  return { bold: 'Is the blue glass right?', text: 'Click a window to change it.' };
}
const NO_BAND: Record<string, [string, string]> = {
  tape: ['masking tape lies beside it', 'where masking tape lies'],
  high: ['something stands up from the body beside it', 'where something stands up from the body'],
  close: ['the next window is too close', 'where the next window is too close'],
  edge: ['the body ends or turns away beside it', 'where the body ends or turns away'],
  skin: ['the body is a single skin there', 'where the body is a single skin'],
};
/** Which windows got no raised edge, or not all the way round, and why. (One that was not made at all has its own warning.) */
export function bandWords(bands: readonly BandMade[] | undefined): string[] {
  const out = new Map<string, string[]>(), seen = new Set<string>(), least = (b: BandMade) => (b.made ? (b.part ?? 1) : 0);
  for (const b of bands ?? []) {
    if (seen.has(b.id)) continue;
    seen.add(b.id);
    const all = bands!.filter((x) => x.id === b.id), bad = all.filter((x) => least(x) < 0.99 && !['off', 'crossed', 'shut', 'solid', 'small'].includes(x.why ?? '')).sort((x, y) => least(x) - least(y));
    if (!bad.length) continue;
    const none = least(bad[0]!) <= 0, why = NO_BAND[bad[0]!.why ?? '']?.[none ? 0 : 1], name = b.name.replace(' (mirrored)', ''), side = bad.length < all.length ? ' on one side' : '';
    const what = none ? `no raised edge${side}, ${why ?? 'it did not fit there'}` : `the raised edge${side} stops ${why ?? 'part of the way'}`;
    out.set(what, [...(out.get(what) ?? []), name]);
  }
  // (Windows with the same reason in one line.)
  return [...out].map(([what, names]) => `${names.map((x, i) => `${i ? (i === names.length - 1 ? ' and ' : ', ') : ''}${i ? x[0]!.toLowerCase() + x.slice(1) : x}`).join('')}: ${what}`);
}
/** A size in words, in the project's units. */
export type Size = (mm: number) => string;
const inMm: Size = (mm) => `${mm.toFixed(1)} mm`;
/** The step's warnings, each once: the engine says them for both sides of the car. */
export const onceEach = (warnings: readonly string[]): string[] => [...new Set(warnings.map((w) => w.replace(' (mirrored)', '')))];
/** The step's warnings for the panel. What the strip in a window did is told by its own line, so not "what stood on the glass" for it. */
export const panelWarnings = (list: WindowList, warnings: readonly string[]) => {
  const thin = list.windows.filter((w) => list.thin.includes(w.key)).map((w) => `${w.name}: what stood on the glass`);
  // (A window that is still closed has its own line in the list, which says why.)
  const shut = list.windows.filter((w) => w.shut).map((w) => `${w.name}:`);
  return onceEach(warnings).filter((w) => !thin.some((t) => w.startsWith(t)) && !shut.some((t) => w.startsWith(t)));
};
const OFF_CAR = 'Part of it lies beside the car, so it is not cut. Drag it onto the car.';
// Why a window that was to be cut is still closed: one reason, the one the cut gave.
function whyShut(list: WindowList, w: ListWindow): string {
  const said = (list.body.said ?? []).filter((t) => t.replace(' (mirrored)', '').startsWith(`${w.name}:`)).join(' ');
  const what = w.make === 'painted' ? 'painted' : 'cut';
  if (/not on the body/.test(said)) return OFF_CAR.replace('not cut', `not ${what}`);
  if (/Run Master Hollow again/.test(said)) return 'Master Hollow has not opened it. Run Master Hollow again.';
  if (/masking tape covers it, so/.test(said)) return `Masking tape covers it, so it is not ${what}. Take the tape off there.`;
  if (/cannot be made with this outline/.test(said)) return `It cannot be ${what} with this outline. Change the outline a little.`;
  if (/nothing to (cut|paint) here/.test(said)) return `There was nothing to ${what === 'cut' ? 'cut' : 'paint'} here. Move it onto the body.`;
  if (/is solid here|counts as solid here/.test(said)) return 'The body counts as solid there. Hollow it first, then this window can open.';
  if (/the outline crosses itself|fewer than three points/.test(said)) return `Its outline ${/crosses/.test(said) ? 'crosses itself' : 'is damaged'}, so it is not ${what}. Draw it again.`;
  if (/too small for a/.test(said)) return 'It is too small for glass on the outside. Make the overlap smaller.';
  return 'It is cut, but the car is still closed close behind it, for example by its own glass. Turn or move the window so it lies along the glass.';
}
/** Under the list, when Master Hollow opened windows. */
export const masterNote = (list: WindowList) => (list.body.hollow && list.windows.some((w) => w.opened.length) ? 'Master Hollow cut them. If you change one, Master Hollow runs again, which takes a moment.' : '');
/** Under the list, for each strip that goes. The page puts "Keep the strip" after it. */
export const stripNote = (list: WindowList, t: ListStrip, size: Size = inMm) => {
  const w = list.windows.find((x) => x.key === t.window), gone = !!w?.done;
  return `The thin strip in the ${t.name.toLowerCase()} (${size(t.width)}${gone ? '' : ', white on the car'}) ${gone ? 'was cut away too' : 'will be cut away too'}.`;
};
/** The choices on a window's own page. */
export function makeChoices(w: ListWindow): { make: WindowMake; text: string; hint: string }[] {
  const open = w.hole || w.opened.length > 0 || (w.done && w.make === 'open');
  return [
    { make: 'open', text: 'Cut open', hint: 'Cut through the wall, for real glass.' },
    { make: 'painted', text: open ? 'Close it, painted' : 'Painted', hint: w.hole ? 'Painted: the hole is closed, to paint.' : 'Painted: not cut, only a shallow dent to paint.' },
    { make: 'leave', text: 'Leave', hint: 'Leave: it stays as the model has it.' },
  ];
}

/** Body between this window and the next one. amber: only when the user's own change made it thinner. Null: far enough. */
export function thinnestTo(list: WindowList, w: ListWindow, outline: Outline | null = w.outline, least = 1.5, size: Size = inMm): { mm: number; other: string; text: string; amber: boolean } | null {
  if (!outline) return null;
  const on = (o: Outline, sides: Sides) => sidesOf(sides).map((k) => outlineCurve(outlineOn(o, k), 0.3));
  const gap = (a: Vec3[][], b: Vec3[][]) => Math.min(...a.flatMap((x) => b.flatMap((y) => x.map((p) => y.reduce((d, q) => Math.min(d, apart(p, q)), Infinity)))));
  const mine = on(outline, w.sides);
  let best: { mm: number; other: ListWindow; curves: Vec3[][] } | null = null;
  for (const x of list.windows) {
    if (x === w || x.key === w.key || !wanted(x) || !x.outline) continue;
    const curves = on(x.outline, x.sides), mm = covers(outline, x.outline) > 0.02 ? 0 : gap(mine, curves);
    if (mm < (best?.mm ?? least)) best = { mm, other: x, curves };
  }
  if (!best) return null;
  const name = best.other.name.toLowerCase(), was = w.found ? gap(on(w.found, w.sides), best.curves) : Infinity;
  const amber = !sameOutline(outline, w.found) && best.mm < was - 0.05;
  return { mm: best.mm, other: best.other.key, amber, text: best.mm < 0.05 ? `This window runs into the ${name}.` : `Only ${size(best.mm)} of body between this and the ${name}. Print with care.` };
}

// ------------------------------------------------------------ adding a window, and changing one

/** What a new window is, by where it sits and how it faces. bounds: of the car. */
export function roleFor(o: Outline, bounds: { min: Vec3; size: Vec3 }): WindowRole {
  const [x, y, z] = unit(o.normal), at = (middleOf(o.points)[0] - bounds.min[0]) / (bounds.size[0] || 1);
  if (Math.abs(y) >= Math.max(Math.abs(x), Math.abs(z))) return 'side';
  if (z > 0.985 && at > 0.3 && at < 0.7) return 'roof';
  // (The rear of the car has no windscreen, whichever way a louvre leans.)
  // (Nearly flat and not in the roof: the bonnet or the boot lid.)
  if (z > 0.97) return 'other';
  if (x < -0.2 && at < 0.6) return 'windscreen';
  if (x > 0.2 && at > 0.4) return 'rear';
  return at < 0.5 ? 'windscreen' : 'rear';
}
export interface NewWindow {
  outline: Outline;
  from: WindowFrom;
  /** The place it was asked for: this names it. */
  place?: WindowPlace | null;
  role?: WindowRole;
  name?: string;
  sides?: Sides;
  /** The middle of the suggestion it is made from. */
  guess?: Vec3;
  bounds?: { min: Vec3; size: Vec3 };
}
/** Add a window. A found one under it is unticked. key: the new window's. */
export function addWindow(list: WindowList, n: NewWindow): { choices: WindowChoices; key: string } {
  let c = clone(list.choices);
  const outline = tidy(n.outline);
  const under = list.windows.filter((w) => over(outline, w));
  // A car has one windscreen and one rear window: another one up front or behind is just a window.
  const guess = n.bounds ? roleFor(outline, n.bounds) : 'other', second = (guess === 'windscreen' || guess === 'rear') && list.windows.some((w) => w.role === guess && w.outline && w.state === 'ticked' && !under.includes(w));
  const role = n.place ?? n.role ?? (second ? 'other' : guess);
  for (const w of under) c = patch(c, w, { tick: false });
  let no = 1;
  while (c.windows.some((x) => x.id === `own${no}`)) no++;
  const base = n.name?.trim() || ROLE_NAMES[role], taken = new Set(list.windows.filter((w) => isWindow(w) && w.state !== 'off' && !under.includes(w)).map((w) => w.name));
  let name = base;
  for (let k = 2; taken.has(name); k++) name = `${base} ${k}`;
  const ys = outline.points.map((p) => p[1]), aside = Math.min(...ys) > 0.5 || Math.max(...ys) < -0.5;
  const sides = n.sides ?? (aside ? 'both' : 'centre');
  c.windows.push({ id: `own${no}`, at: middleOf(outline.points).map(fine) as Vec3, size: fine(sizeOf(outline)), role, own: true, from: n.from, tick: true, name, sides, outline, ...(n.guess ? { guess: n.guess.map(fine) as Vec3 } : {}) });
  c.none = c.none.filter((p) => p !== role);
  return { choices: c, key: `own${no}` };
}
const homeSideAt = (p: Vec3): Side => (Math.abs(p[1]) < 0.5 ? 'centre' : p[1] < 0 ? 'left' : 'right');
/** The outline of an edge that "windowat" gave; null when none fits it. */
export const outlineOfEdge = (e: EngineEdge): Outline | null => {
  const w = windowFromEdge(e);
  return w && outlineOf(w);
};
/** Take a clicked edge ("Use this edge"): a window of the list is ticked, any other edge is added. Null: it has no clean outline. */
export function useEdge(list: WindowList, e: EngineEdge & Partial<EngineWindow>, more: Omit<NewWindow, 'outline' | 'from'> = {}): { choices: WindowChoices; key: string } | null {
  const known = e.id ? list.windows.find((w) => idList(w).includes(e.id!)) : undefined;
  if (known?.outline) return { choices: tickWindow(list.choices, known, true), key: known.key };
  const outline = outlineOfEdge(e);
  return outline && addWindow(list, { role: e.role, name: more.place ? undefined : e.name, ...more, outline, from: 'click' });
}
/** Take another shape of the list's `others`. */
export const useShape = (list: WindowList, w: TracedWindow) => addWindow(list, { outline: outlineOf(w), from: 'found', role: w.role, name: w.name, sides: w.mirror ? 'both' : homeSideAt(w.centre) });

/** A window being changed: a copy. Nothing is saved before doneEdit. */
export interface WindowDraft {
  key: string;
  name: string;
  make: WindowMake;
  sides: Sides;
  outline: Outline;
  seat: GlassSeat;
  band?: boolean;
  apart: boolean;
}
export const startEdit = (w: ListWindow): WindowDraft => structuredClone({ key: w.key, name: w.name, make: w.make, sides: w.sides, outline: w.outline!, seat: w.seat, band: w.saved?.band, apart: !!w.saved?.apart });
export const editChanged = (w: ListWindow, d: WindowDraft) =>
  d.name.trim() !== w.name || d.make !== w.make || d.sides !== w.sides || d.band !== w.saved?.band || d.apart !== !!w.saved?.apart || JSON.stringify([d.seat.glass, d.seat.thick, d.seat.depth]) !== JSON.stringify([w.seat.glass, w.seat.thick, w.seat.depth]) || !sameOutline(d.outline, w.outline);
/** Done: the whole change as one new set of choices (so one undo step). A change is also a yes. */
export function doneEdit(list: WindowList, w: ListWindow, d: WindowDraft): WindowChoices {
  if (!editChanged(w, d)) return clone(list.choices);
  const outline = tidy(d.outline), change: Partial<SavedWindow> = {};
  if (d.name.trim() && d.name.trim() !== w.name) change.name = d.name.trim();
  if (d.make !== w.make) change.make = d.make === 'open' ? undefined : d.make;
  if (d.sides !== w.sides) change.sides = d.sides;
  change.glass = { ...d.seat };
  change.band = d.band;
  change.apart = d.apart || undefined;
  if (!sameOutline(outline, w.outline)) (change.outline = !w.own && sameOutline(outline, w.found) ? undefined : outline), (change.sides = d.sides);
  if (w.own) {
    if (change.outline) (change.at = middleOf(outline.points).map(fine) as Vec3), (change.size = fine(sizeOf(outline)));
  }
  change.tick = w.own || w.why ? true : undefined;
  return patch(list.choices, w, change);
}
/** Do two lists ask the same of the body? (Another name, or how a window's page works, changes nothing on the car.) */
export const sameCut = (a: WindowList, b: WindowList) => sameStep(stepWindows(a), stepWindows(b));
/** "It fits" for a window that stayed when the body changed: as it is now. */
export const windowStays = (c: WindowChoices, w: ListWindow) => patch(c, w, { tick: true });
/** "It fits" after the body changed: the outline laid on the body again by the page. */
export const windowFits = (c: WindowChoices, w: ListWindow, laid: Outline) => patch(c, w, { outline: tidy(laid), tick: true, ...(w.own ? { at: middleOf(laid.points).map(fine) as Vec3, size: fine(sizeOf(laid)) } : {}) });

export type ReadyKind = 'windscreen' | 'side' | 'rear' | 'round';
const turned = (r: number): [number, number][] => Array.from({ length: 8 }, (_, i) => { const a = ((i + 1) * Math.PI) / 4; return [r * Math.cos(a), r * Math.sin(a)]; });
// w: a share of the car's length (side, round, lamp) or width (screens); h: of its length. Points about 1 across.
const READY: Record<ReadyKind, { name: string; w: number; h: number; round: number; pts: [number, number][] }> = {
  windscreen: { name: 'Windscreen', w: 0.72, h: 0.13, round: 0.12, pts: [[-0.5, -0.5], [0, -0.58], [0.5, -0.5], [0.46, 0], [0.41, 0.5], [0, 0.55], [-0.41, 0.5], [-0.46, 0]] },
  side: { name: 'Side window', w: 0.18, h: 0.085, round: 0.12, pts: [[-0.5, -0.5], [0, -0.5], [0.5, -0.5], [0.48, 0], [0.42, 0.5], [0.06, 0.54], [-0.26, 0.46], [-0.4, 0]] },
  rear: { name: 'Rear window', w: 0.62, h: 0.11, round: 0.12, pts: [[-0.5, -0.5], [0, -0.55], [0.5, -0.5], [0.46, 0], [0.4, 0.5], [0, 0.55], [-0.4, 0.5], [-0.46, 0]] },
  round: { name: 'Window', w: 0.07, h: 0.07, round: 0.15, pts: turned(0.5) },
};
export const READY_KINDS = Object.keys(READY) as ReadyKind[];
/** A ready shape round a spot on the body (facing: of the body there), still flat: the page lays it on the body. size: of the car. */
export function readyOutline(kind: ReadyKind, at: Vec3, facing: Vec3, size: Vec3): Outline {
  const r = READY[kind], small = kind === 'round', f = unit(facing);
  const side = kind === 'side' || (small && Math.abs(f[1]) >= Math.max(Math.abs(f[0]), Math.abs(f[2])));
  // A screen faces straight along the car; a side window straight out of it.
  const centred = small && !side && Math.abs(at[1]) < 0.1 * r.w * size[0];
  const n = small ? (centred ? unit([f[0], 0, f[2]]) : f) : side ? unit(Math.abs(f[1]) < 0.15 ? [0, at[1] < 0 ? -1 : 1, 0.2] : [0, f[1], f[2]]) : unit(Math.abs(f[0]) < 0.15 ? [kind === 'rear' ? 1 : -1, 0, 1] : [f[0], 0, f[2]]);
  const middle: Vec3 = side || (small && !centred) || (!small && Math.abs(at[1]) > size[1] * 0.12) ? at : [at[0], 0, at[2]];
  // Across: towards the tail on the car's side, over the car elsewhere; up, along the glass.
  const e: Vec3 = side ? [1, 0, 0] : [0, 1, 0], across = unit([0, 1, 2].map((k) => e[k]! - dot(e, n) * n[k]!) as Vec3);
  const up = cross(n, across), sign = up[2] < -1e-9 || (Math.abs(up[2]) < 1e-9 && up[0] > 0) ? -1 : 1;
  const w = r.w * (side || small ? size[0] : size[1]), h = r.h * size[0];
  return tidy({ points: r.pts.map(([x, y]) => [0, 1, 2].map((k) => middle[k]! + across[k]! * x * w + up[k]! * sign * y * h) as Vec3), rounds: r.pts.map((_, i) => (i % 2 ? 0 : r.round * h)), normal: n });
}
/** The way the body lies under a shape: a plane through its points on the body, whatever a slat or a groove under the click does. */
export function facingThrough(points: readonly Vec3[], facing: Vec3): Vec3 {
  const f = planeOf(facing), P = points.map(f.flat), h = points.map((p) => dot(p, f.n));
  let w = points.map(() => 1), a = 0, b = 0;
  for (let pass = 0; pass < 6; pass++) {
    const W = w.reduce((s, x) => s + x, 0) || 1, mean = (g: (i: number) => number) => w.reduce((s, x, i) => s + x * g(i), 0) / W;
    const mx = mean((i) => P[i]![0]), my = mean((i) => P[i]![1]), mh = mean((i) => h[i]!);
    const xx = mean((i) => (P[i]![0] - mx) ** 2), yy = mean((i) => (P[i]![1] - my) ** 2), xy = mean((i) => (P[i]![0] - mx) * (P[i]![1] - my)), xh = mean((i) => (P[i]![0] - mx) * (h[i]! - mh)), yh = mean((i) => (P[i]![1] - my) * (h[i]! - mh)), det = xx * yy - xy * xy;
    if (!(det > 1e-9)) return unit(facing);
    a = (xh * yy - yh * xy) / det;
    b = (yh * xx - xh * xy) / det;
    // (Points far off it, over the roof or the boot, count less.)
    const off = P.map((p, i) => Math.abs(h[i]! - mh - a * (p[0] - mx) - b * (p[1] - my))), usual = [...off].sort((x, y) => x - y)[off.length >> 1]! + 0.05;
    w = off.map((d) => 1 / (1 + (d / (2 * usual)) ** 2));
  }
  return unit([0, 1, 2].map((k) => f.n[k]! - a * f.u[k]! - b * f.v[k]!) as Vec3);
}
/** What a ready shape is called and is; for a place (Put one on) use the place instead. */
export const readyRole = (kind: ReadyKind): WindowRole | undefined => (kind === 'windscreen' || kind === 'side' || kind === 'rear' ? kind : undefined);

// ------------------------------------------------------------ changing an outline
// All in the window's own flat plane: across and up as you see it, square on.
// A corner is counted 0, 1, 2 …; side k runs from corner k to the next. A change
// that would spoil the outline is refused: the same outline comes back, with why.

export interface Edit {
  outline: Outline;
  refused?: string;
}
/** The flat plane square to a facing: u to the right and v up, as seen from outside. */
export function planeOf(normal: Vec3) {
  const n = unit(normal);
  const u = Math.hypot(n[0], n[1]) > 0.02 ? unit(cross([0, 0, 1], n)) : ([0, 1, 0] as Vec3);
  const v = cross(n, u);
  return { u, v, n, flat: (p: Vec3): Vec2 => [dot(p, u), dot(p, v)] };
}
export const cornerCount = (o: Outline) => o.points.length / 2;
/** Where a mouse ray meets the plane through one of the outline's points (or its middle): the spot to give to the edits. */
export function rayInPlane(o: Outline, from: Vec3, dir: Vec3, through?: number): Vec2 | null {
  const f = planeOf(o.normal), p = through == null ? middleOf(o.points) : o.points[through]!, down = dot(dir, f.n);
  if (Math.abs(down) < 1e-3) return null;
  const t = (dot(p, f.n) - dot(from, f.n)) / down;
  return t < 0 ? null : f.flat([0, 1, 2].map((k) => from[k]! + t * dir[k]!) as Vec3);
}

// The outline taken flat: corners and middles, each with its height above the plane through them all.
interface Flat {
  c: Vec2[];
  m: Vec2[];
  hc: number[];
  hm: number[];
  r: number[];
}
function heightOf(o: Outline) {
  const f = planeOf(o.normal), P = o.points.map(f.flat), h = o.points.map((p) => dot(p, f.n)), n = P.length;
  const mx = P.reduce((q, p) => q + p[0], 0) / n, my = P.reduce((q, p) => q + p[1], 0) / n, mh = h.reduce((q, x) => q + x, 0) / n;
  let xx = 0, xy = 0, yy = 0, xh = 0, yh = 0;
  P.forEach(([x, y], i) => ((xx += (x - mx) ** 2), (xy += (x - mx) * (y - my)), (yy += (y - my) ** 2), (xh += (x - mx) * (h[i]! - mh)), (yh += (y - my) * (h[i]! - mh))));
  const det = xx * yy - xy * xy, a = det > 1e-9 ? (xh * yy - yh * xy) / det : 0, b = det > 1e-9 ? (yh * xx - xh * xy) / det : 0;
  return { f, P, h, at: ([x, y]: Vec2) => mh + a * (x - mx) + b * (y - my) };
}
function flatOf(o: Outline) {
  const { f, P, h, at } = heightOf(o), k = Array.from({ length: cornerCount(o) }, (_, i) => i), over = P.map((p, i) => h[i]! - at(p));
  const q: Flat = { c: k.map((i) => [...P[2 * i]!] as Vec2), m: k.map((i) => [...P[2 * i + 1]!] as Vec2), hc: k.map((i) => over[2 * i]!), hm: k.map((i) => over[2 * i + 1]!), r: k.map((i) => o.rounds[2 * i] ?? 0) };
  const area = areaOf(q);
  // (sign: which way round it runs)
  return { f, at, q, area, sign: Math.sign(area) || 1 };
}
function change(o: Outline, how: (q: Flat, sign: number) => string | undefined): Edit {
  const { f, at, q, area, sign } = flatOf(o);
  const why = how(q, sign) || wrong(q, area, o);
  if (why) return { outline: o, refused: why };
  const lift = (p: Vec2, d: number): Vec3 => {
    const w = at(p) + d;
    return [0, 1, 2].map((x) => fine(p[0] * f.u[x]! + p[1] * f.v[x]! + w * f.n[x]!)) as Vec3;
  };
  return { outline: { points: q.c.flatMap((c, i) => [lift(c, q.hc[i]!), lift(q.m[i]!, q.hm[i]!)]), rounds: q.r.flatMap((r) => [fine(Math.max(0, r)), 0]), normal: [...o.normal] as Vec3 } };
}
const curveIn = (q: Flat, rounds: boolean): Vec2[] => {
  const pts = q.c.flatMap((c, i): Vec3[] => [[c[0], c[1], 0], [q.m[i]![0], q.m[i]![1], 0]]);
  const long = pts.reduce((l, p, i) => l + apart(p, pts[(i + 1) % pts.length]!), 0);
  const l = roundedClosedCurve(pts, pts.map((_, i) => i % 2 === 0), rounds ? q.r.flatMap((r) => [r, 0]) : 0, Math.max(0.02, long / 140)).map((p): Vec2 => [p[0], p[1]]);
  return l.filter((p, i) => n2(sub2(p, l[(i + 1) % l.length]!)) > 1e-4);
};
const areaOf = (q: Flat) => curveIn(q, false).reduce((a, p, i, l) => a + (p[0] * l[(i + 1) % l.length]![1] - l[(i + 1) % l.length]![0] * p[1]) / 2, 0);
/** Does a closed line touch or cross itself. */
function crosses(l: readonly Vec2[], closed = true): boolean {
  const n = l.length, turn = (a: Vec2, b: Vec2, c: Vec2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const between = (a: Vec2, b: Vec2, c: Vec2) => Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++)
    for (let j = i + 2; j < last; j++) {
      if (closed && i === 0 && j === n - 1) continue;
      const a = l[i]!, b = l[(i + 1) % n]!, c = l[j]!, d = l[(j + 1) % n]!;
      const s1 = turn(a, b, c), s2 = turn(a, b, d), s3 = turn(c, d, a), s4 = turn(c, d, b);
      if (((s1 > 0 && s2 < 0) || (s1 < 0 && s2 > 0)) && ((s3 > 0 && s4 < 0) || (s3 < 0 && s4 > 0))) return true;
      if ((s1 === 0 && between(a, b, c)) || (s2 === 0 && between(a, b, d)) || (s3 === 0 && between(c, d, a)) || (s4 === 0 && between(c, d, b))) return true;
    }
  return false;
}
const CROSS = 'The outline would cross itself.', SMALL = 'The window would get too small.', NARROW = 'The window would get too narrow there.', CLOSE = 'Two corners would come together.';
const APART = 0.3;
function wrong(q: Flat, area: number, was: Outline): string | undefined {
  const all = [...q.c, ...q.m];
  if (all.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1])) || q.r.some((r) => !Number.isFinite(r))) return 'That is no place for it.';
  if (q.c.some((c, i) => q.c.some((d, j) => j > i && n2(sub2(c, d)) < APART))) return CLOSE;
  const now = areaOf(q);
  if (now * area < 0) return CROSS;
  if (Math.abs(now) < 0.5) return SMALL;
  const neck = neckOf(q);
  if (neck < 1) {
    // (One that was as narrow already may stay so.)
    const b = flatOf(was).q;
    if (q.c.length !== b.c.length || neck < 0.8 * neckOf(b)) return NARROW;
  }
  if (crosses(curveIn(q, false)) || crosses(curveIn(q, true))) {
    // (One that crossed already may be changed until it does not.)
    const before = flatOf(was).q;
    if (q.c.length !== before.c.length || !(crosses(curveIn(before, false)) || crosses(curveIn(before, true)))) return CROSS;
  }
  return undefined;
}
// How much room is left where a corner points into the window: its distance to the sides across from it, over the least that
// leaves a window there (1.5 mm, or a tenth of a small one). Without such a corner: no limit.
function neckOf(q: Flat): number {
  const n = q.c.length, size = Math.max(...q.c.flatMap((a) => q.c.map((b) => n2(sub2(a, b))))), least = Math.min(1.5, 0.1 * size), sign = Math.sign(areaOf(q)) || 1;
  let out = Infinity;
  q.c.forEach((c, i) => {
    const p = (i + n - 1) % n, one = ways(q.c[p]!, q.m[p]!, c).on, two = ways(c, q.m[i]!, q.c[(i + 1) % n]!).off;
    if (sign * (one[0] * two[1] - one[1] * two[0]) > -0.35) return;
    for (let k = 0; k < n; k++)
      if (k !== i && k !== p) for (let t = 0; t <= 1; t += 0.05) out = Math.min(out, n2(sub2(onSide(q.c[k]!, q.m[k]!, q.c[(k + 1) % n]!, t), c)) / least);
  });
  return out;
}
/** True when the outline is a proper one: at least 3 corners, never crossing itself. */
export function outlineOk(o: Outline): boolean {
  if (o.points.length < 6 || o.points.length % 2) return false;
  const { q, area } = flatOf(o);
  return Math.abs(area) >= 0.5 && !crosses(curveIn(q, false)) && !crosses(curveIn(q, true));
}

// Out of the window, square to the line from a to b.
const outward = (a: Vec2, b: Vec2, sign: number): Vec2 => {
  const d = sub2(b, a), l = n2(d) || 1;
  return [(sign * d[1]) / l, (-sign * d[0]) / l];
};
// A side's middle by its two corners: how far along, and how far out for its length.
const relOf = (a: Vec2, m: Vec2, b: Vec2) => {
  const d = sub2(b, a), l2 = d[0] ** 2 + d[1] ** 2 || 1, e = sub2(m, a);
  return { t: (e[0] * d[0] + e[1] * d[1]) / l2, k: (e[0] * d[1] - e[1] * d[0]) / l2 };
};
const putAt = (a: Vec2, b: Vec2, r: { t: number; k: number }): Vec2 => {
  const d = sub2(b, a);
  return [a[0] + r.t * d[0] + r.k * d[1], a[1] + r.t * d[1] - r.k * d[0]];
};
// The corners moved, each side keeps its form.
function moveTo(q: Flat, c: Vec2[]): undefined {
  const n = c.length, rel = q.m.map((m, i) => relOf(q.c[i]!, m, q.c[(i + 1) % n]!));
  q.c = c;
  q.m = rel.map((r, i) => putAt(c[i]!, c[(i + 1) % n]!, r));
}
const known = (o: Outline, i: number) => Number.isInteger(i) && i >= 0 && i < cornerCount(o);
const same = (o: Outline): Edit => ({ outline: o, refused: 'There is no such corner or side.' });

/** A dot dragged to a spot in the plane; its two sides follow. */
export const moveCorner = (o: Outline, corner: number, to: Vec2): Edit => (known(o, corner) ? change(o, (q) => moveTo(q, q.c.map((c, i) => (i === corner ? to : c)))) : same(o));
/** A bar dragged: the side goes square in or out by its part of the drag, with its two corners. */
export const moveSide = (o: Outline, side: number, by: Vec2): Edit =>
  known(o, side)
    ? change(o, (q, sign) => {
        const j = (side + 1) % q.c.length, out = outward(q.c[side]!, q.c[j]!, sign), d = by[0] * out[0] + by[1] * out[1];
        moveTo(q, q.c.map((c, i): Vec2 => (i === side || i === j ? [c[0] + d * out[0], c[1] + d * out[1]] : c)));
      })
    : same(o);
/** The whole window dragged. */
export const moveOutline = (o: Outline, by: Vec2): Edit => change(o, (q) => moveTo(q, q.c.map((c): Vec2 => [c[0] + by[0], c[1] + by[1]])));
/** How far a side bends out (mm; below 0: in). */
export function bendOf(o: Outline, side: number): number {
  return known(o, side) ? Math.round(outBy(o, side, null) * 1000) / 1000 : 0;
}
// How far out of a side's straight line a spot is (null: its own middle).
function outBy(o: Outline, side: number, at: Vec2 | null): number {
  const { q, sign } = flatOf(o), a = q.c[side]!, out = outward(a, q.c[(side + 1) % q.c.length]!, sign), e = sub2(at ?? q.m[side]!, a);
  return e[0] * out[0] + e[1] * out[1];
}
/** The bend typed in, mm outwards. */
export const bendSide = (o: Outline, side: number, mm: number): Edit =>
  known(o, side)
    ? change(o, (q, sign) => {
        const a = q.c[side]!, b = q.c[(side + 1) % q.c.length]!, out = outward(a, b, sign), t = Math.min(0.75, Math.max(0.25, relOf(a, q.m[side]!, b).t)), foot = putAt(a, b, { t, k: 0 });
        q.m[side] = [foot[0] + mm * out[0], foot[1] + mm * out[1]];
      })
    : same(o);
/** The yellow knob dragged to a spot: only square to the side counts. */
export const bendTo = (o: Outline, side: number, to: Vec2): Edit => (known(o, side) ? bendSide(o, side, outBy(o, side, to)) : same(o));
export const straightenSide = (o: Outline, side: number): Edit =>
  known(o, side) ? change(o, (q) => void (q.m[side] = putAt(q.c[side]!, q.c[(side + 1) % q.c.length]!, { t: 0.5, k: 0 }))) : same(o);

// A side is one bend: the parabola through its corner, its middle and the next corner.
const onSide = (a: Vec2, m: Vec2, b: Vec2, t: number): Vec2 => [0, 1].map((k) => a[k]! * (1 - t) * (1 - 2 * t) + 4 * m[k]! * t * (1 - t) + b[k]! * t * (2 * t - 1)) as Vec2;
/** "+ Corner here": on the side, at the spot nearest to `at` (left out: its middle). The outline stays as it was. The new corner is number side + 1. */
export const addCorner = (o: Outline, side: number, at?: Vec2): Edit =>
  known(o, side)
    ? change(o, (q) => {
        const j = (side + 1) % q.c.length, a = q.c[side]!, m = q.m[side]!, b = q.c[j]!;
        let t = 0.5;
        if (at) for (let i = 10, best = Infinity; i <= 90; i++) {
          const d = n2(sub2(onSide(a, m, b, i / 100), at));
          if (d < best) (best = d), (t = i / 100);
        }
        if (q.c.length >= 60) return 'That is enough corners.';
        const h = (x: number) => q.hc[side]! * (1 - x) * (1 - 2 * x) + 4 * q.hm[side]! * x * (1 - x) + q.hc[j]! * x * (2 * x - 1);
        const [h1, h2, h3] = [h(t / 2), h(t), h((1 + t) / 2)];
        q.c.splice(side + 1, 0, onSide(a, m, b, t));
        q.m.splice(side, 1, onSide(a, m, b, t / 2), onSide(a, m, b, (1 + t) / 2));
        q.hc.splice(side + 1, 0, h2);
        q.hm.splice(side, 1, h1, h3);
        q.r.splice(side + 1, 0, 0);
        return undefined;
      })
    : same(o);
// The way a side leaves its first corner and comes to its last.
const ways = (a: Vec2, m: Vec2, b: Vec2) => {
  const dir = (x: Vec2): Vec2 => { const l = n2(x) || 1; return [x[0] / l, x[1] / l]; };
  return { off: dir([4 * m[0] - 3 * a[0] - b[0], 4 * m[1] - 3 * a[1] - b[1]]), on: dir([a[0] - 4 * m[0] + 3 * b[0], a[1] - 4 * m[1] + 3 * b[1]]) };
};
/** "Remove corner": its two sides become one: straight, or still bent where the outline ran on smoothly. */
export const removeCorner = (o: Outline, corner: number): Edit =>
  !known(o, corner)
    ? same(o)
    : cornerCount(o) <= 3
      ? { outline: o, refused: 'A window needs at least 3 corners.' }
      : change(o, (q) => {
          const n = q.c.length, p = (corner + n - 1) % n, x = (corner + 1) % n;
          const a = q.c[p]!, c = q.c[corner]!, b = q.c[x]!, one = ways(a, q.m[p]!, c).on, two = ways(c, q.m[corner]!, b).off;
          let m = putAt(a, b, { t: 0.5, k: 0 }), h = (q.hc[p]! + q.hc[x]!) / 2;
          if (one[0] * two[0] + one[1] * two[1] > Math.cos(Math.PI / 6)) {
            // Halfway along what was there.
            const l1 = n2(sub2(c, a)), l2 = n2(sub2(b, c)), half = (l1 + l2) / 2;
            m = half <= l1 ? onSide(a, q.m[p]!, c, half / l1) : onSide(c, q.m[corner]!, b, (half - l1) / l2);
            h = q.hc[corner]!;
          }
          q.m[p] = m;
          q.hm[p] = h;
          for (const l of [q.c, q.m, q.hc, q.hm, q.r] as unknown[][]) l.splice(corner, 1);
        });

/** The most a corner can be rounded (the right end of its slider). */
export function mostRound(o: Outline, corner: number): number {
  const n = o.points.length, p = o.points[2 * corner]!;
  return Math.floor(0.94 * Math.min(apart(p, o.points[(2 * corner + 1) % n]!), apart(p, o.points[(2 * corner + n - 1) % n]!)) * 100) / 100;
}
const roundAt = (o: Outline, corners: readonly number[], mm: number): Edit => {
  const rounds = o.rounds.map((r, i) => (i % 2 === 0 && corners.includes(i / 2) ? fine(Math.min(Math.max(0, mm), mostRound(o, i / 2))) : r));
  return Number.isFinite(mm) ? change({ ...o, rounds }, () => undefined) : { outline: o, refused: 'That is no size.' };
};
/** One corner from sharp (0) to round. More than fits becomes the most that fits. */
export const roundCorner = (o: Outline, corner: number, mm: number): Edit => (known(o, corner) ? refuseTo(o, roundAt(o, [corner], mm)) : same(o));
/** "Make all like this". */
export const roundAll = (o: Outline, mm: number): Edit => refuseTo(o, roundAt(o, Array.from({ length: cornerCount(o) }, (_, i) => i), mm));
const refuseTo = (o: Outline, e: Edit): Edit => (e.refused ? { outline: o, refused: e.refused } : e);

/** Bigger (by > 0) or smaller: every side goes out or in by so many mm. */
export const growOutline = (o: Outline, by: number): Edit =>
  change(o, (q, sign) => {
    const n = q.c.length, w = q.c.map((c, i) => ways(c, q.m[i]!, q.c[(i + 1) % n]!)), old = q.c;
    const square = (d: Vec2): Vec2 => [sign * d[1], -sign * d[0]];
    const c = old.map((p, i): Vec2 => {
      const a = w[(i + n - 1) % n]!.on, b = w[i]!.off, na = square(a), nb = square(b), cos = a[0] * b[0] + a[1] * b[1];
      // Where the two sides meet once moved; a very sharp corner does not run away.
      const s1: Vec2 = [na[0] + nb[0], na[1] + nb[1]], f = by * Math.min(1 / Math.max(1e-6, 1 + cos), 3 / Math.max(1e-6, n2(s1)));
      const turn = sign * (a[0] * b[1] - a[1] * b[0]);
      if (q.r[i]! > 0) q.r[i] = Math.max(0.05, q.r[i]! + by * Math.sign(turn) * Math.min(3, Math.sqrt(Math.max(0, 1 - cos) / Math.max(1e-6, 1 + cos))));
      return [p[0] + f * s1[0], p[1] + f * s1[1]];
    });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, d = sub2(old[j]!, old[i]!), e = sub2(c[j]!, c[i]!);
      if (d[0] * e[0] + d[1] * e[1] <= 0) return SMALL;
      const out = outward(old[i]!, old[j]!, sign), m: Vec2 = [q.m[i]![0] + by * out[0], q.m[i]![1] + by * out[1]];
      // (Its place along the side stays what it was.)
      q.m[i] = putAt(c[i]!, c[j]!, { t: relOf(old[i]!, q.m[i]!, old[j]!).t, k: relOf(c[i]!, m, c[j]!).k });
    }
    q.c = c;
    return undefined;
  });

// ------------------------------------------------------------ both halves of a window in the middle

type Half = 'left' | 'right';
/** Does it lie across the middle of the car, about as far to the left as to the right? */
export function inMiddle(o: Outline): boolean {
  const y = o.points.map((p) => p[1]), lo = Math.min(...y), hi = Math.max(...y);
  return lo < -0.5 && hi > 0.5 && Math.abs(lo + hi) < 0.2 * (hi - lo);
}
/**
 * One half mirrored to the other. A corner within `near` of the middle of the car is its own partner.
 * The corners keep their numbers where there are as many as before. Null: it does not cross the middle once above and once below.
 */
export function sameHalves(o: Outline, from: Half, near = Math.max(0.3, 0.02 * sizeOf(o))): Outline | null {
  const n = cornerCount(o), s = from === 'left' ? -1 : 1, c = (i: number) => o.points[2 * ((i + n) % n)]!, m = (i: number) => o.points[2 * ((i + n) % n) + 1]!, r = (i: number) => o.rounds[2 * ((i + n) % n)] ?? 0;
  const side = (i: number) => (Math.abs(c(i)[1]) <= near ? 0 : Math.sign(c(i)[1]) * s), on = Array.from({ length: n }, (_, i) => i).filter((i) => side(i) > 0), starts = on.filter((i) => side(i - 1) <= 0);
  if (starts.length !== 1) return null;
  const a = starts[0]!, b = a + on.length - 1, level = (p: Vec3): Vec3 => [p[0], 0, p[2]];
  // Where a side runs over the middle: its top or its lowest point there.
  const over = (i: number): Vec3 => {
    const [p, q, e] = [c(i), m(i), c(i + 1)], at = (t: number) => [0, 1, 2].map((k) => p[k]! * (1 - t) * (1 - 2 * t) + 4 * q[k]! * t * (1 - t) + e[k]! * t * (2 * t - 1)) as Vec3;
    let lo = 0, hi = 1;
    for (let k = 0; k < 40; k++) { const t = (lo + hi) / 2; if (at(t)[1] * p[1] > 0) lo = t; else hi = t; }
    return level(at((lo + hi) / 2));
  };
  // Corner, its rounding, the middle of the side after it.
  const all: [Vec3, number, Vec3][] = [], last = side(b + 1) === 0, first = side(a - 1) === 0;
  for (let i = a; i < b; i++) all.push([c(i), r(i), m(i)]);
  if (last) all.push([c(b), r(b), m(b)], [level(c(b + 1)), r(b + 1), mirrorPoint(m(b))]);
  else all.push([c(b), r(b), over(b)]);
  for (let i = b; i > a; i--) all.push([mirrorPoint(c(i)), r(i), mirrorPoint(m(i - 1))]);
  if (first) all.push([mirrorPoint(c(a)), r(a), mirrorPoint(m(a - 1))], [level(c(a - 1)), r(a - 1), m(a - 1)]);
  else all.push([mirrorPoint(c(a)), r(a), over(a - 1)]);
  if (all.length < 3) return null;
  let turn = 0, least = Infinity;
  for (let t = 0; t < all.length; t++) {
    const d = all.length === n ? all.reduce((q, _, i) => q + apart(all[(i + t) % n]![0], c(i)), 0) : apart(all[t]![0], c(0));
    if (d < least - 1e-9) (least = d), (turn = t);
  }
  const l = all.map((_, i) => all[(i + turn) % all.length]!);
  return tidy({ points: l.flatMap(([p, , q]) => [p, q]), rounds: l.flatMap(([, x]) => [x, 0]), normal: [o.normal[0], 0, o.normal[2]] });
}
/** An outline ready to be changed on both halves at once, and which half and which of its points is changed. */
export interface Halves {
  outline: Outline;
  from: Half;
  /** Among its points: a corner is an even one, the middle of a side an odd one. */
  i: number;
}
const nearestPoint = (o: Outline, p: Vec3, odd: number) => {
  let best = odd;
  for (let i = odd; i < o.points.length; i += 2) if (apart(o.points[i]!, p) < apart(o.points[best]!, p)) best = i;
  return best;
};
/** The corner nearest to a spot. */
export const cornerAt = (o: Outline, p: Vec3) => nearestPoint(o, p, 0) / 2;
/** A window in the middle dragged as a whole: it stays in the middle, until it is dragged well to one side. */
export function moveInMiddle(o: Outline, by: Vec2): Edit {
  const free = moveOutline(o, by), y = o.points.map((p) => p[1]);
  return inMiddle(o) && inMiddle(free.outline) ? moveOutline(o, [-(Math.min(...y) + Math.max(...y)) / 2 / (planeOf(o.normal).u[1] || 1), by[1]]) : free;
}
/** Null: it is not one with two halves, and is changed as any other. */
export function asHalves(o: Outline, i: number): Halves | null {
  const p = inMiddle(o) ? o.points[i] : undefined, from: Half = p && p[1] > Math.max(0.3, 0.02 * sizeOf(o)) ? 'right' : 'left', outline = p && sameHalves(o, from);
  return outline ? { outline, from, i: nearestPoint(outline, p!, i % 2) } : null;
}
/** An outline with the spots of another that were laid on the body since: from as they were, to as they lie there. */
export function withLaid(o: Outline, from: Outline, to: Outline): Outline {
  let any = false;
  const points = o.points.map((p) => {
    const i = from.points.findIndex((q) => apart(p, q) < 1e-3), l = i < 0 ? p : to.points[i]!;
    any ||= apart(p, l) > 0;
    return l;
  });
  return any ? { ...o, points } : o;
}
/** The spot a corner is dragged to: one in the middle of the car stays there. */
export const aimFor = (h: Halves, to: Vec2): Vec2 => (h.i % 2 === 0 && h.outline.points[h.i]![1] === 0 ? [0, to[1]] : to);
/** A change made to one half (of h.outline), made to the other as well. moved: no corner came or went. */
export function bothHalves(h: Halves, e: Edit, moved = true): Edit {
  if (e.refused) return e;
  // (A corner in the middle of the car stays there, also when a side beside it is moved.)
  const middle = (p: Vec3, i: number): Vec3 => (moved && i % 2 === 0 && h.outline.points[i]![1] === 0 ? [p[0], 0, p[2]] : p);
  const outline = sameHalves({ ...e.outline, points: e.outline.points.map(middle) }, h.from, 0.001);
  if (moved && outline?.points.length !== h.outline.points.length) return { outline: h.outline, refused: CROSS };
  if (!outline) return { outline: h.outline, refused: 'A window needs at least 3 corners.' };
  const ok = change(outline, () => undefined);
  return ok.refused ? { outline: h.outline, refused: ok.refused } : { outline };
}

/** "The top", "the front" …: how a side is called. */
export function sideName(o: Outline, side: number): string {
  const { f, q, sign } = flatOf(o), d = outward(q.c[side]!, q.c[(side + 1) % q.c.length]!, sign);
  if (Math.abs(d[1]) >= Math.abs(d[0])) return d[1] > 0 ? 'the top' : 'the bottom';
  const x = d[0] * f.u[0], y = d[0] * f.u[1];
  return Math.abs(x) > Math.abs(y) ? (x < 0 ? 'the front' : 'the rear') : y < 0 ? 'the left' : 'the right';
}

// ------------------------------------------------------------ clicking the corners

/** The way a loop of points faces, on the same side as `facing` (the body's facing under the clicks). */
function facingOf(points: readonly Vec3[], facing: Vec3): Vec3 {
  let n: Vec3 = [0, 0, 0];
  points.forEach((p, i) => {
    const c = cross(p, points[(i + 1) % points.length]!);
    n = [n[0] + c[0], n[1] + c[1], n[2] + c[2]];
  });
  if (Math.hypot(...n) < 1e-6) return unit(facing);
  const u = unit(n);
  return dot(u, facing) < 0 ? ([-u[0], -u[1], -u[2]] as Vec3) : u;
}
/** The next clicked corner, or why it cannot go there. facing: of the body there. */
export function clickCorner(points: readonly Vec3[], p: Vec3, facing: Vec3): { points: Vec3[]; refused?: string } {
  const now = [...points];
  if (now.some((q) => apart(p, q) < APART)) return { points: now, refused: CLOSE };
  if (now.length >= 60) return { points: now, refused: 'That is enough corners.' };
  const next = [...now, [...p] as Vec3], f = planeOf(facing);
  return crosses(next.map(f.flat), false) ? { points: now, refused: CROSS } : { points: next };
}
/** Closing it with the green dot: straight sides and sharp corners, ready to bend and round. Null outline: not yet. */
export function finishCorners(points: readonly Vec3[], facing: Vec3): { outline: Outline | null; refused?: string } {
  if (points.length < 3) return { outline: null, refused: 'Click at least 3 corners.' };
  const all = points.flatMap((p, i): Vec3[] => [p, middleOf([p, points[(i + 1) % points.length]!])]);
  const o = tidy({ points: all, rounds: all.map(() => 0), normal: facingOf(points, facing) });
  const e = change(o, () => undefined);
  if (!e.refused && !outlineOk(o)) e.refused = CROSS;
  return e.refused ? { outline: null, refused: e.refused } : { outline: e.outline };
}
