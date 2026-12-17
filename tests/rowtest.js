// Rad-grupper: en gruppetast med «row» eier plass-knappene til høyre på samme rad. Kjører ekte plugin.js i en sandkasse.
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
const lastWatch = () => udpOut.filter(p => p.startsWith('MD1 ')).pop() || '';
const commands = () => udpOut.filter(p => p.startsWith('C\t')).map(p => p.slice(2));
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '   -> ' + detail}`); };
const slotNo = ctx => { const m = />(\d+)<\/text>/.exec(lastImage(ctx)); return m ? m[1] : ''; };
const nos = list => list.map(slotNo).join(',');

const group = (ctx, no, folder, col, row, device = 'D15', event = 'willAppear') =>
  ws({ event, action: A + 'feature', context: ctx, device, payload: { settings: { type: 'group', fixgroup: String(no), folder }, coordinates: { column: col, row }, controller: 'Keypad' } });
const slot = (ctx, col, row, device = 'D15') =>
  ws({ event: 'willAppear', action: A + 'slot', context: ctx, device, payload: { settings: {}, coordinates: { column: col, row } } });
const press = (ctx, action, settings = {}) => { for (const event of ['keyDown', 'keyUp']) ws({ event, action: A + action, context: ctx, device: 'D15', payload: { settings } }); };

(async () => {
  await sleep(20);
  deck('MD-HERE\t31\tlm-test\tTestshow\tonPC');
  deck('a\tgen1\t31');

  // Plass-knappene legges ut FØR gruppetastene (rekkefølgen Stream Deck sender dem i skal ikke bety noe)
  slot('a1', 1, 0); slot('a2', 2, 0); slot('a3', 3, 0); slot('a4', 4, 0);       // rad 0
  slot('b1', 1, 1); slot('b2', 2, 1); slot('b4', 4, 1);                          // rad 1
  slot('c0', 0, 2); slot('c1', 1, 2);                                            // rad 2: frie
  slot('plus', 1, 0, 'DPLUS');                                                   // annen enhet, samme radnummer
  group('g2', 2, 'row', 0, 0);
  group('g3', 3, 'row', 0, 1);
  group('g11', 11, 'row', 3, 1);                                                 // to grupper på samme rad
  group('g5', 5, 'open', 2, 2);                                                  // vanlig mappetast, ikke rad

  check('rad 0: gruppe 2 -> 200, 201, 202, 203', nos(['a1', 'a2', 'a3', 'a4']) === '200,201,202,203', nos(['a1', 'a2', 'a3', 'a4']));
  check('rad 1: gruppe 3 -> 300, 301 (eget antall plasser)', nos(['b1', 'b2']) === '300,301', nos(['b1', 'b2']));
  check('rad 1: plassen etter gruppe 11 hører til den -> 1100', slotNo('b4') === '1100', slotNo('b4'));
  check('rad 2 uten rad-gruppe: frie plasser følger siden (Features)', lastImage('c0').includes('Dimmer') && lastImage('c1').includes('Position'));
  check('annen enhet bindes ikke av radnummeret', lastImage('plus').includes('Dimmer'));
  check('rad-tasten har ikke mappe-merking nederst', !lastImage('g2').includes('200–'));
  check('overvåker undergruppene', ['Group 200', 'Group 203', 'Group 301', 'Group 1100'].every(a => lastWatch().includes(`p|${a}\tp\t${a}`)));

  press('g2', 'feature', { type: 'group', fixgroup: '2', folder: 'row' });
  check('trykk på rad-tasten velger hele gruppen (Group 2)', commands().includes('Group 2'), commands().join(' | '));
  check('…og rokker ikke ved de frie plassene', lastImage('c0').includes('Dimmer'));

  deck('p\tp|Group 201\t1\tGroup\tOdd\t0\t');
  check('navnet kommer fra MA3 («Odd»)', lastImage('a2').includes('>Odd<'));
  press('a2', 'slot');
  check('trykk på plassen velger undergruppen (Group 201)', commands().includes('Group 201'), commands().join(' | '));

  deck('p\tp|Group 301\t1\tGroup\tOdd#2\t0\t');
  const texts = ctx => [...lastImage(ctx).matchAll(/>([^<]+)<\/text>/g)].map(m => m[1]).join(' | ');   // bare teksten på tasten (fargekoder har også «#2»)
  check('MA3s «#2» skjules på tasten («Odd#2» vises som «Odd»)', texts('b2') === 'Odd | 301', texts('b2'));
  deck('p\tp|Group 300\t1\tGroup\tTake #2\t0\t');
  check('navn med mellomrom er brukerens eget og beholdes («Take #2»)', texts('b1').includes('#2'), texts('b1'));
  press('b2', 'slot');
  check('trykk bruker fortsatt nummeret, ikke navnet (Group 301)', commands().includes('Group 301'), commands().join(' | '));

  press('g5', 'feature', { type: 'group', fixgroup: '5', folder: 'open' });
  check('mappetast fyller bare de frie plassene: 500, 501', nos(['c0', 'c1']) === '500,501' && nos(['a1', 'b1', 'b4']) === '200,300,1100', nos(['c0', 'c1', 'a1', 'b1', 'b4']));

  group('g3', 3, '', 0, 1, 'D15', 'didReceiveSettings');
  check('gruppe 3 uten «row»: rad 1 blir fri og følger mappen (500–503), gruppe 11 beholder sin', nos(['b1', 'b2', 'c0', 'c1']) === '500,501,502,503' && slotNo('b4') === '1100', nos(['b1', 'b2', 'c0', 'c1', 'b4']));

  ws({ event: 'willDisappear', action: A + 'feature', context: 'g2', device: 'D15', payload: { settings: {} } });
  check('gruppe 2 fjernet: rad 0 blir fri', nos(['a1', 'a2', 'a3', 'a4', 'b1']) === '500,501,502,503,504', nos(['a1', 'a2', 'a3', 'a4', 'b1']));

  // lang rad: en gruppe har N00–N10, plass 12 blir tom
  group('g7', 7, 'row', 0, 0, 'XL');
  for (let i = 1; i <= 12; i++) slot('x' + i, i, 0, 'XL');
  check('lang rad: 700 … 710, og plass 12 er tom', slotNo('x1') === '700' && slotNo('x11') === '710' && slotNo('x12') === '', `${slotNo('x1')} ${slotNo('x11')} [${slotNo('x12')}]`);

  // siden vises på nytt i annen rekkefølge (gruppetast først)
  for (const c of ['a1', 'a2', 'a3', 'a4']) ws({ event: 'willDisappear', action: A + 'slot', context: c, device: 'D15', payload: {} });
  group('g2', 2, 'row', 0, 0);
  slot('a2', 2, 0); slot('a1', 1, 0);
  check('rekkefølgen tastene dukker opp i betyr ikke noe: 200, 201', nos(['a1', 'a2']) === '200,201', nos(['a1', 'a2']));

  console.log(fails ? `\n${fails} FEILET` : '\nALLE BESTÅTT');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('KRASJ', e.stack); process.exit(2); });
