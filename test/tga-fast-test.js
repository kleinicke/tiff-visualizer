/**
 * TGA pixels are expanded to RGBA by `media/modules/tga-fast.ts` for the
 * common uncompressed layouts and by the Rust decoder otherwise. The fast
 * path must equal Rust byte for byte, and the fast raw worker must hand every
 * other layout back untouched: random images of every image type (raw and
 * RLE, colour, grey, palette), depth and origin, plus a real file when the
 * local benchmark corpus has one.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const { once } = require('node:events');
const path = require('node:path');

function random(seed) {
	let state = seed >>> 0 || 1;
	return () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 4294967296; };
}

/** A TGA file; `rle` packets mix runs and literals. */
function makeTga(rand, { imageType, pixelDepth, origin, width, height }) {
	const colorMapped = imageType === 1 || imageType === 9;
	const rle = imageType >= 9;
	const bytes = colorMapped ? 1 : pixelDepth >> 3;
	const palette = colorMapped ? Array.from({ length: 256 * 3 }, () => Math.floor(rand() * 256)) : [];
	const pixels = [];
	for (let p = 0; p < width * height; p++) {
		const pixel = Array.from({ length: bytes }, () => Math.floor(rand() * 256));
		// Repeat pixels often, so RLE has runs.
		pixels.push(p && rand() < 0.4 ? pixels[p - 1] : pixel);
	}
	const body = [];
	if (rle) {
		for (let p = 0; p < pixels.length;) {
			const count = Math.min(128, pixels.length - p, 1 + Math.floor(rand() * 6));
			if (rand() < 0.5) { body.push(0x80 | (count - 1), ...pixels[p]); } else { body.push(count - 1); for (let k = 0; k < count; k++) body.push(...pixels[p + k]); }
			p += count;
		}
	} else {
		for (const pixel of pixels) body.push(...pixel);
	}
	const idLength = Math.floor(rand() * 3);
	const header = [
		idLength, colorMapped ? 1 : 0, imageType,
		0, 0, colorMapped ? 0 : 0, colorMapped ? 1 : 0, colorMapped ? 24 : 0,
		0, 0, 0, 0, width & 255, width >> 8, height & 255, height >> 8,
		colorMapped ? 8 : pixelDepth, origin << 4,
	];
	return new Uint8Array([...header, ...Array(idLength).fill(7), ...palette, ...body]);
}

async function loadWasm() {
	const root = path.resolve(__dirname, '../media/wasm');
	const wasm = await import(path.join(root, 'tiff-wasm.js').replace(/\\/g, '/'));
	await wasm.default({ module_or_path: fs.readFileSync(path.join(root, 'tiff-wasm.wasm')) });
	return wasm;
}

async function main(worker) {
	const { decodeTgaFast } = await import('../out/media/modules/tga-fast.js');
	const { decodeTgaWithWasm } = await import('../out/media/modules/wasm-decoders.js');
	const wasm = await loadWasm();
	const rust = file => decodeTgaWithWasm(wasm.decode_tga_rgba, file.slice().buffer, 'main');

	const rand = random(4242);
	let fast = 0, delegated = 0;
	const layouts = [
		[2, 24], [2, 32], [2, 16], [10, 24], [10, 32], [10, 16],
		[3, 8], [3, 16], [11, 8], [11, 16], [1, 8], [9, 8],
	];
	for (const [imageType, pixelDepth] of layouts) {
		for (let origin = 0; origin < 4; origin++) {
			for (let trial = 0; trial < 3; trial++) {
				const width = 1 + Math.floor(rand() * 37), height = 1 + Math.floor(rand() * 29);
				const file = makeTga(rand, { imageType, pixelDepth, origin, width, height });
				const label = `type ${imageType}, ${pixelDepth}-bit, origin ${origin}, ${width}x${height}`;
				const expected = rust(file);
				const quick = decodeTgaFast(file.slice().buffer);
				if (quick) {
					fast++;
					assert.deepEqual(quick.data, expected.data, label);
					for (const key of ['width', 'height', 'originalBitDepth', 'originalIsGrey', 'hasEncoding', 'hasAlpha']) {
						assert.equal(quick[key], expected[key], `${label}: ${key}`);
					}
				} else {
					delegated++;
				}
				worker.postMessage({ id: trial, format: 'tga', buffer: file.buffer }, [file.buffer]);
				const [response] = await once(worker, 'message');
				if (quick) {
					assert.ok(response.ok, response.error);
					assert.deepEqual(response.result.data, expected.data, `${label}: transferred RGBA pixels`);
				} else {
					assert.ok(!response.ok && response.buffer?.byteLength > 0, `${label}: the worker must return the source for Rust`);
				}
			}
		}
	}
	assert.ok(fast > 0 && delegated > 0, 'both paths exercised');

	let real = '';
	const corpusFile = path.resolve(__dirname, '../../test_data/nl_01_depth_norm.tga');
	if (fs.existsSync(corpusFile)) {
		const file = new Uint8Array(fs.readFileSync(corpusFile));
		const startRust = performance.now();
		const expected = rust(file);
		const slow = performance.now() - startRust;
		const startFast = performance.now();
		const actual = decodeTgaFast(file.slice().buffer);
		const quick = performance.now() - startFast;
		assert.ok(actual && Buffer.from(actual.data.buffer).equals(Buffer.from(expected.data.buffer)), 'nl_01_depth_norm.tga');
		real = `; nl_01_depth_norm.tga identical (Rust ${slow.toFixed(0)} ms, fast path ${quick.toFixed(0)} ms)`;
	}
	console.log(`TGA fast expansion: ${fast} images identical to Rust, ${delegated} handed to Rust${real}`);
}

const worker = new Worker(`
	const { parentPort } = require('node:worker_threads');
	globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
	${fs.readFileSync(path.resolve(__dirname, '../media/fastRawWorker.bundle.js'), 'utf8')}
	parentPort.on('message', data => self.onmessage({ data }));
`, { eval: true });
main(worker).catch(error => { console.error(error); process.exitCode = 1; }).finally(() => worker.terminate());
