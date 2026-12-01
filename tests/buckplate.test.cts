'use strict';
// Window bucks on one plate for the vacuum former.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { onePlate, packRows, plateHoles }: typeof import('../src/geometry/buckplate.ts') = require('../src/geometry/buckplate.ts');
const { bounds, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');

// Five bucks as a windscreen and two mirrored pairs of side windows.
const bucks = () => [box(30, 30, 11, 2), box(10, 25, 4, 2), box(10, 25, 4, 2), box(13, 20, 2.5, 2), box(13, 20, 2.5, 2)];

test('rows keep the order, so a window and its twin sit side by side', () => {
  const p = packRows([[10, 25], [10, 25], [13, 20]], 4, 30);
  assert.deepEqual(p.at, [[0, 0], [14, 0], [0, 29]]);
  assert.equal(p.width, 24);
  assert.equal(p.length, 49);
});

test('one plate: the bucks stand on a plate with vacuum holes beside them, clear of them', () => {
  const out = onePlate(bucks(), { thick: 2.4, border: 5, gap: 4, hole: 3 })!;
  assert.equal(out.info.bucks, 5);
  assert.ok(out.info.holes >= 4, `${out.info.holes} holes`);
  const m = out.mesh;
  assert.equal(meshStats(m).openEdges, 0);
  assert.ok(volume(m) > 0);
  const b = bounds(m.positions);
  assert.ok(Math.abs(b.min[2]) < 1e-6, 'stands on z = 0');
  assert.ok(Math.abs(b.max[2] - (2.4 - 0.01 + 11)) < 1e-3, 'the tallest buck on top of the plate');
  assert.ok(Math.abs(b.size[0] - out.info.size[0]) < 1e-6 && Math.abs(b.size[1] - out.info.size[1]) < 1e-6);
  // Every hole goes right through: a ray straight down through some spot misses everything.
  const cast = rayCaster(m.positions, m.indices);
  let through = 0;
  for (let x = 0.25; x < b.size[0]; x += 0.5) for (let y = 0.25; y < b.size[1]; y += 0.5) if (cast([x, y, 20], [0, 0, -1]) === Infinity) through++;
  assert.ok(through >= out.info.holes, `${through} spots go through`);
});

test('holes keep clear of the bucks and the edge, and spread out', () => {
  const rects: import('../src/geometry/buckplate.ts').PlateRect[] = [[5, 5, 15, 30], [19, 5, 29, 30]];
  const h = plateHoles(rects, 34, 40, 3);
  assert.ok(h.length >= 2);
  for (const [x, y] of h) {
    assert.ok(x >= 2.7 && y >= 2.7 && x <= 31.3 && y <= 37.3);
    for (const [x0, y0, x1, y1] of rects) assert.ok(Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(y0 - y, 0, y - y1)) >= 2.3 - 1e-9);
  }
  for (let i = 0; i < h.length; i++) for (let j = i + 1; j < h.length; j++) assert.ok(Math.hypot(h[i][0] - h[j][0], h[i][1] - h[j][1]) >= 9 - 1e-9);
  assert.deepEqual(plateHoles(rects, 34, 40, 0), []);
});

test('a plate too big for the vacuum former is a warning; one that fits says so', () => {
  const small = onePlate(bucks(), { formerW: 40, formerL: 40 })!;
  assert.equal(small.info.fits, false);
  assert.match(small.info.warnings[0], /larger than your vacuum former/);
  const big = onePlate(bucks(), { formerW: 150, formerL: 100 })!;
  assert.equal(big.info.fits, true);
  assert.equal(big.info.warnings.length, 0);
  // The rows run as long as the former's longer side allows.
  assert.ok(big.info.size[0] <= 150 && big.info.size[1] <= 100 + 1e-9);
});
