'use strict';
// The cuts of the engine (engine/src/cuts.cpp) on made-up bodies: Wheel arches, Guide room, Slice, Cut off,
// Cut along a line, Floor line and Chop top. Each on a closed wall, on the same wall with its lower rim open, on
// a single skin and with masking tape. What must hold everywhere: the cut is where it was asked for, new open
// edges lie only in the old opening or along a cut in a skin, what the cut did not reach keeps its very
// triangles, and what is under the tape stays. (engine-core.test.cts tries every step; here the cuts are measured closer.)
// Skipped when the engine is not built (npm run engine).
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { nearestPoint, rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
type P3 = [number, number, number];
type Mesh = { positions: Float32Array; indices: Uint32Array };
type Tape = { at: P3; r: number }[];
type Info = { warnings?: string[]; fallback?: boolean; [k: string]: unknown };

let built = true;
try {
  enginePath();
} catch {
  built = false;
}
const skip = !built && 'engine not built';
let client: InstanceType<typeof EngineClient> = undefined!, proc: InstanceType<typeof EngineProcess> | undefined;
/** The car: a wall 1.2 mm thick, open underneath, its roof lower at the tail; the same with its lower rim open; its outside alone. */
let closed: Mesh, open: Mesh, skin: Mesh;

const flat = (list: readonly P3[][]) => [Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0)))] as const;
const block = (a: P3, b: P3): P3[] => [a[0], b[0]].flatMap((x) => [a[1], b[1]].flatMap((y) => [a[2], b[2]].map((z): P3 => [x, y, z])));
/** The car's shape `t` mm further in, carried on down to `low`. The roof goes from 16 at the nose to 9 at the tail, and the sides lean in. */
const car = (t: number, low: number): P3[] => [-30 + t, 30 - t].flatMap((x) => [-1, 1].flatMap((s): P3[] => [[x, s * (12 - t), low], [x, s * (12 - t), 6], [x, s * (9 - t), 12.5 - x * 0.1167 - t * 1.05]]));
const hulls = (...l: P3[][]) => client.hulls(...flat(l));
/** Without the triangles that lie wholly in this height. */
function without(m: Mesh, z: number): Mesh {
  const out: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) if (![0, 1, 2].every((k) => Math.abs(m.positions[m.indices[t + k]! * 3 + 2]! - z) < 1e-6)) out.push(...m.indices.subarray(t, t + 3));
  return { positions: m.positions, indices: Uint32Array.from(out) };
}
const meshOf = async (id: Awaited<ReturnType<typeof client.union>>): Promise<Mesh> => {
  const m = await client.mesh(id);
  return { positions: Float32Array.from(m.positions), indices: Uint32Array.from(m.triangles) };
};
before(async () => {
  if (!built) return;
  proc = new EngineProcess({ onData: (b) => client.receive(b), onExit: (why) => client.closed(why) });
  client = new EngineClient({ send: (b) => proc!.send(b) });
  await client.hello();
  const [outer, inner] = await hulls(car(0, 0), car(1.2, -5));
  closed = await meshOf(await client.subtract(outer!, [inner!]));
  open = without(closed, 0), skin = without(await meshOf(outer!), 0);
});
after(() => proc?.stop());

