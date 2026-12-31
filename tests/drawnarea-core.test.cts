'use strict';
// The area the user drew is the area that changes (engine/src/drawnarea.cpp): the Eraser, Smooth and Panel lines
// on what was picked, Raise or sink, and parts and openings that are named by places on them. On made-up bodies only.
import type { Mesh, Vec3 } from '../src/geometry/types.ts';
import type { AreaMark } from '../src/geometry/drawnarea.ts';
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { box, hollowBox }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineStep, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { scaleStepsAfter }: typeof import('../src/variants.ts') = require('../src/variants.ts');
const { openingPlaces, partPlaces, trianglesOf }: typeof import('../src/geometry/drawnarea.ts') = require('../src/geometry/drawnarea.ts');
const { boundaryLoops, joinMeshes, pairEdges }: typeof import('../src/geometry/topology.ts') = require('../src/geometry/topology.ts');
after(() => stopEngine());
const skip = !built && 'engine not built';

const moved = (m: Mesh, d: Vec3): Mesh => ({ positions: m.positions.map((v, i) => v + d[i % 3]!), indices: m.indices });
const down: Vec3 = [0, 0, -1];
/** A rectangle drawn from above. */
const rect = (x0: number, y0: number, x1: number, y1: number, more: Partial<AreaMark> = {}): AreaMark => ({ line: [x0, y0, 60, x1, y0, 60, x1, y1, 60, x0, y1, 60], view: [...down], ...more });
const triangle = (m: Mesh, f: number) => [0, 1, 2].map((k) => [...m.positions.subarray(m.indices[f * 3 + k]! * 3, m.indices[f * 3 + k]! * 3 + 3)] as Vec3) as [Vec3, Vec3, Vec3];
const sizeOf = ([a, b, c]: [Vec3, Vec3, Vec3]) => { const u = b.map((v, k) => v - a[k]!), w = c.map((v, k) => v - a[k]!); return Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!) / 2; };
/** The surface of a body in mm², or of the part of it that `of` picks by the middles of its triangles. */
const surface = (m: Mesh, of: (p: Vec3) => boolean = () => true) => { let s = 0; for (let f = 0; f < m.indices.length / 3; f++) { const t = triangle(m, f); if (of([0, 1, 2].map((k) => (t[0][k]! + t[1][k]! + t[2][k]!) / 3) as Vec3)) s += sizeOf(t); } return s; };
/** The edges with one triangle, by their two ends. */
const rims = (m: Mesh): [Vec3, Vec3][] => {
  const use = new Map<string, [Vec3, Vec3]>();
  for (let f = 0; f < m.indices.length / 3; f++) { const t = triangle(m, f); for (let k = 0; k < 3; k++) { const a = t[k]!, b = t[(k + 1) % 3]!, e = [a.join(), b.join()].sort().join('|'); if (!use.delete(e)) use.set(e, [a, b]); } }
  return [...use.values()];
};
const offRect = (p: Vec3, x0: number, y0: number, x1: number, y1: number) => { const dx = Math.max(x0 - p[0], p[0] - x1), dy = Math.max(y0 - p[1], p[1] - y1); return dx > 0 || dy > 0 ? Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) : Math.max(dx, dy); };
// A shell on two large triangles a side, with a table standing in it: seen from above that lies under the roof.
const onTable = (p: Vec3) => p[0] > 19 && p[0] < 81 && Math.abs(p[1]) < 11 && p[2] > 7 && p[2] < 11;
const shell = hollowBox(100, 40, 30, 1, 1, 0.5), table = moved(box(60, 20, 2, 1), [20, -10, 8]), car = joinMeshes([shell, table]) as Mesh;

