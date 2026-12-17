#!/usr/bin/env node
// Builds the release package:  dist/CueDeck-<version>.zip   (version without a trailing .0: 1.0.0.0 -> 1.0.0)
//
//   app.cuedeck.streamDeckPlugin    the Stream Deck plugin (the .sdPlugin folder zipped, without logs and dev-only files)
//   grandMA3/CueDeck.xml            the grandMA3 plugin, in the format grandMA3 2.5 writes (Lua embedded in the XML)
//   grandMA3/CueDeck.lua            the same Lua as a file next to it
//   Profiles/CueDeck <model>.streamDeckProfile     starter profiles, one per Stream Deck model (see build-profiles.js)
//   CueDeck Install Guide.pdf       the install guide as a PDF (see build-manual.js); also written next to the zip
//   INSTALL.md                      the same guide as text
//   LICENSE.txt, CHANGELOG.md
//
// Run:  node build-release.js        (no dependencies; Node 20 or newer, and Chrome or Edge for the PDF)
//
// The build stops if the two halves disagree on the protocol version, or if anything personal (a user name, a show
// name, an absolute user path) has found its way into a file that would ship.

'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { zip } = require('./zip.js');
const { buildProfiles } = require('./build-profiles.js');
const { buildManual } = require('./build-manual.js');

const ROOT = __dirname;
const PLUGIN_FOLDER = 'app.cuedeck.sdPlugin';
const PLUGIN_DIR = path.join(ROOT, PLUGIN_FOLDER);
const ma3Package = require(path.join(PLUGIN_DIR, 'ma3', 'plugin-xml.js'));

// Not part of the product: runtime logs, the developer shim for old show files, OS clutter.
const NOT_SHIPPED = [/^logs\//, /\.log$/, /^ma3\/MA3Deck\.lua$/, /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/];

// Nothing that ships may contain these.
const FORBIDDEN = [
  [/[A-Za-z]:[\\/]+Users[\\/]/, 'an absolute Windows user path'],
  [/\/(?:Users|home)\/[^\s/<>"']+\//, 'an absolute user path'],
  [/[\w.+-]+@(?:gmail|outlook|hotmail|live|icloud)\./i, 'an e-mail address'],
];
// Words of your own that must never ship — a user name, a surname, the name of a show — go in release-check.local.json
// next to this file, as a list of strings: ["myusername", "my show"]. That file is git-ignored, so the words stay here.
const LOCAL_WORDS = path.join(__dirname, 'release-check.local.json');
if (fs.existsSync(LOCAL_WORDS)) {
  for (const word of JSON.parse(fs.readFileSync(LOCAL_WORDS, 'utf8'))) {
    FORBIDDEN.push([new RegExp(String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), 'a word from release-check.local.json']);
  }
}

function fail(message) {
  console.error(`\nBUILD FAILED: ${message}`);
  process.exit(1);
}

/** Every file below dir as a forward-slash path relative to it, sorted. */
function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const rel = prefix + entry.name;
    if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), `${rel}/`));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

// ---------------------------------------------------------------- collect
const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'manifest.json'), 'utf8'));
const version = manifest.Version;
if (!/^\d+(\.\d+){1,3}$/.test(version || '')) fail(`manifest.json has no usable Version ("${version}")`);
// File names use the short form, 1.0.0.0 -> 1.0.0 (the fourth part is only there because the manifest wants four).
const fileVersion = version.replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');

const pluginSource = fs.readFileSync(path.join(PLUGIN_DIR, manifest.CodePath), 'utf8');
try { new vm.Script(pluginSource, { filename: manifest.CodePath }); } catch (e) { fail(`${manifest.CodePath} does not parse: ${e.message}`); }

const lua = fs.readFileSync(path.join(PLUGIN_DIR, 'ma3', ma3Package.LUA_FILE));
const jsVersion = /^const SCRIPT_VERSION = (\d+);/m.exec(pluginSource)?.[1];
const luaVersion = /^local VERSION = (\d+)\b/m.exec(lua.toString('utf8'))?.[1];
if (!jsVersion || jsVersion !== luaVersion) {
  fail(`protocol versions differ: SCRIPT_VERSION = ${jsVersion} in ${manifest.CodePath}, VERSION = ${luaVersion} in ${ma3Package.LUA_FILE}`);
}

