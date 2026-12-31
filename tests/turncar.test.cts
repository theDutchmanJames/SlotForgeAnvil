'use strict';
// The car is turned after things were put on it: every place goes along exactly (geometry/turncar.ts).
const { after, test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { boxOf, howItTurns, turnBetween, turnCar, turnedOver, turnedPlaces, turnedStep, turnWords }: typeof import('../src/geometry/turncar.ts') = require('../src/geometry/turncar.ts');
const { STEP_TYPES }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { applyOrient, applyScale }: import('./stand.cts').StandModule = require('./stand.cts');
const { fileBox, encodeSTL }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { STEP_NAMES }: typeof import('../src/project.ts') = require('../src/project.ts');
const { scaleStepsAfter }: typeof import('../src/variants.ts') = require('../src/variants.ts');
const { textFrame }: typeof import('../src/geometry/detail.ts') = require('../src/geometry/detail.ts');
const { stampItems, stampOutlines }: typeof import('../src/geometry/stamps.ts') = require('../src/geometry/stamps.ts');
const { shapeMeshes }: typeof import('../src/geometry/addshape.ts') = require('../src/geometry/addshape.ts');
const { tubePath }: typeof import('../src/geometry/tube.ts') = require('../src/geometry/tube.ts');
const { lineField }: typeof import('../src/geometry/linecut.ts') = require('../src/geometry/linecut.ts');
const { partPieces }: typeof import('../src/geometry/finish.ts') = require('../src/geometry/finish.ts');
const { choicesToCarry, movedWindows }: typeof import('../src/geometry/windowcarry.ts') = require('../src/geometry/windowcarry.ts');
const { lampsToCarry, movedLamps }: typeof import('../src/geometry/lamplist.ts') = require('../src/geometry/lamplist.ts');
const { box, shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, engineStep, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type Vec3 = import('../src/geometry/types.ts').Vec3;
type Step = import('../src/project.ts').Step;
type OrientParams = import('../src/geometry/engine.ts').OrientParams;
after(() => stopEngine());

const orient = (p: Partial<OrientParams>): Step => ({ id: 'o', type: 'orient', enabled: true, params: { front: '-x', up: '+z', ...p } });
const step = (type: string, params: object): Step => ({ id: type, type, enabled: true, params: params as Step['params'] });
// A lopsided block, so that no turn looks like another; it stands off the middle in its file.
const file: Mesh = (() => { const b = box(90, 36, 20, 3); for (let i = 0; i < b.positions.length; i += 3) (b.positions[i] += b.positions[i + 2]! * 0.4 + 7), (b.positions[i + 1] += 3); return b; })();
/** A part that is not the same left and right, such as a door mirror: its left side runs in towards the top. */
const lopsided = (): Mesh => { const b = box(8, 4, 6, 1), z = b.positions.filter((_, i) => i % 3 === 2), low = Math.min(...z), high = Math.max(...z), left = Math.min(...b.positions.filter((_, i) => i % 3 === 1)); for (let i = 1; i < b.positions.length; i += 3) if (b.positions[i]! - left < 1.5) b.positions[i]! += (0.9 * (b.positions[i + 1]! - low)) / (high - low); return b; };
const from = orient({});
// Turned around, rolled over, mirrored, a fine angle, and all of it.
const TURNS: [string, Partial<OrientParams>][] = [['around', { front: '+x' }], ['upside down', { up: '-z' }], ['mirrored', { mirror: true }], ['a fine angle', { turn: 4, tilt: -2.5, lean: 1 }], ['on its side and mirrored', { front: '+y', up: '-x', mirror: true, turn: 3 }]];
function turned(to: Partial<OrientParams>, scale: Step[] = []) {
  let was = applyOrient(file, from.params as never), now = applyOrient(file, orient(to).params as never);
  for (const s of scale) (was = applyScale(was, s.params as never)), (now = applyScale(now, s.params as never));
  return { was, now, to, turn: turnBetween(boxOf(file.positions), [from, ...scale], [orient(to), ...scale])! };
}
const go = (t: { m: number[][]; t: Vec3 }, p: ArrayLike<number>): Vec3 => t.m.map((r, k) => r[0]! * p[0]! + r[1]! * p[1]! + r[2]! * p[2]! + t.t[k]!) as Vec3;
const way = (t: { m: number[][] }, p: ArrayLike<number>): Vec3 => go({ m: t.m, t: [0, 0, 0] }, p);
const close = (a: ArrayLike<number>, b: ArrayLike<number>, what: string, by = 2e-3) => assert.ok(Array.from(a).every((v, i) => Math.abs(v - b[i]!) <= by), `${what}: ${Array.from(a).map((v) => v.toFixed(4))} for ${Array.from(b).map((v) => v.toFixed(4))}`);
const all = (list: Step[], to: Partial<OrientParams>, chassis = false) => { const r = turnCar(boxOf(file.positions), [from, ...list], [orient(to), ...list], chassis); return { ...r, steps: r.steps.slice(1) }; };
const one = (s: Step, to: Partial<OrientParams>, chassis = false) => all([s], to, chassis);

test('the turn is that of the body itself, corner by corner, also after a scale', () => {
  for (const scale of [[], [step('scale', { factor: 0.3 })]])
    for (const [name, to] of TURNS) {
      const { was, now, turn } = turned(to, scale);
      for (let i = 0; i < was.positions.length; i += 30) close(go(turn, was.positions.subarray(i, i + 3)), now.positions.subarray(i, i + 3), name);
      assert.equal(turnedOver(turn), name !== 'a fine angle', name);
    }
  // Made longer only one way: half a turn is still one, a quarter is not.
  const longer = [step('scale', { factor: 1.2, along: 'x' })];
  assert.ok(turned({ front: '+x' }, longer).turn);
  assert.equal(turned({ front: '+y' }, longer).turn, null);
});

const AT: Vec3 = [-21, -14, 13], N: Vec3 = [-0.1, -0.95, 0.296], TOP: Vec3 = [-0.17, 0.05, 0.984];
test('tape, brushed spots, blows, picked areas and clicked posts keep their place on the car', () => {
  for (const [name, to] of TURNS) {
    const { turn } = turned(to), at = go(turn, AT);
    const first = (type: string, params: object, key: string) => (one(step(type, params), to).steps[0]!.params[key] as { at: Vec3; normal?: Vec3; move?: Vec3; up?: Vec3 }[])[0]!;
    close(first('tape', { spots: [{ at: AT, r: 1 }] }, 'spots').at, at, `tape, ${name}`);
    close(first('smooth', { strokes: [{ at: AT, radius: 2 }] }, 'strokes').at, at, `smooth, ${name}`);
    close(first('round', { strokes: [{ at: AT, radius: 2 }], size: 1 }, 'strokes').at, at, `round, ${name}`);
    const blow = first('hammer', { blows: [{ at: AT, radius: 3, depth: 1, kind: 'move', move: [1, 2, 3] }] }, 'blows');
    close(blow.at, at, `hammer, ${name}`), close(blow.move!, way(turn, [1, 2, 3]), `move, ${name}`);
    close(first('unpost', { spots: [{ at: AT, normal: N }] }, 'spots').normal!, way(turn, N), `post off, ${name}`);
    close(first('cutoff', { cuts: [{ at: AT, normal: N, up: [0, 0, 1], w: 5, h: 5 }] }, 'cuts').up!, way(turn, [0, 0, 1]), `cut off, ${name}`);
    // A picked triangle still faces out.
    const tri = [0, 0, 5, 4, 0, 5, 0, 3, 6], area = one(step('raise', { area: tri, by: 1 }), to).steps[0]!.params.area as number[];
    const face = (l: readonly number[]): Vec3 => { const u = [0, 1, 2].map((k) => l[3 + k]! - l[k]!), v = [0, 1, 2].map((k) => l[6 + k]! - l[k]!); return [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!]; };
    close(face(area), way(turn, face(tri)), `area, ${name}`, 0.01);
  }
});

test('letters and stamps stay as they were on the panel, on a side and on the roof', () => {
  const back = (p: number[]) => p.map((v) => -v) as Vec3;
  for (const [name, to] of TURNS)
    for (const normal of [N, TOP])
      for (const angle of [0, 25, -110]) {
        const { turn } = turned(to), mirrored = !!to.mirror, l = Math.hypot(...normal), n = normal.map((v) => v / l) as Vec3;
        const was = textFrame({ at: AT, normal: n, up: [0, 0, 1], angle }), text = (one(step('text', { texts: [{ at: AT, normal: n, up: [0, 0, 1], angle, depth: 1 }] }), to).steps[0]!.params.texts as never[])[0]!, now = textFrame(text);
        close(now.o, go(turn, was.o), `place, ${name}`), close(now.n, way(turn, was.n), `facing, ${name}`), close(now.v, way(turn, was.v), `upright, ${name}`);
        // On a mirrored car it is still read from left to right.
        close(now.u, mirrored ? back(way(turn, was.u)) : way(turn, was.u), `along, ${name}`);
        for (const kind of ['louvres', 'duct'] as const) {
          const p = { kind, at: AT, normal: n, angle, size: 8, height: kind === 'duct' ? 3 : 0.8, count: 3, gap: 1, depth: 0.4, mode: 'cut' as const }, s = one(step('stamp', p), to).steps[0]!.params as unknown as typeof p;
          const points = (q: typeof p) => { const f = textFrame(stampItems(q)[0]!); return stampOutlines(q)[0]!.polys.flat().map(([x, y]) => f.o.map((v, k) => v + x * f.u[k]! + y * f.v[k]!) as Vec3); };
          const there = points(s);
          for (const q of points(p)) { const w = go(turn, q); assert.ok(there.some((r) => Math.hypot(r[0] - w[0], r[1] - w[1], r[2] - w[2]) < 0.35), `${kind} ${name}, ${angle}°: nothing at ${w}`); }
        }
      }
});

test('shapes, parts, tubes and lines lie on the turned car as they lay on it', () => {
  const same = (a: Mesh[], b: Mesh[], turn: Parameters<typeof go>[0], what: string) => {
    const P = b.flatMap((m) => Array.from({ length: m.positions.length / 3 }, (_, i) => m.positions.subarray(i * 3, i * 3 + 3)));
    for (const m of a) for (let i = 0; i < m.positions.length; i += 3) { const w = go(turn, m.positions.subarray(i, i + 3)); assert.ok(P.some((q) => Math.hypot(q[0]! - w[0], q[1]! - w[1], q[2]! - w[2]) < 0.02), `${what}: no corner at ${w}`); }
  };
  for (const [name, to] of TURNS) {
    const { turn } = turned(to);
    for (const turnBy of [[0, 0, 0], [10, 20, 30], [0, 90, 15]]) {
      const p = { kind: 'wedge' as const, mode: 'add' as const, at: AT, size: [9, 5, 3], turn: turnBy };
      same(shapeMeshes(p), shapeMeshes(one(step('addshape', p), to).steps[0]!.params as unknown as typeof p), turn, `wedge, ${name}, ${turnBy}`);
      const part = lopsided(), place = { x: -21, y: 9, z: 14, rx: turnBy[0], ry: turnBy[1], rz: turnBy[2], scale: 1.5 };
      same(partPieces(part, place), partPieces(part, (one(step('addpart', { part: 'p', place }), to).steps[0]!.params as { place: typeof place }).place), turn, `part, ${name}, ${turnBy}`);
    }
  }
  for (const [name, to] of [...TURNS.slice(0, 1), TURNS[2]!, ['around and mirrored', { front: '+x', mirror: true }] as (typeof TURNS)[number]]) {
    const { turn } = turned(to);
    for (const view of ['side', 'top', 'front'] as const) {
      const p = { view, points: [[-9, 8], [2, 12], [10, 6]], depth: 4, diameter: 2, mode: 'add' as const }, q = one(step('tube', p), to).steps[0]!.params as unknown as typeof p;
      const path = tubePath(q);
      for (const [i, w] of tubePath(p).entries()) close(path[i]!, go(turn, w), `tube from the ${view}, ${name}`);
      for (const more of [{}, { flip: true }, { closed: true }, { closed: true, flip: true }]) {
        const cut = { view, points: [[-9, 8], [2, 12], [10, 6]], ...more }, f = lineField(cut), g = lineField(one(step('linecut', cut), to).steps[0]!.params as unknown as typeof cut);
        for (let x = -30; x <= 30; x += 7) for (let y = -15; y <= 15; y += 5) for (let z = 1; z < 20; z += 4) assert.equal(g(go(turn, [x, y, z])) > 0, f([x, y, z]) > 0, `line from the ${view}, ${name}, ${JSON.stringify(more)}: another side goes at ${[x, y, z]}`);
      }
    }
  }
});

test('a part for one side is one for the other side on a mirrored car, and itself again when that is mirrored back', () => {
  const s = step('addpart', { part: 'p', place: { x: -21, y: 9, z: 14, rx: -8, ry: 12, rz: 25, scale: 1 } }), size = boxOf(file.positions), lie = orient({ mirror: true });
  const there = turnCar(size, [from, s], [lie, s], false).steps[1]!, back = turnCar(size, [lie, there], [from, there], false).steps[1]!;
  assert.equal((there.params.place as { mirror?: boolean }).mirror, true);
  assert.deepEqual(back.params, s.params);
  assert.equal('mirror' in (one(s, { front: '+x' }).steps[0]!.params.place as object), false, 'a car that is only turned keeps the part as it is');
});

test('the engine gets that part as its mirror image too', { skip: !built && 'engine not built' }, async () => {
  const s = shell(24), part = lopsided(), size = boxOf(s.positions), lie = orient({ mirror: true }), a = step('addpart', { part: 'p', place: { x: -5, y: 6, z: 60, rx: -8, ry: 12, rz: 25, scale: 1 }, join: true });
  const now = turnCar(size, [from, a], [lie, a], false), { turn } = now, parts = new Map([['p', part]]);
  // (It hangs above the car, so its own corners are there to see.)
  const above = async (body: Step, params: object) => { const { positions: P } = await engineStep(applyOrient(s, body.params as never), 'addpart', params, { parts }); return Array.from({ length: P.length / 3 }, (_, i) => P.subarray(i * 3, i * 3 + 3)).filter((p) => p[2]! > 50); };
  const was = await above(from, a.params), is = await above(lie, now.steps[1]!.params);
  assert.ok(was.length > 7);
  for (const p of was) { const w = go(turn!, p); assert.ok(is.some((q) => Math.hypot(q[0]! - w[0], q[1]! - w[1], q[2]! - w[2]) < 0.01), `no corner at ${w}`); }
});

test('posts and tabs go along on a car without a chassis, and stay with the chassis when there is one', () => {
  const posts = step('posts', { posts: [{ x: -30, y: 9 }, { x: -30, y: -9 }], base: 4 }), tabs = step('mounts', { tabs: [{ kind: 'clip', x: 12, side: 1 }] });
  const went = all([posts, tabs], { front: '+x' });
  assert.deepEqual([went.steps[0]!.params.posts, went.steps[1]!.params.tabs, turnWords(went)], [[{ x: 30, y: -9 }, { x: 30, y: 9 }], [{ kind: 'clip', x: -12, side: -1 }], '']);
  const held = all([posts, tabs], { front: '+x' }, true);
  assert.deepEqual([held.steps, turnWords(held)], [[posts, tabs], 'The car turned. Posts and Tabs stayed with the chassis: check that they still fit.']);
  // They stand up: on a car on its roof they cannot follow, and the user is told.
  assert.equal(turnWords(one(posts, { up: '-z' })), 'The car turned. Check Posts in Steps: they may not fit any more.');
  assert.deepEqual((one(tabs, { mirror: true }).steps[0]!.params.tabs), [{ kind: 'clip', x: 12, side: -1 }]);
  // A fine angle is no reason to look at them.
  assert.equal(turnWords(all([posts, tabs], { tilt: 0.5 }, true)), '');
});

// ------------------------------------------------------------ no step is forgotten
// One of every kind of step that has a place, with every place it can keep.
const SAMPLE: Record<string, object> = {
  tape: { spots: [{ at: [-21, -14, 13], r: 3 }] },
  smooth: { strokes: [{ at: [-21, -14, 13], radius: 4 }], strength: 1 },
  round: { strokes: [{ at: [-50, -10, 20], radius: 4 }], size: 1 },
  hammer: { blows: [{ at: [-21, -20, 13], radius: 5, depth: 1.5, kind: 'out' }, { at: [15, 4, 29.5], radius: 5, depth: 1, kind: 'move', move: [0.5, 0.4, 1] }], dollies: [{ at: [-21, -20, 18], radius: 2 }] },
  raise: { area: [-30, -10, 29.5, -20, -10, 29.5, -25, 0, 29.5], by: 1, soft: 0 },
  hollow: { wall: 1, strokes: [{ at: [-21, -14, 13], radius: 4, wall: 2 }], edgeAt: 3 },
  unpost: { spots: [{ at: [-21, -14, 13], normal: [0, 0, -1] }] },
  cutoff: { cuts: [{ at: [-45, 0, 15], normal: [-1, 0, 0], up: [0, 0, 1], w: 60, h: 60 }] },
  text: { texts: [{ at: [-21, -14, 13], normal: [0, -1, 0], up: [0, 0, 1], angle: 20 }] },
  stamp: { kind: 'louvres', at: [-21, 5, 29.5], normal: [0, 0, 1], angle: 20, size: 8, height: 1, count: 3, gap: 1, depth: 0.5, mode: 'raise' },
  addshape: { kind: 'box', mode: 'add', at: [-21, 8, 30], size: [9, 5, 6], turn: [0, 0, 25] },
  addpart: { part: 'p', place: { x: -21, y: 9, z: 29, rx: 0, ry: 0, rz: 30 }, join: true },
  tube: { view: 'side', points: [[-30, 29], [-10, 36], [12, 29]], depth: 6, diameter: 3, mode: 'add' },
  linecut: { view: 'side', points: [[-60, 22], [60, 12]], flip: false },
  slice: { axis: 'x', at: 17, keep: 'below', tilt: 12, lean: 'z', pivot: 5, cap: true },
  floor: { mode: 'cut', at: 2, atRear: 5 },
  symmetrize: { keep: 'left', at: 0.4, turn: 1.5, tilt: -1 },
  solid: { bottom: 2 },
  stretch: { axis: 'x', amount: 7, from: -20, to: 30, where: 'even', zone: [-10, 25] },
  bodyshape: { from: -45, to: 20, blend: 8, base: 4, front: -20, rear: 10, height: 12 },
  chop: { belt: 15, top: 24, front: 3, rear: 1, rake: 1.5, pivot: 28, lean: 0.3 },
  arches: { cuts: [{ x: -30, z: 3, r: 8 }, { x: 28, z: 3, r: 9 }], which: ['front', 'rear'] },
  guidecut: { x: -38, y: 2, r: 5, top: 12 },
  makeroom: { gap: 0.5, minWall: 0.4, tyres: [[-30, -10], [-30, 10], [28, -10], [28, 10]].map(([x, y], i) => ({ key: ['front-left', 'front-right', 'rear-left', 'rear-right'][i], pair: i < 2 ? 'front' : 'rear', x, y, z: 6, r: 6, half: 3 })), guide: { x: -44, y: 0, r: 3, top: 5 }, deck: { x0: -36, x1: 34, half: 9, top: 4 }, spots: [{ x: -20, y: 6, r: 3 }], tabs: [{ x: 12, side: 1, half: 3 }] },
  archflare: { arches: [{ name: 'front', on: true, x: -30, width: 16, top: 12, out: 2, outLeft: 3, band: 4, slide: 0.5, tyreX: -31, tyreZ: 4, tyreR: 8 }] },
  unaxle: { arches: [{ x: -30, width: 16, top: 12 }] },
  interior: { x0: -20, x1: 15, z: 8, side: 'left', seat: 0.4, driver: true },
  posts: { posts: [{ x: -30, y: 9 }], type: { outer: 5, hole: 2 }, base: 1 },
  mounts: { tabs: [{ kind: 'clip', x: 12, side: 1 }] },
  windows: { windows: [{ id: 'w', name: 'Side', points: [[-20, -20, 10], [10, -20, 10], [10, -20, 22], [-20, -20, 20]], corners: [true, true, false, true], rounds: [0, 0, 2, 0], normal: [0, -1, 0], mirror: false, state: 'open' }], depth: 3, fine: true },
  lamps: { lamps: [{ id: 'lamp1-', name: 'Headlight', make: 'glass', points: [[-50, -14, 10], [-50, -8, 10], [-50, -8, 16]], normal: [-1, 0, 0] }, { id: 'led1', name: 'LED', make: 'led', at: [-50, 3, 9], normal: [-1, 0, 0] }], sizes: {} },
  delete: { marks: [{ line: [-30, 2, 40, -10, 2, 40, -10, 9, 40], view: [0, 0, -1], eye: [-20, 1, 200] }, { area: [-30, 2, 20, -28, 2, 20, -30, 4, 20] }, { at: [-20, 5, 21], r: 2, view: [0, 0, -1], clip: [1, 0, 0, 25], off: true }], pieces: [{ at: [-20, 4, 12, 5, -6, 9], area: 40 }] },
  fill: { openings: [{ at: [12, -8, 10, 14, -8, 12], length: 9 }], mode: 'smooth', density: 'match' },
  panellines: { depth: 0.4, radius: 0.5, marks: [{ at: [-20, 5, 21, -18, 5, 21], r: 2, view: [0, 0, -1] }] },
};
const around = (a: unknown, b: unknown, what: string): void => {
  if (typeof a === 'number' && typeof b === 'number') return assert.ok(Math.abs(a - b) < 2e-3, `${what}: ${a} and ${b}`);
  if (!a || !b || typeof a !== 'object') return assert.deepEqual(a ?? null, b ?? null, what);
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b as object).sort(), what);
  for (const k of Object.keys(a)) around((a as never)[k], (b as never)[k], `${what}.${k}`);
};
test('every kind of step turns along, or is known to have no place: a new tool cannot be forgotten', () => {
  const kinds = [...new Set([...STEP_TYPES, ...Object.keys(STEP_NAMES)])];
  assert.deepEqual(kinds.filter((k) => !howItTurns(k)), [], 'say in turncar.ts what a turn does to these: in TURNERS, or in NO_PLACE');
  assert.deepEqual(kinds.filter((k) => !STEP_NAMES[k]), [], 'the user knows these by no name');
  assert.deepEqual(kinds.filter((k) => howItTurns(k) === 'turns').sort(), Object.keys(SAMPLE).sort(), 'one of each kind that turns, here');
  // What grows with a scale has a place too, but for what is only a size.
  const grows = Object.keys(STEP_NAMES).filter((k) => { const p = { ...SAMPLE[k], cell: 2, wall: 1 }; return JSON.stringify(scaleStepsAfter([step(k, p)], 0, 2)[0]!.params) !== JSON.stringify(p); });
  assert.deepEqual(grows.filter((k) => howItTurns(k) !== 'turns').sort(), ['rebuild', 'thicken']);
  // One that Anvil knows nothing about is named, not left behind without a word.
  assert.equal(turnWords(one(step('newtool', { at: [1, 2, 3] }), { front: '+x' })), 'The car turned. Check newtool in Steps: it may not fit any more.');
});
test('each of them changes with the car, and is what it was when the car is turned back, also in quick steps', () => {
  const file1 = boxOf(file.positions);
  for (const [type, params] of Object.entries(SAMPLE))
    for (const [name, to] of [...TURNS, ['around and mirrored', { front: '+x', mirror: true }], ['a quarter', { front: '+y' }]] as typeof TURNS) {
      const s = step(type, params), went = turnCar(file1, [from, s], [orient(to), s], false), back = turnCar(file1, went.steps, [from, went.steps[1]!], false);
      const told = went.doubt.length > 0;
      // It moved, or the user is told. (A height stays the same height on a car that is turned around.)
      if (name === 'around' && type !== 'solid') assert.ok(told || JSON.stringify(went.steps[1]!.params) !== JSON.stringify(params), `${type} did not move, and nobody was told`);
      if (name !== 'a fine angle' && !to.turn) around(back.steps[1]!.params, params, `${type}, ${name} and back`);
      // By way of another turn it ends the same.
      const by = turnCar(file1, [from, s], [orient({ front: '+x' }), s], false), end = turnCar(file1, by.steps, [orient(to), by.steps[1]!], false);
      if (!told && !by.doubt.length && !end.doubt.length && !to.turn) around(end.steps[1]!.params, went.steps[1]!.params, `${type}, around and then ${name}`);
    }
});
test('what goes by a place that cannot turn is named, what has none is not, and a step that is off goes along too', () => {
  const list = [step('hollow', { wall: 1 }), step('reduce', { target: 0.5 }), step('floor', { mode: 'cut', at: 2 }), step('interior', SAMPLE.interior!), { ...step('chop', SAMPLE.chop!), enabled: false }, { ...step('tape', { spots: [{ at: AT, r: 1 }] }), enabled: false }];
  const r = all(list, { up: '-z' }), { turn } = turned({ up: '-z' });
  assert.equal(turnWords(r), 'The car turned. Check Floor line and Interior in Steps: they may not fit any more.');
  close((r.steps[5]!.params.spots as { at: Vec3 }[])[0]!.at, go(turn, AT), 'tape that is off');
  assert.ok([0, 1, 2, 3, 4].every((i) => i === 0 || r.steps[i] === list[i]));
  // Glue tabs are kept along the cut, as it was: how the car was turned since goes with them, till it lies that way again.
  const glued = step('slice', { axis: 'x', at: 5, keep: 'both', glue: { on: 'below', tabs: [{ s: 0.2 }] } }), over = one(glued, { up: '-z' });
  assert.equal(turnWords(over), '');
  assert.deepEqual(over.steps[0]!.params.glue, { on: 'below', tabs: [{ s: 0.2 }], turned: [[1, 0, 0], [0, -1, 0], [0, 0, -1]] });
  assert.deepEqual(turnCar(boxOf(file.positions), [orient({ up: '-z' }), over.steps[0]!], [from, over.steps[0]!], false).steps[1]!.params.glue, glued.params.glue);
  // The wheel arches of Hollow are the chassis's; the painted spots are the car's.
  const h = one(step('hollow', { method: 'clay', wall: 1, chassis: { frontX: -30 }, strokes: [{ at: AT, radius: 2, wall: 2 }] }), { front: '+x' }, true);
  assert.equal(turnWords(h), "The car turned. Hollow's wheel arches stayed with the chassis: check that they still fit.");
  close((h.steps[0]!.params.strokes as { at: Vec3 }[])[0]!.at, go(turned({ front: '+x' }).turn, AT), 'painted wall');
});
test('a turn goes by the file, so it is right whatever is built: from the bytes, with Orient taken away, and for steps after a stretch', () => {
  const bytes = encodeSTL(file).buffer as ArrayBuffer, m = [[0.6, 0.8, 0], [-0.8, 0.6, 0], [0, 0, 1]], [a, b] = [fileBox(bytes)(m), boxOf(file.positions)(m)];
  close(a.min, b.min, 'smallest', 1e-9), close(a.max, b.max, 'largest', 1e-9);
  const lines = ['solid x'];
  for (let i = 0; i < file.indices.length; i += 3) lines.push('facet normal 0 0 0 outer loop', ...[0, 1, 2].map((k) => `vertex ${Array.from(file.positions.subarray(file.indices[i + k]! * 3, file.indices[i + k]! * 3 + 3)).join(' ')}`), 'endloop endfacet');
  const text = new TextEncoder().encode([...lines, 'endsolid x'].join('\n')).buffer as ArrayBuffer;
  close(fileBox(text)(m).max, b.max, 'written as text', 1e-9);
  // Without Orient the car lies as in its file.
  const tape = step('tape', { spots: [{ at: AT, r: 1 }] }), off = turnCar(boxOf(file.positions), [from, tape], [tape], false), { was } = turned({}), i = 30;
  const p = turnCar(boxOf(file.positions), [from, step('tape', { spots: [{ at: Array.from(was.positions.subarray(i, i + 3)), r: 1 }] })], [step('tape', {})], false);
  assert.equal(p.steps.length, 1), assert.ok(off.turn);
  close(go(off.turn!, was.positions.subarray(i, i + 3)), file.positions.subarray(i, i + 3), 'as in the file');
  // A stretch moves the tail; on the turned car that is the other end, so what comes after it moves with the body.
  const stretch = step('stretch', { axis: 'x', amount: 7, from: -20, to: 30, where: 'even' }), r = all([stretch, tape], { front: '+x' });
  const longer = (m: Mesh, { from, to, amount }: { from: number; to: number; amount: number }) => m.positions.map((v, i) => (i % 3 ? v : v + amount * Math.max(0, Math.min(1, (v - from) / (to - from)))));
  const long = longer(turned({}).was, stretch.params as never), now = longer(turned({ front: '+x' }).now, r.steps[0]!.params as never);
  for (let k = 0; k < long.length; k += 30) close(go(r.turn!, long.subarray(k, k + 3)), now.subarray(k, k + 3), 'stretched');
  close((r.steps[1]!.params.spots as { at: Vec3 }[])[0]!.at, go(r.turn!, AT), 'tape after a stretch');
  // Made longer one way, and then its length lies another way: nothing can go along, and all of it is named.
  const none = turnCar(boxOf(file.positions), [from, step('scale', { factor: 1.2, along: 'x' }), tape], [orient({ front: '+y' }), step('scale', { factor: 1.2, along: 'x' }), tape], false);
  assert.deepEqual([none.turn, turnWords(none)], [null, 'The car turned. Check Masking tape in Steps: it may not fit any more.']);
});

