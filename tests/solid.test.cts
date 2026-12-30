'use strict';
// Make solid (engine/src/solid.cpp): the inside goes, the outside stays, and every opening is closed.
import type { Mesh } from '../src/geometry/types.ts';
import type { SolidInfo } from '../src/geometry/solid.ts';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { meshStats, replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { built, engineClient, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { box, carPieces, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const skip = !built && 'engine not built';
after(stopEngine);

const solid = async (m: Mesh, p: object = {}) => { const r = await engineClient().step('solid', p, [], m); return { positions: r.positions, indices: r.indices, info: r.info as SolidInfo }; };
const preview = async (m: Mesh) => { const r = await engineClient().query('solidpreview', m); return { ...(r.value as { wall: number; gone: number; share: number; error?: string }), faces: r.buffers[0] ? new Uint8Array(r.buffers[0]) : null }; };
/** One closed body, the right way out, that nowhere runs through itself. */
async function sound(m: Mesh, what: string) {
  const s = meshStats(m);
  assert.deepEqual([s.openEdges, s.faultyEdges, s.parts], [0, 0, 1], `${what}: open, faulty, parts`);
  assert.ok(volume(m) > 0, `${what}: looks outside`);
  assert.equal(((await engineClient().query('check', m)).value as { crossing: number }).crossing, 0, `${what}: crossing triangles`);
}
const turned = (m: Mesh): Mesh => ({ positions: m.positions, indices: m.indices.map((_, i) => m.indices[i % 3 === 1 ? i + 1 : i % 3 === 2 ? i - 1 : i]!) });

type P3 = number[];
/**
 * The made-up car as a shell of 1.2 mm with its windows and its underside open; and the same car solid. flares: its
 * arches stand out 3 mm over the sills. wells: so many of the four rooms for the wheels have a wall
 * towards the inside of the car.
 */
async function hollowCar({ flares = false, wells: closed = 0 } = {}): Promise<{ hollow: Mesh; whole: Mesh }> {
  const c = engineClient(), { add } = carPieces(), body = add.length;
  const disc = (x: number, r: number, y0: number, y1: number) => Array.from({ length: 96 }, (_, i) => { const a = ((i >> 1) / 48) * 2 * Math.PI; return [x + r * Math.cos(a), i & 1 ? y1 : y0, 5 + r * Math.sin(a)] as [number, number, number]; });
  if (flares) for (const x of [-38, 38]) for (const s of [-1, 1]) add.push(disc(x, 13.5, s * 20, s * 28));
  const hulls = (l: (readonly P3[])[]) => c.hulls(Float64Array.from(l.flat(2)), Uint32Array.from(l.map((_, i) => l.slice(0, i).reduce((n, q) => n + q.length, 0))));
  const block = (a: P3, b: P3) => [a[0]!, b[0]!].flatMap((x) => [a[1]!, b[1]!].flatMap((y) => [a[2]!, b[2]!].map((z) => [x, y, z])));
  const whole = await c.subtract(await c.union(await hulls(add)), await hulls([block([-99, -99, -9], [99, 99, 4])]));
  const inner = add.slice(0, body).map((piece, n) => {
    const lo = [0, 1, 2].map((k) => Math.min(...piece.map((p) => p[k]!))), hi = [0, 1, 2].map((k) => Math.max(...piece.map((p) => p[k]!)));
    return piece.map((p) => p.map((v, k) => (k === 2 && v < (lo[2]! + hi[2]!) / 2 ? (n ? 14 : -5) : (lo[k]! + hi[k]!) / 2 + (v - (lo[k]! + hi[k]!) / 2) * (1 - 2.4 / (hi[k]! - lo[k]!)))));
  });
  const wells = [-38, 38].flatMap((x) => (closed ? [-1, 1].map((s) => disc(x, 11, s * (closed === 3 && x > 0 && s > 0 ? 5 : 15), s * 40)) : [disc(x, 11, -40, 40)]));
  // The windows go right through: both doors, both back windows, and the two screens.
  const panes = [block([-8, -40, 24], [5, 40, 32]), block([9, -40, 24], [19, 40, 32]), [-14, 14].flatMap((y) => [[-40, y, 24], [-40, y, 32], [-9, y, 24], [-9, y, 32]]), [-14, 14].flatMap((y) => [[50, y, 24], [50, y, 32], [20, y, 24], [20, y, 32]])];
  const asMesh = async (h: number) => { const m = await c.mesh(h); return { positions: Float32Array.from(m.positions), indices: m.triangles }; };
  let shell = await c.subtract(whole, await hulls(inner));
  if (closed) shell = await c.union([shell, await c.intersect([whole, await c.union(await hulls([-38, 38].flatMap((x) => [-1, 1].map((s) => disc(x, 12.2, s * 13.8, s * 24))).slice(0, closed)))])]);
  return { hollow: await asMesh(await c.subtract(shell, [...(await hulls(wells)), ...(await hulls(panes))])), whole: await asMesh(whole) };
}

test('a hollow box loses its inside and is closed; the preview says what goes', { skip }, async () => {
  const s = shell(), pv = await preview(s);
  assert.ok(pv.share > 0.4 && pv.share < 0.5 && Math.abs(pv.wall - 1) < 0.05, JSON.stringify([pv.share, pv.wall]));
  assert.equal(pv.faces!.reduce((n, f) => n + f, 0), pv.gone);
  const out = await solid(s);
  await sound(out, 'the box');
  assert.equal(out.info.closed, 1);
  assert.equal(out.info.removed, pv.gone);
  assert.ok(Math.abs(volume(out) - 100 * 40 * 29.5) < 5, `volume ${volume(out)}`);
});

test('a car with open windows, wheel arches and underside: seven openings closed, the outside untouched, no window fallen in', { skip }, async () => {
  const { hollow, whole } = await hollowCar(), pv = await preview(hollow), out = await solid(hollow);
  await sound(out, 'the car');
  assert.equal(out.info.how, 'exact');
  assert.equal(out.info.closed, 7, 'the underside and six windows');
  // Wherever a ray from outside met the outside of the car, it meets it at the same place.
  const was = rayCaster(hollow.positions, hollow.indices), now = rayCaster(out.positions, out.indices), full = rayCaster(whole.positions, whole.indices), rays: [number[], number[]][] = [];
  for (let x = -60.3; x < 62; x += 2.1) { for (let y = -24.1; y < 25; y += 2.3) rays.push([[x, y, 90], [0, 0, -1]]); for (let z = 4.6; z < 37; z += 1.7) rays.push([[x, 90, z], [0, -1, 0]], [[x, -90, z], [0, 1, 0]]); }
  let on = 0, behind = 0, deep = 0;
  for (const [o, d] of rays) {
    const a = full(o, d), b = was(o, d), n = now(o, d);
    if (!Number.isFinite(a)) { assert.ok(!Number.isFinite(n), `nothing sticks out: ${o}`); continue; }
    if (Math.abs(a - b) < 1e-3) on++, assert.ok(Math.abs(n - a) < 1e-3, `the outside at ${o}: ${n - a}`);
    else if (o[2]! + d[2]! * a > 22 && (d[1] || Math.abs(o[1]!) < 13)) behind++, deep = Math.max(deep, n - a);  // (a window; at an arch the wall comes down behind the wing)
  }
  assert.ok(on > 2000 && behind > 100, `${on} on the outside, ${behind} through an opening`);
  // (A patch lies where the glass would: behind the edge of its window, not in the car.)
  assert.ok(deep < 4, `the deepest patch: ${deep.toFixed(2)} mm`);
  assert.ok(volume(out) > volume(whole) * 0.95 && volume(out) < volume(whole) * 1.001, `volume ${volume(out)} of ${volume(whole)}`);
  assert.ok(pv.share > 0.35 && pv.share < 0.5, `share ${pv.share}`);
});

test('the same car with a triangle missing, or inside out, comes out as the same solid', { skip }, async () => {
  const { hollow } = await hollowCar(), right = volume(await solid(hollow));
  const inside = await solid(turned(hollow));
  await sound(inside, 'inside out');
  assert.equal(inside.info.turned, true);
  assert.ok(Math.abs(volume(inside) - right) < right * 0.002);
  const torn = await solid({ positions: hollow.positions, indices: hollow.indices.slice(3) });
  assert.deepEqual([meshStats(torn).openEdges, meshStats(torn).parts], [0, 1]);
  assert.ok(Math.abs(volume(torn) - right) < right * 0.01, `${volume(torn)} against ${right}`);
});

/** Floor that looks up, at the height of the floor: a sheet as thin as nothing. In mm2. */
function sheet(m: Mesh): number {
  const P = m.positions, T = m.indices, low = meshStats(m).bounds.min[2];
  let up = 0;
  for (let f = 0; f < T.length; f += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => P.subarray(T[f + k]! * 3, T[f + k]! * 3 + 3)) as [Float32Array, Float32Array, Float32Array];
    if ([a, b, c].every((p) => p[2]! < low + 2e-3)) up += Math.max(0, (b[0]! - a[0]!) * (c[1]! - a[1]!) - (b[1]! - a[1]!) * (c[0]! - a[0]!)) / 2;
  }
  return up;
}
test('arches that stand out over the sills: the floor follows the sills and nothing sticks out beside them', { skip }, async () => {
  const { hollow, whole } = await hollowCar({ flares: true }), out = await solid(hollow), full = rayCaster(whole.positions, whole.indices), now = rayCaster(out.positions, out.indices);
  await sound(out, 'with flares');
  assert.ok(sheet(out) < 0.01, `${sheet(out)} mm2 of floor without thickness`);
  let beside = 0;
  for (let x = -20; x <= 20; x += 1.3) for (const s of [-1, 1]) for (let y = 20; y < 30; y += 0.35) {
    const a = full([x, s * y, -50], [0, 0, 1]);
    if (!Number.isFinite(a)) beside++, assert.ok(!Number.isFinite(now([x, s * y, -50], [0, 0, 1])), `beside the sill at ${x}, ${s * y}`);
  }
  assert.ok(beside > 200, `${beside} places beside the sills`);
});

/** A thin sheet, closed, with nearly all of its triangles on its two faces. */
function sheetOf(x: number, y: number, z: number, n: number): Mesh {
  const b = box(x, y, z, n), id = new Map<string, number>(), P: number[] = [], to = Array.from({ length: b.positions.length / 3 }, (_, v) => {
    const p = [b.positions[v * 3]!, b.positions[v * 3 + 1]!, b.positions[v * 3 + 2]! > 0 ? z : 0], k = p.join();
    if (!id.has(k)) id.set(k, P.length / 3), P.push(...p);
    return id.get(k)!;
  }), I: number[] = [];
  for (let f = 0; f < b.indices.length; f += 3) { const t = [0, 1, 2].map((k) => to[b.indices[f + k]!]!); if (new Set(t).size === 3) I.push(...t); }
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
}
test('the outside of a car alone is one skin, whatever stands close to it: nothing is taken away and no room is left in it', { skip }, async () => {
  const { hollow } = await hollowCar(), goes = (await preview(hollow)).faces!, skin = { positions: hollow.positions, indices: hollow.indices.filter((_, i) => !goes[(i - (i % 3)) / 3]) };
  // A roof rack of many triangles, 1 mm above the roof: close behind it there is a second surface, and little light under it.
  const rack = sheetOf(44, 44, 0.8, 40), off = skin.positions.length / 3;
  const all = { positions: Float32Array.from([...skin.positions, ...rack.positions.map((v, i) => v + [-20, -22, 38][i % 3]!)]), indices: Uint32Array.from([...skin.indices, ...rack.indices.map((v) => v + off)]) }, pv = await preview(all), out = await solid(all);
  assert.deepEqual([pv.gone, pv.wall, out.info.removed], [0, 0, 0]);
  const want = volume(await solid(hollow)) + 44 * 44 * 0.8, s = meshStats(out);
  assert.deepEqual([s.openEdges, s.faultyEdges], [0, 0]);
  assert.ok(Math.abs(volume(out) - want) < want * 0.005, `volume ${volume(out)}, it should be ${want}`);
});

test('wells for the wheels that are closed towards the car: all four stay, or all four are shut', { skip }, async () => {
  for (const [wells, name] of [[4, 'all four are closed towards the car'], [3, 'one has no wall there']] as const) {
    const { hollow } = await hollowCar({ wells }), out = await solid(hollow), now = rayCaster(out.positions, out.indices);
    await sound(out, name);
    const deep = [-38, 38].flatMap((x) => [-1, 1].map((s) => 90 - now([x, s * 90, 10], [0, -s, 0])));
    assert.ok(deep.every((v) => (wells === 4 ? Math.abs(v - 15) < 0.01 : v > 20)), `${name}: the wells end at ${deep.map((v) => v.toFixed(1))} from the middle`);
  }
});

test('one single skin, or a solid that is open below, has no inside: its openings are closed', { skip }, async () => {
  const b = box(100, 40, 30, 8), I = b.indices, low = (t: number) => [0, 1, 2].every((k) => b.positions[I[t + k]! * 3 + 2] === 0);
  const skin = { positions: b.positions, indices: I.filter((_, i) => !low(i - (i % 3))) };
  const pv = await preview(skin);
  assert.deepEqual([pv.gone, pv.wall, pv.error], [0, 0, undefined]);
  for (const m of [skin, turned(skin)]) {
    const out = await solid(m);
    await sound(out, 'the skin');
    assert.deepEqual([out.info.removed, out.info.closed], [0, 1]);
    assert.ok(Math.abs(volume(out) - 120000) < 1);
  }
});

test('with a flat bottom: solid all the way across at that height, or it says why not', { skip }, async () => {
  const out = await solid(shell(), { bottom: 10 });
  await sound(out, 'cut flat');
  assert.ok(Math.abs(meshStats(out).bounds.min[2] - 10) < 1e-4 && Math.abs(volume(out) - 80000) < 5, `volume ${volume(out)}`);
  await assert.rejects(solid(shell(), { bottom: 40 }), /above the car/);
  await assert.rejects(solid(shell(), { bottom: 'x' }), /height of the flat bottom/);
});

test('a loose piece inside the body (a seat) is taken up into it', { skip }, async () => {
  const s = shell(), seat = box(10, 10, 5, 2), at = [40, -5, 5], off = s.positions.length / 3;
  const out = await solid({ positions: Float32Array.from([...s.positions, ...seat.positions.map((v, i) => v + at[i % 3]!)]), indices: Uint32Array.from([...s.indices, ...seat.indices.map((v) => v + off)]) });
  await sound(out, 'with a seat');
  assert.equal(out.info.inside, 1);
  assert.ok(Math.abs(volume(out) - 118000) < 5);
});

test('a body that is solid already is left alone; without the engine the step says so', { skip }, async () => {
  const b = box(100, 40, 30, 8);
  await assert.rejects(solid(b), /solid already/);
  assert.match((await preview(b)).error!, /solid already/);
  assert.match(replay(b, [{ id: 's', type: 'solid', enabled: true, params: {} }]).results[0]!.error!, /Make solid needs Anvil's engine/);
});
