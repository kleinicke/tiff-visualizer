'use strict';

// Runs inside VS Code for the Web's worker extension host (bundled by
// test/vscode-web-format-matrix.cjs). Opens every file of the website format
// matrix from the mounted repository with the custom editor and compares the
// viewer's decoded data and rendering with the website goldens, through the
// internal tiffVisualizer._automation command. This covers what the desktop
// run cannot: the browser extension bundle, its file system provider reads
// and the web worker host.
const vscode = require('vscode');
const goldens = require('../web/goldens/format-matrix.json');
const { blockMeans, compare } = require('../format-matrix-common.cjs');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

exports.run = async () => {
	const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
	if (!folder) throw new Error('VS Code for the Web opened no workspace folder');
	const automate = (uri, operation, args) => vscode.commands.executeCommand('tiffVisualizer._automation', uri, operation, args);
	const files = Object.keys(goldens);
	const failures = [];
	for (const file of files) {
		const started = Date.now();
		const uri = vscode.Uri.joinPath(folder, ...file.split('/'));
		try {
			await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
			let inspect;
			const deadline = Date.now() + 60_000;
			for (;;) {
				try { inspect = await automate(uri, 'inspect'); break; } catch (error) {
					if (Date.now() > deadline) throw error;
					await sleep(250);
				}
			}
			const region = await automate(uri, 'region', { x: 0, y: 0, width: inspect.width, height: inspect.height });
			let summary = blockMeans((await automate(uri, 'capture')).png);
			for (let attempt = 0; attempt < 5; attempt++) {
				await sleep(100);
				const next = blockMeans((await automate(uri, 'capture')).png);
				if (JSON.stringify(next) === JSON.stringify(summary)) break;
				summary = next;
			}
			const problems = compare(goldens[file], inspect, region.rows, summary);
			if (problems.length) throw new Error(problems.join('; '));
			console.log(`PASS ${file} (${Date.now() - started} ms)`);
		} catch (error) {
			failures.push(file);
			console.log(`FAIL ${file}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		}
	}
	console.log(`${files.length - failures.length}/${files.length} formats passed in VS Code for the Web`);
	if (failures.length) throw new Error(`Formats failed in VS Code for the Web: ${failures.join(', ')}`);
};
