'use strict';
// Where a window's glass sits: inside, outside flush (a rebate), outside on
// top (the opening smaller by the overlap), set in (a stepped seat).
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { applyWindows, glassFor, insetOutline }: typeof import('../src/geometry/windows.ts') = require('../src/geometry/windows.ts');
const { shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type CarWindow = import('../src/geometry/windows.ts').CarWindow;
type GlassKind = import('../src/geometry/lenses.ts').GlassKind;
type LensGlass = import('../src/geometry/lenses.ts').LensGlass;
type BuckParams = import('../src/geometry/buck.ts').BuckParams;
type BuckOutline = import('../src/geometry/buck.ts').BuckOutline;

// The shell is 100 × 40 × 30 with a 1 mm wall, centred on Y = 0; a side
// window 30 × 12 on its -Y side.
const body = shell();
const side = (extra: Partial<CarWindow> = {}): CarWindow => ({
  id: 'w',
  name: 'Side window',
  points: [[30, -20, 10], [60, -20, 10], [60, -20, 22], [30, -20, 22]],
  corners: [true, true, true, true],
  normal: [0, -1, 0],
  mirror: false,
  state: 'open',
  ...extra,
});
const glass = { glassThick: 1, overlap: 1.5, minWall: 0.6 };
// Along +Y from outside the -Y side at x, z: how far in the first surface
// is, and how thick the wall there is (or null: through the opening).
function probe(mesh: Mesh) {
  const cast = rayCaster(mesh.positions, mesh.indices);
  return (x: number, z: number) => {
    const a = cast([x, -40, z], [0, 1, 0]);
    if (!(a < 20 + 5)) return null;
    const b = cast([x, -40 + a + 1e-3, z], [0, 1, 0]);
    return { sunk: a - 20, wall: b + 1e-3 };
  };
}

test('glass defaults: inside has no overlap, flush and set in get a rebate', () => {
  assert.deepEqual(glassFor({}, glass), { kind: 'inside', thick: 1, depth: 0, overlap: 0, rebate: false });
  assert.equal(glassFor({ glass: 'top' }, glass).overlap, 1.5);
  assert.equal(glassFor({ glass: 'flush' }, glass).rebate, true);
  assert.equal(glassFor({ glass: 'setin', thick: 0.5, depth: 0.2 }, glass).thick, 0.5);
  assert.equal(glassFor({ glass: 'nonsense' }, glass).kind, 'inside');
});

test('glass inside: the opening is the outline, as before', () => {
  const at = probe(applyWindows(body, { windows: [side()], depth: 3, fine: true, ...glass }));
  assert.equal(at(45, 16), null);
  assert.equal(at(45, 10.5), null, 'open right up to the outline');
  assert.ok(Math.abs(at(45, 9)!.sunk) < 1e-3);
});

test('glass on top: the opening is the overlap smaller, the body round it untouched', () => {
  const out = applyWindows(body, { windows: [side({ glass: 'top' })], depth: 3, fine: true, ...glass });
  const at = probe(out);
  assert.equal(at(45, 16), null);
  const band = at(45, 10.7);
  assert.ok(band && Math.abs(band.sunk) < 1e-3, 'the band the glass rests on stays');
  assert.equal(at(45, 11.8), null, 'open past the overlap');
  const s = meshStats(out);
  assert.equal(s.openEdges, 0);
  assert.equal(s.faultyEdges, 0);
});

test('glass flush: a rebate as deep as the glass, the wall behind it never thinner than asked', () => {
  const out = applyWindows(body, { windows: [side({ glass: 'flush' })], depth: 3, fine: true, ...glass });
  const at = probe(out);
  assert.equal(at(45, 16), null);
  for (const [x, z] of [[45, 10.7], [45, 21.3], [30.7, 16], [59.3, 16], [31, 11]]) {
    const r = at(x, z);
    assert.ok(r, `band at ${x}, ${z}`);
    assert.ok(Math.abs(r.sunk - 1) < 0.02, `rebate depth ${r.sunk}`);
    assert.ok(r.wall >= 0.6 - 0.02, `wall behind ${r.wall}`);
  }
  // Outside the outline the body is as it was.
  assert.ok(Math.abs(at(45, 9)!.sunk) < 1e-3);
  assert.ok(Math.abs(at(25, 16)!.sunk) < 1e-3);
  assert.ok(Math.abs(at(20, 16)!.wall - 1) < 0.02, 'the wall away from the window stays as it was');
  const s = meshStats(out);
  assert.equal(s.openEdges, 0);
  assert.equal(s.faultyEdges, 0);
  assert.equal(out.info.rebates, 1);
  assert.ok(out.info.thickened > 0);
});

test('glass set in and set back: the rebate is the glass plus its set-back deep', () => {
  const out = applyWindows(body, { windows: [side({ glass: 'setin', depth: 0.3, thick: 0.8 })], depth: 3, fine: true, ...glass });
  const r = probe(out)(45, 10.7)!;
  assert.ok(Math.abs(r.sunk - 1.1) < 0.02, `seat depth ${r.sunk}`);
  assert.ok(r.wall >= 0.6 - 0.02);
  assert.equal(meshStats(out).openEdges, 0);
});

test('a window too small for its overlap is reported and left uncut', () => {
  const tiny = side({ glass: 'top', points: [[40, -20, 15], [42, -20, 15], [42, -20, 17], [40, -20, 17]] });
  const out = applyWindows(body, { windows: [tiny], depth: 3, fine: true, ...glass });
  assert.equal(out.info.cut, 0);
  assert.match(out.info.warnings[0], /too small for a 1.5 mm overlap/);
});

test('an outline made smaller keeps its plane and shrinks by the overlap all round', () => {
  const pts = insetOutline(side().points, [0, -1, 0], 1.5);
  for (const p of pts) assert.ok(Math.abs(p[1] + 20) < 1e-6);
  const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[2]);
  assert.ok(Math.abs(Math.min(...xs) - 31.5) < 1e-6 && Math.abs(Math.max(...xs) - 58.5) < 1e-6);
  assert.ok(Math.abs(Math.min(...zs) - 11.5) < 1e-6 && Math.abs(Math.max(...zs) - 20.5) < 1e-6);
});

