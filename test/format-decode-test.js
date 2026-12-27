/**
 * Decode smoke-test for PNG (16-bit + 8-bit via UPNG.decode — the worker's
 * png path), standalone JPEG XR (`decode_jpegxr_fast`) and standalone JPEG XL
 * (`decode_jxl_plane`, which lives in its own WebAssembly module), exercising
 * the real decoders the extension uses.
 *
 * NumPy and PFM used to be covered here against their TypeScript parsers.
 * Those parsers have been deleted — both formats are decoded by Rust/WASM
 * only — and their coverage now lives in test/rust-npy-conformance-test.js
 * and test/rust-netpbm-conformance-test.js, which check the same fixtures
 * plus a much wider synthesized matrix against golden snapshots.
 *
 * Not covered here: EXR and HDR (cannot be generated without OpenEXR/imageio in
 * this environment) and RAW.
 *
 * Run with: node test/format-decode-test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const samplesDir = path.join(__dirname, '..', 'test-samples');
const UPNG = require('upng-js');

function ab(file) {
	const b = fs.readFileSync(path.join(samplesDir, file));
	return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
}

/** The pattern the fixture generator scripts encode into every fixture. */
function pattern(x, y) {
	return (Math.sin(x / 5) * Math.cos(y / 4) + 1) / 2;
}

/**
 * Standalone JPEG XR, decoded by the vendored crates/jpegxr through
 * `decode_jpegxr_fast` in the heavy-codec module. The integer fixtures are LOSSLESS, so their samples
 * are checked against the generator's own formula rather than against another
 * decode — an independent expectation, not a snapshot. The float32 encoder is
 * lossy whatever the level, so that one gets a tolerance.
 */
