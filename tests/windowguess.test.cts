'use strict';
// Suggested windows on a smooth body ("windowset", guesses): how the last side window ends, on shapes made here. Skipped when the engine is
// not built (npm run engine). (What a suggestion is, and where there is none: engine-native.test.cts.)
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
type Body = { positions: Float32Array; indices: Uint32Array };
type Line = [number, number][];
type P3 = [number, number, number];
type Window = { id: string; loop: P3[]; clean: { points: P3[] } };

let built = true;
try {
  enginePath();
} catch {
  built = false;
}
const skip = !built && 'engine not built';
let engine: InstanceType<typeof EngineProcess>, client: InstanceType<typeof EngineClient>;
before(() => {
  if (!built) return;
  engine = new EngineProcess({ onData: (c) => client.receive(c), onExit: (why) => client.closed(why) });
  client = new EngineClient({ send: (b) => engine.send(b) });
});
after(async () => {
  if (!built) return;
  await client.quit();
  engine.stop();
});

const at = (l: Line, x: number) => {
  const i = l.findIndex((p) => p[0] >= x);
  if (i <= 0) return l[i < 0 ? l.length - 1 : 0]![1];
  const [a, b] = [l[i - 1]!, l[i]!];
  return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]);
};
const soft = (v: number[], k: number) =>
  v.map((_, i) => {
    let s = 0, w = 0;
    for (let e = -4 * k; e <= 4 * k; e++) {
      const g = Math.exp((-0.5 * e * e) / (k * k));
      s += g * v[Math.min(v.length - 1, Math.max(0, i + e))]!, w += g;
    }
    return s / w;
  });
/** A smooth body, x 0 (nose) .. 128: its top along the middle and its belt line (x, z), 56 wide, rounded over. flip: the nose at the other end. */
function smooth([top, belt]: [Line, Line], flip = false): Body {
  const X = Array.from({ length: 257 }, (_, i) => i / 2), roof = soft(X.map((x) => at(top, x)), 3), waist = soft(X.map((x) => Math.min(at(belt, x), at(top, x))), 3);
  const half = soft(X.map((x) => 28 * at([[0, 0.78], [8, 0.86], [25, 1], [105, 1], [120, 0.95], [128, 0.9]], x)), 4);
  const rings = X.map((x, i) => {
    const w = half[i]!, up = Math.max(roof[i]! - waist[i]!, 0.01), b = Math.min(waist[i]!, roof[i]! - 0.02), r = w * (1 - 0.18 * Math.min(1, up / 12));
    const p: Line = [[0, 2], [w * 0.97, 2], [w, 5], [w, b - 1.2], [w * 0.985, b], up > 2 ? [r + (w - r) * 0.1, b + up * 0.8] : [w * 0.95, b + up * 0.6], [r * 0.86, b + up * 0.95], [r * 0.45, roof[i]!], [0, roof[i]!]];
    const run = p.reduce<number[]>((l, q, k) => [...l, k ? l[k - 1]! + Math.hypot(q[0] - p[k - 1]![0], q[1] - p[k - 1]![1]) : 0], []);
    const [y, z] = [0, 1].map((k) => soft(Array.from({ length: 61 }, (_, s) => at(run.map((d, q) => [d, p[q]![k]!]), (run.at(-1)! * s) / 60)), 2)) as [number[], number[]];
    const side = y.map((v, s): [number, number] => [s === 0 || s === 60 ? 0 : v, z[s]!]);
    return [...side, ...side.slice(1, -1).reverse().map(([v, u]): [number, number] => [-v, u])].map(([v, u]) => [x, v, u]);
  });
  const m = rings[0]!.length, points = [...rings.flat(), [0, 0, 10], [128, 0, 10]], indices: number[] = [], ends = points.length, last = 256 * m;
  for (let j = 0; j < m; j++) {
    const k = (j + 1) % m;
    for (let i = 0; i < 256; i++) indices.push(i * m + j, (i + 1) * m + j, i * m + k, i * m + k, (i + 1) * m + j, (i + 1) * m + k);
    indices.push(ends - 2, j, k, ends - 1, last + k, last + j);
  }
  return { positions: Float32Array.from(points.flatMap(([x, y, z]) => (flip ? [128 - x!, -y!, z!] : [x!, y!, z!]))), indices: Uint32Array.from(indices) };
}
const FAST: [Line, Line] = [[[0, 14], [6, 18], [36, 23], [54, 36], [72, 37], [84, 35], [118, 22], [128, 20]], [[0, 14], [34, 22.5], [128, 22]]];
const HATCH: [Line, Line] = [[[0, 16], [4, 19], [30, 23.5], [50, 39.5], [60, 41], [112, 39.5], [124, 24], [128, 20]], [[0, 16], [28, 23], [128, 25]]];
const SEDAN: [Line, Line] = [[[0, 16], [4, 19], [34, 23], [52, 37], [84, 37], [104, 24], [128, 22]], [[0, 16], [32, 22.5], [128, 23]]];

