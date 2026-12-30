import { readResponseAsStream, readSourceStream } from './tiff-stream-prefix.js';

export const STREAMED_TIFF_MIN_BYTES = 8 * 1024 * 1024;
const FILE_PREVIEW_THRESHOLD = 256 * 1024 * 1024;
type PendingRead = {
	uri: string;
	tag: string;
	controller: AbortController;
	result: Promise<ReturnType<typeof readResponseAsStream>>;
};
type PendingBytes = {
	uri: string;
	tag: string;
	controller: AbortController;
	bytes: Promise<ArrayBuffer>;
	expiry?: ReturnType<typeof setTimeout>;
};
// The host and the viewer are separate bundles in this page. The selected
// URL and its revision must both match before the viewer takes the stream.
const page = globalThis as typeof globalThis & {
	__tiffSelectedRead?: PendingRead;
	__selectedSourceBytes?: PendingBytes;
	__siblingUrl?: SiblingLookup;
};

/** Formats whose processors read the whole source (DecodeWorkerClient.fetchArrayBuffer). */
const WHOLE_SOURCE_FORMATS = new Set(['exr', 'hdr', 'npy', 'pfm']);

/** Every whole read of the IDE selection, including a retry after a failed
 * prefetch, must still name the revision that supplied the header. */
async function fetchEditorFile(uri: string, size: number, tag: string, signal?: AbortSignal): Promise<Response> {
	const response = await fetch(uri, {
		headers: { 'If-Match': tag }, signal, mode: 'same-origin', redirect: 'error',
	});
	if (response.status !== 200 || !response.body || response.headers.get('ETag') !== tag
		|| Number(response.headers.get('Content-Length')) !== size) {
		await response.body?.cancel();
		throw new Error('Selected file changed or returned an invalid response');
	}
	return response;
}

/** Ordinary web and VS Code URLs retain their own read policy. */
export function fetchSource(uri: string, signal?: AbortSignal): Promise<Response> {
	const file = selectedFile(uri);
	return file?.tag ? fetchEditorFile(uri, file.source.size, file.tag, signal) : fetch(uri, { signal });
}

/**
 * Read the IDE's selected file whole while the viewer starts, for formats
 * that read the whole source anyway; the viewer would otherwise request it
 * only after its modules load. TIFF streams instead (`startSelectedTiff`).
 * The bytes are taken once by `takeSelectedSource`, and dropped if the viewer
 * selects anything else or has not taken them a minute after they arrive.
 */
export function startSelectedSource(uri: string, size: number, hint: string | undefined, tag?: string): void {
	if (!tag || !hint || !WHOLE_SOURCE_FORMATS.has(hint) || !Number.isSafeInteger(size) || size <= 0
		|| size > FILE_PREVIEW_THRESHOLD || page.__selectedSourceBytes) { return; }
	const controller = new AbortController();
	// One request: the IDE server has two file threads, and taking both here
	// delayed the viewer's own module loads more than it saved (measured).
	const bytes = (async () => {
		const response = await fetchEditorFile(uri, size, tag, controller.signal);
		const buffer = await response.arrayBuffer();
		if (buffer.byteLength !== size) { throw new Error('Short read of the selected file'); }
		return buffer;
	})();
	const pending: PendingBytes = { uri, tag, controller, bytes };
	page.__selectedSourceBytes = pending;
	bytes.then(() => {
		// Once taken, neither a timer nor a load signal should retain
		// the resolved promise and its entire source buffer.
		if (page.__selectedSourceBytes !== pending) { return; }
		pending.expiry = setTimeout(() => {
			if (page.__selectedSourceBytes === pending) { delete page.__selectedSourceBytes; }
		}, 60_000);
	}, () => {
		if (page.__selectedSourceBytes === pending) { delete page.__selectedSourceBytes; }
	});
}

