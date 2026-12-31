'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { bounds, meshStats}: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { thicknessAt, volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
const { built, engineWalls, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());

test('lighten the top: thinner at the roof than at the sills', () => {
  const o = { wall: 1.2, top: 0.7, strokes: [] };
  assert.equal(thicknessAt([0, 0, 0], o, 0, 30), 1.2);
  assert.equal(thicknessAt([0, 0, 30], o, 0, 30), 0.7);
  const painted = { ...o, strokes: [{ at: [0, 0, 30], radius: 5, wall: 2 }] };
  assert.equal(thicknessAt([0, 0, 30], painted, 0, 30), 2);
  assert.equal(thicknessAt([0, 6, 30], painted, 0, 30), 0.7);
});


const MAIN3 = model('Main3.stl');
test('test car Main3: from 3 mm walls to 1 mm', { skip: (!existsSync(MAIN3)) || (!built && 'engine not built') }, async () => {
  const src = readSTLMesh(readFileSync(MAIN3));
  const { mesh, results } = await replayEngine(src, [
    { id: 'o', type: 'orient', enabled: true, params: { front: '+z', up: '+y' } },
    { id: 'f', type: 'floor', enabled: true, params: { mode: 'cut', at: 4.5 } },
    { id: 'h', type: 'hollow', enabled: true, params: { wall: 1 } },
  ]);
  assert.deepEqual(results.map((r) => r.state), ['ok', 'ok', 'ok'], JSON.stringify(results));
  const before = (await replayEngine(src, [
    { id: 'o', type: 'orient', enabled: true, params: { front: '+z', up: '+y' } },
    { id: 'f', type: 'floor', enabled: true, params: { mode: 'cut', at: 4.5 } },
  ])).mesh;
  const s = meshStats(mesh);
  assert.equal(s.faultyEdges, 0);
  const t = Array.from(await engineWalls(mesh)).filter(Number.isFinite).sort((a, b) => a - b);
  const median = t[Math.floor(t.length / 2)];
  assert.ok(median > 0.85 && median < 1.15, `median wall ${median}`);
  assert.ok(volume(mesh) < volume(before) * 0.5, `volume ${volume(mesh)} vs ${volume(before)}`);
});


const DATSUN = model('datsun.stl');
test('test car Datsun: a 5 mm wall stays inside the car, nothing under the sills or in the arches', { skip: (!existsSync(DATSUN)) || (!built && 'engine not built') }, async () => {
  const src = readSTLMesh(readFileSync(DATSUN));
  const orient = { id: 'o', type: 'orient', enabled: true, params: { front: '-y', up: '+z' } };
  const before = (await replayEngine(src, [orient])).mesh;
  const { mesh, results } = await replayEngine(src, [orient, { id: 'h', type: 'hollow', enabled: true, params: { wall: 5, clean: true } }]);
  assert.equal(results[1].state, 'ok', JSON.stringify(results[1]));
  const b0 = bounds(before.positions), b1 = bounds(mesh.positions);
  // The inner skin used to come out under the sills and through the arches, making the car taller and longer.
  for (let c = 0; c < 3; c++) {
    assert.ok(b1.min[c] >= b0.min[c] - 1e-3, `below or beside the car along ${'xyz'[c]}: ${b1.min[c]} < ${b0.min[c]}`);
    assert.ok(b1.max[c] <= b0.max[c] + 1e-3, `beyond the car along ${'xyz'[c]}: ${b1.max[c]} > ${b0.max[c]}`);
  }
  assert.equal(meshStats(mesh).openEdges, 0);
});

const PORSCHE = model('Porsche 911 Body.stl');
test('test car Porsche 911: the wall follows the doors down to the sills', { skip: (!existsSync(PORSCHE)) || (!built && 'engine not built') }, async () => {
  // The patch over the open underside runs across under the doors; the inside
  // behind the lower doors was taken for being behind it, and the door's inside
  // became one flat strip from the sill up to the window (0.7 to 1.9 mm).
  const { rayCasterFacing }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const src = readSTLMesh(readFileSync(PORSCHE));
  const steps = [
    { id: 'o', type: 'orient', enabled: true, params: { front: '-y', up: '-z', turn: -25.9, tilt: -14.2, lean: 6.2 } },
    { id: 'r', type: 'reduce', enabled: true, params: { target: 0.5 } },
    { id: 'h', type: 'hollow', enabled: true, params: { wall: 1.5, clean: true } },
  ];
  const { mesh, results } = await replayEngine(src, steps);
  assert.equal(results[2].state, 'ok', JSON.stringify(results[2]));
  const cast = rayCasterFacing(mesh.positions, mesh.indices);
  for (const x of [-20, -10, 0, 10])
    for (const z of [4, 7, 10, 13])
      for (const side of [-1, 1]) {
        const o = [x, side * 60, z], d = [0, -side, 0];
        const skin = cast(o, d);
        assert.ok(skin, `no door at x ${x} z ${z}`);
        const inner = cast(o.map((q, k) => q + d[k] * (skin.t + 1e-4)), d);
        assert.ok(inner && Math.abs(inner.t - 1.5) < 0.15, `door wall at x ${x} z ${z}: ${inner?.t}`);
      }
});
