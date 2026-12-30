"use strict";

import { fetchSource, readParallel, selectedFile, takeSelectedSource } from './selected-file.js';
import { sharedTiffModule } from './shared-tiff-module.js';
import type { TiffImageStream } from './tiff-stream-prefix.js';

/**
 * Main-thread client for the decode Web Worker (media/decode-worker.js).
 *
 * Boots the worker from a blob URL (VS Code webviews block creating workers
 * directly from webview URIs — same bootstrap the RAW processor uses) and
 * exchanges file bytes / decoded results via zero-copy transfers.
 *
 * If the worker can't be created or lacks a module, callers fall back to
 * their local decoder. A worker that did try the file has given the answer
 * about it (decode-failure.ts): running the same decoder again on the page
 * would only freeze the viewer to fail once more.
 */

import { takePushedSource } from './pushed-source.js';
import { PerfTrace } from './perf-trace.js';
import { externalCodecName } from './external-codec.js';
import { crashMessage, type DecodeFailure } from './decode-failure.js';

/**
 * Worker errors that are a verdict on the file rather than on the decoder: it
 * stops before its data does, the exr crate found it invalid (its
 * unsupported features say "not supported" instead), or its header declares
 * more pixels than its bytes can hold.
 */
const DAMAGED_FILE = /reference to missing bytes|failed to fill whole buffer|unexpected end of file|EXR[^:]*: invalid:|header is likely damaged/i;

/** The worker's answer to a request without bytes for a file it no longer holds. */
const SOURCE_NOT_CACHED = /not cached in the decode worker/;

/**
 * Long enough for a large file on a slow computer: a decode stopped here is not
 * tried again. Opening another image cancels a decode at any time.
 */
export const DECODE_TIMEOUT_MS = 5 * 60_000;
export const DECODE_TIMEOUT_MESSAGE = 'Decoding took longer than 5 minutes and was stopped. The file may be damaged.';
/** How long a worker whose heap grew for a large input waits for another request. */
const IDLE_RETIRE_MS = 5000;
const WASM_FETCH_TIMEOUT_MS = 3000;

export interface DecodeWorkerLike {
	start(): Promise<void>;
	/** Settles when a boot already in flight does; null when none is. */
	whenBooting?(): Promise<void> | null;
	canDecode(format: string): boolean;
	decode(format: string, buffer: ArrayBuffer, options?: Record<string, any>): Promise<any> | null;
	/** Fetch the module `format` needs while its file is still being read. */
	prepare?(format: string): void;
	retireAfterDecode?(): void;
}

/**
 * Fetch the first available resource without allowing a broken webview URI to
 * hold worker startup indefinitely.
 */
async function fetchFirstArrayBuffer(urls: string[]): Promise<ArrayBuffer | null> {
	for (const url of urls) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), WASM_FETCH_TIMEOUT_MS);
		try {
			const response = await fetch(url, { signal: controller.signal });
			if (response.ok) {
				return await response.arrayBuffer();
			}
		} catch { /* try next candidate */ }
		finally {
			clearTimeout(timer);
		}
	}
	return null;
}

interface BootstrapSource {
	imageSourceUri?: string;
	speculativeDecodePromise?: Promise<any>;
	imageBufferPromise?: Promise<ArrayBuffer>;
	imageBufferClaimed?: boolean;
	imageStream?: TiffImageStream | null;
}

/**
 * The bootstrap's globals live as long as the page. Keeping the claimed
 * promises there kept the whole file in memory beside the decoded samples.
 * Other modules only ask whether there were such promises.
 */
function dropClaimedSource(warmup: BootstrapSource): void {
	if (warmup.speculativeDecodePromise) { warmup.speculativeDecodePromise = Promise.resolve(null); }
	if (warmup.imageBufferPromise) {
		const stream = warmup.imageStream;
		if (stream) {
			// A streamed decode skips the worker transfer, so the stream still
			// holds the file. The last chunk can arrive after the claim. Drop
			// only this reference, keeping the processor's buffer usable.
			const release = () => { stream.bytes = null; };
			void warmup.imageBufferPromise.then(release, release);
		}
		warmup.imageBufferPromise = Promise.resolve(new ArrayBuffer(0));
	}
}

