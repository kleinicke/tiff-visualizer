'use strict';

// Opens a PDF417 code in the real VS Code custom editor, runs "Toggle Barcode
// Scanning" and checks the result card: the scanner's worker and WASM file must
// load through webview URLs, which the website tests do not cover.
//
//   npm run compile:quick && npm run test:vscode:barcodes
//
// Without a display: `xvfb-run -a npm run test:vscode:barcodes`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');
const text = 'ID card 4711';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Called inside a real VS Code extension host by @vscode/test-electron.
exports.run = async () => {
	const vscode = require('vscode');
	const uri = vscode.Uri.file(process.env.BARCODE_IMAGE);
	await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
	await vscode.commands.executeCommand('tiffVisualizer.toggleBarcodeScanning');
	for (const deadline = Date.now() + 60_000; !fs.existsSync(process.env.BARCODE_READ); await sleep(200)) {
		assert.ok(Date.now() < deadline, 'no barcode was read');
	}
	console.log('PASS VS Code read the PDF417 code');
};

async function readCard(port, done) {
	const { chromium } = require('@playwright/test');
	let browser;
	for (const deadline = Date.now() + 90_000; Date.now() < deadline; await sleep(200)) {
		browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
		for (const page of browser?.contexts().flatMap(context => context.pages()) ?? []) {
			for (const frame of page.frames()) {
				const card = frame.locator('.barcode-card');
				if (!await card.first().isVisible().catch(() => false)) continue;
				assert.equal(await card.count(), 1);
				assert.equal(await card.locator('.barcode-title span').innerText(), 'PDF417');
				assert.equal(await card.locator('.barcode-text').innerText(), text);
				if (process.env.BARCODE_SCREENSHOT) await page.screenshot({ path: process.env.BARCODE_SCREENSHOT });
				fs.writeFileSync(done, '');
				return;
			}
		}
	}
	throw new Error('No result card appeared');
}

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const { createWriter } = await import('tapirscan/write');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tiff-barcodes-'));
		const done = path.join(temp, 'read'), image = path.join(temp, 'pdf417.png');
		const writer = await createWriter();
		fs.writeFileSync(image, writer.png(writer.image('PDF417', text, { moduleSize: 4 })));
		const port = await new Promise(resolve => {
			const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
		});
		// The desktop app's Electron variables must not leak into the test host.
		for (const key of Object.keys(process.env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) delete process.env[key];
		try {
			await Promise.all([
				runTests({
					...(process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE } : {}),
					extensionDevelopmentPath: root, extensionTestsPath: __filename, extensionTestsEnv: { BARCODE_IMAGE: image, BARCODE_READ: done },
					launchArgs: [root, `--user-data-dir=${path.join(temp, 'profile')}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions', `--remote-debugging-port=${port}`],
				}),
				readCard(port, done),
			]);
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
}
