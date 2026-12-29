'use strict';
// Posts and Tabs in the engine (engine/src/posts.cpp) on made-up bodies: a closed wall, the same wall with its
// lower rim open, a single skin, and with masking tape. What must hold everywhere: each stands where it was asked
// for and is one piece with the wall, nothing of it shows outside, no new open edges, and what it does not touch
// keeps its very triangles. (engine-core.test.cts tries every step; here these two are measured closer.)
// Skipped when the engine is not built (npm run engine).
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { nearestPoint, rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { POST_TYPES, postTroubles }: typeof import('../src/geometry/posts.ts') = require('../src/geometry/posts.ts');
const { TAB_DEFAULTS }: typeof import('../src/geometry/mounts.ts') = require('../src/geometry/mounts.ts');
type P3 = [number, number, number];
type Mesh = { positions: Float32Array; indices: Uint32Array };
type Tape = { at: P3; r: number }[];
type Info = { made: number; bodyBottom: number; warnings: string[]; stands: { made: boolean; roof: number; wall?: number; why?: 'solid' | 'tape' | 'join' }[]; fallback?: boolean };

let built = true;
try {
  enginePath();
} catch {
  built = false;
}
const skip = !built && 'engine not built';
let client: InstanceType<typeof EngineClient> = undefined!, proc: InstanceType<typeof EngineProcess> | undefined;
/** The car: a wall 1.2 mm thick, open underneath, its roof lower at the tail and its sides leaning in; the same with its lower rim open; its outside alone. */
let closed: Mesh, open: Mesh, skin: Mesh;

const flat = (list: readonly P3[][]) => [Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0)))] as const;
const block = (a: P3, b: P3): P3[] => [a[0], b[0]].flatMap((x) => [a[1], b[1]].flatMap((y) => [a[2], b[2]].map((z): P3 => [x, y, z])));
/** The car's shape `t` mm further in, carried on down to `low`: 60 long, 28 wide at z = 8, the roof from 20 at the nose to 16 at the tail. */
const car = (t: number, low: number): P3[] => [-30 + t, 30 - t].flatMap((x) => [-1, 1].flatMap((s): P3[] => [[x, s * (12 - t + low / 4), low], [x, s * (14 - t), 8], [x, s * (10 - t), 18 - x / 15 - t * 1.05]]));
const hulls = (...l: P3[][]) => client.hulls(...flat(l));
const meshOf = async (id: Awaited<ReturnType<typeof client.union>>): Promise<Mesh> => {
  const m = await client.mesh(id);
  return { positions: Float32Array.from(m.positions), indices: Uint32Array.from(m.triangles) };
};
/** The car with a wall this thick, less these blocks. */
const walled = async (wall: number, ...cut: P3[][]) => {
  const [outer, inner, ...more] = await hulls(car(0, 0), car(wall, -5), ...cut);
  return meshOf(await client.subtract(outer!, [inner!, ...more]));
};
/** Without the triangles that lie wholly in this height. */
const without = (m: Mesh, z: number): Mesh => {
  const out: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) if (![0, 1, 2].every((k) => Math.abs(m.positions[m.indices[t + k]! * 3 + 2]! - z) < 1e-6)) out.push(...m.indices.subarray(t, t + 3));
  return { positions: m.positions, indices: Uint32Array.from(out) };
};
before(async () => {
  if (!built) return;
  proc = new EngineProcess({ onData: (b) => client.receive(b), onExit: (why) => client.closed(why) });
  client = new EngineClient({ send: (b) => proc!.send(b) });
  await client.hello();
  closed = await walled(1.2);
  const [outer] = await hulls(car(0, 0));
  open = without(closed, 0), skin = without(await meshOf(outer!), 0);
});
after(() => proc?.stop());

