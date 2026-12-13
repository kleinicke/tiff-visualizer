/** Shared by the native matrix reader and the host's read strategy.
 * Rust still validates the full layout and resolves every plane offset. */
export function parseNpyHeader(buffer: ArrayBufferLike) {
	const view = new DataView(buffer);
	if (buffer.byteLength < 10 || view.getUint32(0, false) !== 0x934e554d || view.getUint16(4, false) !== 0x5059) {
		throw new Error('Invalid NPY file');
	}
	const major = view.getUint8(6);
	if (major !== 1 && major !== 2) return null;
	const headerStart = major === 1 ? 10 : 12;
	if (buffer.byteLength < headerStart) return null;
	const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
	if (headerStart + headerLength > buffer.byteLength) throw new Error('Invalid NPY file');
	const header = new TextDecoder('latin1').decode(new Uint8Array(buffer, headerStart, headerLength));
	const dtype = /'descr':\s*'([^']+)'/.exec(header)?.[1];
	const shape = /'shape':\s*\(([^)]+)\)/.exec(header)?.[1]
		.split(',').map(value => value.trim()).filter(Boolean).map(value => /^\d+$/.test(value) ? Number(value) : NaN);
	if (!dtype || !shape || !shape.every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('Invalid NPY header');
	// Accept only an explicit C-order declaration. A missing field or an
	// unrecognized spelling must never silently turn a column-major matrix
	// into a row-major one.
	if (!/'fortran_order':\s*False\b/.test(header)) return null;
	return { dtype, shape, dataOffset: headerStart + headerLength };
}

export const NPY_RANGE_MIN_BYTES = 8 * 1024 * 1024;

export function isNpyStack(prefix: Uint8Array | undefined, size: number): boolean {
	if (!prefix || size < NPY_RANGE_MIN_BYTES || size > 0xffffffff) { return false; }
	try {
		const bytes = prefix.byteOffset || prefix.byteLength !== prefix.buffer.byteLength ? Uint8Array.from(prefix).buffer : prefix.buffer;
		const shape = parseNpyHeader(bytes)?.shape;
		if (!shape || shape.length < 3 || shape.some(n => !n)) { return false; }
		// Channels-last images use the full final three dimensions at open.
		const tail = [1, 3, 4].includes(shape[shape.length - 1]) ? 3 : 2;
		return shape.slice(0, -tail).some(n => n > 1);
	} catch {
		// An unusual or long dictionary stays on the ordinary dataset path.
		return false;
	}
}
