import * as vscode from 'vscode';

/**
 * Local image bytes reach the webview faster when the extension host reads
 * them and posts them in chunks than when the webview fetches its resource
 * URI (~1 GB/s against ~520 MB/s; 100 MB NPY, PFM and FITS open 100-150 ms
 * sooner). The host usually pushes right after writing the HTML. A page
 * showing a native PNG requests its exact samples after first paint.
 * The page's inbox (shared/viewer-inbox.ts) keeps chunks that arrive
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
// Enough to overlap the booting viewer with disk I/O. Stop before a
// delayed webview can queue an entire large image in the extension host.
const PUSH_QUEUE_BYTES = 32 * MIB;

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
	return withLocalFile(resource, read => read(0, length));
}

/** Probe a local file, opening it only if the identification prefix does
 * not contain all requested ranges. Never use a prefix from a prior open. */
export async function withLocalFile<T>(
	resource: vscode.Uri,
	use: (read: (offset: number, length: number) => Promise<Uint8Array>) => Promise<T>,
	prefix?: Uint8Array,
): Promise<T | undefined> {
	const fs = nodeFs();
	if (!fs || resource.scheme !== 'file') { return; }
	let opening: Promise<import('fs/promises').FileHandle> | undefined;
	try {
		return await use(async (offset, length) => {
			if (prefix && offset >= 0 && offset + length <= prefix.length) {
				return prefix.subarray(offset, offset + length);
			}
			const file = await (opening ??= fs.promises.open(resource.fsPath, 'r'));
			const bytes = new Uint8Array(length);
			const { bytesRead } = await file.read(bytes, 0, length, offset);
			return bytes.subarray(0, bytesRead);
		});
	} finally {
		// The read already propagated any open failure.
		await opening?.then(file => file.close(), () => {});
	}
}

/** The last `length` bytes of a local file, or undefined for one that is shorter or not local. */
export async function readLocalEnd(resource: vscode.Uri, length: number): Promise<Uint8Array | undefined> {
	const fs = nodeFs();
	if (!fs || resource.scheme !== 'file') { return; }
	const file = await fs.promises.open(resource.fsPath, 'r');
	try {
		const { size } = await file.stat();
		const end = new Uint8Array(length);
		return size >= length && (await file.read(end, 0, length, size - length)).bytesRead === length ? end : undefined;
	} finally { await file.close(); }
}

// Pin full reads (including retries) and page reads to the revision
// offered to the viewer. VS Code may round times to whole milliseconds.
type FileIdentity = Pick<import('fs').Stats, 'size' | 'mtimeMs' | 'ctimeMs' | 'dev' | 'ino'>;

/** The local filesystem knows about replacements even when a writer
 * preserves the modification time. Non-local URIs use the provider. */
export async function localSourceStat(resource: vscode.Uri): Promise<import('fs').Stats | undefined> {
	if (resource.scheme !== 'file') { return; }
	try {
		const stat = await nodeFs()?.promises.stat(resource.fsPath);
		return stat?.isFile() ? stat : undefined;
	} catch { return undefined; }
}

export function fileRevision(file: FileIdentity): string {
	return [file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs].join('|');
}

/** A numeric version is a provider modification time rounded to milliseconds. */
export function matchesRevision(file: FileIdentity, version?: number | string): boolean {
	return typeof version === 'string' ? fileRevision(file) === version
		: !version || Math.abs(file.mtimeMs - version) < 1;
}

function checkSource(initial: import('fs').Stats, size: number, version?: number | string): void {
	if (initial.size !== size || !matchesRevision(initial, version)) {
		throw new Error('the file changed since it was opened');
	}
}

