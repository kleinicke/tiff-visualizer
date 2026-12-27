/**
 * The parallel decode path must produce EXACTLY what the single-threaded one
 * does — otherwise a file's pixels depend on how many workers were free.
 *
 * `tiff_float_strip_plan` splits a TIFF into units of work: one strip, or one
 * whole tile ROW. This test does what media/modules/strip-parallel-decode.ts
 * does — slice the file into per-range blobs, decode each range on its own,
 * assemble, apply orientation — and asserts the result is identical to
 * `decode_tiff` on the whole file, sample for sample, for every eligible file.
 *
 * Both worker entry points are covered: `decode_tiff_float_strip_range` (f32
 * samples) and `decode_tiff_strip_range_raw` (native little-endian bytes in the
 * carrier the renderer wants).
 *
 * Run with: node test/strip-parallel-conformance-test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const samplesDir = path.join(__dirname, '..', 'test-samples');
const wasmJs = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.js');
const wasmBin = path.join(__dirname, '..', 'media', 'wasm', 'tiff-wasm.wasm');
const codecJs = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.js');
const codecBin = path.join(__dirname, '..', 'media', 'wasm', 'codec-wasm.wasm');

/** Mirrors `carrierFor` in strip-parallel-decode.ts. */
function carrierFor(bitsPerSample, sampleFormat) {
	if (sampleFormat === 1 && bitsPerSample === 8) { return 'u8'; }
	if (sampleFormat === 1 && bitsPerSample === 16) { return 'u16'; }
	if (sampleFormat === 3 && bitsPerSample === 32) { return 'f32'; }
	return null;
}

/** Split `unitCount` units into `parts` contiguous ranges, as the pool does. */
function splitRanges(unitCount, parts) {
	const ranges = [];
	const per = Math.max(1, Math.floor(unitCount / parts));
	let cursor = 0;
	while (cursor < unitCount) {
		const last = ranges.length === parts - 1 ? unitCount : Math.min(unitCount, cursor + per);
		ranges.push({ first: cursor, last });
		cursor = last;
		if (ranges.length === parts) { break; }
	}
	if (cursor < unitCount) { ranges[ranges.length - 1].last = unitCount; }
	return ranges;
}

function applyOrientation(source, width, height, channels, orientation) {
	if (orientation === 1) { return source; }
	const transposes = orientation >= 5 && orientation <= 8;
	const outputWidth = transposes ? height : width;
	const outputHeight = transposes ? width : height;
	const output = new source.constructor(source.length);
	for (let y = 0; y < outputHeight; y++) {
		for (let x = 0; x < outputWidth; x++) {
			let sx, sy;
			switch (orientation) {
				case 2: sx = width - 1 - x; sy = y; break;
				case 3: sx = width - 1 - x; sy = height - 1 - y; break;
				case 4: sx = x; sy = height - 1 - y; break;
				case 5: sx = y; sy = x; break;
				case 6: sx = y; sy = height - 1 - x; break;
				case 7: sx = width - 1 - y; sy = height - 1 - x; break;
				case 8: sx = width - 1 - y; sy = x; break;
			}
			const from = (sy * width + sx) * channels;
			output.set(source.subarray(from, from + channels), (y * outputWidth + x) * channels);
		}
	}
	return output;
}

