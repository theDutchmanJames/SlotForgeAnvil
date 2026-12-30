'use strict';
// Windows in a body that is not one closed solid (engine/src/windowmake.cpp and windowseat.cpp, on workbody.h):
// open underneath, with holes, or a single skin; and with masking tape. The engine cuts them itself, the rest of
// the body stays as it was to the last corner, and what cannot be done is said, by the window's name.
import type { Mesh, Vec3 } from '../src/geometry/types.ts';
import type { EngineTestModule } from './engine-test.cts';
const { test, after } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { hollowBox, box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineClient, stopEngine }: EngineTestModule = require('./engine-test.cts');
const skip = built ? false : 'the engine is not built (npm run engine)';
after(() => stopEngine());

type Outline = { id: string; name: string; state: string; points: Vec3[]; normal: Vec3; [k: string]: unknown };
type Info = { how?: string; fallback?: boolean; warnings: string[]; cut: number; filled: number; recessed: number; loose?: { window: string }[]; bands?: { made: boolean; why?: string }[]; seat?: { id: string; made: boolean; why?: string }[]; windows: { name: string; shut?: boolean }[] };

// The bodies: 100 long, y from -20 to 20, 30 high, the wall 1 mm.
const N = 16;
const cornersOf = (m: Mesh, f: number): Vec3[] => [0, 1, 2].map((k) => { const v = m.indices[f + k]! * 3; return [m.positions[v]!, m.positions[v + 1]!, m.positions[v + 2]!]; });
const without = (m: Mesh, gone: (p: Vec3[], f: number) => boolean): Mesh => ({ positions: m.positions, indices: m.indices.filter((_, i) => !gone(cornersOf(m, i - (i % 3)), i - (i % 3))) });
const closed = () => hollowBox(100, 40, 30, N, 1, 0.5);
/** The ring between the outer and the inner wall left out: two rims underneath. */
const under = () => without(closed(), (p) => p.every((c) => c[2] === 0.5));
/** Three single triangles gone: in the roof, in the far side and in the wall inside. */
const holes = () => { const at = new Set<number>(); return without(closed(), (p, f) => { const k = p.every((c) => c[2] === 30) ? 1 : p.every((c) => c[1] === 20) ? 2 : p.every((c) => c[0] === 1) ? 3 : 0; return at.has(f) || (!!k && !at.has(-k) && !!at.add(-k).add(f)); }); };
/** Only the outside: one surface with air behind it. */
const skin = (): Mesh => { const m = closed(); return { positions: m.positions, indices: m.indices.slice(0, 5 * N * N * 6) }; };