test('windows and lamps that were only chosen stay with their glass: painted stays painted, front and rear change places', () => {
  const outline = { points: [[-10, -18, 20], [-5, -18, 20], [0, -18, 20], [0, -18, 23], [0, -18, 26], [-5, -18, 26], [-10, -18, 26], [-10, -18, 23]] as Vec3[], rounds: [1, 0, 0, 0, 0, 0, 0, 0], normal: [0, -1, 0] as Vec3 };
  const c = { windows: [{ id: 'side1-', at: [-5, -18, 23] as Vec3, size: 9, role: 'side' as const, make: 'painted' as const, outline, on: 'a' }, { id: 'screen', at: [-23, 0, 26] as Vec3, size: 20, role: 'windscreen' as const, tick: false }], none: ['rear' as const], strip: null, keepStrips: [], sits: 'inside' as const };
  for (const [name, to] of TURNS.slice(0, 3)) {
    const { turn } = turned(to), w = movedWindows(c, turnedPlaces(choicesToCarry(c), turn), 'a', 'b'), about = name === 'around';
    close(w.windows[0]!.at, go(turn, c.windows[0]!.at), `window, ${name}`);
    assert.deepEqual([w.windows[0]!.make, w.windows[0]!.on, w.windows[1]!.role, w.windows[1]!.tick, w.none], ['painted', 'b', about ? 'rear' : 'windscreen', false, [about ? 'windscreen' : 'rear']], name);
    // Its outline runs the same way round, seen from outside, and its first corner stays the first.
    const o = w.windows[0]!.outline!, spin = (l: typeof outline) => { let s = 0; l.points.forEach((p, i) => { const q = l.points[(i + 1) % l.points.length]!; s += (p[1] * q[2] - p[2] * q[1]) * l.normal[0] + (p[2] * q[0] - p[0] * q[2]) * l.normal[1] + (p[0] * q[1] - p[1] * q[0]) * l.normal[2]; }); return Math.sign(s); };
    assert.equal(spin(o), spin(outline), name);
    close(o.points[0]!, go(turn, outline.points[0]!), `first corner, ${name}`), assert.equal(o.rounds[0], 1);
  }
  const lamps = { lamps: [{ id: 'lamp1-', at: [-44, -12, 11] as Vec3, size: 5, end: 'front' as const, role: 'headlamp' as const, say: { left: { make: 'glass' as const }, right: { make: 'paint' as const } } }] };
  const { turn } = turned({ front: '+x' }), l = movedLamps(lamps, turnedPlaces(lampsToCarry(lamps), turn)).choices.lamps[0]!;
  close(l.at, go(turn, lamps.lamps[0]!.at), 'lamp');
  assert.deepEqual([l.end, l.role, l.say], ['rear', 'taillamp', { right: { make: 'glass' }, left: { make: 'paint' } }]);
});

