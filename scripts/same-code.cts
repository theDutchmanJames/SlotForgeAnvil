'use strict';
// Checks that typing a file changed no code: strips the types from each .ts file and
// compares what is left with the JavaScript it came from (the .js file in the commit
// given, by default the last one before the move to TypeScript). Comments, spacing,
// brackets and semicolons are ignored, and `.js` imports count the same as `.ts`.
// Run: node scripts/same-code.cts src/geometry/rays.ts src/project.ts …
const fs: typeof import('node:fs') = require('node:fs');
const { execFileSync }: typeof import('node:child_process') = require('node:child_process');
const { stripTypeScriptTypes }: typeof import('node:module') = require('node:module');

process.removeAllListeners('warning'); // stripTypeScriptTypes is marked experimental in Node 24
const BASE = process.env.SAME_CODE_BASE || '1da8d36^';

// Code as tokens, without what does not change behaviour.
function tokens(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1 ')
    .replace(/\.ts(['"?])/g, '.js$1')
    .replace(/[\s();]+/g, '');
}

let bad = 0;
for (const file of process.argv.slice(2)) {
  const old = execFileSync('git', ['show', `${BASE}:${file.replace(/\.ts$/, '.js')}`], { encoding: 'utf8' });
  const now = stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), { mode: 'strip' });
  const a = tokens(old), b = tokens(now);
  if (a === b) {
    console.log('same     ' + file);
    continue;
  }
  bad++;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  console.log(`CHANGED  ${file}\n   was: …${a.slice(Math.max(0, i - 60), i + 80)}\n   now: …${b.slice(Math.max(0, i - 60), i + 80)}`);
}
process.exitCode = bad ? 1 : 0;
