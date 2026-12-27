/**
 * Ranged CZI access (formats/czi.rs, media/modules/czi-source.ts): the page
 * reads the header, the directory and only the subblocks a view needs.
 *
 * - For every repository CZI and every plane, the ranged decode of the whole
 *   plane equals `decode_czi_fast` on the whole file, and a region equals the
 *   same rectangle of it.
 * - A synthetic Gray16 mosaic with overlapping tiles and stored pyramid
 *   levels (factors 2 and 4) whose stored pixels hold the full-resolution
 *   value at their sample point: a region read at factor 2 or 4 must then
 *   equal the full-resolution plane sampled every 2nd/4th pixel exactly, and
 *   must read only that level's subblocks.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

function segment(id, data) {
	const header = Buffer.alloc(32);
	header.write(id, 0, 'ascii');
	header.writeBigInt64LE(BigInt(data.length), 16);
	header.writeBigInt64LE(BigInt(data.length), 24);
	return Buffer.concat([header, data]);
}

function directoryEntry(filePosition, pixelType, dims) {
	const entry = Buffer.alloc(32 + dims.length * 20);
	entry.write('DV', 0, 'ascii');
	entry.writeInt32LE(pixelType, 2);
	entry.writeBigInt64LE(BigInt(filePosition), 6);
	entry.writeInt32LE(0, 18); // uncompressed
	entry.writeUInt8(dims.some(([, , size, stored]) => stored !== size) ? 2 : 0, 22); // PyramidType
	entry.writeInt32LE(dims.length, 28);
	dims.forEach(([name, start, size, stored], index) => {
		const at = 32 + index * 20;
		entry.write(name, at, 'ascii');
		entry.writeInt32LE(start, at + 4);
		entry.writeInt32LE(size, at + 8);
		entry.writeInt32LE(stored, at + 16);
	});
	return entry;
}

/** A plane value that differs per pixel and per C. */
const value = (x, y, c) => (x * 7 + y * 131 + c * 9001) & 0xffff;

/**
 * 3x2 mosaic of 40x30 tiles overlapping by 4 pixels, two channels, Gray16,
 * plus stored levels: factor 2 as 2 tiles, factor 4 as 1 tile.
 */
function syntheticPyramid() {
	const tiles = [];
	const step = 36;
	for (let c = 0; c < 2; c++) {
		for (let ty = 0; ty < 2; ty++) for (let tx = 0; tx < 3; tx++) {
			tiles.push({ c, x: 5 + tx * step, y: 3 + ty * 26, width: 40, height: 30, factor: 1 });
		}
	}
	const extent = { x: 5, y: 3, width: 2 * step + 40, height: 26 + 30 };
	for (let c = 0; c < 2; c++) {
		const half = Math.ceil(extent.width / 2 / 2) * 2;
		tiles.push({ c, x: extent.x, y: extent.y, width: half, height: extent.height, factor: 2 });
		tiles.push({ c, x: extent.x + half, y: extent.y, width: extent.width - half, height: extent.height, factor: 2 });
		tiles.push({ c, x: extent.x, y: extent.y, width: extent.width, height: extent.height, factor: 4 });
	}
	const head = 32 + 512;
	let position = head;
	const blocks = [];
	const entries = [];
	for (const tile of tiles) {
		const storedW = Math.ceil(tile.width / tile.factor);
		const storedH = Math.ceil(tile.height / tile.factor);
		const dims = [['X', tile.x, tile.width, storedW], ['Y', tile.y, tile.height, storedH], ['C', tile.c, 1, 1]];
		const pixels = Buffer.alloc(storedW * storedH * 2);
		for (let y = 0; y < storedH; y++) for (let x = 0; x < storedW; x++) {
			// The stored sample of a pyramid pixel is the plane value where the
			// decoder samples it: (X - start) * stored / size, inverted.
			const planeX = tile.x + Math.ceil(x * tile.width / storedW);
			const planeY = tile.y + Math.ceil(y * tile.height / storedH);
			pixels.writeUInt16LE(value(planeX, planeY, tile.c), (y * storedW + x) * 2);
		}
		const inline = directoryEntry(position, 1, dims);
		const fixed = Buffer.alloc(Math.max(256, 16 + inline.length));
		fixed.writeBigInt64LE(BigInt(pixels.length), 8);
		inline.copy(fixed, 16);
		const block = segment('ZISRAWSUBBLOCK', Buffer.concat([fixed, pixels]));
		entries.push(directoryEntry(position, 1, dims));
		blocks.push(block);
		position += block.length;
	}
	const directoryPosition = position;
	const directory = segment('ZISRAWDIRECTORY', Buffer.concat([
		(() => { const fixed = Buffer.alloc(128); fixed.writeInt32LE(entries.length, 0); return fixed; })(),
		...entries,
	]));
	const fileHeader = Buffer.alloc(512);
	fileHeader.writeInt32LE(1, 0);
	fileHeader.writeBigInt64LE(BigInt(directoryPosition), 0x34);
	return { bytes: Buffer.concat([segment('ZISRAWFILE', fileHeader), ...blocks, directory]), extent };
}

