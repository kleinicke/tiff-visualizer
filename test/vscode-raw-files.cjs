'use strict';

// A file without a header in the real VS Code editor: the command, the form in
// the webview, and the answers VS Code keeps for the next editor.
//
//   npm run compile:quick && node test/vscode-raw-files.cjs
//   VSCODE_EXECUTABLE=<path> uses an installed VS Code instead of a downloaded one.
//
// Linux needs a display: `xvfb-run -a node test/vscode-raw-files.cjs`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
const PORT = 9337;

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
	const temp = process.env.RAW_TEMP;
	const sample = path.join(root, 'test-samples', 'raw', 'ramp_24x16x3_uint16.raw');
	const file = name => { const target = path.join(temp, name); fs.copyFileSync(sample, target); return vscode.Uri.file(target); };
	const automate = (uri, operation, args) => vscode.commands.executeCommand('tiffVisualizer._automation', uri, operation, args);
	const pixel = async uri => (await automate(uri, 'pixel', { x: 5, y: 2 })).values;

	const first = file('dump.bin');
	await vscode.commands.executeCommand('tiffVisualizer.openRawFile', first);
	const browser = await require('playwright').chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
	const form = await until(async () => {
		for (const page of browser.contexts().flatMap(context => context.pages())) {
			for (const frame of page.frames()) {
				const found = frame.getByRole('form', { name: 'Raw data layout' });
				if (await found.count().catch(() => 0)) { return found; }
			}
		}
	}, 'the form appears');
	await form.getByLabel('Width').fill('24');
	await form.getByLabel('Height').fill('16');
	await form.getByLabel('Number type').selectOption('u2');
	await form.getByRole('button', { name: 'Open' }).click();
	assert.deepEqual(await until(() => pixel(first), 'the file opens'), [53]);

	// Only disconnects; the next webview is VS Code's alone.
	await browser.close();

	// Another editor, and a file VS Code has never seen: the answers were kept.
	const second = file('second.raw');
	await vscode.commands.executeCommand('vscode.openWith', second, 'tiffVisualizer.previewEditor', { preview: false });
	await sleep(1500); // A request sent before the page listens is lost.
	assert.deepEqual(await until(() => pixel(second), 'the next file of this size opens'), [53]);
	console.log('PASS raw files: command, form and remembered answers');
};

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'raw-files-'));
		for (const key of Object.keys(process.env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_') && key !== 'VSCODE_EXECUTABLE') delete process.env[key];
		try {
			await runTests({
				...(process.env.VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.VSCODE_EXECUTABLE } : {}),
				extensionDevelopmentPath: root, extensionTestsPath: __filename,
				extensionTestsEnv: { RAW_TEMP: temp },
				launchArgs: [temp, `--user-data-dir=${path.join(temp, 'profile')}`, `--remote-debugging-port=${PORT}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions',
					...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
			});
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().catch(error => { console.error(error); process.exitCode = 1; });
}
