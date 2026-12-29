// Tabs that hold the body on the chassis, next to the posts: what their step is set with.
// The engine makes them and joins them to the side wall (engine/src/posts.cpp).
//   Screw tab: a flat tab sticking inwards from the side wall at chassis
//              mount height, with a screw hole, and two ribs above it.
//   Clip tab:  a tab down the inside of the side wall with a hook at the
//              bottom that snaps under the chassis edge.
//   AFX mount: for 1:64 (HO) AFX-style chassis: a block on the inside of the
//              side wall with a slot the chassis's own tab snaps into.
// And prism: a closed solid from an outline, for the glue tabs and the interior.
import { ShapeUtils, Vector2 } from 'three';
import { keepAllPoints } from './finish.ts';
import type { Vec2 } from './types.ts';

export const TAB_DEFAULTS = {
  screw: { width: 6, reach: 6, thick: 1.6, hole: 1.6, rib: 3 },
  clip: { width: 5, height: 6, hook: 0.8, hookHeight: 1.2, gap: 0.15, thick: 1.2 },
  // width and thick: the chassis tab's own size; engage: how far it goes into the mount.
  afx: { width: 3, thick: 2.5, engage: 1, cheek: 1, lip: 1.2, top: 1.5, gap: 0.15 },
};

export type ScrewTabSize = (typeof TAB_DEFAULTS)['screw'];
export type ClipTabSize = (typeof TAB_DEFAULTS)['clip'];
export type AfxMountSize = (typeof TAB_DEFAULTS)['afx'];

/** A prism as plain arrays: three numbers per corner, three corners per face. */
export interface PrismMesh {
  positions: number[];
  indices: number[];
}
/** Where a tab goes: its kind ('screw', 'clip' or 'afx'), where along the car, and which side (+1 right). */
export interface MountTab {
  kind: string;
  x: number;
  side: number;
}
export interface MountsParams {
  tabs?: MountTab[];
  screw?: Partial<ScrewTabSize>;
  clip?: Partial<ClipTabSize>;
  afx?: Partial<AfxMountSize>;
  base?: number | null;
  edge?: number | null;
  catchZ?: number | null;
  ground?: number;
}
// A closed prism: a 2D outline (with holes) swept from a0 to a1. put(u, v, a)
// gives the corner in the car frame. Faces point outwards.
export function prism(outline: Vec2[], holes: Vec2[][], a0: number, a1: number, put: (u: number, v: number, a: number) => readonly number[]): PrismMesh {
  const pos: number[] = [], idx: number[] = [];
  // Outline counter-clockwise, holes clockwise: then every side faces out.
  const area = (r: Vec2[]) => r.reduce((s, [u, v], i) => s + u * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * v, 0);
  if (area(outline) < 0) outline = [...outline].reverse();
  holes = holes.map((h) => (area(h) > 0 ? [...h].reverse() : h));
  const rings = [outline, ...holes];
  const flat = rings.flat();
  const base: number[] = [];
  for (const a of [a0, a1]) {
    base.push(pos.length / 3);
    for (const ring of rings) for (const [u, v] of ring) pos.push(...put(u, v, a));
  }
  const n = pos.length / 6;
  const tris = keepAllPoints(
    ShapeUtils.triangulateShape(outline.map(([u, v]) => new Vector2(u, v)), holes.map((h) => h.map(([u, v]) => new Vector2(u, v)))),
    rings.map((r) => r.length),
  );
  for (let [a, b, c] of tris) {
    const [pa, pb, pc] = [flat[a], flat[b], flat[c]];
    if ((pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0]) < 0) [b, c] = [c, b];
    // Counter-clockwise now: the far end faces +a, the near end -a.
    idx.push(a, c, b, a + n, b + n, c + n);
  }
  let off = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      const p = off + i, q = off + j;
      idx.push(p, q, q + n, p, q + n, p + n);
    }
    off += ring.length;
  }
  // Outwards: by the sign of the volume.
  let vol = 0;
  for (let f = 0; f < idx.length; f += 3) {
    const [a, b, c] = [idx[f] * 3, idx[f + 1] * 3, idx[f + 2] * 3];
    vol +=
      pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) -
      pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) +
      pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  if (vol < 0) for (let f = 0; f < idx.length; f += 3) [idx[f + 1], idx[f + 2]] = [idx[f + 2], idx[f + 1]];
  return { positions: pos, indices: idx };
}
