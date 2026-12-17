#!/usr/bin/env node
// Renders the pictures in README.md:  docs/images/*.png
//
// Nothing here is drawn by hand. The script runs the real plugin.js in a sandbox (fake Stream Deck socket, fake
// network — no ports are opened), plays a small made-up show to it, and collects the key and touch-strip images the
// plugin answers with. Those are laid out as Stream Decks in an HTML page, and headless Chrome takes the picture.
//
// Run:  node tools/readme-images.js          (needs Chrome or Edge; set CHROME=<path> if it is not found)

'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PLUGIN_DIR = path.join(ROOT, 'app.cuedeck.sdPlugin');
const OUT_DIR = path.join(ROOT, 'docs', 'images');
const { buildProfiles } = require(path.join(ROOT, 'build-profiles.js'));

// ---------------------------------------------------------------- the plugin, in a sandbox
const sent = [];
let fromMa3 = null, socket = null;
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
vm.runInNewContext(fs.readFileSync(path.join(PLUGIN_DIR, 'plugin.js'), 'utf8'), {
  require: sandboxRequire, WebSocket: FakeWebSocket, console, Buffer, setTimeout, clearTimeout, setInterval: () => 0, __dirname: PLUGIN_DIR,
  process: { argv: ['node', 'plugin.js', '-port', '1', '-pluginUUID', 'X', '-registerEvent', 'reg', '-info', '{"devices":[]}'], on() {}, exit() {} },
}, { filename: 'plugin.js' });

const streamDeck = message => socket.listeners.message.forEach(fn => fn({ data: JSON.stringify(message) }));
const ma3 = text => fromMa3(Buffer.from(text), { address: '127.0.0.1' });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const keyImage = context => sent.filter(m => m.event === 'setImage' && m.context === context).pop()?.payload.image || '';
const stripImage = context => sent.filter(m => m.event === 'setFeedback' && m.context === context).pop()?.payload.canvas || '';

// ---------------------------------------------------------------- a made-up show
const look = hex => `${hex}FF|FFFFFFFF||Bar|0|None`;
const VERSION = /^const SCRIPT_VERSION = (\d+);/m.exec(fs.readFileSync(path.join(PLUGIN_DIR, 'plugin.js'), 'utf8'))[1];

const EXECUTORS = [
  // no, name, running, key, appearance, [previous, current, next], master
  [201, 'Front', 1, 'Go+', 'B8862B', ['4 Blackout', '1 Warm', '2 Cold'], '100%'],
  [202, 'Wash', 1, 'Toggle', '2456C8', ['2 Verse', '3 Chorus', '4 Bridge'], '80%'],
  [203, 'Beams', 0, 'Go+', '8A2BC8', ['1 Fan', '2 Cross', '1 Fan'], '100%'],
  [204, 'Hit left', 0, 'Flash', '', ['1 Hit', '2 Out', '1 Hit'], '0%'],
  [205, 'Hit right', 0, 'Flash', '', ['1 Hit', '2 Out', '1 Hit'], '0%'],
  [207, 'Strobe', 0, 'Temp', 'C8C8C8', ['', '1 Strobe', ''], '0%'],
  [208, 'Haze', 1, 'Toggle', '1E8C5A', ['', '1 On', ''], '100%'],
  [101, 'Blinder', 0, 'Flash', 'C8A21E', ['', '1 Full', ''], '0%'],
  [102, 'Sweep', 1, 'Go+', 'C83C8C', ['1 Left', '2 Right', '3 Centre'], '100%'],
  [104, 'Black', 0, 'Flash', '', ['', '1 Black', ''], '0%'],
];
const EMPTY_EXECUTORS = [206, 209, 210, 103];
const SEQUENCES = [['Intro', '2456C8'], ['Verse', '1E8C5A'], ['Chorus', 'C8362B'], ['Bridge', '8A2BC8'], ['Outro', '2456C8'], ['Ballad', '1E6E8C'], ['Uptempo', 'C87A1E'], ['Encore', 'C8A21E'], ['Walk-in', ''], ['House', '']];
const GROUPS = [['Front', 'B8862B'], ['Spots', '2456C8'], ['Beams', '8A2BC8'], ['Wash', '1E8C5A'], ['Bars', 'C83C8C'], ['Blinders', 'C8A21E'], ['Floor', '1E6E8C'], ['All', '']];
// The attributes grandMA3 puts in each feature group — what the Encoder dials show when that group is selected.
// Position is Pan and Tilt alone; Zoom belongs to Focus. [attribute, grandMA3's short name, percent, physical value]
const SELECTED_FEATURE = 'Color';
const ATTRIBUTES = {
  Position: [['Pan', 'P', 75, '135.0'], ['Tilt', 'T', 35.5, '-12.5']],
  Color: [['ColorRGB_R', 'R', 100], ['ColorRGB_G', 'G', 45], ['ColorRGB_B', 'B', 10], ['ColorRGB_RY', 'Amber', 60]],
  Focus: [['Focus1', 'Focus', 62], ['Zoom', 'Zoom', 20]],
};
const COLOURS = [['White', 'F2F2F2'], ['Red', 'E0261E'], ['Orange', 'F07A14'], ['Yellow', 'F2D21E'], ['Green', '2EBE46'], ['Cyan', '1EC8D2'], ['Blue', '1E46E0'], ['Magenta', 'D21EC8'], ['Pink', 'F078B4'], ['UV', '5A1EC8']];

