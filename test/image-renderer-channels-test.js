/**
 * Regression tests for ImageRenderer support of channel counts outside
 * {1, 3, 4} (media/modules/normalization-helper.js).
 *
 * Before this fix, all six per-pixel render loops in ImageRenderer
 * (_renderFloatDirect, _renderFloatWithLUT, _renderUint16Direct,
 * _renderUint16WithLUT, _renderUint8Direct, _renderUint8WithLUT) only had
 * branches for channels === 1 / 3 / 4; anything else fell through to the
 * r=g=b=0 initializers and rendered opaque black.
 *
 *   - channels === 2 is gray+alpha (e.g. house.tif): value = data[i*2],
 *     alpha = data[i*2+1]. Expect gray levels with the alpha channel applied.
 *   - channels > 4 (e.g. shapes_hyper.tif, SamplesPerPixel=7): the first 3
 *     samples are used as RGB with stride `channels`; extra samples are
 *     display-ignored (opaque alpha) but remain in `data` for pixel
 *     inspection.
 *
 * Run with: node test/image-renderer-channels-test.js
 */

const assert = require('assert');
const path = require('path');

// Minimal ImageData polyfill for ImageRenderer's CPU paths (same shim used by
// test/tiff-sample-format-test.js).
global.ImageData = class ImageData {
	constructor(dataOrWidth, widthOrHeight, maybeHeight) {
		if (typeof dataOrWidth === 'number') {
			this.width = dataOrWidth;
			this.height = widthOrHeight;
			this.data = new Uint8ClampedArray(this.width * this.height * 4);
		} else {
			this.data = dataOrWidth;
			this.width = widthOrHeight;
			this.height = maybeHeight;
		}
	}
};

const gammaOffSettings = {
	normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: false },
	gamma: { in: 1.0, out: 1.0 },
	brightness: { offset: 0 },
};

// For float data (typeMax=1.0) manual-range settings must match that scale,
// not the uint8 0-255 range above.
const gammaOffFloatSettings = {
	normalization: { min: 0, max: 1, autoNormalize: false, gammaMode: false },
	gamma: { in: 1.0, out: 1.0 },
	brightness: { offset: 0 },
};

const gammaOnNonIdentitySettings = {
	normalization: { autoNormalize: false, gammaMode: true },
	gamma: { in: 1.0, out: 2.2 }, // non-identity -> exercises the *WithLUT paths
	brightness: { offset: 0 },
};

function pixelAt(imageData, x, y) {
	const p = (y * imageData.width + x) * 4;
	return {
		r: imageData.data[p],
		g: imageData.data[p + 1],
		b: imageData.data[p + 2],
		a: imageData.data[p + 3],
	};
}

