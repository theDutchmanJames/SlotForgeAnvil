'use strict';
// The raised edge round the windows, like a rubber seal (engine/src/windowmake.cpp, "band"):
// off it changes nothing, on it lies on the body outside, right along the opening, and nowhere else.
import type { Mesh, Vec3 } from '../src/geometry/types.ts';
import type { EngineTestModule } from './engine-test.cts';
const { test, after } = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { shell, hollowBox, box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineClient, stopEngine }: EngineTestModule = require('./engine-test.cts');
const skip = built ? false : 'the engine is not built (npm run engine)';
after(() => stopEngine());

type Band = { width: number; height: number };
type Outline = { id: string; name: string; state: string; points: Vec3[]; normal: Vec3; band?: Band | boolean; [k: string]: unknown };
type Made = { id: string; name: string; made: boolean; width: number; height: number; part?: number; narrow?: number; why?: string };
const BAND: Band = { width: 0.6, height: 0.25 };

/** A window with round corners on the side wall at y, from (x, z), w wide and h high. */
function pane(id: string, x: number, z: number, w: number, h: number, more: Partial<Outline> = {}, y = -20, r = 2): Outline {
  const points: Vec3[] = [];
  const at: [number, number, number][] = [[x + w - r, z + r, -90], [x + w - r, z + h - r, 0], [x + r, z + h - r, 90], [x + r, z + r, 180]];
  for (const [cx, cz, from] of at) for (let k = 0; k <= 6; k++) points.push([cx + r * Math.cos(((from + k * 15) * Math.PI) / 180), y, cz + r * Math.sin(((from + k * 15) * Math.PI) / 180)]);
  if (y > 0) points.reverse();
  return { id, name: id, state: 'open', kind: 'inside', thick: 1, setback: 0, overlap: 0, rebate: false, points, normal: [0, y < 0 ? -1 : 1, 0], ...more };
}
async function windows(mesh: Mesh, outlines: Outline[], more: object = {}, tape: object[] = []) {
  const r = await engineClient().step('windows', { outlines, depth: 3, recess: 0.3, minWall: 0.6, relief: 0, pane: 1, openSeat: 'lip', ...more }, tape, mesh);
  const info = r.info as { bands?: Made[]; warnings: string[]; [k: string]: unknown };
  return { mesh: { positions: r.positions, indices: r.indices } as Mesh, info, bands: info.bands ?? [] };
}
async function whole(mesh: Mesh) {
  const c = (await engineClient().query('check', mesh, {})).value as { crossing: number; openEdges: number; specks: number; parts: { closed: boolean }[] };
  assert.equal(c.openEdges, 0, 'the body is closed');
  assert.equal(c.crossing, 0, 'nothing crosses');
  assert.equal(c.parts.length, 1, 'nothing is loose');
  assert.equal(c.specks, 0);
}
const sameMesh = (a: Mesh, b: Mesh) => a.positions.length === b.positions.length && a.indices.length === b.indices.length && a.positions.every((x, i) => x === b.positions[i]) && a.indices.every((x, i) => x === b.indices[i]);
/** How far off the outline a place on the wall is: below 0 inside the window. */
function off(o: Outline, x: number, z: number): number {
  let d = Infinity, inside = false;
  for (let i = 0; i < o.points.length; i++) {
    const [ax, , az] = o.points[i]!, [bx, , bz] = o.points[(i + 1) % o.points.length]!;
    const ex = bx - ax, ez = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
    d = Math.min(d, Math.hypot(x - ax - t * ex, z - az - t * ez));
    if (az > z !== bz > z && x < ax + ((z - az) / (bz - az)) * (bx - ax)) inside = !inside;
  }
  return inside ? -d : d;
}
/** How far the body stands out of the wall at y = -20 there (looking at it from outside). */
function height(m: Mesh, x: number, z: number): number {
  const P = m.positions, I = m.indices;
  let y = Infinity;
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i]! * 3, b = I[i + 1]! * 3, c = I[i + 2]! * 3;
    const ax = P[a]!, az = P[a + 2]!, bx = P[b]!, bz = P[b + 2]!, cx = P[c]!, cz = P[c + 2]!;
    const D = (bx - ax) * (cz - az) - (cx - ax) * (bz - az);
    if (Math.abs(D) < 1e-12) continue;
    const u = ((x - ax) * (cz - az) - (cx - ax) * (z - az)) / D, v = ((bx - ax) * (z - az) - (x - ax) * (bz - az)) / D;
    if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
    y = Math.min(y, P[a + 1]! + u * (P[b + 1]! - P[a + 1]!) + v * (P[c + 1]! - P[a + 1]!));
  }
  return -20 - y;
}
/** Every corner of the wall that stands out lies in the band's strip. */
function onlyInStrip(m: Mesh, outs: Outline[], width: number, tall: number) {
  let most = 0;
  for (let i = 0; i < m.positions.length; i += 3) {
    const [x, y, z] = [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!];
    if (y > -20.02) continue;
    const d = Math.min(...outs.map((o) => off(o, x, z)));
    assert.ok(d > -0.02, `nothing stands in an opening (${x.toFixed(2)}, ${z.toFixed(2)}: ${d.toFixed(3)})`);
    assert.ok(d < width + 0.03, `nothing stands out beyond the band (${x.toFixed(2)}, ${z.toFixed(2)}: ${d.toFixed(3)})`);
    most = Math.max(most, -20 - y);
  }
  assert.ok(Math.abs(most - tall) < 0.02, `${tall} high, not ${most.toFixed(3)}`);
}

