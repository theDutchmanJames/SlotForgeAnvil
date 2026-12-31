// Windows: outlines on the body, and what is made of each. The engine cuts them
// (engine/src/windowmake.cpp); here is what the project keeps of them. An open
// window is cut straight through the wall, along the direction the window
// faces, and the cut is closed with a strip between the outer and the inner
// skin. A solid window is only an outline (it is not cut).
// Where an open window's glass sits (see glassOf) changes the cut: glass on
// the outside overlaps the body, so the hole is the outline made smaller by
// the overlap; flush and set-in glass also gets a rebate, the outside inside
// the outline sunk by the glass thickness and its set-back, with the wall
// behind it thickened where it would get too thin.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import { mirrorPoint, roundedClosedCurve } from './curve.ts';
import type { Vec3 } from './types.ts';

/** What a window does (see windowState). */
export type WindowState = 'open' | 'solid' | 'fill' | 'recess';
/** Where an open window's glass sits (see GLASS_KINDS). */
export type GlassKind = 'inside' | 'flush' | 'top' | 'setin';
/** A window's own glass settings, as saved. */
export interface WindowGlass {
  /** A GlassKind; anything else (or none) reads as 'inside' (see glassOf). */
  glass?: string;
  /** The glass's thickness; none or 0: the step's. */
  thick?: number;
  /** How far the glass face sits back from the body's outside. */
  depth?: number;
}
/** A window outline drawn on the body with the surface curve tool, as saved in the Windows step. */
export interface CarWindow extends WindowGlass {
  id: string;
  name: string;
  /** The clicked points of the closed curve. */
  points: Vec3[];
  /** Per point: a sharp corner. */
  corners?: boolean[];
  /** Per point: the body's facing there. */
  normals?: Vec3[];
  /** The way the window faces, out of the car. */
  normal: Vec3;
  /** Also on the other side of the car. */
  mirror?: boolean;
  state?: WindowState;
  /** Saved before `state` existed: false is a solid window. */
  open?: boolean;
  /** Its sharp corners rounded by this much (mm; none: sharp). */
  round?: number;
  /** Per point its own rounding instead (a found window's). */
  rounds?: number[];
  /** Corners at the even points, the sides' middles between them, moved along with them (a found window, a ready shape). */
  shape?: boolean;
  /** The raised edge for this one window, when it is not as the others: on or off. */
  band?: boolean;
  /** The Master Hollow opened it: the Windows step passes it on without cutting. */
  openedBy?: 'master';
  /** The model has a hole here with this edge, and the window has another shape: the hole is closed first. */
  was?: { points: Vec3[]; corners?: boolean[]; rounds?: number[]; normal: Vec3 };
}

