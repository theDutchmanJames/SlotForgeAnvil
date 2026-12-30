'use strict';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { createHistory, decodeProjectFile, encodeProjectFile, fmtArea, fmtLen, fromUnits, shortLen, newProject, restore, snapshot, toUnits }: typeof import('../src/project.ts') = require('../src/project.ts');

const bytes = new Uint8Array(Array.from({ length: 70000 }, (_, i) => (i * 37) % 256)).buffer;

test('a project file keeps the model and every step', () => {
  const p = newProject('Main3.stl', bytes, { front: '+z', up: '+y' });
  p.steps.push({ id: 'x', type: 'scale', enabled: false, params: { factor: 0.75 } });
  const back = decodeProjectFile(encodeProjectFile(p));
  assert.equal(back.name, 'Main3');
  assert.deepEqual(back.steps, p.steps);
  assert.deepEqual(new Uint8Array(back.source.bytes), new Uint8Array(bytes));
  assert.equal(back.source.fileName, 'Main3.stl');
});

test('a project file keeps its blueprints, and drops a damaged one', () => {
  const p = newProject('a.stl', bytes, { front: '+x', up: '+z' });
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]).buffer;
  p.blueprints = { side: { fileName: 'side.png', type: 'image/png', bytes: png, size: 1.2, dx: 3, dy: -1, opacity: 0.5, flip: true, over: true } };
  const text = encodeProjectFile(p);
  const back = decodeProjectFile(text);
  const b = back.blueprints!.side!;
  assert.deepEqual(new Uint8Array(b.bytes), new Uint8Array(png));
  assert.deepEqual({ ...b, bytes: null }, { fileName: 'side.png', type: 'image/png', bytes: null, size: 1.2, dx: 3, dy: -1, opacity: 0.5, flip: true, over: true, outline: false });
  // A blueprint of an unknown kind, or for no view Anvil has, is left out; numbers out of range are brought in.
  const data = JSON.parse(text);
  data.blueprints.front = { ...data.blueprints.side, type: 'text/html' };
  data.blueprints.inside = data.blueprints.side;
  data.blueprints.side.size = 99;
  const odd = decodeProjectFile(JSON.stringify(data));
  assert.deepEqual(Object.keys(odd.blueprints!), ['side']);
  assert.equal(odd.blueprints!.side!.size, 5);
});

test('other files are refused with a plain message', () => {
  assert.throws(() => decodeProjectFile('not json'), /not an Anvil project/);
  assert.throws(() => decodeProjectFile('{"format":"other"}'), /not an Anvil project/);
  assert.throws(
    () => decodeProjectFile(JSON.stringify({ format: 'slotforge-anvil-project', version: 99, steps: [], source: { stl: '' } })),
    /newer Anvil/,
  );
});

test('undo and redo restore the steps', () => {
  const h = createHistory();
  let p = newProject('a.stl', bytes, { front: '+x', up: '+z' });
  h.push(snapshot(p));
  p.steps.push({ id: 'y', type: 'scale', enabled: true, params: { factor: 2 } });
  p = restore(p, h.undo(snapshot(p))!);
  assert.equal(p.steps.length, 1);
  assert.ok(h.canRedo);
  p = restore(p, h.redo(snapshot(p))!);
  assert.equal(p.steps.length, 2);
  assert.equal(p.source.bytes, bytes, 'the imported file is never copied by undo');
});

test('lengths show in millimetres or inches', () => {
  assert.equal(fmtLen(141.6, 'mm'), '141.6 mm');
  assert.equal(fmtLen(4.5, 'mm'), '4.50 mm');
  assert.equal(fmtLen(25.4, 'in'), '1.000 in');
  assert.deepEqual([fmtLen(0.4, 'mm', 1), fmtLen(0.4, 'in', 1), fmtLen(22, 'in', 0)], ['0.4 mm', '0.016 in', '0.87 in']);
  assert.deepEqual([fmtArea(41.4, 'mm'), fmtArea(2.66, 'mm'), fmtArea(41.4, 'in')], ['41 mm²', '2.7 mm²', '0.064 in²']);
  assert.equal(fromUnits(toUnits(80, 'in'), 'in'), 80);
  assert.deepEqual([0.5, 40, 0.3].map((v) => shortLen(v, 'mm')), ['0.5 mm', '40 mm', '0.3 mm']);
  assert.deepEqual([0.5, 40, 0.3].map((v) => shortLen(v, 'in')), ['0.02 in', '1.6 in', '0.012 in']);
});