const between = (a: P3[], b: P3[]) => Math.min(...a.map((p) => Math.min(...b.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))));
const range = (l: P3[], k: 0 | 1 | 2) => [Math.min(...l.map((p) => p[k])), Math.max(...l.map((p) => p[k]))] as const;
/** How far back an outline reaches at a height. */
const reach = (l: P3[], z: number) => Math.max(...l.flatMap((p, i) => { const q = l[(i + 1) % l.length]!; return p[2] > z === q[2] > z ? [] : [p[0] + ((q[0] - p[0]) * (z - p[2])) / (q[2] - p[2])]; }));
/** How high it is at a spot along the car. */
const height = (l: P3[], x: number) => { const z = l.flatMap((p, i) => { const q = l[(i + 1) % l.length]!; return p[0] > x === q[0] > x ? [] : [p[2] + ((q[2] - p[2]) * (x - p[0])) / (q[0] - p[0])]; }); return z.length ? Math.max(...z) - Math.min(...z) : 0; };
const crosses = (l: P3[]) => {
  const side = (a: P3, b: P3, c: P3) => (b[0] - a[0]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[0] - a[0]);
  return l.some((a, i) => { const b = l[(i + 1) % l.length]!; return l.some((c, j) => { const d = l[(j + 1) % l.length]!; return Math.abs(i - j) > 1 && Math.abs(i - j) < l.length - 1 && side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0; }); });
};
async function suggested(body: Body, more: object = {}) {
  const all = ((await client.query('windowset', body, more)).value as { guesses: Window[] }).guesses, left = all.filter((g) => /^guess-side\d-$/.test(g.id));
  const rear = all.find((g) => g.id === 'guess-rear')!, last = left.at(-1)!;
  assert.ok(rear && last, all.map((g) => g.id).join());
  return { all, left, rear: rear.loop, last: last.loop, corners: last.clean.points.length / 2, pillar: between(last.loop, rear.loop) };
}

test('Suggested windows: on a flat back the last side window runs on beside the rear window and ends in a short point', { skip }, async () => {
  for (const [name, shape] of Object.entries({ FAST, SEDAN })) {
    const { last, rear, corners, pillar } = await suggested(smooth(shape));
    const [x0, x1] = range(last, 0), [r0, r1] = range(rear, 0), most = Math.max(...Array.from({ length: 40 }, (_, i) => height(last, x0 + ((x1 - x0) * (i + 0.5)) / 40)));
    // (as far as a part of the way down the rear window: not cut off before it, nor along all of it)
    const down = (x1 - r0) / (r1 - r0);
    assert.ok(down > 0.18 && down < 0.4, `${name}: ${down} down the rear window`);
    assert.ok(pillar > 2.2 && pillar < 6.5, `${name}: a pillar of ${pillar}`);
    // (its height falls all the way to a short end, which is no sliver)
    const tall = [0.5, 0.65, 0.8, 0.9].map((f) => height(last, x0 + (x1 - x0) * f) / most);
    assert.ok(tall.every((t, i) => !i || t < tall[i - 1]!) && tall[3]! < 0.6 && tall[3]! * most > 1.5, `${name}: ${tall} of ${most}`);
    assert.ok(corners === 4 || corners === 5, `${name}: ${corners} corners`);
    assert.ok(!crosses(last), name);
  }
});

test('Suggested windows: on a steep back the last side window leans along the rear window, a pillar before it', { skip }, async () => {
  const { last, rear, pillar, corners } = await suggested(smooth(HATCH));
  assert.ok(pillar > 5.5 && pillar < 9, `a pillar of ${pillar}`);
  // (its rear edge as slanted as the rear window's side, in the heights where both are straight)
  const [z0, z1] = range(last, 2), [a, b] = [z0 + 0.3 * (z1 - z0), z0 + 0.7 * (z1 - z0)], side = rear.filter((p) => p[1] < -15), lean = (l: P3[]) => (reach(l, a) - reach(l, b)) / (b - a);
  const [p, q] = [side.reduce((m, v) => (v[2] < m[2] ? v : m)), side.reduce((m, v) => (v[2] > m[2] ? v : m))], along = (p[0] - q[0]) / (q[2] - p[2]);
  assert.ok(Math.abs(Math.atan(lean(last)) - Math.atan(along)) < 0.2, `${lean(last)} beside ${along}`);
  assert.ok(corners <= 5 && !crosses(last), `${corners} corners`);
});

