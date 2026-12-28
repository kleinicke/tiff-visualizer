#!/usr/bin/env node
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { listCases, bufferToArrayBuffer } = require('./lib/decoder-cases');
const { expectsRejection } = require('./lib/golden-io');
const moduleUrl = pathToFileURL(path.resolve('out/media/modules/fast-raw-decoders.js')).href;
const { decodeBinaryNetpbmFast, decodeNativeNpyFast, decodeNativePfmFast } = await import(moduleUrl);

// MPI Sintel depth and optical flow share the PIEH signature. Depth is
// exactly one plane, stored top down. Preserve even the non-finite bit patterns.
const { readDpt, dptLayout } = await import(new URL('./sintel-depth.js', moduleUrl));
{
	const file = new ArrayBuffer(12 + 4 * 4);
	const view = new DataView(file);
	view.setUint32(0, 0x50494548);
	view.setInt32(4, 2, true);
	view.setInt32(8, 2, true);
	const words = [0x3f800000, 0x80000000, 0x7fc0002a, 0x7f800000];
	words.forEach((value, i) => view.setUint32(12 + 4 * i, value, true));
	const prefix = new Uint8Array(file, 0, 12);
	assert.deepEqual(dptLayout(prefix, file.byteLength), { width: 2, height: 2 });
	assert.throws(() => dptLayout(prefix, file.byteLength + 1), /Expected 16 bytes/);
	assert.throws(() => dptLayout(prefix, file.byteLength + 16), /optical flow/);
	const { width, height, data } = readDpt(file);
	assert.deepEqual([width, height], [2, 2]);
	assert.deepEqual([...new Uint32Array(data.buffer, data.byteOffset, data.length)], words);
	if (new Uint8Array(new Uint16Array([1]).buffer)[0]) assert.equal(data.buffer, file);
	assert.throws(() => readDpt(file.slice(0, 3)), /PIEH/);
	assert.throws(() => readDpt(file.slice(0, 11)), /header/);
	assert.throws(() => readDpt(file.slice(0, -1)), /Expected 16 bytes/);
	view.setInt32(4, 1, true);
	assert.throws(() => readDpt(file), /optical flow/);
	for (const dimension of [0, -1, 0x7fffffff]) {
		view.setInt32(4, dimension, true);
		view.setInt32(8, dimension, true);
		assert.throws(() => readDpt(file), /dimensions/);
	}
}

const { isNpyStack, NPY_RANGE_MIN_BYTES } = await import(new URL('./npy-header.js', moduleUrl));
const { npy } = require('./lib/numpy-dataset-fixtures.cjs');
const stack = npy([2, 3, 5, 6]);
assert.ok(isNpyStack(stack, NPY_RANGE_MIN_BYTES));
assert.ok(isNpyStack(npy([2, 5, 6, 3]), NPY_RANGE_MIN_BYTES));
for (const matrix of [npy([5, 6]), npy([5, 6, 3]), npy([2, 5, 6], { fortran: true }), stack.subarray(0, 12)]) {
	assert.equal(isNpyStack(matrix, NPY_RANGE_MIN_BYTES), false);
}
assert.equal(isNpyStack(stack, NPY_RANGE_MIN_BYTES - 1), false);

let supported = 0;
let fallback = 0;
let float64Cases = 0;

