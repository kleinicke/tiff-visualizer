"use strict";
import { CachedByteSource, HEADER_BLOCK } from './tiff-byte-source.js';
import { fetchRangeThroughHost, hostRangeAvailable } from './host-range.js';

/** HTTP orchestration only. TIFF byte interpretation lives in the Rust core. */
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

/** Partial HTTP responses; they never enter the disk cache. */
export class TiffRangeSource extends CachedByteSource {
	/** The server refuses this page (CORS); the host reads for it. */
	private throughHost = false;

	constructor(private readonly url: string, loadSignal?: AbortSignal,
		private readonly retryDelays: readonly number[] = RETRY_DELAYS) { super(16, loadSignal); }

	seedHeader({ header, size }: { header: Uint8Array; size: number }): void {
		if (!Number.isSafeInteger(size) || size <= 0 || header.length !== Math.min(size, HEADER_BLOCK)) { return; }
		this.size = size;
		this.seed(0, header.slice().buffer);
	}

	/**
	 * A busy bucket answers 429 or 5xx, or drops the connection, for one
	 * request in hundreds. Ask again before giving up on the whole image.
	 */
	protected async read(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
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

	private async ask(offset: number, length: number, signal?: AbortSignal): Promise<Response> {
		if (this.throughHost) { return fetchRangeThroughHost(this.url, offset, length, signal); }
		try {
			return await fetch(this.url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, cache: 'no-store', signal });
		} catch (error) {
			// The page cannot tell a refusal from a lost connection. A server
			// that answered before refuses nothing.
			if (!(error instanceof TypeError) || this.size !== null || !hostRangeAvailable()) { throw error; }
			aborted(signal);
			const response = await fetchRangeThroughHost(this.url, offset, length, signal);
			this.throughHost = true;
			return response;
		}
	}

	private async networkRequest(offset: number, length: number, signal?: AbortSignal): Promise<ArrayBuffer> {
		aborted(signal);
		const response = await this.ask(offset, length, signal);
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
