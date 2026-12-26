'use strict';

// HEIC in the real VS Code editor, with the decoders this computer has. The
// website specs replace the decoder; this check does not, so it only means
// something where one exists (any Mac). It opens the small fixtures, then lets
// macOS write phone-sized photos and opens those, and runs the system
// converter that stands in when the browser engine cannot decode.
//
//   npm run compile:quick && node test/vscode-heic.cjs
//   HEIC_VSCODE_EXECUTABLE=<path> uses an installed VS Code instead of a downloaded one.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const root = path.join(__dirname, '..');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const RED = [230, 30, 30], GREEN = [30, 200, 40], BLUE = [30, 60, 230], YELLOW = [240, 220, 40];

exports.run = async () => {
	const vscode = require('vscode');
	const temp = process.env.HEIC_TEMP;
	const mac = process.platform === 'darwin';
	const sample = name => path.join(root, 'test-samples', name);
	const cases = [
		[sample('heic_single.heic'), [300, 200], [RED, GREEN, BLUE, YELLOW], 4],
		[sample('heic_alpha.heic'), [300, 200], [RED, GREEN, BLUE, YELLOW], 4, 90],
		[sample('heic_grid.heic'), [300, 200], [RED, GREEN, BLUE, YELLOW], 4],
		[sample('heic_grid_rotated.heic'), [200, 300], [GREEN, YELLOW, RED, BLUE], 4],
		[sample('heic_grid_rotated_mirrored.heic'), [200, 300], [YELLOW, GREEN, BLUE, RED], 4],
	];
	if (mac) {
		const sips = (...args) => execFileSync('/usr/bin/sips', args, { stdio: 'pipe' });
		const big = path.join(temp, 'big.png'), p3 = path.join(temp, 'p3.png');
		sips('-z', '3024', '4032', sample('heic_reference.png'), '--out', big);
		sips('--matchTo', '/System/Library/ColorSync/Profiles/Display P3.icc', big, '--out', p3);
		for (const [name, source] of [['apple_12mp.heic', big], ['apple_12mp_display_p3.heic', p3]]) {
			const file = path.join(temp, name);
			sips('-s', 'format', 'heic', source, '--out', file);
			cases.push([file, [4032, 3024], [RED, GREEN, BLUE, YELLOW], 6]);
		}
	}
	const automate = (uri, operation, args) => vscode.commands.executeCommand('tiffVisualizer._automation', uri, operation, args);
	const failures = [];
	for (const [file, [width, height], corners, tolerance, alpha] of cases) {
		const uri = vscode.Uri.file(file);
		const started = Date.now();
		try {
			await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor', { preview: false });
			let inspect;
			for (const deadline = Date.now() + 60_000; ;) {
				try { inspect = await automate(uri, 'inspect'); break; } catch (error) {
					if (Date.now() > deadline || /HEVC|HEIC/.test(error.message)) throw error;
					await sleep(50);
				}
			}
			const elapsed = Date.now() - started;
			assert.deepEqual([inspect.width, inspect.height], [width, height]);
			const actual = [];
			for (const [x, y] of [[4, 4], [width - 5, 4], [4, height - 5], [width - 5, height - 5]]) {
				actual.push((await automate(uri, 'pixel', { x, y })).values);
			}
			const wanted = alpha === undefined ? corners : corners.map(corner => [...corner, alpha]);
			const off = Math.max(...wanted.flatMap((corner, i) => corner.map((value, c) => Math.abs(actual[i][c] - value))));
			console.log(`${off <= tolerance ? 'PASS' : 'FAIL'} ${path.basename(file)} ${width}x${height} in ${elapsed} ms with ${inspect.decodedWith}, corners off by at most ${off}: ${JSON.stringify(actual)}`);
			if (!(off <= tolerance)) failures.push(path.basename(file));
		} catch (error) {
			failures.push(path.basename(file));
			console.log(`FAIL ${path.basename(file)}: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		}
	}

	const { decodeWithSystem, hasSystemImageDecoder } = require('./lib/load-source.cjs').loadSource('src/imagePreview/system-image-decoder.ts');
	assert.equal(hasSystemImageDecoder(), mac);
	if (mac) {
		for (const [file, [width, height]] of cases) {
			const started = Date.now();
			try {
				const png = Buffer.from(await decodeWithSystem(fs.readFileSync(file)));
				const size = [png.readUInt32BE(16), png.readUInt32BE(20)];
				const turned = png.includes('eXIf');
				console.log(`INFO system converter ${path.basename(file)}: ${size.join('x')} in ${Date.now() - started} ms${turned ? ', with an eXIf chunk' : ''}`);
				assert.equal(size[0] * size[1], width * height);
				fs.writeFileSync(path.join(temp, `${path.basename(file)}.png`), png);
			} catch (error) {
				failures.push(`system converter ${path.basename(file)}`);
				console.log(`FAIL system converter ${path.basename(file)}: ${error.message}`);
			}
		}
		await assert.rejects(decodeWithSystem(new Uint8Array([1, 2, 3])));
	}
	if (failures.length) throw new Error(`Failed: ${failures.join(', ')}`);
};

if (require.main === module) {
	(async () => {
		const { runTests } = require('@vscode/test-electron');
		const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'heic-'));
		for (const key of Object.keys(process.env)) if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('VSCODE_')) delete process.env[key];
		try {
			await runTests({
				...(process.env.HEIC_VSCODE_EXECUTABLE ? { vscodeExecutablePath: process.env.HEIC_VSCODE_EXECUTABLE } : {}),
				extensionDevelopmentPath: root, extensionTestsPath: __filename,
				extensionTestsEnv: { HEIC_TEMP: temp },
				launchArgs: [root, `--user-data-dir=${path.join(temp, 'profile')}`, '--disable-workspace-trust', '--skip-welcome', '--disable-extensions'],
			});
		} finally {
			if (process.env.KEEP_HEIC_TEMP) console.log(`Kept ${temp}`);
			else fs.rmSync(temp, { recursive: true, force: true });
		}
	})().catch(error => { console.error(error); process.exitCode = 1; });
}
