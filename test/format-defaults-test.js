/**
 * Per-format default visualization settings.
 *
 * `AppStateManager` picks a starting normalization mode from the image format.
 * Getting this wrong does not throw or fail any decode — the image simply
 * renders black, white, or washed out, and the user has to fix it by hand every
 * time they open that kind of file. That makes it exactly the sort of rule
 * worth pinning down in a test rather than rediscovering from a bug report.
 *
 * The distinction being asserted is between AUTHORED PICTURES and COMPUTED
 * ARRAYS. A uint8 PNG spans 0..255 by construction, so gamma mode's
 * [0, typeMax] assumption fits it. A uint8 NumPy array might be a label map
 * holding 0..3, and a uint64 one normalized against 2^64-1 renders completely
 * black — so arrays auto-normalize to their actual data range instead.
 *
 * Run with: node test/format-defaults-test.js
 */

const assert = require('assert');
const { loadSource } = require('./lib/load-source.cjs');

const AUTO_NORMALIZE = [
	// NumPy arrays: computed data, arbitrary range, either sample type.
	'npy-float', 'npy-uint',
	// These TIFF measurements rarely span the full type range.
	'tiff-int-signed', 'tiff-int-wide', 'tiff-uint16',
	// Scientific containers: values are measurements, not display levels.
	'fits', 'dicom', 'netcdf', 'czi',
	// Gray and 16-bit JPEG XR, and a FLOAT JPEG XL, carry scene-referred values that gamma
	// mode's [0, 1] would clip. Their integer siblings stay in GAMMA_MODE
	// below — the decoder reports which it produced, so the two formats do
	// not have to share one compromise.
	'jxr', 'jxl-float',
	// Gray or deep JPEG 2000 is mostly remote sensing and medical data.
	'jp2',
	// One channel of float samples is a measurement: depth, disparity, height.
	'tiff-float-gray', 'pfm-gray', 'exr-float',
];

const GAMMA_MODE = [
	// Authored pictures whose integer samples do span the type's range.
	'png', 'jpg', 'ppm', 'tiff-int', 'sgi', 'tga', 'webp', 'avif', 'heic', 'camera-raw', 'bmp', 'ico', 'jxl',
	// Eight-bit colour JPEG 2000 is a photograph or a scan.
	'jp2-color',
	// Layered creative documents are authored pictures too.
	'ora', 'kra', 'psd', 'psb', 'xcf', 'affinity',
	// Float images conventionally stored in 0..1.
	'tiff-float', 'pfm', 'hdr',
	// Colour EXR: 1.0 is white, linear samples.
	'exr-color',
	// 32-bit Photoshop files are linear as well.
	'psd-float', 'psb-float',
	// Pictures of 8 bits per colour, and HDR screenshots, in scientific containers.
	'jxr-color', 'jxr-hdr', 'dicom-color', 'czi-color', 'nd2-color', 'lif-color',
];

