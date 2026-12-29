/**
 * JPEG XR in every pixel layout the format has (formats/jpegxr.rs and the
 * vendored crates/jpegxr). The files in test-samples/jpegxr come from
 * Microsoft's jxrlib (scripts/jpegxr-samples/generate.py); their samples follow
 * from the position, so the expected values are computed here.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const samples = path.join(root, 'test-samples');
const W = 13, H = 20;

const value = (x, y, k) => ((x * (3 + 2 * k) + y * (5 + k) + 17 * k * k + 11) * 97) % 1009;
const u8 = (x, y, k) => value(x, y, k) >> 2;
const u16 = (x, y, k) => value(x, y, k) * 65;
const real = (x, y, k) => value(x, y, k) / 256 - 1;
const fixed = (x, y, k) => ((value(x, y, k) >> 3) - 63) / 32;
const word = (x, y) => x * 7919 + y * 4099;
const spread = (bits, max) => Math.round(bits * 255 / max);
/** CMYK is shown as red, green and blue; what follows the inks stays. */
const paper = (ink, max) => (x, y, k) => k < 3 ? Math.round((max - ink(x, y, k)) * (max - ink(x, y, 3)) / max) : ink(x, y, k + 1);

const FILES = [
	// name, channels, numeric type, type maximum, expected sample, metadata
	['bgr24', 3, 'uint8', 255, u8],
	['bgrx32', 3, 'uint8', 255, u8],
	['rgbx32', 3, 'uint8', 255, u8],
	['bgra32-planar', 4, 'uint8', 255, u8],
	['bgra32-interleaved', 4, 'uint8', 255, u8],
	['rgba64-interleaved', 4, 'uint16', 65535, u16],
	['pbgra32', 4, 'uint8', 255, u8, { premultipliedAlpha: true }],
	['rgbx64-half', 3, 'float16', 1, real],
	['rgba64-half-interleaved', 4, 'float16', 1, real],
	['rgbx128-float', 3, 'float32', 1, real],
	['gray16-fixed', 1, 'fixed16', 1, fixed],
	['rgb48-fixed', 3, 'fixed16', 1, fixed],
	['rgbx64-fixed', 3, 'fixed16', 1, fixed],
	['rgba128-fixed', 4, 'fixed32', 1, fixed],
	['cmyk32', 3, 'uint8', 255, paper(u8, 255)],
	['cmyk64', 3, 'uint16', 65535, paper(u16, 65535)],
	['cmyka40', 4, 'uint8', 255, paper(u8, 255)],
	['channels4', 4, 'uint8', 255, u8, { extraSamplesAreAlpha: false }],
	['channels5', 5, 'uint16', 65535, u16, { extraSamplesAreAlpha: false }],
	['rgb555', 3, 'uint8', 255, (x, y, k) => spread(word(x, y) >> (10 - 5 * k) & 31, 31)],
	['rgb565', 3, 'uint8', 255, (x, y, k) => k === 1 ? spread(word(x, y) >> 5 & 63, 63) : spread(word(x, y) >> (k ? 0 : 11) & 31, 31)],
	['rgb101010', 3, 'uint16', 1023, (x, y, k) => (word(x, y) * 9973) % 2 ** 30 >> (20 - 10 * k) & 1023],
	['rgbe', 3, 'float32', 1, (x, y, k) => (u8(x, y, k) | 128) * 2 ** (120 + (u8(x, y, 0) >> 4) - 136)],
	['black-white', 1, 'uint8', 1, (x, y) => Number((x * 3 + y * 5) % 7 < 3)],
	['frequency-order', 3, 'uint16', 65535, u16],
];

/** A TIFF with one strip that holds `block`. */
function tiffAround(block, width, height, bits, channels, sampleFormat) {
	const tags = [[256, 4, width], [257, 4, height], [258, 3, bits], [259, 3, 34934], [262, 3, channels === 3 ? 2 : 1], [273, 4, 0], [277, 3, channels], [278, 4, height], [279, 4, block.length], [339, 3, sampleFormat]];
	const head = 8 + 2 + tags.length * 12 + 4;
	const bytes = Buffer.alloc(head + 12 + block.length);
	bytes.write('II*\0', 0, 'latin1');
	bytes.writeUInt32LE(8, 4);
	bytes.writeUInt16LE(tags.length, 8);
	tags.forEach(([tag, type, content], index) => {
		const at = 10 + index * 12;
		bytes.writeUInt16LE(tag, at);
		bytes.writeUInt16LE(type, at + 2);
		const perChannel = (tag === 258 || tag === 339) && channels > 2;
		bytes.writeUInt32LE(perChannel ? channels : 1, at + 4);
		if (tag === 273) { bytes.writeUInt32LE(head + 12, at + 8); }
		else if (perChannel) {
			const list = head + (tag === 258 ? 0 : 6);
			bytes.writeUInt32LE(list, at + 8);
			for (let k = 0; k < channels; k++) { bytes.writeUInt16LE(content, list + 2 * k); }
		}
		else if (type === 3) { bytes.writeUInt16LE(content, at + 8); }
		else { bytes.writeUInt32LE(content, at + 8); }
	});
	block.copy(bytes, head + 12);
	return new Uint8Array(bytes);
}

