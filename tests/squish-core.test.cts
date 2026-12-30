'use strict';
// The floor line's Squish (engine/src/squish.cpp) on made-up bodies: what hangs below the line is pressed up onto it.
// What must hold: the underside comes level with the line and no lower, what is above the zone keeps its very
// triangles, nothing folds, a sill and a lip keep their shape and thickness, a wheel arch stays round however far up the
// press may reach, the outside
// is not touched by the wall that is given back inside, and what is under masking tape stays.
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
type Info = { warnings?: string[]; fallback?: boolean; pressed: number; arches?: number };

let built = true;
try {
  enginePath();
} catch {
  built = false;
}
const skip = !built && 'engine not built';
let client: InstanceType<typeof EngineClient> = undefined!, proc: InstanceType<typeof EngineProcess> | undefined;
/** The car: a wall 1.2 mm thick, open underneath, a front lip 1.2 mm thick that sticks out at the bottom and slants up, its tail 3 mm higher than its sides, two wheel arches; the same with its lower rim open; its outside alone. */
let closed: Mesh, open: Mesh, skin: Mesh;

const flat = (list: readonly P3[][]) => [Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0)))] as const;
const block = (a: P3, b: P3): P3[] => [a[0], b[0]].flatMap((x) => [a[1], b[1]].flatMap((y) => [a[2], b[2]].map((z): P3 => [x, y, z])));
const box = (t: number, low: number): P3[] => [-30 + t, 30 - t].flatMap((x) => [-1, 1].flatMap((s): P3[] => [[x, s * (12 - t), low], [x, s * (12 - t), 8], [x, s * (9 - t), 16 - t * 1.05]]));
/** The lip under the nose: out and up, 45 degrees. */
const lip: P3[] = [-1, 1].flatMap((s): P3[] => [[-29.5, 10 * s, 0], [-28, 10 * s, 0], [-32.5, 10 * s, 3], [-31, 10 * s, 3], [-29.5, 10 * s, 3]]);
const ARCH = { x: -16, z: 3, r: 6 };
const without = (m: Mesh, z: number): Mesh => {
  const out: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) if (![0, 1, 2].every((k) => Math.abs(m.positions[m.indices[t + k]! * 3 + 2]! - z) < 1e-6)) out.push(...m.indices.subarray(t, t + 3));
  return { positions: m.positions, indices: Uint32Array.from(out) };
};
const meshOf = async (id: number): Promise<Mesh> => {
  const m = await client.mesh(id);
  return { positions: Float32Array.from(m.positions), indices: m.triangles };
};
const run = async (params: object, m: Mesh, tape: Tape = []) => {
  const r = await client.step('floor', { mode: 'squish', at: 2.5, blend: 5, closeWalls: true, ...params }, tape, m), info = r.info as Info;
  assert.ok(!info.fallback, 'done by the engine');
  return { mesh: { positions: r.positions, indices: r.indices } as Mesh, info, says: (info.warnings ?? []).join(' ') };
};
before(async () => {
  if (!built) return;
  proc = new EngineProcess({ onData: (b) => client.receive(b), onExit: (why) => client.closed(why) });
  client = new EngineClient({ send: (b) => proc!.send(b) });
  await client.hello();
  const hulls = (...l: P3[][]) => client.hulls(...flat(l)), [outer, inner, out, tail] = await hulls(box(0, 0), box(1.2, -5), lip, block([19, -20, -1], [40, 20, 3]));
  const whole = await client.subtract(await client.union([outer!, out!]), [tail!]), arches = { cuts: [{ x: ARCH.x, z: ARCH.z, r: ARCH.r }, { x: 14, z: ARCH.z, r: ARCH.r }], closeWalls: true };
  const cut = async (id: number) => { const r = await client.step('arches', arches, [], await meshOf(id)); return { positions: r.positions, indices: r.indices } as Mesh; };
  closed = await cut(await client.subtract(whole, [inner!])), open = without(closed, 0), skin = without(await cut(whole), 0);
});
after(() => proc?.stop());

