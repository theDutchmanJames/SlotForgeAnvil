'use strict';
// The Windows panel's thinking (src/geometry/windowlist.ts): the list for every kind of
// body, the user's answers, both ways with Master Hollow, and changing outlines.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const W: typeof import('../src/geometry/windowlist.ts') = require('../src/geometry/windowlist.ts');
const { createHistory, decodeProjectFile, encodeProjectFile, newProject, restore, snapshot }: typeof import('../src/project.ts') = require('../src/project.ts');
type Vec2 = import('../src/geometry/types.ts').Vec2;
type Vec3 = import('../src/geometry/types.ts').Vec3;
type Outline = import('../src/geometry/windowlist.ts').Outline;
type PanelSet = import('../src/geometry/windowlist.ts').PanelSet;
type EngineWin = PanelSet['windows'][number];
type BodyNow = import('../src/geometry/windowlist.ts').BodyNow;
type Choices = import('../src/geometry/windowlist.ts').WindowChoices;
type List = import('../src/geometry/windowlist.ts').WindowList;
type Role = import('../src/geometry/trace.ts').WindowRole;

// ------------------------------------------------------------ a made-up answer of the engine
/** A rectangle, its corners at the even points. */
const rect = (at: Vec3, across: Vec3, up: Vec3, w: number, h: number): Vec3[] =>
  [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([x, y]) => [0, 1, 2].map((k) => at[k]! + (across[k]! * x! * w) / 2 + (up[k]! * y! * h) / 2) as Vec3);
const GLASS = { v: [0, -20, 20, 5, -20, 20, 0, -20, 25], t: [0, 1, 2] };
function win(id: string, role: Role, name: string, at: Vec3, more: Partial<EngineWin> = {}): EngineWin {
  const side = Math.abs(at[1]) < 1 ? 'centre' : at[1] < 0 ? 'left' : 'right';
  const normal: Vec3 = side !== 'centre' ? [0, Math.sign(at[1]), 0] : role === 'windscreen' ? [-0.6, 0, 0.8] : role === 'rear' ? [0.6, 0, 0.8] : [0, 0, 1];
  const up: Vec3 = side !== 'centre' ? [0, 0, 1] : [normal[2], 0, -normal[0]];
  const points = side !== 'centre' ? rect(at, [1, 0, 0], up, 16, 8) : rect(at, [0, 1, 0], up, 24, 10);
  return { id, role, name, side, sure: true, kind: 'pane', loop: points, normal, centre: at, area: 128, step: 0.4, size: side === 'centre' ? 26 : 18, slope: 80, clean: { points, rounds: points.map((_, i) => (i % 2 ? 0 : 1)), doubt: [], within: 0.98, sure: true }, glass: GLASS, ...more };
}
const pair = (n: number, name: string, x: number, more: Partial<EngineWin> = {}) => [win(`side${n}-`, 'side', name, [x, -20, 25], { twin: `side${n}+`, ...more }), win(`side${n}+`, 'side', name, [x, 20, 25], { twin: `side${n}-`, ...more })];
const screen = () => win('screen', 'windscreen', 'Windscreen', [-20, 0, 28]), rear = () => win('rear', 'rear', 'Rear window', [32, 0, 28]);
const setOf = (windows: EngineWin[], more: Partial<PanelSet> = {}): PanelSet => ({ windows, openCar: false, missing: [], notes: [], others: [], strips: [], kept: [], usual: { strip: 0.7 }, ...more });
const skoda = (more: Partial<PanelSet> = {}) => setOf([screen(), rear(), ...pair(1, 'Front side window', -5), ...pair(2, 'Rear side window', 14)], more);
const roof = () => win('roof', 'roof', 'Roof window', [5, 0, 37], { sure: false, why: 'It lies in the roof, so it may be a sunroof.' });
const louvres = () => setOf([screen(), roof(), ...pair(1, 'Front side window', -5), ...pair(2, 'Rear side window', 14)], { missing: ['rear'] });

const SOLID: BodyNow = { hollow: false }, HOLLOW: BodyNow = { hollow: true };
const ALL = ['screen', 'rear', 'side1-', 'side1+', 'side2-', 'side2+'];
const mastered = (ids: string[], closed: string[] = []): BodyNow => ({ hollow: true, master: { windows: [...ids.map((id) => ({ id, name: id, opened: true })), ...closed.map((id) => ({ id, name: id, opened: false, why: 'It was not wanted.' }))], strip: null, keepStrips: [] } });
const by = (l: List, key: string) => {
  const w = l.windows.find((x) => x.key === key);
  assert.ok(w, `${key} in ${l.windows.map((x) => x.key)}`);
  return w;
};
const lineOf = (l: { bold: string; text: string } | null) => (l ? [l.bold, l.text].filter(Boolean).join(' ') : '');
const marks = (l: List) => W.listRows(l).map((r) => `${r.mark} ${r.name}${r.right ? ` (${r.right})` : ''}`);
const none = W.newChoices();
/** The body after the red button did what the list asks. */
const built = (l: List, set: PanelSet, c: Choices = l.choices): List => {
  const p = W.windowPlan(l);
  return W.windowList(set, c, { ...l.body, step: p.step });
};

// ------------------------------------------------------------ the bodies in the pictures
test('while Anvil looks there is a list to show, and nothing to press', () => {
  const l = W.windowList(null, null, SOLID);
  assert.equal(l.kind, 'looking');
  assert.match(W.headLine(l).bold, /^Looking for the windows/);
  assert.deepEqual([W.nextStep(l).kind, W.nextStep(l).red, W.listRows(l), W.windowPlan(l).again, W.stepWindows(l)], ['busy', false, [], false, []]);
});

test('solid body: every window ticked, a pair is one, and the red button goes to Master Hollow', () => {
  const l = W.windowList(skoda(), null, SOLID);
  assert.equal(lineOf(W.headLine(l)), '4 windows found. Nothing is cut yet.');
  assert.deepEqual(marks(l), ['tick Windscreen', 'tick Rear window', 'tick Front side window (both sides)', 'tick Rear side window (both sides)']);
  assert.ok(W.listRows(l).every((r) => r.checked && r.page && !r.buttons.length));
  assert.deepEqual(W.nextStep(l), { kind: 'master', text: 'Go to Master Hollow', red: true, hint: { bold: 'The body is still solid.', text: 'Master Hollow makes it hollow and opens these 4 windows.' } });
  assert.equal(lineOf(W.viewLine(l)), 'Is the blue glass right? Click a window to change it.');
  assert.deepEqual(by(l, 'side1-').ids, { left: 'side1-', right: 'side1+' });
  assert.deepEqual(W.stepWindows(l), [], 'an open window in a solid body waits for Hollow');
  assert.deepEqual(W.masterWindows(l), { openWindows: true, windowsOff: [], windowsOn: [], strip: null, keepStrips: [] });
  assert.equal(l.usualStrip, 0.7);
});

test('the glass of both sides is there, also when the engine gave one side only', () => {
  const set = skoda();
  delete set.windows.find((w) => w.id === 'side1+')!.glass;
  const g = by(W.windowList(set, null, SOLID), 'side1-').glass;
  assert.deepEqual(g.map((x) => x.side), ['left', 'right']);
  assert.deepEqual(g[1]!.mesh.v.slice(0, 3), [0, 20, 20]);
  assert.deepEqual(g[1]!.mesh.t, [0, 2, 1], 'turned round, so it still faces out');
});

test('hollow, not cut: Cut 4 windows; after that they are open and Glass is next', () => {
  const set = skoda(), l = W.windowList(set, null, HOLLOW);
  assert.equal(lineOf(W.headLine(l)), '4 windows found. Nothing is cut yet.');
  assert.deepEqual([W.nextStep(l).kind, W.nextStep(l).text, W.nextStep(l).hint], ['cut', 'Cut 4 windows', null]);
  const p = W.windowPlan(l);
  assert.deepEqual(p.step.map((s) => [s.id, s.state, s.mirror, s.openedBy, s.glass]), [['screen', 'open', false, undefined, 'inside'], ['rear', 'open', false, undefined, 'inside'], ['side1-', 'open', true, undefined, 'inside'], ['side2-', 'open', true, undefined, 'inside']]);
  assert.deepEqual([p.again, p.stepChanged, p.open.length], [false, true, 4]);
  const done = built(l, set);
  assert.equal(lineOf(W.headLine(done)), 'All 4 windows are open. Nothing left to cut.');
  assert.deepEqual([W.nextStep(done).kind, W.nextStep(done).text, W.windowPlan(done).stepChanged], ['glass', 'Go on to Glass', false]);
  assert.equal(W.masterNote(done), '', 'Master Hollow did not cut them');
});

test('already open by Master Hollow: green ticks, nothing to cut, and they are passed on as open', () => {
  const l = W.windowList(skoda(), null, mastered(ALL));
  assert.equal(lineOf(W.headLine(l)), 'All 4 windows are open. Nothing left to cut.');
  assert.deepEqual(marks(l), ['open Windscreen (open)', 'open Rear window (open)', 'open Front side window (open, both sides)', 'open Rear side window (open, both sides)']);
  assert.equal(W.nextStep(l).text, 'Go on to Glass');
  assert.match(W.masterNote(l), /^Master Hollow cut them\./);
  assert.equal(lineOf(W.viewLine(l)), 'These windows are open. Click one to change it.');
  assert.ok(W.stepWindows(l).every((s) => s.openedBy === 'master' && s.state === 'open'));
  const p = W.windowPlan(l);
  assert.deepEqual([p.again, p.open.length, p.stepChanged], [false, 0, true], 'only the step has to hear of them');
});

test('a shell that came with holes is open as it is', () => {
  const set = setOf([screen(), rear()].map((w) => ({ ...w, kind: 'opening' as const })));
  const l = W.windowList(set, null, HOLLOW);
  assert.equal(lineOf(W.headLine(l)), 'All 2 windows are open. Nothing left to cut.');
  assert.equal(W.nextStep(l).kind, 'glass');
  assert.equal(W.windowPlan(l).open.length, 0);
  // Another shape there: still to cut, and the step hears of the old hole, which is closed first.
  const h = by(l, 'rear'), other = W.growOutline(h.outline!, -0.5).outline;
  const n = W.windowList(set, W.doneEdit(l, h, { ...W.startEdit(h), outline: other }), HOLLOW), cut = W.stepWindows(n).find((s) => s.id === 'rear')!;
  assert.equal(W.nextStep(n).text, 'Cut 1 window');
  assert.deepEqual([cut.state, cut.was!.points, cut.was!.corners!.length], ['open', h.found!.points, 8]);
  assert.equal(W.stepWindows(l).some((s) => s.was), false);
  assert.equal(by(built(n, set), 'rear').done, true);
  // Painted: the hole gets a pane.
  const c = W.doneEdit(l, by(l, 'rear'), { ...W.startEdit(by(l, 'rear')), make: 'painted' });
  const q = W.windowList(set, c, HOLLOW);
  assert.equal(W.stepWindows(q).find((s) => s.id === 'rear')!.state, 'fill');
  assert.equal(W.nextStep(q).text, 'Paint 1 window');
  assert.equal(W.makeChoices(by(l, 'rear'))[1]!.text, 'Close it, painted');
});

test('open car: a quiet offer, nothing to answer, and on without windows', () => {
  const set = setOf([], { openCar: true });
  const l = W.windowList(set, null, HOLLOW);
  assert.equal(lineOf(W.headLine(l)), 'This is an open car. It has no roof, so it needs no side or rear windows.');
  const [r] = W.listRows(l);
  assert.deepEqual([W.listRows(l).length, r!.mark, r!.name, r!.right, r!.text, r!.buttons.map((b) => b.text)], [1, 'none', 'Does it have a windscreen?', '', '', ['Add one']]);
  assert.equal(W.toCheck(l), 0, 'nothing amber');
  assert.deepEqual(W.nextStep(l), { kind: 'next', text: 'Go on without windows', red: true, hint: null });
  assert.equal(lineOf(W.viewLine(l)), 'Open car. The cockpit is not a window: Anvil leaves it as it is.');
  // A solid one goes on too: there is no window to open.
  assert.equal(W.nextStep(W.windowList(set, null, SOLID)).text, 'Go on without windows');
});

