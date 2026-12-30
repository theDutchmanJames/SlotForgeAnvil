'use strict';
// Find windows: openings the model came with, framed panes, left and right
// as one mirrored window, few points with the corners kept.
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { windowFromEdge, windowsFromSet }: typeof import('../src/geometry/trace.ts') = require('../src/geometry/trace.ts');
const { engineStep, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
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

// The engine looks (engine/src/windowfind.cpp); and cleans the outlines (outline.cpp).
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type EngineEdge = import('../src/geometry/trace.ts').EngineEdge;
type EngineWindow = import('../src/geometry/trace.ts').EngineWindow;
type WindowSet = import('../src/geometry/trace.ts').WindowSet;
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
  stopEngine();
  if (engine) {
    await client.quit();
    engine.stop();
  }
});
const windowSet = async (m: Mesh) => (await client.query('windowset', m, {})).value as WindowSet;
const findAll = async (m: Mesh) => windowsFromSet(await windowSet(m)).windows;
const clickOn = async (m: Mesh, from: Vec3, dir: Vec3) =>
  ((await client.query('windowat', m, { from, dir })).value as { edges: EngineEdge[] }).edges.map((e) => windowFromEdge(e)).filter((w) => !!w);

test('openings the model came with are found, left and right as one mirrored window', { skip }, async () => {
  const body = await engineStep(shell(), 'windows', { windows: [side(-20), side(20)], depth: 3, fine: true });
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
  assert.equal(w.role, 'side');
  assert.match(w.name, /side window/i);
});

test('a pane set into a frame is found, with how far it sits below the frame', { skip }, async () => {
  const body = await engineStep(shell(), 'windows', { windows: [side(-20, { state: 'recess' })], depth: 3, fine: true, recess: 0.4 });
  const set = await windowSet(body);
  const found = [...set.windows, ...set.others];
  const pane = found.find((w) => w.kind === 'pane' && w.centre[2] > 15 && w.centre[1] < -15);
  assert.ok(pane, JSON.stringify(found.map((w) => [w.kind, w.centre])));
  assert.ok(pane.step > 0.25 && pane.step < 0.5, `step ${pane.step}`);
  assert.ok(!pane.twin, 'one side only');
});

test('a plain body has no windows to find, nor where it is clicked', { skip }, async () => {
  assert.equal((await findAll(shell())).filter((w) => w.sure).length, 0);
  assert.equal((await findAll(box(100, 40, 30, 16))).filter((w) => w.sure).length, 0);
});

test('a window clicked: its edge, through an opening and on a pane, also seen at a slant', { skip }, async () => {
  const open = await engineStep(shell(), 'windows', { windows: [side(-20)], depth: 3, fine: true });
  const pane = await engineStep(shell(), 'windows', { windows: [side(-20, { state: 'recess' })], depth: 3, fine: true, recess: 0.4 });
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

// A traced edge: along these points, or along a curve given as many points.
const along = (pts: readonly Vec2[], step = 0.25): Vec3[] =>
  pts.flatMap((a, i) => {
    const b = pts[(i + 1) % pts.length]!, n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    return Array.from({ length: n }, (_, k): Vec3 => [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, 0]);
  });
type Clean = EngineEdge['clean'];
const TINY = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) };
const clean = async (loop: Vec3[], centred = false, normal: Vec3 = [0, 0, 1]) => (await client.query('cleanoutline', TINY, { loop, normal, centred })).value as Clean;
const drawn = (c: Clean) => roundedClosedCurve(c.points, c.points.map((_, i) => i % 2 === 0), c.rounds, 0.2);
const off = (curve: Vec3[], p: readonly number[]) => Math.min(...curve.map((q) => Math.hypot(q[0] - p[0]!, q[1] - p[1]!)));
const crosses = (c: Vec3[]) => {
  const s = (a: Vec3, b: Vec3, p: Vec3) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  return c.some((a, i) => c.some((p, j) => {
    if (j < i + 2 || (i === 0 && j === c.length - 1)) return false;
    const b = c[i + 1]!, q = c[(j + 1) % c.length]!;
    return s(a, b, p) * s(a, b, q) < 0 && s(p, q, a) * s(p, q, b) < 0;
  }));
};
// A rectangle with its corners rounded by r.
const rounded = (w: number, h: number, r: number): Vec2[] =>
  ([[w - r, r, -90], [w - r, h - r, 0], [r, h - r, 90], [r, r, 180]] as const).flatMap(([x, y, a]) =>
    Array.from({ length: 13 }, (_, k): Vec2 => [x + r * Math.cos(((a + k * 7.5) * Math.PI) / 180), y + r * Math.sin(((a + k * 7.5) * Math.PI) / 180)]));