async function testJpegXr() {
	// JPEG XR lives ONLY in the heavy-codec module: a `.jxr` file is a JPEG XR
	// codestream and nothing else, so there is no core decode to try first.
	const wasmJs = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.js');
	const wasmBin = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.wasm');
	if (!fs.existsSync(wasmBin)) {
		console.log('⚠️  media/wasm/codec-wasm.wasm not found — run `npm run build:wasm:codecs` first. Skipping JPEG XR.');
		return;
	}
	const wasm = await import(wasmJs.replace(/\\/g, '/'));
	await wasm.default({ module_or_path: fs.readFileSync(wasmBin) });

	for (const [file, channels, bits, sampleFormat, numericType, scale, tolerance] of [
		['standalone_gray8.jxr', 1, 8, 1, 'uint8', 255, 0],
		['standalone_rgb8.jxr', 3, 8, 1, 'uint8', 255, 0],
		['standalone_gray16.jxr', 1, 16, 1, 'uint16', 65535, 0],
		['standalone_f32.jxr', 1, 32, 3, 'float32', 1, 1e-3],
	]) {
		const bytes = new Uint8Array(fs.readFileSync(path.join(samplesDir, file)));
		const result = wasm.decode_jpegxr_fast(bytes);
		assert.strictEqual(result.width, 64, `${file} width`);
		assert.strictEqual(result.height, 48, `${file} height`);
		assert.strictEqual(result.channels, channels, `${file} channels`);
		assert.strictEqual(result.bits_per_sample, bits, `${file} bits per sample`);
		assert.strictEqual(result.sample_format, sampleFormat, `${file} sample format`);
		assert.strictEqual(result.source_numeric_type, numericType, `${file} numeric type`);

		// The samples arrive in the type the file stores.
		const kind = { uint8: 1, uint16: 2, float32: 0 }[numericType];
		assert.strictEqual(result.sample_kind, kind, `${file} carrier`);
		const data = kind === 1 ? result.take_data_as_u8() : kind === 2 ? result.take_data_as_u16() : result.take_data_as_f32();
		assert.strictEqual(data.length, 64 * 48 * channels, `${file} sample count`);
		// The red channel of the RGB fixture carries the pattern; the other two
		// are derived from it, so checking the first channel is enough to prove
		// the stride and row order are right.
		let worst = 0;
		for (let y = 0; y < 48; y++) {
			for (let x = 0; x < 64; x++) {
				const expected = scale === 1
					? pattern(x, y)
					: Math.floor(pattern(x, y) * scale);
				worst = Math.max(worst, Math.abs(data[(y * 64 + x) * channels] - expected));
			}
		}
		assert.ok(worst <= tolerance,
			`${file}: worst sample error ${worst} exceeds ${tolerance}`);
		console.log(`✅ ${file} decodes to ${channels}-channel ${numericType} (worst error ${worst})`);
	}

	// Alpha lives in a separate plane of the container and half floats are
	// their own pixel formats; both decode to jxrlib's (imagecodecs') values.
	for (const [file, bits, sampleFormat, numericType, last] of [
		['standalone_rgba8.jxr', 8, 1, 'uint8', [200, 180, 95, 238]],
		['standalone_rgba_f16.jxr', 16, 3, 'float16', [Infinity, 0.75, 65504, 1]],
	]) {
		const bytes = new Uint8Array(fs.readFileSync(path.join(samplesDir, file)));
		const result = wasm.decode_jpegxr_fast(bytes);
		assert.deepStrictEqual(
			[result.width, result.height, result.channels, result.bits_per_sample, result.sample_format, result.source_numeric_type],
			[5, 4, 4, bits, sampleFormat, numericType], `${file} layout`);
		const data = result.take_data_as_f32();
		assert.deepStrictEqual([...data.slice(-4)], last, `${file} last pixel`);
		console.log(`✅ ${file} keeps its alpha plane as ${numericType}`);
	}

	// Windows imaging tools and Zeiss CZI name 24bppBGR or 32bppBGRA as the
	// pixel format. The codestream is the same, so only the last GUID byte
	// changes, and the colours must not.
	const guid = Buffer.from('24c3dd6f034efe4bb1853d77768dc9', 'hex');
	const rgbaGuid = Buffer.from('2dadc7f58d6add43a7a8a29935261ae9', 'hex');
	for (const [file, lastByte, name] of [
		['standalone_rgb8.jxr', 0x0c, '24bppBGR'],
		['standalone_rgba8.jxr', 0x0f, '32bppBGRA'], ['standalone_rgba8.jxr', 0x10, '32bppPBGRA'],
	]) {
		const bytes = fs.readFileSync(path.join(samplesDir, file));
		const expected = wasm.decode_jpegxr_fast(new Uint8Array(bytes)).take_data_as_f32();
		const at = Math.max(bytes.indexOf(guid), bytes.indexOf(rgbaGuid));
		assert.ok(at > 0, `${file} names its pixel format`);
		guid.copy(bytes, at);
		bytes[at + 15] = lastByte;
		const actual = wasm.decode_jpegxr_fast(new Uint8Array(bytes)).take_data_as_f32();
		const channels = file.includes('rgba') ? 4 : 3;
		assert.ok(expected.some((value, i) => i % channels === 0 && value !== expected[i + 2]), 'red and blue differ');
		assert.deepStrictEqual(actual, expected, `${name} must decode to RGB order`);
		console.log(`✅ JPEG XR ${name} keeps red and blue in place`);
	}

	// A file that is not JPEG XR at all must be refused by signature rather
	// than handed to the codec.
	assert.throws(() => wasm.decode_jpegxr_fast(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])),
		/Not a JPEG XR file/, 'a non-JPEG XR buffer must be rejected by signature');
	console.log('✅ Non-JPEG XR bytes are rejected by signature');
}

/**
 * Standalone JPEG 2000, decoded by hayro-jpeg2000 through
 * `decode_jpeg2000_fast` in the heavy-codec module — the same codestream
 * decoder TIFF compression 34712 uses, with no TIFF wrapper to describe the
 * samples.
 *
 * Every fixture is LOSSLESS (`level=0`), so all of them are checked against the
 * generator's own formula with zero tolerance rather than against a snapshot.
 *
 * `standalone_gray12.jp2` is the case that matters for remote sensing and the
 * one a plausible-looking implementation gets wrong: a Sentinel-2 band is
 * 12-bit precision stored in 16-bit samples, so `bits_per_sample` must report
 * the 16-bit STORAGE width while `type_max` reports the 12-bit PRECISION.
 * Getting type_max from the storage width instead renders a correct decode at
 * a sixteenth brightness.
 */
