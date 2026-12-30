/**
 * Image sources the extension host pushes when the viewer switches to
 * another local file of a collection (src/imagePreview/source-push.ts). The
 * host offers one with `switchToImage`; the source is requested only when a
 * processor actually reads it, so an image the viewer serves from its own
 * cache costs no read. The page's first image travels the same way, through
 * the bootstrap script in the webview HTML.
 *
 * The host also offers the collection's next image (`prefetchSource`). Its
 * bytes are requested once the current image has loaded and kept until the
 * viewer switches: to that file, unchanged since (same size and version), the
 * switch reads nothing; anything else drops them.
 */

import { releaseBuffer } from './release-buffer.js';
import { createTiffStream } from './tiff-stream-prefix.js';

type HostChannel = { postMessage: (message: unknown) => unknown };
type Offer = { uri: string; token: string; size: number; version: number | string };

/** Chunks of a request that stop arriving are asked for again, from the first missing byte. */
const STALL_MS = 5000;
const MAX_RETRIES = 3;

let channel: HostChannel | null = null;
let offered: Offer | null = null;
let cancelActive: (() => void) | null = null;
type Prefetch = { offer: Offer; bytes: Promise<ArrayBuffer> | null; cancel: (() => void) | null };
/** The collection's next image. */
let prefetch: Prefetch | null = null;
/** A prefetch the current switch will read; the next prefetch offer must not drop it. */
let claimed: Prefetch | null = null;

export function setPushedSourceChannel(host: HostChannel): void {
	channel = host;
}

/** The host will push `uri` (`size` bytes, revision `version`) on a request carrying `token`. */
export function offerPushedSource(uri: string, token: string, size: number, version: number | string = 0, rangesOnly = false): void {
	rangeOffer = { uri, token, size, version, rangesOnly };
	cancelActive?.();
	claimed?.cancel?.();
	claimed = null;
	offered = null;
	if (rangesOnly) { dropPrefetch(); return; }
	// A switch can beat the scheduled prefetch. Use its fresh host token
	// unless a transfer is already in flight or complete.
	if (prefetch?.bytes && sameFile(prefetch.offer, uri, size, version)) {
		claimed = prefetch;
		prefetch = null;
		return;
	}
	dropPrefetch();
	offered = { uri, token, size, version };
}

/** The collection's next image, to request once the viewer is idle. */
export function offerPrefetch(uri: string, token: string, size: number, version: number | string): void {
	if (prefetch && sameFile(prefetch.offer, uri, size, version)) {
		// Keep the bytes; later requests use the host's newest token.
		prefetch.offer.token = token;
		return;
	}
	dropPrefetch();
	prefetch = { offer: { uri, token, size, version }, bytes: null, cancel: null };
}

/** Starts the offered prefetch; call when the current image has finished loading. */
export function startPrefetch(): void {
	// One request at a time: each replaces the host's previous push.
	if (!prefetch || prefetch.bytes || cancelActive || claimed?.cancel) { return; }
	const entry = prefetch;
	// Once settled there is nothing left to cancel.
	entry.bytes = receive(entry.offer, undefined, cancel => { entry.cancel = cancel; }, () => { entry.cancel = null; });
	// A failed prefetch is simply not there to use.
	entry.bytes.catch(() => {
		if (prefetch === entry) { prefetch = null; }
		if (claimed === entry) { claimed = null; }
	});
}

/**
 * The pushed source of `uri`: the prefetched bytes, or the offered source
 * requested now. Null when neither exists. Rejects when the host reports an
 * error, the chunks stall, a newer switch replaces this one, or `signal`
 * aborts; callers then fetch instead.
 */
export function takePushedSource(uri: string, signal?: AbortSignal): Promise<ArrayBuffer> | null {
	if (!channel) { return null; }
	if (claimed?.bytes && claimed.offer.uri === uri) {
		const { bytes, cancel } = claimed;
		claimed = null;
		// Still arriving: a newer switch must be able to stop it, or it would
		// stall, ask again and replace that switch's push.
		cancelActive = cancel;
		// The prefetch started before this switch had an abort signal.
		if (signal?.aborted) {
			cancel?.();
			return Promise.reject(new DOMException('Load superseded', 'AbortError'));
		}
		if (!signal || !cancel) { return bytes; }
		signal.addEventListener('abort', cancel, { once: true });
		return bytes.finally(() => signal.removeEventListener('abort', cancel));
	}
	if (!offered || offered.uri !== uri) { return null; }
	const offer = offered;
	offered = null;
	cancelActive?.();
	return receive(offer, signal, cancel => { cancelActive = cancel; });
}

/** A collection TIFF can decode complete strips while the rest arrives.
 * Already prefetched files stay on the ordinary whole-buffer path. */
export function takePushedTiffStream(uri: string, minimum: number, signal?: AbortSignal) {
	if (!channel || !offered || offered.uri !== uri || offered.size < minimum) { return null; }
	const offer = offered;
	offered = null;
	cancelActive?.();
	const progress = createTiffStream(offer.size);
	const done = receive(offer, signal, cancel => { cancelActive = cancel; }, undefined, progress);
	return { stream: progress.stream, done };
}

