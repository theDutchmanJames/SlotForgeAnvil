'use strict';
// The Lamps panel itself (src/lampspanel.ts) on a page that is only pretended: what it draws, what is
// typed in it, and answers of the engine that come late. The car and the engine's answers are made up.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
type LaidOutline = import('../src/engine-native/lay.ts').LaidOutline;
type LaidSpot = import('../src/engine-native/lay.ts').LaidSpot;
type Vec3 = import('../src/geometry/types.ts').Vec3;
type Api = import('../src/lampspanel.ts').LampsPanelApi;
type Choices = import('../src/geometry/lamplist.ts').LampChoices;
type LampsParams = import('../src/geometry/trace.ts').LampsParams;
type LampsInfo = import('../src/geometry/trace.ts').LampsInfo;
type Step = import('../src/project.ts').Step;

// ------------------------------------------------------------ a page and a view that do nothing
type El = Record<string, unknown>;
const el = (): El => {
  const kept = new Map<string, El>(), one = (q: string) => kept.get(q) ?? (kept.set(q, el()), kept.get(q)!);
  return { style: {}, dataset: {}, classList: { toggle() {} }, innerHTML: '', hidden: false, scrollTop: 0, clientWidth: 1200, clientHeight: 800, append() {}, addEventListener() {}, setPointerCapture() {}, focus() {}, getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }), querySelector: one, querySelectorAll: () => [el(), el()] };
};
const page = el();
Object.assign(globalThis, { document: { createElement: el, querySelector: (q: string) => (q === '#panel' ? page : null) }, localStorage: { getItem: () => null, setItem() {} } });
const L: typeof import('../src/geometry/lamplist.ts') = require('../src/geometry/lamplist.ts');
const { createLampsPanel, lampLength }: typeof import('../src/lampspanel.ts') = require('../src/lampspanel.ts');
const { escapeHTML }: typeof import('../src/build-sheet.ts') = require('../src/build-sheet.ts');

