'use strict';
// Text, Detail stamps and Panel lines (engine/src/details.cpp) on made-up bodies: a closed wall, the same wall with its
// lower rim open, a single skin, and masking tape. What must hold everywhere: the work has the size that was asked for,
// no open edges come, what it did not reach keeps its very triangles, and what is under the tape stays.
// (engine-core.test.cts tries every step; here these are measured closer.)
// Skipped when the engine is not built (npm run engine).
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { nearestPoint, rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { STAMP_DEFAULTS }: typeof import('../src/geometry/stamps.ts') = require('../src/geometry/stamps.ts');
type P3 = [number, number, number];
type Mesh = { positions: Float32Array; indices: Uint32Array };
type Tape = { at: P3; r: number }[];
type Info = { warnings?: string[]; fallback?: boolean; lines?: number; texts?: number; [k: string]: unknown };

let built = true;
try {
  enginePath();
} catch {
  built = false;
}
const skip = !built && 'engine not built';
let client: InstanceType<typeof EngineClient> = undefined!, proc: InstanceType<typeof EngineProcess> | undefined;
/** A box 60 long, 24 wide and 14 high, its wall 1.2 thick, open underneath; the same with its lower rim open; its outside alone. */
let closed: Mesh, open: Mesh, skin: Mesh;

const flat = (list: readonly P3[][]) => [Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0)))] as const;
const block = (a: P3, b: P3): P3[] => [a[0], b[0]].flatMap((x) => [a[1], b[1]].flatMap((y) => [a[2], b[2]].map((z): P3 => [x, y, z])));
const hulls = (...l: P3[][]) => client.hulls(...flat(l));
type Id = Awaited<ReturnType<typeof client.union>>;
const meshOf = async (id: Id): Promise<Mesh> => {
  const m = await client.mesh(id);
  return { positions: Float32Array.from(m.positions), indices: Uint32Array.from(m.triangles) };
};
/** Without the triangles that lie wholly in this height. */
function without(m: Mesh, z: number): Mesh {
  const out: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) if (![0, 1, 2].every((k) => Math.abs(m.positions[m.indices[t + k]! * 3 + 2]! - z) < 1e-6)) out.push(...m.indices.subarray(t, t + 3));
  return { positions: m.positions, indices: Uint32Array.from(out) };
}
const WALL = 1.2;
/** The box with things cut out of it (windows, grooves) and added to it (a mirror). */
async function bodies(cuts: P3[][] = [], adds: P3[][] = []) {
  const [outer, inner] = await hulls(block([-30, -12, 0], [30, 12, 14]), block([-30 + WALL, -12 + WALL, -5], [30 - WALL, 12 - WALL, 14 - WALL]));
  const more = cuts.length ? await hulls(...cuts) : [], on = adds.length ? await hulls(...adds) : [];
  const full = await client.subtract(await client.union([outer!, ...on]), more.length ? more : [inner!]);
  const wall = more.length ? await client.subtract(full, [inner!]) : full;
  const shut = await meshOf(wall), whole = await meshOf(more.length || on.length ? await client.subtract(await client.union([outer!, ...on]), more.length ? more : [(await hulls(block([90, 90, 90], [91, 91, 91])))[0]!]) : outer!);
  return { closed: shut, open: without(shut, 0), skin: without(whole, 0), full: whole };
}
const inside = (m: Mesh): Mesh => ({ positions: m.positions, indices: m.indices.map((_, i) => m.indices[i - (i % 3) + [0, 2, 1][i % 3]!]!) });
/** Every triangle in four, n times. */
function finer(m: Mesh, n: number): Mesh {
  for (; n > 0; n--) {
    const P = [...m.positions], I: number[] = [], made = new Map<string, number>();
    const mid = (a: number, b: number) => {
      const k = `${Math.min(a, b)} ${Math.max(a, b)}`;
      if (!made.has(k)) (made.set(k, P.length / 3), P.push(...[0, 1, 2].map((i) => (P[a * 3 + i]! + P[b * 3 + i]!) / 2)));
      return made.get(k)!;
    };
    for (let t = 0; t < m.indices.length; t += 3) {
      const [a, b, c] = m.indices.subarray(t, t + 3) as unknown as P3, x = mid(a, b), y = mid(b, c), z = mid(c, a);
      I.push(a, x, z, x, b, y, z, y, c, x, y, z);
    }
    m = { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
  }
  return m;
}
/** Triangles divided in three, over and over, wherever `where` says: a surface full of slivers, as a scan or a drawing program leaves it. */
function slivers(m: Mesh, times: number, where: (p: P3) => boolean): Mesh {
  const P = [...m.positions], tris = Array.from({ length: m.indices.length / 3 }, (_, t) => [...m.indices.subarray(t * 3, t * 3 + 3)]);
  let seed = 7;
  const chance = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let n = 0; n < times; n++) {
    const t = Math.floor(chance() * tris.length), q = tris[t]!, a = 0.05 + 0.9 * chance(), b = (1 - a) * (0.05 + 0.9 * chance()), w = [a, b, 1 - a - b];
    const p = [0, 1, 2].map((i) => q.reduce((v, c, k) => v + P[c * 3 + i]! * w[k]!, 0)) as P3;
    if (!where(p)) continue;
    const v = P.push(...p) / 3 - 1;
    tris[t] = [q[0]!, q[1]!, v], tris.push([q[1]!, q[2]!, v], [q[2]!, q[0]!, v]);
  }
  return { positions: Float32Array.from(P), indices: Uint32Array.from(tris.flat()) };
}
/** How many triangles run through others, by the engine's own check. */
const crossings = async (m: Mesh) => ((await client.query('check', m, {})).value as { crossing: number }).crossing;
before(async () => {
  if (!built) return;
  proc = new EngineProcess({ onData: (b) => client.receive(b), onExit: (why) => client.closed(why) });
  client = new EngineClient({ send: (b) => proc!.send(b) });
  await client.hello();
  ({ closed, open, skin } = await bodies());
});
after(() => proc?.stop());

