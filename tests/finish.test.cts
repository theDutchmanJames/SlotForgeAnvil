'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applySlice, bounds, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { partPieces }: typeof import('../src/geometry/finish.ts') = require('../src/geometry/finish.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineStep, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());
const skip = !built && 'engine not built';
const applyAddPart = (m: import('../src/geometry/types.ts').Mesh, params: object, ctx: import('../src/geometry/engine.ts').StepContext = {}) => engineStep(m, 'addpart', params, ctx);





test('slice: keep both sides, capped: a shell gets a ring, both halves are closed', () => {
  const s = shell();
  const out = applySlice(s, { axis: 'x', at: 50, keep: 'both', cap: true, gap: 10 });
  const st = meshStats(out);
  assert.equal(st.faultyEdges, 0);
  // The only open edges left are the bottom openings of the two halves.
  const open = meshStats(applySlice(s, { axis: 'x', at: 50, keep: 'below', cap: false })).openEdges;
  assert.ok(st.openEdges < open * 2, `${st.openEdges} vs ${open * 2}`);
  assert.equal(out.info.capped, 2);
  assert.ok(Math.abs(bounds(out.positions).size[0] - 110) < 1e-3, 'moved 10 apart');
  // A solid box sliced and capped is closed again, with half the volume.
  const solid = box(40, 40, 20, 6);
  const half = applySlice(solid, { axis: 'z', at: 10, keep: 'below', cap: true });
  assert.equal(meshStats(half).openEdges, 0);
  assert.ok(Math.abs(volume(half) - 40 * 40 * 10) < 1e-2, `${volume(half)}`);
});

test('slice at an angle: the cut slopes as asked and caps closed', () => {
  const solid = box(40, 40, 20, 6);
  const t = Math.tan((20 * Math.PI) / 180);
  const params = { axis: 'z', at: 10, tilt: 20, lean: 'x', pivot: 20 };
  const low = applySlice(solid, { ...params, keep: 'below', cap: true });
  const P = low.positions;
  for (let i = 0; i < P.length; i += 3) assert.ok(P[i + 2] <= 10 + t * (P[i] - 20) + 1e-4, 'nothing above the sloped cut');
  // Higher at the back (high X) than at the front.
  const topAt = (x0: number) => Math.max(...Array.from({ length: P.length / 3 }, (_, v) => v).filter((v) => Math.abs(P[v * 3] - x0) < 1e-4).map((v) => P[v * 3 + 2]));
  assert.ok(Math.abs(topAt(40) - (10 + 20 * t)) < 1e-3 && Math.abs(topAt(0) - (10 - 20 * t)) < 1e-3);
  const st = meshStats(low);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  // The plane passes through the middle, so the box is still halved.
  assert.ok(Math.abs(volume(low) - 40 * 40 * 10) < 1e-1, `${volume(low)}`);
  const high = applySlice(solid, { ...params, keep: 'above', cap: true });
  assert.ok(Math.abs(volume(high) - 40 * 40 * 10) < 1e-1, `${volume(high)}`);
  // A shell cut at an angle across, both kept, gets two rings.
  const both = applySlice(shell(), { axis: 'x', at: 50, tilt: -30, lean: 'z', pivot: 15, keep: 'both', cap: true });
  assert.equal(both.info.capped, 2);
  assert.equal(meshStats(both).faultyEdges, 0);
  // No tilt is the plain cut; a slope along the cut's own direction is refused.
  assert.deepEqual(applySlice(solid, { axis: 'z', at: 10, keep: 'below', tilt: 0 }).positions, applySlice(solid, { axis: 'z', at: 10, keep: 'below' }).positions);
  assert.throws(() => applySlice(solid, { axis: 'z', at: 10, keep: 'below', tilt: 10, lean: 'z' }));
});

test('an added part is placed, mirrored if asked, and joined to the body', { skip }, async () => {
  const part = box(4, 2, 2, 1);
  const pieces = partPieces(part, { x: 50, y: 10, z: 30, scale: 2, rz: 90, pair: true });
  assert.equal(pieces.length, 2);
  const b = bounds(pieces[0].positions);
  assert.ok(Math.abs(b.size[0] - 4) < 1e-4 && Math.abs(b.size[1] - 8) < 1e-4, 'scaled and turned');
  assert.ok(Math.abs(b.min[2] - 30) < 1e-4 && Math.abs((b.min[1] + b.max[1]) / 2 - 10) < 1e-4);
  assert.ok(volume(pieces[1]) > 0, 'mirror image faces outwards');
  const body = shell();
  const ctx = { parts: new Map([['p1', part]]) };
  const joined = await applyAddPart(body, { part: 'p1', place: { x: 50, z: 30 }, join: true }, ctx);
  assert.equal(meshStats(joined).parts, meshStats(body).parts, 'part of the body');
  assert.ok(volume(joined) > volume(body) + 10);
  const apart = await applyAddPart(body, { part: 'p1', place: {}, join: false }, ctx);
  assert.equal(apart.indices.length, body.indices.length);
  await assert.rejects(applyAddPart(body, { part: 'gone', name: 'Wing' }, ctx), /Wing/);
});
