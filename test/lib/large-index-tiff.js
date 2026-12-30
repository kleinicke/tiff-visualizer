'use strict';

const { deflateSync } = require('node:zlib');

// The two primary tile tables are 4 MiB each, but only the first and last
// entries have pixels. Keep the directory, including any overview, in 16 KiB.
function largeIndexFixture(withOverview = false) {
  const count = 1024 * 1024, offsets = 1024 * 1024, counts = 8 * 1024 * 1024, pixels = 16 * 1024 * 1024;
  const tileHeight = withOverview ? 320 : 512;
  const tileBytes = 512 * tileHeight * 2;
  const bytes = Buffer.alloc(pixels + tileBytes);
  bytes.write('II'); bytes.writeUInt16LE(42, 2); bytes.writeUInt32LE(8, 4);

  function directory(at, entries, next = 0) {
    bytes.writeUInt16LE(entries.length, at);
    at += 2;
    for (const [tag, type, n, value] of entries) {
      bytes.writeUInt16LE(tag, at); bytes.writeUInt16LE(type, at + 2);
      bytes.writeUInt32LE(n, at + 4); bytes.writeUInt32LE(value, at + 8);
      at += 12;
    }
    bytes.writeUInt32LE(next, at);
  }
  directory(8, [
    [256, 4, 1, 512 * 1024], [257, 4, 1, tileHeight * 1024], [258, 3, 1, 16], [259, 3, 1, 1],
    [262, 3, 1, 1], [277, 3, 1, 1], [322, 4, 1, 512], [323, 4, 1, tileHeight],
    [324, 4, count, offsets], [325, 4, count, counts],
  ], withOverview ? 256 : 0);
  for (const index of [0, count - 1]) {
    bytes.writeUInt32LE(pixels, offsets + index * 4);
    bytes.writeUInt32LE(tileBytes, counts + index * 4);
  }
  for (let at = pixels; at < bytes.length; at += 2) bytes.writeUInt16LE(1234, at);
  if (!withOverview) return bytes;

  // 8192 × 5120 exceeds the 40 MP open budget and forces progressive drawing.
  // Store the forty compressed tiles separately so ranges can be checked.
  directory(256, [
    [254, 4, 1, 1], [256, 4, 1, 8192], [257, 4, 1, 5120], [258, 3, 1, 16],
    [259, 3, 1, 8], [262, 3, 1, 1], [277, 3, 1, 1], [322, 4, 1, 1024], [323, 4, 1, 1024],
    [324, 4, 40, 512], [325, 4, 40, 1024],
  ]);
  const gradient = Buffer.alloc(1024 * 1024 * 2);
  for (let i = 0; i < gradient.length; i += 2) gradient.writeUInt16LE((i % 2048) * 32, i);
  const tile = deflateSync(gradient);
  for (let i = 0; i < 40; ++i) {
    bytes.writeUInt32LE(bytes.length + i * tile.length, 512 + 4 * i);
    bytes.writeUInt32LE(tile.length, 1024 + 4 * i);
  }
  return Buffer.concat([bytes, ...Array(40).fill(tile)]);
}

module.exports = { largeIndexFixture };
