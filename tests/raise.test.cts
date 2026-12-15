'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { encodeRuns, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { applyRaise }: typeof import('../src/geometry/raise.ts') = require('../src/geometry/raise.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
import type { Mesh } from '../src/geometry/types.ts';

// A flat 40 × 40 mm sheet, facing up.
function sheet(n = 20, size = 40) {
  const pos = [], idx = [];
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) pos.push((i / n) * size, (j / n) * size, 0);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i, b = a + 1, c = a + n + 2, d = a + n + 1;
      idx.push(a, b, c, a, c, d);
    }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}
const zAt = (m: Mesh, x: number, y: number) => {
  let best = Infinity, z = 0;
  for (let v = 0; v < m.positions.length / 3; v++) {
    const d = Math.hypot(m.positions[v * 3] - x, m.positions[v * 3 + 1] - y);
    if (d < best) [best, z] = [d, m.positions[v * 3 + 2]];
  }
  return z;
};
// The triangles whose middle lies in a square.
function facesIn(m: Mesh, x0: number, x1: number, y0: number, y1: number) {
  const out: number[] = [];
  for (let f = 0; f < m.indices.length / 3; f++) {
    let x = 0, y = 0;
    for (let k = 0; k < 3; k++) (x += m.positions[m.indices[f * 3 + k] * 3] / 3), (y += m.positions[m.indices[f * 3 + k] * 3 + 1] / 3);
    if (x > x0 && x < x1 && y > y0 && y < y1) out.push(f);
  }
  return out;
}

test('a raised selection moves out the whole way, and the soft edge blends it in', () => {
  const m = sheet();
  const r = applyRaise(m, { faces: encodeRuns(facesIn(m, 14, 26, 14, 26)), by: 1, soft: 6 });
  assert.ok(Math.abs(zAt(r, 20, 20) - 1) < 1e-6, 'the middle goes the whole way');
  const mid = zAt(r, 20, 30);
  assert.ok(mid > 0.05 && mid < 0.95, `part way in the soft edge (${mid})`);
  assert.equal(zAt(r, 2, 2), 0, 'beyond the soft edge nothing moves');
  assert.equal(meshStats(r).faultyEdges, 0);
  assert.ok(r.info.blended > 0);
});

test('sinking goes in, and with no soft edge the step is sharp', () => {
  const m = sheet();
  const r = applyRaise(m, { faces: encodeRuns(facesIn(m, 14, 26, 14, 26)), by: -0.5, soft: 0 });
  assert.ok(Math.abs(zAt(r, 20, 20) + 0.5) < 1e-6);
  assert.equal(zAt(r, 20, 30), 0, 'no blend');
  assert.equal(r.info.blended, 0);
});

// The area as the app keeps it: each selected triangle's three corners.
function areaOf(m: Mesh, faces: number[]) {
  return faces.flatMap((f) => [0, 1, 2].flatMap((k) => [0, 1, 2].map((c) => m.positions[m.indices[f * 3 + k] * 3 + c])));
}

test('an area kept as triangles raises the same, splitting a coarse sheet first so the blend is smooth', () => {
  const coarse = sheet(4);
  const area = areaOf(coarse, facesIn(coarse, 15, 25, 15, 25));
  const r = applyRaise(coarse, { area, by: 1, soft: 6 });
  assert.ok(r.info.added! > 0, 'long edges were split');
  assert.ok(Math.abs(zAt(r, 20, 20) - 1) < 1e-6);
  // Two coarse triangles meet at (20, 20); (24, 24) is 4 mm from both, in the 6 mm blend; (32, 32) is past it.
  const mid = zAt(r, 24, 24);
  assert.ok(mid > 0.05 && mid < 0.95, `part way in the soft edge (${mid})`);
  assert.equal(zAt(r, 32, 32), 0, 'beyond the blend nothing moves');
  assert.equal(meshStats(r).faultyEdges, 0);
});

test('with no soft edge it is a real step: a wall round the area, still one closed skin', () => {
  const m = sheet();
  const area = areaOf(m, facesIn(m, 14, 26, 14, 26));
  const r = applyRaise(m, { area, by: 1, soft: 0 });
  assert.ok(r.info.wall! > 0, 'a wall was built');
  assert.equal(meshStats(r).faultyEdges, 0, 'every edge is shared the right way round');
  // Right beside the rim: the panel stays at 0 just outside, the area is at 1 just inside.
  assert.equal(zAt(r, 20, 28), 0);
  assert.ok(Math.abs(zAt(r, 20, 20) - 1) < 1e-6);
  const sunk = applyRaise(m, { area, by: -0.5, soft: 0 });
  assert.equal(meshStats(sunk).faultyEdges, 0);
  assert.ok(Math.abs(zAt(sunk, 20, 20) + 0.5) < 1e-6, 'a recess with straight sides');
});

test('round a thin sheet, the underside under the area is left alone', () => {
  // Two faces of a 0.3 mm sheet: the top facing up, the bottom facing down.
  const top = sheet(10);
  const P = Array.from(top.positions), I = Array.from(top.indices), n = P.length / 3;
  for (let v = 0; v < n; v++) P.push(P[v * 3], P[v * 3 + 1], -0.3);
  const F = I.length / 3;
  for (let f = 0; f < F; f++) I.push(I[f * 3] + n, I[f * 3 + 2] + n, I[f * 3 + 1] + n);
  const both = { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
  // The bottom face lies right under the area, 0.3 mm away, facing the other way: it stays.
  const r = applyRaise(both, { area: areaOf(top, facesIn(top, 14, 26, 14, 26)), by: 1, soft: 3 });
  let bottomMoved = 0;
  for (let v = 0; v < r.positions.length / 3; v++) if (r.positions[v * 3 + 2] < -0.2 && Math.abs(r.positions[v * 3 + 2] + 0.3) > 1e-6) bottomMoved++;
  assert.equal(bottomMoved, 0);
});

test('a damaged or stale raise is refused', () => {
  assert.throws(() => applyRaise(sheet(), { faces: encodeRuns([0]), by: NaN }), /damaged/);
  assert.throws(() => applyRaise(sheet(2), { faces: encodeRuns([500]), by: 1 }), /no longer matches/);
});

test('a project with Raise or the new hammer heads is written as version 10', () => {
  const step = (type: string, params: object) => ({ id: 'a', type, enabled: true, params });
  assert.equal(fileVersion({ steps: [step('raise', { faces: [], by: 1 })] } as never), 10);
  assert.equal(fileVersion({ steps: [step('hammer', { blows: [{ kind: 'flatten' }] })] } as never), 10);
  assert.equal(fileVersion({ steps: [step('hammer', { blows: [{ kind: 'out' }] })] } as never), 1);
});
