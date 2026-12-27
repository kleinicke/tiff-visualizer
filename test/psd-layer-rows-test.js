/**
 * Opening the Layers view of a PSD/PSB decodes its layers in the layered
 * worker, where the core WebAssembly is loaded: ag-psd reads the document
 * with `useRawData`, and each plain 8-bit RGB or grayscale layer's pixels
 * decode with Rust's `decode_psd_composite_rows` (`setPsdRowsDecoder`). The
 * result must be the ag-psd decode byte for byte: every asset (pixels, masks,
 * sizes, offsets, flags), the document summary and the metadata.
 *
 * Documents come from ag-psd's writer (offset, translucent, hidden, masked and
 * grouped layers; PSD and PSB) and from the repository's samples, plus the
 * large benchmark PSDs when they are present. A layer the Rust decoder cannot
 * reproduce (a row that does not fill the width) must leave the whole
 * document to ag-psd.
 */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { readPsd, writePsdBuffer } = require('ag-psd');

/** Deterministic bytes. */
function noise(length, seed) {
	const out = new Uint8ClampedArray(length);
	let state = seed >>> 0 || 1;
	for (let i = 0; i < length; i++) {
		state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
		out[i] = state & 0xff;
	}
	return out;
}

/** Smooth-ish pixels, so PackBits has runs to find. */
function gradient(width, height, seed, alpha) {
	const data = new Uint8ClampedArray(width * height * 4);
	const jitter = noise(width * height, seed);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const i = (y * width + x) * 4;
			data[i] = (x >> 3) & 0xff; data[i + 1] = (y >> 2) & 0xff; data[i + 2] = jitter[y * width + x] & 0xf0;
			data[i + 3] = alpha(x, y);
		}
	}
	return data;
}

/** Typed arrays as their type and hash, so documents compare as JSON. */
function comparable(value) {
	return JSON.parse(JSON.stringify(value, (_key, item) => ArrayBuffer.isView(item)
		? `${item.constructor.name}:${item.length}:${crypto.createHash('sha256').update(Buffer.from(item.buffer, item.byteOffset, item.byteLength)).digest('hex')}`
		: item));
}

function generatedDocuments() {
	const width = 1300, height = 900;
	const image = (w, h, seed, alpha = () => 255) => ({ width: w, height: h, data: gradient(w, h, seed, alpha) });
	const maskImage = (w, h) => {
		const data = new Uint8ClampedArray(w * h * 4);
		for (let i = 0; i < w * h; i++) { const v = (i % w) * 255 / w; data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v; data[i * 4 + 3] = 255; }
		return { width: w, height: h, data };
	};
	const psd = {
		width, height,
		imageData: image(width, height, 1),
		children: [
			{ name: 'base', left: 0, top: 0, imageData: image(width, height, 2) },
			{ name: 'offset translucent', left: 140, top: 75, opacity: 0.6, blendMode: 'multiply', imageData: image(700, 500, 3, (x, y) => (x * y) & 0xff) },
			{ name: 'hidden', hidden: true, left: 900, top: 600, imageData: image(300, 200, 4, (x) => x < 150 ? 0 : 255) },
			{ name: 'masked', left: 50, top: 400, imageData: image(600, 400, 5), mask: { left: 60, top: 420, imageData: maskImage(500, 300) } },
			{ name: 'group', opened: true, children: [
				{ name: 'inside', left: 300, top: 100, blendMode: 'screen', imageData: image(400, 640, 6, (x, y) => (x + y) % 3 ? 255 : 0) },
				{ name: 'clipped', clipping: true, left: 320, top: 120, imageData: image(200, 300, 7) },
			] },
		],
	};
	return [
		['ag-psd writer PSD', 'psd', new Uint8Array(writePsdBuffer(psd))],
		['ag-psd writer PSB', 'psb', new Uint8Array(writePsdBuffer(psd, { psb: true }))],
	];
}

