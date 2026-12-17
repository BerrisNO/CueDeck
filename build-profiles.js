#!/usr/bin/env node
// Builds the starter profiles:  profiles/CueDeck <model>.streamDeckProfile
//
// One profile per Stream Deck model, made only of CueDeck actions that fill themselves from whatever show is open in
// grandMA3 — no object from any particular show is referenced. A buyer double-clicks the file to import it, and
// changes it like any other profile.
//
// Run:  node build-profiles.js        (no dependencies; Node 20 or newer). build-release.js runs it too.
//
// The file format mirrors what the Stream Deck app itself exports (a zip of JSON):
//   package.json
//   Profiles/<PROFILE>.sdProfile/manifest.json                       device, name, page order
//   Profiles/<PROFILE>.sdProfile/Profiles/<PAGE>/manifest.json       the keys ("col,row") and dials ("n,0") of one page

'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { zip } = require('./zip.js');

const ROOT = __dirname;
const PLUGIN_DIR = path.join(ROOT, 'app.cuedeck.sdPlugin');
const NO_PAGE = '00000000-0000-0000-0000-000000000000';

const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'manifest.json'), 'utf8'));
const PLUGIN = { Name: manifest.Name, UUID: manifest.UUID, Version: manifest.Version };

/** Same input, same UUID: a rebuild gives identical files. */
function uuid(seed) {
  const h = crypto.createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// ---------------------------------------------------------------- the building blocks (CueDeck actions)
/** kind = the last part of the action UUID in manifest.json; where = 'Keypad' or 'Encoder'. */
function action(kind, where, settings = {}) {
  const id = `${manifest.UUID}.${kind}`;
  const declared = manifest.Actions.find(a => a.UUID === id);
  if (!declared) throw new Error(`manifest.json has no action ${id}`);
  if (!declared.Controllers.includes(where)) throw new Error(`${declared.Name} cannot be placed on ${where === 'Encoder' ? 'a dial' : 'a key'}`);
  return { uuid: id, name: declared.Name, where, settings };
}

const key = {
  connection: () => action('connection', 'Keypad'),
  slot: () => action('slot', 'Keypad'),                                // follows the Page Wheel / mode key on its deck
  range: source => action('slot', 'Keypad', { source }),               // starts its own range; the Slots after it count on
  mode: (...lines) => action('pages', 'Keypad', { pages: lines.join('\n') }),
  feature: group => action('feature', 'Keypad', { type: 'feature', group }),
  command: (label, press) => action('command', 'Keypad', { label, press }),   // with a name the key draws itself
  // Stream Deck's own page keys, for decks with several pages and nothing else to turn the page with
  nextPage: () => builtIn('page.next', 'Next Page'),
  previousPage: () => builtIn('page.previous', 'Previous Page'),
};
function builtIn(kind, name) {
  return { uuid: `com.elgato.streamdeck.${kind}`, name, where: 'Keypad', settings: {}, plugin: { Name: 'Pages', UUID: 'com.elgato.streamdeck.page', Version: '1.0' } };
}
const dial = {
  encoder: () => action('encoder', 'Encoder'),                         // follows the feature group selected in MA3
  fader: target => action('fader', 'Encoder', { target }),
  cues: target => action('cues', 'Encoder', { target }),
  pages: (...lines) => action('pages', 'Encoder', { pages: lines.join('\n') }),
};

// The preset pools as grandMA3 numbers them in a new show.
const POOLS = ['Color = Preset 4.1', 'Position = Preset 2.1', 'Gobo = Preset 3.1', 'Beam = Preset 5.1', 'Dimmer = Preset 1.1'];

const slots = n => Array.from({ length: n }, key.slot);
// Shortcuts that work in any show: plain grandMA3 commands, acting on the selected executor or the programmer.
const SHORTCUTS = { goBack: () => key.command('Go −', 'Go-'), go: () => key.command('Go +', 'Go+'), clear: () => key.command('Clear', 'Clear'),
  oops: () => key.command('Oops', 'Oops'), highlight: () => key.command('Highlight', 'Highlight'), blind: () => key.command('Blind', 'Blind'),
  previous: () => key.command('Prev', 'Previous'), next: () => key.command('Next', 'Next') };

// ---------------------------------------------------------------- the profiles
// keys: rows of actions, top to bottom (null = leave the key empty).  dials: left to right.
const PROFILES = [
  {
    file: 'CueDeck Plus', name: 'CueDeck Plus', model: '20GBD9901', columns: 4, rows: 2, dials: 4,
    pages: [
      {
        name: 'Encoder',
        keys: [
          ['Dimmer', 'Position', 'Gobo', 'Color'].map(key.feature),
          [...['Beam', 'Focus', 'Control'].map(key.feature), key.connection()],
        ],
        dials: [dial.encoder(), dial.encoder(), dial.encoder(), dial.encoder()],
      },
      {
        // Each column is one executor column of page 1: key 10x, key 20x, and the fader of 20x on the dial.
        // To use other executors, change the first key of each row and the four dials.
        name: 'Playbacks',
        keys: [
          [key.range('Page 1.101'), ...slots(3)],
          [key.range('Page 1.201'), ...slots(3)],
        ],
        dials: ['Page 1.201', 'Page 1.202', 'Page 1.203', 'Page 1.204'].map(dial.fader),
      },
      {
        name: 'Sequences',
        keys: [slots(4), slots(4)],
        dials: [dial.cues('Sequence 1'), dial.cues('Sequence 2'), dial.cues('Sequence 3'), dial.pages('Sequences = Sequence 1')],
      },
      {
        name: 'Groups',
        keys: [slots(4), slots(4)],
        dials: [dial.encoder(), dial.encoder(), dial.encoder(), dial.pages('Groups = Group 1')],
      },
      {
        name: 'Pools',
        keys: [slots(4), slots(4)],
        dials: [dial.encoder(), dial.encoder(), dial.encoder(), dial.pages(...POOLS)],
      },
    ],
  },
  {
    // One page. The top row picks what the ten keys below show; the square on the chosen mode key is lit.
    file: 'CueDeck 15', name: 'CueDeck 15', model: '20GAA9902', columns: 5, rows: 3, dials: 0,
    pages: [
      {
        name: 'CueDeck',
        keys: [
          [key.mode('Playbacks = Page *.201'), key.mode('Sequences = Sequence 1'), key.mode('Groups = Group 1'), key.mode(...POOLS), key.connection()],
          slots(5),
          slots(5),
        ],
        dials: [],
      },
    ],
  },
  {
    // Two pages. Playbacks: three executor rows stacked as in grandMA3's playback window, so each column of keys is
    // one executor column, and a row of shortcuts. Pools: a mode row, and 23 keys that follow it.
    file: 'CueDeck XL', name: 'CueDeck XL', model: '20GAT9902', columns: 8, rows: 4, dials: 0,
    pages: [
      {
        name: 'Playbacks',
        keys: [
          [key.range('Page *.301'), ...slots(7)],
          [key.range('Page *.201'), ...slots(7)],
          [key.range('Page *.101'), ...slots(7)],
          [SHORTCUTS.goBack(), SHORTCUTS.go(), SHORTCUTS.clear(), SHORTCUTS.oops(), SHORTCUTS.highlight(), SHORTCUTS.blind(), key.nextPage(), key.connection()],
        ],
        dials: [],
      },
      {
        name: 'Pools',
        keys: [
          [key.mode('Groups = Group 1'), key.mode('Color = Preset 4.1'), key.mode('Position = Preset 2.1'), key.mode('Gobo = Preset 3.1'),
            key.mode('Beam = Preset 5.1'), key.mode('Dimmer = Preset 1.1'), key.mode('Sequences = Sequence 1'), key.connection()],
          slots(8),
          slots(8),
          [...slots(7), key.previousPage()],
        ],
        dials: [],
      },
    ],
  },
  {
    // Five pages of eight; the Neo's two touch points turn the page. The first key of a page holds the start number.
    file: 'CueDeck Neo', name: 'CueDeck Neo', model: '20GBJ9901', columns: 4, rows: 2, dials: 0,
    pages: [
      { name: 'Playbacks', keys: [[key.range('Page *.201'), ...slots(3)], slots(4)], dials: [] },
      { name: 'Sequences', keys: [[key.range('Sequence 1'), ...slots(3)], slots(4)], dials: [] },
      { name: 'Groups', keys: [[key.range('Group 1'), ...slots(3)], slots(4)], dials: [] },
      { name: 'Presets', keys: [[key.mode(...POOLS), ...slots(3)], slots(4)], dials: [] },
      {
        name: 'Keys',
        keys: [
          [SHORTCUTS.goBack(), SHORTCUTS.go(), SHORTCUTS.clear(), SHORTCUTS.oops()],
          [SHORTCUTS.highlight(), SHORTCUTS.previous(), SHORTCUTS.next(), key.connection()],
        ],
        dials: [],
      },
    ],
  },
  {
    // One page: a mode key that steps through eight sources, four keys that follow it, and the Connection key.
    file: 'CueDeck Mini', name: 'CueDeck Mini', model: '20GAI9502', columns: 3, rows: 2, dials: 0,
    pages: [
      {
        name: 'CueDeck',
        keys: [
          [key.mode('Playbacks = Page *.201', 'Sequences = Sequence 1', 'Groups = Group 1', ...POOLS), key.slot(), key.slot()],
          [key.slot(), key.slot(), key.connection()],
        ],
        dials: [],
      },
    ],
  },
];

// ---------------------------------------------------------------- write
function entry(a, seed) {
  return { ActionID: uuid(seed), LinkedTitle: true, Name: a.name, Plugin: a.plugin || PLUGIN, Resources: null, Settings: a.settings, State: 0, States: [{}], UUID: a.uuid };
}

function buildProfile(profile) {
  if (!profile.pages.length) throw new Error(`${profile.file}: no pages`);
  const profileId = uuid(`profile/${profile.file}`);
  const pageIds = profile.pages.map((page, i) => uuid(`page/${profile.file}/${i + 1}`));
  const root = `Profiles/${profileId.toUpperCase()}.sdProfile`;
  const json = [];                                                     // [{ name, text }]

  json.push({ name: 'package.json', text: JSON.stringify({ AppVersion: '7.5.1.22901', DeviceModel: profile.model, DeviceSettings: null, FormatVersion: 1, OSType: 'Windows', OSVersion: '10.0.26200', RequiredPlugins: [PLUGIN.UUID] }) });
  json.push({ name: `${root}/manifest.json`, text: JSON.stringify({ Device: { Model: profile.model, UUID: '' }, Name: profile.name, Pages: { Current: NO_PAGE, Default: pageIds[0], Pages: pageIds }, Version: '3.0' }) });

  profile.pages.forEach((page, p) => {
    const where = `${profile.file}, page "${page.name}"`;
    if (page.keys.length > profile.rows) throw new Error(`${where}: ${page.keys.length} rows of keys, the device has ${profile.rows}`);
    const keys = {};
    page.keys.forEach((row, r) => {
      if (row.length > profile.columns) throw new Error(`${where}: row ${r + 1} has ${row.length} keys, the device has ${profile.columns}`);
      row.forEach((a, c) => {
        if (!a) return;
        if (a.where !== 'Keypad') throw new Error(`${where}: ${a.name} at ${c},${r} is a dial action`);
        keys[`${c},${r}`] = entry(a, `key/${profile.file}/${p + 1}/${c},${r}`);
      });
    });
    const controllers = [{ Actions: keys, Type: 'Keypad' }];
    if (page.dials.length > profile.dials) throw new Error(`${where}: ${page.dials.length} dials, the device has ${profile.dials}`);
    if (profile.dials) {
      const dials = {};
      page.dials.forEach((a, c) => {
        if (!a) return;
        if (a.where !== 'Encoder') throw new Error(`${where}: ${a.name} on dial ${c + 1} is a key action`);
        dials[`${c},0`] = entry(a, `dial/${profile.file}/${p + 1}/${c}`);
      });
      controllers.push({ Actions: dials, Type: 'Encoder' });
    }
    json.push({ name: `${root}/Profiles/${pageIds[p].toUpperCase()}/manifest.json`, text: JSON.stringify({ Controllers: controllers, Icon: '', Name: page.name }) });
  });

  return {
    name: `${profile.file}.streamDeckProfile`,
    data: zip(json.map(f => ({ name: f.name, data: Buffer.from(f.text, 'utf8') }))),
    json,                                                              // uncompressed, so a build can check what goes out
    summary: `${profile.pages.length} ${profile.pages.length === 1 ? 'page' : 'pages'}: ${profile.pages.map(page => page.name).join(', ')}`,
  };
}

/** [{ name, data, json, summary }] — one .streamDeckProfile per model. */
function buildProfiles() {
  return PROFILES.map(buildProfile);
}

module.exports = { buildProfiles, PROFILES };

if (require.main === module) {
  const outDir = path.join(ROOT, 'profiles');
  fs.mkdirSync(outDir, { recursive: true });
  for (const profile of buildProfiles()) {
    fs.writeFileSync(path.join(outDir, profile.name), profile.data);
    console.log(`profiles/${profile.name}   ${profile.summary}`);
  }
}
