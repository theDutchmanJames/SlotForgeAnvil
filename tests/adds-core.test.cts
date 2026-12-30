'use strict';
// What the engine adds to a body (engine/src/adds.cpp) on made-up bodies: Add or cut a shape, Tube, Add a part,
// Raise or sink an area and Interior. Each on a closed wall, on the same wall with its lower rim open, on a single
// skin and with masking tape. What must hold everywhere: the work is where it was asked for and joined, no open
// edges come, what it did not reach keeps its very triangles, and what is under the tape stays.
// (engine-core.test.cts tries every step; here these are measured closer.)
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
/** The car: a wall 1.2 mm thick, open underneath, its roof lower at the tail and its sides leaning in; the same with its lower rim open; its outside alone; the same shape all solid. */
let closed: Mesh, open: Mesh, skin: Mesh, full: Mesh;

const flat = (list: readonly P3[][]) => [Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0)))] as const;
const block = (a: P3, b: P3): P3[] => [a[0], b[0]].flatMap((x) => [a[1], b[1]].flatMap((y) => [a[2], b[2]].map((z): P3 => [x, y, z])));
/** The car's shape `t` mm further in, carried on down to `low`. The roof goes from 16 at the nose to 9 at the tail, and the sides lean in. */
const car = (t: number, low: number): P3[] => [-30 + t, 30 - t].flatMap((x) => [-1, 1].flatMap((s): P3[] => [[x, s * (12 - t), low], [x, s * (12 - t), 2], [x, s * (9 - t), 12.5 - x * 0.1167 - t * 1.05]]));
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
const boxOf = async (a: P3, b: P3) => meshOf((await hulls(block(a, b)))[0]!);
before(async () => {
  if (!built) return;
  proc = new EngineProcess({ onData: (b) => client.receive(b), onExit: (why) => client.closed(why) });
  client = new EngineClient({ send: (b) => proc!.send(b) });
  await client.hello();
  const [outer, inner] = await hulls(car(0, 0), car(1.2, -5));
  closed = await meshOf(await client.subtract(outer!, [inner!])), full = await meshOf(outer!);
  open = without(closed, 0), skin = without(full, 0);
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
/** Said of every single skin. */
const SKIN = 'The body is one surface with an open side, so it is cut as a thin skin.';
const run = async (type: string, params: object, m: Mesh, tape: Tape = []) => {
  const r = await client.step(type, params, tape, m), info = (r.info ?? {}) as Info;
  assert.ok(!info.fallback, `${type} is done by the engine`);
  return { mesh: { positions: r.positions, indices: r.indices } as Mesh, info, says: (info.warnings ?? []).filter((w) => w !== SKIN).join(' ') };
};
const near = (a: number, b: number, give: number, what: string) => assert.ok(Math.abs(a - b) <= give, `${what}: ${a}, and it should be ${b}`);
const look = (m: Mesh) => {
  const ray = rayCaster(m.positions, m.indices);
  return {
    /** The outside from above, from the right, and the underside of the roof from below. */
    top: (x: number, y: number) => 60 - ray([x, y, 60], [0, 0, -1]), side: (x: number, z: number) => 60 - ray([x, 60, z], [0, -1, 0]), low: (x: number, y: number) => ray([x, y, -20], [0, 0, 1]) - 20, ray,
  };
};
/** The roof's height, and the tilt that makes a shape stand square on it. */
const roof = (x: number, y = 0): P3 => [x, y, 12.5 - x * 0.1167];
const TILT = [0, (Math.atan(0.1167) * 180) / Math.PI, 0];
/** Every body of the car, with the open edges and the parts it may have afterwards. */
const all = () => [['closed', closed], ['open', open], ['skin', skin]] as const;
/** No edges with more than two triangles, none open that was not, and in as many parts. */
const sound = (was: Mesh, now: Mesh, what: string, more = 0) => {
  const a = meshStats(was), b = meshStats(now);
  assert.equal(b.faultyEdges, 0, `${what}: edges with more than two triangles`);
  assert.equal(b.openEdges, a.openEdges, `${what}: open edges`);
  assert.equal(b.parts, a.parts + more, `${what}: parts`);
};

// ------------------------------------------------------------ Add or cut a shape
const SCOOP = { kind: 'rbox', mode: 'add', at: roof(-15), turn: TILT, size: [8, 6, 2], radius: 1, seat: 'surface' };
test('a shape sits on the wall, joined on every body, and never comes through behind it', { skip }, async () => {
  for (const [name, m] of all()) for (const fillet of [0, 0.5]) {
    const r = await run('addshape', { ...SCOOP, fillet }, m), l = look(r.mesh);
    sound(m, r.mesh, name), assert.equal(r.says, '');
    near(l.top(-15, 0.1), roof(-15)[2] + 2 / Math.cos(Math.atan(0.1167)), 0.02, `${name}, its top`);
    if (m !== skin) near(l.low(-15, 0.1), look(m).low(-15, 0.1), 0.001, `${name}, the inside of the roof`);
    kept(m, r.mesh, (p) => p[2] < 3);
  }
});
test('a shape on a bend is drawn out down to the body, only as far as the gap is small', { skip }, async () => {
  // Level on the sloping roof: high above it at the tail, in it at the nose.
  const r = await run('addshape', { ...SCOOP, turn: [0, 0, 0], size: [10, 6, 2], fillet: 0 }, closed), l = look(r.mesh);
  sound(closed, r.mesh, 'level');
  near(l.ray([-11.5, 20, roof(-11.5)[2] + 0.1], [0, -1, 0]), 17, 0.01, 'the gap under its rear is filled');
  // Half over the car's side: what hangs beside it has nothing under it and stays as it is.
  const over = await run('addshape', { ...SCOOP, at: roof(-15, 8.9), size: [8, 6, 2], fillet: 0 }, closed);
  sound(closed, over.mesh, 'over the edge');
  assert.ok(look(over.mesh).ray([-15, 11.7, 8], [0, 0, 1]) > 5.9, 'nothing drawn out beside the car');
});
test('a round goes round the foot, and leaves a line beside it open', { skip }, async () => {
  // A plate with a slot 0.4 mm wide, just beside where the round ends: the ball that makes the round would not go into it.
  const [plate, slot] = await hulls(block([-15, -15, 0], [15, 15, 4]), block([-12, 4, 3.2], [12, 4.4, 9])), m = await meshOf(await client.subtract(plate!, [slot!]));
  const p = { kind: 'box', mode: 'add', at: [0, 0, 4], size: [8, 6, 3], seat: 'surface' };
  const bare = await run('addshape', p, m), r = await run('addshape', { ...p, fillet: 0.8 }, m), l = look(r.mesh);
  sound(m, r.mesh, 'round');
  near(l.top(0, 4.2), 3.2, 0.001, 'the bottom of the slot');
  near(l.top(4.8 - 0.8 * Math.SQRT1_2, 0.1), 4.8 - 0.8 * Math.SQRT1_2, 0.03, 'the middle of the round');
  near(l.top(5.5, 0.1), 4, 1e-6, 'the plate beside it, without a film');
  near(volume(r.mesh) - volume(bare.mesh), 0.8 ** 2 * (1 - Math.PI / 4) * 23, 0.6, 'what the round adds');
});
test('a cut goes through a wall with clean sides, and leaves an edge in a skin', { skip }, async () => {
  const p = { kind: 'round', mode: 'cut', at: [-15, 0, roof(-15)[2]], size: [5, 5, 8] };
  for (const [name, m] of all()) {
    const r = await run('addshape', p, m), l = look(r.mesh);
    assert.equal(l.top(-15, 0.1) < 0.01 || !Number.isFinite(l.top(-15, 0.1)), true, `${name}: free through the roof`);
    near(nearestPoint(r.mesh.positions, r.mesh.indices)([-12.5, 0, roof(-12.5)[2]])!.d, 0, 0.02, `${name}, the edge of the hole`);
    if (m === skin) assert.ok(meshStats(r.mesh).openEdges > meshStats(m).openEdges);
    // (Of an open wall the inside and the outside hang together now.)
    else sound(m, r.mesh, name, m === open ? -1 : 0);
    kept(m, r.mesh, (q) => q[2] < 3);
  }
});
test('a pocket is as deep as asked, with a layer of wall behind it, also at the edge of the car', { skip }, async () => {
  const p = { kind: 'box', mode: 'cut', at: roof(-15), turn: TILT, size: [6, 5, 6], cut: 'pocket', depth: 1, minWall: 0.5 };
  for (const [name, m] of all()) {
    const r = await run('addshape', p, m), l = look(r.mesh), slope = Math.cos(Math.atan(0.1167));
    sound(m, r.mesh, name);
    near(look(m).top(-15, 0.1) - l.top(-15, 0.1), 1 / slope, 0.02, `${name}, its depth`);
    if (m !== skin) near(l.top(-15, 0.1) - l.low(-15, 0.1), 0.5 / slope, 0.02, `${name}, the wall behind it`), assert.match(r.says, /too thin for the pocket/);
  }
  // Nothing of the layer shows beside the car, and no loose cup is left.
  const edge = await run('addshape', { ...p, at: roof(-15, 7.5) }, closed);
  sound(closed, edge.mesh, 'at the edge');
  for (const z of [11, 12, 13]) { const [a, b] = [look(edge.mesh).side(-15, z), look(closed).side(-15, z)]; assert.ok(a <= b + 0.001, `nothing sticks out at ${z}: ${a - b}`); };
  // A wall that is thick enough gets nothing.
  assert.equal((await run('addshape', p, full)).says, '');
});
test('a pair lies on both sides alike, a duct runs from nothing to its depth', { skip }, async () => {
  const r = await run('addshape', { kind: 'box', mode: 'add', at: [0, look(open).side(0, 4.667), 4.667], turn: [-74.05, 0, 0], size: [6, 3, 1.5], seat: 'surface', pair: true }, open), l = look(r.mesh);
  sound(open, r.mesh, 'pair');
  near(l.side(0, 4.6), 60 - l.ray([0, -60, 4.6], [0, 1, 0]), 0.002, 'left and right'), near(l.side(0, 4.6) - look(open).side(0, 4.6), 1.5 / Math.cos(Math.atan(3 / 10.5)), 0.06, 'how far it stands out');
  const d = await run('addshape', { kind: 'naca', mode: 'cut', at: roof(0), turn: TILT, size: [12, 6, 2], cut: 'pocket', depth: 3, minWall: 0.5 }, full), k = look(d.mesh), was = look(full);
  sound(full, d.mesh, 'duct');
  near(Math.max(...[5.3, 5.4, 5.5, 5.6].map((x) => was.top(x, 0.1) - k.top(x, 0.1))), 3, 0.1, 'at its mouth, as deep as asked'), near(was.top(-3.2, 0.1) - k.top(-3.2, 0.1), 0, 0.001, 'at its front, where its floor is not down yet');
});
test('a pocket is as deep as asked, whatever the height of the shape, and the layer lies only where it cuts', { skip }, async () => {
  const plate = await boxOf([-20, -20, 0], [20, 20, 6]);
  for (const [height, depth] of [[2, 0.5], [2, 1.5], [1, 0.8], [4, 3]] as const) near(6 - look((await run('addshape', { kind: 'box', mode: 'cut', at: [0, 0, 6], size: [8, 6, height], cut: 'pocket', depth, minWall: 0.5 }, plate)).mesh).top(0.1, 0.1), depth, 0.001, `${height} high, ${depth} deep`);
  const [out, room] = await hulls(block([-20, -20, 0], [20, 20, 6]), block([-19, -19, -1], [19, 19, 4.8])), m = await meshOf(await client.subtract(out!, [room!]));
  const d = await run('addshape', { kind: 'naca', mode: 'cut', at: [0, 0, 6], size: [12, 7, 2], cut: 'pocket', depth: 1, minWall: 0.5 }, m), l = look(d.mesh);
  sound(m, d.mesh, 'duct');
  for (const x of [-5.5, -2, 1, 3]) near(l.low(x, 0.02), 4.8, 0.001, `nothing behind the shallow part at ${x}`);
  near(l.top(5.8, 0.02) - l.low(5.8, 0.02), 0.5, 0.02, 'the wall behind its mouth'), assert.ok(volume(d.mesh) < volume(m), 'a cut takes away');
});
test('a round is no bigger than the piece can carry, and the user is told', { skip }, async () => {
  const p = { ...SCOOP, size: [8, 6, 2] }, t = Date.now(), big = await run('addshape', { ...p, fillet: 50 }, closed);
  assert.match(big.says, /The round is 2\.0 mm and not 50\.0 mm/), sound(closed, big.mesh, 'big round'), assert.ok(Date.now() - t < 30000, 'and it does not take minutes');
  assert.equal((await run('addshape', { ...p, fillet: 1.5 }, closed)).says, '');
});

// ------------------------------------------------------------ Tube
test('a tube goes on until its ends stand in the wall all round, and keeps its thickness at a corner', { skip }, async () => {
  const p = { view: 'side', points: [[-20, 17], [-20, 20], [10, 20], [10, 17]], depth: 0, diameter: 2, mode: 'add', reach: true };
  for (const [name, m] of all()) {
    const r = await run('tube', p, m), l = look(r.mesh), d = nearestPoint(r.mesh.positions, r.mesh.indices);
    sound(m, r.mesh, name), assert.equal(r.says, '');
    // Just above the roof all of the tube is there, also at the far side of the slope.
    for (const x of [9.02, 10.98]) near(d([x, 0, roof(x)[2] + 0.02])!.d, 0, 0.05, `${name}, its foot at ${x}`);
    if (m !== skin) near(l.low(10, 0.1), look(m).low(10, 0.1), 0.001, `${name}, the inside of the roof`);
    near(d([9 - 0.0, 0, 19])!.d, 0, 0.03, `${name}, the inner side of the corner`), near(d([10 + Math.SQRT1_2, 0, 20 + Math.SQRT1_2])!.d, 0, 0.03, `${name}, the outer side`);
    kept(m, r.mesh, (q) => q[2] < 3);
  }
});
test('a tube is smooth, round at its ends, a pair, or a channel', { skip }, async () => {
  const plate = await boxOf([-20, -20, 0], [20, 20, 6]), flat = { view: 'top', points: [[-10, 5], [0, 8], [10, 5]], depth: 6, diameter: 2 };
  const r = await run('tube', { ...flat, mode: 'add', smooth: true, round: true, pair: true }, plate), l = look(r.mesh);
  sound(plate, r.mesh, 'pair');
  near(l.top(0.01, 8), 7, 0.012, 'over its line'), near(l.top(0.01, -8), 7, 0.012, 'over the line on the other side'), near(l.top(10.6, 4.75), 6.75, 0.08, 'its round end');
  const c = await run('tube', { ...flat, mode: 'cut' }, plate);
  sound(plate, c.mesh, 'channel'), near(look(c.mesh).top(0.01, 8), 5, 0.012, 'the bottom of the channel');
});

// ------------------------------------------------------------ Add a part
const asMesh = (m: Mesh) => ({ positions: Array.from(m.positions), indices: Array.from(m.indices) });
test('a part is placed, closed when it is open, and joined; its own print leaves the body alone', { skip }, async () => {
  const part = await boxOf([5, 5, 5], [9, 8, 8]), open3 = without(part, 5);
  const p = { part: 'p', name: 'Mirror', place: { x: 0, y: 0, z: 12.7, rz: 90, scale: 2 }, join: true, fill: 1 };
  for (const [name, m] of all()) for (const q of [part, open3]) {
    const r = await run('addpart', { ...p, mesh: asMesh(q) }, m), l = look(r.mesh);
    sound(m, r.mesh, name), assert.equal(r.info.joined, true);
    near(l.top(0.1, 3.9), 18.7, 0.001, `${name}, its top`), near(l.top(2.9, 0.1), 18.7, 0.001, `${name}, turned`), assert.ok(l.top(3.1, 0.1) < 13, `${name}, no wider`);
    if (q === part) assert.equal(r.says, '');
    else assert.match(r.says, /Mirror was open: its openings were closed/);
    if (m !== skin) near(l.low(0, 0.1), look(m).low(0, 0.1), 0.001, `${name}, the inside of the roof`);
  }
  const apart = await run('addpart', { ...p, join: false }, open);
  assert.deepEqual([...apart.mesh.indices], [...open.indices]), assert.equal(apart.info.separate, true);
  await assert.rejects(run('addpart', { ...p, missing: true }, open), /The file of Mirror is missing/);
  await assert.rejects(run('addpart', { ...p, join: false, missing: true }, open), /The file of Mirror is missing/);
  const far = await run('addpart', { ...p, place: { x: 0, y: 0, z: 40 }, mesh: asMesh(part) }, open);
  assert.match(far.says, /Mirror does not reach the body: it stays a piece of its own/), sound(open, far.mesh, 'far', 1);
});
test('a hollow inside a part is nothing loose, and a damaged file is said plainly', { skip }, async () => {
  const [a, b] = await hulls(block([-3, -3, 0], [3, 3, 4]), block([-1, -1, 1], [1, 1, 3])), part = await meshOf(await client.subtract(a!, [b!])), p = { part: 'p', name: 'Wing', place: { x: 0, y: 0, z: 12 }, join: true, fill: 1 };
  const r = await run('addpart', { ...p, mesh: asMesh(part) }, closed);
  assert.equal(r.says, ''), assert.equal(meshStats(r.mesh).openEdges, 0);
  // A pair that meets in the middle, away from the body, is one loose piece: told of both.
  const loose = await run('tube', { view: 'top', points: [[-8, -4], [8, 4]], depth: 5, diameter: 2, mode: 'add', pair: true }, closed);
  sound(closed, loose.mesh, 'loose pair', 1), assert.match(loose.says, /The tube does not reach the body.*The tube on the other side does not reach the body/);
  const broken = asMesh(part);
  await assert.rejects(run('addpart', { ...p, mesh: { ...broken, positions: broken.positions.map((v, i) => (i === 4 ? null : v)) } }, closed), /Wing is damaged\. Load it again/);
});

// ------------------------------------------------------------ Raise or sink
/** A patch of the roof, as the page picks it: triangles that lie on it. */
const patch = (x0: number, x1: number, w: number) => { const [a, b, c, d] = [[x0, -w], [x1, -w], [x1, w], [x0, w]].map(([x, y]) => roof(x!, y!)) as [P3, P3, P3, P3]; return [a, b, c, a, c, d].flat(); };
test('an area goes up or down by an even distance, and a sunk one keeps its wall', { skip }, async () => {
  const slope = Math.cos(Math.atan(0.1167)), area = patch(-20, -10, 5);
  for (const [name, m] of [...all(), ['inside out', { positions: closed.positions, indices: closed.indices.map((_, i, a) => a[i - (i % 3) + [0, 2, 1][i % 3]!]!) }] as const]) for (const by of [0.8, -1]) {
    const r = await run('raise', { area, by, soft: 0 }, m), l = look(r.mesh);
    sound(m, r.mesh, `${name} ${by}`);
    near(l.top(-15, 0.1) - look(m).top(-15, 0.1), by / slope, 0.002, `${name}, by`);
    kept(m, r.mesh, (q) => q[2] < 3);
    if (m === skin) continue;
    if (by > 0) near(l.low(-15, 0.1), look(m).low(-15, 0.1), 0.001, `${name}, the inside of the roof`);
    else near(l.top(-15, 0.1) - l.low(-15, 0.1), 0.5 / slope, 0.02, `${name}, the wall that is left`), assert.match(r.says, /was kept behind the area/);
  }
  await assert.rejects(run('raise', { area: area.map((v, i) => v + (i % 3 === 2 ? 3 : 0)), by: 1, soft: 0 }, closed), /does not lie on the body any more/);
});
/** A flat patch: two triangles over four corners. */
const quad = (a: P3, b: P3, c: P3, d: P3) => [a, b, c, a, c, d].flat();
test('an area on both sides of the car keeps its wall on both, and one picked through the wall moves its outside only', { skip }, async () => {
  const [out, room] = await hulls(block([-20, -10, 0], [20, 10, 12]), block([-18.8, -8.8, -1], [18.8, 8.8, 10.8])), m = await meshOf(await client.subtract(out!, [room!]));
  const at = (y: number, away = 1) => (Math.sign(y) * away > 0 ? quad([-5, y, 3], [-5, y, 8], [5, y, 8], [5, y, 3]) : quad([-5, y, 3], [5, y, 3], [5, y, 8], [-5, y, 8]));
  const wall = (r: Mesh, side: number) => { const ray = rayCaster(r.positions, r.indices); return 60 - ray([0.1, 60 * side, 5.1], [0, -side, 0]) - ray([0.1, 0, 5.1], [0, side, 0]); };
  for (const by of [-0.9, -1.5]) {
    const r = await run('raise', { area: [...at(10), ...at(-10)], by, soft: 0 }, m);
    sound(m, r.mesh, `both sides ${by}`), near(wall(r.mesh, 1), 0.5, 0.01, 'right'), near(wall(r.mesh, -1), 0.5, 0.01, 'left');
    assert.match(r.says, /was kept behind the area/), assert.doesNotMatch(r.says, /open|corner/);
  }
  // Without a layer the truth is told: open, or how thin.
  assert.match((await run('raise', { area: [...at(10), ...at(-10)], by: -1.5, soft: 0, minWall: 0 }, m)).says, /The wall is open now in places/);
  assert.equal((await run('raise', { area: at(10), by: -0.6, soft: 0 }, m)).says, '');
  const through = [...at(10), ...at(8.8, -1), ...at(-10), ...at(-8.8, -1)];
  for (const by of [-0.6, 0.5]) {
    const r = await run('raise', { area: through, by, soft: 0 }, m);
    sound(m, r.mesh, `through ${by}`), assert.match(r.says, /only its outer side was moved/);
    near(look(r.mesh).side(0.1, 5.1), 10 + by, 0.001, 'the outside'), near(wall(r.mesh, 1), by < 0 ? 0.6 : 1.7, 0.001, 'the wall');
  }
  await assert.rejects(run('raise', { area: at(10).map((v, i) => (i === 3 ? null : v)), by: 1, soft: 0 }, m), /The area is damaged/);
});
test('an area at two heights leaves the face between them as it was, and so does a tall pocket over the step', { skip }, async () => {
  const [a, b, c, d] = await hulls(block([-20, -10, 0], [10, 10, 16]), block([-20, -10, 0], [16, 10, 6]), block([-19, -9, -1], [9, 9, 15]), block([-19, -9, -1], [15, 9, 5])), m = await meshOf(await client.subtract(await client.union([a!, b!]), [c!, d!]));
  const area = [...quad([0, -6, 16], [10, -6, 16], [10, 6, 16], [0, 6, 16]), ...quad([10.5, -6, 6], [15.5, -6, 6], [15.5, 6, 6], [10.5, 6, 6])];
  const steps: [string, object][] = [['raise', { area, by: -0.7, soft: 0 }], ['raise', { area, by: -1.4, soft: 0 }], ['addshape', { kind: 'box', mode: 'cut', cut: 'pocket', at: [10, 0, 16], size: [6, 6, 24], depth: 0.7, minWall: 0.5 }]];
  for (const [type, p] of steps) {
    const r = await run(type, p, m), l = look(r.mesh), deep = (p as { by?: number }).by ?? -0.7;
    sound(m, r.mesh, `${type} ${deep}`);
    for (const z of [6.5, 9, 12, 14.5]) for (const y of [-2, 0.1, 2]) near(40 - l.ray([40, y, z], [-1, 0, 0]), 10, type === 'raise' ? 0.001 : 0.1, `${type} ${deep}, the face between at ${z}`);
    near(l.top(8, 0.1), 16 + deep, 0.001, 'the upper one'), near(l.top(8, 0.1) - l.low(8, 0.1), 0.5, 0.02, 'its wall'), near(l.top(12, 0.1), 6 + deep, 0.001, 'the lower one'), near(l.top(12, 0.1) - l.low(12, 0.1), 0.5, 0.02, 'its wall');
  }
});

/** The roof's own height, and how far a place of it went, square to the roof. */
const SLOPE = Math.cos(Math.atan(0.1167));
test('a soft edge: the area goes the whole way, the panel follows without a kink, and nothing else moves', { skip }, async () => {
  const area = patch(-16, -8, 3), { positions, indices } = closed;
  const insideOut = { positions, indices: indices.map((_, i, a) => a[i - (i % 3) + [0, 2, 1][i % 3]!]!) };
  for (const [name, m] of [...all(), ['inside out', insideOut] as const]) for (const by of [0.8, -1]) for (const soft of [1, 2, 5]) {
    const what = `${name} ${by} soft ${soft}`, r = await run('raise', { area, by, soft }, m), l = look(r.mesh), was = look(m);
    sound(m, r.mesh, what), assert.equal(r.info.how, 'soft', what);
    const up = (x: number, y: number) => (l.top(x, y) - was.top(x, y)) * SLOPE;
    near(up(-12, 0.1), by, 0.01, `${what}, the area`), near(up(-10, 2.9), by, 0.02, `${what}, near its edge`);
    if (soft < 5) near(up(-12 + 0.013, 3 + soft + 0.35), 0, 0.001, `${what}, past the soft edge`);
    // Across the edge it only goes down, half way at half the edge, and bends evenly: no kink.
    const n = 24, h = Array.from({ length: n + 1 }, (_, i) => up(-12.03, 3 + (soft * i) / n) / by);
    if (soft < 5) {
      near(h[n / 2]!, 0.5, 0.04, `${what}, half way`);
      for (let i = 1; i <= n; i++) assert.ok(h[i]! <= h[i - 1]! + 0.004, `${what}: down all the way`);
      for (let i = 2; i <= n; i++) assert.ok(Math.abs(h[i]! - 2 * h[i - 1]! + h[i - 2]!) < 0.05, `${what}: no kink at ${i}: ${h}`);
    }
    if (m === skin) continue;
    if (by > 0) near(l.low(-12, 0.1), was.low(-12, 0.1), 0.001, `${what}, the inside of the roof`);
    else {
      near((l.top(-12, 0.1) - l.low(-12, 0.1)) * SLOPE, 0.5, 0.03, `${what}, the wall that is left`), assert.match(r.says, /was kept behind the area/);
      for (let i = 0; i <= 8; i++) assert.ok((l.top(-12.03, 3 + (soft * i) / 8) - l.low(-12.03, 3 + (soft * i) / 8)) * SLOPE > 0.42, `${what}, the wall under the soft edge`);
    }
    kept(m, r.mesh, (q) => q[2] < 2.5);
  }
});
/** A plate 60 x 40 x 1.2 whose top is made of uneven triangles, as a car's is; top(x, y): its height. */
const plate = (cell: number, top: (x: number, y: number) => number = () => 0): Mesh => {
  const nx = Math.round(60 / cell), ny = Math.round(40 / cell), P: number[] = [], I: number[] = [], w = nx + 1, V = w * (ny + 1);
  let seed = 7;
  const chance = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.7;
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const rim = i === 0 || j === 0 || i === nx || j === ny, x = i * cell - 30 + (rim ? 0 : chance() * cell), y = j * cell - 20 + (rim ? 0 : chance() * cell);
    P.push(x, y, top(x, y));
  }
  for (let v = 0; v < V; v++) P.push(P[v * 3]!, P[v * 3 + 1]!, -1.2);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = j * w + i, q = chance() > 0 ? [a, a + 1, a + w + 1, a, a + w + 1, a + w] : [a, a + 1, a + w, a + 1, a + w + 1, a + w];
    for (let k = 0; k < 6; k += 3) I.push(q[k]!, q[k + 1]!, q[k + 2]!, q[k]! + V, q[k + 2]! + V, q[k + 1]! + V);
  }
  const side = (a: number, b: number) => I.push(b, a, a + V, b, a + V, b + V);
  for (let i = 0; i < nx; i++) side(i, i + 1), side(ny * w + i + 1, ny * w + i);
  for (let j = 0; j < ny; j++) side(j * w + w, j * w), side(j * w + nx, j * w + w + nx);
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
};
/** The triangles facing up whose middle `where` takes, as the page's brush picks them. */
const picked = (m: Mesh, where: (x: number, y: number, z: number, t: number) => boolean) => {
  const out: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => point(m, m.indices[t + k]!)) as [P3, P3, P3];
    if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) <= 0) continue;
    if (where((a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3, t / 3)) out.push(...a, ...b, ...c);
  }
  return out;
};
test('a brush stroke over coarse triangles gets a smooth outline, with its gaps closed', { skip }, async () => {
  // A stroke 10 mm wide and 16 long over triangles of about 1.5 mm, a few in it missed and one just beside it hit.
  const m = plate(1.5), stroke = (x: number, y: number) => Math.hypot(x - Math.max(-8, Math.min(8, x)), y);
  let crumb = -1, cx = 0, cy = 0;
  picked(m, (x, y, _z, t) => (crumb < 0 && Math.abs(x - 3) < 2 && y > 6.1 && y < 6.6 && ((crumb = t), (cx = x), (cy = y)), false));
  assert.ok(crumb > 0);
  const area = picked(m, (x, y, _z, t) => (stroke(x, y) < 5 && t % 61 !== 0) || t === crumb);
  for (const [by, soft] of [[-0.5, 0], [0.5, 0], [0.5, 2]] as const) {
    const what = `${by} soft ${soft}`, r = await run('raise', { area, by, soft }, m), l = look(r.mesh);
    sound(m, r.mesh, what), assert.equal(r.says, '', what);
    for (let x = -10; x <= 10; x += 0.93) for (let y = -3; y <= 3; y += 0.71) near(l.top(x, y), by, 0.002, `${what}, no hole at ${x} ${y}`);
    if (soft) continue;
    near(l.top(cx, cy), 0, 0.001, `${what}, the crumb beside it`);
    // Where the outline is, looked for from the middle line outwards.
    const at = (x0: number, dx: number, dy: number) => {
      let lo = 2, hi = 9;
      while (hi - lo > 1e-4) { const d = (lo + hi) / 2; if (Math.abs(l.top(x0 + dx * d, dy * d)) > Math.abs(by) / 2) lo = d; else hi = d; }
      return lo;
    };
    const far = Array.from({ length: 33 }, (_, i) => at(-8 + i / 2, 0, 1));
    for (const d of far) near(d, 5, 1, `${what}, the outline`);
    // Teeth of triangles turn it by 60 degrees and more within a millimetre; here it bends gently.
    for (let i = 2; i < far.length; i++) assert.ok(Math.abs(far[i]! - 2 * far[i - 1]! + far[i - 2]!) < 0.12, `${what}, smooth: ${far.map((d) => d.toFixed(2))}`);
    for (let i = 0; i <= 12; i++) near(at(8, Math.sin((i * Math.PI) / 12), Math.cos((i * Math.PI) / 12)), 5, 0.9, `${what}, round the end`);
  }
});
test('what was taken out of the area stays, a small second area goes along, and a straight-sided one keeps its corners', { skip }, async () => {
  const m = plate(1), far = (x: number, y: number, a: number, b: number) => Math.hypot(x - a, y - b);
  for (const soft of [0, 1]) {
    for (const hole of [1.5, 2, 4]) {
      const r = await run('raise', { area: picked(m, (x, y) => far(x, y, 0, 0) < 10 && far(x, y, 0, 0) > hole), by: 0.6, soft }, m), l = look(r.mesh);
      sound(m, r.mesh, `hole ${hole} soft ${soft}`), near(l.top(8, 0.05), 0.6, 0.002, 'the ring');
      // (With a soft edge the panel in a narrow hole follows part of the way.)
      if (!soft || hole > 2) near(l.top(0.05, 0.05), 0, 0.001, `a hole of ${hole} mm stays, soft ${soft}`);
      else assert.ok(l.top(0.05, 0.05) < 0.45, `a hole of ${hole} mm is not filled: ${l.top(0.05, 0.05)}`);
    }
    for (const where of [(x: number, y: number) => far(x, y, 15, 0) < 1.05, (x: number, y: number) => Math.abs(x - 15) < 0.9 && Math.abs(y) < 0.9]) {
      const l = look((await run('raise', { area: picked(m, (x, y) => far(x, y, -12, 0) < 8 || where(x, y)), by: 0.6, soft }, m)).mesh);
      near(l.top(-12, 0.05), 0.6, 0.002, 'the large area'), near(l.top(15, 0.05), 0.6, 0.002, `the small one goes too, soft ${soft}`);
    }
  }
  // A number plate turned by 20 degrees, 20 x 8 mm: its sides are straight and its corners there.
  const c = Math.cos(0.35), s = Math.sin(0.35), at = (u: number, v: number) => [u * c - v * s, u * s + v * c] as const;
  const l = look((await run('raise', { area: picked(m, (x, y) => Math.abs(x * c + y * s) < 10 && Math.abs(y * c - x * s) < 4), by: -0.6, soft: 0, minWall: 0.3 }, m)).mesh);
  for (const u of [-1, 1]) for (const v of [-1, 1]) near(l.top(...at(u * 9.2, v * 3.2)), -0.6, 0.002, `the corner ${u} ${v}`);
  for (let u = -9; u <= 9; u += 0.7) for (const v of [-1, 1]) near(l.top(...at(u, v * 3.4)), -0.6, 0.002, `the side at ${u}`), near(l.top(...at(u, v * 4.6)), 0, 0.001, `not past it at ${u}`);
  // The gap between two stripes from crease to crease.
  const g = plate(1), P = g.positions, V = P.length / 6;
  for (let v = 0; v < V; v++) {
    const i = v % 61;
    for (const [col, x] of [[17, -13.1], [18, -13], [42, 12], [43, 12.1]] as const) if (i === col) P[v * 3] = x, P[(v + V) * 3] = x;
    if (i >= 18 && i <= 42) P[v * 3 + 2] = -0.6;
  }
  const two = look((await run('raise', { area: picked(g, (_x, y, z) => Math.abs(z + 0.6) < 0.01 && Math.abs(y) > 1 && Math.abs(y) < 9), by: 0.4, soft: 0, minWall: 0.3 }, g)).mesh);
  near(two.top(0, 3), -0.2, 0.002, 'a stripe'), near(two.top(0.03, 0.02), -0.6, 0.001, 'between them'), near(two.top(-8, 0.02), -0.6, 0.001, 'between them, near the crease');
});
test('an area that an earlier step moved a little is laid on the body again, and refused when it is too far off', { skip }, async () => {
  const m = plate(1), base = picked(m, (x, y) => Math.abs(y) < 4 && Math.abs(x) < 10), was = volume((await run('raise', { area: base, by: 0.6, soft: 0 }, m)).mesh) - volume(m);
  for (const off of [0.01, 0.05, 0.1, 0.3]) for (const soft of [0, 1]) {
    const r = await run('raise', { area: base.map((v, i) => (i % 3 === 2 ? v + off * Math.sin(base[i - 2]! * 0.7 + 0.4) : v)), by: 0.6, soft }, m);
    sound(m, r.mesh, `${off}`), assert.equal(r.says, '');
    if (!soft) near(volume(r.mesh) - volume(m), was, 0.5, `${off} mm off the body`);
  }
  // Other triangles under it: the same place.
  const other = await run('raise', { area: base.map((v, i) => (i % 3 === 2 ? v + 0.08 : v)), by: 0.6, soft: 0 }, plate(0.8));
  near(volume(other.mesh) - volume(m), was, 6, 'other triangles');
  await assert.rejects(run('raise', { area: base.map((v, i) => (i % 3 === 2 ? v + 1.5 : v)), by: 0.6 }, m), /does not lie on the body any more/);
  // Half of it is gone.
  const half = await run('raise', { area: base.map((v, i) => (i % 3 === 2 && base[Math.floor(i / 9) * 9]! > 2 ? v + 2 : v)), by: 0.6, soft: 0 }, m);
  assert.match(half.says, /only the part of it that is still there was moved/);
});
test('a panel with a handle on it, put together of strips, goes as a whole; the layer behind it never shows', { skip }, async () => {
  // A panel 30 x 24 set 0.4 mm lower than the plate, a strip of it another 0.0075 lower, and a bar on two feet over it.
  const [slab, dent, step] = await hulls(block([-30, -20, -1.6], [30, 20, 0]), block([-15, -12, -0.4], [15, 12, 1]), block([3, -12, -0.4075], [7, 12, 1]));
  const [bar, one, two] = await hulls(block([-9, -1, 0], [-1, 1, 0.5]), block([-9, -1, -0.5], [-8, 1, 0.5]), block([-2, -1, -0.5], [-1, 1, 0.5]));
  const m = await meshOf(await client.union([await client.subtract(slab!, [dent!, step!]), bar!, one!, two!]));
  // One panel, as the page picks it: from the large part on, over edges of less than 25 degrees.
  const area = picked(m, (x, y, z) => Math.abs(z + 0.4) < 0.004 && Math.abs(x) < 15 && Math.abs(y) < 12);
  const was = look(m);
  for (const by of [0.3, -0.3]) {
    const r = await run('raise', { area, by, soft: 0, minWall: 0.6 }, m), l = look(r.mesh);
    sound(m, r.mesh, `${by}`);
    for (const [x, y] of [[-14.9, 0], [-12, 11.9], [0, 5], [4.9, -11.9], [5.1, 3], [8, 3], [14.9, 11.9]] as const) near(l.top(x, y), -0.4 + by, 0.02, `${by}, the panel at ${x} ${y}`);
    near(l.top(-5, 0), 0.5 + by, 0.01, `${by}, the handle goes along`), assert.match(r.says, /not selected went along/);
    near(l.top(-15.2, 0), 0, 0.001, 'not the plate'), near(l.top(0, 12.2), 0, 0.001, 'not the plate');
    if (by < 0) for (let x = -20; x <= 20; x += 0.37) for (let y = -15; y <= 15; y += 0.41) assert.ok(l.top(x, y) < was.top(x, y) + 1e-3, `nothing stands out at ${x} ${y}`);
  }
});
/** The body as a file has it: corners in one place are one. */
const readAgain = (m: Mesh): Mesh => {
  const at = new Map<string, number>(), P: number[] = [];
  const to = Array.from({ length: m.positions.length / 3 }, (_, v) => { const p = point(m, v), k = p.join(); if (!at.has(k)) (at.set(k, P.length / 3), P.push(...p)); return at.get(k)!; });
  const I: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) { const [a, b, c] = [0, 1, 2].map((k) => to[m.indices[t + k]!]!); if (a !== b && b !== c && c !== a) I.push(a!, b!, c!); }
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
};
test('after a soft edge over hairlines the body is still whole: for a file, and for the tool after it', { skip }, async () => {
  // Beside many edges of the plate a corner that lies next to nothing off them, as between the panels of a drawing.
  const m = plate(2), P = [...m.positions], I = [...m.indices];
  for (let t = 0, n = I.length; t < n; t += 3) {
    const [a, b, c] = I.slice(t, t + 3) as unknown as P3, q = [a, b, c].map((v) => P.slice(v * 3, v * 3 + 3)) as P3[];
    if (q.some((p) => p[2] < 0 || Math.abs(p[0]) > 12 || Math.abs(p[1]) > 9) || t % 9) continue;
    const v = P.push(...[0, 1].map((k) => (q[0]![k]! + q[1]![k]!) / 2 + (q[2]![k]! - q[0]![k]!) * 1e-6), 0) / 3 - 1;
    I[t + 2] = v, I.push(b, c, v, c, a, v);
  }
  const body = { positions: Float32Array.from(P), indices: Uint32Array.from(I) }, area = picked(body, (x, y) => Math.hypot(x, y) < 5);
  assert.equal(meshStats(body).openEdges, 0);
  for (const by of [1, -0.4]) {
    const up = await run('raise', { area, by, soft: 2 }, body), file = readAgain(up.mesh);
    near(look(up.mesh).top(0.1, 0.1), by, 0.01, 'the area'), sound(body, up.mesh, `raised ${by}`), sound(body, file, `as a file ${by}`);
    assert.equal(file.indices.length, up.mesh.indices.length, 'no triangle falls together to nothing');
    const next = await run('addshape', { kind: 'box', mode: 'add', at: [22, 0, 0], size: [4, 4, 2], turn: [0, 0, 0], seat: 'surface' }, up.mesh);
    sound(body, next.mesh, `with a shape after it ${by}`);
  }
});
test('the outside of the car is found when it lies on its roof as well', { skip }, async () => {
  const [out, room] = await hulls(block([-20, -10, 0], [20, 10, 12]), block([-18.8, -8.8, -1], [18.8, 8.8, 10.8])), m = await meshOf(await client.subtract(out!, [room!]));
  const area = [...quad([-5, -5, 12], [5, -5, 12], [5, 5, 12], [-5, 5, 12]), ...quad([-5, -5, 10.8], [-5, 5, 10.8], [5, 5, 10.8], [5, -5, 10.8])];
  const over = (v: number, i: number) => (i % 3 ? -v : v);
  for (const soft of [0, 2]) for (const by of [1, -0.5]) {
    const up = await run('raise', { area, by, soft }, m), down = await run('raise', { area: area.map(over), by, soft }, { positions: m.positions.map(over), indices: m.indices });
    assert.match(down.says, /only its outer side was moved/);
    near(rayCaster(down.mesh.positions, down.mesh.indices)([0.1, 0.1, -60], [0, 0, 1]) - 60, -12 - by, 0.01, 'the outside of the roof');
    near(volume(down.mesh), volume(up.mesh), 0.05, 'as much as upright');
  }
});
test('no raised area closes over a spot of tape', { skip }, async () => {
  const m = plate(1), area = picked(m, (x, y) => Math.hypot(x, y) < 10);
  for (const r of [0.7, 1.2, 2]) {
    const l = look((await run('raise', { area, by: 0.8, soft: 0 }, m, [{ at: [1, 1, 0], r }])).mesh);
    near(l.top(1, 1), 0, 1e-4, `r ${r}`), near(l.top(1 + r * 0.9, 1), 0, 1e-4, `r ${r}, near its edge`), near(l.top(1 + r + 0.3, 1), 0.8, 0.002, `r ${r}, beside it`);
  }
});
test('an area that ends at a crease follows it exactly, also when the rest of its edge is ragged', { skip }, async () => {
  // A panel set 0.6 mm lower than the plate, its sides at x = -12 and 12; picked: from side to side, ragged at both ends.
  const m = plate(1.5), P = m.positions, w = 41;
  for (let v = 0; v < P.length / 6; v++) {
    const i = v % w;  // (whole columns of corners put on the two sides of the step)
    for (const [col, x] of [[11, -12.15], [12, -12], [28, 12], [29, 12.15]] as const) if (i === col) P[v * 3] = x, P[(v + P.length / 6) * 3] = x;
    if (i >= 12 && i <= 28) P[v * 3 + 2] = -0.6;
  }
  const area = picked(m, (_x, y, z) => Math.abs(z + 0.6) < 0.01 && Math.abs(y) < 6);
  for (const by of [0.4, -0.3]) {
    const r = await run('raise', { area, by, soft: 0, minWall: 0.2 }, m), l = look(r.mesh);
    sound(m, r.mesh, `${by}`);
    for (let y = -4; y <= 4; y += 0.47) for (const x of [-11.97, -8, 0.03, 8, 11.97]) near(l.top(x, y), -0.6 + by, 0.003, `${by}, up to the crease at ${x} ${y}`);
    for (let y = -4; y <= 4; y += 0.47) for (const x of [-12.4, 12.4]) near(l.top(x, y), 0, 0.001, `${by}, not past it at ${x} ${y}`);
  }
});
test('an old raise that names its triangles by number still opens, and one that fits no more is refused', { skip }, async () => {
  const m = plate(4), all1 = picked(m, () => true).length / 9;
  let first = -1;
  picked(m, (x, y, _z, t) => (first < 0 && Math.abs(x) < 3 && Math.abs(y) < 3 && (first = t), false));
  assert.ok(first > 0 && all1 > 0);
  const r = await run('raise', { faces: [first, 1], by: 0.5 }, m);
  sound(m, r.mesh, 'by number'), assert.ok(volume(r.mesh) > volume(m) + 1);
  await assert.rejects(run('raise', { faces: [m.indices.length / 3, 1], by: 0.5 }, m), /does not fit the body any more/);
});
test('nothing moves under the tape with a soft edge, on any body, and a small spot stays with a hard one', { skip }, async () => {
  const spot: Tape = [{ at: roof(-12, 2.5), r: 2 }, { at: roof(-17, -1), r: 1.2 }];
  for (const [name, m] of all()) for (const [by, soft] of [[0.8, 2], [-0.8, 2], [1.5, 5]] as const) {
    const r = await run('raise', { area: patch(-16, -8, 3), by, soft }, m, spot), what = `${name} ${by} soft ${soft}`;
    assert.ok(lifted(m, r.mesh, spot) < 1e-4, `${what}: ${lifted(m, r.mesh, spot)}`), sound(m, r.mesh, what);
    near((look(r.mesh).top(-9, -2.5) - look(m).top(-9, -2.5)) * SLOPE, by, 0.02, `${what}, beside the tape`);
  }
  await assert.rejects(run('raise', { area: patch(-13, -11, 1), by: 0.5, soft: 1 }, closed, [{ at: roof(-12), r: 6 }]), /lies under the masking tape/);
  // A spot smaller than the area goes deep stands on what is under it, also in a recess with straight sides.
  const small: Tape = [{ at: roof(-12), r: 0.6 }];
  assert.ok(lifted(closed, (await run('raise', { area: patch(-16, -8, 3), by: -1, soft: 0 }, closed, small)).mesh, small) < 1e-4);
});

