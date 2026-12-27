// JPEG 2000 and HTJ2K files with uncommon structure, against samples taken from
// OpenJPEG 2.5.4 (see test-samples/jpeg2000/README.md). Every file is decoded in
// one call and from code-block shares, as the codec workers do it.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const samples = path.join(root, 'test-samples', 'jpeg2000');
const wasm = await import(pathToFileURL(path.join(root, 'media', 'wasm', 'codec-wasm.js')).href);
await wasm.default({ module_or_path: fs.readFileSync(path.join(root, 'media', 'wasm', 'codec-wasm.wasm')) });

const digest = data => crypto.createHash('sha256').update(Buffer.from(Int32Array.from(data).buffer)).digest('hex');

function decodeFromShares(bytes, parts, view) {
	const shares = Array.from({ length: parts }, (_, part) => wasm.jpeg2000_code_block_part(bytes, part, parts, view));
	const coefficients = new Float32Array(shares.reduce((sum, share) => sum + share.length, 0));
	let offset = 0;
	for (const share of shares) { coefficients.set(share, offset); offset += share.length; }
	return wasm.decode_jpeg2000_from_parts(bytes, coefficients, Uint32Array.from(shares, share => share.length), view);
}

const expected = JSON.parse(fs.readFileSync(path.join(samples, 'expected.json'), 'utf8'));
for (const [file, want] of Object.entries(expected)) {
	const bytes = new Uint8Array(fs.readFileSync(path.join(samples, file)));
	for (const [how, result] of [['one call', wasm.decode_jpeg2000_fast(bytes)], ['shares', decodeFromShares(bytes, 3)]]) {
		const metadata = JSON.parse(result.metadata_json);
		const got = {
			width: result.width, height: result.height, channels: result.channels,
			type: result.source_numeric_type, range: [result.type_min, result.type_max],
			sha256: digest(result.take_data_as_f32()),
		};
		for (const key of Object.keys(want)) { if (!(key in got)) { got[key] = metadata[key]; } }
		assert.deepEqual(got, want, `${file} (${how})`);
		assert.equal('decodeWarning' in metadata, 'decodeWarning' in want, `${file} (${how}): warning`);
	}
}

// A file with more than four components shows them one at a time or as RGB.
const bands = new Uint8Array(fs.readFileSync(path.join(samples, 'comps5.jp2')));
const rgb = wasm.decode_jpeg2000_fast(bands, 0).take_data_as_f32();
for (let component = 0; component < 3; component++) {
	for (const result of [wasm.decode_jpeg2000_fast(bands, component + 1), decodeFromShares(bands, 2, component + 1)]) {
		assert.equal(result.channels, 1);
		assert.deepEqual(JSON.parse(result.metadata_json).selectedIndices, { Component: component + 1 });
		const data = result.take_data_as_f32();
		assert.ok(data.every((value, i) => value === rgb[i * 3 + component]), `component ${component + 1}`);
	}
}
assert.equal(wasm.decode_jpeg2000_fast(bands, 5).channels, 1, 'the last component');

console.log(`✅ ${Object.keys(expected).length} JPEG 2000 variants match OpenJPEG, whole and in shares`);
