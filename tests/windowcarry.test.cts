'use strict';
// The windows stay when the body changes under them (src/geometry/windowcarry.ts).
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const W: typeof import('../src/geometry/windowlist.ts') = require('../src/geometry/windowlist.ts');
const C: typeof import('../src/geometry/windowcarry.ts') = require('../src/geometry/windowcarry.ts');
type Vec3 = import('../src/geometry/types.ts').Vec3;
type PanelSet = import('../src/geometry/windowlist.ts').PanelSet;
type EngineWin = PanelSet['windows'][number];
type BodyNow = import('../src/geometry/windowlist.ts').BodyNow;
type Choices = import('../src/geometry/windowlist.ts').WindowChoices;
type Role = import('../src/geometry/trace.ts').WindowRole;

const rect = (at: Vec3, across: Vec3, up: Vec3, w: number, h: number): Vec3[] =>
  [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([x, y]) => [0, 1, 2].map((k) => at[k]! + (across[k]! * x! * w) / 2 + (up[k]! * y! * h) / 2) as Vec3);
function win(id: string, role: Role, name: string, at: Vec3, more: Partial<EngineWin> = {}): EngineWin {
  const side = Math.abs(at[1]) < 1 ? 'centre' : at[1] < 0 ? 'left' : 'right';
  const normal: Vec3 = side !== 'centre' ? [0, Math.sign(at[1]), 0] : role === 'windscreen' ? [-0.6, 0, 0.8] : [0.6, 0, 0.8];
  const points = side !== 'centre' ? rect(at, [1, 0, 0], [0, 0, 1], 16, 8) : rect(at, [0, 1, 0], [normal[2], 0, -normal[0]], 24, 10);
  return { id, role, name, side, sure: true, kind: 'pane', loop: points, normal, centre: at, area: 128, step: 0.4, size: side === 'centre' ? 26 : 18, slope: 80, clean: { points, rounds: points.map((_, i) => (i % 2 ? 0 : 1)), doubt: [], within: 0.98, sure: true }, ...more };
}
const pair = (n: number, name: string, x: number, z = 25) => [win(`side${n}-`, 'side', name, [x, -20, z], { twin: `side${n}+` }), win(`side${n}+`, 'side', name, [x, 20, z], { twin: `side${n}-` })];
const setOf = (windows: EngineWin[], more: Partial<PanelSet> = {}): PanelSet => ({ windows, openCar: false, missing: [], notes: [], others: [], strips: [], kept: [], usual: { strip: 0.7 }, ...more });
const screen = (more: Partial<EngineWin> = {}, z = 28) => win('screen', 'windscreen', 'Windscreen', [-20, 0, z], more), rear = () => win('rear', 'rear', 'Rear window', [32, 0, 28]);
const car = () => setOf([screen(), rear(), ...pair(1, 'Side window', 5)]);
const HOLLOW: BodyNow = { hollow: true };
const FLUSH = { sure: false, why: 'It lies flush with the body round it, so it may be a panel.' };

/** The windows of one body, made, then the finder's answer on the next one; the body itself moved by `by`. */
function follow(before: PanelSet, after: PanelSet, choices: Choices | null = null, more: { by?: Vec3; doubt?: string[] } = {}) {
  const was = W.stepWindows(W.windowList(before, choices, HOLLOW)), by = more.by ?? [0, 0, 0];
  const carried = C.toCarry(was).map((window) => {
    const old = C.stepOutline(window);
    return { window, old, outline: C.moveOutlineBy(old, (p) => p.map((v, k) => v + by[k]!) as Vec3), fits: !more.doubt?.includes(window.id) };
  });
  const got = C.carryWindows(W.windowList(after, choices, HOLLOW), was, carried, 'new');
  const list = W.windowList(after, got.choices, HOLLOW);
  return { ...got, was, list, step: W.stepWindows(list) };
}
const ids = (l: { id: string; state?: string }[]) => l.map((w) => `${w.id} ${w.state}`);

test('all found again: nothing is kept in the choices', () => {
  const r = follow(car(), car());
  assert.deepEqual(r.choices.windows, []);
  assert.deepEqual(ids(r.step), ['screen open', 'rear open', 'side1- open']);
});

test('Anvil is no longer sure of an open window: it stays open, without a question when the outline is the same', () => {
  const r = follow(car(), setOf([screen(FLUSH), rear(), ...pair(1, 'Side window', 5)]));
  const w = r.list.windows.find((x) => x.key === 'screen')!;
  assert.deepEqual([w.state, w.check, w.changed, r.ask], ['ticked', false, false, []]);
  assert.deepEqual(ids(r.step), ['screen open', 'rear open', 'side1- open']);
  // Sure of it again on the next body: Anvil's own answer goes.
  const next = follow(setOf([screen(FLUSH), rear()]), car(), r.choices);
  assert.deepEqual(next.choices.windows, []);
});