// ------------------------------------------------------------ Raise or sink: what a checker found on real cars
/** How many corners lie in the very same place as another one. */
const doubled = (m: Mesh) => m.positions.length / 3 - new Set(Array.from({ length: m.positions.length / 3 }, (_, v) => point(m, v).join())).size;
test('after a soft edge the next steps lose no triangle, also where a car has needles', { skip }, async () => {
  // Needles, as many files have them: a corner that is there twice, less than a hundred thousandth of a millimetre apart, with triangles from end to end between the two.
  const m = plate(4), P = [...m.positions], I = [...m.indices], w = 16;
  for (const [i, j] of [[6, 4], [7, 5], [8, 4], [9, 5], [7, 3]] as const) {
    const v = j * w + i, n = P.length / 3, ring: number[] = [];
    P.push(P[v * 3]!, P[v * 3 + 1]! + 4e-6, P[v * 3 + 2]!);
    const after = new Map<number, number>();
    for (let t = 0; t < I.length; t += 3) for (let k = 0; k < 3; k++) if (I[t + k] === v) after.set(I[t + ((k + 1) % 3)]!, I[t + ((k + 2) % 3)]!);
    for (let a = [...after.keys()][0]!; ring.length < after.size; a = after.get(a)!) ring.push(a);
    // The upper half of the ring goes to the new corner.
    const up = ring.filter((a, k) => P[a * 3 + 1]! + P[ring[(k + 1) % ring.length]! * 3 + 1]! > 2 * P[v * 3 + 1]!);
    const first = up.find((a) => !up.includes(ring[(ring.indexOf(a) + ring.length - 1) % ring.length]!))!, last = after.get(up.find((a) => !up.includes(after.get(a)!))!)!;
    for (let t = 0; t < I.length; t += 3) for (let k = 0; k < 3; k++) if (I[t + k] === v && up.includes(I[t + ((k + 1) % 3)]!)) I[t + k] = n;
    I.push(v, first, n, v, n, last);
  }
  const body = { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
  sound(plate(4), body, 'the plate itself');
  const area = picked(body, (x, y) => Math.abs(x) < 8 && Math.abs(y + 2) < 7);
  for (const [by, soft] of [[0.6, 1], [-0.5, 2]] as const) {
    const a = await run('raise', { area, by, soft }, body);
    sound(body, a.mesh, `soft ${by}`), assert.equal(doubled(a.mesh), 0, 'every corner has a place of its own');
    const b = await run('raise', { area: picked(a.mesh, (x, y) => Math.hypot(x, y + 2) < 3), by: -0.4, soft: 0 }, a.mesh);
    sound(body, b.mesh, `soft ${by}, then a second one`);
    sound(body, (await run('slice', { planeN: [1, 0, 0], planeC: 0.3, keep: 'both', cap: true, joint: 'plain' }, b.mesh)).mesh, `soft ${by}, a second one, then a slice`, 1);
  }
});
test('the wall under a soft edge is as thick as promised by the shortest way through it', { skip }, async () => {
  for (const [by, soft] of [[-1, 2], [-2, 2], [-1.5, 1]] as const) {
    const r = await run('raise', { area: patch(-16, -8, 3), by, soft, minWall: 0.5 }, closed), l = look(r.mesh);
    const at = Array.from({ length: 900 }, (_, i) => -4.5 + i * 0.01), under = at.map((y) => l.low(-12.03, y));
    let least = 9;
    for (const y of at) if (Math.abs(y) < 4.2) least = Math.min(least, ...at.map((q, i) => Math.hypot(q - y, under[i]! - l.top(-12.03, y))));
    assert.ok(least > 0.47, `${by} soft ${soft}: ${least}`), assert.match(r.says, /was kept behind the area/), assert.doesNotMatch(r.says, /thick in places|hardly/);
    sound(closed, r.mesh, `${by} soft ${soft}`);
  }
});
test('an area that ends at the edge of the wall takes that edge along in one piece', { skip }, async () => {
  const [out, room] = await hulls(block([-20, -10, 0], [20, 10, 12]), block([-18.8, -8.8, -1], [18.8, 8.8, 10.8])), m = await meshOf(await client.subtract(out!, [room!]));
  // The brush went along the lower edge: it took the face under the wall as well.
  const area = [...quad([-6, 10, 0], [-6, 10, 3], [6, 10, 3], [6, 10, 0]), ...quad([-6, 8.8, 0], [-6, 10, 0], [6, 10, 0], [6, 8.8, 0])];
  for (const by of [0.6, -0.4, -1]) for (const soft of [0, 1.5]) {
    const r = await run('raise', { area, by, soft, minWall: 0.6 }, m), what = `${by} soft ${soft}`, ray = look(r.mesh).ray;
    sound(m, r.mesh, what), assert.ok(Math.abs((r.info as { crossed?: number }).crossed ?? 0) < 0.01, `${what}: nothing crosses ${(r.info as { crossed?: number }).crossed}`);
    for (const x of [-4.1, -0.3, 2.2, 4.4]) {
      const low = (y: number) => ray([x, y, -20], [0, 0, 1]) - 20;
      near(60 - ray([x, 60, 1], [0, -1, 0]), 10 + by, 0.02, `${what}, the outside`);
      near(low(10 + by - 0.1), 0, 1e-3, `${what}, the edge is where it was`), near(low(10 + by - 0.5), 0, 1e-3, `${what}, all over`);
      assert.ok(!(low(10 + by + 0.05) < 1), `${what}: nothing is left standing beside it`);
      assert.ok(60 - ray([x, 60, 1], [0, -1, 0]) - ray([x, 0, 1], [0, 1, 0]) > 0.58, `${what}, the wall`);
    }
  }
});
test('on a solid body no layer is spoken of', { skip }, async () => {
  for (const [by, soft] of [[-0.6, 0], [-0.6, 2], [-0.6, 5]] as const) assert.equal((await run('raise', { area: patch(-16, -8, 3), by, soft, minWall: 0.6 }, full)).says, '', `${by} soft ${soft}`);
  // Nor where the side of a panel line looks along the surface, with little behind it that way.
  const [block1, line] = await hulls(block([-15, -10, -10], [15, 10, 10]), block([-15, -0.15, 9.6], [15, 0.15, 11])), m = await meshOf(await client.subtract(block1!, [line!])), area: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const c = [0, 1, 2].map((k) => point(m, m.indices[t + k]!));
    if (c.every((q) => q[2] > 9)) area.push(...c.flat());
  }
  for (const soft of [0, 1, 2]) assert.doesNotMatch((await run('raise', { area, by: -0.6, soft, minWall: 0.6 }, m)).says, /was kept behind|thick/, `a line, soft ${soft}`);
});
test('a panel line round a corner of the car goes along with it, and is not torn', { skip }, async () => {
  const [car1, a, b] = await hulls(block([-15, -10, -10], [15, 10, 10]), block([-0.2, 4, 9.6], [0.2, 11, 11]), block([-0.2, 9.6, 2], [0.2, 11, 11])), m = await meshOf(await client.subtract(car1!, [a!, b!]));
  // The top and the side with the line in them, as One panel or a wide brush takes them.
  const area: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) {
    const c = [0, 1, 2].map((k) => point(m, m.indices[t + k]!)), flat = (k: number, v: number) => c.every((q) => q[k] === v);
    if (!flat(0, 15) && !flat(0, -15) && !flat(1, -10) && !flat(2, -10)) area.push(...c.flat());
  }
  for (const by of [0.6, -0.6]) {
    const r = await run('raise', { area, by, soft: 0 }, m), l = look(r.mesh);
    sound(m, r.mesh, `${by}`), assert.ok(((r.info as { crossed?: number }).crossed ?? 0) < (by < 0 ? 0.3 : 2), `${by}: ${(r.info as { crossed?: number }).crossed} mm2 cross`);
    near(l.top(2, 8), 10 + by, 0.01, 'the top'), near(l.side(2, 8), 10 + by, 0.01, 'the side'), near(l.top(0, 7), 9.6 + by, 0.05, 'the line on the top is as deep as before');
  }
});
test('on large triangles the outline is what was drawn, the same on both sides', { skip }, async () => {
  const m = plate(7), rect = { line: [-9, 3, 20, 7, 3, 20, 7, 11, 20, -9, 11, 20], view: [0, 0, -1], both: true };
  const eye = [2, 1, 50], far = (x: number, y: number) => [eye[0]! + (x - eye[0]!) * 0.6, eye[1]! + (y - eye[1]!) * 0.6, 20];
  const stroke = { at: [-10, 6, 0, -7, 6.5, 0, -4, 7, 0, -1, 7, 0, 2, 7, 0, 5, 6.5, 0, 8, 6, 0], r: 3, view: [0, 0, -1], both: true };
  const boxed = (x: number, y: number) => x > -9 && x < 7 && y > 3 && y < 11;
  const brushed = (x: number, y: number) => [[-10, 6, -4, 7], [-4, 7, 2, 7], [2, 7, 8, 6]].some(([a, b, c, d]) => { const k = Math.min(1, Math.max(0, ((x - a!) * (c! - a!) + (y - b!) * (d! - b!)) / ((c! - a!) ** 2 + (d! - b!) ** 2))); return Math.hypot(x - a! - k * (c! - a!), y - b! - k * (d! - b!)) < 3; });
  const cases: [string, object[], (x: number, y: number) => boolean][] = [
    ['a lasso', [rect], (x, y) => boxed(x, Math.abs(y))],
    ['a lasso with the car seen in perspective', [{ line: [far(-9, 3), far(7, 3), far(7, 11), far(-9, 11)].flat(), eye, view: [0, 0, -1] }], boxed],
    ['a brush stroke', [stroke], (x, y) => brushed(x, Math.abs(y))],
    ['a lasso with some taken away', [rect, { at: [-1, 7, 0], r: 2.5, view: [0, 0, -1], off: true, both: true }], (x, y) => boxed(x, Math.abs(y)) && Math.hypot(x + 1, Math.abs(y) - 7) > 2.5],
  ];
  for (const [name, marks, drawn] of cases) for (const soft of [0, 1]) {
    // (red are the triangles with their middle in it)
    const r = await run('raise', { area: picked(m, drawn), marks, by: 0.6, soft }, m), l = look(r.mesh), what = `${name}, soft ${soft}`;
    sound(m, r.mesh, what);
    let wrong = 0, odd = 0;
    for (let x = -16.05; x < 16; x += 0.2) for (let y = 0.05; y < 14; y += 0.2) {
      const up = [l.top(x, y), l.top(x, -y)].map((z) => z > (soft ? 0.55 : 0.3));
      if (up[0] !== drawn(x, y)) wrong += 0.04;
      if (up[0] !== up[1]) odd += 0.04;
    }
    // (the corners are a little round)
    assert.ok(wrong < (soft ? 15 : 5), `${what}: ${wrong} mm2 not as drawn`);
    if (name !== cases[1]![0]) assert.ok(odd < 2, `${what}: ${odd} mm2 not alike`);
  }
  // Marks that are damaged: the triangles count, and nothing breaks.
  const area = picked(m, (x, y) => boxed(x, y)), plain = (await run('raise', { area, by: 0.6, soft: 0 }, m)).info.volume as number;
  for (const marks of [[{}], [null], [{ line: [1, 2], view: [0, 0, -1] }], [{ at: ['a', 0, 0], r: 2, view: [0, 0, -1] }], 'x', [{ at: [0, 0, 0], r: 2, view: [0, 0, 0] }]]) near((await run('raise', { area, marks, by: 0.6, soft: 0 }, m)).info.volume as number, plain, 1e-6, 'damaged marks');
});

