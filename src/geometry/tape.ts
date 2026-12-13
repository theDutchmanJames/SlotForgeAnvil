// Masking tape: spots on the body (a point and a radius) that the tools after
// the Tape step leave alone. A tool that cuts keeps whatever lies inside a
// taped spot; a tool that moves the surface holds the taped corners still.
// The spots are kept in space, not as triangles, so they stay where they
// were put however earlier steps change the mesh.
import type { Mesh, Vec3 } from './types.ts';

/** One taped spot: a point on the body and a radius in mm. */
export interface TapeSpot {
  at: Vec3;
  r: number;
}
/** The tape a step sees: every spot of the Tape steps before it (null or empty without tape). */
export type Tape = readonly TapeSpot[] | null | undefined;
/** A signed distance field over space: f(p) for a point [x, y, z]. */
export type Field = (p: ArrayLike<number>) => number;

// The signed distance to the tape: below 0 inside a taped spot. Null without tape.
export function tapeField(tape: Tape): Field | null {
  if (!tape?.length) return null;
  const big = Math.max(...tape.map((s) => s.r));
  const cell = Math.max(big, 1e-3);
  const grid = new Map<string, TapeSpot[]>();
  const at = (x: number, y: number, z: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (const s of tape) {
    const k = at(...s.at);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push(s);
  }
  return (p) => {
    const i = Math.floor(p[0] / cell), j = Math.floor(p[1] / cell), k = Math.floor(p[2] / cell);
    let best = cell;
    for (let a = i - 1; a <= i + 1; a++)
      for (let b = j - 1; b <= j + 1; b++)
        for (let c = k - 1; c <= k + 1; c++) {
          const list = grid.get(`${a},${b},${c}`);
          if (!list) continue;
          for (const s of list) {
            const d = Math.hypot(p[0] - s.at[0], p[1] - s.at[1], p[2] - s.at[2]) - s.r;
            if (d < best) best = d;
          }
        }
    return best;
  };
}

// A cut's field (keep where f <= 0, as clip takes it) with the tape kept too.
export function keepTaped(f: Field, tape: Tape): Field {
  const t = tapeField(tape);
  return t ? (p) => Math.min(f(p), t(p)) : f;
}

// Which corners of a mesh lie under the tape: a Uint8Array, one per corner.
export function tapedCorners(positions: ArrayLike<number>, tape: Tape): Uint8Array {
  const t = tapeField(tape);
  const out = new Uint8Array(positions.length / 3);
  if (!t) return out;
  const p: Vec3 = [0, 0, 0];
  for (let v = 0; v < out.length; v++) {
    p[0] = positions[v * 3];
    p[1] = positions[v * 3 + 1];
    p[2] = positions[v * 3 + 2];
    if (t(p) <= 0) out[v] = 1;
  }
  return out;
}

// A step that only moved corners (the same mesh, moved): the taped ones go
// back where they were. Returns the mesh and how many corners were held.
export function holdTaped<M extends Mesh>(before: Mesh, after: M, tape: Tape): { mesh: M; held: number } {
  if (!tape?.length || after.positions.length !== before.positions.length || after.indices.length !== before.indices.length) return { mesh: after, held: 0 };
  const under = tapedCorners(before.positions, tape);
  let held = 0;
  let pos: Float32Array | null = null;
  for (let v = 0; v < under.length; v++) {
    if (!under[v]) continue;
    const o = v * 3;
    if (after.positions[o] === before.positions[o] && after.positions[o + 1] === before.positions[o + 1] && after.positions[o + 2] === before.positions[o + 2]) continue;
    pos ??= Float32Array.from(after.positions);
    pos[o] = before.positions[o];
    pos[o + 1] = before.positions[o + 1];
    pos[o + 2] = before.positions[o + 2];
    held++;
  }
  return { mesh: pos ? { ...after, positions: pos } : after, held };
}

// Faces wholly under the tape, as a Set of face numbers.
export function tapedFaces({ positions, indices }: { positions: ArrayLike<number>; indices: ArrayLike<number> }, tape: Tape): Set<number> {
  const under = tapedCorners(positions, tape);
  const out = new Set<number>();
  for (let f = 0; f < indices.length / 3; f++) if (under[indices[f * 3]] && under[indices[f * 3 + 1]] && under[indices[f * 3 + 2]]) out.add(f);
  return out;
}

// The squared distance from p to the triangle a b c (Ericson, Real-Time Collision Detection 5.1.5).
function triDist2(p: ArrayLike<number>, a: number[], b: number[], c: number[]): number {
  const sub = (u: ArrayLike<number>, v: ArrayLike<number>) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const dot = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  let q: number[];
  if (d1 <= 0 && d2 <= 0) q = a;
  else {
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
    if (d3 >= 0 && d4 <= d3) q = b;
    else {
      const vc = d1 * d4 - d3 * d2;
      if (vc <= 0 && d1 >= 0 && d3 <= 0) q = a.map((x, k) => x + ab[k] * (d1 / (d1 - d3)));
      else {
        const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
        if (d6 >= 0 && d5 <= d6) q = c;
        else {
          const vb = d5 * d2 - d1 * d6;
          if (vb <= 0 && d2 >= 0 && d6 <= 0) q = a.map((x, k) => x + ac[k] * (d2 / (d2 - d6)));
          else {
            const va = d3 * d6 - d5 * d4;
            if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
              const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
              q = b.map((x, k) => x + (c[k] - x) * w);
            } else {
              const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
              q = a.map((x, k) => x + ab[k] * v + ac[k] * w);
            }
          }
        }
      }
    }
  }
  const d = sub(p, q);
  return dot(d, d);
}

