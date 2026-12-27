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

	for (const name of ['subifd_pyramid_u16.tif', 'subifd_pyramid_rgb8_bigtiff.tif']) {
		const original = new Uint8Array(fs.readFileSync(path.join(root, 'test-samples', name)));

		// Unlinked, the file is one page with two unreachable levels.
		const before = pages.parsePageDirectory(wasm.tiff_page_directory(original));
		assert.strictEqual(before.length, 1, name);
		assert.strictEqual(before[0].subIfdCount, 2, name);

		const bytes = original.slice();
		assert.strictEqual(subifd.linkSubIfdOverviews(bytes), 2, `${name}: both levels linked`);
		assert.strictEqual(subifd.linkSubIfdOverviews(bytes), 0, `${name}: linking again changes nothing`);
		const changed = bytes.reduce((count, value, index) => count + (value !== original[index] ? 1 : 0), 0);
		assert.ok(changed > 0 && changed <= 16, `${name}: only next-IFD fields change (${changed} bytes)`);

		const directory = pages.parsePageDirectory(wasm.tiff_page_directory(bytes));
		assert.deepStrictEqual(directory.map(entry => [entry.kind, entry.parent, entry.reduction, entry.width, entry.height]),
			[['image', null, 1, 200, 136], ['overview', 0, 2, 100, 68], ['overview', 0, 4, 50, 34]], name);
		assert.ok(pages.isPyramidal(directory));

		// A window narrower than the smallest level opens at it once the full
		// image is over the budget, exactly as for an IFD pyramid.
		const chosen = pages.chooseOpenLevel(directory, 0, 40, () => true, 1, 1000);
		assert.strictEqual(chosen.index, 2, name);

		const full = samplesOf(wasm.decode_tiff_page(bytes, 0));
		const unlinkedFull = samplesOf(wasm.decode_tiff_page(original, 0));
		assert.deepStrictEqual(full, unlinkedFull, `${name}: the full page is unaffected`);
		for (const level of directory.slice(1)) {
			const got = samplesOf(wasm.decode_tiff_page(bytes, level.index));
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
			const region = wasm.decode_tiff_region(bytes, level.index, 3, 5, 31, 17);
			const regionData = region.take_data_as_f32();
			for (let y = 0; y < 17; y++) {
				for (let x = 0; x < 31; x++) {
					for (let c = 0; c < got.channels; c++) {
						assert.strictEqual(regionData[(y * 31 + x) * got.channels + c],
							got.data[((y + 5) * got.width + x + 3) * got.channels + c], `${name} region ${x},${y},${c}`);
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
		assert.strictEqual(subifd.linkSubIfdOverviews(unmarked), 0, `${name}: unmarked SubIFDs stay unlinked`);
		assert.strictEqual(pages.parsePageDirectory(wasm.tiff_page_directory(unmarked)).length, 1);
	}

	// Not TIFFs, truncated files and files without SubIFDs are left alone.
	assert.strictEqual(subifd.linkSubIfdOverviews(new Uint8Array(4)), 0);
	assert.strictEqual(subifd.linkSubIfdOverviews(new Uint8Array(64)), 0);
	const plain = new Uint8Array(fs.readFileSync(path.join(root, 'test-samples', 'bigtiff_u16.tif')));
	const plainCopy = plain.slice();
	assert.strictEqual(subifd.linkSubIfdOverviews(plainCopy), 0);
	assert.deepStrictEqual(plainCopy, plain);

	console.log('SubIFD pyramid tests passed');
})().catch(error => { console.error(error); process.exit(1); });