test('the raised edge: off changes nothing', { skip }, async () => {
  const body = shell(), a = pane('a', 20, 10, 20, 12), plain = await windows(body, [a]);
  for (const more of [{ band: null }, { band: false }]) {
    const r = await windows(body, [a], more);
    assert.ok(sameMesh(r.mesh, plain.mesh));
    assert.equal(r.info.bands, undefined);
  }
  assert.ok(sameMesh((await windows(body, [{ ...a, band: false }])).mesh, plain.mesh));
});

test('the raised edge: even, right along the opening, the body stays whole', { skip }, async () => {
  for (const band of [BAND, { width: 1, height: 0.4 }]) {
    const a = pane('a', 20, 10, 20, 12), r = await windows(shell(), [a], { band });
    assert.deepEqual(r.bands, [{ id: 'a', name: 'a', made: true, part: 1, ...band }]);
    await whole(r.mesh);
    onlyInStrip(r.mesh, [a], band.width, band.height);
    // Full height in the middle of the band, all the way round, lower where its edges are rounded.
    for (let i = 0; i < a.points.length; i++) {
      const p = a.points[i]!, q = a.points[(i + 1) % a.points.length]!, l = Math.hypot(q[0] - p[0], q[2] - p[2]), ox = (q[2] - p[2]) / l, oz = -(q[0] - p[0]) / l;
      const at = (d: number) => height(r.mesh, (p[0] + q[0]) / 2 + ox * d, (p[2] + q[2]) / 2 + oz * d);
      assert.ok(Math.abs(at(band.width / 2) - band.height) < 0.015, `full height at ${i}: ${at(band.width / 2)}`);
      assert.ok(at(0.03) < band.height - 0.02 && at(band.width - 0.03) < band.height - 0.02, 'both its edges are rounded');
      assert.ok(Math.abs(at(band.width + 0.1)) < 0.01, 'flat beside it');
      assert.ok(at(-0.05) < -0.9, 'open right up to the outline');
    }
  }
});

test('the raised edge: a window that is open already, painted, closed, or on a solid body', { skip }, async () => {
  const a = pane('a', 20, 10, 20, 12), open = (await windows(shell(), [a])).mesh;
  const solid: Mesh = box(100, 40, 30, 8);
  for (let i = 1; i < solid.positions.length; i += 3) solid.positions[i]! -= 20;
  for (const [what, body, state] of [['open already', open, 'open'], ['painted', shell(), 'recess'], ['closed', open, 'fill'], ['left closed', shell(), 'solid'], ['painted on a solid body', solid, 'recess']] as const) {
    const o = { ...a, state }, r = await windows(body, [o], { band: BAND });
    assert.equal(r.bands[0]!.made, true, what);
    assert.ok(r.bands[0]!.part! > 0.99, what);
    await whole(r.mesh);
    onlyInStrip(r.mesh, [o], BAND.width + 0.03, BAND.height); // (it keeps a hair off an opening that is not cut now)
  }
  const r = await windows(solid, [a], { band: BAND });
  assert.deepEqual([r.bands[0]!.made, r.bands[0]!.why], [false, 'solid']);
  assert.ok(sameMesh(r.mesh, solid));
});

