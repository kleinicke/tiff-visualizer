/**
 * Large TIFFs decode while they are still being read. That relies on two
 * claims, both checked here against the real modules:
 *
 * 1. Once the first IFD and every value it points at have arrived (the prefix
 *    `tiffFirstIfdPrefix` computes), the strip plan, the tag metadata and the
 *    preview gate are exactly what the whole file gives, and "single image"
 *    really means one page. Checked on every TIFF in test-samples.
 * 2. Streaming through the strip pool, with bytes arriving in small chunks,
 *    yields the same samples and planes as decoding the complete file, and a
 *    stream that fails midway falls back (returns null) instead of throwing.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const workers = [];
const workerTimes = new Map();
let heldJobs = null;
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
			if (data.id && Number.isFinite(data.ms)) {
				workerTimes.set(this, (workerTimes.get(this) ?? 0) + data.ms);
			}
			this.onmessage?.({ data });
			for (const listener of this.listeners) listener({ data });
		});
		this.worker.on('error', error => this.onerror?.(error));
		workers.push(this.worker);
	}
	postMessage(data, transfer) {
		const send = () => this.worker.postMessage(data, transfer);
		if (heldJobs && data.id) heldJobs.push(send);
		else send();
	}
	addEventListener(_type, callback) { this.listeners.add(callback); }
	removeEventListener(_type, callback) { this.listeners.delete(callback); }
	terminate() { this.worker.terminate(); }
}

/** The bootstrap's stream object, fed `chunk` bytes per tick; `failAt` aborts the read there. */
function makeStream(file, chunk, failAt = Infinity) {
	const bytes = new Uint8Array(file.length);
	const stream = {
		total: file.length, received: 0, bytes, error: null, waiters: [],
		whenAvailable(end) {
			if (this.error) return Promise.reject(this.error);
			if (this.received >= Math.min(end, this.total)) return Promise.resolve();
			return new Promise((resolve, reject) => this.waiters.push({ end, resolve, reject }));
		},
		settle() {
			const pending = this.waiters;
			this.waiters = [];
			for (const waiter of pending) {
				if (this.error) waiter.reject(this.error);
				else if (this.received >= Math.min(waiter.end, this.total)) waiter.resolve();
				else this.waiters.push(waiter);
			}
		},
	};
	const pump = () => {
		if (stream.received >= failAt) { stream.error = new Error('read failed'); stream.settle(); return; }
		const next = Math.min(stream.total, stream.received + chunk);
		bytes.set(file.subarray(stream.received, next), stream.received);
		stream.received = next;
		stream.settle();
		if (next < stream.total) setTimeout(pump, 0);
	};
	setTimeout(pump, 0);
	return stream;
}

/** Chunky Deflate RGB or uncompressed scalar float32 with a short last strip. */
function largeFloatTiff(width, height, scalar = false, gap = 0, level = -1) {
	const channels = scalar ? 1 : 3;
	const zlib = require('node:zlib');
	const rowsPerStrip = 16;
	const strips = [];
	for (let y = 0; y < height; y += rowsPerStrip) {
		const rows = Math.min(rowsPerStrip, height - y);
		const samples = new Float32Array(rows * width * channels);
		for (let i = 0; i < samples.length; i++) { samples[i] = 1 + ((y * width * channels + i) % 251) * 0.5; }
		if (scalar) samples.set([NaN, Infinity, -Infinity, -0, -17]);
		strips.push(scalar ? Buffer.from(samples.buffer) : zlib.deflateSync(Buffer.from(samples.buffer), { level }));
	}
	const tags = [
		[256, 4, 1, width], [257, 4, 1, height], [258, 3, channels, scalar ? 32 : 'bits'], [259, 3, 1, scalar ? 1 : 8], [262, 3, 1, scalar ? 1 : 2],
		[273, 4, strips.length, 'offsets'], [277, 3, 1, channels], [278, 4, 1, rowsPerStrip],
		[279, 4, strips.length, 'counts'], [284, 3, 1, 1], [339, 3, channels, scalar ? 3 : 'format'],
	];
	const ifdSize = 2 + tags.length * 12 + 4;
	const extraStart = 8 + ifdSize;
	const bitsAt = extraStart, formatAt = bitsAt + 6, offsetsAt = formatAt + 6, countsAt = offsetsAt + strips.length * 4;
	let dataAt = countsAt + strips.length * 4;
	const total = dataAt + strips.reduce((sum, strip) => sum + strip.length + gap, 0);
	const out = Buffer.alloc(total);
	out.write('II', 0); out.writeUInt16LE(42, 2); out.writeUInt32LE(8, 4);
	out.writeUInt16LE(tags.length, 8);
	tags.forEach(([tag, type, count, value], i) => {
		const at = 10 + i * 12;
		out.writeUInt16LE(tag, at); out.writeUInt16LE(type, at + 2); out.writeUInt32LE(count, at + 4);
		const pointer = { bits: bitsAt, format: formatAt, offsets: offsetsAt, counts: countsAt }[value];
		if (pointer !== undefined) { out.writeUInt32LE(pointer, at + 8); }
		else if (type === 3) { out.writeUInt16LE(value, at + 8); }
		else { out.writeUInt32LE(value, at + 8); }
	});
	for (let c = 0; c < 3; c++) { out.writeUInt16LE(32, bitsAt + c * 2); out.writeUInt16LE(3, formatAt + c * 2); }
	strips.forEach((strip, i) => {
		out.writeUInt32LE(dataAt, offsetsAt + i * 4);
		out.writeUInt32LE(strip.length, countsAt + i * 4);
		strip.copy(out, dataAt);
		dataAt += strip.length + gap;
	});
	return new Uint8Array(out.buffer, out.byteOffset, out.length);
}