const point = (m: Mesh, v: number): P3 => [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!];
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
/** Said of every body that is one surface. */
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
    /** The outside from above, from the right, from the left, and the underside of the roof from below. */
    top: (x: number, y: number) => 60 - ray([x, y, 60], [0, 0, -1]), side: (x: number, z: number) => 60 - ray([x, 60, z], [0, -1, 0]), left: (x: number, z: number) => 60 - ray([x, -60, z], [0, 1, 0]), low: (x: number, y: number) => ray([x, y, -20], [0, 0, 1]) - 20, ray,
  };
};
const all = () => [['closed', closed], ['open', open], ['skin', skin]] as const;
/** No edges with more than two triangles, none open that was not, and in as many parts. */
const sound = (was: Mesh, now: Mesh, what: string) => {
  const a = meshStats(was), b = meshStats(now);
  assert.equal(b.faultyEdges, 0, `${what}: edges with more than two triangles`);
  assert.equal(b.openEdges, a.openEdges, `${what}: open edges`);
  assert.equal(b.parts, a.parts, `${what}: parts`);
};

// ------------------------------------------------------------ Text
const square = (a: number, b = a) => [[-a, -b], [a, -b], [a, b], [-a, b]];
/** On the roof, x along the car: a square ring 8 wide with a hole of 4 in it, like a letter O. */
const roof = { at: [0, 0, 14], normal: [0, 0, 1], up: [0, 1, 0] };
const O = { ...roof, polys: [square(4), square(2)] };
const text = (t: object, more: object = {}) => ({ texts: [t], minWall: 0.5, ...more });

