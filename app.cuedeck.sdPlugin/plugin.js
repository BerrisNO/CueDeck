// CueDeck – Stream Deck plugin for grandMA3 (ingen avhengigheter; kjører på Stream Decks innebygde Node.js 24).
//
// Tilkobling uten OSC og uten IP-adresser: MA3-pluginen (ma3/CueDeck.lua, importert og startet i MA3) er serveren.
//   MA3-plugin  --UDP 8001 (kringkasting)--> Stream Deck   «her er jeg» hvert 2. sekund  -> vi finner MA3 selv
//   Stream Deck --UDP 8002----------------> MA3-plugin    overvåkningsliste + hjerteslag, kommandoer, encoder-vri
//   MA3-plugin  --UDP 8001----------------> Stream Deck   tilstand (nivåer, navn, utseende, cue …), kun ved endring
// Virker likt enten MA3 kjører på samme PC, en annen PC eller en konsoll på nettverket.

'use strict';
const { execFile, spawn } = require('node:child_process');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ma3Package = require('./ma3/plugin-xml.js');

const DECK_PORT = 8002;        // MA3-pluginen lytter her
const FB_PORT = 8001;          // vi lytter her (svar + annonsering)
const SERVER_STALE_MS = 7000;  // en MA3 som ikke har annonsert seg så lenge regnes som borte
const SEND_INTERVAL_MS = 35;   // maks ~28 fader-meldinger/s per encoder
const ECHO_IGNORE_MS = 400;    // ignorer MA3s ekko av våre egne faderendringer så lenge
const HOLD_MS = 600;           // langt trykk på sekvens-knapp

const ACTION_COMMAND = 'app.cuedeck.command';
const ACTION_FADER = 'app.cuedeck.fader';
// «MA3 Objekt» = sekvens / X-tast / Quickey, valgt med «type» i innstillingene (UUID = den gamle sequence-handlingen).
const ACTION_OBJECT = 'app.cuedeck.sequence';
const ACTION_ENCODER = 'app.cuedeck.encoder';
// «MA3 Velg» = feature-gruppe (Dimmer/Position…) eller fixture-gruppe fra showet, valgt med «type» (UUID = feature).
const ACTION_SELECT = 'app.cuedeck.feature';

const ACTION_PAGES = 'app.cuedeck.pages';     // sidehjul (hjul 4): blar i sider som fyller plass-knappene
const ACTION_SLOT = 'app.cuedeck.slot';       // plass-knapp uten egne innstillinger
const ACTION_CONNECTION = 'app.cuedeck.connection';   // statusknapp + valg av hvilken MA3 vi kobler til
const ACTION_CUES = 'app.cuedeck.cues';               // cue-velger: vri = bla i cuene, trykk = gå til cuen
const BROWSE_MS = 5000;        // så lenge etter siste vri står cue-velgeren på det du blar i, før den følger avspillingen igjen
const ACTION_LOOK = 'app.cuedeck.look';               // look-tast: ferdig MAtricks-oppsett (Swipe →, Center Out …) på alle MAtricks med en tag
// «MA3 Parameterhjul» = MAtricks (enkel: tag + avkrysning) eller fri liste (avansert), valgt med «mode» (UUID = matricks).
const ACTION_PARAMWHEEL = 'app.cuedeck.matricks';
const ADJUST_MS = 10000;      // så lenge uten vri før parameterhjulet går tilbake fra «juster» til «bla»

// Standardsett som kan opprettes i et show fra innstillingssiden (kun på ledige numre).
const STANDARD_QUICKEYS = JSON.parse(fs.readFileSync(path.join(__dirname, 'quickeys-standard.json'), 'utf8'));

// Forslag når en fader slippes på plass uten oppsett: kolonne 0-3 -> Page 1, executor 201-204.
const defaultFaderTarget = column => `Page 1.${201 + (Number.isInteger(column) ? column : 0)}`;

// ---------------------------------------------------------------- logg
const logDir = path.join(__dirname, 'logs');
const logFile = path.join(logDir, 'plugin.log');
try {
  fs.mkdirSync(logDir, { recursive: true });
  if (fs.existsSync(logFile) && fs.statSync(logFile).size > 1024 * 1024) fs.truncateSync(logFile);
} catch { /* logging er valgfritt */ }
function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.map(p => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}\n`;
  try { fs.appendFileSync(logFile, line); } catch { /* ignore */ }
}
process.on('uncaughtException', e => log('UNCAUGHT', e.stack || String(e)));

// ---------------------------------------------------------------- tilkobling
/** ip -> { ip, host, show, hostType, version, seenAt } – MA3-er som annonserer seg på nettverket akkurat nå */
const servers = new Map();
const portAsserted = new Set();   // ip-er vi har bedt bytte til en manuelt valgt port (én gang per tilkobling, mot løkke)
let globalSettings = { host: 'auto', lastIp: '' };     // host: 'auto' eller en fast IP-adresse
let connected = false;                                  // får vi kvittering på hjerteslagene?
let serverVersion = null;

const localAddresses = () => new Set(['127.0.0.1', ...Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4').map(a => a.address)]);
/** En MA3 på denne maskinen høres både via 127.0.0.1 og via nettverkskortet – regn det som én. */
const normalizeIp = ip => (localAddresses().has(ip) ? '127.0.0.1' : ip);
const isLocalServer = () => targetIp() === '127.0.0.1';

/** Hvilken MA3 vi snakker med: fast valg, ellers MA3 på denne maskinen, ellers den vi brukte sist, ellers den eneste som finnes. */
function targetIp() {
  if (globalSettings.host && globalSettings.host !== 'auto') return normalizeIp(globalSettings.host);
  if (servers.has('127.0.0.1')) return '127.0.0.1';
  if (globalSettings.lastIp && servers.has(globalSettings.lastIp)) return globalSettings.lastIp;
  return servers.size ? [...servers.keys()][0] : null;
}

let udpReady = false;
const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
udp.on('message', (msg, rinfo) => onDeckMessage(msg, normalizeIp(rinfo.address), rinfo.port));
udp.on('error', err => log('UDP error', String(err)));
udp.bind(FB_PORT, '0.0.0.0', () => { udpReady = true; log(`lytter på UDP ${FB_PORT}`); sendWatchList(); });

function udpSend(packet) {
  const ip = targetIp();
  if (!udpReady || !ip) return;
  const port = servers.get(ip)?.port || DECK_PORT;   // porten MA3 annonserte (fallback-range), ellers standard
  udp.send(packet, port, ip, err => { if (err) log('send error', String(err)); });
}
/** Alle kommandoer utføres av MA3-pluginen (Cmd) – ingen OSC. */
function sendCommand(cmd) {
  log('cmd', cmd);
  udpSend(Buffer.from(`C\t${cmd}`));
}

// ---------------------------------------------------------------- tilstand
/** context -> { settings, controller, value, lastNonZero, localAt, remote, dirty, timer } */
const faders = new Map();
/** context -> { settings, state, downAt, holdTimer, held } */
const sequences = new Map();
/** context -> { settings, spec, state, steps, stepSize, timer } – programmer-encodere */
const encoders = new Map();
/** context -> { settings, group, state } – feature-knapper (Dimmer, Position, Color …) */
const features = new Map();
/** context -> { settings, no, state, pressed } – Quickeys fra showet som er åpent i MA3 */
const quickeys = new Map();
let quickeyList = [];          // [{ no, name }] – hele poolen, til nedtrekkslisten i innstillingssiden
let quickeyPi = null;          // context til åpen innstillingsside for en Quickey-knapp
/** context -> { settings, addr, state, pressed, bump } – X-taster (executor 191–198 / 291–298) */
const xkeys = new Map();
let xkeyList = { current: 1, items: [] };   // X-taster med innhold i showet, til nedtrekkslisten
let xkeyPi = null;
/** context -> { settings, no, addr, state, pressed } – gruppe-velgere (Select Group N) */
const groupSelectors = new Map();
let groupList = [];            // [{ no, name }] – alle grupper i showet, til nedtrekkslisten
let groupPi = null;            // context til åpen innstillingsside for en gruppe-velger
/** context -> { settings, controller, state, index, browsedAt, timer } – cue-velgere */
const cuePickers = new Map();
/** context -> { settings, controller, entries, index, adjusting, timer } – parameterhjul */
const paramWheels = new Map();
/** context -> { settings, watches: { from, to, wings, shuffle }, pressed, flashUntil } – look-taster (Swipe →, Center Out …) */
const lookKeys = new Map();
let tagList = [];            // [{ name, count }] – taggene i showet + antall MAtricks med hver, til nedtrekkslisten
let matricksPi = null;         // context til åpen innstillingsside for et MAtricks-hjul
/** watch-id -> siste tilstand fra MA3Deck (så nye knapper med samme mål får verdi med én gang) */
const deckCache = new Map();

const nonce = Date.now().toString(36);   // ny per plugin-start -> MA3-pluginen sender alt på nytt
let unacked = 0;
let deckGen = null;
const SCRIPT_VERSION = 32;    // må samsvare med VERSION i ma3/CueDeck.lua
// Når MA3 kjører på denne PC-en og MA3-pluginen er en annen versjon enn oss, ber vi den laste filen vår på nytt.
// Stien regnes ut fra der pluginen er installert – den samme filen er kilden til «Save to Desktop» (se exportMa3Files).
const LUA_PATH = path.join(__dirname, 'ma3', ma3Package.LUA_FILE).replace(/\\/g, '/');
let reloadAskedAt = 0;
/** context -> true – tilkoblingsknapper (status) som er synlige nå */
const statusKeys = new Map();
let connectionPi = null;

function validTarget(t) { return typeof t === 'string' && /^[A-Za-z0-9 ._]+$/.test(t.trim()); }
/** «Size»-fader = Temp-håndtaket på executoren (ikke Master), vist snudd. MA3 Deck-pluginen leser det når adressen ender på « @FaderTemp». */
const faderIsSize = settings => settings.mode === 'size';
const faderAddr = settings => `${settings.target.trim()}${faderIsSize(settings) ? ' @FaderTemp' : ''}`;
const faderId = settings => `f|${faderAddr(settings)}`;
const seqId = t => `s|${t.trim()}`;

/** Sender overvåkningslisten. Bare det faste hjerteslaget (hvert sekund) teller som «ubesvart». */
function sendWatchList(isHeartbeat = false) {
  ensureBlink();                                             // taster som nettopp dukket opp kan ha en lastet cue fra før
  const lines = new Set();
  for (const f of faders.values()) if (validTarget(f.settings.target)) lines.add(`${faderId(f.settings)}\tf\t${faderAddr(f.settings)}`);
  for (const s of sequences.values()) if (validTarget(s.settings.target)) lines.add(`${seqId(s.settings.target)}\ts\t${s.settings.target.trim()}`);
  for (const e of encoders.values()) if (e.spec) lines.add(`e|${e.spec}\te\t${e.spec}`);
  for (const g of features.values()) if (g.group) lines.add(`g|${g.group}\tg\t${g.group}`);
  for (const q of quickeys.values()) lines.add(`q|${q.no}\tq\t${q.no}`);
  if (quickeys.size) lines.add('l|quickeys\tl\t-');
  for (const x of xkeys.values()) if (x.addr) lines.add(`p|${x.addr}\tp\t${x.addr}`);
  for (const g of groupSelectors.values()) if (g.addr) lines.add(`p|${g.addr}\tp\t${g.addr}`);
  for (const c of cuePickers.values()) if (validTarget(c.settings.target)) lines.add(`c|${c.settings.target.trim()}\tc\t${c.settings.target.trim()}`);
  for (const f of faders.values()) if (validTarget(f.settings.target) && !faderIsSize(f.settings)) lines.add(`${faderCueId(f.settings)}\tc\t${f.settings.target.trim()}`);   // cuene under navnet + «hold og vri»
  for (const p of paramWheels.values()) for (const e of p.entries) for (const w of [e.watch, e.watch2]) if (w) lines.add(`t|${w}\tt\t${w}`);
  for (const k of lookKeys.values()) for (const w of Object.values(k.watches)) lines.add(`t|${w}\tt\t${w}`);
  if (xkeyPi) lines.add('k|xkeys\tk\t-');                 // listen trengs bare mens innstillingssiden er åpen
  if (groupPi || wantsGroupList()) lines.add('G|groups\tG\t-');   // gruppelisten: mens innstillingssiden er åpen, og når et sidehjul lager mapper av gruppene
  if (matricksPi) lines.add('m|MAtricks\tm\tMAtricks');
  for (const s of slots.values()) {
    if (s.item?.kind === 'feature') lines.add(`g|${s.item.group}\tg\t${s.item.group}`);
    else if (s.item?.kind === 'pool') lines.add(`p|${s.item.addr}\tp\t${s.item.addr}`);
    if (s.item?.kind === 'pool' && /^Quickey \d+$/.test(s.item.addr)) lines.add(`q|${numberOf(s.item.addr)}\tq\t${numberOf(s.item.addr)}`);   // tastekoden (ALIGN …) står bare i q-tilstanden
  }
  udpSend(Buffer.from(`MD1 ${FB_PORT} ${nonce}\n${[...lines].sort().join('\n')}`));
  if (!isHeartbeat) return;

  // Hjerteslaget holder også orden på hvem som finnes og om vi har kontakt.
  const now = Date.now();
  let changed = false;
  for (const [ip, s] of servers) if (now - s.seenAt > SERVER_STALE_MS) { servers.delete(ip); portAsserted.delete(ip); changed = true; }
  unacked++;
  if (unacked === 3 && connected) { connected = false; changed = true; log('mistet kontakten med MA3'); markDeckLost(); }
  if (changed) showConnection();
}
setInterval(() => sendWatchList(true), 1000);

function markDeckLost() {
  deckCache.clear();
  for (const [context, f] of faders) { f.value = null; showFader(context, f); }
  for (const [context, s] of sequences) { s.state = null; showSequence(context, s); }
  for (const [context, e] of encoders) { e.state = null; showEncoder(context, e); }
  for (const [context, g] of features) { g.state = null; showFeature(context, g); }
  for (const [context, q] of quickeys) { q.state = null; showQuickey(context, q); }
  for (const [context, s] of slots) { s.state = null; showSlot(context, s); }
  for (const [context, x] of xkeys) { x.state = null; showXKey(context, x); }
  for (const [context, g] of groupSelectors) { g.state = null; showGroup(context, g); }
  for (const [context, c] of cuePickers) { c.state = null; showCuePicker(context, c); }
  for (const [context, p] of paramWheels) showParamWheel(context, p);
  for (const [context, k] of lookKeys) showLookKey(context, k);
}

function onDeckMessage(msg, ip, srcPort) {
  const parts = msg.toString('utf8').split('\t');
  if (parts[0] === 'MD-HERE') {
    // «Her er jeg» fra en MA3-plugin: slik finner vi MA3 uten IP-adresser.
    const known = servers.get(ip);
    const info = { ip, version: Number(parts[1]) || 0, host: parts[2] || ip, show: parts[3] || '', hostType: parts[4] || '', port: Number(parts[5]) || srcPort || DECK_PORT, seenAt: Date.now() };
    servers.set(ip, info);
    // Manuelt valgt port? Be denne MA3-en bytte til den – én gang per tilkobling, så en opptatt port ikke gir evig løkke.
    if (typeof globalSettings.port === 'number' && info.port !== globalSettings.port && !portAsserted.has(ip)) {
      portAsserted.add(ip);
      if (udpReady) udp.send(Buffer.from(`MDPORT\t${globalSettings.port}`), info.port, ip, () => {});
    }
    if (!known || known.show !== info.show || known.host !== info.host) {
      if (!known) log(`fant MA3: ${info.host} (${ip}) – show «${info.show}»`);
      showConnection();
      sendWatchList();                                       // koble til med én gang, ikke vent på neste hjerteslag
    }
    return;
  }
  if (ip !== targetIp()) return;                             // tilstand fra en annen MA3 enn den vi har valgt
  if (parts[0] === 'a') {
    unacked = 0;
    serverVersion = Number(parts[2]) || 0;
    if (serverVersion !== SCRIPT_VERSION && isLocalServer() && Date.now() - reloadAskedAt > 15000) {
      reloadAskedAt = Date.now();
      log(`MA3-pluginen er versjon ${serverVersion}, vi er ${SCRIPT_VERSION} – ber den laste ${LUA_PATH} på nytt`);
      udpSend(Buffer.from(`RELOAD\t${LUA_PATH}`));
    }
    if (!connected || deckGen !== parts[1]) {
      connected = true;
      deckGen = parts[1];
      log(`koblet til MA3 på ${ip} (plugin-versjon ${serverVersion}${serverVersion !== SCRIPT_VERSION ? ` – forventet ${SCRIPT_VERSION}!` : ''})`);
      if (globalSettings.lastIp !== ip) { globalSettings.lastIp = ip; saveGlobalSettings(); }
      showConnection();
    }
    return;
  }
  const id = parts[1];
  if (parts[0] === 'f') {
    const level = Number(parts[2]);
    const value = Number.isFinite(level) ? Math.max(0, Math.min(100, level)) : null;
    const name = parts[3] || '';
    const look = parseAppearance(parts[4]);
    const text = parts[5] || '', cls = parts[6] || '';         // MA3s egen knott-tekst («108 B») og objekttypen (MasterSpeed …)
    deckCache.set(id, { value, name, look, text, cls });
    for (const [context, f] of faders) {
      if (!validTarget(f.settings.target) || faderId(f.settings) !== id) continue;
      f.remote = value;
      if (f.name !== name || f.lookKey !== look.key || f.text !== text || f.cls !== cls) {
        f.name = name; f.look = look; f.lookKey = look.key; f.text = text; f.cls = cls;
        showFader(context, f);
      }
      if (Date.now() - f.localAt < ECHO_IGNORE_MS) continue;    // vårt eget ekko; avstemmes i changeFader-timeren
      adoptRemote(context, f);
    }
  } else if (parts[0] === 's') {
    const state = { active: parts[2] === '1', name: parts[3] || '', cueNo: parts[4] || '', cueName: parts[5] || '', look: parseAppearance(parts[6]) };
    deckCache.set(id, state);
    for (const [context, s] of sequences) {
      if (!validTarget(s.settings.target) || seqId(s.settings.target) !== id) continue;
      s.state = state;
      showSequence(context, s);
    }
  } else if (parts[0] === 'e') {
    // Fra felt 9: MA3s korte navn («G1»), og – når kanalen har flere underfunksjoner – hvilken hjulet står på
    // (nr., antall, navn), feltet verdien ligger i («gobo 1 3»), verdien og nivået innenfor funksjonen.
    const state = { name: parts[2] || '', pct: parts[3] || '', phys: parts[4] || '', count: Number(parts[5]) || 0, bank: Number(parts[6]) || 0, banks: Number(parts[7]) || 1, align: parts[8] && parts[8] !== 'Off' ? parts[8] : '',
      pretty: parts[9] || '', fnIndex: Number(parts[10]) || 0, fnCount: Number(parts[11]) || 0, fnName: parts[12] || '', setName: parts[13] || '', fnValue: parts[14] || '', fnLevel: parts[15] || '' };
    deckCache.set(id, state);
    for (const [context, e] of encoders) {
      if (`e|${e.spec}` !== id) continue;
      e.state = state;
      showEncoder(context, e);
    }
  } else if (parts[0] === 'g') {
    // Gruppen som er aktiv forteller også hvilken side hjulene står på («Gobo 1 of 2»).
    const state = { active: parts[2] === '1', available: parts[3] === '1', page: Number(parts[4]) || 0, pages: Number(parts[5]) || 0 };
    deckCache.set(id, state);
    for (const [context, g] of features) {
      if (`g|${g.group}` !== id) continue;
      g.state = state;
      showFeature(context, g);
    }
    for (const [context, s] of slots) {
      if (s.item?.kind !== 'feature' || `g|${s.item.group}` !== id) continue;
      s.state = state;
      showSlot(context, s);
    }
  } else if (parts[0] === 'p') {
    const state = { exists: parts[2] === '1', cls: parts[3] || '', name: parts[4] || '', active: parts[5] === '1', look: parseAppearance(parts[6]),
      // resten bare for executorer: tastefunksjon, adresse, og det MA3 viser på flisen (type, objektnr., cuen som står,
      // master-tekst, og cuen før og etter den som står)
      keyFunction: parts[7] || '', address: parts[8] || '', objectClass: parts[9] || '', objectNo: parts[10] || '', cueLine: parts[11] || '', master: parts[12] || '',
      prevCue: parts[13] || '', nextCue: parts[14] || '',
      loaded: parts[15] === '1',                               // en cue er lastet (Load): den står som neste, og MA3 blinker «Loaded»
      swatch: parts[3] === 'Preset' ? parseSwatch(parts[7]) : null };   // en preset uten Appearance: fargene i innholdet
    deckCache.set(id, state);
    for (const [context, s] of slots) {
      if (s.item?.kind !== 'pool' || `p|${s.item.addr}` !== id) continue;
      s.state = state;
      showSlot(context, s);
    }
    for (const [context, x] of xkeys) {
      if (`p|${x.addr}` !== id) continue;
      x.state = state;
      showXKey(context, x);
    }
    for (const [context, g] of groupSelectors) {
      if (`p|${g.addr}` !== id) continue;
      g.state = state;
      showGroup(context, g);
    }
  } else if (parts[0] === 'c') {
    const cues = (parts[7] || '').split(';').filter(Boolean).map(item => {
      const eq = item.indexOf('=');
      return { no: item.slice(0, eq), name: item.slice(eq + 1).replace(/^\[(.*)\]$/, '$1') };      // MA3s automatiske navn står i [klammer]
    });
    const state = { active: parts[2] === '1', seqNo: parts[3] || '', seqName: parts[4] || '', current: parts[5] || '', look: parseAppearance(parts[6]), cues, loaded: parts[8] || '' };
    deckCache.set(id, state);
    for (const [context, c] of cuePickers) {
      if (!validTarget(c.settings.target) || `c|${c.settings.target.trim()}` !== id) continue;
      c.state = state;
      showCuePicker(context, c);
    }
    // Faderen viser cuene under navnet, og bruker listen til «hold inne og vri = velg cue». Tegnes bare på nytt når noe er endret.
    const cueKey = `${parts[2]}|${parts[5]}|${parts[7] || ''}|${parts[8] || ''}`;
    for (const [context, f] of faders) {
      if (!validTarget(f.settings.target) || faderCueId(f.settings) !== id) continue;
      f.cues = state;
      if (f.pick !== null && f.pick !== undefined) { f.pick = Math.min(f.pick, cues.length - 1); if (f.pick < 0) f.pick = null; }
      if (f.cueKey !== cueKey) { f.cueKey = cueKey; showFader(context, f); }
    }
  } else if (parts[0] === 't') {
    deckCache.set(id, { count: Number(parts[2]) || 0, value: parts[3] ?? '' });
    for (const [context, p] of paramWheels) if (p.entries.some(e => `t|${e.watch}` === id || `t|${e.watch2}` === id)) showParamWheel(context, p);
    for (const [context, k] of lookKeys) if (Object.values(k.watches).some(w => `t|${w}` === id)) showLookKey(context, k);
  } else if (parts[0] === 'm') {
    tagList = (parts[2] || '').split(';').filter(Boolean).map(item => {
      const eq = item.lastIndexOf('=');
      return { name: item.slice(0, eq), count: Number(item.slice(eq + 1)) || 0 };
    });
    if (matricksPi) sd('sendToPropertyInspector', matricksPi, { tags: tagList, connected });
  } else if (parts[0] === 'k') {
    const items = (parts[2] || '').split(';').filter(Boolean);
    xkeyList = { current: 1, items: [] };
    for (const item of items) {
      const eq = item.indexOf('=');
      if (item.startsWith('cur=')) xkeyList.current = Number(item.slice(4)) || 1;
      else if (eq > 0) xkeyList.items.push({ exec: item.slice(0, eq), name: item.slice(eq + 1) });
    }
    if (xkeyPi) sd('sendToPropertyInspector', xkeyPi, { xkeys: xkeyList });
  } else if (parts[0] === 'G') {
    groupList = (parts[2] || '').split(';').filter(Boolean).map(item => {
      const eq = item.indexOf('=');
      return { no: Number(item.slice(0, eq)), name: item.slice(eq + 1) };
    });
    if (groupPi) sd('sendToPropertyInspector', groupPi, { groups: { items: groupList } });
    refreshFolderPages();                                    // «Folders»-sidene på sidehjulet følger gruppene i showet
  } else if (parts[0] === 'q') {
    const state = { exists: parts[2] === '1', name: parts[3] || '', code: parts[4] || '', look: parseAppearance(parts[5]), active: parts[6] === '1' };
    deckCache.set(id, state);
    for (const [context, q] of quickeys) {
      if (`q|${q.no}` !== id) continue;
      q.state = state;
      showQuickey(context, q);
    }
  } else if (parts[0] === 'l') {
    quickeyList = (parts[2] || '').split(';').filter(Boolean).map(item => {
      const eq = item.indexOf('=');
      return { no: Number(item.slice(0, eq)), name: item.slice(eq + 1) };
    });
    if (quickeyPi) sd('sendToPropertyInspector', quickeyPi, { quickeys: quickeyList });
  } else if (parts[0] === 'log') {
    log('CueDeck.lua:', parts.slice(1).join(' '));
  }
  if (parts[0] === 'p' || parts[0] === 'c') ensureBlink();     // en lastet cue blinker «Loaded»
}

// ---------------------------------------------------------------- programmer-encodere
/**
 * Tom innstilling = følg MA3. Hjulene som følger MA3 nummereres fra venstre, og antallet blir bankstørrelsen:
 * med sidehjul på hjul 4 gir tre encodere "@1/3", "@2/3", "@3/3" – altså banker på tre attributter.
 */
function refreshEncoderSpecs() {
  const following = [...encoders.entries()]
    .filter(([, e]) => !(e.settings.attr || '').trim() && e.controller !== 'Keypad')
    .sort(([, a], [, b]) => a.column - b.column);
  for (const [context, e] of encoders) {
    const attr = (e.settings.attr || '').trim();
    let spec;
    if (attr) spec = /^[A-Za-z0-9_]+$/.test(attr) ? attr : null;
    else if (e.controller === 'Keypad') spec = '@1';
    else spec = `@${following.findIndex(([c]) => c === context) + 1}/${following.length}`;
    if (spec === e.spec) continue;
    e.spec = spec;
    e.state = spec ? deckCache.get(`e|${spec}`) ?? null : null;
    showEncoder(context, e);
  }
}

function showEncoder(context, e) {
  const st = e.state;
  // Kanalen har flere underfunksjoner (Gobo1: G1, Wheel Shake, Wheel Spin …) og hjulet står på én av dem: da gjelder
  // verdien og ringen den funksjonen. Står verdien utenfor (funksjonen er nettopp valgt), er ringen tom til du vrir.
  const fns = st && st.fnCount > 1 ? st : null;
  const hasValue = !!st && (fns ? st.fnLevel !== '' : st.pct !== '');
  let value = '–';
  if (st && !st.name) value = '';
  else if (st && st.count === 0) value = 'None selected';
  else if (fns) value = hasValue ? st.fnValue.replace(/\.0$/, '') : '–';
  else if (hasValue) value = st.phys !== '' ? st.phys.replace(/\.0$/, '') : `${st.pct.replace(/\.0$/, '')} %`;
  const follows = !!e.spec?.startsWith('@');
  const name = e.settings.label || encoderName(st) || (follows ? '–' : e.spec) || '–';
  const bankText = follows && st && st.banks > 1 ? `  ${st.bank + 1}/${st.banks}` : '';             // flere banker: trykk på stripen
  const title = `${name}${bankText}${st?.align ? `   ${st.align}` : ''}`;                            // MA3s align-modus: /  <  >  ><  <>
  // Linjen under navnet: funksjonen hjulet står på («Wheel Spin»), ellers feltet verdien ligger i («gobo 1 3»).
  const second = fns && st.fnIndex > 1 ? st.fnName : st?.setName || '';
  if (e.controller === 'Keypad') { sd('setTitle', context, { title: `${title}\n${second && value !== 'None selected' ? second : value}` }); return; }   // på en knapp: kun visning
  // Samme flis og knott som faderne: ringen viser hvor attributtet står (0–100 %, eller innenfor underfunksjonen),
  // verdien står i midten, navnet til høyre. Ringen er lys grå – gull og cyan er forbeholdt mastere.
  // Nederst: hvilket sett («1/2») og MA3s align-modus.
  const level = hasValue ? Math.max(0, Math.min(100, Number(fns ? st.fnLevel : st.pct))) / 100 : 0;
  const ringText = hasValue ? value.replace(/ %$/, '%') : '–';
  const noSelection = !!st && !!st.name && st.count === 0;
  const page = follows && st && st.banks > 1 ? `${st.bank + 1}/${st.banks}` : '';
  const sub = noSelection ? 'None selected' : [fns && st.fnIndex > 1 && st.setName ? st.setName : page, st?.align ? `ALIGN ${st.align}` : ''].filter(Boolean).join('  ·  ');
  let label;
  if (noSelection || !(fns || second)) label = stripLabel(name, 44);
  else {
    // Med underfunksjoner: navnet øverst (som på faderne), «2/5» = funksjon nr. av antall, og under det funksjonen / feltet.
    const head = fitText(name, fns ? 60 : 90, [16, 14, 12], 1);
    const body = fitText(second, 90, [15, 13, 12], 2);
    const lineH = body.size * 1.15, top = 52 - (body.lines.length * lineH) / 2 + body.size * 0.8;
    label = `<text x="102" y="21" font-size="${head.size}" font-weight="700" fill="#E6E6E6" ${STRIP_FONT}>${esc(head.lines[0] || '')}</text>` +
      (fns ? `<text x="192" y="21" font-size="12" font-weight="600" fill="#9A9A9A" text-anchor="end" ${STRIP_FONT}>${st.fnIndex}/${st.fnCount}</text>` : '') +
      body.lines.map((line, i) => `<text x="102" y="${(top + i * lineH).toFixed(1)}" font-size="${body.size}" font-weight="600" fill="#FFFFFF" ${STRIP_FONT}>${esc(line)}</text>`).join('');
  }
  sd('setFeedback', context, { canvas: stripImage(ringSvg(0, level, ENCODER_RING, ringText, hasValue),
    label +
    (sub ? `<text x="102" y="86" font-size="12" font-weight="600" fill="${st?.align && !noSelection ? ACTIVE : '#9A9A9A'}" ${STRIP_FONT}>${esc(sub)}</text>` : '')) });
}
const ENCODER_RING = '#D8D8D8';
/** Navnet på hjulet: MA3s korte navn («G1», «Anim1», «Dim», «R» for ColorRGB_R) – men ikke når det bare er én bokstav
 *  for et vanlig ord: MA3 forkorter Pan og Tilt til «P» og «T», og på en flis er «Pan» og «Tilt» bedre. */
const encoderName = st => (st?.pretty && (st.pretty.length > 1 || !/^[A-Za-z]+$/.test(st.name)) ? st.pretty : st?.name || '');

/** Feature-knapp: aksentfarge når gruppen er aktiv i MA3, dempet når de valgte fixturene ikke har gruppen. */
function featureImage(text, st) {
  const active = !!st?.active, available = !!st?.available;
  const label = fitText(text, 120, [34, 29, 25, 21], 2);
  // Har den aktive gruppen flere sider med attributter («Gobo 1 of 2»), står siden nederst – nytt trykk blar.
  const paged = active && st.pages > 1;
  return svgUri(
    `<rect width="144" height="144" fill="${KEY_BG}"/>` +
    `<rect x="6" y="6" width="132" height="132" rx="14" fill="${active ? ACTIVE : available ? NEUTRAL_KEY : KEY_DIM}" stroke="${available || active ? KEY_FRAME : KEY_FRAME_DIM}" stroke-width="2"/>` +
    textBlock(label, paged ? 62 : 72, active ? '#141414' : available ? '#FFFFFF' : '#5A5A5A', 700) +
    (paged ? `<text x="72" y="${bigText ? 124 : 122}" font-size="${bigText ? 28 : 22}" font-weight="700" fill="#141414" fill-opacity="0.8" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif">${st.page}/${st.pages}</text>` : ''));
}

