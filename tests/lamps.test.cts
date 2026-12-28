'use strict';
// The lamps the engine finds by itself ("lampset"), on cars made here. Skipped when the engine is not built (npm run engine).
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
type LampSet = import('../src/geometry/trace.ts').LampSet;
type WindowSet = import('../src/geometry/trace.ts').WindowSet;
type Body = { positions: Float32Array; indices: Uint32Array };
type P3 = [number, number, number];
type Shape = [number, number][];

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

const round = (r: number): Shape => Array.from({ length: 40 }, (_, i) => [r * Math.cos((i * Math.PI) / 20), r * Math.sin((i * Math.PI) / 20)]);
const block = (w: number, h: number): Shape => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
/** Pointed towards the middle of the car. */
const swept = (w: number, h: number): Shape => [[-w / 2, h / 6], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
/** Every side moved out by the same. */
const grown = (s: Shape, by: number): Shape => {
  const lines = s.map(([a, b], i) => {
    const [c, d] = s[(i + 1) % s.length]!, l = Math.hypot(c - a, d - b), n = [(d - b) / l, (a - c) / l];
    return [n[0]!, n[1]!, n[0]! * a + n[1]! * b + by];
  });
  return lines.map(([a, b, c], i) => {
    const [d, e, f] = lines[(i + s.length - 1) % s.length]!, k = a! * e! - b! * d!;
    return [(c! * e! - b! * f!) / k, (a! * f! - c! * d!) / k];
  });
};

/** A shape on a flat of the car: a (outwards along y) and b (up) from the middle, on the flat that faces `turn` degrees out of straight ahead or back. */
interface Put { end: -1 | 1; y: number; z: number; shape: Shape; turn?: number; kind?: 'groove' | 'raised' | 'hole'; sides?: (1 | -1)[] }
const solid = (p: Put, side: number, s: Shape, out: number, back: number): P3[] => {
  const t = ((p.turn ?? 0) * Math.PI) / 180, X = p.end * (64 - (p.turn ? 5 : 0));
  return s.flatMap(([a, b]) => [out, -back].map((d): P3 => [X + p.end * (d * Math.cos(t) - a * Math.sin(t)), side * (p.y + a * Math.cos(t) + d * Math.sin(t)), p.z + b]));
};
/** A plain car: a body with cut corners, a cabin, and what is put on it; `later` is put on when the rest is done (inside another shape). */
async function solidWith(puts: Put[], later: Put[] = []) {
  const hulls = (list: P3[][]) => client.hulls(Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0))));
  // (at the nose corners 10 long and 10 wide taken off: they face 45 degrees out)
  const body = [5, 22].flatMap((z) => [-1, 1].flatMap((x) => [-1, 1].flatMap((y): P3[] => [[x * 64, y * (x < 0 ? 17 : 25), z], [x * (x < 0 ? 54 : 62), y * 27, z]])));
  const cabin = [-1, 1].flatMap((y): P3[] => [[-28, y * 23, 20], [36, y * 23, 20], [-10, y * 17, 35], [18, y * 17, 35]]);
  let m = await client.union(await hulls([body, cabin]));
  for (const some of [puts, later]) {
    const on: P3[][] = [], off: P3[][] = [], back: P3[][] = [];
    for (const p of some)
      for (const side of p.sides ?? [1, -1]) {
        if (p.kind === 'raised') on.push(solid(p, side, p.shape, 0.6, 2));
        else off.push(solid(p, side, p.kind === 'hole' ? p.shape : grown(p.shape, 0.35), 2, p.kind === 'hole' ? 5 : 0.6));
        if (!p.kind || p.kind === 'groove') back.push(solid(p, side, p.shape, 0, 2));
      }
    if (on.length) m = await client.union([m, ...(await hulls(on))]);
    if (off.length) m = await client.subtract(m, await hulls(off));
    if (back.length) m = await client.union([m, ...(await hulls(back))]);
  }
  return m;
}
const meshOf = async (m: Awaited<ReturnType<typeof solidWith>>): Promise<Body> => {
  const r = await client.mesh(m);
  return { positions: Float32Array.from(r.positions), indices: r.triangles };
};
const carWith = async (puts: Put[], later: Put[] = []) => meshOf(await solidWith(puts, later));
const lampsOf = async (m: Body) => ((await client.query('lampset', m, {})).value as LampSet).lamps;
const moved = (m: Body, f: (p: P3) => P3): Body => {
  const positions = new Float32Array(m.positions.length);
  for (let i = 0; i < positions.length; i += 3) positions.set(f([m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!]), i);
  return { positions, indices: m.indices };
};
const said = (l: LampSet['lamps']) => JSON.stringify(l.map((x) => [x.id, x.name, x.sure, x.why, x.size, x.centre]));
const mains = (l: LampSet['lamps'], role: string) => l.filter((x) => x.role === role);

