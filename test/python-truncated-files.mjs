// Every format-matrix file cut to 50% and 5%, opened through the Python
// package as test/web/truncated-files.spec.ts does on the website: the
// session's inspect call has to answer with the image or with the viewer's
// load error, promptly (it once waited 15 s and then reported a generic
// timeout), and the page must not throw. The damaged headers of
// test/web/damaged-headers.spec.ts follow and must answer with an error.
//
//   npm run build:python-viewer && npm run test:python:truncated
//   IMAGE_VIEWER_PYTHON=/path/to/python FORMAT_FILTER=dcm npm run test:python:truncated
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const requireTest = createRequire(import.meta.url);
const { GOLDEN_PATH } = requireTest('./format-matrix-common.cjs');
const { damagedHeaderFiles } = requireTest('./damaged-header-files.cjs');
const filter = process.env.FORMAT_FILTER;
const files = Object.keys(JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'))).filter(file => !filter || file.includes(filter));
const cases = [];
for (const file of files) {
	const bytes = readFileSync(path.join(root, file));
	for (const fraction of [0.5, 0.05]) {
		cases.push({ label: `${file} cut to ${fraction * 100}%`, name: path.basename(file),
			bytes: bytes.subarray(0, Math.max(16, Math.floor(bytes.length * fraction))) });
	}
}
for (const [name, bytes] of Object.entries(damagedHeaderFiles())) {
	if (!filter || name.includes(filter)) cases.push({ label: `damaged header ${name}`, name, bytes, mustFail: true });
}
if (!cases.length) throw new Error('no cases selected');

const python = spawn(process.env.IMAGE_VIEWER_PYTHON || 'python3', [path.join(root, 'packages/python/tests/browser_host.py')], { stdio: ['pipe', 'pipe', 'pipe'] });
let stderr = '';
python.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
let waiting;
createInterface({ input: python.stdout }).on('line', line => {
	const value = JSON.parse(line);
	if (waiting) { const resolve = waiting; waiting = undefined; resolve(value); }
});
function call(operation, args = {}) {
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error(`Python ${operation} timed out: ${stderr}`)), 40000);
		waiting = value => { clearTimeout(timeout); resolve(value); };
		python.stdin.write(JSON.stringify({ operation, args }) + '\n');
	});
}

const scratch = mkdtempSync(path.join(os.tmpdir(), 'python-truncated-'));
const browser = await chromium.launch();
const failures = [];
try {
	for (const [index, { label, name, bytes, mustFail }] of cases.entries()) {
		{
			// Keep the name: the session routes by extension.
			const directory = path.join(scratch, `${index}`);
			mkdirSync(directory);
			const short = path.join(directory, name);
			writeFileSync(short, bytes);
			const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
			const problems = [];
			page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
			page.on('crash', () => problems.push('page crashed'));
			let outcome = '';
			try {
				const opened = await call('open_path', { path: short });
				if (opened.error) {
					outcome = `refused: ${opened.error}`;
				} else {
					await page.goto(opened.result.url);
					const asked = Date.now();
					const inspect = await call('inspect');
					// The viewer's own error must reach Python, not a timeout.
					if (inspect.error && Date.now() - asked > 10000) problems.push(`error took ${Date.now() - asked} ms: ${inspect.error}`);
					outcome = inspect.error ? `error: ${inspect.error}` : `image ${inspect.result.width}x${inspect.result.height}`;
					if (inspect.error !== undefined && !inspect.error.trim()) problems.push('error without a message');
					if (mustFail && !inspect.error) problems.push('a damaged header opened as an image');
				}
			} catch (error) {
				problems.push(error instanceof Error ? error.message.split('\n')[0] : String(error));
			} finally {
				await page.close();
			}
			if (problems.length) { failures.push(label); console.log(`FAIL ${label}: ${problems.join('; ')}`); }
			else console.log(`PASS ${label}: ${outcome.slice(0, 140)}`);
		}
	}
} finally {
	await browser.close();
	python.stdin.end();
	python.kill();
	rmSync(scratch, { recursive: true, force: true });
}
console.log(`${cases.length - failures.length}/${cases.length} truncated and damaged files settled through the Python package`);
if (failures.length) process.exitCode = 1;