// Predictor 2 wraps at the sample width. Encode differences from known
// values independently of the decoder, including partial pixels at SIMD
// boundaries, carries into the high byte, and a fresh start for each row.
function checkHorizontalPredictor(mod) {
	const { deflateSync } = require('node:zlib');
	for (const bytes of [1, 2]) {
		for (const channels of [1, 2, 3, 4, 5]) {
			for (const width of [1, 15, 16, 17, 31, 32, 33, 63, 64, 65, 71, 79]) {
				const samples = width * channels;
				const expected = Buffer.alloc(samples * bytes * 3);
				const encoded = Buffer.alloc(expected.length);
				const mask = bytes === 1 ? 255 : 65535;
				const sample = i => (i * 7369 + (i % 7) * 253 + mask) & mask;
				for (const little of [true, false]) {
					for (let i = 0; i < samples * 3; i++) {
						const diff = sample(i) - (i % samples < channels ? 0 : sample(i - channels));
						expected.writeUIntLE(sample(i), i * bytes, bytes);
						if (little) encoded.writeUIntLE(diff & mask, i * bytes, bytes);
						else encoded.writeUIntBE(diff & mask, i * bytes, bytes);
					}
					const data = deflateSync(encoded);
					const actual = mod.decode_tiff_strip_range_raw(data, Uint32Array.of(data.length), 0,
						width, 3, channels, bytes * 8, 8, 3, 2, 1, little, 1, 1, 0, 0, 1, 0, channels < 3 ? 1 : 2);
					assert.deepStrictEqual(Buffer.from(actual), expected,
						`Predictor 2: ${bytes} bytes, ${channels} channels, width ${width}, LE ${little}`);
				}
			}
		}
	}
}

// Encode byte planes independently. Compare all bits before the display
// conversion, including float64 low words, NaN payloads and the scalar tail.
function checkFloatPredictor(mod) {
	const { deflateSync } = require('node:zlib');
	for (const bytes of [2, 4, 8]) {
		for (const channels of [1, 3]) {
			for (const width of [15, 16, 17, 37]) {
				const samples = width * channels;
				const row = samples * bytes;
				const expected = Uint8Array.from({ length: 3 * row }, (_, i) => (i * 37 + (i >> 3) * 11) & 255);
				if (bytes === 8) expected.set([1, 0, 0, 0, 0, 0, 248, 127]);
				const encoded = new Uint8Array(expected.length);
				for (let start = 0; start < expected.length; start += row) {
					for (let i = 0; i < row; i++) {
						encoded[start + i] = expected[start + (i % samples) * bytes + bytes - 1 - Math.floor(i / samples)];
					}
					for (let i = row - 1; i >= channels; i--) {
						encoded[start + i] -= encoded[start + i - channels];
					}
				}
				const data = deflateSync(encoded);
				for (const little of [true, false]) {
					const actual = mod.decode_tiff_strip_range_raw(data, Uint32Array.of(data.length), 0,
						width, 3, channels, bytes * 8, 8, 3, 3, 3, little, 1, 1, 0, 0, 1, 0, channels === 1 ? 1 : 2);
					assert.deepEqual(actual, expected, `Predictor 3: ${bytes} bytes, ${channels} channels, width ${width}, LE ${little}`);
				}
			}
		}
	}
}

async function main() {
	if (!fs.existsSync(wasmBin)) {
		console.log('⚠️  media/wasm/tiff-wasm.wasm not found — run `npm run build:wasm` first. Skipping.');
		return;
	}

	console.log('🧪 Running strip/tile-parallel conformance tests...\n');
	const extraFiles = process.argv.slice(2)
		.map(file => path.resolve(file))
		.filter(file => /\.(tif|tiff)$/i.test(file) && fs.existsSync(file));

	// Both builds are swept. The core is allowed to PLAN an extended codec so
	// speculative routing can reserve it for the pool, but only the codec build
	// executes those ranges. Every executable plan must equal whole-image decode.
	const totals = { eligible: 0, tiled: 0, planar: 0, oriented: 0, codecs: new Set() };
	for (const [label, js, bin] of [
		['core module', wasmJs, wasmBin],
		['codec module', codecJs, codecBin],
	]) {
		if (!fs.existsSync(bin)) {
			console.log(`⚠️  ${path.basename(bin)} not found — skipping the ${label} sweep.`);
			continue;
		}
		const mod = await import(js.replace(/\\/g, '/'));
		await mod.default({ module_or_path: fs.readFileSync(bin) });
		console.log(`— ${label} —`);
		checkHorizontalPredictor(mod);
		checkFloatPredictor(mod);
		const swept = await sweep(mod, label === 'core module', extraFiles);
		totals.eligible += swept.eligible;
		totals.tiled += swept.tiled;
		totals.planar += swept.planar;
		totals.oriented += swept.oriented;
		for (const codec of swept.codecs) { totals.codecs.add(codec); }
	}

	assert.ok(totals.eligible >= 10,
		`expected the plan to accept a decent share of the corpus, got ${totals.eligible}`);
	assert.ok(totals.tiled >= 3, `expected tiled files to be eligible, got ${totals.tiled}`);
	assert.ok(totals.planar >= 2, `expected planar files to be eligible, got ${totals.planar}`);
	assert.ok(totals.oriented >= 8, `expected oriented files to be eligible, got ${totals.oriented}`);
	// The point of the change: the block-only codecs are no longer excluded.
	for (const compression of [50000, 34925, 34887]) {
		assert.ok(totals.codecs.has(compression),
			`compression ${compression} should be eligible for parallel decode`);
	}

	console.log(`\n🎉 Parallel decode matches the single-threaded decode on ${totals.eligible} files (${totals.tiled} tiled), codecs: ${[...totals.codecs].sort((a, b) => a - b).join(', ')}.\n`);
}