// ------------------------------------------------------------ Interior
const INSIDE = { x0: -12, x1: 14, z: 4, thick: 1, gap: 0.3, driver: false };
/** The inside of the side walls at a height: they lean in above 2 mm. */
const inside = (m: Mesh, x: number, z: number) => rayCaster(m.positions, m.indices)([x, 0, z], [0, 1, 0]);
test('a joined tray goes into walls that lean, and never through them', { skip }, async () => {
  for (const [name, m] of [['closed', closed], ['open', open]] as const) for (const tub of [0, 3]) {
    const r = await run('interior', { ...INSIDE, mount: 'joined', tub }, m), l = look(r.mesh);
    sound(m, r.mesh, name), assert.equal(r.says, '');
    near(l.low(0, 0.1), 4, 1e-5, `${name}, its underside`), near(l.low(0, inside(m, 0, 4) - 0.02), 4, 1e-5, `${name}, up to the wall`);
    // (The outside has not a point that was not there.)
    for (const z of [1, 4.2, 4.8, 6, 7.5]) for (const x of [-11, 0, 13]) near(l.side(x, z), look(m).side(x, z), 1e-5, `${name}, the outside at ${x} ${z}`);
    if (tub) assert.ok(l.ray([0, 0, 6.5], [0, 1, 0]) < inside(m, 0, 6.5) - 0.7, 'the side of the tub stands in front of the wall');
  }
});
test('a tray of its own keeps its gap at every height, rests on ledges and lies beside the car', { skip }, async () => {
  const r = await run('interior', { ...INSIDE, mount: 'ledges', tub: 3 }, open), s = meshStats(r.mesh);
  assert.equal(r.info.ledges, 4), assert.equal(r.says, ''), assert.equal(s.parts, meshStats(open).parts + 1), assert.equal(s.openEdges, meshStats(open).openEdges);
  // Its own triangles come last: put back between the walls it touches nothing.
  const from = r.mesh.indices.findIndex((_, i) => i % 3 === 0 && [0, 1, 2].every((k) => point(r.mesh, r.mesh.indices[i + k]!)[1] > 13)), P = Float32Array.from(r.mesh.positions), own = new Set(r.mesh.indices.subarray(from));
  let lo: P3 = [99, 99, 99], hi: P3 = [-99, -99, -99];
  for (const v of own) { const p = point(r.mesh, v); lo = lo.map((x, k) => Math.min(x, p[k]!)) as P3, hi = hi.map((x, k) => Math.max(x, p[k]!)) as P3; }
  near(lo[1], 20, 1e-4, 'beside the car'), near(lo[2], 0, 1e-4, 'on the same ground'), near(hi[0] - lo[0], 26, 1e-4, 'its length');
  for (const v of own) P[v * 3 + 1]! -= (lo[1] + hi[1]) / 2, P[v * 3 + 2]! += 4 - lo[2];
  const tray = { positions: P, indices: r.mesh.indices.slice(from) }, ray = rayCaster(P, tray.indices);
  for (const z of [4.05, 4.95, 6, 7.9]) near(inside(open, 0, z) - (60 - ray([0, 60, z], [0, -1, 0])), 0.3, 0.01, `the gap at ${z}`);
  const body = rayCaster(r.mesh.positions, r.mesh.indices.slice(0, from));
  near(body([-6.8, inside(open, -6.8, 4) - 0.8, 5], [0, 0, -1]), 1, 1e-4, 'a ledge just under its edge');
});
test('the sides of a tub stay in the car where it has windows, and the user is told that they show', { skip }, async () => {
  // Sides straight up to 6 mm, then a cabin that leans in, with side windows from 7 to 12 mm.
  const cabin = (t: number, low: number): P3[] => [-30 + t, 30 - t].flatMap((x) => [-1, 1].flatMap((s): P3[] => [[x, s * (12 - t), low], [x, s * (12 - t), 6], [x, s * (6 - t), 14 - t]]));
  const [out, room, windows] = await hulls(cabin(0, 0), cabin(1.2, -5), block([-8, -20, 7], [8, 20, 12])), m = await meshOf(await client.subtract(out!, [room!, windows!]));
  const beyond = (r: Mesh, z0: number, mid: number, from: number) => { let d = 0; for (let v = 0; v < r.positions.length / 3; v++) { const [, y, z] = point(r, v); if (y > from) d = Math.max(d, Math.abs(y - mid) - (z + z0 <= 6 ? 12 : 12 - ((z + z0 - 6) * 6) / 8)); } return d; };
  for (const tub of [1, 3, 5, 7]) {
    const p = { ...INSIDE, x0: -15, x1: 15, tub }, r = await run('interior', { ...p, mount: 'joined' }, m), own = await run('interior', { ...p, mount: 'ledges' }, m);
    sound(m, r.mesh, `tub ${tub}`), assert.ok(beyond(r.mesh, 0, 0, -99) < 1e-3, `joined, ${tub} high: ${beyond(r.mesh, 0, 0, -99)}`);
    let lo = 99, hi = -99;
    for (let v = 0; v < own.mesh.positions.length / 3; v++) { const y = own.mesh.positions[v * 3 + 1]!; if (y > 13) lo = Math.min(lo, y), hi = Math.max(hi, y); }
    assert.ok(beyond(own.mesh, 4, (lo + hi) / 2, 13) < 1e-3, `its own print, ${tub} high`);
    if (tub > 1) assert.match(r.says, /into the side windows\. Make them lower/), assert.match(own.says, /into the side windows/);
    else assert.equal(r.says, '');
  }
});
test('a driver fits between the walls, his wheel stands on its column, and he is told off when he does not fit', { skip }, async () => {
  const r = await run('interior', { ...INSIDE, z: 1, mount: 'joined', driver: true, wheel: true, helmet: 4, side: 'right', seat: 0.4 }, closed), l = look(r.mesh);
  sound(closed, r.mesh, 'driver');
  assert.ok(l.ray([-1.4, 3, 40], [0, 0, -1]) > 0);
  for (const z of [3, 5, 7, 9]) for (const x of [-4, -2, 0]) near(l.side(x, z), look(closed).side(x, z), 1e-5, `the outside at ${x} ${z}`);
  assert.match((await run('interior', { ...INSIDE, mount: 'joined', driver: true, helmet: 9 }, closed)).says, /helmet touches the roof/);
  const s = await run('interior', { ...INSIDE, mount: 'joined' }, skin);
  assert.match(s.says, /has no wall to join to/), sound(skin, s.mesh, 'skin', 1);
  await assert.rejects(run('interior', INSIDE, full), /solid at that height/);
  await assert.rejects(run('interior', { ...INSIDE, z: 40 }, closed), /No side walls at that height/);
});