test('the same body comes out of the engine, turned: a window with tape over its edge', { skip: !built && 'engine not built' }, async () => {
  const s = shell(), centred = applyOrient(s, { front: '-x', up: '+z' }), lie = { front: '+x', up: '+z' }, now = applyOrient(s, lie), turn = turnBetween(boxOf(s.positions), [orient({})], [orient(lie)])!;
  const volume = (m: Mesh) => { let v = 0; const P = m.positions, T = m.indices; for (let f = 0; f < T.length; f += 3) { const [a, b, c] = [T[f]! * 3, T[f + 1]! * 3, T[f + 2]! * 3] as [number, number, number]; v += (P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) - P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) + P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!)) / 6; } return v; };
  const tape = [{ at: [-20, -20, 16] as Vec3, r: 2.5 }], win = (points: Vec3[], normal: Vec3) => ({ windows: [{ id: 'w', name: 'Side', points, corners: [true, true, true, true], normal, mirror: false, state: 'open' }], depth: 3, fine: true });
  const P: Vec3[] = [[-20, -20, 10], [10, -20, 10], [10, -20, 22], [-20, -20, 22]];
  const was = await engineStep(centred, 'windows', win(P, [0, -1, 0]), { tape }), moved = turnCar(boxOf(s.positions), [orient({}), step('tape', { spots: tape })], [orient(lie), step('tape', { spots: tape })], false).steps[1]!.params.spots as typeof tape;
  const is = await engineStep(now, 'windows', win(P.map((p) => go(turn, p)), way(turn, [0, -1, 0])), { tape: moved }), left = await engineStep(now, 'windows', win(P.map((p) => go(turn, p)), way(turn, [0, -1, 0])), { tape });
  assert.ok(Math.abs(volume(was) - volume(is)) < 0.05, `${volume(was)} and ${volume(is)}`);
  assert.ok(Math.abs(volume(was) - volume(left)) > 1, 'tape that stayed behind keeps another piece');
});

