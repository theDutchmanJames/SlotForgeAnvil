'use strict';
// Scale (engine/src/place.cpp): every way at once, or one way only.
import type { Mesh } from '../src/geometry/types.ts';
import type { Project, StepParams } from '../src/project.ts';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { bounds }: typeof import('../src/geometry/bounds.ts') = require('../src/geometry/bounds.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { built, engineClient, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const skip = !built && 'engine not built';
after(stopEngine);
const scale = (m: Mesh, p: object) => engineClient().step('scale', p, [], m);

test('all ways, or the length, width or height alone', { skip }, async () => {
  const b = box(100, 40, 20, 4), size = (m: Mesh) => bounds(m.positions).size.map((x) => Math.round(x * 1000) / 1000);
  assert.deepEqual(size(await scale(b, { factor: 2 })), [200, 80, 40]);
  assert.deepEqual(size(await scale(b, { factor: 1.1, along: 'x' })), [110, 40, 20]);
  assert.deepEqual(size(await scale(b, { factor: 0.5, along: 'y' })), [100, 20, 20]);
  assert.deepEqual(size(await scale(b, { factor: 1.5, along: 'z' })), [100, 40, 30]);
});

test('nothing changes but the size: the same triangles, each number the old one times the factor; a file in inches', { skip }, async () => {
  const b = box(3.937, 1.5748, 0.7874, 7);
  for (const p of [{ factor: 25.4 }, { factor: 1 / 32, along: null }, { factor: 0.7873, along: 'y' }]) {
    const r = await scale(b, p), k = p.along ? 'xyz'.indexOf(p.along) : -1;
    assert.deepEqual(r.indices, b.indices);
    assert.deepEqual(r.positions, Float32Array.from(b.positions, (v, i) => (k < 0 || i % 3 === k ? v * p.factor : v)));
  }
  assert.deepEqual(bounds((await scale(b, { factor: 25.4 })).positions).size.map((x) => Math.round(x * 10) / 10), [100, 40, 20]);
});

test('a factor or a way that cannot be is said in words', { skip }, async () => {
  const b = box(1, 1, 1, 1);
  for (const factor of [0, -1, null, 'x']) await assert.rejects(scale(b, { factor }), /scale factor above 0/);
  for (const along of ['w', 'xy']) await assert.rejects(scale(b, { factor: 1, along }), /length, width or height/);
  await assert.rejects(scale(b, { factor: 1e39 }), /too large/);
});

test('a project that scales one way only is saved as version 8', () => {
  const step = (params: StepParams) => ({ steps: [{ type: 'scale', enabled: true, params }] }) as Pick<Project, 'steps'>; // only what fileVersion reads
  assert.equal(fileVersion(step({ factor: 1.2, along: 'x' })), 8);
  assert.ok(fileVersion(step({ factor: 1.2 })) < 8);
});

test('a project with AFX mounts is saved as version 9', () => {
  const tabs = (kind: string) => ({ steps: [{ type: 'mounts', enabled: true, params: { tabs: [{ kind, x: 0, side: 1 }] } as StepParams }] }) as Pick<Project, 'steps'>; // only what fileVersion reads
  assert.equal(fileVersion(tabs('afx')), 9);
  assert.ok(fileVersion(tabs('clip')) < 9);
});
