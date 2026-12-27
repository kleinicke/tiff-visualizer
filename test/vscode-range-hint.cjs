'use strict';

// Opens a nearly black 12-bit image in the real VS Code custom editor, clicks
// "Fit range" with the mouse and checks that the extension host switched the
// display to the automatic range.
//
//   npm run compile:quick && npm run test:vscode:range-hint
//
// Linux CI needs a display: `xvfb-run -a npm run test:vscode:range-hint`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Called inside a real VS Code extension host by @vscode/test-electron.
exports.run = async () => {
	const vscode = require('vscode');
	const uri = vscode.Uri.file(process.env.RANGE_HINT_IMAGE);
	const normalization = async () => (await vscode.commands.executeCommand('tiffVisualizer._automation', uri, 'inspect', {})).settings.normalization;
	const until = async (expected, when) => {
		let actual;
		for (const deadline = Date.now() + 60_000; Date.now() < deadline; await sleep(150)) {
			try { actual = await normalization(); } catch { continue; }
			if (actual.autoNormalize === expected) return;
		}
		assert.fail(`${when}: ${JSON.stringify(actual)}`);
	};
	await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
	await until(false, 'opened over the full range');
	fs.writeFileSync(process.env.RANGE_HINT_OPENED, '');
	await until(true, 'after Fit range');
	console.log('PASS Fit range switched VS Code to the automatic range');
};

async function clickFit(port, opened) {
	const { chromium } = require('@playwright/test');
	for (const deadline = Date.now() + 60_000; !fs.existsSync(opened); await sleep(200)) assert.ok(Date.now() < deadline, 'the image did not open');
	const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
	for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(200)) {
		for (const page of browser.contexts().flatMap(context => context.pages())) {
			for (const frame of page.frames()) {
				const hint = frame.locator('.range-hint');
				if (!await hint.isVisible().catch(() => false)) continue;
				assert.match(await hint.innerText(), /Values run from 85 to 2416/);
				if (process.env.RANGE_HINT_SCREENSHOT) await page.screenshot({ path: process.env.RANGE_HINT_SCREENSHOT });
				await hint.getByRole('button', { name: 'Fit range' }).click();
				return;
			}
		}
	}
	throw new Error('No range hint appeared');
}

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tiff-range-hint-'));
		const opened = path.join(temp, 'opened'), image = path.join(temp, 'camera.pgm');
		const samples = Buffer.alloc(300 * 200 * 2);
		for (let index = 0; index < 60_000; index++) samples.writeUInt16BE(Math.round(85 + 2331 * index / 59_999), index * 2);
		fs.writeFileSync(image, Buffer.concat([Buffer.from('P5\n300 200\n65535\n'), samples]));
		const port = await new Promise(resolve => {
			const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
		});
		// The desktop app's Electron variables must not leak into the test host.
		for (const key of Object.keys(process.env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) delete process.env[key];
		try {
			await Promise.all([
				runTests({
					...(process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE } : {}),
					extensionDevelopmentPath: root, extensionTestsPath: __filename, extensionTestsEnv: { RANGE_HINT_OPENED: opened, RANGE_HINT_IMAGE: image },
					launchArgs: [root, `--user-data-dir=${path.join(temp, 'profile')}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions', `--remote-debugging-port=${port}`],
				}),
				clickFit(port, opened),
			]);
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
}
