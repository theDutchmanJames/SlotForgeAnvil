'use strict';
// What a project keeps of an area the user picked, and of parts and openings: places on the car, never numbers.
// (What the engine makes of it: drawnarea-core.test.cts.)
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { DrawnArea, hiddenAlong, openingPlaces, partPlaces, scaledMarks, trianglesOf, turnedMarks }: typeof import('../src/geometry/drawnarea.ts') = require('../src/geometry/drawnarea.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { scaleStepsAfter }: typeof import('../src/variants.ts') = require('../src/variants.ts');
const { turnCar }: typeof import('../src/geometry/turncar.ts') = require('../src/geometry/turncar.ts');

// A strip of ten triangles, 1 mm wide.
const strip = { positions: Float32Array.from(Array.from({ length: 12 }, (_, i) => [Math.floor(i / 2), i % 2, 0]).flat()), indices: Uint32Array.from(Array.from({ length: 10 }, (_, i) => (i % 2 ? [i, i + 1, i + 2] : [i, i + 2, i + 1])).flat()) };
const down = [0, 0, -1], dab = (x: number) => ({ at: [x, 0, 0], r: 2, view: down }), lasso = { line: [0, 0, 9, 4, 0, 9, 4, 4, 9], view: down };
const red = (...on: number[]) => Uint8Array.from({ length: 10 }, (_, f) => (on.includes(f) ? 1 : 0));

test('what was drawn and what was picked by its triangles are kept in the order it was done', () => {
  const d = new DrawnArea();
  d.add('replace', lasso, 0, 2), d.add('add', null, 2, 3, null, [4]), d.add('remove', { ...dab(1), off: true }, 3, 2, {});
  assert.deepEqual(d.all(2, red(0, 4), strip), [lasso, { area: trianglesOf(strip, [4]) }, { ...dab(1), off: true }]);
  assert.equal(d.marks(2), null, 'Raise or sink goes by the triangles then');
  assert.deepEqual(trianglesOf(strip, [0]), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  // Changed some other way (Invert): what is red now, or when that is most of the car all but the rest.
  assert.deepEqual(d.all(3, red(0, 4, 5), strip), [{ area: trianglesOf(strip, [0, 4, 5]) }]);
  assert.deepEqual(d.all(8, red(0, 1, 2, 3, 4, 5, 6, 7), strip), [{ area: trianglesOf(strip, [8, 9]), rest: true }]);
  // One panel first, and Shrink.
  d.add('replace', null, 3, 4, null, [1, 2, 3, 4]), d.add('remove', null, 4, 2, null, [1, 4]);
  assert.deepEqual(d.all(2, red(2, 3), strip).map((m) => [m.area!.length / 9, !!m.off]), [[4, false], [2, true]]);
});
test('after Grow and Shrink it is the red triangles alone: the line that was drawn before would leave tips of some of them', () => {
  const d = new DrawnArea();
  d.add('replace', lasso, 0, 2), d.add('add', null, 2, 4, null, [2, 3]), d.only(red(0, 1, 2, 3), 4);
  assert.deepEqual(d.all(4, red(0, 1, 2, 3), strip), [{ area: trianglesOf(strip, [0, 1, 2, 3]) }]);
  // What is drawn after it counts as drawn again.
  d.add('remove', { ...dab(1), off: true }, 4, 3, {});
  assert.deepEqual(d.all(3, red(0, 2, 3), strip), [{ area: trianglesOf(strip, [0, 1, 2, 3]) }, { ...dab(1), off: true }]);
  d.only(red(), 0), assert.equal(d.marks(0), null);
});
test('several places of one stroke come in at once; Raise takes nothing that he did not see', () => {
  const d = new DrawnArea(), stroke = {};
  d.add('add', { at: [0, 0, 0], r: 2, view: down }, 0, 1, stroke), d.add('add', { at: [1, 0, 0, 1.05, 0, 0, 2, 0, 0], r: 2, view: down }, 1, 4, stroke);
  assert.deepEqual(d.marks(4), [{ at: [0, 0, 0, 1, 0, 0, 2, 0, 0], r: 2, view: down }]);
  for (const more of [{ through: true }, { inside: true }, { clip: [1, 0, 0, 5] }]) {
    const e = new DrawnArea();
    e.add('replace', { ...lasso, ...more }, 0, 3);
    assert.equal(e.marks(3), null), assert.deepEqual(e.all(3, red(0, 1, 2), strip), [{ ...lasso, ...more }]);
  }
});
test('a small hidden bit goes along with what is seen round it, a large one and a loose one do not', () => {
  assert.deepEqual(hiddenAlong(strip, [0, 1, 2, 3, 6, 7, 8, 9], [4, 5]), [4, 5]);
  assert.deepEqual(hiddenAlong(strip, [0, 1], [8, 9]), [], 'it hangs on to nothing he saw');
  const big = { positions: strip.positions.map((v) => v * 4), indices: strip.indices };
  assert.deepEqual(hiddenAlong(big, [0, 1], [2, 3, 4, 5, 6, 7, 8, 9]), [], 'four times as much as he saw');
});
test('places grow and turn with the car: areas, parts and openings', () => {
  const step = (type: string, params: object) => ({ id: 'a', type, enabled: true, params });
  const area = { marks: [{ ...lasso, clip: [1, 0, 0, 3], both: true }, { area: [0, 0, 0, 1, 0, 0, 0, 1, 0] }] };
  for (const type of ['delete', 'smooth', 'panellines']) assert.deepEqual((scaleStepsAfter([step(type, area)] as never, 0, 2)[0]!.params.marks as object[]), [{ line: [0, 0, 18, 8, 0, 18, 8, 8, 18], view: down, clip: [1, 0, 0, 6], both: true }, { area: [0, 0, 0, 2, 0, 0, 0, 2, 0] }], type);
  assert.deepEqual(scaleStepsAfter([step('delete', { pieces: [{ at: [1, 2, 3], area: 5 }] }), step('fill', { openings: [{ at: [1, 2, 3], length: 5 }] })] as never, 0, 2).map((s) => s.params), [{ pieces: [{ at: [2, 4, 6], area: 20 }] }, { openings: [{ at: [2, 4, 6], length: 10 }] }]);
  // How thick a wall the Eraser goes through grows along too, and never shrinks: a wall that Hollow made keeps its size.
  assert.deepEqual([2, 0.5].map((f) => scaleStepsAfter([step('delete', { marks: [], wall: true, wallMax: 4 })] as never, 0, f)[0]!.params.wallMax), [8, 4]);
  const file = () => ({ min: [-50, -20, 0], max: [50, 20, 30] }) as never, orient = (turn: number) => ({ id: 'o', type: 'orient', enabled: true, params: { front: '-x', up: '+z', turn } });
  const went = turnCar(file, [orient(0), step('delete', { pieces: [{ at: [10, 5, 3], area: 5 }] }), step('fill', { openings: [{ at: [10, 5, 3], length: 5 }] })] as never, [orient(180), step('delete', { pieces: [{ at: [10, 5, 3], area: 5 }] }), step('fill', { openings: [{ at: [10, 5, 3], length: 5 }] })] as never, false).steps;
  for (const k of ['pieces', 'openings'] as const) assert.deepEqual((went[k === 'pieces' ? 1 : 2]!.params[k] as { at: number[] }[])[0]!.at.map(Math.round), [-10, -5, 3]);
  // The plane of a cut view goes along: what lay on it lies on it.
  const m = [[0, -1, 0], [1, 0, 0], [0, 0, 1]] as never, [k] = turnedMarks([{ ...lasso, clip: [1, 0, 0, -4] }], (p) => [-p[1]! + 5, p[0]! + 1, p[2]!], m, true)!;
  assert.deepEqual(k!.clip!.map((v) => v || 0), [0, 1, 0, -5]);
  // Old steps by number stay as they are, and damaged ones break nothing.
  for (const p of [{ faces: [0, 5], facesOf: 9 }, { marks: 'x' }, { pieces: 5 }, { openings: [null] }, { loops: [1], count: 2 }]) assert.deepEqual([scaleStepsAfter([step('delete', p)] as never, 0, 2)[0]!.params, turnCar(file, [orient(0), step('fill', p)] as never, [orient(180), step('fill', p)] as never, false).steps[1]!.params], [p, p], JSON.stringify(p));
  assert.equal(scaledMarks([{ area: [1, 2] }], 2), undefined);
});
test('a part is named by places all over it, an opening by places round its edge', () => {
  const [p] = partPlaces(strip, Array.from({ length: 10 }, (_, f) => (f < 6 ? 7 : 1)), [7], 3);
  assert.equal(p!.area, 3), assert.equal(p!.at.length, 9);
  const xs = [0, 3, 6].map((i) => p!.at[i]!);
  assert.ok(Math.max(...xs) < 3 && Math.max(...xs) - Math.min(...xs) > 1.9, `${xs}`);
  const o = (id: number) => ({ id, edges: 4, length: 4, small: true, points: Float32Array.from([0, 0, id, 1, 0, id, 1, 1, id, 0, 1, id]) });
  assert.deepEqual(openingPlaces([o(0), o(3)], [3], 2), [{ at: [0.5, 0, 3, 0.5, 1, 3], length: 4 }]);
});
test('a project with places instead of numbers says that an older Anvil cannot read it', () => {
  const v = (type: string, params: object) => fileVersion({ steps: [{ id: 'a', type, enabled: true, params }] } as never);
  assert.deepEqual([v('delete', { marks: [] }), v('delete', { pieces: [] }), v('fill', { openings: [], density: 'match' }), v('smooth', { marks: [] }), v('panellines', { marks: [], profile: 'v' })], [15, 15, 15, 15, 15]);
  assert.deepEqual([v('delete', { faces: [0, 1] }), v('fill', { loops: [0], density: 'match' }), v('raise', { area: [], marks: [], by: 1 })], [1, 11, 10]);
});
