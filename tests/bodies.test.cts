'use strict';
// The bodies the engine keeps (engine/src/bodies.h): sent once and named after that, also many at a time and with
// little room; small questions that do not wait for long ones; Stop, for any step; and the worker of the page
// (geometry/engine.worker.ts) on top of all that, asked as the page asks it. On made-up bodies.
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { replayNative }: typeof import('../src/engine-native/replay.ts') = require('../src/engine-native/replay.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { built }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { box, hollowBox }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type Step = import('../src/project.ts').Step;
type WorkerArgs = import('../src/geometry/engine-messages.ts').WorkerArgs;
const skip = !built && 'engine not built';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const words = (p: Promise<unknown>) => p.then(() => 'done', (e: Error) => e.message);

/** An engine of its own; sent: how many bytes went to it. */
function start() {
  const e = { sent: 0, client: new EngineClient({ send: (b) => ((e.sent += b.byteLength), p.send(b)) }), closed: '' };
  const p = new EngineProcess({ onData: (chunk) => e.client.receive(chunk), onExit: (why) => ((e.closed = why), e.client.closed(why)) });
  ends.push(() => p.stop());
  return e;
}
const ends: (() => void)[] = [];
after(() => ends.forEach((end) => end()));

const moved = (m: Mesh, x: number): Mesh => ({ positions: m.positions.map((v, i) => (i % 3 ? v : v + x)), indices: m.indices.slice() });
const joined = (...l: Mesh[]): Mesh => {
  const P: number[] = [], I: number[] = [];
  for (const m of l) { const n = P.length / 3; for (const v of m.positions) P.push(v); for (const v of m.indices) I.push(v + n); }
  return { positions: Float32Array.from(P), indices: Uint32Array.from(I) };
};
const step = (id: string, type: string, params: object): Step => ({ id, type, enabled: true, params }) as unknown as Step;

test('a body is sent once, and what a step made not at all', { skip }, async () => {
  const e = start(), m = box(100, 40, 30, 40), size = m.positions.byteLength + m.indices.byteLength;
  await e.client.query('openings', m);
  assert.ok(e.sent > size && e.sent < size + 1000, `${e.sent} bytes for a mesh of ${size}`);
  e.sent = 0;
  for (let i = 0; i < 3; i++) await e.client.query('check', m);
  const made = await e.client.step('scale', { factor: 1.5 }, [], m);
  await e.client.query('openings', made);
  await e.client.step('scale', { factor: 2 }, [], made);
  assert.ok(e.sent < 1500, `${e.sent} bytes for six more questions`);
  // The same mesh in other arrays is the same body: sent, but not kept twice.
  const { bodies } = await e.client.stats();
  await e.client.query('openings', moved(m, 0));
  assert.equal((await e.client.stats()).bodies, bodies);
});

test('the figures that come with a body are the ones Anvil has always shown', { skip }, async () => {
  const e = start(), b = box(20, 12, 8, 3), open = { positions: b.positions, indices: b.indices.slice(0, -9) };
  // Three triangles on one edge, one turned round, one with a corner named twice, and an odd loose one.
  const odd = joined(b, moved(b, 30)), n = odd.positions.length / 3;
  const faulty: Mesh = { positions: Float32Array.from([...odd.positions, 5, 5, 40]), indices: Uint32Array.from([...odd.indices, odd.indices[0]!, odd.indices[1]!, n, odd.indices[4]!, odd.indices[3]!, odd.indices[5]!, 3, 3, 9]) };
  const nothing: Mesh = { positions: new Float32Array(0), indices: new Uint32Array(0) };
  for (const [name, m] of Object.entries({ box: b, two: joined(b, moved(b, 25)), hollow: hollowBox(60, 30, 20, 9, 1, 0), open, faulty, nothing })) {
    const { volume: v, centre, ...rest } = await e.client.about(m), was = meshStats(m), closed = !was.openEdges && !was.faultyEdges;
    assert.deepEqual(rest, was, name);
    assert.equal(v, closed ? volume(m) : undefined, name);
    if (closed && m.indices.length) assert.ok(centre!.every((c, k) => name === 'hollow' || Math.abs(c - (was.bounds.min[k]! + was.bounds.max[k]!) / 2) < 1e-4), `${name}: ${centre}`);
  }
  assert.deepEqual((await e.client.about(joined(b, moved(b, 25)))).parts, 2);
});

test('many bodies are kept, within a limit; one that was let go of is sent again, and a question can name another one', { skip }, async () => {
  const e = start(), parts = Array.from({ length: 30 }, (_, i) => moved(box(10, 8, 6, 12), i * 3)), top = (m: Mesh) => Math.max(...m.positions.filter((_, i) => i % 3 === 0));
  for (const m of parts) await e.client.about(m);
  assert.ok((await e.client.stats()).bodies >= 30);
  e.sent = 0;
  for (const m of parts) assert.ok(Math.abs((await e.client.about(m)).bounds.max[0] - top(m)) < 1e-6);
  assert.ok(e.sent < 30 * 200, `${e.sent} bytes`);
  // Hardly any room: a few stay, and the answers are the same.
  await e.client.request('limit', { bytes: 1000 });
  const few = await e.client.stats();
  assert.ok(few.bodies <= 4 && few.bodyBytes < 200_000, JSON.stringify(few));
  for (const m of parts) assert.ok(Math.abs((await e.client.about(m)).bounds.max[0] - top(m)) < 1e-6);
  // Two bodies in one question, the first of them long gone.
  const ring = { points: [[20, 0, 30], [30, 0, 30], [40, 0, 30], [40, 8, 30], [40, 16, 30], [30, 16, 30], [20, 16, 30], [20, 8, 30]], rounds: [1, 0, 1, 0, 1, 0, 1, 0], normal: [0, 0, 1] };
  const from = box(100, 40, 30, 10), to: Mesh = { positions: from.positions.map((v) => v * 1.5), indices: from.indices };
  await e.client.about(from);
  for (const m of parts.slice(0, 6)) await e.client.about(m);
  const r = (await e.client.query('carry', to, { outlines: [ring], spots: [] }, { others: { from } })).value as { outlines: { points: number[][]; how: string }[] };
  assert.equal(r.outlines[0]!.how, 'moved');
  r.outlines[0]!.points.forEach((p, i) => p.forEach((v, k) => assert.ok(Math.abs(v - ring.points[i]![k]! * 1.5) < 1e-3)));
  // Another car: all of them go.
  await e.client.forget();
  assert.equal((await e.client.stats()).bodies, 0);
  assert.equal((await e.client.about(from)).parts, 1);
});

/** A step that takes a while: a hollow block, made solid. */
const slow = () => hollowBox(120, 48, 34, 90, 1, 0);
const SLOW: [string, object][] = [['solid', {}], ['floor', { mode: 'squish', at: 3 }]];

test('a small question does not wait for a long one', { skip }, async () => {
  const e = start(), big = slow(), small = box(40, 20, 10, 6), order: string[] = [];
  await Promise.all([e.client.about(big), e.client.about(small)]);
  const long = e.client.step('solid', {}, [], big).then(() => order.push('long'), () => order.push('long'));
  await wait(60);
  for (let i = 0; i < 3; i++) {
    const r = (await e.client.query('lay', small, { off: [[[20, 10, 10.5]]] })).value as { off: number[] };
    assert.ok(Math.abs(r.off[0]! - 0.5) < 1e-6);
    order.push('small');
  }
  await long;
  assert.deepEqual(order, ['small', 'small', 'small', 'long']);
});

test('of live questions with one name only the newest is answered', { skip }, async () => {
  const e = start(), big = slow(), m = box(40, 20, 10, 6), other = box(30, 20, 10, 40);
  await Promise.all([e.client.about(big), e.client.about(m)]);
  const long = e.client.step('solid', {}, [], big);
  const ask = (at: number, of = m) => e.client.query('slicebest', of, { axisIndex: 0, at }, { live: 'cut' }).then(() => 'answered', (x: { newer?: boolean; message: string }) => (x.newer ? 'newer' : x.message));
  // (The third is about a body that has to be sent first: it must not come in behind the last.)
  const asked = [ask(1), ask(2), ask(3, other), ask(4)], plain = e.client.query('slicebest', m, { axisIndex: 0 });
  const early = await Promise.race([Promise.all(asked.slice(0, 3)), long.then(() => 'the long one was over first')]);
  assert.deepEqual(early, ['newer', 'newer', 'newer']);
  assert.equal(await asked[3], 'answered');
  assert.ok((await plain).value);
  await long;
  // One name does not touch another.
  assert.deepEqual(await Promise.all([ask(5), words(e.client.query('slicebest', m, { axisIndex: 1 }, { live: 'other' }))]), ['answered', 'done']);
});

for (const [type, params] of SLOW)
  test(`Stop ends a step (${type}) in the engine; the engine, its bodies and the next answer are as before`, { skip }, async () => {
    const e = start(), m = slow(), run = () => e.client.step(type, params, [], m).then((r) => r, (x: Error & { stopped?: boolean }) => x), t0 = performance.now();
    await e.client.about(m);
    const whole = await run(), all = performance.now() - t0;
    assert.ok(!(whole instanceof Error), String(whole));
    const own = Object.create(e.client) as typeof e.client, bare = e.client.request.bind(e.client);
    let ended = 0;
    // (At its start, and on its way; how long it takes differs with how busy the computer is.)
    for (const [i, at] of [30, all * 0.15, all * 0.4].entries()) {
      own.request = (op, args = {}, buffers = []) => bare(op, op === 'step' ? { ...args, job: 50 + i } : args, buffers);
      const job = own.step(type, params, [], m).then(() => 'done', (x: Error) => x.message);
      await wait(at);
      bare('cancel', { job: 50 + i }).catch(() => {});
      const said = await job;
      if (said !== 'done') assert.equal(said, 'Stopped.'), ended++;
    }
    assert.ok(ended >= 1, `stopped ${ended} of 3 (${Math.round(all)} ms)`);
    assert.equal(e.closed, '');
    e.sent = 0;
    const again = await run();
    assert.ok(!(again instanceof Error));
    assert.ok(e.sent < 1000, 'the body was still there');
    assert.deepEqual(Buffer.from(again.positions.buffer), Buffer.from(whole.positions.buffer));
    assert.deepEqual(Buffer.from(again.indices.buffer), Buffer.from(whole.indices.buffer));
  });

test('a build that is stopped keeps the steps that were done, and says nothing of the others', { skip }, async () => {
  const e = start(), m = slow(), cache = new Map(), steps = [step('a', 'scale', { factor: 1.1 }), step('b', 'solid', {}), step('c', 'scale', { factor: 2 })], asked: string[] = [];
  const own = Object.create(e.client) as typeof e.client, bare = e.client.request.bind(e.client);
  own.request = (op, args = {}, buffers = []) => (op === 'step' && asked.push(String(args.type)), bare(op, op === 'step' ? { ...args, job: 7 } : args, buffers));
  const { steps: has } = await e.client.hello();
  const run = words(replayNative(m, steps, cache, {}, own, new Set(has)));
  while (asked.length < 2) await wait(2);
  bare('cancel', { job: 7 }).catch(() => {});
  assert.equal(await run, 'Stopped.');
  assert.deepEqual(asked, ['scale', 'solid']);
  assert.equal(cache.size, 1);
  // Built again: the first step is not done twice. (The last one is, for the body as it was opened.)
  asked.length = 0;
  own.request = (op, args = {}, buffers = []) => (op === 'step' && asked.push(String(args.type)), bare(op, args, buffers));
  const r = await replayNative(m, steps, cache, {}, own, new Set(has));
  assert.deepEqual([asked, r.results.map((x) => x.state)], [['solid', 'scale', 'scale'], ['ok', 'ok', 'ok']]);
});

/** The page's worker, with an engine of its own at the other end of its line. first: what is asked before that line is there. */
async function worker(first: (ask: Ask) => void = () => {}) {
  type Said = { id?: number; value?: unknown; error?: string; late?: { op: string; name: string; job: number } | null; engineClosed?: string };
  const g = globalThis as unknown as { onmessage: ((e: { data: unknown }) => void) | null; postMessage: (m: Said) => void };
  const waiting = new Map<number, (m: Said) => void>(), w = { sent: 0, late: [] as (string | null)[], closed: '', break: '' };
  g.onmessage = null;
  g.postMessage = (m) => {
    if ('late' in m) w.late.push(m.late?.name ?? null);
    else if ('engineClosed' in m) w.closed = m.engineClosed!;
    else if (m.id !== undefined && ('value' in m || m.error !== undefined)) waiting.get(m.id)?.(m), waiting.delete(m.id);
  };
  require('../src/geometry/engine.worker.ts');
  const { port1, port2 } = new MessageChannel();
  const p = new EngineProcess({ onData: (chunk) => port2.postMessage(chunk.slice()), onExit: (why) => port2.postMessage({ closed: why }) });
  port2.onmessage = ({ data }: MessageEvent<Uint8Array>) => {
    w.sent += data.byteLength;
    // (A fault made on purpose: the question's name is changed on its way.)
    if (w.break) data = Buffer.from(Buffer.from(data).toString('latin1').replace(`"name":"${w.break}"`, `"name":"${w.break.slice(1)}!"`), 'latin1');
    p.send(data);
  };
  ends.push(() => (p.stop(), port1.close(), port2.close()));
  let id = 0;
  const ask: Ask = (method, args) => {
    const own = ++id, said = new Promise<any>((yes, no) => waiting.set(own, (m) => (m.error !== undefined ? no(Error(m.error)) : yes(m.value))));
    g.onmessage!({ data: { id: own, method, args } });
    return Object.assign(said, { stop: () => g.onmessage!({ data: { stop: own } }) });
  };
  first(ask);
  g.onmessage!({ data: { enginePort: port1 } });
  return { ...w, w, ask };
}
type Ask = <M extends keyof WorkerArgs>(method: M, args?: WorkerArgs[M]) => Promise<any> & { stop: () => void };
function stl(m: Mesh): ArrayBuffer {
  const F = m.indices.length / 3, b = new ArrayBuffer(84 + 50 * F), v = new DataView(b);
  v.setUint32(80, F, true);
  for (let f = 0; f < F; f++) for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) v.setFloat32(84 + 50 * f + 12 + 12 * k + 4 * c, m.positions[m.indices[f * 3 + k]! * 3 + c]!, true);
  return b;
}

