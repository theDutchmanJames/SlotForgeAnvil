'use strict';
// The lamps step ("lamps"), what fits in a lamp ("lampfit") and its glass ("lampglass"), on cars made here. Skipped when the engine is not built (npm run engine).
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
type Body = { positions: Float32Array; indices: Uint32Array };
type P3 = [number, number, number];
type Told = { made: boolean; notes: string[]; see: number; hole: boolean; floor: boolean; solid: boolean };
type Fit = { verdict: string; why: string; meets: string; left: number; deep: number; tip: P3; dir: P3 };

let built = true;
try {
  enginePath();
} catch {
  built = false;
}
const skip = !built && 'engine not built';
let engine: InstanceType<typeof EngineProcess>, client: InstanceType<typeof EngineClient>;
before(() => {
  if (!built) return;
  engine = new EngineProcess({ onData: (c) => client.receive(c), onExit: (why) => client.closed(why) });
  client = new EngineClient({ send: (b) => engine.send(b) });
});
after(async () => {
  if (!built) return;
  await client.quit();
  engine.stop();
});

const hulls = (list: P3[][]) => client.hulls(Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0))));
const box = (a: P3, b: P3): P3[] => [a[0], b[0]].flatMap((x) => [a[1], b[1]].flatMap((y) => [a[2], b[2]].map((z): P3 => [x, y, z])));
const LAMP = 9, UP = 14, NOSE = -64;
const ring = (r: number, x: number, y: number, z = UP, n = 40): P3[] => Array.from({ length: n }, (_, i) => [x, y + r * Math.cos((i * 2 * Math.PI) / n), z + r * Math.sin((i * 2 * Math.PI) / n)]);
const drum = (r: number, x0: number, x1: number, y: number, z = UP): P3[] => [...ring(r, x0, y, z), ...ring(r, x1, y, z)];
/** A plain car, its walls 1.6 (`thick`) unless solid, with a groove round each headlight; `on` is added to it, `off` taken away after that. */
async function car({ solid = false, on = [] as P3[][], off = [] as P3[][], groove = true, thick = 1.6 } = {}): Promise<Body> {
  const shell = (d: number): P3[][] => [box([NOSE + d, -26 + d, d ? -5 : 5], [64 - d, 26 - d, 22 - d]), [...box([-28 + d, -23 + d, 18], [36 - d, 23 - d, 20]), ...box([-10 + d, -17 + d, 18], [18 - d, 17 - d, 35 - d])]];
  let m = await client.union(await hulls(shell(0)));
  if (!solid) m = await client.subtract(m, await hulls(shell(thick)));
  if (groove) m = await client.union([await client.subtract(m, await hulls([1, -1].map((s) => drum(3.8, NOSE - 1, NOSE + 0.5, s * LAMP)))), ...(await hulls([1, -1].map((s) => drum(3.5, NOSE, NOSE + 0.8, s * LAMP))))]);
  if (on.length) m = await client.union([m, ...(await hulls(on))]);
  if (off.length) m = await client.subtract(m, await hulls(off));
  const r = await client.mesh(m);
  return { positions: Float32Array.from(r.positions), indices: r.triangles };
}
const cars = new Map<string, Promise<Body>>();
const kept = (key: string, make: () => Promise<Body>) => cars.get(key) ?? (cars.set(key, make()), cars.get(key)!);
const hollow = () => kept('hollow', () => car()), full = () => kept('full', () => car({ solid: true }));

