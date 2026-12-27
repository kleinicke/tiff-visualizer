"use strict";
import { RequestScheduler } from './request-scheduler.js';

/** HTTP orchestration only. TIFF byte interpretation lives in the Rust core. */
export type Slice = { offset: number, length: number };
const HEADER_BLOCK = 16 * 1024;
const CACHE_BYTES = 16 * 1024 * 1024;

function aborted(signal?: AbortSignal): void {
	if (signal?.aborted) { throw new DOMException('TIFF request cancelled', 'AbortError'); }
}

/** Pauses before each repeated request, in milliseconds. */
const RETRY_DELAYS = [250, 1000, 3000];
const MAX_RETRY_DELAY = 10_000;

class BusyServerError extends Error {
	constructor(message: string, readonly retryAfterMs: number) { super(message); }
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		const cancel = () => { clearTimeout(timer); reject(new DOMException('TIFF request cancelled', 'AbortError')); };
		const timer = setTimeout(() => { signal?.removeEventListener('abort', cancel); resolve(); }, ms);
		signal?.addEventListener('abort', cancel, { once: true });
	});
}

/** A bounded in-memory range cache; partial HTTP responses never enter disk cache. */
export class TiffRangeSource {
	private readonly cache = new Map<string, { promise: Promise<ArrayBuffer>, size: number }>();
	private bytes = 0;
	private size: number | null = null;
	private readonly scheduler = new RequestScheduler(16);
	constructor(private readonly url: string, private loadSignal?: AbortSignal,
		private readonly retryDelays: readonly number[] = RETRY_DELAYS) {}
	get fileSize(): number | null { return this.size; }
	setLoadSignal(signal?: AbortSignal): void {
		if (this.loadSignal?.aborted) { this.cache.clear(); this.bytes = 0; }
		this.loadSignal = signal;
	}

	private request(offset: number, length: number, signal?: AbortSignal, priority = 0): Promise<ArrayBuffer> {
		return this.scheduler.run(() => this.retriedRequest(offset, length, signal), signal, priority);
	}

	/**
	 * A busy bucket answers 429 or 5xx, or drops the connection, for one
	 * request in hundreds. Ask again before giving up on the whole image.
	 */
	private async retriedRequest(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
		for (let attempt = 0; ; attempt++) {
			try {
				return await this.networkRequest(offset, length, signal);
			} catch (error) {
				aborted(signal);
				// `fetch` reports a failed connection as a TypeError.
				const transient = error instanceof TypeError || error instanceof BusyServerError;
				if (!transient || attempt >= this.retryDelays.length) { throw error; }
				const asked = error instanceof BusyServerError ? error.retryAfterMs : 0;
				await pause(Math.min(MAX_RETRY_DELAY, Math.max(asked, this.retryDelays[attempt])), signal);
			}
		}
	}

	private async networkRequest(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
		aborted(signal);
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0
			|| !Number.isSafeInteger(offset + length)) { throw new Error('Invalid TIFF byte range'); }
		if (!length) { return new ArrayBuffer(0); }
		const response = await fetch(this.url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, cache: 'no-store', signal });
		if (response.status !== 206) {
			await response.body?.cancel();
			const message = `TIFF request failed: HTTP ${response.status} ${response.statusText}`;
			if (response.status === 429 || response.status >= 500) {
				throw new BusyServerError(message, 1000 * (Number(response.headers.get('retry-after')) || 0));
			}
			if (!response.ok) { throw new Error(message); }
			throw new Error(`TIFF server must support byte ranges (HTTP ${response.status})`);
		}
		const range = response.headers.get('content-range');
		let expectedLength: number | undefined;
		if (range) {
			const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(range);
			if (!match || Number(match[1]) !== offset || Number(match[2]) >= offset + length) {
				await response.body?.cancel(); throw new Error('TIFF server returned an unexpected range');
			}
			const end = Number(match[2]);
			const size = match[3] === '*' ? this.size : Number(match[3]);
			if (end < offset || (size !== null && (!Number.isSafeInteger(size) || end !== Math.min(size, offset + length) - 1
				|| (this.size !== null && size !== this.size)))) {
				await response.body?.cancel();
				throw new Error('TIFF server returned an inconsistent range');
			}
			expectedLength = end - offset + 1;
			this.size = size;
		}
		// Content-Range may be hidden by CORS. Content-Length is never the file size.
		const data = await response.arrayBuffer();
		if (expectedLength !== undefined && data.byteLength !== expectedLength) {
			throw new Error('TIFF range response length differs from Content-Range');
		}
		if (data.byteLength < length && this.size === null) { this.size = offset + data.byteLength; }
		if (data.byteLength > length) { throw new Error('TIFF range response exceeds requested length'); }
		return data;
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
		this.cache.set(key, { promise, size: length }); this.bytes += length;
		while (this.bytes > CACHE_BYTES && this.cache.size > 1) {
			const oldest = this.cache.keys().next().value!;
			this.bytes -= this.cache.get(oldest)!.size; this.cache.delete(oldest);
		}
		return promise.then(data => { aborted(signal); return data; });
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

/** geotiff.js over HTTP ranges, for a file the Rust decoder refuses. Bypasses the HTTP disk cache. */
export async function openGeotiffFallback(url: string, GeoTIFF: any, signal?: AbortSignal): Promise<any> {
	return GeoTIFF.fromCustomClient({ request: async ({ headers, signal: requestSignal }: any) => {
		const response = await fetch(url, { headers, signal: requestSignal || signal, cache: 'no-store' });
		if (response.status !== 206) {
			await response.body?.cancel();
			if (!response.ok) { throw new Error(`TIFF request failed: HTTP ${response.status} ${response.statusText}`); }
			throw new Error(`TIFF server must support byte ranges (HTTP ${response.status})`);
		}
		return { ok: response.ok, status: response.status,
			getHeader: (name: string) => response.headers.get(name), getData: () => response.arrayBuffer() };
	} }, { blockSize: 64 * 1024, cacheSize: 256, allowFullFile: false }, signal);
}

/** More downloads than decoders, bounded by the worst in-flight tile memory. */
export function remoteTileConcurrency(blockWidth: number, blockHeight: number, channels: number): number {
	const bytes = Math.max(1, blockWidth * blockHeight * Math.max(1, channels) * 16);
	return Math.max(1, Math.min(16, Math.floor(64 * 1024 * 1024 / bytes)));
}
