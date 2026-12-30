'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applySlice, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { applyFloor }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineStep, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());
const skip = !built && 'engine not built';
const applyArchCut = (m: import('../src/geometry/types.ts').Mesh, params: object, ctx: import('../src/geometry/engine.ts').StepContext = {}) => engineStep(m, 'arches', params, ctx);

// A closed hollow box: a 1 mm wall all round, both skins, no openings.
function closedShell() {
  const outer = box(100, 40, 30, 16);
  const inner = box(98, 38, 28, 16);
  const pos = [...outer.positions];
  for (let i = 0; i < inner.positions.length; i += 3) pos.push(inner.positions[i] + 1, inner.positions[i + 1] + 1, inner.positions[i + 2] + 1);
  const off = outer.positions.length / 3;
  const idx = [...outer.indices];
  // The inner skin faces into the hollow: turned round.
  for (let i = 0; i < inner.indices.length; i += 3) idx.push(inner.indices[i] + off, inner.indices[i + 2] + off, inner.indices[i + 1] + off);
  for (let i = 1; i < pos.length; i += 3) pos[i] -= 20;
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

test('floor line on a shell closes the wall along the cut and leaves the inside open', () => {
  const out = applyFloor(closedShell(), { mode: 'cut', at: 5 });
  const st = meshStats(out);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  assert.equal(out.info.walls, 1);
  // Inside still open: the floor is a ring, not a plate across the body.
  const flat = [];
  for (let f = 0; f < out.indices.length; f += 3) {
    const zs = [0, 1, 2].map((k) => out.positions[out.indices[f + k] * 3 + 2]);
    if (zs.every((z) => Math.abs(z - 5) < 1e-4)) flat.push(f);
  }
  let area = 0;
  for (const f of flat) {
    const [a, b, c] = [0, 1, 2].map((k) => out.indices[f + k] * 3);
    const p = out.positions;
    area += Math.abs((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a])) / 2;
  }
  assert.ok(Math.abs(area - (100 * 40 - 98 * 38)) < 1, `ring area ${area}`);
  // The old open behaviour is still there when asked.
  assert.ok(meshStats(applyFloor(closedShell(), { mode: 'cut', at: 5, closeWalls: false })).openEdges > 0);
});


test('wheel arches cut through a shell close the wall round the cut', { skip }, async () => {
  const s = applyFloor(closedShell(), { mode: 'cut', at: 5 });
  const out = await applyArchCut(s, { cuts: [{ x: 25.3, z: 5, r: 10 }, { x: 75.3, z: 5, r: 10 }], fine: true });
  const st = meshStats(out);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  assert.ok(out.info.walls >= 2);
});

test('closing a cut whose outline crosses itself (skins through each other) still closes it', async () => {
  const { capPlane } = await import('../src/geometry/finish.ts');
  // A tube, open at the top (z = 10), whose cross-section is a figure eight.
  const ring = [[0, 0], [10, 6], [10, 0], [0, 6]]; // crosses itself between the 2nd and 4th side
  const N = ring.length;
  const pos = [], idx = [];
  for (const z of [0, 10]) for (const [x, y] of ring) pos.push(x, y, z);
  pos.push(5, 3, 0); // the bottom's middle
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    idx.push(i, j, N + j, i, N + j, N + i); // the sides
    idx.push(2 * N, j, i); // the bottom, a fan
  }
  const tube = { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
  assert.equal(meshStats(tube).openEdges, N, 'open at the top only');
  const c = capPlane(tube, 'z', 10);
  const st = meshStats(c.mesh);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
});

test('slice: a closed cut through a shell is a ring', () => {
  const out = applySlice(closedShell(), { axis: 'x', at: 50, keep: 'below', cap: true, walls: true });
  assert.equal(meshStats(out).openEdges, 0);
  assert.equal(out.info.capped, 1);
});

test('closing a cut with a small outline inside that runs its own way round (not a hole)', async () => {
  const { capPlane } = await import('../src/geometry/finish.ts');
  // Open-topped tubes ending at z = 10: an outer wall, a hole in it (turned
  // round, as a hollow's inner skin), and a small island running the outer's
  // way, as where a hollowed body's skins pass through each other.
  const pos: number[] = [], idx: number[] = [];
  const tube = (x0: number, y0: number, x1: number, y1: number, flip: boolean) => {
    const ring = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    const b = pos.length / 3;
    for (const z of [0, 10]) for (const [x, y] of ring) pos.push(x, y, z);
    const tri = (p: number, q: number, r: number) => (flip ? idx.push(p, r, q) : idx.push(p, q, r));
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      tri(b + i, b + j, b + 4 + j);
      tri(b + i, b + 4 + j, b + 4 + i);
    }
    tri(b, b + 2, b + 1);
    tri(b, b + 3, b + 2);
  };
  tube(0, 0, 20, 10, false);
  tube(2, 2, 8, 8, true);
  tube(12, 4, 14, 6, false);
  tube(9, 6, 7.5, 4, false); // crosses the hole's edge, first corner outside it
  const m = { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
  assert.equal(meshStats(m).openEdges, 16);
  const st = meshStats(capPlane(m, 'z', 10).mesh);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
});
