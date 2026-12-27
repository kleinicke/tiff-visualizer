"use strict";

import { DecodeWorkerClient } from './decode-worker-client.js';
import { opensUnwrapped } from './format-registry.js';
import { gunzipNative, isGzip } from './gunzip.js';

/**
 * Files compressed as a whole, such as `image.tif.gz`. The file inside becomes
 * a blob URL before a format is chosen, so every decoder reads it like an
 * ordinary file, by range or whole. FITS and NIfTI are not handled here: their
 * decoders inflate the file themselves and keep it for the next plane.
 */

export class GzipSources {
	/** Unpacked images by their own URL: the one on screen, last, and the one before it. */
	private readonly opened = new Map<string, string>();

	constructor(private readonly worker: DecodeWorkerClient) {}

	/** The URL to read an image from: `src`, or the file inside when `resourceUri` names a compressed one. */
	async forImage(src: string, resourceUri: string, signal?: AbortSignal): Promise<string> {
		if (!opensUnwrapped(resourceUri)) { return src; }
		const url = this.opened.get(src) ?? await this.unpack(src, signal);
		this.opened.delete(src);
		this.opened.set(src, url);
		for (const [oldest, oldUrl] of this.opened) {
			if (this.opened.size <= 2) { break; }
			this.opened.delete(oldest);
			URL.revokeObjectURL(oldUrl);
		}
		return url;
	}

	/** Read `src` again next time: the file has changed. */
	forget(src: string): void {
		const url = this.opened.get(src);
		if (url) { URL.revokeObjectURL(url); }
		this.opened.delete(src);
	}

	/** The URL of the file inside `src`, which the caller revokes. */
	async unpack(src: string, signal?: AbortSignal): Promise<string> {
		void this.worker.start();
		const packed = await DecodeWorkerClient.fetchArrayBuffer(src, signal, 'gzip');
		signal?.throwIfAborted();
		// A server may have sent it with `Content-Encoding: gzip`, which the browser undoes.
		const { data } = !isGzip(packed) ? { data: packed } : await DecodeWorkerClient.decodeWithFallback(
			this.worker, 'gzip', packed, src, signal, async buffer => {
				const native = await gunzipNative(buffer);
				if (native) { return { data: native }; }
				const { getWasmModule } = await import('./tiff-wasm-wrapper.js');
				return { data: (await getWasmModule()).gunzip(new Uint8Array(buffer)).buffer };
			});
		signal?.throwIfAborted();
		return URL.createObjectURL(new Blob([data]));
	}
}