// ------------------------------------------------------------ a car with a pair at each end
function lamp(id: string, twin: string, role: string, name: string, at: Vec3, w: number, h: number) {
  const points = [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([y, z]) => [at[0], at[1] + (y! * w) / 2, at[2] + (z! * h) / 2]);
  return { id, twin, role, name, side: at[1] < 0 ? 'left' : 'right', sure: true, hollow: false, edges: [], kind: 'edge', loop: points, normal: [Math.sign(at[0]), 0, 0], centre: at, area: w * h, step: 0.4, size: Math.hypot(w, h), clean: { points, rounds: [1, 0, 1, 0, 1, 0, 1, 0], doubt: [], within: 0.98, sure: true } };
}
const CAR = { lamps: [lamp('lamp1-', 'lamp1+', 'headlamp', 'Headlight', [-60, -18, 12], 6, 6), lamp('lamp1+', 'lamp1-', 'headlamp', 'Headlight', [-60, 18, 12], 6, 6), lamp('lamp2-', 'lamp2+', 'taillamp', 'Taillight', [60, -18, 14], 10, 4), lamp('lamp2+', 'lamp2-', 'taillamp', 'Taillight', [60, 18, 14], 10, 4)] };
interface Car {
  project: { units: 'mm' | 'in'; steps: Step[]; lamps: Choices | null };
  built: Step[];
  info: LampsInfo | null;
  body: string;
  /** LEDs wider than this have no room. */
  widest: number;
}
const car = (lamps: Choices | null = null, units: 'mm' | 'in' = 'mm'): Car => ({ project: { units, steps: [], lamps }, built: [], info: null, body: 'a', widest: 4 });
const tick = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
/** The body built with what its step asks. */
function build(c: Car, notes: (name: string) => string[] | null = () => null) {
  c.built = structuredClone(c.project.steps);
  const p = c.built.find((s) => s.type === 'lamps')?.params as unknown as LampsParams | undefined;
  c.info = p ? { made: p.lamps.length, warnings: [], lamps: p.lamps.map((l) => ({ id: l.id, name: l.name, make: l.make, made: !notes(l.name), hole: false, solid: false, wall: 1, see: 0.6, notes: notes(l.name) ?? [] })) } : null;
}
type FitAsk = { leds: { key: string; d: number }[]; lamps: { id: string; name: string; make: string }[]; together?: true };
/** The panel on this car. under: what the engine says lies under a point, when the test lets it. */
function open(c: Car, under: (p: Vec3[]) => Promise<Vec3[]> = async (p) => p) {
  // (saves: the save windows that are open, each answered by the test.)
  const now = { car: c, toasts: [] as string[], commits: 0, saves: [] as ((saved: boolean) => void)[], asks: [] as FitAsk[], chassis: null as string | null, sections: 0, stop: false, looks: [] as { eye: Vec3 }[], late: null as (() => void)[] | null, plan: (() => null) as (l: { id: string; name: string }) => object | null };
  const canvas = Object.assign(el(), { parentElement: el() });
  const viewport = { canvas, onDrawn: [], split: false, size: 100, render() {}, setGlass() {}, showPanes() {}, look: (l: { eye: Vec3 }) => void now.looks.push(l), setSplit() {}, standing: () => ({}), goBack() {}, squareOn() {}, sees: () => false, groundGroup: { visible: true } };
  const verdict = (d: number) => (d > now.car.widest ? { verdict: 'no', why: 'wide' } : { verdict: 'fits', why: '', left: 2, deep: 5, tip: [0, 0, 0], dir: [1, 0, 0] });
  const api = {
    project: () => now.car.project,
    result: () => ({ stats: { bounds: { min: [-65, -28, 0], size: [130, 56, 40] } }, results: now.car.built.map((s) => ({ id: s.id, state: 'ok', info: now.car.info })) }),
    built: () => now.car.built, busy: () => false, looking: () => true, bodyKey: () => now.car.body, body: () => ({ hollow: true }), openCar: () => false, lookFailed: () => false, process: () => 'resin', chassis: () => now.chassis, carSaved: () => false, carWas: () => false, viewport,
    find: async () => { if (now.stop) throw new Error('Stopped.'); return CAR; },
    fit: async (q: FitAsk) => (now.asks.push(q), now.late && (await new Promise<void>((go) => now.late!.push(go))), { lamps: q.lamps.map((l) => ({ ...(q.together ? { made: true, led: { tip: [0, 0, 0], dir: [1, 0, 0] }, notes: [], ...now.plan(l) } : {}), id: l.id, off: false, hole: false, solid: false, wall: 1, size: [6, 6], round: true, across: 6, area: 28, see: 0.6, lens: { largest: 5.5 }, leds: q.leds.map((k) => ({ key: k.key, glass: verdict(k.d), bare: verdict(k.d), glow: verdict(k.d) })) })) }),
    glass: async () => ({ glass: [] }), lampGlass: async (q: LampsParams) => ({ answer: { parts: q.lamps.map((l) => ({ id: l.id, name: l.name, verts: 3, tris: 1, hole: false, thick: 1, size: [6, 6], frame: { o: [0, 0, 0], u: [0, 1, 0], v: [0, 0, 1], w: [1, 0, 0] } })), missing: [] }, meshes: q.lamps.map(() => ({ positions: Float32Array.of(0, 0, 0, 0, 6, 0, 0, 0, 6), indices: Uint32Array.of(0, 1, 2) })) }), saveGlass: () => new Promise<boolean>((ends) => now.saves.push(ends)), lampCut: async () => ({ positions: new Float32Array(), indices: new Uint32Array(), info: null }), wholeBody: async () => ({ positions: new Float32Array(), indices: new Uint32Array() }),
    drape: async (p: Vec3[]) => p, pointsUnder: under, outlinesOff: async (o: Vec3[][]) => o.map(() => 0),
    carry: async (_: unknown, outlines: LaidOutline[], spots: LaidSpot[]) => ({ outlines: outlines.map((o) => ({ ...o, off: 0, edge: 0, how: 'moved' as const, sure: true, why: '' as const })), spots: spots.map((s) => ({ ...s, off: 0, size: 1, sure: true })), turned: { about: false, crossed: false, aside: false } }),
    showBody() {}, section: () => void now.sections++, viewTurned() {}, render: () => draw(), renderPanel: () => draw(),
    commit(change: () => void) { now.commits++; change(); draw(); },
    quiet: (change: () => void) => change(),
    setStep(params: LampsParams | null) { now.car.project.steps = params ? [{ id: 'l', type: 'lamps', enabled: true, params } as unknown as Step] : []; },
    head: (a: string, b: string) => a + b, sec: (_i: string, a: string, b: string, c2: string) => a + b + c2, icon: () => '',
    num: (f: string, v: unknown, u: string) => `<input data-field="${f}" value="${String(v)}">${u}`,
    toast: (t: string) => now.toasts.push(t), sets: { list: () => [] },
  };
  const panel = createLampsPanel(api as unknown as Api);
  let html = '';
  const draw = () => { html = panel.panel(); panel.sync(true); };
  const buttons = () => [...html.matchAll(/data-act="lm" data-v="([^"]*)"/g)].map((m) => m[1]!);
  return { panel, now, draw, html: () => html, buttons, async start() { draw(); await tick(); } };
}
const all = (make: 'glassled' | 'glass', c: Car): Choices => {
  const body = { hollow: true, process: 'resin' as const };
  return L.setAll(L.lampList(CAR as never, c.project.lamps, null, body), make);
};

