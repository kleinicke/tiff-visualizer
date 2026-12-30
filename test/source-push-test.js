'use strict';
/**
 * The host pushes local image bytes to the webview as `sourceChunk` messages
 * (src/imagePreview/source-push.ts), from the offset the webview bootstrap
 * requests. The bootstrap assembles them by offset and falls back to fetching
 * the resource on an `error` chunk, so the host side has to guarantee: chunks
 * in file order from the requested offset that reassemble to the exact file,
 * an error chunk (never silence) when the read fails, and nothing at all once
 * the request it serves has been replaced.
 *
 * Run with: node test/source-push-test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadSourcePush } = require('./lib/source-push.js');

function recordingWebview() {
	const messages = [];
	return { messages, postMessage: message => { messages.push(structuredClone(message)); return Promise.resolve(true); } };
}

/** Delay the receiver. The host can overlap disk reads and delivery, but
 * must wait before sending more than its transfer budget. */
async function slowReceiver(directory) {
	const { pushSource } = loadSourcePush();
	const mib = 1024 * 1024;
	const size = 160 * mib + 29;
	const file = path.join(directory, 'pending.tif');
	const fd = fs.openSync(file, 'w');
	try {
		fs.ftruncateSync(fd, size);
		fs.writeSync(fd, Uint8Array.of(81), 0, 1, size - 1);
	} finally { fs.closeSync(fd); }
	for (const mode of ['deliver', 'drop', 'replace']) {
		const replies = [], pieces = [], errors = [];
		let current = true;
		let signal;
		const full = new Promise(resolve => { signal = resolve; });
		const start = size - 38 * mib - 13;
		let at = start;
		const webview = { postMessage(message) {
			if (message.error) {
				errors.push(message);
				return Promise.resolve(true);
			}
			const { bytes, offset } = message;
			pieces.push({ bytes, offset, length: bytes.length, last: bytes.at(-1) });
			if (pieces.length === 16) signal();
			if (pieces.length > 16) return Promise.resolve(true);
			return new Promise(resolve => { replies.push(resolve); });
		} };
		const task = pushSource(webview, { scheme: 'file', fsPath: file }, mode, size, start, () => current);
		await Promise.race([full, task.then(() => { throw new Error('transfer stopped before its budget'); })]);
		await new Promise(resolve => setTimeout(resolve, 25));
		const waiting = pieces.length;
		const queued = pieces.reduce((n, item) => n + item.bytes.byteLength, 0);
		if (mode === 'replace') current = false;
		for (const reply of replies.reverse()) reply(mode !== 'drop');
		await task;
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(waiting, 16, 'pause after 32 MiB have been posted');
		assert.equal(queued, 32 * mib, 'the receiver owns its pending pieces until delivery');
		for (const item of pieces) {
			assert.equal(item.offset, at);
			at += item.length;
			if (ArrayBuffer.prototype.transfer) assert.equal(item.bytes.byteLength, 0, 'release every delivered piece');
		}
		assert.equal(errors.length, mode === 'drop' ? 1 : 0);
		if (mode === 'deliver') {
			assert.equal(at, size);
			assert.equal(pieces.at(-1).last, 81);
		} else {
			assert.equal(pieces.length, 16, 'the stale transfer cannot resume');
		}
	}
}

