'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { STAMP_DEFAULTS, checkStamp, stampOutlines }: typeof import('../src/geometry/stamps.ts') = require('../src/geometry/stamps.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
import type { StampKind } from '../src/geometry/stamps.ts';

const on = (kind: StampKind, more = {}) => ({ kind, at: [50, 0, 30], normal: [0, 0, 1], ...STAMP_DEFAULTS[kind], ...more });

test('each stamp is the pattern asked for', () => {
  assert.equal(stampOutlines(on('louvres', { count: 5 }))[0].polys.length, 5);
  assert.equal(stampOutlines(on('rivets', { count: 8 }))[0].polys.length, 8);
  assert.equal(stampOutlines(on('grille', { count: 6, rows: 3 }))[0].polys.length, 18);
  const filler = stampOutlines(on('filler'));
  assert.deepEqual(filler.map((o) => o.mode), ['raise', 'cut'], 'a cap with a groove round it');
  const [duct] = stampOutlines(on('duct', { size: 10, height: 3 }));
  const xs = duct.polys[0].map((p) => p[0]), ys = duct.polys[0].map((p) => p[1]);
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - 10) < 1e-9 && Math.abs(Math.max(...ys) - 1.5) < 1e-9, 'as long and wide as set, widest at its mouth');
});

test('damaged settings are refused', () => {
  assert.throws(() => checkStamp(on('rivets', { count: 0 })), /count/);
  assert.throws(() => checkStamp(on('rivets', { depth: 0 })), /depth/);
  assert.throws(() => checkStamp(on('rivets', { normal: [0, 0, 0] })), /Place the stamp/);
  assert.throws(() => checkStamp(on('star' as StampKind)), /Choose a stamp/);
});

test('a project with a stamp saves as version 10', () => {
  assert.equal(fileVersion({ steps: [{ id: 'a', type: 'stamp', enabled: true, params: {} }] } as never), 10);
});
