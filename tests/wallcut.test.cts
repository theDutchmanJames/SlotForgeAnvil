'use strict';
// The Eraser through the whole wall (engine/src/wallcut.cpp): cut straight on, the way the user looks, through that
// wall and no further. On a made-up hollow car: a cabin on pillars, doors under it, a scoop on the bonnet.
import type { Mesh, Vec3 } from '../src/geometry/types.ts';
import type { AreaMark } from '../src/geometry/drawnarea.ts';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { built, engineStep, engineClient, engineCheck, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { trianglesOf }: typeof import('../src/geometry/drawnarea.ts') = require('../src/geometry/drawnarea.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
after(() => stopEngine());
const skip = !built && 'engine not built';

/** A block from low to high, its top this much narrower on each side (x, y). */
const block = ([x0, y0, z0]: Vec3, [x1, y1, z1]: Vec3, dx = 0, dy = 0): Vec3[] => [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0 + dx, y0 + dy, z1], [x1 - dx, y0 + dy, z1], [x1 - dx, y1 - dy, z1], [x0 + dx, y1 - dy, z1]];
/**
 * 100 long, 40 wide, walls of 1.2: a lower body 20 high, a cabin on it from x = 30 to 80 with its roof at 34, leaning in,
 * a windscreen, a rear window and two side windows with a pillar between them; a scoop 3 high on the bonnet, its front
 * upright, open below as the bonnet is; a rib 0.8 thick 2 under the roof.
 */
let made: Promise<Mesh> | null = null;
const car = () => (made ??= (async () => {
  const c = engineClient(), hulls = (list: Vec3[][]) => c.hulls(Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => i * 8)));
  const W = 1.2, out = [block([0, -20, 0], [100, 20, 20]), block([30, -19, 19], [80, 19, 34], 8, 4), block([10, -5, 19], [24, 5, 23])];
  const hollow = [block([W, -20 + W, -1], [100 - W, 20 - W, 20 - W]), block([30 + W, -19 + W, 18], [80 - W, 19 - W, 34 - W], 8, 4), block([10 + W, -5 + W, 18], [24 - W, 5 - W, 23 - W])];
  const windows = [block([20, -12, 22], [40, 12, 32]), block([72, -12, 22], [90, 12, 32]), block([41, -30, 22], [53, 30, 31]), block([56, -30, 22], [68, 30, 31])];
  const body = await c.union([await c.subtract(await c.union(await hulls(out)), await hulls([...hollow, ...windows])), ...(await hulls([block([45, -10, 30], [60, 10, 30.8]), block([50, -1, 30.5], [51, 1, 33.5])]))]);
  const m = await c.mesh(body);
  return { positions: Float32Array.from(m.positions), indices: m.triangles };
})());
const down: Vec3 = [0, 0, -1], left: Vec3 = [0, -1, 0];
const top = (x0: number, y0: number, x1: number, y1: number, more: Partial<AreaMark> = {}): AreaMark => ({ line: [x0, y0, 60, x1, y0, 60, x1, y1, 60, x0, y1, 60], view: [...down], ...more });
const side = (x0: number, z0: number, x1: number, z1: number, more: Partial<AreaMark> = {}): AreaMark => ({ line: [x0, 60, z0, x1, 60, z0, x1, 60, z1, x0, 60, z1], view: [...left], ...more });
const cut = (m: Mesh, marks: AreaMark[], more: object = {}, ctx: object = {}) => engineStep(m, 'delete', { marks, wall: true, ...more }, ctx as never);
/** Closed, in one piece, and no surface that goes through another. */
async function whole(r: Mesh, parts = 1) {
  const s = meshStats(r);
  assert.deepEqual([s.openEdges, s.parts], [0, parts]);
  assert.equal((await engineCheck(r)).crossing, 0);
}
/** Every corner of `now` that `was` does not have. */
const fresh = (was: Mesh, now: Mesh): Vec3[] => {
  const all = new Set<string>(), out: Vec3[] = [];
  for (let i = 0; i < was.positions.length; i += 3) all.add(was.positions.subarray(i, i + 3).join());
  for (let i = 0; i < now.positions.length; i += 3) if (!all.has(now.positions.subarray(i, i + 3).join())) out.push([...now.positions.subarray(i, i + 3)] as Vec3);
  return out;
};

