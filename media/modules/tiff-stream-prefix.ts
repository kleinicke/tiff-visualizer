"use strict";

import type { RangeSource } from './selected-file.js';

/**
 * A TIFF source that is still being read: `bytes` is the whole file's buffer,
 * valid up to `received`. Provided by the webview bootstrap for large TIFFs so
 * decoding can start before the read ends.
 */
export interface TiffImageStream {
	rawPreview?: { head: Uint8Array; pixels: Uint8Array; min: number; max: number; token: string };
	total: number;
	received: number;
	bytes: Uint8Array | null;
	error: Error | null;
	whenAvailable(end: number): Promise<void>;
}

/** Bytes per value of each TIFF field type; 0 marks a type this walker does not know. */
const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4, 0, 0, 8, 8, 8];
// These entries can point to more tags outside the first directory,
// including nested GPS/Exif data read by Rust's tag extractor.
const DIRECTORY_TAGS = new Set([330, 34665, 34853, 40965]);

/**
 * How many leading bytes hold the first IFD AND every out-of-line value its
 * entries point at, and whether that IFD is the file's only image.
 *
 * The strip plan and the tag metadata read nothing else, so once this prefix
 * has arrived they are exactly what the whole file would give. Requiring every
 * out-of-line value (not just the ones the planner needs today) means a tag
 * can never be silently read as missing. Returns null for anything unexpected:
 * the caller then waits for the whole file as before.
 */
export async function tiffFirstIfdPrefix(stream: TiffImageStream, readTail?: (offset: number) => Uint8Array | Promise<Uint8Array>) {
	const total = stream.total;
	if (total < 16) { return null; }
	await stream.whenAvailable(16);
	const bytes = stream.bytes;
	if (!bytes) { return null; }
	let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const order = view.getUint16(0);
	if (order !== 0x4949 && order !== 0x4d4d) { return null; }
	const little = order === 0x4949;
	const version = view.getUint16(2, little);
	const big = version === 43;
	if (!big && version !== 42) { return null; }
	if (big && (view.getUint16(4, little) !== 8 || view.getUint16(6, little) !== 0)) { return null; }
	const readOffset = (at: number): number => {
		if (!big) { return view.getUint32(at, little); }
		const value = view.getBigUint64(at, little);
		return value > BigInt(Number.MAX_SAFE_INTEGER) ? Number.POSITIVE_INFINITY : Number(value);
	};

	const ifdOffset = readOffset(big ? 8 : 4);
	const countBytes = big ? 8 : 2;
	const entryBytes = big ? 20 : 12;
	const valueBytes = big ? 8 : 4;
	if (ifdOffset < (big ? 16 : 8) || ifdOffset + countBytes > total) { return null; }
	// File-backed readers can fetch a trailing directory without
	// allocating the raster between the header and that directory. Directory
	// indices below are local to the view, tag values stay file-relative.
	const base = readTail && ifdOffset >= bytes.length ? ifdOffset : 0;
	if (base && total - base > 4 * 1024 * 1024) { return null; }
	const directory = base ? await readTail!(base) : bytes;
	if (base) { view = new DataView(directory.buffer, directory.byteOffset, directory.byteLength); }
	const at = ifdOffset - base;
	if (at + countBytes > directory.length) { return null; }
	if (!base) { await stream.whenAvailable(ifdOffset + countBytes); }
	const entries = big ? readOffset(at) : view.getUint16(at, little);
	if (!Number.isFinite(entries) || entries === 0 || entries > 4096) { return null; }
	const ifdEnd = ifdOffset + countBytes + entries * entryBytes + valueBytes;
	if (ifdEnd > total || ifdEnd - base > directory.length) { return null; }
	if (!base) { await stream.whenAvailable(ifdEnd); }

	let needed = ifdEnd;
	let singleImage = true;
	// libtiff often writes pixels first, then the directory and its arrays.
	// Only compact a self-contained tail. All field values, especially strip
	// and tile offsets, must continue to refer to the unmodified source.
	let pointers: number[] | null = ifdOffset >= 512 * 1024 ? [] : null;
	for (let index = 0; index < entries; index++) {
		const entry = at + countBytes + index * entryBytes;
		const tag = view.getUint16(entry, little);
		const type = view.getUint16(entry + 2, little);
		const count = big ? readOffset(entry + 4) : view.getUint32(entry + 4, little);
		const typeBytes = TYPE_BYTES[type] || 0;
		if (!typeBytes || !Number.isFinite(count)) { return null; }
		if (DIRECTORY_TAGS.has(tag) || type === 13 || type === 18) { singleImage = false; }
		const size = count * typeBytes;
		if (size > valueBytes) {
			const pointer = entry + (big ? 12 : 8);
			const start = readOffset(pointer);
			if (start < ifdEnd) { pointers = null; }
			pointers?.push(pointer + base);
			const end = start + size;
			if (!Number.isFinite(end) || end > total) { return null; }
			needed = Math.max(needed, end);
		}
	}
	if (needed - base > directory.length || (base && !pointers)) { return null; }
	if (readOffset(ifdEnd - base - valueBytes) !== 0) { singleImage = false; }
	if (base && !singleImage) { return null; }
	// Called only after the caller has waited for all out-of-line values.
	const metadata = () => {
		if (!singleImage || !pointers || needed - ifdOffset > 4 * 1024 * 1024) {
			return bytes.subarray(0, needed);
		}
		const header = big ? 16 : 8;
		const shift = ifdOffset - header;
		const result = new Uint8Array(needed - shift);
		result.set(bytes.subarray(0, header));
		result.set(directory.subarray(at, needed - base), header);
		const relocated = new DataView(result.buffer);
		const writeOffset = (at: number, value: number) => {
			if (big) { relocated.setBigUint64(at, BigInt(value), little); }
			else { relocated.setUint32(at, value, little); }
		};
		writeOffset(big ? 8 : 4, header);
		for (const pointer of pointers) { writeOffset(pointer - shift, readOffset(pointer - base) - shift); }
		return result;
	};
	return { needed, singleImage, metadata, tailOffset: base, headerBytes: big ? 16 : 8 };
}

