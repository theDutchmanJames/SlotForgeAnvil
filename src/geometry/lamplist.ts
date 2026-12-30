// The Lamps panel's thinking, without the page: one list with every lamp of the car, what
// each becomes, which LED and lens fit, what the red button does next, and what goes to
// the engine ("lampfit", "lampglass" and the step "lamps", engine/src/lampmake.cpp).
// Everything here is a pure function: a change gives new choices, the old ones stay as they
// were, so undo is the project's. The user's answers (LampChoices) are kept in the project;
// the list is made again from them and the engine's "lampset" each time.
// Car frame, mm: X along (front low), Y across (centre line 0, left below it), Z up.
import { mirrorPoint } from './curve.ts';
import type { EngineLamp, FitAnswer, FitLamp, FitVerdict, GlassAnswer, GlassLampPart, LampSet, LampsInfo, LampsParams, LedSize, LedSpot, StepLamp } from './trace.ts';
import { coverOf, fineOutline, homeSide, middleOf, mirrorOutline, outlineCurve, planeOf, sameOutline, sizeOf } from './windowlist.ts';
import type { Line, Outline, Side, Sides } from './windowlist.ts';
import type { Carried, LaidOutline, LaidSpot, Turned } from '../engine-native/lay.ts';
import type { Vec3 } from './types.ts';

// ------------------------------------------------------------ what it works with

/** What a lamp becomes: the five choices of the panel. */
export type LampMake = 'glass' | 'glassled' | 'led' | 'lens' | 'paint';
export const MAKES: readonly LampMake[] = ['glass', 'glassled', 'led', 'lens', 'paint'];
export type LedKey = '1.8' | '3' | '5';
export const LED_KEYS: readonly LedKey[] = ['1.8', '3', '5'];
export type LampMark = 'dent' | 'line' | 'none';
export type PrintIn = 'resin' | 'fdm';
export type LampEnd = 'front' | 'rear';
export type LampRole = EngineLamp['role'];

/** What was said about a lamp, on one side. Left out: as Anvil would. */
export interface LampSay {
  make: LampMake;
  /** From "All lamps at once": the largest LED or lens that fits, and paint where glass is no use. Worked out each time. */
  auto?: true;
  led?: LedKey | 'own';
  /** "My own size". */
  own?: LedSize;
  /** LED without glass: a thin wall that glows, instead of an open hole. */
  glow?: true;
  /** The bought lens, mm wide. */
  lens?: number;
  /** It shines the same way as the surface, instead of straight ahead (or back). */
  aim?: 'surface';
  /** Degrees up. */
  tilt?: number;
  /** LED without glass: closed at the back, only the legs go through. */
  back?: 'closed';
  /** The whole lamp lights up, instead of a round spot. */
  whole?: true;
  /** Painted: how it is marked. Left out: a dent where the model has no edge, else nothing. */
  mark?: LampMark;
  /** There is tape on it; cut it anyway. */
  overTape?: true;
}
export type LampFrom = 'click' | 'shape' | 'corners';
export type LampAnswer = 'yes' | 'part' | 'corners';
type EdgeWhat = EngineLamp['edges'][number]['what'];

/** What the user said about one lamp, or one he added. */
export interface SavedLamp {
  /** The engine's id when it was said, or its own ("own1", "led1"). */
  id: string;
  /** Where it was (the left one of a pair) and how big: ids can shift. */
  at: Vec3;
  size: number;
  end: LampEnd;
  role?: LampRole;
  /** Its outline when it was said: it goes along when the body changes. */
  seen?: Outline;
  /** What Anvil called it then, so that it keeps its name in the list when it is not found again. */
  called?: string;
  /** Added by the user; led: only an LED, where there is no lamp. */
  own?: true;
  led?: true;
  from?: LampFrom;
  /** The sides it is on: an added one as the user wants it, one of the model as Anvil saw it when something was said about it. */
  sides?: Sides;
  /** An added LED: the way the body faces there. */
  normal?: Vec3;
  name?: string;
  /** Not a lamp. */
  not?: true;
  answer?: LampAnswer;
  /** Another edge of the model was taken: the whole lamp, a wider or a narrower one. */
  edge?: { what: EdgeWhat; size: number };
  /** The outline changed by hand, or an added lamp's; on one side of the car. */
  outline?: Outline;
  say?: Partial<Record<Side, LampSay>>;
  /** Kept with its old outline, as Anvil did not find it on the changed body. */
  carried?: true;
  /** The body changed: the user has to look whether it still fits. It stays meanwhile. */
  check?: true;
}
/** Everything chosen in the Lamps panel. Kept in the project; undo restores it. */
export interface LampChoices {
  lamps: SavedLamp[];
  /** "No lamps on this car". */
  none?: true;
  /** "Keep it solid, cut them now". */
  solid?: true;
  /** Only what was typed. */
  sizes?: Partial<LampSizes>;
  leds?: Partial<Record<LedKey, Partial<LedSize>>>;
  /** Round lamps are left as they are on the model. */
  uneven?: true;
  /** What the glass is printed in; left out: resin. */
  glassIn?: PrintIn;
  /** The last answers to "How did it fit?". */
  tried?: { led?: FitSaid; glass?: FitSaid };
  /** What Anvil had learned when the first lamp of this car was chosen: later cars do not change it. Left out: nothing. */
  start?: { room?: Record<string, number>; glassIn?: PrintIn };
}
export type FitSaid = 'tight' | 'fits' | 'loose';

/** Measurements for all lamps (mm). All but the last two go to the engine. */
export interface LampSizes {
  glass: number;
  room: number;
  glue: number;
  ledge: number;
  wall: number;
  lensDeep: number;
  lensRoom: number;
  holder: number;
  ledRoom: number;
  wires: number;
  skin: number;
  dent: number;
  line: number;
  box: number;
  wheel: number;
  /** An LED whose end lies deeper than this gives weak light. */
  deep: number;
  /** The thinnest glass that prints. */
  least: number;
}

/** What Anvil knows: what fits in each lamp, by its key, and what the step makes of all of them together, by theirs. See fitQuery and addFits. */
export interface LampFits {
  lamps: ReadonlyMap<string, KnownFit>;
  plans: ReadonlyMap<string, ReadonlyMap<string, PlannedLamp>>;
}
export type KnownFit = Omit<FitLamp, 'leds' | 'made' | 'led' | 'notes'> & { leds: Record<string, FitLamp['leds'][number]> };
/** What the step makes of one lamp, beside the others. led: null when it gets none, left out when the engine did not say. */
export interface PlannedLamp {
  made: boolean;
  led?: LedSpot | null;
  notes: string[];
}

/** The body as it is built now. */
export interface LampBody {
  /** It has a wall. */
  hollow: boolean;
  /** It is a skin without thickness: it needs a wall first, and only the Scan Hollow can make it. */
  skin?: true;
  waiting?: 'build' | 'look';
  /** From "windowset". */
  openCar?: boolean;
  /** What the body is printed in. */
  process: PrintIn;
  /** The page's own mark for the body before the lamps, so that what was asked of another is not used. */
  on?: string;
  /** A mark for the chassis on the car; none: only the body is checked. */
  chassis?: string | null;
  box?: { min: Vec3; size: Vec3 };
  /** The "lamps" step it was built with, and what that said. */
  step?: LampsParams | null;
  info?: LampsInfo | null;
  /** The glassKey of the glass that was saved, and whether the car was saved as it is now. */
  glassSaved?: string | null;
  carSaved?: boolean;
  /** It was saved, and changed since. */
  carWas?: boolean;
}
export interface ListMore {
  memory?: LampMemory | null;
  /** The answer to glassQuery, with the key it was asked with. */
  glass?: ({ key: string } & GlassAnswer) | null;
  /** The last list that knew everything: what it knew shows until the new answer is there. */
  before?: LampList | null;
}

/** ask: a question first; choose: nothing chosen; blocked: what was chosen does not fit; plain: painted, nothing to cut;
 *  make: to be made; changed: made, but asked differently since; failed: the engine did not make it. */
export type LampState = 'ask' | 'choose' | 'blocked' | 'plain' | 'make' | 'made' | 'changed' | 'failed';
export interface EdgeChoice {
  what: EdgeWhat;
  size: number;
  by: Partial<Record<Side, Outline>>;
}
/** A lamp on one side of the car. */
export interface LampSide {
  side: Side;
  /** Its id in the step. */
  id: string;
  outline: Outline | null;
  /** The outline as a closed line, to draw and to cut; an LED has none. */
  curve: Vec3[];
  at: Vec3;
  normal: Vec3;
  /** As it was said. */
  said: LampSay | null;
  /** What it becomes: the sizes filled in, "All lamps at once" worked out. */
  say: LampSay | null;
  /** Why it became something else than "All lamps at once" asked. cut: the engine cannot make it so, see no. */
  why: 'narrow' | 'noled' | 'tight' | 'nolens' | 'cut' | null;
  /** The last answer for it. fresh: it is of the lamp as it is now. */
  fit: KnownFit | null;
  fresh: boolean;
  fitKey: string;
  /** All of it is to light up: what fits in it with a round spot. */
  spot: KnownFit | null;
  /** over: it lies over another lamp that is made. cut: the engine cannot make it like this, see no. */
  blocked: 'led' | 'lens' | 'over' | 'cut' | null;
  /** The engine's reasons for blocked and why. */
  no: string[];
  /** Those reasons only show beside the other lamps. */
  beside: boolean;
  /** What the step makes of it, beside the others. */
  plan: PlannedLamp | null;
  /** What the engine has to do; null: nothing. */
  step: StepLamp | null;
  /** The body has it just so. */
  done: boolean;
  /** The body has something else here, made before. */
  old: boolean;
  /** Asked just so, but the engine did not make it. */
  missed: boolean;
  /** Made just so, but with the chassis in another place: it would become something else now. */
  moved: boolean;
  /** What the engine says about it: of the body when it is made just so, else of what it would become. */
  notes: string[];
  /** Where its LED really comes; null: it has none, undefined: not known. */
  lit?: LedSpot | null;
}
/** One row of the list: a pair is one, a lamp in the middle is alone. */
export interface LampRow {
  key: string;
  kind: 'lamp' | 'led';
  end: LampEnd;
  role: LampRole;
  /** "Headlights"; one: "Headlight". */
  name: string;
  one: string;
  sides: Sides;
  on: LampSide[];
  state: LampState;
  ask: Ask | null;
  /** Left and right become something else. */
  apart: boolean;
  /** The lamp this one runs into. */
  over?: string;
  own: boolean;
  /** The model has an edge there. */
  edge: boolean;
  /** Already a hole in the model. */
  hole: boolean;
  /** That hole is only a hollow, closed at the back: an LED can go in through its floor. */
  floor: boolean;
  changed: boolean;
  /** Other edges to take, and spots where the found one is not clear. */
  edges: EdgeChoice[];
  doubt: Vec3[];
  saved: SavedLamp | null;
  centre: Vec3;
  size: number;
}
export interface LampList {
  kind: 'looking' | 'none' | 'empty' | 'lamps';
  rows: LampRow[];
  /** What the user said is no lamp: to put back. */
  nots: LampRow[];
  sizes: LampSizes;
  leds: Record<LedKey, LedSize>;
  /** An answer of "lampfit" is still needed for what is chosen. */
  checking: boolean;
  /** The lamps to ask about together: what does the step make of them? */
  together: StepLamp[] | null;
  body: LampBody;
  choices: LampChoices;
  glass: ListMore['glass'];
  fits: LampFits | null;
}

// ------------------------------------------------------------ small sums

const apart = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const fine = (v: number) => Math.round(v * 1e4) / 1e4;
const fine3 = (p: Vec3) => p.map(fine) as Vec3;
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const shifted = (o: Outline, by: Vec3): Outline => ({ ...o, points: o.points.map((p) => plus(p, by)) });
const sidesOf = (s: Sides): Side[] => (s === 'both' ? ['left', 'right'] : [s]);
const sideAt = (p: Vec3): Side => (Math.abs(p[1]) < 0.5 ? 'centre' : p[1] < 0 ? 'left' : 'right');
const clone = <T,>(c: T): T => structuredClone(c);
// A short name for a long text.
export function shortMark(text: string): string {
  let a = 5381, b = 52711;
  for (let i = 0; i < text.length; i++) (a = (a * 33) ^ text.charCodeAt(i)), (b = (b * 31) ^ text.charCodeAt(i));
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
const cap = (s: string) => s.slice(0, 1).toUpperCase() + s.slice(1);
const lower = (s: string) => s.slice(0, 1).toLowerCase() + s.slice(1);
/** A size in words, in the project's units. digits: for mm. */
export type LampLength = (mm: number, digits?: number) => string;
const inMm: LampLength = (mm, digits = 1) => `${Number(mm.toFixed(digits))} mm`;
const bare = (t: string) => t.replace(/ \D+$/, '');

// ------------------------------------------------------------ sizes

const RESIN: LampSizes = { glass: 0.8, room: 0.1, glue: 0.1, ledge: 0.6, wall: 0.6, lensDeep: 0.8, lensRoom: 0.1, holder: 0.8, ledRoom: 0.1, wires: 5, skin: 0.4, dent: 0.3, line: 0.4, box: 4, wheel: 0, deep: 8, least: 0.5 };
// (A nozzle of 0.4 lays no thinner walls, and its holes come out smaller. First guesses: nobody has printed these yet.)
const FILAMENT: Partial<LampSizes> = { room: 0.15, ledge: 0.8, wall: 0.8, lensRoom: 0.15, holder: 1.2, ledRoom: 0.15, dent: 0.4, line: 0.6 };
/** The starting sizes: by what the body is printed in, and the glass. */
export const lampSizes = (body: PrintIn, glass: PrintIn = 'resin'): LampSizes => ({ ...RESIN, ...(body === 'fdm' ? FILAMENT : {}), ...(glass === 'fdm' ? { glass: 1, room: 0.15, least: 0.8 } : {}) });
/** Starting values: makers differ. */
export const LEDS: Record<LedKey, LedSize> = {
  '1.8': { d: 1.8, length: 3.5, collar: 2.5, collarLong: 1 },
  '3': { d: 3, length: 5.5, collar: 3.8, collarLong: 1 },
  '5': { d: 5, length: 8.5, collar: 5.8, collarLong: 1 },
};
const RANGE: Record<keyof LampSizes, [number, number]> = {
  glass: [0.2, 5], room: [0, 1], glue: [0, 1], ledge: [0, 5], wall: [0.2, 5], lensDeep: [0.1, 10], lensRoom: [0, 1], holder: [0.2, 5], ledRoom: [0, 1], wires: [0, 50], skin: [0.1, 3], dent: [0.05, 3], line: [0.1, 5], box: [0.5, 30], wheel: [0, 60], deep: [0, 60], least: [0.05, 5],
};
const LED_RANGE: Record<keyof LedSize, [number, number]> = { d: [0.5, 12], length: [0.5, 30], collar: [0.5, 15], collarLong: [0, 5] };
/** How far an LED can be tilted (degrees), and how wide a bought lens can be (mm). */
export const TILTS: readonly [number, number] = [-30, 30];
export const LENSES: readonly [number, number] = [0.5, 30];
// The engine takes the collar no smaller than the LED, and no longer than this part of it.
const COLLAR_PART = 0.6;
const wholeLed = (l: LedSize): LedSize => ({ ...l, collar: Math.max(l.d, l.collar), collarLong: Math.min(l.collarLong, Math.round(l.length * COLLAR_PART * 1000) / 1000) });
export const SIZE_NAMES = Object.keys(RANGE) as (keyof LampSizes)[];
const LED_NAMES = Object.keys(LED_RANGE) as (keyof LedSize)[];
export const sizeRange = (name: keyof LampSizes) => RANGE[name];
/** What can be typed for this LED: its collar goes by the LED itself. */
export const ledRange = (name: keyof LedSize, led: LedSize): [number, number] => (name === 'collar' ? [led.d, LED_RANGE.collar[1]] : name === 'collarLong' ? [0, Math.min(LED_RANGE.collarLong[1], led.length * COLLAR_PART)] : LED_RANGE[name]);
// (An end of the range as it is shown in inches, 0.0394 for 1 mm, is that end.)
const SLACK = 0.002;
export const within = (v: unknown, [lo, hi]: readonly [number, number]): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= lo - SLACK && v <= hi + SLACK ? Math.round(Math.min(hi, Math.max(lo, v)) * 1000) / 1000 : null);
export const sizeIn = (name: keyof LampSizes, v: unknown) => within(v, RANGE[name]);
// raw: untrusted (a file, the library).
function cleanNumbers<K extends string>(raw: any, names: readonly K[], range: Record<K, [number, number]>): Partial<Record<K, number>> {
  const out: Partial<Record<K, number>> = {};
  for (const k of names) {
    const v = raw && typeof raw === 'object' ? within(raw[k], range[k]) : null;
    if (v != null) out[k] = v;
  }
  return out;
}
const full = (o: object | undefined) => !!o && Object.keys(o).length > 0;

/** What the app remembers from car to car. */
export interface LampMemory {
  /** What all lamps became last: the next car starts with it. */
  last: LampMake | null;
  /** The rooms that did fit, by print. */
  room: Record<string, number>;
  glassIn: PrintIn;
}
// raw: untrusted, read from the app's own storage.
export function cleanLampMemory(raw: any): LampMemory {
  const r = raw && typeof raw === 'object' ? raw : {}, room: Record<string, number> = {};
  for (const k of ['led resin', 'led fdm', 'glass resin', 'glass fdm']) {
    const v = within(r.room?.[k], [0, 1]);
    if (v != null) room[k] = v;
  }
  return { last: MAKES.includes(r.last) ? r.last : null, room, glassIn: r.glassIn === 'fdm' ? 'fdm' : 'resin' };
}
/** Nothing was said about this car yet: it starts with what Anvil has learned. After that it keeps its own sizes. */
function begun(c: LampChoices | null | undefined, m: LampMemory | null | undefined): LampChoices {
  if (c && (c.lamps.length || Object.keys(c).some((k) => k !== 'lamps' && k !== 'start'))) return c;
  const start = { ...(m && full(m.room) ? { room: { ...m.room } } : {}), ...(m?.glassIn === 'fdm' ? { glassIn: m.glassIn } : {}) };
  return full(start) ? { lamps: [], start } : newLampChoices();
}
/** What the glass of this car is printed in. */
export const glassPrint = (c: LampChoices): PrintIn => c.glassIn ?? c.start?.glassIn ?? 'resin';
const roomName = (what: 'led' | 'glass', body: PrintIn, glass: PrintIn) => (what === 'led' ? `led ${body}` : `glass ${glass}`);
/** The sizes in use: the starting ones, then what was learned before this car, then what was typed for it. */
export function sizesNow(c: LampChoices, process: PrintIn): LampSizes {
  const glassIn = glassPrint(c), z = lampSizes(process, glassIn), room = c.start?.room;
  z.ledRoom = room?.[roomName('led', process, glassIn)] ?? z.ledRoom;
  z.room = room?.[roomName('glass', process, glassIn)] ?? z.room;
  return { ...z, ...c.sizes };
}
export const ledsNow = (c: LampChoices): Record<LedKey, LedSize> => Object.fromEntries(LED_KEYS.map((k) => [k, wholeLed({ ...LEDS[k], ...c.leds?.[k] })])) as Record<LedKey, LedSize>;
/** A size typed for this car; null: the starting one again. */
export function setSize(c: LampChoices, name: keyof LampSizes, mm: number | null): LampChoices {
  const out = clone(c), v = mm == null ? null : sizeIn(name, mm);
  if (mm != null && v == null) return out;
  const { [name]: _, ...rest } = out.sizes ?? {};
  out.sizes = v == null ? rest : { ...rest, [name]: v };
  if (!full(out.sizes)) delete out.sizes;
  return out;
}
export function setLedSize(c: LampChoices, led: LedKey, name: keyof LedSize, mm: number | null): LampChoices {
  const out = clone(c), v = mm == null ? null : within(mm, LED_RANGE[name]);
  if (mm != null && v == null) return out;
  const { [name]: _, ...rest } = out.leds?.[led] ?? {}, one = v == null ? rest : { ...rest, [name]: v }, { [led]: _2, ...others } = out.leds ?? {};
  out.leds = full(one) ? { ...others, [led]: one } : others;
  if (!full(out.leds)) delete out.leds;
  return out;
}
/** "Make round lamps truly round". */
export const setRound = (c: LampChoices, on: boolean): LampChoices => {
  const { uneven: _, ...rest } = clone(c);
  return on ? rest : { ...rest, uneven: true };
};
/** "Print the glass in". Remember it for the next car too: { ...memory, glassIn }. */
export const setGlassIn = (c: LampChoices, glassIn: PrintIn): LampChoices => ({ ...clone(c), glassIn });

const STEP = 0.05;
/**
 * "How did the LED fit?" and "How did the glass fit?": more or less room, for this car (so undo takes it
 * back) and in what the app remembers. Null: there is no room left to take away.
 */
export function howItFitted(list: LampList, memory: LampMemory, what: 'led' | 'glass', said: FitSaid): { choices: LampChoices; memory: LampMemory } | null {
  const k = what === 'led' ? 'ledRoom' : 'room', now = list.sizes[k];
  if (said === 'loose' && now <= 0.001) return null;
  const to = Math.round(Math.min(1, Math.max(0, now + (said === 'tight' ? STEP : said === 'loose' ? -STEP : 0))) * 1000) / 1000;
  const c = clone(list.choices);
  c.sizes = { ...c.sizes, [k]: to };
  c.tried = { ...c.tried, [what]: said };
  return { choices: c, memory: { ...memory, room: { ...memory.room, [roomName(what, list.body.process, glassPrint(c))]: to } } };
}

/** A saved set of the user's own sizes. */
export interface LampSizeSet {
  sizes: Partial<LampSizes>;
  leds: Partial<Record<LedKey, Partial<LedSize>>>;
  glassIn: PrintIn;
}
function cleanLeds(raw: any): NonNullable<LampChoices['leds']> {
  const out: NonNullable<LampChoices['leds']> = {};
  for (const k of LED_KEYS) {
    const one = cleanNumbers(raw?.[k], LED_NAMES, LED_RANGE);
    if (full(one)) out[k] = one;
  }
  return out;
}
// raw: untrusted, from the library.
export const readLampSet = (raw: any): LampSizeSet | null => (raw && typeof raw === 'object' && !Array.isArray(raw) ? { sizes: cleanNumbers(raw.sizes, SIZE_NAMES, RANGE), leds: cleanLeds(raw.leds), glassIn: raw.glassIn === 'fdm' ? 'fdm' : 'resin' } : null);
/** "Save as new": all sizes as they are now, so the set is the same on every car. */
export const setToSave = (list: LampList): LampSizeSet => clone({ sizes: list.sizes, leds: list.leds, glassIn: glassPrint(list.choices) });
/** Use a saved set; null: the usual sizes again. */
export function useLampSet(c: LampChoices, set: LampSizeSet | null): LampChoices {
  const { sizes: _, leds: _2, glassIn: _3, tried: _4, ...rest } = clone(c);
  return set ? { ...rest, ...(full(set.sizes) ? { sizes: { ...set.sizes } } : {}), ...(full(set.leds) ? { leds: clone(set.leds) } : {}), glassIn: set.glassIn } : rest;
}
/** The saved set the sizes are of now: its id, 'usual', or '' when they are of none. */
export function setNow(list: LampList, sets: readonly (LampSizeSet & { id: string })[]): string {
  const same = (s: LampSizeSet) => {
    const c = useLampSet(list.choices, s), z = sizesNow(c, list.body.process), l = ledsNow(c);
    return SIZE_NAMES.every((k) => z[k] === list.sizes[k]) && LED_KEYS.every((k) => LED_NAMES.every((n) => l[k][n] === list.leds[k][n]));
  };
  return sets.find(same)?.id ?? (!full(list.choices.sizes) && !full(list.choices.leds) ? 'usual' : '');
}