test('a window made from a suggestion goes along; a suggestion itself never takes the place of a window', () => {
  const guess = (w: EngineWin): EngineWin => ({ ...w, id: `guess-${w.id}` }), smooth = (z: number) => setOf([], { missing: ['windscreen'], guesses: [guess(screen({}, z))] });
  const l = W.windowList(smooth(28), null, HOLLOW), r = follow(smooth(28), smooth(25.5), W.useGuess(l, l.guesses[0]!).choices, { by: [-1, 0, -2.5] });
  assert.deepEqual([ids(r.step), r.ask, W.openGuesses(r.list)], [['own1 open'], [], []]);
  // A found window that Anvil only suggests on the next body stays as it was.
  const lost = follow(car(), setOf([rear(), ...pair(1, 'Side window', 5)], { missing: ['windscreen'], guesses: [guess(screen())] }));
  assert.deepEqual([ids(lost.step).sort(), lost.list.guesses], [['kept-screen open', 'rear open', 'side1- open'], []]);
});

test('Anvil sees no such window any more: it stays by itself, at its place', () => {
  const gone = setOf([rear(), ...pair(1, 'Side window', 5)], { missing: ['windscreen'] });
  const r = follow(car(), gone, null, { by: [-1, 0, -2.5] });
  assert.deepEqual([...ids(r.step)].sort(), ['kept-screen open', 'rear open', 'side1- open']);
  const w = r.list.windows.find((x) => x.role === 'windscreen')!;
  assert.deepEqual([w.name, w.state, w.check, r.ask], ['Windscreen', 'ticked', false, []]);
  assert.ok(Math.abs(w.centre[2] - 25.5) < 0.01);
  assert.ok(!r.list.windows.some((x) => x.key === 'place:windscreen'), 'no question for the place');
  // Again: it stays, and does not pile up.
  const again = follow(gone, gone, r.choices);
  assert.equal(again.choices.windows.length, 1);
  assert.deepEqual([...ids(again.step)].sort(), ['kept-screen open', 'rear open', 'side1- open']);
  // Found again: Anvil's own window, once.
  const back = follow(gone, car(), r.choices, { by: [1, 0, 2.5] });
  assert.deepEqual(back.choices.windows, []);
  assert.deepEqual(ids(back.step), ['screen open', 'rear open', 'side1- open']);
});

test('a fit in doubt: still open, amber in the list, and told', () => {
  const r = follow(car(), setOf([rear(), ...pair(1, 'Side window', 5)], { missing: ['windscreen'] }), null, { doubt: ['screen'] });
  assert.deepEqual(r.ask, ['Windscreen']);
  assert.deepEqual(C.inDoubt(r.choices), ['Windscreen']);
  assert.ok(r.step.some((w) => w.id === 'kept-screen' && w.state === 'open'), 'not closed');
  const l = W.windowList(setOf([rear(), ...pair(1, 'Side window', 5)], { missing: ['windscreen'] }), r.choices, { ...HOLLOW, step: r.step }), row = W.listRows(l)[0]!;
  assert.deepEqual([row.name, row.mark, row.right, row.buttons.map((b) => b.act)], ['Windscreen', '?', 'still open', ['fits', 'change', 'no']]);
  assert.equal(W.headLine(l).bold, '3 windows open, 1 to check.');
  assert.match(W.viewLine(l).bold, /may not fit any more/);
  assert.deepEqual([W.nextStep(l).kind, W.nextStep(l).hint], ['glass', null], 'nothing says amber is closed');
  // It fits: no question left. Leave it out: closed, for the user said so.
  const w = l.windows.find((x) => x.role === 'windscreen')!, yes = W.windowStays(l.choices, w), no = W.answerWindow(l.choices, w, false);
  assert.deepEqual([C.inDoubt(yes), C.inDoubt(no)], [[], []]);
  assert.ok(W.stepWindows(W.windowList(car(), yes, HOLLOW)).some((x) => x.role === 'windscreen'));
  // The doubt is kept with the project.
  assert.deepEqual(W.cleanChoices(JSON.parse(JSON.stringify(r.choices))), r.choices);
});