/** Bound IFD-only WASM calls on an already complete, single-page TIFF. */
export async function tiffMetadataBytes(bytes: Uint8Array): Promise<Uint8Array> {
	const prefix = await tiffFirstIfdPrefix({
		bytes, total: bytes.length, received: bytes.length, error: null,
		whenAvailable: () => Promise.resolve(),
	});
	if (prefix?.singleImage) { return prefix.metadata(); }
	return (prefix && await tiffDirectoriesImage(bytes)) || bytes;
}

/** Directories and values packed into a stand-in larger than this are not worth building. */
const DIRECTORIES_IMAGE_MAX_BYTES = 64 * 1024 * 1024;
const DIRECTORIES_MAX_PAGES = 1 << 20;

/**
 * Every IFD of a complete multi-image TIFF and every out-of-line value its
 * entries point at, packed behind the header with their offsets rewritten.
 *
 * The page directory, preview and strip-plan calls read only directories, so
 * they give the same answers from this as from the file, without copying a
 * stack's whole pixel data into the module's memory, which never shrinks.
 * Field values (strip and tile offsets in particular) keep referring to the
 * unmodified file. Returns null for anything this walker cannot vouch for:
 * nested directories (SubIFDs, Exif, GPS, interoperability), IFD-typed
 * fields, unknown types, cycles, values outside the file, or a stand-in that
 * would save little. The caller then passes the whole file as before.
 */
export function tiffDirectoriesImage(bytes: Uint8Array): Promise<Uint8Array | null> {
	return packDirectories(bytes.length, async (offset, length) => bytes.subarray(offset, offset + length));
}

/**
 * `tiffDirectoriesImage` for a file read in ranges: only its directories and
 * their values are read, in blocks around each, never its pixel data.
 */
