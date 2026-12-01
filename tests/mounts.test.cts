'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applyMounts, prism }: typeof import('../src/geometry/mounts.ts') = require('../src/geometry/mounts.ts');
const { bounds, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
import type { Mesh } from '../src/geometry/types.ts';

// The test shell: 100 × 40 × 30, 1 mm wall (inside of the side wall at |y| = 19), open underneath.
const added = (before: Mesh, after: Mesh) => ({
  positions: after.positions.slice(before.positions.length),
  indices: after.indices.slice(before.indices.length).map((v) => v - before.positions.length / 3),
});

test('prism: a closed piece facing outwards, also with a hole', () => {
  const p = prism([[0, 0], [10, 0], [10, 6], [0, 6]], [[[5, 3], [6, 3], [6, 4], [5, 4]]], 0, 2, (u, v, a) => [u, v, a]);
  const m = { positions: Float32Array.from(p.positions), indices: Uint32Array.from(p.indices) };
  assert.equal(meshStats(m).openEdges, 0);
  assert.ok(Math.abs(volume(m) - (60 - 1) * 2) < 1e-6);
  // Mirrored (left side): still outwards.
  const q = prism([[0, 0], [10, 0], [10, 6]], [], 0, 2, (u, v, a) => [u, -v, a]);
  assert.ok(volume({ positions: Float32Array.from(q.positions), indices: Uint32Array.from(q.indices) }) > 0);
});

test('screw tabs stick in from the side wall with a hole, on both sides', () => {
  const s = shell();
  const out = applyMounts(s, { tabs: [{ kind: 'screw', x: 50, side: 1 }, { kind: 'screw', x: 50, side: -1 }], base: 5 });
  assert.equal(out.info.warnings.length, 0);
  assert.equal(out.info.made, 6); // two tabs, two ribs each
  const tabs = added(s, out);
  assert.equal(meshStats(tabs).openEdges, 0);
  assert.ok(volume(tabs) > 0);
  const b = bounds(tabs.positions);
  // Into the wall by 0.5, 6 in from it; from the base up to the ribs.
  assert.ok(Math.abs(b.max[1] - 19.5) < 0.05 && Math.abs(b.min[1] + 19.5) < 0.05, `y ${b.min[1]} … ${b.max[1]}`);
  assert.ok(Math.abs(b.min[2] - 5) < 1e-4);
  // Plate alone: 6 × 6.5 × 1.6 less the hole, about 61 mm³ per tab.
});

test('clip tabs hook under the chassis edge; too narrow or no wall is a warning', () => {
  const s = shell();
  const p = { edge: 15, catchZ: 4, ground: 0 };
  const out = applyMounts(s, { tabs: [{ kind: 'clip', x: 30, side: 1 }], ...p });
  assert.equal(out.info.made, 1);
  const clip = added(s, out);
  assert.equal(meshStats(clip).openEdges, 0);
  assert.ok(volume(clip) > 0);
  const b = bounds(clip.positions);
  // The hook reaches in to the chassis edge less its depth, down to 4 - 1.2.
  assert.ok(Math.abs(b.min[1] - (15 + 0.15 - 0.8)) < 1e-3, `inner ${b.min[1]}`);
  assert.ok(Math.abs(b.min[2] - 2.8) < 1e-3 && Math.abs(b.max[2] - 10) < 1e-3);
  const narrow = applyMounts(s, { tabs: [{ kind: 'clip', x: 30, side: 1 }], ...p, edge: 18.5 });
  assert.equal(narrow.info.made, 0);
  assert.match(narrow.info.warnings[0], /too close to the chassis edge/);
  const off = applyMounts(s, { tabs: [{ kind: 'screw', x: 200, side: 1 }], base: 5 });
  assert.match(off.info.warnings[0], /No side wall/);
});

test('AFX mounts: a block on the side wall with a slot for the chassis tab, closed at both ends', () => {
  const s = shell();
  // The chassis tab's tip 16 from the centre, its underside at 4; the wall inside at 19.
  const p = { edge: 16, catchZ: 4, ground: 0 };
  const out = applyMounts(s, { tabs: [{ kind: 'afx', x: 30, side: 1 }, { kind: 'afx', x: 30, side: -1 }], ...p });
  assert.equal(out.info.warnings.length, 0);
  assert.equal(out.info.made, 6); // per side: the block and the slot's two ends
  const m = added(s, out);
  assert.equal(meshStats(m).openEdges, 0);
  assert.ok(volume(m) > 0);
  const b = bounds(m.positions);
  // In to the tab's tip less how far it goes in (1); from below the slot (lip 1.2) to above it (1.5).
  assert.ok(Math.abs(b.min[1] + 19.5) < 0.05 && Math.abs(b.max[1] - 19.5) < 0.05, `y ${b.min[1]} … ${b.max[1]}`);
  const right = bounds(added(s, applyMounts(s, { tabs: [{ kind: 'afx', x: 30, side: 1 }], ...p })).positions);
  assert.ok(Math.abs(right.min[1] - 15) < 1e-3, `inner ${right.min[1]}`);
  assert.ok(Math.abs(right.min[2] - (4 - 0.075 - 1.2)) < 1e-3 && Math.abs(right.max[2] - (4 + 2.5 + 0.075 + 1.5)) < 1e-3, `z ${right.min[2]} … ${right.max[2]}`);
  // Along the car: the tab (3) with play, and a 1 mm end either side.
  assert.ok(Math.abs(right.max[0] - right.min[0] - (3 + 0.3 + 2)) < 1e-3);
  const tight = applyMounts(s, { tabs: [{ kind: 'afx', x: 30, side: 1 }], ...p, edge: 18.6 });
  assert.equal(tight.info.made, 0);
  assert.match(tight.info.warnings[0], /too close to the chassis tab/);
});
