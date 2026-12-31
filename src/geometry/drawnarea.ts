// What the user picked on the car, as a step keeps it: the places of the brush, the lines he drew
// round something, and triangles in space. Never triangle numbers: an earlier step may change every
// triangle, and the step still finds its area. The engine lays it on the body and cuts the surface
// along the line, the same on both sides with Mirror on (engine/src/drawnarea.cpp).
//
// Parts and openings are named by places on them, for the same reason (partPlaces, openingPlaces).

import type { Matrix3 } from './engine.ts';
import type { Opening } from './repair.ts';
import type { Mesh, Vec3 } from './types.ts';

/** One stroke of the brush, one line drawn round something, or some triangles. */
export interface AreaMark {
  /** The brush: its middle, place after place on the body, three numbers each; and how wide it was (its radius). */
  at?: number[];
  r?: number;
  /** The lasso, the box, the square: corners on a plane before the user, three numbers each. */
  line?: number[];
  /** Triangles, nine numbers each: One panel, single triangles, Grow, Shrink. */
  area?: number[];
  /** With area: everything but these. */
  rest?: boolean;
  /** Which way the user looked, and his eye, when things further off looked smaller. */
  view?: number[];
  eye?: number[];
  /** Taken away from the area, not added. */
  off?: boolean;
  /** On the other side of the car too (Mirror was on). */
  both?: boolean;
  /** Also what he could not see ("Only surfaces facing me" was off). */
  through?: boolean;
  /** Not the outer skin (Protect the outside was on). */
  inside?: boolean;
  /** Only what lies over this plane, as the view was cut open: its direction and its distance. */
  clip?: number[];
}

const near = (v: readonly number[]) => v.map((x) => Math.round(x * 1000) / 1000);
/** The most places and corners one step keeps: more than a hand draws in a minute. */
const MOST = 4000, MOST_CUT = 20000;

/** An entry of DrawnArea: what was drawn, or triangles of the body that is shown. */
type Entry = { mark: AreaMark; faces?: undefined } | { mark?: undefined; faces: readonly number[]; off: boolean };

/**
 * What was drawn for the area so far. It goes along with the triangles that are red: once
 * those were changed another way, it does not say it any more, and marks() is null.
 */
export class DrawnArea {
  private list: Entry[] = [];
  private stroke: object | null = null;
  private count = 0;
  private whole = true;

  /**
   * After a change of the red triangles. was, now: how many there were and are. mark: what was drawn (null: it was
   * done another way, and faces are the triangles). stroke: the drag it belongs to; the brush places of one drag are one stroke.
   */
  add(mode: string, mark: AreaMark | null, was: number, now: number, stroke: object | null = null, faces: readonly number[] | null = null) {
    const same = stroke !== null && stroke === this.stroke;
    if (!same) {
      if (mode === 'replace' || !was) (this.list = []), (this.whole = true);
      else if (was !== this.count) this.whole = false;
    }
    this.stroke = stroke;
    this.count = now;
    if (!mark) {
      if (!now) (this.list = []), (this.whole = true);
      else if (faces) this.list.push({ faces, off: mode === 'remove' });
      else this.whole = false;
      return;
    }
    const last = this.list.at(-1)?.mark;
    if (same && last?.at && mark.at && last.r === mark.r) {
      for (let i = 0; i + 2 < mark.at.length; i += 3) {
        const n = last.at.length, d = Math.hypot(...[0, 1, 2].map((k) => mark.at![i + k]! - last.at![n - 3 + k]!));
        if (d >= 0.1 * mark.r!) last.at.push(...near(mark.at.slice(i, i + 3)));
      }
      return;
    }
    const fine = (v: readonly number[]) => v.map((x) => Math.round(x * 1e6) / 1e6);
    this.list.push({ mark: { ...mark, ...(mark.at ? { at: near(mark.at) } : {}), ...(mark.line ? { line: near(mark.line) } : {}), ...(mark.eye ? { eye: near(mark.eye) } : {}), ...(mark.view ? { view: fine(mark.view) } : {}), ...(mark.clip ? { clip: fine(mark.clip) } : {}) } });
  }

  /**
   * After Grow and Shrink: the red triangles, and nothing of the lines before. A line and one ring of triangles more would
   * leave the tips of the triangles that the line ran through.
   */
  only(picked: ArrayLike<number>, now: number) {
    const faces: number[] = [];
    for (let f = 0; f < picked.length; f++) if (picked[f]) faces.push(f);
    (this.list = now ? [{ faces, off: false }] : []), (this.stroke = null), (this.count = now), (this.whole = true);
  }