async function rawFilePreview(directory) {
	const { startRawPreview, readRawRegion, fileRevision, localSourceStat, matchesRevision } = loadSourcePush();
	const width = 8321, height = 15625, first = 256;
	const resource = { scheme: 'file', fsPath: path.join(directory, 'raw.tif') };
	const size = first + width * height * 4;
	const wasm = path.resolve(__dirname, '../media/wasm/tiff-wasm.wasm');
	const tags = [
		[256, 4, width], [257, 4, height], [258, 3, 32], [259, 3, 1], [262, 3, 1],
		[273, 4, first], [277, 3, 1], [278, 4, height], [279, 4, size - first], [339, 3, 3],
	];
	const header = Buffer.alloc(first);
	header.set([73, 73, 42, 0, 8, 0, 0, 0, tags.length, 0]);
	tags.forEach(([tag, type, value], i) => {
		const pos = 10 + i * 12;
		header.writeUInt16LE(tag, pos);
		header.writeUInt16LE(type, pos + 2);
		header.writeUInt32LE(1, pos + 4);
		header.writeUInt32LE(value, pos + 8);
	});
	const fd = fs.openSync(resource.fsPath, 'w');
	const patch = Buffer.alloc(20 * 4);
	try {
		fs.writeSync(fd, header);
		fs.ftruncateSync(fd, size);
		for (let y = 0; y < 256; y++) {
			for (let x = 0; x < 20; x++) patch.writeFloatLE(y * 20 + x, x * 4);
			if (y === 2) patch.writeFloatLE(-900, 12);
			if (y === 4) patch.writeFloatLE(-0, 16);
			if (y === 8) patch.writeFloatLE(NaN, 16);
			fs.writeSync(fd, patch, 0, patch.length, first + y * width * 4);
		}
	} finally { fs.closeSync(fd); }
	const cancelled = startRawPreview(resource, size, wasm);
	cancelled.cancel();
	assert.equal(await cancelled.result, null);
	assert.equal(await startRawPreview(resource, size - 4, wasm).result, null);
	const result = await startRawPreview(resource, size, wasm).result;
	const { layout, data, min, max, head } = result;
	assert.equal(min, -900);
	assert.equal(max, 5119);
	assert.equal(layout.first, first);
	const decoder = await import('../media/wasm/tiff-wasm.js');
	await decoder.default({ module_or_path: fs.readFileSync(wasm) });
	const { tryStreamingStripParallelDecode } = await import('../out/media/modules/strip-parallel-decode.js');
	const rawPreview = { head, pixels: new Uint8Array(data.buffer), min, max, token: 'raw' };
	const { preview } = await tryStreamingStripParallelDecode({ rawPreview, whenAvailable: async () => {} }, decoder);
	assert.equal(preview.stripCount, 1);
	assert.equal(preview.rowsPerStrip, height);
	assert.equal(preview.min, min);
	assert.equal(preview.max, max);
	assert.ok(Object.is(preview.data[preview.width + 1], -0));
	assert.ok(Number.isNaN(preview.data[2 * preview.width + 1]));
	for (const rect of [
		{ x: 3, y: 2, width: 1, height: 1 },
		{ x: 3, y: 0, width: 8, height: 256 },
		{ x: 0, y: 255, width, height: 2 },
		{ x: width - 1, y: height - 1, width: 1, height: 1 },
	]) {
		const bytes = await readRawRegion(resource, layout, rect);
		const values = new Float32Array(bytes.buffer);
		for (let i = 0; i < values.length; i++) {
			const x = rect.x + i % rect.width, y = rect.y + Math.floor(i / rect.width);
			const expected = x >= 20 || y >= 256 ? 0 : y === 2 && x === 3 ? -900 :
				y === 4 && x === 4 ? -0 : y === 8 && x === 4 ? NaN : y * 20 + x;
			assert.ok(Object.is(values[i], expected));
		}
	}
	const rect = { x: 0, y: 0, width: 1, height: 1 };
	for (const invalid of [{ x: -1 }, { y: height }, { width: 2.5 }, { height: NaN }, { width, height }]) {
		assert.equal(await readRawRegion(resource, layout, { ...rect, ...invalid }), undefined);
	}
	const revision = fileRevision(await localSourceStat(resource));
	assert.equal(matchesRevision(layout, revision), true, 'unchanged preview can be restored');
	for (const key of ['size', 'dev', 'ino', 'ctimeMs', 'mtimeMs']) {
		assert.equal(matchesRevision({ ...layout, [key]: layout[key] + 1 }, revision), false, key);
	}
	fs.utimesSync(resource.fsPath, 1000, 1000);
	assert.equal(matchesRevision(await localSourceStat(resource), revision), false, 'no cached preview of a modified file');
	assert.equal(await readRawRegion(resource, layout, rect), undefined, 'no details from a modified file');

	// Many one-row strips starting on a two-byte boundary. Keep physical
	// strip metadata while addressing zoom in larger, grid-aligned bands.
	const offset = first + height * 8 + 2;
	const prefix = Buffer.alloc(offset);
	header.copy(prefix);
	prefix.writeUInt32LE(1, 10 + 7 * 12 + 8);
	for (const [index, base] of [[5, first], [8, first + height * 4]]) {
		prefix.writeUInt32LE(height, 10 + index * 12 + 4);
		prefix.writeUInt32LE(base, 10 + index * 12 + 8);
		for (let y = 0; y < height; y++) {
			prefix.writeUInt32LE(index === 5 ? offset + y * width * 4 : width * 4, base + y * 4);
		}
	}
	const manySize = offset + width * height * 4;
	const many = fs.openSync(resource.fsPath, 'w');
	try {
		fs.writeSync(many, prefix);
		fs.ftruncateSync(many, manySize);
		fs.writeSync(many, patch, 0, patch.length, offset + 64 * width * 4);
	} finally { fs.closeSync(many); }
	const bands = await startRawPreview(resource, manySize, wasm).result;
	const physical = decoder.tiff_preview_header(bands.head);
	assert.equal(physical.strip_count, height);
	assert.equal(physical.rows_per_strip, 1);
	assert.equal(JSON.parse(physical.page_directory_json)[0].blockHeight, 64);
	assert.equal(bands.data[16 * physical.width], patch.readFloatLE(0));
	physical.free();
	const point = await readRawRegion(resource, bands.layout, { x: 5, y: 64, width: 1, height: 1 });
	assert.equal(new Float32Array(point.buffer)[0], patch.readFloatLE(20));
	// One gap invalidates the fast path, even if it is near the end.
	prefix.writeUInt32LE(offset, first + (height - 1) * 4);
	const edited = fs.openSync(resource.fsPath, 'r+');
	try { fs.writeSync(edited, prefix); } finally { fs.closeSync(edited); }
	assert.equal(await startRawPreview(resource, manySize, wasm).result, null);

	// libtiff layout with the directory and both strip arrays after the pixels.
	const tail = 8 + width * height * 4;
	const shift = tail - 8;
	prefix.writeUInt32LE(tail, 4);
	prefix.writeUInt32LE(first + shift, 10 + 5 * 12 + 8);
	prefix.writeUInt32LE(first + height * 4 + shift, 10 + 8 * 12 + 8);
	for (let y = 0; y < height; y++) prefix.writeUInt32LE(8 + y * width * 4, first + y * 4);
	const trailing = fs.openSync(resource.fsPath, 'w');
	try {
		fs.writeSync(trailing, prefix, 0, 8, 0);
		fs.writeSync(trailing, patch, 0, patch.length, 8 + 64 * width * 4);
		fs.writeSync(trailing, prefix, 8, prefix.length - 8, tail);
	} finally { fs.closeSync(trailing); }
	const relocated = await startRawPreview(resource, manySize, wasm).result;
	assert.equal(relocated.layout.first, 8);
	assert.equal(relocated.head.length, offset - 2);
	assert.deepEqual(relocated.data, bands.data);
	const last = await readRawRegion(resource, relocated.layout, { x: 19, y: 64, width: 1, height: 1 });
	assert.equal(new Float32Array(last.buffer)[0], patch.readFloatLE(76));
	for (const bits of [8, 16]) {
		const { wideTiff } = require('./lib/wide-tiff.js');
		const { bytes, sample, max } = wideTiff(bits);
		fs.writeFileSync(resource.fsPath, bytes);
		const result = await startRawPreview(resource, bytes.length, wasm).result;
		assert.equal(result.layout.bits, bits);
		const rawPreview = { head: result.head, pixels: new Uint8Array(result.data.buffer), min: result.min, max: result.max, token: 'raw' };
		const { preview } = await tryStreamingStripParallelDecode({ rawPreview, whenAvailable: async () => {} }, decoder);
		assert.equal(preview.bitsPerSample, bits);
		assert.equal(preview.max, max);
		assert.equal(preview.min, 0);
		assert.equal(preview.data[preview.width + 2], sample(32, 16));
		const rect = { x: 7, y: 1, width: 3, height: 2 };
		const crop = await readRawRegion(resource, result.layout, rect);
		const Carrier = bits === 8 ? Uint8Array : Uint16Array;
		assert.deepEqual(new Carrier(crop.buffer), Carrier.from({ length: 6 }, (_, i) => sample(7 + i % 3, 1 + Math.floor(i / 3))));
	}

	// Interleaved RGB past the canvas side limit: the grid holds whole pixels,
	// the range excludes alpha, and crops return all stored channels.
	for (const [bits, channels] of [[8, 3], [16, 3], [8, 4], [16, 4]]) {
		const width = 32801, height = 53, first = 512, size = bits / 8;
		const max = 2 ** bits - 1;
		// For RGBA, only alpha ever reaches the type limits. Both RGB
		// extremes are outside the preview grid, in the final band.
		const low = channels === 4 ? 1 : 0, high = max - low;
		const y0 = channels === 4 ? height - 2 : 1;
		const sample = (x, y, c) => c === 3 ? (x % 2 ? max : 0)
			: x === 7 && y === y0 && c === 1 ? high : x === 9 && y === y0 + 1 && c === 2 ? low
			: (x * (17 + c * 6) + y * (79 - c * 12) + c * 41) % (high - low - 1) + low + 1;
		const raster = Buffer.alloc(width * height * channels * size);
		for (let y = 0, at = 0; y < height; y++) {
			for (let x = 0; x < width; x++) {
				for (let c = 0; c < channels; c++, at += size) {
					if (size === 1) raster[at] = sample(x, y, c); else raster.writeUInt16LE(sample(x, y, c), at);
				}
			}
		}
		const tags = [
			[256, 4, [width]], [257, 4, [height]], [258, 3, new Array(channels).fill(bits)], [259, 3, [1]], [262, 3, [2]],
			[273, 4, [first]], [277, 3, [channels]], [278, 4, [height]], [279, 4, [raster.length]], [284, 3, [1]],
			...(channels === 4 ? [[338, 3, [2]]] : []),
		];
		const header = Buffer.alloc(first);
		header.set([73, 73, 42, 0, 8, 0, 0, 0]);
		header.writeUInt16LE(tags.length, 8);
		let extra = 10 + tags.length * 12 + 4;
		tags.forEach(([tag, type, values], i) => {
			const pos = 10 + i * 12;
			const write = (value, at) => type === 3 ? header.writeUInt16LE(value, at) : header.writeUInt32LE(value, at);
			header.writeUInt16LE(tag, pos);
			header.writeUInt16LE(type, pos + 2);
			header.writeUInt32LE(values.length, pos + 4);
			const bytes = values.length * (type === 3 ? 2 : 4);
			if (bytes <= 4) { values.forEach((value, j) => write(value, pos + 8 + j * (type === 3 ? 2 : 4))); return; }
			header.writeUInt32LE(extra, pos + 8);
			values.forEach((value, j) => write(value, extra + j * 2));
			extra += bytes;
		});
		fs.writeFileSync(resource.fsPath, Buffer.concat([header, raster]));
		const label = `${bits}-bit ${channels}-channel`;
		const result = await startRawPreview(resource, first + raster.length, wasm).result;
		assert.ok(result, `${label}: the desktop worker previews it`);
		assert.equal(result.layout.channels, channels, `${label}: layout channels`);
		const rawPreview = { head: result.head, pixels: new Uint8Array(result.data.buffer), min: result.min, max: result.max, token: 'raw' };
		const { preview } = await tryStreamingStripParallelDecode({ rawPreview, whenAvailable: async () => {} }, decoder);
		assert.equal(preview.channels, channels, `${label}: preview channels`);
		assert.deepEqual([preview.min, preview.max], [low, high], `${label}: range of all colour samples`);
		const { sampleFilePreview } = await import('../out/media/modules/native-tiff.js');
		const plan = decoder.tiff_float_strip_plan(result.head);
		let transferred = 0;
		try {
			const layout = { first, width, height, bits, channels, byteLength: raster.length };
			const measured = await sampleFilePreview(plan.preview_input(), layout, decoder.tiff_preview_reduction(result.head),
				(offset, length, view) => {
					transferred += length;
					view().set(raster.subarray(offset, offset + length));
				}, 'seekable');
			assert.deepEqual(measured.data, result.data);
			assert.deepEqual([measured.min, measured.max], [low, high]);
		} finally { plan.free(); }
		if (channels === 4) assert.equal(transferred, raster.length, `${label}: alpha cannot shorten a scan`);
		else assert.ok(transferred < raster.length / 2, `${label}: only preview rows after reaching both limits`);
		const step = [2, 4, 8, 16, 32].find(n => Math.ceil(width / n) === preview.width && Math.ceil(height / n) === preview.height);
		assert.ok(step, `${label}: preview ${preview.width}x${preview.height}`);
		for (let y = 0; y < preview.height; y++) {
			for (let x = 0; x < preview.width; x++) {
				for (let c = 0; c < channels; c++) {
					assert.equal(preview.data[(y * preview.width + x) * channels + c], sample(x * step, y * step, c), `${label}: grid (${x},${y},${c})`);
				}
			}
		}
		const rect = { x: 6, y: 1, width: 5, height: 2 };
		const crop = await readRawRegion(resource, result.layout, rect);
		const Carrier = bits === 8 ? Uint8Array : Uint16Array;
		assert.deepEqual(new Carrier(crop.buffer, crop.byteOffset, crop.byteLength / size),
			Carrier.from({ length: 10 * channels }, (_, i) => sample(6 + Math.floor(i / channels) % 5, 1 + Math.floor(i / channels / 5), i % channels)), `${label}: crop`);
	}

}

