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
let wasmForTest: any = null;

before(async () => {
  const Module = (await import('manifold-3d')).default;
  const wasm = await Module();
  wasm.setup();
  setSolidLibrary(wasm);
  wasmForTest = wasm;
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

test('a thin shell with a low nose open at the front: its inside is the inside, and the wall is built behind the nose', () => {
  // A cabin 20 high, open underneath, and in front of it a nose only 8 high
  // (below the car's middle height) with a floor and an intake at its front;
  // all of it a 0.6 mm shell, as a model made for printing as it is.
  const { applyClayHollow: clay } = require('../src/geometry/clay.ts');
  const { classifySkins }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const cube = (x: number, y: number, z: number, at: Vec3) => wasmForTest.Manifold.cube([x, y, z]).translate(at);
  const t = 0.6;
  const outer = cube(40, 30, 20, [-10, -15, 0]).add(cube(32, 16, 8, [-40, -8, 0]));
  const hollow = cube(40 - 2 * t, 30 - 2 * t, 20, [-10 + t, -15 + t, -1])
    .add(cube(32, 16 - 2 * t, 8 - 2 * t, [-40 + t, -8 + t, t]))
    .add(cube(4, 8, 4, [-42, -4, 2]));
  const raw = outer.subtract(hollow).getMesh();
  const positions = new Float32Array(raw.numVert * 3);
  for (let i = 0; i < raw.numVert; i++) positions.set(raw.vertProperties.subarray(i * raw.numProp, i * raw.numProp + 3), i * 3);
  const shell: Mesh = { positions, indices: new Uint32Array(raw.triVerts) };
  // The faces of the nose's top: the outer one (facing up) outside, the inner one (facing down) inside.
  const label = classifySkins(shell, rayCaster(shell.positions, shell.indices));
  const P = shell.positions,
    I = shell.indices;
  let up = 0,
    down = 0;
  for (let f = 0; f < I.length / 3; f++) {
    const c = [0, 1, 2].map((k) => (P[I[f * 3] * 3 + k] + P[I[f * 3 + 1] * 3 + k] + P[I[f * 3 + 2] * 3 + k]) / 3);
    if (c[0] > -35 && c[0] < -15 && Math.abs(c[1]) < 6) {
      if (Math.abs(c[2] - 8) < 1e-3) (assert.equal(label[f], 1, 'nose top, outside'), up++);
      if (Math.abs(c[2] - (8 - t)) < 1e-3) (assert.equal(label[f], 0, 'nose top, inside'), down++);
    }
  }
  assert.ok(up && down, `faces checked: ${up} up, ${down} down`);
  // And the Clay Hollow builds the 1.5 mm wall under the nose's top.
  const r = clay(shell, { method: 'clay', wall: 1.5 });
  const top = along(r, [-25, 0, 30], [0, 0, -1]);
  assert.ok(top[1] - top[0] > 1.35 && top[1] - top[0] < 1.65, `nose top wall ${top[1] - top[0]}`);
});

test('a rounded inside: never a thinner wall, nothing outside the body', () => {
  const plain = applyClayHollow(body, { method: 'clay', wall: 2 });
  const round = applyClayHollow(body, { method: 'clay', wall: 2, smooth: 1 });
  // A flat side keeps its wall; the inside corners get more.
  const side = along(round, [10, -25, 8], [0, 1, 0]);
  assert.ok(side[1] - side[0] > 1.85 && side[1] - side[0] < 2.3, `side wall ${side[1] - side[0]}`);
  const vol = (m: Mesh) => {
    const P = m.positions, I = m.indices;
    let v = 0;
    for (let f = 0; f < I.length; f += 3) {
      const a = I[f] * 3, b = I[f + 1] * 3, c = I[f + 2] * 3;
      v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
    }
    return Math.abs(v / 6);
  };
  assert.ok(vol(round) > vol(plain), `rounded ${vol(round)} plain ${vol(plain)}`);
  // Never past the body's own box.
  const b0 = bounds(body.positions);
  for (const m of [plain, round]) {
    const b = bounds(m.positions);
    for (let k = 0; k < 3; k++) assert.ok(b.min[k] >= b0.min[k] - 0.02 && b.max[k] <= b0.max[k] + 0.02, `bounds ${k}`);
  }
});
