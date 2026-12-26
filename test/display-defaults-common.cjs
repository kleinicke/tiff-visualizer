'use strict';

// Display defaults behind switches (docs/experiments.md): what one probe pixel
// of each sample shows with its switch off and on. The samples come from
// scripts/make-display-default-samples.py; every value follows from the stored
// sample and the display range, so nothing here is a recorded picture.
// Replayed on the website (test/web/display-defaults.spec.ts) and in VS Code
// (test/vscode-display-defaults.cjs).

const FOLDER = 'test-samples/display-defaults';

/** [file, switch, x, y, brightness (or RGB) off, brightness (or RGB) on] */
exports.CASES = [
	['render-with-lamp.exr', 'exrGamma', 210, 150, [0, 0, 0], [111, 107, 100]],
	['render-depth-only.exr', 'exrGamma', 294, 225, 6, 6],
	['depth-millimetres.png', 'autoRange16BitGray', 200, 150, 17, 228],
	['depth-millimetres.pgm', 'autoRange16BitGray', 200, 150, 17, 228],
	['dark-night-photo.png', 'autoRange16BitGray', 200, 150, 11, 39],
	['disparity.pfm', 'autoRangeFloatGray', 280, 225, 255, 186],
	['terrain-metres.tif', 'autoRangeFloatGray', 100, 75, 255, 110],
	['probability-never-above-0.33.tif', 'autoRangeFloatGray', 200, 150, 43, 64],
	['galaxy-and-stars.fits', 'fitsZscale', 250, 200, 1, 116],
	['ct-series/slice-2.dcm', 'dicomFileWindow', 160, 160, 77, 203],
	['temperature-south-first.nc', 'netcdfNorthUp', 45, 22, 151, 173],
	['temperature-south-first-netcdf4.nc', 'netcdfNorthUp', 45, 22, 151, 173],
	['temperature-north-first.nc', 'netcdfNorthUp', 45, 22, 173, 173],
	['brain-phantom.nii.gz', 'niftiMiddleSlice', 36, 44, 0, 235],
].map(([file, key, x, y, off, on]) => ({ file: `${FOLDER}/${file}`, key, x, y, off: rgb(off), on: rgb(on) }));

function rgb(value) { return Array.isArray(value) ? value : [value, value, value]; }

/** The displayed colour of one pixel of a base64 PNG capture. */
exports.capturedPixel = (png, x, y) => {
	const UPNG = require('upng-js');
	const image = UPNG.decode(Uint8Array.from(Buffer.from(png, 'base64')).buffer);
	const data = new Uint8Array(UPNG.toRGBA8(image)[0]);
	return [...data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
};

exports.closeTo = (actual, expected, tolerance = 2) => actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance);
