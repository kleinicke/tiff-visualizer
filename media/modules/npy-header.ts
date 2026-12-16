/** Shared by the native matrix reader and the host's read strategy.
 * Rust still validates the full layout and resolves every plane offset. */
export function parseNpyHeader(buffer: ArrayBufferLike, byteOffset = 0, byteLength = buffer.byteLength - byteOffset) {
	const view = new DataView(buffer, byteOffset, byteLength);
	if (byteLength < 10 || view.getUint32(0, false) !== 0x934e554d || view.getUint16(4, false) !== 0x5059) {
		throw new Error('Invalid NPY file');
	}
	const major = view.getUint8(6);
	if (major !== 1 && major !== 2) return null;
	const headerStart = major === 1 ? 10 : 12;
	if (byteLength < headerStart) return null;
	const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
	if (headerStart + headerLength > byteLength) throw new Error('Invalid NPY file');
	const header = new TextDecoder('latin1').decode(new Uint8Array(buffer, byteOffset + headerStart, headerLength));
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

/** Samples above which a matrix opens as a scene (the float TIFF limit). */
export const NPY_SCENE_MIN_SAMPLES = 130_000_000;
const MAX_CANVAS_AREA = 268_435_456;
const MAX_CANVAS_SIDE = 32_767;
export interface NpyPlane {
	dtype: string;
	/** Bytes of one element. */
	itemBytes: number;
	width: number;
	height: number;
	channels: number;
	dataOffset: number;
	/** Whether the stored shape has a channel axis (kept in the pieces' headers). */
	channelAxis: boolean;
}

function exactBuffer(bytes: Uint8Array): ArrayBufferLike {
	return bytes.byteOffset || bytes.byteLength !== bytes.buffer.byteLength ? Uint8Array.from(bytes).buffer : bytes.buffer;
}

/**
 * The matrix `prefix` (the first bytes of a `size`-byte file) describes, when
 * it is a C-order 2D array, optionally with 1, 3 or 4 trailing channels, that
 * is too large to open whole. Null for everything else.
 */
export function npyScenePlane(prefix: Uint8Array | undefined, size: number): NpyPlane | null {
	if (!prefix || prefix.length < 10) { return null; }
	let parsed: ReturnType<typeof parseNpyHeader>;
	try { parsed = parseNpyHeader(exactBuffer(prefix)); } catch { return null; }
	if (!parsed) { return null; }
	const { dtype, shape, dataOffset } = parsed;
	const item = /^[<>=|]?[fiub](\d+)$/.exec(dtype);
	const itemBytes = item ? Number(item[1]) : 0;
	if (![1, 2, 4, 8].includes(itemBytes)) { return null; }
	const channelAxis = shape.length === 3;
	if (shape.length !== 2 && !(channelAxis && [1, 3, 4].includes(shape[2]))) { return null; }
	const [height, width] = shape;
	const channels = channelAxis ? shape[2] : 1;
	const pixels = width * height;
	if (!(width > 0 && height > 0) || !Number.isSafeInteger(pixels * channels * itemBytes)
		|| dataOffset + pixels * channels * itemBytes > size) { return null; }
	const oversized = pixels > MAX_CANVAS_AREA || width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE;
	if (!oversized && pixels * channels <= NPY_SCENE_MIN_SAMPLES) { return null; }
	return { dtype, itemBytes, width, height, channels, dataOffset, channelAxis };
}

export function isNpyStack(prefix: Uint8Array | undefined, size: number): boolean {
	if (!prefix || size < NPY_RANGE_MIN_BYTES) { return false; }
	// A matrix too large to open whole is read in pieces too (npy-scene.ts).
	if (npyScenePlane(prefix, size)) { return true; }
	if (size > 0xffffffff) { return false; }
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
