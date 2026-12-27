/**
 * Opening the Layers view of a PSD/PSB decodes its layers in the layered
 * worker, where the core WebAssembly is loaded: ag-psd reads the document
 * with `useRawData`, and each plain RGB or grayscale layer's pixels decode
 * with Rust's `decode_psd_composite_rows` or, stored as ZIP,
 * `decode_psd_zip_layer` (`setPsdRowsDecoder`). The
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
const { writeDeepPsd } = require('./lib/deep-psd.cjs');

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

function deepDocuments() {
	const width = 160, height = 120;
	const documents = [];
	for (const depth of [8, 16, 32]) {
		const sample = (c, x, y) => c === -1 ? (x >> 3) / 20 : ((x * 5 + y * 3 + c * 40) % 257) / 256 * (depth === 32 ? 4 : 1);
		for (const compression of [0, 1, 2, 3]) {
			for (const [suffix, mode, psb] of [['', 3, false], [' PSB', 3, true], [' gray', 1, false]]) {
				const colours = mode === 1 ? [0] : [0, 1, 2];
				documents.push({
					name: `${depth}-bit, compression ${compression}${suffix}`,
					bytes: writeDeepPsd({
						width, height, depth, mode, psb,
						layers: [
							{ left: 0, top: 0, right: width, bottom: height, channels: colours, compression, sample, name: 'opaque' },
							{ left: 13, top: -9, right: 98, bottom: 61, channels: [-1, ...colours], compression, sample, name: 'moved' },
						],
						composite: { channels: colours.length, compression: 0, sample },
					}),
				});
			}
		}
	}
	return documents;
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
	const rust = (blob, counts, width, rows, targets, compression, grayscale, depth) => {
		let rgba;
		try {
			rgba = compression >= 2
				? wasm.decode_psd_zip_layer(blob, counts, width, rows, targets, grayscale, depth, compression === 3)
				: wasm.decode_psd_composite_rows(blob, counts, width, rows, targets, compression, false, grayscale, false, depth, false);
		}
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

	// 16 and 32-bit layers, and 8-bit ones stored as ZIP, in all four ways a
	// channel can be stored.
	for (const { name, bytes } of deepDocuments()) {
		assert.ok(identical(name, 'psd', bytes) > 0, `${name}: must decode in Rust`);
		assert.equal(rowFailures, 0, name);
	}
	{
		// A damaged stream leaves the document to ag-psd, whatever it makes of it.
		const { bytes } = deepDocuments().find(document => document.name === '16-bit, compression 3');
		const raw = readPsd(bytes.slice().buffer, { useRawData: true, skipCompositeImageData: true, skipThumbnail: true });
		const channel = raw.children[0].rawData.channels[1].data;
		bytes.fill(0xff, channel.byteOffset + 40, channel.byteOffset + 80);
		identical('damaged ZIP layer', 'psd', bytes);
		assert.equal(rowFailures, 1, 'the damaged stream must fail in Rust once');
		rowFailures = 0;
	}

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

	// The Layers view reads a PSD/PSB only up to the end of its layer and
	// mask section (psd-layer-section.ts). Decoded from those bytes, every
	// document must equal its whole-file decode; one that would need more
	// must say so rather than decode differently.
	const { psdLayerSectionEnd, PSD_SECTION_MARGIN } = await import('../out/media/modules/psd-layer-section.js');
	const { PSD_LAYER_SECTION_INCOMPLETE } = await import('../out/media/modules/layered-preview-decoders.js');
	const sectionEnd = bytes => psdLayerSectionEnd(async (offset, length) => bytes.subarray(offset, offset + length), bytes.length);
	const sectionOnly = (format, bytes, filled) => decodeLayeredPreview(format, bytes.slice(0, filled).buffer, { layersOnly: true, layerSectionOnly: true });
	const sectionChecked = [];
	// Documents where ag-psd overruns a section even in the whole file.
	const sectionDeferred = [];
	for (const [name, format, bytes] of [...generatedDocuments(), ...fileDocuments()]) {
		const end = await sectionEnd(bytes);
		let expected;
		try { expected = decodeLayeredPreview(format, bytes.slice().buffer, { layersOnly: true }); }
		catch {
			if (end !== null) { assert.throws(() => sectionOnly(format, bytes, end), { message: PSD_LAYER_SECTION_INCOMPLETE }, `${name}: section read must defer to the whole file`); }
			continue;
		}
		if (end === null) { continue; }
		assert.ok(end < bytes.length, `${name}: the section ends before the composite`);
		delete expected.decodeTimings;
		// With the margin the viewer reads, and cut exactly at the section's end.
		let deferred = false;
		for (const filled of [Math.min(bytes.length, end + PSD_SECTION_MARGIN), end]) {
			let decoded;
			try { decoded = sectionOnly(format, bytes, filled); }
			catch (error) {
				// Allowed (the viewer then reads the whole file), never a different decode.
				assert.equal(error.message, PSD_LAYER_SECTION_INCOMPLETE, `${name}: section read failed otherwise`);
				deferred = true;
				continue;
			}
			delete decoded.decodeTimings;
			assert.deepEqual(comparable(decoded), comparable(expected), `${name}: section read (${filled} of ${bytes.length} bytes) differs`);
		}
		(deferred ? sectionDeferred : sectionChecked).push(name);
	}
	// Layers decoded while the section arrives (PsdLayerPrefetch) must be
	// taken only where ag-psd plans the same rows, and change nothing.
	const { PsdLayerPrefetch } = await import('../out/media/modules/layered-preview-decoders.js');
	const prefetchedUsed = [];
	for (const [name, format, bytes] of [...generatedDocuments(), ...fileDocuments()]) {
		if (!sectionChecked.includes(name)) { continue; }
		const end = await sectionEnd(bytes);
		const section = bytes.slice(0, Math.min(bytes.length, end + PSD_SECTION_MARGIN));
		const prefetch = new PsdLayerPrefetch(section, rust);
		const step = Math.max(1, Math.floor(section.length / 37));
		for (let received = 0; received < section.length; received += step) { prefetch.advance(received); }
		prefetch.advance(section.length);
		const ahead = prefetch.rows.size;
		const decoded = decodeLayeredPreview(format, section.buffer, { layersOnly: true, layerSectionOnly: true, prefetchedRows: prefetch.rows });
		delete decoded.decodeTimings;
		const expected = decodeLayeredPreview(format, bytes.slice().buffer, { layersOnly: true });
		delete expected.decodeTimings;
		assert.deepEqual(comparable(decoded), comparable(expected), `${name}: prefetched layers differ`);
		assert.equal(prefetch.rows.size, 0, `${name}: every prefetched layer must be taken`);
		if (ahead) { prefetchedUsed.push(`${name} (${ahead})`); }
	}
	for (const name of ['ag-psd writer PSD', 'ag-psd writer PSB', 'eagle_af_5k.psd']) {
		const present = [...generatedDocuments(), ...fileDocuments()].some(([doc]) => doc === name);
		assert.ok(!present || prefetchedUsed.some(entry => entry.startsWith(`${name} (`)), `${name} must decode layers ahead`);
	}
	{
		// A prefetched raster whose plan differs from ag-psd's is not taken.
		const [, format, bytes] = generatedDocuments()[0];
		const end = await sectionEnd(bytes);
		const section = bytes.slice(0, end);
		const prefetch = new PsdLayerPrefetch(section, rust);
		prefetch.advance(section.length);
		assert.ok(prefetch.rows.size > 0);
		for (const entry of prefetch.rows.values()) { entry.plan = { ...entry.plan, width: entry.plan.width + 1 }; entry.data = new Uint8ClampedArray(entry.data.length); }
		const decoded = decodeLayeredPreview(format, section.buffer, { layersOnly: true, layerSectionOnly: true, prefetchedRows: prefetch.rows });
		delete decoded.decodeTimings;
		const expected = decodeLayeredPreview(format, bytes.slice().buffer, { layersOnly: true });
		delete expected.decodeTimings;
		assert.deepEqual(comparable(decoded), comparable(expected), 'a different plan must decode again');
	}
	for (const name of ['ag-psd writer PSD', 'ag-psd writer PSB', 'pattern.psd', 'psd--eagle_af.psd', 'eagle_af_5k.psd']) {
		const present = [...generatedDocuments(), ...fileDocuments()].some(([doc]) => doc === name);
		assert.ok(!present || sectionChecked.includes(name), `${name} must decode from its layer section`);
	}
	{
		// A channel whose stored length runs past the section, and a document
		// without layers, need the whole file.
		const [, docFormat, doc] = generatedDocuments()[0];
		const end = await sectionEnd(doc);
		const raw = readPsd(doc.slice().buffer, { useRawData: true, skipCompositeImageData: true, skipThumbnail: true });
		const first = raw.children[0].rawData.channels[0].data;
		// Find the first channel's id and 4-byte length in the layer records.
		const long = doc.slice();
		const records = new DataView(long.buffer);
		let patched = false;
		for (let at = 0; at + 6 <= end && !patched; at++) {
			if (records.getInt16(at) === raw.children[0].rawData.channels[0].id && records.getUint32(at + 2) === first.byteLength + 2) {
				records.setUint32(at + 2, records.getUint32(at + 2) + doc.length);
				patched = true;
			}
		}
		assert.ok(patched, 'found the first channel length');
		assert.throws(() => sectionOnly(docFormat, long, end), { message: PSD_LAYER_SECTION_INCOMPLETE }, 'an overlong channel must need the whole file');
		// ag-psd writes a placeholder layer; replace the section with empty
		// layer and global mask info, so the composite is all there is.
		const written = new Uint8Array(writePsdBuffer({ width: 64, height: 48, imageData: { width: 64, height: 48, data: noise(64 * 48 * 4, 9) } }));
		const writtenEnd = await sectionEnd(written);
		const view = new DataView(written.buffer);
		const colorModeData = view.getUint32(26);
		const at = 30 + colorModeData + 4 + view.getUint32(30 + colorModeData);
		const flat = new Uint8Array(at + 12 + written.length - writtenEnd);
		flat.set(written.subarray(0, at));
		new DataView(flat.buffer).setUint32(at, 8);
		flat.set(written.subarray(writtenEnd), at + 12);
		assert.equal(decodeLayeredPreview('psd', flat.slice().buffer, { layersOnly: true }).document.root.length, 0);
		assert.equal(await sectionEnd(flat), at + 12);
		assert.throws(() => sectionOnly('psd', flat, at + 12), { message: PSD_LAYER_SECTION_INCOMPLETE }, 'a document without layers must need the whole file');
	}

	console.log(`PSD layer rows: identical to ag-psd for ${decodedInRust.join(', ')}; an empty row falls back to ag-psd; `
		+ `section-only reads identical for ${sectionChecked.join(', ')}; layers decoded ahead for ${prefetchedUsed.join(', ')}`
		+ (sectionDeferred.length ? `, whole file needed for ${sectionDeferred.join(', ')}` : ''));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
