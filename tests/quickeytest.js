// Quickeys: ett klikk = ett steg. MA3 utfører ALIGN både på «Press Quickey» og «Unpress Quickey», så for den koden
// skal pluginen bare sende Press. Taster som holdes inne (MA1 …) skal fortsatt få Press ved trykk og Unpress ved slipp.
// Kjører ekte plugin.js i en sandkasse (ingen porter åpnes).  Bruk: node quickeytest.js [mappe med plugin.js]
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
const lastWatch = () => udpOut.filter(p => p.startsWith('MD1 ')).pop() || '';
const commands = () => udpOut.filter(p => p.startsWith('C\t')).map(p => p.slice(2));
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '   -> ' + detail}`); };

// MA3 slik den ble målt (2.5): «Press Quickey», «Unpress Quickey» og «Align» flytter
// alle align-modus ETT steg når tasten har kode ALIGN. Andre taster rører ikke align.
const ALIGN_MODES = ['Off', '/', '<', '>', '><', '<>'];
const CODES = { 1: 'CLEAR', 2: 'STORE', 3: 'ALIGN', 4: 'MA1' };
function ma3Align(start, cmds) {
  let i = ALIGN_MODES.indexOf(start);
  for (const c of cmds) {
    const m = /^(?:Press|Unpress) Quickey (\d+)$/.exec(c);
    if (c === 'Align' || (m && CODES[m[1]] === 'ALIGN')) i = (i + 1) % ALIGN_MODES.length;
  }
  return ALIGN_MODES[i];
}
/** Kommandoene ETT klikk (keyDown + keyUp) sender. */
function click(ctx, action, settings = {}) {
  const before = commands().length;
  for (const event of ['keyDown', 'keyUp']) ws({ event, action: A + action, context: ctx, device: 'D', payload: { settings } });
  return commands().slice(before);
}
const qState = no => deck(`q\tq|${no}\t1\t${CODES[no]}\t${CODES[no]}\t\t0`);
const pState = no => deck(`p\tp|Quickey ${no}\t1\tQuickey\t${CODES[no]}\t0\t`);
const objectKey = (ctx, col, settings = { type: 'quickey' }) =>
  ws({ event: 'willAppear', action: A + 'sequence', context: ctx, device: 'D', payload: { settings, coordinates: { column: col, row: 0 }, controller: 'Keypad' } });

(async () => {
  await sleep(20);
  deck('MD-HERE\t31\tlm-test\tTestshow\tonPC');
  deck('a\tgen1\t31');

  // ---- Object-tast, type Quickey (slik brukeren har dem: auto-nummer etter plassering, kolonne 2 = Quickey 3)
  objectKey('k1', 0); objectKey('k3', 2); objectKey('k4', 0, { type: 'quickey', no: '4' });
  check('Object-tastene overvåker Quickey 1, 3 og 4', ['q|1\tq\t1', 'q|3\tq\t3', 'q|4\tq\t4'].every(l => lastWatch().includes(l)), lastWatch());

  // Før MA3 har svart finnes ikke tasten for pluginen -> ingenting sendes
  check('ukjent tast (ingen tilstand ennå): ingen kommando', click('k3', 'sequence', { type: 'quickey' }).length === 0);
  qState(1); qState(3); qState(4);

  const align = click('k3', 'sequence', { type: 'quickey' });
  check('ALIGN: ett klikk sender bare «Press Quickey 3»', align.join(' | ') === 'Press Quickey 3', align.join(' | '));
  check('ALIGN: ett klikk = ett steg i MA3 (>< -> <>)', ma3Align('><', align) === '<>', ma3Align('><', align));
  check('…mens Press + Unpress (før rettingen) ga to steg (>< -> Off)', ma3Align('><', ['Press Quickey 3', 'Unpress Quickey 3']) === 'Off');
  let mode = 'Off';
  const seen = [];
  for (let i = 0; i < 6; i++) { mode = ma3Align(mode, click('k3', 'sequence', { type: 'quickey' })); seen.push(mode); }
  check('seks klikk går gjennom alle modusene én gang', seen.join(' ') === '/ < > >< <> Off', seen.join(' '));

  const clear = click('k1', 'sequence', { type: 'quickey' });
  check('vanlig tast (CLEAR): Press ved trykk, Unpress ved slipp', clear.join(' | ') === 'Press Quickey 1 | Unpress Quickey 1', clear.join(' | '));

  // Tast som holdes inne (MA): Press står alene til knappen slippes
  let n = commands().length;
  ws({ event: 'keyDown', action: A + 'sequence', context: 'k4', device: 'D', payload: { settings: { type: 'quickey', no: '4' } } });
  check('holdt tast (MA1): keyDown sender Press – og ikke noe mer før slipp', commands().slice(n).join(' | ') === 'Press Quickey 4', commands().slice(n).join(' | '));
  n = commands().length;
  ws({ event: 'keyUp', action: A + 'sequence', context: 'k4', device: 'D', payload: { settings: { type: 'quickey', no: '4' } } });
  check('holdt tast (MA1): keyUp sender Unpress', commands().slice(n).join(' | ') === 'Unpress Quickey 4', commands().slice(n).join(' | '));

  // Koden styrer, ikke nummeret: Quickey 3 får en annen kode i showet -> vanlig tast igjen
  deck('q\tq|3\t1\tSTORE\tSTORE\t\t0');
  const recoded = click('k3', 'sequence', { type: 'quickey' });
  check('samme nummer med annen kode (STORE) får Unpress igjen', recoded.join(' | ') === 'Press Quickey 3 | Unpress Quickey 3', recoded.join(' | '));
  for (const c of ['k1', 'k3', 'k4']) ws({ event: 'willDisappear', action: A + 'sequence', context: c, device: 'D', payload: { settings: {} } });

  // ---- Plass-knapper som viser Quickeys (sidehjul: «Keys = Quickey 1»)
  ws({ event: 'willAppear', action: A + 'pages', context: 'wheel', device: 'D', payload: { settings: { pages: 'Keys = Quickey 1\nGroups = Group 1' }, controller: 'Encoder' } });
  for (let i = 0; i < 4; i++) ws({ event: 'willAppear', action: A + 'slot', context: 's' + (i + 1), device: 'D', payload: { settings: {}, coordinates: { column: i, row: 0 } } });
  check('plassene overvåker Quickey 1–4 som pool-objekter', [1, 2, 3, 4].every(k => lastWatch().includes(`p|Quickey ${k}\tp\tQuickey ${k}`)), lastWatch());
  check('…og henter tastekoden (q-tilstanden) for de samme', [1, 2, 3, 4].every(k => lastWatch().includes(`q|${k}\tq\t${k}`)), lastWatch());
  for (const k of [1, 2, 3, 4]) { pState(k); qState(k); }

  const slotAlign = click('s3', 'slot');
  check('plass med ALIGN: ett klikk sender bare «Press Quickey 3»', slotAlign.join(' | ') === 'Press Quickey 3', slotAlign.join(' | '));
  check('plass med ALIGN: ett klikk = ett steg i MA3 (Off -> /)', ma3Align('Off', slotAlign) === '/', ma3Align('Off', slotAlign));
  const slotClear = click('s1', 'slot');
  check('plass med vanlig tast (CLEAR): Press + Unpress', slotClear.join(' | ') === 'Press Quickey 1 | Unpress Quickey 1', slotClear.join(' | '));
  n = commands().length;
  ws({ event: 'keyDown', action: A + 'slot', context: 's4', device: 'D', payload: { settings: {} } });
  const down = commands().slice(n).join(' | ');
  ws({ event: 'keyUp', action: A + 'slot', context: 's4', device: 'D', payload: { settings: {} } });
  check('plass med holdt tast (MA1): Press ved trykk, Unpress ved slipp', down === 'Press Quickey 4' && commands().slice(n).join(' | ') === 'Press Quickey 4 | Unpress Quickey 4', commands().slice(n).join(' | '));

  // Neste side (grupper): ingen q-overvåking for annet enn Quickeys
  ws({ event: 'dialRotate', action: A + 'pages', context: 'wheel', device: 'D', payload: { settings: {}, ticks: 1, pressed: false } });
  check('plasser som viser grupper ber ikke om tastekoder', lastWatch().includes('p|Group 1\tp\tGroup 1') && !/\nq\|/.test(lastWatch()), lastWatch());
  deck('p\tp|Group 1\t1\tGroup\tAll\t0\t');
  const grp = click('s1', 'slot');
  check('plass med gruppe: som før («Group 1», ingen Unpress)', grp.join(' | ') === 'Group 1', grp.join(' | '));

  // Kommando-tasten sender fortsatt nøyaktig det brukeren har skrevet
  const cmd = click('c1', 'command', { press: 'Align', release: '' });
  check('Kommando-tast «Align» uten slipp-kommando: én kommando = ett steg', cmd.join(' | ') === 'Align' && ma3Align('Off', cmd) === '/', cmd.join(' | '));

  console.log(fails ? `\n${fails} FEILET` : '\nALLE BESTÅTT');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('KRASJ', e.stack); process.exit(2); });
