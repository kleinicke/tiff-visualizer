/**
 * Where the core WebAssembly is loaded, RGBA composites go through Rust's
 * `ExactRgbaComposite` (wasm/tiff-decoder/src/compositor/exact.rs) instead of
 * `compositePrepared` in JavaScript. It must give the same samples, covered
 * count and statistics bit for bit (Object.is: signed zeros count; NaNs only
 * need to be NaN), and stacks it does not cover must fall back unchanged.
 *
 * Random stacks mix 8-bit and float layers, offsets partly outside the canvas,
 * opacities, alpha 0..255, every document blend mode, clipped and unclipped
 * per-channel and hue-saturation adjustments (colorize, master, configured and
 * default bands) and NaN/Infinity float samples, plus ineligible layers
 * (masks, arithmetic modes, 3-channel data, direct adjustments).
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');

function random(seed) {
	let state = seed >>> 0 || 1;
	return () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 4294967296; };
}

let DOCUMENT_MODES;
/** GIMP's combinations: those of 2.8, those of 2.10, and some that a layer chooses itself. */
const COMPOSITING = [
	{ keepsAlpha: true, legacyAlpha: true }, { linearMix: true, unclamped: true }, { linearMix: true, keepsAlpha: true, unclamped: true },
	{ linearMix: true, linearBlend: true, keepsAlpha: true, unclamped: true }, { linearBlend: true, unclamped: true }, { linearMix: true }, { keepsAlpha: true },
];
const ADJUSTMENTS = [
	{ type: 'levels', rgb: { shadowInput: 10, highlightInput: 240, midtoneInput: 1.3, shadowOutput: 0, highlightOutput: 255 } },
	{ type: 'levels', rgb: { shadowInput: 0, highlightInput: 62.00000010430813 }, red: { shadowInput: 5, highlightInput: 250 } },
	{ type: 'curves', rgb: [{ input: 0, output: 0 }, { input: 59, output: 63 }, { input: 179, output: 196 }, { input: 255, output: 255 }] },
	{ type: 'hue/saturation', master: { hue: 25, saturation: 20, lightness: -10 } },
	{ type: 'hue/saturation', master: { a: 256, b: -131, c: 100, d: -50, hue: 0, saturation: 0, lightness: 0 }, colorizeEnabled: true, colorize: { hue: -131, saturation: 100, lightness: -50 } },
	{ type: 'hue/saturation', colorizeEnabled: true, colorize: { hue: 103, saturation: 60, lightness: 30 } },
	{ type: 'hue/saturation', master: { hue: -40, saturation: -30, lightness: 15 }, reds: { a: 315, b: 345, c: 15, d: 45, hue: 30, saturation: 40, lightness: -20 }, greens: { hue: -60, saturation: 10, lightness: 5 }, blues: { a: 195, b: 225, c: 255, d: 285, hue: 10, saturation: -50, lightness: 0 } },
	{ type: 'hue/saturation', master: { hue: 0, saturation: 0, lightness: 0 }, reds: { hue: 0, saturation: 30, lightness: 40 }, yellows: { hue: 5, saturation: 60, lightness: -70 }, cyans: { hue: 0, saturation: 0, lightness: -100 } },
	{ type: 'brightness/contrast', brightness: 20, contrast: 15 },
	{ type: 'exposure', exposure: 0.7, offset: -0.02, gamma: 1.2 },
	{ type: 'invert' },
];
// Paths the Rust compositor does not take: they must still composite in JavaScript.
const DIRECT_ADJUSTMENT = { type: 'black & white', reds: 20, blues: 90 };