// ------------------------------------------------------------ the user's answers

export const newLampChoices = (): LampChoices => ({ lamps: [] });
const SAFE_ID = /^[\w+~-]+$/;

/** Read back from a project file or this device: what is damaged is left out. Null: nothing was chosen. */
export function cleanLampChoices(d: unknown): LampChoices | null {
  // untrusted: checked here, field by field.
  const q = d as any;
  if (!q || typeof q !== 'object' || Array.isArray(q)) return null;
  const good = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e5;
  const vec = (v: any): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(good);
  const oneOf = <T extends string>(v: unknown, l: readonly T[]) => (l.includes(v as T) ? (v as T) : undefined);
  const outline = (o: any): Outline | undefined =>
    o && Array.isArray(o.points) && o.points.length >= 6 && o.points.length <= 400 && o.points.length % 2 === 0 && o.points.every(vec) && vec(o.normal) && Math.hypot(...(o.normal as Vec3)) > 0.01
      ? fineOutline({ points: o.points, rounds: o.points.map((_: Vec3, i: number) => (good(o.rounds?.[i]) ? o.rounds[i] : 0)), normal: o.normal })
      : undefined;
  const ledOf = (l: any): LedSize | undefined => {
    const n = cleanNumbers(l, LED_NAMES, LED_RANGE);
    return n.d != null && n.length != null ? wholeLed({ d: n.d, length: n.length, collar: n.collar ?? n.d, collarLong: n.collarLong ?? 1 }) : undefined;
  };
  const sayOf = (s: any): LampSay | undefined => {
    const make = oneOf(s?.make, MAKES);
    if (!make) return undefined;
    const own = ledOf(s.own), led = oneOf(s.led, [...LED_KEYS, 'own'] as const), lens = within(s.lens, LENSES), tilt = within(s.tilt, TILTS);
    return tidySay({ make, auto: s.auto === true || undefined, led: led === 'own' && !own ? undefined : led, own, glow: s.glow === true || undefined, lens: lens ?? undefined, aim: oneOf(s.aim, ['surface'] as const), tilt: tilt || undefined, back: oneOf(s.back, ['closed'] as const), whole: s.whole === true || undefined, mark: oneOf(s.mark, ['dent', 'line', 'none'] as const), overTape: s.overTape === true || undefined } as LampSay);
  };
  const c = newLampChoices();
  for (const s of Array.isArray(q.lamps) ? q.lamps : []) {
    const end = oneOf(s?.end, ['front', 'rear'] as const);
    if (!s || typeof s.id !== 'string' || !s.id || s.id.length > 60 || !vec(s.at) || !good(s.size) || !(s.size > 0) || !end) continue;
    const shape = outline(s.outline), led = s.own === true && s.led === true;
    if ((s.own === true && !led && !shape) || (led && !vec(s.normal))) continue;
    const say = Object.fromEntries((['left', 'right', 'centre'] as const).flatMap((k) => { const v = sayOf(s.say?.[k]); return v ? [[k, v]] : []; })) as SavedLamp['say'];
    const what = oneOf<EdgeWhat>(s.edge?.what, ['wider', 'narrower', 'whole']);
    const one = tidyLamp({
      // (The id becomes the name of the row and its buttons; a lamp of the model is found by its place.)
      id: s.own === true && (!SAFE_ID.test(s.id) || c.lamps.some((x) => x.id === s.id)) ? freeId(c, led ? 'led' : 'own') : SAFE_ID.test(s.id) ? s.id : 'lamp',
      at: [...s.at] as Vec3,
      size: s.size,
      end,
      role: oneOf<LampRole>(s.role, ['headlamp', 'taillamp', 'frontlamp', 'rearlamp']),
      seen: outline(s.seen),
      own: s.own === true || undefined,
      led: led || undefined,
      from: oneOf<LampFrom>(s.from, ['click', 'shape', 'corners']),
      sides: oneOf<Sides>(s.sides, ['both', 'left', 'right', 'centre']),
      normal: led ? unit(s.normal) : undefined,
      called: s.own !== true && typeof s.called === 'string' && s.called.trim() ? s.called.trim().slice(0, 60) : undefined,
      name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 60) : undefined,
      not: s.not === true || undefined,
      answer: oneOf<LampAnswer>(s.answer, ['yes', 'part', 'corners']),
      edge: what && good(s.edge.size) && s.edge.size > 0 ? { what, size: s.edge.size } : undefined,
      outline: led ? undefined : shape,
      say,
      carried: s.carried === true || undefined,
      check: s.check === true || undefined,
    } as SavedLamp);
    if (one && !(one.own && c.lamps.some((x) => x.own && !!x.led === !!one.led && apart(x.at, one.at) < 1e-3))) c.lamps.push(one);
  }
  if (q.none === true) c.none = true;
  if (q.solid === true) c.solid = true;
  if (q.uneven === true) c.uneven = true;
  const glassIn = oneOf(q.glassIn, ['resin', 'fdm'] as const), sizes = cleanNumbers(q.sizes, SIZE_NAMES, RANGE), leds = cleanLeds(q.leds);
  if (glassIn) c.glassIn = glassIn;
  if (full(sizes)) c.sizes = sizes;
  if (full(leds)) c.leds = leds;
  const tried = Object.fromEntries((['led', 'glass'] as const).flatMap((k) => { const v = oneOf<FitSaid>(q.tried?.[k], ['tight', 'fits', 'loose']); return v ? [[k, v]] : []; }));
  if (full(tried)) c.tried = tried;
  if (!c.lamps.length && Object.keys(c).length < 2) return null;
  const { room, glassIn: first } = cleanLampMemory(q.start), start = { ...(full(room) ? { room } : {}), ...(first === 'fdm' ? { glassIn: first } : {}) };
  if (full(start)) c.start = start;
  return c;
}
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const tidySay = (s: LampSay): LampSay => defined(s);
// A saved lamp without what no longer says anything; null: nothing is left.
function tidyLamp(s: SavedLamp): SavedLamp | null {
  const q = defined(s);
  if (q.say && !full(q.say)) delete q.say;
  return q.own || (['say', 'not', 'answer', 'edge', 'outline', 'check', 'name'] as const).some((k) => k in q) ? q : null;
}
const isSaved = (a: SavedLamp, b: SavedLamp) => a.id === b.id && apart(a.at, b.at) < 1e-3;

// One lamp's answers changed; all others stay as they are.
function patch(c: LampChoices, r: LampRow, change: Partial<SavedLamp>): LampChoices {
  const out = clone(c), shape = r.on[0]!.outline;
  const base: SavedLamp = r.own || r.saved?.carried ? { ...r.saved! } : { ...(r.saved ?? {}), id: r.key, at: fine3(r.centre), size: fine(r.size), end: r.end, role: r.role, sides: r.sides, called: r.saved?.name ? r.saved.called : r.one.replace(/ \d+$/, ''), ...(shape ? { seen: fineOutline(shape) } : {}) };
  const next = tidyLamp(clone({ ...base, ...change })), at = r.saved ? out.lamps.findIndex((s) => isSaved(s, r.saved!)) : -1;
  // (An added one that was taken off meanwhile stays off.)
  if (at < 0 && (r.own || r.saved?.carried)) return out;
  if (at >= 0) out.lamps.splice(at, 1, ...(next ? [next] : []));
  else if (next) out.lamps.push(next);
  delete out.none;
  return out;
}
/** The sides a change is for: 'both' is all the lamp has. */
const forSides = (r: LampRow, sides: Sides) => r.on.filter((s) => sides === 'both' || s.side === sides || s.side === 'centre');
export const rowOf = (list: LampList, key: string | null | undefined) => list.rows.find((r) => r.key === key) ?? null;

/**
 * What a lamp becomes, or one of its settings (null takes a setting back). sides: "Both sides", "Left only", "Right only".
 * Choosing for a lamp in doubt is an answer too. A setting for a lamp without a choice changes nothing.
 */
export function setLamp(list: LampList, r: LampRow, sides: Sides, change: { [K in keyof LampSay]?: LampSay[K] | null }): LampChoices {
  const say: NonNullable<SavedLamp['say']> = { ...r.saved?.say };
  let any = false;
  for (const s of forSides(r, sides)) {
    const now = s.said, make = change.make ?? now?.make;
    if (!make) continue;
    any = true;
    // (Anything changed for a lamp itself is a choice of the user's own, no longer worked out by "All lamps at once": it keeps what it
    // showed. Only which LED can light up all of it is still to be seen.)
    const mine = Object.keys(change).some((k) => k !== 'overTape'), shown = 'make' in change || 'whole' in change || !s.say ? {} : { ...(s.say.led ? { led: s.say.led } : {}), ...(s.say.lens ? { lens: s.say.lens } : {}) };
    const from: LampSay | null = mine && now?.auto && s.say ? { ...now, ...shown, make: s.say.make } : now;
    const next: Record<string, unknown> = { ...from, make, ...change };
    if (change.make == null) next.make = from?.make ?? make;
    if (mine) delete next.auto;
    for (const k of Object.keys(next)) if (next[k] == null) delete next[k];
    if (next.led === 'own' && !next.own) next.own = { ...ledOf(list, s.say) };
    say[s.side] = next as unknown as LampSay;
  }
  return any ? patch(list.choices, r, { say, not: undefined, answer: r.saved?.answer ?? (r.ask && r.ask.kind !== 'check' ? 'yes' : undefined) }) : clone(list.choices);
}
/** An added lamp or LED: the sides of the car it is on. (For a lamp of the model the three buttons say which side a choice is for: give them to setLamp.) */
export function setSides(list: LampList, r: LampRow, sides: Sides): LampChoices {
  if (!r.own || r.sides === 'centre' || sides === 'centre') return clone(list.choices);
  const any = r.on[0]!.said, say = Object.fromEntries(sidesOf(sides).flatMap((k) => { const v = r.saved!.say?.[k] ?? any; return v ? [[k, v]] : []; }));
  return patch(list.choices, r, { sides, say });
}
/** "All lamps at once". A lamp in doubt stays closed until it is answered; added LEDs stay as they are. */
export function setAll(list: LampList, make: LampMake): LampChoices {
  return list.rows.reduce((c, r) => {
    if (r.kind === 'led' || (r.ask && r.ask.kind !== 'check') || !r.on.every((x) => x.curve.length)) return c;
    const keep = (s: LampSay | null): LampSay => {
      const { led: _, own: _2, lens: _3, ...rest } = s ?? { make };
      return { ...rest, make, auto: true };
    };
    return patch(c, r, { say: Object.fromEntries(r.on.map((s) => [s.side, keep(s.said)])) });
  }, clone(list.choices));
}
/** The next car with the same wish: what all lamps became last. Null: nothing remembered, or something was chosen already. */
export function startWith(list: LampList, memory: LampMemory | null): LampChoices | null {
  if (!memory?.last || list.kind !== 'lamps' || list.choices.lamps.length || list.choices.none) return null;
  const c = setAll(list, memory.last);
  return c.lamps.length ? c : null;
}
/** What to remember when all lamps were chosen at once, or one was. */
export const rememberMake = (m: LampMemory, make: LampMake): LampMemory => ({ ...m, last: make });

/** The answers to a question: yes, the whole lamp, only the part, a wider or narrower edge, no lamp, or it still fits. */
export type LampReply = 'yes' | 'whole' | 'part' | 'wider' | 'narrower' | 'not' | 'fits' | 'out';
export function answerLamp(list: LampList, r: LampRow, reply: LampReply): LampChoices {
  const c = list.choices;
  if (reply === 'not') return r.own ? removeLamp(list, r) : patch(c, r, { not: true, check: undefined });
  if (reply === 'fits') return patch(c, r, { check: undefined, ...(r.saved?.carried ? { carried: undefined, answer: 'yes' as const } : {}) });
  // (Left out for good: an added or kept one goes, one of the model is not chosen any more.)
  if (reply === 'out') return r.own || r.saved?.carried ? removeLamp(list, r) : patch(c, r, { say: undefined, check: undefined });
  if (reply === 'yes' || reply === 'part') return patch(c, r, { answer: reply, not: undefined, edge: undefined });
  const e = r.edges.find((x) => x.what === reply);
  if (!e) return clone(c);
  const shape = Object.values(e.by)[0]!;
  return patch(c, r, { edge: { what: reply, size: fine(e.size) }, not: undefined, answer: undefined, outline: undefined, seen: fineOutline(shape) });
}
/** "Not a lamp" taken back. */
export const putBack = (list: LampList, r: LampRow): LampChoices => patch(list.choices, r, { not: undefined });
/** "No lamps on this car", and taking that back. What was chosen is kept. */
export function noLamps(c: LampChoices, none = true): LampChoices {
  const { none: _, ...rest } = clone(c);
  return none ? { ...rest, none: true } : rest;
}
/** "Keep it solid, cut them now", and taking that back. */
export function keepSolid(c: LampChoices, on = true): LampChoices {
  const { solid: _, ...rest } = clone(c);
  return on ? { ...rest, solid: true } : rest;
}
/** The outline after its edge was dragged, or its corners were clicked; on either side of the car. null: the model's own edge again. */
export function setLampOutline(list: LampList, r: LampRow, outline: Outline | null, corners = false): LampChoices {
  if (r.kind === 'led' || (!outline && r.own)) return clone(list.choices);
  if (!outline) return patch(list.choices, r, { outline: undefined, carried: undefined, check: undefined });
  const o = fineOutline(outline), at = { at: fine3(middleOf(o.points)), size: fine(sizeOf(o)) };
  return patch(list.choices, r, { outline: o, seen: undefined, carried: undefined, check: undefined, not: undefined, ...(corners ? { answer: 'corners' as const } : {}), ...(r.own ? at : {}) });
}
export function removeLamp(list: LampList, r: LampRow): LampChoices {
  const c = clone(list.choices);
  if (r.own || r.saved?.carried) c.lamps = c.lamps.filter((s) => !isSaved(s, r.saved!));
  return c;
}
const freeId = (c: LampChoices, name: string) => {
  let no = 1;
  while (c.lamps.some((x) => x.id === `${name}${no}`)) no++;
  return `${name}${no}`;
};
const endAt = (list: LampList, p: Vec3): LampEnd => {
  const b = list.body.box;
  return p[0] < (b ? b.min[0] + b.size[0] / 2 : 0) ? 'front' : 'rear';
};
export interface NewLamp {
  outline: Outline;
  from: LampFrom;
  sides?: Sides;
  name?: string;
}
/** "+ Add a lamp": by its edge, a ready shape or its corners. Where Anvil has a lamp already, that one gets the outline. key: the row. */
export function addLamp(list: LampList, n: NewLamp): { choices: LampChoices; key: string } {
  const outline = fineOutline(n.outline), at = middleOf(outline.points);
  const same = [...list.rows, ...list.nots].find((r) => r.kind === 'lamp' && r.on.some((s) => s.outline && coverOf(outline, s.outline).ofSmaller > 0.6 && coverOf(outline, s.outline).both > 0.3));
  if (same) {
    const near = same.on.find((s) => s.outline && sameOutline(fineOutline(s.outline), outline, 0.05));
    return { choices: near ? patch(list.choices, same, { not: undefined, answer: same.ask ? 'yes' : same.saved?.answer }) : setLampOutline(list, same, outline, n.from === 'corners'), key: same.key };
  }
  const c = clone(list.choices), id = freeId(c, 'own'), end = endAt(list, at), ys = outline.points.map((p) => p[1]);
  const aside = Math.min(...ys) > 0.5 || Math.max(...ys) < -0.5;
  delete c.none;
  c.lamps.push(defined({ id, at: fine3(at), size: fine(sizeOf(outline)), end, role: end === 'front' ? 'headlamp' : 'taillamp', own: true, from: n.from, sides: aside ? (n.sides ?? 'both') : 'centre', name: n.name?.trim() || undefined, outline }) as SavedLamp);
  return { choices: c, key: id };
}
/** "+ Add an LED" where there is no lamp. at, normal: of the body under the click. The other side gets one too. */
export function addLed(list: LampList, at: Vec3, normal: Vec3): { choices: LampChoices; key: string } {
  const c = clone(list.choices), id = freeId(c, 'led'), side = sideAt(at), sides: Sides = side === 'centre' ? 'centre' : 'both', say: LampSay = { make: 'led', led: '3' };
  delete c.none;
  c.lamps.push({ id, at: fine3(at), size: 3, end: endAt(list, at), own: true, led: true, sides, normal: fine3(unit(normal)), say: Object.fromEntries(sidesOf(sides).map((k) => [k, { ...say }])) });
  return { choices: c, key: id };
}
/** A ring dragged, or its place typed: on either side of the car. */
export function moveLed(list: LampList, r: LampRow, at: Vec3, normal: Vec3): LampChoices {
  if (r.kind !== 'led') return clone(list.choices);
  // (Onto the middle there is one; off it again it stands on both sides.)
  const middle = sideAt(at) === 'centre', sides: Sides = middle ? 'centre' : r.sides === 'centre' ? 'both' : r.sides, any = r.on[0]!.said!;
  return patch(list.choices, r, { at: fine3(at), normal: fine3(unit(normal)), end: endAt(list, at), sides, check: undefined, say: Object.fromEntries(sidesOf(sides).map((k) => [k, r.saved!.say?.[k] ?? any])) });
}
export type ReadyLamp = 'round' | 'long' | 'slanted';
export const READY_LAMPS: readonly { kind: ReadyLamp; text: string }[] = [{ kind: 'round', text: 'Round' }, { kind: 'long', text: 'Long' }, { kind: 'slanted', text: 'Slanted' }];
/** A ready shape round a spot on the body, still flat: the page lays it on the body. long: the car's length. */
export function readyLamp(kind: ReadyLamp, at: Vec3, facing: Vec3, long: number): Outline {
  const f = planeOf(facing), w = long * (kind === 'round' ? 0.044 : 0.085), h = long * (kind === 'round' ? 0.044 : 0.036), out = (f.u[1] < 0 ? -1 : 1) * (at[1] < 0 ? -1 : 1);
  // (x: outwards on the car, so both sides are each other's mirror)
  const corners: [number, number][] = kind === 'long' ? [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] : [[-0.42, -0.5], [0.5, -0.5], [0.42, 0.25], [-0.5, 0.5]];
  const flat: [number, number][] = kind === 'round' ? Array.from({ length: 8 }, (_, i) => [0.5 * Math.cos((i * Math.PI) / 4), 0.5 * Math.sin((i * Math.PI) / 4)]) : corners.flatMap((c, i) => { const n = corners[(i + 1) % 4]!; return [c, [(c[0] + n[0]) / 2, (c[1] + n[1]) / 2]] as [number, number][]; });
  return fineOutline({ points: flat.map(([x, y]) => [0, 1, 2].map((k) => at[k]! + f.u[k]! * x * w * out + f.v[k]! * y * h) as Vec3), rounds: flat.map((_, i) => (i % 2 ? 0 : kind === 'round' ? w * 0.15 : h * 0.22)), normal: f.n });
}

/** After a Scale put in before the lamps: the outlines grow or shrink with the body. LEDs, lenses, glass and walls keep their size. */
export function scaleLampChoices(c: LampChoices, f: number): LampChoices {
  const out = clone(c);
  if (!(f > 0) || f === 1) return out;
  const P = (p: Vec3) => fine3(p.map((v) => v * f) as Vec3), O = (o: Outline) => fineOutline({ points: o.points.map(P), rounds: o.rounds.map((r) => r * f), normal: o.normal });
  for (const s of out.lamps) {
    s.at = P(s.at);
    // (An LED stays as big as it is.)
    if (!s.led) s.size = fine(s.size * f);
    if (s.edge) s.edge = { ...s.edge, size: fine(s.edge.size * f) };
    if (s.outline) s.outline = O(s.outline);
    if (s.seen) s.seen = O(s.seen);
  }
  return out;
}
const other = <T,>(v: T): T => (v === 'left' ? 'right' : v === 'right' ? 'left' : v) as T;
const BACK: Record<LampRole, LampRole> = { headlamp: 'taillamp', taillamp: 'headlamp', frontlamp: 'rearlamp', rearlamp: 'frontlamp' };
/** Its name on the other end of the car: a headlight is a taillight there. */
const otherEnd = (name: string) => name.replace(/headlight|taillight|front|rear/gi, (w) => { const v = ({ headlight: 'taillight', taillight: 'headlight', front: 'rear', rear: 'front' } as Record<string, string>)[w.toLowerCase()]!; return w[0] === w[0]!.toUpperCase() ? cap(v) : v; });
/** The whole car mirrored: left becomes right. */
export function mirrorLampChoices(c: LampChoices): LampChoices {
  const out = clone(c);
  for (const s of out.lamps) {
    if (s.normal) s.normal = mirrorPoint(s.normal);
    if (s.seen) s.seen = mirrorOutline(s.seen);
    if (s.outline) s.outline = mirrorOutline(s.outline);
    if (s.sides) s.sides = other(s.sides);
    if (s.say) s.say = Object.fromEntries(Object.entries(s.say).map(([k, v]) => [other(k), v]));
    // (Of a pair of the model the left one names the place.)
    s.at = s.own || s.say?.centre || !(s.sides === 'both' || (s.say?.left && s.say.right)) ? mirrorPoint(s.at) : s.at;
  }
  return out;
}

// ------------------------------------------------------------ which LED, which lens

/** One looks through it into the car: nothing there can hold an LED. */
const isOpen = (f: KnownFit | null | undefined): boolean => !!f?.hole && !f.floor;
const NARROW = 0.4,
  // (No glass is left to see through.)
  NOTHING = 0.05;
