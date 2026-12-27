'use strict';

// The contents of an HDF5 file in the real VS Code editor: a text and a table
// open in the window, and a file it links to is found beside it and opened.
//
//   npm run compile:quick && npm run test:vscode:linked-files
//   VSCODE_EXECUTABLE=<path> uses an installed VS Code instead of a downloaded one.
//
// Linux needs a display: `xvfb-run -a npm run test:vscode:linked-files`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
const PORT = 9338;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, what) {
	for (const deadline = Date.now() + 65_000; ;) {
		let problem;
		try { const value = await read(); if (value) { return value; } } catch (error) { problem = error; }
		if (Date.now() > deadline) { throw new Error(`${what}: ${problem?.message ?? 'timed out'}`); }
		await sleep(100);
	}
}

exports.run = async () => {
	const vscode = require('vscode');
	const folder = process.env.LINKED_TEMP;
	for (const name of ['mixed.h5', 'linked.h5']) { fs.copyFileSync(path.join(root, 'test-samples', 'contents', name), path.join(folder, name)); }
	const uri = vscode.Uri.file(path.join(folder, 'mixed.h5'));
	await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
	await sleep(1500); // A request sent before the page listens is lost.
	await until(() => vscode.commands.executeCommand('tiffVisualizer._automation', uri, 'pixel', { x: 1, y: 1 }), 'the image opens');
	await vscode.commands.executeCommand('tiffVisualizer.toggleMetadata');

	const browser = await require('playwright').chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
	const viewer = await until(async () => {
		for (const frame of browser.contexts().flatMap(context => context.pages()).flatMap(page => page.frames())) {
			if (await frame.locator('.metadata-contents .tag-tree-action').count().catch(() => 0)) { return frame; }
		}
	}, 'the contents are listed');
	const entry = name => viewer.locator('.metadata-contents .metadata-panel-row', { has: viewer.locator('.metadata-panel-row-name').getByText(name, { exact: true }) }).first();

	// What is beside the file is found, what is not is marked.
	await until(async () => (await entry('gone').innerText()).includes('(not found)'), 'the missing file is marked');
	assert.ok(!(await entry('frames').innerText()).includes('(not found)'));

	await entry('config').click();
	await until(async () => (await viewer.locator('.content-window').innerText()).includes('exposure'), 'a text opens');
	await entry('Columns as one table').click();
	await until(async () => (await viewer.locator('.content-row').first().innerText()).includes('step 0'), 'a table opens');
	if (process.env.LINKED_SHOT) { await viewer.page().screenshot({ path: process.env.LINKED_SHOT }); }

	await entry('frames').click();
	const active = await until(() => {
		const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
		return input?.uri?.path.endsWith('linked.h5') && input;
	}, 'the linked file opens');
	assert.equal(active.viewType, 'tiffVisualizer.previewEditor');
	await browser.close();
	console.log('PASS contents: texts, tables and linked files');
};

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'linked-files-'));
		for (const key of Object.keys(process.env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_') && key !== 'VSCODE_EXECUTABLE') delete process.env[key];
		try {
			await runTests({
				...(process.env.VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.VSCODE_EXECUTABLE } : {}),
				extensionDevelopmentPath: root, extensionTestsPath: __filename,
				extensionTestsEnv: { LINKED_TEMP: temp, LINKED_SHOT: process.env.LINKED_SHOT ?? '' },
				launchArgs: [temp, `--user-data-dir=${path.join(temp, 'profile')}`, `--remote-debugging-port=${PORT}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions',
					...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
			});
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().catch(error => { console.error(error); process.exitCode = 1; });
}
