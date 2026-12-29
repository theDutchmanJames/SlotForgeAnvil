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

test('a window over an opening the model already has is left uncut', () => {
  // The shell with its side window already open, then the same window drawn on its rim.
  const opened = applyWindows(body, { windows: [side()], depth: 3, fine: true });
  const again = applyWindows(opened, { windows: [side()], depth: 3, fine: true, ...glass });
  assert.equal(again.info.alreadyOpen, 1);
  assert.equal(again.info.cut, 0);
  assert.equal(again.indices.length, opened.indices.length, 'nothing cut, nothing filled in');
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
