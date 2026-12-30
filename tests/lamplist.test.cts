'use strict';
// The Lamps panel's thinking (src/geometry/lamplist.ts): the list for every kind of car, the
// user's answers, which LED and lens fit, the red button, what goes to the engine, and a body
// that changes under the lamps. All lamps here are made up.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const L: typeof import('../src/geometry/lamplist.ts') = require('../src/geometry/lamplist.ts');
type Vec3 = import('../src/geometry/types.ts').Vec3;
type EngineLamp = import('../src/geometry/trace.ts').EngineLamp;
type FitVerdict = import('../src/geometry/trace.ts').FitVerdict;
type FitLamp = import('../src/geometry/trace.ts').FitLamp;
type LampsInfo = import('../src/geometry/trace.ts').LampsInfo;
type Outline = import('../src/geometry/windowlist.ts').Outline;
type Body = import('../src/geometry/lamplist.ts').LampBody;
type Choices = import('../src/geometry/lamplist.ts').LampChoices;
type List = import('../src/geometry/lamplist.ts').LampList;
type Row = import('../src/geometry/lamplist.ts').LampRow;

// ------------------------------------------------------------ a made-up car
const NOSE: Vec3 = [-1, 0, 0], TAIL: Vec3 = [1, 0, 0];
const box = (at: Vec3, w: number, h: number): Vec3[] => [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([y, z]) => [at[0], at[1] + (y! * w) / 2, at[2] + (z! * h) / 2]);
const shape = (at: Vec3, w: number, h: number, normal: Vec3 = at[0] < 0 ? NOSE : TAIL): Outline => ({ points: box(at, w, h), rounds: [1, 0, 1, 0, 1, 0, 1, 0], normal });
const edge = (what: 'wider' | 'narrower' | 'whole', at: Vec3, w: number, h: number) => {
  const o = shape(at, w, h);
  return { what, kind: 'edge', loop: o.points, normal: o.normal, centre: at, area: w * h, step: 0.4, size: Math.hypot(w, h), clean: { points: o.points, rounds: o.rounds, doubt: [], within: 0.98, sure: true } } as unknown as EngineLamp['edges'][number];
};
function lamp(id: string, role: EngineLamp['role'], name: string, at: Vec3, w = 6, h = 6, more: Partial<EngineLamp> = {}): EngineLamp {
  const { what: _, ...e } = edge('wider', at, w, h);
  return { ...e, id, role, name, side: Math.abs(at[1]) < 1 ? 'centre' : at[1] < 0 ? 'left' : 'right', sure: true, hollow: false, edges: [], ...more } as unknown as EngineLamp;
}
const pair = (n: number, role: EngineLamp['role'], name: string, at: Vec3, w = 6, h = 6, more: Partial<EngineLamp> = {}, edges: (at: Vec3) => EngineLamp['edges'] = () => []) => {
  const r: Vec3 = [at[0], -at[1], at[2]];
  return [lamp(`lamp${n}-`, role, name, at, w, h, { twin: `lamp${n}+`, edges: edges(at), ...more }), lamp(`lamp${n}+`, role, name, r, w, h, { twin: `lamp${n}-`, edges: edges(r), ...more })];
};
const heads = () => pair(1, 'headlamp', 'Headlight', [-60, -18, 12]);
const tails = (more: Partial<EngineLamp> = {}, edges?: (at: Vec3) => EngineLamp['edges']) => pair(2, 'taillamp', 'Taillight', [60, -18, 14], 10, 4, more, edges);
const set = (...l: EngineLamp[][]) => ({ lamps: l.flat() });
const CAR = set(heads(), tails());
const HOLLOW: Body = { hollow: true, process: 'resin', on: 'a', box: { min: [-65, -28, 0], size: [130, 56, 40] } };
const SOLID: Body = { ...HOLLOW, hollow: false };

// ------------------------------------------------------------ a made-up engine
const ok = (left: number, deep = 5): FitVerdict => ({ verdict: 'fits', why: '', left, deep, tip: [0, 0, 0], dir: [1, 0, 0] });
const tight = (left: number): FitVerdict => ({ verdict: 'tight', why: 'behind', left, deep: 5 });
const no = (why: FitVerdict['why'], meets?: FitVerdict['meets']): FitVerdict => ({ verdict: 'no', why, ...(meets ? { meets } : {}) });
type Said = Partial<Omit<FitLamp, 'leds' | 'id'>> & { leds?: [FitVerdict, FitVerdict, FitVerdict] };
const GOOD: [FitVerdict, FitVerdict, FitVerdict] = [ok(4.6), ok(1.4), tight(1.8)];
type Planned = import('../src/geometry/lamplist.ts').PlannedLamp;
type Step = import('../src/geometry/trace.ts').StepLamp;
/** What comes of a lamp beside the others, when that is not just what was asked. */
type Beside = (l: Step, all: readonly Step[]) => Partial<Planned> | null;
const LIT = { tip: [1, 2, 3] as Vec3, dir: [1, 0, 0] as Vec3 };
/** The answer to "what does the step make of these?" */
const together = (q: { lamps: Step[] }, beside: Beside = () => null) => ({ lamps: q.lamps.map((x) => ({ id: x.id, off: false, leds: [], made: true, led: x.led ? LIT : null, notes: [], ...beside(x, q.lamps) })) });
/** Ask till nothing is left to ask. say: by the place of the lamp. */
function look(choices: Choices | null, say: (at: Vec3) => Said = () => ({}), cars: { lamps: EngineLamp[] } = CAR, body: Body = HOLLOW, more = {}, beside?: Beside): List {
  let fits: ReturnType<typeof L.addFits> | null = null;
  for (let i = 0; i < 14; i++) {
    const l = L.lampList(cars, choices, fits, body, more), q = L.fitQuery(l);
    if (!q) return l;
    if (q.together) {
      assert.ok(!q.leds.length && l.checking, 'only how they come out beside each other, and nothing is made till then');
      fits = L.addFits(fits, q, together(q, beside));
      continue;
    }
    const lamps = q.lamps.map((x): FitLamp => {
      const at = x.at ?? x.points!.reduce((a, p) => a.map((v, k) => v + p[k]! / x.points!.length) as Vec3, [0, 0, 0] as Vec3), { leds = GOOD, ...rest } = say(at);
      const byWide = (d: number) => leds[d < 2.5 ? 0 : d < 4.5 ? 1 : 2]!;
      return { id: x.id, off: false, hole: false, solid: false, wall: 1.2, size: [6, 6], round: true, across: 6, area: 28, see: 0.64, lens: { largest: 5.5 }, ...rest, leds: q.leds.map((k) => ({ key: k.key, glass: x.at ? no('wide') : byWide(k.d), bare: byWide(k.d), glow: byWide(k.d) })) };
    });
    fits = L.addFits(fits, q, { lamps });
  }
  throw new Error('the list keeps asking');
}
const row = (l: List, name: string): Row => {
  const r = l.rows.find((x) => x.name === name);
  assert.ok(r, `${name} in ${l.rows.map((x) => x.name)}`);
  return r;
};
const line = (l: { bold: string; text: string } | null) => (l ? [l.bold, l.text].filter(Boolean).join(' ') : '');
const lines = (l: List, key: string | null = null) => L.listLines(l, key).map((x) => (x.right ? `${x.name}: ${x.right}` : x.name));
/** The body after the red button. */
function made(l: List, more: Partial<Body> = {}, hole = false): Body {
  const step = L.lampsStep(l), info: LampsInfo = { made: step?.lamps.length ?? 0, warnings: [], lamps: (step?.lamps ?? []).map((x) => ({ id: x.id, name: x.name, make: x.make, made: !hole, hole, solid: false, wall: 1.2, see: 0.6, notes: hole ? ['hole'] : [] })) };
  return { ...l.body, step, info, ...more };
}
const frozen = <T,>(v: T): T => {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    Object.values(v).forEach(frozen);
  }
  return v;
};

// ------------------------------------------------------------ the pictures
test('while Anvil looks there is nothing to press', () => {
  const l = L.lampList(null, null, null, HOLLOW);
  assert.equal(l.kind, 'looking');
  assert.deepEqual([L.nextStep(l).kind, L.nextStep(l).disabled, L.listLines(l), L.fitQuery(l), L.glassQuery(l), L.lampsStep(l)], ['busy', true, [], null, null, null]);
});

test('picture 1: headlights chosen, taillights still to choose', () => {
  const a = look(null), l = look(L.setLamp(a, row(a, 'Headlights'), 'both', { make: 'glassled' })), tail = row(l, 'Taillights');
  assert.equal(line(L.headLine(l)), '2 pairs found. Click one on the car or in the list.');
  assert.deepEqual(lines(l, tail.key), ['All lamps at once', 'Headlights: Glass + LED, 3 mm', 'Taillights: choose below']);
  assert.equal(L.becomeTitle(tail), 'The taillights become');
  assert.deepEqual(L.makeCards(l, tail).map((c) => [c.name, c.short]), [['Clear glass', 'You print it, it goes in from the front'], ['Glass + LED', 'The same, with an LED behind it'], ['LED, no glass', 'A round hole, the LED shows'], ['Bought lens', 'A round lens you buy'], ['Painted', 'Stays closed, nothing is cut']]);
  assert.deepEqual(L.lampTag(l, row(l, 'Headlights')), { title: 'Headlights', text: 'Glass + LED, 3 mm' });
  assert.deepEqual(L.lampTag(l, tail), { title: 'Taillights', text: 'choose in the panel' });
  const n = L.nextStep(l);
  assert.deepEqual([n.text, n.kind, n.red, n.disabled, line(n.hint)], ['Make 2 lamps', 'make', true, false, 'Nothing is cut yet. The taillights stay as they are until you choose.']);
  assert.equal(L.moreText(l, null), 'sizes, room, saved sets');
});

test('picture 2: made, two files to print, then the car', () => {
  const a = look(null), b = look(L.setAll(a, 'glassled')), glass = L.glassQuery(b)!;
  assert.equal(L.nextStep(b).text, 'Make 4 lamps');
  assert.equal(L.isBuilt(b), false);
  const l = look(b.choices, undefined, CAR, made(b));
  assert.equal(line(L.headLine(l)), '4 lamps are made. Change one and Anvil makes it again.');
  assert.deepEqual([L.isBuilt(l), L.nextStep(l).kind, L.nextStep(l).text, line(L.nextStep(l).hint)], [true, 'glass', 'Export 4 pieces', 'After this, the button saves the car.']);
  const p = L.madePage(l)!;
  assert.deepEqual([p.title, p.files], ['To print: two files', [{ text: 'Lamp glass, 4 pieces', state: 'not saved' }, { text: 'The car, with its pockets', state: 'not saved' }]]);
  assert.deepEqual(p.checks.map(line), ['All 4 go in from the front. Glue them on the ledge.', 'Level with the car. The outside follows its shape.', 'The wall behind is thicker, on the inside only.']);
  const saved = look(b.choices, undefined, CAR, made(b, { glassSaved: glass.key }));
  assert.deepEqual([L.nextStep(saved).kind, L.madePage(saved)!.files[0]!.state], ['car', 'saved']);
  assert.equal(L.nextStep(look(b.choices, undefined, CAR, made(b, { glassSaved: glass.key, carSaved: true }))).kind, 'next');
  // Thicker glass: made again, and the saved file is of before.
  const thick = look(L.setSize(b.choices, 'glass', 1), undefined, CAR, made(b, { glassSaved: glass.key }));
  assert.deepEqual([row(thick, 'Headlights').state, L.makeWords(thick)], ['changed', 'Make 4 lamps again']);
  // More room round the glass only changes the glass.
  const roomy = look(L.setSize(b.choices, 'room', 0.2), undefined, CAR, made(b, { glassSaved: glass.key }));
  assert.deepEqual([L.isBuilt(roomy), L.nextStep(roomy).kind, L.madePage(roomy)!.files[0]!.state], [true, 'glass', 'changed since']);
  const part = { id: 'lamp1-', name: 'x', verts: 1, tris: 1, hole: false, thick: 0.79, size: [5.2, 5.2] as [number, number], frame: { o: [0, 0, 0] as Vec3, u: [0, 1, 0] as Vec3, v: [0, 0, 1] as Vec3, w: [1, 0, 0] as Vec3 } };
  assert.deepEqual(L.glassTag(l, part), { title: 'Headlight glass', text: '5.2 mm round, 0.8 thick' });
});

test('picture 3: which LED, for the worse side of the pair', () => {
  const said = (at: Vec3): Said => ({ leds: at[1] < 0 ? GOOD : [ok(5), ok(2), tight(2.4)] });
  const a = look(null), l = look(L.setAll(a, 'glassled'), said), r = row(l, 'Headlights');
  assert.deepEqual(L.ledRows(l, r).map((x) => [x.name, x.on, x.right, x.text]), [['1.8 mm round', false, 'fits, 4.6 mm left', ''], ['3 mm round', true, 'fits, 1.4 mm left', ''], ['5 mm round', false, 'tight', 'Only 1.8 mm for its wires. Bend them right behind it.'], ['My own size', false, '', '']]);
  assert.equal(L.ledRows(l, r, 'right')[1]!.right, 'fits, 2 mm left');
  assert.deepEqual(L.lampChecks(l, r).map(line), ['A drop of glue on the collar keeps it in.', 'Paint its back black: no light in the car.', 'No chassis set, so Anvil has only checked the body.']);
  assert.equal(L.lampChecks(look(l.choices, said, CAR, { ...HOLLOW, chassis: 'x' }), r).length, 2);
  assert.deepEqual([line(L.doneLine(l, r).hint), L.doneLine(l, r).blocked], ['Nothing is cut yet. Next: Make 4 lamps.', false]);
  assert.equal(L.moreText(l, r), 'whole lamp lit, aim, sizes');
  assert.equal(L.makeText(r, 'glassled'), 'Printed clear glass, with an LED behind it.');
  // Nothing behind it at all: just "fits".
  const free = look(l.choices, () => ({ leds: [ok(99), ok(99), no('wide')] }));
  assert.equal(L.ledRows(free, row(free, 'Headlights'))[0]!.right, 'fits');
});

test('picture 4: a bought lens', () => {
  const a = look(null), l = look(L.setLamp(a, row(a, 'Headlights'), 'both', { make: 'lens' })), r = row(l, 'Headlights'), w = L.lensRow(r);
  assert.deepEqual(w.sizes.map((x) => x.text + (x.on ? '*' : '')), ['2', '3', '4', '5.5*', 'Other']);
  assert.equal(line(w.line), '5.5 mm is the largest that fits. Measure your lens at its widest part.');
  assert.deepEqual(L.lampChecks(l, r).map(line), ['Anvil makes the wall behind thicker, on the inside only.', 'Paint the seat silver before you glue the lens in.']);
  const big = look(L.setLamp(l, r, 'both', { lens: 7 })), rb = row(big, 'Headlights');
  assert.deepEqual([rb.state, line(L.lampWarnings(big, rb)[0]!), line(L.doneLine(big, rb).hint)], ['blocked', '7 mm does not fit. 5.5 mm is the largest that fits.', 'Choose a lens that fits first. Nothing is cut.']);
  assert.equal(L.lensRow(rb).sizes.at(-1)!.on, true);
});