const point = (m: Mesh, v: number): P3 => [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!];
const volume = (m: Mesh) => {
  let v = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => point(m, m.indices[t + k]!)) as [P3, P3, P3];
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return v;
};
/** The middles of the open edges. */
const rims = (m: Mesh): P3[] => {
  const { twins } = meshStats(m), out: P3[] = [];
  for (let e = 0; e < twins.length; e++) if (twins[e] === -1) { const a = point(m, m.indices[e]!), b = point(m, m.indices[e % 3 === 2 ? e - 2 : e + 1]!); out.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]); }
  return out;
};
const clean = (m: Mesh) => { const s = meshStats(m); assert.equal(s.faultyEdges, 0, 'edges with more than two triangles'); return s; };
/** The triangles of a body, each by the very places of its corners, of those wholly where `where` says. */
const triangles = (m: Mesh, where: (p: P3) => boolean) => {
  const out = new Set<string>();
  for (let t = 0; t < m.indices.length; t += 3) {
    const c = [0, 1, 2].map((k) => point(m, m.indices[t + k]!));
    if (!c.every(where)) continue;
    const s = c.map(String), k = s.indexOf([...s].sort()[0]!);
    out.add([s[k], s[(k + 1) % 3], s[(k + 2) % 3]].join(' '));
  }
  return out;
};
/** All that lies there is still there, triangle by triangle. */
const kept = (was: Mesh, now: Mesh, where: (p: P3) => boolean) => {
  const a = triangles(was, where), b = triangles(now, where);
  assert.ok(a.size > 0, 'there is something to compare');
  assert.deepEqual([...a].filter((t) => !b.has(t)), []);
};
/** The furthest that the surface under the tape lies from the result. */
const lifted = (was: Mesh, now: Mesh, tape: Tape) => {
  const near = nearestPoint(now.positions, now.indices);
  let d = 0;
  for (let t = 0; t < was.indices.length; t += 3) {
    const c = [0, 1, 2].map((k) => point(was, was.indices[t + k]!)), n = 90;
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
      const p = [0, 1, 2].map((k) => (c[0]![k]! * i + c[1]![k]! * j + c[2]![k]! * (n - i - j)) / n) as P3;
      if (tape.some((s) => Math.hypot(p[0] - s.at[0], p[1] - s.at[1], p[2] - s.at[2]) < s.r * 0.99)) d = Math.max(d, near(p)?.d ?? 99);
    }
  }
  return d;
};
const run = async (type: string, params: object, m: Mesh, tape: Tape = []) => {
  const r = await client.step(type, params, tape, m), info = (r.info ?? {}) as Info;
  assert.ok(!info.fallback, `${type} is done by the engine`);
  return { mesh: { positions: r.positions, indices: r.indices } as Mesh, info, says: (info.warnings ?? []).join(' ') };
};
const near = (a: number, b: number, give: number, what: string) => assert.ok(Math.abs(a - b) <= give, `${what}: ${a}, and it should be ${b}`);
/** The outside of the car from here, seen from the right side, from above and from the back. */
const side = (m: Mesh, x: number, z: number) => 50 - rayCaster(m.positions, m.indices)([x, 50, z], [0, -1, 0]);
const across = { planeN: [1, 0, 0], planeC: 4, axisIndex: 0, gap: 10 };
/** A slice in two, with the second half moved back to where it was. */
const halves = (m: Mesh, back = 10, axis = 0, cut = 4) => {
  const { positions: P, indices: I } = m, at = Float32Array.from(P), F = I.length / 3;
  // (one half after the other in the mesh: the second is all that lies that much further)
  const second = Array.from({ length: F }, (_, t) => [0, 1, 2].every((k) => P[I[t * 3 + k]! * 3 + axis]! >= cut + back - 1e-3)), from = second.indexOf(true);
  const moved = new Set(I.subarray(from * 3));
  for (const v of moved) at[v * 3 + axis]! -= back;
  return { whole: { positions: at, indices: I }, front: { positions: at, indices: I.slice(0, from * 3) }, rear: { positions: at, indices: I.slice(from * 3) } };
};
const solidOf = (m: Mesh, by = 0, axis = 0) => client.solid(Float64Array.from(m.positions, (v, i) => v + (i % 3 === axis ? by : 0)), m.indices);
/** How much two pieces are in each other, the second moved along an axis. */
const overlap = async (a: Mesh, b: Mesh, by = 0, axis = 0) => {
  const [p, q] = [await solidOf(a), await solidOf(b, by, axis)], size = async (id: typeof p) => { const m = await client.mesh(id); return volume({ positions: m.positions as unknown as Float32Array, indices: m.triangles }); };
  return (await size(p)) - (await size(await client.subtract(p, [q])));
};

