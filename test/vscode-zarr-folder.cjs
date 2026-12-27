'use strict';

// Zarr folders in the real VS Code editor: the command, the metadata the
// extension collects, and the chunks the webview reads.
//
//   npm run compile:quick && node test/vscode-zarr-folder.cjs
//   VSCODE_EXECUTABLE=<path> uses an installed VS Code instead of a downloaded one.
//
// Linux needs a display: `xvfb-run -a node test/vscode-zarr-folder.cjs`.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.run = async () => {
	const vscode = require('vscode');
	// Outside the workspace, as a folder picked in the dialog often is.
	const data = process.env.ZARR_DATA;
	const pixel = async (uri, x, y) => {
		for (const deadline = Date.now() + 65_000; ;) {
			try {
				await sleep(1500); // A request sent before the page listens is lost.
				return (await vscode.commands.executeCommand('tiffVisualizer._automation', uri, 'pixel', { x, y })).values;
			} catch (error) {
				if (Date.now() > deadline) { throw error; }
			}
		}
	};
	const open = (...names) => vscode.commands.executeCommand('tiffVisualizer.openZarrFolder', vscode.Uri.file(path.join(data, ...names)));

	const cells = vscode.Uri.file(path.join(data, 'cells.ome.zarr'));
	await open('cells.ome.zarr');
	assert.deepEqual(await pixel(cells, 7, 3), [187]);
	assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.label, 'cells.ome.zarr');

	// By one of its metadata files, and with a name that needs escaping.
	const results = vscode.Uri.file(path.join(data, 'my results #1'));
	await open('my results #1', '.zgroup');
	assert.deepEqual(await pixel(results, 8, 5), [5.25]);

	// Without the command, as VS Code restores an editor after a restart.
	await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	await vscode.commands.executeCommand('vscode.openWith', cells, 'tiffVisualizer.previewEditor');
	assert.deepEqual(await pixel(cells, 59, 39), [2399]);
	console.log('PASS Zarr folders: command, metadata file and restored editor');
};

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zarr-folder-'));
		const data = path.join(temp, 'data');
		fs.cpSync(path.join(root, 'test-samples', 'zarr'), data, { recursive: true });
		fs.renameSync(path.join(data, 'results.zarr'), path.join(data, 'my results #1'));
		const workspace = path.join(temp, 'workspace');
		fs.mkdirSync(workspace);
		for (const key of Object.keys(process.env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_') && key !== 'VSCODE_EXECUTABLE') delete process.env[key];
		try {
			await runTests({
				...(process.env.VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.VSCODE_EXECUTABLE } : {}),
				extensionDevelopmentPath: root, extensionTestsPath: __filename,
				extensionTestsEnv: { ZARR_DATA: data },
				launchArgs: [workspace, `--user-data-dir=${path.join(temp, 'profile')}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions',
					...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])],
			});
		} finally {
			fs.rmSync(temp, { recursive: true, force: true });
		}
	})().catch(error => { console.error(error); process.exitCode = 1; });
}
