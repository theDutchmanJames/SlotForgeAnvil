// Cut along a line: a line drawn on the body from the side, the top or the
// front, cut straight through the body along the view. An open line takes
// away everything on one side of it (the roof, for a convertible); a closed
// outline takes away what is inside it (an open cockpit). The cut edge is
// closed into a clean wall where the body is hollow (the outer and inner
// skins joined along the cut), and capped flat where it is solid.
// The engine cuts it (engine/src/cuts.cpp), from the regions made here.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import type { Field } from './tape.ts';

export type LineView = 'side' | 'top' | 'front';
/** The cut: the view it was drawn in, its points in that view (see VIEW_AXES), and how it cuts. */
export interface LineCutParams {
  view: LineView;
  points: number[][];
  /** A closed outline: what is inside it goes. */
  closed?: boolean;
  /** Take away the other side. */
  flip?: boolean;
  /** The same line on the other side of the centre line too (top and front only). */
  mirror?: boolean;
  /** Close the cut edge (default on). */
  rim?: boolean;
  /** A smooth curve through the points (else straight from point to point). */
  smooth?: boolean;
}

/** Which coordinates a view's points are in: [across the screen, up it, into it]. */
export const VIEW_AXES: Record<LineView, [number, number, number]> = { side: [0, 2, 1], top: [0, 1, 2], front: [1, 2, 0] };
// An open line runs on this far past its ends, and the side it takes away
// reaches this far: well past any body.
const FAR = 5000;

export function checkLineCut(p: LineCutParams): void {
  if (!(p.view in VIEW_AXES)) throw Error('Choose the view the line is drawn in.');
  const pts = p.points ?? [];
  if (!pts.every((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite))) throw Error('The line is damaged: draw it again.');
  if (pts.length < (p.closed ? 3 : 2)) throw Error(p.closed ? 'An outline needs at least 3 points.' : 'A line needs at least 2 points.');
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  if (!(length > 0.5)) throw Error('The line is too short: draw it across the body.');
}

const unit = (x: number, y: number): [number, number] => {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
};

/** A smooth curve (Catmull-Rom) through the points, in steps of about `step` mm; round to the start when closed. */
export function smoothLine(pts: number[][], closed: boolean, step = 0.5): number[][] {
  const n = pts.length;
  if (n < 3) return pts.map((q) => [q[0], q[1]]);
  const at = (i: number) => (closed ? pts[(i + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const out: number[][] = [[pts[0][0], pts[0][1]]];
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = at(i - 1), a = at(i), b = at(i + 1), p3 = at(i + 2);
    const m = Math.max(1, Math.min(64, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)));
    for (let k = 1; k <= m; k++) {
      if (closed && i === n - 1 && k === m) break; // back at the start
      const t = k / m, t2 = t * t, t3 = t2 * t;
      out.push([0, 1].map((c) => 0.5 * (2 * a[c] + (-p0[c] + b[c]) * t + (2 * p0[c] - 5 * a[c] + 4 * b[c] - p3[c]) * t2 + (-p0[c] + 3 * a[c] - 3 * b[c] + p3[c]) * t3)));
    }
  }
  return out;
}

/** The line as it cuts: the points, or a smooth curve through them. */
export const cutLine = (p: LineCutParams): number[][] => (p.smooth ? smoothLine(p.points, !!p.closed) : p.points.map((q) => [q[0], q[1]]));

/** The area that goes, as closed polygons in the view's coordinates. */
export function cutRegions(p: LineCutParams): number[][][] {
  const pts = cutLine(p);
  let poly: number[][];
  if (p.closed) poly = pts;
  else {
    const n = pts.length;
    const d0 = unit(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]);
    const d1 = unit(pts[n - 1][0] - pts[n - 2][0], pts[n - 1][1] - pts[n - 2][1]);
    const a = [pts[0][0] + d0[0] * FAR, pts[0][1] + d0[1] * FAR];
    const b = [pts[n - 1][0] + d1[0] * FAR, pts[n - 1][1] + d1[1] * FAR];
    // The side that goes: up the screen to start with (the roof, from the side).
    let side = unit(-(b[1] - a[1]), b[0] - a[0]);
    if (side[1] < 0 || (side[1] === 0 && side[0] < 0)) side = [-side[0], -side[1]];
    if (p.flip) side = [-side[0], -side[1]];
    poly = [a, ...pts, b, [b[0] + side[0] * FAR * 2, b[1] + side[1] * FAR * 2], [a[0] + side[0] * FAR * 2, a[1] + side[1] * FAR * 2]];
  }
  const out = [poly];
  if (p.mirror && p.view !== 'side') {
    // Y is up the screen from the top, across it from the front.
    const k = p.view === 'top' ? 1 : 0;
    out.push(poly.map((q) => (k ? [q[0], -q[1]] : [-q[0], q[1]])).reverse());
  }
  return out;
}

/** A polygon's distance and inside test, in the plane. */
function signed(poly: number[][], x: number, y: number): number {
  let odd = false, best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
    const ex = xi - xj, ey = yi - yj;
    const t = Math.max(0, Math.min(1, ((x - xj) * ex + (y - yj) * ey) / (ex * ex + ey * ey || 1)));
    best = Math.min(best, Math.hypot(x - xj - t * ex, y - yj - t * ey));
  }
  return odd ? best : -best;
}

/** > 0 where the cut takes the body away, by the distance to the cut. */
export function lineField(p: LineCutParams): Field {
  const regions = cutRegions(p);
  const [ia, ib] = VIEW_AXES[p.view];
  const inside = (x: number, y: number) => regions.reduce((m, r) => Math.max(m, signed(r, x, y)), -Infinity);
  // A closed outline swapped: everything outside it goes.
  const s = p.closed && p.flip ? -1 : 1;
  return (q) => s * inside(q[ia], q[ib]);
}