/** The smallest lens "All lamps at once" puts in. */
const LEAST_LENS = 2;
const FAR = 20;
export const ledId = (l: LedSize) => [l.d, l.length, l.collar, l.collarLong].join('/');
export interface Verdict {
  is: 'fits' | 'tight' | 'no' | '';
  left: number;
  deep: number;
  why: string[];
  meets?: string;
}
const HOW = { glassled: 'glass', led: 'bare', glow: 'glow' } as const;
const howOf = (s: LampSay) => (s.make === 'glassled' ? HOW.glassled : s.glow ? HOW.glow : HOW.led);
const RANKS = { no: 0, tight: 1, fits: 2 } as const;
/** How an LED fits on all these sides: the worse one counts. */
export function verdictOf(fits: readonly (KnownFit | null)[], led: LedSize, how: 'glass' | 'bare' | 'glow'): Verdict {
  const all = fits.map((f) => (f?.off ? ({ verdict: 'no', why: 'off' } as FitVerdict) : f?.leds[ledId(led)]?.[how]));
  if (!all.length || all.some((v) => !v)) return { is: '', left: 0, deep: 0, why: [] };
  const l = all as FitVerdict[], worst = [...l].sort((a, b) => RANKS[a.verdict] - RANKS[b.verdict] || (a.left ?? 0) - (b.left ?? 0))[0]!;
  const same = l.filter((v) => v.verdict === worst.verdict);
  return { is: worst.verdict, left: worst.left ?? 0, deep: Math.max(...l.map((v) => v.deep ?? 0)), why: [...new Set(same.map((v) => v.why ?? '').filter(Boolean))], ...(same.find((v) => v.meets) ? { meets: same.find((v) => v.meets)!.meets } : {}) };
}
const DEFAULT_LED: LedKey = '3';
// The largest LED that fits and is not deep; else the one that lies least deep. sure false: a tight one will do too.
// not: those that were tried beside the other lamps, by ledId.
function bestLed(leds: Record<LedKey, LedSize>, z: LampSizes, fits: readonly (KnownFit | null)[], how: 'glass' | 'bare' | 'glow', sure = true, not?: ReadonlySet<string>): LedKey | null {
  const all = LED_KEYS.filter((key) => !not?.has(ledId(leds[key]))).map((key) => ({ key, v: verdictOf(fits, leds[key], how), d: leds[key].d })).sort((a, b) => b.d - a.d), ok = all.filter((x) => x.v.is === 'fits');
  return (ok.find((x) => x.v.deep <= z.deep) ?? [...ok].sort((a, b) => a.v.deep - b.v.deep)[0] ?? (sure ? undefined : all.find((x) => x.v.is === 'tight')))?.key ?? null;
}
// Before the body is hollow only the lamp's own size says something.
const guessLed = (leds: Record<LedKey, LedSize>, z: LampSizes, across: number): LedKey => (leds['3'].d + 2 * z.ledRoom <= across ? '3' : '1.8');
const least = (l: readonly number[]) => (l.length ? Math.min(...l) : 0);

interface Resolved {
  say: LampSay;
  why: LampSide['why'];
  blocked: LampSide['blocked'];
  no: string[];
}
/** What "All lamps at once" tried already, and did not come out beside the other lamps: the LEDs, and why; and glass or a lens, and why. */
interface Tried {
  leds: Set<string>;
  led: string[];
  cut: string[] | null;
  /** The sizes of a bought lens that made the body thin behind it, or could not be cut. */
  lenses: Map<number, 'thin' | 'cut'>;
}
const LENS_SIZES = [4, 3, 2];
/** The largest lens that leaves enough body behind it; else the largest that can be made. next: another one is still to be tried. */
function bestLens(largest: number, tried?: Tried['lenses']): { mm: number; next: boolean } {
  const all = [largest, ...LENS_SIZES.filter((n) => n < largest - 0.15)], next = all.find((n) => !tried?.has(n));
  return { mm: next ?? all.find((n) => tried!.get(n) === 'thin') ?? largest, next: next != null };
}
// What a say comes to on these sides. early: the body still gets its wall, so what was measured behind it does not count.
function resolve(said: LampSay, fits: readonly (KnownFit | null)[], leds: Record<LedKey, LedSize>, z: LampSizes, edge: boolean, early: boolean, tried?: Tried): Resolved {
  const say: LampSay = { ...said }, known = fits.length > 0 && fits.every((f) => !!f), f = known ? (fits as KnownFit[]) : [];
  const hole = f.some((x) => x.hole), through = f.some(isOpen), across = least(f.map((x) => x.across ?? 0)), largest = least(f.map((x) => x.lens?.largest ?? 0));
  const out: Resolved = { say, why: null, blocked: null, no: [] };
  const none = () => (early ? across > 0 && across < leds['1.8'].d + 2 * z.ledRoom : LED_KEYS.every((k) => verdictOf(fits, leds[k], howOf(say)).is !== ''));
  if (say.auto && known) {
    const narrow = !hole && least(f.map((x) => x.see ?? 1)) < NARROW;
    if ((say.make === 'glass' || say.make === 'glassled') && narrow) (say.make = 'paint'), (out.why = 'narrow');
    else if (say.make === 'glassled' || say.make === 'led') {
      const led = early && !through ? (none() ? null : guessLed(leds, z, across)) : bestLed(leds, z, fits, howOf(say), true, tried?.leds);
      if (led) say.led = led;
      else if (through || none()) (out.why = !through && !early && bestLed(leds, z, fits, howOf(say), false, tried?.leds) ? 'tight' : 'noled'), (out.no = tried?.led ?? []), (say.make = say.make === 'glassled' ? 'glass' : 'paint');
    } else if (say.make === 'lens') {
      if (hole || largest < LEAST_LENS) (say.make = 'paint'), (out.why = 'nolens');
      else say.lens = bestLens(largest, tried?.lenses).mm;
    }
    if (tried?.cut && say.make !== 'led' && say.make !== 'paint') (say.make = 'paint'), (out.why = 'cut'), (out.no = tried.cut);
  }
  if (say.make === 'glassled' || say.make === 'led') {
    say.led ??= (known ? (early ? guessLed(leds, z, across) : bestLed(leds, z, fits, howOf(say), false)) : null) ?? DEFAULT_LED;
    const v = verdictOf(fits, say.led === 'own' && say.own ? say.own : leds[say.led as LedKey] ?? leds[DEFAULT_LED], howOf(say));
    if (v.is === 'no' && (!early || through)) (out.blocked = 'led'), (out.no = v.why);
  }
  if (say.make === 'lens') {
    if (say.lens == null) say.lens = known && largest > 0 ? bestLens(largest, tried?.lenses).mm : 3;
    if (known && (hole || say.lens > largest + 1e-6)) out.blocked = 'lens';
  }
  if (say.make === 'paint') say.mark ??= edge ? 'none' : 'dent';
  return out;
}
/** So much of the smaller of two outlines in common: they are one lamp. And so much: they are in each other's way. */
const OVER = 0.3,
  TOUCH = 0.05;
const ledOf = (list: Pick<LampList, 'leds'>, say: LampSay | null): LedSize => (say?.led === 'own' && say.own ? say.own : list.leds[(say?.led ?? DEFAULT_LED) as LedKey] ?? list.leds[DEFAULT_LED]);
/** The body gets its wall first. (Nothing can be cut in a skin, so that one cannot be kept as it is.) */
export const early = (list: Pick<LampList, 'body' | 'choices'>) => !list.body.hollow && (!!list.body.skin || !list.choices.solid);

// ------------------------------------------------------------ the list

const NAMES: Record<LampEnd, string> = { front: 'Headlight', rear: 'Taillight' };
const MORE_NAMES: Record<LampEnd, string> = { front: 'Front lamp', rear: 'Rear lamp' };
export const manyOf = (one: string) => one.replace(/^([^,]*)/, '$1s');
const isMain = (r: LampRole) => r === 'headlamp' || r === 'taillamp';
const NO_EDGE = 'Anvil sees it, but its edge is not clear enough to follow.';

interface Found {
  key: string;
  end: LampEnd;
  role: LampRole;
  by: Partial<Record<Side, EngineLamp>>;
  sides: Sides;
  at: Vec3;
  size: number;
  why: string;
}
/** How many rows Anvil's own finding comes to. */
export const rowsFound = (set: LampSet) => foundOf(set.lamps).length;
const outlineOf = (e: Pick<EngineLamp, 'clean' | 'normal'>): Outline | null => (e.clean.points.length >= 6 ? fineOutline({ points: e.clean.points, rounds: e.clean.rounds, normal: e.normal }) : null);
function foundOf(lamps: readonly EngineLamp[]): Found[] {
  const used = new Set<EngineLamp>(), out: Found[] = [];
  for (const e of lamps) {
    if (used.has(e)) continue;
    const twin = e.side === 'centre' || !e.twin ? undefined : lamps.find((x) => x !== e && !used.has(x) && x.id === e.twin);
    const [a, b] = twin && twin.centre[1] < e.centre[1] ? [twin, e] : [e, twin];
    used.add(a);
    if (b) used.add(b);
    // (A pair is as sure as its least sure side.)
    const unsure = [a, b].find((x) => x && !x.sure);
    out.push({ key: a.id, end: a.role === 'headlamp' || a.role === 'frontlamp' ? 'front' : 'rear', role: a.role, by: b ? { left: a, right: b } : { [a.side]: a }, sides: b ? 'both' : a.side, at: a.centre, size: a.size, why: unsure ? unsure.why || 'Anvil is not sure this is a lamp.' : '' });
  }
  return out;
}
// Which answer belongs to which lamp: the one at the same place, else close by with the same id.
function matchSaved(found: readonly Found[], saved: readonly SavedLamp[]): Map<Found, SavedLamp> {
  const out = new Map<Found, SavedLamp>(), taken = new Set<SavedLamp>();
  // (Of a pair one side may be lost: the other still is that lamp.)
  const far = (f: Found, s: SavedLamp) => Math.min(apart(f.at, s.at), f.sides === 'both' || (s.say?.left && s.say.right) ? apart(f.at, mirrorPoint(s.at)) : Infinity);
  const pairs = saved.flatMap((s) => found.filter((f) => f.end === s.end).map((f) => ({ s, f, d: far(f, s) - (f.key === s.id ? 0.01 : 0), big: Math.max(f.size, s.size) }))).sort((a, b) => a.d - b.d);
  const take = (l: typeof pairs) => {
    for (const { s, f } of l) if (!out.has(f) && !taken.has(s)) out.set(f, s), taken.add(s);
  };
  take(pairs.filter((p) => p.d < 0.35 * p.big));
  take(pairs.filter((p) => p.f.key === p.s.id && p.d < p.big && Math.min(p.f.size, p.s.size) > 0.6 * p.big));
  return out;
}
// The other edges, each with its twin on the other side.
function edgesOf(f: Found): EdgeChoice[] {
  const [first, second] = Object.entries(f.by) as [Side, EngineLamp][], out: EdgeChoice[] = [];
  for (const e of first?.[1].edges ?? []) {
    const o = outlineOf(e);
    if (!o) continue;
    const t = second?.[1].edges.filter((x) => x.what === e.what && outlineOf(x)).sort((a, b) => Math.abs(a.size - e.size) - Math.abs(b.size - e.size))[0];
    out.push({ what: e.what, size: e.size, by: { [first![0]]: o, ...(second ? { [second[0]]: t ? outlineOf(t)! : mirrorOutline(o) } : {}) } });
  }
  return out;
}
const edgeTaken = (edges: readonly EdgeChoice[], e: SavedLamp['edge']) => (e ? edges.filter((x) => x.what === e.what && Math.min(x.size, e.size) > 0.75 * Math.max(x.size, e.size)).sort((a, b) => Math.abs(a.size - e.size) - Math.abs(b.size - e.size))[0] : undefined);
/** An outline for each side: laid over from the side it was made on, and moved as far as the car's two sides differ. */
function bothSides(o: Outline, sides: Sides, f: Found | null): Partial<Record<Side, Outline>> {
  if (sides !== 'both') return { [sides]: sides === 'centre' || homeSide(o) === sides ? o : mirrorOutline(o) };
  const home = homeSide(o), l = f?.by.left, r = f?.by.right, by = l && r ? plus(r.centre, mirrorPoint(l.centre).map((v) => -v) as Vec3) : ([0, 0, 0] as Vec3);
  const off = Math.hypot(...by) < 2 ? by : ([0, 0, 0] as Vec3);
  // (off: how far the right one lies from the left one's mirror)
  const over = home === 'left' ? shifted(mirrorOutline(o), off) : mirrorOutline(shifted(o, off.map((v) => -v) as Vec3));
  return home === 'left' ? { left: o, right: over } : { left: over, right: o };
}

/** The whole list. set: "lampset", null while Anvil is still looking. */
export function lampList(set: LampSet | null, choices: LampChoices | null | undefined, fits: LampFits | null, body: LampBody, more: ListMore = {}): LampList {
  const c = begun(choices, more.memory), sizes = sizesNow(c, body.process), leds = ledsNow(c);
  const list: LampList = { kind: 'looking', rows: [], nots: [], sizes, leds, checking: false, together: null, body, choices: c, glass: more.glass ?? null, fits };
  if (!set) return list;
  const found = foundOf(set.lamps), saved = matchSaved(found, c.lamps.filter((s) => !s.own)), known = new Set(saved.values()), wait = early(list);

  const add = (f: Found | null, s: SavedLamp | null) => {
    const led = !!s?.led, sides: Sides = f?.sides ?? s!.sides ?? (s!.say?.left && s!.say.right ? 'both' : s!.say?.left ? 'left' : s!.say?.right ? 'right' : s!.led || sideAt(s!.at) === 'centre' ? sideAt(s!.at) : 'both'), end = f?.end ?? s!.end;
    const edges = f ? edgesOf(f) : [], taken = edgeTaken(edges, s?.edge), shape = s?.outline ?? (s?.edge && !taken ? s.seen : undefined) ?? (f ? undefined : s!.seen);
    const by: Partial<Record<Side, Outline>> = led ? {} : shape ? bothSides(shape, sides, f) : taken ? taken.by : Object.fromEntries(Object.entries(f?.by ?? {}).flatMap(([k, e]) => { const o = outlineOf(e); return o ? [[k, o]] : []; }));
    if (sides === 'both' && !led) (by.left ??= by.right && mirrorOutline(by.right)), (by.right ??= by.left && mirrorOutline(by.left));
    const one = s?.name ?? (led ? 'Your own LED' : f ? Object.values(f.by)[0]!.name : s!.called ?? (s!.role && !isMain(s!.role) ? MORE_NAMES : NAMES)[end]);
    const key = f?.key ?? (list.rows.some((r) => r.key === s!.id) ? `${s!.id}~` : s!.id), edge = !!f || (!!s && !led && (!s.own || s.from === 'click'));
    const home = sideAt(s?.at ?? [0, 0, 0]);
    const row: LampRow = {
      key, kind: led ? 'led' : 'lamp', end, role: f?.role ?? s!.role ?? (end === 'front' ? 'headlamp' : 'taillamp'),
      // (One part and the one beside it together are the whole lamp.)
      one: s?.edge?.what === 'whole' && by[sidesOf(sides)[0]!] ? one.replace(/, (inner|outer) part$/, '') : one,
      name: '', sides, on: [], state: 'choose', ask: null, apart: false, own: !!s?.own, edge, hole: false, floor: false,
      changed: !!s?.outline && !s.own, edges, doubt: f && !s?.outline && !s?.edge ? Object.values(f.by).flatMap((e) => e.clean.doubt) : [],
      saved: s, centre: f?.at ?? s!.at, size: f?.size ?? s!.size,
    };
    row.name = sides === 'both' && !led ? manyOf(row.one) : row.one;
    for (const side of sidesOf(sides)) {
      const outline = by[side] ?? null, e = f?.by[side], flipped = led && side !== 'centre' && side !== home;
      const at = led ? (flipped ? mirrorPoint(s!.at) : s!.at) : outline ? middleOf(outline.points) : (e?.centre ?? s!.at);
      const curve = outline ? outlineCurve(outline, Math.max(0.15, Math.min(0.3, row.size / 24))) : (e?.loop ?? []);
      const id = f ? (e?.id ?? `${key}${side}`) : sides === 'centre' ? key : `${key}${side === 'left' ? '-' : '+'}`;
      row.on.push({ side, id, outline, curve, at, normal: led ? (flipped ? mirrorPoint(s!.normal!) : s!.normal!) : (outline?.normal ?? e?.normal ?? [0, 0, 1]), said: s?.say?.[side] ?? null, say: null, why: null, fit: null, fresh: false, fitKey: '', spot: null, blocked: null, no: [], beside: false, plan: null, step: null, done: false, old: false, missed: false, moved: false, notes: [] });
    }
    row.ask = askOf(list, row, f?.why ?? '');
    (s?.not ? list.nots : list.rows).push(row);
  };
  for (const f of found) add(f, saved.get(f) ?? null);
  // Added ones, and those the user said anything about that the finder does not see on this body: a turned car, say, is looked at anew.
  for (const s of c.lamps) if (s.own || (!known.has(s) && !s.not && (s.outline || s.seen))) add(null, s);
  const unseen = (r: LampRow) => !!r.saved && !known.has(r.saved);

  // The whole lamp takes its parts along, and a lamp the user put over a found one takes its place.
  const covers = (a: LampRow, b: LampRow, share: number) => a !== b && a.end === b.end && b.on.some((y) => y.outline && a.on.some((x) => x.outline && coverOf(y.outline!, x.outline).ofFirst > share));
  // An outline the user made himself, over any other: how much of the smaller one they share.
  const drawn = (r: LampRow) => r.kind === 'lamp' && !!r.saved?.outline && !r.saved.carried;
  const shared = (a: LampRow, b: LampRow) => (a === b || a.kind !== 'lamp' || b.kind !== 'lamp' ? 0 : Math.max(0, ...a.on.flatMap((x) => b.on.map((y) => (x.outline && y.outline ? coverOf(x.outline, y.outline).ofSmaller : 0)))));
  const gone = new Set<LampRow>();
  for (const r of list.rows) if (!gone.has(r) && r.kind === 'lamp' && (r.saved?.edge?.what === 'whole' || unseen(r) || r.saved?.carried)) for (const x of list.rows) if (!unseen(x) && x.kind === 'lamp' && !x.saved?.carried && covers(r, x, 0.7)) gone.add(x);
  // (Two glasses in one place cannot be: his own takes the place of one Anvil found.)
  for (const r of list.rows) if (!gone.has(r) && drawn(r)) for (const x of list.rows) if (!drawn(x) && !gone.has(x) && shared(r, x) > OVER) gone.add(x);
  // (A part he drew as the whole lamp has the name of the whole lamp.)
  for (const r of list.rows) {
    const x = gone.has(r) || !drawn(r) || r.own || r.saved!.name || isMain(r.role) ? null : [...gone].find((y) => isMain(y.role) && shared(r, y) > OVER);
    if (x) (r.one = x.one), (r.role = x.role), (r.name = r.sides === 'both' ? manyOf(r.one) : r.one);
  }
  list.rows = list.rows.filter((r) => !gone.has(r));
  // What fits in each, and what each becomes by that. The sides that were told the same get the same: what fits on the worse of the two.
  const last = more.before && more.before.body.on === body.on ? new Map(more.before.rows.flatMap((r) => r.on.map((x) => [x.id, x] as const))) : null;
  const same = (r: LampRow, x: LampSide) => r.on.filter((y) => y.said && JSON.stringify(y.said) === JSON.stringify(x.said));
  const decide = (r: LampRow, tried?: ReadonlyMap<LampSide, Tried>) => {
    for (const x of r.on) if (x.said && (!tried || tried.has(x))) Object.assign(x, resolve(x.said, same(r, x).map((y) => y.fit), leds, sizes, r.edge, wait, tried?.get(x)));
    r.apart = r.on.length > 1 && JSON.stringify(bareSay(r.on[0]!.say)) !== JSON.stringify(bareSay(r.on[1]!.say));
  };
  const keys = fitKeys(list), spots = fitKeys(list, true);
  for (const r of list.rows) {
    for (const x of r.on) {
      x.fitKey = keys.get(x)!;
      x.spot = (x.fitKey !== spots.get(x) && fits?.lamps.get(spots.get(x)!)) || null;
      const now = fits?.lamps.get(x.fitKey);
      (x.fit = now ?? last?.get(x.id)?.fit ?? null), (x.fresh = !!now);
    }
    r.hole = r.on.some((x) => x.fit?.hole);
    r.floor = r.hole && !r.on.some((x) => isOpen(x.fit));
    decide(r);
    for (const x of r.on) if (x.say && needsFit(x.say) && (!x.fresh || (x.say.led && !x.fit!.off && !x.fit!.leds[ledId(ledOf(list, x.say))]))) list.checking = true;
  }
  // One that only touches another has to make room; of two of his own the last one.
  const ran = new Map<LampRow, LampRow>();
  const cuts = (r: LampRow) => r.on.some((x) => x.say && x.say.make !== 'paint'), later = (r: LampRow) => c.lamps.indexOf(r.saved!);
  for (const r of list.rows) if (drawn(r) && cuts(r)) for (const x of list.rows) if (cuts(x) && (!drawn(x) || later(x) < later(r)) && shared(r, x) > TOUCH) ran.set(r, x);
  for (const r of ran.keys()) for (const x of r.on) if (x.say && x.say.make !== 'paint') x.blocked = 'over';
  const rank = (r: LampRow) => (r.kind === 'led' ? 10 : (r.end === 'front' ? 0 : 5) + (isMain(r.role) ? 0 : 2) + (r.own ? 1 : 0));
  list.rows = list.rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || (Math.abs(b.r.centre[1]) - Math.abs(a.r.centre[1]) > 0.5 ? 1 : Math.abs(a.r.centre[1]) - Math.abs(b.r.centre[1]) > 0.5 ? -1 : a.i - b.i)).map((x) => x.r);
  // An added lamp beside others of its name is just a lamp there; the same name twice gets a number.
  for (const r of list.rows) if (r.own && r.kind === 'lamp' && !r.saved!.name && list.rows.some((x) => x !== r && x.end === r.end && x.kind === 'lamp' && isMain(x.role) && !(x.own && list.rows.indexOf(x) > list.rows.indexOf(r)))) (r.one = MORE_NAMES[r.end]), (r.name = r.sides === 'both' ? manyOf(r.one) : r.one);
  const had = new Map<string, number>();
  for (const r of list.rows) {
    const n = (had.get(r.name) ?? 0) + 1;
    had.set(r.name, n);
    if (n > 1) (r.name = `${r.name} ${n}`), (r.one = `${r.one} ${n}`);
  }
  for (const [r, x] of ran) r.over = theName(x);
  // What the step makes of them beside each other. What does not come out so is not asked of it: "All lamps at once" takes the next
  // best, anything else waits for the user.
  const tried = new Map<LampSide, Tried>(), steps = () => { for (const r of list.rows) for (const x of r.on) x.step = x.say && !x.blocked && !waits(r) ? stepOf(list, r, x) : null; };
  steps();
  for (let again = !wait && !c.none, no = 0; again && no < 20; no++) {
    const want = stepLamps(list), built = planBuilt(list, want), plan = built ?? fits?.plans.get(planKey(list, want));
    again = false;
    if (!want.length) break;
    if (list.checking || !plan) {
      // (Till that is known: as it was.)
      if (!list.checking) (list.together = want), (list.checking = true);
      for (const r of list.rows)
        for (const x of r.on) {
          const old = last?.get(x.id);
          if (!old || !x.say || JSON.stringify(old.said) !== JSON.stringify(x.said)) continue;
          x.plan = old.plan;
          if (old.say?.make === 'lens' && x.say.make === 'lens' && x.fit?.lens?.largest === old.fit?.lens?.largest) x.say = old.say;
          if (old.beside) (x.say = old.say), (x.why = old.why), (x.blocked = old.blocked), (x.no = old.no), (x.beside = true);
        }
      if (last) steps();
      break;
    }
    for (const r of list.rows) for (const x of r.on) x.plan = (x.step && plan.get(x.step.id)) ?? null;
    // (On a body that is built so it is only told.)
    if (built) break;
    for (const r of list.rows)
      for (const x of r.on) {
        const bad = x.step && x.plan && notSo(x.step, x.plan);
        // (No size of his own yet: a smaller lens may leave more of the body behind it.)
        if (x.step?.make === 'lens' && x.said!.lens == null && (bad || x.plan?.notes.includes('thin')) && x.say!.lens === bestLens(x.fit?.lens?.largest ?? 0, tried.get(x)?.lenses).mm && bestLens(x.fit?.lens?.largest ?? 0, tried.get(x)?.lenses).next) {
          again = true;
          for (const y of same(r, x)) {
            const t = tried.get(y) ?? newTried();
            t.lenses.set(x.say!.lens!, bad || t.lenses.get(x.say!.lens!) === 'cut' ? 'cut' : 'thin');
            tried.set(y, t);
          }
          continue;
        }
        if (!bad) continue;
        again = true;
        for (const y of same(r, x)) {
          if (y.said!.auto) {
            const t = tried.get(y) ?? newTried();
            // (Nor will a wider one.)
            if (bad.led) LED_KEYS.forEach((k) => leds[k].d >= ledOf(list, y.say).d && t.leds.add(ledId(leds[k]))), (t.led = [...new Set([...t.led, ...bad.why])]);
            else t.cut = bad.why;
            tried.set(y, t);
          } else (y.blocked = bad.led ? 'led' : 'cut'), (y.no = bad.why), tried.delete(y);
          (y.beside = true), (y.step = null), (y.plan = null);
        }
      }
    if (again) {
      for (const r of list.rows) if (r.on.some((x) => tried.has(x))) decide(r, tried);
      steps();
    }
  }
  for (const r of list.rows) settle(list, r);
  list.kind = c.none ? 'none' : list.rows.length ? 'lamps' : 'empty';
  return list;
}
const newTried = (): Tried => ({ leds: new Set(), led: [], cut: null, lenses: new Map() });
const needsFit = (s: LampSay) => s.auto || s.make === 'glassled' || s.make === 'led' || s.make === 'lens';
const bareSay = (s: LampSay | null) => s && [s.make, s.make === 'glassled' || s.make === 'led' ? [s.led, s.led === 'own' ? s.own : 0, !!s.glow, s.aim, s.tilt, s.back, s.whole] : s.make === 'lens' ? s.lens : s.make === 'paint' ? s.mark : 0];