test('a project with glass outside needs the newer project format', async () => {
  const { encodeProjectFile, newProject } = await import('../src/project.ts');
  const p = newProject('body.stl', new ArrayBuffer(0), { front: '-x', up: '+z' });
  p.steps.push({ id: 'w', type: 'windows', enabled: true, params: { windows: [side()] } });
  assert.equal(JSON.parse(encodeProjectFile(p)).version, 1);
  p.steps[p.steps.length - 1].params.windows = [side({ glass: 'flush' })];
  assert.equal(JSON.parse(encodeProjectFile(p)).version, 5);
});

test('clear parts follow where the glass sits: their face and back on the body, in the rebate or the seat', async () => {
  const { makeLenses } = await import('../src/geometry/lenses.ts');
  const { windowOutlines } = await import('../src/geometry/windows.ts');
  const { bounds } = await import('../src/geometry/engine.ts');
  const part = (kind: GlassKind, extra: Partial<LensGlass> = {}) => {
    const g = { kind, thick: 1, depth: 0, overlap: 1.5, minWall: 0.6, ...extra };
    const ol = windowOutlines([side()], 0.25).map((o) => ({ name: o.window.name, points: o.points, normal: o.normal, glass: g }));
    const r = makeLenses(body, ol, { wall: 1, clearance: 0.1 });
    assert.deepEqual(r.info.warnings, []);
    const s = meshStats(r.car.lenses);
    assert.equal(s.openEdges, 0);
    assert.equal(s.faultyEdges, 0);
    assert.equal(s.parts, 1);
    return { b: bounds(r.car.lenses.positions), r };
  };
  const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 0.02, `${msg}: ${a} not ${b}`);
  // Flush: face level with the body (y = -20), back on the rebate floor, the clearance smaller.
  let { b, r } = part('flush');
  near(b.min[1], -20, 'flush face');
  near(b.max[1], -19, 'flush back');
  near(b.min[0], 30.1, 'flush clearance');
  assert.equal(r.car.plugs.indices.length, 0, 'glass outside gets its buck under Glazing buck');
  // On top: lies on the body, the glass thickness proud, the outline's size.
  ({ b } = part('top'));
  near(b.min[1], -21, 'top face');
  near(b.max[1], -20, 'top back');
  near(b.min[0], 30, 'top size');
  // Set in, set back 0.3: the flange in the seat, the plug down to the inside of the wall.
  ({ b } = part('setin', { depth: 0.3 }));
  near(b.min[1], -19.7, 'set-in face');
  near(b.max[1], -18.1, 'plug to the inside of the thickened wall');
  // Inside, set back 0.2: the lens's face that far in.
  ({ b } = part('inside', { depth: 0.2 }));
  near(b.min[1], -19.8, 'inside face');
});