/** Trykk på en feature-tast: velg gruppen – eller, når den alt er aktiv og har flere sider, bla til neste side (går rundt). */
const featurePress = (group, st) => udpSend(Buffer.from(st?.active && st.pages > 1 ? 'B\tnext' : `G\t${group}`), DECK_PORT);

function showFeature(context, g) {
  drawFor(context);
  sd('setImage', context, { image: featureImage(g.settings.label || g.group || '', g.state) });
}

/** «MA3 Velg» med type = feature: trykk velger feature-gruppen i MA3 (encoder-hjulene følger med). */
function handleFeature(event, context, payload) {
  const g = features.get(context);
  switch (event) {
    case 'willAppear':
    case 'didReceiveSettings': {
      const settings = payload.settings || {};
      const entry = g || { settings, group: null, state: null };
      entry.settings = settings;
      entry.group = /^[A-Za-z0-9_ ]+$/.test(settings.group || '') ? settings.group : 'Dimmer';
      entry.state = deckCache.get(`g|${entry.group}`) ?? null;
      features.set(context, entry);
      showFeature(context, entry);
      sendWatchList();
      break;
    }
    case 'willDisappear':
      features.delete(context);
      break;
    case 'keyDown':
      if (g?.group) featurePress(g.group, g.state);
      break;
  }
}

// ---------------------------------------------------------------- «MA3 Velg» (feature-gruppe / fixture-gruppe)
// Én tast, to typer: settings.type = 'feature' (Dimmer/Position …, via handleFeature) eller 'group' (fixture-gruppe
// fra showet, via handleGroup). pi/select.html har type-velgeren; her rutes hendelsene dit etter type.
const selectType = new Map();   // context -> 'feature' | 'group'
function selectDispatch(type, event, context, payload, device) {
  if (type === 'group') handleGroup(event, context, payload, device);
  else handleFeature(event, context, payload);
}
function handleSelect(event, context, payload, device) {
  // Innstillingssiden: send gruppelisten (til fixture-gruppe-nedtrekket) uansett valgt type, så den er klar ved bytte.
  if (event === 'propertyInspectorDidAppear') {
    groupPi = context;
    sd('sendToPropertyInspector', context, { groups: { items: groupList } });
    sendWatchList();
    return;
  }
  if (event === 'propertyInspectorDidDisappear') {
    if (groupPi === context) { groupPi = null; sendWatchList(); }
    return;
  }
  const prev = selectType.get(context);
  if (event === 'willDisappear') { selectDispatch(prev || 'feature', 'willDisappear', context, payload, device); selectType.delete(context); return; }
  const settingsType = payload?.settings?.type === 'group' ? 'group' : 'feature';
  const type = (event === 'willAppear' || event === 'didReceiveSettings') ? settingsType : (prev || 'feature');
  if ((event === 'willAppear' || event === 'didReceiveSettings') && prev && prev !== type) selectDispatch(prev, 'willDisappear', context, payload, device);   // byttet type: rydd opp gammel tilstand først
  selectType.set(context, type);
  selectDispatch(type, event, context, payload, device);
}

// ---------------------------------------------------------------- utseende fra MA3 (Appearance)
// Knappene tegnes som objektet ser ut i MA3: Appearance-bakgrunn + Appearance-bilde + objektets navn.
// Uten Appearance: nøytral tast. Én aksentfarge brukes kun til å vise «aktiv».
const ACTIVE = '#F2A33A';
// Felles skall for alle taster: svart bunn og en mørk grå flis med avrundede hjørner, som tastene på en Stream Deck.
// Grått som MA3s egne ruter (ikke blågrått), så pool-taster og executor-fliser har samme bakgrunn.
const KEY_BG = '#0F0F0F', NEUTRAL_KEY = '#2A2A2A', KEY_DIM = '#1C1C1C', KEY_FRAME = '#555555', KEY_FRAME_DIM = '#2C2C2C';
const imageCache = new Map();          // sti -> { mtimeMs, dataUri }

function parseAppearance(field) {
  const [back = '', tint = '', file = '', mode = '', rotation = '0', mirror = ''] = (field || '').split('|');
  const rgba = hex => (/^[0-9A-F]{8}$/i.test(hex) ? { color: '#' + hex.slice(0, 6), alpha: parseInt(hex.slice(6), 16) / 255 } : null);
  const b = rgba(back), t = rgba(tint);
  // MA3 har to farger i en Appearance: bakgrunn og bildefarge. Uten bilde fyller MA3 cellen med BILDEFARGEN –
  // det er den folk vanligvis setter i fargevelgeren. (Helt hvit bildefarge er standardverdien = ingen farge valgt.)
  let fillColor = b && b.alpha > 0 ? b : null;
  if (!fillColor && !file && t && t.alpha > 0 && t.color.toUpperCase() !== '#FFFFFF') fillColor = t;
  return { key: field || '', back: fillColor, tint: t, file, mode, rotation: Number(rotation) || 0, mirror };
}

function loadImage(file) {
  if (!file || !isLocalServer()) return null;      // bildestien gjelder MA3-maskinens disk – bare lesbar når MA3 er på denne PC-en
  try {
    const stat = fs.statSync(file);
    const hit = imageCache.get(file);
    if (hit && hit.mtimeMs === stat.mtimeMs) return hit.dataUri;
    if (stat.size > 3 * 1024 * 1024) return null;
    const ext = path.extname(file).toLowerCase();
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.svg' ? 'image/svg+xml' : ext === '.gif' ? 'image/gif' : 'image/png';
    const dataUri = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
    imageCache.set(file, { mtimeMs: stat.mtimeMs, dataUri });
    return dataUri;
  } catch (e) { log('kunne ikke lese bilde', file, String(e.message || e)); return null; }
}

