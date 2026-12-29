'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { prism }: typeof import('../src/geometry/mounts.ts') = require('../src/geometry/mounts.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');

test('prism: a closed piece facing outwards, also with a hole', () => {
  const p = prism([[0, 0], [10, 0], [10, 6], [0, 6]], [[[5, 3], [6, 3], [6, 4], [5, 4]]], 0, 2, (u, v, a) => [u, v, a]);
  const m = { positions: Float32Array.from(p.positions), indices: Uint32Array.from(p.indices) };
  assert.equal(meshStats(m).openEdges, 0);
  assert.ok(Math.abs(volume(m) - (60 - 1) * 2) < 1e-6);
  // Mirrored (left side): still outwards.
  const q = prism([[0, 0], [10, 0], [10, 6]], [], 0, 2, (u, v, a) => [u, -v, a]);
  assert.ok(volume({ positions: Float32Array.from(q.positions), indices: Uint32Array.from(q.indices) }) > 0);
});
