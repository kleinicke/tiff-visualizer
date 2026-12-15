/**
 * Colour TIFFs too large for a canvas open on a bounded preview with detail on
 * demand, as large grayscale ones do. Through the real strip worker bundle:
 *
 *   - the pooled preview equals the serial `decode_tiff_preview`, and both
 *     hold the file's own pixels on the preview grid, all channels of each;
 *   - the reported range covers every sample of the image, on the grid or not;
 *   - detail regions and single-pixel picks return the stored samples;
 *   - JPEG blocks stored as YCbCr match the whole-image decoder's RGB.
 *
 * Covers interleaved 8- and 16-bit RGB and RGBA in strips and tiles, raw and
 * Deflate with and without the horizontal predictor, both byte orders, plus
 * LZW strips and JPEG tiles written by tifffile, and raw RGB strips read from
 * a file in ranges.
 *
 * Run with: node test/tiff-color-preview-test.js (after `npm run compile:quick`)
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { deflateSync } = require('node:zlib');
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

/**
 * An interleaved colour TIFF just past the canvas side limit. Extrema sit off
 * every preview grid, the last strip or tile row is partial, and tile padding
 * holds values outside the image's range.
 */
function colorTiff({ bits, channels, le = true, compression = 1, predictor = 1, tile = null, width = 32801, height = 53 }) {
	const max = 2 ** bits - 1;
	const size = bits / 8;
	const sample = (x, y, c) => x === 7 && y === 1 ? (c === 1 ? max : 3)
		: x === 9 && y === 2 ? (c === 2 ? 0 : 5)
			: (x * (17 + c * 6) + y * (79 - c * 12) + c * 41) % (max - 1) + 1;
	const blockWidth = tile ? tile[0] : width;
	const blockHeight = tile ? tile[1] : 13;
	const across = tile ? Math.ceil(width / blockWidth) : 1;
	const down = Math.ceil(height / blockHeight);
	const blocks = [];
	for (let by = 0; by < down; by++) {
		for (let bx = 0; bx < across; bx++) {
			const rows = tile ? blockHeight : Math.min(blockHeight, height - by * blockHeight);
			const bytes = new Uint8Array(rows * blockWidth * channels * size);
			const view = new DataView(bytes.buffer);
			for (let r = 0; r < rows; r++) {
				const previous = new Array(channels).fill(0);
				for (let col = 0; col < blockWidth; col++) {
					const x = bx * blockWidth + col, y = by * blockHeight + r;
					for (let c = 0; c < channels; c++) {
						const inside = x < width && y < height;
						const value = inside ? sample(x, y, c) : (x + y + c) % 2 ? max : 0;
						// Predictor 2 stores each sample minus the same channel of the pixel before it.
						const stored = predictor === 2 ? (value - previous[c]) & max : value;
						previous[c] = value;
						const at = (r * blockWidth + col) * channels + c;
						if (size === 1) { bytes[at] = stored; } else { view.setUint16(at * 2, stored, le); }
					}
				}
			}
			blocks.push(compression === 8 ? deflateSync(bytes) : bytes);
		}
	}
	const n = blocks.length;
	const tags = [
		[256, 4, [width]], [257, 4, [height]], [258, 3, new Array(channels).fill(bits)], [259, 3, [compression]],
		[262, 3, [2]], [277, 3, [channels]], [284, 3, [1]], [317, 3, [predictor]],
		...(channels === 4 ? [[338, 3, [2]]] : []),
		...(tile
			? [[322, 4, [blockWidth]], [323, 4, [blockHeight]], [324, 4, null], [325, 4, blocks.map(block => block.length)]]
			: [[273, 4, null], [278, 4, [blockHeight]], [279, 4, blocks.map(block => block.length)]]),
	].sort((a, b) => a[0] - b[0]);
	const typeSize = { 3: 2, 4: 4 };
	const directoryEnd = 8 + 2 + tags.length * 12 + 4;
	let extra = directoryEnd;
	const placed = tags.map(([tag, type, values]) => {
		const count = values ? values.length : n;
		const total = count * typeSize[type];
		const at = total > 4 ? extra : -1;
		if (total > 4) { extra += total + (total & 1); }
		return { tag, type, values, count, at };
	});
	const header = new Uint8Array(extra);
	const view = new DataView(header.buffer);
	header.fill(le ? 73 : 77, 0, 2);
	view.setUint16(2, 42, le); view.setUint32(4, 8, le); view.setUint16(8, tags.length, le);
	let offset = extra;
	const offsets = blocks.map(block => { const at = offset; offset += block.length; return at; });
	placed.forEach(({ tag, type, values, count, at }, i) => {
		const pos = 10 + i * 12;
		view.setUint16(pos, tag, le); view.setUint16(pos + 2, type, le); view.setUint32(pos + 4, count, le);
		const list = values || offsets;
		const write = (where, value) => type === 3 ? view.setUint16(where, value, le) : view.setUint32(where, value, le);
		if (at < 0) { list.forEach((value, k) => write(pos + 8 + k * typeSize[type], value)); }
		else { view.setUint32(pos + 8, at, le); list.forEach((value, k) => write(at + k * typeSize[type], value)); }
	});
	return { bytes: new Uint8Array(Buffer.concat([header, ...blocks])), width, height, max, sample, blockWidth, blockHeight };
}