/** Lys bakgrunn -> mørk tekst. */
function textColorOn(hexColor) {
  const n = parseInt(hexColor.slice(1), 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? '#141414' : '#FFFFFF';
}

/** Appearance-bildet plassert i en boks, med MA3s ImageMode, rotasjon og speiling. */
function appearanceImage(look, x, y, w, h) {
  const data = loadImage(look?.file);
  if (!data) return '';
  const aspect = look.mode === 'Stretch' ? 'none' : look.mode === 'Crop' ? 'xMidYMid slice' : 'xMidYMid meet';
  const cx = x + w / 2, cy = y + h / 2;
  const sx = look.mirror === 'Horizontal' || look.mirror === 'Both' ? -1 : 1;
  const sy = look.mirror === 'Vertical' || look.mirror === 'Both' ? -1 : 1;
  const transform = `translate(${cx} ${cy}) rotate(${look.rotation}) scale(${sx} ${sy}) translate(${-cx} ${-cy})`;
  const opacity = look.tint ? look.tint.alpha : 1;
  return `<image x="${x}" y="${y}" width="${w}" height="${h}" preserveAspectRatio="${aspect}" opacity="${opacity}" transform="${transform}" xlink:href="${data}"/>`;
}

const svgOpen = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="144" height="144" viewBox="0 0 144 144">';
const svgUri = body => `data:image/svg+xml;base64,${Buffer.from(svgOpen + body + '</svg>', 'utf8').toString('base64')}`;

/**
 * Vanlig knapp, bygget som et pool-objekt i MA3: nummeret oppe til venstre, en liten firkant oppe til høyre som
 * lyser GRØNT når funksjonen er aktiv (og blinker grønt ved trykk), Appearance-bakgrunn/-bilde og navnet.
 *   number = tallet oppe til venstre («5», «2.4», «1.191»)      lit = firkanten lyser      dim = finnes ikke i showet
 *   note   = liten tekst NEDERST i midten (X-tastens funksjon: Go+, Flash …) – nede, så den ikke kolliderer med nummeret
 * Knapper uten number (f.eks. tilkoblingsknappen) får ingen firkant og større tekst.
 */
const LIT = '#35D07F';
function keyImage(text, look, { dim = false, lit = false, number = '', note = '', square = number !== '', swatch = null, lines = 2 } = {}) {
  const fill = dim ? KEY_DIM : look?.back ? look.back.color : NEUTRAL_KEY;
  const fillOpacity = !dim && look?.back ? look.back.alpha : 1;
  const hasAppearanceImage = !dim && !!loadImage(look?.file);
  // swatch = fargene i en preset uten Appearance: tegnes som en sirkel over navnet, slik MA3 gjør i pool-vinduet
  const hasSwatch = !dim && !hasAppearanceImage && !look?.back && !!swatch?.length;
  const hasImage = hasAppearanceImage || hasSwatch;
  const textColor = dim ? '#5A5A5A' : look?.back && look.back.alpha > 0.5 ? textColorOn(look.back.color) : '#FFFFFF';
  const hasNumber = number !== '' || square, hasNote = note !== '';      // square = firkanten uten nummer (modustaster)
  // big = små taster (72–80 px): samme oppsett, men større skrift, nummer og firkant (se drawFor)
  const big = bigText;
  const sizes = hasImage ? (big ? [25, 22, 20, 18] : [20, 18, 16, 14])
    : hasNumber || hasNote ? (big ? [32, 29, 26, 23, 20] : [27, 24, 21, 18, 16])
      : (big ? [42, 36, 31, 27, 23] : [36, 31, 27, 23, 20]);
  // Under en fargesirkel får navnet to linjer («WARM WHITE») – sirkelen krymper tilsvarende. Under et Appearance-bilde én.
  const label = hasSwatch ? fitText(text, 112, sizes, 2) : fitText(text, big ? 126 : 120, sizes, hasImage ? 1 : lines);
  const small = (x, y, anchor, value, opacity) =>
    `<text x="${x}" y="${y}" font-size="${big ? 22 : 16}" font-weight="600" fill="${dim ? '#6A6A6A' : textColor}" fill-opacity="${opacity}" text-anchor="${anchor}" font-family="Segoe UI, Arial, sans-serif">${esc(value)}</text>`;
  // Loddrett plass: [nummer/firkant øverst] – [bilde] – navn – [funksjon nederst]
  const top = hasNumber ? (big ? 40 : 34) : 12, bottom = hasNote ? (big ? 106 : 112) : 132;
  const labelHeight = hasSwatch ? label.lines.length * label.size * 1.12 + 6 : big ? 30 : 26;
  const imageBox = hasImage ? { y: top, h: bottom - top - labelHeight } : null;
  const labelY = hasImage ? bottom - labelHeight / 2 + 1 : (top + bottom) / 2 + (hasNumber ? 2 : 0);
  const box = big ? { x: 108, y: 12, size: 22 } : { x: 113, y: 14, size: 17 };
  return svgUri(
    `<rect width="144" height="144" fill="${KEY_BG}"/>` +
    `<rect x="6" y="6" width="132" height="132" rx="14" fill="${fill}" fill-opacity="${fillOpacity}" stroke="${dim ? KEY_FRAME_DIM : KEY_FRAME}" stroke-width="2"/>` +
    (!imageBox ? '' : hasSwatch ? swatchSvg(swatch, 72, imageBox.y + imageBox.h / 2, Math.min(34, imageBox.h / 2 - 1)) : appearanceImage(look, 22, imageBox.y, 100, imageBox.h)) +
    textBlock(label, labelY, textColor, 700) +
    (number !== '' ? small(big ? 15 : 16, big ? 32 : 28, 'start', number, dim ? 1 : 0.75) : '') +
    (hasNote ? small(72, big ? 131 : 129, 'middle', note, big ? 0.75 : 0.6) : '') +
    (square ? `<rect x="${box.x}" y="${box.y}" width="${box.size}" height="${box.size}" rx="3" fill="${lit ? LIT : dim ? '#202020' : '#161616'}" stroke="${lit ? LIT : dim ? KEY_FRAME_DIM : KEY_FRAME}" stroke-width="1.5"/>` : ''));
}

/** Innholdet i en preset som MA3 sender det – «FF0000», «FFFFFF;FF0000» (ett felt per steg), «D100» (dimmernivå) –
 *  som farger til sirkelen på tasten. Tomt / ukjent = null. */
function parseSwatch(text) {
  const colors = String(text || '').split(';').map(part => {
    const dimmer = /^D(\d{1,3})$/.exec(part);
    if (dimmer) { const v = Math.round(Math.min(100, Number(dimmer[1])) * 2.55).toString(16).padStart(2, '0').toUpperCase(); return `#${v}${v}${v}`; }
    return /^[0-9A-F]{6}$/i.test(part) ? `#${part.toUpperCase()}` : null;
  }).filter(Boolean);
  return colors.length ? colors : null;
}

/** Sirkelen MA3 tegner for en preset i pool-vinduet: fylt med fargen, delt i sektorer (med klokka fra toppen) når
 *  preseten har flere steg. En tynn lys kant gjør at også svart og mørke farger synes. */
function swatchSvg(colors, cx, cy, r) {
  const edge = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#8A8A8A" stroke-width="1.5"/>`;
  if (colors.length === 1) return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${colors[0]}"/>${edge}`;
  const n = colors.length;
  const point = i => { const a = (i / n) * 2 * Math.PI; return `${(cx + r * Math.sin(a)).toFixed(2)},${(cy - r * Math.cos(a)).toFixed(2)}`; };
  return colors.map((color, i) => `<path d="M${cx},${cy} L${point(i)} A${r},${r} 0 0 1 ${point(i + 1)} Z" fill="${color}"/>`).join('') + edge;
}

/** «Preset 2.4» -> «2.4», «Quickey 5» -> «5» */
const numberOf = addr => addr.replace(/^\S+\s+/, '');

/** MA3 holder navn unike i en pool ved å henge på «#2», «#3» … («Odd», «Odd#2»). På en tast sier plasseringen hvilken
 *  det er, så endelsen skjules. Bare MA3s egen form uten mellomrom fjernes – «Take #2» er noe brukeren selv har skrevet. */
function cleanName(name) {
  return String(name || '').replace(/(?<=\S)#\d+$/, '');
}

/** Kort grønt blink i firkanten når en knapp trykkes, så du ser at trykket gikk gjennom. */
const FLASH_MS = 220;
function flashKey(entry, redraw) {
  entry.flashUntil = Date.now() + FLASH_MS;
  redraw();
  setTimeout(redraw, FLASH_MS + 20);
}
const isLit = entry => !!entry.state?.active || !!entry.pressed || (entry.flashUntil || 0) > Date.now();

// ---------------------------------------------------------------- X-taster
// En X-tast er executor 191–198 / 291–298. Knappen velges fra listen over X-taster som har innhold, viser
// objektets navn og utseende, og gjør som standard det tasten er satt til i MA3 (Go+, Flash, Toggle …).
const HOLD_FUNCTIONS = /^(Flash|Temp|Swap|Black)$/i;      // på mens knappen holdes -> «<funksjon> Off» ved slipp

/** settings.exec = «1.191». follow = 'yes' -> samme tastnummer på siden som er aktiv i MA3 («Page *.191»). */
function xkeyAddress(settings) {
  const m = /^(\d+)\.(\d+)$/.exec(settings.exec || '');
  if (!m) return null;
  return settings.follow === 'yes' ? `Page *.${m[2]}` : `Page ${m[1]}.${m[2]}`;
}

function xkeyFunction(x) {
  const chosen = x.settings.xpress || 'ma3';     // «xpress» (ikke «press») så den ikke kolliderer med sekvensens trykk-valg i delt Objekt-oppsett
  return chosen === 'ma3' ? x.state?.keyFunction || '' : chosen;
}

// Executor-flisen slik MA3 tegner den i playback-vinduet: executor-nummeret oppe til venstre og objektnummeret oppe
// til høyre, navnet, og cue-listen på tre linjer – cuen før, cuen som står, cuen som kommer. Cuen som står er blå når
// sekvensen går og bare innrammet når den står stille (MA3 viser da siste cue i midten og første cue som neste).
// Nederst den gule linjen «MST 100%» (cyan for speedmaster) med tastefunksjonen til høyre. Ingen grønn firkant.
const EXEC_FN_SHORT = { LearnSpeed: 'Learn', SelectFixtures: 'Select', DoubleSpeed: 'x2', HalfSpeed: '/2' };   // plassen ved siden av «MST 108 B» er knapp
const MA3_CUE_BLUE = '#0A0A8A';
function executorKeyImage(name, fn, options = {}) {
  if (bigText) return executorKeyImageBig(name, fn, options);          // små taster: færre og større linjer
  const { look = null, objectClass = '', objectNo = '', cueLine = '', prevCue = '', nextCue = '', master = '', active = false, pressed = false, number = '', loadedBlink = false } = options;
  const bar = objectClass === 'MasterSpeed' ? MA3_CYAN : MA3_GOLD;
  const font = 'font-family="Segoe UI, Arial, sans-serif"';
  const label = fitText(name, 122, [20, 18, 16, 14, 13], 1);
  // Lange cue-navn kuttes på tegn, som i MA3 – ikke på ord, for da ble «2 [1.2/UP/3.12/21.2]» til bare «2…».
  const cueText = (text, y, fill) => {
    const line = String(text || '').trim();
    return line ? `<text x="12" y="${y}" font-size="14" fill="${fill}" ${font}>${esc(line.length > 15 ? `${line.slice(0, 14)}…` : line)}</text>` : '';
  };
  // tre linjer à 22 px fra y = 47; uten naboer (én cue, eller eldre MA3-plugin) står cuen alene på midtlinjen
  const rows = !cueLine ? '' :
    cueText(prevCue, 63, '#9A9A9A') +
    (active
      // på en farget kropp (Appearance) får den blå linjen en lys kant, ellers forsvinner den mot f.eks. blått
      ? `<rect x="6" y="69" width="132" height="22" fill="${MA3_CUE_BLUE}"/>` +
        (look?.back ? '<rect x="7.25" y="69.75" width="129.5" height="20.5" fill="none" stroke="#FFFFFF" stroke-opacity="0.6" stroke-width="1.5"/>' : '')
      : `<rect x="7.5" y="69.5" width="129" height="21" fill="none" stroke="${look?.back ? '#D0D0D0' : '#6A6A70'}" stroke-width="1.5"/>`) +
    cueText(cueLine, 85, active ? '#FFFFFF' : '#C8C8C8') +
    (loadedBlink ? loadedRow(6, 91, 132, 22, 72, 107, 14) : cueText(nextCue, 107, '#9A9A9A'));
  // Samme skall som de andre tastene: flisen x 6–138, y 6–138 med avrundede hjørner (radius 14). Toppfeltet og
  // MST-linjen tegnes som former med flisens hjørner, så ingenting stikker utenfor (uten clip-path, som ikke alle
  // SVG-tegnere støtter).
  const R = 14;
  // Rammen følger objektets Appearance-farge: fargen selv når sekvensen går, en dempet utgave når den står stille.
  // Uten Appearance: lys grå når den går, ellers grå. Hvit et øyeblikk når tasten trykkes.
  const frame = pressed ? '#FFFFFF' : look?.back ? (active ? look.back.color : dimColor(look.back.color, 0.55)) : active ? '#CFCFCF' : KEY_FRAME;
  const topShape = (height, fill) => `<path d="M6,${6 + height} V${6 + R} A${R},${R} 0 0 1 ${6 + R},6 H${138 - R} A${R},${R} 0 0 1 138,${6 + R} V${6 + height} Z" fill="${fill}"/>`;
  const bottomShape = (y, fill) => `<path d="M6,${y} H138 V${138 - R} A${R},${R} 0 0 1 ${138 - R},138 H${6 + R} A${R},${R} 0 0 1 6,${138 - R} Z" fill="${fill}"/>`;
  return svgUri(
    `<rect width="144" height="144" fill="${KEY_BG}"/>` +
    // kroppen (bak cue-listen) er mørk, i objektets Appearance-farge når det har en
    `<rect x="6" y="6" width="132" height="132" rx="${R}" fill="#1B1B1D"/>` +
    (look?.back ? `<rect x="6" y="46" width="132" height="68" fill="${look.back.color}" fill-opacity="${Math.max(0.35, Math.min(0.7, look.back.alpha))}"/>` : '') +
    topShape(40, MA3_TILE) +
    topShape(17, '#1D1D1D') +
    `<text x="14" y="20" font-size="14" fill="#A8A8A8" ${font}>${esc(number)}</text>` +
    `<text x="130" y="20" font-size="14" fill="#A8A8A8" text-anchor="end" ${font}>${esc(objectNo)}</text>` +
    textBlock(label, 35, '#FFFFFF', 700) +
    rows +
    (pressed ? '<rect x="6" y="46" width="132" height="68" fill="#FFFFFF" fill-opacity="0.3"/>' : '') +
    // en speedmaster har ingen cue – MA3 viser tempoet midt på flisen
    (objectClass === 'MasterSpeed' && master ? `<text x="72" y="88" font-size="20" font-weight="600" fill="#FFFFFF" text-anchor="middle" ${font}>${esc(master)}</text>` : '') +
    bottomShape(114, bar) +
    `<text x="14" y="131" font-size="14" font-weight="700" fill="#1A1A1A" ${font}>${esc(master ? `MST ${master}` : 'MST')}</text>` +
    `<text x="130" y="131" font-size="13" font-weight="600" fill="#1A1A1A" text-anchor="end" ${font}>${esc(EXEC_FN_SHORT[fn] || (fn.length > 7 ? `${fn.slice(0, 6)}…` : fn))}</text>` +
    `<rect x="6" y="6" width="132" height="132" rx="${R}" fill="none" stroke="${frame}" stroke-width="${active || pressed ? 3 : 2}"/>`);
}

/** Executor-flisen for små taster (72–80 px, se drawFor). Der blir 14 px tekst til 7 px, så flisen har fire linjer i
 *  stedet for seks, alle med stor skrift: navnet, cuen som står (blå når sekvensen går), cuen som kommer, og nivået
 *  med tastefunksjonen. Executor- og objektnummeret og cuen før er utelatt. */
function executorKeyImageBig(name, fn, { look = null, objectClass = '', cueLine = '', nextCue = '', master = '', active = false, pressed = false, loadedBlink = false } = {}) {
  const speed = objectClass === 'MasterSpeed';
  const font = 'font-family="Segoe UI, Arial, sans-serif"';
  const label = fitText(name, 124, [19, 17, 15], 1);
  const clip = (text, max) => { const line = String(text || '').trim(); return line.length > max ? `${line.slice(0, max - 1)}…` : line; };
  const R = 14;
  const frame = pressed ? '#FFFFFF' : look?.back ? (active ? look.back.color : dimColor(look.back.color, 0.55)) : active ? '#CFCFCF' : KEY_FRAME;
  const topShape = (height, fill) => `<path d="M6,${6 + height} V${6 + R} A${R},${R} 0 0 1 ${6 + R},6 H${138 - R} A${R},${R} 0 0 1 138,${6 + R} V${6 + height} Z" fill="${fill}"/>`;
  const bottomShape = (y, fill) => `<path d="M6,${y} H138 V${138 - R} A${R},${R} 0 0 1 ${138 - R},138 H${6 + R} A${R},${R} 0 0 1 6,${138 - R} Z" fill="${fill}"/>`;
  const current = clip(cueLine, 11), next = clip(nextCue, 12);
  const fnText = EXEC_FN_SHORT[fn] || (fn.length > 6 ? `${fn.slice(0, 5)}…` : fn);
  return svgUri(
    `<rect width="144" height="144" fill="${KEY_BG}"/>` +
    `<rect x="6" y="6" width="132" height="132" rx="${R}" fill="#1B1B1D"/>` +
    (look?.back ? `<rect x="6" y="32" width="132" height="76" fill="${look.back.color}" fill-opacity="${Math.max(0.35, Math.min(0.7, look.back.alpha))}"/>` : '') +
    // navnet er en overskrift, ikke hovedsaken: lavt felt og moderat skrift, så cue-linjene får plassen
    topShape(26, MA3_TILE) +
    textBlock(label, 20, '#FFFFFF', 700) +
    (current
      ? (active
        ? `<rect x="6" y="35" width="132" height="34" fill="${MA3_CUE_BLUE}"/>` +
          (look?.back ? '<rect x="7.25" y="35.75" width="129.5" height="32.5" fill="none" stroke="#FFFFFF" stroke-opacity="0.6" stroke-width="1.5"/>' : '')
        : `<rect x="7.5" y="35.5" width="129" height="33" fill="none" stroke="${look?.back ? '#D0D0D0' : '#6A6A70'}" stroke-width="1.5"/>`) +
        `<text x="12" y="60" font-size="22" font-weight="700" fill="${active ? '#FFFFFF' : '#D0D0D0'}" ${font}>${esc(current)}</text>`
      : '') +
    (loadedBlink ? loadedRow(6, 72, 132, 33, 72, 96, 22)
      : next ? `<text x="12" y="95" font-size="20" fill="#A8A8A8" ${font}>${esc(next)}</text>` : '') +
    (pressed ? '<rect x="6" y="32" width="132" height="76" fill="#FFFFFF" fill-opacity="0.3"/>' : '') +
    (speed && master && !current ? `<text x="72" y="80" font-size="26" font-weight="700" fill="#FFFFFF" text-anchor="middle" ${font}>${esc(master)}</text>` : '') +
    bottomShape(108, speed ? MA3_CYAN : MA3_GOLD) +
    `<text x="13" y="131" font-size="20" font-weight="700" fill="#1A1A1A" ${font}>${esc(speed && !current ? 'SPEED' : master || 'MST')}</text>` +
    `<text x="131" y="131" font-size="19" font-weight="700" fill="#1A1A1A" text-anchor="end" ${font}>${esc(fnText)}</text>` +
    `<rect x="6" y="6" width="132" height="132" rx="${R}" fill="none" stroke="${frame}" stroke-width="${active || pressed ? 3 : 2}"/>`);
}

/** En dempet utgave av en farge («#FF0000», 0.55 -> «#7E0B0B»): blandet mot flisens mørke bunn. */
function dimColor(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  return `#${[n >> 16, (n >> 8) & 255, n & 255].map(c => Math.round(c + (0x14 - c) * amount).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

/** Flisen for executoren på addr («Page 1.191», «Page *.201») – brukes av X-tastene og av plass-knapper som viser executorer. */
function executorImage(addr, st, { label = '', fn = '', pressed = false } = {}) {
  const number = (st?.address || addr).replace('Page ', '').replace('*', '–');
  if (st?.exists) {
    return executorKeyImage(label || st.name || addr, fn,
      { look: st.look, objectClass: st.objectClass, objectNo: st.objectNo, cueLine: st.cueLine, prevCue: st.prevCue, nextCue: st.nextCue, master: st.master,
        active: !!st.active, pressed, number: number.replace(/^[^.]*\./, ''),       // MA3 viser bare «191», ikke siden
        loadedBlink: !!st.loaded && blinkOn });
  }
  // tom executor: mørk flis med bare nummeret, som i MA3 («1.191»; følger den aktiv side, bare «191»)
  return keyImage('', null, { dim: true, number: number.replace(/^–\./, ''), square: false });
}

function showXKey(context, x) {
  drawFor(context);
  const image = x.addr
    ? executorImage(x.addr, x.state, { label: x.settings.label, fn: xkeyFunction(x) || '', pressed: !!x.pressed || (x.flashUntil || 0) > Date.now() })
    : keyImage('Pick X-key', null, { dim: true });
  sd('setImage', context, { image });
}

function handleXKey(event, context, payload) {
  const x = xkeys.get(context);
  switch (event) {
    case 'willAppear':
    case 'didReceiveSettings': {
      const entry = x || { settings: {}, addr: null, state: null, bump: null };
      entry.settings = payload.settings || {};
      entry.addr = xkeyAddress(entry.settings);
      entry.state = entry.addr ? deckCache.get(`p|${entry.addr}`) ?? null : null;
      xkeys.set(context, entry);
      showXKey(context, entry);
      sendWatchList();
      break;
    }
    case 'willDisappear':
      xkeys.delete(context);
      break;
    case 'keyDown': {
      const fn = x && xkeyFunction(x);
      if (!x?.state?.exists || !x.state.address || !fn || /^empty$/i.test(fn)) { sd('showAlert', context); break; }
      sendCommand(`${fn} ${x.state.address}`);
      x.bump = HOLD_FUNCTIONS.test(fn) ? `${fn} Off ${x.state.address}` : null;
      x.pressed = true;
      flashKey(x, () => showXKey(context, x));
      break;
    }
    case 'keyUp':
      if (x?.bump) { sendCommand(x.bump); x.bump = null; }
      if (x?.pressed) { x.pressed = false; showXKey(context, x); }
      break;
    case 'propertyInspectorDidAppear':
      xkeyPi = context;
      sd('sendToPropertyInspector', context, { xkeys: xkeyList });
      sendWatchList();                                       // be følgeskriptet om listen med én gang
      break;
    case 'propertyInspectorDidDisappear':
      if (xkeyPi === context) xkeyPi = null;
      break;
  }
}

// ---------------------------------------------------------------- gruppe-velger
// En gruppe velges fra nedtrekkslisten over gruppene i showet (hentes live fra MA3). Trykk = «Group N» = velg
// gruppen (legg fixturene i programmeren). Knappen viser gruppens navn og Appearance-farge fra MA3.
// Med mappevalg («folder») fyller tasten plass-knappene med undergruppene N00–N10. Firkanten lyser grønt på mappen
// som er åpen, og området står nederst på tasten («300–310»), så en mappetast ikke forveksles med en vanlig gruppetast.
// Med «row» gjelder det samme uten trykk: plass-knappene til høyre på samme rad viser alltid undergruppene (se refreshSlots).
const isFolderKey = g => g.folder === 'open' || g.folder === 'both';
function showGroup(context, g) {
  drawFor(context);
  const label = g.settings?.label;
  const folder = isFolderKey(g);
  const open = folder && currentFolderNo() === g.no;
  const extra = { lit: isLit(g) || open, number: String(g.no), note: folder ? `${g.no * 100}–${g.no * 100 + FOLDER_SIZE - 1}` : '' };
  let image;
  if (!g.no) image = keyImage('Pick group', null, { dim: true });
  else if (g.state?.exists) image = keyImage(label || cleanName(g.state.name) || `Group ${g.no}`, g.state.look, extra);
  // Venter på MA3 / gruppen finnes ikke i showet. En mappe virker likevel (undergruppene kan finnes), så den dempes bare uten kontakt.
  else image = keyImage(label || `Group ${g.no}`, null, { ...extra, dim: !folder || !connected });
  sd('setImage', context, { image });
}

function handleGroup(event, context, payload, device) {
  const g = groupSelectors.get(context);
  switch (event) {
    case 'willAppear':
    case 'didReceiveSettings': {
      const entry = g || { settings: {}, no: null, addr: null, state: null, pressed: false, device: '', column: 0, row: 0 };
      entry.settings = payload.settings || {};
      const no = parseInt(entry.settings.fixgroup, 10);     // «fixgroup» (ikke «group») = fixture-gruppenr., for ikke å kollidere med feature-gruppen i delt Velg-oppsett
      entry.no = Number.isInteger(no) && no > 0 ? no : null;
      entry.addr = entry.no ? `Group ${entry.no}` : null;
      // folder: '' = bare velg gruppen · 'row' = velg gruppen; plass-knappene til høyre på raden viser undergruppene
      //         'open' = bare åpne mappen på de frie plass-knappene · 'both' = velg gruppen og åpne mappen
      entry.folder = ['row', 'open', 'both'].includes(entry.settings.folder) ? entry.settings.folder : '';
      if (device) entry.device = device;                    // hvor tasten ligger – «row» binder plass-knappene på samme rad
      if (payload.coordinates) { entry.column = payload.coordinates.column ?? 0; entry.row = payload.coordinates.row ?? 0; }
      entry.state = entry.addr ? deckCache.get(`p|${entry.addr}`) ?? null : null;
      groupSelectors.set(context, entry);
      showGroup(context, entry);
      refreshSlots();                                        // radens plass-knapper kan ha fått (eller mistet) gruppen sin
      break;
    }
    case 'willDisappear':
      groupSelectors.delete(context);
      refreshSlots();
      break;
    case 'keyDown':
      if (!g?.no) { sd('showAlert', context); break; }
      if (g.folder !== 'open') sendCommand(`Group ${g.no}`);
      if (isFolderKey(g)) openFolder(g.no, g.settings.label || g.state?.name);
      g.pressed = true;
      flashKey(g, () => { if (groupSelectors.get(context) === g) showGroup(context, g); });
      break;
    case 'keyUp':
      if (g?.pressed) { g.pressed = false; showGroup(context, g); }
      break;
    case 'propertyInspectorDidAppear':
      groupPi = context;
      sd('sendToPropertyInspector', context, { groups: { items: groupList } });
      sendWatchList();                                       // be følgeskriptet om gruppelisten med én gang
      break;
    case 'propertyInspectorDidDisappear':
      if (groupPi === context) { groupPi = null; sendWatchList(); }
      break;
  }
}

// ---------------------------------------------------------------- cue-velger
// Vri = bla i sekvensens cuer (bare visning – ingenting kjøres), trykk inn = gå til cuen du står på.
// Etter BROWSE_MS uten vri følger velgeren avspillingen igjen og viser cuen som faktisk står.
function cueIndex(c) {
  const cues = c.state?.cues || [];
  if (!cues.length) return -1;
  const browsing = Date.now() - c.browsedAt < BROWSE_MS;
  if (!browsing || c.index < 0 || c.index >= cues.length) {
    const at = cues.findIndex(q => q.no === c.state.current);
    c.index = at >= 0 ? at : 0;
  }
  return c.index;
}

function showCuePicker(context, c) {
  const st = c.state;
  const i = cueIndex(c);
  const cue = i >= 0 ? st.cues[i] : null;
  const title = c.settings.label || st?.seqName || c.settings.target || 'Pick sequence';
  const isCurrent = !!cue && cue.no === st.current;
  if (c.controller === 'Keypad') {
    sd('setTitle', context, { title: `${title}\n${cue ? `${cue.no} ${cue.name}` : '–'}` });
    return;
  }
  // Samme flis og cue-liste som faderen: cuen før, den hjulet står på, og cuen etter. Midtlinjen er blå når det er
  // cuen som går, bare innrammet når sekvensen står på den uten å gå, og gull når du har bladd til en annen cue
  // (trykk inn for å gå dit).
  if (!cue) {
    sd('setFeedback', context, { canvas: stripImage('', `<text x="12" y="19" font-size="12" font-weight="700" fill="#E6E6E6" ${STRIP_FONT}>${esc(title.length > 24 ? `${title.slice(0, 23)}…` : title)}</text>` +
      `<text x="12" y="62" font-size="14" fill="#9A9A9A" ${STRIP_FONT}>${st ? 'No cues' : 'Waiting for MA3'}</text>`) });
    return;
  }
  sd('setFeedback', context, { canvas: cueListImage(title, `${i + 1}/${st.cues.length}`, st.cues, i, isCurrent ? (st.active ? 'blue' : 'frame') : 'gold', '#E6E6E6') });
}

/** Skjermstripen som en cue-liste: en overskrift (venstre + høyre), og cuen før, cuen på midtlinjen og cuen etter.
 *  Midtlinjen: 'blue' = cuen som går (som i MA3), 'frame' = står der uten å gå, 'gold' = valgt, men ikke utført ennå. */
function cueListImage(headerLeft, headerRight, cues, i, mode, headerColor) {
  const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
  const row = (cue, y, fill, weight) => (cue
    ? `<text x="12" y="${y}" font-size="15" font-weight="${weight}" fill="${fill}" ${STRIP_FONT}>${esc(clip(`${cue.no} ${cue.name}`.trim(), 22))}</text>` : '');
  const bar = mode === 'frame'
    ? '<rect x="4.75" y="48.75" width="190.5" height="22.5" fill="none" stroke="#6A6A70" stroke-width="1.5"/>'
    : `<rect x="3" y="48" width="194" height="24" fill="${mode === 'blue' ? MA3_CUE_BLUE : MA3_GOLD}"/>`;
  return stripImage('',
    `<text x="12" y="19" font-size="12" font-weight="700" fill="${headerColor}" ${STRIP_FONT}>${esc(clip(headerLeft, headerRight ? 16 : 24))}</text>` +
    `<text x="188" y="19" font-size="12" fill="#A8A8A8" text-anchor="end" ${STRIP_FONT}>${esc(clip(headerRight, 14))}</text>` +
    row(cues[i - 1], 41, '#9A9A9A', 400) +
    bar +
    row(cues[i], 65, mode === 'gold' ? '#1A1A1A' : mode === 'blue' ? '#FFFFFF' : '#C8C8C8', 700) +
    row(cues[i + 1], 89, '#9A9A9A', 400));
}

function handleCuePicker(event, context, payload) {
  const c = cuePickers.get(context);
  const seq = c?.state?.seqNo ? `Sequence ${c.state.seqNo}` : null;
  switch (event) {
    case 'willAppear':
    case 'didReceiveSettings': {
      const entry = c || { index: -1, browsedAt: 0, timer: null };
      entry.settings = payload.settings || {};
      entry.controller = payload.controller;
      entry.state = validTarget(entry.settings.target) ? deckCache.get(`c|${entry.settings.target.trim()}`) ?? null : null;
      cuePickers.set(context, entry);
      // Hjul som lå på decken fra før kan huske den gamle layouten – be om flis-layouten uansett.
      if (payload.controller === 'Encoder') sd('setFeedbackLayout', context, { layout: 'layouts/knob.json' });
      showCuePicker(context, entry);
      sendWatchList();
      break;
    }
    case 'willDisappear':
      clearTimeout(c?.timer);
      cuePickers.delete(context);
      break;
    case 'dialRotate': {
      const cues = c?.state?.cues || [];
      if (!cues.length) break;
      c.index = Math.max(0, Math.min(cues.length - 1, cueIndex(c) + payload.ticks));
      c.browsedAt = Date.now();
      clearTimeout(c.timer);
      c.timer = setTimeout(() => { if (cuePickers.get(context) === c) showCuePicker(context, c); }, BROWSE_MS + 50);   // tilbake til aktiv cue
      showCuePicker(context, c);
      break;
    }
    case 'dialDown': {
      const i = c ? cueIndex(c) : -1;
      if (i < 0 || !seq) { sd('showAlert', context); break; }
      sendCommand(`Goto ${seq} Cue ${c.state.cues[i].no}`);
      c.browsedAt = 0;                                       // ferdig med å bla – følg avspillingen
      break;
    }
    case 'touchTap':
      if (seq) sendCommand(`${payload.hold ? 'Off' : 'Go+'} ${seq}`);
      break;
    case 'keyDown':
      if (seq) sendCommand(`Go+ ${seq}`);
      break;
  }
}

// ---------------------------------------------------------------- parameterhjul
// Ett hjul, mange parametere: vri = bla mellom parameterne i listen, trykk inn = juster, vri = endre verdien,
// trykk inn igjen (eller vent ADJUST_MS) = tilbake til listen. En parameter er en egenskap på alle objekter i en
// pool som har en bestemt tag – «Wings = MAtricks Tag "SFX_WINGS" Property "XWings" | 0..8» – eller en fri
// kommando med {v} der verdien skal stå («Speed = Master 3.1 At {v} | 0..100»; den kan ikke leses tilbake).
const DEFAULT_PARAMS = 'Wings = MAtricks Tag "SFX_WINGS" Property "XWings" | 0..8';

function parseParams(text) {
  const entries = [];
  for (const raw of String(text || DEFAULT_PARAMS).split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const entry = { name: '', min: 0, max: 10, step: 1, watch: null, pending: null, pendingAt: 0, sendTimer: null };
    const range = line.match(/\|\s*(-?[\d.,]+)\s*(?:\.\.+|-|–|til|thru)\s*(-?[\d.,]+)\s*(?:(?:step|steg)\s*([\d.,]+))?\s*$/i);
    if (range) {
      const num = s => Number(String(s).replace(',', '.'));
      entry.min = Math.min(num(range[1]), num(range[2]));
      entry.max = Math.max(num(range[1]), num(range[2]));
      if (range[3] && num(range[3]) > 0) entry.step = num(range[3]);
      line = line.slice(0, range.index).trim();
    }
    const eq = line.match(/^([^="'{}]+?)\s*=\s*(.+)$/);
    if (eq) { entry.name = eq[1].trim(); line = eq[2].trim(); }
    // MA3s egen skrivemåte, slik den står i en makro: «Set MAtricks 1 Thru 20 Property "XWINGS" "5" If Tag "SFX_WINGS" + "Dummy"».
    // Vi sender IKKE kommandoen: finnes ikke taggen, dropper MA3 filteret og endrer hele området. MA3 Deck-pluginen finner
    // objektene selv – ukjent tag treffer ingenting, og verdien kan leses tilbake.
    const macro = line.match(/^Set\s+([A-Za-z]+)\s*((?:\d+)?(?:\s*Thru(?:\s*\d+)?)?)\s+Property\s+["']?(\w+)["']?(?:\s+(?:"[^"]*"|'[^']*'|[^\s"']+))?\s+If\s+Tags?\s+(.+)$/i);
    // Kortformen: «MAtricks Tag "X" Property "XWings"»
    const tagged = macro ? null : line.match(/^(?:Set\s+)?([A-Za-z]+)(?:\s+Thru)?\s+(?:If\s+)?Tags?\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s+Property\s+["']?(\w+)["']?/i);
    if (macro || tagged) {
      entry.pool = (macro || tagged)[1];
      entry.prop = macro ? macro[3] : tagged[5];
      entry.tag = macro
        ? macro[4].split('+').map(t => t.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean).join('+')
        : (tagged[2] || tagged[3] || tagged[4]).trim();
      entry.range = '';
      const span = macro && macro[2].trim().match(/^(\d+)?\s*(Thru)?\s*(\d+)?$/i);
      if (span && (span[1] || span[3])) entry.range = span[2] ? `${span[1] || ''}-${span[3] || ''}` : `${span[1]}-${span[1]}`;
      entry.watch = `${entry.pool}|${entry.tag}|${entry.prop}${entry.range ? `|${entry.range}` : ''}`;
      if (!entry.tag || /[\t|\n]/.test(entry.tag)) { entry.invalid = true; entry.watch = null; }
    } else if (line.includes('{v}')) {
      entry.command = line;
    } else {
      entry.invalid = true;
    }
    if (!entry.name) entry.name = entry.prop || line.slice(0, 16);
    entries.push(entry);
  }
  return entries;
}

// MAtricks-hjulet: ingenting skrives for hånd. Taggen velges fra showets egne tagger, og egenskapene og grensene står her
// (MA3 klipper ikke selv – XWings 999 blir godtatt – så grensene er våre). {A} = aksen som er valgt (X, Y eller Z).
const MATRICKS_PARAMS = [
  { key: 'wings', name: 'Wings', prop: '{A}WINGS', min: 0, max: 16, step: 1 },
  { key: 'groups', name: 'Groups', prop: '{A}GROUP', min: 0, max: 32, step: 1 },
  { key: 'blocks', name: 'Blocks', prop: '{A}BLOCK', min: 0, max: 32, step: 1 },
  { key: 'width', name: 'Width', prop: '{A}WIDTH', min: 0, max: 32, step: 1 },
  { key: 'shift', name: 'Shift', prop: '{A}SHIFT', min: -32, max: 32, step: 1 },
  { key: 'shuffle', name: 'Shuffle', prop: '{A}SHUFFLE', min: 0, max: 32, step: 1 },
  { key: 'phasefrom', name: 'Phase From', prop: 'PHASEFROM{A}', min: -720, max: 720, step: 15 },
  { key: 'phaseto', name: 'Phase To', prop: 'PHASETO{A}', min: -720, max: 720, step: 15 },
  { key: 'speedfrom', name: 'Speed From', prop: 'SPEEDFROM{A}', min: 0, max: 300, step: 1 },
  { key: 'speedto', name: 'Speed To', prop: 'SPEEDTO{A}', min: 0, max: 300, step: 1 },
  { key: 'fadefrom', name: 'Fade From', prop: 'FADEFROM{A}', min: 0, max: 10, step: 0.1 },
  { key: 'fadeto', name: 'Fade To', prop: 'FADETO{A}', min: 0, max: 10, step: 0.1 },
  { key: 'delayfrom', name: 'Delay From', prop: 'DELAYFROM{A}', min: 0, max: 10, step: 0.1 },
  { key: 'delayto', name: 'Delay To', prop: 'DELAYTO{A}', min: 0, max: 10, step: 0.1 },
  // Sammensatte – det du faktisk vil styre på en bump-side:
  //   both  = samme verdi på begge egenskapene (én «Fade» i stedet for Fade From + Fade To)
  //   swipe = tiden et sveip bruker over lampene; retningen (hvilken av From/To som er 0) beholdes – den settes av look-tastene
  { key: 'fade', name: 'Fade In', prop: 'FADEFROM{A}', prop2: 'FADETO{A}', mode: 'both', min: 0, max: 10, step: 0.1 },
  { key: 'swipe', name: 'Swipe Time', prop: 'DELAYFROM{A}', prop2: 'DELAYTO{A}', mode: 'swipe', min: 0, max: 10, step: 0.1 },
  // Tiden lyset bruker på å gå UT når sekvensen slås av (Temp-tast slippes). Ligger i sekvensens OffCue, så det er
  // SEKVENSENE som må ha taggen (MA3 Deck-pluginen oversetter OFFFADE til OffCue-ens fade).
  { key: 'fadeout', name: 'Fade Out', pool: 'Sequence', prop: 'OFFFADE', min: 0, max: 10, step: 0.1 },
];
const MATRICKS_DEFAULT = 'wings,groups,blocks,width,shift,shuffle,phasefrom,phaseto';

function matricksEntries(settings) {
  const tag = String(settings.tag || '').trim();
  if (!tag || /[\t|\n+]/.test(tag)) return [];
  const axis = ['X', 'Y', 'Z'].includes(settings.axis) ? settings.axis : 'X';
  const chosen = new Set(String(settings.params ?? MATRICKS_DEFAULT).split(',').map(k => k.trim()).filter(Boolean));
  return MATRICKS_PARAMS.filter(p => chosen.has(p.key)).map(p => {
    const pool = p.pool || 'MAtricks';
    const prop = p.prop.replace('{A}', axis);
    const prop2 = p.prop2 ? p.prop2.replace('{A}', axis) : null;
    return { name: axis === 'X' || !p.prop.includes('{A}') ? p.name : `${p.name} ${axis}`, min: p.min, max: p.max, step: p.step, pool, tag, prop, prop2, mode: p.mode || '', range: '',
      watch: `${pool}|${tag}|${prop}`, watch2: prop2 ? `${pool}|${tag}|${prop2}` : null, dir: 'to', pending: null, pendingAt: 0, sendTimer: null };
  });
}

const paramDecimals = e => (String(e.step).split('.')[1] || '').length;
const paramFormat = (e, v) => v.toFixed(paramDecimals(e));
/** MA3 viser f.eks. «None» for 0 wings og «45°» for en fase – vi regner med tallet. */
function paramNumber(text) {
  const n = parseFloat(String(text ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}
const paramRemote = e => (e.watch && connected ? deckCache.get(`t|${e.watch}`) ?? null : null);
/** Det vi nettopp har stilt inn gjelder til MA3 har rukket å svare med det samme. */
const paramPending = e => (e.pending !== null && Date.now() - e.pendingAt < 800 ? e.pending : null);

const paramRemote2 = e => (e.watch2 && connected ? deckCache.get(`t|${e.watch2}`) ?? null : null);

/** Sveip: tiden er den største av Delay From / Delay To; hvilken som er størst er retningen (huskes når begge er 0). */
function swipeState(e) {
  const from = paramNumber(paramRemote(e)?.value), to = paramNumber(paramRemote2(e)?.value);
  if (from !== to) e.dir = from > to ? 'from' : 'to';
  return { time: Math.max(from, to), dir: e.dir };
}

function paramValue(e) {
  const pending = paramPending(e);
  if (pending !== null) return pending;
  const remote = paramRemote(e);
  if (remote) return e.mode === 'swipe' ? swipeState(e).time : paramNumber(remote.value);
  return e.pending;                                          // frie kommandoer: det vi sendte sist (null = ukjent)
}

function paramText(e) {
  const pending = paramPending(e);
  const remote = paramRemote(e);
  if (e.mode === 'swipe' && (pending !== null || remote)) {
    const time = paramFormat(e, pending !== null ? pending : swipeState(e).time);
    return e.dir === 'from' ? `← ${time}` : `${time} →`;
  }
  if (pending !== null) return paramFormat(e, pending);
  if (remote) return remote.value.trim() || '0';
  return e.pending === null ? '–' : paramFormat(e, e.pending);
}

function showParamWheel(context, p) {
  const e = p.entries[p.index];
  const label = p.settings.label || (p.matricks ? p.settings.tag || 'MAtricks' : 'Parameter');
  if (p.controller === 'Keypad') {
    sd('setTitle', context, { title: e ? `${e.name}\n${paramText(e)}` : label });
    return;
  }
  // Samme flis og knott som masterne. Fargen på ringen sier hva hjulet gjør AKKURAT NÅ:
  //   gul  = blar (vri = neste/forrige parameter)      grønn = justerer (vri = endrer verdien)
  const small = (y, text, fill) => `<text x="102" y="${y}" font-size="11" font-weight="600" fill="${fill}" ${STRIP_FONT}>${esc(text)}</text>`;
  const header = small(19, label.length > 14 ? `${label.slice(0, 13)}…` : label, '#9A9A9A');
  if (!e) {
    const todo = !p.matricks ? 'Enter parameters' : p.settings.tag ? 'Pick parameters' : 'Pick a tag in the settings';
    sd('setFeedback', context, { canvas: stripImage(ringSvg(0, 0, MA3_GOLD, '–', false), header + stripLabel(todo, 56, [13, 12], 3, 88)) });
    return;
  }
  const remote = paramRemote(e);
  const value = paramValue(e);
  let problem = '';
  if (e.invalid) problem = 'Can\'t read the line';
  else if (e.watch && !connected) problem = 'No contact with MA3';
  else if (e.watch && remote && remote.count === 0) problem = `No ${e.pool} with tag ${e.tag}`;
  const known = !problem && value !== null;
  const span = e.max - e.min || 1;
  const at = known ? (Math.max(e.min, Math.min(e.max, value)) - e.min) / span : 0;
  const zero = e.min < 0 && e.max > 0 ? -e.min / span : 0;                  // tosidig (Shift, Phase): buen vokser fra midten
  const adjusting = p.adjusting && !problem;
  const ring = ringSvg(zero, at, adjusting ? LIT : MA3_GOLD, known ? paramText(e) : '–', known);
  let bottom;
  if (problem) bottom = stripLabel(problem, 74, [11], 3, 90);
  else if (adjusting) bottom = small(88, `${paramFormat(e, e.min)} – ${paramFormat(e, e.max)}${remote && remote.count > 1 ? `  ·  ${remote.count} obj` : ''}`, LIT);
  else if (p.entries.length <= 12) {
    // hvor i listen vi står: én prikk per parameter
    bottom = p.entries.map((_, i) => `<circle cx="${105 + i * 7.5}" cy="85" r="${i === p.index ? 3 : 2}" fill="${i === p.index ? '#FFFFFF' : '#5A5A5A'}"/>`).join('');
  } else bottom = small(88, `${p.index + 1} / ${p.entries.length}`, '#9A9A9A');
  sd('setFeedback', context, { canvas: stripImage(ring, header + stripLabel(e.name, problem ? 36 : 50, problem ? [15, 13] : undefined, problem ? 1 : 2) + bottom) });
}

/** Setter én egenskap på alle objekter i poolen som har taggen (MA3 Deck-pluginen gjør jobben – stille, og ukjent tag treffer ingenting). */
function sendTagged(pool, tag, prop, value, range = '') {
  udpSend(Buffer.from(`T\t${pool}\t${tag}\t${prop}\t${value}${range ? `\t${range}` : ''}`));
}

function sendParam(e) {
  if (e.pending === null) return;
  const text = paramFormat(e, e.pending);
  if (e.command) { sendCommand(e.command.replaceAll('{v}', text)); return; }
  if (!e.watch) return;
  if (e.mode === 'both') {
    sendTagged(e.pool, e.tag, e.prop, text, e.range);
    sendTagged(e.pool, e.tag, e.prop2, text, e.range);
  } else if (e.mode === 'swipe') {
    // Bare tiden endres. MA3 Deck-pluginen beholder retningen PER OBJEKT, så to MAtricks med samme tag kan sveipe
    // hver sin vei (midten→venstre og midten→høyre) og likevel styres av ett hjul.
    sendTagged(e.pool, e.tag, `SWIPETIME${e.prop.slice(-1)}`, text, e.range);
  } else {
    sendTagged(e.pool, e.tag, e.prop, text, e.range);
  }
}

function changeParam(context, p, e, ticks, wrap = false) {
  if (!e || e.invalid) { sd('showAlert', context); return; }
  const remote = paramRemote(e);
  if (e.watch && (!remote || remote.count === 0)) { sd('showAlert', context); return; }   // ukjent verdi: ikke endre noe i blinde
  const from = paramValue(e) ?? e.min;
  // Lange områder (Phase, tider): rolig vri = ett steg, rask vri = større sprang.
  const long = (e.max - e.min) / e.step > 40;
  const steps = long ? ticks * Math.min(4, Math.abs(ticks)) : ticks;
  let to = from + steps * e.step;
  if (wrap && to > e.max) to = e.min;
  to = Number(Math.max(e.min, Math.min(e.max, to)).toFixed(6));
  e.pending = to;
  e.pendingAt = Date.now();
  if (!e.sendTimer) e.sendTimer = setTimeout(() => { e.sendTimer = null; sendParam(e); }, 40);       // samle raske vridninger
  showParamWheel(context, p);
}

/** Felles for «MA3 MAtricks» (tag fra liste, innebygde egenskaper) og «MA3 Parameter» (fri tekstliste). */
function handleParamWheel(event, context, payload, matricks = false) {
  const p = paramWheels.get(context);
  const leaveAdjust = () => { if (paramWheels.get(context) === p && p.adjusting) { p.adjusting = false; showParamWheel(context, p); } };
  const touch = () => { clearTimeout(p.timer); p.timer = setTimeout(leaveAdjust, ADJUST_MS); };
  switch (event) {
    case 'willAppear':
    case 'didReceiveSettings': {
      const entry = p || { index: 0, adjusting: false, timer: null };
      const current = entry.entries?.[entry.index]?.name;
      entry.settings = payload.settings || {};
      entry.controller = payload.controller;
      for (const e of entry.entries || []) clearTimeout(e.sendTimer);
      entry.matricks = matricks;
      // Hjul som lå på decken fra før husker den gamle tekst-layouten – be om knott-layouten uansett.
      if (event === 'willAppear' && payload.controller === 'Encoder') sd('setFeedbackLayout', context, { layout: 'layouts/knob.json' });
      entry.entries = matricks ? matricksEntries(entry.settings) : parseParams(entry.settings.entries);
      const keep = entry.entries.findIndex(e => e.name === current);             // stå på samme parameter når listen redigeres
      entry.index = keep >= 0 ? keep : Math.min(entry.index, Math.max(0, entry.entries.length - 1));
      paramWheels.set(context, entry);
      showParamWheel(context, entry);
      sendWatchList();
      break;
    }
    case 'willDisappear':
      clearTimeout(p?.timer);
      for (const e of p?.entries || []) clearTimeout(e.sendTimer);
      paramWheels.delete(context);
      sendWatchList();
      break;
    case 'dialRotate':
      if (!p?.entries.length) break;
      if (p.adjusting) {
        changeParam(context, p, p.entries[p.index], payload.ticks);
        touch();
      } else {
        p.index = (((p.index + payload.ticks) % p.entries.length) + p.entries.length) % p.entries.length;
        showParamWheel(context, p);
      }
      break;
    case 'dialDown':
    case 'touchTap':
      if (!p?.entries.length) { sd('showAlert', context); break; }
      p.adjusting = !p.adjusting;
      if (p.adjusting) touch(); else clearTimeout(p.timer);
      showParamWheel(context, p);
      break;
    case 'keyDown':                                          // på en vanlig knapp: ett steg opp, og rundt til laveste verdi
      if (p?.entries.length) changeParam(context, p, p.entries[p.index], 1, true);
      break;
    case 'propertyInspectorDidAppear':
      // Alltid – den kombinerte innstillingssiden bruker tag/parameter-dataene i «Enkel»-modus, og vi vet ikke
      // hvilken modus siden står i når den åpnes (brukeren kan også bytte modus mens den er åpen).
      matricksPi = context;
      sd('sendToPropertyInspector', context, { params: MATRICKS_PARAMS.map(({ key, name }) => ({ key, name })), defaults: MATRICKS_DEFAULT });
      // En liste vi allerede har vises med én gang; ellers står «Henter fra MA3 …» til svaret kommer (innen et sekund).
      if (!connected || tagList.length) sd('sendToPropertyInspector', context, { tags: connected ? tagList : [], connected });
      sendWatchList();                                       // be MA3 om tag-listen med én gang
      break;
    case 'propertyInspectorDidDisappear':
      if (matricksPi === context) { matricksPi = null; sendWatchList(); }
      break;
  }
}

// ---------------------------------------------------------------- look-taster
// Ferdige MAtricks-oppsett på én tast: «Swipe →», «Swipe ←», «Center Out», «Center In», «Random», «Together».
// Tasten setter RETNINGEN (hvilken av Delay From / Delay To som er 0, Wings, Shuffle) på alle MAtricks med taggen;
// TIDEN beholdes fra det som står (den stilles med «Swipe Time» på MAtricks-hjulet). Firkanten lyser grønt på
// looken som gjelder nå. from/to: 1 = sveipetiden, 0 = ingen forsinkelse.
const MATRICKS_LOOKS = {
  right: { name: 'Swipe →', from: 0, to: 1, wings: 0, shuffle: false },
  left: { name: 'Swipe ←', from: 1, to: 0, wings: 0, shuffle: false },
  out: { name: 'Center Out', from: 1, to: 0, wings: 2, shuffle: false },
  in: { name: 'Center In', from: 0, to: 1, wings: 2, shuffle: false },
  random: { name: 'Random', from: 0, to: 1, wings: 0, shuffle: true },
  together: { name: 'Together', from: 0, to: 0, wings: 0, shuffle: false },
};
/** «tag|akse» -> siste sveipetid som ikke var 0, så «Together» og tilbake til «Swipe →» ikke mister tiden */
const lastSwipeTime = new Map();

function lookState(k) {
  const read = w => (connected ? deckCache.get(`t|${w}`) ?? null : null);
  const from = read(k.watches.from);
  if (!from) return null;
  const n = key => paramNumber(read(k.watches[key])?.value);
  const state = { count: from.count, from: n('from'), to: n('to'), wings: n('wings'), shuffle: n('shuffle') };
  const time = Math.max(state.from, state.to);
  if (time > 0) lastSwipeTime.set(k.memoryKey, time);
  return state;
}

function lookIsActive(look, st) {
  if (!st || st.count === 0) return false;
  if (look.shuffle) return st.shuffle > 0 && Math.max(st.from, st.to) > 0;
  if (st.shuffle > 0) return false;
  if (look.from === look.to) return st.from === st.to;                                  // Together: ingen forskyvning
  const winged = st.wings >= 2;
  return winged === (look.wings >= 2) && (look.from > look.to ? st.from > st.to : st.to > st.from);
}

function showLookKey(context, k) {
  drawFor(context);
  const look = MATRICKS_LOOKS[k.settings.look];
  const tag = String(k.settings.tag || '').trim();
  if (!tag || !look) { sd('setImage', context, { image: keyImage(tag ? 'Pick look' : 'Pick tag', null, { dim: true }) }); return; }
  const st = lookState(k);
  const number = tag.length > 9 ? `${tag.slice(0, 8)}…` : tag;
  const missing = !st || st.count === 0;
  const note = !connected ? '' : st && st.count === 0 ? 'none with tag' : '';
  const lit = k.pressed || (k.flashUntil || 0) > Date.now() || lookIsActive(look, st);
  sd('setImage', context, { image: keyImage(k.settings.label || look.name, null, { dim: missing, lit, number, note }) });
}

function handleLookKey(event, context, payload) {
  const k = lookKeys.get(context);
  switch (event) {
    case 'willAppear':
    case 'didReceiveSettings': {
      const entry = k || { pressed: false, flashUntil: 0 };
      entry.settings = payload.settings || {};
      const tag = String(entry.settings.tag || '').trim();
      const axis = ['X', 'Y', 'Z'].includes(entry.settings.axis) ? entry.settings.axis : 'X';
      entry.axis = axis;
      entry.memoryKey = `${tag}|${axis}`;
      entry.watches = tag && !/[\t|\n+]/.test(tag)
        ? { from: `MAtricks|${tag}|DELAYFROM${axis}`, to: `MAtricks|${tag}|DELAYTO${axis}`, wings: `MAtricks|${tag}|${axis}WINGS`, shuffle: `MAtricks|${tag}|${axis}SHUFFLE` }
        : {};
      lookKeys.set(context, entry);
      showLookKey(context, entry);
      sendWatchList();
      break;
    }
    case 'willDisappear':
      lookKeys.delete(context);
      sendWatchList();
      break;
    case 'keyDown': {
      const look = k && MATRICKS_LOOKS[k.settings.look];
      const st = k && lookState(k);
      if (!look || !st || st.count === 0) { sd('showAlert', context); break; }           // ukjent tilstand: ikke endre noe i blinde
      const tag = k.settings.tag.trim(), a = k.axis;
      // Tiden som står beholdes; står det ingen, brukes den sist brukte – og ellers tiden fra innstillingene.
      const fallback = Number(k.settings.time) > 0 ? Number(k.settings.time) : 0.5;
      const time = (Math.max(st.from, st.to) || lastSwipeTime.get(k.memoryKey) || fallback).toFixed(2);
      sendTagged('MAtricks', tag, `DELAYFROM${a}`, look.from ? time : '0');
      sendTagged('MAtricks', tag, `DELAYTO${a}`, look.to ? time : '0');
      sendTagged('MAtricks', tag, `${a}WINGS`, String(look.wings));
      sendTagged('MAtricks', tag, `${a}SHUFFLE`, look.shuffle ? String(1 + Math.floor(Math.random() * 31)) : '0');   // nytt tilfeldig mønster per trykk
      k.pressed = true;
      flashKey(k, () => { if (lookKeys.get(context) === k) showLookKey(context, k); });
      break;
    }
    case 'keyUp':
      if (k?.pressed) { k.pressed = false; showLookKey(context, k); }
      break;
    case 'propertyInspectorDidAppear':
      matricksPi = context;
      sd('sendToPropertyInspector', context, { looks: Object.entries(MATRICKS_LOOKS).map(([key, l]) => ({ key, name: l.name })) });
      if (!connected || tagList.length) sd('sendToPropertyInspector', context, { tags: connected ? tagList : [], connected });
      sendWatchList();
      break;
    case 'propertyInspectorDidDisappear':
      if (matricksPi === context) { matricksPi = null; sendWatchList(); }
      break;
  }
}

// ---------------------------------------------------------------- sidehjul og plass-knapper
// Sidehjulet (hjul 4) eier en liste med sider. Hver side er en KILDE i showet som er åpent – «Features»,
// eller et pool-objekt å telle videre fra («Group 1», «Quickey 1», «Preset 2.1», «Sequence 101»).
// Plass-knappene har ingen egne innstillinger: plass n viser objekt nr. n fra gjeldende side, med objektets
// Appearance og navn. Faste knapper er vanlige handlinger og påvirkes ikke.
const FEATURE_GROUPS = ['Dimmer', 'Position', 'Gobo', 'Color', 'Beam', 'Focus', 'Control', 'Shapers', 'Video'];
const DEFAULT_PAGES = 'Features\nGroups = Group 1\nKeys = Quickey 1';
/** context -> { settings, controller, device, column, row, templates, pages: [{ name, source }], index, scroll, turned, shownAt, chosenAt } */
const pagers = new Map();
let pagerClock = 0;             // teller opp for hver visning / hvert valg, så «sist» kan sammenlignes
/** enhet -> { pages, index } for sidehjulet/modustasten brukeren sist valgte der – så valget overlever et sidebytte i Stream Deck */
const lastChosen = new Map();
/** context -> { device, column, row, range, item, state, holdTimer, held, bump } */
const slots = new Map();

// Gruppemapper: gruppe N er en «mappe» med undergruppene N00 … N10 (gruppe 3 -> 300–310, gruppe 4 -> 400–410).
// En mappe er bare en side for plass-knappene, så alt hentes live fra showet – ingenting lagres i Stream Deck-profilen.
// Den åpnes med en gruppetast («MA3 Velg» med mappevalg) eller ved å bla i sidehjulet når siden «Folders» står i listen.
const FOLDER_SIZE = 11;
/** Mappe åpnet med en gruppetast. Overstyrer sidehjulets side til hjulet flyttes; null = følg sidehjulet. */
let folderPage = null;
const folderPageFor = (no, name) => ({ name: cleanName(name) || `Group ${no}`, source: `Group ${no * 100}`, verb: null, limit: FOLDER_SIZE, folder: no });

// MA3s nøkkelord for pool-objekter, med vanlige skrivemåter («Quickkey», «Quick keys», «Groups», «Seq» …).
const POOL_KEYWORDS = ['Quickey', 'Group', 'Sequence', 'Preset', 'Macro', 'World', 'Filter', 'View', 'Plugin', 'Timecode', 'Timer', 'Layout', 'MAtricks', 'Appearance', 'Page', 'DataPool', 'Sound', 'Scribble', 'Configuration'];
const POOL_ALIASES = { quickkey: 'Quickey', qk: 'Quickey', key: 'Quickey', seq: 'Sequence', sequ: 'Sequence', grp: 'Group', gruppe: 'Group', sekvens: 'Sequence', makro: 'Macro', matrick: 'MAtricks', exec: 'Page', executor: 'Page' };

/** «Quick keys» -> «Quickey». Ukjente ord returneres som null, så sidehjulet kan si fra i stedet for å vise tomme knapper. */
function poolKeyword(word) {
  const key = word.toLowerCase().replace(/\s+/g, '');
  for (const candidate of [key, key.replace(/s$/, '')]) {
    if (POOL_ALIASES[candidate]) return POOL_ALIASES[candidate];
    const hit = POOL_KEYWORDS.find(k => k.toLowerCase() === candidate);
    if (hit) return hit;
  }
  return null;
}

function parsePages(text) {
  const pages = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const eq = line.indexOf('=');
    const spec = (eq >= 0 ? line.slice(eq + 1) : line).trim();
    const givenName = eq >= 0 ? line.slice(0, eq).trim() : '';
    const feat = /^features?(?:\s+(\d+))?$/i.exec(spec);                      // «Features 5» = start på 5. gruppe (Beam)
    const fold = /^folders?(?:\s+(\d+)\s*(?:-|–|\.\.+|thru|til)\s*(\d+))?$/i.exec(spec);   // «Folders» = gruppe 1–10, «Folders 1-20»
    // «Page *.201» = executor 201 på siden som er aktiv i MA3 akkurat nå
    const pool = /^(?:(Flash|Temp|Toggle|Go\+|Go-|Select|Top|On|Off)\s+)?([A-Za-z]+(?: [A-Za-z]+)?)\s*((?:(?:\d+|\*)\.)*\d+)$/i.exec(spec);
    const keyword = pool && poolKeyword(pool[2]);
    if (feat) pages.push({ name: givenName || 'Features', features: Math.max(1, Number(feat[1]) || 1) });
    else if (fold) pages.push({ name: givenName || 'Folders', folders: { from: Math.min(Number(fold[1]) || 1, Number(fold[2]) || 10), to: Math.max(Number(fold[1]) || 1, Number(fold[2]) || 10) } });
    else if (keyword) pages.push({ name: givenName || `${keyword} ${pool[3]}`, source: `${keyword} ${pool[3]}`, verb: pool[1] || null });
    else pages.push({ name: givenName || spec, invalid: spec });              // vises som «Ukjent kilde» på hjulet
  }
  return pages.length ? pages : parsePages(DEFAULT_PAGES);
}

/** «Folders»-linjen blir én side per gruppe som finnes i området, med gruppens navn fra showet. */
function expandPages(templates) {
  const pages = [];
  for (const t of templates) {
    if (!t.folders) { pages.push(t); continue; }
    const found = groupList.filter(g => g.no >= t.folders.from && g.no <= t.folders.to).sort((a, b) => a.no - b.no);
    for (const g of found) pages.push(folderPageFor(g.no, g.name));
    if (!found.length) pages.push({ name: t.name, empty: true });           // ingen grupper i området (ennå)
  }
  return pages;
}

const wantsGroupList = () => [...pagers.values()].some(p => p.templates?.some(t => t.folders));

/** Sidehjulet eller modustasten som styrer plass-knappene på en enhet: den brukeren sist tok i. Er ingen rørt ennå, går
 *  et hjul foran taster (sist viste hjul), og blant modustaster den som står øverst til venstre. En enhet uten egne
 *  følger en annens – plassene på en deck uten hjul følger sidehjulet på en Stream Deck +. Uten enhet: på tvers av alle. */
function activePager(device) {
  const all = [...pagers.values()];
  const own = device === undefined ? [] : all.filter(p => p.device === device);
  const isBetter = (a, b) => {
    if ((a.chosenAt || 0) !== (b.chosenAt || 0)) return (a.chosenAt || 0) > (b.chosenAt || 0);
    const dialA = a.controller !== 'Keypad', dialB = b.controller !== 'Keypad';
    if (dialA !== dialB) return dialA;
    if (dialA) return a.shownAt > b.shownAt;
    return (a.row - b.row || a.column - b.column) < 0;
  };
  let best = null;
  for (const p of own.length ? own : all) if (!best || isBetter(p, best)) best = p;
  return best;
}

/** Brukeren tok i dette hjulet / denne modustasten: nå styrer det plass-knappene på sin enhet. */
function choosePager(p) {
  p.chosenAt = ++pagerClock;
  lastChosen.set(p.device, { pages: p.settings.pages || '', index: p.index });
}
const showPagers = () => { for (const [context, p] of pagers) showPager(context, p); };

/** Hvilken mappe plass-knappene viser nå – enten åpnet med en gruppetast, eller siden sidehjulet står på. */
function currentFolderNo() {
  if (folderPage) return folderPage.folder;
  const pager = activePager();
  return pager?.pages[pager.index]?.folder ?? null;
}

/** Gruppetast: åpne mappen. Har sidehjulet mappen som side, flyttes hjulet dit, så hjul og taster alltid er enige. */
function openFolder(no, name) {
  const pager = activePager();
  const at = pager ? pager.pages.findIndex(page => page.folder === no) : -1;
  if (at >= 0) { pager.index = at; pager.scroll = 0; folderPage = null; }
  else folderPage = folderPageFor(no, name);
  for (const [context, p] of pagers) showPager(context, p);
  refreshSlots();
}

/** Ny gruppeliste fra MA3: bygg «Folders»-sidene på nytt, og bli stående på samme side hvis den fortsatt finnes. */
function refreshFolderPages() {
  const key = page => page && (page.folder ? `f${page.folder}` : page.source || page.name);
  let changed = false;
  for (const [context, p] of pagers) {
    if (!p.templates?.some(t => t.folders)) continue;
    const current = key(p.pages[p.index]);
    p.pages = expandPages(p.templates);
    const keep = p.pages.findIndex(page => key(page) === current);
    p.index = keep >= 0 ? keep : Math.min(p.index, p.pages.length - 1);
    showPager(context, p);
    changed = true;
  }
  if (changed) refreshSlots();
}

/** Objekt nr. k (fra 0) på en side / i et område. */
function sourceItem(page, k) {
  if (page.invalid || page.empty) return null;
  if (page.limit && k >= page.limit) return null;         // en mappe slutter på N10
  if (page.features) {
    const group = FEATURE_GROUPS[page.features - 1 + k];
    return group ? { kind: 'feature', group } : null;
  }
  const m = /^(.*?)(\d+)$/.exec(page.source);              // «Preset 2.1» + 3 -> «Preset 2.4», «Page *.201» + 1 -> «Page *.202»
  return { kind: 'pool', addr: `${m[1]}${Number(m[2]) + k}`, verb: page.verb };
}

function slotItem(rank, count, pager) {
  const page = folderPage || (pager ? pager.pages[pager.index] : parsePages(DEFAULT_PAGES)[0]);
  return sourceItem(page, rank + (!folderPage && pager ? pager.scroll : 0) * count);
}

/** En plass-knapp kan starte et eget område (innstillingen «source»: «Page 1.201», «Group 1», «Flash Sequence 101»,
 *  «Features»). Den viser områdets første objekt, og plassene etter den – i leseretning, fram til neste plass med eget
 *  område – teller videre. Slik settes startnummeret ett sted, og området følger ikke sidehjulet. */
function parseRange(text) {
  const line = String(text || '').trim();
  if (!line) return null;
  const page = parsePages(line)[0];
  return page.folders ? { name: line, invalid: line } : page;     // «Folders» er flere sider og hører hjemme på sidehjulet
}

const isExecutorAddr = addr => /^Page /.test(addr || '');

/** Plassene nummereres i leseretning blant plass-knappene, så faste knapper kan stå hvor som helst.
 *  Hver Stream Deck teller for seg: plass 1 er første plass-knapp på DEN enheten, også når flere enheter er i bruk. */
function refreshSlots() {
  const byDevice = new Map();
  for (const entry of slots.entries()) {
    const device = entry[1].device || '';
    if (!byDevice.has(device)) byDevice.set(device, []);
    byDevice.get(device).push(entry);
  }
  const place = (context, s, item) => {
    s.item = item;
    const id = item?.kind === 'feature' ? `g|${item.group}` : item ? `p|${item.addr}` : null;
    s.state = id ? deckCache.get(id) ?? null : null;
    showSlot(context, s);
  };
  for (const [device, ordered] of byDevice) {
    ordered.sort(([, a], [, b]) => a.row - b.row || a.column - b.column);
    // Rad-grupper: en gruppetast med «row» eier plass-knappene til høyre for seg på samme rad (fram til neste slik tast).
    // Første plass = N00, neste N01 … – så hver rad er én gruppe, med så mange plasser som brukeren har lagt ut.
    const anchors = [...groupSelectors.values()].filter(g => g.folder === 'row' && g.no && (g.device || '') === device);
    const taken = new Map();                                 // gruppetast -> antall plasser brukt på raden
    const free = [];
    let range = null, used = 0;                              // området startet av en plass med egen kilde
    for (const [context, s] of ordered) {
      if (s.range) { range = s.range; used = 0; }
      let anchor = null;
      if (!s.range) for (const a of anchors) if (a.row === s.row && a.column < s.column && (!anchor || a.column > anchor.column)) anchor = a;
      if (anchor) {
        const k = taken.get(anchor) || 0;
        taken.set(anchor, k + 1);
        place(context, s, k < FOLDER_SIZE ? { kind: 'pool', addr: `Group ${anchor.no * 100 + k}`, verb: null } : null);
      } else if (range) place(context, s, sourceItem(range, used++));
      else free.push([context, s]);
    }
    // De frie plassene følger enhetens sidehjul / modustast (eller en åpnet mappe), og teller for seg selv.
    const pager = activePager(device);
    free.forEach(([context, s], rank) => place(context, s, slotItem(rank, free.length, pager)));
  }
  for (const [context, g] of groupSelectors) if (isFolderKey(g)) showGroup(context, g);     // hvilken mappe som er åpen kan ha endret seg
  sendWatchList();
}

function showSlot(context, s) {
  drawFor(context);
  let image;
  if (!s.item) image = keyImage(s.range?.invalid ? 'Unknown source' : '', null, { dim: true });
  else if (s.item.kind === 'feature') image = featureImage(s.item.group, s.state);
  // En executor tegnes som i MA3s playback-vindu, med tastefunksjonen nederst – som X-tastene.
  else if (isExecutorAddr(s.item.addr)) image = executorImage(s.item.addr, s.state, { fn: slotExecutorFunction(s), pressed: !!s.pressed || (s.flashUntil || 0) > Date.now() });
  // Er trykket valgt selv (Go+, Flash …), står det nederst på tasten – ellers gjør trykket det som passer objektet.
  else if (s.state?.exists) image = keyImage(cleanName(s.state.name) || s.item.addr, s.state.look, { lit: isLit(s), number: numberOf(s.item.addr), note: slotVerb(s), swatch: s.state.swatch });
  else image = keyImage('', null, { dim: true, number: numberOf(s.item.addr) });          // finnes ikke i dette showet: bare nummeret
  sd('setImage', context, { image });
}

/** Trykket brukeren har valgt: tastens egen innstilling «press» går foran sidens / områdets verb («Bumps = Flash Sequence 9801»). */
const slotVerb = s => s.press || s.item?.verb || '';

/** Hva et trykk gjør: det valgte verbet, ellers etter hva slags objekt det er. */
function slotCommand(s) {
  const addr = s.item.addr;
  if (slotVerb(s)) return `${slotVerb(s)} ${addr}`;
  switch (s.state.cls) {
    case 'Sequence': return `Go+ ${addr}`;
    case 'Macro': return `Go+ ${addr}`;
    case 'Quickey': return `Press ${addr}`;
    default: return addr;                                   // Group = velg, Preset = bruk på utvalget, World/View … = kall
  }
}

/** Det en executor-plass gjør ved trykk: det valgte verbet («Flash Page 1.201»), ellers det tasten er satt til i MA3. */
const slotExecutorFunction = s => slotVerb(s) || s.state?.keyFunction || '';

function handleSlot(event, context, payload, device) {
  const s = slots.get(context);
  switch (event) {
    case 'willAppear':
      slots.set(context, { device: device || '', column: payload.coordinates?.column ?? 0, row: payload.coordinates?.row ?? 0,
        range: parseRange(payload.settings?.source), press: payload.settings?.press || '', item: null, state: null, holdTimer: null, held: false, bump: null });
      refreshSlots();
      break;
    case 'didReceiveSettings':
      if (!s) break;
      s.range = parseRange(payload.settings?.source);
      s.press = payload.settings?.press || '';
      refreshSlots();
      break;
    case 'willDisappear':
      clearTimeout(s?.holdTimer);
      slots.delete(context);
      refreshSlots();
      break;
    case 'keyDown':
      if (!s?.item) break;
      if (s.item.kind === 'feature') { featurePress(s.item.group, s.state); break; }
      if (isExecutorAddr(s.item.addr)) {
        const fn = slotExecutorFunction(s);
        if (!s.state?.exists || !s.state.address || !fn || /^empty$/i.test(fn)) { sd('showAlert', context); break; }
        sendCommand(`${fn} ${s.state.address}`);             // adressen MA3 oppga – «Page *.201» er løst til siden som er aktiv
        s.bump = HOLD_FUNCTIONS.test(fn) ? `${fn} Off ${s.state.address}` : null;
        s.pressed = true;
        flashKey(s, () => { if (slots.get(context) === s) showSlot(context, s); });
        break;
      }
      if (!s.state?.exists) { sd('showAlert', context); break; }
      sendCommand(slotCommand(s));
      s.bump = /^(flash|temp)$/i.test(slotVerb(s)) ? `${slotVerb(s)} Off ${s.item.addr}` : null;      // bump: av når du slipper
      s.pressed = true;
      flashKey(s, () => { if (slots.get(context) === s) showSlot(context, s); });
      if (!slotVerb(s) && s.state.cls === 'Sequence') s.holdTimer = setTimeout(() => sendCommand(`Off ${s.item.addr}`), HOLD_MS);   // langt trykk = Off
      break;
    case 'keyUp':
      clearTimeout(s?.holdTimer);
      if (s?.bump) {                                           // holdt med Flash/Temp: av når du slipper, også om siden ble byttet imens
        sendCommand(s.bump);
        s.bump = null; s.pressed = false;
        showSlot(context, s);
        break;
      }
      if (!s?.pressed || s.item?.kind !== 'pool') break;
      s.pressed = false;
      if (isExecutorAddr(s.item.addr)) { showSlot(context, s); break; }
      if (!slotVerb(s) && s.state?.cls === 'Quickey' && !isSingleShotQuickey(numberOf(s.item.addr))) sendCommand(`Unpress ${s.item.addr}`);
      showSlot(context, s);
      break;
  }
}

function showPager(context, p) {
  drawFor(context);
  const page = folderPage || p.pages[p.index];
  const position = folderPage ? 'Folder' : page.invalid ? 'Unknown source' : page.empty ? 'No groups'
    : `${p.index + 1} / ${p.pages.length}${p.scroll ? `  +${p.scroll}` : ''}`;
  if (p.controller === 'Keypad') {
    // På en tast er dette en modustast: firkanten lyser på den som styrer plass-knappene på enheten akkurat nå.
    // Med flere sider på samme tast står «2 / 5» nederst, og et nytt trykk går til neste.
    const active = !folderPage && activePager(p.device) === p;
    const note = page.invalid || page.empty || p.pages.length > 1 || p.scroll ? position : '';
    sd('setTitle', context, { title: '' });
    sd('setImage', context, { image: keyImage(page.name, null, { lit: active, square: true, note }) });
    return;
  }
  // Samme flis og knott som de andre hjulene: ringen viser hvor i sidelisten hjulet står («2/5» i midten), sidens navn
  // står til høyre, og nederst det som ellers er verdt å vite (en åpnet mappe, bla-posisjon, ukjent kilde).
  const status = folderPage ? 'Folder' : page.invalid ? 'Unknown source' : page.empty ? 'No groups' : p.scroll ? `Scroll +${p.scroll}` : 'PAGES';
  sd('setFeedback', context, { canvas: stripImage(ringSvg(0, folderPage ? 1 : (p.index + 1) / p.pages.length, MA3_GOLD, folderPage ? '–' : `${p.index + 1}/${p.pages.length}`, true),
    stripLabel(page.name, 44) +
    `<text x="102" y="86" font-size="12" font-weight="600" fill="${status === 'PAGES' ? MA3_GOLD : '#C8C8C8'}" ${STRIP_FONT}>${esc(status)}</text>`) });
}

function movePager(context, p, change) {
  change(p);
  p.index = ((p.index % p.pages.length) + p.pages.length) % p.pages.length;
  p.scroll = Math.max(0, Math.min(40, p.scroll));
  if (p.chosenAt) lastChosen.set(p.device, { pages: p.settings.pages || '', index: p.index });
  showPagers();                                             // en annen modustast kan ha sluttet å være den aktive
  refreshSlots();
}

function handlePager(event, context, payload, device) {
  const p = pagers.get(context);
  const next = q => { q.index += 1; q.scroll = 0; };
  const home = q => { q.index = 0; q.scroll = 0; };
  switch (event) {
    case 'willAppear':
    case 'didReceiveSettings': {
      const entry = p || { index: 0, scroll: 0, turned: false, chosenAt: 0 };
      entry.settings = payload.settings || {};
      entry.controller = payload.controller;
      entry.device = device || '';
      entry.column = payload.coordinates?.column ?? 0;
      entry.row = payload.coordinates?.row ?? 0;
      entry.templates = parsePages(entry.settings.pages);
      entry.pages = expandPages(entry.templates);
      entry.shownAt = ++pagerClock;                         // blant hjul styrer det som sist ble vist
      if (payload.controller === 'Encoder') sd('setFeedbackLayout', context, { layout: 'layouts/knob.json' });   // eldre hjul husker gammel layout
      if (!p) {
        // Tilbake på en side i Stream Deck: den modusen som var valgt på enheten, er fortsatt valgt.
        const last = lastChosen.get(entry.device);
        if (last && last.pages === (entry.settings.pages || '')) { entry.chosenAt = ++pagerClock; entry.index = last.index; }
      }
      pagers.set(context, entry);
      movePager(context, entry, () => {});
      break;
    }
    case 'willDisappear':
      pagers.delete(context);
      showPagers();
      refreshSlots();
      break;
    // Alt brukeren gjør med hjulet lukker en mappe som ble åpnet med en gruppetast – hjulet bestemmer igjen.
    case 'dialRotate': {
      if (!p) break;
      const step = Math.sign(payload.ticks);
      choosePager(p);
      if (payload.pressed) { p.turned = true; if (!folderPage) movePager(context, p, q => { q.scroll += step; }); }   // hold inne + vri = bla videre i samme kilde
      else { folderPage = null; movePager(context, p, q => { q.index += step; q.scroll = 0; }); }
      break;
    }
    case 'dialDown':
      if (p) p.turned = false;
      break;
    case 'dialUp':
      if (p && !p.turned) { folderPage = null; choosePager(p); movePager(context, p, home); }      // trykk uten å vri = første side
      break;
    case 'touchTap':
      if (p) { folderPage = null; choosePager(p); movePager(context, p, payload.hold ? home : next); }
      break;
    case 'keyDown': {
      if (!p) break;
      // Modustast: første trykk velger den (plass-knappene viser dens side), nye trykk blar i dens egne sider.
      const wasActive = !folderPage && activePager(p.device) === p;
      folderPage = null;
      choosePager(p);
      movePager(context, p, wasActive ? next : () => {});
      break;
    }
  }
}

// ---------------------------------------------------------------- Quickeys
// En Quickey trykkes med «Press Quickey N» og slippes med «Unpress Quickey N», så taster som skal holdes inne (MA …)
// virker som på pulten. Unntaket er tastekodene under: der utfører MA3 (2.5) funksjonen på BEGGE kommandoene, så ett
// klikk ble to steg. Målt for ALIGN: Off → / → < → > → >< → <> gikk ett steg på Press og ett til på Unpress.
// Disse får derfor bare Press. Koden leses fra tasten selv (q-tilstanden), ikke fra nummeret i poolen.
const SINGLE_SHOT_CODES = new Set(['ALIGN']);
/** Skal Quickey N bare ha «Press»? Er koden ukjent (ingen tilstand ennå), behandles den som en vanlig tast. */
const isSingleShotQuickey = no => SINGLE_SHOT_CODES.has(deckCache.get(`q|${no}`)?.code || '');

function deviceColumns(deviceId) {
  try { return JSON.parse(args['-info']).devices.find(d => d.id === deviceId).size.columns || 4; } catch { return 4; }
}

/** Uten valgt nummer følger knappen plasseringen: første knapp = Quickey 1 (+ forskyvning), osv. */
function quickeyNo(settings, payload, device) {
  const fixed = parseInt(settings.no, 10);
  if (Number.isInteger(fixed) && fixed > 0) return fixed;
  const c = payload.coordinates || { column: 0, row: 0 };
  return Math.max(1, c.row * deviceColumns(device) + c.column + 1 + (parseInt(settings.offset, 10) || 0));
}

function showQuickey(context, q) {
  drawFor(context);
  const st = q.state;
  const image = st?.exists
    ? keyImage(st.name || `Quickey ${q.no}`, st.look, { lit: isLit(q), number: String(q.no) })
    : keyImage('', null, { dim: true, number: String(q.no) });    // finnes ikke i dette showet: bare nummeret
  sd('setImage', context, { image });
}

function handleQuickey(event, context, payload, device) {
  const q = quickeys.get(context);
  switch (event) {
    case 'willAppear':
    case 'didReceiveSettings': {
      const entry = q || { settings: {}, no: 1, state: null, pressed: false };
      entry.settings = payload.settings || {};
      entry.no = quickeyNo(entry.settings, payload, device);
      entry.state = deckCache.get(`q|${entry.no}`) ?? null;
      quickeys.set(context, entry);
      showQuickey(context, entry);
      sendWatchList();
      break;
    }
    case 'willDisappear':
      quickeys.delete(context);
      break;
    case 'keyDown':
      if (!q?.state?.exists) { sd('showAlert', context); break; }
      q.pressed = true;
      sendCommand(`Press Quickey ${q.no}`);
      flashKey(q, () => showQuickey(context, q));
      break;
    case 'keyUp':
      if (q?.pressed) { q.pressed = false; if (!isSingleShotQuickey(q.no)) sendCommand(`Unpress Quickey ${q.no}`); showQuickey(context, q); }
      break;
    case 'propertyInspectorDidAppear':
      quickeyPi = context;
      sd('sendToPropertyInspector', context, { quickeys: quickeyList, auto: q?.no });
      break;
    case 'propertyInspectorDidDisappear':
      if (quickeyPi === context) quickeyPi = null;
      break;
    case 'sendToPlugin':
      if (payload?.type === 'createStandard') {
        log('lager standard-Quickeys på ledige numre');
        for (const k of STANDARD_QUICKEYS) udpSend(Buffer.from(`QC§t${k.no}§t${k.name}§t${k.code}`), DECK_PORT);
      }
      break;
  }
}

function applyEncoderSettings(context, payload) {
  const settings = payload.settings || {};
  let e = encoders.get(context);
  if (!e) { e = { settings, spec: undefined, state: null, steps: 0, stepSize: 1, timer: null }; encoders.set(context, e); }
  e.settings = settings;
  e.controller = payload.controller;
  e.column = payload.coordinates?.column ?? 0;
  // Hjul som lå på decken fra før kan huske den gamle layouten – be om flis-layouten uansett.
  if (payload.controller === 'Encoder') sd('setFeedbackLayout', context, { layout: 'layouts/knob.json' });
  refreshEncoderSpecs();
  if (!e.spec) { log('ugyldig attributt', settings.attr); sd('showAlert', context); }
  showEncoder(context, e);
  sendWatchList();
}

function flushEncoder(e) {
  if (!e.steps || !e.spec) return;
  udpSend(Buffer.from(`E\t${e.spec}\t${e.steps}\t${e.stepSize}`), DECK_PORT);
  e.steps = 0;
}

function turnEncoder(e, ticks, pressed) {
  const stepSize = (Number(e.settings.step) || 1) * (pressed ? 0.1 : 1);     // trykk + vri = finjustering
  if (stepSize !== e.stepSize) { flushEncoder(e); e.stepSize = stepSize; }
  const t = Math.max(-6, Math.min(6, ticks));
  e.steps += t * Math.abs(t);                                                // rask vri akselererer
  if (e.timer) return;
  flushEncoder(e);
  e.timer = setTimeout(function tick() {
    e.timer = null;
    if (!e.steps) return;
    flushEncoder(e);
    e.timer = setTimeout(tick, SEND_INTERVAL_MS);
  }, SEND_INTERVAL_MS);
}

// ---------------------------------------------------------------- fadere
function adoptRemote(context, f) {
  if (f.remote === undefined || f.remote === f.value) return;
  f.value = f.remote;
  if (f.value > 0) f.lastNonZero = f.value;
  showFader(context, f);
}

function sendFaderValue(settings, value) {
  // Ikke logg hver eneste faderbevegelse – det blir mange per sekund.
  udpSend(Buffer.from(`C\t${faderIsSize(settings) ? 'FaderTemp' : 'FaderMaster'} ${settings.target.trim()} At ${value.toFixed(1)}`));
}

/** Endrer faderen ut fra MA3s ekte nivå. Uten kjent nivå gjør vi ingenting – en encoder skal aldri få en fader til å hoppe. */
function changeFader(context, f, compute) {
  if (f.value === null) { log('nivå ukjent – forkaster endring', f.settings.target); sd('showAlert', context); return; }
  f.value = Math.max(0, Math.min(100, compute(f.value)));
  if (f.value > 0) f.lastNonZero = f.value;
  f.localAt = Date.now();
  showFader(context, f);

  // Når ekko-vinduet er over: stem av mot det MA3 faktisk endte på.
  clearTimeout(f.reconcileTimer);
  f.reconcileTimer = setTimeout(() => {
    if (f.remote !== undefined && f.remote !== null && Math.abs(f.remote - f.value) > 0.5) adoptRemote(context, f);
  }, ECHO_IGNORE_MS + 50);

  if (f.timer) { f.dirty = true; return; }
  sendFaderValue(f.settings, f.value);
  f.timer = setTimeout(function tick() {
    f.timer = null;
    if (!f.dirty) return;
    f.dirty = false;
    sendFaderValue(f.settings, f.value);
    f.timer = setTimeout(tick, SEND_INTERVAL_MS);
  }, SEND_INTERVAL_MS);
}

/** Snudd fader: visningen og vriretningen er 100 − MA3-nivået. Brukes til «size» laget med en Temp-fader som demper
 *  relative phasere (MA3 har ingen size-master): faderen i MA3 oppe = liten bevegelse, så hjulet viser det motsatte. */
const faderInverted = f => faderIsSize(f.settings);

function showFader(context, f) {
  const known = f.value !== null;
  const name = f.settings.label || f.name || f.settings.target || 'MA3';
  const shown = known ? Math.round(faderInverted(f) ? 100 - f.value : f.value) : 0;
  if (f.controller === 'Keypad') {
    sd('setTitle', context, { title: `${name}\n${known ? `${shown} %` : '–'}` });
    return;
  }
  sd('setFeedback', context, { canvas: f.pick !== null && f.pick !== undefined ? cuePickImage(f) : knobImage(f, name, shown, known) });
}

// Hold hjulet inne og vri = velg en cue i sekvensen som ligger på executoren. Slipp = «Load» cuen (den kjøres ved
// neste Go+; MA3 viser at en cue er lastet) – eller gå dit med én gang når innstillingen «hold» er 'goto'.
// Cue-listen kommer fra samme overvåkning som cue-velgeren bruker («c|Page 1.201»).
const faderPickMode = settings => (faderIsSize(settings) ? 'off' : settings.hold || 'load');
const faderCueId = settings => `c|${settings.target.trim()}`;

function pickFaderCue(context, f, ticks) {
  if (faderPickMode(f.settings) === 'off') return false;
  const cues = f.cues?.cues || [];
  if (!cues.length) return false;                              // ingen sekvens her (speedmaster …): vri endrer nivået som vanlig
  // Start på cuen som står. Står sekvensen stille (-1), gir første klikk med klokka cue 1.
  if (f.pick === null || f.pick === undefined) f.pick = cues.findIndex(q => q.no === f.cues.current);
  f.pick = Math.max(0, Math.min(cues.length - 1, f.pick + ticks));
  showFader(context, f);
  return true;
}

function runPickedFaderCue(context, f) {
  const cue = f.cues?.cues?.[f.pick];
  const seq = f.cues?.seqNo;
  f.pick = null;
  if (cue && seq) sendCommand(`${faderPickMode(f.settings) === 'goto' ? 'Goto' : 'Load'} Sequence ${seq} Cue ${cue.no}`);
  showFader(context, f);
}

/** Skjermstripen mens en cue velges: hva som skjer når hjulet slippes, og cuen før, den valgte (gull) og cuen etter. */
function cuePickImage(f) {
  return cueListImage(faderPickMode(f.settings) === 'goto' ? 'GO TO CUE' : 'LOAD CUE', f.settings.label || f.cues.seqName || '', f.cues.cues, f.pick, 'gold', MA3_GOLD);
}

// Knotten slik MA3 tegner den i playback-vinduet: en ring i masterens farge (gul = master, cyan = speed) med verdien
// i midten. Hele skjermstripen (200×100) er ett bilde – layouten layouts/knob.json har bare ett bildefelt, «canvas».
const MA3_GOLD = '#E2B53E', MA3_CYAN = '#2CC7D1', MA3_TILE = '#2A2A2A';
const STRIP_FONT = 'font-family="Segoe UI, Arial, sans-serif"';

/** Selve knotten (venstre del av stripen), som MA3s: en ÅPEN bue på 270° med åpningen nederst – fra «halv åtte» med
 *  klokka til «halv fem». Buen fylles mellom from og to (0–1); en tosidig parameter fylles fra midten. Verdien står i midten. */
function ringSvg(from, to, color, value, known) {
  const cx = 52, cy = 50, r = 37, START = 225, SWEEP = 270;
  const point = f01 => { const a = ((START + SWEEP * f01) * Math.PI) / 180; return `${(cx + r * Math.sin(a)).toFixed(2)} ${(cy - r * Math.cos(a)).toFixed(2)}`; };
  const sweep = (a, b, stroke) => `<path d="M ${point(a)} A ${r} ${r} 0 ${SWEEP * (b - a) > 180 ? 1 : 0} 1 ${point(b)}" fill="none" stroke="${stroke}" stroke-width="6" stroke-linecap="round"/>`;
  const lo = Math.max(0, Math.min(from, to)), hi = Math.min(1, Math.max(from, to));
  const size = value.length > 5 ? 13 : value.length > 4 ? 15 : 17;          // stripen er liten – tallet skal ha luft inne i ringen
  return `<circle cx="${cx}" cy="${cy}" r="${r - 3}" fill="#1B1B1B"/>` + sweep(0, 1, '#3C3C3C') +
    (known && hi - lo > 0.004 ? sweep(lo, hi, color) : '') +
    `<text x="${cx}" y="${cy + size * 0.36}" font-size="${size}" font-weight="600" fill="${known ? '#FFFFFF' : '#777777'}" text-anchor="middle" ${STRIP_FONT}>${esc(value)}</text>`;
}

/** Hele stripen: MA3-flis + knott til venstre + det som skal stå til høyre (x fra 102). */
const stripImage = (ring, right) => `data:image/svg+xml;base64,${Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">' +
  `<rect width="200" height="100" fill="#141414"/><rect x="3" y="3" width="194" height="94" rx="9" fill="${MA3_TILE}"/>${ring}${right}</svg>`, 'utf8').toString('base64')}`;

/** Navn på inntil to linjer til høyre for knotten, loddrett sentrert rundt centerY. */
function stripLabel(text, centerY, sizes = [18, 16, 14, 12], maxLines = 2, width = 78) {
  const label = fitText(text, width, sizes, maxLines);       // fet skrift er bredere enn fitText regner med – hold god marg
  const lineH = label.size * 1.15;
  const top = centerY - (label.lines.length * lineH) / 2 + label.size * 0.8;
  return label.lines.map((line, i) => `<text x="102" y="${(top + i * lineH).toFixed(1)}" font-size="${label.size}" font-weight="700" fill="#E6E6E6" ${STRIP_FONT}>${esc(line)}</text>`).join('');
}

function knobImage(f, name, shown, known) {
  const speed = f.cls === 'MasterSpeed';
  const color = speed ? MA3_CYAN : MA3_GOLD;
  // Teksten i knotten: MA3s egen («108 B») når vi har den – men for «size» (snudd Temp-fader) er det vår prosent som gjelder.
  const value = !known ? '–' : faderIsSize(f.settings) || !f.text ? `${shown}%` : f.text;
  const ring = ringSvg(0, shown / 100, color, value, known);
  // Ligger det en sekvens på executoren, står cuene under navnet – ringens farge sier allerede at det er en master.
  if (f.cues?.cues?.length && !faderIsSize(f.settings)) return stripImage(ring, faderCueRows(f, name));
  return stripImage(ring,
    stripLabel(name, 44) +
    `<text x="102" y="86" font-size="12" font-weight="600" fill="${color}" ${STRIP_FONT}>${speed ? 'SPEED' : faderIsSize(f.settings) ? 'SIZE' : 'MASTER'}</text>`);
}

/** Til høyre for knotten når executoren har en sekvens: navnet, og under det cuen før, cuen som står og cuen som
 *  kommer – som på executor-flisen. Cuen som står er blå når sekvensen går, ellers bare innrammet; står sekvensen
 *  stille, viser MA3 siste cue i midten og første cue som neste. */
function faderCueRows(f, name) {
  const st = f.cues, cues = st.cues, n = cues.length;
  let at = st.current ? cues.findIndex(q => q.no === st.current) : -1;
  const running = !!st.active && at >= 0;
  if (at < 0) at = n - 1;
  const row = (cue, y, fill) => {
    const text = `${cue.no} ${cue.name}`.trim();
    return `<text x="104" y="${y}" font-size="13" fill="${fill}" ${STRIP_FONT}>${esc(text.length > 13 ? `${text.slice(0, 12)}…` : text)}</text>`;
  };
  const loadedCue = st.loaded ? cues.find(q => q.no === st.loaded) : null;         // lastet (Load): står som neste og blinker «Loaded»
  const title = fitText(name, 90, [16, 14, 12], 1);
  return `<text x="102" y="21" font-size="${title.size}" font-weight="700" fill="#E6E6E6" ${STRIP_FONT}>${esc(title.lines[0] || '')}</text>` +
    (n > 1 ? row(cues[(at - 1 + n) % n], 43, '#9A9A9A') : '') +
    (running
      ? `<rect x="98" y="48" width="99" height="19" fill="${MA3_CUE_BLUE}"/>`
      : '<rect x="98.75" y="48.75" width="97.5" height="17.5" fill="none" stroke="#6A6A70" stroke-width="1.5"/>') +
    row(cues[at], 62, running ? '#FFFFFF' : '#C8C8C8') +
    (loadedCue && blinkOn ? loadedRow(98, 69, 99, 18, 147, 82, 13)
      : loadedCue ? row(loadedCue, 82, '#9A9A9A') : n > 1 ? row(cues[(at + 1) % n], 82, '#9A9A9A') : '');
}

// ---------------------------------------------------------------- «Loaded» blinker som i MA3
// Når en cue er lastet (Load) og venter på Go+, veksler linjen for neste cue mellom cuens navn og rødt «Loaded» på svart.
// Én felles klokke blinker alle taster og hjul som har en lastet cue, og stopper når ingen har det lenger.
const BLINK_MS = 550;
let blinkOn = false, blinkTimer = null;
const loadedRow = (x, y, width, height, textX, textY, size) =>
  `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#000000"/>` +
  `<text x="${textX}" y="${textY}" font-size="${size}" font-weight="700" fill="#E0241C" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif">Loaded</text>`;

function redrawLoaded() {
  let any = false;
  for (const [context, s] of slots) if (s.state?.loaded && s.item?.kind === 'pool') { any = true; showSlot(context, s); }
  for (const [context, x] of xkeys) if (x.state?.loaded) { any = true; showXKey(context, x); }
  for (const [context, f] of faders) if (f.cues?.loaded && f.controller !== 'Keypad' && (f.pick === null || f.pick === undefined)) { any = true; showFader(context, f); }
  return any;
}

/** Starter blinkeklokken hvis noe har en lastet cue. Kalles når tilstand kommer fra MA3 og når taster dukker opp. */
function ensureBlink() {
  if (blinkTimer) return;
  const anyLoaded = [...slots.values()].some(s => s.state?.loaded) || [...xkeys.values()].some(x => x.state?.loaded) || [...faders.values()].some(f => f.cues?.loaded);
  if (!anyLoaded) { blinkOn = false; return; }
  blinkTimer = setTimeout(function tick() {
    blinkTimer = null;
    blinkOn = !blinkOn;
    if (redrawLoaded()) blinkTimer = setTimeout(tick, BLINK_MS);
    else blinkOn = false;
  }, BLINK_MS);
}

function applyFaderSettings(context, payload) {
  let settings = payload.settings || {};
  if (!settings.target) {
    settings = { step: 2, ...settings, target: defaultFaderTarget(payload.coordinates?.column) };
    sd('setSettings', context, settings);
  }
  let f = faders.get(context);
  if (!f) {
    f = { settings, controller: payload.controller, value: null, name: '', lastNonZero: 100, localAt: 0, remote: undefined, dirty: false, timer: null, pick: null, turned: false, cues: null };
    faders.set(context, f);
  }
  f.settings = settings;
  f.controller = payload.controller;
  f.pick = null;
  f.cues = validTarget(settings.target) ? deckCache.get(faderCueId(settings)) ?? null : null;
  const cached = validTarget(settings.target) ? deckCache.get(faderId(settings)) : undefined;
  f.value = cached?.value ?? null;
  f.remote = cached?.value;
  f.name = cached?.name ?? '';
  f.look = cached?.look ?? parseAppearance('');
  f.lookKey = f.look.key;
  f.text = cached?.text ?? '';
  f.cls = cached?.cls ?? '';
  if (f.value > 0) f.lastNonZero = f.value;
  // Hjul som lå på decken fra før kan huske den gamle layouten – be om knott-layouten uansett.
  if (payload.controller === 'Encoder') sd('setFeedbackLayout', context, { layout: 'layouts/knob.json' });
  if (!validTarget(settings.target)) { log('ugyldig mål', settings.target); sd('showAlert', context); }
  showFader(context, f);
  sendWatchList();
}

// ---------------------------------------------------------------- sekvens-knapp
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Bryter tekst til maks `maxLines` linjer med størst mulig skrift fra `sizes`. Returnerer { size, lines }. */
function fitText(text, width, sizes, maxLines) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  for (const [i, size] of sizes.entries()) {
    const maxChars = Math.max(3, Math.floor(width / (size * 0.6)));
    const last = i === sizes.length - 1;
    const lines = [];
    let ok = true;
    for (let word of words) {
      if (word.length > maxChars) {
        if (!last) { ok = false; break; }
        word = `${word.slice(0, maxChars - 1)}…`;
      }
      const cur = lines[lines.length - 1];
      if (cur !== undefined && `${cur} ${word}`.length <= maxChars) lines[lines.length - 1] = `${cur} ${word}`;
      else lines.push(word);
    }
    if (ok && lines.length <= maxLines) return { size, lines };
    if (last) {
      const cut = lines.slice(0, maxLines);
      if (lines.length > maxLines) cut[maxLines - 1] = `${cut[maxLines - 1].slice(0, maxChars - 1)}…`;
      return { size, lines: cut };
    }
  }
  return { size: sizes[0], lines: [] };
}

function textBlock(fit, centerY, fill, weight) {
  const lineH = fit.size * 1.12;
  const top = centerY - (fit.lines.length * lineH) / 2 + fit.size * 0.85;
  return fit.lines.map((line, i) =>
    `<text x="72" y="${(top + i * lineH).toFixed(1)}" font-size="${fit.size}" font-weight="${weight}" fill="${fill}" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif">${esc(line)}</text>`).join('');
}

function sequenceImage(s) {
  const st = s.state;
  const name = s.settings.label || st?.name || s.settings.target || 'Pick sequence';
  const active = !!st?.active;
  const cueText = !st ? '–' : active ? (st.cueName || `Cue ${st.cueNo}`) : 'Off';
  const band = st?.look?.back ? st.look.back.color : active ? ACTIVE : '#3A3A3A';
  const head = fitText(name, 132, [26, 22, 19, 16], 2);
  const cue = fitText(cueText, 132, [30, 25, 21, 18], 3);
  return svgUri(
    `<rect width="144" height="144" fill="${active ? '#222222' : '#151515'}"/>` +
    `<rect width="144" height="58" fill="${band}" fill-opacity="${active ? 1 : 0.45}"/>` +
    (active ? `<rect y="58" width="144" height="4" fill="${ACTIVE}"/>` : '') +
    textBlock(head, 29, active ? textColorOn(band) : '#CFCFCF', 700) +
    textBlock(cue, 100, active ? '#FFFFFF' : '#6A6A6A', 600) +
    (active && st.cueNo && st.cueName ? `<text x="138" y="139" font-size="15" fill="#9A9A9A" text-anchor="end" font-family="Segoe UI, Arial, sans-serif">${esc(st.cueNo)}</text>` : ''));
}

function showSequence(context, s) {
  sd('setImage', context, { image: sequenceImage(s) });
}

function applySequenceSettings(context, payload) {
  const settings = payload.settings || {};
  let s = sequences.get(context);
  if (!s) { s = { settings, state: null, holdTimer: null, held: false }; sequences.set(context, s); }
  s.settings = settings;
  s.state = validTarget(settings.target) ? deckCache.get(seqId(settings.target)) ?? null : null;
  showSequence(context, s);
  sendWatchList();
}

function sequenceCommand(s, verb) {
  sendCommand(`${verb} ${s.settings.target.trim()}`);
}

/** «MA3 Objekt» med type = sekvens: navn-bånd + cue, trykk = Go+/…, langt trykk = Off (eller valgt). */
function handleSequence(event, context, payload) {
  const s = sequences.get(context);
  const usable = s && validTarget(s.settings.target);
  switch (event) {
    case 'willAppear':
    case 'didReceiveSettings':
      applySequenceSettings(context, payload);
      break;
    case 'willDisappear':
      clearTimeout(s?.holdTimer);
      sequences.delete(context);
      break;
    case 'keyDown': {
      if (!usable) { sd('showAlert', context); break; }
      // Flash / Temp = bump: på så lenge knappen holdes, av når den slippes. Da gir «langt trykk» ingen mening.
      if (/^(Flash|Temp)$/.test(s.settings.press || '')) { s.bump = s.settings.press; sequenceCommand(s, s.bump); break; }
      const holdVerb = s.settings.hold ?? 'Off';
      if (!holdVerb || holdVerb === 'none') { sequenceCommand(s, s.settings.press || 'Go+'); s.held = true; break; }
      s.held = false;
      s.holdTimer = setTimeout(() => { s.held = true; sequenceCommand(s, holdVerb); }, HOLD_MS);
      break;
    }
    case 'keyUp':
      if (!usable) break;
      clearTimeout(s.holdTimer);
      if (s.bump) { sequenceCommand(s, `${s.bump} Off`); s.bump = null; break; }
      if (!s.held) sequenceCommand(s, s.settings.press || 'Go+');
      break;
  }
}

// ---------------------------------------------------------------- «MA3 Objekt» (sekvens / X-tast / Quickey)
// Én tast, tre typer: settings.type = 'sequence' (handleSequence), 'xkey' (handleXKey) eller 'quickey' (handleQuickey).
// pi/object.html har type-velgeren; her rutes hendelsene dit, og innstillingssiden får både X-tast- og Quickey-listene.
const objectType = new Map();   // context -> 'sequence' | 'xkey' | 'quickey'
function objectDispatch(type, event, context, payload, device) {
  if (type === 'xkey') handleXKey(event, context, payload);
  else if (type === 'quickey') handleQuickey(event, context, payload, device);
  else handleSequence(event, context, payload);
}
function handleObject(event, context, payload, device) {
  if (event === 'propertyInspectorDidAppear') {
    xkeyPi = context; quickeyPi = context;
    const q = quickeys.get(context);
    sd('sendToPropertyInspector', context, { xkeys: xkeyList });
    sd('sendToPropertyInspector', context, { quickeys: quickeyList, auto: q?.no });
    sendWatchList();
    return;
  }
  if (event === 'propertyInspectorDidDisappear') {
    if (xkeyPi === context) xkeyPi = null;
    if (quickeyPi === context) quickeyPi = null;
    sendWatchList();
    return;
  }
  if (event === 'sendToPlugin') { objectDispatch(objectType.get(context) || 'sequence', event, context, payload, device); return; }
  const prev = objectType.get(context);
  if (event === 'willDisappear') { objectDispatch(prev || 'sequence', 'willDisappear', context, payload, device); objectType.delete(context); return; }
  const valid = { sequence: 1, xkey: 1, quickey: 1 };
  const settingsType = valid[payload?.settings?.type] ? payload.settings.type : 'sequence';
  const type = (event === 'willAppear' || event === 'didReceiveSettings') ? settingsType : (prev || 'sequence');
  if ((event === 'willAppear' || event === 'didReceiveSettings') && prev && prev !== type) objectDispatch(prev, 'willDisappear', context, payload, device);   // byttet type: rydd opp gammel tilstand først
  objectType.set(context, type);
  objectDispatch(type, event, context, payload, device);
}

// ---------------------------------------------------------------- Stream Deck
const args = {};
for (let i = 2; i < process.argv.length - 1; i += 2) args[process.argv[i]] = process.argv[i + 1];
const ws = new WebSocket(`ws://127.0.0.1:${args['-port']}`);

function sd(event, context, payload) {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify({ event, context, payload }));
}

