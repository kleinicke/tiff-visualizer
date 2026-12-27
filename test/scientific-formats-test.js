'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { buildDicom, dcmPixelSamples } = require('./lib/decoder-cases');

// FITS, DICOM, NetCDF, CZI, ND2, LIF and SDT are decoded by Rust/WASM only — their
// TypeScript parsers have all been deleted. These tests assert format
// semantics (row order, numeric domain, mesh projection, mosaic assembly)
// rather than parity, so they now drive the wasm decoders directly. Broader
// coverage lives in test/rust-scientific-conformance-test.js.
let wasm = null;
let codecWasm = null;
async function initWasm() {
	if (wasm) { return wasm; }
	const wasmJs = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.js');
	const wasmBin = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.wasm');
	wasm = await import(wasmJs.replace(/\\/g, '/'));
	await wasm.default({ module_or_path: fs.readFileSync(wasmBin) });
	// The heavy-codec module, for the transfer syntaxes whose codecs the core
	// build does not carry. `withCodecModule` below routes to it the same way
	// the webview does.
	const codecJs = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.js');
	const codecBin = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.wasm');
	if (fs.existsSync(codecBin)) {
		codecWasm = await import(codecJs.replace(/\\/g, '/'));
		await codecWasm.default({ module_or_path: fs.readFileSync(codecBin) });
	}
	return wasm;
}

/**
 * Run `decode` against the core module, and against the heavy-codec module if
 * the core reports a codec it does not carry — the routing the webview
 * performs, so these tests exercise it rather than assuming it.
 */