async function testJpeg2000() {
	const wasmJs = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.js');
	const wasmBin = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.wasm');
	if (!fs.existsSync(wasmBin)) {
		console.log('⚠️  media/wasm/codec-wasm.wasm not found — run `npm run build:wasm:codecs` first. Skipping JPEG 2000.');
		return;
	}
	const wasm = await import(wasmJs.replace(/\\/g, '/'));
	await wasm.default({ module_or_path: fs.readFileSync(wasmBin) });

	for (const [file, channels, bits, numericType, scale, typeMax] of [
		['standalone_gray8.jp2', 1, 8, 'uint8', 255, 255],
		['standalone_rgb8.jp2', 3, 8, 'uint8', 255, 255],
		['standalone_gray16.jp2', 1, 16, 'uint16', 65535, 65535],
		['standalone_gray12.jp2', 1, 16, 'uint16', 4095, 4095],
		// The bare codestream spelling, with no JP2 box structure around it.
		['standalone_gray8.j2k', 1, 8, 'uint8', 255, 255],
		// HTJ2K (Part 15) codestreams with the reversible colour transform.
		['standalone_rgb8_htj2k.j2k', 3, 8, 'uint8', 255, 255],
		['standalone_rgb16_htj2k.j2k', 3, 16, 'uint16', 65535, 65535],
	]) {
		const bytes = new Uint8Array(fs.readFileSync(path.join(samplesDir, file)));
		const result = wasm.decode_jpeg2000_fast(bytes);
		assert.strictEqual(result.width, 64, `${file} width`);
		assert.strictEqual(result.height, 48, `${file} height`);
		assert.strictEqual(result.channels, channels, `${file} channels`);
		assert.strictEqual(result.bits_per_sample, bits, `${file} storage bits per sample`);
		assert.strictEqual(result.sample_format, 1, `${file} sample format is unsigned integer`);
		assert.strictEqual(result.source_numeric_type, numericType, `${file} numeric type`);
		assert.strictEqual(result.type_max, typeMax,
			`${file} type_max must be the codestream precision, not the storage width`);

		// The samples arrive in the type the file stores.
		const kind = { uint8: 1, uint16: 2, float32: 0 }[numericType];
		assert.strictEqual(result.sample_kind, kind, `${file} carrier`);
		const data = kind === 1 ? result.take_data_as_u8() : kind === 2 ? result.take_data_as_u16() : result.take_data_as_f32();
		assert.strictEqual(data.length, 64 * 48 * channels, `${file} sample count`);
		let worst = 0;
		for (let y = 0; y < 48; y++) {
			for (let x = 0; x < 64; x++) {
				const expected = Math.floor(pattern(x, y) * scale);
				worst = Math.max(worst, Math.abs(data[(y * 64 + x) * channels] - expected));
			}
		}
		assert.strictEqual(worst, 0, `${file}: lossless decode must match the generator exactly`);
		console.log(`✅ ${file} decodes to ${channels}-channel ${numericType}, type_max ${typeMax} (lossless)`);
	}

	// The webview decodes large files in code-block shares across the codec
	// pool and finishes on the main thread; that must give the same samples.
	for (const file of ['standalone_rgb8.jp2', 'standalone_gray12.jp2', 'standalone_gray8.j2k', 'standalone_rgb16_htj2k.j2k']) {
		const bytes = new Uint8Array(fs.readFileSync(path.join(samplesDir, file)));
		const expected = wasm.decode_jpeg2000_fast(bytes).take_data_as_f32();
		for (const parts of [2, 3]) {
			const shares = Array.from({ length: parts }, (_, part) => wasm.jpeg2000_code_block_part(bytes, part, parts));
			const lengths = Uint32Array.from(shares, share => share.length);
			const joined = new Float32Array(lengths.reduce((sum, length) => sum + length, 0));
			let offset = 0;
			for (const share of shares) { joined.set(share, offset); offset += share.length; }
			const result = wasm.decode_jpeg2000_from_parts(bytes, joined, lengths);
			assert.deepStrictEqual(result.take_data_as_f32(), expected, `${file}: ${parts} code-block shares`);
		}
	}
	assert.throws(() => wasm.decode_jpeg2000_from_parts(
		new Uint8Array(fs.readFileSync(path.join(samplesDir, 'standalone_gray8.jp2'))), new Float32Array(3), Uint32Array.of(3)),
		/code-block shares do not fit/, 'shares that do not fit the codestream must be rejected');
	console.log('✅ JPEG 2000 code-block shares finish to the single-call samples');

	// The same for the frame of a DICOM file, whose header is read apart.
	{
		const read = name => new Uint8Array(fs.readFileSync(path.join(samplesDir, 'scientific', name)));
		const bytes = read('synthetic-ct-jpeg2000.dcm');
		const expected = wasm.decode_dicom_fast(bytes, 0);
		const frame = wasm.dicom_jpeg2000_frame(bytes, 0, 0);
		const [header, codestream] = [frame.take_header(), frame.take_codestream()];
		const shares = [0, 1, 2].map(part => wasm.jpeg2000_code_block_part(codestream, part, 3));
		const result = wasm.decode_dicom_from_parts(header, codestream, 0,
			Float32Array.from(shares.flatMap(share => [...share])), Uint32Array.from(shares, share => share.length));
		assert.strictEqual(result.metadata_json, expected.metadata_json, 'the header alone describes the frame');
		assert.deepStrictEqual([result.data_min, result.data_max], [expected.data_min, expected.data_max]);
		assert.deepStrictEqual(result.take_data_as_f32(), expected.take_data_as_f32());
		assert.strictEqual(wasm.dicom_jpeg2000_frame(bytes, 0, bytes.length), undefined, 'a small frame is not split');
		assert.strictEqual(wasm.dicom_jpeg2000_frame(read('synthetic-ct-htj2k.dcm'), 0, 0), undefined, 'HTJ2K is not split');
		assert.strictEqual(wasm.dicom_jpeg2000_frame(read('synthetic-ct.dcm'), 0, 0), undefined, 'native pixels are not split');
		console.log('✅ DICOM JPEG 2000 shares finish to the single-call samples');
	}

	// The core module carries the share export the strip workers' glue calls,
	// but only as the external-codec marker.
	const coreJs = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.js');
	const core = await import(coreJs.replace(/\\/g, '/'));
	await core.default({ module_or_path: fs.readFileSync(path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.wasm')) });
	assert.throws(() => core.jpeg2000_code_block_part(new Uint8Array(8), 0, 2), /\[external-codec:JPEG 2000\]/,
		'the core build must report the JPEG 2000 codec, not decode');
	console.log('✅ The core module defers JPEG 2000 shares to the codec module');

	// Neither a JP2 signature box nor an SOC/SIZ codestream.
	assert.throws(() => wasm.decode_jpeg2000_fast(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])),
		/Not a JPEG 2000 file/, 'a non-JPEG 2000 buffer must be rejected by signature');
	console.log('✅ Non-JPEG 2000 bytes are rejected by signature');
}

/**
 * Standalone JPEG XL, decoded by jxl-rs through `decode_jxl_plane`. This module
 * is built SEPARATELY from tiff-wasm (see wasm/jxl-decoder), which is why this
 * loads a second module rather than reusing the one testJpegXr initialized.
 *
 * Every fixture is lossless, so all of them — including the 16-bit and float32
 * ones — are checked against the generator's formula with ZERO tolerance. That
 * is the point of the suite: the JavaScript decoder this replaced returned
 * 8-bit RGBA whatever went in, and `standalone_gray16` and `standalone_f32`
 * are exactly the cases it got wrong.
 */
async function testJpegXl() {
	const wasmJs = path.join(__dirname, '..', 'media', 'wasm', 'jxl-wasm.js');
	const wasmBin = path.join(__dirname, '..', 'media', 'wasm', 'jxl-wasm.wasm');
	assert.ok(fs.existsSync(wasmBin), 'media/wasm/jxl-wasm.wasm not found; run `npm run build:wasm:jxl` first');
	const wasm = await import(wasmJs.replace(/\\/g, '/'));
	await wasm.default({ module_or_path: fs.readFileSync(wasmBin) });

	for (const [file, channels, bits, sampleFormat, numericType, scale] of [
		['standalone_gray8.jxl', 1, 8, 1, 'uint8', 255],
		['standalone_rgb8.jxl', 3, 8, 1, 'uint8', 255],
		['standalone_rgba8.jxl', 4, 8, 1, 'uint8', 255],
		['standalone_gray16.jxl', 1, 16, 1, 'uint16', 65535],
		['standalone_f32.jxl', 1, 32, 3, 'float32', 1],
	]) {
		const bytes = new Uint8Array(fs.readFileSync(path.join(samplesDir, file)));
		const result = wasm.decode_jxl_plane(bytes, '{}');
		assert.strictEqual(result.width, 64, `${file} width`);
		assert.strictEqual(result.height, 48, `${file} height`);
		assert.strictEqual(result.channels, channels, `${file} channels`);
		assert.strictEqual(result.bits_per_sample, bits, `${file} bits per sample`);
		assert.strictEqual(result.sample_format, sampleFormat, `${file} sample format`);
		assert.strictEqual(result.source_numeric_type, numericType, `${file} numeric type`);

		// The samples arrive in the type the file stores.
		const kind = { uint8: 1, uint16: 2, float32: 0 }[numericType];
		assert.strictEqual(result.sample_kind, kind, `${file} carrier`);
		const data = kind === 1 ? result.take_data_as_u8() : kind === 2 ? result.take_data_as_u16() : result.take_data_as_f32();
		assert.strictEqual(data.length, 64 * 48 * channels, `${file} sample count`);
		let worst = 0;
		for (let y = 0; y < 48; y++) {
			for (let x = 0; x < 64; x++) {
				const expected = scale === 1
					? Math.fround(pattern(x, y))
					: Math.floor(pattern(x, y) * scale);
				worst = Math.max(worst, Math.abs(data[(y * 64 + x) * channels] - expected));
			}
		}
		assert.strictEqual(worst, 0, `${file}: lossless fixture decoded with error ${worst}`);
		// The alpha fixture stores a constant 200, which an invented opaque
		// alpha channel (255) would not match.
		if (channels === 4) {
			assert.strictEqual(data[3], 200, `${file} alpha sample`);
		}
		console.log(`✅ ${file} decodes to ${channels}-channel ${numericType} losslessly`);
	}

	// A strip written by libjxl <= 0.12, whose gradient-only fast path clamped
	// the gradient property where the specification wraps it. It only decodes
	// through the legacy retry; the Rust test checks every sample against djxl.
	{
		const file = 'jxl_legacy_gradient_f32.jxl';
		const result = wasm.decode_jxl_plane(new Uint8Array(fs.readFileSync(path.join(samplesDir, file))), '{}');
		assert.strictEqual(result.width, 5120, `${file} width`);
		assert.strictEqual(result.height, 12, `${file} height`);
		const data = result.take_data_as_f32();
		const finite = data.reduce((count, value) => count + (Number.isFinite(value) ? 1 : 0), 0);
		assert.strictEqual(finite, 11955, `${file} finite samples`);
		console.log(`✅ ${file} decodes through the legacy libjxl gradient retry`);
	}

	// The lazy JXL module contains the same TIFF/DICOM parsers as the core
	// module. Container retries therefore retain tags, pages, BitsStored and
	// every other container rule while supplying only the missing codec.
	for (const compression of [50002, 52546]) {
		const file = new Uint8Array(fs.readFileSync(path.join(samplesDir, 'jxl_u16.tif')));
		// DNG 1.7 gave the same codestream a second number.
		const view = new DataView(file.buffer);
		const directory = view.getUint32(4, true);
		for (let i = 0; i < view.getUint16(directory, true); i++) {
			if (view.getUint16(directory + 2 + i * 12, true) === 259) { view.setUint16(directory + 10 + i * 12, compression, true); }
		}
		const result = wasm.decode_tiff(file);
		assert.strictEqual(result.compression, compression, 'embedded TIFF compression');
		assert.strictEqual(result.bits_per_sample, 16, 'embedded TIFF depth');
		const bytes = result.take_data_as_u8();
		const data = new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
		let worst = 0;
		for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) {
			worst = Math.max(worst, Math.abs(data[y * 64 + x] - Math.floor(pattern(x, y) * 65535)));
		}
		assert.strictEqual(worst, 0, 'JPEG XL in TIFF must retain every uint16 sample');
		console.log(`✅ JPEG XL compression ${compression} decodes losslessly inside TIFF`);
	}
	{
		const file = path.join(samplesDir, 'scientific', 'synthetic-ct-jpegxl.dcm');
		const result = wasm.decode_dicom_fast(new Uint8Array(fs.readFileSync(file)), 0);
		assert.strictEqual(result.bits_per_sample, 12, 'DICOM BitsStored');
		const data = result.take_data_as_f32();
		let worst = 0;
		for (let y = 0; y < 48; y++) for (let x = 0; x < 64; x++) {
			worst = Math.max(worst, Math.abs(data[y * 64 + x] - Math.floor(pattern(x, y) * 4095)));
		}
		assert.strictEqual(worst, 0, 'JPEG XL DICOM must retain every 12-bit sample');
		console.log('✅ JPEG XL Lossless transfer syntax decodes losslessly inside DICOM');
	}

	// What libtiff and libjxl make of blocks that do not say what the tags say:
	// an alpha channel that is opaque everywhere is left out of the codestream.
	for (const [file, bits, format] of [['rgba_opaque_lossy.tif', 8, 1], ['rgba_partly_opaque_lossy_tiled.tif', 8, 1], ['f16.tif', 16, 3]]) {
		const result = wasm.decode_tiff(new Uint8Array(fs.readFileSync(path.join(samplesDir, 'jxl', file))));
		assert.deepStrictEqual([result.width, result.height, result.bits_per_sample, result.sample_format], [200, 150, bits, format], file);
		const data = format === 3 ? result.take_data_as_f32() : result.take_data_as_u8();
		if (file === 'f16.tif') {
			assert.strictEqual(data.reduce((max, value) => Math.max(max, value), 0), 1, `${file} maximum`);
			continue;
		}
		const alpha = data.filter((_, i) => i % 4 === 3);
		assert.strictEqual(alpha.length, 200 * 150, `${file} pixels`);
		assert.strictEqual(alpha.every(value => value === 255), file === 'rgba_opaque_lossy.tif', `${file} alpha`);
	}
	console.log('✅ JPEG XL TIFF blocks with left-out alpha and half floats decode');

	// A header may claim any size. Refusing it must not take the memory first.
	for (const file of ['huge_20000.jxl', 'huge_60000.jxl']) {
		assert.throws(() => wasm.decode_jxl_plane(new Uint8Array(fs.readFileSync(path.join(samplesDir, 'jxl', file))), '{}'),
			/cut short|too large/, file);
	}
	console.log('✅ A claimed size without the data is refused');

	// A file that is not JPEG XL must be refused by signature rather than fed
	// to the codec.
	assert.throws(() => wasm.decode_jxl_plane(new Uint8Array(12), '{}'),
		/Not a JPEG XL file/, 'a non-JPEG XL buffer must be rejected by signature');
	console.log('✅ Non-JPEG XL bytes are rejected by signature');
}

