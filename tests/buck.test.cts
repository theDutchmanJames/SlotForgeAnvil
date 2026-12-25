'use strict';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { bounds, meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { built, engineClient, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type BuckInfo = import('../src/geometry/buck.ts').BuckInfo;
type Vec3 = import('../src/geometry/types.ts').Vec3;
after(() => stopEngine());
const skip = !built && 'engine not built';

// A cabin 100 × 40 × 30 with 1 mm walls, open underneath, its sides leaning in by `lean` degrees.
const wedge = (x0: number, x1: number, y: number, z0: number, z1: number, lean: number) => {
  const t = Math.tan((lean * Math.PI) / 180), a = y - z0 * t, b = y - z1 * t;
  const p = [x0, -a, z0, x1, -a, z0, x1, a, z0, x0, a, z0, x0, -b, z1, x1, -b, z1, x1, b, z1, x0, b, z1];
  return { p: Float64Array.from(p), i: Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]) };
};
async function cabin(lean: number, holes: [Vec3, Vec3][] = [], adds: [Vec3, Vec3][] = []): Promise<Mesh> {
  const client = engineClient();
  const solid = (w: ReturnType<typeof wedge>) => client.solid(w.p, w.i);
  const box = ([a, b]: [Vec3, Vec3]) => solid({ ...wedge(a[0], b[0], 1, a[2], b[2], 0), p: Float64Array.from([a[0], a[1], a[2], b[0], a[1], a[2], b[0], b[1], a[2], a[0], b[1], a[2], a[0], a[1], b[2], b[0], a[1], b[2], b[0], b[1], b[2], a[0], b[1], b[2]]) });
  const c = 1 / Math.cos((lean * Math.PI) / 180);
  let s = await client.subtract(await solid(wedge(0, 100, 20, 0, 30, lean)), [await solid(wedge(1, 99, 20 - c, -1, 29, lean)), ...(await Promise.all(holes.map(box)))]);
  if (adds.length) s = await client.union([s, ...(await Promise.all(adds.map(box)))]);
  const m = await client.mesh(s);
  return { positions: Float32Array.from(m.positions), indices: m.triangles };
}
const roof = { name: 'Roof', normal: [0, 0, 1], points: [[30, -10, 30], [50, -10, 30], [70, -10, 30], [70, 0, 30], [70, 10, 30], [50, 10, 30], [30, 10, 30], [30, 0, 30]] };
const side = { name: 'Side', normal: [0, -1, 0], points: [[30, -20, 14], [50, -20, 14], [70, -20, 14], [70, -20, 20], [70, -20, 25], [50, -20, 25], [30, -20, 25], [30, -20, 20]] };
const roofHole: [Vec3, Vec3] = [[30, -10, 28], [70, 10, 31]], sideHole: [Vec3, Vec3] = [[30, -21, 14], [70, -18, 25]];
const opts = { sheet: 0.5, allowance: 0.1, margin: 3, trim: { front: 10, rear: 10 }, cabin: { from: 0, to: 100 } };
async function make(body: Mesh, params: object) {
  const r = await engineClient().query('cabinbuck', body, { ...opts, ...params });
  return { mesh: { positions: new Float32Array(r.buffers[0]), indices: new Uint32Array(r.buffers[1]) }, info: r.value as BuckInfo };
}
const heightOf = (mesh: Mesh) => {
  const cast = rayCaster(mesh.positions, mesh.indices);
  return (x: number, y: number) => 100 - cast([x, y, 100], [0, 0, -1]);
};

