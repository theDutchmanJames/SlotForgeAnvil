'use strict';
// The fast pictures and grids behind the window and lamp search (engine/src/depthview.h, flatgrid.h) against single rays and the plain way:
// the same to the last bit, on bodies made to be awkward. Skipped when the engine is not built (npm run engine).
const { test, before, after }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { EngineProcess, enginePath }: import('../desktop/engine-process.cts').EngineProcessModule = require('../desktop/engine-process.cts');
const { EngineClient }: typeof import('../src/engine-native/client.ts') = require('../src/engine-native/client.ts');
type P3 = [number, number, number];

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

/** Numbers from 0 to 1, the same every time. */
function dice(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const bodyOf = (tris: P3[][]) => ({ positions: Float32Array.from(tris.flat(2)), indices: Uint32Array.from({ length: tris.length * 3 }, (_, i) => i) });
/** Triangles of every size, slivers and flat ones among them, some there twice and some twice the other way round. */
function heap(n: number) {
  const r = dice(1), at = (c: number, s: number) => c + (r() * 2 - 1) * s, out: P3[][] = [];
  for (let i = 0; i < n; i++) {
    const c: P3 = [r() * 100, r() * 100, r() * 100], s = 10 ** (r() * 5.5 - 4), p = () => c.map((v) => at(v, s)) as P3;
    const a = p(), b = p(), d = i % 5 ? p() : (a.map((v, k) => (v + b[k]!) / 2 + (i % 10 ? 1e-6 : 0)) as P3);
    out.push([a, b, d]);
    if (i % 7 === 0) out.push([a, b, d]);
    if (i % 11 === 0) out.push([a, d, b]);
  }
  return out;
}
/** Boxes on whole steps, in and against each other: rays along the axes run through their corners and along their sides. */
function boxes(n: number, off: P3 = [0, 0, 0]) {
  const r = dice(2), whole = (k: number) => Math.floor(r() * k), out: P3[][] = [];
  // (the outer two make the whole 64 long, so that the pictures' steps are its own)
  const list: [P3, P3][] = [[[0, 0, 0], [4, 4, 4]], [[60, 60, 60], [4, 4, 4]]];
  for (let i = 0; i < n; i++) list.push([[whole(13) * 4, whole(13) * 4, whole(13) * 4], [4 + whole(3) * 4, 4 + whole(3) * 4, 4 + whole(3) * 4]]);
  for (const [o, s] of list) {
    const v = Array.from({ length: 8 }, (_, k): P3 => [0, 1, 2].map((e) => off[e]! + o[e]! + (k & (1 << e) ? s[e]! : 0)) as P3);
    for (const [a, b, c, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] as const) out.push([v[a]!, v[b]!, v[c]!], [v[a]!, v[c]!, v[d]!]);
  }
  return out;
}

for (const [name, tris, edges] of [
  ['triangles of every size, some there twice', heap(2500), 0],
  ['boxes on whole steps', boxes(300), 5000],
  ['the same boxes 20 m off the middle', boxes(300, [20000, -7000, 500]), 5000],
] as const)
  test(`Pictures: every spot is what its own ray meets, on ${name}`, { skip }, async () => {
    const r = (await client.query('picturecheck', bodyOf(tris as P3[][]), { rounds: 16 })).value as Record<'spots' | 'hits' | 'edges' | 'wrong' | 'grids' | 'gridsWrong', number>;
    assert.ok(r.hits > 20000, `only ${r.hits} of ${r.spots} spots met the body`);
    assert.ok(r.edges >= edges, `only ${r.edges} spots right on an edge`);
    assert.equal(r.wrong, 0, `${r.wrong} of ${r.spots} spots differ from their ray`);
    assert.equal(r.gridsWrong, 0, `${r.gridsWrong} of ${r.grids} grids differ from the plain way`);
  });