for (const testCase of listCases()) {
	if (testCase.format !== 'ppm' && testCase.format !== 'npy' && testCase.format !== 'pfm') continue;
	if (testCase.format === 'pfm' && testCase.options?.topDown === false) { fallback++; continue; }
	const input = bufferToArrayBuffer(testCase.bytes);
	let decoded;
	try {
		decoded = testCase.format === 'ppm'
			? decodeBinaryNetpbmFast(input)
			: testCase.format === 'npy' ? decodeNativeNpyFast(input) : decodeNativePfmFast(input);
	} catch (error) {
		// Malformed inputs may be rejected by the fast path or returned to Rust;
		// either outcome preserves the normal decoder's authoritative error path.
		if (expectsRejection(testCase)) { fallback++; continue; }
		throw error;
	}
	if (!decoded) { fallback++; continue; }
	assert.equal(decoded.width, testCase.expectedMeta?.width ?? decoded.width, `${testCase.id}: width`);
	assert.equal(decoded.height, testCase.expectedMeta?.height ?? decoded.height, `${testCase.id}: height`);
	assert.equal(decoded.channels, testCase.expectedMeta?.channels ?? decoded.channels, `${testCase.id}: channels`);
	if (testCase.expectedMeta?.dataLength !== undefined) assert.equal(decoded.data.length, testCase.expectedMeta.dataLength, `${testCase.id}: length`);
	if (testCase.expectedData) {
		for (let i = 0; i < testCase.expectedData.length; i++) {
			assert.ok(Object.is(decoded.data[i], testCase.expectedData[i]), `${testCase.id}: sample ${i}`);
		}
	}
	if (testCase.format === 'npy') {
		const float64 = decoded.numericDomain.sourceNumericType === 'float64';
		assert.deepEqual(decoded.numericDomain, {
			bitsPerSample: float64 ? 64 : 32, sampleFormat: 3, typeMin: 0, typeMax: 1, sourceNumericType: float64 ? 'float64' : 'float32',
		}, `${testCase.id}: numeric domain`);
		if (float64) float64Cases++;
		let min = Infinity, max = -Infinity;
		const scanChannels = decoded.channels >= 3 ? 3 : 1;
		for (let pixel = 0; pixel < decoded.width * decoded.height; pixel++) {
			for (let channel = 0; channel < scanChannels; channel++) {
				const value = decoded.data[pixel * decoded.channels + channel];
				if (Number.isFinite(value)) { min = Math.min(min, value); max = Math.max(max, value); }
			}
		}
		assert.deepEqual(decoded.stats, { min, max }, `${testCase.id}: stats`);
	} else if (testCase.format === 'ppm') {
		const bits = decoded.data instanceof Uint16Array ? 16 : 8;
		assert.equal(decoded.numericDomain.bitsPerSample, bits, `${testCase.id}: bits per sample`);
		assert.equal(decoded.numericDomain.sourceNumericType, bits === 16 ? 'uint16' : 'uint8', `${testCase.id}: numeric type`);
	} else {
		assert.deepEqual(decoded.numericDomain, {
			bitsPerSample: 32, sampleFormat: 3, typeMin: 0, typeMax: 1, sourceNumericType: 'float32',
		}, `${testCase.id}: numeric domain`);
	}
	supported++;
}

assert.ok(supported >= 5, `Expected several fast-path fixtures, got ${supported}`);
assert.ok(float64Cases >= 1, 'Expected a little-endian float64 NPY fixture on the in-place path');

