'use strict';
// Points and outlines on a body ("lay") and outlines that go along when it changes ("carry"), asked as the app asks them
// (src/engine-native/lay.ts), on bodies made here. Skipped when the engine is not built (npm run engine).
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { built, replayEngine, stopEngine, engineClient }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const L: typeof import('../src/engine-native/lay.ts') = require('../src/engine-native/lay.ts');
const { rayCaster, nearestPoint }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
type Vec3 = import('../src/geometry/types.ts').Vec3;
type Mesh = import('../src/geometry/types.ts').Mesh;
type Step = import('../src/project.ts').Step;
type Line = import('../src/engine-native/lay.ts').LaidOutline;
const skip = !built && 'engine not built';
after(() => stopEngine());

/** A smooth closed body, about as large as a car: 120 long, 44 wide, 30 high, standing on 0. */
function egg(around = 120, up = 60): Mesh {
  const P: number[] = [0, 0, 0], I: number[] = [], soft = (v: number) => Math.sign(v) * Math.abs(v) ** 0.7;
  for (let j = 1; j < up; j++) for (let i = 0; i < around; i++) {
    const a = (2 * Math.PI * i) / around, b = (Math.PI * j) / up;
    P.push(60 * soft(Math.cos(a)) * soft(Math.sin(b)), 22 * soft(Math.sin(a)) * soft(Math.sin(b)), 15 - 15 * soft(Math.cos(b)));
  }
  const top = P.length / 3, at = (j: number, i: number) => 1 + (j - 1) * around + (i % around);
  P.push(0, 0, 30);
  for (let i = 0; i < around; i++) {
    I.push(0, at(1, i + 1), at(1, i), top, at(up - 1, i), at(up - 1, i + 1));
    for (let j = 1; j < up - 1; j++) I.push(at(j, i), at(j, i + 1), at(j + 1, i + 1), at(j, i), at(j + 1, i + 1), at(j + 1, i));
  }
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
}
const body = egg();
const add = (p: Vec3, q: Vec3, f = 1) => p.map((v, k) => v + q[k]! * f) as Vec3, off = (p: Vec3, q: Vec3) => Math.hypot(...p.map((v, k) => v - q[k]!));
/** Corners and the middles of the sides, laid on the body. */
async function line(on: Mesh, middle: Vec3, u: Vec3, v: Vec3, normal: Vec3, w: number, h: number): Promise<Line> {
  const flat = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([x, y]) => add(add(middle, u, (x! * w) / 2), v, (y! * h) / 2));
  return { points: (await L.layOn(engineClient(), on, { drape: { points: flat, normal } })).drape!, rounds: flat.map((_, i) => (i % 2 ? 0 : 1)), normal };
}
const side = (on = body) => line(on, [5, 22, 18], [-1, 0, 0], [0, 0, 1], [0, 1, 0], 24, 8), roof = (on = body) => line(on, [-10, 0, 30], [1, 0, 0], [0, 1, 0], [0, 0, 1], 16, 14);
let n = 0;
const step = (type: string, params: object) => ({ id: `s${++n}`, type, enabled: true, params }) as unknown as Step;
/** The body after each of these steps; the first is the body itself. */
async function after1(from: Mesh, ...steps: Step[]): Promise<Mesh[]> {
  const out = [from];
  for (const s of steps) {
    const r = await replayEngine(out.at(-1)!, [s]);
    assert.equal(r.results[0]!.state, 'ok', r.results[0]!.error);
    out.push(r.mesh);
  }
  return out;
}
const carry = (way: Mesh[], ...o: Line[]) => L.carryOver(engineClient(), way, o, []);
const chop = (more: object = {}) => step('chop', { belt: 13, top: 27, front: 3, rear: 3, rake: 0, pivot: 35, ...more });