/** A window with round corners on the side wall at y = -20, from (x, z), w wide and h high. */
function pane(id: string, x: number, z: number, w: number, h: number, more: Partial<Outline> = {}, r = 2): Outline {
  const points: Vec3[] = [];
  const at: [number, number, number][] = [[x + w - r, z + r, -90], [x + w - r, z + h - r, 0], [x + r, z + h - r, 90], [x + r, z + r, 180]];
  for (const [cx, cz, from] of at) for (let k = 0; k <= 6; k++) points.push([cx + r * Math.cos(((from + k * 15) * Math.PI) / 180), -20, cz + r * Math.sin(((from + k * 15) * Math.PI) / 180)]);
  return { id, name: id, state: 'open', kind: 'inside', thick: 1, setback: 0, overlap: 0, rebate: false, points, normal: [0, -1, 0], ...more };
}
async function windows(mesh: Mesh, outlines: Outline[], more: object = {}, tape: object[] = []) {
  const r = await engineClient().step('windows', { outlines, depth: 3, recess: 0.3, minWall: 0.6, relief: 0, pane: 1, openSeat: 'lip', ...more }, tape, mesh);
  const info = r.info as unknown as Info;
  assert.equal(info.how, 'exact', 'the engine did it');
  assert.ok(!('fallback' in info), 'nothing is handed back');
  return { mesh: { positions: r.positions, indices: r.indices } as Mesh, info };
}
/** Where a line through (x, z) along y meets the surface: y, and whether it goes in there (1) or out (-1). */
function along(m: Mesh, x: number, z: number): [number, number][] {
  const out: [number, number][] = [];
  for (let f = 0; f < m.indices.length; f += 3) {
    const [a, b, c] = cornersOf(m, f) as [Vec3, Vec3, Vec3];
    const D = (b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2]);
    if (Math.abs(D) < 1e-12) continue;
    const u = ((x - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (z - a[2])) / D, v = ((b[0] - a[0]) * (z - a[2]) - (x - a[0]) * (b[2] - a[2])) / D;
    if (u < 0 || v < 0 || u + v > 1) continue;
    out.push([a[1] + u * (b[1] - a[1]) + v * (c[1] - a[1]), D > 0 ? 1 : -1]);
  }
  // (a line along an edge meets both triangles there)
  return out.sort((p, q) => p[0] - q[0]).filter((p, i, all) => !i || Math.abs(p[0] - all[i - 1]![0]) > 1e-6 || p[1] !== all[i - 1]![1]);
}
const wallAt = (m: Mesh, x: number, z: number) => along(m, x, z).filter(([y]) => y < 0);
const nameOf = (p: Vec3[]) => { const c = p.map((q) => q.join(',')); const k = c.indexOf([...c].sort()[0]!); return [c[k], c[(k + 1) % 3], c[(k + 2) % 3]].join('|'); };
const namesOf = (m: Mesh, some: (p: Vec3[]) => boolean = () => true) => { const s = new Map<string, number>(); for (let f = 0; f < m.indices.length; f += 3) { const p = cornersOf(m, f); if (some(p)) s.set(nameOf(p), (s.get(nameOf(p)) ?? 0) + 1); } return s; };
/** The open edges, corner for corner. */
function rims(m: Mesh, some: (p: Vec3) => boolean = () => true): string[] {
  const n = new Map<string, number>();
  for (let f = 0; f < m.indices.length; f += 3) {
    const p = cornersOf(m, f);
    for (let k = 0; k < 3; k++) {
      const a = p[k]!.join(','), b = p[(k + 1) % 3]!.join(','), e = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (some(p[k]!) && some(p[(k + 1) % 3]!)) n.set(e, (n.get(e) ?? 0) + (a < b ? 1 : -1));
    }
  }
  return [...n].filter(([, k]) => k).map(([e]) => e).sort();
}
/** Every triangle that has no corner on the window's side is there as it was, and nothing else is. */
function restAsItWas(was: Mesh, now: Mesh) {
  const far = (p: Vec3[]) => p.every((c) => c[1] > -18);
  assert.deepEqual(namesOf(now, far), namesOf(was, far));
}
async function sound(m: Mesh, parts = 1) {
  const c = (await engineClient().query('check', m, {})).value as { crossing: number; flipped: number; specks: number; parts: unknown[] };
  assert.equal(c.crossing, 0, 'nothing crosses');
  assert.equal(c.flipped, 0, 'every triangle faces as its neighbours do');
  assert.equal(c.parts.length, parts, 'nothing is loose');
  assert.equal(c.specks, 0);
}
/** Open at its middle and close to its edge; the wall beside it as it was. */
function opened(m: Mesh, x: number, z: number, w: number, h: number) {
  for (const [a, b] of [[x + w / 2, z + h / 2], [x + 0.1, z + h / 2 + 0.03], [x + w - 0.1, z + h / 2 + 0.03], [x + w / 2 + 0.03, z + 0.1], [x + w / 2 + 0.03, z + h - 0.1]] as const) assert.deepEqual(wallAt(m, a, b), [], `open at ${a}, ${b}`);
  for (const [a, b] of [[x - 0.1, z + h / 2 + 0.03], [x + w + 0.1, z + h / 2 + 0.03], [x + w / 2 + 0.03, z - 0.1]] as const) assert.ok(wallAt(m, a, b).length > 0, `wall at ${a}, ${b}`);
}

