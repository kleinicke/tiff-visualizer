'use strict';
/**
 * Regression matrix for the TIFF sample-layout paths.
 *
 * Every case here is a bug that shipped or nearly shipped, reduced to the
 * smallest file that reproduces it. The fixtures are built in memory because
 * the point is combinatorial coverage of layout (strip/tile, contiguous/
 * planar), depth (4/8/24-bit), sign, byte order and photometric — committing a
 * blob per cell would add ~20 opaque files for bytes fully described here.
 *
 * Each sample encodes its own coordinate, so a mis-addressed read fails loudly
 * rather than merely looking plausible.
 *
 * Run with: node test/tiff-bitdepth-matrix-test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const wasmJs = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.js');
const wasmBin = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.wasm');

// --------------------------------------------------------------- TIFF writer

const T = { BYTE: 1, ASCII: 2, SHORT: 3, LONG: 4 };

/**
 * Build a single-IFD TIFF. `big` selects MM byte order, which is what exposed
 * the endianness bug: reading multi-byte samples MSB-first is only correct for
 * big-endian files.
 */
function buildTiff({ big = false, width, height, tags, strips }) {
	const bo = big ? 'BE' : 'LE';
	const w16 = (b, o, v) => big ? b.writeUInt16BE(v, o) : b.writeUInt16LE(v, o);
	const w32 = (b, o, v) => big ? b.writeUInt32BE(v, o) : b.writeUInt32LE(v, o);

	const entries = [...tags].sort((a, b) => a.tag - b.tag);
	const header = 8;
	const ifdSize = 2 + entries.length * 12 + 4;
	// Values longer than 4 bytes live after the IFD.
	let extra = 0;
	for (const e of entries) {
		const size = e.values.length * (e.type === T.SHORT ? 2 : e.type === T.LONG ? 4 : 1);
		if (size > 4) { e.outOfLine = extra; extra += size + (size % 2); }
	}
	const dataStart = header + ifdSize + extra;
	const stripOffsets = [];
	let at = dataStart;
	for (const s of strips) { stripOffsets.push(at); at += s.length; }

	const buf = Buffer.alloc(at);
	buf.write(big ? 'MM' : 'II', 0, 'ascii');
	w16(buf, 2, 42);
	w32(buf, 4, header);
	w16(buf, header, entries.length);

	// Patch in the offsets now that they are known.
	for (const e of entries) {
		if (e.tag === 273 || e.tag === 324) { e.values = stripOffsets; }
	}

	let p = header + 2;
	for (const e of entries) {
		w16(buf, p, e.tag);
		w16(buf, p + 2, e.type);
		w32(buf, p + 4, e.values.length);
		const unit = e.type === T.SHORT ? 2 : e.type === T.LONG ? 4 : 1;
		const size = e.values.length * unit;
		const writeAt = (base) => e.values.forEach((v, i) => {
			if (unit === 2) { w16(buf, base + i * 2, v); }
			else if (unit === 4) { w32(buf, base + i * 4, v); }
			else { buf.writeUInt8(v, base + i); }
		});
		if (size <= 4) {
			// Short values are left-justified in the value field.
			writeAt(p + 8);
		} else {
			const off = header + ifdSize + e.outOfLine;
			w32(buf, p + 8, off);
			writeAt(off);
		}
		p += 12;
	}
	w32(buf, p, 0);
	strips.forEach((s, i) => s.copy(buf, stripOffsets[i]));
	return { bytes: new Uint8Array(buf), bo };
}

const tag = (tag, type, values) => ({ tag, type, values: [].concat(values) });

/**
 * Pack one row of samples the way a TIFF writer would.
 *
 * Whole-byte depths are written in the FILE's byte order; sub-byte and odd
 * depths are a continuous MSB-first bit stream regardless of byte order. Rows
 * are padded to a byte boundary either way.
 */
