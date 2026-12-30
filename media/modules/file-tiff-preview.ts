import { type BandWindow, previewRows, scalarPreviewLayout, previewCarrier, sampleFilePreview } from './native-tiff.js';
import { tiffFirstIfdPrefix } from './tiff-stream-prefix.js';
import { previewResult, tryParallelTiffDetail, warmDetailPool } from './strip-parallel-decode.js';
import type { RangeSource } from './selected-file.js';

export interface ScalarFileLayout {
	source: RangeSource;
	first: number;
	width: number;
	height: number;
	bits: number;
	/** Interleaved samples per pixel of a raw raster; 1 when absent. */
	channels?: number;
	compressed?: { head: ArrayBuffer; wasm: any };
	/** Uncompressed, padded tiles stored in order: tile row starts. */
	tiles?: { starts: Float64Array; width: number; length: number };
}

type PreviewLayout = NonNullable<ReturnType<typeof scalarPreviewLayout>>;

/** Pack several preview rows on the IDE server to avoid a loopback request
 * per scanline. Match ViewerServer's bounds, including the skipped bytes. */
async function readPreviewRows(source: RangeSource, start: number, end: number, row: number, stride: number, signal: AbortSignal) {
	const span = Math.min(end - start, 32 * 1024 * 1024);
	const count = Math.min(8192, 1 + Math.floor((span - row) / stride));
	if (source.readRows && row <= 1024 * 1024 && count > 1) {
		const packed = await source.readRows(start, stride, row, count, signal);
		signal.throwIfAborted();
		if (packed.byteLength !== count * row) { throw new Error('Short TIFF rows'); }
		return new Uint8Array(packed);
	}
	const bytes = await source.read(start, row, signal);
	signal.throwIfAborted();
	if (bytes.byteLength !== row) { throw new Error('Short TIFF row'); }
	return bytes;
}

/** Split only at complete bands. Each stream has private scratch and writes
 * disjoint rows on the same reduction grid, even at uneven boundaries. */
async function streamPreview(source: RangeSource, plan: any, layout: PreviewLayout, step: number, signal?: AbortSignal) {
	const { width, height, first, byteLength, bits } = layout;
	const compressed = 'strips' in layout;
	const channels = 'channels' in layout ? layout.channels : 1;
	const rows = compressed ? layout.strips.rows : previewRows(width * channels);
	const units = Math.ceil(height / rows);
	const row = width * channels * bits / 8;
	// Each separate File read has a fixed cost. Stream across short gaps
	// unless the source can combine multiple preview rows into one response.
	const stride = step * row;
	const seek = !!source.readRows || stride >= 256 * 1024;
	const range = seek && !compressed && step >= 4 && (bits === 8 || bits === 16) ? { min: Infinity, max: -Infinity } : undefined;
	const count = Math.min(units, source.parallelReads ?? 1, compressed && layout.compression !== 1 ? 2 : 4);
	const boundary = (i: number) => i === units ? byteLength :
		compressed ? layout.strips.starts[i] - first : i * rows * row;
	const Carrier = previewCarrier(bits);
	const data = new Carrier(Math.ceil(width / step) * Math.ceil(height / step) * channels);
	const controller = new AbortController();
	const abort = () => controller.abort();
	signal?.throwIfAborted();
	signal?.addEventListener('abort', abort, { once: true });

	// Count overlapping waits just once. Time spent sampling another band
	// while a read is outstanding belongs to decode.
	let busy = 0, since = 0, decodeMs = 0;
	const resume = () => { if (busy++ === 0) { since = performance.now(); } };
	const suspend = () => { if (--busy === 0) { decodeMs += performance.now() - since; } };

	async function run(window: BandWindow) {
		let position = boundary(window.start);
		const end = boundary(window.end);
		const stream = await source.stream(first + position, end - position, controller.signal);
		const reader = stream.getReader();
		const cancel = () => { void reader.cancel().catch(() => {}); };
		controller.signal.addEventListener('abort', cancel, { once: true });
		let chunk: Uint8Array = new Uint8Array(0);
		let packed: Uint8Array | undefined;
		const fill = async (offset: number, length: number, view: () => Uint8Array) => {
			controller.signal.throwIfAborted();
			if (packed || offset !== position) {
				if (!range || length !== row || offset < position || (packed && offset !== position)) {
					throw new Error('Noncontiguous TIFF band');
				}
				if (!packed) {
					cancel();
					chunk = new Uint8Array(0);
				}
				if (!packed?.length) {
					suspend();
					try {
						packed = await readPreviewRows(source, first + offset, first + end, row, stride, controller.signal);
					} finally { resume(); }
				}
				view().set(packed.subarray(0, row));
				packed = packed.subarray(row);
				position = offset + stride;
				return;
			}
			position += length;
			for (let at = 0; at < length;) {
				if (!chunk.length) {
					suspend();
					try {
						const result = await reader.read();
						controller.signal.throwIfAborted();
						if (result.done) { throw new Error('Short raw raster'); }
						chunk = result.value;
					} finally { resume(); }
				}
				const take = Math.min(chunk.length, length - at);
				view().set(chunk.subarray(0, take), at);
				chunk = chunk.subarray(take);
				at += take;
			}
		};
		resume();
		try {
			controller.signal.throwIfAborted();
			return await sampleFilePreview(plan.preview_input(), layout, step, fill, window);
		} finally {
			suspend();
			controller.signal.removeEventListener('abort', cancel);
			cancel();
		}
	}

	try {
		const parts = await Promise.all(Array.from({ length: count }, (_, i) => run({
			start: Math.floor(i * units / count), end: Math.floor((i + 1) * units / count), data, range,
		})));
		return { data, min: Math.min(...parts.map(p => p.min)), max: Math.max(...parts.map(p => p.max)), decodeMs };
	} catch (error) {
		abort();
		throw error;
	} finally { signal?.removeEventListener('abort', abort); }
}

