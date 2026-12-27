function fixture(big = false) {
  const b = Buffer.alloc(384);
  const i16 = (p, n) => big ? b.writeInt16BE(n, p) : b.writeInt16LE(n, p);
  const f32 = (p, n) => big ? b.writeFloatBE(n, p) : b.writeFloatLE(n, p);
  big ? b.writeInt32BE(348, 0) : b.writeInt32LE(348, 0);
  i16(40, 4); for (let i=0; i<4; i++) { i16(42+i*2, 2); f32(80+i*4, i+1); }
  i16(70, 4); i16(72, 16); f32(108, 352); f32(112, 2); f32(116, -1);
  b.write('n+1\0', 344); for (let i=0; i<16; i++) i16(352+i*2, i);
  return b;
}

/**
 * NIfTI-2 twin of `fixture`: the same 2x2x2x2 int16 volume (scaled by 2, -1)
 * with 64-bit header fields. `vox_offset` is 544 (540-byte header + 4).
 */
function fixture2(big = false) {
  const b = Buffer.alloc(544 + 32);
  const i16 = (p, n) => big ? b.writeInt16BE(n, p) : b.writeInt16LE(n, p);
  const i32 = (p, n) => big ? b.writeInt32BE(n, p) : b.writeInt32LE(n, p);
  const i64 = (p, n) => big ? b.writeBigInt64BE(BigInt(n), p) : b.writeBigInt64LE(BigInt(n), p);
  const f64 = (p, n) => big ? b.writeDoubleBE(n, p) : b.writeDoubleLE(n, p);
  i32(0, 540); b.write('n+2\0\r\n\x1a\n', 4, 'latin1');
  i16(12, 4); i16(14, 16);
  i64(16, 4); for (let i = 0; i < 4; i++) { i64(24 + i * 8, 2); f64(112 + i * 8, i + 1); }
  i64(168, 544); f64(176, 2); f64(184, -1);
  for (let i = 0; i < 16; i++) i16(544 + i * 2, i);
  return b;
}

/** A 2x2 NIfTI-1 RGB24 (datatype 128) or RGBA32 (2304) image. */
function rgbFixture(alpha = false) {
  const channels = alpha ? 4 : 3;
  const b = Buffer.alloc(352 + 4 * channels);
  b.writeInt32LE(348, 0);
  b.writeInt16LE(2, 40); b.writeInt16LE(2, 42); b.writeInt16LE(2, 44);
  b.writeInt16LE(alpha ? 2304 : 128, 70); b.writeInt16LE(channels * 8, 72);
  b.writeFloatLE(352, 108); b.write('n+1\0', 344);
  for (let i = 0; i < 4 * channels; i++) b[352 + i] = 10 + i * 10;
  return b;
}
module.exports = { fixture, fixture2, rgbFixture };
