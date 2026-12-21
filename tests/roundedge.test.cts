'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { checkRound }: typeof import('../src/geometry/roundedge.ts') = require('../src/geometry/roundedge.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
import type { Vec3 } from '../src/geometry/types.ts';

// A 20 mm cube; brushed along its top front edge (y 0, z 20).
const along = (): { at: Vec3; radius: number }[] => [2, 6, 10, 14, 18].map((x) => ({ at: [x, 0, 20], radius: 3 }));




test('rounds refuse damaged settings', () => {
  assert.throws(() => checkRound({ strokes: [], size: 1 }), /Brush along/);
  assert.throws(() => checkRound({ strokes: along(), size: 0 }), /size/);
  assert.throws(() => checkRound({ strokes: [{ at: [0, 0] as unknown as Vec3, radius: 1 }], size: 1 }), /damaged/);
  assert.throws(() => checkRound({ strokes: along(), size: 1, angle: 1 }), /angle/);
});

test('a project with a round saves as version 10', () => {
  assert.equal(fileVersion({ steps: [{ id: 'a', type: 'round', enabled: true, params: {} }] } as never), 10);
});
