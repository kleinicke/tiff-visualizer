#!/usr/bin/env node

"use strict";

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..');

(async () => {
	const policy = await import(pathToFileURL(path.join(root, 'out/media/modules/tiff-parallel-policy.js')));
	const orientationRanges = await import(pathToFileURL(path.join(root, 'out/media/modules/tiff-orientation-range.js')));
	const eligible = strips => ({ strip_count: strips, width: 2000, height: 1000 });
	assert.strictEqual(policy.shouldUseParallelTiffPlan(eligible(15)), false, '15 strips must stay on one worker');
	assert.strictEqual(policy.shouldUseParallelTiffPlan(eligible(16)), true, '16 strips and 2M pixels must use the pool');
	assert.strictEqual(policy.shouldUseParallelTiffPlan({ strip_count: 100, width: 1000, height: 1000 }), false,
		'small rasters must stay on one worker despite many strips');
	assert.strictEqual(policy.shouldUseParallelTiffPlan({ ...eligible(100), compression: 1, sample_format: 1, bits_per_sample: 8 }), false,
		'uncompressed uint8 rasters must avoid copy-bound pool dispatch');
	assert.strictEqual(policy.shouldUseParallelTiffPlan({ ...eligible(100), compression: 1, sample_format: 3, bits_per_sample: 32 }), true,
		'uncompressed float32 rasters still benefit from parallel conversion');
	const gray = { ...eligible(80), width: 5120, height: 5120, channels: 1, sample_format: 1,
		bits_per_sample: 8, orientation: 1 };
	assert.equal(policy.shouldUseParallelTiffPlan({ ...gray, compression: 32773 }), false, 'whole PackBits');
	for (const compression of [5, 7, 8, 32946]) {
		const plan = { ...gray, compression };
		assert.equal(policy.shouldUseParallelTiffPlan(plan, 150000), false, 'compact gray LZW/JPEG/Deflate');
		assert.equal(policy.shouldUseParallelTiffPlan(plan, 2000000), true);
		assert.equal(policy.shouldUseParallelTiffPlan({ ...plan, width: 10240 }, 150000), true);
	}
	for (const compression of [34925, 50000]) {
		assert.equal(policy.shouldUseParallelTiffPlan({ ...gray, compression }, 100000), true,
			'encoded length must not prevent parallel LZMA or Zstd');
	}
	const large = { ...gray, bits_per_sample: 32, sample_format: 3 };
	const mib = 1024 * 1024;
	const packBits = { ...large, compression: 32773, predictor: 1, planar_configuration: 1, photometric_interpretation: 1 };
	const rgb16 = { ...packBits, width: 4096, height: 4096, channels: 3, sample_format: 1, bits_per_sample: 16,
		photometric_interpretation: 2 };
	const rgba16 = { ...rgb16, channels: 4, width: 3584, height: 3584 };
	assert.equal(policy.shouldUseParallelTiffPlan({ ...rgba16, width: 5120, height: 5120, bits_per_sample: 8 }, 100 * mib, true), false);
	assert.equal(policy.shouldUseParallelTiffPlan({ ...rgba16, photometric_interpretation: 1 }, 98 * mib, true), false);
	for (const plan of [packBits, { ...packBits, tile_width: 256, tile_length: 256, strip_count: 20 }, rgb16,
		rgba16, { ...rgba16, tile_width: 256, tile_length: 128, strip_count: 28 }]) {
		assert.equal(policy.shouldUseParallelTiffPlan(plan, 100 * mib), false, 'completed PackBits stays on one worker');
		assert.equal(policy.shouldUseParallelTiffPlan(plan, 100 * mib, true), true, 'large PackBits stream');
		assert.equal(policy.shouldUseParallelTiffPlan(plan, 8 * mib, true), false, 'short PackBits stream');
		for (const fields of [{ strip_count: 3 }, { height: 2048 }, { orientation: 6 }, { planar_configuration: 2 },
			{ predictor: 2 }, { channels: 5 }]) {
			assert.equal(policy.shouldUseParallelTiffPlan({ ...plan, ...fields }, 100 * mib, true), false,
				`ineligible PackBits stream ${JSON.stringify(fields)}`);
		}
	}
	assert.equal(policy.shouldUseParallelTiffPlan({ ...packBits, width: 4096, height: 4096 }, 65 * mib, true), false);
	assert.equal(policy.shouldUseParallelTiffPlan({ ...packBits, width: 4096 }, 81 * mib, true), true);
	for (const [compression, bytes, minimum] of [
		[50000, 100000, 2], [8, 30000000, 2], [32946, 30000000, 2],
		[8, 7000000, 4], [7, 1300000, 4], [8, 150000, 16], [5, 7500000, 16],
	]) {
		for (const strip_count of [1, 2, 3, 4, 8, 15, 16]) {
			const plan = { ...large, compression, strip_count };
			assert.equal(policy.shouldUseParallelTiffPlan(plan, bytes), strip_count >= minimum,
				`compression ${compression}, ${bytes} bytes, ${strip_count} strips`);
		}
	}
	const lzma = strips => ({ ...eligible(strips), width: 4032, height: 3024, channels: 1,
		bits_per_sample: 8, compression: 34925 });
	assert.strictEqual(policy.shouldUseParallelTiffPlan(lzma(1)), false,
		'a single LZMA strip cannot be decoded in parallel');
	assert.strictEqual(policy.shouldUseParallelTiffPlan(lzma(2)), true,
		'two large LZMA strips must use two workers');
	assert.strictEqual(policy.parallelTiffWorkerCount(lzma(2)), 2,
		'two strips must never request idle workers');
	assert.strictEqual(policy.parallelTiffWorkerCount(lzma(12)), 6,
		'12 MiB of decoded LZMA output should request six workers');
	assert.strictEqual(policy.parallelTiffWorkerCount(lzma(100)), 6,
		'many small strips should be grouped by useful decoded work');
	assert.strictEqual(policy.parallelTiffWorkerCount({ ...lzma(100), channels: 3 }), 8,
		'large RGB LZMA should stop at the global eight-worker cap');

	// Assemble two independently transformed source-row bands and compare them
	// with an independent whole-raster reference for every TIFF orientation.
	const width = 3, height = 2, channels = 2;
	const source = new Uint8Array(width * height * channels);
	for (let index = 0; index < source.length; index++) { source[index] = index + 1; }
	for (let orientation = 1; orientation <= 8; orientation++) {
		const transposed = orientation >= 5;
		const outputWidth = transposed ? height : width;
		const outputHeight = transposed ? width : height;
		const expected = new Uint8Array(source.length);
		for (let sy = 0; sy < height; sy++) {
			for (let sx = 0; sx < width; sx++) {
				let dx, dy;
				switch (orientation) {
					case 2: dx = width - 1 - sx; dy = sy; break;
					case 3: dx = width - 1 - sx; dy = height - 1 - sy; break;
					case 4: dx = sx; dy = height - 1 - sy; break;
					case 5: dx = sy; dy = sx; break;
					case 6: dx = height - 1 - sy; dy = sx; break;
					case 7: dx = height - 1 - sy; dy = width - 1 - sx; break;
					case 8: dx = sy; dy = width - 1 - sx; break;
					default: dx = sx; dy = sy;
				}
				expected.set(source.subarray((sy * width + sx) * channels, (sy * width + sx + 1) * channels),
					(dy * outputWidth + dx) * channels);
			}
		}
		const assembled = new Uint8Array(source.length);
		for (let firstRow = 0; firstRow < height; firstRow++) {
			const band = orientationRanges.orientTiffRange(
				source.slice(firstRow * width * channels, (firstRow + 1) * width * channels),
				width, height, channels, firstRow, orientation);
			if (band.transposed) {
				for (let row = 0; row < outputHeight; row++) {
					const from = row * band.bandWidth * channels;
					assembled.set(band.samples.subarray(from, from + band.bandWidth * channels),
						(row * outputWidth + band.destinationStart) * channels);
				}
			} else {
				assembled.set(band.samples, band.destinationStart * width * channels);
			}
		}
		assert.deepStrictEqual(assembled, expected, `orientation ${orientation} must assemble from ranges exactly`);
	}

	const worker = fs.readFileSync(path.join(root, 'media/decode-worker.ts'), 'utf8');
	const processor = fs.readFileSync(path.join(root, 'media/modules/tiff-processor.ts'), 'utf8');
	assert.match(worker, /preferParallelTiff[\s\S]*decodeTiffSpeculatively/,
		'the bootstrap worker must probe the parallel route before decoding TIFF pixels');
	assert.match(processor, /deferToParallelTiff[\s\S]*bootstrapWasmResult[^\n]*!deferredToParallel/,
		'the TIFF processor must not adopt a speculative result reserved for the strip pool');

	console.log('TIFF speculative routing preserves strip-pool eligibility.');
})().catch(error => {
	console.error(error);
	process.exit(1);
});
