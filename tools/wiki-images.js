#!/usr/bin/env node
// Renders the pictures in the wiki:  docs/images/wiki/*.png
//
// Like readme-images.js, nothing is drawn by hand: the real plugin.js runs in a sandbox (fake Stream Deck socket, fake
// network — no ports are opened), a small made-up show is played to it, and the key and touch-strip images it answers
// with are laid out in an HTML page that headless Chrome photographs. Every picture gets a sandbox of its own.
//
// The pictures are rendered at twice their size, so the wiki shows them with <img width="…">. The script prints that
// line for every picture.
//
// Run:  node tools/wiki-images.js [name …]      (needs Chrome or Edge; set CHROME=<path> if it is not found)

'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PLUGIN_DIR = path.join(ROOT, 'app.cuedeck.sdPlugin');
const OUT_DIR = path.join(ROOT, 'docs', 'images', 'wiki');
const URL_BASE = 'https://raw.githubusercontent.com/BerrisNO/CueDeck/main/docs/images/wiki';
const { buildProfiles } = require(path.join(ROOT, 'build-profiles.js'));
const PLUGIN_SOURCE = fs.readFileSync(path.join(PLUGIN_DIR, 'plugin.js'), 'utf8');
const VERSION = /^const SCRIPT_VERSION = (\d+);/m.exec(PLUGIN_SOURCE)[1];
const A = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'manifest.json'), 'utf8')).UUID;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------------------------------------------------------------- the plugin, in a sandbox
// Device types as Stream Deck reports them: 7 = Stream Deck +, 2 = XL, 0 = 15 keys / Module 15 (small keys).
const DEVICES = { plus: [7, 4, 2], xl: [2, 8, 4], fifteen: [0, 5, 3], neo: [9, 4, 2], mini: [1, 3, 2] };

async function boot({ connect = true } = {}) {
  const sent = [];
  let fromMa3 = null, socket = null, count = 0;
  class FakeWebSocket {
    constructor() { this.readyState = 1; this.listeners = {}; socket = this; }
    addEventListener(event, fn) { (this.listeners[event] = this.listeners[event] || []).push(fn); }
    send(text) { sent.push(JSON.parse(text)); }
  }
  FakeWebSocket.OPEN = 1;
  const fakeDgram = { createSocket: () => ({
    on(event, fn) { if (event === 'message') fromMa3 = fn; },
    bind(port, address, done) { if (done) setTimeout(done, 0); },
    send(packet, port, ip, done) { if (done) done(); },
  }) };
  const quietFs = Object.assign({}, fs, { appendFileSync() {}, mkdirSync() {}, truncateSync() {} });
  const sandboxRequire = name => (name === 'node:dgram' ? fakeDgram : name === 'node:fs' ? quietFs : require(name.startsWith('.') ? path.join(PLUGIN_DIR, name) : name));
  vm.runInNewContext(PLUGIN_SOURCE, {
    require: sandboxRequire, WebSocket: FakeWebSocket, console, Buffer, setTimeout, clearTimeout, setInterval: () => 0, __dirname: PLUGIN_DIR,
    process: { argv: ['node', 'plugin.js', '-port', '1', '-pluginUUID', 'X', '-registerEvent', 'reg', '-info', '{"devices":[]}'], on() {}, exit() {} },
  }, { filename: 'plugin.js' });
  await sleep(20);

  const streamDeck = message => socket.listeners.message.forEach(fn => fn({ data: JSON.stringify(message) }));
  const deck = {
    ma3: text => fromMa3(Buffer.from(text), { address: '127.0.0.1' }),
    /** Puts one action on a key ('Keypad') or a dial ('Encoder'). */
    add(kind, where, settings = {}, { device = 'plus', column = 0, row = 0 } = {}) {
      const item = { context: `c${++count}`, action: `${A}.${kind}`, settings, type: where, column, row, device };
      streamDeck({ event: 'willAppear', action: item.action, context: item.context, device, payload: { settings, coordinates: { column, row }, controller: where } });
      return item;
    },
    /** Puts a whole page of a starter profile on a device. */
    page(page, device) {
      const items = [];
      for (const controller of page.Controllers) {
        for (const [place, action] of Object.entries(controller.Actions)) {
          const [column, row] = place.split(',').map(Number);
          // Stream Deck's own page keys are not ours: remember where they sit, so the picture can show an arrow there
          if (!action.UUID.startsWith(`${A}.`)) { items.push({ foreign: action.UUID, type: controller.Type, column, row, device }); continue; }
          items.push(deck.add(action.UUID.slice(A.length + 1), controller.Type, action.Settings, { device, column, row }));
        }
      }
      return items;
    },
    send: (event, item, extra = {}) => streamDeck({ event, action: item.action, context: item.context, device: item.device,
      payload: { settings: item.settings, coordinates: { column: item.column, row: item.row }, controller: item.type, ...extra } }),
    press(item) { deck.send('keyDown', item); deck.send('keyUp', item); },
    key: item => sent.filter(m => m.event === 'setImage' && m.context === item.context).pop()?.payload.image || '',
    strip: item => sent.filter(m => m.event === 'setFeedback' && m.context === item.context).pop()?.payload.canvas || '',
    /** Waits until the picture of an item contains a text (the blinking "Loaded"). */
    async until(read, text) {
      for (let i = 0; i < 40; i++) {
        const svg = Buffer.from(String(read()).split(',')[1] || '', 'base64').toString('utf8');
        if (svg.includes(text)) return;
        await sleep(60);
      }
      throw new Error(`"${text}" never showed`);
    },
  };
  for (const [device, [type, columns, rows]] of Object.entries(DEVICES)) streamDeck({ event: 'deviceDidConnect', device, deviceInfo: { type, size: { columns, rows } } });
  if (connect) { deck.ma3(`MD-HERE\t${VERSION}\tonPC\tDemo show\tonPC`); deck.ma3(`a\tdemo\t${VERSION}`); }
  return deck;
}