test('a letter stands out, or goes in, just as far as asked, on every body', { skip }, async () => {
  for (const [name, m] of all()) {
    const up = await run('text', text({ ...O, mode: 'raise', depth: 0.3 }), m), a = look(up.mesh);
    sound(m, up.mesh, name), assert.equal(up.says, '');
    near(a.top(3, 0.1), 14.3, 0.001, `${name}, on it`), near(a.top(0.2, 0.1), 14, 0.001, `${name}, in its hole`), near(a.top(4.02, 0.1), 14, 0.001, `${name}, just beside it`), near(a.top(3.98, 0.1), 14.3, 0.001, `${name}, just on it`);
    if (m !== skin) near(a.low(3, 0.1), 14 - WALL, 0.001, `${name}, the inside of the roof`);
    kept(m, up.mesh, (p) => p[0] < -29.9);
    const cut = await run('text', text({ ...O, mode: 'cut', depth: 0.4 }), m), b = look(cut.mesh);
    sound(m, cut.mesh, name), assert.equal(cut.says, '');
    // (on a single skin too it is a pocket with a floor, and no hole)
    near(b.top(3, 0.1), 13.6, 0.001, `${name}, its floor`), near(b.top(0.2, 0.1), 14, 0.001, `${name}, what it goes round`);
    kept(m, cut.mesh, (p) => p[0] < -29.9);
  }
});
test('where the wall is too thin for a cut a layer is kept behind it, and only there', { skip }, async () => {
  for (const m of [closed, open]) {
    const r = await run('text', text({ ...O, mode: 'cut', depth: 0.9 }), m), l = look(r.mesh);
    sound(m, r.mesh, 'deep');
    near(l.top(3, 0.1), 13.1, 0.001, 'its floor'), near(l.low(3, 0.1), 12.6, 0.001, 'the wall behind it'), near(l.low(4.4, 0.1), 12.6, 0.01, 'half a millimetre past it'), near(l.low(4.7, 0.1), 14 - WALL, 0.001, 'further on');
    assert.equal(r.says, 'The wall was too thin for Text 1: a layer of 0.5 mm was kept behind it.');
  }
  const thin = await run('text', text({ ...O, mode: 'cut', depth: 0.9 }, { backing: false }), closed);
  assert.match(thin.says, /leaves only 0.3 mm of wall behind it/), near(look(thin.mesh).low(3, 0.1), 14 - WALL, 0.001, 'nothing added');
  const through = await run('text', text({ ...O, mode: 'cut', depth: 1.5 }, { backing: false }), closed);
  assert.match(through.says, /deeper than the wall \(1.2 mm there\): it breaks through/);
});
test('chamfered and round edges keep the outline: a raised letter narrows at its top, a cut one widens there', { skip }, async () => {
  for (const [name, m] of all()) for (const [edges, half, foot] of [['chamfer', 0.2, 14.22], ['round', 0.4 - Math.sqrt(0.4 ** 2 - 0.2 ** 2), 14.325]] as const) {
    const t = { ...roof, polys: [square(4)], depth: 0.6 }, e = { edges, edgeSize: 0.4 };
    const up = await run('text', text({ ...t, mode: 'raise' }, e), m), a = look(up.mesh);
    sound(m, up.mesh, `${name} ${edges}`), assert.equal(up.says, '');
    near(a.top(3.98, 0.1), foot, 0.02, `${name} ${edges}: its side`), near(a.top(4.01, 0.1), 14, 0.001, `${name} ${edges}: beside it`), near(a.top(3.55, 0.1), 14.6, 0.001, `${name} ${edges}: its top`);
    near(a.top(4 - half, 0.1), 14.4, 0.02, `${name} ${edges}: halfway its edge`);
    const cut = await run('text', text({ ...t, mode: 'cut' }, e), m), b = look(cut.mesh);
    sound(m, cut.mesh, `${name} ${edges}, cut`);
    near(b.top(3.98, 0.1), 13.4, 0.001, `${name} ${edges}: its floor`), near(b.top(4.42, 0.1), 14, 0.001, `${name} ${edges}: beside it`), near(b.top(4 + half, 0.1), 13.8, 0.02, `${name} ${edges}: halfway its edge`);
  }
});
test('round a bend a letter keeps one depth, measured square to the surface', { skip }, async () => {
  // Lying along a round bar of 8 mm radius: at its ends the bar faces 30 degrees away.
  const bar = await meshOf((await hulls([-20, 20].flatMap((x) => Array.from({ length: 120 }, (_, i): P3 => [x, 8 * Math.cos((i / 60) * Math.PI), 8 * Math.sin((i / 60) * Math.PI)]))))[0]!);
  for (const mode of ['raise', 'cut']) {
    const r = await run('text', text({ at: [0, 0, 8], normal: [0, 0, 1], up: [0, 1, 0], polys: [square(2, 4)], mode, depth: 0.4 }), bar), l = look(r.mesh);
    sound(bar, r.mesh, mode);
    for (const a of [-28, -15, 0.3, 15, 28]) {
      const s = Math.sin((a * Math.PI) / 180), c = Math.cos((a * Math.PI) / 180);
      near(30 - l.ray([0.1, 30 * s, 30 * c], [0, -s, -c]), mode === 'raise' ? 8.4 : 7.6, 0.03, `${mode} at ${a} degrees`);
    }
  }
});
test('a crease of the panel runs on through a letter as sharp as it is', { skip }, async () => {
  // A gable roof: its ridge along the car, and a panel line 0.2 deep beside it.
  const gable = (low: number, t: number): P3[] => [-30 + t, 30 - t].flatMap((x): P3[] => [[x, -12 + t, low], [x, 12 - t, low], [x, -12 + t, 8 - t], [x, 12 - t, 8 - t], [x, 0, 14 - t * 1.118]]);
  const [outer, inner, slot] = await hulls(gable(0, 0), gable(-5, WALL), block([-20, -3.2, 12.2], [20, -2.9, 20]));
  const wall = await meshOf(await client.subtract(outer!, [inner!])), lined = await meshOf(await client.subtract(outer!, [inner!, slot!]));
  for (const mode of ['raise', 'cut']) for (const edges of ['sharp', 'round']) {
    const sign = mode === 'raise' ? 1 : -1, r = await run('text', text({ ...roof, polys: [square(6, 4)], mode, depth: 0.4 }, { edges, edgeSize: 0.15 }), wall), l = look(r.mesh);
    sound(wall, r.mesh, `${mode} ${edges}`);
    // (0.4 square to a side of the roof is 0.447 straight up; at the ridge both sides meet)
    for (let x = -5.6; x < 5.7; x += 0.23) for (const y of [-2.4, -0.9, 0.02, 0.5, 3]) near(l.top(x, y), 14 - Math.abs(y) / 2 + sign * 0.447, 0.004, `${mode} ${edges} at ${x}, ${y}`);
  }
  const over = await run('text', text({ ...roof, polys: [square(6, 4)], mode: 'raise', depth: 0.4 }), lined), l = look(over.mesh);
  sound(lined, over.mesh, 'over a panel line');
  near(l.top(1, -3.05), 12.2 + 0.4, 0.06, 'the line shows in the letter too'), near(l.top(1, -2.8), 12.6 + 0.447, 0.05, 'and beside it the letter is as high as anywhere');
});
test('a whole word over a panel line, on a panel full of slivers: one even depth, and nothing runs through anything', { skip }, async () => {
  // A roof sloping down to one side, with a line along it 0.2 deep.
  const roofed = (low: number, t: number): P3[] => [-30 + t, 30 - t].flatMap((x): P3[] => [[x, -12 + t, low], [x, 12 - t, low], [x, -12 + t, 10 - t], [x, 12 - t, 14 - t]]);
  const [outer, inner, slot] = await hulls(roofed(0, 0), roofed(-5, WALL), [-30, 30].flatMap((x): P3[] => [[x, -0.5, 11.72], [x, -0.2, 11.77], [x, -0.5, 13], [x, -0.2, 13]]));
  const m = slivers(finer(await meshOf(await client.subtract(outer!, [inner!, slot!])), 2), 6000, (p) => p[2] > 12 + p[1] / 6 - 0.01 && Math.abs(p[1]) < 8);
  assert.equal(await crossings(m), 0, 'the body itself');
  // Letters like E, L, O and T, each 4 high.
  const word = [[[-8, -2], [-5, -2], [-5, -1.4], [-7.3, -1.4], [-7.3, -0.3], [-5.5, -0.3], [-5.5, 0.3], [-7.3, 0.3], [-7.3, 1.4], [-5, 1.4], [-5, 2], [-8, 2]], [[-4, -2], [-1, -2], [-1, -1.4], [-3.3, -1.4], [-3.3, 2], [-4, 2]],
    ...[2, 1.4].map((r) => Array.from({ length: 40 }, (_, i) => [2 + r * Math.cos((i / 20) * Math.PI), r * Math.sin((i / 20) * Math.PI)])), [[5.9, -2], [6.6, -2], [6.6, 1.4], [8, 1.4], [8, 2], [4.5, 2], [4.5, 1.4], [5.9, 1.4]]];
  const lean = Math.hypot(1, 1 / 6), was = look(m);
  for (const mode of ['raise', 'cut']) for (const [edges, edgeSize] of [['sharp', 0], ['chamfer', 0.15], ['round', 0.15]] as const) {
    const r = await run('text', text({ at: [0, 0, 12], normal: [0, -1 / 6 / lean, 1 / lean], up: [0, 1, 0], polys: word, mode, depth: 0.4 }, { edges, edgeSize }), m), l = look(r.mesh), what = `${mode} ${edges}`;
    sound(m, r.mesh, what), assert.equal(await crossings(r.mesh), 0, `${what}: triangles that run through others`);
    // In the middle of the strokes. (Beside the line and in it, each as far from where the panel was.)
    for (const [x, y] of [[-7.65, -1], [-7.65, 1.1], [-6.4, 1.7], [-3.65, 0.8], [-2.2, -1.7], [2, 1.7], [0.3, 0.1], [6.25, 0.9], [6.25, -1.3], [-7.65, -0.35], [-3.65, -0.35], [6.25, -0.35]] as const) {
      const x1 = x, y1 = y / lean;  // (along the slope)
      near((l.top(x1, y1) - was.top(x1, y1)) / lean, mode === 'raise' ? 0.4 : -0.4, 0.012, `${what} at ${x}, ${y}`);
    }
  }
});
test('where a stroke is too thin for its edges they meet in a ridge, and the user is told', { skip }, async () => {
  for (const [name, m] of all()) for (const [edges, size, half, high] of [['chamfer', 0.3, 0.25, 0.25], ['chamfer', 0.3, 0.15, 0.15], ['chamfer', 0.2, 0.15, 0.25], ['round', 0.3, 0.15, 0.26]] as const) {
    const r = await run('text', text({ ...roof, polys: [square(half, 3)], mode: 'raise', depth: 0.3 }, { edges, edgeSize: size }), m), what = `${name}, ${edges} ${size} on a stroke of ${2 * half}`;
    sound(m, r.mesh, what), near(look(r.mesh).top(0.001, 0.1) - 14, high, 0.025, what);
    assert.equal(r.says, 'The edges of Text 1 meet on its narrow parts, so those stand out less than 0.3 mm. Make the edge smaller, or the shape larger.');
  }
  // A thick and a thin stroke in one letter: each as high as it can be.
  const both = await run('text', text({ ...roof, polys: [[[-3, -3], [0, -3], [0, -0.15], [3, -0.15], [3, 0.15], [0, 0.15], [0, 3], [-3, 3]]], mode: 'raise', depth: 0.3 }, { edges: 'chamfer', edgeSize: 0.2 }), closed), l = look(both.mesh);
  near(l.top(-1.5, 0.01), 14.3, 0.001, 'the thick one'), near(l.top(1.5, 0.001), 14.25, 0.025, 'the thin one'), assert.match(both.says, /meet on its narrow parts/);
  const dots = await run('stamp', { kind: 'rivets', at: [0, 12, 7], normal: [0, 1, 0], ...STAMP_DEFAULTS.rivets, size: 0.4, edges: 'chamfer', edgeSize: 0.2, minWall: 0.5 }, closed);
  near(look(dots.mesh).side(0.801, 7.001) - 12, STAMP_DEFAULTS.rivets.depth, 0.03, 'a small rivet comes to a point'), sound(closed, dots.mesh, 'rivets');
});
test('a high letter on a thin wall is solid right through, and does not come out at the back', { skip }, async () => {
  const [outer, inner] = await hulls(block([-30, -12, 0], [30, 12, 14]), block([-29.88, -11.88, -5], [29.88, 11.88, 13.88])), m = await meshOf(await client.subtract(outer!, [inner!]));
  for (const depth of [0.4, 5]) {
    const r = await run('text', text({ ...O, mode: 'raise', depth }), m), l = look(r.mesh);
    sound(m, r.mesh, `${depth} high`), near(l.top(3, 0.1), 14 + depth, 0.001, 'its top'), near(l.low(3, 0.1), 13.88, 0.001, 'the inside of the roof');
    near(l.ray([3, 0.1, 14 + depth - 0.001], [0, 0, -1]), depth + 0.119, 0.001, 'nothing hollow in it');
  }
});
test('over a panel line a letter keeps its chamfered or round edge', { skip }, async () => {
  const b = await bodies([block([-20, -1.15, 13.8], [20, -0.85, 20])]);
  for (const [name, m] of [['closed', b.closed], ['open', b.open], ['skin', b.skin]] as const) for (const edges of ['chamfer', 'round']) for (const mode of ['raise', 'cut']) {
    const r = await run('text', text({ ...roof, polys: [square(6, 4)], mode, depth: 0.6 }, { edges, edgeSize: 0.4 }), m), l = look(r.mesh), way = mode === 'raise' ? -1 : 1;
    sound(m, r.mesh, `${name} ${mode} ${edges}`);
    for (const y of [2.02, -3, -0.7]) for (const d of [0.02, 0.1, 0.2, 0.3, 0.5]) {
      const e = Math.min(0.4, d), up = edges === 'chamfer' ? e : Math.sqrt(0.16 - (0.4 - e) ** 2);
      near(l.top(6 + way * d, y) - 14, mode === 'raise' ? 0.2 + up : up - 0.4, 0.012, `${name} ${mode} ${edges}, ${d} from its outline at ${y}`);
    }
    near(l.top(1, -1) - 13.8, mode === 'raise' ? 0.6 : -0.6, 0.012, `${name} ${mode} ${edges}, the line in it`);
  }
});
test('a letter ends where the body ends, and never lands on what stands in front of it', { skip }, async () => {
  // A window in the door, and a mirror before it, 3 mm out.
  const b = await bodies([block([2, 5, 4], [12, 20, 10])], [block([-8, 11, 6], [-7, 16, 7]), block([-9, 15, 5], [-5, 17, 8])]);
  for (const [name, m] of [['closed', b.closed], ['open', b.open], ['skin', b.skin]] as const) {
    const t = { at: [0, 12, 7], normal: [0, 1, 0], up: [0, 0, 1], polys: [square(5, 1)] };
    const up = await run('text', text({ ...t, mode: 'raise', depth: 0.3 }), m), l = look(up.mesh);
    sound(m, up.mesh, name);
    assert.match(up.says, /over an opening: only what lies on the body was made/);
    near(l.side(1, 7.1), 12.3, 0.001, `${name}, on the door`), near(l.side(1.9, 7.1), 12.3, 0.001, `${name}, at the window's edge`);
    assert.ok(l.side(2.1, 7.1) < 6, `${name}: nothing hangs in the window`);
    // (beside the mirror's foot it lies on the door, not on the mirror)
    const far = await run('text', text({ ...t, at: [-6, 12, 7], polys: [square(6, 0.4)], mode: 'raise', depth: 0.3 }), m), g = look(far.mesh);
    near(g.side(-11, 7.1), 12.3, 0.001, `${name}, past the mirror`), near(g.side(-6, 7.1), 17, 0.001, `${name}, the mirror itself`);
  }
});
test('a body that is inside out: out is still out', { skip }, async () => {
  for (const m of [inside(closed), inside(open), inside(skin)]) for (const normal of [[0, 0, 1], [0, 0, -1]]) for (const mode of ['raise', 'cut']) {
    const r = await run('text', text({ ...O, normal, mode, depth: 0.3 }), m);
    sound(m, r.mesh, mode), near(look(r.mesh).top(3, 0.1), mode === 'raise' ? 14.3 : 13.7, 0.001, `${mode}, placed facing ${normal}`);
    assert.equal(r.says, '');
    if (m.indices.length === closed.indices.length) assert.equal((r.info.volume as number) > 0, mode === 'raise');
  }
});
test('letters stop at the masking tape', { skip }, async () => {
  const tape: Tape = [{ at: [3, 0, 14], r: 1.5 }];
  for (const [name, m] of all()) for (const [mode, depth] of [['raise', 0.3], ['cut', 0.9]] as const) {
    const r = await run('text', text({ ...O, mode, depth }), m, tape), l = look(r.mesh);
    sound(m, r.mesh, name), near(lifted(m, r.mesh, tape), 0, 0.001, `${name} ${mode}, under the tape`);
    assert.match(r.says, /Text 1 stops at the masking tape/);
    near(l.top(-3, 0.1), mode === 'raise' ? 14.3 : 13.1, 0.001, `${name} ${mode}, away from it`);
  }
  const under = await run('text', text({ ...roof, polys: [square(0.5)], mode: 'raise', depth: 0.3 }), closed, [{ at: [0, 0, 14], r: 2 }]);
  assert.equal(under.says, 'Text 1 lies under the masking tape, so it was left out.'), kept(closed, under.mesh, () => true);
});
test('what cannot be made says why', { skip }, async () => {
  const off = await run('text', text({ ...O, at: [0, 0, 40], mode: 'raise', depth: 0.3 }), closed);
  assert.equal(off.says, 'Text 1 is not on the body: place it again.'), kept(closed, off.mesh, () => true);
  await assert.rejects(run('text', text({ ...O, depth: 0 }), closed), /Enter how far the text stands out/);
  await assert.rejects(run('text', text({ ...O, polys: [] }), closed), /has no letters/);
  await assert.rejects(run('text', {}, closed), /damaged/);
});