// ------------------------------------------------------------ Wheel arches and Guide room
const ARCH = { cuts: [{ x: -18, z: 2, r: 6 }], closeWalls: true };
test('an arch is the same true circle on a closed wall, an open one and a single skin', { skip }, async () => {
  const a = await run('arches', ARCH, closed), b = await run('arches', ARCH, open), c = await run('arches', ARCH, skin);
  assert.equal(clean(a.mesh).openEdges, 0);
  assert.equal(a.info.walls, 1), assert.equal(b.info.walls, 1), assert.equal(c.info.walls, 0);
  for (const r of [a, b, c]) {
    const d = nearestPoint(r.mesh.positions, r.mesh.indices);
    for (const t of [0.2, 0.7, 1.3, 2, 2.6]) near(d([-18 + 6 * Math.cos(t), side(closed, -18 + 6 * Math.cos(t), 2 + 6 * Math.sin(t)), 2 + 6 * Math.sin(t)])!.d, 0, 0.01, 'the edge of the arch');
    assert.ok(d([-18, 12, 4])!.d > 3.5, 'the arch is free');
    kept(r === a ? closed : r === b ? open : skin, r.mesh, (p) => p[0] === 30);
  }
  // On the open wall new edges lie in the old opening alone; without its rim the closed one is the same body.
  clean(b.mesh), assert.ok(rims(b.mesh).every((p) => Math.abs(p[2]) < 1e-6));
  near(Math.abs(volume(b.mesh)), Math.abs(volume(without(a.mesh, 0))), 0.02, 'as on the closed wall');
  // On a skin nothing hangs in the air: its edges are the old opening and the circle.
  clean(c.mesh);
  for (const p of rims(c.mesh)) assert.ok(Math.abs(p[2]) < 1e-6 || Math.abs(Math.hypot(p[0] + 18, p[2] - 2) - 6) < 0.02, String(p));
  assert.match(c.says, /thin skin/);
});
test('an arch leaves alone what is under the tape; a taped bit that hangs loose goes, and that is said', { skip }, async () => {
  const on: Tape = [{ at: [-18, 11.8, 8], r: 2 }];
  for (const m of [closed, open, skin]) {
    const r = await run('arches', ARCH, m, on);
    assert.ok(lifted(m, r.mesh, on) < 1e-3);
    assert.ok(clean(r.mesh).parts <= meshStats(m).parts);
    assert.doesNotMatch(r.says, /tape/);
  }
  const loose = await run('arches', ARCH, closed, [{ at: [-18, 12, 3], r: 1 }]);
  assert.equal(clean(loose.mesh).parts, 1);
  assert.match(loose.says, /under the masking tape held on to nothing/);
  const all = await run('arches', { cuts: [{ x: -18, z: 2, r: 3 }], closeWalls: true }, closed, [{ at: [-18, 0, 2], r: 30 }]);
  assert.equal(all.info.removed, 0), assert.match(all.says, /nothing was cut/), assert.deepEqual(all.mesh.indices, closed.indices);
});
test('the guide gets its room in the nose, open where the car is open', { skip }, async () => {
  for (const m of [closed, open, skin]) {
    const r = await run('guidecut', { x: -29, y: 0, r: 3, top: 7, closeWalls: true }, m), ray = rayCaster(r.mesh.positions, r.mesh.indices);
    assert.ok(ray([-50, 0.01, 6.9], [1, 0, 0]) > 40, 'free to 7 mm'), near(ray([-50, 0.01, 7.1], [1, 0, 0]), 20, 0.01, 'the nose above it');
    if (m === closed) assert.equal(clean(r.mesh).openEdges, 0);
    if (m === open) assert.ok(rims(r.mesh).every((p) => Math.abs(p[2]) < 1e-6));
  }
  assert.equal((await run('guidecut', { x: 0, y: 0, r: 2, top: 3 }, closed)).info.removed, 0);
});

