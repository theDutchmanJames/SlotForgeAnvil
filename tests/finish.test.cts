'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { bounds, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { partPieces }: typeof import('../src/geometry/finish.ts') = require('../src/geometry/finish.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineStep, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());
const skip = !built && 'engine not built';
const applyAddPart = (m: import('../src/geometry/types.ts').Mesh, params: object, ctx: import('../src/geometry/engine.ts').StepContext = {}) => engineStep(m, 'addpart', params, ctx);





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