/** Where a place in a triangle of the body is on another body with the same triangles. */
function placed({ at, tri }: { at: Vec3; tri: [number, number, number] }, to: Mesh): Vec3 {
  const corner = (m: Mesh, v: number) => Array.from(m.positions.slice(v * 3, v * 3 + 3)) as Vec3, [a, b, c] = tri.map((v) => corner(body, v)) as [Vec3, Vec3, Vec3], [A, B, C] = tri.map((v) => corner(to, v)) as [Vec3, Vec3, Vec3];
  const dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2], u = add(b, a, -1), v = add(c, a, -1), w = add(at, a, -1), det = dot(u, u) * dot(v, v) - dot(u, v) ** 2;
  return add(add(A, add(B, A, -1), (dot(v, v) * dot(u, w) - dot(u, v) * dot(v, w)) / det), add(C, A, -1), (dot(u, u) * dot(v, w) - dot(u, v) * dot(u, w)) / det);
}

test('points on the body, the body under them and how far they lie off it: as measured here', { skip }, async () => {
  const cast = rayCaster(body.positions, body.indices), near = nearestPoint(body.positions, body.indices), n: Vec3 = [0.6, 0, 0.8];
  const points = Array.from({ length: 40 }, (_, i): Vec3 => [10 + (i % 8) * 3, -9 + Math.floor(i / 8) * 4, 27 + (i % 5)]), deep = (p: Vec3, far: number) => cast(add(p, n, far), n.map((v) => -v)) - far;
  const r = await L.layOn(engineClient(), body, { drape: { points, normal: n }, under: { points, normal: n }, off: [points, [[0, 0, 30]]] });
  points.forEach((p, i) => (assert.ok(off(r.drape![i]!, add(p, n, -deep(p, 12))) < 0.002), assert.ok(off(r.under![i]!, add(p, n, -deep(p, 30))) < 1e-6)));
  assert.ok(Math.abs(r.off![0]! - points.map((p) => near(p)!.d).sort((a, b) => b - a)[2]!) < 1e-9);
  assert.ok(r.off![1]! < 1e-6);
  // Beside the body: no point under it, and laid as high as the others.
  const beside = await L.layOn(engineClient(), body, { under: { points: [[0, 0, 30], [0, 60, 30]], normal: [0, 0, 1] }, drape: { points: [[0, 0, 31], [0, 2, 31], [0, 60, 31]], normal: [0, 0, 1] } });
  assert.equal(beside.under!.length, 1);
  assert.ok(Math.abs(beside.drape![2]![2] - 30) < 0.2);
  // (Which way it faces is not known: said plainly.)
  await assert.rejects(L.layOn(engineClient(), body, { drape: { points, normal: [0, 0, 0] } }), /Draw it again/);
});

test('a body is sent once; one the engine let go of is sent again', { skip }, async () => {
  const bodies = [body, egg(60, 30), egg(80, 40), body], e = engineClient(), sizes: number[] = [], own = Object.create(e) as typeof e;
  own.request = (op, args, buffers = []) => (buffers.length && sizes.push((buffers[1] as Uint32Array).length), e.request(op, args, buffers));
  const all = async () => { for (const b of bodies) for (let i = 0; i < 2; i++) assert.ok((await L.layOn(own, b, { off: [[[0, 0, 30]]] })).off![0]! < 0.01); };
  await L.layOn(own, body, {});
  sizes.length = 0;
  await all();
  assert.deepEqual(sizes, [bodies[1]!.indices.length, bodies[2]!.indices.length]);
  sizes.length = 0;
  await e.request('drop', { all: true });
  await all();
  assert.deepEqual(sizes, [body, bodies[1]!, bodies[2]!].map((m) => m.indices.length));
});

