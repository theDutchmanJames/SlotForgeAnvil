'use strict';
// Masking tape: what lies under a taped spot is left alone by the tools after it.
import type { TapeSpot } from '../src/geometry/tape.ts';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { holdTaped, tapeField, tapedCorners }: typeof import('../src/geometry/tape.ts') = require('../src/geometry/tape.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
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
  // holdTaped leaves a changed mesh alone (a step that rebuilt it).
  assert.equal(holdTaped(b, box(1, 1, 1), [spot]).held, 0);
});
