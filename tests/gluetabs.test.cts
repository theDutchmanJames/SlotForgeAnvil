'use strict';
// Glue tabs (engine/src/gluetabs.cpp) on made-up bodies: on a Slice and on a Split off, on a closed wall, on the same
// wall with its lower rim open, on a single skin, and with masking tape. What must hold: each tab is one with its own
// piece, keeps its room from the other one in its place and on its way there, never comes where it can be seen from
// beside the car, and is in the view exactly what is made. Skipped when the engine is not built (npm run engine).
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { replayNative }: typeof import('../src/engine-native/replay.ts') = require('../src/engine-native/replay.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { nearestPoint, rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { boxOf, turnCar }: typeof import('../src/geometry/turncar.ts') = require('../src/geometry/turncar.ts');
const { GLUE_DEFAULTS, spreadTabs }: typeof import('../src/geometry/gluetabs.ts') = require('../src/geometry/gluetabs.ts');
import type { Step } from '../src/project.ts';
import type { SliceParams } from '../src/geometry/engine.ts';
import type { CutoffParams } from '../src/geometry/cutoff.ts';
type P3 = [number, number, number];
type Mesh = { positions: Float32Array; indices: Uint32Array };
type Tape = { at: P3; r: number }[];
type Tab = { at: P3; s: number; k: number; width: number; reach: number; loose: boolean; triangles: number };
type View = { tabs: Tab[]; warnings: string[]; error: string | null; share: number };

let built = true;
try {
  enginePath();
} catch {
  built = false;
}
const skip = !built && 'engine not built';
let client: InstanceType<typeof EngineClient> = undefined!, proc: InstanceType<typeof EngineProcess> | undefined;
/** The car: a wall 1.2 mm thick, open underneath, its sides upright to z = 6 and leaning in above; the same with its lower rim open; its outside alone; the car solid. */
let closed: Mesh, open: Mesh, skin: Mesh, solid: Mesh;

const flat = (list: readonly P3[][]) => [Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0)))] as const;
const block = (a: P3, b: P3): P3[] => [a[0], b[0]].flatMap((x) => [a[1], b[1]].flatMap((y) => [a[2], b[2]].map((z): P3 => [x, y, z])));
const car = (t: number, low: number): P3[] => [-30 + t, 30 - t].flatMap((x) => [-1, 1].flatMap((s): P3[] => [[x, s * (12 - t), low], [x, s * (12 - t), 6], [x, s * (9 - t), 14.5 - t * 1.05]]));
const hulls = (...l: P3[][]) => client.hulls(...flat(l));
const without = (m: Mesh, z: number): Mesh => {
  const out: number[] = [];
  for (let t = 0; t < m.indices.length; t += 3) if (![0, 1, 2].every((k) => Math.abs(m.positions[m.indices[t + k]! * 3 + 2]! - z) < 1e-6)) out.push(...m.indices.subarray(t, t + 3));
  return { positions: m.positions, indices: Uint32Array.from(out) };
};
const meshOf = async (id: number): Promise<Mesh> => {
  const m = await client.mesh(id);
  return { positions: Float32Array.from(m.positions), indices: m.triangles };
};
const solidOf = (m: Mesh, by: P3 = [0, 0, 0]) => client.solid(Float64Array.from(m.positions, (v, i) => v + by[i % 3]!), m.indices);
before(async () => {
  if (!built) return;
  proc = new EngineProcess({ onData: (b) => client.receive(b), onExit: (why) => client.closed(why) });
  client = new EngineClient({ send: (b) => proc!.send(b) });
  await client.hello();
  const [outer, inner] = await hulls(car(0, 0), car(1.2, -5));
  solid = await meshOf(outer!), closed = await meshOf(await client.subtract(outer!, [inner!]));
  open = without(closed, 0), skin = without(solid, 0);
});
after(() => proc?.stop());