const LED = { key: '3', d: 3, length: 5.5, collar: 3.8, collarLong: 1 };
const lamp = (make: string, more: object = {}, side: 1 | -1 = 1) => ({ id: side > 0 ? 'r' : 'l', name: 'Headlight', make, points: ring(3.5, NOSE, side * LAMP), normal: [-1, 0, 0], led: LED, lens: 3, ...more });
const both = (make: string, more: object = {}) => [lamp(make, more), lamp(make, more, -1)];
async function cut(body: Body, lamps: object[], sizes: object = {}, tape: { at: P3; r: number }[] = []) {
  const r = await client.step('lamps', { sizes, lamps }, tape, body) as Body & { info: { made: number; lamps: Told[] } };
  return { mesh: { positions: r.positions, indices: r.indices }, lamps: r.info.lamps, made: r.info.made };
}
const fits = async (body: Body, lamps: object[], more: object = {}) => ((await client.query('lampfit', body, { sizes: {}, leds: [LED], lamps, ...more })).value as { lamps: { off: boolean; lens: { largest: number }; leds: Record<'glass' | 'bare' | 'glow', Fit>[] }[] }).lamps;
async function glass(body: Body, lamps: object[], sizes: object = {}) {
  const q = await client.query('lampglass', body, { sizes, lamps }), parts = (q.value as { parts: { verts: number; tris: number; thick: number; thin: number; size: number[] }[] }).parts;
  const pos = new Float32Array(q.buffers[0]!), idx = new Uint32Array(q.buffers[1]!);
  return { parts, mesh: { positions: pos, indices: idx } };
}
/** Every edge has its opposite, by where the corners are. */
const closed = (m: Body) => {
  const at = new Map<string, number>(), id = Array.from({ length: m.positions.length / 3 }, (_, v) => {
    const k = m.positions.subarray(v * 3, v * 3 + 3).join();
    return at.get(k) ?? (at.set(k, at.size), at.size - 1);
  });
  const sum = new Map<string, number>();
  for (let e = 0; e < m.indices.length; e++) {
    const a = id[m.indices[e]!]!, b = id[m.indices[e % 3 === 2 ? e - 2 : e + 1]!]!, k = a < b ? `${a} ${b}` : `${b} ${a}`;
    sum.set(k, (sum.get(k) ?? 0) + (a < b ? 1 : -1));
  }
  return [...sum.values()].every((n) => n === 0);
};
/** Its shortest edge, by the numbers a file holds. */
const shortest = (m: Body) => {
  let least = Infinity;
  for (let e = 0; e < m.indices.length; e++) {
    const a = m.indices[e]! * 3, b = m.indices[e % 3 === 2 ? e - 2 : e + 1]! * 3;
    least = Math.min(least, Math.hypot(m.positions[a]! - m.positions[b]!, m.positions[a + 1]! - m.positions[b + 1]!, m.positions[a + 2]! - m.positions[b + 2]!));
  }
  return least;
};
const solidOf = (m: Body, by: P3 = [0, 0, 0]) => client.solid(Float64Array.from(m.positions, (x, i) => x + by[i % 3]!), m.indices);
const volume = async (m: Awaited<ReturnType<typeof solidOf>>) => (await client.info(m)).volume;
/** How much of a thing is inside the body while it comes in along `dir`. */
async function touches(body: Body, thing: Body, dir: P3) {
  const b = await solidOf(body);
  let most = 0;
  for (const s of [0, 0.1, 0.5, 1, 2, 4, 7]) most = Math.max(most, await volume(await client.intersect([b, await solidOf(thing, dir.map((x) => x * s) as P3)])));
  return most;
}

test('glass: a pocket with a ledge, open behind, and glass that goes in from the front', { skip }, async () => {
  const body = await hollow(), { mesh, lamps } = await cut(body, both('glass')), g = await glass(body, both('glass'));
  assert.ok(closed(mesh));
  for (const l of lamps) assert.deepEqual([l.made, l.notes, l.hole, l.solid], [true, [], false, false]);
  const ray = rayCaster(mesh.positions, mesh.indices);
  // (the floor of the ledge, 0.9 deep, and nothing in the middle before the back of the car)
  for (const s of [1, -1]) {
    assert.ok(Math.abs(ray([NOSE - 5, s * LAMP, UP + 3.2], [1, 0, 0]) - 5.9) < 0.05);
    assert.ok(ray([NOSE - 5, s * LAMP, UP], [1, 0, 0]) > 100);
  }
  assert.equal(g.parts.length, 2);
  for (const p of g.parts) assert.ok(Math.abs(p.thick - 0.8) < 0.03 && Math.abs(p.thin - 0.8) < 0.03 && Math.abs(p.size[0]! - 6.8) < 0.05, JSON.stringify(p));
  assert.ok(await touches(mesh, g.mesh, [-1, 0, 0]) < 1e-3);
});

test('an LED goes in from inside the car, the same left and right, and is held all round', { skip }, async () => {
  const body = await hollow();
  for (const make of ['led', 'glassled'] as const) {
    const list = both(make), fit = (await fits(body, list)).map((l) => l.leds[0]![make === 'led' ? 'bare' : 'glass']), { mesh, lamps } = await cut(body, list);
    assert.ok(closed(mesh));
    assert.deepEqual(lamps.map((l) => [l.made, l.notes]), [[true, []], [true, []]]);
    assert.ok(fit.every((f) => f.verdict === 'fits') && Math.abs(fit[0]!.left - fit[1]!.left) < 0.05 && Math.abs(fit[0]!.deep - fit[1]!.deep) < 0.05);
    const ray = rayCaster(mesh.positions, mesh.indices);
    for (const f of fit) {
      const [x, y, z] = f.tip, end = x + LED.length;
      const r = await client.mesh(await client.union(await hulls([drum(1.5, x, end, y, z), drum(1.9, end - 1, end, y, z)])));
      const led = { positions: Float32Array.from(r.positions), indices: r.triangles };
      assert.ok(await touches(mesh, led, [1, 0, 0]) < 2e-3, make);
      assert.ok(await volume(await client.intersect([await solidOf(mesh), await solidOf(led, [-0.1, 0, 0])])) > 0.1, 'its collar stops');
      for (let a = 0; a < 16; a++) {
        const d: P3 = [0, Math.cos((a * Math.PI) / 8), Math.sin((a * Math.PI) / 8)], s: P3 = [end - 1.3, y, z], in_ = ray(s, d);
        assert.ok(Math.abs(in_ - 1.6) < 0.05 && ray([s[0], y + d[1] * (in_ + 0.01), z + d[2] * (in_ + 0.01)], d) > 0.7, 'wall round it');
      }
    }
  }
});

