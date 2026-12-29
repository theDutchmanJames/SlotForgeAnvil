// Chop top and rake. In the car's frame (X along, growing towards the rear;
// Y across; Z up).
//
// Chop: the band of the windows, from the window line (`belt`) to the roof's
// edge (`top`), is squeezed so the roof comes down by `front` mm at the nose
// and `rear` mm at the tail (in between it goes from one to the other). What
// is below the window line stays put; the roof keeps its shape exactly and
// only moves down; the pillars get shorter, as when a real roof is chopped.
//
// Rake: the whole body then turns about the rear axle on the ground (`pivot`,
// model X), so the nose comes down by `rake` mm (minus: up).
//
// Points move but the triangles stay the same, so the mesh keeps its
// connectivity, and the same function moves the preview in the view.
import type { TapeSpot } from './tape.ts';
import type { Mesh } from './types.ts';

export interface ChopParams {
  /** Window line, Z in mm: below it nothing moves. */
  belt: number;
  /** The roof's edge, Z in mm: above it the roof moves down whole. */
  top: number;
  /** How far the roof comes down at the nose and at the tail, mm. */
  front: number;
  rear: number;
  /** How far the nose comes down, mm (minus: up). */
  rake: number;
  /** The rear axle, model X in mm: the body turns about it on the ground. */
  pivot: number;
  /** Anvil 2.0, Keep the windscreen's rake: how far the windscreen goes back per mm up; each point comes forward by this much per mm it comes down, so the windscreen keeps its angle. */
  lean?: number;
}
export interface ChopResult extends Mesh {
  info: { moved: number };
}

// untrusted: the fields come from the form or a saved project.
export function checkChop(p: any): ChopParams {
  for (const k of ['belt', 'top', 'front', 'rear', 'rake', 'pivot'])
    if (!Number.isFinite(p?.[k])) throw Error('Enter a number in every Chop top field.');
  if (p.top - p.belt < 1) throw Error('The roof edge must be at least 1 mm above the window line.');
  const room = p.top - p.belt - 0.5;
  for (const k of ['front', 'rear'])
    if (p[k] < -20 || p[k] > room)
      throw Error(`The roof can come down by at most ${Math.max(0, Math.floor(room * 10) / 10)} mm here (0.5 mm less than the window band), or go up by 20 mm.`);
  if (Math.abs(p.rake) > 20) throw Error('Rake the nose by no more than 20 mm up or down.');
  if (p.lean !== undefined && !(Number.isFinite(p.lean) && Math.abs(p.lean) <= 5)) throw Error('The windscreen lean is damaged: find the lines again.');
  return p;
}

/** How much of the way a point goes down near masking tape: 0 under it, 1 where it no longer tells, smooth between. The same numbers as the step (applyChopExact in engine/src/cuts.cpp). */
export function chopHold(p: ChopParams, tape: readonly TapeSpot[]): ((x: number, y: number, z: number) => number) | null {
  const most = Math.max(Math.abs(p.front), Math.abs(p.rear)), between = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const ease = between((2 * most * Math.hypot(1, p.lean ?? 0)) / (1 - Math.max(0, p.front, p.rear) / (p.top - p.belt)), 1.5, 25), rim = between(ease / 8, 0.2, 0.8);
  const spots = most > 0 ? tape.filter((s) => s.at[2] + s.r + rim > p.belt) : [];
  if (!spots.length) return null;
  // Every spot in each square (seen from above) that it reaches, so a point looks at a few of them only.
  const cell = 4, squares = new Map<number, TapeSpot[]>(), key = (i: number, j: number) => i * 65536 + j;
  for (const s of spots) {
    const far = s.r + rim + ease;
    for (let i = Math.floor((s.at[0] - far) / cell); i <= Math.floor((s.at[0] + far) / cell); i++)
      for (let j = Math.floor((s.at[1] - far) / cell); j <= Math.floor((s.at[1] + far) / cell); j++) squares.get(key(i, j))?.push(s) ?? squares.set(key(i, j), [s]);
  }
  return (x, y, z) => {
    let least = ease;
    for (const s of squares.get(key(Math.floor(x / cell), Math.floor(y / cell))) ?? []) least = Math.min(least, Math.hypot(x - s.at[0], y - s.at[1], z - s.at[2]) - s.r - rim);
    const t = Math.max(0, least) / ease;
    return t * t * (3 - 2 * t);
  };
}

/** A function that moves one point (x, y, z) in place in `out`, for these settings on a body from `noseX` to `tailX`. What is under the tape is not lowered; the rake turns it with the rest. */
export function chopMover(p: ChopParams, noseX: number, tailX: number, tape: readonly TapeSpot[] = []) {
  const band = p.top - p.belt,
    len = Math.max(1e-6, tailX - noseX),
    arm = Math.max(1, p.pivot - noseX),
    // The angle that brings the nose down by `rake`.
    angle = Math.asin(Math.max(-1, Math.min(1, p.rake / arm))),
    c = Math.cos(angle),
    s = Math.sin(angle),
    hold = chopHold(p, tape);
  return (out: Float32Array, i: number) => {
    const x = out[i];
    let z = out[i + 2];
    const t = Math.max(0, Math.min(1, (x - noseX) / len)),
      drop = p.front + (p.rear - p.front) * t;
    const z0 = z;
    if (drop && z > p.belt) z = z >= p.top ? z - drop : p.belt + ((z - p.belt) * (band - drop)) / band;
    // Keeping the windscreen's rake: forward as far as the pillar's slope says for the drop.
    let x1 = p.lean ? x - (z0 - z) * p.lean : x;
    if (hold && z !== z0) {
      const h = hold(x, out[i + 1], z0);
      x1 = x + (x1 - x) * h;
      z = z0 + (z - z0) * h;
    }
    out[i] = x1;
    if (angle) {
      const dx = x1 - p.pivot;
      out[i] = p.pivot + dx * c - z * s;
      z = dx * s + z * c;
    }
    out[i + 2] = z;
  };
}
