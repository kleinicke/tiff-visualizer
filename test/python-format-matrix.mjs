// The website format matrix through the Python package: for each file, a
// local Python session serves it with the packaged viewer, Chromium renders
// it as a notebook or browser tab would, and the Python API's inspect,
// measure_region and capture results are compared with the website goldens.
//
//   npm run build:python-viewer && npm run test:python:formats
//   IMAGE_VIEWER_PYTHON=/path/to/python FORMAT_FILTER=dcm npm run test:python:formats
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { GOLDEN_PATH, blockMeans, compare } = createRequire(import.meta.url)('./format-matrix-common.cjs');
const goldens = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'));
const filter = process.env.FORMAT_FILTER;
// A session serves the paths it was given; a LAS X project needs its other files too.
const files = Object.keys(goldens).filter(file => (!filter || file.includes(filter)) && !file.endsWith('.xlef'));

const python = spawn(process.env.IMAGE_VIEWER_PYTHON || 'python3', [path.join(root, 'packages/python/tests/browser_host.py')], { stdio: ['pipe', 'pipe', 'pipe'] });
let stderr = '';
python.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
const replies = [];
let waiting;
createInterface({ input: python.stdout }).on('line', line => {
	const value = JSON.parse(line);
	if (waiting) { const resolve = waiting; waiting = undefined; resolve(value); } else replies.push(value);
});
function call(operation, args = {}) {
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error(`Python ${operation} timed out: ${stderr}`)), 40000);
		waiting = value => { clearTimeout(timeout); if (value.error) reject(new Error(value.error)); else resolve(value.result); };
		python.stdin.write(JSON.stringify({ operation, args }) + '\n');
	});
}

const browser = await chromium.launch();
const failures = [];
try {
	for (const file of files) {
		const started = Date.now();
		const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
		const problems = [];
		page.on('pageerror', error => problems.push(`pageerror: ${error.message}`));
		try {
			const status = await call('open_path', { path: path.join(root, file) });
			await page.goto(status.url);
			const inspect = await call('inspect');
			const region = await call('measure_region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
			let summary = blockMeans((await call('capture')).png);
			for (let attempt = 0; attempt < 5; attempt++) {
				await page.waitForTimeout(100);
				const next = blockMeans((await call('capture')).png);
				if (JSON.stringify(next) === JSON.stringify(summary)) break;
				summary = next;
			}
			problems.push(...compare(goldens[file], inspect, region.rows, summary));
		} catch (error) {
			problems.push(error instanceof Error ? error.message.split('\n')[0] : String(error));
		} finally {
			await page.close();
		}
		if (problems.length) { failures.push(file); console.log(`FAIL ${file}: ${problems.join('; ')}`); }
		else console.log(`PASS ${file} (${Date.now() - started} ms)`);
	}
} finally {
	await browser.close();
	python.stdin.end();
	python.kill();
}
console.log(`${files.length - failures.length}/${files.length} formats passed through the Python package`);
if (failures.length) process.exitCode = 1;