test('smooth body: a question for each place, nothing guessed; a ready shape answers one', () => {
  const set = setOf([]), l = W.windowList(set, null, SOLID);
  assert.equal(l.kind, 'smooth');
  assert.equal(lineOf(W.headLine(l)), 'No window lines on this body. So Anvil cannot see where the windows go.');
  assert.deepEqual(W.listRows(l).map((r) => [r.mark, r.name, r.right, r.buttons.map((b) => b.act)]), [['?', 'Windscreen', 'not found', ['put', 'none']], ['?', 'Rear window', 'not found', ['put', 'none']], ['?', 'Side windows', 'not found', ['put', 'none']]]);
  assert.deepEqual(W.nextStep(l), { kind: 'next', text: 'Go on without windows', red: false, hint: { bold: '', text: 'Nothing is cut where you have not put a window.' } });
  const { choices, key } = W.addWindow(l, { outline: W.readyOutline('side', [5, -20, 25], [0, -1, 0.1], [124, 55, 36]), from: 'shape', place: 'side' });
  const m = W.windowList(set, choices, SOLID), w = by(m, key);
  assert.deepEqual([w.name, w.sides, w.from, w.own, w.state], ['Side window', 'both', 'shape', true, 'ticked']);
  assert.equal(lineOf(W.headLine(m)), '1 window, 2 to check. Nothing is cut yet.');
  assert.equal(W.nextStep(m).kind, 'master');
  assert.match(W.nextStep(m).hint!.text, /opens the blue window\.$/);
  // Master Hollow cannot make it: the Windows step does, right after it.
  assert.deepEqual(W.masterWindows(m).windowsOn, []);
  assert.deepEqual(W.stepWindows(m, 'master').map((s) => [s.id, s.mirror, s.openedBy]), [[key, true, undefined]]);
  const h = W.windowList(set, choices, HOLLOW);
  assert.equal(W.nextStep(h).text, 'Cut 1 window');
  assert.equal(W.nextStep(built(h, set)).kind, 'glass');
});

// ------------------------------------------------------------ suggestions on a smooth body
const guessed = (w: EngineWin): EngineWin => ({ ...w, id: `guess-${w.id}`, ...(w.twin ? { twin: `guess-${w.twin}` } : {}) });
const GUESSES = [screen(), rear(), ...pair(1, 'Front side window', -8), ...pair(2, 'Rear side window', 14)].map(guessed);
const smooth = (guesses = GUESSES, more: Partial<PanelSet> = {}) => setOf([], { missing: ['windscreen', 'side', 'rear'], guesses, usual: { strip: 0.7, guessPillar: 2.2 }, ...more });

test('smooth body: amber suggestions, none of them cut or told to Master Hollow before an answer', () => {
  for (const body of [SOLID, HOLLOW]) {
    const l = W.windowList(smooth(), null, body);
    assert.equal(lineOf(W.headLine(l)), 'No window lines on this body. These are suggestions: drag them to fit.');
    assert.deepEqual(marks(l), ['? Windscreen (suggested)', '? Rear window (suggested)', '? Front side window (both sides)', '? Rear side window (both sides)']);
    assert.ok(W.listRows(l).every((r) => r.buttons.map((b) => b.text).join() === 'Use it,Change it,Has none' && !r.checked));
    assert.equal(lineOf(W.viewLine(l)), 'Four windows need your answer. Amber glass stays closed until you say so.');
    assert.deepEqual([W.toCheck(l), W.openGuesses(l).length, l.guessing], [4, 4, { pillar: true, sides: true, usual: 2.2 }]);
    assert.deepEqual([W.stepWindows(l, 'master'), W.masterWindows(l).openWindows, W.masterWindows(l).windowsOn, W.masterWindows(l).windowsOff, W.notForMaster(l), W.windowPlan(l).stepChanged], [[], false, [], [], {}, false]);
    assert.deepEqual(W.nextStep(l), { kind: 'next', text: 'Go on without windows', red: false, hint: { bold: '', text: 'Amber windows stay closed.' } });
    assert.deepEqual(by(l, 'guess-side1-').glass.map((g) => g.side), ['left', 'right']);
  }
});

test('Use it: an ordinary ticked window with the same outline and name; the others stay amber', () => {
  const set = smooth(), l = W.windowList(set, null, SOLID), { choices, key } = W.useGuess(l, by(l, 'guess-side1-'));
  const m = W.windowList(set, choices, SOLID), w = by(m, key);
  assert.deepEqual([w.name, w.sides, w.from, w.own, w.guess, w.state], ['Front side window', 'both', 'guess', true, false, 'ticked']);
  assert.ok(W.sameOutline(w.outline, by(l, 'guess-side1-').outline));
  assert.equal(m.windows.some((x) => x.key === 'guess-side1-'), false);
  assert.equal(lineOf(W.headLine(m)), '1 window, 3 to check. Nothing is cut yet.');
  assert.match(W.nextStep(m).hint!.text, /opens the blue window\.$/);
  assert.deepEqual(W.stepWindows(m, 'master').map((s) => [s.id, s.mirror, s.state]), [[key, true, 'open']]);
  // Master Hollow's own switch is on for it, or nothing would be opened with the Hollow.
  assert.deepEqual([W.masterWindows(m).openWindows, W.stepWithMaster(m, W.masterWindows(m).openWindows).length], [true, 1]);
  // Unticked it does not come back in amber; removed it does.
  assert.equal(W.openGuesses(W.windowList(set, W.tickWindow(choices, w, false), SOLID)).length, 3);
  assert.deepEqual(W.removeWindow(m, w), none);
  // Dragged far off its place, painted, or on a car made bigger: still the same one.
  const far = W.doneEdit(m, w, { ...W.startEdit(w), make: 'painted', outline: W.moveOutline(w.outline!, [0, 30]).outline });
  assert.equal(W.openGuesses(W.windowList(set, far, SOLID)).length, 3);
  assert.deepEqual(W.scaleChoices(far, 2).windows[0]!.guess, far.windows[0]!.guess!.map((v) => 2 * v));
});

test('Use all: every open suggestion, and not the refused one', () => {
  const set = smooth(), l = W.windowList(set, null, HOLLOW);
  const m = W.windowList(set, W.guessHasNone(l, by(l, 'guess-rear')), HOLLOW), all = W.windowList(set, W.useAllGuesses(m), HOLLOW);
  assert.deepEqual(marks(all), ['tick Windscreen', 'tick Front side window (both sides)', 'tick Rear side window (both sides)', 'none Rear window (has none)']);
  assert.deepEqual([W.toCheck(all), W.nextStep(all).text, W.nextStep(built(all, set)).kind, all.guessing.sides], [0, 'Cut 3 windows', 'glass', false]);
});

test('Has none, and taking it back, for one suggestion', () => {
  const set = smooth(), l = W.windowList(set, null, SOLID);
  for (const key of ['guess-screen', 'guess-side2-']) {
    const m = W.windowList(set, W.guessHasNone(l, by(l, key)), SOLID), r = W.listRows(m).at(-1)!;
    assert.deepEqual([r.key, r.mark, r.right, r.page, r.buttons.map((b) => b.act), W.toCheck(m)], [key, 'none', 'has none', false, ['some'], 3]);
    assert.deepEqual(W.guessHasNone(m, by(m, key), false), none);
  }
  // Asked for one window a side then: that one is new, so it is a question. With three, the hindmost is still the refused one.
  const c = W.guessHasNone(l, by(l, 'guess-side2-')), open = (...w: EngineWin[]) => W.openGuesses(W.windowList(smooth(w.map(guessed)), c, SOLID)).map((x) => x.key);
  assert.deepEqual(open(...pair(1, 'Side window', 11, { size: 40 })), ['guess-side1-']);
  assert.deepEqual(open(...pair(1, 'Front side window', -14, { size: 13 }), ...pair(2, 'Middle side window', 1, { size: 13 }), ...pair(3, 'Rear side window', 17, { size: 11 })), ['guess-side1-', 'guess-side2-']);
  // Said of the whole side before: it holds for each of them.
  assert.equal(W.openGuesses(W.windowList(set, W.placeHasNone(none, 'side'), SOLID)).length, 2);
  // A car that then gives no suggestion there does not ask again.
  assert.equal(by(W.windowList(smooth([]), W.guessHasNone(l, by(l, 'guess-screen')), SOLID), 'place:windscreen').state, 'none');
});

test('a place without a suggestion keeps its card; a window of the user\'s own takes the place of one', () => {
  const set = smooth(GUESSES.filter((g) => g.role === 'windscreen')), l = W.windowList(set, null, SOLID);
  assert.deepEqual(W.listRows(l).map((r) => [r.name, r.buttons.map((b) => b.act).join()]), [['Windscreen', 'use,change,none'], ['Rear window', 'put,none'], ['Side windows', 'put,none']]);
  assert.equal(l.guessing.sides, false);
  const full = W.windowList(smooth(), null, SOLID), { choices } = W.addWindow(full, { outline: W.readyOutline('side', [-6, -20, 25], [0, -1, 0], [124, 55, 36]), from: 'shape', role: 'side' });
  assert.deepEqual(choices.windows.map((w) => w.id), ['own1'], 'nothing is said about the suggestion under it');
  assert.deepEqual(W.openGuesses(W.windowList(smooth(), choices, SOLID)).map((w) => w.key), ['guess-screen', 'guess-rear', 'guess-side2-']);
});

test('another car with one place not found: today\'s card, with the suggestion behind Put one on', () => {
  const found = setOf([screen(), rear()], { missing: ['side'], guesses: GUESSES.filter((g) => g.role === 'side') }), l = W.windowList(found, null, HOLLOW);
  assert.deepEqual([marks(l)[0], W.openGuesses(l).length, l.guesses.map((g) => g.key)], ['! Side windows (not found)', 0, ['guess-side1-', 'guess-side2-']]);
  // With one used, the other of that place is asked too.
  const m = W.windowList(found, W.useGuess(l, l.guesses[0]!).choices, HOLLOW);
  assert.deepEqual([marks(m)[0], m.windows.some((w) => w.key === 'place:side'), W.stepWindows(m).length], ['? Rear side window (both sides)', false, 3]);
  // An open car: nothing amber, whatever the engine says.
  const open = W.windowList(setOf([], { openCar: true, guesses: GUESSES }), null, SOLID);
  assert.deepEqual([W.toCheck(open), open.guesses, open.guessing.pillar], [0, [], false]);
});

test('pillar width and side windows a side: asked of the engine, saved, and there to take back', () => {
  let c = W.setGuessing(W.setGuessing(none, { pillar: 3 }), { sides: 3 });
  assert.deepEqual(W.finderSettings(c), { keepStrips: [], guessPillar: 3, guessSides: 3 });
  assert.deepEqual(W.cleanChoices(JSON.parse(JSON.stringify(c))), c);
  assert.deepEqual(W.windowList(smooth([]), c, SOLID).guessing, { pillar: true, sides: true, usual: 2.2 });
  c = W.setGuessing(W.setGuessing(c, { pillar: null }), { sides: 7 });
  assert.deepEqual([c, W.setGuessing(none, { pillar: -1 })], [none, none]);
});

test('the answers to suggestions are saved, and each is one undo step', () => {
  const set = smooth();
  let p = newProject('car.stl', new Uint8Array(200).buffer, { front: '-x', up: '+z' });
  const h = createHistory(), was: (Choices | null)[] = [], say = (f: (l: List) => Choices) => { was.push(p.windows ?? null); h.push(snapshot(p)); p = { ...p, windows: W.cleanChoices(f(W.windowList(set, p.windows, SOLID))) }; };
  say((l) => W.useGuess(l, by(l, 'guess-screen')).choices);
  say((l) => W.guessHasNone(l, by(l, 'guess-side2-')));
  say((l) => W.guessHasNone(l, by(l, 'guess-rear')));
  say((l) => W.setGuessing(l.choices, { pillar: 2.5 }));
  say((l) => W.useAllGuesses(l));
  const back = decodeProjectFile(encodeProjectFile(p)), l = W.windowList(set, back.windows, SOLID);
  assert.deepEqual(back.windows, p.windows);
  assert.deepEqual(marks(l), ['tick Windscreen', 'tick Front side window (both sides)', 'none Rear window (has none)', 'none Rear side window (has none)']);
  while (was.length) assert.deepEqual((p = restore(p, h.undo(snapshot(p))!)).windows ?? null, was.pop());
});