// ------------------------------------------------------------ Detail stamps
const door = { at: [0, 12, 7], normal: [0, 1, 0] };
const stamp = (kind: keyof typeof STAMP_DEFAULTS, more: object = {}) => ({ kind, ...door, ...STAMP_DEFAULTS[kind], minWall: 0.5, ...more });
test('each stamp is made from its settings alone, on every body', { skip }, async () => {
  for (const [name, m] of all()) {
    const made = async (kind: keyof typeof STAMP_DEFAULTS, more = {}) => {
      const r = await run('stamp', stamp(kind, more), m);
      sound(m, r.mesh, `${name} ${kind}`), kept(m, r.mesh, (p) => p[0] < -29.9);
      return { ...look(r.mesh), says: r.says };
    };
    const louvres = await made('louvres'), rivets = await made('rivets'), grille = await made('grille'), duct = await made('duct');
    // Five louvres 0.8 high and 0.8 apart, eight rivets 1.8 apart.
    for (const i of [-2, -1, 0, 1, 2]) near(louvres.side(0.1, 7 + i * 1.6), 12.3, 0.001, `${name}, louvre ${i}`);
    near(louvres.side(0.1, 7.8), 12, 0.001, `${name}, between two louvres`), near(louvres.side(3.95, 7.38), 12, 0.001, `${name}, a louvre's round end`);
    near(rivets.side(0.9, 7), 12.2, 0.001, `${name}, a rivet`), near(rivets.side(6.3, 7), 12.2, 0.001, `${name}, the last rivet`), near(rivets.side(0, 7), 12, 0.001, `${name}, between two rivets`);
    near(grille.side(1.3, 7.1), 11.6, 0.001, `${name}, a slot`), near(grille.side(0, 7), 12, 0.001, `${name}, between two slots`);
    // A duct is narrow at one end and wide at its mouth.
    near(duct.side(-4.9, 7 + 1.35), 11.4, 0.001, `${name}, its mouth`), near(duct.side(4.9, 7 + 0.5), 12, 0.001, `${name}, beside its narrow end`), near(duct.side(4.9, 7.1), 11.4, 0.001, `${name}, its narrow end`);
    // A cap stands out with a groove in its top; pressed in, a ring stands on its floor. The groove goes no deeper than the body.
    const cap = await made('filler', { depth: 0.5 }), sunk = await made('filler', { mode: 'cut', depth: 0.5 }), R = 2.5 * 0.78 - 0.15;
    near(cap.side(0.1, 7), 12.5, 0.001, `${name}, the cap`), near(cap.side(R, 7), 12.2, 0.001, `${name}, its groove`), near(cap.side(2.3, 7), 12.5, 0.001, `${name}, its rim`);
    near(sunk.side(0.1, 7), 11.5, 0.001, `${name}, pressed in`), near(sunk.side(R, 7), 11.8, 0.001, `${name}, its ring`), near(sunk.side(2.3, 7), 11.5, 0.001, `${name}, round the ring`);
  }
});
test('a stamp on both sides is the same in a mirror', { skip }, async () => {
  const r = await run('stamp', stamp('duct', { pair: true, angle: 20, mode: 'raise', depth: 0.3 }), closed), l = look(r.mesh);
  sound(closed, r.mesh, 'both');
  let on = 0;
  for (let x = -6; x <= 6; x += 0.37) for (let z = 3; z <= 11; z += 0.41) {
    near(l.side(x, z), l.left(x, z), 0.001, `at ${x}, ${z}`);
    on += +(l.side(x, z) > 12.2);
  }
  assert.ok(on > 20, 'there is a duct');
});
test('stamps with no gap are one piece; wrong settings are refused in plain words', { skip }, async () => {
  for (const kind of ['louvres', 'rivets', 'grille'] as const) {
    const r = await run('stamp', stamp(kind, { gap: 0, mode: 'raise' }), closed);
    sound(closed, r.mesh, kind);
  }
  for (const [more, says] of [[{ kind: 'x' }, /Choose a stamp/], [{ at: undefined }, /Place the stamp/], [{ size: 0 }, /size between/], [{ count: 2.5 }, /count between/], [{ depth: 9 }, /depth between/], [{ mode: 'up' }, /raised or pressed in/]] as const)
    await assert.rejects(run('stamp', JSON.parse(JSON.stringify(stamp('rivets', more))), closed), says);
});

