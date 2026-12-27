// The windows a DICOM offers for Auto mode, and which EXR layers open as a color picture.
const assert = require('node:assert/strict');
const { loadSource } = require('./lib/load-source.cjs');

const { autoRanges } = loadSource('media/modules/auto-ranges.ts');
const windows = [{ name: 'Soft tissue', center: 40, width: 400, min: -160, max: 239 }, { name: '', center: -600, width: 1500, min: -1350, max: 149 }];
assert.deepEqual(autoRanges({ format: 'DICOM', windows }).map(range => range.label),
	['Soft tissue 40/400', 'Window -600/1500', 'Full range'], 'the first window is the default and the whole range stays available');
assert.equal(autoRanges({ format: 'DICOM', windows: [windows[0], windows[0]] }).length, 2, 'repeated windows are listed once');
for (const metadata of [null, undefined, { format: 'DICOM' }, { format: 'DICOM', windows: [] }, { format: 'FITS', windows }, { format: 'NPY', zscale: { min: 0, max: 1 } }]) {
	assert.deepEqual(autoRanges(metadata), [], 'without a stored window the minimum and maximum apply');
}
assert.deepEqual(autoRanges({ format: 'FITS', zscale: { min: 1, max: 5 } }).map(range => range.label), ['zscale', 'Full range']);
assert.deepEqual(autoRanges({ format: 'CZI', savedRange: { min: 1, max: 5 } }).map(range => range.label), ['Full range', 'Saved in ZEN'], 'the automatic range stays the default');
assert.deepEqual(autoRanges({ imageJRange: { min: 1, max: 5 } }).map(range => range.label), ['Saved in ImageJ', 'Full range'], 'an ImageJ file opens as it was saved');

const { zscale, zscaleLimits } = loadSource('media/modules/zscale.ts');
// Repeating sky levels plus 100 bright values, against astropy 8 ZScaleInterval().get_limits.
const sky = Float64Array.from({ length: 1000 }, (_, i) => i < 900 ? 1000 + i % 60 : 5000 + 300 * (i - 900)).sort();
const limits = zscaleLimits(sky);
assert.ok(Math.abs(limits.min - 1000) < 1e-6 && Math.abs(limits.max - 1166.5906075655694) < 1e-6, JSON.stringify(limits));
for (const flat of [new Float32Array(0), new Float32Array(64).fill(NaN), new Float32Array(5000).fill(7)]) { assert.equal(zscale(flat, 50), null); }
// A frame that is blank apart from one corner still has a range.
const mostlyBlank = new Float32Array(200 * 200).fill(NaN);
for (let i = 0; i < 600; i++) { mostlyBlank[i] = i; }
assert.deepEqual(zscale(mostlyBlank, 200), { min: 0, max: 599 });

const { isColorPicture } = loadSource('media/modules/exr-color.ts');
for (const channels of [['R', 'G', 'B'], ['R', 'G', 'B', 'A'], ['beauty.R', 'beauty.G', 'beauty.B'], ['Y', 'RY', 'BY'], ['ViewLayer.Combined.R', 'ViewLayer.Combined.G', 'ViewLayer.Combined.B', 'ViewLayer.Combined.A']]) {
	assert.ok(isColorPicture(channels), channels.join());
}
for (const channels of [undefined, [], ['Y'], ['Z'], ['R'], ['normals.R', 'normals.G', 'normals.B'], ['normal.X', 'normal.Y', 'normal.Z'], ['ViewLayer.Vector.R', 'ViewLayer.Vector.G', 'ViewLayer.Vector.B']]) {
	assert.ok(!isColorPicture(channels), String(channels));
}
console.log('auto ranges: DICOM windows, FITS zscale and EXR color layers');
