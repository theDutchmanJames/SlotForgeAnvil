'use strict';
import type { Mesh} from '../src/geometry/types.ts';
import type { PostType } from '../src/geometry/posts.ts';
type Vec3 = import('../src/geometry/types.ts').Vec3;
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { bounds, meshStats}: typeof import('../src/geometry/engine.ts') = require('../src/geometry/engine.ts');
const { volume }: typeof import('../src/geometry/shell.ts') = require('../src/geometry/shell.ts');
const { POST_TYPES, applyPosts, fitTestPiece, loosePost, postProfile, postTroubles, revolve }: typeof import('../src/geometry/posts.ts') = require('../src/geometry/posts.ts');
const { readSTLMesh }: typeof import('../src/geometry/stl-mesh.ts') = require('../src/geometry/stl-mesh.ts');
const { model }: import('./models.cts').ModelsModule = require('./models.cts');

// A 100 × 40 × 30 shell with a 1 mm wall, open underneath, centred on Y = 0.
const { hollowBox }: import('./shapes.cts').ShapesModule = require('./shapes.cts');
const { built, replayEngine, stopEngine }: import('./engine-test.cts').EngineTestModule = require('./engine-test.cts');
const { after: afterAll }: typeof import('node:test') = require('node:test');
afterAll(() => stopEngine());
const shell = () => hollowBox(100, 40, 30, 8, 1, 0.5);
// Only the post: the faces added after the body.
const postPart = (body: Mesh, out: Mesh) => ({
  positions: out.positions.slice(body.positions.length),
  indices: Uint32Array.from(out.indices.slice(body.indices.length), (v) => v - body.positions.length / 3),
});

test('a turned profile is closed and faces outwards', () => {
  for (const t of Object.values(POST_TYPES)) {
    const m = revolve(postProfile(t, 0, 20, 10), 0, 0, 24);
    const mesh = { positions: Float32Array.from(m.positions), indices: Uint32Array.from(m.indices) };
    const s = meshStats(mesh);
    assert.equal(s.openEdges, 0, t.name);
    assert.equal(s.faultyEdges, 0, t.name);
    assert.ok(volume(mesh) > 0, 'faces outwards');
  }
});

test('an automatic post reaches from the chassis into the roof but not through it', () => {
  const body = shell();
  const out = applyPosts(body, { posts: [{ x: 50, y: 0, base: 4 }], type: POST_TYPES.screw });
  assert.equal(out.info.made, 1);
  assert.deepEqual(out.info.warnings, []);
  const b = bounds(postPart(body, out).positions);
  assert.ok(Math.abs(b.min[2] - 4) < 1e-4, `bottom ${b.min[2]}`);
  assert.ok(b.max[2] > 29.1 && b.max[2] < 29.7, `top ${b.max[2]} (roof underside 29, outside 30)`);
  assert.ok(Math.abs(b.size[0] - (4 + 2 * 1.2)) < 0.05, 'flared top');
  const p = meshStats(postPart(body, out));
  assert.equal(p.openEdges + p.faultyEdges, 0);
});

test('a fixed-length post hangs from the roof with a cut mark at the chassis', () => {
  const body = shell();
  const out = applyPosts(body, { posts: [{ x: 50, y: 0, base: 4, length: 30 }], type: POST_TYPES.screw });
  const post = postPart(body, out);
  const b = bounds(post.positions);
  assert.ok(Math.abs(b.max[2] - b.min[2] - 30) < 1e-3);
  // The groove: points just inside the post radius at the base height.
  let groove = false;
  for (let i = 0; i < post.positions.length; i += 3) {
    const r = Math.hypot(post.positions[i] - 50, post.positions[i + 1]);
    if (Math.abs(post.positions[i + 2] - 4) < 1e-3 && r < 1.99 && r > 1.7) groove = true;
  }
  assert.ok(groove, 'cut mark at the base');
});

test('posts warn when there is nothing above them or when too short', () => {
  const body = shell();
  const out = applyPosts(body, {
    posts: [
      { x: 150, y: 0, base: 4 },
      { x: 50, y: 0, base: 4, length: 10 },
    ],
    type: POST_TYPES.socket,
  });
  assert.equal(out.info.made, 1);
  assert.ok(out.info.warnings.some((w) => w.startsWith('No body above')));
  assert.ok(out.info.warnings.some((w) => w.includes('too short')));
  assert.throws(() => applyPosts(body, { posts: [], type: { outer: 2, hole: 3 } as unknown as PostType })); // deliberately wrong input
});