// ------------------------------------------------------------ Slice
test('one side kept: closed where there is a wall, an open edge on a skin, and the rest untouched', { skip }, async () => {
  for (const m of [closed, open, skin])
    for (const cap of [true, false]) {
      const r = await run('slice', { ...across, keep: 'below', cap }, m), max = Math.max(...r.mesh.positions.filter((_, i) => i % 3 === 0));
      near(max, 4, 1e-6, 'ends at'), clean(r.mesh);
      kept(m, r.mesh, (p) => p[0] === -30);
      const cut = rims(r.mesh).filter((p) => Math.abs(p[0] - 4) < 1e-6 && Math.abs(p[2]) > 1e-6);
      assert.equal(cut.length > 0, !cap || m === skin, `cap ${cap}`);
      if (m === closed && cap) assert.equal(meshStats(r.mesh).openEdges, 0);
    }
  const past: Tape = [{ at: [4, 12, 3], r: 1.5 }, { at: [20, 12, 3], r: 1 }], r = await run('slice', { ...across, keep: 'below', cap: true }, closed, past);
  assert.ok(lifted(closed, r.mesh, past.slice(0, 1)) < 1e-3);
  assert.match(r.says, /reaches 1\.5 mm past the cut/), assert.doesNotMatch(r.says, /held on to nothing/);
});
for (const joint of ['lap', 'pins'] as const)
  test(`a slice with ${joint}: nothing of it shows, the halves fit, and they come apart`, { skip }, async () => {
    const p = { ...across, keep: 'both', joint, wall: 1.2, lapDepth: 1.6, clearance: 0.15, pins: 3, pinDiameter: 0.8, pinLength: 2 };
    for (const [m, tape] of [[closed, []], [open, []], [closed, [{ at: [4, 12, 3], r: 2 }]]] as [Mesh, Tape][]) {
      const r = await run('slice', p, m, tape), h = halves(r.mesh), was = rayCaster(m.positions, m.indices), now = rayCaster(h.whole.positions, h.whole.indices);
      assert.equal(r.info.joint, joint), clean(r.mesh);
      if (joint === 'pins') assert.equal(r.info.pins, 3);
      if (m === open) assert.ok(rims(h.whole).every((q) => Math.abs(q[2]) < 1e-6));
      else assert.equal(meshStats(r.mesh).openEdges, 0);
      const reach = Math.max(...Array.from(new Set(h.front.indices), (v) => h.whole.positions[v * 3]!));
      near(reach, 4 + (joint === 'lap' ? 1.6 : 2), 0.01, 'the front part reaches to');
      // Together the two look as the car did, from the sides and from above, over the whole joint.
      for (let x = 2.55; x < 7.5; x += 0.21) {
        for (let z = 0.4; z < 11; z += 0.47) for (const s of [1, -1] as const) near(now([x, 50 * s, z], [0, -s, 0]), was([x, 50 * s, z], [0, -s, 0]), 0.005, `from the side at ${x} ${z}`);
        for (let y = -11; y < 11; y += 0.63) near(now([x, y, 50], [0, 0, -1]), was([x, y, 50], [0, 0, -1]), 0.005, `from above at ${x} ${y}`);
      }
      if (m === closed) for (const by of [0, 0.3, 0.8, 1.5]) near(await overlap(h.front, h.rear, by), 0, 0.02, `in each other, ${by} mm apart`);
      // The cut goes through the tape, and the joint stays out of it.
      if (tape.length) for (const half of [h.front, h.rear]) assert.ok(rayCaster(half.positions, half.indices)([half === h.front ? 3.9 : 4.1, 50, 3], [0, -1, 0]) < 38.01), assert.ok(lifted(m, h.whole, tape) < 1e-3);
    }
  });