// ------------------------------------------------------------ answers
test('unsure and missing stand on top in amber, and nothing amber is cut without an answer', () => {
  for (const body of [SOLID, HOLLOW]) {
    const l = W.windowList(louvres(), null, body);
    assert.equal(lineOf(W.headLine(l)), '3 windows found, 2 to check. Nothing is cut yet.');
    const [a, b] = W.listRows(l);
    assert.deepEqual([a!.mark, a!.name, a!.right, a!.text, a!.buttons.map((x) => x.text), a!.checked], ['?', 'Roof window', 'not sure', 'It lies in the roof, so it may be a sunroof.', ['It is a window', 'It is not'], false]);
    assert.deepEqual([b!.mark, b!.name, b!.right, b!.buttons.map((x) => x.text)], ['!', 'Rear window', 'not found', ['Click it', 'Put one on', 'Has none']]);
    assert.equal(lineOf(W.viewLine(l)), 'Two windows need your answer. Amber glass stays closed until you say so.');
    assert.deepEqual(W.masterWindows(l).windowsOn, []);
    assert.ok(!W.stepWindows(l, 'master').some((s) => s.id === 'roof'));
    if (body.hollow) assert.deepEqual([W.nextStep(l).text, W.nextStep(l).hint!.text], ['Cut 3 windows', 'Amber windows stay closed.']);
    else assert.equal(W.nextStep(l).hint!.text, 'Master Hollow makes it hollow and opens the 3 blue windows.');
  }
});

test('yes, no and has none', () => {
  const set = louvres(), l = W.windowList(set, null, SOLID);
  const yes = W.windowList(set, W.answerWindow(none, by(l, 'roof'), true), SOLID);
  assert.deepEqual([by(yes, 'roof').state, W.masterWindows(yes).windowsOn, W.toCheck(yes)], ['ticked', ['roof'], 1]);
  const no = W.windowList(set, W.answerWindow(yes.choices, by(yes, 'roof'), false), SOLID);
  assert.deepEqual([by(no, 'roof').state, W.masterWindows(no).windowsOn, W.masterWindows(no).windowsOff], ['off', [], ['roof']]);
  const all = W.windowList(set, W.placeHasNone(no.choices, 'rear'), SOLID);
  assert.equal(W.toCheck(all), 0);
  assert.equal(lineOf(W.headLine(all)), '4 windows found, 3 ticked. Nothing is cut yet.');
  assert.deepEqual(none, W.newChoices(), 'the choices given are never changed');
});

test('a found window is unticked and ticked again without leaving a trace', () => {
  const set = skoda(), l = W.windowList(set, null, SOLID);
  const off = W.windowList(set, W.tickWindow(none, by(l, 'side1-'), false), SOLID);
  assert.deepEqual(W.masterWindows(off).windowsOff, ['side1-', 'side1+']);
  assert.match(W.nextStep(off).hint!.text, /these 3 windows/);
  assert.deepEqual(W.tickWindow(off.choices, by(off, 'side1-'), true), none);
  assert.deepEqual(W.removeWindow(l, by(l, 'rear')), none, 'a found one cannot be removed');
});

test('a window seen without a clear edge is said, and waits for an answer', () => {
  const blur = rear();
  blur.clean = { points: [], rounds: [], doubt: [], within: 0, sure: false };
  const set = setOf([screen(), blur]), l = W.windowList(set, null, HOLLOW), r = W.listRows(l)[0]!;
  assert.deepEqual([r.name, r.mark, r.right, r.buttons.map((b) => b.act)], ['Rear window', '!', 'edge not clear', ['click', 'put', 'no']]);
  assert.deepEqual([W.masterWindows(l).windowsOff, W.stepWindows(l).map((s) => s.id)], [['rear'], ['screen']]);
  const { choices } = W.addWindow(l, { outline: W.readyOutline('rear', [32, 0, 28], [0.6, 0, 0.8], [124, 55, 36]), from: 'shape', place: 'rear' });
  const m = W.windowList(set, choices, HOLLOW);
  assert.deepEqual([W.toCheck(m), W.stepWindows(m).map((s) => s.id)], [0, ['screen', 'own1']]);
});

test('a missed window clicked on the car fills its place, whatever the edge is called', () => {
  const set = louvres(), l = W.windowList(set, null, HOLLOW);
  const edge = { ...rear(), id: undefined, role: 'windscreen' as Role, name: 'Windscreen' };
  const { choices, key } = W.useEdge(l, edge, { place: 'rear' })!;
  const m = W.windowList(set, choices, HOLLOW), w = by(m, key);
  assert.deepEqual([w.name, w.role, w.from, w.sides, W.toCheck(m)], ['Rear window', 'rear', 'click', 'centre', 1]);
  assert.equal(W.useEdge(l, { ...edge, clean: { points: [], rounds: [], doubt: [], within: 0, sure: false } }), null);
  // A click on one that is in the list already gives a yes to it, not a second one.
  const again = W.useEdge(l, roof())!;
  assert.equal(again.key, 'roof');
  assert.equal(W.windowList(set, again.choices, HOLLOW).windows.length, l.windows.length);
});

test('a window put over a found one takes its place; removing it is possible', () => {
  const set = skoda(), l = W.windowList(set, null, HOLLOW);
  const { choices, key } = W.addWindow(l, { outline: W.outlineOfEdge(rear())!, from: 'corners', bounds: { min: [-62, -27, 0], size: [124, 55, 36] } });
  const m = W.windowList(set, choices, HOLLOW);
  assert.deepEqual([by(m, 'rear').state, by(m, key).name, W.stepWindows(m).length], ['off', 'Rear window', 4]);
  assert.deepEqual([marks(m).length, lineOf(W.headLine(m))], [4, '4 windows. Nothing is cut yet.'], 'the found one has no line of its own now');
  assert.deepEqual(W.removeWindow(m, by(m, key)), none, 'and is back when the other goes');
  const two = W.addWindow(m, { outline: W.moveOutline(W.outlineOfEdge(rear())!, [0, 40]).outline, from: 'corners', role: 'rear' });
  assert.equal(two.key, 'own2');
  assert.equal(two.choices.windows.at(-1)!.name, 'Rear window 2');
});

test('a new window is named by its place on the car, not by the way a louvre leans', () => {
  const car = { min: [-62, -27, 0] as Vec3, size: [124, 55, 36] as Vec3 };
  const facing = (x: number, normal: Vec3): Outline => ({ points: rect([x, 0, 28], [0, 1, 0], [1, 0, 0], 20, 10), rounds: Array(8).fill(0), normal });
  assert.equal(W.roleFor(facing(-20, [-0.6, 0, 0.8]), car), 'windscreen');
  assert.equal(W.roleFor(facing(32, [0.6, 0, 0.8]), car), 'rear');
  assert.equal(W.roleFor(facing(32, [-0.5, 0, 0.8]), car), 'rear', 'a slat that faces forward');
  assert.equal(W.roleFor(facing(4, [0, 0, 1]), car), 'roof');
  assert.equal(W.roleFor(facing(-45, [-0.1, 0, 0.99]), car), 'other', 'the bonnet');
  const second = W.addWindow(W.windowList(skoda(), null, SOLID), { outline: facing(-45, [-0.5, 0, 0.8]), from: 'corners', bounds: car });
  assert.equal(second.choices.windows.at(-1)!.name, 'Window', 'a car has one windscreen');
  assert.equal(W.roleFor(facing(4, [0.1, -0.9, 0.3]), car), 'side');
});

// ------------------------------------------------------------ both ways with Master Hollow
test('painted, left and changed windows are the Windows step\'s; Master Hollow keeps off them', () => {
  const set = skoda();
  let l = W.windowList(set, null, SOLID);
  const edit = (key: string, change: Partial<import('../src/geometry/windowlist.ts').WindowDraft>) => {
    const w = by(l, key);
    l = W.windowList(set, W.doneEdit(l, w, { ...W.startEdit(w), ...change }), SOLID);
  };
  edit('rear', { make: 'painted' });
  edit('screen', { make: 'leave' });
  edit('side1-', { outline: W.moveCorner(by(l, 'side1-').outline!, 0, [-14, 21]).outline });
  assert.ok(by(l, 'side1-').changed);
  assert.deepEqual(W.masterWindows(l).windowsOff.sort(), ['rear', 'screen', 'side1+', 'side1-']);
  assert.deepEqual(Object.keys(W.notForMaster(l)).sort(), ['rear', 'screen', 'side1+', 'side1-']);
  // On the solid body only what is painted (or left) can be made now.
  assert.deepEqual(W.stepWindows(l).map((s) => [s.id, s.state]), [['screen', 'solid'], ['rear', 'recess']]);
  assert.match(W.nextStep(l).hint!.text, /opens these 2 windows\. The painted one stays closed\.$/);
  // Together with Master Hollow: its own passed on, the others cut or painted.
  const step = W.stepWindows(l, 'master');
  assert.deepEqual(step.map((s) => [s.id, s.state, s.openedBy ?? '']), [['screen', 'solid', ''], ['rear', 'recess', ''], ['side1-', 'open', ''], ['side2-', 'open', 'master']]);
  const after = W.windowList(set, l.choices, { ...mastered(['side2-', 'side2+'], ['screen', 'rear', 'side1-', 'side1+']), step });
  assert.deepEqual([W.windowPlan(after).again, W.windowPlan(after).stepChanged, W.nextStep(after).kind], [false, false, 'glass']);
  assert.equal(lineOf(W.headLine(after)), '2 windows open, 1 painted. Nothing left to cut.');
  assert.deepEqual(marks(after), ['tick Windscreen (left as it is)', 'open Rear window (painted)', 'open Front side window (open, both sides)', 'open Rear side window (open, both sides)']);
});

test('changing one Master Hollow opened: it runs again with that window closed, then the step cuts the new shape', () => {
  const set = skoda(), l = W.windowList(set, null, { ...mastered(ALL), step: W.stepWindows(W.windowList(set, null, SOLID), 'master') });
  assert.equal(W.windowPlan(l).stepChanged, false);
  const w = by(l, 'side2-'), d = W.startEdit(w);
  d.outline = W.bendSide(d.outline, 2, 1).outline;
  const m = W.windowList(set, W.doneEdit(l, w, d), l.body), p = W.windowPlan(m);
  assert.deepEqual([p.again, p.step.find((s) => s.id === 'side2-')!.openedBy, p.step.filter((s) => s.openedBy).length], [true, undefined, 3]);
  assert.deepEqual(W.masterWindows(m).windowsOff, ['side2-', 'side2+']);
  assert.deepEqual([W.nextStep(m).kind, W.nextStep(m).text], ['again', 'Run Master Hollow again']);
  // Unticked, painted and glass on the outside ask for the same.
  assert.ok(W.windowPlan(W.windowList(set, W.tickWindow(l.choices, by(l, 'rear'), false), l.body)).again);
  for (const change of [{ make: 'painted' as const }, { make: 'leave' as const }, { seat: { glass: 'flush' as const } }]) assert.ok(W.windowPlan(W.windowList(set, W.doneEdit(l, by(l, 'rear'), { ...W.startEdit(by(l, 'rear')), ...change }), l.body)).again, JSON.stringify(change));
  // A name does not.
  const named = W.windowList(set, W.doneEdit(l, by(l, 'rear'), { ...W.startEdit(by(l, 'rear')), name: 'Hatch' }), l.body);
  assert.deepEqual([by(named, 'rear').name, W.windowPlan(named).again, W.windowPlan(named).stepChanged, W.nextStep(named).kind], ['Hatch', false, true, 'glass']);
});

