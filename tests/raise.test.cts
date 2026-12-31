'use strict';
// Raise or sink: what a project keeps of it, and that nothing of it is done without the engine.
// (What the engine makes of it: adds-core.test.cts, and the raise rows of engine-core.test.cts.)
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { DrawnArea, turnedMarks }: typeof import('../src/geometry/drawnarea.ts') = require('../src/geometry/drawnarea.ts');
const { turnCar }: typeof import('../src/geometry/turncar.ts') = require('../src/geometry/turncar.ts');
const { scaleStepsAfter }: typeof import('../src/variants.ts') = require('../src/variants.ts');

test('without the engine a raise says so, and leaves the body as it was', () => {
  const body = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]), indices: new Uint32Array([0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3]) };
  const r = replay(body, [{ id: 'a', type: 'raise', enabled: true, params: { area: [0, 0, 0, 1, 0, 0, 0, 1, 0], by: 1, soft: 2 } }] as never);
  assert.match(r.results[0]!.error ?? '', /Raise or sink needs Anvil's engine/);
  assert.deepEqual([...r.mesh.positions], [...body.positions]);
});

test('a project with Raise or the new hammer heads is written as version 10', () => {
  const step = (type: string, params: object) => ({ id: 'a', type, enabled: true, params });
  assert.equal(fileVersion({ steps: [step('raise', { faces: [], by: 1 })] } as never), 10);
  assert.equal(fileVersion({ steps: [step('hammer', { blows: [{ kind: 'flatten' }] })] } as never), 10);
  assert.equal(fileVersion({ steps: [step('hammer', { blows: [{ kind: 'out' }] })] } as never), 1);
});

const down = [0, 0, -1];
const dab = (x: number) => ({ at: [x, 0, 0], r: 2, view: down });
const lasso = { line: [0, 0, 9, 4, 0, 9, 4, 4, 9], view: down };
test('what was drawn is kept with the area: one stroke of the brush is one mark, and a lasso another', () => {
  const d = new DrawnArea(), first = {}, second = {};
  assert.equal(d.marks(0), null, 'nothing yet');
  // (the first places of a stroke can meet no triangle by its middle: they count all the same)
  d.add('add', dab(0), 0, 0, first), d.add('add', dab(0.1), 0, 0, first), d.add('add', dab(1.5), 0, 6, first);
  assert.deepEqual(d.marks(6), [{ at: [0, 0, 0, 1.5, 0, 0], r: 2, view: down }], 'a place that is all but the same is left out');
  d.add('remove', { ...dab(8), off: true }, 6, 5, second), d.add('add', lasso, 5, 9);
  assert.deepEqual(d.marks(9)!.map((m) => [m.at?.length ?? 0, m.line?.length ?? 0, !!m.off]), [[6, 0, false], [3, 0, true], [0, 9, false]]);
  d.add('replace', lasso, 9, 3);
  assert.equal(d.marks(3)!.length, 1, 'a lasso without Shift begins again');
});
test('marks are not kept when the area is more, or less, than what was drawn', () => {
  const d = new DrawnArea();
  d.add('add', dab(0), 0, 6, {});
  assert.equal(d.marks(7), null, 'the red triangles were changed by something else');
  d.add('add', null, 6, 9); // Grow, or One panel
  assert.equal(d.marks(9), null);
  d.add('add', dab(1), 9, 12, {});
  assert.equal(d.marks(12), null, 'and more of the brush does not make it whole again');
  d.add('add', dab(1), 0, 4, {}); // (Clear, and a new stroke)
  assert.equal(d.marks(4)!.length, 1);
  d.add('add', dab(3), 5, 8, {});
  assert.equal(d.marks(8), null, 'something changed them in between');
});
test('damaged marks stop nothing: they go, and the triangles count', () => {
  const file = () => ({ min: [-50, -20, 0], max: [50, 20, 30] }) as never, orient = (turn: number) => ({ id: 'o', type: 'orient', enabled: true, params: { front: '-x', up: '+z', turn } });
  for (const marks of ['x', 5, {}, [null], [{ at: [0, 0, 0], r: 2 }], [{ at: [0, 0, 0], view: down }], [{ at: [0, 0], r: 2, view: down }], [{ line: [0, 0, 0], view: down }], [{ line: 'x', view: down }], [{ ...dab(3), eye: [1] }]]) {
    const r = { id: 'r', type: 'raise', enabled: true, params: { area: [1, 0, 0, 0, 1, 0, 0, 0, 1], by: 1, soft: 2, marks } };
    for (const s of [turnCar(file, [orient(0), r] as never, [orient(180), r] as never, false).steps[1]!, scaleStepsAfter([r] as never, 0, 2)[0]!]) assert.deepEqual([s.params.marks, (s.params.area as number[]).length], [undefined, 9], JSON.stringify(marks));
  }
});

test('marks grow with the car and turn with it', () => {
  const step = { id: 'a', type: 'raise', enabled: true, params: { area: [1, 0, 0, 0, 1, 0, 0, 0, 1], by: 1, soft: 2, marks: [{ ...dab(3), both: true }, { ...lasso, eye: [0, 0, 50] }] } };
  const big = scaleStepsAfter([step] as never, 0, 2)[0]!.params as unknown as { marks: { at?: number[]; r?: number; line?: number[]; eye?: number[]; view: number[] }[] };
  assert.deepEqual(big.marks.map((m) => [m.at, m.r, m.line, m.eye, m.view]), [[[6, 0, 0], 4, undefined, undefined, down], [undefined, undefined, [0, 0, 18, 8, 0, 18, 8, 8, 18], [0, 0, 100], down]]);
  // A quarter turn about the height, and 5 mm on.
  const m = [[0, -1, 0], [1, 0, 0], [0, 0, 1]] as never, place = (p: readonly number[]) => [-p[1]! + 5, p[0]!, p[2]!];
  assert.deepEqual(turnedMarks([dab(3)], place, m, false), [{ at: [5, 3, 0], r: 2, view: [0, 0, -1] }]);
  assert.deepEqual(turnedMarks([{ ...dab(3), view: [1, 0, 0] }], place, m, true)![0]!.view, [0, 1, 0]);
  const two = turnedMarks([{ at: [3, 2, 0], r: 2, view: [0, 1, 0], both: true }], place, m, false)!;
  assert.deepEqual(two.map((k) => [k.at, k.view!.map((x) => x || 0), k.both]), [[[3, 3, 0], [-1, 0, 0], undefined], [[7, 3, 0], [1, 0, 0], undefined]], 'left and right are no pair any more: one mark on each side');
});
