'use strict';
// Masking tape: what lies under a taped spot is left alone by the tools after it.
import type { TapeSpot } from '../src/geometry/tape.ts';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { tapeField, tapedCorners }: typeof import('../src/geometry/tape.ts') = require('../src/geometry/tape.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { built, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());

test('the tape field: below 0 inside a spot, above it outside, null without tape', () => {
  assert.equal(tapeField([]), null);
  const t = tapeField([{ at: [0, 0, 0], r: 2 }, { at: [10, 0, 0], r: 1 }])!;
  assert.ok(t([0, 0, 1]) < 0);
  assert.ok(t([10, 0.5, 0]) < 0);
  assert.ok(t([5, 0, 0]) > 0);
  assert.ok(t([100, 0, 0]) > 0);
});

test('a Tape step holds its corners still in a smoothing step after it, not before', { skip: (!built && 'engine not built') }, async () => {
  const b = box(40, 40, 20, 20);
  for (let i = 0; i < b.positions.length; i += 3) if (b.positions[i + 2] === 20 && Math.abs(b.positions[i] - 20) < 3 && Math.abs(b.positions[i + 1] - 20) < 3) b.positions[i + 2] = 20.8;
  const spot: TapeSpot = { at: [20, 20, 20.8], r: 2.5 };
  const smooth = { id: 's', type: 'smooth', enabled: true, params: { strokes: [{ at: [20, 20, 20], radius: 8 }], strength: 5 } };
  const tape = { id: 't', type: 'tape', enabled: true, params: { spots: [spot] } };
  const under = tapedCorners(b.positions, [spot]);
  assert.ok(under.some(Boolean));
  const held = await replayEngine(b, [tape, smooth]);
  const moved = await replayEngine(b, [smooth, tape]);
  let same = 0, differs = 0;
  for (let v = 0; v < under.length; v++) {
    if (!under[v]) continue;
    if (held.mesh.positions[v * 3 + 2] === b.positions[v * 3 + 2]) same++;
    if (moved.mesh.positions[v * 3 + 2] !== b.positions[v * 3 + 2]) differs++;
  }
  assert.equal(same, under.filter(Boolean).length, 'all taped corners held');
  assert.ok(differs > 0, 'tape put on after smoothing changes nothing');
  assert.equal((held.results[1].info as { taped: number }).taped, 1);
});

test('Hammer beside a taped spot: the surface under the tape stays exactly, slivers and all, and right beside it the blow lands', { skip: !built && 'engine not built' }, async () => {
  // A crowned panel of slanting triangles, which Hammer turns into better ones where it works.
  const m = box(60, 60, 20, 24);
  for (let i = 0; i < m.positions.length; i += 3) { const [x, y] = [m.positions[i]! - 30, m.positions[i + 1]! - 30]; if (m.positions[i + 2] === 20) m.positions[i + 2] = 20 - (x * x + y * y) / 150; m.positions[i] += y * 1.6; }
  const top = (b: typeof m) => { const r = rayCaster(b.positions, b.indices); return (x: number, y: number) => 60 - r([x, y, 60], [0, 0, -1]); };
  const was = top(m), spot: TapeSpot = { at: [30, 30, was(30, 30)], r: 3 }, blow = { id: 'h', type: 'hammer', enabled: true, params: { blows: [{ at: [35, 30, was(35, 30)], kind: 'in', radius: 8, depth: 1.5 }] } };
  const r = await replayEngine(m, [{ id: 't', type: 'tape', enabled: true, params: { spots: [spot] } }, blow]), now = top(r.mesh);
  assert.ok((r.results.at(-1)!.info as { flipped: number }).flipped > 20);
  let under = 0;
  for (let x = -2.9; x < 3; x += 0.21) for (let y = -2.9; y < 3; y += 0.23) if (Math.hypot(x, y) < 2.95) under = Math.max(under, Math.abs(now(30 + x, 30 + y) - was(30 + x, 30 + y)));
  assert.ok(under < 1e-5, `${under} mm under the tape`);
  assert.ok(was(35, 30) - now(35, 30) > 1.4, `${was(35, 30) - now(35, 30)} mm beside it`);
});

test('Hammer beside a strip of tape: the panel goes down along it in one even slope, without teeth', { skip: !built && 'engine not built' }, async () => {
  // Triangles that lie every which way to the strip, down the middle at x = 30.
  const m = box(60, 60, 20, 24);
  for (let i = 0; i < m.positions.length; i += 3) if (m.positions[i + 2] === 20) m.positions[i] += 0.9 * Math.sin(m.positions[i + 1]! * 1.7) * Math.sin((m.positions[i]! * Math.PI) / 60);
  const spots = Array.from({ length: 25 }, (_, i) => ({ at: [30, 18 + i, 20], r: 2 })), blows = Array.from({ length: 5 }, (_, i) => ({ at: [35, 22 + i * 4, 20], kind: 'in', radius: 7, depth: 0.5 }));
  const r = await replayEngine(m, [{ id: 't', type: 'tape', enabled: true, params: { spots } }, { id: 'h', type: 'hammer', enabled: true, params: { blows } }] as never), ray = rayCaster(r.mesh.positions, r.mesh.indices), down = (x: number, y: number) => 20 - (60 - ray([x, y, 60], [0, 0, -1]));
  // The same way from the tape, all along it, it lies as deep; and further off it is deeper.
  for (const [off, least, most] of [[0.5, 0.1, 0.7], [1.9, 0.6, 1.4]] as const) {
    const deep = Array.from({ length: 60 }, (_, i) => down(32 + off, 24 + i * 0.2)), jump = Math.max(...deep.slice(1).map((d, i) => Math.abs(d - deep[i]!)));
    assert.ok(Math.min(...deep) > least && Math.max(...deep) < most, `${off} mm off the tape it is ${Math.min(...deep)} to ${Math.max(...deep)} deep`);
    assert.ok(jump < 0.12, `${off} mm off the tape it jumps by ${jump}`);
  }
  for (let y = 19; y < 41; y += 0.3) for (let x = 28.1; x < 32; x += 0.3) assert.ok(Math.abs(down(x, y)) < 1e-5);
});
