'use strict';
// Anvil 2.0's native engine (engine/): started as its own program, sent
// solids as 64-bit numbers, joined, cut and sent back. Skipped when the engine
// has not been built on this computer (npm run engine).
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient, encodeFrame, decodeFrame, FrameReader }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');

let built = true;
try {
  enginePath();
} catch {
  built = false;
}

/** A box from lo to hi as 64-bit positions and outward triangles. */
function box(lo: number[], hi: number[]) {
  const positions = new Float64Array(24);
  for (let i = 0; i < 8; i++) {
    positions[3 * i] = i & 1 ? hi[0] : lo[0];
    positions[3 * i + 1] = i & 2 ? hi[1] : lo[1];
    positions[3 * i + 2] = i & 4 ? hi[2] : lo[2];
  }
  // prettier-ignore
  const triangles = Uint32Array.from([
    0, 2, 1, 1, 2, 3,  4, 5, 6, 5, 7, 6,  0, 1, 4, 1, 5, 4,
    2, 6, 3, 3, 6, 7,  0, 4, 2, 2, 4, 6,  1, 3, 5, 3, 7, 5,
  ]);
  return { positions, triangles };
}

test('a frame comes back the same, even in small pieces', () => {
  const a = new Float64Array([1.1, -2.2, 1e-13, Math.PI]);
  const b = Uint32Array.from([7, 8, 9]);
  const bytes = encodeFrame({ op: 'x', n: 3 }, [a, b]);
  const whole = decodeFrame(bytes);
  assert.deepEqual(whole.header, { op: 'x', n: 3 });
  assert.deepEqual([...new Float64Array(whole.buffers[0])], [...a]);
  const reader = new FrameReader();
  const got: unknown[] = [];
  const twice = new Uint8Array(bytes.length * 2);
  twice.set(bytes);
  twice.set(bytes, bytes.length);
  for (let i = 0; i < twice.length; i += 5) reader.push(twice.subarray(i, i + 5), f => got.push([...new Uint32Array(f.buffers[1])]));
  assert.deepEqual(got, [[7, 8, 9], [7, 8, 9]]);
});

let engine: InstanceType<typeof EngineProcess> | undefined;
let client: InstanceType<typeof EngineClient>;

before(() => {
  if (!built) return;
  engine = new EngineProcess({ onData: chunk => client.receive(chunk), onExit: why => client.closed(why) });
  client = new EngineClient({ send: bytes => engine!.send(bytes) });
});
after(async () => {
  if (engine) {
    await client.quit();
    engine.stop();
  }
});

test('the engine answers', { skip: !built && 'engine not built' }, async () => {
  const hi = await client.hello();
  assert.equal(hi.manifold, '4.0.0');
  assert.ok(hi.cores >= 1);
});

test('join and cut boxes, exactly', { skip: !built && 'engine not built' }, async () => {
  const a = box([0, 0, 0], [10, 10, 10]);
  const b = box([5, 5, 5], [15, 15, 15]);
  const ha = await client.solid(a.positions, a.triangles);
  const hb = await client.solid(b.positions, b.triangles);
  const joined = await client.info(await client.union([ha, hb]));
  assert.ok(Math.abs(joined.volume - (1000 + 1000 - 125)) < 1e-9, `volume ${joined.volume}`);
  const cut = await client.info(await client.subtract(ha, [hb]));
  assert.ok(Math.abs(cut.volume - 875) < 1e-9);
  const both = await client.info(await client.intersect([ha, hb]));
  assert.ok(Math.abs(both.volume - 125) < 1e-9);
});

test('64-bit positions come back unrounded', { skip: !built && 'engine not built' }, async () => {
  // A box offset by an amount a 32-bit float cannot hold.
  const off = 1234.0000001234;
  const a = box([off, 0, 0], [off + 1e-4, 1, 1]);
  const h = await client.solid(a.positions, a.triangles);
  const back = await client.mesh(h);
  const xs = new Set([...back.positions].filter((_, i) => i % 3 === 0));
  assert.deepEqual([...xs].sort(), [off, off + 1e-4].sort());
});

test('hulls, joined in one go', { skip: !built && 'engine not built' }, async () => {
  // 1000 small cubes in a row, overlapping by half: one bar 500.5 long.
  const n = 1000;
  const pts = new Float64Array(n * 8 * 3);
  const starts = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    starts[i] = i * 8;
    for (let c = 0; c < 8; c++) {
      pts.set([i * 0.5 + (c & 1), c & 2 ? 1 : 0, c & 4 ? 1 : 0], (i * 8 + c) * 3);
    }
  }
  const hulls = await client.hulls(pts, starts);
  assert.equal(hulls.length, n);
  const bar = await client.info(await client.union(hulls));
  assert.ok(Math.abs(bar.volume - 500.5) < 1e-6, `volume ${bar.volume}`);
  assert.equal(bar.genus, 0);
  await client.free(hulls);
});

test('a mesh that is not closed is refused', { skip: !built && 'engine not built' }, async () => {
  const a = box([0, 0, 0], [1, 1, 1]);
  await assert.rejects(client.solid(a.positions, a.triangles.slice(0, 30)), /./);
  const s = await client.stats();
  assert.ok(s.peakMemory > 0);
});