test('one Master Hollow could not open is cut by the step, with the reason in the list', () => {
  const set = skoda(), l = W.windowList(set, null, mastered(ALL.filter((x) => x !== 'rear'), ['rear']));
  assert.deepEqual([W.nextStep(l).text, W.windowPlan(l).again], ['Cut 1 window', false]);
  assert.equal(lineOf(W.headLine(l)), '3 windows open. 1 still to cut.');
  assert.equal(W.listRows(l).find((r) => r.key === 'rear')!.text, 'It was not wanted.');
  // Half a pair: one side passed on, the other cut in its own place.
  const half = W.windowList(set, null, mastered(ALL.filter((x) => x !== 'side1+')));
  const s = W.stepWindows(half).filter((x) => x.id.startsWith('side1'));
  assert.deepEqual(s.map((x) => [x.id, x.openedBy, x.mirror, Math.sign(x.points[0]![1]), x.normal[1]]), [['side1-', 'master', false, -1, -1], ['side1-/right', undefined, false, 1, 1]]);
  assert.equal(W.nextStep(half).text, 'Cut 1 window');
  assert.equal(W.nextStep(built(half, set)).kind, 'glass');
});

test('the ticks set in Master Hollow come back, and give Master Hollow the same again', () => {
  const set = louvres(), l = W.windowList(set, null, SOLID);
  const p = { openWindows: true, windowsOff: ['screen', 'side1+'], windowsOn: ['roof'], strip: 0.4, keepStrips: ['strip1'] };
  const c = W.readMaster(l, p), m = W.windowList(set, c, SOLID);
  assert.deepEqual([by(m, 'screen').state, by(m, 'roof').state, by(m, 'side1-').sides, by(m, 'side2-').sides], ['off', 'ticked', 'left', 'both']);
  assert.deepEqual(W.masterWindows(m), p);
  assert.deepEqual(W.readMaster(m, W.masterWindows(m)), c, 'nothing changes on the way round');
  // Ticked back on there.
  const back = W.windowList(set, W.readMaster(m, { ...p, windowsOff: ['roof'], windowsOn: [], strip: null, keepStrips: [] }), SOLID);
  assert.deepEqual([by(back, 'screen').state, by(back, 'side1-').sides, by(back, 'roof').state], ['ticked', 'both', 'off']);
  // Off altogether says nothing about one window.
  assert.deepEqual(W.readMaster(l, { openWindows: false, windowsOff: ['screen'] }), none);
});

test('coming back from Master Hollow leaves unanswered and changed windows alone', () => {
  const set = louvres(), l = W.windowList(set, null, SOLID);
  assert.deepEqual(W.readMaster(l, W.masterWindows(l)), none);
  const w = by(l, 'side1-'), c = W.doneEdit(l, w, { ...W.startEdit(w), make: 'painted' }), m = W.windowList(set, c, SOLID);
  assert.deepEqual(W.readMaster(m, W.masterWindows(m)), c);
  // An unsure one it opened was ticked there.
  const o = W.windowList(set, null, mastered(['screen', 'roof', 'side1-', 'side1+', 'side2-', 'side2+']));
  assert.deepEqual([by(o, 'roof').state, by(o, 'roof').done, W.windowPlan(o).again], ['ticked', true, false]);
});

test('one side only: the other side stays closed, also when both were found', () => {
  const set = skoda(), l = W.windowList(set, null, SOLID), w = by(l, 'side1-');
  const right = W.windowList(set, W.doneEdit(l, w, { ...W.startEdit(w), sides: 'right' }), HOLLOW);
  assert.deepEqual(W.masterWindows(right).windowsOff, ['side1-']);
  const s = W.stepWindows(right).find((x) => x.id === 'side1-')!;
  assert.deepEqual([s.mirror, s.points.every((p) => p[1] > 0), s.normal[1]], [false, true, 1]);
  assert.deepEqual(by(right, 'side1-').glass.map((g) => g.side), ['right']);
  assert.ok(marks(right).includes('tick Front side window (right only)'));
  // Found on one side and wanted on both: Master Hollow does the one, the step the other.
  const lone = setOf([win('side1-', 'side', 'Side window', [0, -20, 25])]), a = W.windowList(lone, null, SOLID);
  assert.equal(by(a, 'side1-').sides, 'left');
  const both = W.windowList(lone, W.doneEdit(a, by(a, 'side1-'), { ...W.startEdit(by(a, 'side1-')), sides: 'both' }), SOLID);
  assert.deepEqual(W.stepWindows(both, 'master').map((x) => [x.id, x.openedBy]), [['side1-', 'master'], ['side1-/right', undefined]]);
});

test('glass on the outside for all: Master Hollow leaves the windows to the step', () => {
  const l = W.windowList(skoda(), W.setSits(none, 'flush'), SOLID);
  assert.equal(W.masterWindows(l).windowsOff.length, 6);
  assert.ok(W.stepWindows(l, 'master').every((s) => s.glass === 'flush' && !s.openedBy));
});

test('an unticked window that the step had cut is closed again', () => {
  const set = skoda(), l = built(W.windowList(set, null, HOLLOW), set);
  const m = W.windowList(set, W.tickWindow(none, by(l, 'rear'), false), l.body);
  assert.deepEqual([W.nextStep(m).kind, W.nextStep(m).text], ['cut', 'Close 1 window']);
  assert.equal(W.windowPlan(m).step.length, 3);
  // Cut, paint and close at once.
  let c = W.tickWindow(none, by(l, 'rear'), false);
  c = W.doneEdit({ ...l, choices: c }, by(l, 'screen'), { ...W.startEdit(by(l, 'screen')), make: 'painted' });
  c = W.addWindow(W.windowList(set, c, l.body), { outline: W.readyOutline('round', [40, -20, 25], [0, -1, 0], [124, 55, 36]), from: 'shape' }).choices;
  assert.equal(W.nextStep(W.windowList(set, c, l.body)).text, 'Cut 1 window, paint 1 and close 1');
});

