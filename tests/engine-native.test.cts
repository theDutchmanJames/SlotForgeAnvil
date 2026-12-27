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

// Every test that builds a body needs the engine: without it they are all skipped, so the
// run says so plainly; and an engine older than its source would test the old code.
if (!built) console.warn('\n*** Anvil\'s engine is not built (npm run engine): every engine test is skipped. ***\n');
test('the engine program is as new as its source', { skip: !built && 'the engine is not built' }, () => {
  const fs: typeof import('node:fs') = require('node:fs');
  const path: typeof import('node:path') = require('node:path');
  const exe = fs.statSync(enginePath()).mtimeMs;
  const src = path.join(__dirname, '..', 'engine', 'src');
  const newer = fs.readdirSync(src).filter((n) => fs.statSync(path.join(src, n)).mtimeMs > exe + 1000);
  assert.deepEqual(newer, [], `engine/src changed since the engine was built: run npm run engine (${newer.join(', ')})`);
});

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

// ------------------------------------------------------------ one solid (join.ts)
const { joinPieces }: typeof import('../src/engine-native/join.ts') = require('../src/engine-native/join.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');

/** Meshes as one Anvil mesh (32-bit), each keeping its own vertices; flip turns one inside out. */
function anvilMesh(parts: { positions: Float64Array; triangles: Uint32Array; flip?: boolean }[]) {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const p of parts) {
    const base = pos.length / 3;
    pos.push(...p.positions);
    for (let i = 0; i < p.triangles.length; i += 3) {
      const [a, b, c] = [p.triangles[i], p.triangles[i + 1], p.triangles[i + 2]];
      idx.push(base + a, base + (p.flip ? c : b), base + (p.flip ? b : c));
    }
  }
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}

test('overlapping pieces become one solid; others stay as they were', { skip: !built && 'engine not built' }, async () => {
  const body = box([0, 0, 0], [40, 20, 10]);
  const post = box([10, 8, -5], [12, 10, 5]); // pokes out underneath
  const far = box([100, 0, 0], [101, 1, 1]); // touches nothing
  const sheet = box([0, 0, 20], [1, 1, 21]);
  const open = { positions: sheet.positions, triangles: sheet.triangles.slice(0, 33) }; // one triangle short
  const mesh = anvilMesh([body, post, far, open]);
  const { mesh: out, info } = await joinPieces(mesh, client);
  assert.equal(info.joined, 2);
  assert.equal(info.solids, 2, 'the joined body and the far box');
  assert.equal(info.left, 1);
  assert.match(info.why ?? '', /open edges/);
  // The post's 2 × 2 × 5 below the body counts once; the far box is 1.
  const closed = anvilMesh([body, post, far]);
  const joinedOnly = await joinPieces(closed, client);
  assert.ok(Math.abs(volume(joinedOnly.mesh) - (8000 + 20 + 1)) < 1e-3, `volume ${volume(joinedOnly.mesh)}`);
  assert.ok(out.indices.length > 0);
});

test('a hollow inside a piece stays hollow when a post is joined to it', { skip: !built && 'engine not built' }, async () => {
  const outer = box([0, 0, 0], [40, 20, 10]);
  const inner = { ...box([1, 1, 1], [39, 19, 9]), flip: true }; // a 1 mm wall all round
  const post = box([10, 8, -5], [12, 10, 5]); // through the floor into the hollow
  const { mesh, info } = await joinPieces(anvilMesh([outer, inner, post]), client);
  assert.equal(info.joined, 2);
  assert.equal(info.solids, 1);
  const shell = 8000 - 38 * 18 * 8;
  // The post adds 2 × 2 × 5 below and 2 × 2 × 4 inside the hollow (the floor is already solid).
  assert.ok(Math.abs(volume(mesh) - (shell + 20 + 16)) < 1e-3, `volume ${volume(mesh)}`);
});

test('nothing to join: the same mesh comes back', { skip: !built && 'engine not built' }, async () => {
  const mesh = anvilMesh([box([0, 0, 0], [1, 1, 1]), box([5, 0, 0], [6, 1, 1])]);
  const r = await joinPieces(mesh, client);
  assert.equal(r.mesh, mesh);
  assert.equal(r.info.joined, 0);
});

// ------------------------------------------------------------ ported steps: the same mesh as the step's own code
const { listOpenings }: typeof import('../src/geometry/repair.ts') = require('../src/geometry/repair.ts');

/** A bumpy ball: rings × segments, closed at the poles, so holes have curved rims. */
function ball(rings = 40, segments = 64) {
  const pos: number[] = [0, 0, 10];
  for (let i = 1; i < rings; i++) {
    const t = (Math.PI * i) / rings;
    for (let j = 0; j < segments; j++) {
      const u = (2 * Math.PI * j) / segments, r = 10 + 0.6 * Math.sin(3 * u) * Math.sin(2 * t);
      pos.push(r * Math.sin(t) * Math.cos(u), r * Math.sin(t) * Math.sin(u), r * Math.cos(t));
    }
  }
  pos.push(0, 0, -10);
  const idx: number[] = [];
  const at = (i: number, j: number) => 1 + (i - 1) * segments + (j % segments);
  const south = pos.length / 3 - 1;
  for (let j = 0; j < segments; j++) idx.push(0, at(1, j), at(1, j + 1));
  for (let i = 1; i < rings - 1; i++)
    for (let j = 0; j < segments; j++) idx.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
  for (let j = 0; j < segments; j++) idx.push(south, at(rings - 1, j + 1), at(rings - 1, j));
  return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
}



test('Eraser and Parts (delete) in the engine: faces taken out, the patch closed', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const m = ball();
  const faces = [100, 30, 1500, 200, 3000, 60];
  // Left open: those faces go (given as runs: from, how many), and crumbs they leave.
  const open = await client.step('delete', { faces, patch: 'open' }, [], m);
  const runsTotal = faces.reduce((n, x, i) => n + (i % 2 ? x : 0), 0);
  assert.ok(open.indices.length <= m.indices.length - runsTotal * 3 * 0.95, `${(m.indices.length - open.indices.length) / 3} faces gone, ${runsTotal} asked`);
  assert.ok(meshStats(open).openEdges > 0);
  // Patched (Anvil 2.0's patch): every hole the erasing made is closed again.
  const tape = [{ at: [m.positions[m.indices[1500 * 3] * 3], m.positions[m.indices[1500 * 3] * 3 + 1], m.positions[m.indices[1500 * 3] * 3 + 2]], r: 1.2 }];
  for (const t of [[], tape]) {
    const b = await client.step('delete', { faces, patch: 'curve' }, t, m);
    assert.equal(meshStats(b).openEdges, 0);
  }
  // An Anvil 1 step ('smooth', its soap film) still patches every hole.
  assert.equal(meshStats(await client.step('delete', { faces, patch: 'smooth' }, [], m)).openEdges, 0);
  await assert.rejects(client.step('delete', { faces: [0, 1e9] }, [], m), /no longer matches/);
  // A selection made on a body with another triangle count: stopped, not the wrong triangles deleted.
  await assert.rejects(client.step('delete', { faces, facesOf: m.indices.length / 3 + 1 }, [], m), /no longer matches/);
  assert.ok(meshStats(await client.step('delete', { faces, facesOf: m.indices.length / 3 }, [], m)).openEdges > 0);
});

test('Close openings (fill): the new patch follows the curve, closed, as fine as round it', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A smooth ball (radius 10, no bumps) with three round holes: the true surface is known.
  const plain = (rings = 60, segments = 96) => {
    const pos: number[] = [0, 0, 10];
    for (let i = 1; i < rings; i++) {
      const t = (Math.PI * i) / rings;
      for (let j = 0; j < segments; j++) pos.push(10 * Math.sin(t) * Math.cos((2 * Math.PI * j) / segments), 10 * Math.sin(t) * Math.sin((2 * Math.PI * j) / segments), 10 * Math.cos(t));
    }
    pos.push(0, 0, -10);
    const b = ball(rings, segments);
    return { positions: Float32Array.from(pos), indices: b.indices };
  };
  const m = plain();
  // Holes: every triangle within 3 mm of three points.
  const P = m.positions, T = m.indices, cut: number[] = [];
  const centres = [[10, 0, 0], [0, -7.07, 7.07], [-6, 6, -5.3]];
  for (let f = 0; f < T.length / 3; f++) {
    const near = centres.some((c) => [0, 1, 2].every((k) => Math.hypot(P[T[f * 3 + k] * 3] - c[0], P[T[f * 3 + k] * 3 + 1] - c[1], P[T[f * 3 + k] * 3 + 2] - c[2]) < 3));
    if (near) cut.push(f);
  }
  const runs: number[] = [];
  for (let i = 0; i < cut.length; ) {
    let k = i;
    while (k + 1 < cut.length && cut[k + 1] === cut[k] + 1) k++;
    runs.push(cut[i], k - i + 1);
    i = k + 1;
  }
  const holed = (await client.step('delete', { faces: runs, patch: 'open' }, [], m));
  const loops = listOpenings(holed).map((o) => o.id);
  assert.equal(loops.length, 3);
  // How far the patch's new corners are from the true sphere.
  const off = (r: { positions: Float32Array }) => {
    let worst = 0;
    for (let v = holed.positions.length / 3; v < r.positions.length / 3; v++) worst = Math.max(worst, Math.abs(Math.hypot(r.positions[v * 3], r.positions[v * 3 + 1], r.positions[v * 3 + 2]) - 10));
    return worst;
  };
  const results: Record<string, number> = {};
  for (const mode of ['smooth', 'soft', 'flat']) {
    const r = await client.step('fill', { loops, mode, density: 'match', count: loops.length }, [], holed);
    assert.equal(meshStats(r).openEdges, 0, mode + ': closed');
    results[mode] = off(r);
  }
  assert.ok(results.smooth < 0.05, `the new patch follows the ball: ${results.smooth}`);
  assert.ok(results.smooth < results.soft, 'follows the curve better than a soap film');
  // Like the surroundings: about as many triangles as were cut out.
  const smooth = await client.step('fill', { loops, mode: 'smooth', density: 'match', count: loops.length }, [], holed);
  const added = smooth.indices.length / 3 - holed.indices.length / 3;
  assert.ok(added > cut.length * 0.5 && added < cut.length * 2, `${added} triangles for ${cut.length} cut`);
  // An Anvil 1 step (no density: its 'smooth' was the soap film) replays as that.
  const old = await client.step('fill', { loops, mode: 'smooth', count: loops.length }, [], holed);
  assert.equal(meshStats(old).openEdges, 0);
  assert.ok(Math.abs(off(old) - results.soft) < 1e-6, 'an old step builds as the soap film it was');
  // An opening named twice is closed once (no doubled patch).
  assert.equal(meshStats(await client.step('fill', { loops: [loops[0], loops[0]], mode: 'flat', count: loops.length }, [], holed)).faultyEdges, 0);
  await assert.rejects(client.step('fill', { loops: [0], count: 99 }, [], holed), /no longer matches/);
});

test('Light fix (repair): faults cleared, cracks stitched, the look kept', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const { checkModel }: typeof import('../src/geometry/repair.ts') = require('../src/geometry/repair.ts');
  // A ball cut in two along x = 0, the right half nudged 0.005 mm: a hairline crack all round.
  const m = ball(40, 64);
  const P = m.positions, T = m.indices, pos = Array.from(P), copy = new Map<number, number>(), idx = Uint32Array.from(T);
  for (let f = 0; f < T.length / 3; f++) {
    if ((P[T[f * 3] * 3] + P[T[f * 3 + 1] * 3] + P[T[f * 3 + 2] * 3]) / 3 <= 0) continue;
    for (let k = 0; k < 3; k++) {
      const v = T[f * 3 + k];
      let c = copy.get(v);
      if (c === undefined) (c = pos.length / 3), pos.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2] + 0.005), copy.set(v, c);
      idx[f * 3 + k] = c;
    }
  }
  // Plus a doubled patch, a broken triangle and a speck.
  const speck = box([30, 0, 0], [30.05, 0.05, 0.05]);
  const n1 = pos.length / 3;
  const cracked = { positions: Float32Array.from([...pos, ...speck.positions]), indices: Uint32Array.from([...idx, ...idx.slice(0, 30), 0, 0, 1, ...speck.triangles.map((v) => v + n1)]) };
  assert.ok(meshStats(cracked).openEdges > 50);
  // (as the page saves it: every fix on)
  const all = { clean: true, slivers: true, stitch: true, untangle: true, winding: true, specks: true, holes: true };
  const r = await client.step('repair', all, [], cracked);
  const s = meshStats(r);
  assert.equal(s.openEdges, 0, 'the crack is stitched');
  assert.equal(s.faultyEdges, 0);
  assert.equal(s.parts, 1, 'the speck is gone, the halves are one');
  assert.equal(checkModel(r).insideOutParts, 0);
  // Without stitching the crack stays (the setting is honoured).
  assert.ok(meshStats(await client.step('repair', { ...all, stitch: false }, [], cracked)).openEdges > 50);
  // A Light fix step from Anvil 1 (no stitch or needle setting) replays without them.
  assert.ok(meshStats(await client.step('repair', { clean: true, untangle: true, winding: true, specks: true, holes: true }, [], cracked)).openEdges > 50);
  // A closed model stays closed and keeps its shape.
  const plain = await client.step('repair', all, [], m);
  assert.equal(meshStats(plain).openEdges, 0);
  assert.equal(plain.indices.length, m.indices.length);
});

test('Reduce: the limit holds both ways, sharp edges stay, the count is kept', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const { BufferAttribute, BufferGeometry, Vector3 } = require('three');
  const { MeshBVH } = require('three-mesh-bvh');
  const away = (a: { positions: Float32Array }, b: { positions: Float32Array; indices: Uint32Array }) => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(b.positions, 3));
    g.setIndex(new BufferAttribute(Uint32Array.from(b.indices), 1));
    const bvh = new MeshBVH(g), p = new Vector3(), t = {} as { distance: number };
    let most = 0;
    for (let v = 0; v < a.positions.length / 3; v++) most = Math.max(most, bvh.closestPointToPoint(p.set(a.positions[v * 3], a.positions[v * 3 + 1], a.positions[v * 3 + 2]), t).distance);
    return most;
  };
  const holed = (await client.step('delete', { faces: [100, 30, 4000, 200], patch: 'open' }, [], ball(60, 96)));
  for (const tolerance of [0.02, 0.1]) {
    const r = await client.step('reduce', { target: 0.2, tolerance }, [], holed);
    assert.ok(r.indices.length < holed.indices.length);
    assert.ok(away(holed, r) <= tolerance * 1.0001, 'original to new');
    assert.ok(away(r, holed) <= tolerance * 1.0001, 'new to original');
    assert.ok(Math.abs((r.info as { moved: number }).moved - away(holed, r)) < 1e-6, 'it reports the move it made');
    assert.equal(meshStats(r).openEdges, meshStats(holed).openEdges === 0 ? 0 : meshStats(r).openEdges);
  }
  // A box with a fine grid on its faces: Reduce may thin the faces, but the 90° edges stay sharp.
  const grid = (n: number) => {
    const pos: number[] = [], idx: number[] = [];
    const face = (o: number[], u: number[], w: number[]) => {
      const base = pos.length / 3;
      for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) pos.push(o[0] + (u[0] * i + w[0] * j) / n, o[1] + (u[1] * i + w[1] * j) / n, o[2] + (u[2] * i + w[2] * j) / n);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const a = base + i * (n + 1) + j; idx.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); }
    };
    face([0, 0, 0], [0, 10, 0], [10, 0, 0]); face([0, 0, 10], [10, 0, 0], [0, 10, 0]);
    face([0, 0, 0], [10, 0, 0], [0, 0, 10]); face([0, 10, 0], [0, 0, 10], [10, 0, 0]);
    face([0, 0, 0], [0, 0, 10], [0, 10, 0]); face([10, 0, 0], [0, 10, 0], [0, 0, 10]);
    return { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
  };
  const g = grid(20);
  const kept = await client.step('reduce', { count: 300, tolerance: 0.01 }, [], g);
  assert.ok(kept.indices.length / 3 < g.indices.length / 3 / 4, 'flat faces thinned');
  assert.ok(away(g, kept) < 0.0101, 'the edges stay where they are');
  await assert.rejects(client.step('reduce', { target: 0 }, [], holed), /how many triangles to keep/);
});

test('Smooth scan: grain out, closer to the true surface, within its limits', { skip: !built && 'engine not built' }, async () => {
  // A plain ball (radius 10) with grain: the true surface is known.
  const b = ball(80, 160);
  const plain = Float32Array.from(b.positions);
  for (let v = 0; v < plain.length / 3; v++) {
    const l = Math.hypot(plain[v * 3], plain[v * 3 + 1], plain[v * 3 + 2]);
    for (let k = 0; k < 3; k++) plain[v * 3 + k] *= 10 / l;
  }
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2;
  const grainy = { positions: Float32Array.from(plain, (x) => x * (1 + rnd() * 0.004)), indices: b.indices };
  const off = (m: { positions: Float32Array }) => {
    let s2 = 0;
    for (let v = 0; v < m.positions.length / 3; v++) s2 += Math.abs(Math.hypot(m.positions[v * 3], m.positions[v * 3 + 1], m.positions[v * 3 + 2]) - 10);
    return s2 / (m.positions.length / 3);
  };
  const r = await client.step('scansmooth', { tolerance: 0.1 }, [], grainy);
  assert.ok(off(r) < off(grainy) / 2, `grain out: ${off(r)} against ${off(grainy)}`);
  assert.ok((r.info as { most: number }).most <= 0.1 + 1e-9, 'never further than the limit');
  assert.equal(r.indices.length, grainy.indices.length, 'the triangles stay as they are');
  await assert.rejects(client.step('scansmooth', { strength: 11 }, [], grainy), /strength from 1 to 10/);
});

test('Symmetrize: finds a turned and tilted mirror plane, mirrors about it, averages', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A car-like shape, mirror-symmetric about y = 0 only: a ball stretched long, made low,
  // and higher at the back. Then turned 1.5° and tilted 1°.
  const m = ball(50, 96);
  const P = Float32Array.from(m.positions);
  for (let v = 0; v < P.length / 3; v++) {
    const l = Math.hypot(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]) / 10;
    for (let k = 0; k < 3; k++) P[v * 3 + k] /= l;
    P[v * 3] *= 1.8;
    P[v * 3 + 2] *= 0.55 + 0.02 * P[v * 3];
  }
  const t = (1.5 * Math.PI) / 180, f = (1 * Math.PI) / 180;
  for (let v = 0; v < P.length / 3; v++) {
    let x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    [x, y] = [x * Math.cos(t) - y * Math.sin(t), x * Math.sin(t) + y * Math.cos(t)];
    [y, z] = [y * Math.cos(f) - z * Math.sin(f), y * Math.sin(f) + z * Math.cos(f)];
    P[v * 3] = x, P[v * 3 + 1] = y, P[v * 3 + 2] = z;
  }
  const mesh = { positions: P, indices: m.indices };
  const q = (await client.query('symmetry', mesh)).value as { best: number; turn: number; tilt: number; atBest: { most: number }; atZero: { most: number } };
  assert.ok(Math.abs(q.turn - 1.5) < 0.1 && Math.abs(q.tilt - 1) < 0.1, `found turn ${q.turn}, tilt ${q.tilt}`);
  assert.ok(q.atBest.most < q.atZero.most / 3, JSON.stringify(q));
  for (const keep of ['left', 'right', 'average']) {
    const r = await client.step('symmetrize', { keep, at: q.best, turn: q.turn, tilt: q.tilt }, [], mesh);
    assert.equal(meshStats(r).openEdges, 0, keep + ': closed');
    assert.equal(meshStats(r).parts, 1);
  }
  await assert.rejects(client.step('symmetrize', { keep: 'middle' }, [], mesh), /which side to keep/);
});

// ------------------------------------------------------------ Rebuild (Anvil 2.0: engine/src/rebuild.cpp)
const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');

test('Rebuild: overlapping and holed parts become one closed body on the original surface', { skip: !built && 'engine not built' }, async () => {
  const a1 = ball(40, 64), a2 = (await client.step('delete', { faces: [100, 20], patch: 'open' }, [], ball(30, 48)));
  const n1 = a1.positions.length / 3;
  const mesh = {
    positions: Float32Array.from([...a1.positions, ...a2.positions.map((x, i) => (i % 3 === 0 ? x + 8 : x))]),
    indices: Uint32Array.from([...a1.indices, ...a2.indices.map((v) => v + n1)]),
  };
  const r = await client.step('rebuild', { cell: 0.25 }, [], mesh);
  const s = meshStats(r);
  assert.equal(s.openEdges, 0, 'closed');
  assert.equal(s.faultyEdges, 0);
  assert.equal(s.parts, 1, 'one piece');
  // Where the balls show, the new surface lies on them (the snap), well within a grid cell.
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const before = rayCaster(mesh.positions, mesh.indices), after = rayCaster(r.positions, r.indices);
  for (const [o, d] of [[[-20, 0, 0], [1, 0, 0]], [[30, 0, 0], [-1, 0, 0]], [[0, 0, 20], [0, 0, -1]], [[0, -20, 0], [0, 1, 0]]] as const) {
    assert.ok(Math.abs(before([...o], [...d]) - after([...o], [...d])) < 0.05, `from ${o}: ${before([...o], [...d])} against ${after([...o], [...d])}`);
  }
  await assert.rejects(client.step('rebuild', {}, [], mesh), /Choose a detail level/);
});

test('Rebuild: gaps close when asked; thin sheets are kept', { skip: !built && 'engine not built' }, async () => {
  // Two blocks 0.8 mm apart (a gap narrower than about two grid cells cannot stay open anyway).
  const two = anvilMesh([box([0, 0, 0], [10, 10, 10]), box([10.8, 0, 0], [20, 10, 10])]);
  assert.equal(meshStats(await client.step('rebuild', { cell: 0.2 }, [], two)).parts, 2);
  assert.equal(meshStats(await client.step('rebuild', { cell: 0.2, gap: 1.0 }, [], two)).parts, 1);
  // A 0.08 mm plate on a block, thinner than the 0.2 mm grid and between its points.
  const plate = anvilMesh([box([0, 0, 0], [10, 10, 10]), box([2, 2.06, 10], [8, 2.14, 16])]);
  const tall = (m: { positions: Float32Array }) => Math.max(...m.positions.filter((_, i) => i % 3 === 2));
  assert.ok(tall(await client.step('rebuild', { cell: 0.2 }, [], plate)) > 15.5, 'the plate stays');
  assert.ok(tall(await client.step('rebuild', { cell: 0.2, thin: 0 }, [], plate)) < 10.5, 'without holding, the plate goes');
});

test('Orient square-up: a car turned, tilted and leaning comes back to the same place', { skip: !built && 'engine not built' }, async () => {
  const { angleMatrix, mul }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A car-like shape: long, low, higher at the back, mirror-symmetric about y = 0.
  const m = ball(50, 96);
  const P = Float32Array.from(m.positions);
  for (let v = 0; v < P.length / 3; v++) {
    const l = Math.hypot(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]) / 10;
    for (let k = 0; k < 3; k++) P[v * 3 + k] /= l;
    P[v * 3] *= 2;
    P[v * 3 + 2] = Math.max(P[v * 3 + 2], -6) * (0.6 + 0.02 * P[v * 3]);
  }
  const turnBy = (R: number[][]) => {
    const out = new Float32Array(P.length);
    for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) out[i + k] = R[k][0] * P[i] + R[k][1] * P[i + 1] + R[k][2] * P[i + 2];
    return { positions: out, indices: m.indices };
  };
  const square = async (R: number[][]) => mul(((await client.query('square', turnBy(R))).value as { matrix: number[][] }).matrix, R);
  const R0 = await square(angleMatrix(0, 0, 0));
  const R1 = await square(angleMatrix(1, 0.8, 0.5));
  // R1 and R0 should be the same rotation: R1 · R0ᵀ is (nearly) the identity.
  const D = mul(R1, [0, 1, 2].map((r) => [0, 1, 2].map((c) => R0[c][r])));
  const off = (Math.acos(Math.min(1, (D[0][0] + D[1][1] + D[2][2] - 1) / 2)) * 180) / Math.PI;
  assert.ok(off < 0.05, `left ${off.toFixed(3)}° off`);
});

test('Round an edge: a true round of the size set on a cube edge, and a chamfer', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A cube, side 20, each face a grid of 10 x 10 squares.
  const pos: number[] = [], idx: number[] = [], at = new Map<string, number>();
  const vert = (p: number[]) => { const k = p.map((x) => x.toFixed(5)).join(); if (!at.has(k)) { at.set(k, pos.length / 3); pos.push(...p); } return at.get(k)!; };
  for (const [u, v, w, sg] of [[0, 1, 2, 1], [0, 1, 2, -1], [1, 2, 0, 1], [1, 2, 0, -1], [2, 0, 1, 1], [2, 0, 1, -1]])
    for (let i = 0; i < 10; i++)
      for (let j = 0; j < 10; j++) {
        const q = (a: number, b: number) => { const p = [0, 0, 0]; p[u] = -10 + 2 * a; p[v] = -10 + 2 * b; p[w] = 10 * sg; return vert(p); };
        const a = q(i, j), b = q(i + 1, j), c = q(i + 1, j + 1), d = q(i, j + 1);
        if (sg > 0) idx.push(a, b, c, a, c, d); else idx.push(a, c, b, a, d, c);
      }
  const cube = { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
  const strokes = [];
  for (let x = -9; x <= 9; x += 1.5) strokes.push({ at: [x, -10, 10], radius: 4 });
  const r = await client.step('round', { strokes, size: 2, angle: 40 }, [], cube);
  assert.equal(meshStats(r).openEdges, 0);
  // The edge at y = -10, z = 10: its round's axis at y = -8, z = 8.
  let worst = 0, count = 0;
  for (let v = 0; v < r.positions.length / 3; v++) {
    const x = r.positions[v * 3], y = r.positions[v * 3 + 1], z = r.positions[v * 3 + 2];
    if (Math.abs(x) < 4 && y < -8 && z > 8) (worst = Math.max(worst, Math.abs(Math.hypot(y + 8, z - 8) - 2))), count++;
  }
  assert.ok(count > 100 && worst < 0.01, `${count} points, worst ${worst}`);
  // A chamfer: the points lie on the flat between the tangent lines (y + 10) + (10 - z) = 2.
  const c = await client.step('round', { strokes, size: 2, angle: 40, profile: 'chamfer' }, [], cube);
  let flat = 0;
  for (let v = 0; v < c.positions.length / 3; v++) {
    const x = c.positions[v * 3], y = c.positions[v * 3 + 1], z = c.positions[v * 3 + 2];
    if (Math.abs(x) < 4 && y < -8 && z > 8) flat = Math.max(flat, Math.abs(y + 10 + (10 - z) - 2));
  }
  assert.ok(flat < 0.01, 'chamfer off its flat by ' + flat);
  await assert.rejects(client.step('round', { strokes: [], size: 2 }, [], cube), /Brush along the edge/);
});

