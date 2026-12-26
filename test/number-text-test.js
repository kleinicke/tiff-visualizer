/**
 * Pixel readouts and range labels: plain decimals for ordinary values, but the
 * digits of a small value (a flux of 1.6e-17) must not be rounded away.
 *
 * Run with: node test/number-text-test.js
 */
const assert = require('assert');
const { loadSource } = require('./lib/load-source.cjs');

const { sampleText, paddedSampleText, rangeText } = loadSource('media/modules/number-text.ts');

// Unchanged: what six decimals already say correctly.
for (const [value, text] of [
	[0, '0'], [-0, '0'], [1, '1'], [0.25, '0.25'], [-3.5, '-3.5'], [Math.fround(0.1), '0.1'], [Math.fround(0.0005), '0.0005'],
	[0.0012345678, '0.001235'], [123.4567891, '123.456789'], [65535, '65535'], [2 ** 53, '9007199254740992'],
	[NaN, 'NaN'], [Infinity, 'Inf'], [-Infinity, '-Inf'],
]) { assert.strictEqual(sampleText(value), text); }

// Changed: these read 0, 0.000012 and 0.000123.
for (const [value, text] of [
	[Math.fround(1.61e-17), '1.61e-17'], [-1.61e-17, '-1.61e-17'], [Math.fround(1.2345678e-5), '0.0000123457'],
	[0.00012345, '0.00012345'], [4.2e-7, '4.2e-7'],
]) {
	assert.strictEqual(sampleText(value), text);
	assert.strictEqual(paddedSampleText(value), text);
}
assert.strictEqual(paddedSampleText(0), '0.000000');
assert.strictEqual(paddedSampleText(0.25), '0.250000');

// Every magnitude keeps its value, to the digits its notation shows.
for (let exponent = -300; exponent <= 300; exponent++) {
	for (const sign of [1, -1]) {
		const value = sign * 1.23456 * 10 ** exponent;
		assert.ok(Math.abs(Number(sampleText(value)) / value - 1) < 1e-3, `1.23456e${exponent} reads ${sampleText(value)}`);
	}
}

for (const [min, max, text] of [
	[0, 1, '[0.00, 1.00]'], [0, 0, '[0.00, 0.00]'], [5, 5, '[5.00, 5.00]'], [0.001, 0.05, '[0.00, 0.05]'], [-20.5, 1234.567, '[-20.50, 1234.57]'],
	[0, 1.61e-17, '[0, 1.61e-17]'], [-2e-6, 0.0034, '[-0.000002, 0.0034]'], [1000.001, 1000.004, '[1000.001, 1000.004]'], [3e-9, 3e-9, '[3e-9, 3e-9]'],
]) { assert.strictEqual(rangeText(min, max), text); }

console.log('✅ Small values keep their digits in readouts and range labels');
