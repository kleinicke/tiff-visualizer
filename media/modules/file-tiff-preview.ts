import { nativeTiffLayout, previewCarrier, sampleRawPreview } from './native-tiff.js';
import { tiffFirstIfdPrefix } from './tiff-stream-prefix.js';
import { previewResult } from './strip-parallel-decode.js';
import type { RangeSource } from './selected-file.js';

export interface RawFileLayout {
	source: RangeSource;
	first: number;
	width: number;
	height: number;
	bits: number;
}

/** A file-backed preview must use exactly the same range as a full decode.
 * Read every sample once, keeping only one band and the reduced image. */
export async function tryFilePreview(source: RangeSource, wasm: any, signal?: AbortSignal) {
	const total = source.size;
	const length = Math.min(total, 1024 * 1024);
	const bytes = await source.read(0, length, signal);
	if (bytes.length !== length) { throw new Error('Short TIFF header'); }
	const prefix = await tiffFirstIfdPrefix({
		bytes, total, received: bytes.length, error: null, whenAvailable: async () => {},
	}, offset => source.read(offset, total - offset, signal));
	if (!prefix?.singleImage) { return null; }
	const head = prefix.metadata();
	const step = wasm.tiff_preview_reduction(head);
	if (!step) { return null; }
	const plan = wasm.tiff_float_strip_plan(head);
	try {
		const raw = nativeTiffLayout(plan, total);
		if (!raw || raw.channels !== 1 || raw.first < (prefix.tailOffset ? prefix.headerBytes : prefix.needed)
			|| raw.first + raw.byteLength > (prefix.tailOffset || total)) { return null; }
		const { first, width, height, bits, byteLength } = raw;
		const header = wasm.tiff_preview_header(head);
		if (!header) { return null; }
		try {
			const reader = (await source.stream(first, byteLength, signal)).getReader();
			const started = performance.now();
			let chunk: Uint8Array = new Uint8Array(0);
			let band: Uint8Array = new Uint8Array(0);
			let waitMs = 0;
			const sampled = await sampleRawPreview(wasm, width, height, step, async (_, length) => {
				signal?.throwIfAborted();
				if (band.length < length) { band = new Uint8Array(length); }
				for (let at = 0; at < length;) {
					if (!chunk.length) {
						const waiting = performance.now();
						const result = await reader.read();
						waitMs += performance.now() - waiting;
						if (result.done) { throw new Error('Short raw raster'); }
						chunk = result.value;
					}
					const take = Math.min(chunk.length, length - at);
					band.set(chunk.subarray(0, take), at);
					chunk = chunk.subarray(take);
					at += take;
				}
				return band.subarray(0, length);
			}, bits).finally(() => { void reader.cancel().catch(() => {}); });
			const duration = performance.now() - started;
			return {
				layout: { source, first, width, height, bits },
				preview: previewResult(header, sampled.data, sampled.min, sampled.max, 'wasm (file-backed raw preview)', [
					{ name: 'preview-raw', durationMs: duration },
				]),
				decodeMs: duration - waitMs,
			};
		} finally { header.free(); }
	} finally { plan?.free(); }
}

/** Copy bytes, including NaN payloads, from the validated little-endian raster. */
export async function readFileRegion(layout: RawFileLayout,
	rect: { x: number; y: number; width: number; height: number }, signal?: AbortSignal) {
	const { source, first, bits } = layout;
	const { x, y, width, height } = rect;
	if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1
		|| x + width > layout.width || y + height > layout.height || (height - 1) * layout.width + width > 8_000_000) { return null; }
	const Carrier = previewCarrier(bits);
	const size = Carrier.BYTES_PER_ELEMENT;
	const stride = layout.width * size;
	const row = width * size;
	const data = new Carrier(width * height);
	const dst = new Uint8Array(data.buffer);
	const start = first + y * stride + x * size;
	const length = (height - 1) * stride + row;
	signal?.throwIfAborted();
	if (length <= 4 * 1024 * 1024) {
		const band = await source.read(start, length, signal);
		if (band.length !== length) { throw new Error('Short TIFF region'); }
		for (let i = 0; i < height; i++) {
			dst.set(band.subarray(i * stride, i * stride + row), i * row);
		}
	} else {
		// One request for a large crop. Skip non-visible columns as chunks
		// arrive, including when a sample straddles the chunk boundary.
		const reader = (await source.stream(start, length, signal)).getReader();
		let at = 0;
		try {
			while (at < length) {
				signal?.throwIfAborted();
				const { done, value } = await reader.read();
				if (done) { throw new Error('Short TIFF region'); }
				const end = at + value.length;
				for (let i = Math.floor(at / stride); i * stride < end; i++) {
					const from = Math.max(at, i * stride);
					const to = Math.min(end, i * stride + row);
					if (from < to) { dst.set(value.subarray(from - at, to - at), i * row + from - i * stride); }
				}
				at = end;
			}
		} finally { void reader.cancel().catch(() => {}); }
	}
	signal?.throwIfAborted();
	return { width, height, data, channels: 1, bitsPerSample: bits, sampleFormat: bits === 32 ? 3 : 1 };
}