test('turned, grown and mirrored: the outline goes exactly along, with its facing and its roundings', { skip }, async () => {
  const o = await side(), r = await roof();
  const turn = (await after1(body, step('orient', { front: '-x', up: '+z', turn: 90, tilt: 0, lean: 0 })))[1]!, mid = (await carry([body, turn], o, r)).outlines;
  // A quarter turn, about the middle of the car.
  const quarter = (p: Vec3, s: number): Vec3 => [-s * p[1], s * p[0], p[2]], s = Math.sign(mid[0]!.points[0]![1] * o.points[0]![0]) || 1;
  for (const [k, was] of [o, r].entries()) {
    was.points.forEach((p, i) => assert.ok(off(mid[k]!.points[i]!, quarter(p, s)) < 0.01, `${mid[k]!.points[i]} for ${p}`));
    assert.ok(off(mid[k]!.normal, quarter(was.normal, s)) < 1e-4);
    assert.ok(mid[k]!.sure && mid[k]!.how === 'moved');
  }
  const big = (await after1(body, step('scale', { factor: 1.25 })))[1]!, g = (await carry([body, big], o)).outlines[0]!;
  o.points.forEach((p, i) => assert.ok(off(g.points[i]!, p.map((v) => v * 1.25) as Vec3) < 0.002));
  g.rounds.forEach((v, i) => assert.ok(Math.abs(v - o.rounds[i]! * 1.25) < 0.002));
  // In a mirror its line runs the other way round, a corner still first; it still faces out.
  const flip = (await after1(body, step('orient', { front: '-x', up: '+z', turn: 0, tilt: 0, lean: 0, mirror: true })))[1]!, m = (await carry([body, flip], o)).outlines[0]!;
  assert.ok(m.normal[1] < -0.999 && m.points.every((p) => p[1] < -15) && m.sure);
  assert.deepEqual(m.points.map((p) => Math.round(p[0])), [0, 7, 6, 5, 4, 3, 2, 1].map((i) => Math.round(o.points[i]![0])));
});

test('chopped, stretched and shaped: every spot stays on its own place of the car', { skip }, async () => {
  const o = await side(), r = await roof();
  const ways: Record<string, Step[]> = {
    chop: [chop()], lean: [chop({ lean: 1, rake: 2 })], longer: [step('stretch', { axis: 'x', from: -20, to: 25, amount: 6, where: 'plain' })], wider: [step('stretch', { axis: 'y', amount: 5, widen: 'middle' })],
    shape: [step('bodyshape', { from: -40, to: 40, blend: 10, base: 12, front: 5, rear: 15, height: 20 })], all: [step('scale', { factor: 1.1 }), chop(), step('stretch', { axis: 'x', from: -20, to: 25, amount: -4, where: 'plain' })],
  };
  for (const [name, steps] of Object.entries(ways)) {
    const way = await after1(body, ...steps), to = way.at(-1)!, got = await carry(way, o, r);
    for (const [k, was] of [o, r].entries()) {
      const now = got.outlines[k]!;
      // The same place in the same triangle, before and after.
      const near = nearestPoint(body.positions, body.indices);
      now.points.forEach((p, i) => assert.ok(off(p, placed(near(was.points[i]!)!, to)) < 0.01, `${name}: ${p} for ${was.points[i]}`));
      assert.deepEqual([now.sure, now.why, now.how], [true, '', 'moved'], name);
    }
    // One step after another gives what one step does.
    if (steps.length > 1) assert.equal(L.carryWay(way).length, 2);
  }
  // Taken back: where it was.
  const way = await after1(body, chop({ lean: 0.6 })), there = (await carry(way, o)).outlines[0]!, back = (await carry([way[1]!, body], there)).outlines[0]!;
  back.points.forEach((p, i) => assert.ok(off(p, o.points[i]!) < 0.01));
});

test('a chop round masking tape makes finer triangles: the outlines still go along', { skip }, async () => {
  const o = await side(), r = await roof(), tape = step('tape', { spots: [{ at: [-10, 7, 29.5], r: 3 }] }), c = chop();
  const to = (await replayEngine(body, [tape, c])).mesh, plain = (await after1(body, chop()))[1]!;
  assert.notEqual(to.indices.length, body.indices.length);
  const got = (await carry([body, to], o, r)).outlines, free = (await carry([body, plain], o, r)).outlines;
  assert.ok(got.every((x) => x.sure && x.off < 0.01), JSON.stringify(got.map((x) => [x.why, x.off])));
  // Far from the tape as without it; under it the roof stayed up.
  got[0]!.points.slice(0, 3).forEach((p, i) => assert.ok(off(p, free[0]!.points[i]!) < 0.3));
  assert.ok(Math.max(...got[1]!.points.map((p) => p[2])) > Math.max(...free[1]!.points.map((p) => p[2])) + 1.5);
});