const level = (z: number) => ({ planeN: [0, 0, 1], planeC: z, axisIndex: 2, gap: 100 });
test('a lap by height stays under a roof that slopes down over the cut: skin is left over it, and nothing is shut up in the wall', { skip }, async () => {
  // (A groove along the roof as well: only from above can one see that it is open.)
  const grooved = await meshOf(await client.subtract(await solidOf(closed), await hulls(block([5, 3, 8], [29, 3.6, 30]).map(([x, y, z]): P3 => [x, y, z === 8 ? 12.5 - x * 0.1167 - 0.4 : z]))));
  for (const m of [closed, open, grooved])
    for (const z of [8.5, 10, 11.7]) {
      const p = { ...level(z), keep: 'both', cap: true, joint: 'lap', wall: 1.2, lapDepth: 1.6, clearance: 0.15 }, r = await run('slice', p, m), plain = await run('slice', { ...p, joint: 'plain' }, m);
      const h = halves(r.mesh, 100, 2, z), g = halves(plain.mesh, 100, 2, z), above = (q: Mesh) => rayCaster(q.positions, q.indices);
      assert.equal(r.info.joint, 'lap'), assert.match(r.says, /lap is lower than you asked/);
      assert.equal(clean(r.mesh).parts, meshStats(plain.mesh).parts, `pieces and bubbles at ${z}`);
      const was = above(m), now = above(h.whole), half = above(h.rear), bare = above(g.rear);
      let least = 9;
      for (let x = -29.9; x < 30; x += 0.37)
        for (let y = -11.9; y < 12; y += 0.29) {
          const f: P3 = [x, y, 50], d: P3 = [0, 0, -1], top = was(f, d);
          near(now(f, d), top, 0.005, `from above at ${x} ${y}`);
          if (Math.abs(half(f, d) - top) > 1e-3) continue;
          // How thick the skin is there, where the plain cut leaves more than that.
          const at: P3 = [x, y, 50 - top - 1e-3], skin = half(at, d);
          if (skin < bare(at, d) - 0.02) least = Math.min(least, skin);
        }
      assert.ok(least > 0.25, `the skin over the lap is ${least} mm at ${z}`);
      if (m !== open) for (const by of [0, 0.3, 0.8, 1.5]) near(await overlap(h.front, h.rear, by, 2), 0, 0.02, `in each other, ${by} mm apart`);
    }
});
test('pins by height do not stand up in a window, and fewer are made where there is no other place', { skip }, async () => {
  // A wide rear window, its sill 1.5 mm over the cut, and a wing behind it: in a flat slice the wing shuts the window.
  const [hole, ...wing] = await hulls(block([20, -9, 6], [40, 9, 8.2]), block([31, -10, 5], [33, 10, 8]), ...[1, -1].map((s) => block([29.5, 9.3 * s, 5], [33, 10 * s, 8])));
  const m = await meshOf(await client.union([await client.subtract(await solidOf(closed), [hole!]), ...wing]));
  for (const pins of [3, 12]) {
    const r = await run('slice', { ...level(4.5), keep: 'both', joint: 'pins', pins, pinDiameter: 0.8, pinLength: 2, clearance: 0.15 }, m), h = halves(r.mesh, 100, 2, 4.5);
    assert.equal(clean(r.mesh).openEdges, 0), assert.ok((r.info.pins as number) >= 3);
    // Nothing stands behind the window: from the wing on it is free to the nose (and there a pin may stand).
    const ray = rayCaster(h.whole.positions, h.whole.indices);
    for (const z of [6.1, 6.6, 7.2]) for (let y = -8.9; y < 8.9; y += 0.2) assert.ok(ray([30.5, y, z], [-1, 0, 0]) > 55, `behind the rear window at ${y} ${z}`);
  }
});
test('tape over the whole seam: no lap and the user is told; over a part of it: the lap goes on beside it', { skip }, async () => {
  const p = { ...across, keep: 'both', cap: true, joint: 'lap', wall: 1.2, lapDepth: 1.6 }, plain = await run('slice', { ...p, joint: 'plain' }, closed);
  const all = await run('slice', p, closed, [{ at: [4, 0, 5], r: 40 }]), part = await run('slice', p, closed, [{ at: [4, 12, 3], r: 2 }]), bare = await run('slice', p, closed);
  assert.equal(all.info.joint, 'plain'), assert.match(all.says, /No lap joint: the masking tape covers the whole cut/), near(volume(all.mesh), volume(plain.mesh), 1e-3, 'as without a joint');
  assert.equal(part.info.joint, 'lap'), assert.match(part.says, /There is no lap where the masking tape is/), assert.equal(bare.says, '');
});
test('a joint in a single skin is left out, and the user is told why', { skip }, async () => {
  for (const joint of ['lap', 'pins']) {
    const r = await run('slice', { ...across, keep: 'both', joint, wall: 1 }, skin);
    assert.equal(r.info.joint, 'plain'), assert.match(r.says, joint === 'lap' ? /No lap joint: the body is a single skin/ : /No pins: the body is a single skin/);
    assert.equal(clean(r.mesh).parts, 2);
  }
});
test('the best places to slice are found on an open body and on a skin too', { skip }, async () => {
  const best = async (m: Mesh) => ((await client.query('slicebest', m, { axisIndex: 0 })).value as { best: { at: number }[] }).best;
  const [a, b, c] = [await best(closed), await best(open), await best(skin)];
  assert.ok(a.length > 0 && c.length > 0), assert.deepEqual(a.map((s) => s.at.toFixed(3)), b.map((s) => s.at.toFixed(3)));
});

