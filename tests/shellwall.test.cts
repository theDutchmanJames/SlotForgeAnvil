'use strict';
// The stepped Hollow (shellwall.ts) on a simple body: a box with a wall, open
// underneath, with a window tunnel straight through both sides.
import type { Mesh, Vec3 } from '../src/geometry/types.ts';
const { test, before }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applySteppedHollow, setSolidLibrary, steppedHollowPreview }: typeof import('../src/geometry/shellwall.ts') = require('../src/geometry/shellwall.ts');
const { bounds }: typeof import('../src/geometry/bounds.ts') = require('../src/geometry/bounds.ts');
const { rayCasterFacing }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');

let body: Mesh;
let solidsForTest: any = null;

before(async () => {
  const Module = (await import('manifold-3d')).default;
  const wasm = await Module();
  wasm.setup();
  setSolidLibrary(wasm);
  solidsForTest = wasm;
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

test('the preview finds the window on both sides and the open underside', () => {
  const pv = steppedHollowPreview(body, { wall: 2 });
  const kinds = pv.openings.map((o) => o.kind).sort();
  assert.deepEqual(kinds.filter((k) => k === 'side window').length, 2);
  assert.ok(kinds.includes('underside'));
  // The old inside (the inner faces of the wall) goes; the outside stays.
  assert.ok(pv.removed > 0 && pv.kept > 0);
});

test('the wall is built inwards, the outside stays, the openings stay open', () => {
  const r = applySteppedHollow(body, { method: 'stepped', wall: 2 });
  const b0 = bounds(body.positions),
    b = bounds(r.positions);
  // Nothing outside the body's own box.
  for (let k = 0; k < 3; k++) {
    assert.ok(b.min[k] >= b0.min[k] - 0.05, `min ${k}`);
    assert.ok(b.max[k] <= b0.max[k] + 0.05, `max ${k}`);
  }
  // The roof: from the top, the wall is 2 mm (it was 1).
  const roof = along(r, [20, 0, 25], [0, 0, -1]);
  assert.ok(Math.abs(roof[0] - 5) < 0.05, `roof at ${roof[0]}`);
  // As thick as asked: not thinner, and not thicker either.
  assert.ok(roof[1] - roof[0] > 1.9 && roof[1] - roof[0] < 2.1, `roof wall ${roof[1] - roof[0]}`);
  const side = along(r, [20, -25, 5], [0, 1, 0]);
  assert.ok(side[1] - side[0] > 1.9 && side[1] - side[0] < 2.1, `side wall ${side[1] - side[0]}`);
  // Straight through the window from the true side: nothing at all.
  assert.deepEqual(along(r, [0, -25, 14], [0, 1, 0]), []);
  // From below, straight up into the cavity: the first thing met is the roof's inside.
  const up = along(r, [20, 0, -5], [0, 0, 1]);
  assert.ok(up[0] > 20 && up[0] < 23.5, `first met at ${up[0]}`);
  // The checks.
  assert.equal(r.info.blockLeft, 0);
  assert.ok(r.info.blockPoints > 100);
  assert.ok(r.info.skinKept > 0.95, `skin kept ${r.info.skinKept}`);
});

test('an opening left out is not cut', () => {
  const pv = steppedHollowPreview(body, { wall: 2 });
  const left = pv.openings.find((o) => o.kind === 'side window' && o.view === 'left')!;
  const r = applySteppedHollow(body, { method: 'stepped', wall: 2, openings: { [left.key]: { off: true } } });
  assert.equal(r.info.leftOut, 1);
  assert.equal(r.info.openings['side window'], 1);
  // The window that is cut is still clear from its side to the middle.
  assert.deepEqual(along(r, [0, 25, 14], [0, -1, 0]).filter((t) => t < 25), []);
});

test('a body that is only a thin skin: open at one end and underneath, with a notch in its lower edge', () => {
  // 60 long, 30 wide, 20 high, a 0.4 mm skin; no floor, the end at -x open, and
  // a notch 10 wide and 7 high through both sides' lower edge (higher than the
  // lower edge is looked for at first).
  const w = solidsForTest!;
  const cube = (x: number, y: number, z: number, at: Vec3) => w.Manifold.cube([x, y, z]).translate(at);
  const skin = cube(60, 30, 20, [-30, -15, 0])
    .subtract(cube(59.2, 29.2, 19.6, [-29.6, -14.6, -1]))
    .subtract(cube(2, 20, 12, [-31, -10, 4]))
    .subtract(cube(10, 40, 8, [5, -20, -1]));
  const raw = skin.getMesh();
  const positions = new Float32Array(raw.numVert * 3);
  for (let i = 0; i < raw.numVert; i++) positions.set(raw.vertProperties.subarray(i * raw.numProp, i * raw.numProp + 3), i * 3);
  const thin: Mesh = { positions, indices: new Uint32Array(raw.triVerts) };
  const pv = steppedHollowPreview(thin, { wall: 2 });
  const kinds = pv.openings.map((o) => o.kind);
  assert.ok(kinds.includes('underside'), kinds.join());
  assert.ok(kinds.includes('front'), kinds.join());
  const r = applySteppedHollow(thin, { method: 'stepped', wall: 2 });
  // The outside where it was, the lower edges too.
  const b0 = bounds(thin.positions),
    b = bounds(r.positions);
  for (let k = 0; k < 3; k++) {
    assert.ok(Math.abs(b.min[k] - b0.min[k]) < 0.05, `min ${k}: ${b.min[k]}`);
    assert.ok(Math.abs(b.max[k] - b0.max[k]) < 0.05, `max ${k}: ${b.max[k]}`);
  }
  // The wall grows inwards to 2 mm (the skin was 0.4), with nothing between.
  const roof = along(r, [20, 0, 25], [0, 0, -1]);
  assert.ok(Math.abs(roof[0] - 5) < 0.05, `roof at ${roof[0]}`);
  assert.ok(roof[1] - roof[0] > 1.9 && roof[1] - roof[0] < 2.1, `roof wall ${roof[1] - roof[0]}`);
  const side = along(r, [-15, -25, 14], [0, 1, 0]);
  assert.ok(side[1] - side[0] > 1.9 && side[1] - side[0] < 2.1, `side wall ${side[1] - side[0]}`);
  assert.equal(r.info.blockLeft, 0);
});

test('fine-tune: rounded inside corners, never a thinner wall', () => {
  const plain = applySteppedHollow(body, { method: 'stepped', wall: 2 });
  const round = applySteppedHollow(body, { method: 'stepped', wall: 2, smooth: 1 });
  // Mid-roof the wall is as set either way.
  const roof = along(round, [20, 0, 25], [0, 0, -1]);
  assert.ok(roof[1] - roof[0] > 1.9 && roof[1] - roof[0] < 2.1, `roof wall ${roof[1] - roof[0]}`);
  // Half a millimetre in from the inside of the side wall, straight up from
  // below: the rounded corner is met lower down than the plain one.
  const atPlain = along(plain, [20, 12.5, -5], [0, 0, 1])[0];
  const atRound = along(round, [20, 12.5, -5], [0, 0, 1])[0];
  assert.ok(atPlain > 22.8, `plain corner at ${atPlain}`);
  assert.ok(atRound < atPlain - 0.3, `rounded corner at ${atRound}`);
  assert.equal(round.info.blockLeft, 0);
});

test('fine-tune: a closed floor stays when asked, and Fast still builds the wall', () => {
  // A closed box: 60 × 30 × 20, solid, with the same window through both sides.
  const cube = (x: number, y: number, z: number, at: Vec3) => solidsForTest.Manifold.cube([x, y, z]).translate(at);
  const raw = cube(60, 30, 20, [-30, -15, 0]).subtract(cube(16, 40, 6, [-8, -20, 11])).getMesh();
  const positions = new Float32Array(raw.numVert * 3);
  for (let i = 0; i < raw.numVert; i++) positions.set(raw.vertProperties.subarray(i * raw.numProp, i * raw.numProp + 3), i * 3);
  const closed: Mesh = { positions, indices: new Uint32Array(raw.triVerts) };
  // Usually the floor is cut out: from below, the first thing met is the roof's inside.
  const open = applySteppedHollow(closed, { method: 'stepped', wall: 2 });
  const upOpen = along(open, [20, 0, -5], [0, 0, 1]);
  assert.ok(upOpen[0] > 20, `open: first met at ${upOpen[0]}`);
  // Kept: the floor is met first, 2 mm thick.
  const kept = applySteppedHollow(closed, { method: 'stepped', wall: 2, floor: false });
  const upKept = along(kept, [20, 0, -5], [0, 0, 1]);
  assert.ok(Math.abs(upKept[0] - 5) < 0.05, `kept: first met at ${upKept[0]}`);
  assert.ok(upKept[1] - upKept[0] > 1.9 && upKept[1] - upKept[0] < 2.1, `floor ${upKept[1] - upKept[0]}`);
  // Fast: the same wall, on a coarser grid.
  const fast = applySteppedHollow(body, { method: 'stepped', wall: 2, detail: 'fast' });
  const roof = along(fast, [20, 0, 25], [0, 0, -1]);
  assert.ok(roof[1] - roof[0] > 1.85 && roof[1] - roof[0] < 2.15, `fast roof wall ${roof[1] - roof[0]}`);
  assert.equal(fast.info.blockLeft, 0);
});

test('masking tape: what lies under it stays exactly as it was', () => {
  // A taped spot on the roof: there the roof keeps its own 1 mm, beside it the wall is built to 2.
  const r = applySteppedHollow(body, { method: 'stepped', wall: 2 }, [{ at: [20, 0, 20], r: 3 }]);
  const under = along(r, [20, 0, 25], [0, 0, -1]);
  assert.ok(Math.abs(under[1] - under[0] - 1) < 0.05, `taped roof ${under[1] - under[0]}`);
  const beside = along(r, [0, 0, 25], [0, 0, -1]);
  assert.ok(beside[1] - beside[0] > 1.9 && beside[1] - beside[0] < 2.1, `roof beside ${beside[1] - beside[0]}`);
  assert.equal(r.info.blockLeft, 0);
});

test('a body that is already a thin shell, which the air gets into unseen: the wall is built all the same', () => {
  // The box with its 1 mm wall, and a hole in its rear end with a plate just
  // behind it: from behind only the plate is seen, but the air goes round it
  // into the box.
  const cube = (x: number, y: number, z: number, at: Vec3) => solidsForTest.Manifold.cube([x, y, z]).translate(at);
  const shell = cube(60, 30, 20, [-30, -15, 0])
    .subtract(cube(58, 28, 20, [-29, -14, -1]))
    .subtract(cube(4, 10, 8, [27, -5, 6]))
    .add(cube(1, 16, 14, [33, -8, 3]));
  const raw = shell.getMesh();
  const positions = new Float32Array(raw.numVert * 3);
  for (let i = 0; i < raw.numVert; i++) positions.set(raw.vertProperties.subarray(i * raw.numProp, i * raw.numProp + 3), i * 3);
  const louvred: Mesh = { positions, indices: new Uint32Array(raw.triVerts) };
  const r = applySteppedHollow(louvred, { method: 'stepped', wall: 2 });
  // Away from the slots, the roof and a side are built to 2 mm (they were 1).
  const roof = along(r, [15, 0, 25], [0, 0, -1]);
  assert.ok(roof[1] - roof[0] > 1.9 && roof[1] - roof[0] < 2.1, `roof wall ${roof[1] - roof[0]}`);
  const side = along(r, [15, -25, 8], [0, 1, 0]);
  assert.ok(side[1] - side[0] > 1.9 && side[1] - side[0] < 2.1, `side wall ${side[1] - side[0]}`);
  // Nothing outside the body's own box.
  const b0 = bounds(louvred.positions),
    b = bounds(r.positions);
  for (let k = 0; k < 3; k++) assert.ok(b.min[k] >= b0.min[k] - 0.05 && b.max[k] <= b0.max[k] + 0.05, `bounds ${k}`);
});

test('painted thickness: a spot painted thicker or thinner comes out as painted', () => {
  const r = applySteppedHollow(body, {
    method: 'stepped',
    wall: 2,
    strokes: [
      { at: [20, 0, 20], radius: 5, wall: 3 },
      { at: [-20, 0, 20], radius: 5, wall: 1 },
    ],
  });
  const roofAt = (x: number) => {
    const s = along(r, [x, 0, 25], [0, 0, -1]);
    return s[1] - s[0];
  };
  assert.ok(roofAt(20) > 2.85 && roofAt(20) < 3.1, `thicker ${roofAt(20)}`);
  assert.ok(roofAt(-20) > 0.9 && roofAt(-20) < 1.1, `thinner ${roofAt(-20)}`);
  assert.ok(roofAt(0) > 1.9 && roofAt(0) < 2.1, `unpainted ${roofAt(0)}`);
});
