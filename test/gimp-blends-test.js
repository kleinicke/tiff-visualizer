/**
 * Every GIMP layer mode and composite setting gives what GIMP 2.10 gives
 * (test/goldens/gimp-blends.json, made by scripts/differential/make_gimp_blends.py)
 * after a trip through an exported XCF, in the TypeScript compositor and in the
 * exact Rust one. The GPU compositors have the same test in Playwright.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');

const bytesOf = text => new Uint8Array(Buffer.from(text, 'base64'));

async function main() {
	const wasm = await import('../media/wasm/tiff-wasm.js');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	const { setExactRgbaCompositor } = await import('../out/media/modules/layer-compositor.js');
	const { drawsBlendModeExactly, gimpBlendMode, gimpCompositing, importedBlendMode } = await import('../out/media/modules/document-blend-modes.js');
	const { writeLayerStackAsXcf } = await import('../out/media/modules/xcf-writer.js');
	const { decodeLayeredPreview } = await import('../out/media/modules/layered-preview-decoders.js');
	const golden = JSON.parse(fs.readFileSync('test/goldens/gimp-blends.json', 'utf8'));
	const below = bytesOf(golden.below), above = bytesOf(golden.layer);
	const { width, height } = golden, common = { kind: 'raster', width, height, channels: 4, typeMax: 255, visible: true, opacity: 1, blendMode: 'normal' };

	for (const { mode, opacity, compositeSpace, blendSpace, compositeMode, result } of golden.cases) {
		const label = `mode ${mode}, composite space ${compositeSpace}, blend space ${blendSpace}, composite mode ${compositeMode}`;
		const source = gimpBlendMode(mode), compositing = gimpCompositing(mode);
		if (compositeSpace) { compositing.linearMix = compositeSpace === 1; }
		if (blendSpace) { compositing.linearBlend = blendSpace === 1; }
		if (compositeMode) { compositing.keepsAlpha = compositeMode === 2; }
		assert.ok(drawsBlendModeExactly(source), label);
		const file = writeLayerStackAsXcf([
			{ ...common, id: 'below', name: 'below', data: below },
			{ ...common, id: 'layer', name: 'layer', data: above, opacity: opacity / 100, sourceBlendMode: source, blendMode: importedBlendMode(source), compositing },
		], width, height).data;
		const open = () => decodeLayeredPreview('xcf', file.slice().buffer);
		setExactRgbaCompositor(null);
		const viaTypeScript = open();
		setExactRgbaCompositor(wasm.ExactRgbaComposite);
		const viaRust = open();
		setExactRgbaCompositor(null);
		const layer = viaTypeScript.layerAssets.find(asset => asset.name === 'layer');
		// Normal without linear light is the plain Normal of GIMP 2.8.
		const kept = mode === 28 && !compositing.linearMix && !compositing.keepsAlpha ? undefined : compositing;
		assert.deepStrictEqual([layer.blendMode, layer.compositing, layer.support], [source, kept, 'native'], `${label} is kept by the export`);
		assert.deepStrictEqual(viaRust.data, viaTypeScript.data, `${label}: Rust is not TypeScript`);
		const expected = bytesOf(result), actual = viaTypeScript.data;
		for (let at = 0; at < expected.length; at += 4) {
			assert.ok(Math.abs(actual[at + 3] - expected[at + 3]) <= 1, `${label}: alpha of pixel ${at / 4}`);
			// Rounding decides which hue GIMP takes gray for in these two.
			if ((mode === 24 || mode === 25) && [below, above].some(data => data[at] === data[at + 1] && data[at] === data[at + 2])) { continue; }
			// The color of a nearly transparent pixel has no more digits than its alpha.
			const tolerance = 1 + 255 / Math.max(1, expected[at + 3]) * 0.5;
			for (let channel = 0; expected[at + 3] && channel < 3; channel++) {
				assert.ok(Math.abs(actual[at + channel] - expected[at + channel]) <= tolerance, `${label}: pixel ${at / 4} is ${actual.slice(at, at + 4)}, GIMP's ${expected.slice(at, at + 4)}`);
			}
		}
	}
	console.log(`GIMP blending: ${golden.cases.length} modes and settings agree with GIMP 2.10 in two compositors`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