export class DecodeWorkerClient {
	_workerBundleName: string;
	_needsWasm: boolean;
	_worker: Worker | null;
	_ready: boolean;
	_caps: { tiff?: boolean; tiffWasm?: boolean };
	_pending: Map<number, (response: any) => void>;
	_nextId: number;
	/** Decodes the current worker has answered. */
	_answered = 0;
	_startPromise: Promise<void> | null;
	_readyResolve: ((caps: any) => void) | undefined;
	_blobUrl: string | null;
	_tiffWasmModule: WebAssembly.Module | null;
	/**
	 * The two on-demand WebAssembly modules — JPEG XL, and the heavy-codec
	 * build — compiled HERE rather than in the worker: blob workers cannot
	 * fetch webview-resource URLs (the same constraint documented in
	 * strip-parallel-decode.ts). Each is fetched the first time a decode
	 * actually needs it and never before, and retained across a worker respawn
	 * so only instantiation is repaid.
	 */
	_extraWasmUrls: { jxl: string[] };
	_extraModulePromises: { jxl: Promise<WebAssembly.Module | null> | null };
	_extraModuleWorkers: { jxl: Worker | null };

	constructor(workerBundleName = 'decodeWorker.bundle.js', needsWasm = true) {
		this._workerBundleName = workerBundleName;
		this._needsWasm = needsWasm;
		this._worker = null;
		this._ready = false;
		this._caps = {};
		this._pending = new Map();
		this._nextId = 1;
		this._startPromise = null;
		this._readyResolve = undefined;
		this._blobUrl = null;
		this._tiffWasmModule = null;
		this._extraWasmUrls = { jxl: [] };
		this._extraModulePromises = { jxl: null };
		this._extraModuleWorkers = { jxl: null };
	}

	/** Begin booting the worker in the background. Never throws. */
	start() {
		if (!this._startPromise) {
			this._startPromise = this._boot().catch(error => {
				console.warn('[DecodeWorker] Unavailable, decoding stays on the main thread:', error);
				this._teardown();
			});
		}
		return this._startPromise;
	}

	whenBooting(): Promise<void> | null {
		return this._startPromise && !this._ready ? this._startPromise : null;
	}

