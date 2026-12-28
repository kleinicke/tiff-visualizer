/**
 * Free a worker reply's memory once it has been copied into its destination.
 *
 * A decode assembles its image from replies that are garbage the moment they
 * are copied, but the heap collects them only later, so for a while the image
 * exists twice - the strip runs of a 144 MB float TIFF on top of the 144 MB
 * result. Detaching the buffer frees it at once. A view of part of a buffer,
 * a shared, non-detachable or already detached buffer, or an engine without
 * `ArrayBuffer.prototype.transfer` is left alone.
 */
export function releaseBuffer(view: ArrayBufferView | null | undefined): void {
	const buffer = view?.buffer as (ArrayBuffer & { detached?: boolean; transfer?(length: number): ArrayBuffer }) | undefined;
	if (!view || !buffer || typeof buffer.transfer !== 'function' || buffer.detached
		|| view.byteOffset !== 0 || view.byteLength !== buffer.byteLength) {
		return;
	}
	// A fixed buffer (e.g. WebAssembly.Memory) may have a transfer method
	// that throws. The copy has already succeeded in that case too.
	try { buffer.transfer(0); } catch { /* Leave collection to the engine. */ }
}