const run = async (type: 'posts' | 'mounts', params: object, m: Mesh, tape: Tape = []) => {
  const r = await client.step(type, params, tape, m), info = r.info as Info;
  assert.ok(!info.fallback, 'the engine does it itself');
  const mesh: Mesh = { positions: r.positions, indices: r.indices }, stats = meshStats(mesh);
  assert.equal(stats.faultyEdges, 0, 'no edge with more than two triangles');
  assert.equal(info.made, info.stands.filter((s) => s.made).length);
  return { mesh, info, stats, says: info.warnings.join(' | '), ray: rayCaster(mesh.positions, mesh.indices) };
};
const near = (a: number, b: number, give: number, what: string) => assert.ok(Math.abs(a - b) <= give, `${what}: ${a}, and it should be ${b}`);
/** What is seen from above and from the four sides: exactly what was seen before. */
function sameOutside(was: Mesh, now: Mesh) {
  const a = rayCaster(was.positions, was.indices), b = rayCaster(now.positions, now.indices);
  for (let i = -99; i <= 99; i++)
    for (let j = 0; j < 40; j++) {
      const u = i * 0.301, v = 0.31 + j * 0.45;
      for (const [o, d] of [[[u, (j - 20) * 0.63, 50], [0, 0, -1]], [[u, 50, v], [0, -1, 0]], [[u, -50, v], [0, 1, 0]], [[-50, u / 2, v], [1, 0, 0]], [[50, u / 2, v], [-1, 0, 0]]] as [P3, P3][]) {
        const p = a(o, d), q = b(o, d);
        if (Number.isFinite(p) || Number.isFinite(q)) assert.ok(Math.abs(p - q) < 1e-4, `the outside at ${o} along ${d}: ${p} was ${q}`);
      }
    }
}
/** Every triangle of the body away from these places is still there, corner by corner. */
function kept(was: Mesh, now: Mesh, touched: (p: number[]) => boolean) {
  const all = (m: Mesh) => {
    const out = new Set<string>();
    for (let t = 0; t < m.indices.length; t += 3) {
      const c = [0, 1, 2].map((k) => [...m.positions.subarray(m.indices[t + k]! * 3, m.indices[t + k]! * 3 + 3)]);
      const s = c.map(String), k = s.indexOf([...s].sort()[0]!);
      if (!c.some(touched)) out.add([s[k], s[(k + 1) % 3], s[(k + 2) % 3]].join(' '));
    }
    return out;
  };
  const a = all(was), b = all(now);
  assert.ok(a.size > 0, 'there is something to compare');
  assert.deepEqual([...a].filter((t) => !b.has(t)), []);
}
const inner = (x: number, y: number) => rayCaster(closed.positions, closed.indices)([x, y, 1], [0, 0, 1]) + 1;
const outer = (x: number, y: number) => 50 - rayCaster(closed.positions, closed.indices)([x, y, 50], [0, 0, -1]);
const wallIn = (x: number, z: number, s = 1) => s * rayCaster(closed.positions, closed.indices)([x, 0, z], [0, s, 0]);
const wallOut = (x: number, z: number, s = 1) => s * (50 - rayCaster(closed.positions, closed.indices)([x, s * 50, z], [0, -s, 0]));

// ------------------------------------------------------------ Posts
const TYPE = POST_TYPES.screw; // 4 mm, a hole of 1.6, 6 deep, a flare of 1.2
const posts = (list: import('../src/geometry/posts.ts').PostSpot[], more = {}) => ({ type: TYPE, base: 2, posts: list, ...more });
const TWO = posts([{ x: -15, y: 0 }, { x: 14, y: 4 }]);

test('posts on a closed and an open wall: one piece with it, from the chassis into the roof, and nothing shows outside', { skip }, async () => {
  for (const m of [closed, open]) {
    const was = meshStats(m), r = await run('posts', TWO, m);
    assert.deepEqual([r.info.made, r.info.warnings, r.info.bodyBottom], [2, [], 0]);
    assert.deepEqual(r.info.stands, [{ made: true, roof: 1 }, { made: true, roof: 1 }]);
    assert.equal(r.stats.parts, was.parts);
    assert.equal(r.stats.openEdges, was.openEdges);
    for (const [x, y] of [[-15, 0], [14, 4]] as const) {
      near(r.ray([x + 1.4, y, -9], [0, 0, 1]) - 9, 2, 1e-3, 'its bottom');
      near(r.ray([x, y, -9], [0, 0, 1]) - 9, 8, 1e-3, 'the end of its hole');
      near(8 - r.ray([x + 8, y + 0.01, 10], [-1, 0, 0]), 2, 0.01, 'its radius');
      // Into the wall all round: from the flare up there is no gap before the outside.
      for (const t of [0, 1, 2, 3, 4, 5]) near(r.ray([x + 2.9 * Math.cos(t), y + 2.9 * Math.sin(t), inner(x + 2.9 * Math.cos(t), y + 2.9 * Math.sin(t)) - 0.2], [0, 0, 1]), outer(x + 2.9 * Math.cos(t), y + 2.9 * Math.sin(t)) - inner(x + 2.9 * Math.cos(t), y + 2.9 * Math.sin(t)) + 0.2, 0.01, 'solid up to the outside');
    }
    sameOutside(m, r.mesh);
  }
});