/** Uncompressed Gray16 tiles, each filled with one value. */
function mosaicFile(tiles) {
	const blocks = [];
	const entries = [];
	let position = 32 + 512;
	for (const { dims, fill } of tiles) {
		const pixels = Buffer.alloc(dims[0][3] * dims[1][3] * 2);
		for (let at = 0; at < pixels.length; at += 2) { pixels.writeUInt16LE(fill, at); }
		const entry = directoryEntry(position, 1, dims);
		const fixed = Buffer.alloc(256);
		fixed.writeBigInt64LE(BigInt(pixels.length), 8);
		entry.copy(fixed, 16);
		blocks.push(segment('ZISRAWSUBBLOCK', Buffer.concat([fixed, pixels])));
		entries.push(entry);
		position += blocks.at(-1).length;
	}
	const count = Buffer.alloc(128);
	count.writeInt32LE(entries.length, 0);
	const fileHeader = Buffer.alloc(512);
	fileHeader.writeInt32LE(1, 0);
	fileHeader.writeBigInt64LE(BigInt(position), 0x34);
	return Buffer.concat([segment('ZISRAWFILE', fileHeader), ...blocks, segment('ZISRAWDIRECTORY', Buffer.concat([count, ...entries]))]);
}

/** Arguments of `decode_czi_region` for a whole plane. */
function regionArguments(wasm, bytes, indices) {
	const at = Number(bytes.readBigInt64LE(32 + 0x34));
	const directory = new Uint8Array(bytes.subarray(at));
	const options = JSON.stringify({ indices, factor: 1, fileSize: bytes.length, boundaries: [at] });
	const parts = JSON.parse(wasm.czi_region_plan(directory, options)).ranges.map(([position, length]) => bytes.subarray(position, position + length));
	const offsets = parts.map((_, index) => parts.slice(0, index).reduce((sum, part) => sum + part.length, 0));
	return [directory, options, new Uint8Array(Buffer.concat(parts)), Uint32Array.from(offsets)];
}

