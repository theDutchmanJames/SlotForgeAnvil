'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { bounds, meshStats}: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { }: typeof import('../src/geometry/hammer.ts') = require('../src/geometry/hammer.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
const { built, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());
import type { Mesh } from '../src/geometry/types.ts';












const MAIN3 = model('Main3.stl');
test('test car Main3: flaring a rear arch, then hollowing', { skip: (!existsSync(MAIN3)) || (!built && 'engine not built') }, async () => {
  const src = readSTLMesh(readFileSync(MAIN3));
  const o = { id: 'o', type: 'orient', enabled: true, params: { front: '+z', up: '+y' } };
  const f = { id: 'f', type: 'floor', enabled: true, params: { mode: 'cut', at: 3.5 } };
  const plain = (await replayEngine(src, [o, f])).mesh;
  const b = bounds(plain.positions);
  // The body side above the rear arch: the outermost point in a small window there.
  const x0 = b.min[0] + b.size[0] * 0.78;
  const sideAt = (m: Mesh) => {
    let best = -Infinity;
    for (let v = 0; v < m.positions.length / 3; v++) {
      const [x, y, z] = m.positions.subarray(v * 3, v * 3 + 3);
      if (Math.abs(x - x0) < 3 && z > 22 && z < 28 && y > best) best = y;
    }
    return best;
  };
  const before = sideAt(plain);
  const at = [x0, before, 25];
  const h = { id: 'h', type: 'hammer', enabled: true, params: { blows: [{ at, radius: 12, depth: 1.5, kind: 'out' }] } };
  const t0 = performance.now();
  const { mesh, results } = await replayEngine(src, [o, f, h, { id: 'w', type: 'hollow', enabled: true, params: { wall: 1 } }]);
  const ms = performance.now() - t0;
  assert.deepEqual(results.map((r) => r.state), ['ok', 'ok', 'ok', 'ok'], JSON.stringify(results));
  const after = sideAt(mesh);
  assert.ok(after > before + 0.8, `side moved from ${before.toFixed(2)} to ${after.toFixed(2)}`);
  assert.equal(meshStats(mesh).faultyEdges, 0);
  assert.ok(ms < 30000, `took ${ms} ms`);
});
