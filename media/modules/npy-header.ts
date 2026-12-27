import { MAX_CANVAS_AREA } from './canvas-limits.js';

const LONG_DTYPES = new Map(Object.entries({
	bool: 'b1', int8: 'i1', int16: 'i2', int32: 'i4', int64: 'i8', uint8: 'u1', uint16: 'u2', uint32: 'u4', uint64: 'u8',
	float16: 'f2', float32: 'f4', float64: 'f8',
}));

/** Shared by the native matrix reader and the host's read strategy.
 * The dictionary is a Python literal, so spacing, quotes, `3L` and long dtype
 * names vary by writer. Null for headers only the Rust dataset reads.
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
	// A record array names several fields instead of one dtype.
	if (/['"]descr['"]\s*:\s*\[/.test(header)) return null;
	const descr = /['"]descr['"]\s*:\s*['"]([^'"]+)['"]/.exec(header)?.[1];
	const dtype = descr && (LONG_DTYPES.has(descr) ? `=${LONG_DTYPES.get(descr)}` : descr);
	const shape = /['"]shape['"]\s*:\s*[([]([^)\]]+)[)\]]/.exec(header)?.[1]
		.split(',').map(value => value.trim()).filter(Boolean).map(value => /^\d+L?$/.test(value) ? parseInt(value, 10) : NaN);
	if (!dtype || !shape || !shape.every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('Invalid NPY header');
	// Accept only an explicit declaration of the order. A missing field or an
	// unrecognized spelling must never silently turn a column-major matrix
	// into a row-major one.
	const order = /['"]fortran_order['"]\s*:\s*(True|False)\b/.exec(header)?.[1];
	if (!order) return null;
	return { dtype, shape, fortran: order === 'True', dataOffset: headerStart + headerLength };
}

export const NPY_RANGE_MIN_BYTES = 8 * 1024 * 1024;

/** Below this, reading an NPZ archive whole costs less than the extra round trips. */
export const NPZ_RANGE_MIN_BYTES = 64 * 1024 * 1024;
/** No page holds a larger file in one buffer (`WHOLE_READ_MAX` in numpy_dataset.rs). */
const WHOLE_READ_MAX_BYTES = 2 ** 31 - 1;
/** The end record of a ZIP archive without a comment, which is what NumPy writes. */
export const NPZ_END_BYTES = 22;

/**
 * Whether a `size`-byte NPZ archive opens by range, one array and plane at a
 * time: one with several stored arrays, or one too large to read whole. A
 * single stored array is viewed in place by the fast raw worker, and a
 * compressed one is inflated whole in any case. `start` and `end` are the
 * first bytes and the last `NPZ_END_BYTES` of the file.
 */
export function npzOpensInRanges(start: Uint8Array | undefined, end: Uint8Array | undefined, size: number): boolean {
	if (!start || !end || size < NPZ_RANGE_MIN_BYTES || start.length < 10 || end.length !== NPZ_END_BYTES) { return false; }
	if (start[0] !== 0x50 || start[1] !== 0x4b || start[2] !== 3 || start[3] !== 4) { return false; }
	if (size > WHOLE_READ_MAX_BYTES) { return true; }
	const stored = start[8] === 0 && start[9] === 0;
	const isEnd = end[0] === 0x50 && end[1] === 0x4b && end[2] === 5 && end[3] === 6;
	return stored && isEnd && end[10] + end[11] * 256 > 1;
}

/** Samples above which a matrix opens as a scene (the float TIFF limit). */
export const NPY_SCENE_MIN_SAMPLES = 130_000_000;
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
	/** Stored column by column (Fortran order); only without a channel axis. */
	columnMajor?: boolean;
}

function exactBuffer(bytes: Uint8Array): ArrayBufferLike {
	return bytes.byteOffset || bytes.byteLength !== bytes.buffer.byteLength ? Uint8Array.from(bytes).buffer : bytes.buffer;
}

/** `plane` when a file of `size` bytes holds it and it is too large to open whole. */
function tooLargeWhole(plane: NpyPlane, size: number): NpyPlane | null {
	const { width, height, channels, itemBytes, dataOffset } = plane;
	const pixels = width * height;
	if (!(width > 0 && height > 0) || !Number.isSafeInteger(pixels * channels * itemBytes)
		|| dataOffset + pixels * channels * itemBytes > size) { return null; }
	const oversized = pixels > MAX_CANVAS_AREA || width > MAX_CANVAS_SIDE || height > MAX_CANVAS_SIDE;
	return oversized || pixels * channels > NPY_SCENE_MIN_SAMPLES ? plane : null;
}