/** What the processor does when a ranged read fails. */
async function checkFailures() {
	const { CziProcessor } = await import(path.join(root, 'out', 'media', 'modules', 'czi-processor.js'));
	const { CziSource } = await import(path.join(root, 'out', 'media', 'modules', 'czi-source.js'));
	const { ScientificArrayProcessor } = await import(path.join(root, 'out', 'media', 'modules', 'scientific-array-processor.js'));
	const { DecoderVerdict } = await import(path.join(root, 'out', 'media', 'modules', 'ranged-source.js'));
	const open = CziSource.open;
	const load = ScientificArrayProcessor.prototype.load;
	const warn = console.warn;
	let opened = 0;
	let failure;
	CziSource.open = async () => { opened++; return { layout: async () => { throw failure; } }; };
	ScientificArrayProcessor.prototype.load = async () => 'whole file';
	console.warn = () => {};
	try {
		const processor = new CziProcessor({ settings: {} }, { postMessage() {} });
		// The decoder's verdict on one plane is shown, and the next plane is
		// still read by ranges.
		failure = new DecoderVerdict('CZI subblock data is truncated');
		await assert.rejects(processor.load('a.czi'), /truncated/);
		await assert.rejects(processor.load('a.czi', { indices: { Z: 1 } }), /truncated/);
		assert.equal(opened, 1);
		// A broken transfer falls back once and is tried again.
		failure = new TypeError('Failed to fetch');
		assert.equal(await processor.load('a.czi'), 'whole file');
		assert.equal(await processor.load('a.czi'), 'whole file');
		assert.equal(opened, 2);
		// Only the whole file can be searched for the tiles of a damaged directory.
		failure = new DecoderVerdict('CZI subblock directory is damaged: entry 3');
		assert.equal(await processor.load('b.czi'), 'whole file');
		assert.equal(await processor.load('b.czi'), 'whole file');
		assert.equal(opened, 3);
	} finally {
		CziSource.open = open;
		ScientificArrayProcessor.prototype.load = load;
		console.warn = warn;
	}
}

/** The page's ranged path against an in-memory file (czi-source.ts without fetch). */
function rangedReader(wasm, bytes) {
	const read = (position, length) => new Uint8Array(bytes.subarray(position, position + length));
	const segmentAt = position => read(position, 32 + Number(Buffer.from(bytes.subarray(position + 24, position + 32)).readBigInt64LE(0)));
	const header = JSON.parse(wasm.czi_header(read(0, 512)));
	const directory = segmentAt(header.directoryPosition);
	const metadata = header.metadataPosition > 0 ? segmentAt(header.metadataPosition) : new Uint8Array(0);
	const boundaries = [header.directoryPosition, header.metadataPosition, header.attachmentDirectoryPosition].filter(n => n > 0);
	return {
		read,
		layout: indices => JSON.parse(wasm.czi_layout(directory, metadata, JSON.stringify({ indices }))),
		region(indices, factor, rect) {
			const options = JSON.stringify({ indices, factor, ...(rect ? { rect } : {}), fileSize: bytes.length, boundaries });
			const plan = JSON.parse(wasm.czi_region_plan(directory, options));
			const parts = plan.ranges.map(([position, length]) => read(position, length));
			const blob = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
			const offsets = new Uint32Array(parts.length);
			let at = 0;
			parts.forEach((part, i) => { offsets[i] = at; blob.set(part, at); at += part.length; });
			const result = wasm.decode_czi_region(directory, options, blob, offsets);
			return { width: result.width, height: result.height, channels: result.channels, data: result.take_data_as_f32(), plan };
		},
	};
}

/** `czi-source.ts` on an in-memory file, with the decode worker's CZI answers. */
async function openSource(wasm, bytes) {
	const { CziSource } = await import(path.join(root, 'out', 'media', 'modules', 'czi-source.js'));
	const { decodeCziTileWithWasm } = await import(path.join(root, 'out', 'media', 'modules', 'wasm-decoders.js'));
	const decodes = [];
	const worker = {
		canDecode: () => true,
		async decode(format, buffer, options) {
			try {
				const { key, directory, metadata, codec, ...rest } = options;
				const json = JSON.stringify(rest);
				switch (format) {
					case 'czi-layout': return { ok: true, result: JSON.parse(wasm.czi_layout(new Uint8Array(directory), new Uint8Array(metadata), json)) };
					case 'czi-plan': return { ok: true, result: JSON.parse(wasm.czi_region_plan(new Uint8Array(directory), json)) };
					case 'czi-tile':
						decodes.push(JSON.stringify(JSON.parse(options.tile).entry));
						return { ok: true, result: decodeCziTileWithWasm(wasm.decode_czi_tile, options.tile, buffer) };
				}
				throw new Error(`unexpected ${format}`);
			} catch (error) { return { ok: false, error: String(error.message ?? error) }; }
		},
	};
	globalThis.fetch = async (_url, init) => {
		if (!init?.headers?.Range) { throw new TypeError('no pool in this test'); }
		const [from, to] = /(\d+)-(\d+)/.exec(init.headers.Range).slice(1).map(Number);
		const body = bytes.subarray(from, to + 1);
		return new Response(body, { status: 206, headers: { 'content-range': `bytes ${from}-${from + body.length - 1}/${bytes.length}` } });
	};
	return { source: await CziSource.open('memory.czi', worker), decodes };
}