export async function tiffDirectoriesImageFromSource(
	total: number,
	read: (offset: number, length: number) => Promise<Uint8Array>,
): Promise<Uint8Array | null> {
	// Directories usually sit beside their values (and often beside the next
	// page's), so one block read answers several lookups.
	const BLOCK = 256 * 1024;
	let block: { start: number; bytes: Uint8Array } | null = null;
	return packDirectories(total, async (offset, length) => {
		if (!block || offset < block.start || offset + length > block.start + block.bytes.length) {
			const start = offset - (offset % BLOCK);
			const size = Math.min(total - start, Math.max(BLOCK, offset + length - start));
			const bytes = await read(start, size);
			if (bytes.length !== size) { throw new Error('Short TIFF directory read'); }
			block = { start, bytes };
		}
		return block.bytes.subarray(offset - block.start, offset - block.start + length);
	});
}

/**
 * Whether the first directory of a TIFF, found within `prefix`, links to a
 * second page. False when it does not, or when it lies beyond the prefix
 * (the caller then treats the file as it would a single image).
 */
export function tiffPrefixLinksSecondPage(prefix: Uint8Array): boolean {
	if (prefix.length < 16) { return false; }
	const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
	const order = view.getUint16(0);
	if (order !== 0x4949 && order !== 0x4d4d) { return false; }
	const little = order === 0x4949;
	const version = view.getUint16(2, little);
	if (version !== 42 && version !== 43) { return false; }
	const big = version === 43;
	const offset = big ? Number(view.getBigUint64(8, little)) : view.getUint32(4, little);
	const countBytes = big ? 8 : 2;
	if (!Number.isSafeInteger(offset) || offset < 8 || offset + countBytes > prefix.length) { return false; }
	const entries = big ? Number(view.getBigUint64(offset, little)) : view.getUint16(offset, little);
	const next = offset + countBytes + entries * (big ? 20 : 12);
	if (!Number.isSafeInteger(next) || next + (big ? 8 : 4) > prefix.length) { return false; }
	return big ? view.getBigUint64(next, little) !== 0n : view.getUint32(next, little) !== 0;
}