	async _boot() {
		const warmup = (globalThis as any).__tiffVisualizerDecoderWarmup as {
			bundleName?: string;
			sourcePromise?: Promise<string>;
			wasmBytesPromise?: Promise<ArrayBuffer>;
			getWasmBytes?: () => Promise<ArrayBuffer>;
			wasmModulePromise?: Promise<WebAssembly.Module>;
			workerPromise?: Promise<{
				worker: Worker;
				blobUrl: string;
				caps: { tiff?: boolean; tiffWasm?: boolean };
				wasmModule?: WebAssembly.Module | null;
			}>;
			workerAdopted?: boolean;
		} | undefined;
		const matchingWarmup = warmup?.bundleName === this._workerBundleName ? warmup : undefined;
		// The page's warm worker is adopted once. A later boot (after a
		// cancelled decode terminated it) must start a new worker, not take the
		// terminated one again: every decode posted to it would wait for the
		// 30 s timeout.
		if (matchingWarmup?.workerPromise && !matchingWarmup.workerAdopted) {
			matchingWarmup.workerAdopted = true;
			try {
				const adopted = await matchingWarmup.workerPromise;
				this._worker = adopted.worker;
				this._blobUrl = adopted.blobUrl;
				this._caps = adopted.caps || {};
				this._tiffWasmModule = adopted.wasmModule || null;
				adopted.worker.onmessage = event => this._onMessage(event.data);
				adopted.worker.onerror = event => {
					if (this._worker !== adopted.worker) { return; }
					console.warn('[DecodeWorker] Adopted worker error:', event.message || event);
					this._teardown('crashed', event.message);
				};
				this._ready = true;
				console.log(`[DecodeWorker] Adopted warm worker (tiff=${!!this._caps.tiff}, tiffWasm=${!!this._caps.tiffWasm})`);
				return;
			} catch { /* fall through to ordinary startup */ }
		}
		const assets = (globalThis as any).__tiffVisualizerVendorAssets;
		const candidates = [
			assets?.workers?.[this._workerBundleName],
			new URL(`./${this._workerBundleName}`, import.meta.url).href,
			new URL(`../${this._workerBundleName}`, import.meta.url).href,
		].filter(Boolean) as string[];
		const tiffWasmUrls = [
			assets?.wasm,
			new URL('./wasm/tiff-wasm.wasm', import.meta.url).href,
			new URL('../wasm/tiff-wasm.wasm', import.meta.url).href,
		].filter(Boolean) as string[];
		// Recorded but NOT fetched: nothing reads these until a decode asks for
		// one of the modules in `_ensureExtraModule`.
		const wasmCandidates = (configured: string | undefined, name: string) => [
			configured,
			new URL(`./wasm/${name}`, import.meta.url).href,
			new URL(`../wasm/${name}`, import.meta.url).href,
		].filter(Boolean) as string[];
		this._extraWasmUrls = { jxl: wasmCandidates(assets?.jxlWasm, 'jxl-wasm.wasm') };
		// Start compilation alongside the script fetch. Layer-only workers
		// do not need the decoder and should not start a download.
		const compiling = this._needsWasm && !this._tiffWasmModule ? sharedTiffModule() : null;
		let source: string | null = null;
		if (matchingWarmup?.sourcePromise) {
			try { source = await matchingWarmup.sourcePromise; } catch { /* use ordinary candidates */ }
		}
		for (const url of candidates) {
			if (source) { break; }
			try {
				const response = await fetch(url);
				if (response.ok) {
					source = await response.text();
					break;
				}
			} catch { /* try next candidate */ }
		}
		if (!source) {
			throw new Error(`${this._workerBundleName} not found`);
		}

		const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
		this._blobUrl = blobUrl;
		const worker = new Worker(blobUrl, { type: 'module' });
		this._worker = worker;
		worker.onmessage = (event) => this._onMessage(event.data);
		worker.onerror = (event) => {
			if (this._worker !== worker) {
				return;
			}
			console.warn('[DecodeWorker] Worker error:', event.message || event);
			this._teardown('crashed', event.message);
		};

		const tiffWasmModule = this._tiffWasmModule ?? await compiling;
		this._tiffWasmModule = tiffWasmModule;
		let tiffWasmBuffer: ArrayBuffer | null = null;
		if (this._needsWasm && !tiffWasmModule) {
			// A blob worker may not be able to fetch webview resources.
			// Never detach bytes owned by the extension bootstrap.
			const warmBytes = matchingWarmup?.wasmBytesPromise || matchingWarmup?.getWasmBytes?.();
			if (warmBytes) {
				try { tiffWasmBuffer = (await warmBytes).slice(0); } catch { /* try packaged URLs */ }
			}
			tiffWasmBuffer ??= await fetchFirstArrayBuffer(tiffWasmUrls);
		}
		const caps: any = await new Promise((resolve, reject) => {
			this._readyResolve = resolve;
			setTimeout(() => reject(new Error('worker init timeout')), 20000);
			const initMessage = { type: 'init', tiffWasmModule, tiffWasmBuffer, tiffWasmUrls };
			worker.postMessage(initMessage, tiffWasmBuffer ? [tiffWasmBuffer] : []);
		});
		if (this._worker !== worker) {
			return; // torn down while initializing
		}
		this._caps = caps || {};
		this._ready = true;
		console.log(`[DecodeWorker] Ready (tiff=${!!this._caps.tiff}, tiffWasm=${!!this._caps.tiffWasm})`);
	}

	canDecode(format: string): boolean {
		if (!this._ready || !this._worker) {
			return false;
		}
		// TIFF is routed to this worker only when its primary WASM decoder is
		// available. geotiff.js now belongs exclusively to the lazy webview
		// fallback path.
		if (format === 'tiff' || format === 'tiff-region') {
			return !!this._caps.tiff;
		}
		return true;
	}

	/**
	 * Compile one of the on-demand modules on this thread and hand it to
	 * `worker`, once per worker instance. Resolves to false when the module
	 * cannot be loaded: the worker then fails the decode and
	 * `decodeWithFallback` runs the decoder on the main thread, which can fetch
	 * the payload itself.
	 */
	async _ensureExtraModule(kind: 'jxl', worker: Worker): Promise<boolean> {
		if (this._extraModuleWorkers[kind] === worker) { return true; }
		const compiled = await this._extraModule(kind);
		if (!compiled) { return false; }
		if (this._worker !== worker) { return false; }
		worker.postMessage({ type: 'jxl-module', jxlModule: compiled });
		this._extraModuleWorkers[kind] = worker;
		return true;
	}

	/** Fetch the module a format needs while its file is still being read. */
	prepare(format: string): void {
		if (format !== 'jxl') { return; }
		// The URLs are known once the worker has booted.
		void Promise.resolve(this.whenBooting()).then(() => {
			if (this.canDecode(format)) { void this._extraModule('jxl'); }
		});
	}