test('no panel writes a size in mm by itself: with inches chosen it is in inches', () => {
  // (Comments aside, a number with mm after it in main.ts is a text the user sees.)
  const code = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/main.ts'), 'utf8').split(/\r?\n/) as string[];
  const fixed = code.flatMap((l, i) => (/\d ?mm\b/.test(l.replace(/^\s*(\/\/|\*|\/\*).*/, '').replace(/\/\*.*?\*\//g, '').replace(/\s\/\/ .*$/, '')) ? [`${i + 1}: ${l.trim().slice(0, 120)}`] : []));
  assert.deepEqual(fixed, [], 'use aboutLen or fmtLen');
});

test('Anvil 2.2: a project with its new steps is one an older Anvil refuses, not one it opens without them', () => {
  const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
  const of = (type: string, params: object) => fileVersion({ steps: [{ id: 'a', type, enabled: true, params }] } as never);
  assert.deepEqual([of('archflare', { arches: [] }), of('unpost', { spots: [] }), of('unaxle', { arches: [] }), of('windows', { windows: [{ round: 1.5, depth: 0, thick: 0 }] })], [12, 12, 12, 12]);
  assert.equal(of('thicken', { min: 0.6, wall: 0.8 }), 13);
  assert.deepEqual([of('hollow', { method: 'master', wall: 1 }), of('hollow', { method: 'field', wall: 1 }), of('hollow', { wall: 1 })], [13, 11, 1]);
  assert.ok(of('windows', { windows: [{ round: 0, depth: 0, thick: 0 }] }) < 11);
  assert.equal(of('printable', {}), 11);
});

test('an old project with LED lights and lamp glass opens without them, and the choices of Lamps are kept', () => {
  const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
  const p = newProject('car.stl', bytes, { front: '-x', up: '+z' }), pane = { points: [[0, 0, 0]], depth: 0, thick: 0 };
  const steps = [...p.steps, { id: 'l', type: 'lights', enabled: true, params: { lights: [{ at: [0, 0, 0] }] } }, { id: 'w', type: 'windows', enabled: true, params: { windows: [pane, { ...pane, lens: { flange: 0.8 } }] } }, { id: 'o', type: 'windows', enabled: true, params: { windows: [{ ...pane, lens: {} }] } }];
  const old = JSON.parse(encodeProjectFile(p)) as Record<string, unknown>, back = decodeProjectFile(JSON.stringify({ ...old, version: 12, steps, lenses: { thick: 1 }, lamps: undefined }));
  assert.deepEqual(back.steps.map((s) => s.type), [...p.steps.map((s) => s.type), 'windows']);
  assert.equal((back.steps.at(-1)!.params as { windows: unknown[] }).windows.length, 1);
  assert.deepEqual([back.lamps ?? null, 'lenses' in back], [null, false]);
  // A damaged step of Lamps: the whole lamps stay, and a step without one goes.
  const whole = { id: 'a', name: 'a', make: 'glass', normal: [1, 0, 0], points: [[0, 0, 0], [0, 1, 0], [0, 0, 1]] }, lit = (lamps: unknown[]) => decodeProjectFile(JSON.stringify({ ...old, steps: [...p.steps, { id: 'q', type: 'lamps', enabled: true, params: { sizes: {}, lamps } }] })).steps.filter((s) => s.type === 'lamps');
  assert.deepEqual(lit([null, { id: 'b' }, { ...whole, normal: null }]), []);
  assert.deepEqual(lit([null, whole]).map((s) => (s.params as unknown as { lamps: unknown[] }).lamps), [[whole]]);
  // What was chosen in Lamps comes back from the file, and with undo.
  const { noLamps }: typeof import('../src/geometry/lamplist.ts') = require('../src/geometry/lamplist.ts');
  const mine = { ...p, lamps: noLamps({ lamps: [] }) };
  assert.deepEqual(decodeProjectFile(encodeProjectFile(mine)).lamps, mine.lamps);
  assert.deepEqual(restore(p, snapshot(mine)).lamps, mine.lamps);
  assert.equal(fileVersion({ steps: [{ id: 'a', type: 'lamps', enabled: true, params: { sizes: {}, lamps: [] } }] } as never), 15);
});

test('a raised edge round the windows: an older Anvil refuses the project, one that is off is no reason to', () => {
  const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
  const of = (params: object) => fileVersion({ steps: [{ id: 'a', type: 'windows', enabled: true, params: { windows: [], ...params } }] } as never), pane = { round: 0, depth: 0, thick: 0 };
  assert.deepEqual([of({ band: { width: 0.6 } }), of({ windows: [{ ...pane, band: true }] })], [13, 13]);
  assert.ok(of({ band: { width: 0.6, off: true } }) < 13 && of({ windows: [{ ...pane, band: false }] }) < 13);
});