test('the worker: no mesh for a second question, a stopped build leaves the car, and faults are told in the engine\'s words', { skip }, async () => {
  // (Stopped before the engine is there: that job is never begun, so nothing is said of its file.)
  let early = '', begun: Promise<unknown> | null = null;
  const p = await worker((ask) => {
    const job = ask('load', { bytes: new ArrayBuffer(8), known: true });
    begun = words(job).then((x) => (early = x));
    job.stop();
  }), m = slow();
  await begun;
  assert.equal(early, 'Stopped.');
  await p.ask('load', { bytes: stl(m), known: true });
  const steps = [step('a', 'scale', { factor: 1.1 })];
  const one = await p.ask('build', { steps });
  assert.equal(one.stats.openEdges, 0);
  assert.equal(one.stats.volume, volume(one));
  assert.ok(one.stats.centre.every(Number.isFinite));
  assert.equal(one.twins.length, one.indices.length);
  p.w.sent = 0;
  await p.ask('check');
  await p.ask('openings');
  await p.ask('symmetry');
  await p.ask('skins');
  await p.ask('thickness');
  // (A preview starts from the steps that are built.)
  const seen = await p.ask('previewSteps', { steps: [...steps, step('s', 'scale', { factor: 2 })] });
  assert.ok(Math.abs(seen.stats.bounds.size[0] - 2 * one.stats.bounds.size[0]) < 1e-3);
  assert.ok(p.w.sent < 5000, `${p.w.sent} bytes`);

  // Stop comes when the build is done here, but not shown yet: the car is the one of before all the same.
  const done = p.ask('build', { steps: [step('a', 'scale', { factor: 1.7 })] });
  await done;
  done.stop();
  assert.equal(Buffer.compare(Buffer.from((await p.ask('solidMesh')).positions.buffer), Buffer.from(one.positions.buffer)), 0);

  // Stop, in the middle of a build: the car is the one of before, for every question, and the engine is the same.
  const longer = [...steps, step('b', 'solid', {}), step('c', 'scale', { factor: 3 })], build = p.ask('build', { steps: longer });
  await wait(150);
  const from = performance.now();
  build.stop();
  assert.equal(await words(build), 'Stopped.');
  assert.ok(performance.now() - from < 500, 'it answers at once');
  const wall = await p.ask('thickness');
  assert.equal(wall.length, one.positions.length / 3);
  assert.equal(p.w.closed, '');
  p.w.sent = 0;
  const back = await p.ask('build', { steps });
  assert.deepEqual(back.stats, one.stats);
  assert.ok(p.w.sent < 1000, 'nothing was built or sent again');

  // A fault in the engine is shown as it is: there is no second way to hide it.
  await p.ask('build', { steps: [step('a', 'scale', { factor: 1.2 })] });
  for (const [method, name] of [['check', 'check'], ['openings', 'openings'], ['thickness', 'walls'], ['skins', 'skins'], ['symmetry', 'symmetry']] as const) {
    p.w.break = name;
    await assert.rejects(p.ask(method), new RegExp(`The engine has no query ${name.slice(1)}!`), method);
    p.w.break = '';
  }
  assert.equal((await p.ask('check')).kind, 'shell');

  // After Make room the wheel arches are still found on the body before it, and what came loose is told.
  // A hollow car, 1.2 thick, with four closed wheel wells; the model's own axle ends stick out of their inner walls. The
  // chassis goes through those walls, so the axle ends hang on to nothing after it.
  const c = start().client, block = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1];
  const hulls = (l: number[][]) => c.hulls(Float64Array.from(l.flat()), Uint32Array.from(l.map((_, i) => i * 8)));
  const at = (half: number, y0: number, y1: number, z0: number, z1: number) => [20, 80].flatMap((x) => [block(x - half, y0, z0, x + half, y1, z1), block(x - half, -y1, z0, x + half, -y0, z1)]);
  const hollow = await c.subtract(await c.union(await hulls([block(1.2, -18.8, -1, 98.8, 18.8, 28.8)])), await hulls(at(9.2, 10.8, 21, -2, 15.2)));
  const g = await c.mesh(await c.union([await c.subtract(await c.union(await hulls([block(0, -20, 0, 100, 20, 30)])), [hollow, ...(await hulls(at(8, 12, 21, -1, 14)))]), ...(await hulls(at(1.5, 11.5, 18, 4, 7)))]));
  const tyres = [20, 80].flatMap((x) => [-16, 16].map((y) => ({ key: `${x}/${y}`, pair: x < 50 ? 'front' : 'rear', x, y, z: 5.5, r: 6, half: 3 })));
  await p.ask('load', { bytes: stl({ positions: Float32Array.from(g.positions), indices: g.triangles }), known: true });
  await p.ask('build', { steps: [] });
  const found = await p.ask('arches');
  assert.deepEqual(found.arches.map((a: { x: number; axle?: boolean }) => [Math.round(a.x), a.axle]), [[20, true], [80, true]]);
  const r = await p.ask('build', { steps: [step('r', 'makeroom', { gap: 0.5, tyres, guide: { x: -20, y: 0, r: 2, top: 1 }, deck: { x0: 5, x1: 95, half: 14, top: 8 }, minWall: 0.6 })] });
  assert.ok(r.results[0].info.removed > 100);
  assert.match(r.results[0].info.warnings.join(), /4 pieces of the body hang loose now/);
  assert.deepEqual(await p.ask('arches'), found);
});