/** The scene path: subblocks decoded by themselves, reused and drawn in order. */
async function checkScene(wasm) {
	const fetch = globalThis.fetch;
	const warn = console.warn;
	console.warn = () => {};
	try {
		const { bytes, extent } = syntheticPyramid();
		const reader = rangedReader(wasm, bytes);
		const { source, decodes } = await openSource(wasm, bytes);
		for (const C of [0, 1]) for (const factor of [1, 2, 4]) {
			decodes.length = 0;
			const width = Math.ceil(extent.width / factor), height = Math.ceil(extent.height / factor);
			// Blocks asked for at once, as the scene does, then a pan.
			const blocks = [];
			for (let y = 0; y < height; y += 16) for (let x = 0; x < width; x += 16) {
				blocks.push({ x, y, width: Math.min(16, width - x), height: Math.min(16, height - y) });
			}
			blocks.push({ x: 3, y: 2, width: width - 5, height: height - 4 });
			const parts = await Promise.all(blocks.map(rect => source.sceneRegion({ C }, factor, rect)));
			blocks.forEach((rect, i) => {
				const full = { x: rect.x * factor, y: rect.y * factor, width: rect.width * factor, height: rect.height * factor };
				sameSamples(parts[i].data, reader.region({ C }, factor, full).data, `C${C} 1/${factor} block ${i}`);
			});
			const tiles = reader.region({ C }, factor).plan.ranges.length;
			assert.equal(decodes.length, tiles, 'each subblock decodes once');
			const cached = await source.cachedLevel({ C }, factor);
			assert.deepEqual(cached(9, 7), [value(extent.x + 9 * factor, extent.y + 7 * factor, C)]);
			const overview = await source.overview({ C }, factor);
			const whole = reader.region({ C }, factor);
			sameSamples(overview.data, whole.data, `C${C} 1/${factor} overview`);
			assert.deepEqual(overview.stats, { min: whole.data.reduce((a, b) => Math.min(a, b)), max: whole.data.reduce((a, b) => Math.max(a, b)) });
			assert.equal(overview.notice, undefined);
		}

		// Coarser than any stored level: each pixel is the mean of those it stands for.
		const single = mosaicFile([{ dims: [['X', 0, 10, 10], ['Y', 0, 6, 6]], fill: 0 }, { dims: [['X', 10, 6, 6], ['Y', 0, 6, 6]], fill: 900 }]);
		const start = single.indexOf('ZISRAWSUBBLOCK') + 32 + 256;
		for (let i = 0; i < 60; i++) { single.writeUInt16LE(i % 10 < 4 ? 100 + (i % 2) * 101 : 7, start + i * 2); }
		const averaged = await (await openSource(wasm, single)).source.overview({}, 4);
		assert.deepEqual([averaged.width, averaged.height], [4, 2]);
		// 100 and 201 in turn average to 150.5, which an integer type rounds.
		assert.deepEqual(Array.from(averaged.data), [151, 7, 7, 900, 151, 7, 7, 900]);
		assert.deepEqual(averaged.stats, { min: 7, max: 900 });

		// A damaged subblock leaves the others in place and is reported.
		const damaged = Buffer.from(single);
		damaged.write('XXXX', damaged.indexOf('ZISRAWSUBBLOCK'));
		const broken = (await openSource(wasm, damaged)).source;
		const rest = await broken.overview({}, 1);
		assert.match(rest.notice, /^1 of 2 tiles could not be read/);
		assert.deepEqual([rest.data[0], rest.data[12]], [0, 900]);
		assert.deepEqual(rest.stats, { min: 900, max: 900 });
		await assert.rejects(broken.sceneRegion({}, 1, { x: 0, y: 0, width: 4, height: 4 }), /ZISRAWSUBBLOCK/);
		assert.equal((await broken.sceneRegion({}, 1, { x: 8, y: 0, width: 4, height: 1 })).data[3], 900);
	} finally {
		globalThis.fetch = fetch;
		console.warn = warn;
	}
}

