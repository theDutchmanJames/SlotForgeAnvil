'use strict';
// Clearance: the body measured against the chassis by the engine, and Make room, which takes the inside away for it.
const { test, after: afterAll }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { chassisAsk, clearanceFrom, guideZone, hitNames, hitWords, roomFile, scaledRoom }: typeof import('../src/geometry/clearance.ts') = require('../src/geometry/clearance.ts');
const { fitReport }: typeof import('../src/geometry/chassis.ts') = require('../src/geometry/chassis.ts');
const { withChassis }: typeof import('../src/engine-native/chassis.ts') = require('../src/engine-native/chassis.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { scaleStepsAfter, variantSteps }: typeof import('../src/variants.ts') = require('../src/variants.ts');
const { box, shell, hollowBox }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineClient, engineStep, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type Ask = import('../src/geometry/clearance.ts').ChassisAsk;
type Now = import('../src/geometry/clearance.ts').Clearance;
type EngineClearance = import('../src/geometry/clearance.ts').EngineClearance;
type StepContext = import('../src/geometry/engine.ts').StepContext;
afterAll(() => stopEngine());
const skip = !built && 'engine not built';
const applyArchCut = (m: Mesh, params: object, ctx: StepContext = {}) => engineStep(m, 'arches', params, ctx);
const applyGuideCut = (m: Mesh, params: object, ctx: StepContext = {}) => engineStep(m, 'guidecut', params, ctx);

const moved = (m: Mesh, x: number, y: number, z: number): Mesh => ({ positions: m.positions.map((v, i) => v + [x, y, z][i % 3]!), indices: m.indices });
/** Several pieces as one mesh. */
const joined = (...l: Mesh[]): Mesh => {
  const positions: number[] = [], indices: number[] = [];
  for (const m of l) {
    const from = positions.length / 3;
    for (const v of m.positions) positions.push(v);
    for (const i of m.indices) indices.push(i + from);
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
};
// A 100 × 40 × 20 block standing 1 mm above the track, centred on Y = 0.
const body = (n = 20) => moved(box(100, 40, 20, n), 0, -20, 1);
// Tyres outside the body, guide well ahead of the nose, low deck.
const chassis = (over = {}) => ({
  frontX: 20, wheelbase: 60, clearance: 1, deck: 0.5, guideAhead: 40, gap: 0.2,
  front: { diameter: 16, width: 8, inOut: 30 }, rear: { diameter: 16, width: 8, inOut: 30 },
  ...over,
});
let names = 0;
/** The answer for a body, and the chassis with its file kept in the engine. */
async function ask(m: Mesh, c: ReturnType<typeof chassis>, file: Mesh | null = null, more: Partial<Ask> = {}): Promise<{ now: Now; ask: Ask; files: Map<string, Mesh> }> {
  const id = `test-${++names}`, files = new Map(file ? [[id, file]] : []), a: Ask = { ...chassisAsk(c, 0, file ? { file: { id, at: [0, 0, 0] } } : {}), ...more };
  return { now: await measure(m, a, files), ask: a, files };
}
async function measure(m: Mesh, a: Ask, files: ReadonlyMap<string, Mesh>): Promise<Now> {
  const e = engineClient(), r = await withChassis(e, files, a, async () => { const q = await e.query('clearance', m, a); return { ...q, gone: !!(q.value as EngineClearance).gone }; });
  return clearanceFrom(r.value as EngineClearance, new Uint8Array(r.buffers[0]!));
}
const near = (a: number | null | undefined, b: number, by: number, what: string) => assert.ok(a != null && Math.abs(a - b) <= by, `${what}: ${a}, not ${b}`);
/** Where the triangles of a mesh lie that face the way of n: the least and the most along axis k. */
const at = (m: Mesh, f: number, k: number) => [0, 1, 2].map((c) => m.positions[m.indices[f * 3 + c]! * 3 + k]!);

test('a body clear of the chassis has no hits, and nothing to go up', { skip }, async () => {
  const { now } = await ask(body(), chassis());
  assert.deepEqual([now.parts, now.up, now.faces.some(Boolean)], [[], 0, false]);
});

test('tyres inside the body and the guide under the nose are found, as deep as they are', { skip }, async () => {
  // Tyres 4 mm inside each side; guide under the front of the body. (The deck sits 0.25 mm under the block: a gap of 0.2 leaves it out.)
  const { now } = await ask(body(), chassis({ guideAhead: 15, front: { diameter: 16, width: 8, inOut: 20 } }));
  assert.deepEqual(now.parts.map((p) => p.key).sort(), ['front-left', 'front-right', 'guide']);
  const left = now.parts.find((p) => p.key === 'front-left')!;
  near(left.depth, 4.2, 0.002, 'depth');
  assert.ok(left.at[1] < 0 && Math.abs(left.at[0] - 20) < 8, `front left at ${left.at}`);
  assert.equal(left.label, 'Front left tyre');
  // The guide's room is 6.4 mm round and 8 mm high, under a body 1 mm up: out sideways is the shorter way.
  near(now.parts.find((p) => p.key === 'guide')!.depth, 6.6, 0.002, 'the guide');
  near(now.upChassis, 7.2, 0.02, 'up for the guide');
  // The tyres are as high as the body is deep over them: their top is at 16, the body starts at 1.
  near(now.up, 15.2, 0.02, 'up for all');
});

test('nothing is missed in the middle of a large triangle, however thin it is', { skip }, async () => {
  const big = body(1);
  const { now } = await ask(big, chassis({ front: { diameter: 16, width: 8, inOut: 22 } }));
  assert.deepEqual(now.parts.map((p) => p.key).sort(), ['front-left', 'front-right']);
  near(now.parts[0]!.depth, 2.2, 0.002, 'depth');
  // A pin of 0.06 mm through the bottom: the old check looked every 0.25 mm and went past it.
  const pin = moved(box(0.06, 0.06, 3, 1), 57.33, 4.41, -1.5), r = await ask(big, chassis({ gap: 0.02 }), pin);
  assert.deepEqual(r.now.parts.map((p) => p.key), ['chassis-0']);
  near(r.now.up, 0.51, 0.02, 'up');
});

test('the chassis file: how deep, how far up, and where the posts meet it is left out', { skip }, async () => {
  // A 20 × 10 × 6 "motor" poking 2 mm up into the bottom of the body at x = 60.
  const motor = moved(box(20, 10, 6, 2), 50, -5, -3);
  const { now } = await ask(body(), chassis({ gap: 0.3 }), motor), c = now.parts.find((p) => p.kind === 'chassis')!;
  assert.deepEqual(now.parts.map((p) => p.label), ['Chassis']);
  assert.ok(Math.abs(c.at[0] - 60) < 9 && Math.abs(c.at[1]) < 4, `at ${c.at}`);
  near(c.depth, 2.3, 0.02, 'depth');
  near(now.up, 2.3, 0.02, 'up');
  const spots = [50, 55, 60, 65, 70].flatMap((x) => [-3, 3].map((y) => ({ x, y, r: 6 })));
  const left = await ask(body(), chassis({ gap: 0.3 }), motor, { spots });
  assert.equal(left.now.parts.length, 0);
  assert.equal(left.now.up, 0);
  // A post in the middle only leaves out itself, not the rest of the motor round it.
  const some = await ask(body(), chassis({ gap: 0.3 }), motor, { spots: [{ x: 60, y: 0, r: 2 }] });
  near(some.now.up, 2.3, 0.02, 'up beside the post');
});

test('a sharp edge of the chassis just outside the body is no hit (the old check took it for inside)', { skip }, async () => {
  // A thin blade whose edge points at the body from below, 1 mm away: near it the nearest triangle can face either way.
  const wedge: Mesh = { positions: new Float32Array([40, -2, -4, 60, -2, -4, 40, 2, -4, 60, 2, -4, 40, 0.3, 0, 60, 0.3, 0]), indices: new Uint32Array([0, 2, 1, 1, 2, 3, 0, 1, 4, 1, 5, 4, 2, 4, 3, 3, 4, 5, 0, 4, 2, 1, 3, 5]) };
  assert.deepEqual((await ask(body(3), chassis({ gap: 0.5 }), wedge)).now.parts, []);
});

test('a part of the chassis wholly inside the material is found, though no surface is near it', { skip }, async () => {
  const { now } = await ask(body(), chassis(), moved(box(4, 4, 4, 1), 50, -2, 9));
  assert.deepEqual(now.parts.map((p) => p.label), ['Chassis, inside the wall']);
  assert.ok(now.up > 11.9 && now.up < 12.3, `up ${now.up}`);
});

const insideOut = (m: Mesh): Mesh => ({ positions: m.positions, indices: m.indices.map((_, i, l) => l[i - (i % 3) + [0, 2, 1][i % 3]!]!) });

test('with a gap of 0 touching is fine, and going in is found, also in the middle of a large triangle', { skip }, async () => {
  const c = chassis({ gap: 0 }), motor = (top: number) => moved(box(20, 10, 4, 1), 50, -5, top - 4);
  for (const n of [1, 20]) {
    const { now } = await ask(body(n), c, motor(2));
    assert.deepEqual(now.parts.map((p) => p.label), ['Chassis'], `body of ${n}`);
    near(now.parts[0]!.depth, 1, 0.02, 'depth'), near(now.up, 1, 0.02, 'up');
    assert.ok(now.faces.some(Boolean));
    const touching = (await ask(body(n), c, motor(1))).now;
    assert.deepEqual([touching.parts, touching.up, touching.faces.some(Boolean)], [[], 0, false], `only touching, body of ${n}`);
  }
});

test('a body or a chassis file with its triangles turned inside out is measured the same', { skip }, async () => {
  // A motor from below, and a part wholly in the material.
  const file = joined(moved(box(20, 10, 6, 2), 50, -5, -3), moved(box(4, 4, 4, 1), 20, -2, 9)), c = chassis({ gap: 0.3 }), all: unknown[] = [];
  for (const [b, f] of [[body(), file], [insideOut(body()), file], [body(), insideOut(file)]] as const) {
    const { now } = await ask(b, c, f);
    all.push([now.up.toFixed(2), ...now.parts.map((p) => `${p.key} ${p.depth.toFixed(2)}`)]);
  }
  assert.equal((all[0] as string[]).length, 3);
  assert.deepEqual([all[1], all[2]], [all[0], all[0]]);
});

test('a tyre wholly in the material does not pass for clear, but one in the model\'s own wheel does', { skip }, async () => {
  // A block from 5 under the track to 35 above it, 2 mm wider than the tyres.
  const c = chassis({ gap: 0.5, front: { diameter: 16, width: 8, inOut: 14 }, rear: { diameter: 16, width: 8, inOut: 14 } }), { now } = await ask(moved(box(100, 40, 40, 10), 0, -20, -5), c);
  assert.equal(now.parts.filter((p) => p.kind === 'tyre').length, 4);
  assert.deepEqual([...new Set(now.tyres.map((t) => t.where))], ['all round it']);
  near(now.up, 21.49, 0.02, 'up');
  const plate = moved(box(100, 60, 4, 1), 0, -30, 25), own = moved(box(12, 6, 12, 2), 14, -17, 2);
  assert.deepEqual((await ask(joined(plate, own), c)).now.parts.map((p) => p.kind), ['wheels']);
});

test('large surfaces that run close beside the chassis do not hold up the answer', { skip }, async () => {
  // Two plates 0.05 mm apart, 300 × 200 mm: this took minutes, as every place on them was looked at.
  const plate = moved(box(300, 200, 2, 1), -100, -100, 1), far = { diameter: 4, width: 2, inOut: 140 }, c = chassis({ gap: 0.5, front: far, rear: far, guideAhead: 200 }), took: number[] = [];
  await ask(plate, c, moved(box(280, 180, 2, 1), -90, -90, -5));
  for (const z of [-5, -1.05]) {
    const t = performance.now(), { now } = await ask(plate, c, moved(box(280, 180, 2, 1), -90, -90, z));
    took.push(performance.now() - t);
    assert.deepEqual(now.parts.map((p) => +p.depth.toFixed(3)), z < -2 ? [] : [0.45]);
  }
  assert.ok(took[1]! < took[0]! * 100 + 10000, `${took} ms`);
});

test('what is hit is said as a sentence', () => {
  const hit = (key: string, kind: string) => ({ key, kind, label: key, depth: 1, at: [0, 0, 0], area: 1 }) as import('../src/geometry/clearance.ts').ClearanceHit;
  assert.equal(hitWords([hit('chassis-0', 'chassis')]), 'the chassis');
  assert.equal(hitWords([hit('Front left tyre', 'tyre'), hit('Guide', 'guide'), hit('chassis-0', 'chassis'), hit('chassis-1', 'chassis')]), 'the front left tyre, the guide and the chassis');
});

test('how far each tyre stands out of the wing over it, and an open wheel has none', { skip }, async () => {
  // The block is 20 mm out; the tyres reach 26 at the front, 19 at the back (they are in the body: only the wing counts here).
  const { now } = await ask(body(), chassis({ front: { diameter: 16, width: 8, inOut: 22 }, rear: { diameter: 16, width: 8, inOut: 15 } }));
  now.tyres.forEach((t, i) => near(t.out, [6, 6, -1, -1][i]!, 1e-4, t.tyre));
  const open = (await ask(body(), chassis())).now;
  assert.deepEqual(open.tyres.map((t) => t.out), [null, null, null, null]);
  near(open.tyres[0]!.gap, 6, 1e-3, 'gap beside the body');
  // One measure for all: what the report says of the tyres is what was measured.
  const c = chassis({ front: { diameter: 16, width: 8, inOut: 22 } }), arches = { arches: [], bounds: { min: [0, 0, 0], max: [0, 0, 0], size: [0, 0, 0] } } as never;
  assert.deepEqual(fitReport(c, arches, (await ask(body(), c)).now.tyres).problems, ['front-wide', 'front-close']);
  assert.deepEqual(fitReport(c, arches, null), { problems: [], measured: false, front: { outer: 26, stickOut: null, gap: null }, rear: { outer: 34, stickOut: null, gap: null } });
});

test('the model\'s own wheels are named apart: no tyre is measured against them', { skip }, async () => {
  const c = chassis(), wheels = [-1, 1].map((s) => moved(box(8, 4, 8, 3), 16, s * 30 - 2, 4)), { now } = await ask(joined(body(), ...wheels), c);
  assert.deepEqual(hitNames(now.parts), ['model’s own wheels']);
  near(now.tyres[0]!.gap, 6, 1e-3, 'the front left tyre');
  assert.equal(now.faces.reduce((n, v) => n + v, 0), 2 * 108);
});

test('the largest tyres and the lowest ride keep the gap to the real body', { skip }, async () => {
  // A plate 20 mm up, its lower side at 20: a tyre on the track can be 20 less the gap.
  const plate = moved(box(100, 60, 4, 1), 0, -30, 20), e = engineClient(), c = chassis({ gap: 0.5 });
  const big = (await e.query('tyrefit', plate, { ...chassisAsk(c, 0), mode: 'largest' })).value as { front: { diameter: number }; rear: { diameter: number } };
  near(big.front.diameter, 19.5, 1e-3, 'front'), near(big.rear.diameter, 19.5, 1e-3, 'rear');
  // At 16 mm the body can go down 3.5; no further than it may.
  near(((await e.query('tyrefit', plate, { ...chassisAsk(c, 0), mode: 'lowest', down: 10 })).value as { up: number }).up, -3.5, 2e-3, 'lowest');
  near(((await e.query('tyrefit', plate, { ...chassisAsk(c, 0), mode: 'lowest', down: 2 })).value as { up: number }).up, -2, 1e-9, 'as low as it may');
});

test('the chassis is sent once: after that a question only names it, also when it moved', { skip }, async () => {
  const e = engineClient(), sent: string[] = [], id = 'sent-once', file = moved(box(20, 10, 6, 2), 50, -5, -3), files = new Map([[id, file]]);
  const own = Object.create(e) as typeof e;
  own.query = async (name, mesh, params) => (sent.push(name), e.query(name, mesh, params));
  for (const z of [0, 0.5, 1]) {
    const a: Ask = { ...chassisAsk(chassis(), 0, { file: { id, at: [0, 0, z] } }) };
    const r = await withChassis(own, files, a, async () => { const q = await own.query('clearance', body(), a); return { ...q, gone: !!(q.value as EngineClearance).gone }; });
    near((r.value as EngineClearance).up, 2.2 + z, 0.02, `up at ${z}`);
  }
  assert.deepEqual(sent, ['clearance', 'chassiskeep', 'clearance', 'clearance', 'clearance']);
  await assert.rejects(withChassis(e, new Map(), { file: { id: 'unknown', at: [0, 0, 0] } } as never, async () => ({ gone: true })), /not in the project any more/);
});

// ------------------------------------------------------------ Make room

/** The chassis files as they go along with a project. */
const along = (files: ReadonlyMap<string, Mesh>) => new Map([...files].map(([id, m]) => [roomFile(id), m]));
const triangles = (m: Mesh) => { const l = new Set<string>(); for (let f = 0; f < m.indices.length / 3; f++) l.add([0, 1, 2].map((k) => m.positions.slice(m.indices[f * 3 + k]! * 3, m.indices[f * 3 + k]! * 3 + 3).join()).sort().join('|')); return l; };
/** Every triangle of the outside (what faces out of the box round it) is still there, corner for corner. */
function sameOutside(was: Mesh, now: Mesh, [x0, x1, y0, y1, z1]: number[]) {
  const has = triangles(now);
  for (let f = 0; f < was.indices.length / 3; f++) {
    const x = at(was, f, 0), y = at(was, f, 1), z = at(was, f, 2), on = (l: number[], v: number) => l.every((q) => Math.abs(q - v) < 1e-4);
    if (!(on(x, x0!) || on(x, x1!) || on(y, y0!) || on(y, y1!) || on(z, z1!))) continue;
    assert.ok(has.has([0, 1, 2].map((k) => was.positions.slice(was.indices[f * 3 + k]! * 3, was.indices[f * 3 + k]! * 3 + 3).join()).sort().join('|')), `the outside at ${x[0]}, ${y[0]}, ${z[0]} is not as it was`);
  }
}
const spotsUnder = async (m: Mesh, min: number) => ((await engineClient().query('wallspots', m, { min })).value as { count: number; spots: { wall: number }[] });
// A shell 100 × 40 × 30 with a wall of 2 mm, its floor at 0.5: the inside is at y = ±18.
const thick = () => hollowBox(100, 40, 30, 16, 2, 0.5);
const NO_TYRES = { front: { diameter: 4, width: 2, inOut: 60 }, rear: { diameter: 4, width: 2, inOut: 60 }, guideAhead: 80 };
const ROOM = [0, 100, -20, 20, 30];

test('Make room takes the inside away until nothing touches: the outside is untouched and the wall stays thick enough', { skip }, async () => {
  // A chassis 0.3 mm into the wall on both sides and at the back, with a gap of 0.5: the wall is left 1.2 thick there.
  const m = thick(), file = moved(box(80, 36.6, 8, 1), 18.3, -18.3, 2), c = chassis({ ...NO_TYRES, gap: 0.5 }), { now, ask: a, files } = await ask(m, c, file);
  assert.ok(now.parts.length > 0 && now.up > 1);
  const r = await engineStep(m, 'makeroom', { ...a, minWall: 0.8 }, { parts: along(files) }), after = await measure(r, a, files);
  assert.deepEqual([after.parts, after.up], [[], 0]);
  sameOutside(m, r, ROOM);
  assert.deepEqual([meshStats(r).openEdges, meshStats(r).faultyEdges, meshStats(r).parts], [0, 0, 1]);
  assert.equal(((await engineClient().query('check', r)).value as { crossing: number }).crossing, 0);
  assert.equal((await spotsUnder(r, 0.8)).count, 0);
  // 0.8 mm of depth over two sides of 80 and one end of 36 mm, about 9 mm high, and not much more than that.
  const need = 0.8 * 8.9 * (80 + 80 + 37);
  assert.ok(r.info.removed > need && r.info.removed < need * 1.2, `${r.info.removed} mm³ for ${need}`);
});

test('Make room also takes the inside that can be seen through the windows', { skip }, async () => {
  // Windows right through both sides, from 16 to 26 high: the inside of the sills is looked at through them.
  const m = await engineStep(thick(), 'addshape', { kind: 'box', mode: 'cut', at: [50, 0, 21], size: [70, 60, 10], turn: [0, 0, 0] }), file = moved(box(80, 36.6, 8, 1), 10, -18.3, 2), c = chassis({ ...NO_TYRES, gap: 0.5 });
  assert.ok(m.indices.length !== thick().indices.length, 'windows cut');
  const { now, ask: a, files } = await ask(m, c, file), r = await engineStep(m, 'makeroom', { ...a, minWall: 0.8 }, { parts: along(files) });
  assert.ok(now.parts.length > 0);
  assert.deepEqual((await measure(r, a, files)).parts, []);
  sameOutside(m, r, ROOM);
  assert.equal((await spotsUnder(r, 0.8)).count, 0);
});

test('Make room stops at the thinnest wall, and the body then has to go up by just what is said', { skip }, async () => {
  // 1.4 mm into a wall of 2 mm: with the gap it needs 1.9, and 1.0 of wall has to stay.
  const m = thick(), file = moved(box(60, 38.8, 8, 1), 20, -19.4, 2), c = chassis({ ...NO_TYRES, gap: 0.5 }), { ask: a, files } = await ask(m, c, file);
  const r = await engineStep(m, 'makeroom', { ...a, minWall: 1 }, { parts: along(files) }), after = await measure(r, a, files);
  assert.ok(after.parts.length > 0);
  sameOutside(m, r, ROOM);
  assert.equal((await spotsUnder(r, 0.99)).count, 0);
  // Its top is at 10, the floor of the body at 0.5.
  near(after.up, 10, 0.02, 'up');
  const higher = moved(r, 0, 0, after.up + 0.001);
  assert.deepEqual((await measure(higher, a, files)).parts, []);
  assert.ok((await measure(moved(r, 0, 0, after.up - 0.1), a, files)).parts.length > 0);
  // Pressed again it finds nothing more to take.
  const again = await engineStep(r, 'makeroom', { ...a, minWall: 1 }, { parts: along(files) });
  assert.ok(again.info.removed < 1, `${again.info.removed} mm³ more`);
});

test('Make room leaves no thin web between two rooms, and no film on the old inside', { skip }, async () => {
  // Two plates 1.5 mm apart in a thick wall: with their gaps 0.5 mm of wall would stand between them.
  const m = hollowBox(140, 40, 30, 16, 3, 0.5), file = joined(moved(box(60, 36, 2, 1), 20, -18, 4), moved(box(60, 36, 2, 1), 20, -18, 7.5)), c = chassis({ ...NO_TYRES, gap: 0.5 }), { ask: a, files } = await ask(m, c, file);
  const r = await engineStep(m, 'makeroom', { ...a, minWall: 0.8 }, { parts: along(files) });
  assert.deepEqual((await measure(r, a, files)).parts, []);
  assert.deepEqual((await spotsUnder(r, 0.75)).spots.map((s) => s.wall), []);
  sameOutside(m, r, [0, 140, -20, 20, 30]);
});

test('Make room with no gap to keep leaves nothing touching either', { skip }, async () => {
  const m = thick(), file = moved(box(80, 36.6, 8, 1), 10, -18.3, 2), { now, ask: a, files } = await ask(m, chassis({ ...NO_TYRES, gap: 0 }), file);
  assert.ok(now.parts.length > 0);
  const r = await engineStep(m, 'makeroom', { ...a, minWall: 0.8 }, { parts: along(files) });
  assert.deepEqual((await measure(r, a, files)).parts, []);
  sameOutside(m, r, ROOM);
});

test('Make room makes way for tyres and the guide too, from the inside only', { skip }, async () => {
  const m = thick(), c = chassis({ gap: 0.5, guideAhead: 13, guideRadius: 8, guideHeight: 6, frontX: 20, wheelbase: 60, front: { diameter: 16, width: 6, inOut: 15.5 }, rear: { diameter: 16, width: 6, inOut: 15.5 } });
  const { now, ask: a, files } = await ask(m, c);
  assert.deepEqual(now.parts.map((p) => p.kind).sort(), ['guide', 'tyre', 'tyre', 'tyre', 'tyre']);
  const r = await engineStep(m, 'makeroom', { ...a, minWall: 0.6 }, { parts: along(files) }), after = await measure(r, a, files);
  // The guide's room goes 1.5 mm past the front of the car: that is the outside's, and stays.
  assert.deepEqual(after.parts.map((p) => p.kind), ['guide']);
  sameOutside(m, r, ROOM);
  assert.equal((await spotsUnder(r, 0.6)).count, 0);
});

test('Make room keeps the posts, what is taped, and a body that has no inside', { skip }, async () => {
  const m = thick(), file = moved(box(60, 36.6, 8, 1), 20, -18.3, 2), c = chassis({ ...NO_TYRES, gap: 0.5 });
  const { ask: a, files } = await ask(m, c, file, { spots: [{ x: 50, y: 18, r: 4 }] });
  const inside = (r: Mesh, x: number, side: number) => { let least = 99; for (let i = 0; i < r.positions.length; i += 3) if (Math.abs(r.positions[i]! - x) < 2 && Math.abs(r.positions[i + 2]! - 6) < 3 && r.positions[i + 1]! * side > 17.5) least = Math.min(least, r.positions[i + 1]! * side); return least; };
  const r = await engineStep(m, 'makeroom', { ...a, minWall: 0.8 }, { parts: along(files), tape: [{ at: [50, -18, 5], r: 4 }] });
  assert.ok(inside(r, 30, 1) > 18.7, 'room beside the post');
  assert.ok(inside(r, 50, 1) < 18.01 || inside(r, 50, 1) === 99, 'none at the post');
  assert.ok(inside(r, 50, -1) < 18.01 || inside(r, 50, -1) === 99, 'none under the tape');
  const solid = await engineStep(body(), 'makeroom', { ...(await ask(body(), chassis({ gap: 0.3 }), file)).ask, minWall: 0.6 }, { parts: along(new Map([[`test-${names}`, file]])) });
  assert.deepEqual([solid.info.removed, solid.info.why], [0, 'solid']);
  assert.equal(solid.indices.length, body().indices.length);
});

test('the chassis a room was made for is saved with the project as long as that step is there', { skip }, async () => {
  const { decodeProjectFile, encodeProjectFile, newProject }: typeof import('../src/project.ts') = require('../src/project.ts');
  const { encodeSTL, readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
  const m = thick(), file = moved(box(80, 36.6, 8, 1), 10, -18.3, 2), { ask: a, files } = await ask(m, chassis({ ...NO_TYRES, gap: 0.5 }), file), id = a.file!.id, stl = (x: Mesh) => encodeSTL(x).buffer as ArrayBuffer;
  const p = newProject('car.stl', stl(m), { front: '-x', up: '+z' });
  p.parts = { spoiler: { fileName: 'spoiler.stl', bytes: stl(file) }, [roomFile(id)]: { fileName: 'chassis.stl', bytes: stl(file) }, [roomFile('before')]: { fileName: 'chassis.stl', bytes: stl(file) } };
  p.steps.push({ id: 'room', type: 'makeroom', enabled: true, params: { ...a, minWall: 0.8 } as never });
  // (It has no chassis of its own now, or another one.)
  const open = decodeProjectFile(encodeProjectFile(p));
  assert.deepEqual(Object.keys(open.parts).sort(), [roomFile(id), 'spoiler']);
  // As a new Anvil opens it: the engine has never heard of this chassis.
  const fresh = `${id}-again`, room = { ...(open.steps.at(-1)!.params as object), file: { ...a.file!, id: fresh } }, parts = new Map([[roomFile(fresh), readSTLMesh(open.parts[roomFile(id)]!.bytes)]]);
  const r = await engineStep(m, 'makeroom', room, { parts });
  assert.ok(r.info.removed > 1000, `${r.info.removed}`);
  assert.deepEqual((await measure(r, a, files)).parts, []);
  p.steps.pop();
  assert.deepEqual(Object.keys(decodeProjectFile(encodeProjectFile(p)).parts), ['spoiler']);
});

test('a variant\'s chassis grows with it, but a scale in the car itself leaves the real chassis alone', () => {
  const a = chassisAsk(chassis(), 0, { file: { id: 'x', at: [1, 0, 2] }, spots: [{ x: 5, y: 6, r: 3 }], tabs: [{ x: 7, side: -1, half: 2 }] }), p = { ...a, minWall: 0.6 }, s = [{ id: 'r', type: 'makeroom', enabled: true, params: p as never }];
  assert.deepEqual(scaleStepsAfter(s, 0, 2), s);
  const big = variantSteps(s, { from: 32, to: 16 })[1]!.params as unknown as typeof p;
  assert.deepEqual([big.gap, big.minWall, big.tyres[0]!.r, big.guide.top, big.file, big.spots, big.tabs], [0.2, 0.6, 16, 16, { id: 'x', at: [2, 0, 4], k: 2 }, [{ x: 10, y: 12, r: 6 }], [{ x: 14, side: -1, half: 4 }]]);
  assert.deepEqual(scaledRoom(scaledRoom(p, 2), 0.5), { ...p, file: { ...p.file!, k: 1 } });
});

// ------------------------------------------------------------ the arches and the guide cut round it

test('cuts ending inside the wall are closed, and a cut never changes the mesh it is given', { skip }, async () => {
  // The test shell's roof: inner skin at z = 29, outer at 30.
  const s = shell();
  const before = s.positions.length;
  const g = await applyGuideCut(s, { x: 50.2, y: 0.1, r: 6, top: 29.5 });
  assert.equal(s.positions.length, before, 'the input is left alone');
  assert.equal(meshStats(g).openEdges, meshStats(shell()).openEdges, 'guide top inside the roof: closed');
  assert.equal(meshStats(g).faultyEdges, 0);
  // An arch whose top ends inside the roof.
  const a = await applyArchCut(s, { cuts: [{ x: 50.2, z: 10, r: 19.5 }], fine: true });
  assert.equal(meshStats(a).openEdges, meshStats(shell()).openEdges, 'arch top inside the roof: closed');
  assert.equal(meshStats(a).faultyEdges, 0);
  assert.equal(s.positions.length, before);
});

test('guide cut: the room for the guide is cut and a shell wall is closed round it', { skip }, async () => {
  // A 1 mm shell, open underneath.
  // Guide at the very nose, 6.3 mm round, 12 mm high: notches the front wall.
  const out = await applyGuideCut(shell(), { x: 0.4, y: 0.2, r: 6.3, top: 12 });
  assert.ok(out.info.removed > 0);
  const st = meshStats(out);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  assert.ok(out.info.walls >= 1);
  // The zone helper: defaults from the front tyre.
  const g = guideZone(chassis(), 0);
  assert.equal(g.x, -20);
  assert.ok(g.r > 0 && g.top > 0);
});
