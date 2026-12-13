/** Runs one Tapirscan scan at a time off the webview UI thread. */
import { Scanner } from 'tapirscan';
import type { BarcodeHit, BarcodeWorkerRequest, BarcodeWorkerResponse } from './modules/barcode/protocol';

const worker = self as unknown as {
	onmessage: ((event: MessageEvent<BarcodeWorkerRequest>) => void) | null;
	postMessage(message: BarcodeWorkerResponse): void;
};

let scanner: Promise<Scanner> | undefined;

worker.onmessage = async ({ data: request }) => {
	try {
		if (request.wasm) {
			const wasm = request.wasm;
			// The bytes are handed over; the base only has to be resolvable, which
			// the default (relative to this blob worker's own URL) is not.
			scanner = Scanner.create({ wasmBaseUrl: 'https://wasm.invalid/', loadWasm: async () => wasm });
		}
		if (!scanner) { throw new Error('Scanner was not initialized'); }
		const { id, pixels, width, height } = request;
		const result = (await scanner).scan({ data: new Uint8Array(pixels), width, height, channels: 4 });
		const hits: BarcodeHit[] = result.barcodes.map(barcode => ({
			text: barcode.text,
			format: barcode.format,
			polygon: barcode.polygon.map(([x, y]) => [x, y] as [number, number]),
		}));
		worker.postMessage({ id, hits });
	} catch (error) {
		worker.postMessage({ id: request.id, error: String(error instanceof Error ? error.message : error) });
	}
};
