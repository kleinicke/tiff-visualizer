/**
 * Planning a large EXR the block path cannot take (PIZ, for one) retires the
 * decode worker to release the source it copied; its restart is only
 * scheduled. The full decode that follows must start the worker and decode
 * there, not find it missing and parse on the main thread (8.3 s instead of
 * 3.2 s for an 8k RGB half-float PIZ file, and without Rust's bounds checks).
 *
 * Run with: node test/exr-worker-restart-test.js (after `npm run compile:quick`)
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const moduleUrl = name => pathToFileURL(path.resolve('out/media/modules', `${name}.js`)).href;

async function main() {
	globalThis.document = { createElement: () => ({ getContext: () => null }) };
	globalThis.ImageData = class { constructor(w, h) { this.width = w; this.height = h; this.data = new Uint8ClampedArray(w * h * 4); } };
	const { DecodeWorkerClient } = await import(moduleUrl('decode-worker-client'));
	const { ExrProcessor } = await import(moduleUrl('exr-processor'));
	DecodeWorkerClient.takeSpeculativeDecode = async () => null;
	DecodeWorkerClient.fetchArrayBuffer = async () => new ArrayBuffer(1024);

	const calls = [];
	let ready = true;
	const worker = {
		start: async () => { calls.push('start'); ready = true; },
		whenBooting: () => null,
		canDecode: () => ready,
		// As DecodeWorkerClient: no worker, no decode.
		decode: (format, buffer) => !ready ? null : (async () => {
			calls.push(format);
			if (format === 'exr-zip-plan') {
				// Unsupported layout: the source comes back and the worker retires.
				ready = false;
				return { ok: true, result: { supported: false, source: buffer } };
			}
			return { ok: true, result: { width: 1, height: 1, data: new Float32Array([1, 2, 3]), channels: 3,
				displayedChannels: ['R', 'G', 'B'], channelNames: ['R', 'G', 'B'], stats: { min: 1, max: 3 },
				flipY: false, decodedWith: 'rust-exr-wasm (worker)', decodeTimings: [] } };
		})(),
	};
	const settings = { settings: { normalization: {} } };
	const processor = new ExrProcessor(settings, { postMessage() {} });
	processor.decodeWorker = worker;
	await processor.load('file:///piz.exr').catch(() => undefined);
	assert.deepEqual(calls.slice(0, 3), ['exr-zip-plan', 'start', 'exr'], `restarted, then decoded in the worker: ${calls.join(', ')}`);
	console.log('ok - an EXR the block planner declines still decodes in the restarted worker');
}

main().catch(error => { console.error(error); process.exit(1); });
