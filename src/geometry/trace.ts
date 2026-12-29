// Windows found on a body, as outlines for the Windows step. The engine finds
// them with rays (engine/src/windowfind.cpp), from one click or round the whole
// car, says which window each is and how sure it is, and cleans its edge
// (engine/src/outline.cpp): a few sides with one bend each and rounded corners.
// Here a window and its twin on the other side become one mirrored window.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import { mirrorPoint } from './curve.ts';
import type { Vec3 } from './types.ts';

/** How a window was found: a hole in the model, or a pane ringed by a frame, a step or a groove. */
export type WindowKind = 'opening' | 'recess';
/** Where a window belongs on a car. */
export type WindowPlace = 'windscreen' | 'rear' | 'side' | 'roof';
export type WindowRole = WindowPlace | 'headlamp' | 'taillamp' | 'other';
/** A window found on the body, ready for the Windows step to start from. */
export interface TracedWindow {
  kind: WindowKind;
  role: WindowRole;
  name: string;
  /** The engine is sure this is that window; else why it is not. */
  sure: boolean;
  why?: string;
  points: Vec3[];
  corners: boolean[];
  /** Per point: how far before and past a corner its rounding starts. */
  rounds: number[];
  /** Spots where the model's edge runs elsewhere (something in the way, or a wrong edge). */
  doubt: Vec3[];
  normal: Vec3;
  mirror: boolean;
  centre: Vec3;
  size: number;
  edge: Vec3[][];
}
/** The glass shown on the car for one outline (engine/src/windowglass.cpp): v is x, y, z per corner, t three corners per triangle, facing out. */
export interface GlassMesh {
  v: number[];
  t: number[];
}
/** What "windowglass" is asked: {outlines}. corners and rounds per point, as a window keeps them. */
export interface GlassOutline {
  id: string;
  points: readonly Vec3[];
  corners: readonly boolean[];
  rounds?: readonly number[];
  normal: Vec3;
}
/** The answer to "windowglass", in the order asked. */
export interface WindowGlass {
  glass: (GlassMesh & { id: string })[];
}
/** The settings that decide what is one window: for "windowset", "windowat", "masteropenings" and the Master Hollow alike.
 *  "windowat" without either goes by what the car was last looked at with. */
