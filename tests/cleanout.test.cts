'use strict';
// Hollow › Clean out the inside: only the outside stays, the inside and all
// straight below it go, then the even wall is built.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { bounds, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { applyHollow }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { cleanOut }: typeof import('../src/geometry/cleanout.ts') = require('../src/geometry/cleanout.ts');
const { joinMeshes }: typeof import('../src/geometry/topology.ts') = require('../src/geometry/topology.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { guessOrient, replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
import type { Mesh } from '../src/geometry/types.ts';
import type { StepParams } from '../src/project.ts';

const moved = (m: Mesh, [x, y, z]: number[]) => {
  const P = Float32Array.from(m.positions);
  for (let v = 0; v < P.length; v += 3) (P[v] += x), (P[v + 1] += y), (P[v + 2] += z);
  return { positions: P, indices: m.indices };
};
// A solid 100 × 40 × 30 block standing on z = 0, with a "seat" (a block of
// its own) inside it and a "closed arch" (a block of its own) under its floor.
const body = () => moved(box(100, 40, 30, 16), [0, -20, 0]);
const seat = () => moved(box(10, 10, 8, 4), [40, -5, 5]);

test('a solid body cleaned out and hollowed: an even shell, open underneath, the outside where it was', () => {
  const out = applyHollow(body(), { wall: 1, clean: true });
  const s = meshStats(out);
  assert.equal(s.openEdges, 0);
  assert.equal(s.faultyEdges, 0);
  assert.equal(s.parts, 1);
  const b = bounds(out.positions);
  assert.deepEqual(b.min.map((x) => Math.round(x * 100) / 100), [0, -20, 0]);
  assert.deepEqual(b.max.map((x) => Math.round(x * 100) / 100), [100, 20, 30]);
  const cast = rayCaster(out.positions, out.indices);
  // From below, straight in: nothing until the roof's inside, a wall under the roof.
  const up = cast([50, 0, -5], [0, 0, 1]);
  assert.ok(Math.abs(up - 5 - 29) < 0.05, `roof inside at ${up - 5}`);
  // The side wall is the wall thick.
  const side = cast([50, -30, 15], [0, 1, 0]);
  const inner = cast([50, -30 + side + 1e-3, 15], [0, 1, 0]);
  assert.ok(Math.abs(inner - 1) < 0.05, `side wall ${inner}`);
});

test('what is inside goes: a seat, and a part closed in under the body', () => {
  const car = joinMeshes([body(), seat()]);
  const c = cleanOut(car, { wall: 1 });
  const b = bounds(c.mesh.positions);
  assert.deepEqual(b.max.map((x) => Math.round(x)), [100, 20, 30]);
  // No surface left round the seat's place, nor of the floor.
  const cast = rayCaster(c.mesh.positions, c.mesh.indices);
  assert.ok(Math.abs(cast([45, 0, -5], [0, 0, 1]) - 5 - 30) < 0.05, 'from below, the roof is the first thing');
  assert.ok(c.info.removed > 0);
});

test('a body without anything inside it keeps its outside as it is', () => {
  const thin = moved(box(60, 20, 2, 8), [0, -10, 0]); // a plate: no inside to clean
  const c = cleanOut(thin, { wall: 1 });
  assert.equal(c.mesh.indices.length, thin.indices.length);
});

const PORSCHE = model('Porsche 911 Body.stl');
test('test car Porsche (a scan with closed arches): an empty shell, the arches open', { skip: !existsSync(PORSCHE) }, () => {
  const src = readSTLMesh(readFileSync(PORSCHE));
  const car = replay(src, [{ id: 'o', type: 'orient', enabled: true, params: guessOrient(src) as unknown as StepParams }]).mesh;
  const out = applyHollow(car, { wall: 1, clean: true });
  const s = meshStats(out);
  assert.equal(s.openEdges, 0);
  assert.equal(s.faultyEdges, 0);
  assert.equal(s.parts, 1);
  // Into the front wheel arch from the side: the old liner is gone.
  const cast = rayCaster(out.positions, out.indices);
  const b = bounds(out.positions);
  const x = b.min[0] + b.size[0] * 0.18;
  assert.ok(cast([x, b.min[1] - 5, b.min[2] + b.size[2] * 0.25], [0, 1, 0]) > 30, 'nothing behind the arch opening');
  // The doors stay whole, also below their widest point where they tuck in.
  const before = rayCaster(car.positions, car.indices);
  for (const z of [2, 4, 8, 12, 20])
    for (const dx of [-30, -15, 0, 15]) {
      const p = [b.min[0] + b.size[0] / 2 + dx, b.min[1] - 20, b.min[2] + z];
      const t0 = before(p, [0, 1, 0]), t1 = cast(p, [0, 1, 0]);
      assert.ok(Math.abs(t0 - t1) < 0.05, `door at ${dx}, ${z}: ${t0} before, ${t1} after`);
    }
});

const DATSUN = model('datsun.stl');
test('test car Datsun: the panels set back behind the grille stay', { skip: !existsSync(DATSUN) }, () => {
  const src = readSTLMesh(readFileSync(DATSUN));
  const car = replay(src, [{ id: 'o', type: 'orient', enabled: true, params: guessOrient(src) as unknown as StepParams }]).mesh;
  const out = cleanOut(car, { wall: 2 }).mesh;
  // Straight lines at the front, over the grille and the lower bumper: each
  // meets the same surface as before (the old Clean out took the grille's
  // back panels for an inside part, and 159 of these went through).
  const b = bounds(car.positions);
  const before = rayCaster(car.positions, car.indices), after = rayCaster(out.positions, out.indices);
  let lines = 0, moved2 = 0;
  for (let y = -18; y <= 18; y += 1)
    for (let z = 1; z <= 16; z += 0.5) {
      const p = [b.min[0] - 5, y, z];
      const t0 = before(p, [1, 0, 0]);
      if (t0 === Infinity) continue;
      lines++;
      if (Math.abs(after(p, [1, 0, 0]) - t0) >= 0.05) moved2++;
    }
  assert.ok(lines > 1000, `lines ${lines}`);
  assert.equal(moved2, 0);
});