// The roof of the shell (z = 30) with a window drawn on it, facing up.
const roofWindow = (extra: Partial<CarWindow> = {}): CarWindow => ({
  id: 'r',
  name: 'Roof window',
  points: [[35, -10, 30], [65, -10, 30], [65, 10, 30], [35, 10, 30]],
  corners: [true, true, true, true],
  normal: [0, 0, 1],
  mirror: false,
  state: 'open',
  ...extra,
});
const buckOpts = (outlines: readonly BuckOutline[], extra: Partial<BuckParams> = {}): BuckParams => ({ wall: 1, sheet: 0.5, allowance: 0.1, trim: { front: 20, rear: 20 }, outlines, posts: [], ...extra });
const heightOf = (mesh: Mesh) => {
  const cast = rayCaster(mesh.positions, mesh.indices);
  return (x: number, y: number) => 100 - cast([x, y, 100], [0, 0, -1]);
};

test('the glazing buck spans an opening the model came with, instead of dropping into it', async () => {
  const { makeBuck } = await import('../src/geometry/buck.ts');
  // A model with its roof window already open: rays from above fall through.
  const opened = applyWindows(body, { windows: [roofWindow()], depth: 3, fine: true });
  const r = makeBuck(opened, buckOpts([]));
  const h = heightOf(r.mesh);
  assert.ok(r.info.filledHoles > 0);
  assert.ok(Math.abs(h(50, 0) - (30 - 1.6)) < 0.1, `across the opening: ${h(50, 0)}`);
  assert.ok(Math.abs(h(20, 0) - (30 - 1.6)) < 0.05, `the roof: ${h(20, 0)}`);
  assert.equal(meshStats(r.mesh).openEdges, 0);
});

test('window marks on the glazing buck: raised areas stand proud, a groove runs along the outline', async () => {
  const { makeBuck } = await import('../src/geometry/buck.ts');
  const { windowOutlines } = await import('../src/geometry/windows.ts');
  const outlines = windowOutlines([roofWindow()]).map((o) => ({ name: o.window.name, points: o.points, normal: o.normal }));
  const roof = 30 - 1.6;
  const line = heightOf(makeBuck(body, buckOpts(outlines, { guide: 0 })).mesh);
  const raised = makeBuck(body, buckOpts(outlines, { guide: 0, marks: 'raised', raise: 0.5 }));
  const hr = heightOf(raised.mesh);
  assert.equal(raised.info.marks, 'raised');
  assert.ok(Math.abs(line(50, 0) - roof) < 0.02);
  assert.ok(Math.abs(hr(50, 0) - (roof + 0.5)) < 0.02, `raised window: ${hr(50, 0)}`);
  assert.ok(Math.abs(hr(20, 0) - roof) < 0.02, `roof round it: ${hr(20, 0)}`);
  // The raised area is about the outline, a sheet and the allowance smaller.
  assert.ok(hr(36.2, 0) > roof + 0.4 && hr(34.4, 0) < roof + 0.1, `edge: ${hr(36.2, 0)} ${hr(34.4, 0)}`);
  const groove = heightOf(makeBuck(body, buckOpts(outlines, { guide: 0, marks: 'groove', grooveWidth: 0.6, grooveDepth: 0.3 })).mesh);
  assert.ok(groove(35, 0) < roof - 0.15, `groove on the outline: ${groove(35, 0)}`);
  assert.ok(Math.abs(groove(50, 0) - roof) < 0.02);
  assert.throws(() => makeBuck(body, buckOpts(outlines, { marks: 'raised', raise: 2 })), /Raise the windows/);
});

test('a buck per window: its surface where the formed pane fits the glass', async () => {
  const { makeWindowBucks } = await import('../src/geometry/lenses.ts');
  const { windowOutlines } = await import('../src/geometry/windows.ts');
  const surface = (kind: GlassKind, depth = 0) => {
    const ol = windowOutlines([side()], 0.25).map((o) => ({ name: o.window.name, points: o.points, normal: o.normal, glass: { kind, thick: 1, depth, overlap: 1.5 } }));
    const r = makeWindowBucks(body, ol, { wall: 1, sheet: 0.5, allowance: 0.1 });
    assert.deepEqual(r.info.warnings, []);
    assert.equal(meshStats(r.car).openEdges, 0);
    assert.equal(meshStats(r.print).openEdges, 0);
    return -40 + rayCaster(r.car.positions, r.car.indices)([45, -40, 16], [0, 1, 0]);
  };
  assert.ok(Math.abs(surface('inside') + 18.4) < 0.02, 'inside: wall + sheet + allowance in');
  assert.ok(Math.abs(surface('flush') + 19.5) < 0.02, 'flush: a sheet in, so the pane is level');
  assert.ok(Math.abs(surface('top') + 20) < 0.02, 'on top: on the body');
  assert.ok(Math.abs(surface('setin', 0.3) + 19.2) < 0.02, 'set in: set-back and sheet in');
});