  private size() {
    return this.list.reduce((n, { mark: m }) => n + (m?.at ?? m?.line ?? []).length / 3, 0);
  }

  /** For Raise or sink: what was drawn, when it says all there is to say about `now` red triangles. */
  marks(now: number): AreaMark[] | null {
    const all = this.list.map((e) => e.mark), plain = (m: AreaMark | undefined): m is AreaMark => !!m && !m.through && !m.inside && !m.clip;
    return this.whole && now === this.count && all.every(plain) && all.some((m) => !m.off) && this.size() <= MOST ? structuredClone(all) : null;
  }

  /** For all other tools: the whole area, in the order it was made. picked: the triangles of mesh that are red. */
  all(now: number, picked: ArrayLike<number>, mesh: Pick<Mesh, 'positions' | 'indices'>): AreaMark[] {
    // (Triangles alone: below, as those are fewer when it is most of the car.)
    if (this.whole && now === this.count && !(this.list.length === 1 && this.list[0]!.faces) && this.list.some((e) => !(e.mark ?? e).off) && this.size() <= MOST_CUT)
      return this.list.map((e) => (e.mark ? structuredClone(e.mark) : { area: trianglesOf(mesh, e.faces!), ...((e as { off: boolean }).off ? { off: true } : {}) }));
    const rest = now > picked.length / 2, faces: number[] = [];
    for (let f = 0; f < picked.length; f++) if (!picked[f] === rest) faces.push(f);
    // (All of it: everything but one triangle that is nowhere would be no area.)
    if (rest && !faces.length) return [{ area: trianglesOf(mesh, Array.from({ length: picked.length }, (_, f) => f)) }];
    return [{ area: trianglesOf(mesh, faces), ...(rest ? { rest: true } : {}) }];
  }
}

/** Triangles in space: nine numbers each. */
export function trianglesOf({ positions: P, indices: T }: Pick<Mesh, 'positions' | 'indices'>, faces: readonly number[]): number[] {
  const out = new Array<number>(faces.length * 9);
  let n = 0;
  for (const f of faces) for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) out[n++] = Math.round(P[T[f * 3 + k]! * 3 + c]! * 1e4) / 1e4;
  return out;
}

/** Of a damaged project what was drawn may be anything: then it says nothing (the engine tells the user, or in a raise the triangles count). */
const sound = (marks: unknown): marks is readonly AreaMark[] => {
  const places = (v: unknown, least = 1) => Array.isArray(v) && v.length >= least * 3 && v.length % 3 === 0 && v.every(Number.isFinite), maybe = (v: unknown) => v === undefined || places(v);
  const clip = (v: unknown) => v === undefined || (Array.isArray(v) && v.length === 4 && v.every(Number.isFinite));
  return Array.isArray(marks) && marks.every((m) => m && (m.area ? places(m.area, 3) : places(m.view) && (m.at ? places(m.at) && m.r > 0 : places(m.line, 3)) && maybe(m.line) && maybe(m.eye) && clip(m.clip)));
};

/** The marks on a car made larger or smaller. */
export function scaledMarks(marks: readonly AreaMark[], f: number): AreaMark[] | undefined {
  if (!sound(marks)) return undefined;
  const all = (v: readonly number[]) => v.map((x) => x * f);
  return marks.map((m) => ({ ...m, ...(m.at ? { at: all(m.at), r: m.r! * f } : {}), ...(m.line ? { line: all(m.line) } : {}), ...(m.area ? { area: all(m.area) } : {}), ...(m.eye ? { eye: all(m.eye) } : {}), ...(m.clip ? { clip: [...m.clip.slice(0, 3), m.clip[3]! * f] } : {}) }));
}

const across = (v: readonly number[]) => v.map((x, i) => (i % 3 === 1 ? -x || 0 : x));
/** Marks on both sides of the car as two: for when left and right are no longer a pair. */
const eachSide = (marks: readonly AreaMark[]): AreaMark[] =>
  marks.flatMap((m) => {
    if (!m.both) return [m];
    const { both: _, ...one } = m;
    return [one, { ...one, ...(m.at ? { at: across(m.at) } : {}), ...(m.line ? { line: across(m.line) } : {}), ...(m.eye ? { eye: across(m.eye) } : {}), ...(m.view ? { view: across(m.view) } : {}), ...(m.clip ? { clip: [...across(m.clip.slice(0, 3)), m.clip[3]!] } : {}) }];
  });

