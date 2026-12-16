'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { STAMP_DEFAULTS, applyStamp, checkStamp, stampOutlines }: typeof import('../src/geometry/stamps.ts') = require('../src/geometry/stamps.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
import type { Mesh } from '../src/geometry/types.ts';
import type { StampKind } from '../src/geometry/stamps.ts';

// The 100 × 40 × 30 box, centred across; stamps on its top.
const solid = () => {
  const b = box(100, 40, 30, 10);
  for (let i = 1; i < b.positions.length; i += 3) b.positions[i] -= 20;
  return b;
};
const on = (kind: StampKind, more = {}) => ({ kind, at: [50, 0, 30], normal: [0, 0, 1], ...STAMP_DEFAULTS[kind], ...more });
const zRange = (m: Mesh, near: (x: number, y: number) => boolean) => {
  let lo = Infinity, hi = -Infinity;
  for (let v = 0; v < m.positions.length / 3; v++) {
    const [x, y, z] = [m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]];
    if (z > 25 && near(x, y)) (lo = Math.min(lo, z)), (hi = Math.max(hi, z));
  }
  return [lo, hi];
};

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

test('a stamp raises or presses in the surface under it by its depth', () => {
  const up = applyStamp(solid(), on('rivets', { count: 3, size: 1, gap: 2, depth: 0.25 }));
  assert.ok(up.info.moved > 0);
  const [, hi] = zRange(up, (x, y) => Math.abs(x - 50) < 5 && Math.abs(y) < 2);
  assert.ok(Math.abs(hi - 30.25) < 1e-4, `raised 0.25 (${hi})`);
  const down = applyStamp(solid(), on('louvres', { count: 3, depth: 0.4, mode: 'cut' }));
  const [lo] = zRange(down, (x, y) => Math.abs(x - 50) < 6 && Math.abs(y) < 4);
  assert.ok(Math.abs(lo - 29.6) < 1e-4, `pressed in 0.4 (${lo})`);
  const [lo2, hi2] = zRange(down, (x, y) => Math.abs(x - 20) < 3 && Math.abs(y) < 3);
  assert.ok(lo2 === 30 && hi2 === 30, 'away from it nothing moves');
});

test('both sides: the stamp is mirrored across the centre line', () => {
  const r = applyStamp(solid(), on('filler', { at: [50, 10, 30], pair: true, depth: 0.3 }));
  const [, a] = zRange(r, (x, y) => Math.abs(x - 50) < 1 && Math.abs(y - 10) < 1);
  const [, b] = zRange(r, (x, y) => Math.abs(x - 50) < 1 && Math.abs(y + 10) < 1);
  assert.ok(Math.abs(a - 30.3) < 1e-4 && Math.abs(b - 30.3) < 1e-4, `${a} ${b}`);
});

test('a stamp off the body says so; damaged settings are refused', () => {
  const r = applyStamp(solid(), on('rivets', { at: [50, 0, 60] }));
  assert.match(r.info.warnings[0] ?? '', /not on the body/);
  assert.throws(() => checkStamp(on('rivets', { count: 0 })), /count/);
  assert.throws(() => checkStamp(on('rivets', { depth: 0 })), /depth/);
  assert.throws(() => checkStamp(on('rivets', { normal: [0, 0, 0] })), /Place the stamp/);
  assert.throws(() => checkStamp(on('star' as StampKind)), /Choose a stamp/);
});

test('pressed in: the wall left behind is checked (1 mm wall)', () => {
  const s = shell();
  const at = { at: [50, 0, 30], normal: [0, 0, 1] };
  const ok = applyStamp(s, { ...on('grille', { mode: 'cut', depth: 0.3 }), ...at });
  assert.deepEqual(ok.info.warnings, [], '0.7 mm left: fine');
  const thin = applyStamp(s, { ...on('grille', { mode: 'cut', depth: 0.7 }), ...at });
  assert.match(thin.info.warnings[0] ?? '', /leaves only 0\.3\d mm of wall/);
  const through = applyStamp(s, { ...on('grille', { mode: 'cut', depth: 1.2 }), ...at });
  assert.match(through.info.warnings[0] ?? '', /breaks through/);
  const raised = applyStamp(s, { ...on('grille', { mode: 'raise', depth: 1.2 }), ...at });
  assert.deepEqual(raised.info.warnings, [], 'raised: nothing to check');
});

test('a project with a stamp saves as version 10', () => {
  assert.equal(fileVersion({ steps: [{ id: 'a', type: 'stamp', enabled: true, params: {} }] } as never), 10);
});
