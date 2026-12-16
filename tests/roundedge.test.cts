'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applyRound, checkRound }: typeof import('../src/geometry/roundedge.ts') = require('../src/geometry/roundedge.ts');
const { boundaryLoops, pairEdges }: typeof import('../src/geometry/topology.ts') = require('../src/geometry/topology.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
import type { Mesh, Vec3 } from '../src/geometry/types.ts';

// A 20 mm cube; brushed along its top front edge (y 0, z 20).
const along = (): { at: Vec3; radius: number }[] => [2, 6, 10, 14, 18].map((x) => ({ at: [x, 0, 20], radius: 3 }));
// How far the edge came in at its middle, square to it.
const inset = (m: Mesh, y0: number, z0: number, sy: number) => {
  let best = Infinity;
  for (let v = 0; v < m.positions.length / 3; v++) {
    const [x, y, z] = [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]];
    if (Math.abs(x - 10) < 0.3) best = Math.min(best, (sy * (y - y0) + (z0 - z)) / Math.SQRT2);
  }
  return best;
};
const loops = (m: Mesh) => boundaryLoops(m.indices, pairEdges(m.indices, m.positions.length / 3, m.positions).twins).length;

test('a brushed square edge comes out as a round of the size set, and stays closed', () => {
  for (const size of [0.5, 1.5]) {
    const r = applyRound(box(20, 20, 20, 4), { strokes: along(), size });
    const want = (Math.SQRT2 - 1) * size;
    assert.ok(Math.abs(inset(r, 0, 20, 1) - want) < want * 0.1, `size ${size}: in ${inset(r, 0, 20, 1)} (a true round: ${want})`);
    assert.equal(loops(r), 0);
  }
});

test('only the brushed edge is rounded', () => {
  const r = applyRound(box(20, 20, 20, 4), { strokes: along(), size: 1 });
  assert.ok(inset(r, 20, 20, -1) < 1e-6, 'the back edge stays sharp');
});

test('edges softer than the angle are left, and an open rim stays where it is', () => {
  // A cube with no bottom: brushed along a bottom edge, which is the open rim.
  const b = box(20, 20, 20, 4);
  const keep: number[] = [];
  for (let f = 0; f < b.indices.length; f += 3) if (![0, 1, 2].every((k) => b.positions[b.indices[f + k] * 3 + 2] === 0)) keep.push(b.indices[f], b.indices[f + 1], b.indices[f + 2]);
  const open = { positions: b.positions, indices: Uint32Array.from(keep) };
  const r = applyRound(open, { strokes: [2, 10, 18].map((x) => ({ at: [x, 0, 0] as Vec3, radius: 3 })), size: 1 });
  const used = new Set(r.indices);
  for (let v = 0; v < r.positions.length / 3; v++)
    if (used.has(v) && r.positions[v * 3 + 2] === 0) assert.ok(r.positions[v * 3 + 1] === 0 || r.positions[v * 3 + 1] === 20 || r.positions[v * 3] === 0 || r.positions[v * 3] === 20, 'the open rim stays where it was');
  const soft = applyRound(box(20, 20, 20, 4), { strokes: along(), size: 1, angle: 120 });
  assert.equal(soft.info.edges, 0, 'a square edge is softer than 120°');
});

test('rounds refuse damaged settings', () => {
  assert.throws(() => checkRound({ strokes: [], size: 1 }), /Brush along/);
  assert.throws(() => checkRound({ strokes: along(), size: 0 }), /size/);
  assert.throws(() => checkRound({ strokes: [{ at: [0, 0] as unknown as Vec3, radius: 1 }], size: 1 }), /damaged/);
  assert.throws(() => checkRound({ strokes: along(), size: 1, angle: 1 }), /angle/);
});

test('a project with a round saves as version 10', () => {
  assert.equal(fileVersion({ steps: [{ id: 'a', type: 'round', enabled: true, params: {} }] } as never), 10);
});
