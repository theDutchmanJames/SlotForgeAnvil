// The Master Hollow's settings as the page keeps them. The work itself is all in
// the engine (engine/src/masterhollow.cpp and masteropen.cpp).
import type { WallStroke } from './shell.ts';
import type { ShellChassis } from './shellhollow/types.ts';
import type { WindowStrip } from './trace.ts';
import { readEdge, sameEdge } from './windows.ts';
import type { LevelEdge } from './windows.ts';

/** The measurements beside the wall, each a share of it until the user sets his own. */
export type MasterSize = 'roof' | 'sill' | 'pillar' | 'least' | 'round';
const SHARE: Record<MasterSize, number> = { roof: 0.9, sill: 1.08, pillar: 1.35, least: 0.88, round: 0.8 };
export const MASTER_SIZES = Object.keys(SHARE) as MasterSize[];

/** A Hollow step with method 'master'. Lengths in mm of the printed body. */
export interface MasterParams {
  method: 'master';
  wall: number;
  roof: number;
  sill: number;
  pillar: number;
  /** The thinnest the hollowing may leave. */
  least: number;
  /** The radius of the ball that must fit everywhere inside. */
  round: number;
  openWindows: boolean;
  openArches: boolean;
  edge: 'flat' | 'keep';
  /** The height of the flat cut (z of the body); null: the engine finds it. */
  edgeAt: number | null;
  /** 0: deep pockets in the outside stay as the model has them; else they get a floor this far down (which changes the outside there). */
  pockets: number;
  /** The slimmest strip between two panes that stays standing; left out: as the engine does it. */
  strip?: number | null;
  /** A level edge inside round the windows it opens; left out: none. */
  seat?: LevelEdge;
  /** Strips that stay all the same, by id (WindowSet's strips); left out: none. */
  keepStrips?: string[];
  /** Found openings the user unticked, and unsure ones he ticked (by id). */
  windowsOff: string[];
  archesOff: string[];
  windowsOn: string[];
  archesOn: string[];
  chassis: ShellChassis | null;
  strokes: WallStroke[];
  /** The engine's grid (mm); left out: a fifth of the wall. */
  detail?: number;
}

/** An opening the engine found ("masteropenings"). An unsure one is not opened by itself. */
export interface FoundOpening {
  id: string;
  name: string;
  side?: string | number;
  kind?: 'open' | 'closed';
  sure?: boolean;
  why?: string;
  points?: [number, number, number][];
}
export interface MasterOpenings {
  windows: FoundOpening[];
  arches: FoundOpening[];
  edge?: { z: number; lowest?: number };
  notes?: string[];
  /** As "windowset" gives them. */
  strips?: WindowStrip[];
  kept?: WindowStrip[];
  usual?: { strip: number };
}

/** What a built Master Hollow reports. */
export interface MasterInfo {
  method: 'master';
  windows?: { id: string; name: string; opened: boolean; why?: string }[];
  arches?: { id: string; name?: string; opened: boolean; why?: string }[];
  edge?: { z: number; cut: boolean };
  median?: number;
  thinnest?: number;
  thinnestAt?: [number, number, number];
  weightG?: number;
  /** mm³. */
  volume?: number;
  crossings?: number;
  /** Deep pockets in the outside that were left as they are (they stand as bumps inside). */
  deepPockets?: number;
  /** The model was a thin shell already: its walls were brought to thickness. */
  shell?: boolean;
  notes?: string[];
}

/** The measurements in the panel: the wall, the user's own (the others follow the wall), the lower edge and the floor of deep pockets (0: as they are). */
export interface MasterMeasures {
  wall: number;
  own: Partial<Record<MasterSize, number>>;
  edge: 'flat' | 'keep';
  pockets: number;
  /** The slimmest strip between two panes that stays (none: as usual). */
  strip?: number | null;
  /** A level edge inside round the windows. */
  seat?: LevelEdge | null;
}
/** The panel's choices for one car. ticks: only where the user chose otherwise than Anvil would. */
export interface MasterChoices extends MasterMeasures {
  openWindows: boolean;
  openArches: boolean;
  edgeAt: number | null;
  /** Slim strips the user keeps, by id (none: left out). */
  keepStrips?: string[];
  ticks: { windows: Record<string, boolean>; arches: Record<string, boolean> };
}

const mm = (v: number) => Number(v.toFixed(3));
const same = (a: number, b: number) => Math.abs(a - b) < 0.0015;

/** The starting value of a measurement for this wall. */
export const masterUsual = (key: MasterSize, wall: number) => mm(SHARE[key] * wall);
/** How deep a pocket stays when it gets a floor, to start with. */
export const masterPocket = (wall: number) => mm(0.6 * wall);
export const masterSize = (m: MasterMeasures, key: MasterSize) => m.own[key] ?? masterUsual(key, m.wall);
/** The user's own value; the starting value again when it is no different. */
export function setMasterSize(m: MasterMeasures, key: MasterSize, v: number) {
  if (same(v, masterUsual(key, m.wall))) delete m.own[key];
  else m.own[key] = mm(v);
}

