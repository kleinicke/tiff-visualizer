"use strict";

/** Largest file unpacked; the Rust decoder applies the same limit. */
const GUNZIP_MAX_BYTES = 1024 * 1024 * 1024;

export function isGzip(buffer: ArrayBuffer): boolean {
	const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
	return head[0] === 0x1f && head[1] === 0x8b;
}

/**
 * A gzip-compressed source without its compression, inflated by the browser.
 * Null when it is not gzip, or when Rust has to deal with it: several members
 * in one file, damaged data, or more than the limit.
 */
export async function gunzipNative(buffer: ArrayBuffer): Promise<ArrayBuffer | null> {
	if (!isGzip(buffer) || typeof DecompressionStream === 'undefined') { return null; }
	const reader = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) { break; }
			length += value.length;
			if (length > GUNZIP_MAX_BYTES) { void reader.cancel(); return null; }
			chunks.push(value);
		}
	} catch { return null; }
	const plain = new Uint8Array(length);
	let at = 0;
	for (const chunk of chunks) { plain.set(chunk, at); at += chunk.length; }
	return plain.buffer;
}