function withCodecModule(decode) {
	try {
		return decode(wasm);
	} catch (error) {
		if (!/\[external-codec:/.test(String(error?.message ?? error)) || !codecWasm) { throw error; }
		return decode(codecWasm);
	}
}

/** Mirrors the worker's `scientificResultToDecoded`. `take_data_as_f32()` is
 * destructive, so it is called exactly once here. */
function toDecoded(result) {
	return {
		width: result.width,
		height: result.height,
		channels: result.channels,
		data: result.take_data_as_f32(),
		metadata: JSON.parse(result.metadata_json),
		numericDomain: {
			bitsPerSample: result.bits_per_sample,
			sampleFormat: result.sample_format,
			typeMin: result.type_min,
			typeMax: result.type_max,
			sourceNumericType: result.source_numeric_type,
		},
	};
}
const parseFits = (buf) => toDecoded(wasm.decode_fits_fast(new Uint8Array(buf)));
const parseDicom = (buf, frameIndex = 0) =>
	toDecoded(withCodecModule(mod => mod.decode_dicom_fast(new Uint8Array(buf), frameIndex >>> 0)));
const parseNetCdf = (buf, options = {}) => toDecoded(wasm.decode_netcdf_fast(new Uint8Array(buf), JSON.stringify(options)));
const parseCzi = (buf, options = {}) =>
	toDecoded(withCodecModule(mod => mod.decode_czi_fast(new Uint8Array(buf), JSON.stringify(options))));
const parseNd2 = (buf, options = {}) => toDecoded(wasm.decode_nd2_fast(new Uint8Array(buf), JSON.stringify(options)));
const parseLif = (buf, options = {}) => toDecoded(wasm.decode_lif_fast(new Uint8Array(buf), JSON.stringify(options)));
const parseSdt = (buf, options = {}) => toDecoded(wasm.decode_sdt_fast(new Uint8Array(buf), JSON.stringify(options)));
const fixtures = path.join(__dirname, '..', 'test-samples', 'scientific');

function arrayBuffer(file) {
	const bytes = fs.readFileSync(path.join(fixtures, file));
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** One full-resolution CZI subblock around an already-encoded codestream.
 * This intentionally contains no metadata: the test isolates the container's
 * compression dispatch, payload bounds and pixel-layout mapping. */
function compressedCzi(payload, { compression, pixelType, width, height }) {
	const segment = (id, data) => {
		const header = Buffer.alloc(32);
		header.write(id, 0, 'ascii');
		header.writeBigInt64LE(BigInt(data.length), 16);
		header.writeBigInt64LE(BigInt(data.length), 24);
		return Buffer.concat([header, data]);
	};
	const directoryEntry = filePosition => {
		const entry = Buffer.alloc(32 + 2 * 20);
		entry.write('DV', 0, 'ascii');
		entry.writeInt32LE(pixelType, 2);
		entry.writeBigInt64LE(BigInt(filePosition), 6);
		entry.writeInt32LE(compression, 18);
		entry.writeInt32LE(2, 28);
		for (const [index, name, size] of [[0, 'X', width], [1, 'Y', height]]) {
			const at = 32 + index * 20;
			entry.write(name, at, 'ascii');
			entry.writeInt32LE(0, at + 4);
			entry.writeInt32LE(size, at + 8);
			entry.writeInt32LE(size, at + 16);
		}
		return entry;
	};

	const fileHeaderSize = 32 + 512;
	const inline = directoryEntry(fileHeaderSize);
	const fixed = Buffer.alloc(Math.max(256, 16 + inline.length));
	fixed.writeBigInt64LE(BigInt(payload.length), 8);
	inline.copy(fixed, 16);
	const subblock = segment('ZISRAWSUBBLOCK', Buffer.concat([fixed, payload]));
	const directoryPosition = fileHeaderSize + subblock.length;
	const directoryFixed = Buffer.alloc(128);
	directoryFixed.writeInt32LE(1, 0);
	const directory = segment('ZISRAWDIRECTORY', Buffer.concat([
		directoryFixed, directoryEntry(fileHeaderSize),
	]));
	const fileHeader = Buffer.alloc(512);
	fileHeader.writeInt32LE(1, 0);
	fileHeader.writeBigInt64LE(BigInt(directoryPosition), 0x34);
	return Buffer.concat([segment('ZISRAWFILE', fileHeader), subblock, directory]);
}

/** A valid small TIFF-flavoured LZW stream using only clear/literal/EOI
 * 9-bit codes. Keeping the fixture below 254 literals avoids a code-width
 * transition, which is separately covered by the TIFF LZW matrix. */
function literalLzw(bytes) {
	const codes = [256, ...bytes, 257];
	const out = [];
	let accumulator = 0;
	let bits = 0;
	for (const code of codes) {
		accumulator = accumulator * 512 + code;
		bits += 9;
		while (bits >= 8) {
			bits -= 8;
			out.push(Math.floor(accumulator / (2 ** bits)) & 0xff);
			accumulator %= 2 ** bits;
		}
	}
	if (bits) { out.push((accumulator * (2 ** (8 - bits))) & 0xff); }
	return Buffer.from(out);
}

function testFits() {
	const image = parseFits(arrayBuffer('synthetic-gradient.fits'));
	assert.deepStrictEqual([image.width, image.height, image.channels], [32, 24, 1]);
	assert.strictEqual(image.metadata.bitpix, 16);
	assert.deepStrictEqual(image.numericDomain, {
		bitsPerSample: 16, sampleFormat: 2,
		typeMin: -16484, typeMax: 16283.5, sourceNumericType: 'int16',
	});
	assert.strictEqual(image.data[0], -100 + 0.5 * 2300, 'FITS rows should be displayed top-down');
	assert.strictEqual(image.data[23 * 32], -100, 'FITS bottom row should contain the first stored row');
}

function testDicom() {
	const image = parseDicom(arrayBuffer('synthetic-ct.dcm'));
	assert.deepStrictEqual([image.width, image.height, image.channels], [32, 24, 1]);
	assert.strictEqual(image.metadata.transferSyntax, '1.2.840.10008.1.2.1');
	assert.strictEqual(image.data[0], -1024);
	assert.strictEqual(image.data[767], -257);
	assert.strictEqual(image.metadata.windowCenter, -640);
	assert.deepStrictEqual(image.numericDomain, {
		bitsPerSample: 12, sampleFormat: 1,
		typeMin: -1024, typeMax: 3071, sourceNumericType: 'uint16',
	}, 'the Float32 decode carrier must retain the DICOM source domain');
}

function testDicomFrameLabels() {
	const labels = Buffer.from('Series 4\\Series 4\\Series 6\\Series 6', 'latin1');
	const paddedLabels = labels.length % 2 === 0 ? labels : Buffer.concat([labels, Buffer.from(' ')]);
	const bytes = buildDicom({
		explicit: true, little: true, rows: 1, columns: 1, frames: 4,
		bitsAllocated: 16, bitsStored: 12, signed: 0,
		photometric: 'MONOCHROME2', pixelDataVR: 'OW',
		pixelBytes: dcmPixelSamples([1, 2, 3, 4], 16, true),
		extraElements: [[0x0018, 0x2002, 'SH', paddedLabels]],
	});
	const image = parseDicom(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
	assert.deepStrictEqual(image.metadata.frameLabels, ['Series 4', 'Series 4', 'Series 6', 'Series 6']);
}

/** PS3.10 allows a TIFF header in the 128-byte preamble. The decoder must
 * read the dataset after `DICM` and ignore whatever the preamble holds. */
function testDicomTiffPreamble() {
	const bytes = buildDicom({
		explicit: true, little: true, rows: 1, columns: 3,
		bitsAllocated: 16, bitsStored: 16, signed: 0,
		photometric: 'MONOCHROME2', pixelDataVR: 'OW',
		pixelBytes: dcmPixelSamples([7, 300, 65535], 16, true),
	});
	Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]).copy(bytes, 0);
	const image = parseDicom(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
	assert.deepStrictEqual([image.width, image.height, image.channels], [3, 1, 1]);
	assert.deepStrictEqual(Array.from(image.data), [7, 300, 65535]);
}

/** Uncompressed YBR_FULL_422 stores Y0 Y1 Cb Cr per pixel pair; it expands
 * to full-rate YBR and converts to RGB like YBR_FULL (values from pydicom). */
function testDicomYbr422() {
	const bytes = buildDicom({
		explicit: true, little: true, rows: 1, columns: 4, samples: 3, planar: 0,
		bitsAllocated: 8, bitsStored: 8, signed: 0, frames: 2,
		photometric: 'YBR_FULL_422', pixelDataVR: 'OB',
		pixelBytes: Buffer.from([76, 150, 85, 255, 128, 0, 128, 128, 29, 29, 255, 107, 255, 255, 255, 255]),
	});
	const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
	const first = parseDicom(buffer, 0);
	assert.strictEqual(first.channels, 3);
	assert.strictEqual(first.metadata.photometric, 'RGB');
	assert.deepStrictEqual(Array.from(first.data), [254, 0, 0, 255, 74, 74, 128, 128, 128, 0, 0, 0]);
	const second = parseDicom(buffer, 1);
	assert.deepStrictEqual(Array.from(second.data), [0, 0, 254, 0, 0, 254, 255, 121, 255, 255, 121, 255]);
}

/** Compressed CZI subblocks must decode to the same pixels as the
 * uncompressed twin. Zstd-1 optionally applies "hi-lo byte packing" — every
 * sample's low byte for the whole tile, then every high byte — and only the
 * third fixture exercises that: the other two decode correctly even if the
 * unpacking is skipped entirely. scripts/make-czi-testdata.py asserts that
 * file really is packed before writing it. */
function testCziCompressedSubblocks() {
	const reference = parseCzi(arrayBuffer('synthetic-czi-none.czi'));
	assert.deepStrictEqual([reference.width, reference.height, reference.channels], [64, 48, 1]);

	for (const [file, label] of [
		['synthetic-czi-zstd0.czi', 'Zstd-0'],
		['synthetic-czi-zstd1.czi', 'Zstd-1'],
		['synthetic-czi-zstd1-hilo.czi', 'Zstd-1 with hi-lo byte packing'],
	]) {
		const image = parseCzi(arrayBuffer(file));
		assert.deepStrictEqual(
			[image.width, image.height, image.channels],
			[reference.width, reference.height, reference.channels],
			`${label}: geometry`,
		);
		assert.deepStrictEqual(Array.from(image.data), Array.from(reference.data),
			`CZI ${label} must decode to the same samples as the uncompressed twin`);
		console.log(`  ✅ CZI ${label} matches the uncompressed twin exactly`);
	}

	// CHUNKED (mode 7): two independently compressed raw-LZ4 blocks.
	const chunked = Buffer.from([
		1, 2, 18, 7, 3, 2, 16, 6, 2, 1, 1, 0, 0xf0, 1,
		...Array.from({ length: 16 }, (_, i) => i),
		0x60, 16, 17, 18, 19, 20, 21,
	]);
	const chunkedCzi = parseCzi(compressedCzi(chunked, {
		compression: 7, pixelType: 0, width: 22, height: 1,
	}));
	assert.deepStrictEqual(Array.from(chunkedCzi.data), Array.from({ length: 22 }, (_, i) => i));
	console.log('  ✅ CZI CHUNKED LZ4 assembles independent blocks exactly');
}

function testCziJpegLzwAndJpegXr() {
	// JPEG (mode 1) reuses the core zune-jpeg decoder. Use the exact RGB
	// codestream already embedded in the DICOM fixture, then compare the CZI
	// result with the standalone decoder so colour order cannot drift.
	const dicom = fs.readFileSync(path.join(fixtures, 'synthetic-ct-jpegbaseline-rgb.dcm'));
	const jpegStart = dicom.indexOf(Buffer.from([0xff, 0xd8]));
	const jpegEnd = dicom.indexOf(Buffer.from([0xff, 0xd9]), jpegStart) + 2;
	assert.ok(jpegStart >= 0 && jpegEnd > jpegStart, 'DICOM JPEG fixture contains a codestream');
	const jpeg = dicom.subarray(jpegStart, jpegEnd);
	const jpegReferenceResult = wasm.decode_jpeg_fast(new Uint8Array(jpeg));
	const jpegReference = jpegReferenceResult.take_data_as_u8();
	const jpegCzi = parseCzi(compressedCzi(jpeg, {
		compression: 1, pixelType: 3, width: 64, height: 48,
	}));
	assert.deepStrictEqual([jpegCzi.width, jpegCzi.height, jpegCzi.channels], [64, 48, 3]);
	assert.deepStrictEqual(Array.from(jpegCzi.data), Array.from(jpegReference),
		'CZI JPEG must reuse the standalone JPEG decoder without reversing RGB');
	console.log('  ✅ CZI JPEG reuses the core JPEG decoder');

	// LZW (mode 2) is the same TIFF-flavoured byte stream as TIFF compression 5.
	const lzwPixels = Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 3) & 0xff));
	const lzwCzi = parseCzi(compressedCzi(literalLzw(lzwPixels), {
		compression: 2, pixelType: 0, width: 8, height: 8,
	}));
	assert.deepStrictEqual(Array.from(lzwCzi.data), Array.from(lzwPixels));
	console.log('  ✅ CZI LZW reuses the TIFF LZW decoder');

	// JPEG XR (mode 4) must make the core request the heavy module, where the
	// exact same normalized pixels as standalone `.jxr` are produced.
	const jxr = fs.readFileSync(path.join(fixtures, '..', 'standalone_gray16.jxr'));
	assert.throws(
		() => wasm.decode_czi_fast(new Uint8Array(compressedCzi(jxr, {
			compression: 4, pixelType: 1, width: 64, height: 48,
		})), '{}'),
		/\[external-codec:JPEG XR\]/,
		'CZI JPEG XR must request the lazy heavy-codec module',
	);
	assert.ok(codecWasm, 'the heavy-codec WASM is required for CZI JPEG XR coverage');
	const jxrReference = codecWasm.decode_jpegxr_fast(new Uint8Array(jxr)).take_data_as_f32();
	const jxrCzi = parseCzi(compressedCzi(jxr, {
		compression: 4, pixelType: 1, width: 64, height: 48,
	}));
	assert.deepStrictEqual(Array.from(jxrCzi.data), Array.from(jxrReference));
	console.log('  ✅ CZI JPEG XR routes to and reuses the general JPEG XR decoder');

	// Slide scanners store Bgr24 tiles with the 24bppBGR format GUID. The
	// result must be RGB, as for the same pixels in a JPEG or raw tile.
	const rgbJxr = fs.readFileSync(path.join(fixtures, '..', 'standalone_rgb8.jxr'));
	const rgbReference = codecWasm.decode_jpegxr_fast(new Uint8Array(rgbJxr)).take_data_as_f32();
	const bgrJxr = Buffer.from(rgbJxr);
	const guidAt = bgrJxr.indexOf(Buffer.from('24c3dd6f034efe4bb1853d77768dc90d', 'hex'));
	assert.ok(guidAt > 0, 'the fixture names 24bppRGB');
	bgrJxr[guidAt + 15] = 0x0c;
	const bgrCzi = parseCzi(compressedCzi(bgrJxr, {
		compression: 4, pixelType: 3, width: 64, height: 48,
	}));
	assert.deepStrictEqual(Array.from(bgrCzi.data), Array.from(rgbReference),
		'a Bgr24 JPEG XR tile must not swap red and blue');
	console.log('  ✅ CZI Bgr24 JPEG XR tiles come back as RGB');
}