	_extraModule(kind: 'jxl'): Promise<WebAssembly.Module | null> {
		if (!this._extraModulePromises[kind]) {
			this._extraModulePromises[kind] = (async (): Promise<WebAssembly.Module | null> => {
				for (const url of this._extraWasmUrls[kind]) {
					try {
						const response = await fetch(url);
						if (response.ok) { return await WebAssembly.compile(await response.arrayBuffer()); }
					} catch { /* try the next candidate */ }
				}
				console.warn(`[DecodeWorker] ${kind} WASM not found for the worker; decoding on the main thread`);
				return null;
			})();
		}
		return this._extraModulePromises[kind]!;
	}

	_codecModuleWorker: Worker | null = null;
	_idleRetireTimer: ReturnType<typeof setTimeout> | null = null;

	/**
	 * Hand the heavy-codec module (JPEG XR, JPEG 2000, ...) to `worker`, once
	 * per worker instance. Ranged CZI requests marked `codec` need it.
	 */
	async _ensureCodecModule(worker: Worker): Promise<void> {
		if (this._codecModuleWorker === worker) { return; }
		const { codecWasmModule } = await import('./codec-wasm-wrapper.js');
		const compiled = await codecWasmModule();
		if (this._worker !== worker) { return; }
		worker.postMessage({ type: 'codec-module', codecModule: compiled });
		this._codecModuleWorker = worker;
	}

	/** A decode found that its file needs the heavy-codec module. */
	async _supplyCodecModule(id: number): Promise<void> {
		const worker = this._worker;
		if (!worker) { return; }
		// The download is not part of the time a decode may take.
		const timer = this._decodeTimers.get(id);
		timer?.stop();
		try { await this._ensureCodecModule(worker); }
		catch (error) {
			console.warn('[DecodeWorker] Codec module unavailable for the worker:', error);
			if (this._worker === worker) { worker.postMessage({ type: 'codec-module', codecModule: null }); }
		}
		if (this._pending.has(id)) { timer?.start(); }
	}

	/** A TIFF or DICOM file turned out to hold JPEG XL. */
	async _supplyJxlModule(id: number): Promise<void> {
		const worker = this._worker;
		if (!worker) { return; }
		const timer = this._decodeTimers.get(id);
		timer?.stop();
		if (!await this._ensureExtraModule('jxl', worker) && this._worker === worker) {
			worker.postMessage({ type: 'jxl-module', jxlModule: null });
		}
		if (this._pending.has(id)) { timer?.start(); }
	}
	private _decodeTimers = new Map<number, { start(): void, stop(): void }>();

	/**
	 * Decode off-thread. Ownership of `buffer` is transferred to the worker.
	 * Resolves to {ok:true, result} on success or {ok:false, error, buffer?}
	 * on failure (with the input bytes transferred back when possible).
	 * Returns null — synchronously, with `buffer` untouched — when the worker
	 * can't handle this format or isn't available.
	 */
	decode(format: string, buffer: ArrayBuffer, options: Record<string, any> = {}): Promise<any> | null {
		if (!this.canDecode(format)) {
			return null;
		}
		const worker = this._worker as Worker;
		const id = this._nextId++;
		this._cancelIdleRetire();
		return new Promise<any>(resolve => {
			let timeout: ReturnType<typeof setTimeout> | undefined;
			const timer = {
				stop: () => clearTimeout(timeout),
				start: () => {
					timeout = setTimeout(() => {
						// A hung decode must not hold the worker for ever.
						this._stopDecode(id);
					}, DECODE_TIMEOUT_MS);
				},
			};
			timer.start();
			this._decodeTimers.set(id, timer);
			const settle = (response: any) => {
				timer.stop();
				this._decodeTimers.delete(id);
				resolve(response);
			};
			this._pending.set(id, settle);
			const send = () => {
				worker.postMessage({ id, format, buffer, options, suppliesCodec: true }, [buffer]);
			};
			try {
				if (format === 'jxl') {
					this._ensureExtraModule('jxl', worker).then(send, send);
				} else if (options.codec) {
					this._ensureCodecModule(worker).then(send, send);
				} else {
					send();
				}
			} catch (error) {
				this._pending.delete(id);
				settle({ ok: false, error: String(error), buffer });
			}
		});
	}

