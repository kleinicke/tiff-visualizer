'use strict';

// Opens every file of the website format matrix in the real VS Code custom
// editor and checks it against the same goldens (test/web/goldens/format-matrix.json):
// decoded dimensions, numeric domain and full-image statistics must match
// exactly, and the rendered image's 8x8 block means within a small tolerance.
// This covers what the website matrix cannot: the extension host's file
// reading, resource URLs, per-format settings and webview message transport.
//
//   npm run compile:quick && npm run test:vscode:formats
//   FORMAT_FILTER=jxl npm run test:vscode:formats   # subset by path substring
//
// Linux CI needs a display: `xvfb-run -a npm run test:vscode:formats`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
const GOLDEN_PATH = path.join(root, 'test/web/goldens/format-matrix.json');
const RENDER_TOLERANCE = Number(process.env.FORMAT_RENDER_TOLERANCE || 3);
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
	const image = UPNG.decode(Buffer.from(png, 'base64'));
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

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Called inside a real VS Code extension host by @vscode/test-electron.
exports.run = async () => {
	const vscode = require('vscode');
	const goldens = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));
	const filter = process.env.FORMAT_FILTER;
	const files = Object.keys(goldens).filter(file => !filter || file.includes(filter));
	assert.ok(files.length > 0, 'no format-matrix cases selected');
	const automate = (uri, operation, args) => vscode.commands.executeCommand('tiffVisualizer._automation', uri, operation, args);
	const failures = [];
	for (const file of files) {
		const started = Date.now();
		const uri = vscode.Uri.file(path.join(root, file));
		try {
			await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
			// The preview registers asynchronously, and the viewer answers once
			// decoding has finished; retry while it is still starting.
			let inspect;
			const deadline = Date.now() + 60_000;
			for (;;) {
				try { inspect = await automate(uri, 'inspect'); break; } catch (error) {
					if (Date.now() > deadline) throw error;
					await sleep(250);
				}
			}
			const region = await automate(uri, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
			// Take captures until two in a row agree, as the website matrix does.
			let summary = blockMeans((await automate(uri, 'capture')).png);
			for (let attempt = 0; attempt < 5; attempt++) {
				await sleep(100);
				const next = blockMeans((await automate(uri, 'capture')).png);
				if (JSON.stringify(next) === JSON.stringify(summary)) break;
				summary = next;
			}
			// Rows name the file by its resource: a full URI here, the File's
			// name on the website. Compare the last path segment.
			for (const row of region.rows) if (typeof row.fileName === 'string') row.fileName = decodeURIComponent(row.fileName.split('/').pop());
			const decoded = JSON.parse(JSON.stringify(canonical({
				width: inspect.width, height: inspect.height, channels: inspect.channels,
				isFloat: inspect.isFloat, sourceNumericType: inspect.sourceNumericType, typeMax: inspect.typeMax, region: region.rows,
			})));
			const golden = goldens[file];
			const diff = differences(decoded, golden.decoded);
			assert.ok(diff.length === 0, `decoded data differs from the website golden: ${diff.join('; ')}`);
			assert.deepEqual([summary.width, summary.height], [golden.rendered.width, golden.rendered.height], 'rendered size differs');
			const worst = summary.grid.reduce((max, value, i) => Math.max(max, Math.abs(value - golden.rendered.grid[i])), 0);
			assert.ok(worst <= RENDER_TOLERANCE, `rendered 8x8 block means differ from the golden by ${worst} (limit ${RENDER_TOLERANCE}); `
				+ `first row RGBA ${JSON.stringify(summary.grid.slice(0, 32))}, golden ${JSON.stringify(golden.rendered.grid.slice(0, 32))}`);
			console.log(`PASS ${file} (${Date.now() - started} ms)`);
		} catch (error) {
			failures.push(file);
			console.log(`FAIL ${file}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		}
	}
	console.log(`${files.length - failures.length}/${files.length} formats passed in VS Code`);
	if (failures.length) throw new Error(`Formats failed in VS Code: ${failures.join(', ')}`);
};

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tiff-format-matrix-'));
		// The desktop app's Electron variables must not leak into the test host.
		const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')));
		for (const key of Object.keys(inherited)) delete process.env[key];
		try {
			await runTests({
				...(process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE } : {}),
				extensionDevelopmentPath: root, extensionTestsPath: __filename,
				extensionTestsEnv: { FORMAT_FILTER: process.env.FORMAT_FILTER || '', FORMAT_RENDER_TOLERANCE: process.env.FORMAT_RENDER_TOLERANCE || '' },
				launchArgs: [root, `--user-data-dir=${path.join(temp, 'profile')}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions'],
			});
		} finally {
			Object.assign(process.env, inherited);
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().catch(error => { console.error(error); process.exitCode = 1; });
}
