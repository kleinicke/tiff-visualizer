"use strict";

import { decodeBinaryNetpbmFast, decodeNativeNpyFast, decodeNativePfmFast } from './modules/fast-raw-decoders.js';

import { decodeTga } from './modules/tga-fast.js';

declare const self: any;

self.onmessage = (event: MessageEvent<any>) => {
	const message = event.data;
	if (message.type === 'init') {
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
			: format === 'npy' ? decodeNativeNpyFast(buffer, options?.computeStats !== false, options?.numpyDataset === true)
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