test('Wheel arches: found with rays, even with a liner behind them that fools Anvil 1', { skip: !built && 'engine not built' }, async () => {
  const { findArches }: typeof import('../src/geometry/chassis.ts') = require('../src/geometry/chassis.ts');
  // A body 100 long, 40 wide, 30 high, with two arch notches 18 long and 12 high
  // at x = -25 and 25, and a liner inside each side (y = +-13) right down to the ground.
  const solid = async (b: { positions: Float64Array; triangles: Uint32Array }) => client.solid(b.positions, b.triangles);
  const body = await solid(box([-50, -20, 0], [50, 20, 30]));
  const notches = [await solid(box([-34, -21, -1], [-16, 21, 12])), await solid(box([16, -21, -1], [34, 21, 12]))];
  const cut = await client.subtract(body, notches);
  const liners = [await solid(box([-49, 12.5, 0], [49, 13.5, 13])), await solid(box([-49, -13.5, 0], [49, -12.5, 13]))];
  const all = await client.union([cut, ...liners]);
  const m = await client.mesh(all);
  const mesh = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const r = (await client.query('arches', mesh)).value as { arches: { x: number; width: number }[] };
  assert.equal(r.arches.length, 2, JSON.stringify(r));
  assert.ok(Math.abs(r.arches[0].x + 25) < 1 && Math.abs(r.arches[1].x - 25) < 1, JSON.stringify(r.arches));
  assert.ok(Math.abs(r.arches[0].width - 18) < 2, 'width ' + r.arches[0].width);
  // Anvil 1 looked at the lowest corner near the sides, and the liners hide the arches from it.
  const old = findArches(mesh).arches;
  assert.ok(!(old.length === 2 && Math.abs(old[0].x + 25) < 1 && Math.abs(old[1].x - 25) < 1), JSON.stringify(old));
});

test('Wheel arches: a wheel behind a skirt is found from below, on a body with a floor', { skip: !built && 'engine not built' }, async () => {
  // A closed body with a floor: an open front arch, and a rear wheel well behind a skirt
  // (open underneath, the outside of the side left whole).
  const solid = async (b: { positions: Float64Array; triangles: Uint32Array }) => client.solid(b.positions, b.triangles);
  const body = await solid(box([-50, -20, 0], [50, 20, 30]));
  const cuts = [await solid(box([-34, -21, -1], [-16, 21, 12])), await solid(box([16, 10, -1], [34, 19, 12])), await solid(box([16, -19, -1], [34, -10, 12]))];
  const m = await client.mesh(await client.subtract(body, cuts));
  const mesh = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const r = (await client.query('arches', mesh)).value as { arches: { x: number }[] };
  assert.equal(r.arches.length, 2, JSON.stringify(r));
  assert.ok(Math.abs(r.arches[0].x + 25) < 1.5 && Math.abs(r.arches[1].x - 25) < 1.5, JSON.stringify(r.arches));
});

test('Wall thickness map and skins: the same as Anvil 1\'s, in the engine', { skip: !built && 'engine not built' }, async () => {
  const { wallThickness }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
  // A hollow box with 2 mm walls, and a thicker 5 mm floor.
  const outer = await client.solid(box([-20, -15, 0], [20, 15, 20]).positions, box([-20, -15, 0], [20, 15, 20]).triangles);
  const inner = await client.solid(box([-18, -13, 5], [18, 13, 18]).positions, box([-18, -13, 5], [18, 13, 18]).triangles);
  const m = await client.mesh(await client.subtract(outer, [inner]));
  const mesh = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const ours = new Float32Array((await client.query('walls', mesh)).buffers[0]);
  const theirs = wallThickness(mesh);
  assert.equal(ours.length, theirs.length);
  for (let v = 0; v < ours.length; v++) {
    if (!Number.isFinite(theirs[v])) assert.ok(!Number.isFinite(ours[v]), 'corner ' + v);
    else assert.ok(Math.abs(ours[v] - theirs[v]) < 1e-3, `corner ${v}: ${ours[v]} against ${theirs[v]}`);
  }
  const sorted = [...ours].filter(Number.isFinite).sort((x, y) => x - y);
  // The outer and inner skin, as the panels ask for them: the same as Anvil 1's.
  const { classifySkins }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  assert.deepStrictEqual([...new Int8Array((await client.query('skins', mesh)).buffers[0])], [...classifySkins(mesh, rayCaster(mesh.positions, mesh.indices))]);
  // (A box has few corners, most of them on edges: some read the 2 mm wall.)
  assert.ok(sorted.some((x) => Math.abs(x - 2) < 0.3), JSON.stringify(sorted.slice(0, 8)));
});

test('Thin spots: the place, size and thickness of a thin patch, and none where skins only cross', { skip: !built && 'engine not built' }, async () => {
  const solid = (lo: [number, number, number], hi: [number, number, number]) => client.solid(box(lo, hi).positions, box(lo, hi).triangles);
  // A box with 2 mm walls; a 10 x 6 mm patch of its floor is only 0.4 mm.
  const m = await client.mesh(await client.subtract(await solid([-20, -15, 0], [20, 15, 20]), [await solid([-18, -13, 2], [18, 13, 18]), await solid([-5, -3, 0.4], [5, 3, 3])]));
  const mesh = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const w = (await client.query('wallspots', mesh, { min: 0.6 })).value as { count: number; median: number; spots: { wall: number; area: number; at: number[] }[] };
  assert.equal(w.count, 1, JSON.stringify(w));
  assert.ok(Math.abs(w.median - 2) < 0.01 && Math.abs(w.spots[0].wall - 0.4) < 0.01 && Math.abs(w.spots[0].area - 60) < 4, JSON.stringify(w));
  assert.ok(Math.abs(w.spots[0].at[0]) <= 5 && Math.abs(w.spots[0].at[1]) <= 3);
  // Thicken: wall is added inside, where nobody sees it; the outside is not touched.
  const thick = await client.step('thicken', { min: 0.6, wall: 0.8 }, [], mesh);
  const after = (await client.query('wallspots', thick, { min: 0.6 })).value as { count: number };
  assert.equal(after.count, 0, JSON.stringify(after));
  const { added } = thick.info as { added: number };
  assert.ok(added > 60 * 0.4 - 2 && added < 60 * 0.4 + 6, JSON.stringify(thick.info));
  for (let v = 0; v < thick.positions.length; v += 3) assert.ok(thick.positions[v + 2] >= -1e-4 && thick.positions[v + 2] <= 20 + 1e-4, 'nothing outside the box');
  // A fin seen from both sides has no hidden side: it stays as it is, and that is said.
  const fin = box([-10, -0.2, 0], [10, 0.2, 10]);
  const left = await client.step('thicken', { min: 0.6, wall: 0.8 }, [], { positions: Float32Array.from(fin.positions), indices: Uint32Array.from(fin.triangles) });
  const kept = left.info as { grown: number; both: number };
  assert.ok(kept.grown === 0 && kept.both > 150, JSON.stringify(left.info));
  // Thinner than that for this printer: nothing to report.
  assert.equal(((await client.query('wallspots', mesh, { min: 0.3 })).value as { count: number }).count, 0);
  // Two solid boxes pushed 0.2 mm into each other: skins that cross, but no thin wall.
  const a = box([0, 0, 0], [10, 10, 10]), b = box([9.8, 1, 1], [20, 9, 9]);
  const two = { positions: Float32Array.from([...a.positions, ...b.positions]), indices: Uint32Array.from([...a.triangles, ...[...b.triangles].map((v) => v + a.positions.length / 3)]) };
  assert.equal(((await client.query('wallspots', two, { min: 0.6 })).value as { count: number }).count, 0);
});

test('Windows cut exactly: every glass kind on a hollow box stays one closed piece', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A box 60 x 30 x 20 with 1 mm walls, closed all round; on it an opening already there (x 14..24, z 6..14 on the -y side).
  const outer = await client.solid(box([-30, -15, 0], [30, 15, 20]).positions, box([-30, -15, 0], [30, 15, 20]).triangles);
  const inner = await client.solid(box([-29, -14, 1], [29, 14, 19]).positions, box([-29, -14, 1], [29, 14, 19]).triangles);
  const slot = await client.solid(box([14, -16, 6], [24, -13, 14]).positions, box([14, -16, 6], [24, -13, 14]).triangles);
  const m = await client.mesh(await client.subtract(outer, [inner, slot]));
  const body = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const vol = (x: { positions: Float32Array; indices: Uint32Array }) => {
    const P = x.positions, T = x.indices;
    let v = 0;
    for (let f = 0; f < T.length; f += 3) {
      const a = T[f] * 3, b = T[f + 1] * 3, c = T[f + 2] * 3;
      v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
    }
    return v;
  };
  // A window drawn on the +y side: x -8..8, z 6..14 (16 x 8 mm), facing +y.
  const rect = (x0: number, x1: number, z0: number, z1: number, y: number) => {
    const p: number[][] = [];
    for (let i = 0; i < 8; i++) p.push([x0 + ((x1 - x0) * i) / 8, y, z0]);
    for (let i = 0; i < 4; i++) p.push([x1, y, z0 + ((z1 - z0) * i) / 4]);
    for (let i = 0; i < 8; i++) p.push([x1 - ((x1 - x0) * i) / 8, y, z1]);
    for (let i = 0; i < 4; i++) p.push([x0, y, z1 - ((z1 - z0) * i) / 4]);
    return p;
  };
  const drawn = { id: 'd', name: 'Door', points: rect(-8, 8, 6, 14, 15), normal: [0, 1, 0] };
  const v0 = vol(body);
  for (const [kind, extra] of [['inside', {}], ['top', { overlap: 1.5 }], ['flush', { overlap: 1.5, rebate: true, thick: 1 }], ['setin', { overlap: 1.5, rebate: true, thick: 1 }], ['recess', {}]] as const) {
    const outline = { ...drawn, state: kind === 'recess' ? 'recess' : 'open', kind, ...extra };
    const r = await client.step('windows', { outlines: [outline], depth: 3, recess: 0.3, minWall: 0.6 }, [], body);
    const st = meshStats(r);
    assert.equal(st.openEdges, 0, kind + ': closed');
    assert.equal(st.parts, 1, kind + ': one piece');
    if (kind === 'inside') assert.ok(Math.abs(v0 - vol(r) - 16 * 8) < 6, `inside takes out the wall in the outline: ${v0 - vol(r)}`);
    if (kind === 'top') assert.ok(Math.abs(v0 - vol(r) - 13 * 5) < 6, `on top takes out the outline less the overlap: ${v0 - vol(r)}`);
    // (sunk 0.3 mm, and as much added behind it, half a millimetre wider all round)
    if (kind === 'recess') assert.ok(Math.abs(vol(r) - v0 - (17 * 9 - 16 * 8) * 0.3) < 1.5, `recess keeps the wall whole: ${v0 - vol(r)}`);
  }
  // The opening the box already has, with flush glass: on the lip leaves the body; widen the frame fills, rebates and cuts.
  const open = { id: 'o', name: 'Slot', points: rect(14, 24, 6, 14, -15), normal: [0, -1, 0], state: 'open', kind: 'flush', overlap: 1.5, rebate: true, thick: 1 };
  const lip = await client.step('windows', { outlines: [open], depth: 3, minWall: 0.6, openSeat: 'lip' }, [], body);
  assert.equal((lip.info as { alreadyOpen: number }).alreadyOpen, 1);
  assert.ok(Math.abs(vol(lip) - v0) < 1e-3);
  const frame = await client.step('windows', { outlines: [open], depth: 3, minWall: 0.6, openSeat: 'frame' }, [], body);
  assert.equal(meshStats(frame).openEdges, 0);
  assert.equal(meshStats(frame).parts, 1);
  assert.ok(vol(frame) > v0, 'widening the frame adds material round the opening');
  // Another shape where that hole is: the hole is closed level with the wall, and the new one cut, inside it and beside it.
  const was = { points: open.points, normal: open.normal };
  for (const [x0, x1] of [[16, 22], [8, 20]] as const) {
    const r = await client.step('windows', { outlines: [{ id: 'o', name: 'Slot', points: rect(x0, x1, 7, 13, -15), normal: [0, -1, 0], state: 'open', kind: 'inside', was }], depth: 3, minWall: 0.6, pane: 1 }, [], body);
    const st = meshStats(r), clear = (r.info as { windows: { blocked: number; shut?: boolean }[] }).windows[0]!;
    assert.deepEqual([st.openEdges, st.parts, clear.blocked, clear.shut], [0, 1, 0, undefined], `${x0} to ${x1}: ${JSON.stringify(r.info)}`);
    // (10 x 8 closed, the new one cut; the ring behind the old edge sticks out a little)
    const change = vol(r) - v0 - (80 - (x1 - x0) * 6);
    assert.ok(Math.abs(change) < 12, `${x0} to ${x1}: ${change}`);
  }
});

test('Windows: a domed screen opens in one go; its wiper goes, the mirror and the dashboard stay, tape is kept', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const ball = (r: number) => {
    const P: number[] = [0, 0, r], T: number[] = [], n = 96, m = 48;
    for (let i = 1; i < m; i++) for (let j = 0; j < n; j++) P.push(r * Math.sin((Math.PI * i) / m) * Math.cos((2 * Math.PI * j) / n), r * Math.sin((Math.PI * i) / m) * Math.sin((2 * Math.PI * j) / n), r * Math.cos((Math.PI * i) / m));
    P.push(0, 0, -r);
    const at = (i: number, j: number) => 1 + (i - 1) * n + (j % n), end = P.length / 3 - 1;
    for (let j = 0; j < n; j++) {
      T.push(0, at(1, j), at(1, j + 1), end, at(m - 1, j + 1), at(m - 1, j));
      for (let i = 1; i < m - 1; i++) T.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
    }
    return client.solid(Float64Array.from(P), Uint32Array.from(T));
  };
  const block = (lo: [number, number, number], hi: [number, number, number]) => client.solid(box(lo, hi).positions, box(lo, hi).triangles);
  // A 1 mm shell of radius 18.2: a round window 20 mm across bulges 3 mm.
  const R = 18.2, inside = await ball(R - 1);
  const dash = await client.intersect([await block([-20, -6, R - 5.5], [20, 6, R - 4.5]), await ball(R - 0.5)]);
  const wiper = await client.subtract(await client.intersect([await block([-6, -0.25, 0], [4, 0.25, 30]), await ball(R + 0.6)]), [inside]);
  const mirror = await client.subtract(await block([8, 3, R - 5], [13, 6, R + 4]), [inside]);
  const plain = await client.union([await client.subtract(await ball(R), [inside]), dash]);
  const whole = await client.subtract(await client.union([plain, wiper, mirror]), [await block([-20, -20, -20], [20, 20, -5])]);
  const m = await client.mesh(whole);
  const body = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const z = Math.sqrt(R * R - 100), ring = Array.from({ length: 48 }, (_, i) => [10 * Math.cos((i * Math.PI) / 24), 10 * Math.sin((i * Math.PI) / 24), z]);
  const outline = { id: 's', name: 'Screen', points: ring, normal: [0, 0, 1], state: 'open', kind: 'inside' };
  const r = await client.step('windows', { outlines: [outline], minWall: 0.6 }, [], body);
  const info = r.info as { cut: number; warnings: string[]; windows: { surface: string; cover: number; err: number; wall: number; blocked: number }[] };
  assert.equal(info.cut, 1);
  assert.equal(info.windows[0]!.surface, 'pane');
  assert.ok(info.windows[0]!.err < 0.05 && Math.abs(info.windows[0]!.wall - 1) < 0.1 && info.windows[0]!.blocked < 0.02, JSON.stringify(info));
  assert.ok(info.warnings.some((w) => /wiper/.test(w)), JSON.stringify(info.warnings));
  assert.equal(meshStats(r).openEdges, 0);
  assert.equal(meshStats(r).parts, 1);
  const after = await client.solid(Float64Array.from(r.positions), r.indices);
  const left = async (what: number) => (await client.info(await client.intersect([after, what]))).volume;
  // the dashboard behind it is untouched, the wiper is gone, the mirror stands
  const dashIn = await client.intersect([dash, inside]);
  assert.ok(Math.abs((await left(dashIn)) - (await client.info(dashIn)).volume) < 0.05, 'the dashboard');
  assert.ok((await left(await block([-5, -1, R - 0.9], [3, 1, R + 2]))) < 0.01, 'the wiper');
  const top = await block([8, 3, R - 1], [13, 6, R + 4]);
  assert.ok((await left(top)) > 0.98 * (await client.info(await client.intersect([mirror, top]))).volume, 'the mirror');
  assert.equal((info.windows[0] as { shut?: boolean }).shut, undefined, 'a dashboard across part of it leaves it open');
  // A second skin all over it, close behind (louvres over the car's own glass): said to be closed still.
  const double = await client.mesh(await client.union([plain, await client.subtract(await ball(R - 3), [await ball(R - 4)]), await block([-0.5, -0.5, -R + 0.2], [0.5, 0.5, -R + 5])]));
  const two = await client.step('windows', { outlines: [outline], minWall: 0.6 }, [], { positions: Float32Array.from(double.positions), indices: double.triangles });
  assert.equal((two.info as { windows: { shut?: boolean }[] }).windows[0]!.shut, true, JSON.stringify(two.info));
  // Tape over a spot of the glass: that spot stays.
  const taped = await client.step('windows', { outlines: [outline], minWall: 0.6 }, [{ at: [0, 9, Math.sqrt(R * R - 81)], r: 2 }], body);
  assert.ok(!(taped.info as { fallback?: boolean }).fallback);
  const kept = await client.solid(Float64Array.from(taped.positions), taped.indices);
  const spot = await block([-0.5, 8.5, 0], [0.5, 9.5, 30]);
  assert.ok(Math.abs((await client.info(await client.intersect([kept, spot]))).volume - (await client.info(await client.intersect([whole, spot]))).volume) < 0.02, 'under the tape');
  // Painted: sunk 0.3 mm, the wall behind it as thick as before, one piece; an opening painted shut again.
  const sunk = await client.step('windows', { outlines: [{ ...outline, state: 'recess' }], recess: 0.3 }, [], body);
  const wall = (await client.query('wallspots', { positions: sunk.positions, indices: sunk.indices }, { min: 0.85 })).value as { spots: { at: number[] }[] };
  assert.equal(meshStats(sunk).parts, 1);
  assert.ok(!wall.spots.some((q) => Math.hypot(q.at[0]!, q.at[1]!) < 8 && q.at[2]! > 0), JSON.stringify(wall.spots));
  const shut = await client.step('windows', { outlines: [{ ...outline, state: 'fill' }], recess: 0.3, pane: 1 }, [], { positions: r.positions, indices: r.indices });
  assert.equal((shut.info as { filled: number }).filled, 1);
  assert.equal(meshStats(shut).parts, 1);
  assert.equal(meshStats(shut).openEdges, 0);
});

test('Windows on a box: a mirror on painted glass stays joined, deep paint holds, seats never go through, what comes loose is named', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const block = (lo: [number, number, number], hi: [number, number, number]) => client.solid(box(lo, hi).positions, box(lo, hi).triangles);
  // A closed box with 0.8 mm walls; a mirror on a foot stands on the glass of its +y side.
  const W = 0.8;
  const hollow = await client.subtract(await block([-30, -15, 0], [30, 15, 20]), [await block([-30 + W, -15 + W, W], [30 - W, 15 - W, 20 - W])]);
  const toMesh = async (s: number) => {
    const m = await client.mesh(s);
    return { positions: Float32Array.from(m.positions), indices: m.triangles };
  };
  const plain = await toMesh(hollow), withMirror = await toMesh(await client.union([hollow, await block([4, 14.5, 9], [6, 18, 11]), await block([3, 17, 8], [7, 19, 12])]));
  const ring: number[][] = [];
  const corners = [[-10, 5], [-10, 15], [10, 15], [10, 5]];
  corners.forEach((a, i) => { const b = corners[(i + 1) % 4]!; for (let k = 0; k < 20; k++) ring.push([a[0]! + ((b[0]! - a[0]!) * k) / 20, 15, a[1]! + ((b[1]! - a[1]!) * k) / 20]); });
  const side = { id: 's', name: 'Side', points: ring, normal: [0, 1, 0], state: 'open', kind: 'inside' };
  type Info = { cut: number; recessed: number; warnings: string[]; loose?: { volume: number }[]; windows: { blocked?: number }[] };
  const run = async (outline: object, params: object, body: { positions: Float32Array; indices: Uint32Array }) => {
    const r = await client.step('windows', { outlines: [{ ...side, ...outline }], recess: 0.3, minWall: 0.6, pane: 1, ...params }, [], body);
    return { r, info: r.info as unknown as Info, stats: meshStats(r) };
  };
  // Shells: the outside and the shut-in hollow are 2.
  const painted = await run({ state: 'recess' }, {}, withMirror);
  assert.deepEqual([painted.info.recessed, painted.stats.parts, painted.stats.openEdges, painted.info.loose], [1, 2, 0, undefined], JSON.stringify(painted.info));
  // A mirror that stands out further than the glass is looked for, on a straight foot: joined too, painted or closed;
  // and glass that is all there is left alone when it is closed.
  const far = await toMesh(await client.union([hollow, await block([4, 14.5, 9], [6.5, 24, 11.5])]));
  const farPainted = await run({ state: 'recess' }, {}, far), farClosed = await run({ state: 'fill' }, {}, far);
  assert.deepEqual([farPainted.stats.parts, farPainted.info.loose], [2, undefined], JSON.stringify(farPainted.info));
  assert.equal((farClosed.info as unknown as { alreadyShut: number }).alreadyShut, 1, JSON.stringify(farClosed.info));
  // Glass under the mirror's head, clear of its foot, is sunk like the rest.
  const paintedSolid = await client.solid(Float64Array.from(painted.r.positions), painted.r.indices);
  assert.ok((await client.info(await client.intersect([paintedSolid, await block([3.1, 14.75, 8.2], [3.5, 15.1, 8.5])]))).volume < 0.003, 'sunk under the head');
  // Sunk deeper than the wall is thick: the pane still hangs on the wall, and nothing opens up.
  const deep = await run({ state: 'recess' }, { recess: 1 }, plain);
  assert.deepEqual([deep.stats.parts, deep.stats.openEdges], [2, 0]);
  // Opened: the mirror that stood on the glass alone is named, though the hollow opens up too.
  const opened = await run({}, {}, withMirror);
  assert.equal(opened.info.loose?.length, 1, JSON.stringify(opened.info));
  assert.ok(opened.info.warnings.some((w) => /loose piece/.test(w)));
  // A flush seat deeper than the wall, eased at its sharp corners: no way through beside the glass.
  const flush = await run({ rebate: true, thick: 1, overlap: 1.5 }, { relief: 0.5 }, plain);
  const after = await client.solid(Float64Array.from(flush.r.positions), flush.r.indices);
  for (const [x, z] of [[-10.45, 4.55], [10.45, 4.55], [-10.45, 15.45], [10.45, 15.45]] as const) {
    const col = await client.intersect([after, await block([x - 0.05, 10, z - 0.05], [x + 0.05, 16, z + 0.05])]);
    assert.ok((await client.info(col)).volume > 0.004, `wall left behind the corner at ${x}, ${z}`);
  }
  // An outline the body has moved away from is named, and changes nothing.
  for (const state of ['open', 'recess', 'fill']) {
    const off = await run({ state, points: ring.map((q) => [q[0], 22, q[2]]) }, {}, plain);
    assert.ok(off.info.warnings.some((w) => /not on the body/.test(w)), state + JSON.stringify(off.info));
    assert.equal(off.r.indices.length, plain.indices.length);
  }
});

test('Windows: a corner up on a wing opens with the rest; over a solid lump it stays, and that is said', { skip: !built && 'engine not built' }, async () => {
  const block = (lo: [number, number, number], hi: [number, number, number]) => client.solid(box(lo, hi).positions, box(lo, hi).triangles);
  // A closed box, its walls 1 mm; at one corner of the window in its top the skin climbs up to a wing.
  const rise = (x: number, y: number) => Math.max(0, 8 * (1 - (20 - x) / 16 - (12 - y) / 10));
  const wing = (down: number) => client.hulls(Float64Array.from([[4, 12], [20, 12], [20, 2]].flatMap(([x, y]) => [x!, y!, 15, x!, y!, 20 + rise(x!, y!) - down])), Uint32Array.from([0]));
  const outer = await client.union([await block([-30, -15, 0], [30, 15, 20]), ...(await wing(0))]), inside = await block([-29, -14, 1], [29, 14, 19]);
  const toMesh = async (s: number) => {
    const m = await client.mesh(s);
    return { positions: Float32Array.from(m.positions), indices: m.triangles };
  };
  const corners = [[-15, -9], [15, -9], [15, 9], [-15, 9]], ring = corners.flatMap(([x, y], i) => { const [u, v] = corners[(i + 1) % 4] as [number, number]; return Array.from({ length: 30 }, (_, k) => [x! + ((u - x!) * k) / 30, y! + ((v - y!) * k) / 30]); }).map(([x, y]) => [x!, y!, 20 + rise(x!, y!)]);
  assert.ok(rise(15, 9) > 2.5);
  const run = async (body: Body) => {
    const r = await client.step('windows', { outlines: [{ id: 's', name: 'Screen', points: ring, normal: [0, 0, 1], state: 'open', kind: 'inside' }], minWall: 0.6 }, [], body), solid = await client.solid(Float64Array.from(r.positions), r.indices);
    return { info: r.info as unknown as { cut: number; warnings: string[] }, left: (await client.info(await client.intersect([solid, await block([13, 7, 15], [14.6, 8.6, 40])]))).volume };
  };
  const skin = await run(await toMesh(await client.subtract(outer, [await client.union([inside, ...(await wing(1.3))])])));
  assert.ok(skin.info.cut === 1 && skin.left < 0.01, JSON.stringify(skin));
  assert.deepEqual(skin.info.warnings, []);
  const lump = await run(await toMesh(await client.subtract(outer, [inside])));
  assert.ok(lump.left > 1 && lump.info.warnings.some((w) => /^Screen: /.test(w)), JSON.stringify(lump));
});

test('Clear parts: made from the cut, they never run into the body, for every glass kind', { skip: !built && 'engine not built' }, async () => {
  // The hollow box from the window test, with the window drawn on the +y side.
  const outer = await client.solid(box([-30, -15, 0], [30, 15, 20]).positions, box([-30, -15, 0], [30, 15, 20]).triangles);
  const inner = await client.solid(box([-29, -14, 1], [29, 14, 19]).positions, box([-29, -14, 1], [29, 14, 19]).triangles);
  const m = await client.mesh(await client.subtract(outer, [inner]));
  const body = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const rect = (x0: number, x1: number, z0: number, z1: number, y: number) => {
    const p: number[][] = [];
    for (let i = 0; i < 8; i++) p.push([x0 + ((x1 - x0) * i) / 8, y, z0]);
    for (let i = 0; i < 4; i++) p.push([x1, y, z0 + ((z1 - z0) * i) / 4]);
    for (let i = 0; i < 8; i++) p.push([x1 - ((x1 - x0) * i) / 8, y, z1]);
    for (let i = 0; i < 4; i++) p.push([x0, y, z1 - ((z1 - z0) * i) / 4]);
    return p;
  };
  for (const [kind, extra] of [['inside', {}], ['top', { overlap: 1.5 }], ['flush', { overlap: 1.5, rebate: true, thick: 0.6 }], ['setin', { overlap: 1.5, rebate: true, thick: 0.6 }]] as const) {
    const outline = { id: 'd', name: 'Door', points: rect(-8, 8, 6, 14, 15), normal: [0, 1, 0], state: 'open', kind, ...extra };
    const params = { outlines: [outline], depth: 3, minWall: 0.6 };
    const cut = await client.step('windows', params, [], body);
    const r = await client.query('clearparts', body, { ...params, clearance: 0.1, lip: 0.6, lipWidth: 0.8 });
    const v = r.value as { fitted: boolean; parts: { name: string }[] };
    assert.ok(v.fitted, kind + ': fitted to the cut body');
    assert.equal(v.parts.length, 1, kind + ': one part');
    const part = await client.solid(Float64Array.from(new Float32Array(r.buffers[0])), new Uint32Array(r.buffers[1]));
    const pv = (await client.info(part)).volume;
    const over = (await client.info(await client.intersect([await client.solid(Float64Array.from(cut.positions), cut.indices), part]))).volume;
    assert.ok(pv > 10, kind + ': a real part: ' + pv);
    assert.ok(over < 0.01, kind + ': no part runs into the body: ' + over);
  }
});