// ------------------------------------------------------------ Cut off
/** The car with a mirror on a stalk on its right, and a bulge further back that reaches as far out. */
const withMirror = async (both = false) => {
  const sides = both ? [1, -1] : [1], parts: P3[][] = sides.flatMap((s) => [block([-2, 11 * s, 4], [0, 14 * s, 5.5]), block([-4, 14 * s, 3], [2, 16 * s, 7]), block([8, 11 * s, 2], [16, 15.5 * s, 5])]);
  return meshOf(await client.union([await solidOf(closed), ...(await hulls(...parts))]));
};
const MIRROR = { cuts: [{ at: [-1, 13, 4.75], normal: [0, 1, 0], up: [0, 0, 1], w: 4, h: 5 }] };
test('a mirror goes at its neck, on one side or both, and nothing else is touched', { skip }, async () => {
  for (const both of [false, true]) {
    const m = await withMirror(both), low = without(m, 0);
    for (const b of [m, low]) {
      const r = await run('cutoff', { ...MIRROR, mirror: both }, b), sides = both ? 2 : 1;
      near(Math.abs(volume(b)) - Math.abs(volume(r.mesh)), sides * (6 * 2 * 4 + 2 * 1 * 1.5), 0.01, 'what went');
      kept(b, r.mesh, (p) => p[0] > 7 || Math.abs(p[1]) < 9.5);
      assert.equal(clean(r.mesh).openEdges, meshStats(b).openEdges), assert.equal(r.info.capped, sides);
    }
  }
});
test('tape on part of the neck keeps that part; tape all over it is cut through, and both are said', { skip }, async () => {
  const m = await withMirror(), one: Tape = [{ at: [0, 13, 5.5], r: 0.7 }], all: Tape = [{ at: [-1, 13, 4.75], r: 2 }, { at: [20, 12, 3], r: 1 }];
  const r = await run('cutoff', MIRROR, m, one);
  assert.ok(lifted(m, r.mesh, one) < 1e-3), assert.match(r.says, /tape kept a piece/), assert.equal(clean(r.mesh).parts, 1);
  const s = await run('cutoff', MIRROR, m, all);
  assert.match(s.says, /straight through the tape/), near(volume(m) - volume(s.mesh), 51, 0.01, 'what went'), assert.equal(clean(s.mesh).openEdges, 0);
});
test('a part split off stands beside the body, with pins that fit', { skip }, async () => {
  const m = await withMirror(true), split = { count: 1, diameter: 0.6, length: 1, clearance: 0.1, gap: 5, on: 'body' };
  for (const on of ['body', 'part']) {
    const r = await run('cutoff', { ...MIRROR, mirror: true, split: { ...split, on } }, m);
    assert.equal(r.info.pins, 2), assert.equal(clean(r.mesh).openEdges, 0), assert.equal(meshStats(r.mesh).parts, 3);
    near(Math.max(...r.mesh.positions.filter((_, i) => i % 3 === 1)), 21, 1e-4, 'the mirror went out to');
  }
});
test('a cut off that cannot be made says why', { skip }, async () => {
  const m = await withMirror();
  const at = (more: object) => client.step('cutoff', { cuts: [{ ...MIRROR.cuts[0], ...more }] }, [], m);
  await assert.rejects(at({ w: 1, h: 1 }), /does not go all the way through the part/);
  await assert.rejects(at({ at: [-1, 30, 4.75] }), /Nothing is cut off/);
  await assert.rejects(at({ normal: [0, -1, 0], w: 99, h: 99 }), /most of the model/);
  await assert.rejects(client.step('cutoff', { cuts: [] }, [], m), /Place a cutting plane/);
});

