'use strict';
// Find windows: openings the model came with, framed panes, left and right
// as one mirrored window, few points with the corners kept.
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { simplify, windowFromEdge, windowsFromEngine }: typeof import('../src/geometry/trace.ts') = require('../src/geometry/trace.ts');
const { applyWindows }: typeof import('../src/geometry/windows.ts') = require('../src/geometry/windows.ts');
const { roundedClosedCurve, sampleClosedCurve }: typeof import('../src/geometry/curve.ts') = require('../src/geometry/curve.ts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { guessOrient, replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
type Vec2 = import('../src/geometry/types.ts').Vec2;
type Vec3 = import('../src/geometry/types.ts').Vec3;
type CarWindow = import('../src/geometry/windows.ts').CarWindow;

// The shell is 100 × 40 × 30 with a 1 mm wall, centred on Y = 0.
const side = (y: number, extra: Partial<CarWindow> = {}): CarWindow => ({
  id: `s${y}`,
  name: 'Side',
  points: [[30, y, 16], [60, y, 16], [60, y, 26], [30, y, 26]],
  corners: [true, true, true, true],
  normal: [0, Math.sign(y), 0],
  mirror: false,
  state: 'open',
  ...extra,
});
const near = (p: readonly number[], q: readonly number[], tol: number) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < tol;

// The engine looks (engine/src/windowfind.cpp); trace.ts makes the outlines.
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type EngineEdge = import('../src/geometry/trace.ts').EngineEdge;
let built = true;
try {
  enginePath();
} catch {
  built = false;
}
const skip = !built && 'engine not built';
let engine: InstanceType<typeof EngineProcess> | undefined;
let client: InstanceType<typeof EngineClient>;
before(() => {
  if (!built) return;
  engine = new EngineProcess({ onData: (chunk) => client.receive(chunk), onExit: (why) => client.closed(why) });
  client = new EngineClient({ send: (bytes) => engine!.send(bytes) });
});
after(async () => {
  if (engine) {
    await client.quit();
    engine.stop();
  }
});
const boundsOf = (m: Mesh) => {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  m.positions.forEach((v, i) => ((min[i % 3] = Math.min(min[i % 3], v)), (max[i % 3] = Math.max(max[i % 3], v))));
  return { min, max, size: max.map((v, k) => v - min[k]) as Vec3 };
};
const findAll = async (m: Mesh) => windowsFromEngine(((await client.query('findwindows', m, {})).value as { found: EngineEdge[] }).found, boundsOf(m));
const clickOn = async (m: Mesh, from: Vec3, dir: Vec3) =>
  ((await client.query('windowat', m, { from, dir })).value as { edges: EngineEdge[] }).edges.map((e) => windowFromEdge(e)).filter((w) => !!w);

test('openings the model came with are found, left and right as one mirrored window', { skip }, async () => {
  const body = applyWindows(shell(), { windows: [side(-20), side(20)], depth: 3, fine: true });
  const found = await findAll(body);
  const sides = found.filter((w) => w.kind === 'opening' && w.centre[2] > 15);
  assert.equal(sides.length, 1, JSON.stringify(found.map((w) => [w.kind, w.centre])));
  const w = sides[0];
  assert.equal(w.mirror, true);
  assert.ok(w.centre[1] < 0, 'the left one is kept');
  assert.ok(Math.abs(w.normal[1] + 1) < 0.05, `faces out: ${w.normal}`);
  assert.equal(w.corners.filter(Boolean).length, 4, 'the four corners');
  assert.ok(w.points.length <= 16, `few points: ${w.points.length}`);
  for (const c of [[30, -20, 16], [60, -20, 16], [60, -20, 26], [30, -20, 26]])
    assert.ok(w.points.some((p) => near(p, c, 0.6)), `corner ${c}`);
  assert.equal(w.likely, true);
  const ticks = found.map((x) => x.likely);
  assert.deepEqual(ticks, [...ticks].sort((p, q) => Number(q) - Number(p)), 'the likely ones first');
});

test('a pane set into a frame is found, with how far it sits below the frame', { skip }, async () => {
  const body = applyWindows(shell(), { windows: [side(-20, { state: 'recess' })], depth: 3, fine: true, recess: 0.4 });
  const found = await findAll(body);
  const pane = found.find((w) => w.kind === 'recess' && w.centre[2] > 15 && w.centre[1] < -15);
  assert.ok(pane, JSON.stringify(found.map((w) => [w.kind, w.centre])));
  assert.ok(pane.step > 0.25 && pane.step < 0.5, `step ${pane.step}`);
  assert.equal(pane.mirror, false);
});

test('a plain body has no windows to find, nor where it is clicked', { skip }, async () => {
  assert.equal((await findAll(shell())).filter((w) => w.likely).length, 0);
  assert.equal((await findAll(box(100, 40, 30, 16))).filter((w) => w.likely).length, 0);
});

test('a window clicked: its edge, through an opening and on a pane, also seen at a slant', { skip }, async () => {
  const open = applyWindows(shell(), { windows: [side(-20)], depth: 3, fine: true });
  const pane = applyWindows(shell(), { windows: [side(-20, { state: 'recess' })], depth: 3, fine: true, recess: 0.4 });
  for (const body of [open, pane])
    for (const [at, lean] of [[[45, 21], [0, 0]], [[35, 18], [0.4, 0.3]], [[57, 24], [-0.5, 0.2]]] as [Vec2, Vec2][]) {
      const l = Math.hypot(lean[0], 1, lean[1]);
      const dir: Vec3 = [lean[0] / l, 1 / l, -lean[1] / l];
      const w = (await clickOn(body, [at[0] - dir[0] * 80, -20 - dir[1] * 80, at[1] - dir[2] * 80], dir))[0];
      assert.ok(w, `a window at ${at}`);
      for (const c of [[30, 16], [60, 16], [60, 26], [30, 26]])
        assert.ok(w.points.some((p) => Math.hypot(p[0] - c[0], p[2] - c[1]) < 0.7), `corner ${c} from ${at}: ${JSON.stringify(w.points)}`);
    }
});

test('an outline from a found edge: corners sharp, points only where needed, dents pointed out', () => {
  // A 20 × 10 rectangle with a small dent in its top edge.
  const loop: Vec3[] = [];
  for (let x = 0; x < 20; x += 0.25) loop.push([x, 0, 0]);
  for (let y = 0; y < 10; y += 0.25) loop.push([20, y, 0]);
  for (let x = 20; x > 0; x -= 0.25) loop.push([x, 10 - (Math.abs(x - 10) < 1 ? 1 - Math.abs(x - 10) : 0), 0]);
  for (let y = 10; y > 0; y -= 0.25) loop.push([0, y, 0]);
  const s = simplify(loop, [0, 0, 1], 0.3)!;
  assert.ok(s.corners.filter(Boolean).length >= 4);
  assert.ok(s.points.length < 30, `${s.points.length} points`);
  assert.ok(s.doubt.some((p) => Math.abs(p[0] - 10) < 1.5 && p[1] > 8), `dent at the top: ${JSON.stringify(s.doubt)}`);
});

const DATSUN = model('datsun.stl');
test('test car Datsun: its windscreen, both pairs of side windows and its rear window', { skip: skip || !existsSync(DATSUN) }, async () => {
  const src = readSTLMesh(readFileSync(DATSUN));
  const car = replay(src, [{ id: 'o', type: 'orient', enabled: true, params: guessOrient(src) as unknown as import('../src/project.ts').StepParams }]).mesh;
  const likely = (await findAll(car)).filter((w) => w.likely);
  assert.equal(likely.length, 4, JSON.stringify(likely.map((w) => [w.kind, w.centre])));
  assert.equal(likely.filter((w) => w.mirror).length, 2);
  for (const w of likely) assert.ok(w.points.length <= 40, `${w.points.length} points`);
});

test('rounded corners: the outline leaves its corners by the radius, and keeps to its sides', () => {
  const pts: Vec3[] = [[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]];
  const all = [true, true, true, true];
  const c = roundedClosedCurve(pts, all, 2, 0.4);
  for (const p of pts) {
    const d = Math.min(...c.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
    assert.ok(d > 0.5 && d < 1.2, `corner ${p}: ${d}`);
  }
  for (const q of c) assert.ok(q[0] > -0.01 && q[0] < 20.01 && q[1] > -0.01 && q[1] < 10.01, `${q}`);
  for (let i = 0; i < c.length; i++) assert.ok(near(c[i], c[(i + 1) % c.length], 1.2), `no jump at ${c[i]}`);
  assert.deepEqual(roundedClosedCurve(pts, all, 0, 0.4), sampleClosedCurve(pts, all, 0.4), 'no radius: as before');
  assert.ok(roundedClosedCurve(pts, all, 50, 0.4).length > 20, 'a radius too large is held to the sides');
});

test('a windscreen runs across the notch where the rear-view mirror is fixed', () => {
  // 60 × 30, facing up, with a 12 mm wide, 6 mm deep notch in the middle of its top edge.
  const loop: Vec3[] = [];
  const line = (a: Vec2, b: Vec2) => {
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25);
    for (let i = 0; i < n; i++) loop.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n, 0]);
  };
  line([0, 0], [60, 0]); line([60, 0], [60, 30]); line([60, 30], [36, 30]); line([36, 30], [33, 24]);
  line([33, 24], [27, 24]); line([27, 24], [24, 30]); line([24, 30], [0, 30]); line([0, 30], [0, 0]);
  const s = simplify(loop, [0, 0, 1], 0.3)!;
  assert.ok(s.points.every((p) => !(p[0] > 25 && p[0] < 35 && p[1] < 29)), `no point down in the notch: ${JSON.stringify(s.points)}`);
  assert.ok(s.doubt.some((p) => Math.abs(p[0] - 30) < 4 && p[1] > 28), 'the bridged notch is pointed out');
});