const xml = ma3Package.pluginXml(lua, version);
if (!ma3Package.luaFromXml(xml).equals(lua)) fail(`${ma3Package.XML_FILE} does not hold the same code as ${ma3Package.LUA_FILE}`);

const pluginFiles = listFiles(PLUGIN_DIR)
  .filter(rel => !NOT_SHIPPED.some(pattern => pattern.test(rel)))
  .map(rel => ({ name: `${PLUGIN_FOLDER}/${rel}`, data: fs.readFileSync(path.join(PLUGIN_DIR, rel)) }));
for (const needed of ['manifest.json', manifest.CodePath, `ma3/${ma3Package.LUA_FILE}`, 'ma3/plugin-xml.js']) {
  if (!pluginFiles.some(f => f.name === `${PLUGIN_FOLDER}/${needed}`)) fail(`${needed} is missing from the plugin folder`);
}

let profiles;
try { profiles = buildProfiles(); } catch (e) { fail(`starter profiles: ${e.message}`); }

let manual;
try { manual = buildManual(version); } catch (e) { fail(`install guide PDF: ${e.message}`); }

const install = fs.readFileSync(path.join(ROOT, 'INSTALL.md'));
const looseFiles = [
  { name: `grandMA3/${ma3Package.XML_FILE}`, data: xml },
  { name: `grandMA3/${ma3Package.LUA_FILE}`, data: lua },
  ...profiles.map(profile => ({ name: `Profiles/${profile.name}`, data: profile.data })),
  { name: 'CueDeck Install Guide.pdf', data: manual.pdf },
  { name: 'INSTALL.md', data: install },
  { name: 'LICENSE.txt', data: fs.readFileSync(path.join(ROOT, 'LICENSE')) },
  { name: 'CHANGELOG.md', data: fs.readFileSync(path.join(ROOT, 'CHANGELOG.md')) },
];
// A profile is a zip, and most of a PDF is compressed: their text is checked as it was before compression.
const profileTexts = profiles.flatMap(profile => profile.json.map(f => ({ name: `Profiles/${profile.name} > ${f.name}`, data: Buffer.from(f.text, 'utf8') })));
const manualText = { name: 'CueDeck Install Guide.pdf > text', data: Buffer.from(manual.text, 'latin1') };

// ---------------------------------------------------------------- check
const problems = [];
for (const file of [...pluginFiles, ...looseFiles, ...profileTexts, manualText]) {
  const text = file.data.toString('latin1');                 // binary files too: PNG text chunks can carry a path
  for (const [pattern, what] of FORBIDDEN) {
    const hit = pattern.exec(file.name) || pattern.exec(text);
    if (hit) problems.push(`${file.name}: contains ${what} ("${hit[0]}")`);
  }
}
if (problems.length) fail(`personal information in files that would ship:\n  ${problems.join('\n  ')}`);

// ---------------------------------------------------------------- write
const now = new Date();
const streamDeckPlugin = { name: `${PLUGIN_FOLDER.replace(/\.sdPlugin$/, '')}.streamDeckPlugin`, data: zip(pluginFiles, now) };
const release = zip([streamDeckPlugin, ...looseFiles], now);

const distDir = path.join(ROOT, 'dist');
const target = path.join(distDir, `CueDeck-${fileVersion}.zip`);
fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(target, release);
// The guide on its own as well, for a product page or to send to someone before they buy.
fs.writeFileSync(path.join(distDir, `CueDeck-${fileVersion}-Install-Guide.pdf`), manual.pdf);

const kb = bytes => `${(bytes / 1024).toFixed(1)} kB`;
console.log(`CueDeck ${version} (protocol ${jsVersion})`);
console.log(`  ${streamDeckPlugin.name}   ${pluginFiles.length} files, ${kb(streamDeckPlugin.data.length)}`);
for (const file of looseFiles) console.log(`  ${file.name}   ${kb(file.data.length)}`);
console.log(`-> ${path.relative(ROOT, target)}   ${kb(release.length)}`);
module.exports = { version, fileVersion, target };