/**
 * The marks on a car that was turned: a point goes with `place`, a direction with m. paired: the other side is still
 * the other side; when it is not, a mark on both sides becomes one on each.
 */
export function turnedMarks(marks: readonly AreaMark[], place: (p: Vec3) => readonly number[], m: Matrix3, paired: boolean): AreaMark[] | undefined {
  if (!sound(marks)) return undefined;
  const all = (v: readonly number[]) => Array.from({ length: Math.floor(v.length / 3) }, (_, i) => place(v.slice(i * 3, i * 3 + 3) as Vec3)).flat();
  const way = (v: readonly number[]) => m.map((row) => row[0]! * v[0]! + row[1]! * v[1]! + row[2]! * v[2]!);
  const flips = m[0]![0]! * (m[1]![1]! * m[2]![2]! - m[1]![2]! * m[2]![1]!) - m[0]![1]! * (m[1]![0]! * m[2]![2]! - m[1]![2]! * m[2]![0]!) + m[0]![2]! * (m[1]![0]! * m[2]![1]! - m[1]![1]! * m[2]![0]!) < 0;
  // (On a car turned into its mirror image a triangle runs the other way round.)
  const area = (v: readonly number[]) => (flips ? v.flatMap((_, i) => (i % 9 ? [] : [...v.slice(i, i + 3), ...v.slice(i + 6, i + 9), ...v.slice(i + 3, i + 6)])) : v);
  return (paired ? marks : eachSide(marks)).map((k) => {
    const cut = k.clip && way(k.clip), on = k.clip && place(k.clip.slice(0, 3).map((x) => -x * k.clip![3]!) as Vec3);
    return { ...k, ...(k.at ? { at: all(k.at) } : {}), ...(k.line ? { line: all(k.line) } : {}), ...(k.area ? { area: all(area(k.area)) } : {}), ...(k.eye ? { eye: all(k.eye) } : {}), ...(k.view ? { view: way(k.view) } : {}), ...(cut ? { clip: [...cut, -(cut[0]! * on![0]! + cut[1]! * on![1]! + cut[2]! * on![2]!)] } : {}) };
  });
}

// ------------------------------------------------------------ what he could not see

/** Of the triangles that something hides, those that go along: small bits that hang on to what he saw round them, as the bonnet under a wiper. */
export function hiddenAlong({ positions: P, indices: T }: Pick<Mesh, 'positions' | 'indices'>, seen: readonly number[], hidden: readonly number[]): number[] {
  if (!hidden.length || !seen.length) return [];
  const size = (f: number) => {
    const [a, b, c] = [T[f * 3]! * 3, T[f * 3 + 1]! * 3, T[f * 3 + 2]! * 3] as [number, number, number];
    const u = [0, 1, 2].map((k) => P[b + k]! - P[a + k]!), v = [0, 1, 2].map((k) => P[c + k]! - P[a + k]!);
    return Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
  };
  const V = P.length / 3, up = hidden.map((_, i) => i), root = (i: number) => { while (up[i] !== i) i = up[i] = up[up[i]!]!; return i; };
  const at = new Map<number, number>(), held = new Set<number>();
  const sides = (f: number) => [0, 1, 2].map((k) => { const a = T[f * 3 + k]!, b = T[f * 3 + ((k + 1) % 3)]!; return a < b ? a * V + b : b * V + a; });
  hidden.forEach((f, i) => { for (const e of sides(f)) { const o = at.get(e); if (o === undefined) at.set(e, i); else up[root(i)] = root(o); } });
  let inside = 0;
  for (const f of seen) {
    inside += size(f);
    for (const e of sides(f)) { const o = at.get(e); if (o !== undefined) held.add(o); }
  }
  const whole = new Map<number, number>(), on = new Set([...held].map(root));
  hidden.forEach((f, i) => whole.set(root(i), (whole.get(root(i)) ?? 0) + size(f)));
  const most = Math.max(3, 0.3 * inside);
  return hidden.filter((_, i) => on.has(root(i)) && whole.get(root(i))! <= most);
}

// ------------------------------------------------------------ parts and openings by a place on them

/** A part of the body: some places on it (three numbers each), and its surface in mm². */
export interface PartPlaces { at: number[]; area: number }
/** An opening: some places on its edge, and how long that is, in mm. */
export interface OpeningPlaces { at: number[]; length: number }

