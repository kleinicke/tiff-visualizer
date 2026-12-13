export interface BarcodeHit {
	text: string;
	format: string;
	/** Corners in the pixel coordinates of the scanned raster. */
	polygon: [number, number][];
}

export interface BarcodeWorkerRequest {
	id: number;
	/** Sent with the first request of a worker only. */
	wasm?: ArrayBuffer;
	/** RGBA bytes. */
	pixels: ArrayBuffer;
	width: number;
	height: number;
}

export type BarcodeWorkerResponse =
	| { id: number; hits: BarcodeHit[]; error?: undefined }
	| { id: number; error: string; hits?: undefined };
