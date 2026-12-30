'use strict';
// Cut off, as the app runs it, on a block with spikes (engine/src/cuts.cpp; more on made-up cars in cuts-core.test.cts).
// Skipped when the engine is not built (npm run engine).
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { bounds, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, replayEngine, stopEngine, engineClient }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
import type { Mesh } from '../src/geometry/types.ts';
import type { Cut, CutoffParams } from '../src/geometry/cutoff.ts';
after(() => stopEngine());
const skip = !built && 'engine not built';

// A 40 × 40 × 20 block on the centre line with a spike (a "mirror") pulled
// up from its top at each given Y.
function blockWithSpikes(ys: number[]) {
  const b = box(40, 40, 20, 8);
  for (let i = 0; i < b.positions.length; i += 3) b.positions[i + 1] -= 20;
  for (let i = 0; i < b.positions.length; i += 3)
    if (b.positions[i] === 20 && b.positions[i + 2] === 20 && ys.includes(b.positions[i + 1])) b.positions[i + 2] = 40;
  return b;
}
const topZ = (m: Mesh) => bounds(m.positions).max[2];
const cut = (y: number, w = 8): Cut => ({ at: [20, y, 30], normal: [0, 0, 1], up: [1, 0, 0], w, h: w });
async function cutOff(m: Mesh, params: CutoffParams) {
  const r = await replayEngine(m, [{ id: 'c', type: 'cutoff', enabled: true, params: { ...params } }]), last = r.results[0]!;
  if (last.error) throw Error(last.error);
  return { ...r.mesh, info: last.info as { capped?: number } };
}

test('cut off: a small plane takes off a spike and closes the cut', { skip }, async () => {
  const m = blockWithSpikes([0]);
  const out = await cutOff(m, { cuts: [cut(0)] });
  assert.ok(Math.abs(topZ(out) - 30) < 1e-4, `top now ${topZ(out)}`);
  const st = meshStats(out);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  assert.equal(out.info.capped, 1);
  // Left open when asked.
  assert.ok(meshStats(await cutOff(m, { cuts: [cut(0)], open: true })).openEdges > 0);
});

test('cut off: mirrored, both spikes go; the view says the same', { skip }, async () => {
  const m = blockWithSpikes([-10, 10]);
  const out = await cutOff(m, { cuts: [cut(-10)], mirror: true });
  assert.ok(Math.abs(topZ(out) - 30) < 1e-4);
  assert.equal(out.info.capped, 2);
  assert.equal(meshStats(out).openEdges, 0);
  const one = await cutOff(m, { cuts: [cut(-10)] });
  assert.ok(topZ(one) > 39, 'without mirroring the other spike stays');
  const v = await engineClient().query('cutview', m, { type: 'cutoff', params: { cuts: [cut(-10)], mirror: true } }), said = v.value as { error: string | null; share: number };
  assert.equal(said.error, null);
  assert.ok(new Uint8Array(v.buffers[0]!).some(Boolean) && said.share > 0 && said.share < 0.1);
});

test('cut off: a plane too small to go round, or one that frees most of the model, stops', { skip }, async () => {
  const m = blockWithSpikes([0]);
  // The spike is 5 wide at Z = 30: a 2 wide plane cannot go round it.
  await assert.rejects(cutOff(m, { cuts: [cut(0, 2)] }), /does not go all the way through the part/);
  // A big plane low down "frees" the whole top of the block.
  const low = { at: [20, 0, 6], normal: [0, 0, 1], up: [1, 0, 0], w: 60, h: 60 };
  await assert.rejects(cutOff(m, { cuts: [low] }), /most of the model/);
  assert.match(((await engineClient().query('cutview', m, { type: 'cutoff', params: { cuts: [low] } })).value as { error: string }).error, /most of the model/);
  // Facing the other way, the plane would keep the spike and take the rest.
  await assert.rejects(cutOff(m, { cuts: [{ ...cut(0), normal: [0, 0, -1] }] }), /most of the model/);
});

test('cut off: a plane that also crosses the body only cuts where it goes all round', { skip }, async () => {
  // Tilted so it runs into the block's top as well; only the spike's line fits.
  const m = blockWithSpikes([0]);
  const out = await cutOff(m, { cuts: [{ at: [20, 0, 30], normal: [0.3, 0, 1], up: [1, 0, 0], w: 9, h: 9 }] });
  assert.ok(topZ(out) < 33 && topZ(out) > 27);
  assert.equal(meshStats(out).openEdges, 0);
  assert.equal(meshStats(out).faultyEdges, 0);
});