function packRow(values, bits, big = true) {
	if (bits % 8 === 0) {
		const width = bits / 8;
		const out = Buffer.alloc(values.length * width);
		values.forEach((v, i) => {
			for (let b = 0; b < width; b++) {
				const byte = (v >> (8 * b)) & 0xff;
				out[i * width + (big ? width - 1 - b : b)] = byte;
			}
		});
		return out;
	}
	const out = Buffer.alloc(Math.ceil(values.length * bits / 8));
	let bitPos = 0;
	for (const v of values) {
		for (let b = bits - 1; b >= 0; b--) {
			if ((v >> b) & 1) { out[bitPos >> 3] |= 0x80 >> (bitPos & 7); }
			bitPos++;
		}
	}
	return out;
}

// ------------------------------------------------------------------- helpers

let mod = null;
const decode = bytes => {
	const r = mod.decode_tiff_fast(bytes);
	return { w: r.width, h: r.height, ch: r.channels, bps: r.bits_per_sample, sf: r.sample_format, d: Array.from(r.get_data_as_f32()) };
};
let checks = 0;
const ok = m => { checks++; console.log('  ✅ ' + m); };

const W = 4, H = 3;
const code = (x, y, c = 0) => 100 * c + 10 * y + x;

// --------------------------------------------------------------------- cases

function stripRowsExceedingHeight() {
	// RowsPerStrip larger than the image is legal (one strip covering
	// everything) and the strip then holds only the rows that exist. Demanding
	// RowsPerStrip rows rejected valid planar files outright.
	const planes = [0, 1, 2].map(c => Buffer.from(
		Array.from({ length: H }, (_, y) => Array.from({ length: W }, (_, x) => code(x, y, c))).flat()));
	const { bytes } = buildTiff({
		big: true, width: W, height: H,
		tags: [
			tag(256, T.SHORT, W), tag(257, T.SHORT, H),
			tag(258, T.SHORT, [8, 8, 8]), tag(259, T.SHORT, 1), tag(262, T.SHORT, 2),
			tag(273, T.LONG, [0, 0, 0]), tag(277, T.SHORT, 3),
			tag(278, T.SHORT, 999), // deliberately far larger than H
			tag(279, T.LONG, planes.map(p => p.length)), tag(284, T.SHORT, 2),
		],
		strips: planes,
	});
	const r = decode(bytes);
	assert.deepStrictEqual([r.w, r.h, r.ch], [W, H, 3]);
	assert.strictEqual(r.d[0], code(0, 0, 0));
	assert.strictEqual(r.d[1], code(0, 0, 1), 'planes interleave into channels');
	assert.strictEqual(r.d[(1 * W + 2) * 3], code(2, 1, 0), 'row/col addressing');
	ok('planar strips with RowsPerStrip > height decode (strips are not padded)');
}

function separatePlanes() {
	// Two bands per component, with a short last band and an unwritten
	// green strip. Distinct byte patterns expose lane and endian mistakes.
	for (const bits of [8, 16, 32, 64]) for (const big of [false, true]) {
		const float = bits >= 32;
		const value = (x, y, c) => {
			if (c === 1 && y === 2) return 0;
			const v = code(x, y, c);
			return float ? v - 50.25 : bits === 16 ? v * 251 + 257 : v;
		};
		const strips = [];
		for (let c = 0; c < 3; c++) {
			for (let first = 0; first < H; first += 2) {
				const rows = Math.min(2, H - first);
				const buf = Buffer.alloc(rows * W * (bits / 8));
				for (let i = 0; i < rows * W; i++) {
					const v = value(i % W, first + Math.floor(i / W), c);
					const type = float ? (bits === 32 ? 'Float' : 'Double') : 'UInt16';
					if (bits === 8) buf[i] = v;
					else buf['write' + type + (big ? 'BE' : 'LE')](v, i * (bits / 8));
				}
				strips.push(c === 1 && first === 2 ? Buffer.alloc(0) : buf);
			}
		}
		const { bytes } = buildTiff({
			big, width: W, height: H, strips,
			tags: [
				tag(256, T.SHORT, W), tag(257, T.SHORT, H),
				tag(258, T.SHORT, [bits, bits, bits]), tag(259, T.SHORT, 1), tag(262, T.SHORT, 2),
				tag(273, T.LONG, strips.map(() => 0)), tag(277, T.SHORT, 3), tag(278, T.LONG, 2),
				tag(279, T.LONG, strips.map(b => b.length)), tag(284, T.SHORT, 2),
				tag(339, T.SHORT, Array(3).fill(float ? 3 : 1)),
			],
		});
		const r = decode(bytes);
		assert.deepStrictEqual([r.w, r.h, r.ch, r.bps, r.sf], [W, H, 3, bits, float ? 3 : 1]);
		assert.deepStrictEqual(r.d, Array.from({ length: W * H * 3 }, (_, i) =>
			value(Math.floor(i / 3) % W, Math.floor(i / (3 * W)), i % 3)));
	}
	ok('separate RGB strips preserve sample widths, byte order, partial bands and empty planes');
}

