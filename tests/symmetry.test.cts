'use strict';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { built, engineAsk, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { box}: import('./shapes.cts').ShapesModule = require('./shapes.cts');
type Mesh = import('../src/geometry/types.ts').Mesh;
after(() => stopEngine());
const symmetryReport = async (m: Mesh) => (await engineAsk('symmetry', m)).value as import('../src/geometry/symmetry.ts').SymmetryReport;

// A 100 × 40 × 30 block on the centre line, its right side pushed out 3 mm
// over the middle third (a dent the other way round would do the same).
function lopsided() {
  const b = box(100, 40, 30, 12);
  for (let i = 0; i < b.positions.length; i += 3) {
    b.positions[i + 1] -= 20;
    const x = b.positions[i];
    if (b.positions[i + 1] > 19.99 && x > 33 && x < 67) b.positions[i + 1] += 3;
  }
  return b;
}




test('symmetry report: finds the centre line of a body standing off centre', { skip: !built && 'engine not built' }, async () => {
  const b = box(100, 40, 30, 12);
  for (let i = 0; i < b.positions.length; i += 3) b.positions[i + 1] -= 18.5; // middle at +1.5
  const r = await symmetryReport(b);
  assert.ok(Math.abs(r.best - 1.5) < 0.05, `best ${r.best}`);
  assert.ok(r.atBest.most < 0.05 && r.atZero.most > 1, `at best ${r.atBest.most}, at 0 ${r.atZero.most}`);
  const lop = await symmetryReport(lopsided());
  assert.ok(lop.atZero.most > 2, `most ${lop.atZero.most}`);
});