for (const lean of [0, 5, 15])
  test(`the cabin buck keeps its room to the wall with sides leaning ${lean}°, in one piece, nothing hanging over`, { skip }, async () => {
    const { mesh, info } = await make(await cabin(lean), { outlines: [] });
    const st = meshStats(mesh);
    assert.deepEqual([st.parts, st.openEdges, st.faultyEdges], [1, 0, 0]);
    assert.ok(Math.abs(heightOf(mesh)(50, 0) - 28.4) < 0.05, `the roof: ${heightOf(mesh)(50, 0)}`);
    assert.ok(Math.abs(info.room.median - 0.1) < 0.05 && info.room.least > 0, `room ${JSON.stringify(info.room)}`);
    // The side, square to the wall: a sheet and its room inside it.
    const cast = rayCaster(mesh.positions, mesh.indices), t = (lean * Math.PI) / 180;
    const inner = 20 - 1 / Math.cos(t) - 20 * Math.tan(t);
    const gap = (inner - (40 - cast([50, 40, 20], [0, -1, 0]))) * Math.cos(t);
    assert.ok(Math.abs(gap - 0.6) < 0.05, `side: ${gap}`);
    // Nothing above the plate faces down.
    const P = mesh.positions, I = mesh.indices, low = bounds(P).min[2];
    let over = 0;
    for (let f = 0; f < I.length; f += 3) {
      const [a, b, c] = [I[f] * 3, I[f + 1] * 3, I[f + 2] * 3];
      const nz = (P[b] - P[a]) * (P[c + 1] - P[a + 1]) - (P[b + 1] - P[a + 1]) * (P[c] - P[a]);
      if (nz < 0 && (P[a + 2] + P[b + 2] + P[c + 2]) / 3 > low + 3.1) over -= nz / 2;
    }
    assert.ok(over < 0.5, `hanging over: ${over} mm²`);
  });

test('the cabin buck: glass that can stands forward in its opening, a door window stays behind the wall', { skip }, async () => {
  const { mesh, info } = await make(await cabin(0, [roofHole, sideHole]), { outlines: [roof, side] });
  assert.deepEqual(info.windows.map((w) => [w.name, w.forward]), [['Roof', true], ['Side', false]]);
  const h = heightOf(mesh);
  assert.ok(Math.abs(h(50, 0) - 29.2) < 0.03, `0.2 under the skin, less the sheet and its room: ${h(50, 0)}`);
  assert.ok(Math.abs(h(20, 0) - 28.4) < 0.03, `the roof beside it: ${h(20, 0)}`);
  const y = -40 + rayCaster(mesh.positions, mesh.indices)([50, -40, 20], [0, 1, 0]);
  assert.ok(Math.abs(y + 18.4) < 0.05, `the door's glass, flat behind the wall: ${y}`);
  assert.equal(meshStats(mesh).parts, 1);
});

test('the cabin buck: its trim line runs a glue edge below the lowest window', { skip }, async () => {
  const { info } = await make(await cabin(5, [sideHole]), { outlines: [side], trim: undefined, cabin: undefined });
  assert.ok(Math.abs(info.trim.front - 11) < 0.01 && Math.abs(info.trim.rear - 11) < 0.01, JSON.stringify(info.trim));
  assert.ok(Math.abs(info.cabin.from - 26) < 0.5 && Math.abs(info.cabin.to - 74) < 0.5, JSON.stringify(info.cabin));
  assert.deepEqual(info.warnings, []);
  const high = await make(await cabin(5, [sideHole]), { outlines: [side], trim: { front: 16, rear: 16 } });
  assert.match(high.info.warnings.join(), /cuts through Side/);
  const short = await make(await cabin(5, [sideHole]), { outlines: [side], cabin: { from: 26, to: 60 } });
  assert.match(short.info.warnings.join(), /cabin ends inside Side/);
});

// A fastback or a car with its glass low in the engine deck: the profile (x, z) drawn out across
// the car, 1 mm walls, open underneath, the windscreen and a long flat rear window cut out.
type P2 = [number, number];
const drawnOut = (pr: P2[], y: number) => {
  const n = pr.length, p: number[] = [], i: number[] = [];
  for (const s of [-y, y]) for (const [x, z] of pr) p.push(x, s, z);
  for (let k = 1; k + 1 < n; k++) i.push(0, k, k + 1, n, n + k + 1, n + k);
  for (let k = 0; k < n; k++) i.push(k, n + k, n + ((k + 1) % n), k, n + ((k + 1) % n), (k + 1) % n);
  return { p: Float64Array.from(p), i: Uint32Array.from(i) };
};
const movedIn = (pr: P2[], by: number) =>
  pr.map((b, k): P2 => {
    const n = (p: P2, q: P2): P2 => [-(q[1] - p[1]) / Math.hypot(q[0] - p[0], q[1] - p[1]), (q[0] - p[0]) / Math.hypot(q[0] - p[0], q[1] - p[1])];
    const [ax, az] = n(pr[(k + pr.length - 1) % pr.length], b), [cx, cz] = n(b, pr[(k + 1) % pr.length]), d = 1 + ax * cx + az * cz;
    const z = b[1] + (by * (az + cz)) / d;
    return [b[0] + (by * (ax + cx)) / d, z < 1.5 ? -2 : z];
  });
