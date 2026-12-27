import * as vscode from 'vscode';

/**
 * Local image bytes reach the webview faster when the extension host reads
 * them and posts them in chunks than when the webview fetches its resource
 * URI (~1 GB/s against ~520 MB/s; 100 MB NPY, PFM and FITS open 100-150 ms
 * sooner). The host pushes a page's first source right after writing its
 * HTML; the page's inbox (shared/viewer-inbox.ts) keeps chunks that arrive
 * before the bootstrap listens. The bootstrap assembles the chunks into one
 * buffer of the announced size, requests by its page token from the first
 * missing byte if they stop arriving, and falls back to fetching the
 * resource URI after an error chunk or repeated stalls.
 */
export const PUSHED_SOURCE_MIN_BYTES = 1024 * 1024;
/** The next image of a collection is pushed ahead only up to this size. */
export const PREFETCH_MAX_BYTES = 256 * 1024 * 1024;
// On large transfers, 8 MiB messages can delay webview startup until
// nearly the entire file has been posted. Smaller messages leave time
// for the viewer and decoder scripts to load between chunks.
const MIB = 1024 * 1024;

type NodeFs = typeof import('fs');

function nodeFs(): NodeFs | undefined {
	// The browser build of the extension has no filesystem; it keeps fetching.
	if (typeof process === 'undefined' || !process.versions?.node) {
		return undefined;
	}
	try {
		return require('fs') as NodeFs;
	} catch {
		return undefined;
	}
}

export function canPushSource(resource: vscode.Uri): boolean {
	return resource.scheme === 'file' && !!nodeFs();
}

/** Probe a local file before committing to a whole-file push. */
export async function readLocalPrefix(resource: vscode.Uri, length: number): Promise<Uint8Array | undefined> {
	const fs = nodeFs();
	if (!fs || resource.scheme !== 'file') { return; }
	const file = await fs.promises.open(resource.fsPath, 'r');
	try {
		const prefix = new Uint8Array(length);
		const { bytesRead } = await file.read(prefix, 0, length, 0);
		return prefix.subarray(0, bytesRead);
	} finally { await file.close(); }
}

/**
 * Posts bytes `start..size` of `resource` as `sourceChunk` messages tagged
 * with `token`, in file order. Stops quietly once `isCurrent` turns false (a
 * newer request or render, or disposal); any failure is posted as a chunk
 * with an `error`, so the webview falls back instead of waiting.
 */
export async function pushSource(
	webview: vscode.Webview,
	resource: vscode.Uri,
	token: string,
	size: number,
	start: number,
	isCurrent: () => boolean,
): Promise<void> {
	const fs = nodeFs();
	// Smaller messages let these decoders and the UI start sooner. Keep
	// message counts bounded on larger files. EXR regressed with this split.
	const smallChunks = size >= 24 * MIB && size <= 128 * MIB
		&& /\.(?:tiff?|tf2|tf8|btf|geotiff|npy|pfm|tga)$/i.test(resource.fsPath);
	const chunkBytes = smallChunks ? MIB / 2 : size >= 96 * MIB ? 2 * MIB : 8 * MIB;
	let offset = start;
	try {
		if (!fs) {
			throw new Error('no filesystem access');
		}
		const handle = await fs.promises.open(resource.fsPath, 'r');
		try {
			while (offset < size && isCurrent()) {
				const bytes = new Uint8Array(Math.min(chunkBytes, size - offset));
				let filled = 0;
				while (filled < bytes.length) {
					const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, offset + filled);
					if (bytesRead === 0) {
						throw new Error('the file shrank while it was read');
					}
					filled += bytesRead;
				}
				if (!isCurrent()) { return; }
				void webview.postMessage({ type: 'sourceChunk', token, offset, bytes });
				offset += bytes.length;
			}
		} finally {
			await handle.close();
		}
	} catch (error) {
		if (isCurrent()) {
			void webview.postMessage({ type: 'sourceChunk', token, offset, error: error instanceof Error ? error.message : String(error) });
		}
	}
}