test('Shell in the engine: a solid box becomes 1 mm walls, open underneath (Shell never looks from below); Stepped finds its own openings', { skip: !built && 'engine not built' }, async () => {
  const solid = await client.mesh(await client.solid(box([-30, -15, 0], [30, 15, 20]).positions, box([-30, -15, 0], [30, 15, 20]).triangles));
  const body = { positions: Float32Array.from(solid.positions), indices: solid.triangles };
  const r = await client.step('hollow', { method: 'shell', wall: 1, chassis: null }, [], body);
  const info = r.info as { method: string; native: boolean; outer: number; loose: unknown[] };
  assert.equal(info.method, 'shell');
  assert.ok(info.native);
  assert.equal(info.outer, body.indices.length / 3 - 2, 'the top and the four sides are the outside, not the bottom');
  let v = 0;
  const P = r.positions, T = r.indices;
  for (let k = 0; k < T.length; k += 3) {
    const a = T[k] * 3, b = T[k + 1] * 3, c = T[k + 2] * 3;
    v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  const want = 60 * 30 * 20 - 58 * 28 * 19;
  assert.ok(Math.abs(v - want) < want * 0.1, `1 mm walls: ${v} against ${want}`);
  // Stepped finds its own openings in the engine.
  const stepped = await client.step('hollow', { method: 'stepped', wall: 1 }, [], body);
  assert.equal((stepped.info as { method?: string }).method, 'stepped');
});

test('Shell with its outside laid on the original (as on a dense model): the same 1 mm walls, the outside where it was', { skip: !built && 'engine not built' }, async () => {
  const solid = await client.mesh(await client.solid(box([-30, -15, 0], [30, 15, 20]).positions, box([-30, -15, 0], [30, 15, 20]).triangles));
  const body = { positions: Float32Array.from(solid.positions), indices: solid.triangles };
  const r = await client.step('hollow', { method: 'shell', wall: 1, chassis: null, outside: 'wrap' }, [], body);
  assert.equal((r.info as { outsideLaid?: boolean }).outsideLaid, true);
  const auto = await client.step('hollow', { method: 'shell', wall: 1, chassis: null }, [], body);
  assert.equal((auto.info as { outsideLaid?: boolean }).outsideLaid, false, 'a small model keeps the exact layer');
  let v = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const P = r.positions, T = r.indices;
  for (let k = 0; k < T.length; k += 3) {
    const a = T[k] * 3, b = T[k + 1] * 3, c = T[k + 2] * 3;
    v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) (lo[k] = Math.min(lo[k], P[i + k])), (hi[k] = Math.max(hi[k], P[i + k]));
  const want = 60 * 30 * 20 - 58 * 28 * 19;
  assert.ok(Math.abs(v - want) < want * 0.1, `1 mm walls: ${v} against ${want}`);
  for (const [k, l, h] of [[0, -30, 30], [1, -15, 15], [2, 0, 20]] as const) {
    assert.ok(Math.abs(lo[k] - l) < 0.02 && Math.abs(hi[k] - h) < 0.02, `the outside where it was, axis ${k}: ${lo[k]}..${hi[k]}`);
  }
});

test('The Wrap Hollow: a part set 0.35 mm off the body (a bumper) is joined to it, not left out', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const b = box([-30, -15, 0], [30, 15, 20]), p = box([-34, -8, 2], [-30.35, 8, 5]);
  const body = { positions: Float32Array.from([...b.positions, ...p.positions]), indices: Uint32Array.from([...b.triangles, ...Array.from(p.triangles, (v) => v + 8)]) };
  const r = await client.step('hollow', { method: 'field', wall: 1 }, [], body);
  assert.equal((r.info as { joinedParts?: number }).joinedParts, 1);
  assert.equal(meshStats(r).parts, 1);
  let xlo = Infinity;
  for (let i = 0; i < r.positions.length; i += 3) xlo = Math.min(xlo, r.positions[i]!);
  assert.ok(xlo < -33.9, 'the part is kept: ' + xlo);
  const apart = await client.step('hollow', { method: 'field', wall: 1, joinGap: 0 }, [], body);
  let xlo2 = Infinity;
  for (let i = 0; i < apart.positions.length; i += 3) xlo2 = Math.min(xlo2, apart.positions[i]!);
  assert.ok(xlo2 > -30.2, 'without joining it is left out: ' + xlo2);
});

test('Classic in the engine: a solid box keeps its own outside, hollowed a wall in and opened underneath', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const solid = await client.mesh(await client.solid(box([-30, -15, 0], [30, 15, 20]).positions, box([-30, -15, 0], [30, 15, 20]).triangles));
  const body = { positions: Float32Array.from(solid.positions), indices: solid.triangles };
  const r = await client.step('hollow', { method: 'classic', wall: 1 }, [], body);
  const info = r.info as { method: string; builtAs?: string };
  assert.equal(info.method, 'classic');
  assert.equal(info.builtAs, 'offset');
  assert.equal(meshStats(r).parts, 1);
  let v = 0;
  const P = r.positions, T = r.indices;
  for (let k = 0; k < T.length; k += 3) {
    const a = T[k] * 3, b = T[k + 1] * 3, c = T[k + 2] * 3;
    v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  const want = 60 * 30 * 20 - 58 * 28 * 19;
  assert.ok(Math.abs(v - want) < want * 0.1, `1 mm walls, open underneath: ${v} against ${want}`);
  // its outside the box's own: every corner of the box is still there
  for (const x of [-30, 30]) for (const y of [-15, 15]) {
    let found = false;
    for (let i = 0; i < P.length; i += 3) if (Math.abs(P[i]! - x) < 1e-4 && Math.abs(P[i + 1]! - y) < 1e-4 && Math.abs(P[i + 2]! - 20) < 1e-4) found = true;
    assert.ok(found, `the corner ${x}, ${y}, 20 kept`);
  }
});

test('The Wrap Hollow: a solid box becomes 1 mm walls, open underneath, its outside where it was', { skip: !built && 'engine not built' }, async () => {
  const solid = await client.mesh(await client.solid(box([-30, -15, 0], [30, 15, 20]).positions, box([-30, -15, 0], [30, 15, 20]).triangles));
  const body = { positions: Float32Array.from(solid.positions), indices: solid.triangles };
  const r = await client.step('hollow', { method: 'field', wall: 1 }, [], body);
  const info = r.info as { method: string; openings: { kind: string }[] };
  assert.equal(info.method, 'field');
  assert.ok(info.openings.some((o) => o.kind === 'underside'), 'the underside is open');
  let v = 0, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const P = r.positions, T = r.indices;
  for (let k = 0; k < P.length; k += 3) for (let a = 0; a < 3; a++) (lo[a] = Math.min(lo[a], P[k + a])), (hi[a] = Math.max(hi[a], P[k + a]));
  for (let k = 0; k < T.length; k += 3) {
    const a = T[k] * 3, b = T[k + 1] * 3, c = T[k + 2] * 3;
    v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
  }
  const want = 60 * 30 * 20 - 58 * 28 * 19;
  assert.ok(Math.abs(v - want) < want * 0.05, `1 mm walls: ${v} against ${want}`);
  assert.deepEqual([...lo, ...hi].map((x) => Math.round(x * 100) / 100 + 0), [-30, -15, 0, 30, 15, 20], 'the outside stays where it was');
});

test('The Wrap Hollow, thin parts: a 0.4 mm ledge stays as modelled, or grows to the wall underneath, its top where it was', { skip: !built && 'engine not built' }, async () => {
  const body0 = await client.solid(box([-30, -15, 0], [30, 15, 20]).positions, box([-30, -15, 0], [30, 15, 20]).triangles);
  const ledge = await client.solid(box([-20, 14, 8], [20, 20, 8.4]).positions, box([-20, 14, 8], [20, 20, 8.4]).triangles);
  const solid = await client.mesh(await client.union([body0, ledge]));
  const body = { positions: Float32Array.from(solid.positions), indices: solid.triangles };
  // the ledge's top and underside, measured where it sticks out (y 16..20)
  const ledgeSpan = (r: { positions: Float32Array }) => {
    let lo = Infinity, hi = -Infinity;
    const P = r.positions;
    for (let k = 0; k < P.length; k += 3) if (P[k + 1] > 16 && Math.abs(P[k]) < 18) (lo = Math.min(lo, P[k + 2])), (hi = Math.max(hi, P[k + 2]));
    return [Math.round(lo * 100) / 100, Math.round(hi * 100) / 100];
  };
  const as = await client.step('hollow', { method: 'field', wall: 1 }, [], body);
  const thick = await client.step('hollow', { method: 'field', wall: 1, thinParts: 'thicken' }, [], body);
  assert.equal((thick.info as { thinParts: string }).thinParts, 'thicken');
  const [aLo, aHi] = ledgeSpan(as), [tLo, tHi] = ledgeSpan(thick);
  assert.ok(Math.abs(aHi - 8.4) < 0.05 && Math.abs(tHi - 8.4) < 0.05, `the top stays: ${aHi}, ${tHi}`);
  assert.ok(Math.abs(aLo - 8) < 0.05, `as modelled, the ledge stays 0.4 mm: underside at ${aLo}`);
  assert.ok(Math.abs(tLo - 7.4) < 0.1, `thickened, the ledge is the wall, 1 mm: underside at ${tLo}`);
});

test('LED lights cut exactly: a pocket and socket inside a hollow box, every kind one closed piece', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const outer = await client.solid(box([-30, -15, 0], [30, 15, 20]).positions, box([-30, -15, 0], [30, 15, 20]).triangles);
  const inner = await client.solid(box([-29, -14, 1], [29, 14, 19]).positions, box([-29, -14, 1], [29, 14, 19]).triangles);
  const m = await client.mesh(await client.subtract(outer, [inner]));
  const body = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const size = (x: { positions: Float32Array }) => { let lo = Infinity, hi = -Infinity; for (let i = 1; i < x.positions.length; i += 3) (lo = Math.min(lo, x.positions[i])), (hi = Math.max(hi, x.positions[i])); return hi - lo; };
  // A taillight on the back face (x = 30), facing back; a lamp outline round it for the whole-lamp kind.
  const lamp = [[30, -4, 6], [30, 4, 6], [30, 4, 12], [30, -4, 12]];
  const base = { at: [30, 0, 9], normal: [1, 0, 0], d: 3, length: 5.5, clearance: 0.1, tube: 1, skin: 0.4, aim: 'ahead' };
  for (const [label, o] of [['spot open', { mode: 'open', shape: 'spot' }], ['spot closed back', { mode: 'open', shape: 'spot', back: 'closed' }], ['spot thin window', { mode: 'window', shape: 'spot' }], ['whole lamp', { mode: 'window', shape: 'lamp', outline: lamp }]] as const) {
    const r = await client.step('lights', { lights: [{ ...base, ...o }] }, [], body);
    const st = meshStats(r);
    assert.equal(st.openEdges, 0, label + ': closed');
    // (A thin window leaves the outer skin whole: it and the inner wall stay two surfaces, as before.)
    assert.equal(st.parts, label.includes('window') || label === 'whole lamp' ? 2 : 1, label + ': its surfaces');
    assert.ok(Math.abs(size(r) - 30) < 1e-3, label + ': nothing reaches out of the body, width ' + size(r));
    assert.equal((r.info as { lights: number }).lights, 1);
  }
  // A light on the side face (y = 15), set to aim ahead, keeps its own facing and stays inside.
  const side = await client.step('lights', { lights: [{ ...base, at: [0, 15, 9], normal: [0, 1, 0], mode: 'open', shape: 'spot' }] }, [], body);
  assert.ok(Math.abs(size(side) - 30) < 1e-3);
  assert.match(JSON.stringify((side.info as { warnings: string[] }).warnings), /faces sideways/);
});

test('Check finds surfaces that cut through each other', { skip: !built && 'engine not built' }, async () => {
  // Two balls pushed halfway into each other: a ring of triangles crosses; one ball alone has none.
  const one = ball(10, 48);
  const two = { positions: Float32Array.from([...one.positions, ...Array.from(one.positions, (x, i) => (i % 3 === 0 ? x + 10 : x))]), indices: Uint32Array.from([...one.indices, ...Array.from(one.indices, (v) => v + one.positions.length / 3)]) };
  assert.equal(((await client.query('check', one)).value as { crossing: number }).crossing, 0);
  const r = await client.query('check', two);
  const crossing = (r.value as { crossing: number }).crossing;
  assert.ok(crossing > 20, 'crossing ' + crossing);
  const flags = new Uint8Array(r.buffers[1]);
  assert.equal(flags.length, two.indices.length / 3);
  assert.equal(flags.reduce((s, x) => s + x, 0), crossing);
});

test('Check and the openings list in the engine: the same as before; the symmetry report finds the plane', { skip: !built && 'engine not built' }, async () => {
  const { checkModel }: typeof import('../src/geometry/repair.ts') = require('../src/geometry/repair.ts');
  const { symmetryReport }: typeof import('../src/geometry/symmetry.ts') = require('../src/geometry/symmetry.ts');
  const holed = (await client.step('delete', { faces: [100, 30, 1500, 200], patch: 'open' }, [], ball(40, 64)));
  const speck = box([30, 0, 0], [30.05, 0.05, 0.05]);
  const n0 = holed.positions.length / 3;
  const mesh = { positions: Float32Array.from([...holed.positions, ...speck.positions]), indices: Uint32Array.from([...holed.indices, ...speck.triangles.map((v) => v + n0)]) };
  const a = checkModel(mesh);
  const r = await client.query('check', mesh);
  // (The engine adds the cut-through count, Anvil 2.0: compared apart.)
  const { crossing, ...rest } = r.value as { crossing: number };
  assert.equal(crossing, 0);
  assert.deepStrictEqual({ ...rest, partOf: [...new Int32Array(r.buffers[0])] }, { ...a, partOf: [...a.partOf] });
  const oa = listOpenings(mesh);
  const ro = await client.query('openings', mesh);
  const all = new Float32Array(ro.buffers[0]);
  let at = 0;
  assert.deepStrictEqual(
    (ro.value as { edges: number }[]).map((o) => ({ ...o, points: [...all.slice(at, (at += o.edges * 3))] })),
    oa.map((o) => ({ ...o, points: [...o.points] })),
  );
  // The symmetry report (Anvil 2.0: the best mirror plane, turned and tilted too).
  // The bumpy ball is not mirror-symmetric: no turn or tilt is made up for it.
  const sym = (await client.query('symmetry', ball())).value as { best: number; turn: number; tilt: number; atBest: { most: number } };
  assert.ok(sym.turn === 0 && sym.tilt === 0, JSON.stringify(sym));
  assert.ok(sym.atBest.most <= symmetryReport(ball()).atBest.most * 1.05);
});

test('Stretch (Anvil 2.0): the length goes where the body is plainest, the ends stay; the wings widen alone', { skip: !built && 'engine not built' }, async () => {
  // A side panel 80 mm long, 20 high, in 0.5 mm columns: plain, except a run of
  // creases across it (a door edge, a pillar) between x -10 and -5.
  const nx = 161,
    nz = 21;
  const positions = new Float32Array(nx * nz * 3);
  for (let i = 0; i < nx; i++)
    for (let k = 0; k < nz; k++) {
      const x = -40 + i * 0.5,
        v = 3 * (i * nz + k);
      positions[v] = x;
      positions[v + 1] = x >= -10 && x <= -5 ? (i % 2 ? 0.4 : -0.4) : 0;
      positions[v + 2] = k;
    }
  const idx: number[] = [];
  for (let i = 0; i + 1 < nx; i++)
    for (let k = 0; k + 1 < nz; k++) {
      const a = i * nz + k;
      idx.push(a, a + nz, a + 1, a + 1, a + nz, a + nz + 1);
    }
  const panel = { positions, indices: Uint32Array.from(idx) };
  const xAt = (m: { positions: Float32Array }, i: number) => m.positions[3 * (i * nz)]!;
  const run = (where: string) => client.step('stretch', { axis: 'x', amount: 10, from: -30, to: 30, where }, [], panel);
  const plain = await run('plain'),
    even = await run('even');
  for (const m of [plain, even]) {
    assert.equal(xAt(m, 0), -40, 'ahead of the zone stays');
    assert.ok(Math.abs(xAt(m, nx - 1) - 50) < 1e-4, 'behind the zone moves by the full amount');
  }
  // The creased run (columns 60 to 70) grows far less where the body is plainest.
  const grew = (m: { positions: Float32Array }) => xAt(m, 70) - xAt(m, 60) - 5;
  assert.ok(grew(plain) < grew(even) * 0.6, `creases grew ${grew(plain).toFixed(3)} against ${grew(even).toFixed(3)}`);
  assert.ok((plain.info as { mostTo: number }).mostTo > -5 || (plain.info as { mostFrom: number }).mostFrom > -5);
  // A step from Anvil 1 (no "where") is handed back to the page.
  assert.equal(((await client.step('stretch', { axis: 'x', amount: 10, from: -30, to: 30 }, [], panel)).info as { fallback?: boolean } | undefined)?.fallback, true);
  // Widen the wings: a box car with an arch at x -20; its roof and its middle stay.
  const b = box([-40, -10, 0], [40, 10, 20]);
  const car = { positions: Float32Array.from(b.positions), indices: b.triangles };
  const w = await client.step('stretch', { axis: 'y', amount: 4, widen: 'wings', arches: [{ x: -40, width: 10, top: 8 }] }, [], car);
  const y = (m: { positions: Float32Array }, i: number) => m.positions[3 * i + 1]!;
  // Corner 0 (x -40, y -10, z 0) is low at the arch: out by 2. Corner 4 (z 20) is the roof: stays.
  assert.ok(Math.abs(y(w, 0) + 12) < 1e-4, 'low corner at the arch ' + y(w, 0));
  assert.ok(Math.abs(y(w, 4) + 10) < 1e-4, 'roof corner ' + y(w, 4));
  assert.ok(Math.abs(y(w, 1) + 10) < 1e-4, 'far from the arch ' + y(w, 1));
  const mid = await client.step('stretch', { axis: 'y', amount: 4, widen: 'middle' }, [], car);
  assert.ok(Math.abs(y(mid, 0) + 12) < 1e-4 && Math.abs(y(mid, 7) - 12) < 1e-4, 'the sides move out by half each');
});

test('Tyres (Anvil 2.0): each tyre measured against the body; the largest that fits; the lowest ride that clears', { skip: !built && 'engine not built' }, async () => {
  // A body: a slab 10 mm thick from z 12 to 22, 40 wide; its bottom 12 above
  // its lowest point, a small block on the floor line (z 0) far from the wheels.
  const slab = box([-40, -20, 12], [40, 20, 22]),
    foot = box([-2, -1, 0], [2, 1, 1]);
  const positions = Float32Array.from([...slab.positions, ...foot.positions]);
  const indices = Uint32Array.from([...slab.triangles, ...Array.from(foot.triangles, (v) => v + 8)]);
  const mesh = { positions, indices };
  // Tyres 10 across under the slab: the track 0.5 below the lowest point (z 0), so the tops at 9.5: 2.5 below the slab.
  const pair = { diameter: 10, width: 4, inOut: 15 };
  const chassis = { frontX: -25, wheelbase: 50, clearance: 0.5, front: pair, rear: pair };
  const check = (await client.query('tyrefit', mesh, { mode: 'check', chassis, gap: 0.5 })).value as { gaps: { gap: number; where: string }[] };
  assert.equal(check.gaps.length, 4);
  for (const g of check.gaps) assert.ok(Math.abs(g.gap - 2.5) < 0.05 && /above/.test(g.where), JSON.stringify(g));
  // Largest: the tops come up to 0.5 under the slab: diameter 12 (the cap, 16, is not reached).
  const big = (await client.query('tyrefit', mesh, { mode: 'largest', chassis, gap: 0.5 })).value as { front: { diameter: number; width: number; inOut: number } };
  assert.ok(Math.abs(big.front.diameter - 12) < 0.02, 'diameter ' + big.front.diameter);
  // The width stays as set.
  assert.ok(big.front.width === 4 && big.front.inOut === 15, JSON.stringify(big.front));
  // The model's own wheel (a box in the tyre's room) is left out of the measure.
  const wheel = box([-28, -17, 0.6], [-22, -13, 8]);
  const withWheel = { positions: Float32Array.from([...positions, ...wheel.positions]), indices: Uint32Array.from([...indices, ...Array.from(wheel.triangles, (v) => v + 16)]) };
  const again = (await client.query('tyrefit', withWheel, { mode: 'check', chassis, gap: 0.5 })).value as { gaps: { gap: number }[] };
  assert.ok(Math.abs(again.gaps[0]!.gap - 2.5) < 0.05, 'own wheel left out ' + again.gaps[0]!.gap);
  // Lowest: tyres 12.5 across; the body comes down until they are 0.5 under the slab, at a ride of 1.0.
  const low = (await client.query('tyrefit', mesh, { mode: 'lowest', chassis: { ...chassis, front: { ...pair, diameter: 12.5 }, rear: { ...pair, diameter: 12.5 } }, gap: 0.5 })).value as { clearance: number };
  assert.ok(Math.abs(low.clearance - 1) < 0.01, 'ride ' + low.clearance);
});

test('Text, stamps and panel lines (Anvil 2.0): exact, square-edged, the wall kept behind', { skip: !built && 'engine not built' }, async () => {
  // A hollow box: walls 1 thick, the top at z 10 (outside) and 9 (inside).
  const outer = box([-20, -10, 0], [20, 10, 10]), inner = box([-19, -9, 1], [19, 9, 9]);
  const positions = Float32Array.from([...outer.positions, ...inner.positions]);
  const indices = Uint32Array.from([...outer.triangles, ...Array.from(inner.triangles, (_v, i) => inner.triangles[i - (i % 3) + [0, 2, 1][i % 3]]! + 8)]);
  const hollow = { positions, indices };
  const square = [[-2, -2], [2, -2], [2, 2], [-2, 2]];
  const text = (mode: string, depth: number, extra = {}) => client.step('text', { texts: [{ at: [0, 0, 10], normal: [0, 0, 1], up: [1, 0, 0], polys: [square], mode, depth }], minWall: 0.5, ...extra }, [], hollow);
  // Raised 0.3: 16 x 0.3 more, its top at 10.3, its sides square.
  const up = await text('raise', 0.3);
  assert.ok(Math.abs((up.info as { volume: number }).volume - 4.8) < 0.05, JSON.stringify(up.info));
  let top = -Infinity;
  for (let i = 2; i < up.positions.length; i += 3) top = Math.max(top, up.positions[i]!);
  assert.ok(Math.abs(top - 10.3) < 1e-3, 'top ' + top);
  // Cut 0.8 into a 1 mm wall: the backing (the outline grown by 0.5, from 0.4 to 1.3 down) keeps 0.5 behind the cut.
  const cut = await text('cut', 0.8);
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const st = meshStats(cut);
  assert.equal(st.openEdges, 0);
  // Looking up from inside the box under the letter: the backing at 8.7, then the cut's floor at 9.2.
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const cast = rayCaster(cut.positions, cut.indices);
  const first = cast([0.3, 0.2, 5], [0, 0, 1]);
  assert.ok(Math.abs(5 + first - 8.7) < 0.02, 'inside under the cut ' + (5 + first));
  const floor = cast([0.3, 0.2, 12], [0, 0, -1]);
  assert.ok(Math.abs(12 - floor - 9.2) < 0.02, 'the cut floor ' + (12 - floor));
  // A chamfered raised square: less than the sharp one (its top edge taken off).
  const ch = await text('raise', 0.3, { edges: 'chamfer', edgeSize: 0.2 });
  const vc = (ch.info as { volume: number }).volume;
  assert.ok(vc < 4.8 && vc > 4.0, 'chamfered ' + vc);
  // Panel lines: a groove line across the top, cut V 0.4 wide, 0.4 deep: 0.08 a mm, 30 mm long.
  const points = Array.from({ length: 151 }, (_, i) => [-15 + i * 0.2, 0, 10, 0, 0, 1]);
  const pl = await client.step('panellines', { points, spacing: 0.2, depth: 0.4, width: 0.4, profile: 'v', backing: false }, [], hollow);
  const v = (pl.info as { volume: number }).volume;
  assert.ok(v < -2.2 && v > -2.8, 'groove volume ' + v);
  // A body that is not closed is handed back.
  const open = { positions: outer.positions.length ? Float32Array.from(outer.positions) : positions, indices: Uint32Array.from(outer.triangles.slice(3)) };
  assert.equal(((await client.step('text', { texts: [{ at: [0, 0, 10], normal: [0, 0, 1], polys: [square], mode: 'raise', depth: 0.3 }] }, [], open)).info as { fallback?: boolean } | undefined)?.fallback, true);
});

test('Cuts (Anvil 2.0): exact slice with a lap joint and pins, a part found by its neck and cut off, a line cut', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A hollow box, walls 2 thick, open underneath? No: closed all round, 40 x 20 x 10.
  const outer = box([-20, -10, 0], [20, 10, 10]), inner = box([-18, -8, 2], [18, 8, 8]);
  const flip = (t: Uint32Array) => Array.from(t, (_v, i) => t[i - (i % 3) + [0, 2, 1][i % 3]]!);
  const hollow = { positions: Float32Array.from([...outer.positions, ...inner.positions]), indices: Uint32Array.from([...outer.triangles, ...flip(inner.triangles).map((v) => v + 8)]) };
  const plane = { planeN: [1, 0, 0], planeC: 0, axisIndex: 0 };
  // Keep one side, closed: half the volume of the walls.
  const half = await client.step('slice', { ...plane, keep: 'below', cap: true }, [], hollow);
  const st = meshStats(half);
  assert.equal(st.openEdges, 0);
  // Both, lap: two closed pieces; the lower one longer by the lip.
  const lap = await client.step('slice', { ...plane, keep: 'both', gap: 5, joint: 'lap', wall: 2, lapDepth: 2, clearance: 0.15 }, [], hollow);
  assert.equal(meshStats(lap).parts, 2);
  assert.equal(meshStats(lap).openEdges, 0);
  let lowMaxX = -Infinity;
  for (let i = 0; i < lap.positions.length; i += 3) if (lap.positions[i]! < 4) lowMaxX = Math.max(lowMaxX, lap.positions[i]!);
  assert.ok(Math.abs(lowMaxX - 2) < 0.01, 'lip reaches 2 past the cut: ' + lowMaxX);
  // Both, pins: 3 pins placed.
  const pins = await client.step('slice', { ...plane, keep: 'both', gap: 5, joint: 'pins', pins: 3, pinDiameter: 0.8, pinLength: 1.5, clearance: 0.15 }, [], hollow);
  assert.equal((pins.info as { pins: number }).pins, 3);
  assert.equal(meshStats(pins).openEdges, 0);
  // Open: the cut faces taken away.
  const open = await client.step('slice', { ...plane, keep: 'below', cap: false }, [], hollow);
  assert.ok(meshStats(open).openEdges > 0);
  // A knob on a slab, joined by a thin neck: found and cut off.
  const slab = box([-20, -20, 0], [20, 20, 4]), neck = box([-1, -1, 4], [1, 1, 8]), knob = box([-4, -4, 8], [4, 4, 12]);
  const hs = [];
  for (const p of [slab, neck, knob]) hs.push(await client.solid(p.positions, p.triangles));
  const m = await client.mesh(await client.union(hs));
  const joined = { positions: Float32Array.from(m.positions), indices: m.triangles };
  {
    const found = (await client.query('neck', joined, { at: [0, 0, 12], normal: [0, 0, 1] })).value as { at: number[]; normal: number[]; up: number[]; w: number; h: number; error?: string };
    assert.ok(!found.error, JSON.stringify(found));
    assert.ok(found.at[2]! > 4 && found.at[2]! < 8.5, 'the cut in the neck: ' + JSON.stringify(found.at));
    const cut = await client.step('cutoff', { cuts: [found] }, [], joined);
    let top = -Infinity;
    for (let i = 2; i < cut.positions.length; i += 3) top = Math.max(top, cut.positions[i]!);
    assert.ok(top < 8.5, 'the knob is gone: top ' + top);
  }
  // A line cut: a closed outline from the top cuts a hole through the box's top and bottom.
  const lc = await client.step('linecut', { regions: [[[-5, -3], [5, -3], [5, 3], [-5, 3]]], axes: [0, 1, 2], keepInside: false, rim: true }, [], hollow);
  assert.equal(meshStats(lc).openEdges, 0);
  assert.ok((lc.info as { removed: number }).removed > 50, JSON.stringify(lc.info));
});

