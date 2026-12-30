'use strict';
// Orient (engine/src/place.cpp): the first guess when a file is opened, however the car lies in it, and the step itself.
import type { Mesh } from '../src/geometry/types.ts';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { bounds, meshStats, replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { encodeProjectFile, newProject }: typeof import('../src/project.ts') = require('../src/project.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { built, engineClient, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { angles, applyOrient, axes, guess, offBy, orient, rotated }: import('./stand.cts').StandModule = require('./stand.cts');
const { box, carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
const skip = !built && 'engine not built';
after(stopEngine);

const WAYS = ['+x', '-x', '+y', '-y', '+z', '-z'].flatMap((f) => ['+x', '-x', '+y', '-y', '+z', '-z'].filter((u) => u[1] !== f[1]).map((u): [string, string] => [f, u]));
const near = (a: readonly number[], b: readonly number[], tol: number, what: string) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) <= tol, `${what}: ${a.map((x) => x.toFixed(3))} vs ${b}`));
/** A small car of convex pieces: a body, a cabin, wells; closed, or with its underside open. */
async function car(open = false): Promise<Mesh> {
  const c = engineClient(), { add, cut } = carPieces(), hulls = (l: (readonly (readonly number[])[])[]) => c.hulls(Float64Array.from(l.flat(2)), Uint32Array.from(l.map((_, i) => l.slice(0, i).reduce((n, q) => n + q.length, 0))));
  const m = await c.mesh(await c.subtract(await c.union(await hulls(add)), await hulls(cut.wells))), z = Math.min(...m.positions.filter((_, i) => i % 3 === 2));
  const idx: number[] = [];
  for (let t = 0; t < m.triangles.length; t += 3) if (!open || [0, 1, 2].some((k) => m.positions[m.triangles[t + k]! * 3 + 2]! > z + 0.01)) idx.push(m.triangles[t]!, m.triangles[t + 1]!, m.triangles[t + 2]!);
  return { positions: Float32Array.from(m.positions), indices: Uint32Array.from(idx) };
}

for (const open of [false, true])
  test(`a car ${open ? 'open underneath' : 'closed all round'} is stood right however it lies in its file: 24 ways round, and crooked`, { skip }, async () => {
    const m = await car(open), straight = offBy(axes('-x', '+z'), await guess(m));
    assert.ok(straight < 1, `as it is: ${straight.toFixed(2)} degrees`);
    for (const [f, u] of WAYS) {
      const R = axes(f, u), off = offBy(R, await guess(rotated(m, R)));
      assert.ok(Math.abs(off - straight) < 0.05, `front ${f}, top ${u}: ${off.toFixed(2)} degrees off`);
    }
    for (const a of [[25, 12, -9], [-14, 0, 0], [160, 6, 4], [90, 0, 180]] as const) {
      const R = angles(...a), off = offBy(R, await guess(rotated(m, R)));
      assert.ok(Math.abs(off - straight) < 0.1, `turned by ${a}: ${off.toFixed(2)} degrees off`);
    }
  });

test('orient changes the place and nothing else: the same corners in the same order, every length as it was', { skip }, async () => {
  const m = await car();
  for (const mirror of [false, true]) {
    const r = await orient(m, { front: '+y', up: '-x', turn: 7.25, tilt: -3.5, lean: 1.75, mirror });
    assert.equal(r.positions.length, m.positions.length);
    // (A mirror image has its triangles wound the other way, so that they still look outside.)
    for (let t = 0; t < m.indices.length; t += 3) assert.deepEqual([...r.indices.subarray(t, t + 3)], mirror ? [m.indices[t], m.indices[t + 2], m.indices[t + 1]] : [...m.indices.subarray(t, t + 3)]);
    const long = (p: Float32Array, a: number, b: number) => Math.hypot(p[a * 3]! - p[b * 3]!, p[a * 3 + 1]! - p[b * 3 + 1]!, p[a * 3 + 2]! - p[b * 3 + 2]!);
    for (let i = 0; i < m.indices.length; i++) { const a = m.indices[i]!, b = m.indices[(i * 7 + 3) % m.indices.length]!; assert.ok(Math.abs(long(r.positions, a, b) - long(m.positions, a, b)) < 3e-5); }
    const b = bounds(r.positions);
    assert.ok(Math.abs(b.min[2]) < 1e-5 && Math.abs(b.min[0] + b.max[0]) < 2e-5 && Math.abs(b.min[1] + b.max[1]) < 2e-5, 'on the ground, in the middle');
    assert.ok(Math.abs(volume(r) - volume(m)) < volume(m) * 1e-5, 'as large, and looking outside');
  }
});