interface Glass { name: string; a: P2; b: P2; y: number }
async function longCar(profiles: P2[][], glass: Glass[]) {
  const c = engineClient(), solid = (pr: P2[], y: number) => { const s = drawnOut(pr, y); return c.solid(s.p, s.i); };
  const outer = await Promise.all(profiles.map((pr) => solid(pr, 20)));
  let s = await c.subtract(outer.length > 1 ? await c.union(outer) : outer[0], await Promise.all(profiles.map((pr) => solid(movedIn(pr, 1), 19))));
  const outlines = [];
  for (const { name, a, b, y } of glass) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]), n: P2 = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l], at = (p: P2, t: number): P2 => [p[0] + t * n[0], p[1] + t * n[1]];
    s = await c.subtract(s, [await solid([at(a, -1.6), at(b, -1.6), at(b, 1), at(a, 1)], y)]);
    const ring = [[...a, -y], [...b, -y], [...b, y], [...a, y]], points: number[][] = [];
    ring.forEach((p, k) => { const q = ring[(k + 1) % 4]; for (let t = 0; t < 12; t++) { const [x, z, w] = p.map((v, i) => v + ((q[i] - v) * t) / 12); points.push([x, w, z]); } });
    outlines.push({ name, points, normal: [n[0], 0, n[1]] });
  }
  const m = await c.mesh(s);
  return { body: { positions: Float32Array.from(m.positions), indices: m.triangles }, outlines };
}
// How far the buck lies under the glass, square to it, over the whole pane but its rim.
const depths = (mesh: Mesh, { a, b, y }: Glass) => {
  const cast = rayCaster(mesh.positions, mesh.indices), l = Math.hypot(b[0] - a[0], b[1] - a[1]), d: Vec3 = [(b[1] - a[1]) / l, 0, -(b[0] - a[0]) / l], out: number[] = [];
  for (let s = 0.9; s < l - 0.8; s += 1.5)
    for (let w = -y + 0.9; w < y - 0.8; w += 1.5) out.push(cast([a[0] + (s / l) * (b[0] - a[0]) - d[0], w, a[1] + (s / l) * (b[1] - a[1]) - d[2]], d) - 1);
  return { least: Math.min(...out), most: Math.max(...out) };
};
const fastback = (deg: number, nose = 15): { profile: P2[]; glass: [Glass, Glass] } => {
  const t = Math.tan((deg * Math.PI) / 180), slope = (30 - nose) / 18;
  return {
    profile: [[0, 0], [105, 0], [105, 30 - 60 * t], [45, 30], [18, 30], [0, nose]],
    glass: [{ name: 'Windscreen', a: [4, nose + 4 * slope], b: [16, nose + 16 * slope], y: 15 }, { name: 'Rear window', a: [48, 30 - 3 * t], b: [101, 30 - 56 * t], y: 14 }],
  };
};
const auto = { trim: undefined, cabin: undefined };

test('the cabin buck: a rear window 10° from flat keeps its whole face at the right depth, the trim line a glue edge below', { skip }, async () => {
  const { profile, glass } = fastback(10), { body, outlines } = await longCar([profile], glass);
  const { mesh, info } = await make(body, { ...auto, outlines, formerL: 90, formerW: 140 });
  assert.deepEqual(info.windows.map((w) => w.forward), [true, true]);
  const { least, most } = depths(mesh, glass[1]);
  assert.ok(least > 0.77 && most < 0.83, `0.2 under the skin, less the sheet and its room, right up to the edge: ${least} to ${most}`);
  const st = meshStats(mesh);
  assert.deepEqual([st.parts, st.openEdges, st.faultyEdges], [1, 0, 0]);
  assert.ok(info.room.least > 0.05, JSON.stringify(info.room));
  // The glue edge under the lowest edge of both, no more: a line taken from the window's box ran deeper.
  const line = (x: number) => info.trim.front + ((info.trim.rear - info.trim.front) * x) / 105;
  const under = outlines.map((o) => Math.min(...o.points.map((p) => p[2] - line(p[0]))));
  assert.ok(Math.min(...under) > 2.99 && Math.max(...under) < 3.5, `glue edge ${under}`);
  // It fits the former turned a quarter; too small a former is said, with the size.
  assert.deepEqual(info.warnings, []);
  const small = await make(body, { ...auto, outlines, formerL: 100, formerW: 90 });
  assert.match(small.info.warnings.join(), /\d+ by \d+ mm: too large for your vacuum former/);
});