/** The selected file's early whole read, once, when it is the file `uri` names. */
export function takeSelectedSource(uri: string, signal?: AbortSignal): Promise<ArrayBuffer> | undefined {
	const pending = page.__selectedSourceBytes;
	if (!pending || pending.uri !== uri) { return; }
	delete page.__selectedSourceBytes;
	clearTimeout(pending.expiry);
	if (!signal) { return pending.bytes; }
	const { controller } = pending;
	const abort = () => controller.abort();
	if (signal.aborted) { abort(); }
	else { signal.addEventListener('abort', abort, { once: true }); }
	return pending.bytes.finally(() => signal.removeEventListener('abort', abort));
}

/** Whether `uri` is already being read whole (`startSelectedSource`). */
export function selectedSourceReadStarted(uri: string): boolean {
	return page.__selectedSourceBytes?.uri === uri;
}

export function startSelectedTiff(uri: string, size: number, tag?: string): void {
	if (!tag || !Number.isSafeInteger(size) || size <= 0 || size > FILE_PREVIEW_THRESHOLD || page.__tiffSelectedRead) { return; }
	const controller = new AbortController();
	const result = (async () => {
		// Keep one loopback thread available for scripts and WASM while
		// this early transfer runs. Splitting it delayed the first frame.
		const response = await fetchEditorFile(uri, size, tag, controller.signal);
		const read = readResponseAsStream(response.body!, size);
		// The body can fail before the viewer has installed its listeners.
		void read.done.catch(() => {});
		return read;
	})();
	void result.catch(() => {});
	page.__tiffSelectedRead = { uri, tag, controller, result };
}

/** Whether the host started reading `uri` whole (`startSelectedTiff`). */
export function selectedTiffReadStarted(uri: string): boolean {
	return page.__tiffSelectedRead?.uri === uri;
}

export function takeSelectedTiff(uri: string, signal?: AbortSignal) {
	const pending = page.__tiffSelectedRead;
	if (!pending || pending.uri !== uri) { return; }
	delete page.__tiffSelectedRead;
	const { controller } = pending;
	const abort = () => controller.abort();
	if (signal?.aborted) { abort(); }
	else { signal?.addEventListener('abort', abort, { once: true }); }
	return pending.result;
}

/** Finds the file at `path`, relative to the folder of the opened file `uri`, among the files a page host holds. */
export type SiblingLookup = (uri: string, path: string) => string | undefined;

/** For hosts whose addresses say nothing about folders, such as a browser's blob: URLs. */
export function setSiblingLookup(lookup: SiblingLookup): void {
	page.__siblingUrl = lookup;
}

/** The address of the file at `path`, relative to the folder of `uri`; undefined when the host does not have it. */
export function siblingUrl(uri: string, path: string): string | undefined {
	if (page.__siblingUrl) { return page.__siblingUrl(uri, path); }
	try { return new URL(path.split('/').map(encodeURIComponent).join('/'), uri).href; } catch { return undefined; }
}