const size = async (id: number) => (await client.info(id)).volume;
/** How much two pieces are in each other, the second moved. */
const overlap = async (a: Mesh, b: Mesh, by: P3 = [0, 0, 0]) => (await size(await solidOf(a))) - (await size(await client.subtract(await solidOf(a), [await solidOf(b, by)])));
/** A step the way the app runs it. */
async function run(type: 'slice' | 'cutoff', params: SliceParams | CutoffParams, m: Mesh, tape: Tape = []) {
  const steps = [...(tape.length ? [{ id: 't', type: 'tape', enabled: true, params: { spots: tape } }] : []), { id: 's', type, enabled: true, params }] as Step[];
  const r = await replayNative(m, steps, null, {}, client, new Set((await client.hello()).steps)), last = r.results.at(-1)!;
  if (last.error) throw Error(last.error);
  const info = (last.info ?? {}) as { warnings?: string[]; glue?: number; pins?: number; fallback?: boolean };
  assert.ok(!info.fallback, 'done by the engine');
  return { mesh: r.mesh as Mesh, info, says: (info.warnings ?? []).join(' ') };
}
/** What the view shows before it is made, and the tabs as pieces of their own. */
async function view(type: 'slice' | 'cutoff', params: SliceParams | CutoffParams, m: Mesh, tape: Tape = []) {
  const r = await client.query('cutview', m, { type, params, tape }), v = r.value as View, soup = new Float32Array(r.buffers[1]!), pieces: Mesh[] = [];
  let from = 0;
  for (const t of v.tabs) {
    // (its corners one again)
    const at = new Map<string, number>(), positions: number[] = [], indices: number[] = [];
    for (let i = from; i < from + t.triangles * 9; i += 3) {
      const key = `${soup[i]},${soup[i + 1]},${soup[i + 2]}`;
      if (!at.has(key)) at.set(key, at.size), positions.push(soup[i]!, soup[i + 1]!, soup[i + 2]!);
      indices.push(at.get(key)!);
    }
    pieces.push({ positions: Float32Array.from(positions), indices: Uint32Array.from(indices) }), from += t.triangles * 9;
  }
  return { ...v, pieces, faces: new Uint8Array(r.buffers[0]!), says: v.warnings.join(' ') };
}
/** The two halves of a slice, the second moved back: the first of the mesh's parts that lie past the gap is where it begins. */
function halves(m: Mesh, axis: number, cut: number, gap: number) {
  const { positions: P, indices: I } = m, up = Int32Array.from({ length: P.length / 3 }, (_, i) => i);
  const root = (v: number) => { while (up[v] !== v) v = up[v] = up[up[v]!]!; return v; };
  for (let t = 0; t < I.length; t += 3) for (const k of [1, 2]) up[root(I[t]!)] = root(I[t + k]!);
  const high = new Map<number, number>();
  for (let v = 0; v < up.length; v++) high.set(root(v), Math.max(high.get(root(v)) ?? -Infinity, P[v * 3 + axis]!));
  const pick = (second: boolean): Mesh => {
    const to = new Map<number, number>(), positions: number[] = [], indices: number[] = [];
    for (let t = 0; t < I.length; t += 3) {
      if (high.get(root(I[t]!))! > cut + gap + 1e-3 !== second) continue;
      for (const v of I.subarray(t, t + 3)) {
        if (!to.has(v)) to.set(v, to.size), positions.push(...[0, 1, 2].map((k) => P[v * 3 + k]! - (second && k === axis ? gap : 0)));
        indices.push(to.get(v)!);
      }
    }
    return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
  };
  return { first: pick(false), second: pick(true) };
}
const points = (m: Mesh): P3[] => Array.from({ length: m.positions.length / 3 }, (_, v) => [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!]);
/** The least room a tab has from the other piece, past the cut. */
function room(tab: Mesh, other: Mesh, axis: number, cut: number, way: number) {
  const near = nearestPoint(other.positions, other.indices), P = points(tab);
  let least = Infinity;
  for (let t = 0; t < tab.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => P[tab.indices[t + k]!]!) as [P3, P3, P3];
    for (const [p, q] of [[1, 0], [0, 1], [0, 0], [0.5, 0.5], [0.5, 0], [0, 0.5], [0.33, 0.33]] as const) {
      const at = [0, 1, 2].map((k) => a[k]! + (b[k]! - a[k]!) * p + (c[k]! - a[k]!) * q) as P3;
      if ((at[axis]! - cut) * way > 0.02) least = Math.min(least, near(at)?.d ?? Infinity);
    }
  }
  return least;
}
const crossing = async (m: Mesh) => ((await client.query('check', m)).value as { crossing: number }).crossing;
/** How near a piece comes to a surface anywhere. */
function least(tab: Mesh, to: Mesh) {
  const near = nearestPoint(to.positions, to.indices), P = points(tab);
  let d = Infinity;
  for (let t = 0; t < tab.indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => P[tab.indices[t + k]!]!) as [P3, P3, P3], n = Math.min(12, Math.ceil(Math.max(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), Math.hypot(a[0] - c[0], a[1] - c[1], a[2] - c[2]), 0.3) / 0.3));
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) d = Math.min(d, near([0, 1, 2].map((k) => (a[k]! * i + b[k]! * j + c[k]! * (n - i - j)) / n) as P3)?.d ?? Infinity);
  }
  return d;
}
const near = (a: number, b: number, give: number, what: string) => assert.ok(Math.abs(a - b) <= give, `${what}: ${a}, and it should be ${b}`);
const glue = { ...GLUE_DEFAULTS, on: 'below', tabs: spreadTabs(4) };
const slices: [string, SliceParams, number, number][] = [
  ['across', { axis: 'x', at: 4, keep: 'both', cap: true, gap: 20 }, 0, 4],
  ['level', { axis: 'z', at: 5, keep: 'both', cap: true, gap: 20 }, 2, 5],
];

