'use strict';

// Opens the display-default samples in the real VS Code custom editor and
// checks one probe pixel against test/display-defaults-common.cjs. Maps are
// also checked with `tiffVisualizer.netcdfNorthUp` turned off while they are
// open, and opened with it off, which is a different path (settings sent
// before the first render).
//
//   npm run compile:quick && npm run test:vscode:display-defaults
//
// Linux CI needs a display: `xvfb-run -a npm run test:vscode:display-defaults`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
const { CASES, capturedPixel, closeTo } = require('./display-defaults-common.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Called inside a real VS Code extension host by @vscode/test-electron.
exports.run = async () => {
	const vscode = require('vscode');
	const automate = (uri, operation, args) => vscode.commands.executeCommand('tiffVisualizer._automation', uri, operation, args);
	const toggleNorthUp = () => vscode.commands.executeCommand('tiffVisualizer.toggleNetcdfNorthUp');
	const open = uri => vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
	const close = () => vscode.commands.executeCommand('workbench.action.closeAllEditors');
	const expectLevel = async (uri, x, y, level, when) => {
		let actual = 'no image';
		for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(150)) {
			try { actual = capturedPixel((await automate(uri, 'capture')).png, x, y); } catch { continue; }
			if (closeTo(actual, level)) return;
		}
		assert.fail(`${when}: pixel ${x},${y} shows ${actual}, expected ${level}`);
	};
	const failures = [];
	for (const { file, x, y, level, storedOrder } of CASES) {
		const uri = vscode.Uri.file(path.join(root, file));
		try {
			await open(uri);
			await expectLevel(uri, x, y, level, 'opened');
			if (file.endsWith('.nc')) {
				await toggleNorthUp();
				await expectLevel(uri, x, y, storedOrder, 'north up turned off while open');
				await close();
				await open(uri);
				await expectLevel(uri, x, y, storedOrder, 'opened with north up off');
				await toggleNorthUp();
				await expectLevel(uri, x, y, level, 'north up turned on again');
			}
			console.log(`PASS ${path.basename(file)}`);
		} catch (error) {
			failures.push(file);
			console.log(`FAIL ${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			await vscode.workspace.getConfiguration('tiffVisualizer').update('netcdfNorthUp', undefined, vscode.ConfigurationTarget.Global);
			await close();
		}
	}
	console.log(`${CASES.length - failures.length}/${CASES.length} display defaults passed in VS Code`);
	if (failures.length) throw new Error(`Display defaults failed in VS Code: ${failures.join(', ')}`);
};

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tiff-display-defaults-'));
		// The desktop app's Electron variables must not leak into the test host.
		for (const key of Object.keys(process.env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) delete process.env[key];
		try {
			await runTests({
				...(process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE } : {}),
				extensionDevelopmentPath: root, extensionTestsPath: __filename,
				launchArgs: [root, `--user-data-dir=${path.join(temp, 'profile')}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions'],
			});
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().catch(error => { console.error(error); process.exitCode = 1; });
}