function planarPackBitsTiles() {
	// Two columns and two tile rows with padding on both edges.
	const width = 19, height = 17, side = 16;
	const strips = [];
	const sample = (x, y, c) => (x + 23 * y + c * 71) & 255;
	for (let c = 0; c < 3; c++) {
		for (let tile = 0; tile < 4; tile++) {
			const bytes = [];
			for (let row = 0; row < side; row++) {
				bytes.push(side - 1);
				for (let col = 0; col < side; col++) {
					bytes.push(sample(tile % 2 * side + col, Math.floor(tile / 2) * side + row, c));
				}
			}
			strips.push(Buffer.from(bytes));
		}
	}
	const { bytes } = buildTiff({ width, height, strips, tags: [
		tag(256, T.SHORT, width), tag(257, T.SHORT, height), tag(258, T.SHORT, [8, 8, 8]),
		tag(259, T.SHORT, 32773), tag(262, T.SHORT, 2), tag(277, T.SHORT, 3),
		tag(284, T.SHORT, 2), tag(322, T.LONG, side), tag(323, T.LONG, side),
		tag(324, T.LONG, strips.map(() => 0)), tag(325, T.LONG, strips.map(b => b.length)),
	] });
	const expected = Array.from({ length: width * height * 3 }, (_, i) =>
		sample(Math.floor(i / 3) % width, Math.floor(i / (width * 3)), i % 3));
	assert.deepStrictEqual(decode(bytes).d, expected);
	const plan = mod.tiff_float_strip_plan(bytes);
	try {
		assert.deepStrictEqual([plan.strip_count, plan.blocks_per_unit, plan.blocks_across], [2, 6, 2]);
		const offsets = plan.offsets, counts = plan.counts;
		const packed = Buffer.concat(Array.from(offsets, (offset, i) => bytes.subarray(offset, offset + counts[i])));
		const range = sizes => mod.decode_tiff_strip_range_raw_stats(packed, sizes, 0,
			width, height, 3, 8, 32773, side, 1, 1, true, 2, 1, side, side, 2, 0, 2, 0);
		const decoded = range(new Uint32Array(counts));
		try { assert.deepStrictEqual(Array.from(decoded.take_data()), expected); }
		finally { decoded.free(); }
		assert.throws(() => range(new Uint32Array(counts.slice(0, -1))), /incomplete band/);
	} finally { plan.free(); }
	ok('separate PackBits tiles assemble all channels and crop both padded edges');
}

function oddDepth(bits, big) {
	const rows = Array.from({ length: H }, (_, y) =>
		packRow(Array.from({ length: W }, (_, x) => code(x, y) % (1 << Math.min(bits, 20))), bits, big));
	const { bytes } = buildTiff({
		big, width: W, height: H,
		tags: [
			tag(256, T.SHORT, W), tag(257, T.SHORT, H),
			tag(258, T.SHORT, bits), tag(259, T.SHORT, 1), tag(262, T.SHORT, 1),
			tag(273, T.LONG, rows.map(() => 0)), tag(277, T.SHORT, 1),
			tag(278, T.SHORT, 1), tag(279, T.LONG, rows.map(r => r.length)),
		],
		strips: rows,
	});
	const r = decode(bytes);
	assert.strictEqual(r.d.length, W * H, `${bits}-bit: every pixel must be present`);
	for (let y = 0; y < H; y++) {
		for (let x = 0; x < W; x++) {
			assert.strictEqual(r.d[y * W + x], code(x, y) % (1 << Math.min(bits, 20)),
				`${bits}-bit ${big ? 'BE' : 'LE'} sample at (${x},${y})`);
		}
	}
	ok(`${String(bits).padStart(2)}-bit ${big ? 'big' : 'little'}-endian grayscale decodes every sample`);
}

