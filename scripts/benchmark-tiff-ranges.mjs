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
 * UNITS limits the comparison to the first N strips or tile rows. Both
 * versions receive the same packed data and must produce identical bytes.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { packTiffRange } from '../out/media/modules/strip-parallel-decode.js';

const [reference, ...files] = process.argv.slice(2);
const iterations = Number(process.env.ITER ?? 10);
const units = Number(process.env.UNITS ?? Number.MAX_SAFE_INTEGER);
assert(files.length && Number.isSafeInteger(iterations) && iterations >= 2 && Number.isSafeInteger(units) && units > 0,
	'Pass the reference directory, TIFF paths, ITER >= 2 and UNITS >= 1');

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
		const { blob, rangeCounts } = packTiffRange(bytes, plan.offsets, plan.counts,
			0, count * plan.blocks_per_unit, plan.jpeg_tables);
		const args = [blob, rangeCounts, 0, plan.width, plan.height, plan.channels, plan.bits_per_sample,
			plan.compression, plan.rows_per_strip, plan.predictor, plan.sample_format, plan.little_endian,
			plan.planar_configuration, plan.orientation, plan.tile_width, plan.tile_length,
			plan.blocks_across, plan.lerc_additional_compression, plan.photometric_interpretation];
		const times = [[], []];
		let expected;
		for (let run = 0; run < iterations; run++) {
			for (const i of run % 2 ? [1, 0] : [0, 1]) {
				const start = performance.now();
				const raw = builds[i].decode_tiff_strip_range_raw(...args);
				times[i].push(performance.now() - start);
				const result = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
				expected ??= result;
				assert(expected.equals(result), file + ': different decoded bytes');
			}
		}
		const [before, after] = times.map(summary);
		console.log(JSON.stringify({ file: path.basename(file), units: count, iterations, before, after }));
	} finally {
		plan.free();
	}
}
