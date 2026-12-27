/**
 * Decoders whose file is owned by the decode call (transferred to the worker,
 * or read only for this decode on the main thread) write their result into
 * that file's buffer instead of allocating a second raster. The raster then
 * keeps the whole buffer alive, so this must only happen when the result fills
 * most of it: a big-endian float32 FITS reuses its file, while a float64 FITS
 * or an ASCII PGM, whose results are far smaller than their files, get a
 * right-sized copy. Values are identical either way.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');

function fitsFile(width, height, bitpix, values) {
	const cards = [
		'SIMPLE  =                    T', `BITPIX  = ${String(bitpix).padStart(20)}`, 'NAXIS   =                    2',
		`NAXIS1  = ${String(width).padStart(20)}`, `NAXIS2  = ${String(height).padStart(20)}`, 'END',
	];
	const header = Buffer.alloc(2880, ' ');
	cards.forEach((card, i) => header.write(card.padEnd(80), i * 80, 'latin1'));
	const bytes = Math.abs(bitpix) / 8;
	const data = Buffer.alloc(Math.ceil(width * height * bytes / 2880) * 2880);
	values.forEach((value, i) => bitpix === -32 ? data.writeFloatBE(value, i * 4) : data.writeDoubleBE(value, i * 8));
	const file = Buffer.concat([header, data]);
	return file.buffer.slice(file.byteOffset, file.byteOffset + file.length);
}

async function main() {
	const wasm = await import('../media/wasm/tiff-wasm.js');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	const { decodeFitsWithWasm, decodePpmWithWasm } = await import('../out/media/modules/wasm-decoders.js');
	const width = 512, height = 512;
	const values = Array.from({ length: width * height }, (_, i) => (i % 977) * 0.25 - 100);
	// FITS stores rows bottom-up; the decoder's own copying result is the reference.
	const reference = wasm.decode_fits_fast(new Uint8Array(fitsFile(width, height, -32, values)));
	const expected = reference.take_data_as_f32();
	reference.free();
	const same = (a, b, what) => assert.ok(a.length === b.length && a.every((v, i) => Object.is(v, b[i])), what);

	for (const context of ['worker', 'main']) {
		const f32 = fitsFile(width, height, -32, values);
		const reused = decodeFitsWithWasm(wasm.decode_fits_fast, f32, context);
		same(reused.data, expected, 'float32 FITS samples');
		assert.equal(reused.data.buffer, f32, 'a float32 FITS result is written into its own file');
		assert.equal(reused.data.byteOffset, 0);

		const f64 = fitsFile(width, height, -64, values);
		const copied = decodeFitsWithWasm(wasm.decode_fits_fast, f64, context);
		same(copied.data, expected, 'float64 FITS samples');
		assert.notEqual(copied.data.buffer, f64, 'a float64 FITS must not keep its twice-as-large file');
		assert.equal(copied.data.buffer.byteLength, width * height * 4);

		const side = 1024; // the text is about 3.7 MB for a 1 MB result
		const text = Buffer.from(`P2\n${side} ${side}\n255\n${Array.from({ length: side * side }, (_, i) => i % 256).join(' ')}\n`);
		const ascii = text.buffer.slice(text.byteOffset, text.byteOffset + text.length);
		const pgm = decodePpmWithWasm(wasm.decode_ppm_fast, ascii, context);
		same(pgm.data, Uint8Array.from({ length: side * side }, (_, i) => i % 256), 'ASCII PGM samples');
		assert.notEqual(pgm.data.buffer, ascii, 'an ASCII PGM must not keep its larger text file');
		assert.equal(pgm.data.buffer.byteLength, side * side);
	}
	console.log('Decoded buffer reuse: float32 FITS reuses its file, float64 FITS and ASCII PGM get right-sized results');
}

main().catch(error => { console.error(error); process.exit(1); });
