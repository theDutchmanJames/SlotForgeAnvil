'use strict';
// Scale: every way at once, or one way only.
import type { Mesh } from '../src/geometry/types.ts';
import type { Project, StepParams } from '../src/project.ts';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applyScale }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { bounds }: typeof import('../src/geometry/bounds.ts') = require('../src/geometry/bounds.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');

test('one way only: the length, width or height alone changes', () => {
  const b = box(100, 40, 20, 4);
  const size = (m: Mesh) => bounds(m.positions).size.map((x) => Math.round(x * 1000) / 1000);
  assert.deepEqual(size(applyScale(b, { factor: 2 })), [200, 80, 40]);
  assert.deepEqual(size(applyScale(b, { factor: 1.1, along: 'x' })), [110, 40, 20]);
  assert.deepEqual(size(applyScale(b, { factor: 0.5, along: 'y' })), [100, 20, 20]);
  assert.deepEqual(size(applyScale(b, { factor: 1.5, along: 'z' })), [100, 40, 30]);
  assert.throws(() => applyScale(b, { factor: 1, along: 'w' }), /length, width or height/);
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
