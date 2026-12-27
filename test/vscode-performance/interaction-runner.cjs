'use strict';

/**
 * Interaction and memory scenarios in a real VS Code window, driven by
 * scripts/benchmark-vscode.mjs with SCENARIO=... .
 *
 * Load and settings timings still come from the extension's own `[Perf]`
 * Output-channel lines. What the extension cannot report about itself is
 * observed through the Chrome DevTools protocol of the window (VS Code is
 * started with --remote-debugging-port):
 *
 * - stalls: a `longtask` observer and an animation-frame recorder in the
 *   webview's document report the longest main-thread block and the longest
 *   frame interval while a step runs;
 * - memory: the physical footprint of every VS Code process (macOS
 *   `footprint`, which includes the GPU process's Metal allocations), grouped
 *   by process type, after opening and after closing the editor.
 *
 * Steps per file (comma-separated SCENARIO):
 *   open      first open, [Perf] line (always runs)
 *   settings  manual normalization ranges, colormaps, auto range again
 *   pages     ArrowRight through the pages of a multi-page file / stack
 *   memory    open/close MEMORY_CYCLES times, footprints after each
 * `collection` opens every input as one collection and steps through it with
 * ArrowRight instead of opening the files separately.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const vscode = require('vscode');

// Anchored to the Output channel's own lines, not to text quoted elsewhere.
const PERF_LINE = /(?<=\] |^)\[Perf\] [^\r\n"]*/gm;

function filesUnder(directory, result = []) {
	if (!fs.existsSync(directory)) return result;
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		const file = path.join(directory, entry.name);
		if (entry.isDirectory()) filesUnder(file, result);
		else if (entry.isFile() && entry.name.endsWith('.log')) result.push(file);
	}
	return result;
}

function perfLines(logRoot) {
	const lines = [];
	for (const file of filesUnder(logRoot)) {
		let text;
		try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
		for (const m of text.matchAll(PERF_LINE)) lines.push(m[0]);
	}
	return lines;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// TIFF_PERF_MARKS=<file> appends "<epoch ms> <label>" at open/settle/close, so an
// external footprint sampler can attribute its peaks to one open.
const mark = label => { if (process.env.TIFF_PERF_MARKS) fs.appendFileSync(process.env.TIFF_PERF_MARKS, `${Date.now()} ${label}\n`); };

/** Wait for a new [Perf] line accepted by `accept`; returns it, or '' on timeout. */
async function nextPerfLine(logRoot, before, accept = () => true, timeoutMs = 120000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const fresh = perfLines(logRoot).slice(before).filter(accept);
		if (fresh.length) return fresh.at(-1);
		await sleep(50);
	}
	return '';
}