export const isTicked = (c: MasterChoices, kind: 'windows' | 'arches', o: FoundOpening) => c.ticks[kind][o.id] ?? o.sure !== false;
export function tickOpening(c: MasterChoices, kind: 'windows' | 'arches', o: FoundOpening) {
  const to = !isTicked(c, kind, o);
  if (to === (o.sure !== false)) delete c.ticks[kind][o.id];
  else c.ticks[kind][o.id] = to;
}

export function masterParams(c: MasterChoices, rest: { chassis: ShellChassis | null; strokes: WallStroke[]; detail?: number }): MasterParams {
  const ids = (kind: 'windows' | 'arches', on: boolean) => Object.keys(c.ticks[kind]).filter((id) => c.ticks[kind][id] === on);
  const sizes = Object.fromEntries(MASTER_SIZES.map((k) => [k, masterSize(c, k)])) as Record<MasterSize, number>;
  return {
    method: 'master',
    wall: c.wall,
    ...sizes,
    openWindows: c.openWindows,
    openArches: c.openArches,
    edge: c.edge,
    edgeAt: c.edge === 'flat' ? c.edgeAt : null,
    pockets: c.pockets,
    windowsOff: ids('windows', false),
    archesOff: ids('arches', false),
    windowsOn: ids('windows', true),
    archesOn: ids('arches', true),
    chassis: rest.chassis,
    strokes: rest.strokes,
    ...(c.strip != null ? { strip: c.strip } : {}),
    ...(c.seat ? { seat: { ...c.seat } } : {}),
    ...(c.keepStrips?.length ? { keepStrips: [...c.keepStrips] } : {}),
    ...(rest.detail ? { detail: rest.detail } : {}),
  };
}

/** The panel's choices back from a step. */
export function masterChoices(p: Partial<Omit<MasterParams, 'seat'>> & { wall: number; seat?: LevelEdge | null }): MasterChoices {
  const c: MasterChoices = {
    wall: p.wall,
    own: {},
    edge: p.edge === 'keep' ? 'keep' : 'flat',
    openWindows: p.openWindows !== false,
    openArches: p.openArches !== false,
    edgeAt: p.edgeAt ?? null,
    pockets: p.pockets ?? 0,
    strip: p.strip ?? null,
    ...(p.seat ? { seat: { ...p.seat } } : {}),
    ...(p.keepStrips?.length ? { keepStrips: [...p.keepStrips] } : {}),
    ticks: { windows: {}, arches: {} },
  };
  for (const k of MASTER_SIZES) if (p[k] != null) setMasterSize(c, k, p[k]);
  for (const kind of ['windows', 'arches'] as const) {
    for (const id of p[`${kind}Off`] ?? []) c.ticks[kind][id] = false;
    for (const id of p[`${kind}On`] ?? []) c.ticks[kind][id] = true;
  }
  return c;
}

export const sameMeasures = (a: MasterMeasures, b: MasterMeasures) => same(a.wall, b.wall) && a.edge === b.edge && same(a.pockets, b.pockets) && same(a.strip ?? -1, b.strip ?? -1) && sameEdge(a.seat, b.seat) && MASTER_SIZES.every((k) => same(masterSize(a, k), masterSize(b, k)));

/** Measurements read back from the library: null when they are damaged. */
export function readMeasures(d: unknown): MasterMeasures | null {
  const q = d as Partial<MasterMeasures> | null;
  const good = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (!q || typeof q !== 'object' || !good(q.wall)) return null;
  const own: MasterMeasures['own'] = {}, seat = readEdge(q.seat);
  for (const k of MASTER_SIZES) if (good(q.own?.[k])) own[k] = q.own[k];
  return { wall: q.wall, own, edge: q.edge === 'keep' ? 'keep' : 'flat', pockets: good(q.pockets) ? q.pockets : 0, ...(q.strip === 0 || good(q.strip) ? { strip: q.strip } : {}), ...(seat ? { seat } : {}) };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** What was opened, in a few words; '' when nothing was. */
export function masterOpened(info: MasterInfo): string {
  const w = (info.windows ?? []).filter((x) => x.opened).length,
    a = (info.arches ?? []).filter((x) => x.opened).length;
  return [w && count(w, 'window', 'windows'), a && count(a, 'wheel arch', 'wheel arches')].filter(Boolean).join(' and ');
}
/** Grams, with the user's own material (g/cm³) when the engine gave the volume. */
export const masterWeight = (info: MasterInfo, density: number) => (info.volume != null ? (info.volume / 1000) * density : info.weightG);
