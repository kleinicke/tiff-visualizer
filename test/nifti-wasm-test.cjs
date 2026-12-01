const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { fixture } = require('./lib/nifti-fixtures.cjs');

(async () => {
  const wasm = await import('../media/wasm/tiff-wasm.js');
  await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
  for (const big of [false, true]) for (const compressed of [false, true]) {
    const source = fixture(big);
    const dataset = new wasm.NiftiDataset(compressed ? zlib.gzipSync(source) : source);
    try {
      for (const [z,t,expected] of [[0,0,[-1,1,3,5]], [1,1,[23,25,27,29]], [0,1,[15,17,19,21]]]) {
        const image = dataset.decode(JSON.stringify({indices:{Z:z,T:t}}));
        assert.deepEqual([image.width,image.height], [2,2]);
        assert.deepEqual(Array.from(image.take_data_as_f32()), expected);
        const meta = JSON.parse(image.metadata_json);
        assert.deepEqual(meta.selectors.map(s => s.name), ['Z','T']);
        assert.deepEqual(meta.spacing, [1,2,3,4]);
        image.free();
      }
    } finally { dataset.free(); }
  }
  assert.throws(() => new wasm.NiftiDataset(fixture().subarray(0, 360)), /Truncated/);
  console.log('NIfTI WASM: endian, gzip, 4D navigation, scaling and truncation passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
