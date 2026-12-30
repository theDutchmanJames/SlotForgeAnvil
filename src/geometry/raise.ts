// Raise or sink an area: it moves out along the surface's facing (a bonnet
// bulge, a side skirt, a lip) or in (a recess for a number plate), and the
// panel round it follows over a soft edge so the change blends in. With no
// soft edge it is a real step with straight sides, like a panel set proud.
//
// The engine does all of it (engine/src/adds.cpp and raisearea.cpp); this file
// says what the step keeps. The area is kept as its triangles in space (three
// corners each), so the step can sit before Hollow and still find its area.
// The engine makes a clean outline of them: the teeth of the triangles go, and
// an outline that follows a crease or a shut line stays on it.
//
// On a car with large triangles those say too little: a rectangle drawn over ten of
// them is no rectangle any more. So what was drawn is kept as well (marks): the places
// of the brush, or the line of the lasso. The engine cuts the surface along that line
// where the triangles are large, the same on both sides of the car with Mirror on.

import type { Matrix3 } from './engine.ts';
import type { Vec3 } from './types.ts';

/** One stroke of the brush, or one line of the lasso. */
export interface RaiseMark {
  /** The brush: its middle, place after place on the body, three numbers each; and how wide it was (its radius). */
  at?: number[];
  r?: number;
  /** The lasso: its corners on a plane before the user, three numbers each; and his eye, when things further off looked smaller. */
  line?: number[];
  eye?: number[];
  /** Which way the user looked. */
  view: number[];
  /** Taken away from the area, not added. */
  off?: boolean;
  /** On the other side of the car too (Mirror was on). */
  both?: boolean;
}

export interface RaiseParams {
  /** The area's triangles: nine numbers each (three corners), in mm. */
  area?: number[];
  /** What was drawn to pick it, when nothing else was done (One panel, Grow and Shrink go by the triangles). */
  marks?: RaiseMark[];
  /** Older form: the triangles by number, as runs (as Delete). The engine still takes it. */
  faces?: number[];
  /** How far: out along the surface's facing (positive) or in (negative), in mm. */
  by: number;
  /** How wide the blend round the area is, in mm (0: a real step). */
  soft?: number;
  /** The wall kept behind a sunk area, in mm. */
  minWall?: number;
}

const near = (v: readonly number[]) => v.map((x) => Math.round(x * 1000) / 1000);
/** The most places and corners one step keeps: more than a hand draws in a minute. */
const MOST = 4000;

/**
 * What was drawn for the area so far. It goes along with the triangles that are red: once
 * those were changed another way, it does not say it any more, and marks() is null.
 */
export class DrawnArea {
  private list: RaiseMark[] = [];
  private stroke: object | null = null;
  private count = 0;
  private whole = true;

  /**
   * After a change of the red triangles. was, now: how many there were and are. mark: what was drawn (null: it was
   * done another way). stroke: the drag it belongs to; the brush places of one drag are one stroke.
   */
  add(mode: string, mark: RaiseMark | null, was: number, now: number, stroke: object | null = null) {
    const same = stroke !== null && stroke === this.stroke;
    if (!same) {
      if (mode === 'replace' || !was) (this.list = []), (this.whole = true);
      else if (was !== this.count) this.whole = false;
    }
    this.stroke = stroke;
    this.count = now;
    if (!mark) {
      this.whole = !now;
      this.list = [];
      return;
    }
    const last = this.list.at(-1);
    if (same && last?.at && mark.at && last.r === mark.r) {
      const n = last.at.length, d = Math.hypot(...[0, 1, 2].map((k) => mark.at![k]! - last.at![n - 3 + k]!));
      if (d >= 0.1 * mark.r!) last.at.push(...near(mark.at));
      return;
    }
    this.list.push({ ...mark, ...(mark.at ? { at: near(mark.at) } : {}), ...(mark.line ? { line: near(mark.line) } : {}), ...(mark.eye ? { eye: near(mark.eye) } : {}), view: mark.view.map((x) => Math.round(x * 1e6) / 1e6) });
  }

  /** What was drawn, when it says all there is to say about `now` red triangles. */
  marks(now: number): RaiseMark[] | null {
    const size = this.list.reduce((n, m) => n + (m.at ?? m.line ?? []).length / 3, 0);
    return this.whole && now === this.count && this.list.some((m) => !m.off) && size <= MOST ? structuredClone(this.list) : null;
  }
}

/** Of a damaged project what was drawn may be anything: then it says nothing, and the triangles count (as in the engine). */
const sound = (marks: unknown): marks is readonly RaiseMark[] => {
  const places = (v: unknown, least = 1) => Array.isArray(v) && v.length >= least * 3 && v.length % 3 === 0 && v.every(Number.isFinite), maybe = (v: unknown) => v === undefined || places(v);
  return Array.isArray(marks) && marks.every((m) => m && places(m.view) && (m.at ? places(m.at) && m.r > 0 : places(m.line, 3)) && maybe(m.line) && maybe(m.eye));
};

/** The marks on a car made larger or smaller. */
export const scaledMarks = (marks: readonly RaiseMark[], f: number): RaiseMark[] | undefined =>
  !sound(marks) ? undefined : marks.map((m) => ({ ...m, ...(m.at ? { at: m.at.map((x) => x * f), r: m.r! * f } : {}), ...(m.line ? { line: m.line.map((x) => x * f) } : {}), ...(m.eye ? { eye: m.eye.map((x) => x * f) } : {}) }));

/**
 * The marks on a car that was turned: a point goes with `place`, a direction with m. paired: the other side is still
 * the other side. When it is not, a mark on both sides says nothing any more: none come back, and the triangles count.
 */
export function turnedMarks(marks: readonly RaiseMark[], place: (p: Vec3) => readonly number[], m: Matrix3, paired: boolean): RaiseMark[] | undefined {
  if (!sound(marks) || (!paired && marks.some((k) => k.both))) return undefined;
  const all = (v: readonly number[]) => Array.from({ length: Math.floor(v.length / 3) }, (_, i) => place(v.slice(i * 3, i * 3 + 3) as Vec3)).flat();
  return marks.map((k) => ({ ...k, ...(k.at ? { at: all(k.at) } : {}), ...(k.line ? { line: all(k.line) } : {}), ...(k.eye ? { eye: all(k.eye) } : {}), view: m.map((row) => row[0]! * k.view[0]! + row[1]! * k.view[1]! + row[2]! * k.view[2]!) }));
}
