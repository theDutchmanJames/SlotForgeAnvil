'use strict';
// Test shapes shared by several test files.
import type { Mesh, Vec3 } from '../src/geometry/types.ts';

function box(sx: number, sy: number, sz: number, n = 8): Mesh {
  const pos: number[] = [], idx: number[] = [], key = new Map<string, number>();
  const vert = (x: number, y: number, z: number) => {
    const k = `${x},${y},${z}`;
    if (!key.has(k)) {
      key.set(k, pos.length / 3);
      pos.push(x, y, z);
    }
    return key.get(k)!;
  };
  const face = (o: Vec3, u: Vec3, v: Vec3) => {
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const p = (a: number, b: number) => vert(...(o.map((x, k) => x + (u[k] * a) / n + (v[k] * b) / n) as Vec3));
        const a = p(i, j), b = p(i + 1, j), c = p(i + 1, j + 1), d = p(i, j + 1);
        idx.push(a, b, c, a, c, d);
      }
  };
  face([0, 0, 0], [0, sy, 0], [sx, 0, 0]);
  face([0, 0, sz], [sx, 0, 0], [0, sy, 0]);
  face([0, 0, 0], [sx, 0, 0], [0, 0, sz]);
  face([0, sy, 0], [0, 0, sz], [sx, 0, 0]);
  face([0, 0, 0], [0, 0, sz], [0, sy, 0]);
  face([sx, 0, 0], [0, sy, 0], [0, 0, sz]);
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}
// A hollow box built directly: the outside (sides and top) from z = floor up to sz,
// the inside a wall in (its faces turned towards the hollow), and a ring joining them
// at the floor, so it is open underneath and closed everywhere else. Every corner is
// made by one function, so the outside, the inside and the ring share them exactly.
function hollowBox(sx: number, sy: number, sz: number, n: number, wall: number, floor: number, y0 = -sy / 2): Mesh {
  const pos: number[] = [], idx: number[] = [], key = new Map<string, number>();
  const pt = (o: Vec3, u: Vec3, v: Vec3, a: number, b: number) => {
    const p = o.map((x, k) => x + (u[k] * a) / n + (v[k] * b) / n) as Vec3;
    const k = p.join(',');
    if (!key.has(k)) key.set(k, pos.length / 3), pos.push(...p);
    return key.get(k)!;
  };
  const face = (o: Vec3, u: Vec3, v: Vec3, flip: boolean) => {
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const a = pt(o, u, v, i, j), b = pt(o, u, v, i + 1, j), c = pt(o, u, v, i + 1, j + 1), d = pt(o, u, v, i, j + 1);
        if (flip) idx.push(a, c, b, a, d, c);
        else idx.push(a, b, c, a, c, d);
      }
  };
  // a box's sides and top (no bottom), from (x, y, floor) sized w × d × h
  const sides = (x: number, y: number, w: number, d: number, h: number, flip: boolean) => {
    face([x, y, floor + h], [w, 0, 0], [0, d, 0], flip);
    face([x, y, floor], [w, 0, 0], [0, 0, h], flip);
    face([x, y + d, floor], [0, 0, h], [w, 0, 0], flip);
    face([x, y, floor], [0, 0, h], [0, d, 0], flip);
    face([x + w, y, floor], [0, d, 0], [0, 0, h], flip);
    // the bottom edge, walked the same way for the outside and the inside
    const loop: number[] = [];
    for (let i = 0; i < n; i++) loop.push(pt([x, y, floor], [w, 0, 0], [0, 0, h], i, 0));
    for (let i = 0; i < n; i++) loop.push(pt([x + w, y, floor], [0, d, 0], [0, 0, h], i, 0));
    for (let i = 0; i < n; i++) loop.push(pt([x + w, y + d, floor], [-w, 0, 0], [0, 0, h], i, 0));
    for (let i = 0; i < n; i++) loop.push(pt([x, y + d, floor], [0, -d, 0], [0, 0, h], i, 0));
    return loop;
  };
  const outer = sides(0, y0, sx, sy, sz - floor, false);
  const inner = sides(wall, y0 + wall, sx - 2 * wall, sy - 2 * wall, sz - floor - wall, true);
  for (let i = 0; i < outer.length; i++) {
    const j = (i + 1) % outer.length;
    idx.push(outer[i]!, inner[i]!, inner[j]!, outer[i]!, inner[j]!, outer[j]!);
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}
// A 100 × 40 × 30 shell, 1 mm wall, open underneath (floor at 0.5), centred on Y = 0.
const shell = (n = 16) => hollowBox(100, 40, 30, n, 1, 0.5);

/** What `require('./shapes.cts')` returns. */
export type ShapesModule = { box: typeof box; shell: typeof shell; hollowBox: typeof hollowBox };
module.exports = { box, shell, hollowBox };
