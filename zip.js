// A small zip writer (store/deflate, UTF-8 names, forward slashes). No dependencies.
// Used by build-release.js and build-profiles.js.

'use strict';
const zlib = require('node:zlib');

const crcTable = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buffer) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buffer);
  let c = -1;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xFF] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** files: [{ name, data }] with forward-slash names. Folder entries are added for every folder in use. */
function zip(files, when = new Date()) {
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const entries = [];
  const folders = new Set();
  for (const file of files) {
    const parts = file.name.split('/');
    for (let i = 1; i < parts.length; i++) {
      const folder = `${parts.slice(0, i).join('/')}/`;
      if (!folders.has(folder)) { folders.add(folder); entries.push({ name: folder, data: Buffer.alloc(0), folder: true }); }
    }
    entries.push(file);
  }

  const chunks = [], central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const deflated = entry.folder ? entry.data : zlib.deflateRawSync(entry.data, { level: 9 });
    const stored = entry.folder || deflated.length >= entry.data.length;       // already compressed: keep as is
    const body = stored ? entry.data : deflated;
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0);                   // version needed
    head.writeUInt16LE(0x0800, 2);               // names are UTF-8
    head.writeUInt16LE(stored ? 0 : 8, 4);
    head.writeUInt16LE(time, 6);
    head.writeUInt16LE(date, 8);
    head.writeUInt32LE(crc32(entry.data), 10);
    head.writeUInt32LE(body.length, 14);
    head.writeUInt32LE(entry.data.length, 18);
    head.writeUInt16LE(name.length, 22);
    head.writeUInt16LE(0, 24);                   // no extra field

    const local = Buffer.concat([Buffer.from([0x50, 0x4B, 0x03, 0x04]), head, name, body]);
    const tail = Buffer.alloc(14);               // comment length, disk, internal attributes, external attributes, offset
    tail.writeUInt32LE(entry.folder ? 0x10 : 0x20, 6);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from([0x50, 0x4B, 0x01, 0x02, 20, 0]), head, tail, name]));
    chunks.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, directory, end]);
}

module.exports = { zip };
