"use strict";

import { decodeBinaryNetpbmFast, decodeNativeNpyFast, decodeNativePfmFast } from './modules/fast-raw-decoders.js';
import { decodeTga } from './modules/tga-fast.js';
import { scalarRange } from './modules/scalar-range.js';
import { initSync } from './wasm/tiff-wasm.js';

declare const self: any;

let rangeReady = false;

self.onmessage = (event: MessageEvent<any>) => {
	const message = event.data;
	if (message.type === 'init') {
		if (message.tiffWasmModule || message.tiffWasmBuffer) {
			try {
				initSync({ module: message.tiffWasmModule || message.tiffWasmBuffer });
				rangeReady = true;
			} catch { /* The same range scan is available without WASM. */ }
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
		const result = format === 'ppm' ? decodeBinaryNetpbmFast(buffer)
			: format === 'npy' ? decodeNativeNpyFast(buffer, options?.computeStats ?? true, options?.numpyDataset === true, rangeReady ? scalarRange : undefined)
				: format === 'pfm' ? decodeNativePfmFast(buffer)
				: null;
		if (!result) {
			self.postMessage({ id, ok: false, error: 'fast path unsupported', buffer }, [buffer]);
			return;
		}
		self.postMessage({ id, ok: true, result }, [buffer]);
	} catch (error) {
		self.postMessage({ id, ok: false, error: error instanceof Error ? error.message : String(error), buffer }, [buffer]);
	}
};
