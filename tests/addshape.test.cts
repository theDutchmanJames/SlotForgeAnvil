'use strict';
const { before, test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applyShape, checkShape, shapeField, shapeMeshes }: typeof import('../src/geometry/addshape.ts') = require('../src/geometry/addshape.ts');
const { setSolidLibrary }: typeof import('../src/geometry/shellwall.ts') = require('../src/geometry/shellwall.ts');
const { boundaryLoops, pairEdges }: typeof import('../src/geometry/topology.ts') = require('../src/geometry/topology.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
import type { Mesh } from '../src/geometry/types.ts';

before(async () => {
  const Module = (await import('manifold-3d')).default;
  const wasm = await Module();
  wasm.setup();
  setSolidLibrary(wasm);
});

const volume = (m: Mesh) => {
  const P = m.positions, T = m.indices;
  let v = 0;
  for (let f = 0; f < T.length; f += 3) {
    const a = T[f] * 3, b = T[f + 1] * 3, c = T[f + 2] * 3;
    v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  return v;
};
const loops = (m: Mesh) => boundaryLoops(m.indices, pairEdges(m.indices, m.positions.length / 3, m.positions).twins).length;
// The 100 × 40 × 30 box, centred across on Y = 0.
const solid = () => {
  const b = box(100, 40, 30, 10);
  for (let i = 1; i < b.positions.length; i += 3) b.positions[i] -= 20;
  return b;
};
const base = { at: [50, 0, 30], size: [20, 10, 6], mode: 'add' as const };

test('shapes are closed and face outwards, with the size asked for', () => {
  const near = (a: number, b: number, tol: number) => assert.ok(Math.abs(a - b) <= tol, `${a} ≈ ${b}`);
  for (const [kind, want, tol] of [['box', 1200, 1e-3], ['round', Math.PI * 10 * 5 * 6, 6], ['wedge', 600, 1e-3]] as const) {
    const [m] = shapeMeshes({ ...base, kind });
    assert.equal(loops(m), 0, `${kind} is closed`);
    near(volume(m), want, tol);
  }
  // Turned, the size stays.
  const [t] = shapeMeshes({ ...base, kind: 'box', turn: [10, 20, 30] });
  near(volume(t), 1200, 1e-2);
});

test('the shape field is positive inside, negative outside; the wedge is low at the front', () => {
  const f = shapeField({ ...base, kind: 'wedge' });
  assert.ok(f([55, 0, 30]) > 0, 'in the middle');
  assert.ok(f([42, 0, 31]) < 0, 'over the low front');
  assert.ok(f([58, 0, 32]) > 0, 'under the high rear');
  assert.ok(f([50, 6, 30]) < 0, 'beside it');
  const r = shapeField({ ...base, kind: 'round', pair: true, at: [50, 10, 30] });
  assert.ok(r([50, -10, 30]) > 0, 'its pair on the other side');
});

test('on a solid body a shape is joined or cut cleanly', () => {
  const b = solid();
  const v0 = volume(b);
  const add = applyShape(b, { ...base, kind: 'box' });
  assert.equal(add.info.how, 'solid');
  assert.ok(Math.abs(volume(add) - (v0 + 600)) < 1, `half the box stands proud (${volume(add) - v0})`);
  assert.equal(loops(add), 0);
  const cut = applyShape(b, { ...base, kind: 'box', mode: 'cut' });
  assert.ok(Math.abs(volume(cut) - (v0 - 600)) < 1, `half the box is cut in (${v0 - volume(cut)})`);
  assert.equal(loops(cut), 0);
  const two = applyShape(b, { ...base, kind: 'round', mode: 'cut', at: [50, 10, 30], pair: true });
  assert.ok(volume(two) < v0 - 500, 'both sides cut');
});

test('a closed hollow shell: a cut through the roof is a clean hole, its sides walled', () => {
  const s = shell();
  const cut = applyShape(s, { ...base, kind: 'round', mode: 'cut', size: [12, 12, 10] });
  assert.equal(cut.info.how, 'solid');
  assert.equal(loops(cut), 0);
  assert.ok(volume(cut) < volume(s), 'the wall where the hole is goes');
});

test('an open body (two skins, not joined): an added shape is its own piece, and a cut opens the wall with a clean edge', () => {
  const s = shell();
  // Take off the band along the bottom that joins the skins.
  const keep: number[] = [];
  for (let f = 0; f < s.indices.length; f += 3) {
    const zs = [0, 1, 2].map((k) => s.positions[s.indices[f + k] * 3 + 2]);
    if (!zs.every((z) => z < 0.6)) keep.push(s.indices[f], s.indices[f + 1], s.indices[f + 2]);
  }
  const open = { positions: s.positions, indices: Uint32Array.from(keep) };
  const add = applyShape(open, { ...base, kind: 'box' });
  assert.equal(add.info.how, 'piece');
  assert.equal(add.indices.length, open.indices.length + 36);
  const cut = applyShape(open, { ...base, kind: 'round', mode: 'cut', size: [12, 12, 10] });
  assert.equal(cut.info.how, 'opening');
  assert.ok(cut.info.pocket, 'the hole has sides from the shape');
  assert.equal(cut.info.rims, 2, 'its sides joined to the outer and the inner skin');
  assert.equal(loops(cut), loops(open), 'no new open edges');
  // Not right through: a pocket 0.5 mm deep in the 1 mm wall, with a floor.
  const pocket = applyShape(open, { ...base, kind: 'box', mode: 'cut', at: [50, 0, 30], size: [10, 6, 1] });
  assert.equal(pocket.info.rims, 1);
  assert.equal(loops(pocket), loops(open), 'closed: sides and a floor');
  const cast = rayCaster(pocket.positions, pocket.indices);
  assert.ok(Math.abs(31 - cast([50, 0, 31], [0, 0, -1]) - 29.5) < 0.05, 'the floor is 0.5 mm down');
  assert.throws(() => applyShape(open, { ...base, kind: 'box', mode: 'cut', at: [50, 0, 80] }), /does not reach/);
});

test('shapes refuse damaged settings', () => {
  assert.throws(() => checkShape({ ...base, kind: 'star' as 'box' }), /a box, a round, a wedge, a rounded box or a NACA duct/);
  assert.throws(() => checkShape({ ...base, kind: 'box', size: [0, 1, 1] }), /length, width and height/);
  assert.throws(() => checkShape({ ...base, kind: 'box', at: [1, 2] }), /Place the shape/);
  assert.throws(() => checkShape({ ...base, kind: 'box', mode: 'melt' as 'add' }), /added or cut/);
});

test('a project with a shape saves as version 10', () => {
  assert.equal(fileVersion({ steps: [{ id: 'a', type: 'addshape', enabled: true, params: {} }] } as never), 10);
});
