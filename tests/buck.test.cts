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