function playShow() {
  for (const [no, name, running, key, colour, cues, master] of EXECUTORS) {
    for (const address of [`Page *.${no}`, `Page 1.${no}`]) {
      ma3(`p\tp|${address}\t1\tExecutor\t${name}\t${running}\t${colour ? look(colour) : ''}\t${key}\tPage 1.${no}\tSequence\t${no - 100}\t${cues[1]}\t${master}\t${cues[0]}\t${cues[2]}`);
    }
  }
  for (const no of EMPTY_EXECUTORS) for (const address of [`Page *.${no}`, `Page 1.${no}`]) ma3(`p\tp|${address}\t0\t\t\t0\t`);
  SEQUENCES.forEach(([name, colour], i) => ma3(`p\tp|Sequence ${i + 1}\t1\tSequence\t${name}\t${i === 2 ? 1 : 0}\t${colour ? look(colour) : ''}`));
  GROUPS.forEach(([name, colour], i) => ma3(`p\tp|Group ${i + 1}\t1\tGroup\t${name}\t0\t${colour ? look(colour) : ''}`));
  for (const no of [9, 10]) ma3(`p\tp|Group ${no}\t0\t\t\t0\t`);
  COLOURS.forEach(([name, colour], i) => ma3(`p\tp|Preset 4.${i + 1}\t1\tPreset\t${name}\t0\t\t${colour}`));       // no Appearance: the colour stored in the preset
  for (const feature of ['Dimmer', 'Position', 'Gobo', 'Color', 'Beam', 'Focus', 'Control']) ma3(`g\tg|${feature}\t${feature === SELECTED_FEATURE ? 1 : 0}\t${feature === 'Control' ? 0 : 1}`);
  // programmer encoders, for pages with three and with four dials that follow grandMA3:
  // name, percent, physical value, selected fixtures, page, pages, align, grandMA3's short name
  const attributes = ATTRIBUTES[SELECTED_FEATURE];
  for (const dials of [3, 4]) {
    const pages = Math.ceil(attributes.length / dials);
    for (let i = 0; i < dials; i++) {
      const [name = '', pretty = '', pct = '', phys = ''] = attributes[i] || [];
      ma3(`e\te|@${i + 1}/${dials}\t${name}\t${pct}\t${phys}\t6\t0\t${pages}\tOff\t${pretty}`);
    }
  }
  [[201, 100, 'Front', '100%', 'Sequence'], [202, 80, 'Wash', '80%', 'Sequence'], [203, 100, 'Beams', '100%', 'Sequence'], [204, 50, 'FX speed', '120 B', 'MasterSpeed']].forEach(([no, level, name, text, cls]) => ma3(`f\tf|Page 1.${no}\t${level}\t${name}\t\t${text}\t${cls}`));
  ma3('c\tc|Page 1.201\t1\t101\tFront\t1\t\t1=Warm;2=Cold;3=Sunset;4=Blackout');
  ma3('c\tc|Page 1.202\t1\t102\tWash\t3\t\t1=Intro;2=Verse;3=Chorus;4=Bridge');
  ma3('c\tc|Page 1.203\t0\t103\tBeams\t\t\t1=Fan;2=Cross');
  ma3('c\tc|Sequence 1\t1\t1\tIntro\t2\t\t1=Walk-in;2=Open;3=Build;4=Drop');
  ma3('c\tc|Sequence 2\t0\t2\tVerse\t\t\t1=Soft;2=Lift');
  ma3('c\tc|Sequence 3\t1\t3\tChorus\t1\t\t1=Full;2=Half;3=Out');
}

