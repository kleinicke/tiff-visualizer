/**
 * A plain `.npy` matrix too large to decode whole, read in pieces.
 *
 * The raster of a C-order array is stored row by row, so any rectangle at any
 * integer reduction is a set of byte spans at known offsets. A Fortran-order
 * array is the same with rows and columns exchanged: its rectangles are read
 * that way round and turned afterwards. This module only
 * moves stored bytes: it gathers the spans for a rectangle, keeps every
 * `factor`-th element, and wraps them in a small NPY header with the original
 * `descr`. The ordinary Rust NPY decoder then converts that small array, so
 * every dtype decodes exactly as it does in a file opened whole.
 */
import type { NpyPlane } from './npy-header.js';

const MAX_CANVAS_SIDE = 32_767;
/** The overview: the finest halving whose plane stays within this many pixels. */
export const OVERVIEW_MAX_PIXELS = 8_000_000;
/** Rows apart by less than this are read as one band rather than one by one. */
const BAND_MAX_BYTES = 8 * 1024 * 1024;
const ROW_READS = 8;

export interface NpyReader {
	read(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
	/** `count` spans of `width` bytes, `stride` apart, packed back to back. */
	readRows?(start: number, stride: number, width: number, count: number, signal?: AbortSignal): Promise<ArrayBuffer>;
}

export type NpyRect = { x: number, y: number, width: number, height: number };

/** Reductions of the scene's levels: 1, then halvings down to the overview. */
export function npySceneFactors(width: number, height: number, maxPixels = OVERVIEW_MAX_PIXELS): number[] {
	const factors = [1];
	let factor = 1;
	while (Math.ceil(width / factor) * Math.ceil(height / factor) > maxPixels
		|| Math.ceil(width / factor) > MAX_CANVAS_SIDE || Math.ceil(height / factor) > MAX_CANVAS_SIDE) {
		factor *= 2;
		factors.push(factor);
	}
	return factors;
}

function npyHeader(plane: NpyPlane, width: number, height: number): Uint8Array {
	const shape = plane.channelAxis ? `(${height}, ${width}, ${plane.channels})` : `(${height}, ${width})`;
	let text = `{'descr': '${plane.dtype}', 'fortran_order': False, 'shape': ${shape}, }`;
	// Version 1.0: a 10-byte preamble, then the dictionary padded with spaces
	// and a newline so the raster starts on a 64-byte boundary.
	const total = Math.ceil((10 + text.length + 1) / 64) * 64;
	text = text.padEnd(total - 11, ' ') + '\n';
	const header = new Uint8Array(total);
	header.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, text.length & 0xff, text.length >> 8]);
	for (let i = 0; i < text.length; i++) { header[10 + i] = text.charCodeAt(i); }
	return header;
}

/** The same bytes as the C-order array they are in the file: rows are the plane's columns. */
function asStored(plane: NpyPlane): NpyPlane {
	return { ...plane, width: plane.height, height: plane.width, columnMajor: false };
}

/** `data`, `width` x `height` in rows, turned so that its columns become rows. */
function transposed<T extends Uint8Array | Uint16Array | Uint32Array | Float32Array | BigUint64Array>(data: T, width: number, height: number): T {
	const out = new (data.constructor as new (length: number) => T)(data.length);
	// Small blocks keep both sides in the cache.
	const BLOCK = 32;
	for (let top = 0; top < height; top += BLOCK) {
		for (let left = 0; left < width; left += BLOCK) {
			for (let y = top; y < Math.min(top + BLOCK, height); y++) {
				for (let x = left; x < Math.min(left + BLOCK, width); x++) { out[x * height + y] = data[y * width + x]; }
			}
		}
	}
	return out;
}

const WORDS = { 1: Uint8Array, 2: Uint16Array, 4: Uint32Array, 8: BigUint64Array } as const;

/** Copy every `factor`-th pixel of `span` into `out` at `at`. */
function keepPixels(span: Uint8Array, out: Uint8Array, at: number, count: number, factor: number, pixelBytes: number): void {
	if (factor === 1) { out.set(span.subarray(0, count * pixelBytes), at); return; }
	const stride = factor * pixelBytes;
	for (let i = 0, from = 0; i < count; i++, from += stride, at += pixelBytes) {
		for (let b = 0; b < pixelBytes; b++) { out[at + b] = span[from + b]; }
	}
}

/**
 * A small NPY file holding `rect` of the level reduced by `factor`: element
 * (x, y) of it is stored element (x * factor, y * factor) of the plane.
 * `rect` is in that level's coordinates and must lie inside it.
 */