function signedSamples() {
	// Signed samples were read back as unsigned, turning every negative into a
	// huge positive value.
	const values = [-128, -1, 0, 127, -64, 64, -2, 2, 5, -5, 100, -100];
	const row = Buffer.alloc(W * H);
	values.forEach((v, i) => row.writeInt8(v, i));
	const { bytes } = buildTiff({
		big: false, width: W, height: H,
		tags: [
			tag(256, T.SHORT, W), tag(257, T.SHORT, H),
			tag(258, T.SHORT, 8), tag(259, T.SHORT, 1), tag(262, T.SHORT, 1),
			tag(273, T.LONG, [0]), tag(277, T.SHORT, 1), tag(278, T.SHORT, H),
			tag(279, T.LONG, [row.length]), tag(284, T.SHORT, 2), tag(339, T.SHORT, 2),
		],
		strips: [row],
	});
	const r = decode(bytes);
	assert.strictEqual(r.sf, 2, 'sample format is reported as signed');
	assert.deepStrictEqual(r.d, values, 'negative samples survive the round trip');
	ok('signed 8-bit samples keep their sign');
}

function paletteSubByte() {
	// A 2/4-bit palette packs several indices per byte; expanding the packed
	// BYTES through the ColorMap produced one pixel per byte.
	const bits = 4, colors = 16;
	const rows = Array.from({ length: H }, (_, y) =>
		packRow(Array.from({ length: W }, (_, x) => (y * W + x) % colors), bits));
	const cmap = [];
	for (const ch of [0, 1, 2]) {
		for (let i = 0; i < colors; i++) { cmap.push(((i * 17 + ch * 5) & 0xff) << 8); }
	}
	const { bytes } = buildTiff({
		big: true, width: W, height: H,
		tags: [
			tag(256, T.SHORT, W), tag(257, T.SHORT, H),
			tag(258, T.SHORT, bits), tag(259, T.SHORT, 1), tag(262, T.SHORT, 3),
			tag(273, T.LONG, rows.map(() => 0)), tag(277, T.SHORT, 1),
			tag(278, T.SHORT, 1), tag(279, T.LONG, rows.map(r => r.length)),
			tag(320, T.SHORT, cmap),
		],
		strips: rows,
	});
	const r = decode(bytes);
	assert.deepStrictEqual([r.w, r.h, r.ch], [W, H, 3]);
	assert.strictEqual(r.d.length, W * H * 3, 'one RGB triple per PIXEL, not per byte');
	for (let i = 0; i < W * H; i++) {
		const index = i % colors;
		assert.strictEqual(r.d[i * 3], (index * 17) & 0xff, `palette red at index ${index}`);
		assert.strictEqual(r.d[i * 3 + 1], (index * 17 + 5) & 0xff, `palette green at index ${index}`);
	}
	ok('4-bit palette indices unpack before the ColorMap lookup');
}

