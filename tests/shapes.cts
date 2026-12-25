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

/**
 * A made-up car, 128 × 50 × 37, nose at -X, solid: a lower body and a cabin, with
 * wheel wells cut in and the windows sunk 0.4 mm. As convex pieces, each a list of
 * corners: `add` joined together, then `cut` taken off.
 */
function carPieces(): { add: Vec3[][]; cut: { windows: Record<string, Vec3[]>; wells: Vec3[][]; floor: Vec3[] } } {
  // An oval cross-section (half width w, from z0 to z1, square-ish) at x.
  const ring = (x: number, w: number, z0: number, z1: number, n = 40): Vec3[] =>
    Array.from({ length: n }, (_, i) => {
      const a = ((i + 0.5) / n) * 2 * Math.PI, c = Math.cos(a), s = Math.sin(a);
      return [x, w * Math.sign(c) * Math.abs(c) ** 0.45, (z0 + z1) / 2 + ((z1 - z0) / 2) * Math.sign(s) * Math.abs(s) ** 0.45];
    });
  const lower = [...ring(-64, 20, 3, 14), ...ring(-58, 24, 1, 17), ...ring(-20, 25, 1, 21), ...ring(30, 25, 1, 21), ...ring(58, 24, 1, 19), ...ring(64, 20, 3, 16)];
  // The cabin: a sloping box; its side leans in, the screens lean back.
  const [zLow, zTop] = [18, 37];
  const cabin: Vec3[] = [];
  for (const y of [-1, 1]) for (const [x, w, z] of [[-26, 23, zLow], [36, 23, zLow], [-11, 17.5, zTop - 1.5], [22, 17.5, zTop - 1.5], [-8, 15, zTop], [19, 15, zTop]]) cabin.push([x!, y * w!, z!]);
  // Where a face of the cabin is, at a share t (0 low, 1 at the roof) of its height.
  const at = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const pane = (c: Vec3[], n: Vec3): Vec3[] => c.flatMap((p) => [p.map((v, k) => v + 3 * n[k]!) as Vec3, p.map((v, k) => v - 0.4 * n[k]!) as Vec3]);
  const unit = (v: Vec3): Vec3 => v.map((c) => c / Math.hypot(...v)) as Vec3;
  const h = zTop - 1.5 - zLow, windows: Record<string, Vec3[]> = {};
  const end = (x0: number, x1: number, dir: number) =>
    pane([-1, 1].flatMap((s) => [[x0, s * 23, 0.3], [x1, s * 17.5, 0.88]].map(([, , t], i) => { const p = at([x0, s * 23, zLow], [x1, s * 17.5, zTop - 1.5], t!); return [p[0], p[1] - s * (i ? 2.5 : 3), p[2]] as Vec3; })), unit([dir * h, 0, Math.abs(x1 - x0)]));
  windows.screen = end(-26, -11, -1);
  windows.rear = end(36, 22, 1);
  for (const s of [-1, 1]) {
    const n = unit([0, s * h, 5.5]);
    const side = (x: number, t: number): Vec3 => [x, s * (23 - 5.5 * t), zLow + h * t];
    windows['door' + (s < 0 ? '-' : '+')] = pane([side(-15, 0.3), side(-6, 0.86), side(6, 0.86), side(6, 0.3)], n);
    windows['back' + (s < 0 ? '-' : '+')] = pane([side(9, 0.3), side(9, 0.86), side(19, 0.86), side(26, 0.3)], n);
  }
  const wells = [-38, 38].flatMap((x) => [-1, 1].map((s) => Array.from({ length: 96 }, (_, i): Vec3 => { const a = (i >> 1) / 48 * 2 * Math.PI; return [x + 10 * Math.cos(a), s * (i & 1 ? 30 : 14), 5 + 10 * Math.sin(a)]; })));
  const floor: Vec3[] = [-80, 80].flatMap((x) => [-40, 40].flatMap((y) => [-10, 1.5].map((z): Vec3 => [x, y, z])));
  return { add: [lower, cabin], cut: { windows, wells, floor } };
}

/** What `require('./shapes.cts')` returns. */
export type ShapesModule = { box: typeof box; shell: typeof shell; hollowBox: typeof hollowBox; carPieces: typeof carPieces };
module.exports = { box, shell, hollowBox, carPieces };