test('the cabin buck: something hanging in the opening is told as a dent; glass that bulged keeps its curve', { skip }, async () => {
  const { profile, glass } = fastback(10), { body, outlines } = await longCar([profile], glass), c = engineClient();
  const clean = await make(body, { ...auto, outlines });
  assert.ok(clean.info.windows.every((w) => !w.dent), JSON.stringify(clean.info.windows));
  // A splinter of 4 × 4 mm, 3 mm under the glass, held by a stalk at the opening's edge.
  const at = (x: number, z: number) => 30 - (x - 45) * Math.tan((10 * Math.PI) / 180) - z;
  const block = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => { const s = drawnOut([[x0, at(x0, z1)], [x1, at(x1, z1)], [x1, at(x1, z0)], [x0, at(x0, z0)]], 1); return c.solid(s.p.map((v, i) => (i % 3 === 1 ? (v < 0 ? y0 : y1) : v)), s.i); };
  const hung = await c.mesh(await c.union([await c.solid(Float64Array.from(body.positions), body.indices), await block(70, 74, 9, 19.5, 3, 3.8)]));
  const dented = await make({ positions: Float32Array.from(hung.positions), indices: hung.triangles }, { ...auto, outlines });
  const dent = dented.info.windows.find((w) => w.name === 'Rear window')!.dent;
  assert.ok(dent && dent.deep > 2 && dent.at[1] > 7 && Math.abs(dent.at[0] - 72) < 6, JSON.stringify(dented.info.windows));
  // The glass the car had bulged 0.8 mm in the middle: the buck does too, and it keeps to the rim at the edge.
  const g = glass[1], l = Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]), n = outlines[1].normal, curve: number[][] = [];
  for (let i = 1; i < 24; i++)
    for (let j = 1; j < 24; j++) {
      const u = i / 12 - 1, v = j / 12 - 1, up = 0.8 * (1 - u * u) * (1 - v * v);
      curve.push([g.a[0] + ((g.b[0] - g.a[0]) * i) / 24 + up * n[0], v * g.y, g.a[1] + ((g.b[1] - g.a[1]) * i) / 24 + up * n[2]]);
    }
  const bent = await make(body, { ...auto, outlines: [outlines[0], { ...outlines[1], curve }] });
  const mid = (m: Mesh) => rayCaster(m.positions, m.indices)([(g.a[0] + g.b[0]) / 2 + 10 * n[0], 0, (g.a[1] + g.b[1]) / 2 + 10 * n[2]], [-n[0], 0, -n[2]]) - 10;
  const rise = mid(clean.mesh) - mid(bent.mesh);
  assert.ok(Math.abs(rise - 0.8) < 0.2, `the middle rises ${rise} (${l} mm long)`);
  assert.ok(Math.abs(depths(bent.mesh, { ...g, a: g.a, b: [g.a[0] + (3 * (g.b[0] - g.a[0])) / l, g.a[1] + (3 * (g.b[1] - g.a[1])) / l] }).most - 0.6) < 0.35, 'the edge stays');
});

test('the cabin buck: a long tail, and glass lying flat in the engine deck, make no taller buck than needed', { skip }, async () => {
  const { profile, glass } = fastback(18, 18), tail = await longCar([profile], glass);
  const a = await make(tail.body, { ...auto, outlines: tail.outlines });
  // (the rear edge is some 10 mm below the windscreen's: the plug is that, the glue edge and the roof, no more)
  const low = Math.min(...tail.outlines[1].points.map((p) => p[2]));
  assert.ok(a.info.height < 30 - low + 3.2, `height ${a.info.height}, lowest edge ${low}`);
  const rear: Glass = { name: 'Rear window', a: [66, 19], b: [100, 19], y: 13 };
  const deck = await longCar([[[0, 0], [60, 0], [60, 14], [52, 30], [20, 30], [0, 15]], [[50, 0], [110, 0], [110, 19], [50, 19]]], [{ name: 'Windscreen', a: [4, 18], b: [17, 27.75], y: 15 }, rear]);
  const b = await make(deck.body, { ...auto, outlines: deck.outlines });
  assert.equal(b.info.windows[1].forward, true);
  const { least, most } = depths(b.mesh, rear);
  assert.ok(least > 0.77 && most < 0.83, `the glass in the deck: ${least} to ${most}`);
});