test('a body turned inside out gets the same posts, and stays inside out', { skip }, async () => {
  const back = Uint32Array.from(closed.indices);
  for (let t = 0; t < back.length; t += 3) [back[t + 1], back[t + 2]] = [back[t + 2]!, back[t + 1]!];
  const a = await run('posts', TWO, closed), b = await run('posts', TWO, { positions: closed.positions, indices: back });
  assert.equal(b.stats.openEdges, 0), assert.equal(b.stats.parts, 1);
  const d = nearestPoint(a.mesh.positions, a.mesh.indices);
  for (let v = 0; v < b.mesh.positions.length; v += 3) assert.ok(d([...b.mesh.positions.subarray(v, v + 3)] as P3)!.d < 1e-3);
});

test('on a single skin the posts are loose pieces that end just under it, and that is said once', { skip }, async () => {
  const r = await run('posts', TWO, skin), was = meshStats(skin);
  assert.equal(r.info.made, 2);
  assert.equal(r.stats.parts, was.parts + 2);
  assert.equal(r.stats.openEdges, was.openEdges, 'each post is closed');
  assert.match(r.says, /^Posts 1 and 2 are loose pieces: the body is a single thin skin there/);
  assert.equal(r.info.warnings.length, 1);
  sameOutside(skin, r.mesh), kept(skin, r.mesh, () => false);
  near(r.ray([-15, 0, -9], [0, 0, 1]) - 9, 8, 1e-3, 'the end of its hole');
  // (Its top, looked at from a little under the skin.)
  const top = outer(-15, 0);
  near(r.ray([-15, 0, top - 0.004], [0, 0, -1]), 0, 0.02, 'its top');
});

test('tape on the inside: that post is left out and named, the others are made; tape on the roof changes nothing', { skip }, async () => {
  for (const m of [closed, open]) {
    const bare = await run('posts', TWO, m), under = await run('posts', TWO, m, [{ at: [-14.5, 0.5, inner(-14.5, 0.5)], r: 1.5 }]);
    assert.equal(under.info.made, 1);
    assert.deepEqual(under.info.stands, [{ made: false, roof: 1, why: 'tape' }, { made: true, roof: 1 }]);
    near(under.ray([-15 + 1.4, 0, -9], [0, 0, 1]), rayCaster(m.positions, m.indices)([-15 + 1.4, 0, -9], [0, 0, 1]), 1e-5, 'nothing there');
    assert.deepEqual(postTroubles(TWO, under.info), ['Post 1: masking tape covers the place where it joins the body, so it is not made.']);
    const roof = await run('posts', TWO, m, [{ at: [-15, 0, outer(-15, 0)], r: 4 }]);
    assert.deepEqual(roof.info, bare.info);
    assert.deepEqual([...roof.mesh.positions], [...bare.mesh.positions]), assert.deepEqual([...roof.mesh.indices], [...bare.mesh.indices]);
  }
});

test('tape that only touches the flare takes that bit of the flare off, and what is under it stays', { skip }, async () => {
  const at: P3 = [-15 + 3.5, 0, inner(-11.5, 0)], r = await run('posts', TWO, closed, [{ at, r: 1.2 }]);
  assert.equal(r.info.made, 2), assert.equal(r.stats.parts, 1), assert.equal(r.stats.openEdges, 0);
  const d = nearestPoint(r.mesh.positions, r.mesh.indices);
  for (const [dx, dy] of [[-1.1, 0], [0, 0], [-0.6, 0.9], [-0.6, -0.9], [1, 0]] as const) near(d([at[0] + dx, dy, inner(at[0] + dx, dy)])!.d, 0, 1e-3, 'under the tape');
  const flare = await run('posts', TWO, closed);
  assert.ok(nearestPoint(flare.mesh.positions, flare.mesh.indices)([at[0] - 0.8, 0, inner(at[0] - 0.8, 0)])!.d > 0.1, 'without tape the flare is there');
});

