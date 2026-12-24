// Windows found on a body, as outlines for the Windows step. The engine finds
// each window's edge with rays (engine/src/windowfind.cpp), from one click or
// round the whole car. Here an edge becomes an outline with few points (corners
// kept sharp), so it is easy to change, and spots that look wrong for a window
// (a small dent, a kink) are pointed out. Left and right side windows that
// mirror each other become one mirrored window.
// Car frame: X along (front low), Y across (centre line 0), Z up.
import { sampleClosedCurve } from './curve.ts';
import type { Vec2, Vec3 } from './types.ts';

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sub = (a: ArrayLike<number>, b: ArrayLike<number>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(...a);
  return l ? (a.map((x) => x / l) as Vec3) : a;
};

const perimeter = (pts: Vec3[]) => pts.reduce((s, p, i) => s + Math.hypot(...sub(pts[(i + 1) % pts.length], p)), 0);

/** How a window was found: a hole in the model, or a pane ringed by a frame, a step or a groove. */
export type WindowKind = 'opening' | 'recess';
/** A window found on the body, ready for the Windows step to start from. */
export interface TracedWindow {
  kind: WindowKind;
  points: Vec3[];
  corners: boolean[];
  doubt: Vec3[];
  normal: Vec3;
  mirror: boolean;
  centre: Vec3;
  size: number;
  step: number;
  edge: Vec3[][];
  likely: boolean;
}
/** A found edge as a window outline: its points, which are corners, and spots that look wrong. */
export interface SimplifiedOutline {
  points: Vec3[];
  corners: boolean[];
  doubt: Vec3[];
}

/** How far an outline may stray from the edge it follows (mm). */
const TRACE_TOLERANCE = 0.3;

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
}