const point = (m: Mesh, v: number): P3 => [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!];
const points = (m: Mesh): P3[] => Array.from({ length: m.positions.length / 3 }, (_, v) => point(m, v));
const lowest = (m: Mesh, where: (p: P3) => boolean = () => true) => Math.min(...points(m).filter(where).map((p) => p[2]));
const crossing = async (m: Mesh) => ((await client.query('check', m)).value as { crossing: number }).crossing;
const near = (a: number, b: number, give: number, what: string) => assert.ok(Math.abs(a - b) <= give, `${what}: ${a}, and it should be ${b}`);
/** The triangles of a body wholly there, each by the very places of its corners. */
const triangles = (m: Mesh, where: (p: P3) => boolean) => {
  const out = new Set<string>();
  for (let t = 0; t < m.indices.length; t += 3) {
    const c = [0, 1, 2].map((k) => point(m, m.indices[t + k]!));
    if (c.every(where)) out.add(c.map(String).sort().join(' '));
  }
  return out;
};
const volume = (m: Mesh) => {
  let v = 0;
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => point(m, m.indices[t + k]!)) as [P3, P3, P3];
    v += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return v;
};

test('what hangs below the line comes up onto it, on every body, and nothing folds', { skip }, async () => {
  for (const [name, m] of Object.entries({ closed, open, skin })) {
    const r = await run({}, m), s = meshStats(r.mesh), s0 = meshStats(m);
    near(lowest(r.mesh), 2.5, 0.01, `${name}: the lowest`), assert.equal(r.info.pressed, 33);
    assert.equal(s.faultyEdges, 0), assert.equal(s.parts, s0.parts), assert.equal(await crossing(r.mesh), 0, `${name}: nothing runs through anything`);
    if (name === 'closed') assert.equal(s.openEdges, 0);
    // The whole underside is level now: along the sills as under the nose.
    const ray = rayCaster(r.mesh.positions, r.mesh.indices);
    if (name === 'closed') for (const [x, y] of [[-28.8, 0.1], [-6, 11.4], [0, -11.4], [6, 11.4]] as const) near(ray([x, y, -5], [0, 0, 1]) - 5, 2.5, 0.02, `${name}: under ${x}`);
    // What is above the zone keeps its very triangles.
    const was = triangles(m, (p) => p[2] > 7.55), now = triangles(r.mesh, (p) => p[2] > 7.55);
    assert.ok(was.size > 0), assert.deepEqual([...was].filter((t) => !now.has(t)), []);
  }
});

test('a part that does not hang below the line stays where it is', { skip }, async () => {
  // The tail, behind the rear arch, begins at 3: with the line at 2.5 nothing of it moves.
  const r = await run({}, closed), was = triangles(closed, (p) => p[0] > 20.5), now = triangles(r.mesh, (p) => p[0] > 20.5);
  assert.ok(was.size > 0), assert.deepEqual([...was].filter((t) => !now.has(t)), []);
});

test('the sides are as thick as they were, and a slanting lip keeps most of it', { skip }, async () => {
  const thick = (m: Mesh, o: P3, d: P3) => { const ray = rayCaster(m.positions, m.indices), a = ray(o, d); return ray([0, 1, 2].map((k) => o[k]! + d[k]! * (a + 1e-3)) as P3, d); };
  const r = await run({}, closed);
  for (const z of [3, 4, 5, 6, 7]) near(thick(r.mesh, [-3, 30, z], [0, -1, 0]), 1.2, 0.03, `the side at ${z}`);
  // The lip slants at 45 degrees, 1.5 mm thick upwards, where a press would leave it the thinnest.
  const up = (m: Mesh, x: number) => thick(m, [x, 0.1, -5], [0, 0, 1]);
  for (const x of [-31.5, -31]) assert.ok(up(r.mesh, x) > 0.75 * up(closed, x), `the lip at ${x}: ${up(r.mesh, x)}, and it was ${up(closed, x)}`);
  assert.ok(volume(r.mesh) > volume(closed) - 2 * (60 + 24) * 1.2 * 2.5 && volume(r.mesh) < volume(closed));
});

/** How far the lip of the front arch lies from its middle, at a height. */
const lipOf = (m: Mesh, z: number, way: number) => { const ray = rayCaster(m.positions, m.indices); let a = ARCH.x, b = ARCH.x + way * 9; for (let i = 0; i < 24; i++) { const x = (a + b) / 2; (ray([x, 30, z], [0, -1, 0]) < 19 ? (b = x) : (a = x)); } return Math.abs(a - ARCH.x); };
test('a wheel arch stays as round as it was, down to the line', { skip }, async () => {
  for (const m of [closed, skin]) {
    const r = await run({}, m);
    for (const z of [2.7, 3.5, 4.5, 5.5, 6.5, 7.5]) for (const way of [-1, 1]) near(lipOf(r.mesh, z, way), lipOf(m, z, way), 0.12, `the arch at ${z}, ${way < 0 ? 'in front' : 'behind'}`), near(lipOf(m, z, way), Math.sqrt(36 - (z - 3) ** 2), 0.05, 'as it was cut');
  }
});

