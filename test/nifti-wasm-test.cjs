const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { fixture } = require('./lib/nifti-fixtures.cjs');

(async () => {
  const wasm = await import('../media/wasm/tiff-wasm.js');
  await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
  for (const big of [false, true]) for (const compressed of [false, true]) {
    const source = fixture(big);
    const dataset = new wasm.VolumeDataset(compressed ? zlib.gzipSync(source) : source);
    try {
      for (const [z,t,expected] of [[0,0,[-1,1,3,5]], [1,1,[23,25,27,29]], [0,1,[15,17,19,21]]]) {
        const image = dataset.decode(JSON.stringify({indices:{Z:z,T:t}}));
        assert.deepEqual([image.width,image.height], [2,2]);
        assert.deepEqual(Array.from(image.take_data_as_f32()), expected);
        // Scaled int16: the source keeps its dtype, and its range is the
        // int16 range scaled by 2 and offset by -1.
        assert.equal(image.source_numeric_type, 'int16');
        assert.deepEqual([image.type_min, image.type_max], [-65537, 65533]);
        const meta = JSON.parse(image.metadata_json);
        assert.deepEqual(meta.selectors.map(s => s.name), ['Z','T','View']);
        assert.deepEqual(meta.spacing, [1,2,3,4]);
        if (!compressed) {
          const opts = JSON.stringify({indices:{Z:z,T:t}});
          const start = 352 + (t * 2 + z) * 8;
          const header = source.subarray(0, 352);
          const ranged = (bytes, offsets, lengths, size = source.length) => wasm.decode_volume_ranged(
            bytes, new Float64Array(offsets), new Uint32Array(lengths), size, opts);
          assert.throws(() => ranged(header, [0], [352]), e => String(e).includes(`[need-range:${start}:8]`));
          assert.throws(() => ranged(header, [0], [352], source.length - 1), /Truncated/);
          const plane = ranged(Buffer.concat([header,source.subarray(start,start+8)]), [0,start], [352,8]);
          assert.equal(plane.metadata_json, image.metadata_json);
          assert.deepEqual(Array.from(plane.take_data_as_f32()), expected);
          plane.free();
        }
        image.free();
      }
    } finally { dataset.free(); }
  }
  assert.throws(() => new wasm.VolumeDataset(fixture().subarray(0, 360)), /Truncated/);
  for (const pos of [4, 8]) {
    const corrupt = zlib.gzipSync(fixture());
    corrupt.writeUInt32LE(0xffffffff, corrupt.length - pos);
    assert.throws(() => new wasm.VolumeDataset(corrupt), /Invalid NIfTI gzip/);
  }
  console.log('NIfTI WASM: endian, gzip, 4D navigation, scaling and truncation passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