function fileDocuments() {
	const files = [
		'test-samples/e2e/pattern.psd',
		'test-samples/psd_lab_8bit.psd',
		'../test_data/try-formats/psd--eagle_af.psd',
		'../test_data/benchmark/eagle_af_5k.psd',
		'../test_data/try-formats/psb--nl_01_depth_preview.psb',
	];
	return files
		.map(file => path.join(__dirname, '..', file))
		.filter(file => fs.existsSync(file))
		.map(file => [path.basename(file), file.toLowerCase().endsWith('.psb') ? 'psb' : 'psd', new Uint8Array(fs.readFileSync(file))]);
}

async function main() {
	const wasm = await import('../media/wasm/tiff-wasm.js');
	await wasm.default({ module_or_path: await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm')) });
	const { decodeLayeredPreview, setPsdRowsDecoder } = await import('../out/media/modules/layered-preview-decoders.js');
	let rowsDecoded = 0;
	let rowFailures = 0;
	const agPsd = (format, bytes) => {
		setPsdRowsDecoder(null);
		try { return decodeLayeredPreview(format, bytes.slice().buffer, { layersOnly: true }); }
		finally { setPsdRowsDecoder(rust); }
	};
	const rust = (blob, counts, width, rows, targets, compression, grayscale) => {
		let rgba;
		try { rgba = wasm.decode_psd_composite_rows(blob, counts, width, rows, targets, compression, false, grayscale, false); }
		catch (error) { rowFailures++; throw error; }
		rowsDecoded += rows;
		return rgba;
	};
	setPsdRowsDecoder(rust);

	const decodedInRust = [];
	/** Compares the decode with ag-psd's; returns the rows Rust decoded. */
	const identical = (name, format, bytes) => {
		let expected;
		try {
			expected = agPsd(format, bytes);
		} catch (error) {
			// Refused by ag-psd (Lab, ...): the Rust path must refuse it too.
			assert.throws(() => decodeLayeredPreview(format, bytes.slice().buffer, { layersOnly: true }),
				{ message: error.message }, `${name}: must fail like ag-psd`);
			return 0;
		}
		const before = rowsDecoded;
		const failuresBefore = rowFailures;
		const decoded = decodeLayeredPreview(format, bytes.slice().buffer, { layersOnly: true });
		delete decoded.decodeTimings;
		delete expected.decodeTimings;
		assert.deepEqual(comparable(decoded), comparable(expected), `${name}: differs from ag-psd`);
		if (rowsDecoded > before && rowFailures === failuresBefore) { decodedInRust.push(name); }
		return rowsDecoded - before;
	};
	for (const [name, format, bytes] of [...generatedDocuments(), ...fileDocuments()]) { identical(name, format, bytes); }
	assert.ok(decodedInRust.length >= 2, 'the generated documents must decode in Rust');

	// The PackBits row-length table of the 'offset translucent' layer's first channel.
	const [, format, bytes] = generatedDocuments()[0];
	const layer = readPsd(bytes.slice().buffer, { useRawData: true, skipCompositeImageData: true, skipThumbnail: true })
		.children.find(child => child.name === 'offset translucent');
	const channel = layer.rawData.channels.find(entry => entry.id === 0);
	assert.equal(channel.compression, 1);
	const height = layer.bottom - layer.top;
	const table = channel.data.byteOffset;

	// Both decoders cut rows by their stored lengths, so a channel's last row
	// stored one byte short ends in a zero in both.
	const cut = bytes.slice();
	const view = new DataView(cut.buffer);
	view.setUint16(table + (height - 1) * 2, view.getUint16(table + (height - 1) * 2) - 1);
	assert.ok(identical('a row one byte short', format, cut) > 0, 'the short row must still decode in Rust');

	// A row that does not fill the width fails in Rust: the document then
	// decodes with ag-psd alone, and still identically.
	const empty = bytes.slice();
	new DataView(empty.buffer).setUint16(table + 5 * 2, 0);
	identical('an empty row', format, empty);
	assert.equal(rowFailures, 1, 'the empty row must fail in Rust once, leaving the document to ag-psd');

	console.log(`PSD layer rows: identical to ag-psd for ${decodedInRust.join(', ')}; an empty row falls back to ag-psd`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