test('the edge of what is erased is the line that was drawn, on triangles far larger than it', { skip }, async () => {
  const r = await engineStep(car, 'delete', { marks: [rect(30.3, 3.7, 61.1, 14.9, { both: true })] }), rim = rims(r);
  assert.ok(rim.length > 7);
  for (const p of rim.flat()) assert.ok(Math.abs(p[2] - 30) < 1e-4 && Math.abs(offRect([p[0], Math.abs(p[1]), 0], 30.3, 3.7, 61.1, 14.9)) < 0.05, `the rim passes ${p}`);
  assert.ok(Math.abs(surface(car) - surface(r) - 2 * 30.8 * 11.2) < 1, 'as much as was drawn, on both sides');
  // Left and right the same.
  const toEdge = (p: Vec3, [a, b]: [Vec3, Vec3]) => { const d = b.map((v, k) => v - a[k]!), q = p.map((v, k) => v - a[k]!), t = Math.max(0, Math.min(1, d.reduce((s, v, k) => s + v * q[k]!, 0) / d.reduce((s, v) => s + v * v, 0))); return Math.hypot(...q.map((v, k) => v - t * d[k]!)); };
  for (const p of rim.flat()) assert.ok(rim.some((e) => toEdge([p[0], -p[1], p[2]], e) < 0.05), `${p} has none across`);
  assert.ok(Math.abs(surface(r, onTable) - surface(car, onTable)) < 1e-3, 'the table has not been touched');
  assert.equal(r.info.removed > 0, true);
});
test('what lies under it is taken only when he asks for more than he sees', { skip }, async () => {
  const roof = 10 * 10, whole = surface(car);
  const seen = await engineStep(car, 'delete', { marks: [rect(40, -5, 50, 5)] }), all = await engineStep(car, 'delete', { marks: [rect(40, -5, 50, 5, { through: true })] });
  assert.equal(Math.round(whole - surface(seen)), roof);
  assert.ok(Math.abs(surface(seen, onTable) - surface(car, onTable)) < 1e-3);
  // Roof, its inside, and the table's top and underside.
  assert.equal(Math.round(whole - surface(all)), 4 * roof);
  // Protect the outside: only what is not the outer skin.
  const kept = await engineStep(shell, 'delete', { marks: [rect(40, -5, 50, 5, { through: true, inside: true })] });
  assert.equal(Math.round(surface(shell) - surface(kept)), roof), assert.ok(rims(kept).flat().every((p) => Math.abs(p[2] - 29) < 1e-4));
  // The view cut open at z = 20: he looked down on the table, and the roof was not there.
  const cut = await engineStep(car, 'delete', { marks: [rect(40, -5, 50, 5, { clip: [0, 0, -1, 20] })] });
  assert.equal(Math.round(whole - surface(cut)), roof), assert.ok(rims(cut).flat().every((p) => Math.abs(p[2] - 10) < 1e-4));
});
test('from his eye, with what is further off looking smaller', { skip }, async () => {
  // The line lies on a plane 60 mm up, his eye at 110: on the roof, 80 below the eye, all is 1.6 times as large.
  const r = await engineStep(car, 'delete', { marks: [{ ...rect(45, -5, 55, 5), eye: [50, 0, 110] }] });
  assert.ok(Math.abs(surface(car) - surface(r) - 256) < 1);
  for (const p of rims(r).flat()) assert.ok(Math.abs(offRect(p, 42, -8, 58, 8)) < 0.05, `the rim passes ${p}`);
});
test('strokes of the brush, taken away from as well, and one smaller than a triangle', { skip }, async () => {
  const dot = await engineStep(car, 'delete', { marks: [{ at: [33, 7, 30], r: 0.6, view: [...down] }] });
  assert.ok(Math.abs(surface(car) - surface(dot) - Math.PI * 0.36) < 0.06, 'a dot in the middle of a large triangle');
  const run = await engineStep(car, 'delete', { marks: [{ at: [30, 0, 30, 32, 0, 30, 34, 0, 30, 36, 0, 30], r: 3, view: [...down] }, { at: [33, 0, 30], r: 1, view: [...down], off: true }] });
  assert.ok(Math.abs(surface(car) - surface(run) - (36 + Math.PI * 9 - Math.PI)) < 0.6);
  assert.equal(meshStats(run).parts, meshStats(car).parts + 1, 'the dot that was taken away from it stays');
});
test('triangles that were picked are found by their place when every number is another one', { skip }, async () => {
  const fine = joinMeshes([hollowBox(100, 40, 30, 10, 1, 0.5), table]) as Mesh, top: number[] = [];
  for (let f = 0; f < fine.indices.length / 3; f++) { const t = triangle(fine, f); if (t.every((p) => p[2] === 30 && p[0] >= 30 && p[0] <= 50 && p[1] >= -8 && p[1] <= 8)) top.push(f); }
  const marks = [{ area: trianglesOf(fine, top) }], order = joinMeshes([table, hollowBox(100, 40, 30, 10, 1, 0.5)]) as Mesh;
  for (const m of [fine, order]) assert.equal(Math.round(surface(m) - surface(await engineStep(m, 'delete', { marks }))), 320);
  // On large triangles they are cut out of those, along the edge of the area.
  const r = await engineStep(car, 'delete', { marks });
  assert.ok(Math.abs(surface(car) - surface(r) - 320) < 1), assert.ok(rims(r).flat().every((p) => Math.abs(offRect(p, 30, -8, 50, 8)) < 0.05));
  // All but these.
  assert.equal(Math.round(surface(await engineStep(fine, 'delete', { marks: [{ ...marks[0], rest: true }] }))), 320);
  await assert.rejects(engineStep(moved(fine, [0, 0, 5]), 'delete', { marks }), /does not lie on the body any more/);
});
test('a drawing holds on a car made larger, and says so when there is nothing under it', { skip }, async () => {
  const s = { id: 'd', type: 'delete', enabled: true, params: { marks: [rect(30, 4, 60, 14, { both: true })] } }, big = { positions: car.positions.map((v) => v * 1.5), indices: car.indices };
  const r = await engineStep(big, 'delete', scaleStepsAfter([s] as never, 0, 1.5)[0]!.params);
  for (const p of rims(r).flat()) assert.ok(Math.abs(offRect([p[0], Math.abs(p[1]), 0], 45, 6, 90, 21)) < 0.05);
  await assert.rejects(engineStep(car, 'delete', { marks: [rect(130, 0, 140, 10)] }), /does not lie on the body any more/);
  await assert.rejects(engineStep(car, 'delete', { marks: [{ line: [0, 0], view: [...down] }] }), /area is damaged/);
});
test('through the whole wall it stays one closed body, open where it was drawn', { skip }, async () => {
  const r = await engineStep(car, 'delete', { marks: [rect(30, 4, 60, 14, { both: true })], wall: true }), s = meshStats(r), up = rayCaster(r.positions, r.indices);
  assert.deepEqual([s.openEdges, s.parts], [0, meshStats(car).parts]);
  for (const [x, y] of [[30.2, 4.2], [59.8, 13.8], [45, 9], [45, -9]] as const) assert.equal(up([x, y, 29.99], [0, 0, 1]), Infinity, `open at ${x}, ${y}`);
  for (const [x, y] of [[29.8, 9], [60.2, 9], [45, 3.8], [45, 14.2]] as const) assert.ok(Math.abs(up([x, y, 28.5], [0, 0, 1]) - 0.5) < 0.02, `wall at ${x}, ${y}`);
  await assert.rejects(engineStep(box(60, 30, 30, 2), 'delete', { marks: [rect(10, 10, 20, 20)], wall: true }), /no wall of 5\.0 mm or less behind most of this area/);
});
test('through the whole wall over all of the roof, and round a taped spot', { skip }, async () => {
  // (At the outline of the roof the sides of the body are under it: that is not how thick the wall is.)
  const r = await engineStep(shell, 'delete', { marks: [rect(-5, -30, 105, 30)], wall: true }), look = rayCaster(r.positions, r.indices);
  assert.equal(meshStats(r).openEdges, 0);
  for (const [x, y] of [[50.1, 0.2], [5.2, 15.1], [95.3, -15.2]] as const) assert.ok(look([x, y, 40], [0, 0, -1]) > 35, `open at ${x}, ${y}`);
  // The brush as it is at first, which takes what he does not see as well: it is one opening, not one from each side.
  const [one, two] = await Promise.all([false, true].map((through) => engineStep(shell, 'delete', { marks: [{ at: [45, 0, 30], r: 5, view: [...down], ...(through ? { through } : {}) }], wall: true })));
  assert.equal(two!.indices.length, one!.indices.length), assert.ok(Math.abs(surface(two!) - surface(one!)) < 1e-3);
  const tape = [{ at: [45, 0, 30], r: 4 }], spot = await engineStep(shell, 'delete', { marks: [rect(30, -8, 60, 8)], wall: true }, { tape } as never);
  assert.ok(Math.abs(rayCaster(spot.positions, spot.indices)([45.1, 0.2, 40], [0, 0, -1]) - 10) < 0.01, 'the taped spot stays');
  assert.equal(meshStats(spot).parts, meshStats(shell).parts + 1), assert.match(spot.info.warnings.join(), /hangs loose now/);
});
test('what lies under masking tape stays, cut along the edge of the tape', { skip }, async () => {
  const r = await engineStep(car, 'delete', { marks: [rect(30, -8, 60, 8)] }, { tape: [{ at: [45, 0, 30], r: 4 }] as never });
  assert.ok(Math.abs(surface(car) - surface(r) - (30 * 16 - Math.PI * 16)) < 1);
  // Patched over, the spot hangs on to the rest by a narrow strip, and all is one closed surface.
  const over = await engineStep(car, 'delete', { marks: [rect(30, -8, 60, 8)], patch: 'curve' }, { tape: [{ at: [45, 0, 30], r: 4 }] as never });
  assert.deepEqual([meshStats(over).openEdges, meshStats(over).parts], [0, meshStats(car).parts]), assert.match(over.info.warnings[0], /thin strip/);
  await assert.rejects(engineStep(car, 'delete', { marks: [rect(44, -1, 46, 1)] }, { tape: [{ at: [45, 0, 30], r: 4 }] as never }), /under the masking tape/);
});
test('a patch over what was drawn on something flat is flat: as much surface as before, however the triangles beside it are', { skip }, async () => {
  const turned = (m: Mesh): Mesh => ({ positions: m.positions, indices: m.indices.map((_, i) => m.indices[i % 3 === 1 ? i + 1 : i % 3 === 2 ? i - 1 : i]!) });
  for (const n of [1, 4, 10]) for (const inside of [false, true]) {
    const m = inside ? turned(hollowBox(100, 40, 30, n, 1, 0.5)) : hollowBox(100, 40, 30, n, 1, 0.5);
    for (const mark of [rect(31, 3, 60, 9, { both: true }), rect(30, 0, 60, 10, { both: true }), rect(30, -8, 60, 8)]) {
      const r = await engineStep(m, 'delete', { marks: [mark], patch: 'curve' });
      assert.ok(Math.abs(surface(r) - surface(m)) < 0.5, `${n}, ${inside}: ${surface(r) - surface(m)} mm² more`), assert.equal(meshStats(r).openEdges, meshStats(m).openEdges);
    }
  }
});
test('an open body is taken from the side that faces him, inside out or not, and a single panel too', { skip }, async () => {
  const back = (m: Mesh): Mesh => ({ positions: m.positions, indices: m.indices.map((_, i) => m.indices[i % 3 === 1 ? i + 1 : i % 3 === 2 ? i - 1 : i]!) });
  const block = box(100, 40, 30, 4), keep = (of: (t: Vec3[]) => boolean): Mesh => ({ positions: block.positions, indices: block.indices.filter((_, i) => of(triangle(block, Math.floor(i / 3)))) });
  const noFloor = keep((t) => !t.every((p) => p[2] === 0)), roof = keep((t) => t.every((p) => p[2] === 30));
  for (const m of [noFloor, back(noFloor), roof, moved(roof, [0, 0, -45])]) {
    const r = await engineStep(m, 'delete', { marks: [rect(30, 5, 60, 15)] });
    assert.ok(Math.abs(surface(m) - surface(r) - 300) < 1);
  }
});
test('a patch whose edge runs along the wall of a groove lies as the panel does, not as that wall', { skip }, async () => {
  // A roof with a groove across it, 0.4 deep. The area ends halfway down its near side, on its far side, or at its bottom.
  const thin = [0, 20, 40, 49.85, 49.95, 50.05, 50.15, 60, 80, 100], wide = [0, 10, 20, 30, 40, 45, 48, 49.7, 49.9, 50.1, 50.3, 52, 55, 60, 80, 100];
  for (const [xs, half, end] of [[thin, 0.1, 49.9], [thin, 0.1, 50.1], [wide, 0.2, 50.12]] as const) {
    const P: number[] = [], T: number[] = [];
    for (const x of xs) for (let y = -20; y <= 20; y += 2) P.push(x, y, Math.abs(x - 50) < half ? 29.6 : 30);
    for (let i = 0; i + 1 < xs.length; i++) for (let k = 0; k < 20; k++) { const a = i * 21 + k, b = a + 21; T.push(a, b, b + 1, a, b + 1, a + 1); }
    const r = await engineStep({ positions: Float32Array.from(P), indices: Uint32Array.from(T) }, 'delete', { marks: [rect(30, -8, end, 8)], patch: 'curve' }), look = rayCaster(r.positions, r.indices);
    for (let x = 32; x < 48; x += 1.7) for (const y of [-5.1, 0.2, 5.3]) { const at = 60 - look([x, y, 60], [0, 0, -1]); assert.ok(at > 29.6 && at < 30.15, `${at} at ${x}, ${y}, to ${end}`); }
  }
});
test('Smooth changes nothing outside of the line, and the body stays closed', { skip }, async () => {
  // A roof with grain.
  const m = hollowBox(100, 40, 30, 40, 1, 0.5), P = Float32Array.from(m.positions);
  for (let v = 0; v < P.length; v += 3) if (P[v + 2] === 30 && P[v]! > 1 && P[v]! < 99 && Math.abs(P[v + 1]!) < 19) P[v + 2]! += 0.08 * Math.sin(v * 12.9898);
  const rough = { positions: P, indices: m.indices }, r = await engineStep(rough, 'smooth', { marks: [rect(31.2, -9.3, 62.7, 9.4)], strokes: [], strength: 8, keepEdges: true });
  const at = rayCaster(rough.positions, rough.indices), now = rayCaster(r.positions, r.indices);
  let in1 = 0, out = 0;
  for (let x = 20.3; x < 75; x += 1.1) for (let y = -15.2; y < 15; y += 0.9) { const d = Math.abs(at([x, y, 40], [0, 0, -1]) - now([x, y, 40], [0, 0, -1])); offRect([x, y, 0], 31.2, -9.3, 62.7, 9.4) > 0 ? (out = Math.max(out, d)) : (in1 = Math.max(in1, d)); }
  assert.ok(in1 > 0.03, `inside it moved ${in1}`), assert.ok(out < 1e-4, `outside it moved ${out}`);
  assert.equal(meshStats(r).openEdges, meshStats(rough).openEdges);
});
test('Raise or sink takes what he sees, not the table under the roof', { skip }, async () => {
  const roof: number[] = [];
  for (let f = 0; f < car.indices.length / 3; f++) if (triangle(car, f).every((p) => p[2] === 30)) roof.push(f);
  const mark = rect(40, -6, 60, 6);
  for (const soft of [0, 1]) {
    const r = await engineStep(car, 'raise', { area: trianglesOf(car, roof), marks: [mark], by: 0.8, soft }), look = rayCaster(r.positions, r.indices);
    assert.ok(Math.abs(look([50, 0.1, 40], [0, 0, -1]) - 9.2) < 0.02, 'the roof went up');
    assert.ok(Math.abs(look([50, 0.1, 28], [0, 0, -1]) - 18) < 0.02, 'the table did not');
  }
});