// Check before posting the last chunk: only that chunk completes the
// viewer's buffer. An error discards all pieces from this transfer.
function checkUnchanged(initial: import('fs').Stats, final: import('fs').Stats): void {
	if (final.size !== initial.size || final.mtimeMs !== initial.mtimeMs || final.ctimeMs !== initial.ctimeMs) {
		throw new Error('the file changed while it was read');
	}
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
	version?: number | string,
): Promise<void> {
	const fs = nodeFs();
	// Smaller messages let these decoders and the UI start sooner. Keep
	// message counts bounded on larger files. EXR regressed with this split.
	const smallChunks = size >= 24 * MIB && size <= 128 * MIB
		&& /\.(?:tiff?|tf2|tf8|btf|geotiff|svs|qptiff|scn|stk|lsm|npy|pfm|dpt|tga)$/i.test(resource.fsPath);
	const png = size >= 8 * MIB && size <= 128 * MIB && /\.a?png$/i.test(resource.fsPath);
	const chunkBytes = png ? MIB : smallChunks ? MIB / 2 : size >= 96 * MIB ? 2 * MIB : 8 * MIB;
	let offset = start;
	let failed = false;
	let pending = 0;
	let resume: (() => void) | undefined;
	// A refused or rejected post would otherwise cost the page its
	// five-second stall timeout. Only the first failure is current.
	const report = async (reason: unknown, at: number) => {
		if (failed || !isCurrent()) { return; }
		failed = true;
		const error = (reason instanceof Error ? reason.message : String(reason)) || 'source transfer failed';
		try {
			await webview.postMessage({ type: 'sourceChunk', token, offset: at, error });
		} catch { /* The page can close while the read is in flight. */ }
	};
	try {
		if (!fs) {
			throw new Error('no filesystem access');
		}
		const handle = await fs.promises.open(resource.fsPath, 'r');
		try {
			const initial = version === undefined ? undefined : await handle.stat();
			if (initial) { checkSource(initial, size, version); }
			while (offset < size && !failed && isCurrent()) {
				// Each chunk size divides the budget. A lost delivery must
				// not leave a file descriptor open past the viewer's retry.
				if (pending >= PUSH_QUEUE_BYTES) {
					await new Promise<void>((resolve, reject) => {
						const timer = setTimeout(() => reject(new Error('source delivery timed out')), 5000);
						resume = () => { clearTimeout(timer); resolve(); };
					});
					resume = undefined;
					if (failed || !isCurrent()) { return; }
				}
				const bytes = new Uint8Array(Math.min(chunkBytes, size - offset));
				let filled = 0;
				while (filled < bytes.length) {
					const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, offset + filled);
					if (bytesRead === 0) {
						throw new Error('the file shrank while it was read');
					}
					filled += bytesRead;
				}
				if (initial && offset + filled === size) { checkUnchanged(initial, await handle.stat()); }
				if (failed || !isCurrent()) { return; }
				// Posting can detach the buffer before the next read.
				const at = offset;
				pending += filled;
				void postDetached(webview, { type: 'sourceChunk', token, offset, bytes }, bytes.buffer).then(posted => {
					pending -= filled;
					if (!posted) { void report('the viewer dropped a source chunk', at); }
					resume?.();
				});
				offset += filled;
			}
		} finally {
			await handle.close();
		}
	} catch (error) {
		await report(error, offset);
	}
}

/** Pieces of a pushed byte range, and how many may await delivery at once. */
const RANGE_PIECE_BYTES = MIB;
const RANGE_PIECES_IN_FLIGHT = 4;

/**
 * Posts bytes `offset..offset + length` of `resource` (which must still be
 * `size` bytes long) as `sourceRangeChunk` messages tagged with `token` and
 * `id`, in file order: 1 MB pieces, at most four awaiting delivery. Each
 * piece's buffer is detached once VS Code has taken it, so the extension
 * host keeps none of the bytes. Stops quietly once `isCurrent` turns false;
 * any failure is posted as a chunk with an `error`.
 */