const fine4 = (x: number) => Math.round(x * 1e4) / 1e4;
/** Places on each of these parts, far apart, so that a change in one spot does not lose the part. partOf: per triangle, which part it is of. */
export function partPlaces({ positions: P, indices: T }: Pick<Mesh, 'positions' | 'indices'>, partOf: ArrayLike<number>, ids: Iterable<number>, places = 6): PartPlaces[] {
  const parts = new Map([...ids].map((id) => [id, { faces: [] as number[], area: 0 }]));
  for (let f = 0; f < partOf.length; f++) parts.get(partOf[f]!)?.faces.push(f);
  return [...parts.values()].filter((p) => p.faces.length).map((p) => {
    // (Of a part with many triangles the large ones, and some of all the others.)
    const middle: { c: Vec3; size: number }[] = p.faces.map((f) => {
      const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((x) => P[T[f * 3 + k]! * 3 + x]!)) as [Vec3, Vec3, Vec3];
      const u = [0, 1, 2].map((k) => b[k]! - a[k]!), v = [0, 1, 2].map((k) => c[k]! - a[k]!), size = Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
      p.area += size;
      return { c: [0, 1, 2].map((k) => (a[k]! + b[k]! + c[k]!) / 3) as Vec3, size };
    });
    const step = Math.max(1, Math.floor(middle.length / 200)), first = middle.reduce((a, b) => (b.size > a.size ? b : a)), some = middle.filter((_, i) => i % step === 0), chosen = [first.c];
    const away = (q: Vec3) => Math.min(...chosen.map((c) => Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2])));
    while (chosen.length < Math.min(places, middle.length)) {
      const next = some.reduce((a, b) => (away(b.c) > away(a.c) ? b : a));
      if (!(away(next.c) > 1e-3)) break;
      chosen.push(next.c);
    }
    return { at: chosen.flat().map(fine4), area: fine4(p.area) };
  });
}
/** Places on the edge of each of these openings: the middles of some of its edges, all round it. */
export function openingPlaces(list: readonly Opening[], ids: Iterable<number>, places = 6): OpeningPlaces[] {
  const chosen = new Set(ids);
  return list.filter((o) => chosen.has(o.id)).map((o) => {
    const n = o.points.length / 3, some = Math.min(n, places);
    return {
      at: Array.from({ length: some }, (_, i) => Math.floor((i * n) / some)).flatMap((i) => [0, 1, 2].map((k) => fine4((o.points[i * 3 + k]! + o.points[((i + 1) % n) * 3 + k]!) / 2))),
      length: fine4(o.length),
    };
  });
}

/** What any step has that names a place this way. */
export interface PlacedParams { marks?: AreaMark[]; pieces?: PartPlaces[]; openings?: OpeningPlaces[] }
type Named = { at: number[]; area?: number; length?: number };
const named = (v: unknown): v is Named[] => Array.isArray(v) && v.every((t) => t && Array.isArray(t.at));
/** Its places on a car made larger or smaller. */
export const scaledPlaces = <T extends object>(p: T & PlacedParams, f: number): T => ({
  ...p,
  ...(p.marks ? { marks: scaledMarks(p.marks, f) ?? p.marks } : {}),
  ...(named(p.pieces) ? { pieces: p.pieces.map((t) => ({ ...t, at: t.at.map((x) => x * f), area: t.area * f * f })) } : {}),
  ...(named(p.openings) ? { openings: p.openings.map((t) => ({ ...t, at: t.at.map((x) => x * f), length: t.length * f })) } : {}),
});
/** Its places on a car that was turned (see turnedMarks). */
export function turnedPlacesOf<T extends object>(p: T & PlacedParams, place: (p: Vec3) => readonly number[], m: Matrix3, paired: boolean): T {
  const go = (v: readonly number[]) => Array.from({ length: Math.floor(v.length / 3) }, (_, i) => place(v.slice(i * 3, i * 3 + 3) as Vec3)).flat();
  return {
    ...p,
    ...(p.marks ? { marks: turnedMarks(p.marks, place, m, paired) ?? p.marks } : {}),
    ...(named(p.pieces) ? { pieces: p.pieces.map((t) => ({ ...t, at: go(t.at) })) } : {}),
    ...(named(p.openings) ? { openings: p.openings.map((t) => ({ ...t, at: go(t.at) })) } : {}),
  };
}
