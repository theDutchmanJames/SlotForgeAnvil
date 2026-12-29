'use strict';
// The Glass panel's data and words: what is kept, the sizes, which window gets which glass, a sentence for
// every code of the engine, and paper templates at true size. The glass itself is tested with the engine.
const { before, test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const initSqlJs: typeof import('sql.js') = require('sql.js');
const G: typeof import('../src/geometry/glass.ts') = require('../src/geometry/glass.ts');
const T: typeof import('../src/glasswords.ts') = require('../src/glasswords.ts');
const { glassPDF }: typeof import('../src/glasspdf.ts') = require('../src/glasspdf.ts');
const { glassCard }: typeof import('../src/glasscards.ts') = require('../src/glasscards.ts');
const { deleteGlassSet, listGlassSets, openLibrary, saveGlassSet }: typeof import('../src/library-db.ts') = require('../src/library-db.ts');
const { decodeProjectFile, encodeProjectFile, newProject }: typeof import('../src/project.ts') = require('../src/project.ts');
type Vec3 = import('../src/geometry/types.ts').Vec3;
type GlassFacts = import('../src/geometry/glass.ts').GlassFacts;
type GlassCabin = import('../src/geometry/glass.ts').GlassCabin;
type GlassPlan = import('../src/geometry/glass.ts').GlassPlan;
type GoesPiece = import('../src/geometry/glass.ts').GoesPiece;

let SQL: import('sql.js').SqlJsStatic;
before(async () => {
  SQL = await initSqlJs();
});

// A made-up car: a windscreen, a rear window, two side windows on both sides, and a closed one.
const flat = (x0: number, x1: number, y: number): Vec3[] => [[x0, y, 20], [x1, y, 20], [x1, y, 30], [x0, y, 30]];
const over = (x: number): Vec3[] => [[x, -15, 20], [x, 15, 20], [x + 8, 15, 30], [x + 8, -15, 30]];
const win = (id: string, role: string, name: string, points: Vec3[], normal: Vec3, extra: object = {}) => ({ id, role, name, points, normal, corners: [true, true, true, true], mirror: false, state: 'open', ...extra });
const step = (extra: Record<string, object> = {}) => ({
  windows: [
    win('screen', 'windscreen', 'Windscreen', over(30), [-0.7, 0, 0.7], extra.screen),
    win('rear', 'rear', 'Rear window', over(80), [0.7, 0, 0.7], extra.rear),
    win('s2', 'side', 'Rear side window', flat(62, 75, -18), [0, -1, 0], { mirror: true }),
    win('s1', 'side', 'Front side window', flat(42, 60, -18), [0, -1, 0], { mirror: true }),
    win('shut', 'side', 'Shut one', flat(76, 79, -18), [0, -1, 0], { state: 'closed' }),
  ],
}) as unknown as import('../src/geometry/windows.ts').WindowsParams;
const { openings } = G.glassOpenings(step());
const facts = (curved: string[] = [], own = 0.3) => ({ windows: openings.map((o) => ({ key: o.key, why: curved.includes(o.key) ? { flat: 'curved' } : {}, depth: { buck: own }, can: {} })) }) as unknown as GlassFacts;
const about = { size: (mm: number, d = 1) => `${mm.toFixed(d)} mm`, name: (k: string) => openings.find((o) => o.key === k)!.name.toLowerCase(), place: () => '40 mm from the front', known: (id: string) => (id === 'p' ? 'Post 1' : 'The interior') };

test('the openings: each side by itself with its pair and label; closed windows apart', () => {
  assert.deepEqual(openings.map((o) => [o.key, o.pair, o.label]).sort(), [
    ['rear:C', null, 'REAR'],
    ['s1:L', 's1:R', 'L1'],
    ['s1:R', 's1:L', 'R1'],
    ['s2:L', 's2:R', 'L2'],
    ['s2:R', 's2:L', 'R2'],
    ['screen:C', null, 'FRONT'],
  ]);
  assert.deepEqual(G.glassRows(openings).map((r) => [r.name, r.keys.length]), [['Windscreen', 1], ['Rear window', 1], ['Rear side windows', 2], ['Front side windows', 2]]);
  assert.deepEqual(G.glassOpenings(null), { openings: [] });
  assert.deepEqual(G.readPiece('flat:s1-:L'), { way: 'flat', key: 's1-:L' });
});

test('the plan: the car\'s way, a window\'s own, one side alone, and glass on the outside', () => {
  const ways = (p: GlassPlan) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.way]));
  assert.ok(Object.values(ways(G.glassPlan(openings, {}, 'buck', facts()))).every((w) => w === 'cabin'));
  assert.ok(Object.values(ways(G.glassPlan(openings, { per: 'window' }, 'buck', facts()))).every((w) => w === 'buck'));
  const f = ways(G.glassPlan(openings, {}, 'flat', facts(['screen:C'])));
  assert.equal(f['screen:C'], 'ask', 'flat sheet does not follow it: the user is asked');
  assert.equal(f['s1:L'], 'flat');
  const both = G.setWindowWay({}, 's1:L', 'print', false);
  assert.deepEqual(both.windows, { s1: 'print' });
  assert.deepEqual([ways(G.glassPlan(openings, both, 'buck', facts()))['s1:L'], ways(G.glassPlan(openings, both, 'buck', facts()))['s1:R']], ['print', 'print']);
  const one = G.setWindowWay(both, 's1:R', 'none', true);
  assert.equal(G.sidesApart(one, 's1'), true);
  assert.deepEqual([ways(G.glassPlan(openings, one, 'buck', facts()))['s1:L'], ways(G.glassPlan(openings, one, 'buck', facts()))['s1:R']], ['print', 'none']);
  assert.equal(G.sidesApart(G.setWindowWay(one, 's1:L', 'flat', false), 's1'), false, 'together again');
  const outside = G.glassOpenings(step({ screen: { glass: 'flush' } })).openings;
  assert.deepEqual(G.glassPlan(outside, {}, 'buck', facts())['screen:C'], { way: 'buck', forced: true });
  assert.deepEqual(G.glassPlan(outside, { windows: { screen: 'flat' } }, 'print', facts())['screen:C'], { way: 'print', forced: true });
});

