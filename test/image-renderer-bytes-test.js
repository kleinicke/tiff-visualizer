/**
 * ImageRenderer draws 8-bit carriers (PNG, JPEG, WebP, 8-bit TIFF on the CPU)
 * through per-value tables instead of its general per-pixel loops. The tables
 * are built from the same expressions, so the pixels must be identical for
 * every sample value, setting and layout. The general loops still run for a
 * plain array, which is the reference here.
 *
 * Run with: node test/image-renderer-bytes-test.js
 */

const assert = require('assert');
const path = require('path');

global.ImageData = class ImageData {
	constructor(data, width, height) {
		this.data = data;
		this.width = width;
		this.height = height;
	}
};

const variants = [
	['identity', { normalization: { autoNormalize: false, gammaMode: true }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
	['gamma out 2.2', { normalization: { autoNormalize: false, gammaMode: true }, gamma: { in: 1, out: 2.2 }, brightness: { offset: 0 } }],
	['gamma in 2.2, brighter', { normalization: { autoNormalize: false, gammaMode: true }, gamma: { in: 2.2, out: 1 }, brightness: { offset: 1.5 } }],
	['darker', { normalization: { autoNormalize: false, gammaMode: true }, gamma: { in: 1, out: 1 }, brightness: { offset: -2.25 } }],
	['manual range', { normalization: { min: 17, max: 201, autoNormalize: false, gammaMode: false }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
	['fractional range', { normalization: { min: -3.5, max: 99.25, autoNormalize: false, gammaMode: false }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
	['empty range', { normalization: { min: 80, max: 80, autoNormalize: false, gammaMode: false }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
	['inverted range', { normalization: { min: 200, max: 20, autoNormalize: false, gammaMode: false }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
	['normalized float range', { normalization: { min: 0.1, max: 0.8, autoNormalize: false, gammaMode: false }, normalizedFloatMode: true, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
	['auto range', { normalization: { min: 0, max: 1, autoNormalize: true, gammaMode: false }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
	['full manual range', { normalization: { min: 0, max: 255, autoNormalize: false, gammaMode: false }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
];

async function main() {
	const { ImageRenderer } = await import(
		path.join('..', 'out', 'media', 'modules', 'normalization-helper.js').replace(/\\/g, '/')
	);
	const { ImageStatsCalculator } = await import(
		path.join('..', 'out', 'media', 'modules', 'normalization-helper.js').replace(/\\/g, '/')
	);
	const { COLORMAP_NAMES } = await import(
		path.join('..', 'out', 'media', 'modules', 'colormaps.js').replace(/\\/g, '/')
	);
	const report = console.log;
	console.log = () => {}; // the renderer logs every render
	const width = 67, height = 31;
	let compared = 0;
	for (const channels of [1, 2, 3, 4, 5]) {
		// Every sample value in every channel position, plus pseudo-random pixels.
		const samples = new Uint8Array(width * height * channels);
		let seed = 12345;
		for (let i = 0; i < samples.length; i++) {
			seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
			samples[i] = i < 256 * channels ? Math.floor(i / channels) : seed >>> 24;
		}
		// A view that does not start on a four-byte boundary.
		const shifted = new Uint8Array(new ArrayBuffer(samples.length + 3), 3, samples.length);
		shifted.set(samples);
		const carriers = [
			['Uint8Array', samples],
			['Uint8ClampedArray', new Uint8ClampedArray(samples)],
			['unaligned view', shifted],
		];
		const reference = Array.from(samples);
		const stats = { min: 9, max: 240 };
		for (const [name, settings] of variants) {
			for (const options of [{}, { extraSamplesAreAlpha: false }, { typeMax: 127 }, { flipY: true }]) {
				const expected = ImageRenderer.render(reference, width, height, channels, false, stats, settings, { ...options });
				for (const [carrier, data] of carriers) {
					const actual = ImageRenderer.render(data, width, height, channels, false, stats, settings, { ...options });
					assert.deepStrictEqual([actual.width, actual.height], [width, height]);
					assert.ok(Buffer.from(actual.data.buffer, actual.data.byteOffset, actual.data.length)
						.equals(Buffer.from(expected.data.buffer, expected.data.byteOffset, expected.data.length)),
					`${channels} channels, ${carrier}, ${name}, ${JSON.stringify(options)}`);
					compared++;
				}
			}
		}

		// A declared nodata value and a buffer shorter than the image keep the
		// general loops, which draw those pixels in the no-value colour.
		const settings = variants[1][1];
		const nodata = { nodataValue: 7, nanColor: { r: 255, g: 0, b: 255 } };
		assert.ok(Buffer.from(ImageRenderer.render(samples, width, height, channels, false, stats, settings, nodata).data)
			.equals(Buffer.from(ImageRenderer.render(reference, width, height, channels, false, stats, settings, nodata).data)),
		`${channels} channels with nodata`);
		const short = samples.subarray(0, samples.length - channels * 5);
		assert.ok(Buffer.from(ImageRenderer.render(short, width, height, channels, false, stats, settings, {}).data)
			.equals(Buffer.from(ImageRenderer.render(Array.from(short), width, height, channels, false, stats, settings, {}).data)),
		`${channels} channels with a short buffer`);
		compared += 2;
	}
	report(`ImageRenderer byte tables: ${compared} renders identical to the general loops`);

	compared = 0;
	// 16-bit carriers (PNG16, PPM, 16-bit TIFF on the CPU) take 65536-entry
	// tables. The reference is the general loop over a plain array, told the
	// samples are 16-bit as a Uint16Array would be.
	const wordVariants = [
		...variants.filter(([name]) => !/normalized float|full manual/.test(name)),
		['16-bit manual range', { normalization: { min: 1000, max: 50000, autoNormalize: false, gammaMode: false }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
		['16-bit fractional range', { normalization: { min: 12.75, max: 40000.5, autoNormalize: false, gammaMode: false }, gamma: { in: 1, out: 1 }, brightness: { offset: 0 } }],
		['16-bit gamma', { normalization: { min: 500, max: 60000, autoNormalize: false, gammaMode: true }, gamma: { in: 1.4, out: 2.2 }, brightness: { offset: 0.25 } }],
	];
	for (const channels of [1, 3, 4]) {
		const pixels = 65536 + 256;
		const words = new Uint16Array(pixels * channels);
		let seed = 777;
		for (let i = 0; i < words.length; i++) {
			seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
			words[i] = i < 65536 * channels ? Math.floor(i / channels) : seed >>> 16;
		}
		const w = 256, h = pixels / 256;
		const reference = Array.from(words);
		const stats = { min: 300, max: 61000 };
		for (const [name, settings] of wordVariants) {
			for (const extra of [{}, { extraSamplesAreAlpha: false }, { typeMax: 4095 }, { flipY: true }]) {
				const options = { uint16Samples: true, ...extra };
				const expected = ImageRenderer.render(reference, w, h, channels, false, stats, settings, { ...options });
				const actual = ImageRenderer.render(words, w, h, channels, false, stats, settings, { ...options });
				assert.ok(Buffer.from(actual.data.buffer, actual.data.byteOffset, actual.data.length)
					.equals(Buffer.from(expected.data.buffer, expected.data.byteOffset, expected.data.length)),
				`16-bit, ${channels} channels, ${name}, ${JSON.stringify(extra)}`);
				compared++;
			}
		}
		const nodata = { uint16Samples: true, nodataValue: 7, nanColor: { r: 255, g: 0, b: 255 } };
		assert.ok(Buffer.from(ImageRenderer.render(words, w, h, channels, false, stats, wordVariants[1][1], nodata).data)
			.equals(Buffer.from(ImageRenderer.render(reference, w, h, channels, false, stats, wordVariants[1][1], nodata).data)),
		`16-bit, ${channels} channels with nodata`);
		compared++;
	}
	report(`ImageRenderer 16-bit tables: ${compared} renders identical to the general loops`);

	// The WebGL renderer draws a colour image under a colormap through
	// ImageRenderer.colorTables; looking every sample up must give the CPU
	// render's bytes for both carriers, every channel layout and setting.
	compared = 0;
	for (const [Carrier, max] of [[Uint8Array, 255], [Uint8ClampedArray, 255], [Uint16Array, 65535]]) {
		for (const channels of [3, 4]) {
			const cw2 = 97, ch2 = 61;
			const samples = new Carrier(cw2 * ch2 * channels);
			let seed = 4242;
			for (let i = 0; i < samples.length; i++) {
				seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
				samples[i] = max === 255 ? seed >>> 24 : seed >>> 16;
			}
			const scale = max / 255;
			for (const [name, base] of [...variants, ...wordVariants]) {
				const normalization = { ...base.normalization };
				if (max !== 255 && !/16-bit/.test(name) && typeof normalization.min === 'number' && !normalization.autoNormalize) {
					normalization.min *= scale; normalization.max *= scale;
				}
				for (const options of [{}, { extraSamplesAreAlpha: false }, { typeMax: max === 255 ? 127 : 4095 }]) {
					const settings = { ...base, normalization, displayColormap: 'viridis' };
					const stats = ImageStatsCalculator.calculateIntegerStats(samples, cw2, ch2, channels);
					const tables = ImageRenderer.colorTables(samples, cw2, ch2, channels, false, stats, settings, { ...options });
					const expected = ImageRenderer.render(samples, cw2, ch2, channels, false, stats, settings, { ...options });
					if (settings.normalizedFloatMode && !tables) { continue; }
					assert.ok(tables, `${Carrier.name} ${channels}ch ${name}: tables available`);
					const actual = new Uint8ClampedArray(cw2 * ch2 * 4);
					for (let i = 0, s = 0; i < cw2 * ch2; i++, s += channels) {
						actual[i * 4] = tables.color[samples[s]];
						actual[i * 4 + 1] = tables.color[samples[s + 1]];
						actual[i * 4 + 2] = tables.color[samples[s + 2]];
						actual[i * 4 + 3] = tables.alpha ? tables.alpha[samples[s + 3]] : 255;
					}
					assert.ok(Buffer.from(actual).equals(Buffer.from(expected.data)), `${Carrier.name} ${channels}ch ${name} ${JSON.stringify(options)}: table lookups match the render`);
					compared++;
				}
			}
			// Cases the tables must decline: a nodata value and RGB24 display.
			const plain = { normalization: { min: 0, max: max, autoNormalize: false, gammaMode: false }, displayColormap: 'viridis' };
			assert.strictEqual(ImageRenderer.colorTables(samples, cw2, ch2, channels, false, null, plain, { nodataValue: 3 }), null);
			assert.strictEqual(ImageRenderer.colorTables(samples, cw2, ch2, channels, false, null, plain, { rgbAs24BitGrayscale: true }), null);
			assert.strictEqual(ImageRenderer.colorTables(samples.subarray(1), cw2, ch2, channels, false, null, plain, {}), null);
		}
	}
	report(`ImageRenderer.colorTables: ${compared} table renders identical to the CPU`);

	// Include a partial final band, nonzero view offsets, and alpha that
	// changes on every row. Each upload must copy only newly written rows.
	const bandWidth = 1027, bandHeight = 519;
	let draws = 0;
	for (const Carrier of [Uint8Array, Uint8ClampedArray, Uint16Array]) {
		const max = Carrier === Uint16Array ? 65535 : 255;
		for (const channels of [1, 3, 4]) {
			const samples = new Carrier(1 + bandWidth * bandHeight * channels).subarray(1);
			for (let i = 0; i < samples.length; i++) { samples[i] = (i * 13 + (i >>> 7)) & max; }
			for (const [variant, options] of [[1, {}], [9, { extraSamplesAreAlpha: false }]]) {
				const settings = variants[variant][1];
				const stats = { min: 11, max: max - 3 };
				const args = [samples, bandWidth, bandHeight, channels, false, stats, settings];
				const expected = ImageRenderer.render(...args, { ...options });
				const bands = ImageRenderer.canvasBands(...args, options);
				assert.ok(bands);
				assert.deepStrictEqual([bands.width, bands.height], [bandWidth, bandHeight]);
				let buffer;
				let next = 0;
				let partial = false;
				bands.draw({
					putImageData(image, dx, dy, x, y, w, h) {
						assert.deepStrictEqual([dx, dy, x, y, w], [0, next, 0, 0, bandWidth]);
						assert.strictEqual(image.width, bandWidth);
						assert.ok(image.data.byteLength <= 1024 * 1024);
						if (buffer) { assert.strictEqual(image.data, buffer); }
						buffer = image.data;
						assert.strictEqual(h, Math.min(image.height, bandHeight - next));
						const start = next * w * 4, length = h * w * 4;
						assert.ok(Buffer.from(image.data.buffer, image.data.byteOffset, length)
							.equals(Buffer.from(expected.data.buffer, expected.data.byteOffset + start, length)));
						next += h;
						if (h < image.height) { partial = true; }
						draws++;
					},
				});
				assert.strictEqual(next, bandHeight);
				assert.ok(partial);
			}
		}
	}
	const decline = (samples, channels = 1, settings = {}, options = {}, isFloat = false) => {
		assert.strictEqual(ImageRenderer.canvasBands(samples, 2, 1, channels, isFloat,
			{ min: 0, max: 255 }, { ...variants[0][1], ...settings }, options), null);
	};
	const mono = new Uint16Array(2);
	decline(mono, 1, { displayColormap: 'viridis' });
	decline(mono, 1, { debayer: { enabled: true, view: 'rgb' } });
	decline(mono, 1, {}, { flipY: true });
	decline(mono, 1, {}, { collectHistogram: true });
	decline(mono, 1, {}, { nodataValue: 0 });
	decline(mono, 1, {}, {}, true);
	decline(new Float32Array(2));
	decline(new Uint8Array(4), 2);
	decline(new Uint8Array(5), 3);
	decline(new Uint8Array(6), 3, {}, { rgbAs24BitGrayscale: true });
	report('ImageRenderer canvas bands matched complete CPU renders in ' + draws + ' uploads');

	// RGBA bytes take a word-wise range scan that skips alpha; the general
	// loop over a plain array is the reference.
	for (const [lo, hi] of [[0, 255], [3, 250], [40, 41], [0, 200], [17, 255]]) {
		for (const offset of [0, 1]) {
			const pixels = 70001;
			const rgba = new Uint8ClampedArray(new ArrayBuffer(pixels * 4 + offset), offset, pixels * 4);
			let seed = lo * 31 + hi;
			for (let i = 0; i < rgba.length; i++) {
				seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
				// Alpha spans 0..255 and must not count; the extremes sit near the end.
				rgba[i] = i % 4 === 3 ? seed >>> 24 : lo + ((seed >>> 24) % (hi - lo + 1));
			}
			const expected = ImageStatsCalculator.calculateIntegerStats(Array.from(rgba), pixels, 1, 4);
			const actual = ImageStatsCalculator.calculateIntegerStats(rgba, pixels, 1, 4);
			assert.deepStrictEqual(actual, expected, `RGBA range ${lo}..${hi}, offset ${offset}`);
		}
	}
	assert.deepStrictEqual(ImageStatsCalculator.calculateIntegerStats(new Uint8Array(0), 0, 0, 4),
		ImageStatsCalculator.calculateIntegerStats([], 0, 0, 4), 'empty RGBA range');

	// A display colormap applies to single-channel images only; RGB keeps its
	// colours. Pin the rendered bytes of every colormap for 8-bit and 16-bit
	// RGB and grey inputs, so a faster or relocated colormap render must
	// reproduce them exactly (record with UPDATE_COLORMAP_PINS=1).
	const pinsPath = path.join(__dirname, 'goldens', 'colormap-render-bytes.json');
	const update = process.env.UPDATE_COLORMAP_PINS === '1';
	const pins = update ? {} : JSON.parse(require('fs').readFileSync(pinsPath, 'utf8'));
	const crypto = require('crypto');
	const cw = 64, ch = 48;
	const inputs = [];
	for (const [label, Carrier, max] of [['u8', Uint8Array, 255], ['u16', Uint16Array, 65535]]) {
		for (const channels of [1, 3]) {
			const samples = new Carrier(cw * ch * channels);
			for (let y = 0, i = 0; y < ch; y++) {
				for (let x = 0; x < cw; x++) {
					for (let c = 0; c < channels; c++, i++) {
						samples[i] = Math.round(max * (((x * (c + 1) * 7 + y * 13) % 97) / 96));
					}
				}
			}
			inputs.push([`${label} ${channels === 1 ? 'grey' : 'rgb'}`, samples, channels, max]);
		}
	}
	let pinned = 0;
	for (const name of ['none', ...COLORMAP_NAMES]) {
		for (const [label, samples, channels, max] of inputs) {
			for (const [mode, normalization] of [
				['manual', { min: max * 0.1, max: max * 0.8, autoNormalize: false, gammaMode: false }],
				['auto', { min: 0, max: 1, autoNormalize: true, gammaMode: false }],
			]) {
				const settings = { normalization, gamma: { in: 1, out: 1 }, brightness: { offset: 0 }, displayColormap: name };
				const stats = ImageStatsCalculator.calculateIntegerStats(samples, cw, ch, channels);
				const out = ImageRenderer.render(samples, cw, ch, channels, false, stats, settings, {});
				const hash = crypto.createHash('sha256').update(out.data).digest('hex').slice(0, 24);
				const key = `${name} | ${label} | ${mode}`;
				if (update) { pins[key] = hash; } else { assert.strictEqual(hash, pins[key], `colormap bytes changed: ${key}`); }
				if (channels === 3) {
					// The colormap never changes an RGB render.
					const plain = ImageRenderer.render(samples, cw, ch, channels, false, stats, { ...settings, displayColormap: 'none' }, {});
					assert.ok(Buffer.from(out.data).equals(Buffer.from(plain.data)), `${key}: RGB is drawn without the colormap`);
				}
				pinned++;
			}
		}
	}
	if (update) {
		require('fs').writeFileSync(pinsPath, JSON.stringify(pins, null, '\t') + '\n');
		report(`Recorded ${pinned} colormap render pins in ${pinsPath}`);
	} else {
		assert.strictEqual(Object.keys(pins).length, pinned, 'every pinned colormap render was checked');
		report(`Colormap renders: ${pinned} pinned outputs unchanged`);
	}
}

main().catch(error => { console.error(error); process.exit(1); });
