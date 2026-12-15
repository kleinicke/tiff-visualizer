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
}

main().catch(error => { console.error(error); process.exit(1); });