test('glow leaves a thin whole skin, and the whole lamp can light up', { skip }, async () => {
  const body = await hollow(), was = rayCaster(body.positions, body.indices);
  for (const whole of [false, true]) {
    const { mesh, lamps } = await cut(body, both('glow', { whole })), ray = rayCaster(mesh.positions, mesh.indices);
    assert.ok(closed(mesh) && lamps.every((l) => l.made));
    for (const y of [-1.2, 0, 1.2, ...(whole ? [-3, 3] : [])]) {
      const out: P3 = [NOSE - 5, LAMP + y, UP], h = ray(out, [1, 0, 0]);
      assert.ok(Math.abs(h - was(out, [1, 0, 0])) < 1e-3, 'the outside stays');
      assert.ok(Math.abs(ray([NOSE - 5 + h + 0.001, LAMP + y, UP], [1, 0, 0]) - 0.4) < 0.03, 'skin');
    }
  }
});

test('the wall added behind a lamp is not to be seen through a slot beside it', { skip }, async () => {
  const slot = box([NOSE - 2, LAMP + 3.85, UP - 4], [NOSE + 3, LAMP + 7.3, UP + 4]), body = await kept('slot', () => car({ off: [slot] }));
  for (const make of ['glass', 'dent', 'lens']) {
    const { mesh, lamps } = await cut(body, [lamp(make)], { wall: 2 }), was = rayCaster(body.positions, body.indices), now = rayCaster(mesh.positions, mesh.indices);
    assert.ok(closed(mesh) && lamps[0]!.made);
    for (let z = -3.6; z < 3.7; z += 0.4)
      for (const y of [4, 5, 6, 7.2])
        for (const d of [0, 0.4, -0.6, -1.2, -1.9]) {
          const l = Math.hypot(1, d), s: P3 = [NOSE + 0.01, LAMP + y, UP + z], v: P3 = [1 / l, d / l, 0], a = was(s, v), b = now(s, v);
          // (what was free as far as 4 behind the outside still is)
          assert.ok(b > Math.min(a, 4 * l) - 0.01, `${make} ${y} ${z} ${d}: ${a} ${b}`);
        }
  }
});

test('a solid body gets blind pockets and holes', { skip }, async () => {
  const body = await full();
  for (const make of ['glass', 'glassled', 'led', 'lens', 'dent']) {
    const { mesh, lamps } = await cut(body, both(make)), ray = rayCaster(mesh.positions, mesh.indices);
    assert.ok(closed(mesh) && lamps.every((l) => l.made && l.solid), make);
    assert.deepEqual(lamps[0]!.notes, make === 'glass' ? ['solid'] : []);
    const h = ray([NOSE - 5, LAMP, UP], [1, 0, 0]);
    assert.ok(h > 5.2 && h < 13 && ray([NOSE - 4.999 + h, LAMP, UP], [1, 0, 0]) > 50, make);
  }
  assert.deepEqual((await cut(body, [lamp('glow')])).lamps[0]!.notes, ['glow']);
});

test('what is in the way behind a lamp is told, and it is left as it is', { skip }, async () => {
  const body = await hollow(), wall = await client.mesh(await client.union(await hulls([box([NOSE + 5, -20, 6], [NOSE + 9, 20, 19])])));
  const around = { positions: Array.from(wall.positions), indices: Array.from(wall.triangles) }, f = (await fits(body, [lamp('led')], { around }))[0]!.leds[0]!.bare;
  assert.deepEqual([f.verdict, f.why, f.meets], ['no', 'behind', 'chassis']);
  // Named by its number, as the app does it: the same answers and the same cut. Without it, or with it further back, another answer.
  const chassis: Body = { positions: Float32Array.from(wall.positions), indices: wall.triangles }, back: Body = { positions: chassis.positions.map((v, i) => (i % 3 ? v : v + 60)), indices: chassis.indices };
  const ask = { sizes: {}, leds: [LED], lamps: [lamp('led')] }, by = async (around?: Body) => (await client.query('lampfit', body, ask, around ? { others: { around } } : {})).value;
  assert.deepEqual(await by(chassis), (await client.query('lampfit', body, { ...ask, around })).value);
  assert.notDeepEqual(await by(chassis), await by());
  assert.deepEqual(await by(back), await by());
  const step = { sizes: {}, lamps: [lamp('led')] }, one = await client.step('lamps', step, [], body, { around: chassis }), two = await client.step('lamps', { ...step, around }, [], body);
  assert.deepEqual([one.info, Buffer.from(one.positions.buffer)], [two.info, Buffer.from(two.positions.buffer)]);
});

test('an LED on a door where no lamp is', { skip }, async () => {
  const body = await hollow(), list = [{ id: 'd', name: 'Light', make: 'led', at: [5, 26, 13], normal: [0, 1, 0], led: LED }], { mesh, lamps } = await cut(body, list);
  assert.ok(closed(mesh) && lamps[0]!.made);
  assert.ok(rayCaster(mesh.positions, mesh.indices)([5, 30, 13], [0, -1, 0]) > 20);
});