for (const [name, slice, axis, cut] of slices)
  for (const on of ['below', 'above'])
    test(`a slice ${name}, the tabs on the piece ${on}: one with it, clear of the other, and in the view just as they are made`, { skip }, async () => {
      for (const m of [closed, open]) {
        const p = { ...slice, glue: { ...glue, on } }, r = await run('slice', p, m), v = await view('slice', p, m), plain = await run('slice', { ...slice, joint: 'plain' }, m);
        assert.equal(r.info.glue, 4), assert.equal(v.tabs.length, 4), assert.equal(v.error, null);
        const s = meshStats(r.mesh), s0 = meshStats(plain.mesh);
        assert.equal(s.parts, s0.parts, 'no tab lies loose'), assert.equal(s.faultyEdges, 0);
        if (m === open) continue;
        assert.equal(s.openEdges, 0);
        assert.equal((await client.query('check', r.mesh)).value && ((await client.query('check', r.mesh)).value as { crossing: number }).crossing, 0, 'nothing runs through anything');
        const h = halves(r.mesh, axis, cut, 20), h0 = halves(plain.mesh, axis, cut, 20), own = on === 'below' ? 'first' : 'second', other = on === 'below' ? 'second' : 'first', way = on === 'below' ? 1 : -1;
        // Together, and drawn apart straight.
        for (const by of [0, 0.5, 1.5, 3]) assert.ok((await overlap(h[own], h[other], [0, 1, 2].map((k) => (k === axis ? by * way : 0)) as P3)) < 2e-3, `they pass each other at ${by} mm`);
        for (const [i, t] of v.pieces.entries()) {
          near(v.tabs[i]!.width, 6, 0.01, 'width'), assert.ok(v.tabs[i]!.reach > 3 && v.tabs[i]!.reach < 4.01);
          const far = Math.max(...points(t).map((q) => (q[axis]! - cut) * way));
          near(far, v.tabs[i]!.reach, 0.01, 'it sticks out'), near(room(t, h[other], axis, cut, way), 0.15, 0.02, 'its room');
          // (well held: a good part of it lies in its own wall)
          assert.ok((await overlap(t, h0[own])) > 0.25 * 6 * 2, 'it reaches into its wall');
        }
        // The view's tabs put on the plain half make the very half that was made.
        const all = await client.union([await solidOf(h0[own]), ...(await Promise.all(v.pieces.map((t) => solidOf(t))))]), made = await solidOf(h[own]);
        near(await size(all), await size(made), 0.02, 'as much as the view shows'), assert.ok((await size(await client.subtract(all, [made]))) < 0.02 && (await size(await client.subtract(made, [all]))) < 0.02, 'and in the same place');
      }
    });

