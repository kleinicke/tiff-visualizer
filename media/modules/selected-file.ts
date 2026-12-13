export interface RangeSource {
	readonly size: number;
	readRows?(start: number, stride: number, width: number, count: number, signal?: AbortSignal): Promise<ArrayBuffer>;
	stream(start: number, length: number, signal?: AbortSignal): ReadableStream<Uint8Array> | Promise<ReadableStream<Uint8Array>>;
	read(start: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
}

function browserFileSource(file: File): RangeSource {
	return {
		size: file.size,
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
		size,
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

let selected: { uri: string; source: RangeSource; file?: File; header?: Uint8Array } | undefined;

export function selectFile(uri?: string, file?: File, size?: number, tag?: string, header?: Uint8Array) {
	selected = undefined;
	if (uri?.startsWith('blob:') && file) {
		selected = { uri, file, header, source: browserFileSource(file) };
	} else if (tag && size && Number.isSafeInteger(size) && size > 0
		&& new URLSearchParams(location.search).get('host') === 'jetbrains'
		&& uri === new URL('../source', location.href).href) {
		selected = { uri, header, source: editorFileSource(uri, size, tag) };
	}
}

export function selectedFile(uri: string) {
	return selected?.uri === uri ? selected : undefined;
}

/** The file-backed TIFF planner probes only large local sources. */
export function largeTiffSource(uri: string) {
	const source = selectedFile(uri)?.source;
	return source && source.size > 256 * 1024 * 1024 ? source : undefined;
}