test('a buck per window is offered for deep side glass, once, and only when it helps', () => {
  const cabin = (deep: number) => ({ windows: openings.map((o) => ({ key: o.key, depth: { p5: deep, median: deep, p95: deep } })) }) as unknown as GlassCabin;
  const plan = G.glassPlan(openings, {}, 'buck', facts());
  const o = G.offerPerWindow(openings, plan, {}, cabin(1.6), facts());
  assert.equal(o!.to, 0.3);
  assert.deepEqual(o!.keys.sort(), ['s1:L', 's1:R', 's2:L', 's2:R'], 'side glass only');
  assert.equal(G.offerPerWindow(openings, plan, {}, cabin(0.9), facts()), null);
  assert.equal(G.offerPerWindow(openings, plan, {}, cabin(1.6), facts([], 1.3)), null, 'hardly better');
  assert.equal(G.offerPerWindow(openings, plan, { kept: true }, cabin(1.6), facts()), null);
});

test('sizes: by scale and print, then what was learned for that sheet, then what was typed', () => {
  assert.equal(G.glassSizes(32, 'resin').least, 0.4);
  assert.equal(G.glassSizes(32, 'fdm').least, 0.8);
  assert.equal(G.glassSizes(24, 'resin').skirt, 8);
  assert.equal(G.glassScale([], 130), 32);
  assert.equal(G.glassScale([], 180), 24);
  const m = G.cleanMemory({ sheet: 'PETG 0.25', room: { 'PETG 0.25': 0.2, 'PETG 0.5': 0.4, 'print resin': 0.3 } });
  const z = G.sizesNow(32, {}, m, 'resin');
  assert.deepEqual([z.sheet, z.room, z.gapPrint, z.forwardShare], [0.25, 0.2, 0.3, 0.9]);
  assert.equal(G.sizesNow(32, { sizes: { sheet: 0.5 } }, m, 'resin').room, 0.4, 'another sheet, its own room');
  assert.equal(G.sizesNow(32, { sizes: { room: 0.05 } }, m, 'resin').room, 0.05);
  assert.equal(G.roomFor('flat', 0.5, 'resin').name, 'flat PETG 0.5');
});