// ---------------------------------------------------------------- putting a profile page on a deck
const profiles = buildProfiles();
function pagesOf(file) {
  const profile = profiles.find(p => p.name === `${file}.streamDeckProfile`);
  const order = JSON.parse(profile.json.find(f => /\.sdProfile\/manifest\.json$/.test(f.name)).text).Pages.Pages;
  return order.map(id => JSON.parse(profile.json.find(f => f.name.endsWith(`/Profiles/${id.toUpperCase()}/manifest.json`)).text));
}
const onDeck = new Map();         // device -> items
function show(page, device) {
  for (const item of onDeck.get(device) || []) streamDeck({ event: 'willDisappear', action: item.action, context: item.context, device, payload: {} });
  const items = [];
  for (const controller of page.Controllers) {
    for (const [place, action] of Object.entries(controller.Actions)) {
      const [column, row] = place.split(',').map(Number);
      const item = { context: `${device}/${page.Name}/${controller.Type}/${place}`, action: action.UUID, settings: action.Settings, type: controller.Type, column, row };
      items.push(item);
      streamDeck({ event: 'willAppear', action: item.action, context: item.context, device, payload: { settings: item.settings, coordinates: { column, row }, controller: item.type } });
    }
  }
  onDeck.set(device, items);
  playShow();
  return items;
}
const send = (event, item, device, extra = {}) => streamDeck({ event, action: item.action, context: item.context, device, payload: { settings: item.settings, coordinates: { column: item.column, row: item.row }, controller: item.type, ...extra } });
const press = (item, device) => { send('keyDown', item, device); send('keyUp', item, device); playShow(); };