// ------------------------------------------------------------ to the engine

const ENGINE_SIZES = ['glass', 'room', 'glue', 'ledge', 'wall', 'lensDeep', 'lensRoom', 'holder', 'ledRoom', 'wires', 'skin', 'dent', 'line', 'box', 'wheel'] as const;
const engineSizes = (z: LampSizes) => Object.fromEntries(ENGINE_SIZES.map((k) => [k, z[k]])) as LampsParams['sizes'];
const shapeOf = (x: LampSide, r: LampRow) => (r.kind === 'led' ? { at: x.at } : { points: x.curve });
const lightOf = (s: LampSay | null, r: LampRow) => ({ aim: s?.aim ?? ('ahead' as const), tilt: s?.tilt ?? 0, whole: r.kind === 'lamp' && !!s?.whole, back: s?.make === 'led' && !s.glow ? (s.back ?? ('open' as const)) : ('open' as const) });

function stepOf(list: LampList, r: LampRow, x: LampSide): StepLamp | null {
  const s = x.say!, make: StepLamp['make'] | 'none' = s.make === 'paint' ? (s.mark ?? 'none') : s.make === 'led' && s.glow ? 'glow' : s.make;
  if (make === 'none') return null;
  const lit = make === 'glassled' || make === 'led' || make === 'glow';
  return {
    id: x.id, name: r.sides === 'both' ? `${r.one}, ${x.side}` : r.one, make, ...shapeOf(x, r), normal: x.normal,
    ...(lit ? { led: { ...ledOf(list, s) }, ...lightOf(s, r) } : {}),
    ...(make === 'lens' ? { lens: s.lens! } : {}),
    ...(r.kind === 'lamp' ? { round: !list.choices.uneven } : {}),
    ...(s.overTape ? { overTape: true } : {}),
  };
}
// The sizes that change what is cut, by what is made. (The room round the glass only changes the glass.)
const LIT = ['holder', 'ledRoom', 'wires', 'wall', 'box', 'wheel'] as const;
const CUTS: Record<StepLamp['make'], readonly (keyof LampsParams['sizes'])[]> = {
  glass: ['glass', 'glue', 'ledge', 'wall'], glassled: ['glass', 'glue', 'ledge', ...LIT], led: LIT, glow: ['skin', ...LIT], lens: ['lensDeep', 'lensRoom', 'wall'], dent: ['dent', 'wall'], line: ['dent', 'line', 'wall'],
};
const round500 = (p: Vec3) => p.map((v) => Math.round(v * 500));
// hole: a glass that fills a hole of the model. Nothing is cut for it, so no size counts but those of its LED.
const cutKey = (l: StepLamp, z: LampsParams['sizes'], hole = false) =>
  JSON.stringify([l.make, l.points?.map(round500) ?? 0, l.at ? round500(l.at) : 0, round500(l.normal), l.led ? ledId(l.led) : 0, l.lens ?? 0, !!l.whole, l.aim ?? '', l.tilt ?? 0, l.back ?? '', l.round !== false, !!l.overTape, hole ? ['hole', l.make === 'glassled' ? LIT.map((k) => z[k]) : 0] : (CUTS[l.make]?.map((k) => z[k]) ?? 0)]);
/** Of what the step told: a glass that fills a hole of the model. Nothing was cut for it, and it is as good as made. */
export const filled = (l: Pick<LampsInfo['lamps'][number], 'made' | 'hole' | 'make'>): boolean => !l.made && l.hole && (l.make === 'glass' || l.make === 'glassled');
/** How many lamps the step made, those that only fill a hole too. */
export const madeCount = (info: LampsInfo | null | undefined): number => (info?.lamps ?? []).filter((l) => l.made || filled(l)).length;
/** The lamp of the built step that is just this one. */
function builtAs(list: LampList, want: StepLamp, among: readonly StepLamp[] = list.body.step?.lamps ?? []): StepLamp | undefined {
  const { step: b, info } = list.body, z = engineSizes(list.sizes), key = cutKey(want, z), hole = glazed(want) && inHole(list, want) ? cutKey(want, z, true) : null;
  return b ? (among.find((l) => cutKey(l, b.sizes) === key) ?? (hole ? among.find((l) => cutKey(l, b.sizes, true) === hole && !!info?.lamps.some((i) => i.id === l.id && i.hole)) : undefined)) : undefined;
}
/** The lamps for the engine's step "lamps". */
export const stepLamps = (list: LampList): StepLamp[] => (list.choices.none ? [] : list.rows.flatMap((r) => r.on.flatMap((x) => (x.step ? [x.step] : []))));
/** The whole step; null: no lamp is cut, so no step. (The page gives the chassis along as `around` when it runs, the same as with fitQuery.) */
export function lampsStep(list: LampList): LampsParams | null {
  const lamps = stepLamps(list);
  return lamps.length ? { sizes: engineSizes(list.sizes), lamps } : null;
}
/**
 * The "lamps" step of a project file: what is damaged is left out, and what is whole stays to the last digit (so nothing
 * has to be made again). Null: no lamp is left.
 */
export function cleanLampsStep(d: unknown): LampsParams | null {
  // untrusted: checked here, field by field.
  const q = d as any;
  if (!q || typeof q !== 'object' || !Array.isArray(q.lamps)) return null;
  const vec = (v: any): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < 1e5);
  const sizes = Object.fromEntries(ENGINE_SIZES.map((k) => [k, sizeIn(k, q.sizes?.[k]) ?? RESIN[k]])) as LampsParams['sizes'];
  const lamps = q.lamps.flatMap((l: any): StepLamp[] => {
    if (!l || typeof l !== 'object' || !Object.hasOwn(CUTS, l.make) || !vec(l.normal) || Math.hypot(...l.normal) < 0.01) return [];
    const make = l.make as StepLamp['make'], lit = make === 'glassled' || make === 'led' || make === 'glow', led = cleanNumbers(l.led, LED_NAMES, LED_RANGE), lens = within(l.lens, LENSES);
    const area = Array.isArray(l.points) && l.points.length >= 3 && l.points.length <= 5000 && l.points.every(vec);
    if (!(area || (lit && vec(l.at))) || (lit && (led.d == null || led.length == null)) || (make === 'lens' && lens == null)) return [];
    return [{
      id: String(l.id ?? '').slice(0, 80), name: String(l.name || 'Lamp').slice(0, 80), make, ...(area ? { points: l.points } : { at: l.at }), normal: l.normal,
      ...(lit ? { led: wholeLed({ d: led.d!, length: led.length!, collar: led.collar ?? led.d!, collarLong: led.collarLong ?? 1 }), aim: l.aim === 'surface' ? ('surface' as const) : ('ahead' as const), tilt: within(l.tilt, TILTS) ?? 0, whole: l.whole === true, back: l.back === 'closed' ? ('closed' as const) : ('open' as const) } : {}),
      ...(make === 'lens' ? { lens: lens! } : {}), ...(typeof l.round === 'boolean' ? { round: l.round } : {}), ...(l.overTape === true ? { overTape: true } : {}),
    }];
  });
  return lamps.length ? { ...(typeof q.on === 'string' ? { on: q.on } : {}), sizes, lamps, ...(q.beside === null || (typeof q.beside === 'string' && q.beside.length < 100) ? { beside: q.beside } : {}) } : null;
}
/** Where the step stands among the others: after Hollow and Windows, before the posts and what else is fitted in the car. */
export function lampsPlace(steps: readonly { type: string; enabled?: boolean }[]): number {
  const there = steps.findIndex((s) => s.type === 'lamps' && s.enabled !== false);
  if (there >= 0) return there;
  const from = steps.findLastIndex((s) => (s.type === 'hollow' || s.type === 'windows') && s.enabled !== false) + 1, fitted = steps.findIndex((s, i) => i >= from && (s.type === 'posts' || s.type === 'mounts' || s.type === 'interior'));
  return fitted < 0 ? steps.length : fitted;
}
// What was asked is not what comes of it. led: its LED is in the way, else the lamp itself. why: the engine's words.
const REASONS = ['wide', 'behind', 'shows', 'beside', 'thin', 'lens', 'off', 'glow', 'solid', 'hole'];
function notSo(l: StepLamp, p: PlannedLamp): { led: boolean; why: string[] } | null {
  const why = p.notes.filter((n) => REASONS.includes(n) && n !== 'solid');
  // (A glass that fills a hole of the model needs no cut.)
  if (!p.made) return l.make === 'glass' && p.notes.includes('hole') ? null : { led: !!l.led && !why.includes('thin') && !why.includes('off'), why };
  return l.make === 'glassled' && p.led === null ? { led: true, why: why.filter((n) => n !== 'thin') } : null;
}
const planKey = (list: LampList, lamps: readonly StepLamp[]) => { const z = engineSizes(list.sizes); return shortMark(JSON.stringify([list.body.on ?? '', list.body.chassis ?? '', lamps.map((l) => [l.id, cutKey(l, z)])])); };
/** The chassis is not where it was when the lamps in the body were cut. In words; '' when it is, or nobody knows. */
export function chassisSince(was: string | null | undefined, now: string | null | undefined): string {
  if (was === undefined || (was ?? null) === (now ?? null)) return '';
  return !was ? 'A chassis was set' : now ? 'The chassis moved' : 'The chassis was taken off';
}
const chassisWords = (list: LampList) => chassisSince(list.body.step?.beside, list.body.chassis);
/** The body is built with just these lamps: then it says itself what came of them. Null: it is not, or with another chassis. */
function planBuilt(list: LampList, want: readonly StepLamp[]): ReadonlyMap<string, PlannedLamp> | null {
  const { step: b, info } = list.body;
  if (!b || !info || info.notClosed || b.lamps.length !== want.length || chassisWords(list)) return null;
  const left = [...b.lamps], out = new Map<string, PlannedLamp>();
  for (const w of want) {
    const l = builtAs(list, w, left);
    if (!l) return null;
    const i = info.lamps.find((x) => x.id === l.id);
    out.set(w.id, i ? { made: i.made, notes: i.notes, ...('led' in i ? { led: i.led } : {}) } : { made: true, notes: [] });
    left.splice(left.indexOf(l), 1);
  }
  return out;
}
// Would a lamp come out in another way than the body has it? (What only tells how it looks does not count.)
function otherNow(was: LampsInfo['lamps'][number], now: PlannedLamp): boolean {
  const told = (l: readonly string[]) => l.filter((n) => !SAID_BEFORE.has(n) && n !== 'solid').sort().join();
  if (was.made !== now.made || told(was.notes) !== told(now.notes)) return true;
  if (was.led === undefined || now.led === undefined) return false;
  return !was.led || !now.led ? !!was.led !== !!now.led : apart(was.led.tip, now.led.tip) > 0.05 || apart(was.led.dir, now.led.dir) > 0.02;
}
const keyOf = (p: LampsParams | null | undefined) => (p?.lamps.length ? shortMark(JSON.stringify(p.lamps.map((l) => cutKey(l, p.sizes)).sort())) : '');
/** Names what the step cuts: the same key, the same body. '' for nothing. */
export const stepKey = (list: LampList) => keyOf(lampsStep(list));
/** Is the body built with just these lamps? */
export const isBuilt = (list: LampList) => !makeWords(list);

// The sizes that change what fits in a lamp; and those that do so too when it touches another.
const FITS = ['glass', 'glue', 'ledge', 'wall', 'lensRoom', 'holder', 'ledRoom', 'wires', 'skin', 'box', 'wheel'] as const;
/** What a lamp is asked as, so that those that touch it give way as they will. (One that is not chosen yet may get glass; a painted one has no pocket, like an LED alone.) */
const askedAs = (x: LampSide, r: LampRow): StepLamp['make'] => (r.kind === 'led' ? 'led' : !x.said ? 'glassled' : x.said.make === 'paint' ? 'led' : x.said.make);
interface Beside {
  x: LampSide;
  r: LampRow;
  /** With all that decide what fits in it: the other side, those that touch it, and so on. */
  group: Beside[];
  touches: boolean;
}
const TOUCHES = 1;
const besides = new WeakMap<LampList, Beside[]>();
function besideOf(list: LampList): Beside[] {
  const kept = besides.get(list);
  if (kept) return kept;
  const all = list.rows.flatMap((r) => r.on.map((x): Beside & { box: [Vec3, Vec3] | null; next: number[] } => ({ x, r, group: [], touches: false, next: [], box: x.curve.length ? [[0, 1, 2].map((k) => Math.min(...x.curve.map((p) => p[k]!))) as Vec3, [0, 1, 2].map((k) => Math.max(...x.curve.map((p) => p[k]!))) as Vec3] : null })));
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i]!, b = all[j]!, near = !!a.box && !!b.box && [0, 1, 2].every((k) => a.box![0][k]! - b.box![1][k]! < TOUCHES && b.box![0][k]! - a.box![1][k]! < TOUCHES);
      if (near) a.touches = b.touches = true;
      if (near || a.r === b.r) a.next.push(j), b.next.push(i);
    }
  const done = new Set<number>();
  for (let i = 0; i < all.length; i++) {
    if (done.has(i)) continue;
    const group = [i];
    done.add(i);
    for (const k of group) for (const n of all[k]!.next) if (!done.has(n)) done.add(n), group.push(n);
    for (const k of group) all[k]!.group = group.map((n) => all[n]!);
  }
  besides.set(list, all);
  return all;
}
// The light of a lamp of which all lights up, but as a round spot.
const spotOf = (s: LampSay | null): LampSay | null => (s?.whole ? { ...s, whole: undefined } : s);
/** round: as if they all light up in a round spot only. */
function fitKeys(list: LampList, round = false): Map<LampSide, string> {
  const z = engineSizes(list.sizes), at = new Map(besideOf(list).map((b) => [b.x, shortMark(JSON.stringify([shapeOf(b.x, b.r), b.x.normal]))])), base = [list.body.on ?? '', list.body.chassis ?? '', !list.choices.uneven, FITS.map((k) => z[k])];
  const as = (b: Beside) => { const m = askedAs(b.x, b.r); return m === 'glass' || m === 'glassled' ? 'glass' : m === 'lens' ? `lens ${b.x.said?.lens ?? 0} ${z.lensDeep}` : ''; };
  return new Map(besideOf(list).map((b) => [b.x, shortMark(JSON.stringify([...base, at.get(b.x), lightOf(round ? spotOf(b.x.said) : b.x.said, b.r), b.group.filter((o) => o !== b).map((o) => [at.get(o.x), o.touches ? as(o) : '']), b.touches ? as(b) : '']))]));
}
/** The lamps of these rows, with those that touch them, so that the pockets give way as they do in the step. */
export const withBeside = (list: LampList, rows: readonly LampRow[]): StepLamp[] => {
  const on = new Set(besideOf(list).filter((b) => rows.includes(b.r)).flatMap((b) => b.group.map((o) => o.x)));
  return list.rows.flatMap((r) => r.on.flatMap((x) => (on.has(x) && x.step ? [x.step] : [])));
};
export interface FitQuery {
  /** The same key, the same question. */
  key: string;
  sizes: LampsParams['sizes'];
  leds: (LedSize & { key: string })[];
  lamps: StepLamp[];
  /** What does the step make of these, each with its own make and LED? Else: what fits in each. */
  together?: true;
}
/** What still has to be asked with "lampfit" (add the chassis as `around`); null: nothing. Give the answer to addFits. */
export function fitQuery(list: LampList): FitQuery | null {
  const sizes = engineSizes(list.sizes), ledsOf = (x: LampSide) => [...LED_KEYS.map((k) => list.leds[k]), ...(x.said?.own ? [x.said.own] : [])];
  const about = (missing: (x: LampSide, r: LampRow) => LedSize[], round: boolean): FitQuery | null => {
    const leds = new Map<string, LedSize>(), ask = new Set<LampSide>(), lamps: StepLamp[] = [];
    for (const { x, r, group } of besideOf(list)) {
      if (r.kind === 'lamp' && x.curve.length < 3) continue;
      const want = missing(x, r);
      for (const l of want) leds.set(ledId(l), l);
      if (want.length) for (const b of group) if (b.r.kind === 'led' || b.x.curve.length >= 3) ask.add(b.x);
    }
    if (!ask.size) return null;
    const ids = round ? fitKeys(list, true) : null;
    for (const { x, r } of besideOf(list)) {
      const id = ids?.get(x) ?? x.fitKey, make = askedAs(x, r);
      if (!ask.has(x) || lamps.some((l) => l.id === id)) continue;
      lamps.push({ id, name: r.one, make, ...shapeOf(x, r), normal: x.normal, led: { ...ledOf(list, x.say) }, ...(make === 'lens' && x.said?.lens ? { lens: x.said.lens } : {}), ...lightOf(round ? spotOf(x.said) : x.said, r), ...(r.kind === 'lamp' ? { round: !list.choices.uneven } : {}) });
    }
    return { key: shortMark(JSON.stringify([lamps.map((l) => l.id), [...leds.keys()]])), sizes, leds: [...leds].map(([key, l]) => ({ key, ...l })), lamps };
  };
  const first = about((x) => ledsOf(x).filter((l) => !x.fresh || (!x.fit!.off && !x.fit!.leds[ledId(l)])), false);
  if (first) return first;
  if (list.together) return { key: planKey(list, list.together), sizes, leds: [], lamps: list.together, together: true };
  // (All of it cannot light up: would a round spot?)
  return early(list) ? null : about((x, r) => (r.kind === 'lamp' && x.said?.whole && (x.blocked === 'led' || x.why === 'noled' || x.why === 'tight') ? ledsOf(x).filter((l) => !x.spot || (!x.spot.off && !x.spot.leds[ledId(l)])) : []), true);
}
// ---- another LED in a lamp that has others beside it
/** So close (mm) an LED, its holder or its light box can run into another lamp. */
const REACH = 8;
function boxOf(x: LampSide): [Vec3, Vec3] {
  const p = x.curve.length ? x.curve : [x.at];
  return [[0, 1, 2].map((k) => Math.min(...p.map((q) => q[k]!))) as Vec3, [0, 1, 2].map((k) => Math.max(...p.map((q) => q[k]!))) as Vec3];
}
/** Does this LED come out in these sides of a lamp, beside all other lamps? Undefined: the engine was not asked yet, see trialQuery. */
function trial(list: LampList, r: LampRow, sides: Sides, led: LedKey): boolean | undefined | StepLamp[] {
  const on = forSides(r, sides).filter((x) => isLit(x.say));
  if (!on.length || early(list) || list.choices.none || waits(r) || on.every((x) => x.say!.led === led && !x.blocked)) return true;
  const boxes = on.map(boxOf), near = list.rows.some((o) => o.on.some((y) => y.step && on.some((x, i) => { if (x === y) return false; const b = boxOf(y), a = boxes[i]!; return [0, 1, 2].every((k) => a[0][k]! - b[1][k]! < REACH && b[0][k]! - a[1][k]! < REACH); })));
  if (!near) return true;
  const lamps = list.rows.flatMap((o) => o.on.flatMap((x) => { const s = on.includes(x) ? stepOf(list, r, { ...x, say: { ...x.say!, led, own: undefined } }) : x.step; return s ? [s] : []; }));
  const plan = list.fits?.plans.get(planKey(list, lamps));
  return plan ? !lamps.some((l) => { const p = plan.get(l.id); return !!p && !!notSo(l, p); }) : lamps;
}
const comesOut = (list: LampList, r: LampRow, sides: Sides, led: LedKey) => { const t = trial(list, r, sides, led); return typeof t === 'object' ? undefined : t; };
/** On the page of a lamp: the next LED of "Which LED?" that is still to be tried beside the other lamps; null: none. For addFits, like fitQuery. */
export function trialQuery(list: LampList, r: LampRow, sides: Sides = 'both'): FitQuery | null {
  if (list.checking || !isLit(sayOf(r, sides))) return null;
  const s = sayOf(r, sides)!, fits = forSides(r, sides).map((x) => x.fit);
  for (const k of LED_KEYS) {
    const is = verdictOf(fits, list.leds[k], howOf(s)).is, t = is === 'fits' || is === 'tight' ? trial(list, r, sides, k) : true;
    if (typeof t === 'object') return { key: planKey(list, t), sizes: engineSizes(list.sizes), leds: [], lamps: t, together: true };
  }
  return null;
}
/** The LED to take when this one does not fit: the largest that does, beside the other lamps too. */
function betterLed(list: LampList, r: LampRow, sides: Sides): LedKey | null {
  const on = forSides(r, sides), x = on.find((y) => y.blocked === 'led');
  if (!x) return null;
  const not = LED_KEYS.filter((k) => (x.beside && list.leds[k].d >= ledOf(list, x.say).d) || !comesOut(list, r, sides, k));
  return bestLed(list.leds, list.sizes, on.map((y) => y.fit), howOf(x.say!), false, new Set(not.map((k) => ledId(list.leds[k]))));
}
/** The largest smaller LED that fits as well; note: and of which the engine does not say that. */
function smallerLed(list: LampList, r: LampRow, sides: Sides, note = ''): LedKey | null {
  const on = forSides(r, sides).filter((x) => isLit(x.say)), s = on[0]?.say;
  if (!s) return null;
  const now = Math.min(...on.map((x) => ledOf(list, x.say).d)), how = howOf(s);
  return [...LED_KEYS].reverse().find((k) => {
    const led = list.leds[k], is = led.d < now ? verdictOf(on.map((x) => x.fit), led, how).is : 'no';
    return (is === 'fits' || is === 'tight') && !on.some((x) => note && x.fit!.leds[ledId(led)]?.[how].notes?.includes(note)) && comesOut(list, r, sides, k) !== false;
  }) ?? null;
}
/** All of it cannot light up, but a round spot can. Undefined: not known yet. */
function onlySpot(list: LampList, r: LampRow, x: LampSide): boolean | undefined {
  const s = isLit(x.say) ? x.say : x.said;
  if (r.kind !== 'lamp' || !s?.whole) return false;
  if (!x.spot) return undefined;
  const how = howOf(s), of = x.blocked ? [ledOf(list, s)] : LED_KEYS.map((k) => list.leds[k]);
  return of.some((l) => ['fits', 'tight'].includes(verdictOf([x.spot], l, how).is));
}
/** What was known, with the answer of "lampfit" to this question added. most: how many lamps are remembered. */
export function addFits(fits: LampFits | null, q: Pick<FitQuery, 'key' | 'together'>, answer: FitAnswer, most = 300): LampFits {
  const lamps = new Map(fits?.lamps ?? []), plans = new Map(fits?.plans ?? []), short = (m: Map<string, unknown>, n: number) => { while (m.size > n) m.delete(m.keys().next().value!); };
  if (q.together) {
    plans.delete(q.key);
    plans.set(q.key, new Map(answer.lamps.map((l) => [l.id, { made: l.made !== false, notes: l.notes ?? [], ...('led' in l ? { led: l.led } : {}) }])));
    short(plans, 40);
    return { lamps, plans };
  }
  for (const { leds, made: _, led: _2, notes: _3, ...l } of answer.lamps) {
    const was = lamps.get(l.id);
    lamps.delete(l.id);
    lamps.set(l.id, { ...l, leds: { ...was?.leds, ...Object.fromEntries((leds ?? []).map((k) => [k.key, k])) } });
  }
  short(lamps, most);
  return { lamps, plans };
}
const glazed = (l: StepLamp) => l.make === 'glass' || l.make === 'glassled';
// (The LED behind it does not change the glass: another one, and the glass that was made or saved is still right.)
const glassKeyOf = (z: LampsParams['sizes'], lamps: readonly StepLamp[], on: string) => shortMark(JSON.stringify([on, z.room, CUTS.glass.map((k) => z[k]), lamps.map((l) => [l.id, l.points?.map(round500), round500(l.normal), l.round !== false])]));
/** What "lampglass" is asked, on the body before the lamps are cut; null: no glass. key: of the glass as it is asked now. */
export function glassQuery(list: LampList): { key: string; params: LampsParams } | null {
  const p = lampsStep(list), { step, info } = list.body;
  // (No glass for a lamp that could not be cut, under tape say.)
  const uncut = (l: StepLamp) => !chassisWords(list) && !!info?.lamps.some((i) => i.id === l.id && !i.made && !i.hole) && !!step?.lamps.some((b) => b.id === l.id && cutKey(b, step.sizes) === cutKey(l, p!.sizes));
  const lamps = p?.lamps.filter((l) => glazed(l) && !uncut(l)) ?? [];
  return lamps.length ? { key: glassKeyOf(p!.sizes, lamps, list.body.on ?? ''), params: { sizes: p!.sizes, lamps } } : null;
}
const glassNow = (list: LampList) => (list.glass && list.glass.key === glassQuery(list)?.key ? list.glass : null);
/** How many pieces of glass there are to print. */
export const pieceCount = (list: LampList) => glassNow(list)?.parts.length ?? glassQuery(list)?.params.lamps.length ?? 0;
/** Where the LED of a lamp goes, to draw it: the middle of its tip, the way into the car, its size, and whether it fits. */
export function ledPlace(list: LampList, x: LampSide): { tip: Vec3; dir: Vec3; led: LedSize; verdict: Verdict; wires: number } | null {
  if (!x.say || (x.say.make !== 'glassled' && x.say.make !== 'led')) return null;
  // (Where the step puts it; one that does not fit is shown where it would go.)
  if (x.lit === null && !x.blocked) return null;
  const led = ledOf(list, x.say), at = (!x.blocked && x.lit) || x.fit?.leds[ledId(led)]?.[howOf(x.say)];
  return at?.tip && at.dir ? { tip: at.tip, dir: at.dir, led, verdict: verdictOf([x.fit], led, howOf(x.say)), wires: list.sizes.wires } : null;
}