test('the press may be asked to reach over the top of an arch: it ends below it, says so, and the arch stays round', { skip }, async () => {
  // The top of the arch is at z = 9, and 2.5 + 9 is well over it.
  for (const m of [closed, skin]) {
    const r = await run({ blend: 9 }, m), up = (b: Mesh, x: number) => { const ray = rayCaster(b.positions, b.indices); let a = 5, c = 10; for (let i = 0; i < 24; i++) { const z = (a + c) / 2; (ray([ARCH.x + x, 30, z], [0, -1, 0]) < 19 ? (c = z) : (a = z)); } return a; };
    const to = Number(/^The squish reaches up (\d\.\d) mm, not 9\.0 mm\. Any higher and the wheel arches would lose their shape\.$/m.exec(r.says)?.[1]);
    assert.ok(to > 3 && to < 6.3, `it says how high it came: ${r.says}`);
    for (const z of [2.7, 4, 5, 6, 7, 8]) for (const way of [-1, 1]) near(lipOf(r.mesh, z, way), lipOf(m, z, way), 0.12, `the arch at ${z}`);
    for (const x of [-4, -2.5, -1, 0, 1, 2.5, 4]) near(up(r.mesh, x), up(m, x), 0.05, `the top of the arch at ${x}`);
    near(lowest(r.mesh), 2.5, 0.01, 'the lowest'), assert.equal(await crossing(r.mesh), 0), assert.equal(meshStats(r.mesh).faultyEdges, 0);
  }
  // Lower than that nothing needs to be said.
  assert.equal((await run({}, closed)).says, '');
});

test('a line close to the top of an arch: the arch gets flatter, evenly, and it says so', { skip }, async () => {
  const r = await run({ at: 8, blend: 4 }, closed);
  assert.match(r.says, /so near the top of a wheel arch that the arch gets flatter/);
  near(lowest(r.mesh), 8, 0.02, 'the lowest'), assert.equal(meshStats(r.mesh).openEdges, 0), assert.equal(await crossing(r.mesh), 0);
});

test('triangles as good as flat, as many files have them: nothing runs into its neighbour', { skip }, async () => {
  // In every long edge of the sides a corner a ten thousandth of a millimetre beside it, with a triangle that is only as high as that.
  const P = Array.from(closed.positions), I: number[] = [], at = (v: number) => [P[v * 3]!, P[v * 3 + 1]!, P[v * 3 + 2]!] as P3;
  const taken = new Set<string>();
  for (let t = 0; t < closed.indices.length; t += 3) {
    const c = [...closed.indices.subarray(t, t + 3)] as P3, l = [0, 1, 2].map((k) => Math.hypot(...[0, 1, 2].map((a) => at(c[k]!)[a]! - at(c[(k + 1) % 3]!)[a]!))), k = l.indexOf(Math.max(...l)), [b, d, a] = [c[k]!, c[(k + 1) % 3]!, c[(k + 2) % 3]!], key = [b, d].sort((x, y) => x - y).join();
    if (l[k]! < 4 || taken.has(key)) { I.push(...c); continue; }
    taken.add(key);
    const mid = [0, 1, 2].map((i) => (at(b)[i]! + at(d)[i]!) / 2), off = [0, 1, 2].map((i) => at(a)[i]! - mid[i]!), far = Math.hypot(...off), p = P.length / 3;
    P.push(...mid.map((v, i) => v + (off[i]! / far) * 1e-4)), I.push(a, b, p, a, p, d, b, d, p);
  }
  const m = { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
  assert.ok(taken.size > 20), assert.equal(await crossing(m), 0);
  for (const blend of [3, 5, 9]) {
    const r = await run({ blend }, m);
    assert.equal(await crossing(r.mesh), 0, `at ${blend}`), assert.equal(meshStats(r.mesh).openEdges, 0), assert.equal(meshStats(r.mesh).faultyEdges, 0);
  }
});

test('what is under masking tape stays, and the rest goes round it', { skip }, async () => {
  const tape: Tape = [{ at: [-4, 12, 2], r: 2 }];
  for (const m of [closed, open, skin]) {
    const r = await run({}, m, tape), at = nearestPoint(r.mesh.positions, r.mesh.indices);
    let far = 0;
    for (let t = 0; t < m.indices.length; t += 3) {
      const c = [0, 1, 2].map((k) => point(m, m.indices[t + k]!)), n = 90, by = [-4, 12, 2];
      if (by.some((v, k) => Math.min(...c.map((p) => p[k]!)) > v + 2 || Math.max(...c.map((p) => p[k]!)) < v - 2)) continue;
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
        const p = [0, 1, 2].map((k) => (c[0]![k]! * i + c[1]![k]! * j + c[2]![k]! * (n - i - j)) / n) as P3;
        if (Math.hypot(p[0] + 4, p[1] - 12, p[2] - 2) < 1.98) far = Math.max(far, at(p)!.d);
      }
    }
    assert.ok(far < 2e-3, `under the tape it moved ${far}`), assert.match(r.says, /tape stays: it hangs 2\.5 mm below the floor line/);
    near(lowest(r.mesh, (p) => p[1] < 0), 2.5, 0.01, 'the other side'), assert.equal(meshStats(r.mesh).faultyEdges, 0), assert.equal(await crossing(r.mesh), 0);
  }
});