// ------------------------------------------------------------ strips, lamps, ids that shift
test('the thin strip: one line for both sides, kept by id, and Master Hollow hears of it', () => {
  const strip = (id: string, y: number, more = {}) => ({ id, windows: [y < 0 ? 'side1-' : 'side1+'], width: 0.6, points: rect([-10, y, 25], [1, 0, 0], [0, 0, 1], 0.6, 8), ...more });
  const l = W.windowList(skoda({ strips: [strip('a', -20), strip('b', 20)] }), null, SOLID);
  assert.deepEqual(l.strips.map((s) => [s.ids, s.points.length, s.window]), [[['a', 'b'], 2, 'side1-']]);
  assert.equal(W.stripNote(l, l.strips[0]!), 'The thin strip in the front side window (0.6 mm, white on the car) will be cut away too.');
  // The engine's own pair: one id, both windows.
  const both = strip('strip1', -20, { windows: ['side1-', 'side1+'], sides: 'both', glass: GLASS }), set = skoda({ strips: [both] });
  const e = W.windowList(set, null, SOLID);
  assert.deepEqual([e.strips.length, e.strips[0]!.points.length, e.strips[0]!.points[1]![0]![1]], [1, 2, 20]);
  const c = W.keepStrip(none, e.strips[0]!.ids);
  const kept = W.windowList(skoda({ kept: [both] }), c, SOLID);
  assert.deepEqual([kept.strips, kept.kept.map((s) => s.ids), W.masterWindows(kept).keepStrips], [[], [['strip1']], ['strip1']]);
  assert.deepEqual(W.keepStrip(c, ['strip1'], false), none);
  assert.deepEqual([W.finderSettings(null), W.finderSettings(W.setStrip(c, 0))], [{ keepStrips: [] }, { strip: 0, keepStrips: ['strip1'] }], 'none kept is said too, or a click gets what was kept before');
  // Not said for a window that stays closed.
  assert.deepEqual(W.windowList(set, W.tickWindow(none, by(e, 'side1-'), false), SOLID).strips, []);
  // A body Master Hollow made with the strip gone has to be made again.
  assert.equal(W.windowPlan(W.windowList(set, c, mastered(ALL))).again, true);
  assert.equal(W.windowPlan(W.windowList(set, W.setStrip(none, 0.5), mastered(ALL))).again, true);
  assert.equal(W.windowPlan(W.windowList(set, null, mastered(ALL))).again, false);
  // One that opened no window has nothing to make again.
  const shut = W.windowList(set, c, mastered([], ALL));
  assert.deepEqual([W.windowPlan(shut).again, W.nextStep(shut).text], [false, 'Cut 4 windows']);
  // Its line tells what the strip did, in the project's units, so no word of a wiper.
  assert.match(W.stripNote(l, l.strips[0]!, (mm) => `${(mm / 25.4).toFixed(3)} in`), /\(0\.024 in, white/);
  const said = ['Front side window: what stood on the glass, such as a wiper, went with it', 'Windscreen: what stood on the glass, such as a wiper, went with it', 'Rear window (mirrored): a loose piece was left behind', 'Rear window: a loose piece was left behind'];
  assert.deepEqual(W.panelWarnings(e, said), [said[1], said[3]]);
  assert.deepEqual([W.setStrip(none, 0).strip, W.setStrip(none, -1).strip, W.setStrip(none, NaN).strip], [0, null, null]);
});

test('while it is built, or not known to be hollow, the panel does not say what is left to do', () => {
  for (const waiting of ['build', 'look'] as const) {
    const l = W.windowList(skoda(), null, { hollow: false, waiting });
    assert.equal(W.nextStep(l).kind, 'busy');
    assert.doesNotMatch(lineOf(W.headLine(l)) + lineOf(W.nextStep(l).hint), /solid|cut/);
  }
});

test('cut, but the car is still closed behind it: never called open', () => {
  const set = skoda(), l = built(W.windowList(set, null, HOLLOW), set), m = W.windowList(set, null, { ...l.body, shut: ['rear'] });
  assert.equal(lineOf(W.headLine(m)), '3 windows open, 1 still closed.');
  assert.ok(marks(m).includes('! Rear window (still closed)'));
  assert.doesNotMatch(lineOf(W.viewLine(m)), /are open/);
  assert.deepEqual([W.windowPlan(m).open.length, W.nextStep(m).kind], [0, 'glass']);
});

test('painted, but masking tape covered it: never ticked as painted, and the list says why', () => {
  const set = skoda(), l = W.windowList(set, null, HOLLOW), w = by(l, 'rear');
  const c = W.doneEdit(l, w, { ...W.startEdit(w), make: 'painted' }), step = W.stepWindows(W.windowList(set, c, HOLLOW));
  assert.ok(marks(W.windowList(set, c, { ...HOLLOW, step })).includes('open Rear window (painted)'), 'done, as long as nothing says otherwise');
  const said = ['Rear window: masking tape covers it, so it is not painted'];
  const m = W.windowList(set, c, { ...HOLLOW, step, shut: ['rear'], said });
  assert.equal(lineOf(W.headLine(m)), '3 windows open, 1 not painted.');
  assert.ok(marks(m).includes('! Rear window (not painted)'), marks(m).join('\n'));
  assert.equal(W.listRows(m).find((x) => x.key === 'rear')!.text, 'Masking tape covers it, so it is not painted. Take the tape off there.');
  assert.equal(W.viewLine(m).bold, 'Not every window is painted.');
  assert.deepEqual(W.panelWarnings(m, said), [], 'said once');
});

test('a window whose line crosses itself is not cut, and the list says why; what the engine says for both sides is said once', () => {
  const l = W.windowList(skoda(), null, HOLLOW), step = W.stepWindows(l), row = (said: string) => W.listRows(W.windowList(skoda(), null, { ...HOLLOW, step, shut: ['rear'], said: [said] })).find((x) => x.key === 'rear')!.text;
  assert.equal(row('Rear window: the outline crosses itself'), 'Its outline crosses itself, so it is not cut. Draw it again.');
  assert.equal(row('Rear window: its outline has fewer than three points. Draw it again'), 'Its outline is damaged, so it is not cut. Draw it again.');
  assert.deepEqual(W.onceEach(['Side: tape', 'Side (mirrored): tape', 'Side: tape', 'Back: tape']), ['Side: tape', 'Back: tape']);
});

test('Master Hollow with its windows closed passes none on as open', () => {
  const l = W.windowList(skoda(), null, mastered(ALL)), w = by(l, 'rear');
  assert.deepEqual(W.stepWithMaster(l, false), []);
  assert.equal(W.stepWithMaster(l, true).length, 4);
  const p = W.windowList(skoda(), W.doneEdit(l, w, { ...W.startEdit(w), make: 'painted' }), mastered(ALL));
  assert.deepEqual(W.stepWithMaster(p, false).map((s) => [s.id, s.state]), [['rear', 'recess']]);
});

test('Feature layout: a moved and a repeated window are the user\'s own choices, so the panel leaves them', () => {
  const set = skoda(), l = built(W.windowList(set, null, HOLLOW), set), step = l.body.step!, at = step.findIndex((s) => s.id === 'side2-');
  const { arrangeFeatures }: typeof import('../src/editor-operations.ts') = require('../src/editor-operations.ts');
  for (const mode of ['move', 'copy']) {
    const steps = [{ id: 'w', type: 'windows', enabled: true, params: { windows: step } }] as never;
    const now = (arrangeFeatures(steps, 'w', { item: at, mode, count: 1, delta: [mode === 'move' ? 1 : 14, 0, 0] })[0]!.params as { windows: typeof step }).windows;
    const m = W.windowList(set, W.layoutChoices(l, step, now), l.body), p = W.windowPlan(m);
    assert.equal(p.step.length, now.length);
    const shapes = (x: typeof step) => x.map((s) => s.points.map((q) => q.map((v) => v.toFixed(3)).join()).join(' ')).sort();
    assert.deepEqual(shapes(p.step), shapes(now), mode);
    assert.equal(W.nextStep(built(m, set)).kind, 'glass', 'and nothing is left to do');
  }
});

test('answers stay with their window when a kept strip shifts the numbers', () => {
  const l = W.windowList(skoda(), null, SOLID), w = by(l, 'side2-');
  let c = W.doneEdit(l, w, { ...W.startEdit(w), make: 'painted', outline: W.growOutline(w.outline!, 0.5).outline });
  // The front window is two now: the rear side window is number 3.
  const split = setOf([screen(), rear(), ...pair(1, 'Quarter window', -16), ...pair(2, 'Front side window', -4), ...pair(3, 'Rear side window', 14)]);
  const m = W.windowList(split, c, SOLID);
  assert.deepEqual([by(m, 'side3-').make, by(m, 'side3-').changed, by(m, 'side2-').make, by(m, 'side2-').changed], ['painted', true, 'open', false]);
  // An answer for the new number 2 does not take the other's place.
  c = W.tickWindow(c, by(m, 'side2-'), false);
  const n = W.windowList(split, c, SOLID);
  assert.deepEqual([n.choices.windows.length, by(n, 'side3-').make, by(n, 'side2-').state], [2, 'painted', 'off']);
  // A changed window the finder no longer sees stays, as the user's own work.
  const lost = W.windowList(setOf([screen()], { missing: ['rear'] }), c, HOLLOW);
  assert.ok(lost.windows.some((x) => x.changed === false && x.make === 'painted' && x.sides === 'both' && x.outline));
});

test('other shapes: a taken one leaves the list; lamps are for the Lamps panel, those of an older Anvil too', () => {
  const lamp = (y: number) => ({ ...win('', 'headlamp', 'Headlight', [-55, y, 15]), id: undefined, twin: undefined });
  const plate = { ...win('', 'other', 'Other shape', [60, 0, 12]), id: undefined };
  const set = skoda({ others: [lamp(-15), lamp(15), plate] }), l = W.windowList(set, null, HOLLOW);
  assert.deepEqual(l.others.map((o) => o.name), ['Other shape']);
  const { choices, key } = W.useShape(l, l.others[0]!), m = W.windowList(set, choices, HOLLOW);
  assert.deepEqual([m.others.length, by(m, key).name], [0, 'Other shape']);
  assert.equal(W.nextStep(m).text, 'Cut 5 windows');
  const old = structuredClone(choices) as { windows: object[] };
  Object.assign(old.windows.at(-1)!, { lamp: true });
  assert.equal(W.cleanChoices(old)?.windows.length ?? 0, 0);
});

test('a body that changed under a changed outline: amber until it is looked at', () => {
  const set = skoda(), l = W.windowList(set, null, HOLLOW), w = by(l, 'rear');
  const c = W.doneEdit(l, w, { ...W.startEdit(w), outline: W.growOutline(w.outline!, 0.5).outline });
  assert.equal(by(W.windowList(set, c, HOLLOW, { away: { rear: 0.1 } }), 'rear').state, 'ticked');
  const m = W.windowList(set, c, HOLLOW, { away: { rear: 1.2 } }), r = W.listRows(m)[0]!;
  assert.deepEqual([r.name, r.mark, r.text, r.buttons.map((b) => b.act)], ['Rear window', '?', 'The body changed here. Does the window still fit?', ['fits', 'change', 'no']]);
  assert.ok(!W.stepWindows(m).some((s) => s.id === 'rear') && W.masterWindows(m).windowsOff.includes('rear'));
  const fits = W.windowList(set, W.windowFits(c, by(m, 'rear'), by(m, 'rear').outline!), HOLLOW, { away: { rear: 0 } });
  assert.equal(by(fits, 'rear').state, 'ticked');
  // As found it is looked at again by itself: nothing to ask.
  assert.equal(by(W.windowList(set, null, HOLLOW, { away: { rear: 5 } }), 'rear').state, 'ticked');
  // Scale: the outlines go along.
  const big = W.scaleChoices(c, 2).windows[0]!;
  assert.ok(Math.abs(big.outline!.points[0]![0] - 2 * c.windows[0]!.outline!.points[0]![0]) < 1e-3 && Math.abs(big.outline!.rounds[0]! - 2 * c.windows[0]!.outline!.rounds[0]!) < 1e-3);
});

test('changed glass is asked of the engine once and shown on both sides', () => {
  const set = skoda(), l = W.windowList(set, null, SOLID), w = by(l, 'side1-');
  const c = W.doneEdit(l, w, { ...W.startEdit(w), outline: W.bendSide(w.outline!, 0, 0.5).outline });
  const m = W.windowList(set, c, SOLID), have = new Map<string, typeof GLASS>(), ask = W.glassWanted(m, have);
  assert.deepEqual([W.glassWanted(l, have), ask.length, ask[0]!.corners.filter(Boolean).length, by(m, 'side1-').glass], [[], 1, 4, []]);
  have.set(ask[0]!.id, GLASS);
  assert.deepEqual(W.glassWanted(m, have), []);
  assert.deepEqual(by(W.windowList(set, c, SOLID, { glass: have }), 'side1-').glass.map((g) => [g.side, g.mesh.v[1]]), [['left', -20], ['right', 20]]);
});

test('a slim pillar of the car is a quiet line; amber only when the change made it slimmer', () => {
  const near = setOf([...pair(1, 'Front side window', -5), ...pair(2, 'Rear side window', 12.2)]), l = W.windowList(near, null, SOLID), w = by(l, 'side1-');
  const t = W.thinnestTo(l, w)!;
  assert.deepEqual([t.mm.toFixed(1), t.other, t.amber, t.text], ['1.2', 'side2-', false, 'Only 1.2 mm of body between this and the rear side window. Print with care.']);
  const o = W.moveSide(w.outline!, 1, [0.6, 0]).outline;
  assert.deepEqual([W.thinnestTo(l, w, o)!.amber, W.thinnestTo(l, w, W.moveSide(w.outline!, 1, [-1, 0]).outline)], [true, null]);
  assert.match(W.thinnestTo(l, w, W.moveSide(w.outline!, 1, [4, 0]).outline)!.text, /^This window runs into the rear side window/);
  assert.equal(W.thinnestTo(l, w, w.outline, 1), null, 'the limit is a setting');
});

// ------------------------------------------------------------ saved with the project
test('the answers are saved with the project, and each is one undo step', () => {
  const set = louvres();
  let p = newProject('car.stl', new Uint8Array(200).buffer, { front: '-x', up: '+z' });
  assert.equal(decodeProjectFile(encodeProjectFile(p)).windows, null);
  const h = createHistory(), say = (f: (l: List) => Choices) => { h.push(snapshot(p)); p = { ...p, windows: f(W.windowList(set, p.windows, SOLID)) }; };
  say((l) => W.answerWindow(l.choices, by(l, 'roof'), true));
  say((l) => W.useEdge(l, { ...rear(), id: undefined }, { place: 'rear' })!.choices);
  say((l) => W.doneEdit(l, by(l, 'side1-'), { ...W.startEdit(by(l, 'side1-')), make: 'painted', name: 'Door', outline: W.roundAll(by(l, 'side1-').outline!, 2).outline, seat: { glass: 'flush', depth: 0.2 } }));
  say((l) => W.setStrip(W.keepStrip(l.choices, ['strip1']), 0.5));
  const back = decodeProjectFile(encodeProjectFile(p));
  assert.deepEqual(back.windows, p.windows);
  assert.deepEqual(W.stepWindows(W.windowList(set, back.windows, HOLLOW)), W.stepWindows(W.windowList(set, p.windows, HOLLOW)));
  p = restore(p, h.undo(snapshot(p))!);
  assert.deepEqual([p.windows!.strip, p.windows!.keepStrips, p.windows!.windows.length], [null, [], 3]);
  p = restore(p, h.undo(snapshot(p))!);
  assert.equal(p.windows!.windows.some((w) => w.name === 'Door'), false, 'the whole change in one step');
  p = restore(p, h.undo(snapshot(p))!);
  p = restore(p, h.undo(snapshot(p))!);
  assert.equal(p.windows, null);
  p = restore(p, h.redo(snapshot(p))!);
  assert.equal(p.windows!.windows[0]!.tick, true);
});

test('damaged answers in a file are left out, the good ones stay', () => {
  const l = W.windowList(skoda(), null, SOLID), good = W.answerWindow(none, by(l, 'rear'), false).windows[0]!;
  const c = W.cleanChoices({ windows: [good, null, { id: 3 }, { ...good, at: [1, 'x', 2] }, { ...good, id: 'own1', own: true, tick: true }, { ...good, id: 'screen', make: 'explode', tick: 'yes' }, { ...good, id: 'side1-', role: 'side', outline: { points: [[0, 0, 0]], normal: [0, 1, 0] }, make: 'painted' }], none: ['rear', 'boot', 'rear'], strip: -3, keepStrips: ['a', 4], sits: 'under' })!;
  assert.deepEqual([c.windows.map((w) => w.id), c.windows[1]!.outline, c.none, c.strip, c.keepStrips, c.sits], [['rear', 'side1-'], undefined, ['rear'], null, ['a'], 'inside']);
  for (const x of [null, undefined, 7, 'text', [], {}]) assert.equal(W.cleanChoices(x), null);
});

// ------------------------------------------------------------ changing an outline
const FLAT: Outline = { points: rect([0, -20, 25], [1, 0, 0], [0, 0, 1], 16, 8), rounds: Array.from({ length: 8 }, (_, i) => (i % 2 ? 0 : 1)), normal: [0, -1, 0] };
/** The same on a curved, leaning body: across the car, bulging. */
const SCREEN: Outline = (() => {
  const n = [-0.6, 0, 0.8] as Vec3, up = [0.8, 0, 0.6] as Vec3;
  return { points: FLAT.points.map((p) => { const y = p[0], h = p[2] - 25, b = -(y * y) / 60; return [0, 1, 2].map((k) => (k === 1 ? y : 0) + up[k]! * h + n[k]! * b) as Vec3; }), rounds: [...FLAT.rounds], normal: n };
})();
const flatOf = (o: Outline) => { const f = W.planeOf(o.normal); return o.points.map(f.flat); };
const close = (a: readonly number[], b: readonly number[], by = 1e-3) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]!) <= by);
const area = (o: Outline) => { const f = W.planeOf(o.normal), l = W.outlineCurve(o, 0.1).map(f.flat); return Math.abs(l.reduce((a, p, i) => { const q = l[(i + 1) % l.length]!; return a + (p[0] * q[1] - q[0] * p[1]) / 2; }, 0)); };
const refused = (e: { outline: Outline; refused?: string }, o: Outline, why: RegExp) => { assert.match(e.refused ?? 'done', why); assert.equal(e.outline, o, 'the outline comes back as it was'); };
const fineEdit = (e: { outline: Outline; refused?: string }) => { assert.equal(e.refused, undefined); assert.ok(W.outlineOk(e.outline)); return e.outline; };

