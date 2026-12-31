// The car is turned (Scale › Orient: turned around, rolled over, mirrored, a fine angle). The body is made
// again from its file, and what was put on it before has its place in the car's own space: here those places
// turn with it. The windows and lamps that were made go along by themselves, laid on the new body
// (windowcarry.ts); those that were only chosen, and everything else that was put on, go along with this.
// A turn is one exact movement, known from the file and the steps alone. So it does not matter which body is
// built, or being built, when the button is pressed, and turns pressed one after the other add up.
//
// Every kind of step is in TURNERS or in NO_PLACE below. What cannot turn along is named to the user, and so
// is a step that is in neither (tests/turncar.test.cts fails on it first).
import { STEP_NAMES } from '../project.ts';
import type { Step } from '../project.ts';
import { angleMatrix, mul, orientMatrix } from './engine.ts';
import type { Matrix3, OrientParams, ScaleParams, SliceParams } from './engine.ts';
import { textFrame } from './detail.ts';
import type { TextPlacement } from './detail.ts';
import { stampItems } from './stamps.ts';
import type { StampParams } from './stamps.ts';
import type { AddPartParams } from './finish.ts';
import type { MakeRoomParams } from './clearance.ts';
import type { HammerOptions } from './hammer.ts';
import { turnedMarks, turnedPlacesOf } from './drawnarea.ts';
import type { AreaMark } from './drawnarea.ts';
import type { LineCutParams, LineView } from './linecut.ts';
import type { MountsParams } from './mounts.ts';
import type { PostsParams } from './posts.ts';
import type { ShapeParams } from './addshape.ts';
import type { TubeParams } from './tube.ts';
import type { CutoffParams } from './cutoff.ts';
import type { ArchCut, GuideCutParams, StretchParams } from './arches.ts';
import type { BendParams, BodyShapeParams } from './bodyshape.ts';
import type { ChopParams } from './chop.ts';
import type { InteriorParams } from './interior.ts';
import type { FloorParams } from './shell.ts';
import type { SolidParams } from './solid.ts';
import type { SymmetrizeParams } from './symmetry.ts';
import type { StepLamp } from './trace.ts';
import type { CarWindow } from './windows.ts';
import { mirrorOutline } from './windowlist.ts';
import type { Outline } from './windowlist.ts';
import type { Carried, LaidOutline, LaidSpot } from '../engine-native/lay.ts';
import type { Vec3 } from './types.ts';

/** A point p of the car goes to m · p + t. */
export interface Turn {
  m: Matrix3;
  t: Vec3;
}
export interface Box {
  min: Vec3;
  max: Vec3;
}
/** How big the file is when its points go through m (stl-mesh.ts has it for a file, boxOf for a mesh). */
export type FileBox = (m: Matrix3) => Box;
export const boxOf = (positions: ArrayLike<number>): FileBox => (m) => {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3)
    for (let k = 0; k < 3; k++) {
      const v = m[k]![0]! * positions[i]! + m[k]![1]! * positions[i + 1]! + m[k]![2]! * positions[i + 2]!;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  return { min, max };
};

const apply = (m: Matrix3, p: ArrayLike<number>): Vec3 => m.map((r) => r[0]! * p[0]! + r[1]! * p[1]! + r[2]! * p[2]!) as Vec3;
const det = (m: Matrix3) => m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) - m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) + m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!);
function inverse(m: Matrix3): Matrix3 {
  const d = det(m), c = (r: number, k: number) => m[(r + 1) % 3]![(k + 1) % 3]! * m[(r + 2) % 3]![(k + 2) % 3]! - m[(r + 1) % 3]![(k + 2) % 3]! * m[(r + 2) % 3]![(k + 1) % 3]!;
  return [0, 1, 2].map((r) => [0, 1, 2].map((k) => c(k, r) / d)) as Matrix3;
}
const SAME: Matrix3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** Nothing grows or bends. */
const rigid = (m: Matrix3) => m.every((r, i) => m.every((q, k) => Math.abs(r[0]! * q[0]! + r[1]! * q[1]! + r[2]! * q[2]! - (i === k ? 1 : 0)) < 1e-6));
/** The car does not move at all. */
const still = ({ m, t }: Turn) => t.every((v) => Math.abs(v) < 1e-7) && m.every((r, i) => r.every((v, k) => Math.abs(v - (i === k ? 1 : 0)) < 1e-9));
/** The car lies another way now: not just a fine angle. */
export const turnedOver = ({ m }: Turn) => det(m) < 0 || m[0]![0]! + m[1]![1]! + m[2]![2]! < 2.9;

/** How the car moves as one step finds it, with what that step may have to know of it. */
interface Place extends Turn {
  /** The car as it lay, about: from nose to tail, side to side and up. */
  box: Box;
  /** Something before this step may have changed how long the car is. */
  cut: boolean;
  /** There is a chassis. */
  chassis: boolean;
}
const CUTS_ENDS = new Set(['slice', 'cutoff', 'delete', 'linecut', 'addshape', 'addpart', 'tube', 'bodyshape', 'chop', 'raise', 'hammer', 'rebuild']);