/** Every compressed transfer syntax must decode to the SAME samples as the
 * uncompressed twin. The fixtures are written by scripts/make-dicom-testdata.py
 * and all hold identical pixels, so any difference here is a decoder bug rather
 * than a property of the file.
 *
 * Every codec is decoded from the encapsulated fragments by pure-Rust code in
 * this crate: JPEG 2000, JPEG-LS and lossless JPEG by dedicated crates, JPEG
 * Baseline by the same zune-jpeg the TIFF path uses, and RLE Lossless by the
 * PackBits reader in dicom.rs. Deflated Explicit VR is inflated before
 * parsing. */
function testDicomTransferSyntaxes() {
	const reference = parseDicom(arrayBuffer('synthetic-ct-codec-ref.dcm'));
	assert.deepStrictEqual([reference.width, reference.height, reference.channels], [64, 48, 1]);

	for (const [file, syntax, label] of [
		['synthetic-ct-deflated.dcm', '1.2.840.10008.1.2.1.99', 'Deflated Explicit VR'],
		['synthetic-ct-jpeg2000.dcm', '1.2.840.10008.1.2.4.90', 'JPEG 2000 Lossless'],
		['synthetic-ct-htj2k.dcm', '1.2.840.10008.1.2.4.201', 'HTJ2K Lossless'],
		['synthetic-ct-jpegls.dcm', '1.2.840.10008.1.2.4.80', 'JPEG-LS Lossless'],
		['synthetic-ct-jpeglossless.dcm', '1.2.840.10008.1.2.4.70', 'JPEG Lossless SV1'],
		// Predictor 6 rounds negative differences down (T.81 Table H.1); a
		// truncating decoder drifts and returns a visibly wrong image.
		['synthetic-ct-jpeglossless-predictor6.dcm', '1.2.840.10008.1.2.4.57', 'JPEG Lossless predictor 6'],
		['synthetic-ct-rle.dcm', '1.2.840.10008.1.2.5', 'RLE Lossless'],
	]) {
		const image = parseDicom(arrayBuffer(file));
		assert.strictEqual(image.metadata.transferSyntax, syntax, `${label}: transfer syntax`);
		assert.deepStrictEqual(
			[image.width, image.height, image.channels],
			[reference.width, reference.height, reference.channels],
			`${label}: geometry`,
		);
		assert.deepStrictEqual(Array.from(image.data), Array.from(reference.data),
			`${label} must decode to the same samples as the uncompressed twin`);
		console.log(`  ✅ ${label} matches the uncompressed twin exactly`);
	}

	// JPEG Baseline is the one LOSSY syntax, so its reference is libjpeg's own
	// decode of the same codestream (written uncompressed by
	// scripts/make-dicom-testdata.py) rather than the source array or another
	// twin. Baseline decoders agree only to an IDCT tolerance, so this asserts
	// closeness, not equality — which still catches wrong geometry, a wrong
	// channel order, a missing YCbCr->RGB transform, or a byte-order mistake,
	// all of which are off by far more than a rounding step.
	//
	// This path used to run through dicom-pixeldata; it now uses the same
	// zune-jpeg the TIFF decoder does, which is why it is worth a real fixture
	// rather than only the 4x4 golden.
	const JPEG_IDCT_TOLERANCE = 2;
	for (const [file, reference, channels, photometric, label] of [
		['synthetic-ct-jpegbaseline.dcm', 'synthetic-ct-jpegbaseline-ref.dcm', 1, 'MONOCHROME2', 'JPEG Baseline greyscale'],
		['synthetic-ct-jpegbaseline-rgb.dcm', 'synthetic-ct-jpegbaseline-rgb-ref.dcm', 3, 'RGB', 'JPEG Baseline RGB (4:4:4)'],
	]) {
		const image = parseDicom(arrayBuffer(file));
		const expected = parseDicom(arrayBuffer(reference));
		assert.strictEqual(image.metadata.transferSyntax, '1.2.840.10008.1.2.4.50', `${label}: transfer syntax`);
		assert.deepStrictEqual(
			[image.width, image.height, image.channels],
			[expected.width, expected.height, channels],
			`${label}: geometry`,
		);
		// The decoded samples are RGB even when the file declares YBR_FULL,
		// because the decoder applied the inverse transform; the reported
		// photometric has to say so or the renderer would convert twice.
		assert.strictEqual(image.metadata.photometric, photometric, `${label}: reported photometric`);
		let worst = 0;
		for (let i = 0; i < expected.data.length; i++) {
			worst = Math.max(worst, Math.abs(image.data[i] - expected.data[i]));
		}
		assert.ok(worst <= JPEG_IDCT_TOLERANCE,
			`${label}: worst sample error ${worst} exceeds the IDCT tolerance ${JPEG_IDCT_TOLERANCE}`);
		console.log(`  ✅ ${label} matches libjpeg's decode (worst error ${worst})`);
	}
}