test('the plane is as you see it square on: up is up, on both sides and over the car', () => {
  assert.ok(close(W.planeOf([0, -1, 0]).u, [1, 0, 0]) && close(W.planeOf([0, -1, 0]).v, [0, 0, 1]));
  assert.ok(close(W.planeOf([0, 1, 0]).u, [-1, 0, 0]));
  assert.ok(W.planeOf([-0.6, 0, 0.8]).v[2] > 0 && W.planeOf([0.6, 0, 0.8]).v[2] > 0);
  assert.ok(close(W.planeOf([0.0001, 0, 1]).v, W.planeOf([0, 0, 1]).v), 'a flat roof does not flip');
  assert.deepEqual([W.sideName(FLAT, 0), W.sideName(FLAT, 1), W.sideName(FLAT, 2), W.sideName(FLAT, 3)], ['the bottom', 'the rear', 'the top', 'the front']);
  assert.deepEqual([0, 1, 2, 3].map((i) => W.sideName(W.mirrorOutline(FLAT), i)), ['the front', 'the top', 'the rear', 'the bottom'], 'mirrored it runs the other way round');
  assert.deepEqual([W.sideName(SCREEN, 1), W.sideName(SCREEN, 3)].sort(), ['the left', 'the right']);
  const p = W.rayInPlane(FLAT, [3, -100, 26], [0, 1, 0]);
  assert.ok(close(p!, [3, 26]));
  assert.deepEqual([W.rayInPlane(FLAT, [0, -100, 0], [1, 0, 0]), W.rayInPlane(FLAT, [0, 100, 0], [0, 1, 0])], [null, null]);
});

test('move a corner: its two sides follow and keep their form; the rest stays', () => {
  const o = fineEdit(W.bendSide(FLAT, 0, 1)), e = fineEdit(W.moveCorner(o, 0, [-10, 19]));
  assert.ok(close(flatOf(e)[0]!, [-10, 19]));
  for (const i of [2, 3, 4, 5, 6]) assert.ok(close(e.points[i]!, o.points[i]!), `point ${i}`);
  assert.ok(close(flatOf(e)[7]!, [-9, 24]), 'a straight side stays straight');
  assert.ok(Math.abs(W.bendOf(e, 0) - Math.hypot(18, 2) / 16) < 0.01, 'the bend grows with its side');
  refused(W.moveCorner(FLAT, 0, [12, 40]), FLAT, /cross itself/);
  refused(W.moveCorner(FLAT, 0, [8.1, 21]), FLAT, /come together/);
  refused(W.moveCorner(FLAT, 0, [NaN, 0]), FLAT, /no place/);
  refused(W.moveCorner(FLAT, 9, [0, 0]), FLAT, /no such/);
  // Pulled in to the corner across it: two slivers are no window. A dent that leaves room is.
  refused(W.moveCorner(FLAT, 0, [7, 28]), FLAT, /too narrow/);
  fineEdit(W.moveCorner(FLAT, 0, [2, 25]));
  // Right on the opposite side it would touch itself.
  assert.ok(W.moveCorner(FLAT, 0, [2, 29]).refused);
});

test('move a side: square to itself, with its two corners', () => {
  const e = fineEdit(W.moveSide(FLAT, 2, [5, 2]));
  assert.ok(close(flatOf(e)[4]!, [8, 31]) && close(flatOf(e)[6]!, [-8, 31]) && close(flatOf(e)[5]!, [0, 31]), 'the drag along the side does not count');
  assert.ok(close(e.points[0]!, FLAT.points[0]!));
  refused(W.moveSide(FLAT, 2, [0, -8.5]), FLAT, /cross itself/);
  assert.ok(W.moveSide(FLAT, 2, [0, -8]).refused);
  refused(W.moveSide(FLAT, -1, [0, 1]), FLAT, /no such/);
});

test('bend a side, by its knob or typed, and straighten it', () => {
  const out = fineEdit(W.bendSide(FLAT, 2, 1.5));
  assert.equal(W.bendOf(out, 2), 1.5);
  assert.ok(close(flatOf(out)[5]!, [0, 30.5]));
  assert.ok(area(out) > area(FLAT));
  const inn = fineEdit(W.bendTo(out, 2, [3, 28]));
  assert.ok(Math.abs(W.bendOf(inn, 2) + 1) < 2e-3 && area(inn) < area(FLAT));
  assert.equal(W.bendOf(fineEdit(W.straightenSide(inn, 2)), 2), 0);
  // The same way out whichever way round the outline runs.
  const m = W.mirrorOutline(FLAT);
  for (let i = 0; i < 4; i++) assert.ok(area(fineEdit(W.bendSide(m, i, 1))) > area(m) && area(fineEdit(W.bendSide(FLAT, i, 1))) > area(FLAT));
  refused(W.bendSide(FLAT, 2, -9), FLAT, /cross itself/);
  refused(W.bendSide(FLAT, 2, Infinity), FLAT, /no place/);
  assert.equal(W.bendOf(FLAT, 12), 0);
});

test('a new corner on a side does not change the outline, and going back gives the same', () => {
  const o = fineEdit(W.roundAll(W.bendSide(FLAT, 2, 1.5).outline, 0)), e = fineEdit(W.addCorner(o, 2));
  assert.equal(W.cornerCount(e), 5);
  assert.ok(close(flatOf(e)[6]!, [0, 30.5]));
  assert.ok(Math.abs(area(e) - area(o)) < 0.02);
  const curve = W.outlineCurve(o, 0.05);
  for (const p of W.outlineCurve(e, 0.3)) assert.ok(Math.min(...curve.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]))) < 0.05);
  assert.ok(W.sameOutline(fineEdit(W.removeCorner(e, 3)), o, 0.01));
  // Where the side was clicked.
  const at = fineEdit(W.addCorner(FLAT, 0, [-4, 20]));
  assert.ok(close(flatOf(at)[2]!, [-4, 21], 0.1));
  refused(W.addCorner(FLAT, 4), FLAT, /no such/);
});

test('remove a corner: one straight side in its place, never fewer than three', () => {
  const e = fineEdit(W.removeCorner(FLAT, 1));
  assert.deepEqual([W.cornerCount(e), W.bendOf(e, 0)], [3, 0]);
  assert.ok(Math.abs(area(fineEdit(W.roundAll(e, 0))) - 64) < 0.1);
  refused(W.removeCorner(e, 0), e, /at least 3 corners/);
  const first = fineEdit(W.removeCorner(FLAT, 0));
  assert.ok(close(first.points[0]!, FLAT.points[2]!) && W.bendOf(first, 2) === 0, 'also the first one');
  // The last corner between two that would run through the others.
  const dart = fineEdit(W.moveCorner(FLAT, 0, [4, 27]));
  assert.ok(W.removeCorner(dart, 2).refused, 'turned inside out');
});

test('round one corner, or all alike, up to what fits', () => {
  const one = fineEdit(W.roundCorner(FLAT, 2, 2.5));
  assert.deepEqual(one.rounds, [1, 0, 1, 0, 2.5, 0, 1, 0]);
  const most = W.mostRound(FLAT, 2);
  assert.equal(most, 3.76);
  assert.equal(fineEdit(W.roundCorner(FLAT, 2, 50)).rounds[4], most);
  assert.equal(fineEdit(W.roundCorner(FLAT, 2, -1)).rounds[4], 0);
  assert.deepEqual(fineEdit(W.roundAll(one, 0.5)).rounds, [0.5, 0, 0.5, 0, 0.5, 0, 0.5, 0]);
  assert.ok(area(fineEdit(W.roundAll(FLAT, 3))) < area(FLAT));
  refused(W.roundCorner(FLAT, 2, NaN), FLAT, /no size/);
  refused(W.roundCorner(FLAT, 7, 1), FLAT, /no such/);
});

test('bigger and smaller: every side by the same distance, there and back', () => {
  const o = fineEdit(W.bendSide(FLAT, 2, 1)), big = fineEdit(W.growOutline(o, 0.5)), P = flatOf(big);
  assert.ok(close(P[0]!, [-8.5, 20.5]) && close(P[1]!, [0, 20.5]) && close(P[5]!, [0, 30.5], 0.02), JSON.stringify(P));
  const curve = W.outlineCurve({ ...o, rounds: o.rounds.map(() => 0) }, 0.05), away = W.outlineCurve({ ...big, rounds: big.rounds.map(() => 0) }, 0.5).map((p) => Math.min(...curve.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]))));
  assert.ok(Math.min(...away) > 0.44 && Math.max(...away) < 0.8, `${Math.min(...away)} to ${Math.max(...away)}`);
  assert.ok(Math.abs(big.rounds[0]! - 1.5) < 0.01, 'a round corner grows with it');
  assert.ok(W.sameOutline(fineEdit(W.growOutline(big, -0.5)), o, 0.03));
  assert.ok(area(fineEdit(W.growOutline(W.mirrorOutline(o), 0.5))) > area(o), 'also on the other side');
  refused(W.growOutline(FLAT, -4.2), FLAT, /too small/);
  let s = FLAT, n = 0;
  for (; n < 100; n++) { const e = W.growOutline(s, -0.25); if (e.refused) break; s = e.outline; }
  assert.ok(n > 10 && n < 17 && W.outlineOk(s), `${n} times smaller`);
});

test('drag the whole window; a curved one keeps its curve', () => {
  const e = fineEdit(W.moveOutline(SCREEN, [2, 1])), f = W.planeOf(SCREEN.normal);
  assert.ok(e.points.every((p, i) => close(f.flat(p), [f.flat(SCREEN.points[i]!)[0] + 2, f.flat(SCREEN.points[i]!)[1] + 1], 2e-3)));
  const depth = (o: Outline) => { const h = o.points.map((p) => p[0] * f.n[0] + p[2] * f.n[2]); return Math.max(...h) - Math.min(...h); };
  assert.ok(Math.abs(depth(e) - depth(SCREEN)) < 0.02 && depth(SCREEN) > 0.9);
  // A change of one corner leaves every other point on the body.
  const c = fineEdit(W.moveCorner(SCREEN, 1, [f.flat(SCREEN.points[2]!)[0] * 1.05, f.flat(SCREEN.points[2]!)[1]]));
  for (const i of [0, 4, 5, 6, 7]) assert.ok(close(c.points[i]!, SCREEN.points[i]!, 2e-3));
  assert.ok(Math.abs(depth(fineEdit(W.addCorner(SCREEN, 0))) - depth(SCREEN)) < 0.02);
});

test('any row of edits gives a proper outline or is refused', () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (const from of [FLAT, SCREEN, W.mirrorOutline(FLAT)]) {
    let o = from, no = 0;
    for (let i = 0; i < 250; i++) {
      const n = W.cornerCount(o), k = Math.floor(((rnd() + 1) / 2) * n) % n, p = flatOf(o)[2 * k]!, by: Vec2 = [rnd() * 6, rnd() * 6];
      const e = [() => W.moveCorner(o, k, [p[0] + by[0], p[1] + by[1]]), () => W.moveSide(o, k, by), () => W.bendSide(o, k, by[0]), () => W.addCorner(o, k), () => W.removeCorner(o, k), () => W.roundCorner(o, k, by[0]), () => W.growOutline(o, by[0] / 4), () => W.straightenSide(o, k)][i % 8]!();
      if (e.refused) no++, assert.equal(e.outline, o);
      assert.ok(W.outlineOk(e.outline), `edit ${i} (${i % 8})`);
      o = e.outline;
    }
    assert.ok(no > 5 && no < 200, `${no} refused`);
  }
});