export async function pushSourceRange(
	webview: vscode.Webview,
	resource: vscode.Uri,
	size: number,
	token: string,
	id: number,
	offset: number,
	length: number,
	isCurrent: () => boolean,
	version?: number | string,
): Promise<void> {
	const fs = nodeFs();
	const end = offset + length;
	let at = offset;
	const inFlight: Array<Promise<boolean>> = [];
	try {
		if (!fs) { throw new Error('no filesystem access'); }
		const handle = await fs.promises.open(resource.fsPath, 'r');
		try {
			const initial = await handle.stat();
			checkSource(initial, size, version);
			while (at < end && isCurrent()) {
				const bytes = new Uint8Array(Math.min(RANGE_PIECE_BYTES, end - at));
				for (let filled = 0; filled < bytes.length;) {
					const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, at + filled);
					if (bytesRead === 0) { throw new Error('the file shrank while it was read'); }
					filled += bytesRead;
				}
				if (!isCurrent()) { return; }
				if (inFlight.length >= RANGE_PIECES_IN_FLIGHT && !await inFlight.shift()) {
					throw new Error('the viewer took no more pieces');
				}
				if (!isCurrent()) { return; }
				const count = bytes.length;
				if (version !== undefined && at + count === end) {
					checkUnchanged(initial, await handle.stat());
					if (!isCurrent()) { return; }
				}
				inFlight.push(postDetached(webview, { type: 'sourceRangeChunk', token, id, offset: at, bytes }, bytes.buffer));
				at += count;
			}
		} finally {
			await handle.close();
		}
		if ((await Promise.all(inFlight)).includes(false)) {
			throw new Error('the viewer dropped a source range chunk');
		}
	} catch (error) {
		if (isCurrent()) {
			try {
				await webview.postMessage({ type: 'sourceRangeChunk', token, id, offset: at, error: error instanceof Error ? error.message : String(error) });
			} catch { /* The page has gone away. */ }
		}
	}
}

/** Posts `message`, then frees `buffer`, which VS Code has serialized by then. */
async function postDetached(webview: vscode.Webview, message: unknown, buffer: ArrayBuffer): Promise<boolean> {
	try {
		return await webview.postMessage(message);
	} catch {
		return false;
	} finally {
		// Without this the garbage collector frees the piece only seconds later.
		const detachable = buffer as ArrayBuffer & { detached?: boolean; transfer?: (length: number) => ArrayBuffer };
		if (!detachable.detached) { detachable.transfer?.(0); }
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
		// F5 starts the extension host with --inspect-brk. Inheriting that
		// flag can stall the worker before it even runs the preview script.
		execArgv: [],
		workerData: { path: resource.fsPath, size, wasm },
	});
	const result = new Promise<RawPreview | null>(resolve => {
		worker.once('message', resolve);
		worker.once('error', () => resolve(null));
		worker.once('exit', () => resolve(null));
	});
	return { result, cancel: () => { void worker.terminate(); } };
}

/** Gather only the visible columns of a wide raw image. Keep the queue
 * bounded and let every outstanding read finish before the handle closes.
 * A callback per row avoids creating a promise for every few KiB read. */
async function readColumns(fs: NodeFs, fd: number, result: Uint8Array, start: number,
	stride: number, row: number, height: number): Promise<boolean> {
	let next = 0;
	let failed = false;
	const lane = () => new Promise<void>(resolve => {
		function read(y: number, filled = 0) {
			try {
				fs.read(fd, result, y * row + filled, row - filled, start + y * stride + filled, (error, n) => {
					if (error || !n) { failed = true; }
					if (failed) { resolve(); }
					else if (filled + n < row) { read(y, filled + n); }
					else if (next < height) { read(next++); }
					else { resolve(); }
				});
			} catch {
				failed = true;
				resolve();
			}
		}
		if (failed) { resolve(); }
		else { read(next++); }
	});
	await Promise.all(Array.from({ length: Math.min(12, height) }, lane));
	return !failed;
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
		const unchanged = async () => fileRevision(layout) === fileRevision(await file.stat());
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
		// When most of each wide row is off screen the strided span can be
		// tens of times larger than the requested pixels. For narrower images
		// sequential reads still cost less than issuing one request per row.
		if (stride >= 64 * 1024 && row * 4 <= stride && (height - 1) * (stride - row) >= MIB) {
			return await readColumns(fs, file.fd, result, start, stride, row, height) && await unchanged()
				? result : undefined;
		}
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