test('a window over an opening the model already has is left uncut, and its clear part spans the opening', async () => {
  const { makeLenses } = await import('../src/geometry/lenses.ts');
  const { windowOutlines } = await import('../src/geometry/windows.ts');
  // The shell with its side window already open, then the same window drawn on its rim.
  const opened = applyWindows(body, { windows: [side()], depth: 3, fine: true });
  const again = applyWindows(opened, { windows: [side()], depth: 3, fine: true, ...glass });
  assert.equal(again.info.alreadyOpen, 1);
  assert.equal(again.info.cut, 0);
  assert.equal(again.indices.length, opened.indices.length, 'nothing cut, nothing filled in');
  // The clear part still comes: its face spans the opening, flush with the body round it.
  const ol = windowOutlines([side()], 0.25).map((o) => ({ name: o.window.name, points: o.points, normal: o.normal }));
  const r = makeLenses(opened, ol, { wall: 1 });
  assert.deepEqual(r.info.warnings, []);
  const P = r.car.lenses.positions;
  let minY = Infinity;
  for (let v = 1; v < P.length; v += 3) minY = Math.min(minY, P[v]);
  assert.ok(Math.abs(minY + 20) < 0.05, `face at ${minY}`);
});

test('an open car: with Span the model\'s openings off, the buck does not roof over its cockpit', async () => {
  const { makeBuck } = await import('../src/geometry/buck.ts');
  const opened = applyWindows(body, { windows: [roofWindow()], depth: 3, fine: true });
  const spanned = heightOf(makeBuck(opened, buckOpts([])).mesh);
  const open = makeBuck(opened, buckOpts([], { span: false }));
  assert.equal(open.info.filledHoles, 0);
  assert.ok(spanned(50, 0) > 28, 'spanned across');
  assert.ok(heightOf(open.mesh)(50, 0) < 25, `left open: ${heightOf(open.mesh)(50, 0)}`);
});

test('cutting a window keeps small parts the model has elsewhere', async () => {
  const { joinMeshes } = await import('../src/geometry/topology.ts');
  const { box } = (await import('./shapes.cts')) as unknown as import('./shapes.cts').ShapesModule;
  // A 2 mm "antenna" block of its own on the roof, a long way from the window.
  const ant = box(2, 2, 2, 1);
  for (let v = 0; v < ant.positions.length; v += 3) (ant.positions[v] += 10), (ant.positions[v + 2] += 31);
  const car = joinMeshes([body, ant]);
  const out = applyWindows(car, { windows: [side()], depth: 3, fine: true, ...glass });
  assert.equal(meshStats(out).parts, meshStats(car).parts, 'the antenna is still there');
});

test('wall thickness at a window\'s rim reads the wall, not a corner cut short', async () => {
  const { wallThickness } = await import('../src/geometry/shell.ts');
  const out = applyWindows(body, { windows: [side()], depth: 3, fine: true });
  const t = wallThickness(out);
  const P = out.positions;
  const rim = [];
  for (let v = 0; v < P.length / 3; v++) {
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    // On the outside of the -Y side, right at the opening's edge.
    if (Math.abs(y + 20) < 0.01 && ((Math.abs(z - 10) < 0.05 && x > 32 && x < 58) || (Math.abs(x - 30) < 0.05 && z > 12 && z < 20))) rim.push(t[v]);
  }
  assert.ok(rim.length > 5);
  rim.sort((a, b) => a - b);
  assert.ok(rim[0] > 0.9, `thinnest at the rim ${rim[0]}`);
});

test('Check tells pieces laid out side by side from parts that overlap', async () => {
  const { checkModel } = await import('../src/geometry/repair.ts');
  const { joinMeshes } = await import('../src/geometry/topology.ts');
  const { box } = (await import('./shapes.cts')) as unknown as import('./shapes.cts').ShapesModule;
  const at = (m: Mesh, x: number) => ({ positions: Float32Array.from(m.positions, (v, i) => (i % 3 === 0 ? v + x : v)), indices: m.indices });
  const b = box(10, 10, 2, 4);
  assert.equal(checkModel(joinMeshes([b, at(b, 14), at(b, 28)])).overlap, false);
  assert.equal(checkModel(joinMeshes([b, at(b, 5), at(b, 28)])).overlap, true);
});