/**
 * For each of the steps as they are now, and for what comes after them, how the car moved as that step finds it.
 * Null: no single turn does it (it was made longer one way, and then its length lies another way).
 */
function places(file: FileBox, was: readonly Step[], now: readonly Step[], chassis: boolean): (Place | null)[] {
  type Lies = { m: Matrix3; t: Vec3; box: Box | null };
  // As Orient puts it: in the middle, on the ground.
  const stand = (l: Lies, s: Step): Lies => {
    const o = s.params as object as OrientParams, r = mul(angleMatrix(o.turn, o.tilt, o.lean), orientMatrix(o.front, o.up)), m = mul(o.mirror ? [r[0]!, r[1]!.map((v) => -v), r[2]!] : r, l.m), { min, max } = file(m);
    const t: Vec3 = [-(min[0] + max[0]) / 2, -(min[1] + max[1]) / 2, -min[2]], on = (p: Vec3) => p.map((v, k) => v + t[k]!) as Vec3;
    return { m, t, box: { min: on(min), max: on(max) } };
  };
  const before = new Map(was.map((s) => [s.id, s])), left = new Set(now.map((s) => s.id)), out: (Place | null)[] = [];
  let W: Lies = { m: SAME, t: [0, 0, 0], box: null }, N = W, to: Turn | null = { m: SAME, t: [0, 0, 0] }, cut = false;
  const between = (): Turn | null => {
    const m = mul(N.m, inverse(W.m)), t = apply(m, W.t);
    return rigid(m) ? { m, t: N.t.map((v, k) => v - t[k]!) as Vec3 } : null;
  };
  const here = (): Place | null => to && { ...to, box: (W.box ??= file(W.m)), cut, chassis };
  // (An Orient step that was taken away.)
  for (const s of was) if (s.type === 'orient' && s.enabled && !left.has(s.id)) (W = stand(W, s)), (to = between());
  for (const s of now) {
    out.push(to && still(to) ? ({ ...to, box: { min: [0, 0, 0], max: [0, 0, 0] }, cut, chassis } satisfies Place) : here());
    if (s.type === 'orient') {
      const w = before.get(s.id);
      if (w?.enabled) W = stand(W, w);
      if (s.enabled) N = stand(N, s);
      to = between();
      continue;
    }
    if (!s.enabled) continue;
    cut ||= CUTS_ENDS.has(s.type);
    if (s.type === 'scale') {
      const { factor, along } = s.params as object as ScaleParams, f = [0, 1, 2].map((k) => (along && 'xyz'.indexOf(along) !== k ? 1 : factor)), grown = (p: Vec3) => p.map((v, k) => v * f[k]!) as Vec3;
      const by = (l: Lies): Lies => ({ m: l.m.map((r, k) => r.map((v) => v * f[k]!)), t: grown(l.t), box: l.box && { min: grown(l.box.min), max: grown(l.box.max) } });
      if (to) to = { m: to.m.map((r, i) => r.map((v, k) => (v * f[i]!) / f[k]!)), t: grown(to.t) }, to = rigid(to.m) ? to : null;
      (W = by(W)), (N = by(N));
    } else if (s.type === 'stretch' && (s.params as { axis?: string }).axis === 'x') {
      // A stretch leaves the nose where it is and moves the tail: turned about, that is the other end.
      const by = Number((s.params as { amount?: number }).amount) || 0;
      if (to && to.m[0]![0]! < -0.99) to = { m: to.m, t: [to.t[0] + by, to.t[1], to.t[2]] };
      if (W.box) W = { ...W, box: { min: W.box.min, max: [W.box.max[0] + by, W.box.max[1], W.box.max[2]] } };
    } else if (s.type === 'slice' && (s.params as object as SliceParams).keep === 'both' && to) {
      // The same with a car cut in two: the piece above the cut moves away.
      const p = s.params as object as SliceParams, k = 'xyz'.indexOf(p.axis);
      if (to.m[k]?.[k]! < -0.99) to = { m: to.m, t: to.t.map((v, i) => (i === k ? v + (p.gap ?? 10) : v)) as Vec3 };
    }
  }
  out.push(here());
  return out;
}
/** How the car goes from the way these steps lay it to the way those do. Null: no single turn does it. */
export const turnBetween = (file: FileBox, was: readonly Step[], now: readonly Step[]): Turn | null => { const p = places(file, was, now, false).at(-1)!; return p && { m: p.m, t: p.t }; };

const fine = (v: number) => Math.round(v * 1e4) / 1e4 || 0;
const fine3 = (p: Vec3) => p.map(fine) as Vec3;
const ACROSS: Matrix3 = [[1, 0, 0], [0, -1, 0], [0, 0, 1]];
const deg = (r: number) => fine((r * 180) / Math.PI), rad = (d: number) => (d * Math.PI) / 180;