ws.addEventListener('open', () => {
  ws.send(JSON.stringify({ event: args['-registerEvent'], uuid: args['-pluginUUID'] }));
  ws.send(JSON.stringify({ event: 'getGlobalSettings', context: args['-pluginUUID'] }));
  log('registered with Stream Deck');
});

// ---------------------------------------------------------------- tilkoblingsknapp + valg av MA3
function saveGlobalSettings() {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event: 'setGlobalSettings', context: args['-pluginUUID'], payload: globalSettings }));
}

function connectionInfo() {
  const ip = targetIp();
  const server = ip ? servers.get(ip) || null : null;
  return {
    connected, ip, server,
    wrongVersion: connected && serverVersion !== SCRIPT_VERSION,
    choice: globalSettings.host || 'auto',
    textSize: globalSettings.textSize || 'auto',
    port: server?.port || null,
    portChoice: globalSettings.port || 'auto',
    servers: [...servers.values()].map(s => ({ ip: s.ip, host: s.host, show: s.show, hostType: s.hostType, port: s.port })),
  };
}

function showConnection() {
  const info = connectionInfo();
  let text, dim = false;
  if (info.wrongVersion) text = 'Update CueDeck in MA3';
  else if (info.connected) text = info.server?.show || info.server?.host || 'MA3';
  else if (info.server) { text = 'Connecting …'; dim = true; }
  else { text = 'Start CueDeck in MA3'; dim = true; }
  // tre linjer, så «Start CueDeck in MA3» og lange shownavn får plass uten å kuttes
  for (const context of statusKeys.keys()) { drawFor(context); sd('setImage', context, { image: keyImage(text, null, { dim, note: info.connected ? info.server?.host || '' : '', lines: 3 }) }); }
  if (connectionPi) sd('sendToPropertyInspector', connectionPi, { connection: info });
}

