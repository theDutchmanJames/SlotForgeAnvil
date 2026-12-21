'use strict';
// Smooth scan: grain out, ragged edges straight, creases sharp, nothing
// moved further than allowed, nothing folded.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { checkScanSmooth }: typeof import('../src/geometry/denoise.ts') = require('../src/geometry/denoise.ts');




test('a strength or distance out of range is refused', () => {
  assert.throws(() => checkScanSmooth({ strength: 0, tolerance: 0.1 }), /strength/);
  assert.throws(() => checkScanSmooth({ strength: 4, tolerance: 0 }), /surface may move/);
  assert.throws(() => checkScanSmooth({ strength: 4, tolerance: 0.1, rim: -1 }), /rims may move/);
});


test('a project with Smooth scan needs the newer project format', async () => {
  const { encodeProjectFile, newProject } = await import('../src/project.ts');
  const p = newProject('body.stl', new ArrayBuffer(0), { front: '-x', up: '+z' });
  assert.equal(JSON.parse(encodeProjectFile(p)).version, 1);
  p.steps.push({ id: 'sm', type: 'scansmooth', enabled: true, params: { strength: 4, tolerance: 0.1, rim: 0.4, edges: true } });
  assert.equal(JSON.parse(encodeProjectFile(p)).version, 4);
});
