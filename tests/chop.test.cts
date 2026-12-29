'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { checkChop, chopMover }: typeof import('../src/geometry/chop.ts') = require('../src/geometry/chop.ts');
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

test('chop: the preview moves every corner as the step does, beside the tape and with a rake too', { skip: (!built && 'engine not built') }, async () => {
  // A sheet that goes over the window line and the roof edge, its corners 2 mm apart.
  const n = 41, positions = new Float32Array(n * n * 3), indices: number[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) positions.set([i * 2, j * 2 - 40, 6 + (i * 16) / (n - 1)], (i * n + j) * 3);
  for (let i = 0; i + 1 < n; i++) for (let j = 0; j + 1 < n; j++) indices.push(i * n + j, (i + 1) * n + j, i * n + j + 1, i * n + j + 1, (i + 1) * n + j, (i + 1) * n + j + 1);
  const spots = [{ at: [60, 0, 18] as [number, number, number], r: 5 }, { at: [40, 12, 14] as [number, number, number], r: 3 }, { at: [10, 0, 8] as [number, number, number], r: 1 }];
  for (const more of [{ front: 3, rear: 3 }, { front: 1, rear: 5, rake: 4, lean: 0.7 }, { front: -2, rear: 0, rake: -3 }]) {
    const p = { ...base, ...more }, r = await replayEngine({ positions, indices: Uint32Array.from(indices) }, [{ id: 't', type: 'tape', enabled: true, params: { spots } }, { id: 'c', type: 'chop', enabled: true, params: p }]);
    const shown = Float32Array.from(positions), move = chopMover(p, 0, 80, spots), made = (r.mesh as { positions: Float32Array }).positions;
    for (let i = 0; i < shown.length; i += 3) move(shown, i);
    // (The step's own corners come first; those it added to be finer near the tape come after them.)
    for (let i = 0; i < shown.length; i++) assert.ok(Math.abs(shown[i]! - made[i]!) < 1e-4, `corner ${Math.floor(i / 3)}: ${shown[i]} and ${made[i]}`);
  }
});