test('the numbers are the ones a project was always built with: turned, rounded, moved, rounded', { skip }, async () => {
  const m = await car();
  for (const p of [{ front: '-x', up: '+z' }, { front: '+z', up: '+y', turn: 20, tilt: -12.5, lean: 7 }, { front: '+y', up: '-z', lean: -1.37, mirror: true }]) {
    const r = await orient(m, p), want = applyOrient(m, p);
    assert.deepEqual(r.indices, want.indices);
    // (The sine of an angle may differ in its last bit; that shows in one number out of very many, and then only in its last bit.)
    let off = 0;
    r.positions.forEach((v, i) => { if (v !== want.positions[i]) off++, assert.ok(Math.abs(v - want.positions[i]!) < 1e-5); });
    assert.ok(off < 5, `${off} numbers differ`);
  }
});

test('plus tilt lifts the nose and plus lean lifts the right side; mirror swaps left and right', { skip }, async () => {
  const b = box(100, 40, 10), low = (m: Mesh, k: number, sign: number) => Math.min(...Array.from({ length: m.positions.length / 3 }, (_, v) => v).filter((v) => Math.sign(m.positions[v * 3 + k]!) === sign && Math.abs(m.positions[v * 3 + k]!) > 15).map((v) => m.positions[v * 3 + 2]!));
  const tilted = await orient(b, { front: '-x', up: '+z', tilt: 10 }), leaned = await orient(b, { front: '-x', up: '+z', lean: 10 });
  assert.ok(low(tilted, 0, -1) > low(tilted, 0, 1), 'the nose, at low X, is up');
  assert.ok(low(leaned, 1, 1) > low(leaned, 1, -1), 'the right side is up');
  const plain = await orient(b, { front: '-x', up: '+z', lean: 5 }), mirrored = await orient(b, { front: '-x', up: '+z', lean: 5, mirror: true });
  for (let i = 1; i < plain.positions.length; i += 3) assert.ok(Math.abs(mirrored.positions[i]! + plain.positions[i]!) < 1e-4);
  const s = meshStats(mirrored);
  assert.deepEqual([s.openEdges, s.faultyEdges], [0, 0]);
});

test('turning around or rolling over keeps a squared car square', { skip }, async () => {
  const crooked = rotated(box(100, 40, 10), angles(25, 12, -9)), g = await guess(crooked, 'rough'), flip = (s: string) => (s[0] === '+' ? '-' : '+') + s[1];
  // (The same changes the Turn around and Upside down buttons make.)
  for (const p of [g, { ...g, front: flip(g.front), tilt: -g.tilt, lean: -g.lean }, { ...g, up: flip(g.up), turn: -g.turn, tilt: -g.tilt }]) near(bounds((await orient(crooked, p)).positions).size, [100, 40, 10], 0.2, 'size');
});

test('a van that is higher than wide is stood up too', { skip }, async () => {
  // Its side seen as (x, z), with a bonnet and a slope up to the roof; 50 wide at the sills, 44 at the roof, 58 high.
  const side = [[0, 0], [128, 0], [128, 58], [30, 58], [14, 28], [0, 24]], half = (z: number) => 25 - (3 * z) / 58, points: number[][] = [], indices: number[] = [];
  const ring = side.flatMap((a, i) => { const b = side[(i + 1) % side.length]!; return Array.from({ length: 24 }, (_, k) => [a[0]! + ((b[0]! - a[0]!) * k) / 24, a[1]! + ((b[1]! - a[1]!) * k) / 24]); });
  for (const s of [-1, 1]) for (const [x, z] of [...ring, [60, 25]]) points.push([x!, s * half(z!), z!]);
  const n = ring.length, m = n + 1;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; indices.push(i, j, m + j, i, m + j, m + i, n, j, i, m + n, m + i, m + j); }
  const van = (f: (p: number[]) => number[]) => guess({ positions: Float32Array.from(points.flatMap(f)), indices: Uint32Array.from(indices) }, 'rough');
  assert.deepEqual(await van((p) => p), { front: '-x', up: '+z', turn: 0, tilt: 0, lean: 0 });
  assert.equal((await van(([x, y, z]) => [x!, -z!, y!])).up, '-y');
  assert.equal((await van(([x, y, z]) => [y!, x!, -z!])).up, '-z');
});

