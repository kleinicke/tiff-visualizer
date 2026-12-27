"use strict";

/**
 * Decode worker for the PNGs and JPEGs whose stored samples the browser would
 * change or round.
 *
 * Keeping this separate from decode-worker.ts means a 16-bit PNG does not
 * download or parse GeoTIFF, EXR, layered-document, or scientific-container
 * compatibility code. The Rust module remains shared because it owns the
 * authoritative precise PNG decoder.
 */
import { decodeJpegSamplesWithWasm, decodePng16Into, decodePng8Into, decodePngSamples } from './modules/wasm-decoders.js';
import { decodeFailure, failureMessage } from './modules/decode-failure.js';
import initTiffWasm, { decode_jpeg_samples, decode_png16_fast, decode_png16_into, decode_png8_into, decode_png_index, decode_png_low, decode_png_samples_fast } from './wasm/tiff-wasm.js';

let wasmReady = false;
let wasmMemory: WebAssembly.Memory | null = null;

(self as any).onmessage = async (event: MessageEvent<any>) => {
	const msg = event.data;
	if (msg.type === 'init') {
		try {
			wasmMemory = (await initTiffWasm({ module_or_path: msg.tiffWasmModule || msg.tiffWasmBuffer })).memory;
			wasmReady = true;
		} catch (error) {
			console.warn('[PngDecodeWorker] WASM unavailable; the webview will load its fallback on demand:', error);
		}
		(self as any).postMessage({ type: 'ready', caps: { png16: wasmReady, png8: wasmReady, 'png-low': wasmReady, 'png-index': wasmReady, jpeg: wasmReady } });
		return;
	}

	const { id, format, buffer, options } = msg;
	if (format !== 'jpeg' && format !== 'png16' && format !== 'png8' && format !== 'png-low' && format !== 'png-index') {
		(self as any).postMessage({ id, ok: false, error: `Unsupported PNG worker format: ${format}`, buffer }, [buffer]);
		return;
	}
	const memoryBefore = wasmMemory?.buffer.byteLength ?? 0;
	try {
		if (!wasmReady) throw new Error('PNG WASM decoder not initialized');
		const packed = format === 'png-low' || format === 'png-index';
		const decode = format === 'png-index' ? decode_png_index : packed ? decode_png_low : format === 'png8' ? decode_png_samples_fast : decode_png16_fast;
		// An 8- or 16-bit PNG streams its rows into JS memory, so the heap holds only
		// the file; tRNS, interlaced and indexed ones decode whole.
		const result: any = (format === 'jpeg' && decodeJpegSamplesWithWasm(decode_jpeg_samples, buffer, options.channels, 'worker'))
			|| (format === 'png16' && decodePng16Into(buffer, decode_png16_into, 'worker'))
			|| (format === 'png8' && decodePng8Into(buffer, decode_png8_into, 'worker'))
			|| decodePngSamples(buffer, decode, packed, 'worker');
		const transferables: ArrayBuffer[] = [];
		const samples = result.decodedData ?? result.data;
		if (samples?.buffer instanceof ArrayBuffer) transferables.push(samples.buffer);
		// As in decode-worker.ts: the WebAssembly heap never shrinks, so when
		// this image grew it a lot the client replaces the worker instead of
		// keeping that heap for the session.
		const retireWorker = (wasmMemory?.buffer.byteLength ?? 0) - memoryBefore >= 64 * 1024 * 1024;
		(self as any).postMessage({ id, ok: true, result, retireWorker }, transferables);
	} catch (error) {
		// A corrupt file can grow the heap before failing; retire it then too.
		const reason = decodeFailure(error);
		const retireWorker = reason === 'crashed' || (wasmMemory?.buffer.byteLength ?? 0) - memoryBefore >= 64 * 1024 * 1024;
		(self as any).postMessage({ id, ok: false, error: failureMessage(error), reason, buffer, retireWorker }, [buffer]);
	}
};