// ------------------------------------------------------------ Panel lines
const line = { depth: 0.5, radius: 0.5, min: 0.04, profile: 'v', width: 0.4, shortest: 3, backing: true, minWall: 0.5 };
/** A line across the roof, 0.2 deep with a flat floor 0.3 wide, and one like a V in the right side that turns a corner. */
const across = block([4.85, -20, 13.8], [5.15, 20, 20]);
const v = (a: P3, b: P3, w: P3): P3[] => [a, b].flatMap((p) => [[p[0], 11.8, p[2]] as P3, ...[-1, 1].map((s) => [p[0] + w[0] * s, 12.2, p[2] + w[2] * s] as P3)]);
const corner = [v([-15, 0, 4], [-15, 0, 10.1], [0.2, 0, 0]), v([-15.1, 0, 10], [-6, 0, 10], [0, 0, 0.2])];
/** The deepest place of a line, looked for across it. */
const deepest = (f: (d: number) => number) => {
  let at = 0, most = Infinity;
  for (let d = -0.6; d <= 0.6001; d += 0.01) if (f(d) < most - 1e-6) (most = f(d)), (at = d);
  return { most, at };
};
test('every line comes to one depth and width, in its middle, from end to end', { skip }, async () => {
  const b = await bodies([across, ...corner]);
  for (const [name, m] of [['closed', b.closed], ['open', b.open], ['skin', b.skin], ['full', b.full]] as const) for (const profile of ['v', 'u']) {
    const r = await run('panellines', { ...line, profile }, m), l = look(r.mesh);
    sound(m, r.mesh, name), assert.equal(r.info.lines, 2, `${name}: two lines`);
    for (const y of [-11.9, -6, 0.1, 7, 11.9]) {
      const d = deepest((x) => l.top(5 + x, y));
      near(d.most, 13.5, 0.01, `${name} ${profile}: its depth at ${y}`), near(d.at, 0, 0.03, `${name}: its middle at ${y}`);
    }
    for (const z of [4.3, 7, 9]) near(deepest((x) => l.side(-15 + x, z)).most, 11.5, 0.02, `${name}: the side, at ${z}`);
    for (const x of [-14, -10, -6.4]) near(deepest((z) => l.side(x, 10 + z)).most, 11.5, 0.02, `${name}: round the corner, at ${x}`);
    // (a V is half as wide halfway down, a U goes straight down)
    near(l.top(5.17, 0.1), profile === 'v' ? 13.925 : 13.595, 0.03, `${name} ${profile}: its side`), near(l.top(5.22, 0.1), 14, 0.001, `${name}: beside it`);
    kept(m, r.mesh, (p) => p[0] > 29.9);
  }
});
test('narrow and deep grooves are found too, on a coarse and on a fine mesh', { skip }, async () => {
  for (const [w, d] of [[0.1, 0.2], [0.1, 0.4], [0.2, 0.3], [0.3, 0.4], [0.3, 0.6]] as const) {
    const b = await bodies([block([5 - w / 2, -20, 14 - d], [5 + w / 2, 20, 20])]);
    for (const n of [0, 4]) {
      const m = finer(b.closed, n), r = await run('panellines', { ...line, depth: 0.7 }, m), l = look(r.mesh);
      sound(m, r.mesh, `${w} wide, ${d} deep`), assert.equal(r.info.lines, 1);
      for (const y of [-11.7, -6, 0.1, 7, 11.7]) near(deepest((x) => l.top(5 + x, y)).most, 13.3, 0.01, `${w} wide and ${d} deep, ${m.indices.length / 3} triangles, at ${y}`);
    }
  }
});
test('a groove at the bottom of a valley is a line, the valley itself is not', { skip }, async () => {
  // As under the doors of a car: both panels bend in towards the line, 45 degrees each.
  const valley = [-20, 20].flatMap((x): P3[] => [[x, 0, 12], [x, -2, 14], [x, 2, 14], [x, -2, 15], [x, 2, 15]]), groove = block([-20, -0.15, 11.75], [20, 0.15, 13]);
  const plain = await bodies([valley]), lined = await bodies([valley, groove]);
  await assert.rejects(run('panellines', { ...line, minWall: 0 }, plain.full), /No panel lines found/);
  // (as deep as asked from where the ball rests on both panels, 0.35 over the bottom of the valley)
  const r = await run('panellines', { ...line, depth: 0.8, minWall: 0 }, lined.full), l = look(r.mesh);
  assert.equal(r.info.lines, 1), sound(lined.full, r.mesh, 'valley');
  for (const x of [-18, -5, 3, 18]) near(deepest((y) => l.top(x, y)).most, 12.354 - 0.8, 0.03, `the line, at ${x}`);
});
test('the wall behind a line stays as thick as asked', { skip }, async () => {
  const b = await bodies([across]);
  const with1 = await run('panellines', { ...line, depth: 0.9 }, b.closed), l = look(with1.mesh);
  near(deepest((x) => l.top(5 + x, 1)).most, 13.1, 0.01, 'as deep as asked'), near(l.low(5, 1), 12.6, 0.01, 'half a millimetre behind it');
  assert.match(with1.says, /a layer of 0.5 mm was kept behind the panel lines/);
  const without1 = await run('panellines', { ...line, depth: 0.9, backing: false }, b.closed), k = look(without1.mesh);
  near(deepest((x) => k.top(5 + x, 1)).most, 13.3, 0.01, 'no deeper than the wall allows'), near(k.low(5, 1), 14 - WALL, 0.001, 'nothing added');
  assert.match(without1.says, /too thin to cut the panel lines as deep as asked/);
});
test('lines that cross, and a line all round a door, are cut whole', { skip }, async () => {
  const slot = (a: P3, c: P3) => block(a, c);
  const b = await bodies([slot([-8, 11.8, 3], [8, 13, 3.3]), slot([-8, 11.8, 11], [8, 13, 11.3]), slot([-8, 11.8, 3], [-7.7, 13, 11.3]), slot([7.7, 11.8, 3], [8, 13, 11.3]), slot([-8, 11.8, 7], [20, 13, 7.3])]);
  const r = await run('panellines', line, b.closed), l = look(r.mesh);
  sound(b.closed, r.mesh, 'door'), assert.equal(r.info.lines, 1);
  for (const x of [-7, -2, 3, 7]) for (const z of [3.15, 7.15, 11.15]) near(deepest((d) => l.side(x, z + d)).most, 11.5, 0.02, `at ${x}, ${z}`);
  for (const z of [4, 6, 6.7, 7.6, 9, 10.5]) for (const x of [-7.85, 7.85]) near(deepest((d) => l.side(x + d, z)).most, 11.5, 0.02, `at ${x}, ${z}`);
  near(deepest((d) => l.side(15, 7.15 + d)).most, 11.5, 0.02, 'out of the door');
});
test('a step, a corner, a small dent and a wide dip are no panel lines', { skip }, async () => {
  const b = await bodies([block([-10, 11.6, 4], [10, 13, 10]), block([15, -1, 13.8], [16, 0, 15]), block([-20, -5, 13.7], [-10, 5, 15])], [block([-25, 11, 2], [-20, 14, 12])]);
  await assert.rejects(run('panellines', line, b.closed), /No panel lines found/);
});
test('in a selection only its own lines are cut', { skip }, async () => {
  const b = await bodies([across, ...corner]);
  for (const m of [b.closed, b.open, b.skin]) {
    const faces: number[] = [];
    for (let t = 0; t < m.indices.length / 3; t++) if ([0, 1, 2].every((k) => point(m, m.indices[t * 3 + k]!)[2] > 13)) faces.push(t, 1);
    const r = await run('panellines', { ...line, faces, facesOf: m.indices.length / 3 }, m), l = look(r.mesh);
    near(deepest((x) => l.top(5 + x, 1)).most, 13.5, 0.01, 'the line across the roof'), near(deepest((x) => l.side(-15 + x, 7)).most, 11.8, 0.001, 'the line in the side stays');
  }
  await assert.rejects(run('panellines', { ...line, faces: [0, 1], facesOf: 5 }, b.closed), /no longer matches the model/);
});
test('panel lines stop at the masking tape; lines that are deep enough stay', { skip }, async () => {
  const b = await bodies([across]), tape: Tape = [{ at: [5, 3, 14], r: 2 }];
  for (const [name, m] of [['closed', b.closed], ['open', b.open], ['skin', b.skin]] as const) {
    const r = await run('panellines', line, m, tape), l = look(r.mesh);
    sound(m, r.mesh, name), near(lifted(m, r.mesh, tape), 0, 0.001, `${name}, under the tape`), assert.match(r.says, /stop at the masking tape/);
    near(deepest((x) => l.top(5 + x, -3)).most, 13.5, 0.01, `${name}, away from it`);
  }
  await assert.rejects(run('panellines', { ...line, depth: 0.15 }, b.closed), /as deep as that already/);
});
test('the preview marks the same lines, and gives places in them to snap to', { skip }, async () => {
  const b = await bodies([across]), m = b.closed;
  const r = await client.query('panelgrooves', m, { radius: 0.5, min: 0.03, shortest: 2, points: true }), v1 = r.value as { count: number; lines: number };
  assert.equal(v1.lines, 1), assert.ok(v1.count >= 2);
  const faces = new Uint8Array(r.buffers[0]!), pts = new Float32Array(r.buffers[1]!);
  assert.equal(faces.length, m.indices.length / 3), assert.ok(faces.some((f) => f));
  assert.ok(pts.length / 3 > 60);
  for (let i = 0; i < pts.length; i += 3) assert.ok(Math.abs(pts[i]! - 5) < 0.2 && pts[i + 2]! < 14.001, 'on the line');
});