function ycbcrSubsampled() {
	// 4:2:2 groups samples into units of 2 luma + 1 Cb + 1 Cr; the tiff crate
	// rejects any subsampling, and the layout is not a plain raster.
	const unitsAcross = W / 2;
	const body = [];
	for (let y = 0; y < H; y++) {
		for (let u = 0; u < unitsAcross; u++) { body.push(60, 200, 128, 128); }
	}
	const strip = Buffer.from(body);
	const { bytes } = buildTiff({
		big: true, width: W, height: H,
		tags: [
			tag(256, T.SHORT, W), tag(257, T.SHORT, H),
			tag(258, T.SHORT, [8, 8, 8]), tag(259, T.SHORT, 1), tag(262, T.SHORT, 6),
			tag(273, T.LONG, [0]), tag(277, T.SHORT, 3), tag(278, T.SHORT, H),
			tag(279, T.LONG, [strip.length]), tag(530, T.SHORT, [2, 1]),
		],
		strips: [strip],
	});
	const r = decode(bytes);
	assert.deepStrictEqual([r.w, r.h, r.ch], [W, H, 3]);
	assert.strictEqual(r.d.length, W * H * 3);
	// Neutral chroma means the RGB triple equals the luma of that pixel, and
	// the two luma values alternate across each unit.
	for (let i = 0; i < W * H; i++) {
		const expected = (i % 2 === 0) ? 60 : 200;
		for (let c = 0; c < 3; c++) {
			assert.ok(Math.abs(r.d[i * 3 + c] - expected) <= 1,
				`pixel ${i} channel ${c}: ${r.d[i * 3 + c]} vs ${expected}`);
		}
	}
	ok('4:2:2 subsampled YCbCr expands luma per pixel with shared chroma');
}

/**
 * SGI Log HDR files (photometric 32844/32845). Verified against the real
 * corpus when present: the crate refuses the photometric in `Decoder::new`, so
 * both page counting and decoding have to route around it, and the luminance
 * has to come out physical rather than as an exponent blow-up.
 */
function sgiLogCorpus() {
	const dir = '/Users/florian/Projects/cursor/test_data/testfiles/scientific/openmicroscopy-tiff/libtiff';
	if (!fs.existsSync(path.join(dir, 'off_l16.tif'))) {
		console.log('  ⏭  SGI Log corpus not present, skipped');
		return;
	}
	const read = name => new Uint8Array(fs.readFileSync(path.join(dir, name)));
	const l16 = read('off_l16.tif');
	// Page counting must not fail on a photometric the crate rejects.
	assert.strictEqual(mod.tiff_page_count(l16), 1, 'page count works for SGI Log');
	const a = decode(l16);
	assert.deepStrictEqual([a.w, a.h, a.ch], [333, 225, 1]);
	assert.strictEqual(a.sf, 3, 'log luminance is delivered as float');
	const max = Math.max(...a.d), min = Math.min(...a.d);
	// A wrong byte-plane assembly produces exponents in the thousands; real
	// luminance for this scene is single/double digits.
	assert.ok(min > 0 && max > 1 && max < 1e3, `luminance range [${min}, ${max}] must be physical`);

	// The same scene stored as full LogLuv must agree on luminance.
	const luv = decode(read('off_luv32.tif'));
	assert.deepStrictEqual([luv.w, luv.h, luv.ch], [333, 225, 3]);
	let luvMax = 0;
	for (let i = 0; i < luv.d.length; i += 3) {
		luvMax = Math.max(luvMax, (luv.d[i] + luv.d[i + 1] + luv.d[i + 2]) / 3);
	}
	assert.ok(Math.abs(luvMax - max) / max < 0.25,
		`LogL max ${max} and LogLuv max ${luvMax} describe the same scene`);
	ok('SGI Log16 and LogLuv32 decode to consistent physical luminance');
}

/**
 * Samples beyond the colour ones that ExtraSamples calls unspecified: a
 * near-infrared band, a saved Photoshop channel, a spot ink. They must all come
 * back, and the colour samples must not be disturbed by them.
 */