test('a post close to a side wall or the nose stays inside, and holds on to it', { skip }, async () => {
  for (const m of [closed, open])
    for (const [x, y] of [[0, 11], [0, -11.2], [-28, 3], [27.5, -9]] as const) {
      const r = await run('posts', posts([{ x, y }]), m);
      assert.equal(r.info.made, 1, r.says), assert.equal(r.stats.parts, meshStats(m).parts), assert.equal(r.stats.openEdges, meshStats(m).openEdges);
      sameOutside(m, r.mesh);
    }
});

test('tape on the post itself is not on the body, and does nothing', { skip }, async () => {
  const one = posts([{ x: 0, y: 0 }]), bare = await run('posts', one, closed);
  for (const [z, r] of [[13, 2.8], [11, 4], [6, 2.8]] as const) {
    const got = await run('posts', one, closed, [{ at: [2, 0, z], r }, { at: [-2, 0, z], r }]);
    assert.deepEqual(got.info, bare.info);
    assert.deepEqual([...got.mesh.positions], [...bare.mesh.positions]), assert.deepEqual([...got.mesh.indices], [...bare.mesh.indices]);
  }
});

test('tape on the inside of the side wall: a post beside it is made and keeps clear of it', { skip }, async () => {
  for (const [y, z] of [[11, 4.5], [10.5, 2.5], [-11, 6]] as const) {
    const s = Math.sign(y), r = 1.5, t = await run('posts', { ...posts([{ x: 0, y }]), base: 1 }, closed, [{ at: [0, wallIn(0, z, s), z], r }]);
    assert.equal(t.info.made, 1, t.says), assert.deepEqual([t.stats.parts, t.stats.openEdges], [1, 0]);
    const d = nearestPoint(t.mesh.positions, t.mesh.indices);
    for (const [a, b] of [[0, 0], [1.2, 0], [-1.2, 0], [0, 1.2], [0, -1.2], [0.8, 0.8], [-0.8, -0.8]] as const) near(d([a, wallIn(a, z + b, s), z + b])!.d, 0, 1e-3, `under the tape at ${a}, ${z + b}`);
    // (Without the tape it holds on to the wall there.)
    if (Math.abs(y) === 11) { const bare = await run('posts', { ...posts([{ x: 0, y }]), base: 1 }, closed); assert.ok(nearestPoint(bare.mesh.positions, bare.mesh.indices)([0, wallIn(0, z, s), z])!.d > 0.1); }
  }
  // So much of it taped that only a thin rest of the post would be left: then it is left out by name.
  const thin = await run('posts', posts([{ x: 0, y: 11 }]), closed, [{ at: [0, wallIn(0, 14, 1), 14], r: 3 }]);
  assert.deepEqual(thin.info.stands.map((s) => [s.made, s.why]), [[false, 'tape']]);
});

test('on a short post the flare and the ribs hang no lower than the post', { skip }, async () => {
  for (const up of [0.5, 1, 2]) {
    const base = inner(0, 0) - up, r = await run('posts', { ...posts([{ x: 0, y: 0 }], { gussets: 4 }), base }, closed);
    assert.equal(r.info.made, 1);
    for (let a = 0; a < 24; a++) for (let q = 0.9; q < 7; q += 0.3) {
      const x = q * Math.cos((a * Math.PI) / 12), y = q * Math.sin((a * Math.PI) / 12), z = r.ray([x, y, 1], [0, 0, 1]) + 1;
      assert.ok(z > Math.min(base, inner(x, y)) - 1e-3, `at ${x}, ${y} it hangs down to ${z}, and the post stands on ${base}`);
    }
  }
});

test('the hole of a post does not go on into what lies just under the post', { skip }, async () => {
  // Over the lower rim of the wall, and over a floor.
  const rim = await run('posts', posts([{ x: 28.3, y: 7 }], { base: 0.5, gussets: 4 }), open);
  assert.deepEqual([rim.info.made, rim.stats.openEdges, rim.stats.parts], [1, meshStats(open).openEdges, meshStats(open).parts]);
  sameOutside(open, rim.mesh);
  const [o, i, f] = await hulls(car(0, 0), car(1.2, -5), block([-20, -13, 1.2], [20, 13, 2]));
  const floored = await meshOf(await client.union([await client.subtract(o!, [i!]), f!])), r = await run('posts', posts([{ x: 0, y: 0 }], { base: 2.4 }), floored);
  assert.equal(r.info.made, 1);
  near(r.ray([0, 0, 2.3], [0, 0, -1]), 0.3, 1e-3, 'the floor is whole');
  near(r.ray([0, 0, 2.3], [0, 0, 1]), 6.1, 1e-3, 'and the hole is open from the bottom of the post');
});