test('painted ones, names, one side and windows of the user stay too', () => {
  const l = W.windowList(car(), null, HOLLOW), side = l.windows.find((w) => w.key === 'side1-')!;
  let c = W.doneEdit(l, l.windows.find((w) => w.key === 'rear')!, { ...W.startEdit(l.windows.find((w) => w.key === 'rear')!), make: 'painted', name: 'Hatch' });
  c = W.doneEdit(W.windowList(car(), c, HOLLOW), side, { ...W.startEdit(side), outline: W.growOutline(side.outline!, 0.5).outline });
  const r = follow(car(), setOf([screen(), ...pair(1, 'Side window', 5)], { missing: ['rear'] }), c, { by: [0, 0, -1] });
  const hatch = r.list.windows.find((w) => w.name === 'Hatch')!, own = r.list.windows.find((w) => w.key === 'side1-')!;
  assert.deepEqual([hatch.make, hatch.state], ['painted', 'ticked']);
  assert.ok(r.step.some((w) => w.name === 'Hatch' && w.state === 'recess'));
  assert.ok(own.changed && own.sides === 'both' && Math.abs(own.centre[2] - 24) < 0.02 && !own.saved!.carried, 'the changed one went down with the roof, and is still his own');
  assert.equal(own.saved!.on, 'new');
});

test('one side of a pair is lost: both stay open', () => {
  const r = follow(car(), setOf([screen(), rear(), win('side1-', 'side', 'Side window', [5, -20, 25])]));
  const w = r.step.find((x) => x.id.startsWith('side1-'))!;
  assert.equal(w.mirror, true);
});

const chop = (o: object = {}) => ({ type: 'chop', enabled: true, params: { belt: 20, top: 34, front: 2.5, rear: 2.5, rake: 0, pivot: 40, ...o } });
const close = (a: Vec3, b: Vec3, by = 1e-6) => a.every((v, k) => Math.abs(v - b[k]!) < by);
test('a spot goes along with the chop, back again, and from one chop to another', () => {
  const pts: Vec3[] = [[-20, 3, 27], [10, -18, 34.5], [30, 0, 22], [0, 5, 10]];
  for (const a of [chop(), chop({ lean: 1.3 }), chop({ front: 4, rear: 1, lean: 0.8, rake: 2 })]) {
    const there = C.bodyMoves([], C.movingSteps([a]), -60, 60)[0]!, back = C.bodyMoves(C.movingSteps([a]), [], -60, 60)[0]!;
    for (const p of pts) assert.ok(close(back(there(p)), p, 1e-4), `${back(there(p))} for ${p}`);
    const to = C.bodyMoves(C.movingSteps([a]), C.movingSteps([chop({ front: 1, rear: 1 })]), -60, 60)[0]!, at = C.bodyMoves([], C.movingSteps([chop({ front: 1, rear: 1 })]), -60, 60)[0]!;
    for (const p of pts) assert.ok(close(to(there(p)), at(p), 1e-4));
  }
  assert.deepEqual(C.bodyMoves([], C.movingSteps([chop()]), -60, 60)[0]!([10, 0, 40]), [10, 0, 37.5]);
  // Switched off, it moves nothing; not known: as it was is one of the ways.
  assert.deepEqual(C.movingSteps([{ ...chop(), enabled: false }]), []);
  assert.deepEqual(C.bodyMoves(null, C.movingSteps([chop()]), -60, 60).at(-1)!([1, 2, 30]), [1, 2, 30]);
});

test('a stretched or reshaped car is a change whose rule is not known', () => {
  const steps = (l: object[]) => C.movingSteps(l as never), stretch = { type: 'scale', enabled: true, params: { factor: 1.05, along: 'x' } };
  assert.equal(C.knownChange(steps([]), steps([chop(), { type: 'smooth', enabled: true, params: {} }])), true);
  assert.equal(C.knownChange(steps([]), steps([stretch])), false);
  assert.equal(C.knownChange(steps([stretch]), steps([stretch, chop()])), true);
  assert.equal(C.knownChange(null, steps([])), false);
});

test('a moved outline faces the way it lies now', () => {
  const o = C.stepOutline(W.stepWindows(W.windowList(car(), null, HOLLOW))[0]!);
  const flat = C.moveOutlineBy(o, ([x, y, z]) => [x, y, 28 + (z - 28) * 0.5]);
  assert.ok(flat.normal[2] > o.normal[2] + 0.05 && flat.normal[0] < 0, `${flat.normal}`);
  assert.equal(C.moveOutlineBy(o, (p) => p), o);
});

test('a window with its own answer about the raised edge keeps it when the body changes', () => {
  const l = W.windowList(car(), null, HOLLOW), c = W.patchWindow(l.choices, l.windows.find((w) => w.key === 'rear')!, { band: false });
  assert.equal(follow(car(), car(), c).list.windows.find((w) => w.key === 'rear')!.saved!.band, false);
  // Not found any more: it stays by itself, with that answer.
  const gone = follow(car(), setOf([screen(), ...pair(1, 'Side window', 5)]), c);
  assert.equal(gone.choices.windows.find((w) => w.role === 'rear')!.band, false);
});
