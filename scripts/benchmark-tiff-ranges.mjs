#!/usr/bin/env node
/**
 * Compare the core WASM strip decoder with a saved build, without disk,
 * worker scheduling or rendering in the timing. Run npm run compile first.
 * The reference directory contains tiff-wasm.js and tiff-wasm.wasm.
 * For LZMA or other extended codecs, use CODEC=1 and save codec-wasm.js
 * and codec-wasm.wasm instead.
 *
 *   node scripts/benchmark-tiff-ranges.mjs /tmp/ref image.tif ...
 *   UNITS=40 ITER=12 node scripts/benchmark-tiff-ranges.mjs /tmp/ref image.tif
 *
 *   RANGE_MIB=10 PREVIEW=8 ITER=7 node scripts/benchmark-tiff-ranges.mjs /tmp/ref large.tif
 *
 * PREVIEW=8 decodes a 1:8 preview and compares both the samples and their
 * range. Omit it for a full decode. RANGE_MIB splits input into batches
 * targeting that many MiB of decoded data (at least one whole strip or
 * tile row). The measured time is the sum across all batches.
 *
 * UNITS limits the comparison to the first N strips or tile rows. Both
 * versions receive the same packed data and must produce identical bytes.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packTiffRange } from '../out/media/modules/strip-parallel-decode.js';

const [reference, ...files] = process.argv.slice(2);
const iterations = Number(process.env.ITER ?? 10);
const units = Number(process.env.UNITS ?? Number.MAX_SAFE_INTEGER);
assert(files.length && Number.isSafeInteger(iterations) && iterations >= 2 && Number.isSafeInteger(units) && units > 0,
	'Pass the reference directory, TIFF paths, ITER >= 2 and UNITS >= 1');

const preview = Number(process.env.PREVIEW ?? 0);
const rangeMiB = Number(process.env.RANGE_MIB ?? 0);
assert(Number.isSafeInteger(preview) && preview >= 0 && preview <= 0xffffffff, 'Invalid PREVIEW');
assert(Number.isSafeInteger(rangeMiB) && rangeMiB >= 0, 'Invalid RANGE_MIB');

function decode(build, args) {
	if (!preview) { return { raw: build.decode_tiff_strip_range_raw(...args) }; }
	const result = build.decode_tiff_preview_range(...args, preview);
	try {
		return { raw: result.take_data(), min: result.min, max: result.max };
	} finally {
		result.free();
	}
}

async function load(directory) {
	const base = process.env.CODEC === '1' ? 'codec-wasm' : 'tiff-wasm';
	const module = await import(pathToFileURL(path.resolve(directory, base + '.js')).href);
	await module.default({ module_or_path: fs.readFileSync(path.resolve(directory, base + '.wasm')) });
	return module;
}

function summary([first, ...warm]) {
	warm.sort((a, b) => a - b);
	const middle = Math.floor(warm.length / 2);
	const median = (warm[middle] + warm[Math.floor((warm.length - 1) / 2)]) / 2;
	return { first, median, min: warm[0], max: warm.at(-1) };
}

const builds = [await load(reference), await load(fileURLToPath(new URL('../media/wasm/', import.meta.url)))];
for (const file of files) {
	const bytes = fs.readFileSync(file);
	const plan = builds[0].tiff_float_strip_plan(bytes);
	assert(plan, file + ' has no strip plan');
	try {
		const count = Math.min(units, plan.strip_count);
		const { offsets, counts, blocks_per_unit: blocks, jpeg_tables: tables } = plan;
		const rowBytes = plan.width * plan.channels * plan.bits_per_sample / 8;
		const unitBytes = (plan.tile_length || plan.rows_per_strip) * rowBytes;
		const batch = rangeMiB ? Math.max(1, Math.floor(rangeMiB * 1024 ** 2 / unitBytes)) : count;
		const ranges = [];
		for (let start = 0; start < count; start += batch) {
			const end = Math.min(start + batch, count);
			const { blob, rangeCounts } = packTiffRange(bytes, offsets, counts, start * blocks, end * blocks, tables);
			ranges.push([blob, rangeCounts, start, plan.width, plan.height, plan.channels, plan.bits_per_sample,
				plan.compression, plan.rows_per_strip, plan.predictor, plan.sample_format, plan.little_endian,
				plan.planar_configuration, plan.orientation, plan.tile_width, plan.tile_length,
				plan.blocks_across, plan.lerc_additional_compression, plan.photometric_interpretation]);
		}
		const times = [[], []];
		const digests = [];
		for (let run = 0; run < iterations; run++) {
			const sums = [0, 0];
			for (const [j, args] of ranges.entries()) {
				let first;
				for (const i of (run + j) % 2 ? [1, 0] : [0, 1]) {
					const start = performance.now();
					const { raw, min, max } = decode(builds[i], args);
					sums[i] += performance.now() - start;
					const data = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
					if (first) {
						assert.equal(min, first.min, file + ': different preview minimum');
						assert.equal(max, first.max, file + ': different preview maximum');
						assert(data.equals(first.data), file + ': different decoded bytes in range ' + j);
					} else {
						first = { data, min, max };
					}
				}
				// Check repeatability as well as equality, without retaining a full-size raster.
				const digest = createHash('sha256').update(first.data).digest('hex');
				digests[j] ??= { digest, min: first.min, max: first.max };
				assert.deepEqual({ digest, min: first.min, max: first.max }, digests[j], file + ': unstable range ' + j);
			}
			for (const i of [0, 1]) { times[i].push(sums[i]); }
		}
		const [before, after] = times.map(summary);
		console.log(JSON.stringify({ file: path.basename(file), units: count, ranges: ranges.length, preview, iterations, before, after }));
	} finally {
		plan.free();
	}
}
