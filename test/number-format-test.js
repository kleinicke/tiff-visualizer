// The display range in the VS Code status bar, its tooltip and the website.
// Two decimals turned data between 0.0001 and 0.004 into "[0.00, 0.00]".
const assert = require('assert');
const { buildSync } = require('esbuild');

const item = { show() {}, hide() {}, dispose() {} };
const vscode = { StatusBarAlignment: { Right: 2 }, window: { createStatusBarItem: () => item }, l10n: { t: text => text } };
function load(entry) {
	const bundle = buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], write: false });
	const loaded = { exports: {} };
	new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(loaded, loaded.exports,
		name => name === 'vscode' ? vscode : require(name));
	return loaded.exports;
}

const { formatRange } = load('shared/number-format.ts');
for (const [min, max, text] of [
	[0.0001, 0.004, '[1.000e-4, 0.004]'],
	[0, 255, '[0, 255]'],
	[-0.5, 1.25, '[-0.5, 1.25]'],
	[0, 1234567, '[0, 1234567]'],
	[0, 4294967295, '[0, 4294967295]'],
	[1000.00001, 1000.00002, '[1000.00001, 1000.00002]'],
	[0, 0, '[0, 0]'],
]) {
	assert.strictEqual(formatRange(min, max), text);
}

const { NormalizationStatusBarEntry } = load('src/imagePreview/normalizationStatusBarEntry.ts');
const entry = new NormalizationStatusBarEntry();
entry.updateFormatInfo({ bitsPerSample: 32, sampleFormat: 3 });
entry.updateImageStats(0.0001, 0.004);
entry.updateNormalization(0.0002, 0.003);
entry.show(true, false);
assert.strictEqual(item.text, 'Auto-Norm: [1.000e-4, 0.004]');
assert.match(item.tooltip, /Image Range: \[1\.000e-4, 0\.004\]/);
entry.show(false, false);
assert.strictEqual(item.text, 'Norm: [2.000e-4, 0.003]');
assert.match(item.tooltip, /Normalization: \[2\.000e-4, 0\.003\]/);
console.log('✅ Display ranges keep their digits in the status bar, tooltip and website');
