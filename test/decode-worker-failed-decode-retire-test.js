/**
 * WASM memory never shrinks. A corrupt file can make a decoder reserve a
 * large output buffer before it fails, and the worker would keep that heap for
 * every later file. The decode worker therefore asks to be retired when a
 * failed decode grew its WASM memory substantially, and only then.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { Worker } = require('node:worker_threads');

function startWorker(bundle = 'media/decodeWorker.bundle.js') {
	const source = `import { parentPort } from 'node:worker_threads';
		globalThis.self = { postMessage: (data, transfer) => parentPort.postMessage(data, transfer) };
		${fs.readFileSync(bundle, 'utf8')}
		parentPort.on('message', data => self.onmessage({ data }));`;
	return new Worker(new URL('data:text/javascript;base64,' + Buffer.from(source).toString('base64')));
}

function request(worker, message, transfer) {
	return new Promise((resolve, reject) => {
		const onMessage = data => {
			const wanted = message.type === 'init' ? data?.type === 'ready' : data?.id === message.id;
			if (!wanted) { return; }
			worker.off('message', onMessage);
			worker.off('error', reject);
			resolve(data);
		};
		worker.on('message', onMessage);
		worker.once('error', reject);
		worker.postMessage(message, transfer);
	});
}

/** A 16-bit uncompressed TIFF whose one strip lies past the end of the file. */
function truncatedTiff(width, height) {
	const entries = [[256, 4, width], [257, 4, height], [258, 3, 16], [259, 3, 1], [262, 3, 1],
		[273, 4, 200], [277, 3, 1], [278, 4, height], [279, 4, width * height * 2]];
	const bytes = Buffer.alloc(260);
	bytes.write('II'); bytes.writeUInt16LE(42, 2); bytes.writeUInt32LE(8, 4); bytes.writeUInt16LE(entries.length, 8);
	entries.forEach(([tag, type, value], i) => {
		const at = 10 + i * 12;
		bytes.writeUInt16LE(tag, at); bytes.writeUInt16LE(type, at + 2); bytes.writeUInt32LE(1, at + 4);
		if (type === 3) { bytes.writeUInt16LE(value, at + 8); } else { bytes.writeUInt32LE(value, at + 8); }
	});
	return bytes;
}

function pngChunk(type, data) {
	const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type), data]);
	const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body));
	return Buffer.concat([length, body, crc]);
}

/** A 16-bit grey PNG whose image data holds two rows of the declared height. */
function truncatedPng(width, height) {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 16;
	const row = Buffer.alloc(1 + width * 2);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
		pngChunk('IDAT', zlib.deflateSync(Buffer.concat([row, row]))), pngChunk('IEND', Buffer.alloc(0))]);
}

async function checkPngWorker(module) {
	const worker = startWorker('media/pngDecodeWorker.bundle.js');
	try {
		await request(worker, { type: 'init', tiffWasmModule: module });
		let id = 1;
		const decode = async bytes => {
			const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
			return request(worker, { id: id++, format: 'png16', buffer }, [buffer]);
		};
		assert.equal((await decode(truncatedPng(64, 64))).retireWorker, false, 'a small failed PNG keeps its worker');
		const large = await decode(truncatedPng(8192, 8192));
		assert.equal(large.ok, false);
		assert.equal(large.retireWorker, true, 'a failed PNG that grew WASM memory retires its worker');
	} finally {
		await worker.terminate();
	}
}

async function main() {
	const worker = startWorker();
	try {
		const module = await WebAssembly.compile(fs.readFileSync('media/wasm/tiff-wasm.wasm'));
		const ready = await request(worker, { type: 'init', tiffWasmModule: module });
		assert.equal(ready.caps?.tiffWasm, true, 'decode worker booted without WASM');
		let id = 1;
		const decode = async bytes => {
			const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length);
			return request(worker, { id: id++, format: 'tiff', buffer, options: {} }, [buffer]);
		};
		const small = await decode(truncatedTiff(64, 64));
		assert.equal(small.ok, false);
		assert.equal(small.retireWorker, false, 'a small failed decode keeps its worker');
		// 8192 x 8192 x 16 bit: the decoder reserves 128 MB before the strip read fails.
		const large = await decode(truncatedTiff(8192, 8192));
		assert.equal(large.ok, false);
		assert.equal(large.retireWorker, true, 'a failed decode that grew WASM memory retires its worker');
		// Memory that is already there does not count again.
		const again = await decode(truncatedTiff(8192, 8192));
		assert.equal(again.retireWorker, false, 'only growth during the failed decode counts');
		await checkPngWorker(module);
		console.log('Failed-decode retirement: large WASM growth retires the decode and PNG workers; small failures do not.');
	} finally {
		await worker.terminate();
	}
}

main().catch(error => { console.error(error); process.exit(1); });
