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
	const jpeg = processor.load('https://webview.invalid/sample.jpg');
	next.abort();
	loading.dispatchEvent(new Event('load'));
	await assert.rejects(jpeg, { name: 'AbortError' });
	assert.equal(loading.src, undefined);
	assert.equal(messages.length, 0);
	processor._postFormatInfo(32, 24, 3, 8, 'JPEG');
	assert.equal(messages[0].value.compression, 'JPEG');
	processor._postFormatInfo(32, 24, 3, 8, 'PNG');
	assert.equal(messages[1].value.compression, 'Deflate');
	console.log('Bootstrap image: encoded host URIs match the normalized <img>, adopted once');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