test('other triangles, the same body: the outline stays; between two such bodies it goes over the steps between', { skip }, async () => {
  const o = await side(), fewer = step('reduce', { mode: 'tolerance', tolerance: 0.05 });
  const old = await after1(body, fewer), now = (await carry(old, o)).outlines[0]!;
  assert.notEqual(old[1]!.indices.length, body.indices.length);
  assert.deepEqual([now.sure, now.how], [true, 'stays']);
  now.points.forEach((p, i) => assert.ok(off(p, o.points[i]!) < 0.12));
  // Made longer before that step: back over it, along with the stretch, and over it again.
  const longer = await after1(body, step('stretch', { axis: 'x', from: -20, to: 25, amount: 6, where: 'plain' })), next = await after1(longer[1]!, fewer), straight = (await carry(longer, o)).outlines[0]!;
  const round = (await carry([old[1]!, body, longer[1]!, next[1]!], o)).outlines[0]!;
  assert.ok(round.sure);
  round.points.forEach((p, i) => assert.ok(off(p, straight.points[i]!) < 0.12));
});

test('in doubt only when it does not fit any more, and why', { skip }, async () => {
  const o = await side(), r = await roof();
  // A piece of the body gone, with the window on it.
  const cut: Mesh = { positions: body.positions, indices: body.indices.filter((_, i) => { const f = i - (i % 3); return [0, 1, 2].reduce((s, k) => s + body.positions[body.indices[f + k]! * 3 + 1]!, 0) / 3 < 12; }) };
  // (Other numbers for its corners, as Delete gives.)
  const used = [...new Set(cut.indices)].sort((a, b) => b - a), at = new Map(used.map((v, i) => [v, i])), gone: Mesh = { positions: Float32Array.from(used.flatMap((v) => Array.from(body.positions.slice(v * 3, v * 3 + 3)))), indices: cut.indices.map((v) => at.get(v)!) };
  assert.deepEqual((await carry([body, gone], o, r)).outlines.map((x) => [x.sure, x.why]), [[false, 'off'], [true, '']]);
  // The roof brought down on the belt line: hardly any window is left.
  const flat = await after1(body, step('chop', { belt: 12, top: 27, front: 14, rear: 14, rake: 0, pivot: 35 }));
  assert.deepEqual((await carry(flat, o, r)).outlines.map((x) => [x.sure, x.why]), [[false, 'squeezed'], [true, '']]);
  // What it was made on is not known: it lies where it did, and that is no proof.
  const alone = (await L.carryOver(engineClient(), [body], [o], [{ at: [0, 0, 30], normal: [0, 0, 1] }], false));
  assert.deepEqual([alone.outlines[0]!.why, alone.outlines[0]!.off < 0.01, alone.spots[0]!.sure], ['unknown', true, false]);
  await assert.rejects(carry([body, flat[1]!], { points: [[0, 0, 0]], rounds: [0], normal: [0, 0, 1] }), /make it again/);
});

