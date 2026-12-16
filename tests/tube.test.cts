'use strict';
const { before, test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { applyTube, checkTube, tubeField, tubeMeshes, tubePath }: typeof import('../src/geometry/tube.ts') = require('../src/geometry/tube.ts');
const { setSolidLibrary }: typeof import('../src/geometry/shellwall.ts') = require('../src/geometry/shellwall.ts');
const { boundaryLoops, pairEdges }: typeof import('../src/geometry/topology.ts') = require('../src/geometry/topology.ts');
const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
import type { Mesh } from '../src/geometry/types.ts';

before(async () => {
  const Module = (await import('manifold-3d')).default;
  const wasm = await Module();
  wasm.setup();
  setSolidLibrary(wasm);
});

const volume = (m: Mesh) => {
  const P = m.positions, T = m.indices;
  let v = 0;
  for (let f = 0; f < T.length; f += 3) {
    const a = T[f] * 3, b = T[f + 1] * 3, c = T[f + 2] * 3;
    v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  return v;
};
const loops = (m: Mesh) => boundaryLoops(m.indices, pairEdges(m.indices, m.positions.length / 3, m.positions).twins).length;
// A straight tube 40 long, 4 across, from the side at 30 up, across at 0.
const straight = { view: 'side' as const, points: [[30, 30], [70, 30]], depth: 0, diameter: 4, mode: 'add' as const };

test('a tube is closed, faces outwards and is the size asked for', () => {
  const area = 0.5 * 24 * 4 * Math.sin((2 * Math.PI) / 24); // the 24-sided round
  const [flat] = tubeMeshes(straight);
  assert.equal(loops(flat), 0);
  assert.ok(Math.abs(volume(flat) - area * 40) < 0.5, `flat ends: ${volume(flat)}`);
  const [round] = tubeMeshes({ ...straight, round: true });
  assert.ok(volume(round) > volume(flat) + 25, 'round ends add a dome at each end');
  assert.equal(loops(round), 0);
});

test('a smooth tube passes through its points, from whichever view it is drawn', () => {
  const path = tubePath({ view: 'front', points: [[-15, 30], [-12, 40], [12, 40], [15, 30]], depth: 50, diameter: 2, mode: 'add', smooth: true });
  for (const want of [[50, -15, 30], [50, -12, 40], [50, 12, 40], [50, 15, 30]])
    assert.ok(path.some((p) => Math.hypot(p[0] - want[0], p[1] - want[1], p[2] - want[2]) < 1e-6), `through ${want}`);
  assert.ok(path.every((p) => p[0] === 50), 'at the depth set');
});

test('the tube field: inside the round, nothing past a flat end, a dome past a round one', () => {
  const f = tubeField(straight);
  assert.ok(f([50, 0, 30]) > 1.9 && f([50, 0, 33]) < 0);
  assert.ok(f([29, 0, 30]) < 0, 'flat end');
  assert.ok(tubeField({ ...straight, round: true })([29, 0, 30]) > 0, 'round end');
  assert.ok(tubeField({ ...straight, depth: 10, pair: true })([50, -10, 30]) > 0, 'its pair');
});

test('a roll hoop on a solid body is joined to it', () => {
  const b = box(100, 40, 30, 10);
  for (let i = 1; i < b.positions.length; i += 3) b.positions[i] -= 20;
  const r = applyTube(b, { view: 'front', points: [[-15, 29], [-15, 40], [15, 40], [15, 29]], depth: 50, diameter: 2, mode: 'add' });
  assert.equal(r.info.how, 'solid');
  assert.equal(loops(r), 0);
  assert.ok(volume(r) > volume(b) + 50);
});

test('an added tube that does not meet an open body is flagged: it would print loose', () => {
  const s = shell();
  const keep: number[] = [];
  for (let f = 0; f < s.indices.length; f += 3) {
    const zs = [0, 1, 2].map((k) => s.positions[s.indices[f + k] * 3 + 2]);
    if (!zs.every((z) => z < 0.6)) keep.push(s.indices[f], s.indices[f + 1], s.indices[f + 2]);
  }
  const open = { positions: s.positions, indices: Uint32Array.from(keep) };
  assert.equal(applyTube(open, straight).info.warnings, undefined, 'through the roof: it meets it');
  const away = applyTube(open, { ...straight, points: [[30, 45], [70, 45]] });
  assert.match(away.info.warnings?.[0] ?? '', /does not reach the body/);
});

test('a channel cut along an open body opens the wall with walled sides', () => {
  const s = shell();
  const keep: number[] = [];
  for (let f = 0; f < s.indices.length; f += 3) {
    const zs = [0, 1, 2].map((k) => s.positions[s.indices[f + k] * 3 + 2]);
    if (!zs.every((z) => z < 0.6)) keep.push(s.indices[f], s.indices[f + 1], s.indices[f + 2]);
  }
  const open = { positions: s.positions, indices: Uint32Array.from(keep) };
  const r = applyTube(open, { ...straight, mode: 'cut', round: true });
  assert.equal(r.info.how, 'opening');
  assert.ok(r.info.pocket);
  assert.equal(loops(r), loops(open), 'no new open edges');
  assert.throws(() => applyTube(open, { ...straight, mode: 'cut', points: [[30, 60], [70, 60]] }), /does not reach/);
});

test('tubes refuse damaged settings', () => {
  assert.throws(() => checkTube({ ...straight, points: [[0, 0]] }), /at least 2/);
  assert.throws(() => checkTube({ ...straight, diameter: 0 }), /diameter/);
  assert.throws(() => checkTube({ ...straight, depth: Number.NaN }), /lies/);
  assert.throws(() => checkTube({ ...straight, view: 'under' as 'side' }), /view/);
});

test('a project with a tube saves as version 10', () => {
  assert.equal(fileVersion({ steps: [{ id: 'a', type: 'tube', enabled: true, params: {} }] } as never), 10);
});