test('a tab follows a wall that leans, in on the one side of the cut and out on the other', { skip }, async () => {
  // At z = 5 the sides are upright below and lean in from 6 on: a straight strip would run into the wall.
  const p = { ...slices[1]![1], glue: { ...glue, tabs: [{ s: 0.25 }], reach: 6 } }, v = await view('slice', p, closed), t = points(v.pieces[0]!), in5 = Math.min(...t.filter((q) => q[2] < 5.01 && q[2] > 4.9).map((q) => Math.abs(q[1]))), in11 = Math.min(...t.filter((q) => q[2] > 10.9).map((q) => Math.abs(q[1])));
  near(v.tabs[0]!.reach, 6, 0.01, 'reach'), assert.ok(in5 - in11 > 1.5, `it leans in with the wall: ${in5} at the cut, ${in11} at its tip`);
});

test('no tab in a window, and where the wall ends a tab ends too', { skip }, async () => {
  // A window in both sides, right over the cut, from x = -12 to 12.
  const m = await meshOf(await client.subtract(await solidOf(closed), await hulls(block([-12, -20, 6.2], [12, 20, 10])))), p = { ...slices[1]![1], glue: { ...glue, tabs: spreadTabs(8) } }, v = await view('slice', p, m);
  assert.equal(v.tabs.length, 8);
  for (const [i, t] of v.pieces.entries()) for (const q of points(t)) assert.ok(Math.abs(q[0]) > 11.9 || Math.abs(q[1]) < 5 || q[2] < 6.3, `tab ${i + 1} stands in the window at ${q}`);
  const r = await run('slice', p, m), h = halves(r.mesh, 2, 5, 20);
  assert.equal(meshStats(r.mesh).parts, 2), assert.ok((await overlap(h.first, h.second)) < 2e-3);
  // A window 2.5 mm over the cut: there a tab is as high as the wall is.
  const low = await meshOf(await client.subtract(await solidOf(closed), await hulls(block([-28, -20, 7.5], [28, 20, 10])))), w = await view('slice', { ...p, glue: { ...glue, tabs: [{ s: 0.25 }] } }, low);
  near(w.tabs[0]!.reach, 2.5, 0.3, 'no higher than the sill'), assert.match(w.says, /reaches 2\.\d mm past the cut: the wall behind it ends there/);
});

test('a rib or a post in the way: the tab goes beside it', { skip }, async () => {
  const rib = await meshOf(await client.union([await solidOf(closed), ...(await hulls(block([5, 6, 0.5], [12, 11.5, 14]), block([5, -11.5, 0.5], [12, -6, 14])))]));
  const p = { ...slices[1]![1], glue: { ...glue, tabs: spreadTabs(8) } }, r = await run('slice', p, rib), h = halves(r.mesh, 2, 5, 20);
  assert.equal(r.info.glue, 8);
  for (const by of [0, 1, 3]) assert.ok((await overlap(h.first, h.second, [0, 0, by])) < 2e-3, `they pass each other at ${by} mm`);
});

test('more tabs than fit: narrower first, then fewer, and it says which', { skip }, async () => {
  const p = (tabs: number) => ({ ...slices[0]![1], glue: { ...glue, tabs: spreadTabs(tabs) } });
  const some = await run('slice', p(7), closed), many = await run('slice', p(24), closed), h = halves(many.mesh, 0, 4, 20);
  assert.equal(some.info.glue, 7), assert.ok(many.info.glue! < 24 && many.info.glue! >= 7);
  assert.match(many.says, /left out: there is no room for them along the inside of the wall/);
  assert.ok((await overlap(h.first, h.second)) < 2e-3), assert.equal(meshStats(many.mesh).parts, 2);
});

test('masking tape: no tab lies on it, and what is under it stays', { skip }, async () => {
  const tape: Tape = [{ at: [4, 0, 14], r: 5 }], p = { ...slices[0]![1], glue: { ...glue, tabs: spreadTabs(6) } };
  for (const m of [closed, open]) {
    const bare = await view('slice', p, m), v = await view('slice', p, m, tape), r = await run('slice', p, m, tape), reach = (t: Mesh) => Math.min(...points(t).map((q) => Math.hypot(q[0] - 4, q[1], q[2] - 14)));
    assert.ok(bare.pieces.some((t) => reach(t) < 5), 'without the tape there is one'), assert.ok(v.pieces.every((t) => reach(t) > 4.95), 'with it there is none');
    assert.equal(r.info.glue, v.tabs.length), assert.ok(v.tabs.length >= 4);
  }
  assert.match((await view('slice', p, closed, [{ at: [4, 0, 5], r: 40 }])).says, /masking tape and the shape of the wall leave no room/);
});

