'use strict';
import type { Mesh } from '../src/geometry/types.ts';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { bounds, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { built, engineCheck, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { applyReduce }: typeof import('../src/geometry/reduce.ts') = require('../src/geometry/reduce.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
after(() => stopEngine());

function box(sx: number, sy: number, sz: number, ox = 0, oy = 0, oz = 0): Mesh {
  const o = [ox, oy, oz];
  const positions = new Float32Array(
    [0, 0, 0, sx, 0, 0, sx, sy, 0, 0, sy, 0, 0, 0, sz, sx, 0, sz, sx, sy, sz, 0, sy, sz].map((v, i) => v + o[i % 3]),
  );
  const q = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return { positions, indices: new Uint32Array(q.flatMap(([a, b, c, d]) => [a, b, c, a, c, d])) };
}
const inverted = (m: Mesh): Mesh => ({
  positions: m.positions,
  indices: Uint32Array.from(m.indices, (_, i) => m.indices[i - (i % 3) + [0, 2, 1][i % 3]]),
});
function merge(...meshes: Mesh[]): Mesh {
  const pos: number[] = [], idx: number[] = [];
  for (const m of meshes) {
    const off = pos.length / 3;
    pos.push(...m.positions);
    idx.push(...Array.from(m.indices, (v) => v + off));
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}
// A flat sheet of nx × ny squares.
function grid(nx: number, ny: number, sx: number, sy: number, z: number): Mesh {
  const pos: number[] = [], idx: number[] = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) pos.push((i / nx) * sx, (j / ny) * sy, z);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i, b = a + 1, c = a + nx + 2, d = a + nx + 1;
      idx.push(a, b, c, a, c, d);
    }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}






test('check tells a shell from a solid and measures the wall', { skip: !built && 'engine not built' }, async () => {
  const shell = await engineCheck(merge(box(100, 40, 30), inverted(box(98, 38, 28, 1, 1, 1))));
  assert.equal(shell.kind, 'shell');
  assert.ok(Math.abs(shell.wall! - 1) < 0.05, `wall ${shell.wall}`);
  assert.equal((await engineCheck(box(100, 40, 30))).kind, 'solid');
});



test('reduce keeps a flat surface flat and its outline in place', () => {
  const lid = grid(40, 40, 50, 50, 0);
  const r = applyReduce(lid, { target: 0.1, tolerance: 0.01 });
  assert.ok(r.indices.length / 3 <= (lid.indices.length / 3) * 0.1 + 2, `kept ${r.indices.length / 3}`);
  const same = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
  assert.ok(same(bounds(r.positions).size, bounds(lid.positions).size), 'outline kept');
  assert.equal(meshStats(r).faultyEdges, 0);
  for (let i = 2; i < r.positions.length; i += 3) assert.ok(Math.abs(r.positions[i]) < 1e-9);
});

// James's test cars: never part of Anvil, only used when present.
const CARS = {
  datsun: model('datsun.stl'),
  mclaren: model('McLaren_MP4_12C.stl'),
  main3: model('Main3.stl'),
};
test('test car Main3: check says shell with about 3 mm walls', { skip: !existsSync(CARS.main3) || (!built && 'engine not built') }, async () => {
  const c = await engineCheck(readSTLMesh(readFileSync(CARS.main3)));
  assert.equal(c.kind, 'shell');
  assert.ok(c.wall! > 2 && c.wall! < 4.5, `wall ${c.wall}`);
  assert.equal(c.parts.length, 1);
});