test('Adds (Anvil 2.0): a piece on a curved top sits flush with the gap filled, a fillet, a pocket with the wall behind', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A slab, its top at z 10; a block floating 0.5 above it.
  const slab = box([-20, -20, 0], [20, 20, 10]);
  const body = { positions: Float32Array.from(slab.positions), indices: slab.triangles };
  const block = box([-3, -3, 10.5], [3, 3, 13.5]);
  const piece = { positions: Array.from(block.positions), indices: Array.from(block.triangles) };
  // Without a fill it stays apart (warned); with one, the gap is filled: one piece.
  const apart = await client.step('addpart', { mode: 'add', pieces: [piece] }, [], body);
  assert.ok(((apart.info as { warnings: string[] }).warnings ?? []).length > 0);
  const filled = await client.step('addpart', { mode: 'add', pieces: [piece], seat: { dir: [0, 0, -1], maxGap: 1, grid: 0.1 } }, [], body);
  assert.equal(meshStats(filled).parts, 1);
  const v = (filled.info as { volume: number }).volume;
  assert.ok(Math.abs(v - 36 * 3.5) < 2, 'the block and its 0.5 fill: ' + v);
  // A gap wider than maxGap is not filled.
  const far = await client.step('addpart', { mode: 'add', pieces: [piece], seat: { dir: [0, 0, -1], maxGap: 0.2, grid: 0.1 } }, [], body);
  assert.ok(meshStats(far).parts === 2);
  // A fillet adds a little round the foot.
  const sitting = box([-3, -3, 9.5], [3, 3, 13.5]);
  const plain = await client.step('addshape', { mode: 'add', pieces: [{ positions: Array.from(sitting.positions), indices: Array.from(sitting.triangles) }] }, [], body);
  const round = await client.step('addshape', { mode: 'add', pieces: [{ positions: Array.from(sitting.positions), indices: Array.from(sitting.triangles) }], fillet: 0.8 }, [], body);
  const extra = (round.info as { volume: number }).volume - (plain.info as { volume: number }).volume;
  // A 0.8 fillet round a 24 mm foot: about 24 × 0.8² × (1 − π/4) ≈ 3.3 mm³.
  assert.ok(extra > 1.5 && extra < 6, 'fillet volume ' + extra);
  assert.equal(meshStats(round).parts, 1);
  // A pocket 1 deep from a tall cutter, with the wall kept behind: only 1 deep is taken.
  const tall = box([-3, -3, 5], [3, 3, 15]);
  const pocket = await client.step('addshape', { mode: 'cut', pieces: [{ positions: Array.from(tall.positions), indices: Array.from(tall.triangles) }], pocket: { dir: [0, 0, -1], depth: 1, minWall: 0.5 } }, [], body);
  assert.ok(Math.abs((pocket.info as { volume: number }).volume + 36) < 1.5, 'pocket volume ' + (pocket.info as { volume: number }).volume);
});

test('Change (Anvil 2.0): the outline warp lands its point and keeps its pins; an exact raise and sink', { skip: !built && 'engine not built' }, async () => {
  const b = box([-20, -10, 0], [20, 10, 10]);
  // A finer box: a bent face needs corners to bend.
  const grid: number[] = [], tri: number[] = [];
  const n = 41;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) grid.push(-20 + (40 * i) / (n - 1), -10 + (20 * j) / (n - 1), 10);
  for (let i = 0; i + 1 < n; i++) for (let j = 0; j + 1 < n; j++) { const a = i * n + j; tri.push(a, a + n, a + 1, a + 1, a + n, a + n + 1); }
  const sheet = { positions: Float32Array.from(grid), indices: Uint32Array.from(tri) };
  const w = await client.step('bodyshape', { handles: [{ from: [0, 0, 10], to: [0, 0, 12] }], reach: 6, pins: [[10, 0, 10]] }, [], sheet);
  const at = (x: number, y: number) => { const k = 3 * (Math.round(((x + 20) * (n - 1)) / 40) * n + Math.round(((y + 10) * (n - 1)) / 20)); return w.positions[k + 2]!; };
  assert.ok(Math.abs(at(0, 0) - 12) < 1e-3, 'the point lands: ' + at(0, 0));
  assert.ok(Math.abs(at(10, 0) - 10) < 1e-3, 'the pin stays: ' + at(10, 0));
  assert.ok(Math.abs(at(-19, 9) - 10) < 0.01, 'far away nothing moves');
  // Raise and sink a patch of a closed box's top, exactly.
  const body = { positions: Float32Array.from(b.positions), indices: b.triangles };
  const area = [-5, -5, 10, 5, -5, 10, 5, 5, 10, -5, -5, 10, 5, 5, 10, -5, 5, 10];
  // (The box's top is two big triangles: the patch is not on them, so nothing to find.)
  const top = box([-20, -10, 0], [20, 10, 10]);
  void top;
  const fine = await client.step('raise', { area: [-20, -10, 10, 20, -10, 10, 20, 10, 10, -20, -10, 10, 20, 10, 10, -20, 10, 10], by: 0.5, soft: 0 }, [], body);
  assert.ok(Math.abs((fine.info as { volume: number }).volume - 800 * 0.5) < 15, 'the whole top up 0.5: ' + (fine.info as { volume: number }).volume);
  const sunk = await client.step('raise', { area: [-20, -10, 10, 20, -10, 10, 20, 10, 10, -20, -10, 10, 20, 10, 10, -20, 10, 10], by: -0.5, soft: 0 }, [], body);
  assert.ok(Math.abs((sunk.info as { volume: number }).volume + 800 * 0.5) < 15, 'the whole top down 0.5: ' + (sunk.info as { volume: number }).volume);
  void area;
  // A soft edge is the step's own code.
  assert.equal(((await client.step('raise', { area, by: 0.5, soft: 1 }, [], body)).info as { fallback?: boolean } | undefined)?.fallback, true);
});

test('Measure along the surface (Anvil 2.0): over the edge of a box, longer than the straight line', { skip: !built && 'engine not built' }, async () => {
  // A finely made box: 20 wide, 10 high; from the middle of its top to the middle of a side.
  const hs: number[] = [];
  const b = box([-10, -10, 0], [10, 10, 10]);
  const solid = await client.solid(b.positions, b.triangles);
  void hs;
  const m = await client.mesh(solid);
  const mesh = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const r = await client.query('along', mesh, { from: [-10, -10, 10], to: [10, 10, 0] });
  const v = r.value as { length: number; straight: number };
  // Over the corners: at least as long as the straight line through the box.
  assert.ok(v.length >= v.straight - 1e-6, JSON.stringify(v));
  const same = await client.query('along', mesh, { from: [-10, -10, 10], to: [10, -10, 10] });
  assert.ok(Math.abs((same.value as { length: number }).length - 20) < 1e-6, 'along one edge: ' + JSON.stringify(same.value));
});

test('Wrap Hollow: a model that is already a thin shell is built the Scan way; a solid one is wrapped', { skip: !built && 'engine not built' }, async () => {
  const outer = box([-20, -10, 0], [20, 10, 10]), inner = box([-19.7, -9.7, 0.3], [19.7, 9.7, 9.7]);
  const flip = (t: Uint32Array) => Array.from(t, (_v, i) => t[i - (i % 3) + [0, 2, 1][i % 3]]!);
  const thin = { positions: Float32Array.from([...outer.positions, ...inner.positions]), indices: Uint32Array.from([...outer.triangles, ...flip(inner.triangles).map((v) => v + 8)]) };
  const a = await client.step('hollow', { method: 'field', wall: 1 }, [], thin);
  assert.equal((a.info as { builtAs?: string }).builtAs, 'scan');
  assert.ok((a.info as { thinShare: number }).thinShare > 0.9);
  const solid = { positions: Float32Array.from(outer.positions), indices: outer.triangles };
  const b = await client.step('hollow', { method: 'field', wall: 1 }, [], solid);
  assert.equal((b.info as { builtAs?: string }).builtAs, undefined);
  const c = await client.step('hollow', { method: 'field', wall: 1, thinShell: 'wrap' }, [], thin);
  assert.equal((c.info as { builtAs?: string }).builtAs, undefined);
});

test('Stepped Hollow on the Wrap wall: an opening handed over is cut exactly through the side wall', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const b = box([-20, -10, 0], [20, 10, 10]);
  const solid = { positions: Float32Array.from(b.positions), indices: b.triangles };
  const vol = (m: { positions: Float32Array; indices: Uint32Array }) => {
    let v = 0;
    const P = m.positions, I = m.indices;
    for (let f = 0; f < I.length; f += 3) {
      const a = I[f]! * 3, c = I[f + 1]! * 3, d = I[f + 2]! * 3;
      v += (P[a]! * (P[c + 1]! * P[d + 2]! - P[c + 2]! * P[d + 1]!) - P[a + 1]! * (P[c]! * P[d + 2]! - P[c + 2]! * P[d]!) + P[a + 2]! * (P[c]! * P[d + 1]! - P[c + 1]! * P[d]!)) / 6;
    }
    return v;
  };
  const wrap = await client.step('hollow', { method: 'field', wall: 1 }, [], solid);
  // A side window 10 x 4 in the +y wall, seen from that side, cut just through the wall.
  const blocks = [{ kind: 'side window', r: [1, 0, 0], u: [0, 0, 1], d: [0, -1, 0], origin: [-5, 12, 3], h: 0.2, from: 0, mouth: 3, guard: [], parts: [{ deep: 4, loops: [[[0, 0], [10, 0], [10, 4], [0, 4]]] }] }];
  const r = await client.step('hollow', { method: 'stepped', wall: 1, blocks, leftOut: 0 }, [], solid);
  const info = r.info as { builtOn: string; blockLeft: number; openings: Record<string, number> };
  assert.equal(info.builtOn, 'wrap');
  assert.equal(info.blockLeft, 0);
  assert.equal(info.openings['side window'], 1);
  assert.equal(meshStats(r).openEdges, 0);
  assert.equal(meshStats(r).parts, 1);
  const gone = vol(wrap) - vol(r);
  assert.ok(gone > 35 && gone < 60, 'the window taken out of the 1 mm wall: ' + gone);
});

test('Masking tape in the Wrap and Classic Hollows: under the tape the model stays solid, as it was', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const b = box([-20, -10, 0], [20, 10, 10]);
  const solid = { positions: Float32Array.from(b.positions), indices: b.triangles };
  const tape = [{ at: [0, 0, 10] as [number, number, number], r: 4 }];
  const vol = (m: { positions: Float32Array; indices: Uint32Array }) => {
    let v = 0;
    const P = m.positions, I = m.indices;
    for (let f = 0; f < I.length; f += 3) {
      const a = I[f]! * 3, c = I[f + 1]! * 3, d = I[f + 2]! * 3;
      v += (P[a]! * (P[c + 1]! * P[d + 2]! - P[c + 2]! * P[d + 1]!) - P[a + 1]! * (P[c]! * P[d + 2]! - P[c + 2]! * P[d]!) + P[a + 2]! * (P[c]! * P[d + 1]! - P[c + 1]! * P[d]!)) / 6;
    }
    return v;
  };
  for (const method of ['field', 'classic']) {
    const plain = await client.step('hollow', { method, wall: 1 }, [], solid);
    const taped = await client.step('hollow', { method, wall: 1 }, tape, solid);
    // the half ball under the tape (134 mm³) stays solid, less the 1 mm wall already there
    const kept = vol(taped) - vol(plain);
    assert.ok(kept > 60 && kept < 134, method + ': the body kept solid under the tape: ' + kept);
    assert.equal((taped.info as { taped?: number }).taped, 1);
    assert.equal(meshStats(taped).parts, 1);
    assert.equal(meshStats(taped).openEdges, 0);
  }
});

test('Clay Hollow in the engine: a closed box carved to a 1 mm wall all round, its outside unchanged', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const b = box([-20, -10, 0], [20, 10, 10]);
  const solid = { positions: Float32Array.from(b.positions), indices: b.triangles };
  const r = await client.step('hollow', { method: 'clay', wall: 1, blocks: [], inner: [], detailScale: 1 }, [], solid);
  const info = r.info as { method: string; native: boolean; outer: number };
  assert.equal(info.method, 'clay');
  assert.equal(info.native, true);
  assert.equal(meshStats(r).openEdges, 0);
  let v = 0;
  const P = r.positions, I = r.indices;
  for (let f = 0; f < I.length; f += 3) {
    const a = I[f]! * 3, c = I[f + 1]! * 3, d = I[f + 2]! * 3;
    v += (P[a]! * (P[c + 1]! * P[d + 2]! - P[c + 2]! * P[d + 1]!) - P[a + 1]! * (P[c]! * P[d + 2]! - P[c + 2]! * P[d]!) + P[a + 2]! * (P[c]! * P[d + 1]! - P[c + 1]! * P[d]!)) / 6;
  }
  // Closed all round (nothing opens it): a 1 mm wall on all six sides, 8000 - 38*18*8 = 2528 mm3.
  assert.ok(Math.abs(v - 2528) < 60, 'the wall: ' + v);
});

test('Classic Hollow joined in the engine: a loose bit nobody sees is left out, the body kept', { skip: !built && 'engine not built' }, async () => {
  // A hollow box (walls 1) with a small block loose in its hollow.
  const outer = box([-20, -10, 0], [20, 10, 10]), inner = box([-19, -9, 1], [19, 9, 9]), bit = box([-1, -1, 4], [1, 1, 5]);
  const flip = (t: Uint32Array) => Array.from(t, (_v, i) => t[i - (i % 3) + [0, 2, 1][i % 3]]!);
  const mesh = { positions: Float32Array.from([...outer.positions, ...inner.positions, ...bit.positions]), indices: Uint32Array.from([...outer.triangles, ...flip(inner.triangles).map((v) => v + 8), ...Array.from(bit.triangles, (v) => v + 16)]) };
  const r = await client.step('hollow', { method: 'classicjoin' }, [], mesh);
  const info = r.info as { joined: boolean; loose: number[] };
  assert.equal(info.joined, true);
  assert.equal(info.loose.length, 1);
  assert.ok(Math.abs(info.loose[0]! - 4) < 1e-6);
});

test('Scan Hollow (Anvil 2.0): a paper-thin closed box thickened inwards to the wall, its outside kept, its underside opened', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A box 40 x 20 x 10 with walls 0.3 thick: a paper-thin shell.
  const outer = box([-20, -10, 0], [20, 10, 10]), inner = box([-19.7, -9.7, 0.3], [19.7, 9.7, 9.7]);
  const flip = (t: Uint32Array) => Array.from(t, (_v, i) => t[i - (i % 3) + [0, 2, 1][i % 3]]!);
  const thin = { positions: Float32Array.from([...outer.positions, ...inner.positions]), indices: Uint32Array.from([...outer.triangles, ...flip(inner.triangles).map((v) => v + 8)]) };
  const r = await client.step('hollow', { method: 'scan', wall: 1 }, [], thin);
  assert.equal(meshStats(r).openEdges, 0);
  let vol = 0;
  const P = r.positions, I = r.indices;
  for (let f = 0; f < I.length; f += 3) {
    const a = I[f]! * 3, b = I[f + 1]! * 3, c = I[f + 2]! * 3;
    vol += (P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) - P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) + P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!)) / 6;
  }
  // Top and sides 1 thick, the underside (it faces only the ground) open for the
  // chassis: 8000 - 38 x 18 x 9 = 1844 (the thin box was 815).
  assert.ok(vol > 1750 && vol < 1950, 'the wall is 1 thick, open underneath: volume ' + vol);
  assert.ok(meshStats(r).parts === 1);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i++) (lo[i % 3] = Math.min(lo[i % 3]!, P[i]!)), (hi[i % 3] = Math.max(hi[i % 3]!, P[i]!));
  for (const [k, a, b] of [[0, -20, 20], [1, -10, 10], [2, 0, 10]] as const) assert.ok(Math.abs(lo[k]! - a) < 0.2 && Math.abs(hi[k]! - b) < 0.2, 'the outside kept: ' + JSON.stringify([lo, hi]));
  // Painted: a stroke of 2 mm on the top's middle, the wall there 2 thick, elsewhere 1.
  const painted = await client.step('hollow', { method: 'scan', wall: 1, strokes: [{ at: [0, 0, 10], radius: 6, wall: 2 }] }, [], thin);
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const cast = rayCaster(painted.positions, painted.indices);
  const wallDown = (x: number) => { const t1 = cast([x, 0, 20], [0, 0, -1]); return cast([x, 0, 20 - t1 - 1e-3], [0, 0, -1]); };
  assert.ok(Math.abs(wallDown(0) - 2) < 0.15, 'painted 2: ' + wallDown(0));
  assert.ok(Math.abs(wallDown(-15) - 1) < 0.15, 'elsewhere 1: ' + wallDown(-15));
  // Close thin seams: still one closed piece, the outside the same.
  const c = await client.step('hollow', { method: 'scan', wall: 1, closeThin: 0.6 }, [], thin);
  assert.equal(meshStats(c).openEdges, 0);
  assert.equal(meshStats(c).parts, 1);
});

test('Floor line (Anvil 2.0): an exact cut, raked, and a floor opened with a lip kept', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A hollow box 40 x 20 x 10, walls 1, closed all round (a body with a floor pan).
  const outer = box([-20, -10, 0], [20, 10, 10]), inner = box([-19, -9, 1], [19, 9, 9]);
  const flip = (t: Uint32Array) => Array.from(t, (_v, i) => t[i - (i % 3) + [0, 2, 1][i % 3]]!);
  const hollow = { positions: Float32Array.from([...outer.positions, ...inner.positions]), indices: Uint32Array.from([...outer.triangles, ...flip(inner.triangles).map((v) => v + 8)]) };
  const lowest = (m: { positions: Float32Array }) => { let z = Infinity, at = 0; for (let i = 2; i < m.positions.length; i += 3) if (m.positions[i]! < z) (z = m.positions[i]!), (at = m.positions[i - 2]!); return [z, at]; };
  // Level, at 0.5: the floor pan's lower half goes, the rest stays closed.
  const lev = await client.step('floor', { mode: 'cut', at: 0.5 }, [], hollow);
  assert.equal(meshStats(lev).openEdges, 0);
  assert.ok(Math.abs(lowest(lev)[0]! - 0.5) < 1e-4);
  // Raked: 0.5 at the front, 2 at the back.
  const rake = await client.step('floor', { mode: 'cut', at: 0.5, atRear: 2 }, [], hollow);
  let zBack = Infinity;
  for (let i = 0; i < rake.positions.length; i += 3) if (rake.positions[i]! > 19.9) zBack = Math.min(zBack, rake.positions[i + 2]!);
  assert.ok(Math.abs(zBack - 2) < 0.05, 'raked to 2 at the back: ' + zBack);
  // A lip of 2: the floor pan opened inside it, up to 3; the sides keep their depth.
  const lip = await client.step('floor', { mode: 'cut', at: 0.2, lip: 2, openTo: 3 }, [], hollow);
  assert.equal(meshStats(lip).openEdges, 0);
  assert.ok((lip.info as { opened: number }).opened > 300, 'the floor opened: ' + JSON.stringify(lip.info));
  let sideLow = Infinity;
  for (let i = 0; i < lip.positions.length; i += 3) if (Math.abs(lip.positions[i + 1]!) > 9.5) sideLow = Math.min(sideLow, lip.positions[i + 2]!);
  assert.ok(Math.abs(sideLow - 0.2) < 1e-3, 'the sides reach down to the line: ' + sideLow);
  // An inside box standing on the floor pan (a front compartment's wall): opening
  // the floor sets it free, so it is left out and listed, and the body stays one piece.
  const sO = await client.solid(Float64Array.from(outer.positions), outer.triangles);
  const sI = await client.solid(Float64Array.from(inner.positions), inner.triangles);
  // A splitter sticking out 4 forward at the very bottom: the front face set back
  // above it keeps its lip (the lip follows the outline at each height, not only
  // the outline at the bottom, which reaches out to the splitter's tip).
  {
    const spl = box([-24, -8, 0], [-19.5, 8, 0.8]);
    const sS = await client.solid(Float64Array.from(spl.positions), spl.triangles);
    const withSplitter = await client.mesh(await client.union([await client.subtract(sO, [sI]), sS]));
    const body = { positions: Float32Array.from(withSplitter.positions), indices: withSplitter.triangles };
    const r = await client.step('floor', { mode: 'cut', at: 0.2, lip: 2, openTo: 3 }, [], body);
    assert.equal(meshStats(r).openEdges, 0);
    let faceLow = Infinity;
    for (let i = 0; i < r.positions.length; i += 3) if (Math.abs(r.positions[i]! + 20) < 1e-3 && Math.abs(r.positions[i + 1]!) < 7) faceLow = Math.min(faceLow, r.positions[i + 2]!);
    assert.ok(faceLow < 0.85, 'the front face above the splitter reaches down to it: ' + faceLow);
  }
  const pil = box([-2, -2, 0.5], [2, 2, 6]);
  const sP = await client.solid(Float64Array.from(pil.positions), pil.triangles);
  const shellH = await client.subtract(sO, [sI]);
  const withBox = await client.mesh(await client.union([shellH, sP]));
  const freed = await client.step('floor', { mode: 'cut', at: 0.2, lip: 2, openTo: 3 }, [], { positions: Float32Array.from(withBox.positions), indices: withBox.triangles });
  assert.equal(meshStats(freed).parts, 1);
  const fi = freed.info as { loose: number[]; looseAt: number[][] };
  assert.equal(fi.loose.length, 1, JSON.stringify(fi));
  assert.ok(Math.abs(fi.looseAt[0]![0]!) < 0.5 && Math.abs(fi.looseAt[0]![1]!) < 0.5);
});

test('Interior (Anvil 2.0): a tray and tub joined to a hollow box, or clip-in with ledges', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  // A hollow box 40 x 20 x 10, walls 1, open underneath (a body over a chassis).
  const outer = box([-20, -10, 0], [20, 10, 10]), inner = box([-19, -9, -1], [19, 9, 9]);
  const s1 = await client.solid(outer.positions, outer.triangles), s2 = await client.solid(inner.positions, inner.triangles);
  const m = await client.mesh(await client.subtract(s1, [s2]));
  const shell = { positions: Float32Array.from(m.positions), indices: m.triangles };
  // The outline as the page finds it: the inside of the walls, along the tray.
  const outline = (gap: number) => [[-10, -9 + gap], [10, -9 + gap], [10, 9 - gap], [-10, 9 - gap]];
  const j = await client.step('interior', { x0: -10, x1: 10, z: 3, thick: 1, mount: 'joined', tub: 2, outline: outline(-0.5) }, [], shell);
  assert.equal(meshStats(j).openEdges, 0);
  assert.equal(meshStats(j).parts, 1);
  const c = await client.step('interior', { x0: -10, x1: 10, z: 3, thick: 1, mount: 'ledges', gap: 0.3, outline: outline(0.3) }, [], shell);
  assert.equal((c.info as { ledges: number }).ledges, 4);
  assert.equal(meshStats(c).parts, 2);
});

test('Smooth (Anvil 2.0): the brush smooths only where it went, a little, keeping the rest', { skip: !built && 'engine not built' }, async () => {
  // A finely divided plate with a ripple on top, closed: the brush at its middle.
  const N = 30, pos: number[] = [], idx: number[] = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) pos.push(i, j, 2 + 0.2 * Math.sin(i * 2) * Math.sin(j * 2));
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = j * (N + 1) + i; idx.push(a, a + 1, a + N + 2, a, a + N + 2, a + N + 1); }
  const plate = { positions: Float32Array.from(pos), indices: Uint32Array.from(idx) };
  const r = await client.step('smooth', { strokes: [{ at: [15, 15, 2], radius: 6 }], strength: 5 }, [], plate);
  let moved = 0, farMoved = 0, most = 0;
  for (let v = 0; v < pos.length / 3; v++) {
    const d = Math.hypot(r.positions[v * 3]! - pos[v * 3]!, r.positions[v * 3 + 1]! - pos[v * 3 + 1]!, r.positions[v * 3 + 2]! - pos[v * 3 + 2]!);
    const far = Math.hypot(pos[v * 3]! - 15, pos[v * 3 + 1]! - 15) > 6;
    if (d > 1e-6) (far ? farMoved++ : moved++), (most = Math.max(most, d));
  }
  assert.ok(moved > 20, 'the brushed part moved: ' + moved);
  assert.equal(farMoved, 0);
  assert.ok(most <= 0.25 + 1e-6, 'never more than the limit: ' + most);
});

test('Make solid in the engine: a hollow shell becomes one closed solid, flat bottom cut exactly', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const { shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const s = shell();
  const m = { positions: Float32Array.from(s.positions), indices: Uint32Array.from(s.indices) };
  const out = await client.step('solid', {}, [], m);
  const st = meshStats(out);
  assert.equal(st.openEdges, 0);
  assert.equal(st.faultyEdges, 0);
  assert.equal(st.parts, 1);
  const v = volume(out);
  assert.ok(Math.abs(v - 100 * 40 * 29.5) < 300, `volume ${v}`);
  const flat = await client.step('solid', { bottom: 10 }, [], m);
  assert.ok(Math.abs(meshStats(flat).bounds.min[2] - 10) < 1e-4);
  assert.ok(Math.abs(volume(flat) - 100 * 40 * 20) < 200, `volume ${volume(flat)}`);
  await assert.rejects(client.step('solid', { bottom: 40 }, [], m), /above the car/);
});

// ---- the review's fixes (Anvil 2.0)

const solidBox = async (lo: number[], hi: number[]) => {
  const b = box(lo, hi);
  const s = await client.mesh(await client.solid(b.positions, b.triangles));
  return { positions: Float32Array.from(s.positions), indices: s.triangles };
};