export async function readNpyRegion(reader: NpyReader, plane: NpyPlane, factor: number, rect: NpyRect, signal?: AbortSignal): Promise<{ buffer: ArrayBuffer, bytesRead: number }> {
	const { width, height } = rect;
	if (plane.columnMajor) {
		const stored = asStored(plane);
		const piece = await readNpyRegion(reader, stored, factor, { x: rect.y, y: rect.x, width: height, height: width }, signal);
		// The raster starts on a 64-byte boundary, so every word size fits.
		const samples = new WORDS[plane.itemBytes as keyof typeof WORDS](piece.buffer, npyHeader(stored, height, width).length);
		const header = npyHeader(plane, width, height);
		const out = new Uint8Array(header.length + samples.byteLength);
		out.set(header);
		out.set(new Uint8Array(transposed(samples, height, width).buffer), header.length);
		return { buffer: out.buffer, bytesRead: piece.bytesRead };
	}
	const pixelBytes = plane.itemBytes * plane.channels;
	const rowBytes = plane.width * pixelBytes;
	if (!(width > 0 && height > 0) || rect.x < 0 || rect.y < 0
		|| (rect.x + width - 1) * factor >= plane.width || (rect.y + height - 1) * factor >= plane.height) {
		throw new Error('NPY region outside the array');
	}
	const header = npyHeader(plane, width, height);
	const out = new Uint8Array(header.length + width * height * pixelBytes);
	out.set(header);
	const span = ((width - 1) * factor + 1) * pixelBytes;
	const first = plane.dataOffset + rect.y * factor * rowBytes + rect.x * factor * pixelBytes;
	const stride = factor * rowBytes;
	const place = (row: number, bytes: Uint8Array) =>
		keepPixels(bytes, out, header.length + row * width * pixelBytes, width, factor, pixelBytes);
	const band = (height - 1) * stride + span;
	let bytesRead = 0;
	if (band <= BAND_MAX_BYTES || (band <= 2 * span * height && band <= 8 * BAND_MAX_BYTES)) {
		const bytes = await reader.read(first, band, signal);
		if (bytes.length !== band) { throw new Error('Short NPY read'); }
		bytesRead = band;
		for (let row = 0; row < height; row++) { place(row, bytes.subarray(row * stride, row * stride + span)); }
	} else if (reader.readRows && span <= 128 * 1024 && height <= 8192) {
		const bytes = new Uint8Array(await reader.readRows(first, stride, span, height, signal));
		if (bytes.length !== span * height) { throw new Error('Short NPY read'); }
		bytesRead = bytes.length;
		for (let row = 0; row < height; row++) { place(row, bytes.subarray(row * span, (row + 1) * span)); }
	} else {
		let next = 0;
		const worker = async () => {
			while (next < height) {
				const row = next++;
				const bytes = await reader.read(first + row * stride, span, signal);
				if (bytes.length !== span) { throw new Error('Short NPY read'); }
				place(row, bytes);
			}
		};
		await Promise.all(Array.from({ length: Math.min(ROW_READS, height) }, worker));
		bytesRead = span * height;
	}
	if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
	return { buffer: out.buffer, bytesRead };
}

/** Read sequential, equally sized spans through `reader` in large chunks. */
function readAhead(reader: NpyReader, base: number, end: number, signal?: AbortSignal) {
	const CHUNK = 16 * 1024 * 1024;
	let chunk: { at: number, bytes: Uint8Array } | null = null;
	let bytesRead = 0;
	return {
		get bytesRead() { return bytesRead; },
		async read(offset: number, length: number): Promise<Uint8Array> {
			const at = base + offset;
			if (!chunk || at < chunk.at || at + length > chunk.at + chunk.bytes.length) {
				// The sampler asks for equal bands in order: whole bands per chunk
				// means no byte is read twice.
				const size = Math.min(Math.max(1, Math.floor(CHUNK / length)) * length, end - at);
				chunk = { at, bytes: await reader.read(at, size, signal) };
				bytesRead += chunk.bytes.length;
				if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
			}
			return chunk.bytes.subarray(at - chunk.at, at - chunk.at + length);
		},
	};
}

/** Bits per sample when Rust's raw preview sampler reads this dtype as stored. */
function scanBits(plane: NpyPlane): number {
	const match = /^([<|=])([uf])(\d)$/.exec(plane.dtype);
	if (!match || (match[1] === '=' && new Uint8Array(new Uint16Array([1]).buffer)[0] !== 1)) { return 0; }
	const key = match[2] + match[3];
	if (key === 'u1' || key === 'u2') { return Number(match[3]) * 8; }
	return key === 'f4' && plane.channels === 1 ? 32 : 0;
}

/**
 * The overview at `factor` together with the finite range of EVERY stored
 * sample, read once front to back: auto-normalization then matches the
 * array opened whole. Null for dtypes the sampler does not read as stored;
 * those open on `readNpyRegion` and the overview's own range.
 */
export async function scanNpyPlane(wasm: any, sample: typeof import('./native-tiff.js').sampleRawPreview,
	reader: NpyReader, plane: NpyPlane, factor: number, signal?: AbortSignal) {
	const bits = scanBits(plane);
	if (!bits) { return null; }
	const end = plane.dataOffset + plane.width * plane.height * plane.channels * plane.itemBytes;
	const source = readAhead(reader, plane.dataOffset, end, signal);
	const { width, height } = plane.columnMajor ? asStored(plane) : plane;
	const sampled = await sample(wasm, width, height, factor, (offset, length) => source.read(offset, length), bits, plane.channels);
	const data = plane.columnMajor ? transposed(sampled.data, Math.ceil(width / factor), Math.ceil(height / factor)) : sampled.data;
	return { ...sampled, data, bytesRead: source.bytesRead };
}
