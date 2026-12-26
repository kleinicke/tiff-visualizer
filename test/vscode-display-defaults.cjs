'use strict';

// Opens the display-default samples in the real VS Code custom editor, flips
// each switch in the settings while the image is open, and checks one probe
// pixel against test/display-defaults-common.cjs. Then opens each sample again
// with its switch already on, which is a different path (native first paint,
// settings sent before the first render).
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
	const flip = (key, on) => vscode.workspace.getConfiguration('tiffVisualizer.experiments').update(key, on || undefined, vscode.ConfigurationTarget.Global);
	const open = uri => vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
	const expectPixel = async (uri, x, y, colour, when) => {
		let actual = 'no image';
		for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(150)) {
			try { actual = capturedPixel((await automate(uri, 'capture')).png, x, y); } catch { continue; }
			if (closeTo(actual, colour)) return;
		}
		assert.fail(`${when}: pixel ${x},${y} shows ${actual}, expected ${colour}`);
	};
	const failures = [];
	for (const { file, key, x, y, off, on } of CASES) {
		const uri = vscode.Uri.file(path.join(root, file));
		try {
			await open(uri);
			await expectPixel(uri, x, y, off, 'switch off');
			await flip(key, true);
			await expectPixel(uri, x, y, on, 'turned on while open');
			await flip(key, false);
			await expectPixel(uri, x, y, off, 'turned off again');
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
			await flip(key, true);
			await open(uri);
			await expectPixel(uri, x, y, on, 'opened with the switch on');
			console.log(`PASS ${key} on ${path.basename(file)}`);
		} catch (error) {
			failures.push(file);
			console.log(`FAIL ${key} on ${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			await flip(key, false);
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		}
	}
	// The normalization menu lists the file's other windows; pick the second one.
	const ct = vscode.Uri.file(path.join(root, 'test-samples/display-defaults/ct-series/slice-2.dcm'));
	try {
		await flip('dicomFileWindow', true);
		await open(ct);
		await expectPixel(ct, 160, 160, [203, 203, 203], 'soft tissue window');
		const menu = vscode.commands.executeCommand('tiffVisualizer.setNormalizationRange');
		await sleep(1000);
		await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
		await vscode.commands.executeCommand('workbench.action.quickOpenSelectNext');
		await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
		await menu;
		await expectPixel(ct, 224, 240, [216, 216, 216], 'lung window from the menu');
		console.log('PASS lung window picked in the normalization menu');
	} catch (error) {
		failures.push('normalization menu');
		console.log(`FAIL normalization menu: ${error instanceof Error ? error.message : String(error)}`);
	} finally {
		await flip('dicomFileWindow', false);
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
	console.log(`${CASES.length + 1 - failures.length}/${CASES.length + 1} display defaults passed in VS Code`);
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
