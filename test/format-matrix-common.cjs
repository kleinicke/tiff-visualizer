'use strict';

// Shared by the hosts that replay the website format matrix
// (test/web/goldens/format-matrix.json): VS Code desktop and Web, and the
// JetBrains Java host. Also bundled into VS Code for the Web's worker
// extension host, so it avoids Node-only APIs outside GOLDEN_PATH.

const GOLDEN_PATH = typeof __dirname === 'string' ? `${__dirname}/web/goldens/format-matrix.json` : '';
const RENDER_TOLERANCE = Number((typeof process === 'object' && process.env?.FORMAT_RENDER_TOLERANCE) || 3);
const GRID = 8;

/** Same rounding as test/web/format-matrix.spec.ts. */
function canonical(value) {
	if (typeof value === 'number') return Number.isFinite(value) && !Number.isInteger(value) ? Number(value.toPrecision(6)) : value;
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === 'object') {
		return Object.fromEntries(Object.entries(value)
			.filter(([key]) => !['roiId', 'id', 'name', 'src', 'uri', 'label', 'roi', 'source'].includes(key))
			.map(([key, entry]) => [key, canonical(entry)]));
	}
	return value;
}

function blockMeans(png) {
	const UPNG = require('upng-js');
	const bytes = Uint8Array.from(atob(png), character => character.charCodeAt(0));
	const image = UPNG.decode(bytes.buffer);
	const data = new Uint8Array(UPNG.toRGBA8(image)[0]);
	const { width, height } = image;
	const means = [];
	for (let gy = 0; gy < GRID; gy++) for (let gx = 0; gx < GRID; gx++) {
		const x0 = Math.floor(gx * width / GRID), x1 = Math.max(x0 + 1, Math.floor((gx + 1) * width / GRID));
		const y0 = Math.floor(gy * height / GRID), y1 = Math.max(y0 + 1, Math.floor((gy + 1) * height / GRID));
		const sum = [0, 0, 0, 0];
		let count = 0;
		for (let y = y0; y < Math.min(y1, height); y++) for (let x = x0; x < Math.min(x1, width); x++) {
			const i = (y * width + x) * 4;
			for (let c = 0; c < 4; c++) sum[c] += data[i + c];
			count++;
		}
		for (let c = 0; c < 4; c++) means.push(Math.round(sum[c] / Math.max(1, count)));
	}
	return { width, height, grid: means };
}

/** Lists the differing leaf paths, so a CI log shows what changed. */
function differences(actual, expected, at = '', out = []) {
	if (out.length >= 12) return out;
	if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
		for (const key of new Set([...Object.keys(actual), ...Object.keys(expected)])) differences(actual[key], expected[key], `${at}.${key}`, out);
	} else if (JSON.stringify(actual) !== JSON.stringify(expected)) out.push(`${at || '(root)'}: ${JSON.stringify(actual)} != golden ${JSON.stringify(expected)}`);
	return out;
}


/** Compares one host's inspect/region/capture results with the golden; returns problems. */
function compare(golden, inspect, rows, summary) {
	// Rows name the file by its resource: a full URI or path in IDE hosts, the
	// File's name on the website. Compare the last path segment.
	for (const row of rows) if (typeof row.fileName === 'string') row.fileName = decodeURIComponent(row.fileName.split(/[\\/]/).pop());
	const decoded = JSON.parse(JSON.stringify(canonical({
		width: inspect.width, height: inspect.height, channels: inspect.channels,
		isFloat: inspect.isFloat, sourceNumericType: inspect.sourceNumericType, typeMax: inspect.typeMax, region: rows,
	})));
	const problems = differences(decoded, golden.decoded).map(entry => `decoded ${entry}`);
	if (summary.width !== golden.rendered.width || summary.height !== golden.rendered.height) {
		problems.push(`rendered size ${summary.width}x${summary.height} != golden ${golden.rendered.width}x${golden.rendered.height}`);
	} else {
		const worst = summary.grid.reduce((max, value, i) => Math.max(max, Math.abs(value - golden.rendered.grid[i])), 0);
		if (worst > RENDER_TOLERANCE) {
			problems.push(`rendered 8x8 block means differ by ${worst} (limit ${RENDER_TOLERANCE}); first row RGBA `
				+ `${JSON.stringify(summary.grid.slice(0, 32))}, golden ${JSON.stringify(golden.rendered.grid.slice(0, 32))}`);
		}
	}
	return problems;
}

module.exports = { GOLDEN_PATH, RENDER_TOLERANCE, GRID, canonical, blockMeans, differences, compare };
