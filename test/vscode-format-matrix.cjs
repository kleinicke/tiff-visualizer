'use strict';

// Opens every file of the website format matrix in the real VS Code custom
// editor and checks it against the same goldens (test/web/goldens/format-matrix.json):
// decoded dimensions, numeric domain and full-image statistics must match
// exactly, and the rendered image's 8x8 block means within a small tolerance.
// This covers what the website matrix cannot: the extension host's file
// reading, resource URLs, per-format settings and webview message transport.
//
//   npm run compile:quick && npm run test:vscode:formats
//   FORMAT_FILTER=jxl npm run test:vscode:formats   # subset by path substring
//
// Linux CI needs a display: `xvfb-run -a npm run test:vscode:formats`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const root = path.join(__dirname, '..');
const { GOLDEN_PATH, blockMeans, compare } = require('./format-matrix-common.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Hold the first range open after the header probe. A closed tab must
// release both the host's HTTP request and callers waiting on the viewer.
async function checkCloseDuringRead(vscode, automate, file) {
	const { once } = require('node:events');
	const bytes = fs.readFileSync(path.join(root, file));
	let probe = true;
	const server = require('node:http').createServer((request, response) => {
		// Deny the direct webview fetch so the extension host reads the range.
		if (request.headers.origin) { response.writeHead(403).end(); return; }
		if (probe) {
			probe = false;
			const end = Math.min(bytes.length, Number(request.headers.range.split('-')[1]) + 1);
			response.writeHead(206, { 'Content-Range': `bytes 0-${end - 1}/${bytes.length}` }).end(bytes.subarray(0, end));
		} else {
			server.emit('pendingRange', response);
		}
	});
	let timer;
	try {
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		const pending = once(server, 'pendingRange');
		const url = 'http://127.0.0.1:' + server.address().port + '/slow.tif';
		await vscode.commands.executeCommand('tiffVisualizer.openImageFromUrl', url);
		const deadline = new Promise((_, reject) => {
			timer = setTimeout(() => reject(new Error('Closing the TIFF left a pending request')), 10_000);
		});
		const [response] = await Promise.race([pending, deadline]);
		const stopped = once(response, 'close');
		const inspected = assert.rejects(automate(undefined, 'inspect'), /image preview was closed/i);
		const closed = vscode.commands.executeCommand('workbench.action.closeAllEditors');
		await Promise.race([Promise.all([stopped, inspected, closed]), deadline]);
		console.log('PASS closing a remote TIFF stops the range read and inspection');
	} finally {
		clearTimeout(timer);
		server.close();
		server.closeAllConnections?.();
	}
}

/** Matrix files opened again under names that say something else, or nothing; `.gz` names are compressed too. */
const DISGUISED = [
	['test-samples/png_u16_gray.png', 'scan.tif'],
	['test-samples/scientific/synthetic-ct.dcm', '1.2.840.113619.2.55'],
	['test-samples/scientific/synthetic-gradient.fits', 'frame.dat'],
	['test-samples/scientific/synthetic-temperature-nc4.nc', 'temperature.h5'],
	['test-samples/scientific/synthetic-temperature-nc4.nc', 'temperature.dat'],
	['test-samples/house.tif', 'house.tif.gz'],
	['test-samples/exr_zip_rgba_half_id.exr', 'render.exr.gz'],
	['test-samples/npy_f32_gray.npy', 'depth.npy.gz'],
];

// Called inside a real VS Code extension host by @vscode/test-electron.
exports.run = async () => {
	const vscode = require('vscode');
	const goldens = JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8'));
	const filter = process.env.FORMAT_FILTER;
	const files = Object.keys(goldens).filter(file => !filter || file.includes(filter));
	assert.ok(files.length > 0, 'no format-matrix cases selected');
	const automate = (uri, operation, args) => vscode.commands.executeCommand('tiffVisualizer._automation', uri, operation, args);
	const failures = [];
	const disguises = fs.mkdtempSync(path.join(os.tmpdir(), 'tiff-disguised-'));
	const cases = files.map(file => ({ file, label: file, location: path.join(root, file) }));
	for (const [file, name] of DISGUISED) {
		if (!files.includes(file)) { assert.ok(filter, `${file} is not in the format matrix`); continue; }
		const location = path.join(disguises, name);
		if (name.endsWith('.gz')) { fs.writeFileSync(location, gzipSync(fs.readFileSync(path.join(root, file)))); }
		else { fs.copyFileSync(path.join(root, file), location); }
		cases.push({ file, label: `${file} named ${name}`, location });
	}
	// A single-use URL that ignores Range. The first 200 response is the
	// only chance to download the image, and its name has no extension.
	const singleUse = 'test-samples/house.tif';
	if (files.includes(singleUse)) {
		cases.push({ file: singleUse, label: singleUse + ' from single-use URL', location: 'download.tif', fromUrl: true });
	}
	for (const { file, label, location, fromUrl } of cases) {
		const started = Date.now();
		const uri = fromUrl ? undefined : vscode.Uri.file(location);
		try {
			if (fromUrl) {
				let requests = 0;
				const server = require('node:http').createServer((_request, response) => {
					if (++requests > 1) { response.writeHead(410).end(); return; }
					response.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(fs.readFileSync(path.join(root, file)));
				});
				try {
					server.listen(0, '127.0.0.1');
					await require('node:events').once(server, 'listening');
					const url = 'http://127.0.0.1:' + server.address().port + '/download';
					await vscode.commands.executeCommand('tiffVisualizer.openImageFromUrl', url);
					assert.equal(requests, 1, 'a whole-file response must be consumed once');
				} finally { server.close(); }
			} else if (/\.(dpt|nrrd|pt|pth|mat)$/i.test(location)) {
				if (/\.dpt$/i.test(location)) {
					// OPUS exports plain-text tables with the same suffix as Sintel.
					const table = vscode.Uri.file(path.join(disguises, 'spectrum.dpt'));
					const text = '4000.0,0.65\n3999.0,0.62\n';
					fs.writeFileSync(table.fsPath, text);
					await vscode.commands.executeCommand('vscode.open', table);
					const deadline = Date.now() + 5000;
					const tabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
						tab.input?.uri?.toString() === table.toString());
					while ((!vscode.window.activeTextEditor || tabs().length !== 1) && Date.now() < deadline) { await sleep(20); }
					assert.equal(tabs().length, 1, 'a spectrum must not leave a second tab');
					const editor = vscode.window.activeTextEditor;
					assert.equal(editor?.document.uri.toString(), table.toString(), 'a spectrum must open as text');
					assert.equal(editor.document.getText(), text);
					await vscode.commands.executeCommand('vscode.open', uri);
				} else {
					await vscode.commands.executeCommand('tiffVisualizer.openImageFile', uri);
				}
			} else {
				await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
			}
			// The preview registers asynchronously, and the viewer answers once
			// decoding has finished; retry while it is still starting.
			let inspect;
			const deadline = Date.now() + 60_000;
			for (;;) {
				try { inspect = await automate(uri, 'inspect'); break; } catch (error) {
					if (Date.now() > deadline) throw error;
					await sleep(250);
				}
			}
			const region = await automate(uri, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
			// The goldens carry the original name; a disguised file reports its own.
			for (const row of region.rows) { if (String(row.fileName).split(/[\\/]/).pop() === path.basename(location)) { row.fileName = path.basename(file); } }
			// Take captures until two in a row agree, as the website matrix does.
			let summary = blockMeans((await automate(uri, 'capture')).png);
			for (let attempt = 0; attempt < 5; attempt++) {
				await sleep(100);
				const next = blockMeans((await automate(uri, 'capture')).png);
				if (JSON.stringify(next) === JSON.stringify(summary)) break;
				summary = next;
			}
			const problems = compare(goldens[file], inspect, region.rows, summary);
			assert.ok(problems.length === 0, problems.join('; '));
			console.log(`PASS ${label} (${Date.now() - started} ms)`);
		} catch (error) {
			failures.push(label);
			console.log(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		}
	}
	fs.rmSync(disguises, { recursive: true, force: true });
	if (files.includes(singleUse)) { await checkCloseDuringRead(vscode, automate, singleUse); }
	console.log(`${cases.length - failures.length}/${cases.length} formats passed in VS Code`);
	if (failures.length) throw new Error(`Formats failed in VS Code: ${failures.join(', ')}`);
};

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tiff-format-matrix-'));
		// The desktop app's Electron variables must not leak into the test host.
		const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')));
		for (const key of Object.keys(inherited)) delete process.env[key];
		try {
			await runTests({
				...(process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.FORMAT_MATRIX_VSCODE_EXECUTABLE } : {}),
				extensionDevelopmentPath: process.env.FORMAT_MATRIX_EXTENSION_PATH || root,
				extensionTestsPath: __filename,
				extensionTestsEnv: { FORMAT_FILTER: process.env.FORMAT_FILTER || '', FORMAT_RENDER_TOLERANCE: process.env.FORMAT_RENDER_TOLERANCE || '' },
				launchArgs: [root, `--user-data-dir=${path.join(temp, 'profile')}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions'],
			});
		} finally {
			Object.assign(process.env, inherited);
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().catch(error => { console.error(error); process.exitCode = 1; });
}
