'use strict';
// What a selection takes along on the other side of the car with Mirror on (geometry/mirrormap.ts).
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { mirrorTwins }: typeof import('../src/geometry/mirrormap.ts') = require('../src/geometry/mirrormap.ts');

/** The nearest across the line that faces the mirrored way, looked for among all. */
const slowly = (c: Float32Array, n: Float32Array, reach: number, f: number) => {
  let best = -1, near = reach * reach;
  for (let g = 0; g < c.length / 3; g++) {
    if (n[g * 3]! * n[f * 3]! - n[g * 3 + 1]! * n[f * 3 + 1]! + n[g * 3 + 2]! * n[f * 3 + 2]! < 0.5) continue;
    const d = (c[g * 3]! - c[f * 3]!) ** 2 + (c[g * 3 + 1]! + c[f * 3 + 1]!) ** 2 + (c[g * 3 + 2]! - c[f * 3 + 2]!) ** 2;
    if (d < near) (near = d), (best = g);
  }
  return best;
};

test('each triangle finds the nearest one across the line that faces the mirrored way, or none', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // Places on two sides of a car, the second a little off; some on one side only, some turned the other way.
  const c: number[] = [], n: number[] = [];
  for (let i = 0; i < 1500; i++) {
    const p = [rnd() * 100, rnd() * 20, rnd() * 30], w = [rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], l = Math.hypot(...w);
    c.push(...p), n.push(...w.map((v) => v / l));
    if (i % 5 === 0) continue;
    c.push(p[0]! + (rnd() - 0.5) * 0.4, -p[1]! + (rnd() - 0.5) * 0.4, p[2]!), n.push(w[0]! / l, (i % 7 ? -1 : 1) * (w[1]! / l), w[2]! / l);
  }
  const C = Float32Array.from(c), N = Float32Array.from(n);
  for (const reach of [0.4, 3, 40]) {
    const twin = mirrorTwins(C, N, reach);
    let none = 0;
    for (let f = 0; f < C.length / 3; f++) none += +(twin(f) < 0), assert.equal(twin(f), slowly(C, N, reach, f), `triangle ${f}, within ${reach}`);
    assert.ok(reach === 40 ? none === 0 : none > 0);
  }
});

test('on a heavy car a small selection has its other side at once', () => {
  // 600,000 triangles: a sheet over the whole car, 100 of them asked for.
  const F = 6e5, C = new Float32Array(F * 3), N = new Float32Array(F * 3);
  for (let f = 0; f < F; f++) (C[f * 3] = (f % 1000) * 0.2), (C[f * 3 + 1] = Math.floor(f / 1000) * 0.13 - 39), (C[f * 3 + 2] = 20 + (f % 2)), (N[f * 3 + 2] = 1);
  const all = process.cpuUsage(), sorted = Float64Array.from(C).sort().length, once = process.cpuUsage(all).user, from = process.cpuUsage(), twin = mirrorTwins(C, N, 3);
  for (let f = 3e5; f < 3e5 + 100; f++) assert.ok(twin(f) >= 0);
  assert.ok(sorted > 0 && process.cpuUsage(from).user < 3 * once, 'no more work than sorting the corners a few times');
});
