'use strict';
// The Clay Hollow (clay.ts) on a simple body: a box with a wall, open
// underneath, with a window tunnel straight through both sides.
import type { Mesh, Vec3 } from '../src/geometry/types.ts';
const { test, before }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { setSolidLibrary }: typeof import('../src/geometry/shellwall.ts') = require('../src/geometry/shellwall.ts');
const { applyClayHollow }: typeof import('../src/geometry/clay.ts') = require('../src/geometry/clay.ts');
const { bounds }: typeof import('../src/geometry/bounds.ts') = require('../src/geometry/bounds.ts');
const { rayCasterFacing }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');

let body: Mesh;

before(async () => {
  const Module = (await import('manifold-3d')).default;
  const wasm = await Module();
  wasm.setup();
  setSolidLibrary(wasm);
  // 60 long, 30 wide, 20 high, a 1 mm wall, open underneath; a window 16 × 6 through both sides.
  const cube = (x: number, y: number, z: number, at: Vec3) => wasm.Manifold.cube([x, y, z]).translate(at);
  const shell = cube(60, 30, 20, [-30, -15, 0]).subtract(cube(58, 28, 20, [-29, -14, -1])).subtract(cube(16, 40, 6, [-8, -20, 11]));
  const raw = shell.getMesh();
  const positions = new Float32Array(raw.numVert * 3);
  for (let i = 0; i < raw.numVert; i++) positions.set(raw.vertProperties.subarray(i * raw.numProp, i * raw.numProp + 3), i * 3);
  body = { positions, indices: new Uint32Array(raw.triVerts) };
});

// The surfaces a ray passes, as depths along it.
function along(mesh: Mesh, from: number[], dir: number[]) {
  const cast = rayCasterFacing(mesh.positions, mesh.indices);
  const out: number[] = [];
  let p = from.slice(),
    t = 0;
  for (let k = 0; k < 10; k++) {
    const hit = cast(p, dir);
    if (!hit) break;
    t += hit.t;
    out.push(+t.toFixed(2));
    p = p.map((v, c) => v + dir[c] * (hit.t + 1e-4));
  }
  return out;
}

test('the clay finds the outside: the wall is carved inwards, the outside stays, the window stays open', () => {
  const r = applyClayHollow(body, { method: 'clay', wall: 2 });
  const b0 = bounds(body.positions),
    b = bounds(r.positions);
  for (let k = 0; k < 3; k++) assert.ok(b.min[k] >= b0.min[k] - 0.05 && b.max[k] <= b0.max[k] + 0.05, `bounds ${k}`);
  // The roof and a side: 2 mm (they were 1), the outside where it was.
  const roof = along(r, [20, 0, 25], [0, 0, -1]);
  assert.ok(Math.abs(roof[0] - 5) < 0.05, `roof at ${roof[0]}`);
  assert.ok(roof[1] - roof[0] > 1.85 && roof[1] - roof[0] < 2.15, `roof wall ${roof[1] - roof[0]}`);
  const side = along(r, [20, -25, 5], [0, 1, 0]);
  assert.ok(side[1] - side[0] > 1.85 && side[1] - side[0] < 2.15, `side wall ${side[1] - side[0]}`);
  // Straight through the window: nothing at all.
  assert.deepEqual(along(r, [0, -25, 14], [0, 1, 0]), []);
  // Open underneath: from below, the first thing met is the roof's inside.
  const up = along(r, [20, 0, -5], [0, 0, 1]);
  assert.ok(up[0] > 20 && up[0] < 23.5, `first met at ${up[0]}`);
  assert.equal(r.info.method, 'clay');
});
