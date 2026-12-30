'use strict';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { flareBlows }: typeof import('../src/geometry/arches.ts') = require('../src/geometry/arches.ts');
const { findArches }: typeof import('../src/geometry/chassis.ts') = require('../src/geometry/chassis.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
const { built, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
after(stopEngine);

test('flare blows run round the arch on both sides', () => {
  const blows = flareBlows({ x: 50, z: 12, r: 13, side: 40, amount: 1, head: 6 });
  assert.ok(blows.length >= 10);
  assert.ok(blows.every((b) => b.kind === 'out' && b.at[2] > 12));
  assert.equal(blows.filter((b) => b.at[1] > 0).length, blows.length / 2);
});

const DATSUN = model('datsun.stl');
test('test car Datsun: stretched by 2 mm, the arches end up 2 mm further apart and stay as wide', { skip: !built || !existsSync(DATSUN) }, async () => {
  const src = readSTLMesh(readFileSync(DATSUN));
  const o = { id: 'o', type: 'orient', enabled: true, params: { front: '-y', up: '+z' } };
  const before = findArches((await replayEngine(src, [o])).mesh).arches;
  const from = before[0].x + before[0].width / 2, to = before[1].x - before[1].width / 2;
  const { mesh } = await replayEngine(src, [o, { id: 's', type: 'stretch', enabled: true, params: { axis: 'x', amount: 2, from, to, where: 'even' } }]);
  const later = findArches(mesh).arches;
  assert.ok(Math.abs(later[1].x - later[0].x - (before[1].x - before[0].x) - 2) < 0.6, `${later[1].x - later[0].x}`);
  assert.ok(Math.abs(later[1].width - before[1].width) < 0.6, 'rear arch keeps its size');
});