test('choices and memory from a file are checked; nonsense is dropped', () => {
  assert.equal(G.cleanGlass(null), null);
  assert.equal(G.cleanGlass({ way: 'magic', windows: { a: 'magic' }, sizes: { sheet: -1, room: 'x' }, cut: { front: NaN } }), null);
  const good = { way: 'flat', off: true, windows: { s1: 'none', 's2:L': 'buck' }, sizes: { sheet: 0.75 }, cut: { front: 18 }, templates: 'paper' };
  assert.deepEqual(G.cleanGlass({ ...good, more: 1 }), good);
  const m = G.cleanMemory('rubbish');
  assert.deepEqual([m.way, m.sheet, m.former, m.templates], [null, 'PETG 0.5', null, 'both']);
  assert.equal(G.cleanMemory({ former: [5, 100] }).former, null);
});

test('the choices are saved with the project; an old project with a buck in it opens', () => {
  const p = newProject('car.stl', new ArrayBuffer(0), { front: '-x', up: '+z' });
  p.glass = { way: 'print', windows: { s1: 'none' } };
  const text = encodeProjectFile(p);
  assert.equal(JSON.parse(text).version, 14);
  assert.deepEqual(decodeProjectFile(text).glass, p.glass);
  const old = JSON.parse(encodeProjectFile(newProject('car.stl', new ArrayBuffer(0), { front: '-x', up: '+z' })));
  Object.assign(old.project ?? old, { buck: { sheet: 0.5, mode: 'each', trimFront: 12 } });
  const opened = decodeProjectFile(JSON.stringify(old));
  assert.equal(opened.glass, null);
  assert.equal('buck' in opened, false);
});

test('saved sets: under the user\'s own name, replaced by the same name, a broken one skipped', () => {
  const db = openLibrary(SQL), set = { sizes: { room: 0.15, sheet: 0.5 }, sheet: 'PETG 0.5', former: [120, 200] as [number, number], way: 'buck' as const, per: 'window' as const };
  const id = saveGlassSet(db, '  My  former ', set);
  assert.deepEqual(listGlassSets(db), [{ id, name: 'My former', ...set }]);
  assert.equal(saveGlassSet(db, 'my former', { ...set, former: null }), id);
  const again = openLibrary(SQL, db.export());
  again.run("INSERT INTO glass_sets (id, name, data, updated) VALUES ('gx', 'Broken', '{', 0)");
  assert.deepEqual(listGlassSets(again).map((s) => s.former), [null]);
  assert.throws(() => saveGlassSet(db, ' ', set), /name/);
  assert.throws(() => saveGlassSet(db, 'usual', set), /another name/);
  deleteGlassSet(db, id);
  assert.deepEqual(listGlassSets(db), []);
});

test('every code of the engine has its words, without a hole in them; an unknown one is still said', () => {
  const data = { keys: ['s1:L', 's2:L'], at: [1, 2, 3] as Vec3, width: 1, deep: 0.4, used: [20, 18], spots: [[1, 2, 3], [4, 5, 6]], thin: 0.2, need: [90, 60], has: [80, 50], under: 1, most: 0.5, least: 0.3, needs: 0.4, count: 2, where: 'top' };
  const whole = (s: { bold: string; text: string }) => assert.doesNotMatch(`${s.bold} ${s.text}`, /undefined|NaN|null|\[object|  /, JSON.stringify(s));
  for (const code of Object.keys(T.WARNING_WORDS)) {
    const s = T.warningWords({ code, ...data }, about);
    whole(s);
    assert.ok(s.bold.length > 5, code);
    whole(T.warningWords({ code, ...data, at: undefined }, about));
  }
  assert.match(T.warningWords({ code: 'former', ...data }, about).text, /takes 80 × 50/);
  assert.match(T.warningWords({ code: 'cut-moved', ...data }, about).text, /20.*at the front and 18.*at the back/);
  assert.match(T.warningWords({ code: 'cut-level', ...data }, about).bold, /^At 2 spots/);
  assert.equal(T.whyWords({ code: 'no-room' }, about, ['s1:L']).buttons, undefined);
  for (const code of Object.keys(T.WHY_WORDS)) whole(T.whyWords({ code }, about, ['s1:L']));
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.match(T.warningWords({ code: 'new-thing' }, about).text, /new-thing/);
    assert.equal(T.whyWords({ code: 'toString' }, about).tone, 'bad');
  } finally {
    console.warn = warn;
  }
});

