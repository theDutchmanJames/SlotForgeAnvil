'use strict';
// The Hollows in the engine: the inside rounded by exactly the ball asked for and in little more time than without,
// an old shell without a groove along its opening, and every Hollow ended by Stop with the engine going on.
const { test, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient, encodeFrame }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { box, hollowBox, carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
type Mesh = import('../src/geometry/types.ts').Mesh;

let client!: InstanceType<typeof EngineClient>;
const program = built ? new EngineProcess({ onData: (chunk) => client.receive(chunk), onExit: (why) => client.closed(why) }) : null;
client = new EngineClient({ send: (b) => program!.send(b) });
after(async () => {
  if (!program) return;
  await client.quit();
  program.stop();
});
const skip = !built && 'the engine is not built';
const hollow = (mesh: Mesh, params: object, job?: number) => client.request('step', { type: 'hollow', params, tape: [], ...(job ? { job } : {}) }, [mesh.positions, mesh.indices]);
const bodyOf = (r: Awaited<ReturnType<typeof hollow>>): Mesh => ({ positions: new Float32Array(r.buffers[0]!), indices: new Uint32Array(r.buffers[1]!) });

test('Smoothed inside: the corners of the hollow are the ball asked for, the flat wall and the outside stay as they are', { skip }, async () => {
  // 40 x 24 x 14 from the corner, solid; a wall of 1 and a ball of half of it.
  const solid = box(40, 24, 14, 4), r = 0.5, wall = 1;
  // (Classic's own hollow is made on a grid a third coarser, in fewer triangles)
  for (const { near, ...params } of [{ method: 'field', smooth: r, near: 0.03 }, { method: 'classic', smooth: 1, near: 0.11 }]) {
    const m = bodyOf(await hollow(solid, { wall, detail: params.method === 'classic' ? 'normal' : wall / 8, ...params }));
    assert.equal(meshStats(m).openEdges, 0);
    const lo = [wall + r, wall + r], hi = [40 - wall - r, 24 - wall - r, 14 - wall - r];
    let worst = 0, corners = 0, flat = 0;
    for (let i = 0; i < m.positions.length; i += 3) {
      const p = [m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!];
      const deep = Math.min(p[0]!, 40 - p[0]!, p[1]!, 24 - p[1]!, 14 - p[2]!);
      if (deep < 0.5 || p[2]! < 2) continue;
      // (what the ball's middle can reach is a box; the hollow is everything within r of it)
      const off = [0, 1, 2].map((k) => (k < 2 && p[k]! < lo[k]! ? lo[k]! - p[k]! : p[k]! > hi[k]! ? p[k]! - hi[k]! : 0)), away = Math.hypot(...off) - r;
      if (off.filter((x) => x > 0).length > 1) corners++, (worst = Math.max(worst, Math.abs(away)));
      else flat = Math.max(flat, Math.abs(away));
    }
    assert.ok(corners > 100, 'the corners are there');
    assert.ok(worst < near, `${params.method}: the corners lie ${worst.toFixed(3)} mm from the ball's`);
    assert.ok(flat < 0.6 * near, `${params.method}: the flat wall is ${flat.toFixed(3)} mm off`);
    const b = meshStats(m).bounds;
    assert.deepEqual([...b.min, ...b.max].map((x) => Math.round(x * 100) / 100 + 0), [0, 0, 0, 40, 24, 14]);
  }
});

test('Smoothed inside at Fine takes about as long as without it', { skip }, async () => {
  const old = hollowBox(20, 12, 8, 4, 1, 0.5), took = [0, 0];
  for (const turn of [0, 1])
    for (const [i, smooth] of [0, 1].entries()) {
      const from = performance.now();
      await hollow(old, { method: 'classic', wall: 1, detail: 'fine', smooth });
      took[i] = turn ? Math.min(took[i]!, performance.now() - from) : performance.now() - from;
    }
  assert.ok(took[1]! < 6 * took[0]!, `with ${took[1]!.toFixed(0)} ms, without ${took[0]!.toFixed(0)} ms`);
});

// (as the test above: no seconds, but against the Wrap wall of the same body, which has as much to round)
test('Smoother inside a part just too thin for the ball: no long search for a place it does not have', { skip, timeout: 600000 }, async () => {
  const plate = box(24, 16, 3.95, 6), took = [Infinity, Infinity];
  for (let turn = 0; turn < 2; turn++)
    for (const [i, params] of [{ method: 'field', smooth: 1, detail: 1 / 6 }, { method: 'classic', smooth: 2 }].entries()) {
      const from = performance.now(), m = bodyOf(await hollow(plate, { wall: 1, ...params }));
      took[i] = Math.min(took[i]!, performance.now() - from);
      assert.equal(meshStats(m).openEdges, 0);
    }
  assert.ok(took[1]! < 10 * took[0]!, `${took[1]!.toFixed(0)} ms, the Wrap wall ${took[0]!.toFixed(0)} ms`);
});

test('Master: an upright end taken for a window, with no roof beside it, does not end the engine', { skip }, async () => {
  const a = box(60, 26, 16, 8), b = box(10, 26, 3, 3);  // a slab 1 mm in front of the body
  const positions = Float32Array.from([...a.positions, ...b.positions.map((x, i) => x + [61, 0, 8][i % 3]!)]), indices = Uint32Array.from([...a.indices, ...b.indices.map((v) => v + a.positions.length / 3)]);
  const m = bodyOf(await hollow({ positions, indices }, { method: 'master', wall: 1 })), s = meshStats(m);
  assert.equal(s.openEdges, 0);
  assert.deepEqual([...s.bounds.min, ...s.bounds.max].map((x) => Math.round(x)), [0, 0, 0, 60, 26, 16]);
  const cast = rayCaster(m.positions, m.indices);
  assert.ok(Math.abs(cast([30.3, 13.2, -5], [0, 0, 1]) - 20) < 0.2, 'open underneath, 1 mm of roof');
});

test('An old shell: the wall is whole right up to the opening', { skip }, async () => {
  const old = hollowBox(60, 30, 20, 10, 1, 0.5);
  for (const params of [{ method: 'classic', smooth: 1 }, { method: 'field' }]) {
    const m = bodyOf(await hollow(old, { wall: 1, ...params })), cast = rayCaster(m.positions, m.indices);
    for (const x of [11.3, 29.1, 47.7])
      for (let z = 1.2; z < 6; z += 0.2) {
        const near = cast([x, -20, z], [0, 1, 0]), thick = cast([x, -20 + near + 1e-3, z], [0, 1, 0]) + 1e-3;
        assert.ok(Math.abs(near - 5) < 0.03, `${params.method}: the outside at ${z.toFixed(1)}: ${near.toFixed(3)}`);
        assert.ok(thick > 0.92 && thick < 1.08, `${params.method}: ${thick.toFixed(3)} mm of wall ${z.toFixed(1)} mm up`);
      }
  }
});

/** The made-up car of shapes.cts, joined, its faces cut up small: enough work to stop in. */
async function car(): Promise<Mesh> {
  const { add, cut } = carPieces(), hulls = async (list: number[][][]) => {
    const starts: number[] = [];
    let n = 0;
    for (const p of list) starts.push(n), (n += p.length);
    return client.hulls(Float64Array.from(list.flat(2)), Uint32Array.from(starts));
  };
  const m = await client.mesh(await client.subtract(await client.union(await hulls(add)), await hulls([...Object.values(cut.windows), ...cut.wells, cut.floor])));
  return { positions: Float32Array.from(m.positions), indices: m.triangles };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('Stop ends every Hollow, early or late, and the engine goes on', { skip }, async (t) => {
  const mesh = await car(), usual = (await hollow(box(20, 12, 8, 2), { method: 'field', wall: 1 })).buffers[1]!.byteLength;
  const chassis = { frontX: -38, wheelbase: 76, front: { diameter: 18, width: 8, inOut: 20 }, rear: { diameter: 18, width: 8, inOut: 20 } };
  let job = 100;
  for (const [name, params] of Object.entries({
    Classic: { method: 'classic', detail: 'fine', smooth: 1 },
    'Classic, cleaned out': { method: 'classic', detail: 'fine', smooth: 1, clean: true },
    Stepped: { method: 'stepped', detail: 'fine' },
    Clay: { method: 'clay' },
    Shell: { method: 'shell', chassis },
    Scan: { method: 'scan', detail: 0.08 },
    Wrap: { method: 'field', detail: 0.06 },
    Master: { method: 'master' },
  }))
    await t.test(name, async () => {
      for (const ms of [150, 1200]) {
        const run = hollow(mesh, { wall: 1, ...params }, ++job).then(() => 'whole', (x: Error) => x.message);
        await wait(ms);
        const from = performance.now();
        program!.send(encodeFrame({ op: 'cancel', job }));
        assert.equal(await run, 'Stopped.', `${ms} ms in`);
        assert.ok(performance.now() - from < 8000, `it took ${((performance.now() - from) / 1000).toFixed(1)} s to stop`);
      }
      assert.equal((await hollow(box(20, 12, 8, 2), { method: 'field', wall: 1 })).buffers[1]!.byteLength, usual, 'what is asked next comes out as always');
    });
});