const BODIES: [string, () => Mesh][] = [['closed', closed], ['open underneath', under], ['with holes', holes]];
for (const [what, make] of BODIES)
  test(`A body ${what}: an opening, a painted window and a filled one, and the rest as it was`, { skip }, async () => {
    const was = make();
    const { mesh, info } = await windows(was, [pane('Door', 15, 8, 20, 14), pane('Back', 45, 8, 20, 14, { state: 'recess' })]);
    assert.deepEqual(info.warnings, []);
    assert.deepEqual([info.cut, info.recessed], [1, 1]);
    opened(mesh, 15, 8, 20, 14);
    // The painted one: sunk 0.3, the wall behind it whole.
    const wall = wallAt(mesh, 55, 15);
    assert.equal(wall.length, 2);
    assert.ok(Math.abs(wall[0]![0] + 19.7) < 0.01 && wall[1]![0] - wall[0]![0] > 0.95, `sunk with its wall behind it: ${wall}`);
    restAsItWas(was, mesh);
    assert.deepEqual(rims(mesh), rims(was), 'the open edges are the same, corner for corner');
    await sound(mesh);
    // And closed again with a pane.
    const shut = await windows(mesh, [pane('Door', 15, 8, 20, 14, { state: 'fill' })]);
    assert.equal(shut.info.filled, 1);
    assert.equal(wallAt(shut.mesh, 25, 15).length, 2);
    assert.deepEqual(rims(shut.mesh), rims(was));
    restAsItWas(was, shut.mesh);
    await sound(shut.mesh, what === 'open underneath' ? 2 : 1);  // (outside and inside meet at the opening only)
  });

test('An open body gets the same windows as the closed one', { skip }, async () => {
  const list = [pane('Door', 15, 8, 20, 14, { rebate: true, thick: 0.8 }), pane('Back', 45, 8, 20, 14)];
  const [a, b] = [await windows(closed(), list), await windows(under(), list)];
  const side = (p: Vec3[]) => p.every((c) => c[1] < -17 && c[2] > 1);
  // (the same places along the wall: how it is divided in triangles may differ)
  for (let x = 12.03; x < 70; x += 1.37) for (let z = 5.02; z < 25; z += 1.21) {
    const [p, q] = [wallAt(a.mesh, x, z), wallAt(b.mesh, x, z)];
    assert.equal(q.length, p.length, `at ${x}, ${z}`);
    p.forEach(([y, s], i) => assert.ok(Math.abs(y - q[i]![0]) < 1e-4 && s === q[i]![1], `at ${x}, ${z}: ${p} and ${q}`));
  }
  assert.ok(namesOf(b.mesh, side).size > 100);
});

test('A single skin: only the opening, no faces in the air, and it says that there is no seat', { skip }, async () => {
  const was = skin();
  const list = [pane('Door', 15, 8, 20, 14, { rebate: true, thick: 0.8 }), pane('Back', 45, 8, 20, 14)];
  const { mesh, info } = await windows(was, list, { seat: { width: 1.8, wall: 0.8 }, band: { width: 0.6, height: 0.25 } });
  assert.equal(info.cut, 2);
  opened(mesh, 15, 8, 20, 14), opened(mesh, 45, 8, 20, 14);
  for (let i = 0; i < mesh.positions.length; i += 3) assert.ok(mesh.positions[i + 1]! > 19.99 || mesh.positions[i + 1]! < -19.99 || mesh.positions[i]! < 0.01 || mesh.positions[i]! > 99.99 || mesh.positions[i + 2]! > 29.99, 'every corner lies on the skin');
  restAsItWas(was, mesh);
  assert.deepEqual(rims(mesh, (p) => p[2] < 1), rims(was), 'the open side is the same');
  await sound(mesh);
  const said = info.warnings.filter((w) => /no wall for a seat. Only the opening is made/.test(w));
  assert.ok(said.some((w) => w.startsWith('Door: ')) && said.some((w) => /^Door and back: /.test(w)), info.warnings.join('\n'));
  assert.deepEqual(info.seat!.map((s) => [s.made, s.why]), [[false, 'skin'], [false, 'skin']]);
  assert.deepEqual(info.bands!.map((b) => [b.made, b.why]), [[false, 'skin'], [false, 'skin']]);
});