test('Stepped and Wrap Fine-tune: a closed floor kept, the inside rounded (never thinner)', { skip: !built && 'engine not built' }, async () => {
  const body = await solidBox([-30, -15, 0], [30, 15, 20]);
  // the lowest point over the middle: the roof's inside when the floor is open, the floor when kept
  const lowMiddle = (m: { positions: Float32Array }) => {
    let z = Infinity;
    for (let i = 0; i < m.positions.length; i += 3) if (Math.abs(m.positions[i]!) < 10 && Math.abs(m.positions[i + 1]!) < 5) z = Math.min(z, m.positions[i + 2]!);
    return z;
  };
  const open = await client.step('hollow', { method: 'field', wall: 1 }, [], body);
  const kept = await client.step('hollow', { method: 'field', wall: 1, keepFloor: true }, [], body);
  assert.ok(lowMiddle(open) > 15, 'open underneath: ' + lowMiddle(open));
  assert.ok(lowMiddle(kept) < 0.1, 'the floor kept: ' + lowMiddle(kept));
  const round = await client.step('hollow', { method: 'field', wall: 1, smooth: 1 }, [], body);
  assert.ok(volume(round) > volume(open) + 1, `rounded corners add wall: ${volume(round)} against ${volume(open)}`);
  const lo = meshStats(round).bounds;
  assert.ok(Math.abs(lo.min[0] + 30) < 0.02 && Math.abs(lo.max[2] - 20) < 0.02, 'the outside stays where it was');
});