// What is there on the body of this row, and what is still to do.
const middleOfStep = (l: StepLamp): Vec3 => l.at ?? middleOf(l.points ?? [[0, 0, 0]]);
// What was cut: one that was not made, or a glass that only fills a hole of the model, changed nothing.
const cutThere = (list: LampList) => (list.body.info?.notClosed ? [] : list.body.step?.lamps ?? []).filter((l) => !list.body.info?.lamps.some((i) => i.id === l.id && !i.made));
function settle(list: LampList, r: LampRow) {
  const there = cutThere(list), was = (x: LampSide) => there.some((l) => apart(middleOfStep(l), x.at) < Math.max(1, 0.35 * r.size)), since = !!chassisWords(list);
  for (const x of r.on) {
    const at = x.step ? builtAs(list, x.step) : undefined, info = at && list.body.info?.lamps.find((l) => l.id === at.id);
    // (Cut for a chassis that stood elsewhere: what fits now is not said of the hole that is there.)
    x.moved = since && !!info && !!x.plan && !list.checking && otherNow(info, x.plan);
    x.done = x.step ? !!at && !x.moved : !was(x);
    x.old = !x.done && was(x);
    const told = at && !x.moved ? info : x.plan;
    x.notes = told?.notes ?? [];
    x.lit = told && 'led' in told ? told.led : undefined;
    // (On a body that is not closed none is cut, whatever the step asks.)
    x.missed = !!x.step && x.done && (!!list.body.info?.notClosed || (!!info && !info.made && !(x.notes.includes('hole') && x.step.make === 'glass')));
  }
  const said = r.on.filter((x) => x.say), cut = said.filter((x) => x.step);
  if (r.ask) r.state = 'ask';
  else if (!said.length) r.state = r.on.some((x) => !x.done) ? 'changed' : 'choose';
  else if (said.some((x) => x.blocked)) r.state = 'blocked';
  else if (r.on.every((x) => x.done)) r.state = !cut.length ? 'plain' : cut.some((x) => x.missed) ? 'failed' : 'made';
  else r.state = r.on.some(was) ? 'changed' : 'make';
}

// ------------------------------------------------------------ the questions

export interface LampButton {
  act: 'reply' | 'make' | 'led' | 'spot' | 'tape' | 'corners' | 'drag' | 'put';
  value?: string;
  text: string;
  /** The advised one. */
  main?: boolean;
}
export interface Ask {
  kind: 'whole' | 'lamp' | 'edge' | 'check';
  bold: string;
  text: string;
  buttons: LampButton[];
  /** Under the question. */
  link: LampButton | null;
  /** The edges to show: yellow, and white dashes. */
  part: Outline[];
  whole: Outline[];
}
const reply = (value: LampReply, text: string, main = false): LampButton => ({ act: 'reply', value, text, ...(main ? { main } : {}) });
const CORNERS: LampButton = { act: 'corners', text: 'None of these? Click its corners yourself' };
const wordFor = (r: LampRow) => (r.role === 'headlamp' ? 'headlight' : r.role === 'taillamp' ? 'taillight' : 'lamp');
function askOf(list: LampList, r: LampRow, why: string): Ask | null {
  const s = r.saved, part = r.on.flatMap((x) => (x.outline ? [x.outline] : [])), base = { part, whole: [], link: null };
  if (s?.not) return null;
  if (s?.check) return { ...base, kind: 'check', bold: 'The body changed here.', text: r.kind === 'led' ? 'Is the LED still in the right place?' : 'Does the lamp still fit?', buttons: [reply('fits', 'It fits', true), ...(r.kind === 'lamp' ? [{ act: 'drag' as const, text: 'Change it' }] : []), reply('out', 'Leave it out')] };
  if (r.own) return null;
  // (An open car gets no questions: a doubtful lamp just waits until something is chosen for it.)
  if (!part.length) return list.body.openCar ? null : { ...base, kind: 'edge', bold: `Where is the edge of this ${wordFor(r)}?`, text: NO_EDGE, buttons: [{ act: 'corners', text: 'Click its corners', main: true }, { act: 'put', text: 'Put one on' }, reply('not', 'Not a lamp')] };
  if (!why || s?.answer || s?.edge || s?.outline || s?.carried || list.body.openCar) return null;
  const whole = r.edges.find((e) => e.what === 'whole');
  if (whole) return { ...base, kind: 'whole', bold: `Is this the whole ${wordFor(r)}?`, text: 'Anvil sees an edge round the yellow part, and more edges beside it.', buttons: [reply('whole', 'Take the whole lamp', true), reply('part', 'Only the yellow part'), reply('not', 'Not a lamp')], link: CORNERS, whole: Object.values(whole.by) };
  const other = (['wider', 'narrower'] as const).flatMap((w) => (r.edges.some((e) => e.what === w) ? [reply(w, w === 'wider' ? 'Take the wider edge' : 'Take the smaller edge')] : []));
  return { ...base, kind: 'lamp', bold: `Is this a ${wordFor(r)}?`, text: why, buttons: [reply('yes', 'It is a lamp', true), ...other, reply('not', 'Not a lamp')], link: CORNERS, whole: r.edges.filter((e) => e.what === 'wider').flatMap((e) => Object.values(e.by)) };
}
/** One of the five chosen: what belongs to another choice, its LED say, is forgotten. Chosen for both sides that differ, both become as the one that is this already. */
export function makeLamp(list: LampList, r: LampRow, sides: Sides, m: LampMake): LampChoices {
  const as = r.apart && forSides(r, sides).length > 1 ? (r.on.find((x) => x.said && x.say?.make === m) ?? r.on.find((x) => x.said)) : null;
  return setLamp(list, as ? { ...r, on: r.on.map((x) => ({ ...x, said: as.said, say: as.say })) } : r, sides, { make: m, ...(m === 'glassled' || m === 'led' ? {} : { led: null, own: null }), ...(m === 'led' ? {} : { glow: null }) });
}
/** A button of a question or a warning pressed. Null: the page has to do it (corners, drag, put). */
export function press(list: LampList, r: LampRow, b: LampButton, sides: Sides = 'both'): LampChoices | null {
  if (b.act === 'reply') return answerLamp(list, r, b.value as LampReply);
  if (b.act === 'make') return makeLamp(list, r, sides, b.value as LampMake);
  if (b.act === 'led') return setLamp(list, r, sides, { led: b.value as LedKey });
  // (Asked with an LED, by "All lamps at once", it gets its LED.)
  if (b.act === 'spot') return setLamp(list, r, sides, { make: forSides(r, sides).find((x) => x.said)?.said?.make ?? null, whole: null });
  if (b.act === 'tape') return setLamp(list, r, sides, { overTape: true });
  return null;
}
/** "Cut it anyway": only this lamp is cut again, the others stay as the body has them. Null: there is no tape in its way. */
export function cutAnyway(list: LampList, r: LampRow, sides: Sides = 'both'): { choices: LampChoices; step: LampsParams } | null {
  const b = list.body.step, z = engineSizes(list.sizes), keys = new Set(forSides(r, sides).flatMap((x) => (x.step && x.notes.includes('tape') ? [cutKey(x.step, z)] : [])));
  if (!b || !keys.size) return null;
  return { choices: setLamp(list, r, sides, { overTape: true }), step: { sizes: b.sizes, lamps: b.lamps.map((l) => (keys.has(cutKey(l, b.sizes)) ? { ...l, overTape: true } : l)) } };
}
/** The lamps that wait for an answer: the page shows the question of the one that is picked, else the first. */
export const askRows = (list: LampList) => list.rows.filter((r) => r.ask);
const waits = (r: LampRow) => !!r.ask && r.ask.kind !== 'check';

// ------------------------------------------------------------ one lamp's own page

export const MAKE_NAMES: Record<LampMake, string> = { glass: 'Clear glass', glassled: 'Glass + LED', led: 'LED, no glass', lens: 'Bought lens', paint: 'Painted' };
/** In the list of choices, and under the five cards. */
export const MAKE_SHORT: Record<LampMake, string> = { glass: 'You print it, it goes in from the front', glassled: 'The same, with an LED behind it', led: 'A round hole, the LED shows', lens: 'A round lens you buy', paint: 'Stays closed, nothing is cut' };
const MAKE_TEXT: Record<LampMake, string> = { glass: 'You print it. It goes in from the front and sits on a ledge.', glassled: 'Printed clear glass, with an LED behind it.', led: 'A round hole. The LED itself shows.', lens: 'A round lens you buy. You glue it in from the front.', paint: 'Stays closed. Nothing is cut.' };
export const ledName = (key: LedKey | 'own', own?: LedSize) => `${key === 'own' ? Number((own?.d ?? 3).toFixed(2)) : key} mm`;

/** What one side becomes, in a few words: "Glass + LED, 3 mm". */
export function sayText(s: LampSay | null): string {
  if (!s) return '';
  if (s.make === 'glassled') return `Glass + LED, ${ledName(s.led ?? DEFAULT_LED, s.own)}`;
  if (s.make === 'led') return `${s.glow ? 'Glows' : 'LED'}, ${ledName(s.led ?? DEFAULT_LED, s.own)}`;
  return s.make === 'lens' ? `Bought lens, ${s.lens} mm` : MAKE_NAMES[s.make];
}
/** What the page of a lamp shows for these sides: null when left and right differ, or nothing was chosen. */
export function sayOf(r: LampRow, sides: Sides = 'both'): LampSay | null {
  const l = forSides(r, sides);
  return l.length > 1 && r.apart ? null : (l[0]?.say ?? null);
}
export interface MakeCard {
  make: LampMake;
  name: string;
  short: string;
  on: boolean;
  /** "no room" and why; it can still be opened (for an LED of your own size), unless never. */
  no: string;
  why: string;
  never: boolean;
}
/** An LED by hand where nothing can hold it: beside the body, or over a hole in it. Only another place helps. */
export const nowhere = (r: LampRow): boolean => r.kind === 'led' && r.on.some((x) => x.fit?.off || isOpen(x.fit));
const leaveIt = (floor: boolean) => (floor ? 'Leave it as it is' : 'Leave it open');
const noSeat = (floor: boolean) => `This lamp is already a ${floor ? 'hollow' : 'hole'}, so a lens has no seat.`;
const HOLE_LED = 'This lamp is already a hole, so nothing can hold an LED.';
/** The five choices of a lamp. */
export function makeCards(list: LampList, r: LampRow, sides: Sides = 'both'): MakeCard[] {
  const on = forSides(r, sides), fits = on.map((x) => x.fit), known = fits.every((f) => !!f), f = known ? (fits as KnownFit[]) : [], hole = f.some((x) => x.hole), through = f.some(isOpen), now = sayOf(r, sides);
  return MAKES.map((make) => {
    let no = '', why = '', never = false;
    if (known && f.some((x) => x.off) && make !== 'paint') (no = 'not here'), (why = 'It does not lie on the body.'), (never = true);
    else if (known && (make === 'glass' || make === 'glassled') && !hole && least(f.map((x) => x.see ?? 1)) < NOTHING) (no = 'no room'), (why = 'The ledge fills the whole lamp.'), (never = true);
    else if (known && (make === 'glassled' || make === 'led')) {
      if (through) (no = 'no room'), (why = HOLE_LED), (never = true);
      else if (early(list) ? least(f.map((x) => x.across ?? 0)) < list.leds['1.8'].d + 2 * list.sizes.ledRoom : list.body.hollow || list.choices.solid) {
        const hows = make === 'glassled' ? (['glass'] as const) : (['bare', 'glow'] as const), all = [...LED_KEYS.map((k) => list.leds[k]), ...(now?.own ? [now.own] : [])];
        // (A light box that would show is no matter of room: a round spot still fits.)
        if (early(list) || all.every((l) => hows.every((h) => { const v = verdictOf(fits, l, h); return v.is === 'no' && !v.why.includes('shows'); }))) (no = 'no room'), (why = early(list) ? 'The lamp is too small for an LED.' : noRoom(verdictOf(fits, list.leds['1.8'], hows[0])));
      }
    } else if (known && make === 'lens') {
      if (hole) (no = 'not here'), (why = noSeat(!through)), (never = true);
      else if (least(f.map((x) => x.lens?.largest ?? 0)) < 1) (no = 'no room'), (why = 'The lamp is too small for a lens.'), (never = true);
    }
    const open = make === 'paint' && hole;
    return { make, name: open ? leaveIt(!through) : MAKE_NAMES[make], short: open ? `Nothing is cut, the ${through ? 'hole' : 'hollow'} stays` : MAKE_SHORT[make], on: now?.make === make, no, why, never };
  });
}
/** Under the five cards. */
export function makeText(r: LampRow, make: LampMake, mark: LampMark = 'none'): string {
  if (make === 'glass' && r.hole) return `You print it. It fills the ${r.floor ? 'hollow' : 'hole'} from the front.`;
  if (make === 'paint' && r.hole) return r.floor ? 'Nothing is cut. The hollow in the model stays.' : 'Nothing is cut. The hole in the model stays open.';
  if (make !== 'paint' || mark === 'none') return MAKE_TEXT[make];
  return !r.edge ? `Stays closed. This ${r.end === 'front' ? 'nose' : 'tail'} is smooth, so a small mark shows you where to paint.` : `Stays closed. A ${mark === 'dent' ? 'shallow dent' : 'thin line round it'} shows you where to paint.`;
}

