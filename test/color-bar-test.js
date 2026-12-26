const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

global.ImageData = class { constructor(data, width, height) { this.data = data; this.width = width; this.height = height; } };
console.log = (log => (...args) => { if (!/^\[(Render|LUT|Stats)\]/.test(String(args[0]))) { log(...args); } })(console.log);

const result = buildSync({
	stdin: { contents: `export * from './media/modules/color-bar.ts'; export { ImageRenderer } from './media/modules/normalization-helper.ts'; export { mirrorWhiteIsZero } from './media/modules/white-is-zero.ts';`, resolveDir: process.cwd() },
	bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'error',
});
const loaded = { exports: {} };
new Function('module', 'exports', 'require', result.outputFiles[0].text)(loaded, loaded.exports, require);
const { colorBarModel, colorBarTicks, placeColorBar, ImageRenderer, mirrorWhiteIsZero } = loaded.exports;

const identity = { gamma: { in: 1, out: 1 }, brightness: { offset: 0 } };
const auto = { ...identity, normalization: { min: 0, max: 1, autoNormalize: true, gammaMode: false } };
const manual = (min, max) => ({ ...identity, normalization: { min, max, autoNormalize: false, gammaMode: false } });
const gammaMode = { gamma: { in: 1, out: 2.2 }, brightness: { offset: 1 }, normalization: { min: 0, max: 1, autoNormalize: false, gammaMode: true } };
const image = (data, over = {}, raster = {}) => ({
	raster: { data, width: data.length, height: 1, channels: 1, isFloat: true, typeMax: 1, sourceNumericType: 'float32', ...raster }, ...over,
});
const labels = model => model.ticks.map(tick => tick.label);

function testColorsAreTheRenderersColors() {
	const steps = 1024;
	const uint16 = { isFloat: false, typeMax: 65535, sourceNumericType: 'uint16' };
	for (const displayColormap of ['none', 'viridis', 'jet']) {
		for (const [name, base, stats, low, high, raster] of [
			['automatic range', auto, { min: -3, max: 7 }, -3, 7, {}],
			['typed-in range', manual(2, 5), null, 2, 5, {}],
			['gamma and exposure', gammaMode, null, 0, 1, {}],
			['automatic range with gamma and exposure', { ...gammaMode, normalization: auto.normalization }, { min: -3, max: 7 }, -3, 7, {}],
			['typed-in range with gamma and exposure', { ...gammaMode, normalization: manual(2, 5).normalization }, null, 2, 5, {}],
			['uint16 typed-in range, darker', { ...gammaMode, brightness: { offset: -1 }, normalization: manual(1000, 5000).normalization }, null, 1000, 5000, uint16],
			['uint16 gamma mode', gammaMode, null, 0, 65535, uint16],
			['uint16 normalized range', { ...manual(0.25, 0.5), normalizedFloatMode: true }, null, 16383.75, 32767.5, uint16],
		]) {
			const settings = { ...base, displayColormap };
			const values = Float64Array.from({ length: steps }, (_, i) => low + (high - low) * i / (steps - 1));
			const data = raster === uint16 ? Uint16Array.from(values, Math.round) : Float32Array.from(values);
			const model = colorBarModel(image(data, { stats }, raster), settings);
			const painted = ImageRenderer.render(data, steps, 1, 1, raster !== uint16, stats, settings, { typeMax: raster.typeMax ?? 1 }).data;
			// The renderer quantizes samples first, so a value on a boundary may fall one intensity step over.
			const allowed = displayColormap === 'none' ? 1 : 8;
			for (let i = 0; i < steps; i++) {
				for (let c = 0; c < 3; c++) {
					assert.ok(Math.abs(model.colors[i * 3 + c] - painted[i * 4 + c]) <= allowed,
						`${name}, ${displayColormap}, step ${i}: bar ${model.colors[i * 3 + c]}, image ${painted[i * 4 + c]}`);
				}
			}
		}
	}
}