test('a body that was inside out and is turned right is no mirrored car, and which way a car was turned is told', { skip }, async () => {
  const o = await side(), r = await roof(), inside: Mesh = { positions: body.positions, indices: body.indices.map((_, i) => body.indices[i % 3 === 1 ? i + 1 : i % 3 === 2 ? i - 1 : i]!) };
  const got = await carry([inside, body], o, r);
  for (const [k, was] of [o, r].entries()) assert.ok(got.outlines[k]!.sure && off(got.outlines[k]!.normal, was.normal) < 1e-4 && got.outlines[k]!.points.every((p, i) => off(p, was.points[i]!) < 1e-4));
  assert.deepEqual(got.turned, L.NOT_TURNED);
  const turn = async (more: object) => (await carry(await after1(body, step('orient', { front: '-x', up: '+z', turn: 0, tilt: 0, lean: 0, ...more })), o)).turned;
  assert.deepEqual(await turn({ front: '+x' }), { about: true, crossed: true, aside: false });
  assert.deepEqual(await turn({ mirror: true }), { about: false, crossed: true, aside: false });
  assert.deepEqual(await turn({ turn: 90 }), { about: false, crossed: false, aside: true });
  assert.deepEqual(await turn({ turn: 3, tilt: 2 }), L.NOT_TURNED);
  assert.deepEqual((await carry(await after1(body, chop({ lean: 1, rake: 2 })), o)).turned, L.NOT_TURNED);
});

test('another skin on the same body: no point moves further than it came off, also beside something that stands out', { skip }, async () => {
  // A plate with a mirror that overhangs: the corner lies on the plate just below its edge, 0.15 under the new skin.
  const plate = (y: number, cells: number): Mesh => {
    const P: number[] = [], I: number[] = [], quad = (a: Vec3, u: Vec3, v: Vec3, n: number) => { const s = P.length / 3; for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) P.push(...add(add(a, u, i / n), v, j / n)); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const q = s + j * (n + 1) + i; I.push(q, q + 1, q + n + 2, q, q + n + 2, q + n + 1); } };
    quad([-60, y, 0], [120, 0, 0], [0, 0, 30], cells), quad([-14, y + 3, 9], [8, 0, 0], [0, 0, 8], 2);
    return { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
  };
  const points: Vec3[] = [[-10, 20, 14], [0, 20, 14], [10, 20, 14], [10, 20, 18], [10, 20, 22], [0, 20, 22], [-10, 20, 22], [-10, 20, 18]], o: Line = { points, rounds: points.map(() => 0), normal: [0, 1, 0] };
  const got = (await carry([plate(20, 6), plate(20.15, 9)], o)).outlines[0]!;
  assert.deepEqual([got.how, got.sure], ['laid', true]);
  got.points.forEach((p, i) => assert.ok(Math.abs(off(p, points[i]!) - 0.15) < 1e-3, `${p}`));
  // Too far off to be the same skin: it stays where it was, and he is asked.
  const far = (await carry([plate(20, 6), plate(21, 9)], o)).outlines[0]!;
  assert.deepEqual([far.sure, far.why, far.points], [false, 'off', points]);
});

test('an outline that never lay on the body is in doubt, and one that faces nowhere is refused', { skip }, async () => {
  const o = await side(), away: Line = { ...o, points: o.points.map((p) => add(p, [0, 400, 0])) };
  for (const way of [[body, body], await after1(body, chop())]) assert.deepEqual((await carry(way, away, o)).outlines.map((x) => [x.sure, x.why]), [[false, 'off'], [true, '']]);
  await assert.rejects(carry([body, body], { ...o, normal: [0, 0, 0] }), /Draw it again/);
  await assert.rejects(L.carryOver(engineClient(), [body, body], [], [{ at: [0, 0, 30], normal: [0, 0, 0] }]), /Draw it again/);
});

test('a spot turns and grows with the body', { skip }, async () => {
  const at: Vec3 = [0, 0, 30], way = await after1(body, step('scale', { factor: 1.5 }), step('orient', { front: '-x', up: '+z', turn: 0, tilt: 20, lean: 0 }));
  const [s] = (await L.carryOver(engineClient(), way, [], [{ at, normal: [0, 0, 1] }])).spots, near = nearestPoint(way[2]!.positions, way[2]!.indices)(s!.at)!;
  assert.ok(near.d < 0.01 && s!.sure && Math.abs(s!.size - 1.5) < 0.01);
  assert.ok(Math.abs(s!.normal[2] - Math.cos((20 * Math.PI) / 180)) < 0.01, `${s!.normal}`);
});
