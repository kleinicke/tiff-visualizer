"use strict";

/**
 * Full-resolution RGBA readback of a large JPEG, off the webview thread.
 *
 * A large JPEG is shown as the browser's own <img> and read back only when a
 * range, colormap or measurement needs its samples. Reading it on the main
 * thread (`drawImage` + `getImageData`) makes Chromium decode the whole image
 * in software there: 150-300 ms for 12-30 MP, a frozen viewer on the first
 * adjustment. A worker's `createImageBitmap` + `OffscreenCanvas` readback
 * returns the same bytes, EXIF orientation, ICC conversion to sRGB, CMYK
 * and greyscale included (checked in Chromium and VS Code's Electron), so it
 * runs right after first paint and the main-thread readback remains only
 * as the fallback.
 *
 * One exception: Chromium applies an HDR gain map (Apple, Ultra HDR,
 * ISO 21496-1) to an <img> but not to `createImageBitmap`, which then differs
 * by one level in places. Such files, found through their MPF or gain-map
 * metadata, keep the main-thread readback.
 */

const ASCII = (text: string) => Array.from(text, c => c.charCodeAt(0));
const MPF = ASCII('MPF\0');
const ISO_GAIN_MAP = ASCII('urn:iso:std:iso:ts:21496:-1');
const XMP = ASCII('http://ns.adobe.com/xap/1.0/\0');
const HDRGM = ASCII('hdrgm');

function startsWith(bytes: Uint8Array, at: number, end: number, prefix: number[]): boolean {
	if (at + prefix.length > end) { return false; }
	for (let i = 0; i < prefix.length; i++) { if (bytes[at + i] !== prefix[i]) { return false; } }
	return true;
}

function contains(bytes: Uint8Array, at: number, end: number, needle: number[]): boolean {
	for (let i = at; i + needle.length <= end; i++) {
		if (bytes[i] === needle[0] && startsWith(bytes, i, end, needle)) { return true; }
	}
	return false;
}

/**
 * Whether the worker readback reproduces the <img> readback for these bytes:
 * a JPEG whose headers up to the first scan carry no multi-picture or
 * gain-map metadata. Anything unexpected (a truncated header) says no.
 */
export function jpegReadbackOffThreadExact(bytes: Uint8Array): boolean {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) { return false; }
	let at = 2;
	while (at + 4 <= bytes.length) {
		if (bytes[at] !== 0xff) { return false; }
		const marker = bytes[at + 1];
		if (marker === 0xff) { at += 1; continue; }
		if (marker === 0xda) { return true; }
		if (marker === 0xd9) { return false; }
		if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { at += 2; continue; }
		const length = (bytes[at + 2] << 8) | bytes[at + 3];
		if (length < 2) { return false; }
		const start = at + 4;
		const end = Math.min(bytes.length, at + 2 + length);
		if (marker === 0xe2 && (startsWith(bytes, start, end, MPF) || startsWith(bytes, start, end, ISO_GAIN_MAP))) { return false; }
		if (marker === 0xe1 && startsWith(bytes, start, end, XMP) && contains(bytes, start + XMP.length, end, HDRGM)) { return false; }
		at += 2 + length;
	}
	return false;
}

// Classic worker from a Blob URL (VS Code webviews allow `worker-src blob:`).
const WORKER_SOURCE = `onmessage = async (event) => {
	try {
		const bitmap = await createImageBitmap(new Blob([event.data], { type: 'image/jpeg' }));
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		const context = canvas.getContext('2d', { willReadFrequently: true });
		context.drawImage(bitmap, 0, 0);
		bitmap.close();
		const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
		postMessage({ width: canvas.width, height: canvas.height, data: data.buffer }, [data.buffer]);
	} catch (error) {
		postMessage({ error: String(error && error.message || error) });
	}
};`;

let workerUrl: string | null = null;

/**
 * Decode `bytes` (transferred) in a fresh worker and read back sRGB RGBA, or
 * null when workers, OffscreenCanvas or the decode are unavailable, or when
 * `signal` aborts first. One worker per image: it holds the decoded bitmap
 * only while it runs and is terminated afterwards.
 */
export function readJpegPixelsOffThread(bytes: ArrayBuffer, signal?: AbortSignal): Promise<ImageData | null> {
	if (signal?.aborted || typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') {
		return Promise.resolve(null);
	}
	let worker: Worker;
	try {
		workerUrl ??= URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
		worker = new Worker(workerUrl);
	} catch {
		return Promise.resolve(null);
	}
	return new Promise<ImageData | null>(resolve => {
		const finish = (result: ImageData | null) => {
			signal?.removeEventListener('abort', onAbort);
			worker.terminate();
			resolve(result);
		};
		const onAbort = () => finish(null);
		signal?.addEventListener('abort', onAbort, { once: true });
		worker.onerror = () => finish(null);
		worker.onmessage = (event: MessageEvent) => {
			const { width, height, data, error } = event.data || {};
			if (error || !(data instanceof ArrayBuffer) || data.byteLength !== width * height * 4) {
				if (error) { console.warn('[JpegReadback] Worker readback failed; reading on the main thread:', error); }
				finish(null);
				return;
			}
			finish(new ImageData(new Uint8ClampedArray(data), width, height));
		};
		try {
			worker.postMessage(bytes, [bytes]);
		} catch {
			finish(null);
		}
	});
}