// One edge as a window: few points, corners kept. mirror and edge as given.
export function windowFromEdge(e: EngineEdge, twin: EngineEdge | null = null, likely = true): TracedWindow | null {
  const shape = simplify(e.loop, e.normal, TRACE_TOLERANCE);
  if (!shape) return null;
  return {
    kind: e.kind === 'opening' ? 'opening' : 'recess',
    points: shape.points,
    corners: shape.corners,
    doubt: shape.doubt,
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

// A found edge as a window outline: corners where it turns sharply, a few
// points between, more only where the smooth line through them strays from
// the edge by more than \`tol\`. doubt: spots where the outline bends inward
// sharply (a dent), which a window seldom does.
export function simplify(loop: Vec3[], normal: Vec3, tol = 0.15): SimplifiedOutline | null {
  const n = norm(normal);
  const u = norm(cross(Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0], n)), v = cross(n, u);
  // Evenly spaced, about every half millimetre, without spurs (where the
  // edge runs out and straight back, a stray face at the rim).
  // Smoothed a little (over about a millimetre, back and forth so it does
  // not shrink), so a scan's grain makes no corners or extra points.
  let dense = smoothLoop(despur(resample(loop, 0.5)), 4);
  if (dense.length < 12) return null;
  // Notches: where the edge dips into the window over a short stretch and
  // comes back (the base a rear-view mirror is fixed to, a wiper boss), the
  // glass runs across it: the outline bridges the notch's mouth.
  // A windscreen or rear window (facing up) may have a wide one (a modern
  // car's mirror and sensor housing); side windows only small ones.
  const bridged = bridgeNotches(dense, u, v, n[2] > 0.6);
  dense = bridged.pts;
  const m = dense.length;
  const flat = dense.map((p) => [dot(p, u), dot(p, v)]);
  let area = 0;
  for (let i = 0; i < m; i++) area += flat[i][0] * flat[(i + 1) % m][1] - flat[(i + 1) % m][0] * flat[i][1];
  const sg = area >= 0 ? 1 : -1;
  // Turning at each point, over about 1.5 mm either side.
  const k = 3;
  const turn = flat.map((p, i) => {
    const a = flat[(i - k + m) % m], c = flat[(i + k) % m];
    const d1 = [p[0] - a[0], p[1] - a[1]], d2 = [c[0] - p[0], c[1] - p[1]];
    return Math.atan2(d1[0] * d2[1] - d1[1] * d2[0], d1[0] * d2[0] + d1[1] * d2[1]) * sg;
  });
  // Corners: a sharp turn, the sharpest round it.
  const isCorner = turn.map((t, i) => Math.abs(t) > (40 * Math.PI) / 180 && [1, 2, 3].every((d) => Math.abs(t) >= Math.abs(turn[(i + d) % m]) && Math.abs(t) >= Math.abs(turn[(i - d + m) % m])));
  let picks: number[] = [];
  isCorner.forEach((c, i) => c && picks.push(i));
  // Between corners (or round a smooth loop), points every few millimetres.
  const len = m * 0.5;
  const seg = Math.max(4, Math.min(12, len / 12));
  const starts = picks.length ? picks : [0];
  const all = new Set(starts);
  for (let s = 0; s < starts.length; s++) {
    const a = starts[s], b2 = starts[(s + 1) % starts.length];
    const span = ((b2 - a + m) % m || m) * 0.5;
    const count = Math.max(1, Math.round(span / seg));
    for (let c = 1; c < count; c++) all.add((a + Math.round((c * span) / count / 0.5)) % m);
  }
  picks = [...all].sort((x, y) => x - y);
  // More points where the smooth line strays from the edge.
  for (let round = 0; round < 6 && picks.length < 80; round++) {
    const pts = picks.map((i) => dense[i]);
    const cn = picks.map((i) => isCorner[i]);
    const curve = sampleClosedCurve(pts, cn, 0.25);
    let added = 0;
    const extra: number[] = [];
    for (let s = 0; s < picks.length; s++) {
      const a = picks[s], b2 = picks[(s + 1) % picks.length];
      const span = (b2 - a + m) % m || m;
      let worst = 0, at = -1;
      for (let j = 1; j < span; j++) {
        const q = dense[(a + j) % m];
        let best = Infinity;
        for (const c of curve) best = Math.min(best, Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]));
        if (best > worst) (worst = best), (at = (a + j) % m);
      }
      if (worst > tol && at >= 0) extra.push(at), added++;
    }
    if (!added) break;
    picks = [...new Set([...picks, ...extra])].sort((x, y) => x - y);
  }
  // A corner where the edge itself turns sharpest (the even spacing may
  // have stepped over it): the original point nearby that turns most.
  const turnAt = (j: number) => {
    const L = loop.length;
    const walk = (dir: number) => {
      let d = 0, k2 = j;
      while (d < 1 && Math.abs(k2 - j) < L) {
        const n2 = (k2 + dir + L) % L;
        d += Math.hypot(...sub(loop[n2], loop[(k2 + L) % L]));
        k2 += dir;
      }
      return loop[(k2 + L * 4) % L];
    };
    const a = walk(-1), c = walk(1), p = loop[j];
    const d1 = [dot(sub(p, a), u), dot(sub(p, a), v)], d2 = [dot(sub(c, p), u), dot(sub(c, p), v)];
    return Math.abs(Math.atan2(d1[0] * d2[1] - d1[1] * d2[0], d1[0] * d2[0] + d1[1] * d2[1]));
  };
  for (const i of picks) {
    if (!isCorner[i]) continue;
    let best = -1, bt = -1;
    loop.forEach((q, j) => {
      if (Math.hypot(...sub(q, dense[i])) > 1.5) return;
      const t = turnAt(j);
      if (t > bt) (bt = t), (best = j);
    });
    if (best >= 0) dense[i] = loop[best].slice() as Vec3;
    // A corner the mesh cut off (a chamfer): where the straight runs either
    // side of it meet, if that is close by.
    const run = (dir: number) => {
      const pts: number[][] = [];
      for (let j = 4; j <= 14; j++) pts.push(flat[(i + dir * j + m * 4) % m]);
      const c0 = pts.reduce((q, p) => [q[0] + p[0], q[1] + p[1]], [0, 0]).map((x) => x / pts.length);
      let sxx = 0, sxy = 0, syy = 0;
      for (const p of pts) {
        const dx = p[0] - c0[0], dy = p[1] - c0[1];
        sxx += dx * dx;
        sxy += dx * dy;
        syy += dy * dy;
      }
      const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
      return { c: c0, d: [Math.cos(a), Math.sin(a)] };
    };
    const A1 = run(-1), A2 = run(1);
    const det = A1.d[0] * -A2.d[1] - A1.d[1] * -A2.d[0];
    if (Math.abs(det) > 0.3) {
      const rx = A2.c[0] - A1.c[0], ry = A2.c[1] - A1.c[1];
      const t = (rx * -A2.d[1] - ry * -A2.d[0]) / det;
      const q = [A1.c[0] + A1.d[0] * t, A1.c[1] + A1.d[1] * t];
      const p = dense[i];
      const px = dot(p, u), py = dot(p, v);
      if (Math.hypot(q[0] - px, q[1] - py) < 3) dense[i] = [0, 1, 2].map((k) => p[k] + (q[0] - px) * u[k] + (q[1] - py) * v[k]) as Vec3;
    }
  }
  const points = picks.map((i) => dense[i].map((x) => Math.round(x * 1000) / 1000) as Vec3);
  const corners = picks.map((i) => isCorner[i]);
  // Dents: the outline turning inward, sharply and over a short stretch.
  // Bridged notches are pointed out too, to check the glass should run across.
  const doubt = bridged.at.map((p) => p.map((x) => Math.round(x * 1000) / 1000) as Vec3);
  for (let i = 0; i < m; i++)
    if (turn[i] < (-20 * Math.PI) / 180 && turn[i] <= turn[(i + 1) % m] && turn[i] <= turn[(i - 1 + m) % m]) {
      const p = dense[i];
      if (!doubt.some((q) => Math.hypot(...sub(p, q)) < 3)) doubt.push(p.map((x) => Math.round(x * 1000) / 1000) as Vec3);
    }
  return { points, corners, doubt };
}