/**
 * The matrix `prefix` (the first bytes of a `size`-byte file) describes, when
 * it is a vector (one row) or 2D array, in C order optionally with 1, 3 or 4
 * trailing channels, that is too large to open whole. Null for everything else.
 */
export function npyScenePlane(prefix: Uint8Array | undefined, size: number): NpyPlane | null {
	if (!prefix || prefix.length < 10) { return null; }
	let parsed: ReturnType<typeof parseNpyHeader>;
	try { parsed = parseNpyHeader(exactBuffer(prefix)); } catch { return null; }
	if (!parsed) { return null; }
	const { dtype, shape, fortran, dataOffset } = parsed;
	const item = /^[<>=|]?[fiub](\d+)$/.exec(dtype);
	const itemBytes = item ? Number(item[1]) : 0;
	if (![1, 2, 4, 8].includes(itemBytes)) { return null; }
	const channelAxis = shape.length === 3;
	if (shape.length !== 1 && shape.length !== 2 && !(channelAxis && [1, 3, 4].includes(shape[2]))) { return null; }
	if (fortran && channelAxis) { return null; }
	const [height, width] = shape.length === 1 ? [1, shape[0]] : shape;
	const channels = channelAxis ? shape[2] : 1;
	return tooLargeWhole({ dtype, itemBytes, width, height, channels, dataOffset, channelAxis,
		...(fortran && shape.length === 2 ? { columnMajor: true } : {}) }, size);
}

/**
 * The matrix of an uncompressed CIFTI-2 file (dimensions 5 and 6 of a NIfTI-2
 * header) when it is too large to open whole: dense ones have 91,282 rows,
 * more than a canvas holds. Rust reads every other one.
 */
export function ciftiScenePlane(prefix: Uint8Array | undefined, size: number): NpyPlane | null {
	if (!prefix || prefix.length < 540) { return null; }
	const view = new DataView(prefix.buffer, prefix.byteOffset, prefix.byteLength);
	const little = view.getInt32(0, true) === 540;
	if ((!little && view.getInt32(0, false) !== 540) || view.getUint32(4, false) !== 0x6e2b3200) { return null; }
	const long = (at: number) => Number(view.getBigInt64(at, little));
	const dims = Array.from({ length: long(16) === 6 ? 6 : 0 }, (_, i) => long(24 + i * 8));
	const kind = ({ 2: 'u1', 4: 'i2', 8: 'i4', 16: 'f4', 64: 'f8', 256: 'i1', 512: 'u2', 768: 'u4' } as Record<number, string>)[view.getInt16(12, little)];
	const slope = view.getFloat64(176, little), intercept = view.getFloat64(184, little);
	// Scaled matrices need arithmetic this route does not do.
	if (!kind || dims.length !== 6 || dims.slice(0, 4).some(n => n !== 1) || (slope !== 0 && (slope !== 1 || intercept !== 0))) { return null; }
	return tooLargeWhole({ dtype: `${little ? '<' : '>'}${kind}`, itemBytes: Number(kind[1]), width: dims[4], height: dims[5],
		channels: 1, dataOffset: long(168), channelAxis: false }, size);
}

export function isNpyStack(prefix: Uint8Array | undefined, size: number): boolean {
	if (!prefix) { return false; }
	// A matrix too large to open whole is read in pieces too (npy-scene.ts),
	// also a small file of one very long side.
	if (npyScenePlane(prefix, size)) { return true; }
	if (size < NPY_RANGE_MIN_BYTES) { return false; }
	try {
		const bytes = prefix.byteOffset || prefix.byteLength !== prefix.buffer.byteLength ? Uint8Array.from(prefix).buffer : prefix.buffer;
		const { shape, fortran } = parseNpyHeader(bytes) ?? {};
		// A plane of a Fortran-order stack is spread over the whole file.
		if (!shape || fortran || shape.length < 3 || shape.some(n => !n)) { return false; }
		// Channels-last images use the full final three dimensions at open.
		const tail = [1, 3, 4].includes(shape[shape.length - 1]) ? 3 : 2;
		return shape.slice(0, -tail).some(n => n > 1);
	} catch {
		// An unusual or long dictionary stays on the ordinary dataset path.
		return false;
	}
}
