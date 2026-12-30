/**
 * Colour TIFFs too large for a canvas open on a bounded preview with detail on
 * demand, as large grayscale ones do. Through the real strip worker bundle:
 *
 *   - the bounded preview equals the serial `decode_tiff_preview`, and both
 *     hold the file's own pixels on the preview grid, all channels of each;
 *   - the reported colour range covers RGB on and off the grid, excluding alpha;
 *   - detail regions and single-pixel picks return the stored samples;
 *   - JPEG blocks stored as YCbCr match the whole-image decoder's RGB.
 *
 * Covers interleaved 8- and 16-bit RGB and RGBA in strips and tiles, raw and
 * Deflate with and without the horizontal predictor, both byte orders, plus
 * LZW strips and JPEG tiles written by tifffile, and raw RGB(A) strips read from
 * a file in ranges.
 *
 * Run with: node test/tiff-color-preview-test.js (after `npm run compile:quick`)
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { colorTiff } = require('./lib/color-tiff.js');
const { Worker } = require('node:worker_threads');

const workers = [];
const nativeFetch = global.fetch;
class BrowserWorker {
	constructor() {
		const source = `import { parentPort } from 'node:worker_threads';
			globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
			${fs.readFileSync('media/stripDecodeWorker.bundle.js', 'utf8')}
			parentPort.on('message', data => self.onmessage({ data }));`;
		this.worker = new Worker(new URL('data:text/javascript;base64,' + Buffer.from(source).toString('base64')));
		this.listeners = new Set();
		this.worker.on('message', data => {
			this.onmessage?.({ data });
			for (const listener of this.listeners) { listener({ data }); }
		});
		this.worker.on('error', error => this.onerror?.(error));
		workers.push(this.worker);
	}
	postMessage(data, transfer) { this.worker.postMessage(data, transfer); }
	addEventListener(_type, callback) { this.listeners.add(callback); }
	removeEventListener(_type, callback) { this.listeners.delete(callback); }
	terminate() { this.worker.terminate(); }
}

function rangedRaster(bytes) {
	return {
		parallelReads: 4, size: bytes.length, streamed: 0,
		async read(start, length, signal) { signal?.throwIfAborted(); return bytes.subarray(start, start + length); },
		stream(start, length) {
			const end = start + length;
			return new ReadableStream({ pull: controller => {
				if (start >= end) { controller.close(); return; }
				// Chunks end inside pixels and inside 16-bit samples.
				const next = Math.min(end, start + 65537);
				this.streamed += next - start;
				controller.enqueue(bytes.subarray(start, next));
				start = next;
			} });
		},
	};
}

function carrierOf(preview) {
	return preview.data;
}

async function checkPreviewAgainst(wasm, modules, label, bytes, expectAt, range, detailRects, direct = false) {
	const { tryParallelTiffPreview, tryParallelTiffDetail } = modules;
	const reduction = wasm.tiff_preview_reduction(bytes);
	assert.ok(reduction > 1, `${label}: opens on a preview`);
	const source = Uint8Array.from(bytes).buffer;
	const preview = await tryParallelTiffPreview(source, wasm);
	assert.ok(preview, `${label}: declined the preview`);
	assert.match(preview.decodedWith, direct ? /bounded raw preview/ : /bounded preview/, label);
	const channels = preview.channels;
	assert.ok(channels === 3 || channels === 4, `${label}: colour channels`);
	assert.equal(preview.photometricInterpretation, 2, `${label}: shown as RGB`);
	assert.equal(preview.pageIndex, 1, label);
	assert.equal(preview.rasters, undefined, `${label}: interleaved, no duplicate planes`);
	const data = carrierOf(preview);
	assert.equal(data.length, preview.width * preview.height * channels, `${label}: preview size`);

	const directory = JSON.parse(preview.pageDirectoryJson);
	assert.equal(directory.length, 2, label);
	assert.equal(directory[1].generated, true, label);
	assert.equal(directory[1].samplesPerPixel, channels, label);
	assert.equal(directory[1].reduction, reduction, label);

	const serial = wasm.decode_tiff_preview(bytes);
	assert.equal(serial.channels, channels, label);
	assert.equal(serial.page_directory_json, preview.pageDirectoryJson, `${label}: directory`);
	assert.equal(serial.all_tags_json, preview.allTagsJson, `${label}: tags`);
	assert.equal(serial.min_value, preview.min, `${label}: min`);
	assert.equal(serial.max_value, preview.max, `${label}: max`);
	assert.deepEqual(serial.take_data_as_u8(), new Uint8Array(data.buffer, data.byteOffset, data.byteLength), `${label}: pooled equals serial`);
	serial.free();

	if (range) {
		assert.equal(preview.min, range[0], `${label}: full-image min`);
		assert.equal(preview.max, range[1], `${label}: full-image max`);
	}
	let index = 0;
	for (let py = 0; py < preview.height; py++) {
		for (let px = 0; px < preview.width; px++) {
			for (let c = 0; c < channels; c++) {
				const expected = expectAt(px * reduction, py * reduction, c);
				if (data[index] !== expected) {
					assert.fail(`${label}: preview ${px},${py},${c} is ${data[index]}, file holds ${expected}`);
				}
				index++;
			}
		}
	}

	for (const rect of detailRects) {
		const region = await tryParallelTiffDetail(source, wasm, rect);
		assert.ok(region, `${label}: detail ${JSON.stringify(rect)} declined`);
		assert.ok(region.data instanceof Float32Array, label);
		assert.equal(region.channels, channels, label);
		assert.equal(region.data.length, rect.width * rect.height * channels, label);
		for (let i = 0; i < region.data.length; i++) {
			const pixel = Math.floor(i / channels);
			const expected = expectAt(rect.x + pixel % rect.width, rect.y + Math.floor(pixel / rect.width), i % channels);
			if (region.data[i] !== expected) {
				assert.fail(`${label}: detail ${JSON.stringify(rect)} sample ${i} is ${region.data[i]}, file holds ${expected}`);
			}
		}
	}
	return preview;
}

async function main() {
	global.Worker = BrowserWorker;
	global.fetch = async url => String(url).endsWith('stripDecodeWorker.bundle.js')
		? new Response(fs.readFileSync('media/stripDecodeWorker.bundle.js')) : nativeFetch(url);
	const module = await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm'));
	global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: Promise.resolve(module) };
	const wasm = await import('../media/wasm/tiff-wasm.js');
	await wasm.default({ module_or_path: module });
	const modules = await import('../out/media/modules/strip-parallel-decode.js');
	let cases = 0;

	for (const bits of [8, 16]) {
		for (const channels of [3, 4]) {
			for (const [compression, predictor, le] of [[1, 1, true], [8, 1, true], [8, 2, true], [8, 2, false], [1, 1, false]]) {
				for (const tile of [null, [256, 16]]) {
					const label = `${bits}-bit ${channels}ch ${tile ? 'tiles' : 'strips'} compression ${compression} predictor ${predictor} ${le ? 'LE' : 'BE'}`;
					const made = colorTiff({ bits, channels, le, compression, predictor, tile });
					const { bytes, width, height, max, sample, blockWidth, blockHeight } = made;
					const rects = tile
						? [{ x: 0, y: 0, width: 9, height: 3 }, { x: 256 * 3 + 5, y: 16 + 2, width: 200, height: 14 },
							{ x: width - 33, y: height - 5, width: 33, height: 5 }, { x: 7, y: 1, width: 1, height: 1 }]
						: [{ x: 5, y: 0, width: 4, height: 3 }, { x: 0, y: 13, width: width, height: 2 },
							{ x: width - 3, y: height - 1, width: 3, height: 1 }, { x: 9, y: 2, width: 1, height: 1 },
							// Two strips in one request.
							{ x: 100, y: 11, width: 50, height: 6 }];
					const preview = await checkPreviewAgainst(wasm, modules, label, bytes, sample, [0, max], rects, !tile && compression === 1 && le);
					assert.ok(preview.data instanceof (bits === 8 ? Uint8Array : Uint16Array), `${label}: native carrier`);
					assert.equal(preview.bitsPerSample, bits, label);
					assert.ok(blockWidth && blockHeight);
					cases++;
				}
			}
		}
	}

	// The preview and full-size strip pool must agree on contrast. Only
	// alpha reaches either end of the type range. Put RGB extrema off-grid.
	for (const bits of [8, 16]) {
		const max = 2 ** bits - 1;
		const sampleAt = (x, y, c) => {
			if (c === 3) { return x % 2 ? max : 0; }
			if (x === 7 && y === 1 && c === 1) { return 11; }
			if (x === 9 && y === 2 && c === 2) { return max - 9; }
			return 40 + (x + y + c) % 120;
		};
		for (const compression of [1, 8]) {
			const { bytes } = colorTiff({ bits, channels: 4, compression, sampleAt, height: 7, stripRows: 2 });
			await checkPreviewAgainst(wasm, modules, `RGBA${bits} range ${compression}`, bytes, sampleAt, [11, max - 9],
				[{ x: 7, y: 1, width: 4, height: 2 }], compression === 1);
			cases++;
		}
		const width = 1511, height = 1341;
		const { bytes } = colorTiff({ bits, channels: 4, width, height, compression: 8, predictor: 2, sampleAt });
		const serial = wasm.decode_tiff(bytes);
		assert.deepEqual([serial.min_value, serial.max_value], [11, max - 9]);
		const result = await modules.tryStripParallelDecode(bytes, wasm);
		assert.ok(result, 'compressed RGBA should use the strip pool');
		assert.equal(result.planes, undefined, 'the strip pool should keep only the packed RGBA image');
		assert.deepEqual([result.min, result.max], [11, max - 9]);
		assert.deepEqual(new Uint8Array(result.data.buffer), serial.take_data_as_u8());
		serial.free();
		cases++;
	}

	// One raw strip over the 8 MP block limit still permits bounded reads.
	// Keep the physical strip metadata even though workers receive short bands.
	for (const [bits, channels, le] of [[8, 3, true], [16, 4, false]]) {
		const height = 245;
		const { bytes, width, max, sample } = colorTiff({ bits, channels, le, height, stripRows: height });
		const label = `single raw strip, ${bits}-bit ${channels}ch`;
		const preview = await checkPreviewAgainst(wasm, modules, label, bytes, sample, [0, max], [
			{ x: 7, y: 1, width: 1, height: 1 },
			{ x: 11, y: 7, width: 111, height: 16 },
			{ x: width - 7, y: height - 3, width: 7, height: 3 },
		], le);
		assert.equal(preview.rowsPerStrip, height, label);
		assert.equal(preview.stripCount, 1, label);
		assert.equal(preview.stripByteCountTotal, width * height * channels * bits / 8, label);
		const [full] = JSON.parse(preview.pageDirectoryJson);
		assert.ok(full.blockHeight < height && full.blockHeight > 0, label);
		cases++;
	}

	// Raw little-endian RGB(A) strips are sampled from ranged file reads, and
	// detail copies the stored bytes: the file is never held whole.
	{
		const { tryFilePreview, readFileRegion } = await import('../out/media/modules/file-tiff-preview.js');
		for (const [bits, channels] of [[8, 3], [16, 3], [8, 4], [16, 4]]) {
			const label = `${bits}-bit file-backed ${channels}ch`;
			const { bytes, width, height, max, sample } = colorTiff({ bits, channels });
			const file = rangedRaster(bytes);
			const result = await tryFilePreview(file, wasm);
			assert.equal(result?.preview.decodedWith, 'wasm (file-backed raw preview)', label);
			assert.ok(file.streamed < width * height * channels * bits / 8, `${label}: skips rows after proving Auto`);
			const pooled = await modules.tryParallelTiffPreview(Uint8Array.from(bytes).buffer, wasm);
			for (const key of ['min', 'max', 'width', 'height', 'channels', 'photometricInterpretation', 'allTagsJson', 'pageDirectoryJson', 'bitsPerSample']) {
				assert.equal(result.preview[key], pooled[key], `${label}: ${key}`);
			}
			assert.equal(result.preview.min, 0, label);
			assert.equal(result.preview.max, max, label);
			assert.ok(Buffer.from(result.preview.data.buffer).equals(Buffer.from(pooled.data.buffer)), `${label}: equals the pooled preview`);
			const rowsSource = { ...file, async readRows(start, stride, row, count) {
				const packed = new Uint8Array(row * count);
				for (let i = 0; i < count; i++) { packed.set(bytes.subarray(start + i * stride, start + i * stride + row), i * row); }
				return packed.buffer;
			} };
			for (const layout of [result.layout, { ...result.layout, source: rowsSource }]) {
				for (const [x, y, w, h] of [[7, 1, 1, 1], [5, 0, 9, 4], [width - 4, height - 3, 4, 3], [0, 0, width, height], [11, 20, 300, 31]]) {
					const part = await readFileRegion(layout, { x, y, width: w, height: h });
					assert.equal(part.channels, channels, label);
					assert.equal(part.data.length, w * h * channels, label);
					for (let i = 0; i < part.data.length; i++) {
						const pixel = Math.floor(i / channels);
						if (part.data[i] !== sample(x + pixel % w, y + Math.floor(pixel / w), i % channels)) {
							assert.fail(`${label}: region ${x},${y} ${w}x${h} sample ${i}`);
						}
					}
				}
			}
			assert.equal(await readFileRegion(result.layout, { x: width - 1, y: 0, width: 2, height: 1 }), null);
			cases++;
		}
	}

	// The two off-grid RGB extrema lie in different streams. Alpha reaches
	// both limits immediately and must never be enough to skip a band.
	{
		const { tryFilePreview } = await import('../out/media/modules/file-tiff-preview.js');
		for (const full of [false, true]) {
			const { bytes, width, height, sample } = colorTiff({
				width: 32769, height: 213, channels: 4, bits: 8,
				sampleAt: (x, y, c) => c === 3 ? (x % 2) * 255
					: full && x === 7 && y === 1 && c === 1 ? 0
						: full && x === 5 && y === 50 && c === 2 ? 255 : 20 + (x + 7 * y + 13 * c) % 216,
			});
			const row = width * 4, first = bytes.length - height * row;
			const step = wasm.tiff_preview_reduction(bytes);
			for (const packed of [false, true]) {
				const file = rangedRaster(bytes);
				let sparse = 0, largest = 0;
				function rows(start, stride, length, count) {
					assert.equal(length, row);
					assert.equal((start - first) % (step * row), 0);
					assert.equal(stride, step * row);
					assert.ok((count - 1) * stride + length <= 32 * 1024 * 1024);
					assert.ok(start + (count - 1) * stride + length <= bytes.length);
					const data = new Uint8Array(count * row);
					for (let i = 0; i < count; i++) {
						data.set(bytes.subarray(start + i * stride, start + i * stride + row), i * row);
					}
					sparse += data.length;
					largest = Math.max(largest, count);
					return data;
				}
				file.read = async (start, length) => start === 0 ? bytes.subarray(0, length) : rows(start, step * row, length, 1);
				if (packed) { file.readRows = async (...args) => rows(...args).buffer; }
				const { preview } = await tryFilePreview(file, wasm);
				assert.deepEqual([preview.min, preview.max], full ? [0, 255] : [20, 235]);
				if (full) {
					assert.ok(file.streamed + sparse < row * height / 2);
					assert.ok(packed ? largest > 1 : largest === 1);
				} else {
					assert.equal(sparse, 0);
					assert.equal(file.streamed, row * height);
				}
				let i = 0;
				for (let y = 0; y < height; y += step) {
					for (let x = 0; x < width; x += step) {
						for (let c = 0; c < 4; c++) { assert.equal(preview.data[i++], sample(x, y, c)); }
					}
				}
				assert.equal(i, preview.data.length);
				cases++;
			}
			if (full) {
				const file = rangedRaster(bytes);
				file.readRows = async () => new ArrayBuffer(1);
				await assert.rejects(tryFilePreview(file, wasm), /Short TIFF rows/);
				const controller = new AbortController();
				file.readRows = async () => { controller.abort(); return new ArrayBuffer(0); };
				await assert.rejects(tryFilePreview(file, wasm, controller.signal), { name: 'AbortError' });
			}
		}
	}

	// Keep narrow browser rasters on a single pass through the streams.
	// Each short row would otherwise require a separate File read.
	{
		const { tryFilePreview } = await import('../out/media/modules/file-tiff-preview.js');
		const { bytes, width, height, sample } = colorTiff({ width: 137, height: 32811, bits: 8, channels: 3, stripRows: 1024 });
		const file = rangedRaster(bytes);
		file.read = async (start, length) => {
			assert.equal(start, 0, 'only the header needs a separate request for a narrow raster');
			return bytes.subarray(0, length);
		};
		const { preview } = await tryFilePreview(file, wasm);
		assert.equal(file.streamed, width * height * 3);
		assert.deepEqual([preview.min, preview.max], [0, 255]);
		const step = wasm.tiff_preview_reduction(bytes);
		let i = 0;
		for (let y = 0; y < height; y += step) {
			for (let x = 0; x < width; x += step) {
				for (let c = 0; c < 3; c++) { assert.equal(preview.data[i++], sample(x, y, c)); }
			}
		}
		assert.equal(i, preview.data.length);
		cases++;
	}

	// A colour image that fits a canvas keeps its full decode.
	assert.equal(wasm.tiff_preview_reduction(colorTiff({ bits: 8, channels: 3, width: 4000, height: 20 }).bytes), 0);
	// Separate planes are not sampled as interleaved pixels.
	{
		const planar = colorTiff({ bits: 8, channels: 3 }).bytes;
		const view = new DataView(planar.buffer, planar.byteOffset);
		const count = view.getUint16(8, true);
		for (let i = 0; i < count; i++) {
			if (view.getUint16(10 + i * 12, true) === 284) { view.setUint16(10 + i * 12 + 8, 2, true); }
		}
		assert.equal(wasm.tiff_preview_reduction(planar), 0, 'planar colour has no preview route');
	}

	// Files written by tifffile: LZW strips with the predictor, and JPEG tiles
	// stored as subsampled YCbCr, which must match the whole-image decoder.
	for (const name of ['wide-rgb-lzw.tif', 'wide-rgb-jpeg-tiles.tif']) {
		const bytes = new Uint8Array(fs.readFileSync(`test-samples/large/${name}`));
		const full = wasm.decode_tiff(bytes);
		const width = full.width, height = full.height, channels = full.channels;
		assert.equal(channels, 3, name);
		const pixels = full.take_data_as_u8();
		full.free();
		assert.equal(pixels.length, width * height * 3, name);
		const at = (x, y, c) => pixels[(y * width + x) * 3 + c];
		const jpeg = name.includes('jpeg');
		const rects = jpeg
			? [{ x: 0, y: 0, width: 300, height: 32 }, { x: 4096 * 3 + 17, y: 3, width: 1, height: 1 },
				{ x: 4096 * 8, y: 32, width: width - 4096 * 8, height: height - 32 }]
			: [{ x: 7, y: 1, width: 3, height: 2 }, { x: 0, y: 8, width: width, height: 8 },
				{ x: width - 5, y: height - 2, width: 5, height: 2 }];
		let min = 255, max = 0;
		for (const value of pixels) { if (value < min) { min = value; } if (value > max) { max = value; } }
		await checkPreviewAgainst(wasm, modules, name, bytes, at, [min, max], rects);
		cases++;
	}

	for (const worker of workers) { await worker.terminate(); }
	console.log(`Colour TIFF preview tests passed (${cases} layouts)`);
}

main().catch(error => {
	console.error(error);
	for (const worker of workers) { void worker.terminate(); }
	process.exit(1);
});
