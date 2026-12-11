'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { findArches, fitReport, suggestChassis }: typeof import('../src/geometry/chassis.ts') = require('../src/geometry/chassis.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');

// James's test cars: never part of Anvil, only used when present.
const CARS = [
  { name: 'Main3', file: model('Main3.stl'), orient: { front: '+z', up: '+y' }, wheelbase: 114.5 },
  { name: 'Datsun', file: model('datsun.stl'), orient: { front: '-y', up: '+z' }, wheelbase: 48.7 },
];
for (const car of CARS) {
  test(`test car ${car.name}: arches found and a fitting chassis suggested`, { skip: !existsSync(car.file) }, () => {
    const { mesh } = replay(readSTLMesh(readFileSync(car.file)), [{ id: 'o', type: 'orient', enabled: true, params: car.orient }]);
    const found = findArches(mesh);
    assert.equal(found.arches.length, 2);
    assert.ok(Math.abs(found.arches[1].x - found.arches[0].x - car.wheelbase) < 1.5, `arches ${found.arches.map((a) => a.x.toFixed(1))}`);
    const c = suggestChassis(found);
    assert.deepEqual(fitReport(c, found).problems, []);
    // A shorter chassis is reported, by how much.
    const short = fitReport({ ...c, wheelbase: c.wheelbase - 2.5 }, found);
    assert.ok(short.problems.includes('wheelbase'));
    assert.ok(Math.abs(short.wheelbaseOff! - 2.5) < 0.06, `off ${short.wheelbaseOff}`); // the suggestion is rounded to 0.1 mm
    // Tyres pushed out are reported as sticking out.
    const wide = fitReport({ ...c, rear: { ...c.rear, inOut: c.rear.inOut + 3 } }, found);
    assert.ok(wide.problems.includes('rear-wide'));
  });
}

// Points over the surface of boxes (findArches only looks at the corners of the mesh).
function boxPoints(boxes: [number, number, number, number, number, number][], step = 0.5) {
  const out: number[] = [];
  for (const [x0, x1, y0, y1, z0, z1] of boxes)
    for (let x = x0; x <= x1 + 1e-9; x += step)
      for (let y = y0; y <= y1 + 1e-9; y += step)
        for (let z = z0; z <= z1 + 1e-9; z += step)
          if (x - x0 < step || x1 - x < step || y - y0 < step || y1 - y < step || z - z0 < step || z1 - z < step) out.push(x, y, z);
  return { positions: Float32Array.from(out) };
}

test('an open-wheeler: the axles go through slots under a narrow body, the tyres stand beside it', () => {
  // 100 mm long, 24 mm wide, with slots under it at -30 and +30 where the axles pass.
  const body = boxPoints([
    [-50, -33, -12, 12, 0, 16],
    [-33, -27, -12, 12, 8, 16],
    [-27, 26, -12, 12, 0, 16],
    [26, 34, -12, 12, 9, 16],
    [34, 50, -12, 12, 0, 16],
  ]);
  const found = findArches(body);
  assert.equal(found.arches.length, 2, `arches ${JSON.stringify(found.arches)}`);
  assert.ok(found.arches.every((a) => a.open));
  assert.ok(Math.abs(found.arches[0].x + 30) < 1 && Math.abs(found.arches[1].x - 30) < 1, `arches at ${found.arches.map((a) => a.x.toFixed(1))}`);
  const c = suggestChassis(found);
  assert.ok(Math.abs(c.wheelbase - 60) < 1, `wheelbase ${c.wheelbase}`);
  // Beside the body, not against it.
  for (const t of [c.front, c.rear]) assert.ok(t.inOut - t.width / 2 > 12, `tyre inner side at ${t.inOut - t.width / 2}`);
  assert.deepEqual(fitReport(c, found).problems, []);
});
