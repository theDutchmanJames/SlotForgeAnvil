'use strict';
// The Shell Hollow (shellhollow/) on a simple body: a box with a 0.6 mm wall,
// open underneath, with two wheel arches cut out of each side, and a chassis
// whose tyres stand in them.
import type { Mesh, Vec3 } from '../src/geometry/types.ts';
import type { ShellChassis } from '../src/geometry/shellhollow/types.ts';
const { test, before }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { setSolidLibrary }: typeof import('../src/geometry/shellwall.ts') = require('../src/geometry/shellwall.ts');
const { applyShellHollow }: typeof import('../src/geometry/shellhollow/index.ts') = require('../src/geometry/shellhollow/index.ts');
const { bounds }: typeof import('../src/geometry/bounds.ts') = require('../src/geometry/bounds.ts');
const { rayCasterFacing }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');

let body: Mesh;
// The arches' middles (x), the axles of the chassis below.
const AXLES = [-30, 30];
const chassis: ShellChassis = {
  frontX: -30,
  wheelbase: 60,
  front: { diameter: 16, width: 6, inOut: 15 },
  rear: { diameter: 16, width: 6, inOut: 15 },
};

before(async () => {
  const Module = (await import('manifold-3d')).default;
  const wasm = await Module();
  wasm.setup();
  setSolidLibrary(wasm);
  // 100 long, 40 wide, 25 high, a 0.6 mm wall, open underneath; each arch 14 long and 10 high, through both sides.
  const cube = (x: number, y: number, z: number, at: Vec3) => wasm.Manifold.cube([x, y, z]).translate(at);
  let shell = cube(100, 40, 25, [-50, -20, 0]).subtract(cube(98.8, 38.8, 25, [-49.4, -19.4, -1]));
  for (const x of AXLES) shell = shell.subtract(cube(14, 50, 10, [x - 7, -25, -1]));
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

test('the shell keeps the outer skin, builds the wall inwards, and clears the arches right across', () => {
  const r = applyShellHollow(body, { method: 'shell', wall: 1, chassis });
  // One piece, nothing left over.
  assert.equal(r.info.method, 'shell');
  assert.equal(r.info.loose.length, 0, JSON.stringify(r.info.loose));
  assert.ok(r.info.chassis);
  assert.equal(r.info.arches.filter((a) => !a.open).length, 4, JSON.stringify(r.info.arches));
  // The outer skin where the stock has it: a side from outside, the roof from above.
  const side = along(r, [0, -30, 15], [0, 1, 0]);
  assert.ok(Math.abs(side[0] - 10) < 0.02, `side met at ${side[0]}`);
  const roof = along(r, [0, 0, 35], [0, 0, -1]);
  assert.ok(Math.abs(roof[0] - 10) < 0.02, `roof met at ${roof[0]}`);
  // The wall about as set, straight in from the side (the stock's was 0.6), and under the roof.
  assert.ok(side[1] - side[0] > 0.9 && side[1] - side[0] < 1.1, `side wall ${side[1] - side[0]}`);
  assert.ok(roof[1] - roof[0] > 0.9 && roof[1] - roof[0] < 1.1, `roof wall ${roof[1] - roof[0]}`);
  // The other side the same, seen from inside the car.
  assert.ok(side[3] - side[2] > 0.9 && side[3] - side[2] < 1.1, `far side wall ${side[3] - side[2]}`);
  // Each arch open from outside to the car's centre line (and on through the other side's arch).
  for (const x of AXLES) for (const z of [2, 5, 8]) assert.deepEqual(along(r, [x, -30, z], [0, 1, 0]), [], `arch at x ${x}, z ${z}`);
  // ...across its whole run.
  for (const x of [-36, -24, 24, 36]) assert.deepEqual(along(r, [x, -30, 5], [0, 1, 0]), [], `arch at x ${x}`);
  // Nothing below the ground, nothing outside the body.
  const b0 = bounds(body.positions),
    b = bounds(r.positions);
  for (let k = 0; k < 3; k++) assert.ok(b.min[k] >= b0.min[k] - 0.02 && b.max[k] <= b0.max[k] + 0.02, `bounds ${k}: ${b.min[k]}..${b.max[k]}`);
});

test('without a chassis no arch is cut', () => {
  const r = applyShellHollow(body, { method: 'shell', wall: 1 });
  assert.equal(r.info.chassis, false);
  assert.deepEqual(r.info.arches, []);
  assert.equal(r.info.loose.length, 0, JSON.stringify(r.info.loose));
  // The side wall as set; the stock's own openings stay open.
  const side = along(r, [0, -30, 15], [0, 1, 0]);
  assert.ok(Math.abs(side[0] - 10) < 0.02 && side[1] - side[0] > 0.9 && side[1] - side[0] < 1.1, `side ${side}`);
  assert.deepEqual(along(r, [-30, -30, 5], [0, 1, 0]), [], 'through the stock arches');
});