test('Classic: Fine and Fast detail build on an old shell too (not a settings error)', { skip: !built && 'engine not built' }, async () => {
  const { shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const s = shell();
  const m = { positions: Float32Array.from(s.positions), indices: Uint32Array.from(s.indices) };
  for (const detail of ['fine', 'fast']) {
    const r = await client.step('hollow', { method: 'classic', wall: 1, detail, smooth: 1 }, [], m);
    assert.ok(r.indices.length > 0, detail);
  }
});

test('Hammer: a blow moves the panel, masking tape keeps its part where it is, a broken blow is refused', { skip: !built && 'engine not built' }, async () => {
  const body = await solidBox([-30, -15, 0], [30, 15, 20]);
  const blows = [{ kind: 'in', at: [0, 0, 20], radius: 8, depth: 1 }];
  const hit = await client.step('hammer', { blows }, [], body);
  let deepest = Infinity;
  for (let i = 0; i < hit.positions.length; i += 3) if (Math.hypot(hit.positions[i]!, hit.positions[i + 1]!) < 2) deepest = Math.min(deepest, hit.positions[i + 2]!);
  assert.ok(deepest < 19.5, 'the blow dents the top: ' + deepest);
  const taped = await client.step('hammer', { blows }, [{ at: [0, 0, 20], r: 5 }], body);
  for (let i = 0; i < taped.positions.length; i += 3) {
    const p = [taped.positions[i]!, taped.positions[i + 1]!, taped.positions[i + 2]!];
    if (Math.hypot(p[0], p[1], p[2] - 20) < 4.9 && Math.abs(p[2] - 20) < 1.5) assert.ok(Math.abs(p[2] - 20) < 1e-5, 'under the tape nothing moved: ' + p.join(', '));
  }
  await assert.rejects(client.step('hammer', { blows: [{ kind: 'nonsense', at: [0, 0, 0], radius: 2 }] }, [], body), /damaged/);
});

test('Smooth (brush): masking tape holds its corners; Keep sharp edges holds a box\'s edges', { skip: !built && 'engine not built' }, async () => {
  const m = ball(40, 64);
  const at = [m.positions[m.indices[600 * 3] * 3]!, m.positions[m.indices[600 * 3] * 3 + 1]!, m.positions[m.indices[600 * 3] * 3 + 2]!];
  const strokes = [{ at, radius: 6 }];
  const r = await client.step('smooth', { strokes, strength: 8 }, [{ at, r: 3 }], m);
  for (let v = 0; v < m.positions.length / 3; v++) {
    const p = [m.positions[v * 3]!, m.positions[v * 3 + 1]!, m.positions[v * 3 + 2]!];
    if (Math.hypot(p[0] - at[0], p[1] - at[1], p[2] - at[2]) < 3) for (let k = 0; k < 3; k++) assert.equal(r.positions[v * 3 + k], p[k], 'a taped corner stays');
  }
});

test('Slice, keep both: the cut left open unless Close the cut is on', { skip: !built && 'engine not built' }, async () => {
  const body = await solidBox([-30, -15, 0], [30, 15, 20]);
  const params = { axis: 'z', at: 10, keep: 'both', planeN: [0, 0, 1], planeC: 10, axisIndex: 2, gap: 5 };
  assert.ok(meshStats(await client.step('slice', params, [], body)).openEdges > 0, 'open');
  assert.equal(meshStats(await client.step('slice', { ...params, cap: true }, [], body)).openEdges, 0, 'closed');
});

test('An empty body or a damaged setting is said plainly, and the engine keeps running', { skip: !built && 'engine not built' }, async () => {
  await assert.rejects(client.step('repair', {}, [], { positions: new Float32Array(0), indices: new Uint32Array(0) }), /empty/);
  const body = await solidBox([-30, -15, 0], [30, 15, 20]);
  await assert.rejects(client.step('hollow', { method: 'field', wall: null }, [], body), /missing or damaged/);
  assert.ok((await client.step('hollow', { method: 'field', wall: 1 }, [], body)).indices.length > 0, 'still answering');
});

test('Arch extensions: even on both sides, one closed piece, opened behind; a body without an arch is refused', { skip: !built && 'engine not built' }, async () => {
  const { shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const plain = shell(); // 100 x 40 x 30, a 1 mm wall, open underneath
  const ends = (m: typeof plain, k: number) => Array.from(m.positions).filter((_, i) => i % 3 === k);
  const low = Math.min(...ends(plain, 2)), x0 = Math.min(...ends(plain, 0)) + 25;
  const cut = await client.step('arches', { cuts: [{ x: x0, z: low + 3, r: 10 }], which: ['front'], fine: true }, [], plain);
  const arch = { name: 'front', x: x0, width: 20, top: low + 13 };
  for (const style of ['lip', 'rally', 'box', 'bubble', 'tarmac', 'rivet', 'blister']) {
    const got = await client.step('archflare', { style, width: 4, thick: 1, flange: 1.2, rivets: true, open: true, arches: [{ ...arch, out: 2 }, { ...arch, name: 'rear', x: x0 + 50, on: false, out: 2 }] }, [], cut);
    const info = got.info as { made: { side: string }[]; warnings: string[] };
    assert.equal(info.made.length, 2, style);
    assert.deepEqual(info.warnings, []);
    const y = ends(got, 1), most = Math.max(...y), least = Math.min(...y);
    assert.ok(Math.abs(most - Math.max(...ends(cut, 1)) - 2) < 0.15, `${style}: ${most} out`);
    assert.ok(Math.abs(most + least - Math.max(...ends(cut, 1)) - Math.min(...ends(cut, 1))) < 0.05, `${style}: the same on both sides`);
    // Every edge between two triangles, and the way to the tyre still open.
    const seen = new Map<string, number>(), key = (i: number) => [0, 1, 2].map((k) => got.positions[3 * i + k]).join();
    for (let t = 0; t < got.indices.length; t += 3)
      for (let e = 0; e < 3; e++) {
        const p = key(got.indices[t + e]), q = key(got.indices[t + ((e + 1) % 3)]);
        seen.set(`${p}|${q}`, (seen.get(`${p}|${q}`) ?? 0) + 1), seen.set(`${q}|${p}`, (seen.get(`${q}|${p}`) ?? 0) - 1);
      }
    assert.ok([...seen.values()].every((v) => v === 0), `${style}: closed`);
    assert.ok(!(rayCaster(got.positions, got.indices)([x0 + 0.13, most + 5, low + 9.1], [0, -1, 0]) < 8), `${style}: the opening is free`);
  }
  // Left its own size, moved, and both ends of the fine-tuning.
  const own = await client.step('archflare', { style: 'bubble', foot: 1, shoulder: 1, thick: 1, open: true, arches: [{ ...arch, out: 2, outLeft: 3, band: 4, slide: 0.5, lift: 0.5 }] }, [], cut);
  const oy = ends(own, 1), cy = ends(cut, 1);
  assert.ok(Math.abs(Math.max(...oy) - Math.max(...cy) - 2) < 0.15 && Math.abs(Math.min(...cy) - Math.min(...oy) - 3) < 0.15, 'the left its own');
  // A flare the body already has comes off first: the new, slimmer one stands on the wing, not on the old flare.
  const flared = await client.step('archflare', { style: 'rally', width: 4, flange: 0, thick: 1, open: true, clear: false, arches: [{ ...arch, out: 3 }] }, [], cut);
  const slim = { style: 'tarmac', thick: 1, open: true, arches: [{ ...arch, out: 1, band: 3 }] };
  const off = await client.step('archflare', { ...slim, clear: true }, [], { positions: flared.positions, indices: flared.indices });
  const over = Math.max(...ends(off, 1)) - Math.max(...cy);
  assert.ok(over > 0.5 && over < 1.6, 'the old flare is off: ' + over);
  // Covering the tyres: out to where they need it, measured from the wing itself and not from the old flare that comes off.
  const need = Math.max(...cy) + 2.5;
  const covered = await client.step('archflare', { ...slim, clear: true, arches: [{ ...arch, out: 1, band: 3, cover: need }] }, [], { positions: flared.positions, indices: flared.indices });
  const far = Math.max(...ends(covered, 1));
  assert.ok(far > need - 0.1 && far < need + 0.5, 'the tyre is covered: ' + far + ' for ' + need);
  await assert.rejects(client.step('archflare', { style: 'lip', arches: [{ ...arch, x: x0 + 50, out: 2 }] }, [], cut), /No clear edge/);
});

test('A body whose corners came in split is joined again before a step cuts it, not refused', { skip: !built && 'engine not built' }, async () => {
  const { shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const whole = shell(), P = Array.from(whole.positions), I = Uint32Array.from(whole.indices);
  for (let t = 0; t < I.length; t += 9) {
    const v = I[t] * 3;
    I[t] = P.length / 3;
    P.push(P[v], P[v + 1], P[v + 2]);
  }
  const split = { positions: Float32Array.from(P), indices: I };
  const got = await client.step('unpost', { spots: [{ at: [50, 0, 5], normal: [0, 0, 1] }] }, [], split); // (nothing there: said, not refused)
  assert.deepEqual((got.info as { state: string[] }).state, ['none']);
});

test('Remove axle ends: found in the wheel wells, cut level with their back wall, a hollow body closed there; without them it says so', { skip: !built && 'engine not built' }, async () => {
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const make = async (b: number[][]) => {
    const { positions, triangles } = box(b[0], b[1]);
    return client.solid(positions, triangles);
  };
  // A body with four wheel wells 10 deep, solid or hollow with a 1 mm wall; an axle end 6 long and 6 thick in each.
  const wells = (g: number, z: number) => [-25, 25].flatMap((x) => [-1, 1].map((s) => [[x - 9 - g, s > 0 ? 10 - g : -21, z], [x + 9 + g, s > 0 ? 21 : -10 + g, 12 + g]]));
  for (const hollow of [false, true]) {
    let body = await client.subtract(await make([[-50, -20, 0], [50, 20, 30]]), await Promise.all(wells(0, -1).map(make)));
    if (hollow) body = await client.subtract(body, [await client.subtract(await make([[-49, -19, 1], [49, 19, 29]]), await Promise.all(wells(1, -1).map(make)))]);
    const plain = await client.mesh(body);
    const clean = { positions: Float32Array.from(plain.positions), indices: plain.triangles };
    const shell = (s: number, g: number) => [-25, 25].map((x) => [[x - 3 + g, s > 0 ? (hollow ? 8.5 : 9) : -16 + g, 3 + g], [x + 3 - g, s > 0 ? 16 - g : hollow ? -8.5 : -9, 9 - g]]);
    let full = body;
    // (Added by taking it from the space round the body.)
    const all = await make([[-60, -60, -60], [60, 60, 60]]);
    let space = await client.subtract(all, [full, ...(await Promise.all([1, -1].flatMap((s) => shell(s, 0)).map(make)))]);
    full = await client.subtract(all, [space]);
    if (hollow) full = await client.subtract(full, await Promise.all([1, -1].flatMap((s) => shell(s, 1)).map(make)));
    const m = await client.mesh(full), mesh = { positions: Float32Array.from(m.positions), indices: m.triangles };
    const arches = (await client.query('arches', mesh)).value as { arches: { x: number; width: number; top: number; axle?: boolean }[] };
    assert.deepEqual(arches.arches.map((q) => !!q.axle), [true, true], JSON.stringify(arches));
    const got = await client.step('unaxle', { arches: arches.arches }, [], mesh);
    assert.equal((got.info as { removed: number }).removed, 4);
    const now = rayCaster(got.positions, got.indices);
    for (const x of [-25, 25])
      for (const s of [-1, 1])
        for (const [dx, z] of [[0.1, 6.1], [2.6, 3.4], [-2.4, 8.7]]) assert.ok(Math.abs(now([x + dx, s * 40, z], [0, -s, 0]) - 30) < 0.03, `${hollow ? 'hollow' : 'solid'}: level with the wall at ${x + dx}, ${z}`);
    const again = (await client.query('arches', { positions: got.positions, indices: got.indices })).value as typeof arches;
    assert.ok(again.arches.every((q) => !q.axle));
    await assert.rejects(client.step('unaxle', { arches: arches.arches }, [], clean), /No axle ends/);
  }
});

test('Remove posts: a post of the body goes, wall whole and outside untouched; a loose one is dropped; a miss is said', { skip: !built && 'engine not built' }, async () => {
  const { shell }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const plain = shell(); // 100 x 40 x 30, a 1 mm wall, open underneath
  const type = { kind: 'screw', outer: 5, hole: 1.6, depth: 6, fillet: 1.2 };
  const low = Math.min(...Array.from(plain.positions).filter((_, i) => i % 3 === 2));
  const spots = [[30, 0], [70, 8]];
  const made = await client.step('posts', { type, base: low + 3, gussets: 2, posts: spots.map(([x, y]) => ({ x, y })) }, [], plain);
  assert.ok(!(made.info as { fallback?: boolean }).fallback);
  const under = (m: typeof plain, x: number, y: number) => rayCaster(m.positions, m.indices)([x, y, low - 5], [0, 0, 1]);
  const over = (m: typeof plain, x: number, y: number) => rayCaster(m.positions, m.indices)([x, y, low + 60], [0, 0, -1]);
  const click = ([x, y]: number[]) => ({ at: [x + 2.5, y, low + 6], normal: [1, 0, 0] });
  const gone = await client.step('unpost', { spots: [...spots.map(click), { at: [50, 0, low + 29], normal: [0, 0, -1] }] }, [], made);
  const info = gone.info as { removed: number; state: string[]; warnings: string[] };
  assert.equal(info.removed, 2);
  assert.deepEqual(info.state, ['gone', 'gone', 'none']);
  assert.match(info.warnings.join(), /not on a post/);
  for (const [x, y] of spots)
    for (const [dx, dy] of [[0.13, 0.07], [1.9, 0.21], [-2.9, 0.33], [0.11, 3.3], [6.1, 0.17], [-5.2, -0.2]]) {
      assert.ok(Math.abs(under(gone, x + dx, y + dy) - under(plain, x + dx, y + dy)) < 0.08, `inside at ${dx},${dy}: ${under(gone, x + dx, y + dy)} for ${under(plain, x + dx, y + dy)}`);
      assert.ok(Math.abs(over(gone, x + dx, y + dy) - over(plain, x + dx, y + dy)) < 1e-3, 'the outside stays');
    }
  // A post that is a piece of its own, on a body that need not be closed.
  const b = box([40, -2, low + 2], [44, 2, low + 28]);
  const n = plain.positions.length / 3;
  const open = plain.indices.slice(3); // one triangle missing: not a closed solid
  const two = { positions: Float32Array.from([...plain.positions, ...b.positions]), indices: Uint32Array.from([...open, ...Array.from(b.triangles, (i) => i + n)]) };
  const left = await client.step('unpost', { spots: [{ at: [44, 0, low + 10], normal: [1, 0, 0] }] }, [], two);
  assert.equal(left.indices.length, open.length);
  await assert.rejects(client.step('unpost', { spots: [{ at: [50, 20, low + 10], normal: [0, 1, 0] }] }, [], two), /not one closed solid/);
});

// ------------------------------------------------------------ Master Hollow
type Body = { positions: Float32Array; indices: Uint32Array };
type Corners = readonly (readonly number[])[];
/** The made-up car of shapes.cts as one solid; closed: its windows are only sunk panes. more: other convex pieces to take off. */
async function madeUpCar(more: Corners[] = [], from?: Body): Promise<Body> {
  const { carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const hulls = (list: readonly Corners[]) => {
    const starts: number[] = [];
    let n = 0;
    for (const l of list) starts.push(n), (n += l.length);
    return client.hulls(Float64Array.from(list.flat(2)), Uint32Array.from(starts));
  };
  const { add, cut } = carPieces();
  const car = from
    ? await client.mesh(await client.subtract(await client.solid(Float64Array.from(from.positions), from.indices), await hulls(more)))
    : await client.mesh(await client.subtract(await client.union(await hulls(add)), await hulls([...Object.values(cut.windows), ...cut.wells, cut.floor, ...more])));
  return { positions: Float32Array.from(car.positions), indices: car.triangles };
}
/** The panel's own settings (src/geometry/masterhollow.ts), on a coarser grid so the test is quicker. */
function masterSettings(more: Record<string, unknown> = {}) {
  const { masterParams }: typeof import('../src/geometry/masterhollow.ts') = require('../src/geometry/masterhollow.ts');
  const usual = { wall: 1, own: {}, edge: 'flat' as const, pockets: 0, openWindows: true, openArches: true, edgeAt: null, ticks: { windows: {}, arches: {} } };
  return { ...masterParams(usual, { chassis: null, strokes: [], detail: 0.32 }), ...more };
}
/** Closed and in one piece; how far the wall goes in from a point of the outside; whether a line runs free through the body. */
function looks(m: Body) {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const cast = rayCaster(m.positions, m.indices), stats = meshStats(m);
  assert.equal(stats.openEdges, 0);
  assert.equal(stats.parts, 1);
  return {
    /** From outside along d: where the skin is, and how thick it is there. */
    skin(from: number[], d: number[]) {
      const at = cast(from, d);
      return { at, thick: cast(from.map((v, k) => v + d[k]! * (at + 1e-3)), d) + 1e-3 };
    },
    low: Array.from(m.positions).reduce((a, v, i) => (i % 3 === 2 ? Math.min(a, v) : a), Infinity),
  };
}
interface MasterSaid {
  median: number;
  thinnest: number;
  thinnestAt?: number[];
  shell: boolean;
  pockets: number;
  deepPockets: number;
  crossings: number;
  volume: number;
  edge: { z: number; cut: boolean };
  windows: { id: string; opened: boolean }[];
  arches: { id: string; opened: boolean }[];
  notes: string[];
  taped?: number;
}

test('Master Hollow: a made-up solid car becomes an even wall, outside as it was, windows and arches open, the lower edge flat', { skip: !built && 'engine not built' }, async () => {
  const car = await madeUpCar();
  const found = (await client.query('masteropenings', car, { chassis: null, wall: 1 })).value as import('../src/geometry/masterhollow.ts').MasterOpenings;
  assert.deepEqual(found.windows.map((w) => w.id).sort(), ['rear', 'screen', 'side1+', 'side1-', 'side2+', 'side2-']);
  assert.equal(found.arches.length, 4);
  assert.ok(found.windows.every((w) => w.kind === 'closed' && w.sure && w.points!.length >= 40));
  const r = await client.step('hollow', masterSettings(), [], car);
  const info = r.info as unknown as MasterSaid, was = looks(car), now = looks(r);
  assert.equal(info.crossings, 0);
  assert.ok(info.windows.every((w) => w.opened) && info.arches.every((a) => a.opened));
  assert.ok(Math.abs(info.median - 1) < 0.08, 'the usual wall: ' + info.median);
  // (Nothing is far too thin here: then the thinnest is still the real one, not the usual wall.)
  assert.ok(info.thinnest < 0.95 && info.thinnest > 0.6 && info.thinnestAt?.length === 3, 'the thinnest: ' + info.thinnest);
  // The wall as set, the roof a little less; and the skin where it was, to the micrometre.
  for (const [name, from, d, wall] of [
    ['roof', [3.1, 1.3, 60], [0, 0, -1], 0.9],
    ['bonnet', [-45.2, 3.1, 60], [0, 0, -1], 1],
    ['boot', [47.3, -4.2, 60], [0, 0, -1], 1],
    ['nose', [-90, 2.1, 9.3], [1, 0, 0], 1],
    ['left door', [1.3, -60, 11.2], [0, 1, 0], 1],
    ['right door', [1.3, 60, 11.2], [0, -1, 0], 1],
  ] as [string, number[], number[], number][]) {
    const a = was.skin(from, d), b = now.skin(from, d);
    assert.ok(Math.abs(a.at - b.at) < 1e-3, `${name}: the outside stays, ${a.at} and ${b.at}`);
    assert.ok(b.thick > wall - 0.08 && b.thick < wall + 0.2, `${name}: ${b.thick} thick`);
  }
  // Through both doors' windows and both wheels, and in through the screen.
  assert.ok(!(now.skin([-3.2, -60, 27.1], [0, 1, 0]).at < 120), 'the door windows are open');
  assert.ok(!(now.skin([-38.1, -60, 8.2], [0, 1, 0]).at < 120), 'the front arches are open');
  assert.ok(now.skin([-60, 0.4, 28.1], [1, 0, 0]).at === Infinity || now.skin([-60, 0.4, 28.1], [1, 0, 0]).at > 60, 'the screen is open');
  assert.ok(info.edge.cut && Math.abs(now.low - info.edge.z) < 0.01, `the edge: ${now.low} for ${info.edge.z}`);
  assert.ok(info.edge.z > 1.4 && info.edge.z < 4, 'just above the floor');
});

test('Master Hollow: openings left shut, an own edge height, a painted stroke and masking tape', { skip: !built && 'engine not built' }, async () => {
  const car = await madeUpCar();
  const strokes = [{ at: [3, 0, 37], radius: 9, wall: 2 }];
  const tape = [{ at: [50, 0, 19.6] as [number, number, number], r: 4 }];
  const r = await client.step('hollow', masterSettings({ windowsOff: ['screen'], archesOff: ['front-', 'front+'], edgeAt: 6, strokes }), tape, car);
  const info = r.info as unknown as MasterSaid, was = looks(car), now = looks(r);
  assert.equal(info.crossings, 0);
  assert.deepEqual(info.windows.filter((w) => !w.opened).map((w) => w.id), ['screen']);
  assert.deepEqual(info.arches.filter((a) => !a.opened).map((a) => a.id).sort(), ['front+', 'front-']);
  assert.ok(Math.abs(now.low - 6) < 0.01, 'the edge where it was set: ' + now.low);
  const pane = [[-60, 0.4, 28.1], [1, 0, 0]] as const, glass = now.skin([...pane[0]], [...pane[1]]);
  assert.ok(Math.abs(glass.at - was.skin([...pane[0]], [...pane[1]]).at) < 1e-3 && glass.thick < 2.5, 'the screen is still there, hollow behind');
  assert.ok(now.skin([-38.1, -60, 9.2], [0, 1, 0]).at < 60, 'the front well is still shut');
  assert.ok(!(now.skin([38.1, -60, 9.2], [0, 1, 0]).at < 120), 'the rear one is open');
  const painted = now.skin([3.1, 0.2, 60], [0, 0, -1]).thick;
  assert.ok(painted > 1.75 && painted < 2.2, 'the painted roof: ' + painted);
  assert.equal(info.taped, 1);
  assert.ok(now.skin([50.1, 0.2, 60], [0, 0, -1]).thick > 3.5, 'solid under the tape');
});

test('Master Hollow: settings and models it cannot use are refused in plain words', { skip: !built && 'engine not built' }, async () => {
  const car = await madeUpCar();
  await assert.rejects(client.step('hollow', masterSettings({ wall: 0 }), [], car), /wall thickness above/);
  await assert.rejects(client.step('hollow', masterSettings({ wall: null }), [], car), /missing or damaged/);
  await assert.rejects(client.step('hollow', masterSettings({ wall: 30 }), [], car), /too thick|no room/);
  const open = { positions: car.positions, indices: car.indices.slice(0, car.indices.length - 60) };
  await assert.rejects(client.step('hollow', masterSettings(), [], open), /closed model/);
  await assert.rejects(client.step('hollow', masterSettings({ edgeAt: 100 }), [], car), /lower edge is set/);
  const sized = (x: number, yz: number): Body => ({ positions: car.positions.map((v, i) => v * (i % 3 ? yz : x)), indices: car.indices });
  await assert.rejects(client.query('masteropenings', sized(0.05, 1), {}), /much wider or higher/);
  await assert.rejects(client.step('hollow', masterSettings(), [], sized(30, 30)), /too large/);
});

/** A block with its corners at lo and hi. */
const block = (lo: number[], hi: number[]): Corners => [0, 1, 2, 3, 4, 5, 6, 7].map((q) => lo.map((v, k) => ((q >> k) & 1 ? hi[k]! : v)));

test('Master Hollow: a car off the middle, and a small deep pocket left or given a floor', { skip: !built && 'engine not built' }, async () => {
  // A pocket 2.2 mm square and 3 deep in each door.
  const car = await madeUpCar([-1, 1].map((s) => block([1.2, s < 0 ? -26 : 22, 9.2], [3.4, s < 0 ? -22 : 26, 11.4])));
  car.positions = car.positions.map((v, i) => (i % 3 === 1 ? v + 30 : v));
  const found = (await client.query('masteropenings', car, { chassis: null, wall: 1 })).value as import('../src/geometry/masterhollow.ts').MasterOpenings;
  for (const a of found.arches) for (const p of a.points!) assert.ok(a.id.endsWith('-') ? p[1] > 4 && p[1] < 9 : p[1] > 51 && p[1] < 56, `${a.id} drawn on the skin: ${p}`);
  const left = await client.step('hollow', masterSettings(), [], car), said = left.info as unknown as MasterSaid;
  assert.deepEqual([said.crossings, said.pockets, said.deepPockets], [0, 0, 2]);
  assert.ok(said.thinnest > 0.6, 'the arches cut in the right place: ' + said.thinnest);
  assert.ok(said.arches.length === 4 && said.arches.every((a) => a.opened));
  const floored = await client.step('hollow', masterSettings({ pockets: 0.6 }), [], car), info = floored.info as unknown as MasterSaid;
  assert.deepEqual([info.crossings, info.pockets, info.deepPockets], [0, 2, 0]);
  const was = looks(left), now = looks(floored), side = [[2.3, -40, 10.3], [0, 1, 0]] as const, beside = [[7.3, -40, 10.3], [0, 1, 0]] as const;
  const skin = now.skin([...beside[0]], [...beside[1]]).at;
  assert.ok(was.skin([...side[0]], [...side[1]]).at - skin > 2.5, 'left as deep as it was');
  assert.ok(Math.abs(now.skin([...side[0]], [...side[1]]).at - skin - 0.6) < 0.35, 'a floor 0.6 down');
  assert.ok(!(now.skin([-38.1, -30, 8.2], [0, 1, 0]).at < 120), 'the front arches are open');
});

test('Master Hollow: a hollow body with a small hole through a door, its windows open already, the edge as it is', { skip: !built && 'engine not built' }, async () => {
  const thick = await client.step('hollow', masterSettings({ wall: 1.6 }), [], await madeUpCar());
  const body = await madeUpCar([block([0, -30, 9], [3.6, -15, 10.4])], { positions: thick.positions, indices: thick.indices });
  assert.ok(looks(body).skin([1.8, -60, 9.7], [0, 1, 0]).at > 70, 'a hole right through the door');
  const r = await client.step('hollow', masterSettings({ edge: 'keep' }), [], body), info = r.info as unknown as Omit<MasterSaid, 'windows'> & { windows: { kind: string; opened: boolean }[] }, now = looks(r);
  assert.equal(info.crossings, 0);
  assert.equal(info.shell, false);
  assert.equal(info.pockets, 1);
  assert.ok(info.notes.some((n) => /right through/.test(n)));
  const at = now.skin([1.8, -60, 9.7], [0, 1, 0]);
  assert.ok(at.at < 38 && at.thick > 0.7 && at.thick < 1.7, `closed just under the outside: ${at.at}, ${at.thick} thick`);
  assert.ok(info.windows.length === 6 && info.windows.every((w) => w.kind === 'open' && w.opened));
  assert.ok(!(now.skin([-3.2, -60, 27.1], [0, 1, 0]).at < 120), 'the door windows are open');
  assert.equal(info.edge.cut, false);
  assert.ok(Math.abs(info.median - 1) < 0.1 || info.median < 1.7, 'the wall: ' + info.median);
});

test('Master Hollow: a thin shell is thickened and says which settings do not count; wheels of their own are left out', { skip: !built && 'engine not built' }, async () => {
  const car = await madeUpCar();
  const thin = await client.step('hollow', masterSettings({ wall: 0.5, detail: 0.2 }), [], car);
  const r = await client.step('hollow', masterSettings(), [], thin), info = r.info as unknown as MasterSaid;
  assert.equal(info.crossings, 0);
  assert.equal(info.shell, true);
  assert.ok(info.notes.some((n) => /only the wall and the lower edge count/.test(n)));
  assert.ok(info.median > 0.85, 'thicker than it was: ' + info.median);
  looks(r);
  const wheel = (x: number, s: number): Corners => Array.from({ length: 96 }, (_, i) => [x + 9 * Math.cos(((i >> 1) / 24) * Math.PI), s * (i & 1 ? 23 : 17), 6 + 9 * Math.sin(((i >> 1) / 24) * Math.PI)]);
  const starts = Uint32Array.from([0, 96, 192, 288]);
  const wheels = await client.mesh(await client.union(await client.hulls(Float64Array.from([-38, 38].flatMap((x) => [-1, 1].flatMap((s) => [...wheel(x, s)])).flat()), starts)));
  const own = car.positions.length / 3;
  const with4 = { positions: Float32Array.from([...car.positions, ...wheels.positions]), indices: Uint32Array.from([...car.indices, ...Array.from(wheels.triangles as Uint32Array, (v) => v + own)]) };
  const w = await client.step('hollow', masterSettings(), [], with4);
  assert.ok((w.info as unknown as MasterSaid).notes.some((n) => /wheels were left out/.test(n)));
  assert.ok(!(looks(w).skin([-38.1, -60, 8.2], [0, 1, 0]).at < 120), 'the arches are open, without wheels');
});

// ------------------------------------------------------------ Windows: the whole car at once
type WindowSet = import('../src/geometry/trace.ts').WindowSet;
/** A made-up car: convex pieces joined on the lower body of carPieces, others taken off (its windscreen and front side windows with them).
 *  on: pieces put on it after that (a wiper, a mirror's foot). */
async function carOf(add: Corners[], cut: Corners[], keep = ['screen', 'door-', 'door+'], on: Corners[] = []): Promise<Body> {
  const { carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const made = carPieces();
  const hulls = (list: readonly Corners[]) => client.hulls(Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, l) => n + l.length, 0))));
  const windows = keep.map((k) => made.cut.windows[k]!);
  const bare = await client.subtract(await client.union(await hulls([made.add[0]!, ...add])), await hulls([...windows, ...made.cut.wells, made.cut.floor, ...cut]));
  const m = await client.mesh(on.length ? await client.union([bare, ...(await hulls(on))]) : bare);
  return { positions: Float32Array.from(m.positions), indices: m.triangles };
}
const tan = (deg: number) => Math.tan((deg * Math.PI) / 180);
/** Its cabin, the roof up to x = r and then down at `slope` to x = e. */
const cabinTo = (r: number, slope: number, e: number): Corners =>
  [-1, 1].flatMap((y) => {
    const z = 36 - (e - r) * tan(slope);
    return [[-26, 23, 18], [e, 23, 18], [-11, 17.5, 35.5], [r, 17.5, 35.5], [-8, 15, 37], [r - 2, 15, 37], [e, 17.5 + (5.5 * (35.5 - z)) / 17.5, z - 0.5]].map(([x, w, h]) => [x!, y * w!, h!]);
  });
/** What to take off for a pane sunk `deep` into a face that falls to the rear at `slope` from (x, z): from a to b along it, w wide each way. */
const paneOn = (x: number, z: number, slope: number, a: number, b: number, w: number, deep: number): Corners => {
  const s = Math.sin((slope * Math.PI) / 180), c = Math.cos((slope * Math.PI) / 180);
  return [a, b].flatMap((q) => [-w, w].flatMap((y) => [3, -deep].map((h) => [x + c * q + s * h, y, z - s * q + c * h])));
};
const windowSet = async (m: Body) => (await client.query('windowset', m, {})).value as WindowSet;
const told = (r: WindowSet) => r.windows.map((w) => `${w.id} ${w.name}${w.sure ? '' : ' ?'}`).sort();

test('Windows: every window of a made-up car with its name, the same mirrored and for the Master Hollow, and known when clicked', { skip: !built && 'engine not built' }, async () => {
  const car = await madeUpCar();
  const r = await windowSet(car);
  assert.deepEqual(told(r), ['rear Rear window', 'screen Windscreen', 'side1+ Front side window', 'side1- Front side window', 'side2+ Rear side window', 'side2- Rear side window']);
  assert.deepEqual([r.openCar, r.missing], [false, []]);
  const by = (id: string) => r.windows.find((w) => w.id === id)!;
  assert.deepEqual([by('screen').role, by('rear').role, by('side2-').role, by('side2-').side, by('side2-').twin, by('rear').side], ['windscreen', 'rear', 'side', 'left', 'side2+', 'centre']);
  for (const w of r.windows) assert.ok(w.clean.points.length >= 6 && Math.abs(w.step - 0.4) < 0.1 && w.slope! > 40, `${w.id}: step ${w.step}, slope ${w.slope}`);
  const found = (await client.query('masteropenings', car, { chassis: null, wall: 1 })).value as import('../src/geometry/masterhollow.ts').MasterOpenings;
  assert.deepEqual(found.windows.map((w) => `${w.id} ${w.name.replace(/, (left|right)$/, '')}`).sort(), told(r));
  const { edges } = (await client.query('windowat', car, { from: [-2, -80, 27], dir: [0, 1, 0] })).value as { edges: { id?: string; name?: string; role?: string }[] };
  assert.deepEqual([edges[0]?.id, edges[0]?.name, edges[0]?.role], ['side1-', 'Front side window', 'side']);
  const mirrored: Body = { positions: car.positions.map((v, i) => (i % 3 === 1 ? -v : v)), indices: car.indices.map((_, i) => car.indices[i - (i % 3) + ((2 * (i % 3)) % 3)]!) };
  assert.deepEqual(told(await windowSet(mirrored)), told(r));
});

test('Windows: a rear window that lies ever flatter is still the rear window, closed or open, also low in an engine deck', { skip: !built && 'engine not built' }, async () => {
  for (const slope of [20, 8, 5])
    for (const deep of [0.5, 9]) {
      const e = Math.min(56, 6 + 15 / tan(slope)), run = e - 6;
      const car = await carOf([cabinTo(6, slope, e)], [paneOn(5, 36.2, slope, 0.1 * run, 0.8 * run, 13, deep)]);
      // A click on it before anything was looked for gives it too, and in the same shape.
      const x = 5 + 0.45 * run;
      const clicked = ((await client.query('windowat', car, { from: [x, 1, 90], dir: [0, 0, -1] })).value as { edges: { role?: string; size: number }[] }).edges[0];
      const r = await windowSet(car);
      const w = r.windows.find((q) => q.role === 'rear');
      assert.ok(w?.sure && w.kind === (deep > 1 ? 'opening' : 'pane') && Math.abs(w.slope! - slope) < 2, `${slope} degrees, ${deep} deep: ${JSON.stringify([told(r), w?.why, w?.slope])}`);
      assert.ok(clicked?.role === 'rear' && Math.abs(clicked.size - w.size) < 1, `clicked at ${slope} degrees, ${deep} deep: ${JSON.stringify([clicked?.role, clicked?.size, w.size])}`);
      assert.deepEqual(r.missing, []);
    }
  const deck = [-1, 1].flatMap((y) => [[0, 18], [50, 18], [8, 29], [50, 26]].map(([x, z]) => [x!, y * 20, z!]));
  const low = await windowSet(await carOf([cabinTo(6, 70, 10), deck], [paneOn(8, 29, 4, 4, 26, 13, 0.5)]));
  const w = low.windows.find((q) => q.role === 'rear');
  assert.ok(w?.sure && w.centre[2] < 29, JSON.stringify(told(low)));
});

test('Windows: a sunroof is no rear window, a missing one is said, and an open car has none', { skip: !built && 'engine not built' }, async () => {
  const { carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const whole = carPieces().add[1]!, all = ['screen', 'door-', 'door+', 'back-', 'back+'];
  const sun = await windowSet(await carOf([whole], [paneOn(0, 37, 0, -3, 10, 9, 0.4)], [...all, 'rear']));
  const roof = sun.windows.find((w) => w.role === 'roof');
  assert.ok(roof && !roof.sure && /sunroof/.test(roof.why!), JSON.stringify(told(sun)));
  assert.ok(sun.windows.find((w) => w.role === 'rear')?.sure);
  const none = await windowSet(await carOf([whole], [], all));
  assert.ok(!none.windows.some((w) => w.role === 'rear' && w.sure));
  assert.ok(none.missing.includes('rear') || none.windows.some((w) => w.role === 'rear' && w.why), 'never silent');
  const open = await windowSet(await carOf([], [[-14, 10].flatMap((x) => [-15, 15].flatMap((y) => [8, 40].map((z) => [x, y, z])))], []));
  assert.deepEqual([open.openCar, open.windows.length, open.missing], [true, 0, []]);
  assert.match(open.notes.join(' '), /open car/);
});

test('Windows: one on a single side of the car is said, not dropped; the slimmest strip decides what is one window', { skip: !built && 'engine not built' }, async () => {
  const { carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const cabinOf = carPieces().add[1]!;
  const van = await windowSet(await carOf([cabinOf], [], ['screen', 'rear', 'door-', 'door+', 'back-']));
  const lone = van.windows.find((w) => w.role === 'side' && !w.twin);
  assert.ok(lone && !lone.sure && lone.side === 'left' && /one side/.test(lone.why!), JSON.stringify(told(van)));
  assert.equal(van.windows.filter((w) => w.sure).length, 4, JSON.stringify(told(van)));
  // Two panes on each side with a strip of 0.6 mm, and of 2 mm, between them.
  const sides = async (gap: number, strip?: number) => {
    const { cut } = carPieces(), split: Corners[] = [];
    for (const k of ['back-', 'back+']) {
      const p = cut.windows[k]!, x0 = Math.min(...p.map((q) => q[0])), x1 = Math.max(...p.map((q) => q[0])), m = (x0 + x1) / 2;
      split.push(p.map((q) => [q[0] < m ? q[0] : m - gap / 2, q[1], q[2]]), p.map((q) => [q[0] > m ? q[0] : m + gap / 2, q[1], q[2]]));
    }
    const m = await carOf([cabinOf], split, ['screen', 'rear', 'door-', 'door+']);
    return ((await client.query('windowset', m, strip == null ? {} : { strip })).value as WindowSet).windows.filter((w) => w.side === 'left').length;
  };
  assert.deepEqual([await sides(0.6), await sides(0.6, 0), await sides(2), await sides(2, 3)], [2, 3, 3, 2]);
});

test('Windows: a lid with a groove round it is no rear window, and narrow bodies take no more time than a car', { skip: !built && 'engine not built', timeout: 100_000 }, async () => {
  const deck = [-1, 1].flatMap((y) => [[0, 18], [50, 18], [8, 29], [50, 26]].map(([x, z]) => [x!, y * 20, z!]));
  const top = (x: number) => 29 - ((x - 8) * 3) / 42;
  const bar = (x0: number, x1: number, y0: number, y1: number) => [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [top(x) - 0.6, top(x) + 2].map((z) => [x, y, z])));
  const lid = await windowSet(await carOf([cabinTo(6, 70, 10), deck], [bar(14, 14.8, -13, 13), bar(39.2, 40, -13, 13), bar(14, 40, -13, -12.2), bar(14, 40, 12.2, 13)]));
  assert.ok(!lid.windows.some((w) => w.role === 'rear' && w.sure), JSON.stringify(told(lid)));
  assert.ok(lid.missing.includes('rear') || lid.windows.some((w) => w.role === 'rear' && w.why), 'never silent');
  for (const [l, w, h] of [[100, 3, 3], [100, 1, 1], [200, 8, 5]]) {
    const corners = [0, l!].flatMap((x) => [0, w!].flatMap((y) => [0, h!].map((z) => [x, y, z])));
    const m = await client.mesh(await client.union(await client.hulls(Float64Array.from(corners.flat()), Uint32Array.from([0]))));
    const t = Date.now(), r = await windowSet({ positions: Float32Array.from(m.positions), indices: m.triangles });
    assert.ok(!r.windows.some((q) => q.sure) && Date.now() - t < 25_000, `${l} x ${w} x ${h}: ${Date.now() - t} ms, ${JSON.stringify(told(r))}`);
  }
});

type GlassMesh = import('../src/geometry/trace.ts').GlassMesh;
/** Glass as shown: its border is one closed line; how far it lies outside the body, the part of it over a hole, its size (mm2). */
function glassOn(body: Body, g: GlassMesh, normal: readonly number[]) {
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const cast = rayCaster(body.positions, body.indices), V = (i: number) => [g.v[i * 3]!, g.v[i * 3 + 1]!, g.v[i * 3 + 2]!];
  const next = new Map<string, number[]>(), gaps: number[] = [];
  let free = 0, area = 0;
  for (let i = 0; i < g.t.length; i += 3) {
    const [a, b, c] = [V(g.t[i]!), V(g.t[i + 1]!), V(g.t[i + 2]!)] as [number[], number[], number[]];
    const e = [0, 1, 2].map((k) => b[k]! - a[k]!), f = [0, 1, 2].map((k) => c[k]! - a[k]!);
    area += ((e[1]! * f[2]! - e[2]! * f[1]!) * normal[0]! + (e[2]! * f[0]! - e[0]! * f[2]!) * normal[1]! + (e[0]! * f[1]! - e[1]! * f[0]!) * normal[2]!) / 2;
    const t = cast([0, 1, 2].map((k) => (a[k]! + b[k]! + c[k]!) / 3 + 1.2 * normal[k]!), normal.map((v) => -v)) - 1.2;
    if (t > 1.5) free++;
    else gaps.push(t);
    for (let k = 0; k < 3; k++) {
      const p = g.t[i + k]!, q = g.t[i + ((k + 1) % 3)]!;
      if (!next.delete(`${q}_${p}`)) next.set(`${p}_${q}`, [p, q]);
    }
  }
  const to = new Map([...next.values()].map(([p, q]) => [p, q])), border: number[][] = [];
  let at = [...to.keys()][0]!, steps = 0;
  const from = at;
  do border.push(V(at)), (at = to.get(at)!), steps++;
  while (at !== from && steps < 1e5);
  assert.equal(steps, next.size, 'one closed border, no gaps between its triangles');
  gaps.sort((x, y) => x - y);
  return { gap: (p: number) => gaps[Math.min(gaps.length - 1, Math.floor(p * gaps.length))]!, free: free / (g.t.length / 3), area, triangles: g.t.length / 3, border };
}

test('Windows: the glass shown follows the body, for found windows and for an outline of the user\'s own', { skip: !built && 'engine not built' }, async () => {
  const car = await madeUpCar();
  const r = await windowSet(car);
  for (const w of r.windows) {
    const g = glassOn(car, w.glass!, w.normal);
    assert.ok(g.gap(0) > 0 && Math.abs(g.gap(0.5) - 0.1) < 0.03 && g.gap(0.99) < 0.7 && g.free === 0, `${w.id}: ${[0, 0.5, 0.99].map(g.gap)}, free ${g.free}`);
    assert.ok(g.triangles > 100 && g.triangles < 2200 && Math.abs(g.area / w.area - 1) < 0.06, `${w.id}: ${g.triangles} triangles, ${g.area} of ${w.area}`);
    // The same outline sent back gives the same glass; the mesh is known, so it is quick.
    const ask = { id: w.id, points: w.clean.points, corners: w.clean.points.map((_, i) => i % 2 === 0), rounds: w.clean.rounds, normal: w.normal };
    const { glass } = (await client.query('windowglass', car, { outlines: [ask, { ...ask, id: 'line', points: ask.points.slice(0, 2) }] })).value as import('../src/geometry/trace.ts').WindowGlass;
    const again = glassOn(car, glass[0]!, w.normal);
    assert.deepEqual([glass[0]!.id, glass[1]!.id, glass[1]!.t.length], [w.id, 'line', 0]);
    assert.ok(Math.abs(again.area / g.area - 1) < 0.02, `${w.id}: ${again.area} for ${g.area}`);
  }
  for (const o of r.others) assert.ok(o.id && o.glass, 'the other shapes have an id and glass too');
  // An opening: glass from rim to rim. And an outline on plain skin (the roof), its corners rounded.
  const open = await carOf([cabinTo(6, 30, 32)], [paneOn(5, 36.2, 30, 3, 20, 13, 9)]);
  const rear = (await windowSet(open)).windows.find((w) => w.role === 'rear')!;
  const g = glassOn(open, rear.glass!, rear.normal);
  assert.ok(rear.kind === 'opening' && g.free > 0.8 && Math.abs(g.area / rear.area - 1) < 0.06, `${g.free} free, ${g.area} of ${rear.area}`);
  const own = { id: 'own', points: [[-4, -8, 37], [14, -8, 37], [14, 8, 37], [-4, 8, 37]], corners: [true, true, true, true], rounds: [3, 3, 3, 3], normal: [0, 0, 1] };
  const drawn = ((await client.query('windowglass', car, { outlines: [own] })).value as import('../src/geometry/trace.ts').WindowGlass).glass[0]!;
  const d = glassOn(car, drawn, own.normal);
  assert.ok(Math.abs(d.gap(0) - 0.1) < 0.01 && Math.abs(d.gap(1) - 0.1) < 0.01 && Math.abs(d.area - (18 * 16 - (4 - Math.PI) * 9)) < 1.5, `${d.gap(0)} to ${d.gap(1)}, ${d.area} mm2`);
});

/** Something standing on the made-up car's windscreen: from a to b up the slope (shares of it) and y0 to y1 across, `high` over the frame. */
const onScreen = (a: number, b: number, y0: number, y1: number, high: number): Corners => {
  const l = Math.hypot(15, 17.5), n = [-17.5 / l, 0, 15 / l];
  return [a, b].flatMap((t) => [y0, y1].flatMap((y) => [-1, high].map((h) => [-26 + 15 * t + h * n[0]!, y, 18 + 17.5 * t + h * n[2]!])));
};
const EVERY = ['screen', 'rear', 'door-', 'door+', 'back-', 'back+'];

test('Windows: the edge of the glass runs on smoothly past a mirror foot, a wiper and a strip beside it', { skip: !built && 'engine not built' }, async () => {
  const { carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const cabin = carPieces().add[1]!;
  // Across the lower edge, just outside the upper one, and over the edge at the side.
  const things = [onScreen(0.24, 0.45, -7, -6.4, 0.3), onScreen(0.885, 0.95, 3, 6, 0.4), onScreen(0.5, 0.6, 15, 19, 0.35)];
  const car = await carOf([cabin], [], EVERY, things);
  const w = (await windowSet(car)).windows.find((q) => q.id === 'screen')!;
  const ask = { id: 'screen', points: [[-0.3, -20], [-0.3, 20], [0.88, 15], [0.88, -15]].map(([t, y]) => [-26 + 15 * Math.abs(t!), y!, 18 + 17.5 * Math.abs(t!)]), corners: [true, true, true, true], rounds: [2, 2, 2, 2], normal: w.normal };
  const { glass } = (await client.query('windowglass', car, { outlines: [ask] })).value as import('../src/geometry/trace.ts').WindowGlass;
  for (const [what, g] of [['found', w.glass!], ['own', glass[0]!]] as const) {
    const on = glassOn(car, g, w.normal), n = w.normal, l = on.border;
    assert.ok(l.length > 100, `${l.length} points in the ${what} border`);
    // How far each spot of the edge lies out of the straight line between those 1.5 mm before and after it: a step of 0.3 mm shows here.
    const high = l.map((p) => p[0]! * n[0] + p[1]! * n[1] + p[2]! * n[2]), far = [0];
    for (let i = 0; i < l.length; i++) far.push(far[i]! + Math.hypot(...l[i]!.map((v, k) => v - l[(i + 1) % l.length]![k]!)));
    const all = far[l.length]!, at = (s: number) => {
      const q = ((s % all) + all) % all, i = Math.max(0, far.findIndex((f) => f > q) - 1);
      return high[i]! + ((high[(i + 1) % l.length]! - high[i]!) * (q - far[i]!)) / (far[i + 1]! - far[i]! || 1);
    };
    let most = 0;
    for (let s = 0; s < all; s += 0.25) most = Math.max(most, Math.abs(at(s) - (at(s - 1.5) + at(s + 1.5)) / 2));
    assert.ok(most < 0.13, `${what}: the edge steps ${most.toFixed(3)} mm`);
    assert.ok(Math.abs(on.gap(0.5) - 0.1) < 0.05, `${what}: ${on.gap(0.5)} over the glass`);
  }
});

test('Windows: a wiper that went with the glass is told, the window\'s own frame is not', { skip: !built && 'engine not built' }, async () => {
  const { carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const cabin = carPieces().add[1]!;
  const hollow = async (m: Body) => (await client.step('hollow', masterSettings({ openWindows: false }), [], m)) as Body;
  const wiped = await hollow(await carOf([cabin], [], EVERY, [onScreen(0.2, 0.7, -4, -3.2, 0.4)]));
  const car = await madeUpCar(), bare = await hollow(car);
  const { windows } = await windowSet(car);
  const cut = async (body: Body, id: string, move: (p: readonly number[]) => number[] = (p) => [...p]) => {
    const w = windows.find((q) => q.id === id)!;
    const r = await client.step('windows', { outlines: [{ id, name: id, points: w.loop.filter((_, i) => i % 4 === 0).map(move), normal: w.normal, state: 'open', kind: 'inside' }], minWall: 0.6, depth: 3 }, [], body);
    const info = r.info as unknown as { cut: number; warnings: string[] };
    return [info.cut, info.warnings.filter((q) => /stood on the glass/.test(q)).length];
  };
  assert.deepEqual(await cut(wiped, 'screen'), [1, 1]);
  assert.deepEqual(await cut(bare, 'screen'), [1, 0]);
  // An outline that lies over a part of the frame, 0.4 mm above the glass.
  for (const [id, by] of [['side2-', -3], ['side2-', 3], ['side1-', -4], ['screen', -3], ['screen', 3]] as const) assert.deepEqual(await cut(bare, id, (p) => [p[0]! + by, p[1]!, p[2]!]), [1, 0], `${id}, ${by} mm to the back`);
});

test('Windows: names stay with the windows when a strip is kept', { skip: !built && 'engine not built' }, async () => {
  const { carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const { cut, add } = carPieces(), split: Corners[] = [];
  // A small pane in front of each door's glass, a strip of 0.6 mm behind it.
  for (const k of ['door-', 'door+']) {
    const p = cut.windows[k]!, m = -8;
    split.push(p.map((q) => [q[0] < -10 ? q[0] : m - 0.3, q[1], q[2]]), p.map((q) => [q[0] > 0 ? q[0] : m + 0.3, q[1], q[2]]));
  }
  const car = await carOf([add[1]!], split, ['screen', 'rear', 'back-', 'back+']);
  const plain = (await client.query('windowset', car, { strip: 0 })).value as WindowSet;
  const left = (r: WindowSet) => r.windows.filter((w) => w.side === 'left').map((w) => `${w.id} ${w.name}`);
  assert.deepEqual(left(plain), ['side1- Front quarter window', 'side2- Front side window', 'side3- Rear side window']);
});

test('Windows: a slim strip is shown and can be kept by its id, in the finder, for a click and in the Master Hollow alike', { skip: !built && 'engine not built' }, async () => {
  const { carPieces }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
  const { cut, add } = carPieces(), split: Corners[] = [];
  for (const k of ['back-', 'back+']) {
    const p = cut.windows[k]!, x0 = Math.min(...p.map((q) => q[0])), x1 = Math.max(...p.map((q) => q[0])), m = (x0 + x1) / 2;
    split.push(p.map((q) => [q[0] < m ? q[0] : m - 0.3, q[1], q[2]]), p.map((q) => [q[0] > m ? q[0] : m + 0.3, q[1], q[2]]));
  }
  const car = await carOf([add[1]!], split, ['screen', 'rear', 'door-', 'door+']);
  const ask = async (more: object) => (await client.query('windowset', car, more)).value as Required<WindowSet>;
  const r = await ask({}), s = r.strips[0]!;
  assert.deepEqual([r.strips.length, r.kept.length, s.sides, s.windows.sort()], [1, 0, 'both', ['side2+', 'side2-']]);
  assert.ok(Math.abs(s.width - 0.6) < 0.15 && Math.abs(r.usual.strip - 0.7) < 0.02, `${s.width} wide, usually ${r.usual.strip}`);
  const xs = s.points.map((p) => p[0]), zs = s.points.map((p) => p[2]);
  assert.ok(Math.max(...xs) - Math.min(...xs) < 1.2 && Math.max(...zs) - Math.min(...zs) > 7 && s.points.every((p) => p[1] < 0) && s.glass.t.length > 6, JSON.stringify(s.points));
  // Kept: two windows more, and the strip still there under the same id; the starting value sent back changes nothing.
  const keep = { keepStrips: [s.id] }, k = await ask(keep);
  assert.deepEqual([k.windows.length, k.strips.length, k.kept.map((x) => x.id), k.kept[0]!.windows.length], [r.windows.length + 2, 0, [s.id], 4]);
  assert.deepEqual(k.windows.filter((w) => w.side === 'left').map((w) => w.name), ['Front side window', 'Middle side window', 'Rear side window']);
  assert.deepEqual((await ask({ strip: 3, ...keep })).kept.map((x) => x.id), [s.id]);
  assert.deepEqual(told(await ask({ strip: r.usual.strip })), told(r));
  const ids = (w: { id: string }[]) => w.map((x) => x.id).sort();
  const found = (await client.query('masteropenings', car, keep)).value as import('../src/geometry/masterhollow.ts').MasterOpenings;
  assert.deepEqual([ids(found.windows), found.kept!.map((x) => x.id)], [ids(k.windows), [s.id]]);
  // A click in front of the strip: the part there with it kept, the whole window without.
  const click = async (more: object) => ((await client.query('windowat', car, { from: [12, -80, 28], dir: [0, 1, 0], ...more })).value as { edges: { id?: string; size: number; twin?: string; glass?: GlassMesh }[] }).edges[0]!;
  const part = await click(keep), whole = await click({ keepStrips: [] });
  assert.ok(part.id === 'side2-' && part.twin === 'side2+' && whole.id === 'side2-' && part.size < 0.8 * whole.size && part.glass!.t.length > 0, JSON.stringify([part.size, whole.size]));
  const built = await client.step('hollow', masterSettings({ ...keep, windowsOff: ['rear'] }), [], car);
  const said = (built.info as unknown as MasterSaid).windows;
  assert.deepEqual(ids(said), ids(k.windows));
  assert.deepEqual(said.filter((w) => !w.opened).map((w) => w.id), ['rear']);
  // What the Master Hollow opened is not cut again by the Windows step, and stays free of what is painted beside it.
  const of = (id: string) => k.windows.find((w) => w.id === id)!;
  const outline = (id: string, more: object) => ({ id, name: id, points: of(id).loop.filter((_, i) => i % 4 === 0), normal: of(id).normal, state: 'open', kind: 'inside', ...more });
  const passed = await client.step('windows', { outlines: [outline('screen', { openedBy: 'master' })], minWall: 0.6 }, [], built);
  assert.deepEqual([(passed.info as { byMaster: number }).byMaster, (passed.info as { cut: number }).cut, (passed.info as { warnings: string[] }).warnings], [1, 0, []]);
  assert.deepEqual([passed.positions.length, passed.indices.length], [built.positions.length, built.indices.length]);
  const both = await client.step('windows', { outlines: [outline('screen', { openedBy: 'master' }), outline('rear', {})], minWall: 0.6 }, [], built);
  assert.deepEqual([(both.info as { byMaster: number }).byMaster, (both.info as { cut: number }).cut], [1, 1]);
  const shut = await client.step('windows', { outlines: [outline('rear', { openedBy: 'master' })], minWall: 0.6 }, [], built);
  assert.match(String((shut.info as { warnings: string[] }).warnings), /not open/);
});

test('Windows: a click on louvres over the rear window, or on the roof, is never named Windscreen', { skip: !built && 'engine not built' }, async () => {
  // Slats standing up out of the rear window's slope, their broad side to the front.
  const slats = [0, 1, 2, 3].map((i): Corners => [-12, 12].flatMap((y) => [[10 + 5 * i, 30.5 - 2.9 * i], [11 + 5 * i, 30.5 - 2.9 * i], [14 + 5 * i, 37.5 - 2.9 * i], [15 + 5 * i, 37.5 - 2.9 * i]].map(([x, z]) => [x!, y, z!])));
  const car = await carOf([cabinTo(6, 30, 32), ...slats], []);
  const names = new Set<string>();
  for (let i = 0; i < 8; i++)
    for (const [dx, dz] of [[0, -1], [1, -0.6]]) {
      const x = -2 + 4 * i, z = 34, l = Math.hypot(dx!, dz!);
      const { edges } = (await client.query('windowat', car, { from: [x - (60 * dx!) / l, 1, z - (60 * dz!) / l], dir: [dx! / l, 0, dz! / l] })).value as { edges: { name: string; role: string }[] };
      for (const e of edges) names.add(`${e.name} ${e.role}`);
    }
  assert.ok(names.size && ![...names].some((n) => /windscreen/i.test(n)), [...names].join(', '));
  const screen = ((await client.query('windowat', car, { from: [-60, 1, 28], dir: [1, 0, 0] })).value as { edges: { name: string }[] }).edges[0];
  assert.equal(screen?.name, 'Windscreen');
});

// ------------------------------------------------------------ Windows: suggested on a smooth body
type Along = [number, number][];
/** A smooth body, 128 mm long: its top along the middle and its belt line (x, z), lofted and rounded; size: over that; flip: nose to +x;
 *  pit: a cockpit let into it from x to x. */
function smoothBody(top: Along, belt: Along, width: number, { tumble = 0.82, flip = false, size = 1, pit = null as [number, number] | null } = {}): Body {
  const at = (l: Along, x: number) => {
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
  const X = Array.from({ length: 257 }, (_, i) => i / 2);
  const tz = soft(X.map((x) => at(top, x)), 3), bz = soft(X.map((x) => Math.min(at(belt, x), at(top, x))), 3);
  const half = soft(X.map((x) => (width / 2) * at([[0, 0.78], [8, 0.86], [25, 1], [105, 1], [120, 0.95], [128, 0.9]], x)), 4);
  const rings = X.map((x, i) => {
    const h = half[i]!, up = Math.max(tz[i]! - bz[i]!, 0.01), b = Math.min(bz[i]!, tz[i]! - 0.02), r = h * (1 - (1 - tumble) * Math.min(1, up / 12));
    const p: Along = [[0, 2], [h * 0.97, 2], [h, 5], [h, b - 1.2], [h * 0.985, b], up > 2 ? [r + (h - r) * 0.1, b + up * 0.8] : [h * 0.95, b + up * 0.6], [r * 0.86, b + up * 0.95], [r * 0.45, tz[i]!], [0, tz[i]!]];
    const run = p.reduce<number[]>((l, q, k) => [...l, k ? l[k - 1]! + Math.hypot(q[0] - p[k - 1]![0], q[1] - p[k - 1]![1]) : 0], []);
    const even = [0, 1].map((k) => soft(Array.from({ length: 61 }, (_, s) => at(run.map((d, q) => [d, p[q]![k]!]), (run.at(-1)! * s) / 60)), 2));
    const side = even[0]!.map((y, s) => [s === 0 || s === 60 ? 0 : y, even[1]![s]!]);
    if (pit && x > pit[0] && x < pit[1]) for (const q of side) if (q[0]! < width * 0.36 && q[1]! > 8) q[1] = 8;
    return [...side, ...side.slice(1, -1).reverse().map(([y, z]) => [-y!, z!])].map(([y, z]) => [x - 64, y!, z!]);
  });
  const m = rings[0]!.length, points = [...rings.flat(), [-64, 0, 10], [64, 0, 10]], indices: number[] = [], ends = points.length;
  for (let j = 0; j < m; j++) {
    const k = (j + 1) % m, last = 256 * m;
    for (let i = 0; i < 256; i++) indices.push(i * m + j, (i + 1) * m + j, i * m + k, i * m + k, (i + 1) * m + j, (i + 1) * m + k);
    indices.push(ends - 2, j, k, ends - 1, last + k, last + j);
  }
  const s = flip ? -size : size;
  return { positions: Float32Array.from(points.flatMap(([x, y, z]) => [x! * s, y! * s, z! * size])), indices: Uint32Array.from(indices) };
}
const HATCH: [Along, Along] = [[[0, 16], [4, 19], [30, 23.5], [50, 39.5], [60, 41], [112, 39.5], [124, 24], [128, 20]], [[0, 16], [28, 23], [128, 25]]];
type Guess = import('../src/geometry/trace.ts').EngineWindow & { guess: boolean };
const guessed = async (m: Body, more: object = {}) => {
  const r = (await client.query('windowset', m, more)).value as Required<WindowSet>;
  return { ...r, guesses: r.guesses as Guess[], box: (id: string) => {
    const l = r.guesses.find((g) => g.id === id)!.loop;
    return [0, 1, 2].map((k) => [Math.min(...l.map((p) => p[k]!)), Math.max(...l.map((p) => p[k]!))] as const);
  } };
};

test('Windows: a smooth body gets suggestions, told like windows, exactly alike left and right, and never among the windows', { skip: !built && 'engine not built' }, async () => {
  const car = smoothBody(...HATCH, 56);
  const r = await guessed(car);
  assert.deepEqual([r.windows, r.openCar, r.missing], [[], false, ['windscreen', 'rear', 'side']]);
  const ids = ['guess-screen', 'guess-rear', 'guess-side1-', 'guess-side1+', 'guess-side2-', 'guess-side2+', 'guess-side3-', 'guess-side3+'];
  assert.deepEqual(r.guesses.map((g) => g.id), ids);
  assert.deepEqual(r.guesses.filter((g) => g.side !== 'right').map((g) => `${g.role} ${g.name}`), ['windscreen Windscreen', 'rear Rear window', 'side Front side window', 'side Middle side window', 'side Rear side window']);
  assert.ok(Math.abs(r.usual.guessPillar! - 2.2) < 0.01);
  for (const g of r.guesses) {
    assert.ok(g.guess && g.clean.points.length >= 6 && g.clean.rounds.length === g.clean.points.length, g.id);
    const on = glassOn(car, g.glass!, g.normal);
    assert.ok(on.free === 0 && on.gap(0.01) > 0 && on.gap(0.95) < 0.4 && Math.abs(on.area / g.area - 1) < 0.08, `${g.id}: ${[0.01, 0.95].map(on.gap)}, ${on.area} of ${g.area}`);
    if (g.side !== 'left') continue;
    // (each point of the left one has its mirror image in the right one)
    const twin = r.guesses.find((q) => q.id === g.twin)!, key = (p: readonly number[], s: number) => `${p[0]} ${s * p[1]!} ${p[2]}`;
    for (const k of ['loop', 'points'] as const) {
      const [a, b] = [g, twin].map((q) => (k === 'loop' ? q.loop : q.clean.points)) as unknown as [number[][], number[][]];
      assert.deepEqual(a.map((p) => key(p, 1)).sort(), b.map((p) => key(p, -1)).sort());
    }
  }
  // Each on its own slope or flank, over the belt line and under the roof.
  const [screen, rear, first, last] = ['guess-screen', 'guess-rear', 'guess-side1-', 'guess-side3-'].map(r.box) as [ReturnType<typeof r.box>, ReturnType<typeof r.box>, ReturnType<typeof r.box>, ReturnType<typeof r.box>];
  assert.ok(screen[0]![0] > -36 && screen[0]![1] < -8 && rear[0]![0] > 42 && rear[0]![1] < 62, JSON.stringify([screen, rear]));
  assert.ok(first[2]![0] > 21 && last[2]![0] > 21 && first[2]![1] < 40 && first[0]![0] > screen[0]![0], JSON.stringify([first, last]));
  // The Master Hollow opens none of them.
  assert.deepEqual(((await client.query('masteropenings', car, { chassis: null, wall: 1 })).value as import('../src/geometry/masterhollow.ts').MasterOpenings).windows, []);
  // The pillar and the number of side windows are the user's.
  const gap = (q: typeof r, n: number) => q.box(`guess-side${n + 1}-`)[0]![0] - q.box(`guess-side${n}-`)[0]![1];
  const post = (q: typeof r) => {
    const [a, b] = [1, 2].map((n) => q.guesses.find((g) => g.id === `guess-side${n}-`)!.loop) as unknown as [number[][], number[][]];
    return Math.min(...a.map((p) => Math.min(...b.map((o) => Math.hypot(...o.map((v, k) => v - p[k]!))))));
  };
  assert.ok(gap(r, 1) < 3, 'the posts lean a little');
  assert.ok(Math.abs(post(r) - 2.3) < 0.2, `a post of ${post(r)}`);
  assert.ok(Math.abs(post(await guessed(car, { guessPillar: 4 })) - 4.1) < 0.25);
  for (const n of [1, 2]) assert.equal((await guessed(car, { guessSides: n })).guesses.length, 2 + 2 * n);
});

test('Windows: suggestions for a car the other way round and at 1:24, and for a rear window that lies all but flat', { skip: !built && 'engine not built' }, async () => {
  const [a, b] = [await guessed(smoothBody(...HATCH, 56)), await guessed(smoothBody(...HATCH, 56, { flip: true, size: 4 / 3 }))];
  assert.deepEqual(b.guesses.map((g) => `${g.id} ${g.name}`), a.guesses.map((g) => `${g.id} ${g.name}`));
  assert.ok(Math.abs(b.usual.guessPillar! - 2.93) < 0.02);
  for (const id of ['guess-screen', 'guess-rear', 'guess-side1-', 'guess-side3-']) {
    const [p, q] = [a.box(id), b.box(id)];
    assert.ok(Math.abs(p[0]![0] + q[0]![1] * 0.75) < 0.3 && Math.abs(p[0]![1] + q[0]![0] * 0.75) < 0.3 && Math.abs(p[2]![0] - q[2]![0] * 0.75) < 0.3, `${id}: ${JSON.stringify([p, q])}`);
  }
  const low = await guessed(smoothBody([[0, 8], [10, 13], [26, 17], [34, 16], [56, 28], [66, 29], [80, 27.5], [118, 17], [128, 16]], [[0, 8], [26, 17], [60, 16.5], [128, 16]], 60, { tumble: 0.7 }));
  const rear = low.guesses.find((g) => g.role === 'rear')!, [x] = low.box('guess-rear');
  assert.ok(rear.slope! > 10 && rear.slope! < 20 && x![0] > 8 && x![1] < 54, JSON.stringify([rear.slope, x]));
});

test('Windows: suggestions past a base plate, a high wing and a scoop, and with a pillar of any width', { skip: !built && 'engine not built' }, async () => {
  const car = smoothBody(...HATCH, 56), sedan = smoothBody([[0, 16], [4, 19], [34, 23], [52, 37], [84, 37], [104, 24], [128, 22]], [[0, 16], [32, 22.5], [128, 23]], 56);
  const and = (m: Body, ...more: [[number, number, number], [number, number, number]][]): Body => {
    const p = [...m.positions], t = [...m.indices];
    for (const [lo, hi] of more) { const b = box(lo, hi), n = p.length / 3; p.push(...b.positions), t.push(...[...b.triangles].map((v) => v + n)); }
    return { positions: Float32Array.from(p), indices: Uint32Array.from(t) };
  };
  const plain = await guessed(sedan), ids = plain.guesses.map((g) => g.id);
  assert.ok(ids.includes('guess-screen') && ids.includes('guess-rear') && ids.includes('guess-side2+'), ids.join());
  const bodies: Record<string, Body> = {
    'a plate': and(sedan, [[-76, -40, -2], [76, 40, 2.5]]),
    'a wing over the tail': and(sedan, [[48, -26, 39], [60, 26, 40.5]], [[52, -15, 15], [55, -14, 39.5]], [[52, 14, 15], [55, 15, 39.5]]),
    'a scoop': and(sedan, [[-54, -7, 15], [-35, 7, 26.5]]),
  };
  for (const [name, m] of Object.entries(bodies)) {
    const r = await guessed(m);
    assert.deepEqual(r.guesses.map((g) => g.id), ids, name);
    for (const id of ['guess-screen', 'guess-rear', 'guess-side1-']) for (const k of [0, 2]) for (const e of [0, 1]) assert.ok(Math.abs(r.box(id)[k]![e]! - plain.box(id)[k]![e]!) < 3, `${name}, ${id}: ${JSON.stringify([r.box(id), plain.box(id)])}`);
  }
  // Never slimmer than asked, at the front, between and at the rear; the default ones are not either.
  for (const m of [car, sedan])
    for (const pillar of [0.3, 1, null, 4, 6]) {
      const r = await guessed(m, pillar === null ? {} : { guessPillar: pillar }), left = r.guesses.filter((g) => g.side === 'left');
      assert.ok(left.length, `no side windows with ${pillar}`);
      const row = [r.guesses.find((g) => g.role === 'windscreen')!, ...left, r.guesses.find((g) => g.role === 'rear')!];
      for (let i = 0; i + 1 < row.length; i++) {
        const gap = Math.min(...row[i]!.loop.map((p) => Math.min(...row[i + 1]!.loop.map((q) => Math.hypot(q[0]! - p[0]!, q[1]! - p[1]!, q[2]! - p[2]!)))));
        assert.ok(gap > (pillar ?? r.usual.guessPillar!) - 0.05, `${row[i]!.id} to ${row[i + 1]!.id} with ${pillar}: ${gap}`);
      }
    }
  const top = (r: typeof plain, id: string) => r.box(id)[2]![1], wide = await guessed(sedan, { guessPillar: 5 });
  for (const id of ['guess-screen', 'guess-rear', 'guess-side1-']) assert.ok(top(wide, id) < top(plain, id) - 1, `more is left over ${id}`);
});

test('Windows: nothing is suggested on an open car or on what is no car, nor where every window was found', { skip: !built && 'engine not built' }, async () => {
  const bodies: Record<string, Body> = {
    'a cockpit': smoothBody([[0, 14], [4, 18], [46, 22], [90, 22], [124, 21], [128, 17]], [[0, 14], [46, 21.5], [128, 20.5]], 50, { pit: [54, 84] }),
    'only a screen': smoothBody([[0, 14], [4, 18], [46, 22], [56, 28], [57, 28], [59, 20], [82, 20], [84, 25], [100, 22], [124, 20], [128, 17]], [[0, 14], [46, 21.5], [128, 19.5]], 50),
    'a loaf': smoothBody([[0, 44], [4, 52], [124, 52], [128, 48]], [[0, 30], [128, 30]], 40),
    'a slab': smoothBody([[0, 8], [128, 8]], [[0, 6], [128, 6]], 50),
  };
  for (const [name, m] of Object.entries(bodies)) assert.deepEqual((await guessed(m)).guesses.map((g) => g.id), [], name);
  assert.deepEqual((await guessed(await madeUpCar())).guesses, []);
  // A smooth body with a windscreen of its own: only the other places, clear of it.
  const plain = smoothBody(...HATCH, 56), s = Math.hypot(20, 16), pane: Corners = [0.2, 0.8].flatMap((t) => [-15, 15].flatMap((y) => [3, -0.8].map((d) => [-34 + 20 * t - (16 / s) * d, y, 23.5 + 16 * t + (20 / s) * d])));
  const cut = await client.mesh(await client.subtract(await client.solid(Float64Array.from(plain.positions), plain.indices), await client.hulls(Float64Array.from(pane.flat()), Uint32Array.from([0]))));
  const some = await guessed({ positions: Float32Array.from(cut.positions), indices: cut.triangles });
  assert.deepEqual([some.windows.map((w) => w.id), some.missing], [['screen'], ['rear', 'side']]);
  assert.deepEqual([...new Set(some.guesses.map((g) => g.role))], ['rear', 'side']);
});

// ------------------------------------------------------------ Glass: the panel's ten questions
type GlassAsks = import('../src/geometry/glass.ts').GlassAsks;
type GlassAsk = keyof GlassAsks;
type P3 = [number, number, number];
interface GlassMade {
  piece: string;
  what: string;
  mesh: Body;
}
type Answer<Q extends GlassAsk> = GlassAsks[Q][1] & { made3: GlassMade[]; gone?: boolean };
const nothing: Body = { positions: new Float32Array(0), indices: new Uint32Array(0) };
async function ask<Q extends GlassAsk>(q: Q, params: object, body = nothing): Promise<Answer<Q>> {
  const r = await client.query('glass' + q, body, params);
  const v = r.value as unknown as Answer<Q> & { meshes?: { piece: string; what: string }[] };
  v.made3 = (v.meshes ?? []).map((m, i) => ({ piece: m.piece, what: m.what, mesh: { positions: new Float32Array(r.buffers[2 * i]!), indices: new Uint32Array(r.buffers[2 * i + 1]!) } }));
  return v;
}
const pieceOf = (v: { made3: GlassMade[] }, piece: string, what: string) => v.made3.find((m) => m.piece === piece && m.what === what)!.mesh;
const glassUsual = {
  sheet: 0.5, room: 0.1, gap: { flat: 0.15, print: 0.2 }, glue: { cabin: 3, one: 1.5 }, glueWarn: 1, forward: 0.2, forwardShare: 0.9, flatLimit: 0.25, skirt: 6, draft: 5, plate: 3, border: 4,
  air: { top: 1, below: 2.5, groove: 0.8 }, thick: 0.8, least: 0.4, apart: 0.3, pillarWarn: 1.5, template: 1.2, cut: null, former: null, cell: null,
};
interface GlassCarOf {
  /** The sides lean in, in degrees. */
  lean: number;
  /** How far the screen's middle stands ahead of its sides, at 12 mm from the middle. */
  bow?: number;
  /** Pieces put on it, and taken off: 8 corners each. */
  on?: Corners[];
  off?: Corners[];
  /** Two windows a side (else one), or none. */
  sides?: 0 | 1 | 2;
  /** The way in, open underneath (else a floor). */
  floor?: boolean;
}
const brick = (a: number[], b: number[]): Corners => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? b[0]! : a[0]!, i & 2 ? b[1]! : a[1]!, i & 4 ? b[2]! : a[2]!]);
/** A made-up hollow car, 1 mm walls: a body 120 x 48, a cabin on it with a screen at 40 degrees, a rear window at 35, and windows in its sides. */
async function glassCar({ lean, bow = 0, on = [], off = [], sides = 2, floor = false }: GlassCarOf) {
  const l = (lean * Math.PI) / 180, front = 40, rear = 35;
  // Its planes, t in from the outside.
  const xf = (z: number, t = 0, y = 0) => -42 + (z - 12) / tan(front) + t / Math.sin((front * Math.PI) / 180) + (bow * y * y) / 144;
  const xr = (z: number, t = 0) => 50 - (z - 12) / tan(rear) - t / Math.sin((rear * Math.PI) / 180);
  const yw = (z: number, t = 0) => 21 - (z - 12) * Math.tan(l) - t / Math.cos(l);
  const cabin = (z0: number, z1: number, t: number): Corners => [z0, z1].flatMap((z) => [...Array.from({ length: 25 }, (_, i) => { const y = yw(z, t) * (i / 12 - 1); return [xf(z, t, y), y, z]; }), [xr(z, t), -yw(z, t), z], [xr(z, t), yw(z, t), z]]);
  // A window: its corners on the skin, its outline every 0.8 mm, and what to take off for it.
  const cuts: Corners[] = [], windows: { key: string; id: string; role: string; name: string; label: string; kind: string; points: P3[]; normal: P3; pair: string | null; at: (p: P3, deep: number) => P3; inner: P3[] }[] = [];
  const add = (key: string, pair: string | null, corners: [number, number][], on3: (a: number, b: number) => P3, normal: P3) => {
    const points = corners.flatMap(([a, b], i) => {
      const [c, d] = corners[(i + 1) % corners.length]!, n = Math.max(2, Math.ceil(Math.hypot(c - a, d - b) / 0.8));
      return Array.from({ length: n }, (_, k) => on3(a + ((c - a) * k) / n, b + ((d - b) * k) / n));
    });
    const at = (p: P3, deep: number): P3 => [p[0] - deep * normal[0], p[1] - deep * normal[1], p[2] - deep * normal[2]];
    cuts.push(corners.flatMap(([a, b]) => [at(on3(a, b), -4), at(on3(a, b), 3.5)]));
    // Spots on the skin all over it.
    const mid = [0, 1].map((k) => corners.reduce((s, c) => s + c[k]!, 0) / 4), inner = corners.flatMap(([a, b], i) => [0.1, 0.35, 0.6, 0.8].flatMap((s) => [0, 0.5].map((t) => { const [c, d] = corners[(i + 1) % 4]!; return on3(mid[0]! + s * (a + (c - a) * t - mid[0]!), mid[1]! + s * (b + (d - b) * t - mid[1]!)); })));
    const id = key.split(':')[0]!;
    windows.push({ key, id, role: id.replace(/\d/, ''), name: key, label: id === 'screen' ? 'FRONT' : id === 'rear' ? 'REAR' : key.slice(-1) + id.slice(-1), kind: 'inside', points, normal, pair, at, inner });
  };
  add('screen:C', null, [[18, -15], [31, -12], [31, 12], [18, 15]], (z, y) => [xf(z, 0, y), y, z], [-Math.sin((front * Math.PI) / 180), 0, Math.cos((front * Math.PI) / 180)]);
  add('rear:C', null, [[18, -14], [31, -12], [31, 12], [18, 14]], (z, y) => [xr(z), y, z], [Math.sin((rear * Math.PI) / 180), 0, Math.cos((rear * Math.PI) / 180)]);
  for (const [i, x] of ([[-22, -1, -13], [2, 24, 14]] as const).slice(0, sides).entries())
    for (const s of [-1, 1] as const) add(`side${i + 1}:${s < 0 ? 'L' : 'R'}`, `side${i + 1}:${s < 0 ? 'R' : 'L'}`, i ? [[x[0], 19], [x[1], 19], [x[2], 29], [x[0], 29]] : [[x[0], 19], [x[1], 19], [x[1], 29], [x[2], 29]], (a, z) => [a, s * yw(z), z], [0, s * Math.cos(l), Math.sin(l)]);
  const hulls = async (list: readonly Corners[]) => (list.length ? client.hulls(Float64Array.from(list.flat(2)), Uint32Array.from(list.map((_, i) => list.slice(0, i).reduce((n, c) => n + c.length, 0)))) : []);
  const outer = await client.union([...(await hulls([brick([-60, -24, 0], [60, 24, 16]), cabin(12, 34, 0)]))]);
  let solid = await client.subtract(outer, await hulls([brick([-59, -23, floor ? 1 : -1], [59, 23, 15]), cabin(11, 33, 1), ...cuts]));
  if (off.length) solid = await client.subtract(solid, await hulls(off));
  if (on.length) solid = await client.union([solid, ...(await hulls(on))]);
  const m = await client.mesh(solid);
  const body: Body = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const car = await ask('car', { wall: 1, windows, lamps: [], pillarWarn: 1.5 }, body);
  return { body, solid, car, windows, usual: { ...glassUsual, car: car.car }, xf, xr, yw };
}
type MadeCar = Awaited<ReturnType<typeof glassCar>>;
/** Closed, one part, nothing through itself, and none of it in the body (mm3). */
async function wholeAndClear(m: Body, car: MadeCar) {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const st = meshStats(m);
  assert.deepEqual([st.openEdges, st.faultyEdges, st.parts], [0, 0, 1]);
  const s = await client.solid(Float64Array.from(m.positions), m.indices);
  return (await client.info(await client.intersect([s, car.solid]))).volume;
}
/** How far behind the skin a window's glass begins, square to it, all over the window. */
function deepAt(glass: Body, w: MadeCar['windows'][number]) {
  const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
  const cast = rayCaster(glass.positions, glass.indices);
  return w.inner.map((p) => cast(w.at(p, -1), w.normal.map((v) => -v)) - 1);
}
const middle = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]!;

test('Glass: one glass for the cabin: as deep as told, clear of the body, its buck whole, its holes open to the hollow', { skip: !built && 'engine not built' }, async () => {
  for (const lean of [8, 15]) {
    const car = await glassCar({ lean, bow: 2 });
    assert.deepEqual([car.car.hollow, car.car.forgotten, car.car.warnings.map((w) => w.code)], [true, [], []]);
    const v = await ask('cabin', { ...car.usual, glue: 3 });
    assert.ok(v.made, JSON.stringify(v.why));
    const glass = pieceOf(v, 'cabin', 'glass'), buck = pieceOf(v, 'cabin', 'buck');
    const inside = await wholeAndClear(glass, car);
    assert.ok(inside < 0.02, `${inside} mm3 in the body`);
    const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
    const st = meshStats(buck);
    assert.deepEqual([st.openEdges, st.faultyEdges, st.parts, (v as { crossing?: number }).crossing], [0, 0, 1, 0]);
    assert.ok(v.room.least > 0 && v.room.median > 0.05 && v.room.median < 0.2, JSON.stringify(v.room));
    for (const w of v.windows) {
      const deep = deepAt(glass, car.windows.find((q) => q.key === w.key)!);
      assert.ok(Math.abs(middle(deep) - w.depth.median) < 0.06, `${w.key}: ${middle(deep)} by rays, told ${w.depth.median}`);
      if (w.forward) assert.ok(Math.abs(middle(deep) - 0.2) < 0.08, `${w.key} forward: ${middle(deep)}`);
    }
    assert.deepEqual(v.windows.filter((w) => /screen|rear/.test(w.key)).map((w) => w.forward), [true, true]);
    // Straight up through its holes: as many ways through as it says, the grooves' among them.
    const { rayCaster }: typeof import('../src/geometry/rays.ts') = require('../src/geometry/rays.ts');
    const cast = rayCaster(buck.positions, buck.indices), { min, max } = st.bounds, n = [0, 1].map((k) => Math.floor((max[k]! - min[k]!) / 0.3)), free = new Uint8Array(n[0]! * n[1]!);
    for (let i = 0; i < free.length; i++) free[i] = +!Number.isFinite(cast([min[0]! + 0.15 + 0.3 * (i % n[0]!), min[1]! + 0.15 + 0.3 * Math.floor(i / n[0]!), min[2]! - 1], [0, 0, 1]));
    let through = 0;
    for (let i = 0; i < free.length; i++) {
      if (!free[i]) continue;
      const todo = [i];
      through++, (free[i] = 0);
      while (todo.length) {
        const c = todo.pop()!;
        for (const d of [1, -1, n[0]!, -n[0]!, n[0]! + 1, n[0]! - 1, 1 - n[0]!, -1 - n[0]!]) if (free[c + d]) (free[c + d] = 0), todo.push(c + d);
      }
    }
    assert.ok((v as unknown as { air: { groove: number } }).air.groove > 4 && through >= (v as unknown as { air: { groove: number } }).air.groove, `${through} ways through`);
    // The cut line: a glue edge under the lowest window.
    const low = Math.min(...car.windows.flatMap((w) => w.points.map((p) => p[2])));
    assert.ok(Math.min(v.cut.front, v.cut.rear) > low - 4.5 && Math.max(v.cut.front, v.cut.rear) < low - 1.5, JSON.stringify(v.cut));
  }
});

test('Glass: left and right come forward together, on the side that can do it less', { skip: !built && 'engine not built' }, async () => {
  // A strip behind the right one's lower edge: that one can follow less.
  const car = await glassCar({ lean: 15, on: [brick([4, 14.2, 17], [21, 16.6, 19.9])] });
  const at = async (forwardShare: number) => (await ask('cabin', { ...car.usual, glue: 3, forwardShare })).windows.filter((w) => /side2/.test(w.key));
  const [l, r] = await at(0.5);
  assert.equal(l!.follows, r!.follows);
  const own = (await ask('facts', car.usual)).windows.filter((w) => /side2/.test(w.key));
  assert.ok(own[0]!.followsOwn! - own[1]!.followsOwn! > 0.03, JSON.stringify(own.map((w) => w.followsOwn)));
  assert.ok(Math.abs(l!.follows - own[1]!.followsOwn!) < 0.02);
  const between = (own[0]!.followsOwn! + own[1]!.followsOwn!) / 2;
  assert.deepEqual((await at(between)).map((w) => w.forward), [false, false]);
  assert.deepEqual((await at(own[1]!.followsOwn! - 0.01)).map((w) => w.forward), [true, true]);
  assert.deepEqual((await at(1.01)).map((w) => w.forward), [false, false]);
});

test('Glass: a buck for each window, flat sheet and printed clear: whole, clear of the body and of each other', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const car = await glassCar({ lean: 12, bow: 2 }), u = { ...car.usual, glue: 1.5 };
  const buck = await ask('buck', u), flat = await ask('flat', { ...u, gap: 0.15 }), print = await ask('print', { ...u, gap: 0.2 });
  const solids: Record<string, number[]> = {};
  for (const [name, v, deep] of [['buck', buck, 0.3], ['flat', flat, 1.15], ['print', print, 0.2]] as const) {
    assert.deepEqual(v.pieces.map((p) => [p.key, p.made]), car.windows.map((w) => [w.key, true]), name);
    solids[name] = [];
    for (const p of v.pieces) {
      const glass = pieceOf(v, `${name}:${p.key}`, 'glass'), w = car.windows.find((q) => q.key === p.key)!;
      assert.ok((await wholeAndClear(glass, car)) < 0.01, `${name} ${p.key} in the body`);
      if (!(name === 'flat' && p.key === 'screen:C')) assert.ok(Math.abs(middle(deepAt(glass, w)) - deep) < 0.06, `${name} ${p.key}: ${middle(deepAt(glass, w))} deep`);
      assert.ok(Math.abs(p.depth.median - middle(deepAt(glass, w))) < (p.key === 'screen:C' ? 0.15 : 0.06), `${name} ${p.key} told ${p.depth.median}, ${middle(deepAt(glass, w))} by rays`);
      solids[name]!.push(await client.solid(Float64Array.from(glass.positions), glass.indices));
      const st = meshStats(pieceOf(v, `${name}:${p.key}`, name === 'buck' ? 'buck' : 'print'));
      assert.deepEqual([st.openEdges, st.faultyEdges, st.parts], [0, 0, 1], `${name} ${p.key}`);
      assert.ok(p.glue.median > 0.8 && p.glue.median < 1.7, `${name} ${p.key} glue ${JSON.stringify([p.glue.least, p.glue.median])}`);
    }
    const all = solids[name]!;
    for (let i = 0; i < all.length; i++) assert.ok((await client.info(await client.intersect([all[i]!, await client.union(all.filter((_, k) => k !== i))]))).volume < 1e-3, `${name}: two touch`);
  }
  for (const p of buck.pieces) assert.ok(p.holes > 0, `${p.key}: no air holes`);
  for (const p of print.pieces) assert.ok(p.least > 0.6 && p.through > 0.6, `${p.key}: ${p.least} thin, ${p.through} seen through`);
  // Rolled out: as much sheet as the glass in the car.
  const area = (ring: readonly (readonly number[])[]) => Math.abs(ring.reduce((s, p, i) => s + p[0]! * ring[(i + 1) % ring.length]![1]! - p[1]! * ring[(i + 1) % ring.length]![0]!, 0)) / 2;
  for (const p of flat.pieces) {
    const { volume } = await client.info(solids.flat![flat.pieces.indexOf(p)]!);
    assert.ok(Math.abs(area(p.cut) / (volume / 0.5) - 1) < (p.type === 'plane' ? 0.003 : 0.01), `${p.key}: ${area(p.cut)} rolled out, ${volume / 0.5} in the car`);
    if (p.key === 'screen:C') assert.ok(p.type !== 'plane' && p.off < 0.25, `${p.type} ${p.off}`);
    else {
      // As wide along the car (the rear: across it) as the opening.
      const w = car.windows.find((q) => q.key === p.key)!, k = p.key === 'rear:C' ? 1 : 0, long = (v: number[]) => Math.max(...v) - Math.min(...v);
      const wide = long(p.window.map((q) => q[0] * p.up[1] - q[1] * p.up[0])), real = long(w.points.map((q) => q[k]!));
      assert.equal(p.type, 'plane');
      assert.ok(Math.abs(wide - real) < 0.2, `${p.key}: ${wide} wide, ${real} on the car`);
    }
  }
  // Every way for one window, told beside each other.
  const one = await ask('window', { ...car.usual, key: 'side1:L', cabin: null });
  assert.deepEqual(Object.keys(one.ways).sort(), ['buck', 'cabin', 'flat', 'print']);
  for (const [name, w] of Object.entries(one.ways)) assert.ok(w.can && w.section!.body.length && w.section!.glass.length, name);
});

type EdgeSaid = { id: string; made: boolean; bent: boolean; depth: number }[];
/** Square to an outline, away from the middle of the car. */
function outward(p: readonly (readonly number[])[]) {
  const n = [0, 1, 2].map((k) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]!, [u, v] = [(k + 1) % 3, (k + 2) % 3]; return s + a[u]! * b[v]! - a[v]! * b[u]!; }, 0));
  const l = Math.hypot(...n) * (n.reduce((s, v, k) => s + v * p.reduce((t, a) => t + a[k]! - (k === 2 ? 15 : 0), 0), 0) < 0 ? -1 : 1);
  return n.map((v) => v / l);
}
/** The triangles of a body that stay clear of all these places by so much, as text. */
function facesAway(m: Body, places: readonly (readonly number[])[], by: number) {
  const out = new Set<string>();
  for (let i = 0; i < m.indices.length; i += 3) {
    const t = [0, 1, 2].map((k) => Array.from(m.positions.subarray(m.indices[i + k]! * 3, m.indices[i + k]! * 3 + 3)));
    // (a long one may pass a window with none of its corners near it)
    const n = Math.max(1, Math.ceil(Math.max(...t.map((v, j) => Math.hypot(...v.map((x, k) => x - t[(j + 1) % 3]![k]!)))) / 2)), spots = Array.from({ length: (n + 1) ** 2 }, (_, q) => [Math.floor(q / (n + 1)), q % (n + 1)]).filter(([a, b]) => a! + b! <= n).map(([a, b]) => t[0]!.map((x, k) => x + ((t[1]![k]! - x) * a! + (t[2]![k]! - x) * b!) / n));
    if (places.every((p) => spots.every((v) => Math.hypot(...v.map((x, k) => x - p[k]!)) > by))) out.add(t.map((v) => v.join()).sort().join('|'));
  }
  return out;
}