// ------------------------------------------------------------ what a file can hold
test('names and ids from a project file are text, never part of the page', async () => {
  const bad = '"><img src=x onerror=alert(1)>', raw = { lamps: [{ id: bad, at: [-60, -9, 20], size: 3, end: 'front', own: true, led: true, normal: [-1, 0, 0], sides: 'left', name: bad, check: true, say: { left: { make: 'led', led: '3' } } }, { id: 'a|b', at: [-60, -9, 26], size: 3, end: 'front', own: true, led: true, normal: [-1, 0, 0], sides: 'left', say: { left: { make: 'led', led: '3' } } }] };
  const c = car(L.cleanLampChoices(raw)), p = open(c);
  assert.deepEqual(c.project.lamps!.lamps.map((l) => l.id), ['led1', 'led2'], 'ids that cannot be one get a new one');
  await p.start();
  assert.ok(p.html().includes(escapeHTML(bad)), 'its name shows');
  assert.ok(!p.html().includes('<img'));
  p.panel.act('row|led2');
  assert.match(p.html(), /Placed by hand/);
  // (And if a strange id came another way, its button still holds it whole.)
  c.project.lamps!.lamps[0]!.id = bad;
  p.panel.act('back');
  assert.ok(!p.html().includes('<img'));
  assert.ok(p.buttons().includes(escapeHTML(`row|${bad}`)));
});

// ------------------------------------------------------------ what is typed
test('a tilt and a lens have one range, and what does not fit in it is said', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glassled', c);
  await p.start();
  p.panel.act('row|lamp1-');
  const said = () => c.project.lamps!.lamps.find((s) => s.end === 'front')!.say!.left!;
  p.panel.field('lm-tilt', '30');
  assert.equal(said().tilt, 30);
  for (const v of ['31', '45', '-30.5']) p.panel.field('lm-tilt', v);
  assert.deepEqual([said().tilt, p.now.toasts], [30, Array(3).fill('Type a tilt from -30 to 30.')]);
  p.panel.field('lm-tilt', '');
  assert.deepEqual([said().tilt, p.now.toasts.length], [undefined, 3], 'empty is no tilt');
  p.panel.act('make|lens');
  for (const v of ['0.3', '31', '']) p.panel.field('lm-lens', v);
  assert.deepEqual([said().lens, p.now.toasts.slice(3)], [undefined, Array(3).fill('Type how wide your lens is, from 0.5 to 30 mm.')]);
  p.panel.field('lm-lens', '4.25');
  assert.equal(said().lens, 4.25);
});