test('the cabin buck: an opening no window was drawn for is said, not passed over', { skip }, async () => {
  const { profile, glass } = fastback(10), { body, outlines } = await longCar([profile], glass);
  const without = await make(body, { ...auto, outlines: [outlines[0]] });
  assert.match(without.info.warnings.join(), /an opening behind the last window that is not in your windows/);
  // (one whose glass is made another way is known)
  const other = await make(body, { ...auto, outlines: [outlines[0]], elsewhere: [outlines[1].points] });
  assert.deepEqual(other.info.warnings, []);
});

test('a buck per window: beside an open side window the rear one stays low, and one too large for the former is said', { skip }, async () => {
  const { makeWindowBucks } = await import('../src/geometry/lenses.ts');
  const { profile, glass } = fastback(10);
  // Its pillars are thin: from above, the glue edge reaches over the side window's opening, and through it to the wheel arch.
  const wide: Glass = { ...glass[1], y: 18 }, { body, outlines } = await longCar([profile], [wide]);
  const c = engineClient(), block = (x: P2, y: P2, z: P2) => { const p = [x[0], y[0], z[0], x[1], y[0], z[0], x[1], y[1], z[0], x[0], y[1], z[0], x[0], y[0], z[1], x[1], y[0], z[1], x[1], y[1], z[1], x[0], y[1], z[1]]; return c.solid(Float64Array.from(p), wedge(0, 1, 1, 0, 1, 0).i); };
  const arch = await c.union([await c.solid(Float64Array.from(body.positions), body.indices), await block([50, 90], [14, 19.5], [11, 12])]);
  const cutOpen = await c.mesh(await c.subtract(arch, [await block([55, 75], [18.7, 21], [13, 32])]));
  const mesh = { positions: Float32Array.from(cutOpen.positions), indices: cutOpen.triangles };
  const opened = makeWindowBucks(mesh, [{ ...outlines[0], glass: { kind: 'inside' } }], { wall: 1, sheet: 0.5, allowance: 0.1, margin: 3, formerL: 40, formerW: 100 });
  const shut = makeWindowBucks(body, [{ ...outlines[0], glass: { kind: 'inside' } }], { wall: 1, sheet: 0.5, allowance: 0.1, margin: 3 });
  const tall = (m: Mesh) => { const b = bounds(m.positions); return b.max[2] - b.min[2]; };
  assert.ok(Math.abs(tall(opened.print) - tall(shut.print)) < 1.5, `${tall(opened.print)} with the side open, ${tall(shut.print)} shut`);
  assert.match(opened.info.warnings.join(), /too large for your vacuum former/);
});

test('whether the insert goes in: open below it does, a shut floor stops it, a post is named', { skip }, async () => {
  const goes = async (body: Mesh) => {
    const { info } = await make(body, { outlines: [] });
    return (await engineClient().query('buckgoesin', body, { foot: info.foot, trim: info.trim })).value as BuckInfo['goesIn'];
  };
  assert.deepEqual(await goes(await cabin(0)), { shut: 0, small: [] });
  assert.ok((await goes(await cabin(0, [], [[[0, -20, 0], [100, 20, 1]]]))).shut > 0.95);
  const post = await goes(await cabin(0, [], [[[48, -3, 2], [54, 3, 6]], [[48, 2.9, 2], [49, 19.5, 3]]]));
  assert.ok(post.shut === 0 && post.small.length === 1, JSON.stringify(post));
});

test('a solid body, or a trim line above the roof, is refused in plain words', { skip }, async () => {
  const c = engineClient(), w = wedge(0, 100, 20, 0, 30, 0), m = await c.mesh(await c.solid(w.p, w.i));
  await assert.rejects(make({ positions: Float32Array.from(m.positions), indices: m.triangles }, { outlines: [] }), /Hollow the body first/);
  await assert.rejects(make(await cabin(0), { outlines: [], trim: { front: 40, rear: 40 } }), /trim line/);
});