	/**
	 * `decode` with the input sent after the request, in order: the worker
	 * assembles `byteLength` bytes from the chunks `send` transfers, may start
	 * on them as they arrive, and decodes once `end` is called (`end(error)`
	 * fails the decode instead). Null when the worker can't decode `format`.
	 */
	decodeStreamed(format: string, byteLength: number, options: Record<string, any> = {}): {
		send(chunk: Uint8Array): void;
		end(error?: string): void;
		response: Promise<any>;
	} | null {
		if (!this.canDecode(format)) { return null; }
		const worker = this._worker as Worker;
		const id = this._nextId++;
		this._cancelIdleRetire();
		// The timeout runs from the end of the input, as for `decode`.
		let timer: ReturnType<typeof setTimeout> | undefined;
		const response = new Promise<any>(resolve => {
			this._pending.set(id, (reply) => {
				clearTimeout(timer);
				resolve(reply);
			});
		});
		worker.postMessage({ id, format, streamedBytes: byteLength, options });
		return {
			send: chunk => {
				const own = chunk.byteOffset === 0 && chunk.byteLength === chunk.buffer.byteLength ? chunk : chunk.slice();
				worker.postMessage({ type: 'stream-chunk', id, bytes: own }, [own.buffer]);
			},
			end: error => {
				worker.postMessage({ type: 'stream-end', id, error });
				if (!this._pending.has(id)) { return; }
				timer = setTimeout(() => this._stopDecode(id), DECODE_TIMEOUT_MS);
			},
			response,
		};
	}

	_onMessage(msg: any) {
		if (msg && msg.type === 'ready') {
			this._readyResolve?.(msg.caps);
			return;
		}
		if (msg && msg.type === 'caps') {
			this._caps = { ...this._caps, ...msg.caps };
			console.log(`[DecodeWorker] Capabilities updated (tiff=${!!this._caps.tiff}, tiffWasm=${!!this._caps.tiffWasm})`);
			return;
		}
		if (msg?.type === 'need-codec-module') {
			void this._supplyCodecModule(msg.id);
			return;
		}
		if (msg?.type === 'need-jxl-module') {
			void this._supplyJxlModule(msg.id);
			return;
		}
		const resolve = this._pending.get(msg?.id);
		if (resolve) {
			this._pending.delete(msg.id);
			if (msg.reason === 'crashed') { msg.workerWasUsed = this._answered > 0; }
			this._answered++;
			if (msg?.retireWhenIdle === true && this._pending.size === 0) {
				this._scheduleIdleRetire();
			}
			if (msg?.retireWorker === true && this._pending.size === 0) {
				// The result's transferable buffers have already arrived. Terminate
				// before resolving so the old WASM heap is released before WebGL
				// starts its full-raster upload on the continuation microtask.
				this._teardown();
				setTimeout(() => { void this.start(); }, 0);
			}
			resolve(msg);
		}
	}

	/**
	 * Stop CPU work for superseded image loads. Web Workers cannot interrupt a
	 * synchronous decoder, so terminating the worker is the only reliable
	 * cancellation mechanism. It is restarted lazily by the newest load.
	 */
	cancelActiveDecodes(): void {
		if (this._pending.size === 0) {
			return;
		}
		console.log(`[DecodeWorker] Cancelling ${this._pending.size} superseded decode(s)`);
		this._teardown();
	}

	/**
	 * Release a heap that grew for a large input once no decode has followed
	 * for a while. A worker that is stepping through pages stays warm.
	 */
	_scheduleIdleRetire(): void {
		this._cancelIdleRetire();
		this._idleRetireTimer = setTimeout(() => {
			this._idleRetireTimer = null;
			if (this._pending.size === 0 && this._worker) { this.retireAfterDecode(); }
		}, IDLE_RETIRE_MS);
	}

	_cancelIdleRetire(): void {
		if (this._idleRetireTimer !== null) { clearTimeout(this._idleRetireTimer); this._idleRetireTimer = null; }
	}

	/** Release a WASM heap after a large decode result has safely transferred. */
	retireAfterDecode(): void {
		if (this._pending.size !== 0) { return; }
		this._teardown();
		setTimeout(() => { void this.start(); }, 0);
	}

	/** End the worker and free its memory until the next `start`. */
	stop(): void { this._teardown(); }

	/** Give up on one decode; only ending the worker stops it. */
	private _stopDecode(id: number): void {
		console.warn('[DecodeWorker] Decode timed out, terminating worker');
		const resolve = this._pending.get(id);
		this._pending.delete(id);
		resolve?.({ ok: false, error: DECODE_TIMEOUT_MESSAGE, reason: 'timeout' satisfies DecodeFailure });
		this._teardown();
	}