test('picture 4b: painted, with a mark where the nose is smooth', () => {
  const none = { lamps: [] }, a = look(null, undefined, none), n = L.addLamp(a, { outline: L.readyLamp('round', [-60, -18, 12], NOSE, 130), from: 'shape' });
  const b = look(n.choices, undefined, none), l = look(L.setLamp(b, b.rows[0]!, 'both', { make: 'paint' }), undefined, none), r = l.rows[0]!;
  assert.equal(L.makeText(r, 'paint', 'dent'), 'Stays closed. This nose is smooth, so a small mark shows you where to paint.');
  assert.deepEqual([r.name, r.on[0]!.say!.mark, r.on.map((x) => x.step!.make), L.makeWords(l), line(L.doneLine(l, r).hint)], ['Headlights', 'dent', ['dent', 'dent'], 'Make 2 lamps', 'Nothing is cut yet. Next: Make 2 lamps.']);
  assert.deepEqual(L.lampChecks(l, r).map(line), ['Nothing to print and nothing to glue.', 'A lamp with its own edge needs no mark.']);
  const bare = look(L.setLamp(l, r, 'both', { mark: 'none' }), undefined, none);
  assert.deepEqual([bare.rows[0]!.state, L.lampsStep(bare)], ['plain', null]);
  // A lamp with its own edge gets no mark, unless one is asked.
  const c = look(L.setAll(look(null), 'paint'));
  assert.deepEqual([L.lampsStep(c), L.nextStep(c).kind, line(L.nextStep(c).hint), L.isBuilt(c)], [null, 'next', 'Nothing to cut. You paint these lamps.', true]);
  // On a solid body a mark needs no wall.
  assert.equal(L.nextStep(look(l.choices, undefined, none, SOLID)).kind, 'make');
});

const doubt = () => set(heads(), tails({ sure: false, why: 'It may be only a part of a larger lamp.' }, (at) => [edge('whole', [at[0], at[1] * 0.85, at[2]], 16, 5), edge('narrower', at, 8, 3)]));
test('picture 5: is this the whole taillight?', () => {
  const cars = doubt(), a = look(null, undefined, cars), l = look(L.setAll(a, 'glassled'), undefined, cars), r = row(l, 'Taillights'), n = L.nextStep(l);
  assert.equal(line(L.headLine(l)), '1 pair found. 1 pair to check.');
  assert.equal(`${r.ask!.bold} ${r.ask!.text}`, 'Is this the whole taillight? Anvil sees an edge round the yellow part, and more edges beside it.');
  assert.deepEqual([r.ask!.buttons.map((b) => b.text), r.ask!.link!.text, r.ask!.part.length, r.ask!.whole.length], [['Take the whole lamp', 'Only the yellow part', 'Not a lamp'], 'None of these? Click its corners yourself', 2, 2]);
  assert.deepEqual(lines(l), ['Headlights: Glass + LED, 3 mm', 'Taillights: your answer first']);
  assert.deepEqual([n.text, line(n.hint)], ['Make 2 headlights', 'Nothing is cut yet. The taillights stay closed until you answer.']);
  assert.equal(L.stepLamps(l).length, 2);

  const whole = look(L.press(l, r, r.ask!.buttons[0]!), undefined, cars), w = row(whole, 'Taillights');
  assert.deepEqual([w.ask, w.state, Math.round(w.on[0]!.outline!.points[2]![1] - w.on[0]!.outline!.points[0]![1])], [null, 'choose', 16]);
  assert.equal(row(look(L.press(l, r, r.ask!.buttons[1]!), undefined, cars), 'Taillights').ask, null);
  const not = look(L.press(l, r, r.ask!.buttons[2]!), undefined, cars);
  assert.deepEqual([not.rows.map((x) => x.name), not.nots.map((x) => x.name)], [['Headlights'], ['Taillights']]);
  assert.ok(row(look(L.putBack(not, not.nots[0]!), undefined, cars), 'Taillights').ask);
  // Corners, and dragging, are the page's.
  assert.equal(L.press(l, r, r.ask!.link!), null);
  const own = look(L.setLampOutline(l, r, shape([60, 17, 14], 12, 5), true), undefined, cars), o = row(own, 'Taillights');
  assert.deepEqual([o.ask, o.changed, o.on.map((x) => Math.round(x.at[1]))], [null, true, [-17, 17]]);
  // Back to the model's own edge.
  assert.equal(row(look(L.setLampOutline(own, o, null), undefined, cars), 'Taillights').changed, false);
});

test('the whole lamp takes its parts along', () => {
  const inner = pair(3, 'taillamp', 'Taillight, inner part', [60, -10, 14], 5, 4, { sure: false, why: 'It lies right beside the taillight: together they may be one lamp.' }, (at) => [edge('whole', [at[0], at[1] * 1.5, at[2]], 16, 5)]);
  const cars = set(heads(), tails(), inner), l = look(null, undefined, cars), r = row(l, 'Taillights, inner part');
  assert.equal(L.becomeTitle(r), 'The inner part of the taillights becomes');
  assert.match(line(L.nextStep(l).hint), /The inner part of the taillights stays closed until you answer/);
  const w = look(L.press(l, r, r.ask!.buttons[0]!), undefined, cars);
  assert.deepEqual(w.rows.map((x) => x.name), ['Headlights', 'Taillights']);
});

test('other doubts, no clear edge, and an open car without questions', () => {
  const fog = pair(3, 'frontlamp', 'Low front lamp', [-60, -12, 4], 4, 2, { sure: false, why: 'It sits low on the nose: a fog light or an indicator, or only trim.' }), cars = set(heads(), fog), l = look(null, undefined, cars), r = row(l, 'Low front lamps');
  assert.deepEqual([r.ask!.bold, r.ask!.buttons.map((b) => b.text)], ['Is this a lamp?', ['It is a lamp', 'Not a lamp']]);
  // Choosing something for it is an answer too.
  assert.equal(row(look(L.setLamp(l, r, 'both', { make: 'glass' }), undefined, cars), 'Low front lamps').ask, null);
  assert.equal(row(look(null, undefined, cars, { ...HOLLOW, openCar: true }), 'Low front lamps').ask, null);
  const vague = set(heads(), tails({ clean: { points: [], rounds: [], doubt: [], within: 0, sure: false } as unknown as EngineLamp['clean'] })), v = row(look(null, undefined, vague), 'Taillights');
  assert.deepEqual([v.ask!.kind, v.ask!.buttons.map((b) => b.act)], ['edge', ['corners', 'put', 'reply']]);
  // Everything painted and one in doubt: one can go on.
  const p = look(L.setAll(l, 'paint'), undefined, cars);
  assert.deepEqual([L.nextStep(p).kind, line(L.nextStep(p).hint)], ['next', 'Nothing to cut. The low front lamps stay closed until you answer.']);
});

test('picture 5b: an LED put on by hand', () => {
  const a = look(L.setAll(look(null), 'glassled')), n = L.addLed(a, [-58, -9, 15], [-0.8, 0, 0.6]), l = look(n.choices), r = L.rowOf(l, n.key)!;
  assert.deepEqual([r.name, r.kind, r.sides, r.on.map((x) => x.at[1]), L.makeWords(l)], ['Your own LED', 'led', 'both', [-9, 9], 'Make 4 lamps and 2 LEDs']);
  assert.equal(line(L.doneLine(l, r).hint), 'Nothing is cut yet. Next: Make 4 lamps and 2 LEDs.');
  assert.deepEqual([L.aimWords(r), L.moreText(l, r)], [{ ahead: 'Straight ahead', surface: 'Same way as the surface' }, 'place in mm, tilt, holder']);
  const step = L.stepLamps(l).filter((x) => x.at);
  assert.deepEqual(step.map((x) => [x.make, x.at, x.normal.map((v) => v + 0), x.led!.d, x.points]), [['led', [-58, -9, 15], [-0.8, 0, 0.6], 3, undefined], ['led', [-58, 9, 15], [-0.8, 0, 0.6], 3, undefined]]);
  const glow = look(L.setLamp(l, r, 'both', { glow: true, aim: 'surface', tilt: 10 }));
  assert.deepEqual(L.stepLamps(glow).filter((x) => x.at).map((x) => [x.make, x.aim, x.tilt]), [['glow', 'surface', 10], ['glow', 'surface', 10]]);
  // One side only; into the middle there is one.
  const left = look(L.setSides(l, r, 'left'));
  assert.deepEqual([L.rowOf(left, n.key)!.on.length, L.makeWords(left)], [1, 'Make 4 lamps and 1 LED']);
  const mid = look(L.moveLed(l, r, [-58, 0.1, 15], [-1, 0, 0]));
  assert.deepEqual([L.rowOf(mid, n.key)!.sides, L.makeWords(mid)], ['centre', 'Make 4 lamps and 1 LED']);
  assert.equal(L.rowOf(look(L.moveLed(mid, L.rowOf(mid, n.key)!, [-58, 6, 15], [-1, 0, 0])), n.key)!.on.length, 2);
  // "All lamps at once" leaves it alone; Remove it.
  assert.equal(L.rowOf(look(L.setAll(l, 'paint')), n.key)!.on[0]!.say!.make, 'led');
  assert.equal(look(L.removeLamp(l, r)).rows.length, 2);
});

test('picture 6: an LED that does not fit', () => {
  const said = (): Said => ({ leds: [ok(3), tight(4), { ...no('wide'), meets: 'wheel' }] });
  const both = (at: Vec3): Said => (at[0] < 0 ? { leds: [ok(3), tight(4), at[1] < 0 ? no('wide') : no('behind', 'wheel')] } : {});
  const a = look(L.setAll(look(null), 'glassled')), l = look(L.setLamp(a, row(a, 'Headlights'), 'both', { led: '5' }), both), r = row(l, 'Headlights'), w = L.lampWarnings(l, r)[0]!;
  assert.deepEqual([w.kind, w.bad, line(w)], ['noled', true, '5 mm does not fit. It is too wide and meets the wheel well.']);
  assert.deepEqual(w.buttons.map((b) => b.text + (b.main ? '*' : '')), ['Use 1.8 mm*', 'Clear glass only']);
  assert.deepEqual(L.ledRows(l, r).slice(1, 3).map((x) => [x.right, x.text]), [['tight', 'Its wires have 4 mm, 5 is better.'], ['no room', '']]);
  assert.deepEqual([r.state, line(L.doneLine(l, r).hint), L.doneLine(l, r).blocked], ['blocked', 'Choose an LED that fits first. Nothing is cut.', true]);
  assert.equal(L.stepLamps(l).length, 2, 'only the taillights are cut');
  assert.equal(row(look(L.press(l, r, w.buttons[0]!), both), 'Headlights').on[0]!.say!.led, '1.8');
  assert.equal(row(look(L.press(l, r, w.buttons[1]!), both), 'Headlights').on[0]!.say!.make, 'glass');
  // Made before: the button does not close it, it waits.
  const was = look(a.choices, said), next = look(l.choices, both, CAR, made(was));
  assert.deepEqual([L.nextStep(next).disabled, line(L.nextStep(next).hint)], [true, 'What you chose for the headlights does not fit.']);
});

test('picture 6b: a lamp that is a hole already, and glass too thin at an edge', () => {
  const said = (at: Vec3): Said => (at[0] < 0 ? { hole: true, see: 1, lens: { largest: 9 }, leds: [no('hole'), no('hole'), no('hole')] } : {});
  const a = look(null, said), b = look(L.setLamp(a, row(a, 'Headlights'), 'both', { make: 'glass' }), said), q = L.glassQuery(b)!;
  const part = (id: string, least: number) => ({ id, name: id, verts: 1, tris: 1, hole: true, thick: 0.7, least, leastAt: [-60, -18, 9] as Vec3, size: [6, 6] as [number, number], frame: { o: [-60, -18, 12] as Vec3, u: [0, 1, 0] as Vec3, v: [0, 0, 1] as Vec3, w: [1, 0, 0] as Vec3 } });
  const l = look(b.choices, said, CAR, HOLLOW, { glass: { key: q.key, parts: [part('lamp1-', 0.45), part('lamp1+', 0.6)], missing: [] } }), r = row(l, 'Headlights');
  assert.deepEqual(L.makeCards(l, r).map((c) => c.no), ['', 'no room', 'no room', 'not here', '']);
  const w = L.lampWarnings(l, r);
  assert.deepEqual(w.map(line), ['This lamp is already a hole in the model. The glass fills it and has no ledge to rest on.', 'Too thin at its lower edge. Only 0.45 mm, so it can break.']);
  assert.deepEqual(w[1]!.buttons.map((x) => x.text), ['Leave it open', 'Drag the edge']);
  assert.equal(L.moreText(l, r), 'outline, sizes, saved sets');
  // All at once: plain glass here, and it says why. Nothing was cut there, so painting it closes nothing.
  const all = look(L.setAll(a, 'glassled'), said);
  assert.deepEqual([row(all, 'Headlights').on[0]!.say!.make, L.listLines(all)[1]!.note], ['glass', 'No LED fits here.']);
  const after = look(L.setLamp(b, row(b, 'Headlights'), 'both', { make: 'paint' }), said, CAR, made(b, {}, true));
  assert.deepEqual([L.makeWords(after), row(after, 'Headlights').state], ['', 'plain']);
});

test('picture 7: no lamps found, and none wanted', () => {
  const none = { lamps: [] }, l = L.lampList(none, null, null, { ...HOLLOW, openCar: true }), n = L.nextStep(l);
  assert.equal(line(L.headLine(l)), 'No lamps found on this car.');
  assert.deepEqual([n.kind, n.text, n.red, line(n.hint)], ['none', 'No lamps on this car', false, 'Lamps are never needed. You can go on without.']);
  assert.equal(L.moreText(l, null), 'look again, sizes, saved sets');
  assert.deepEqual(L.emptyPage(l).map((x) => x.bold || x.text), ['An open car without windows can still have lamps.', 'Is there a lamp on the model?', 'No edge there? Put one on', 'Only a light?']);
  assert.deepEqual(L.READY_LAMPS.map((x) => x.text), ['Round', 'Long', 'Slanted']);
  const no = L.lampList(none, L.noLamps(l.choices), null, HOLLOW);
  assert.deepEqual([no.kind, L.nextStep(no).kind], ['none', 'next']);
  // No lamps while some are made: they are closed again. What was chosen is kept.
  const a = look(L.setAll(look(null), 'glass')), off = look(L.noLamps(a.choices), undefined, CAR, made(a));
  assert.deepEqual([L.lampsStep(off), L.makeWords(off)], [null, 'Close 4 lamps']);
  assert.equal(L.makeWords(look(L.noLamps(off.choices, false))), 'Make 4 lamps');
});

