// Pakking for kjøpere: RELOAD-stien, «Save to Desktop» og CueDeck.xml. Kjører den ekte plugin.js i en sandkasse
// (falsk Stream Deck-socket, falsk UDP, falsk fs-skriving, falsk child_process – ingenting skrives, ingen porter åpnes).
// Valgfritt argv[2] = plugin-mappe. Uten: en KOPI av plugin-mappen et annet sted, for å vise at ingenting henger på utviklerstien.
const vm = require('vm'), fs = require('fs'), path = require('path'), os = require('os');
const devDir = path.join(__dirname, '..', 'app.cuedeck.sdPlugin');
let pluginDir = process.argv[2], copyBase = null;
if (!pluginDir) {
  const base = copyBase = path.join(os.tmpdir(), 'cuedeck-installed-copy');           // utenfor repoet, ikke i utviklermappen
  fs.rmSync(base, { recursive: true, force: true });
  pluginDir = path.join(base, 'Plugins', 'app.cuedeck.sdPlugin').replace(/\\/g, '/');
  fs.cpSync(devDir, pluginDir, { recursive: true, filter: src => !/[\\/]logs([\\/]|$)/.test(src) && !/MA3Deck\.lua$/.test(src) });
}

const CURRENT = /^const SCRIPT_VERSION = (\d+);/m.exec(fs.readFileSync(path.join(devDir, 'plugin.js'), 'utf8'))[1];
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '   -> ' + detail}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const A = 'app.cuedeck.';

/** Starter en ny plugin-instans i en sandkasse. reg = det «reg query» svarer; dirs = mapper som «finnes». */
function boot({ reg, dirs, failWrite = false, platform = 'win32' }) {
  const sent = [], udpOut = [], written = [], made = [], spawned = [], regCalls = [];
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
  const inPlugin = p => path.resolve(String(p)).toLowerCase().startsWith(path.resolve(pluginDir).toLowerCase());
  const fakeFs = Object.assign({}, fs, {
    appendFileSync() {}, truncateSync() {},
    mkdirSync(p) { if (!inPlugin(p)) made.push(String(p)); },
    writeFileSync(p, data) { if (failWrite) throw new Error('EACCES: permission denied'); written.push({ path: String(p), data: Buffer.from(data) }); },
    existsSync(p) { return inPlugin(p) ? fs.existsSync(p) : dirs.includes(String(p)); },
  });
  const fakeChild = {
    execFile(cmd, args, opts, cb) { regCalls.push([cmd, ...args]); setTimeout(() => (reg === null ? cb(new Error('no reg')) : cb(null, reg)), 0); },
    spawn(cmd, args) { spawned.push([cmd, ...args]); const child = { on() { return child; }, unref() {} }; return child; },
  };
  const fakeOs = Object.assign({}, os, { homedir: () => 'X:\\Home' });
  const fakeRequire = name => (name === 'node:dgram' ? fakeDgram : name === 'node:fs' ? fakeFs : name === 'node:child_process' ? fakeChild
    : name === 'node:os' ? fakeOs : require(name.startsWith('.') ? path.join(pluginDir, name) : name));
  vm.runInNewContext(fs.readFileSync(path.join(pluginDir, 'plugin.js'), 'utf8'), {
    require: fakeRequire, WebSocket: FakeWS, console, Buffer, setTimeout, clearTimeout, setInterval: () => 0,
    __dirname: pluginDir,
    process: { argv: ['node', 'plugin.js', '-port', '1', '-pluginUUID', 'X', '-registerEvent', 'reg', '-info', '{"devices":[]}'], on() {}, exit() {},
      platform, env: { USERPROFILE: 'X:\\Home', OneDrive: 'X:\\Home\\OneDrive' } },
  }, { filename: 'plugin.js' });
  return {
    sent, udpOut, written, made, spawned, regCalls,
    ws: msg => wsInst.l.message.forEach(fn => fn({ data: JSON.stringify(msg) })),
    deck: text => udpOnMessage(Buffer.from(text), { address: '127.0.0.1' }),
    toPi: ctx => sent.filter(x => x.event === 'sendToPropertyInspector' && x.context === ctx).map(x => x.payload),
  };
}
const regLine = value => `\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders\r\n    Desktop    REG_EXPAND_SZ    ${value}\r\n\r\n`;