export interface FinderSettings {
  /** The slimmest strip between two panes that stays (mm); left out: the car's own starting value. */
  strip?: number;
  /** Strips that stay all the same, by id. */
  keepStrips?: string[];
  /** For the suggestions of "windowset": the body left standing between two windows (mm), and how many side windows a side. Left out: by itself. */
  guessPillar?: number;
  guessSides?: number;
}
/** A strip between two panes, too slim to stand by itself. The same strip on both sides of the car is one. */
export interface WindowStrip {
  /** From its place on the car, so it stays the same whatever the settings are. */
  id: string;
  /** The windows it lies in; of a kept one: the windows beside it. */
  windows: string[];
  width: number;
  /** Round it, closed; of a pair the left one. */
  points: Vec3[];
  normal: Vec3;
  sides: 'both' | 'left' | 'right' | 'centre';
  /** To show it with: both sides in one mesh, 0.1 mm above the windows' glass. */
  glass: GlassMesh;
}
/** An edge the engine found (engine/src/windowfind.cpp): an opening, or a pane ringed by creases or a step. */
export interface EngineEdge {
  kind: 'opening' | 'pane';
  loop: Vec3[];
  normal: Vec3;
  centre: Vec3;
  area: number;
  /** How far the pane sits below what is round it. */
  step: number;
  size: number;
  /** Corners at the even points, each side's middle after it; none when no outline fits. */
  clean: { points: Vec3[]; rounds: number[]; doubt: Vec3[]; within: number; sure: boolean };
  role?: WindowRole;
  name?: string;
  /** Degrees of the glass from horizontal. */
  slope?: number;
  /** The glass to show for it. From "windowset" a pair's glass follows the outline windowFromEdge takes for both sides. */
  glass?: GlassMesh;
}
/** One of the car's windows, as "windowset" gives it. twin: the id of the same window on the other side. */
export interface EngineWindow extends EngineEdge {
  id: string;
  role: WindowRole;
  side: 'left' | 'right' | 'centre';
  name: string;
  sure: boolean;
  why?: string;
  twin?: string;
}
/** The engine's answer to "windowset": the car's windows, and the other shapes with an edge (lamps, grilles, plates). */
export interface WindowSet {
  windows: EngineWindow[];
  openCar: boolean;
  /** Places a closed car has a window, and none was found. */
  missing: WindowPlace[];
  notes: string[];
  /** The lamps first ("lamp1-", ...: the same as in "lampset"), then the rest ("shape1", ...). Of a pair, the other's id as twin. */
  others: (EngineEdge & Partial<EngineWindow>)[];
  /** Strips that go with the glass as the settings are. (These three always come from the engine.) */
  strips?: WindowStrip[];
  /** Strips that stay because keepStrips says so. */
  kept?: WindowStrip[];
  /** The starting values for this car, in mm: the slimmest strip, and the body between two suggested windows. */
  usual?: { strip: number; guessPillar?: number };
  /** Where windows most likely go, by the form of the body, for the places without any window line. Never cut by themselves. */
  guesses?: EngineWindow[];
}
/** One of the car's lamps, as "lampset" gives it. */
export interface EngineLamp extends Omit<EngineWindow, 'role' | 'glass'> {
  /** front, rear: a small one, its name says what it may be. */
  role: 'headlamp' | 'taillamp' | 'frontlamp' | 'rearlamp';
  /** Already a hollow or a hole on the model. */
  hollow: boolean;
  /** Other outlines there, to choose from: round it, in it, or with the part beside it. */
  edges: (EngineEdge & { what: 'wider' | 'narrower' | 'whole' })[];
}
/** The engine's answer to "lampset". The headlights and taillights among them are in the others of "windowset" too. */
export interface LampSet {
  lamps: EngineLamp[];
}
// ---- the lamps' cut, fit and glass (engine/src/lampmake.cpp); geometry/lamplist.ts asks and reads them
/** An LED (mm). collarLong: how long its collar is. */
export interface LedSize {
  d: number;
  length: number;
  collar: number;
  collarLong: number;
}
/** One lamp as "lamps", "lampfit" and "lampglass" take it: with its outline, or at a spot for an LED put on by hand. */
export interface StepLamp {
  id: string;
  name: string;
  make: 'glass' | 'glassled' | 'led' | 'glow' | 'lens' | 'dent' | 'line';
  points?: Vec3[];
  at?: Vec3;
  normal: Vec3;
  led?: LedSize;
  lens?: number;
  whole?: boolean;
  aim?: 'ahead' | 'surface';
  /** Degrees; above 0 the light goes up. */
  tilt?: number;
  back?: 'open' | 'closed';
  round?: boolean;
  overTape?: boolean;
}
/** The step "lamps". */
export interface LampsParams {
  sizes: Record<'glass' | 'room' | 'glue' | 'ledge' | 'wall' | 'lensDeep' | 'lensRoom' | 'holder' | 'ledRoom' | 'wires' | 'skin' | 'dent' | 'line' | 'box' | 'wheel', number>;
  lamps: StepLamp[];
  /** A mark of the chassis that stood behind them when they were made; null: none. Left out: not known. */
  beside?: string | null;
}
/** Where an LED really comes: the middle of its tip, and the way into the car. */
export interface LedSpot {
  tip: Vec3;
  dir: Vec3;
}
/** What the step says. notes: hole, solid, lens, wide, behind, off, deep, sideways, glow, tape, beside, ledge, seen, holder, thin, shut, shows
 *  (lamplist.ts has the words for them; one it does not know is said in general). led: null when it has none. */
export interface LampsInfo {
  made: number;
  lamps: { id: string; name: string; make: string; made: boolean; hole: boolean; floor?: boolean; solid: boolean; wall: number; see: number; led?: LedSpot | null; notes: string[] }[];
  warnings: string[];
  notClosed?: boolean;
}
export interface FitVerdict {
  verdict: 'fits' | 'tight' | 'no';
  why?: 'wide' | 'behind' | 'shows' | 'thin' | 'off' | 'hole' | 'solid' | '';
  /** What the step would say about it. */
  notes?: string[];
  /** What it meets behind the lamp, where the engine tells. */
  meets?: 'wheel' | 'chassis' | 'body';
  left?: number;
  /** Its end behind the outside. */
  deep?: number;
  tip?: Vec3;
  dir?: Vec3;
}
/** One lamp in the answer to "lampfit". off: it does not lie on the body, and nothing else is told. */
export interface FitLamp {
  id: string;
  off: boolean;
  hole?: boolean;
  /** With hole: only a hollow in the model, closed at the back, so an LED can go in through its floor. */
  floor?: boolean;
  solid?: boolean;
  wall?: number;
  size?: [number, number];
  round?: boolean;
  across?: number;
  area?: number;
  /** The share one sees through, inside the ledge. */
  see?: number;
  lens?: { largest: number };
  leds: { key: string; glass: FitVerdict; bare: FitVerdict; glow: FitVerdict }[];
  /** Asked with `together`: what the step makes of it, beside all others that were asked. */
  made?: boolean;
  led?: LedSpot | null;
  notes?: string[];
}
export interface FitAnswer {
  lamps: FitLamp[];
}
/** One piece in the answer to "lampglass". thick: on average; least and leastAt: its thinnest spot, where the engine tells. */
export interface GlassLampPart {
  id: string;
  name: string;
  verts: number;
  tris: number;
  hole: boolean;
  floor?: boolean;
  thick: number;
  least?: number;
  leastAt?: Vec3;
  size: [number, number];
  frame: { o: Vec3; u: Vec3; v: Vec3; w: Vec3 };
}
export interface GlassAnswer {
  parts: GlassLampPart[];
  missing: string[];
}
/** The same for the page: pairs as one window. */
export interface FoundWindows {
  windows: TracedWindow[];
  others: TracedWindow[];
  openCar: boolean;
  missing: WindowPlace[];
  /** Names of windows that were seen, but whose edge gave no outline. */
  lost: string[];
  notes: string[];
}