// Short notches into a closed outline, bridged: the stretch between two
// points close together (the mouth) that runs well into the outline and
// back is replaced by a straight line across. A notch: its mouth at most a
// quarter of the outline's size and 15 mm (wide: 45% and 30 mm), the way
// round at least twice the mouth (wide: 1.25 times, and in by an eighth of it), reaching at least 0.8 mm in. Returns the points and the middles of
// the mouths bridged.
function bridgeNotches(pts: Vec3[], u: Vec3, v: Vec3, wide = false): { pts: Vec3[]; at: Vec3[] } {
  const flat = (p: Vec3): Vec2 => [dot(p, u), dot(p, v)];
  let p = pts;
  const at: Vec3[] = [];
  for (let round = 0; round < 6; round++) {
    const m = p.length;
    const F = p.map(flat);
    let area = 0, lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (let i = 0; i < m; i++) {
      area += F[i][0] * F[(i + 1) % m][1] - F[(i + 1) % m][0] * F[i][1];
      lo = [Math.min(lo[0], F[i][0]), Math.min(lo[1], F[i][1])];
      hi = [Math.max(hi[0], F[i][0]), Math.max(hi[1], F[i][1])];
    }
    const sg = area >= 0 ? 1 : -1;
    const size = Math.max(hi[0] - lo[0], hi[1] - lo[1]);
    const maxMouth = wide ? Math.min(30, size * 0.45) : Math.min(15, size / 4);
    const maxSpan = Math.round((size * 0.6) / 0.5);
    let best: { i: number; k: number; score: number } | null = null;
    for (let i = 0; i < m; i++) {
      let arc = 0;
      for (let k = 1; k < Math.min(maxSpan, m / 3); k++) {
        const j = (i + k) % m;
        arc += Math.hypot(F[j][0] - F[(j - 1 + m) % m][0], F[j][1] - F[(j - 1 + m) % m][1]);
        const mx = F[j][0] - F[i][0], my = F[j][1] - F[i][1];
        const mouth = Math.hypot(mx, my);
        if (mouth > maxMouth || mouth < 0.5 || arc < mouth * (wide ? 1.25 : 2)) continue;
        // How far in the stretch goes (inside the outline is to the left of
        // the way it runs when it turns anticlockwise).
        let deep = 0, out = 0;
        for (let q = 1; q < k; q++) {
          const g = F[(i + q) % m];
          const side = (sg * (mx * (g[1] - F[i][1]) - my * (g[0] - F[i][0]))) / mouth;
          // side > 0: to the left of the mouth, inside the outline.
          if (side > deep) deep = side;
          if (side < -0.3) out++;
        }
        if (deep < (wide ? Math.max(0.8, mouth * 0.12) : 0.8) || out > k * 0.1) continue;
        const score = arc - mouth;
        if (!best || score > best.score) best = { i, k, score };
      }
    }
    if (!best) break;
    const { i, k } = best;
    const a = p[i], b = p[(i + k) % m];
    const n = Math.max(1, Math.round(Math.hypot(...sub(b, a)) / 0.5));
    const across: Vec3[] = [];
    for (let q = 1; q < n; q++) across.push(a.map((x, c) => x + ((b[c] - x) * q) / n) as Vec3);
    at.push(a.map((x, c) => (x + b[c]) / 2) as Vec3);
    const next: Vec3[] = [];
    for (let q = 0; q < m; q++) {
      const d = (q - i + m) % m;
      if (d === 0) next.push(p[q], ...across);
      else if (d >= k) next.push(p[q]);
    }
    p = next;
  }
  return { pts: p, at };
}

