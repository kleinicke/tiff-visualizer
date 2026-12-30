"use strict";
import { CACHE_BYTES, HEADER_BLOCK, MAX_HEADER_READ } from './tiff-read-limits.js';
export { HEADER_BLOCK } from './tiff-read-limits.js';
import { RequestScheduler } from './request-scheduler.js';
import { pushSourceRange, ExpiredRangeOffer, offeredRangeSize } from './pushed-source.js';
import { releaseBuffer } from './release-buffer.js';
import { readFileRange } from './ranged-source.js';

export type Slice = { offset: number, length: number };

/** Byte ranges of a TIFF that is read in parts. */
export interface TiffByteSource {
	/** Bytes of a directory or a block index; the source may keep them. May end early at the end of the file. */
	header(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer>;
	/** A whole page of contiguous native samples, if the host offers one. */
	pushRaster?(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> | null;
	/** Compressed blocks. */
	fetch(slices: Slice[], signal?: AbortSignal): Promise<ArrayBuffer[]>;
	/** Known once something was read. */
	readonly fileSize: number | null;
	setLoadSignal?(signal?: AbortSignal): void;
	close(): Promise<void>;
}

function aborted(signal?: AbortSignal): void {
	if (signal?.aborted) { throw new DOMException('TIFF request cancelled', 'AbortError'); }
}

/** A source whose reads take time: it queues them and keeps the directory bytes, up to a limit. */
export abstract class CachedByteSource implements TiffByteSource {
	private readonly cache = new Map<number, { promise: Promise<ArrayBuffer>, pending: boolean }>();
	protected size: number | null = null;
	private readonly scheduler: RequestScheduler;
	constructor(concurrency: number, protected loadSignal?: AbortSignal) { this.scheduler = new RequestScheduler(concurrency); }
	get fileSize(): number | null { return this.size; }
	setLoadSignal(signal?: AbortSignal): void {
		if (this.loadSignal?.aborted) {
			// Reads of the cancelled load are about to fail.
			for (const [key, entry] of this.cache) {
				if (entry.pending) { this.cache.delete(key); }
			}
		}
		this.loadSignal = signal;
	}

	/** Read exactly this range, or less at the end of the file. */
	protected abstract read(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer>;

	private request(offset: number, length: number, signal?: AbortSignal, priority = 0): Promise<ArrayBuffer> {
		return this.scheduler.run(() => {
			aborted(signal);
			if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0
				|| !Number.isSafeInteger(offset + length)) { throw new Error('Invalid TIFF byte range'); }
			return length ? this.read(offset, length, signal) : Promise.resolve(new ArrayBuffer(0));
		}, signal, priority);
	}

	private keep(start: number, promise: Promise<ArrayBuffer>): void {
		const entry = { promise, pending: true };
		promise.then(() => { entry.pending = false; }, () => {
			if (this.cache.get(start) === entry) { this.cache.delete(start); }
		});
		this.cache.set(start, entry);
		if (this.cache.size > CACHE_BYTES / HEADER_BLOCK) {
			this.cache.delete(this.cache.keys().next().value!);
		}
	}

	/** Publish each block before yielding so overlapping readers share the
	 * same transfer. A pan may be cancelled independently of the image load. */
	private blocks(start: number, end: number): Promise<ArrayBuffer>[] {
		const parts: Promise<ArrayBuffer>[] = [];
		while (start < end) {
			const existing = this.cache.get(start);
			if (existing) {
				this.cache.delete(start);
				this.cache.set(start, existing);
				parts.push(existing.promise);
				start += HEADER_BLOCK;
				continue;
			}
			let length = HEADER_BLOCK;
			while (length < MAX_HEADER_READ && start + length < end
				&& !this.cache.has(start + length)) {
				length += HEADER_BLOCK;
			}
			const read = this.request(start, length, this.loadSignal, 1);
			for (let i = 0; i < length; i += HEADER_BLOCK) {
				const part = length === HEADER_BLOCK ? read : read.then(data => data.slice(i, i + HEADER_BLOCK));
				this.keep(start + i, part);
				parts.push(part);
			}
			start += length;
		}
		return parts;
	}

	/** Put the block at `start`, a multiple of `HEADER_BLOCK`, into the cache. */
	seed(start: number, data: ArrayBuffer): void {
		if (!this.cache.has(start)) { this.keep(start, Promise.resolve(data)); }
	}

	async header(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || !Number.isSafeInteger(offset + length) || length > CACHE_BYTES) { throw new Error('TIFF metadata range is too large or invalid'); }
		if (this.size !== null) { length = Math.min(length, Math.max(0, this.size - offset)); }
		aborted(signal);
		if (!length) { return new ArrayBuffer(0); }
		const start = Math.floor(offset / HEADER_BLOCK) * HEADER_BLOCK;
		// A strip or tile index is normally just 4 or 8 bytes. Slice only
		// those bytes, preserving the cached block for other requests.
		if (offset + length <= start + HEADER_BLOCK) {
			const block = await this.blocks(start, offset + length)[0];
			aborted(signal);
			return block.slice(offset - start, offset - start + length);
		}
		const chunks = await Promise.all(this.blocks(start, offset + length));
		aborted(signal);
		const available = chunks.reduce((sum, data) => sum + data.byteLength, 0) - (offset - start);
		const joined = new Uint8Array(Math.max(0, Math.min(available, length)));
		let at = 0;
		for (const [i, data] of chunks.entries()) {
			const skip = i === 0 ? offset - start : 0;
			const count = Math.min(data.byteLength - skip, joined.length - at);
			if (count <= 0) { break; }
			joined.set(new Uint8Array(data, skip, count), at);
			at += count;
		}
		return joined.buffer;
	}

	async fetch(slices: Slice[], signal?: AbortSignal): Promise<ArrayBuffer[]> {
		// Small images and thumbnails often fit in the already-read directory
		// block. Return an independent slice, never retain extra pixel data.
		const active = signal || this.loadSignal;
		return Promise.all(slices.map(async ({ offset, length }) => {
			const start = Math.floor(offset / HEADER_BLOCK) * HEADER_BLOCK;
			const skip = offset - start;
			if (Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(length)
				&& length > 0 && skip + length <= HEADER_BLOCK) {
				const entry = this.cache.get(start);
				if (entry && !entry.pending) {
					const block = await entry.promise;
					aborted(active);
					if (skip + length <= block.byteLength) { return block.slice(skip, skip + length); }
				}
			}
			return this.request(offset, length, active);
		}));
	}
	async close(): Promise<void> { this.cache.clear(); }
}

/** Do not retry a rejected page as a whole, possibly multi-gigabyte file. */
export class TiffRasterReadError extends Error {}

/** A local file whose host answers byte ranges. */
export class FileByteSource extends CachedByteSource {
	constructor(private readonly src: string, total: number, loadSignal?: AbortSignal) {
		super(8, loadSignal);
		this.size = total;
	}
	private pushing = false;
	pushRaster(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> | null {
		if (this.pushing || length < 16 * 1024 * 1024 || offeredRangeSize(this.src) !== this.size) { return null; }
		const active = signal || this.loadSignal;
		let bytes: Uint8Array<ArrayBuffer> | undefined;
		let at = 0;
		const pushed = pushSourceRange(this.src, this.size!, offset, length, chunk => {
			bytes ??= new Uint8Array(length);
			bytes.set(chunk, at);
			at += chunk.byteLength;
			releaseBuffer(chunk);
		}, active);
		if (!pushed) { return null; }
		this.pushing = true;
		return pushed.then(() => {
			if (!bytes || at !== length) { throw new Error('the TIFF image data ends early'); }
			return bytes.buffer;
		}).catch(error => {
			active?.throwIfAborted();
			// Only a missing token, before any bytes arrived, can retry.
			if (error instanceof ExpiredRangeOffer && !bytes) { return this.read(offset, length, active); }
			throw new TiffRasterReadError(error instanceof Error ? error.message : String(error));
		}).finally(() => { this.pushing = false; });
	}
	protected async read(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
		const wanted = Math.min(length, this.size! - offset);
		if (wanted <= 0) { return new ArrayBuffer(0); }
		const { bytes, total } = await readFileRange(this.src, offset, wanted, signal);
		if (total !== this.size || bytes.length !== wanted) { throw new Error('The TIFF file changed while it was open'); }
		return bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer as ArrayBuffer : bytes.slice().buffer;
	}
}

/** A file that is in memory as a whole. */
export class MemoryByteSource implements TiffByteSource {
	constructor(private readonly buffer: ArrayBuffer) {}
	get fileSize(): number { return this.buffer.byteLength; }
	async header(offset: number, length: number): Promise<ArrayBuffer> { return this.buffer.slice(offset, offset + length); }
	async fetch(slices: Slice[]): Promise<ArrayBuffer[]> {
		return slices.map(({ offset, length }) => this.buffer.slice(offset, offset + length));
	}
	async close(): Promise<void> {}
}
