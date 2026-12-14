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
	return { messages, postMessage: message => { messages.push(message); return Promise.resolve(true); } };
}

async function rawFilePreview(directory) {
	const { startRawPreview, readRawRegion } = loadSourcePush();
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
	fs.utimesSync(resource.fsPath, 1000, 1000);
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

}

async function main() {
	const { canPushSource, pushSource, PUSHED_SOURCE_MIN_BYTES } = loadSourcePush();
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'source-push-'));
	try {
		await rawFilePreview(directory);
		// Two full 8 MB chunks and a partial one.
		const bytes = new Uint8Array(17 * 1024 * 1024 + 12345);
		for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 2654435761) >>> 24;
		const file = path.join(directory, 'image.npy');
		fs.writeFileSync(file, bytes);
		const resource = { scheme: 'file', fsPath: file };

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

	} finally {
		fs.rmSync(directory, { recursive: true, force: true });
	}
	console.log('Source push: chunks reassemble to the file in order; resumes from an offset; short and missing files post an error; stale pages get nothing more');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