const HEAD: Put = { end: -1, y: 11, z: 15, shape: round(3) };
const TAIL: Put = { end: 1, y: 17, z: 15, shape: block(11, 3.4) };
const SWEPT: Put = { end: -1, y: 22, z: 15.5, shape: swept(10, 5), turn: 45 };

test('Lamps: round, long and swept ones, in pairs, sure, on their own edge, the same outline on both sides', { skip }, async () => {
  for (const [front, size, area] of [[HEAD, 6, 28.3], [SWEPT, 10.5, 33]] as const) {
    const lamps = await lampsOf(await carWith([front, TAIL]));
    assert.deepEqual(lamps.map((l) => [l.role, l.side]).sort(), [['headlamp', 'left'], ['headlamp', 'right'], ['taillamp', 'left'], ['taillamp', 'right']], said(lamps));
    for (const l of lamps) {
      const p = l.role === 'headlamp' ? front : TAIL, twin = lamps.find((x) => x.id === l.twin)!;
      assert.ok(l.sure && !l.why, said([l]));
      assert.ok(Math.abs(l.centre[2] - p.z) < 0.8 && Math.abs(Math.abs(l.centre[1]) - p.y) < 0.8, said([l]));
      const [s, a] = l.role === 'headlamp' ? [size, area] : [11.3, 37.4];
      assert.ok(Math.abs(l.size - s) < 1.3 && Math.abs(l.area / a - 1) < 0.25, `${said([l])} ${l.area}`);
      assert.ok(l.clean.points.length >= 6 && l.clean.within > 0.9);
      const mirror = twin.clean.points.map(([x, y, z]) => [x, -y, z]);
      for (const [x, y, z] of l.clean.points) assert.ok(Math.min(...mirror.map((q) => Math.hypot(q[0]! - x, q[1]! - y, q[2]! - z))) < 0.3, 'mirrored');
    }
  }
});

test('Lamps: a number plate and a grille are none, and neither is a plain car', { skip }, async () => {
  const plate: Put = { end: 1, y: 0, z: 12, shape: block(15, 4), kind: 'raised', sides: [1] };
  const grille: Put[] = [{ end: -1, y: 0, z: 14, shape: block(22, 5), kind: 'hole', sides: [1] }, ...[-8, -4, 0, 4, 8].map((y): Put => ({ end: -1, y, z: 14, shape: block(0.8, 5.4), kind: 'groove', sides: [1] }))];
  assert.deepEqual(await lampsOf(await carWith([])), []);
  const none = await lampsOf(await carWith([plate, ...grille]));
  assert.equal(none.filter((l) => l.sure || l.role === 'headlamp' || l.role === 'taillamp').length, 0, said(none));
  const both = await lampsOf(await carWith([plate, { ...HEAD, y: 15, shape: round(2) }, TAIL, { ...grille[0]!, shape: block(16, 5) }]));
  assert.equal(mains(both, 'headlamp').length, 2, said(both));
  assert.equal(mains(both, 'taillamp').length, 2, said(both));
  assert.ok(both.filter((l) => l.sure).every((l) => Math.abs(l.centre[1]) > 6), said(both));
});

test('Lamps: one on one side only, and one alone in the middle, are never sure', { skip }, async () => {
  const one = await lampsOf(await carWith([{ ...HEAD, sides: [1] }, TAIL]));
  const head = mains(one, 'headlamp');
  assert.ok(head.length === 1 && !head[0]!.sure && !head[0]!.twin && head[0]!.side === 'right' && /right side/.test(head[0]!.why!), said(one));
  const middle = await lampsOf(await carWith([{ ...HEAD, y: 0, sides: [1] }]));
  assert.ok(middle.length === 1 && middle[0]!.side === 'centre' && !middle[0]!.sure && middle[0]!.why, said(middle));
});