test('a skin without thickness: a wall first, and only Scan Hollow can make it', () => {
  const SKIN: Body = { ...SOLID, skin: true }, a = look(null, undefined, CAR, SKIN), l = look(L.setAll(a, 'glassled'), undefined, CAR, SKIN), n = L.nextStep(l);
  assert.equal(line(L.headLine(l)), 'The body has no wall yet. Choose now, cut later.');
  assert.deepEqual([n.kind, n.text, n.second], ['scan', 'Go to Scan Hollow', null]);
  assert.equal(L.hollowPlan(l)!.steps[0], 'Scan Hollow makes the wall');
  // "Keep it solid" was said when it still was: it changes nothing here. And lamps from before are not sent to Repair, which cannot help.
  const keep = look(L.keepSolid(l.choices), undefined, CAR, SKIN);
  assert.equal(L.nextStep(keep).kind, 'scan');
  const failed = { ...SKIN, step: L.lampsStep(look(L.setAll(look(null), 'glass'))), info: { notClosed: true, lamps: [] } as unknown as Body['info'] };
  for (const c of [L.setAll(a, 'glass'), L.setAll(a, 'paint'), null]) assert.notEqual(L.nextStep(look(c, undefined, CAR, failed)).kind, 'repair');
});

test('"It is a lamp" stays when Anvil does not find that lamp on the turned car, though nothing was chosen for it yet', () => {
  const low = pair(3, 'frontlamp', 'Low front lamp', [-62, -12, 6], 5, 2, { sure: false, why: 'It sits low on the nose.' }), cars = set(heads(), tails(), low), names = (l: List) => l.rows.map((r) => [r.name, r.sides, r.state]);
  const a = look(null, undefined, cars), row = () => a.rows.find((r) => r.ask)!, yes = L.answerLamp(a, row(), 'yes'), b = look(yes, undefined, cars);
  // Not found any more: still a pair, still to be chosen, no question again.
  const lost = look(yes, undefined, CAR), r = lost.rows.find((x) => x.saved)!;
  assert.deepEqual([r.sides, r.state, r.ask, r.on.map((x) => x.outline?.points.length), lost.rows.length], ['both', 'choose', null, [8, 8], b.rows.length], JSON.stringify(names(lost)));
  assert.equal(r.name, 'Low front lamps', 'by the name it had');
  // On a car that was turned about it is at the other end, and called so.
  const out = L.lampsToCarry(yes), back = (o: Outline) => ({ ...o, points: o.points.map((p) => [-p[0], -p[1], p[2]] as Vec3), normal: [-o.normal[0], -o.normal[1], o.normal[2]] as Vec3, off: 0, edge: 0, how: 'moved', sure: true, why: '' });
  const about = L.movedLamps(yes, { outlines: out.outlines.map(back), spots: out.spots.map((s) => ({ at: [-s.at[0], -s.at[1], s.at[2]] as Vec3, normal: s.normal, off: 0, size: 1, sure: true })), turned: { about: true, crossed: true, aside: false } } as unknown as Parameters<typeof L.movedLamps>[1]).choices;
  assert.ok(look(about, undefined, CAR).rows.some((x) => x.name === 'Low rear lamps' && x.end === 'rear' && x.sides === 'both'));
  assert.deepEqual(L.cleanLampChoices(JSON.parse(JSON.stringify(yes))), yes, 'read back from a project the same');
  // So with "Take the whole lamp", and with an answer from an older project, that does not say on which sides it is.
  const { sides: _, ...old } = yes.lamps[0]!;
  assert.equal(look({ lamps: [old] }, undefined, CAR).rows.find((x) => x.saved)!.sides, 'both');
  // Something can be chosen for it as for any other, and "Not a lamp" takes it out.
  const glass = look(L.setLamp(lost, r, 'both', { make: 'glass' }), undefined, CAR);
  assert.equal(L.makeWords(glass), 'Make 2 lamps');
  assert.equal(look(L.answerLamp(lost, r, 'not'), undefined, CAR).rows.length, CAR.lamps.length / 2);
  // Found again, by another name and as a larger one round it: one row, not two.
  const wide = pair(7, 'frontlamp', 'Front lamp', [-62, -12, 6], 5.2, 2.2);
  assert.equal(look(yes, undefined, set(heads(), tails(), wide)).rows.length, b.rows.length);
});

test('picture 7b: a solid body', () => {
  const a = look(null, undefined, CAR, SOLID), l = look(L.setAll(a, 'glassled'), () => ({ solid: true, wall: 99, leds: [ok(99), ok(99), ok(99)] }), CAR, SOLID), n = L.nextStep(l);
  assert.equal(line(L.headLine(l)), 'The body is still solid. Choose now, cut later.');
  assert.deepEqual([n.kind, n.text, n.second, line(n.hint)], ['master', 'Go to Master Hollow', { kind: 'solid', text: 'Keep it solid, cut them now' }, 'Nothing is cut yet.']);
  assert.deepEqual(L.hollowPlan(l), { title: 'What happens next', steps: ['Master Hollow makes the wall', 'You come back here', 'Make 4 lamps'], text: 'An LED holder needs the finished wall behind it. Your choices are kept.' });
  const keep = look(L.keepSolid(l.choices), undefined, CAR, SOLID);
  assert.deepEqual([L.nextStep(keep).kind, L.nextStep(keep).text, L.hollowPlan(keep)], ['make', 'Make 4 lamps', null]);
});

test('picture 8: sizes, tags and saved sets', () => {
  const l = look(L.setAll(look(null), 'glassled')), z = l.sizes, tag = (name: string) => L.SIZE_TABS.flatMap((t) => t.fields).find((f) => f.name === name)!.tag(z, l.leds['3']);
  assert.deepEqual(['holder', 'ledRoom', 'd', 'collar', 'glass', 'ledge', 'wall'].map(tag), ['Holder wall 0.8', 'Room round the LED 0.1', 'LED 3 wide, 5.5 long', 'Collar 3.8 wide', 'Glass 0.8', 'Ledge 0.6', 'Wall behind it 0.6']);
  assert.equal(L.setNow(l, []), 'usual');
  const typed = look(L.setLedSize(L.setSize(l.choices, 'wires', 7), '3', 'length', 6)), set1 = { id: 'mine', ...L.readLampSet(JSON.parse(JSON.stringify(L.setToSave(typed))))! };
  assert.deepEqual([typed.sizes.wires, typed.leds['3'].length, L.setNow(typed, []), L.setNow(typed, [set1])], [7, 6, '', 'mine']);
  const usual = look(L.useLampSet(typed.choices, null));
  assert.deepEqual([usual.sizes.wires, usual.choices.leds, L.makeWords(usual)], [5, undefined, 'Make 4 lamps']);
  assert.equal(look(L.useLampSet(usual.choices, set1)).sizes.wires, 7);
  assert.equal(L.setSize(typed.choices, 'wires', null).sizes, undefined);
  assert.deepEqual(L.setSize(typed.choices, 'wires', -4), typed.choices, 'a silly size changes nothing');
  assert.equal(L.readLampSet('x'), null);
  assert.equal(L.stepLamps(look(L.setRound(l.choices, false)))[0]!.round, false);
});

// ------------------------------------------------------------ the rules
test('all at once: the largest LED that fits and is not deep, paint where glass is too narrow', () => {
  const a = look(null), deep = look(L.setAll(a, 'glassled'), () => ({ leds: [ok(5, 7), ok(3, 8.5), ok(1, 9)] })), r = row(deep, 'Headlights');
  assert.equal(r.on[0]!.say!.led, '1.8');
  assert.equal(L.ledRows(deep, r)[1]!.text, 'It ends 8.5 mm deep, so its light is weak.');
  const picked = look(L.setLamp(deep, r, 'both', { led: '3' }), () => ({ leds: [ok(5, 7), ok(3, 8.5), ok(1, 9)] }));
  assert.deepEqual(L.lampWarnings(picked, row(picked, 'Headlights')).map((x) => x.kind), ['deep']);
  assert.equal(row(look(L.setAll(a, 'glassled'), () => ({ leds: [ok(5), ok(3), ok(1)] })), 'Headlights').on[0]!.say!.led, '5');

  const narrow = (at: Vec3): Said => (at[0] > 0 ? { see: 0.39 } : {}), n = look(L.setAll(a, 'glass'), narrow), t = row(n, 'Taillights');
  assert.deepEqual([t.on[0]!.say!.make, t.state, L.listLines(n)[2]!.note, L.makeWords(n)], ['paint', 'plain', 'Too narrow for glass, so painted.', 'Make 2 lamps']);
  // One can still take glass for it.
  const g = look(L.setLamp(n, t, 'both', { make: 'glass' }), narrow);
  assert.deepEqual([row(g, 'Taillights').on[0]!.say!.make, L.makeWords(g), L.lampWarnings(g, row(g, 'Taillights')).map(line)], ['glass', 'Make 4 lamps', ['This lamp is narrow. You see through only 39% of its glass.']]);
  // Only a tight one: glass without an LED.
  assert.equal(row(look(L.setAll(a, 'glassled'), () => ({ leds: [tight(2), no('wide'), no('wide')] })), 'Headlights').on[0]!.say!.make, 'glass');
  assert.equal(row(look(L.setAll(a, 'lens'), () => ({ lens: { largest: 1.3 } })), 'Headlights').on[0]!.say!.make, 'paint');
});

test('four round lamps, a lamp in the middle, and one that has no twin', () => {
  const four = set(pair(1, 'headlamp', 'Outer headlight', [-60, -20, 12]), pair(2, 'headlamp', 'Inner headlight', [-60, -12, 12]), tails(), [lamp('lamp3', 'rearlamp', 'Middle lamp', [60, 0, 14], 20, 3)], [lamp('lamp4+', 'frontlamp', 'Low front lamp', [-60, 15, 4], 4, 2)]);
  const l = look(null, undefined, four);
  assert.deepEqual(l.rows.map((r) => [r.name, r.sides]), [['Outer headlights', 'both'], ['Inner headlights', 'both'], ['Low front lamp', 'right'], ['Taillights', 'both'], ['Middle lamp', 'centre']]);
  assert.equal(line(L.headLine(l)), '3 pairs and 2 lamps found. Click one on the car or in the list.');
  assert.equal(L.becomeTitle(row(l, 'Middle lamp')), 'The middle lamp becomes');
  assert.equal(L.makeWords(look(L.setAll(l, 'glass'), undefined, four)), 'Make 8 lamps');
});

test('left and right can differ', () => {
  const a = look(L.setAll(look(null), 'glassled')), r = row(a, 'Headlights'), l = look(L.setLamp(a, r, 'left', { make: 'paint' })), h = row(l, 'Headlights');
  assert.deepEqual([h.apart, lines(l)[1], L.sayOf(h), L.sayOf(h, 'left')!.make, L.sayOf(h, 'right')!.make, L.makeWords(l)], [true, 'Headlights: left and right differ', null, 'paint', 'glassled', 'Make 3 lamps']);
  const one = look(L.setLamp(look(null), row(look(null), 'Headlights'), 'right', { make: 'glass' }));
  assert.equal(lines(one)[1], 'Headlights: Right: clear glass');
});

test('a changed choice shows, and closing too', () => {
  const a = look(L.setAll(look(null), 'glassled')), body = made(a), r = row(a, 'Headlights'), l = look(L.setLamp(a, r, 'both', { led: '1.8' }), undefined, CAR, body);
  assert.deepEqual([row(l, 'Headlights').state, row(l, 'Taillights').state, L.makeWords(l), L.isBuilt(l)], ['changed', 'made', 'Make 2 lamps again', false]);
  const shut = look(L.setLamp(a, r, 'both', { make: 'paint' }), undefined, CAR, body);
  assert.equal(L.makeWords(shut), 'Close 2 lamps');
  assert.equal(L.stepKey(a), L.stepKey(look(L.setAll(look(null), 'glassled'))));
  assert.notEqual(L.stepKey(a), L.stepKey(l));
});

test('a lamp the engine did not make, tape, and a body that is not closed', () => {
  const a = look(L.setAll(look(null), 'glass')), body = made(a);
  body.info!.lamps[0] = { ...body.info!.lamps[0]!, made: false, notes: ['off'] };
  const l = look(a.choices, undefined, CAR, body), r = row(l, 'Headlights');
  assert.deepEqual([r.state, L.lampWarnings(l, r).map(line)], ['failed', ['This lamp was not made. It does not lie on the body. Drag it onto the car.']]);
  body.info!.lamps[0] = { ...body.info!.lamps[0]!, notes: ['tape'] };
  const t = look(a.choices, undefined, CAR, body), w = L.lampWarnings(t, row(t, 'Headlights'))[0]!;
  assert.deepEqual([line(w), w.buttons.map((b) => b.text)], ['There is tape on the left headlight. Anvil did not cut under the tape.', ['Cut it anyway']]);
  assert.equal(L.listLines(t)[1]!.note, 'There is tape on it.');
  assert.equal(L.stepLamps(look(L.press(t, row(t, 'Headlights'), w.buttons[0]!)))[0]!.overTape, true);
  // No glass to print for a lamp that is still closed, until it is to be cut after all.
  assert.deepEqual([a, t, look(L.press(t, row(t, 'Headlights'), w.buttons[0]!), undefined, CAR, body)].map((x) => L.glassQuery(x)!.params.lamps.length), [4, 3, 4]);
  assert.equal(L.nextStep(look(a.choices, undefined, CAR, { ...made(a), info: { made: 0, lamps: [], warnings: [], notClosed: true } })).kind, 'repair');
  // Nothing is said to be made then, and there is nothing to print.
  const n = look(a.choices, undefined, CAR, { ...made(a), info: { made: 0, lamps: [], warnings: [], notClosed: true } }), h = row(n, 'Headlights');
  assert.deepEqual([line(L.headLine(n)), L.lampCounts(n).madeLamps, L.madePage(n), L.printFiles(n), h.state], ['No lamp is cut. The body is not one closed solid. Repair it first.', 0, null, null, 'failed']);
  assert.deepEqual(L.lampWarnings(n, h).filter((w) => w.kind === 'failed').map((w) => [line(w), w.buttons.length]), [['This lamp was not made. The body is not one closed solid. Repair it first.', 0]]);
});

test('adding a lamp: on both sides, over a found one, in the middle', () => {
  const a = look(null), n = L.addLamp(a, { outline: shape([-60, 10, 6], 5, 3), from: 'click' }), l = look(n.choices), r = L.rowOf(l, n.key)!;
  assert.deepEqual([r.name, r.own, r.on.map((x) => Math.round(x.at[1])), r.on.map((x) => x.id)], ['Front lamps', true, [-10, 10], ['own1-', 'own1+']]);
  const over = L.addLamp(a, { outline: shape([-60, -18, 12], 7, 6.5), from: 'corners' }), o = look(over.choices);
  assert.deepEqual([over.key, o.rows.length, row(o, 'Headlights').changed], ['lamp1-', 2, true]);
  const mid = L.addLamp(a, { outline: shape([60, 0, 20], 12, 3), from: 'shape' }), m = L.rowOf(look(mid.choices), mid.key)!;
  assert.deepEqual([m.name, m.sides, m.on.length], ['Rear lamp', 'centre', 1]);
  assert.equal(look(L.removeLamp(l, r)).rows.length, 2);
  for (const k of ['round', 'long', 'slanted'] as const) {
    const s = L.readyLamp(k, [-60, -18, 12], NOSE, 130), t = L.readyLamp(k, [-60, 18, 12], NOSE, 130);
    assert.deepEqual(s.points.map((p) => Math.round(p[1] * 100)).sort(), t.points.map((p) => Math.round(-p[1] * 100)).sort(), `${k} is the same on both sides`);
  }
});