export const PLACE_NAMES: Record<WindowPlace, string> = { windscreen: 'Windscreen', rear: 'Rear window', side: 'Side windows', roof: 'Roof window' };
const OTHER_NAMES: Partial<Record<WindowRole, string>> = { headlamp: 'Headlight', taillamp: 'Taillight' };
export const isLamp = (w: { role: WindowRole }) => w.role === 'headlamp' || w.role === 'taillamp';

// One edge as a window. Of a pair the cleaner one's outline counts for both sides.
export function windowFromEdge(e: EngineEdge & Partial<EngineWindow>, twin: (EngineEdge & Partial<EngineWindow>) | null = null): TracedWindow | null {
  const other = !!twin && (!e.clean.points.length || twin.clean.within > e.clean.within + 0.01) && twin.clean.points.length > 0;
  const c = other ? twin.clean : e.clean;
  if (c.points.length < 6) return null;
  // Mirrored: the other way round, so that a corner still comes first (point 0 stays point 0).
  const flip = <T,>(l: readonly T[]) => l.map((_, i) => l[(l.length - i) % l.length]!);
  const role = e.role ?? 'other';
  // (A pair is as sure as its least sure side.)
  const why = [e, twin].find((x) => x?.sure === false);
  return {
    kind: e.kind === 'opening' ? 'opening' : 'recess',
    role,
    name: e.name || OTHER_NAMES[role] || 'Other shape',
    sure: !why,
    ...(why?.why ? { why: why.why } : {}),
    points: other ? flip(c.points.map(mirrorPoint)) : c.points,
    corners: c.points.map((_, i) => i % 2 === 0),
    rounds: other ? flip(c.rounds) : c.rounds,
    doubt: other ? c.doubt.map(mirrorPoint) : c.doubt,
    normal: e.normal,
    mirror: !!twin,
    centre: e.centre,
    size: e.size,
    edge: twin ? [e.loop, twin.loop] : [e.loop],
  };
}

// A lamp or other shape on the other side of the car (the engine pairs the windows only).
const mirrored = (a: EngineEdge, b: EngineEdge) =>
  a.kind === b.kind &&
  Math.abs(a.centre[1]) > Math.max(2, a.size * 0.1) &&
  Math.hypot(a.centre[0] - b.centre[0], a.centre[1] + b.centre[1], a.centre[2] - b.centre[2]) < Math.max(2, a.size * 0.12) &&
  Math.min(a.area, b.area) > 0.7 * Math.max(a.area, b.area);

// The engine's list with each pair as one mirrored window (the left one kept, as drawing does).
export function windowsFromSet(set: WindowSet): FoundWindows {
  const lost: string[] = [];
  // (tell: the car's windows, none of which may go missing without a word)
  const pairs = (list: WindowSet['others'], tell: boolean) => {
    const used = new Set<EngineEdge>();
    const out: TracedWindow[] = [];
    for (const e of list) {
      if (used.has(e)) continue;
      used.add(e);
      const twin = list.find((x) => !used.has(x) && (e.twin ? x.id === e.twin : !tell && mirrored(e, x)));
      if (twin) used.add(twin);
      const w = twin && twin.centre[1] < e.centre[1] ? windowFromEdge(twin, e) : windowFromEdge(e, twin);
      if (w) out.push(w);
      else if (tell) lost.push(e.name ?? 'Window');
    }
    return out;
  };
  return { windows: pairs(set.windows, true), others: pairs(set.others ?? [], false), openCar: !!set.openCar, missing: set.missing ?? [], lost, notes: set.notes ?? [] };
}