// Little-endian float64 narrows exactly as the Rust dataset decoder does, for
// every rounding edge. When float32 rounds some sample, the file's float64
// samples stay as `exactData` for readouts beside a narrowed copy; when it
// rounds none, the samples narrow inside the file buffer, which is then cut to
// them and detached, so no second copy survives.
{
	const wasm = await import(pathToFileURL(path.resolve('media/wasm/tiff-wasm.js')).href);
	const fs = await import('node:fs');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	const edges = [0, -0, 1, -1, 0.1, 1 / 3, NaN, Infinity, -Infinity, 3.5e38, -3.5e38, 3.4028235677973366e38,
		1e-46, -1e-46, 1.401298464324817e-45, 7e-46, 2 ** -149 * 1.5, 1 + 2 ** -24, 1 + 3 * 2 ** -24, 123456789.123, -2.5e-40];
	for (const [shape, value] of [[[3, 7], i => edges[i]], [[64, 48], i => Math.sin(i * 0.37) * 10 ** ((i % 90) - 45)], [[5, 4, 3], i => i * 0.1 - 2], [[6, 5], i => i * 0.25 - 3]]) {
		const file = npy(shape, { dtype: '<f8', value });
		const reference = new wasm.NumpyDataset(file);
		const rust = reference.decode(JSON.stringify({}));
		const expected = { data: rust.take_data_as_f32(), min: rust.data_min, max: rust.data_max, nonFinite: rust.non_finite_count, valid: rust.valid_count, channels: rust.channels };
		rust.free(); reference.free();
		const input = bufferToArrayBuffer(file);
		const count = shape.reduce((a, b) => a * b, 1);
		const values = Array.from({ length: count }, (_, i) => value(i));
		const rounds = values.some(v => !Number.isNaN(v) && Math.fround(v) !== v);
		const decoded = decodeNativeNpyFast(input, true, false);
		assert.ok(decoded, `${shape}: float64 takes the fast path`);
		if (rounds) {
			assert.ok(decoded.exactData instanceof Float64Array, `${shape}: full-precision samples kept`);
			assert.equal(decoded.exactData.buffer, input, `${shape}: a view of the file, not a copy`);
			assert.deepEqual(Array.from(decoded.exactData).map(String), values.map(String), `${shape}: exact values`);
		} else {
			assert.equal(decoded.exactData, undefined, `${shape}: nothing rounded, no copy`);
			assert.equal(input.byteLength, 0, `${shape}: the file buffer is detached, not retained`);
			assert.equal(decoded.data.buffer.byteLength, decoded.data.byteOffset + decoded.data.byteLength, `${shape}: buffer cut to the samples`);
		}
		assert.equal(decoded.channels, expected.channels);
		assert.deepEqual(new Uint32Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.length).filter((_, i) => !Number.isNaN(decoded.data[i])),
			new Uint32Array(expected.data.buffer).filter((_, i) => !Number.isNaN(expected.data[i])), `${shape}: identical f32 bits`);
		assert.deepEqual(decoded.data.map(Number.isNaN), expected.data.map(Number.isNaN), `${shape}: NaN positions`);
		assert.deepEqual([decoded.stats.min, decoded.stats.max, decoded.nonFiniteCount, decoded.validCount],
			[expected.min, expected.max, expected.nonFinite, expected.valid], `${shape}: statistics`);
		assert.equal(decoded.numericDomain.sourceNumericType, 'float64');
	}
	// A failure after narrowing began must not offer the altered bytes to Rust.
	const consumed = bufferToArrayBuffer(npy([4, 4], { dtype: '<f8' }));
	assert.throws(() => decodeNativeNpyFast(consumed, true, false, () => { throw new Error('scan failed'); }),
		error => error.sourceConsumed === true);
	// Big-endian float64 stays with the Rust decoder.
	assert.equal(decodeNativeNpyFast(bufferToArrayBuffer(npy([4, 4], { dtype: '>f8' }))), null);
}

