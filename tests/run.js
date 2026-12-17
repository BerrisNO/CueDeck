#!/usr/bin/env node
// Runs every test in this folder: node tests/run.js
// The tests load the real plugin.js in a sandbox (fake Stream Deck socket, fake UDP, no files written in the repo,
// no ports opened), so they are safe to run next to a Stream Deck and grandMA3 that are in use.
'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

let failed = 0;
for (const file of fs.readdirSync(__dirname).filter(f => /test\.js$/.test(f)).sort()) {
  const r = spawnSync(process.execPath, [path.join(__dirname, file)], { encoding: 'utf8' });
  const out = `${r.stdout}${r.stderr}`;
  const fails = out.split('\n').filter(line => /^\s*FAIL/.test(line));
  const ok = r.status === 0 && fails.length === 0 && !/FEILET/.test(out);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${file}`);
  if (!ok) console.log(fails.length ? fails.join('\n') : out.trim().split('\n').slice(-15).join('\n'));
}
console.log(failed ? `\n${failed} test file(s) failed` : '\nall tests passed');
process.exit(failed ? 1 : 0);