test('an outline from a found edge: a few sides, corners kept, dents left out and pointed out', { skip }, async () => {
  // A 20 × 10 rectangle with a small dent in its top edge.
  const c = await clean(along([[0, 0], [20, 0], [20, 10], [11.5, 10], [10, 8.5], [8.5, 10], [0, 10]]));
  assert.equal(c.points.length, 8, JSON.stringify(c));
  for (const k of [[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]]) assert.ok(c.points.some((p) => near(p, k, 0.1)), `corner ${k}: ${JSON.stringify(c.points)}`);
  assert.ok(c.doubt.some((p) => Math.abs(p[0] - 10) < 1.5 && p[1] > 8), `dent at the top: ${JSON.stringify(c.doubt)}`);
});

test("an outline's corners: their rounding within 0.2 mm", { skip }, async () => {
  for (const r of [0, 1, 2, 3]) {
    const c = await clean(along(rounded(24, 12, Math.max(r, 0.001))));
    assert.equal(c.points.length, 8, `radius ${r}: ${c.points.length} points`);
    for (let i = 0; i < 8; i += 2) assert.ok(Math.abs(c.rounds[i]! - r) < 0.2, `radius ${r}: ${c.rounds}`);
    assert.ok(c.sure);
  }
});

test('an outline runs straight past a wiper, without a step or a wave', { skip }, async () => {
  // 40 × 18, its bottom gently bowed (0.8 mm), with a wiper lying in it over a third of the width.
  const bottom = (x: number) => 0.8 - 0.8 * (1 - ((x - 20) / 20) ** 2);
  const pts: Vec2[] = [];
  for (let x = 0; x <= 40; x += 0.5) pts.push([x, x > 9 && x < 22 ? 2.2 : bottom(x)]);
  pts.push([37, 18], [3, 18]);
  const c = await clean(along(pts));
  assert.equal(c.points.length, 8, JSON.stringify(c.points));
  const curve = drawn(c);
  for (let x = 1; x < 40; x += 1) assert.ok(off(curve, [x, bottom(x)]) < 0.3, `at ${x}: ${off(curve, [x, bottom(x)])}`);
});

test('a pointed window with a round tip gets no spike', { skip }, async () => {
  // A triangle, 20 long, its tip rounded by 1 mm.
  const half = Math.atan2(5, 20), tip = 20 - 1 / Math.sin(half);
  const pts: Vec2[] = [[0, 5]];
  pts.push([0, -5]);
  for (let a = half - Math.PI / 2; a <= Math.PI / 2 - half + 1e-9; a += (Math.PI - 2 * half) / 12) pts.push([tip + Math.cos(a), Math.sin(a)]);
  const c = await clean(along(pts));
  assert.equal(c.points.length, 6, JSON.stringify(c.points));
  const far = Math.max(...drawn(c).map((p) => p[0]));
  assert.ok(Math.abs(far - tip - 1) < 0.25, `reaches ${far}, not ${tip + 1}`);
});