// ---------------------------------------------------------------- tekststørrelse etter tastenes størrelse
// Tastene er 120 px på Stream Deck + og 96 px på XL og Neo, men bare 72–80 px på Stream Deck med 15 taster, Module 15
// og Mini. Bildene tegnes på 144 px og krympes av Stream Deck, så 14 px tekst blir 7 px på de små tastene – uleselig.
// Der tegnes derfor en egen utgave med færre og større linjer. Innstillingen «Key text» på tilkoblingstasten:
// auto (etter enheten), normal (alltid den vanlige) eller large (alltid den store).
const SMALL_KEY_TYPES = new Set([0, 1]);        // enhetstype 0 = Stream Deck / MK.2 / Module 15, 1 = Mini
const deviceTypes = new Map();                   // enhets-id -> type
const contextDevice = new Map();                 // context -> enhets-id
let bigText = false;                             // gjelder tasten som tegnes akkurat nå
try { for (const d of JSON.parse(args['-info']).devices || []) deviceTypes.set(d.id, d.type); } catch { /* enhetene kommer også som deviceDidConnect */ }

/** Kalles først i hver funksjon som tegner en tast, så keyImage og executor-flisen vet hvilken utgave som skal brukes. */
function drawFor(context) {
  const mode = globalSettings.textSize || 'auto';
  bigText = mode === 'large' || (mode === 'auto' && SMALL_KEY_TYPES.has(deviceTypes.get(contextDevice.get(context))));
}

