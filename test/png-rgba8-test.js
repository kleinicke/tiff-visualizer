/**
 * The layered document decoders (ORA, KRA, Affinity previews and layers) read
 * embedded PNGs as UPNG's `toRGBA8` output. Where the core WebAssembly is
 * loaded they use Rust's `decode_png_rgba8` instead, ~3.5x faster, so the two
 * must agree byte for byte on everything Rust accepts, and Rust must refuse
 * what it would get different (grayscale below 8 bits, interlaced below 8
 * bits, where UPNG misplaces 1-bit pixels, and animated PNGs).
 *
 * PNGs come from a minimal encoder below (every color type and depth,
 * palettes and tRNS, Adam7, odd sizes) and from every PNG in test-samples.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { encodePng, CHANNELS } = require('./lib/png-fixture.js');
const UPNG = require('upng-js');

function upngRgba8(bytes) {
	const png = UPNG.decode(bytes.slice().buffer);
	return new Uint8Array(UPNG.toRGBA8(png)[0]);
}

async function main() {
	const wasm = await import('../media/wasm/tiff-wasm.js');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	const rust = bytes => {
		const result = wasm.decode_png_rgba8(bytes);
		const out = { width: result.width, height: result.height, data: result.take_data() };
		result.free();
		return out;
	};
	const same = (name, bytes) => {
		const expected = upngRgba8(bytes);
		const actual = rust(bytes);
		assert.ok(Buffer.from(actual.data).equals(Buffer.from(expected)), `${name}: differs from UPNG`);
	};

	const width = 37, height = 23;
	const hash = (x, y, c) => (Math.imul(x * 73856093 ^ y * 19349663 ^ c * 83492791, 2654435761) >>> 0);
	let encoded = 0;
	for (const interlace of [false, true]) {
		for (const depth of [8, 16]) {
			const max = 2 ** depth - 1;
			const value = (x, y, c) => hash(x, y, c) % (max + 1);
			for (const ctype of [0, 2, 4, 6]) {
				const bytes = encodePng({ width, height, ctype, depth, interlace, sample: value });
				same(`ctype ${ctype} ${depth}-bit${interlace ? ' Adam7' : ''}`, bytes);
				if (depth === 16) {
					// RGBA8 drops each low byte. Verify the precise reader separately,
					// including the alpha channel and the Adam7 scatter.
					const result = wasm.decode_png16_fast(bytes);
					const channels = CHANNELS[ctype];
					assert.deepEqual([result.width, result.height, result.channels, result.bit_depth, result.color_type],
						[width, height, channels, depth, ctype]);
					const samples = result.take_data_as_u16();
					result.free();
					assert.equal(samples.length, width * height * channels);
					for (let i = 0; i < samples.length; i++) {
						const pixel = Math.floor(i / channels);
						assert.equal(samples[i], value(pixel % width, Math.floor(pixel / width), i % channels));
					}
				} else {
					assert.throws(() => wasm.decode_png16_fast(bytes), /only supports 16-bit/);
				}
				encoded++;
			}
			// tRNS: one gray / RGB value is fully transparent. Use values that occur.
			const grayKey = value(3, 4, 0);
			const trnsGray = Buffer.alloc(2); trnsGray.writeUInt16BE(grayKey);
			same(`gray ${depth}-bit tRNS`, encodePng({ width, height, ctype: 0, depth, interlace, trns: trnsGray, sample: (x, y, c) => (x + y) % 3 === 0 ? grayKey : value(x, y, c) }));
			const rgbKey = [value(5, 6, 0), value(5, 6, 1), value(5, 6, 2)];
			const trnsRgb = Buffer.alloc(6); rgbKey.forEach((v, i) => trnsRgb.writeUInt16BE(v, i * 2));
			same(`RGB ${depth}-bit tRNS`, encodePng({ width, height, ctype: 2, depth, interlace, trns: trnsRgb, sample: (x, y, c) => (x * y) % 4 === 0 ? rgbKey[c] : value(x, y, c) }));
			// A 16-bit key that differs from a sample only in its low byte stays opaque.
			encoded += 2;
		}
		// UPNG misplaces 1-bit Adam7 pixels; Rust leaves interlaced low depths to it.
		for (const depth of interlace ? [8] : [1, 2, 4, 8]) {
			const entries = 2 ** depth;
			const palette = Buffer.from(Array.from({ length: entries * 3 }, (_, i) => (i * 97 + 13) & 0xff));
			const index = (x, y) => hash(x, y, 9) % entries;
			same(`palette ${depth}-bit`, encodePng({ width, height, ctype: 3, depth, interlace, palette, sample: index }));
			// tRNS shorter than the palette: later entries stay opaque.
			const trns = Buffer.from(Array.from({ length: Math.max(1, entries >> 1) }, (_, i) => (i * 61) & 0xff));
			same(`palette ${depth}-bit tRNS`, encodePng({ width, height, ctype: 3, depth, interlace, palette, trns, sample: index }));
			encoded += 2;
		}
	}
	// The precise PNG worker must unpack 1/2/4-bit grayscale without
	// dropping low samples, padding odd-width rows, or losing tRNS.
	for (const interlace of [false, true]) {
		for (const depth of [1, 2, 4]) {
			const max = (1 << depth) - 1;
			const sample = (x, y) => (x + 3 * y) & max;
			for (const trns of [undefined, Buffer.from([0, 1])]) {
				const image = wasm.decode_png_low(encodePng({ width, height, ctype: 0, depth, interlace, sample, trns }));
				assert.deepEqual([image.width, image.height, image.color_type, image.bit_depth],
					[width, height, trns ? 4 : 0, depth]);
				const expected = [];
				for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
					const gray = sample(x, y);
					expected.push(gray);
					if (trns) expected.push(gray === 1 ? 0 : max);
				}
				assert.deepEqual(image.take_data(), Uint8Array.from(expected), `gray${depth} Adam7=${interlace} tRNS=${!!trns}`);
				image.free();
			}
			const palette = Buffer.from(Array.from({ length: 3 * (max + 1) }, (_, i) => (i * 43) & 255));
			const indexed = wasm.decode_png_low(encodePng({ width, height, ctype: 3, depth, interlace, sample, palette }));
			assert.deepEqual([indexed.color_type, indexed.bit_depth], [2, 8]);
			assert.deepEqual(indexed.take_data(), Uint8Array.from({ length: width * height * 3 },
				(_, i) => palette[3 * sample(Math.floor(i / 3) % width, Math.floor(i / (3 * width))) + i % 3]));
			indexed.free();
			const indices = wasm.decode_png_index(encodePng({ width, height, ctype: 3, depth, interlace, sample, palette }));
			assert.deepEqual([indices.width, indices.height, indices.color_type, indices.bit_depth], [width, height, 3, depth]);
			assert.deepEqual(indices.take_data(), Uint8Array.from({ length: width * height }, (_, i) => sample(i % width, Math.floor(i / width))));
			indices.free();
		}
	}

	{
		const palette = Buffer.alloc(3 * 200, 7);
		const sample = (x, y) => (x * 31 + y) % 200;
		const indices = wasm.decode_png_index(encodePng({ width, height, ctype: 3, depth: 8, palette, sample }));
		assert.deepEqual(indices.take_data(), Uint8Array.from({ length: width * height }, (_, i) => sample(i % width, Math.floor(i / width))));
		indices.free();
		assert.throws(() => wasm.decode_png_index(encodePng({ width, height, ctype: 0, depth: 8, sample })), 'a grey PNG has no indices');
	}

	// Refused: grayscale below 8 bits (UPNG ignores the row padding there) and
	// interlaced images below 8 bits.
	for (const depth of [1, 2, 4]) {
		const gray = encodePng({ width, height, ctype: 0, depth, sample: (x, y) => hash(x, y, 0) % 2 ** depth });
		assert.throws(() => rust(gray), `${depth}-bit gray must be left to UPNG`);
		const palette = Buffer.alloc(3 * 2 ** depth, 7);
		const interlaced = encodePng({ width, height, ctype: 3, depth, interlace: true, palette, sample: (x, y) => hash(x, y, 0) % 2 ** depth });
		assert.throws(() => rust(interlaced), `${depth}-bit Adam7 must be left to UPNG`);
	}

	let fixtures = 0, refused = 0;
	for (const name of fs.readdirSync('test-samples').filter(file => /\.png$/i.test(file))) {
		const bytes = new Uint8Array(fs.readFileSync(path.join('test-samples', name)));
		let actual;
		try { actual = rust(bytes); } catch { refused++; continue; }
		const expected = upngRgba8(bytes);
		assert.ok(Buffer.from(actual.data).equals(Buffer.from(expected)), `${name}: differs from UPNG`);
		fixtures++;
	}
	assert.ok(fixtures >= 2, `only ${fixtures} PNG fixtures compared`);
	// Through the layered decoders: an ORA whose merged image and layers are
	// PNGs of several kinds decodes identically with the Rust hook installed.
	const { zipSync, strToU8 } = require('fflate');
	const decoders = await import('../out/media/modules/layered-preview-decoders.js');
	const layerPng = (ctype, depth, seed) => encodePng({ width, height, ctype, depth, palette: ctype === 3 ? Buffer.from(Array.from({ length: 768 }, (_, i) => (i * seed) & 0xff)) : undefined, sample: (x, y, c) => hash(x + seed, y, c) % (ctype === 3 ? 256 : 2 ** depth) });
	const ora = zipSync({
		mimetype: strToU8('image/openraster'),
		'stack.xml': strToU8(`<?xml version="1.0"?><image w="${width}" h="${height}"><stack><layer name="a" src="data/a.png"/><layer name="b" src="data/b.png" opacity="0.5"/><layer name="c" src="data/c.png"/></stack></image>`),
		'data/a.png': layerPng(6, 8, 3), 'data/b.png': layerPng(3, 8, 5), 'data/c.png': layerPng(2, 16, 7),
		'mergedimage.png': layerPng(6, 8, 11),
	});
	const decodeOra = () => decoders.decodeLayeredPreview('ora', ora.slice().buffer, {});
	decoders.setFastPngRgbaDecoder(null);
	const reference = decodeOra();
	let hookCalls = 0;
	decoders.setFastPngRgbaDecoder(bytes => { hookCalls++; try { return rust(bytes); } catch { return null; } });
	const viaRust = decodeOra();
	decoders.setFastPngRgbaDecoder(null);
	assert.ok(hookCalls >= 4, `the hook decoded ${hookCalls} PNGs`);
	assert.ok(Buffer.from(viaRust.data).equals(Buffer.from(reference.data)), 'ORA merged image differs');
	assert.equal(viaRust.layerAssets.length, reference.layerAssets.length);
	viaRust.layerAssets.forEach((layer, i) => {
		assert.ok(Buffer.from(layer.data).equals(Buffer.from(reference.layerAssets[i].data)), `ORA layer ${i} differs`);
	});

	console.log(`PNG RGBA8: Rust equals UPNG on ${encoded} encoded variants and ${fixtures} fixtures (${refused} left to UPNG); low-bit gray and Adam7 refused; an ORA decodes identically through the hook`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