/** `decode_dicom_fast` decodes JPEG Baseline Pixel Data natively now (via
 * the shared zune-jpeg) instead of throwing the
 * `requires codec: jpeg-baseline` error that used to route through the
 * TS `extractDicomJpegFrame` + shared zune-jpeg fallback (both deleted).
 * This asserts the same real 96-frame fixture decodes directly. */
async function testJpegBaselineDicom() {
	const fixture = '/Users/florian/Projects/cursor/test_data/testfiles/scientific/0002.DCM';
	if (!fs.existsSync(fixture)) { return; }
	const bytes = fs.readFileSync(fixture);
	const wasmMod = await initWasm();

	const first = wasmMod.decode_dicom_fast(new Uint8Array(bytes), 0);
	const firstData = first.take_data_as_f32();
	const firstMeta = JSON.parse(first.metadata_json);
	assert.deepStrictEqual([first.width, first.height, first.channels], [512, 512, 1]);
	assert.strictEqual(firstMeta.frames, 96);
	assert.strictEqual(firstMeta.frameIndex, 0);
	assert.strictEqual(firstMeta.rescaleSlope, 1, 'missing RescaleSlope must default to identity');
	assert.strictEqual(firstMeta.rescaleIntercept, 0);
	assert.strictEqual(first.type_max, (2 ** first.bits_per_sample) - 1);
	assert.strictEqual(firstMeta.windowCenter, null, 'missing WindowCenter must remain unspecified');
	assert.strictEqual(firstMeta.windowWidth, null, 'missing WindowWidth must remain unspecified');
	assert.strictEqual(firstData.length, 512 * 512);

	const last = wasmMod.decode_dicom_fast(new Uint8Array(bytes), 95);
	const lastData = last.take_data_as_f32();
	const lastMeta = JSON.parse(last.metadata_json);
	assert.deepStrictEqual([last.width, last.height, last.channels], [512, 512, 1]);
	assert.strictEqual(lastMeta.frameIndex, 95);
	assert.notStrictEqual(Buffer.compare(Buffer.from(firstData.buffer), Buffer.from(lastData.buffer)), 0,
		'frame 0 and frame 95 must decode to different pixel data');

	console.log('✅ Real 96-frame JPEG Baseline DICOM decodes first/last frames natively via decode_dicom_fast');
}