class Cdp {
	static async connect(url) {
		const socket = new WebSocket(url);
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => { socket.close(); reject(new Error(`CDP connect timed out: ${url}`)); }, 5000);
			socket.onopen = () => { clearTimeout(timer); resolve(); };
			socket.onerror = error => { clearTimeout(timer); reject(error); };
		});
		return new Cdp(socket);
	}
	constructor(socket) {
		this.socket = socket; this.id = 0; this.pending = new Map();
		socket.onmessage = event => {
			const message = JSON.parse(event.data);
			if (message.method === 'Runtime.consoleAPICalled') {
				const text = message.params.args.map(a => a.value ?? a.description ?? '').join(' ');
				if (consoleFilter?.test(text)) consoleLines.push(text.slice(0, 300));
			}
			const request = this.pending.get(message.id);
			if (!request) return;
			this.pending.delete(message.id);
			if (message.error) request.reject(new Error(message.error.message));
			else request.resolve(message.result);
		};
	}
	send(method, params = {}, timeoutMs = 60000) {
		const id = ++this.id;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP ${method} timed out`)); }, timeoutMs);
			this.pending.set(id, { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } });
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}
	async evaluate(expression) {
		const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
		if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
		return result.result.value;
	}
	close() { this.socket.close(); }
}

const port = Number(process.env.TIFF_PERF_CDP_PORT || 0);
// TIFF_PERF_CONSOLE=<regex> keeps the webview's matching console messages.
const consoleFilter = process.env.TIFF_PERF_CONSOLE ? new RegExp(process.env.TIFF_PERF_CONSOLE) : null;
const consoleLines = [];
const endpoint = suffix => fetch(`http://127.0.0.1:${port}${suffix}`).then(r => r.json());

/** The webview target of the editor that was opened after `known` was listed. */
async function webviewTarget(known) {
	const deadline = Date.now() + 30000;
	while (Date.now() < deadline) {
		const fresh = (await endpoint('/json/list')).filter(t =>
			t.url.startsWith('vscode-webview://') && t.url.includes('extensionId=kleinicke.tiff-visualizer') && !known.has(t.id));
		if (fresh.length) return fresh.at(-1);
		await sleep(100);
	}
	throw new Error('No webview target appeared');
}

// Runs in the webview's outer frame; the viewer lives in its same-origin
// `active-frame` child.
const PROBE = `(() => {
	const w = document.getElementById('active-frame')?.contentWindow;
	if (!w) throw new Error('no active frame');
	const p = w.__perfProbe || (w.__perfProbe = { observer: null });
	if (!p.observer) {
		p.observer = new w.PerformanceObserver(list => {
			for (const e of list.getEntries()) { p.longest = Math.max(p.longest, e.duration); p.longTotal += e.duration; p.longCount++; }
		});
		p.observer.observe({ type: 'longtask' });
	}
	return w;
})()`;

const startProbe = cdp => cdp.evaluate(`(() => { const w = ${PROBE}; const p = w.__perfProbe;
	Object.assign(p, { longest: 0, longTotal: 0, longCount: 0, maxGap: 0, frames: 0, run: (p.run || 0) + 1, last: w.performance.now() });
	const run = p.run;
	const tick = () => { if (p.run !== run) return; const now = w.performance.now(); p.maxGap = Math.max(p.maxGap, now - p.last); p.last = now; p.frames++; w.requestAnimationFrame(tick); };
	w.requestAnimationFrame(tick); return true; })()`);

const stopProbe = cdp => cdp.evaluate(`(() => { const w = ${PROBE}; const p = w.__perfProbe; p.run++;
	return { longestTaskMs: +p.longest.toFixed(1), longTaskTotalMs: +p.longTotal.toFixed(1), longTasks: p.longCount, worstFrameMs: +p.maxGap.toFixed(1), frames: p.frames }; })()`);

const pressKey = (cdp, key) => cdp.evaluate(`(() => { const w = ${PROBE};
	w.dispatchEvent(new w.KeyboardEvent('keydown', { key: '${key}', code: '${key}', bubbles: true, cancelable: true }));
	w.dispatchEvent(new w.KeyboardEvent('keyup', { key: '${key}', code: '${key}', bubbles: true, cancelable: true })); return true; })()`);

function parseFootprint(output) {
	const result = new Map();
	for (const m of output.matchAll(/\[(\d+)\]: [^\n]*?Footprint: ([0-9.]+) (KB|MB|GB)/g)) {
		result.set(Number(m[1]), Number(m[2]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[3]]);
	}
	return result;
}

/** Physical footprint (MB) per Chromium process type of this VS Code instance. */
async function footprints(browser) {
	const { processInfo } = await browser.send('SystemInfo.getProcessInfo', {}, 10000);
	const byType = {};
	const pids = processInfo.map(p => p.id).filter(Boolean);
	let output = '';
	try { output = execFileSync('footprint', ['--noCategories', ...pids.map(String)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch (error) { output = String(error.stdout || ''); }
	const sizes = parseFootprint(output);
	for (const p of processInfo) {
		const mb = sizes.get(p.id);
		if (mb === undefined) continue;
		byType[p.type] = +((byType[p.type] || 0) + mb).toFixed(1);
	}
	byType.extensionHostRss = +(process.memoryUsage().rss / 1048576).toFixed(1);
	return byType;
}

async function collectGarbage() {
	for (const target of await endpoint('/json/list')) {
		if (!target.webSocketDebuggerUrl || target.type !== 'page') continue;
		try { const cdp = await Cdp.connect(target.webSocketDebuggerUrl); await cdp.send('HeapProfiler.collectGarbage'); cdp.close(); } catch { /* target went away */ }
	}
}

async function openEditor(file, logRoot) {
	const known = new Set((await endpoint('/json/list')).map(t => t.id));
	const before = perfLines(logRoot).length;
	await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(file), 'tiffVisualizer.previewEditor',
		{ preview: false, viewColumn: vscode.ViewColumn.One });
	const line = await nextPerfLine(logRoot, before, l => !l.includes('Settings re-render') && !l.includes('Skipped no-op'));
	const target = await webviewTarget(known);
	const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
	if (consoleFilter) await cdp.send('Runtime.enable');
	return { line, cdp };
}

async function closeEditor(cdp) {
	cdp?.close();
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	await sleep(Number(process.env.TIFF_PERF_CLOSE_WAIT_MS || 250));
}

/** Run one measured action; the step ends with the [Perf] line it produces. */
async function measuredStep(browser, cdp, logRoot, label, action, accept, timeoutMs = 60000) {
	// TIFF_PERF_PROFILE_DIR=<dir> records a webview CPU profile of every step.
	const profileDir = process.env.TIFF_PERF_PROFILE_DIR;
	if (profileDir) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start'); }
	await startProbe(cdp);
	const before = perfLines(logRoot).length;
	const started = performance.now();
	await action();
	const line = await nextPerfLine(logRoot, before, accept, timeoutMs);
	const wallMs = performance.now() - started;
	// Let deferred post-paint work (histogram, stats) land inside the window.
	await sleep(400);
	const probe = await stopProbe(cdp);
	if (profileDir) {
		const { profile } = await cdp.send('Profiler.stop');
		fs.mkdirSync(profileDir, { recursive: true });
		fs.writeFileSync(path.join(profileDir, `${Date.now()}-${label.replace(/[^\w.+-]+/g, '_')}.cpuprofile`), JSON.stringify(profile));
	}
	const memory = browser ? await footprints(browser) : {};
	// TIFF_PERF_CAPTURE=1 hashes the displayed pixels after the step (<= 16 MP).
	let capture;
	if (process.env.TIFF_PERF_CAPTURE) {
		try {
			const shot = await vscode.commands.executeCommand('tiffVisualizer._automation', undefined, 'capture', {});
			capture = require('crypto').createHash('sha256').update(shot.png).digest('hex').slice(0, 16);
		} catch (error) { capture = `error: ${String(error.message || error).slice(0, 60)}`; }
	}
	return { step: label, line, wallMs: +wallMs.toFixed(0), ...probe, gpuMb: memory.GPU, rendererMb: memory.renderer, capture,
		...(consoleFilter ? { console: consoleLines.splice(0) } : {}) };
}

const SETTINGS_STEPS = [
	['range 0..20', { normalization: { min: 0, max: 20, autoNormalize: false, gammaMode: false } }],
	['range 0..60', { normalization: { min: 0, max: 60, autoNormalize: false, gammaMode: false } }],
	['viridis', { displayColormap: 'viridis' }],
	['turbo', { displayColormap: 'turbo' }],
	['no colormap', { displayColormap: 'none' }],
	['auto range', { normalization: { min: 0, max: 1, autoNormalize: true, gammaMode: false } }],
];

async function run() {
	const inputs = JSON.parse(process.env.TIFF_PERF_FILES || '[]');
	const logRoot = process.env.TIFF_PERF_LOG_ROOT;
	const resultFile = process.env.TIFF_PERF_RESULT;
	const steps = String(process.env.SCENARIO || 'open').split(',');
	if (!inputs.length || !logRoot || !resultFile || !port) throw new Error('Missing TIFF interaction runner environment');
	await vscode.workspace.getConfiguration('tiffVisualizer').update('gpuAcceleration', true, vscode.ConfigurationTarget.Global);
	const browser = await Cdp.connect((await endpoint('/json/version')).webSocketDebuggerUrl);
	const results = [];
	await sleep(1500);
	results.push({ id: '(baseline)', memory: await footprints(browser) });

	if (steps.includes('collection')) {
		const unique = [...new Map(inputs.map(i => [i.id, i])).values()];
		const rounds = Math.max(1, Math.round(inputs.length / unique.length));
		const known = new Set((await endpoint('/json/list')).map(t => t.id));
		const before = perfLines(logRoot).length;
		const uris = unique.map(i => vscode.Uri.file(i.file));
		await vscode.commands.executeCommand('tiffVisualizer.browseAndAddToCollection', uris[0], uris);
		const line = await nextPerfLine(logRoot, before);
		const cdp = await Cdp.connect((await webviewTarget(known)).webSocketDebuggerUrl);
		if (consoleFilter) await cdp.send('Runtime.enable');
		await sleep(500);
		const row = { id: '(collection)', open: line, steps: [] };
		for (let i = 0; i < rounds * unique.length; i++) {
			row.steps.push(await measuredStep(browser, cdp, logRoot, `next -> ${unique[(i + 1) % unique.length].id}`,
				() => pressKey(cdp, 'ArrowRight'), l => !l.includes('Settings re-render') && !l.includes('Skipped no-op')));
		}
		row.memoryOpen = await footprints(browser);
		await closeEditor(cdp);
		await collectGarbage(); await sleep(1500);
		row.memoryClosed = await footprints(browser);
		results.push(row);
	} else for (const input of inputs) {
		const row = { id: input.id, steps: [] };
		mark(`open ${input.id}`);
		const { line, cdp } = await openEditor(input.file, logRoot);
		mark(`loaded ${input.id}`);
		row.open = line;
		await sleep(Number(process.env.TIFF_PERF_SETTLE_MS || 500));
		if (steps.includes('settings')) {
			for (const [label, settings] of SETTINGS_STEPS) {
				row.steps.push(await measuredStep(browser, cdp, logRoot, label,
					() => vscode.commands.executeCommand('tiffVisualizer._automation', undefined, 'display', { settings }),
					l => l.includes('Settings re-render') || l.includes('Skipped no-op')));
			}
		}
		if (steps.includes('pages')) {
			for (let i = 0; i < Number(process.env.PAGE_STEPS || 6); i++) {
				const step = await measuredStep(browser, cdp, logRoot, `page +${i + 1}`, () => pressKey(cdp, 'ArrowRight'),
					l => !l.includes('Settings re-render') && !l.includes('Skipped no-op'), 10000);
				// A single-image file (or the last page) loads nothing.
				if (!step.line) break;
				row.steps.push(step);
			}
		}
		row.memoryOpen = await footprints(browser);
		mark(`settled ${input.id}`);
		row.webviewHeapMb = +((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576).toFixed(1);
		await closeEditor(cdp);
		if (steps.includes('memory')) {
			await collectGarbage(); await sleep(2000);
			row.memoryClosed = await footprints(browser);
			mark(`closed ${input.id}`);
		}
		results.push(row);
	}
	await collectGarbage(); await sleep(2000);
	results.push({ id: '(end)', memory: await footprints(browser) });
	browser.close();
	fs.writeFileSync(resultFile, JSON.stringify({ variant: process.env.TIFF_PERF_VARIANT, results }, null, 2));
}

module.exports = { run };
