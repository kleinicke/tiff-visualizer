/**
 * A decode worker's failure is the answer about the file. The page must not
 * run the same decoder again on its own thread, which froze the viewer: after
 * the time limit it repeated the whole decode there. Only a worker or module
 * that never tried the file, and formats whose decoder on the page is another
 * library, still use the page.
 *
 * Run with: node test/decode-failure-test.js (after `npm run compile:quick`)
 */
const assert = require('node:assert/strict');

async function main() {
	const { DecodeWorkerClient, DECODE_TIMEOUT_MS } = await import('../out/media/modules/decode-worker-client.js');
	const { CodecModuleError, DecoderUnavailableError, decodeFailure } = await import('../out/media/modules/decode-failure.js');

	assert.equal(decodeFailure('Truncated FITS image data'), 'refused', 'Rust reports errors as strings');
	assert.equal(decodeFailure(new WebAssembly.RuntimeError('unreachable')), 'crashed');
	assert.equal(decodeFailure(new Error('unreachable', { cause: new WebAssembly.RuntimeError('unreachable') })), 'crashed');
	assert.equal(decodeFailure(new RangeError('Array buffer allocation failed')), 'crashed');
	assert.equal(decodeFailure(new RangeError('Offset is outside the bounds of the DataView')), 'refused');
	assert.equal(decodeFailure(new DecoderUnavailableError('not loaded')), undefined);
	assert.equal(decodeFailure('[external-codec:LERC] missing'), undefined);
	assert.equal(decodeFailure(new CodecModuleError('LERC data is damaged')), 'refused');

	// One client over a fake worker; `replies` answers each decode in turn, and
	// a null reply leaves it hanging.
	const realFetch = globalThis.fetch;
	const run = async (format, replies, { afterEarlierDecode = false } = {}) => {
		const client = new DecodeWorkerClient('decodeWorker.bundle.js', false);
		let decodes = 0, starts = 0, terminated = 0, local = 0;
		client.start = async () => {
			if (client._worker) return;
			starts++;
			client._caps = { tiff: true, tiffWasm: true };
			client._ready = true;
			client._worker = {
				postMessage({ id }) {
					const reply = replies[decodes++];
					if (reply) queueMicrotask(() => client._onMessage({ id, ...reply }));
				},
				terminate() { terminated++; },
			};
		};
		await client.start();
		if (afterEarlierDecode) client._answered = 1;
		globalThis.fetch = async () => new Response(new Uint8Array(8));
		let result, error;
		try { result = await DecodeWorkerClient.decodeWithFallback(client, format, new ArrayBuffer(8), 'src', undefined, () => { local++; return 'local'; }); }
		catch (caught) { error = caught.message; }
		return { result, error, decodes, starts, terminated, local };
	};

	const refused = await run('fits', [{ ok: false, error: 'Truncated FITS image data', reason: 'refused' }]);
	assert.deepEqual([refused.error, refused.local, refused.decodes], ['Truncated FITS image data', 0, 1], 'a refusal is final');

	const crashed = await run('fits', [{ ok: false, error: 'unreachable', reason: 'crashed', retireWorker: true }]);
	assert.match(crashed.error, /stopped unexpectedly.*\(unreachable\)/);
	assert.deepEqual([crashed.local, crashed.decodes], [0, 1], 'a crash in a fresh worker is final');

	const worn = await run('fits', [{ ok: false, error: 'unreachable', reason: 'crashed', retireWorker: true }, { ok: true, result: 'worker' }],
		{ afterEarlierDecode: true });
	assert.deepEqual([worn.result, worn.local, worn.terminated], ['worker', 0, 1], 'a crash after earlier files is tried once in a new worker');

	const realSetTimeout = globalThis.setTimeout;
	const limits = [];
	globalThis.setTimeout = (callback, ms, ...args) => {
		if (ms >= 10_000) limits.push(ms);
		return realSetTimeout(callback, ms === DECODE_TIMEOUT_MS ? 5 : ms, ...args);
	};
	try {
		for (const format of ['fits', 'png16']) {
			const hung = await run(format, [null]);
			assert.match(hung.error, /longer than 5 minutes/);
			assert.deepEqual([hung.local, hung.terminated], [0, 1], `${format}: a decode that hits the limit is stopped, not repeated`);
		}
	} finally { globalThis.setTimeout = realSetTimeout; }
	assert.ok(limits.length && limits.every(ms => ms === DECODE_TIMEOUT_MS), 'nothing gives up on a slow decode earlier');

	const refusedPng = await run('png16', [{ ok: false, error: 'bad chunk', reason: 'refused' }]);
	assert.deepEqual([refusedPng.result, refusedPng.local], ['local', 1], 'PNG has another decoder on the page');
	const codecExr = await run('exr', [{ ok: false, error: 'damaged codestream', reason: 'refused', codecModule: true }]);
	assert.deepEqual([codecExr.error, codecExr.local], ['damaged codestream', 0], 'which does not have the codec module\'s codecs');
	const missing = await run('fits', [{ ok: false, error: 'the Rust/WASM decoder failed to initialize' }]);
	assert.deepEqual([missing.result, missing.local], ['local', 1], 'a decoder that never saw the file leaves it to the page');

	globalThis.fetch = realFetch;
	console.log('✅ a failed worker decode is reported, not repeated on the page');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