test('Suggested windows: the last side window keeps a piece of level top, as high as the window before it', { skip }, async () => {
  // (three windows a side; at these slopes the rear edge would cut the small last one down to a triangle, its top lower than its neighbour's)
  for (const slope of [40, 43, 46]) {
    const run = 13 / Math.tan((slope * Math.PI) / 180), z = 38;
    const { left, last, corners, pillar } = await suggested(smooth([[[0, 16], [4, 19], [32, 23], [50, z - 1], [58, z], [114 - run, z - 0.3], [114, 25], [128, 22]], [[0, 16], [30, 22.5], [128, 23]]]));
    assert.equal(left.length, 3, `${slope}`);
    const [x0] = range(last, 0), [foot, top] = range(last, 2), next = range(left[1]!.loop, 2)[1];
    assert.ok(next - top < 0.6, `${slope}: ${next - top} lower than the window before it`);
    assert.ok(corners === 4 && pillar > 5.5 && !crosses(last), `${slope}: ${corners} corners, a pillar of ${pillar}`);
    // (3 mm behind its front edge the top is still up there)
    assert.ok(height(last, x0 + 3.2) > 0.85 * (top - foot), `${slope}: ${height(last, x0 + 3.2)} high`);
  }
});

test('Suggested windows: the pillar the user asks for counts at the rear too, and the car may stand the other way round', { skip }, async () => {
  for (const shape of [FAST, HATCH, SEDAN]) {
    const body = smooth(shape), ends: number[] = [];
    for (const guessPillar of [0.5, 2.2, 6]) {
      const r = await suggested(body, { guessPillar });
      assert.ok(r.pillar > guessPillar - 0.05 && !crosses(r.last), `${guessPillar}: ${r.pillar}`);
      ends.push(range(r.last, 0)[1]);
    }
    // (on a steep back the pillar is wider than 6 by itself: asking for 6 changes little there)
    assert.ok(ends[0]! >= ends[1]! - 0.3, `a slim pillar, no shorter window: ${ends}`);
    if (shape !== HATCH) assert.ok(ends[1]! > ends[2]! + 1, `a wider pillar, a shorter window: ${ends}`);
    const [a, b] = [await suggested(body), await suggested(smooth(shape, true))];
    for (const [k, l] of a.all.entries()) for (const e of [0, 1] as const) assert.ok(Math.abs(range(l.loop, 0)[e] - (128 - range(b.all[k]!.loop, 0)[1 - e]!)) < 0.35, l.id);
  }
});

test('Suggested windows: the other windows do not depend on how the last one ends', { skip }, async () => {
  // (x from and to, z from and to: as they were before the last window got its own end)
  const was: [[Line, Line], Record<string, number[]>][] = [
    [FAST, { 'guess-screen': [37.18, 53.63, 23.81, 35.11], 'guess-rear': [85.32, 105.83, 26.5, 34.39], 'guess-side1-': [44.51, 70.79, 24.51, 33.6] }],
    [HATCH, { 'guess-screen': [31.2, 50.12, 24.4, 38.7], 'guess-rear': [111.47, 121.29, 27.3, 38.13], 'guess-side1-': [38.77, 66.83, 25.31, 36.93], 'guess-side2-': [68.28, 93.76, 25.31, 37.09] }],
    [SEDAN, { 'guess-screen': [34.79, 50.23, 23.65, 35.18], 'guess-rear': [87.49, 100.45, 26.18, 34.55], 'guess-side1-': [42.14, 69.15, 24.47, 34.04] }],
  ];
  for (const [shape, boxes] of was) {
    const { all } = await suggested(smooth(shape));
    for (const [id, box] of Object.entries(boxes)) {
      const l = all.find((g) => g.id === id)!.loop, now = [...range(l, 0), ...range(l, 2)];
      assert.ok(now.every((v, i) => Math.abs(v - box[i]!) < 0.05), `${id}: ${now} was ${box}`);
    }
  }
});