const at = (turn: Turn) => (p: ArrayLike<number>): Vec3 => { const q = apply(turn.m, p); return fine3([q[0] + turn.t[0], q[1] + turn.t[1], q[2] + turn.t[2]]); };
const spots = <T extends { at: ArrayLike<number> }>(list: readonly T[] | undefined, turn: Turn): T[] => (list ?? []).map((s) => ({ ...s, at: at(turn)(s.at) }));
const facing = <T extends { at: ArrayLike<number>; normal: ArrayLike<number> }>(list: readonly T[] | undefined, turn: Turn): T[] => spots(list, turn).map((s) => ({ ...s, normal: fine3(apply(turn.m, s.normal)) }));

// What is not a spot on the body but a height, a place along the car or a straight cut goes by the car's own
// lines: its length, its width, up. After a turn each of those is one of them again. After a fine angle too: the
// car was put straight under them, so they stay straight, at their place in the middle of the car.
interface Lines {
  /** The line that each of length, width and up became, and whether it runs the other way. */
  to: Vec3;
  back: [boolean, boolean, boolean];
}
function lines({ m }: Turn): Lines | null {
  const to = [0, 1, 2].map((k) => [0, 1, 2].findIndex((i) => Math.abs(m[i]![k]!) > 0.98));
  return to.includes(-1) ? null : { to: to as Vec3, back: to.map((i, k) => m[i]![k]! < 0) as Lines['back'] };
}
/** On its wheels as before: what goes by its height, or stands up, can go along. */
const upright = (turn: Turn) => { const l = lines(turn); return !!l && l.to[2] === 2 && !l.back[2]; };
/** Its length lies along as before, whichever end is the front. */
const lengthwise = (turn: Turn) => lines(turn)?.to[0] === 0;
/** The line down its middle is the same one, so left and right are still a pair. */
const paired = (turn: Turn) => Math.abs(turn.m[1]![1]!) > 0.98;
const flipped = (turn: Turn, k: 0 | 1) => turn.m[k]![k]! < 0;
/** One place along a line of the car (0 length, 1 width, 2 up), in the middle of it otherwise. */
const along = (turn: Place, k: number) => (v: number): number => {
  const p = [0, 1, 2].map((i) => (i === k ? v : (turn.box.min[i]! + turn.box.max[i]!) / 2));
  return at(turn)(p)[lines(turn)!.to[k]!]!;
};
// The turn of a shape or a part: round Z, then Y, then X (as placePart turns it). On a mirrored car the shape itself is its own mirror image from side to side, before it is turned: the ready shapes
// look the same then, a part from a file is swapped (PartPlace.mirror).
function angles(turn: Turn, rx: number, ry: number, rz: number): Vec3 {
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(rad(rx)), Math.sin(rad(rx)), Math.cos(rad(ry)), Math.sin(rad(ry)), Math.cos(rad(rz)), Math.sin(rad(rz))] as [number, number, number, number, number, number];
  let m = mul(turn.m, mul([[1, 0, 0], [0, cx, -sx], [0, sx, cx]], mul([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]], [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])));
  if (det(turn.m) < 0) m = mul(m, ACROSS);
  const s = Math.max(-1, Math.min(1, m[0]![2]!));
  // (Straight up or down, a turn round Z and one round X are the same.)
  if (Math.abs(s) > 1 - 1e-9) return [0, deg(Math.asin(s)), deg(Math.atan2(m[1]![0]!, m[1]![1]!))];
  return [deg(Math.atan2(-m[1]![2]!, m[2]![2]!)), deg(Math.asin(s)), deg(Math.atan2(-m[0]![1]!, m[0]![0]!))];
}
const VIEW: Record<LineView, [number, number, number]> = { side: [0, 2, 1], top: [0, 1, 2], front: [1, 2, 0] };
// A line drawn in a view, `depth` into it: on the turned car another view may show it. off: how far a point of it
// comes from where it was on the car, as a view is always straight.
function drawn(view: LineView, points: readonly number[][], depth: number, turn: Turn): { view: LineView; points: number[][]; depth: number; off: number } | null {
  const l = lines(turn), [a, b, d] = VIEW[view];
  if (!l) return null;
  const now = (Object.keys(VIEW) as LineView[]).find((v) => VIEW[v][2] === l.to[d])!, [a2, b2, d2] = VIEW[now];
  const all = (points.length ? points : [[0, 0]]).map((p) => { const q = [0, 0, 0]; (q[a] = p[0]!), (q[b] = p[1]!), (q[d] = depth); return at(turn)(q); });
  const deep = fine(all.reduce((s, q) => s + q[d2]!, 0) / all.length);
  return { view: now, points: points.map((_, i) => [all[i]![a2]!, all[i]![b2]!]), depth: deep, off: Math.max(...all.map((q) => Math.abs(q[d2]! - deep))) };
}
/** Glue tabs keep their places as they were given, on the car as it lay then, with how it was turned since (engine/src/cuts.cpp, Lay). */
function gluedOn<T extends { tabs?: unknown; turned?: Matrix3 }>(glue: T, turn: Turn): T {
  const { turned: was, ...rest } = glue, m = mul(turn.m, was ?? SAME).map((r) => r.map((v) => Math.round(v * 1e6) / 1e6 || 0)) as Matrix3;
  return { ...rest, ...(turnedOver({ m, t: turn.t }) ? { turned: m } : {}) } as T;
}
/** Of things that are kept as x, width and top: an arch of the car. */
const arch = <T extends { x: number; top: number }>(a: T, turn: Place): T => ({ ...a, x: along(turn, 0)(a.x), top: along(turn, 2)(a.top) });