/** Tegner alle taster på nytt (tekststørrelsen er endret, eller en enhet er koblet til). */
/** context -> navnet på en Command-tast som tegner seg selv */
const commandKeys = new Map();
function showCommandKey(context, label) {
  drawFor(context);
  sd('setImage', context, { image: keyImage(label, null, {}) });
}

function redrawKeys() {
  refreshSlots();
  showPagers();
  showConnection();
  for (const [context, label] of commandKeys) showCommandKey(context, label);
  for (const [context, x] of xkeys) showXKey(context, x);
  for (const [context, g] of groupSelectors) showGroup(context, g);
  for (const [context, q] of quickeys) showQuickey(context, q);
  for (const [context, g] of features) showFeature(context, g);
  for (const [context, k] of lookKeys) showLookKey(context, k);
}

// ---------------------------------------------------------------- grandMA3-filene til brukeren
// «Save to Desktop» i tilkoblingsknappens innstillinger: legger CueDeck.xml + CueDeck.lua i en mappe på skrivebordet og
// åpner den, så brukeren slipper å lete i plugin-mappen. Derfra kopieres de til MA3s plugin-bibliotek (PC eller minnepinne).
const EXPORT_FOLDER = 'CueDeck for grandMA3';

/** Produktversjonen står bare i manifestet. */
function pluginVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8')).Version || ''; } catch { return ''; }
}

