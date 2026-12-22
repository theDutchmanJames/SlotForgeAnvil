'use strict';
// The guided setup (src/guide.ts): moving between the steps, every tool in a step, the marks from Final check,
// and where you are kept with the body.
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { readFileSync }: typeof import('node:fs') = require('node:fs');
const { join }: typeof import('node:path') = require('node:path');
const { GUIDE_STEPS, IX, LAST, newGuide, cleanGuide, goStep, stepOfTool, guideMarks }: typeof import('../src/guide.ts') = require('../src/guide.ts');
const { newProject, encodeProjectFile, decodeProjectFile, snapshot, restore }: typeof import('../src/project.ts') = require('../src/project.ts');

test('guide: any step from any other, and a jump back remembers where you were', () => {
  for (let from = 0; from <= LAST; from++)
    for (let to = 0; to <= LAST; to++) {
      const g = goStep(newGuide(false, from), to, 'jump');
      assert.equal(g.step, to);
      assert.equal(g.came, to < from ? from : null);
    }
  const g = newGuide(true);
  goStep(g, 1, 'next');
  assert.deepEqual(g.done, ['model']);
  goStep(g, 99, 'next');
  assert.equal(g.step, LAST);
  goStep(g, IX.scale!, 'jump');
  goStep(g, LAST, 'return');
  assert.equal(g.came, null);
});

test('guide: every menu tool belongs to one step, and the chassis comes before Hollow', () => {
  const all = GUIDE_STEPS.flatMap((s) => s.tools);
  assert.equal(new Set(all).size, all.length);
  const src = readFileSync(join(__dirname, '..', 'src', 'main.ts'), 'utf8');
  const menus = src.slice(src.indexOf('const MENUS'), src.indexOf('const RAIL'));
  const tools = [...menus.matchAll(/\['([a-z]+)', '[a-z]+', '[^']+'(?:, '[^']+')?\]/g)].map((m) => m[1]!);
  assert.ok(tools.length > 30);
  for (const t of tools) assert.ok(stepOfTool(t) >= 0, t);
  assert.ok(IX.chassis! < IX.hollow!);
});

test('guide: Final check marks the step that fixes it, once it is reached', () => {
  const rows = [{ state: 'bad', tool: 'clearance' }, { state: 'warn', tool: 'hollow' }, { state: 'ok', tool: 'posts' }, { state: 'warn' }];
  const early = guideMarks(rows, IX.chassis!);
  assert.equal(early[IX.chassis!], 'b');
  assert.equal(early[IX.hollow!], '');
  const all = guideMarks(rows, LAST);
  assert.deepEqual([all[IX.hollow!], all[IX.posts!], all[LAST]], ['w', '', 'w']);
});

test('guide: kept with the body, outside undo, and a file can only say sensible things', () => {
  const p = newProject('car.stl', new ArrayBuffer(84), { front: '-x', up: '+z' } as never);
  assert.equal(decodeProjectFile(encodeProjectFile(p)).guide, undefined);
  const before = snapshot(p);
  p.guide = goStep(newGuide(true), 2, 'next');
  assert.deepEqual(decodeProjectFile(encodeProjectFile(p)).guide, p.guide);
  assert.equal(restore(p, before).guide?.step, 2);
  assert.equal(cleanGuide('x'), undefined);
  assert.deepEqual(cleanGuide({ step: 999, furthest: -4, done: ['scale', 'nope', 3], came: 1, tools: { scale: 'hollow', hollow: 'paint' } }), { on: true, step: LAST, furthest: LAST, done: ['scale'], came: null, tools: { hollow: 'paint' } });
});
