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

	const single = plane(new Float32Array(3), 0);
	single.metadata.selectors = [{ name: 'Z', size: 1 }];
	assert.equal(await projectPlanes(single, { axis: 'Z', method: 'max' }, () => assert.fail('nothing to read'), {}), single);
	assert.deepEqual(projectableAxes({ selectors: ['S', 'C', 'Z', 'T', 'H', 'Axis 3', 'HDU', 'Series'].map(name => ({ name, size: 3 })) }), ['Z', 'T', 'H', 'Axis 3']);
	assert.equal(readProjection({ axis: 'Z', method: 'median' }), undefined);
	console.log('Plane projections: values, ranges, missing planes and cancellation passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