function carrierOf(preview) {
	return preview.data;
}

async function checkPreviewAgainst(wasm, modules, label, bytes, expectAt, range, detailRects) {
	const { tryParallelTiffPreview, tryParallelTiffDetail } = modules;
	const reduction = wasm.tiff_preview_reduction(bytes);
	assert.ok(reduction > 1, `${label}: opens on a preview`);
	const source = Uint8Array.from(bytes).buffer;
	const preview = await tryParallelTiffPreview(source, wasm);
	assert.ok(preview, `${label}: pool declined the preview`);
	assert.match(preview.decodedWith, /bounded preview/, label);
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
					const preview = await checkPreviewAgainst(wasm, modules, label, bytes, sample, [0, max], rects);
					assert.ok(preview.data instanceof (bits === 8 ? Uint8Array : Uint16Array), `${label}: native carrier`);
					assert.equal(preview.bitsPerSample, bits, label);
					assert.ok(blockWidth && blockHeight);
					cases++;
				}
			}
		}
	}

	// Raw little-endian RGB strips are sampled from ranged file reads, and
	// detail copies the stored bytes: the file is never held whole.
	{
		const { tryFilePreview, readFileRegion } = await import('../out/media/modules/file-tiff-preview.js');
		for (const bits of [8, 16]) {
			const label = `${bits}-bit file-backed RGB`;
			const { bytes, width, height, max, sample } = colorTiff({ bits, channels: 3 });
			let streamed = 0;
			const file = {
				parallelReads: 4, size: bytes.length,
				async read(start, length, signal) { signal?.throwIfAborted(); return bytes.subarray(start, start + length); },
				stream(start, length) {
					const end = start + length;
					return new ReadableStream({ pull(controller) {
						if (start >= end) { controller.close(); return; }
						// Chunks end inside pixels and inside 16-bit samples.
						const next = Math.min(end, start + 65537);
						streamed += next - start;
						controller.enqueue(bytes.subarray(start, next));
						start = next;
					} });
				},
			};
			const result = await tryFilePreview(file, wasm);
			assert.equal(result?.preview.decodedWith, 'wasm (file-backed raw preview)', label);
			assert.equal(streamed, width * height * 3 * bits / 8, `${label}: every sample read once`);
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
					assert.equal(part.channels, 3, label);
					assert.equal(part.data.length, w * h * 3, label);
					for (let i = 0; i < part.data.length; i++) {
						const pixel = Math.floor(i / 3);
						if (part.data[i] !== sample(x + pixel % w, y + Math.floor(pixel / w), i % 3)) {
							assert.fail(`${label}: region ${x},${y} ${w}x${h} sample ${i}`);
						}
					}
				}
			}
			assert.equal(await readFileRegion(result.layout, { x: width - 1, y: 0, width: 2, height: 1 }), null);
			cases++;
		}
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