// Masks, label maps and big-endian samples are rewritten inside the file's own
// buffer and must match the Rust dataset, alone and inside an NPZ at every
// alignment. What float32 cannot hold goes to Rust with its bytes untouched.
{
	const wasm = await import(pathToFileURL(path.resolve('media/wasm/tiff-wasm.js')).href);
	const fs = await import('node:fs');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	const { npz } = require('./lib/numpy-dataset-fixtures.cjs');
	const array = (dtype, values) => {
		const size = Number(dtype[2]), data = Buffer.alloc(values.length * size);
		const suffix = dtype[0] === '>' ? 'BE' : 'LE';
		values.forEach((value, i) => {
			if (dtype[1] === 'f') data[`writeFloat${suffix}`](value, i * size);
			else if (size === 8) data[`writeBig${dtype[1] === 'u' ? 'U' : ''}Int64${suffix}`](BigInt(value), i * size);
			else data[`write${dtype[1] === 'i' ? '' : 'U'}Int${size * 8}${size === 1 ? '' : suffix}`](Number(value), i * size);
		});
		const text = `{'descr': '${dtype}', 'fortran_order': False, 'shape': (${values.length / 2}, 2), }`;
		const header = Buffer.from(text.padEnd(Math.ceil((text.length + 11) / 64) * 64 - 11) + '\n', 'latin1');
		const prefix = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, header.length & 255, header.length >> 8]);
		return Buffer.concat([prefix, header, data]);
	};
	const same = (label, file) => {
		const input = bufferToArrayBuffer(file);
		const decoded = decodeNativeNpyFast(input, true, true);
		assert.ok(decoded, `${label}: decoded in place`);
		const dataset = new wasm.NumpyDataset(file);
		const rust = dataset.decode('{}');
		const expected = rust.sample_kind === 1 ? rust.take_data_as_u8() : rust.sample_kind === 2 ? rust.take_data_as_u16() : rust.take_data_as_f32();
		assert.deepEqual(decoded.data.constructor.from(decoded.data), decoded.data.constructor.from(expected), `${label}: samples`);
		assert.deepEqual([decoded.stats.min, decoded.stats.max, decoded.validCount, decoded.nonFiniteCount],
			[rust.data_min, rust.data_max, rust.valid_count, rust.non_finite_count], `${label}: statistics`);
		assert.deepEqual(decoded.numericDomain, { bitsPerSample: rust.bits_per_sample, sampleFormat: rust.sample_format,
			typeMin: rust.type_min, typeMax: rust.type_max, sourceNumericType: rust.source_numeric_type }, `${label}: numeric domain`);
		assert.deepEqual(decoded.metadata, JSON.parse(rust.metadata_json), `${label}: metadata`);
		assert.equal(rust.has_exact, false, `${label}: Rust rounds nothing either`);
	};
	const limit = 2 ** 24;
	for (const [dtype, values] of [
		['|b1', [0, 1, 1, 0, 1, 0]], ['>u2', [0, 1, 256, 65535, 4660, 7]], ['>f4', [0, -0, 1.5, NaN, Infinity, -3.25e-20]],
		['<i4', [0, -1, limit, -limit, 255, 1000]], ['<u4', [0, 1, limit, 2, 255, 1000]],
		['<i8', [0, -1, limit, -limit, 255, 1000]], ['<u8', [0, 1, limit, 2, 255, 1000]],
	]) {
		same(dtype, array(dtype, values));
		for (let length = 1; length <= 8; length++) same(`${dtype} in an NPZ`, npz([['m'.repeat(length), array(dtype, values)]]));
	}
	for (const [dtype, value] of [['<i4', limit + 1], ['<i4', -limit - 1], ['<u4', 2 ** 32 - 1], ['<i8', limit + 1], ['<i8', 2n ** 63n - 1n], ['<i8', -(2n ** 63n)],
		['<i8', 2n ** 32n], ['<i8', -(2n ** 32n)], ['<u8', 2n ** 64n - 1n], ['<u8', 2n ** 63n], ['|b1', 2]]) {
		for (const file of [array(dtype, [0, 1, 1, value]), ...['a', 'ab', 'abc', 'abcd'].map(name => npz([[name, array(dtype, [0, 1, 1, value])]]))]) {
			const input = bufferToArrayBuffer(file);
			assert.equal(decodeNativeNpyFast(input, true, true), null, `${dtype} ${value} goes to Rust`);
			assert.deepEqual(new Uint8Array(input), Uint8Array.from(file), `${dtype} ${value}: bytes untouched`);
		}
	}
	const swapped = bufferToArrayBuffer(array('>f4', [1, 2]));
	assert.throws(() => decodeNativeNpyFast(swapped, true, true, () => { throw new Error('scan failed'); }), error => error.sourceConsumed === true);
}
assert.ok(fallback >= 5, `Expected unsupported variants to retain Rust fallback, got ${fallback}`);

// Exercise all header alignments, binary samples whose first bytes look
// like line endings, signed zero, and an arbitrary NaN payload.
for (const newline of ['\n', '\r\n']) {
	for (let padding = 0; padding < 4; padding++) {
		const header = Buffer.from(['Pf', '#' + 'x'.repeat(padding), '3 3', '-1', ''].join(newline));
		const words = [0x3f800d0a, 0x80000000, 0x7fc01234, 4, 5, 6, 7, 8, 9];
		const encoded = Buffer.alloc(4 * words.length);
		words.forEach((value, i) => encoded.writeUInt32LE(value, 4 * i));
		const buffer = bufferToArrayBuffer(Buffer.concat([header, encoded]));
		const { data } = decodeNativePfmFast(buffer);
		assert.equal(data.buffer, buffer);
		assert.deepEqual(new Uint32Array(data.buffer, data.byteOffset, data.length),
			Uint32Array.from([...words.slice(6), ...words.slice(3, 6), ...words.slice(0, 3)]));
		const ppm = Buffer.from(['P5', '#' + 'x'.repeat(padding), '3 1', '65535', ''].join(newline));
		const bytes = bufferToArrayBuffer(Buffer.concat([ppm, Buffer.from([0x0a, 13, 0, 1, 255, 254])]));
		const image = decodeBinaryNetpbmFast(bytes);
		assert.equal(image.data.buffer, bytes);
		assert.deepEqual(image.data, Uint16Array.of(0x0a0d, 1, 65534));
	}
}

