// Replays the website format matrix (test/web/goldens/format-matrix.json)
// through the JetBrains plugin's Java host: the real ViewerServer serves the
// JetBrains viewer bundle and the file over loopback, as it does inside the
// IDE's JCEF browser, and Chromium stands in for JCEF. Decoded data must match
// the goldens exactly and the rendered image within the matrix tolerance.
//
//   node jetbrains/scripts/format-matrix.mjs            # build viewers, run all
//   SKIP_VIEWER_BUILD=1 FORMAT_FILTER=jxl node jetbrains/scripts/format-matrix.mjs
//
// Needs a JDK 21 (javac/java on PATH or JAVA_HOME). No IDE is required.

import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(root, '..');
const { GOLDEN_PATH, blockMeans, compare } = createRequire(import.meta.url)(path.join(repo, 'test/format-matrix-common.cjs'));
const bin = name => process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name) : name;

function run(command, args, options = {}) {
	const result = spawnSync(command, args, { stdio: 'inherit', ...options });
	if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status ?? result.error})`);
}

// The viewer bundle exactly as the plugin packages it (without the license
// collection step of prepare-viewers.mjs, which needs an offline Cargo cache).
if (process.env.SKIP_VIEWER_BUILD !== '1') run(process.execPath, ['scripts/build-web.mjs', '--jetbrains'], { cwd: repo });

// The IDE-independent host classes, compiled with a plain JDK.
const classes = mkdtempSync(path.join(os.tmpdir(), 'jetbrains-format-matrix-'));
const sources = ['ViewerServer', 'ViewerFormats', 'ViewerSessionState']
	.map(name => path.join(root, 'src/main/java/de/kleinicke/visualizer', `${name}.java`));
run(bin('javac'), ['-encoding', 'UTF-8', '--release', '21', '-d', classes, ...sources]);
const classpath = [classes, path.join(root, 'build/viewer-resources'), path.join(root, 'src/main/resources')].join(path.delimiter);

const exports = mkdtempSync(path.join(os.tmpdir(), 'jetbrains-exports-'));

const EXPORTED = { file: 'test-samples/house.tif', name: 'house-export.png', width: 512, height: 512 };
const goldens = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'));
const filter = process.env.FORMAT_FILTER;
const files = Object.keys(goldens).filter(file => !filter || file.includes(filter));

async function startHost(file, companion) {
	const extra = companion ? [path.join(repo, companion)] : [];
	const host = spawn(bin('java'), ['-cp', classpath, path.join(root, 'scripts/smoke-server.java'), path.join(repo, file), 'image', exports, ...extra],
		{ stdio: ['pipe', 'pipe', 'ignore'] });
	const url = await new Promise((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error('Java host startup timed out')), 30000);
		host.stdout.once('data', data => { clearTimeout(timeout); resolve(data.toString().trim()); });
		host.once('error', error => { clearTimeout(timeout); reject(error); });
		host.once('exit', code => { clearTimeout(timeout); reject(new Error(`Java host exited: ${code}`)); });
	});
	const [primary, other] = url.split(' ');
	return { url: primary, companion: other, stop: () => { host.stdin.end(); host.kill(); } };
}

/** Multiple loopback origins in the same IDE session. Opening a new editor
 *  must see saved changes from every tab, including a reset from a stale one. */
async function checkSession(browser) {
	const host = await startHost(EXPORTED.file, 'test-samples/binary-test.pgm');
	const context = await browser.newContext();
	const open = async url => {
		const page = await context.newPage();
		await page.goto(url);
		await page.waitForFunction(() => window.scientificImageHost?.snapshot().ready && document.body.classList.contains('ready'));
		return page;
	};
	const edit = async (page, name, values) => {
		const saved = page.waitForResponse(r => r.url().endsWith('/state/formats') && r.ok(), { timeout: 5000 });
		await page.evaluate(([name, values]) => {
			if (values) window.scientificImageHost.adjust(name, values);
			else window.scientificImageHost.command(name);
		}, [name, values]);
		await saved;
	};
	const settings = page => page.evaluate(() => {
		const { gamma, exposure, modifiedPicker } = window.scientificImageHost.snapshot();
		return [gamma.in, exposure, modifiedPicker];
	});
	try {
		const first = await open(host.url);
		const second = await open(host.url);
		const other = await open(host.companion);
		const original = await settings(first);
		await edit(first, 'gamma', [1.8, 2.1]);
		await edit(second, 'exposure', [1.5]);
		await edit(other, 'toggleColorPickerMode');
		assert.deepEqual(await settings(await open(host.url)), [1.8, 1.5, false]);
		assert.equal((await settings(await open(host.companion)))[2], true);

		second.once('dialog', dialog => dialog.accept());
		await edit(second, 'resetAllSettings');
		await edit(first, 'toggleColorPickerMode');
		assert.deepEqual(await settings(await open(host.url)), [original[0], original[1], true]);
		assert.equal((await settings(await open(host.companion)))[2], false);
	} finally {
		await context.close();
		host.stop();
	}
}

/** Reads the viewer's replies to the host, as the website matrix does. */
function captureViewerMessages() {
	Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, set(factory) {
		Object.defineProperty(window, 'acquireVsCodeApi', { configurable: true, value: () => {
			const api = factory();
			const post = api.postMessage.bind(api);
			api.postMessage = message => {
				window.dispatchEvent(new CustomEvent('__testViewerMessage', { detail: message }));
				return post(message);
			};
			return api;
		} });
	} });
}

function automation(page, operation, args = {}) {
	return page.evaluate(({ operation, args }) => new Promise((resolve, reject) => {
		const id = crypto.randomUUID();
		const receive = event => {
			const message = event.detail;
			if (message?.type === 'automationResult' && message.id === id) {
				clearTimeout(timer); window.removeEventListener('__testViewerMessage', receive);
				if (message.error) reject(new Error(message.error)); else resolve(message.result);
			}
		};
		const timer = setTimeout(() => { window.removeEventListener('__testViewerMessage', receive); reject(new Error(`No automation response to ${operation}`)); }, 20000);
		window.addEventListener('__testViewerMessage', receive);
		window.postMessage({ type: 'automationRequest', id, operation, args }, location.origin);
	}), { operation, args });
}

/** What the matrix cannot say: Zarr folders, and samples whose layout the user enters. */
async function enterRawLayout(page) {
	const form = page.getByRole('form', { name: 'Raw data layout' });
	await form.getByLabel('Width').fill('24');
	await form.getByLabel('Height').fill('16');
	await form.getByLabel('Number type').selectOption('u2');
	await form.getByRole('button', { name: 'Open' }).click();
}
const REQUESTED = [
	{ file: 'test-samples/zarr/cells.ome.zarr', x: 7, y: 3, value: 187 },
	{ file: 'test-samples/zarr/results.zarr', x: 8, y: 5, value: 5.25 },
	{ file: 'test-samples/raw/ramp_24x16x3_uint16.raw', x: 5, y: 2, value: 53, prepare: enterRawLayout },
].filter(({ file }) => !filter || file.includes(filter));
if (!files.length && !REQUESTED.length) throw new Error('no format-matrix cases selected');

const browser = await chromium.launch();
const failures = [];
try {
	for (const file of files) {
		const started = Date.now();
		const host = await startHost(file);
		const page = await browser.newPage({ viewport: { width: 856, height: 900 } });
		const problems = [];
		page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
		page.on('response', response => { if (response.status() >= 400 && !response.url().endsWith('/Lost.lof')) problems.push(`${response.status()} ${response.url()}`); });
		try {
			await page.addInitScript(captureViewerMessages);
			await page.goto(host.url);
			await page.waitForFunction(() => window.scientificImageHost?.snapshot().ready, null, { timeout: 60000 });
			const inspect = await automation(page, 'inspect');
			const region = await automation(page, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
			let summary = blockMeans((await automation(page, 'capture')).png);
			for (let attempt = 0; attempt < 5; attempt++) {
				await page.waitForTimeout(100);
				const next = blockMeans((await automation(page, 'capture')).png);
				if (JSON.stringify(next) === JSON.stringify(summary)) break;
				summary = next;
			}
			problems.push(...compare(goldens[file], inspect, region.rows, summary));
		} catch (error) {
			problems.push(error instanceof Error ? error.message.split('\n')[0] : String(error));
			if (process.env.FORMAT_DEBUG) console.log(await page.evaluate(() => ({ body: document.body.className, snapshot: window.scientificImageHost?.snapshot() })).catch(e => e.message));
		} finally {
			await page.close();
			host.stop();
		}
		if (problems.length) {
			failures.push(file);
			console.log(`FAIL ${file}: ${problems.join('; ')}`);
		} else {
			console.log(`PASS ${file} (${Date.now() - started} ms)`);
		}
	}
	for (const { file, x, y, value, prepare } of REQUESTED) {
		const host = await startHost(file);
		const page = await browser.newPage({ viewport: { width: 856, height: 900 } });
		const problems = [];
		page.on('response', response => { if (response.status() >= 500) problems.push(`${response.status()} ${response.url()}`); });
		try {
			await page.addInitScript(captureViewerMessages);
			await page.goto(host.url);
			await prepare?.(page);
			await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
			const { values } = await automation(page, 'pixel', { x, y });
			if (values.length !== 1 || values[0] !== value) problems.push(`pixel ${x},${y} is ${values}, not ${value}`);
		} catch (error) {
			problems.push(error instanceof Error ? error.message.split('\n')[0] : String(error));
		} finally {
			await page.close();
			host.stop();
		}
		if (problems.length) failures.push(file);
		console.log(problems.length ? `FAIL ${file}: ${problems.join('; ')}` : `PASS ${file}`);
	}
	if (!filter || EXPORTED.file.includes(filter)) {
		try {
			await checkSession(browser);
			console.log('PASS settings shared across editors');
		} catch (error) {
			failures.push('session settings');
			console.log('FAIL settings shared across editors:', error);
		}
	}
	// An export goes through the host, which asks where to save it, and not through a browser download.
	if (!filter || EXPORTED.file.includes(filter)) {
		const { file, name, width, height } = EXPORTED;
		const target = path.join(exports, name);
		const host = await startHost(file);
		const page = await browser.newPage({ viewport: { width: 856, height: 900 } });
		const problems = [];
		page.on('download', () => problems.push('used a browser download'));
		try {
			await page.goto(host.url);
			await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 60000 });
			await page.evaluate(() => window.scientificImageHost.command('exportLayers'));
			// A single-channel image also offers a PNG with the color bar, so the
			// viewer asks which; the plain PNG is chosen first while no bar is shown.
			const popover = page.locator('#web-control-popover');
			await popover.waitFor({ state: 'visible', timeout: 5000 }).catch(() => undefined);
			if (await popover.isVisible()) await popover.getByRole('button', { name: 'Export' }).click();
			for (let wait = 0; wait < 150 && !existsSync(target); wait++) await page.waitForTimeout(100);
			const png = readFileSync(target);
			if (png.toString('latin1', 1, 4) !== 'PNG' || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) problems.push('not the expected PNG');
		} catch (error) {
			problems.push(error instanceof Error ? error.message.split('\n')[0] : String(error));
		} finally {
			await page.close();
			host.stop();
		}
		if (problems.length) failures.push(`export of ${file}`);
		console.log(problems.length ? `FAIL export of ${file}: ${problems.join('; ')}` : `PASS export of ${file}`);
	}
} finally {
	await browser.close();
	rmSync(exports, { recursive: true, force: true });
	rmSync(classes, { recursive: true, force: true });
}
const total = files.length + REQUESTED.length + (!filter || EXPORTED.file.includes(filter) ? 2 : 0);
console.log(`${total - failures.length}/${total} checks passed in the JetBrains host`);
if (failures.length) process.exitCode = 1;
