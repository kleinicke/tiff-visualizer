export type SwapBytes = typeof import('../wasm/tiff-wasm.js').swap_sample_bytes;

/** The WASM binding copies a mutable view both ways. Keep scratch bounded
 * and chunk on whole samples, including the final, shorter chunk. */
export function swapSamples(bytes: Uint8Array, width: 2 | 4, swap: SwapBytes): void {
	const chunk = 512 * 1024;
	for (let start = 0; start < bytes.length; start += chunk) {
		swap(bytes.subarray(start, start + chunk), width);
	}
}
