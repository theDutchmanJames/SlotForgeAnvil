// Help: every tool in the menus has an article, and every article and link is whole.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const FILES = ['start', 'repair', 'scale', 'chassis', 'shell', 'shape', 'windows', 'posts', 'glass'];
const articles = (await Promise.all(FILES.map((f) => import(`../src/help/${f}.js`)))).flatMap((m) => m.default);
const ids = articles.map((a) => a.id);

test('help: every article has a title, a plain-words line and a body, and a unique id', () => {
  assert.equal(new Set(ids).size, ids.length);
  for (const a of articles) assert.ok(a.title && a.note && a.body, a.id);
});

test('help: related guides and the start page lead to articles that exist', () => {
  for (const a of articles) for (const r of a.related ?? []) assert.ok(ids.includes(r), `${a.id} → ${r}`);
  for (const id of ['first-body', 'opening', 'scale', 'hollow', 'chassis', 'final']) assert.ok(ids.includes(id), id);
});

test('help: every tool in the menus has its article', () => {
  const src = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  const menus = src.slice(src.indexOf('const MENUS'), src.indexOf('function renderAll'));
  const tools = [...menus.matchAll(/\['([a-z]+)', '[a-z]+', '[^']+'\]/g)].map((m) => m[1]);
  assert.ok(tools.length > 30);
  for (const t of tools) assert.ok(articles.some((a) => a.tool === t), t);
});