test('does it go in: what is in the way first, a post by its name, each once', () => {
  const p = (piece: string, how: GoesPiece['how'], extra: object = {}) => ({ piece, how, bend: 0.8, places: [], turn: 0, path: [], small: [], ...extra }) as GoesPiece;
  const say = (l: GoesPiece[]) => T.goesWords(l, about);
  assert.equal(say([p('cabin', 'straight')])[0].bold, 'It goes straight in.');
  assert.match(say([p('cabin', 'bend')])[0].text, /0\.8 mm narrower/);
  const at = [1, 2, 3], post = { blocker: { kind: 'known', id: 'p', at, size: 5, area: 4 } };
  const two = say([p('buck:s1:L', 'no', post), p('buck:s1:R', 'no', post), p('buck:s2:L', 'tilt')]);
  assert.deepEqual(two.map((s) => s.bold), ['Post 1 is in the way.', 'The glass of the rear side window goes in,']);
  assert.equal(two[0].buttons![0].text, 'Move the post');
  // Pieces the engine no longer holds say nothing: they are made again.
  assert.deepEqual(say([{ piece: 'flat:s1:L', missing: true, how: null } as unknown as GoesPiece]), []);
  assert.match(say([p('cabin', 'no', { blocker: { kind: 'bottom', at, size: 1, area: 900 } })])[0].text, /underside of the body is closed/);
});

test('a level edge is offered in plain words, with a button; the answer is kept', () => {
  const w = T.edgeWords(['screen:C'], about);
  assert.match(`${w.bold} ${w.text}`, /windscreen can take it too.*weaker/s);
  assert.deepEqual(w.buttons!.map((b) => b.act), ['edge', 'uneven']);
  assert.doesNotMatch(T.edgeWords([], about).text!, /Perhaps/);
  assert.deepEqual(G.cleanGlass({ uneven: true, x: 1 }), { uneven: true });
});

test('the head and Export say what is made', () => {
  const plan = (c: object, way: 'buck' | 'flat' | 'print', f = facts()) => G.glassPlan(openings, c, way, f);
  assert.equal(T.headWords(plan({}, 'buck'), 'buck', 'cabin', null).bold, 'One glass for the whole cabin.');
  assert.match(T.headWords(plan({}, 'flat', facts(['screen:C', 'rear:C'])), 'flat', 'cabin', null).bold, /^4 of the 6 windows/);
  assert.match(T.headWords(plan({ windows: { s1: 'print' } }, 'buck'), 'buck', 'cabin', null).bold, /^4 windows in one glass, 2 printed/);
  assert.equal(T.exportWords({ cabin: 0, buck: 0, flat: 4, print: 0 }, 'both').button, 'Export 4 templates');
  assert.equal(T.exportWords({ cabin: 1, buck: 0, flat: 0, print: 2 }, 'both').button, 'Export all glass');
  for (const n of [{ cabin: 1, buck: 0, flat: 0, print: 0 }, { cabin: 0, buck: 3, flat: 1, print: 2 }]) assert.match(T.exportWords(n, 'both').hint, /The car goes with Export STL/);
});