test('on a single skin the tabs are loose pieces inside it, and it says so', { skip }, async () => {
  const p = { ...slices[0]![1], glue }, r = await run('slice', p, skin), v = await view('slice', p, skin);
  assert.equal(r.info.glue, 4), assert.match(r.says, /loose pieces: the body is a single thin skin there/), assert.equal(meshStats(r.mesh).parts, 6);
  assert.ok(v.tabs.every((t) => t.loose));
  // (nothing of them comes out through the skin)
  for (const t of v.pieces) assert.ok((await overlap(t, solid)) > (await size(await solidOf(t))) - 1e-3);
  // They keep the room from the skin they lie under all over, on their own side of the cut as well: also
  // where the skin has a groove that comes far in, between two places where it was felt.
  const groove = without(await meshOf(await client.subtract(await solidOf(solid), await hulls(...[-7, -3.1, 1.2, 5.3].flatMap((y) => [[[-20, y - 0.1, 15], [20, y - 0.1, 15], [-20, y + 0.1, 15], [20, y + 0.1, 15], [-20, y, 13.8], [20, y, 13.8]] as P3[]])))), 0);
  for (const m of [skin, groove])
    for (const on of ['below', 'above']) for (const clearance of [0.15, 0]) {
      const q = { ...slices[0]![1], glue: { ...glue, on, clearance, tabs: spreadTabs(6) } }, w = await view('slice', q, m), made = await run('slice', q, m), bare = await run('slice', { ...slices[0]![1], joint: 'plain' }, m);
      assert.equal(await crossing(made.mesh), await crossing(bare.mesh), 'no tab runs through the skin');
      for (const t of w.pieces) assert.ok(least(t, m) > Math.max(0.01, 0.8 * clearance), `a tab lies ${least(t, m)} from the skin with ${clearance} asked`);
    }
});

test('0 as room: the pieces still go together, and nothing stands in the other wall', { skip }, async () => {
  // (the second has fine ridges along the inside, 0.12 mm wide, that lie between two places where the wall is felt)
  const fine = await meshOf(await client.union([await solidOf(closed), ...(await hulls(...Array.from({ length: 24 }, (_, i) => block([4.5, -6.05 + i * 0.53, 13], [25, -5.93 + i * 0.53, 13.6]))))]));
  for (const m of [closed, fine]) for (const [width, reach] of [[8, 5], [6, 4]] as const) {
    const p = { ...slices[0]![1], glue: { ...glue, clearance: 0, width, reach } }, r = await run('slice', p, m), h = halves(r.mesh, 0, 4, 20);
    assert.equal(r.info.glue, 4), assert.equal(meshStats(r.mesh).parts, 2);
    for (const by of [0, 0.5, 1.5, 3]) assert.ok((await overlap(h.first, h.second, [by, 0, 0])) < 3e-3, `they pass each other at ${by} mm`);
  }
});

test('a tab stays on its side of the car when it goes to the other piece', { skip }, async () => {
  for (const [name, slice] of slices)
    for (const s of [0.1, 0.3, 0.6, 0.9]) {
      const [a, b] = await Promise.all(['below', 'above'].map(async (on) => (await view('slice', { ...slice, glue: { ...glue, on, tabs: [{ s }] } }, closed)).tabs[0]!));
      assert.ok(Math.hypot(...[0, 1, 2].map((k) => a!.at[k]! - b!.at[k]!)) < 1.5, `${name}, ${s}: at ${a!.at} on the one piece and at ${b!.at} on the other`);
    }
});

