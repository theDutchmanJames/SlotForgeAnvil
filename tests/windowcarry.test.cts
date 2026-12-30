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
/** The same window on the chopped car. */
const lower = (w: EngineWin): EngineWin => { const f = (p: Vec3): Vec3 => [p[0] - 1, p[1], p[2] - 2.5]; return { ...w, loop: w.loop.map(f), centre: f(w.centre), clean: { ...w.clean!, points: w.clean!.points.map(f) } } as EngineWin; };
const car = () => setOf([screen(), rear(), ...pair(1, 'Side window', 5)]);
const HOLLOW: BodyNow = { hollow: true };
const FLUSH = { sure: false, why: 'It lies flush with the body round it, so it may be a panel.' };

type Outline = import('../src/geometry/windowlist.ts').Outline;
const AS_IT_WAS = { about: false, crossed: false, aside: false };
/** How a car is turned: where a place goes, what that makes of the car, and the outlines and windows on it as the engine gives them. */
interface Way { move: (p: Vec3) => Vec3; turned: typeof AS_IT_WAS }
const ABOUT: Way = { move: (p) => [-p[0], -p[1], p[2]], turned: { about: true, crossed: true, aside: false } }, MIRROR: Way = { move: (p) => [p[0], -p[1], p[2]], turned: { about: false, crossed: true, aside: false } };
const flip = <T,>(l: readonly T[]) => l.map((_, i) => l[(l.length - i) % l.length]!);
const wayOf = ({ move }: Way, n: Vec3) => { const o = move([0, 0, 0]); return move(n).map((v, k) => v - o[k]!) as Vec3; };
/** An outline on the turned car; in a mirror its line runs the other way round. */
const lineOn = (o: Outline, way: Way): Outline => { const { move } = way; const m = move === MIRROR.move, p = o.points.map(move); return { points: m ? flip(p) : p, rounds: m ? flip(o.rounds) : o.rounds, normal: wayOf(way, o.normal) }; };
/** The same car turned: the finder gives its names, numbers and sides anew, by where things are. */
function seenOn(before: PanelSet, way: Way): PanelSet {
  const all = before.windows.map((w): EngineWin => {
    const o = lineOn({ points: w.clean!.points, rounds: w.clean!.rounds, normal: w.normal }, way), at = way.move(w.centre), role = !way.turned.about ? w.role : w.role === 'windscreen' ? 'rear' : w.role === 'rear' ? 'windscreen' : w.role;
    return { ...w, role, name: role === 'windscreen' ? 'Windscreen' : role === 'rear' ? 'Rear window' : w.name, side: w.side === 'centre' ? 'centre' : at[1] < 0 ? 'left' : 'right', centre: at, normal: o.normal, loop: o.points, clean: { ...w.clean!, points: o.points, rounds: o.rounds } };
  });
  const places = [...new Set(all.filter((w) => w.role === 'side').map((w) => w.centre[0]))].sort((a, b) => a - b);
  const id = (w: EngineWin) => (w.role === 'windscreen' ? 'screen' : w.role === 'rear' ? 'rear' : `side${places.indexOf(w.centre[0]) + 1}${w.centre[1] < 0 ? '-' : '+'}`), across = (s: string) => (s.endsWith('-') ? `${s.slice(0, -1)}+` : `${s.slice(0, -1)}-`);
  return setOf(all.map((w) => ({ ...w, id: id(w), ...(w.role === 'side' ? { twin: across(id(w)), name: places.length > 1 ? (w.centre[0] === places[0] ? 'Front side window' : 'Rear side window') : w.name } : {}) })));
}
/** The windows of one body, made, then the finder's answer on the next one; the body itself moved by `by`, or turned as `way` says. */
function follow(before: PanelSet, after: PanelSet, choices: Choices | null = null, more: { by?: Vec3; doubt?: string[]; way?: Way } = {}) {
  const was = W.stepWindows(W.windowList(before, choices, HOLLOW)), by = more.by ?? [0, 0, 0], way: Way = more.way ?? { move: (p) => p.map((v, k) => v + by[k]!) as Vec3, turned: AS_IT_WAS };
  const carried = C.toCarry(was).map((window) => {
    const old = C.stepOutline(window);
    return { window, old, outline: lineOn(old, way), fits: !more.doubt?.includes(window.id) };
  });
  const said = C.choicesToCarry(choices ?? W.newChoices());
  const moved = C.movedWindows(choices ?? W.newChoices(), { outlines: said.outlines.map((o) => ({ ...lineOn(o, way), off: 0, edge: 0, how: 'moved', sure: true, why: '' })), spots: said.spots.map((s) => ({ at: way.move(s.at), normal: wayOf(way, s.normal), off: 0, size: 1, sure: true })), turned: way.turned }, 'old', 'new');
  const got = C.carryWindows(W.windowList(after, moved, HOLLOW), was, carried, 'new', way.turned);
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
  const next = follow(setOf([screen(FLUSH), rear(), ...pair(1, 'Side window', 5)]), car(), r.choices);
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
  const gone = setOf([lower(rear()), ...pair(1, 'Side window', 5).map(lower)], { missing: ['windscreen'] });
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

test('Anvil sees another edge on the new body: the window keeps the outline the user said yes to, without a question', () => {
  const wide = (d: number) => setOf([win('screen', 'windscreen', 'Windscreen', [-20, 0, 28], { loop: rect([-20, 0, 28], [0, 1, 0], [0.8, 0, 0.6], 24, d), clean: { points: rect([-20, 0, 28], [0, 1, 0], [0.8, 0, 0.6], 24, d), rounds: [1, 0, 1, 0, 1, 0, 1, 0], doubt: [], within: 0.98, sure: true } }), rear()]);
  const high = (r: ReturnType<typeof follow>) => { const p = r.step.find((w) => w.role === 'windscreen')!.points; return Math.round(Math.hypot(...p[0]!.map((v, k) => v - p[6]![k]!)) * 10) / 10; };
  const r = follow(car(), wide(12.5));
  assert.deepEqual([high(r), r.ask, r.list.windows.length], [10, [], 2 + 1]);
  // The same again, and nearly the same: Anvil's own.
  assert.deepEqual([follow(car(), wide(10.2)).choices.windows.length, high(follow(car(), wide(10.2)))], [1, 10.2]);
  // It may not fit there: then what Anvil found counts.
  assert.equal(high(follow(car(), wide(12.5), null, { doubt: ['screen'] })), 12.5);
});

// A car whose two ends and two side windows are not alike.
const coupe = () => setOf([screen(), win('rear', 'rear', 'Rear window', [36, 0, 27]), ...pair(1, 'Front side window', -4), ...pair(2, 'Rear side window', 18, 26)]);
const told = (r: ReturnType<typeof follow>) => r.step.map((w) => `${w.name} ${Math.round(W.middleOf(w.points)[0])} ${w.mirror ? 'both' : 'one'} ${w.state}`);
for (const [name, way, there] of [
  ['turned about', ABOUT, ['Windscreen -36 one open', 'Rear window 20 one open', 'Front side window -18 both open', 'Rear side window 4 both open']],
  ['mirrored', MIRROR, ['Windscreen -20 one open', 'Rear window 36 one open', 'Front side window -4 both open', 'Rear side window 18 both open']],
] as const) {
  test(`a car that was ${name}: one window at each place, and nothing to ask`, () => {
    const r = follow(coupe(), seenOn(coupe(), way), null, { way });
    assert.deepEqual([[...told(r)].sort(), r.ask, r.choices.windows], [[...there].sort(), [], []]);
  });
  test(`a car that was ${name}: what the user changed and said is with the right window`, () => {
    const l = W.windowList(coupe(), null, HOLLOW), of = (k: string) => l.windows.find((w) => w.key === k)!, less = (k: string) => W.growOutline(of(k).outline!, -1).outline;
    let c = W.patchWindow(l.choices, of('screen'), { outline: less('screen'), name: 'Mine', on: 'old' });
    c = W.patchWindow(c, of('side1-'), { outline: less('side1-'), on: 'old' });
    c = W.patchWindow(c, of('side2-'), { make: 'painted', sides: 'left' });
    c = W.patchWindow(c, of('rear'), { tick: false });
    const r = follow(coupe(), seenOn(coupe(), way), c, { way }), x = Object.fromEntries(r.step.map((w) => [Math.round(way.move(W.middleOf(w.points))[0]), w]));
    assert.deepEqual([r.ask, r.step.length, r.list.windows.length, r.choices.windows.length], [[], 3, 4, 4], JSON.stringify(told(r)));
    // The windscreen he made smaller: his name, his size, its own place.
    assert.deepEqual([x[-20]!.name, Math.round(W.sizeOf(C.stepOutline(x[-20]!))), r.choices.windows.find((w) => w.name === 'Mine')!.on], ['Mine', Math.round(W.sizeOf(less('screen'))), 'new']);
    assert.ok(x[-4]!.mirror && Math.abs(W.sizeOf(C.stepOutline(x[-4]!)) - W.sizeOf(less('side1-'))) < 0.1);
    // Painted on the left only: that is the right side now.
    assert.deepEqual([x[18]!.state, x[18]!.mirror, W.middleOf(x[18]!.points)[1] > 0], ['recess', false, true]);
    // The one he left closed stays closed.
    assert.deepEqual(r.list.windows.filter((w) => w.state === 'off').map((w) => Math.round(way.move(w.centre)[0])), [36]);
  });
}
test('turned about, and a window is not found again: it stays, under the name of its place now', () => {
  const now = seenOn(coupe(), ABOUT), r = follow(coupe(), setOf(now.windows.filter((w) => w.role !== 'rear' && w.id !== 'side1-' && w.id !== 'side1+'), { missing: ['rear'] }), null, { way: ABOUT });
  assert.deepEqual([[...told(r)].sort(), r.ask], [['Front side window -18 both open', 'Rear side window 4 both open', 'Rear window 20 one open', 'Windscreen -36 one open'], []]);
  // "Has none" goes along to the other end.
  const none = follow(setOf([rear()], { missing: ['windscreen'] }), seenOn(setOf([rear()]), ABOUT), { ...W.newChoices(), none: ['windscreen'] }, { way: ABOUT });
  assert.deepEqual(none.choices.none, ['rear']);
});
test('a car whose length lies another way now: a pair is no pair any more, so he is asked', () => {
  const quarter: Way = { move: (p) => [-p[1], p[0], p[2]], turned: { about: false, crossed: false, aside: true } }, r = follow(coupe(), setOf([], { missing: ['windscreen', 'rear', 'side'] }), null, { way: quarter });
  assert.deepEqual([...r.ask].sort(), ['Front side window', 'Rear side window']);
});
test('the two sides are two windows: the one that was cut on the left only is not the one Anvil finds on the right only', () => {
  const [left, right] = pair(1, 'Side window', 5) as [EngineWin, EngineWin], alone = (w: EngineWin): EngineWin => ({ ...w, twin: undefined }) as EngineWin;
  const r = follow(setOf([screen(), alone(left)]), setOf([screen(), alone(right)]));
  assert.deepEqual(r.step.filter((w) => w.role === 'side').map((w) => [w.mirror, Math.sign(W.middleOf(w.points)[1])]), [[false, -1]]);
  // The other one was never cut, so it is asked about.
  assert.deepEqual([r.fresh, r.list.windows.filter((w) => w.role === 'side').map((w) => [w.sides, w.state]).sort()], [['Side window'], [['left', 'ticked'], ['right', 'unsure']]]);
});

test('a window with its own answer about the raised edge keeps it when the body changes', () => {
  const l = W.windowList(car(), null, HOLLOW), c = W.patchWindow(l.choices, l.windows.find((w) => w.key === 'rear')!, { band: false });
  assert.equal(follow(car(), car(), c).list.windows.find((w) => w.key === 'rear')!.saved!.band, false);
  // Not found any more: it stays by itself, with that answer.
  const gone = follow(car(), setOf([screen(), ...pair(1, 'Side window', 5)]), c);
  assert.equal(gone.choices.windows.find((w) => w.role === 'rear')!.band, false);
});

test('a window that Anvil sees only on the changed body is not cut: it waits for the user\'s word', () => {
  // Before, the car had a rear window and side windows; rolled over, a panel in its nose looks like a windscreen.
  const before = setOf([rear(), ...pair(1, 'Side window', 5)]), after = car(), r = follow(before, after);
  assert.deepEqual([r.fresh, r.ask], [['Windscreen'], []]);
  assert.deepEqual(ids(r.step), ['rear open', 'side1- open']);
  const w = r.list.windows.find((x) => x.key === 'screen')!;
  assert.deepEqual([w.state, w.why], ['unsure', 'Anvil sees it only since the body changed.']);
  // Kept in the project, and answered: only then it is cut, or never asked again.
  const kept = W.cleanChoices(JSON.parse(JSON.stringify(r.choices)))!;
  assert.equal(W.windowList(after, kept, HOLLOW).windows.find((x) => x.key === 'screen')!.state, 'unsure');
  assert.deepEqual([true, false].map((yes) => ids(W.stepWindows(W.windowList(after, W.answerWindow(kept, w, yes), HOLLOW))).includes('screen open')), [true, false]);
  // On the next body it is looked at anew.
  assert.deepEqual(C.withoutFresh(kept).windows, []);
  // One that was there already is no news.
  assert.deepEqual(follow(car(), car()).fresh, []);
});

test('a window kept by itself is called by its new place when the car turns around, one with a name of the user\'s is not', () => {
  const outline = C.stepOutline(W.stepWindows(W.windowList(car(), null, HOLLOW))[0]!), one = (name: string, carried?: true) => ({ id: 'kept-screen', at: [-20, 0, 28] as Vec3, size: 26, role: 'windscreen' as const, tick: true, outline, name, ...(carried ? { carried } : {}) });
  const name = (w: ReturnType<typeof one>) => { const c = { ...W.newChoices(), windows: [w] }, q = C.choicesToCarry(c); return C.movedWindows(c, { outlines: q.outlines.map((o) => ({ ...lineOn(o, ABOUT), off: 0, edge: 0, how: 'moved', sure: true, why: '' })), spots: q.spots.map((x) => ({ ...x, at: ABOUT.move(x.at), off: 0, size: 1, sure: true })), turned: ABOUT.turned }, 'old', 'new').windows[0]!.name; };
  assert.deepEqual([name(one('Windscreen', true)), name(one('Vent', true)), name(one('Windscreen'))], ['Rear window', 'Vent', 'Windscreen']);
});
