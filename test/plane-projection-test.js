/**
 * Projections along an axis, against hand-computed answers.
 *
 * Run with: node test/plane-projection-test.js  (after npm run compile)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const integer = { bitsPerSample: 16, sampleFormat: 1, typeMin: 0, typeMax: 65535, sourceNumericType: 'uint16' };
const plane = (data, index, extra = {}) => ({
	width: 3, height: 1, channels: 1, data, numericDomain: integer,
	metadata: { selectors: [{ name: 'C', size: 2 }, { name: 'Z', size: 4 }], selectedIndices: { C: 1, Z: index }, ...extra },
});

(async () => {
	const { projectPlanes, projectableAxes, readProjection } = await import(pathToFileURL(path.join(__dirname, '..', 'out', 'media', 'modules', 'plane-projection.js')).href);
	const stack = [[1, 60000, 5], [2, 60000, NaN], [9, 60000, 7], [4, 60000, NaN]].map((values, index) => plane(new Float32Array(values), index));
	const project = (method, planes = stack, shown = 1, host = {}) => projectPlanes(planes[shown], { axis: 'Z', method }, async index => {
		if (planes[index] instanceof Error) { throw planes[index]; }
		return planes[index];
	}, host);

	const max = await project('max');
	assert.deepEqual([...max.data], [9, 60000, 7], 'NaN never wins, whichever plane it is in');
	assert.deepEqual(max.numericDomain, integer);
	assert.deepEqual([max.validCount, max.nonFiniteCount], [3, 0]);
	assert.equal(max.metadata.notice, 'Maximum of 4 planes along Z');
	assert.deepEqual(max.metadata.selectedIndices, { C: 1, Z: 1 }, 'the position to go back to');
	assert.deepEqual([...(await project('min')).data], [1, 60000, 5]);

	const mean = await project('mean');
	assert.deepEqual([...mean.data], [4, 60000, 6], 'NaN is left out of the mean');
	assert.equal(mean.numericDomain.sampleFormat, 3);
	assert.equal(mean.numericDomain.typeMax, 65535, 'the same brightness as a plane');

	const sum = await project('sum');
	assert.deepEqual([...sum.data], [16, 240000, 12]);
	assert.equal(sum.numericDomain.typeMax, 65535 * 4);
	assert.equal(sum.exactData, undefined);
	const big = await project('sum', [0, 1, 2, 3].map(index => plane(new Float32Array([16777216, index === 0 ? 1 : 0, 0]), index)));
	assert.equal(big.exactData, undefined, 'float32 holds the sum');
	const odd = await project('sum', [16777216, 1, 0, 0].map((value, index) => plane(new Float32Array([value, 0, 0]), index)));
	assert.equal(odd.exactData[0], 16777217, 'a sum float32 would round keeps its digits');

	// Only the second plane needs a high-precision readout. Changing the
	// visible plane must never change a projection of the same stack.
	const wide = [0, 16777217, 0, 0].map((value, index) => ({
		...plane(new Float32Array([value, -value, NaN]), index),
		...(index === 1 ? { exactData: new Float64Array([value, -value, NaN]) } : {}),
		numericDomain: { ...integer, sourceNumericType: 'float64', bitsPerSample: 64, sampleFormat: 3 },
	}));
	for (const [method, expected] of Object.entries({
		max: [16777217, -0, NaN], min: [0, -16777217, NaN],
		sum: [16777217, -16777217, NaN], mean: [4194304.25, -4194304.25, NaN],
	})) {
		for (const shown of [0, 1, 3]) {
			const result = await project(method, wide, shown);
			assert.deepEqual([...(result.exactData ?? result.data)], expected, method + ' from plane ' + shown);
			assert.deepEqual([result.validCount, result.nonFiniteCount], [2, 1]);
		}
	}
	// Some planes contain no NaNs. A later gap changes only that pixel's divisor.
	const late = [[0, 3, 5], [2, 7, 9], [NaN, 2, NaN], [4, 4, NaN]]
		.map((values, index) => plane(new Float32Array(values), index));
	assert.deepEqual([...(await project('mean', late)).data], [2, 4, 7]);
	assert.deepEqual([...(await project('sum', late)).data], [6, 16, 14]);

	// A plane that was never stored must not count as a black one.
	const gaps = [stack[0], plane(new Float32Array(3), 1, { frameMissing: true }), new Error('damaged'), stack[3]];
	const partial = await project('min', gaps);
	assert.deepEqual([...partial.data], [1, 60000, 5]);
	assert.equal(partial.metadata.notice, 'Minimum of 2 planes along Z (1 not in the file, 1 could not be read)');
	await assert.rejects(project('max', [new Error('damaged'), plane(new Float32Array(3), 1, { frameMissing: true }), new Error('damaged'), new Error('damaged')]), /damaged/);

	const controller = new AbortController();
	let read = 0;
	await assert.rejects(projectPlanes(stack[0], { axis: 'Z', method: 'max' }, async index => { read++; controller.abort(); return stack[index]; }, { signal: controller.signal }), { name: 'AbortError' });
	assert.equal(read, 1, 'a superseded projection stops reading');
	await assert.rejects(projectPlanes(stack[1], { axis: 'Z', method: 'max' }, async () => assert.fail('already cancelled'), { signal: controller.signal }), { name: 'AbortError' });

	// Use the packaged WASM on more than two spans with a short tail. The
	// first missing sample arrives in the middle span of a later plane.
	global.__tiffVisualizerDecoderWarmup = { wasmModulePromise: WebAssembly.compile(require('node:fs').readFileSync('media/wasm/tiff-wasm.wasm')) };
	const { getWasmModule } = await import('../out/media/modules/tiff-wasm-wrapper.js');
	const wasm = await getWasmModule();
	assert.equal(typeof wasm?.projection_sum_f64, 'function');
	assert.equal(typeof wasm?.projection_finish_f64, 'function');
	const length = 2 * 65536 + 3;
	const spans = [1, 2, 4, 5].map((value, i) => ({
		...plane(new Float32Array(length).fill(value), i), width: length,
	}));
	spans[1].data[65539] = NaN;
	spans[2].data[65539] = NaN;
	spans[2].data[length - 1] = NaN;
	const selected = result => [0, 65539, length - 1].map(i => (result.exactData ?? result.data)[i]);
	assert.deepEqual(selected(await project('max', spans)), [5, 5, 5]);
	assert.deepEqual(selected(await project('min', spans)), [1, 1, 1]);
	assert.deepEqual(selected(await project('mean', spans)), [3, 3, Math.fround(8 / 3)]);
	assert.deepEqual(selected(await project('sum', spans)), [12, 6, 8]);
	const high = new Uint32Array(length).fill(16777217);
	const low = new Uint16Array(length).fill(1);
	const mixed = [spans[0], spans[1], { ...spans[2], data: Float32Array.from(high), exactData: high }, { ...spans[3], data: low }];
	assert.deepEqual(selected(await project('max', mixed)), [16777217, 16777217, 16777217]);
	assert.deepEqual(selected(await project('sum', mixed)), [16777221, 16777219, 16777221]);
	assert.equal(high[0], 16777217, 'the source stays intact');
	assert.equal(low[length - 1], 1);

	// Keep the full double even if the display overflows. Do not count
	// all-missing pixels or a true infinity as valid finite samples.
	const huge = new Float64Array(length).fill(5);
	huge[0] = NaN;
	huge[65539] = Infinity;
	huge[length - 1] = 1e99;
	const overflow = spans.map(frame => ({ ...frame, data: Float32Array.from(huge), exactData: huge }));
	for (const op of ['min', 'max', 'sum', 'mean']) {
		const result = await project(op, overflow);
		assert.deepEqual(selected(result), [NaN, Infinity, op === 'sum' ? 4e99 : 1e99]);
		assert.equal(result.validCount, length - 2);
		assert.equal(result.nonFiniteCount, 2);
		assert.equal(result.data[length - 1], Infinity);
	}

	// On a large plane min/max and valid counts come from the same scan.
	// Alpha participates in the count, never in the display range.
	const many = new Float32Array(1 << 20).fill(-7);
	many[0] = NaN;
	many[1] = Infinity;
	many[many.length - 1] = 9;
	const frames = channels => [0, 1, 2, 3].map(i => ({
		...plane(many, i), width: many.length / channels, channels,
	}));
	const { PerfTrace } = await import('../out/media/modules/perf-trace.js');
	PerfTrace.begin('project');
	const scalar = await project('max', frames(1));
	PerfTrace.end();
	for (const name of ['projection-planes', 'projection', 'stats']) {
		assert.equal(PerfTrace.firstMatching(new RegExp('^' + name + '$')), name);
	}
	assert.deepEqual(scalar.stats, { min: -7, max: 9 });
	assert.equal(scalar.validCount, many.length - 2);
	const alpha = await project('min', frames(2));
	assert.deepEqual(alpha.stats, { min: -7, max: -7 });
	assert.equal(alpha.nonFiniteCount, 2);
	many.fill(NaN);
	const empty = await project('max', frames(1));
	assert.deepEqual(empty.stats, { min: Infinity, max: -Infinity });
	assert.equal(empty.validCount, 0);

	const single = plane(new Float32Array(3), 0);
	single.metadata.selectors = [{ name: 'Z', size: 1 }];
	assert.equal(await projectPlanes(single, { axis: 'Z', method: 'max' }, () => assert.fail('nothing to read'), {}), single);
	assert.deepEqual(projectableAxes({ selectors: ['S', 'C', 'Z', 'T', 'H', 'Axis 3', 'HDU', 'Series'].map(name => ({ name, size: 3 })) }), ['Z', 'T', 'H', 'Axis 3']);
	assert.equal(readProjection({ axis: 'Z', method: 'median' }), undefined);
	console.log('Plane projections: values, ranges, missing planes and cancellation passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
