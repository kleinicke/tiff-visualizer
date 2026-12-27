/**
 * The EXR "Channels" selector (crates/image-decoders/src/formats/exr.rs,
 * `exr_channel_groups`, `exr_choose_part_group`): every group of the
 * committed multi-channel and multi-part EXR fixtures, decoded through each
 * path the viewer uses.
 *
 *   (a) The eager decode matches its golden in test/goldens/ (the selector's
 *       labels, the shown channels and their samples). Regenerate
 *       deliberately with `npm run goldens:capture`.
 *   (b) The planar decode (the worker's path) and the ZIP16 block plan (the
 *       parallel path) return exactly the eager samples and range for the
 *       same group.
 *   (c) The Blender-style multilayer fixture's samples equal the values its
 *       generator wrote (`multilayer_fixture_bytes` in exr.rs), channel by
 *       channel, so the goldens did not freeze a wrong channel.
 *
 * Run with: node test/exr-channels-test.js
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { listCases } = require('./lib/decoder-cases');
const { assertMatchesGolden } = require('./lib/golden-io');

const wasmJs = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.js');
const wasmBin = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.wasm');

/** The multilayer fixture's channels, in the order exr.rs's generator lists them. */
const MULTILAYER = [
	'ViewLayer.Combined.A', 'ViewLayer.Combined.B', 'ViewLayer.Combined.G', 'ViewLayer.Combined.R',
	'ViewLayer.Depth.Z',
	'ViewLayer.Normal.X', 'ViewLayer.Normal.Y', 'ViewLayer.Normal.Z',
	'ViewLayer.Vector.W', 'ViewLayer.Vector.X', 'ViewLayer.Vector.Y', 'ViewLayer.Vector.Z',
];

/** The multi-part fixture's parts and channels, as exr.rs's generator writes them. */
const MULTIPART = [
	['beauty', ['A', 'B', 'G', 'R']],
	['depth', ['Z']],
	['normal', ['X', 'Y', 'Z']],
	['albedo', ['albedo.B', 'albedo.G', 'albedo.R']],
];

/** `multipart_sample` in exr.rs; `part` is the shown part's name. */
function multipartSample(part, name, pixel) {
	const p = MULTIPART.findIndex(([partName]) => partName === part);
	if (part === 'depth' && pixel === 3) { return NaN; }
	return p * 100 + MULTIPART[p][1].indexOf(name) * 10 + pixel * 0.25 - 50;
}

/** `fixture_sample` in exr.rs: every value is exact in half precision. */
function multilayerSample(name, pixel) {
	if (name === 'ViewLayer.Depth.Z') {
		return pixel === 0 ? 1e10 : pixel === 1 ? NaN : 2 + pixel * 0.25;
	}
	return (MULTILAYER.indexOf(name) * 100 + pixel) / 8 - 20;
}

function sameBits(a, b) {
	return a.length === b.length && Buffer.from(a.buffer, a.byteOffset, a.byteLength)
		.equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
}

function joinBlocks(bytes, offsets, counts) {
	const total = counts.reduce((sum, count) => sum + count, 0);
	const joined = new Uint8Array(total);
	for (let i = 0, at = 0; i < counts.length; i++) {
		joined.set(bytes.subarray(offsets[i], offsets[i] + counts[i]), at);
		at += counts[i];
	}
	return joined;
}