/**
 * What a step was given, on the turned car. Null: it cannot be turned that way, so it stays as it is and is named.
 * doubt: it went along, but this of it may not fit (true: the step as a whole).
 */
type Turner = (params: never, turn: Place) => { params: object; doubt?: string | boolean } | null;
/** An area that was picked, and parts and openings by the places on them. */
const placed = <T extends object>(p: T, turn: Place): T => turnedPlacesOf(p, at(turn), turn.m, paired(turn));
const TURNERS: Record<string, Turner> = {
  tape: (p: { spots?: { at: Vec3; r: number }[] }, turn) => ({ params: { ...p, spots: spots(p.spots, turn) } }),
  smooth: (p: { strokes?: { at: Vec3 }[]; marks?: AreaMark[] }, turn) => ({ params: { ...placed(p, turn), ...(p.strokes ? { strokes: spots(p.strokes, turn) } : {}) } }),
  // (Those of an older project have triangles and openings by number, which turn with the car. The engine says itself when they are not the same ones any more.)
  delete: (p: object, turn) => ({ params: placed(p, turn) }),
  fill: (p: object, turn) => ({ params: placed(p, turn) }),
  panellines: (p: object, turn) => ({ params: placed(p, turn) }),
  round: (p: { strokes?: { at: Vec3 }[] }, turn) => ({ params: { ...p, strokes: spots(p.strokes, turn) } }),
  hammer: (p: HammerOptions, turn) => ({ params: { ...p, blows: spots(p.blows, turn).map((b) => (b.move ? { ...b, move: fine3(apply(turn.m, b.move)) } : b)), dollies: spots(p.dollies, turn) }, doubt: !paired(turn) && p.blows?.some((b) => b.mirror) }),
  raise: (p: { area?: number[]; marks?: AreaMark[] }, turn) => {
    if (!p.area) return { params: p };
    const area: number[] = [], order = det(turn.m) < 0 ? [0, 6, 3] : [0, 3, 6];
    for (let i = 0; i + 9 <= p.area.length; i += 9) for (const k of order) area.push(...at(turn)(p.area.slice(i + k, i + k + 3)));
    const { marks, ...rest } = p, drawn = marks && turnedMarks(marks, at(turn), turn.m, paired(turn));
    return { params: { ...rest, area, ...(drawn ? { marks: drawn } : {}) } };
  },
  // The painted spots of the wall. (The height of Master Hollow's lower edge is one on a car that stands. Which openings it may take is
  // kept by their names, and those go by front and back, left and right.)
  hollow: (p: { strokes?: { at: Vec3 }[]; edgeAt?: number | null; openings?: object; archesOff?: string[]; archesOn?: string[] }, turn) => ({
    params: { ...p, ...(p.strokes ? { strokes: spots(p.strokes, turn) } : {}), ...(typeof p.edgeAt === 'number' && upright(turn) ? { edgeAt: along(turn, 2)(p.edgeAt) } : {}) },
    doubt: (typeof p.edgeAt === 'number' && !upright(turn)) || (turnedOver(turn) && (Object.keys(p.openings ?? {}).length > 0 || !!p.archesOff?.length || !!p.archesOn?.length)),
  }),
  unpost: (p: { spots?: { at: Vec3; normal: Vec3 }[] }, turn) => ({ params: { ...p, spots: facing(p.spots, turn) } }),
  cutoff: (p: CutoffParams, turn) => ({ params: { ...p, cuts: facing(p.cuts, turn).map((c) => (c.up ? { ...c, up: fine3(apply(turn.m, c.up)) } : c)), ...(p.split?.glue ? { split: { ...p.split, glue: gluedOn(p.split.glue, turn) } } : {}) }, doubt: p.mirror && !paired(turn) }),
  // (Letters stay readable on a mirrored car: only their place and their slope are mirrored.)
  text: (p: { texts?: TextPlacement[] }, turn) => ({ params: { ...p, texts: facing(p.texts, turn).map((t) => ({ ...t, up: fine3(apply(turn.m, t.up ?? [0, 0, 1])), angle: det(turn.m) < 0 ? -(t.angle ?? 0) || 0 : (t.angle ?? 0) })) } }),
  stamp: (p: StampParams, turn) => {
    // (Which way is up on it goes by how the panel lies, so its angle is found again.)
    const frame = (s: StampParams) => textFrame(stampItems({ ...s, pair: false })[0]!), up = apply(turn.m, frame(p).v), [moved] = facing([p], turn), f = frame({ ...moved!, angle: 0 });
    const on = (v: Vec3) => up[0] * v[0] + up[1] * v[1] + up[2] * v[2];
    let angle = deg(Math.atan2(-on(f.u), on(f.v)));
    // (A duct has its mouth at one end.)
    if (det(turn.m) < 0 && p.kind === 'duct') angle += angle > 0 ? -180 : 180;
    return { params: { ...moved!, angle }, doubt: p.pair && !paired(turn) };
  },
  addshape: (p: ShapeParams, turn) => ({ params: { ...p, at: at(turn)(p.at), turn: angles(turn, ...((p.turn ?? [0, 0, 0]) as Vec3)) }, doubt: p.pair && !paired(turn) }),
  addpart: (p: AddPartParams, turn) => {
    const { mirror, ...place } = p.place ?? {}, { x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0 } = place, q = at(turn)([x, y, z]), r = angles(turn, rx, ry, rz);
    return { params: { ...p, place: { ...place, ...(det(turn.m) < 0 !== !!mirror ? { mirror: true } : {}), x: q[0], y: q[1], z: q[2], rx: r[0], ry: r[1], rz: r[2] } }, doubt: p.place?.pair && !paired(turn) };
  },
  tube: (p: TubeParams, turn) => {
    const l = drawn(p.view, p.points, p.depth, turn);
    return l && { params: { ...p, view: l.view, points: l.points, depth: l.depth }, doubt: l.off > 0.1 || (p.pair && !paired(turn)) };
  },
  linecut: (p: LineCutParams, turn) => {
    const l = drawn(p.view, p.points, 0, turn);
    if (!l) return null;
    const { view, points } = l, params = { ...p, view, points }, doubt = p.mirror && !paired(turn);
    if (p.closed || p.points.length < 2) return { params, doubt };
    // An open line takes away what lies up the screen of it, unless it is swapped: that has to be the same side of the car.
    const side = (v: LineView, l: readonly number[][]): Vec3 => {
      const a = l[0]!, b = l[l.length - 1]!, s = [a[1]! - b[1]!, b[0]! - a[0]!] as [number, number], way = s[1] < 0 || (s[1] === 0 && s[0] < 0) ? -1 : 1, q: Vec3 = [0, 0, 0];
      (q[VIEW[v][0]] = s[0] * way), (q[VIEW[v][1]] = s[1] * way);
      return q;
    };
    const was = apply(turn.m, side(p.view, p.points)), is = side(view, points);
    return { params: { ...params, flip: was[0] * is[0] + was[1] * is[1] + was[2] * is[2] < 0 ? !p.flip : p.flip }, doubt };
  },
  slice: (p: SliceParams, turn) => {
    const l = lines(turn), k = 'xyz'.indexOf(p.axis), i = 'xyz'.indexOf(p.lean ?? ' ');
    if (!l || k < 0) return null;
    const q = [0, 1, 2].map((n) => (n === k ? p.at : n === i ? (p.pivot ?? 0) : (turn.box.min[n]! + turn.box.max[n]!) / 2)), to = at(turn)(q), k2 = l.to[k]!, back = l.back[k]!;
    const other = { below: 'above', above: 'below' } as Record<string, string>, swap = (s: string) => (back ? (other[s] ?? s) : s);
    const params: SliceParams = { ...p, axis: 'xyz'[k2]!, at: to[k2]!, keep: swap(p.keep) };
    if (i >= 0) {
      const i2 = l.to[i]!, a = rad(p.tilt ?? 0), n: Vec3 = [0, 0, 0];
      (n[k] = Math.cos(a)), (n[i] = -Math.sin(a));
      const m = apply(turn.m, n), s = back ? -1 : 1;
      Object.assign(params, { lean: 'xyz'[i2]!, ...(p.pivot == null ? {} : { pivot: to[i2]! }), ...(p.tilt ? { pivot: to[i2]!, tilt: deg(Math.atan2(-s * m[i2]!, s * m[k2]!)) } : {}) });
      if (Math.abs(params.tilt ?? 0) > 80) return null;
    }
    if (p.glue) params.glue = { ...gluedOn(p.glue, turn), ...(p.glue.on ? { on: swap(p.glue.on) } : back ? { on: 'above' } : {}) };
    return { params };
  },
  // The underside opened: a height above the ground, or one at each end.
  floor: (p: FloorParams, turn) => {
    if (!upright(turn)) return null;
    const z = along(turn, 2), raked = typeof p.atRear === 'number', about = lengthwise(turn) && flipped(turn, 0);
    return { params: { ...p, at: z(raked && about ? p.atRear! : p.at), ...(raked ? { atRear: z(about ? p.at : p.atRear!) } : {}), ...(typeof p.openTo === 'number' ? { openTo: z(p.openTo) } : {}) }, doubt: raked && !lengthwise(turn) };
  },
  // The line down the middle turns with the car exactly: it is the car's own.
  symmetrize: (p: SymmetrizeParams, turn) => {
    const a = rad(p.turn ?? 0), f = rad(p.tilt ?? 0), n = apply(turn.m, [-Math.sin(a), Math.cos(a) * Math.cos(f), Math.cos(a) * Math.sin(f)]), back = n[1] < 0, [nx, ny, nz] = (back ? n.map((v) => -v) : n) as Vec3;
    const now = { turn: deg(-Math.asin(Math.max(-1, Math.min(1, nx)))), tilt: deg(Math.atan2(nz, ny)) };
    if (Math.abs(now.turn) > 20 || Math.abs(now.tilt) > 20) return null;
    const { min, max } = turn.box, mid = (k: number) => (min[k]! + max[k]!) / 2, m = at(turn)([mid(0), mid(1), mid(2)]), q = at(turn)([mid(0), p.at ?? 0, mid(2)]);
    const { turn: _, tilt: _2, ...rest } = p;
    return { params: { ...rest, keep: back ? (p.keep === 'left' ? 'right' : p.keep === 'right' ? 'left' : p.keep) : p.keep, at: fine(q[1] + (nx * (q[0] - m[0]) + nz * (q[2] - m[2])) / ny), ...(now.turn || now.tilt ? now : {}) } };
  },
  solid: (p: SolidParams, turn) => (typeof p.bottom !== 'number' ? { params: p } : upright(turn) ? { params: { ...p, bottom: along(turn, 2)(p.bottom) } } : null),
  stretch: (p: StretchParams, turn) => {
    if (p.axis === 'x') {
      if (!lengthwise(turn)) return null;
      const x = along(turn, 0), about = flipped(turn, 0), zone = p.zone?.map(x) as [number, number] | undefined;
      return { params: { ...p, from: x(about ? p.to : p.from), to: x(about ? p.from : p.to), ...(zone ? { zone: about ? [zone[1], zone[0]] : zone } : {}) } };
    }
    if (!paired(turn)) return null;
    if (p.widen !== 'wings') return { params: p };
    return upright(turn) ? { params: { ...p, arches: (p.arches ?? []).map((a) => arch(a, turn)) } } : null;
  },
  bodyshape: (p: BodyShapeParams & BendParams, turn) => {
    const go = at(turn), bent = { ...p, ...(p.handles ? { handles: p.handles.map((h) => ({ ...h, from: go(h.from), to: go(h.to) })) } : {}), ...(p.pins ? { pins: p.pins.map(go) } : {}) };
    const sized = !!(p.front || p.rear || p.height);
    if (!lengthwise(turn)) return sized ? null : { params: bent };
    if (p.height && !upright(turn)) return null;
    const x = along(turn, 0), about = flipped(turn, 0);
    return { params: { ...bent, from: x(about ? p.to : p.from), to: x(about ? p.from : p.to), ...(about ? { front: p.rear, rear: p.front } : {}), ...(upright(turn) ? { base: along(turn, 2)(p.base) } : {}) } };
  },
  chop: (p: ChopParams, turn) => {
    if (!upright(turn) || !lengthwise(turn)) return null;
    const x = along(turn, 0), z = along(turn, 2), params = { ...p, belt: z(p.belt), top: z(p.top), pivot: x(p.pivot) };
    if (!flipped(turn, 0)) return { params };
    // The nose is the other end now. The body has to lean the same way still, about the same axle.
    const arm = Math.max(1, p.pivot - turn.box.min[0]), arm2 = Math.max(1, params.pivot - x(turn.box.max[0])), rake = fine((-Math.max(-1, Math.min(1, p.rake / arm))) * arm2);
    if (Math.abs(rake) > 20) return null;
    return { params: { ...params, front: p.rear, rear: p.front, rake, ...(p.lean === undefined ? {} : { lean: -p.lean || 0 }) }, doubt: !!p.rake && turn.cut };
  },
  // Arches cut right across the car, round a tyre.
  arches: (p: { cuts?: ArchCut[]; which?: string[] }, turn) => {
    if (!lengthwise(turn) || !paired(turn)) return null;
    const mid = (turn.box.min[1] + turn.box.max[1]) / 2;
    return { params: { ...p, cuts: (p.cuts ?? []).map((c) => { const q = at(turn)([c.x, mid, c.z]); return { ...c, x: q[0], z: q[2] }; }), ...(p.which && flipped(turn, 0) ? { which: p.which.map(otherEnd) } : {}) } };
  },
  guidecut: (p: GuideCutParams, turn) => {
    if (!upright(turn)) return null;
    const q = at(turn)([p.x, p.y ?? 0, p.top]);
    return { params: { ...p, x: q[0], y: q[1], top: q[2] } };
  },
  // Room for a chassis that is not there any more: it goes along with the inside it was taken from.
  makeroom: (p: MakeRoomParams, turn) => {
    const about = flipped(turn, 0);
    if (!upright(turn) || !lengthwise(turn) || about !== flipped(turn, 1)) return null;
    const go = at(turn), x = along(turn, 0), on = <T extends { x: number; y: number }>(s: T, z = 0): T => ({ ...s, x: go([s.x, s.y, z])[0], y: go([s.x, s.y, z])[1] });
    return { params: {
      ...p, tyres: p.tyres.map((t) => ({ ...on(t), z: along(turn, 2)(t.z) })), guide: { ...on(p.guide), top: along(turn, 2)(p.guide.top) },
      ...(p.deck ? { deck: { ...p.deck, x0: x(about ? p.deck.x1 : p.deck.x0), x1: x(about ? p.deck.x0 : p.deck.x1), top: along(turn, 2)(p.deck.top) } } : {}),
      ...(p.file ? { file: { ...p.file, at: go(p.file.at), flip: about !== !!p.file.flip } } : {}),
      ...(p.spots ? { spots: p.spots.map((s) => on(s)) } : {}), ...(p.tabs ? { tabs: p.tabs.map((t) => ({ ...t, x: x(t.x), side: about ? -t.side : t.side })) } : {}),
    } };
  },
  // New arches on the model's own. (The tyre they clear is the chassis's: that one does not turn.)
  archflare: (p: { arches?: { name?: string; x: number; top: number; out?: number; outLeft?: number; cover?: number; slide?: number; tyreX?: number; tyreZ?: number; tyreR?: number }[] }, turn) => {
    if (!upright(turn) || !lengthwise(turn)) return null;
    const about = flipped(turn, 0), over = flipped(turn, 1);
    return {
      params: { ...p, arches: (p.arches ?? []).map((a) => ({
        ...arch(a, turn), ...(about && a.name ? { name: otherEnd(a.name) } : {}), ...(over && a.outLeft != null ? { out: a.outLeft, outLeft: a.out } : {}), ...(about && a.slide ? { slide: -a.slide } : {}),
        ...(a.tyreX != null ? { tyreX: along(turn, 0)(a.tyreX) } : {}), ...(a.tyreZ != null ? { tyreZ: along(turn, 2)(a.tyreZ) } : {}),
      })) },
      doubt: turn.chassis && about && p.arches?.some((a) => a.cover != null || a.tyreR != null),
    };
  },
  unaxle: (p: { arches?: { x: number; width: number; top: number }[] }, turn) => (upright(turn) && lengthwise(turn) ? { params: { ...p, arches: (p.arches ?? []).map((a) => arch(a, turn)) } } : null),
  // (The driver keeps his place, but looks to the front of the car as it is now.)
  interior: (p: InteriorParams, turn) => {
    if (!upright(turn) || !lengthwise(turn)) return null;
    const x = along(turn, 0), about = flipped(turn, 0), side = p.side && flipped(turn, 1) ? ({ left: 'right', right: 'left', centre: 'centre' } as const)[p.side] : p.side;
    return { params: { ...p, x0: x(about ? p.x1 : p.x0), x1: x(about ? p.x0 : p.x1), z: along(turn, 2)(p.z), ...(side ? { side } : {}), ...(about && p.seat != null ? { seat: fine(1 - p.seat) } : {}) }, doubt: about && !!(p.driver || p.wheel) };
  },
  posts: (p: PostsParams, turn) => (upright(turn) ? { params: { ...p, posts: (p.posts ?? []).map((s) => { const q = at(turn)([s.x, s.y, s.base ?? p.base ?? 0]); return { ...s, x: q[0], y: q[1] }; }) } } : null),
  mounts: (p: MountsParams, turn) => (upright(turn) && lengthwise(turn) ? { params: { ...p, tabs: (p.tabs ?? []).map((s) => ({ ...s, x: along(turn, 0)(s.x), side: flipped(turn, 1) ? -s.side : s.side })) } } : null),
  // Windows and lamps that know the body they were laid on (on) go along by themselves. Those of an older project do not.
  windows: (p: { windows?: CarWindow[]; on?: string }, turn) => {
    if (p.on) return { params: p };
    const swap = det(turn.m) < 0, go = at(turn), run = <T>(l: T[] | undefined, each: (v: T) => T = (v) => v) => (l ? (swap ? [l[0]!, ...l.slice(1).reverse()] : [...l]).map(each) : undefined), way = (v: Vec3) => fine3(apply(turn.m, v));
    const line = <T extends { points: Vec3[]; corners?: boolean[]; rounds?: number[]; normal: Vec3 }>(w: T): T => ({ ...w, points: run(w.points, go)!, ...(w.corners ? { corners: run(w.corners) } : {}), ...(w.rounds ? { rounds: run(w.rounds) } : {}), normal: way(w.normal) });
    return { params: { ...p, windows: (p.windows ?? []).map((w) => ({ ...line(w), ...(w.normals ? { normals: run(w.normals, way) } : {}), ...(w.was ? { was: line(w.was) } : {}) })) }, doubt: !paired(turn) && p.windows?.some((w) => w.mirror) };
  },
  lamps: (p: { lamps?: StepLamp[]; on?: string }, turn) => {
    if (p.on) return { params: p };
    const swap = det(turn.m) < 0;
    return { params: { ...p, lamps: (p.lamps ?? []).map((l) => ({ ...l, normal: fine3(apply(turn.m, l.normal)), ...(l.at ? { at: at(turn)(l.at) } : {}), ...(l.points ? { points: (swap ? [l.points[0]!, ...l.points.slice(1).reverse()] : l.points).map(at(turn)) } : {}) })) } };
  },
};
const otherEnd = (n: string) => ({ front: 'rear', rear: 'front' })[n] ?? n;
/** Steps with no place of their own: the whole body, or sizes. */
const NO_PLACE = new Set(['orient', 'scale', 'repair', 'rebuild', 'printable', 'reduce', 'scansmooth', 'thicken']);
/** What is made for the chassis stays with it, when there is one: that does not turn with the body. */
const HOLDS = new Set(['posts', 'mounts', 'arches', 'guidecut', 'makeroom']);
/** What happens to a step of this kind when the car is turned. Null: Anvil does not know, and names it. */
export const howItTurns = (type: string): 'turns' | 'none' | null => (Object.hasOwn(TURNERS, type) ? 'turns' : NO_PLACE.has(type) ? 'none' : null);