async function packDirectories(
	total: number,
	read: (offset: number, length: number) => Promise<Uint8Array>,
): Promise<Uint8Array | null> {
	if (total < 16) { return null; }
	const head = (await read(0, 16)).slice();
	const headView = new DataView(head.buffer);
	const order = headView.getUint16(0);
	if (order !== 0x4949 && order !== 0x4d4d) { return null; }
	const little = order === 0x4949;
	const version = headView.getUint16(2, little);
	const big = version === 43;
	if (!big && version !== 42) { return null; }
	const header = big ? 16 : 8;
	const countBytes = big ? 8 : 2;
	const entryBytes = big ? 20 : 12;
	const valueBytes = big ? 8 : 4;
	const readOffsetIn = (view: DataView, at: number): number => {
		if (!big) { return view.getUint32(at, little); }
		const value = view.getBigUint64(at, little);
		return value > BigInt(Number.MAX_SAFE_INTEGER) ? Number.POSITIVE_INFINITY : Number(value);
	};
	const align = (value: number) => (value + 7) & ~7;

	// Walk the chain once: each directory, and each value it points at.
	const directories: { bytes: Uint8Array; values: { pointer: number; bytes: Uint8Array }[] }[] = [];
	const seen = new Set<number>();
	let packed = header;
	for (let offset = readOffsetIn(headView, big ? 8 : 4); offset !== 0;) {
		if (!Number.isFinite(offset) || offset < header || offset + countBytes > total || seen.has(offset)
			|| directories.length >= DIRECTORIES_MAX_PAGES) { return null; }
		seen.add(offset);
		const countView = new DataView((await read(offset, countBytes)).slice().buffer);
		const entries = big ? readOffsetIn(countView, 0) : countView.getUint16(0, little);
		if (!Number.isFinite(entries) || entries === 0 || entries > 4096) { return null; }
		const length = countBytes + entries * entryBytes + valueBytes;
		if (offset + length > total) { return null; }
		const directory = (await read(offset, length)).slice();
		const view = new DataView(directory.buffer);
		const values = [];
		for (let index = 0; index < entries; index++) {
			const entry = countBytes + index * entryBytes;
			const tag = view.getUint16(entry, little);
			const type = view.getUint16(entry + 2, little);
			const count = big ? readOffsetIn(view, entry + 4) : view.getUint32(entry + 4, little);
			const typeBytes = TYPE_BYTES[type] || 0;
			if (!typeBytes || !Number.isFinite(count) || DIRECTORY_TAGS.has(tag) || type === 13 || type === 18) { return null; }
			const size = count * typeBytes;
			if (size > valueBytes) {
				const pointer = entry + (big ? 12 : 8);
				const start = readOffsetIn(view, pointer);
				if (!Number.isFinite(start) || start + size > total) { return null; }
				packed += align(size);
				if (packed > DIRECTORIES_IMAGE_MAX_BYTES) { return null; }
				values.push({ pointer, bytes: (await read(start, size)).slice() });
			}
		}
		directories.push({ bytes: directory, values });
		packed += align(length);
		if (packed > DIRECTORIES_IMAGE_MAX_BYTES) { return null; }
		offset = readOffsetIn(view, length - valueBytes);
	}
	if (directories.length < 2 || packed > total / 2) { return null; }

	const result = new Uint8Array(packed);
	const out = new DataView(result.buffer);
	const writeOffset = (at: number, value: number) => {
		if (big) { out.setBigUint64(at, BigInt(value), little); }
		else { out.setUint32(at, value, little); }
	};
	result.set(head.subarray(0, header));
	// Directories first, so each next-IFD link can name where the next one lands.
	const placed: number[] = [];
	let cursor = header;
	for (const directory of directories) {
		placed.push(cursor);
		result.set(directory.bytes, cursor);
		cursor += align(directory.bytes.length);
	}
	writeOffset(big ? 8 : 4, placed[0]);
	directories.forEach((directory, index) => {
		const at = placed[index];
		writeOffset(at + directory.bytes.length - valueBytes, index + 1 < placed.length ? placed[index + 1] : 0);
		for (const value of directory.values) {
			result.set(value.bytes, cursor);
			writeOffset(at + value.pointer, cursor);
			cursor += align(value.bytes.length);
		}
	});
	return result;
}

/**
 * Read a response body into one buffer of `total` bytes, exposing it as a
 * TiffImageStream while it arrives. `done` resolves with the whole file, or
 * rejects (after failing every pending range) if the body ends early, grows
 * or errors.
 */
export function readResponseAsStream(body: ReadableStream<Uint8Array>, total: number): { stream: TiffImageStream; done: Promise<ArrayBuffer> } {
	return readParts(total, 1, () => body);
}

/** Fill disjoint spans of one buffer. A TIFF consumer may see only the
 * contiguous prefix, even when later ranges arrive first. */
export function readSourceStream(source: RangeSource, count: number, signal?: AbortSignal) {
	if (!Number.isInteger(count) || count < 1 || count > source.size) { throw new RangeError('Invalid range count'); }
	return readParts(source.size, count, (start, length, abort) => source.stream(start, length, abort), signal);
}

const READ_SCRATCH_BYTES = 1024 * 1024;

