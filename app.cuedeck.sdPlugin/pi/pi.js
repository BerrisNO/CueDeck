// Felles Property Inspector-logikk: hvert <input|select data-setting="navn"> lagres i handlingens settings.
// En side kan i tillegg definere window.onPluginMessage(payload) og bruke sendToPlugin(payload).
let socket, piContext, piAction, settings = {};

function connectElgatoStreamDeckSocket(inPort, inUUID, inRegisterEvent, inInfo, inActionInfo) {
  const actionInfo = JSON.parse(inActionInfo);
  piContext = inUUID;
  piAction = actionInfo.action;
  settings = actionInfo.payload.settings || {};
  socket = new WebSocket('ws://127.0.0.1:' + inPort);
  socket.onopen = () => {
    socket.send(JSON.stringify({ event: inRegisterEvent, uuid: inUUID }));
    fill();
  };
  socket.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.event === 'didReceiveSettings') { settings = msg.payload.settings || {}; fill(); }
    if (msg.event === 'sendToPropertyInspector' && window.onPluginMessage) window.onPluginMessage(msg.payload);
  };
}

function sendToPlugin(payload) {
  if (socket) socket.send(JSON.stringify({ event: 'sendToPlugin', action: piAction, context: piContext, payload }));
}

function fill() {
  document.querySelectorAll('[data-setting]').forEach(el => {
    if (document.activeElement !== el) el.value = settings[el.dataset.setting] ?? el.dataset.default ?? '';
  });
  if (window.onSettings) window.onSettings(settings);     // for felt siden styrer selv (avkrysningsbokser o.l.)
}

/** For sider som endrer «settings» selv: lagre hele settet. */
function saveSettings() {
  if (socket) socket.send(JSON.stringify({ event: 'setSettings', context: piContext, payload: settings }));
}

document.addEventListener('input', ev => {
  const key = ev.target.dataset?.setting;
  if (!key || !socket) return;
  settings[key] = ev.target.type === 'number' ? Number(ev.target.value) : ev.target.value;
  socket.send(JSON.stringify({ event: 'setSettings', context: piContext, payload: settings }));
});
