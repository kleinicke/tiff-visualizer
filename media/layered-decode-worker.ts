"use strict";

import { decodeLayeredPreviewAsync, PsdLayerPrefetch, setBandCompositor, setFastPngRgbaDecoder, setPsdRowsDecoder, type PsdRowsDecoder } from './modules/layered-preview-decoders.js';
import { composite, setExactRgbaCompositor, type CompositeResult, type Layer } from './modules/layer-compositor.js';
import { canComposeInBands, finiteRangeOf, mergeBands, sliceLayersForBand } from './modules/layer-compositor-bands.js';
import initTiffWasm, { decode_png_rgba8, decode_psd_composite_rows, decode_psd_zip_layer, ExactRgbaComposite } from './wasm/tiff-wasm.js';
import { releaseBuffer } from './modules/release-buffer.js';
import { decodeFailure, failureMessage } from './modules/decode-failure.js';

declare const self: any;

function collectTransferables(value: any, buffers: Set<ArrayBuffer> = new Set(), depth = 0): ArrayBuffer[] {
	if (value === null || value === undefined || depth > 5) { return [...buffers]; }
	if (value instanceof ArrayBuffer) { buffers.add(value); }
	else if (ArrayBuffer.isView(value) && value.buffer instanceof ArrayBuffer) { buffers.add(value.buffer); }
	else if (Array.isArray(value)) {
		for (const item of value) { collectTransferables(item, buffers, depth + 1); }
	} else if (typeof value === 'object' && value.constructor === Object) {
		for (const item of Object.values(value)) { collectTransferables(item, buffers, depth + 1); }
	}
	return [...buffers];
}

/**
 * Embedded PNGs decode in Rust once the page hands over the core module, and
 * RGBA composites use its exact compositor (identical to the JavaScript one).
 */
let rustPng: Promise<void> = Promise.resolve();
let coreModule: WebAssembly.Module | null = null;

let psdRows: PsdRowsDecoder | null = null;

function useRustPng(module: WebAssembly.Module): Promise<void> {
	return initTiffWasm({ module_or_path: module }).then(() => {
		setExactRgbaCompositor(ExactRgbaComposite);
		psdRows = (blob, counts, width, rows, targets, compression, grayscale, depth) => compression >= 2
			? decode_psd_zip_layer(blob, counts, width, rows, targets, grayscale, depth, compression === 3)
			: decode_psd_composite_rows(blob, counts, width, rows, targets, compression, false, grayscale, false, depth, false);
		setPsdRowsDecoder(psdRows);
		setFastPngRgbaDecoder(bytes => {
			let decoded;
			try { decoded = decode_png_rgba8(bytes); } catch { return null; }
			const result = { width: decoded.width, height: decoded.height, data: decoded.take_data() };
			decoded.free();
			return result;
		});
	}, error => console.warn('[LayeredDecodeWorker] PNG decoding stays in JavaScript:', error));
}

/**
 * XCF previews composite in row bands on nested workers running this same
 * bundle (layer-compositor-bands.ts: identical to one composite). Small
 * documents, offset groups and any worker failure stay on this thread.
 */
const MIN_BAND_PIXELS = 1_000_000;
const BAND_TIMEOUT_MS = 15_000;
let bandWorkers: Worker[] | null = null;
let nextBandId = 1;

function startBandWorkers(): Worker[] {
	if (!bandWorkers) {
		const count = Math.max(2, Math.min(8, (self.navigator?.hardwareConcurrency || 4) - 2));
		bandWorkers = Array.from({ length: count }, () => {
			const worker = new Worker(self.location.href, { type: 'module' });
			if (coreModule) { worker.postMessage({ type: 'band-init', module: coreModule }); }
			return worker;
		});
	}
	return bandWorkers;
}

type Band = { result: CompositeResult; range: { min: number; max: number } };

function compositeBand(worker: Worker, layers: Layer[], width: number, rows: number): Promise<Band> {
	const id = nextBandId++;
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => finish(new Error('band composite timed out')), BAND_TIMEOUT_MS);
		const finish = (error: Error | null, result?: Band) => {
			clearTimeout(timer);
			worker.removeEventListener('message', onMessage);
			worker.removeEventListener('error', onError);
			if (error) { reject(error); } else { resolve(result!); }
		};
		const onMessage = (event: MessageEvent) => {
			if (event.data?.bandId !== id) { return; }
			if (event.data.error) { finish(new Error(event.data.error)); } else { finish(null, event.data); }
		};
		const onError = (event: ErrorEvent) => finish(new Error(event.message || 'band worker failed'));
		worker.addEventListener('message', onMessage);
		worker.addEventListener('error', onError);
		worker.postMessage({ type: 'composite-band', bandId: id, layers, width, rows }, collectTransferables(layers));
	});
}

async function compositeInBands(stack: Layer[], width: number, height: number): Promise<CompositeResult | null> {
	if (width * height < MIN_BAND_PIXELS || !canComposeInBands(stack) || typeof Worker !== 'function') { return null; }
	try {
		const workers = startBandWorkers();
		const count = Math.min(workers.length, height);
		const bands = await Promise.all(workers.slice(0, count).map((worker, index) => {
			const y0 = Math.round(index * height / count), y1 = Math.round((index + 1) * height / count);
			return compositeBand(worker, sliceLayersForBand(stack, y0, y1), width, y1 - y0);
		}));
		return mergeBands(bands.map(band => band.result), width, height, bands.map(band => band.range));
	} catch (error) {
		console.warn('[LayeredDecodeWorker] Composite bands failed, compositing on one thread:', error);
		bandWorkers?.forEach(worker => worker.terminate());
		bandWorkers = null;
		return null;
	}
}

