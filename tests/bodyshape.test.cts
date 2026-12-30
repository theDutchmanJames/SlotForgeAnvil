'use strict';
// Body shaping (engine/src/bodyshape.cpp): the change by percent, the bend by the outline, and both in one step.
import type { Mesh, Vec3 } from '../src/geometry/types.ts';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { meshStats, replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { variantSteps }: typeof import('../src/variants.ts') = require('../src/variants.ts');
const { withoutOldLamps }: typeof import('../src/project.ts') = require('../src/project.ts');
const { built, engineClient, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const skip = !built && 'engine not built';
after(stopEngine);

const percent = { from: 10, to: 90, blend: 10, base: 10, front: 20, rear: 20, height: -25 }, none = { front: 0, rear: 0, height: 0 };
/** 100 long, 40 wide, 30 high, its centre line at Y = 0. */
const body = (n = 20): Mesh => { const m = box(100, 40, 30, n); for (let i = 1; i < m.positions.length; i += 3) m.positions[i]! -= 20; return m; };
const run = (m: Mesh, p: object) => engineClient().step('bodyshape', p, [], m);
/** How far each corner of b went (a bend can put new ones after them). */
const far = (a: Mesh, b: Mesh) => Array.from({ length: b.positions.length / 3 }, (_, v) => Math.hypot(...[0, 1, 2].map((k) => a.positions[v * 3 + k]! - b.positions[v * 3 + k]!)));
const at = (m: Mesh, p: readonly number[]) => { for (let v = 0; v < m.positions.length; v += 3) if (Math.hypot(...p.map((x, k) => x - m.positions[v + k]!)) < 1e-4) return v / 3; throw Error(`no corner at ${p}`); };
const point = (m: Mesh, v: number) => [...m.positions.subarray(v * 3, v * 3 + 3)];

test('percent: each number as the step always worked it out, the triangles as they were', { skip }, async () => {
  const m = body(), r = await run(m, { ...percent, front: 4, rear: -7.5 }), want = m.positions.slice(), ease = (t: number) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
  for (let i = 0; i < want.length; i += 3) {
    const [x, y, z] = want.subarray(i, i + 3) as unknown as Vec3, w = ease((x - 10) / 10) * ease((90 - x) / 10), t = (x - 10) / 80;
    want[i + 1] = y * (1 + (w * (4 * (1 - t) - 7.5 * t)) / 100);
    if (z > 10) want[i + 2] = 10 + (z - 10) * (1 + (w * -25) / 100);
  }
  assert.deepEqual(r.positions, want);
  assert.deepEqual(r.indices, m.indices);
  const s = meshStats(r);
  assert.deepEqual([s.openEdges, s.faultyEdges], [0, 0]);
});

test('percent: outside the region and below the base nothing moves', { skip }, async () => {
  const m = body(), r = await run(m, percent), moved = far(r, m);
  let changed = 0;
  moved.forEach((d, v) => {
    const [x, , z] = point(m, v) as Vec3;
    if (x <= 10 || x >= 90) assert.equal(d, 0);
    if (z <= 10) assert.equal(point(r, v)[2], z);
    if (d) changed++;
  });
  assert.equal((r.info as { moved: number }).moved, changed);
  const [x, y, z] = point(r, at(m, [50, 20, 30]));
  assert.deepEqual([x, Math.round(y! * 1e4) / 1e4, z], [50, 24, 25]);
});

test('what cannot be is said in words, and leaves the body as it was', { skip }, async () => {
  const m = body(4);
  for (const [p, why] of [[{ blend: 0 }, /blend must be/], [{ from: 100 }, /at least 0.1 mm long/], [{ height: -100 }, /between -75% and \+100%/], [{ rear: null }, /Enter a number in every/]] as const) await assert.rejects(run(m, { ...percent, ...p }), why);
  await assert.rejects(run(m, { handles: [{ from: [0, 0, 30], to: [0, 0, 31] }], reach: 0 }), /reach above 0/);
  await assert.rejects(run(m, { handles: [{ from: [0, 0, 30], to: [0, 0, 31] }, { from: [0, 0, 30], to: [0, 0, 29] }], reach: 9 }), /on top of each other/);
  const r = await replayEngine(m, [{ id: 'b', type: 'bodyshape', enabled: true, params: { ...percent, blend: 0 } }]);
  assert.equal(r.results[0]!.state, 'error');
  assert.deepEqual(r.mesh.positions, m.positions);
  assert.match(replay(m, [{ id: 'b', type: 'bodyshape', enabled: true, params: percent }]).results[0]!.error!, /Body shaping needs Anvil's engine/);
});

test('the bend: each point lands where it was dragged, and far away nothing moves', { skip }, async () => {
  const m = body(40), handles = [{ from: [30, 0, 30], to: [30, 0, 32] }, { from: [70, 20, 15], to: [71, 21.5, 15] }];
  const r = await run(m, { handles, reach: 12 }), moved = far(r, m);
  for (const h of handles) point(r, at(m, h.from)).forEach((v, k) => assert.ok(Math.abs(v - h.to[k]!) < 1e-3, `${h.from} went to ${point(r, at(m, h.from))}`));
  assert.ok(Math.max(...moved) < 2.02, `most ${Math.max(...moved)}`);
  assert.ok(moved[at(m, [0, -20, 0])]! < 1e-5);
});

test('two points close together that go different ways do not throw the body between and beside them', { skip }, async () => {
  const m = body(50), r = await run(m, { handles: [{ from: [48, 0, 30], to: [48, 0, 31] }, { from: [52, 0, 30], to: [52, 0, 29] }], reach: 15 });
  assert.ok(Math.max(...far(r, m)) < 1.06, `most ${Math.max(...far(r, m))}`);
  assert.ok(Math.abs(point(r, at(m, [48, 0, 30]))[2]! - 31) < 1e-3);
});

/** The same body with two wheel arches of 10 mm right across it, at 22 and 78. */
async function archedBody(): Promise<Mesh> {
  const c = engineClient(), b = body(1), solid = await c.solid(Float64Array.from(b.positions), b.indices), P = [22, 78].map((x) => Array.from({ length: 192 }, (_, i) => { const a = ((i >> 1) / 96) * 2 * Math.PI; return [x + 10 * Math.cos(a), i & 1 ? 30 : -30, 10 * Math.sin(a)]; }).flat());
  const m = await c.mesh(await c.subtract(solid, [...(await c.hulls(Float64Array.from(P.flat()), Uint32Array.from([0, 192])))]));
  return { positions: Float32Array.from(m.positions), indices: m.triangles };
}
test('beside an arch that is kept: 1 mm asked is 1 mm at most, the arch stays, and the panel between is smooth', { skip }, async () => {
  const m = await archedBody();
  for (const above of [2, 5]) for (const by of [[0, 1, 0], [0, 2, 0]]) {
    const from = [78, 20, 10 + above], r = await run(m, { handles: [{ from, to: from.map((v, k) => v + by[k]!) }], reach: 15, keep: true }), now = rayCaster(r.positions, r.indices), out = (x: number, z: number) => 90 - now([x, 90, z], [0, -1, 0]) - 20, info = r.info as { arches: number; added: number; warnings?: string[] };
    assert.equal(info.arches, 2);
    assert.ok(Math.abs(out(78.01, from[2]!) - by[1]!) < 0.03, `${out(78.01, from[2]!)} at the point`);
    // (Two triangles made each side: they are divided, so the panel is no fan of flat pieces.)
    assert.ok(info.added > 300, `${info.added} corners came with it`);
    let most = 0, bump = 0;
    for (let x = 52; x < 99; x += 0.7) for (let z = 0.6; z < 29.5; z += 0.5) {
      const k = Math.hypot((x - 78) / 10, z / 10), d = out(x, z);
      if (k < 1.03) continue;
      most = Math.max(most, d);
      if (Math.hypot(x - 78, z - 0.5) / 10 > 1.03 && z > 1.1 && z < 29) bump = Math.max(bump, Math.abs(out(x, z - 0.5) + out(x, z + 0.5) - 2 * d));
    }
    assert.ok(most < by[1]! * 1.03, `most ${most}`);
    // (How sharply it may turn between two places 0.5 mm apart: by what fades in over the way from the arch, with room for the flat triangles.)
    assert.ok(bump < (by[1]! * 6 * 0.25) / (above - 0.4) ** 2 + 0.05, `${above} above by ${by}: a fold of ${bump}`);
    for (let v = 0; v < m.positions.length; v += 3) { const [x, y, z] = m.positions.subarray(v, v + 3) as unknown as Vec3; if (z > 0.01 && Math.abs(Math.hypot(x - 78, z) - 10) < 0.01) assert.ok(Math.abs(r.positions[v + 1]! - y) < 0.04 * by[1]!, `the edge of the arch at ${x}, ${z}: ${r.positions[v + 1]! - y}`); }
  }
  await assert.rejects(run(m, { handles: [{ from: [78, 20, 9], to: [78, 21, 9] }], reach: 15, keep: true }), /Point 1 of the bend lies on a wheel arch/);
  // A step of an earlier Anvil has points along the arches: the arches are kept as well.
  await assert.rejects(run(m, { handles: [{ from: [78, 20, 9], to: [78, 21, 9] }], reach: 15, pins: [[68, 20, 0]] }), /lies on a wheel arch/);
});

test('Keep the arches round says so when there are none, and when the bend gets steep beside one', { skip }, async () => {
  const warned = async (m: Mesh, p: object) => ((await run(m, { reach: 15, keep: true, ...p })).info as { warnings?: string[] }).warnings;
  assert.match((await warned(body(), { handles: [{ from: [50, 20, 15], to: [50, 21, 15] }] }))!.join(), /No wheel arches were found/);
  const m = await archedBody();
  assert.match((await warned(m, { handles: [{ from: [78, 20, 11.5], to: [78, 23, 11.5] }] }))!.join(), /steep beside a wheel arch/);
  assert.equal(await warned(m, { handles: [{ from: [78, 20, 15], to: [78, 21, 15] }] }), undefined);
  // (Nearly as far as the arch is away: that folds the panel already.)
  assert.match((await warned(m, { handles: [{ from: [78, 20, 15], to: [78, 20, 19] }] }))!.join(), /steep beside a wheel arch/);
});

test('beside a point close above an arch the bend comes in over a longer way than right at it', { skip }, async () => {
  // How steeply the side stands out along the arch, away from the point: 10 to 17 mm on, from the arch outwards.
  const m = await archedBody(), r = await run(m, { handles: [{ from: [78, 20, 14], to: [78, 22, 14] }], reach: 15, keep: true }), now = rayCaster(r.positions, r.indices);
  const out = (x: number, z: number) => 90 - now([x, 90, z], [0, -1, 0]) - 20;
  assert.ok(Math.abs(out(78.01, 14) - 2) < 0.03);
  let steep = 0;
  for (let a = 15; a <= 50; a += 5) for (let k = 10.6; k < 18; k += 0.4) { const at = (d: number) => out(78 + d * Math.cos((a * Math.PI) / 180), d * Math.sin((a * Math.PI) / 180)); steep = Math.max(steep, (at(k + 0.4) - at(k)) / 0.4); }
  assert.ok(steep < 0.36, `it stands out ${steep} mm per mm`);
});

test('large triangles bend as smoothly as small ones, and the first ones keep their numbers', { skip }, async () => {
  const p = { handles: [{ from: [50, 0, 30], to: [50, 0, 33] }], reach: 12 }, coarse = body(2), a = await run(coarse, p), b = await run(body(100), p), [f, g] = [a, b].map((m) => rayCaster(m.positions, m.indices)) as [ReturnType<typeof rayCaster>, ReturnType<typeof rayCaster>];
  let off = 0;
  for (let x = 20; x < 80; x += 1.7) for (let y = -19; y < 19; y += 1.7) off = Math.max(off, Math.abs(f([x, y, 90], [0, 0, -1]) - g([x, y, 90], [0, 0, -1])));
  assert.ok(off < 0.06, `${off} mm apart`);
  const s = meshStats(a);
  assert.deepEqual([s.openEdges, s.faultyEdges, s.parts], [0, 0, 1]);
  assert.deepEqual(a.positions.length > coarse.positions.length && a.indices.length > coarse.indices.length, true);
});

test('both in one step: first the bend, where its points were picked, then the percent on the bent body', { skip }, async () => {
  const m = body(40), handles = [{ from: [50, 20, 15], to: [50, 23, 15] }], both = await run(m, { ...percent, handles, reach: 12 });
  const bent = await run(m, { handles, reach: 12 }), then = await run(bent, percent);
  assert.deepEqual(both.positions, then.positions);
  assert.ok(Math.abs(point(both, at(m, [50, 20, 15]))[1]! - 23 * 1.2) < 1e-3);
  assert.deepEqual(await run(m, { ...percent, ...none, handles, reach: 12 }).then((r) => r.positions), bent.positions);
});

test('at another scale the bend goes along, and so does a stretch', () => {
  const step = (type: string, params: object) => ({ id: type, type, enabled: true, params: params as never });
  const [, b, s] = variantSteps([step('bodyshape', { ...percent, handles: [{ from: [3, 6, 9], to: [3, 6, 12] }], reach: 15, keep: true }), step('stretch', { axis: 'x', amount: 3, from: 0, to: 30, where: 'plain', zone: [6, 9] })], { from: 32, to: 24 }).map((x) => x.params as Record<string, unknown>);
  const round = (v: unknown): unknown => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : Array.isArray(v) ? v.map(round) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, round(x)])) : v);
  assert.deepEqual(round([b!.handles, b!.reach, b!.keep, b!.front]), [[{ from: [4, 8, 12], to: [4, 8, 16] }], 20, true, 20]);
  assert.deepEqual(round([s!.amount, s!.zone]), [4, [8, 12]]);
});