function testNetCdf() {
	const image = parseNetCdf(arrayBuffer('synthetic-temperature.nc'));
	assert.deepStrictEqual([image.width, image.height, image.channels], [32, 24, 1]);
	assert.strictEqual(image.metadata.variable, 'temperature');
	assert.strictEqual(image.numericDomain.sampleFormat, 3);
	assert.ok(Math.abs(image.data[0] - 273.15) < 0.001);
	assert.ok(Math.abs(image.data[767] - 287.75) < 0.001);
}

function testMpasNetCdf() {
	const fixture = '/Users/florian/Projects/cursor/test_data/testfiles/scientific/x16.2562.grid.nc';
	if (!fs.existsSync(fixture)) { return; }
	const bytes = fs.readFileSync(fixture);
	const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
	const mesh = parseNetCdf(buffer);
	assert.deepStrictEqual([mesh.width, mesh.height, mesh.channels], [720, 360, 1]);
	assert.strictEqual(mesh.metadata.viewMode, 'mpas-mesh');
	// The default must be a simulated field, not the mesh it lives on. MPAS
	// stores geometry (areaCell, latCell, indexToCellID, ...) beside the model
	// output under the same nCells dimension, and the geometry comes first in
	// file order — so an unguarded "first variable" default opens an ocean
	// model showing cell areas in m^2.
	assert.strictEqual(mesh.metadata.variable, 'h',
		'should default to a time-varying field rather than mesh geometry');
	assert.ok(!mesh.metadata.variable.endsWith('Cell'),
		'mesh geometry must never be the default variable');
	assert.deepStrictEqual(mesh.metadata.variables.map(variable => variable.name), ['h_s', 'h', 'ke', 'tracers', 'areaCell'],
		'every nCells variable stays selectable, the geometry after the data');
	const finite = Array.from(mesh.data).filter(Number.isFinite);
	assert.ok(finite.length > 200000, 'MPAS polygons should cover most projection pixels');
	const range = finite.reduce((current, value) => ({ min: Math.min(current.min, value), max: Math.max(current.max, value) }), { min: Infinity, max: -Infinity });
	assert.ok(range.min > 0 && range.max >= range.min);

	const field = parseNetCdf(buffer, { variableName: 'h', indices: { Time: 0, nVertLevels: 0 } });
	assert.strictEqual(field.metadata.variable, 'h');
	assert.deepStrictEqual(field.metadata.selectors.map(selector => selector.name), ['Time', 'nVertLevels']);
	assert.ok(Array.from(field.data).some(value => value === 1000));
	console.log('✅ Real MPAS NetCDF: variable selection and nCells mesh projection');
}