test('the glass and the LED follow how the car and the glass are printed', () => {
  assert.deepEqual([L.lampSizes('resin').holder, L.lampSizes('fdm').holder, L.lampSizes('resin', 'fdm').glass], [0.8, 1.2, 1]);
  const l = look(L.setAll(look(null), 'glassled')), mem = L.cleanLampMemory(null), t = L.howItFitted(l, mem, 'led', 'tight')!;
  assert.deepEqual([t.choices.sizes!.ledRoom, t.memory.room, t.choices.tried], [0.15, { 'led resin': 0.15 }, { led: 'tight' }]);
  assert.equal(look(null, undefined, CAR, HOLLOW, { memory: t.memory }).sizes.ledRoom, 0.15, 'the next car starts with it');
  assert.equal(look(null, undefined, CAR, { ...HOLLOW, process: 'fdm' }, { memory: t.memory }).sizes.ledRoom, 0.15, 'filament has its own start');
  const loose = L.howItFitted(l, mem, 'glass', 'loose')!, again = L.howItFitted(look(loose.choices), loose.memory, 'glass', 'loose')!;
  assert.deepEqual([loose.choices.sizes!.room, again.choices.sizes!.room, L.howItFitted(look(again.choices), mem, 'glass', 'loose')], [0.05, 0, null]);
  assert.deepEqual(L.cleanLampMemory({ last: 'x', room: { 'led fdm': 9, 'glass resin': 0.2, a: 1 }, glassIn: 'fdm' }), { last: null, room: { 'glass resin': 0.2 }, glassIn: 'fdm' });
});

test('what was learned later does not touch a car that has its lamps, and undo takes it back', () => {
  const none = L.cleanLampMemory(null), a = look(L.setAll(look(null, undefined, CAR, HOLLOW, { memory: none }), 'glassled')), body = made(a), t = L.howItFitted(a, none, 'led', 'tight')!, memory = { ...t.memory, glassIn: 'fdm' as const };
  // Too tight: this car is made again with more room. Undone: as it was, and made.
  assert.deepEqual([L.makeWords(look(t.choices, undefined, CAR, body, { memory })), L.isBuilt(look(a.choices, undefined, CAR, body, { memory }))], ['Make 4 lamps again', true]);
  // A new car starts with all of it, and keeps it when more is learned after that.
  const next = look(null, undefined, CAR, HOLLOW, { memory }), b = look(L.setAll(next, 'glass'));
  assert.deepEqual([next.sizes.ledRoom, next.sizes.glass, L.glassPrint(next.choices), b.sizes, b.choices.start], [0.15, 1, 'fdm', next.sizes, { room: { 'led resin': 0.15 }, glassIn: 'fdm' }]);
  assert.deepEqual(look(b.choices, undefined, CAR, HOLLOW, { memory: { ...memory, glassIn: 'resin', room: { 'led resin': 0.3 } } }).sizes, b.sizes);
  // It goes along in the project file, but alone it says nothing about a car.
  assert.deepEqual(L.cleanLampChoices(JSON.parse(JSON.stringify(b.choices))), b.choices);
  assert.equal(L.cleanLampChoices({ lamps: [], start: { glassIn: 'fdm' } }), null);
  assert.equal(L.setNow(b, []), 'usual');
});

test('the next car starts with the same wish', () => {
  const a = look(null), m = L.rememberMake(L.cleanLampMemory(null), 'glassled'), c = L.startWith(a, m)!;
  assert.equal(L.makeWords(look(c)), 'Make 4 lamps');
  assert.equal(L.startWith(look(c), m), null);
  assert.equal(L.startWith(a, null), null);
});

test('a tilt or a lens out of its range is left out, and the panel has the same range', () => {
  const say = (more: object) => L.cleanLampChoices({ lamps: [{ id: 'lamp1-', at: [-60, -18, 12], size: 8, end: 'front', say: { left: { make: 'glassled', ...more } } }] })!.lamps[0]!.say!.left!;
  assert.deepEqual([L.TILTS, L.LENSES], [[-30, 30], [0.5, 30]]);
  assert.deepEqual([say({ tilt: L.TILTS[1] }).tilt, say({ tilt: 31 }).tilt, say({ lens: L.LENSES[0] }).lens, say({ lens: 0.3 }).lens, say({ lens: 31 }).lens], [30, undefined, 0.5, undefined, undefined]);
});

test('every size has a field under More, but for the wheel', () => {
  const fields = L.SIZE_TABS.flatMap((t) => t.fields), names = fields.map((f) => f.name);
  assert.deepEqual(L.SIZE_NAMES.filter((n) => !names.includes(n)), ['wheel']);
  assert.deepEqual(['d', 'length', 'collar', 'collarLong'].filter((n) => !names.includes(n as never)), []);
  assert.equal(new Set(names).size, names.length);
});

test('an LED is kept as the engine cuts it: its collar no smaller than the LED', () => {
  const l = look(L.setLedSize(L.setLedSize(L.setAll(look(null), 'glassled'), '3', 'd', 4.4), '3', 'collarLong', 5));
  assert.deepEqual([l.leds['3'], L.ledRange('collar', l.leds['3']), L.ledRange('collarLong', l.leds['3'])], [{ d: 4.4, length: 5.5, collar: 4.4, collarLong: 3.3 }, [4.4, 15], [0, 3.3]]);
});

test('what the engine says about a lamp it made is told, also when Anvil does not know the word', () => {
  const a = look(L.setAll(look(null), 'glassled')), tell = (note: string, isMade = true) => {
    const body = made(a);
    body.info!.lamps[0] = { ...body.info!.lamps[0]!, made: isMade, notes: [note] };
    const l = look(a.choices, undefined, CAR, body), r = row(l, 'Headlights');
    return [r.state, L.listLines(l)[1]!.note, ...L.lampWarnings(l, r).map(line)];
  };
  for (const note of ['seen', 'holder', 'ledge', 'solid', 'wide', 'behind', 'something-new']) {
    const [state, small, ...boxes] = tell(note);
    assert.equal(state, 'made', note);
    assert.ok(small && boxes.length === 1 && boxes[0]!.startsWith(small), `${note}: ${small} / ${boxes}`);
  }
  assert.deepEqual(tell('something-new').slice(1), ['Look at this lamp on the car.', 'Look at this lamp on the car. Anvil made it, but not all of it went as it should.']);
  assert.deepEqual(tell('beside', false), ['failed', 'It was not made: the LED runs into the lamp beside it.', 'This lamp was not made. Its LED runs into the lamp beside it. Take a smaller LED, or move the two apart.']);
  assert.deepEqual(tell('something-new', false).slice(2), ['This lamp was not made. Anvil found no way to cut it. Choose something else for it, or paint it.']);
  // (These two are told by the user's own sizes.)
  for (const note of ['deep', 'sideways']) assert.deepEqual(tell(note), ['made', '']);
});

test('"Cut it anyway" is only for that lamp', () => {
  const a = look(L.setAll(look(null), 'glassled')), body = made(a);
  for (const x of body.info!.lamps.slice(2)) Object.assign(x, { made: false, notes: ['tape'] });
  const l = look(L.setLamp(a, row(a, 'Headlights'), 'both', { led: '5' }), () => ({ leds: [ok(3), ok(2), no('wide')] }), CAR, body), x = L.cutAnyway(l, row(l, 'Taillights'))!;
  assert.deepEqual(x.step.lamps, body.step!.lamps.map((s, i) => (i < 2 ? s : { ...s, overTape: true })));
  assert.equal(L.cutAnyway(l, row(l, 'Headlights')), null);
  const after = look(x.choices, () => ({ leds: [ok(3), ok(2), no('wide')] }), CAR, { ...body, step: x.step, info: { ...body.info!, lamps: x.step.lamps.map((s) => ({ ...body.info!.lamps[0]!, id: s.id })) } });
  assert.deepEqual([row(after, 'Taillights').state, row(after, 'Headlights').state], ['made', 'blocked']);
  // One side alone.
  assert.deepEqual(L.cutAnyway(l, row(l, 'Taillights'), 'left')!.step.lamps.map((s) => !!s.overTape), [false, false, true, false]);
});

test('Final check says what was not made, does not fit or was changed', () => {
  const none = { lamps: [] }, a = look(L.setAll(look(null), 'glassled')), b = made(a), text = (l: List | null, c: Choices, body: Body) => { const x = L.finalLine(l, c, 'resin', body.step ?? null, body.info); return [x.state, x.text]; };
  assert.deepEqual(text(null, none, HOLLOW), ['info', 'None made. Paint them, or make them of clear glass or with an LED.']);
  assert.deepEqual(text(null, { ...none, none: true }, HOLLOW), ['ok', 'No lamps on this car.']);
  assert.deepEqual(text(a, a.choices, HOLLOW), ['warn', 'You chose what they become, but they are not made yet.']);
  assert.deepEqual(text(null, a.choices, HOLLOW), ['warn', 'You chose what they become, but they are not made yet.']);
  const p = look(L.setAll(look(null), 'paint'));
  assert.deepEqual([text(p, p.choices, HOLLOW), text(null, p.choices, HOLLOW)], Array(2).fill(['ok', 'Painted: nothing is cut.']));
  const m = look(a.choices, undefined, CAR, b);
  assert.deepEqual([text(m, a.choices, b), text(null, a.choices, b)], Array(2).fill(['ok', '4 made, 4 with room for an LED.']));
  // One chosen anew, once the car is looked at and when only the project is known.
  const led = L.setLamp(a, row(a, 'Headlights'), 'both', { led: '1.8' }), c = look(led, undefined, CAR, b);
  assert.deepEqual([text(c, led, b), text(null, led, b)], Array(2).fill(['warn', 'Changed since they were made: the headlights.']));
  // One that has no room, and is not in the step.
  const small = () => ({ leds: [ok(3), no('wide'), no('wide')] as [FitVerdict, FitVerdict, FitVerdict] }), three = L.setLamp(a, row(a, 'Headlights'), 'both', { led: '3' }), half: Body = { ...b, step: { ...b.step!, lamps: b.step!.lamps.slice(2) }, info: { ...b.info!, lamps: b.info!.lamps.slice(2) } };
  assert.deepEqual(text(look(three, small, CAR, half), three, half), ['warn', 'What you chose for the headlights does not fit.']);
  assert.deepEqual(text(null, three, half), ['warn', 'Not made yet: the headlights.']);
  // Made, but without its LED.
  const dark = made(a);
  dark.info!.lamps[0]!.notes = ['behind'];
  assert.deepEqual(text(null, a.choices, dark), ['warn', 'Made with glass, but no LED fits: headlight, left.']);
  dark.info!.lamps[0] = { ...dark.info!.lamps[0]!, made: false, notes: ['tape'] };
  assert.deepEqual(text(null, a.choices, dark), ['warn', 'Not made: headlight, left. There is tape on it.']);
  assert.deepEqual(L.finalLine(null, a.choices, 'resin', b.step!, null, 'Oh.').text, 'Oh.');
});

test('a damaged lamps step of a file: what is whole stays as it was, the rest goes', () => {
  const l = look(rich()), step = L.lampsStep(l)!, there = JSON.parse(JSON.stringify({ ...step, on: 'mark' }));
  assert.deepEqual(L.cleanLampsStep(structuredClone(there)), there);
  assert.equal(L.isBuilt(look(rich(), undefined, CAR, { ...made(l), step: L.cleanLampsStep(there) })), true);
  const good = { id: 'a', name: 'a', make: 'glass', normal: [1, 0, 0], points: [[0, 0, 0], [0, 1, 0], [0, 0, 1]] };
  for (const bad of [null, 5, {}, { lamps: 1 }, { sizes: {}, lamps: [] }, { lamps: [{ ...good, normal: undefined }] }, { lamps: [{ ...good, normal: [0, 0, 0] }] }, { lamps: [{ ...good, points: [null, null, null] }] }, { lamps: [{ ...good, points: [[0, 0, null], [0, 1, 0], [0, 0, 1]] }] }, { lamps: [{ ...good, make: 'toString' }] }, { lamps: [{ ...good, make: 'led' }] }, { lamps: [{ ...good, make: 'lens', lens: 'x' }] }, { lamps: [null] }]) assert.equal(L.cleanLampsStep(bad), null, JSON.stringify(bad));
  const some = L.cleanLampsStep({ sizes: { glass: 'x', wall: -3, ledge: 0.7 }, lamps: [null, good, { ...good, normal: 1 }] })!;
  assert.deepEqual([some.lamps, some.sizes.glass, some.sizes.wall, some.sizes.ledge], [[good], 0.8, 0.6, 0.7]);
  // And the list can be made with it.
  assert.equal(look(L.setAll(look(null), 'glass'), undefined, CAR, { ...HOLLOW, step: some, info: { made: 1, warnings: [], lamps: [] } }).kind, 'lamps');
});

test('what goes to the engine: only what is not known, and an LED of the own size', () => {
  const l0 = L.lampList(CAR, null, null, HOLLOW), q = L.fitQuery(l0)!;
  assert.deepEqual([q.lamps.length, q.leds.map((x) => x.d), new Set(q.lamps.map((x) => x.id)).size], [4, [1.8, 3, 5], 4]);
  assert.ok(!('deep' in q.sizes) && !('least' in q.sizes));
  const a = look(L.setAll(look(null), 'glassled')), r = row(a, 'Headlights'), own = L.setLamp(a, r, 'both', { led: 'own' }), k = look(own);
  assert.deepEqual([L.sayOf(row(k, 'Headlights'))!.own!.d, L.fitQuery(k)], [3, null]);
  const o = look(L.setLamp(k, row(k, 'Headlights'), 'both', { own: { d: 2, length: 4, collar: 2.6, collarLong: 1 } }));
  assert.deepEqual([lines(o)[1], L.stepLamps(o)[0]!.led!.d, L.ledRows(o, row(o, 'Headlights'))[3]!.right], ['Headlights: Glass + LED, 2 mm', 2, 'fits, 4.6 mm left']);
  // While it is asked nothing can be made.
  const wait = L.lampList(CAR, a.choices, null, HOLLOW);
  assert.deepEqual([wait.checking, L.nextStep(wait).disabled], [true, true]);
  // Another body: ask again. A lamp that lies off the body is not asked twice.
  assert.notEqual(L.fitQuery(L.lampList(CAR, null, null, { ...HOLLOW, on: 'b' }))!.lamps[0]!.id, q.lamps[0]!.id);
  assert.equal(L.fitQuery(look(null, () => ({ off: true }))), null);
  const some = { key: '' }, one = (id: string) => ({ lamps: [{ id, off: true, leds: [] }] });
  assert.equal(L.addFits(L.addFits(null, some, one('a')), some, one('b'), 1).lamps.size, 1);
});