// Faces the tape touches (1), to show it: a corner under a spot, or (a big
// triangle, on a model with few) any part of the face within a spot.
export function touchedFaces({ positions: P, indices: I }: { positions: ArrayLike<number>; indices: ArrayLike<number> }, tape: Tape): Uint8Array {
  const F = I.length / 3;
  const out = new Uint8Array(F);
  if (!tape?.length) return out;
  const under = tapedCorners(P, tape);
  const big = Math.max(...tape.map((s) => s.r));
  const cell = Math.max(big, 1e-3);
  const grid = new Map<string, TapeSpot[]>();
  for (const s of tape) {
    const k = `${Math.floor(s.at[0] / cell)},${Math.floor(s.at[1] / cell)},${Math.floor(s.at[2] / cell)}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push(s);
  }
  for (let f = 0; f < F; f++) {
    const ia = I[f * 3] * 3, ib = I[f * 3 + 1] * 3, ic = I[f * 3 + 2] * 3;
    if (under[ia / 3] || under[ib / 3] || under[ic / 3]) {
      out[f] = 1;
      continue;
    }
    const a = [P[ia], P[ia + 1], P[ia + 2]], b = [P[ib], P[ib + 1], P[ib + 2]], c = [P[ic], P[ic + 1], P[ic + 2]];
    // (A triangle smaller than a spot shows by its corners.)
    if (Math.max(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]), Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2])) < big) continue;
    const lo = [0, 1, 2].map((k) => Math.floor((Math.min(a[k], b[k], c[k]) - big) / cell));
    const hi = [0, 1, 2].map((k) => Math.floor((Math.max(a[k], b[k], c[k]) + big) / cell));
    if ((hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1) > 1e5) continue;
    search: for (let x = lo[0]; x <= hi[0]; x++)
      for (let y = lo[1]; y <= hi[1]; y++)
        for (let z = lo[2]; z <= hi[2]; z++)
          for (const s of grid.get(`${x},${y},${z}`) ?? [])
            if (triDist2(s.at, a, b, c) <= s.r * s.r) {
              out[f] = 1;
              break search;
            }
  }
  return out;
}