test('Lamps: one that is a hollow on the model already is told so', { skip }, async () => {
  const lamps = await lampsOf(await carWith([{ ...HEAD, kind: 'hole' }, TAIL]));
  assert.deepEqual(lamps.map((l) => [l.role, l.hollow]), [['headlamp', true], ['headlamp', true], ['taillamp', false], ['taillamp', false]], said(lamps));
});

test('Lamps: any size, moved and turned a little: the same lamps', { skip }, async () => {
  const car = await carWith([HEAD, TAIL]);
  const turn = Math.PI / 180;
  const ways: [string, number, (p: P3) => P3][] = [
    ['tiny', 0.01, ([x, y, z]) => [x * 0.01, y * 0.01, z * 0.01]],
    ['huge', 40, ([x, y, z]) => [x * 40, y * 40, z * 40]],
    ['moved', 1, ([x, y, z]) => [x + 80, y - 35, z + 12]],
    ['turned', 1, ([x, y, z]) => [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn), z]],
  ];
  for (const [name, k, f] of ways) {
    const l = await lampsOf(moved(car, f));
    assert.ok(l.length === 4 && l.every((x) => x.sure), `${name}: ${said(l)}`);
    assert.ok(Math.abs(mains(l, 'headlamp')[0]!.size / k - 6) < 1, `${name}: ${said(l)}`);
  }
});

