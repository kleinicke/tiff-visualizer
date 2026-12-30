// Compare the banded WASM decoder to both the original samples and the
// whole-image reader. Use odd widths to exercise vector tails. Each image
// crosses both a band boundary and several DEFLATE dictionary windows.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { deflateSync } = require('node:zlib');
const { CHANNELS, chunk } = require('./lib/png-fixture.js');

function predict(filter, a, b, c) {
	if (filter === 0) return 0;
	if (filter === 1) return a;
	if (filter === 2) return b;
	if (filter === 3) return (a + b) >> 1;
	const p = a + b - c;
	const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
	return da <= db && da <= dc ? a : db <= dc ? b : c;
}

function check(wasm, depth, ctype, width) {
	const channels = CHANNELS[ctype];
	const step = channels * depth / 8;
	const line = width * step;
	const height = Math.ceil(1_200_000 / line) + 1;
	const raw = Buffer.alloc(height * line);
	const filtered = Buffer.alloc(height * (line + 1));
	let seed = 41;
	for (let y = 0; y < height; y++) {
		const filter = y % 8 < 4 ? y % 8 : 4;
		filtered[y * (line + 1)] = filter;
		for (let x = 0; x < line; x++) {
			const i = y * line + x;
			const a = x >= step ? raw[i - step] : 0;
			const b = y ? raw[i - line] : 0;
			const c = y && x >= step ? raw[i - line - step] : 0;
			seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
			// Alternate wide repeated spans with unpredictable bytes.
			raw[i] = filter === 4 && x % 257 < 160 ? b : seed >>> 24;
			filtered[i + y + 1] = raw[i] - predict(filter, a, b, c);
		}
	}
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width);
	header.writeUInt32BE(height, 4);
	header[8] = depth;
	header[9] = ctype;
	const encode = body => Buffer.concat([
		Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
		chunk('IDAT', body.subarray(0, 7)), chunk('IDAT', body.subarray(7, 8199)),
		chunk('IDAT', body.subarray(8199)), chunk('IEND', Buffer.alloc(0)),
	]);
	const decode = depth === 16 ? wasm.decode_png16_into : wasm.decode_png8_into;
	const ArrayType = depth === 16 ? Uint16Array : Uint8Array;
	const compare = (png, intact) => {
		let actual;
		const present = decode(png, (w, h, n, type) => {
			assert.deepEqual([w, h, n, type], [width, height, channels, ctype]);
			assert.equal(actual, undefined);
			actual = new ArrayType(w * h * n);
			return actual;
		});
		const whole = wasm.decode_png_samples_fast(png);
		try {
			assert.equal(present, whole.rows_present);
			const values = whole.take_data_as_u16();
			assert.deepEqual(actual, ArrayType.from(values));
		} finally {
			whole.free();
		}
		if (intact) {
			assert.equal(present, height);
			for (let i = 0; i < actual.length; i++) {
				assert.equal(actual[i], depth === 16 ? raw.readUInt16BE(2 * i) : raw[i]);
			}
		}
		return present;
	};
	const png = encode(deflateSync(filtered));
	compare(png, true);
	assert.throws(() => decode(png, () => new ArrayType(3)));
	// A damaged IDAT checksum is retried by the original reader.
	const crc = Buffer.from(png);
	crc[33 + 12 + 7 + 12 + 8192 - 1] ^= 16;
	compare(crc, true);
	// A partial final band keeps its complete rows and zeroes the rest.
	const cut = compare(png.subarray(0, Math.floor(png.length * 0.96)), false);
	assert.ok(cut > 0 && cut < height);
	// A bad sample near the Adler checksum can invalidate rows the
	// inflater has produced but has yet to release from its dictionary.
	const corrupt = deflateSync(filtered, { level: 0 });
	corrupt[corrupt.length - 8] ^= 64;
	const recovered = compare(encode(corrupt), false);
	assert.ok(recovered > 0 && recovered < height);
}

(async () => {
	const wasm = await import('../media/wasm/tiff-wasm.js');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	for (const [depth, ctype, width] of [[8, 2, 513], [8, 6, 197], [16, 4, 501], [16, 2, 1331], [16, 6, 993]]) {
		check(wasm, depth, ctype, width);
	}
	console.log('PNG bands matched original samples and whole-image recovery.');
})().catch(error => {
	console.error(error);
	process.exitCode = 1;
});