test('an outline of a slim window keeps its short ends', { skip }, async () => {
  const c = await clean(along([[0, 0], [40, 0], [40, 3], [0, 3]]));
  assert.equal(c.points.length, 8, JSON.stringify(c.points));
});

test('an outline never crosses itself, whatever the edge', { skip }, async () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let k = 0; k < 25; k++) {
    const pts = Array.from({ length: 14 }, (_, i): Vec2 => {
      const a = (i / 14) * 2 * Math.PI, r = 5 + 9 * rnd();
      return [r * 1.6 * Math.cos(a), r * Math.sin(a)];
    });
    const c = await clean(along(pts));
    if (c.points.length) assert.ok(!crosses(drawn(c)), `edge ${k}: ${JSON.stringify(c.points)}`);
  }
});

test("a windscreen takes its cleaner half for both sides", { skip }, async () => {
  // Across the car (y), its right bottom corner lost behind something.
  const loop = along([[-20, 0], [6, 0], [8, 4], [19, 5], [17, 15], [-17, 15]]).map(([x, y]): Vec3 => [0, x, y]);
  const c = await clean(loop, true, [-1, 0, 0]);
  assert.equal(c.points.length, 8, JSON.stringify(c.points));
  for (const k of [[0, -20, 0], [0, 20, 0], [0, 17, 15], [0, -17, 15]]) assert.ok(c.points.some((p) => near(p, k, 0.3)), `corner ${k}: ${JSON.stringify(c.points)}`);
});

const DATSUN = model('datsun.stl');
test('test car Datsun: its windscreen, both pairs of side windows and its rear window', { skip: skip || !existsSync(DATSUN) }, async () => {
  const src = readSTLMesh(readFileSync(DATSUN));
  const car = replay(src, [{ id: 'o', type: 'orient', enabled: true, params: guessOrient(src) as unknown as import('../src/project.ts').StepParams }]).mesh;
  const sure = (await findAll(car)).filter((w) => w.sure);
  assert.deepEqual(sure.map((w) => w.name).sort(), ['Front side window', 'Rear side window', 'Rear window', 'Windscreen']);
  assert.equal(sure.filter((w) => w.mirror).length, 2);
  for (const w of sure) assert.ok(w.points.length <= 12, `${w.points.length} points`);
});

test('rounded corners: the outline leaves its corners by the radius, and keeps to its sides', () => {
  const pts: Vec3[] = [[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]];
  const all = [true, true, true, true];
  const c = roundedClosedCurve(pts, all, 2, 0.4);
  for (const p of pts) {
    const d = Math.min(...c.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1])));
    assert.ok(Math.abs(d - 0.83) < 0.1, `corner ${p}: ${d}`);
  }
  for (const q of c) assert.ok(q[0] > -0.01 && q[0] < 20.01 && q[1] > -0.01 && q[1] < 10.01, `${q}`);
  for (let i = 0; i < c.length; i++) assert.ok(near(c[i], c[(i + 1) % c.length], 1.2), `no jump at ${c[i]}`);
  assert.deepEqual(roundedClosedCurve(pts, all, 0, 0.4), sampleClosedCurve(pts, all, 0.4), 'no radius: as before');
  const large = roundedClosedCurve(pts, all, 50, 0.4);
  assert.ok(large.length > 20 && !crosses(large), 'a radius too large is held to the sides');
});

test('a side between two corners is one bend, through its middle', () => {
  const c = sampleClosedCurve([[0, 0, 0], [10, 2, 0], [20, 0, 0], [10, -9, 0]], [true, false, true, true], 0.4);
  for (const [x, y] of c.filter((p) => p[1] >= 0)) assert.ok(Math.abs(y - 2 * (1 - ((x - 10) / 10) ** 2)) < 1e-6, `${x}, ${y}`);
});

