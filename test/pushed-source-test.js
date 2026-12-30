/**
 * Collection switches read a local file through `media/modules/pushed-source.ts`:
 * the host offers it with `switchToImage`, the viewer requests it when a
 * processor reads the source, and the host posts `sourceChunk` messages. The
 * receiver must assemble the exact bytes, ignore chunks of a replaced push,
 * fail on an error chunk, give way to a newer switch or an aborted load, and
 * ask again from the first missing byte when the chunks stop.
 */
const assert = require('node:assert/strict');

async function main() {
	global.window = new EventTarget();
	const { setPushedSourceChannel, offerPushedSource, takePushedSource, readPushedRegion } = await import('../out/media/modules/pushed-source.js');
	const requests = [];
	setPushedSourceChannel({ postMessage: message => requests.push(message) });
	const post = data => window.dispatchEvent(new MessageEvent('message', { data }));
	{
		const rect = { x: 5, y: 7, width: 2, height: 1 };
		const pending = readPushedRegion('raw', rect);
		const { id } = requests.pop();
		const bytes = new Uint8Array(Float32Array.of(-0, NaN).buffer);
		post({ type: 'rawRegion', token: 'old', id, bytes: new Uint8Array(8) });
		post({ type: 'rawRegion', token: 'raw', id, bytes });
		assert.deepEqual(await pending, Float32Array.of(-0, NaN));
		for (const bits of [8, 16]) {
			const samples = readPushedRegion('raw', rect, undefined, bits);
			const values = bits === 8 ? [9, 255] : [9, 0, 255, 255];
			const bytes = Uint8Array.of(0, ...values).subarray(1);
			post({ type: 'rawRegion', token: 'raw', id: requests.pop().id, bytes });
			assert.deepEqual(await samples, Float32Array.of(9, 2 ** bits - 1));
		}
		const controller = new AbortController();
		const cancelled = readPushedRegion('raw', rect, controller.signal);
		controller.abort();
		assert.equal(await cancelled, null);
		requests.pop();
		const short = readPushedRegion('raw', rect);
		post({ type: 'rawRegion', token: 'raw', id: requests.pop().id, bytes: bytes.subarray(0, 4) });
		assert.equal(await short, null);
	}
	const file = Uint8Array.from({ length: 100 }, (_, i) => (i * 37) & 0xff);
	const chunk = (token, offset, end) => ({ type: 'sourceChunk', token, offset, bytes: file.slice(offset, end) });

	{
		// A TIFF offered for a collection switch can start decoding after its
		// header arrives. It need not receive a full raster at all.
		const { takePushedTiffStream } = await import('../out/media/modules/pushed-source.js');
		offerPushedSource('image', 'large', 512 * 1024 * 1024);
		const large = takePushedTiffStream('image', 1);
		assert.deepEqual(requests.pop(), { type: 'sourceRequest', token: 'large', offset: 0, allowPreview: true });
		assert.equal(large.stream.bytes, null);
		const waiting = large.stream.whenAvailable(16);
		const preview = { head: Uint8Array.of(1), pixels: Uint8Array.of(8), min: 1, max: 10 };
		post({ type: 'sourceChunk', token: 'large', offset: 0, rawPreview: preview });
		await waiting;
		assert.equal((await large.done).byteLength, 0);
		assert.equal(large.stream.bytes, null);
		assert.deepEqual(large.stream.rawPreview, { ...preview, token: 'large' });
		await large.stream.whenAvailable(64);

		offerPushedSource('image', 'fallback', 100);
		assert.equal(takePushedTiffStream('image', 101), null);
		const read = takePushedTiffStream('image', 100);
		requests.pop();
		const header = read.stream.whenAvailable(16);
		post(chunk('fallback', 0, 40));
		await header;
		assert.equal(read.stream.received, 40);
		assert.deepEqual(read.stream.bytes.slice(0, 40), file.slice(0, 40));
		// A late preview cannot replace the beginning of a whole-file read.
		post({ type: 'sourceChunk', token: 'fallback', offset: 0, rawPreview: preview });
		post(chunk('fallback', 40, 100));
		assert.equal(read.stream.rawPreview, undefined);
		const whole = await read.done;
		assert.equal(whole, read.stream.bytes.buffer);
		assert.deepEqual(new Uint8Array(whole), file);

		// In-place rewrites can be detected only after earlier strips
		// reached the pool. Reject the remaining waiters and the whole read.
		offerPushedSource('image', 'changed', 100);
		const changing = takePushedTiffStream('image', 1);
		requests.pop();
		post(chunk('changed', 0, 40));
		await changing.stream.whenAvailable(16);
		const refused = [changing.stream.whenAvailable(90), changing.done].map(p => assert.rejects(p, /changed/));
		post({ type: 'sourceChunk', token: 'changed', offset: 40, error: 'the file changed while it was read' });
		await Promise.all(refused);
		await assert.rejects(changing.stream.whenAvailable(1), /changed/);
		assert.equal(takePushedSource('image'), null, 'the fallback read cannot pick up the rejected offer');

		offerPushedSource('old', 'old-tiff', 100);
		const replaced = takePushedTiffStream('old', 1);
		requests.pop();
		const rejected = [
			replaced.stream.whenAvailable(16), replaced.stream.whenAvailable(80), replaced.done,
		].map(promise => assert.rejects(promise, { name: 'AbortError' }));
		offerPushedSource('instead', 'new-tiff', 100, 1, true);
		await Promise.all(rejected);
		await assert.rejects(replaced.stream.whenAvailable(1), { name: 'AbortError' });
		assert.equal(takePushedTiffStream('instead', 1), null);
	}
	assert.equal(takePushedSource('a'), null, 'nothing offered');
	offerPushedSource('a', 't1', 100);
	assert.equal(takePushedSource('b'), null, 'offered for another image');

	// Assembles in order; a stale chunk is ignored.
	const first = takePushedSource('a');
	assert.deepEqual(requests.pop(), { type: 'sourceRequest', token: 't1', offset: 0 });
	assert.equal(takePushedSource('a'), null, 'an offer is taken once');
	const copied = chunk('t1', 0, 40);
	post(copied);
	if (typeof ArrayBuffer.prototype.transfer === 'function') {
		assert.equal(copied.bytes.byteLength, 0, 'release a chunk once copied');
	}
	post(chunk('t1', 0, 40));
	post(chunk('other', 40, 100));
	post(chunk('t1', 40, 100));
	assert.ok(Buffer.from(await first).equals(Buffer.from(file)), 'assembled bytes');

	// A complete chunk needs no assembly copy. A view into a larger
	// allocation must never expose bytes outside the file.
	for (const bytes of [file.slice(), new Uint8Array(102).subarray(1, 101)]) {
		bytes.set(file);
		offerPushedSource('a', 'complete', file.length);
		const pending = takePushedSource('a');
		post({ type: 'sourceChunk', token: 'complete', offset: 0, bytes });
		const source = await pending;
		assert.deepEqual(new Uint8Array(source), file);
		assert.equal(source === bytes.buffer, bytes.byteOffset === 0);
	}

	// A chunk can be a view into a larger allocation. Keep other
	// bytes in the allocation alive, even for a multi-piece push.
	const shared = file.slice();
	offerPushedSource('a', 'slices', 100);
	const sliced = takePushedSource('a');
	post({ type: 'sourceChunk', token: 'slices', offset: 0, bytes: shared.subarray(0, 30) });
	post({ type: 'sourceChunk', token: 'slices', offset: 30, bytes: shared.subarray(30) });
	assert.deepEqual(new Uint8Array(await sliced), file);
	assert.deepEqual(shared, file);

	// A full view can also be backed by memory the engine does not let us detach.
	const memory = new Uint8Array(new WebAssembly.Memory({ initial: 1 }).buffer);
	memory[10] = 90;
	offerPushedSource('a', 'fixed', memory.length + 1);
	const fixed = takePushedSource('a');
	post({ type: 'sourceChunk', token: 'fixed', offset: 0, bytes: memory });
	post({ type: 'sourceChunk', token: 'fixed', offset: memory.length, bytes: Uint8Array.of(7) });
	const assembled = new Uint8Array(await fixed);
	assert.equal(assembled[10], 90);
	assert.equal(assembled.at(-1), 7);

	for (const bytes of [undefined, new Uint8Array()]) {
		offerPushedSource('a', 'empty', 100);
		const empty = takePushedSource('a');
		post({ type: 'sourceChunk', token: 'empty', offset: 0, bytes });
		await assert.rejects(empty, /invalid.*chunk/i);
	}

	// An error chunk rejects.
	offerPushedSource('a', 't2', 100);
	const failing = takePushedSource('a');
	post({ type: 'sourceChunk', token: 't2', offset: 0, error: 'the file shrank' });
	await assert.rejects(failing, /shrank/);

	// A newer switch cancels the request in flight, and so does an aborted load.
	offerPushedSource('a', 't3', 100);
	const replaced = takePushedSource('a');
	offerPushedSource('b', 't4', 100);
	await assert.rejects(replaced, error => error.name === 'AbortError');
	const controller = new AbortController();
	const aborted = takePushedSource('b', controller.signal);
	controller.abort();
	await assert.rejects(aborted, error => error.name === 'AbortError');

	// Stalled chunks are requested again from the first missing byte.
	offerPushedSource('c', 't5', 100);
	requests.length = 0;
	const resumed = takePushedSource('c');
	post(chunk('t5', 0, 30));
	await new Promise(resolve => setTimeout(resolve, 5200));
	assert.deepEqual(requests.at(-1), { type: 'sourceRequest', token: 't5', offset: 30 }, 'resumes at the first missing byte');
	post(chunk('t5', 30, 100));
	assert.ok(Buffer.from(await resumed).equals(Buffer.from(file)), 'resumed bytes');

	// Prefetch: requested only when started, kept for the switch to that file
	// even when the next prefetch offer arrives before the switch reads it.
	const { offerPrefetch, startPrefetch } = await import('../out/media/modules/pushed-source.js');
	requests.length = 0;
	// A user can navigate before the first frame triggers prefetch.
	offerPrefetch('immediate', 'old', 100, 7);
	offerPushedSource('immediate', 'new', 100, 7);
	const immediate = takePushedSource('immediate');
	assert.deepEqual(requests.pop(), { type: 'sourceRequest', token: 'new', offset: 0 });
	post(chunk('new', 0, 100));
	assert.deepEqual(new Uint8Array(await immediate), file);

	offerPrefetch('next', 'p1', 100, 7);
	assert.equal(requests.length, 0, 'a prefetch waits for startPrefetch');
	startPrefetch();
	assert.deepEqual(requests.pop(), { type: 'sourceRequest', token: 'p1', offset: 0 });
	post(chunk('p1', 0, 100));
	offerPushedSource('next', 'switch-token', 100, 7);
	offerPrefetch('after', 'p2', 100, 7);
	const prefetched = takePushedSource('next');
	assert.ok(prefetched, 'the switch reads the prefetch');
	assert.ok(Buffer.from(await prefetched).equals(Buffer.from(file)), 'prefetched bytes');
	assert.equal(requests.length, 0, 'the switch requested nothing');
	// A changed file (other mtime) is requested afresh.
	startPrefetch();
	assert.equal(requests.pop()?.token, 'p2');
	post(chunk('p2', 0, 100));
	offerPushedSource('after', 'fresh', 100, 8);
	const fresh = takePushedSource('after');
	assert.deepEqual(requests.pop(), { type: 'sourceRequest', token: 'fresh', offset: 0 });
	post(chunk('fresh', 0, 100));
	assert.ok(Buffer.from(await fresh).equals(Buffer.from(file)));

	// Replaced in place with unchanged size and modified time. The host
	// also tracks the inode and change time of a local file.
	offerPrefetch('swap', 'old', 100, '1|2|100|1000|1001');
	startPrefetch();
	assert.equal(requests.pop()?.token, 'old');
	post(chunk('old', 0, 100));
	offerPushedSource('swap', 'new', 100, '1|3|100|1000|1002');
	const current = takePushedSource('swap');
	assert.equal(requests.pop()?.token, 'new');
	post(chunk('new', 0, 100));
	assert.deepEqual(new Uint8Array(await current), file);

	// A switch can abort while it is reading a prefetch, too. Its
	// listener and retry timer must be gone before the next switch.
	for (const alreadyAborted of [false, true]) {
		const signal = new AbortController();
		offerPrefetch('pending', 'loading', 100, 8);
		startPrefetch();
		assert.equal(requests.pop()?.token, 'loading');
		post(chunk('loading', 0, 30));
		offerPushedSource('pending', 'switched', 100, 8);
		if (alreadyAborted) signal.abort();
		const pending = takePushedSource('pending', signal.signal);
		if (!alreadyAborted) signal.abort();
		post(chunk('loading', 30, 100));
		await assert.rejects(pending, error => error.name === 'AbortError');
	}

	// Byte ranges (a PSD's layer section) of the current image, or of the
	// page's first image, whose token the bootstrap names.
	const { pushSourceRange } = await import('../out/media/modules/pushed-source.js');
	{
		const rangeChunk = (token, id, offset, end) => ({ type: 'sourceRangeChunk', token, id, offset, bytes: file.slice(offset, end) });
		const taken = [];
		const take = bytes => taken.push(...bytes);
		assert.equal(pushSourceRange('first', 100, 10, 50, take), null, 'no push offered');
		global.__tiffVisualizerDecoderWarmup = { imageSourceUri: 'first', pushToken: 'page', pushedBytes: 100 };
		assert.equal(pushSourceRange('first', 99, 10, 50, take), null, 'another size reads otherwise');
		requests.length = 0;
		const range = pushSourceRange('first', 100, 10, 50, take);
		const request = requests.pop();
		assert.deepEqual({ ...request, id: 0 }, { type: 'sourceRangeRequest', token: 'page', id: 0, offset: 10, length: 50 });
		post(rangeChunk('page', request.id + 1, 10, 30));
		post(rangeChunk('page', request.id, 10, 30));
		post(rangeChunk('other', request.id, 30, 60));
		post(rangeChunk('page', request.id, 30, 60));
		await range;
		assert.deepEqual(taken, [...file.subarray(10, 60)], 'chunks of this request, in order');

		offerPushedSource('switched', 'sw', 100);
		const failing = pushSourceRange('switched', 100, 0, 100, take);
		const { id } = requests.pop();
		post({ type: 'sourceRangeChunk', token: 'sw', id, offset: 0, error: 'the file changed' });
		await assert.rejects(failing, /changed/);

		const skipped = pushSourceRange('switched', 100, 0, 100, take);
		const skippedId = requests.pop().id;
		post(rangeChunk('sw', skippedId, 20, 40));
		await assert.rejects(skipped, /order/);
		assert.deepEqual(requests.pop(), { type: 'sourceRangeCancel', token: 'sw', id: skippedId });

		const controller = new AbortController();
		const aborted = pushSourceRange('switched', 100, 0, 100, take, controller.signal);
		const abortedId = requests.pop().id;
		controller.abort();
		await assert.rejects(aborted, error => error.name === 'AbortError');
		assert.deepEqual(requests.pop(), { type: 'sourceRangeCancel', token: 'sw', id: abortedId });
		delete global.__tiffVisualizerDecoderWarmup;
	}

	// A local multipage TIFF has an offer for individual pages only.
	{
		const { offeredRangeSize, isSourceOffered } = await import('../out/media/modules/pushed-source.js');
		const { FileByteSource, TiffRasterReadError } = await import('../out/media/modules/tiff-byte-source.js');
		const length = 16 * 1024 * 1024, size = 2 * length + 4096;
		const source = new FileByteSource('stack', size);
		let reads = 0;
		source.read = async (start, count) => {
			assert.deepEqual([start, count], [4096, length]);
			reads++;
			return new ArrayBuffer(count);
		};
		offerPushedSource('stack', 'pages', size, 1, true);
		assert.equal(offeredRangeSize('stack'), size);
		assert.equal(offeredRangeSize('other'), undefined);
		assert.equal(isSourceOffered('stack'), false);
		assert.equal(takePushedSource('stack'), null);
		assert.equal(source.pushRaster(4096, 1024), null, 'small page uses the ordinary range reader');
		const controller = new AbortController();
		const aborted = source.pushRaster(4096, length, controller.signal);
		const first = requests.pop();
		assert.equal(source.pushRaster(4096, length), null, 'two pushes would cancel each other');
		controller.abort();
		await assert.rejects(aborted, { name: 'AbortError' });
		assert.equal(requests.pop().type, 'sourceRangeCancel');

		const page = source.pushRaster(4096, length);
		const request = requests.pop();
		assert.deepEqual({ ...request, id: 0 }, { type: 'sourceRangeRequest', token: 'pages', id: 0, offset: 4096, length });
		const chunk = (id, offset, bytes) => post({ type: 'sourceRangeChunk', token: 'pages', id, offset, bytes });
		chunk(first.id, 4096, Uint8Array.of(99));
		chunk(request.id, 4096, Uint8Array.of(5, 6));
		const tail = new Uint8Array(length - 2);
		tail[tail.length - 1] = 7;
		chunk(request.id, 4098, tail);
		const result = new Uint8Array(await page);
		assert.deepEqual([result.length, result[0], result[1], result[length - 1]], [length, 5, 6, 7]);

		const error = (id, expired) => post({ type: 'sourceRangeChunk', token: 'pages', id, offset: 4096, expired, error: 'unavailable' });
		const changed = source.pushRaster(4096, length);
		error(requests.pop().id, false);
		await assert.rejects(changed, TiffRasterReadError);
		const partial = source.pushRaster(4096, length);
		const current = requests.pop();
		chunk(current.id, 4096, Uint8Array.of(1));
		error(current.id, true);
		await assert.rejects(partial, TiffRasterReadError);
		assert.equal(reads, 0, 'a page must not mix two revisions');

		const missing = source.pushRaster(4096, length);
		error(requests.pop().id, true);
		assert.equal((await missing).byteLength, length);
		assert.equal(reads, 1, 'a token evicted before the first byte retries only the page');
		assert.equal(source.pushRaster(4096, length), null, 'do not reuse an evicted token');
		await source.close();
	}

	console.log('Pushed source: assembles, ignores stale chunks, fails on errors, yields to newer switches and aborts, resumes after a stall; prefetches serve their switch; byte ranges arrive in order or fail');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