// ---------------------------------------------------------------- a made-up show
const look = hex => `${hex}FF|FFFFFFFF||Bar|0|None`;
const EXECUTORS = [
  // no, name, running, key, appearance, [previous, current, next], master
  [201, 'Front', 1, 'Go+', 'B8862B', ['4 Blackout', '1 Warm', '2 Cold'], '100%'],
  [202, 'Wash', 1, 'Toggle', '2456C8', ['2 Verse', '3 Chorus', '4 Bridge'], '80%'],
  [203, 'Beams', 0, 'Go+', '8A2BC8', ['1 Fan', '2 Cross', '1 Fan'], '100%'],
  [204, 'Hit left', 0, 'Flash', '', ['1 Hit', '2 Out', '1 Hit'], '0%'],
  [205, 'Hit right', 0, 'Flash', '', ['1 Hit', '2 Out', '1 Hit'], '0%'],
  [207, 'Strobe', 0, 'Temp', '5F6E82', ['', '1 Strobe', ''], '0%'],
  [208, 'Haze', 1, 'Toggle', '1E8C5A', ['', '1 On', ''], '100%'],
  [101, 'Blinder', 0, 'Flash', 'C8A21E', ['', '1 Full', ''], '0%'],
  [102, 'Sweep', 1, 'Go+', 'C83C8C', ['1 Left', '2 Right', '3 Centre'], '100%'],
  [104, 'Black', 0, 'Flash', '', ['', '1 Black', ''], '0%'],
  [105, 'Movers', 1, 'Go+', '8A2BC8', ['1 Fan', '2 Cross', '3 Up'], '100%'],
  [106, 'Floor', 0, 'Toggle', '1E6E8C', ['', '1 On', ''], '60%'],
  [107, 'Bars', 1, 'Go+', 'C83C8C', ['2 Chase', '3 Wave', '1 Static'], '100%'],
  [301, 'Strobe', 0, 'Flash', '5F6E82', ['', '1 Strobe', ''], '0%'],
  [302, 'Blinder', 0, 'Flash', 'C8A21E', ['', '1 Full', ''], '0%'],
  [303, 'Hit all', 0, 'Flash', '', ['1 Hit', '2 Out', '1 Hit'], '0%'],
  [304, 'Smoke', 0, 'Temp', '1E6E8C', ['', '1 On', ''], '0%'],
  [305, 'Black', 0, 'Flash', '', ['', '1 Black', ''], '0%'],
  [307, 'White', 0, 'Flash', 'C8C8C8', ['', '1 White', ''], '0%'],
  [291, 'Blinder', 0, 'Flash', 'C8A21E', ['', '1 Full', ''], '0%'],
];
const EMPTY_EXECUTORS = [206, 209, 210, 103, 108, 306, 308];
const SEQUENCES = [['Intro', '2456C8'], ['Verse', '1E8C5A'], ['Chorus', 'C8362B'], ['Bridge', '8A2BC8'], ['Outro', '2456C8'], ['Ballad', '1E6E8C'], ['Uptempo', 'C87A1E'], ['Encore', 'C8A21E'], ['Walk-in', ''], ['House', '']];
const GROUPS = [['Front', 'B8862B'], ['Spots', '2456C8'], ['Beams', '8A2BC8'], ['Wash', '1E8C5A'], ['Bars', 'C83C8C'], ['Blinders', 'C8A21E'], ['Floor', '1E6E8C'], ['All', '']];
const SUBGROUPS = { 2: ['All spots', 'Spots left', 'Spots right', 'Spots odd', 'Spots even'], 3: ['All beams', 'Beams left', 'Beams right', 'Beams odd', 'Beams even'] };
const COLOURS = [['White', 'F2F2F2'], ['Red', 'E0261E'], ['Orange', 'F07A14'], ['Yellow', 'F2D21E'], ['Green', '2EBE46'], ['Cyan', '1EC8D2'], ['Blue', '1E46E0'], ['Magenta', 'D21EC8'], ['Pink', 'F078B4'], ['UV', '5A1EC8']];
const POSITIONS = ['Centre', 'Front', 'Crowd', 'Drums', 'Vocal', 'Fan out', 'Cross', 'Up', 'Down', 'Home'];
const DIMMERS = [['Full', 100], ['75 %', 75], ['Half', 50], ['25 %', 25], ['Off', 0]];
const FEATURES = ['Dimmer', 'Position', 'Gobo', 'Color', 'Beam', 'Focus', 'Control'];
// The attributes grandMA3 puts in each feature group — what the Encoder dials show when that group is selected.
// Position is Pan and Tilt alone; Zoom belongs to Focus. [attribute, grandMA3's short name, percent, physical value]
const ATTRIBUTES = {
  Position: [['Pan', 'P', 75, '135.0'], ['Tilt', 'T', 35.5, '-12.5']],
  Color: [['ColorRGB_R', 'R', 100], ['ColorRGB_G', 'G', 45], ['ColorRGB_B', 'B', 10], ['ColorRGB_RY', 'Amber', 60]],
  Focus: [['Focus1', 'Focus', 62], ['Zoom', 'Zoom', 20]],
};

const executorLine = (address, [no, name, running, key, colour, cues, master], loaded = 0) =>
  `p\tp|${address}\t1\tExecutor\t${name}\t${running}\t${colour ? look(colour) : ''}\t${key}\tPage 1.${no}\tSequence\t${no - 100}\t${cues[1]}\t${master}\t${cues[0]}\t${cues[2]}\t${loaded}`;
// e-state: name, percent, physical value, selected fixtures, page, pages, align, short name, then the function fields
const encoderLine = (spec, name, pct, phys, { count = 6, bank = 0, banks = 1, align = 'Off', pretty = name, fn = ['', '', '', '', '', ''] } = {}) =>
  `e\te|${spec}\t${name}\t${pct}\t${phys}\t${count}\t${bank}\t${banks}\t${align}\t${pretty}\t${fn.join('\t')}`;