test('each step makes the same body on the turned car, turned', { skip: !built && 'engine not built' }, async () => {
  // A shell that is alike nowhere: no place on it is another one too.
  const s = shell(24);
  for (let i = 0; i < s.positions.length; i += 3) (s.positions[i] += s.positions[i + 2]! * 0.1), (s.positions[i + 1] += s.positions[i]! * 0.03);
  const parts = new Map([['p', lopsided()]]), size = boxOf(s.positions);
  const middle = (m: Mesh) => {
    const P = m.positions, T = m.indices, c = [0, 0, 0];
    let v = 0;
    for (let f = 0; f < T.length; f += 3) {
      const [a, b, d] = [0, 1, 2].map((k) => P.subarray(T[f + k]! * 3, T[f + k]! * 3 + 3)) as [Float32Array, Float32Array, Float32Array], w = (a[0]! * (b[1]! * d[2]! - b[2]! * d[1]!) - a[1]! * (b[0]! * d[2]! - b[2]! * d[0]!) + a[2]! * (b[0]! * d[1]! - b[1]! * d[0]!)) / 6;
      v += w;
      for (let k = 0; k < 3; k++) c[k]! += (w * (a[k]! + b[k]! + d[k]!)) / 4;
    }
    return { v, at: c.map((x) => x / v) as Vec3 };
  };
  const make: Record<string, object> = { ...SAMPLE, floor: { mode: 'cut', at: 3, atRear: 6 }, guidecut: { x: -38, y: 2, r: 5, top: 40 }, interior: { x0: -20, x1: 15, z: 8, driver: false, wheel: false, mount: 'joined' }, stretch: { axis: 'x', amount: 7, from: -20, to: 30, where: 'even' }, delete: { marks: [{ line: [-30, 2, 60, -10, 2, 60, -10, 9, 60, -26, 12, 60], view: [0, 0, -1], eye: [-20, 1, 200] }], wall: true } };
  // (These have nothing to do on this shell, or need more than their settings; Hollow has a test of its own.)
  for (const k of ['tape', 'unpost', 'unaxle', 'archflare', 'text', 'solid', 'mounts', 'round', 'smooth', 'hollow', 'fill', 'panellines']) delete make[k];
  let differ = 0;
  for (const [type, params] of Object.entries(make))
    for (const [name, to] of [['around', { front: '+x' }], ['mirrored', { mirror: true }], ['upside down', { up: '-z' }]] as typeof TURNS) {
      const a = step(type, params), r = turnCar(size, [from, a], [orient(to), a], false);
      // (On a car on its roof the engine makes a lamp otherwise: what is behind it can be seen there.)
      if (r.doubt.length || (type === 'lamps' && name === 'upside down')) continue;
      const [was, now] = [await engineStep(applyOrient(s, from.params as never), type, params, { parts }), await engineStep(applyOrient(s, orient(to).params as never), type, r.steps[1]!.params, { parts })], [p, q] = [middle(was), middle(now)];
      const plain = middle(applyOrient(s, from.params as never));
      if (Math.abs(plain.v - p.v) > 1 || Math.hypot(...plain.at.map((v, k) => v - p.at[k]!)) > 0.02) differ++;
      const shift = go(r.turn!, p.at);
      assert.ok(Math.abs(p.v - q.v) < 0.004 * p.v && Math.hypot(...shift.map((v, k) => v - q.at[k]!)) < 0.05, `${type}, ${name}: ${p.v.toFixed(2)} at ${shift.map((v) => v.toFixed(3))} and ${q.v.toFixed(2)} at ${q.at.map((v) => v.toFixed(3))}`);
    }
  assert.ok(differ > 25, `${differ} of them changed the body`);
});

