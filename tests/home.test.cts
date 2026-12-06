'use strict';
import type { Project } from '../src/project.ts';
const { test }: typeof import('node:test') = require('node:test');
const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const { when, renderHome }: typeof import('../src/home.ts') = require('../src/home.ts');
const { listing }: typeof import('../src/project.ts') = require('../src/project.ts');

test('Home: when a body was changed, in words', () => {
  const now = new Date(2026, 10, 30, 15, 0).getTime();
  assert.equal(when(now - 20e3, now), 'just now');
  assert.equal(when(now - 5 * 60e3, now), '5 min ago');
  assert.equal(when(now - 3 * 3600e3, now), '3 h ago');
  assert.equal(when(new Date(2026, 10, 29, 23, 0).getTime(), now), 'yesterday');
  assert.equal(when(new Date(2026, 10, 25, 9, 0).getTime(), now), '5 days ago');
});

test('Home: the bodies, the last one to carry on with, and finding one', () => {
  const p = (name: string, steps: number) => ({ name, source: { fileName: name + '.stl', bytes: new ArrayBuffer(2e6) }, steps: Array(steps).fill({}), parts: {} }) as Project; // test data: only what listing reads
  const a = { ...listing('a', p('Porsche <917>', 4)), saved: 2, opened: 9 };
  const b = { ...listing('b', p('Datsun', 2)), saved: 5, opened: 5 };
  assert.equal(a.size, 2e6);
  const html = renderHome({ bodies: [b, a] });
  assert.ok(html.includes('Porsche &lt;917&gt;'), 'names are escaped');
  assert.match(html, /Carry on where you left off[\s\S]*Porsche/, 'the body opened last is offered first');
  assert.ok(!html.includes('<script'), 'nothing runs');
  assert.ok(html.includes('2 bodies'), 'the count of bodies reads right');
  assert.ok(!html.includes('bodys'));
  const found = renderHome({ bodies: [b, a, b, a, b], query: 'datsun' });
  assert.ok(!found.match(/home-body"[^>]*data-id="a"/), 'the search leaves the others out');
  assert.ok(renderHome({ bodies: [] }).includes('No bodies yet'));
});