// ------------------------------------------------------------ Tape and refusals
test('what is under the tape stays, and what lies wholly under it is told', { skip }, async () => {
  const spot: Tape = [{ at: roof(-12, 1), r: 2.5 }];
  const steps: [string, object][] = [
    ['addshape', { ...SCOOP, fillet: 0.5 }], ['addshape', { ...SCOOP, mode: 'cut', seat: 'half', size: [8, 6, 6] }], ['addshape', { ...SCOOP, mode: 'cut', seat: 'half', size: [8, 6, 4], cut: 'pocket', depth: 0.8 }],
    ['tube', { view: 'top', points: [[-25, 0], [0, 2]], depth: 14, diameter: 2, mode: 'add' }], ['raise', { area: patch(-20, -10, 5), by: 0.8 }], ['raise', { area: patch(-20, -10, 5), by: -0.8 }],
    ['addpart', { part: 'p', name: 'Box', place: { x: -14, y: 2, z: 13.6 }, mesh: asMesh(await boxOf([0, 0, 0], [6, 6, 4])) }],
  ];
  for (const m of [closed, open]) for (const [type, p] of steps) {
    const r = await run(type, p, m, spot);
    assert.ok(lifted(m, r.mesh, spot) < 1e-4, `${type} ${JSON.stringify(p).slice(0, 60)}: ${lifted(m, r.mesh, spot)}`);
    assert.equal(meshStats(r.mesh).openEdges, meshStats(m).openEdges), assert.equal(meshStats(r.mesh).faultyEdges, 0);
  }
  const big: Tape = [{ at: roof(-15), r: 9 }];
  await assert.rejects(run('addshape', { ...SCOOP, mode: 'cut', seat: 'half', size: [4, 4, 2] }, closed, big), /lies under the masking tape, so nothing is cut/);
  await assert.rejects(run('raise', { area: patch(-17, -13, 2), by: -0.5 }, closed, big), /lies under the masking tape/);
  const left = await run('addshape', { ...SCOOP, size: [4, 4, 2] }, closed, big);
  assert.match(left.says, /lies under the masking tape, or only that held it, so it was left out/), assert.deepEqual([...left.mesh.indices], [...closed.indices]);
});
test('what cannot be done is said plainly', { skip }, async () => {
  const no = (type: string, p: object, why: RegExp) => assert.rejects(run(type, p, closed), why);
  await no('addshape', { ...SCOOP, kind: 'star' }, /Choose a box, a round/);
  await no('addshape', { ...SCOOP, at: [0, null, 0] }, /Place the shape on the body first/);
  await no('addshape', { ...SCOOP, size: [0, 1, 1] }, /between 0\.2 and 500 mm/);
  await no('addshape', { ...SCOOP, mode: 'cut', at: [0, 0, 60] }, /does not reach the body/);
  await no('tube', { view: 'side', points: [[0, 0]], depth: 0, diameter: 1, mode: 'add' }, /at least 2 points/);
  await no('tube', { view: 'side', points: [[0, 0], [1, 1]], depth: 0, diameter: 0, mode: 'add' }, /diameter between/);
  await no('raise', { by: 1, faces: [0, 1e6] }, /select the area again/), await no('raise', { by: 1 }, /The area is damaged/), await no('raise', { by: 1, area: [] }, /Select an area first/);
  await no('raise', { by: 0, area: patch(-20, -10, 5) }, /Enter how far/), await no('raise', { by: 1, soft: -1, area: patch(-20, -10, 5) }, /soft edge from 0/);
  await no('interior', { ...INSIDE, x1: -20 }, /a start in front of its end/);
  assert.match((await run('addshape', { ...SCOOP, at: [0, 0, 60] }, closed)).says, /does not reach the body: it stays a piece of its own/);
  assert.match((await run('addshape', { ...SCOOP, seat: 'half', at: [0, 0, 5], size: [2, 2, 1] }, full)).says, /lies wholly inside the body/);
});

// ------------------------------------------------------------ Two surfaces close together
test('fewer triangles never put one side of a fine line through the other', { skip }, async () => {
  // A plate with a slit in it hardly wider than a hair, winding, its two sides close together.
  const wind = (x: number) => 0.35 * Math.sin(x * 2.2), steps = Array.from({ length: 160 }, (_, i) => -10 + i / 8);
  const cuts = await hulls(...steps.map((x) => [x, x + 0.125125].flatMap((q) => [-0.02, 0.02].flatMap((s) => [1, 5].map((z): P3 => [q, wind(q) + s, z])))));
  const body = await meshOf(await client.subtract((await hulls(block([-15, -6, 0], [15, 6, 3])))[0]!, cuts));
  const crossing = async (m: Mesh) => ((await client.query('check', m, {})).value as { crossing: number }).crossing;
  assert.equal(await crossing(body), 0);
  const less = await run('reduce', { target: 0.1, tolerance: 0.1, sharp: false }, body);
  assert.ok(less.mesh.indices.length < body.indices.length * 0.9, 'fewer triangles'), sound(body, less.mesh, 'reduced');
  assert.equal(await crossing(less.mesh), 0, 'reduced');
});