test('a clear part\'s lip is narrower where it would run into the body behind the wall', async () => {
  const { makeLenses } = await import('../src/geometry/lenses.ts');
  const { windowOutlines } = await import('../src/geometry/windows.ts');
  const { joinMeshes } = await import('../src/geometry/topology.ts');
  const { box } = (await import('./shapes.cts')) as unknown as import('./shapes.cts').ShapesModule;
  // A rib inside, against the wall just below the window, where the lip goes.
  const rib = box(30, 2, 3, 4);
  for (let v = 0; v < rib.positions.length; v += 3) (rib.positions[v] += 30), (rib.positions[v + 1] += -19 + 0.15), (rib.positions[v + 2] += 6.5);
  const car = joinMeshes([body, rib]);
  const ol = windowOutlines([side()], 0.25).map((o) => ({ name: o.window.name, points: o.points, normal: o.normal }));
  const r = makeLenses(car, ol, { wall: 1, lipWidth: 0.8, lip: 0.6 });
  assert.deepEqual(r.info.warnings, []);
  assert.ok(r.info.notes.some((n) => /lip is narrower/.test(n)), JSON.stringify(r.info.notes));
  assert.equal(meshStats(r.car.lenses).openEdges, 0);
});

test('a buck per window: a window facing up stands as on the car, with the surface round it sunk by a step', async () => {
  const { makeWindowBucks, standsUpright } = await import('../src/geometry/lenses.ts');
  const { windowOutlines } = await import('../src/geometry/windows.ts');
  assert.equal(standsUpright([0, 0, 1]), true);
  assert.equal(standsUpright([0.7, 0, 0.7]), true, 'a raked windscreen');
  assert.equal(standsUpright([0, -0.8, 0.6]), false, 'a side window leaning in');
  assert.equal(standsUpright([0, -1, 0]), false);
  const ol = windowOutlines([roofWindow()], 0.25).map((o) => ({ name: o.window.name, points: o.points, normal: o.normal, glass: { kind: 'top' as const, thick: 1, depth: 0, overlap: 0 } }));
  const r = makeWindowBucks(body, ol, { wall: 1, sheet: 0.5, allowance: 0.1, upright: true, step: 2, guide: 0.1 });
  assert.deepEqual(r.info.warnings, []);
  assert.equal(r.info.windows[0].upright, true);
  assert.equal(meshStats(r.car).openEdges, 0);
  // On the car: the glass on the roof (z = 30), round it the roof 2 lower, and no guide line (the step is the edge).
  const h = heightOf(r.car);
  assert.ok(Math.abs(h(50, 0) - 30) < 0.02, `glass ${h(50, 0)}`);
  assert.ok(Math.abs(h(66.5, 0) - 28) < 0.05, `sunk round it ${h(66.5, 0)}`);
  assert.ok(Math.abs(h(50, 11.5) - 28) < 0.05, `sunk round it ${h(50, 11.5)}`);
  // Laid out: glass, step, skirt and plinth, standing on z = 0.
  const zs = r.print.positions.filter((_, i) => i % 3 === 2);
  assert.ok(Math.abs(Math.max(...zs) - (2 + 2 + 2)) < 0.05, `height ${Math.max(...zs)}`);
  // Switched off, the same window is laid face-up as before (here the same way up), with a guide line.
  const flat = makeWindowBucks(body, ol, { wall: 1, sheet: 0.5, allowance: 0.1, upright: false, guide: 0.1 });
  assert.equal(flat.info.windows[0].upright, false);
});

test('guide lines stay on the surface: broken where they would leave it or drop down a side', async () => {
  const { surfaceRuns } = await import('../src/geometry/lenses.ts');
  const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
  const whole = surfaceRuns(square, () => 5, () => true, 0.5);
  assert.equal(whole.length, 1);
  assert.equal(whole[0].closed, true);
  assert.equal(whole[0].points.length, 80);
  // Off the surface along the far side: one open run round the other three sides.
  const off = surfaceRuns(square, () => 5, (_x, y) => y < 9.9, 0.5);
  assert.equal(off.length, 1);
  assert.equal(off[0].closed, false);
  assert.ok(off[0].points.every(([, y]) => y < 9.9));
  // A cliff (the height jumps) breaks the line too: no segment crosses it.
  const cliff = surfaceRuns(square, (x) => (x > 5 ? 20 : 5), () => true, 0.5);
  for (const run of cliff) for (let i = 1; i < run.points.length; i++) assert.ok(Math.abs(run.points[i][2] - run.points[i - 1][2]) <= 2);
  assert.equal(cliff.length, 2);
});
