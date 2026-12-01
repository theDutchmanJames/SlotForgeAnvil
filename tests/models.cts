'use strict';
// Test car models are never part of Anvil. anvil.local.json (not committed)
// may name the folders they are in: { "testModels": ["C:/path/to/models"] }.
// model('car.stl') gives the path of the first folder that has it, or a path
// that does not exist, so tests that need it are skipped.
const { existsSync, readFileSync }: typeof import('node:fs') = require('node:fs');
const { join }: typeof import('node:path') = require('node:path');

let folders: string[] = [];
try {
  const url = join(__dirname, '..', 'anvil.local.json');
  if (existsSync(url)) folders = [JSON.parse(readFileSync(url, 'utf8')).testModels ?? []].flat(); // untrusted: a local file
} catch {}

const model = (name: string) => folders.map((f) => join(f, name)).find(existsSync) ?? join('missing-test-models', name);

/** What `require('./models.cts')` returns. */
export type ModelsModule = { model: typeof model };
module.exports = { model };