test('the car turned over, about or mirrored: every tab stays in its place, and as wide', { skip }, async () => {
  const orient = (p: object) => ({ id: 'o', type: 'orient', enabled: true, params: { front: '-x', up: '+z', ...p } }), cuts: ['slice' | 'cutoff', SliceParams | CutoffParams][] = [];
  for (const [, slice] of slices) for (const on of ['below', 'above']) cuts.push(['slice', { ...slice, glue: { ...glue, on, tabs: [0.07, 0.3, 0.42, 0.8].map((s) => ({ s })) } }]);
  cuts.push(['cutoff', { ...NOSE, split: { count: 0, gap: 20, glue: { ...GLUE_DEFAULTS, on: 'part', tabs: [0.07, 0.3, 0.8].map((s) => ({ s, k: 0 })) } } }]);
  for (const [type, params] of cuts) {
    const was = await view(type, params, closed);
    for (const to of [{ up: '-z' }, { front: '+x' }, { mirror: true }, { up: '-z', mirror: true }, { up: '+y' }]) {
      const step = { id: 's', type, enabled: true, params }, { steps, turn, doubt } = turnCar(boxOf(closed.positions), [orient({}), step] as never, [orient(to), step] as never, false, new Set([type])), go = (p: ArrayLike<number>) => [0, 1, 2].map((k) => turn!.m[k]![0]! * p[0]! + turn!.m[k]![1]! * p[1]! + turn!.m[k]![2]! * p[2]! + turn!.t[k]!) as P3;
      const lies: Mesh = { positions: Float32Array.from(points(closed).flatMap(go)), indices: 'mirror' in to ? closed.indices.map((_, i, a) => a[i % 3 ? i + (i % 3 === 1 ? 1 : -1) : i]!) : closed.indices };
      const now = await view(type, steps[1]!.params as never, lies), what = `${type} ${JSON.stringify(params).slice(0, 40)}, ${JSON.stringify(to)}`;
      assert.deepEqual([now.error, now.says, doubt], [null, was.says, []], what), assert.equal(now.tabs.length, was.tabs.length, what);
      for (const [i, t] of now.tabs.entries()) { const at = go(was.tabs[i]!.at); assert.ok(Math.hypot(...at.map((v, k) => v - t.at[k]!)) < 0.3, `${what}: tab ${i + 1} at ${t.at}, and it was at ${at}`), near(t.width, was.tabs[i]!.width, 0.01, 'its width'); }
    }
  }
  // Asked for while the car lay upside down, when there was no place for them: there is one as soon as it lies right.
  const over = (m: Mesh): Mesh => ({ positions: m.positions.map((v, i) => (i % 3 ? -v : v) + (i % 3 === 2 ? 14.5 : 0)), indices: m.indices }), p = { ...slices[0]![1], glue };
  assert.equal((await view('slice', p, over(closed))).tabs.length, 0);
  assert.equal((await view('slice', { ...p, glue: { ...glue, turned: [[1, 0, 0], [0, -1, 0], [0, 0, -1]] } } as SliceParams, closed)).tabs.length, 4);
});

test('a solid body has no inside for tabs, and it says what to do', { skip }, async () => {
  const r = await run('slice', { ...slices[0]![1], glue }, solid);
  assert.equal(r.info.glue, 0), assert.match(r.says, /the body is solid at this cut.*Use pins, or hollow the body first/), assert.equal(meshStats(r.mesh).parts, 2);
});

