// Set Gamma and Set Brightness belong to gamma mode. Outside it they offer to
// switch, change nothing when declined, and never store a value without effect.
const assert = require('assert');
const { build } = require('esbuild');

const commands = new Map();
let picks, inputs, asked;
const item = { show() {}, hide() {}, dispose() {} };
const vscode = {
	commands: { registerCommand: (id, run) => { commands.set(id, run); return item; }, executeCommand: async () => {} },
	Disposable: { from: () => item },
	window: {
		showQuickPick: async items => { asked.push('offer'); return items[picks.shift()]; },
		showInputBox: async () => { asked.push('value'); return inputs.shift(); },
	},
};
// Everything else of the VS Code API is only named while the module loads.
const api = new Proxy(vscode, { get: (target, name) => target[name] ?? class {} });
// src/extension.ts creates the log channel when VS Code activates it.
const log = { name: 'log', setup: build => build.onLoad({ filter: /src[\\/]extension\.ts$/ }, () => ({
	contents: 'export const getOutputChannel = () => ({ appendLine() {} });', loader: 'ts' })) };
const loaded = { exports: {} };

async function run(command, gammaMode, answers) {
	({ picks = [], inputs = [] } = answers);
	asked = [];
	const state = { gammaMode, gamma: [2.2, 2.2], brightness: 0 };
	const manager = {
		activePreview: { updateStatusBar() {} },
		getNormalizationConfig: () => ({ gammaMode: state.gammaMode }),
		getGammaConfig: () => ({ in: state.gamma[0], out: state.gamma[1] }),
		getBrightnessConfig: () => ({ offset: state.brightness }),
		setGammaMode: on => { state.gammaMode = on; },
		setTempGamma: (from, to) => { state.gamma = [from, to]; },
		setTempBrightness: stops => { state.brightness = stops; },
	};
	commands.clear();
	loaded.exports.registerImagePreviewCommands({ subscriptions: [] }, manager, ...Array(8).fill({}));
	await commands.get(`tiffVisualizer.${command}`)();
	return state;
}

(async () => {
	const bundle = await build({ entryPoints: ['src/imagePreview/commands.ts'], bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], write: false, logLevel: 'error', plugins: [log] });
	new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(loaded, loaded.exports, name => name === 'vscode' ? api : require(name));
	const unchanged = { gammaMode: false, gamma: [2.2, 2.2], brightness: 0 };
	for (const command of ['setGamma', 'setBrightness']) {
		for (const pick of [1, -1]) { // Cancel, then Escape
			assert.deepStrictEqual(await run(command, false, { picks: [pick], inputs: ['1', '1'] }), unchanged);
			assert.deepStrictEqual(asked, ['offer'], `${command} asks for no value after a declined offer`);
		}
	}
	assert.deepStrictEqual(await run('setGamma', false, { picks: [0], inputs: ['1', '2.2'] }), { gammaMode: true, gamma: [1, 2.2], brightness: 0 });
	assert.deepStrictEqual(await run('setBrightness', false, { picks: [0], inputs: ['1.5'] }), { gammaMode: true, gamma: [2.2, 2.2], brightness: 1.5 });
	assert.deepStrictEqual(await run('setBrightness', true, { inputs: ['-1'] }), { gammaMode: true, gamma: [2.2, 2.2], brightness: -1 });
	assert.deepStrictEqual(asked, ['value'], 'gamma mode asks for the value at once');
	console.log('Set Gamma and Set Brightness outside gamma mode passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
