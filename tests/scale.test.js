// Scale: every way at once, or one way only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyScale } from '../src/geometry/engine.js';
import { bounds } from '../src/geometry/bounds.js';
import { fileVersion } from '../src/project.js';
import { box } from './shapes.js';

test('one way only: the length, width or height alone changes', () => {
  const b = box(100, 40, 20, 4);
  const size = (m) => bounds(m.positions).size.map((x) => Math.round(x * 1000) / 1000);
  assert.deepEqual(size(applyScale(b, { factor: 2 })), [200, 80, 40]);
  assert.deepEqual(size(applyScale(b, { factor: 1.1, along: 'x' })), [110, 40, 20]);
  assert.deepEqual(size(applyScale(b, { factor: 0.5, along: 'y' })), [100, 20, 20]);
  assert.deepEqual(size(applyScale(b, { factor: 1.5, along: 'z' })), [100, 40, 30]);
  assert.throws(() => applyScale(b, { factor: 1, along: 'w' }), /length, width or height/);
});

test('a project that scales one way only is saved as version 8', () => {
  const step = (params) => ({ steps: [{ type: 'scale', enabled: true, params }] });
  assert.equal(fileVersion(step({ factor: 1.2, along: 'x' })), 8);
  assert.ok(fileVersion(step({ factor: 1.2 })) < 8);
});

test('a project with AFX mounts is saved as version 9', () => {
  const tabs = (kind) => ({ steps: [{ type: 'mounts', enabled: true, params: { tabs: [{ kind, x: 0, side: 1 }] } }] });
  assert.equal(fileVersion(tabs('afx')), 9);
  assert.ok(fileVersion(tabs('clip')) < 9);
});