test('click the corners: refused where it would cross, straight and sharp when finished', () => {
  const clicks: Vec3[] = [[0, -20, 20], [10, -20, 20], [10, -20, 28], [2, -20, 29]];
  let l: Vec3[] = [];
  for (const p of clicks) { const r = W.clickCorner(l, p, [0, -1, 0]); assert.equal(r.refused, undefined); l = r.points; }
  assert.equal(l.length, 4);
  assert.match(W.clickCorner(l, [5, -20, 15], [0, -1, 0]).refused!, /cross itself/);
  assert.match(W.clickCorner(l, [2.1, -20, 29], [0, -1, 0]).refused!, /come together/);
  assert.match(W.finishCorners(l.slice(0, 2), [0, -1, 0]).refused!, /at least 3/);
  const o = W.finishCorners(l, [0.1, -1, 0.1]).outline!;
  assert.deepEqual([W.cornerCount(o), o.rounds.every((r) => r === 0), o.normal.map((x) => x + 0)], [4, true, [0, -1, 0]]);
  for (let i = 0; i < 4; i++) assert.equal(W.bendOf(o, i), 0);
  fineEdit(W.bendSide(o, 1, 1));
  // Clicked the other way round: it faces out all the same.
  assert.ok(close(W.finishCorners([...l].reverse(), [0, -1, 0]).outline!.normal, [0, -1, 0]));
  // The last side, back to the first corner, may not cross either.
  assert.match(W.finishCorners([[0, -20, 20], [10, -20, 20], [10, -20, 28], [5, -20, 26], [4, -20, 18]], [0, -1, 0]).refused!, /cross itself/);
});

test('the lie of a ready shape comes from the body under all of it, not from the slat that was clicked', () => {
  // Louvres over a rear window that leans 30 degrees back from flat: each a step of 1 mm.
  const roof = (y: number, x: number): Vec3 => { const down = x * Math.tan(Math.PI / 6); return [x, y, 30 - down + 0.5 * ((down % 1) + 1) % 1]; };
  const pts = Array.from({ length: 80 }, (_, i) => roof(((i % 9) - 4) * 3, (i * 7) % 23));
  const n = W.facingThrough(pts, [1, 0, 0]);
  assert.ok(n[0] * 0.5 + n[2] * Math.cos(Math.PI / 6) > 0.995, `${n}`);
  assert.deepEqual(W.facingThrough([[0, 0, 0], [1, 0, 0]], [0, 0, 2]), [0, 0, 1], 'too little to go by');
});

test('ready shapes: proper, the right way up, round is round', () => {
  const size: Vec3 = [124, 55, 36], at = { windscreen: [[-20, 3, 28], [-0.6, 0, 0.8]], side: [[0, -20, 25], [0.1, -0.95, 0.2]], rear: [[32, 0, 28], [0.5, 0, 0.8]], round: [[30, 20, 25], [0, 1, 0]], lamp: [[-60, -18, 15], [-1, 0, 0.1]] } as Record<string, [Vec3, Vec3]>;
  for (const kind of W.READY_KINDS) {
    const o = W.readyOutline(kind, ...at[kind]!, size);
    assert.ok(W.outlineOk(o), kind);
    assert.ok(o.normal.reduce((d, x, k) => d + x * at[kind]![1][k]!, 0) > 0.9, `${kind} faces out`);
    if (kind === 'windscreen' || kind === 'side' || kind === 'rear') {
      const p = flatOf(o);
      assert.ok(Math.abs(p[4]![0] - p[6]![0]) < Math.abs(p[2]![0] - p[0]![0]) && p[4]![1] > p[2]![1], `${kind}: narrower at the top`);
    }
  }
  assert.ok(Math.abs(W.readyOutline('windscreen', ...at.windscreen!, size).points.reduce((s, p) => s + p[1], 0)) < 1e-3, 'put on the middle of the car');
  const r = W.outlineCurve(W.readyOutline('round', ...at.round!, size), 0.2).map((p) => Math.hypot(p[0] - 30, p[2] - 25));
  assert.ok(Math.max(...r) - Math.min(...r) < 0.15, `${Math.min(...r)} to ${Math.max(...r)}`);
});

test('an edit is a copy: nothing is saved without a change, and back to the found shape is no change', () => {
  const set = skoda(), l = W.windowList(set, null, SOLID), w = by(l, 'side1-'), d = W.startEdit(w), was = JSON.stringify(l);
  d.outline = W.growOutline(d.outline, 0.5).outline;
  assert.equal(JSON.stringify(l), was);
  assert.ok(W.editChanged(w, d) && !W.editChanged(w, W.startEdit(w)));
  assert.deepEqual(W.doneEdit(l, w, W.startEdit(w)), none);
  const c = W.doneEdit(l, w, d), m = W.windowList(set, c, SOLID), again = by(m, 'side1-');
  assert.ok(again.changed && W.sameOutline(again.found, w.outline));
  // "Follow the edge in the model".
  const back = W.windowList(set, W.doneEdit(m, again, { ...W.startEdit(again), outline: again.found! }), SOLID);
  assert.equal(by(back, 'side1-').changed, false);
  assert.deepEqual(W.masterWindows(back).windowsOff, []);
  // Changing an unsure one is a yes to it.
  const u = W.windowList(louvres(), null, SOLID), r = by(u, 'roof');
  const yes = W.windowList(louvres(), W.doneEdit(u, r, { ...W.startEdit(r), outline: W.growOutline(r.outline!, -0.5).outline }), SOLID);
  assert.deepEqual([by(yes, 'roof').state, W.masterWindows(yes).windowsOff], ['ticked', ['roof']]);
});

test('mirrored outlines: twice is the same again, and a corner stays first', () => {
  const o = fineEdit(W.roundCorner(W.bendSide(FLAT, 1, 0.8).outline, 1, 2)), m = W.mirrorOutline(o);
  assert.ok(W.outlineOk(m) && m.points.every((p) => p[1] > 0) && m.normal[1] === 1);
  assert.ok(W.sameOutline(W.mirrorOutline(m), o, 1e-9));
  assert.ok(close(m.points[0]!, [o.points[0]![0], 20, o.points[0]![2]]));
  assert.deepEqual([W.outlineOn(o, 'left'), W.outlineOn(o, 'centre'), W.homeSide(m)], [o, o, 'right']);
  assert.ok(Math.abs(area(m) - area(o)) < 1e-6);
});

test('a window put partly beside the car: one clear message, and it is not cut', () => {
  const set = skoda(), l = W.windowList(set, null, HOLLOW), w = by(l, 'rear');
  const c = W.doneEdit(l, w, { ...W.startEdit(w), outline: W.growOutline(w.outline!, 0.5).outline });
  const off = W.windowList(set, c, HOLLOW, { away: { rear: 9 }, offCar: new Set(['rear']) }), r = W.listRows(off)[0]!;
  assert.deepEqual([r.name, r.mark, r.right, r.text, r.buttons.map((b) => b.act)], ['Rear window', '?', 'off the car', 'Part of it lies beside the car, so it is not cut. Drag it onto the car.', ['change', 'no']]);
  assert.ok(!W.stepWindows(off).some((s) => s.id === 'rear'));
  // The cut itself found no body there: the list says it, and the panel's notes do not say it again in other words.
  const said = ['Rear window: the outline is not on the body. Move it, or remove it', 'Windscreen: something else'], step = W.stepWindows(W.windowList(set, c, HOLLOW));
  const shut = W.windowList(set, c, { ...HOLLOW, step, shut: ['rear'], said });
  assert.equal(W.listRows(shut).find((x) => x.key === 'rear')!.text, 'Part of it lies beside the car, so it is not cut. Drag it onto the car.');
  assert.deepEqual(W.panelWarnings(shut, said), ['Windscreen: something else']);
});

test('a smaller window within a hole the model has lies on the car: that hole is closed first', () => {
  const l = W.windowList(skoda(), null, HOLLOW), w = { ...by(l, 'rear'), hole: true }, rim = w.found!;
  const line = (o: Outline) => W.outlineCurve(o, 0.5), left = (o: Outline, hole: Outline | null) => W.onBodyOf(line(o), hole).length;
  const small = W.growOutline(rim, -1).outline, big = W.growOutline(rim, 1).outline, all = line(big).length;
  assert.deepEqual([W.holeUnder(l, w), W.holeUnder(l, { ...w, hole: false })], [rim, null]);
  assert.deepEqual([left(small, rim), left(small, null), left(big, rim)], [0, line(small).length, all], 'only what lies outside it has to lie on the body');
  const apart = W.moveOutline(rim, [2, 0]).outline, some = left(apart, rim);
  assert.ok(some > 0 && some < line(apart).length, 'dragged partly out of it, that part');
  const off = { ...small, points: small.points.map((p) => p.map((v, k) => v + 20 * rim.normal[k]!) as Vec3) };
  assert.equal(left(off, rim), line(off).length, 'far above the car is not on it');
  assert.equal(W.onBodyOf(line(W.mirrorOutline(small)), rim).length === 0, Math.abs(w.centre[1]) < 0.5);
});

test('a new name, or each half by itself, is nothing to build', () => {
  const l = W.windowList(skoda(), null, HOLLOW), w = by(l, 'screen'), now = (d: Partial<ReturnType<typeof W.startEdit>>) => W.windowList(skoda(), W.doneEdit(l, w, { ...W.startEdit(w), ...d }), HOLLOW);
  assert.deepEqual([{ name: 'Front glass' }, { apart: true }, { make: 'leave' as const }, { band: true }, { outline: W.growOutline(w.outline!, -0.5).outline }].map((d) => W.sameCut(l, now(d))), [true, true, false, false, false]);
});

test('an outline that was laid on the body after it was changed again, or undone, is laid wherever it is kept', () => {
  const was = by(W.windowList(skoda(), null, HOLLOW), 'screen').outline!, at = W.planeOf(was.normal).flat(was.points[0]!);
  const let1 = W.moveCorner(was, 0, [at[0], at[1] + 1]).outline, moved = let1.points.map((p, i) => Math.hypot(...p.map((v, k) => v - was.points[i]![k]!)) > 0.01);
  const laid = { ...let1, points: let1.points.map((p, i) => (moved[i] ? p.map((v, k) => v - 0.7 * was.normal[k]!) : p) as Vec3) };
  assert.equal(W.withLaid(was, let1, laid), was, 'what it was before stays');
  assert.deepEqual(W.withLaid(structuredClone(let1), let1, laid).points, laid.points, 'taken back and done again');
  const round = W.withLaid({ ...let1, rounds: let1.rounds.map((r) => r / 2) }, let1, laid);
  assert.deepEqual([round.points, round.rounds], [laid.points, let1.rounds.map((r) => r / 2)], 'rounded meanwhile');
  const next = W.moveCorner(let1, 2, W.planeOf(was.normal).flat(let1.points[4]!).map((v) => v * 0.95) as Vec2).outline, both2 = W.withLaid(next, let1, laid);
  assert.deepEqual([both2.points[0], both2.points[4]], [laid.points[0], next.points[4]], 'another corner dragged meanwhile');
});

// ------------------------------------------------------------ both halves of a window in the middle
const mirroredBy = (a: Outline, b: Outline = a) => Math.max(...a.points.map(([x, y, z]) => Math.min(...b.points.map((q) => Math.hypot(q[0] - x, q[1] + y, q[2] - z)))));
/** A windscreen, a little bent, with four corners. */
const shield = (): Outline => W.readyOutline('windscreen', [-20, 0, 28], [-0.6, 0, 0.8], [124, 55, 36]);
const both = (o: Outline, i: number, how: (o: Outline, i: number) => import('../src/geometry/windowlist.ts').Edit, moved = true) => {
  const h = W.asHalves(o, i);
  assert.ok(h, 'it has two halves');
  return { h, e: W.bothHalves(h, how(h.outline, h.i >> 1), moved) };
};

