"use strict";

/**
 * Which JPEG coding process a file uses, read from its frame header.
 *
 * Browsers decode only 8-bit baseline and progressive JPEG. Given anything
 * else Chromium still reports the image size from the header and then draws
 * nothing, so without this check a lossless or 12-bit `.jpg` opened as an
 * empty canvas with no error at all.
 */

export type JpegProcess =
	| { kind: 'native'; components?: number; incomplete?: boolean }
	| { kind: 'lossless'; precision: number; components: number }
	| { kind: 'jpeg-ls'; precision: number; components: number }
	| { kind: 'arithmetic'; precision: number; components: number }
	| { kind: 'extended'; precision: number; components: number }
	| { kind: 'unsupported'; description: string };

/** Enough for the frame header after a maximal APP1 (Exif) segment. */
export const JPEG_HEAD_BYTES = 131_072;

/**
 * The marker segments up to the first scan (SOS included), with their payload
 * between `start` and `end`. A payload may run past the end of `bytes`; the
 * walk then ends after it. Fill bytes and stray data between are skipped.
 */
export function* jpegSegments(bytes: Uint8Array): Generator<{ marker: number; start: number; end: number }> {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) { return; }
	let at = 2;
	while (at + 4 <= bytes.length) {
		const marker = bytes[at + 1];
		if (bytes[at] !== 0xff || marker === 0xff || marker === 0x00) { at += 1; continue; }
		if (marker === 0xd9) { return; }
		if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) { at += 2; continue; }
		const start = at + 4;
		const end = at + 2 + Math.max(2, (bytes[at + 2] << 8) | bytes[at + 3]);
		yield { marker, start, end };
		if (marker === 0xda) { return; }
		at = end;
	}
}

/**
 * The process named by the first SOF marker in `bytes`. A prefix that ends
 * before one is `incomplete`; in a whole file the browser is the best guess.
 */
export function jpegProcess(bytes: Uint8Array): JpegProcess {
	for (const { marker, start } of jpegSegments(bytes)) {
		if (marker === 0xda) { return { kind: 'native' }; }
		// SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC), and JPEG-LS's SOF55.
		const frame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (!frame && marker !== 0xf7) { continue; }
		if (start + 5 >= bytes.length) { break; }
		const precision = bytes[start];
		const components = bytes[start + 5];
		if (marker === 0xf7) { return { kind: 'jpeg-ls', precision, components }; }
		if (marker === 0xc3) { return { kind: 'lossless', precision, components }; }
		if ((marker === 0xc9 || marker === 0xca) && precision === 8) { return { kind: 'arithmetic', precision, components }; }
		if (marker >= 0xc9) {
			return { kind: 'unsupported', description: `${precision}-bit ${marker === 0xcb ? 'lossless ' : ''}arithmetic coding` };
		}
		if (marker >= 0xc5) { return { kind: 'unsupported', description: 'hierarchical coding' }; }
		// 12-bit Huffman DCT, sequential or progressive.
		if (precision === 12) { return { kind: 'extended', precision, components }; }
		if (precision !== 8) { return { kind: 'unsupported', description: `${precision}-bit samples` }; }
		return { kind: 'native', components };
	}
	return { kind: 'native', incomplete: true };
}

/** The first `limit` bytes of a resource, cancelling the rest of the read. */
export async function readResourceHead(src: string, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
	const response = await fetch(src, { signal, headers: { Range: `bytes=0-${limit - 1}` } });
	if (!response.ok) { throw new Error(`HTTP ${response.status}`); }
	if (!response.body) { return new Uint8Array(await response.arrayBuffer()).subarray(0, limit); }
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		while (length < limit) {
			const { done, value } = await reader.read();
			if (done) { break; }
			const keep = value.subarray(0, Math.min(value.length, limit - length));
			chunks.push(keep);
			length += keep.length;
		}
	} finally {
		try { await reader.cancel(); } catch { /* already complete */ }
	}
	const head = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) { head.set(chunk, offset); offset += chunk.length; }
	return head;
}
