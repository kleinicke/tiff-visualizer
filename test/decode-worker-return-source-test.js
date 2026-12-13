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
				}
			}
		}

		// Compare worker responses including all metadata and typed samples.
		// Disabling speculative routing forces the ordinary Rust decoder.
		for (const [file, direct] of [
			['rgb8', true], ['rgb8-gaps', false], ['gray8', true], ['gray8-gaps', false], ['bigtiff_u16.tif', true],
			['geotiff_utm31n.tif', true], ['pred_ref_f32.tif', true],
			['pred_ref_f16_as_f32.tif', false], ['gray_u32.tif', false],
			['codec_ref_f16.tif', false], ['ome_3ch_z.ome.tif', false],
		]) {
			const original = /^(gray|rgb)8/.test(file) ? rawStrips(direct ? 0 : 2, file.startsWith('rgb')) : fs.readFileSync('test-samples/' + file);
			const decode = async (preferParallelTiff, rangeFormats) => {
				const buffer = Uint8Array.from(original).buffer;
				const response = await request(worker, {
					id: id++, format: 'tiff', buffer, options: { preferParallelTiff, rangeFormats, returnSource: true },
				}, [buffer]);
				assert.ok(response.ok, file + ': ' + response.error);
				assert.ok(Buffer.from(response.sourceBuffer).equals(original), file + ': source changed');
				const { decodedWith, decodeTimings, ...result } = response.result;
				assert.equal(result.data.buffer === response.sourceBuffer, direct && preferParallelTiff, file + ': storage');
				return result;
			};
			const native = await decode(true);
			assert.deepEqual(native, await decode(false), file);
			if (direct) {
				const ranged = await decode(true, ['tiff-int', 'tiff-uint16', 'tiff-float']);
				let min = Infinity, max = -Infinity;
				for (const v of native.data) {
					if (!Number.isFinite(v)) continue;
					if (v < min) min = v;
					if (v > max) max = v;
				}
				assert.deepEqual(ranged, { ...native, min, max }, file + ': normalized range');
			}
		}
		console.log(`Decode worker returns intact sources for ${cases.length} TIFF and HDR fixtures. Eleven TIFF view and fallback checks match Rust.`);
	} finally {
		await worker.terminate();
	}
}

main().catch(error => { console.error(error); process.exitCode = 1; });
