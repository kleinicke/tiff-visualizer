/**
 * The webview bootstrap transfers the file to the decode worker WITHOUT keeping
 * a copy, and relies on the worker to hand its untouched input back as
 * `sourceBuffer` when asked (`returnSource`). TIFF page navigation and every
 * decoder fallback read those bytes afterwards, so they must come back intact,
 * on both the strip-pool route and an ordinary decode, and only when asked.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');

function startWorker() {
	const source = `import { parentPort } from 'node:worker_threads';
		globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
		${fs.readFileSync('media/decodeWorker.bundle.js', 'utf8')}
		parentPort.on('message', data => self.onmessage({ data }));`;
	return new Worker(new URL('data:text/javascript;base64,' + Buffer.from(source).toString('base64')));
}

function request(worker, message, transfer) {
	return new Promise((resolve, reject) => {
		const onMessage = data => {
			const wanted = message.type === 'init' ? data?.type === 'ready' : data?.id === message.id;
			if (!wanted) { return; }
			worker.off('message', onMessage);
			worker.off('error', reject);
			resolve(data);
		};
		worker.on('message', onMessage);
		worker.once('error', reject);
		worker.postMessage(message, transfer);
	});
}

// Two full strips and a shorter final strip. Optional gaps mean that the
// source cannot be viewed directly even though every strip is uncompressed.
function rawStrips(gap, rgb = false) {
	const channels = rgb ? 3 : 1;
	const entries = [
		[256, 4, 1, 4], [257, 4, 1, 5], [258, 3, channels, rgb ? 152 : 8], [259, 3, 1, 1], [262, 3, 1, rgb ? 2 : 1],
		[273, 4, 3, 128], [277, 3, 1, channels], [278, 4, 1, 2], [279, 4, 3, 140],
	];
	const bytes = Buffer.alloc(160 + 20 * channels + 2 * gap);
	if (rgb) { [152, 154, 156].forEach(at => bytes.writeUInt16LE(8, at)); }
	bytes.write('II'); bytes.writeUInt16LE(42, 2); bytes.writeUInt32LE(8, 4);
	bytes.writeUInt16LE(entries.length, 8);
	entries.forEach(([tag, type, count, value], i) => {
		const pos = 10 + i * 12;
		bytes.writeUInt16LE(tag, pos); bytes.writeUInt16LE(type, pos + 2);
		bytes.writeUInt32LE(count, pos + 4); bytes.writeUInt32LE(value, pos + 8);
	});
	[8, 8, 4].forEach((count, i) => {
		count *= channels;
		const offset = 160 + i * (8 * channels + gap);
		bytes.writeUInt32LE(offset, 128 + i * 4);
		bytes.writeUInt32LE(count, 140 + i * 4);
		for (let j = 0; j < count; j++) bytes[offset + j] = 100 + 8 * i + j;
	});
	return bytes;
}

// Four padded tiles stored out of order, with gaps and an odd first offset.
function rawTiles(bits, little, rgb) {
	const channels = rgb ? 3 : 1;
	const size = 16 * 16 * channels * bits / 8;
	const tags = [
		[256, 4, 29], [257, 4, 19], [258, 3, rgb ? 176 : bits, channels], [259, 3, 1],
		[262, 3, rgb ? 2 : 1], [277, 3, channels], [284, 3, 1], [322, 4, 16], [323, 4, 16],
		[324, 4, 184, 4], [325, 4, 200, 4], [339, 3, bits === 32 ? 3 : 1],
	];
	const bytes = Buffer.alloc(217 + 4 * (size + 2));
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
	const u16 = (at, v) => view.setUint16(at, v, little);
	const u32 = (at, v) => view.setUint32(at, v, little);
	bytes.write(little ? 'II' : 'MM');
	u16(2, 42); u32(4, 8); u16(8, tags.length);
	tags.forEach(([tag, type, value, count = 1], i) => {
		const at = 10 + i * 12;
		u16(at, tag); u16(at + 2, type); u32(at + 4, count);
		(type === 3 && count === 1 ? u16 : u32)(at + 8, value);
	});
	for (let c = 0; c < channels; c++) u16(176 + c * 2, bits);
	[3, 1, 0, 2].forEach((physical, i) => {
		const offset = 217 + physical * (size + 2);
		u32(184 + i * 4, offset); u32(200 + i * 4, size);
		for (let j = 0; j < size; j++) bytes[offset + j] = (j * 17 + 3 * i) % 251;
		if (bits === 32) { u32(offset, 0x7fc01234); u32(offset + 4, 0x80000000); }
	});
	return bytes;
}

async function main() {
	const worker = startWorker();
	try {
		const module = await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm'));
		const ready = await request(worker, { type: 'init', tiffWasmModule: module });
		assert.equal(ready.caps?.tiffWasm, true, 'decode worker booted without WASM');

		const cases = [
			// A pool-eligible file: the worker only plans and defers.
			{ file: 'test-samples/strip_pool_rgb8.tif', deferred: true },
			// A small file the worker decodes itself.
			{ file: 'test-samples/pred_ref_f32.tif', deferred: false },
			// A large HDR goes to the page's scanline pool.
			{ file: 'test-samples/hdr_pool_rgb.hdr', deferred: true },
		];
		let id = 1;
		for (const { file, deferred } of cases) {
			const original = new Uint8Array(fs.readFileSync(file));
			for (const returnSource of [true, false]) {
				const buffer = original.slice().buffer;
				const hdr = file.endsWith('.hdr');
				const response = await request(worker, {
					id: id++, format: hdr ? 'hdr' : 'tiff', buffer,
					options: hdr ? { preferParallelHdr: true, returnSource } : { preferParallelTiff: true, returnSource },
				}, [buffer]);
				assert.equal(response.ok, true, `${file}: ${response.error}`);
				assert.equal(!!(hdr ? response.result?.deferToParallelHdr : response.result?.deferToParallelTiff), deferred, `${file}: parallel route`);
				if (!returnSource) {
					assert.equal(response.sourceBuffer, undefined, `${file}: source returned unasked`);
					continue;
				}
				if (hdr) {
					const wasm = await import('../media/wasm/tiff-wasm.js');
					await wasm.default({ module_or_path: module });
					const plan = wasm.hdr_scanline_plan(original);
					assert.deepEqual(response.result.hdrPlan, {
						width: plan.width, height: plan.height, offsets: plan.offsets,
						exposure: plan.exposure, gamma: plan.gamma, allTagsJson: plan.all_tags_json,
					});
					plan.free();
				}
				assert.ok(response.sourceBuffer instanceof ArrayBuffer, `${file}: source not returned`);
				assert.ok(Buffer.from(response.sourceBuffer).equals(Buffer.from(original)), `${file}: returned source differs from the input`);
			}
		}
		// A small page decoded out of a large file asks to be retired once idle,
		// not at once (page stepping keeps a warm worker); a small file neither.
		{
			const original = fs.readFileSync('test-samples/pred_ref_f32.tif');
			for (const padding of [0, 64 * 1024 * 1024]) {
				const bytes = Buffer.concat([original, Buffer.alloc(padding)]);
				const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
				const response = await request(worker, { id: id++, format: 'tiff', buffer, options: {} }, [buffer]);
				assert.equal(response.ok, true, response.error);
				assert.equal(response.retireWorker, false, `padding ${padding}: immediate retire`);
				assert.equal(response.retireWhenIdle, padding > 0, `padding ${padding}: idle retire`);
			}
		}
		// A byte-addressed preview must never assume scattered strips
		// are consecutive. Truncated and sparse blocks stay on the decoder.
		{
			const { nativeTiffLayout } = await import('../out/media/modules/native-tiff.js');
			const plan = {
				compression: 1, predictor: 1, orientation: 1, planar_configuration: 1, little_endian: true,
				bits_per_sample: 8, sample_format: 1, channels: 1, photometric_interpretation: 1,
				width: 4, height: 5, rows_per_strip: 2, offsets: [172, 180, 160], counts: [8, 8, 4],
			};
			assert.equal(nativeTiffLayout(plan, 188), null);
			assert.equal(nativeTiffLayout(plan, 188, true).scattered, true);
			assert.equal(nativeTiffLayout(plan, 187, true), null);
			for (const bad of [{ counts: [8, 0, 4] }, { counts: [8, 7, 4] }, { offsets: [172, -1, 160] }]) {
				assert.equal(nativeTiffLayout({ ...plan, ...bad }, 188, true), null);
			}
		}

		// A valid TIFF may begin its raster between native word boundaries.
		// Include a noncanonical NaN payload, negative zero and a short tail.
		for (const bits of [16, 32]) {
			for (let pad = 1; pad < bits / 8; pad++) {
				const offset = 160 + pad;
				const size = bits / 8;
				const original = Buffer.alloc(offset + 20 * size);
				rawStrips(0).copy(original, 0, 0, 118);
				original.writeUInt32LE(136, 10 + 5 * 12 + 8);
				original.writeUInt32LE(148, 10 + 8 * 12 + 8);
				original.writeUInt16LE(bits, 10 + 2 * 12 + 8);
				original.writeUInt16LE(10, 8);
				const tag = 10 + 9 * 12;
				original.writeUInt16LE(339, tag);
				original.writeUInt16LE(3, tag + 2);
				original.writeUInt32LE(1, tag + 4);
				original.writeUInt16LE(bits === 32 ? 3 : 1, tag + 8);
				[8, 8, 4].forEach((count, i) => {
					original.writeUInt32LE(offset + i * 8 * size, 136 + i * 4);
					original.writeUInt32LE(count * size, 148 + i * 4);
				});
				for (let i = 0; i < 20; i++) {
					if (bits === 16) original.writeUInt16LE(i * 3011, offset + i * size);
					else original.writeUInt32LE([0x7fc01234, 0x80000000, 0x40000000, 0xbf800000][i % 4], offset + i * size);
				}
				const expected = Buffer.from(original.subarray(offset));
				for (const bigEndian of [false, true]) {
					if (bigEndian) {
						original.write('MM');
						original.subarray(2, 4).swap16();
						original.subarray(4, 8).swap32();
						original.subarray(8, 10).swap16();
						for (let pos = 10; pos < 130; pos += 12) {
							const short = original.readUInt16LE(pos + 2) === 3;
							original.subarray(pos, pos + 4).swap16();
							original.subarray(pos + 4, pos + 8).swap32();
							const field = original.subarray(pos + 8, pos + 12);
							if (short) field.swap16(); else field.swap32();
						}
						original.subarray(136, 160).swap32();
						if (bits === 16) original.subarray(offset).swap16();
						else original.subarray(offset).swap32();
					}
					const buffer = Uint8Array.from(original).buffer;
					const response = await request(worker, {
						id: id++, format: 'tiff', buffer, options: { preferParallelTiff: true, returnSource: true },
					}, [buffer]);
					assert.ok(response.ok, response.error);
					assert.match(response.result.decodedWith, bigEndian ? /byte swap/ : /aligned copy/);
					assert.deepEqual(Buffer.from(response.sourceBuffer), original);
					assert.deepEqual(Buffer.from(response.result.data.buffer), expected);
					assert.equal(response.result.rasters[0].buffer, response.result.data.buffer);

					// Move the last strip before the other two. Preserve the
					// original endian order and leave an odd gap after it.
					const reordered = Buffer.alloc(original.length + 3, 0xbb);
					original.copy(reordered, 0, 0, offset);
					original.copy(reordered, offset, offset + 16 * size);
					const first = offset + 4 * size + 3;
					original.copy(reordered, first, offset, offset + 16 * size);
					[first, first + 8 * size, offset].forEach((value, i) => {
						if (bigEndian) reordered.writeUInt32BE(value, 136 + i * 4);
						else reordered.writeUInt32LE(value, 136 + i * 4);
					});
					const input = Uint8Array.from(reordered).buffer;
					const gathered = await request(worker, {
						id: id++, format: 'tiff', buffer: input, options: { preferParallelTiff: true, returnSource: true },
					}, [input]);
					assert.ok(gathered.ok, gathered.error);
					assert.match(gathered.result.decodedWith, /native TIFF strips/);
					assert.deepEqual(Buffer.from(gathered.sourceBuffer), reordered);
					assert.deepEqual(Buffer.from(gathered.result.data.buffer), expected);
					assert.equal(gathered.result.rasters[0].buffer, gathered.result.data.buffer);
				}
			}
		}

		// Keep the complete RGBA raster in its native order on both routes.
		// Alpha extremes must not set the range passed to Auto.
		for (const bits of [8, 16]) {
			const max = 2 ** bits - 1;
			const { bytes } = require('./lib/color-tiff.js').colorTiff({
				bits, channels: 4, width: 699, height: 403,
				sampleAt: (x, y, c) => c === 3 ? (x % 2 ? max : 0) : 33 + (x + y + c) % 127,
			});
			let expected;
			for (const preferParallelTiff of [false, true]) {
				const buffer = bytes.slice().buffer;
				const { ok, result, error, sourceBuffer } = await request(worker, {
					id: id++, format: 'tiff', buffer,
					options: { preferParallelTiff, rangeFormats: ['tiff-int', 'tiff-uint16'], returnSource: true },
				}, [buffer]);
				assert.ok(ok, error);
				assert.deepEqual(new Uint8Array(sourceBuffer), bytes);
				assert.deepEqual(result.rasters, []);
				assert.equal(result.data.length, 699 * 403 * 4);
				if (preferParallelTiff) {
					assert.equal(result.data.buffer, sourceBuffer);
					assert.deepEqual([result.min, result.max], [33, 159]);
					assert.deepEqual(result.data, expected);
				} else { expected = result.data; }
			}
		}

		// Compare worker responses including all metadata and typed samples.
		// Disabling speculative routing forces the ordinary Rust decoder.
		for (const [file, direct, tiled] of [
			['gray16-BE', false, rawTiles(16, false, false)], ['float32-LE', false, rawTiles(32, true, false)],
			['rgb-LE', false, rawTiles(8, true, true)], ['rgb-BE', false, rawTiles(16, false, true)],
			['rgb8', true], ['rgb8-gaps', false], ['gray8', true], ['gray8-gaps', false], ['bigtiff_u16.tif', true],
			['geotiff_utm31n.tif', true], ['pred_ref_f32.tif', true],
			['pred_ref_f16_as_f32.tif', false], ['gray_u32.tif', false],
			['codec_ref_f16.tif', false], ['ome_3ch_z.ome.tif', false],
		]) {
			const original = tiled ?? (/^(gray|rgb)8/.test(file)
				? rawStrips(direct ? 0 : 2, file.startsWith('rgb')) : fs.readFileSync('test-samples/' + file));
			const decode = async (preferParallelTiff, rangeFormats) => {
				const buffer = Uint8Array.from(original).buffer;
				const response = await request(worker, {
					id: id++, format: 'tiff', buffer, options: { preferParallelTiff, rangeFormats, returnSource: true },
				}, [buffer]);
				assert.ok(response.ok, file + ': ' + response.error);
				assert.ok(Buffer.from(response.sourceBuffer).equals(original), file + ': source changed');
				const { decodedWith, decodeTimings, ...result } = response.result;
				if (tiled && preferParallelTiff) assert.match(decodedWith, /native TIFF tiles/);
				if (file.endsWith('-gaps') && preferParallelTiff) assert.match(decodedWith, /native TIFF strips/);
				assert.equal(result.data.buffer === response.sourceBuffer, direct && preferParallelTiff, file + ': storage');
				return result;
			};
			const native = await decode(true);
			const reference = await decode(false);
			assert.deepEqual(native, reference, file);
			if (tiled) assert.deepEqual(Buffer.from(native.data.buffer), Buffer.from(reference.data.buffer), file);
			if (direct || tiled || file.endsWith('-gaps')) {
				const ranged = await decode(true, ['tiff-int', 'tiff-uint16', 'tiff-float', 'tiff-float-gray']);
				let min = Infinity, max = -Infinity;
				for (const v of native.data) {
					if (!Number.isFinite(v)) continue;
					if (v < min) min = v;
					if (v > max) max = v;
				}
				assert.deepEqual(ranged, { ...native, min, max }, file + ': normalized range');
			}
		}
		// A NumPy dataset stays in the worker only while it has slices, arrays,
		// layouts or components to choose; a plain 2D array is released.
		const npy = (shape, dtype = '<f8') => {
			const header = `{'descr': '${dtype}', 'fortran_order': False, 'shape': (${shape.join(', ')}${shape.length === 1 ? ',' : ''}), }`;
			const padded = header.padEnd(Math.ceil((header.length + 11) / 64) * 64 - 11) + '\n';
			const samples = Buffer.alloc(shape.reduce((n, d) => n * d, 1) * 8);
			return Buffer.concat([Buffer.from('\x93NUMPY\x01\x00', 'latin1'), Buffer.from([padded.length & 255, padded.length >> 8]), Buffer.from(padded, 'latin1'), samples]);
		};
		for (const [name, shape, retained] of [['2D', [4, 5], false], ['stack', [3, 4, 5], true]]) {
			const buffer = Uint8Array.from(npy(shape)).buffer;
			const key = `dataset-${name}`;
			const first = await request(worker, { id: id++, format: 'npy', buffer, options: { numpyDataset: true, sourceCacheKey: key } }, [buffer]);
			assert.ok(first.ok, `${name}: ${first.error}`);
			assert.equal(first.result.sourceRetained !== false, retained, `${name}: dataset retention`);
			assert.equal(first.sourceCached, retained, `${name}: reported cache`);
			const again = await request(worker, { id: id++, format: 'npy', buffer: new ArrayBuffer(0), options: { numpyDataset: true, sourceCacheKey: key } });
			assert.equal(again.ok, retained, `${name}: a request without bytes ${retained ? 'reuses' : 'cannot reuse'} the dataset`);
		}
		console.log(`Decode worker returns intact sources for ${cases.length} TIFF and HDR fixtures. TIFF view, strip, tile and fallback checks match Rust. NumPy datasets stay only while navigable.`);
	} finally {
		await worker.terminate();
	}
}

main().catch(error => { console.error(error); process.exitCode = 1; });
