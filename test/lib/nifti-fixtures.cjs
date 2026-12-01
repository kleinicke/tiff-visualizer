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
module.exports = { fixture };