test('the raised edge: with every way the glass goes in', { skip }, async () => {
  const flush = { kind: 'flush', thick: 0.8, overlap: 1.5, rebate: true };
  for (const [more, room] of [[flush, 0], [{ ...flush, kind: 'setin', setback: 0.4 }, 0], [{ kind: 'top', thick: 0.5, overlap: 1.5 }, 0.15]] as const) {
    const a = pane('a', 20, 8, 22, 14, more), r = await windows(shell(), [a], { band: BAND });
    assert.equal(r.bands[0]!.part, 1);
    await whole(r.mesh);
    onlyInStrip(r.mesh, [a], BAND.width + room, BAND.height);
    // (glass on the outside gets a little room)
    if (room) assert.ok(height(r.mesh, 30, 8 - room / 2) < 0.01);
  }
});

test('the raised edge: one window without it, or with its own size', { skip }, async () => {
  const a = pane('a', 10, 10, 18, 12), b = pane('b', 40, 10, 18, 12, { band: false }), c = pane('c', 70, 10, 18, 12, { band: { width: 1, height: 0.5 } });
  const r = await windows(shell(), [a, b, c], { band: BAND });
  assert.deepEqual(r.bands.map((x) => [x.id, x.made, x.width, x.height]), [['a', true, 0.6, 0.25], ['c', true, 1, 0.5]]);
  await whole(r.mesh);
  assert.ok(Math.abs(height(r.mesh, 19, 9.7) - 0.25) < 0.015);
  assert.ok(Math.abs(height(r.mesh, 49, 9.7)) < 0.01);
  assert.ok(Math.abs(height(r.mesh, 79, 9.5) - 0.5) < 0.015);
  // Only one has it: none is asked for by the step.
  const one = await windows(shell(), [a, { ...b, band: BAND }]);
  assert.deepEqual(one.bands.map((x) => x.id), ['b']);
});

test('the raised edge: two windows close together meet cleanly', { skip }, async () => {
  for (const gap of [0.9, 1.1, 1.3, 1.5, 2.2]) {
    const a = pane('a', 20, 10, 18, 12), b = pane('b', 38 + gap, 10, 18, 12), r = await windows(shell(), [a, b], { band: BAND });
    assert.ok(r.bands.every((x) => x.made && x.part! > 0.99), `${gap}: ${JSON.stringify(r.bands)}`);
    await whole(r.mesh);
    onlyInStrip(r.mesh, [a, b], BAND.width + 0.2, BAND.height);
    // One band over the whole bar, or two with room between them: no thin slot.
    const mid = height(r.mesh, 38 + gap / 2, 16);
    if (gap < 1.6) assert.ok(Math.abs(mid - BAND.height) < 0.015, `${gap}: one band (${mid})`);
    else assert.ok(Math.abs(mid) < 0.01, `${gap}: two bands`);
  }
  // Beside a window that gets none: it stops before that window's glass.
  const a = pane('a', 20, 10, 18, 12), b = pane('b', 38.4, 10, 18, 12, { band: false }), r = await windows(shell(), [a, b], { band: BAND });
  await whole(r.mesh);
  onlyInStrip(r.mesh, [a], BAND.width, BAND.height);
  for (let i = 0; i < r.mesh.positions.length; i += 3) if (r.mesh.positions[i + 1]! < -20.02) assert.ok(off(b, r.mesh.positions[i]!, r.mesh.positions[i + 2]!) > -0.02);
});

