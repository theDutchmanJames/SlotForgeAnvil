'use strict';
import type { PostType } from '../src/geometry/posts.ts';
const { before, test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const initSqlJs: typeof import('sql.js') = require('sql.js');
const { decodeChassisFile, deleteChassis, encodeChassisFile, listChassis, openLibrary, readChassisStl, renameChassis, saveChassis }: typeof import('../src/library-db.ts') = require('../src/library-db.ts');

// sql.js loads its WebAssembly first (a module-level await before the move to .cts).
let SQL: import('sql.js').SqlJsStatic;
before(async () => {
  SQL = await initSqlJs();
});
const chassis = {
  name: 'Adjustable metal chassis',
  frontX: -57,
  wheelbase: 112,
  wheelbaseMin: 96,
  wheelbaseMax: 116,
  clearance: 1,
  deck: 8,
  guideAhead: 22,
  front: { diameter: 25, width: 10, inOut: 34.5 },
  rear: { diameter: 25, width: 13, inOut: 34.15 },
};

test('a chassis is saved, found, renamed and removed', () => {
  const db = openLibrary(SQL);
  const id = saveChassis(db, chassis);
  let list = listChassis(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Adjustable metal chassis');
  assert.equal(list[0].data.wheelbaseMax, 116);
  renameChassis(db, id, 'Club chassis');
  assert.equal(listChassis(db)[0].data.name, 'Club chassis');
  // Saving again with the same id replaces it.
  saveChassis(db, { ...chassis, wheelbase: 100 }, null, id);
  list = listChassis(db);
  assert.equal(list.length, 1);
  assert.equal(list[0].data.wheelbase, 100);
  deleteChassis(db, id);
  assert.equal(listChassis(db).length, 0);
});

test('the library survives being stored and opened again, STL included', () => {
  const db = openLibrary(SQL);
  const stl = new Uint8Array([1, 2, 3, 4, 250]);
  const id = saveChassis(db, { ...chassis, stl: { fileName: 'printed.stl', flip: true } }, stl);
  const bytes = db.export();
  const again = openLibrary(SQL, bytes);
  const row = listChassis(again)[0];
  assert.equal(row.stlName, 'printed.stl');
  assert.equal(row.data.stl!.flip, true);
  assert.deepEqual(Array.from(readChassisStl(again, id)!), [1, 2, 3, 4, 250]);
});

test('a library from a newer Anvil is refused', () => {
  const db = openLibrary(SQL);
  db.run("UPDATE meta SET value = '99' WHERE key = 'version'");
  assert.throws(() => openLibrary(SQL, db.export()), /newer Anvil/);
});

test('a chassis shared as a file comes back the same', () => {
  const text = encodeChassisFile(chassis, new Uint8Array([9, 8, 7]));
  const back = decodeChassisFile(text);
  assert.equal(back.chassis.wheelbase, 112);
  assert.deepEqual(Array.from(back.stl!), [9, 8, 7]);
  assert.throws(() => decodeChassisFile('{"format":"other"}'), /not an Anvil chassis/);
  assert.throws(() => decodeChassisFile(JSON.stringify({ format: 'slotforge-anvil-chassis', version: 1, chassis: { wheelbase: 1 } })), /damaged/);
  assert.equal(back.placement, null);
});

test('a chassis file made for one body says where it sits, and its model stays in the car frame', () => {
  const c = { ...chassis, stl: { fileName: 'frame.stl', flip: false, origin: 'axle' as const } };
  const back = decodeChassisFile(encodeChassisFile(c, new Uint8Array([1]), { frontFromNose: 21.5, bodyLength: 142 }));
  assert.deepEqual(back.placement, { frontFromNose: 21.5, bodyLength: 142 });
  assert.equal(back.chassis.stl!.origin, 'axle');
  const file = (placement: unknown) => JSON.stringify({ format: 'slotforge-anvil-chassis', version: 1, chassis, stl: null, placement });
  assert.throws(() => decodeChassisFile(file({ frontFromNose: 'x' })), /damaged/);
  assert.throws(() => decodeChassisFile(file({ frontFromNose: 20, bodyLength: -1 })), /damaged/);
  assert.deepEqual(decodeChassisFile(file({ frontFromNose: 20 })).placement, { frontFromNose: 20 });
  // Post spots with the height of their mounts come through; broken ones are left out.
  const spots = JSON.stringify({ format: 'slotforge-anvil-chassis', version: 1, chassis: { ...chassis, posts: [{ along: 8, side: -6, top: 7.5 }, { along: 40, side: 0 }, { along: 'x', side: 0 }] }, stl: null });
  assert.deepEqual(decodeChassisFile(spots).chassis.posts, [{ along: 8, side: 6, top: 7.5 }, { along: 40, side: 0 }]);
  // An origin Anvil does not know is dropped: the model is then turned and centred as before.
  const odd = JSON.stringify({ format: 'slotforge-anvil-chassis', version: 1, chassis: { ...chassis, stl: { fileName: 'a.stl', origin: 'nose' } }, stl: null });
  assert.equal(decodeChassisFile(odd).chassis.stl!.origin, undefined);
});

const { deletePostType, listPostTypes, savePostType }: typeof import('../src/library-db.ts') = require('../src/library-db.ts');
test('own post types are kept in the library, and an old library gets the table', () => {
  const old = new SQL.Database();
  old.run('CREATE TABLE meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)');
  const db = openLibrary(SQL, old.export());
  const id = savePostType(db, { name: 'M1.6 post', kind: 'screw', outer: 3.4, hole: 1.3, depth: 5, fillet: 1, stray: 'x' } as PostType); // deliberately wrong input: a field that is not kept
  const again = openLibrary(SQL, db.export());
  const list = listPostTypes(again);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { id, name: 'M1.6 post', kind: 'screw', outer: 3.4, hole: 1.3, depth: 5, fillet: 1 });
  savePostType(again, { ...list[0], outer: 3.6 }, id);
  assert.equal(listPostTypes(again)[0].outer, 3.6);
  deletePostType(again, id);
  assert.equal(listPostTypes(again).length, 0);
});

const { deletePart, listParts, readPartStl, savePart }: typeof import('../src/library-db.ts') = require('../src/library-db.ts');
test('add-on parts are kept in the library with their file', () => {
  const db = openLibrary(SQL, null);
  const bytes = new Uint8Array([1, 2, 3, 4]).buffer;
  const id = savePart(db, { name: 'Rear wing', fileName: 'wing.stl', bytes, place: { z: 30, scale: 1 } });
  const again = openLibrary(SQL, db.export());
  assert.deepEqual(listParts(again), [{ id, name: 'Rear wing', stlName: 'wing.stl', data: { place: { z: 30, scale: 1 } }, root: '', folder: '' }]);
  assert.deepEqual(Array.from(readPartStl(again, id)!), [1, 2, 3, 4]);
  deletePart(again, id);
  assert.equal(listParts(again).length, 0);
});

const { addFolder, listFolders, moveToFolder, removeFolder, renameFolder, folderName }: typeof import('../src/library-db.ts') = require('../src/library-db.ts');
test('folders: made, things moved in, renamed and removed with what is in them moving up', () => {
  const db = openLibrary(SQL, null);
  const a = saveChassis(db, { ...chassis, name: 'Plafit' });
  const b = savePart(db, { name: 'Wing', fileName: 'w.stl', bytes: new Uint8Array([1]).buffer });
  const peter = addFolder(db, '', '', 'Peter');
  const small = addFolder(db, '', peter, '1-43');
  assert.equal(small, 'Peter/1-43');
  addFolder(db, '', '', 'Empty');
  moveToFolder(db, 'chassis', a, small);
  moveToFolder(db, 'parts', b, peter);
  assert.deepEqual(listFolders(db).map((f) => f.path), ['Empty', 'Peter', 'Peter/1-43']);
  // Saving a chassis again keeps it in its folder.
  saveChassis(db, { ...chassis, name: 'Plafit' }, null, a);
  assert.equal(listChassis(db)[0].folder, 'Peter/1-43');
  renameFolder(db, '', peter, 'Peter M');
  assert.equal(listChassis(db)[0].folder, 'Peter M/1-43');
  assert.equal(listParts(db)[0].folder, 'Peter M');
  removeFolder(db, '', 'Peter M');
  assert.equal(listChassis(db)[0].folder, '1-43');
  assert.equal(listParts(db)[0].folder, '');
  assert.deepEqual(listFolders(db).map((f) => f.path), ['1-43', 'Empty']);
  assert.throws(() => folderName('a/b'));
  assert.throws(() => folderName('  '));
});

test('an old library gets the folder columns, with everything at the top', () => {
  const old = new SQL.Database();
  old.run('CREATE TABLE chassis (id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, stl BLOB, stl_name TEXT, updated INTEGER NOT NULL)');
  old.run("INSERT INTO chassis VALUES ('c1', 'Old', ?, NULL, NULL, 1)", [JSON.stringify(chassis)]);
  const db = openLibrary(SQL, old.export());
  assert.deepEqual([listChassis(db)[0].root, listChassis(db)[0].folder], ['', '']);
});

const { deleteWindowSet, listWindowSets, saveWindowSet }: typeof import('../src/library-db.ts') = require('../src/library-db.ts');
test('window sizes: saved under a name, back after reopening, replaced under the same name, and removed', () => {
  const db = openLibrary(SQL, null), id = saveWindowSet(db, 'My 1:32', { recess: 0.4, glassThick: 0.5 });
  const again = openLibrary(SQL, db.export());
  assert.deepEqual(listWindowSets(again).map((s) => [s.id, s.name, s.recess, s.glassThick]), [[id, 'My 1:32', 0.4, 0.5]]);
  assert.equal(saveWindowSet(again, 'my 1:32', { recess: 0.6 }), id);
  assert.deepEqual(listWindowSets(again).map((s) => [s.name, s.recess, s.glassThick]), [['my 1:32', 0.6, undefined]]);
  deleteWindowSet(again, id);
  assert.deepEqual(listWindowSets(again), []);
});