test('square it up: with the front and the top known only the angles are looked for, and the pitch stays when asked', { skip }, async () => {
  const m = await car(), was = await guess(m, 'resting', { front: '-x', up: '+z' }), R = angles(3, 4, -2), x = rotated(m, R);
  const g = await guess(x, 'resting', { front: '-x', up: '+z' });
  assert.deepEqual([g.front, g.up], ['-x', '+z']);
  assert.ok(offBy(R, g) - offBy(axes('-x', '+z'), was) < 0.1, `${offBy(R, g)} degrees off`);
  // The pitch kept: the car stands level sideways, and its nose as high as in the file.
  const k = await guess(rotated(m, angles(0, 0.8, 0)), 'keep', { front: '-x', up: '+z' });
  assert.ok(Math.abs(k.tilt - 0) < 0.05 && Math.abs(k.lean) < 0.1, JSON.stringify(k));
});

test('a wrong direction, or no number, is said in words; without the engine the step says so', { skip }, async () => {
  const b = box(10, 10, 10), run = (p: object) => engineClient().step('orient', p, [], b);
  await assert.rejects(run({ front: '+z', up: '-z' }), /different axes/);
  await assert.rejects(run({ front: 'left', up: '+z' }), /Choose a direction/);
  await assert.rejects(run({}), /Choose a direction/);
  await assert.rejects(run({ front: '-x', up: '+z', tilt: 200 }), /tilt between -180 and 180/);
  await assert.rejects(run({ front: '-x', up: '+z', turn: 'x' }), /turn between -180 and 180/);
  const step = { id: 'o', type: 'orient', enabled: true, params: { front: '-x', up: '+z' } };
  assert.match(replay(b, [step]).results[0]!.error!, /Orient needs Anvil's engine/);
  const r = await replayEngine(b, [step, { id: 's', type: 'scale', enabled: true, params: { factor: 2 } }]);
  assert.deepEqual(r.original.positions, r.mesh.positions, 'the original goes along');
});

const MCLAREN = model('McLaren_MP4_12C.stl');
for (const [name, R] of [['turned, tilted and leaning', angles(20, 13, 6)], ['upside down and tilted', angles(0, 10, 180)], ['turned in plan', angles(14, 0, 0)]] as const)
  test(`test car McLaren ${name}: stood straight on its wheels`, { skip: skip || !existsSync(MCLAREN) }, async () => {
    const src = readSTLMesh(readFileSync(MCLAREN)), x = rotated(src, R), a = await orient(x, await guess(x)), b = await orient(src, await guess(src));
    near(bounds(a.positions).size, [141, 61.5, 13], 1.5, 'size');
    near(bounds(a.positions).max, bounds(b.positions).max, 1.5, 'the nose to the left, the roof up');
  });
for (const [file, front, up, size] of [['datsun.stl', '-y', '+z', [100, 46, 30]], ['McLaren_MP4_12C.stl', '+x', '+z', [141, 62, 13]], ['Main3.stl', '+z', '+y', [189, 88, 58]]] as const)
  test(`test car ${file}: the way it lies in its file`, { skip: skip || !existsSync(model(file)) }, async () => {
    const src = readSTLMesh(readFileSync(model(file))), g = await guess(src, 'rough');
    assert.deepEqual([g.front, g.up, g.turn], [front, up, 0]);
    assert.deepEqual(bounds((await orient(src, g)).positions).size.map(Math.round), size);
  });

test('only tilt, lean or mirror need the newer project format', () => {
  const p = newProject('body.stl', new ArrayBuffer(0), { front: '-x', up: '+z', turn: 5 });
  assert.equal(JSON.parse(encodeProjectFile(p)).version, 1);
  for (const change of [{ tilt: 2 }, { lean: -1 }, { mirror: true }]) {
    p.steps[0]!.params = { front: '-x', up: '+z', ...change };
    assert.equal(JSON.parse(encodeProjectFile(p)).version, 3);
  }
});
