'use strict';
// Stop for one job (engine/src/stopjob.h, engine-native/link.ts): the job says at once that it was stopped,
// the engine keeps running with the body in it, and what is asked next comes out as if nothing was stopped.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient, FrameReader, encodeFrame }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { asJob, attachEnginePort, engineFor, nativeEngine, stopJob }: typeof import('../src/engine-native/link.ts') = require('../src/engine-native/link.ts');
const { built }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
type Mesh = import('../src/geometry/types.ts').Mesh;
type Header = import('../src/engine-native/client.ts').Header;

/** An engine program with its client; of: the same for one job, as link.ts asks. */
function start() {
  const c = new EngineClient({ send: (b) => p.send(b) }), p = new EngineProcess({ onData: (chunk) => c.receive(chunk), onExit: (why) => c.closed(why) });
  return {
    client: c,
    pid: p.pid,
    ask: (job: number, name: string, mesh: Mesh, params: object) => c.request('query', { name, params, job }, [mesh.positions, mesh.indices]),
    cancel: (job: number) => p.send(encodeFrame({ op: 'cancel', job })),
    async end() {
      await c.quit();
      p.stop();
    },
  };
}

/** A hollow box, open underneath, walls of 1 mm: enough for the glass to look at. */
function shell(): Mesh {
  const positions: number[] = [], indices: number[] = [];
  const box = (a: number[], b: number[], out: boolean) => {
    const v = positions.length / 3;
    for (let i = 0; i < 8; i++) positions.push(i & 1 ? b[0]! : a[0]!, i & 2 ? b[1]! : a[1]!, i & 4 ? b[2]! : a[2]!);
    // (the faces but for the lowest one)
    for (const [p, q, r] of [[4, 5, 6], [5, 7, 6], [0, 1, 4], [1, 5, 4], [2, 6, 3], [3, 6, 7], [0, 4, 2], [2, 4, 6], [1, 3, 5], [3, 7, 5]] as const) indices.push(...(out ? [v + p, v + q, v + r] : [v + p, v + r, v + q]));
  };
  box([-60, -24, 0], [60, 24, 30], true);
  box([-59, -23, 0], [59, 23, 29], false);
  for (const [a, b] of [[0, 1], [1, 3], [3, 2], [2, 0]] as const) indices.push(a, a + 8, b, b, a + 8, b + 8);
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}
const windows = Array.from({ length: 8 }, (_, i) => {
  const x = -52 + 13 * i;
  return { key: `w${i}:L`, id: `w${i}`, role: 'side', name: `Window ${i}`, label: `L${i}`, kind: 'inside', pair: null, points: [[x, -24, 12], [x + 11, -24, 12], [x + 11, -24, 24], [x, -24, 24]], normal: [0, -1, 0] };
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('the engine stops one job and goes on with the next; the answer after it is the usual one', { skip: !built && 'the engine is not built' }, async (t) => {
  const e = start(), other = start(), mesh = shell(), params = { wall: 1, windows, lamps: [] };
  try {
    if (!(await e.client.request('hello')).header.cancel) return t.skip('this engine is from before Stop: npm run engine');
    const usual = (await other.ask(1, 'glasscar', mesh, params)).header.value as { ms: { all: number } };
    // Stopped at several moments: early, half way and late. (One that was done sooner tells how long it takes now: on a full computer that differs a lot.)
    let stopped = 0, all = usual.ms.all;
    for (const [i, part] of [0.1, 0.35, 0.6, 0.8, 0.1, 0.2, 0.3].entries()) {
      if (i > 3 && stopped >= 2) break;
      const began = performance.now(), job = 10 + i, run = e.ask(job, 'glasscar', mesh, { ...params, wall: 1 + i / 100 }).then(() => ((all = Math.min(all, performance.now() - began)), 'whole'), (x: Error) => x.message);
      await wait(all * part);
      const from = performance.now();
      e.cancel(job);
      const said = await run;
      assert.ok(performance.now() - from < Math.max(1000, usual.ms.all), 'it answers within a second');
      if (said !== 'whole') assert.equal(said, 'Stopped.'), stopped++;
    }
    assert.ok(stopped >= 2, `stopped ${stopped} times`);
    // One that still waits is stopped as well; the job in front of it and the one behind it are not.
    const first = e.ask(20, 'glasscurve', mesh, { windows }), second = e.ask(21, 'glasscurve', mesh, { windows }).then(() => 'whole', (x: Error) => x.message), third = e.ask(22, 'glasscurve', mesh, { windows });
    e.cancel(21);
    e.cancel(99); // (nobody's: nothing happens)
    assert.ok((await first).header.value);
    const said = await second;
    assert.ok((await third).header.value);
    if (said !== 'whole') assert.equal(said, 'Stopped.');
    // It answers at once: the job in front of it is still at work then.
    const order: string[] = [], long = e.ask(27, 'glasscar', mesh, { ...params, wall: 1.3 }).then(() => order.push('the one in front'));
    const waits = e.ask(28, 'openings', mesh, {}).then(() => order.push('whole'), (x: Error) => order.push(x.message));
    e.cancel(28);
    await Promise.all([long, waits]);
    assert.deepEqual(order, ['Stopped.', 'the one in front']);
    // Also a question that has no stop points of its own, as long as it waits; and a step.
    const list = (await e.client.request('hello')).header.steps as string[], front = e.ask(23, 'glasscar', mesh, { ...params, wall: 1.2 });
    const words = (p: Promise<unknown>) => p.then(() => 'whole', (x: Error) => x.message);
    const behind = [words(e.ask(24, 'openings', mesh, {})), words(e.client.request('step', { type: list[0], params: {}, job: 25 }, [mesh.positions, mesh.indices])), words(e.ask(26, 'openings', mesh, {}))];
    e.cancel(24);
    e.cancel(25);
    assert.ok((await front).header.value);
    assert.deepEqual(await Promise.all(behind), ['Stopped.', 'Stopped.', 'whole']);
    // A cancel that comes too late does not hang on to the number.
    assert.ok((await e.ask(21, 'glasscurve', mesh, { windows })).header.value);
    const again = (await e.ask(30, 'glasscar', mesh, params)).header.value as object, slim = (v: object) => JSON.stringify(v, (k, x) => (k === 'ms' || k === 'reused' ? undefined : x));
    assert.equal(slim(again), slim(usual));
  } finally {
    await e.end();
    await other.end();
  }
});

test('stopJob answers at once, stops only its own job, and what comes later in that job is not asked', async () => {
  const { port1, port2 } = new MessageChannel(), asked: Header[] = [], reader = new FrameReader(), answer = (id: unknown, more: Header = { value: 1 }) => port2.postMessage(encodeFrame({ id, ...more }));
  port2.onmessage = ({ data }: MessageEvent<Uint8Array>) =>
    reader.push(data, ({ header }) => {
      // (The body is sent first, and only once.)
      if (header.op === 'keep') return answer(header.id, { body: 1 });
      asked.push(header);
      if (header.op === 'hello') answer(header.id, { steps: [], queries: ['long', 'next'] });
    });
  attachEnginePort(port1 as unknown as MessagePort);
  const mesh = { positions: new Float32Array(9), indices: new Uint32Array(3) }, seen = async (n: number) => { for (let i = 0; i < 200 && asked.length < n; i++) await wait(5); };
  try {
    let went = false, later: unknown = null;
    const one = asJob(7, async () => {
      const engine = nativeEngine()!;
      try {
        await engine.query('long', mesh);
      } catch (e) {
        // (Nobody may keep it as a fault of the step.)
        assert.equal((e as { gone?: boolean }).gone, true);
      }
      went = true;
      await engine.query('next', mesh).catch((e: Error) => (later = e.message));
    });
    const two = asJob(8, async () => (await (await engineFor('long'))!.query('long', mesh)).value);
    await seen(3);
    const ids = asked.filter((h) => h.name === 'long');
    assert.deepEqual(ids.map((h) => h.job), [7, 8]);
    stopJob(7);
    await assert.rejects(one, /^StoppedError: Stopped\.$|Stopped\./);
    await seen(4);
    assert.deepEqual({ op: asked[3]!.op, job: asked[3]!.job, id: asked[3]!.id }, { op: 'cancel', job: 7, id: undefined });
    // The engine says it stopped; the job that was behind it gets its answer.
    answer(ids[0]!.id, { error: 'Stopped.', stopped: true });
    answer(ids[1]!.id, { value: 'two' });
    assert.equal(await two, 'two');
    await wait(20);
    assert.deepEqual([went, later], [true, 'Stopped.']);
    assert.ok(!asked.some((h) => h.name === 'next'));
    // Over, or never there: nothing is sent.
    stopJob(8);
    stopJob(99);
    // Outside a job the engine is asked without a number.
    const plain = nativeEngine()!.query('long', mesh);
    await seen(5);
    assert.equal('job' in asked[4]!, false);
    answer(asked[4]!.id);
    await plain;
  } finally {
    port1.close();
    port2.close();
  }
});
