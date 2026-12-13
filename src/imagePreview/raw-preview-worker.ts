/// <reference path="../../media/types/vendor-assets.d.ts" />
/** Desktop-only, short-lived worker. Keep the full raw file out of webview IPC. */
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import init, * as wasm from '../../media/wasm/tiff-wasm.js';
import { nativeTiffLayout, sampleRawPreview } from '../../media/modules/native-tiff';
import { tiffFirstIfdPrefix } from '../../media/modules/tiff-stream-prefix';

async function preview(fd: number, size: number) {
	const before = fstatSync(fd);
	if (before.size !== size || !before.isFile()) { return null; }
	const read = (bytes: Uint8Array, start: number) => {
		let filled = 0;
		while (filled < bytes.length) {
			const n = readSync(fd, bytes, filled, bytes.length - filled, start + filled);
			if (!n) { throw new Error('Short raw TIFF read'); }
			filled += n;
		}
	};
	// Read just the header and a bounded self-contained IFD at either end.
	// Complex layouts keep the normal whole-file path.
	const bytes = new Uint8Array(Math.min(size, 1024 * 1024));
	read(bytes, 0);
	const prefix = await tiffFirstIfdPrefix({
		total: size, bytes, received: bytes.length, error: null, whenAvailable: async () => {},
	}, offset => {
		const tail = new Uint8Array(size - offset);
		read(tail, offset);
		return tail;
	});
	if (!prefix?.singleImage) { return null; }
	const head = prefix.metadata().slice();
	await init({ module_or_path: readFileSync(workerData.wasm) });
	const step = wasm.tiff_preview_reduction(head);
	if (!step) { return null; }
	const plan = wasm.tiff_float_strip_plan(head);
	let raw;
	try { raw = nativeTiffLayout(plan, size, 'bands'); }
	finally { plan?.free(); }
	if (raw?.Carrier !== Float32Array || raw.channels !== 1) { return null; }
	if (prefix.tailOffset) {
		if (raw.first < prefix.headerBytes || raw.first + raw.byteLength > prefix.tailOffset) { return null; }
	} else if (raw.first < prefix.needed) { return null; }
	const { width, height, first } = raw;
	let band = new Uint8Array(0);
	const { data, min, max } = await sampleRawPreview(wasm, width, height, step, (offset, length) => {
		if (band.length < length) { band = new Uint8Array(length); }
		const part = band.subarray(0, length);
		read(part, first + offset);
		return part;
	});
	const { mtimeMs, ctimeMs, ino, dev, size: length } = fstatSync(fd);
	if (mtimeMs !== before.mtimeMs || ctimeMs !== before.ctimeMs || size !== length) { return null; }
	return { layout: { mtimeMs, ctimeMs, ino, dev, size, first, width, height }, head, data, min, max };
}

async function run() {
	const fd = openSync(workerData.path, 'r');
	try {
		const result = await preview(fd, workerData.size);
		parentPort!.postMessage(result, result ? [result.data.buffer, result.head.buffer] : []);
	} finally { closeSync(fd); }
}
void run().catch(() => parentPort!.postMessage(null));