function testInvertedDisplayPutsWhiteAtTheLowEnd() {
	const data = new Uint8Array([0, 51, 255]);
	const raster = { isFloat: false, typeMax: 255, sourceNumericType: 'uint8' };
	const mirrored = mirrorWhiteIsZero({ data, channels: 1, isFloat: false, pivot: 255, settings: auto, stats: { min: 0, max: 255 } });
	const painted = ImageRenderer.render(mirrored.data, 3, 1, 1, false, mirrored.stats, mirrored.settings, {}).data;
	const { colors } = colorBarModel(image(data, { stats: { min: 0, max: 255 }, display: { channels: 1, inverted: true } }, raster), auto);
	assert.deepEqual([colors[0], colors.at(-1)], [painted[0], painted[8]]);
	assert.deepEqual([colors[0], colors.at(-1)], [255, 0]);
}

function testOnlyImagesWithOneValuePerColorHaveABar() {
	const rgb = { channels: 3, isFloat: false, typeMax: 255, sourceNumericType: 'uint8' };
	const stats = { min: 0, max: 200000 };
	assert.equal(colorBarModel(null, auto), null);
	assert.equal(colorBarModel(image([1, 2, 3], { stats }, rgb), auto), null, 'RGB');
	assert.ok(colorBarModel(image([1, 1, 1, 255], { stats, storedChannels: 1 }, { ...rgb, channels: 4 }), auto), 'a grey PNG the browser expanded to RGBA');
	assert.ok(colorBarModel(image([1, 2, 3], { stats, display: { channels: 1 } }, rgb), auto), 'one band of a multi-band TIFF');
	assert.equal(colorBarModel(image([1], { stats }), { ...auto, debayer: { enabled: true } }), null, 'a debayered mosaic');
	assert.equal(colorBarModel(image([4], { stats: { min: 4, max: 4 } }), auto), null, 'a constant image has no range');
	assert.deepEqual(labels(colorBarModel(image([1, 2, 3], { stats }, rgb), { ...auto, rgbAs24BitGrayscale: true, scale24BitFactor: 1000 })),
		['0', '50', '100', '150', '200'], '24-bit depth is labelled in the readout\'s scaled units');
}

function testLabels() {
	const of = (low, high) => colorBarTicks(low, high).map(tick => tick.label);
	assert.deepEqual(of(0, 1), ['0', '0.2', '0.4', '0.6', '0.8', '1']);
	assert.deepEqual(of(0, 65535), ['0', '20000', '40000', '65535'], 'a round value too close to an end is dropped');
	assert.deepEqual(of(-2.53, 4.21), ['-2.53', '0', '2', '4.21']);
	assert.deepEqual(of(1000.001, 1000.002).slice(0, 2), ['1000.001', '1000.0012']);
	assert.equal(of(0, 4294967295).at(-1), '4.295e9');
	assert.equal(of(0, 2.5e-5).at(-1), '2.5e-5');
	for (const [low, high] of [[0, 1], [-1e-9, 3e12], [1e9, 1e9 + 3], [-255, -1]]) {
		const ticks = colorBarTicks(low, high);
		assert.equal(new Set(ticks.map(tick => tick.label)).size, ticks.length, `distinct labels for ${low}..${high}`);
		ticks.reduce((a, b) => { assert.ok(b.position > a.position); return b; });
	}
}

function testPlacement() {
	const viewer = { left: 0, top: 50, right: 1000, bottom: 700 };
	const beside = placeColorBar({ left: 300, top: 100, right: 700, bottom: 400 }, viewer, 60, null);
	assert.deepEqual(beside, { x: 710, y: 100, height: 300 }, 'as tall as the image, to its right');
	const filled = placeColorBar({ left: -500, top: -500, right: 3000, bottom: 3000 }, viewer, 60, null);
	assert.deepEqual(filled, { x: 930, y: 175, height: 400 }, 'over the right edge of an image that fills the viewer');
	const moved = placeColorBar({ left: 300, top: 100, right: 700, bottom: 400 }, viewer, 60, { x: 1, y: 1 });
	assert.deepEqual(moved, { x: 940, y: 400, height: 300 }, 'a moved bar stays inside the viewer');
}

testColorsAreTheRenderersColors();
testInvertedDisplayPutsWhiteAtTheLowEnd();
testOnlyImagesWithOneValuePerColorHaveABar();
testLabels();
testPlacement();
console.log('✅ color bar');