export interface RangeSource {
	/** Concurrent reads available for large local files. */
	readonly parallelReads?: number;
	readonly size: number;
	readRows?(start: number, stride: number, width: number, count: number, signal?: AbortSignal): Promise<ArrayBuffer>;
	stream(start: number, length: number, signal?: AbortSignal): ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>;
	read(start: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
}

/** Split large whole-file reads only after startup. For smaller inputs
 * stream setup can cost as much as the transfer it replaces. */
export function readParallel(source?: RangeSource, signal?: AbortSignal) {
	if (!source || source.size < 64 * 1024 * 1024 || source.size > FILE_PREVIEW_THRESHOLD) { return; }
	if (source.parallelReads && source.parallelReads > 1) {
		return readSourceStream(source, source.parallelReads, signal);
	}
}

function browserFileSource(file: File): RangeSource {
	return {
		size: file.size, parallelReads: 4,
		stream: (start, length) => file.slice(start, start + length).stream(),
		async read(start, length, signal) {
			signal?.throwIfAborted();
			const bytes = await file.slice(start, start + length).arrayBuffer();
			signal?.throwIfAborted();
			if (bytes.byteLength !== length) { throw new Error('Short file read'); }
			return new Uint8Array(bytes);
		},
	};
}

// Only the selected, same-origin IDE endpoint supports conditional reads.
// Keep the original revision for every request, including after a cache restore.
function editorFileSource(uri: string, size: number, tag: string): RangeSource {
	async function range(start: number, length: number, signal?: AbortSignal) {
		const last = start + length - 1;
		const response = await fetch(uri, {
			headers: { Range: `bytes=${start}-${last}`, 'If-Match': tag },
			mode: 'same-origin', redirect: 'error', signal,
		});
		if (response.status !== 206 || !response.body || response.headers.get('ETag') !== tag
			|| response.headers.get('Content-Range') !== `bytes ${start}-${last}/${size}`
			|| Number(response.headers.get('Content-Length')) !== length) {
			await response.body?.cancel();
			throw new Error('Selected file changed or returned an invalid range');
		}
		return response;
	}
	return {
		// The IDE loopback server has two file-serving threads.
		size, parallelReads: 2,
		async readRows(start, stride, width, count, signal) {
			const rows = new URL('rows', uri);
			rows.search = new URLSearchParams({
				start: String(start), stride: String(stride), width: String(width), count: String(count),
			}).toString();
			const response = await fetch(rows, {
				headers: { 'If-Match': tag }, mode: 'same-origin', redirect: 'error', signal,
			});
			if (response.status !== 200 || response.headers.get('ETag') !== tag
				|| Number(response.headers.get('Content-Length')) !== width * count) {
				await response.body?.cancel();
				throw new Error('Selected file changed or returned invalid rows');
			}
			return response.arrayBuffer();
		},
		async stream(start, length, signal) { return (await range(start, length, signal)).body!; },
		async read(start, length, signal) {
			return new Uint8Array(await (await range(start, length, signal)).arrayBuffer());
		},
	};
}

let selected: { uri: string; source: RangeSource; file?: File; header?: Uint8Array; tag?: string } | undefined;

let remoteHeader: { uri: string; size: number; header: Uint8Array } | undefined;

/** A validated range from the URL probe, consumed once for this selection. */
export function takeRemoteHeader(uri: string) {
	if (remoteHeader?.uri !== uri) { return; }
	const result = remoteHeader;
	remoteHeader = undefined;
	return result;
}

export function selectFile(uri?: string, file?: File, size?: number, tag?: string, header?: Uint8Array) {
	const pending = page.__tiffSelectedRead;
	if (pending && (pending.uri !== uri || pending.tag !== tag)) {
		pending.controller.abort();
		delete page.__tiffSelectedRead;
	}
	const early = page.__selectedSourceBytes;
	if (early && (early.uri !== uri || early.tag !== tag)) {
		clearTimeout(early.expiry);
		early.controller.abort();
		delete page.__selectedSourceBytes;
	}
	selected = undefined;
	remoteHeader = undefined;
	if (uri?.startsWith('blob:') && file) {
		selected = { uri, file, header, source: browserFileSource(file) };
	} else if (tag && size && Number.isSafeInteger(size) && size > 0
		&& new URLSearchParams(location.search).get('host') === 'jetbrains'
		&& uri === new URL('../source', location.href).href) {
		selected = { uri, tag, header, source: editorFileSource(uri, size, tag) };
	} else if (uri && /^https?:/.test(uri) && !tag && !file && header && size) {
		remoteHeader = { uri, header, size };
	}
}

export function selectedFile(uri: string) {
	return selected?.uri === uri ? selected : undefined;
}

/** Small selections have the entire input before planning. Let the Rust
 * plan request workers only if the decoded raster warrants them. */
export function smallTiffSource(uri: string) {
	const source = selectedFile(uri)?.source;
	return source && source.size < STREAMED_TIFF_MIN_BYTES ? source : undefined;
}

/** The file-backed TIFF planner probes only large local sources. */
export function largeTiffSource(uri: string) {
	const source = selectedFile(uri)?.source;
	return source && source.size > FILE_PREVIEW_THRESHOLD ? source : undefined;
}
