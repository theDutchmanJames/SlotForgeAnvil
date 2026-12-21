'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { insideVotes, rebuildGrid }: typeof import('../src/geometry/rebuild.ts') = require('../src/geometry/rebuild.ts');
const { bounds}: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { box}: import('./shapes.cts').ShapesModule = require('./shapes.cts');


test('rebuild: inside votes are all six for a closed box and none outside', () => {
  const b = box(10, 10, 10, 4);
  const grid = rebuildGrid(bounds(b.positions), 1);
  const votes = insideVotes(b, grid);
  const [nx, ny] = grid.n;
  const at = (x: number, y: number, z: number) => votes[Math.round((x - grid.o[0]) / 1) + nx * (Math.round((y - grid.o[1]) / 1) + ny * Math.round((z - grid.o[2]) / 1))];
  assert.equal(at(5, 5, 5), 6);
  assert.equal(at(-1, 5, 5), 0);
  assert.equal(at(5, 5, 11), 0);
});