export interface RawLayout {
	first: number; width: number; height: number; size: number; bits: number;
	/** Interleaved samples per pixel; absent for single-sample rasters. */
	channels?: number;
	strips?: { starts: Float64Array; rows: number };
	mtimeMs: number; ctimeMs: number; ino: number; dev: number;
}
interface RawPreview {
	layout: RawLayout; head: Uint8Array; data: Float32Array | Uint8Array | Uint16Array; min: number; max: number;
}

/** One short-lived Node worker. A missing worker or unsupported layout
 * resumes the ordinary source push. Never run this in the browser host. */
export function startRawPreview(resource: vscode.Uri, size: number, wasm: string) {
	if (!canPushSource(resource)) { return null; }
	const threads = typeof process !== 'undefined' ? require('worker_threads') as typeof import('worker_threads') : null;
	if (!threads) { return null; }
	const worker = new threads.Worker(require('path').join(__dirname, 'raw-preview-worker.mjs'), {
		workerData: { path: resource.fsPath, size, wasm },
	});
	const result = new Promise<RawPreview | null>(resolve => {
		worker.once('message', resolve);
		worker.once('error', () => resolve(null));
		worker.once('exit', () => resolve(null));
	});
	return { result, cancel: () => { void worker.terminate(); } };
}

/** A local detail request can only name a rectangle within the already
 * validated raster. File paths and byte offsets never come from the viewer. */
export async function readRawRegion(resource: vscode.Uri, layout: RawLayout,
	rect: { x: number; y: number; width: number; height: number }): Promise<Uint8Array | undefined> {
	const fs = nodeFs();
	const { x, y, width, height } = rect;
	if (!fs || ![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0
		|| width < 1 || height < 1 || x + width > layout.width || y + height > layout.height
		|| (height - 1) * layout.width + width > 8_000_000) { return; }
	const file = await fs.promises.open(resource.fsPath, 'r');
	try {
		const unchanged = async () => {
			const stat = await file.stat();
			return stat.dev === layout.dev && stat.ino === layout.ino && stat.size === layout.size
				&& stat.ctimeMs === layout.ctimeMs && stat.mtimeMs === layout.mtimeMs;
		};
		if (!await unchanged()) { return; }
		if (layout.strips) {
			// Return complete encoded strips. Only the validated host-side index
			// determines file offsets. The webview detail pool crops after decode.
			const { starts, rows } = layout.strips;
			const first = Math.floor(y / rows);
			const last = Math.ceil((y + height) / rows);
			const length = starts[last] - starts[first];
			if (!Number.isSafeInteger(length) || length <= 0 || length > 64 * 1024 * 1024
				|| (last - first) * rows * layout.width > 8_000_000) { return; }
			const bytes = new Uint8Array(length);
			for (let at = 0; at < length;) {
				const { bytesRead } = await file.read(bytes, at, length - at, starts[first] + at);
				if (!bytesRead) { return; }
				at += bytesRead;
			}
			return await unchanged() ? bytes : undefined;
		}
		const sampleBytes = layout.bits / 8 * (layout.channels ?? 1);
		const stride = layout.width * sampleBytes;
		const row = width * sampleBytes;
		const start = layout.first + y * stride + x * sampleBytes;
		const result = new Uint8Array(row * height);
		// Read adjacent rows in bounded batches to avoid a syscall per row.
		const rows = Math.max(1, Math.floor(4 * 1024 * 1024 / stride));
		const scratch = row === stride || rows === 1 || height === 1 ? null
			: new Uint8Array((Math.min(rows, height) - 1) * stride + row);
		for (let i = 0; i < height;) {
			const n = row === stride ? height : Math.min(height - i, rows);
			const length = (n - 1) * stride + row;
			const bytes = scratch || result.subarray(i * row, (i + n) * row);
			for (let at = 0; at < length;) {
				const { bytesRead } = await file.read(bytes, at, length - at, start + i * stride + at);
				if (!bytesRead) { return; }
				at += bytesRead;
			}
			if (scratch) {
				for (let j = 0; j < n; j++) {
					result.set(scratch.subarray(j * stride, j * stride + row), (i + j) * row);
				}
			}
			i += n;
		}
		return await unchanged() ? result : undefined;
	} finally { await file.close(); }
}
