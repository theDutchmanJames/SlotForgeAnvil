'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applyChop, checkChop }: typeof import('../src/geometry/chop.ts') = require('../src/geometry/chop.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');

// Points standing for a car side-on: a sill at z 2, a window line at 10,
// a pillar point at 14, the roof at 20 and 21; nose at x 0, tail at x 100.
const car = () => ({
  positions: Float32Array.from([
    0, 0, 2, // 0 nose, low
    50, 0, 10, // 1 on the window line
    50, 0, 14, // 2 halfway up a pillar
    20, 0, 20, // 3 roof, front
    80, 0, 21, // 4 roof, rear
    100, 0, 2, // 5 tail, low
  ]),
  indices: Uint32Array.from([0, 1, 2, 3, 4, 5]),
});
const base = { belt: 10, top: 18, front: 0, rear: 0, rake: 0, pivot: 75 };
const at = (m: { positions: Float32Array }, v: number) => [...m.positions.subarray(v * 3, v * 3 + 3)].map((x) => Math.round(x * 1000) / 1000);

test('chop: the roof comes down whole, the pillars get shorter, nothing below the window line moves', () => {
  const r = applyChop(car(), { ...base, front: 4, rear: 4 });
  assert.deepEqual(at(r, 0), [0, 0, 2], 'the sill stays');
  assert.deepEqual(at(r, 1), [50, 0, 10], 'the window line stays');
  // Halfway up the band (14 of 10–18) of a band squeezed from 8 to 4 mm: 12.
  assert.deepEqual(at(r, 2), [50, 0, 12], 'the pillar is squeezed');
  assert.deepEqual(at(r, 3), [20, 0, 16], 'the roof comes down 4 mm');
  assert.deepEqual(at(r, 4), [80, 0, 17], 'all of it');
  assert.equal(r.info.moved, 3);
});

test('chop: front and rear can differ, for a slanted roof', () => {
  const r = applyChop(car(), { ...base, front: 6, rear: 2 });
  // Roof points at 20% and 80% of the length: 6 − 4·0.2 = 5.2 and 6 − 4·0.8 = 2.8.
  assert.equal(at(r, 3)[2], 14.8);
  assert.equal(at(r, 4)[2], 18.2);
});

test('rake: the body turns about the rear axle on the ground, the nose comes down by the rake', () => {
  const m = { positions: Float32Array.from([0, 0, 0, 75, 0, 0, 100, 0, 0]), indices: Uint32Array.from([0, 1, 2]) };
  const r = applyChop(m, { ...base, rake: 3 });
  assert.ok(Math.abs(at(r, 0)[2] + 3) < 1e-3, `the nose comes down 3 mm (${at(r, 0)})`);
  assert.deepEqual(at(r, 1), [75, 0, 0], 'the axle stays put');
  assert.ok(at(r, 2)[2] > 0.9 && at(r, 2)[2] < 1.1, 'behind the axle it goes up a little');
});

test('chop: settings that cannot work are refused', () => {
  assert.throws(() => checkChop({ ...base, front: 8 }), /at most 7\.5/);
  assert.throws(() => checkChop({ ...base, top: 10.5 }), /at least 1 mm above/);
  assert.throws(() => checkChop({ ...base, rake: 25 }), /20 mm/);
  assert.throws(() => checkChop({ ...base, rear: NaN }), /every Chop top field/);
  assert.doesNotThrow(() => checkChop({ ...base, front: 7.5 }));
});

test('a project with a chop saves as version 10', () => {
  assert.equal(fileVersion({ steps: [{ id: 'a', type: 'chop', enabled: true, params: base }] }), 10);
});

test('chop: what is under masking tape (a rear wing) stays where it is', () => {
  const steps = [
    { id: 't', type: 'tape', enabled: true, params: { spots: [{ at: [80, 0, 21], r: 1 }] } },
    { id: 'c', type: 'chop', enabled: true, params: { ...base, front: 4, rear: 4 } },
  ];
  const r = replay(car(), steps);
  const out = r.mesh as { positions: Float32Array };
  assert.deepEqual(at(out, 4), [80, 0, 21], 'the taped roof point stays');
  assert.deepEqual(at(out, 3), [20, 0, 16], 'the rest of the roof comes down');
});