test('A single skin: painted glass is the skin itself, sunk; a hole is closed the same way', { skip }, async () => {
  const was = skin();
  const painted = await windows(was, [pane('Door', 15, 8, 20, 14, { state: 'recess' })]);
  assert.deepEqual(wallAt(painted.mesh, 25, 15).map(([y]) => Math.round(y * 100) / 100), [-19.7]);
  assert.deepEqual(rims(painted.mesh), rims(was), 'no new open edges');
  restAsItWas(was, painted.mesh);
  await sound(painted.mesh);
  const cut = await windows(was, [pane('Door', 15, 8, 20, 14)]);
  const shut = await windows(cut.mesh, [pane('Door', 15, 8, 20, 14, { state: 'fill' })]);
  assert.equal(shut.info.filled, 1);
  assert.deepEqual(wallAt(shut.mesh, 25, 15).map(([y]) => Math.round(y * 100) / 100), [-19.7]);
  assert.deepEqual(rims(shut.mesh), rims(was), 'the hole is closed');
  await sound(shut.mesh);
});

test('A single skin: a window of another shape where the model has a hole', { skip }, async () => {
  const was = skin(), old = pane('Door', 15, 8, 20, 14), cut = await windows(was, [old]);
  const { mesh, info } = await windows(cut.mesh, [pane('Door', 18, 10, 12, 9, { was: { points: old.points, normal: old.normal } })]);
  assert.equal(info.cut, 1);
  opened(mesh, 18, 10, 12, 9);
  assert.equal(wallAt(mesh, 33, 15).length, 1, 'the old hole is closed beside it');
  await sound(mesh);
});

test('A body that is inside out, or has cracks without width, gets the same windows', { skip }, async () => {
  const body = closed(), door = pane('Door', 15, 8, 20, 14, { rebate: true, thick: 0.6 });
  const right = await windows(body, [door]);
  const out = await windows({ positions: body.positions, indices: body.indices.map((_, i) => body.indices[i % 3 ? i + (i % 3 === 1 ? 1 : -1) : i]!) }, [door]);
  // (every triangle with a corner of its own: all its edges are open, but no gap is wider than nothing)
  const loose = await windows({ positions: Float32Array.from([...body.indices].flatMap((v) => [body.positions[v * 3]!, body.positions[v * 3 + 1]!, body.positions[v * 3 + 2]!])), indices: body.indices.map((_, i) => i) }, [door]);
  assert.deepEqual(rims(loose.mesh), []);
  await sound(loose.mesh);
  for (let x = 12.03; x < 40; x += 1.37) for (let z = 5.02; z < 25; z += 1.21) {
    const p = wallAt(right.mesh, x, z), q = wallAt(out.mesh, x, z), r = wallAt(loose.mesh, x, z);
    assert.deepEqual([q.length, r.length], [p.length, p.length], `at ${x}, ${z}`);
    p.forEach(([y, s], i) => assert.ok(Math.abs(y - q[i]![0]) < 1e-3 && s === -q[i]![1] && Math.abs(y - r[i]![0]) < 1e-3 && s === r[i]![1], `at ${x}, ${z}`));
  }
});

test('Two windows that share a corner, in a body open underneath', { skip }, async () => {
  const was = under();
  const { mesh, info } = await windows(was, [pane('Door', 15, 8, 20, 14), pane('Back', 35.6, 8, 20, 14, { rebate: true, thick: 0.6 })]);
  assert.equal(info.cut, 2);
  assert.deepEqual(wallAt(mesh, 25, 15), []), assert.deepEqual(wallAt(mesh, 45, 15), []);
  assert.ok(wallAt(mesh, 35.3, 15).length > 0, 'the post between them stands');
  assert.deepEqual(rims(mesh), rims(was));
  await sound(mesh);
});

test('A level edge and a raised edge in a body open underneath', { skip }, async () => {
  const was = under();
  const { mesh, info } = await windows(was, [pane('Door', 15, 8, 20, 14)], { seat: { width: 1.8, wall: 0.6 }, band: { width: 0.6, height: 0.25 } });
  assert.deepEqual(info.warnings, []);
  assert.deepEqual(info.seat!.map((s) => s.made), [true]);
  assert.deepEqual(info.bands!.map((b) => b.made), [true]);
  const beside = wallAt(mesh, 14.6, 15);
  assert.ok(beside[0]![0] < -20.2, 'the raised edge stands out');
  assert.ok(Math.abs(wallAt(mesh, 13.6, 15).at(-1)![0] + 19.4) < 0.02, `the wall is level and thinner inside: ${wallAt(mesh, 13.6, 15)}`);
  assert.deepEqual(rims(mesh), rims(was));
  restAsItWas(was, mesh);
  await sound(mesh);
});