// ------------------------------------------------------------ Cut along a line
const LINE = { regions: [[[-6, 11], [2, 11], [2, 40], [-6, 40]]], axes: [0, 2, 1], keepInside: false, rim: true };
test('a drawn piece of the roof goes, on every body, and the tape on its edge stays', { skip }, async () => {
  const tape: Tape = [{ at: [-6, 0, 13.2], r: 2 }];
  for (const m of [closed, open, skin])
    for (const t of [[], tape]) {
      const r = await run('linecut', LINE, m, t), ray = rayCaster(r.mesh.positions, r.mesh.indices);
      assert.ok(ray([0, 0.3, 50], [0, 0, -1]) > 60, 'open to the ground'), near(ray([4, 0.3, 50], [0, 0, -1]), 50 - 12.5 + 4 * 0.1167, 0.05, 'the roof beside it');
      clean(r.mesh), kept(m, r.mesh, (p) => p[0] === 30);
      if (m === closed) assert.equal(meshStats(r.mesh).openEdges, 0);
      if (m === open) assert.ok(rims(r.mesh).every((p) => Math.abs(p[2]) < 1e-6));
      if (t.length) assert.ok(lifted(m, r.mesh, tape) < 1e-3);
    }
});
test('what is inside a line can stay instead, with the tape beside it', { skip }, async () => {
  const p = { regions: [[[-40, -5], [10, -5], [10, 40], [-40, 40]]], axes: [0, 2, 1], keepInside: true, rim: true }, tape: Tape = [{ at: [10, 12, 3], r: 1.5 }];
  const r = await run('linecut', p, open, tape);
  near(Math.max(...r.mesh.positions.filter((_, i) => i % 3 === 0)), 11.5, 0.06, 'to the edge of the tape'), assert.ok(lifted(open, r.mesh, tape) < 1e-3);
  const at = (more: object, t: Tape = []) => client.step('linecut', { ...LINE, ...more }, t, closed);
  await assert.rejects(at({ regions: [[[50, 0], [60, 0], [60, 9]]] }), /does not cut the body/);
  await assert.rejects(at({ regions: [[[-1, 2], [1, 2], [0, 4]]] }, [{ at: [0, 0, 3], r: 15 }]), /lies under the masking tape/);
  await assert.rejects(at({ regions: [[[-40, -5], [40, -5], [40, 40], [-40, 40]]] }), /whole body/);
  await assert.rejects(at({ regions: [[[-40, -5], [26, -5], [26, 40], [-40, 40]]] }), /most of the body/);
});

// ------------------------------------------------------------ Floor line
test('the floor line is flat or raked on every body, and tells how far taped wall hangs below it', { skip }, async () => {
  for (const m of [closed, open, skin]) {
    const r = await run('floor', { mode: 'cut', at: 2, atRear: 4, closeWalls: true }, m), P = r.mesh.positions;
    clean(r.mesh);
    let low = 9;
    for (let v = 0; v < P.length; v += 3) low = Math.min(low, P[v + 2]! - (2 + ((P[v]! + 30) / 60) * 2));
    near(low, 0, 1e-4, 'nothing below the line');
    assert.equal(meshStats(r.mesh).openEdges > 0, m === skin), kept(m, r.mesh, (p) => p[2] >= 6);
    const tape: Tape = [{ at: [0, 12, 3], r: 1.5 }], t = await run('floor', { mode: 'cut', at: 3, closeWalls: true }, m, tape);
    assert.ok(lifted(m, t.mesh, tape) < 1e-3), assert.match(t.says, /hangs 1\.5 mm below the floor line/);
  }
  await assert.rejects(client.step('floor', { mode: 'cut', at: 90 }, [], closed), /above the whole car/);
  await assert.rejects(client.step('floor', { mode: 'cut', at: -1 }, [], open), /below the car/);
  await assert.rejects(client.step('floor', { mode: 'cut' }, [], open), /Enter a height/);
});
test('with a lip the floor pan opens behind the sides, on an open body too, and what stood on it is listed', { skip }, async () => {
  const [pan, box] = await hulls(block([-29.5, -11.5, 1], [29.5, 11.5, 2]), block([-5, -4, 1.5], [5, 4, 6]));
  const full = await meshOf(await client.union([await solidOf(closed), pan!, box!]));
  for (const m of [full, without(full, 0)]) {
    const r = await run('floor', { mode: 'cut', at: 0.5, lip: 2, openTo: 2.2, closeWalls: true }, m), ray = rayCaster(r.mesh.positions, r.mesh.indices);
    assert.equal(clean(r.mesh).openEdges, 0);
    near(ray([0, 9, -5], [0, 0, 1]), 5 + ray([0, 9, 0], [0, 0, 1]), 1e-6, 'open'), assert.ok(ray([0, 9, -5], [0, 0, 1]) > 10, 'the pan is open');
    near(ray([0, 10.7, -5], [0, 0, 1]), 6, 0.01, 'its edge stays as a lip');
    assert.equal((r.info.loose as number[]).length, 1), near((r.info.loose as number[])[0]!, 10 * 8 * 3.8, 1, 'the box that stood on the pan');
  }
});

