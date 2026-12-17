// Just enough PNG to make a picture taller: read the size, and pad an 8-bit RGBA picture with transparent rows.
// No dependencies. Used by build-addondesk.js (AddOnDesk will not take a picture lower than 256 px).

'use strict';
const zlib = require('node:zlib');

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);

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

function chunks(png) {
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  const list = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    list.push({ type: png.toString('latin1', at + 4, at + 8), data: png.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
  }
  return list;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** @returns {{ width: number, height: number }} */
function pngSize(png) {
  if (!png.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** The pixels as RGBA rows, without the filter bytes. Only 8-bit RGBA, not interlaced (what Chrome writes). */
function decodeRgba(png) {
  const all = chunks(png);
  const ihdr = all[0].data;
  const width = ihdr.readUInt32BE(0), height = ihdr.readUInt32BE(4);
  if (ihdr[8] !== 8 || ihdr[9] !== 6 || ihdr[12] !== 0) throw new Error('only 8-bit RGBA PNGs without interlacing can be padded');
  const raw = zlib.inflateSync(Buffer.concat(all.filter(c => c.type === 'IDAT').map(c => c.data)));
  const stride = width * 4;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = out.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= 4 ? row[i - 4] : 0, b = up ? up[i] : 0, c = up && i >= 4 ? up[i - 4] : 0;
      let predictor = 0;
      if (filter === 1) predictor = a;
      else if (filter === 2) predictor = b;
      else if (filter === 3) predictor = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        predictor = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`unknown PNG filter ${filter}`);
      row[i] = (line[i] + predictor) & 0xFF;
    }
  }
  return { width, height, pixels: out, extra: all.filter(c => !['IHDR', 'IDAT', 'IEND'].includes(c.type)) };
}

/** The same picture, centred on a transparent canvas at least minHeight tall. A tall enough picture comes back as it was. */
function padToHeight(png, minHeight) {
  const { height } = pngSize(png);
  if (height >= minHeight) return png;
  const image = decodeRgba(png);
  const stride = image.width * 4;
  const top = Math.floor((minHeight - image.height) / 2);
  const rows = [];
  for (let y = 0; y < minHeight; y++) {
    const source = y - top;
    const row = source >= 0 && source < image.height ? image.pixels.subarray(source * stride, (source + 1) * stride) : Buffer.alloc(stride);
    rows.push(Buffer.from([0]), row);                     // filter 0 on every row
  }
  const ihdr = Buffer.from(chunks(png)[0].data);
  ihdr.writeUInt32BE(minHeight, 4);
  return Buffer.concat([SIGNATURE, chunk('IHDR', ihdr), ...image.extra.map(c => chunk(c.type, c.data)),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { pngSize, decodeRgba, padToHeight };