test('a lamp that is a hole is not cut, and its glass fills it', { skip }, async () => {
  const body = await kept('hole', () => car({ groove: false, off: [1, -1].map((s) => drum(3.5, NOSE - 1, NOSE + 5, s * LAMP)) })), { mesh, lamps, made } = await cut(body, both('glass')), g = await glass(body, both('glass'));
  assert.equal(made, 0);
  assert.deepEqual(lamps.map((l) => [l.made, l.hole, l.notes]), [[false, true, ['hole']], [false, true, ['hole']]]);
  assert.equal(g.parts.length, 2);
  assert.ok(g.parts.every((p) => Math.abs(p.thick - 0.8) < 0.05 && p.size[0]! > 6.5 && p.size[0]! < 7), JSON.stringify(g.parts));
  assert.ok(await touches(mesh, g.mesh, [-1, 0, 0]) < 1e-3);
});

test('tape keeps a lamp as it is, unless it is cut over the tape', { skip }, async () => {
  const body = await hollow(), tape = [{ at: [NOSE, LAMP, UP] as P3, r: 1 }];
  assert.deepEqual((await cut(body, both('glass'), {}, tape)).lamps.map((l) => [l.made, l.notes]), [[false, ['tape']], [true, []]]);
  assert.deepEqual((await cut(body, both('glass', { overTape: true }), {}, tape)).lamps.map((l) => [l.made, l.notes]), [[true, []], [true, []]]);
});

test('odd lamps get a note, never an error or an open body', { skip }, async () => {
  const body = await hollow(), odd: [object, string | null][] = [
    [lamp('glass', { points: ring(0.1, NOSE, LAMP) }), 'off'], [lamp('glass', { points: [] }), 'off'], [lamp('glass', { points: ring(3.5, NOSE, LAMP).map(() => [NOSE, LAMP, UP]) }), 'off'],
    [lamp('led', { points: ring(1, NOSE, LAMP) }), 'wide'], [lamp('lens', { lens: 9 }), 'lens'], [lamp('glass', { points: ring(3.5, NOSE - 60, LAMP) }), 'off'], [lamp('glass', { normal: [0, 0, 0] }), 'off'],
    [lamp('glass', { points: ring(3.5, NOSE, 25) }), null], [lamp('glassled', { points: ring(3.5, NOSE, LAMP, 21) }), null],
  ];
  for (const [l, note] of odd) {
    const { mesh, lamps } = await cut(body, [l]);
    assert.ok(closed(mesh), JSON.stringify(lamps));
    if (note) assert.deepEqual([lamps[0]!.made, lamps[0]!.notes], [false, [note]]);
    else assert.ok(lamps[0]!.made || lamps[0]!.notes.length, 'a lamp that is not cut has a note');
  }
  // (two lamps over each other, and sizes far too small and far too large)
  const beside = lamp('glass', { id: 'b', points: ring(3.5, NOSE, LAMP + 3) });
  assert.ok(closed((await cut(body, [lamp('glassled'), beside])).mesh));
  for (const n of [0, 500]) assert.ok(closed((await cut(body, both('glassled'), Object.fromEntries(['glass', 'room', 'glue', 'ledge', 'wall', 'holder', 'ledRoom', 'wires'].map((k) => [k, n])))).mesh));
});

test('lamps close beside each other keep a wall between them, and their glasses go in together', { skip }, async () => {
  // (each cut along its own way, so that they come towards each other deeper in)
  const body = await kept('plain', () => car({ groove: false })), at = (id: string, y: number, turn: number, make = 'glass') => lamp(make, { id, points: ring(3, NOSE, y), normal: [-1, turn, 0] });
  const list = [at('a', 5, -0.35), at('b', 11.1, 0.35)], { mesh, lamps } = await cut(body, list), a = (await glass(body, [list[0]!])).mesh;
  assert.ok(closed(mesh) && lamps.every((l) => l.made), JSON.stringify(lamps));
  const { parts, mesh: g } = await glass(body, list);
  assert.equal(parts.length, 2);
  const half = parts[0]!.tris * 3, one = { positions: g.positions, indices: g.indices.slice(0, half) }, two = { positions: g.positions, indices: g.indices.slice(half) };
  assert.ok(one.indices.length < g.indices.length && a.indices.length > 0);
  for (const by of [0, 0.15, 0.3]) assert.ok(await volume(await client.intersect([await solidOf(one, [0, by, 0]), await solidOf(two)])) < 1e-3, `${by} apart`);
  // The LED behind the glass comes where lampfit says, also when the pocket has given way to the lamp beside it.
  const lit = [at('a', 5, -0.35, 'glassled'), at('b', 11.1, 0.35, 'glassled')].map((l) => ({ ...l, led: { ...LED, d: 1.8, length: 3.5, collar: 2.5 } }));
  const told = (await fits(body, lit, { leds: [lit[0]!.led] })).map((l) => l.leds[0]!.glass), done = (await cut(body, lit)).lamps as (Told & { led: { tip: P3; dir: P3 } | null })[];
  for (const [i, l] of done.entries()) assert.ok(l.made && l.led && told[i]!.verdict !== 'no' && Math.hypot(...l.led.tip.map((v, k) => v - told[i]!.tip[k]!)) < 1e-3, JSON.stringify([l, told[i]]));
  // The same lamp twice, a lamp on another one, an LED by hand in a lamp with glass: only one is made.
  for (const other of [at('c', 5, -0.35), at('c', 6, -0.35), { id: 'c', name: 'LED', make: 'led', at: [NOSE, 5, UP], normal: [-1, 0, 0], led: LED }]) {
    const r = await cut(body, [list[0]!, other]);
    assert.ok(closed(r.mesh));
    assert.deepEqual(r.lamps.map((l) => [l.made, l.notes]), [[true, []], [false, ['beside']]]);
  }
});