test('a body as long as a real car is pressed as the slot car it will be: as quick, and what does not move stays exactly', { skip }, async () => {
  const f = 66, large = { positions: closed.positions.map((v) => v * f), indices: closed.indices }, small = 130 / Math.max(...[0, 1, 2].map((k) => Math.max(...points(closed).map((p) => p[k]!)) - Math.min(...points(closed).map((p) => p[k]!))));
  const t = Date.now(), r = await run({ at: 2.5 * f, blend: 5 * f }, large), took = Date.now() - t, like = await run({ at: 2.5 * small, blend: 5 * small }, { positions: closed.positions.map((v) => v * small), indices: closed.indices });
  assert.ok(took < 40000, `${took} ms`);
  near(lowest(r.mesh) / f, 2.5, 1e-3, 'the lowest'), assert.equal(r.info.arches, like.info.arches), assert.equal(r.info.pressed, like.info.pressed), assert.equal(await crossing(r.mesh), 0);
  // (the same shape; where the least rounding decides, a triangle is divided or not)
  const to = nearestPoint(like.mesh.positions.map((v) => v / small), like.mesh.indices);
  let off = 0;
  for (const p of points(r.mesh)) off = Math.max(off, to(p.map((v) => v / f) as P3)?.d ?? Infinity);
  assert.ok(off < 0.02, `it lies up to ${off} mm from the small one`);
  for (let v = 0; v < large.positions.length; v += 3) if (large.positions[v + 2]! > 7.6 * f) assert.deepEqual(r.mesh.positions.slice(v, v + 3), large.positions.slice(v, v + 3));
});

test('a raked line, a body left open, and settings that cannot be', { skip }, async () => {
  const rake = await run({ at: 1, atRear: 3 }, closed), line = (x: number) => 1 + (2 * (x + 32.5)) / 62.5;
  for (const p of points(rake.mesh)) assert.ok(p[2] > line(p[0]) - 0.02, `${p} is under the line`);
  near(lowest(rake.mesh, (p) => Math.abs(p[0]) < 3) - line(-3), 0, 0.25, 'on the line in the middle');
  const left = await run({ closeWalls: false }, closed), s = meshStats(left.mesh);
  assert.ok(s.openEdges > 0), near(lowest(left.mesh), 2.52, 0.005, 'open just over the line');
  const none = await run({ at: -1 }, closed);
  assert.match(none.says, /does not hang below the floor line anywhere/), assert.deepEqual(none.mesh.indices, closed.indices), assert.deepEqual(none.mesh.positions, closed.positions);
  await assert.rejects(run({ blend: 0 }, closed), /how high the squish reaches/), await assert.rejects(run({ at: null }, closed), /Enter a height/), await assert.rejects(run({ at: 60 }, closed), /above the whole car/);
  // Pressed hard, in almost no room: still nothing folds.
  const hard = await run({ at: 5, blend: 2 }, closed);
  near(lowest(hard.mesh), 5, 0.02, 'the lowest'), assert.equal(meshStats(hard.mesh).openEdges, 0), assert.equal(await crossing(hard.mesh), 0);
});