test('a wall that was painted thicker is thicker at that same spot of the turned car', { skip: !built && 'engine not built' }, async () => {
  const s = box(40, 16, 12), paint = step('hollow', { method: 'field', wall: 1.2, chassis: null, strokes: [{ at: [-12, -8, 6], radius: 3, wall: 3 }] }), size = boxOf(s.positions), lie = orient({ front: '+x' });
  const r = turnCar(size, [from, paint], [lie, paint], false), body = applyOrient(s, lie.params as never);
  // How thick it is from the side, there and across from it.
  const thick = (m: Mesh, x: number, side: number) => {
    const at: number[] = [], P = m.positions, T = m.indices;
    for (let f = 0; f < T.length; f += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => T[f + k]! * 3) as [number, number, number], ux = P[b]! - P[a]!, uz = P[b + 2]! - P[a + 2]!, vx = P[c]! - P[a]!, vz = P[c + 2]! - P[a + 2]!, d = ux * vz - uz * vx, px = x - P[a]!, pz = 6.01 - P[a + 2]!, g = (px * vz - pz * vx) / d, h = (ux * pz - uz * px) / d;
      if (g >= 0 && h >= 0 && g + h <= 1) at.push(side * (P[a + 1]! + g * (P[b + 1]! - P[a + 1]!) + h * (P[c + 1]! - P[a + 1]!)));
    }
    at.sort((p, q) => q - p);
    return at[0]! - at[1]!;
  };
  const now = await engineStep(body, 'hollow', r.steps[1]!.params), left = await engineStep(body, 'hollow', paint.params);
  assert.ok(thick(now, 12.01, 1) > 2.5 && thick(now, -12.01, -1) < 1.5, `${thick(now, 12.01, 1)} and ${thick(now, -12.01, -1)}`);
  assert.ok(thick(left, 12.01, 1) < 1.5 && thick(left, -12.01, -1) > 2.5, 'left behind it is on the other end');
});
test('windows and lamps that are switched off when the car turns are on it when they come back', () => {
  const { turn } = turned({ front: '+x', mirror: true });
  for (const type of ['windows', 'lamps']) {
    const s = { ...step(type, { ...SAMPLE[type], on: 'a' }), enabled: false }, r = turnedStep(s, turn, 'b'), list = (p: object) => ((p as Record<string, { points?: Vec3[]; at?: Vec3 }[]>)[type]!)[0]!;
    assert.equal(r.params.on, 'b');
    const was = list(s.params).points!, is = list(r.params).points!;
    close(is[0]!, go(turn, was[0]!), `${type}: first corner`), close(is[1]!, go(turn, was.at(-1)!), `${type}: the same way round`);
  }
});