test('inches: lengths in inches, LEDs in mm', () => {
  const l = look(L.setAll(look(null), 'glassled')), inch = (mm: number) => `${(mm / 25.4).toFixed(3)} in`;
  assert.deepEqual(L.ledRows(l, row(l, 'Headlights'), 'both', inch).slice(1, 3).map((x) => [x.name, x.right, x.text]), [['3 mm round', 'fits, 0.055 in left', ''], ['5 mm round', 'tight', 'Only 0.071 in for its wires. Bend them right behind it.']]);
});

// ------------------------------------------------------------ keeping, reading back, changing the body
const rich = (): Choices => {
  let l = look(L.setAll(look(null), 'glassled'));
  l = look(L.setLamp(l, row(l, 'Headlights'), 'left', { make: 'led', led: 'own', own: { d: 2, length: 4, collar: 2.6, collarLong: 1 }, tilt: 5, back: 'closed', aim: 'surface' }));
  l = look(L.setLampOutline(l, row(l, 'Taillights'), shape([60, -18, 14], 11, 5)));
  l = look(L.addLed(l, [-58, -9, 15], NOSE).choices);
  l = look(L.addLamp(l, { outline: shape([60, -8, 6], 5, 3), from: 'shape', name: 'Fog' }).choices);
  return L.setGlassIn(L.setLedSize(L.setSize(l.choices, 'wires', 6), '3', 'd', 3.1), 'fdm');
};
test('the project file gives back what was said, and drops what is damaged', () => {
  const c = rich();
  assert.deepEqual(L.cleanLampChoices(JSON.parse(JSON.stringify(c))), c);
  for (const bad of [null, 1, 'x', [], {}, { lamps: 5 }, { lamps: [null, 3, {}] }]) assert.equal(L.cleanLampChoices(bad), null);
  assert.deepEqual(L.cleanLampChoices({ none: true }), { lamps: [], none: true });
  const base = { id: 'lamp1-', at: [-60, -18, 12], size: 8, end: 'front' };
  const read = (more: object) => L.cleanLampChoices({ lamps: [{ ...base, ...more }] });
  assert.equal(read({ at: [NaN, 0, 0], not: true }), null);
  assert.equal(read({ say: { left: { make: 'laser' } } }), null);
  assert.deepEqual(read({ say: { left: { make: 'glassled', led: 'own', tilt: 900, lens: 'x' } } })!.lamps[0]!.say, { left: { make: 'glassled' } });
  assert.equal(read({ own: true, say: { left: { make: 'glass' } } }), null, 'an added lamp without an outline');
  assert.equal(read({ own: true, led: true }), null, 'an added LED without a direction');
  assert.deepEqual(L.cleanLampChoices({ sizes: { glass: 900, wires: 6, x: 1 } }), { lamps: [], sizes: { wires: 6 } });
});

/** What the engine answers for these lamps ("carry"): every place moved by `move`, and sure of it or not. */
function went(c: Choices, move: (p: Vec3) => Vec3 = (p) => p, sure = true, size = 1): Parameters<typeof L.movedLamps>[1] {
  const { outlines, spots } = L.lampsToCarry(c);
  return { outlines: outlines.map((o) => ({ points: o.points.map(move), rounds: o.rounds.map((r) => r * size), normal: o.normal, off: 0, edge: 0, how: 'moved', sure, why: sure ? '' : 'off' })), spots: spots.map((s) => ({ at: move(s.at), normal: s.normal, off: 0, size, sure })), turned: { about: false, crossed: false, aside: false } };
}
const larger = (f: number) => (p: Vec3) => p.map((v) => v * f) as Vec3;
test('a change never touches what was there', () => {
  const c = frozen(rich()), l = look(c), before = JSON.stringify(c), h = row(l, 'Headlights');
  L.setAll(l, 'paint');
  L.setLamp(l, h, 'both', { make: 'glass' });
  L.answerLamp(l, h, 'not');
  L.scaleLampChoices(c, 2);
  L.mirrorLampChoices(c);
  L.noLamps(c);
  L.setSize(c, 'glass', 2);
  L.removeLamp(l, l.rows.find((r) => r.kind === 'led')!);
  L.movedLamps(c, went(c));
  L.carryLamps(CAR, c, [], HOLLOW);
  assert.equal(JSON.stringify(c), before);
});

const grown = (f: number) => set(pair(1, 'headlamp', 'Headlight', [-60 * f, -18 * f, 12 * f], 6 * f, 6 * f), pair(2, 'taillamp', 'Taillight', [60 * f, -18 * f, 14 * f], 10 * f, 4 * f));
test('a Scale takes the outlines along; LEDs and glass keep their size', () => {
  const c = rich(), s = L.scaleLampChoices(c, 1.5), l = look(s, undefined, grown(1.5));
  assert.deepEqual(l.rows.map((r) => r.name), look(c).rows.map((r) => r.name));
  assert.deepEqual([s.sizes, s.leds, s.lamps[0]!.say], [c.sizes, c.leds, c.lamps[0]!.say]);
  const led = s.lamps.find((x) => x.led)!;
  assert.deepEqual([led.at, led.size, led.normal], [[-87, -13.5, 22.5], 3, [-1, 0, 0]]);
  assert.equal(Math.round(row(l, 'Taillights').on[0]!.outline!.points[2]![1] - row(l, 'Taillights').on[0]!.outline!.points[0]![1]), 17);
});

test('mirrored, left is right', () => {
  const c = rich(), m = L.mirrorLampChoices(c), l = look(m);
  assert.equal(L.sayOf(row(l, 'Headlights'), 'right')!.led, 'own');
  assert.equal(m.lamps.find((x) => x.led)!.at[1], 9);
  assert.deepEqual(L.mirrorLampChoices(m).lamps.map((x) => x.say), c.lamps.map((x) => x.say));
});

test('the body changes under the lamps', () => {
  const a = look(L.setAll(look(null), 'glassled')), led = L.addLed(a, [-58, -9, 15], NOSE).choices, { choices: moved, sure } = L.movedLamps(led, went(led, larger(1.2), true, 1.2));
  assert.deepEqual(moved, L.scaleLampChoices(led, 1.2), 'moved by the engine as far as a Scale moves them');
  // Found again: used as found, nothing to look at.
  const all = L.carryLamps(grown(1.2), moved, sure, HOLLOW);
  assert.deepEqual([all.ask, look(all.choices, undefined, grown(1.2)).rows.map((r) => [r.name, r.state])], [[], [['Headlights', 'make'], ['Taillights', 'make'], ['Your own LED', 'make']]]);
  // The car made longer: the same lamps where they are now, not new ones beside them.
  const longer = set(pair(1, 'headlamp', 'Headlight', [-72, -18, 12], 6, 6), pair(2, 'taillamp', 'Taillight', [72, -18, 14], 10, 4)), far = L.movedLamps(a.choices, went(a.choices, (p) => [p[0] + (p[0] < 0 ? -12 : 12), p[1], p[2]])), there = L.carryLamps(longer, far.choices, far.sure, HOLLOW);
  assert.deepEqual(there.ask, []);
  assert.deepEqual(look(there.choices, undefined, longer).rows.map((r) => r.name), ['Headlights', 'Taillights']);
  // The taillights are not found any more: they stay where they went.
  const some = { lamps: grown(1.2).lamps.slice(0, 2) }, k = L.carryLamps(some, moved, sure, HOLLOW), l = look(k.choices, undefined, some);
  assert.deepEqual([k.ask, row(l, 'Taillights').saved!.carried, row(l, 'Taillights').on.length, L.makeWords(l)], [[], true, 2, 'Make 4 lamps and 2 LEDs']);
  // They do not fit there any more: the user looks.
  const off = L.carryLamps(some, moved, sure.map(() => false), HOLLOW), o = look(off.choices, undefined, some), r = row(o, 'Taillights');
  assert.deepEqual([off.ask, r.ask!.bold, r.ask!.buttons.map((b) => b.text)], [['Taillights', 'Your own LED'], 'The body changed here.', ['It fits', 'Change it', 'Leave it out']]);
  assert.match(L.listLines(o).find((x) => x.name === 'Taillights')!.note, /still fit/);
  assert.equal(row(look(L.press(o, r, r.ask!.buttons[0]!), undefined, some), 'Taillights').ask, null);
  assert.equal(look(L.press(o, r, r.ask!.buttons[2]!), undefined, some).rows.some((x) => x.name === 'Taillights'), false);
  // Found again later: its own edge once more.
  const back = L.carryLamps(grown(1.2), off.choices, off.choices.lamps.map(() => true), HOLLOW);
  assert.equal(look(back.choices, undefined, grown(1.2)).rows.find((x) => x.name === 'Taillights')!.saved!.carried, undefined);
});

test('turned about or mirrored: each lamp once, and what was said is with the right one', () => {
  const l = look(L.setAll(look(null), 'glass')), made = look(L.setLamp(look(L.setLamp(l, row(l, 'Headlights'), 'left', { make: 'led' })), row(l, 'Taillights'), 'both', { make: 'glassled' }));
  const led = look(L.addLed(made, [-58, -9, 15], NOSE).choices), c = led.choices;
  const ways = [{ move: (p: Vec3): Vec3 => [-p[0], -p[1], p[2]], about: true, names: ['Taillights', 'Headlights'] as const }, { move: (p: Vec3): Vec3 => [p[0], -p[1], p[2]], about: false, names: ['Headlights', 'Taillights'] as const }];
  for (const { move, about, names } of ways) {
    // (Anvil finds them on the turned car: named by the end they are at.)
    const there = about ? set(pair(1, 'headlamp', 'Headlight', [-60, -18, 14], 10, 4), pair(2, 'taillamp', 'Taillight', [60, -18, 12], 6, 6)) : CAR;
    const to = { ...went(c, move), turned: { about, crossed: true, aside: false } };
    to.outlines.forEach((o) => (o.normal = move(o.normal))), to.spots.forEach((s) => (s.normal = move(s.normal)));
    const moved = L.movedLamps(c, to), got = L.carryLamps(there, moved.choices, moved.sure, HOLLOW), now = look(got.choices, undefined, there), [heads1, tails1] = names;
    assert.deepEqual([now.rows.map((r) => r.name).sort(), got.ask], [['Headlights', 'Taillights', 'Your own LED'], []]);
    // The one with only an LED, on the other side now.
    assert.deepEqual([L.sayOf(row(now, heads1), 'left')!.make, L.sayOf(row(now, heads1), 'right')!.make, L.sayOf(row(now, tails1), 'left')!.make], ['glass', 'led', 'glassled']);
    const own = now.rows.find((r) => r.kind === 'led')!;
    assert.deepEqual([own.end, own.saved!.at], [about ? 'rear' : 'front', move([-58, -9, 15])]);
    // Only that one was made: the same one is made again, on the side where it is now.
    const step = L.lampsStep(led)!, one = L.followStep(now, L.stepSides(c, { ...step, lamps: step.lamps.filter((x) => x.name === 'Headlight, left') }), got.from, to.turned);
    assert.deepEqual([one.step!.lamps.map((x) => `${x.name} ${x.make}`), one.lost], [[`${about ? 'Taillight' : 'Headlight'}, right led`], []]);
  }
});

test('the body changes: only what was made is made again, and what fits no more is named', () => {
  const small = grown(0.8), none = (): Said => ({ leds: [no('wide'), no('wide'), no('wide')] });
  const follow = (c: Choices, step: ReturnType<typeof L.lampsStep>, say?: (at: Vec3) => Said) => {
    const moved = L.movedLamps(c, went(c, larger(0.8), true, 0.8)), got = L.carryLamps(small, moved.choices, moved.sure, HOLLOW);
    const x = L.followStep(look(got.choices, say, small), L.stepSides(c, step), got.from);
    return [x.step?.lamps.map((l) => `${l.name} ${l.make}`) ?? null, x.lost];
  };
  const a = look(L.setAll(look(null), 'glassled')), both = L.lampsStep(a)!, front = { ...both, lamps: both.lamps.slice(0, 2) }, names = ['Headlight, left glassled', 'Headlight, right glassled', 'Taillight, left glassled', 'Taillight, right glassled'];
  assert.deepEqual(follow(a.choices, both), [names, []]);
  // The taillights were chosen, but never made.
  assert.deepEqual(follow(a.choices, front), [names.slice(0, 2), []]);
  // A chosen LED has no room any more; "All lamps at once" goes back to plain glass, and that is told too.
  const three = L.setLamp(a, row(a, 'Headlights'), 'both', { led: '3' });
  assert.deepEqual(follow(three, both, (at) => (at[0] < 0 ? none() : {})), [names.slice(2), ['the headlights']]);
  assert.deepEqual(follow(a.choices, both, (at) => (at[0] < 0 ? none() : {})), [['Headlight, left glass', 'Headlight, right glass', ...names.slice(2)], ['the headlights']]);
  // One the user wants closed is not lost.
  assert.deepEqual(follow(L.setLamp(a, row(a, 'Headlights'), 'both', { make: 'paint' }), both), [names.slice(2), []]);
  assert.equal(L.followWords([], []), '');
  assert.equal(L.followWords([], ['the headlights', 'the taillights']), 'The body changed, and what you chose for the headlights and the taillights does not fit any more. Choose again in Lamps.');
  assert.equal(L.followWords(['Your own LED'], []), 'The body changed under your own LED. Do they still fit? Look in Lamps.');
});

test('answers find their lamp when the ids shift', () => {
  const a = look(null), c = L.setLamp(a, row(a, 'Taillights'), 'both', { make: 'glass' });
  const other = set(tails().map((x) => ({ ...x, id: x.id.replace('2', '1'), twin: x.twin!.replace('2', '1') })), heads().map((x) => ({ ...x, id: x.id.replace('1', '2'), twin: x.twin!.replace('1', '2') })));
  const l = look(c, undefined, other);
  assert.deepEqual([row(l, 'Taillights').on[0]!.say?.make, row(l, 'Headlights').on[0]!.say], ['glass', null]);
});