test('a stopped job whose tool has no place to stop at is told of, and what is asked next waits for it', { skip }, async () => {
  const { asJob, attachEnginePort, nativeEngine, stopJob, whenEngineLate }: typeof import('../src/engine-native/link.ts') = require('../src/engine-native/link.ts');
  const { FrameReader, encodeFrame }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
  const { port1, port2 } = new MessageChannel(), reader = new FrameReader(), told: (string | null)[] = [];
  let open: unknown = null;
  port2.onmessage = ({ data }: MessageEvent<Uint8Array>) =>
    reader.push(data, ({ header }) => {
      if (header.op === 'hello') port2.postMessage(encodeFrame({ id: header.id, steps: ['long'], queries: [] }));
      if (header.op === 'keep') port2.postMessage(encodeFrame({ id: header.id, body: 1 }));
      if (header.op === 'step') open = header.id;
    });
  attachEnginePort(port1 as unknown as MessagePort);
  whenEngineLate((what) => told.push(what && `${what.op} ${what.name} ${what.job}`));
  try {
    const job = asJob(4, async () => nativeEngine()!.step('long', {}, [], box(1, 1, 1, 1)));
    while (open === null) await wait(5);
    stopJob(4);
    await assert.rejects(job, /Stopped/);
    assert.deepEqual(told, []);
    await wait(2400);
    assert.deepEqual(told, ['step long 4']);
    port2.postMessage(encodeFrame({ id: open, info: null, body: 2 }, [new Float32Array(9), new Uint32Array(3)]));
    await wait(100);
    assert.deepEqual(told, ['step long 4', null]);
  } finally {
    port1.close();
    port2.close();
  }
});