function testCzi() {
	const buffer = arrayBuffer('synthetic-stack.czi');
	const image = parseCzi(buffer);
	// Two 16px tiles blitted side by side into one 32px-wide plane.
	assert.deepStrictEqual([image.width, image.height, image.channels], [32, 24, 1]);
	assert.strictEqual(image.metadata.pixelTypeName, 'Gray8');
	assert.strictEqual(image.metadata.tileCount, 2, 'both mosaic tiles should be assembled');
	assert.strictEqual(image.metadata.subBlockCount, 12);
	assert.deepStrictEqual(image.numericDomain, {
		bitsPerSample: 8, sampleFormat: 1,
		typeMin: 0, typeMax: 255, sourceNumericType: 'uint8',
	});
	// Pixel value is (tileOffset + x + z * 40 + c * 100); Z=0, C=0 here.
	assert.strictEqual(image.data[0], 0);
	assert.strictEqual(image.data[15], 15);
	assert.strictEqual(image.data[16], 16, 'second tile should start at x=16');
	assert.strictEqual(image.data[31], 31);

	// Selectors expose only the axes with more than one coordinate; M is a
	// mosaic axis and must not be offered as a plane selector.
	//
	// A selector carries `labels` when the FILE names its options, and omits
	// them when it does not. That single fact is what the viewer uses to decide
	// dropdown versus slider, for every format — so the presence of names here
	// is part of the decoder's contract, not a display detail.
	assert.deepStrictEqual(image.metadata.selectors, [
		{ name: 'C', size: 2, value: 0, labels: ['DAPI', 'GFP'] },
		{ name: 'Z', size: 3, value: 0, valueLabel: '0 µm' },
	]);
	assert.deepStrictEqual(image.metadata.channelNames, ['DAPI', 'GFP']);
	assert.strictEqual(image.metadata.channelName, 'DAPI');
	assert.ok(Math.abs(image.metadata.scalingXUm - 0.1) < 1e-9);
	assert.ok(Math.abs(image.metadata.scalingZUm - 0.5) < 1e-9);

	const plane = parseCzi(buffer, { indices: { Z: 2, C: 1 } });
	assert.strictEqual(plane.data[0], 2 * 40 + 100);
	assert.strictEqual(plane.metadata.channelName, 'GFP');
	assert.strictEqual(plane.metadata.selectors.find(s => s.name === 'Z').value, 2);

	// Out-of-range coordinates clamp instead of throwing.
	const clamped = parseCzi(buffer, { indices: { Z: 99 } });
	assert.strictEqual(clamped.metadata.selectors.find(s => s.name === 'Z').value, 2);

	assert.throws(() => parseCzi(new Uint8Array(64).buffer), /Invalid CZI signature/);
	console.log('✅ CZI: mosaic assembly, Z/C plane selection, channel names, scaling');
}


/**
 * `synthetic-stack.nd2` is 4x3, uint16, 2 channels, 2 timepoints x 3 Z, with
 * each sample encoding its own coordinate as `1000*frame + 100*channel +
 * 10*y + x`. Rows are padded by two bytes so that a decoder ignoring
 * `uiWidthBytes` shears the image instead of quietly passing.
 */
