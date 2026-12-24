// The surface curve tool's curve: a closed smooth curve through the points
// the user clicked on the body. A point marked as a corner gets a sharp
// corner; the others are passed smoothly (Catmull-Rom).
import type { Vec3 } from './types.ts';

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// points: [[x, y, z], ...], corners: [bool, ...]. step: wanted spacing in mm.
// Returns the closed curve as a list of points (the first is not repeated).
export function sampleClosedCurve(points: readonly Vec3[], corners: readonly boolean[] = [], step = 0.5): Vec3[] {
  const n = points.length;
  if (n < 3) return points.map((p) => p.slice() as Vec3);
  const P = (i: number) => points[((i % n) + n) % n];
  const isCorner = (i: number) => !!corners[((i % n) + n) % n];
  const out: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const p1 = P(i), p2 = P(i + 1);
    // At a corner the curve leaves along the straight line to the next point.
    const p0 = isCorner(i) ? sub(p1, sub(p2, p1)) : P(i - 1);
    const p3 = isCorner(i + 1) ? sub(p2, sub(p1, p2)) : P(i + 2);
    const count = Math.max(2, Math.ceil(dist(p1, p2) / step));
    for (let k = 0; k < count; k++) {
      const t = k / count, t2 = t * t, t3 = t2 * t;
      out.push(
        [0, 1, 2].map(
          (c) => 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t3),
        ) as Vec3,
      );
    }
  }
  return out;
}

export const mirrorPoint = (p: Vec3): Vec3 => [p[0], -p[1], p[2]];

// The curve with its sharp corners rounded: each corner is left `round` mm
// before it and joined again `round` mm past it (at most 45% of the way to
// the next point), along an arc that touches both sides.
export function roundedClosedCurve(points: readonly Vec3[], corners: readonly boolean[] = [], round = 0, step = 0.5): Vec3[] {
  const curve = sampleClosedCurve(points, corners, step);
  const n = points.length;
  if (!(round > 0) || n < 3 || !corners.some(Boolean)) return curve;
  // Where each point lies on the curve (as sampleClosedCurve spaces it).
  const start: number[] = [];
  let at = 0;
  for (let i = 0; i < n; i++) {
    start.push(at);
    at += Math.max(2, Math.ceil(dist(points[i], points[(i + 1) % n]) / step));
  }
  const m = curve.length;
  const cut = new Map<number, Vec3[]>(); // the first sample left out: what goes in its place
  const gone = new Uint8Array(m);
  for (let i = 0; i < n; i++) {
    if (!corners[i]) continue;
    // Along the curve from the corner, one way: the point `round` away, and how many samples that passes.
    const walk = (dir: 1 | -1) => {
      const span = dir > 0 ? (start[(i + 1) % n] - start[i] + m) % m : (start[i] - start[(i + n - 1) % n] + m) % m;
      const most = Math.max(1, Math.floor(span * 0.45));
      let left = round, k = 0;
      while (k < most) {
        const a = curve[(start[i] + dir * k + m) % m], b = curve[(start[i] + dir * (k + 1) + m) % m];
        const d = dist(a, b);
        if (d >= left) return { k, p: [0, 1, 2].map((c) => a[c] + ((b[c] - a[c]) * left) / d) as Vec3 };
        left -= d;
        k++;
      }
      return { k: k - 1, p: curve[(start[i] + dir * k + m) % m] };
    };
    const a = walk(-1), b = walk(1), c = points[i];
    const arc: Vec3[] = [];
    const steps = Math.max(4, Math.ceil((dist(a.p, c) + dist(c, b.p)) / step));
    for (let q = 0; q <= steps; q++) {
      const t = q / steps;
      arc.push([0, 1, 2].map((x) => (1 - t) * (1 - t) * a.p[x] + 2 * t * (1 - t) * c[x] + t * t * b.p[x]) as Vec3);
    }
    for (let q = -a.k; q <= b.k; q++) gone[(start[i] + q + m) % m] = 1;
    cut.set((start[i] - a.k + m) % m, arc);
  }
  const out: Vec3[] = [];
  for (let i = 0; i < m; i++) {
    const arc = cut.get(i);
    if (arc) out.push(...arc);
    if (!gone[i]) out.push(curve[i]);
  }
  return out;
}
