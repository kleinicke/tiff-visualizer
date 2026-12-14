// Opens the first half and the first twentieth of every format-matrix file
// through the JetBrains plugin's Java host, as test/web/truncated-files.spec.ts
// does on the website. The host serves files with its own ranged reads, so a
// short file has to reach the viewer as a visible error (or an image) rather
// than a stalled load, a failed request or a page error.
//
//   node jetbrains/scripts/truncated-files.mjs
//   SKIP_VIEWER_BUILD=1 FORMAT_FILTER=tif node jetbrains/scripts/truncated-files.mjs
//
// Needs a JDK 21 (javac/java on PATH or JAVA_HOME). No IDE is required.

import { chromium } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(root, '..');
const { GOLDEN_PATH } = createRequire(import.meta.url)(path.join(repo, 'test/format-matrix-common.cjs'));
const bin = name => process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', name) : name;

function run(command, args, options = {}) {
	const result = spawnSync(command, args, { stdio: 'inherit', ...options });
	if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status ?? result.error})`);
}

if (process.env.SKIP_VIEWER_BUILD !== '1') run(process.execPath, ['scripts/build-web.mjs', '--jetbrains'], { cwd: repo });

const scratch = mkdtempSync(path.join(os.tmpdir(), 'jetbrains-truncated-'));
const classes = path.join(scratch, 'classes');
const sources = ['ViewerServer', 'ViewerFormats', 'ViewerSessionState']
	.map(name => path.join(root, 'src/main/java/de/kleinicke/visualizer', `${name}.java`));
run(bin('javac'), ['-encoding', 'UTF-8', '--release', '21', '-d', classes, ...sources]);
const classpath = [classes, path.join(root, 'build/viewer-resources')].join(path.delimiter);

const filter = process.env.FORMAT_FILTER;
const files = Object.keys(JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'))).filter(file => !filter || file.includes(filter));
if (!files.length) throw new Error('no format-matrix cases selected');

async function startHost(file) {
	const host = spawn(bin('java'), ['-cp', classpath, path.join(root, 'scripts/smoke-server.java'), file, 'image'],
		{ stdio: ['pipe', 'pipe', 'ignore'] });
	const url = await new Promise((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error('Java host startup timed out')), 30000);
		host.stdout.once('data', data => { clearTimeout(timeout); resolve(data.toString().trim()); });
		host.once('error', error => { clearTimeout(timeout); reject(error); });
		host.once('exit', code => { clearTimeout(timeout); reject(new Error(`Java host exited: ${code}`)); });
	});
	return { url, stop: () => { host.stdin.end(); host.kill(); } };
}

const browser = await chromium.launch();
const failures = [];
let cases = 0;
try {
	for (const file of files) {
		const bytes = readFileSync(path.join(repo, file));
		for (const fraction of [0.5, 0.05]) {
			cases++;
			const label = `${file} cut to ${fraction * 100}%`;
			// Keep the name: the host and the viewer route by extension.
			const directory = path.join(scratch, `${cases}`);
			mkdirSync(directory);
			const short = path.join(directory, path.basename(file));
			writeFileSync(short, bytes.subarray(0, Math.max(16, Math.floor(bytes.length * fraction))));
			const host = await startHost(short);
			const page = await browser.newPage({ viewport: { width: 856, height: 900 } });
			const problems = [];
			page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
			page.on('crash', () => problems.push('page crashed'));
			page.on('response', response => {
				// A ranged read past the end of a short file may be refused; the
				// viewer then reports the file as damaged.
				if (response.status() >= 400 && response.status() !== 416) problems.push(`${response.status()} ${response.url()}`);
			});
			let state = '';
			try {
				await page.goto(host.url);
				await page.waitForFunction(() => document.body.classList.contains('ready') || document.body.classList.contains('error'),
					null, { timeout: 45000 });
				state = await page.evaluate(() => document.body.classList.contains('ready') ? 'ready'
					: `error: ${document.querySelector('.image-load-error')?.textContent?.trim() ?? ''}`);
				if (state === 'error: ') problems.push('error state without a message');
			} catch (error) {
				problems.push(error instanceof Error ? error.message.split('\n')[0] : String(error));
			} finally {
				await page.close();
				host.stop();
			}
			if (problems.length) {
				failures.push(label);
				console.log(`FAIL ${label}: ${problems.join('; ')}`);
			} else {
				console.log(`PASS ${label}: ${state.slice(0, 120)}`);
			}
		}
	}
} finally {
	await browser.close();
	rmSync(scratch, { recursive: true, force: true });
}
console.log(`${cases - failures.length}/${cases} truncated files settled in the JetBrains host`);
if (failures.length) process.exitCode = 1;
