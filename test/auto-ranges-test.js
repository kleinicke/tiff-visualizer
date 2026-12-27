// The windows a DICOM offers for Auto mode, and which EXR layers open as a color picture.
const assert = require('node:assert/strict');
const { loadSource } = require('./lib/load-source.cjs');

const { autoRanges } = loadSource('media/modules/auto-ranges.ts');
const windows = [{ name: 'Soft tissue', center: 40, width: 400, min: -160, max: 239 }, { name: '', center: -600, width: 1500, min: -1350, max: 149 }];
assert.deepEqual(autoRanges({ format: 'DICOM', windows }).map(range => range.label),
	['Soft tissue 40/400', 'Window -600/1500', 'Full range'], 'the first window is the default and the whole range stays available');
assert.equal(autoRanges({ format: 'DICOM', windows: [windows[0], windows[0]] }).length, 2, 'repeated windows are listed once');
for (const metadata of [null, undefined, { format: 'DICOM' }, { format: 'DICOM', windows: [] }, { format: 'FITS', windows }]) {
	assert.deepEqual(autoRanges(metadata), [], 'without a stored window the minimum and maximum apply');
}

const { isColorPicture } = loadSource('media/modules/exr-color.ts');
for (const channels of [['R', 'G', 'B'], ['R', 'G', 'B', 'A'], ['beauty.R', 'beauty.G', 'beauty.B'], ['Y', 'RY', 'BY'], ['ViewLayer.Combined.R', 'ViewLayer.Combined.G', 'ViewLayer.Combined.B', 'ViewLayer.Combined.A']]) {
	assert.ok(isColorPicture(channels), channels.join());
}
for (const channels of [undefined, [], ['Y'], ['Z'], ['R'], ['normals.R', 'normals.G', 'normals.B'], ['normal.X', 'normal.Y', 'normal.Z'], ['ViewLayer.Vector.R', 'ViewLayer.Vector.G', 'ViewLayer.Vector.B']]) {
	assert.ok(!isColorPicture(channels), String(channels));
}
console.log('auto ranges: DICOM windows and EXR color layers');