setBandCompositor(compositeInBands);

/**
 * Inputs arriving in chunks after their request (`decodeStreamed`). A PSD/PSB
 * layer section decodes each plain layer's rows as soon as they are in
 * (`PsdLayerPrefetch`), while the rest of the section is still arriving.
 */
interface InputStream { bytes: Uint8Array; received: number; error?: string; end: () => void; psd: boolean; prefetch: PsdLayerPrefetch | null }
const streams = new Map<number, InputStream>();

function receiveStream(id: number, byteLength: number, format: string): { input: InputStream; ended: Promise<void> } {
	let end!: () => void;
	const ended = new Promise<void>(resolve => { end = resolve; });
	const input: InputStream = { bytes: new Uint8Array(byteLength), received: 0, end, psd: format === 'psd' || format === 'psb', prefetch: null };
	streams.set(id, input);
	return { input, ended };
}

function onStreamMessage(msg: any): void {
	const input = streams.get(msg.id);
	if (!input) { return; }
	if (msg.type === 'stream-end') {
		if (msg.error) { input.error = String(msg.error); }
		streams.delete(msg.id);
		input.end();
		return;
	}
	const chunk = msg.bytes as Uint8Array;
	if (input.error) { return; }
	if (input.received + chunk.length > input.bytes.length) {
		input.error = 'Streamed input longer than announced';
		return;
	}
	input.bytes.set(chunk, input.received);
	input.received += chunk.length;
	releaseBuffer(chunk);
	// Rows decode here only once the core module is ready; it catches up.
	if (input.psd && !input.prefetch && psdRows) { input.prefetch = new PsdLayerPrefetch(input.bytes, psdRows); }
	try { input.prefetch?.advance(input.received); } catch { input.psd = false; input.prefetch = null; }
}

/** In a band worker: the exact compositor, once its WebAssembly is ready. */
let bandWasm: Promise<void> = Promise.resolve();

self.onmessage = async (event: MessageEvent<any>) => {
	const msg = event.data;
	if (msg.type === 'band-init') {
		bandWasm = initTiffWasm({ module_or_path: msg.module }).then(
			() => setExactRgbaCompositor(ExactRgbaComposite),
			error => console.warn('[LayeredDecodeWorker] Band composites stay in JavaScript:', error));
		return;
	}
	if (msg.type === 'composite-band') {
		// This bundle running as one of the band workers above.
		await bandWasm;
		try {
			const result = composite(msg.layers, msg.width, msg.rows);
			self.postMessage({ bandId: msg.bandId, result, range: finiteRangeOf(result) }, [result.data.buffer]);
		} catch (error) {
			self.postMessage({ bandId: msg.bandId, error: String((error as Error)?.message || error) });
		}
		return;
	}
	if (msg.type === 'init') {
		if (msg.tiffWasmModule instanceof WebAssembly.Module) {
			coreModule = msg.tiffWasmModule;
			rustPng = useRustPng(msg.tiffWasmModule);
		}
		if (msg.prewarmBands && typeof Worker === 'function') {
			try { startBandWorkers(); } catch { /* composited on this thread */ }
		}
		self.postMessage({ type: 'ready', caps: { layered: true } });
		return;
	}
	if (msg.type === 'stream-chunk' || msg.type === 'stream-end') {
		onStreamMessage(msg);
		return;
	}
	const { id, format, options } = msg;
	let buffer: ArrayBuffer = msg.buffer;
	let prefetchedRows;
	if (msg.streamedBytes) {
		// Registered before any await: the chunks follow this message.
		const { input, ended } = receiveStream(id, msg.streamedBytes, format);
		await ended;
		if (input.error || input.received !== input.bytes.length) {
			self.postMessage({ id, ok: false, error: input.error || 'Streamed input ended early' });
			return;
		}
		buffer = input.bytes.buffer;
		prefetchedRows = input.prefetch?.rows;
	}
	// Band workers boot while the XCF's layers decode.
	if (format === 'xcf' && typeof Worker === 'function') {
		try { startBandWorkers(); } catch { /* composited on this thread */ }
	}
	try {
		await rustPng;
		const result: any = await decodeLayeredPreviewAsync(format, buffer, prefetchedRows ? { ...options, prefetchedRows } : options || {});
		// `returnSource` hands the untouched input back for a later decode of the
		// same document, so the caller need not read the file again.
		if (options?.returnSource) { result.sourceBuffer = buffer; }
		self.postMessage({ id, ok: true, result }, collectTransferables(result));
		// A Layers view's document is read again for it alone: free those
		// bytes now rather than at this worker's next collection.
		if (options?.layersOnly && !buffer.detached) { releaseBuffer(new Uint8Array(buffer)); }
	} catch (error) {
		// The Rust helpers exist only here: without them the page may still manage.
		const reason = error instanceof WebAssembly.RuntimeError ? undefined : decodeFailure(error);
		self.postMessage({ id, ok: false, error: failureMessage(error), reason, buffer }, [buffer]);
	}
};
