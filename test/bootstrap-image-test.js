/**
 * The VS Code bootstrap paints the first image natively; processors adopt
 * that <img> through `bootstrapImageFor`. The host's URI encodes the `+` of
 * `file+.vscode-resource.vscode-cdn.net` while `img.src` is normalized, so
 * the two must be compared as URLs. Adoption is one-shot.
 */
const assert = require('node:assert/strict');

async function main() {
	globalThis.HTMLImageElement = class { constructor(src) { this.src = new URL(src).href; this.currentSrc = this.src; } };
	globalThis.document = { baseURI: 'https://webview.invalid/index.html' };
	const { bootstrapImageFor } = await import('../out/media/modules/bootstrap-image.js');

	const hostUri = 'https://file%2B.vscode-resource.vscode-cdn.net/Users/me/images/a%20b.png';
	const image = new HTMLImageElement(hostUri);
	assert.notEqual(image.src, hostUri, 'the DOM normalizes the host URI');
	globalThis.__tiffVisualizerBootstrap = { nativeImage: image };

	assert.equal(bootstrapImageFor('https://file%2B.vscode-resource.vscode-cdn.net/Users/me/images/other.png'), null, 'another file');
	assert.equal(globalThis.__tiffVisualizerBootstrap.nativeImage, image, 'a miss keeps the image');
	assert.equal(bootstrapImageFor(hostUri), image, 'the encoded host URI matches');
	assert.equal(globalThis.__tiffVisualizerBootstrap.nativeImage, null, 'taken once');
	assert.equal(bootstrapImageFor(hostUri), null, 'a later load of the same file decodes normally');

	delete globalThis.__tiffVisualizerBootstrap;
	assert.equal(bootstrapImageFor(hostUri), null, 'no bootstrap');
	// Do not retry an abandoned PNG fetch via a second native image. An
	// older image's delayed load event must not publish metadata either.
	const { PngProcessor } = await import('../out/media/modules/png-processor.js');
	const { pngNeedsWorker } = await import('../out/media/modules/png-header.js');
	const { selectFile } = await import('../out/media/modules/selected-file.js');
	const fs = require('node:fs');
	const path = require('node:path');
	const pngHeader = fs.readFileSync(path.resolve(__dirname, '../test-samples/png_u16_gray.png')).subarray(0, 29);
	assert.equal(pngNeedsWorker(pngHeader), true);
	assert.equal(pngNeedsWorker(pngHeader.subarray(0, 28)), false);
	const header = Uint8Array.from(pngHeader);
	for (const bits of [1, 2, 4, 8, 12, 16]) {
		header[24] = bits;
		assert.equal(pngNeedsWorker(header), [1, 2, 4, 16].includes(bits));
	}
	header[12] = 0;
	assert.equal(pngNeedsWorker(header), false);
	const blob = 'blob:https://viewer.invalid/early';
	// Use a pending read to distinguish overlapping the boot from waiting
	// for the bytes first. No worker should start for a plain 8-bit image.
	for (const bits of [8, 16]) {
		const prefix = Uint8Array.from(pngHeader);
		prefix[24] = bits;
		const sample = new PngProcessor({ settings: {} }, { postMessage() {} });
		const controller = new AbortController();
		sample.loadSignal = controller.signal;
		let started = false;
		sample.decodeWorker = { async start() { started = true; } };
		selectFile(blob, new File([prefix], 'image.png'), undefined, undefined, prefix);
		let release;
		globalThis.__tiffVisualizerDecoderWarmup = {
			imageSourceUri: blob, imageBufferPromise: new Promise(resolve => { release = resolve; }),
		};
		const loading = sample.load(blob);
		assert.equal(started, bits === 16);
		controller.abort();
		release(prefix.buffer);
		await assert.rejects(loading, { name: 'AbortError' });
		delete globalThis.__tiffVisualizerDecoderWarmup;
		selectFile();
	}
	const messages = [];
	const processor = new PngProcessor({ settings: {} }, { postMessage: m => messages.push(m) });
	const aborted = new AbortController();
	processor.loadSignal = aborted.signal;
	globalThis.__tiffVisualizerDecoderWarmup = {
		imageSourceUri: hostUri, imageBufferPromise: Promise.resolve(new ArrayBuffer(16)),
	};
	const pending = processor.load(hostUri);
	aborted.abort();
	await assert.rejects(pending, { name: 'AbortError' });
	delete globalThis.__tiffVisualizerDecoderWarmup;

	const next = new AbortController();
	processor.loadSignal = next.signal;
	let loading;
	globalThis.Image = class extends EventTarget {
		constructor() { super(); loading = this; }
		removeAttribute(name) { delete this[name]; }
	};
	document.createElement = () => ({ classList: { add() {} }, getContext: () => ({}) });
	// A JPEG's frame header is read first; a baseline header keeps the native path.
	const nativeFetch = globalThis.fetch;
	globalThis.fetch = async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
	const jpeg = processor.load('https://webview.invalid/sample.jpg');
	for (let turn = 0; turn < 100 && !loading; turn++) { await new Promise(resolve => setTimeout(resolve, 0)); }
	globalThis.fetch = nativeFetch;
	assert.ok(loading, 'the native image load started');
	next.abort();
	loading.dispatchEvent(new Event('load'));
	await assert.rejects(jpeg, { name: 'AbortError' });
	assert.equal(loading.src, undefined);
	assert.equal(messages.length, 0);
	processor._postFormatInfo(32, 24, 3, 8, 'JPEG');
	assert.equal(messages[0].value.compression, 'JPEG');
	processor._postFormatInfo(32, 24, 3, 8, 'PNG');
	assert.equal(messages[1].value.compression, 'Deflate');
	// Picking on an opaque grayscale PNG reads just the requested pixel.
	// An analysis followed by a display adjustment can share one full read.
	let reads = 0;
	const pixel = new Uint8ClampedArray([43, 43, 43, 255]);
	const full = { data: new Uint8ClampedArray([...pixel, ...pixel]), width: 2, height: 1 };
	const ctx = {
		drawImage() {}, clearRect() {},
		getImageData(x, y, w) { if (w === 1) return { data: pixel }; reads++; return full; },
	};
	document.createElement = () => ({ getContext: () => ctx });
	processor._lazyNativeReadback = { width: 2, height: 1, image, ctx, format: 'PNG', sourceChannels: 1 };
	const active = processor.activeImage;
	assert.equal(active.readPixel(1, 0, 2, 1), '43');
	processor.settingsManager.settings.normalizedFloatMode = true;
	assert.equal(active.readPixel(1, 0, 2, 1), (43 / 255).toPrecision(4));
	assert.equal(reads, 0);
	// Grey stays one channel, so a colormap has a scalar to colour.
	assert.deepEqual([active.raster.channels, [...active.raster.data]], [1, [43, 43]]);
	assert.equal(processor.rawForMetadata.sourceChannels, 1);
	assert.equal(active.readPixel(1, 0, 2, 1), (43 / 255).toPrecision(4));
	assert.equal(processor._ensureNativeSamples(), true);
	assert.equal(processor._lastRaw.data.length, 2);
	assert.equal(reads, 1);
	console.log('Bootstrap image: encoded host URIs match the normalized <img>, adopted once');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
