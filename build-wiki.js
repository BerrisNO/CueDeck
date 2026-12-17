#!/usr/bin/env node
// Writes the wiki of the GitHub repository into ../CueDeck-wiki (a clone of BerrisNO/CueDeck.wiki.git):
// the pages in wiki/, plus Installation (made from INSTALL.md without its headline).
//
// It checks that no page holds personal information and that every wiki link names a page that exists. It never
// deletes anything; files in the target that it did not write are listed.
//
// Run:  node build-wiki.js

'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const WIKI_TARGET = path.join(ROOT, '..', 'CueDeck-wiki');

function fail(message) {
  console.error(`\nNOTHING WAS WRITTEN: ${message}`);
  process.exit(1);
}

// The wiki: the pages in wiki/, and the install guide without its own headline (the wiki shows the page name).
const wikiPages = fs.readdirSync(path.join(ROOT, 'wiki')).filter(name => name.endsWith('.md')).sort()
  .map(name => ({ name, data: fs.readFileSync(path.join(ROOT, 'wiki', name)) }));
const install = fs.readFileSync(path.join(ROOT, 'INSTALL.md'), 'utf8').replace(/^# .*\r?\n+/, '');
wikiPages.push({ name: 'Installation.md', data: Buffer.from(install, 'utf8') });

// ---------------------------------------------------------------- checks
// The same personal-information check as the release build.
const FORBIDDEN = [
  [/[A-Za-z]:[\\/]+Users[\\/]/, 'an absolute Windows user path'],
  [/\/(?:Users|home)\/[^\s/<>"']+\//, 'an absolute user path'],
  [/[\w.+-]+@(?:gmail|outlook|hotmail|live|icloud)\./i, 'an e-mail address'],
];
const localWords = path.join(ROOT, 'release-check.local.json');
if (fs.existsSync(localWords)) {
  for (const word of JSON.parse(fs.readFileSync(localWords, 'utf8'))) {
    FORBIDDEN.push([new RegExp(String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), 'a word from release-check.local.json']);
  }
}
const problems = [];
for (const file of wikiPages.map(page => ({ name: `wiki/${page.name}`, data: page.data }))) {
  const text = file.data.toString('latin1');
  for (const [pattern, what] of FORBIDDEN) {
    const hit = pattern.exec(file.name) || pattern.exec(text);
    if (hit) problems.push(`${file.name}: contains ${what} ("${hit[0]}")`);
  }
}
if (problems.length) fail(`personal information in wiki pages:\n  ${problems.join('\n  ')}`);

const links = text => [...text.matchAll(/(?:\]\(|src=")(?!https?:|#|mailto:)([^)"\s]+)/g)].map(match => match[1]);
const pageNames = new Set(wikiPages.map(page => page.name.replace(/\.md$/, '')));
for (const page of wikiPages) {
  for (const link of links(page.data.toString('utf8'))) {
    if (!pageNames.has(link.split('#')[0])) fail(`wiki/${page.name} links to "${link}", and there is no wiki page of that name`);
  }
}

// ---------------------------------------------------------------- write
function write(target, files, label) {
  if (target === ROOT || target.startsWith(ROOT + path.sep)) fail(`${label} must be outside the source folder`);
  for (const file of files) {
    const to = path.join(target, file.name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, file.data);
  }
  // Files already there that are no longer written are only reported — nothing is deleted.
  const existing = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (prefix === '' && entry.name.startsWith('.git')) return [];        // .git, .gitignore, .github
    const rel = prefix + entry.name;
    return entry.isDirectory() ? existing(path.join(dir, entry.name), `${rel}/`) : [rel];
  });
  const extra = existing(target).filter(rel => !files.some(file => file.name === rel));
  console.log(`${label}: ${target}`);
  for (const file of files) console.log(`  ${file.name}`);
  if (extra.length) console.log(`  also in that folder, not written by this script — check that they belong there:\n    ${extra.join('\n    ')}`);
}

write(WIKI_TARGET, wikiPages, 'Wiki');
console.log(`\n${wikiPages.length} wiki pages.`);