test('what the body itself has to say is told on a thin skin too', { skip }, async () => {
  const turned = { positions: skin.positions, indices: Uint32Array.from(skin.indices) };
  [turned.indices[1], turned.indices[2]] = [turned.indices[2]!, turned.indices[1]!];
  for (const [type, p] of [['posts', posts([{ x: 0, y: 0 }])], ['mounts', { tabs: [{ kind: 'screw', x: 5, side: 1 }], base: 5 }]] as const) {
    const r = await run(type, p, turned);
    assert.equal(r.info.warnings.length, 2, r.says);
    assert.match(r.says, /loose piece: the body is a single thin skin there.* \| 1 triangle faces the wrong way/);
  }
});

test('a wall thinner than the distance kept from the outside still holds its post', { skip }, async () => {
  const thin = await walled(0.3), r = await run('posts', TWO, thin);
  assert.equal(r.info.made, 2), assert.equal(r.stats.parts, 1), assert.equal(r.stats.openEdges, 0);
  sameOutside(thin, r.mesh);
});

test('partly in a window: how much of it has a roof is told, and it is no higher than the edge of the window', { skip }, async () => {
  const windowed = await walled(1.2, block([-10, -6, 12], [0, 6, 40])), r = await run('posts', posts([{ x: 1, y: 0 }, { x: -5, y: 0 }]), windowed);
  assert.deepEqual(r.info.stands.map((s) => s.made), [true, false]);
  assert.ok(r.info.stands[0]!.roof > 0.4 && r.info.stands[0]!.roof < 0.9, String(r.info.stands[0]!.roof));
  assert.equal(r.info.stands[1]!.roof, 0), assert.match(r.says, /^No body above this post \(at -5\.0, 0\.0\)$/);
  assert.equal(r.stats.parts, 1), assert.equal(r.stats.openEdges, 0);
  for (const y of [-1, 0, 1]) { const z = 50 - r.ray([-0.6, y, 50], [0, 0, -1]); assert.ok(z < outer(0, y) - 0.3 && z > inner(0, y), `its top in the window is at ${z}`); }
});

test('fixed length, gussets and a socket', { skip }, async () => {
  const long = await run('posts', posts([{ x: 0, y: 0 }], { length: 22 }), closed), top = outer(0, 0) - 0.48 * (outer(0, 0) - inner(0, 0)) / 1.2;
  near(long.ray([1.4, 0, -30], [0, 0, 1]) - 30, top - 22, 0.06, 'it hangs down from the roof');
  near(20 - long.ray([20, 0.01, 2], [-1, 0, 0]), 1.85, 0.01, 'the cut mark at the chassis');
  assert.equal(long.info.bodyBottom, 0, 'the bottom of the body, not of the post');
  const ribs = await run('posts', posts([{ x: 0, y: 0 }], { gussets: 4, type: { ...POST_TYPES.socket } }), open);
  assert.equal(ribs.stats.parts, meshStats(open).parts), assert.equal(ribs.info.made, 1);
  near(9 - ribs.ray([9, 0.01, inner(0, 0) - 1.5], [-1, 0, 0]), 2.3 + 4.6, 0.01, 'a rib as long as the post is wide');
  near(ribs.ray([0, 0, -9], [0, 0, 1]) - 9, outer(0, 0) - 0.4 * (outer(0, 0) - inner(0, 0)) - 0.8, 0.05, 'the socket goes up to 0.8 mm under the top');
  sameOutside(open, ribs.mesh);
});

test('what stops a post is said in plain words', { skip }, async () => {
  const [lump] = await hulls(car(0, 0)), solid = await meshOf(lump!), one = posts([{ x: 0, y: 0 }]);
  const r = await run('posts', one, solid);
  assert.deepEqual(r.info.stands, [{ made: false, roof: 1, why: 'solid' }]);
  assert.deepEqual(postTroubles(one, r.info), ["Post 1: its bottom is inside the body's own material, so it is not made. Move it, or hollow the body first."]);
  kept(solid, r.mesh, () => false);
  await assert.rejects(client.step('posts', { type: { ...TYPE, hole: 5 }, posts: [] }, [], closed), /A post needs a hole smaller than the post/);
  await assert.rejects(client.step('posts', { ...TWO, posts: [{ x: 0, y: 0 }, { y: 3 }] }, [], closed), /Post 2 has no place on the car\. Remove it and place it again/);
  const torn = { positions: Float32Array.from(closed.positions), indices: closed.indices };
  torn.positions[4] = NaN;
  await assert.rejects(client.step('posts', one, [], torn), /The body is damaged/);
});

