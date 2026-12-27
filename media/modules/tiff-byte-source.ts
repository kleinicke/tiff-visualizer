"use strict";
import { RequestScheduler } from './request-scheduler.js';
import { readFileRange } from './ranged-source.js';

export type Slice = { offset: number, length: number };

/** Byte ranges of a TIFF that is read in parts. */
export interface TiffByteSource {
	/** Bytes of a directory or a block index; the source may keep them. May end early at the end of the file. */
	header(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer>;
	/** Compressed blocks. */
	fetch(slices: Slice[], signal?: AbortSignal): Promise<ArrayBuffer[]>;
	/** Known once something was read. */
	readonly fileSize: number | null;
	setLoadSignal?(signal?: AbortSignal): void;
	close(): Promise<void>;
}

/** Directory bytes are read, and kept, in blocks of this size. */
export const HEADER_BLOCK = 16 * 1024;
const CACHE_BYTES = 16 * 1024 * 1024;

function aborted(signal?: AbortSignal): void {
	if (signal?.aborted) { throw new DOMException('TIFF request cancelled', 'AbortError'); }
}

/** A source whose reads take time: it queues them and keeps the directory bytes, up to a limit. */
export abstract class CachedByteSource implements TiffByteSource {
	private readonly cache = new Map<string, { promise: Promise<ArrayBuffer>, size: number, pending: boolean }>();
	private bytes = 0;
	protected size: number | null = null;
	private readonly scheduler: RequestScheduler;
	constructor(concurrency: number, protected loadSignal?: AbortSignal) { this.scheduler = new RequestScheduler(concurrency); }
	get fileSize(): number | null { return this.size; }
	setLoadSignal(signal?: AbortSignal): void {
		if (this.loadSignal?.aborted) {
			// Reads of the cancelled load are about to fail.
			for (const [key, entry] of this.cache) {
				if (entry.pending) { this.cache.delete(key); this.bytes -= entry.size; }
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

	private keep(key: string, promise: Promise<ArrayBuffer>, size: number): void {
		const entry = { promise, size, pending: true };
		promise.then(() => { entry.pending = false; }, (): void => undefined);
		this.cache.set(key, entry); this.bytes += size;
		while (this.bytes > CACHE_BYTES && this.cache.size > 1) {
			const oldest = this.cache.keys().next().value!;
			this.bytes -= this.cache.get(oldest)!.size; this.cache.delete(oldest);
		}
	}

	private cached(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
		aborted(signal);
		const key = `${offset}:${length}`;
		const existing = this.cache.get(key);
		if (existing) {
			this.cache.delete(key); this.cache.set(key, existing);
			return existing.promise.then(data => { aborted(signal); return data; });
		}
		// Shared header/index reads belong to the image load, not a single viewport.
		// A cancelled pan must not poison an index request needed by the next pan.
		const promise = this.request(offset, length, this.loadSignal, 1).catch(error => {
			if (this.cache.get(key)?.promise === promise) { this.cache.delete(key); this.bytes -= length; }
			throw error;
		});
		this.keep(key, promise, length);
		return promise.then(data => { aborted(signal); return data; });
	}

	/** Put the block at `start`, a multiple of `HEADER_BLOCK`, into the cache. */
	seed(start: number, data: ArrayBuffer): void {
		const key = `${start}:${HEADER_BLOCK}`;
		if (!this.cache.has(key)) { this.keep(key, Promise.resolve(data), HEADER_BLOCK); }
	}

	async header(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || length > CACHE_BYTES) { throw new Error('TIFF metadata range is too large or invalid'); }
		if (this.size !== null) { length = Math.min(length, Math.max(0, this.size - offset)); }
		aborted(signal);
		if (!length) { return new ArrayBuffer(0); }
		const start = Math.floor(offset / HEADER_BLOCK) * HEADER_BLOCK;
		// A strip or tile index is normally just 4 or 8 bytes. Slice only
		// those bytes, preserving the cached block for other requests.
		if (offset + length <= start + HEADER_BLOCK) {
			const block = await this.cached(start, HEADER_BLOCK, signal);
			return block.slice(offset - start, offset - start + length);
		}
		const chunks = await Promise.all(Array.from({ length: Math.ceil((offset + length - start) / HEADER_BLOCK) }, (_, i) =>
			this.cached(start + i * HEADER_BLOCK, HEADER_BLOCK, signal)));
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
		// Pixel ranges remain exact and cancellable. Decoded viewport tiles are
		// already cached by the scene and picker; don't retain another pixel copy.
		return Promise.all(slices.map(slice => this.request(slice.offset, slice.length, signal || this.loadSignal)));
	}
	async close(): Promise<void> { this.cache.clear(); this.bytes = 0; }
}

/** A local file whose host answers byte ranges. */
export class FileByteSource extends CachedByteSource {
	constructor(private readonly src: string, total: number, loadSignal?: AbortSignal) {
		super(8, loadSignal);
		this.size = total;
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