async function sweep(mod, coreBuild, extraFiles) {
	const { packTiffRange } = await import('../out/media/modules/strip-parallel-decode.js');

	// libtiff via tiffcp -c zip:3, with either -s -r 2 or -t -w 16 -l 16.
	// These independent samples catch predictor errors shared by both decoders.
	const files = [
		...['rgb32-strip.tiff', 'rgba16-tile.tiff'].map(name => ({
			name, fullPath: path.join(samplesDir, 'predictors', name), knownFloatPattern: true,
		})),
		...fs.readdirSync(samplesDir).filter(name => /\.(tif|tiff)$/i.test(name)).sort()
			.map(name => ({ name, fullPath: path.join(samplesDir, name) })),
		...extraFiles.map(fullPath => ({ name: path.basename(fullPath), fullPath })),
	];
	let eligible = 0;
	let tiled = 0;
	let planar = 0;
	let oriented = 0;
	const codecs = new Set();

	for (const entry of files) {
		const file = entry.name;
		const bytes = new Uint8Array(fs.readFileSync(entry.fullPath));

		let plan;
		try { plan = mod.tiff_float_strip_plan(bytes); } catch { plan = null; }
		if (entry.knownFloatPattern) assert.ok(plan, file + ': expected a float plan');
		if (!plan) { continue; }
		const extended = new Set([34887, 34925, 50001, 34712, 33003, 33004, 33005, 34934, 22610]);
		if (coreBuild && extended.has(plan.compression)) { plan.free(); continue; }

		// Ground truth: the ordinary whole-file decode.
		let reference;
		try {
			const decoded = mod.decode_tiff(bytes);
			try { reference = decoded.take_data_as_f32(); } finally { decoded.free(); }
		} catch (error) {
			// A file the plan accepts but the normal path rejects would mean the
			// two disagree about what is decodable, which is itself a bug.
			assert.fail(`${file}: plan accepted the file but decode_tiff failed: ${error}`);
		}

		if (entry.knownFloatPattern) {
			assert.equal(plan.predictor, 3);
			assert.equal(reference.length, 37 * 19 * (file.startsWith('rgba') ? 4 : 3));
			for (let i = 0; i < reference.length; i++) {
				assert.equal(reference[i], (i % 531 - 265) / 8, file + ': source sample ' + i);
			}
		}

		const blocksPerUnit = plan.blocks_per_unit;
		const unitCount = plan.strip_count;
		const offsets = plan.offsets;
		const counts = plan.counts;
		const { width, height, channels, bits_per_sample: bits, sample_format: format } = plan;
		const outputChannels = plan.photometric_interpretation === 5 ? 3 : channels;
		const isTiled = plan.tile_length > 0;
		eligible++;
		if (isTiled) { tiled++; }
		if (plan.planar_configuration === 2) { planar++; }
		if (plan.orientation !== 1) { oriented++; }
		codecs.add(plan.compression);

		const carrier = carrierFor(bits, format);
		const tables = plan.jpeg_tables;
		// Exercise full worker counts and an uneven three-way split.
		const splits = new Set([1, 2, 3, 4, 8].map(n => Math.min(n, unitCount)));
		for (const raw of carrier ? [false, true] : [false]) {
			for (const parts of splits) {
				const ranges = splitRanges(unitCount, parts);
				const total = width * height * outputChannels;
				const assembled = raw
					? (carrier === 'u8' ? new Uint8Array(total)
						: carrier === 'u16' ? new Uint16Array(total) : new Float32Array(total))
					: new Float32Array(total);

				for (const range of ranges) {
					const firstBlock = range.first * blocksPerUnit;
					const lastBlock = range.last * blocksPerUnit;
					const { blob, rangeCounts } = packTiffRange(bytes, offsets, counts, firstBlock, lastBlock, tables);

					const args = [
						blob, rangeCounts, range.first,
						width, height, channels, bits, plan.compression,
						plan.rows_per_strip, plan.predictor, format, plan.little_endian,
						plan.planar_configuration, plan.orientation,
						plan.tile_width, plan.tile_length, plan.blocks_across,
						plan.lerc_additional_compression,
						plan.photometric_interpretation,
					];
					const part = raw
						? mod.decode_tiff_strip_range_raw(...args)
						: decodeFloatRangeWithStats(mod, args, file);
					const samples = !raw ? part
						: carrier === 'u8' ? part
							: carrier === 'f32'
								? new Float32Array(part.buffer, part.byteOffset, part.byteLength / 4)
								: new Uint16Array(part.buffer, part.byteOffset, part.byteLength / 2);
					assembled.set(samples, range.first * plan.rows_per_strip * width * outputChannels);
				}

				const final = applyOrientation(assembled, width, height, outputChannels, plan.orientation);
				const label = `${file} [${parts} ranges] (${isTiled ? `tiled ${plan.tile_width}x${plan.tile_length}` : 'strips'}, compression ${plan.compression}, ${raw ? 'raw bytes' : 'f32'})`;
				assert.strictEqual(final.length, reference.length, `${label}: sample count`);
				for (let i = 0; i < reference.length; i++) {
					if (final[i] !== reference[i] && !(Number.isNaN(final[i]) && Number.isNaN(reference[i]))) {
						assert.fail(`${label}: sample ${i} is ${final[i]}, whole-file decode says ${reference[i]}`);
					}
				}
			}
			console.log(`✅ ${file} (${raw ? 'raw bytes' : 'f32'}) matches whole-file decode at ${[...splits].join('/')} ranges`);
		}
		plan.free();
	}

	return { eligible, tiled, planar, oriented, codecs };
}