test('inches say as much as millimetres, and the ends of a range can be typed as they are shown', async () => {
  const inch = lampLength('in');
  assert.deepEqual([inch(0.6), inch(1.4), inch(0.3, 2), inch(0.32, 2), inch(5)], ['0.024 in', '0.055 in', '0.0118 in', '0.0126 in', '0.197 in']);
  assert.deepEqual([lampLength('mm')(1.4), lampLength('mm')(0.32, 2)], ['1.4 mm', '0.32 mm']);
  const c = car(null, 'in'), p = open(c);
  c.project.lamps = all('glassled', c);
  await p.start();
  p.panel.field('lm-z-ledRoom', '0.05');
  assert.deepEqual(p.now.toasts, ['Type a size from 0 in to 0.0394 in.']);
  p.panel.field('lm-z-ledRoom', '0.0394');
  assert.deepEqual([c.project.lamps!.sizes!.ledRoom, p.now.toasts.length], [1, 1]);
});

test('the collar goes by the LED: not smaller than it, and not longer than its holder can hold', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glassled', c);
  await p.start();
  p.panel.act('row|lamp1-');
  p.panel.field('lm-l-collar', '2');
  p.panel.field('lm-l-collarLong', '4');
  assert.deepEqual(p.now.toasts, ['The collar is at least as wide as the LED: 3 mm.', 'Type a size from 0 mm to 3.3 mm.']);
  p.panel.field('lm-l-collarLong', '1.5');
  assert.equal(c.project.lamps!.leds!['3']!.collarLong, 1.5);
});

// ------------------------------------------------------------ answers that come late
const ledCar = async () => {
  const c = car(), waiting: (() => void)[] = [];
  const p = open(c, (q) => new Promise((ok) => waiting.push(() => ok(q))));
  c.project.lamps = L.addLed(L.lampList(CAR as never, null, null, { hollow: true, process: 'resin', box: { min: [-65, -28, 0], size: [130, 56, 40] } }), [-60, -10, 8], [-1, 0, 0]).choices;
  await p.start();
  p.panel.act('row|led1');
  const leds = () => (p.now.car.project.lamps?.lamps ?? []).filter((x) => x.led);
  return { c, p, leds, answer: async () => { for (let i = 0; i < 6; i++) { waiting.splice(0).forEach((f) => f()); await tick(); } } };
};
test('a typed place of an LED that is answered late', async (t) => {
  await t.test('it goes there', async () => {
    const { p, leds, answer } = await ledCar();
    p.panel.field('lm-at-z', '9');
    await answer();
    assert.deepEqual(leds().map((x) => x.at), [[-60, -10, 9]]);
  });
  await t.test('two places typed one after the other both count', async () => {
    const { p, leds, answer } = await ledCar();
    p.panel.field('lm-at-z', '9');
    p.panel.field('lm-at-y', '12');
    await answer();
    assert.deepEqual([leds().map((x) => x.at), p.now.commits], [[[-60, -12, 9]], 1]);
  });
  await t.test('typed numbers stay as typed, and the third follows the body', async () => {
    const { p, leds, answer } = await ledCar(), c = p.now.car, nose = open(c, async (q) => q.map(([, y, z]): Vec3 => [-60 + z! / 10, y!, z!]));
    await answer();
    await nose.start();
    nose.panel.act('row|led1');
    for (const [k, v] of [['z', '9'], ['y', '12']] as const) nose.panel.field(`lm-at-${k}`, v), await tick();
    assert.deepEqual(leds().map((x) => x.at.map((v) => Math.round(v * 100) / 100)), [[-59.1, -12, 9]]);
  });
  await t.test('taken off meanwhile: it stays off', async () => {
    const { p, leds, answer } = await ledCar();
    p.panel.field('lm-at-z', '9');
    p.panel.act('remove');
    await answer();
    assert.deepEqual(leds(), []);
  });
  await t.test('on one side only meanwhile: it stays on that side', async () => {
    const { p, leds, answer } = await ledCar();
    p.panel.field('lm-at-z', '9');
    p.panel.act('sides|left');
    await answer();
    assert.deepEqual(leds().map((x) => [x.sides, x.at[2]]), [['left', 9]]);
  });
  await t.test('another car meanwhile: nothing is put on it', async () => {
    const { p, leds, answer } = await ledCar();
    p.panel.field('lm-at-z', '9');
    p.now.car = car();
    p.panel.reset();
    p.draw();
    await answer();
    assert.deepEqual([leds(), p.now.toasts], [[], []]);
  });
});
test('an added lamp that is gone is not put back by an old row', () => {
  const l = L.lampList(CAR as never, null, null, { hollow: true, process: 'resin' }), a = L.addLed(l, [-60, -10, 8], [-1, 0, 0]), l2 = L.lampList(CAR as never, a.choices, null, l.body), r = L.rowOf(l2, a.key)!;
  const off = L.lampList(CAR as never, L.removeLamp(l2, r), null, l.body);
  for (const c of [L.moveLed(off, r, [-60, -11, 8], [-1, 0, 0]), L.setLamp(off, r, 'both', { led: '5' }), L.setSides(off, r, 'left')]) assert.deepEqual(c.lamps, []);
});
test('Enter on the page of a lamp while Anvil looks for the lamps again does nothing', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glass', c);
  await p.start();
  p.panel.act('row|lamp1-');
  c.body = 'b';
  assert.equal(p.panel.key({ key: 'Enter', target: null } as unknown as KeyboardEvent), true);
});