test('the raised edge: masking tape and the end of the body keep it away, and the step says so', { skip }, async () => {
  const a = pane('a', 20, 10, 20, 12), t = await windows(shell(), [a], { band: BAND }, [{ at: [30, -20, 22], r: 2 }]);
  assert.equal(t.bands[0]!.why, 'tape');
  assert.ok(t.bands[0]!.made && t.bands[0]!.part! > 0.85 && t.bands[0]!.part! < 0.97);
  assert.ok(Math.abs(height(t.mesh, 30, 22.3)) < 0.01, 'nothing on the tape');
  await whole(t.mesh);
  // Right under the roof: no room above it.
  const top = pane('top', 20, 17.9, 20, 12), e = await windows(shell(), [{ ...top, state: 'recess' }], { band: BAND });
  assert.ok(e.bands[0]!.part! < 0.8, JSON.stringify(e.bands));
  assert.ok(['edge', 'high'].includes(e.bands[0]!.why!));
  await whole(e.mesh);
  for (let i = 0; i < e.mesh.positions.length; i += 3) if (e.mesh.positions[i + 1]! < -20.02) assert.ok(e.mesh.positions[i + 2]! < 30.001, 'the band does not stand over the roof');
});

test('the raised edge: left and right the same, on a small car too', { skip }, async () => {
  const body = hollowBox(74, 30, 22, 12, 0.9, 0.5), y = 15;
  const l = pane('a', 15, 8, 14, 9, {}, -y, 1.2), r = pane('a', 15, 8, 14, 9, { name: 'a (mirrored)' }, y, 1.2), out = await windows(body, [l, r], { band: BAND });
  assert.deepEqual(out.bands.map((b) => [b.id, b.name, b.made, b.part]), [['a', 'a', true, 1], ['a', 'a (mirrored)', true, 1]]);
  await whole(out.mesh);
  let least = 0, most = 0;
  for (let i = 1; i < out.mesh.positions.length; i += 3) (least = Math.min(least, out.mesh.positions[i]!)), (most = Math.max(most, out.mesh.positions[i]!));
  assert.ok(Math.abs(least + y + 0.25) < 0.02 && Math.abs(most - y - 0.25) < 0.02);
});

/** A body of one shape all the way along: `side` is its outline seen from the front, as (y, z). */
function drawnOut(side: [number, number][], length: number): Mesh {
  const { ShapeUtils, Vector2 }: typeof import('three') = require('three');
  const n = side.length, positions: number[] = [], indices: number[] = [];
  for (const x of [0, length]) for (const [y, z] of side) positions.push(x, y, z);
  const caps = ShapeUtils.triangulateShape(side.map(([y, z]) => new Vector2(y, z)), []), turn = Math.sign(ShapeUtils.area(side.map(([y, z]) => new Vector2(y, z))));
  for (const t of caps) {
    const [a, b, c] = t as [number, number, number], [p, q, r] = [side[a]!, side[b]!, side[c]!];
    const [b1, c1] = (q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1]) > 0 ? [b, c] : [c, b];
    indices.push(a, c1, b1, n + a, n + b1, n + c1);
  }
  for (let i = 0; i < n; i++) {
    const [a, b] = turn > 0 ? [i, (i + 1) % n] : [(i + 1) % n, i];
    indices.push(a, b, n + b, a, n + b, n + a);
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}
/** A wall 60 long, 30 high and 1 thick at y = -20, standing out `out(x, z)` at every half millimetre; `hole` goes straight through it. */
function wall(out: (x: number, z: number) => number, thick = (x: number, z: number) => 1 + 0 * (x + z), hole?: { x: [number, number]; z: [number, number] }): Mesh {
  const X = 121, Z = 61, B = X * Z, positions: number[] = [], indices: number[] = [];
  for (const back of [0, 1]) for (let j = 0; j < Z; j++) for (let i = 0; i < X; i++) positions.push(i / 2, -20 - out(i / 2, j / 2) + back * thick(i / 2, j / 2), j / 2);
  const there = (i: number, j: number) => i >= 0 && j >= 0 && i + 1 < X && j + 1 < Z && !(hole && i >= 2 * hole.x[0] && i < 2 * hole.x[1] && j >= 2 * hole.z[0] && j < 2 * hole.z[1]);
  const quad = (a: number, b: number, c: number, d: number) => indices.push(a, b, c, a, c, d);
  for (let j = 0; j + 1 < Z; j++) for (let i = 0; i + 1 < X; i++) {
    if (!there(i, j)) continue;
    const a = j * X + i, b = a + 1, c = b + X, d = a + X;
    quad(a, b, c, d), quad(B + a, B + d, B + c, B + b);
    if (!there(i, j - 1)) quad(b, a, B + a, B + b);
    if (!there(i, j + 1)) quad(d, c, B + c, B + d);
    if (!there(i - 1, j)) quad(a, d, B + d, B + a);
    if (!there(i + 1, j)) quad(c, b, B + b, B + c);
  }
  return used(positions, indices);
}
/** Only the corners that are used. */
function used(positions: number[], indices: number[]): Mesh {
  const to = new Map<number, number>(), P: number[] = [];
  const I = indices.map((i) => to.get(i) ?? (to.set(i, to.size), P.push(...positions.slice(3 * i, 3 * i + 3)), to.size - 1));
  return { positions: new Float32Array(P), indices: new Uint32Array(I) };
}
/** A window by its corners (anticlockwise seen from outside), each rounded by r. */
function shape(id: string, corners: [number, number][], r = 0, more: Partial<Outline> = {}): Outline {
  const points: Vec3[] = [], n = corners.length;
  corners.forEach((p, i) => {
    const to = (q: [number, number]) => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]); return [(q[0] - p[0]) / l, (q[1] - p[1]) / l] as const; };
    const a = to(corners[(i + n - 1) % n]!), b = to(corners[(i + 1) % n]!);
    if (!r) points.push([p[0], -20, p[1]]);
    else for (let k = 0; k <= 6; k++) {
      const f = (1 - k / 6) ** 2, g = (k / 6) ** 2;
      points.push([p[0] + r * (a[0] * f + b[0] * g), -20, p[1] + r * (a[1] * f + b[1] * g)]);
    }
  });
  return { ...pane(id, 0, 0, 10, 10), points, ...more };
}
const scaled = (m: Mesh, k: number): Mesh => ({ positions: m.positions.map((x) => x * k), indices: m.indices });