async function main() {
	console.log('🧪 Running ImageRenderer channel-count tests...\n');

	const { ImageRenderer, ImageStatsCalculator: stats } = await import(
		path.join('..', 'out', 'media', 'modules', 'normalization-helper.js').replace(/\\/g, '/')
	);

	{
		const data = Float32Array.of(-1, 0, 0, 127.5, 0, 0, 256, 255, 255, NaN, 0, 0, 1, Infinity, 4);
		const options = { rgbAs24BitGrayscale: true, nanColor: { r: 11, g: 22, b: 33, a: 0 } };
		const range = stats.calculateIntegerStats(data, 5, 1, 3, true);
		assert.deepStrictEqual(range, { min: 0, max: 0xffffff });
		const settings = { ...gammaOffFloatSettings, normalizedFloatMode: true };
		const image = ImageRenderer.render(data, 5, 1, 3, true, range, settings, options);
		assert.deepStrictEqual([...image.data], [
			0, 0, 0, 255, 128, 128, 128, 255, 255, 255, 255, 255, 11, 22, 33, 0, 11, 22, 33, 0,
		]);
		const gamma = ImageRenderer.render(data, 5, 1, 3, true, null, gammaOnNonIdentitySettings, options);
		const gray = Math.round(Math.pow(0x800000 / 0xffffff, 1 / 2.2) * 255);
		assert.deepStrictEqual([...gamma.data.slice(4, 8)], [gray, gray, gray, 255]);
	}

	{
		const { NpyProcessor } = await import('../out/media/modules/npy-processor.js');
		const settings = { normalization: { autoNormalize: true }, rgbAs24BitGrayscale: true };
		const processor = new NpyProcessor({ settings }, { postMessage() {} });
		processor._lastRaw = {
			width: 3, height: 1, channels: 3, dtype: '<f4',
			data: Float32Array.of(0.6, 2.4, 3, 127.5, 0, -7, 255, 255, 300),
		};
		const frame = processor.renderWithSettings();
		assert.deepStrictEqual(processor._cachedStats, { min: 0x010203, max: 0xffffff });
		assert.strictEqual(processor.getColorAtPixel(0, 0, 3, 1), '66.051');
		assert.deepStrictEqual([...frame.data.slice(0, 4)], [0, 0, 0, 255]);
	}

	{
		const { NpyProcessor } = await import('../out/media/modules/npy-processor.js');
		const settings = { ...gammaOffFloatSettings, normalizedFloatMode: true };
		const processor = new NpyProcessor({ settings }, { postMessage() {} });
		const numericDomain = { sampleFormat: 2, typeMin: -32768, typeMax: 32767, bitsPerSample: 16 };
		processor._lastRaw = {
			width: 5, height: 1, channels: 1, dtype: '<i2', numericDomain,
			data: Float32Array.of(-32768, -16384, 0, 16384, 32767),
		};
		const gray = () => [...processor.renderWithSettings().data].filter((_, i) => i % 4 === 0);
		assert.deepStrictEqual(gray(), [0, 64, 128, 191, 255]);
		assert.strictEqual(processor.getColorAtPixel(0, 0, 5, 1), '0');
		assert.strictEqual(processor.getColorAtPixel(2, 0, 5, 1), '0.500008');
		assert.strictEqual(processor.getColorAtPixel(4, 0, 5, 1), '1');
		settings.normalization = { gammaMode: true };
		assert.deepStrictEqual(gray(), [0, 64, 128, 191, 255]);
		settings.gamma = { in: 1, out: 2 };
		assert.deepStrictEqual(gray(), [0, 128, 180, 221, 255]);
		processor._lastRaw = { ...processor._lastRaw, width: 1, channels: 4, data: Float32Array.of(-32768, 0, 32767, 16384) };
		assert.deepStrictEqual([...processor.renderWithSettings().data], [0, 180, 255, 128]);
	}

	{
		const settings = { ...gammaOnNonIdentitySettings, gamma: { in: 1, out: 2 }, brightness: { offset: 0 } };
		const data = Float32Array.of(0, 256, 16384, 65535);
		const render = (typeMax = 65535) => ImageRenderer.render(data, 4, 1, 1, false, null, settings,
			{ uint16Samples: true, typeMax }).data[8];
		assert.strictEqual(render(), 128);
		assert.strictEqual(render(), 128);
		settings.brightness.offset = 1;
		assert.strictEqual(render(), 180);
		settings.gamma.out = 1;
		assert.strictEqual(render(), 128);
		settings.gamma.in = 2;
		assert.strictEqual(render(), 32);
		assert.strictEqual(render(32767), 128);
	}

	for (const Processor of [(await import('../out/media/modules/tga-processor.js')).TgaProcessor,
		(await import('../out/media/modules/web-image-processor.js')).WebImageProcessor]) {
		const settings = { normalization: { autoNormalize: true }, rgbAs24BitGrayscale: false };
		const processor = new Processor({ settings }, { postMessage() {} });
		processor._lastRaw = { width: 2, height: 1, channels: 4, data: Uint8Array.of(1, 2, 3, 255, 4, 5, 6, 255) };
		processor._renderToImageData();
		assert.deepStrictEqual(processor._cachedStats, { min: 1, max: 6 });
		settings.rgbAs24BitGrayscale = true;
		assert.deepStrictEqual([...processor._renderToImageData().data], [0, 0, 0, 255, 255, 255, 255, 255]);
		assert.deepStrictEqual(processor._cachedStats, { min: 0x010203, max: 0x040506 });
		settings.rgbAs24BitGrayscale = false;
		processor._renderToImageData();
		assert.deepStrictEqual(processor._cachedStats, { min: 1, max: 6 });
	}

	// ---------------------------------------------------------------------
	// 1. Synthetic 2-channel (gray+alpha) uint8 data, gamma off (direct path).
	// ---------------------------------------------------------------------
	{
		const width = 2, height = 1;
		// pixel 0: gray=100, alpha=200 ; pixel 1: gray=50, alpha=255
		const data = new Uint8Array([100, 200, 50, 255]);
		const result = ImageRenderer.render(data, width, height, 2, false, { min: 0, max: 255 }, gammaOffSettings, {});
		assert.strictEqual(result.width, width);
		assert.strictEqual(result.height, height);

		const p0 = pixelAt(result, 0, 0);
		assert.deepStrictEqual(p0, { r: 100, g: 100, b: 100, a: 200 },
			'2-channel uint8 direct: gray replicated to RGB, alpha applied from channel 1');
		const p1 = pixelAt(result, 1, 0);
		assert.deepStrictEqual(p1, { r: 50, g: 50, b: 50, a: 255 });
		assert.ok(p0.r !== 0 || p0.g !== 0 || p0.b !== 0, 'must not render opaque black (the pre-fix fallback)');
		console.log('✅ 2-channel (gray+alpha) uint8 direct render: correct gray levels with alpha applied');
	}

	// ---------------------------------------------------------------------
	// 2. Synthetic 2-channel uint8 data, gamma on with non-identity transform
	//    (LUT path) — must still not be black, and alpha must not go through
	//    the gamma LUT (it's a straight passthrough, like the channels===4 path).
	// ---------------------------------------------------------------------
	{
		const width = 1, height = 1;
		const data = new Uint8Array([128, 128]);
		const result = ImageRenderer.render(data, width, height, 2, false, null, gammaOnNonIdentitySettings, {});
		const p0 = pixelAt(result, 0, 0);
		assert.ok(p0.r > 0 && p0.r === p0.g && p0.g === p0.b, '2-channel uint8 LUT render must not be black');
		assert.strictEqual(p0.a, 128, 'alpha channel is a straight passthrough, not gamma-corrected');
		console.log('✅ 2-channel (gray+alpha) uint8 gamma/LUT render: correct gray levels with alpha applied');
	}

	// ---------------------------------------------------------------------
	// 3. Synthetic 2-channel float32 data (typeMax=1.0), gamma off.
	// ---------------------------------------------------------------------
	{
		const width = 2, height = 1;
		const data = new Float32Array([1.0, 0.5, NaN, 1.0]);
		const result = ImageRenderer.render(data, width, height, 2, true, { min: 0, max: 1 }, gammaOffFloatSettings, {
			typeMax: 1.0,
			nanColor: { r: 255, g: 0, b: 255 },
		});
		const p0 = pixelAt(result, 0, 0);
		assert.deepStrictEqual(p0, { r: 255, g: 255, b: 255, a: 128 },
			'2-channel float direct: gray=1.0 -> 255, alpha=0.5 -> 128');
		const p1 = pixelAt(result, 1, 0);
		assert.deepStrictEqual(p1, { r: 255, g: 0, b: 255, a: 255 },
			'2-channel float direct: NaN gray -> nanColor, opaque');
		console.log('✅ 2-channel (gray+alpha) float32 direct render: gray+alpha correct, NaN -> nanColor');
	}

	// ---------------------------------------------------------------------
	// 4. Synthetic 7-channel float32 data (shapes_hyper.tif shape), gamma off.
	//    First 3 samples used as RGB with stride 7; extra 4 are display-ignored.
	// ---------------------------------------------------------------------
	{
		const width = 2, height = 1;
		const channels = 7;
		// pixel 0: R=1.0 G=0.5 B=0.0, extras 0.1/0.2/0.3/0.5
		// pixel 1: R=0.25 G=0.75 B=1.0, extras 0.1/0.2/0.3/0.5
		const data = new Float32Array([
			1.0, 0.5, 0.0, 0.1, 0.2, 0.3, 0.5,
			0.25, 0.75, 1.0, 0.1, 0.2, 0.3, 0.5,
		]);
		assert.strictEqual(data.length, width * height * channels, 'sanity: synthetic buffer matches width*height*channels');
		const result = ImageRenderer.render(data, width, height, channels, true, { min: 0, max: 1 }, gammaOffFloatSettings, {
			typeMax: 1.0,
			nanColor: { r: 255, g: 0, b: 255 },
		});
		const p0 = pixelAt(result, 0, 0);
		assert.deepStrictEqual(p0, { r: 255, g: 128, b: 0, a: 255 },
			'7-channel float direct: first 3 samples as RGB (stride 7), opaque alpha');
		const p1 = pixelAt(result, 1, 0);
		assert.deepStrictEqual(p1, { r: 64, g: 191, b: 255, a: 255 });
		assert.ok(p0.r !== 0 || p0.g !== 0 || p0.b !== 0, 'must not render opaque black (the pre-fix fallback)');
		console.log('✅ 7-channel (RGB + 4 extra) float32 direct render: first 3 as RGB, opaque, not black');
	}

	// ---------------------------------------------------------------------
	// 5. Synthetic 7-channel float32 data, gamma on non-identity (LUT path).
	// ---------------------------------------------------------------------
	{
		const width = 1, height = 1;
		const data = new Float32Array([1.0, 1.0, 1.0, 0.1, 0.2, 0.3, 0.5]);
		const result = ImageRenderer.render(data, width, height, 7, true, null, gammaOnNonIdentitySettings, { typeMax: 1.0 });
		const p0 = pixelAt(result, 0, 0);
		assert.deepStrictEqual(p0, { r: 255, g: 255, b: 255, a: 255 },
			'7-channel float LUT render: full-scale RGB -> white, opaque');
		console.log('✅ 7-channel (RGB + 4 extra) float32 gamma/LUT render: correct, not black');
	}

	// ---------------------------------------------------------------------
	// 6. calculateFloatStats / calculateIntegerStats must scan only the gray
	//    channel for channels === 2 (not alpha), so a wildly different alpha
	//    range can't skew the normalization range computed from gray values.
	// ---------------------------------------------------------------------
	{
		const { ImageStatsCalculator } = await import(
			path.join('..', 'out', 'media', 'modules', 'normalization-helper.js').replace(/\\/g, '/')
		);
		const floatData = new Float32Array([0.2, 0.9, 0.4, 0.9]); // gray: 0.2, 0.4 ; alpha: 0.9, 0.9
		const floatStats = ImageStatsCalculator.calculateFloatStats(floatData, 2, 1, 2);
		const closeEnough = (a, b) => Math.abs(a - b) < 1e-6;
		assert.ok(closeEnough(floatStats.min, 0.2), 'float stats for channels=2 must scan only the gray channel (min)');
		assert.ok(closeEnough(floatStats.max, 0.4), 'float stats for channels=2 must scan only the gray channel (max), excluding alpha=0.9');

		const { finiteRange } = await import('../out/media/modules/finite-range.js');
		for (const Carrier of [Uint8Array, Uint8ClampedArray, Uint16Array]) {
			const max = Carrier === Uint16Array ? 65535 : 255;
			const rgb = new Carrier(32771 * 3 + 2).subarray(1, -1);
			rgb.fill(17);
			rgb[32767] = 0;
			rgb[rgb.length - 1] = max;
			assert.deepStrictEqual(ImageStatsCalculator.calculateIntegerStats(rgb, 32771, 1, 3), { min: 0, max });
			assert.deepStrictEqual(finiteRange(rgb, max), { min: 0, max: 17 });
			assert.deepStrictEqual(finiteRange(rgb, 0), { min: 17, max });
			rgb[0] = max;
			assert.deepStrictEqual(finiteRange(rgb), { min: 0, max });
			rgb.fill(9);
			assert.deepStrictEqual(finiteRange(rgb, 9), { min: Infinity, max: -Infinity });
			assert.deepStrictEqual(finiteRange(new Carrier(0)), { min: Infinity, max: -Infinity });
		}

		const intData = new Uint8Array([10, 250, 20, 250]); // gray: 10, 20 ; alpha: 250, 250
		const intStats = ImageStatsCalculator.calculateIntegerStats(intData, 2, 1, 2);
		assert.strictEqual(intStats.min, 10, 'integer stats for channels=2 must scan only the gray channel (min)');
		assert.strictEqual(intStats.max, 20, 'integer stats for channels=2 must scan only the gray channel (max), excluding alpha=250');
		console.log('✅ calculateFloatStats/calculateIntegerStats scan only the gray channel for channels=2 (alpha excluded)');
	}

	// ---------------------------------------------------------------------
	// 7. A Float32 decode carrier must not force float [0,1] gamma semantics.
	//    Scientific formats use float storage for rescale/NaN while retaining
	//    the source domain separately (e.g. uint8 DICOM remains [0,255]).
	// ---------------------------------------------------------------------
	{
		const data = new Float32Array([0, 128, 255]);
		const result = ImageRenderer.render(data, 3, 1, 1, true, null, {
			normalization: { autoNormalize: false, gammaMode: true },
			gamma: { in: 1, out: 1 },
			brightness: { offset: 0 },
		}, { typeMin: 0, typeMax: 255 });
		assert.deepStrictEqual(
			[pixelAt(result, 0, 0).r, pixelAt(result, 1, 0).r, pixelAt(result, 2, 0).r],
			[0, 128, 255],
			'uint8-valued Float32 carrier must use the supplied [0,255] source domain',
		);
		console.log('✅ Float32 scientific carrier retains uint8 gamma range');
	}

	// ---------------------------------------------------------------------
	// N. A second sample is alpha only when the FILE says so.
	//
	//    GDAL writes ExtraSamples = 0 ("unspecified") for an ordinary 2-band
	//    raster, whose second band is data. Feeding it into alpha rendered a
	//    real 2-band Int16 COG 82% transparent, with no error anywhere
	//    (issue #12). `extraSamplesAreAlpha: false` says the samples are data.
	// ---------------------------------------------------------------------
	for (const [label, data, isFloat, options] of [
		['uint8', new Uint8Array([100, 0, 50, 0]), false, {}],
		['float32', new Float32Array([100, 0, 50, 0]), true, { typeMax: 255 }],
	]) {
		const settings = {
			normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: false },
			gamma: { in: 1.0, out: 1.0 },
			brightness: { offset: 0 },
		};
		const stats = { min: 0, max: 255 };

		// Default (a genuine gray+alpha image): the zero second sample is alpha.
		const asAlpha = ImageRenderer.render(data, 2, 1, 2, isFloat, stats, settings, { ...options });
		assert.strictEqual(pixelAt(asAlpha, 0, 0).a, 0,
			`${label}: without a declaration the second sample is still treated as alpha`);

		// Declared as data: the same pixels must be fully opaque and visible.
		const asData = ImageRenderer.render(data, 2, 1, 2, isFloat, stats, settings,
			{ ...options, extraSamplesAreAlpha: false });
		const first = pixelAt(asData, 0, 0);
		assert.strictEqual(first.a, 255, `${label}: a data band must not make the image transparent`);
		assert.strictEqual(first.r, 100, `${label}: the first sample still drives the gray level`);
		assert.strictEqual(pixelAt(asData, 1, 0).a, 255);
		console.log(`✅ ${label} 2-sample: second sample is alpha only when the file declares it`);
	}

	// The same rule at 4 samples: a 4-band multispectral raster is not RGBA.
	{
		const data = new Uint8Array([200, 150, 100, 0]);
		const settings = {
			normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: false },
			gamma: { in: 1.0, out: 1.0 },
			brightness: { offset: 0 },
		};
		const asRgba = ImageRenderer.render(data, 1, 1, 4, false, { min: 0, max: 255 }, settings, {});
		assert.strictEqual(pixelAt(asRgba, 0, 0).a, 0, '4-sample default stays RGBA');
		const asBands = ImageRenderer.render(data, 1, 1, 4, false, { min: 0, max: 255 }, settings,
			{ extraSamplesAreAlpha: false });
		assert.strictEqual(pixelAt(asBands, 0, 0).a, 255, '4 declared data bands render opaque');
		console.log('✅ 4-sample: a declared multi-band raster is not treated as RGBA');
	}

	// ---------------------------------------------------------------------
	// N+2. A nodata sentinel is absence, not a very low measurement.
	//
	//      GDAL_NODATA (tag 42113) marks pixels the file says hold nothing.
	//      Rendering the sentinel as an ordinary value draws a dark patch that
	//      looks like real coverage — and drags nothing else with it, so it is
	//      indistinguishable from data until someone hovers it.
	// ---------------------------------------------------------------------
	{
		const nanColor = { r: 255, g: 0, b: 255 };
		const settings = {
			normalization: { min: -32768, max: 3000, autoNormalize: false, gammaMode: false },
			gamma: { in: 1.0, out: 1.0 },
			brightness: { offset: 0 },
		};
		const data = new Float32Array([-32768, 1500]);
		const stats = { min: -32768, max: 3000 };

		const withoutSentinel = ImageRenderer.render(data, 2, 1, 1, true, stats, settings, { nanColor, typeMax: 1 });
		assert.notDeepStrictEqual(
			[pixelAt(withoutSentinel, 0, 0).r, pixelAt(withoutSentinel, 0, 0).g, pixelAt(withoutSentinel, 0, 0).b],
			[nanColor.r, nanColor.g, nanColor.b],
			'undeclared, the sentinel is just a low value');

		const withSentinel = ImageRenderer.render(data, 2, 1, 1, true, stats, settings,
			{ nanColor, typeMax: 1, nodataValue: -32768 });
		assert.deepStrictEqual(pixelAt(withSentinel, 0, 0), { r: 255, g: 0, b: 255, a: 255 },
			'a declared nodata pixel is drawn in the nodata colour');
		assert.notStrictEqual(pixelAt(withSentinel, 1, 0).r, 255,
			'ordinary samples are untouched by the sentinel');
		console.log('✅ nodata: a declared sentinel renders as absence, not as a dark value');
	}

	// ---------------------------------------------------------------------
	// N+3. "Transparent" draws pixels with no value as holes.
	//
	//      Alpha 0 is what makes a layer underneath show through and an
	//      exported PNG carry a real hole instead of a coloured patch — the
	//      convention GDAL and QGIS use for nodata.
	// ---------------------------------------------------------------------
	{
		const settings = {
			normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: false },
			gamma: { in: 1.0, out: 1.0 },
			brightness: { offset: 0 },
		};
		const stats = { min: 0, max: 255 };
		const hole = { r: 0, g: 0, b: 0, a: 0 };

		// Non-finite samples, on the float path.
		const floats = new Float32Array([NaN, 128]);
		const rendered = ImageRenderer.render(floats, 2, 1, 1, true, stats, settings,
			{ nanColor: hole, typeMax: 255 });
		assert.strictEqual(pixelAt(rendered, 0, 0).a, 0, 'a NaN sample becomes a hole');
		assert.strictEqual(pixelAt(rendered, 1, 0).a, 255, 'real samples stay opaque');

		// A declared nodata sentinel, which means the same thing.
		const withNodata = ImageRenderer.render(new Float32Array([-9999, 128]), 2, 1, 1, true, stats, settings,
			{ nanColor: hole, typeMax: 255, nodataValue: -9999 });
		assert.strictEqual(pixelAt(withNodata, 0, 0).a, 0, 'a nodata sample becomes a hole too');
		assert.strictEqual(pixelAt(withNodata, 1, 0).a, 255);

		// And on the integer and colour paths, which have their own loops.
		const rgb = ImageRenderer.render(new Uint8Array([10, 20, 30, 40, 50, 60]), 2, 1, 3, false, stats, settings,
			{ nanColor: hole, nodataValue: 10 });
		assert.strictEqual(pixelAt(rgb, 0, 0).a, 0, 'an RGB pixel with a nodata sample becomes a hole');
		assert.strictEqual(pixelAt(rgb, 1, 0).a, 255);

		for (const mode of [gammaOffFloatSettings, gammaOnNonIdentitySettings]) {
			const rgba = ImageRenderer.render(new Float32Array([NaN, 0, 0, 1, 1, 1, 1, 0.5]), 2, 1, 4,
				true, null, mode, { nanColor: hole });
			assert.strictEqual(pixelAt(rgba, 0, 0).a, 0, 'missing RGB overrides source opacity');
			assert.strictEqual(pixelAt(rgba, 1, 0).a, 128, 'valid RGB keeps source opacity');
			const gray = ImageRenderer.render(new Float32Array([4095, 2048]), 1, 1, 2,
				false, null, mode, { typeMax: 4095, uint16Samples: true });
			assert.strictEqual(pixelAt(gray, 0, 0).a, 128, '12-bit coverage uses the declared domain');
		}
		const signed = ImageRenderer.render(new Float32Array([-32768, 0, 32767]), 3, 1, 1,
			false, null, gammaOnNonIdentitySettings, { typeMin: -32768, typeMax: 32767 });
		assert.deepStrictEqual([0, 1, 2].map(x => pixelAt(signed, x, 0).r), [0, 186, 255]);

		// The default stays opaque: only an explicit alpha makes holes.
		const opaque = ImageRenderer.render(floats, 2, 1, 1, true, stats, settings,
			{ nanColor: { r: 255, g: 0, b: 255 }, typeMax: 255 });
		assert.deepStrictEqual(pixelAt(opaque, 0, 0), { r: 255, g: 0, b: 255, a: 255 },
			'a colour choice still paints an opaque pixel');
		console.log('✅ transparent: NaN and nodata render as holes, everything else stays opaque');
	}

	console.log('\n🎉 All ImageRenderer channel-count tests passed.\n');
}

main().catch(err => {
	console.error('❌ ImageRenderer channel-count test failed:');
	console.error(err);
	process.exit(1);
});
