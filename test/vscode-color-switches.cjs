'use strict';

// A color switch of the right-click menu holds for the files opened after it,
// each in its own editor tab, until it is turned off. Uses the real VS Code
// custom editor and the mouse.
//
//   npm run compile:quick && npm run test:vscode:color-switches
//
// Linux CI needs a display: `xvfb-run -a npm run test:vscode:color-switches`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { encodePng, withChunks } = require('./lib/png-fixture.js');
const root = path.join(__dirname, '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const LABEL = 'Interpret as Light (HDR)';

// Whether the switch is on when each file opens, and whether it is then used.
const STEPS = [
	{ file: 'first.png', on: false, use: true },
	{ file: 'second.png', on: true, use: true },
	{ file: 'third.png', on: false, use: false },
];

async function appears(file) {
	for (const deadline = Date.now() + 90_000; !fs.existsSync(file); await sleep(100)) assert.ok(Date.now() < deadline, `${path.basename(file)} did not appear`);
}

// Called inside a real VS Code extension host by @vscode/test-electron.
exports.run = async () => {
	const vscode = require('vscode');
	const folder = process.env.COLOR_SWITCHES_FOLDER;
	for (const { file } of STEPS) {
		const uri = vscode.Uri.file(path.join(folder, file));
		await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
		for (const deadline = Date.now() + 60_000; ; await sleep(150)) {
			try { await vscode.commands.executeCommand('tiffVisualizer._automation', uri, 'pixel', { x: 1, y: 1 }); break; }
			catch (error) { if (Date.now() > deadline) throw error; }
		}
		fs.writeFileSync(path.join(folder, `${file}.opened`), '');
		await appears(path.join(folder, `${file}.checked`));
	}
};

/** The viewer of the tab that opened last. A picture in a hidden tab also counts as visible within its own frame. */
async function newViewer(browser, seen) {
	for (const deadline = Date.now() + 30_000; Date.now() < deadline; await sleep(200)) {
		for (const page of browser.contexts().flatMap(context => context.pages())) {
			for (const frame of page.frames()) {
				if (seen.has(frame)) continue;
				const picture = frame.locator('body.ready canvas:visible, body.ready img.scale-to-fit:visible').first();
				if (await picture.isVisible().catch(() => false)) {
					seen.add(frame);
					return { page, frame, picture };
				}
			}
		}
	}
	throw new Error('No new viewer is visible');
}

async function useSwitches(port, folder) {
	const { chromium } = require('@playwright/test');
	await appears(path.join(folder, `${STEPS[0].file}.opened`));
	const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
	const seen = new Set();
	for (const { file, on, use } of STEPS) {
		await appears(path.join(folder, `${file}.opened`));
		const { page, frame, picture } = await newViewer(browser, seen);
		const item = frame.getByRole('menuitem', { name: LABEL });
		const openMenu = async expected => {
			let text;
			for (const deadline = Date.now() + 20_000; Date.now() < deadline; await sleep(200)) {
				// Toggling HDR can replace the native image with a canvas during the click.
				// Click the picture's position so the new surface receives the event too.
				const box = await picture.boundingBox();
				if (!box) continue;
				await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
				text = await item.innerText({ timeout: 2_000 }).catch(() => undefined);
				if (text?.startsWith('✓') === expected) return;
				await page.keyboard.press('Escape');
			}
			assert.fail(`${file}: the menu shows ${text}`);
		};
		await openMenu(on);
		if (use) {
			await item.click({ force: true });
			await openMenu(!on);
		}
		await page.keyboard.press('Escape');
		console.log(`PASS ${file} opened with the switch ${on ? 'on' : 'off'}${use ? `, then turned ${on ? 'off' : 'on'}` : ''}`);
		fs.writeFileSync(path.join(folder, `${file}.checked`), '');
	}
}

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tiff-color-switches-'));
		// A gray ramp that says it is PQ in BT.2020.
		const png = withChunks(Buffer.from(encodePng({ width: 256, height: 128, ctype: 2, depth: 16, sample: x => x * 200 })), [['cICP', [9, 16, 0, 1]]]);
		for (const { file } of STEPS) fs.writeFileSync(path.join(temp, file), png);
		const port = await new Promise(resolve => {
			const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
		});
		// The desktop app's Electron variables must not leak into the test host.
		for (const key of Object.keys(process.env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) delete process.env[key];
		try {
			await Promise.all([
				runTests({
					...(process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE } : {}),
					extensionDevelopmentPath: root, extensionTestsPath: __filename, extensionTestsEnv: { COLOR_SWITCHES_FOLDER: temp },
					launchArgs: [root, `--user-data-dir=${path.join(temp, 'profile')}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions', `--remote-debugging-port=${port}`],
				}),
				useSwitches(port, temp),
			]);
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
}
