'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineStep, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());
const skip = !built && 'engine not built';
const applyArchCut = (m: import('../src/geometry/types.ts').Mesh, params: object, ctx: import('../src/geometry/engine.ts').StepContext = {}) => engineStep(m, 'arches', params, ctx);

// A closed hollow box: a 1 mm wall all round, both skins, no openings.
function closedShell() {
  const outer = box(100, 40, 30, 16);
  const inner = box(98, 38, 28, 16);
  const pos = [...outer.positions];
  for (let i = 0; i < inner.positions.length; i += 3) pos.push(inner.positions[i] + 1, inner.positions[i + 1] + 1, inner.positions[i + 2] + 1);
  const off = outer.positions.length / 3;
  const idx = [...outer.indices];
  // The inner skin faces into the hollow: turned round.
  for (let i = 0; i < inner.indices.length; i += 3) idx.push(inner.indices[i] + off, inner.indices[i + 2] + off, inner.indices[i + 1] + off);
  for (let i = 1; i < pos.length; i += 3) pos[i] -= 20;
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

/** The floor line or a slice, as the app makes it. */
async function cutBy(type: 'floor' | 'slice', params: object) {
  return engineStep(closedShell(), type, params);
}

test('floor line on a shell closes the wall along the cut and leaves the inside open', { skip }, async () => {
  const out = await cutBy('floor', { mode: 'cut', at: 5 });
  const st = meshStats(out);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  assert.equal(out.info.walls, 1);
  // Inside still open: the floor is a ring, not a plate across the body.
  const flat = [];
  for (let f = 0; f < out.indices.length; f += 3) {
    const zs = [0, 1, 2].map((k) => out.positions[out.indices[f + k] * 3 + 2]);
    if (zs.every((z) => Math.abs(z - 5) < 1e-4)) flat.push(f);
  }
  let area = 0;
  for (const f of flat) {
    const [a, b, c] = [0, 1, 2].map((k) => out.indices[f + k] * 3);
    const p = out.positions;
    area += Math.abs((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a])) / 2;
  }
  assert.ok(Math.abs(area - (100 * 40 - 98 * 38)) < 1, `ring area ${area}`);
  // The old open behaviour is still there when asked.
  assert.ok(meshStats(await cutBy('floor', { mode: 'cut', at: 5, closeWalls: false })).openEdges > 0);
});


test('wheel arches cut through a shell close the wall round the cut', { skip }, async () => {
  const s = await cutBy('floor', { mode: 'cut', at: 5 });
  const out = await applyArchCut(s, { cuts: [{ x: 25.3, z: 5, r: 10 }, { x: 75.3, z: 5, r: 10 }], fine: true });
  const st = meshStats(out);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  assert.ok(out.info.walls >= 2);
});

test('slice: a closed cut through a shell is a ring', { skip }, async () => {
  const out = await cutBy('slice', { axis: 'x', at: 50, keep: 'below', cap: true });
  assert.equal(meshStats(out).openEdges, 0);
  assert.equal(out.info.capped, 1);
});