function smoothLoop(pts: Vec3[], rounds: number): Vec3[] {
  let p = pts;
  const m = p.length;
  for (let r = 0; r < rounds; r++)
    for (const w of [0.5, -0.53]) {
      p = p.map((q, i) => {
        const a = p[(i - 1 + m) % m], b = p[(i + 1) % m];
        return q.map((x, k) => x + w * ((a[k] + b[k]) / 2 - x)) as Vec3;
      });
    }
  return p;
}

// Out and straight back again: a spur. Its points go, its ends stay.
function despur(pts: Vec3[]): Vec3[] {
  let p = pts;
  for (let k = 20; k >= 2; k--) {
    let changed = true;
    while (changed && p.length > 8 * k) {
      changed = false;
      const m = p.length;
      for (let i = 0; i < m; i++) {
        const a = p[i], b = p[(i + 2 * k) % m], tip = p[(i + k) % m];
        const across = Math.hypot(...sub(a, b)), out = Math.hypot(...sub(tip, a));
        if (out > 0.8 && across < out * 0.35) {
          // Take out the points between a and b.
          const keep: Vec3[] = [];
          for (let j = 0; j < m; j++) {
            const d = (j - i + m) % m;
            if (d === 0 || d >= 2 * k) keep.push(p[j]);
          }
          p = keep;
          changed = true;
          break;
        }
      }
    }
  }
  return p;
}

function resample(loop: Vec3[], step: number): Vec3[] {
  const L = perimeter(loop);
  const n = Math.max(12, Math.round(L / step));
  const out: Vec3[] = [];
  let i = 0, t = 0;
  const seg = (j: number) => Math.hypot(...sub(loop[(j + 1) % loop.length], loop[j]));
  let acc = 0;
  for (let k = 0; k < n; k++) {
    const want = (k * L) / n;
    while (acc + seg(i) < want && i < loop.length - 1) acc += seg(i++);
    const s = seg(i) || 1;
    t = (want - acc) / s;
    const a = loop[i], b = loop[(i + 1) % loop.length];
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
  }
  return out;
}