test('Master Hollow: a level edge round the windows: the outside stays, away from them all stays, and flat sheet lies on it', { skip: !built && 'engine not built' }, async () => {
  const car = await madeUpCar(), found = (await client.query('masteropenings', car, { chassis: null, wall: 1 })).value as import('../src/geometry/masterhollow.ts').MasterOpenings;
  const plain = await client.step('hollow', masterSettings(), [], car), even = await client.step('hollow', masterSettings({ seat: { width: 1.8, wall: 0.8 } }), [], car);
  const info = even.info as unknown as MasterSaid & { seat: EdgeSaid }, was = looks(plain), now = looks(even);
  assert.equal((plain.info as { seat?: unknown }).seat, undefined);
  assert.equal(info.crossings, 0);
  assert.deepEqual(info.seat.map((w) => [w.id, w.made]).sort(), found.windows.map((w) => [w.id, true]).sort());
  for (const [from, d] of [[[3.1, 1.3, 60], [0, 0, -1]], [[-45.2, 3.1, 60], [0, 0, -1]], [[1.3, -60, 11.2], [0, 1, 0]], [[1.3, 60, 17.2], [0, -1, 0]]] as [number[], number[]][]) assert.ok(Math.abs(was.skin(from, d).at - now.skin(from, d).at) < 1e-6);
  const edges = found.windows.flatMap((w) => w.points!), before = facesAway(plain, edges, 6), after = facesAway(even, edges, 6);
  // (a corner in the middle of a straight edge may go: the shape is the same)
  const gone = [...before].filter((t) => !after.has(t)).length;
  assert.ok(before.size > 500 && gone <= 6, `${gone} of ${before.size} triangles changed away from the windows`);
  const outlines = found.windows.map((w) => ({ key: `${w.id.replace(/[+-]$/, '')}:${w.id.endsWith('+') ? 'R' : w.id.endsWith('-') ? 'L' : 'C'}`, pair: null, role: w.id.replace(/\d?[+-]?$/, ''), label: w.id, kind: 'inside', points: w.points, normal: outward(w.points!) }));
  const flat = async (m: Body) => {
    const c = await ask('car', { wall: 1, windows: outlines, lamps: [], pillarWarn: 1.5 }, { positions: m.positions, indices: m.indices });
    return (await ask('flat', { ...glassUsual, car: c.car, glue: 1.5, gap: 0.15 })).pieces;
  };
  const on = await flat(even);
  for (const p of on) assert.ok(p.made && p.level && p.gap.median < 0.25, `${p.key}: ${JSON.stringify([p.made, p.level, p.gap?.median])}`);
});