test('a post or a tab where a tyre turns is told', { skip }, async () => {
  const tyres = [{ name: 'front right tyre', x: -15, y: 9, z: 5, r: 5, width: 4 }];
  const r = await run('posts', posts([{ x: -15, y: 8 }, { x: -15, y: 0 }, { x: 0, y: 8 }], { tyres }), closed);
  assert.deepEqual(r.info.warnings, ['Stands where the front right tyre turns. Move it (at -15.0, 8.0)']);
  const t = await run('mounts', { tabs: [{ kind: 'screw', x: -15, side: 1 }, { kind: 'screw', x: 5, side: 1 }], base: 5, tyres }, closed);
  assert.deepEqual(t.info.warnings, ['Screw tab 1: it stands where the front right tyre turns. Move it.']);
});

// ------------------------------------------------------------ Tabs
const both = (kind: string, x: number) => [1, -1].map((side) => ({ kind, x, side }));
const GAP = { edge: 9, catchZ: 5, ground: 0 };

test('screw tabs: at their height, the hole open and in its place, the ribs as high as set, one piece with the wall', { skip }, async () => {
  const s = TAB_DEFAULTS.screw;
  for (const m of [closed, open]) {
    const was = meshStats(m), r = await run('mounts', { tabs: both('screw', 5), base: 5 }, m);
    assert.deepEqual([r.info.made, r.info.warnings, r.info.bodyBottom], [2, [], 0]);
    assert.equal(r.stats.parts, was.parts), assert.equal(r.stats.openEdges, was.openEdges);
    sameOutside(m, r.mesh);
    for (const side of [1, -1]) {
      const wall = Math.abs(wallIn(5, 5 + s.thick / 2, side)), hole = wall - s.reach / 2;
      near(r.ray([5, side * (hole + 1.4), -9], [0, 0, 1]) - 9, 5, 1e-3, 'its bottom');
      for (const [dx, dy] of [[0, 0], [0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]] as const) assert.ok(r.ray([5 + dx, side * (hole + dy), -9], [0, 0, 1]) - 9 > 5 + s.thick + 1, 'its hole is open');
      assert.ok(r.ray([5 + 0.95, side * hole, -9], [0, 0, 1]) - 9 < 5.01, 'and as wide as it is set');
      near(Math.abs(side * r.ray([5, 0, 5.8], [0, side, 0])), wall - s.reach, 0.05, 'it reaches in');
      const y = Math.abs(wallIn(5 + 2.5, 5 + s.thick + s.rib - 0.05, side)) - 0.1;
      near(50 - r.ray([5 + 2.5, side * y, 9.8], [0, 0, -1]) - (50 - 9.8), 5 + s.thick + s.rib, 0.15, 'the rib at the wall');
    }
  }
});

test('clips and AFX mounts: the hook and the slot have the sizes they are set to', { skip }, async () => {
  const k = TAB_DEFAULTS.clip, a = TAB_DEFAULTS.afx;
  for (const m of [closed, open]) {
    const was = meshStats(m), clip = await run('mounts', { tabs: both('clip', -8), ...GAP }, m), afx = await run('mounts', { tabs: both('afx', 8), ...GAP }, m);
    for (const r of [clip, afx]) {
      assert.deepEqual([r.info.made, r.info.warnings], [2, []]);
      assert.equal(r.stats.parts, was.parts), assert.equal(r.stats.openEdges, was.openEdges);
      sameOutside(m, r.mesh);
    }
    for (const side of [1, -1]) {
      near(clip.ray([-8, 0, 7], [0, side, 0]), 9 + k.gap, 1e-3, 'the face of the clip');
      near(clip.ray([-8, 0, 5 - 0.01], [0, side, 0]), 9 + k.gap - k.hook, 0.01, 'the hook under the edge');
      near(clip.ray([-8, side * (9.15 - 0.4), 8], [0, 0, -1]), 3, 1e-3, 'its flat top');
      near(afx.ray([8, 0, 6], [0, side, 0]), 9 + a.gap, 1e-3, 'the back of the slot');
      near(afx.ray([8 + a.width / 2 + a.gap + 0.5, 0, 6], [0, side, 0]), 9 - a.engage, 1e-3, 'the slot is closed at its end');
      const y = side * (9 - 0.5), low = afx.ray([8, y, 6], [0, 0, -1]), high = afx.ray([8, y, 6], [0, 0, 1]);
      near(6 - low, 5 - a.gap / 2, 1e-3, 'the bottom of the slot'), near(6 + high, 5 + a.thick + a.gap / 2, 1e-3, 'the top of the slot');
    }
  }
});