test('both halves: any corner or side of a windscreen changed, and the other half is its mirror image', () => {
  const o = shield(), f = W.planeOf(o.normal);
  assert.ok(W.inMiddle(o) && mirroredBy(o) < 0.001);
  assert.ok(W.sameOutline(W.sameHalves(o, 'left'), o, 0.001) && W.sameOutline(W.sameHalves(o, 'right'), o, 0.001), 'one that is alike stays as it is, its corners in the same order');
  for (let k = 0; k < 4; k++) {
    const at = f.flat(o.points[2 * k]!), to: Vec2 = [at[0] * 0.9, at[1] + 1.2];
    const { h, e } = both(o, 2 * k, (q, i) => W.moveCorner(q, i, to));
    assert.equal(e.refused, undefined);
    assert.equal(h.i, 2 * k, 'numbered as before');
    const now = f.flat(e.outline.points[2 * k]!);
    assert.ok(Math.hypot(now[0] - to[0], now[1] - to[1]) < 0.01, 'it is where it was dragged to');
    assert.ok(mirroredBy(e.outline) < 0.01);
    assert.equal(e.outline.points.filter((p, i) => i % 2 === 0 && Math.hypot(...p.map((v, x) => v - o.points[i]![x]!)) > 0.5).length, 2, 'only it and its partner');
    for (const how of [(q: Outline, i: number) => W.moveSide(q, i, [1, 1]), (q: Outline, i: number) => W.bendSide(q, i, 1.5)]) {
      const s = both(o, 2 * k + 1, how).e;
      assert.equal(s.refused, undefined);
      assert.ok(mirroredBy(s.outline) < 0.01);
      assert.ok(!W.sameOutline(s.outline, o, 0.2));
    }
    const r = both(o, 2 * k, (q, i) => W.roundCorner(q, i, 0.7)).e.outline.rounds;
    assert.equal(r.filter((x) => Math.abs(x - 0.7) < 1e-6).length, 2);
  }
  assert.equal(W.bendOf(both(o, 1, (q, i) => W.bendSide(q, i, 1.5)).e.outline, 0), 1.5, 'the bend typed in is the bend there is');
});

test('both halves: corners come and go in twos, and one in the middle stays in the middle', () => {
  const o = shield(), f = W.planeOf(o.normal), side = [1, 3, 5, 7].find((i) => Math.abs(o.points[i]![1]) > 5)!;
  const more = both(o, side, W.addCorner, false).e.outline;
  assert.deepEqual([W.cornerCount(more), mirroredBy(more) < 0.01], [6, true]);
  const less = both(more, 2 * W.cornerAt(more, o.points[side]!), W.removeCorner, false).e.outline;
  assert.deepEqual([W.cornerCount(less), mirroredBy(less) < 0.01], [4, true]);
  assert.match(both(o, 0, W.removeCorner, false).e.refused!, /at least 3 corners/);
  // One in the middle of the top: it goes up and down only, also when a side beside it is moved.
  const top = [1, 3, 5, 7].find((i) => Math.abs(o.points[i]![1]) < 0.01)!, five = both(o, top, W.addCorner, false).e.outline, mid = 2 * W.cornerAt(five, o.points[top]!), h = W.asHalves(five, mid)!;
  assert.deepEqual([W.cornerCount(five), five.points[mid]![1]], [5, 0]);
  const at = f.flat(five.points[mid]!), moved = W.bothHalves(h, W.moveCorner(h.outline, h.i / 2, W.aimFor(h, [at[0] + 2, at[1] + 0.8])));
  assert.deepEqual([moved.refused, moved.outline.points[mid]![1], mirroredBy(moved.outline) < 0.01], [undefined, 0, true]);
  const beside = both(five, mid + 1, (q, i) => W.moveSide(q, i, [0.5, 0.5])).e;
  assert.deepEqual([beside.refused, W.cornerCount(beside.outline), mirroredBy(beside.outline) < 0.01], [undefined, 5, true]);
  // Over the middle of the car: refused, not turned inside out.
  assert.match(both(o, 0, (q, i) => W.moveCorner(q, i, [-f.flat(q.points[2 * i]!)[0] * 0.5, f.flat(q.points[2 * i]!)[1]])).e.refused!, /cross itself/);
});

test('halves that are not alike become so by the first change, from the half that was changed', () => {
  const o = shield(), f = W.planeOf(o.normal), right = [0, 2, 4, 6].find((i) => o.points[i]![1] > 0)!, at = f.flat(o.points[right]!);
  const odd = W.moveCorner(o, right / 2, [at[0] * 0.95, at[1] + 0.6]).outline;
  assert.ok(mirroredBy(odd) > 0.5);
  const left = [0, 2, 4, 6].find((i) => o.points[i]![1] < 0)!;
  const byLeft = both(odd, left, (q, i) => W.roundCorner(q, i, 1)).e.outline, byRight = both(odd, right, (q, i) => W.roundCorner(q, i, 1)).e.outline;
  for (const x of [byLeft, byRight]) assert.ok(mirroredBy(x) < 0.01);
  assert.ok(Math.hypot(...byLeft.points[right]!.map((v, k) => v - o.points[right]![k]!)) < 0.01, 'the left half was as it should be');
  assert.ok(Math.hypot(...byRight.points[right]!.map((v, k) => v - odd.points[right]![k]!)) < 0.01, 'the right half stays, the left one follows');
});

test('two halves only where there are two: not at the side, not far off the middle', () => {
  const side = W.readyOutline('side', [5, -20, 25], [0, -1, 0.1], [124, 55, 36]);
  assert.deepEqual([W.inMiddle(side), W.asHalves(side, 0)], [false, null]);
  const o = shield();
  assert.equal(W.inMiddle({ ...o, points: o.points.map((p) => [p[0], p[1] + 8, p[2]] as Vec3) }), false);
  // Dragged as a whole it stays in the middle, until it is dragged well to one side.
  const u = W.planeOf(o.normal).u[1], near = W.moveInMiddle(o, [1 * u, 2]).outline, far = W.moveInMiddle(o, [9 * u, 2]).outline;
  assert.ok(mirroredBy(near) < 0.01 && !W.sameOutline(near, o, 1));
  assert.equal(W.inMiddle(far), false);
  // A round one clicked close to the middle of the roof stands in the middle.
  assert.ok(mirroredBy(W.readyOutline('round', [5, 0.4, 37], [0, 0.05, 1], [124, 55, 36])) < 0.01);
});

test('each half by itself is an answer of that window, kept with it', () => {
  const l = W.windowList(skoda(), null, HOLLOW), w = by(l, 'screen'), d = W.startEdit(w);
  assert.equal(d.apart, false, 'both halves to start with');
  assert.equal(W.editChanged(w, { ...d, apart: true }), true);
  const c = W.cleanChoices(JSON.parse(JSON.stringify(W.doneEdit(l, w, { ...d, apart: true }))))!;
  assert.deepEqual([c.windows.length, c.windows[0]!.apart], [1, true]);
  const n = W.windowList(skoda(), c, HOLLOW);
  assert.equal(W.startEdit(by(n, 'screen')).apart, true);
  assert.deepEqual(W.stepWindows(n), W.stepWindows(l), 'nothing else is cut for it');
  assert.deepEqual(W.doneEdit(n, by(n, 'screen'), { ...W.startEdit(by(n, 'screen')), apart: false }).windows, [], 'and taken back it leaves no trace');
});

// ------------------------------------------------------------ the raised edge
test('the raised edge: for all, left off or put on for one, and nothing said when it is off', () => {
  const l = W.windowList(skoda(), null, HOLLOW), off = W.stepWindows(l);
  assert.ok(off.every((s) => !('band' in s)));
  assert.deepEqual([W.bandInUse(l), W.hasBand(none, { make: 'open' })], [false, false]);
  const all = W.setSize(none, { band: { width: 0.6, height: 0.25 } }), on = W.windowList(skoda(), all, HOLLOW);
  assert.deepEqual([W.bandInUse(on), W.hasBand(all, { make: 'open' }), W.hasBand(all, { make: 'open', band: false }), W.hasBand(all, { make: 'leave' })], [true, true, false, false]);
  assert.deepEqual(W.stepWindows(on), off, 'the size for all is the step\'s own');
  // Off for one: a change of that window only, so it is made again.
  const now = built(on, skoda()), c = W.doneEdit(now, by(now, 'rear'), { ...W.startEdit(by(now, 'rear')), band: false }), n = W.windowList(skoda(), c, now.body);
  assert.deepEqual(W.stepWindows(n).map((s) => s.band), [undefined, false, undefined, undefined]);
  assert.equal(W.windowPlan(n).stepChanged, true);
  assert.equal(by(n, 'side1-').done, true);
  // On for one, while the others have none: its sizes are still the user's.
  const one = W.doneEdit(l, by(l, 'rear'), { ...W.startEdit(by(l, 'rear')), band: true });
  assert.equal(W.bandInUse(W.windowList(skoda(), one, HOLLOW)), true);
  // Windows Master Hollow opened get it from the step too.
  const m = W.windowList(skoda(), c, mastered(ALL));
  assert.deepEqual(W.stepWindows(m).map((s) => [s.openedBy, s.band]), [['master', undefined], ['master', false], ['master', undefined], ['master', undefined]]);
});

test('the raised edge and its sizes are read back; what cannot be one is left out', () => {
  const said = (band: unknown) => W.cleanChoices({ ...none, sizes: { band } })?.sizes?.band;
  assert.deepEqual([said({ width: 0.8, height: 0.3 }), said({ width: 0.8, height: 0.3, off: true }), said({ width: 9, height: 0.3 }), said({ width: '1', height: 0.3 }), said(null)], [{ width: 0.8, height: 0.3 }, { width: 0.8, height: 0.3, off: true }, undefined, undefined, undefined]);
  const usual = { recess: 0.3, glassThick: 0.6, overlap: 1.5, minWall: 0.6, relief: 0, openSeat: 'lip' as const, seat: null };
  const mine = W.allSizes(usual, { recess: 0.5, band: { width: 0.8, height: 0.3 } }), again = W.allSizes(usual, W.readSizes(JSON.parse(JSON.stringify(mine))));
  assert.ok(W.sameSizes(mine, again) && !W.sameSizes(mine, W.allSizes(usual)));
  assert.ok(W.sameSizes(W.allSizes(usual, { band: { width: 2, height: 1, off: true } }), W.allSizes(usual)), 'off is off, whatever its sizes');
  assert.equal(W.readSizes('x'), null);
});

test('the raised edge in the view: round the glass, as wide and as high as it says', () => {
  const g = { v: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0], t: [0, 1, 2, 0, 2, 3] }, m = W.bandMesh(g, { width: 0.6, height: 0.25 }), at = (k: number) => m.v.filter((_, i) => i % 3 === k);
  assert.deepEqual([0, 1, 2].flatMap((k) => [Math.min(...at(k)), Math.max(...at(k))]).map((v) => Math.round(v * 1000) / 1000), [-0.6, 10.6, -0.6, 10.6, 0, 0.25]);
  assert.equal(m.t.length, 4 * 3 * 6);
});

test('a window without a raised edge is named, with why; a pair is one line', () => {
  const b = (id: string, name: string, part: number, why?: string) => ({ id, name, made: part > 0, part, ...(why ? { why } : {}) });
  assert.deepEqual(W.bandWords([b('screen', 'Windscreen', 1), b('s1', 'Front side window', 0.7, 'edge'), b('s1', 'Front side window (mirrored)', 0.6, 'tape'), b('s2', 'Rear side window', 1), b('s2', 'Rear side window (mirrored)', 0, 'close'), b('rear', 'Rear window', 0, 'solid'), b('roof', 'Roof window', 0, 'new'), b('own1', 'Round window', 0.9, 'tape')]), [
    'Front side window and round window: the raised edge stops where masking tape lies',
    'Rear side window: no raised edge on one side, the next window is too close',
    'Roof window: no raised edge, it did not fit there',
  ]);
  assert.deepEqual(W.bandWords(undefined), []);
});

test('glass that came with corners without a place: those are left out, and no raised edge is drawn from them', () => {
  const whole = { v: [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0], t: [0, 1, 2, 0, 2, 3] }, torn = { v: [0, 0, 0, 10, 0, 0, 10, 10, 0, null, null, null] as number[], t: [0, 1, 2, 0, 2, 3] };
  assert.equal(W.soundGlass(whole), whole);
  const s = W.soundGlass(torn), m = W.mirrorGlass(s);
  assert.deepEqual([s.v, s.t], [[0, 0, 0, 10, 0, 0, 10, 10, 0], [0, 1, 2]]);
  // (Also as the engine sent it, and as it was found with the car.)
  for (const g of [torn, s, m]) assert.deepEqual(W.bandMesh(g, { width: 0.6, height: 0.25 }), { v: [], t: [] });
  assert.deepEqual(W.withSoundGlass([{ id: 'a', glass: torn }, { id: 'b' }]), [{ id: 'a', glass: s }, { id: 'b' }]);
});
