/**
 * A raster whose sample count disagrees with its size is reported, not shown.
 * A palette TIFF without a BitsPerSample tag (valid: the default is 1) came
 * back as 45 samples for 24 x 5 RGB, painted black and partly as missing.
 *
 * Run with: node test/sample-count-test.mjs (after `npm run compile:quick`)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { requireSampleCount } from '../out/media/modules/sample-count.js';
import { decodeSdtWithWasm } from '../out/media/modules/wasm-decoders.js';
import { TiffWasmProcessor } from '../out/media/modules/tiff-wasm-wrapper.js';
import * as wasm from '../out/media/wasm/tiff-wasm.js';

requireSampleCount('tiff', 360, 20, 6, 3);
assert.throws(() => requireSampleCount('tiff', 54, 20, 6, 3), /TIFF decoder returned 54 samples for a 20 × 6 image with 3 channels/);

const result = samples => ({
	width: 4, height: 2, channels: 1, sample_kind: 0, data_len: samples, metadata_json: '{}',
	take_data_as_f32: () => new Float32Array(samples),
});
assert.equal(decodeSdtWithWasm(() => result(8), new ArrayBuffer(4), {}, 'main').data.length, 8);
assert.throws(() => decodeSdtWithWasm(() => result(7), new ArrayBuffer(4), {}, 'main'), /SDT decoder returned 7 samples/);

/** A 24 x 5 two-colour palette TIFF, with or without its BitsPerSample tag. */
function paletteTiff(withBits) {
	const entries = [[256, 3, 1, 24], [257, 3, 1, 5], ...(withBits ? [[258, 3, 1, 1]] : []), [259, 3, 1, 1], [262, 3, 1, 3],
		[273, 4, 1, 0], [277, 3, 1, 1], [278, 3, 1, 5], [279, 4, 1, 15], [320, 3, 6, 0]];
	const end = 8 + 2 + entries.length * 12 + 4;
	const view = new DataView(new ArrayBuffer(end + 12 + 15));
	view.setUint16(0, 0x4949); view.setUint16(2, 42, true); view.setUint32(4, 8, true); view.setUint16(8, entries.length, true);
	entries.forEach(([tag, type, count, value], index) => {
		const at = 10 + index * 12;
		view.setUint16(at, tag, true); view.setUint16(at + 2, type, true); view.setUint32(at + 4, count, true);
		view.setUint32(at + 8, tag === 273 ? end + 12 : tag === 320 ? end : value, true);
	});
	[0, 65535, 65535, 0, 0, 65535].forEach((value, index) => view.setUint16(end + index * 2, value, true));
	new Uint8Array(view.buffer).fill(0b10101010, end + 12);
	return view.buffer;
}
wasm.initSync({ module: fs.readFileSync(new URL('../out/media/wasm/tiff-wasm.wasm', import.meta.url)) });
const processor = new TiffWasmProcessor();
processor.wasm = wasm;
assert.equal((await processor.decode(paletteTiff(true))).data.length, 24 * 5 * 3);
// Either the decoder reads the default, or the mismatch is an error.
const outcome = await processor.decode(paletteTiff(false)).then(decoded => decoded.data.length, error => error.message);
assert.ok(outcome === 360 || /returned 45 samples/.test(outcome), `not passed on as an image: ${outcome}`);
console.log(`✅ rasters of the wrong length are reported (palette without BitsPerSample: ${outcome})`);
