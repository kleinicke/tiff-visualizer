/**
 * Every document blend mode gives what psd-tools gives
 * (test/goldens/blend-modes.json, made by scripts/differential/make_blend_modes.py)
 * in the TypeScript compositor, in the Rust one that the layer worker uses and
 * in the exact Rust one. The GPU compositors have the same test in Playwright.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');

function rgba(pixels) {
	const data = new Uint8Array(pixels.length / 3 * 4).fill(255);
	pixels.forEach((value, index) => { data[Math.floor(index / 3) * 4 + index % 3] = value; });
	return data;
}

async function main() {
	const wasm = await import('../media/wasm/tiff-wasm.js');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	const { composite, setExactRgbaCompositor, DOCUMENT_MODE_NUMBERS } = await import('../out/media/modules/layer-compositor.js');
	const golden = JSON.parse(fs.readFileSync('test/goldens/blend-modes.json', 'utf8'));
	assert.deepStrictEqual(Object.keys(golden.modes).sort(), [...DOCUMENT_MODE_NUMBERS.keys()].filter(mode => !mode.startsWith('gimp ')).sort(), 'every mode of Photoshop has a reference');
	const below = rgba(golden.below), layer = rgba(golden.layer), width = below.length / 4;
	const common = { kind: 'raster', width, height: 1, channels: 4, typeMax: 255, visible: true, opacity: 1 };

	const throughWorkerCompositor = number => {
		const compositor = new wasm.RgbaLayerCompositor(width, 1, 255);
		compositor.add_u8(below, width, 1, 0, 0, 1, 0);
		compositor.add_u8(layer, width, 1, 0, 0, 1, number);
		const output = compositor.take_data();
		compositor.free();
		return output;
	};
	for (const [mode, expected] of Object.entries(golden.modes)) {
		const stack = [{ ...common, id: 'below', data: below, blendMode: 'normal' }, { ...common, id: 'layer', data: layer, blendMode: mode }];
		setExactRgbaCompositor(null);
		const viaTypeScript = composite(stack, width, 1).data;
		setExactRgbaCompositor(wasm.ExactRgbaComposite);
		for (const [name, actual] of [['TypeScript', viaTypeScript], ['worker Rust', throughWorkerCompositor(DOCUMENT_MODE_NUMBERS.get(mode))], ['exact Rust', composite(stack, width, 1).data]]) {
			expected.forEach((value, index) => {
				const pixel = Math.floor(index / 3), got = actual[pixel * 4 + index % 3];
				assert.ok(Math.abs(got - value) <= 0.51, `${name}, ${mode}: ${golden.layer.slice(pixel * 3, pixel * 3 + 3)} over ${golden.below.slice(pixel * 3, pixel * 3 + 3)} channel ${index % 3} is ${got}, expected ${value}`);
			});
		}
	}
	console.log(`Blend modes: ${Object.keys(golden.modes).length} modes agree with psd-tools in three compositors`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