function readParts(total: number, count: number,
	open: (start: number, length: number, signal: AbortSignal) => ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>,
	signal?: AbortSignal): { stream: TiffImageStream; done: Promise<ArrayBuffer> } {
	const waiters: { end: number; resolve: () => void; reject: (error: Error) => void }[] = [];
	const stream: TiffImageStream = {
		total,
		received: 0,
		bytes: new Uint8Array(total),
		error: null,
		whenAvailable(end: number) {
			if (this.error) { return Promise.reject(this.error); }
			if (this.received >= Math.min(end, this.total)) { return Promise.resolve(); }
			return new Promise((resolve, reject) => waiters.push({ end, resolve, reject }));
		},
	};
	const settle = () => {
		for (let i = waiters.length - 1; i >= 0; i--) {
			const waiter = waiters[i];
			if (stream.error) { waiter.reject(stream.error); }
			else if (stream.received >= Math.min(waiter.end, total)) { waiter.resolve(); }
			else { continue; }
			waiters.splice(i, 1);
		}
	};
	const done = (async () => {
		const bytes = stream.bytes!;
		const controller = new AbortController();
		const abort = () => controller.abort();
		const ranges = Array.from({ length: count }, (_, i) => ({
			start: Math.floor(i * total / count), end: Math.floor((i + 1) * total / count), filled: 0,
		}));
		let current = 0;
		const read = async (range: typeof ranges[number]) => {
			const length = range.end - range.start;
			const body = await open(range.start, length, controller.signal);
			// A byte stream reads into one recycled scratch buffer. The default
			// reader allocates every chunk afresh, and for a large file that
			// garbage reaches the size of the file itself before a collection
			// runs, doubling the read's footprint just ahead of the decode.
			// The extra byte requested past the range still detects growth.
			let byob: ReadableStreamBYOBReader | null = null;
			try { byob = body.getReader({ mode: 'byob' }); } catch { /* not a byte stream */ }
			const reader = byob ?? body.getReader();
			let scratch: ArrayBuffer | null = byob ? new ArrayBuffer(READ_SCRATCH_BYTES) : null;
			const next = (): Promise<ReadableStreamReadResult<Uint8Array>> => {
				if (!byob || !scratch) { return (reader as ReadableStreamDefaultReader<Uint8Array>).read(); }
				const want = Math.min(scratch.byteLength, length - range.filled + 1);
				return byob.read(new Uint8Array(scratch, 0, want)).then(result => {
					// The view's buffer was transferred; the result owns it now.
					scratch = result.value ? result.value.buffer as ArrayBuffer : null;
					return result as ReadableStreamReadResult<Uint8Array>;
				});
			};
			const cancel = () => { void reader.cancel().catch(() => {}); };
			controller.signal.addEventListener('abort', cancel, { once: true });
			try {
				controller.signal.throwIfAborted();
				for (;;) {
					const { done: finished, value } = await next();
					controller.signal.throwIfAborted();
					if (finished) { break; }
					if (range.filled + value.byteLength > length) { throw new Error('image grew while it was read'); }
					bytes.set(value, range.start + range.filled);
					range.filled += value.byteLength;
					if (ranges[current] !== range) { continue; }
					while (current < count && ranges[current].start + ranges[current].filled === ranges[current].end) { current++; }
					stream.received = current === count ? total : ranges[current].start + ranges[current].filled;
					settle();
				}
				if (range.filled !== length) { throw new Error('image shrank while it was read'); }
			} catch (error) {
				cancel();
				throw error;
			} finally { controller.signal.removeEventListener('abort', cancel); }
		};
		try {
			signal?.throwIfAborted();
			signal?.addEventListener('abort', abort, { once: true });
			await Promise.all(ranges.map(read));
			return bytes.buffer as ArrayBuffer;
		} catch (error) {
			abort();
			stream.error = error instanceof Error ? error : new Error(String(error));
			settle();
			throw stream.error;
		} finally { signal?.removeEventListener('abort', abort); }
	})();
	return { stream, done };
}

/** Observe the read and decode together. A failed transfer must be handled
 * even if WASM is still starting. Only work after the last byte extends
 * the decode phase beyond the read on the critical path. */
export async function decodeTiffStream<T>(
	local: ReturnType<typeof readResponseAsStream>,
	decode: (stream: TiffImageStream) => Promise<T>,
) {
	const [{ buffer, readEnd }, decoded] = await Promise.all([
		local.done.then(buffer => ({ buffer, readEnd: performance.now() })),
		decode(local.stream),
	]);
	return { buffer, readEnd, decoded, decodeTailMs: performance.now() - readEnd };
}