for (const [what, make] of [['open underneath', under], ['with a single skin', skin]] as [string, () => Mesh][])
  test(`Masking tape on a body ${what}: a taped edge stays, and what only the tape held is taken off`, { skip }, async () => {
    const was = make(), edge = { at: [15, -20, 15] as Vec3, r: 3 };
    const taped = (p: Vec3) => Math.hypot(p[0] - edge.at[0], p[1] - edge.at[1], p[2] - edge.at[2]) < edge.r;
    const one = await windows(was, [pane('Door', 15, 8, 20, 14)], {}, [edge]);
    assert.ok(wallAt(one.mesh, 17.5, 15).length > 0, 'the wall under the tape stays');
    assert.deepEqual(wallAt(one.mesh, 25, 15), []);
    for (let x = 12.4; x < 18; x += 0.31) for (let z = 12.3; z < 18; z += 0.29) {
      if (!taped([x, -20, z])) continue;
      assert.equal(wallAt(one.mesh, x, z)[0]?.[0], -20, 'as it was under the tape');
    }
    await sound(one.mesh);
    // A spot in the middle of the window: nothing would hold it.
    const two = await windows(was, [pane('Door', 15, 8, 20, 14)], {}, [{ at: [25, -20, 15], r: 2 }]);
    assert.deepEqual(wallAt(two.mesh, 25, 15), []);
    assert.ok(two.info.warnings.includes('Door: a piece under the masking tape held on to nothing any more, so it is taken off'), two.info.warnings.join('\n'));
    await sound(two.mesh);
    // All of it under tape.
    const all = await windows(was, [pane('Door', 15, 8, 20, 14)], {}, [{ at: [25, -20, 15], r: 20 }]);
    assert.ok(all.info.warnings.includes('Door: masking tape covers it, so it is not cut'), all.info.warnings.join('\n'));
    assert.equal(all.info.windows[0]!.shut, true);
    assert.deepEqual(namesOf(all.mesh), namesOf(was));
  });

test('An opening that is painted or closed is closed whole, also where a spot of tape on the pillar beside it reaches in', { skip }, async () => {
  // Two openings with a pillar of 2 mm between them, and tape of 2 mm all along the pillar.
  const list = (state: string) => [pane('Door', 15, 8, 20, 14, { state }), pane('Back', 37, 8, 20, 14, { state })];
  const tape = [9, 11, 13, 15, 17, 19, 21].map((z) => ({ at: [36, -20, z] as Vec3, r: 2 }));
  for (const [what, make] of [...BODIES, ['with a single skin', skin]] as [string, () => Mesh][])
    for (const state of ['recess', 'fill']) {
      const was = (await windows(make(), list('open'))).mesh, { mesh, info } = await windows(was, list(state), {}, tape), bare = (await windows(was, list(state))).mesh;
      assert.deepEqual(info.warnings, [], what), assert.equal(info.filled, 2);
      // The pane is as deep beside the tape as it is without any, and nowhere is there a hole.
      for (let x = 15.13; x < 57; x += 0.41) for (let z = 8.33; z < 21.8; z += 0.77) {
        const now = wallAt(mesh, x, z)[0], then = wallAt(bare, x, z)[0];
        assert.ok(now && then && Math.abs(now[0] - then[0]) < 0.02, `${what}, ${state}, at ${x}, ${z}: ${now} and ${then}`);
      }
      for (let z = 8.5; z < 21.5; z += 0.5) assert.equal(wallAt(mesh, 36.03, z)[0]?.[0], -20, 'the pillar is as it was');
      await sound(mesh, what === 'open underneath' ? 2 : 1);
    }
});

