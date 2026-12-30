'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { sizeWarnings }: typeof import('../src/geometry/printsize.ts') = require('../src/geometry/printsize.ts');
const { STAMP_DEFAULTS }: typeof import('../src/geometry/stamps.ts') = require('../src/geometry/stamps.ts');

const fdm = { process: 'fdm', nozzle: 0.4 };
const resin = { process: 'resin', nozzle: 0.4 };
const tube = (diameter: number, mode: 'add' | 'cut' = 'add') => ({ view: 'side', points: [[0, 0], [10, 0]], depth: 0, diameter, mode });
const stamp = (kind: keyof typeof STAMP_DEFAULTS, extra: object = {}) => ({ kind, at: [0, 0, 0], normal: [0, 0, 1], ...STAMP_DEFAULTS[kind], ...extra });

test('a tube thinner than two nozzle lines (FDM) or 0.6 mm (resin) is flagged', () => {
  assert.equal(sizeWarnings('tube', tube(1), fdm).length, 0);
  assert.match(sizeWarnings('tube', tube(0.5), fdm)[0]!, /0\.5 mm across: under 0\.8 mm .*0\.4 mm nozzle/);
  assert.equal(sizeWarnings('tube', tube(0.6), resin).length, 0);
  assert.match(sizeWarnings('tube', tube(0.4), resin)[0]!, /in resin/);
  // A channel only has to be wider than one line.
  assert.equal(sizeWarnings('tube', tube(0.5, 'cut'), fdm).length, 0);
  assert.match(sizeWarnings('tube', tube(0.3, 'cut'), fdm)[0]!, /channel .* closes up/);
});

test('a warning is in the units the user works in; a nozzle is sold in mm', () => {
  const inch = (v: number) => `${(v / 25.4).toFixed(3)} in`;
  assert.match(sizeWarnings('tube', tube(0.5), fdm, inch)[0]!, /0\.020 in across: under 0\.031 in .*0\.4 mm nozzle/);
});

test('stamps: slots, rivets, gaps and depth below what the printer shows', () => {
  // The defaults print in resin.
  for (const k of Object.keys(STAMP_DEFAULTS) as (keyof typeof STAMP_DEFAULTS)[]) assert.deepEqual(sizeWarnings('stamp', stamp(k), resin), [], k);
  assert.match(sizeWarnings('stamp', stamp('louvres', { height: 0.3 }), fdm).join(), /louvres are 0\.3 mm wide: under 0\.4 mm they will not print/);
  assert.match(sizeWarnings('stamp', stamp('rivets', { size: 0.25 }), resin).join(), /rivets are 0\.25 mm across/);
  assert.match(sizeWarnings('stamp', stamp('grille', { gap: 0.2 }), fdm).join(), /gaps between the grille slots are 0\.2 mm/);
  // One rivet has no gap to fill in.
  assert.ok(!sizeWarnings('stamp', stamp('rivets', { count: 1, gap: 0 }), fdm).join().includes('gaps'));
  assert.match(sizeWarnings('stamp', stamp('filler'), fdm).join(), /groove round the filler cap/);
  assert.match(sizeWarnings('stamp', stamp('duct', { depth: 0.1 }), fdm).join(), /duct goes in only 0\.1 mm: .* it hardly shows/);
});

test('shapes and rounds', () => {
  assert.equal(sizeWarnings('addshape', { kind: 'box', mode: 'add', at: [0, 0, 0], size: [5, 5, 1] }, fdm).length, 0);
  assert.match(sizeWarnings('addshape', { kind: 'box', mode: 'add', at: [0, 0, 0], size: [5, 0.5, 1] }, { process: 'fdm', nozzle: 0.6 })[0]!, /0\.5 mm at its thinnest/);
  assert.equal(sizeWarnings('round', { strokes: [], size: 0.3 }, fdm).length, 0);
  assert.match(sizeWarnings('round', { strokes: [], size: 0.1 }, fdm)[0]!, /0\.1 mm round is smaller than the printer shows/);
  assert.equal(sizeWarnings('round', { strokes: [], size: 0.1 }, resin).length, 0);
  // Other steps are not checked.
  assert.deepEqual(sizeWarnings('hollow', {}, fdm), []);
});
