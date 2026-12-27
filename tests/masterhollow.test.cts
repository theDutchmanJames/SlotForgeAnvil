'use strict';
// The Master Hollow on the page's side: its settings, what goes to the engine, and saved measurements.
const { before, test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const initSqlJs: typeof import('sql.js') = require('sql.js');
const { isTicked, masterChoices, masterOpened, masterParams, masterSize, masterWeight, readMeasures, sameMeasures, setMasterSize, tickOpening }: typeof import('../src/geometry/masterhollow.ts') = require('../src/geometry/masterhollow.ts');
const { deleteHollowSet, listHollowSets, openLibrary, saveHollowSet }: typeof import('../src/library-db.ts') = require('../src/library-db.ts');

let SQL: import('sql.js').SqlJsStatic;
before(async () => {
  SQL = await initSqlJs();
});
const rest = { chassis: null, strokes: [] };

test('the measurements follow the wall until set, and a value set back to the usual follows again', () => {
  const c = masterChoices({ wall: 1 });
  assert.deepEqual(masterParams(c, rest), { method: 'master', wall: 1, roof: 0.9, sill: 1.08, pillar: 1.35, least: 0.88, round: 0.8, openWindows: true, openArches: true, edge: 'flat', edgeAt: null, pockets: 0, windowsOff: [], archesOff: [], windowsOn: [], archesOn: [], chassis: null, strokes: [] });
  setMasterSize(c, 'pillar', 1.6);
  c.wall = 1.2;
  assert.deepEqual([masterSize(c, 'pillar'), masterSize(c, 'roof')], [1.6, 1.08]);
  setMasterSize(c, 'pillar', 1.62);
  assert.deepEqual(c.own, {});
});

test('only what differs from Anvil\'s own choice is sent: sure ones unticked, unsure ones ticked', () => {
  const c = masterChoices({ wall: 1 });
  const sure = { id: 'screen', name: 'Windscreen', sure: true }, unsure = { id: 'side3+', name: 'Side window', sure: false };
  assert.deepEqual([isTicked(c, 'windows', sure), isTicked(c, 'windows', unsure)], [true, false]);
  tickOpening(c, 'windows', sure);
  tickOpening(c, 'windows', unsure);
  tickOpening(c, 'arches', { id: 'front+', name: 'Front arch' });
  const p = masterParams(c, rest);
  assert.deepEqual([p.windowsOff, p.windowsOn, p.archesOff, p.archesOn], [['screen'], ['side3+'], ['front+'], []]);
  tickOpening(c, 'windows', sure);
  tickOpening(c, 'windows', unsure);
  assert.deepEqual(c.ticks.windows, {});
});

test('a step read back into the panel makes the same step again', () => {
  const c = masterChoices({ wall: 1.2 });
  setMasterSize(c, 'round', 1.5);
  Object.assign(c, { edgeAt: 4.2, pockets: 0.6, openArches: false, strip: 0.5 });
  c.ticks.windows = { rear: false, 'side2-': true };
  const p = masterParams(c, { ...rest, detail: 0.15 });
  assert.deepEqual(masterParams(masterChoices(p), { ...rest, detail: p.detail }), p);
  assert.deepEqual(masterChoices(p).own, { round: 1.5 });
  // A level edge for the glass goes along; without one nothing is asked.
  assert.equal('seat' in p, false);
  c.seat = { width: 1.8, wall: 0.8, depth: 1.2 };
  const q = masterParams(c, { ...rest, detail: 0.15 });
  assert.deepEqual(q.seat, c.seat);
  assert.deepEqual(masterParams(masterChoices(q), { ...rest, detail: q.detail }), q);
  // The model's own edge has no height to cut at.
  c.edge = 'keep';
  assert.equal(masterParams(c, rest).edgeAt, null);
});

test('measurements are saved under a name, replaced under the same name, and deleted', () => {
  const db = openLibrary(SQL);
  const id = saveHollowSet(db, '  My  racer ', { wall: 0.9, own: { roof: 0.7 }, edge: 'keep', pockets: 0.5 });
  assert.deepEqual(listHollowSets(db), [{ id, name: 'My racer', wall: 0.9, own: { roof: 0.7 }, edge: 'keep', pockets: 0.5 }]);
  assert.equal(saveHollowSet(db, 'my racer', { wall: 1.1, own: {}, edge: 'flat', pockets: 0 }), id);
  const again = openLibrary(SQL, db.export());
  assert.equal(listHollowSets(again).length, 1);
  // (A damaged row does not take the others with it.)
  again.run("INSERT INTO hollow_sets (id, name, data, updated) VALUES ('hx', 'Broken', '{', 0)");
  assert.equal(listHollowSets(again).length, 1);
  assert.ok(sameMeasures(listHollowSets(again)[0], { wall: 1.1, own: {}, edge: 'flat', pockets: 0 }));
  assert.throws(() => saveHollowSet(db, ' ', { wall: 1, own: {}, edge: 'flat', pockets: 0 }), /name/);
  assert.throws(() => saveHollowSet(db, 'usual', { wall: 1, own: {}, edge: 'flat', pockets: 0 }), /another name/);
  deleteHollowSet(db, id);
  assert.deepEqual(listHollowSets(db), []);
  // The slimmest strip belongs to them, 0 (every strip stays) too; left out it is as usual.
  for (const strip of [0.8, 0]) {
    saveHollowSet(db, 'Strip', { wall: 1, own: {}, edge: 'flat', pockets: 0, strip });
    const saved = listHollowSets(db)[0]!;
    assert.equal(saved.strip, strip);
    assert.ok(!sameMeasures(saved, { wall: 1, own: {}, edge: 'flat', pockets: 0 }));
    assert.ok(sameMeasures(saved, { wall: 1, own: {}, edge: 'flat', pockets: 0, strip }));
  }
  assert.ok(sameMeasures({ wall: 1, own: {}, edge: 'flat', pockets: 0, strip: null }, { wall: 1, own: {}, edge: 'flat', pockets: 0 }));
  // So does the level edge; one that cannot be made is left out.
  const seat = { width: 2, wall: 0.7 };
  saveHollowSet(db, 'Strip', { wall: 1, own: {}, edge: 'flat', pockets: 0, seat });
  assert.deepEqual(listHollowSets(db)[0]!.seat, seat);
  assert.ok(!sameMeasures(listHollowSets(db)[0]!, { wall: 1, own: {}, edge: 'flat', pockets: 0 }));
  assert.equal(readMeasures({ wall: 1, seat: { width: 90, wall: 0.7 } })!.seat, undefined);
  assert.equal(readMeasures({ wall: 'x' }), null);
  assert.deepEqual(readMeasures({ wall: 1, own: { roof: -1, sill: 2 } }), { wall: 1, own: { sill: 2 }, edge: 'flat', pockets: 0 });
});

test('what was opened and the weight, in words and in the user\'s own material', () => {
  const w = (opened: boolean) => ({ id: 'a', name: 'a', opened });
  assert.equal(masterOpened({ method: 'master', windows: [w(true), w(false)], arches: [w(true), w(true)] }), '1 window and 2 wheel arches');
  assert.equal(masterOpened({ method: 'master' }), '');
  assert.equal(masterWeight({ method: 'master', volume: 20000, weightG: 99 }, 1.2), 24);
  assert.equal(masterWeight({ method: 'master', weightG: 23 }, 1.2), 23);
});