test('an LED keeps its holder beside a light box, and one that has no room beside another is left out', { skip }, async () => {
  const body = await kept('plain', () => car({ groove: false })), at = (id: string, y: number, r: number, more: object = {}) => lamp('led', { id, points: ring(r, NOSE, y), ...more });
  for (const apart of [4.3, 4.6, 5.2]) {
    const list = [at('a', 9, 1.7), at('b', 9 + apart, 2.5, { whole: true })], { mesh, lamps } = await cut(body, list), ray = rayCaster(mesh.positions, mesh.indices);
    assert.ok(closed(mesh) && lamps[0]!.made && (lamps[1]!.made || lamps[1]!.notes.join() === 'beside'), JSON.stringify(lamps));
    for (let k = 0; k < 24; k++)
      for (const deep of [2.5, 3.5]) {
        const d: P3 = [0, Math.cos((k * Math.PI) / 12), Math.sin((k * Math.PI) / 12)], h = ray([NOSE + deep, 9, UP], d);
        assert.ok(h < 1.7 && ray([NOSE + deep, 9 + d[1] * (h + 0.01), UP + d[2] * (h + 0.01)], d) > 0.7, `${apart} ${k} ${deep}`);
      }
  }
  const near = await cut(body, [at('a', 9, 1.7), at('b', 12.5, 1.7)]);
  assert.deepEqual(near.lamps.map((l) => [l.made, l.notes]), [[true, []], [false, ['beside']]]);
  // (one under tape is not cut, so nothing gives way to it)
  const tape = [{ at: [NOSE, 9, UP] as P3, r: 1 }];
  assert.deepEqual((await cut(body, [at('a', 9, 1.7), at('b', 12.5, 1.7)], {}, tape)).lamps.map((l) => [l.made, l.notes]), [[false, ['tape']], [true, []]]);
  // Asked together, lampfit says what the step says.
  const told = (await client.query('lampfit', body, { sizes: {}, leds: [LED], lamps: [at('a', 9, 1.7), at('b', 12.5, 1.7)], together: true })).value as { lamps: { made: boolean; notes: string[] }[] };
  assert.deepEqual(told.lamps.map((l) => [l.made, l.notes]), [[true, []], [false, ['beside']]]);
});

test('a rim that slopes away from the lamp stays whole; a thin wall round it goes all round', { skip }, async () => {
  // A round lamp of flat facets that stands 0.8 out of the nose, once with a rim that slopes back, once with a wall of 0.2.
  const points = (s: number) => ring(3.5, NOSE - 0.8, s * LAMP), list = [1, -1].map((s) => lamp('glass', { points: points(s) }, s as 1 | -1));
  const heights = (m: Body, r: number) => { const ray = rayCaster(m.positions, m.indices); return Array.from({ length: 180 }, (_, i) => ray([NOSE - 5, LAMP + r * Math.cos(i * Math.PI / 90 + 0.01), UP + r * Math.sin(i * Math.PI / 90 + 0.01)], [1, 0, 0]) - 5); };
  for (const [n, wide] of [[26, 4.3], [31, 4.2], [24, 4.4]] as const) {
    const body = await car({ groove: false, on: [1, -1].map((s) => [...ring(3.64, NOSE - 0.8, s * LAMP, UP, n), ...ring(wide, NOSE, s * LAMP, UP, n)]) }), { mesh, made } = await cut(body, list);
    assert.equal(made, 2), assert.ok(closed(mesh));
    for (const r of [3.7, 3.85, 4]) assert.deepEqual(heights(mesh, r).map((h, i) => Math.abs(h - heights(body, r)[i]!) < 1e-3).filter((same) => !same), [], `a rim of ${n} facets, ${wide} wide, at ${r}`);
  }
  const body = await car({ groove: false, on: [1, -1].map((s) => drum(3.7, NOSE - 0.8, NOSE + 0.5, s * LAMP)) }), { mesh } = await cut(body, list);
  assert.ok(closed(mesh));
  for (const h of heights(mesh, 3.62)) assert.ok(h > -0.15, `the thin wall is gone: ${h}`);
});