async function main() {
	console.log('🧪 Running format decoder smoke-tests (PNG, JPEG XR, JPEG XL)...\n');
	await testJpegXr();
	await testJpeg2000();
	await testJpegXl();

	// --- PNG via UPNG (the path the extension uses for 16-bit PNGs) ---
	const pngCases = [
		['png_u16_gray.png', 16, 10, 16, 0], // ctype 0 = grayscale
		['png_u8_rgb.png', 16, 10, 8, 2], // ctype 2 = truecolor
	];
	for (const [file, w, h, depth, ctype] of pngCases) {
		const p = UPNG.decode(ab(file));
		assert.strictEqual(p.width, w, `${file} width`);
		assert.strictEqual(p.height, h, `${file} height`);
		assert.strictEqual(p.depth, depth, `${file} bit depth`);
		assert.strictEqual(p.ctype, ctype, `${file} color type`);
		assert.ok(p.data && p.data.length > 0, `${file} has pixel data`);
		console.log(`✅ PNG ${file} -> ${w}x${h} depth=${depth} ctype=${ctype}`);
	}

	console.log('\n🎉 All format decoder smoke-tests passed.\n');
}

main().catch(err => {
	console.error('❌ Format decoder smoke-test failed:');
	console.error(err);
	process.exit(1);
});
