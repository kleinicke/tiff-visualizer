/**
 * Pixel readouts of int32, uint32 and float64 TIFFs report the stored value.
 *
 * These samples ride in a Float32Array carrier for rendering, which rounds
 * integers above 2^24 and float64 values beyond seven digits. The Rust decoder
 * keeps the stored samples (`has_exact` / `take_exact_bytes`) only when the
 * carrier rounds one of them, and the readout, measurements and automation
 * pixel samples read those; geotiff.js's native rasters serve the fallback.
 *
 * Fixtures are generated below: tiny uncompressed one-strip grayscale TIFFs.
 *
 * Run with: node test/tiff-exact-readout-test.js (after compile:quick and build:wasm)
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const wasmJs = path.join(root, 'media', 'wasm', 'tiff-wasm.js');
const wasmBin = path.join(root, 'media', 'wasm', 'tiff-wasm.wasm');

/** @type {Map<string, ArrayBuffer>} */
const files = new Map();
global.window = { GeoTIFF: require('geotiff') };
global.fetch = async name => (String(name).endsWith('.wasm')
	? new Response(fs.readFileSync(wasmBin), { headers: { 'content-type': 'application/wasm' } })
	: new Response(files.get(name)));
global.document = { createElement: () => ({}) };
global.ImageData = class ImageData {
	constructor(dataOrWidth, widthOrHeight, maybeHeight) {
		if (typeof dataOrWidth === 'number') {
			this.width = dataOrWidth;
			this.height = widthOrHeight;
			this.data = new Uint8ClampedArray(this.width * this.height * 4);
		} else {
			this.data = dataOrWidth;
			this.width = widthOrHeight;
			this.height = maybeHeight;
		}
	}
};

const WIDTH = 3, HEIGHT = 2;
const FIXTURES = {
	int32: { format: 2, bits: 32, values: [16777217, -2147483647, -5, 2147483647, 0, -16777219] },
	uint32: { format: 1, bits: 32, values: [4294967295, 16777217, 3000000001, 7, 0, 1] },
	float64: { format: 3, bits: 64, values: [0.1, 1234567.891, Math.PI, 123456789.123456, -2.5, 1e-310] },
	// Every sample survives f32: nothing extra may be kept.
	int32Small: { format: 2, bits: 32, values: [16777216, -16777216, 1, 2, 3, 4] },
	float64Exact: { format: 3, bits: 64, values: [0.5, -2, 1024, 0.25, 0, 3] },
};