/** Model a wide, interleaved TIFF with a real file and deliberately short row reads. */
async function wideDetails(resource, bytes) {
	const width = 32_769, height = 72, channels = 3, first = 41;
	const crop = { x: width - 1137, y: 3, width: 1137, height: 69 };
	const row = crop.width * channels;
	const layout = { ...fs.statSync(resource.fsPath), width, height, first, channels, bits: 8 };
	const expected = new Uint8Array(row * crop.height);
	for (let i = 0; i < crop.height; i++) {
		const start = first + ((i + crop.y) * width + crop.x) * channels;
		expected.set(bytes.subarray(start, start + row), i * row);
	}
	for (const mode of ['short', 'error', 'eof', 'throw', 'changed']) {
		let transferred = 0, pending = 0, peak = 0, calls = 0;
		const disk = Object.create(fs);
		disk.read = (fd, out, offset, length, at, done) => {
			const interrupt = ++calls === 5;
			if (interrupt && mode === 'throw') throw new Error('test failure');
			pending++;
			peak = Math.max(peak, pending);
			fs.read(fd, out, offset, Math.min(801, length), at, (error, n) => {
				pending--;
				transferred += n;
				if (interrupt && mode === 'error') return done(new Error('test failure'), 0);
				if (interrupt && mode === 'eof') return done(null, 0);
				if (interrupt && mode === 'changed') fs.futimesSync(fd, new Date(), new Date(layout.mtimeMs - 2000));
				done(error, n);
			});
		};
		const result = await loadSourcePush(disk).readRawRegion(resource, layout, crop);
		assert.equal(pending, 0, 'all row reads finished before close');
		assert.ok(peak >= 2 && peak <= 16, 'a bounded number of row reads overlap');
		if (mode === 'short') {
			assert.equal(transferred, expected.length, 'only visible columns were read');
			assert.deepStrictEqual(result, expected);
		} else {
			assert.equal(result, undefined, mode);
		}
	}
}