function samePlan(a, b) {
	for (const key of ['width', 'height', 'channels', 'bits_per_sample', 'compression', 'rows_per_strip', 'predictor',
		'sample_format', 'little_endian', 'planar_configuration', 'orientation', 'photometric_interpretation',
		'tile_width', 'tile_length', 'blocks_across', 'blocks_per_unit', 'lerc_additional_compression', 'strip_count']) {
		if (a[key] !== b[key]) return `${key} ${a[key]} != ${b[key]}`;
	}
	if (String(a.offsets) !== String(b.offsets) || String(a.counts) !== String(b.counts)) return 'offsets/counts';
	if (String(a.jpeg_tables) !== String(b.jpeg_tables)) return 'jpeg tables';
	return '';
}

function assertLayout(result, whole, name) {
	for (const [field, tag] of Object.entries({
		rowsPerStrip: 'rows_per_strip', stripCount: 'strip_count', stripByteCountTotal: 'strip_byte_count_total',
		stripByteCountMax: 'strip_byte_count_max', tileWidth: 'tile_width', tileLength: 'tile_length',
		tileCount: 'tile_count', directDecode: 'direct_decode',
	})) {
		assert.equal(result[field], whole[tag], `${name}: ${field}`);
	}
	assert.equal(!!result.mislabeledJpeg, whole.mislabeled_jpeg, `${name}: JPEG colour note`);
}