test('a windscreen runs across the notch where the rear-view mirror is fixed', { skip }, async () => {
  // 60 × 30, facing up, with a 12 mm wide, 6 mm deep notch in the middle of its top edge.
  const loop: Vec3[] = [];
  const line = (a: Vec2, b: Vec2) => {
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25);
    for (let i = 0; i < n; i++) loop.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n, 0]);
  };
  line([0, 0], [60, 0]); line([60, 0], [60, 30]); line([60, 30], [36, 30]); line([36, 30], [33, 24]);
  line([33, 24], [27, 24]); line([27, 24], [24, 30]); line([24, 30], [0, 30]); line([0, 30], [0, 0]);
  const s = await clean(loop);
  assert.equal(s.points.length, 8, JSON.stringify(s.points));
  assert.ok(s.points.every((p) => !(p[0] > 25 && p[0] < 35 && p[1] > 1 && p[1] < 29.8)), `no point down in the notch: ${JSON.stringify(s.points)}`);
  assert.ok(s.doubt.some((p) => Math.abs(p[0] - 30) < 4 && p[1] > 23), 'the bridged notch is pointed out');
});

// A made-up answer of the engine: a square window of 10 by 10 at (x, y, z).
const made = (id: string, role: EngineWindow['role'], x: number, y: number, more: Partial<EngineWindow> = {}): EngineWindow => {
  const points = ([[-5, -5], [0, -5], [5, -5], [5, 0], [5, 5], [0, 5], [-5, 5], [-5, 0]] as Vec2[]).map(([a, b]): Vec3 => [x + a, y, 20 + b]);
  return { id, role, name: id, side: y < 0 ? 'left' : y > 0 ? 'right' : 'centre', sure: true, slope: 60, kind: 'pane', loop: points, normal: [0, Math.sign(y), 0], centre: [x, y, 20], area: 100, step: 0.1, size: 14, clean: { points, rounds: points.map(() => 0), doubt: [], within: 0.1, sure: true }, ...more };
};
const answer = (windows: EngineWindow[], more: Partial<WindowSet> = {}): WindowSet => ({ windows, openCar: false, missing: [], notes: [], others: [], ...more });

test("the engine's pairs are one window, the left one kept, as sure as the least sure side", () => {
  const { windows } = windowsFromSet(answer([made('r', 'side', 0, 20, { twin: 'l', name: 'Front side window' }), made('l', 'side', 0, -20, { twin: 'r', name: 'Front side window', sure: false, why: 'It may be a vent.' }), made('one', 'side', 30, 20)]));
  assert.deepEqual(windows.map((w) => [w.name, w.mirror, w.sure, w.centre[1]]), [['Front side window', true, false, -20], ['one', false, true, 20]]);
  assert.equal(windows[0]!.why, 'It may be a vent.');
  assert.equal(windows[0]!.edge.length, 2);
});

test('a window without an outline is told by name, a missing place too; lamps keep apart', () => {
  const none = { points: [], rounds: [], doubt: [], within: 9, sure: false };
  const r = windowsFromSet(answer([made('Rear window', 'rear', 30, 0, { clean: none }), made('Windscreen', 'windscreen', -30, 0)], { missing: ['side'], others: [made('', 'headlamp', -45, 15), made('', 'headlamp', -45, -15), made('', 'other', 45, 0, { clean: none })] }));
  assert.deepEqual([r.windows.map((w) => w.name), r.lost, r.missing, r.others.map((w) => [w.name, w.mirror, w.centre[1]])], [['Windscreen'], ['Rear window'], ['side'], [['Headlight', true, -15]]]);
});

test('of a pair, the side with an outline serves both', () => {
  const none = { points: [], rounds: [], doubt: [], within: 9, sure: false };
  const { windows, lost } = windowsFromSet(answer([made('l', 'side', 0, -20, { twin: 'r', clean: none }), made('r', 'side', 0, 20, { twin: 'l' })]));
  assert.equal(lost.length, 0);
  assert.ok(windows[0]!.mirror && windows[0]!.points.every((p) => p[1] === -20));
});