// ------------------------------------------------------------ Chop top
const CHOP = { belt: 6.5, top: 10, front: 1.5, rear: 1.5, rake: 0, pivot: 20 };
test('chop top: the taped spot does not move, the metal eases round it, and far away it is as without tape', { skip }, async () => {
  const tape: Tape = [{ at: [-10, 0, 13.67], r: 3 }];
  for (const m of [closed, open, skin]) {
    const r = await run('chop', CHOP, m, tape), bare = await run('chop', CHOP, m), a = rayCaster(r.mesh.positions, r.mesh.indices), b = rayCaster(bare.mesh.positions, bare.mesh.indices), w = rayCaster(m.positions, m.indices);
    const top = (c: typeof a, x: number, y: number) => 50 - c([x, y, 50], [0, 0, -1]);
    assert.ok(lifted(m, r.mesh, tape) < 1e-3);
    assert.equal(clean(r.mesh).openEdges > 0, m !== closed);
    for (const [x, y] of [[20, 1], [15, -4], [26, 6]] as const) near(top(a, x, y), top(b, x, y), 1e-4, 'the roof far away'), assert.ok(top(w, x, y) - top(a, x, y) > 1, 'it came down');
    // Down from the tape without a step, and never back up.
    let last = 0;
    for (let d = 0; d < 14; d += 0.2) {
      const drop = top(w, -10 + d, 0.03) - top(a, -10 + d, 0.03);
      assert.ok(drop >= last - 0.01 && drop - last < 0.16, `at ${d} mm it is ${drop} lower, before that ${last}`), last = drop;
    }
    near(last, top(w, 3.8, 0.03) - top(b, 3.8, 0.03), 0.02, 'all the way down');
  }
  // A spot below the windows is not in the way: nothing is divided for it.
  assert.equal((await run('chop', CHOP, closed, [{ at: [0, 12, 2], r: 1 }])).mesh.indices.length, closed.indices.length);
});
test('the rake turns the car as one, with what is under the tape, and says that the tape stayed', { skip }, async () => {
  const p = { ...CHOP, front: 0, rear: 0, rake: 2 }, tape: Tape = [{ at: [-10, 0, 13.67], r: 3 }];
  const r = await run('chop', p, closed, tape), bare = await run('chop', p, closed);
  assert.deepEqual(r.mesh.positions, bare.mesh.positions), assert.match(r.says, /put it on again/), assert.equal(bare.says, '');
});

// ------------------------------------------------------------ what cannot be cut
test('no cut is handed back for the body it is given: each refusal has its reason', { skip }, async () => {
  const sheet: Mesh = { positions: Float32Array.from([0, 0, 0, 9, 0, 0, 9, 9, 0, 0, 9, 0]), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) };
  for (const [type, p] of [['arches', { cuts: [{ x: 4, z: 0, r: 2 }] }], ['slice', { ...across, keep: 'below' }], ['linecut', LINE], ['floor', { mode: 'cut', at: 0 }], ['cutoff', MIRROR]] as [string, object][]) await assert.rejects(client.step(type, p, [], sheet), /flat sheet|no inside|below the car/, type);
  await assert.rejects(client.step('slice', { ...across, planeC: 99, keep: 'both' }, [], open), /does not cut the body/);
  await assert.rejects(client.step('slice', { ...across, planeC: 99, keep: 'above' }, [], open), /remove the whole model/);
  await assert.rejects(client.step('slice', { keep: 'both' }, [], open), /damaged/);
  assert.match((await run('slice', { ...across, planeC: 99, keep: 'below' }, closed)).says, /does not cut the body, so nothing went/);
});