/** The steps that cut or fit the body: the windows are looked for on the body as it is before the first of them. */
export const CUTTING_STEPS: ReadonlySet<string> = new Set(['floor', 'hollow', 'solid', 'windows', 'posts', 'lamps', 'arches', 'guidecut', 'makeroom', 'mounts', 'interior']);
/** One outline that is really there: a window, or its mirror image. */
export interface WindowOutline {
  window: CarWindow;
  mirrored: boolean;
  /** The closed curve, sampled. */
  points: Vec3[];
  normal: Vec3;
}
/** The glass settings of the Windows step. */
export interface GlassParams {
  glassThick: number;
  overlap: number;
  minWall: number;
}
/** A window's glass with the step's defaults filled in (see glassFor). */
export interface Glass {
  kind: GlassKind;
  thick: number;
  depth: number;
  overlap: number;
  rebate: boolean;
}
/** A level edge round the windows, inside the body, for the glass to lie on (engine/src/windowseat.cpp). mm. */
export interface LevelEdge {
  width: number;
  /** The thinnest wall it leaves. */
  wall: number;
  /** How far behind the glass; none: as shallow as the wall allows. */
  depth?: number;
}
/** To start with; a large body (1:24) gets a wider one. */
export const usualEdge = (length: number): LevelEdge => ({ width: length > 160 ? 2.3 : 1.8, wall: 0.8 });
// v: untrusted (a file, the library).
export function readEdge(v: unknown): LevelEdge | null {
  const e = v as Partial<LevelEdge> | null, good = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && n >= lo && n <= hi;
  if (!e || typeof e !== 'object' || !good(e.width, 0.8, 5) || !good(e.wall, 0.3, 3)) return null;
  return { width: e.width, wall: e.wall, ...(good(e.depth, 0.3, 6) ? { depth: e.depth } : {}) };
}
export const sameEdge = (a?: LevelEdge | null, b?: LevelEdge | null) => (!a || !b ? !a === !b : (['width', 'wall', 'depth'] as const).every((k) => Math.abs((a[k] ?? 0) - (b[k] ?? 0)) < 0.0015));
/** A raised edge round the windows on the outside, like a rubber seal (engine/src/windowmake.cpp). mm. */
export interface RaisedEdge {
  width: number;
  height: number;
  /** Not round all windows: only round those that have it by themselves. The sizes stay the user's. */
  off?: boolean;
}
/** What became of one window's raised edge, as the engine says it (a window on both sides has two). */
export interface BandMade {
  id: string;
  name: string;
  made: boolean;
  /** How much of the way round it runs (0 to 1). */
  part?: number;
  why?: string;
}
export const USUAL_BAND: RaisedEdge = { width: 0.6, height: 0.25 };
// v: untrusted (a file, the library). The limits are the engine's.
export function readBand(v: unknown): RaisedEdge | null {
  const e = v as Partial<RaisedEdge> | null, good = (n: unknown, lo: number, hi: number): n is number => typeof n === 'number' && n >= lo && n <= hi;
  if (!e || typeof e !== 'object' || !good(e.width, 0.2, 3) || !good(e.height, 0.05, 1.2)) return null;
  return { width: e.width, height: e.height, ...(e.off === true ? { off: true } : {}) };
}
export interface WindowsParams extends Partial<GlassParams> {
  windows?: CarWindow[];
  /** The raised edge outside; none: never asked for. */
  band?: RaisedEdge | null;
  /** Round the windows this step opens, and holes the model has; those of the Master Hollow have their own. */
  seat?: LevelEdge | null;
  /** Anvil 2.0's exact cut: a round relief this wide at each sharp corner of a rebate, so square glass seats (0: none). */
  relief?: number;
  /** Anvil 2.0: flush or set-in glass round an opening the model already has: on its lip (the body stays), or the frame widened first. */
  openSeat?: 'lip' | 'frame';
  depth?: number;
  fine?: boolean;
  pane?: number;
  recess?: number;
  /** The body the outlines were laid on (the page's own mark for it): on another one they are looked for again. */
  on?: string;
}

// Every outline that is really there: each window, and its mirror image when
// the window is mirrored. { window, mirrored, points (closed curve), normal }
export function windowOutlines(windows: readonly CarWindow[] = [], step = 0.4): WindowOutline[] {
  const out: WindowOutline[] = [];
  for (const w of windows) {
    if (!(w.points?.length >= 3)) continue;
    const points = roundedClosedCurve(w.points, w.corners, w.rounds ?? w.round, step);
    out.push({ window: w, mirrored: false, points, normal: w.normal });
    if (w.mirror) out.push({ window: w, mirrored: true, points: points.map(mirrorPoint).reverse(), normal: mirrorPoint(w.normal) });
  }
  return out;
}

// What a window does. Saved before `state` existed: open, or solid (open: false).
//   open:   cut through the wall
//   solid:  only an outline
//   fill:   close an opening the model came with: a pane in the outline
//   recess: sink the glass a fraction, for a crisp painted window
export const windowState = (w: Pick<CarWindow, 'state' | 'open'>): WindowState => w.state ?? (w.open === false ? 'solid' : 'open');

