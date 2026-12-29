'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { bounds, meshStats}: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { applyFloor, volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { applyWindows, offsetOutline, windowOutlines, windowsForEngine }: typeof import('../src/geometry/windows.ts') = require('../src/geometry/windows.ts');
const { sampleClosedCurve }: typeof import('../src/geometry/curve.ts') = require('../src/geometry/curve.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');
const { built, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());
type Vec3 = import('../src/geometry/types.ts').Vec3;
type Mesh = import('../src/geometry/types.ts').Mesh;
type CarWindow = import('../src/geometry/windows.ts').CarWindow;

test('an outline moved out and in keeps its corners in step', () => {
  const sq: import('../src/geometry/types.ts').Vec2[] = [[0, 0], [10, 0], [10, 10], [0, 10]], round = (l: readonly (readonly number[])[]) => l.map((p) => p.map((x) => Math.round(x * 1000) / 1000));
  assert.deepEqual(round(offsetOutline(sq, 1)), [[-1, -1], [11, -1], [11, 11], [-1, 11]]);
  assert.deepEqual(round(offsetOutline([...sq].reverse(), -1)), [[1, 9], [9, 9], [9, 1], [1, 1]]);
});

// A side window on the -Y side (it faces -Y).
const side = (x0 = 30, x1 = 60, extra: Partial<CarWindow> = {}): CarWindow => ({
  id: 'w1',
  name: 'Side window',
  points: [[x0, -20, 12], [x1, -20, 12], [x1, -20, 24], [x0, -20, 24]],
  corners: [true, true, true, true],
  normal: [0, -1, 0],
  mirror: true,
  open: true,
  ...extra,
});

test('a curve through clicked points passes through them; corners stay sharp', () => {
  const pts: Vec3[] = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]];
  const c = sampleClosedCurve(pts, [true, true, true, true], 1);
  for (const p of pts) assert.ok(c.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-9));
  assert.ok(c.every((q) => q[0] >= -1e-9 && q[0] <= 10 + 1e-9), 'straight between corners');
  const smooth = sampleClosedCurve(pts, [], 1);
  assert.ok(smooth.some((q) => q[0] > 10.5), 'smooth points bulge out');
});

test('an open window is cut through both skins and the cut edge is closed', () => {
  const body = shell();
  const out = applyWindows(body, { windows: [side()], depth: 3 });
  assert.deepEqual(out.info.warnings, []);
  assert.equal(out.info.cut, 2, 'and its mirror');
  const s = meshStats(out);
  assert.equal(s.openEdges, 0);
  assert.equal(s.faultyEdges, 0);
  assert.ok(volume(out) > 0 && volume(out) < volume(body));
  // Nothing is left in the window, on either side.
  for (let i = 0; i < out.positions.length; i += 3) {
    const [x, y, z] = [out.positions[i], out.positions[i + 1], out.positions[i + 2]];
    if (Math.abs(Math.abs(y) - 19.5) < 0.6) assert.ok(!(x > 30.01 && x < 59.99 && z > 12.01 && z < 23.99), `left in the opening: ${x},${y},${z}`);
  }
  // The roof and the far side are untouched elsewhere.
  assert.ok(Math.abs(bounds(out.positions).size[1] - 40) < 1e-4);
});

test('a solid window is only an outline', () => {
  const body = shell();
  const out = applyWindows(body, { windows: [side(30, 60, { open: false })] });
  assert.equal(out.info.cut, 0);
  assert.equal(out.indices.length, body.indices.length);
  assert.equal(windowOutlines([side()]).length, 2);
});

test('the engine is told which windows Master Hollow opened, on both sides', () => {
  const { params } = windowsForEngine({ windows: [side(30, 60, { openedBy: 'master' }), side(70, 90, { id: 'w2' })] });
  const said = (params as { outlines: { openedBy?: string }[] }).outlines.map((o) => o.openedBy);
  assert.deepEqual(said, ['master', 'master', undefined, undefined]);
});

test('a level edge goes to the engine only when it is asked for', () => {
  const said = (extra: object) => windowsForEngine({ windows: [side(30, 60)], ...extra }).params as { seat?: object };
  assert.equal('seat' in said({}), false);
  assert.equal('seat' in said({ seat: null }), false);
  assert.deepEqual(said({ seat: { width: 1.8, wall: 0.8 } }).seat, { width: 1.8, wall: 0.8 });
});