/** Skrivebordet slik Windows selv peker det ut (det er ofte flyttet til OneDrive); ellers «Desktop» i hjemmemappen. */
function desktopDir(done) {
  const fallback = () => {
    const desktop = path.join(os.homedir(), 'Desktop');
    done(fs.existsSync(desktop) ? desktop : os.homedir());
  };
  if (process.platform !== 'win32') { fallback(); return; }
  try {
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders';
    execFile('reg', ['query', key, '/v', 'Desktop'], { windowsHide: true }, (err, stdout) => {
      const found = !err && /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(String(stdout));
      const dir = found && found[1].replace(/%([^%]+)%/g, (all, name) => process.env[name] ?? all);
      if (dir && fs.existsSync(dir)) done(dir); else fallback();
    });
  } catch { fallback(); }
}

/** Viser mappen i Utforsker / Finder. */
function revealFolder(dir) {
  try {
    const opener = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    spawn(opener, [dir], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  } catch { /* mappen er skrevet uansett; stien vises i innstillingssiden */ }
}

function exportMa3Files(context) {
  desktopDir(base => {
    const dir = path.join(base, EXPORT_FOLDER);
    let result;
    try {
      const lua = fs.readFileSync(path.join(__dirname, 'ma3', ma3Package.LUA_FILE));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, ma3Package.LUA_FILE), lua);
      fs.writeFileSync(path.join(dir, ma3Package.XML_FILE), ma3Package.pluginXml(lua, pluginVersion()));
      result = { ok: true, dir };
      log('grandMA3-filene lagret i', dir);
      revealFolder(dir);
    } catch (e) {
      result = { ok: false, error: String(e.message || e) };
      log('kunne ikke lagre grandMA3-filene:', result.error);
    }
    sd('sendToPropertyInspector', context, { exported: result });
  });
}