/** A file-backed preview must use exactly the same range as a full decode.
 * Scan off-grid samples until the range is known, keeping bounded scratch. */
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
		const layout = scalarPreviewLayout(plan, total, prefix, true);
		if (!layout) { return null; }
		const { first, width, height, bits } = layout;
		const channels = 'channels' in layout ? layout.channels : 1;
		const blocks = 'strips' in layout ? layout.strips : undefined;
		const tiles = blocks?.tileWidth ? { starts: blocks.starts, width: blocks.tileWidth, length: blocks.rows } : undefined;
		const compressed = !!blocks && !tiles;
		const header = wasm.tiff_preview_header(head);
		if (!header) { return null; }
		try {
			if (compressed) { warmDetailPool(); }
			const started = performance.now();
			const sampled = await streamPreview(source, plan, layout, step, signal);
			const duration = performance.now() - started;
			return {
				layout: { source, first, width, height, bits, channels, tiles,
					compressed: compressed ? { head: head.slice().buffer, wasm } : undefined },
				preview: previewResult(header, sampled.data, sampled.min, sampled.max,
					`wasm (file-backed ${compressed ? 'strip' : tiles ? 'tile' : 'raw'} preview)`, [
					{ name: compressed ? 'preview-strips' : tiles ? 'preview-tiles' : 'preview-raw', durationMs: duration },
				]),
				decodeMs: sampled.decodeMs,
			};
		} finally { header.free(); }
	} finally { plan?.free(); }
}

/** Read whole compressed strips or copy original bytes from the little-endian raster. */
export async function readFileRegion(layout: ScalarFileLayout,
	rect: { x: number; y: number; width: number; height: number }, signal?: AbortSignal) {
	const { source, first, bits } = layout;
	const { x, y, width, height } = rect;
	if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 1 || height < 1
		|| x + width > layout.width || y + height > layout.height
		|| (layout.tiles ? width * height : (height - 1) * layout.width + width) > 8_000_000) { return null; }
	if (layout.compressed) {
		const { head, wasm } = layout.compressed;
		return tryParallelTiffDetail(head, wasm, rect, signal, {
			size: source.size, read: (offset, length) => source.read(offset, length, signal),
		});
	}
	const Carrier = previewCarrier(bits);
	if (layout.tiles) { return readTileRegion(layout, layout.tiles, rect, signal); }
	// Bytes of one pixel: every interleaved sample of it.
	const channels = layout.channels ?? 1;
	const size = Carrier.BYTES_PER_ELEMENT * channels;
	const stride = layout.width * size;
	const row = width * size;
	const start = first + y * stride + x * size;
	const length = (height - 1) * stride + row;
	signal?.throwIfAborted();
	// A browser File is local. For the IDE, skip hidden columns on the
	// server when they account for most of the response.
	if (source.readRows && row <= 128 * 1024 && height <= 8192 && length >= 2 * row * height) {
		const packed = await source.readRows(start, stride, row, height, signal);
		signal?.throwIfAborted();
		if (packed.byteLength !== row * height) { throw new Error('Short TIFF rows'); }
		return { width, height, data: new Carrier(packed), channels, bitsPerSample: bits, sampleFormat: bits === 32 ? 3 : 1 };
	}
	const data = new Carrier(width * height * channels);
	const dst = new Uint8Array(data.buffer);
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
	return { width, height, data, channels, bitsPerSample: bits, sampleFormat: bits === 32 ? 3 : 1 };
}

/** Copy the visible rows of each overlapping little-endian tile. Tiles are
 * stored in order with their padding, so each address follows from its row. */
async function readTileRegion(layout: ScalarFileLayout, tiles: NonNullable<ScalarFileLayout['tiles']>,
	rect: { x: number; y: number; width: number; height: number }, signal?: AbortSignal) {
	const { source, bits } = layout;
	const { x, y, width, height } = rect;
	const Carrier = previewCarrier(bits);
	const size = Carrier.BYTES_PER_ELEMENT;
	const pitch = tiles.width * size;
	const tileBytes = pitch * tiles.length;
	const data = new Carrier(width * height);
	const dst = new Uint8Array(data.buffer);
	const reads: Promise<void>[] = [];
	for (let ty = Math.floor(y / tiles.length); ty * tiles.length < y + height; ty++) {
		for (let tx = Math.floor(x / tiles.width); tx * tiles.width < x + width; tx++) {
			const x0 = Math.max(x, tx * tiles.width), x1 = Math.min(x + width, (tx + 1) * tiles.width);
			const y0 = Math.max(y, ty * tiles.length), y1 = Math.min(y + height, (ty + 1) * tiles.length);
			const row = (x1 - x0) * size;
			const start = tiles.starts[ty] + tx * tileBytes + ((y0 - ty * tiles.length) * tiles.width + x0 - tx * tiles.width) * size;
			const length = (y1 - y0 - 1) * pitch + row;
			reads.push((async () => {
				const band = await source.read(start, length, signal);
				if (band.length !== length) { throw new Error('Short TIFF tile'); }
				for (let i = 0; i < y1 - y0; i++) {
					dst.set(band.subarray(i * pitch, i * pitch + row), ((y0 - y + i) * width + x0 - x) * size);
				}
			})());
		}
	}
	signal?.throwIfAborted();
	await Promise.all(reads);
	signal?.throwIfAborted();
	return { width, height, data, channels: 1, bitsPerSample: bits, sampleFormat: bits === 32 ? 3 : 1 };
}
