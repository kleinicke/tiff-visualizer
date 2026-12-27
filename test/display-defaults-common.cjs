'use strict';

// How the files in test-samples/display-defaults open: what one probe pixel
// shows. Every value follows from the stored sample and the display range, so
// nothing here is a recorded picture. Replayed on the website
// (test/web/display-defaults.spec.ts) and in VS Code (test/vscode-display-defaults.cjs).

const FOLDER = 'test-samples/display-defaults';

/** [file, x, y, brightness, brightness with `netcdfNorthUp` off] */
exports.CASES = [
	['galaxy-and-stars.fits', 250, 200, 116, 116], // 1 on the full range
	['temperature-south-first.nc', 45, 22, 173, 151],
	['temperature-south-first-netcdf4.nc', 45, 22, 173, 151],
	['temperature-north-first.nc', 45, 22, 173, 173],
	['brain-phantom.nii.gz', 36, 44, 235, 235], // 0 on the first slice
].map(([file, x, y, level, storedOrder]) => ({ file: `${FOLDER}/${file}`, x, y, level, storedOrder }));

/** The displayed colour of one pixel of a base64 PNG capture. */
exports.capturedPixel = (png, x, y) => {
	const UPNG = require('upng-js');
	const image = UPNG.decode(Uint8Array.from(Buffer.from(png, 'base64')).buffer);
	const data = new Uint8Array(UPNG.toRGBA8(image)[0]);
	return [...data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
};

exports.closeTo = (actual, level) => actual.every(value => Math.abs(value - level) <= 2);