	/** `reason` is set when the worker ended by itself, not when it was cancelled. */
	_teardown(reason?: DecodeFailure, message?: string): void {
		this._cancelIdleRetire();
		this._ready = false;
		const worker = this._worker;
		this._worker = null;
		try {
			worker?.terminate();
		} catch { /* already gone */ }
		for (const resolve of this._pending.values()) {
			resolve({ ok: false, error: message || 'decode worker unavailable', reason, workerWasUsed: this._answered > 0 });
		}
		this._pending.clear();
		this._answered = 0;
		if (this._blobUrl) {
			URL.revokeObjectURL(this._blobUrl);
			this._blobUrl = null;
		}
		this._caps = {};
		this._readyResolve = undefined;
		this._startPromise = null;
	}

	/**
	 * Fetch a source as bytes with consistent performance breakdown for
	 * worker-decoded formats.
	 */
	static async takeSpeculativeDecode(src: string, signal: AbortSignal | undefined, format: string, streamedMs = 0): Promise<any | null> {
		const warmup = (globalThis as any).__tiffVisualizerDecoderWarmup as BootstrapSource & {
			speculativeFormat?: string;
			speculativeDecodeMetrics?: { durationMs?: number; fileBytes?: number };
			speculativeDecodeClaimed?: boolean;
			releaseImageStream?: () => void;
		} | undefined;
		if (warmup?.imageSourceUri !== src || warmup.speculativeFormat !== format ||
			!warmup.speculativeDecodePromise || warmup.speculativeDecodeClaimed) {
			return null;
		}
		warmup.speculativeDecodeClaimed = true;
		// A streamed TIFF holds the bootstrap decode back until the viewer has
		// finished reading ranges from the buffer; claiming the decode means it has.
		warmup.releaseImageStream?.();
		// The speculative request transferred this buffer. If it cannot return the
		// bytes, the ordinary fallback must refetch rather than adopt a detached
		// ArrayBuffer from imageBufferPromise.
		warmup.imageBufferClaimed = true;
		let response: any;
		try {
			const decode = warmup.speculativeDecodePromise;
			dropClaimedSource(warmup);
			response = await decode;
		} catch {
			// Bootstrap work is optional. Let the caller claim the prefetched source
			// bytes or use its ordinary fetch/decode fallback.
			return null;
		}
		if (signal?.aborted) { throw new DOMException('The operation was aborted.', 'AbortError'); }
		const decodeDuration = Number(warmup.speculativeDecodeMetrics?.durationMs || 0);
		if (response && typeof response === 'object') {
			response.bootstrapDecodeDurationMs = decodeDuration;
		}
		PerfTrace.markWithTail(`fetch(${format})`, streamedMs ? 'decode-wasm-strip-pool' : `decode-worker(${format})`, streamedMs || decodeDuration);
		PerfTrace.note(`fetch-${format}-bytes`, `${(Number(warmup.speculativeDecodeMetrics?.fileBytes || 0) / (1024 * 1024)).toFixed(1)}MB`);
		PerfTrace.note(`decode-${format}-bootstrap`, response?.ok ? 'adopted' : 'fallback');
		return response;
	}

	private static readLocalFile(file: File, signal?: AbortSignal): Promise<ArrayBuffer> {
		return new Promise((resolve, reject) => {
			if (signal?.aborted) { reject(new DOMException('Load superseded', 'AbortError')); return; }
			const reader = new FileReader();
			const abort = () => reader.abort();
			reader.onload = () => resolve(reader.result as ArrayBuffer);
			reader.onerror = () => reject(reader.error);
			reader.onabort = () => reject(new DOMException('Load superseded', 'AbortError'));
			reader.onloadend = () => signal?.removeEventListener('abort', abort);
			reader.readAsArrayBuffer(file);
			signal?.addEventListener('abort', abort, { once: true });
		});
	}

