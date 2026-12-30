/** Exercise the host without Fetch, Response or global Web Crypto, as in VS Code 1.80. */
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { buildSync } = require('esbuild');

function loadHost() {
	const source = [
		'export { fetchImage } from "./src/imagePreview/imageRequest";',
		'export { fetchRemoteRange } from "./src/imagePreview/remoteRange";',
		'export { probeImageHeader } from "./src/util/imageFormatSniffer";',
		'export { downloadPath } from "./src/util/urlDownloads";',
	].join('\n');
	const { outputFiles } = buildSync({
		stdin: { contents: source, resolveDir: process.cwd() },
		bundle: true, platform: 'node', format: 'cjs', write: false,
	});
	const mod = { exports: {} };
	const load = new Function('module', 'exports', 'require', 'fetch', 'Response', 'crypto', 'globalThis', outputFiles[0].text);
	load(mod, mod.exports, require, undefined, undefined, undefined, {});
	return mod.exports;
}

async function main() {
	const { fetchImage, fetchRemoteRange, probeImageHeader, downloadPath } = loadHost();
	const address = 'https://example.org/scan';
	const digest = require('node:crypto').createHash('sha256').update(address).digest('hex');
	assert.deepEqual(await downloadPath(address, 'a.tif'), [digest.slice(0, 12), 'a.tif']);
	const bytes = Buffer.alloc(8192, 0x20);
	bytes.set([0x49, 0x49, 42, 0]);
	let downloads = 0;
	const server = http.createServer((request, response) => {
		switch (request.url) {
			case '/once':
				if (++downloads > 1) { response.writeHead(410).end(); break; }
				response.end(bytes);
				break;
			case '/redirect': response.writeHead(302, { Location: './file' }).end(); break;
			case '/file': {
				const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
				response.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` });
				response.end(bytes.subarray(+start, +end + 1));
				break;
			}
			case '/stream': response.writeHead(200).write(bytes); break;
			case '/encoded': response.writeHead(206, { 'Content-Encoding': 'gzip' }).write(bytes); break;
			case '/credentials': response.writeHead(302, { Location: 'https://name:password@example.invalid' }).end(); break;
			case '/invalid': response.writeHead(307, { Location: 'file:///not-an-image' }).end(); break;
			default: response.writeHead(503, { 'Retry-After': '8' }).end();
		}
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const base = 'http://127.0.0.1:' + server.address().port;
	const stop = AbortSignal.timeout(6000);
	try {
		const full = await probeImageHeader(fetchImage, base + '/once', stop, { keepFullResponse: true });
		assert.equal(full.supportsRanges, false);
		assert.deepEqual(Buffer.from(await full.fullResponse.arrayBuffer()), bytes);
		assert.equal(downloads, 1);
		const probe = await probeImageHeader(fetchImage, base + '/redirect', stop);
		assert.equal(probe.format.hint, 'tiff');
		assert.equal(probe.supportsRanges, true);
		const range = await fetchRemoteRange(base + '/redirect', 2, 3, stop);
		assert.equal(range.contentRange, 'bytes 2-4/8192');
		assert.deepEqual([...range.bytes], [42, 0, 32]);
		assert.equal((await fetchRemoteRange(base + '/busy', 0, 4, stop)).retryAfter, '8');
		assert.match((await fetchRemoteRange(base + '/invalid', 0, 4, stop)).error, /HTTP/);
		assert.match((await fetchRemoteRange(base + '/credentials', 0, 4, stop)).error, /credentials/);
		assert.match((await fetchRemoteRange(base + '/encoded', 0, 4, stop)).error, /compression/);
		// The stream never ends. A prefix probe and an ignored range must
		// release it without waiting for the rest of the response.
		assert.equal((await probeImageHeader(fetchImage, base + '/stream', stop)).format.hint, 'tiff');
		assert.equal((await fetchRemoteRange(base + '/stream', 0, 4, stop)).status, 200);
		const controller = new AbortController();
		const open = await probeImageHeader(fetchImage, base + '/stream', controller.signal, { keepFullResponse: true });
		const reading = open.fullResponse.arrayBuffer();
		controller.abort();
		await assert.rejects(reading, /abort|reset/i);
	} finally {
		server.close();
		server.closeAllConnections();
	}
	console.log('Legacy desktop URL downloads, ranges and cancellation passed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