test('All of a window under masking tape: a painted, a filled and a level edge one are told as not made', { skip }, async () => {
  const spot = [{ at: [25, -20, 15] as Vec3, r: 20 }];
  for (const [what, make] of [...BODIES, ['with a single skin', skin]] as [string, () => Mesh][]) {
    const was = make(), hole = (await windows(was, [pane('Door', 15, 8, 20, 14)])).mesh;
    for (const [body, state] of [[was, 'recess'], [hole, 'fill']] as const) {
      const { mesh, info } = await windows(body, [pane('Door', 15, 8, 20, 14, { state }), pane('Back', 55, 8, 20, 14, { state: 'recess' })], {}, spot);
      assert.ok(info.warnings.includes('Door: masking tape covers it, so it is not painted'), `${what}, ${state}: ${info.warnings.join('\n')}`);
      assert.deepEqual([info.recessed, info.filled], [1, 0], `${what}, ${state}: only the other one counts`);
      assert.deepEqual(info.windows.map((w) => !!w.shut), [true, false]);
      const near = (p: Vec3[]) => p.every((c) => c[0] < 40);
      assert.deepEqual(namesOf(mesh, near), namesOf(body, near), 'nothing changed there');
    }
    if (what === 'with a single skin') continue;
    const edge = await windows(hole, [pane('Door', 15, 8, 20, 14)], { seat: { width: 1.8, wall: 0.6 } }, spot);
    assert.deepEqual(edge.info.seat!.map((s) => [s.made, s.why]), [[false, 'tape']]);
    assert.ok(edge.info.warnings.includes('Door: masking tape covers it inside, so it gets no level edge'), edge.info.warnings.join('\n'));
    assert.deepEqual(namesOf(edge.mesh), namesOf(hole));
  }
  // A window beside the body is not under the tape that lies elsewhere.
  const beside = await windows(closed(), [pane('Door', 15, 8, 20, 14, { state: 'recess' })], {}, [{ at: [80, -20, 15], r: 3 }]);
  assert.deepEqual(beside.info.warnings, []);
  // Tape on a part of the glass: that part stays up, and it is said.
  const part = await windows(closed(), [pane('Door', 15, 8, 20, 14, { state: 'recess' })], {}, [{ at: [35, -20, 15], r: 3 }]);
  assert.deepEqual(part.info.warnings, ['Door: masking tape lies on a part of it, so that part stays as it was']);
  assert.equal(wallAt(part.mesh, 33, 15)[0]![0], -20), assert.ok(!part.info.windows[0]!.shut);
});

const joined = (...all: [Mesh, Vec3][]): Mesh => {
  const p: number[] = [], t: number[] = [];
  for (const [m, by] of all) {
    const from = p.length / 3;
    m.positions.forEach((v, i) => p.push(v + by[i % 3]!)), m.indices.forEach((v) => t.push(v + from));
  }
  return { positions: Float32Array.from(p), indices: Uint32Array.from(t) };
};

test('A loose glass pane that stands in the wall: painting the window takes seconds, not minutes', { skip }, async () => {
  for (const y of [-20.1, -19.9, -20]) {
    const from = Date.now();
    const { mesh, info } = await windows(joined([closed(), [0, 0, 0]], [box(20, 0.4, 14, 4), [15, y, 8]]), [pane('Door', 15.5, 8.5, 19, 13, { state: 'recess' })]);
    // (about two seconds on a busy computer; without a limit it was four minutes)
    assert.ok(Date.now() - from < 45000, `${y}: ${(Date.now() - from) / 1000} s`);
    assert.equal(info.recessed, 1);
    assert.deepEqual(rims(mesh), []);
    // (sunk 0.3 behind the pane's own front, or the wall's)
    const front = wallAt(mesh, 25, 15)[0]![0], out = Math.min(y, -20);
    assert.ok(Math.abs(front - out - 0.3) < 0.03, `${y}: ${front}`);
  }
});