// The worker reads converted ranges through the stats variant: its samples must
// equal the plain conversion and its extrema the finite JS scan it replaced.
function decodeFloatRangeWithStats(mod, args, file) {
	const plain = mod.decode_tiff_float_strip_range(...args);
	const result = mod.decode_tiff_float_strip_range_stats(...args);
	const { min, max } = result;
	const samples = result.take_data();
	result.free();
	assert.strictEqual(samples.length, plain.length, `${file}: stats sample count`);
	let jsMin = Infinity;
	let jsMax = -Infinity;
	for (let i = 0; i < plain.length; i++) {
		const value = plain[i];
		if (!Object.is(samples[i], value) && !(Number.isNaN(samples[i]) && Number.isNaN(value))) {
			assert.fail(`${file}: stats sample ${i} is ${samples[i]}, plain conversion says ${value}`);
		}
		if (value < jsMin && value !== -Infinity) { jsMin = value; }
		if (value > jsMax && value !== Infinity) { jsMax = value; }
	}
	// Lane-parallel reduction may pick +0 where a sequential scan keeps -0.
	assert.ok(min === jsMin && max === jsMax, `${file}: stats range ${min}..${max}, JS scan ${jsMin}..${jsMax}`);
	return samples;
}

main().catch(error => {
	console.error('❌ Strip-parallel conformance test failed:', error);
	process.exit(1);
});