test('a tab near the nose or the tail stays inside the car, and is left out when too little of it fits', { skip }, async () => {
  const near1 = (kind: string, x: number) => ({ tabs: both(kind, x), base: 5, edge: 9, catchZ: 5, ground: 0 });
  for (const [kind, at] of [['screw', 28.6], ['clip', 28.5], ['afx', 28]] as const)
    for (const x of [at, -at]) {
      const r = await run('mounts', near1(kind, x), closed);
      assert.deepEqual(r.info.stands.map((s) => [s.made, s.why]), [[false, 'room'], [false, 'room']]);
      assert.match(r.says, /only a part of it would fit inside the body here, so it is not made\. Move it\./);
      kept(closed, r.mesh, () => false);
    }
  for (const [kind, x] of [['screw', 28], ['screw', -28], ['clip', 27.5], ['afx', -26.5]] as const)
    for (const m of [closed, open, skin]) {
      const r = await run('mounts', near1(kind, x), m), was = meshStats(m);
      assert.equal(r.info.made, 2, r.says);
      assert.deepEqual([r.stats.parts, r.stats.openEdges], [was.parts + (m === skin ? 2 : 0), was.openEdges]);
      sameOutside(m, r.mesh);
    }
});

test('a tab high under the roof: nothing of it comes out above', { skip }, async () => {
  for (const m of [closed, skin])
    for (const [kind, z] of [['screw', 13], ['screw', 14], ['clip', 11], ['afx', 11]] as const) {
      const r = await run('mounts', { tabs: both(kind, 20), base: z, edge: 6, catchZ: z, ground: 0 }, m);
      if (kind === 'screw') assert.equal(r.info.made, 2, r.says);
      sameOutside(m, r.mesh);
      // (Closer, along the slope of the roof over the wall.)
      const a = rayCaster(m.positions, m.indices);
      for (let x = 15; x < 25; x += 0.23) for (let y = 7; y < 14; y += 0.09) for (const s of [1, -1]) { const p = a([x, s * y, 50], [0, 0, -1]), q = r.ray([x, s * y, 50], [0, 0, -1]); if (Number.isFinite(p)) assert.ok(Math.abs(p - q) < 1e-4, `${kind} at ${x}, ${s * y}: ${p - q} above the roof`); }
    }
});

test('tape where the ribs of a screw tab stand: they keep clear of it, and the tab is made', { skip }, async () => {
  const one = { tabs: [{ kind: 'screw', x: 5, side: 1 }], base: 5 }, bare = await run('mounts', one, closed);
  for (const z of [8.5, 9]) {
    const t = await run('mounts', one, closed, [{ at: [2.6, wallIn(2.6, z), z], r: 0.8 }]);
    assert.equal(t.info.made, 1), assert.equal(t.stats.parts, 1), assert.equal(t.stats.openEdges, 0);
    const d = nearestPoint(t.mesh.positions, t.mesh.indices);
    for (const [a, b] of [[0, 0], [0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6]] as const) near(d([2.6 + a, wallIn(2.6 + a, z + b), z + b])!.d, 0, 1e-3, 'under the tape');
    assert.ok(nearestPoint(bare.mesh.positions, bare.mesh.indices)([2.6, wallIn(2.6, z), z])!.d > 0.1, 'without tape the rib is there');
  }
  // On the tab's own free end it lies in the air.
  const air = await run('mounts', one, closed, [{ at: [5, wallIn(5, 5.8) - 3, 6.6], r: 2.8 }]);
  assert.deepEqual([...air.mesh.positions], [...bare.mesh.positions]);
});