function testNd2() {
	const buffer = arrayBuffer('synthetic-stack.nd2');

	const first = parseNd2(buffer);
	assert.deepStrictEqual([first.width, first.height, first.channels], [4, 3, 1],
		'a multi-channel fluorescence ND2 yields one plane at a time');
	assert.strictEqual(first.metadata.format, 'ND2');
	assert.strictEqual(first.metadata.pixelTypeName, 'uint16');
	assert.deepStrictEqual(first.numericDomain, {
		bitsPerSample: 16, sampleFormat: 1,
		typeMin: 0, typeMax: 65535, sourceNumericType: 'uint16',
	});
	// Row padding: without honouring uiWidthBytes, row 1 would start mid-row.
	assert.strictEqual(first.data[0], 0, 'pixel (0,0) of frame 0 channel 0');
	assert.strictEqual(first.data[3], 3, 'pixel (3,0) follows x');
	assert.strictEqual(first.data[4], 10, 'row 1 starts after the padded stride');
	assert.strictEqual(first.data[11], 23, 'last pixel is (3,2)');

	// The time loop is declared (2); the Z loop of 3 is not, and has to be
	// recovered as the leftover factor of the 6 stored frames. The file does
	// not say what it is, so it is not called a stage position.
	const axes = Object.fromEntries(first.metadata.selectors.map(s => [s.name, s.size]));
	assert.deepStrictEqual(axes, { T: 2, Frame: 3, C: 2 },
		'the undeclared inner loop is recovered from the frame count');

	// Frame index is the mixed radix of the axes: T=1,Frame=2 -> frame 1*3+2 = 5.
	const late = parseNd2(buffer, { indices: { T: 1, Frame: 2, C: 1 } });
	assert.strictEqual(late.data[0], 5 * 1000 + 100, 'T/Frame flatten to the right frame');
	assert.strictEqual(late.data[11], 5 * 1000 + 100 + 23);

	// Channels are independent measurements, so C selects rather than composites.
	const second = parseNd2(buffer, { indices: { C: 1 } });
	assert.strictEqual(second.data[0], 100, 'channel 1 of frame 0');

	// Out-of-range coordinates clamp instead of throwing, because the slider
	// can outrun a reload.
	const clamped = parseNd2(buffer, { indices: { T: 99, Frame: 99, C: 99 } });
	assert.strictEqual(clamped.data[0], 5 * 1000 + 100, 'coordinates clamp to the last plane');

	assert.strictEqual(Math.round(first.metadata.scalingXUm * 100) / 100, 0.25,
		'calibration is reported in micrometres per pixel');

	// A legacy container must be named as such, not called corrupt.
	const legacy = new Uint8Array(64);
	assert.throws(() => wasm.decode_nd2_fast(legacy, '{}'), /legacy/i,
		'a non-chunk ND2 reports that it is a legacy file');
}

/** `synthetic-regions.nd2` from `scripts/make-nd2-regions-testdata.py`, which the nd2 package reads. */
function testNd2Regions() {
	const buffer = arrayBuffer('synthetic-regions.nd2');
	const expected = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test-samples', 'scientific', 'synthetic-regions.expected.json'), 'utf8'));
	assert.strictEqual(parseNd2(buffer).metadata.storedRegions, true, 'opening the file says that regions can be asked for');
	assert.strictEqual(parseNd2(arrayBuffer('synthetic-stack.nd2')).metadata.storedRegions, undefined);

	const width = 48;
	const read = (T, P) => parseNd2(buffer, { indices: { T, P }, storedRegions: true }).metadata;
	for (let frame = 0; frame < 4; frame++) {
		const { layers } = read(frame >> 1, frame & 1);
		assert.deepStrictEqual(layers.map(({ name, color, error }) => [name, color, error]), [['Nuclei', '#80ff00', undefined], ['Unused', '#ff0000', undefined]]);
		assert.deepStrictEqual(layers[1].objects, [], 'a layer without objects in this frame');
		const objects = Object.fromEntries(layers[0].objects.map(object => {
			const pixels = [];
			let at = 0;
			object.runs.forEach((length, index) => {
				for (const end = at + length; at < end; at++) {
					if (index % 2) { pixels.push((object.y + Math.floor(at / object.width)) * width + object.x + at % object.width); }
				}
			});
			return [object.id, pixels];
		}));
		assert.deepStrictEqual(objects, expected[frame], `objects of frame ${frame}`);
	}
	assert.deepStrictEqual((({ x, y, width: w, height }) => [x, y, w, height])(read(0, 0).layers[0].objects[1]), [40, 20, 8, 7]);

	const early = read(0, 0);
	assert.strictEqual(early.skippedRois, 1, 'the Bezier curve');
	assert.deepStrictEqual(early.rois, [
		{ kind: 'rect', x: 6, y: 6, width: 12, height: 4, name: 'Cell', color: '#ff0000' },
		{ kind: 'ellipse', x: 21, y: 12, width: 6, height: 8, name: 'Moving', color: '#00ff00' },
		{ kind: 'polygon', points: [30, 20, 42, 20, 36, 28], color: '#0000ff', unconfirmed: true },
	], 'the region switched off is left out');
	const late = read(1, 1);
	assert.deepStrictEqual([late.rois[1].x, late.rois[1].y], [33, 16], 'the region has moved after 1 s');
	const { name, kind, ...bleach } = late.rois[3];
	assert.deepStrictEqual([name, kind], ['Bleach', 'ellipse'], 'a region of the second position');
	assert.ok(Math.abs(bleach.x - 20) + Math.abs(bleach.y - 12) + Math.abs(bleach.width - 8) + Math.abs(bleach.height - 8) < 1e-9);
}

