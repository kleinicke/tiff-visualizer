import { DecodeWorkerClient } from './decode-worker-client.js';
import { orientSamples } from './exif-orientation.js';
import { decodePngSamples } from './wasm-decoders.js';

/** The palette index of every pixel, in the orientation shown. */
export interface IndexPlane {
	data: Uint8Array;
	width: number;
	height: number;
	/** Bits per index: 1, 2, 4 or 8. */
	bitDepth: number;
}

/**
 * The indices of a palette PNG. A segmentation mask keeps its class numbers
 * there, while decoders hand out the colours. They are read when first asked
 * for, so opening the file costs nothing.
 */
export class PaletteIndex {
	plane: IndexPlane | null = null;
	private reading: Promise<IndexPlane | null> | null = null;

	constructor(
		private readonly src: string,
		private readonly orientation: number,
		private readonly worker: DecodeWorkerClient | null,
		private readonly signal: AbortSignal | undefined,
	) {}

	/** The plane, or null when it cannot be read. */
	read(): Promise<IndexPlane | null> {
		return this.reading ??= this.decode().then(plane => this.plane = plane, (error): null => {
			if (!this.signal?.aborted) { console.warn('[PaletteIndex] Could not read the palette indices:', error); }
			return null;
		});
	}

	private async decode(): Promise<IndexPlane> {
		const buffer = await DecodeWorkerClient.fetchArrayBuffer(this.src, this.signal, 'png-index');
		await this.worker?.start();
		this.signal?.throwIfAborted();
		const png = await DecodeWorkerClient.decodeWithFallback(this.worker, 'png-index', buffer, this.src, this.signal,
			async (bytes: ArrayBuffer): Promise<ReturnType<typeof decodePngSamples>> => {
				const { getWasmModule } = await import('./tiff-wasm-wrapper.js');
				return decodePngSamples(bytes, (await getWasmModule()).decode_png_index, true, 'main');
			});
		const { data, width, height } = orientSamples(png.decodedData as Uint8Array, png.width, png.height, 1, this.orientation);
		return { data, width, height, bitDepth: png.depth };
	}
}