test('Lamps: an empty model is refused plainly; one with holes, broken triangles or no thickness never stops the engine', { skip }, async () => {
  await assert.rejects(lampsOf({ positions: new Float32Array(0), indices: new Uint32Array(0) }), /empty/);
  const car = await carWith([HEAD, TAIL]);
  const open: Body = { positions: car.positions, indices: car.indices.filter((_, i) => Math.floor(i / 3) % 7 !== 0) };
  assert.ok(Array.isArray(await lampsOf(open)));
  const flipped: Body = { positions: car.positions, indices: car.indices.map((v, i) => (Math.floor(i / 3) % 5 ? v : car.indices[i - (i % 3)]!)) };
  assert.ok(Array.isArray(await lampsOf(flipped)));
  for (const flat of [moved(car, ([x, y]) => [x, y, 0]), moved(car, ([x, , z]) => [x, 0, z]), { positions: Float32Array.from([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: Uint32Array.from([0, 1, 2]) }]) {
    // (an answer, or a plain refusal)
    const r = await lampsOf(flat).catch((e: Error) => e);
    assert.ok(r instanceof Error ? /body|car|model/i.test(r.message) : r.length === 0);
  }
  assert.equal((await lampsOf(car)).length, 4, 'and it still works after that');
});

test('Lamps: the other shapes of the windows have the same lamps, each once', { skip }, async () => {
  const car = await carWith([HEAD, TAIL]);
  const lamps = await lampsOf(car);
  const { others } = (await client.query('windowset', car, {})).value as WindowSet;
  const there = others.filter((o) => o.role === 'headlamp' || o.role === 'taillamp');
  assert.deepEqual(there.map((o) => [o.id, o.twin, o.role, o.name, o.sure, o.loop]), lamps.map((o) => [o.id, o.twin, o.role, o.name, o.sure, o.loop]));
  for (const o of others) if (!there.includes(o)) assert.ok(there.every((l) => Math.hypot(...l.centre.map((x, k) => x - o.centre[k]!)) > 2), `${o.id} lies on a lamp`);
  assert.ok(there.every((o) => o.glass));
});

const LOW: Put = { end: -1, y: 22, z: 10, shape: block(6, 2.2), turn: 45 };
const turned = (m: Body, degrees: number) => {
  const c = Math.cos((degrees * Math.PI) / 180), s = Math.sin((degrees * Math.PI) / 180);
  return moved(m, ([x, y, z]) => [x * c - y * s, x * s + y * c, z]);
};
/** Farthest a point of the one lies from the points of the other. */
const farthest = (a: number[][], b: number[][]) => Math.max(...a.map((p) => Math.min(...b.map((q) => Math.hypot(p[0]! - q[0]!, p[1]! - q[1]!, p[2]! - q[2]!)))));

test('Lamps: a car that stands a little askew has the same lamps, each outline on its own side', { skip }, async () => {
  const car = await carWith([HEAD, TAIL]);
  for (const by of [-3, -1, 1, 3]) {
    const lamps = await lampsOf(turned(car, by));
    assert.ok(lamps.length === 4 && lamps.every((l) => l.sure || Math.abs(by) > 1), `${by}: ${said(lamps)}`);
    for (const l of lamps) assert.ok(farthest(l.clean.points, l.loop) < 0.45, `${by} ${l.id}: ${farthest(l.clean.points, l.loop)}`);
    // (as if straight again: the round one is round, and where it was put)
    for (const l of turned({ positions: Float32Array.from(mains(lamps, 'headlamp').flatMap((x) => x.clean.points).flat()), indices: new Uint32Array(0) }, -by).positions.reduce<number[][]>((a, v, i) => (i % 3 ? a[a.length - 1]!.push(v) : a.push([v]), a), [])) {
      const from = Math.hypot(Math.abs(l[1]!) - HEAD.y, l[2]! - HEAD.z);
      assert.ok(from > 2.6 && from < 3.6, `${by}: ${from}`);
    }
  }
});

test('Lamps: a pair that is not the same on both sides is told, and never sure', { skip }, async () => {
  for (const left of [block(10, 3.4), block(9.4, 3), block(8.5, 3.4), block(11, 2.6), swept(11, 5)]) {
    const lamps = await lampsOf(await carWith([HEAD, { ...TAIL, sides: [1] }, { ...TAIL, shape: left, sides: [-1] }]));
    const tail = mains(lamps, 'taillamp');
    assert.ok(tail.length === 2 && tail.every((l) => !l.sure && /two sides/.test(l.why!)), said(lamps));
    assert.ok(mains(lamps, 'headlamp').every((l) => l.sure), said(lamps));
  }
});

test('Lamps: a low one in front has its own name, and leaves the others their ids in the windows', { skip }, async () => {
  const car = await carWith([HEAD, LOW, TAIL]);
  const lamps = await lampsOf(car);
  const low = lamps.filter((l) => l.role === 'frontlamp');
  assert.ok(low.length === 2 && low.every((l) => !l.sure && l.why), said(lamps));
  const { others } = (await client.query('windowset', car, {})).value as WindowSet;
  const main = lamps.filter((l) => l.role === 'headlamp' || l.role === 'taillamp');
  assert.equal(main.length, 4, said(lamps));
  assert.deepEqual(others.filter((o) => o.role !== 'other').map((o) => [o.id, o.role, o.centre]), main.map((l) => [l.id, l.role, l.centre]));
});

test('Lamps: of two parts side by side the larger is the lamp, and every other edge holds it or lies in it', { skip }, async () => {
  const outer: Put = { end: 1, y: 20, z: 15, shape: block(8, 5) }, inner: Put = { end: 1, y: 12.4, z: 15, shape: block(5, 4) };
  const car = await carWith([HEAD, outer, inner]);
  for (const by of [0, 1, -1]) {
    const lamps = await lampsOf(by ? turned(car, by) : car);
    const tail = mains(lamps, 'taillamp').filter((l) => l.side === 'right').sort((a, b) => b.area - a.area);
    assert.equal(tail.length, 2, said(lamps));
    assert.ok(tail[0]!.name.startsWith('Taillight') && !/inner/.test(tail[0]!.name) && /inner/.test(tail[1]!.name), said(tail));
    for (const l of lamps)
      for (const e of l.edges ?? []) {
        const span = (p: number[][], k: number) => [Math.min(...p.map((q) => q[k]!)), Math.max(...p.map((q) => q[k]!))];
        const [big, small] = e.what === 'narrower' ? [l.clean.points, e.clean.points] : [e.clean.points, l.clean.points];
        for (const k of [1, 2]) assert.ok(span(big, k)[0]! < span(small, k)[0]! + 0.4 && span(big, k)[1]! > span(small, k)[1]! - 0.4, `${by} ${l.id} ${e.what}`);
      }
  }
});

test('Lamps: a round one in a panel is told, or one of the edges to choose from', { skip }, async () => {
  const lamps = await lampsOf(await carWith([{ ...HEAD, z: 14, shape: block(10, 8) }, TAIL], [{ ...HEAD, z: 14, shape: round(2.6) }]));
  const head = mains(lamps, 'headlamp');
  assert.equal(head.length, 2, said(lamps));
  for (const l of head) assert.ok([l.area, ...(l.edges ?? []).map((e) => e.area)].some((a) => Math.abs(a / 21.2 - 1) < 0.3), `${said([l])} ${l.area} ${(l.edges ?? []).map((e) => e.area)}`);
});

test('Lamps: holes low in the nose and pipes at the back are never sure', { skip }, async () => {
  const lamps = await lampsOf(await carWith([{ end: -1, y: 11, z: 11, shape: block(8, 4), kind: 'hole' }, { end: 1, y: 16, z: 8.5, shape: round(1.6), kind: 'hole' }]));
  assert.ok(lamps.every((l) => !l.sure), said(lamps));
});

test('Lamps: a body that lies across is refused plainly, and its windows still get an answer', { skip }, async () => {
  const across = moved(await carWith([HEAD, TAIL]), ([x, y, z]) => [-y, x, z]);
  await assert.rejects(lampsOf(across), /longer|long/);
  const { others } = (await client.query('windowset', across, {})).value as WindowSet;
  assert.ok(others.every((o) => o.role === 'other'));
});

test('Lamps: two cars by turns keep their own', { skip }, async () => {
  const a = await carWith([HEAD, TAIL]), b = await carWith([SWEPT, { ...TAIL, shape: block(8, 4) }]);
  const first = [said(await lampsOf(a)), said(await lampsOf(b))];
  assert.notEqual(first[0], first[1]);
  assert.deepEqual([said(await lampsOf(a)), said(await lampsOf(b))], first);
});

test('Lamps: four lamps, two like ones on each side, all told by their own names', { skip }, async () => {
  for (const end of [-1, 1] as const) {
    const what = end < 0 ? 'headlight' : 'taillight', role = end < 0 ? 'headlamp' : 'taillamp';
    for (const [a, b, shape] of [[14, 8.5, round(2)], [14, 7, round(2.6)], [16, 10, round(2.4)], [14, 8, block(4.4, 4)]] as [number, number, Shape][]) {
      const lamps = await lampsOf(await carWith([{ end, y: a, z: 15, shape }, { end, y: b, z: 15, shape }, end < 0 ? TAIL : HEAD]));
      const two = mains(lamps, role).filter((l) => l.side === 'right').sort((p, q) => q.centre[1] - p.centre[1]);
      assert.deepEqual(two.map((l) => [l.name, l.sure]), [[`Outer ${what}`, true], [`Inner ${what}`, true]], said(lamps));
      assert.ok(Math.abs(two[0]!.centre[1] - a) < 0.3 && Math.abs(two[1]!.centre[1] - b) < 0.3, said(lamps));
      assert.equal(lamps.length, 6, said(lamps));
    }
  }
  // (one that is much smaller is no second headlight; one that is a hollow is told, but not sure)
  const small = await lampsOf(await carWith([{ ...HEAD, y: 14, shape: round(2.6) }, { ...HEAD, y: 8.5, shape: round(1.4) }, TAIL]));
  assert.ok(mains(small, 'headlamp').every((l) => l.name === 'Headlight' || !l.sure), said(small));
  const hole = mains(await lampsOf(await carWith([{ ...HEAD, y: 14, shape: round(2.2) }, { ...HEAD, y: 8, shape: round(2.2), kind: 'hole' }, TAIL])), 'headlamp');
  assert.ok(hole.length === 4 && hole.every((l) => l.sure === l.name.startsWith('Outer')), said(hole));
});

test('Lamps: an outline with dents, or far from its own edge, is never sure', { skip }, async () => {
  /** Round, with a bay as deep as given on one side. */
  const bay = (deep: number): Shape => round(3).map(([a, b]) => { const f = 1 - (deep / 3) * Math.max(0, 1 - Math.hypot(a, b - 3) / 1.5); return [a * f, b * f]; });
  // (a shape that bends inwards is no hull: put together from its triangles round the middle)
  const parts = (s: Shape): Shape[] => s.map((p, i) => [[0, 0], p, s[(i + 1) % s.length]!]);
  for (const [deep, clean] of [[0, true], [1.6, false]] as const) {
    const s = bay(deep);
    const cut = parts(s.map(([a, b]): [number, number] => [a * 1.12, b * 1.12])).map((shape): Put => ({ ...HEAD, shape, kind: 'hole' }));
    const m = await solidWith([TAIL]);
    const hulls = (list: P3[][]) => client.hulls(Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0))));
    const both = (puts: Put[], out: number, back: number) => puts.flatMap((p) => [1, -1].map((side) => solid(p, side, p.shape, out, back)));
    let k = await client.subtract(m, await hulls(both(cut, 2, 0.6)));
    k = await client.union([k, ...(await hulls(both(parts(s).map((shape): Put => ({ ...HEAD, shape })), 0, 2)))]);
    const head = mains(await lampsOf(await meshOf(k)), 'headlamp');
    if (clean) assert.ok(head.length === 2 && head.every((l) => l.sure), said(head));
    else assert.ok(head.every((l) => !l.sure && l.why), said(head));
  }
  for (const by of [-3, -1, 0, 1, 3])
    for (const l of await lampsOf(turned(await carWith([SWEPT, TAIL]), by))) if (l.sure) assert.ok(farthest(l.clean.points, l.loop) < 0.45, `${by} ${l.id}`);
});

