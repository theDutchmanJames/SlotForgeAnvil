'use strict';
// SlotForge Frame's chassis builder, as Anvil uses it (src/frame-builder.ts,
// the same steps as src/geometry/frame.worker.ts). Frame's source is shared
// from the project beside this one: a change there that breaks Anvil shows up here.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { existsSync }: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');

const frameThere = existsSync(path.join(__dirname, '../../Chassis/src/geometry/engine.ts'));

test("moving a post moves its mount, and Frame's builder makes the chassis again round it", { skip: !frameThere && 'SlotForge Frame is not beside Anvil' }, async () => {
  const { anvilChassis, applyAnvilSpots, cleanDesign, createEngine, newDesign, syncReferences }: typeof import('../src/frame-builder.ts') = await import('../src/frame-builder.ts');
  const Module = (await import('manifold-3d')).default;
  const wasm = await Module();
  wasm.setup();
  const engine = createEngine(wasm);
  // As a chassis file carries it: Frame's design as plain data.
  const design = JSON.parse(JSON.stringify(newDesign('1/43')));
  const build = (spots: { along: number; side: number; top?: number }[]) => {
    const d = cleanDesign(design);
    if (spots.length) {
      applyAnvilSpots(d, spots, d.car.wheelbase);
      syncReferences(d);
    }
    return anvilChassis(d, engine.build(d));
  };
  const first = build([]);
  assert.ok(first.chassis.posts.length > 0, 'the chassis has body mounts');
  assert.ok(first.mesh.indices.length > 0);
  // The first mount 3 mm further forward; the others where they were.
  const moved = first.chassis.posts.map((p, i) => (i === 0 ? { ...p, along: p.along - 3 } : p));
  const again = build(moved);
  assert.equal(again.chassis.posts[0]!.along, Math.round((first.chassis.posts[0]!.along - 3) * 100) / 100);
  assert.equal(again.chassis.posts.length, first.chassis.posts.length);
  // Built again round it: a different chassis, with its mount's top where it was (a flat mount).
  assert.notDeepEqual(Array.from(again.mesh.positions.slice(0, 300)), Array.from(first.mesh.positions.slice(0, 300)));
  assert.ok(Math.abs(again.chassis.posts[0]!.top - first.chassis.posts[0]!.top) < 0.05);

  // The guide holder 2 mm further forward, as the worker moves it: the chassis is built round it.
  const { find, on }: typeof import('../src/frame-builder.ts') = await import('../src/frame-builder.ts');
  const d = cleanDesign(design);
  const guide = find(d.chassis, 'guide');
  assert.ok(on(guide), 'the chassis has a guide holder');
  guide.params.along -= 2;
  syncReferences(d);
  const ahead = anvilChassis(d, engine.build(d));
  assert.equal(ahead.chassis.guideAhead, Math.round((first.chassis.guideAhead + 2) * 100) / 100);
  assert.notDeepEqual(Array.from(ahead.mesh.positions.slice(0, 300)), Array.from(first.mesh.positions.slice(0, 300)));

  // A longer wheelbase, as Frame changes it: the rear and the mounts behind the middle go with the rear axle.
  const { moveRear }: typeof import('../src/frame-builder.ts') = await import('../src/frame-builder.ts');
  const w = cleanDesign(design), was = w.car.wheelbase;
  w.car.wheelbase = was + 2;
  moveRear(w, was, was + 2);
  syncReferences(w);
  const longer = anvilChassis(w, engine.build(w));
  assert.equal(longer.chassis.wheelbase, Math.round((was + 2) * 100) / 100);
  first.chassis.posts.forEach((p, i) => {
    const q = longer.chassis.posts[i]!;
    assert.ok(Math.abs(q.along - (p.along > was / 2 ? p.along + 2 : p.along)) < 0.05, `post ${i + 1} at ${q.along}`);
  });
});
