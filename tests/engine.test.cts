'use strict';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { bounds, decodeRuns, encodeRuns, meshStats, replay, runCount }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { encodeSTL, LIMIT, readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
const { built, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
after(stopEngine);
import type { Mesh } from '../src/geometry/types.ts';

// A closed box, x 0..sx, y 0..sy, z 0..sz, outward winding.
function box(sx: number, sy: number, sz: number): Mesh {
  const positions = new Float32Array([
    0, 0, 0, sx, 0, 0, sx, sy, 0, 0, sy, 0,
    0, 0, sz, sx, 0, sz, sx, sy, sz, 0, sy, sz,
  ]);
  const q = [
    [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
    [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
  ];
  const indices = new Uint32Array(q.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]));
  return { positions, indices };
}

// A binary STL of n separate triangles, laid out in a grid.
function bigSTL(n: number) {
  const bytes = new Uint8Array(84 + n * 50),
    view = new DataView(bytes.buffer);
  view.setUint32(80, n, true);
  for (let i = 0, o = 96; i < n; i++, o += 50) {
    const x = i % 1000,
      y = Math.floor(i / 1000);
    [x, y, 0, x + 1, y, 0, x, y + 1, 0].forEach((v, k) => view.setFloat32(o + k * 4, v, true));
  }
  return bytes;
}

test('STLs over a million triangles open, up to the limit', () => {
  assert.equal(LIMIT, 3_000_000);
  assert.equal(readSTLMesh(bigSTL(1_003_574)).indices.length / 3, 1_003_574);
  const over = new Uint8Array(84 + (LIMIT + 1) * 50);
  new DataView(over.buffer).setUint32(80, LIMIT + 1, true);
  assert.throws(() => readSTLMesh(over), /3,000,001 triangles; Anvil opens up to 3,000,000/);
});

test('STL round trip keeps every triangle and vertex', () => {
  const mesh = box(10, 20, 30);
  const back = readSTLMesh(encodeSTL(mesh));
  assert.equal(back.indices.length, mesh.indices.length);
  assert.equal(back.positions.length, mesh.positions.length);
  assert.deepEqual(bounds(back.positions).size, [10, 20, 30]);
});

test('selection runs round trip', () => {
  const faces = [9, 3, 4, 5, 20, 3];
  const runs = encodeRuns(faces);
  assert.deepEqual(runs, [3, 3, 9, 1, 20, 1]);
  assert.deepEqual(decodeRuns(runs), [3, 4, 5, 9, 20]);
  assert.equal(runCount(runs), 5);
});

test('replay skips switched-off steps and reports broken ones', { skip: !built && 'engine not built' }, async () => {
  const steps = [
    { id: 'a', type: 'orient', enabled: true, params: { front: '+z', up: '+y' } },
    { id: 'b', type: 'scale', enabled: false, params: { factor: 2 } },
    { id: 'c', type: 'delete', enabled: true, params: { faces: [100, 1] } },
    { id: 'd', type: 'scale', enabled: true, params: { factor: 0.5, along: 'z' } },
  ];
  const { mesh, original, results } = await replayEngine(box(40, 20, 100), steps);
  assert.deepEqual(results.map((r) => r.state), ['ok', 'off', 'error', 'ok']);
  assert.equal(bounds(mesh.positions).max[2], 10);
  assert.deepEqual(bounds(original.positions).size.map(Math.round), [100, 40, 10]);
});

// The test car is never part of Anvil: only used when present on this machine.
const MAIN3 = model('Main3.stl');
test('test car Main3.stl: import and statistics', { skip: !existsSync(MAIN3) }, () => {
  const mesh = readSTLMesh(readFileSync(MAIN3)), stats = meshStats(mesh);
  assert.equal(mesh.indices.length / 3, 156988);
  // Exactly welded, the file is one clean closed shell.
  assert.deepEqual([stats.parts, stats.openEdges, stats.faultyEdges], [1, 0, 0]);
});

test('without the engine no tool does its work another way: each says that the engine is needed', () => {
  const b = box(20, 10, 6), all = ['addshape', 'tube', 'addpart', 'interior', 'linecut', 'arches', 'guidecut', 'makeroom', 'raise', 'posts', 'mounts', 'text', 'stamp', 'panellines', 'windows', 'lamps', 'hollow', 'slice', 'cutoff', 'floor', 'orient', 'scale', 'bodyshape', 'stretch', 'solid'];
  for (const type of all) {
    const r = replay(b, [{ id: 'a', type, enabled: true, params: {} }]).results[0]!;
    assert.equal(r.state, 'error', type);
    assert.match(r.error!, /needs Anvil's engine, and it is not running/, type);
  }
});