test('Windows: a level edge where the wall steps: flat sheet lies less deep on it, and only the windows this step opens get one', { skip: !built && 'engine not built' }, async () => {
  // The wall thicker under the rear side window on the right.
  const car = await glassCar({ lean: 12, on: [brick([-1, 17.2, 16], [27, 19, 18.4])] }), w = car.windows.find((q) => q.key === 'side2:R')!;
  const outline = { id: 'side2+', name: 'Side', points: w.points, normal: w.normal, state: 'open', kind: 'inside' }, step = (more: object, seat: object = { seat: { width: 1.8, wall: 0.6 } }) => client.step('windows', { outlines: [{ ...outline, ...more }], depth: 3, minWall: 0.6, pane: 1, ...seat }, [], car.body);
  const even = await step({}), said = even.info as unknown as { seat?: EdgeSaid };
  assert.deepEqual(said.seat!.map((q) => [q.id, q.made]), [['side2+', true]]);
  assert.equal(((await step({}, {})).info as { seat?: unknown }).seat, undefined);
  assert.equal(((await step({ openedBy: 'master' })).info as { seat?: EdgeSaid }).seat?.length ?? 0, 0);
  const lies = async (m: Body) => {
    const c = await ask('car', { wall: 1, windows: car.windows, lamps: [], pillarWarn: 1.5 }, { positions: m.positions, indices: m.indices });
    return (await ask('flat', { ...car.usual, car: c.car, glue: 1.5, gap: 0.15 })).pieces.find((p) => p.key === 'side2:R')!;
  };
  const before = await lies(car.body), after = await lies(even);
  assert.ok(after.level && after.depth.median < before.depth.median - 0.2 && after.gap.median < 0.3, JSON.stringify([before.level, before.depth.median, after.level, after.depth.median, after.gap.median]));
});

test('Glass: no room asked, a lot of room, sizes no glass has, and a cut far outside the car', { skip: !built && 'engine not built' }, async () => {
  const car = await glassCar({ lean: 12 }), u = { ...car.usual, glue: 1.5 };
  for (const [way, more] of [['buck', { room: 0 }], ['flat', { gap: 0 }], ['print', { gap: 0 }], ['buck', { room: 0.4 }], ['flat', { gap: 0.4 }], ['print', { gap: 0.25 }], ['print', { gap: 0.5 }]] as const)
    for (const p of (await ask(way, { ...u, ...more })).pieces) {
      assert.ok(p.made && p.glue.median > 0.8, `${way} ${p.key}: ${p.glue?.median} to glue on`);
    }
  for (const more of [{ sheet: 1000 }, { room: 1000 }, { border: 1000 }]) await assert.rejects(ask('buck', { ...u, ...more }), /too large/);
  const far = await ask('cabin', { ...car.usual, glue: 3, cut: { front: -1900, rear: -1900, from: null, to: null } });
  assert.ok(!far.made || far.height < 60, `${far.height} mm high`);
  assert.ok(!far.made || far.warnings.some((w) => w.code === 'cut-moved'));
});

test('Glass: on a former, a bed and paper: apart, inside the sheet, true to size', { skip: !built && 'engine not built' }, async () => {
  const { meshStats }: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
  const car = await glassCar({ lean: 12 }), u = { ...car.usual, glue: 1.5 }, keys = car.windows.map((w) => w.key);
  await ask('buck', u), await ask('print', { ...u, gap: 0.2 }), await ask('flat', { ...u, gap: 0.15 });
  const lay = (way: string, more: object) => ask('layout', { car: u.car, pieces: keys.map((k) => `${way}:${k}`), size: null, space: null, border: 4, plate: 3, air: u.air, joined: true, ...more });
  const joined = await lay('buck', { for: 'former' });
  assert.deepEqual([joined.sheets.length, joined.sheets[0]!.fits, joined.sheets[0]!.items.length, joined.loose], [1, null, keys.length, []]);
  const st = meshStats(joined.made3[0]!.mesh);
  assert.deepEqual([st.openEdges, st.faultyEdges, st.parts], [0, 0, 1]);
  for (const k of [0, 1]) assert.ok(Math.abs(st.bounds.max[k]! + st.bounds.min[k]!) < 0.1 && Math.abs(st.bounds.max[k]! * 2 - joined.sheets[0]!.size[k]!) < 0.2, 'round the middle, as large as told');
  const loose = await lay('buck', { for: 'former', joined: false });
  assert.equal(meshStats(loose.made3[0]!.mesh).parts, keys.length);
  const small = await lay('buck', { for: 'former', size: [70, 90] });
  assert.ok(small.sheets.length > 1 && small.sheets.every((s) => s.fits && s.size[0] === 70), JSON.stringify(small.sheets.map((s) => s.items.length)));
  assert.equal(small.warnings.find((w) => w.code === 'sheets')!.count, small.sheets.length);
  const tiny = await lay('buck', { for: 'former', size: [35, 45] });
  assert.ok(tiny.loose.length && tiny.warnings.some((w) => w.code === 'former'));
  // What is too large for it is still made, each on a sheet of its own.
  assert.deepEqual(tiny.sheets.flatMap((s) => s.items.map((i) => i.piece)).sort(), keys.map((k) => `buck:${k}`).sort());
  assert.deepEqual(tiny.sheets.filter((s) => !s.fits).map((s) => s.items[0]!.piece), tiny.loose);
  assert.equal(tiny.made3.length, tiny.sheets.length);
  const bed = await lay('print', { for: 'bed' });
  assert.equal(meshStats(bed.made3[0]!.mesh).parts, keys.length);
  const paper = await lay('flat', { for: 'paper', page: 'letter' });
  const [a, b] = paper.sheets[0]!.check!;
  assert.ok(Math.abs(Math.hypot(b[0] - a[0], b[1] - a[1]) - 50.8) < 1e-6);
  const items = paper.sheets.flatMap((s) => s.items);
  assert.equal(items.length, keys.length);
  for (const i of items) assert.ok(i.cut!.every(([x, y]) => x > 9.9 && y > 9.9 && x < 206 && y < 269.5) && i.window!.length > 10 && Math.abs(Math.hypot(...i.up!) - 1) < 1e-3);
});

test('Glass: does it go in: straight, with a bend, tilted, past a post, or not through a floor', { skip: !built && 'engine not built' }, async () => {
  const goes = async (more: Partial<GlassCarOf>, known: object[] = []) => {
    const car = await glassCar({ lean: 12, ...more }), v = await ask('cabin', { ...car.usual, glue: 3 });
    assert.ok(v.made, JSON.stringify(v.why));
    const g = await ask('goes', { car: car.usual.car, pieces: ['cabin'], play: 0.2, mayBend: 0.9, known }, car.body);
    return { ...g.pieces[0]!, open: g.bottom.open, car };
  };
  const free = await goes({});
  assert.deepEqual([free.how, free.open, free.places, free.blocker ?? null], ['straight', true, [], null]);
  assert.deepEqual(free.path.at(-1), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
  // One window's own glass is larger than what it lies behind: it is tilted in.
  const u = { ...free.car.usual, glue: 1.5, gap: 0.2 };
  await ask('print', u);
  const one = await ask('goes', { car: u.car, pieces: ['print:screen:C', 'print:side1:L'], play: 0.2, mayBend: 0.9, known: [] }, free.car.body);
  for (const p of one.pieces) assert.ok(p.how === 'tilt' || p.how === 'straight', `${p.piece} ${p.how}`);
  assert.ok(one.pieces.some((p) => p.how === 'tilt'));
  // The glass is about 40 wide at its foot: rails that leave a little less.
  const wide = 19.05 - 1 / Math.cos(Math.PI / 15);
  const narrow = await goes({ on: [-1, 1].map((s) => brick([-10, s < 0 ? -23.5 : wide + 0.45, 3], [10, s < 0 ? -0.45 - wide : 23.5, 5])) });
  assert.ok(narrow.how === 'bend' && narrow.bend > 0.2 && narrow.bend < 0.9 && narrow.places.some((p) => p.side === 'L') && narrow.places.some((p) => p.side === 'R'), JSON.stringify([narrow.how, narrow.bend, narrow.places]));
  const shut = await goes({ floor: true });
  assert.deepEqual([shut.how, shut.open, shut.blocker!.kind], ['no', false, 'bottom']);
  // Arms under it on both sides that Anvil put there itself: named.
  const arms = await goes({ on: [-1, 1].map((s) => brick([-3, s < 0 ? -23.5 : 8, 2], [3, s < 0 ? -8 : 23.5, 4])) }, [{ id: 'post-1', what: 'post', name: 'Post 1', at: [0, -12, 3], r: 9 }, { id: 'post-2', what: 'post', name: 'Post 2', at: [0, 12, 3], r: 9 }]);
  assert.ok(arms.how === 'no' && arms.blocker?.kind === 'known' && /^post-[12]$/.test(arms.blocker.id!), JSON.stringify([arms.how, arms.blocker]));
});

test('Glass: what did not change is kept; a car it no longer has is said', { skip: !built && 'engine not built' }, async () => {
  const car = await glassCar({ lean: 11 }), u = { ...car.usual, glue: 3 };
  const first = await ask('cabin', u), same = await ask('cabin', u), skirt = await ask('cabin', { ...u, skirt: 8 });
  const reused = (v: object) => (v as { reused: string[] }).reused;
  assert.ok(!reused(first).includes('roll') && reused(same).includes('roll') && reused(skirt).includes('roll'));
  assert.deepEqual(same.windows, first.windows);
  assert.deepEqual([...pieceOf(same, 'cabin', 'glass').positions], [...pieceOf(first, 'cabin', 'glass').positions]);
  assert.ok(Math.abs(skirt.size[2] - first.size[2] - 2) < 0.01);
  for (const q of ['facts', 'cabin', 'buck', 'flat', 'print', 'layout'] as const) assert.equal((await ask(q, { ...u, car: 'none', pieces: [] })).gone, true, q);
  // The curve the glass follows, from the body before it was cut.
  const c = await ask('curve', { windows: car.windows }, car.body);
  assert.deepEqual(Object.keys((c as unknown as { curves: object }).curves).sort(), car.windows.map((w) => w.key).sort());
});

test('Glass: a forgotten opening, a shut window, something behind one, and no holes when none are asked', { skip: !built && 'engine not built' }, async () => {
  // A hole in the roof no window was drawn for.
  const holed = await glassCar({ lean: 12, off: [brick([-4, -6, 30], [8, 6, 36])] });
  assert.deepEqual(holed.car.forgotten.map((f) => f.where), ['top']);
  assert.ok(Math.abs(holed.car.forgotten[0]!.area - 144) < 20, `${holed.car.forgotten[0]!.area}`);
  // The left one filled again.
  const free = await glassCar({ lean: 12 });
  const shut = await glassCar({ lean: 12, sides: 1, on: [[-24, 1].flatMap((x) => [18, 30].flatMap((z) => [0, 1].map((t) => [x, -free.yw(z, t), z])))] });
  assert.ok(shut.car.warnings.some((w) => w.code === 'no-hole' && w.keys!.includes('side1:L')), JSON.stringify(shut.car.warnings));
  assert.equal((await ask('buck', { ...shut.usual, glue: 1.5 })).pieces.find((p) => p.key === 'side1:L')!.why!.code, 'no-hole');
  // Hanging into the screen's opening from the roof: a dent.
  const x = holed.xf(25), hang = await glassCar({ lean: 12, on: [brick([x - 1, -2, 24], [x + 12, 2, 26]), brick([x + 9, -2, 25], [x + 12, 2, 33.5])] });
  const v = await ask('cabin', { ...hang.usual, glue: 3, air: { top: 0, below: 0, groove: 0 } });
  assert.ok(v.made && v.warnings.some((w) => /dent|behind/.test(w.code) && w.keys!.includes('screen:C')) || !v.windows[0]!.forward, JSON.stringify(v.warnings));
  assert.ok((await wholeAndClear(pieceOf(v, 'cabin', 'glass'), hang)) < 0.02);
});

test('Glass: a pocket under a lip beside a window is seen past: the glass lies on the wall behind it', { skip: !built && 'engine not built' }, async () => {
  // Behind the left window's rear edge a second wall, 1.2 mm in, joined to the first one 1.7 mm further on.
  const plain = await glassCar({ lean: 12, sides: 1 });
  const slab = (x: number[], t: number[]): Corners => x.flatMap((a) => [17.5, 30.5].flatMap((z) => t.map((d) => [a, -plain.yw(z, d), z])));
  const car = await glassCar({ lean: 12, sides: 1, on: [slab([-1, 6], [2.2, 3.2]), slab([0.7, 6], [0.9, 2.3])] });
  const v = await ask('buck', { ...car.usual, gap: 0.1, glue: 1.5 });
  const glass = pieceOf(v, 'buck:side1:L', 'glass'), p = glass.positions, over: number[] = [];
  for (let i = 0; i < p.length; i += 3) if (p[i]! > -0.7 && Math.abs(p[i + 2]! - 24) < 3) over.push((plain.yw(p[i + 2]!) + p[i + 1]!) * Math.cos((12 * Math.PI) / 180));
  assert.ok(over.length > 20 && Math.min(...over) > 3.2, `${over.length} spots, from ${Math.min(...over)} mm in`);
  assert.ok((await wholeAndClear(glass, car)) < 0.02);
});

test('Glass: an outline drawn over a lip that stands out does not pull the glass out with it', { skip: !built && 'engine not built' }, async () => {
  const car = await glassCar({ lean: 12, sides: 1 }), rear = car.windows.find((w) => w.id === 'rear')!, mid = [0, 1, 2].map((k) => rear.points.reduce((s, p) => s + p[k]!, 0) / rear.points.length);
  const curve = [0.2, 0.4, 0.6, 0.8, 0.95].flatMap((t) => rear.points.map((p) => p.map((v, k) => mid[k]! + t * (v - mid[k]!)) as P3));
  // Its upper edge 2.5 mm out, as on a spoiler over it.
  const lifted = { ...rear, curve, points: rear.points.map((p) => (p[2] > 30.9 ? rear.at(p, -2.5) : p)) };
  const c = await ask('car', { wall: 1, windows: [lifted], lamps: [], pillarWarn: 1.5 }, car.body);
  const deep = deepAt(pieceOf(await ask('buck', { ...car.usual, car: c.car, gap: 0.1, glue: 1.5 }), 'buck:rear:C', 'glass'), rear);
  assert.ok(Math.max(...deep) - Math.min(...deep) < 0.15, `${Math.min(...deep)} to ${Math.max(...deep)}`);
});

test('Glass: a solid car, or a cut above the roof, comes back as an answer with its reason', { skip: !built && 'engine not built' }, async () => {
  const car = await glassCar({ lean: 12 });
  const high = await ask('cabin', { ...car.usual, glue: 3, cut: { front: 60, rear: 60, from: null, to: null } });
  assert.ok(high.made ? high.warnings.some((w) => w.code === 'cut-moved') : !!high.why!.code, JSON.stringify(high.why));
  const solid = await client.union(await client.hulls(Float64Array.from([brick([-60, -24, 0], [60, 24, 16]), brick([-40, -20, 12], [40, 20, 34])].flat(2)), Uint32Array.from([0, 8])));
  const m = await client.mesh(solid), body: Body = { positions: Float32Array.from(m.positions), indices: m.triangles };
  const c = await ask('car', { wall: 1, windows: [{ ...car.windows[2]!, pair: null, points: Array.from({ length: 40 }, (_, i) => { const t = (i % 10) / 10, k = Math.floor(i / 10), q = [[-20, 20], [0, 20], [0, 30], [-20, 30], [-20, 20]]; return [q[k]![0]! + t * (q[k + 1]![0]! - q[k]![0]!), -20, q[k]![1]! + t * (q[k + 1]![1]! - q[k]![1]!)]; }), normal: [0, -1, 0] }], lamps: [], pillarWarn: 1.5 }, body);
  assert.equal(c.hollow, false);
  const v = await ask('cabin', { ...glassUsual, car: c.car, glue: 3 });
  assert.equal(v.made, false);
  assert.ok(['solid', 'no-windows'].includes(v.why!.code), v.why!.code);
});