test('on a single skin tabs are loose pieces just inside it', { skip }, async () => {
  const r = await run('mounts', { tabs: [...both('screw', 5), { kind: 'clip', x: -8, side: 1 }], base: 5, ...GAP }, skin), was = meshStats(skin);
  assert.equal(r.info.made, 3), assert.equal(r.stats.parts, was.parts + 3), assert.equal(r.stats.openEdges, was.openEdges);
  assert.deepEqual(r.info.warnings.length, 1), assert.match(r.says, /^Tabs 1, 2 and 3 are loose pieces: the body is a single thin skin there/);
  sameOutside(skin, r.mesh), kept(skin, r.mesh, () => false);
});

test('a post that stands in the way does not carry the tab, and one bad look does not move it', { skip }, async () => {
  // A post between the centre line and the wall, and a slit through the wall beside the tab's middle.
  const slit = await walled(1.2, block([4.2, 5, 5], [4.8, 20, 6])), p = await run('posts', posts([{ x: 5, y: 2 }]), slit), hole = Math.abs(wallIn(5, 5.8)) - 3;
  const r = await run('mounts', { tabs: [{ kind: 'screw', x: 5, side: 1 }], base: 5 }, p.mesh);
  assert.equal(r.info.made, 1), assert.equal(r.stats.parts, 1), assert.equal(r.stats.openEdges, 0);
  assert.ok(r.ray([5, hole, -9], [0, 0, 1]) - 9 > 7, 'the hole is where it is without the post');
  near(r.ray([5, hole + 1.4, -9], [0, 0, 1]) - 9, 5, 1e-3, 'and the tab round it');
});

test('tape and what stops a tab: it is named by its kind and number, as in the list', { skip }, async () => {
  const two = { tabs: both('screw', 5), base: 5 }, bare = await run('mounts', two, closed);
  const inside = await run('mounts', two, closed, [{ at: [5, wallIn(5, 5.8, -1), 5.8], r: 2.5 }]);
  assert.deepEqual(inside.info.stands, [{ made: true, wall: 1 }, { made: false, wall: 1, why: 'tape' }]);
  assert.equal(inside.says, 'Screw tab 2: masking tape covers the place where it joins the wall, so it is not made.');
  const outside = await run('mounts', two, closed, [{ at: [5, wallOut(5, 5.8), 5.8], r: 4 }]);
  assert.deepEqual([...outside.mesh.positions], [...bare.mesh.positions]);
  const says = async (p: object, m = closed) => (await run('mounts', p, m)).says;
  assert.equal(await says({ tabs: [{ kind: 'screw', x: 60, side: 1 }], base: 5 }), 'Screw tab 1: there is no side wall next to it, so it is not made. Move it.');
  assert.equal(await says({ tabs: [{ kind: 'clip', x: 0, side: 1 }], ...GAP, edge: 11.5 }), 'Clip tab 1: the body is too close to the chassis edge here for a clip, so it is not made.');
  assert.equal(await says({ tabs: [{ kind: 'afx', x: 0, side: -1 }], ...GAP, edge: 12 }), 'AFX mount 1: the body is too close to the chassis tab here for an AFX mount, so it is not made.');
  assert.equal(await says({ tabs: [{ kind: 'clip', x: 0, side: 1 }], ...GAP, ground: 4 }), 'Clip tab 1: it reaches the track.');
  const [lump] = await hulls(car(0, 0));
  assert.equal(await says(two, await meshOf(lump!)), 'Screw tab 1: the body is solid here, so there is no room for it. Hollow the body first. | Screw tab 2: the body is solid here, so there is no room for it. Hollow the body first.');
  await assert.rejects(client.step('mounts', { tabs: [{ kind: 'screw', x: 0, side: 1 }] }, [], closed), /Set the height of the screw tabs/);
  await assert.rejects(client.step('mounts', { tabs: [{ kind: 'clip', x: 0, side: 1 }] }, [], closed), /Set where the chassis edge is/);
  await assert.rejects(client.step('mounts', { tabs: [{ kind: 'glue', x: 0, side: 1 }], base: 5 }, [], closed), /Tab 1 is of an unknown kind\. Remove it and place it again/);
});

test('no posts and no tabs: the body as it was', { skip }, async () => {
  for (const [type, p] of [['posts', posts([])], ['mounts', { tabs: [] }]] as const) {
    const r = await run(type, p, closed);
    assert.deepEqual([r.info.made, r.info.warnings, r.info.stands], [0, [], []]);
    assert.deepEqual([...r.mesh.indices], [...closed.indices]);
  }
});
