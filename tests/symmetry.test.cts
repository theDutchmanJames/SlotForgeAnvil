'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { symmetryReport }: typeof import('../src/geometry/symmetry.ts') = require('../src/geometry/symmetry.ts');
const { box}: import('./shapes.cts').ShapesModule = require('./shapes.cts');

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




test('symmetry report: finds the centre line of a body standing off centre', () => {
  const b = box(100, 40, 30, 12);
  for (let i = 0; i < b.positions.length; i += 3) b.positions[i + 1] -= 18.5; // middle at +1.5
  const r = symmetryReport(b);
  assert.ok(Math.abs(r.best - 1.5) < 0.05, `best ${r.best}`);
  assert.ok(r.atBest.most < 0.05 && r.atZero.most > 1, `at best ${r.atBest.most}, at 0 ${r.atZero.most}`);
  const lop = symmetryReport(lopsided());
  assert.ok(lop.atZero.most > 2, `most ${lop.atZero.most}`);
});
