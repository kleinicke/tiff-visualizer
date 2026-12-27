"use strict";

import { sharedTiffModule } from './shared-tiff-module.js';
import { DECODE_TIMEOUT_MESSAGE, DECODE_TIMEOUT_MS, type DecodeWorkerLike } from './decode-worker-client.js';
import { storedNpzMember } from './fast-raw-decoders.js';

export class FastRawWorkerClient implements DecodeWorkerLike {
	private worker: Worker | null = null;
	private ready = false;
	private startPromise: Promise<void> | null = null;
	private blobUrl: string | null = null;
	private nextId = 1;
	private pending = new Map<number, (response: any) => void>();
	private fallback: DecodeWorkerLike | null;

	private statsSource?: string;
	private statsModes?: { float: boolean; uint: boolean };
	private module: WebAssembly.Module | null = null;
	private moduleWorker: Worker | null = null;

	// Compile alongside the source read. Never hold a finished read for
	// optional SIMD code, and never reuse a previous tab's normalization.
	prepareSource(uri: string, name: string, size?: number, modes?: { float: boolean; uint: boolean }): void {
		this.statsSource = uri;
		this.statsModes = modes;
		if (!this.module && size && size >= 16 * 1024 * 1024 &&
			(/\.p[pna]m$/i.test(name) || modes?.float || modes?.uint)) {
			void sharedTiffModule().then(module => { this.module = module; });
		}
	}

	constructor(fallback: DecodeWorkerLike | null = null) {
		this.fallback = fallback;
	}

	start(): Promise<void> {
		if (!this.startPromise) this.startPromise = this.boot().catch(error => {
			console.warn('[FastRawWorker] Unavailable; using the Rust fallback:', error);
			this.teardown();
		});
		return this.startPromise;
	}

	canDecode(format: string): boolean {
		return (this.ready || this.fallback?.canDecode(format) === true) && (format === 'ppm' || format === 'npy' || format === 'pfm' || format === 'tga');
	}

	private async boot(): Promise<void> {
		const warmup = (globalThis as any).__tiffVisualizerDecoderWarmup as {
			bundleName?: string;
			sourcePromise?: Promise<string>;
			workerPromise?: Promise<{ worker: Worker; blobUrl: string }>;
			workerAdopted?: boolean;
		} | undefined;
		// Adopted once: after a cancelled decode terminated it, a new boot must
		// not take the dead worker again (see DecodeWorkerClient._boot).
		if (warmup?.bundleName === 'fastRawWorker.bundle.js' && warmup.workerPromise && !warmup.workerAdopted) {
			warmup.workerAdopted = true;
			try {
				const adopted = await warmup.workerPromise;
				this.worker = adopted.worker;
				this.blobUrl = adopted.blobUrl;
				adopted.worker.onmessage = event => {
					if (event.data?.type === 'ready') { this.ready = true; return; }
					const resolve = this.pending.get(event.data?.id);
					if (resolve) { this.pending.delete(event.data.id); resolve(event.data); }
				};
				adopted.worker.onerror = () => this.teardown();
				this.ready = true;
				return;
			} catch { /* use ordinary startup */ }
		}
		const candidates = [
			(globalThis as any).__tiffVisualizerVendorAssets?.workers?.['fastRawWorker.bundle.js'],
			new URL('./fastRawWorker.bundle.js', import.meta.url).href,
			new URL('../fastRawWorker.bundle.js', import.meta.url).href,
		].filter((url): url is string => typeof url === 'string' && url.length > 0);
		let source: string | null = null;
		if (warmup?.bundleName === 'fastRawWorker.bundle.js' && warmup.sourcePromise) {
			try { source = await warmup.sourcePromise; } catch { /* use ordinary candidates */ }
		}
		for (const url of candidates) {
			if (source) { break; }
			try { const response = await fetch(url); if (response.ok) { source = await response.text(); break; } }
			catch { /* try the next packaged location */ }
		}
		if (!source) throw new Error('fastRawWorker.bundle.js not found');
		this.blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
		const worker = new Worker(this.blobUrl);
		this.worker = worker;
		worker.onmessage = event => {
			if (event.data?.type === 'ready') { this.ready = true; return; }
			const resolve = this.pending.get(event.data?.id);
			if (resolve) { this.pending.delete(event.data.id); resolve(event.data); }
		};
		worker.onerror = () => this.teardown();
		worker.postMessage({ type: 'init' });
		const deadline = performance.now() + 10_000;
		while (!this.ready && this.worker === worker && performance.now() < deadline) {
			await new Promise(resolve => setTimeout(resolve, 1));
		}
		if (!this.ready) throw new Error('fast raw worker init timeout');
	}

