'use strict';
import type { Mesh } from '../src/geometry/types.ts';
import type { Step, Chassis } from '../src/project.ts';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { bounds }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { wallThickness }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { variantChassis, variantFactor, variantSteps }: typeof import('../src/variants.ts') = require('../src/variants.ts');
const { box }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());

// A 60 × 30 × 20 block, as imported.
const source = () => {
  const b = box(60, 30, 20, 12);
  for (let i = 1; i < b.positions.length; i += 3) b.positions[i] -= 15;
  return b;
};
const type = { id: 'screw', name: 'M2', kind: 'screw', outer: 4, hole: 1.6, depth: 6, fillet: 1.2 };
const steps: Step[] = [
  { id: 'o', type: 'orient', enabled: true, params: { front: '-x', up: '+z', turn: 0 } },
  { id: 'f', type: 'floor', enabled: true, params: { mode: 'cut', at: 2 } },
  { id: 'h', type: 'hollow', enabled: true, params: { wall: 1 } },
  { id: 'p', type: 'posts', enabled: true, params: { posts: [{ x: 0, y: 0 }], type, base: 3, length: 0 } },
];
const median = (a: ArrayLike<number>) => {
  const s = Array.from(a).filter(Number.isFinite).sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

test('variant factor: 1:32 to 1:24 is 32 / 24; the same scale is 1', () => {
  assert.equal(variantFactor({ from: 32, to: 24 }), 32 / 24);
  assert.equal(variantFactor({ from: 32, to: 32 }), 1);
  assert.equal(variantFactor({}), 1);
});

test('variant: leaving a step out', () => {
  const v = variantSteps(steps, { off: ['p'] });
  assert.deepEqual(v.map((s) => s.id), ['o', 'f', 'h']);
});

test('variant of a Master Hollow: its own edge height moves with the body, its measurements stay', () => {
  const v = variantSteps([steps[0], { id: 'm', type: 'hollow', enabled: true, params: { method: 'master', wall: 1, roof: 0.9, edgeAt: 3 } }], { id: 'big', from: 32, to: 24 });
  assert.deepEqual([v[2].params.edgeAt, v[2].params.wall, v[2].params.roof], [4, 1, 0.9]);
  const found = variantSteps([steps[0], { id: 'm', type: 'hollow', enabled: true, params: { method: 'master', wall: 1, edgeAt: null } }], { id: 'big', from: 32, to: 24 });
  assert.equal(found[2].params.edgeAt, null);
});

test('variant at another scale: the body grows, the wall and the posts stay their real size', { skip: (!built && 'engine not built') }, async () => {
  const plain = (await replayEngine(source(), steps)).mesh;
  const v = variantSteps(steps, { id: 'big', from: 32, to: 24 });
  assert.equal(v[1].type, 'scale');
  assert.equal(v[2].params.at, 2 * (32 / 24), 'the floor line moves with the body');
  const big = (await replayEngine(source(), v)).mesh;
  const f = 32 / 24;
  const a = bounds(plain.positions).size, b = bounds(big.positions).size;
  assert.ok(Math.abs(b[0] - a[0] * f) < 1e-3 && Math.abs(b[1] - a[1] * f) < 1e-3, `size ${a} → ${b}`);
  // The wall: the same real size in both (measured all round, the typical value; the
  // engine's wall on this box measures a little over the 1 mm asked, the same in both).
  const w1 = median(wallThickness(plain)), w2 = median(wallThickness(big));
  assert.ok(Math.abs(w1 - w2) < 0.02 && Math.abs(w1 - 1) < 0.3, `wall ${w1} and ${w2}`);
  // The post: 4 mm round in both (its piece: the corners near its spot, low down).
  const postWidth = (m: Mesh, x: number) => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < m.positions.length; i += 3) {
      const [px, py, pz] = [m.positions[i], m.positions[i + 1], m.positions[i + 2]];
      if (Math.abs(px - x) < 5 && Math.abs(py) < 5 && pz < 8) (lo = Math.min(lo, py)), (hi = Math.max(hi, py));
    }
    return hi - lo;
  };
  assert.ok(Math.abs(postWidth(plain, 0) - 4) < 0.05, `post ${postWidth(plain, 0)}`);
  assert.ok(Math.abs(postWidth(big, 0) - 4) < 0.05, `post ${postWidth(big, 0)}`);
});

test('variant chassis: grown with the body', () => {
  const c = { frontX: 10, wheelbase: 40, clearance: 1, deck: 3, guideAhead: 8, front: { diameter: 16, width: 8, inOut: 12 }, rear: { diameter: 16, width: 8, inOut: 12 } } as Chassis; // only what variantChassis reads
  const g = variantChassis(c, 1.5);
  assert.equal(g.wheelbase, 60);
  assert.equal(g.front.diameter, 24);
  assert.equal(variantChassis(c, 1), c);
});

test('variant at another scale: what a step says about places on the car grows along, real sizes stay', () => {
  const made: [string, object, object][] = [
    ['chop', { belt: 10, top: 20, front: -30, rear: 40, rake: 3, pivot: 5, lean: 0.2 }, { belt: 20, top: 40, front: -60, rear: 80, rake: 6, pivot: 10, lean: 0.2 }],
    ['tape', { spots: [{ at: [1, 2, 3], r: 4 }] }, { spots: [{ at: [2, 4, 6], r: 8 }] }],
    ['linecut', { points: [[1, 2, 3]], width: 0.4 }, { points: [[2, 4, 6]], width: 0.4 }],
    ['floor', { mode: 'cut', at: 2, atRear: 3, openTo: 4 }, { at: 4, atRear: 6, openTo: 8 }],
  ];
  for (const [type, was, want] of made) {
    const p = variantSteps([steps[0], { id: 'x', type, enabled: true, params: was } as unknown as Step], { id: 'big', from: 24, to: 12 })[2].params as Record<string, unknown>;
    for (const [k, v] of Object.entries(want)) assert.deepEqual(p[k], v, `${type} ${k}`);
  }
});
