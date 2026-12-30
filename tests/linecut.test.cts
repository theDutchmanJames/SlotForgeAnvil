'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { checkLineCut, lineField, smoothLine, cutLine }: typeof import('../src/geometry/linecut.ts') = require('../src/geometry/linecut.ts');
const { boundaryLoops, pairEdges }: typeof import('../src/geometry/topology.ts') = require('../src/geometry/topology.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineStep, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after }: typeof import('node:test') = require('node:test');
after(() => stopEngine());
import type { Mesh } from '../src/geometry/types.ts';
const skip = !built && 'engine not built';
const applyLineCut = (m: import('../src/geometry/types.ts').Mesh, params: object, ctx: import('../src/geometry/engine.ts').StepContext = {}) => engineStep(m, 'linecut', params, ctx);

const loops = (m: Mesh) => boundaryLoops(m.indices, pairEdges(m.indices, m.positions.length / 3, m.positions).twins).length;
const maxZ = (m: Mesh) => {
  let z = -Infinity;
  for (let i = 0; i < m.indices.length; i++) z = Math.max(z, m.positions[m.indices[i] * 3 + 2]);
  return z;
};
// A straight line across the shell from the side, 20 mm up (the shell is 30 high).
const roofLine = { view: 'side' as const, points: [[-10, 20], [50, 20], [110, 20]] };

test('line cut from the side: the roof goes, and the cut edge of a hollow body is closed into a wall', { skip }, async () => {
  const s = shell();
  const r = await applyLineCut(s, roofLine);
  assert.ok(r.info.removed > 0);
  assert.ok(maxZ(r) < 20.01, `nothing above the line (${maxZ(r)})`);
  assert.ok(r.info.rims >= 1, 'outer and inner skins joined');
  assert.equal(r.info.caps, 0, 'no lid on a hollow body');
  assert.equal(loops(r), loops(s), 'no new openings: only the ones the shell had');
});

test('a closed body whose wall the cut meets in several pieces is closed all the same', { skip }, async () => {
  // A closed box with two rooms inside (a wall down the middle): cut across,
  // the wall's section is one area with two holes, which no pairing of loops closes.
  const Module = (await import('manifold-3d')).default;
  const wasm = await Module();
  wasm.setup();
  const cube = (x: number, y: number, z: number, at: number[]) => wasm.Manifold.cube([x, y, z]).translate(at as [number, number, number]);
  const s = cube(100, 40, 30, [0, -20, 0]).subtract(cube(48, 38, 28, [1, -19, 1])).subtract(cube(48, 38, 28, [51, -19, 1]));
  const raw = s.getMesh();
  const mesh = { positions: Float32Array.from(raw.vertProperties), indices: Uint32Array.from(raw.triVerts) };
  const r = await applyLineCut(mesh, roofLine);
  assert.equal(loops(r), 0, 'no open edges');
  assert.equal(r.info.open, 0);
  assert.ok(maxZ(r) < 20.01);
});

test('line cut through a solid body: the cut is capped flat, so it stays closed', { skip }, async () => {
  const b = box(100, 40, 30, 10);
  for (let i = 1; i < b.positions.length; i += 3) b.positions[i] -= 20;
  const r = await applyLineCut(b, roofLine);
  assert.ok(maxZ(r) < 20.01);
  assert.equal(loops(r), 0, 'closed');
});

test('line cut through a single skin (a game model): no lid is put over the opening', { skip }, async () => {
  // A box with no bottom: one skin, open underneath.
  const b = box(100, 40, 30, 10);
  const keep: number[] = [];
  for (let f = 0; f < b.indices.length; f += 3) {
    const zs = [0, 1, 2].map((k) => b.positions[b.indices[f + k] * 3 + 2]);
    if (!zs.every((z) => z === 0)) keep.push(b.indices[f], b.indices[f + 1], b.indices[f + 2]);
  }
  for (let i = 1; i < b.positions.length; i += 3) b.positions[i] -= 20;
  const r = await applyLineCut({ positions: b.positions, indices: Uint32Array.from(keep) }, roofLine);
  assert.equal(loops(r), 2, 'open underneath as it was, and open where it was cut');
});

test('line cut, left open: the edge stays open when asked', { skip }, async () => {
  const s = shell();
  const r = await applyLineCut(s, { ...roofLine, rim: false });
  assert.ok(loops(r) > loops(s));
});

// (a closed body is cut by Anvil's engine, as in the app)
test('a closed outline from the top opens a cockpit through the roof, with a clean wall round it', { skip: !built && 'engine not built' }, async () => {
  const s = shell();
  const out = await replayEngine(s, [{ id: 'l', type: 'linecut', enabled: true, params: { view: 'top', closed: true, points: [[30, -10], [70, -10], [70, 10], [30, 10]] } }]);
  const r = { ...out.mesh, info: out.results[0]!.info as { rims: number } };
  const P = r.positions, T = r.indices;
  for (let f = 0; f < T.length; f += 3) {
    const c = [0, 1, 2].map((k) => (P[T[f] * 3 + k] + P[T[f + 1] * 3 + k] + P[T[f + 2] * 3 + k]) / 3);
    assert.ok(!(c[0] > 31 && c[0] < 69 && c[1] > -9 && c[1] < 9), `nothing left inside the outline (${c})`);
  }
  assert.equal(r.info.rims, 1);
  assert.equal(loops(r), loops(s));
});

test('mirror: an outline on one side is cut on the other side too', () => {
  const f = lineField({ view: 'top', closed: true, mirror: true, points: [[30, 5], [70, 5], [70, 15], [30, 15]] });
  assert.ok(f([50, 10, 30]) > 0, 'its own side');
  assert.ok(f([50, -10, 30]) > 0, 'the other side');
  assert.ok(f([50, 0, 30]) < 0, 'the middle stays');
});

test('swap: an open line takes away the other side; a closed one everything outside it', { skip }, async () => {
  assert.ok(lineField(roofLine)([50, 0, 25]) > 0, 'above goes');
  assert.ok(lineField({ ...roofLine, flip: true })([50, 0, 25]) < 0, 'swapped: above stays');
  const s = shell();
  await assert.rejects(applyLineCut(s, { view: 'top', closed: true, flip: true, points: [[45, -5], [55, -5], [55, 5], [45, 5]] }), /most of the body/);
});

test('line cut refuses a damaged or missing line, and a line off the body', { skip }, async () => {
  assert.throws(() => checkLineCut({ view: 'side', points: [[0, 0]] }), /at least 2/);
  assert.throws(() => checkLineCut({ view: 'top', closed: true, points: [[0, 0], [1, 1]] }), /at least 3/);
  assert.throws(() => checkLineCut({ view: 'side', points: [[0, 0], [Number.NaN, 1]] }), /damaged/);
  assert.throws(() => checkLineCut({ view: 'nope' as 'side', points: [[0, 0], [9, 9]] }), /view/);
  await assert.rejects(applyLineCut(shell(), { view: 'side', points: [[-10, 50], [110, 50]] }), /does not cut/);
});

test('a project with a line cut saves as version 10', () => {
  assert.equal(fileVersion({ steps: [{ id: 'a', type: 'linecut', enabled: true, params: {} }] } as never), 10);
});

test('a smooth cut line runs through its points and rounds the corners', () => {
  const pts = [[0, 0], [10, 10], [20, 0], [30, 10]];
  const open = smoothLine(pts, false);
  for (const q of pts) assert.ok(open.some((r) => Math.hypot(r[0] - q[0], r[1] - q[1]) < 1e-9), `through ${q}`);
  assert.ok(open.length > 40, 'in small steps');
  // Between two points it leaves the straight line, to come round the corner smoothly.
  assert.ok(open.some((r) => r[0] > 1 && r[0] < 9 && Math.abs(r[1] - r[0]) > 0.3), 'rounds the corner');
  // A closed outline comes round to its start without doubling it.
  const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const closed = smoothLine(sq, true);
  const last = closed[closed.length - 1];
  assert.ok(Math.hypot(last[0] - sq[0][0], last[1] - sq[0][1]) > 0.1);
  for (const q of sq) assert.ok(closed.some((r) => Math.hypot(r[0] - q[0], r[1] - q[1]) < 1e-9));
  // Without smooth the line is the points; with it, the cut follows the curve.
  const p = { view: 'side' as const, points: pts, closed: false };
  assert.deepEqual(cutLine(p), pts);
  assert.ok(cutLine({ ...p, smooth: true }).length > pts.length);
  const straight = lineField(p), smooth = lineField({ ...p, smooth: true });
  // Near the corners the two cut differently.
  let differ = 0;
  for (let x = 1; x < 30; x += 0.5) for (let y = 0; y < 11; y += 0.5) if (Math.sign(straight([x, 0, y])) !== Math.sign(smooth([x, 0, y]))) differ++;
  assert.ok(differ > 5, `the smooth cut follows the curve (${differ})`);
});