async function main() {
	const { canPushSource, pushSource, pushSourceRange, withLocalFile, PUSHED_SOURCE_MIN_BYTES } = loadSourcePush();
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'source-push-'));
	try {
		// A TIFF directory in the identification prefix costs no second
		// open. A range crossing the prefix boundary must read all its bytes.
		const { localTiffRead, TIFF_RANGE_MIN_BYTES } = await import('../out/media/modules/ranged-datasets.js');
		const probe = { scheme: 'file', fsPath: path.join(directory, 'directory.tif') };
		const header = new Uint8Array(44);
		header.set([73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 0, 1, 4, 0, 1, 0, 0, 0, 50, 0, 0, 0, 26]);
		header.set(header.subarray(8, 22), 26);
		const plan = async read => (await localTiffRead(read, TIFF_RANGE_MIN_BYTES)) === 'ranges-only';
		assert.equal(await withLocalFile(probe, plan, header), true);
		fs.writeFileSync(probe.fsPath, header);
		for (const end of [0, 12, 16, 25, 26, 43]) {
			assert.equal(await withLocalFile(probe, plan, header.subarray(0, end)), true);
		}
		assert.equal(await withLocalFile({ ...probe, scheme: 'https' }, plan, header), undefined);
		for (const little of [true, false]) for (const big of [false, true]) {
			const directory = (width, height, duplicate = false, type = 4, extra = []) => {
				const bytes = new Uint8Array(128);
				const view = new DataView(bytes.buffer);
				const word = (at, v) => view.setUint16(at, v, little);
				const long = (at, v) => view.setUint32(at, v, little);
				const offset = big ? (at, v) => view.setBigUint64(at, BigInt(v), little) : long;
				word(0, little ? 0x4949 : 0x4d4d);
				word(2, big ? 43 : 42);
				if (big) word(4, 8);
				const start = big ? 16 : 8;
				offset(big ? 8 : 4, start);
				const count = (duplicate ? 3 : 2) + extra.length;
				if (big) offset(start, count); else word(start, count);
				const fields = [[256, width], [257, height], ...extra];
				if (duplicate) fields.push([256, 1]);
				fields.forEach(([tag, value], i) => {
					const at = start + (big ? 8 : 2) + (big ? 20 : 12) * i;
					word(at, tag);
					word(at + 2, type);
					offset(at + 4, 1);
					(type === 3 ? word : type === 16 ? offset : long)(at + (big ? 12 : 8), value);
				});
				return (at, n) => bytes.subarray(at, at + n);
			};
			const large = (...args) => localTiffRead(directory(...args), 400 * 1024 * 1024);
			assert.equal(await large(10240, 10240), 'immediate');
			assert.equal(await large(10000, 13000, false, 3), 'immediate');
			assert.equal(await large(10000, 13001), 'raw-preview');
			// Only single-channel float32 rasters have the lower pixel limit.
			assert.equal(await large(16384, 8192, false, 3, [[258, 32], [277, 1]]), 'raw-preview');
			assert.equal(await large(16384, 8192, false, 3, [[258, 16]]), 'immediate');
			assert.equal(await large(16384, 16384, false, 3, [[277, 3]]), 'immediate');
			assert.equal(await large(16384, 16385, false, 3, [[277, 3]]), 'raw-preview');
			assert.equal(await large(32768, 8192, false, 3, [[258, 16]]), 'raw-preview');
			assert.equal(await large(16384, 8192, false, 3, [[258, 16], [258, 32]]), 'raw-preview');
			assert.equal(await large(16384, 8192, false, 3, [[277, 3], [277, 1]]), 'raw-preview');
			assert.equal(await large(32768, 2048), 'raw-preview');
			assert.equal(await large(2048, 32768), 'raw-preview');
			assert.equal(await large(10240, 0), 'raw-preview');
			assert.equal(await large(50000, 2048, true), 'raw-preview');
			assert.equal(await large(10000, 10000, false, 5), 'raw-preview');
			if (big) assert.equal(await large(10240, 10240, false, 16), 'immediate');
		}
		await rawFilePreview(directory);
		await slowReceiver(directory);
		// Two full 8 MB chunks and a partial one.
		const bytes = new Uint8Array(17 * 1024 * 1024 + 12345);
		for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 2654435761) >>> 24;
		const file = path.join(directory, 'image.npy');
		fs.writeFileSync(file, bytes);
		const resource = { scheme: 'file', fsPath: file };

		await wideDetails(resource, bytes);
		assert.ok(canPushSource(resource), 'a local file can be pushed from Node');
		assert.ok(!canPushSource({ scheme: 'vscode-remote', fsPath: file }), 'other schemes keep fetching');
		assert.ok(PUSHED_SOURCE_MIN_BYTES > 0);

		{
			const webview = recordingWebview();
			await pushSource(webview, resource, 'token-a', bytes.length, 0, () => true);
			assert.equal(webview.messages.length, 3, 'three chunks');
			const assembled = new Uint8Array(bytes.length);
			let expected = 0;
			for (const message of webview.messages) {
				assert.equal(message.type, 'sourceChunk');
				assert.equal(message.token, 'token-a');
				assert.equal(message.error, undefined);
				assert.equal(message.offset, expected, 'chunks arrive in file order');
				assembled.set(message.bytes, message.offset);
				expected += message.bytes.byteLength;
			}
			assert.equal(expected, bytes.length);
			assert.ok(Buffer.from(assembled).equals(Buffer.from(bytes)), 'chunks reassemble to the file');
		}

		{
			// Whole-file transfers can resume after the first pieces have
			// arrived. A changed suffix must not finish the old image.
			const mtime = fs.statSync(file).mtimeMs;
			const stale = recordingWebview();
			const { fileRevision } = loadSourcePush();
			const old = fileRevision({ ...fs.statSync(file), ino: 0 });
			await pushSource(stale, resource, 'old', bytes.length, 8 * 1024 * 1024, () => true, old);
			assert.equal(stale.messages.length, 1);
			assert.match(stale.messages[0].error, /changed/);
			assert.equal(stale.messages[0].bytes, undefined);
			const resumed = recordingWebview();
			await pushSource(resumed, resource, 'resume', bytes.length, 8 * 1024 * 1024, () => true, mtime - 2000);
			assert.equal(resumed.messages.length, 1);
			assert.match(resumed.messages[0].error, /changed/);
			assert.equal(resumed.messages[0].bytes, undefined);

			const pieces = [];
			await pushSource({ postMessage: async message => {
				pieces.push(message);
				if (pieces.length === 1) { fs.utimesSync(file, new Date(), new Date(mtime - 5000)); }
				return true;
			} }, resource, 'changing', bytes.length, 0, () => true, Math.floor(mtime));
			assert.equal(pieces.length, 3);
			assert.equal(pieces[1].offset, 8 * 1024 * 1024);
			assert.equal(pieces[2].offset, 16 * 1024 * 1024);
			assert.match(pieces[2].error, /changed/);
			assert.equal(pieces[2].bytes, undefined);
		}

		{
			// The file is shorter than announced: the third chunk cannot be filled.
			const webview = recordingWebview();
			await pushSource(webview, resource, 'token-b', bytes.length + 1, 0, () => true);
			const last = webview.messages.at(-1);
			assert.equal(webview.messages.length, 3);
			assert.equal(last.offset, 16 * 1024 * 1024, 'error reports where the read stopped');
			assert.match(last.error, /shrank/);
			assert.equal(last.bytes, undefined);
		}

		{
			const webview = recordingWebview();
			await pushSource(webview, { scheme: 'file', fsPath: path.join(directory, 'missing.npy') }, 'token-c', 10, 0, () => true);
			assert.equal(webview.messages.length, 1);
			assert.equal(webview.messages[0].offset, 0);
			assert.ok(webview.messages[0].error, 'an unreadable file posts an error chunk');
		}

		{
			// A re-render (or disposal) after the first chunk stops the push silently.
			const webview = recordingWebview();
			await pushSource(webview, resource, 'token-d', bytes.length, 0, () => webview.messages.length < 1);
			assert.equal(webview.messages.length, 1, 'no chunks or errors for a page that is gone');
			assert.equal(webview.messages[0].error, undefined);
		}

		{
			// A repeated request resumes from the first byte the page is missing.
			const webview = recordingWebview();
			const start = 9 * 1024 * 1024 + 5;
			await pushSource(webview, resource, 'token-e', bytes.length, start, () => true);
			assert.equal(webview.messages[0].offset, start);
			const tail = Buffer.concat(webview.messages.map(message => Buffer.from(message.bytes)));
			assert.ok(tail.equals(Buffer.from(bytes.subarray(start))), 'a resumed push carries exactly the rest of the file');
		}
		{
			// A byte range (a PSD's layer section): 1 MB pieces in order, at most
			// four awaiting delivery, each freed once VS Code has taken it.
			const posted = [];
			const copies = [];
			let pending = 0, maxPending = 0;
			const webview = { postMessage: message => {
				posted.push(message);
				copies.push(message.bytes ? message.bytes.slice() : undefined);
				maxPending = Math.max(maxPending, ++pending);
				return new Promise(resolve => setTimeout(() => { pending--; resolve(true); }, 1));
			} };
			const start = 3 * 1024 * 1024 + 7, length = 9 * 1024 * 1024 + 11;
			await pushSourceRange(webview, resource, bytes.length, 'range', 4, start, length, () => true);
			let offset = start;
			posted.forEach((message, i) => {
				assert.deepEqual([message.type, message.token, message.id, message.offset, message.error],
					['sourceRangeChunk', 'range', 4, offset, undefined]);
				assert.ok(copies[i].length <= 1024 * 1024);
				assert.ok(Buffer.from(copies[i]).equals(Buffer.from(bytes.subarray(offset, offset + copies[i].length))));
				assert.equal(message.bytes.buffer.byteLength, 0, 'the host keeps no posted piece');
				offset += copies[i].length;
			});
			assert.equal(offset, start + length);
			assert.equal(posted.length, 10);
			assert.ok(maxPending <= 4, 'at most four pieces await delivery');
			// A refused final post is still a failure, even for a range
			// shorter than the in-flight window. The viewer must not wait
			// for its stall timeout.
			for (const mode of ['dropped', 'rejected', 'replaced']) {
				let current = true;
				const messages = [];
				await pushSourceRange({ postMessage(message) {
					messages.push(message);
					if (message.error) return Promise.resolve(true);
					if (mode === 'replaced') current = false;
					return mode === 'dropped' ? Promise.resolve(false) : Promise.reject(new Error('closed'));
				} }, resource, bytes.length, 'range', 7, 0, 10, () => current);
				assert.equal(messages.length, current ? 2 : 1, mode);
				if (current) assert.ok(messages[1].error);
			}

			// A file of another size than the page was offered is not pushed.
			const changed = recordingWebview();
			await pushSourceRange(changed, resource, bytes.length + 1, 'range', 5, 0, 10, () => true);
			assert.equal(changed.messages.length, 1);
			assert.match(changed.messages[0].error, /changed/);
			// A range-only TIFF offer belongs to one revision, even when the
			// source is overwritten with another image of the same size.
			const mtime = fs.statSync(resource.fsPath).mtimeMs;
			const replaced = recordingWebview();
			await pushSourceRange(replaced, resource, bytes.length, 'page', 8, 0, length, () => true, mtime - 2000);
			assert.equal(replaced.messages.length, 1);
			assert.match(replaced.messages[0].error, /changed/);
			const midway = [];
			await pushSourceRange({ postMessage: async message => {
				midway.push(message);
				if (midway.length === 1) { fs.utimesSync(resource.fsPath, new Date(), new Date(mtime - 5000)); }
				return true;
			} }, resource, bytes.length, 'page', 9, 0, 2 * 1024 * 1024, () => true, Math.floor(mtime));
			assert.equal(midway.length, 2);
			assert.equal(midway[0].offset, 0);
			assert.match(midway[1].error, /changed/);
			// A replaced request stops without an error.
			const stopped = recordingWebview();
			await pushSourceRange(stopped, resource, bytes.length, 'range', 6, 0, length, () => stopped.messages.length < 2);
			assert.equal(stopped.messages.length, 2);
			assert.ok(stopped.messages.every(message => !message.error));
		}
		{
			// Resume across several smaller chunks without allocating a second
			// large fixture. The unaligned start must not be rounded to a boundary.
			const start = 96 * 1024 * 1024 + 19;
			const tail = bytes.subarray(0, 5 * 1024 * 1024 + 7);
			const fd = fs.openSync(file, 'w');
			try { fs.writeSync(fd, tail, 0, tail.length, start); } finally { fs.closeSync(fd); }
			const webview = recordingWebview();
			await pushSource(webview, resource, 'large', start + tail.length, start, () => true);
			let offset = start;
			for (const message of webview.messages) {
				assert.equal(message.offset, offset);
				assert.ok(message.bytes.length <= 512 * 1024);
				assert.deepEqual(message.bytes, tail.subarray(offset - start, offset - start + message.bytes.length));
				offset += message.bytes.length;
			}
			assert.equal(offset, start + tail.length);
			// VS Code can transfer ownership at post time. Read offsets
			// must still advance if the sender sees a detached buffer.
			const transferred = [];
			await pushSource({ postMessage(message) {
				transferred.push(structuredClone(message.bytes, { transfer: [message.bytes.buffer] }));
				return Promise.resolve(true);
			} }, resource, 'detach', start + tail.length, start, () => transferred.length < 20);
			assert.deepEqual(Buffer.concat(transferred), Buffer.from(tail));

			// Fail promptly if VS Code refuses a message, without
			// reporting a late failure to a newer request.
			for (const mode of ['dropped', 'rejected', 'replaced']) {
				const messages = [];
				let current = true;
				await pushSource({ postMessage(message) {
					messages.push(message);
					if (message.error) return Promise.resolve(true);
					if (mode === 'replaced') current = false;
					return mode === 'dropped' ? Promise.resolve(false) : Promise.reject(new Error('closed'));
				} }, resource, mode, start + tail.length, start, () => current);
				assert.equal(messages.length, current ? 2 : 1);
				if (current) {
					assert.match(messages[1].error, /dropped|closed/);
					assert.equal(messages[1].offset, start);
				}
			}

			// Check the first chunk of a sparse file at each cutoff. The size
			// and extension also govern a resumed read from an arbitrary offset.
			for (const [suffix, mib, expectedKiB] of [
				['TIF', 23, 8192], ['tiff', 24, 512], ['npy', 128, 512], ['tif', 129, 2048],
				['tga', 75, 512], ['pfm', 100, 512], ['exr', 44, 8192], ['ppm', 150, 2048],
			]) {
				const fsPath = path.join(directory, 'boundary.' + suffix);
				const fd = fs.openSync(fsPath, 'w');
				try { fs.ftruncateSync(fd, mib * 1024 * 1024); } finally { fs.closeSync(fd); }
				const target = recordingWebview();
				await pushSource(target, { scheme: 'file', fsPath }, 'boundary', mib * 1024 * 1024, 17, () => !target.messages.length);
				assert.equal(target.messages.length, 1);
				assert.equal(target.messages[0].offset, 17);
				assert.equal(target.messages[0].bytes.length, expectedKiB * 1024, suffix + ' ' + mib);
			}
		}

		// The end of an archive, by which the host decides how the page reads it.
		const { readLocalEnd } = loadSourcePush();
		const ending = path.join(directory, 'ending.npz');
		fs.writeFileSync(ending, Buffer.from('directory at the end'));
		assert.equal(Buffer.from(await readLocalEnd({ scheme: 'file', fsPath: ending }, 7)).toString(), 'the end');
		assert.equal(await readLocalEnd({ scheme: 'file', fsPath: ending }, 21), undefined, 'a file shorter than its end record');
		assert.equal(await readLocalEnd({ scheme: 'vscode-vfs', fsPath: ending }, 7), undefined);

	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
	console.log('Source push: chunks reassemble to the file in order; resumes from an offset; byte ranges arrive in paced, freed pieces; short, changed and missing files post an error; stale pages get nothing more');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