async function main() {
	const wasm = await import(path.join(root, 'media', 'wasm', 'codec-wasm.js'));
	await wasm.default({ module_or_path: fs.readFileSync(path.join(root, 'media', 'wasm', 'codec-wasm.wasm')) });
	const read = name => fs.readFileSync(path.join(samples, name));
	const decode = bytes => {
		const result = wasm.decode_jpegxr_fast(new Uint8Array(bytes));
		return { width: result.width, height: result.height, channels: result.channels, type: result.source_numeric_type, max: result.type_max, metadata: JSON.parse(result.metadata_json || '{}'), data: result.take_data_as_f32() };
	};

	for (const [name, channels, type, max, expected, metadata = {}] of FILES) {
		const image = decode(read(`jpegxr/${name}.jxr`));
		assert.deepEqual([image.width, image.height, image.channels, image.type, image.max], [W, H, channels, type, max], name);
		for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let k = 0; k < channels; k++) {
			assert.equal(image.data[(y * W + x) * channels + k], Math.fround(expected(x, y, k)), `${name} at ${x},${y},${k}`);
		}
		for (const key of ['premultipliedAlpha', 'extraSamplesAreAlpha', 'notice']) {
			assert.equal(image.metadata[key], metadata[key], `${name}: ${key}`);
		}
	}
	assert.equal(fs.readdirSync(path.join(samples, 'jpegxr')).length, FILES.length, 'every sample has its expectation');

	const screenshot = decode(read('standalone_hdr_screenshot.jxr'));
	assert.equal(screenshot.metadata.hdrWhite, 2.5, 'the desktop is white, not the lamp');
	assert.equal(Math.max(...screenshot.data), 12.5);

	// A file that ends early shows the rows it holds and says so. The decoder
	// used to go on with whatever was in its buffer.
	const whole = read('standalone_rgb8.jxr');
	const full = decode(whole);
	const row = full.width * full.channels;
	let partial = 0;
	for (let percent = 5; percent < 100; percent += 5) {
		let cut;
		try { cut = decode(whole.subarray(0, Math.floor(whole.length * percent / 100))); }
		catch (error) { assert.match(String(error), /JPEG XR/); continue; }
		const rows = Number(/ends early: (\d+) of 48 rows/.exec(cut.metadata.notice)?.[1]);
		assert.ok(rows > 0 && rows < 48, `cut to ${percent}%: ${cut.metadata.notice}`);
		assert.deepEqual(cut.data.subarray(0, rows * row), full.data.subarray(0, rows * row), `cut to ${percent}%`);
		assert.ok(cut.data.subarray(rows * row).every(sample => sample === 0), `cut to ${percent}%: no invented samples`);
		partial++;
	}
	assert.ok(partial > 3, 'some cuts keep rows');

	// The last packet of these files ends part way through a byte. Ignoring
	// those bits accepted an incomplete row and changed the last pixels.
	for (const name of ['f32', 'gray8', 'rgb8', 'hdr_screenshot']) {
		const bytes = read(`standalone_${name}.jxr`);
		const intact = decode(bytes);
		const cut = decode(bytes.subarray(0, -1));
		const match = /ends early: (\d+) of (\d+) rows/.exec(cut.metadata.notice);
		assert.ok(match, `${name}: missing final byte`);
		const rows = Number(match[1]);
		assert.equal(Number(match[2]), intact.height);
		assert.ok(rows > 0 && rows < intact.height, name);
		const end = rows * intact.width * intact.channels;
		assert.deepEqual(cut.data.subarray(0, end), intact.data.subarray(0, end), name);
		assert.ok(cut.data.subarray(end).every(sample => sample === 0), name);
	}

	const planar = read('jpegxr/bgra32-planar.jxr');
	const colours = decode(planar.subarray(0, Math.floor(planar.length * 0.8)));
	assert.equal(colours.metadata.notice, 'The file does not hold its opacity channel');
	assert.deepEqual([...colours.data.subarray(0, 4)], [u8(0, 0, 0), u8(0, 0, 1), u8(0, 0, 2), 255]);

	// A pixel format that does not fit the coded image used to write outside
	// of the buffer: every pair is refused and leaves the module usable.
	const FAMILY = Buffer.from('24c3dd6f034efe4bb1853d77768dc9', 'hex');
	for (const [name, wrong] of [['rgba64-half-interleaved', 0x0b], ['rgba64-half-interleaved', 0x11], ['rgba64-interleaved', 0x0c], ['channels5', 0x0d], ['bgra32-planar', 0x3a], ['frequency-order', 0x08], ['cmyk32', 0x15]]) {
		const bytes = Buffer.from(read(`jpegxr/${name}.jxr`));
		bytes[bytes.indexOf(FAMILY) + 15] = wrong;
		assert.throws(() => decode(bytes), /pixel format does not match/, `${name} as ${wrong.toString(16)}`);
		assert.deepEqual(decode(whole).data, full.data, `decoding after ${name}`);
	}

	// A TIFF strip must be coded in the shape and type the TIFF declares.
	const tiff = (...options) => wasm.decode_tiff_fast(tiffAround(...options));
	assert.deepEqual(Array.from(tiff(whole, 64, 48, 8, 3, 1).take_data_as_u8()), Array.from(full.data));
	assert.throws(() => tiff(whole, 48, 64, 8, 3, 1), /JPEG XR data holds 64x48/);
	assert.throws(() => tiff(read('jpegxr/rgbx64-half.jxr'), W, H, 16, 3, 1), /FloatingPoint/);

	console.log(`JPEG XR: ${FILES.length} pixel layouts exact, ${partial} cut files keep their rows, mismatched files refused`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