test('no floor is left too thin without a word', { skip }, async () => {
  // A thin body with something close behind it: nothing, or hardly anything, may be added there.
  const body = await kept('thin', () => car({ thick: 0.8, groove: false }));
  for (const gap of [0.15, 0.4]) {
    const wall = await client.mesh(await client.union(await hulls([box([NOSE + 0.8 + gap, -20, 6], [NOSE + 9, 20, 19])]))), around = { positions: Array.from(wall.positions), indices: Array.from(wall.triangles) };
    for (const make of ['glass', 'glassled', 'lens']) {
      const r = await client.step('lamps', { sizes: {}, lamps: [lamp(make)], around }, [], body) as Body & { info: { lamps: Told[] } }, l = r.info.lamps[0]!, ray = rayCaster(r.positions, r.indices);
      assert.ok(closed(r));
      let least = Infinity;
      for (let a = 0; a < 24; a++) for (const q of make === 'lens' ? [0, 1.2] : [3.1]) {
        const y = LAMP + q * Math.cos((a * Math.PI) / 12), z = UP + q * Math.sin((a * Math.PI) / 12), h = ray([NOSE - 5, y, z], [1, 0, 0]);
        least = Math.min(least, h > 20 ? 0 : ray([NOSE - 4.999 + h, y, z], [1, 0, 0]));
      }
      assert.ok(least > 0.38 || (l.made ? least > 0.25 && l.notes.includes('thin') : l.notes.join() === 'thin'), `${make} ${gap}: ${least} ${JSON.stringify(l)}`);
    }
  }
});

test('glass that nothing is to be seen through says so', { skip }, async () => {
  const { lamps } = await cut(await hollow(), [lamp('glass', { points: ring(0.55, NOSE, 0) })]);
  assert.deepEqual([lamps[0]!.made, lamps[0]!.see, lamps[0]!.notes], [true, 0, ['shut']]);
});

test('glass fills a hollow down to its floor, level with the body', { skip }, async () => {
  const body = await kept('sunk', () => car({ solid: true, groove: false, off: [1, -1].map((s) => drum(3.5, NOSE - 1, NOSE + 5, s * LAMP)) })), { mesh, made } = await cut(body, both('glass')), g = await glass(body, both('glass'));
  assert.equal(made, 0);
  assert.equal(g.parts.length, 2);
  const ray = rayCaster(g.mesh.positions, g.mesh.indices), h = ray([NOSE - 5, LAMP, UP], [1, 0, 0]), t = ray([NOSE - 4.999 + h, LAMP, UP], [1, 0, 0]);
  assert.ok(Math.abs(h - 5) < 0.1 && t > 4.7 && t < 4.95, `${h} ${t}`);
  assert.ok(await touches(mesh, g.mesh, [-1, 0, 0]) < 1e-3);
});