test('an outline of his own over a found lamp takes its place; one that only touches it is not made', () => {
  const inner = set(heads(), tails(), pair(3, 'rearlamp' as EngineLamp['role'], 'Taillight, inner part', [60, -9, 14], 6, 3));
  const a = look(null, undefined, inner), part = row(a, 'Taillights, inner part');
  const own = look(L.setAll(look(L.setLampOutline(a, part, shape([60, -15.5, 14], 17, 4), true), undefined, inner), 'glass'), undefined, inner);
  assert.deepEqual([own.rows.map((r) => r.name), L.makeWords(own)], [['Headlights', 'Taillights'], 'Make 4 lamps'], 'the whole lamp has the name of the whole lamp');
  // (Two millimetres into the taillight: both cannot be cut.)
  const bit = look(L.setAll(look(L.setLampOutline(a, part, shape([60, -10, 14], 8, 3), true), undefined, inner), 'glass'), undefined, inner), r = row(bit, 'Taillights, inner part');
  assert.deepEqual([r.state, r.on.map((x) => x.blocked), L.makeWords(bit), L.doneLine(bit, r).blocked], ['blocked', ['over', 'over'], 'Make 4 lamps', true]);
  assert.match(line(L.lampWarnings(bit, r)[0]!), /^It runs into the taillights\. /);
  assert.match(line(L.nextStep(bit).hint), /it runs into the taillights\./);
});

test('changed after it was made: the car still has the old lamps, and that is said', () => {
  const a = look(L.setAll(look(null), 'glassled')), b = made(a), l = look(L.setLamp(a, row(a, 'Headlights'), 'both', { led: '1.8' }), undefined, CAR, b);
  assert.deepEqual([line(L.headLine(l)), line(L.doneLine(l, row(l, 'Headlights')).hint)], ['2 lamps are made, 2 changed since. Make them again.', 'The car still has the old lamps. Next: Make 2 lamps again.']);
  const all = look(L.setSize(a.choices, 'glass', 1), undefined, CAR, b);
  assert.deepEqual([line(L.doneLine(all, row(all, 'Headlights')).hint), /Nothing is cut/.test(line(L.nextStep(all).hint))], ['The car still has the old lamps. Next: Make 4 lamps again.', false]);
  // To print: a file that was saved before is "changed since", the car too.
  const files = (more: Partial<Body>) => L.printFiles(look(all.choices, undefined, CAR, { ...b, ...more }))!.files.map((f) => f.state);
  assert.deepEqual([files({}), files({ glassSaved: 'x', carWas: true }), files({ carSaved: true })], [['not saved', 'not saved'], ['changed since', 'changed since'], ['not saved', 'changed since']], 'a car that was saved without the change is no longer the one to print');
});

test('one lamp of a pair was not made: lamps are counted, not pairs', () => {
  const a = look(L.setAll(look(null), 'glass')), b = made(a);
  b.info!.lamps[3] = { ...b.info!.lamps[3]!, made: false, notes: ['tape'] };
  assert.match(line(L.headLine(look(a.choices, undefined, CAR, b))), /^3 lamps are made/);
});

test('why there is no LED: a tight one, or the chassis', () => {
  const note = (leds: [FitVerdict, FitVerdict, FitVerdict]) => L.listLines(look(L.setAll(look(null), 'glassled'), () => ({ leds })))[1]!.note;
  assert.deepEqual([note([tight(4), no('behind'), no('wide')]), note([no('behind', 'chassis'), no('behind', 'chassis'), no('wide')]), note([no('wide'), no('wide'), no('wide')])], ['Only a tight fit for 1.8 mm.', 'No LED: the chassis is in the way.', 'No LED fits here.']);
});

test('an LED by hand over a hole or beside the body: one message, and no button that does nothing', () => {
  const a = look(null), n = L.addLed(a, [-58, -9, 15], NOSE), at = (s: Said) => { const l = look(n.choices, (p) => (Math.abs(p[1]) < 10 ? s : {})), r = L.rowOf(l, n.key)!; return [L.nowhere(r), L.lampWarnings(l, r).map((w) => [line(w), w.buttons.length]), line(L.doneLine(l, r).hint)]; };
  const none: [FitVerdict, FitVerdict, FitVerdict] = [no('hole'), no('hole'), no('hole')];
  assert.deepEqual(at({ hole: true, leds: none }), [true, [['There is a hole here. Nothing can hold an LED. Drag the ring to a closed part.', 0]], 'Move it off the hole first.']);
  assert.deepEqual(at({ off: true, leds: none }), [true, [['It is not on the car. Drag the ring back onto it.', 0]], 'Put it back on the car first.']);
  assert.equal(at({})[0], false);
});

test('another kind forgets the LED that did not fit', () => {
  const big = look(L.setLamp(look(null), row(look(null), 'Headlights'), 'both', { make: 'glassled', led: '5' }), () => ({ leds: [ok(4), ok(1), no('wide')] })), r = row(big, 'Headlights');
  const say = () => ({ leds: [ok(4), ok(1), no('wide')] as [FitVerdict, FitVerdict, FitVerdict] }), glass = look(L.press(big, r, { act: 'make', value: 'glass', text: '' }), say), back = look(L.makeLamp(glass, row(glass, 'Headlights'), 'both', 'glassled'), say);
  assert.deepEqual([r.state, L.sayOf(row(back, 'Headlights'))!.led, row(back, 'Headlights').state], ['blocked', '3', 'make']);
});

test('no glass at all in it: that cannot be chosen, and no 0% is said', () => {
  const l = look(null, () => ({ see: 0 })), r = row(l, 'Headlights'), cards = L.makeCards(l, r).filter((c) => c.make === 'glass' || c.make === 'glassled');
  assert.deepEqual(cards.map((c) => [c.no, c.never]), [['no room', true], ['no room', true]]);
  assert.ok(!L.lampWarnings(l, r).some((w) => /\b0%/.test(w.text)));
});

test('Final check: what still waits for the user, and a chassis that came later', () => {
  const cars = set(heads(), tails({ why: 'part' } as Partial<EngineLamp>)), a = look(null, undefined, cars), l0 = look(L.setLamp(a, row(a, 'Headlights'), 'both', { make: 'glassled' }), undefined, cars), b = made(l0), l = look(l0.choices, undefined, cars, b);
  const x = L.finalLine(l, l.choices, 'resin', b.step!, b.info);
  assert.match(x.text, /^2 made, 2 with room for an LED\. 1 pair (still to answer|not chosen yet)\.$/);
  assert.equal(L.finalLine(null, l.choices, 'resin', b.step!, b.info, undefined, true).state, 'warn');
  assert.notEqual(L.finalLine(null, l.choices, 'resin', b.step!, b.info).state, 'warn');
});

// ------------------------------------------------------------ what the step makes of them, beside each other
const headsOf = (l: List) => row(l, 'Headlights');
const isHead = (x: Step) => x.name.startsWith('Headlight');
/** An answer the user can act on: what is wrong, and what to do. */
const USEFUL = /Take |Use |Drag |Light a |[Pp]aint|Glue |Set |Choose |Make |move |goes|needs|saves/;

test('every word of the engine: one plain sentence, and what the user can do about it', () => {
  const makes: [string, Parameters<typeof L.setLamp>[3]][] = [['glass', { make: 'glass' }], ['glassled', { make: 'glassled', led: '3' }], ['led', { make: 'led', led: '3' }], ['whole', { make: 'glassled', led: '1.8', whole: true }], ['lens', { make: 'lens', lens: 3 }]];
  const seen = new Map<string, string>();
  for (const [name, change] of makes)
    for (const note of ['ledge', 'seen', 'holder', 'thin', 'shut', 'wide', 'behind', 'shows']) {
      const a = look(null), l = look(L.setLamp(a, headsOf(a), 'both', change)), body = made(l);
      body.info!.lamps[0] = { ...body.info!.lamps[0]!, notes: [note] };
      const m = look(l.choices, undefined, CAR, body), r = headsOf(m), w = L.lampWarnings(m, r).filter((x) => x.kind === 'note');
      assert.equal(w.length, 1, `${name} ${note}`);
      assert.match(line(w[0]!), USEFUL, `${name} ${note}`);
      assert.doesNotMatch(line(w[0]!), /Look at this lamp|undefined|\u2014/, `${name} ${note}`);
      assert.equal(L.listLines(m).find((x) => x.key === r.key)!.note, w[0]!.bold);
      seen.set(`${name} ${note}`, line(w[0]!));
    }
  for (const [name, change] of makes)
    for (const note of ['thin', 'beside', 'shows', 'wide', 'behind', 'off', 'lens', 'glow', 'tape', 'new-word']) {
      const a = look(null), l = look(L.setLamp(a, headsOf(a), 'both', change)), body = made(l);
      for (const i of body.info!.lamps) Object.assign(i, { made: false, notes: [note] });
      const m = look(l.choices, undefined, CAR, body), w = L.lampWarnings(m, headsOf(m));
      assert.equal(headsOf(m).state, 'failed');
      if (note !== 'tape') assert.match(line(w.find((x) => x.kind === 'failed')!), USEFUL, `${name} ${note}`);
      const f = L.finalLine(m, l.choices, 'resin', body.step!, body.info);
      assert.deepEqual([f.state, /^Not made: headlight, left; headlight, right\. \S/.test(f.text) || note === 'new-word'], ['warn', true], f.text);
    }
  assert.match(seen.get('glass thin')!, /thinner glass/);
  assert.match(seen.get('lens thin')!, /smaller lens, or set it less deep/);
  assert.match(seen.get('whole shows')!, /round spot/);
  assert.match(seen.get('whole seen')!, /light box/);
});

test('a lamp that does not come out beside the others is not in the step, and that is said everywhere', () => {
  for (const [make, note, bold, button] of [['glass', 'thin', 'The body is too thin here.', 'Paint it instead'], ['glass', 'beside', 'It runs into the lamp beside it.', 'Drag the edge'], ['lens', 'thin', 'The body is too thin here.', 'Paint it instead']] as const) {
    const bad: Beside = (x) => (x.id === 'lamp1-' ? { made: false, led: null, notes: [note] } : null), a = look(L.setAll(look(null), 'glass')), l = look(L.setLamp(a, headsOf(a), 'both', { make }), undefined, CAR, HOLLOW, {}, bad), r = headsOf(l);
    // (The pair stays alike.)
    assert.deepEqual([r.state, r.on.map((x) => x.blocked), L.stepLamps(l).map((x) => x.id), L.makeWords(l)], ['blocked', ['cut', 'cut'], ['lamp2-', 'lamp2+'], 'Make 2 lamps']);
    assert.deepEqual(L.glassQuery(l)!.params.lamps.map((x) => x.id), ['lamp2-', 'lamp2+'], 'no glass for what is not cut');
    const w = L.lampWarnings(l, r);
    assert.deepEqual([w.length, w[0]!.kind, w[0]!.bold, w[0]!.bad, w[0]!.buttons[0]!.text], [1, 'cut', bold, true, button]);
    assert.match(line(L.nextStep(l).hint), /The headlights stay closed: (the body is too thin there|it runs into the lamp beside it)\./);
    assert.ok(L.tagWhy(l, r) && L.listLines(l)[1]!.note, 'on the car and in the list');
    assert.equal(L.doneLine(l, r).blocked, true);
    const m = look(l.choices, undefined, CAR, made(l), {}, bad), f = L.finalLine(m, l.choices, 'resin', m.body.step!, m.body.info);
    assert.deepEqual([headsOf(m).state, row(m, 'Taillights').state, f.state], ['blocked', 'made', 'warn']);
    assert.match(f.text, /^What you chose for the headlights does not fit: /);
    assert.match(line(L.headLine(m)), /The headlights stay closed/);
    assert.match(line(L.nextStep(m).hint), /The headlights stay closed.*After this/);
  }
});

test('an LED that has no place beside the others: a smaller one, or only the glass', () => {
  // Alone the 3 mm fits; beside the taillights only the 1.8 mm does.
  const big: Beside = (x) => (isHead(x) && x.led && x.led.d > 2 ? { led: null, notes: ['behind'] } : null), a = look(null);
  const l = look(L.setLamp(a, headsOf(a), 'both', { make: 'glassled', led: '3' }), undefined, CAR, HOLLOW, {}, big), r = headsOf(l), w = L.lampWarnings(l, r)[0]!;
  assert.deepEqual([r.state, w.bold, w.buttons.map((b) => b.text), L.stepLamps(l).length], ['blocked', '3 mm does not fit.', ['Use 1.8 mm', 'Clear glass only'], 0]);
  assert.deepEqual(L.ledRows(l, r).slice(0, 3).map((x) => x.right), ['fits, 4.6 mm left', 'no room', 'no room'], 'a wider one neither');
  const small = look(L.press(l, r, w.buttons[0]!), undefined, CAR, HOLLOW, {}, big);
  assert.deepEqual([headsOf(small).state, headsOf(small).on[0]!.say!.led], ['make', '1.8']);
  // A light box: a round spot instead.
  const box: Beside = (x) => (x.whole ? { made: x.make === 'glassled', led: null, notes: ['shows'] } : null), b = look(L.setLamp(a, headsOf(a), 'both', { make: 'glassled', led: '3', whole: true }), undefined, CAR, HOLLOW, {}, box), v = L.lampWarnings(b, headsOf(b))[0]!;
  assert.deepEqual([line(v), v.buttons[0]!.text], ['Its light box does not fit. You would see it from outside. Light a round spot instead.', 'Light a round spot']);
  assert.equal(L.listLines(b)[1]!.note, 'No room for 3 mm: the light box would show.');
  const spot = look(L.press(b, headsOf(b), v.buttons[0]!), undefined, CAR, HOLLOW, {}, box);
  assert.deepEqual([headsOf(spot).state, headsOf(spot).on.map((x) => x.say!.whole)], ['make', [undefined, undefined]]);
  // The same said by "what fits" alone: the LED itself has room, so its card stays open.
  const shows = no('shows'), c = look(L.setLamp(a, headsOf(a), 'both', { make: 'led', whole: true }), () => ({ leds: [shows, shows, shows] }));
  assert.deepEqual([headsOf(c).state, L.makeCards(c, headsOf(c)).map((x) => x.no)], ['blocked', ['', '', '', '', '']]);
});

test('"All lamps at once" takes the next best, and says why', () => {
  const only = (d: number, why: string, glass = true): Beside => (x) => (!isHead(x) ? null : x.led ? (x.led.d > d ? { made: x.make === 'glassled', led: null, notes: [why] } : null) : glass ? null : { made: false, notes: ['thin'] });
  const told = (make: 'glass' | 'glassled' | 'led', b: Beside) => { const l = look(L.setAll(look(null), make), undefined, CAR, HOLLOW, {}, b), x = headsOf(l).on[0]!.say!; return [x.make, x.led, headsOf(l).state, L.listLines(l)[1]!.note]; };
  assert.deepEqual(told('glassled', only(2, 'behind')), ['glassled', '1.8', 'make', '']);
  assert.deepEqual(told('glassled', only(0, 'beside')), ['glass', undefined, 'make', 'No LED: the lamp beside it is in the way.']);
  assert.deepEqual(told('led', only(0, 'beside')), ['paint', undefined, 'plain', 'No LED: the lamp beside it is in the way.']);
  assert.deepEqual(told('glass', only(0, 'beside', false)), ['paint', undefined, 'plain', 'The body is too thin there, so painted.']);
  // On its own page and in Final check too.
  const thin = only(0, 'beside', false), l = look(L.setAll(look(null), 'glass'), undefined, CAR, HOLLOW, {}, thin), m = look(l.choices, undefined, CAR, made(l), {}, thin);
  assert.match(line(L.lampWarnings(l, headsOf(l))[0]!), /^The body is too thin there, so painted\. Choose something else/);
  assert.equal(L.finalLine(m, l.choices, 'resin', m.body.step!, m.body.info).text, '2 made. The headlights: the body is too thin there, so painted.');
  // All of them closed: no word is left of the glass that was tried.
  const none = look(L.setAll(look(null), 'glass'), undefined, CAR, HOLLOW, {}, () => ({ made: false, notes: ['thin'] }));
  assert.deepEqual([L.lampWarnings(none, headsOf(none)).length, L.finalLine(none, none.choices, 'resin', null).text], [1, 'Painted: nothing is cut. The headlights: the body is too thin there, so painted. The taillights: the body is too thin there, so painted.']);
});