	static async fetchArrayBuffer(src: string, signal: AbortSignal | undefined, format: string): Promise<ArrayBuffer> {
		const warmup = (globalThis as any).__tiffVisualizerDecoderWarmup as BootstrapSource & {
			sourceReadMetrics?: { responseMs?: number; arrayBufferMs?: number };
		} | undefined;
		if (warmup?.imageSourceUri === src && warmup.imageBufferPromise && !warmup.imageBufferClaimed) {
			warmup.imageBufferClaimed = true;
			try {
				const waitStart = performance.now();
				const source = warmup.imageBufferPromise;
				dropClaimedSource(warmup);
				const buffer = await source;
				if (signal?.aborted) { throw new DOMException('The operation was aborted.', 'AbortError'); }
				const waitDuration = performance.now() - waitStart;
				const responseDuration = Number(warmup.sourceReadMetrics?.responseMs || 0);
				const readDuration = Number(warmup.sourceReadMetrics?.arrayBufferMs || 0);
				PerfTrace.detail(`fetch-${format}-bootstrap-wait`, waitDuration);
				PerfTrace.detail(`fetch-${format}-response`, responseDuration);
				PerfTrace.detail(`fetch-${format}-arrayBuffer`, readDuration);
				const megabytes = buffer.byteLength / (1024 * 1024);
				PerfTrace.note(`fetch-${format}-bytes`, `${megabytes.toFixed(1)}MB`);
				if (readDuration > 0) {
					PerfTrace.note(`fetch-${format}-arrayBuffer-rate`, `${(megabytes / (readDuration / 1000)).toFixed(0)}MB/s`);
				}
				PerfTrace.mark(`fetch(${format})`);
				return buffer;
			} catch (error) {
				if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) { throw error; }
				// Optional bootstrap failed; preserve the normal fetch path.
			}
		}
		// A collection switch the host pushes the file for (pushed-source.ts).
		const pushed = takePushedSource(src, signal);
		if (pushed) {
			const pushStart = performance.now();
			try {
				const buffer = await pushed;
				PerfTrace.detail(`fetch-${format}-pushed`, performance.now() - pushStart);
				PerfTrace.mark(`fetch(${format})`);
				return buffer;
			} catch (error) {
				if (signal?.aborted) { throw error; }
				// The push failed or was replaced; read the resource instead.
			}
		}
		// The IDE's selected file, read whole while the viewer started.
		const early = takeSelectedSource(src, signal);
		if (early) {
			const earlyStart = performance.now();
			try {
				const buffer = await early;
				PerfTrace.detail(`fetch-${format}-early-wait`, performance.now() - earlyStart);
				PerfTrace.mark(`fetch(${format})`);
				return buffer;
			} catch (error) {
				if (signal?.aborted) { throw error; }
				// The early read failed; read the source as usual.
			}
		}
		const selected = selectedFile(src);
		const read = readParallel(selected?.source, signal)?.done
			?? (selected?.file && this.readLocalFile(selected.file, signal));
		if (read) {
			const bytes = await read;
			PerfTrace.mark(`fetch(${format})`);
			return bytes;
		}
		const responseStart = performance.now();
		const response = await fetchSource(src, signal);
		if (!response.ok) { throw new Error(`Could not read ${format} (HTTP ${response.status})`); }
		PerfTrace.detail(`fetch-${format}-response`, performance.now() - responseStart);
		const readStart = performance.now();
		const buffer = await response.arrayBuffer();
		const readDuration = performance.now() - readStart;
		PerfTrace.detail(`fetch-${format}-arrayBuffer`, readDuration);
		const megabytes = buffer.byteLength / (1024 * 1024);
		PerfTrace.note(`fetch-${format}-bytes`, `${megabytes.toFixed(1)}MB`);
		if (readDuration > 0) {
			PerfTrace.note(`fetch-${format}-arrayBuffer-rate`, `${(megabytes / (readDuration / 1000)).toFixed(0)}MB/s`);
		}
		PerfTrace.mark(`fetch(${format})`);
		return buffer;
	}

	/**
	 * Decode `buffer` via the worker when possible, falling back to
	 * `parseLocal` on the main thread. The buffer may have been transferred
	 * to a failed worker decode; if it can't be recovered, the file is
	 * refetched (rare error path only).
	 */
	static async decodeWithFallback(
		client: DecodeWorkerLike | null | undefined,
		format: string,
		buffer: ArrayBuffer,
		src: string,
		signal: AbortSignal | undefined,
		parseLocal: (buffer: ArrayBuffer, options?: Record<string, any>) => any,
		options: Record<string, any> = {},
	) {
		// Volumes share NumPy's navigation protocol, but use their own Rust decoder.
		const decoder = options.volumeFormat ? 'volume' : format;
		const workerStart = performance.now();
		// A source that arrives before its worker has booted (pushed sources
		// often do) must not fall back to decoding on the main thread.
		const booting = client && !client.canDecode(format) ? client.whenBooting?.() : null;
		if (booting) {
			await booting;
			PerfTrace.detail(`decode-${decoder}-await-worker-boot`, performance.now() - workerStart);
			if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		}
		let response = client ? await client.decode(format, buffer, options) : null;
		if (response && !response.ok && !buffer.byteLength && SOURCE_NOT_CACHED.test(String(response.error)) && !signal?.aborted) {
			// The worker let the file go meanwhile (another file took its place,
			// or it restarted): send the bytes again, still off this thread.
			const source = await this.fetchArrayBuffer(src, signal, format);
			response = await client!.decode(format, source, options) ?? { ok: false, error: 'decode worker unavailable', buffer: source };
		}
		if (response?.reason === 'crashed' && response.workerWasUsed && !signal?.aborted) {
			// Earlier files may have filled that worker's memory or left its
			// module broken, so a fresh one gets to try, still off this thread.
			const source = response.buffer?.byteLength ? response.buffer : await this.fetchArrayBuffer(src, signal, format);
			await client!.start();
			response = await client!.decode(format, source, options) ?? { ok: false, error: 'decode worker unavailable', buffer: source };
		}
		const workerDuration = performance.now() - workerStart;
		if (signal?.aborted) {
			throw new DOMException('Load superseded', 'AbortError');
		}
		if (response?.ok) {
			PerfTrace.mark(`decode-worker(${decoder})`);
			if (Array.isArray(response.result?.decodeTimings)) {
				let measuredWorkerTime = 0;
				let topLevelDecodeTime = 0;
				for (const timing of response.result.decodeTimings) {
					const durationMs = Number(timing?.durationMs);
					if (!Number.isFinite(durationMs)) { continue; }
					const name = String(timing.name || `${decoder}-decode-detail`);
					measuredWorkerTime += durationMs;
					if (
						name === `decode-${decoder}-rust` ||
						name === `decode-${decoder}-upng` ||
						name === `decode-${decoder}-parse`
					) {
						topLevelDecodeTime += durationMs;
					}
					PerfTrace.detail(name, durationMs);
				}
				PerfTrace.detail(`decode-${decoder}-worker-transfer+overhead`, workerDuration - (topLevelDecodeTime || measuredWorkerTime));
			}
			return response.result;
		}
		if (response && options.skipLocalWhenDamaged && typeof response.error === 'string' && DAMAGED_FILE.test(response.error)) {
			// A short or corrupt file stays so for every decoder, and a
			// fallback without bounds checks can hang the page instead of
			// failing.
			throw new Error(response.error);
		}
		// The page runs the same decoder, so what the worker found stands.
		if (response?.reason) {
			throw new Error(response.reason === 'crashed'
				? crashMessage(response.error)
				: response.error);
		}
		if (response) {
			console.warn(`[DecodeWorker] ${decoder} worker decode failed, decoding locally:`, response.error);
		}
		let localBuffer = response ? response.buffer : buffer;
		if (!localBuffer || localBuffer.byteLength === 0) {
			localBuffer = await this.fetchArrayBuffer(src, signal, format);
		}
		// A processor whose local path can reach the codec module learns that
		// the worker only lacked a codec, rather than falling back blindly.
		const externalCodec = typeof response?.error === 'string' ? externalCodecName(response.error) : null;
		let result;
		try {
			result = await parseLocal(localBuffer, externalCodec ? {
				...options, externalCodec, signal,
				// For a file whose local path only wanted to try something first.
				decodeInWorker: (bytes: ArrayBuffer) => client?.decode(format, bytes, { ...options, codec: true }) ?? null,
			} : options);
		} catch (error) {
			// The Rust decoder usually knows why a file is unreadable (an
			// unsupported compression, a truncated block); a fallback library
			// that also fails tends to say something vaguer. Keep both.
			const workerError = typeof response?.error === 'string' ? response.error : '';
			if (!workerError || workerError === 'decode worker unavailable' || (error instanceof DOMException && error.name === 'AbortError')) { throw error; }
			const localMessage = error instanceof Error ? error.message : String(error);
			// When the worker only lacked a codec, the fallback is the decoder
			// that has it, so its error is the one about the file. The marker is
			// a protocol between modules, not a message for the user.
			if (externalCodecName(workerError) || localMessage === workerError) { throw error; }
			throw new Error(`${workerError} (the fallback decoder also failed: ${localMessage})`, { cause: error });
		}
		PerfTrace.mark(`decode-${/\(worker\)/.test(String(result?.decodedWith)) ? 'worker' : 'local'}(${decoder})`);
		return result;
	}
}
