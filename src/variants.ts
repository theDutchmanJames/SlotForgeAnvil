// Variants: other versions of the same project, exported in one go. A
// variant can leave steps out (the wing, the interior) and can be a different
// scale (1:32 → 1:24). A different scale grows or shrinks the model right
// after it is oriented and scaled, and every step's positions with it, while
// what is a real size stays: the wall, posts, tabs, pins, holes, LEDs,
// panel line depth and the height of text.

import type { Chassis, Step, StepParams, Wheels } from './project.ts';
import { scaledRoom } from './geometry/clearance.ts';
import type { MakeRoomParams } from './geometry/clearance.ts';
import { scaledMarks, scaledPlaces } from './geometry/drawnarea.ts';
import type { AreaMark } from './geometry/drawnarea.ts';

/** Another version of the project: steps it leaves out, and its scale (1:from → 1:to). */
export interface Variant {
  id: string;
  name: string;
  from?: number | null;
  to?: number | null;
  /** The ids of the steps it leaves out. */
  off?: string[];
}

type Point = number[];
/** The places and sizes in a step's params that grow and shrink with the scale (each step type has some of them). */
export type ScalableParams = {
  [key: string]: unknown;
  from?: number;
  to?: number;
  blend?: number;
  base?: number;
  at?: number;
  pivot?: number;
  amount?: number;
  x?: number;
  y?: number;
  z?: number;
  r?: number;
  top?: number;
  length?: number;
  edge?: number;
  catchZ?: number;
  edgeAt?: number | null;
  ground?: number;
  cell?: number;
  bottom?: number;
  x0?: number;
  x1?: number;
  helmet?: number;
  cuts?: { at?: Point; w?: number; h?: number; x?: number; z?: number; r?: number }[];
  strokes?: { at?: Point; radius?: number }[];
  blows?: { at?: Point; radius?: number; depth?: number }[];
  dollies?: { at?: Point; radius?: number }[];
  posts?: { x?: number; y?: number; base?: number; length?: number }[];
  tabs?: { x?: number }[];
  handles?: { from: Point; to: Point }[];
  reach?: number;
  zone?: number[];
  arches?: { x?: number; width?: number; top?: number }[];
  windows?: { points?: Point[]; round?: number; rounds?: number[] }[];
  place?: { x?: number; y?: number; z?: number; scale?: number };
  lamps?: { at?: Point; points?: Point[] }[];
  texts?: { at?: Point }[];
};

const P = <T,>(p: T, f: number): T => (Array.isArray(p) ? (p.map((x: number) => x * f) as T) : p);
const L = <T,>(v: T, f: number): T => (Number.isFinite(v) ? (((v as number) * f) as T) : v);

// These of its params, the numbers and the lists of numbers, grown or shrunk.
const more = (p: ScalableParams, names: string[], f: number): Record<string, unknown> => Object.fromEntries(names.filter((k) => p[k] != null).map((k) => [k, Array.isArray(p[k]) ? P(p[k], f) : L(p[k], f)]));
const points = (p: ScalableParams, f: number) => ((p as unknown as { points?: Point[] }).points ?? []).map((q) => P(q, f));