test('paper templates are at true size, on A4 and Letter, with a sound file', () => {
  const sheet = { size: [210, 297] as [number, number], fits: true, check: [[10, 280], [60, 280]] as [[number, number], [number, number]], items: [{ piece: 'flat:s1:L', at: [0, 0] as [number, number], turn: 0, cut: [[20, 20], [60, 20], [60, 40]] as [number, number][], window: [[22, 22], [58, 22], [58, 36]] as [number, number][], up: [0, -1] as [number, number], label: 'L1' }] };
  const text = Buffer.from(glassPDF([sheet, sheet], 'My (car) é')).toString('latin1');
  const [, x0, y0, x1, y1] = /\[\] 0 d ([\d.]+) ([\d.]+) m ([\d.]+) ([\d.]+) l/.exec(text)!.map(Number);
  assert.ok(Math.abs(x1 - x0 - 141.732) < 0.002, `${x1 - x0} pt`);
  assert.equal(y0, y1);
  assert.match(text, /This line is 50 mm/);
  assert.match(text, /\/MediaBox \[0 0 595\.276 841\.89\]/);
  assert.match(text, /My \\\(car\\\) \?, page 1 of 2/);
  assert.match(text, /\/Count 2/);
  // Each object is where the table says it is.
  const table = [...text.matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  table.forEach((at, i) => assert.ok(text.startsWith(`${i + 1} 0 obj`, at)));
  assert.ok(text.startsWith('xref', Number(/startxref\n(\d+)/.exec(text)![1])));
  assert.match(Buffer.from(glassPDF([{ ...sheet, size: [215.9, 279.4] }], 'x')).toString('latin1'), /\/MediaBox \[0 0 612 792\]/);
});

test('the first question\'s pictures are whole drawings', () => {
  for (const way of ['buck', 'flat', 'print'] as const) {
    const s = glassCard(way);
    assert.equal((s.match(/<svg /g) ?? []).length, 2);
    assert.doesNotMatch(s, /NaN|undefined/);
  }
});

test('a project whose windows have a level edge is not for an older Anvil, which would drop the edge', () => {
  const { fileVersion }: typeof import('../src/project.ts') = require('../src/project.ts');
  const windows = (params: object) => fileVersion({ steps: [{ id: 'a', type: 'windows', enabled: true, params: { windows: [], ...params } }] });
  assert.equal(windows({ seat: { width: 2, wall: 0.8 } }), 13);
  assert.ok(windows({}) < 13);
});

test('how to print it: a note for each way that is made; a buck stays marked as not proven', () => {
  const none = { cabin: 0, buck: 0, flat: 0, print: 0 };
  assert.deepEqual(T.printNotes(none, 'both', 'resin'), []);
  const [buck] = T.printNotes({ ...none, cabin: 1 }, 'both', 'resin');
  assert.match(buck!.steps.join(' '), /fine layers.*grit 1000.*soapy water.*cool.*FRONT, L and R/);
  assert.match(buck!.warn!, /Not proven yet/);
  assert.match(T.printNotes({ ...none, buck: 4 }, 'both', 'resin')[0]!.steps.at(-1)!, /The name on each buck tells its window/);
  assert.match(T.printNotes({ ...none, cabin: 1, buck: 2 }, 'both', 'resin')[0]!.steps.at(-1)!, /cabin buck.*each other buck/);
  // Only what comes out of Export is told.
  assert.doesNotMatch(T.printNotes({ ...none, flat: 4 }, 'print', 'resin')[0]!.steps.join(' '), /paper/i);
  assert.match(T.printNotes({ ...none, flat: 4 }, 'paper', 'resin')[0]!.steps[0]!, /100 %/);
  const all = T.printNotes({ cabin: 1, buck: 0, flat: 1, print: 2 }, 'both', 'fdm');
  assert.deepEqual(all.map((n) => n.way), ['buck', 'flat', 'print']);
  assert.ok(all.slice(1).every((n) => !n.warn));
  // Where the pieces' names are to be seen: on the build sheet only when its picture is there.
  const seen = (...which: ['sheet' | 'view'] | []) => T.printNotes({ ...none, print: 2 }, 'both', 'resin', ...which)[0]!.steps.join(' ');
  assert.match(seen(), /The build sheet, and The pieces/);
  assert.match(seen('sheet'), /picture on this sheet/);
  assert.doesNotMatch(seen('view'), /picture|build sheet/);
  assert.doesNotMatch(all.flatMap((n) => [n.title, ...n.steps]).join(' '), /undefined|false|\u2014/);
});