async function main() {
	assert.ok(fs.existsSync(wasmBin), 'media/wasm/tiff-wasm.wasm is missing: run `npm run build:wasm` first');
	const wasm = await import(require('url').pathToFileURL(wasmJs).href);
	await wasm.default({ module_or_path: fs.readFileSync(wasmBin) });

	const cases = listCases().filter(kase => kase.format === 'exr');
	assert.ok(cases.length >= 19, `expected the EXR channel cases, found ${cases.length}`);
	let checked = 0;
	for (const kase of cases) {
		const bytes = new Uint8Array(kase.bytes);
		const group = kase.options.channelGroup >>> 0;

		const eager = wasm.decode_exr_channels(bytes, group, '', false);
		const data = eager.take_data_as_f32();
		const metadata = JSON.parse(eager.metadata_json);
		const displayed = eager.displayed_channels_csv.split(',');
		const live = {
			width: eager.width, height: eager.height, channels: eager.channels, data,
			metadata: {
				...metadata,
				channelNames: eager.channel_names_csv.split(','),
				displayedChannels: displayed,
				dataType: eager.data_type === 1016 ? 'float16' : 'float32',
				dataMin: eager.data_min,
				dataMax: eager.data_max,
			},
		};
		const range = [eager.data_min, eager.data_max];
		eager.free();
		assertMatchesGolden(kase, live);

		// The selector contract the viewer's plane overlay reads.
		const [selector] = metadata.selectors;
		assert.equal(selector.name, 'Channels', `${kase.id}: selector name`);
		assert.equal(selector.labels.length, selector.size, `${kase.id}: one label per group`);
		const shown = Math.min(group, selector.size - 1);
		assert.equal(selector.value, shown, `${kase.id}: clamped group`);
		assert.deepEqual(metadata.selectedIndices, { Channels: shown }, `${kase.id}: selected index`);
		assert.equal(metadata.channelGroup, selector.labels[shown], `${kase.id}: shown label`);

		// The worker decodes planar; it must show the same samples.
		const planar = wasm.decode_exr_channels(bytes, group, '', true);
		assert.ok(sameBits(planar.take_data_as_f32(), data), `${kase.id}: planar samples`);
		assert.deepEqual([planar.data_min, planar.data_max], range, `${kase.id}: planar range`);
		planar.free();

		// The parallel path decodes the same group from its block plan.
		const plan = wasm.exr_zip_f32_plan_channels(bytes, group, '');
		if (plan) {
			if (kase.sourceFile === 'exr_multipart_aovs.exr') {
				assert.equal(plan.offsets.length, 0, `${kase.id}: one part's blocks are joined`);
			}
			assert.deepEqual(Array.from(plan.displayed_names), displayed, `${kase.id}: plan channels`);
			assert.deepEqual(JSON.parse(plan.metadata_json), metadata, `${kase.id}: plan selector`);
			const counts = plan.counts;
			const offsets = plan.offsets;
			const blob = offsets.length ? joinBlocks(bytes, offsets, counts) : plan.take_compressed();
			const rows = Uint32Array.from(plan.y_coordinates, y => Math.min(16, plan.height - (y - plan.data_y)));
			const part = wasm.decode_exr_zip_f32_blocks_selected(blob, counts, rows, plan.width, plan.channel_kinds, plan.selection);
			assert.ok(sameBits(part.take_data(), data), `${kase.id}: block-plan samples`);
			assert.deepEqual([part.min, part.max], range, `${kase.id}: block-plan range`);
			part.free();
			plan.free();
		} else {
			// The PIZ-compressed albedo part is the only multi-part choice without a plan;
			// subsampled channels have none either.
			const pizPart = metadata.exrPart === 'albedo';
			const subsampled = /luminance_chroma|subsampled/.test(kase.sourceFile);
			assert.ok(subsampled || (!kase.sourceFile.includes('zip') && (kase.sourceFile !== 'exr_multipart_aovs.exr' || pizPart)),
				`${kase.id}: a ZIP16 image must keep its block plan`);
		}

		if (kase.sourceFile === 'exr_multipart_aovs.exr') {
			assert.deepEqual(selector.labels, ['beauty.RGBA', 'depth.Z', 'normal.XYZ', 'albedo.RGB'], `${kase.id}: every part listed`);
			const part = metadata.exrPart;
			assert.equal(part, MULTIPART[shown][0], `${kase.id}: shown part`);
			const pixels = live.width * live.height;
			for (let pixel = 0; pixel < pixels; pixel++) {
				displayed.forEach((name, channel) => {
					const expected = Math.fround(multipartSample(part, name, pixel));
					const actual = data[pixel * displayed.length + channel];
					assert.ok(Object.is(actual, expected), `${kase.id}: ${part} ${name} at ${pixel} is ${actual}, expected ${expected}`);
				});
			}
		}
		if (kase.sourceFile === 'exr_multilayer_aovs.exr') {
			const pixels = live.width * live.height;
			for (let pixel = 0; pixel < pixels; pixel++) {
				displayed.forEach((name, channel) => {
					const expected = multilayerSample(name, pixel);
					const actual = data[pixel * displayed.length + channel];
					assert.ok(Object.is(actual, Math.fround(expected)), `${kase.id}: ${name} at ${pixel} is ${actual}, expected ${expected}`);
				});
			}
		}
		checked++;
	}

	// A label picked in one frame of a sequence names the same layer in the
	// next; a file without it shows the requested group instead.
	const sample = name => new Uint8Array(fs.readFileSync(path.join(__dirname, '..', 'test-samples', name)));
	const byLabel = wasm.decode_exr_channels(sample('exr_multilayer_aovs.exr'), 0, 'ViewLayer.Normal.XYZ', true);
	assert.equal(byLabel.displayed_channels_csv, 'ViewLayer.Normal.X,ViewLayer.Normal.Y,ViewLayer.Normal.Z');
	assert.equal(JSON.parse(byLabel.metadata_json).selectedIndices.Channels, 2);
	byLabel.free();
	const absent = wasm.decode_exr_channels(sample('exr_zip_rgbaz_f32.exr'), 0, 'ViewLayer.Normal.XYZ', true);
	assert.equal(absent.displayed_channels_csv, 'R,G,B,A');
	absent.free();
	const planByLabel = wasm.exr_zip_f32_plan_channels(sample('exr_zip_rgbaz_f32.exr'), 0, 'Z');
	assert.deepEqual(Array.from(planByLabel.displayed_names), ['Z']);
	planByLabel.free();

	// Luminance/chroma files show the colour OpenEXR's RgbaInputFile reads
	// from them, which OpenEXR wrote beside each as plain RGB(A) halves.
	for (const name of ['exr_luminance_chroma_zip', 'exr_luminance_chroma_b44']) {
		for (const planar of [false, true]) {
			const ours = wasm.decode_exr_channels(sample(`${name}.exr`), 0, '', planar);
			const theirs = wasm.decode_exr_channels(sample(`${name}_ref.exr`), 0, '', false);
			assert.ok(sameBits(ours.take_data_as_f32(), theirs.take_data_as_f32()), `${name}: OpenEXR's colours (planar ${planar})`);
			assert.equal(ours.data_type, 1016, `${name}: half float`);
			ours.free();
			theirs.free();
		}
	}

	// The default display of a plain RGBA file has nothing else to offer.
	const plain = wasm.decode_exr_fast(new Uint8Array(fs.readFileSync(path.join(__dirname, '..', 'test-samples', 'exr_zip_rgbaz_f32.exr'))));
	assert.deepEqual(JSON.parse(plain.metadata_json).selectors[0].labels, ['RGBA', 'Z']);
	plain.free();

	console.log(`✅ EXR channel groups: ${checked} cases match their goldens on every decode path`);
}

main().catch(error => {
	console.error('❌ EXR channel group test failed:');
	console.error(error);
	process.exit(1);
});
