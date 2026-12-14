"use strict";

import { decodeBinaryNetpbmFast, decodeNativeNpyFast, decodeNativePfmFast } from './modules/fast-raw-decoders.js';
import { decodeTga } from './modules/tga-fast.js';
import { scalarRange } from './modules/scalar-range.js';
import { initSync, swap_sample_bytes } from './wasm/tiff-wasm.js';

declare const self: any;

let wasmReady = false;

self.onmessage = (event: MessageEvent<any>) => {
	const message = event.data;
	if (message.type === 'init') {
		if (message.tiffWasmModule || message.tiffWasmBuffer) {
			try {
				initSync({ module: message.tiffWasmModule || message.tiffWasmBuffer });
				wasmReady = true;
			} catch { /* The JS paths still work without WASM. */ }
		}
		self.postMessage({ type: 'ready' });
		return;
	}
	const { id, format, buffer, options } = message;
	try {
		if (format === 'tga') {
			const result = decodeTga(buffer);
			self.postMessage({ id, ok: true, result }, [result.data.buffer]);
			return;
		}
		const result = format === 'ppm' ? decodeBinaryNetpbmFast(buffer, wasmReady ? swap_sample_bytes : undefined)
			: format === 'npy' ? decodeNativeNpyFast(buffer, options?.computeStats ?? true, options?.numpyDataset === true, wasmReady ? scalarRange : undefined)
				: format === 'pfm' ? decodeNativePfmFast(buffer)
				: null;
		if (!result) {
			self.postMessage({ id, ok: false, error: 'fast path unsupported', buffer }, [buffer]);
			return;
		}
		// A float64 NPY is narrowed in place and its buffer cut to the samples,
		// which detaches the file buffer; every other result views the file.
		const transfer = [result.data.buffer];
		if (!(buffer as ArrayBuffer & { detached?: boolean }).detached && buffer !== result.data.buffer) transfer.push(buffer);
		self.postMessage({ id, ok: true, result }, transfer);
	} catch (error) {
		// A float64 NPY narrowed in place cannot be decoded again from these
		// bytes; without a buffer the page fetches the file afresh.
		const consumed = (error as { sourceConsumed?: boolean })?.sourceConsumed || (buffer as ArrayBuffer & { detached?: boolean }).detached;
		const message = error instanceof Error ? error.message : String(error);
		if (consumed) self.postMessage({ id, ok: false, error: message });
		else self.postMessage({ id, ok: false, error: message, buffer }, [buffer]);
	}
};