const meetsWhat = (v: Pick<Verdict, 'meets'>) => (v.meets === 'wheel' ? 'the wheel well' : v.meets === 'chassis' ? 'the chassis' : 'the car behind it');
// Why there is no room, as a sentence, and what helps. box: a round spot does. smaller: a smaller LED does.
function noRoom(v: Pick<Verdict, 'why' | 'meets'>, box = false, smaller = false): string {
  if (v.why.includes('hole')) return HOLE_LED;
  if (v.why.includes('solid') || v.why.includes('glow')) return 'A thin wall that glows needs a hollow body.';
  if (v.why.includes('off')) return 'There is no body all round it.';
  if (v.why.includes('thin')) return 'The body is too thin here: hardly any floor would be left behind the glass.';
  if (v.why.includes('shows')) return `You would see it from outside.${box ? ' Light a round spot instead.' : ''}`;
  if (v.why.includes('beside')) return box ? 'It runs into the lamp beside it. Light a round spot instead.' : `It runs into the lamp beside it.${smaller ? ' Take a smaller one, or move the two apart.' : ''}`;
  if (box) return 'There is no room to light up all of the lamp. Light a round spot instead.';
  const wide = v.why.includes('wide'), behind = v.why.includes('behind');
  return wide && behind ? `It is too wide and meets ${meetsWhat(v)}.` : wide ? 'It is too wide for this lamp.' : `It meets ${meetsWhat(v)}.`;
}
export interface LedRow {
  key: LedKey | 'own';
  name: string;
  on: boolean;
  is: Verdict['is'];
  /** At the right: "fits, 1.4 mm left", "tight", "no room". */
  right: string;
  /** Under it. */
  text: string;
}
/** "Which LED?" */
export function ledRows(list: LampList, r: LampRow, sides: Sides = 'both', size: LampLength = inMm): LedRow[] {
  const on = forSides(r, sides), now = sayOf(r, sides), how = now ? howOf(now) : r.kind === 'led' ? 'bare' : 'glass', fits = on.map((x) => x.fit), hole = fits.some(isOpen);
  return [...LED_KEYS, 'own' as const].map((key) => {
    const led = key === 'own' ? now?.own : list.leds[key], v: Verdict = led && (!early(list) || hole) ? verdictOf(fits, led, how) : { is: '', left: 0, deep: 0, why: [] }, solid = fits.some((f) => f?.solid);
    // (Beside the other lamps this one did not come out, nor will a wider one.)
    if (led && now?.led && led.d >= ledOf(list, now).d && on.some((x) => x.beside && x.blocked === 'led')) (v.is = 'no'), (v.deep = 0);
    // (Another one is tried there first. Till that is known nothing is said of it.)
    const out = now && key !== 'own' && (v.is === 'fits' || v.is === 'tight') ? comesOut(list, r, sides, key) : true, inTheWay = out === false;
    if (!out) (v.is = inTheWay ? 'no' : ''), (v.deep = 0);
    const said = v.is === 'fits' || v.is === 'tight' ? on.flatMap((x) => (led && x.fit?.leds[ledId(led)]?.[how].notes) || []) : [], holder = [said.includes('seen') && 'You can see its holder.', said.includes('holder') && 'Its holder is thin in places.'].filter(Boolean).join(' ');
    const weak = v.is === 'fits' && v.deep > list.sizes.deep && r.kind === 'lamp' ? `It ends ${size(v.deep)} deep, so its light is weak.` : '';
    return {
      key, name: key === 'own' ? 'My own size' : `${key} mm round`, on: now?.led === key, is: v.is,
      right: v.is === 'fits' ? (v.left < FAR && !solid ? `fits, ${size(v.left)} left` : 'fits') : v.is === 'no' ? 'no room' : v.is,
      text: [v.is === 'tight' ? (v.left < list.sizes.wires * 0.6 ? `Only ${size(v.left)} for its wires. Bend them right behind it.` : `Its wires have ${size(v.left)}, ${bare(size(list.sizes.wires))} is better.`) : inTheWay ? 'The lamp beside it is in the way.' : weak, holder].filter(Boolean).join(' '),
    };
  });
}
/** "How wide is your lens, in mm?": the sizes to pick (null: Other), and the line under them. Lenses are always in mm. */
export function lensRow(r: LampRow, sides: Sides = 'both'): { sizes: { mm: number | null; text: string; on: boolean }[]; line: Line; largest: number | null } {
  const on = forSides(r, sides), known = on.every((x) => x.fit && !x.fit.hole), largest = known ? least(on.map((x) => x.fit!.lens?.largest ?? 0)) : null, now = sayOf(r, sides)?.lens;
  // (Anvil took a smaller one by itself.)
  const thin = !!largest && now != null && now < largest - 1e-6 && on.every((x) => x.said?.lens == null);
  const usual = [2, 3, 4].filter((n) => largest == null || n < largest - 0.15), all = largest ? [...usual, largest] : usual;
  return {
    sizes: [...all.map((mm) => ({ mm, text: String(mm), on: now === mm })), { mm: null, text: 'Other', on: now != null && !all.includes(now) }],
    line: { bold: largest ? `${largest} mm is the largest that fits${thin ? ',' : '.'}` : '', text: `${thin ? `but it leaves the body thin. ${now} mm does not. ` : ''}Measure your lens at its widest part.` },
    largest,
  };
}
export interface LampWarning extends Line {
  kind: 'moved' | 'noled' | 'nolens' | 'cut' | 'hole' | 'thin' | 'narrow' | 'deep' | 'sideways' | 'tape' | 'failed' | 'off' | 'over' | 'note';
  /** Red: it is in the way of Done. */
  bad: boolean;
  buttons: LampButton[];
  /** Left and right differ: the side it is about, and its buttons are for. */
  side?: Side;
}
const PAINT: LampButton = { act: 'make', value: 'paint', text: 'Paint it instead' };
const SPOT: LampButton = { act: 'spot', text: 'Light a round spot' };
const EDGE: LampButton = { act: 'drag', text: 'Drag the edge' };
type Told = Line & {
  /** In the list, and beside its name on the car: "it runs into the lamp beside it". */
  short: string;
  buttons?: LampButton[];
};
const isLit = (s: LampSay | null) => s?.make === 'glassled' || s?.make === 'led';
/** From this wide a bought lens can be taken a size smaller. */
const smallerLens = (s: LampSay | null) => (s?.lens ?? 0) > LENS_SIZES.at(-1)!;
// Why the engine does not make a lamp as it was asked, and what the user can do. s: what it was to become. smaller: a smaller LED does fit.
function cannot(why: string | undefined, s: LampSay | null, smaller = false): Told {
  const lens = s?.make === 'lens', led = isLit(s), other = smaller ? 'Take a smaller one.' : 'Choose something else for it.';
  if (why === 'thin') return { bold: 'The body is too thin here.', text: `Hardly any floor would be left behind the ${lens ? `lens. ${smallerLens(s) ? 'Take a smaller lens, set' : 'Set'} it less deep under More` : 'glass. Take thinner glass under More'}, or paint it.`, short: 'the body is too thin there' };
  if (why === 'beside') return led && s!.whole ? { bold: 'Its light box runs into the lamp beside it.', text: 'Light a round spot instead.', short: 'the light box runs into the lamp beside it', buttons: [SPOT] } : led ? { bold: 'Its LED runs into the lamp beside it.', text: `${smaller ? 'Take a smaller LED, or move' : 'Move'} the two apart.`, short: 'the LED runs into the lamp beside it' } : { bold: 'It runs into the lamp beside it.', text: 'Two lamps cannot share one place. Drag its edge away from the other, or paint it.', short: 'it runs into the lamp beside it', buttons: [EDGE] };
  if (why === 'shows') return { bold: 'Its light box would show.', text: 'You would see it from outside, so Anvil does not make it. Light a round spot instead.', short: 'the light box would show', buttons: [SPOT] };
  if (why === 'wide') return { bold: 'The LED is too wide for it.', text: other, short: 'the LED is too wide for it' };
  if (why === 'behind') return { bold: 'There is no room behind it for the LED.', text: other, short: 'there is no room behind it for the LED' };
  if (why === 'off') return { bold: 'It does not lie on the body.', text: 'Drag it onto the car.', short: 'it is not on the car' };
  if (why === 'lens') return { bold: 'The lens is too wide for it.', text: 'Take a smaller one.', short: 'the lens is too wide for it' };
  if (why === 'hole') return { bold: 'It is already a hole in the model.', text: 'It stays as it is, so nothing has to be cut.', short: 'it is a hole already' };
  if (why === 'glow' || why === 'solid') return { bold: 'A thin wall that glows needs a hollow body.', text: 'Make the body hollow first, or take an open hole.', short: 'a wall that glows needs a hollow body' };
  if (why === 'tape') return { bold: 'There is tape on it.', text: 'Take the tape off, or cut it anyway.', short: 'there is tape on it' };
  return { bold: 'Anvil found no way to cut it.', text: 'Choose something else for it, or paint it.', short: 'Anvil found no way to cut it' };
}
// What the engine says about a lamp it makes. (Deep and sideways are told by the user's own sizes.) smaller: the LED that does not have this.
function told(note: string, s: LampSay | null, smaller: LedKey | null = null): Told {
  const lens = s?.make === 'lens', whole = isLit(s) && s!.whole, other = smaller ? `Take the ${smaller} mm LED.` : 'Choose something else for it, or leave it so.';
  if (note === 'wide') return { bold: 'It has no place for its LED.', text: `The LED is too wide for it, so only the glass is cut. ${other}`, short: 'the LED is too wide' };
  if (note === 'behind') return { bold: 'It has no place for its LED.', text: `There is no room behind it, so only the glass is cut. ${other}`, short: 'there is no room for the LED' };
  if (note === 'shows') return { bold: 'It has no place for its LED.', text: 'Its light box would show, so only the glass is cut. Light a round spot instead.', short: 'the light box would show', buttons: [SPOT] };
  if (note === 'ledge') return { bold: 'A part of its ledge is left out.', text: 'It would be too thin to print there. Glue the glass on the rest.', short: 'a part of the ledge is left out, so glue the glass on the rest' };
  if (note === 'seen') return whole ? { bold: 'You can see its light box.', text: 'It shows from some side of the car. Light a round spot instead, or paint the box black.', short: 'the light box shows from some side', buttons: [SPOT] } : { bold: 'You can see the holder.', text: `It shows from some side of the car. ${smaller ? `Try the ${smaller} mm LED, or paint the holder black.` : 'Paint it black and it hardly shows.'}`, short: 'the holder shows from some side' };
  if (note === 'holder') return { bold: 'The holder is thin or open in places.', text: `Use enough glue on the LED${smaller ? `, or take the ${smaller} mm one` : ''}.`, short: 'the holder is thin in places, so use enough glue' };
  if (note === 'solid') return { bold: 'The body is solid behind it.', text: 'The glass sits in it, but you do not see through the car.', short: 'the body is solid behind it' };
  if (note === 'thin') return { bold: 'The body is thin behind it.', text: `In places it is too thin to print well. ${lens ? (smallerLens(s) ? 'Take a smaller lens, or set it less deep' : 'Set the lens less deep') : 'Take thinner glass'} under More.`, short: 'the body is too thin behind it to print well' };
  if (note === 'shut') return { bold: 'No light gets through its glass.', text: 'The ledge or the body behind it leaves no way through. Drag its edge wider, or paint it.', short: 'no light gets through the glass', buttons: [PAINT, EDGE] };
  return { bold: 'Look at this lamp on the car.', text: 'Anvil made it, but not all of it went as it should.', short: 'look at it on the car' };
}
const SAID_BEFORE = new Set(['deep', 'sideways', 'tape', 'hole']);
// The weightiest first; a word that is not known after those that say the lamp does not work.
const WEIGHT = ['shut', 'thin', 'wide', 'behind', 'shows', '', 'ledge', 'holder', 'seen', 'solid'];
const weight = (n: string) => (WEIGHT.includes(n) ? WEIGHT.indexOf(n) : WEIGHT.indexOf(''));
/** What there is to know about lamps that are made, or will be. */
const madeNotes = (list: LampList, r: LampRow, sides: Sides, on: readonly LampSide[]): Told[] => {
  const out: Told[] = [];
  for (const n of [...new Set(on.flatMap((x) => x.notes))].filter((k) => !SAID_BEFORE.has(k)).sort((a, b) => weight(a) - weight(b)))
    for (const x of on) if (x.notes.includes(n)) { const t = told(n, x.say, isLit(x.say) ? smallerLed(list, r, sides, n) : null); if (!out.some((o) => o.bold === t.bold && o.text === t.text)) out.push(t); }
  return out;
};
/** Why this lamp is not made as it was chosen, by the engine's first word for it. */
const cannotOf = (on: readonly LampSide[]): Told => { const x = on.find((y) => y.blocked === 'cut' || y.why === 'cut')!; return cannot(x.no[0], x.blocked ? x.say : x.said); };
/** The thinnest piece of glass of these sides, when it is too thin to print. */
function thinGlass(list: LampList, on: readonly LampSide[]): GlassLampPart | null {
  const thin = (glassNow(list)?.parts ?? []).filter((p) => on.some((x) => x.id === p.id)).sort((a, b) => thinOf(a) - thinOf(b))[0];
  return thin && thinOf(thin) < list.sizes.least ? thin : null;
}
/** These lamps in words: "the left headlight", "the taillights". */
const sidesName = (r: LampRow, on: readonly LampSide[]) => (on.length === r.on.length ? theName(r) : bothNames(on.map((x) => `${lower(r.one)}, ${x.side}`)));
/** What the user should know about this lamp as it is chosen. */
export function lampWarnings(list: LampList, r: LampRow, sides: Sides = 'both', size: LampLength = inMm): LampWarning[] {
  // (Left and right are something else: each has its own, and says so.)
  if (sides === 'both' && r.apart) {
    const [a, b] = r.on.map((x) => lampWarnings(list, r, x.side, size)) as [LampWarning[], LampWarning[]], same = (x: LampWarning, l: LampWarning[]) => l.some((y) => JSON.stringify(y) === JSON.stringify(x)), name = (l: LampWarning[], o: LampWarning[], side: Side) => l.filter((w) => !same(w, o)).map((w): LampWarning => ({ ...w, bold: `${cap(side)}: ${w.bold}`, side }));
    return [...a.filter((w) => same(w, b)), ...name(a, b, r.on[0]!.side), ...name(b, a, r.on[1]!.side)].sort((x, y) => Number(y.bad) - Number(x.bad));
  }
  const on = forSides(r, sides).filter((x) => x.say), out: LampWarning[] = [], s = on[0]?.say;
  if (!s) return out;
  const fits = on.map((x) => x.fit), see = least(on.map((x) => x.fit?.see ?? 1)), hole = fits.some((f) => f?.hole), through = fits.some(isOpen), glass = s.make === 'glass' || s.make === 'glassled', lit = s.make === 'glassled' || s.make === 'led';
  const say = (kind: LampWarning['kind'], bold: string, text: string, buttons: LampButton[] = [], bad = false) => void out.push({ kind, bold, text, buttons: buttons.map((b, i) => ({ ...b, ...(b === PAINT && hole ? { text: leaveIt(!through) } : {}), ...(i ? {} : { main: true }) })), bad });
  // (Beside the body nothing else counts.)
  if (on.some((x) => x.fit?.off)) {
    if (r.kind === 'led') say('off', 'It is not on the car.', 'Drag the ring back onto it.', [], true);
    else say('off', 'It does not lie on the body.', 'Drag its edge onto the car.', [{ act: 'drag', text: 'Drag the edge' }], true);
    return out;
  }
  if (nowhere(r) && on.some((x) => x.blocked)) {
    say('off', 'There is a hole here.', 'Nothing can hold an LED. Drag the ring to a closed part.', [], true);
    return out;
  }
  if (on.some((x) => x.moved)) say('moved', `${chassisWords(list)} since ${on.length > 1 ? 'they were' : 'it was'} made.`, on.length > 1 ? 'The car still has the old ones. Make them again and Anvil cuts them for the chassis as it is now.' : 'The car still has the old one. Make it again and Anvil cuts it for the chassis as it is now.');
  if (r.over && on.some((x) => x.blocked === 'over')) say('over', `It runs into ${r.over}.`, 'Two lamps cannot share one place.', [{ act: 'drag', text: 'Drag the edge' }, PAINT], true);
  if (on.some((x) => x.blocked === 'led')) {
    // (Beside the other lamps a smaller one may still fit.)
    const x = on.find((y) => y.blocked === 'led')!, bad = x.say!, led = ledOf(list, bad), how = howOf(bad), better = betterLed(list, r, sides);
    const v = x.beside ? { why: x.no, meets: x.fit?.leds[ledId(led)]?.[how]?.meets } : verdictOf(fits, led, how), box = needsSpot(list, r, x, v.why);
    say('noled', box || v.why.includes('shows') ? 'Its light box does not fit.' : `${ledName(bad.led!, bad.own)} does not fit.`, `${noRoom(v, box, !!better)}${r.kind === 'led' && !better ? ' Drag the ring to another place.' : ''}`, [...(box ? [SPOT] : []), ...(better ? [{ act: 'led' as const, value: better, text: `Use ${better} mm` }] : []), ...(r.kind === 'led' ? [] : bad.make === 'glassled' && !v.why.includes('thin') && (hole || see >= NOTHING) ? [{ act: 'make' as const, value: 'glass', text: 'Clear glass only' }] : [PAINT])], true);
  }
  if (on.some((x) => x.blocked === 'cut')) {
    const w = cannotOf(on.filter((x) => x.blocked === 'cut'));
    say('cut', w.bold, w.text, [...(w.buttons ?? []), PAINT], true);
  } else if (on.some((x) => x.why === 'cut' || (x.why && x.no.length) || (!through && (x.why === 'noled' || x.why === 'tight')))) {
    // (So it became something else than "All lamps at once" asked.)
    const x = on.find((y) => y.why)!, spot = x.why !== 'cut' && onlySpot(list, r, x);
    say('note', whyText(list, r, on), spot ? 'All of it cannot light up. Light a round spot, or leave it so.' : x.why === 'tight' ? 'Choose the LED yourself to have it all the same, or leave it so.' : x.why === 'cut' || x.no.length ? `${isLit(x.said) && s.make === 'glass' ? 'Take another LED' : 'Choose something else'} for it, or leave it so.` : s.make === 'glass' ? 'It gets only the glass.' : 'It is painted instead.', spot ? [SPOT] : []);
  }
  if (on.some((x) => x.blocked === 'lens')) {
    const largest = least(fits.map((f) => f?.lens?.largest ?? 0));
    say('nolens', `${s.lens} mm does not fit.`, hole ? noSeat(!through) : `${largest} mm is the largest that fits.`, [PAINT], true);
  }
  if (glass && hole) through ? say('hole', 'This lamp is already a hole', 'in the model. The glass fills it and has no ledge to rest on.') : say('hole', 'It is a hollow in the model,', 'closed at the back. The glass fills it and has no ledge to rest on.');
  if (glass) {
    const thin = thinGlass(list, on);
    if (thin) say('thin', thinWhere(thin), `Only ${size(thinOf(thin), 2)}, so it can break.`, [PAINT, { act: 'drag', text: 'Drag the edge' }]);
    if (!hole && see < NARROW && !on.some((x) => x.blocked === 'cut' || x.notes.includes('shut'))) see < NOTHING ? say('narrow', 'This lamp is too narrow for glass.', 'The ledge fills all of it.', [PAINT]) : say('narrow', 'This lamp is narrow.', `You see through only ${Math.round(see * 100)}% of its glass.`, [PAINT]);
  }
  if (lit && !on.some((x) => x.blocked) && !early(list)) {
    const v = verdictOf(fits, ledOf(list, s), howOf(s)), ways = on.map((x) => x.lit?.dir ?? x.fit?.leds[ledId(ledOf(list, s))]?.[howOf(s)]?.dir);
    if (v.is && v.deep > list.sizes.deep && r.kind === 'lamp') say('deep', 'The LED lies deep.', `It ends ${size(v.deep)} behind the outside, so its light is weak.`);
    if (!s.aim && !s.tilt && ways.some((d) => d && Math.abs(d[0]) < 0.99)) say('sideways', r.kind === 'led' ? `The car faces ${on[0]!.normal[2] > 0.7 ? 'up' : 'sideways'} here.` : 'This lamp faces sideways.', `Its LED shines the way ${r.kind === 'led' ? 'the car' : 'the lamp'} faces, not straight ${r.end === 'front' ? 'ahead' : 'back'}.`);
  }
  const taped = on.filter((x) => x.notes.includes('tape'));
  if (taped.length) say('tape', `There is tape on ${sidesName(r, taped)}.`, 'Anvil did not cut under the tape.', [{ act: 'tape', text: 'Cut it anyway' }]);
  else if (r.state === 'failed') {
    const x = on.find((y) => y.missed) ?? on[0]!, w = failedWhy(list, r, x);
    say('failed', 'This lamp was not made.', `${w.bold} ${w.text}`, list.body.info?.notClosed ? [] : [...(w.buttons ?? []), PAINT]);
  } else if (!on.some((x) => x.blocked)) for (const n of madeNotes(list, r, sides, on)) say('note', n.bold, n.text, n.buttons);
  return out;
}
const failedWhy = (list: LampList, r: LampRow, x: LampSide): Told => list.body.info?.notClosed && list.body.skin ? { bold: NO_WALL, text: 'The Scan Hollow makes one.', short: 'the body has no wall yet' } : list.body.info?.notClosed ? { bold: 'The body is not one closed solid.', text: 'Repair it first.', short: 'the body is not one closed solid' } : cannot(x.notes.find((n) => REASONS.includes(n) && n !== 'solid') ?? (x.notes.includes('tape') ? 'tape' : undefined), x.say, !!smallerLed(list, r, x.side));
/** A round spot is the way out: its light box is what does not fit. */
const needsSpot = (list: LampList, r: LampRow, x: LampSide, why: readonly string[]): boolean => { const only = r.kind === 'lamp' && !!x.say?.whole && onlySpot(list, r, x); return only === undefined ? why.some((w) => w === 'shows' || w === 'beside' || w === 'behind') : only; };
const thinOf = (p: GlassLampPart) => p.least ?? p.thick;
function thinWhere(p: GlassLampPart): string {
  if (!p.leastAt) return 'Its glass is too thin.';
  const d = p.leastAt.map((v, k) => v - p.frame.o[k]!) as Vec3, f = planeOf(p.frame.w.map((v) => -v) as Vec3), [x, y] = f.flat(d);
  return Math.abs(y) >= Math.abs(x) ? `Too thin at its ${y < 0 ? 'lower' : 'upper'} edge.` : 'Too thin at one side.';
}
export interface Check extends Line {
  mark: 'ok' | 'eye';
}
/** The lines with a tick or an eye under a lamp's settings. */
export function lampChecks(list: LampList, r: LampRow, sides: Sides = 'both'): Check[] {
  const s = sayOf(r, sides), out: Check[] = [], fits = forSides(r, sides).map((x) => x.fit), ok = (bold: string, text: string) => out.push({ mark: 'ok', bold, text }), eye = (text: string) => out.push({ mark: 'eye', bold: '', text });
  if (!s || forSides(r, sides).some((x) => x.blocked)) return out;
  if (s.make === 'glassled' || s.make === 'led') {
    if (r.kind === 'lamp') ok('A drop of glue on the collar', 'keeps it in.');
    if (s.make === 'glassled') eye('Paint its back black: no light in the car.');
    if (!list.body.chassis && list.body.hollow) eye('No chassis set, so Anvil has only checked the body.');
  } else if (s.make === 'lens') {
    if (!fits.some((f) => f?.solid)) ok('Anvil makes the wall behind thicker,', 'on the inside only.');
    eye('Paint the seat silver before you glue the lens in.');
  } else if (s.make === 'paint') {
    ok('Nothing to print', 'and nothing to glue.');
    if (!r.hole) ok('', 'A lamp with its own edge needs no mark.');
  }
  return out;
}
/** Beside More, folded. row null: the list's own. */
export function moreText(list: LampList, r: LampRow | null, sides: Sides = 'both'): string {
  if (!r) return list.kind === 'empty' ? 'look again, sizes, saved sets' : 'sizes, room, saved sets';
  const s = sayOf(r, sides);
  if (r.kind === 'led') return 'place in mm, tilt, holder';
  if (r.hole && !(r.floor && isLit(s))) return 'outline, sizes, saved sets';
  return s?.make === 'glassled' || s?.make === 'led' ? 'whole lamp lit, aim, sizes' : s?.make === 'lens' ? 'seat, room, saved sets' : s?.make === 'paint' ? 'how deep, line width' : 'sizes, room, saved sets';
}
/** "It shines": the words for both ways. */
export const aimWords = (r: LampRow) => ({ ahead: r.end === 'front' ? 'Straight ahead' : 'Straight back', surface: 'Same way as the surface' });
export interface SizeField {
  /** A size for all lamps, or one of the LED that is picked. */
  name: keyof LampSizes | keyof LedSize;
  of: 'all' | 'led';
  label: string;
  /** A long name: on a line of its own, under the others. */
  long?: true;
  /** Shown on the car only while it is the one that is clicked. */
  quiet?: true;
  /** On the car, when the field is clicked. */
  tag: (z: LampSizes, led: LedSize) => string;
}
const all = (name: keyof LampSizes, label: string, tag: string): SizeField => ({ name, of: 'all', label, tag: (z) => `${tag} ${z[name]}` });
const ofLed = (name: keyof LedSize, label: string, tag: SizeField['tag']): SizeField => ({ name, of: 'led', label, tag });
/** The fields under More, by tab. */
export const SIZE_TABS: readonly { tab: 'led' | 'glass' | 'paint'; text: string; fields: readonly SizeField[] }[] = [
  { tab: 'led', text: 'LED', fields: [ofLed('d', 'LED, wide', (_z, l) => `LED ${l.d} wide, ${l.length} long`), ofLed('length', 'LED, long', (_z, l) => `LED ${l.d} wide, ${l.length} long`), ofLed('collar', 'Collar, wide', (_z, l) => `Collar ${l.collar} wide`), all('wires', 'Room for wires', 'Room for the wires'), all('ledRoom', 'Room round LED', 'Room round the LED'), all('holder', 'Holder wall', 'Holder wall'), { ...ofLed('collarLong', 'Collar, long', (_z, l) => `Collar ${l.collarLong} long`), quiet: true }, { ...all('skin', 'Thin wall, glows', 'Thin wall'), quiet: true }, { ...all('box', 'Light box, when all of it lights up', 'Light box'), long: true, quiet: true }, { ...all('deep', 'Too deep, weak light, from', 'Too deep from'), long: true, quiet: true }] },
  { tab: 'glass', text: 'Glass and lens', fields: [all('glass', 'Glass, thick', 'Glass'), all('room', 'Room round glass', 'Room round the glass'), all('glue', 'Room for the glue', 'Room for the glue'), all('ledge', 'Ledge, wide', 'Ledge'), all('wall', 'Wall behind it', 'Wall behind it'), all('lensDeep', 'Bought lens, deep', 'Lens seat'), { ...all('lensRoom', 'Room round lens', 'Room round the lens'), quiet: true }, { ...all('least', 'Thinnest that prints', 'Thinnest'), quiet: true }] },
  { tab: 'paint', text: 'Paint', fields: [all('dent', 'Dent, deep', 'Dent'), all('line', 'Line, wide', 'Line')] },
];