/** Jobs of a view that is gone do not start; the cache stays within its size. */
async function checkTileCache() {
	const { CziTileCache } = await import(path.join(root, 'out', 'media', 'modules', 'czi-tiles.js'));
	const cache = new CziTileCache(2, 250);
	const started = [];
	const finish = new Map();
	const job = name => () => { started.push(name); return new Promise(resolve => finish.set(name, () => resolve({ samples: new Uint8Array(100) }))); };
	const old = new AbortController(), current = new AbortController();
	const settled = Promise.allSettled(['a', 'b', 'c', 'd'].map(name => cache.get(name, job(name), old.signal)));
	const shared = cache.get('d', job('d'), current.signal);
	old.abort();
	const later = cache.get('e', job('e'), current.signal);
	assert.deepEqual(started, ['a', 'b']);
	finish.get('a')();
	await new Promise(setImmediate);
	assert.deepEqual(started, ['a', 'b', 'd'], 'c was wanted by the old view only');
	finish.get('b')(); finish.get('d')();
	await shared;
	await new Promise(setImmediate);
	finish.get('e')();
	await later;
	assert.deepEqual((await settled).map(result => result.status), ['fulfilled', 'fulfilled', 'rejected', 'fulfilled']);
	assert.deepEqual(['a', 'b', 'c', 'd', 'e'].filter(name => cache.peek(name)), ['d', 'e'], 'oldest first out');
	// What was cancelled can be asked for again.
	const again = cache.get('c', job('c'), current.signal);
	await new Promise(setImmediate);
	finish.get('c')();
	assert.equal((await again).samples.length, 100);
}

function sameSamples(actual, expected, label) {
	assert.equal(actual.length, expected.length, `${label}: sample count`);
	for (let i = 0; i < expected.length; i++) {
		if (!Object.is(actual[i], expected[i])) assert.fail(`${label}: sample ${i} is ${actual[i]}, expected ${expected[i]}`);
	}
}

