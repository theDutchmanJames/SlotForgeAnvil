'use strict';
// Split off, as the app runs it: a leg of a wing with its pins (engine/src/cuts.cpp; glue tabs in gluetabs.test.cts).
// Skipped when the engine is not built (npm run engine).
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { bounds, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { PIN_DEFAULTS }: typeof import('../src/geometry/cutoff.ts') = require('../src/geometry/cutoff.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
import type { Mesh } from '../src/geometry/types.ts';
import type { CutoffParams, SplitOptions } from '../src/geometry/cutoff.ts';
after(() => stopEngine());
const skip = !built && 'engine not built';

// A 40 × 40 × 20 block with a 6 × 6 post standing in it from z = 15 to 35,
// its middle at (20, 0). A wing leg, more or less.
function model(postW = 6): Mesh {
  const b = box(40, 40, 20, 6);
  for (let i = 0; i < b.positions.length; i += 3) b.positions[i + 1] -= 20;
  const p = box(postW, postW, 20, 4);
  for (let i = 0; i < p.positions.length; i += 3) {
    p.positions[i] += 20 - postW / 2;
    p.positions[i + 1] -= postW / 2;
    p.positions[i + 2] += 15;
  }
  const off = b.positions.length / 3;
  return {
    positions: Float32Array.from([...b.positions, ...p.positions]),
    indices: Uint32Array.from([...b.indices, ...Array.from(p.indices, (v) => v + off)]),
  };
}
const cut = { at: [20, 0, 25.3], normal: [0, 0, 1], up: [1, 0, 0], w: 10, h: 10 };
async function split(m: Mesh, more: SplitOptions, cuts: CutoffParams['cuts'] = [cut]) {
  const params: CutoffParams = { cuts, split: { ...PIN_DEFAULTS, ...more } };
  const r = await replayEngine(m, [{ id: 'c', type: 'cutoff', enabled: true, params: { ...params } }]), last = r.results[0]!;
  if (last.error) throw Error(last.error);
  return { ...r.mesh, info: last.info as { pins: number; warnings: string[] } };
}
const volume = ({ positions: p, indices: t }: Mesh) => {
  let v = 0;
  for (let f = 0; f < t.length; f += 3) {
    const [a, b, c] = [t[f]! * 3, t[f + 1]! * 3, t[f + 2]! * 3] as const;
    v += p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) - p[a + 1]! * (p[b]! * p[c + 2]! - p[b + 2]! * p[c]!) + p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!);
  }
  return v / 6;
};

test('split off: the part is kept, moved away, both faces closed, with a pin and a hole', { skip }, async () => {
  const m = model(), out = await split(m, {}), plain = await split(m, { count: 0 }), st = meshStats(out);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  assert.equal(out.info.pins, 1);
  assert.deepEqual(out.info.warnings, []);
  const b = bounds(out.positions);
  assert.ok(Math.abs(b.max[2] - 45) < 1e-3, `top ${b.max[2]}`);
  // The hole is a little bigger than the pin that goes in it, so together there is a little less.
  const less = volume(plain) - volume(out);
  assert.ok(less > 1 && less < 4, `${less} mm3 less`);
});

test('split off: pins on the part or on the body, both closed', { skip }, async () => {
  for (const on of ['part', 'body'] as const) {
    const out = await split(model(), { on, gap: 8 }), st = meshStats(out);
    assert.equal(st.openEdges, 0, `${on}: open`);
    assert.equal(st.faultyEdges, 0, `${on}: faulty`);
    assert.equal(out.info.pins, 1);
  }
});

test('split off: two pins when asked and there is room; a thin leg gets its pin in a boss', { skip }, async () => {
  const wide = await split(model(10), { count: 2 }, [{ ...cut, w: 14, h: 14 }]);
  assert.equal(wide.info.pins, 2);
  assert.equal(meshStats(wide).openEdges, 0);
  const thin = await split(model(2), {});
  assert.equal(thin.info.pins, 1);
  assert.equal(meshStats(thin).openEdges, 0);
});