// ------------------------------------------------------------ Split off
/** The nose off, and a corner of the tail on a slant. */
const NOSE = { cuts: [{ at: [-12, 0, 7], normal: [-1, 0, 0], up: [0, 0, 1], w: 40, h: 40 }] };
const CORNER = { cuts: [{ at: [24, 8, 7], normal: [Math.SQRT1_2, Math.SQRT1_2, 0], up: [0, 0, 1], w: 40, h: 40 }], mirror: true };
test('split off: tabs on the body or on the part, beside pins too', { skip }, async () => {
  for (const on of ['body', 'part'] as const)
    for (const count of [0, 2]) {
      const p: CutoffParams = { ...NOSE, split: { count, diameter: 0.6, length: 1.5, clearance: 0.1, on: 'auto', gap: 20, glue: { ...GLUE_DEFAULTS, on, tabs: spreadTabs(4).map((t) => ({ ...t, k: 0 })) } } };
      const r = await run('cutoff', p, closed), v = await view('cutoff', p, closed), s = meshStats(r.mesh);
      assert.equal(r.info.glue, 4), assert.equal(v.tabs.length, 4), assert.equal(s.parts, 2), assert.equal(s.openEdges, 0), assert.equal(s.faultyEdges, 0);
      const back = { positions: r.mesh.positions.map((v, i) => (i % 3 === 0 ? -v : v)), indices: r.mesh.indices.map((_, i, a) => a[i % 3 ? i + (i % 3 === 1 ? 1 : -1) : i]!) }, h = halves(back, 0, 12, 20);
      for (const by of [0, 1, 3]) assert.ok((await overlap(h.first, h.second, [by, 0, 0])) < 2e-3, `${on}, ${count} pins: they pass each other at ${by} mm`);
    }
});
test('split off: the mirrored plane gets the same tabs on its own side', { skip }, async () => {
  const p: CutoffParams = { ...CORNER, split: { count: 0, gap: 8, glue: { on: 'body', tabs: [{ s: 0.3, k: 0 }, { s: 0.8, k: 0 }], width: 3, reach: 2, thick: 0.6, clearance: 0.1 } } };
  const v = await view('cutoff', p, closed), r = await run('cutoff', p, closed);
  assert.equal(v.tabs.length, 4), assert.equal(r.info.glue, 4), assert.equal(meshStats(r.mesh).parts, 3), assert.equal(meshStats(r.mesh).openEdges, 0);
  const [a, b, c, d] = v.tabs as [Tab, Tab, Tab, Tab];
  for (const [x, y] of [[a, c], [b, d]] as const) near(Math.hypot(x.at[0] - y.at[0], x.at[1] + y.at[1], x.at[2] - y.at[2]), 0, 0.05, 'the same place on the other side'), near(x.reach, y.reach, 0.01, 'as long');
  // (one side changed: there the tab is fitted to what is there)
  const other = await meshOf(await client.subtract(await solidOf(closed), await hulls(block([14, -20, 3], [40, -5, 11])))), w = await view('cutoff', p, other);
  assert.ok(w.tabs.length >= 2 && w.tabs.length < 5), assert.ok(w.says.length > 0);
});

// ------------------------------------------------------------ what the view says of a cut
test('the view says what goes, how much of the body that is, and what is wrong', { skip }, async () => {
  const v = await view('cutoff', NOSE, closed), gone = new Set<number>();
  v.faces.forEach((f, i) => f && gone.add(i));
  assert.equal(v.faces.length, closed.indices.length / 3), assert.ok(gone.size > 0 && v.share > 0.2 && v.share < 0.5);
  const x = (t: number) => [0, 1, 2].map((k) => closed.positions[closed.indices[t * 3 + k]! * 3]!);
  for (let t = 0; t < v.faces.length; t++) if (Math.max(...x(t)) < -12.01) assert.ok(gone.has(t)); else if (Math.min(...x(t)) > -11.99) assert.ok(!gone.has(t));
  const at = async (more: object) => (await view('cutoff', { cuts: [{ ...NOSE.cuts[0]!, ...more }] }, closed)).error;
  assert.match((await at({ normal: [1, 0, 0] }))!, /most of the model/), assert.match((await at({ w: 3, h: 3 }))!, /all the way through the part/), assert.match((await at({ at: [-60, 0, 7] }))!, /Nothing is cut off/);
  assert.match((await view('slice', { ...slices[0]![1], axis: 'q', glue } as SliceParams, closed)).error!, /Choose the direction/);
});
test('a slice is set the way the panel sets it: a direction, a place and a slope', { skip }, async () => {
  const ray = rayCaster(solid.positions, solid.indices);
  assert.ok(Number.isFinite(ray([0, 0, 50], [0, 0, -1])));
  const t = Math.tan(Math.PI / 9), r = await run('slice', { axis: 'z', at: 6, tilt: 20, lean: 'x', pivot: 10, keep: 'below', cap: true }, solid), P = points(r.mesh);
  for (const p of P) assert.ok(p[2] <= 6 + t * (p[0] - 10) + 1e-4, 'nothing above the slope');
  near(Math.max(...P.filter((p) => Math.abs(p[0] - 10) < 13).map((p) => p[2] - t * (p[0] - 10))), 6, 1e-3, 'up to it'), assert.equal(meshStats(r.mesh).openEdges, 0);
  const wrong = (more: object) => run('slice', { axis: 'z', at: 6, keep: 'below', ...more } as SliceParams, solid);
  await assert.rejects(wrong({ tilt: 20, lean: 'z' }), /which way the cut slopes/), await assert.rejects(wrong({ tilt: 85, lean: 'x' }), /between -80 and 80/), await assert.rejects(wrong({ at: null }), /Enter where to cut/), await assert.rejects(wrong({ axis: '' }), /direction of the cut/);
});
