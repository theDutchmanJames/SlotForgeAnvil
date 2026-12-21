'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { checkChop }: typeof import('../src/geometry/chop.ts') = require('../src/geometry/chop.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { built, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());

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

test('chop: what is under masking tape (a rear wing) stays where it is', { skip: (!built && 'engine not built') }, async () => {
  const steps = [
    { id: 't', type: 'tape', enabled: true, params: { spots: [{ at: [80, 0, 21], r: 1 }] } },
    { id: 'c', type: 'chop', enabled: true, params: { ...base, front: 4, rear: 4 } },
  ];
  const r = await replayEngine(car(), steps);
  const out = r.mesh as { positions: Float32Array };
  assert.deepEqual(at(out, 4), [80, 0, 21], 'the taped roof point stays');
  assert.deepEqual(at(out, 3), [20, 0, 16], 'the rest of the roof comes down');
});
