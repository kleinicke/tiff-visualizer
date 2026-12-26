/**
 * The integer count-table histogram must equal the full-scan reference
 * (`forceScan: true`) bit for bit: bins, luminance, nanCount, bin stats,
 * original stats and value range, for every settings combination.
 *
 * Runs against out/media/modules (npm run compile:quick). The Svelte view and
 * mount helper imported by histogram-overlay are stubbed; only the numeric code
 * is exercised.
 *
 * Run with: node test/histogram-counts-test.js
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

let seed = 12345;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

function makeArray(Ctor, n, max) {
	const a = new Ctor(n);
	for (let i = 0; i < n; i++) {
		// Mix of clustered and spread values, plus extremes.
		const r = rnd();
		a[i] = r < 0.05 ? 0 : r < 0.1 ? max : r < 0.6 ? Math.floor(rnd() * max * 0.2) : Math.floor(rnd() * (max + 1));
	}
	return a;
}

function equalResult(a, b, label) {
	assert.deepStrictEqual(Array.from(a.hist.r), Array.from(b.hist.r), `${label}: r bins`);
	assert.deepStrictEqual(Array.from(a.hist.g), Array.from(b.hist.g), `${label}: g bins`);
	assert.deepStrictEqual(Array.from(a.hist.b), Array.from(b.hist.b), `${label}: b bins`);
	assert.deepStrictEqual(Array.from(a.hist.luminance), Array.from(b.hist.luminance), `${label}: luminance`);
	assert.strictEqual(a.hist.nanCount, b.hist.nanCount, `${label}: nanCount`);
	assert.deepStrictEqual(a.hist.stats, b.hist.stats, `${label}: bin stats`);
	assert.deepStrictEqual(a.originalStats, b.originalStats, `${label}: originalStats`);
	assert.deepStrictEqual(a.valueRange, b.valueRange, `${label}: valueRange`);
}

(async () => {
	const mod = await import(url.pathToFileURL(path.join(__dirname, '..', 'out', 'media', 'modules', 'histogram-overlay.js')).href);
	const overlay = Object.create(mod.HistogramOverlay.prototype);
	overlay.settingsManager = { settings: {} };
	overlay.originalStats = null;
	overlay.valueRange = null;
	const log = console.log;
	console.log = () => {};
	const run = (options) => {
		const hist = overlay.computeHistogram(null, options);
		return { hist, originalStats: overlay.originalStats, valueRange: { ...overlay.valueRange } };
	};

	const PIXELS = 3001;
	const layouts = [];
	for (const [Ctor, typeMax] of [[Uint8Array, 255], [Uint16Array, 65535], [Uint16Array, 4095], [Uint8ClampedArray, 255]]) {
		for (const channels of [1, 2, 3, 4]) {
			layouts.push({ name: `${Ctor.name}/${typeMax} interleaved c${channels}`, typeMax,
				options: () => ({ rawData: makeArray(Ctor, PIXELS * channels, typeMax), channels, typeMax }) });
		}
		for (const planes of [1, 2, 3, 4]) {
			layouts.push({ name: `${Ctor.name}/${typeMax} planar p${planes}`, typeMax,
				options: () => ({ planarData: Array.from({ length: planes }, () => makeArray(Ctor, PIXELS, typeMax)), channels: planes, typeMax }) });
		}
	}

	const settingsList = (typeMax) => [
		['linear default', { normalization: {} }],
		['explicit range', { normalization: { min: typeMax * 0.1, max: typeMax * 0.7 } }],
		['min>max', { normalization: { min: typeMax * 0.8, max: typeMax * 0.2 } }],
		['min==max', { normalization: { min: typeMax * 0.5, max: typeMax * 0.5 } }],
		['range inside data', { normalization: { min: -50, max: typeMax * 1.5 } }],
		['gamma', { normalization: { gammaMode: true }, gamma: { in: 2.2, out: 1.0 }, brightness: { offset: 0.4 } }],
		['gamma out', { normalization: { gammaMode: true }, gamma: { in: 0.7, out: 1.8 }, brightness: { offset: -1 } }],
		['autoNormalize', { normalization: { autoNormalize: true } }],
		['autoNormalize+gamma', { normalization: { autoNormalize: true, gammaMode: true }, gamma: { in: 1.4, out: 1 } }],
	];

	let cases = 0;
	for (const layout of layouts) {
		for (const isFloat of [false, true]) {
			const base = layout.options();
			base.isFloat = isFloat;
			const lo = 3, hi = layout.typeMax - 5;
			base.stats = { min: lo, max: hi };
			for (const [sname, settings] of settingsList(layout.typeMax)) {
				const options = { ...base, settings };
				const label = `${layout.name} float=${isFloat} ${sname}`;
				const reference = run({ ...options, forceScan: true });
				// Cold sampled request: strided scan, identical to the reference scan.
				if (!overlay.hasExactCounts(options)) {
					const coldSampled = run({ ...options, sampleStep: 3, forceScan: true });
					equalResult(run({ ...options, sampleStep: 3 }), coldSampled, `${label} cold sampled`);
					assert.ok(!overlay.hasExactCounts(options), `${label}: sampled pass must not build counts`);
				}
				equalResult(run(options), reference, label);
				// Warm: counts exist, every later settings change and a "sampled"
				// request are served exactly.
				assert.ok(overlay.hasExactCounts(options), `${label}: counts cached`);
				equalResult(run(options), reference, `${label} warm`);
				equalResult(run({ ...options, sampleStep: 3 }), reference, `${label} warm sampled`);
				cases++;
			}
		}
	}

	// Check the full numeric domain against rendered pixels. Comparing only
	// the two histogram paths would miss an error shared by both.
	const { ImageRenderer } = await import('../out/media/modules/normalization-helper.js');
	global.ImageData = class { constructor(data) { this.data = data; } };
	for (const [Ctor, typeMin, typeMax] of [[Float32Array, -32768, 32767], [Uint16Array, 0, 65535], [Uint16Array, 0, 4095], [Uint8Array, 0, 255]]) {
		const data = Ctor.from({ length: 65536 }, (_, i) => typeMin + (i % (typeMax - typeMin + 1)));
		const nodataValue = typeMin + 1;
		for (const settings of [
			{ normalization: { gammaMode: true } },
			{ normalization: { gammaMode: true }, gamma: { in: 1, out: 2.2 }, brightness: { offset: 0.4 } },
			{ normalization: { gammaMode: true }, gamma: { in: 2, out: 1 }, brightness: { offset: -1 } },
			{ normalization: { min: 40, max: 180, autoNormalize: false }, gamma: { in: 2, out: 1 }, brightness: { offset: 0.5 } },
			{ normalization: { min: 0, max: 1 }, normalizedFloatMode: true },
		]) {
			const options = { rawData: data, channels: 1, typeMin, typeMax, isFloat: false, settings, nodataValue };
			const actual = run(options);
			assert.ok(overlay.hasExactCounts(options));
			equalResult(actual, run({ ...options, forceScan: true }), 'integer domain ' + typeMin);
			const frame = ImageRenderer.render(data, data.length, 1, 1, false, null, settings, { typeMin, typeMax, nodataValue });
			const expected = new Uint32Array(256);
			for (let j = 0; j < data.length; j++) if (data[j] !== nodataValue) expected[frame.data[j * 4]]++;
			assert.deepStrictEqual(actual.hist.r, expected, 'histogram bins must match rendered intensities for ' + JSON.stringify(settings));
			assert.strictEqual(actual.hist.nanCount, data.length / (typeMax - typeMin + 1));
			assert.strictEqual(actual.originalStats.r.total, data.length - actual.hist.nanCount);
		}
	}
	const signed = new Float32Array(65536);
	const signedOptions = { planarData: [signed], channels: 1, typeMin: -32768, typeMax: 32767, isFloat: false };
	run({ ...signedOptions, sampleStep: 4 });
	assert.ok(!overlay.hasExactCounts(signedOptions), 'a sampled histogram cannot populate exact counts');
	run(signedOptions);
	assert.ok(overlay.hasExactCounts(signedOptions));
	for (const invalid of [NaN, Infinity, -Infinity, 0.25, 32768, -32769]) {
		signed[0] = invalid;
		equalResult(run(signedOptions), run({ ...signedOptions, forceScan: true }), 'outside signed domain');
		assert.ok(!overlay.hasExactCounts(signedOptions));
	}

	// Ineligible inputs fall through to the scan unchanged.
	const f32 = { rawData: new Float32Array([0, 1, 2, NaN, 4, 5]), channels: 3, isFloat: true, typeMax: 5, settings: { normalization: {} } };
	assert.ok(!overlay.hasExactCounts(f32));
	equalResult(run(f32), run({ ...f32, forceScan: true }), 'float32');
	const ragged = { rawData: new Uint8Array(10), channels: 3, typeMax: 255, settings: { normalization: {} } };
	assert.ok(!overlay.hasExactCounts(ragged));
	equalResult(run(ragged), run({ ...ragged, forceScan: true }), 'ragged interleaved');

	// A new array (even with the same contents) rebuilds; an in-place rewrite of
	// the sampled positions is detected and rebuilt too.
	const data = makeArray(Uint16Array, 4000, 65535);
	const opt = { rawData: data, channels: 1, typeMax: 65535, settings: { normalization: {} } };
	run(opt);
	assert.ok(overlay.hasExactCounts(opt));
	data.fill(7);
	assert.ok(!overlay.hasExactCounts(opt), 'rewrite invalidates');
	equalResult(run(opt), run({ ...opt, forceScan: true }), 'after rewrite');

	console.log = log;
	console.log(`histogram-counts: ${cases} settings/layout cases identical to the full scan`);
})().catch((error) => { console.error(error); process.exit(1); });