test('an answer that leaves something out is not asked for again and again', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glass', c);
  // (The pretended engine gives no glass to show.)
  await p.start();
  assert.match(p.html(), /Make 4 lamps/);
  assert.equal(JSON.parse(JSON.stringify(p.panel.state())).asking, '');
});

// ------------------------------------------------------------ making
test('"Cut it anyway" cuts that lamp and leaves every other as the body has it', async () => {
  const c = car(), p = open(c), step = () => c.project.steps[0]!.params as unknown as LampsParams;
  c.project.lamps = all('glassled', c);
  await p.start();
  p.panel.act('go');
  build(c, (name) => (name.startsWith('Taillight') ? ['tape'] : null));
  p.draw();
  await tick();
  // The headlights get an LED that does not fit: the red button cannot be pressed.
  p.panel.act('row|lamp1-');
  p.panel.act('led|5');
  await tick();
  p.panel.act('done');
  const before = structuredClone(step().lamps), i = p.buttons().find((v) => v.startsWith('warn|lamp2-'))!;
  p.panel.act(i);
  assert.deepEqual(step().lamps, before.map((l) => (l.name.startsWith('Taillight') ? { ...l, overTape: true } : l)));
  assert.deepEqual(c.project.lamps!.lamps.map((s) => [s.end, !!s.say!.left!.overTape, s.say!.left!.led]), [['front', false, '5'], ['rear', true, undefined]]);
});

test('the body changed: what was made follows, what fits no more is named, and nothing else is made', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glassled', c);
  await p.start();
  // Only the headlights are made, with a 3 mm LED; the taillights are chosen after that.
  const l = L.lampList(CAR as never, null, null, { hollow: true, process: 'resin' }), r = l.rows.find((x) => x.end === 'front')!;
  c.project.lamps = L.setLamp(l, r, 'both', { make: 'glassled', led: '3' });
  p.draw();
  await tick();
  p.panel.act('go');
  build(c);
  c.project.lamps = L.setLamp(L.lampList(CAR as never, c.project.lamps, null, l.body), l.rows.find((x) => x.end === 'rear')!, 'both', { make: 'glass' });
  const names = (x: LampsParams | null | undefined) => x?.lamps.map((y) => y.name);
  // (A changed body is built without its lamps first.)
  const change = (body: string, widest: number) => Object.assign(c, { body, widest, built: [] });
  change('b', 4);
  const same = (await p.panel.carry(() => []))!;
  assert.deepEqual([names(same.step), same.lost], [['Headlight, left', 'Headlight, right'], []]);
  change('c', 2);
  const small = (await p.panel.carry(() => []))!;
  assert.deepEqual([small.step, small.lost], [null, ['the headlights']]);
  // They come back by themselves on a body where they fit again: they were made, and nothing else was chosen for them since.
  Object.assign(c.project, { lamps: small.choices, steps: [] });
  p.panel.carried(small, 'on c');
  assert.equal(p.panel.keptFrom(), 'on c');
  change('d', 4);
  const again = (await p.panel.carry(() => []))!;
  assert.deepEqual([names(again.step), again.lost, again.choices.lamps.map((l) => l.say?.left?.make)], [['Headlight, left', 'Headlight, right'], [], ['glassled', 'glass']]);
  // Also when the user said something else about the other lamps meanwhile, but not when it was about these.
  const say = (end: string) => { const list = L.lampList(CAR as never, c.project.lamps, null, l.body); c.project.lamps = L.setLamp(list, list.rows.find((x) => x.end === end)!, 'both', { make: 'paint' }); };
  say('rear');
  assert.equal(p.panel.keptFrom(), 'on c');
  const more = (await p.panel.carry(() => []))!;
  assert.deepEqual([names(more.step), more.choices.lamps.map((x) => x.say?.left?.make)], [['Headlight, left', 'Headlight, right'], ['glassled', 'paint']]);
  say('front');
  assert.equal(p.panel.keptFrom(), null);
  // The user takes the step out himself: then they stay out.
  Object.assign(c.project, { lamps: again.choices, steps: [{ id: 'l', type: 'lamps', enabled: true, params: again.step }] });
  p.panel.carried(again, 'on d');
  c.project.steps = [];
  assert.equal(p.panel.keptFrom(), null);
});

