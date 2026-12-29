/// <reference path="../../media/types/vendor-assets.d.ts" />
/** Desktop-only, short-lived worker. Keep the full raw file out of webview IPC. */
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import init, * as wasm from '../../media/wasm/tiff-wasm.js';
import { scalarPreviewLayout, sampleFilePreview } from '../../media/modules/native-tiff';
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
	let layout, input;
	try {
		// Interleaved RGB/RGBA reads like a scalar raster with wider pixels.
		layout = scalarPreviewLayout(plan, size, prefix, true);
		// The host's detail reader addresses strips only.
		if (!layout || ('strips' in layout && layout.strips.tileWidth)) { return null; }
		input = plan.preview_input();
	} finally { plan?.free(); }
	const { width, height, first, bits } = layout;
	const channels = 'channels' in layout ? layout.channels ?? 1 : 1;
	const strips = 'strips' in layout ? layout.strips : undefined;
	const { data, min, max } = await sampleFilePreview(input, layout, step,
		(offset, _length, view) => read(view(), first + offset), 'seekable');
	const { mtimeMs, ctimeMs, ino, dev, size: length } = fstatSync(fd);
	if (mtimeMs !== before.mtimeMs || ctimeMs !== before.ctimeMs || size !== length) { return null; }
	return { layout: { mtimeMs, ctimeMs, ino, dev, size, first, width, height, bits, channels, strips }, head, data, min, max };
}

async function run() {
	const fd = openSync(workerData.path, 'r');
	try {
		const result = await preview(fd, workerData.size);
		parentPort!.postMessage(result, result ? [result.data.buffer, result.head.buffer] : []);
	} finally { closeSync(fd); }
}
void run().catch(() => parentPort!.postMessage(null));
