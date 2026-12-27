/**
 * Adjustment layers give what Photoshop gives, as far as psd-tools could
 * measure it (test/goldens/psd-adjustments.json, made by
 * scripts/differential/make_psd_adjustments.py), in the TypeScript compositor
 * and in the Rust one that the layer worker uses.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');

/** How far a sample may lie from the reference, in 8-bit steps: rounding, which psd-tools does once more between two tables. */
const TOLERANCE = 1.5;

function rgba(pixels, typeMax) {
	const data = typeMax === 255 ? new Uint8Array(pixels.length / 3 * 4) : new Uint16Array(pixels.length / 3 * 4);
	for (let pixel = 0; pixel < pixels.length / 3; pixel++) { data.set([...pixels.slice(pixel * 3, pixel * 3 + 3), typeMax], pixel * 4); }
	return data;
}

async function main() {
	const wasm = await import('../media/wasm/tiff-wasm.js');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	const { composite, setExactRgbaCompositor } = await import('../out/media/modules/layer-compositor.js');
	const math = await import('../out/media/modules/layer-adjustment-math.js');
	const golden = JSON.parse(fs.readFileSync('test/goldens/psd-adjustments.json', 'utf8'));
	setExactRgbaCompositor(null);

	/** The calls of `rustApplyAdjustment` in layer-compositor-worker.ts. */
	const throughRust = (data, width, typeMax, adjustment) => {
		const compositor = new wasm.RgbaLayerCompositor(width, 1, typeMax);
		if (typeMax === 255) { compositor.begin_isolated_u8(data, width, 1, 0, 0); } else { compositor.begin_isolated_u16(data, width, 1, typeMax, 0, 0); }
		const tables = math.adjustmentTables(adjustment, math.adjustmentTableSize(typeMax), typeMax);
		if (tables) { compositor.isolated_apply_lut(tables, 1); }
		else if (adjustment.type === 'hue/saturation') { compositor.isolated_apply_hue(math.packHueAdjustment(math.prepareHueAdjustment(adjustment)), 1); }
		else { const direct = math.directAdjustment(adjustment, typeMax); compositor.isolated_apply_direct(direct.operation, direct.parameters, 1); }
		compositor.finish_isolated(1, 0);
		const output = compositor.take_data();
		compositor.free();
		return output;
	};

	let compared = 0;
	for (const { typeMax, pixels, cases } of golden.depths) {
		const data = rgba(pixels, typeMax), width = pixels.length / 3;
		for (const { adjustment, pixels: expected } of cases) {
			const label = `${typeMax === 255 ? 8 : 16}-bit ${JSON.stringify(adjustment)}`;
			const viaTypeScript = composite([
				{ id: 'base', kind: 'raster', data, width, height: 1, channels: 4, typeMax, visible: true, opacity: 1, blendMode: 'normal' },
				{ id: 'adjustment', kind: 'adjustment', adjustment, width, height: 1, channels: 4, typeMax, visible: true, opacity: 1, blendMode: 'normal' },
			], width, 1).data;
			const allowed = TOLERANCE * typeMax / 255;
			for (const [name, actual] of [['TypeScript', viaTypeScript], ['Rust', throughRust(data, width, typeMax, adjustment)]]) {
				let worst = 0, at = 0;
				for (let index = 0; index < expected.length; index++) {
					const difference = Math.abs(actual[Math.floor(index / 3) * 4 + index % 3] - expected[index]);
					if (!(difference <= worst)) { worst = difference; at = index; }
				}
				const pixel = Math.floor(at / 3);
				assert.ok(worst <= allowed, `${name}, ${label}: ${pixels.slice(pixel * 3, pixel * 3 + 3)} channel ${at % 3} differs by ${worst} (expected ${expected[at]})`);
				compared++;
			}
		}
	}
	console.log(`Photoshop adjustments: ${compared} comparisons with psd-tools agree`);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