// ------------------------------------------------------------ the files
test('the lamp glass is "saved" when it is on the disk, not while the save window is open or after it was closed', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glass', c);
  await p.start();
  p.panel.act('go');
  build(c);
  p.draw();
  await tick();
  const glass = () => /Lamp glass[^]*?(not saved|saved)/.exec(p.html())?.[1];
  assert.equal(glass(), 'not saved');
  p.panel.act('go');
  await tick();
  p.draw();
  assert.deepEqual([p.now.saves.length, glass()], [1, 'not saved'], 'the window is open');
  p.now.saves[0]!(false);
  await tick();
  p.draw();
  assert.equal(glass(), 'not saved', 'closed without saving');
  p.panel.act('go');
  await tick();
  p.now.saves[1]!(true);
  await tick();
  assert.equal(glass(), 'saved');
});

// ------------------------------------------------------------ what the step makes of them
test('the lamps are asked in one question, and one that does not come out is said on the page and has no glass', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glass', c);
  p.now.plan = (l) => (l.id.startsWith('lamp1') ? { made: false, notes: ['thin'] } : null);
  await p.start();
  const what = () => p.now.asks.map((q) => [!!q.together, q.lamps.length, q.leds.length, 'key' in q]);
  // (What fits; all four together; and without the two that are painted after that.)
  assert.deepEqual(what(), [[false, 4, 3, false], [true, 4, 0, false], [true, 2, 0, false]]);
  assert.match(p.html(), /The body is too thin there, so painted\./);
  assert.match(p.html(), /Make 2 lamps/);
  // Chosen for this one alone: it says why, what to do, and stays out of the step and the glass.
  p.panel.act('row|lamp1-');
  p.panel.act('make|glass');
  await tick();
  assert.match(p.html(), /The body is too thin here\.<\/b> Hardly any floor would be left behind the glass\. Take thinner glass under More, or paint it\./);
  p.panel.act('back');
  assert.match(p.html(), /The headlights stay closed: the body is too thin there\./);
  p.panel.act('go');
  build(c);
  p.draw();
  await tick();
  assert.match(p.html(), /Lamp glass, 2 pieces/);
  assert.match(p.panel.finalRow().text, /^What you chose for the headlights does not fit: the body is too thin there\.$/);
});

test('while an answer is on its way the last one stays on the page and nothing can be made', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glassled', c);
  p.now.plan = (l) => ({ notes: l.name.startsWith('Head') ? ['holder'] : [] });
  await p.start();
  const n = p.now.asks.length, off = () => /<button[^>]*data-v="go"[^>]*disabled/.test(p.html());
  assert.equal(off(), false);
  p.now.late = [];
  p.panel.act('row|lamp2-');
  p.panel.act('led|1.8');
  await tick();
  // More is changed meanwhile: only the last counts, so one question more, not three.
  p.panel.act('led|3');
  p.panel.act('led|1.8');
  await tick();
  p.panel.act('back');
  assert.deepEqual([p.now.asks.length - n, off(), /The holder is thin or open in places/.test(p.html())], [1, true, true]);
  const late = p.now.late;
  p.now.late = null;
  late.forEach((go) => go());
  await tick();
  assert.deepEqual([p.now.asks.length - n, off()], [1, false]);
});

