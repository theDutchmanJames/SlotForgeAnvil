'use strict';
// Writes desktop/preload.cjs from desktop/preload.cts (part of npm run build). Electron runs
// the preload in a sandbox that cannot strip types, so this does it beforehand, with Node's own
// type stripping: the types become spaces and nothing else changes. preload.cjs is not kept in git.
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { stripTypeScriptTypes }: typeof import('node:module') = require('node:module');

process.removeAllListeners('warning'); // stripTypeScriptTypes is marked experimental in Node 24
const from = path.join(__dirname, 'preload.cts');
const to = path.join(__dirname, 'preload.cjs');
const js = stripTypeScriptTypes(fs.readFileSync(from, 'utf8'), { mode: 'strip' });
fs.writeFileSync(to, '// Generated from preload.cts by desktop/build-preload.cts. Do not edit.\n' + js);