test('A solid door in the hole of a single skin: it keeps the sides of its opening, the skin gets none', { skip }, async () => {
  const hole = without(skin(), (p) => p.every((c) => c[1] === -20 && c[0] > 12 && c[0] < 38 && c[2] > 7 && c[2] < 23));
  const was = joined([hole, [0, 0, 0]], [box(20, 1, 14, 4), [15, -20, 8]]);
  const { mesh, info } = await windows(was, [pane('Door', 17, 10, 16, 10)]);
  assert.equal(info.cut, 1);
  assert.deepEqual(wallAt(mesh, 25, 15), []);
  assert.deepEqual(rims(mesh), rims(was), 'the door is a closed part still, and the skin as open as it was');
  await sound(mesh, 2);
  // Painted, only the door is sunk, with its wall behind it.
  const painted = await windows(was, [pane('Door', 17, 10, 16, 10, { state: 'recess' })]);
  assert.deepEqual(rims(painted.mesh), rims(was));
  assert.ok(Math.abs(wallAt(painted.mesh, 25, 15)[0]![0] + 19.7) < 0.01);
});

test('A narrow single skin is opened, or it is said why not and the window counts as closed', { skip }, async () => {
  const m = hollowBox(100, 8, 30, N, 1, 0.5), was: Mesh = { positions: m.positions, indices: m.indices.slice(0, 5 * N * N * 6) };
  const door = pane('Door', 15, 8, 20, 14);
  door.points = door.points.map(([x, , z]) => [x, -4, z]);
  const { mesh, info } = await windows(was, [door]);
  if (info.cut) assert.deepEqual(wallAt(mesh, 25, 15), []);
  else {
    assert.deepEqual(info.warnings, ['Door: the body counts as solid here, so this window stays closed. Hollow it first. If it is a single skin, it is too narrow for a window']);
    assert.equal(info.windows[0]!.shut, true);
    assert.deepEqual(namesOf(mesh), namesOf(was));
  }
});

test('What cannot be done is said, with the name of the window', { skip }, async () => {
  const body = under(), good = pane('Door', 15, 8, 20, 14);
  await assert.rejects(windows(body, [good, { ...pane('Back', 45, 8, 20, 14), points: [[45, -20, 8], [null, -20, 8], [60, -20, 20]] as unknown as Vec3[] }]), /Back: its outline is damaged\. Remove this window and draw it again/);
  const crossed = pane('Back', 45, 8, 20, 14);
  crossed.points = [[45, -20, 8], [65, -20, 22], [65, -20, 8], [45, -20, 22]];
  const { mesh, info } = await windows(body, [good, crossed]);
  assert.deepEqual(info.warnings, ['Back: the outline crosses itself']);
  assert.deepEqual(info.windows.map((w) => [w.name, !!w.shut]), [['Door', false], ['Back', true]], 'and the list hears that it is closed');
  const line = await windows(body, [good, { ...crossed, points: crossed.points.slice(0, 2) }]);
  assert.deepEqual(line.info.warnings, ['Back: its outline has fewer than three points. Draw it again']);
  assert.deepEqual(line.info.windows.map((w) => !!w.shut), [false, true]);
  opened(mesh, 15, 8, 20, 14);
  await assert.rejects(engineClient().step('windows', {}, [], body), /This step has no windows in it/);
  // Solid behind the glass: hollow it first, and nothing changes.
  const block = box(100, 40, 30), solid = await windows(block, [pane('Door', 15, 8, 20, 14).points.map((p) => [p[0], 0, p[2]] as Vec3)].map((points) => ({ ...good, points })));
  assert.match(solid.info.warnings[0]!, /^Door: the body is solid here\. Hollow the body first/);
  assert.deepEqual(namesOf(solid.mesh), namesOf(block));
  // No solid at all can be made of a flat sheet.
  const sheet: Mesh = { positions: Float32Array.from([0, -20, 0, 100, -20, 0, 100, -20, 30, 0, -20, 30]), indices: Uint32Array.from([0, 1, 2, 0, 2, 3]) };
  await assert.rejects(windows(sheet, [good]), /[A-Z].+\./);
});

test('Windows that are open already need no solid body: nothing is done and nothing refused', { skip }, async () => {
  const { mesh } = await windows(under(), [pane('Door', 15, 8, 20, 14)]);
  const again = await windows(mesh, [pane('Door', 15, 8, 20, 14)]);
  assert.deepEqual(namesOf(again.mesh), namesOf(mesh));
  assert.deepEqual(again.info.warnings, []);
});