// ---------------------------------------------------------------- HTML
const CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; background: transparent; font: 15px "Segoe UI", Arial, sans-serif; color: #8b949e; }
  .scene { display: inline-flex; gap: 28px; padding: 6px; align-items: flex-start; }
  figure { margin: 0; }
  figcaption { margin: 0 0 10px 4px; font-weight: 600; letter-spacing: .2px; }
  .deck { background: #0b0b0c; border: 1px solid #2a2a2e; border-radius: 22px; padding: 18px; display: inline-block; }
  .keys { display: grid; gap: 12px; }
  .keys img, .keys i { width: 104px; height: 104px; border-radius: 14px; display: block; }
  .keys i { background: #101011; border: 1px solid #1c1c1f; }
  .strip { display: flex; margin-top: 14px; border-radius: 8px; overflow: hidden; }
  .strip img { width: 113px; height: 56.5px; display: block; }
  .dials { display: flex; justify-content: space-around; margin-top: 14px; }
  .dials b { width: 50px; height: 50px; border-radius: 50%; background: #161617; border: 2px solid #2c2c30; display: block; }
  .tiles { display: flex; gap: 18px; }
  .tiles figure img { width: 250px; height: 125px; display: block; border-radius: 10px; }
  .tiles figcaption { margin: 0 0 8px 2px; }
`;
// The keys are drawn to scale between the models: 120 px on a Stream Deck +, 72 px on a 15-key Stream Deck.
const KEY_PLUS = 104, KEY_15 = Math.round(KEY_PLUS * 72 / 120);
function deckHtml(items, columns, rows, dials, size = KEY_PLUS) {
  const box = `width:${size}px;height:${size}px;border-radius:${Math.round(size * 0.135)}px`;
  const key = (column, row) => {
    const item = items.find(i => i.type === 'Keypad' && i.column === column && i.row === row);
    const image = item && keyImage(item.context);
    return image ? `<img style="${box}" src="${image}">` : `<i style="${box}"></i>`;
  };
  const tight = size < KEY_PLUS;
  let html = `<div class="deck"${tight ? ' style="padding:13px;border-radius:17px"' : ''}><div class="keys" style="grid-template-columns: repeat(${columns}, ${size}px)${tight ? ';gap:8px' : ''}">`;
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) html += key(column, row);
  html += '</div>';
  if (dials) {
    const strip = column => { const item = items.find(i => i.type === 'Encoder' && i.column === column); return `<img src="${item ? stripImage(item.context) : ''}">`; };
    html += `<div class="strip">${Array.from({ length: dials }, (_, c) => strip(c)).join('')}</div>`;
    html += `<div class="dials">${'<b></b>'.repeat(dials)}</div>`;
  }
  return `${html}</div>`;
}
const figure = (caption, body) => `<figure>${caption ? `<figcaption>${caption}</figcaption>` : ''}${body}</figure>`;
const scene = (...figures) => `<!doctype html><meta charset="utf-8"><style>${CSS}</style><div class="scene" id="scene">${figures.join('')}</div>`;

// ---------------------------------------------------------------- Chrome
function findChrome() {
  const candidates = [process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find(candidate => candidate && fs.existsSync(candidate));
}
function screenshot(chrome, workDir, name, html, width, height) {
  const page = path.join(workDir, `${name}.html`);
  const target = path.join(OUT_DIR, `${name}.png`);
  fs.writeFileSync(page, html);
  execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000', '--force-device-scale-factor=1',
    `--user-data-dir=${path.join(workDir, 'chrome-profile')}`, '--allow-file-access-from-files', '--virtual-time-budget=2000',
    `--window-size=${width},${height}`, `--screenshot=${target}`, `file:///${page.replace(/\\/g, '/')}`], { stdio: 'ignore' });
  console.log(`docs/images/${name}.png   ${width} x ${height}`);
}

// ---------------------------------------------------------------- the pictures
(async () => {
  const chrome = findChrome();
  if (!chrome) { console.error('Chrome or Edge was not found. Set CHROME=<path to the browser>.'); process.exit(1); }
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cuedeck-readme-'));
  fs.mkdirSync(OUT_DIR, { recursive: true });

  await sleep(20);
  ma3(`MD-HERE\t${VERSION}\tonPC\tDemo show\tonPC`);
  ma3(`a\tdemo\t${VERSION}`);
  // The plugin draws small keys differently (fewer, larger lines), so each deck is announced as the model it is.
  streamDeck({ event: 'deviceDidConnect', device: 'plus', deviceInfo: { type: 7, size: { columns: 4, rows: 2 } } });
  streamDeck({ event: 'deviceDidConnect', device: 'fifteen', deviceInfo: { type: 0, size: { columns: 5, rows: 3 } } });

  const plus = pagesOf('CueDeck Plus');
  const page = name => plus.find(p => p.Name === name);
  const fifteen = pagesOf('CueDeck 15')[0];
  const modeKey = (items, column) => items.find(i => i.type === 'Keypad' && i.row === 0 && i.column === column);

  // 1. The two decks: programming on the +, playbacks on the 15-key
  {
    const a = show(page('Encoder'), 'plus');
    const b = show(fifteen, 'fifteen');
    await sleep(60);
    screenshot(chrome, workDir, 'hero', scene(figure('Stream Deck +', deckHtml(a, 4, 2, 4)), figure('Stream Deck, 15 keys', deckHtml(b, 5, 3, 0, KEY_15))), 914, 426);
  }

  // 2. Playbacks on the +: executor keys and their faders
  {
    const a = show(page('Playbacks'), 'plus');
    await sleep(60);
    screenshot(chrome, workDir, 'playbacks', scene(figure('Stream Deck +', deckHtml(a, 4, 2, 4))), 502, 426);
  }

  // 3. One page, four modes on the 15-key
  {
    const figures = [];
    for (const [column, title] of [[1, 'Sequences'], [2, 'Groups'], [3, 'Presets']]) {
      const items = show(fifteen, 'fifteen');
      press(modeKey(items, column), 'fifteen');
      await sleep(260);                                        // the press flash on the mode key is over
      figures.push(figure(title, deckHtml(items, 5, 3, 0, KEY_15)));
    }
    screenshot(chrome, workDir, 'modes', scene(...figures), 1174, 274);
  }

  // 4. The touch strip, dial by dial
  {
    const tiles = [];
    const encoders = show(page('Encoder'), 'plus');
    await sleep(40);
    tiles.push(figure('Encoder', `<img src="${stripImage(encoders.find(i => i.type === 'Encoder' && i.column === 3).context)}">`));
    const playbacks = show(page('Playbacks'), 'plus');
    await sleep(40);
    const fader = playbacks.find(i => i.type === 'Encoder' && i.column === 1);
    tiles.push(figure('Fader', `<img src="${stripImage(fader.context)}">`));
    send('dialDown', fader, 'plus');
    send('dialRotate', fader, 'plus', { ticks: 1, pressed: true });
    tiles.push(figure('Fader, held in and turned', `<img src="${stripImage(fader.context)}">`));
    const pools = show(page('Pools'), 'plus');
    await sleep(40);
    tiles.push(figure('Page wheel', `<img src="${stripImage(pools.find(i => i.type === 'Encoder' && i.column === 3).context)}">`));
    screenshot(chrome, workDir, 'dials', scene(`<div class="tiles">${tiles.join('')}</div>`), 1066, 172);
  }

  fs.rmSync(workDir, { recursive: true, force: true });
  process.exit(0);
})().catch(error => { console.error(error.stack); process.exit(1); });
