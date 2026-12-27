/**
 * The exact histogram of a large float image is scanned in slices that yield
 * between them (`updateInSlices`). The slices continue one running scan, so
 * bins, nanCount, bin stats, original stats and value range must equal the
 * single full scan exactly, for every layout, setting and slice size; and a
 * request that goes stale between slices must leave the shown result alone.
 *
 * Runs against out/media/modules (npm run compile:quick).
 *
 * Run with: node test/histogram-slices-test.js
 */

const assert = require('assert');
const path = require('path');
const url = require('url');
const { registerHooks } = require('module');

registerHooks({
	resolve(spec, ctx, next) {
		if (spec.endsWith('.svelte') || spec.endsWith('ui/mount.js')) { return { url: 'stub:' + spec, shortCircuit: true }; }
		return next(spec, ctx);
	},
	load(u, ctx, next) {
		if (u.startsWith('stub:')) {
			return { format: 'module', source: 'export default {}; export const mountView = () => ({});', shortCircuit: true };
		}
		return next(u, ctx);
	},
});

let seed = 99;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

function makeFloat(Ctor, n) {
	const a = new Ctor(n);
	for (let i = 0; i < n; i++) {
		const r = rnd();
		// Fractions whose sums round differently if the order changed, plus
		// non-finite values and the no-data value.
		a[i] = r < 0.01 ? NaN : r < 0.015 ? Infinity : r < 0.02 ? -Infinity : r < 0.03 ? -9999 : (rnd() - 0.3) * 1000.123;
	}
	return a;
}

(async () => {
	const mod = await import(url.pathToFileURL(path.join(__dirname, '..', 'out', 'media', 'modules', 'histogram-overlay.js')).href);
	const overlay = Object.create(mod.HistogramOverlay.prototype);
	overlay.settingsManager = { settings: {} };
	overlay.range = { handles: null };
	overlay.isVisible = false;
	overlay.originalStats = null;
	overlay.valueRange = null;
	const log = console.log;
	console.log = () => {};
	const snapshot = () => ({ hist: overlay.histogramData, originalStats: overlay.originalStats, valueRange: { ...overlay.valueRange } });

	const PIXELS = 10007;
	const layouts = [];
	for (const Ctor of [Float32Array, Float64Array]) {
		for (const channels of [1, 2, 3, 4]) {
			layouts.push([`${Ctor.name} interleaved c${channels}`, () => ({ rawData: makeFloat(Ctor, PIXELS * channels + (channels > 1 ? 1 : 0)), channels })]);
			layouts.push([`${Ctor.name} planar p${channels}`, () => ({ planarData: Array.from({ length: channels }, () => makeFloat(Ctor, PIXELS)), channels })]);
		}
	}
	const settingsList = [
		['linear', { normalization: {} }],
		['range', { normalization: { min: -100.5, max: 400.25 } }],
		['gamma', { normalization: { gammaMode: true, min: -10, max: 600 }, gamma: { in: 2.2, out: 1 }, brightness: { offset: 0.3 } }],
		['auto', { normalization: { autoNormalize: true } }],
	];

	let cases = 0;
	for (const [name, make] of layouts) {
		const base = { ...make(), isFloat: true, typeMax: 1, stats: { min: -300, max: 700 } };
		for (const nodataValue of [undefined, -9999]) {
			for (const [sname, settings] of settingsList) {
				const options = { ...base, settings, nodataValue };
				overlay.update(null, options);
				const reference = snapshot();
				for (const slice of [1, 997, 4096, PIXELS - 1]) {
					overlay.histogramData = null;
					assert.strictEqual(await overlay.updateInSlices(options, () => true, slice), true);
					assert.deepStrictEqual(snapshot(), reference, `${name} ${sname} nodata=${nodataValue} slice=${slice}`);
					cases++;
				}
			}
		}
	}

	// A request that goes stale mid-scan stops and leaves the shown histogram
	// and stats exactly as they were.
	const options = { rawData: makeFloat(Float32Array, 50000), channels: 1, isFloat: true, typeMax: 1, settings: { normalization: {} } };
	overlay.update(null, { ...options, sampleStep: 7 });
	const shown = snapshot();
	let calls = 0;
	assert.strictEqual(await overlay.updateInSlices(options, () => ++calls < 3, 4000), false);
	assert.deepStrictEqual(snapshot(), shown, 'a stale sliced scan leaves the shown histogram untouched');

	// Integer data served by count tables is computed in one call.
	const ints = { rawData: new Uint16Array(50000).map((_, i) => i % 4096), channels: 1, typeMax: 4095, settings: { normalization: {} } };
	assert.strictEqual(await overlay.updateInSlices(ints, () => { throw new Error('must not slice'); }, 1000), true);
	assert.ok(overlay.hasExactCounts(ints), 'the one-call path builds the count table');

	console.log = log;
	console.log(`histogram-slices: ${cases} sliced scans identical to the full scan`);
})().catch((error) => { console.error(error); process.exit(1); });
