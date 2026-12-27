'use strict';

// Drags a handle of the histogram with the mouse in the real VS Code custom
// editor. The extension host owns the display range, so a value that stays
// after the release, and the way back to the automatic range, prove the round
// trip through it.
//
//   npm run compile:quick && npm run test:vscode:histogram-range
//
// Linux CI needs a display: `xvfb-run -a npm run test:vscode:histogram-range`.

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
	const uri = vscode.Uri.file(path.join(root, 'test-samples', 'codec_ref_u16.tif'));
	const inspect = () => vscode.commands.executeCommand('tiffVisualizer._automation', uri, 'inspect', {});
	await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
	for (const deadline = Date.now() + 30_000; ; await sleep(150)) {
		try { await inspect(); break; } catch (error) { if (Date.now() > deadline) throw error; }
	}
	await vscode.commands.executeCommand('tiffVisualizer.toggleHistogram');
	const done = process.env.HISTOGRAM_RANGE_DONE;
	for (const deadline = Date.now() + 60_000; !fs.existsSync(done); await sleep(100)) assert.ok(Date.now() < deadline, 'the mouse steps did not finish');
	const problem = fs.readFileSync(done, 'utf8');
	assert.equal(problem, '', problem);
};

async function histogramFrame(browser) {
	for (const deadline = Date.now() + 60_000; Date.now() < deadline; await sleep(200)) {
		for (const page of browser.contexts().flatMap(context => context.pages())) {
			for (const frame of page.frames()) {
				if (await frame.locator('.histogram-handle.high').isVisible().catch(() => false)) return { page, frame };
			}
		}
	}
	throw new Error('No histogram with handles appeared');
}

async function dragSteps(port) {
	const { chromium, expect } = require('@playwright/test');
	let browser;
	for (const deadline = Date.now() + 60_000; !browser; await sleep(200)) {
		try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`); } catch (error) { if (Date.now() > deadline) throw error; }
	}
	const { page, frame } = await histogramFrame(browser);
	const high = frame.locator('.histogram-handle.high'), reset = frame.getByRole('button', { name: 'Reset range' });
	const value = async () => Number(await high.getAttribute('aria-valuenow'));
	const start = await value();
	const drag = async distance => {
		const box = await high.boundingBox();
		const x = box.x + box.width / 2, y = box.y + box.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x - distance, y, { steps: 8 });
	};
	await drag(140);
	await page.mouse.up();
	const dragged = await value();
	assert.ok(dragged < start * 0.7, `dragged from ${start} to ${dragged}`);
	await sleep(1000);
	assert.equal(await value(), dragged, 'the extension host keeps the dragged range');
	await expect(reset).toBeVisible();
	if (process.env.HISTOGRAM_RANGE_SCREENSHOT) await page.screenshot({ path: process.env.HISTOGRAM_RANGE_SCREENSHOT });
	await frame.getByRole('button', { name: 'Find pixels' }).click();
	const plot = await frame.locator('.histogram-canvas').boundingBox();
	await page.mouse.move(plot.x + plot.width * 0.3, plot.y + 60);
	await expect(frame.locator('.histogram-highlight')).toBeVisible();
	if (process.env.HISTOGRAM_RANGE_SCREENSHOT) await page.screenshot({ path: process.env.HISTOGRAM_RANGE_SCREENSHOT.replace('.png', '-lit.png') });
	await frame.getByRole('button', { name: 'Find pixels' }).click();
	await expect(frame.locator('.histogram-highlight')).toHaveCount(0);
	await drag(40);
	await page.keyboard.press('Escape');
	await page.mouse.up();
	await expect.poll(value).toBe(dragged);
	await reset.click();
	await expect.poll(value).toBe(start);
	await expect(reset).toBeHidden();
	console.log(`PASS dragged ${start} to ${dragged}, Escape kept it, reset went back to ${start}`);
}

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tiff-histogram-range-'));
		const done = path.join(temp, 'done');
		const port = await new Promise(resolve => {
			const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
		});
		// The desktop app's Electron variables must not leak into the test host.
		for (const key of Object.keys(process.env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) delete process.env[key];
		try {
			await Promise.all([
				runTests({
					...(process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE } : {}),
					extensionDevelopmentPath: root, extensionTestsPath: __filename, extensionTestsEnv: { HISTOGRAM_RANGE_DONE: done },
					launchArgs: [root, `--user-data-dir=${path.join(temp, 'profile')}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions', `--remote-debugging-port=${port}`],
				}),
				dragSteps(port).then(() => fs.writeFileSync(done, ''), error => { fs.writeFileSync(done, String(error?.stack || error)); }),
			]);
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
}