function handleConnection(event, context, payload) {
  switch (event) {
    case 'willAppear':
      statusKeys.set(context, true);
      showConnection();
      break;
    case 'willDisappear':
      statusKeys.delete(context);
      break;
    case 'propertyInspectorDidAppear':
      connectionPi = context;
      showConnection();
      break;
    case 'propertyInspectorDidDisappear':
      if (connectionPi === context) connectionPi = null;
      break;
    case 'sendToPlugin':
      if (payload?.exportMa3) { exportMa3Files(context); break; }
      if (['auto', 'normal', 'large'].includes(payload?.textSize)) {
        globalSettings.textSize = payload.textSize;
        saveGlobalSettings();
        redrawKeys();
        break;
      }
      if (typeof payload?.host === 'string') {
        const host = payload.host.trim() || 'auto';
        if (host !== 'auto' && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) break;
        globalSettings.host = host;
        saveGlobalSettings();
        connected = false;                                  // ny MA3 -> start med blanke ark
        unacked = 0;
        markDeckLost();
        showConnection();
        sendWatchList();
        log('valgt MA3:', host);
      }
      if (payload?.port !== undefined) {
        const p = payload.port === 'auto' ? 'auto' : Number(payload.port);
        if (p === 'auto' || (Number.isInteger(p) && p >= 1024 && p <= 65535)) {
          globalSettings.port = p;
          saveGlobalSettings();
          portAsserted.clear();                                 // la den nye verdien få re-asserte ved neste beacon
          udpSend(Buffer.from(`MDPORT\t${p === 'auto' ? 'auto' : p}`));
          log('port valgt:', p);
        }
      }
      if (payload?.restart) { udpSend(Buffer.from('MDRESTART')); log('ba MA3 restarte serveren'); }
      break;
  }
}
ws.addEventListener('close', () => { log('Stream Deck socket closed'); process.exit(0); });
ws.addEventListener('error', e => log('ws error', String(e.message || e)));

ws.addEventListener('message', ev => {
  let msg;
  try { msg = JSON.parse(ev.data); } catch { return; }
  const { event, action, context, payload } = msg;

  if (event === 'deviceDidConnect') {                         // hvilken modell = hvor store tastene er
    deviceTypes.set(msg.device, msg.deviceInfo?.type);
    redrawKeys();
    return;
  }
  if (context && msg.device) contextDevice.set(context, msg.device);
  if (event === 'didReceiveGlobalSettings') {
    const before = globalSettings.textSize || 'auto';
    globalSettings = { host: 'auto', lastIp: '', ...(payload?.settings || {}) };
    showConnection();
    if ((globalSettings.textSize || 'auto') !== before) redrawKeys();
    return;
  }
  if (action === ACTION_CONNECTION) { handleConnection(event, context, payload); return; }
  if (action === ACTION_OBJECT) { handleObject(event, context, payload, msg.device); return; }       // sekvens / X-tast / Quickey
  if (action === ACTION_CUES) { handleCuePicker(event, context, payload); return; }
  if (action === ACTION_PARAMWHEEL) { handleParamWheel(event, context, payload, (payload?.settings?.mode) !== 'advanced'); return; }   // MAtricks (enkel) / fri liste (avansert)
  if (action === ACTION_LOOK) { handleLookKey(event, context, payload); return; }
  if (action === ACTION_SLOT) { handleSlot(event, context, payload, msg.device); return; }
  if (action === ACTION_SELECT) { handleSelect(event, context, payload, msg.device); return; }                    // feature-gruppe / fixture-gruppe
  if (action === ACTION_PAGES) { handlePager(event, context, payload, msg.device); return; }

  if (action === ACTION_FADER) {
    const f = faders.get(context);
    const usable = f && validTarget(f.settings.target);
    switch (event) {
      case 'willAppear':
      case 'didReceiveSettings':
        applyFaderSettings(context, payload);
        break;
      case 'willDisappear':
        clearTimeout(f?.timer);
        clearTimeout(f?.reconcileTimer);
        faders.delete(context);
        break;
      case 'dialRotate':
        if (!usable) break;
        if (payload.pressed) {
          f.turned = true;                                       // hjulet ble vridd mens det var inne: ikke av/på når det slippes
          if (pickFaderCue(context, f, payload.ticks)) break;    // hold inne + vri = velg en cue i sekvensen
        }
        changeFader(context, f, v => v + (faderInverted(f) ? -1 : 1) * payload.ticks * (Number(f.settings.step) || 2));
        break;
      case 'dialDown':
        if (f) f.turned = false;
        break;
      case 'dialUp':
        if (!usable) break;
        if (f.pick !== null) { runPickedFaderCue(context, f); break; }
        // Rent trykk (uten å vri) = veksle mellom MA3-nivå 0 og forrige nivå. Gjøres når hjulet slippes, så et trykk
        // som blir til «hold og vri» ikke slår faderen av først.
        if (!f.turned) changeFader(context, f, v => (v > 0 ? 0 : f.lastNonZero));
        break;
      case 'keyDown':
      case 'touchTap':
        if (!usable) break;
        // Langt trykk = 100 % slik hjulet VISER det (snudd fader: MA3-nivå 0). Trykk = veksle mellom MA3-nivå 0 og forrige nivå.
        if (event === 'touchTap' && payload.hold) changeFader(context, f, () => (faderInverted(f) ? 0 : 100));
        else changeFader(context, f, v => (v > 0 ? 0 : f.lastNonZero));
        break;
    }
  } else if (action === ACTION_ENCODER) {
    const e = encoders.get(context);
    switch (event) {
      case 'willAppear':
      case 'didReceiveSettings':
        applyEncoderSettings(context, payload);
        break;
      case 'willDisappear':
        clearTimeout(e?.timer);
        encoders.delete(context);
        refreshEncoderSpecs();
        break;
      case 'dialDown':
        if (e) e.turned = false;                                     // skille et rent trykk fra trykk+vri
        break;
      case 'dialUp':
        // Rent trykk (uten å vri) = neste underfunksjon på dette hjulet (Gobo1: G1 → Wheel Shake → Wheel Spin … og rundt),
        // som å velge i listen ved siden av hjulet i MA3. Verdien endres først når du vrir. Har ikke kanalen flere
        // funksjoner, skjer ingenting – sidene («Gobo 1 of 2») blas med feature-tasten eller et trykk på stripen.
        if (e && !e.turned && e.spec && (e.state?.fnCount || 0) > 1) udpSend(Buffer.from(`F\t${e.spec}\tnext`), DECK_PORT);
        break;
      case 'touchTap':
        // Trykk på skjermstripen = også neste kategori-sett, langt trykk = første (sveip er reservert av Stream Deck).
        if (e?.spec?.startsWith('@')) udpSend(Buffer.from(payload.hold ? 'B\tfirst' : 'B\tnext'), DECK_PORT);
        break;
      case 'dialRotate':
        if (!e?.spec) break;
        if (payload.pressed) e.turned = true;                        // trykk + vri = finjustering, så slipp IKKE blar kategori
        if (!connected) { sd('showAlert', context); break; }        // ingen kontakt med MA3 – ikke skriv i blinde
        turnEncoder(e, payload.ticks, payload.pressed);              // vri = verdi; hold inne + vri = finjustering (1/10)
        break;
    }
  } else if (action === ACTION_COMMAND) {
    const st = payload?.settings || {};
    // Med «Name» i innstillingene tegner tasten seg selv i samme stil som de andre (startprofilene bruker det).
    // Uten navn er den som før: Stream Decks eget bilde, og tittelen brukeren har skrevet der.
    if (event === 'willAppear' || event === 'didReceiveSettings') {
      const label = (st.label || '').trim();
      const had = commandKeys.has(context);
      if (label) { commandKeys.set(context, label); showCommandKey(context, label); }
      else { commandKeys.delete(context); if (had) sd('setImage', context, {}); }      // navnet er fjernet: tilbake til standardbildet
    } else if (event === 'willDisappear') {
      commandKeys.delete(context);
    }
    if (event === 'keyDown') {
      if (st.press && st.press.trim()) sendCommand(st.press.trim());
      else sd('showAlert', context);
    } else if (event === 'keyUp' && st.release && st.release.trim()) {
      sendCommand(st.release.trim());
    }
  }
});