/**
 * `synthetic-stack.lif` is 4x3, uint16, 2 channels, 2 Z, one series, with each
 * sample encoding `1000*channel + 100*z + 10*y + x`. It exercises the
 * stride-driven addressing: channels are separated by a whole volume, so a
 * decoder assuming interleaved samples reads the wrong plane entirely.
 */
function testLif() {
	const buffer = arrayBuffer('synthetic-stack.lif');

	const first = parseLif(buffer);
	assert.deepStrictEqual([first.width, first.height, first.channels], [4, 3, 1]);
	assert.strictEqual(first.metadata.format, 'LIF');
	assert.strictEqual(first.metadata.seriesName, 'SeriesA');
	assert.strictEqual(first.metadata.seriesCount, 1);
	assert.deepStrictEqual(first.numericDomain, {
		bitsPerSample: 16, sampleFormat: 1,
		typeMin: 0, typeMax: 65535, sourceNumericType: 'uint16',
	});
	assert.strictEqual(first.data[0], 0);
	assert.strictEqual(first.data[3], 3);
	assert.strictEqual(first.data[4], 10, 'row stride comes from the Y BytesInc');
	assert.strictEqual(first.data[11], 23);

	const axes = Object.fromEntries(first.metadata.selectors.map(s => [s.name, s.size]));
	assert.deepStrictEqual(axes, { Z: 2, C: 2 },
		'a single-series file offers no series selector');

	const z1 = parseLif(buffer, { indices: { Z: 1 } });
	assert.strictEqual(z1.data[0], 100, 'Z steps by its own BytesInc');

	// The planar channel layout is the point: channel 1 lives a whole volume
	// further into the block, not one sample over.
	const c1 = parseLif(buffer, { indices: { C: 1 } });
	assert.strictEqual(c1.data[0], 1000, 'channel 1 is offset by its BytesInc');
	const both = parseLif(buffer, { indices: { Z: 1, C: 1 } });
	assert.strictEqual(both.data[11], 1000 + 100 + 23);

	assert.deepStrictEqual(first.metadata.channelNames, ['Ch0', 'Ch1']);

	// A file cut short shows what is there and says so.
	const cut = parseLif(buffer.slice(0, buffer.byteLength - 10), { indices: { Z: first.metadata.selectors.find(s => s.name === 'Z').size - 1, C: 1 } });
	assert.match(cut.metadata.notice, /ends inside this plane/);
	assert.strictEqual(cut.data[0], both.data[0] - 100 + 100 * cut.metadata.selectedIndices.Z);

	const bad = new Uint8Array(64);
	assert.throws(() => wasm.decode_lif_fast(bad, '{}'), /LIF/i);
}

function testSdt() {
	for (const file of ['synthetic-flim.sdt', 'synthetic-flim-zip.sdt']) {
		const first = parseSdt(arrayBuffer(file));
		assert.deepStrictEqual([first.width, first.height, first.channels], [5, 4, 1]);
		assert.strictEqual(first.data[0], 28, `${file}: integrated first histogram`);
		assert.strictEqual(first.data[19], 8 * (30 + 12) + 28, `${file}: padded data is cropped`);
		assert.deepStrictEqual(first.metadata.selectors.map(s => s.name), ['Mode'], `${file}: sums use every bin`);
		assert.strictEqual(first.metadata.histogramBins, 8);
		assert.ok(Math.abs(first.metadata.binWidthNanoseconds - 0.8) < 1e-6);

		const bin = parseSdt(arrayBuffer(file), { indices: { Mode: 2, T: 3 } });
		assert.deepStrictEqual(bin.metadata.selectors.map(s => s.name), ['Mode', 'T']);
		assert.strictEqual(bin.data[0], 3, `${file}: raw bin 3`);
		assert.strictEqual(bin.data[19], 45, `${file}: last pixel raw bin 3`);
		const mean = parseSdt(arrayBuffer(file), { indices: { Mode: 1 } });
		assert.ok(Math.abs(mean.data[0] - 4) < 1e-6, `${file}: weighted mean arrival time`);
	}
	const whole = arrayBuffer('synthetic-flim.sdt');
	const cut = parseSdt(whole.slice(0, whole.byteLength - 60));
	assert.match(cut.metadata.notice, /cut short/);
	assert.strictEqual(cut.data[0], 28);
	console.log('✅ SDT: integrated intensity, mean-arrival and time-bin views (raw + ZIP)');
}

async function main() {
	console.log('Running FITS/DICOM/NetCDF/CZI/ND2/LIF/SDT parser tests...');
	await initWasm();
	testFits();
	testDicom();
	testDicomFrameLabels();
	testDicomYbr422();
	testDicomTiffPreamble();
	testDicomTransferSyntaxes();
	await testJpegBaselineDicom();
	testNetCdf();
	testCzi();
	testCziCompressedSubblocks();
	testCziJpegLzwAndJpegXr();
	testNd2();
	testNd2Regions();
	testLif();
	testSdt();
	testMpasNetCdf();
	console.log('FITS, DICOM, NetCDF, CZI, ND2, LIF and SDT parser tests passed.');
}

main().catch(error => {
	console.error(error);
	process.exit(1);
});