test('a recessed window sinks the glass by its depth, sharp at the outline; the body stays closed', () => {
  const body = shell();
  const out = applyWindows(body, { windows: [side(30.3, 60.3, { state: 'recess' })], recess: 0.3 });
  assert.deepEqual(out.info.warnings, []);
  assert.equal(out.info.recessed, 2);
  const s = meshStats(out);
  assert.equal(s.openEdges, meshStats(body).openEdges);
  assert.equal(s.faultyEdges, 0);
  // 30 × 12 of glass, 0.3 deep, on both sides.
  const dv = volume(body) - volume(out);
  assert.ok(Math.abs(dv - 2 * 30 * 12 * 0.3) < 4, `volume less by ${dv}`);
});

test('a filled window closes an opening the model came with: a pane as thick as the wall', () => {
  const body = shell();
  // The opening the model "came with": cut first, then filled with the same outline.
  const cut = applyWindows(body, { windows: [side()], depth: 3 });
  const filled = applyWindows(cut, { windows: [side(30, 60, { state: 'fill' })], pane: 1 });
  assert.equal(filled.info.filled, 2);
  const s = meshStats(filled);
  assert.equal(s.openEdges, 0);
  assert.equal(s.faultyEdges, 0);
  // The panes give back what the openings took: 30 × 12 × 1, twice.
  const back = volume(filled) - volume(cut);
  assert.ok(Math.abs(back - 2 * 30 * 12) < 8, `panes add ${back}`);
});

test('a window drawn on a solid body warns that it needs hollowing', () => {
  const solid = applyFloor(box(100, 40, 30, 16), { mode: 'cut', at: 0.5 });
  for (let i = 1; i < solid.positions.length; i += 3) solid.positions[i] -= 20;
  const out = applyWindows(solid, { windows: [side(30, 60, { mirror: false })] });
  assert.equal(out.info.cut, 0);
  assert.ok(out.info.warnings[0].includes('one skin'));
});

const MAIN3 = model('Main3.stl');
test('test car Main3: side windows cut cleanly after hollowing', { skip: (!existsSync(MAIN3)) || (!built && 'engine not built') }, async () => {
  const src = readSTLMesh(readFileSync(MAIN3));
  const steps = [
    { id: 'o', type: 'orient', enabled: true, params: { front: '+z', up: '+y' } },
    { id: 'f', type: 'floor', enabled: true, params: { mode: 'cut', at: 4.5 } },
    { id: 'h', type: 'hollow', enabled: true, params: { wall: 1 } },
  ];
  const body = (await replayEngine(src, steps)).mesh;
  const b = bounds(body.positions);
  // A window on the side of the cabin, found by shooting at the body side.
  const L = b.size[0], H = b.size[2];
  const xs = [0.42, 0.58].map((k) => b.min[0] + L * k), zs = [0.72, 0.85].map((k) => b.min[2] + H * k);
  const y = sideAt(body, (xs[0] + xs[1]) / 2, (zs[0] + zs[1]) / 2);
  const w: CarWindow = { id: 'w', name: 'Side', corners: [], normal: [0, -1, 0], mirror: true, open: true, points: [[xs[0], y, zs[0]], [xs[1], y, zs[0]], [xs[1], y, zs[1]], [xs[0], y, zs[1]]].map(([x, , z]): Vec3 => [x, sideAt(body, x, z), z]) };
  const { mesh, results } = await replayEngine(src, [...steps, { id: 'w', type: 'windows', enabled: true, params: { windows: [w], depth: 3 } }]);
  assert.equal(results[3].state, 'ok', JSON.stringify(results[3]));
  assert.equal((results[3].info as import('../src/geometry/windows.ts').WindowsInfo).cut, 2, JSON.stringify(results[3].info));
  const s = meshStats(mesh);
  assert.equal(s.openEdges, meshStats(body).openEdges, 'no new open edges');
  assert.equal(s.faultyEdges, 0);
});

