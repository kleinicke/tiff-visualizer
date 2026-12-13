/// <reference path="../../media/types/vendor-assets.d.ts" />
/** Desktop-only, short-lived worker. Keep the full raw file out of webview IPC. */
import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import init, * as wasm from '../../media/wasm/tiff-wasm.js';
import { nativeTiffLayout, previewCarrier, sampleRawPreview } from '../../media/modules/native-tiff';
import { tiffFirstIfdPrefix } from '../../media/modules/tiff-stream-prefix';

type ReadBand = (bytes: Uint8Array, start: number) => void;

/** Near-raw strips cost more to send through Electron than to decode here.
 * More expensive compressed rasters still use the parallel webview pool. */
function sampleCompressed(plan: any, step: number, read: ReadBand, start: number, end: number) {
	if (!plan || ![8, 32946, 32773, 50000].includes(plan.compression) || plan.predictor !== 1
		|| plan.tile_width || plan.channels !== 1 || plan.orientation !== 1
		|| plan.planar_configuration !== 1 || plan.photometric_interpretation !== 1) { return null; }
	const { width, height, rows_per_strip: rows, bits_per_sample: bits, offsets, counts } = plan;
	if (!rows || rows * width > 8_000_000 || offsets.length !== Math.ceil(height / rows)
		|| offsets.length !== counts.length || offsets[0] < start) { return null; }
	const first = offsets[0];
	let cursor = first;
	for (let i = 0; i < counts.length; i++) {
		if (offsets[i] !== cursor || !counts[i] || counts[i] > 32 * 1024 * 1024) { return null; }
		cursor += counts[i];
		if (cursor > end) { return null; }
	}
	const Carrier = previewCarrier(bits);
	if (cursor - first < width * height * Carrier.BYTES_PER_ELEMENT * 0.98) { return null; }
	const starts = new Float64Array(offsets.length + 1);
	starts.set(offsets);
	starts[offsets.length] = cursor;
	const stride = Math.ceil(width / step);
	const data = new Carrier(stride * Math.ceil(height / step));
	let scratch = new Uint8Array(0);
	let min = Infinity, max = -Infinity;
	for (let i = 0; i < counts.length;) {
		let last = i + 1;
		while (last < counts.length && starts[last + 1] - starts[i] <= 4 * 1024 * 1024) { last++; }
		const length = starts[last] - starts[i];
		if (scratch.length < length) { scratch = new Uint8Array(length); }
		const band = scratch.subarray(0, length);
		read(band, starts[i]);
		const part = wasm.decode_tiff_preview_range(band, Uint32Array.from(counts.subarray(i, last)),
			i, width, height, 1, bits, plan.compression, rows, 1, plan.sample_format, plan.little_endian,
			1, 1, 0, 0, 1, 0, 1, step);
		try {
			data.set(part.take_data(), Math.ceil(i * rows / step) * stride);
			if (part.min < min) { min = part.min; }
			if (part.max > max) { max = part.max; }
		} finally { part.free(); }
		i = last;
	}
	return { data, min, max, width, height, first, bits, strips: { starts, rows } };
}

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
	const start = prefix.tailOffset ? prefix.headerBytes : prefix.needed;
	const end = prefix.tailOffset || size;
	let sampled;
	try {
		const raw = nativeTiffLayout(plan, size, 'bands');
		if (raw?.channels === 1) {
			if (raw.first < start || raw.first + raw.byteLength > end) { return null; }
			let band = new Uint8Array(0);
			const values = await sampleRawPreview(wasm, raw.width, raw.height, step, (offset, length) => {
				if (band.length < length) { band = new Uint8Array(length); }
				const part = band.subarray(0, length);
				read(part, raw.first + offset);
				return part;
			}, raw.bits);
			sampled = { ...raw, ...values, strips: undefined };
		} else {
			sampled = sampleCompressed(plan, step, read, start, end);
		}
	} finally { plan?.free(); }
	if (!sampled) { return null; }
	const { width, height, first, bits, strips, data, min, max } = sampled;
	const { mtimeMs, ctimeMs, ino, dev, size: length } = fstatSync(fd);
	if (mtimeMs !== before.mtimeMs || ctimeMs !== before.ctimeMs || size !== length) { return null; }
	return { layout: { mtimeMs, ctimeMs, ino, dev, size, first, width, height, bits, strips }, head, data, min, max };
}

async function run() {
	const fd = openSync(workerData.path, 'r');
	try {
		const result = await preview(fd, workerData.size);
		parentPort!.postMessage(result, result ? [result.data.buffer, result.head.buffer] : []);
	} finally { closeSync(fd); }
}
void run().catch(() => parentPort!.postMessage(null));