test('an outline that is being changed has the engine for itself', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glass', c);
  await p.start();
  p.panel.act('row|lamp1-');
  p.panel.act('drag');
  const n = p.now.asks.length;
  c.project.lamps = L.setSize(c.project.lamps, 'ledge', 0.9);
  p.draw();
  await tick();
  assert.equal(p.now.asks.length, n);
  p.panel.act('back');
  await tick();
  assert.ok(p.now.asks.length > n);
});

// ------------------------------------------------------------ what a walk through the app found
test('the lamps are cut again for a chassis that stands elsewhere: that is said once', async () => {
  const c = car(), p = open(c), beside = () => (c.project.steps[0]!.params as { beside?: string | null }).beside;
  // (The page builds with the chassis that is there.)
  const again = () => { build(c); (c.built[0]!.params as { beside?: string | null }).beside = p.now.chassis; p.panel.bodyShown(); };
  p.now.chassis = 'here';
  c.project.lamps = all('glassled', c);
  await p.start();
  p.panel.act('go');
  assert.equal(beside(), 'here');
  again();
  assert.deepEqual(p.now.toasts, []);
  p.now.chassis = 'there';
  // (Shown again, not built again: the car is as it was.)
  p.panel.bodyShown();
  assert.deepEqual([p.now.toasts, beside()], [[], 'here']);
  again();
  again();
  assert.deepEqual([p.now.toasts.length, beside()], [1, 'there']);
  assert.match(p.now.toasts[0]!, /^The chassis moved since the lamps were made, so Anvil cut them again/);
});

test('the cut keeps its colour when another body comes in the view', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glassled', c);
  await p.start();
  p.panel.act('row|lamp1-');
  await tick();
  assert.ok(p.panel.section());
  const n = p.now.sections;
  p.panel.act('led|1.8');
  await tick();
  assert.ok(p.now.sections > n, 'put on again');
});

test('after Make the view goes to the end of the car where something was made', async () => {
  const c = car(), p = open(c);
  c.project.lamps = all('glassled', c);
  await p.start();
  p.panel.act('go');
  build(c);
  p.draw();
  await tick();
  // Only the left headlight becomes something else; the right one still has its glass.
  p.panel.act('row|lamp1-');
  p.panel.act('sides|left');
  p.panel.act('make|led');
  await tick();
  p.panel.act('back');
  p.panel.act('go');
  build(c);
  p.draw();
  await tick();
  assert.ok(p.now.looks.at(-1)!.eye[0] < 0, 'at the front');
  p.panel.act('row|lamp2-');
  p.panel.act('led|1.8');
  await tick();
  p.panel.act('back');
  p.panel.act('go');
  build(c);
  p.draw();
  await tick();
  assert.ok(p.now.looks.at(-1)!.eye[0] > 0, 'at the rear');
});

test('a warning of one side changes that side alone', async () => {
  const c = car(), p = open(c), led = () => { const s = c.project.lamps!.lamps.find((x) => x.end === 'front')!.say!; return [s.left!.led, s.right!.led]; };
  c.project.lamps = all('glassled', c);
  await p.start();
  p.panel.act('row|lamp1-');
  p.panel.act('led|1.8');
  p.panel.act('sides|right');
  p.panel.act('led|5');
  await tick();
  p.panel.act('sides|both');
  assert.match(p.html(), /Right: 5 mm does not fit\./);
  p.panel.act(p.buttons().find((v) => v.startsWith('warn|lamp1-'))!);
  assert.deepEqual(led(), ['1.8', '3']);
  p.panel.act('make|glassled');
  assert.equal(led()[0], led()[1], 'chosen for both: the same');
});

test('stopped while it looks for the lamps: that is no fault', async () => {
  const p = open(car());
  p.now.stop = true;
  await p.start();
  assert.match(p.html(), /<b>Stopped\.<\/b> Look again\?/);
  assert.doesNotMatch(p.html(), /could not look/);
  p.now.stop = false;
  p.panel.act('look');
  await tick();
  assert.match(p.html(), /2 pairs found/);
});
