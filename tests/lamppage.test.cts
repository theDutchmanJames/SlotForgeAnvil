'use strict';
// The shapes and views of the Lamps panel (src/geometry/lamppage.ts): closed solids that
// face outwards, glass laid out for printing as it is (not mirrored), and which view a page opens with.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const G: typeof import('../src/geometry/lamppage.ts') = require('../src/geometry/lamppage.ts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type Vec3 = import('../src/geometry/types.ts').Vec3;

const LED = { d: 3, length: 5.5, collar: 3.8, collarLong: 1 };

function volume({ positions: P, indices: T }: Mesh): number {
  let v = 0;
  for (let i = 0; i < T.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((j) => P[T[i + k]! * 3 + j]!)) as [number[], number[], number[]];
    v += (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
  }
  return v;
}
function open({ indices: T }: Mesh): number {
  const e = new Set<string>();
  for (let i = 0; i < T.length; i += 3) for (let k = 0; k < 3; k++) e.add(`${T[i + k]}>${T[i + ((k + 1) % 3)]}`);
  return [...e].filter((x) => !e.has(x.split('>').reverse().join('>'))).length;
}
const reach = ({ positions: P }: Mesh, k: number) => {
  const l = Array.from({ length: P.length / 3 }, (_, i) => P[i * 3 + k]!);
  return [Math.min(...l), Math.max(...l)] as const;
};

test('an LED is closed, faces outwards, and is as long and wide as it was measured', () => {
  const { ledMesh } = G;
  for (const dir of [[1, 0, 0], [-1, 0, 0], [0.8, 0.5, -0.33]] as Vec3[]) {
    const m = ledMesh([0, 0, 0], dir, LED, 0);
    assert.equal(open(m), 0);
    // A round tip of half a ball, the rest of the body, and its collar.
    const want = (2 / 3) * Math.PI * 1.5 ** 3 + Math.PI * 1.5 ** 2 * 3 + Math.PI * 1.9 ** 2;
    assert.ok(Math.abs(volume(m) - want) < 0.03 * want, `${volume(m)} for ${want}`);
  }
  const m = ledMesh([-60, 5, 10], [1, 0, 0], LED);
  assert.ok(Math.abs(reach(m, 0)[0] + 60) < 1e-4);
  assert.ok(Math.abs(reach(m, 1)[1] - 6.9) < 0.01);
  assert.equal(open(m), 0);
});

test('a bought lens is closed, faces outwards, and is as wide as it says', () => {
  const { lensMesh } = G, m = lensMesh([0, 0, 0], [-1, 0, 0], 5.5);
  assert.equal(open(m), 0);
  assert.ok(volume(m) > 0);
  assert.ok(Math.abs(reach(m, 1)[1] - 2.75) < 0.01);
  assert.ok(reach(m, 0)[0] < -1 && reach(m, 0)[1] < 1e-6);
});

test('the chassis as one block: tyres and plate, or its own file', () => {
  const { chassisAround } = G, axle = { diameter: 20, width: 8, inOut: 24 };
  const c = { frontX: -40, wheelbase: 80, deck: 6, guideAhead: 12, front: axle, rear: axle } as never;
  const m = chassisAround(c, -2, null);
  assert.equal(open(m), 0);
  assert.ok(volume(m) > 4 * Math.PI * 100 * 8 * 0.98);
  assert.deepEqual(reach(m, 2).map(Math.round), [-2, 18]);
  const file = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) };
  assert.equal(chassisAround(c, -2, file).indices.length, m.indices.length - 36 + 3);
});

test('lamp glass lies flat, outside up, side by side, and is not mirrored', () => {
  const { layOutGlass } = G;
  // A block 4 x 2 x 1 on the nose: the outside looks to low x. One corner is cut off, so a mirrored one would show.
  const w: Vec3 = [1, 0, 0], u: Vec3 = [0, 0, -1], v: Vec3 = [0, 1, 0];
  const piece = (y: number): Mesh => {
    // (A wedge: its high edge at the front, at one side.)
    const at = (a: number, b: number, d: number) => [-60 + d, y + b, 10 - a];
    const P = [at(0, 0, 0), at(4, 0, 0), at(0, 2, 0), at(0, 0, 1)].flat(), m = { positions: new Float32Array(P), indices: new Uint32Array([0, 1, 2, 0, 3, 1, 1, 3, 2, 2, 3, 0]) };
    return volume({ ...m, positions: m.positions.map((x, i) => (i % 3 ? x : x + 60)) }) > 0 ? m : { ...m, indices: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]) };
  };
  const frame = (y: number) => ({ frame: { o: [-60, y, 10] as Vec3, u, v, w } });
  const m = layOutGlass([frame(-20), frame(18)], [piece(-20), piece(18)], 4)!;
  assert.equal(open(m), 0);
  assert.ok(Math.abs(volume(m) - (2 * (4 * 2 * 1)) / 6) < 1e-3);
  // (Which way round its four corners stand tells a mirrored piece.)
  const hand = (P: ArrayLike<number>) => {
    const [a, b, c] = [1, 2, 3].map((i) => [0, 1, 2].map((k) => P[i * 3 + k]! - P[k]!)) as [number[], number[], number[]];
    return Math.sign(a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!));
  };
  assert.equal(hand(m.positions), hand(piece(-20).positions), 'not mirrored');
  assert.deepEqual(reach(m, 2).map((x) => Number(x.toFixed(4))), [0, 1]);
  // The outside (at -60) is up.
  assert.ok(Math.abs(m.positions[2]! - 1) < 1e-4);
  assert.deepEqual(reach(m, 0).map((x) => Number(x.toFixed(3))), [0, 12]);
  assert.equal(layOutGlass([], []), null);
});

test('a page opens with the view that tells most', () => {
  const { firstView, viewsFor } = G;
  assert.equal(firstView('glassled', false, true), 'cut');
  assert.equal(firstView('lens', false, true), 'out');
  assert.equal(firstView('glass', true, true), 'cut');
  assert.equal(firstView('paint', false, true), 'car');
  assert.deepEqual(viewsFor('glassled', false, false), ['car']);
  assert.deepEqual(viewsFor('led', false, true), ['car', 'cut']);
});