/** A random stack; called twice per seed so the two runs share no cached surfaces. */
function buildStack(seed, eligibleOnly) {
	const rand = random(seed * 7919);
	const pick = list => list[Math.floor(rand() * list.length)];
	const width = 9 + Math.floor(rand() * 40), height = 7 + Math.floor(rand() * 40);
	const floatStack = rand() < 0.3, deepStack = !floatStack && rand() < 0.3, typeMax = floatStack ? pick([1, 255]) : deepStack ? 65535 : 255;
	/** Of its own size and place, now and then with more channels or inverted. */
	const mask = () => {
		if (rand() >= 0.3) { return undefined; }
		const w = 1 + Math.floor(rand() * width * 1.2), h = 1 + Math.floor(rand() * height * 1.2), channels = rand() < 0.2 ? 4 : 1;
		const place = rand() < 0.3 ? {} : { offsetX: Math.floor(rand() * 9) - 4, offsetY: Math.floor(rand() * 9) - 4 };
		return { data: Uint8Array.from({ length: w * h * channels }, () => pick([0, 255, Math.floor(rand() * 256)])), width: w, height: h, channels, typeMax: pick([255, 200, undefined]), invert: rand() < 0.3, ...place };
	};
	const layers = [];
	const count = 1 + Math.floor(rand() * 9);
	for (let i = 0; i < count; i++) {
		const base = {
			rasterMask: mask(),
			id: `l${i}`, visible: rand() > 0.08, opacity: rand() < 0.3 ? rand() : 1, clipped: i > 0 && rand() < 0.35,
			isFloat: floatStack, typeMax,
		};
		if (i > 0 && rand() < 0.4) {
			const adjustment = !eligibleOnly && rand() < 0.1 ? DIRECT_ADJUSTMENT : pick(ADJUSTMENTS);
			layers.push({ ...base, kind: 'adjustment', width, height, channels: 4, adjustment, blendMode: 'normal' });
			continue;
		}
		const full = rand() < 0.5;
		const mode = rand() < 0.5 ? pick(DOCUMENT_MODES) : 'normal';
		const w = full ? width : 1 + Math.floor(rand() * width * 1.2), h = full ? height : 1 + Math.floor(rand() * height * 1.2);
		const channels = !eligibleOnly && rand() < 0.08 ? 3 : 4;
		const data = new (floatStack ? Float32Array : deepStack ? Uint16Array : Uint8Array)(w * h * channels);
		for (let p = 0; p < data.length; p++) {
			const alpha = channels === 4 && p % 4 === 3;
			data[p] = floatStack
				? (rand() < 0.02 ? pick([NaN, Infinity, -Infinity, -0]) : alpha ? pick([0, typeMax, rand() * typeMax]) : rand() * typeMax * 1.1 - typeMax * 0.05)
				: alpha ? pick([0, typeMax, Math.floor(rand() * (typeMax + 1))]) : Math.floor(rand() * (typeMax + 1));
		}
		const layer = {
			...base, kind: 'raster', width: w, height: h, channels, data, blendMode: mode,
			offsetX: full ? 0 : Math.floor(rand() * width) - Math.floor(width / 3), offsetY: full ? 0 : Math.floor(rand() * height) - Math.floor(height / 3),
		};
		if (rand() < 0.3) { layer.compositing = pick(COMPOSITING); }
		if (!eligibleOnly && rand() < 0.08) { layer.blendMode = 'add'; }
		if (!eligibleOnly && rand() < 0.08) {
			layer.rasterMask = { data: Float32Array.from({ length: w * h }, () => rand()), width: w, height: h, channels: 1, typeMax: 1 };
		}
		layers.push(layer);
	}
	return { layers, width, height };
}

function sameSamples(actual, expected, label) {
	assert.equal(actual.length, expected.length, `${label}: sample count`);
	for (let index = 0; index < expected.length; index++) {
		const a = actual[index], e = expected[index];
		if (Object.is(a, e) || (Number.isNaN(a) && Number.isNaN(e))) { continue; }
		assert.fail(`${label}: sample ${index} is ${a}, JavaScript ${e}`);
	}
}

async function main() {
	const wasm = await import('../media/wasm/tiff-wasm.js');
	await wasm.default({ module_or_path: fs.readFileSync('media/wasm/tiff-wasm.wasm') });
	const { composite, setExactRgbaCompositor, DOCUMENT_MODE_NUMBERS } = await import('../out/media/modules/layer-compositor.js');
	DOCUMENT_MODES = [...DOCUMENT_MODE_NUMBERS.keys()];
	let used = 0;
	class Counting extends wasm.ExactRgbaComposite {
		constructor(...args) { super(...args); used++; }
	}

	let stacks = 0, accelerated = 0;
	for (const eligibleOnly of [true, false]) {
		for (let seed = 1; seed <= 400; seed++) {
			const label = `${eligibleOnly ? 'eligible' : 'mixed'} seed ${seed}`;
			setExactRgbaCompositor(null);
			const { layers, width, height } = buildStack(seed, eligibleOnly);
			const expected = composite(layers, width, height);
			setExactRgbaCompositor(Counting);
			const before = used;
			const again = buildStack(seed, eligibleOnly);
			const actual = composite(again.layers, width, height);
			setExactRgbaCompositor(null);
			if (used > before) { accelerated++; }
			assert.equal(actual.channels, expected.channels, `${label}: channels`);
			assert.equal(actual.isFloat, expected.isFloat, `${label}: isFloat`);
			assert.equal(actual.typeMax, expected.typeMax, `${label}: typeMax`);
			assert.equal(actual.coveredCount, expected.coveredCount, `${label}: covered count`);
			assert.ok(Object.is(actual.stats.min, expected.stats.min) && Object.is(actual.stats.max, expected.stats.max),
				`${label}: stats ${actual.stats.min}..${actual.stats.max}, JavaScript ${expected.stats.min}..${expected.stats.max}`);
			sameSamples(actual.data, expected.data, label);
			stacks++;
		}
	}
	// Most eligible stacks must really have run in Rust, or this proves nothing.
	assert.ok(accelerated > stacks / 3, `only ${accelerated} of ${stacks} stacks used the WebAssembly compositor`);
	console.log(`Exact RGBA compositor: ${stacks} random stacks identical to JavaScript, ${accelerated} composited in WebAssembly`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