test('a stretch of Anvil 1 says what it did when its project is opened, and does it: the car keeps its size', { skip }, async () => {
  const step = (id: string, params: object) => ({ id, type: 'stretch', enabled: true, params: params as never });
  const l = [step('a', { axis: 'x', amount: 2, from: -30, to: 30 }), step('b', { axis: 'y', amount: 2 }), step('c', { axis: 'x', amount: 2, from: -30, to: 30, where: 'even' }), step('d', { axis: 'y', amount: 2, widen: 'whole' })];
  const now = withoutOldLamps(l), size = async (s: object) => meshStats((await replayEngine(body(20), [s as never])).mesh).bounds.size.map((v) => Math.round(v * 100) / 100);
  assert.deepEqual(now.map((s) => [s.id, s.params.where, s.params.widen]), [['a', 'even', undefined], ['b', undefined, 'whole'], ['c', 'even', undefined], ['d', undefined, 'whole']]);
  assert.deepEqual([now[2], now[3]], [l[2], l[3]]);
  const [x, y, z] = meshStats(body(20)).bounds.size as [number, number, number];
  assert.deepEqual([await size({ ...now[0]!, params: { ...now[0]!.params, from: 30, to: 70 } }), await size(now[1]!)], [[x + 2, y, z], [x, y + 2, z]]);
});
