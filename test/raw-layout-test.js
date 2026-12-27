/**
 * What the form for files without a header suggests and remembers.
 *
 * Run with: node test/raw-layout-test.js
 */
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

function load(entry) {
	const bundle = buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', write: false });
	const loaded = { exports: {} };
	new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(loaded, loaded.exports, require);
	return loaded.exports;
}
const { layoutInName, firstGuess, likelyLayouts, describeFit, fittingHeight } = load('media/modules/raw-layout-guess.ts');
const { readRawLayout, readRememberedLayouts, rememberLayout } = load('shared/raw-layout.ts');
const layout = (width, height, type = 'u1', rest = {}) => ({ width, height, type, channels: 1, offset: 0, bigEndian: false, ...rest });

for (const [name, expected] of [
	['scan_512x384x40_uint16.raw', { width: 512, height: 384, type: 'u2' }],
	['frame-640X480-rgb.raw', { width: 640, height: 480, channels: 3 }],
	['depth 1024 x 768 float32 big-endian.bin', { width: 1024, height: 768, type: 'f4', bigEndian: true }],
	['ct_256x256_int16_be.raw', { width: 256, height: 256, type: 'i2', bigEndian: true }],
	['bayer_4000x3000_12bit.raw', { width: 4000, height: 3000, type: 'u2' }],
	['volume_16bit.raw', { type: 'u2' }],
	['float64_8x8.raw', { width: 8, height: 8, type: 'f8' }],
	['a_8bit.raw', { type: 'u1' }],
	['IMG_20240102.raw', {}],
	['beach.raw', {}],
]) { assert.deepEqual(layoutInName(name), expected, name); }

// The size decides what the name leaves open.
assert.deepEqual(firstGuess('a_640x480.raw', 640 * 480 * 4), layout(640, 480, 'f4'));
assert.deepEqual(firstGuess('a_640x480.raw', 640 * 480 * 3), layout(640, 480, 'u1', { channels: 3 }));
assert.deepEqual(firstGuess('a_640x480.raw', 640 * 480 * 2 * 10), layout(640, 480, 'u2'));
assert.deepEqual(firstGuess('a.raw', 512 * 512 * 2), layout(512, 512, 'u2'));
assert.deepEqual(firstGuess('a.raw', 1920 * 1080 * 2), layout(1920, 1080, 'u2'));
// The last answers win over a guess from the size, as long as they fit.
const last = layout(100, 50, 'f4', { offset: 128, bigEndian: true });
assert.deepEqual(firstGuess('a.raw', 512 * 512 * 2, last), last);
assert.deepEqual(firstGuess('a.raw', 64 * 64, last).width, 64);
assert.equal(firstGuess('a.raw', 7).width, 0);

for (const choice of likelyLayouts(1920 * 1080 * 3, 100)) { assert.ok(describeFit(choice, 1920 * 1080 * 3).text.startsWith('One image, exactly')); }
assert.ok(likelyLayouts(1920 * 1080 * 3).some(({ width, channels }) => width === 1920 && channels === 3));
assert.deepEqual(describeFit(layout(10, 10), 250), { fits: true, text: '2 images, 50 bytes left over.' });
assert.equal(describeFit(layout(10, 10, 'u2', { offset: 100 }), 250).fits, false);
assert.equal(describeFit(null, 250).fits, false);
assert.equal(fittingHeight(layout(10, 1, 'u2', { offset: 50 }), 250), 10);
assert.equal(fittingHeight(layout(7, 1), 250), null);

// Storage and forms can hold anything.
for (const bad of [null, 'x', {}, layout(0, 5), layout(1.5, 5), layout(5, 5, 'c8'), layout(5, 5, 'toString'), layout(5, 5, 'u1', { offset: -1 }), layout(5, 5, 'u1', { channels: 0 })]) {
	assert.equal(readRawLayout(bad), null);
}
let remembered = [];
for (let size = 1; size <= 30; size++) { remembered = rememberLayout(remembered, layout(size, 1), size); }
remembered = rememberLayout(remembered, layout(1, 25), 25);
assert.equal(remembered.length, 20);
assert.deepEqual(remembered[0], { ...layout(1, 25), size: 25 });
assert.equal(remembered.filter(({ size }) => size === 25).length, 1);
assert.deepEqual(readRememberedLayouts([...remembered, 'x']), remembered);
assert.deepEqual(readRememberedLayouts({}), []);
console.log('✅ raw layouts: names, sizes, fit and memory');
