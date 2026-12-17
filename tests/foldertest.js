// Kjører den ekte plugin.js i en sandkasse: falsk Stream Deck-socket + falsk UDP (ingen porter åpnes, ingen logg skrives).
const vm = require('vm'), fs = require('fs'), path = require('path');
const pluginDir = process.argv[2] || path.join(__dirname, '..', 'app.cuedeck.sdPlugin');
const src = fs.readFileSync(path.join(pluginDir, 'plugin.js'), 'utf8');

const sent = [], udpOut = [];
let udpOnMessage = null, wsInst = null;
class FakeWS {
  constructor() { this.readyState = 1; this.l = {}; wsInst = this; }
  addEventListener(ev, fn) { (this.l[ev] = this.l[ev] || []).push(fn); }
  send(s) { sent.push(JSON.parse(s)); }
}
FakeWS.OPEN = 1;
const fakeDgram = { createSocket: () => ({
  on(ev, fn) { if (ev === 'message') udpOnMessage = fn; },
  bind(port, addr, cb) { if (cb) setTimeout(cb, 0); },
  send(packet, port, ip, cb) { udpOut.push(packet.toString('utf8')); if (cb) cb(); },
}) };
const fakeFs = Object.assign({}, fs, { appendFileSync() {}, mkdirSync() {}, truncateSync() {} });
const fakeRequire = name => (name === 'node:dgram' ? fakeDgram : name === 'node:fs' ? fakeFs : require(name.startsWith('.') ? path.join(pluginDir, name) : name));
vm.runInNewContext(src, {
  require: fakeRequire, WebSocket: FakeWS, console, Buffer, setTimeout, clearTimeout, setInterval: () => 0,
  __dirname: pluginDir,
  process: { argv: ['node', 'plugin.js', '-port', '1', '-pluginUUID', 'X', '-registerEvent', 'reg', '-info', '{"devices":[]}'], on() {}, exit() {} },
}, { filename: 'plugin.js' });