// Three blocks beside each other, one of them with an opening in its top.
const blocks = [0, 20, 40].map((x) => moved(box(10, 10, 10, 3), [x, 0, 0]));
const partsOf = (m: Mesh) => { const x: number[] = []; for (let f = 0; f < m.indices.length / 3; f++) x.push(Math.floor(triangle(m, f)[0][0] / 20)); return x; };
test('parts go by places on them: a change before the step does not break it', { skip }, async () => {
  const m = joinMeshes(blocks) as Mesh, pieces = partPlaces(m, partsOf(m), [2]);
  assert.equal(pieces.length, 1), assert.ok(pieces[0]!.at.length >= 12), assert.equal(pieces[0]!.area, 600);
  const left = await engineStep(m, 'delete', { pieces, label: 'parts', parts: 1 });
  assert.deepEqual([meshStats(left).parts, Math.max(...partsOf(left)), left.info.parts], [2, 1, 1]);
  // The first block is gone, the third has a hole in it, and all are half as large again: still the same part.
  const less = await engineStep(joinMeshes(blocks.slice(1)) as Mesh, 'delete', { marks: [rect(42, 2, 45, 5)] }), big = { positions: less.positions.map((v) => v * 1.5), indices: less.indices };
  const p = scaleStepsAfter([{ id: 'p', type: 'delete', enabled: true, params: { pieces, label: 'parts', parts: 1 } }] as never, 0, 1.5)[0]!.params;
  assert.equal(Math.max(...(await engineStep(big, 'delete', p)).positions.filter((_, i) => i % 3 === 0)), 45);
  // Joined to a large one it is no part any more; and what is gone is said.
  await assert.rejects(engineStep(joinMeshes([moved(box(60, 10, 10, 12), [0, 0, 0])]) as Mesh, 'delete', { pieces }), /part of something larger now/);
  await assert.rejects(engineStep(blocks[0]!, 'delete', { pieces }), /not there any more/);
  const some = await engineStep(m, 'delete', { pieces: [...pieces, { at: [90, 0, 0], area: 5 }] });
  assert.equal(some.info.parts, 1), assert.match(some.info.warnings[0], /One part is not there any more/);
});
const openings = (m: Mesh) => boundaryLoops(m.indices, pairEdges(m.indices, m.positions.length / 3, m.positions).twins).map((l, id) => ({ id, edges: l.length, small: false, points: Float32Array.from(l.flatMap((v) => [...m.positions.subarray(v * 3, v * 3 + 3)])), length: l.reduce((s, v, i) => s + Math.hypot(...[0, 1, 2].map((k) => m.positions[v * 3 + k]! - m.positions[l[(i + 1) % l.length]! * 3 + k]!)), 0) }));
test('openings go by places on their edges: one more or one less before the step does not break it', { skip }, async () => {
  const m = joinMeshes(blocks) as Mesh, holed = await engineStep(m, 'delete', { marks: [rect(2, 2, 8, 8), rect(22, 2, 27, 8), rect(43, 3, 46, 6)] }), list = openings(holed);
  assert.equal(list.length, 3);
  const third = list.find((o) => o.points[0]! > 40)!, step = { openings: openingPlaces(list, [third.id]), mode: 'flat', density: 'match' };
  const one = openings(await engineStep(holed, 'fill', step));
  assert.deepEqual([one.length, one.some((o) => o.points[0]! > 40)], [2, false]);
  // Another opening is closed before it, and one more comes: the same one is found.
  const other = await engineStep(m, 'delete', { marks: [rect(22, 2, 27, 8), rect(43, 3, 46, 6), rect(4, 4, 5, 5), rect(23, -1, 26, 1)] }), after1 = openings(await engineStep(other, 'fill', step));
  assert.deepEqual([after1.length, after1.some((o) => o.points[0]! > 40)], [openings(other).length - 1, false]);
  await assert.rejects(engineStep(m, 'fill', step), /not there any more/);
});