test('the raised edge: round corners that point into the window', { skip }, async () => {
  const L: [number, number][] = [[45, 8], [45, 14], [32, 14], [32, 24], [20, 24], [20, 8]];
  const dent: [number, number][] = [[50, 8], [50, 24], [20, 24], [20, 8], [33.2, 8], [35, 13], [36.8, 8]];
  for (const [what, corners] of [['L', L], ['dent', dent]] as const) for (const r of what === 'L' ? [0, 0.1, 0.15, 0.2, 0.3, 0.6, 1] : [0, 0.2]) {
    const o = shape('a', corners, r), cut = await windows(shell(), [o], { band: BAND });
    assert.deepEqual(cut.bands, [{ id: 'a', name: 'a', made: true, part: 1, ...BAND }], `${what} ${r}`);
    await whole(cut.mesh);
    onlyInStrip(cut.mesh, [o], BAND.width, BAND.height);
    if (what === 'L') assert.ok(Math.abs(height(cut.mesh, 32 + 0.3 + r * 0.1, 14 + 0.3 + r * 0.1) - 0.25) < 0.02, 'full height round the corner');
  }
  const o = shape('a', L), open = (await windows(shell(), [o])).mesh;
  for (const state of ['open', 'fill']) {
    const r = await windows(open, [{ ...o, state }], { band: BAND });
    assert.equal(r.bands[0]!.part, 1, state);
    await whole(r.mesh);
  }
});

test('the raised edge: one that is not made always says why', { skip }, async () => {
  const a = pane('a', 20, 10, 20, 12), r = await windows(shell(), [a, { ...a, id: 'b', name: 'b' }], { band: BAND });
  assert.deepEqual(r.bands.map((b) => [b.made, b.why]), [[false, 'close'], [false, 'close']]);
});