function playShow(deck, { feature = 'Color' } = {}) {
  for (const executor of EXECUTORS) for (const address of [`Page *.${executor[0]}`, `Page 1.${executor[0]}`]) deck.ma3(executorLine(address, executor));
  for (const no of EMPTY_EXECUTORS) for (const address of [`Page *.${no}`, `Page 1.${no}`]) deck.ma3(`p\tp|${address}\t0\t\t\t0\t`);
  SEQUENCES.forEach(([name, colour], i) => deck.ma3(`p\tp|Sequence ${i + 1}\t1\tSequence\t${name}\t${i === 2 ? 1 : 0}\t${colour ? look(colour) : ''}`));
  GROUPS.forEach(([name, colour], i) => deck.ma3(`p\tp|Group ${i + 1}\t1\tGroup\t${name}\t0\t${colour ? look(colour) : ''}`));
  for (const no of [9, 10]) deck.ma3(`p\tp|Group ${no}\t0\t\t\t0\t`);
  for (const [group, names] of Object.entries(SUBGROUPS)) {
    for (let i = 0; i <= 10; i++) deck.ma3(names[i] ? `p\tp|Group ${group * 100 + i}\t1\tGroup\t${names[i]}\t0\t${look(GROUPS[group - 1][1])}` : `p\tp|Group ${group * 100 + i}\t0\t\t\t0\t`);
  }
  COLOURS.forEach(([name, colour], i) => deck.ma3(`p\tp|Preset 4.${i + 1}\t1\tPreset\t${name}\t0\t\t${colour}`));       // no Appearance: the colour stored in the preset
  POSITIONS.forEach((name, i) => deck.ma3(`p\tp|Preset 2.${i + 1}\t1\tPreset\t${name}\t0\t\t`));
  DIMMERS.forEach(([name, level], i) => deck.ma3(`p\tp|Preset 1.${i + 1}\t1\tPreset\t${name}\t0\t\tD${level}`));
  const attributes = ATTRIBUTES[feature] || [];
  const pages = dials => Math.max(1, Math.ceil(attributes.length / dials));
  for (const name of FEATURES) deck.ma3(`g\tg|${name}\t${name === feature ? 1 : 0}\t${name === 'Control' ? 0 : 1}\t${name === feature ? 1 : ''}\t${name === feature ? pages(4) : ''}`);
  // the dials that follow grandMA3: three of them on a page with a Page Wheel on dial 4, otherwise four
  for (const dials of [3, 4]) {
    for (let i = 0; i < dials; i++) {
      const [name, pretty, pct, phys = ''] = attributes[i] || [];
      deck.ma3(name ? encoderLine(`@${i + 1}/${dials}`, name, pct, phys, { banks: pages(dials), pretty }) : `e\te|@${i + 1}/${dials}\t\t\t\t6\t0\t${pages(dials)}\tOff`);
    }
  }
  [[201, 100, 'Front', '100%', 'Sequence'], [202, 80, 'Wash', '80%', 'Sequence'], [203, 100, 'Beams', '100%', 'Sequence'], [204, 50, 'FX speed', '120 B', 'MasterSpeed']]
    .forEach(([no, level, name, text, cls]) => deck.ma3(`f\tf|Page 1.${no}\t${level}\t${name}\t\t${text}\t${cls}`));
  deck.ma3('c\tc|Page 1.201\t1\t101\tFront\t1\t\t1=Warm;2=Cold;3=Sunset;4=Blackout');
  deck.ma3('c\tc|Page 1.202\t1\t102\tWash\t3\t\t1=Intro;2=Verse;3=Chorus;4=Bridge');
  deck.ma3('c\tc|Page 1.203\t0\t103\tBeams\t\t\t1=Fan;2=Cross');
  deck.ma3('c\tc|Sequence 1\t1\t1\tIntro\t2\t\t1=Walk-in;2=Open;3=Build;4=Drop');
  deck.ma3('c\tc|Sequence 2\t0\t2\tVerse\t\t\t1=Soft;2=Lift');
  deck.ma3('c\tc|Sequence 3\t1\t3\tChorus\t1\t\t1=Full;2=Half;3=Out');
}

const profiles = buildProfiles();
function profilePage(file, name) {
  const profile = profiles.find(p => p.name === `${file}.streamDeckProfile`);
  const order = JSON.parse(profile.json.find(f => /\.sdProfile\/manifest\.json$/.test(f.name)).text).Pages.Pages;
  const pages = order.map(id => JSON.parse(profile.json.find(f => f.name.endsWith(`/Profiles/${id.toUpperCase()}/manifest.json`)).text));
  return name ? pages.find(page => page.Name === name) : pages[0];
}