// ------------------------------------------------------------ the list's words

const amount = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const words = (l: readonly string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : (l[0] ?? ''));
const counted = (lamps: number, leds: number) => words([lamps && amount(lamps, 'lamp'), leds && amount(leds, 'LED')].filter(Boolean) as string[]);
const pairs = (l: readonly LampRow[]) => words([l.filter((r) => r.sides === 'both').length, l.filter((r) => r.sides !== 'both').length].flatMap((n, i) => (n ? [amount(n, i ? 'lamp' : 'pair')] : [])));

// Made before, and now asked with an LED or lens that does not fit.
const stuck = (list: LampList) => (list.choices.none ? [] : list.rows.flatMap((r) => r.on.filter((x) => x.blocked && !x.done)));
/** How many are made, and how many are still to make, a side for one. old: of those, how many were made in another way; close: what was cut and is asked no more. */
export function lampCounts(list: LampList): { lamps: number; leds: number; madeLamps: number; madeLeds: number; oldLamps: number; oldLeds: number; close: number } {
  const out = { lamps: 0, leds: 0, madeLamps: 0, madeLeds: 0, oldLamps: 0, oldLeds: 0, close: 0 };
  if (!list.choices.none)
    for (const r of list.rows)
      for (const x of r.on) {
        const led = r.kind === 'led';
        if (x.step && x.done && !x.missed) out[led ? 'madeLeds' : 'madeLamps']++;
        else if (x.step && !x.done) out[led ? 'leds' : 'lamps']++, x.old && out[led ? 'oldLeds' : 'oldLamps']++;
      }
  // (By place: one that is only made in another way is not closed, nor one whose new LED does not fit yet.)
  const now = [...stepLamps(list).map(middleOfStep), ...stuck(list).map((x) => x.at)];
  out.close = cutThere(list).filter((l) => !now.some((p) => apart(p, middleOfStep(l)) < 2)).length;
  return out;
}
/** "Make 4 lamps", "Make 2 headlights", "Make 4 lamps and 2 LEDs"; '' when there is nothing to make. */
export function makeWords(list: LampList): string {
  const n = lampCounts(list), todo = list.rows.filter((r) => r.kind === 'lamp' && r.on.some((x) => x.step && !x.done));
  if (!n.lamps && !n.leds) return n.close ? `Close ${amount(n.close, 'lamp')}` : '';
  // (With a question open it is said which ones are made.)
  const word = todo[0] && list.rows.some(waits) && !n.leds && isMain(todo[0].role) && todo.every((r) => r.role === todo[0]!.role) ? wordFor(todo[0]) : '';
  return `Make ${word ? amount(n.lamps, word) : counted(n.lamps, n.leds)}${n.lamps + n.leds === n.oldLamps + n.oldLeds ? ' again' : ''}`;
}
/** "4 lamps are made, 4 changed since."; '' when none is made as it is asked now. */
function madeWords(n: ReturnType<typeof lampCounts>): string {
  const made = n.madeLamps + n.madeLeds, old = n.oldLamps + n.oldLeds;
  return made ? `${counted(n.madeLamps, n.madeLeds)} ${made === 1 ? 'is' : 'are'} made${old ? `, ${old} changed since` : ''}.` : '';
}
/** What stands on the car while there is something to make. */
const cutYet = (list: LampList, n = lampCounts(list)) => madeWords(n) || (cutThere(list).length ? 'The car still has the old lamps.' : 'Nothing is cut yet.');
const NO_WALL = 'The body has no wall yet.';
const NOT_CLOSED: Line = { bold: 'No lamp is cut.', text: 'The body is not one closed solid. Repair it first.' };
/** The first line under the title. */
export function headLine(list: LampList): Line {
  if (list.kind === 'looking') return { bold: 'Looking for the lamps\u2026', text: 'You can turn the car meanwhile.' };
  if (list.body.waiting) return { bold: list.body.waiting === 'build' ? 'Working on the car\u2026' : 'Looking at the car\u2026', text: 'You can turn it meanwhile.' };
  if (list.kind === 'none') return { bold: 'No lamps on this car.', text: 'Anvil leaves them as they are.' };
  if (list.kind === 'empty') return { bold: 'No lamps found on this car.', text: '' };
  const n = lampCounts(list), asks = askRows(list), made = n.madeLamps + n.madeLeds;
  if (list.body.info?.notClosed && !makeWords(list)) return list.body.skin ? { bold: 'No lamp is cut.', text: NO_WALL } : NOT_CLOSED;
  const check = asks.length ? `${pairs(asks)} to check.` : '';
  if (made && !n.lamps && !n.leds && !n.close) return { bold: madeWords(n), text: check || leftOut(list) || 'Change one and Anvil makes it again.' };
  const old = n.oldLamps + n.oldLeds;
  if (old) return { bold: madeWords(n) || (list.rows.every((r) => r.on.every((x) => !x.old || x.moved)) ? `${chassisWords(list)} since ${old === 1 ? 'it was' : 'they were'} made.` : `${counted(n.oldLamps, n.oldLeds)} changed since ${old === 1 ? 'it was' : 'they were'} made.`), text: check || `Make ${old === 1 ? 'it' : 'them'} again.` };
  if (early(list)) return { bold: list.body.skin ? NO_WALL : 'The body is still solid.', text: check || 'Choose now, cut later.' };
  const sure = list.rows.filter((r) => !waits(r) && r.kind === 'lamp' && !r.own), own = list.rows.filter((r) => r.own);
  const bold = made ? madeWords(n) : sure.length ? `${pairs(sure)} found.` : own.length ? `${counted(own.filter((r) => r.kind === 'lamp').reduce((t, r) => t + r.on.length, 0), own.filter((r) => r.kind === 'led').reduce((t, r) => t + r.on.length, 0))} added.` : check;
  return { bold, text: bold === check ? 'Is it a lamp?' : check || 'Click one on the car or in the list.' };
}
export interface ListLine {
  /** null: "All lamps at once". */
  key: string | null;
  /** The little picture. */
  icon: LampMake | 'all' | 'ask';
  name: string;
  right: string;
  /** Under it: why it became something else, or what is wrong. */
  note: string;
  picked: boolean;
  state: LampState | null;
}
const WHY = { narrow: 'Too narrow for glass, so painted.', noled: 'No LED fits here.', nolens: 'No bought lens fits here.' };
// What stands in the way of an LED, when it is not the lamp itself that is too small.
const inWay = (v: Pick<Verdict, 'why' | 'meets'>) => (v.why.includes('shows') ? 'the light box would show' : v.why.includes('beside') ? 'the lamp beside it is in the way' : v.why.includes('thin') ? 'the body is too thin there' : !v.why.includes('behind') || v.why.includes('wide') ? '' : v.meets === 'chassis' ? 'the chassis is in the way' : v.meets === 'wheel' ? 'the wheel is in the way' : '');
function whyText(list: LampList, r: LampRow, on: readonly LampSide[] = r.on): string {
  const x = on.find((y) => y.why), fits = on.filter((y) => y.why === x?.why).map((y) => y.fit);
  if (!x) return '';
  if (x.why === 'narrow' || x.why === 'nolens') return WHY[x.why];
  if (x.why === 'cut') return `${cap(cannotOf([x]).short)}, so painted.`;
  const how = x.said ? howOf(x.said) : 'glass', tight = x.why === 'tight' && !x.no.length ? bestLed(list.leds, list.sizes, fits, how, false) : null, way = inWay(x.no.length ? { why: x.no } : verdictOf(fits, list.leds['1.8'], how));
  return tight ? `Only a tight fit for ${tight} mm${way && `: ${way}`}.` : way ? `No LED: ${way}.` : onlySpot(list, r, x) ? 'No LED: there is no room for the light box.' : WHY.noled;
}
// What was chosen for this lamp and does not fit: "5 mm does not fit", "it runs into the front lamps".
function badText(list: LampList, r: LampRow): string {
  const x = r.on.find((y) => y.blocked)!;
  if (x.blocked === 'over') return `it runs into ${r.over ?? 'another lamp'}`;
  if (x.fit?.off) return 'it is not on the car';
  if (nowhere(r)) return 'there is a hole there';
  if (x.blocked === 'cut' || (x.blocked === 'led' && (x.beside || x.no.includes('shows') || x.no.includes('thin')) && x.no.length)) return cannot(x.no[0], x.say).short;
  if (x.blocked === 'led' && needsSpot(list, r, x, [])) return 'the light box does not fit';
  return `${x.blocked === 'lens' ? `${x.say!.lens} mm` : ledName(x.say!.led!, x.say!.own)} does not fit`;
}
// Those that Make leaves out, and why.
function leftOut(list: LampList): string {
  const l = list.rows.filter((r) => r.state === 'blocked' && r.on.every((x) => !x.blocked || x.done));
  if (!l.length) return '';
  if (l.length > 1) return `${theRows(l)} are left out: what you chose does not fit.`;
  return `${cap(theName(l[0]!))} ${l[0]!.kind === 'led' ? 'is left out' : `${stays(l)} ${l[0]!.floor ? 'as it is' : l[0]!.hole ? 'open' : 'closed'}`}: ${badText(list, l[0]!)}.`;
}
// The warnings of a lamp's own page that its row tells too: the first one, and how many more there are.
const LISTED = new Set<LampWarning['kind']>(['note', 'thin', 'narrow', 'deep']);
/** The rows as they are drawn. picked: the row that is open. "All lamps at once" is there when there are two or more to choose for. */
export function listLines(list: LampList, picked: string | null = null): ListLine[] {
  const lines = list.rows.map((r): ListLine => {
    const x = r.on.find((y) => y.say), base = { key: r.key, name: r.name, picked: r.key === picked, state: r.state, note: '' };
    if (waits(r)) return { ...base, icon: 'ask', right: 'your answer first' };
    if (!x) return { ...base, icon: 'ask', right: r.key === picked ? 'choose below' : 'not chosen yet' };
    const taped = r.on.some((y) => y.missed && y.notes.includes('tape')), blocked = r.on.find((y) => y.blocked), why = whyText(list, r), since = r.on.every((y) => !y.old || y.moved) && r.on.some((y) => y.moved) ? `${chassisWords(list)} since it was made.` : 'Changed since it was made.';
    const way = blocked?.blocked === 'led' ? inWay(blocked.beside ? { why: blocked.no } : verdictOf([blocked.fit], ledOf(list, blocked.say), howOf(blocked.say!))) : '', told = [why, ...lampWarnings(list, r).filter((w) => LISTED.has(w.kind) && w.bold !== why).sort((a, b) => Number(a.kind === 'deep') - Number(b.kind === 'deep')).map((w) => w.bold)].filter(Boolean), first = told.length ? `${told[0]}${told.length > 1 ? ` And ${told.length - 1} more.` : ''}` : '';
    const right = r.on.filter((y) => y.say).length < r.on.length ? `${cap(x.side)}: ${lower(sayText(x.say))}` : r.apart ? 'left and right differ' : r.hole && x.say!.make === 'paint' ? (r.floor ? 'Left as it is' : 'Left open') : sayText(x.say);
    return { ...base, icon: x.say!.make, right, note: r.ask ? 'The body changed here. Does it still fit?' : blocked ? (blocked.blocked === 'lens' ? 'The lens does not fit.' : blocked.blocked === 'over' || blocked.blocked === 'cut' || blocked.fit?.off || nowhere(r) ? `${cap(badText(list, r))}.` : `No room for ${!way && needsSpot(list, r, blocked, []) ? 'the light box' : ledName(blocked.say!.led!, blocked.say!.own)}${way && `: ${way}`}.`) : r.state === 'failed' ? (taped ? 'There is tape on it.' : `It was not made: ${failedWhy(list, r, r.on.find((y) => y.missed)!).short}.`) : r.state === 'changed' ? `${why && `${why} `}${since}` : [!why && r.state === 'make' && cutThere(list).length && 'Not cut yet.', first].filter(Boolean).join(' ') };
  });
  const many = list.rows.filter((r) => r.kind === 'lamp' && !waits(r)).length;
  return many > 1 ? [{ key: null, icon: 'all', name: 'All lamps at once', right: '', note: '', picked: false, state: null }, ...lines] : lines;
}
const partOf = (r: LampRow) => /^(.*), (inner|outer) part(.*)$/.exec(r.name);
function theName(r: LampRow): string {
  const p = partOf(r);
  return p ? `the ${p[2]} part of the ${lower(p[1]!)}${p[3]}` : r.kind === 'led' ? lower(r.name) : `the ${lower(r.name)}`;
}
/** "The taillights become", above the five choices. r null: all of them. */
export function becomeTitle(r: LampRow | null): string {
  return r ? `${cap(theName(r))} ${r.sides === 'both' && !partOf(r) ? 'become' : 'becomes'}` : 'All lamps become';
}
/** What stands at a lamp on the car that is not made as it was chosen; '' for any other. */
export const tagWhy = (list: LampList, r: LampRow): string => (r.on.some((x) => x.blocked === 'cut' || x.blocked === 'over') ? badText(list, r) : '');
/** The same at its LED, cut through. */
export const ledWhy = (x: LampSide): string => (x.fit?.off || x.no.includes('off') ? 'it is not on the car' : isOpen(x.fit) || x.no.includes('hole') ? 'there is a hole here' : x.no.includes('shows') ? 'its light box would show' : x.no.includes('beside') ? 'it runs into the lamp beside it' : x.no.includes('wide') ? (x.say?.whole ? 'its light box does not fit' : 'bigger than the lamp') : 'there is no room for it');
/** The lamp with this id, in words: "the left headlight". */
export const nameOf = (list: LampList, id: string): string => list.rows.flatMap((r) => r.on.flatMap((x) => (x.id === id ? [bothNames([`${lower(r.one)}${r.sides === 'both' ? `, ${x.side}` : ''}`])] : [])))[0] ?? 'one lamp';
/** The name of a lamp on the car. */
export function lampTag(list: LampList, r: LampRow): { title: string; text: string } {
  const line = listLines(list, r.key).find((l) => l.key === r.key)!;
  return { title: r.name, text: r.kind === 'led' ? (r.on.some((x) => x.blocked) ? ledWhy(r.on.find((x) => x.blocked)!) : 'you clicked here') : line.icon === 'ask' && !waits(r) ? 'choose in the panel' : line.right };
}
const theRows = (l: readonly LampRow[]) => (l.length > 2 ? 'The others' : cap(words(l.map(theName))));
const stays = (l: readonly LampRow[]) => (l.length > 1 || (l[0]!.sides === 'both' && !partOf(l[0]!)) ? 'stay' : 'stays');

export type LampNext = 'busy' | 'master' | 'scan' | 'make' | 'glass' | 'car' | 'repair' | 'none' | 'next';
/** The button at the bottom. */
export interface LampStep {
  kind: LampNext;
  text: string;
  red: boolean;
  disabled: boolean;
  /** Above it. */
  hint: Line | null;
  /** The second button. */
  second: { kind: 'solid'; text: string } | null;
}
export function nextStep(list: LampList): LampStep {
  const to = (kind: LampNext, text: string, hint: Line | null = null, more: Partial<LampStep> = {}): LampStep => ({ kind, text, red: true, disabled: false, hint, second: null, ...more });
  if (list.kind === 'looking' || list.body.waiting === 'look') return to('busy', 'Looking\u2026', null, { red: false, disabled: true });
  if (list.body.waiting) return to('busy', 'Working\u2026', null, { disabled: true });
  const n = lampCounts(list), text = makeWords(list), made = n.madeLamps + n.madeLeds, { skin } = list.body;
  if (list.kind === 'none') return text ? to('make', text) : to('next', 'Go on');
  if (list.kind === 'empty') return text ? to('make', text) : to('none', 'No lamps on this car', { bold: '', text: 'Lamps are never needed. You can go on without.' }, { red: false });
  if (list.body.info?.notClosed && !text) return skin ? to('scan', 'Go to Scan Hollow', { bold: 'No lamp is cut.', text: NO_WALL }) : to('repair', 'Go to Repair', NOT_CLOSED);
  const asks = list.rows.filter(waits), open = list.rows.filter((r) => r.state === 'choose');
  const wait = asks.length ? `${theRows(asks)} ${stays(asks)} closed until you answer.` : open.length > 1 && open.length === list.rows.length ? 'Choose what the lamps become.' : open.length ? `${theRows(open)} ${stays(open)} as ${open.length > 1 || open[0]!.sides === 'both' ? 'they are' : 'it is'} until you choose.` : '';
  const rest = [leftOut(list), wait].filter(Boolean).join(' '), hint: Line = { bold: cutYet(list, n), text: rest };
  // (All painted: a lamp still in doubt does not hold the user up.)
  const painted = !text && list.rows.some((r) => r.state === 'plain') && list.rows.every((r) => r.state === 'plain' || waits(r));
  // (A mark to paint by needs no wall, but in a skin nothing can be cut at all.)
  const wall = list.rows.some((r) => r.on.some((x) => x.step && (skin || x.step.make !== 'dent' && x.step.make !== 'line')));
  if (early(list) && (wall || !text) && !(made && !text)) {
    if (!painted && skin) return to('scan', 'Go to Scan Hollow', hint);
    if (!painted) return to('master', 'Go to Master Hollow', hint, { second: wall ? { kind: 'solid', text: 'Keep it solid, cut them now' } : null });
  }
  if (stuck(list).length) return to('make', text || 'Make lamps', { bold: '', text: `What you chose for ${words(list.rows.filter((r) => r.on.some((x) => x.blocked && !x.done)).map(theName))} does not fit.` }, { disabled: true });
  if (text) return to('make', text, hint, { disabled: list.checking });
  if (made) {
    const glass = glassQuery(list);
    if (glass && list.body.glassSaved !== glass.key) return to('glass', `Export ${amount(pieceCount(list), 'piece')}`, { bold: '', text: [leftOut(list), 'After this, the button saves the car.'].filter(Boolean).join(' ') });
    if (!list.body.carSaved) return to('car', 'Export the car', rest ? { bold: '', text: rest } : null);
    return to('next', 'Go on', rest ? { bold: '', text: rest } : null);
  }
  if (list.rows.some((r) => r.state === 'blocked')) return to('make', 'Make lamps', { bold: cutYet(list, n), text: leftOut(list) || 'What you chose does not fit.' }, { disabled: true });
  if (!painted) return to('make', 'Make lamps', hint, { disabled: true });
  return to('next', 'Go on', { bold: 'Nothing to cut.', text: rest || (list.rows.every((r) => r.hole) ? 'They stay as they are.' : 'You paint these lamps.') });
}
/** Above Done on a lamp's own page, and whether Done can be pressed. */
export function doneLine(list: LampList, r: LampRow): { hint: Line | null; blocked: boolean } {
  const n = lampCounts(list), made = n.madeLamps + n.madeLeds, text = makeWords(list), bad = r.on.find((x) => x.blocked)?.blocked;
  if (r.on.some((x) => x.blocked && x.fit?.off)) return { hint: { bold: r.kind === 'led' ? 'Put it back on the car first.' : 'Drag its edge onto the car first.', text: '' }, blocked: true };
  if (bad && nowhere(r)) return { hint: { bold: 'Move it off the hole first.', text: '' }, blocked: true };
  if (bad) return { hint: { bold: bad === 'over' ? 'Move it off the other lamp first.' : bad === 'cut' ? 'Choose something else for it first.' : bad === 'lens' ? 'Choose a lens that fits first.' : needsSpot(list, r, r.on.find((x) => x.blocked === 'led')!, []) ? 'Light a round spot first.' : betterLed(list, r, 'both') ? 'Choose an LED that fits first.' : r.kind === 'led' ? 'Drag the ring to another place first.' : 'Choose something else for it first.', text: cutThere(list).length ? '' : 'Nothing is cut.' }, blocked: true };
  if (r.state === 'choose') return { hint: { bold: `Choose what ${r.sides === 'both' && !partOf(r) ? 'they become' : 'it becomes'}.`, text: '' }, blocked: false };
  const old = r.on.some((x) => x.old), bold = old || !made ? (old || cutThere(list).length ? 'The car still has the old lamps.' : 'Nothing is cut yet.') : '';
  return { hint: made && !text ? null : { bold, text: text ? `Next: ${text}.` : '' }, blocked: false };
}
/** A body without a wall: "What happens next". Null: nothing has to wait for the wall. */
export function hollowPlan(list: LampList): { title: string; steps: string[]; text: string } | null {
  const { kind } = nextStep(list);
  if (kind !== 'master' && kind !== 'scan') return null;
  const led = list.rows.some((r) => r.on.some((x) => x.step?.led));
  return { title: 'What happens next', steps: [`${kind === 'scan' ? 'Scan' : 'Master'} Hollow makes the wall`, 'You come back here', makeWords(list) || 'Choose what the lamps become'], text: `${led ? 'An LED holder' : 'A lamp'} needs the finished wall behind it. Your choices are kept.` };
}
/** The page of a car without lamps. */
export function emptyPage(list: LampList): { bold: string; text: string }[] {
  return [
    ...(list.body.openCar ? [{ bold: '', text: 'An open car without windows can still have lamps.' }] : []),
    { bold: 'Is there a lamp on the model?', text: 'Click it on the car. Anvil follows its edge.' },
    { bold: 'No edge there? Put one on', text: 'Choose a shape, then click the car. The other side gets one too. Drag it to fit.' },
    { bold: 'Only a light?', text: '' },
  ];
}
/** Under the list while there is a question. */
export const missingLamp: Line = { bold: 'Missing a lamp?', text: 'Press + Add a lamp and click it on the car. No edge there? Then put on a round, long or slanted one.' };
/** What to print, once any lamp was cut. Null: none was. */
export function printFiles(list: LampList): { title: string; files: PrintFile[] } | null {
  if (!cutThere(list).length && !madePieces(list)) return null;
  const all = stepLamps(list), glass = glassQuery(list), hole = (l: StepLamp) => glazed(l) && inHole(list, l), at = (is: boolean, was: boolean): PrintFile['state'] => (is ? 'saved' : was ? 'changed since' : 'not saved');
  const now = !makeWords(list), files: PrintFile[] = [
    ...(glass ? [{ text: makeWords(list) ? 'Lamp glass' : `Lamp glass, ${amount(pieceCount(list), 'piece')}`, state: at(list.body.glassSaved === glass.key, !!list.body.glassSaved) }] : []),
    { text: all.some((l) => glazed(l) && !hole(l)) ? 'The car, with its pockets' : all.some((l) => !hole(l) || l.make === 'glassled') ? 'The car, with its lamps' : 'The car', state: at(!!list.body.carSaved && now, !!list.body.carSaved || !!list.body.carWas) },
  ];
  return { title: files.length > 1 ? 'To print: two files' : 'To print: one file', files };
}
const inHole = (list: LampList, l: StepLamp) => list.rows.some((r) => r.on.some((x) => x.id === l.id && x.fit?.hole));
const madePieces = (list: LampList) => { const n = lampCounts(list); return n.madeLamps + n.madeLeds; };
export interface PrintFile {
  text: string;
  state: 'saved' | 'not saved' | 'changed since';
}
/** Once the lamps are made: what to print, and what holds for the glass. Null: not all is made yet. */
export function madePage(list: LampList): { title: string; files: PrintFile[]; checks: Check[] } | null {
  const glass = glassQuery(list), print = printFiles(list);
  if (!print || !madePieces(list) || makeWords(list)) return null;
  const pieces = pieceCount(list), ledged = glass?.params.lamps.filter((l) => !inHole(list, l)).length ?? 0, checks: Check[] = [];
  if (ledged) {
    checks.push({ mark: 'ok', bold: ledged === 1 ? 'It goes in from the front.' : `${ledged === pieces ? (ledged === 2 ? 'Both' : `All ${ledged}`) : ledged} go in from the front.`, text: ledged === 1 ? 'Glue it on the ledge.' : 'Glue them on the ledge.' });
    checks.push({ mark: 'ok', bold: 'Level with the car.', text: 'The outside follows its shape.' });
    if (list.body.hollow) checks.push({ mark: 'ok', bold: 'The wall behind is thicker,', text: 'on the inside only.' });
  }
  return { ...print, checks };
}
/** The name of a piece of glass taken out: "Headlight glass", "5.2 mm round, 0.8 thick". */
export function glassTag(list: LampList, p: GlassLampPart, size: LampLength = inMm): { title: string; text: string } {
  const r = list.rows.find((x) => x.on.some((y) => y.id === p.id)), x = r?.on.find((y) => y.id === p.id), [a, b] = [...p.size].sort((m, n) => n - m) as [number, number];
  return { title: `${r?.one ?? p.name} glass`, text: `${x?.fit?.round ? `${size((a + b) / 2)} round` : `${bare(size(a))} × ${size(b)}`}, ${bare(size(p.hole ? p.thick : list.sizes.glass))} thick` };
}

