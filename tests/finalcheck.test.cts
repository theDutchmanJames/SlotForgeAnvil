'use strict';
// Final check's row about the wall, from what the body is (finalcheck.ts and bodyKind of geometry/repair.ts).
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { hasWall, wallLine }: typeof import('../src/finalcheck.ts') = require('../src/finalcheck.ts');
const { bodyKind }: typeof import('../src/geometry/repair.ts') = require('../src/geometry/repair.ts');
const { built, engineCheck, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type Facts = import('../src/finalcheck.ts').WallFacts;
after(() => stopEngine());

const line = (f: Partial<Facts>) => wallLine({ hollowed: false, kind: 'solid', wall: null, min: 0.6, process: 'resin', size: (v) => `${v} mm`, ...f });
/** A block without its underside: one skin. */
const skin = (at = 0, size = 1): Mesh => {
  const b = box(60 * size, 24 * size, 16 * size, 4 * size), idx: number[] = [];
  for (let f = 0; f < b.indices.length; f += 3) if ([0, 1, 2].some((k) => b.positions[b.indices[f + k]! * 3 + 2]! > 1e-6)) idx.push(...b.indices.subarray(f, f + 3));
  return { positions: b.positions.map((v, i) => (i % 3 ? v : v + at)), indices: Uint32Array.from(idx) };
};
const beside = (...l: Mesh[]): Mesh => {
  const pos: number[] = [], idx: number[] = [];
  for (const m of l) { const n = pos.length / 3; for (const v of m.positions) pos.push(v); for (const v of m.indices) idx.push(v + n); }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
};

test('a skin without thickness cannot be printed: it is not called heavy, and Scan Hollow is the way out', () => {
  const s = line({ kind: 'skin' });
  assert.deepEqual([s.state, s.tool, s.scan], ['bad', 'hollow', true]);
  assert.match(s.text, /without thickness, so it cannot be printed/);
  assert.doesNotMatch(s.text, /heavy/);
  assert.match(line({ kind: 'solid' }).text, /not hollowed: it will be heavy/);
  assert.deepEqual([line({ kind: null }).state, line({ kind: null, hollowed: true }).text], ['wait', 'Measuring the wall…']);
});

test('a model that came as a shell has its wall measured like one from Hollow', () => {
  assert.ok(hasWall({ hollowed: false, kind: 'shell' }) && !hasWall({ hollowed: false, kind: 'skin' }));
  const wall = { count: 0, thinnest: Infinity, median: 1.1 };
  assert.deepEqual(line({ kind: 'shell', wall }), { state: 'ok', text: '1.1 mm, nowhere under 0.6 mm.' });
  assert.match(line({ hollowed: true, wall: { count: 2, thinnest: 0.3, median: 1 } }).text, /^2 thin spots under the 0\.6 mm that resin prints well, the thinnest 0\.3 mm\. The rest is 1 mm\.$/);
});

test('what the body is does not change by what lies loose beside it', { skip: !built && 'engine not built' }, async () => {
  const kind = async (m: Mesh) => { const c = await engineCheck(m), z = m.positions.filter((_, i) => i % 3 === 2); return [c.kind, bodyKind(c, Math.max(...z) - Math.min(...z))]; };
  const bits = [skin(80, 0.6), skin(130, 0.6)], blocks = [80, 130].map((at) => { const b = box(30, 12, 8, 3); return { positions: b.positions.map((v, i) => (i % 3 ? v : v + at)), indices: b.indices }; });
  assert.deepEqual(await kind(skin()), ['skin', 'skin']);
  assert.deepEqual(await kind(beside(skin(), ...bits)), ['many', 'skin']);
  assert.deepEqual(await kind(shell()), ['shell', 'shell']);
  assert.deepEqual(await kind(beside(box(60, 24, 16, 4), ...blocks)), ['many', 'solid']);
});
