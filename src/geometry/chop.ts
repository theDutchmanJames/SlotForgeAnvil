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
import type { Mesh } from './types.ts';
import { bounds } from './bounds.ts';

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

/** A function that moves one point (x, y, z) in place in `out`, for these settings on a body from `noseX` to `tailX`. */
export function chopMover(p: ChopParams, noseX: number, tailX: number) {
  const band = p.top - p.belt,
    len = Math.max(1e-6, tailX - noseX),
    arm = Math.max(1, p.pivot - noseX),
    // The angle that brings the nose down by `rake`.
    angle = Math.asin(Math.max(-1, Math.min(1, p.rake / arm))),
    c = Math.cos(angle),
    s = Math.sin(angle);
  return (out: Float32Array, i: number) => {
    const x = out[i];
    let z = out[i + 2];
    const t = Math.max(0, Math.min(1, (x - noseX) / len)),
      drop = p.front + (p.rear - p.front) * t;
    const z0 = z;
    if (drop && z > p.belt) z = z >= p.top ? z - drop : p.belt + ((z - p.belt) * (band - drop)) / band;
    // Keeping the windscreen's rake: forward as far as the pillar's slope says for the drop.
    const x1 = p.lean ? x - (z0 - z) * p.lean : x;
    out[i] = x1;
    if (angle) {
      const dx = x1 - p.pivot;
      out[i] = p.pivot + dx * c - z * s;
      z = dx * s + z * c;
    }
    out[i + 2] = z;
  };
}

export function applyChop(mesh: Mesh, params: unknown): ChopResult {
  const p = checkChop(params),
    out = mesh.positions.slice(),
    b = bounds(mesh.positions),
    move = chopMover(p, b.min[0], b.max[0]);
  let moved = 0;
  for (let i = 0; i < out.length; i += 3) {
    const x = out[i],
      z = out[i + 2];
    move(out, i);
    if (out[i] !== x || out[i + 2] !== z) moved++;
  }
  return { positions: out, indices: mesh.indices, info: { moved } };
}