// Exercise the JS byte swap at each alignment, including an odd
// last sample and a payload that begins between native word boundaries.
for (const magic of ['P5', 'P6']) {
	for (let width = 1; width <= 24; width++) {
		const samples = width * (magic === 'P6' ? 3 : 1);
		const values = Uint16Array.from({ length: samples }, (_, i) => (i * 40009 + 0xff0a) & 65535);
		const payload = Buffer.alloc(samples * 2);
		values.forEach((value, i) => payload.writeUInt16BE(value, i * 2));
		for (let pad = 0; pad < 4; pad++) {
			const header = Buffer.from([magic, '#' + 'x'.repeat(pad), width + ' 1', '65535', ''].join('\n'));
			const buffer = bufferToArrayBuffer(Buffer.concat([header, payload]));
			const image = decodeBinaryNetpbmFast(buffer);
			assert.deepEqual(image.data, values);
			assert.equal(image.data.buffer, buffer);
		}
	}
}

// The in-place paths and the Rust decoder give the same image and the same
// metadata, and files with anything unusual are left to Rust.
{
	const wasm = await import(pathToFileURL(path.resolve('media/wasm/tiff-wasm.js')).href);
	const fs = await import('node:fs');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	const { decodePfmWithWasm, decodePpmWithWasm } = await import(new URL('./wasm-decoders.js', moduleUrl));
	const raster = size => Buffer.from(Uint8Array.from({ length: size }, (_, i) => (i * 37 + 9) & 63));
	const file = (header, size) => bufferToArrayBuffer(Buffer.concat([Buffer.from(header, 'latin1'), raster(size)]));
	const pam = (type, depth, maxval) => `P7\n# note\nWIDTH 5\nHEIGHT 3\nDEPTH ${depth}\nMAXVAL ${maxval}\nTUPLTYPE ${type}\nENDHDR\n`;
	const compare = (label, fast, rust) => {
		assert.ok(fast, `${label}: decoded in place`);
		for (const field of ['width', 'height', 'channels', 'formatLabel', 'metadata', 'numericDomain']) { assert.deepEqual(fast[field], rust[field], `${label}: ${field}`); }
		assert.deepEqual(new Uint8Array(fast.data.buffer, fast.data.byteOffset, fast.data.byteLength),
			new Uint8Array(rust.data.buffer, rust.data.byteOffset, rust.data.byteLength), `${label}: samples`);
	};
	for (const [header, size] of [
		...[['BLACKANDWHITE', 1, 1], ['GRAYSCALE', 1, 255], ['GRAYSCALE_ALPHA', 2, 65535], ['RGB', 3, 255], ['RGB', 3, 4095], ['RGB_ALPHA', 4, 65535]]
			.map(([type, depth, maxval]) => [pam(type, depth, maxval), 15 * depth * (maxval > 255 ? 2 : 1)]),
		['P5\x0b5\x0c3 255\n', 15], ['P6 5 3 65535\r\n', 90],
	]) {
		compare(JSON.stringify(header), decodeBinaryNetpbmFast(file(header, size)), decodePpmWithWasm(wasm.decode_ppm_display_fast, file(header, size), 'test'));
	}
	for (const [header, size] of [['PF4\n5 3\n-1\n', 240], ['PF\n5 3\n1.0\n', 180], ['Pf 5 3 # w h\n0.25\n', 60], ['Pf\n5 3\n-255\n', 60]]) {
		compare(JSON.stringify(header), decodeNativePfmFast(file(header, size)), decodePfmWithWasm(wasm.decode_pfm_display_fast, file(header, size), 'test'));
	}
	for (const [label, header, size] of [
		['one byte short', 'P5 5 3 255\n', 14], ['another image follows', 'P5 5 3 255\n' + '.'.repeat(15) + 'P5 5 3 255\n', 15],
		['maxval too large', 'P5 5 3 70000\n', 60], ['ink', pam('CMYK', 4, 255), 60], ['unknown bands', pam('RGBN', 4, 255), 60],
		['depth disagrees', pam('RGB', 4, 255), 60], ['no size', pam('RGB', 3, 255).replace('WIDTH 5\n', ''), 45], ['text', 'P2 5 3 255\n', 60],
	]) { assert.equal(decodeBinaryNetpbmFast(file(header, size)), null, label); }
	for (const [label, header, size] of [['one byte short', 'Pf\n5 3\n-1\n', 59], ['half floats', 'Ph\n5 3\n-1\n', 30], ['no scale', 'Pf\n5 3\n0\n', 60]]) {
		assert.equal(decodeNativePfmFast(file(header, size)), null, `PFM ${label}`);
	}
}