// Where an open window's glass sits:
//   inside: behind the wall, glued in from inside (the opening is the outline)
//   flush:  in a rebate on the outside, its face level with the body
//   top:    on the outside, standing proud by its thickness
//   setin:  in a stepped seat: a flange in the rebate and a plug filling the
//           opening, a press fit
// depth: how far the glass face sits back from the body's outside (0: flush).
export const GLASS_KINDS: readonly GlassKind[] = ['inside', 'flush', 'top', 'setin'];
export const GLASS_DEFAULTS: GlassParams = { glassThick: 1, overlap: 1.5, minWall: 0.6 };
export const glassOf = (w: WindowGlass): GlassKind => ((GLASS_KINDS as readonly (string | undefined)[]).includes(w.glass) ? (w.glass as GlassKind) : 'inside');
// The glass of a window: kind, thickness, set-back and overlap, with the step's defaults.
export function glassFor(w: WindowGlass, params: Partial<GlassParams> = {}): Glass {
  const o = { ...GLASS_DEFAULTS, ...params };
  const kind = glassOf(w);
  return {
    kind,
    thick: (w.thick as number) > 0 ? (w.thick as number) : o.glassThick, // undefined > 0 is false
    depth: Math.max(0, w.depth ?? 0),
    overlap: kind === 'inside' ? 0 : o.overlap,
    rebate: kind === 'flush' || kind === 'setin',
  };
}

// What the engine's window cut needs (engine/src/windowmake.cpp): each window's outline, facing
// and glass, sampled here. (The panes of filled windows are made there too.)
export function windowsForEngine({ windows = [], depth = 3, pane = 1, recess = 0.3, relief = 0, openSeat = 'lip', seat = null, band = null, ...rest }: WindowsParams): { params: object } {
  const gp: GlassParams = { ...GLASS_DEFAULTS, ...rest };
  const outlines: object[] = [];
  // The raised edge: for all, or only for those that have it; without one nothing is said about it.
  const all = !!band && !band.off, edge = { width: (band ?? USUAL_BAND).width, height: (band ?? USUAL_BAND).height };
  const own = (w: CarWindow) => (w.band === undefined || w.band === all ? {} : { band: w.band ? edge : false });
  const was = (o: WindowOutline) => {
    const h = o.window.was;
    if (!h) return {};
    const points = roundedClosedCurve(h.points, h.corners, h.rounds, 0.4);
    return { was: o.mirrored ? { points: points.map(mirrorPoint).reverse(), normal: mirrorPoint(h.normal) } : { points, normal: h.normal } };
  };
  for (const o of windowOutlines(windows.filter((w) => windowState(w) === 'recess'))) outlines.push({ id: o.window.id, name: o.window.name, state: 'recess', points: o.points, normal: o.normal, ...own(o.window) });
  for (const o of windowOutlines(windows.filter((w) => windowState(w) === 'open'))) {
    const g = glassFor(o.window, gp);
    outlines.push({ id: o.window.id, name: `${o.window.name}${o.mirrored ? ' (mirrored)' : ''}`, state: 'open', kind: g.kind, thick: g.thick, setback: g.depth, overlap: g.overlap, rebate: g.rebate, points: o.points, normal: o.normal, ...(o.window.openedBy ? { openedBy: o.window.openedBy } : {}), ...was(o), ...own(o.window) });
  }
  for (const o of windowOutlines(windows.filter((w) => windowState(w) === 'fill'))) outlines.push({ id: o.window.id, name: o.window.name, state: 'fill', points: o.points, normal: o.normal, ...was(o), ...own(o.window) });
  // (Where one is made, a window that is left as it is keeps it off its glass.)
  if (all || outlines.some((o) => (o as { band?: unknown }).band)) for (const o of windowOutlines(windows.filter((w) => windowState(w) === 'solid'))) outlines.push({ id: o.window.id, name: o.window.name, state: 'solid', points: o.points, normal: o.normal, band: false });
  return { params: { outlines, depth, recess, minWall: gp.minWall, relief, openSeat, pane, ...(seat ? { seat } : {}), ...(all ? { band: edge } : {}) } };
}