// ------------------------------------------------------------ the body changed under the lamps

/** What has to go along with the body, for the engine ("carry"): every outline, and a spot for each lamp or LED. */
export function lampsToCarry(c: LampChoices): { outlines: LaidOutline[]; spots: LaidSpot[] } {
  return { outlines: c.lamps.flatMap((s) => [s.outline, s.seen].filter((o) => !!o)), spots: c.lamps.map((s) => ({ at: s.at, normal: s.normal ?? (s.outline ?? s.seen)?.normal ?? [s.end === 'rear' ? 1 : -1, 0, 0] })) };
}
/** The same choices where the engine took them, and for each lamp whether it still fits there (by its place in c.lamps). */
export function movedLamps(c: LampChoices, to: Carried): { choices: LampChoices; sure: boolean[] } {
  const choices = clone(c), sure: boolean[] = [], { about, crossed, aside } = to.turned;
  let k = 0;
  choices.lamps.forEach((s, i) => {
    const was = c.lamps[i]!, spot = to.spots[i]!, line = was.outline ? to.outlines[k++]! : null, seen = was.seen ? to.outlines[k++]! : null, o = line ?? seen, old = was.outline ?? was.seen;
    const grown = o && old ? sizeOf(o) / (sizeOf(old) || 1) : spot.size;
    // (The middle of a lamp may lie in the air, before a hollow of the car: it goes where its edge went.)
    s.at = fine3(o && old && !s.led ? plus(was.at, middleOf(o.points).map((v, n) => v - middleOf(old.points)[n]!) as Vec3) : spot.at);
    if (s.normal) s.normal = fine3(unit(spot.normal));
    // (An LED stays as big as it is.)
    if (!s.led) s.size = fine(s.size * grown);
    if (s.edge) s.edge = { ...s.edge, size: fine(s.edge.size * grown) };
    if (line) s.outline = fineOutline(line);
    if (seen) s.seen = fineOutline(seen);
    // (The car was turned about or mirrored: the headlights are the taillights now, and what was said about the left one is about the right one.)
    if (about) (s.end = s.end === 'front' ? 'rear' : 'front'), s.role && (s.role = BACK[s.role]), s.called && (s.called = otherEnd(s.called));
    if (crossed) {
      if (s.sides) s.sides = other(s.sides);
      if (s.say) s.say = Object.fromEntries(Object.entries(s.say).map(([side, v]) => [other(side), v]));
    }
    // (It lies another way: what was left and right is not a pair any more.)
    sure.push((o && !s.led ? o.sure : spot.sure) && !(aside && (s.sides === 'both' || (!!s.say?.left && !!s.say.right))));
  });
  return { choices, sure };
}
/** So much in common, and the edge Anvil finds on the changed body is still the one the user said yes to. */
const ALIKE = 0.95;
/** The same when the edge that went along may not fit. */
const NEAR = 0.8;
/**
 * The choices on the new body, and for each lamp in them which one of c it was. c, sure: of movedLamps; set: "lampset" of the new body.
 * A lamp Anvil finds again is used as found. Where it sees another edge now, or none, the lamp stays with the edge the user said yes to, which went along
 * with the body. ask: the names of those that may not fit any more.
 */
export function carryLamps(set: LampSet, c: LampChoices, sure: readonly boolean[], body: LampBody): { choices: LampChoices; ask: string[]; from: number[] } {
  const out = clone(c), found = foundOf(set.lamps);
  const match = matchSaved(found, out.lamps.filter((s) => !s.own)), of = new Map([...match].map(([f, s]) => [s, f]));
  for (const [i, s] of out.lamps.entries()) {
    if (s.not) continue;
    const fits = !!sure[i], f = of.get(s), doubt = () => (fits ? delete s.check : (s.check = true));
    if (s.led) {
      doubt();
      continue;
    }
    // The user's own outline goes along.
    if (s.outline && !s.carried) {
      if (s.own) (s.at = fine3(middleOf(s.outline.points))), (s.size = fine(sizeOf(s.outline)));
      doubt();
      continue;
    }
    if (!s.say && !s.check) continue;
    const old = s.outline ?? s.seen, e = f && Object.values(f.by)[0], shape = f && e ? ((edgeTaken(edgesOf(f), s.edge)?.by[e.side] ?? (s.edge ? null : outlineOf(e))) as Outline | null) : null;
    if (f && shape) {
      // Found again: Anvil's own edge counts. Another edge than it was, and the user looks at it.
      const both = old ? Math.max(coverOf(old, shape).both, coverOf(mirrorOutline(old), shape).both) : 0;
      if (!old || both > (fits ? ALIKE : NEAR)) {
        delete s.outline, delete s.carried;
        old ? delete s.check : (s.check = true);
        if (f.why && !s.answer && !s.edge) s.answer = 'yes';
        (s.id = f.key), (s.at = fine3(f.at)), (s.size = fine(f.size)), (s.seen = shape);
        continue;
      }
      // (What he said yes to stays; only when it may not fit is he asked.)
      s.outline = fineOutline(old);
      s.carried = true;
      doubt();
      continue;
    }
    if (!old) continue;
    // Not found any more: it stays with the outline it had.
    s.outline = fineOutline(old);
    s.carried = true;
    s.sides ??= s.say?.left && s.say.right ? 'both' : s.say?.left ? 'left' : s.say?.right ? 'right' : 'centre';
    if (s.edge) delete s.edge;
    doubt();
  }
  const choices = cleanLampChoices(out) ?? newLampChoices(), list = lampList(set, choices, null, body);
  // (Reading them back keeps their order, and may leave some out.)
  let at = -1;
  const from = choices.lamps.map((s) => (at = out.lamps.findIndex((o, i) => i > at && o.id === s.id && apart(o.at, s.at) < 1e-3)));
  return { choices, ask: lampsInDoubt(list), from };
}
/** What was said about the lamps and what the step makes of it, to see whether the user changed any of it since. */
export const lampsKey = (c: LampChoices, step: Pick<LampsParams, 'lamps' | 'sizes'> | null): string => JSON.stringify([c, step && [step.sizes, step.lamps]]);
type StepSides = Partial<Record<Side, StepLamp>>;
/** The lamps that were made, by their place in the choices, and what the step had of each. */
export type LampsHad = ReadonlyMap<number, StepSides>;
/** The same by the choices on the changed body. from: of carryLamps; turned: of the same change. */
export const carriedSides = (had: LampsHad, from: readonly number[], turned?: Turned): Map<number, StepSides> =>
  new Map(from.flatMap((k, i) => { const h = had.get(k); return h ? [[i, turned?.crossed ? (Object.fromEntries(Object.entries(h).map(([side, l]) => [other(side), l])) as StepSides) : h] as const] : []; }));
/** Of those that were taken along to a body before (now, wanted), the ones the user said nothing else about since. */
export function stillWanted(c: LampChoices, before: { now: LampChoices; wanted: LampsHad }): Map<number, StepSides> {
  const was = before.now.lamps.map((s) => JSON.stringify(s));
  return new Map(c.lamps.flatMap((s, i) => { const h = before.wanted.get(was.indexOf(JSON.stringify(s))); return h ? [[i, h] as const] : []; }));
}
/** What the step has of each lamp the user said something about, by its place in c.lamps. */
export function stepSides(c: LampChoices, step: LampsParams | null | undefined): Map<number, StepSides> {
  const out = new Map<number, StepSides>(), places = c.lamps.map((s) => { const o = s.led ? null : (s.outline ?? s.seen); return o ? middleOf(o.points) : s.at; });
  for (const l of step?.lamps ?? []) {
    const m = middleOfStep(l), near = places.map((p, i) => ({ i, d: Math.min(apart(m, p), apart(m, mirrorPoint(p))) })).filter((x) => x.d < Math.max(2, 0.5 * c.lamps[x.i]!.size) && !c.lamps[x.i]!.not).sort((a, b) => a.d - b.d)[0];
    if (!near) continue;
    const s = c.lamps[near.i]!, side: Side = s.sides === 'centre' || s.say?.centre ? 'centre' : m[1] < 0 ? 'left' : 'right';
    out.set(near.i, { ...out.get(near.i), [side]: l });
  }
  return out;
}
/**
 * The step for the changed body: only the lamps that were made before. was: stepSides of the choices of before; from: of
 * carryLamps; turned: of the same change. lost: the names of those that are not made any more, or have no LED any more, as it does not fit.
 */
export function followStep(list: LampList, was: ReadonlyMap<number, StepSides>, from: readonly number[], turned?: Turned): { step: LampsParams | null; lost: string[] } {
  const all = lampsStep(list), ids = new Set<string>(), lost: string[] = [];
  for (const r of list.rows) {
    const had = r.saved ? was.get(from[list.choices.lamps.indexOf(r.saved)] ?? -1) : undefined;
    if (!had) continue;
    let gone = false;
    for (const before of Object.keys(had) as Side[]) {
      const side = turned?.crossed ? other(before) : before, x = r.on.find((y) => y.side === side || (r.sides === 'centre' && y.side === 'centre'));
      if (x?.step) ids.add(x.id);
      // (Closed because the user asked for it is not lost.)
      gone ||= x ? (!x.step && (!!x.blocked || !!x.why || waits(r))) || (!!had[before]!.led && !!x.step && !x.step.led && !!x.why) : !r.own;
    }
    if (gone) lost.push(theName(r));
  }
  const lamps = all?.lamps.filter((l) => ids.has(l.id)) ?? [];
  return { step: lamps.length ? { sizes: all!.sizes, lamps } : null, lost };
}
/** What to tell when the body changed under the lamps; '' when all went well. */
export function followWords(ask: readonly string[], lost: readonly string[]): string {
  const one = ask[0] && (/^Your own/.test(ask[0]) ? lower(ask[0]) : `the ${lower(ask[0])}`);
  return [
    lost.length ? `The body changed, and what you chose for ${words(lost)} does not fit any more. Choose again in Lamps.` : '',
    ask.length ? `The body changed under ${ask.length === 1 ? one : `${ask.length} lamps`}. Do they still fit? Look in Lamps.` : '',
  ].filter(Boolean).join(' ');
}

// ------------------------------------------------------------ Final check, and what an export has to say

/** For a variant of the car: what did not come out in it, and why. '' when all did. */
export function variantWords(m: { closed: readonly string[]; noLed: readonly string[]; whys?: readonly string[] }): string {
  // (Those with the same reason in one sentence.)
  const by = new Map<string, string[]>();
  m.closed.forEach((n, i) => { const w = m.whys?.[i] ?? ''; by.set(w, [...(by.get(w) ?? []), n]); });
  return [...[...by].map(([why, l]) => `${cap(bothNames(l))} could not be made and ${l.length > 1 ? 'stay' : 'stays'} closed${why && `: ${why}`}.`), m.noLed.length ? `No LED fits in ${bothNames(m.noLed)}, only the glass.` : ''].filter(Boolean).join(' ');
}
/** What the engine did not make as it was asked, by name. noLed: made, but without the LED. why: what is in the way, of the first closed one; whys: of each. */
export function notMade(info: LampsInfo | null | undefined): { closed: string[]; noLed: string[]; tape: boolean; why: string; whys: string[] } {
  const l = info?.lamps ?? [], closed = l.filter((x) => !x.made && !filled(x));
  const why = (x: LampsInfo['lamps'][number], among = REASONS) => { const n = x.notes.find((k) => among.includes(k) && k !== 'solid'); return n ? cannot(n, sayMade(x.make)).short : ''; };
  return { closed: closed.map((x) => lower(x.name)), noLed: l.filter((x) => (x.made || filled(x)) && x.make === 'glassled' && (x.led === null || ['wide', 'behind', 'shows'].some((n) => x.notes.includes(n)))).map((x) => lower(x.name)), tape: closed.some((x) => x.notes.includes('tape')), why: closed[0] ? why(closed[0]) : '', whys: closed.map((x) => why(x, ['tape', ...REASONS])) };
}
// (The step does not tell whether all of a lamp lights up; its words for that are "shows".)
const sayMade = (make: string): LampSay => ({ make: make === 'glow' ? 'led' : MAKES.includes(make as LampMake) ? (make as LampMake) : 'paint' });
// "headlight, left" and "headlight, right" are the headlights.
function bothNames(names: readonly string[]): string {
  const ones = [...new Set(names.map((n) => n.replace(/, (left|right)$/, '')))];
  return words(ones.map((o) => {
    const n = names.filter((x) => x.replace(/, (left|right)$/, '') === o), p = /^(.*), (inner|outer) part$/.exec(o), one = p ? p[1]! : o, side = n.length > 1 || n[0] === o ? '' : /left$/.test(n[0]!) ? 'left ' : 'right ', of = n.length > 1 ? manyOf(one) : one;
    return /^your own/.test(o) ? `${of}${side && ` on the ${side.trim()}`}` : p ? `the ${p[2]} part of the ${side}${of}` : `the ${side}${of}`;
  }));
}
/** What the engine says about lamps it made, for Final check. bad: the user has to look at it. */
function madeWith(info: LampsInfo | null | undefined): { bad: string; good: string } {
  const say = (notes: readonly string[]) => notes.flatMap((n) => { const l = (info?.lamps ?? []).filter((x) => x.made && x.notes.includes(n)); return l.length ? [`${cap(bothNames(l.map((x) => lower(x.name))))}: ${told(n, sayMade(l[0]!.make)).short}.`] : []; }).join(' ');
  return { bad: say(['thin', 'shut']), good: say(['holder', 'ledge', 'seen']) };
}
export interface FinalLine {
  state: 'ok' | 'warn' | 'info';
  /** Plain text. */
  text: string;
  label?: string;
}
// Is a lamp said to become this one to cut?
const cutsIt = (s: SavedLamp, say: LampSay) => say.make !== 'paint' || (say.mark ?? (s.own && s.from !== 'click' ? 'dent' : 'none')) !== 'none';
// By the project alone, when the lamps were not looked for since it was opened: what was said and is not in the step so.
function openEnds(c: LampChoices, step: LampsParams | null, process: PrintIn, info?: LampsInfo | null): { todo: string[]; changed: string[] } {
  const there = stepSides(c, step), todo: string[] = [], changed: string[] = [], z = engineSizes(sizesNow(c, process)), leds = ledsNow(c);
  for (const [i, s] of c.lamps.entries()) {
    if (s.not) continue;
    const both = s.led ? s.sides === 'both' : !!s.say?.left && !!s.say.right, one = s.name ?? (s.led ? 'Your own LED' : s.called ?? (s.role && !isMain(s.role) ? MORE_NAMES : NAMES)[s.end]), name = s.led ? lower(one) : `the ${lower(both ? manyOf(one) : one)}`;
    for (const [side, say] of Object.entries(s.say ?? {}) as [Side, LampSay][]) {
      if (s.own && s.sides && !sidesOf(s.sides).includes(side)) continue;
      const l = there.get(i)?.[side], cut = cutsIt(s, say), led = say.led === 'own' ? say.own : say.led && leds[say.led];
      // (What "All lamps at once" comes to is only known on the car.)
      if (!l) cut && !say.auto && todo.push(name);
      else if ((!say.auto && (!cut || (say.make !== 'paint' && l.make !== (say.glow ? 'glow' : say.make)) || (!!led && !!l.led && ledId(led) !== ledId(l.led)))) || (!info?.lamps.some((i) => i.id === l.id && filled(i)) && CUTS[l.make].some((k) => step!.sizes[k] !== z[k]))) changed.push(name);
    }
  }
  return { todo: [...new Set(todo)], changed: [...new Set(changed)] };
}
/** The row of Final check. list: null when the lamps were not looked for yet; step, info, error: of the body as it is built; chassisMoved: it was built with another chassis, or none. */
export function finalLine(list: LampList | null, c: LampChoices, process: PrintIn, step: LampsParams | null, info?: LampsInfo | null, error?: string, chassisMoved = false): FinalLine {
  const warn = (text: string, label = 'Look'): FinalLine => ({ state: 'warn', text, label });
  if (step && error != null) return warn(error);
  if (c.none && !step) return { state: 'ok', text: 'No lamps on this car.' };
  const known = list && list.kind === 'lamps' && !list.checking && !list.body.waiting ? list : null, names = (s: LampState) => known!.rows.filter((r) => r.state === s).map(theName);
  const { todo, changed } = c.none ? { todo: [], changed: ['the lamps'] } : known ? { todo: names('make'), changed: names('changed') } : openEnds(c, step, process, info), blocked = known && !c.none ? names('blocked') : [];
  if (blocked.length) {
    const r = known!.rows.find((x) => x.state === 'blocked')!, why = r.on.find((x) => x.blocked)!;
    return warn(`What you chose for ${words(blocked)} does not fit${blocked.length === 1 && (why.blocked === 'cut' || why.beside || why.blocked === 'over') ? `: ${badText(known!, r)}` : ''}.`);
  }
  // (What still waits for the user is said too.)
  const waiting = known && !c.none ? known.rows.filter(waits) : [], open = known && !c.none ? known.rows.filter((r) => r.state === 'choose') : [], still = [waiting.length && `${pairs(waiting)} still to answer.`, open.length && `${pairs(open)} not chosen yet.`].filter(Boolean).map((t) => ` ${t}`).join('');
  // (One that "All lamps at once" could not cut is named too.)
  const shut = known?.rows.filter((r) => r.on.some((x) => x.why && x.say?.make === 'paint')).map((r) => ` ${cap(theName(r))}: ${lower(whyText(known, r)).replace(': ', ', ')}`).join('') ?? '';
  if (!step) {
    if (todo.length || changed.length) return warn('You chose what they become, but they are not made yet.', 'Make them');
    const said = c.lamps.filter((s) => s.say && !s.not);
    if (said.some((s) => Object.values(s.say!).some((x) => x.auto && x.make !== 'paint')) && !known) return warn('You chose what they become, but they are not made yet.', 'Make them');
    return said.length ? { state: waiting.length ? 'warn' : 'ok', text: `Painted: nothing is cut.${shut}${still}`, ...(waiting.length ? { label: 'Look' } : {}) } : { state: 'info', text: `None made. Paint them, or make them of clear glass or with an LED.${waiting.length ? ` ${pairs(waiting)} still to answer.` : ''}`, label: 'Look' };
  }
  if (info?.notClosed) return warn(`No lamp is cut: ${known?.body.skin ? 'the body has no wall yet' : 'the body is not one closed solid'}.`);
  const { closed, noLed, tape, why } = notMade(info), { bad, good } = madeWith(info), doubt = c.lamps.filter((s) => s.check && !s.not).length;
  if (closed.length) return warn(`Not made: ${closed.join('; ')}.${tape ? ' There is tape on it.' : why ? ` ${cap(why)}.` : ''}`);
  if (noLed.length) return warn(`Made with glass, but no LED fits: ${noLed.join('; ')}.`);
  if (doubt) return warn(`The body changed under ${doubt === 1 ? 'one of them. Does it still fit?' : `${doubt} of them. Do they still fit?`}`);
  if (todo.length) return warn(`Not made yet: ${words(todo)}.`, 'Make them');
  if (changed.length) {
    const way = known?.rows.filter((r) => r.state === 'changed').map((r) => whyText(known, r)).find((t) => / in the way\.$/.test(t));
    const old = known?.rows.flatMap((r) => (r.state === 'changed' ? r.on.filter((x) => !x.done) : [])) ?? [];
    return warn(`${old.length && old.every((x) => x.moved) ? chassisWords(known!) : 'Changed'} since they were made: ${words(changed)}.${way ? ` ${way}` : ''}`, 'Make them');
  }
  if (chassisMoved && !known && step.lamps.some((l) => l.led)) return warn('The chassis changed since they were made. Is there still room for the LEDs?');
  const made = info?.lamps ?? [], lit = made.filter((l) => l.make === 'led' || l.make === 'glassled' || l.make === 'glow').length;
  const thin = known?.rows.flatMap((r) => { const on = r.on.filter((x) => thinGlass(known, [x])); return on.length ? [sidesName(r, on)] : []; }) ?? [], glass = thin.length ? ` ${cap(words(thin))}: the glass is too thin in places, so it can break.` : '';
  const text = `${made.length} made${lit ? `, ${lit} with room for an LED` : ''}.${bad && ` ${bad}`}${glass}${good && ` ${good}`}${shut}${still}`;
  return waiting.length || bad || glass ? warn(text) : { state: 'ok', text };
}
/** The names of the lamps the user should look at: they stayed when the body changed. */
export const lampsInDoubt = (list: LampList) => list.rows.filter((r) => r.ask?.kind === 'check').map((r) => r.name);