test('the whole roof goes with its pillars and the rib under it, and the doors stay', { skip }, async () => {
  const m = await car(), r = await cut(m, [top(25, -17, 85, 17)]);
  await whole(r);
  const look = rayCaster(r.positions, r.indices);
  for (let x = 32; x <= 78; x += 2) for (let y = -16.5; y <= 16.5; y += 1.5) assert.ok(!(look([x, y, 60], down) < 40 - 0.01), `something stands at ${x}, ${y}: ${60 - look([x, y, 60], down)}`);
  // The doors: whole up to the sill, and nothing beside the line moved.
  for (const y of [-19.5, 19.5]) assert.ok(Math.abs(look([60, y, 60], down) - 40) < 0.01);
  for (const p of fresh(m, r)) assert.ok(p[0] > 24.6 && p[0] < 85.4 && Math.abs(p[1]) < 17.41, `${p}`);
});
test('a pillar goes from the side it was drawn on; the other side of the car stays whole', { skip }, async () => {
  const m = await car(), r = await cut(m, [side(51, 23, 58, 30)]), both = await cut(m, [side(51, 23, 58, 30, { both: true })]);
  await whole(r), await whole(both);
  const one = rayCaster(r.positions, r.indices), two = rayCaster(both.positions, both.indices);
  assert.equal(two([54.5, 60, 26], left), Infinity);
  assert.ok(one([54.5, 60, 26], left) > 70, 'the near one is gone, the far one is not');
  assert.ok(fresh(m, r).every((p) => p[1] > 0));
  // Straight from the drawing: at x = 51 and 58 there was window.
  assert.ok(fresh(m, r).every((p) => p[2] > 22.99 && p[2] < 30.01));
});
test('over the front of a scoop nothing is left of the step, and only what was drawn is gone', { skip }, async () => {
  const m = await car();
  for (const marks of [[top(6, -8, 18, 0)], [{ at: [8, -4, 20, 9, -4, 20, 10.5, -4, 23, 12, -4, 23, 14, -4, 23], r: 3, view: [...down] }]] as AreaMark[][]) {
    const r = await cut(m, marks);
    await whole(r);
    const look = rayCaster(r.positions, r.indices);
    for (const [x, y] of [[7, -4], [9.5, -4], [10.3, -4], [10.9, -3.5], [12, -4], [14, -4.4]] as const) assert.equal(look([x, y, 60], down), Infinity, `open at ${x}, ${y}`);
    assert.ok(Math.abs(look([14, 2, 60], down) - 37) < 1e-3 && Math.abs(look([5.5, 5, 60], down) - 40) < 1e-3);
  }
});
test('the edge is where it was drawn, straight and in perspective, through the wall as well', { skip }, async () => {
  const m = await car();
  // The line lies 60 up and the eye at 100: on the bonnet, 80 below it, all is twice as large.
  const r = await cut(m, [{ line: [24, 12, 60, 26, 12, 60, 26, 15, 60, 24, 15, 60], view: [...down], eye: [20, 10, 100] }]);
  await whole(r);
  const at = (z: number) => fresh(m, r).filter((p) => Math.abs(p[2] - z) < 1e-3);
  assert.ok(at(20).length > 3);
  for (const p of at(20)) assert.ok(Math.min(...[28, 32].map((x) => Math.abs(p[0] - x)), ...[14, 20].map((y) => Math.abs(p[1] - y))) < 0.05, `${p}`);
  // (on the underside, a little further from the eye, a little larger)
  for (const p of at(18.8)) assert.ok(Math.min(...[28, 32].map((x) => Math.abs(p[0] - 20 - (x - 20) * 1.015)), ...[14, 20].map((y) => Math.abs(p[1] - 10 - (y - 10) * 1.015))) < 0.05, `${p}`);
});
test('a brush goes square through a wall that turns, and a blade too thin to print does not stay', { skip }, async () => {
  const m = await car();
  // Over the edge of the bonnet and down its side.
  const at = [[5, 12, 20], [5, 14, 20], [5, 16, 20], [5, 18, 20], [5, 20, 19], [5, 20, 17], [5, 20, 15], [5, 20, 13]].flat();
  const r = await cut(m, [{ at, r: 2.5, view: [0, -Math.SQRT1_2, -Math.SQRT1_2] }]);
  await whole(r);
  const look = rayCaster(r.positions, r.indices);
  assert.equal(look([5, 13, 60], down), Infinity), assert.ok(look([5, 60, 14], left) > 70), assert.ok(Math.abs(look([5, 60, 10], left) - 40) < 0.01);
  // A line 0.2 mm from the edge of a side window: that thread goes along.
  const edge = await cut(m, [side(40, 31.2, 54, 33)]);
  await whole(edge);
  assert.equal(rayCaster(edge.positions, edge.indices)([47, 60, 31.1], left) > 70, true);
});
test('how thick a wall it may go through is a setting', { skip }, async () => {
  const m = await car();
  await assert.rejects(cut(m, [top(2, 19, 25, 19.9)]), /no wall of 5\.0 mm or less behind most of this area/);
  const deep = await cut(m, [top(2, 18, 25, 21)], { wallMax: 30 });
  await whole(deep), assert.equal(rayCaster(deep.positions, deep.indices)([10, 19.5, 60], down), Infinity);
  await assert.rejects(cut(m, [top(2, 5, 25, 9)], { wallMax: 0 }), /how thick a wall/);
  // Too thick nearly everywhere: said after a look, not after making a solid of it all in every direction.
  const P = m.positions, all = trianglesOf(m, Array.from({ length: m.indices.length / 3 }, (_, f) => f).filter((f) => [0, 1, 2].every((k) => P[m.indices[f * 3 + k]! * 3 + 2]! > 28)));
  const took = async (wallMax: number) => { const from = performance.now(); await cut(m, [{ area: all }], { wallMax }).then(() => {}, () => {}); return performance.now() - from; };
  const made = await took(5), refused = await took(0.3);
  assert.ok(refused < made / 2, `${Math.round(refused)} ms to say no, ${Math.round(made)} to do it`);
});
test('taken away from, and round masking tape', { skip }, async () => {
  const m = await car();
  // A bridge stays where the brush took it off the area again.
  const bridge = await cut(m, [top(2, 8, 28, 16), { ...top(12, 7, 16, 17), off: true }]), look = rayCaster(bridge.positions, bridge.indices);
  await whole(bridge), assert.ok(Math.abs(look([14, 12, 60], down) - 40) < 1e-3), assert.equal(look([10, 12, 60], down), Infinity), assert.equal(look([18, 12, 60], down), Infinity);
  // What comes loose goes along, but not what the tape holds.
  const ring = await cut(m, [top(2, 8, 28, 16), { ...top(12, 10, 16, 14), off: true }]);
  await whole(ring);
  const held = await cut(m, [top(2, 8, 28, 16)], {}, { tape: [{ at: [14, 12, 20], r: 2 }] });
  await whole(held, 2), assert.match(held.info.warnings.join(), /hangs loose now/);
});
test('picked triangles, all but these, and only what lies over the plane the view was cut at', { skip }, async () => {
  // The roof as the body has it: its flat top, on large triangles.
  const m = await car(), roof: number[] = [], P = m.positions, T = m.indices;
  for (let f = 0; f < T.length; f += 3) if ([0, 1, 2].every((k) => Math.abs(P[T[f + k]! * 3 + 2]! - 34) < 1e-4)) roof.push(f / 3);
  const area = trianglesOf(m, roof), off = await cut(m, [{ area }]);
  await whole(off), assert.ok(rayCaster(off.positions, off.indices)([55, 6, 60], down) > 60, 'the roof is open');
  const only = await cut(m, [{ area, rest: true }]), s = meshStats(only);
  // (at its edge it goes over into the sides: there a little more of them)
  await whole(only), assert.ok(s.bounds.min[2]! > 28 && Math.abs(s.bounds.max[2]! - 34) < 1e-3), assert.ok(Math.abs(rayCaster(only.positions, only.indices)([55, 5, 0], [0, 0, 1]) - 32.8) < 1e-3, 'not the rib under it');
  // Looked at with the front cut open: what is before that plane stays.
  const half = await cut(m, [top(35, -10, 75, 10, { clip: [1, 0, 0, -55] })]), look = rayCaster(half.positions, half.indices);
  await whole(half), assert.ok(Math.abs(look([54.5, 5, 60], down) - 26) < 1e-3), assert.ok(Math.abs(look([55.5, 5, 60], down) - 29.2) < 1e-3, 'open down to the rib, a wall of its own');
});