/** A classic little-endian, uncompressed, stripped grayscale TIFF. */
function makeTiff({ format, bits, values }, { width = WIDTH, height = HEIGHT, rowsPerStrip = height, orientation = 1 } = {}) {
	const bytesPerSample = bits / 8;
	const rowBytes = width * bytesPerSample;
	const strips = Math.ceil(height / rowsPerStrip);
	const pixelBytes = values.length * bytesPerSample;
	const tags = [
		[256, 4, 1, width], [257, 4, 1, height], [258, 3, 1, bits], [259, 3, 1, 1], [262, 3, 1, 1],
		[273, 4, strips, 'offsets'], [274, 3, 1, orientation], [277, 3, 1, 1], [278, 4, 1, rowsPerStrip],
		[279, 4, strips, 'counts'], [339, 3, 1, format],
	];
	const ifdOffset = 8 + pixelBytes;
	const arraysAt = ifdOffset + 2 + tags.length * 12 + 4;
	const buf = Buffer.alloc(arraysAt + (strips > 1 ? strips * 8 : 0));
	buf.write('II', 0, 'ascii');
	buf.writeUInt16LE(42, 2);
	buf.writeUInt32LE(ifdOffset, 4);
	values.forEach((value, i) => {
		const at = 8 + i * bytesPerSample;
		if (format === 3) { buf.writeDoubleLE(value, at); }
		else if (format === 2) { buf.writeInt32LE(value, at); }
		else { buf.writeUInt32LE(value, at); }
	});
	const offsets = Array.from({ length: strips }, (_, i) => 8 + i * rowsPerStrip * rowBytes);
	const counts = offsets.map((_, i) => Math.min(rowsPerStrip, height - i * rowsPerStrip) * rowBytes);
	buf.writeUInt16LE(tags.length, ifdOffset);
	tags.forEach(([tag, type, count, value], index) => {
		const entry = ifdOffset + 2 + index * 12;
		buf.writeUInt16LE(tag, entry);
		buf.writeUInt16LE(type, entry + 2);
		buf.writeUInt32LE(count, entry + 4);
		const list = value === 'offsets' ? offsets : value === 'counts' ? counts : null;
		if (!list) { buf.writeUInt32LE(value, entry + 8); return; }
		if (strips === 1) { buf.writeUInt32LE(list[0], entry + 8); return; }
		const at = arraysAt + (value === 'counts' ? strips * 4 : 0);
		buf.writeUInt32LE(at, entry + 8);
		list.forEach((item, i) => buf.writeUInt32LE(item, at + i * 4));
	});
	return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

/** EXIF orientation 6 (rotate 90 degrees clockwise) of a one-channel image. */
function rotate6(values, width, height) {
	const output = new Array(values.length);
	for (let y = 0; y < width; y++) {
		for (let x = 0; x < height; x++) { output[y * height + x] = values[(height - 1 - x) * width + y]; }
	}
	return output;
}

const settings = {
	normalization: { min: 0, max: 1, autoNormalize: true, gammaMode: false },
	gamma: { in: 2.2, out: 2.2 },
	brightness: { offset: 0 },
	rgbAs24BitGrayscale: false,
	scale24BitFactor: 1000,
	normalizedFloatMode: false,
};

function processor(TiffProcessor, wasmResult) {
	const p = new TiffProcessor({ settings: { ...settings } }, null);
	p._isInitialLoad = false;
	p._wasmAvailable = !!wasmResult;
	p._wasmProcessor = wasmResult
		? { init: async () => true, decode: async () => wasmResult }
		: { init: async () => false, decode: async () => { throw new Error('WASM disabled in test'); } };
	return p;
}

function readouts(p) {
	const out = [];
	for (let y = 0; y < HEIGHT; y++) {
		for (let x = 0; x < WIDTH; x++) { out.push(p.getColorAtPixel(x, y, WIDTH, HEIGHT)); }
	}
	return out;
}

async function main() {
	if (!fs.existsSync(wasmBin)) {
		throw new Error('media/wasm/tiff-wasm.wasm is missing: run `npm run build:wasm` first');
	}
	const core = await import(wasmJs.replace(/\\/g, '/'));
	await core.default({ module_or_path: fs.readFileSync(wasmBin) });
	const modules = path.join(root, 'out', 'media', 'modules');
	const { TiffProcessor } = await import(path.join(modules, 'tiff-processor.js').replace(/\\/g, '/'));
	const { takeTiffExactSamples } = await import(path.join(modules, 'tiff-format-utils.js').replace(/\\/g, '/'));

	console.log('🧪 Running exact TIFF readout tests...\n');

	for (const [name, fixture] of Object.entries(FIXTURES)) {
		const buffer = makeTiff(fixture);
		const rounds = fixture.values.some(value => Math.fround(value) !== value);
		const expected = fixture.values.map(String);

		// The Rust decoder keeps the stored samples exactly when f32 rounds one.
		const result = core.decode_tiff(new Uint8Array(buffer));
		const data = result.take_data_as_f32();
		assert.deepStrictEqual(Array.from(data), fixture.values.map(Math.fround), `${name}: f32 carrier`);
		const exactData = takeTiffExactSamples(result);
		if (rounds) {
			assert.ok(exactData, `${name}: stored samples kept`);
			assert.strictEqual(exactData.constructor,
				fixture.format === 3 ? Float64Array : fixture.format === 2 ? Int32Array : Uint32Array, `${name}: type`);
			assert.deepStrictEqual(Array.from(exactData), fixture.values, `${name}: stored samples`);
		} else {
			assert.strictEqual(exactData, undefined, `${name}: nothing kept when f32 is exact`);
		}

		// WASM path: the readout and the measurement source show stored values.
		const wasm = processor(TiffProcessor, {
			width: WIDTH, height: HEIGHT, channels: 1, bitsPerSample: fixture.bits, sampleFormat: fixture.format,
			compression: 1, predictor: 1, photometricInterpretation: 1, planarConfiguration: 1,
			data, rasters: [data], ...(exactData ? { exactData } : {}),
			min: result.min_value, max: result.max_value, allTagsJson: '[]', decodedWith: 'wasm (test)',
		});
		files.set(`${name}.tif`, buffer);
		await wasm.load(`${name}.tif`);
		assert.deepStrictEqual(readouts(wasm), expected, `${name}: WASM-path readout`);
		assert.deepStrictEqual(Array.from(wasm.activeImage.raster.data), fixture.values, `${name}: measured samples`);
		assert.strictEqual(wasm.rawTiffData.data, data, `${name}: rendering keeps the f32 carrier`);

		// geotiff.js path: its native rasters are the stored samples.
		const fallback = processor(TiffProcessor, null);
		await fallback.load(`${name}.tif`);
		assert.deepStrictEqual(readouts(fallback), expected, `${name}: geotiff.js readout`);
		console.log(`✅ ${name}: ${rounds ? 'stored samples kept and shown' : 'f32 exact, nothing kept'}`);
	}
	await checkStripPool(core);
	console.log('\n🎉 Exact TIFF readout tests passed.\n');
}

/** Runs the strip-decode worker bundle on a Node worker thread. */
const poolWorkers = [];
class BrowserWorker {
	constructor() {
		const { Worker } = require('node:worker_threads');
		const source = `import { parentPort } from 'node:worker_threads';
			globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
			${fs.readFileSync(path.join(root, 'media', 'stripDecodeWorker.bundle.js'), 'utf8')}
			parentPort.on('message', data => self.onmessage({ data }));`;
		this.worker = new Worker(new URL('data:text/javascript;base64,' + Buffer.from(source).toString('base64')));
		this.listeners = new Set();
		this.worker.on('message', data => {
			this.onmessage?.({ data });
			for (const listener of this.listeners) { listener({ data }); }
		});
		this.worker.on('error', error => this.onerror?.(error));
		poolWorkers.push(this.worker);
	}
	postMessage(data, transfer) { this.worker.postMessage(data, transfer); }
	addEventListener(_type, callback) { this.listeners.add(callback); }
	removeEventListener(_type, callback) { this.listeners.delete(callback); }
	terminate() { this.worker.terminate(); }
}

/**
 * Large images decode in the strip pool, range by range. Only the first rows
 * hold values f32 rounds, so some ranges send stored samples and the rest are
 * filled from the carrier; orientation 6 places the ranges as columns.
 */
async function checkStripPool(core) {
	const width = 1600, height = 1300, rowsPerStrip = 20;
	global.Worker = BrowserWorker;
	global.fetch = async url => (String(url).endsWith('.wasm')
		? new Response(fs.readFileSync(wasmBin), { headers: { 'content-type': 'application/wasm' } })
		: new Response(fs.readFileSync(path.join(root, 'media', 'stripDecodeWorker.bundle.js'))));
	global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: WebAssembly.compile(fs.readFileSync(wasmBin)) };
	const { tryStripParallelDecode } = await import(
		path.join(root, 'out', 'media', 'modules', 'strip-parallel-decode.js').replace(/\\/g, '/'));
	const valueOf = {
		int32: i => (i < 200 * width ? 16777217 + i : -(i % 1000)),
		uint32: i => (i < 200 * width ? 4000000001 + i : i % 1000),
		float64: i => (i < 200 * width ? i + 0.1 : i * 0.5),
		exact: i => i * 0.25,
	};
	const formats = { int32: [2, 32], uint32: [1, 32], float64: [3, 64], exact: [3, 64] };
	try {
		for (const [name, [format, bits]] of Object.entries(formats)) {
			for (const orientation of [1, 6]) {
				const values = Array.from({ length: width * height }, (_, i) => valueOf[name](i));
				const buffer = makeTiff({ format, bits, values }, { width, height, rowsPerStrip, orientation });
				const result = await tryStripParallelDecode(buffer, core);
				const label = `${name} pool, orientation ${orientation}`;
				assert.ok(result && result.workers >= 2, `${label}: decoded in the strip pool`);
				const expected = orientation === 6 ? rotate6(values, width, height) : values;
				for (let i = 0; i < expected.length; i++) {
					if (result.data[i] !== Math.fround(expected[i])) { assert.fail(`${label}: carrier ${i} is ${result.data[i]}`); }
				}
				if (name === 'exact') {
					assert.strictEqual(result.exactData, undefined, `${label}: nothing kept when f32 is exact`);
				} else {
					assert.ok(result.exactData, `${label}: stored samples kept`);
					for (let i = 0; i < expected.length; i++) {
						if (result.exactData[i] !== expected[i]) { assert.fail(`${label}: stored ${i} is ${result.exactData[i]}, want ${expected[i]}`); }
					}
				}
				console.log(`✅ ${label}: ${result.workers} workers, ${result.exactData ? 'stored samples assembled' : 'nothing kept'}`);
			}
		}
	} finally {
		await Promise.all(poolWorkers.map(worker => worker.terminate()));
	}
}

main().catch(error => {
	console.error('❌ Exact TIFF readout test failed:');
	console.error(error);
	process.exit(1);
});