// Each step type: what in its params is a place or a size of the car.
const SCALE: Record<string, (p: ScalableParams, f: number) => ScalableParams> = {
  // The region and the base move with the scale; the percentages stay.
  bodyshape: (p, f) => ({
    ...p, from: L(p.from, f), to: L(p.to, f), blend: L(p.blend, f), base: L(p.base, f),
    ...(p.handles ? { handles: p.handles.map((h) => ({ from: P(h.from, f), to: P(h.to, f) })), reach: L(p.reach, f) } : {}),
  }),
  slice: (p, f) => ({ ...p, at: L(p.at, f), pivot: L(p.pivot, f) }),
  cutoff: (p, f) => ({ ...p, cuts: p.cuts!.map((c) => ({ ...c, at: P(c.at, f), w: L(c.w, f), h: L(c.h, f) })) }),
  unaxle: (p, f) => ({ ...p, arches: ((p as unknown as { arches?: { x: number; width: number; top: number }[] }).arches ?? []).map((a) => ({ x: a.x * f, width: a.width * f, top: a.top * f })) }) as unknown as ScalableParams,
  thicken: (p, f) => ({ ...p, wall: L(p.wall, f), min: L((p as unknown as { min?: number }).min, f) }) as unknown as ScalableParams,
  unpost: (p, f) => ({ ...p, spots: ((p as unknown as { spots?: { at: number[] }[] }).spots ?? []).map((s) => ({ ...s, at: P(s.at, f) })) }) as unknown as ScalableParams,
  floor: (p, f) => ({ ...p, at: L(p.at, f), blend: L(p.blend, f), ...more(p, ['atRear', 'openTo'], f) }),
  // (The lean is a slope: it stays.)
  chop: (p, f) => ({ ...p, ...more(p, ['belt', 'top', 'front', 'rear', 'rake', 'pivot'], f) }),
  linecut: (p, f) => ({ ...p, points: points(p, f) }),
  addshape: (p, f) => ({ ...p, at: P(p.at, f), ...more(p, ['size', 'radius', 'fillet', 'depth'], f) }) as ScalableParams,
  tube: (p, f) => ({ ...p, points: points(p, f), ...more(p, ['depth', 'diameter'], f) }),
  // (How far it stands out or goes in stays, as with panel lines and text.)
  stamp: (p, f) => ({ ...p, at: P(p.at, f), ...more(p, ['size', 'height', 'gap'], f) }) as ScalableParams,
  round: (p, f) => ({ ...p, strokes: (p.strokes ?? []).map((s) => ({ ...s, at: P(s.at, f), radius: L(s.radius, f) })), ...more(p, ['size'], f) }),
  raise: ({ marks, ...p }, f) => {
    const drawn = marks && scaledMarks(marks as AreaMark[], f);
    return { ...p, ...more(p, ['area', 'by', 'soft'], f), ...(drawn ? { marks: drawn } : {}) };
  },
  tape: (p, f) => ({ ...p, spots: ((p as unknown as { spots?: { at: number[]; r: number }[] }).spots ?? []).map((s) => ({ ...s, at: P(s.at, f), r: L(s.r, f) })) }) as unknown as ScalableParams,
  // (The Master Hollow's own height for the lower edge is a place on the car; its measurements are real sizes.)
  hollow: (p, f) => ({ ...p, ...(p.edgeAt != null ? { edgeAt: L(p.edgeAt, f) } : {}), strokes: (p.strokes ?? []).map((s) => ({ ...s, at: P(s.at, f), radius: L(s.radius, f) })) }),
  hammer: (p, f) => ({
    ...p,
    blows: (p.blows ?? []).map((b) => ({ ...b, at: P(b.at, f), radius: L(b.radius, f), depth: L(b.depth, f) })),
    dollies: (p.dollies ?? []).map((d) => ({ ...d, at: P(d.at, f), radius: L(d.radius, f) })),
  }),
  stretch: (p, f) => ({
    ...p, amount: L(p.amount, f), from: L(p.from, f), to: L(p.to, f),
    ...(p.zone ? { zone: P(p.zone, f) } : {}),
    ...(p.arches ? { arches: p.arches.map((a) => ({ ...a, x: L(a.x, f), width: L(a.width, f), top: L(a.top, f) })) } : {}),
  }),
  arches: (p, f) => ({ ...p, cuts: (p.cuts ?? []).map((c) => ({ ...c, x: L(c.x, f), z: L(c.z, f), r: L(c.r, f) })) }),
  archflare: (p, f) => {
    const q = p as unknown as Record<string, number> & { arches?: Record<string, number>[] };
    const all = (o: Record<string, number>, keys: string[]) => Object.fromEntries(keys.filter((k) => typeof o[k] === 'number').map((k) => [k, L(o[k], f)]));
    return { ...p, ...all(q, ['width', 'thick', 'flange', 'flangeThick', 'rivetGap']), arches: (q.arches ?? []).map((a) => ({ ...a, ...all(a, ['x', 'width', 'top', 'out', 'outLeft', 'cover', 'band', 'slide', 'lift', 'tyreX', 'tyreZ', 'tyreR']) })) } as unknown as ScalableParams;
  },
  guidecut: (p, f) => ({ ...p, x: L(p.x, f), y: L(p.y, f), r: L(p.r, f), top: L(p.top, f) }),
  makeroom: (p, f) => scaledRoom(p as unknown as MakeRoomParams, f) as unknown as ScalableParams,
  posts: (p, f) => ({
    ...p,
    base: L(p.base, f),
    length: L(p.length, f),
    posts: (p.posts ?? []).map((q) => ({ ...q, x: L(q.x, f), y: L(q.y, f), base: L(q.base, f), length: L(q.length, f) })),
  }),
  mounts: (p, f) => ({ ...p, base: L(p.base, f), edge: L(p.edge, f), catchZ: L(p.catchZ, f), ground: L(p.ground, f), tabs: (p.tabs ?? []).map((t) => ({ ...t, x: L(t.x, f) })) }),
  windows: (p, f) => ({ ...p, windows: (p.windows ?? []).map((w) => ({ ...w, points: (w.points ?? []).map((q) => P(q, f)), ...(w.round ? { round: L(w.round, f) } : {}), ...(w.rounds ? { rounds: w.rounds.map((r) => L(r, f)) } : {}) })) }),
  // (An area that was picked, and the places parts and openings are named by. How deep a panel line goes stays.)
  // (How thick a wall the Eraser goes through: a model's own wall grows along, one that Hollow made keeps its size.)
  delete: (p, f) => ({ ...scaledPlaces(p, f), ...more(p, ['wallMax'], Math.max(1, f)) }),
  fill: scaledPlaces,
  panellines: scaledPlaces,
  smooth: (p, f) => ({ ...scaledPlaces(p, f), strokes: (p.strokes ?? []).map((s) => ({ ...s, at: P(s.at, f), radius: L(s.radius, f) })) }),
  addpart: (p, f) => ({ ...p, place: { ...p.place, x: L(p.place?.x ?? 0, f), y: L(p.place?.y ?? 0, f), z: L(p.place?.z ?? 0, f), scale: L(p.place?.scale ?? 1, f) } }),
  rebuild: (p, f) => ({ ...p, cell: L(p.cell, f) }),
  symmetrize: (p, f) => ({ ...p, at: L(p.at, f) }),
  solid: (p, f) => ({ ...p, bottom: L(p.bottom, f) }),
  interior: (p, f) => ({ ...p, x0: L(p.x0, f), x1: L(p.x1, f), z: L(p.z, f), helmet: L(p.helmet, f) }),
  lamps: (p, f) => ({ ...p, lamps: (p.lamps ?? []).map((l) => ({ ...l, ...(l.at ? { at: P(l.at, f) } : {}), ...(l.points ? { points: l.points.map((q) => P(q, f)) } : {}) })) }),
  text: (p, f) => ({ ...p, texts: (p.texts ?? []).map((t) => ({ ...t, at: P(t.at, f) })) }),
};

