// Startprofilene (build-profiles.js) kjørt mot den ekte plugin.js i en sandkasse (ingen porter åpnes):
// modustaster, executorer på plass-knapper, plass-knapper med eget startområde, og sidehjul per enhet.
// Bruk: node profiletest.js [mappe med plugin.js]
const vm = require('vm'), fs = require('fs'), path = require('path'), zlib = require('zlib');
const pluginDir = process.argv[2] || path.join(__dirname, '..', 'app.cuedeck.sdPlugin');
const src = fs.readFileSync(path.join(pluginDir, 'plugin.js'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
const { buildProfiles } = require(path.join(pluginDir, '..', 'build-profiles.js'));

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

const ws = msg => wsInst.l.message.forEach(fn => fn({ data: JSON.stringify(msg) }));
const deck = text => udpOnMessage(Buffer.from(text), { address: '127.0.0.1' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const lastImage = ctx => { const m = sent.filter(x => x.event === 'setImage' && x.context === ctx).pop(); return m ? Buffer.from(m.payload.image.split(',')[1], 'base64').toString('utf8') : ''; };
const texts = ctx => [...lastImage(ctx).matchAll(/>([^<]+)<\/text>/g)].map(m => m[1]);
const lastWatch = () => udpOut.filter(p => p.startsWith('MD1 ')).pop() || '';
const watched = () => lastWatch().split('\n').slice(1).map(line => line.split('\t')[0]);
const commands = () => udpOut.filter(p => p.startsWith('C\t')).map(p => p.slice(2));
const alerts = ctx => sent.filter(x => x.event === 'showAlert' && x.context === ctx).length;
const isLit = ctx => /<rect x="113" y="14"[^>]*fill="#35D07F"/.test(lastImage(ctx));
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '   -> ' + detail}`); };

// ---------------------------------------------------------------- profilene som filer
const profiles = buildProfiles();
const byName = name => profiles.find(p => p.name === `${name}.streamDeckProfile`);
/** Sidene i en profil, i rekkefølgen rot-manifestet oppgir: [{ name, controllers }] */
function pagesOf(profile) {
  const root = profile.json.find(f => /\.sdProfile\/manifest\.json$/.test(f.name));
  const order = JSON.parse(root.text).Pages.Pages;
  return order.map(id => {
    const file = profile.json.find(f => f.name.endsWith(`/Profiles/${id.toUpperCase()}/manifest.json`));
    const page = JSON.parse(file.text);
    return { name: page.Name, controllers: page.Controllers };
  });
}
/** Pakker ut en zip (lokale filhoder etter hverandre) -> { navn: Buffer } */
function unzip(buffer) {
  const out = {};
  let at = 0;
  while (buffer.readUInt32LE(at) === 0x04034B50) {
    const method = buffer.readUInt16LE(at + 8), size = buffer.readUInt32LE(at + 18), nameLen = buffer.readUInt16LE(at + 26), extra = buffer.readUInt16LE(at + 28);
    const name = buffer.slice(at + 30, at + 30 + nameLen).toString('utf8');
    const body = buffer.slice(at + 30 + nameLen + extra, at + 30 + nameLen + extra + size);
    if (!name.endsWith('/')) out[name] = method === 8 ? zlib.inflateRawSync(body) : body;
    at += 30 + nameLen + extra + size;
  }
  return out;
}

// ---------------------------------------------------------------- vis / skjul en profilside på en enhet
const shown = new Map();          // `${device}` -> [{ context, action, settings, controller, coordinates }]
function show(profileName, pageNo, device) {
  hide(device);
  const page = pagesOf(byName(profileName))[pageNo - 1];
  const list = [];
  for (const controller of page.controllers) {
    for (const [coord, a] of Object.entries(controller.Actions)) {
      const [column, row] = coord.split(',').map(Number);
      const item = { context: `${device}/${pageNo}/${controller.Type[0]}${coord}`, action: a.UUID, settings: a.Settings, controller: controller.Type, coordinates: { column, row } };
      list.push(item);
      ws({ event: 'willAppear', action: item.action, context: item.context, device, payload: { settings: item.settings, coordinates: item.coordinates, controller: item.controller } });
    }
  }
  shown.set(device, list);
  return {
    key: (column, row) => list.find(i => i.controller === 'Keypad' && i.coordinates.column === column && i.coordinates.row === row),
    dial: n => list.find(i => i.controller === 'Encoder' && i.coordinates.column === n),
    slots: () => list.filter(i => i.action.endsWith('.slot')).sort((a, b) => a.coordinates.row - b.coordinates.row || a.coordinates.column - b.coordinates.column),
  };
}
function hide(device) {
  for (const item of shown.get(device) || []) ws({ event: 'willDisappear', action: item.action, context: item.context, device, payload: { settings: item.settings, coordinates: item.coordinates, controller: item.controller } });
  shown.delete(device);
}
const send = (event, item, device, extra = {}) => ws({ event, action: item.action, context: item.context, device, payload: { settings: item.settings, coordinates: item.coordinates, controller: item.controller, ...extra } });
const click = (item, device) => { send('keyDown', item, device); send('keyUp', item, device); };
/** Adressene plass-knappene viser, i leseretning («Page *.201» -> «*.201», «Group 3» -> «3», feature -> navnet). */
const slotAddrs = page => {
  const lines = lastWatch().split('\n').slice(1).map(l => l.split('\t'));
  return page.slots().map(s => {
    const t = texts(s.context);
    return t.length ? t.join('|') : '';
  });
};
const executorState = (addr, real, name, fn, active = 0, { master = '100%', cue = '1 [CUE]', prev = '', next = '', loaded = 0 } = {}) =>
  deck(`p\tp|${addr}\t1\tExecutor\t${name}\t${active}\t\t${fn}\t${real}\tSequence\t101\t${cue}\t${master}\t${prev}\t${next}\t${loaded}`);
/** Teksten på cue-linjene på en executor-flis, ovenfra og ned: { 63: forrige, 85: den som står, 107: neste } */
const cueRows = ctx => Object.fromEntries([...lastImage(ctx).matchAll(/<text x="12" y="(63|85|107)"[^>]*>([^<]*)<\/text>/g)].map(m => [m[1], m[2]]));
const poolState = (addr, cls, name) => deck(`p\tp|${addr}\t1\t${cls}\t${name}\t0\t`);
const emptyState = addr => deck(`p\tp|${addr}\t0\t\t\t0\t`);
const has = (...ids) => ids.every(id => watched().includes(id));
const range = (prefix, from, n) => Array.from({ length: n }, (_, i) => `p|${prefix}${from + i}`);

(async () => {
  await sleep(20);
  deck('MD-HERE\t31\tlm-test\tTestshow\tonPC');
  deck('a\tgen1\t31');

  // ---------- 1) filene
  {
    check('fem profiler bygges: Plus, 15, XL, Neo og Mini', profiles.map(p => p.name.replace('.streamDeckProfile', '')).join(',') === 'CueDeck Plus,CueDeck 15,CueDeck XL,CueDeck Neo,CueDeck Mini', profiles.map(p => p.name).join(','));
    const declared = new Map(manifest.Actions.map(a => [a.UUID, a]));
    const problems = [];
    for (const profile of profiles) {
      const files = unzip(profile.data);
      const names = Object.keys(files);
      const pkg = JSON.parse(files['package.json'] || '{}');
      const rootName = names.find(n => /^Profiles\/[0-9A-F-]{36}\.sdProfile\/manifest\.json$/.test(n));
      if (!rootName) { problems.push(`${profile.name}: mangler rot-manifest`); continue; }
      const root = JSON.parse(files[rootName]);
      if (pkg.DeviceModel !== root.Device.Model || !pkg.RequiredPlugins.includes(manifest.UUID)) problems.push(`${profile.name}: package.json stemmer ikke`);
      if (root.Pages.Default !== root.Pages.Pages[0]) problems.push(`${profile.name}: Default er ikke første side`);
      for (const id of root.Pages.Pages) {
        const pageName = rootName.replace('manifest.json', `Profiles/${id.toUpperCase()}/manifest.json`);
        if (!files[pageName]) { problems.push(`${profile.name}: mangler side ${id}`); continue; }
        for (const controller of JSON.parse(files[pageName]).Controllers) {
          for (const [coord, a] of Object.entries(controller.Actions)) {
            // Stream Decks egne sidetaster (på XL): ikke våre handlinger, men skal ha Stream Decks egen Plugin-blokk
            if (/^com\.elgato\.streamdeck\.page\.(next|previous)$/.test(a.UUID)) {
              if (a.Plugin.UUID !== 'com.elgato.streamdeck.page' || controller.Type !== 'Keypad') problems.push(`${profile.name}: feil sidetast på ${coord}`);
              continue;
            }
            const d = declared.get(a.UUID);
            if (!d) problems.push(`${profile.name}: ukjent handling ${a.UUID}`);
            else if (!d.Controllers.includes(controller.Type)) problems.push(`${profile.name}: ${a.UUID} på ${controller.Type} ${coord}`);
            if (a.Plugin.UUID !== manifest.UUID || a.Plugin.Version !== manifest.Version) problems.push(`${profile.name}: feil Plugin-blokk på ${coord}`);
            if (!/^\d+,\d+$/.test(coord)) problems.push(`${profile.name}: rar plassering ${coord}`);
          }
        }
      }
      const all = Object.values(files).map(b => b.toString('utf8')).join('\n');
      const personal = /[A-Za-z]:[\\/]+Users/i.exec(all);
      if (personal) problems.push(`${profile.name}: inneholder «${personal[0]}»`);
    }
    check('zip-filene: rot-manifest, alle sider, bare handlinger som finnes i manifest.json, ingenting personlig', problems.length === 0, problems.join(' ; '));
    check('sidene: Plus = Encoder, Playbacks, Sequences, Groups, Pools · 15 = én side',
      pagesOf(byName('CueDeck Plus')).map(p => p.name).join(',') === 'Encoder,Playbacks,Sequences,Groups,Pools' && pagesOf(byName('CueDeck 15')).length === 1,
      pagesOf(byName('CueDeck Plus')).map(p => p.name).join(','));
  }

  // ---------- 2) 15 taster: modusraden
  {
    const p = show('CueDeck 15', 1, 'D15');
    const [mPlay, mSeq, mGrp, mPool] = [0, 1, 2, 3].map(c => p.key(c, 0));
    check('15: ti plass-knapper under modusraden', p.slots().length === 10 && p.slots().every(s => s.coordinates.row > 0));
    check('15: Playbacks er valgt fra start (øverst til venstre) og lyser alene', isLit(mPlay.context) && ![mSeq, mGrp, mPool].some(m => isLit(m.context)));
    check('15: modustastene viser navnet sitt', texts(mPlay.context)[0] === 'Playbacks' && texts(mSeq.context)[0] === 'Sequences' && texts(mGrp.context)[0] === 'Groups' && texts(mPool.context)[0] === 'Color', [mPlay, mSeq, mGrp, mPool].map(m => texts(m.context).join('/')).join(' · '));
    check('15: plassene ber om executor 201–210 på aktiv side', has(...range('Page *.', 201, 10)), watched().filter(w => w.startsWith('p|')).join(' '));

    const s = p.slots();
    executorState('Page *.201', 'Page 1.201', 'INTRO', 'Go+', 1);
    emptyState('Page *.202');
    executorState('Page *.201', 'Page 1.201', 'INTRO', 'Go+', 1, { cue: '1 [BLUE]', prev: '3 [END]', next: '2 [UP]' });
    executorState('Page *.204', 'Page 1.204', 'HIT LEFT', 'Flash', 0, { master: '0%', cue: '2 OUT', prev: '1 [DOWN]', next: '1 [DOWN]' });
    executorState('Page *.205', 'Page 1.205', 'ONE CUE', 'Flash');                       // ingen naboer: én cue, eller eldre MA3-plugin
    const svg201 = lastImage(s[0].context), svg204 = lastImage(s[3].context);
    check('15: executor tegnes som MA3-flis (201, navn, MST 100%, tastefunksjon)', ['201', 'INTRO', 'MST 100%', 'Go+'].every(t => texts(s[0].context).includes(t)), texts(s[0].context).join(' | '));
    check('15: tre cue-linjer – forrige, den som står, neste', JSON.stringify(cueRows(s[0].context)) === JSON.stringify({ 63: '3 [END]', 85: '1 [BLUE]', 107: '2 [UP]' }), JSON.stringify(cueRows(s[0].context)));
    check('15: sekvens som går = blå midtlinje, ingen grønn firkant', svg201.includes('<rect x="6" y="69" width="132" height="22" fill="#0A0A8A"/>') && !svg201.includes('#2FCB5A') && !svg201.includes('#35D07F'));
    check('15: sekvens som står = midtlinjen bare innrammet (2 OUT mellom 1 og 1)', !svg204.includes('#0A0A8A') && svg204.includes('stroke="#6A6A70"') && JSON.stringify(cueRows(s[3].context)) === JSON.stringify({ 63: '1 [DOWN]', 85: '2 OUT', 107: '1 [DOWN]' }), JSON.stringify(cueRows(s[3].context)));
    check('15: uten naboer står cuen alene på midtlinjen', JSON.stringify(cueRows(s[4].context)) === JSON.stringify({ 85: '1 [CUE]' }), JSON.stringify(cueRows(s[4].context)));
    check('15: tom executor = bare nummeret', texts(s[1].context).join('|') === '202', texts(s[1].context).join('|'));
    // rammen følger Appearance-fargen: fargen selv når sekvensen går, dempet når den står; uten Appearance lys grå / grå
    const frameOf = ctx => (lastImage(ctx).match(/<rect x="6" y="6" width="132" height="132" rx="14" fill="none" stroke="(#[0-9A-F]{6})"/) || [])[1];
    const red = '00000000|FF00008B||Bar|0|None';
    const withLook = (active, look) => deck(`p\tp|Page *.206\t1\tExecutor\tRED\t${active}\t${look}\tGo+\tPage 1.206\tSequence\t101\t1 [A]\t100%\t2 [B]\t2 [B]`);
    withLook(0, red);
    const stopped = frameOf(s[5].context);
    withLook(1, red);
    const running = frameOf(s[5].context);
    check('15: rammen følger Appearance: fargen selv (rød) når sekvensen går, dempet rød når den står', running === '#FF0000' && stopped === '#7E0B0B', `${stopped} / ${running}`);
    check('15: uten Appearance er rammen grå, lys grå når sekvensen går', frameOf(s[3].context) === '#555555' && frameOf(s[0].context) === '#CFCFCF', `${frameOf(s[3].context)} / ${frameOf(s[0].context)}`);
    // en lastet cue (Load) står som neste og blinker «Loaded» i rødt, som i MA3
    executorState('Page *.206', 'Page 1.206', 'LOAD', 'Go+', 1, { cue: '2 [B]', prev: '1 [A]', next: '4 [D]', loaded: 1 });
    const seen = new Set();
    for (let i = 0; i < 12; i++) { await sleep(150); seen.add(lastImage(s[5].context).includes('>Loaded<') ? 'Loaded' : cueRows(s[5].context)[107]); }
    check('15: lastet cue blinker mellom cuens navn og rødt «Loaded» på linjen for neste cue', seen.has('Loaded') && seen.has('4 [D]') && seen.size === 2 && /fill="#E0241C"[^>]*>Loaded</.test(sent.filter(x => x.event === 'setImage' && x.context === s[5].context).map(x => Buffer.from(x.payload.image.split(',')[1], 'base64').toString('utf8')).filter(t => t.includes('>Loaded<')).pop() || ''), [...seen].join(' / '));
    executorState('Page *.206', 'Page 1.206', 'LOAD', 'Go+', 1, { cue: '4 [D]', prev: '2 [B]', next: '5 [E]' });
    await sleep(700);
    const imagesBefore = sent.filter(x => x.event === 'setImage' && x.context === s[5].context).length;
    await sleep(700);
    check('15: etter Go+ er «Loaded» borte, og blinkingen stopper', !lastImage(s[5].context).includes('>Loaded<') && cueRows(s[5].context)[107] === '5 [E]' && sent.filter(x => x.event === 'setImage' && x.context === s[5].context).length === imagesBefore);
    emptyState('Page *.206');
    let before = commands().length;
    click(s[0], 'D15');
    check('15: trykk gjør det tasten er satt til i MA3, på den ekte siden (Go+ Page 1.201)', commands().slice(before).join(' | ') === 'Go+ Page 1.201', commands().slice(before).join(' | '));
    before = commands().length;
    send('keyDown', s[3], 'D15');
    const down = commands().slice(before).join(' | ');
    send('keyUp', s[3], 'D15');
    check('15: Flash-executor er på mens tasten holdes', down === 'Flash Page 1.204' && commands().slice(before).join(' | ') === 'Flash Page 1.204 | Flash Off Page 1.204', commands().slice(before).join(' | '));
    // tastens egen innstilling «Press» går foran det executoren er satt til i MA3
    s[3].settings = { press: 'Go+' };
    send('didReceiveSettings', s[3], 'D15');
    before = commands().length;
    click(s[3], 'D15');
    check('15: plass med eget trykk «Go+» på en Flash-executor sender Go+ (og tasten viser Go+)', commands().slice(before).join(' | ') === 'Go+ Page 1.204' && texts(s[3].context).includes('Go+') && !texts(s[3].context).includes('Flash'), `${commands().slice(before).join(' | ')} / ${texts(s[3].context).join('|')}`);
    s[3].settings = {};
    send('didReceiveSettings', s[3], 'D15');
    check('15: uten eget trykk er executoren tilbake på det MA3 sier (Flash)', texts(s[3].context).includes('Flash'));
    before = commands().length;
    const a0 = alerts(s[1].context);
    click(s[1], 'D15');
    check('15: tom executor sender ingenting (varsel på tasten)', commands().length === before && alerts(s[1].context) === a0 + 1);

    click(mSeq, 'D15');
    check('15: trykk på Sequences -> den lyser, Playbacks slukker', isLit(mSeq.context) && !isLit(mPlay.context));
    check('15: plassene viser Sequence 1–10', has(...range('Sequence ', 1, 10)) && !has('p|Page *.201'));
    poolState('Sequence 1', 'Sequence', 'Default');
    before = commands().length;
    click(s[0], 'D15');
    check('15: trykk på en sekvens = Go+', commands().slice(before)[0] === 'Go+ Sequence 1', commands().slice(before).join(' | '));
    await sleep(700);                                          // forbi «langt trykk = Off»
    s[0].settings = { press: 'Flash' };
    send('didReceiveSettings', s[0], 'D15');
    before = commands().length;
    send('keyDown', s[0], 'D15');
    const heldSeq = commands().slice(before).join(' | ');
    send('keyUp', s[0], 'D15');
    check('15: plass med eget trykk «Flash» på en sekvens: på mens tasten holdes, og «Flash» står på tasten', heldSeq === 'Flash Sequence 1' && commands().slice(before).join(' | ') === 'Flash Sequence 1 | Flash Off Sequence 1' && texts(s[0].context).includes('Flash'), `${commands().slice(before).join(' | ')} / ${texts(s[0].context).join('|')}`);
    s[0].settings = { press: 'Toggle' };
    send('didReceiveSettings', s[0], 'D15');
    before = commands().length;
    click(s[0], 'D15');
    await sleep(700);
    check('15: eget trykk «Toggle»: én kommando, ikke Off ved langt trykk', commands().slice(before).join(' | ') === 'Toggle Sequence 1', commands().slice(before).join(' | '));
    s[0].settings = {};
    send('didReceiveSettings', s[0], 'D15');

    click(mGrp, 'D15');
    poolState('Group 3', 'Group', 'Beam');
    before = commands().length;
    click(s[2], 'D15');
    check('15: Groups -> Group 1–10, trykk velger gruppen', has(...range('Group ', 1, 10)) && commands().slice(before).join(' | ') === 'Group 3' && texts(s[2].context).includes('Beam'), commands().slice(before).join(' | '));

    click(mPool, 'D15');
    check('15: Pools -> fargepresets 4.1–4.10, tasten viser «Color» og «1 / 5»', has(...range('Preset 4.', 1, 10)) && texts(mPool.context).join('|') === 'Color|1 / 5' && isLit(mPool.context), texts(mPool.context).join('|'));
    // presets uten Appearance tegnes ut fra innholdet, som i MA3s pool-vindu: en sirkel i fargen over navnet
    deck('p\tp|Preset 4.3\t1\tPreset\tRED\t0\t\tFF0000');
    deck('p\tp|Preset 4.4\t1\tPreset\tSPLIT\t0\t\tFFFFFF;FF0000');
    deck('p\tp|Preset 4.5\t1\tPreset\tFULL\t0\t\tD100');
    deck('p\tp|Preset 4.6\t1\tPreset\tLOOK\t0\t00FF00FF|FFFFFFFF||Bar|0|None\tFF0000');
    deck('p\tp|Preset 4.7\t1\tPreset\tDOWN\t0\t\t');
    check('15: fargepreset uten Appearance = sirkel i presetens farge, med navnet under', /<circle cx="72" cy="[\d.]+" r="[\d.]+" fill="#FF0000"\/>/.test(lastImage(s[2].context)) && texts(s[2].context).includes('RED'), texts(s[2].context).join('|'));
    check('15: preset med flere steg = ett felt per steg', (lastImage(s[3].context).match(/<path d="M72,/g) || []).length === 2 && lastImage(s[3].context).includes('fill="#FFFFFF"') && lastImage(s[3].context).includes('fill="#FF0000"'));
    check('15: dimmerpreset = hvit sirkel ved 100 %', /<circle cx="72" cy="[\d.]+" r="[\d.]+" fill="#FFFFFF"\/>/.test(lastImage(s[4].context)));
    check('15: en preset med egen Appearance bruker den (hel farget flis, ingen sirkel)', !lastImage(s[5].context).includes('<circle') && lastImage(s[5].context).includes('fill="#00FF00"'));
    check('15: en preset uten farge i innholdet (posisjon) er som før: bare navnet', !lastImage(s[6].context).includes('<circle') && texts(s[6].context).includes('DOWN'));
    click(mPool, 'D15');
    check('15: nytt trykk på den valgte Pools-tasten -> neste pool (Position 2.1–2.10)', has(...range('Preset 2.', 1, 10)) && texts(mPool.context).join('|') === 'Position|2 / 5', texts(mPool.context).join('|'));
    click(mGrp, 'D15');
    click(mPool, 'D15');
    check('15: tilbake til Pools fra en annen modus husker poolen (Position), blar ikke videre', texts(mPool.context).join('|') === 'Position|2 / 5' && has('p|Preset 2.1'), texts(mPool.context).join('|'));

    // siden forsvinner og kommer tilbake (bytte av profil / side i Stream Deck)
    const again = show('CueDeck 15', 1, 'D15');
    check('15: etter sidebytte i Stream Deck er samme modus valgt (Pools på Position)', isLit(again.key(3, 0).context) && !isLit(again.key(0, 0).context) && texts(again.key(3, 0).context).join('|') === 'Position|2 / 5' && has('p|Preset 2.1'),
      `${texts(again.key(3, 0).context).join('|')} lit=${isLit(again.key(3, 0).context)}`);
  }

  // ---------- 3) Stream Deck +
  {
    let p = show('CueDeck Plus', 1, 'DPLUS');
    check('Plus/Encoder: sju feature-taster + tilkobling, fire encodere som følger MA3 (@1/4 … @4/4)',
      has('g|Dimmer', 'g|Position', 'g|Gobo', 'g|Color', 'g|Beam', 'g|Focus', 'g|Control', 'e|@1/4', 'e|@2/4', 'e|@3/4', 'e|@4/4') && p.key(3, 1).action.endsWith('.connection'), watched().filter(w => /^[ge]\|/.test(w)).join(' '));

    // feature-tasten: velger gruppen – og blar side («Gobo 1 of 2») når gruppen alt er aktiv. Hjulene: underfunksjoner.
    {
      const gobo = shown.get('DPLUS').find(i => i.settings?.group === 'Gobo');
      const out = () => udpOut.filter(x => /^[GBF]\t/.test(x));
      const stripTexts = item => { const c = sent.filter(x => x.event === 'setFeedback' && x.context === item.context).pop()?.payload.canvas; return c ? [...Buffer.from(String(c).split(',')[1], 'base64').toString('utf8').matchAll(/>([^<]+)<\/text>/g)].map(m => m[1]) : []; };
      deck('g\tg|Gobo\t0\t1\t\t');
      let b = out().length;
      click(gobo, 'DPLUS');
      check('Plus/Encoder: feature-tast som ikke er aktiv -> velger gruppen, og viser ingen side', out().slice(b).join(' | ') === 'G\tGobo' && texts(gobo.context).join('|') === 'Gobo', `${out().slice(b).join(' | ')} / ${texts(gobo.context).join('|')}`);
      deck('g\tg|Gobo\t1\t1\t1\t2');
      check('Plus/Encoder: aktiv gruppe med to sider viser «1/2» under navnet', texts(gobo.context).join('|') === 'Gobo|1/2', texts(gobo.context).join('|'));
      b = out().length;
      click(gobo, 'DPLUS');
      check('Plus/Encoder: nytt trykk på den aktive feature-tasten blar til neste side', out().slice(b).join(' | ') === 'B\tnext', out().slice(b).join(' | '));
      deck('g\tg|Gobo\t1\t1\t2\t2');
      check('Plus/Encoder: tasten følger med til «2/2»', texts(gobo.context).join('|') === 'Gobo|2/2', texts(gobo.context).join('|'));
      deck('g\tg|Gobo\t1\t1\t1\t1');
      b = out().length;
      click(gobo, 'DPLUS');
      check('Plus/Encoder: aktiv gruppe med én side: ingen sidevisning, trykk velger gruppen som før', out().slice(b).join(' | ') === 'G\tGobo' && texts(gobo.context).join('|') === 'Gobo', `${out().slice(b).join(' | ')} / ${texts(gobo.context).join('|')}`);

      const d = p.dial(0), d2 = p.dial(1), d4 = p.dial(3);
      deck('e\te|@1/4\tGobo1\t4.9\t\t6\t0\t2\tOff\tG1\t1\t5\tG1\tgobo 1 2\t0.9\t6.3');
      check('Plus/Encoder: hjul med underfunksjoner viser kort navn, «1/5», feltet verdien står i og siden', stripTexts(d).join('|') === '0.9|G1|1/5|gobo 1 2|1/2', stripTexts(d).join('|'));
      b = out().length;
      send('dialDown', d, 'DPLUS'); send('dialUp', d, 'DPLUS');
      check('Plus/Encoder: rent trykk på hjulet = neste underfunksjon (F … next), ikke sidebytte', out().slice(b).join(' | ') === 'F\t@1/4\tnext', out().slice(b).join(' | '));
      deck('e\te|@1/4\tGobo1\t4.9\t\t6\t0\t2\tOff\tG1\t3\t5\tWheel Spin\t\t\t');
      check('Plus/Encoder: valgt funksjon står under navnet; verdien utenfor funksjonen = tom ring («–»)', stripTexts(d).join('|') === '–|G1|3/5|Wheel Spin|1/2', stripTexts(d).join('|'));
      deck('e\te|@1/4\tGobo1\t85.1\t\t6\t0\t2\tOff\tG1\t3\t5\tWheel Spin\tCW fast\t0.8\t38.0');
      check('Plus/Encoder: inne i funksjonen: verdien i ringen, feltet nederst', stripTexts(d).join('|') === '0.8|G1|3/5|Wheel Spin|CW fast', stripTexts(d).join('|'));
      b = out().length;
      send('dialDown', d, 'DPLUS'); send('dialRotate', d, 'DPLUS', { ticks: 1, pressed: true }); send('dialUp', d, 'DPLUS');
      check('Plus/Encoder: hold + vri (finjustering) bytter ikke funksjon', out().slice(b).length === 0, out().slice(b).join(' | '));
      deck('e\te|@4/4\tAnimationWheel1\t10.0\t\t6\t0\t2\tOff\tAnim1\t\t\t\t\t\t');
      check('Plus/Encoder: hjul uten underfunksjoner er som før, med MA3s korte navn (Anim1)', stripTexts(d4).join('|') === '10%|Anim1|1/2', stripTexts(d4).join('|'));
      b = out().length;
      send('dialDown', d4, 'DPLUS'); send('dialUp', d4, 'DPLUS');
      check('Plus/Encoder: trykk på et hjul uten underfunksjoner gjør ingenting', out().slice(b).length === 0, out().slice(b).join(' | '));
      send('touchTap', d4, 'DPLUS', { hold: false });
      check('Plus/Encoder: trykk på stripen blar fortsatt side', out().slice(b).join(' | ') === 'B\tnext', out().slice(b).join(' | '));
      deck('e\te|@2/4\tDimmer\t50.0\t\t6\t0\t1\tOff');
      check('Plus/Encoder: svar uten de nye feltene (eldre MA3-plugin) tegnes som før', stripTexts(d2).join('|') === '50%|Dimmer', stripTexts(d2).join('|'));
      // MA3 forkorter Pan til «P»: én bokstav for et vanlig ord vises ikke – men «R» for ColorRGB_R gjør det
      deck('e\te|@2/4\tPan\t75.0\t135.0\t6\t0\t1\tOff\tP');
      deck('e\te|@3/4\tColorRGB_R\t100.0\t\t6\t0\t1\tOff\tR');
      check('Plus/Encoder: «Pan» (ikke MA3s «P») og «R» (ikke «ColorRGB_R») på flisen', stripTexts(d2).join('|') === '135|Pan' && stripTexts(p.dial(2)).join('|') === '100%|R', `${stripTexts(d2).join('|')} / ${stripTexts(p.dial(2)).join('|')}`);
      await sleep(200);
    }

    p = show('CueDeck Plus', 2, 'DPLUS');
    const s = p.slots();
    check('Plus/Playbacks: øverste rad 101–104, nederste 201–204 (eget startområde per rad)', has(...range('Page 1.', 101, 4), ...range('Page 1.', 201, 4)), watched().filter(w => w.startsWith('p|Page')).join(' '));
    check('Plus/Playbacks: hjulene er faderne 201–204', has('f|Page 1.201', 'f|Page 1.202', 'f|Page 1.203', 'f|Page 1.204'));

    // faderen: hold hjulet inne + vri = velg cue, slipp = Load
    {
      const d = p.dial(0), d2 = p.dial(1);
      const strip = () => { const c = sent.filter(x => x.event === 'setFeedback' && x.context === d.context).pop()?.payload.canvas; return c ? Buffer.from(String(c).split(',')[1], 'base64').toString('utf8') : ''; };
      const stripTexts = () => [...strip().matchAll(/>([^<]+)<\/text>/g)].map(m => m[1]);
      check('Plus/fader: ber om cue-listen til executoren', has('c|Page 1.201'));
      deck('f\tf|Page 1.201\t80.0\tINTRO\t\t80%\tSequence');
      deck('c\tc|Page 1.201\t1\t101\tINTRO\t2\t\t1=Open;2=Build;3=Drop;4=End');
      let b = commands().length;
      send('dialDown', d, 'DPLUS');
      send('dialRotate', d, 'DPLUS', { ticks: 1, pressed: true });
      check('Plus/fader: hold + vri viser cue-valget (før, valgt, etter) og rører ikke nivået', stripTexts().join('|') === 'LOAD CUE|INTRO|2 Build|3 Drop|4 End' && commands().length === b, stripTexts().join('|'));
      send('dialRotate', d, 'DPLUS', { ticks: 1, pressed: true });
      send('dialUp', d, 'DPLUS');
      check('Plus/fader: slipp = Load den valgte cuen (4), og faderen slås ikke av', commands().slice(b).join(' | ') === 'Load Sequence 101 Cue 4', commands().slice(b).join(' | '));
      check('Plus/fader: stripen er tilbake på knotten – navnet, og under det cuen før, den som går (blå) og neste',
        stripTexts().join('|') === '80%|INTRO|1 Open|2 Build|3 Drop' && strip().includes('fill="#0A0A8A"'), stripTexts().join('|'));
      deck('c\tc|Page 1.201\t0\t101\tINTRO\t\t\t1=Open;2=Build;3=Drop;4=End');
      check('Plus/fader: står sekvensen stille, vises siste cue innrammet med første cue som neste (som MA3)',
        stripTexts().join('|') === '80%|INTRO|3 Drop|4 End|1 Open' && !strip().includes('#0A0A8A') && strip().includes('stroke="#6A6A70"'), stripTexts().join('|'));
      // en lastet cue: står som neste under navnet og blinker «Loaded»
      deck('c\tc|Page 1.201\t1\t101\tINTRO\t2\t\t1=Open;2=Build;3=Drop;4=End\t4');
      const stripSeen = new Set();
      for (let i = 0; i < 12; i++) { await sleep(150); stripSeen.add(stripTexts().slice(-1)[0]); }
      check('Plus/fader: lastet cue (4) står som neste under navnet og blinker «Loaded»', stripSeen.has('Loaded') && stripSeen.has('4 End') && stripSeen.size === 2, [...stripSeen].join(' / '));
      deck('c\tc|Page 1.201\t1\t101\tINTRO\t2\t\t1=Open;2=Build;3=Drop;4=End');
      await sleep(700);
      b = commands().length;
      send('dialDown', d, 'DPLUS'); send('dialUp', d, 'DPLUS');
      check('Plus/fader: rent trykk = av, sendt når hjulet slippes', commands().slice(b).join(' | ') === 'FaderMaster Page 1.201 At 0.0', commands().slice(b).join(' | '));
      await sleep(200);
      b = commands().length;
      send('dialRotate', d, 'DPLUS', { ticks: 2, pressed: false });
      check('Plus/fader: vri uten å holde = nivå', commands().slice(b).join(' | ') === 'FaderMaster Page 1.201 At 4.0', commands().slice(b).join(' | '));
      // en fader uten sekvens (ingen cuer): hold + vri endrer nivået som før, og slipp slår ikke av
      deck('f\tf|Page 1.202\t50.0\tSPD\t\t108 B\tMasterSpeed');
      b = commands().length;
      send('dialDown', d2, 'DPLUS'); send('dialRotate', d2, 'DPLUS', { ticks: 1, pressed: true }); send('dialUp', d2, 'DPLUS');
      check('Plus/fader: uten cuer endrer hold + vri nivået', commands().slice(b).join(' | ') === 'FaderMaster Page 1.202 At 52.0', commands().slice(b).join(' | '));
      // innstillingen «Go to a cue at once»
      d.settings = { ...d.settings, hold: 'goto' };
      send('didReceiveSettings', d, 'DPLUS');
      b = commands().length;
      send('dialDown', d, 'DPLUS'); send('dialRotate', d, 'DPLUS', { ticks: -1, pressed: true }); send('dialUp', d, 'DPLUS');
      check('Plus/fader: med «Go to a cue at once» sendes Goto', commands().slice(b).join(' | ') === 'Goto Sequence 101 Cue 1' && !strip().includes('GO TO CUE'), commands().slice(b).join(' | '));
      d.settings = { ...d.settings, hold: 'off' };
      send('didReceiveSettings', d, 'DPLUS');
      await sleep(200);
      b = commands().length;
      send('dialDown', d, 'DPLUS'); send('dialRotate', d, 'DPLUS', { ticks: 1, pressed: true }); send('dialUp', d, 'DPLUS');
      check('Plus/fader: med «Nothing» endrer hold + vri bare nivået, og cuene vises fortsatt under navnet',
        commands().slice(b).join(' | ') === 'FaderMaster Page 1.201 At 82.0' && has('c|Page 1.201') && stripTexts().slice(1).join('|') === 'INTRO|1 Open|2 Build|3 Drop', `${commands().slice(b).join(' | ')} / ${stripTexts().join('|')}`);
      const speedStrip = Buffer.from(String(sent.filter(x => x.event === 'setFeedback' && x.context === d2.context).pop().payload.canvas).split(',')[1], 'base64').toString('utf8');
      check('Plus/fader: uten sekvens er stripen som før (navn + SPEED)', speedStrip.includes('>SPEED<') && speedStrip.includes('>SPD<'));
      await sleep(200);
    }
    executorState('Page 1.202', 'Page 1.202', 'WASH', 'Toggle');
    let before = commands().length;
    click(s[5], 'DPLUS');
    check('Plus/Playbacks: tast 2 i nederste rad er executor 202 (Toggle Page 1.202)', commands().slice(before).join(' | ') === 'Toggle Page 1.202', commands().slice(before).join(' | '));
    check('Plus/Playbacks: 15-tasteren følger fortsatt sin egen modustast, ikke Plus-siden', has('p|Preset 2.1', 'p|Preset 2.10'));

    // brukeren flytter startområdet: bare første tast på raden endres
    const first = s[4];
    first.settings = { source: 'Flash Page 1.291' };
    send('didReceiveSettings', first, 'DPLUS');
    check('Plus/Playbacks: nytt startnummer på første tast flytter hele raden (291–294), den andre raden står', has(...range('Page 1.', 291, 4), ...range('Page 1.', 101, 4)) && !has('p|Page 1.201'), watched().filter(w => w.startsWith('p|Page')).join(' '));
    executorState('Page 1.292', 'Page 1.292', 'BUMP', 'Go+');
    before = commands().length;
    send('keyDown', s[5], 'DPLUS');
    send('keyUp', s[5], 'DPLUS');
    check('Plus/Playbacks: «Flash» foran overstyrer tastefunksjonen (Flash … / Flash Off …)', commands().slice(before).join(' | ') === 'Flash Page 1.292 | Flash Off Page 1.292', commands().slice(before).join(' | '));
    first.settings = { source: 'Banana 7' };
    send('didReceiveSettings', first, 'DPLUS');
    check('Plus/Playbacks: uforståelig kilde sier «Unknown source» på tasten', texts(first.context).join(' ') === 'Unknown source', texts(first.context).join(' '));

    p = show('CueDeck Plus', 3, 'DPLUS');
    check('Plus/Sequences: åtte plasser = Sequence 1–8, tre cue-velgere', has(...range('Sequence ', 1, 8), 'c|Sequence 1', 'c|Sequence 2', 'c|Sequence 3') && !has('p|Sequence 9'));
    send('dialRotate', p.dial(3), 'DPLUS', { ticks: 1, pressed: true });
    check('Plus/Sequences: hold + vri på hjul 4 blar videre (Sequence 9–16)', has(...range('Sequence ', 9, 8)) && !has('p|Sequence 1'));
    check('Plus/Sequences: 15-tasteren er urørt av hjulet på Plus', has('p|Preset 2.1'));

    p = show('CueDeck Plus', 4, 'DPLUS');
    check('Plus/Groups: Group 1–8, tre encodere (@1/3 …)', has(...range('Group ', 1, 8), 'e|@1/3', 'e|@2/3', 'e|@3/3'));

    p = show('CueDeck Plus', 5, 'DPLUS');
    check('Plus/Pools: starter på Color (Preset 4.1–4.8)', has(...range('Preset 4.', 1, 8)));
    send('dialRotate', p.dial(3), 'DPLUS', { ticks: 1, pressed: false });
    check('Plus/Pools: vri hjul 4 -> Position (Preset 2.1–2.8), fargene er borte', has(...range('Preset 2.', 1, 8)) && !has('p|Preset 4.1'), watched().filter(w => w.startsWith('p|Preset')).join(' '));
  }

  // ---------- 4) en enhet uten eget sidehjul følger det som sist ble brukt (som før)
  {
    hide('D15');
    const p = show('CueDeck Plus', 5, 'DPLUS');
    check('Plus/Pools: siden kommer tilbake der hjulet sto (Position)', has('p|Preset 2.1') && !has('p|Preset 4.1'), watched().filter(w => w.startsWith('p|Preset')).slice(0, 3).join(' '));
    send('dialRotate', p.dial(3), 'DPLUS', { ticks: 1, pressed: false });          // Position -> Gobo
    for (let c = 0; c < 3; c++) ws({ event: 'willAppear', action: 'app.cuedeck.slot', context: `X${c}`, device: 'DX', payload: { settings: {}, coordinates: { column: c, row: 0 }, controller: 'Keypad' } });
    check('enhet uten hjul/modustast: plassene følger hjulet på en annen enhet (Gobo 3.1–3.3)', texts('X0').includes('3.1') && texts('X2').includes('3.3'), `${texts('X0').join('|')} ${texts('X2').join('|')}`);
  }

  // ---------- 5) små taster (72 px): større tekst og færre linjer – etter enhetstypen, eller innstillingen «Key text»
  {
    ws({ event: 'deviceDidConnect', device: 'SMALL', deviceInfo: { type: 0, size: { columns: 5, rows: 3 } } });
    ws({ event: 'deviceDidConnect', device: 'BIGKEYS', deviceInfo: { type: 7, size: { columns: 4, rows: 2 } } });
    const slotOn = (ctx, device, source) => ws({ event: 'willAppear', action: 'app.cuedeck.slot', context: ctx, device, payload: { settings: { source }, coordinates: { column: 0, row: 0 }, controller: 'Keypad' } });
    slotOn('small-x', 'SMALL', 'Page 1.201'); slotOn('plus-x', 'BIGKEYS', 'Page 1.201');
    slotOn('small-g', 'SMALL', 'Group 3'); slotOn('plus-g', 'BIGKEYS', 'Group 3');
    executorState('Page 1.201', 'Page 1.201', 'INTRO', 'Go+', 1, { cue: '1 [BLUE]', prev: '3 [END]', next: '2 [UP]' });
    poolState('Group 3', 'Group', 'Beams');
    const fontSizes = ctx => [...lastImage(ctx).matchAll(/font-size="(\d+)"/g)].map(m => Number(m[1]));
    const bigTile = 'INTRO|1 [BLUE]|2 [UP]|100%|Go+';
    check('små taster: executor-flisen har fire store linjer (navn, cue, neste, nivå) – ingen under 19 px', Math.min(...fontSizes('small-x')) >= 19 && texts('small-x').join('|') === bigTile, `${texts('small-x').join('|')} / min ${Math.min(...fontSizes('small-x'))}`);
    check('store taster (Stream Deck +): flisen er uendret, med cuen før og «MST»', texts('plus-x').includes('3 [END]') && texts('plus-x').includes('MST 100%') && Math.min(...fontSizes('plus-x')) === 13, `${texts('plus-x').join('|')} / min ${Math.min(...fontSizes('plus-x'))}`);
    check('små taster: nummer og navn på pool-taster er større', Math.min(...fontSizes('small-g')) > Math.min(...fontSizes('plus-g')) && Math.max(...fontSizes('small-g')) > Math.max(...fontSizes('plus-g')), `${fontSizes('small-g')} / ${fontSizes('plus-g')}`);
    const setTextSize = textSize => ws({ event: 'sendToPlugin', action: 'app.cuedeck.connection', context: 'conn', payload: { textSize } });
    setTextSize('normal');
    check('«Normal on every deck»: også den lille decken får vanlig flis', texts('small-x').includes('MST 100%'), texts('small-x').join('|'));
    setTextSize('large');
    check('«Large on every deck»: også Stream Deck + får store linjer', texts('plus-x').join('|') === bigTile, texts('plus-x').join('|'));
    setTextSize('auto');
    check('«Automatic»: hver deck får sin utgave igjen', texts('small-x').join('|') === bigTile && texts('plus-x').includes('MST 100%'));
  }

  // ---------- 6) XL, Neo og Mini
  {
    hide('D15'); hide('DPLUS');
    let p = show('CueDeck XL', 1, 'DXL');
    check('XL/Playbacks: tre executor-rader 301–308, 201–208 og 101–108 på aktiv side',
      has(...range('Page *.', 301, 8), ...range('Page *.', 201, 8), ...range('Page *.', 101, 8)) && !has('p|Page *.309') && !has('p|Page *.109'), watched().filter(w => w.startsWith('p|Page *')).join(' '));
    const clear = p.key(2, 3);
    check('XL: snarveistasten «Clear» tegner seg selv', texts(clear.context).join('|') === 'Clear', texts(clear.context).join('|'));
    let before = commands().length;
    click(clear, 'DXL');
    check('XL: … og sender kommandoen', commands().slice(before).join(' | ') === 'Clear', commands().slice(before).join(' | '));
    check('XL: sidetasten er Stream Decks egen «neste side»', p.key(6, 3).action === 'com.elgato.streamdeck.page.next' && p.key(7, 3).action.endsWith('.connection'));
    // en Command-tast uten navn tegnes ikke av oss (brukerens egne taster skal se ut som før)
    ws({ event: 'willAppear', action: 'app.cuedeck.command', context: 'own-cmd', device: 'DXL', payload: { settings: { press: 'Macro 640' }, coordinates: { column: 0, row: 0 }, controller: 'Keypad' } });
    check('Command uten navn: ingen tegning fra oss', sent.filter(x => x.event === 'setImage' && x.context === 'own-cmd').length === 0);
    ws({ event: 'didReceiveSettings', action: 'app.cuedeck.command', context: 'own-cmd', device: 'DXL', payload: { settings: { press: 'Macro 640', label: 'Reset' }, coordinates: { column: 0, row: 0 }, controller: 'Keypad' } });
    ws({ event: 'didReceiveSettings', action: 'app.cuedeck.command', context: 'own-cmd', device: 'DXL', payload: { settings: { press: 'Macro 640', label: '' }, coordinates: { column: 0, row: 0 }, controller: 'Keypad' } });
    const own = sent.filter(x => x.event === 'setImage' && x.context === 'own-cmd');
    check('Command: navn tegner tasten, og fjernes navnet går den tilbake til standardbildet', own.length === 2 && !!own[0].payload.image && own[1].payload.image === undefined, String(own.length));
    ws({ event: 'willDisappear', action: 'app.cuedeck.command', context: 'own-cmd', device: 'DXL', payload: { settings: {} } });

    p = show('CueDeck XL', 2, 'DXL');
    check('XL/Pools: Groups er valgt fra start, og de 23 plassene er Group 1–23', has(...range('Group ', 1, 23)) && !has('p|Group 24') && isLit(p.key(0, 0).context), watched().filter(w => w.startsWith('p|Group')).length);
    click(p.key(1, 0), 'DXL');
    check('XL/Pools: trykk på Color -> Preset 4.1–4.23, Color lyser og Groups slukker', has(...range('Preset 4.', 1, 23)) && !has('p|Group 1') && isLit(p.key(1, 0).context) && !isLit(p.key(0, 0).context));
    check('XL/Pools: siste tast er Stream Decks egen «forrige side»', p.key(7, 3).action === 'com.elgato.streamdeck.page.previous');
    hide('DXL');

    p = show('CueDeck Neo', 1, 'DNEO');
    check('Neo/Playbacks: åtte executorer 201–208', has(...range('Page *.', 201, 8)) && !has('p|Page *.209'), watched().filter(w => w.startsWith('p|Page *')).join(' '));
    p = show('CueDeck Neo', 4, 'DNEO');
    check('Neo/Presets: modustast + sju plasser (Color 4.1–4.7)', has(...range('Preset 4.', 1, 7)) && !has('p|Preset 4.8') && texts(p.key(0, 0).context).join('|') === 'Color|1 / 5', texts(p.key(0, 0).context).join('|'));
    p = show('CueDeck Neo', 5, 'DNEO');
    before = commands().length;
    click(p.key(1, 0), 'DNEO');
    check('Neo/Keys: «Go +» tegner seg selv og sender Go+', commands().slice(before).join(' | ') === 'Go+' && texts(p.key(1, 0).context).join('|') === 'Go +', `${commands().slice(before).join(' | ')} / ${texts(p.key(1, 0).context).join('|')}`);
    hide('DNEO');

    p = show('CueDeck Mini', 1, 'DMINI');
    const mode = p.key(0, 0);
    check('Mini: modustast (1 / 8) + fire plasser = executor 201–204', has(...range('Page *.', 201, 4)) && !has('p|Page *.205') && texts(mode.context).join('|') === 'Playbacks|1 / 8', texts(mode.context).join('|'));
    click(mode, 'DMINI');
    check('Mini: trykk på modustasten -> Sequence 1–4 (2 / 8)', has(...range('Sequence ', 1, 4)) && !has('p|Sequence 5') && texts(mode.context).join('|') === 'Sequences|2 / 8', texts(mode.context).join('|'));
    await sleep(300);
  }

  console.log(fails ? `\n${fails} FEILET` : '\nALLE BESTÅTT');
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('KRASJ', e.stack); process.exit(2); });
