// The wall of a hollowed body: close, hollow, reopen.
//
// Moving each corner of the outside straight in by the wall folds the inner
// skin over itself where the outside curves in tighter than the wall or has
// fine detail. So the inside is made as a surface of its own:
//
// 1. Close every opening (the underside with walls straight down to a flat
//    bottom, each other opening with a patch that carries the skin across it),
//    so the body is solid all round.
// 2. Hollow that: the space inside more than a wall from the outside, wrapped
//    in a surface whose every corner is put exactly a wall from the outside.
//    Smooth, never folded; where the body is thinner than two walls (a wing, a
//    mirror, a narrow pillar) no space is left, so it stays solid.
// 3. Reopen: the part of the inside that lies behind a patch goes, and the
//    opening is cut straight in from its edge, square to the skin, to meet it.
//    An opening with no hollow behind it (smaller than the wall) stays closed,
//    with a full wall behind its patch.
//
// The outside itself never moves.
import { ShapeUtils, Vector2 } from 'three';
import { bounds } from './bounds.ts';
import { insideVotes, rebuildGrid, surfaceNets, wellComposed } from './rebuild.ts';
import { nearestPoint } from './rays.ts';
import { closeOpenings } from './solid.ts';
import { cleanFaces, next, pairEdges, partsOf, splitTouching } from './topology.ts';
import type { Mesh, Vec3 } from './types.ts';

/** The wall at a point of the outside. */
export type WallAt = (p: readonly number[]) => number;

export interface WallBodyInfo {
  /** Grid spacing used, mm. */
  cell: number;
  /** Openings closed because no hollow reaches them (smaller than the wall allows). */
  closed: number;
  /** Corners of the outside with no inside behind them: thin parts kept solid. */
  solid: number;
}

/** The largest grid this may use (points). */
const MAX_POINTS = 10e6;

// Squared distance from p to the triangle a, b, c (Ericson, Real-Time Collision Detection 5.1.5).
function squaredDistanceToTriangle(p: ArrayLike<number>, a: ArrayLike<number>, b: ArrayLike<number>, c: ArrayLike<number>): number {
  const ab0 = b[0] - a[0], ab1 = b[1] - a[1], ab2 = b[2] - a[2];
  const ac0 = c[0] - a[0], ac1 = c[1] - a[1], ac2 = c[2] - a[2];
  const ap0 = p[0] - a[0], ap1 = p[1] - a[1], ap2 = p[2] - a[2];
  const d1 = ab0 * ap0 + ab1 * ap1 + ab2 * ap2, d2 = ac0 * ap0 + ac1 * ap1 + ac2 * ap2;
  const at = (x: number, y: number, z: number) => (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2;
  if (d1 <= 0 && d2 <= 0) return at(a[0], a[1], a[2]);
  const bp0 = p[0] - b[0], bp1 = p[1] - b[1], bp2 = p[2] - b[2];
  const d3 = ab0 * bp0 + ab1 * bp1 + ab2 * bp2, d4 = ac0 * bp0 + ac1 * bp1 + ac2 * bp2;
  if (d3 >= 0 && d4 <= d3) return at(b[0], b[1], b[2]);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return at(a[0] + v * ab0, a[1] + v * ab1, a[2] + v * ab2);
  }
  const cp0 = p[0] - c[0], cp1 = p[1] - c[1], cp2 = p[2] - c[2];
  const d5 = ab0 * cp0 + ab1 * cp1 + ab2 * cp2, d6 = ac0 * cp0 + ac1 * cp1 + ac2 * cp2;
  if (d6 >= 0 && d5 <= d6) return at(c[0], c[1], c[2]);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return at(a[0] + w * ac0, a[1] + w * ac1, a[2] + w * ac2);
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2]));
  }
  const den = 1 / (va + vb + vc);
  const v = vb * den, w = vc * den;
  return at(a[0] + ab0 * v + ac0 * w, a[1] + ab1 * v + ac1 * w, a[2] + ab2 * v + ac2 * w);
}

// The corners round each open edge, walked the way the triangles run.
function openLoops(indices: ArrayLike<number>, twins: ArrayLike<number>): number[][] {
  const nextOf = new Map<number, number>();
  for (let e = 0; e < indices.length; e++) if (twins[e] < 0) nextOf.set(indices[e], indices[next(e)]);
  const loops: number[][] = [];
  const seen = new Set<number>();
  for (const start of nextOf.keys()) {
    if (seen.has(start)) continue;
    const loop: number[] = [];
    let v: number | undefined = start;
    while (v !== undefined && !seen.has(v)) {
      seen.add(v);
      loop.push(v);
      v = nextOf.get(v);
    }
    if (v === start && loop.length >= 3) loops.push(loop);
  }
  return loops;
}

/**
 * The whole hollow body from its outside (an open surface facing out), the
 * wall at each point, and for each corner of an opening's edge the point
 * straight in from it by the wall (where the square cut meets the inside).
 */
/** Fine-tuning: scale, the grid against its usual size (Fast and Fine); smooth, how much the inside is evened out (0 off, 1, 2). */
export interface WallTune {
  scale?: number;
  smooth?: number;
}

