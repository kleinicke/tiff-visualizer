/**
 * Multi-channel compositing tests.
 *
 * Runs against the unbundled ESM output in out/media/modules, so it exercises
 * the code the webview loads. Assertions check arithmetic against hand-computed
 * answers rather than recorded output — the whole claim of this feature is that
 * a channel's brightness follows its own range and nothing else.
 *
 * Run with: node test/channel-composite-test.js  (after npm run compile)
 */

const assert = require('assert');
const path = require('path');

const OUT = path.join(__dirname, '..', 'out', 'media', 'modules');
const moduleUrl = name => require('url').pathToFileURL(path.join(OUT, name)).href;

let passed = 0;
let failed = 0;

function test(name, fn) {
	try {
		fn();
		passed++;
		console.log(`  ✅ ${name}`);
	} catch (error) {
		failed++;
		console.log(`  ❌ ${name}`);
		console.log(`     ${error.message}`);
	}
}

function close(actual, expected, tolerance, label) {
	assert.ok(
		Math.abs(actual - expected) <= tolerance,
		`${label}: expected ~${expected}, got ${actual} (tolerance ${tolerance})`,
	);
}

/** ImageData is a DOM type; the composite only needs its shape. */
function installImageDataShim() {
	if (typeof globalThis.ImageData === 'function') { return; }
	globalThis.ImageData = class {
		constructor(data, width, height) {
			this.data = data;
			this.width = width;
			this.height = height;
		}
	};
}

function plane(index, name, values, width, height) {
	return { index, name, data: Float32Array.from(values), width, height };
}