async function main() {
	const { pictureFormat } = loadSource('shared/display-settings.ts');
	for (const [format, channels, bitsPerSample, sampleFormat, hdrWhite, expected] of [
		['dicom', 3, 8, 1, undefined, 'dicom-color'], ['dicom', 1, 8, 1, undefined, 'dicom'], ['dicom', 3, 16, 1, undefined, 'dicom'],
		['czi', 3, 8, 1, undefined, 'czi-color'], ['czi', 1, 8, 1, undefined, 'czi'], ['czi', 3, 16, 1, undefined, 'czi'],
		['jxr', 4, 8, 1, undefined, 'jxr-color'], ['jxr', 4, 16, 3, 2.5, 'jxr-hdr'], ['jxr', 1, 32, 3, undefined, 'jxr'], ['fits', 3, 8, 1, undefined, 'fits'],
		['jp2', 3, 8, 1, undefined, 'jp2-color'], ['jp2', 1, 8, 1, undefined, 'jp2'], ['jp2', 3, 16, 1, undefined, 'jp2'], ['jp2', 3, 8, 2, undefined, 'jp2'],
	]) { assert.strictEqual(pictureFormat(format, { channels, bitsPerSample, sampleFormat, hdrWhite }), expected); }

	const { AppStateManager } = loadSource('src/imagePreview/appStateManager.ts');

	console.log('🧪 Running per-format default settings tests...\n');
	let count = 0;

	const { NormalizationStatusBarEntry, sampleBounds } = loadSource('src/imagePreview/normalizationStatusBarEntry.ts');
	const status = Object.create(NormalizationStatusBarEntry.prototype);
	status.entry = { show() {} };
	const signed = { sampleFormat: 2, bitsPerSample: 16 };
	assert.deepStrictEqual(sampleBounds(signed), { min: -32768, max: 32767 });
	assert.deepStrictEqual(sampleBounds({ ...signed, typeMin: -17, typeMax: 99 }), { min: -17, max: 99 });
	status.updateFormatInfo(signed);
	status.show(false, true);
	assert.match(status.entry.tooltip, /\[-32768, 32767\]/);
	status.setNormalizedFloatMode(true);
	status.updateImageStats(-16384, 0);
	status.show(true, false);
	assert.strictEqual(status.entry.text, 'Auto-Norm: [0.25, 0.5]');
	status.updateFormatInfo({ sampleFormat: 1, bitsPerSample: 8 });
	status.updateImageStats(0, 0);
	status.show(true, false);
	assert.strictEqual(status.entry.text, 'Auto-Norm: [0, 0]');
	status.updateImageStats(16, 128);
	status.show(true, false);
	assert.strictEqual(status.entry.text, 'Auto-Norm: [0.0627, 0.502]');

	const settingsFor = (format) => {
		const manager = new AppStateManager();
		manager.setImageFormat(format);
		return manager.imageSettings;
	};

	for (const format of AUTO_NORMALIZE) {
		const { normalization } = settingsFor(format);
		assert.strictEqual(normalization.autoNormalize, true,
			`'${format}' holds computed values of arbitrary range and must auto-normalize`);
		assert.strictEqual(normalization.gammaMode, false,
			`'${format}' must not start in gamma mode: normalizing against the full type range `
			+ `renders typical data black (a uint64 array against 2^64-1 is the extreme case)`);
		count++;
	}
	console.log(`✅ ${AUTO_NORMALIZE.length} computed-array formats default to auto-normalize`);

	for (const format of GAMMA_MODE) {
		const { normalization } = settingsFor(format);
		assert.strictEqual(normalization.gammaMode, true,
			`'${format}' is an authored picture whose samples span the type range; it should start in gamma mode`);
		assert.strictEqual(normalization.autoNormalize, false,
			`'${format}' must not auto-normalize: stretching an authored image to its own min/max `
			+ `changes how it is meant to look`);
		count++;
	}
	console.log(`✅ ${GAMMA_MODE.length} authored-image formats default to gamma mode`);

	// The two modes are mutually exclusive by construction; a format in both
	// (or neither) would leave the renderer's behaviour ambiguous.
	for (const format of [...AUTO_NORMALIZE, ...GAMMA_MODE]) {
		const { normalization } = settingsFor(format);
		assert.notStrictEqual(normalization.autoNormalize, normalization.gammaMode,
			`'${format}': autoNormalize and gammaMode must not agree — exactly one applies`);
	}
	console.log('✅ every format selects exactly one of auto-normalize / gamma mode');
	count++;

	// The host chooses the initial HTML fast path before the webview reports its
	// format. Looking up another format must therefore be side-effect free and
	// must not leak the settings from the currently open document.
	const manager = new AppStateManager();
	manager.setImageFormat('png');
	manager.updateGamma(1.4, 2.2);
	const pngSettings = manager.getSettingsForFormat('png');
	const jpegSettings = manager.getSettingsForFormat('jpg');
	assert.deepStrictEqual(pngSettings.gamma, { in: 1.4, out: 2.2 },
		'the active format lookup must return its current settings');
	assert.deepStrictEqual(jpegSettings.gamma, { in: 2.2, out: 2.2 },
		'a different format lookup must return that format\'s defaults');
	assert.strictEqual(manager.currentFormat, 'png',
		'looking up initial settings for another document must not switch the active format');
	jpegSettings.gamma.in = 9;
	assert.strictEqual(manager.getSettingsForFormat('jpg').gamma.in, 2.2,
		'callers must receive a copy rather than mutate the cached/default settings');
	console.log('✅ side-effect-free per-format lookup preserves active and cached settings');
	count++;

	console.log(`\n🎉 All ${count} per-format default checks passed.\n`);
}

main().catch(error => {
	console.error('❌ Per-format defaults test failed:');
	console.error(error);
	process.exit(1);
});