function unspecifiedExtraSamples() {
	const width = 37, height = 29, side = 16;
	const sample = (x, y, c, bits) => ((x * 5 + y * 3 + c * 41 + (x * y) % 7) * (bits === 16 ? 257 : 1)) % (2 ** bits);
	const encoders = { 1: b => b, 8: b => zlib.deflateSync(b), 32773: b => {
		const parts = [];
		for (let at = 0; at < b.length; at += 128) {
			const run = b.subarray(at, at + 128);
			parts.push(Buffer.from([run.length - 1]), run);
		}
		return Buffer.concat(parts);
	} };
	const layouts = [
		{ photometric: 2, colours: 3, extra: [0] }, { photometric: 2, colours: 3, extra: [0, 0] },
		{ photometric: 2, colours: 3, extra: [2, 0] }, { photometric: 1, colours: 1, extra: [0] },
		{ photometric: 5, colours: 4, extra: [0] }, { photometric: 5, colours: 4, extra: [0, 0] },
	];
	for (const { photometric, colours, extra } of layouts) for (const bits of [8, 16]) for (const big of [false, true])
	for (const compression of [1, 8, 32773]) for (const predictor of compression === 8 ? [1, 2] : [1]) for (const tiled of [false, true]) {
		const channels = colours + extra.length;
		const blockWidth = tiled ? side : width, blockRows = tiled ? side : 5;
		const strips = [];
		for (let top = 0; top < height; top += blockRows) for (let left = 0; left < width; left += blockWidth) {
			const rows = [];
			for (let y = top; y < top + blockRows && (tiled || y < height); y++) {
				const row = [];
				for (let x = left; x < left + blockWidth; x++) for (let c = 0; c < channels; c++) { row.push(sample(x, y, c, bits)); }
				if (predictor === 2) {
					for (let i = row.length - 1; i >= channels; i--) { row[i] = (row[i] - row[i - channels] + 2 ** bits) % 2 ** bits; }
				}
				rows.push(packRow(row, bits, big));
			}
			strips.push(encoders[compression](Buffer.concat(rows)));
		}
		const sizes = strips.map(s => s.length), zeros = strips.map(() => 0);
		const { bytes } = buildTiff({ big, width, height, strips, tags: [
			tag(256, T.SHORT, width), tag(257, T.SHORT, height), tag(258, T.SHORT, Array(channels).fill(bits)),
			tag(259, T.SHORT, compression), tag(262, T.SHORT, photometric), tag(277, T.SHORT, channels),
			tag(284, T.SHORT, 1), tag(317, T.SHORT, predictor), tag(338, T.SHORT, extra),
			...(tiled
				? [tag(322, T.SHORT, side), tag(323, T.SHORT, side), tag(324, T.LONG, zeros), tag(325, T.LONG, sizes)]
				: [tag(273, T.LONG, zeros), tag(278, T.SHORT, blockRows), tag(279, T.LONG, sizes)]),
		] });
		const r = decode(bytes);
		const max = 2 ** bits - 1;
		const expected = [];
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
			const px = Array.from({ length: channels }, (_, c) => sample(x, y, c, bits));
			if (photometric === 5) {
				expected.push(...px.slice(0, 3).map(ink => Math.round((max - ink) * (max - px[3]) / max)), ...px.slice(4));
			} else { expected.push(...px); }
		}
		const label = `photometric ${photometric}, extra ${extra}, ${bits}-bit, big=${big}, compression ${compression}, predictor ${predictor}, tiled=${tiled}`;
		assert.strictEqual(r.ch, photometric === 5 ? channels - 1 : channels, label);
		assert.deepStrictEqual(r.d, expected, label);
	}
	ok('unspecified extra samples survive with the colour samples intact (RGB, gray and CMYK)');
}

async function main() {
	if (!fs.existsSync(wasmBin)) {
		console.log('⚠️  media/wasm/tiff-wasm.wasm not found — run `npm run build:wasm` first. Skipping.');
		return;
	}
	mod = await import(wasmJs.replace(/\\/g, '/'));
	await mod.default({ module_or_path: fs.readFileSync(wasmBin) });

	console.log('🧪 TIFF sample-layout matrix\n');
	stripRowsExceedingHeight();
	separatePlanes();
	planarPackBitsTiles();
	for (const bits of [4, 8, 16, 24]) { oddDepth(bits, true); }
	for (const bits of [16, 24]) { oddDepth(bits, false); }
	signedSamples();
	paletteSubByte();
	ycbcrSubsampled();
	sgiLogCorpus();
	unspecifiedExtraSamples();
	console.log('\n' + '─'.repeat(60));
	console.log(`🎉 All ${checks} TIFF layout checks passed.\n`);
}

main().catch(err => { console.error('❌ TIFF layout matrix failed:'); console.error(err); process.exit(1); });
