'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { bounds, meshStats, replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { applyHammer }: typeof import('../src/geometry/hammer.ts') = require('../src/geometry/hammer.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
import type { Mesh } from '../src/geometry/types.ts';

// A flat 40 × 40 mm sheet of 4 × 4 squares: coarse on purpose.
function sheet(n = 4, size = 40) {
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
  let best = Infinity, z = null;
  for (let v = 0; v < m.positions.length / 3; v++) {
    const d = Math.hypot(m.positions[v * 3] - x, m.positions[v * 3 + 1] - y);
    if (d < best) [best, z] = [d, m.positions[v * 3 + 2]];
  }
  return z!;
};

test('a blow from behind raises a smooth bump, strongest in the middle', () => {
  const r = applyHammer(sheet(), { blows: [{ at: [20, 20, 0], radius: 8, depth: 1, kind: 'out' }] });
  assert.ok(Math.abs(zAt(r, 20, 20) - 1) < 1e-6, 'full depth under the head');
  assert.ok(zAt(r, 24, 20) > 0.3 && zAt(r, 24, 20) < 0.9, 'less towards the edge');
  assert.equal(zAt(r, 35, 35), 0, 'nothing beyond the head');
  assert.ok(r.info.added! > 0, 'the coarse sheet was refined where the blow landed');
  assert.equal(meshStats(r).faultyEdges, 0);
});

test('a blow from outside pushes in; mirrored blows are just two blows', () => {
  const r = applyHammer(sheet(), { blows: [{ at: [20, 20, 0], radius: 8, depth: 0.5, kind: 'in' }] });
  assert.ok(Math.abs(zAt(r, 20, 20) + 0.5) < 1e-6);
});

test('a dolly holds its area in place', () => {
  const r = applyHammer(sheet(), {
    blows: [{ at: [20, 20, 0], radius: 10, depth: 1, kind: 'out' }],
    dollies: [{ at: [25, 20, 0], radius: 4 }],
  });
  assert.ok(Math.abs(zAt(r, 25, 20)) < 1e-6, 'held under the dolly');
  assert.ok(zAt(r, 17, 20) > 0.5, 'free elsewhere');
});

test('planishing evens out a dent', () => {
  const dented = applyHammer(sheet(8), { blows: [{ at: [20, 20, 0], radius: 4, depth: 1, kind: 'out' }] });
  const smoothed = applyHammer(dented, { blows: [{ at: [20, 20, 0], radius: 10, depth: 1, kind: 'planish' }] });
  assert.ok(zAt(smoothed, 20, 20) < zAt(dented, 20, 20) * 0.9);
});

test('flattening files a bump and a dent down to the panel around them', () => {
  const bumpy = applyHammer(sheet(10), {
    blows: [
      { at: [16, 20, 0], radius: 4, depth: 1, kind: 'out' },
      { at: [24, 20, 0], radius: 4, depth: 1, kind: 'in' },
    ],
  });
  const filed = applyHammer(bumpy, { blows: [{ at: [20, 20, 0], radius: 14, depth: 1, kind: 'flatten' }] });
  assert.ok(Math.abs(zAt(filed, 16, 20)) < Math.abs(zAt(bumpy, 16, 20)) * 0.5, 'the bump is filed down');
  assert.ok(Math.abs(zAt(filed, 24, 20)) < Math.abs(zAt(bumpy, 24, 20)) * 0.5, 'the dent comes up');
  assert.equal(meshStats(filed).faultyEdges, 0);
  const flat = applyHammer(sheet(), { blows: [{ at: [20, 20, 0], radius: 10, depth: 1, kind: 'flatten' }] });
  for (let v = 0; v < flat.positions.length / 3; v++) assert.ok(Math.abs(flat.positions[v * 3 + 2]) < 1e-6, 'a flat panel stays flat');
});

test('flattening keeps the crown of a curved panel, and only the bump goes', () => {
  // A bonnet-like sheet: 1 mm higher in the middle than at its sides.
  const crowned = sheet(16);
  const p = crowned.positions;
  for (let v = 0; v < p.length / 3; v++) p[v * 3 + 2] = 1 - ((p[v * 3] - 20) / 20) ** 2;
  const bumpy = applyHammer(crowned, { blows: [{ at: [20, 20, 1], radius: 3, depth: 0.5, kind: 'out' }] });
  const kept = applyHammer(bumpy, { blows: [{ at: [20, 20, 1], radius: 12, depth: 1, kind: 'flatten' }] });
  const flat = applyHammer(bumpy, { blows: [{ at: [20, 20, 1], radius: 12, depth: 1, kind: 'flatten', curve: false }] });
  assert.ok(Math.abs(zAt(kept, 20, 20) - 1) < 0.15, `the bump goes and the crown stays (${zAt(kept, 20, 20)})`);
  assert.ok(Math.abs(zAt(kept, 12, 20) - zAt(crowned, 12, 20)) < 0.1, 'the curve beside it stays');
  assert.ok(zAt(flat, 20, 20) < zAt(kept, 20, 20) - 0.05, 'filed flat, the top of the crown is taken down too');
});