test('Lamps: another edge of a round lamp is round, or as far from it all round', { skip }, async () => {
  // (in a ring; and in a pear-shaped bay in the bodywork)
  const pear: Shape = [[-4.4, 1.5], [-3, -2], [0, -7], [3, -2], [4.4, 1.5], [2.5, 4], [0, 4.6], [-2.5, 4]];
  for (const [shape, ring] of [[round(4.2), true], [pear, false]] as [Shape, boolean][]) {
    const lamps = await lampsOf(await carWith([{ ...HEAD, z: 15.5, shape }, TAIL], [{ ...HEAD, z: 15.5, shape: round(2.8) }]));
    const head = mains(lamps, 'headlamp').filter((l) => Math.abs(l.area / 24.6 - 1) < 0.25);
    assert.equal(head.length, 2, said(lamps));
    const wider = head.flatMap((l) => (l.edges ?? []).filter((e) => e.what !== 'whole').map((e) => {
      const far = e.loop.map((p) => Math.hypot(Math.abs(p[1]!) - HEAD.y, p[2]! - 15.5));
      return Math.max(...far) - Math.min(...far);
    }));
    assert.ok(wider.every((d) => d < 0.8), `${ring}: ${wider}`);
  }
});

test('Lamps: small ones low on the flat of the nose and a slim one in the middle of the tail are told, never sure', { skip }, async () => {
  for (const [y, z, w, h] of [[10, 8, 4, 2], [14, 8, 4, 2], [12, 8.5, 4, 2]] as const) {
    const lamps = await lampsOf(await carWith([HEAD, TAIL, { end: -1, y, z, shape: block(w, h) }]));
    const low = mains(lamps, 'frontlamp');
    assert.ok(low.length === 2 && low.every((l) => !l.sure && l.why && Math.abs(Math.abs(l.centre[1]) - y) < 0.3), said(lamps));
    assert.equal(lamps.length, 6, said(lamps));
  }
  const brake = mains(await lampsOf(await carWith([HEAD, TAIL, { end: 1, y: 0, z: 19, shape: block(10, 1.4), sides: [1] }])), 'rearlamp');
  assert.ok(brake.length === 1 && brake[0]!.side === 'centre' && !brake[0]!.sure && brake[0]!.why, said(brake));
  // Neither air intakes, a wide panel, a number plate nor a long strip of trim.
  const none: Put[][] = [[{ end: -1, y: 12, z: 8, shape: block(8, 3.5), kind: 'hole' }], [{ end: -1, y: 10, z: 8, shape: block(12, 3) }], [{ end: 1, y: 0, z: 12, shape: block(12, 3), sides: [1] }], [{ end: 1, y: 0, z: 19, shape: block(24, 1.5), sides: [1] }], [{ end: 1, y: 0, z: 19, shape: block(10, 1.4), kind: 'raised', sides: [1] }]];
  for (const puts of none) assert.equal((await lampsOf(await carWith([HEAD, TAIL, ...puts]))).length, 4, JSON.stringify(puts));
});