const A = 'app.cuedeck.';
const ws = msg => wsInst.l.message.forEach(fn => fn({ data: JSON.stringify(msg) }));
const deck = text => udpOnMessage(Buffer.from(text), { address: '127.0.0.1' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lastImage = ctx => { const m = sent.filter(x => x.event === 'setImage' && x.context === ctx).pop(); return m ? Buffer.from(m.payload.image.split(',')[1], 'base64').toString('utf8') : ''; };
// Hjulets skjermstripe er ett bilde (flis + knott): teksten i knotten, navnet til høyre og statuslinjen nederst.
const lastFeedback = ctx => {
  const payload = (sent.filter(x => x.event === 'setFeedback' && x.context === ctx).pop() || {}).payload || {};
  if (!payload.canvas) return payload;
  const texts = [...Buffer.from(String(payload.canvas).split(',')[1], 'base64').toString('utf8').matchAll(/>([^<]+)<\/text>/g)].map(m => m[1]);
  return { ring: texts[0], title: texts.slice(1, -1).join(' '), value: texts[texts.length - 1] };
};
const lastWatch = () => udpOut.filter(p => p.startsWith('MD1 ')).pop() || '';
const commands = () => udpOut.filter(p => p.startsWith('C\t')).map(p => p.slice(2));
const LIT = 'fill="#35D07F"';
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '   -> ' + detail}`); };
/** Hvilken gruppe en plass-knapp viser: nummeret oppe til venstre på tasten ('' = tom, 'F' = feature-tast). */
const slotNo = ctx => { const svg = lastImage(ctx); const m = />(\d+)<\/text>/.exec(svg); return m ? m[1] : svg.includes('font-size="16"') ? '?' : ''; };
const slotShows = (ctx, addr) => lastWatch().includes(`p|${addr}\tp\t${addr}`);

(async () => {
  await sleep(20);                                           // la den falske UDP-socketen bli «bundet»
  // --- kontakt med «MA3»
  deck('MD-HERE\t31\tlm-test\tTestshow\tonPC');
  deck('a\tgen1\t31');

  // --- taster: tre gruppetaster + 12 plass-knapper på «D15», 2 plass-knapper på «DPLUS»
  const key = (ctx, settings, device = 'D15', col = 0, row = 0) => ws({ event: 'willAppear', action: A + 'feature', context: ctx, device, payload: { settings, coordinates: { column: col, row }, controller: 'Keypad' } });
  key('g3', { type: 'group', fixgroup: '3', folder: 'open' }, 'D15', 0, 0);
  key('g4', { type: 'group', fixgroup: '4', folder: 'both' }, 'D15', 1, 0);
  key('g5', { type: 'group', fixgroup: '5' }, 'D15', 2, 0);
  for (let i = 0; i < 12; i++) ws({ event: 'willAppear', action: A + 'slot', context: 's' + i, device: 'D15', payload: { settings: {}, coordinates: { column: i % 5, row: 1 + Math.floor(i / 5) } } });
  for (let i = 0; i < 2; i++) ws({ event: 'willAppear', action: A + 'slot', context: 'p' + i, device: 'DPLUS', payload: { settings: {}, coordinates: { column: i, row: 0 } } });

  check('uten mappe: plassene viser Features (ingen Group N00 overvåkes)', !/p\|Group \d+00/.test(lastWatch()), lastWatch());
  check('mappetast viser området nederst (300–310)', lastImage('g3').includes('300–310'));
  check('vanlig gruppetast har ikke noe område', !lastImage('g5').includes('500–'));

  // --- åpne mappe 3 (bare åpne – skal IKKE velge gruppe 3)
  ws({ event: 'keyDown', action: A + 'feature', context: 'g3', device: 'D15', payload: { settings: { type: 'group', fixgroup: '3', folder: 'open' } } });
  ws({ event: 'keyUp', action: A + 'feature', context: 'g3', device: 'D15', payload: { settings: { type: 'group', fixgroup: '3', folder: 'open' } } });
  check('«open»: ingen Group 3-kommando sendt', !commands().includes('Group 3'), commands().join(' | '));
  check('mappe 3: plass 1–11 = Group 300–310', [0, 1, 10].every(i => slotShows('s' + i, `Group ${300 + i}`)) && slotNo('s0') === '300' && slotNo('s10') === '310', `s0=${slotNo('s0')} s10=${slotNo('s10')}`);
  check('mappe 3: plass 12 er tom (mappen slutter på 310)', !lastWatch().includes('Group 311') && slotNo('s11') === '', `s11=${slotNo('s11')}`);
  check('egen nummerering per enhet: DPLUS plass 1–2 = 300, 301', slotNo('p0') === '300' && slotNo('p1') === '301', `p0=${slotNo('p0')} p1=${slotNo('p1')}`);
  await sleep(320);
  check('mappe 3 åpen: firkanten på g3 lyser', lastImage('g3').includes(LIT));
  check('g4 lyser ikke', !lastImage('g4').includes(LIT));

  // --- innhold kommer live fra showet, og trykk velger undergruppen
  deck('p\tp|Group 300\t1\tGroup\tSpots All\t0\t');
  check('plass 1 viser navnet fra MA3 («Spots All»)', lastImage('s0').includes('Spots') && lastImage('s0').includes('All'));
  ws({ event: 'keyDown', action: A + 'slot', context: 's0', device: 'D15', payload: { settings: {} } });
  ws({ event: 'keyUp', action: A + 'slot', context: 's0', device: 'D15', payload: { settings: {} } });
  check('trykk på plass 1 sender «Group 300»', commands().includes('Group 300'), commands().join(' | '));
  ws({ event: 'keyDown', action: A + 'slot', context: 's1', device: 'D15', payload: { settings: {} } });
  check('trykk på en undergruppe som ikke finnes sender ingenting', !commands().includes('Group 301'));

  // --- mappe 4 («both»: velg gruppen OG åpne)
  ws({ event: 'keyDown', action: A + 'feature', context: 'g4', device: 'D15', payload: { settings: { type: 'group', fixgroup: '4', folder: 'both' } } });
  ws({ event: 'keyUp', action: A + 'feature', context: 'g4', device: 'D15', payload: { settings: { type: 'group', fixgroup: '4', folder: 'both' } } });
  check('«both»: Group 4 sendt', commands().includes('Group 4'), commands().join(' | '));
  check('mappe 4: plassene viser 400–410', slotNo('s0') === '400' && slotNo('s10') === '410' && !lastWatch().includes('p|Group 300'), `s0=${slotNo('s0')}`);
  await sleep(320);
  check('nå lyser g4, ikke g3', lastImage('g4').includes(LIT) && !lastImage('g3').includes(LIT));

  // --- vanlig gruppetast (uten mappe) endrer ikke plassene
  ws({ event: 'keyDown', action: A + 'feature', context: 'g5', device: 'D15', payload: { settings: { type: 'group', fixgroup: '5' } } });
  ws({ event: 'keyUp', action: A + 'feature', context: 'g5', device: 'D15', payload: { settings: { type: 'group', fixgroup: '5' } } });
  check('vanlig gruppetast: Group 5 sendt, mappe 4 fortsatt åpen', commands().includes('Group 5') && slotNo('s0') === '400');

  // --- sidehjul med «Folders»
  ws({ event: 'willAppear', action: A + 'pages', context: 'pw', device: 'DPLUS', payload: { settings: { pages: 'Features\nFolders' }, controller: 'Encoder', coordinates: { column: 3, row: 0 } } });
  check('sidehjul med Folders ber om gruppelisten', lastWatch().includes('G|groups\tG\t-'));
  check('hjulet viser at en mappe er åpnet med tast', lastFeedback('pw').value === 'Folder', JSON.stringify(lastFeedback('pw')));
  deck('G\tG|groups\t1=Front;2=MegaPointe;3=Beam;4=Wash;5=Bowl;300=Beam All;12=Annet');
  ws({ event: 'dialRotate', action: A + 'pages', context: 'pw', device: 'DPLUS', payload: { ticks: 1, pressed: false } });
  check('vri hjulet: mappen fra tasten lukkes, siden «Front» = 100–110', lastFeedback('pw').title === 'Front' && lastFeedback('pw').ring === '2/6' && slotNo('s0') === '100', JSON.stringify(lastFeedback('pw')) + ' s0=' + slotNo('s0'));
  ws({ event: 'dialRotate', action: A + 'pages', context: 'pw', device: 'DPLUS', payload: { ticks: 1, pressed: false } });
  check('neste side = «MegaPointe» (200–210); gruppe 12 og 300 er ikke mapper', lastFeedback('pw').title === 'MegaPointe' && slotNo('s0') === '200');

  // --- gruppetast flytter hjulet når hjulet har mappen som side
  ws({ event: 'keyDown', action: A + 'feature', context: 'g3', device: 'D15', payload: { settings: { type: 'group', fixgroup: '3', folder: 'open' } } });
  ws({ event: 'keyUp', action: A + 'feature', context: 'g3', device: 'D15', payload: { settings: { type: 'group', fixgroup: '3', folder: 'open' } } });
  check('gruppetast 3 flytter hjulet til siden «Beam» (4 / 6)', lastFeedback('pw').title === 'Beam' && lastFeedback('pw').ring === '4/6' && slotNo('s0') === '300', JSON.stringify(lastFeedback('pw')));
  await sleep(320);
  check('g3 lyser når hjulet står på mappe 3', lastImage('g3').includes(LIT) && !lastImage('g4').includes(LIT));
  ws({ event: 'dialRotate', action: A + 'pages', context: 'pw', device: 'DPLUS', payload: { ticks: 1, pressed: false } });
  check('hjulet videre til «Wash»: g4 lyser, g3 slukker', lastImage('g4').includes(LIT) && !lastImage('g3').includes(LIT) && slotNo('s0') === '400');

  // --- gruppen får nytt navn i MA3 mens hjulet står på den
  deck('G\tG|groups\t1=Front;2=MegaPointe;3=Beam;4=Wash PAR;5=Bowl');
  check('nytt gruppenavn fra MA3: hjulet står på samme mappe med nytt navn', lastFeedback('pw').title === 'Wash PAR' && slotNo('s0') === '400', JSON.stringify(lastFeedback('pw')));

  // --- ingen grupper i området
  deck('G\tG|groups\t');
  check('ingen grupper 1–10: hjulet krasjer ikke og sier «No groups» på Folders-siden', (() => { ws({ event: 'dialUp', action: A + 'pages', context: 'pw', device: 'DPLUS', payload: {} }); ws({ event: 'dialRotate', action: A + 'pages', context: 'pw', device: 'DPLUS', payload: { ticks: 1, pressed: false } }); return lastFeedback('pw').value === 'No groups'; })(), JSON.stringify(lastFeedback('pw')));

  console.log(fails ? `\n${fails} FEILET` : '\nALLE BESTÅTT');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('KRASJ', e.stack); process.exit(2); });