// ---------------------------------------------------------------- HTML
const CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; background: transparent; }
  body { font: 13px/1.35 "Segoe UI", Arial, sans-serif; color: #8b949e; }
  .scene { display: inline-flex; flex-direction: column; gap: 22px; padding: 22px 24px; background: #0d0d0f; border: 1px solid #27272c; border-radius: 16px; }
  .row { display: flex; gap: 16px; align-items: flex-start; }
  .row.wide { gap: 26px; }
  .row.centre { align-items: center; }
  h4 { margin: 0 0 -8px; font-size: 13px; font-weight: 600; color: #8b949e; letter-spacing: .2px; }
  figure { margin: 0; flex: none; }
  figure img { display: block; }
  figcaption { margin-top: 8px; text-align: center; }
  figcaption b { display: block; color: #e6edf3; font-weight: 600; }
  .arrow { flex: none; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; color: #e2b53e; font-weight: 600; white-space: nowrap; }
  .arrow i { font-style: normal; font-size: 26px; line-height: 20px; }
  .chip { flex: none; width: 150px; display: flex; flex-direction: column; justify-content: center; }
  .chip span { font-size: 12px; }
  .chip code { margin-top: 4px; padding: 6px 10px; background: #1b1b1f; border: 1px solid #3a3a41; border-radius: 6px; color: #e6edf3; font: 14px Consolas, monospace; white-space: nowrap; text-align: center; }
  .deck { background: #050506; border: 1px solid #2a2a2e; border-radius: 22px; padding: 18px; display: inline-block; }
  .keys { display: grid; }
  .keys img, .keys i { display: block; }
  .keys i { background: #101011; border: 1px solid #1c1c1f; }
  .strip { display: flex; border-radius: 8px; overflow: hidden; }
  .dials { display: flex; justify-content: space-around; }
  .dials b { border-radius: 50%; background: #161617; border: 2px solid #2c2c30; display: block; }
  .anatomy { position: relative; }
  .anatomy img, .anatomy svg { position: absolute; top: 0; }
  .anatomy div { position: absolute; width: 180px; transform: translateY(-50%); color: #e6edf3; font-weight: 600; }
  .anatomy div span { display: block; color: #8b949e; font-weight: 400; }
`;
const text = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const caption = (title, sub) => (title || sub ? `<figcaption>${title ? `<b>${text(title)}</b>` : ''}${sub ? text(sub) : ''}</figcaption>` : '');
/** One key with a caption under it. */
const keyFigure = (image, title, sub, size = 112) =>
  `<figure style="width:${size}px"><img src="${image}" style="width:${size}px;height:${size}px;border-radius:${Math.round(size * 0.135)}px">${caption(title, sub)}</figure>`;
/** One touch-strip tile (2 : 1) with a caption under it. */
const tileFigure = (image, title, sub, width = 190) =>
  `<figure style="width:${width}px"><img src="${image}" style="width:${width}px;height:${width / 2}px;border-radius:10px">${caption(title, sub)}</figure>`;
const arrow = (label, height) => `<div class="arrow" style="height:${height}px"><span>${text(label)}</span><i>→</i></div>`;
const chip = (label, value, height) => `<div class="chip" style="height:${height}px"><span>${text(label)}</span><code>${text(value)}</code></div>`;
const row = (...parts) => `<div class="row">${parts.join('')}</div>`;
const scene = (...parts) => `<div class="scene">${parts.join('')}</div>`;

/** A Stream Deck with the pictures the plugin drew: keys, and for a Stream Deck + the touch strip and the dials. */
function deckHtml(deck, items, columns, rows, dials, size = 96) {
  const gap = Math.round(size * 0.115), radius = Math.round(size * 0.135);
  const box = `width:${size}px;height:${size}px;border-radius:${radius}px`;
  let html = `<div class="deck" style="padding:${Math.round(size * 0.17)}px;border-radius:${Math.round(size * 0.21)}px"><div class="keys" style="grid-template-columns:repeat(${columns},${size}px);gap:${gap}px">`;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const item = items.find(i => i.type === 'Keypad' && i.column === c && i.row === r);
      const image = item && (item.foreign ? pageKey(item.foreign) : deck.key(item));
      html += image ? `<img style="${box}" src="${image}">` : `<i style="${box}"></i>`;
    }
  }
  html += '</div>';
  if (dials) {
    const width = (columns * size + (columns - 1) * gap) / dials;
    const strips = Array.from({ length: dials }, (_, c) => { const item = items.find(i => i.type === 'Encoder' && i.column === c); return `<img style="width:${width}px;height:${width / 2}px" src="${item ? deck.strip(item) : ''}">`; });
    const knob = Math.round(size * 0.48);
    html += `<div class="strip" style="margin-top:${gap + 2}px">${strips.join('')}</div>`;
    html += `<div class="dials" style="margin-top:${gap + 2}px">${`<b style="width:${knob}px;height:${knob}px"></b>`.repeat(dials)}</div>`;
  }
  return `${html}</div>`;
}
/** Stream Deck's own "next page" / "previous page" key, as a plain arrow: it is not drawn by CueDeck. */
const pageKey = uuid => 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">' +
  '<rect width="144" height="144" fill="#0F0F0F"/><rect x="6" y="6" width="132" height="132" rx="14" fill="#161616" stroke="#3a3a3a" stroke-width="2"/>' +
  `<path d="${uuid.endsWith('next') ? 'M44 72 H100 M78 50 L100 72 L78 94' : 'M100 72 H44 M66 50 L44 72 L66 94'}" fill="none" stroke="#bdbdbd" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/></svg>`).toString('base64');
const deckFigure = (html, title, sub) => `<figure>${html}${caption(title, sub)}</figure>`;

/** A large key with lines out to labels. Each label: [x, y, title, sub] — x, y in the key's own 144 × 144 units. */
function anatomy(image, size, left, right) {
  const side = 196, reach = 10, scale = size / 144;
  let lines = '', labels = '';
  for (const [labelSide, list] of [['left', left], ['right', right]]) {
    for (const [x, y, title, sub] of list) {
      const tx = side + x * scale, ty = y * scale;
      const from = labelSide === 'left' ? side - reach : side + size + reach;
      lines += `<line x1="${from}" y1="${ty}" x2="${tx}" y2="${ty}" stroke="#e2b53e" stroke-width="1.5"/><circle cx="${tx}" cy="${ty}" r="3.5" fill="#e2b53e"/>`;
      labels += `<div style="top:${ty}px;${labelSide === 'left' ? `left:0;text-align:right` : `left:${side + size + reach + 8}px`}">${text(title)}${sub ? `<span>${text(sub)}</span>` : ''}</div>`;
    }
  }
  return `<div class="anatomy" style="width:${size + 2 * side}px;height:${size}px">` +
    `<img src="${image}" style="left:${side}px;width:${size}px;height:${size}px;border-radius:${Math.round(size * 0.135)}px">` +
    `<svg width="${size + 2 * side}" height="${size}" style="left:0">${lines}</svg>${labels}</div>`;
}

// ---------------------------------------------------------------- the pictures
// Each function returns the HTML of one scene.
const PICTURES = {
  // ---- starter profiles
  async 'profile-plus-encoder'() {
    const deck = await boot(), items = deck.page(profilePage('CueDeck Plus', 'Encoder'), 'plus');
    playShow(deck);
    return scene(deckHtml(deck, items, 4, 2, 4));
  },
  async 'profile-plus-playbacks'() {
    const deck = await boot(), items = deck.page(profilePage('CueDeck Plus', 'Playbacks'), 'plus');
    playShow(deck);
    return scene(deckHtml(deck, items, 4, 2, 4));
  },
  async 'profile-plus-sequences'() {
    const deck = await boot(), items = deck.page(profilePage('CueDeck Plus', 'Sequences'), 'plus');
    playShow(deck);
    return scene(deckHtml(deck, items, 4, 2, 4));
  },
  async 'profile-plus-groups'() {
    const deck = await boot(), items = deck.page(profilePage('CueDeck Plus', 'Groups'), 'plus');
    playShow(deck);
    return scene(deckHtml(deck, items, 4, 2, 4));
  },
  async 'profile-plus-pools'() {
    const deck = await boot(), items = deck.page(profilePage('CueDeck Plus', 'Pools'), 'plus');
    playShow(deck);
    return scene(deckHtml(deck, items, 4, 2, 4));
  },
  async 'profile-15'() {
    const figures = [];
    for (const [column, title] of [[0, 'Playbacks'], [1, 'Sequences'], [2, 'Groups'], [3, 'Presets — press again for the next pool']]) {
      const deck = await boot(), items = deck.page(profilePage('CueDeck 15'), 'fifteen');
      playShow(deck);
      if (column) { deck.press(items.find(i => i.type === 'Keypad' && i.row === 0 && i.column === column)); playShow(deck); await sleep(260); }
      figures.push(deckFigure(deckHtml(deck, items, 5, 3, 0, 62), title));
    }
    return scene(`<div class="row wide">${figures.slice(0, 2).join('')}</div>`, `<div class="row wide">${figures.slice(2).join('')}</div>`);
  },

  async 'profile-xl-playbacks'() {
    const deck = await boot(), items = deck.page(profilePage('CueDeck XL', 'Playbacks'), 'xl');
    playShow(deck);
    return scene(deckHtml(deck, items, 8, 4, 0, 82));
  },
  async 'profile-xl-pools'() {
    const deck = await boot(), items = deck.page(profilePage('CueDeck XL', 'Pools'), 'xl');
    playShow(deck);
    deck.press(items.find(i => i.type === 'Keypad' && i.row === 0 && i.column === 1));        // Color
    playShow(deck);
    await sleep(260);
    return scene(deckHtml(deck, items, 8, 4, 0, 82));
  },
  async 'profile-neo'() {
    const figures = [];
    for (const name of ['Playbacks', 'Sequences', 'Groups', 'Presets', 'Keys']) {
      const deck = await boot(), items = deck.page(profilePage('CueDeck Neo', name), 'neo');
      playShow(deck);
      figures.push(deckFigure(deckHtml(deck, items, 4, 2, 0, 54), name));
    }
    return scene(`<div class="row wide">${figures.slice(0, 3).join('')}</div>`, `<div class="row wide">${figures.slice(3).join('')}</div>`);
  },
  async 'profile-mini'() {
    const figures = [];
    for (const [presses, title] of [[0, 'Playbacks'], [1, 'Sequences'], [2, 'Groups'], [3, 'Color']]) {
      const deck = await boot(), items = deck.page(profilePage('CueDeck Mini'), 'mini');
      playShow(deck);
      const mode = items.find(i => i.type === 'Keypad' && i.row === 0 && i.column === 0);
      for (let i = 0; i < presses; i++) { deck.press(mode); playShow(deck); }
      await sleep(260);
      figures.push(deckFigure(deckHtml(deck, items, 3, 2, 0, 62), title));
    }
    return scene(`<div class="row wide">${figures.slice(0, 2).join('')}</div>`, `<div class="row wide">${figures.slice(2).join('')}</div>`);
  },

  // ---- keys
  async 'command-keys'() {
    const deck = await boot();
    const keys = [['Go −', 'Go-'], ['Go +', 'Go+'], ['Clear', 'Clear'], ['Oops', 'Oops'], ['Highlight', 'Highlight'], ['Blind', 'Blind']];
    const items = keys.map(([label, press], column) => deck.add('command', 'Keypad', { label, press }, { device: 'xl', column }));
    return scene('<h4>Command keys with a name draw themselves — here with plain grandMA3 commands</h4>', row(...items.map((item, i) => keyFigure(deck.key(item), '', keys[i][1], 104))));
  },
  async connection() {
    const states = [
      ['', 'Start CueDeck in MA3', 'No grandMA3 found'],
      ['found', 'Connecting …', 'Found, setting up'],
      ['connected', 'The name of your show', 'Connected'],
      ['old', 'Update CueDeck in MA3', 'The two plugins are different versions'],
    ];
    const figures = [];
    for (const [state, title, sub] of states) {
      const deck = await boot({ connect: false }), item = deck.add('connection', 'Keypad');
      if (state) deck.ma3(`MD-HERE\t${state === 'old' ? 1 : VERSION}\tonPC\tDemo show\tonPC`);
      if (state === 'connected') deck.ma3(`a\tdemo\t${VERSION}`);
      if (state === 'old') deck.ma3('a\tdemo\t1');
      figures.push(keyFigure(deck.key(item), title, sub, 124));
    }
    return scene(row(...figures));
  },
  async 'slot-kinds'() {
    const deck = await boot();
    const kinds = [
      ['Group 2', 'A group', 'Selects it'],
      ['Preset 4.2', 'A preset', 'Applies it to the selection'],
      ['Sequence 3', 'A sequence', 'Go+. Long press = Off'],
      ['Macro 1', 'A macro', 'Runs it'],
      ['Page 1.202', 'An executor', 'What its key is set to in grandMA3'],
      ['Quickey 3', 'A Quickey', 'Pressed while you hold'],
      ['Group 99', 'Only a number', 'Not in this show'],
    ];
    const items = kinds.map(([source], column) => deck.add('slot', 'Keypad', { source }, { device: 'xl', column }));
    playShow(deck);
    deck.ma3('p\tp|Macro 1\t1\tMacro\tReset rig\t0\t');
    deck.ma3(`p\tp|Quickey 3\t1\tQuickey\tClear\t0\t${look('7A1E1E')}`);
    deck.ma3(`q\tq|3\t1\tClear\tCLEAR\t${look('7A1E1E')}\t0`);
    deck.ma3('p\tp|Group 99\t0\t\t\t0\t');
    return scene('<h4>The same Slot key, showing different objects — press does what suits the object</h4>', row(...items.map((item, i) => keyFigure(deck.key(item), kinds[i][1], kinds[i][2], 104))));
  },
  async 'slot-range'() {
    const deck = await boot();
    const starts = ['Page 1.201', 'Group 1', 'Preset 4.1'];
    const rows = starts.map((source, r) => [deck.add('slot', 'Keypad', { source }, { device: 'xl', column: 0, row: r }),
      ...[1, 2, 3].map(column => deck.add('slot', 'Keypad', {}, { device: 'xl', column, row: r }))]);
    playShow(deck);
    const size = 104;
    return scene('<h4>"Start a range" on the first Slot key — the Slot keys after it count on</h4>',
      ...rows.map((items, r) => `<div class="row">${chip('Start a range', starts[r], size)}${arrow('', size)}${items.map(item => keyFigure(deck.key(item), '', '', size)).join('')}</div>`));
  },
  async 'mode-key'() {
    const deck = await boot();
    const lines = ['Color = Preset 4.1', 'Position = Preset 2.1', 'Gobo = Preset 3.1', 'Beam = Preset 5.1', 'Dimmer = Preset 1.1'];
    const key = deck.add('pages', 'Keypad', { pages: lines.join('\n') }, { device: 'xl' });
    const shots = [deck.key(key)];
    for (let i = 0; i < 2; i++) { deck.press(key); await sleep(280); shots.push(deck.key(key)); }
    const size = 112;
    return scene('<h4>A mode key with five lines: press the lit key again for its next line</h4>',
      row(keyFigure(shots[0], '', '', size), arrow('press', size), keyFigure(shots[1], '', '', size), arrow('press', size), keyFigure(shots[2], '', '', size)));
  },
  async 'feature-keys'() {
    const deck = await boot();
    const keys = [
      ['Position', '1\t1\t1\t1', 'Selected', 'The dials show its attributes'],
      ['Gobo', '1\t1\t1\t2', 'Selected, page 1 of 2', 'Press again for the next page'],
      ['Color', '0\t1\t\t', 'Not selected', 'Press to select'],
      ['Shapers', '0\t0\t\t', 'Dimmed', 'The selected fixtures do not have it'],
    ];
    const items = keys.map(([group], column) => deck.add('feature', 'Keypad', { type: 'feature', group }, { column }));
    keys.forEach(([group, state]) => deck.ma3(`g\tg|${group}\t${state}`));
    return scene(row(...items.map((item, i) => keyFigure(deck.key(item), keys[i][2], keys[i][3], 124))));
  },
  async 'group-row'() {
    const deck = await boot();
    const rows = [2, 3].map((group, r) => [deck.add('feature', 'Keypad', { type: 'group', fixgroup: String(group), folder: 'row' }, { device: 'xl', column: 0, row: r }),
      ...[1, 2, 3, 4].map(column => deck.add('slot', 'Keypad', {}, { device: 'xl', column, row: r }))]);
    playShow(deck);
    const size = 104;
    return scene('<h4>Sub-groups "On this row": a group key, and the Slot keys to its right show groups 200, 201, 202 …</h4>',
      ...rows.map(items => row(...items.map(item => keyFigure(deck.key(item), '', '', size)))));
  },
  async 'group-folder'() {
    const deck = await boot();
    const folders = [2, 3, 4].map((group, column) => deck.add('feature', 'Keypad', { type: 'group', fixgroup: String(group), folder: 'both' }, { column }));
    const items = [...folders, deck.add('connection', 'Keypad', {}, { column: 3 }), ...[0, 1, 2, 3].map(column => deck.add('slot', 'Keypad', {}, { column, row: 1 }))];
    playShow(deck);
    deck.press(folders[1]);
    playShow(deck);
    await sleep(280);
    return scene('<h4>Sub-groups "As a folder": press Beams, and the free Slot keys show groups 300–310</h4>', deckHtml(deck, items, 4, 2, 0, 104));
  },
  async 'object-keys'() {
    const deck = await boot();
    const running = deck.add('sequence', 'Keypad', { type: 'sequence', target: 'Sequence 3' }, { column: 0 });
    const off = deck.add('sequence', 'Keypad', { type: 'sequence', target: 'Sequence 2' }, { column: 1 });
    const xkey = deck.add('sequence', 'Keypad', { type: 'xkey', exec: '1.291' }, { column: 2 });
    const blind = deck.add('sequence', 'Keypad', { type: 'quickey', no: '12' }, { column: 3 });
    const clear = deck.add('sequence', 'Keypad', { type: 'quickey', no: '5' }, { column: 0, row: 1 });
    playShow(deck);
    deck.ma3(`s\ts|Sequence 3\t1\tChorus\t2\tHalf\t${look('C8362B')}`);
    deck.ma3(`s\ts|Sequence 2\t0\tVerse\t\t\t${look('1E8C5A')}`);
    deck.ma3(`q\tq|12\t1\tBlind\tBLIND\t${look('1E46A0')}\t1`);
    deck.ma3(`q\tq|5\t1\tClear\tCLEAR\t${look('7A1E1E')}\t0`);
    return scene(row(
      keyFigure(deck.key(running), 'Sequence, running', 'Name band and the running cue', 124),
      keyFigure(deck.key(off), 'Sequence, off', '', 124),
      keyFigure(deck.key(xkey), 'X-key', 'Drawn as an executor', 124),
      keyFigure(deck.key(blind), 'Quickey, active', 'The square is green', 124),
      keyFigure(deck.key(clear), 'Quickey', '', 124)));
  },
  async 'look-keys'() {
    const deck = await boot();
    const looks = ['right', 'left', 'out', 'in', 'random', 'together'];
    const items = looks.map((name, column) => deck.add('look', 'Keypad', { tag: 'SFX', look: name }, { device: 'xl', column }));
    for (const [property, value] of [['DELAYFROMX', '0'], ['DELAYTOX', '0.5'], ['XWINGS', 'None'], ['XSHUFFLE', '0']]) deck.ma3(`t\tt|MAtricks|SFX|${property}\t3\t${value}`);
    return scene('<h4>One key per look, for every MAtricks with the tag "SFX" — the square is green on the look that is active</h4>', row(...items.map(item => keyFigure(deck.key(item), '', '', 104))));
  },

  // ---- dials
  async 'encoder-tiles'() {
    const deck = await boot();
    const pan = deck.add('encoder', 'Encoder', { attr: 'Pan' }, { column: 0 });
    const tilt = deck.add('encoder', 'Encoder', { attr: 'Tilt' }, { column: 1 });
    const zoom = deck.add('encoder', 'Encoder', {}, { column: 2 });
    const none = deck.add('encoder', 'Encoder', { attr: 'Dimmer' }, { column: 3 });
    deck.ma3(encoderLine('Pan', 'Pan', 75, '135.0', { pretty: 'P' }));
    deck.ma3(encoderLine('Tilt', 'Tilt', 35.5, '-12.5', { align: '><', pretty: 'T' }));
    deck.ma3(encoderLine('@1/1', 'Focus1', 62, '', { banks: 2, pretty: 'Focus' }));        // the Focus group: Focus, then Zoom
    deck.ma3(encoderLine('Dimmer', 'Dimmer', '', '', { count: 0, pretty: 'Dim' }));
    return scene(row(
      tileFigure(deck.strip(pan), 'The value, in the ring', 'Degrees where grandMA3 has them'),
      tileFigure(deck.strip(tilt), 'Align is on', 'grandMA3\'s Align mode'),
      tileFigure(deck.strip(zoom), 'Page 1 of 2', 'Tap the strip for the next page'),
      tileFigure(deck.strip(none), 'Nothing selected', 'Select fixtures first')));
  },
  async 'encoder-functions'() {
    const deck = await boot();
    const dial = deck.add('encoder', 'Encoder', { attr: 'Gobo1' });
    const shots = [];
    for (const [pct, fn] of [[7.3, ['1', '5', 'G1', 'gobo 1 3', '1.4', '9.3']], [7.3, ['3', '5', 'Wheel Spin', '', '', '']], [85.1, ['3', '5', 'Wheel Spin', '', '0.8', '38.0']]]) {
      deck.ma3(encoderLine('Gobo1', 'Gobo1', pct, '', { pretty: 'G1', fn }));
      shots.push(deck.strip(dial));
    }
    const width = 200;
    return scene(row(
      tileFigure(shots[0], 'Function 1 of 5', 'Picking a gobo: one click, one gobo', width), arrow('press twice', width / 2),
      tileFigure(shots[1], 'Function 3 of 5: Wheel Spin', 'Nothing has changed on stage yet', width), arrow('turn', width / 2),
      tileFigure(shots[2], 'The value inside Wheel Spin', 'A full ring is the whole function', width)));
  },
  async 'encoder-pages'() {
    const decks = [];
    for (const page of [1, 2]) {
      const deck = await boot(), items = deck.page(profilePage('CueDeck Plus', 'Encoder'), 'plus');
      playShow(deck, { feature: 'Gobo' });
      deck.ma3(`g\tg|Gobo\t1\t1\t${page}\t2`);
      const names = page === 1 ? [['Gobo1', 'G1', 7.3, ['1', '5', 'G1', 'gobo 1 3', '1.4', '9.3']], ['Gobo2', 'G2', 0, ['1', '7', 'G2', 'open', '0', '0.0']], ['Gobo2Pos', 'G2 <>', 50], ['AnimationWheel1', 'Anim1', 0]]
        : [['AnimationWheel1Pos', 'Anim1 <>', 50], ['', ''], ['', ''], ['', '']];
      names.forEach(([name, pretty, pct, fn], i) => deck.ma3(name ? encoderLine(`@${i + 1}/4`, name, pct, '', { bank: page - 1, banks: 2, pretty, fn }) : `e\te|@${i + 1}/4\t\t\t\t6\t${page - 1}\t2\tOff`));
      decks.push(deckHtml(deck, items, 4, 2, 4, 72));
    }
    return scene(`<div class="row centre">${deckFigure(decks[0])}${arrow('press Gobo again', 60)}${deckFigure(decks[1])}</div>`);
  },
  async 'fader-tiles'() {
    const deck = await boot();
    const running = deck.add('fader', 'Encoder', { target: 'Page 1.202' }, { column: 0 });
    const off = deck.add('fader', 'Encoder', { target: 'Page 1.203' }, { column: 1 });
    const speed = deck.add('fader', 'Encoder', { target: 'Page 1.204' }, { column: 2 });
    const grand = deck.add('fader', 'Encoder', { target: 'Master 2.1' }, { column: 3 });
    playShow(deck);
    deck.ma3('f\tf|Master 2.1\t100\tGrand\t\t100%\tMaster');
    return scene(row(
      tileFigure(deck.strip(running), 'A sequence that runs', 'The cue before, the running cue, the next'),
      tileFigure(deck.strip(off), 'A sequence that is off', 'The middle line is only framed'),
      tileFigure(deck.strip(speed), 'A speed master', 'Cyan ring'),
      tileFigure(deck.strip(grand), 'A master without cues', 'Gold ring')));
  },
  async 'fader-load'() {
    const deck = await boot();
    const dial = deck.add('fader', 'Encoder', { target: 'Page 1.202' });
    playShow(deck);
    const shots = [deck.strip(dial)];
    deck.send('dialDown', dial);
    deck.send('dialRotate', dial, { ticks: 1, pressed: true });
    shots.push(deck.strip(dial));
    deck.send('dialUp', dial);
    deck.ma3('c\tc|Page 1.202\t1\t102\tWash\t3\t\t1=Intro;2=Verse;3=Chorus;4=Bridge\t4');
    await deck.until(() => deck.strip(dial), '>Loaded<');
    shots.push(deck.strip(dial));
    const width = 200;
    return scene(row(
      tileFigure(shots[0], 'The fader', 'Turn = level', width), arrow('hold in and turn', width / 2),
      tileFigure(shots[1], 'Pick a cue', 'Nothing runs yet', width), arrow('release', width / 2),
      tileFigure(shots[2], 'Loaded', 'Blinks until the next Go+ runs it', width)));
  },
  async 'cue-picker'() {
    const deck = await boot();
    const dial = deck.add('cues', 'Encoder', { target: 'Sequence 1' });
    playShow(deck);
    const shots = [deck.strip(dial)];
    deck.send('dialRotate', dial, { ticks: 2, pressed: false });
    shots.push(deck.strip(dial));
    deck.send('dialDown', dial);                               // the plugin sends "Goto Sequence 1 Cue 4"; grandMA3 then reports that cue
    deck.ma3('c\tc|Sequence 1\t1\t1\tIntro\t4\t\t1=Walk-in;2=Open;3=Build;4=Drop');
    shots.push(deck.strip(dial));
    const width = 200;
    return scene(row(
      tileFigure(shots[0], 'Blue: the cue that runs', '', width), arrow('turn', width / 2),
      tileFigure(shots[1], 'Gold: another cue', 'Nothing has run', width), arrow('press', width / 2),
      tileFigure(shots[2], 'The sequence went there', '', width)));
  },
  async 'parameter-wheel'() {
    const deck = await boot();
    const dial = deck.add('matricks', 'Encoder', { tag: 'SFX', params: 'wings,groups,phaseto,swipe' });
    for (const [property, value] of [['XWINGS', '2'], ['XGROUP', 'None'], ['PHASETOX', '360°'], ['DELAYFROMX', '0'], ['DELAYTOX', '0.5']]) deck.ma3(`t\tt|MAtricks|SFX|${property}\t3\t${value}`);
    const shots = [deck.strip(dial)];
    deck.send('dialDown', dial);
    shots.push(deck.strip(dial));
    deck.send('dialRotate', dial, { ticks: 2, pressed: false });
    shots.push(deck.strip(dial));
    const width = 200;
    return scene(row(
      tileFigure(shots[0], 'Gold: scrolling the list', 'Turn for the next parameter', width), arrow('press', width / 2),
      tileFigure(shots[1], 'Green: adjusting', 'On 3 MAtricks at once', width), arrow('turn', width / 2),
      tileFigure(shots[2], 'The new value', 'Press again for the list', width)));
  },
  async 'page-wheel'() {
    const deck = await boot(), items = deck.page(profilePage('CueDeck Plus', 'Pools'), 'plus');
    playShow(deck);
    const before = deckHtml(deck, items, 4, 2, 4, 72);
    deck.send('dialRotate', items.find(i => i.type === 'Encoder' && i.column === 3), { ticks: 1, pressed: false });
    playShow(deck);
    const after = deckHtml(deck, items, 4, 2, 4, 72);
    return scene(`<div class="row centre">${deckFigure(before)}${arrow('turn dial 4', 60)}${deckFigure(after)}</div>`);
  },

  // ---- how to read a key
  async 'executor-anatomy'() {
    const deck = await boot();
    const key = deck.add('slot', 'Keypad', { source: 'Page 1.202' });
    playShow(deck);
    return scene(anatomy(deck.key(key), 300,
      [[13, 15, 'Executor number'], [34, 35, 'Name', 'From grandMA3'], [11, 58, 'The cue before'], [11, 80, 'The running cue', 'Blue while the sequence runs'], [11, 102, 'The next cue'], [13, 126, 'Master level', 'Cyan for a speed master']],
      [[131, 15, 'Number of the object', 'Sequence 102'], [138, 58, 'Frame and body', 'The Appearance colour. Dimmed when off'], [131, 126, 'What a press does', 'As the key is set in grandMA3']]));
  },
  async 'pool-key-anatomy'() {
    const deck = await boot();
    const key = deck.add('slot', 'Keypad', { source: 'Sequence 3' });
    playShow(deck);
    return scene(anatomy(deck.key(key), 240,
      [[15, 23, 'Number', 'Of the object in its pool'], [36, 76, 'Name', 'From grandMA3 — rename it there']],
      [[131, 23, 'Square', 'Green while active, and when pressed'], [138, 76, 'Colour and picture', 'The Appearance in grandMA3']]));
  },
  async 'executor-states'() {
    const deck = await boot();
    const sources = ['Page 1.202', 'Page 1.203', 'Page 1.201', 'Page 1.204', 'Page 1.206'];
    const items = sources.map((source, column) => deck.add('slot', 'Keypad', { source }, { device: 'xl', column }));
    playShow(deck);
    deck.ma3(executorLine('Page 1.201', [201, 'Front', 1, 'Go+', 'B8862B', ['4 Blackout', '1 Warm', '3 Sunset'], '100%'], 1));
    await deck.until(() => deck.key(items[2]), '>Loaded<');
    const captions = [['Running', 'Blue cue, frame in full colour'], ['Off', 'Framed cue, dimmed frame'], ['A cue is loaded', 'Blinks red until Go+'], ['No Appearance', 'Grey frame'], ['Empty executor', 'Only its number']];
    return scene(row(...items.map((item, i) => keyFigure(deck.key(item), captions[i][0], captions[i][1], 124))));
  },
  async 'preset-keys'() {
    const deck = await boot();
    const sources = ['Preset 4.2', 'Preset 1.3', 'Preset 4.11', 'Preset 2.1', 'Preset 4.12'];
    const items = sources.map((source, column) => deck.add('slot', 'Keypad', { source }, { device: 'xl', column }));
    playShow(deck);
    deck.ma3('p\tp|Preset 4.11\t1\tPreset\tRainbow\t0\t\tE0261E;F2D21E;2EBE46;1E46E0');
    deck.ma3(`p\tp|Preset 4.12\t1\tPreset\tHouse\t0\t${look('B8862B')}\tF2F2F2`);
    const captions = [['A colour', 'A circle in that colour'], ['A dimmer level', 'Black to white'], ['Several steps', 'One field per step'], ['Position, gobo …', 'The name only'], ['Its own Appearance', 'Used instead']];
    return scene('<h4>Presets without an Appearance are drawn from what is stored in them, as in grandMA3\'s pool window</h4>', row(...items.map((item, i) => keyFigure(deck.key(item), captions[i][0], captions[i][1], 124))));
  },
  async 'key-sizes'() {
    const deck = await boot();
    const large = [deck.add('slot', 'Keypad', { source: 'Page 1.202' }, { device: 'plus', column: 0 }), deck.add('slot', 'Keypad', { source: 'Group 2' }, { device: 'plus', column: 1 })];
    const small = [deck.add('slot', 'Keypad', { source: 'Page 1.202' }, { device: 'fifteen', column: 0 }), deck.add('slot', 'Keypad', { source: 'Group 2' }, { device: 'fifteen', column: 1 })];
    playShow(deck);
    const size = 150;
    const pair = (title, items) => `<div><h4 style="margin-bottom:10px">${title}</h4><div class="row">${items.map(item => keyFigure(deck.key(item), '', '', size)).join('')}</div></div>`;
    return scene(`<div class="row wide">${pair('Stream Deck +, XL, Neo — everything', large)}${pair('15 keys, Module 15, Mini — fewer lines, larger text', small)}</div>`);
  },
  async rings() {
    const deck = await boot();
    const master = deck.add('fader', 'Encoder', { target: 'Master 2.1' }, { column: 0 });
    const speed = deck.add('fader', 'Encoder', { target: 'Page 1.204' }, { column: 1 });
    const encoder = deck.add('encoder', 'Encoder', { attr: 'Pan' }, { column: 2 });
    const wheel = deck.add('matricks', 'Encoder', { tag: 'SFX', params: 'wings,groups' }, { column: 3 });
    playShow(deck);
    deck.ma3('f\tf|Master 2.1\t100\tGrand\t\t100%\tMaster');
    deck.ma3(encoderLine('Pan', 'Pan', 75, '135.0', { pretty: 'P' }));
    deck.ma3('t\tt|MAtricks|SFX|XWINGS\t3\t2');
    deck.send('dialDown', wheel);
    return scene(row(
      tileFigure(deck.strip(master), 'Gold', 'A master, or a wheel scrolling a list'),
      tileFigure(deck.strip(speed), 'Cyan', 'A speed master'),
      tileFigure(deck.strip(encoder), 'Light grey', 'A programmer encoder'),
      tileFigure(deck.strip(wheel), 'Green', 'A Parameter Wheel adjusting a value')));
  },
};

// ---------------------------------------------------------------- Chrome
function findChrome() {
  const candidates = [process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find(candidate => candidate && fs.existsSync(candidate));
}
const chromeArgs = workDir => ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000',
  `--user-data-dir=${path.join(workDir, 'chrome-profile')}`, '--allow-file-access-from-files', '--virtual-time-budget=2000'];
const fileUrl = file => `file:///${file.replace(/\\/g, '/')}`;
const document = body => `<!doctype html><meta charset="utf-8"><style>${CSS}</style>${body}`;

/** How large every scene is: one page with all of them, measured by the browser itself. */
function measure(chrome, workDir, scenes) {
  const page = path.join(workDir, 'measure.html');
  fs.writeFileSync(page, document(`<body style="width:8000px">${scenes.map(s => `<div class="measure" data-name="${s.name}">${s.html}</div>`).join('')}` +
    '<pre id="sizes"></pre><script>addEventListener("load", () => { document.getElementById("sizes").textContent = "SIZES" + JSON.stringify(' +
    'Object.fromEntries([...document.querySelectorAll(".measure")].map(m => { const r = m.firstElementChild.getBoundingClientRect(); return [m.dataset.name, [Math.ceil(r.width), Math.ceil(r.height)]]; }))) + "SEZIS"; });</script>'));
  const dom = execFileSync(chrome, [...chromeArgs(workDir), '--window-size=1600,1200', '--dump-dom', fileUrl(page)], { encoding: 'utf8', maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'ignore'] });
  const found = /SIZES(\{.*?\})SEZIS/.exec(dom);
  if (!found) throw new Error('the browser did not report the sizes');
  return JSON.parse(found[1]);
}

function screenshot(chrome, workDir, name, html, width, height) {
  const page = path.join(workDir, `${name}.html`);
  const target = path.join(OUT_DIR, `${name}.png`);
  fs.writeFileSync(page, document(html));
  execFileSync(chrome, [...chromeArgs(workDir), '--force-device-scale-factor=2', `--window-size=${width},${height}`, `--screenshot=${target}`, fileUrl(page)], { stdio: 'ignore' });
  const png = fs.readFileSync(target);
  return [png.readUInt32BE(16), png.readUInt32BE(20), png.length];           // the size the file really got
}

// Other scripts may borrow the sandbox and the made-up show (for example to put real key pictures on a product render).
module.exports = { boot, playShow, profilePage, findChrome };

if (require.main === module) (async () => {
  const chrome = findChrome();
  if (!chrome) { console.error('Chrome or Edge was not found. Set CHROME=<path to the browser>.'); process.exit(1); }
  const wanted = process.argv.slice(2);
  const unknown = wanted.filter(name => !PICTURES[name]);
  if (unknown.length) { console.error(`No such picture: ${unknown.join(', ')}\nThere are: ${Object.keys(PICTURES).join(', ')}`); process.exit(1); }
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuedeck-wiki-'));
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const scenes = [];
  for (const name of wanted.length ? wanted : Object.keys(PICTURES)) scenes.push({ name, html: await PICTURES[name]() });
  const sizes = measure(chrome, workDir, scenes);
  for (const { name, html } of scenes) {
    const [width, height] = sizes[name];
    const [pixelWidth, pixelHeight, bytes] = screenshot(chrome, workDir, name, html, width, height);
    if (pixelWidth !== width * 2 || pixelHeight !== height * 2) console.log(`  ! ${name}: asked for ${width} x ${height}, the file is ${pixelWidth / 2} x ${pixelHeight / 2}`);
    console.log(`<img src="${URL_BASE}/${name}.png" width="${Math.round(pixelWidth / 2)}">   (${Math.round(bytes / 1024)} kB)`);
  }
  fs.rmSync(workDir, { recursive: true, force: true });
  process.exit(0);
})().catch(error => { console.error(error.stack); process.exit(1); });