export function wallBody(outside: Mesh, wallAt: WallAt, thinnest: number, thickest: number, insetOf: (v: number) => Vec3, tune: WallTune = {}): Mesh & { info: WallBodyInfo } {
  const S = outside.positions, ST = outside.indices;
  const V0 = S.length / 3;
  const b = bounds(S);
  const diag = Math.hypot(...b.size);

  // 1. Closed.
  const closed = closeOpenings(outside);
  const C = closed.positions, CT = closed.indices;
  const F0 = ST.length / 3;

  // 2. The hollow: inside the closed body, more than a wall from it.
  // The grid only finds where the hollow is (its surface is then put exactly
  // a wall in), so on a big model it need not be finer than a 250th of it.
  const scale = tune.scale ?? 1;
  let h = Math.min(Math.max(thinnest / 2.2, diag / 250), diag / 120) * scale;
  const most = MAX_POINTS * (scale < 1 ? 1.5 : 1);
  const volume = b.size.reduce((a, s) => a * (s + 6 * h), 1);
  if (volume / h ** 3 > most) h = Math.cbrt(volume / most);
  const grid = rebuildGrid(bounds(C), h);
  const [nx, ny] = grid.n;
  const space = insideVotes({ positions: C, indices: CT }, grid);
  for (let i = 0; i < space.length; i++) space[i] = space[i] >= 4 ? 1 : 0;
  // Grid points within a wall of the closed body are wall, not hollow.
  {
    const A = [0, 0, 0], B = [0, 0, 0], D = [0, 0, 0], q = [0, 0, 0];
    for (let f = 0; f < CT.length; f += 3) {
      for (let c = 0; c < 3; c++) {
        A[c] = C[CT[f] * 3 + c];
        B[c] = C[CT[f + 1] * 3 + c];
        D[c] = C[CT[f + 2] * 3 + c];
      }
      const t = Math.max(wallAt(A), wallAt(B), wallAt(D));
      const lo = [0, 1, 2].map((c) => Math.max(0, Math.ceil((Math.min(A[c], B[c], D[c]) - t - grid.o[c]) / h)));
      const hi = [0, 1, 2].map((c) => Math.min(grid.n[c] - 1, Math.floor((Math.max(A[c], B[c], D[c]) + t - grid.o[c]) / h)));
      for (let z = lo[2]; z <= hi[2]; z++)
        for (let y = lo[1]; y <= hi[1]; y++)
          for (let x = lo[0]; x <= hi[0]; x++) {
            const i = x + nx * (y + ny * z);
            if (!space[i]) continue;
            q[0] = grid.o[0] + x * h;
            q[1] = grid.o[1] + y * h;
            q[2] = grid.o[2] + z * h;
            if (squaredDistanceToTriangle(q, A, B, D) <= t * t) space[i] = 0;
          }
    }
  }
  wellComposed(space, grid.n);
  let hollow = surfaceNets(space, grid);
  {
    const { twins } = pairEdges(hollow.indices, hollow.positions.length / 3, hollow.positions);
    const { part, sizes } = partsOf(hollow.indices.length / 3, twins);
    const big = Math.max(0, ...sizes);
    const keep: number[] = [];
    for (let f = 0; f < part.length; f++) if (sizes[part[f]] >= Math.max(24, big * 0.002)) keep.push(hollow.indices[f * 3], hollow.indices[f * 3 + 1], hollow.indices[f * 3 + 2]);
    hollow = { positions: hollow.positions, indices: Uint32Array.from(keep) };
  }

  // Each corner of the inside exactly a wall from the closed body; and which
  // patch, if any, it lies behind.
  const nearestClosed = nearestPoint(C, CT);
  const nearestLid = (() => {
    const lt: number[] = [];
    for (let f = F0; f < CT.length / 3; f++) lt.push(CT[f * 3], CT[f * 3 + 1], CT[f * 3 + 2]);
    if (!lt.length) return () => null;
    // Only a point within reach: the search's limit only skips far groups of
    // triangles, so it can still hand back a farther one.
    const find = nearestPoint(C, Uint32Array.from(lt));
    return (p: readonly number[], reach: number) => {
      const r = find(p, reach);
      return r && r.d <= reach ? r : null;
    };
  })();
  const lidTris: number[] = [];
  const lidKey = new Map<string, number>();
  const key3 = (a: number, b2: number, c: number) => [a, b2, c].sort((x, y) => x - y).join(',');
  for (let f = F0; f < CT.length / 3; f++) {
    lidTris.push(CT[f * 3], CT[f * 3 + 1], CT[f * 3 + 2]);
    // A small gap that touches no opening's patch belongs to none.
    if (closed.lidOf[f] >= 0) lidKey.set(key3(CT[f * 3], CT[f * 3 + 1], CT[f * 3 + 2]), closed.lidOf[f]);
  }
  const HP = hollow.positions;
  const HV = HP.length / 3;
  const behind = new Int32Array(HV).fill(-1);
  // Each opening's width, roughly (twice its area over its edge's length; for a long slot, its width).
  const width = closed.loops.map((loop) => {
    const n = [0, 0, 0];
    let edge = 0;
    for (let i = 0; i < loop.length; i++) {
      const u = loop[i] * 3, w = loop[(i + 1) % loop.length] * 3;
      n[0] += (S[u + 1] - S[w + 1]) * (S[u + 2] + S[w + 2]);
      n[1] += (S[u + 2] - S[w + 2]) * (S[u] + S[w]);
      n[2] += (S[u] - S[w]) * (S[u + 1] + S[w + 1]);
      edge += Math.hypot(S[w] - S[u], S[w + 1] - S[u + 1], S[w + 2] - S[u + 2]);
    }
    return edge ? Math.hypot(...n) / edge : 0;
  });
  // How far a point on patch j lies from that opening's edge.
  const fromEdge = (j: number, q: readonly number[]) => {
    const loop = closed.loops[j];
    let best = Infinity;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i] * 3, c = loop[(i + 1) % loop.length] * 3;
      const e = [S[c] - S[a], S[c + 1] - S[a + 1], S[c + 2] - S[a + 2]];
      const w = [q[0] - S[a], q[1] - S[a + 1], q[2] - S[a + 2]];
      const l2 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2] || 1;
      const k = Math.max(0, Math.min(1, (w[0] * e[0] + w[1] * e[1] + w[2] * e[2]) / l2));
      best = Math.min(best, Math.hypot(w[0] - e[0] * k, w[1] - e[1] * k, w[2] - e[2] * k));
    }
    return best;
  };
  for (let v = 0; v < HV; v++) {
    const p = [HP[v * 3], HP[v * 3 + 1], HP[v * 3 + 2]];
    const near = nearestClosed(p);
    if (!near) continue;
    let j = lidKey.get(key3(...near.tri));
    let onLid = near.at;
    // A window's patch spans it straight across, set back from a curved skin,
    // so behind a curved window the skin round it can be nearer: the patch
    // still counts if it is within half a wall as near.
    if (j === undefined) {
      const lidNear = nearestLid(p, near.d + 0.5 * wallAt(near.at));
      if (lidNear) j = lidKey.get(key3(...lidNear.tri));
      if (j !== undefined && closed.flatBottom[j]) j = undefined;
      if (j !== undefined && lidNear) onLid = lidNear.at;
    }
    // Behind a patch, and not right at its edge: each window's hole stays a
    // grid step inside the window, so the holes of two windows do not run
    // together behind a narrow pillar (the dividers below see to the rest).
    // Further in, and a window would end in a funnel: its cut runs a wall
    // straight in, and the inside's hole should start right there.
    if (j !== undefined && (closed.flatBottom[j] || fromEdge(j, onLid) >= h)) behind[v] = j;
    const t = wallAt(near.at);
    const d = p.map((q, c) => q - near.at[c]);
    const l = Math.hypot(...d);
    if (l < 1e-9) continue;
    if (d[0] * near.n[0] + d[1] * near.n[1] + d[2] * near.n[2] > 0) continue; // on the outer side (should not happen)
    for (let c = 0; c < 3; c++) HP[v * 3 + c] = near.at[c] + (d[c] / l) * t;
  }
  // Smooth inside: each corner of the inside moves part way to the middle of
  // its neighbours, and one that comes nearer the outside than the wall is
  // put back a wall away. The fine detail of the outside (panel lines, badges)
  // fades from the inside; the wall never comes out thinner.
  if (tune.smooth) {
    const HI = hollow.indices;
    const sum = new Float64Array(HV * 3), cnt = new Uint16Array(HV);
    for (let pass = 0; pass < tune.smooth * 4; pass++) {
      sum.fill(0);
      cnt.fill(0);
      for (let f = 0; f < HI.length; f += 3)
        for (let k = 0; k < 3; k++) {
          const a = HI[f + k], c2 = HI[f + ((k + 1) % 3)];
          for (let c = 0; c < 3; c++) {
            sum[a * 3 + c] += HP[c2 * 3 + c];
            sum[c2 * 3 + c] += HP[a * 3 + c];
          }
          cnt[a]++;
          cnt[c2]++;
        }
      for (let v = 0; v < HV; v++) {
        if (!cnt[v]) continue;
        const p = [0, 1, 2].map((c) => HP[v * 3 + c] * 0.5 + (sum[v * 3 + c] / cnt[v]) * 0.5);
        const near = nearestClosed(p);
        if (near) {
          const t = wallAt(near.at);
          const d = p.map((q, c) => q - near.at[c]);
          const l = Math.hypot(...d);
          const inward = d[0] * near.n[0] + d[1] * near.n[1] + d[2] * near.n[2] <= 0;
          if (l > 1e-9 && inward && l < t) for (let c = 0; c < 3; c++) p[c] = near.at[c] + (d[c] / l) * t;
          if (!inward) continue;
        }
        for (let c = 0; c < 3; c++) HP[v * 3 + c] = p[c];
      }
    }
  }

  // Behind a window (any opening but the underside) is also only what, seen
  // straight through it, lies inside its outline: so the hole is no wider
  // than the window.
  closed.loops.forEach((loop, j) => {
    if (closed.flatBottom[j]) return;
    const m = [0, 0, 0], n = [0, 0, 0];
    for (let i = 0; i < loop.length; i++) {
      const u = loop[i] * 3, w = loop[(i + 1) % loop.length] * 3;
      n[0] += (S[u + 1] - S[w + 1]) * (S[u + 2] + S[w + 2]);
      n[1] += (S[u + 2] - S[w + 2]) * (S[u] + S[w]);
      n[2] += (S[u] - S[w]) * (S[u + 1] + S[w + 1]);
      for (let c = 0; c < 3; c++) m[c] += S[u + c] / loop.length;
    }
    const nl = Math.hypot(...n);
    if (!nl) return;
    for (let c = 0; c < 3; c++) n[c] /= nl;
    // n points out through the opening: away from the body's middle.
    const mid = [0, 1, 2].map((c) => (b.min[c] + b.max[c]) / 2);
    if ((mid[0] - m[0]) * n[0] + (mid[1] - m[1]) * n[1] + (mid[2] - m[2]) * n[2] > 0) for (let c = 0; c < 3; c++) n[c] = -n[c];
    const e1 = Math.abs(n[0]) < 0.9 ? [0, -n[2], n[1]] : [n[2], 0, -n[0]];
    const l1 = Math.hypot(...e1);
    for (let c = 0; c < 3; c++) e1[c] /= l1;
    const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
    const flat = (q: ArrayLike<number>) => [(q[0] - m[0]) * e1[0] + (q[1] - m[1]) * e1[1] + (q[2] - m[2]) * e1[2], (q[0] - m[0]) * e2[0] + (q[1] - m[1]) * e2[1] + (q[2] - m[2]) * e2[2]];
    const outline = loop.map((v) => flat(S.subarray(v * 3, v * 3 + 3)));
    let deepest = 0, size = 0;
    for (const v of loop) {
      deepest = Math.max(deepest, Math.abs((S[v * 3] - m[0]) * n[0] + (S[v * 3 + 1] - m[1]) * n[1] + (S[v * 3 + 2] - m[2]) * n[2]));
      size = Math.max(size, Math.hypot(S[v * 3] - m[0], S[v * 3 + 1] - m[1], S[v * 3 + 2] - m[2]));
    }
    const t = wallAt(Array.from(S.subarray(loop[0] * 3, loop[0] * 3 + 3)));
    const reachIn = deepest + 2 * t + 4 * h;
    const inside = (q: number[]) => {
      let c = false;
      for (let i = 0, k = outline.length - 1; i < outline.length; k = i++) {
        const a = outline[i], d = outline[k];
        if (a[1] > q[1] !== d[1] > q[1] && q[0] < ((d[0] - a[0]) * (q[1] - a[1])) / (d[1] - a[1]) + a[0]) c = !c;
      }
      return c;
    };
    for (let v = 0; v < HV; v++) {
      const q = [HP[v * 3], HP[v * 3 + 1], HP[v * 3 + 2]];
      const depth = -((q[0] - m[0]) * n[0] + (q[1] - m[1]) * n[1] + (q[2] - m[2]) * n[2]);
      if (depth < -deepest || depth > reachIn) continue;
      const f2 = flat(q);
      if (Math.hypot(f2[0], f2[1]) > size) continue;
      // Behind the window: within its outline as well as nearer its patch.
      if (behind[v] === j && !inside(f2)) behind[v] = -1;
    }
  });
  // 3. Reopen. An opening stays open if the inside reaches behind its patch
  // (a few of its corners at least); the inside behind it goes.
  const reach = new Map<number, number>();
  for (let v = 0; v < HV; v++) if (behind[v] >= 0) reach.set(behind[v], (reach.get(behind[v]) ?? 0) + 1);
  // ...and it is at least a wall wide: a narrower one would only be a deep,
  // narrow slot, so it is closed (with a full wall behind its patch).
  const opens = (j: number) => j >= 0 && (reach.get(j) ?? 0) >= 3 && (closed.flatBottom[j] || width[j] >= wallAt(Array.from(S.subarray(closed.loops[j][0] * 3, closed.loops[j][0] * 3 + 3))));
  // Which opening each triangle of the inside goes for (-1: it stays).
  // Behind two different windows at once, a triangle stays, as a divider, so
  // the holes of two windows never become one; and so does every triangle
  // round a corner where triangles going for different windows meet (behind
  // a narrow pillar they can touch along an edge, or at one corner, that is
  // behind neither).
  const HF = hollow.indices.length / 3;
  const goes = new Int32Array(HF).fill(-1);
  for (let f = 0; f < HF; f++) {
    const tags = [behind[hollow.indices[f * 3]], behind[hollow.indices[f * 3 + 1]], behind[hollow.indices[f * 3 + 2]]].filter(opens);
    if (tags.length && tags.every((x) => x === tags[0])) goes[f] = tags[0];
  }
  {
    const at = new Int32Array(HV).fill(-1); // the window a corner's triangles go for; -2 for several
    for (let f = 0; f < HF; f++) {
      if (goes[f] < 0) continue;
      for (let q = 0; q < 3; q++) {
        const v = hollow.indices[f * 3 + q];
        at[v] = at[v] === -1 || at[v] === goes[f] ? goes[f] : -2;
      }
    }
    for (let f = 0; f < HF; f++) for (let q = 0; q < 3; q++) if (at[hollow.indices[f * 3 + q]] === -2) goes[f] = -1;
  }
  // The inside faces into the hollow: the other way round from the wrapped space.
  const kept: number[] = [];
  for (let f = 0; f < HF; f++) if (goes[f] < 0) kept.push(hollow.indices[f * 3], hollow.indices[f * 3 + 2], hollow.indices[f * 3 + 1]);
  let inner: Mesh = { positions: HP, indices: Uint32Array.from(kept) };
  inner = splitTouching(inner.positions, inner.indices, pairEdges(inner.indices, HV, inner.positions).twins);

  // All corners: the outside, the square cut's inner edge at each corner of an
  // opening, the patches' corners (for openings that stay closed), the inside.
  const { twins: rimTwins } = pairEdges(ST, V0);
  const loopOf = new Int32Array(V0).fill(-1);
  closed.loops.forEach((loop, j) => loop.forEach((v) => (loopOf[v] = j)));
  const rimList: number[] = [];
  const insetId = new Int32Array(V0).fill(-1);
  for (let e = 0; e < ST.length; e++)
    if (rimTwins[e] < 0) for (const v of [ST[e], ST[next(e)]]) if (insetId[v] < 0) (insetId[v] = V0 + rimList.length), rimList.push(v);
  const CV = C.length / 3;
  const IV0 = V0 + rimList.length; // the patches' extra corners (C beyond the outside's) follow
  const IV = IV0 + (CV - V0);
  const P = new Float32Array((IV + inner.positions.length / 3) * 3);
  P.set(S);
  rimList.forEach((v, k) => P.set(insetOf(v), (V0 + k) * 3));
  P.set(C.subarray(V0 * 3), IV0 * 3);
  P.set(inner.positions, IV * 3);
  const fromC = (v: number) => (v < V0 ? v : IV0 + (v - V0));
  const tri: number[] = Array.from(ST);
  // Openings that stay closed keep their patch (and the small gaps theirs).
  let shut = 0;
  const shutLoops = new Set<number>();
  closed.loops.forEach((_, j) => {
    if (!opens(j)) (shutLoops.add(j), shut++);
  });
  for (let f = F0; f < CT.length / 3; f++) {
    const j = closed.lidOf[f];
    if (j === -2 || shutLoops.has(j)) tri.push(fromC(CT[f * 3]), fromC(CT[f * 3 + 1]), fromC(CT[f * 3 + 2]));
  }
  // The square cut round every opening that opens: straight in from each open edge.
  const opensAt = (v: number) => loopOf[v] >= 0 && !shutLoops.has(loopOf[v]);
  for (let e = 0; e < ST.length; e++) {
    if (rimTwins[e] >= 0) continue;
    const a = ST[e], c = ST[next(e)];
    if (!opensAt(a) || !opensAt(c)) continue;
    tri.push(c, a, insetId[a], c, insetId[a], insetId[c]);
  }
  // Join each cut's inner edge to the edge of the inside next to it.
  const dist = (a: number, c: number) => Math.hypot(P[a * 3] - P[c * 3], P[a * 3 + 1] - P[c * 3 + 1], P[a * 3 + 2] - P[c * 3 + 2]);
  const len = (loop: number[]) => loop.reduce((s2, v, i) => s2 + dist(v, loop[(i + 1) % loop.length]), 0);
  const cutLoops = openLoops(ST, rimTwins).filter((l) => opensAt(l[0])).map((l) => l.map((v) => insetId[v]));
  const innerLoops = openLoops(inner.indices, pairEdges(inner.indices, inner.positions.length / 3, inner.positions).twins).map((l) => l.map((v) => v + IV));
  const gap = (from: number[], to: number[]) => {
    let s2 = 0, n = 0;
    const stride = Math.max(1, Math.floor(from.length / 32));
    for (let i = 0; i < from.length; i += stride, n++) {
      let m = Infinity;
      for (const w of to) m = Math.min(m, dist(from[i], w));
      s2 += m;
    }
    return s2 / n;
  };
  // A zip between loop A (running as the outside's open edges do) and B (an
  // edge of the inside, running the other way), walked together by share of length.
  const zip = (A: number[], Bin: number[]) => {
    const B = [...Bin].reverse();
    let k0 = 0, bd = Infinity;
    for (let k = 0; k < B.length; k++) {
      const d = dist(A[0], B[k]);
      if (d < bd) (bd = d), (k0 = k);
    }
    const Bs = [...B.slice(k0), ...B.slice(0, k0)];
    const share = (loop: number[]) => {
      const out = [0];
      let total = 0;
      for (let i = 1; i <= loop.length; i++) out.push((total += dist(loop[i - 1], loop[i % loop.length])));
      return out.map((x) => (total ? x / total : 0));
    };
    const n = A.length, m = Bs.length;
    // Two ways to walk the edges together, as steps along A (1) or along B (2):
    // by share of length, and the strip with the shortest lines across it
    // (every corner meets the nearest part of the other edge, however
    // different the two edges' lengths). The second is taken where it is
    // clearly better (a cut round wheel arches meeting a much shorter edge of
    // the inside); elsewhere the walk by share, whose even strip Make solid
    // also reads cleanly.
    const sa = share(A), sb = share(Bs);
    const even: number[] = [];
    for (let i = 0, k = 0; i < n || k < m; ) {
      if (i < n && (k >= m || sa[i + 1] <= sb[k + 1])) (even.push(1), i++);
      else (even.push(2), k++);
    }
    const cost = (moves: number[]) => {
      let c = 0;
      for (let q = 0, i = 0, k = 0; q < moves.length; q++) {
        if (moves[q] === 1) i++;
        else k++;
        c += dist(A[i % n], Bs[k % m]);
      }
      return c;
    };
    let moves = even;
    if (n * m <= 25e6) {
      const step = new Uint8Array((n + 1) * (m + 1));
      let row = new Float64Array(m + 1), prev = new Float64Array(m + 1);
      for (let i = 0; i <= n; i++) {
        [row, prev] = [prev, row];
        for (let k = 0; k <= m; k++) {
          if (!i && !k) {
            row[0] = 0;
            continue;
          }
          const viaA = i ? prev[k] + dist(A[i % n], Bs[k % m]) : Infinity;
          const viaB = k ? row[k - 1] + dist(A[i % n], Bs[k % m]) : Infinity;
          if (viaA <= viaB) (row[k] = viaA), (step[i * (m + 1) + k] = 1);
          else (row[k] = viaB), (step[i * (m + 1) + k] = 2);
        }
      }
      const short: number[] = [];
      for (let i = n, k = m; i || k; ) {
        const s2 = step[i * (m + 1) + k];
        short.push(s2);
        if (s2 === 1) i--;
        else k--;
      }
      short.reverse();
      // All of one edge from a single corner of the other (a tiny edge): that
      // corner would meet the same point twice, so not that one.
      const longest = [0, 0, 0];
      for (let q = 0, run = 0; q < 2 * short.length; q++) {
        const s2 = short[q % short.length];
        run = q && s2 === short[(q - 1) % short.length] ? run + 1 : 1;
        longest[s2] = Math.max(longest[s2], run);
      }
      if (longest[1] < n && longest[2] < m && cost(short) < 0.8 * cost(even)) moves = short;
    }
    for (let q = 0, i = 0, k = 0; q < moves.length; q++) {
      if (moves[q] === 1) {
        tri.push(A[(i + 1) % n], A[i % n], Bs[k % m]);
        i++;
      } else {
        tri.push(A[i % n], Bs[k % m], Bs[(k + 1) % m]);
        k++;
      }
    }
  };
  // Closed over with a fan round its middle (the loop given the way its own triangles run along it).
  const extra: number[] = [];
  const fan = (loop: number[]) => {
    const m = [0, 0, 0];
    for (const v of loop) for (let c = 0; c < 3; c++) m[c] += P[v * 3 + c] / loop.length;
    const id = P.length / 3 + extra.length / 3;
    extra.push(...m);
    for (let i = 0; i < loop.length; i++) tri.push(loop[(i + 1) % loop.length], loop[i], id);
  };
  // Which cuts each edge of the inside goes round. A cut no edge chose (its
  // hole merged with a neighbour's, behind a narrow pillar) goes with the
  // edge nearest it.
  const limitOf = (j: number) => thickest * 1.5 + 3 * h + 0.1 * len(cutLoops[j]);
  // Each cut goes with the edge of the inside nearest to it, seen from the
  // cut: several cuts can share one edge (behind narrow pillars their holes
  // merge), and small leftover edges no cut chose are holes, closed.
  const cutsOf = new Map<number, number[]>();
  cutLoops.forEach((cl, j) => {
    let bestK = -1, bd = Infinity;
    // Near both ways: the cut to the edge, and the edge back to the cut (a big
    // edge that only passes close by one side of a window is not its own).
    innerLoops.forEach((loop, k) => {
      const g = Math.max(gap(cl, loop), gap(loop, cl));
      if (g < bd) (bd = g), (bestK = k);
    });
    // Failing that, an edge the whole cut runs close along, even if that edge
    // goes on round another opening too (behind a pillar the holes of two
    // windows merge): the two cuts then share it.
    if (bestK < 0 || bd > limitOf(j))
      innerLoops.forEach((loop, k) => {
        const g = gap(cl, loop);
        if (g <= limitOf(j) && g < bd) (bd = g), (bestK = k);
      });
    if (bestK < 0 || bd > limitOf(j)) return fan(cl); // no inside to meet: the cut ends in a floor at its inner edge
    cutsOf.set(bestK, [...(cutsOf.get(bestK) ?? []), j]);
  });
  // The face between an edge of the inside and the several cuts it goes round,
  // laid flat along their facing and divided into triangles. False if that fails.
  const face = (B: number[], holes: number[][]) => layOut(B, holes, false) || layOut(B, holes, true);
  // Laid flat on their own plane, or (round) by direction as seen from a point
  // inside, for a hole that wraps round a corner of the cabin.
  const layOut = (B: number[], holes: number[][], round: boolean) => {
    const n = [0, 0, 0], m = [0, 0, 0];
    for (let i = 0; i < B.length; i++) {
      const u = B[i] * 3, w = B[(i + 1) % B.length] * 3;
      n[0] += (P[u + 1] - P[w + 1]) * (P[u + 2] + P[w + 2]);
      n[1] += (P[u + 2] - P[w + 2]) * (P[u] + P[w]);
      n[2] += (P[u] - P[w]) * (P[u + 1] + P[w + 1]);
      for (let c = 0; c < 3; c++) m[c] += P[u + c] / B.length;
    }
    const nl = Math.hypot(...n);
    if (!nl) return false;
    for (let c = 0; c < 3; c++) n[c] /= nl;
    const e1 = Math.abs(n[0]) < 0.9 ? [0, -n[2], n[1]] : [n[2], 0, -n[0]];
    const l1 = Math.hypot(...e1);
    for (let c = 0; c < 3; c++) e1[c] /= l1;
    const e2 = [n[1] * e1[2] - n[2] * e1[1], n[2] * e1[0] - n[0] * e1[2], n[0] * e1[1] - n[1] * e1[0]];
    let flat = (v: number) => new Vector2((P[v * 3] - m[0]) * e1[0] + (P[v * 3 + 1] - m[1]) * e1[1] + (P[v * 3 + 2] - m[2]) * e1[2], (P[v * 3] - m[0]) * e2[0] + (P[v * 3 + 1] - m[1]) * e2[1] + (P[v * 3 + 2] - m[2]) * e2[2]);
    if (round) {
      // The eye: the middle of the body's hollow side of these edges, a little way in.
      const all = [B, ...holes].flat();
      const mid = [0, 1, 2].map((c) => all.reduce((s2, v) => s2 + P[v * 3 + c], 0) / all.length);
      const bodyMid = [0, 1, 2].map((c) => (b.min[c] + b.max[c]) / 2);
      const d = [0, 1, 2].map((c) => mid[c] - bodyMid[c]);
      const dl = Math.hypot(...d) || 1;
      const look = d.map((x) => x / dl);
      const eye = mid.map((x, c) => x - look[c] * dl * 0.8);
      const f1 = Math.abs(look[0]) < 0.9 ? [0, -look[2], look[1]] : [look[2], 0, -look[0]];
      const fl = Math.hypot(...f1);
      for (let c = 0; c < 3; c++) f1[c] /= fl;
      const f2 = [look[1] * f1[2] - look[2] * f1[1], look[2] * f1[0] - look[0] * f1[2], look[0] * f1[1] - look[1] * f1[0]];
      flat = (v: number) => {
        const r = [0, 1, 2].map((c) => P[v * 3 + c] - eye[c]);
        const rl = Math.hypot(...r) || 1;
        const along = (r[0] * look[0] + r[1] * look[1] + r[2] * look[2]) / rl;
        const ang = Math.acos(Math.max(-1, Math.min(1, along)));
        const x = r[0] * f1[0] + r[1] * f1[1] + r[2] * f1[2], y = r[0] * f2[0] + r[1] * f2[1] + r[2] * f2[2];
        const xl = Math.hypot(x, y) || 1;
        return new Vector2((ang * x) / xl, (ang * y) / xl);
      };
    }
    const contour = B.map(flat);
    const inside = (q: Vector2) => {
      let c = false;
      for (let i = 0, k = contour.length - 1; i < contour.length; k = i++) {
        const a2 = contour[i], d = contour[k];
        if (a2.y > q.y !== d.y > q.y && q.x < ((d.x - a2.x) * (q.y - a2.y)) / (d.y - a2.y) + a2.x) c = !c;
      }
      return c;
    };
    const flatHoles = holes.map((hl) => hl.map(flat));
    if (!flatHoles.every((hl) => hl.every(inside))) {
      return false;
    }
    const list = [B, ...holes].flat();
    const pts = [contour, ...flatHoles].flat();
    const tris = ShapeUtils.triangulateShape(contour, flatHoles);
    if (tris.length !== list.length - 2 + 2 * holes.length) {
      return false;
    }
    // The inside's edge runs one way round the flat outline; the face's triangles run against it.
    const want = -Math.sign(ShapeUtils.area(contour));
    for (const [x, y, z] of tris) {
      const A2 = pts[x], B2 = pts[y], C2 = pts[z];
      const s2 = (B2.x - A2.x) * (C2.y - A2.y) - (B2.y - A2.y) * (C2.x - A2.x);
      if (Math.sign(s2) === want || s2 === 0) tri.push(list[x], list[y], list[z]);
      else tri.push(list[x], list[z], list[y]);
    }
    return true;
  };
  // The pieces of the inside no opening reaches (a hollow sealed off in a
  // thick part) go: that space stays solid, so nothing is trapped inside.
  const piece = new Int32Array(inner.positions.length / 3).fill(-1);
  {
    const { twins: it } = pairEdges(inner.indices, inner.positions.length / 3, inner.positions);
    const { part } = partsOf(inner.indices.length / 3, it);
    for (let f = 0; f < part.length; f++) for (let k = 0; k < 3; k++) piece[inner.indices[f * 3 + k]] = part[f];
  }
  // The inside's edges round the openings evened out a little along their
  // length: they come from the grid in steps, and a stepped edge folds the
  // strip that joins it to the cut. A point is not moved where that would
  // turn over a triangle of the inside next to it.
  {
    const Pb = P.slice();
    const facesAt = new Map<number, number[]>();
    for (const k of cutsOf.keys()) for (const v of innerLoops[k]) facesAt.set(v, []);
    for (let f = 0; f < inner.indices.length; f += 3)
      for (let q = 0; q < 3; q++) facesAt.get(inner.indices[f + q] + IV)?.push(f);
    const normal = (Q: Float32Array, f: number) => {
      const a = inner.indices[f] + IV, c = inner.indices[f + 1] + IV, d = inner.indices[f + 2] + IV;
      const u = [0, 1, 2].map((z) => Q[c * 3 + z] - Q[a * 3 + z]), w = [0, 1, 2].map((z) => Q[d * 3 + z] - Q[a * 3 + z]);
      return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    };
    const keepsFacing = (v: number) =>
      facesAt.get(v)!.every((f) => {
        const x = normal(Pb, f), y = normal(P, f);
        return x[0] * y[0] + x[1] * y[1] + x[2] * y[2] > 0;
      });
    for (const k of cutsOf.keys()) {
      const loop = innerLoops[k];
      for (let it = 0; it < 3; it++) {
        const copy = loop.map((v) => [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]]);
        loop.forEach((v, i) => {
          const a = copy[(i + loop.length - 1) % loop.length], c = copy[(i + 1) % loop.length], x = copy[i];
          const was = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]];
          for (let q = 0; q < 3; q++) P[v * 3 + q] = (2 * x[q] + a[q] + c[q]) / 4;
          if (!keepsFacing(v)) for (let q = 0; q < 3; q++) P[v * 3 + q] = was[q];
        });
      }
    }
  }
  const reached = new Set<number>();
  for (const k of cutsOf.keys()) reached.add(piece[innerLoops[k][0] - IV]);
  innerLoops.forEach((loop, k) => {
    if (!reached.has(piece[loop[0] - IV])) return;
    const cuts = cutsOf.get(k) ?? [];
    if (!cuts.length) return fan(loop);
    if (cuts.length === 1) return zip(cutLoops[cuts[0]], loop);
    if (face(loop, cuts.map((j) => cutLoops[j]))) return;
    // No clean layout: the nearest cut is joined, the others end in a floor.
    const near = cuts.reduce((x, y) => (gap(cutLoops[y], loop) < gap(cutLoops[x], loop) ? y : x));
    zip(cutLoops[near], loop);
    for (const j of cuts) if (j !== near) fan(cutLoops[j]);
  });

  // The inside, in a shuffled order: the grid makes its triangles in a regular
  // order, and tools that look at every so many triangles could miss a strip.
  {
    const Fi = inner.indices.length / 3;
    const order = Array.from({ length: Fi }, (_, i) => i);
    let seed = 1;
    for (let i = Fi - 1; i > 0; i--) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const j = seed % (i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const f of order) if (reached.has(piece[inner.indices[f * 3]])) tri.push(inner.indices[f * 3] + IV, inner.indices[f * 3 + 1] + IV, inner.indices[f * 3 + 2] + IV);
  }

  // Corners of the outside with no inside within a wall and a half: where the body stays solid.
  let solid = 0;
  if (inner.indices.length) {
    const toInner = nearestPoint(inner.positions, inner.indices);
    for (let v = 0; v < V0; v++) {
      const q = [S[v * 3], S[v * 3 + 1], S[v * 3 + 2]];
      const r = toInner(q, wallAt(q) * 1.6);
      if (!r || r.d > wallAt(q) * 1.6) solid++;
    }
  } else solid = V0;
  const all = new Float32Array(P.length + extra.length);
  all.set(P);
  all.set(extra, P.length);
  const cleaned = cleanFaces(tri).indices;
  const map = new Int32Array(all.length / 3).fill(-1);
  let count = 0;
  for (const v of cleaned) if (map[v] < 0) map[v] = count++;
  const out = new Float32Array(count * 3);
  for (let v = 0; v < map.length; v++) if (map[v] >= 0) out.set(all.subarray(v * 3, v * 3 + 3), map[v] * 3);
  return { positions: out, indices: Uint32Array.from(cleaned, (v) => map[v]), info: { cell: h, closed: shut, solid } };
}
