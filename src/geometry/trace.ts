// Windows found on a body, as outlines for the Windows step. The engine finds
// each window's edge with rays (engine/src/windowfind.cpp), from one click or
// round the whole car, and cleans it (engine/src/outline.cpp): a few sides with
// one bend each and rounded corners. Here left and right side windows that
// mirror each other become one mirrored window, and the likely ones are ticked.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import { mirrorPoint } from './curve.ts';
import type { Vec3 } from './types.ts';

/** How a window was found: a hole in the model, or a pane ringed by a frame, a step or a groove. */
export type WindowKind = 'opening' | 'recess';
/** A window found on the body, ready for the Windows step to start from. */
export interface TracedWindow {
  kind: WindowKind;
  points: Vec3[];
  corners: boolean[];
  /** Per point: how far before and past a corner its rounding starts. */
  rounds: number[];
  /** Spots where the model's edge runs elsewhere (something in the way, or a wrong edge). */
  doubt: Vec3[];
  /** The edge lies on the outline all but everywhere. */
  sure: boolean;
  normal: Vec3;
  mirror: boolean;
  centre: Vec3;
  size: number;
  step: number;
  edge: Vec3[][];
  likely: boolean;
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
}

// One edge as a window. Of a pair the cleaner one's outline counts for both sides.
export function windowFromEdge(e: EngineEdge, twin: EngineEdge | null = null, likely = true): TracedWindow | null {
  const other = !!twin && (!e.clean.points.length || twin.clean.within > e.clean.within + 0.01) && twin.clean.points.length > 0;
  const c = other ? twin.clean : e.clean;
  if (c.points.length < 6) return null;
  // Mirrored: the other way round, so that a corner still comes first (point 0 stays point 0).
  const flip = <T,>(l: readonly T[]) => l.map((_, i) => l[(l.length - i) % l.length]!);
  return {
    kind: e.kind === 'opening' ? 'opening' : 'recess',
    points: other ? flip(c.points.map(mirrorPoint)) : c.points,
    corners: c.points.map((_, i) => i % 2 === 0),
    rounds: other ? flip(c.rounds) : c.rounds,
    doubt: other ? c.doubt.map(mirrorPoint) : c.doubt,
    sure: c.sure,
    normal: e.normal,
    mirror: !!twin,
    centre: e.centre,
    size: e.size,
    step: e.kind === 'opening' ? 0 : Math.max(0, e.step),
    edge: twin ? [e.loop, twin.loop] : [e.loop],
    likely,
  };
}

// What the engine found on the whole car, as windows: left and right as one
// mirrored window (the left one, y < 0, kept, as drawing does): the likely ones first, front to rear.
// likely: what Find windows ticks. Openings up in the glasshouse; panes there
// too when they face out of the car and hardly stand proud (nor are a thin strip), but none when the
// model's windows are openings already (its panes are then the roof's or a wing's).
export function windowsFromEngine(found: readonly EngineEdge[], b: { min: ArrayLike<number>; max: ArrayLike<number> }): TracedWindow[] {
  const belt = b.min[2] + (b.max[2] - b.min[2]) * 0.55, mid = (b.min[0] + b.max[0]) / 2;
  const up = (e: EngineEdge) => e.centre[2] > belt && e.normal[2] > -0.2 && e.size >= 5;
  const openings = found.filter((e) => e.kind === 'opening' && up(e) && e.size >= 8).length;
  const likely = (e: EngineEdge) =>
    up(e) &&
    (e.kind === 'opening' ||
      (openings < 3 && e.size >= Math.max(8, (b.max[0] - b.min[0]) * 0.1) && e.area > 0.2 * e.size * e.size && e.normal[2] < 0.88 && e.step > -0.55 && (Math.abs(e.normal[1]) > 0.55 ? e.normal[1] * e.centre[1] > 0 : e.normal[0] * (e.centre[0] - mid) > 0)));
  const used = new Set<EngineEdge>();
  const out: TracedWindow[] = [];
  for (const e of found) {
    if (used.has(e)) continue;
    used.add(e);
    const near = Math.max(2, e.size * 0.12);
    const twin =
      Math.abs(e.centre[1]) > Math.max(2, e.size * 0.1)
        ? found.find((x) => !used.has(x) && x.kind === e.kind && Math.hypot(x.centre[0] - e.centre[0], x.centre[1] + e.centre[1], x.centre[2] - e.centre[2]) < near && Math.min(x.area, e.area) > 0.7 * Math.max(x.area, e.area))
        : undefined;
    if (twin) used.add(twin);
    const [left, right] = twin && twin.centre[1] < e.centre[1] ? [twin, e] : [e, twin ?? null];
    const w = windowFromEdge(left, right, likely(e));
    if (w) out.push(w);
  }
  return out.sort((p, q) => Number(q.likely) - Number(p.likely) || p.centre[0] - q.centre[0]);
}