// Where the body's -Y side is at (x, z): the outermost point found nearby.
function sideAt(mesh: Mesh, x: number, z: number) {
  let y = 0;
  const p = mesh.positions;
  for (let i = 0; i < p.length; i += 3) if (Math.abs(p[i] - x) < 1.5 && Math.abs(p[i + 2] - z) < 1.5) y = Math.min(y, p[i + 1]);
  return y;
}

// A headlight drawn on the Datsun's lamp, which sits in a bowl: the hollowed
// skins fold there, and along the cut the wall is thicker than it reaches.
test('test car Datsun: an open window on the headlight in its bowl closes', { skip: (!existsSync(model('datsun.stl'))) || (!built && 'engine not built') }, async () => {
  const { guessOrient } = await import('../src/geometry/engine.ts');
  const src = readSTLMesh(readFileSync(model('datsun.stl')));
  const g = guessOrient(src);
  // Each lens of this scan is a solid slab with a hairline slit round it.
  // Hollow keeps a slit open only if it is at least a wall wide: on the right
  // it is (1.23 mm), so that lens is hollow behind and its window cuts
  // cleanly; on the left it is 0.94 mm, closed at a 1 mm wall, and that lens
  // stays solid (the cut there rightly says the wall is too thick).
  const body = (await replayEngine(src, [
    { id: 'o', type: 'orient', enabled: true, params: { front: g.front, up: g.up, turn: 0 } },
    { id: 'h', type: 'hollow', enabled: true, params: { wall: 1 } },
  ])).mesh;
  const hollowed = meshStats(body);
  assert.equal(hollowed.openEdges, 0);
  assert.equal(hollowed.faultyEdges, 0);
  const points: Vec3[] = [[-38.921, -17.966, 13.776], [-39.175, -17.37, 12.359], [-39.242, -15.953, 11.763], [-39.125, -14.537, 12.359], [-38.921, -13.941, 13.776], [-39.001, -14.537, 15.193], [-39.182, -15.953, 15.789], [-38.984, -17.37, 15.193]];
  const win: CarWindow = { id: 'h', name: 'Headlight', points, corners: points.map(() => false), normal: [-0.9215, -0.2818, -0.2671], mirror: false, state: 'open' };
  const out = applyWindows(body, { windows: [win], depth: 3, fine: true });
  assert.deepEqual(out.info.warnings, []);
  assert.equal(out.info.cut, 1);
  const s = meshStats(out);
  assert.equal(s.openEdges, 0);
  assert.equal(s.faultyEdges, 0);
});

test('the raised edge goes to the engine by its own name, and off sends what was always sent', () => {
  const windows = [side(30, 60), side(70, 90, { id: 'w2', state: 'recess' })], said = (extra: object) => windowsForEngine({ windows, ...extra }).params as { band?: object; outlines: { id: string; band?: unknown }[] };
  const plain = JSON.stringify(said({}));
  assert.equal(plain.includes('band'), false);
  for (const band of [null, undefined, { width: 0.8, height: 0.3, off: true }]) assert.equal(JSON.stringify(said({ band })), plain);
  const all = said({ band: { width: 0.8, height: 0.3 } });
  assert.deepEqual(all.band, { width: 0.8, height: 0.3 });
  assert.ok(all.outlines.every((o) => !('band' in o)));
  // A window that is left as it is goes along only then, to keep the edge of the next one off it.
  const left = [windows[0]!, side(70, 90, { id: 'w3', state: 'solid' })];
  assert.deepEqual([said({ windows: left }).outlines.length, said({ windows: left, band: { width: 0.8, height: 0.3 } }).outlines.slice(2).map((o) => [o.id, o.band])], [2, [['w3', false], ['w3', false]]]);
  // One without, both its sides; and one with, while the others have none.
  const but = said({ band: { width: 0.8, height: 0.3 }, windows: [{ ...windows[0], band: false }, windows[1]] });
  assert.deepEqual(but.outlines.filter((o) => o.id === 'w1').map((o) => o.band), [false, false]);
  const one = said({ band: { width: 0.8, height: 0.3, off: true }, windows: [{ ...windows[0], band: true }, windows[1]] });
  assert.equal(one.band, undefined);
  assert.deepEqual(one.outlines.map((o) => [o.id, o.band]).filter(([, b]) => b), [['w1', { width: 0.8, height: 0.3 }], ['w1', { width: 0.8, height: 0.3 }]]);
});