export interface TurnedCar {
  steps: Step[];
  /** What may not fit any more, and what stayed with the chassis, by the names the user knows. */
  doubt: string[];
  held: string[];
  /** How the car itself moved, before anything is cut in it (the windows and lamps lie on that body). Null: no single turn does it. */
  turn: Turn | null;
}
/**
 * The steps on the turned car: every place that was put on the body goes along. was, now: the steps before, and with
 * Orient changed. first: the first of the steps that cut the body, for `turn`.
 */
export function turnCar(file: FileBox, was: readonly Step[], now: readonly Step[], chassis: boolean, cutting: ReadonlySet<string> = new Set()): TurnedCar {
  const at = places(file, was, now, chassis), doubt = new Set<string>(), held = new Set<string>(), first = now.findIndex((s) => s.enabled && cutting.has(s.type)), body = at[first < 0 ? now.length : first]!;
  const steps = now.map((s, i) => {
    const turn = at[i]!, name = STEP_NAMES[s.type] ?? s.type, how = howItTurns(s.type);
    if (how === 'none' || (turn && still(turn))) return s;
    if (chassis && HOLDS.has(s.type)) return s.enabled && (!turn || turnedOver(turn)) && held.add(name), s;
    if (chassis && s.type === 'hollow' && s.enabled && (s.params as { chassis?: unknown }).chassis && (!turn || turnedOver(turn))) held.add("Hollow's wheel arches");
    const r = turn && how ? TURNERS[s.type]!(s.params as never, turn) : null;
    if (s.enabled && (!r || r.doubt)) doubt.add(typeof r?.doubt === 'string' ? r.doubt : name);
    return r ? { ...s, params: r.params as Step['params'] } : s;
  });
  return { steps, doubt: [...doubt], held: [...held], turn: body && { m: body.m, t: body.t } };
}
/** Windows or lamps that were made on the body as it lay before, on the turned one. mark: the new body's (WindowsParams.on). */
export const turnedStep = (s: Step, turn: Turn, mark: string): Step => {
  const place: Place = { ...turn, box: { min: [0, 0, 0], max: [0, 0, 0] }, cut: false, chassis: false };
  return { ...s, params: { ...(TURNERS[s.type]!({ ...s.params, on: undefined } as never, place)!.params as Step['params']), on: mark } };
};
/** What to tell the user after a turn; '' when everything went along. */
export function turnWords({ doubt, held }: Pick<TurnedCar, 'doubt' | 'held'>): string {
  const list = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0]!), they = (l: string[]) => l.length > 1 || /s$/.test(l[0]!);
  return !doubt.length && !held.length ? '' : ['The car turned.', held.length && `${list(held)} stayed with the chassis: check that they still fit.`, doubt.length && `Check ${list(doubt)} in Steps: ${they(doubt) ? 'they' : 'it'} may not fit any more.`].filter(Boolean).join(' ');
}

/** The same for outlines and spots of windows and lamps that were chosen, but not made yet: as the engine's "carry" answers it. */
export function turnedPlaces(what: { outlines: readonly LaidOutline[]; spots: readonly LaidSpot[] }, turn: Turn): Carried {
  const mirrored = det(turn.m) < 0, m = mirrored ? mul(turn.m, ACROSS) : turn.m, own = { m, t: turn.t };
  const lay = (o: LaidOutline) => { const s: Outline = mirrored ? mirrorOutline(o) : o; return { points: s.points.map((p) => at(own)(p)), rounds: [...s.rounds], normal: fine3(apply(m, s.normal)) }; };
  const back = turn.m[0]![0]!, right = turn.m[1]![1]!;
  return {
    outlines: what.outlines.map((o) => ({ ...lay(o), off: 0, edge: 0, how: 'moved', sure: true, why: '' })),
    spots: what.spots.map((s) => ({ at: at(turn)(s.at), normal: fine3(apply(turn.m, s.normal)), off: 0, size: 1, sure: true })),
    turned: { about: back < -0.7, crossed: right < -0.7, aside: Math.abs(back) <= 0.7 || Math.abs(right) <= 0.7 },
  };
}