function sameFile(offer: Offer, uri: string, size: number, version: number | string): boolean {
	return offer.uri === uri && offer.size === size && offer.version === version;
}

export function dropPrefetch(): void {
	prefetch?.cancel?.();
	prefetch = null;
}

function receive(
	offer: Offer,
	signal: AbortSignal | undefined,
	onCancel: (cancel: () => void) => void,
	onSettled?: () => void,
	progress?: ReturnType<typeof createTiffStream>,
): Promise<ArrayBuffer> {
	const host = channel!;
	const { token, size } = offer;
	return new Promise<ArrayBuffer>((resolve, reject) => {
		let bytes: Uint8Array<ArrayBuffer> | null = null;
		let received = 0;
		let retries = 0;
		let idle: ReturnType<typeof setTimeout> | undefined;
		const finish = (error: Error | null) => {
			clearTimeout(idle);
			window.removeEventListener('message', onChunk);
			signal?.removeEventListener('abort', onAbort);
			if (cancelActive === cancel) { cancelActive = null; }
			onSettled?.();
			if (progress) {
				progress.stream.error = error;
				progress.settle();
			}
			if (error) { reject(error); } else { resolve(bytes!.buffer); }
		};
		const cancel = () => finish(new DOMException('Pushed source replaced', 'AbortError'));
		const onAbort = () => finish(new DOMException('Load superseded', 'AbortError'));
		const request = () => {
			clearTimeout(idle);
			idle = setTimeout(() => {
				if (++retries > MAX_RETRIES) { finish(new Error('Pushed image source stalled')); } else { request(); }
			}, STALL_MS);
			try {
				host.postMessage({ type: 'sourceRequest', token, offset: received,
					...(progress && !received && !retries ? { allowPreview: true } : {}) });
			} catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
		};
		function onChunk(event: MessageEvent) {
			const chunk = event.data;
			if (chunk?.type !== 'sourceChunk' || chunk.token !== token) { return; }
			if (chunk.error) { finish(new Error(String(chunk.error))); return; }
			// A chunk of a push this request has since replaced.
			if (chunk.offset !== received) { return; }
			if (progress && !received && chunk.rawPreview) {
				progress.stream.rawPreview = { ...chunk.rawPreview, token };
				bytes = new Uint8Array(0);
				finish(null);
				return;
			}
			if (!(chunk.bytes instanceof Uint8Array) || !chunk.bytes.byteLength) {
				finish(new Error('Invalid source chunk'));
				return;
			}
			const count = chunk.bytes.byteLength;
			if (received + count > size) { finish(new Error('Pushed image source is larger than announced')); return; }
			if (!bytes && count === size && chunk.bytes.byteOffset === 0
				&& chunk.bytes.buffer.byteLength === size) {
				bytes = chunk.bytes;
			} else {
				try { bytes ??= new Uint8Array(size); }
				catch (error) { finish(error instanceof Error ? error : new Error(String(error))); return; }
				bytes.set(chunk.bytes, received);
				releaseBuffer(chunk.bytes);
			}
			received += count;
			if (progress) {
				progress.stream.bytes = bytes;
				progress.stream.received = received;
				progress.settle();
			}
			if (received === size) { finish(null); return; }
			retries = 0;
			clearTimeout(idle);
			idle = setTimeout(request, STALL_MS);
		}
		if (signal?.aborted) { onAbort(); return; }
		onCancel(cancel);
		signal?.addEventListener('abort', onAbort);
		window.addEventListener('message', onChunk);
		request();
	});
}

/** The current image's offer, kept after its whole-file read for byte-range pushes. */
let rangeOffer: (Offer & { rangesOnly: boolean }) | null = null;
let rangeId = 0;

/** Only range-only offers can replace the one-byte size probe on a local TIFF. */
export function offeredRangeSize(uri: string): number | undefined {
	return rangeOffer?.rangesOnly && rangeOffer.uri === uri ? rangeOffer.size : undefined;
}

/** A collection switch can evict a token before the first byte is requested. */
export class ExpiredRangeOffer extends Error {}

/**
 * The token and size under which the host pushes byte ranges of `uri`: the
 * current collection image, or the page's first image (whose bootstrap the
 * host pushed). Null when the host offered no push for it.
 */
function rangeSource(uri: string): { token: string; size: number } | null {
	if (rangeOffer?.uri === uri) { return rangeOffer; }
	const warmup = (globalThis as { __tiffVisualizerDecoderWarmup?: { imageSourceUri?: string; pushToken?: string | null; pushedBytes?: number } })
		.__tiffVisualizerDecoderWarmup;
	return warmup?.pushToken && warmup.imageSourceUri === uri && Number(warmup.pushedBytes) > 0
		? { token: warmup.pushToken, size: Number(warmup.pushedBytes) } : null;
}