async function main() {
	global.Worker = BrowserWorker;
	global.fetch = async url => String(url).endsWith('stripDecodeWorker.bundle.js')
		? new Response(fs.readFileSync('media/stripDecodeWorker.bundle.js'))
		: String(url).endsWith('codec-wasm.wasm') ? new Response(fs.readFileSync('media/wasm/codec-wasm.wasm'))
		: nativeFetch(url);
	const module = await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm'));
	global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: Promise.resolve(module) };
	const wasm = await import('../media/wasm/tiff-wasm.js');
	// LERC and LZMA pages decode only in the heavy-codec build.
	const codecWasm = await import('../media/wasm/codec-wasm.js');
	codecWasm.initSync({ module: fs.readFileSync('media/wasm/codec-wasm.wasm') });
	await wasm.default({ module_or_path: module });
	const { tiffFirstIfdPrefix, tiffMetadataBytes, tiffDirectoriesImageFromSource, readResponseAsStream, readSourceStream, decodeTiffStream } = await import('../out/media/modules/tiff-stream-prefix.js');
	const { decodeCompleteTiffStrips, decodeDirectPage, decodeTiffPageStrips, tryStripParallelDecode, tryParallelTiffPreview, tryParallelTiffDetail, tryStreamingStripParallelDecode } = await import('../out/media/modules/strip-parallel-decode.js');

	// 1. Prefix equivalence on every TIFF fixture.
	const tiffs = fs.readdirSync('test-samples').filter(name => /\.tiff?$/i.test(name));
	let single = 0;
	let multi = 0;
	let pagesFromStrips = 0;
	for (const name of tiffs) {
		const file = new Uint8Array(fs.readFileSync(path.join('test-samples', name)));
		const stream = makeStream(file, file.length);
		const prefix = await tiffFirstIfdPrefix(stream);
		if (!prefix) continue;
		const head = file.subarray(0, prefix.needed);
		const metadataBytes = await tiffMetadataBytes(file);
		if (!prefix.singleImage && metadataBytes !== file) {
			// Several directories: every IFD and value packed behind the header.
			// Each directory-only call must answer exactly as from the file.
			multi++;
			assert.ok(metadataBytes.length * 2 <= file.length, `${name}: directory stand-in saves little`);
			// Built from ranged reads alone, the stand-in is the same.
			const ranged = await tiffDirectoriesImageFromSource(file.length,
				async (offset, length) => file.slice(offset, offset + length));
			assert.deepEqual(ranged, metadataBytes, `${name}: directory stand-in from ranged reads`);
			const answer = (call, bytes) => { try { return JSON.stringify(call(bytes), (key, value) => ArrayBuffer.isView(value) ? Array.from(value) : typeof value === 'bigint' ? String(value) : value); } catch (error) { return `error ${error}`; } };
			const fields = result => result && typeof result === 'object'
				? Object.fromEntries(Object.getOwnPropertyNames(Object.getPrototypeOf(result))
					.filter(key => key !== 'constructor' && key !== 'free' && !/^(take|copy)_/.test(key) && typeof result[key] !== 'function')
					.map(key => [key, result[key]]))
				: result;
			for (const call of ['tiff_page_count', 'tiff_page_directory', 'tiff_preview_reduction', 'tiff_preview_header', 'tiff_float_strip_plan', 'tiff_strip_metadata']) {
				assert.equal(answer(bytes => fields(wasm[call](bytes)), metadataBytes), answer(bytes => fields(wasm[call](bytes)), file), `${name}: ${call} from the directory stand-in`);
			}
			// Every page (up to eight) can be planned and tagged from the stand-in,
			// and a page decoded from its own blocks matches the whole-file decode.
			const pageCount = Math.min(wasm.tiff_page_count(file), 8);
			for (let page = 0; page < pageCount; page++) {
				for (const call of ['tiff_float_strip_plan_page', 'tiff_strip_metadata_page']) {
					assert.equal(answer(bytes => fields(wasm[call](bytes, page)), metadataBytes), answer(bytes => fields(wasm[call](bytes, page)), file), `${name}: ${call} ${page} from the directory stand-in`);
				}
				const decoded = await decodeTiffPageStrips(file.slice().buffer, metadataBytes, wasm, page);
				if (!decoded) continue;
				pagesFromStrips++;
				const whole = codecWasm.decode_tiff_page(file, page);
				// A page decoded by one worker leaves its range to the viewer,
				// except in LERC and LZMA: those have the whole-file decode's.
				if (decoded.workers === 1) {
					const range = [34887, 34925].includes(decoded.compression) ? [whole.min_value, whole.max_value] : [NaN, NaN];
					assert.deepEqual([decoded.min, decoded.max], range, `${name}: page ${page} range`);
				}
				assert.equal(decoded.pageIndex ?? page, page, `${name}: page ${page} index`);
				assert.equal(decoded.pageCount, wasm.tiff_page_count(file), `${name}: page ${page} count`);
				assert.equal(decoded.allTagsJson, whole.all_tags_json, `${name}: page ${page} tags`);
				assertLayout(decoded, whole, `${name}: page ${page}`);
				const samples = decoded.data instanceof Float32Array ? decoded.data : Float32Array.from(decoded.data);
				assert.ok(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).equals(Buffer.from(whole.take_data_as_f32().buffer)), `${name}: page ${page} samples`);
				whole.free();
			}
		}
		else if (!prefix.singleImage) { assert.strictEqual(metadataBytes, file); }
		else { assert.ok(metadataBytes.length <= prefix.needed); }
		if (prefix.singleImage) {
			single++;
			let pages = 1;
			try { pages = wasm.tiff_page_count(file); } catch { /* unreadable: not a single-image claim to check */ }
			assert.equal(pages, 1, `${name}: prefix says single image, file has ${pages} pages`);
		}
		let full = null;
		try { full = wasm.tiff_float_strip_plan(file); } catch { /* no plan */ }
		let partial = null;
		try { partial = wasm.tiff_float_strip_plan(head); } catch { /* no plan */ }
		assert.equal(!!partial, !!full, `${name}: plan from prefix ${partial ? 'exists' : 'missing'}, from file ${full ? 'exists' : 'missing'}`);
		if (full) {
			const difference = samePlan(partial, full);
			assert.equal(difference, '', `${name}: plan differs (${difference})`);
		}
		const metadata = bytes => { try { const m = wasm.tiff_strip_metadata(bytes); return JSON.stringify([m.page_count, m.photometric_interpretation, m.all_tags_json, m.ome_xml, m.geo_json, m.page_directory_json]); } catch (error) { return 'error'; } };
		if (prefix.singleImage) {
			assert.equal(metadata(metadataBytes), metadata(file), name + ': compact tags');
			assert.equal(wasm.tiff_preview_reduction(metadataBytes), wasm.tiff_preview_reduction(file), name + ': compact preview gate');
			assert.equal(metadata(head), metadata(file), `${name}: metadata from prefix differs`);
			assert.equal(wasm.tiff_preview_reduction(head), wasm.tiff_preview_reduction(file), `${name}: preview gate differs`);
		}
	}
	assert.ok(single >= 50, `only ${single} single-image fixtures; the walker rejects too much`);
	assert.ok(multi >= 5, `only ${multi} multi-image fixtures packed their directories`);
	assert.ok(pagesFromStrips >= 5, `only ${pagesFromStrips} pages decoded from their own strips`);
	// One worker unit can hold several physical strips or tiles. The page
	// metadata must still match the whole decoder, including JPEG warnings.
	for (const name of ['shapes_lzw_planar.tif', 'shapes_lzw_tiled_planar.tif', 'jpeg_ycbcr_tagged_rgb.tif']) {
		const bytes = new Uint8Array(fs.readFileSync(path.join('test-samples', name)));
		const result = await decodeTiffPageStrips(bytes.buffer, bytes, wasm, 0);
		assert.ok(result?.workers, name);
		const whole = wasm.decode_tiff(bytes);
		try { assertLayout(result, whole, name); } finally { whole.free(); }
	}
	{
		// A directory chain that loops back is not packed: the file goes as it is.
		const file = Buffer.from(fs.readFileSync('test-samples/ome_3ch_z.ome.tif'));
		const first = file.readUInt32LE(4);
		let last = first;
		for (let next = first; next; next = file.readUInt32LE(next + 2 + file.readUInt16LE(next) * 12)) { last = next; }
		const looped = Buffer.from(file);
		looped.writeUInt32LE(first, last + 2 + looped.readUInt16LE(last) * 12);
		const bytes = new Uint8Array(looped.buffer, looped.byteOffset, looped.length);
		assert.strictEqual(await tiffMetadataBytes(bytes), bytes);
	}

	// Direct reads use the offsets from a rebuilt IFD. Check the original file
	// bytes, including a short last strip, rather than only the output size.
	{
		const { RangedTiff } = await import('../out/media/modules/ranged-tiff.js');
		const { MemoryByteSource } = await import('../out/media/modules/tiff-byte-source.js');
		for (const scalar of [true, false]) {
			// A stored Deflate stream is large enough to exercise multiple workers.
			const file = largeFloatTiff(2048, 1025, scalar, 0, 0);
			const reads = [];
			class Source extends MemoryByteSource {
				async fetch(slices) {
					const [buffer] = await super.fetch(slices);
					reads.push({ ...slices[0], buffer });
					if (reads.length === 1) { await new Promise(resolve => setTimeout(resolve, 10)); }
					return [buffer];
				}
			}
			const source = new Source(file.buffer);
			const tiff = await RangedTiff.open(source, wasm);
			const { direct, assemble } = await tiff.prepare(0, null);
			assert.ok(direct);
			reads.length = 0;
			const result = await decodeDirectPage(direct, wasm);
			assert.ok(result);
			if (scalar) {
				assert.equal(reads.length, 1);
				assert.strictEqual(result.data.buffer, reads[0].buffer);
			} else {
				assert.ok(reads.length > 1);
				assert.ok(result.workers > 1);
			}
			let next = file.length - (direct.total - direct.header.length);
			for (const { offset, length } of reads.sort((a, b) => a.offset - b.offset)) {
				assert.equal(offset, next);
				next += length;
			}
			assert.equal(next, file.byteLength);
			const { bytes } = await assemble();
			const reference = await decodeTiffPageStrips(bytes.buffer, bytes, wasm, 0);
			assert.ok(Buffer.from(result.data.buffer, result.data.byteOffset, result.data.byteLength)
				.equals(Buffer.from(reference.data.buffer, reference.data.byteOffset, reference.data.byteLength)));
			assert.equal(result.allTagsJson, reference.allTagsJson);
			assert.deepEqual([result.min, result.max], [reference.min, reference.max]);
			assert.equal((await tiff.prepare(0, { x: 0, y: 0, width: 5, height: 2 })).direct, undefined);
			const stop = new AbortController();
			const cancelled = await tiff.prepare(0, null, stop.signal);
			stop.abort();
			await assert.rejects(decodeDirectPage(cancelled.direct, wasm), { name: 'AbortError' });
			source.fetch = async () => [new ArrayBuffer(4)];
			await assert.rejects(decodeDirectPage(direct, wasm), /ends early/);
			await tiff.close();
		}
		const padded = largeFloatTiff(2048, 1025, true, 4);
		const tiff = await RangedTiff.open(new MemoryByteSource(padded.buffer), wasm);
		assert.equal((await tiff.prepare(0, null)).direct, undefined);
		await tiff.close();
	}

	// Move a real float image's IFD and its two strip tables after the
	// pixels, as libtiff does. Only the metadata pointers should relocate.
	{
		const file = largeFloatTiff(2048, 1025, true);
		const plan = wasm.tiff_float_strip_plan(file);
		const first = plan.offsets[0];
		const end = 8 + file.length - first;
		const tail = Buffer.concat([file.subarray(0, 8), file.subarray(first), file.subarray(8, first)]);
		tail.writeUInt32LE(end, 4);
		for (const tagIndex of [5, 8]) {
			const pointer = end + 2 + tagIndex * 12 + 8;
			tail.writeUInt32LE(tail.readUInt32LE(pointer) + end - 8, pointer);
		}
		const table = tail.readUInt32LE(end + 2 + 5 * 12 + 8);
		plan.offsets.forEach((offset, i) => tail.writeUInt32LE(offset - first + 8, table + i * 4));
		const original = Buffer.from(tail);
		const compact = await tiffMetadataBytes(tail);
		assert.equal(compact.length, first);
		assert.equal(samePlan(wasm.tiff_float_strip_plan(compact), wasm.tiff_float_strip_plan(tail)), '');
		assert.equal(wasm.tiff_strip_metadata(compact).all_tags_json, wasm.tiff_strip_metadata(tail).all_tags_json);
		assert.ok(tail.equals(original));
		const stream = makeStream(tail, 524288);
		assert.equal(await tryStreamingStripParallelDecode(stream, wasm), null,
			'aligned float strips must wait for stable ownership');
		const result = await decodeCompleteTiffStrips(stream.bytes.buffer, compact, wasm);
		assert.strictEqual(result.data.buffer, stream.bytes.buffer);
		assert.deepEqual(result.data, wasm.decode_tiff(file).take_data_as_f32());
		// Explicit pool callers still receive a complete and identical decode.
		const pooled = await tryStripParallelDecode(stream.bytes.buffer, wasm);
		assert.deepEqual(pooled.data, result.data);
		// Nested Exif/GPS pointers can lead outside the IFD prefix. Preserve
		// the entire source instead of silently omitting those subdirectories.
		for (const tag of [34665, 34853]) {
			tail.writeUInt16LE(tag, end + 2 + 9 * 12);
			assert.strictEqual(await tiffMetadataBytes(tail), tail);
		}
	}

	// Contiguous big-endian data needs a stable source and a separate
	// native result. Compare across the conversion chunk boundary.
	{
		const { bytes, sample, width, height } = require('./lib/wide-tiff').wideTiff(16, false, false, 1023, 333);
		const original = Uint8Array.from(bytes);
		const result = await decodeCompleteTiffStrips(original.buffer, original, wasm);
		assert.equal(result.decodedWith, 'TIFF byte swap');
		assert.deepEqual(original, Uint8Array.from(bytes));
		assert.deepEqual(result.data, Uint16Array.from({ length: width * height }, (_, i) => sample(i % width, Math.floor(i / width))));
	}

	// Packed float bands must preserve the exact samples (including signed
	// zero) and exclude NaN and infinities from the display range.
	{
		// Leave gaps between strips so this still exercises the stream pool.
		const raw = largeFloatTiff(2048, 1025, true, 2);
		const decoded = wasm.decode_tiff(raw);
		const expected = decoded.take_data_as_f32();
		decoded.free();
		const result = await tryStreamingStripParallelDecode(makeStream(raw, 524288), wasm, () => {});
		assert.ok(result?.strips);
		assert.deepEqual(result.strips.data, expected);
		assert.deepEqual([result.strips.min, result.strips.max], [-17, 126]);
		// All strips can precede a large trailer. The host checks for
		// same-size replacements before it sends the final piece, even
		// when the decoder never reads the trailer itself.
		const padded = new Uint8Array(raw.length + 1024 * 1024);
		padded.set(raw);
		const changed = {
			bytes: padded, total: padded.length, received: raw.length, error: null,
			async whenAvailable(end) {
				if (end > this.received) { throw new Error('the file changed while it was read'); }
			},
		};
		const stale = await tryStreamingStripParallelDecode(changed, wasm, () => {});
		assert.ok(!stale, 'a failed final chunk invalidates an already decoded raster');
		const bootstrap = makeStream(raw, 524288);
		bootstrap.nativeWorker = true;
		assert.equal(await tryStreamingStripParallelDecode(bootstrap, wasm), null);
		await bootstrap.whenAvailable(raw.length);
		const native = await decodeCompleteTiffStrips(bootstrap.bytes.buffer, bootstrap.bytes, wasm);
		assert.equal(native.decodedWith, 'native TIFF strips');
		assert.deepEqual(native.data, expected);
	}

	// 2. Streamed decode equals the whole-file decode.
	const cases = ['test-samples/strip_pool_rgb8.tif', 'test-samples/strip_pool_rgb16_orient3.tif', 'test-samples/strip_pool_rgbf32.tif', 'test-samples/strip_pool_rgb8_orient6.tif'];
	for (const file of cases) {
		const bytes = new Uint8Array(fs.readFileSync(file));
		const reference = await tryStripParallelDecode(bytes.slice().buffer, wasm);
		assert.ok(reference, `${file}: whole-file pool decode declined`);
		let released = 0;
		workerTimes.clear();
		const streamed = (await tryStreamingStripParallelDecode(makeStream(bytes, 4096), wasm, () => { released++; }))?.strips;
		assert.ok(streamed, `${file}: streaming decode declined`);
		assert.equal(streamed.workers, workerTimes.size, `${file}: count workers, not jobs`);
		assert.equal(streamed.timings.find(t => t.name === 'strip-slowest-worker').durationMs,
			Math.max(...workerTimes.values()), `${file}: total decode time of the busiest worker`);
		assert.ok(released >= 1, `${file}: stream never released`);
		assert.ok(Buffer.from(streamed.data.buffer).equals(Buffer.from(reference.data.buffer)), `${file}: streamed samples differ`);
		if (file.includes('rgb8') || file.includes('rgb16')) {
			assert.equal(streamed.planes, undefined, 'integer RGB should use one interleaved buffer');
		}
		assert.equal(streamed.planes?.length, reference.planes?.length, `${file}: plane count`);
		for (let c = 0; c < (reference.planes?.length || 0); c++) {
			assert.ok(Buffer.from(streamed.planes[c].buffer).equals(Buffer.from(reference.planes[c].buffer)), `${file}: plane ${c} differs`);
		}
		assert.equal(streamed.min, reference.min, `${file}: min`);
		assert.equal(streamed.max, reference.max, `${file}: max`);
		assert.equal(streamed.allTagsJson, reference.allTagsJson, `${file}: tags`);
		const whole = wasm.decode_tiff(bytes);
		try { assertLayout(streamed, whole, file); } finally { whole.free(); }
	}
	// A large decode used to retire every worker while a subsequent open
	// still had outstanding requests. Hold the second file's jobs until
	// retirement would have killed them, then verify every sample arrives.
	{
		const large = largeFloatTiff(4096, 4096, true);
		const next = new Uint8Array(fs.readFileSync(cases[0]));
		const reference = await tryStripParallelDecode(next.buffer, wasm);
		let pending;
		const first = await tryStripParallelDecode(large.buffer, wasm, undefined, () => {
			queueMicrotask(() => {
				heldJobs = [];
				pending = tryStripParallelDecode(next.buffer, wasm);
			});
		});
		assert.ok(first && heldJobs?.length, 'opens must overlap');
		const jobs = heldJobs;
		heldJobs = null;
		for (const send of jobs) send();
		let timeout;
		try {
			const result = await Promise.race([pending, new Promise((_, reject) => {
				timeout = setTimeout(() => reject(new Error('pool abandoned the second open')), 5000);
			})]);
			assert.deepEqual(result.data, reference.data);
		} finally { clearTimeout(timeout); }
	}
	// Exact detail strips must use the module that supports their codec.
	// A full-source fallback into the core build cannot decode LZMA.
	{
		const heavy = await import('../media/wasm/codec-wasm.js');
		await heavy.default({ module_or_path: fs.readFileSync('media/wasm/codec-wasm.wasm') });
		for (const file of ['pred_ref_f32.tif', 'lzma_pred3_f32.tif', 'lerc_tiled_f32.tif', 'zstd_tiled_f32.tif']) {
			const bytes = new Uint8Array(fs.readFileSync('test-samples/' + file));
			const decoded = heavy.decode_tiff_fast(bytes);
			const rect = { x: 0, y: 0, width: decoded.width, height: decoded.height };
			const expected = decoded.take_data_as_f32();
			decoded.free();
			const result = await tryParallelTiffDetail(bytes.buffer, wasm, rect);
			if (file.includes('tiled')) {
				assert.equal(result, null, 'cross-tile requests use the general region decoder');
			} else {
				assert.deepEqual(result?.data, expected, file + ': full strip detail must equal whole-image decode');
			}
			const crop = { x: rect.width - 7, y: rect.height - 3, width: 7, height: 3 };
			const cropped = await tryParallelTiffDetail(bytes.buffer, wasm, crop);
			const values = expected.filter((_, i) => i % rect.width >= crop.x && Math.floor(i / rect.width) >= crop.y);
			assert.deepEqual(cropped?.data, values, file + ': cropped bottom right');
			const pick = await tryParallelTiffDetail(bytes.buffer, wasm, { x: 3, y: 5, width: 1, height: 1 });
			assert.deepEqual(pick?.data, Float32Array.of(expected[5 * rect.width + 3]), file + ': exact single pixel');
			assert.equal(await tryParallelTiffDetail(bytes.buffer, wasm, rect, AbortSignal.abort()), null);
		}
	}

	// A TIFF too large to display whole streams into its bounded preview.
	{
		const file = 'test-samples/large/preview_pool_f32.tif';
		const bytes = new Uint8Array(fs.readFileSync(file));
		const reference = await tryParallelTiffPreview(bytes.slice().buffer, wasm);
		assert.ok(reference, `${file}: preview pool declined`);
		let released = 0;
		workerTimes.clear();
		const streamed = (await tryStreamingStripParallelDecode(makeStream(bytes, 2048), wasm, () => { released++; }))?.preview;
		assert.ok(streamed, `${file}: streamed preview declined`);
		assert.equal(streamed.decodedWith, `wasm (bounded preview, ${workerTimes.size} workers)`);
		assert.equal(streamed.decodeTimings.find(t => t.name === 'preview-slowest-worker').durationMs,
			Math.max(...workerTimes.values()), `${file}: total preview time of the busiest worker`);
		assert.ok(released >= 1, `${file}: stream never released`);
		assert.ok(Buffer.from(streamed.data.buffer).equals(Buffer.from(reference.data.buffer)), `${file}: streamed preview differs`);
		for (const key of ['width', 'height', 'min', 'max', 'pageIndex', 'pageCount', 'pageDirectoryJson', 'allTagsJson']) {
			assert.ok(Object.is(streamed[key], reference[key]), `${file}: ${key} differs`);
		}
	}
	const bytes = new Uint8Array(fs.readFileSync(cases[0]));
	let released = 0;
	const failed = await tryStreamingStripParallelDecode(makeStream(bytes, 2048, bytes.length >> 1), wasm, () => { released++; });
	assert.equal(failed, null, 'a failed read must fall back, not produce pixels');
	assert.ok(released >= 1, 'a failed read must still release the stream');
	// 3. The standalone viewer's reader: a response body, in uneven chunks.
	const body = (file, chunk, length = file.length) => {
		let at = 0;
		return new ReadableStream({
			async pull(controller) {
				await new Promise(resolve => setTimeout(resolve, 0));
				if (at >= length) { controller.close(); return; }
				const next = Math.min(length, at + chunk);
				controller.enqueue(file.slice(at, next));
				at = next;
			},
		});
	};
	for (const file of cases) {
		const bytes = new Uint8Array(fs.readFileSync(file));
		const reference = await tryStripParallelDecode(bytes.slice().buffer, wasm);
		const read = readResponseAsStream(body(bytes, 3001), bytes.length);
		const streamed = (await tryStreamingStripParallelDecode(read.stream, wasm, () => {}))?.strips;
		assert.ok(streamed, `${file}: response-stream decode declined`);
		assert.ok(Buffer.from(streamed.data.buffer).equals(Buffer.from(reference.data.buffer)), `${file}: response-streamed samples differ`);
		assert.ok(Buffer.from(await read.done).equals(Buffer.from(bytes)), `${file}: response-streamed source differs`);
	}
	// A decoded image large enough that its pages are committed between
	// chunks, while copies land: slices already copied into must keep their samples.
	{
		const bytes = largeFloatTiff(2048, 2048);
		const reference = await tryStripParallelDecode(bytes.slice().buffer, wasm);
		assert.ok(reference, 'large: whole-file pool decode declined');
		const read = readResponseAsStream(body(bytes, 16384), bytes.length);
		const streamed = (await tryStreamingStripParallelDecode(read.stream, wasm, () => {}))?.strips;
		assert.ok(streamed, 'large: response-stream decode declined');
		assert.ok(Buffer.from(streamed.data.buffer).equals(Buffer.from(reference.data.buffer)), 'large: streamed samples differ');
		for (let c = 0; c < 3; c++) {
			assert.ok(Buffer.from(streamed.planes[c].buffer).equals(Buffer.from(reference.planes[c].buffer)), `large: plane ${c} differs`);
		}
	}
	{
		// The body can fail before the decoder is ready. Ensure the caller
		// receives the failure without having to await the decoder first.
		let release;
		const blocked = new Promise(resolve => { release = resolve; });
		const broken = decodeTiffStream(readResponseAsStream(new ReadableStream({ start(c) { c.close(); } }), 8), () => blocked);
		try {
			await assert.rejects(Promise.race([broken, new Promise(resolve => setImmediate(resolve))]), /shrank/);
		} finally { release(); }

		const result = await decodeTiffStream(readResponseAsStream(body(bytes, 3001), bytes.length), async stream => {
			await stream.whenAvailable(bytes.length);
			await new Promise(resolve => setTimeout(resolve, 12));
			return 'decoded';
		});
		assert.equal(result.decoded, 'decoded');
		assert.deepEqual(new Uint8Array(result.buffer), bytes);
		assert.ok(result.decodeTailMs >= 5, 'decode work after the final byte belongs to the decode phase');
		const short = readResponseAsStream(body(bytes, 3001, bytes.length >> 1), bytes.length);
		assert.equal(await tryStreamingStripParallelDecode(short.stream, wasm, () => {}), null, 'a truncated body must fall back');
		await assert.rejects(short.done, /shrank/, 'a truncated body must fail the read');
		const long = readResponseAsStream(body(bytes, 3001), bytes.length - 1);
		await assert.rejects(long.done, /grew/, 'a longer body must fail the read');

		// Blob and fetch bodies are byte streams: those are read into one
		// recycled scratch buffer instead of a fresh chunk per read, with the
		// same result and the same short/long checks.
		const byteBody = (file, chunk, length = file.length) => {
			let at = 0;
			return new ReadableStream({
				type: 'bytes',
				async pull(controller) {
					await new Promise(resolve => setTimeout(resolve, 0));
					const request = controller.byobRequest;
					assert.ok(request, 'a byte stream must be read through a BYOB request');
					if (at >= length) { controller.close(); request.respond(0); return; }
					const next = Math.min(length, at + chunk, at + request.view.byteLength);
					new Uint8Array(request.view.buffer, request.view.byteOffset).set(file.subarray(at, next));
					request.respond(next - at);
					at = next;
				},
			});
		};
		const viaBytes = await readResponseAsStream(byteBody(bytes, 3001), bytes.length).done;
		assert.deepEqual(new Uint8Array(viaBytes), bytes, 'a byte-stream read must return the file');
		const big = largeFloatTiff(512, 512);
		const viaLarge = await readResponseAsStream(byteBody(big, 1 << 22), big.length).done;
		assert.deepEqual(new Uint8Array(viaLarge), big, 'reads larger than the scratch buffer must be split');
		await assert.rejects(readResponseAsStream(byteBody(bytes, 3001, bytes.length >> 1), bytes.length).done, /shrank/);
		await assert.rejects(readResponseAsStream(byteBody(bytes, 3001), bytes.length - 1).done, /grew/);
	}
	// A later range may finish before the header. Never expose a gap to
	// strip decoders, even when a single chunk completes multiple ranges.
	{
		const parts = [];
		const source = {
			size: 11,
			stream(start, length) {
				return new ReadableStream({ start(c) { parts.push({ start, length, c }); } });
			},
		};
		const read = readSourceStream(source, 3);
		assert.deepEqual(parts.map(({ start, length }) => [start, length]), [[0, 3], [3, 4], [7, 4]]);
		const input = Uint8Array.from({ length: 11 }, (_, i) => i + 1);
		for (const { start, length, c } of parts.slice(1).reverse()) {
			c.enqueue(input.slice(start, start + length));
			c.close();
		}
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(read.stream.received, 0);
		const first = parts[0].c;
		first.enqueue(input.slice(0, 2));
		await read.stream.whenAvailable(2);
		assert.equal(read.stream.received, 2);
		first.enqueue(input.slice(2, 3));
		first.close();
		await read.stream.whenAvailable(11);
		assert.deepEqual(new Uint8Array(await read.done), input);
	}
	for (const failure of ['shrank', 'grew', 'abort']) {
		const cancelled = [];
		const controller = new AbortController();
		const read = readSourceStream({
			size: 8,
			stream(start, length) {
				return new ReadableStream({
					start(c) {
						if (start === 0 || failure === 'abort') { return; }
						c.enqueue(new Uint8Array(length + (failure === 'grew' ? 1 : -1)));
						c.close();
					},
					cancel() { cancelled.push(start); },
				});
			},
		}, 2, controller.signal);
		const expected = new RegExp(failure, 'i');
		const checks = [read.done, read.stream.whenAvailable(1)].map(pending => assert.rejects(pending, expected));
		if (failure === 'abort') { controller.abort(); }
		await Promise.all(checks);
		assert.ok(cancelled.includes(0), 'failed range must cancel its blocked sibling');
		if (failure === 'abort') { assert.ok(cancelled.includes(4)); }
	}
	// JetBrains can start a version-checked transfer before the viewer is
	// ready. Only the matching selection may consume it, exactly once.
	{
		const { startSelectedTiff, takeSelectedTiff, selectFile } = await import('../out/media/modules/selected-file.js');
		const savedFetch = global.fetch;
		const url = 'http://127.0.0.1/selected/source';
		const tag = '"revision"';
		let calls = 0, signal;
		try {
			global.fetch = async (uri, opts) => {
				calls++;
				signal = opts.signal;
				assert.equal(uri, url);
				assert.equal(opts.headers['If-Match'], tag);
				return new Response(Uint8Array.of(42, 43), { headers: { ETag: tag, 'Content-Length': '2' } });
			};
			startSelectedTiff(url, 256 * 1024 * 1024 + 1, tag);
			startSelectedTiff(url, 2, undefined);
			assert.equal(calls, 0, 'large and unversioned selections stay on the ordinary path');
			startSelectedTiff(url, 2, tag);
			assert.equal(takeSelectedTiff('blob:unrelated'), undefined);
			const read = await takeSelectedTiff(url);
			assert.deepEqual(new Uint8Array(await read.done), Uint8Array.of(42, 43));
			assert.equal(takeSelectedTiff(url), undefined);
			assert.equal(calls, 1);
			startSelectedTiff(url, 2, tag);
			selectFile();
			assert.equal(signal.aborted, true);
			assert.equal(takeSelectedTiff(url), undefined);
			startSelectedTiff(url, 2, tag);
			const load = new AbortController();
			await takeSelectedTiff(url, load.signal);
			load.abort();
			assert.equal(signal.aborted, true, 'the active viewer cancels the adopted request');
			global.fetch = async () => new Response(Uint8Array.of(0, 0),
				{ headers: { ETag: '"changed"', 'Content-Length': '2' } });
			startSelectedTiff(url, 2, tag);
			await assert.rejects(takeSelectedTiff(url), /changed/);
		} finally { selectFile(); global.fetch = savedFetch; }
	}
	// A successful streamed decode skips the bootstrap worker transfer.
	// Release the stream's reference when claimed, without detaching the
	// source still used for page navigation, fallback and native views.
	{
		const { DecodeWorkerClient } = await import('../out/media/modules/decode-worker-client.js');
		const saved = global.__tiffVisualizerDecoderWarmup;
		try {
			for (const mode of ['complete', 'pending', 'failed', 'aborted']) {
				const src = 'blob:streamed-tiff';
				const stream = { bytes: Uint8Array.of(42) };
				let finish;
				const source = new Promise((resolve, reject) => {
					finish = () => {
						if (mode === 'failed') { reject(new Error('read failed')); return; }
						stream.bytes = Uint8Array.of(42, 43);
						resolve(stream.bytes.buffer);
					};
				});
				global.__tiffVisualizerDecoderWarmup = {
					imageSourceUri: src, imageStream: stream, imageBufferPromise: source, speculativeFormat: 'tiff',
					speculativeDecodePromise: source.then(sourceBuffer => ({ ok: true, sourceBuffer })),
				};
				if (mode === 'complete') { finish(); }
				assert.equal(await DecodeWorkerClient.takeSpeculativeDecode('blob:unrelated', undefined, 'tiff'), null);
				assert.ok(stream.bytes);
				const load = new AbortController();
				const pending = DecodeWorkerClient.takeSpeculativeDecode(src, load.signal, 'tiff');
				if (mode === 'aborted') { load.abort(); }
				if (mode !== 'complete') { finish(); }
				if (mode === 'failed') { assert.equal(await pending, null); }
				else if (mode === 'aborted') { await assert.rejects(pending, { name: 'AbortError' }); }
				else { assert.deepEqual(new Uint8Array((await pending).sourceBuffer), Uint8Array.of(42, 43)); }
				assert.equal(stream.bytes, null, `${mode}: the bootstrap must not pin the file`);
			}
		} finally { global.__tiffVisualizerDecoderWarmup = saved; }
	}
	// A rejected prefetch must not turn into a successful read of a
	// different file revision when the viewer retries the same URL.
	{
		const { startSelectedSource, selectFile, fetchSource } = await import('../out/media/modules/selected-file.js');
		const { DecodeWorkerClient } = await import('../out/media/modules/decode-worker-client.js');
		const { PngProcessor } = await import('../out/media/modules/png-processor.js');
		const savedFetch = global.fetch, location = global.location;
		global.location = new URL('http://127.0.0.1/selected/image/index.html?host=jetbrains');
		const url = new URL('../source', global.location).href;
		const tag = '"original"';
		try {
			const calls = [];
			global.fetch = async (uri, opts) => {
				assert.equal(uri, url);
				const match = new Headers(opts.headers).get('If-Match');
				calls.push(match);
				return match === tag ? new Response(null, { status: 412 })
					: new Response(Uint8Array.of(9, 8), { headers: { ETag: '"changed"', 'Content-Length': '2' } });
			};
			startSelectedSource(url, 2, 'pfm', tag);
			selectFile(url, undefined, 2, tag);
			await assert.rejects(DecodeWorkerClient.fetchArrayBuffer(url, undefined, 'pfm'), /changed/);
			assert.deepEqual(calls, [tag, tag]);
			const png = new PngProcessor({ settings: {} }, { postMessage() {} });
			png._processWithNativeAPI = async () => assert.fail('unversioned native retry');
			await assert.rejects(png.load(url), /changed/);
			assert.deepEqual(calls, [tag, tag, tag]);
			global.fetch = async () => new Response(Uint8Array.of(9, 8),
				{ headers: { ETag: '"changed"', 'Content-Length': '2' } });
			await assert.rejects(fetchSource(url), /changed/);
			selectFile(url, undefined, 2, '"changed"');
			assert.deepEqual(new Uint8Array(await (await fetchSource(url)).arrayBuffer()), Uint8Array.of(9, 8));
			selectFile();
			global.fetch = async (uri, opts) => {
				assert.equal(opts.headers, undefined, 'ordinary sources have no IDE headers');
				return new Response('ordinary');
			};
			assert.equal(await (await fetchSource(url)).text(), 'ordinary');
		} finally {
			selectFile();
			global.fetch = savedFetch;
			if (location === undefined) delete global.location;
			else global.location = location;
		}
	}
	// Early whole-file reads belong to one selection. Once adopted,
	// neither the expiry callback nor the load signal may retain its bytes.
	{
		const { getEventListeners } = require('node:events');
		const { startSelectedSource, takeSelectedSource, selectFile, selectedSourceReadStarted } =
			await import('../out/media/modules/selected-file.js');
		const url = 'http://127.0.0.1/selected/source';
		const tag = '"revision"';
		const savedFetch = global.fetch, schedule = global.setTimeout, cancel = global.clearTimeout;
		const timers = new Set();
		try {
			global.setTimeout = (fn, delay, ...args) => {
				if (delay !== 60_000) { return schedule(fn, delay, ...args); }
				timers.add(fn);
				return fn;
			};
			global.clearTimeout = id => { if (!timers.delete(id)) { cancel(id); } };
			global.fetch = async () => new Response(Uint8Array.of(42, 43),
				{ headers: { ETag: tag, 'Content-Length': '2' } });
			for (const completed of [false, true]) {
				const load = new AbortController();
				startSelectedSource(url, 2, 'exr', tag);
				if (completed) { await new Promise(resolve => setImmediate(resolve)); }
				assert.equal(timers.size, completed ? 1 : 0);
				assert.equal(takeSelectedSource('blob:unrelated'), undefined);
				const bytes = await takeSelectedSource(url, load.signal);
				assert.deepEqual(new Uint8Array(bytes), Uint8Array.of(42, 43));
				assert.equal(takeSelectedSource(url), undefined);
				assert.equal(getEventListeners(load.signal, 'abort').length, 0);
				assert.equal(timers.size, 0);
			}
			startSelectedSource(url, 2, 'npy', tag);
			await new Promise(resolve => setImmediate(resolve));
			assert.equal(timers.size, 1);
			selectFile();
			assert.equal(timers.size, 0);
			assert.equal(selectedSourceReadStarted(url), false);
			global.fetch = (_, { signal }) => new Promise((_, reject) => {
				signal.addEventListener('abort', () => reject(signal.reason), { once: true });
			});
			startSelectedSource(url, 2, 'pfm', tag);
			const load = new AbortController();
			const pending = takeSelectedSource(url, load.signal);
			load.abort();
			await assert.rejects(pending, { name: 'AbortError' });
			assert.equal(getEventListeners(load.signal, 'abort').length, 0);
		} finally {
			selectFile();
			global.setTimeout = schedule;
			global.clearTimeout = cancel;
			global.fetch = savedFetch;
		}
	}
	console.log(`TIFF streaming: prefix plan/metadata identical on ${tiffs.length} fixtures (${single} single-image), ${cases.length} streamed decodes (bootstrap and response streams), a large streamed decode and a streamed bounded preview identical, failed and truncated reads fall back`);
}

main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
	global.fetch = nativeFetch;
	await Promise.all(workers.map(worker => worker.terminate()));
});