test('a damaged lamp or chassis stops neither the engine nor the lamps beside it', { skip }, async () => {
  const body = await hollow(), good = lamp('glass', {}, -1), pts = ring(3.5, NOSE, LAMP);
  const bad: unknown[] = [null, lamp('glass', { points: [[], ...pts] }), lamp('glass', { points: [...pts, [NOSE, null, UP]] }), lamp('glass', { points: pts.map((p) => p.slice(0, 2)) }), lamp('glass', { normal: [null, 0, 0] }), lamp('glass', { points: 5 })];
  for (const l of bad) {
    const r = await cut(body, [l as object, good]);
    assert.ok(closed(r.mesh) && r.made === 1 && r.lamps.some((x) => x.made && !x.notes.length), JSON.stringify([l, r.lamps]).slice(0, 300));
    await fits(body, [l as object, good]);
    assert.equal((await glass(body, [l as object, good])).parts.length, 1);
  }
  for (const more of [{ id: 7 }, { name: null }, { whole: null }, { aim: null }, { led: null }, { tilt: null }]) assert.ok((await cut(body, [lamp('led', more)])).lamps[0]!.made, JSON.stringify(more));
  for (const around of [{}, null, { positions: [], indices: [] }, { positions: [0, 0, 0], indices: [0, 1, 99] }, { positions: [null, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }]) {
    assert.ok(((await client.step('lamps', { sizes: {}, lamps: [good], around }, [], body)) as unknown as { info: { made: number } }).info.made === 1);
    await fits(body, [good], { around });
  }
});

test('the same lamps give the same triangles in the same order every time', { skip }, async () => {
  const body = await kept('plain', () => car({ groove: false })), makes = ['glass', 'led', 'glassled', 'lens', 'dent', 'glow'];
  const small = { ...LED, d: 1.8, length: 3.5, collar: 2.5 }, list = [-20, -12, -4, 4, 12, 20].map((y, i) => lamp(makes[i]!, { id: `l${i}`, points: ring(2.2, NOSE, y), led: small, lens: 2 }));
  const first = (await cut(body, list)).mesh, other = await full();
  for (let n = 0; n < 6; n++) {
    // (the engine remembers what it cut on a body, until it is asked about another one)
    if (n) await fits(other, []);
    const now = (await cut(body, list)).mesh;
    assert.ok(Buffer.compare(Buffer.from(first.positions.buffer, first.positions.byteOffset, first.positions.byteLength), Buffer.from(now.positions.buffer, now.positions.byteOffset, now.positions.byteLength)) === 0);
    assert.deepEqual(now.indices, first.indices);
  }
});

test('what was asked before never changes an answer', { skip }, async () => {
  const body = await kept('plain', () => car({ groove: false })), other = await full(), small = { ...LED, key: '1.8', d: 1.8, length: 3.5, collar: 2.5 };
  const wall = await client.mesh(await client.union(await hulls([box([NOSE + 8, -20, 6], [NOSE + 12, 20, 19])]))), around = { positions: Array.from(wall.positions), indices: Array.from(wall.triangles) };
  const at = (id: string, y: number, more: object = {}, make = 'glassled') => lamp(make, { id, points: ring(3, NOSE, y), ...more }), two = [at('a', 5), at('b', 11.3)];
  const asked: { sizes?: object; leds?: object[]; lamps: object[]; around?: object }[] = [
    { lamps: two }, { lamps: two, leds: [small] }, { lamps: two, around }, { lamps: two, sizes: { glass: 1.4 } }, { lamps: two, sizes: { wires: 60 } }, { lamps: two, sizes: { holder: 1.5, ledRoom: 0.3 } }, { lamps: [two[0]!] }, { lamps: [two[1]!, two[0]!] },
    { lamps: [at('a', 5, { whole: true }), two[1]!] }, { lamps: [at('a', 5, { tilt: 15 }), at('b', 11.3, { make: 'led' })] }, { lamps: [at('a', 5, { led: small }), two[1]!] }, { lamps: two, sizes: { wheel: 40 } },
  ];
  const mark = (m: Body) => Buffer.concat([m.positions, m.indices].map((x) => Buffer.from(x.buffer, x.byteOffset, x.byteLength))).toString('latin1');
  const all = async (q: (typeof asked)[number]) => {
    const p = { sizes: {}, leds: [LED], ...q }, fit = await client.query('lampfit', body, p), r = await client.step('lamps', p, [], body) as Body & { info: object }, g = await client.query('lampglass', body, p);
    return [JSON.stringify([fit.value, r.info, g.value]), mark(r), ...g.buffers.map((b) => Buffer.from(b).toString('latin1'))];
  };
  const alone: string[][] = [];
  for (const q of asked) {
    await fits(other, []);
    alone.push(await all(q));
  }
  for (const turn of [0, 1])
    for (const [i, q] of (turn ? [...asked.entries()].reverse() : [...asked.entries()])) assert.ok((await all(q)).every((x, k) => x === alone[i]![k]), `question ${i}, round ${turn}`);
});

test('a wall that is thin only at the mouth of the hole is told too', { skip }, async () => {
  // A shallow groove 0.25 beside the hole: deeper in the wall is whole again.
  const body = await kept('mouth', () => car({ groove: false, off: [box([NOSE - 2, LAMP + 1.85, UP - 4], [NOSE + 0.6, LAMP + 5, UP + 4])] })), list = [lamp('led', { points: ring(1.75, NOSE, LAMP) })];
  const { mesh, lamps } = await cut(body, list);
  assert.ok(closed(mesh));
  assert.deepEqual([lamps[0]!.made, lamps[0]!.notes, (await fits(body, list))[0]!.leds[0]!.bare.verdict], [true, ['holder'], 'fits']);
  assert.deepEqual((await cut(await kept('plain', () => car({ groove: false })), list)).lamps[0]!.notes, []);
});

test('no triangle of a glass is so small that a file rounds its corners to one spot', { skip }, async () => {
  // Outlines as a search gives them: with a corner turned in, and with spots a few thousandths of a millimetre apart.
  const bent: P3[] = ([[-3.5, -3], [3.5, -3], [3.5, 3], [0.5, 3], [0.5, 0.5], [-3.5, 0.5]] as [number, number][]).flatMap(([y, z], i, all): P3[] => {
    const [v, w] = all[(i + 1) % all.length]!;
    return [0, 1e-6, 0.002, 0.25, 0.2503, 0.5, 0.9999].map((t): P3 => [NOSE, LAMP + y + (v - y) * t, UP + z + (w - z) * t]);
  });
  const plain = await kept('plain', () => car({ groove: false })), hole = await kept('hole', () => car({ groove: false, off: [1, -1].map((s) => drum(3.5, NOSE - 1, NOSE + 5, s * LAMP)) }));
  for (const [body, list, sizes] of [
    [plain, [lamp('glass', { points: bent })], {}], [plain, [lamp('glass', { points: bent })], { glass: 2 }], [plain, [lamp('glass', { points: bent, normal: [-1, 0.5, 0.2] })], {}],
    [plain, [lamp('glass', { id: 'a', points: ring(3, NOSE, 5) }), lamp('glass', { id: 'b', points: ring(3, NOSE, 10.7) })], {}], [await hollow(), both('glass'), {}], [hole, both('glass'), {}],
  ] as [Body, object[], object][]) {
    const { parts, mesh } = await glass(body, list, sizes);
    assert.ok(parts.length === list.length && closed(mesh) && await volume(await solidOf(mesh)) > 5, 'whole, its outside out');
    assert.ok(shortest(mesh) > 0.02, `${shortest(mesh)} ${JSON.stringify(parts)}`);
  }
});

test('an LED comes through the floor of a hollow, and a hole into the car has none', { skip }, async () => {
  const cups = [1, -1].map((s) => drum(3.5, NOSE - 1, NOSE + 5, s * LAMP)), body = await kept('cups', () => car({ groove: false, on: [1, -1].map((s) => drum(4.7, NOSE, NOSE + 6.2, s * LAMP)), off: cups }));
  for (const make of ['led', 'glassled', 'glow'] as const) {
    const list = both(make), fit = await fits(body, list) as unknown as { hole: boolean; floor: boolean; leds: Record<'glass' | 'bare' | 'glow', Fit>[] }[], { mesh, lamps } = await cut(body, list), ray = rayCaster(mesh.positions, mesh.indices);
    assert.ok(closed(mesh));
    assert.deepEqual(lamps.map((l) => [l.made, l.hole, l.floor, l.notes]), [[true, true, true, []], [true, true, true, []]], make);
    for (const [i, s] of [1, -1].entries()) {
      const f = fit[i]!, v = f.leds[0]![make === 'led' ? 'bare' : make === 'glow' ? 'glow' : 'glass'];
      assert.deepEqual([f.hole, f.floor, v.verdict], [true, true, 'fits']);
      assert.ok(Math.abs(v.tip[0] - NOSE - 5 - (make === 'glow' ? 0.4 : 0)) < 0.05, `its tip comes to the floor: ${v.tip}`);
      const h = ray([NOSE - 5, s * LAMP, UP], [1, 0, 0]);
      assert.ok(make === 'glow' ? Math.abs(h - 10) < 0.02 : h > 100, `${make} ${h}`);
      // (the hollow itself stays as it is, and there is a holder round the LED)
      for (const q of [2.6, 3.2]) assert.ok(Math.abs(ray([NOSE - 5, s * LAMP, UP + q], [1, 0, 0]) - 10) < 0.02);
      assert.ok(ray([NOSE + 8, s * LAMP, UP], [0, 0, 1]) < 1.7);
    }
  }
  const whole = await cut(body, both('glass')), g = await glass(whole.mesh, both('glass'));
  assert.deepEqual(whole.lamps.map((l) => [l.made, l.floor, l.notes]), [[false, true, ['hole']], [false, true, ['hole']]]);
  // The glass of one with an LED goes in, and ends where the LED begins.
  const lit = await cut(body, both('glassled'));
  assert.ok(rayCaster(g.mesh.positions, g.mesh.indices)([NOSE + 1, LAMP, UP], [1, 0, 0]) > 3.7 && await touches(lit.mesh, g.mesh, [-1, 0, 0]) < 1e-3);
  assert.deepEqual((await cut(body, both('lens'))).lamps.map((l) => [l.made, l.notes]), [[false, ['hole']], [false, ['hole']]]);
  // Through into the car, and one with a slot in its side: holes.
  const hole = await kept('hole', () => car({ groove: false, off: [1, -1].map((s) => drum(3.5, NOSE - 1, NOSE + 5, s * LAMP)) })), slot = await car({ groove: false, on: [drum(4.7, NOSE, NOSE + 6.2, LAMP)], off: [cups[0]!, box([NOSE + 3.2, LAMP - 8, UP - 1.5], [NOSE + 4.8, LAMP + 8, UP + 1.5])] });
  for (const [b, l] of [[hole, both('led')], [slot, [lamp('led')]]] as [Body, object[]][]) {
    assert.deepEqual((await cut(b, l)).lamps.map((x) => [x.made, x.hole, x.floor, x.notes]), l.map(() => [false, true, false, ['hole']]));
    assert.ok((await fits(b, l)).every((x) => x.leds[0]!.bare.why === 'hole' && x.leds[0]!.glass.why === 'hole'));
  }
});

test('low on the nose the floor behind the glass is whole along its lower edge', { skip }, async () => {
  // Behind it the car is open below: from under the track one could look at the wall there, but nobody does.
  const body = await kept('low', () => car({ thick: 1, groove: false })), low = ring(2.6, NOSE, LAMP, 8.2);
  for (const make of ['glass', 'glassled']) {
    const { mesh, lamps } = await cut(body, [lamp(make, { points: low, led: { ...LED, d: 1.8, length: 3.5, collar: 2.5 } })]), ray = rayCaster(mesh.positions, mesh.indices);
    assert.ok(closed(mesh));
    assert.deepEqual([lamps[0]!.made, lamps[0]!.notes], [true, []], make);
    for (let k = 0; k < 24; k++) {
      const y = LAMP + 2.3 * Math.cos((k * Math.PI) / 12), z = 8.2 + 2.3 * Math.sin((k * Math.PI) / 12), h = ray([NOSE - 5, y, z], [1, 0, 0]);
      assert.ok(Math.abs(h - 5.9) < 0.05 && ray([NOSE - 4.999 + h, y, z], [1, 0, 0]) > 0.5, `${make} ${k}: ${h}`);
    }
  }
});