/** Whether the host sends `uri` whole: the current collection image, or the page's first image. */
export function isSourceOffered(uri: string): boolean {
	const warmup = (globalThis as { __tiffVisualizerDecoderWarmup?: { imageSourceUri?: string; imageBufferPromise?: unknown } })
		.__tiffVisualizerDecoderWarmup;
	return (rangeOffer?.uri === uri && !rangeOffer.rangesOnly) || (warmup?.imageSourceUri === uri && !!warmup.imageBufferPromise);
}

/**
 * Has the host push bytes `offset..offset + length` of `uri` (the extension
 * host reads local files faster than the webview fetches its resource URI)
 * and hands them to `take` in file order. Returns null when the host offers
 * no push for `uri` or knows it at another size than `size`; the promise
 * rejects on a host error, a 5 s stall or `signal`.
 */
export function pushSourceRange(
	uri: string, size: number, offset: number, length: number,
	take: (chunk: Uint8Array) => void, signal?: AbortSignal,
): Promise<void> | null {
	const host = channel;
	const source = rangeSource(uri);
	if (!host || !source || source.size !== size || length < 1) { return null; }
	const { token } = source;
	const id = ++rangeId;
	return new Promise<void>((resolve, reject) => {
		let at = offset;
		let idle: ReturnType<typeof setTimeout> | undefined;
		const finish = (error: Error | null) => {
			clearTimeout(idle);
			window.removeEventListener('message', onChunk);
			signal?.removeEventListener('abort', onAbort);
			if (error) { reject(error); } else { resolve(); }
		};
		const onAbort = () => {
			host.postMessage({ type: 'sourceRangeCancel', token, id });
			finish(new DOMException('Load superseded', 'AbortError'));
		};
		const fail = (reason: string) => {
			host.postMessage({ type: 'sourceRangeCancel', token, id });
			finish(new Error(reason));
		};
		const stalled = () => fail('Pushed source range stalled');
		function onChunk(event: MessageEvent) {
			const chunk = event.data;
			if (chunk?.type !== 'sourceRangeChunk' || chunk.token !== token || chunk.id !== id) { return; }
			if (chunk.error) {
				if (chunk.expired && at === offset) {
					if (rangeOffer?.token === token) { rangeOffer = null; }
					finish(new ExpiredRangeOffer(String(chunk.error)));
				} else { finish(new Error(String(chunk.error))); }
				return;
			}
			const bytes = chunk.bytes;
			if (!(bytes instanceof Uint8Array) || !bytes.byteLength || chunk.offset !== at || at + bytes.byteLength > offset + length) {
				fail('Pushed source range out of order');
				return;
			}
			at += bytes.byteLength;
			try { take(bytes); } catch (error) { fail(String((error as Error)?.message ?? error)); return; }
			if (at === offset + length) { finish(null); return; }
			clearTimeout(idle);
			idle = setTimeout(stalled, STALL_MS);
		}
		if (signal?.aborted) { finish(new DOMException('Load superseded', 'AbortError')); return; }
		signal?.addEventListener('abort', onAbort);
		window.addEventListener('message', onChunk);
		idle = setTimeout(stalled, STALL_MS);
		host.postMessage({ type: 'sourceRangeRequest', token, id, offset, length });
	});
}

let regionId = 0;

type Region = { x: number; y: number; width: number; height: number };

/** A compressed file returns the full encoded strips enclosing the crop. */
export function readPushedBytes(token: string, rect: Region, signal?: AbortSignal) {
	const host = channel;
	if (!host || signal?.aborted) { return null; }
	const id = ++regionId;
	return new Promise<Uint8Array | null>(resolve => {
		const stop = () => finish(null);
		const timer = setTimeout(stop, 10000);
		function finish(data: Uint8Array | null) {
			clearTimeout(timer);
			window.removeEventListener('message', receive);
			signal?.removeEventListener('abort', stop);
			resolve(data);
		}
		function receive(event: MessageEvent) {
			const message = event.data;
			if (message?.type !== 'rawRegion' || message.token !== token || message.id !== id) { return; }
			const bytes = message.bytes;
			finish(bytes instanceof Uint8Array ? bytes : null);
		}
		window.addEventListener('message', receive);
		signal?.addEventListener('abort', stop, { once: true });
		host.postMessage({ ...rect, type: 'rawRegionRequest', token, id });
	});
}

/** Match the region decoder’s float carrier, including exact u8/u16 values. */
export async function readPushedRegion(token: string, rect: Region, signal?: AbortSignal, bits = 32, channels = 1) {
	const bytes = await readPushedBytes(token, rect, signal);
	const count = rect.width * rect.height * channels;
	if (!bytes || bytes.byteLength !== count * bits / 8) { return null; }
	if (bits === 8) { return new Float32Array(bytes); }
	if (bits !== 16 && bits !== 32) { return null; }
	const aligned = bytes.byteOffset % (bits / 8) ? bytes.slice() : bytes;
	return bits === 16
		? new Float32Array(new Uint16Array(aligned.buffer, aligned.byteOffset, count))
		: new Float32Array(aligned.buffer, aligned.byteOffset, count);
}