(async () => {
  const ma3 = require(path.join(pluginDir, 'ma3', 'plugin-xml.js'));
  const lua = fs.readFileSync(path.join(pluginDir, 'ma3', 'CueDeck.lua'));
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'manifest.json'), 'utf8'));
  console.log('plugin-mappe i testen:', process.argv[2] ? pluginDir : path.relative(path.join(__dirname, '..'), pluginDir));

  // ---------- 1) RELOAD: stien er der pluginen ligger, og filen heter CueDeck.lua
  {
    const p = boot({ reg: regLine('%USERPROFILE%\\Desktop'), dirs: ['X:\\Home\\Desktop'] });
    await sleep(20);
    p.deck('MD-HERE\t26\tpc\tShow\tonPC');
    p.deck('a\tg1\t26');                                     // MA3-siden er eldre enn oss -> be den laste filen vår
    const reload = p.udpOut.find(x => x.startsWith('RELOAD\t'));
    check('eldre MA3-plugin på samme maskin: RELOAD sendes', !!reload, p.udpOut.join(' | ').slice(0, 200));
    check('RELOAD peker på <plugin-mappen>/ma3/CueDeck.lua', reload === `RELOAD\t${pluginDir}/ma3/CueDeck.lua`, reload);
    check('filen RELOAD peker på finnes og er Lua-koden', fs.existsSync(reload.slice(7)) && fs.readFileSync(reload.slice(7)).equals(lua));
    check('ingen utviklersti i RELOAD når pluginen ligger et annet sted', process.argv[2] ? true : !/Documents\/MA3/.test(reload), reload);
    const q = boot({ reg: null, dirs: [] });
    await sleep(20);
    q.deck(`MD-HERE\t${CURRENT}\tpc\tShow\tonPC`);
    q.deck(`a\tg1\t${CURRENT}`);
    check('samme versjon: ingen RELOAD', !q.udpOut.some(x => x.startsWith('RELOAD')));
  }

  // ---------- 2) «Save to Desktop» fra tilkoblingsknappens innstillinger
  {
    const p = boot({ reg: regLine('%USERPROFILE%\\Desktop'), dirs: ['X:\\Home\\Desktop'] });
    await sleep(20);
    p.ws({ event: 'willAppear', action: A + 'connection', context: 'conn', payload: { settings: {} } });
    p.ws({ event: 'propertyInspectorDidAppear', action: A + 'connection', context: 'conn' });
    p.ws({ event: 'sendToPlugin', action: A + 'connection', context: 'conn', payload: { exportMa3: true } });
    await sleep(30);
    const dir = 'X:\\Home\\Desktop\\CueDeck for grandMA3';
    check('spør Windows hvor skrivebordet er (reg query … Desktop)', p.regCalls.length === 1 && p.regCalls[0][0] === 'reg' && p.regCalls[0].includes('Desktop'), JSON.stringify(p.regCalls));
    check('mappen «CueDeck for grandMA3» lages på skrivebordet', p.made.includes(dir), JSON.stringify(p.made));
    check('nøyaktig to filer skrives: CueDeck.lua og CueDeck.xml', p.written.length === 2 && p.written.map(w => w.path).sort().join('|') === [`${dir}\\CueDeck.lua`, `${dir}\\CueDeck.xml`].join('|'), JSON.stringify(p.written.map(w => w.path)));
    const wLua = p.written.find(w => w.path.endsWith('.lua')), wXml = p.written.find(w => w.path.endsWith('.xml'));
    check('CueDeck.lua er byte for byte lik pluginens egen', wLua && wLua.data.equals(lua));
    check('CueDeck.xml inneholder den samme koden', wXml && ma3.luaFromXml(wXml.data).equals(lua));
    check('CueDeck.xml har versjonen fra manifestet', wXml && wXml.data.toString('utf8').includes(`Version="${manifest.Version}"`), manifest.Version);
    check('mappen åpnes i Utforsker', p.spawned.length === 1 && p.spawned[0][0] === 'explorer.exe' && p.spawned[0][1] === dir, JSON.stringify(p.spawned));
    const reply = p.toPi('conn').find(x => x.exported);
    check('innstillingssiden får svar med mappen', reply && reply.exported.ok === true && reply.exported.dir === dir, JSON.stringify(reply));

    // den vanlige meldingen fra samme side virker som før
    p.ws({ event: 'sendToPlugin', action: A + 'connection', context: 'conn', payload: { host: '10.0.0.5' } });
    const g = p.sent.filter(x => x.event === 'setGlobalSettings').pop();
    check('valg av MA3 (host) virker som før', g && g.payload.host === '10.0.0.5', JSON.stringify(g));
  }

  // ---------- 3) skrivebordet er flyttet til OneDrive
  {
    const p = boot({ reg: regLine('%USERPROFILE%\\OneDrive\\Desktop'), dirs: ['X:\\Home\\OneDrive\\Desktop', 'X:\\Home\\Desktop'] });
    await sleep(20);
    p.ws({ event: 'sendToPlugin', action: A + 'connection', context: 'conn', payload: { exportMa3: true } });
    await sleep(30);
    check('OneDrive-skrivebord: filene havner der Windows sier skrivebordet er', p.written.length === 2 && p.written.every(w => w.path.startsWith('X:\\Home\\OneDrive\\Desktop\\CueDeck for grandMA3\\')), JSON.stringify(p.written.map(w => w.path)));
  }

  // ---------- 4) registeret svarer ikke -> «Desktop» i hjemmemappen; finnes ikke den heller -> hjemmemappen
  {
    const p = boot({ reg: null, dirs: ['X:\\Home\\Desktop'] });
    await sleep(20);
    p.ws({ event: 'sendToPlugin', action: A + 'connection', context: 'conn', payload: { exportMa3: true } });
    await sleep(30);
    check('uten svar fra registeret: <hjem>\\Desktop', p.written.length === 2 && p.written[0].path.startsWith('X:\\Home\\Desktop\\CueDeck for grandMA3\\'), JSON.stringify(p.written.map(w => w.path)));
    const q = boot({ reg: regLine('Z:\\Finnes\\Ikke'), dirs: [] });
    await sleep(20);
    q.ws({ event: 'sendToPlugin', action: A + 'connection', context: 'conn', payload: { exportMa3: true } });
    await sleep(30);
    check('ingen skrivebordsmappe finnes: hjemmemappen brukes', q.written.length === 2 && q.written[0].path.startsWith('X:\\Home\\CueDeck for grandMA3\\'), JSON.stringify(q.written.map(w => w.path)));
  }

  // ---------- 5) skriving feiler -> brukeren får beskjed, ingen krasj, ingen Utforsker
  {
    const p = boot({ reg: regLine('%USERPROFILE%\\Desktop'), dirs: ['X:\\Home\\Desktop'], failWrite: true });
    await sleep(20);
    p.ws({ event: 'sendToPlugin', action: A + 'connection', context: 'conn', payload: { exportMa3: true } });
    await sleep(30);
    const reply = p.toPi('conn').find(x => x.exported);
    check('skrivefeil: svar med ok=false og feilteksten', reply && reply.exported.ok === false && /EACCES/.test(reply.exported.error), JSON.stringify(reply));
    check('skrivefeil: Utforsker åpnes ikke', p.spawned.length === 0);
  }

  // ---------- 6) macOS: ingen «reg», mappen åpnes med «open»
  {
    const p = boot({ reg: regLine('skal ikke brukes'), dirs: ['X:\\Home\\Desktop'], platform: 'darwin' });
    await sleep(20);
    p.ws({ event: 'sendToPlugin', action: A + 'connection', context: 'conn', payload: { exportMa3: true } });
    await sleep(30);
    check('macOS: registeret spørres ikke, mappen åpnes med «open»', p.regCalls.length === 0 && p.spawned.length === 1 && p.spawned[0][0] === 'open' && p.written.length === 2, JSON.stringify([p.regCalls, p.spawned]));
  }

  // ---------- 7) CueDeck.xml: samme form som en plugin grandMA3 2.5.0.3 selv har eksportert
  {
    const xml = ma3.pluginXml(lua, manifest.Version);
    const text = xml.toString('utf8'), lines = text.split('\n');
    check('BOM først, LF-linjeskift, slutter med linjeskift', xml.subarray(0, 3).toString('hex') === 'efbbbf' && !text.includes('\r') && text.endsWith('</GMA3>\n'));
    check('hode: xml-deklarasjon + GMA3 DataVersion 2.5.0.3', lines[0] === '\uFEFF<?xml version="1.0" encoding="UTF-8"?>' && lines[1] === '<GMA3 DataVersion="2.5.0.3">', lines.slice(0, 2).join(' / '));
    check('UserPlugin Name/Author/Version og ComponentLua Name/FileName', lines[2] === `    <UserPlugin Name="CueDeck" Author="CueDeck" Version="${manifest.Version}">` && lines[3] === '        <ComponentLua Name="CueDeck" FileName="CueDeck.lua">', lines.slice(2, 4).join(' / '));
    const blocks = [...text.matchAll(/^ {16}<Block Base64="([A-Za-z0-9+/=]+)"\/>$/gm)].map(m => Buffer.from(m[1], 'base64'));
    const size = Number(/^ {12}<FileContent Size="(\d+)">$/m.exec(text)?.[1]);
    check('FileContent Size = antall blokker, alle blokker 1024 byte unntatt den siste', size === blocks.length && size === Math.ceil(lua.length / 1024) && blocks.slice(0, -1).every(b => b.length === 1024), `Size=${size} blokker=${blocks.length}`);
    check('blokkene satt sammen = CueDeck.lua', Buffer.concat(blocks).equals(lua));
    check('ingen andre linjer enn de kjente', lines.length === 4 + 1 + blocks.length + 4 + 1 && lines.slice(-5).join('|') === '            </FileContent>|        </ComponentLua>|    </UserPlugin>|</GMA3>|', lines.slice(-5).join('|'));
    // Fasit på denne PC-en (hvis den finnes): en plugin MA3 2.5.0.3 selv har eksportert med innebygd Lua.
    const ref = 'C:/ProgramData/MALightingTechnology/gma3_library/datapools/plugins/FancyFAN v1_0 fix.xml';
    if (fs.existsSync(ref)) {
      const shape = s => s.replace(/Base64="[^"]*"/g, 'Base64=""').replace(/(Name|Author|Version|Note|FileName|Size)="[^"]*"/g, '$1=""').replace(/ (Note|FileName)=""/g, '').split('\n');
      const mine = [...new Set(shape(text))], theirs = [...new Set(shape(fs.readFileSync(ref, 'utf8')))];
      check('linje for linje samme form som MA3s egen eksport (FancyFAN, 2.5.0.3)', JSON.stringify(mine) === JSON.stringify(theirs), JSON.stringify(mine) + ' VS ' + JSON.stringify(theirs));
    }
    const tiny = ma3.pluginXml(Buffer.from('return function() end\n'), '1.2');
    check('kort versjon «1.2» skrives med fire ledd', tiny.toString('utf8').includes('Version="1.2.0.0"') && tiny.toString('utf8').includes('<FileContent Size="1">'));
  }

  // ---------- 8) Lua-filen: ingenting peker på en fast sti, og versjonene stemmer
  {
    const src = lua.toString('utf8'), js = fs.readFileSync(path.join(pluginDir, 'plugin.js'), 'utf8');
    check('CueDeck.lua har ingen absolutte stier', !/[A-Za-z]:[\\/]/.test(src.replace(/https?:\/\//g, '')), (/.{0,30}[A-Za-z]:[\\/].{0,30}/.exec(src) || [''])[0]);
    check('eneste loadfile i CueDeck.lua er RELOAD (stien kommer utenfra)', (src.match(/loadfile\(/g) || []).length === 1 && /local chunk, err = loadfile\(path\)/.test(src));
    check('VERSION i Lua = SCRIPT_VERSION i plugin.js', /^local VERSION = (\d+)/m.exec(src)[1] === /^const SCRIPT_VERSION = (\d+);/m.exec(js)[1]);
    check('CueDeck.lua slutter med «return main»', /\nreturn main\s*$/.test(src));
    check('plugin.js nevner ikke MA3Deck.lua', !/MA3Deck\.lua/.test(js));
  }

  console.log(fails ? `\n${fails} FEILET` : '\nALLE BESTÅTT');
  if (copyBase) fs.rmSync(copyBase, { recursive: true, force: true });       // rydd opp kopien av plugin-mappen
  process.exit(fails ? 1 : 0);
})().catch(e => { console.log('KRASJ', e.stack); process.exit(2); });