test('the LED is shown where the step puts it, and not where it has none', () => {
  const a = look(null), c = L.setLamp(a, headsOf(a), 'both', { make: 'glassled', led: '3' }), l = look(c), at = (x: List) => L.ledPlace(x, headsOf(x).on[0]!)?.tip ?? null;
  assert.deepEqual(at(l), LIT.tip);
  const b = made(l), with_ = (led: unknown) => ({ ...b, info: { ...b.info!, lamps: b.info!.lamps.map((x) => ({ ...x, ...(led === undefined ? {} : { led: led as never }) })) } });
  assert.deepEqual(at(look(c, undefined, CAR, with_({ tip: [4, 5, 6], dir: [1, 0, 0] }))), [4, 5, 6]);
  assert.equal(at(look(c, undefined, CAR, with_(null))), null);
  // (An older answer does not say: where it fits.)
  assert.deepEqual(at(look(c, undefined, CAR, with_(undefined))), [0, 0, 0]);
});

test('the engine is asked only when something changed that matters', () => {
  let fits: ReturnType<typeof L.addFits> | null = null;
  const asked = (c: Choices | null, body: Body = HOLLOW, cars: { lamps: EngineLamp[] } = CAR) => {
    const out: string[] = [];
    for (let i = 0; i < 14; i++) {
      const q = L.fitQuery(L.lampList(cars, c, fits, body));
      if (!q) return out.join(' ');
      out.push(`${q.together ? 'together' : 'fit'} ${q.lamps.length}`);
      fits = L.addFits(fits, q, q.together ? together(q) : { lamps: q.lamps.map((x) => ({ id: x.id, off: false, see: 0.6, across: 6, lens: { largest: 5 }, leds: q.leds.map((k) => ({ key: k.key, glass: ok(3), bare: ok(3), glow: ok(3) })) })) });
    }
    return 'for ever';
  };
  const list = (c: Choices | null, body: Body = HOLLOW) => L.lampList(CAR, c, fits, body);
  assert.equal(asked(null), 'fit 4');
  const all = L.setAll(list(null), 'glassled');
  assert.deepEqual([asked(all), asked(all)], ['together 4', '']);
  const one = L.setLamp(list(all), headsOf(list(all)), 'both', { led: '1.8' });
  assert.equal(asked(one), 'together 4', 'another LED: what fits is known');
  assert.equal(asked(all), '', 'and back: all is known');
  assert.deepEqual([asked(L.setSize(all, 'room', 0.2)), asked(L.setSize(all, 'dent', 0.5)), asked(L.setSize(all, 'deep', 6))], ['', '', ''], 'these do not change what is cut');
  assert.equal(asked(L.setSize(all, 'ledge', 0.7)), 'fit 4 together 4');
  assert.equal(asked(L.setLamp(list(all), headsOf(list(all)), 'both', { tilt: 5 })), 'fit 2 together 4', 'only that pair, and then all beside each other');
  // Built: the step has said it itself.
  const b = made(list(all));
  fits = null;
  assert.equal(asked(all, b), 'fit 4');
  const own = L.setLamp(list(all), headsOf(list(all)), 'both', { make: 'glass' });
  assert.equal(asked(own, made(list(own))), '');
  // With another chassis it is asked anew.
  assert.equal(asked(own, { ...made(list(own)), chassis: 'x', step: { ...L.lampsStep(list(own))!, beside: null } as never }), 'fit 4 together 4');
  // On a body that still gets its wall only what fits.
  fits = null;
  assert.equal(asked(all, SOLID), 'fit 4');
  // Another LED keeps the glass that was made.
  const glass = (c: Choices) => { asked(c); return L.glassQuery(list(c))!.key; };
  assert.equal(glass(all), glass(one));
  assert.notEqual(glass(all), glass(L.setSize(all, 'glass', 1)));
});

test('lamps that touch are asked together, as what the other becomes makes one give way', () => {
  const near = set(heads(), tails(), pair(3, 'rearlamp', 'Taillight, inner part', [60, -10.2, 14], 5, 4)), keys = (c: Choices | null) => new Map(L.lampList(near, c, null, HOLLOW).rows.map((r) => [r.name, r.on[0]!.fitKey]));
  const a = look(null, undefined, near), part = row(a, 'Taillights, inner part'), now = keys(null), led = keys(L.setLamp(a, part, 'both', { make: 'led' })), glass = keys(L.setLamp(a, part, 'both', { make: 'glass' }));
  assert.deepEqual([led.get('Headlights') === now.get('Headlights'), led.get('Taillights') === now.get('Taillights'), glass.get('Taillights') === now.get('Taillights')], [true, false, true]);
  const l = look(L.setAll(a, 'glass'), undefined, near);
  assert.deepEqual([L.withBeside(l, [row(l, 'Headlights')]).length, L.withBeside(l, [row(l, 'Taillights')]).length], [2, 4], 'and shown with it');
});

test('while a new answer is on its way the last one stays, and nothing can be made', () => {
  const bad: Beside = (x) => (isHead(x) ? { made: false, notes: ['thin'] } : { notes: ['ledge'] }), a = look(L.setAll(look(null), 'lens')), c = L.setLamp(a, headsOf(a), 'both', { make: 'glass' }), l = look(c, undefined, CAR, HOLLOW, {}, bad);
  const next = L.setSize(L.setLamp(l, row(l, 'Taillights'), 'both', { make: 'glass' }), 'ledge', 0.7), wait = L.lampList(CAR, next, null, HOLLOW, { before: l }), r = headsOf(wait);
  assert.deepEqual([wait.checking, L.nextStep(wait).disabled, r.state, r.on[0]!.fit !== null, r.on[0]!.fresh, L.listLines(wait)[1]!.note], [true, true, 'blocked', true, false, 'The body is too thin there.']);
  assert.equal(L.fitQuery(wait)!.together, undefined);
  // Of another body nothing is kept.
  assert.equal(headsOf(L.lampList(CAR, next, null, { ...HOLLOW, on: 'b' }, { before: l })).on[0]!.fit, null);
});

test('glass that lets no light through says so once', () => {
  const dark: Beside = (x) => (isHead(x) ? { notes: ['shut'] } : null), a = look(null), l = look(L.setLamp(a, headsOf(a), 'both', { make: 'glass' }), () => ({ see: 0.3 }), CAR, HOLLOW, {}, dark), w = L.lampWarnings(l, headsOf(l));
  assert.deepEqual(w.map((x) => [x.bold, x.buttons.map((b) => b.text)]), [['No light gets through its glass.', ['Paint it instead', 'Drag the edge']]]);
  const b = made(l);
  for (const i of b.info!.lamps) i.notes = ['shut'];
  const f = L.finalLine(null, l.choices, 'resin', b.step!, b.info);
  assert.deepEqual([f.state, f.text], ['warn', '2 made. The headlights: no light gets through the glass.']);
});

test('names of lamps in Final check and beside the glass', () => {
  const info = { made: 3, warnings: [], lamps: ['Headlight, left', 'Headlight, right', 'Taillight, inner part, left', 'Your own LED, left', 'Your own LED, right', 'Middle lamp'].map((name, i) => ({ id: `${i}`, name, make: 'led', made: true, hole: false, solid: false, wall: 1, see: 0, notes: ['seen'] })) };
  assert.match(L.finalLine(null, { lamps: [] }, 'resin', { sizes: {}, lamps: [] } as never, info).text, /The headlights, the inner part of the left taillight, your own LEDs and the middle lamp: the holder shows from some side\.$/);
  const l = look(null);
  assert.deepEqual([L.nameOf(l, 'lamp1+'), L.nameOf(l, 'x')], ['the right headlight', 'one lamp']);
});

// ------------------------------------------------------------ what a walk through the app found
/** Two pairs of lamps so close that an LED of the one can run into the other. */
const NEAR = set(heads(), tails(), pair(3, 'rearlamp', 'Taillight, inner part', [60, -10.2, 14], 5, 4));

test('the chassis moved after the lamps were made: the hole in the car is not told as if it fits, and is made again', () => {
  const c = L.setAll(look(null), 'glassled'), spot = (z: number): Beside => (x) => (isHead(x) && x.led ? { led: { tip: [-58, -18, z], dir: [1, 0, 0] } } : null), a = look(c, undefined, CAR, { ...HOLLOW, chassis: 'x' }, {}, spot(12)), b = made(a);
  b.step = { ...b.step!, beside: 'x' };
  b.info = { ...b.info!, lamps: b.info!.lamps.map((l) => ({ ...l, led: isHead(l as never) ? { tip: [-58, -18, 12], dir: [1, 0, 0] } : LIT })) };
  const at = (chassis: string | null, z: number, more: Partial<Body> = {}) => look(c, undefined, CAR, { ...b, chassis, ...more }, {}, spot(z)), states = (l: List) => l.rows.map((r) => r.state);
  assert.deepEqual(states(at('x', 13.5)), ['made', 'made'], 'the same chassis: the step has said it');
  assert.deepEqual([states(at('y', 12)), L.isBuilt(at('y', 12))], [['made', 'made'], true], 'moved, but nothing comes out in another way');
  const l = at('y', 13.5, { carSaved: true }), r = row(l, 'Headlights');
  assert.deepEqual([states(l), L.makeWords(l), L.nextStep(l).disabled], [['changed', 'made'], 'Make 2 lamps again', false]);
  assert.match(line(L.lampWarnings(l, r)[0]!), /^The chassis moved since they were made\. .*Make them again/);
  assert.equal(L.listLines(l)[1]!.note, 'The chassis moved since it was made.');
  assert.deepEqual(L.ledPlace(l, r.on[0]!)!.tip, [-58, -18, 13.5], 'and what is told and shown is all of the new place');
  assert.deepEqual(L.printFiles(l)!.files.map((f) => f.state), ['not saved', 'changed since']);
  assert.match(L.finalLine(l, l.choices, 'resin', b.step, b.info).text, /^The chassis moved since they were made: the headlights\./);
  assert.match(L.listLines(at(null, 13.5))[1]!.note, /^The chassis was taken off since/);
  // The mark of the chassis stays with the step in a project file, and says nothing when it is not there.
  assert.deepEqual([L.cleanLampsStep(b.step)!.beside, 'beside' in L.cleanLampsStep({ ...b.step, beside: 7 })!], ['x', false]);
  assert.deepEqual([L.chassisSince(undefined, 'x'), L.chassisSince('x', 'x'), L.chassisSince(null, 'x')], ['', '', 'A chassis was set']);
});

test('a setting on the page of a lamp makes it a choice of its own', () => {
  const a = look(L.setAll(look(null), 'glassled')), kept = (change: Parameters<typeof L.setLamp>[3]) => { const s = headsOf(look(L.setLamp(a, headsOf(a), 'both', change))).on[0]!; return [s.said!.auto, s.say!.make, s.say!.led]; };
  for (const change of [{ aim: 'surface' }, { tilt: 5 }, { back: 'closed' }, { led: '3' }] as const) assert.deepEqual(kept(change), [undefined, 'glassled', '3'], JSON.stringify(change));
  // All of it lit where that has no room, and a round spot has.
  const box = (whole: boolean): [FitVerdict, FitVerdict, FitVerdict] => (whole ? [no('wide'), no('wide'), no('wide')] : GOOD);
  const lit = (c: Choices) => {
    let fits: ReturnType<typeof L.addFits> | null = null;
    for (let i = 0; i < 14; i++) {
      const l = L.lampList(CAR, c, fits, HOLLOW), q = L.fitQuery(l);
      if (!q) return l;
      fits = L.addFits(fits, q, q.together ? together(q) : { lamps: q.lamps.map((x) => ({ id: x.id, off: false, across: 6, see: 0.64, leds: q.leds.map((k) => { const v = box(!!x.whole)[k.d < 2.5 ? 0 : k.d < 4.5 ? 1 : 2]!; return { key: k.key, glass: v, bare: v, glow: v }; }) })) } as never);
    }
    throw new Error('keeps asking');
  };
  const l = lit(L.setLamp(a, headsOf(a), 'both', { whole: true })), r = headsOf(l), w = L.lampWarnings(l, r)[0]!;
  assert.deepEqual([r.state, line(w), w.buttons.map((b) => b.text)], ['blocked', 'Its light box does not fit. There is no room to light up all of the lamp. Light a round spot instead.', ['Light a round spot', 'Clear glass only']]);
  assert.deepEqual([L.listLines(l)[1]!.note, line(L.doneLine(l, r).hint)], ['No room for the light box.', 'Light a round spot first. Nothing is cut.']);
  assert.deepEqual([headsOf(lit(L.press(l, r, w.buttons[0]!)!)).state, headsOf(lit(L.press(l, r, w.buttons[0]!)!)).on[0]!.say!.led], ['make', '3']);
  // "All lamps at once" after that: glass alone, and its own page says why and gives the way out.
  const all = lit(L.setAll(l, 'glassled')), h = headsOf(all), n = L.lampWarnings(all, h)[0]!;
  assert.deepEqual([h.on[0]!.say!.make, L.listLines(all)[1]!.note, n.bold, n.buttons.map((b) => b.act)], ['glass', 'No LED: there is no room for the light box.', 'No LED: there is no room for the light box.', ['spot']]);
  assert.deepEqual([headsOf(lit(L.press(all, h, n.buttons[0]!)!)).on[0]!.say!.make], ['glassled']);
});