// A Scale step put in before others (before Hollow, so the wall keeps its thickness): the
// steps after it were placed on the body at its old size, in millimetres; their places
// (windows, posts, lamps, text, …) grow or shrink with it, as a variant's do. (Make room is for the
// chassis: in this car that is a real one, which keeps its size.)
export function scaleStepsAfter(steps: Step[], from: number, f: number): Step[] {
  if (!(f > 0) || f === 1) return steps;
  return steps.map((s, i) => (i < from || !SCALE[s.type] || s.type === 'makeroom' ? s : { ...s, params: SCALE[s.type](s.params as ScalableParams, f) as StepParams }));
}

// The steps of a variant: those it leaves out gone, and its scale put in.
export function variantSteps(steps: Step[], variant: Pick<Variant, 'off' | 'from' | 'to'> & { id?: string }): Step[] {
  const off = new Set<string>(variant.off ?? []);
  let list = steps.filter((s) => !off.has(s.id));
  const f = variantFactor(variant);
  if (f === 1) return list;
  // The scale goes in after the first steps that set the model up.
  let at = 0;
  while (at < list.length && (list[at].type === 'orient' || list[at].type === 'scale')) at++;
  list = list.map((s, i) => (i < at || !SCALE[s.type] ? s : { ...s, params: SCALE[s.type](s.params as ScalableParams, f) as StepParams }));
  list.splice(at, 0, { id: `variant-scale-${variant.id ?? 'x'}`, type: 'scale', enabled: true, params: { factor: f } });
  return list;
}

// How much bigger: from 1:32 to 1:24 is 32 / 24.
export function variantFactor(v: Pick<Variant, 'from' | 'to'>) {
  if (!v.from || !v.to || v.from === v.to) return 1;
  if (!(v.from > 0) || !(v.to > 0)) throw Error('A variant needs a scale like 1:24.');
  return v.from / v.to;
}

// The chassis, grown or shrunk with the body (a real chassis at the other
// scale will differ: check its numbers).
export function variantChassis<C extends Chassis | null | undefined>(c: C, f: number): C {
  if (!c || f === 1) return c;
  const pair = (t: Wheels) => ({ ...t, diameter: t.diameter * f, width: t.width * f, inOut: t.inOut * f });
  return {
    ...c,
    frontX: c.frontX * f,
    wheelbase: c.wheelbase * f,
    wheelbaseMin: L(c.wheelbaseMin, f),
    wheelbaseMax: L(c.wheelbaseMax, f),
    clearance: c.clearance * f,
    deck: c.deck * f,
    guideAhead: c.guideAhead * f,
    front: pair(c.front),
    rear: pair(c.rear),
  };
}

// The steps a variant can leave out: the ones that add or take away a part.
export const OPTIONAL_STEPS = ['addpart', 'cutoff', 'text', 'interior', 'lamps', 'mounts', 'posts', 'windows', 'panellines', 'slice', 'guidecut', 'makeroom'];