	decode(format: string, buffer: ArrayBuffer, options: Record<string, any> = {}): Promise<any> | null {
		if (format !== 'ppm' && format !== 'npy' && format !== 'pfm' && format !== 'tga') return null;
		// An NPZ goes to the Rust dataset unless it is one stored array, which
		// the fast path views in place instead of copying it into a WASM heap.
		if (options.numpyDataset && this.fallback && (options.niftiDataset || !buffer.byteLength
			|| (new Uint8Array(buffer)[0] === 0x50 && !storedNpzMember(buffer)))) {
			return this.fallback.start().then(() => this.fallback!.decode(format, buffer, options));
		}
		// Text and bitmap NetPBM never take the fast path; skip starting a second worker for it.
		if (format === 'ppm' && this.fallback && buffer.byteLength > 1 && !(new Uint8Array(buffer)[1] >= 0x35)) {
			return this.fallback.start().then(() => this.fallback!.decode(format, buffer, options));
		}
		if (!this.ready || !this.worker) {
			return this.start().then(() => this.ready && this.worker
				? this.decode(format, buffer, options)
				: { ok: false, error: 'fast raw worker unavailable', buffer });
		}
		return this.decodeFast(format, buffer, options).then(async response => {
			if (response?.ok || !response?.buffer || !this.fallback) return response;
			await this.fallback.start();
			return this.fallback.decode(format, response.buffer, options) || response;
		});
	}

	private decodeFast(format: string, buffer: ArrayBuffer, options: Record<string, any>): Promise<any> {
		const id = this.nextId++;
		const worker = this.worker;
		return new Promise(resolve => {
			const timer = setTimeout(() => { this.teardown(); resolve({ ok: false, error: DECODE_TIMEOUT_MESSAGE, reason: 'timeout' }); }, DECODE_TIMEOUT_MS);
			this.pending.set(id, response => { clearTimeout(timer); resolve(response); });
			try {
				if (format === 'npy' && this.statsModes && options.sourceCacheKey === this.statsSource) {
					options = { ...options, computeStats: this.statsModes };
				}
				if (this.module && worker !== this.moduleWorker && (format === 'npy' || format === 'ppm')) {
					try {
						worker.postMessage({ type: 'init', tiffWasmModule: this.module });
						this.moduleWorker = worker;
					} catch { /* use the JavaScript scan */ }
				}
				worker.postMessage({ id, format, buffer, options }, [buffer]);
			}
			catch (error) { clearTimeout(timer); this.pending.delete(id); resolve({ ok: false, error: String(error), buffer }); }
		});
	}

	cancelActiveDecodes(): void {
		if (this.pending.size) this.teardown();
	}

	dispose(): void { this.teardown(); }

	private teardown(): void {
		try { this.worker?.terminate(); } catch { /* already gone */ }
		this.worker = null;
		this.moduleWorker = null;
		this.ready = false;
		for (const resolve of this.pending.values()) resolve({ ok: false, error: 'fast raw worker unavailable' });
		this.pending.clear();
		if (this.blobUrl) URL.revokeObjectURL(this.blobUrl);
		this.blobUrl = null;
		this.startPromise = null;
	}
}