const lazyStatsCase = listCases().find(testCase => testCase.id === 'npy-dtype-le-f4');
assert.ok(lazyStatsCase, 'Expected native float32 NPY fixture');
const lazyStatsDecoded = decodeNativeNpyFast(bufferToArrayBuffer(lazyStatsCase.bytes), false);
assert.equal(lazyStatsDecoded?.stats, undefined, 'NPY hot path skips an unneeded full-raster stats pass');
assert.equal(
	lazyStatsDecoded?.data.length,
	lazyStatsDecoded.width * lazyStatsDecoded.height * lazyStatsDecoded.channels,
	'lazy-stats data remains intact',
);
// The NPY fast path's statistics scan must equal the straightforward one it
// replaced (finite-only min/max, finite/non-finite counts, first-seen wins on
// a -0/+0 tie) on arrays full of NaN, infinities and signed zeros.
function npyBytes(height, width, channels, values) {
	let header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${height}, ${width}${channels > 1 ? `, ${channels}` : ''}), }`;
	while ((10 + header.length + 1) % 64) header += ' ';
	header += '\n';
	const out = new Uint8Array(10 + header.length + values.length * 4);
	out.set([0x93, 78, 85, 77, 80, 89, 1, 0, header.length & 255, header.length >> 8]);
	for (let i = 0; i < header.length; i++) out[10 + i] = header.charCodeAt(i);
	new Float32Array(out.buffer, 10 + header.length).set(values);
	return out.buffer;
}
function referenceRange(data, width, height, channels) {
	let min = Infinity, max = -Infinity, valid = 0, nonFinite = 0;
	const scanned = channels >= 3 ? 3 : 1;
	for (let pixel = 0; pixel < width * height; pixel++) {
		for (let channel = 0; channel < scanned; channel++) {
			const value = data[pixel * channels + channel];
			if (Number.isFinite(value)) {
				if (value < min) min = value;
				if (value > max) max = value;
				valid++;
			} else nonFinite++;
		}
	}
	return [min, max, valid, nonFinite];
}
const specials = [NaN, Infinity, -Infinity, 0, -0, 1e30, -1e30];
let seed = 12345;
const random = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 0x100000000);
for (let trial = 0; trial < 2000; trial++) {
	const channels = [1, 3, 4][trial % 3];
	const width = 1 + Math.floor(random() * 9), height = 1 + Math.floor(random() * 7);
	const values = new Float32Array(width * height * channels);
	for (let i = 0; i < values.length; i++) {
		values[i] = random() < 0.25 ? specials[Math.floor(random() * specials.length)] : (random() - 0.5) * 100;
	}
	const decoded = decodeNativeNpyFast(npyBytes(height, width, channels, values));
	assert.ok(decoded, `trial ${trial}: fast path declined a native float32 array`);
	const got = [decoded.stats.min, decoded.stats.max, decoded.validCount, decoded.nonFiniteCount];
	const expected = referenceRange(values, width, height, channels);
	assert.ok(got.every((value, index) => Object.is(value, expected[index])),
		`trial ${trial} (${width}x${height}x${channels}): ${got} != ${expected}`);
}

// The dataset path must not let a raster accelerator swallow navigation or
// treat Fortran samples as C-order. Ordinary 2D C-order stays zero-copy.
{
    const { npy } = require('./lib/numpy-dataset-fixtures.cjs');
    for (const shape of [[2, 5, 6], [5, 6, 3], [2, 5, 6, 3]]) {
        assert.equal(decodeNativeNpyFast(bufferToArrayBuffer(npy(shape)), true, true), null);
    }
    assert.equal(decodeNativeNpyFast(bufferToArrayBuffer(npy([5, 6], { fortran: true })), true, true), null);
    const wasm = await import('../media/wasm/tiff-wasm.js');
    await wasm.default({ module_or_path: require('node:fs').readFileSync('media/wasm/tiff-wasm.wasm') });
    const { decodeNumpySelectedWithWasm } = await import('../out/media/modules/wasm-decoders.js');
    for (const dtype of ['<f4', '=f4', '<u2', '=u2', '|u1', '<u1']) {
        for (const version of [1, 2]) {
            const buffer = bufferToArrayBuffer(npy([5, 6], { dtype, version, value: i => i * 2089 }));
            const dataset = new wasm.NumpyDataset(new Uint8Array(buffer));
            const reference = decodeNumpySelectedWithWasm(json => dataset.decode(json), {}, 'worker');
            dataset.free();
            const image = decodeNativeNpyFast(buffer, true, true);
            assert.equal(image.data.buffer, buffer);
            assert.equal(image.sourceRetained, false);
            for (const key of ['data', 'width', 'height', 'channels', 'metadata', 'stats',
                'numericDomain', 'formatLabel', 'validCount', 'nonFiniteCount']) {
                assert.deepEqual(image[key], reference[key], dtype + ' ' + key);
            }
            assert.equal(decodeNativeNpyFast(buffer, false, true).stats, undefined);
            const float = dtype.endsWith('f4');
            assert.deepEqual(decodeNativeNpyFast(buffer, { float, uint: !float }, true).stats, reference.stats);
            assert.equal(decodeNativeNpyFast(buffer, { float: !float, uint: float }, true).stats, undefined);
        }
    }
    // Float64 narrows in place: the same complete result as the dataset decoder.
    for (const dtype of ['<f8', '=f8']) {
        for (const version of [1, 2]) {
            const fixture = () => bufferToArrayBuffer(npy([5, 6], { dtype, version, value: i => (i - 11) * 2089.123456789 / 7 }));
            const source = fixture();
            const dataset = new wasm.NumpyDataset(new Uint8Array(source));
            const reference = decodeNumpySelectedWithWasm(json => dataset.decode(json), {}, 'worker');
            dataset.free();
            const image = decodeNativeNpyFast(fixture(), true, true);
            assert.equal(image.sourceRetained, false);
            for (const key of ['data', 'width', 'height', 'channels', 'metadata', 'stats',
                'numericDomain', 'formatLabel', 'validCount', 'nonFiniteCount']) {
                assert.deepEqual(image[key], reference[key], dtype + ' ' + key);
            }
            assert.equal(decodeNativeNpyFast(fixture(), false, true).stats, undefined);
            assert.deepEqual(decodeNativeNpyFast(fixture(), { float: true, uint: false }, true).stats, reference.stats);
        }
    }
    for (const dtype of ['>f8', '|u2', '>i4', '<i2']) {
        assert.equal(decodeNativeNpyFast(bufferToArrayBuffer(npy([5, 6], { dtype })), true, true), null);
    }
    const malformed = npy([5, 6]);
    malformed.write('Other', malformed.indexOf('False'));
    assert.equal(decodeNativeNpyFast(bufferToArrayBuffer(malformed), true, true), null);

    // One stored array in an NPZ is viewed in place, whatever the ZIP headers
    // do to the samples' alignment, with the dataset decoder's exact result.
    const { npz } = require('./lib/numpy-dataset-fixtures.cjs');
    for (const dtype of ['<f4', '<u2', '|u1', '<f8']) {
        for (const key of ['d', 'de', 'dep', 'dept', 'depth', 'depth_m', 'x'.repeat(13)]) {
            for (const descriptor of [false, true]) {
                const fixture = () => bufferToArrayBuffer(npz([[key, npy([5, 6], { dtype, value: i => (i - 7) * 2089.123 })]], { descriptor }));
                const source = fixture();
                const dataset = new wasm.NumpyDataset(new Uint8Array(source));
                const reference = decodeNumpySelectedWithWasm(json => dataset.decode(json), { numpyDataset: true }, 'worker');
                dataset.free();
                const input = fixture();
                const image = decodeNativeNpyFast(input, true, true);
                assert.ok(image, `${dtype} ${key}: a single stored NPZ array takes the fast path`);
                if (dtype !== '<f8') assert.equal(image.data.buffer, input, `${dtype} ${key}: a view of the archive`);
                assert.equal(image.sourceRetained, reference.sourceRetained ?? false);
                for (const field of ['data', 'width', 'height', 'channels', 'metadata', 'stats',
                    'numericDomain', 'formatLabel', 'validCount', 'nonFiniteCount']) {
                    assert.deepEqual(image[field], reference[field], `${dtype} ${key} ${field}`);
                }
            }
        }
    }
    // Everything else stays with the Rust dataset, its bytes untouched.
    const two = [['a', npy([5, 6])], ['b', npy([5, 6])]];
    for (const archive of [npz(two), npz([['a', npy([5, 6])]], { compressed: true }), npz([['a', npy([5, 6])]], { zip64: true }),
        npz([['a', npy([2, 5, 6])]]), npz([['a', npy([5, 6], { dtype: '>f8' })]]), npz([['a', npy([5, 6], { fortran: true })]])]) {
        const input = bufferToArrayBuffer(archive);
        assert.equal(decodeNativeNpyFast(input, true, true), null);
        assert.deepEqual(Buffer.from(input), archive);
        assert.equal(decodeNativeNpyFast(bufferToArrayBuffer(archive), true, false), null, 'only the dataset path reads archives');
    }
}


// Exercise the bundled worker with and without a compiled range scanner.
// Force a signed-zero tie across SIMD lanes and a partial final chunk.
{
	const { Worker } = require('node:worker_threads');
	const { once } = require('node:events');
	const fs = require('node:fs');
	const { npy } = require('./lib/numpy-dataset-fixtures.cjs');
	const module = await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm'));
	const source = fs.readFileSync('media/fastRawWorker.bundle.js', 'utf8');
	const worker = new Worker(`
		const { parentPort } = require('node:worker_threads');
		globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
		${source}
		parentPort.on('message', data => self.onmessage({ data }));
	`, { eval: true });
	async function send(message) {
		const reply = once(worker, 'message');
		worker.postMessage(message, message.buffer ? [message.buffer] : []);
		return (await reply)[0];
	}
	try {
		const cases = [
			npy([1, 131075], { value: i => i === 1 ? -0 : i === 16 ? 0 : i === 131074 ? 17 : NaN }),
			npy([1, 131073], { value: i => i === 2 ? 0 : i === 16 ? -0 : i === 131072 ? -17 : Infinity }),
			npy([1, 33], { value: i => [NaN, Infinity, -Infinity][i % 3] }),
			npy([1, 262145], { dtype: '<u2', value: i => i === 262144 ? 60000 : 123 }),
			npy([1, 524289], { dtype: '|u1', value: i => i === 524288 ? 1 : 190 }),
		];
		for (const tiffWasmModule of [undefined, module]) {
			assert.equal((await send({ type: 'init', tiffWasmModule })).type, 'ready');
			// Cross the WASM chunk boundary at both even and odd raster offsets.
			for (const magic of ['P5', 'P6']) {
				const width = 262145;
				const payload = Buffer.alloc(width * (magic === 'P6' ? 6 : 2));
				for (let i = 0; i < payload.length; i++) payload[i] = (i * 37 + (i >>> 16)) & 255;
				for (const pad of ['', 'x']) {
					const header = Buffer.from([magic, '#' + pad, width + ' 1', '65535', ''].join('\n'));
					const buffer = bufferToArrayBuffer(Buffer.concat([header, payload]));
					const reply = await send({ id: 2, format: 'ppm', buffer });
					assert.ok(reply.ok, reply.error);
					assert.equal(reply.result.decodeTimings[0].name, tiffWasmModule ? 'decode-ppm-wasm-swap' : 'decode-ppm-js-zero-copy');
					const { data } = reply.result;
					assert.deepEqual(Buffer.from(data.buffer, data.byteOffset, data.byteLength).swap16(), payload);
				}
			}
			for (const bytes of cases) {
				const expected = decodeNativeNpyFast(bufferToArrayBuffer(bytes), true, true);
				const reply = await send({ id: 1, format: 'npy', buffer: bufferToArrayBuffer(bytes),
					options: { numpyDataset: true, computeStats: true } });
				assert.ok(reply.ok, reply.error);
				assert.equal(reply.result.decodeTimings[0].name, tiffWasmModule ? 'decode-npy-wasm-range' : 'decode-npy-js-zero-copy');
				for (const key of ['stats', 'validCount', 'nonFiniteCount', 'metadata', 'numericDomain']) {
					assert.deepEqual(reply.result[key], expected[key], key);
				}
				assert.deepEqual(Buffer.from(reply.result.data.buffer), bytes);
			}
		}
	} finally { await worker.terminate(); }
}

console.log(`✅ Fast raw decoders: ${supported} optimized fixtures, ${fallback} Rust fallbacks, 2000 randomized NPY ranges`);