test('the step tells how much of each post has the body over it', () => {
  // The roof ends at x = 100.
  const posts = [50, 99, 150].map((x) => ({ x, y: 0, base: 4 }));
  const { stands } = applyPosts(shell(), { posts, type: POST_TYPES.screw }).info;
  assert.deepEqual(stands.map((s) => s.made), [true, true, false]);
  assert.deepEqual([stands[0]!.roof, stands[2]!.roof], [1, 0]);
  assert.ok(stands[1]!.roof > 0.3 && stands[1]!.roof < 1, String(stands[1]!.roof));
});

test('a post in a window or without a roof is named by its number, and the others are not', () => {
  const rear: Vec3[] = [[20, -15, 24], [20, 15, 24], [42, 15, 33], [42, -15, 33]], windows = [{ name: 'Rear window', points: rear }];
  const posts = [{ x: 0, y: 0 }, { x: 18, y: 0 }, { x: 30, y: 6 }, { x: 30, y: -6 }, { x: 80, y: 0 }], p = { posts, type: POST_TYPES.screw };
  const bare = (x: number, y: number) => `No body above this post (at ${x.toFixed(1)}, ${y.toFixed(1)})`;
  const warnings = [bare(30, 6), bare(30, -6), bare(80, 0)], ok = { made: true, roof: 1 }, none = { made: false, roof: 0 };
  assert.deepEqual(postTroubles(p, { warnings, stands: [ok, { made: true, roof: 0.8 }, none, none, none] }, windows), [
    'Post 2 stands partly in the rear window. Move it.',
    'Posts 3 and 4 stand in the rear window: there is no roof over them, so they are not made. Move them.',
    'Post 5 has no body over it, so it is not made. Move it.',
  ]);
  // An engine that does not tell how they stand: by its warnings alone.
  assert.deepEqual(postTroubles(p, { warnings: [bare(30, 6)] }), ['Post 3 has no body over it, so it is not made. Move it.']);
  assert.deepEqual(postTroubles(p, { warnings: [], stands: posts.map(() => ok) }, windows), [], 'a roof over all of them: nothing to say');
  // Beside a window or at the nose: a real part bare is told, a spot at the edge of the flare is not.
  assert.deepEqual(postTroubles(p, { warnings: [], stands: [{ made: true, roof: 0.97 }, ok, ok, ok, { made: true, roof: 0.84 }] }), ['Post 5 is only partly under the body. Move it.']);
  assert.deepEqual(postTroubles(p, null), []);
});

test('what else is wrong with a post is told by its number too', () => {
  const p = { posts: [{ x: 1, y: 2 }, { x: -10.04, y: 0 }], type: POST_TYPES.screw };
  assert.deepEqual(postTroubles(p, { warnings: ['Very short: the body is almost on the chassis here (at -10.0, 0.0)', 'Posts 1 and 2 run into each other.', 'Something (at 90.0, 0.0)'] }), [
    'Post 2: very short: the body is almost on the chassis here.', 'Posts 1 and 2 run into each other.', 'Something (at 90.0, 0.0).',
  ]);
});

test('loose post and fit test piece are closed solids', () => {
  for (const m of [loosePost(POST_TYPES.screw, 12), fitTestPiece(POST_TYPES.socket)]) {
    const s = meshStats(m);
    assert.equal(s.openEdges + s.faultyEdges, 0);
    assert.ok(volume(m) > 0);
  }
  assert.ok(Math.abs(bounds(loosePost(POST_TYPES.screw, 12).positions).size[2] - 12) < 1e-4);
});

const MAIN3 = model('Main3.stl');
test('test car Main3: two posts under the roof after hollowing', { skip: (!existsSync(MAIN3)) || (!built && 'engine not built') }, async () => {
  const src = readSTLMesh(readFileSync(MAIN3));
  const steps = [
    { id: 'o', type: 'orient', enabled: true, params: { front: '+z', up: '+y' } },
    { id: 'f', type: 'floor', enabled: true, params: { mode: 'cut', at: 4.5 } },
    { id: 'h', type: 'hollow', enabled: true, params: { wall: 1 } },
  ];
  const body = (await replayEngine(src, steps)).mesh;
  const b = bounds(body.positions);
  const x1 = b.min[0] + b.size[0] * 0.3, x2 = b.min[0] + b.size[0] * 0.7;
  const posts = [x1, x2].map((x) => ({ x, y: 0, base: 3 }));
  const { mesh, results } = await replayEngine(src, [...steps, { id: 'p', type: 'posts', enabled: true, params: { posts, type: POST_TYPES.screw } }]);
  assert.equal(results[3].state, 'ok', JSON.stringify(results[3]));
  assert.equal((results[3].info as { made: number }).made, 2, JSON.stringify(results[3].info));
  const top = bounds(mesh.positions).max[2];
  assert.ok(Math.abs(top - b.max[2]) < 1e-4, 'nothing pokes out of the roof');
});
