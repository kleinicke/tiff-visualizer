/**
 * Fills and vector masks that a PSD describes instead of storing their
 * pixels give what psd-tools gives (test/goldens/psd-fills.json, made by
 * scripts/differential/make_psd_fills.py).
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { writePsd } = require('ag-psd');

async function main() {
	const { decodeLayeredPreview } = await import('../out/media/modules/layered-preview-decoders.js');
	const { width, height, cases } = JSON.parse(fs.readFileSync('test/goldens/psd-fills.json', 'utf8'));
	const failures = [];
	for (const { name, layers, rgba } of cases) {
		const document = writePsd({ width, height, imageData: { width, height, data: new Uint8ClampedArray(width * height * 4) }, children: layers });
		const result = decodeLayeredPreview('psd', document, { layersOnly: true, reconstruct: true });
		const actual = result.reconstructedData, expected = Buffer.from(rgba, 'base64');
		if (!actual) { failures.push(`${name}: nothing was drawn: ${result.document.warnings}`); continue; }
		let worst = 0, at = 0, off = 0;
		for (let index = 0; index < expected.length; index++) {
			// Colour under full transparency does not count, and under partial
			// transparency it counts as much as it shows.
			const alpha = expected[index | 3], weight = index % 4 === 3 ? 1 : alpha / 255;
			const difference = Math.abs(actual[index] - expected[index]) * weight;
			if (difference > 1.01) { off++; }
			if (difference > worst) { worst = difference; at = index; }
		}
		if (off) {
			const pixel = at >> 2, show = data => [...data.slice(pixel * 4, pixel * 4 + 4)];
			failures.push(`${name}: ${off} samples differ, most at ${pixel % width}, ${Math.floor(pixel / width)}: ${show(actual)} instead of ${show(expected)}`);
		}
	}
	assert.deepEqual(failures, []);

	// Artboards: Photoshop's scripts say 1 white, 2 black, 3 transparent, 4 a colour
	// of its own. The background and what lies in the artboard end at its edge.
	const white = { r: 255, g: 255, b: 255 }, knots = [[4, 1], [8, 1], [8, 6], [4, 6]].map(([x, y]) => ({ linked: true, points: [x, y, x, y, x, y] }));
	for (const [backgroundType, background] of [[1, [255, 255, 255, 255]], [2, [0, 0, 0, 255]], [3, [0, 0, 0, 0]], [4, [9, 80, 200, 255]]]) {
		const size = { width: 8, height: 6 };
		const document = writePsd({
			...size, imageData: { ...size, data: new Uint8ClampedArray(8 * 6 * 4) }, children: [{
				name: 'board', artboard: { rect: { left: 1, top: 1, right: 6, bottom: 5 }, backgroundType, color: { r: 9, g: 80, b: 200 } },
				children: [{ name: 'inside', vectorFill: { type: 'color', color: { ...white, b: 0 } }, vectorMask: { paths: [{ open: false, operation: 'combine', fillRule: 'even-odd', knots }] } }],
			}],
		});
		const data = decodeLayeredPreview('psd', document, { layersOnly: true, reconstruct: true }).reconstructedData;
		const pixel = (x, y) => [...data.slice((y * 8 + x) * 4, (y * 8 + x) * 4 + 4)];
		assert.deepEqual([pixel(1, 1), pixel(3, 4), pixel(4, 2), pixel(5, 4)], [background, background, [255, 255, 0, 255], [255, 255, 0, 255]], `artboard background ${backgroundType}`);
		assert.deepEqual([pixel(0, 1), pixel(1, 5), pixel(6, 2), pixel(5, 5)].map(rgba => rgba[3]), [0, 0, 0, 0], 'outside the artboard');
	}

	// A path that begins with Subtract cuts a hole into a full mask.
	const hole = decodeLayeredPreview('psd', writePsd({
		width: 8, height: 6, imageData: { width: 8, height: 6, data: new Uint8ClampedArray(8 * 6 * 4) },
		children: [{ name: 'hole', vectorFill: { type: 'color', color: white }, vectorMask: { paths: [{ open: false, operation: 'subtract', fillRule: 'even-odd', knots }] } }],
	}), { layersOnly: true, reconstruct: true }).reconstructedData;
	assert.deepEqual([hole[3], hole[(2 * 8 + 5) * 4 + 3]], [255, 0]);

	// The stops of a gradient map keep their places, also after an export.
	const { writeLayerDocument } = await import('../out/media/modules/layer-document-writers.js');
	const colorStops = [[0, white], [0.25, { r: 200, g: 10, b: 10 }], [1, { r: 0, g: 0, b: 0 }]].map(([location, color]) => ({ location, color, midpoint: 0.5 }));
	const map = { type: 'gradient map', name: 'm', gradientType: 'solid', colorStops, opacityStops: [{ opacity: 1, location: 0, midpoint: 0.5 }, { opacity: 1, location: 1, midpoint: 0.5 }] };
	const read = bytes => decodeLayeredPreview('psd', bytes, { layersOnly: true }).layerAssets.find(asset => asset.adjustment).adjustment;
	const mapped = read(writePsd({ width: 1, height: 1, imageData: { width: 1, height: 1, data: new Uint8ClampedArray(4) }, children: [{ name: 'map', adjustment: map }] }));
	assert.deepEqual(mapped.stops, [{ position: 0, color: white }, { position: 0.25, color: colorStops[1].color }, { position: 1, color: colorStops[2].color }]);
	const exported = writeLayerDocument('psd', [{ id: 'map', name: 'map', kind: 'adjustment', adjustment: mapped, width: 1, height: 1, channels: 4, visible: true, opacity: 1, blendMode: 'normal' }], 1, 1, { width: 1, height: 1, data: new Uint8ClampedArray(4) });
	assert.deepEqual(read(exported.data.slice().buffer).stops, mapped.stops);
	console.log(`PSD fills: ${cases.length} documents agree with psd-tools`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
