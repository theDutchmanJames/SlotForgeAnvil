'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applyText, refine }: typeof import('../src/geometry/detail.ts') = require('../src/geometry/detail.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
import type { Vec2, Vec3 } from '../src/geometry/types.ts';

// An "O": 6 × 8 outside, a 3 × 5 hole. Letter area 48 − 15 = 33 mm².
const O: Vec2[][] = [
  [[-3, -4], [3, -4], [3, 4], [-3, 4]],
  [[-1.5, -2.5], [-1.5, 2.5], [1.5, 2.5], [1.5, -2.5]],
];

test('refine: finer triangles, still closed and the same shape', () => {
  const b = box(10, 10, 10, 2);
  const out = refine(b, (a, c) => Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]) > 1.2);
  const st = meshStats(out);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  assert.ok(out.indices.length > b.indices.length * 10);
  assert.ok(Math.abs(volume(out) - 1000) < 1e-6);
});

test('text: raised and cut in by its depth over the letter area, the body stays closed', () => {
  const b = box(40, 20, 10, 4);
  const at: Vec3 = [20.13, 10.07, 10], normal: Vec3 = [0, 0, 1], up: Vec3 = [0, 1, 0];
  for (const [mode, sign] of [['raise', 1], ['cut', -1]] as const) {
    const out = applyText(b, { texts: [{ at, normal, up, polys: O, mode, depth: 0.5 }] });
    const st = meshStats(out);
    assert.equal(st.openEdges, 0, `${mode}: open`);
    assert.equal(st.faultyEdges, 0, `${mode}: faulty`);
    // The walls slope over at most an edge's width (0.05 mm): close to 33 × 0.5.
    const dv = volume(out) - 8000;
    assert.ok(Math.abs(dv - sign * 16.5) < 0.8, `${mode}: volume changed by ${dv}`);
    assert.deepEqual(out.info.warnings, []);
  }
});

test('text: the far side and the inside of the wall are left alone', () => {
  const b = box(40, 20, 10, 4);
  // Facing down at the bottom: nothing on top may move.
  const out = applyText(b, { texts: [{ at: [20.13, 10.07, 0], normal: [0, 0, -1], up: [0, 1, 0], polys: O, mode: 'raise', depth: 0.5 }] });
  let low = Infinity, high = -Infinity;
  for (let i = 2; i < out.positions.length; i += 3) (low = Math.min(low, out.positions[i])), (high = Math.max(high, out.positions[i]));
  assert.ok(Math.abs(low + 0.5) < 1e-4 && Math.abs(high - 10) < 1e-4, `${low} … ${high}`);
  // Off the body: a warning.
  const off = applyText(b, { texts: [{ at: [200, 0, 10], normal: [0, 0, 1], up: [0, 1, 0], polys: O, mode: 'raise', depth: 0.5 }] });
  assert.match(off.info.warnings[0], /not on the body/);
});
