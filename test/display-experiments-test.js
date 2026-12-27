// Display defaults behind switches: which images get other settings or ranges,
// and that every image keeps today's behaviour with the switches off.
const assert = require('node:assert/strict');
const { loadSource } = require('./lib/load-source.cjs');

const { settingsFormat, autoRanges, isGray16Png, offeredRanges, HELD_RANGE } = loadSource('shared/display-experiments.ts');
const { defaultDisplaySettings } = loadSource('shared/display-settings.ts');
const { EXPERIMENTS } = loadSource('shared/experiments.ts');
const all = Object.fromEntries(EXPERIMENTS.map(({ key }) => [key, true]));

const exr = (...displayedChannels) => ({ formatType: 'exr-float', samplesPerPixel: displayedChannels.length, bitsPerSample: 32, displayedChannels });
const gray16 = formatType => ({ formatType, samplesPerPixel: 1, bitsPerSample: 16 });

// [image, switch, settings key with that switch on]
const cases = [
	[exr('R', 'G', 'B'), 'exrGamma', 'exr-color'],
	[exr('R', 'G', 'B', 'A'), 'exrGamma', 'exr-color'],
	[exr('beauty.R', 'beauty.G', 'beauty.B'), 'exrGamma', 'exr-color'],
	[exr('Y', 'RY', 'BY'), 'exrGamma', 'exr-color'],
	[exr('normals.R', 'normals.G', 'normals.B'), 'exrGamma', 'exr-float'],
	[exr('normals.X', 'normals.Y', 'normals.Z'), 'exrGamma', 'exr-float'],
	[exr('Z'), 'exrGamma', 'exr-float'],
	[gray16('png'), 'autoRange16BitGray', 'png-gray16'],
	[gray16('ppm'), 'autoRange16BitGray', 'pgm-gray16'],
	[{ ...gray16('png'), samplesPerPixel: 3 }, 'autoRange16BitGray', 'png'],
	[{ ...gray16('png'), bitsPerSample: 8 }, 'autoRange16BitGray', 'png'],
	[{ ...gray16('ppm'), bitsPerSample: 8 }, 'autoRange16BitGray', 'ppm'],
	[{ formatType: 'pfm', samplesPerPixel: 1, bitsPerSample: 32 }, 'autoRangeFloatGray', 'pfm-gray'],
	[{ formatType: 'pfm', samplesPerPixel: 3, bitsPerSample: 32 }, 'autoRangeFloatGray', 'pfm'],
	[{ formatType: 'tiff-float', samplesPerPixel: 1, bitsPerSample: 32 }, 'autoRangeFloatGray', 'tiff-float-gray'],
	[{ formatType: 'tiff-float', samplesPerPixel: 3, bitsPerSample: 32 }, 'autoRangeFloatGray', 'tiff-float'],
	[{ formatType: 'jpg', samplesPerPixel: 1, bitsPerSample: 8 }, 'autoRange16BitGray', 'jpg'],
];
for (const [info, key, expected] of cases) {
	const name = JSON.stringify(info);
	assert.equal(settingsFormat(info, {}), info.formatType, `${name}: unchanged with every switch off`);
	assert.equal(settingsFormat(info, { [key]: true }), expected, `${name} with ${key}`);
	assert.equal(settingsFormat(info, { ...all, [key]: false }), info.formatType, `${name}: only ${key} changes it`);
}
const exrColor = defaultDisplaySettings('exr-color');
assert.equal(exrColor.normalization.gammaMode, true);
assert.deepEqual([exrColor.gamma.in, exrColor.gamma.out], [1, 2.2], 'EXR samples are linear and the screen is not');

const fits = { format: 'FITS', zscale: [878, 1214] };
assert.deepEqual(autoRanges(fits, {}), []);
assert.deepEqual(autoRanges(fits, { fitsZscale: true }), [{ label: 'zscale', range: { min: 878, max: 1214 } }, { label: 'Full range' }]);
assert.deepEqual(autoRanges({ format: 'FITS' }, all), [], 'a FITS file without the range keeps its minimum and maximum');
assert.deepEqual(autoRanges({ format: 'FITS', zscale: [3, 3] }, all), [], 'an empty range is never used');

const windows = [{ name: 'Soft tissue', center: 40, width: 400, min: -160, max: 239 }, { name: '', center: -600, width: 1500, min: -1350, max: 149 }];
assert.deepEqual(autoRanges({ format: 'DICOM', windows }, {}), []);
assert.deepEqual(autoRanges({ format: 'DICOM', windows }, { dicomFileWindow: true }).map(range => range.label),
	['Soft tissue 40/400', 'Window -600/1500', 'Full range'], 'the first window is the default and the whole range stays one click away');
assert.deepEqual(autoRanges({ format: 'DICOM', windows: [windows[0], windows[0]] }, all).length, 2, 'repeated windows are listed once');
assert.deepEqual(autoRanges(null, all), []);

const held = { min: 1, max: 9, label: HELD_RANGE };
assert.deepEqual(offeredRanges({ format: 'NetCDF' }, {}, { min: 1, max: 9 }), []);
assert.deepEqual(offeredRanges({ format: 'NetCDF' }, {}, held), [{ label: HELD_RANGE, range: { min: 1, max: 9 } }, { label: 'Fit this plane' }]);
assert.deepEqual(offeredRanges(fits, { fitsZscale: true }, held).map(range => range.label), [HELD_RANGE, 'zscale', 'Full range']);

const ihdr = (bits, color) => { const head = new Uint8Array(33); head.set([0x89, 0x50, 0x4e, 0x47]); head[24] = bits; head[25] = color; return head; };
assert.ok(isGray16Png(ihdr(16, 0)));
for (const [bits, color] of [[8, 0], [16, 2], [16, 4]]) assert.ok(!isGray16Png(ihdr(bits, color)), `${bits}-bit colour type ${color}`);
assert.ok(!isGray16Png(undefined));

console.log(`display experiments: ${cases.length} images keep their settings with the switches off and change only with their own`);