test('another LED is offered only when it comes out, beside the other lamps too, and without the same trouble', () => {
  const tail = (l: List) => row(l, 'Taillights'), only = (d: number): Beside => (x) => (/^Taillight, (left|right)/.test(x.name) && x.led && x.led.d > d ? { made: false, led: null, notes: ['beside'] } : null);
  const ask = (c: Choices, b: Beside) => {
    let fits: ReturnType<typeof L.addFits> | null = null, tries = 0;
    for (let i = 0; i < 20; i++) {
      const l = L.lampList(NEAR, c, fits, HOLLOW), q = L.fitQuery(l) ?? L.trialQuery(l, tail(l));
      if (!q) return { l, tries };
      if (!L.fitQuery(l)) tries++;
      fits = L.addFits(fits, q, q.together ? together(q, b) : { lamps: q.lamps.map((x) => ({ id: x.id, off: false, across: 6, see: 0.64, leds: q.leds.map((k) => ({ key: k.key, glass: ok(3), bare: ok(3), glow: ok(3) })) })) } as never);
    }
    throw new Error('keeps asking');
  };
  const a = look(L.setAll(look(null, undefined, NEAR), 'glass'), undefined, NEAR), three = L.setLamp(a, tail(a), 'both', { make: 'led', led: '3' });
  // The 1.8 mm runs into the other lamp too: no word of it, and no button.
  const none = ask(three, only(0)).l, w = L.lampWarnings(none, tail(none))[0]!;
  assert.deepEqual([line(w), w.buttons.map((b) => b.text)], ['3 mm does not fit. It runs into the lamp beside it.', ['Paint it instead']]);
  assert.deepEqual(L.ledRows(none, tail(none)).slice(0, 3).map((x) => [x.right, x.text]), [['no room', 'The lamp beside it is in the way.'], ['no room', ''], ['no room', '']]);
  assert.equal(line(L.doneLine(none, tail(none)).hint), 'Choose something else for it first. Nothing is cut.');
  const small = ask(three, only(2)).l, v = L.lampWarnings(small, tail(small))[0]!;
  assert.deepEqual([line(v), v.buttons[0]!.text, L.ledRows(small, tail(small))[0]!.right], ['3 mm does not fit. It runs into the lamp beside it. Take a smaller one, or move the two apart.', 'Use 1.8 mm', 'fits, 3 mm left']);
  // One that fits: the wider one that would not is said before it is chosen. Asked once each.
  const fine = ask(three, only(4));
  assert.deepEqual([tail(fine.l).state, L.ledRows(fine.l, tail(fine.l)).slice(0, 3).map((x) => x.is), fine.tries], ['make', ['fits', 'fits', 'no'], 2]);
  // Till that is known the list says nothing of it, and gives no advice that may be wrong.
  const l0 = look(three, undefined, NEAR);
  assert.equal(L.ledRows(l0, tail(l0))[0]!.is, '');
  // The holder of the smaller one is thin too: only the glue helps.
  const with_ = (small2: string[]) => { const l = look(L.setLamp(look(null), headsOf(look(null)), 'both', { make: 'glassled', led: '3' }), () => ({ leds: [{ ...ok(4), notes: small2 }, { ...ok(2), notes: ['holder', 'seen'] }, no('wide')] }), CAR, HOLLOW, {}, (x) => (isHead(x) ? { notes: ['holder', 'seen'] } : null)); return L.lampWarnings(l, headsOf(l)).map(line); };
  assert.deepEqual(with_(['holder', 'seen']), ['The holder is thin or open in places. Use enough glue on the LED.', 'You can see the holder. It shows from some side of the car. Paint it black and it hardly shows.']);
  assert.deepEqual(with_([]), ['The holder is thin or open in places. Use enough glue on the LED, or take the 1.8 mm one.', 'You can see the holder. It shows from some side of the car. Try the 1.8 mm LED, or paint the holder black.']);
});

test('a bought lens: the largest that leaves enough of the body behind it', () => {
  const thin = (from: number): Beside => (x) => (isHead(x) && x.lens! >= from ? { notes: ['thin'] } : null), lens = (b: Beside, c = L.setLamp(look(null), headsOf(look(null)), 'both', { make: 'lens' })) => look(c, undefined, CAR, HOLLOW, {}, b), size = (l: List) => headsOf(l).on.map((x) => x.say!.lens);
  const l = lens(thin(4));
  assert.deepEqual([size(l), L.lampWarnings(l, headsOf(l)), line(L.lensRow(headsOf(l)).line)], [[3, 3], [], '5.5 mm is the largest that fits, but it leaves the body thin. 3 mm does not. Measure your lens at its widest part.']);
  assert.deepEqual(size(lens(thin(9))), [5.5, 5.5]);
  const all = lens(thin(1));
  assert.deepEqual([size(all), headsOf(all).state], [[5.5, 5.5], 'make'], 'none of them does: the largest, and that is said');
  assert.match(line(L.lampWarnings(all, headsOf(all))[0]!), /Take a smaller lens, or set it less deep/);
  assert.deepEqual(size(lens(thin(4), L.setAll(look(null), 'lens'))), [3, 3]);
  // His own size stays.
  assert.deepEqual(size(lens(thin(4), L.setLamp(l, headsOf(l), 'both', { lens: 4 }))), [4, 4]);
  // Made: nothing changes by itself.
  assert.deepEqual(headsOf(look(l.choices, undefined, CAR, made(l), {}, thin(4))).state, 'made');
});

test('the list tells the first thing about a lamp and how many more there are', () => {
  const l = look(L.setLamp(look(null), headsOf(look(null)), 'both', { make: 'glassled', led: '3' }), () => ({ leds: [ok(3, 9), ok(2, 9), no('wide')] }), CAR, HOLLOW, {}, (x) => (isHead(x) ? { notes: ['seen', 'thin'] } : null));
  assert.equal(L.listLines(l)[1]!.note, 'The body is thin behind it. And 2 more.', 'weak light is the least of it');
  const deep = look(l.choices, () => ({ leds: [ok(3, 9), ok(2, 9), no('wide')] }));
  assert.equal(L.listLines(deep)[1]!.note, 'The LED lies deep.');
});

test('a glass that fills a hole of the model: its thickness cuts nothing, and thin glass is told everywhere', () => {
  const said = (): Said => ({ hole: true, see: 1, leds: [no('hole'), no('hole'), no('hole')] }), a = look(L.setAll(look(null, said), 'glass'), said), b = made(a, {}, true);
  const thick = L.setSize(a.choices, 'glass', 2), l = look(thick, said, CAR, b);
  assert.deepEqual([L.makeWords(l), l.rows.map((r) => r.state)], ['', ['made', 'made']]);
  assert.equal(L.finalLine(null, thick, 'resin', b.step!, b.info).state, 'ok');
  assert.deepEqual([L.madeCount(b.info), b.info!.lamps.every(L.filled)], [4, true]);
  // (A lamp that is cut is made again.)
  const cut = look(L.setAll(look(null), 'glass'));
  assert.equal(L.makeWords(look(L.setSize(cut.choices, 'glass', 2), undefined, CAR, made(cut))), 'Make 4 lamps again');
  const part = (id: string, least: number) => ({ id, name: id, verts: 1, tris: 1, hole: true, thick: 0.9, least, size: [6, 6] as [number, number], frame: { o: [0, 0, 0] as Vec3, u: [0, 1, 0] as Vec3, v: [0, 0, 1] as Vec3, w: [1, 0, 0] as Vec3 } });
  const g = look(a.choices, said, CAR, b, { glass: { key: L.glassQuery(a)!.key, parts: [part('lamp1-', 0.26), part('lamp1+', 0.26), part('lamp2-', 0.8), part('lamp2+', 0.27)], missing: [] } }), f = L.finalLine(g, g.choices, 'resin', b.step!, b.info);
  assert.deepEqual(L.listLines(g).slice(1).map((x) => x.note), ['Its glass is too thin.', 'Its glass is too thin.']);
  assert.deepEqual([f.state, f.text], ['warn', '4 made. The headlights and the right taillight: the glass is too thin in places, so it can break.']);
});

test('left and right differ: chosen for both they become the same, and a warning says its side', () => {
  const a = look(L.setLamp(look(null), headsOf(look(null)), 'both', { make: 'glassled', led: '1.8' })), b = look(L.setLamp(a, headsOf(a), 'right', { make: 'lens', led: null })), r = headsOf(b), c = look(L.makeLamp(b, r, 'both', 'glassled')), x = headsOf(c);
  assert.deepEqual([r.apart, x.apart, x.on.map((s) => s.say!.led), L.sayOf(x)?.led], [true, false, ['1.8', '1.8'], '1.8']);
  assert.deepEqual(headsOf(look(L.makeLamp(b, r, 'left', 'paint'))).on.map((s) => s.say!.make), ['paint', 'lens']);
  const big = look(L.setLamp(a, headsOf(a), 'right', { led: '5' }), () => ({ leds: [ok(3), ok(2), no('wide')] }), CAR, HOLLOW, {}, (l) => (l.id === 'lamp1-' ? { notes: ['seen'] } : null)), w = L.lampWarnings(big, headsOf(big));
  assert.deepEqual(w.map((v) => [v.bold, v.side]), [['Right: 5 mm does not fit.', 'right'], ['Left: You can see the holder.', 'left']]);
  assert.deepEqual(headsOf(look(L.press(big, headsOf(big), w[0]!.buttons[0]!, w[0]!.side))).on.map((s) => s.say!.led), ['1.8', '3']);
});

test('the body changed and Anvil sees another edge there: the lamp keeps the edge the user said yes to, and he is asked only when it may not fit', () => {
  const a = look(L.setAll(look(null), 'glass')), to = L.movedLamps(a.choices, went(a.choices)), no = to.sure.map(() => false), wider = set(heads(), pair(2, 'taillamp', 'Taillight', [60, -18, 14], 13, 5)), near = set(heads(), pair(2, 'taillamp', 'Taillight', [60, -18, 14], 10.4, 4.1));
  const k = L.carryLamps(wider, to.choices, no, HOLLOW), l = look(k.choices, undefined, wider), r = row(l, 'Taillights'), wide = (x: Row) => Math.max(...x.on[0]!.outline!.points.map((p) => p[1])) - Math.min(...x.on[0]!.outline!.points.map((p) => p[1]));
  assert.deepEqual([k.ask, l.rows.length, r.ask?.kind, Math.round(wide(r) * 10) / 10], [['Taillights'], 2, 'check', 10]);
  assert.equal(L.followStep(l, L.stepSides(a.choices, L.lampsStep(a)), k.from).step!.lamps.length, 4);
  const yes = look(L.press(l, r, r.ask!.buttons[0]!)!, undefined, wider);
  assert.deepEqual([row(yes, 'Taillights').ask, Math.round(wide(row(yes, 'Taillights')) * 10) / 10], [null, 10]);
  const follow = look(L.setLampOutline(l, r, null), undefined, wider);
  assert.deepEqual([row(follow, 'Taillights').ask, Math.round(wide(row(follow, 'Taillights')))], [null, 13]);
  // Nearly the same edge: used as found, nothing to ask.
  assert.deepEqual(L.carryLamps(near, to.choices, no, HOLLOW).ask, []);
  // It went along well: his own edge, and no question.
  const sure = L.carryLamps(wider, to.choices, to.sure, HOLLOW), s = look(sure.choices, undefined, wider);
  assert.deepEqual([sure.ask, row(s, 'Taillights').ask, Math.round(wide(row(s, 'Taillights')) * 10) / 10, s.rows.length], [[], null, 10, 2]);
});

test('an LED by hand that does not fit says why at its ring, and what to do', () => {
  const n = L.addLed(look(null), [-58, -9, 15], NOSE), l = look(n.choices, (p) => (Math.abs(p[1]) < 10 ? { leds: [no('behind', 'wheel'), no('behind', 'wheel'), no('behind')] } : {})), r = L.rowOf(l, n.key)!;
  assert.deepEqual([L.lampTag(l, r).text, line(L.doneLine(l, r).hint)], ['there is no room for it', 'Drag the ring to another place first. Nothing is cut.']);
  const off = look(n.choices, (p) => (Math.abs(p[1]) < 10 ? { off: true } : {}));
  assert.equal(L.lampTag(off, L.rowOf(off, n.key)!).text, 'it is not on the car');
});

test('a variant says which lamps it has not, and why', () => {
  assert.equal(L.variantWords({ closed: ['your own led, left', 'your own led, right'].map((x) => x.replace('led', 'LED')), noLed: ['headlight, left', 'headlight, right'], whys: ['there is no room behind it for the LED', 'there is no room behind it for the LED'] }), 'Your own LEDs could not be made and stay closed: there is no room behind it for the LED. No LED fits in the headlights, only the glass.');
  const b = made(look(L.setAll(look(null), 'glass')));
  b.info!.lamps.forEach((l, i) => Object.assign(l, i < 1 ? { made: false, notes: ['thin'] } : i > 1 ? { made: false, notes: ['tape'] } : {}));
  assert.equal(L.variantWords(L.notMade(b.info)), 'The left headlight could not be made and stays closed: the body is too thin there. The taillights could not be made and stay closed: there is tape on it.');
  assert.equal(L.variantWords({ closed: [], noLed: [] }), '');
});

test('a hollow of the model that is closed at the back: an LED goes in through its floor, a lens has no seat', () => {
  const said = (at: Vec3): Said => (at[0] < 0 ? { hole: true, floor: true, see: 1, lens: { largest: 0 }, leds: [ok(3), ok(1), no('wide')] } : {}), a = look(null, said), l = look(L.setAll(a, 'glassled'), said), r = headsOf(l);
  assert.deepEqual([r.hole, r.floor, r.state, L.sayOf(r)!.make, L.sayOf(r)!.led], [true, true, 'make', 'glassled', '3']);
  assert.deepEqual(L.makeCards(l, r).map((c) => [c.name, c.no]), [['Clear glass', ''], ['Glass + LED', ''], ['LED, no glass', ''], ['Bought lens', 'not here'], ['Leave it as it is', '']]);
  assert.deepEqual(L.lampWarnings(l, r).map(line), ['It is a hollow in the model, closed at the back. The glass fills it and has no ledge to rest on.']);
  assert.deepEqual(L.ledRows(l, r).slice(0, 3).map((x) => x.is), ['fits', 'fits', 'no']);
  assert.match(L.makeText(r, 'glass'), /fills the hollow/);
  // The step cuts the hole for the LED: thicker glass changes nothing there, another LED does.
  const b = made(l);
  for (const i of b.info!.lamps.slice(0, 2)) Object.assign(i, { hole: true, floor: true, notes: ['hole'] });
  const again = (c: Choices) => headsOf(look(c, said, CAR, b)).state;
  assert.deepEqual([again(l.choices), again(L.setSize(l.choices, 'glass', 2)), again(L.setLamp(l, r, 'both', { led: '1.8' }))], ['made', 'made', 'changed']);
  assert.equal(L.printFiles(look(l.choices, said, CAR, b))!.files[1]!.text, 'The car, with its pockets');
  // No room for the LED after all: the glass is there, the LED is not.
  const out = look(L.setLamp(a, headsOf(a), 'both', { make: 'glassled', led: '3' }), said, CAR, HOLLOW, {}, (x) => (isHead(x) ? { made: false, led: null, notes: ['hole', 'behind'] } : null));
  assert.equal(headsOf(out).state, 'blocked');
  // An engine that does not tell, or a real hole: as it was.
  const open = look(null, (at) => ({ ...said(at), floor: undefined }));
  assert.deepEqual(L.makeCards(open, headsOf(open)).map((c) => c.no), ['', 'no room', 'no room', 'not here', '']);
});
