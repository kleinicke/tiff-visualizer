/**
 * A pyramid stored in SubIFDs (OME-TIFF, tifffile's `subifds=`) must open like
 * one stored as reduced-resolution pages: its levels are overviews the open
 * level and region reads can select, and each level decodes to the samples the
 * file stores for it. SubIFDs that are not overviews (a DNG's raw image under a
 * thumbnail) must be left alone.
 *
 * The fixtures hold every second and every fourth pixel of the full image as
 * their two levels, so the expected samples come from the full decode.
 *
 * Run with: node test/tiff-subifd-pyramid-test.js
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const wasmJs = path.join(root, 'media', 'wasm', 'tiff-wasm.js');
const wasmBin = path.join(root, 'media', 'wasm', 'tiff-wasm.wasm');

async function load(relative) {
	const outfile = path.join(os.tmpdir(), `${relative.replace(/[\\/]/g, '-')}-${process.pid}.mjs`);
	await esbuild.build({
		entryPoints: [path.join(root, 'media', 'modules', `${relative}.ts`)],
		bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
	});
	return import(pathToFileURL(outfile).href);
}

function samplesOf(result) {
	// 8- and 16-bit samples are exact in the float carrier this entry point returns.
	return { width: result.width, height: result.height, channels: result.channels, data: Array.from(result.get_data_as_f32()) };
}

(async () => {
	assert.ok(fs.existsSync(wasmBin), 'media/wasm/tiff-wasm.wasm is missing: run `npm run build:wasm`');
	const wasm = await import(pathToFileURL(wasmJs).href);
	await wasm.default({ module_or_path: fs.readFileSync(wasmBin) });
	const subifd = await load('scene/tiff-subifd');
	const pages = await load('tiff-pages');
	const { RangedTiff } = await load('ranged-tiff');
	const { MemoryByteSource } = await load('tiff-byte-source');
	const { countTiffImages } = await load('ranged-datasets');
	const openBytes = bytes => RangedTiff.open(new MemoryByteSource(bytes.slice().buffer), wasm);
	const imagesIn = bytes => countTiffImages((offset, length) => bytes.subarray(offset, offset + length), 256);

	for (const name of ['subifd_pyramid_u16.tif', 'subifd_pyramid_rgb8_bigtiff.tif']) {
		const original = new Uint8Array(fs.readFileSync(path.join(root, 'test-samples', name)));

		assert.strictEqual(await imagesIn(original), 2, `${name}: opens in parts`);
		const tiff = await openBytes(original);
		const directory = tiff.pageDirectory;
		assert.strictEqual(tiff.chainLength, 1, `${name}: levels are not pages`);
		assert.deepStrictEqual(directory.map(entry => [entry.kind, entry.parent, entry.reduction, entry.width, entry.height]),
			[['image', null, 1, 200, 136], ['overview', 0, 2, 100, 68], ['overview', 0, 4, 50, 34]], name);
		assert.ok(pages.isPyramidal(directory));

		// A window narrower than the smallest level opens at it once the full
		// image is over the budget, exactly as for an IFD pyramid.
		const chosen = pages.chooseOpenLevel(directory, 0, 40, () => true, 1, 1000);
		assert.strictEqual(chosen.index, 2, name);

		const full = samplesOf(wasm.decode_tiff_page(original, 0));
		const read = async (index, rect) => samplesOf(wasm.decode_tiff_page((await tiff.read(index, rect)).bytes, 0));
		assert.deepStrictEqual(await read(0, null), full, `${name}: the full page read by its blocks`);
		for (const level of directory.slice(1)) {
			const got = await read(level.index, null);
			assert.deepStrictEqual([got.width, got.height, got.channels], [level.width, level.height, full.channels], name);
			let checked = 0;
			for (let y = 0; y < got.height; y++) {
				for (let x = 0; x < got.width; x++) {
					for (let c = 0; c < got.channels; c++) {
						const expected = full.data[((y * level.reduction) * full.width + x * level.reduction) * full.channels + c];
						if (got.data[(y * got.width + x) * got.channels + c] !== expected) {
							assert.fail(`${name} level 1/${level.reduction} differs at ${x},${y},${c}`);
						}
						checked++;
					}
				}
			}
			assert.strictEqual(checked, level.width * level.height * full.channels);

			// A rectangle of the level, as zooming reads it.
			const part = await tiff.read(level.index, { x: 3, y: 5, width: 31, height: 17 });
			const region = samplesOf(wasm.decode_tiff_page(part.bytes, 0));
			assert.ok(part.x <= 3 && part.y <= 5 && part.x + part.width >= 34 && part.y + part.height >= 22, name);
			for (let y = 0; y < region.height; y++) {
				for (let x = 0; x < region.width; x++) {
					for (let c = 0; c < got.channels; c++) {
						assert.strictEqual(region.data[(y * region.width + x) * got.channels + c],
							got.data[((y + part.y) * got.width + x + part.x) * got.channels + c], `${name} region ${x},${y},${c}`);
					}
				}
			}
		}

		// SubIFDs not marked as reduced-resolution images are not a pyramid.
		const unmarked = original.slice();
		const info = subifd.inspectTiffRoot(unmarked);
		const view = new DataView(unmarked.buffer);
		const big = view.getUint16(2, true) === 43;
		const first = info.subIfdOffsets[0];
		const count = big ? Number(view.getBigUint64(first, true)) : view.getUint16(first, true);
		let cleared = false;
		for (let i = 0; i < count; i++) {
			const entry = first + (big ? 8 : 2) + i * (big ? 20 : 12);
			if (view.getUint16(entry, true) === 254) { view.setUint32(entry + (big ? 12 : 8), 0, true); cleared = true; }
		}
		assert.ok(cleared, `${name}: fixture level carries NewSubfileType`);
		assert.strictEqual((await openBytes(unmarked)).pageDirectory.length, 1, `${name}: unmarked SubIFDs are no levels`);
	}

	const plain = new Uint8Array(fs.readFileSync(path.join(root, 'test-samples', 'bigtiff_u16.tif')));
	assert.strictEqual(await imagesIn(plain), 1);
	assert.strictEqual(await imagesIn(new Uint8Array(4)), 0);
	assert.strictEqual(await imagesIn(new Uint8Array(64)), 0);
	const stack = new Uint8Array(fs.readFileSync(path.join(root, 'test-samples', 'lzma_rgba_u16_pages.tif')));
	assert.strictEqual(await imagesIn(stack), 3);

	console.log('SubIFD pyramid tests passed');
})().catch(error => { console.error(error); process.exit(1); });