async function main() {
	const wasm = await import(path.join(root, 'media', 'wasm', 'tiff-wasm.js'));
	await wasm.default({ module_or_path: fs.readFileSync(path.join(root, 'media', 'wasm', 'tiff-wasm.wasm')) });

	// Repository files: ranged equals whole, for every plane, plus a region.
	const samples = fs.readdirSync(path.join(root, 'test-samples', 'scientific')).filter(name => name.endsWith('.czi'));
	let planes = 0;
	for (const name of samples) {
		const bytes = fs.readFileSync(path.join(root, 'test-samples', 'scientific', name));
		const reader = rangedReader(wasm, bytes);
		const selectors = JSON.parse(reader.layout({}).metadataJson).selectors || [];
		const combos = [{}];
		for (const selector of selectors) {
			const next = [];
			for (const combo of combos) for (let i = 0; i < selector.size; i++) next.push({ ...combo, [selector.name]: i });
			combos.splice(0, combos.length, ...next);
		}
		for (const indices of combos) {
			const whole = wasm.decode_czi_fast(new Uint8Array(bytes), JSON.stringify({ indices }));
			const expected = whole.take_data_as_f32();
			const ranged = reader.region(indices, 1);
			assert.equal(ranged.width, whole.width, `${name} width`);
			sameSamples(ranged.data, expected, `${name} ${JSON.stringify(indices)}`);
			const rect = { x: 3, y: 2, width: Math.max(1, whole.width - 7), height: Math.max(1, whole.height - 5) };
			const part = reader.region(indices, 1, rect);
			const cut = new Float32Array(rect.width * rect.height * whole.channels);
			for (let y = 0; y < rect.height; y++) {
				cut.set(expected.subarray(((rect.y + y) * whole.width + rect.x) * whole.channels, ((rect.y + y) * whole.width + rect.x + rect.width) * whole.channels), y * rect.width * whole.channels);
			}
			sameSamples(part.data, cut, `${name} ${JSON.stringify(indices)} region`);
			planes++;
		}
	}

	// Synthetic pyramid: stored levels equal the full plane sampled at their factor.
	const { bytes, extent } = syntheticPyramid();
	const reader = rangedReader(wasm, bytes);
	for (const c of [0, 1]) {
		const layout = reader.layout({ C: c });
		assert.deepEqual(layout.factors, [1, 2, 4]);
		assert.equal(layout.width, extent.width);
		const full = reader.region({ C: c }, 1);
		for (let y = 0; y < extent.height; y++) for (let x = 0; x < extent.width; x++) {
			assert.equal(full.data[y * extent.width + x], value(extent.x + x, extent.y + y, c), `full plane at ${x},${y}`);
		}
		for (const factor of [2, 4]) {
			for (const rect of [undefined, { x: 8, y: 4, width: 60, height: 40 }]) {
				const r = rect || { x: 0, y: 0, width: extent.width, height: extent.height };
				const region = reader.region({ C: c }, factor, rect);
				assert.equal(region.plan.sourceFactor, factor, `factor ${factor} reads its stored level`);
				assert.equal(region.width, Math.ceil(r.width / factor));
				assert.equal(region.height, Math.ceil(r.height / factor));
				const expected = new Float32Array(region.width * region.height);
				for (let y = 0; y < region.height; y++) for (let x = 0; x < region.width; x++) {
					expected[y * region.width + x] = full.data[(r.y + y * factor) * extent.width + r.x + x * factor];
				}
				sameSamples(region.data, expected, `C${c} factor ${factor} ${rect ? 'region' : 'plane'}`);
			}
		}
		// Between stored levels the coarser-or-equal one is read.
		assert.equal(reader.region({ C: c }, 3).plan.sourceFactor, 2);
		assert.equal(reader.region({ C: c }, 64).plan.sourceFactor, 4);
		// A region reads only the subblocks it touches.
		assert.equal(reader.region({ C: c }, 1, { x: 0, y: 0, width: 10, height: 10 }).plan.ranges.length, 1);
	}
	// What no tile covers is shown as 0 and is no measurement: a gap in the
	// mosaic does not pull the value range down to 0.
	const tile = (x, c, z, fill) => ({ dims: [['X', x, 8, 8], ['Y', 0, 8, 8], ['C', c, 1, 1], ['Z', z, 1, 1]], fill });
	const sparse = mosaicFile([tile(0, 0, 0, 500), tile(12, 0, 0, 700), tile(0, 1, 1, 900)]);
	for (const [name, plane] of [
		['whole', wasm.decode_czi_fast(new Uint8Array(sparse), '{}')],
		['ranged', wasm.decode_czi_region(...regionArguments(wasm, sparse, {}))],
	]) {
		assert.deepEqual([plane.width, plane.height], [20, 8], name);
		assert.deepEqual([plane.data_min, plane.data_max], [500, 700], `${name}: value range without the gap`);
		const data = plane.take_data_as_f32();
		assert.deepEqual([data[7], data[8], data[11], data[12]], [500, 0, 0, 700], name);
	}
	// A coordinate without tiles needs no reads and is an empty plane.
	const missing = rangedReader(wasm, sparse);
	const empty = missing.region({ C: 1, Z: 0 }, 1);
	// Its size is that of the other planes.
	assert.deepEqual([empty.width, empty.height, empty.plan.ranges.length], [20, 8, 0]);
	assert.ok(empty.data.every(sample => sample === 0));
	assert.equal(JSON.parse(missing.layout({ C: 1, Z: 0 }).metadataJson).notice, 'This plane was not acquired');

	await checkScene(wasm);
	await checkTileCache();
	await checkFailures();
	console.log(`CZI ranged access: ${planes} planes of ${samples.length} files equal the whole-file decode; synthetic pyramid levels exact at factors 2 and 4`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
