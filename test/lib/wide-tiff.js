'use strict';

const { deflateSync } = require('node:zlib');

// Just beyond the canvas side limit, with partial final strips and extrema
// deliberately outside the preview grid. Big endian also exercises byte swaps.
// `encoder` may replace the strip codec (encode, compression) and the samples
// (sample, write, format), which are unsigned integers otherwise, and mark them
// as WhiteIsZero or as indices (photometric, palette).
function wideTiff(bits, compressed = false, le = true, width = 32769, height = 97, encoder = null) {
 const rows = compressed ? 31 : height;
 const max = 2 ** bits - 1;
 const sample = encoder?.sample ?? ((x, y) => x === 7 && y === 1 ? max : x === 9 && y === 2 ? 0 : (x * 17 + y * 79) % (max - 1) + 1);
 const strips = [];
 for (let first = 0; first < height; first += rows) {
  const end = Math.min(height, first + rows);
  const bytes = new Uint8Array((end - first) * width * bits / 8);
  const view = new DataView(bytes.buffer);
  for (let y = first; y < end; y++) for (let x = 0; x < width; x++) {
   const i = (y - first) * width + x;
   if (encoder?.write) encoder.write(view, i * bits / 8, sample(x, y), le);
   else if (bits === 8) bytes[i] = sample(x, y);
   else view.setUint16(i * 2, sample(x, y), le);
  }
  strips.push(encoder?.encode ? encoder.encode(bytes) : compressed ? deflateSync(bytes) : bytes);
 }
 const n = strips.length;
 const header = new Uint8Array(161 + 8 * n + 2 * (encoder?.palette?.length ?? 0));
 const view = new DataView(header.buffer);
 const u16 = (at, v) => view.setUint16(at, v, le);
 const u32 = (at, v) => view.setUint32(at, v, le);
 const tags = [
  [256, 4, width], [257, 4, height], [258, 3, bits], [259, 3, encoder?.compression ?? (compressed ? 8 : 1)], [262, 3, encoder?.photometric ?? 1],
  [273, 4, n === 1 ? header.length : 160, n], [277, 3, 1], [278, 4, rows],
  [279, 4, n === 1 ? strips[0].length : 160 + n * 4, n], [339, 3, encoder?.format ?? 1],
 ];
 if (encoder?.palette) {
  tags.splice(-1, 0, [320, 3, 160 + 8 * n, encoder.palette.length]);
  encoder.palette.forEach((v, i) => view.setUint16(160 + 8 * n + i * 2, v, le));
 }
 header.fill(le ? 73 : 77, 0, 2);
 u16(2, 42); u32(4, 8); u16(8, tags.length);
 tags.forEach(([tag, type, value, count = 1], i) => {
  const pos = 10 + i * 12;
  u16(pos, tag); u16(pos + 2, type); u32(pos + 4, count);
  (type === 3 && count === 1 ? u16 : u32)(pos + 8, value);
 });
 let offset = header.length;
 strips.forEach((strip, i) => {
  u32(160 + i * 4, strip.length ? offset : 0); u32(160 + (n + i) * 4, strip.length);
  offset += strip.length;
 });
 return { bytes: Buffer.concat([header, ...strips]), width, height, max, sample };
}
module.exports = { wideTiff };