test('a crease struck along a line raises a crisp ridge, not a round bump', () => {
  const line = (kind: 'ridge' | 'groove' | 'out') => Array.from({ length: 13 }, (_, i) => ({ at: [20, 8 + i * 2, 0] as [number, number, number], radius: 5, depth: 0.15, kind }));
  const ridge = applyHammer(sheet(16), { blows: line('ridge') });
  const round = applyHammer(sheet(16), { blows: line('out') });
  const top = zAt(ridge, 20, 20);
  assert.ok(top > 0.15, `raised (${top})`);
  // Crisp: two millimetres off the line it has fallen much further than a plain hammer line of the same height.
  const fall = (m: Mesh) => 1 - zAt(m, 22, 20) / zAt(m, 20, 20);
  assert.ok(fall(ridge) > fall(round) + 0.15, `ridge falls ${fall(ridge).toFixed(2)}, hammer ${fall(round).toFixed(2)}`);
  assert.equal(meshStats(ridge).faultyEdges, 0);
  // No triangle turned over.
  const P = ridge.positions, I = ridge.indices;
  for (let f = 0; f < I.length; f += 3) {
    const [a, b, c] = [I[f], I[f + 1], I[f + 2]];
    const nz = (P[b * 3] - P[a * 3]) * (P[c * 3 + 1] - P[a * 3 + 1]) - (P[b * 3 + 1] - P[a * 3 + 1]) * (P[c * 3] - P[a * 3]);
    assert.ok(nz > 0, 'a triangle turned over');
  }
  const groove = applyHammer(sheet(16), { blows: line('groove') });
  assert.ok(zAt(groove, 20, 20) < -0.15, "a groove sinks");
});

test('a soft move carries the panel under the head and bends the rest along', () => {
  const r = applyHammer(sheet(16), { blows: [{ at: [20, 20, 0], radius: 10, depth: 0, kind: 'move', move: [0, 0, 2] }] });
  assert.ok(Math.abs(zAt(r, 20, 20) - 2) < 1e-6, 'the middle goes all the way');
  assert.ok(zAt(r, 25, 20) > 0.5 && zAt(r, 25, 20) < 1.9, 'part way out from the middle');
  assert.equal(zAt(r, 35, 35), 0, 'nothing beyond the head');
  const side = applyHammer(sheet(16), { blows: [{ at: [20, 20, 0], radius: 10, depth: 0, kind: 'move', move: [3, 0, 0] }] });
  assert.ok(Math.abs(side.positions[0]) < 1e-9, 'a corner far off stays');
  assert.equal(meshStats(side).faultyEdges, 0);
  assert.throws(() => applyHammer(sheet(), { blows: [{ at: [0, 0, 0], radius: 5, depth: 0, kind: 'move' }] }), /damaged/, 'a move without its offset is refused');
});

test('a mirrored crease (its blows taking turns with the other side) is as clean as a single one', () => {
  const line = Array.from({ length: 13 }, (_, i) => ({ at: [20, 8 + i * 2, 0] as [number, number, number], radius: 5, depth: 0.15, kind: 'ridge' as const }));
  const other = line.map((b) => ({ ...b, at: [80, b.at[1], 0] as [number, number, number] }));
  const one = applyHammer(sheet(16), { blows: line });
  const both = applyHammer(sheet(16), { blows: line.flatMap((b, i) => [b, other[i]!]) });
  // Along the ridge the height is the same, so no scallops come back.
  for (const y of [16, 19, 21, 24]) assert.ok(Math.abs(zAt(both, 20, y) - zAt(one, 20, y)) < 1e-3, `at y ${y}`);
});

test('a broken blow is refused', () => {
  assert.throws(() => applyHammer(sheet(), { blows: [{ at: [0, 0, 0], radius: 0, depth: 1, kind: 'out' }] }), /damaged/);
});

const MAIN3 = model('Main3.stl');
test('test car Main3: flaring a rear arch, then hollowing', { skip: !existsSync(MAIN3) }, () => {
  const src = readSTLMesh(readFileSync(MAIN3));
  const o = { id: 'o', type: 'orient', enabled: true, params: { front: '+z', up: '+y' } };
  const f = { id: 'f', type: 'floor', enabled: true, params: { mode: 'cut', at: 3.5 } };
  const plain = replay(src, [o, f]).mesh;
  const b = bounds(plain.positions);
  // The body side above the rear arch: the outermost point in a small window there.
  const x0 = b.min[0] + b.size[0] * 0.78;
  const sideAt = (m: Mesh) => {
    let best = -Infinity;
    for (let v = 0; v < m.positions.length / 3; v++) {
      const [x, y, z] = m.positions.subarray(v * 3, v * 3 + 3);
      if (Math.abs(x - x0) < 3 && z > 22 && z < 28 && y > best) best = y;
    }
    return best;
  };
  const before = sideAt(plain);
  const at = [x0, before, 25];
  const h = { id: 'h', type: 'hammer', enabled: true, params: { blows: [{ at, radius: 12, depth: 1.5, kind: 'out' }] } };
  const t0 = performance.now();
  const { mesh, results } = replay(src, [o, f, h, { id: 'w', type: 'hollow', enabled: true, params: { wall: 1 } }]);
  const ms = performance.now() - t0;
  assert.deepEqual(results.map((r) => r.state), ['ok', 'ok', 'ok', 'ok'], JSON.stringify(results));
  const after = sideAt(mesh);
  assert.ok(after > before + 0.8, `side moved from ${before.toFixed(2)} to ${after.toFixed(2)}`);
  assert.equal(meshStats(mesh).faultyEdges, 0);
  assert.ok(ms < 30000, `took ${ms} ms`);
});
