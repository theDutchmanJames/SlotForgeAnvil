'use strict';
// Raise or sink: what a project keeps of it, and that nothing of it is done without the engine.
// (What the engine makes of it: adds-core.test.cts, and the raise rows of engine-core.test.cts.)
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { replay }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');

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