test('the raised edge: it never stands in an opening that is there, also when the wall is bent or the frame round it slopes', { skip }, async () => {
  const flat = shape('a', [[40, 8], [40, 20], [20, 20], [20, 8]]), hole = { x: [20, 40], z: [8, 20] } as { x: [number, number]; z: [number, number] };
  const close = flat.points.flatMap((p, i) => {
    const q = flat.points[(i + 1) % 4]!, n = Math.round(2 * Math.hypot(q[0] - p[0], q[2] - p[2]));
    return Array.from({ length: n }, (_, k): Vec3 => [p[0] + ((q[0] - p[0]) * k) / n, -20, p[2] + ((q[2] - p[2]) * k) / n]);
  });
  for (const [slope, bend] of [[0, 1 / 40], [0.4, 1 / 40], [0.8, 0], [-0.4, 0]] as const) {
    // The wall is round like a windscreen, its opening goes straight through; beside it the wall comes forward, or falls back, over 1.5 mm.
    const round = (x: number) => bend * (x - 30) ** 2, step = (x: number, z: number) => slope * Math.min(1.5, Math.max(0, off(flat, x, z)));
    const open = wall((x, z) => step(x, z) - round(x), (x, z) => 1.3 + step(x, z), hole), a = { ...flat, points: close.map(([x, y, z]): Vec3 => [x, y + round(x), z]) };
    await whole(open);
    const r = await windows(open, [a], { band: BAND });
    assert.equal(r.bands[0]!.part, 1);
    await whole(r.mesh);
    for (let i = 0; i < r.mesh.positions.length; i += 3) {
      const [x, z] = [r.mesh.positions[i]!, r.mesh.positions[i + 2]!];
      assert.ok(off(a, x, z) > -0.02, `slope ${slope}, bend ${bend}, ${x.toFixed(2)}, ${z.toFixed(2)}: ${off(a, x, z).toFixed(3)}`);
    }
  }
});

test('the raised edge: it stops before a lip that hangs over the window, on small cars too', { skip }, async () => {
  const a = pane('a', 20, 8, 20, 13.9, {}, -20, 1);
  // The wall ends at the window's top; a lip hangs over it from the roof, `gap` further out, its lower edge at `low`.
  for (const [gap, low] of [[0.15, 21.85], [0.6, 20.85]] as const) for (const k of [1, 0.8, 0.744]) {
    const y = -20 - gap;
    const body = drawnOut([[-20, 0], [-20, 21.85], [-18.6, 21.85], [-18.6, 25], [y, 25], [y, low], [y - 1.2, low], [y - 1.2, 26], [-20, 30], [20, 30], [20, 0], [19, 0], [19, 29], [-17.6, 29], [-17.6, 21], [-19, 21], [-19, 0]], 60);
    const o = { ...a, points: a.points.map((p) => p.map((x) => x * k) as Vec3) }, open = (await windows(scaled(body, k), [o])).mesh, r = await windows(open, [o], { band: BAND });
    await whole(r.mesh);
    const [b] = r.bands;
    assert.ok(b!.made && b!.part! > 0.6 && b!.part! < 0.8 && (b!.why === 'high' || b!.why === 'edge'), JSON.stringify(b));
    for (let i = 0; i < r.mesh.positions.length; i += 3) assert.ok(r.mesh.positions[i + 1]! > (y - 1.2) * k - 0.002, 'nothing on the lip');
  }
});

test('the raised edge: it runs on straight under a thin wiper that hangs over the edge', { skip }, async () => {
  const bar = box(2.5, 0.55, 3.9, 1), wiper = { positions: bar.positions.map((v, i) => v + [27, -20.95, 6][i % 3]!), indices: bar.indices }, a = pane('a', 15, 10, 30, 12);
  const wide = wall(() => 0), n = wide.positions.length / 3;
  const body: Mesh = { positions: new Float32Array([...wide.positions, ...wiper.positions]), indices: new Uint32Array([...wide.indices, ...Array.from(wiper.indices, (i) => i + n)]) };
  const open = (await windows(body, [a])).mesh, r = await windows(open, [a], { band: BAND });
  assert.equal(r.bands[0]!.part, 1);
  const c = (await engineClient().query('check', r.mesh, {})).value as { crossing: number; openEdges: number; parts: unknown[] };
  assert.deepEqual([c.crossing, c.openEdges, c.parts.length], [0, 0, 2], 'the wall and the loose wiper');
  for (let i = 0; i < r.mesh.positions.length; i += 3) {
    const y = r.mesh.positions[i + 1]!;
    assert.ok(y > -20.27 || (y < -20.39 && y > -20.96), `even under the wiper: ${(-20 - y).toFixed(3)}`);
  }
});