async function main() {
	installImageDataShim();
	const composite = await import(moduleUrl('channel-composite.js'));

	console.log('\n🎨 Channel compositing');

	test('a single channel is tinted by its colour and range', () => {
		const planes = [plane(0, 'A', [0, 50, 100], 3, 1)];
		const settings = [{ visible: true, color: '#00ff00', opacity: 1, min: 0, max: 100 }];
		const image = composite.compositeChannels(planes, settings, 3, 1);

		// Pure green tint: red and blue stay at zero, green tracks the value.
		close(image.data[1], 0, 1, 'green at the black point');
		close(image.data[5], 127, 2, 'green at mid range');
		close(image.data[9], 255, 1, 'green at the white point');
		assert.strictEqual(image.data[0], 0, 'a green tint must not produce red');
		assert.strictEqual(image.data[2], 0, 'a green tint must not produce blue');
		assert.strictEqual(image.data[3], 255, 'alpha must be opaque');
	});

	test('channels add rather than replace', () => {
		const planes = [
			plane(0, 'G', [100], 1, 1),
			plane(1, 'R', [100], 1, 1),
		];
		const settings = [
			{ visible: true, color: '#00ff00', opacity: 1, min: 0, max: 100 },
			{ visible: true, color: '#ff0000', opacity: 1, min: 0, max: 100 },
		];
		const image = composite.compositeChannels(planes, settings, 1, 1);
		// Two saturated channels of different hue give yellow, not one or the
		// other — this is the property that distinguishes additive compositing
		// from alpha-over.
		close(image.data[0], 255, 1, 'red from channel 2');
		close(image.data[1], 255, 1, 'green from channel 1');
		close(image.data[2], 0, 1, 'blue untouched');
	});

	test('each channel is scaled by its own range', () => {
		// A dim channel and a bright one. With a shared range the dim channel
		// would be nearly invisible; with its own it reaches full brightness.
		const planes = [
			plane(0, 'dim', [10], 1, 1),
			plane(1, 'bright', [1000], 1, 1),
		];
		const settings = [
			{ visible: true, color: '#00ff00', opacity: 1, min: 0, max: 10 },
			{ visible: true, color: '#ff0000', opacity: 1, min: 0, max: 1000 },
		];
		const image = composite.compositeChannels(planes, settings, 1, 1);
		close(image.data[1], 255, 1, 'the dim channel reaches full brightness on its own range');
		close(image.data[0], 255, 1, 'the bright channel is unaffected by the dim one');
	});

	test('opacity scales a channel\'s contribution', () => {
		const planes = [plane(0, 'A', [100], 1, 1)];
		const settings = [{ visible: true, color: '#ffffff', opacity: 0.5, min: 0, max: 100 }];
		const image = composite.compositeChannels(planes, settings, 1, 1);
		close(image.data[0], 127, 2, 'half opacity halves the contribution');
	});

	test('hidden channels and solo', () => {
		const planes = [
			plane(0, 'A', [100], 1, 1),
			plane(1, 'B', [100], 1, 1),
		];
		const settings = [
			{ visible: true, color: '#00ff00', opacity: 1, min: 0, max: 100 },
			{ visible: true, color: '#ff0000', opacity: 1, min: 0, max: 100 },
		];

		const hidden = composite.compositeChannels(
			planes, [settings[0], { ...settings[1], visible: false }], 1, 1);
		assert.strictEqual(hidden.data[0], 0, 'a hidden channel must contribute nothing');
		assert.strictEqual(hidden.data[1], 255);

		const soloed = composite.compositeChannels(planes, settings, 1, 1, { soloIndex: 1 });
		assert.strictEqual(soloed.data[1], 0, 'solo must exclude the other channel');
		assert.strictEqual(soloed.data[0], 255);
	});

	test('values outside the range clamp instead of wrapping', () => {
		const planes = [plane(0, 'A', [-50, 0, 50, 100, 500], 5, 1)];
		const settings = [{ visible: true, color: '#ffffff', opacity: 1, min: 0, max: 100 }];
		const image = composite.compositeChannels(planes, settings, 5, 1);
		assert.strictEqual(image.data[0], 0, 'below the black point is black');
		assert.strictEqual(image.data[4], 0, 'at the black point is black');
		close(image.data[8], 127, 2, 'mid range');
		assert.strictEqual(image.data[12], 255, 'at the white point is full');
		assert.strictEqual(image.data[16], 255, 'above the white point stays full, not wrapped');
	});

	test('non-finite samples contribute nothing and never poison a pixel', () => {
		const planes = [
			plane(0, 'A', [NaN, 100], 2, 1),
			plane(1, 'B', [100, 100], 2, 1),
		];
		const settings = [
			{ visible: true, color: '#00ff00', opacity: 1, min: 0, max: 100 },
			{ visible: true, color: '#ff0000', opacity: 1, min: 0, max: 100 },
		];
		const image = composite.compositeChannels(planes, settings, 2, 1);
		// Pixel 0: channel A is NaN, channel B is valid — B must still show.
		assert.strictEqual(image.data[1], 0, 'the NaN channel contributed');
		assert.strictEqual(image.data[0], 255, 'the finite channel was lost because of the other one');
	});

	test('a pixel that is non-finite in every channel uses the NaN colour', () => {
		const planes = [plane(0, 'A', [NaN], 1, 1)];
		const settings = [{ visible: true, color: '#ffffff', opacity: 1, min: 0, max: 100 }];
		const image = composite.compositeChannels(planes, settings, 1, 1, { nanColor: [255, 0, 255] });
		assert.deepStrictEqual(
			[image.data[0], image.data[1], image.data[2]], [255, 0, 255],
			'a fully non-finite pixel should be painted with the NaN colour');
	});

	test('interleaved data splits into planes without reordering', () => {
		// Two pixels, three channels, interleaved.
		const data = [1, 2, 3, 4, 5, 6];
		const planes = composite.planesFromInterleaved(data, 2, 1, 3);
		assert.strictEqual(planes.length, 3);
		assert.deepStrictEqual(Array.from(planes[0].data), [1, 4]);
		assert.deepStrictEqual(Array.from(planes[1].data), [2, 5]);
		assert.deepStrictEqual(Array.from(planes[2].data), [3, 6]);
		assert.deepStrictEqual(planes.map(p => p.name), ['Red', 'Green', 'Blue']);
	});

	test('channel statistics exclude non-finite samples', () => {
		const stats = composite.channelStats(plane(0, 'A', [5, NaN, 10, Infinity, 1], 5, 1));
		assert.strictEqual(stats.min, 1);
		assert.strictEqual(stats.max, 10);
		assert.strictEqual(stats.count, 3);
		assert.strictEqual(stats.nonFiniteCount, 2);
	});

	test('auto range clips outliers instead of following one hot pixel', () => {
		// 10000 samples of signal in 0..100, plus one hot pixel at 60000. Plain
		// min/max would put the signal in the bottom 0.2% of the range.
		const values = new Array(10000);
		for (let i = 0; i < values.length; i++) { values[i] = (i % 101); }
		values[0] = 60000;
		const target = plane(0, 'A', values, 100, 100);

		const full = composite.channelStats(target);
		assert.strictEqual(full.max, 60000, 'the hot pixel is genuinely there');

		const auto = composite.autoRange(target);
		assert.ok(auto.max < 200, `auto range should ignore the outlier, got ${auto.max}`);
		assert.ok(auto.max > 90, `auto range should still cover the signal, got ${auto.max}`);
	});

	test('OME channel colours win over the fallback palette', () => {
		assert.strictEqual(composite.defaultChannelColor(0, '#123456'), '#123456');
		// Junk from a malformed file must not become the tint.
		assert.strictEqual(
			composite.defaultChannelColor(0, 'not-a-colour'),
			composite.CHANNEL_PALETTE[0]);
		assert.strictEqual(composite.defaultChannelColor(1), composite.CHANNEL_PALETTE[1]);
	});

	test('alpha is not shown as a fourth emission channel by default', () => {
		const planes = composite.planesFromInterleaved([1, 2, 3, 4], 1, 1, 4);
		const settings = composite.defaultChannelSettings(planes);
		assert.strictEqual(settings[3].visible, false, 'alpha should start hidden');
		assert.ok(settings.slice(0, 3).every(s => s.visible), 'colour channels should start visible');
	});

	test('a colormap replaces the tint rather than multiplying it', () => {
		const planes = [plane(0, 'A', [100], 1, 1)];
		const tinted = composite.compositeChannels(
			planes, [{ visible: true, color: '#ff0000', opacity: 1, min: 0, max: 100 }], 1, 1);
		const mapped = composite.compositeChannels(
			planes, [{ visible: true, color: '#ff0000', opacity: 1, min: 0, max: 100, colormap: 'viridis' }], 1, 1);
		// Viridis at its top end is yellow-green, nothing like the red tint that
		// would survive a multiply.
		assert.notDeepStrictEqual(
			[tinted.data[0], tinted.data[1], tinted.data[2]],
			[mapped.data[0], mapped.data[1], mapped.data[2]]);
		assert.ok(mapped.data[1] > 100, `viridis top should be bright green-ish, got ${mapped.data[1]}`);
	});

	test('mismatched plane sizes are skipped rather than corrupting the output', () => {
		const planes = [
			plane(0, 'A', [100, 100], 2, 1),
			plane(1, 'B', [100], 1, 1),
		];
		const settings = [
			{ visible: true, color: '#00ff00', opacity: 1, min: 0, max: 100 },
			{ visible: true, color: '#ff0000', opacity: 1, min: 0, max: 100 },
		];
		const image = composite.compositeChannels(planes, settings, 2, 1);
		assert.strictEqual(image.width, 2);
		assert.strictEqual(image.data[0], 0, 'the wrong-sized plane must not be read');
		assert.strictEqual(image.data[1], 255);
	});

	console.log('\n🖥️  Shared GPU/CPU colour tables');

	const gpu = await import(moduleUrl('webgpu-channel-compositor.js'));

	test('the GPU path reuses the CPU colour table rather than reimplementing it', () => {
		// The guarantee this feature rests on: both backends call
		// prepareChannels(), so tint, opacity, gamma and colormap can only be
		// computed one way and cannot drift apart.
		const planes = [plane(0, 'A', [0, 50, 100], 3, 1)];
		const settings = [{ visible: true, color: '#00ff40', opacity: 0.7, min: 0, max: 100 }];
		const prepared = composite.prepareChannels(planes, settings, 3, 1);

		assert.strictEqual(prepared.length, 1);
		assert.strictEqual(prepared[0].lut.length, composite.LUT_STEPS * 3);
		close(prepared[0].min, 0, 1e-9, 'range offset');
		close(prepared[0].scale, 1 / 100, 1e-9, 'range scale');

		// Reproduce what the shader does — normalise, index, add — and check it
		// against the CPU composite of the same input.
		const image = composite.compositeChannels(planes, settings, 3, 1);
		for (let pixel = 0; pixel < 3; pixel++) {
			const value = [0, 50, 100][pixel];
			let t = (value - prepared[0].min) * prepared[0].scale;
			t = Math.max(0, Math.min(1, t));
			const step = ((t * (composite.LUT_STEPS - 1)) | 0) * 3;
			for (let component = 0; component < 3; component++) {
				close(
					image.data[pixel * 4 + component],
					prepared[0].lut[step + component],
					1,
					`pixel ${pixel} component ${component}`,
				);
			}
		}
	});

	test('prepareChannels honours visibility, solo and size mismatches', () => {
		const planes = [
			plane(0, 'A', [1], 1, 1),
			plane(1, 'B', [1], 1, 1),
			plane(2, 'C', [1, 1], 2, 1),
		];
		const settings = [
			{ visible: true, color: '#ffffff', opacity: 1, min: 0, max: 1 },
			{ visible: false, color: '#ffffff', opacity: 1, min: 0, max: 1 },
			{ visible: true, color: '#ffffff', opacity: 1, min: 0, max: 1 },
		];
		// Channel 1 is hidden, channel 2 is the wrong size for a 1x1 render.
		assert.strictEqual(composite.prepareChannels(planes, settings, 1, 1).length, 1);
		assert.strictEqual(composite.prepareChannels(planes, settings, 1, 1, { solo: 1 }).length, 0);
	});

	test('the GPU compositor degrades instead of throwing when unavailable', () => {
		// Node has no navigator.gpu, which is the same situation as a browser
		// without WebGPU: the caller must get a clean "no" and fall back.
		assert.strictEqual(gpu.WebGPUChannelCompositor.isSupported(), false);
		const compositor = new gpu.WebGPUChannelCompositor(() => {});
		assert.strictEqual(compositor.isReady(), false);
		assert.strictEqual(
			compositor.render([plane(0, 'A', [1], 1, 1)], [
				{ visible: true, color: '#ffffff', opacity: 1, min: 0, max: 1 },
			], 1, 1),
			null,
			'render() must return null rather than throw when there is no device');
		compositor.dispose();
	});

	test('more channels than the GPU limit fall back rather than truncating', () => {
		const many = [];
		const settings = [];
		for (let i = 0; i <= gpu.MAX_GPU_CHANNELS; i++) {
			many.push(plane(i, `C${i}`, [1], 1, 1));
			settings.push({ visible: true, color: '#ffffff', opacity: 1, min: 0, max: 1 });
		}
		// prepareChannels itself has no limit — the cap belongs to the GPU path,
		// so the CPU compositor still renders every channel.
		assert.strictEqual(
			composite.prepareChannels(many, settings, 1, 1).length,
			gpu.MAX_GPU_CHANNELS + 1);
	});

	console.log('\n🎨 Configured channel colours');

	test('Red, Green and Blue channels are tinted red, green and blue', () => {
		const planes = ['Red', 'Green', 'Blue', 'Alpha'].map((name, index) => plane(index, name, [0, 1], 2, 1));
		const colors = composite.defaultChannelSettings(planes).map(setting => setting.color);
		assert.deepStrictEqual(colors, ['#ff0000', '#00ff00', '#0000ff', '#ffffff']);
		const named = ['Channel 1', 'Channel 2'].map((name, index) => plane(index, name, [0, 1], 2, 1));
		assert.deepStrictEqual(composite.defaultChannelSettings(named).map(setting => setting.color), composite.CHANNEL_PALETTE.slice(0, 2));
		const fromFile = composite.defaultChannelSettings(planes, { colors: ['#123456'] });
		assert.strictEqual(fromFile[0].color, '#123456', 'a file or configured colour still wins');
	});

	test('an OME file colour (#rrggbbaa) tints the channel, without its alpha', () => {
		assert.strictEqual(composite.defaultChannelColor(0, '#00ff00ff'), '#00ff00');
		assert.strictEqual(composite.defaultChannelColor(0, '#0000FF80'), '#0000FF');
		assert.strictEqual(composite.defaultChannelColor(0, '#abc'), composite.CHANNEL_PALETTE[0], 'a malformed colour falls back to the palette');
		assert.strictEqual(composite.defaultChannelColor(1), composite.CHANNEL_PALETTE[1]);
	});

	test('a name match beats a number match, which beats the file colour', () => {
		const planes = [plane(0, 'GFP', [0], 1, 1), plane(1, 'DAPI', [0], 1, 1), plane(2, 'RFP', [0], 1, 1)];
		const colors = composite.suggestedChannelColors(
			planes,
			['#111111', '#222222', '#333333'],
			{ colorsByName: { dapi: '#3399ff' }, colorsByNumber: { 2: '#00ff00', 3: '#ff0000' } },
		);
		assert.deepStrictEqual(colors, ['#111111', '#3399ff', '#ff0000']);
	});

	test('numbers are 1-based and follow the channel, not the array position', () => {
		// Channel 2 failed to decode, so the second plane is channel 3.
		const planes = [plane(0, 'Channel 1', [0], 1, 1), plane(2, 'Channel 3', [0], 1, 1)];
		const colors = composite.suggestedChannelColors(
			planes, ['#111111', '#222222', '#333333'], { colorsByNumber: { 1: '#00ff00' } },
		);
		assert.deepStrictEqual(colors, ['#00ff00', '#333333']);
	});

	test('invalid configured colours are ignored, and no settings change nothing', () => {
		const planes = [plane(0, 'A', [0], 1, 1), plane(1, 'B', [0], 1, 1)];
		const colors = composite.suggestedChannelColors(
			planes, ['#111111', undefined], { colorsByName: { A: 'green' }, colorsByNumber: { 2: '#12345' } },
		);
		assert.deepStrictEqual(colors, ['#111111', undefined]);
		assert.deepStrictEqual(composite.suggestedChannelColors(planes, undefined, undefined), [undefined, undefined]);
	});

	test('groups are parsed, bad entries dropped, and members matched by name or number', () => {
		const groups = composite.parseChannelGroups({
			'T Cells': ['CD3e', 'cd8', 'CD4', 'CD3'],
			Numbers: [1, '3', 9, 0, 1.5, ''],
			Empty: [],
			Broken: 'CD3e',
			' ': ['CD3e'],
		});
		assert.deepStrictEqual(groups.map(group => group.name), ['T Cells', 'Numbers']);
		const planes = ['DAPI', 'CD3e', 'CD8', 'CD4'].map((name, index) => plane(index, name, [1], 1, 1));
		const [tCells, numbers] = composite.resolveChannelGroups(groups, planes);
		assert.deepStrictEqual(tCells.positions, [1, 2, 3], 'names match case-insensitively and exactly');
		assert.deepStrictEqual(tCells.missing, ['CD3'], 'a name that matches nothing is reported, not guessed');
		assert.strictEqual(tCells.total, 4);
		assert.deepStrictEqual(numbers.positions, [0, 2], 'numbers are 1-based; 9 is out of range');
		assert.deepStrictEqual(numbers.missing, ['9']);
		assert.deepStrictEqual(composite.parseChannelGroups({}), []);
		assert.deepStrictEqual(composite.parseChannelGroups(undefined), []);
	});

	test('solo accepts several channels at once', () => {
		const planes = [0, 1, 2].map(index => plane(index, `C${index}`, [1], 1, 1));
		const settings = planes.map(() => ({ visible: true, color: '#ffffff', opacity: 1, min: 0, max: 1 }));
		const indices = options => composite.prepareChannels(planes, settings, 1, 1, options).length;
		assert.strictEqual(indices({ solo: [0, 2] }), 2);
		assert.strictEqual(indices({ solo: [] }), 0);
		assert.strictEqual(indices({ solo: 1 }), 1);
		assert.strictEqual(indices({ solo: null }), 3);
		settings[2].visible = false;
		assert.strictEqual(indices({ solo: [0, 2] }), 1, 'solo is a view over the visible channels');
		const image = composite.compositeChannels(planes, settings, 1, 1, { soloIndex: [0, 1] });
		assert.strictEqual(image.data[0], 255);
	});

	const { distinctChannelColors, loadChannelPlanes, omeChannelAxis } = await import(moduleUrl('channel-axis.js'));

	const { parseImageJMetadata } = await import(moduleUrl('ome-tiff.js'));
	const stack = {
		omeMetadata: parseImageJMetadata('ImageJ=1.54f\nimages=2\nchannels=2\nhyperstack=true\n', 2, 1, 2),
		pageIndex: 0, pageCount: 2, pageDirectory: [],
	};
	const controller = new AbortController();
	let receivedSignal, fetches = 0, workerCalls = 0;
	const interrupted = omeChannelAxis({
		...stack,
		async decodeStoredPage(page, signal) {
			assert.strictEqual(page, 1);
			receivedSignal = signal;
			controller.abort();
			return null;
		},
	}, 'test.tif', {
		canDecode: () => true,
		decode: () => { workerCalls++; return Promise.resolve({ ok: true, result: { data: [1, 2] } }); },
	});
	const originalFetch = globalThis.fetch;
	let aborted;
	try {
		globalThis.fetch = async () => { fetches++; return new Response(new Uint8Array(8)); };
		aborted = await interrupted.decode(1, controller.signal).then(() => false, error => error.name === 'AbortError');
	} finally { globalThis.fetch = originalFetch; }

	test('cancelling an ImageJ channel read cannot trigger a whole-file retry', () => {
		assert.deepStrictEqual([aborted, fetches, workerCalls], [true, 0, 0]);
		assert.strictEqual(receivedSignal, controller.signal);
	});

	const shown = Float32Array.of(12, 45);
	const other = Float32Array.of(2, 3, 5, 7).subarray(2);
	const channels = await loadChannelPlanes(omeChannelAxis({
		...stack,
		rawTiffData: { data: shown, ifd: { width: 2, height: 1 } },
		async decodeStoredPage() { return { data: other, width: 2, height: 1, channels: 1 }; },
	}, 'test.tif', {}), { isCurrent: () => true, onStatus: () => {} });
	test('a float channel shares a dedicated raster without pinning a larger source', () => {
		assert.strictEqual(channels.planes[0].data, shown);
		assert.deepStrictEqual([...channels.planes[1].data], [5, 7]);
		assert.notStrictEqual(channels.planes[1].data.buffer, other.buffer);
	});

	test('one colour for every channel is no colour', () => {
		assert.deepStrictEqual(distinctChannelColors(['#FFFFFF', '#ffffff']), []);
		assert.deepStrictEqual(distinctChannelColors(['#ffffff', undefined]), ['#ffffff', undefined]);
		assert.deepStrictEqual(distinctChannelColors(['#ffffff']), ['#ffffff']);
	});

	const axis = {
		count: 4, current: 0, names: ['DAPI'], colors: [], position: '',
		missing: channel => channel === 2 ? 'Channel 3 is not in this file' : null,
		decode: async channel => {
			if (channel === 3) { throw new Error('damaged'); }
			return { data: Uint16Array.of(channel, 9, channel + 10, 9), width: 2, height: 1, channels: 2 };
		},
	};
	const warn = console.warn;
	console.warn = () => {};
	const loaded = await loadChannelPlanes(axis, { isCurrent: () => true, onStatus: () => {} });
	let calls = 0;
	const superseded = await loadChannelPlanes(axis, { isCurrent: () => ++calls < 3, onStatus: () => {} });
	console.warn = warn;

	test('channels load without those the file lacks or damaged', () => {
		assert.deepStrictEqual(loaded.planes.map(({ index, name, data }) => [index, name, ...data]), [[0, 'DAPI', 0, 10], [1, 'Channel 2', 1, 11]]);
		assert.match(loaded.status, /1 of 4 channels could not be decoded.*Channel 3 is not in this file\./);
	});
	test('a superseded load of channels returns nothing', () => assert.strictEqual(superseded, null));

	console.log('\n' + '─'.repeat(60));
	if (failed === 0) {
		console.log(`🎉 All ${passed} channel compositing tests passed.`);
	} else {
		console.log(`❌ ${failed} of ${passed + failed} channel compositing tests failed.`);
		process.exitCode = 1;
	}
}

main().catch(error => {
	console.error('Test harness failed:', error);
	process.exitCode = 1;
});
