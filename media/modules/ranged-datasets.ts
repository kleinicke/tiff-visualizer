/**
 * Which FITS, NetCDF, DICOM and TIFF files open by range, reading only the plane on
 * screen (`ranged-source.ts`), and which are read whole. The extension host asks the
 * same question before it pushes a file to the viewer, so this module uses
 * neither DOM nor Node APIs.
 */

/** Below this, reading the whole file costs less than the extra round trips. */
export const DATASET_RANGE_MIN_BYTES = 32 * 1024 * 1024;
/**
 * The same for NetCDF-4 (HDF5) files, whose structure is spread over the file
 * and takes several small reads to find.
 */
const HDF5_RANGE_MIN_BYTES = 128 * 1024 * 1024;
/** The same for a TIFF, whose image blocks are found through its directories. */
export const TIFF_RANGE_MIN_BYTES = 64 * 1024 * 1024;
/** With more directories than this, finding them all takes longer than reading the file. */
const TIFF_RANGE_MAX_DIRECTORIES = 256;
/** How much of the start of a file `readsInRanges` wants to see. */
export const DATASET_PROBE_BYTES = 64 * 1024;

/** Pictures above this many pixels are shown through regions (fits.rs). */
const SCENE_MIN_PIXELS = 130_000_000;
/** Below this, reading a multi-frame DICOM file whole makes the first frame about as fast and every later one faster. */
export const DICOM_RANGE_MIN_BYTES = 64 * 1024 * 1024;
/** Enough of a DICOM file to reach the offset table behind an ordinary header. */
export const DICOM_PROBE_BYTES = 1024 * 1024;

const BLOCK = 2880;
const CARD = 80;

function fitsCards(bytes: Uint8Array, start: number): { cards: Map<string, string>, end: number } | null {
	const cards = new Map<string, string>();
	const decoder = new TextDecoder('latin1');
	for (let at = start; at + CARD <= bytes.length; at += CARD) {
		const card = decoder.decode(bytes.subarray(at, at + CARD));
		const key = card.slice(0, 8).trimEnd();
		if (key === 'END') { return { cards, end: start + Math.ceil((at + CARD - start) / BLOCK) * BLOCK }; }
		if (card.slice(8, 10) === '= ' && !cards.has(key)) { cards.set(key, card.slice(10).split('/')[0].trim()); }
	}
	return null;
}

/**
 * Whether the first picture of a FITS file needs at most half of its bytes: a
 * cube, an image followed by further extensions, or one too large to show
 * whole (the limits of `requested_window` in fits.rs). Any other single image
 * is faster to read whole.
 */
function fitsHasMoreThanOnePlane(bytes: Uint8Array, size: number): boolean {
	let start = 0;
	while (start < bytes.length) {
		const header = fitsCards(bytes, start);
		if (!header) { return false; }
		const number = (key: string, missing: number) => {
			const value = Number(header.cards.get(key) ?? missing);
			return Number.isSafeInteger(value) && value >= 0 ? value : NaN;
		};
		const compressed = header.cards.get('ZIMAGE') === 'T';
		const axes = (prefix: string) => Array.from({ length: Math.min(number(`${prefix}NAXIS`, 0) || 0, 999) },
			(_, i) => number(`${prefix}NAXIS${i + 1}`, 0));
		const product = (values: number[]) => values.reduce((total, value) => total * value, 1);
		const stored = axes('');
		const bytesPerValue = Math.abs(Number(header.cards.get('BITPIX') ?? 8)) / 8;
		const groups = number('GCOUNT', 1);
		const dataBytes = stored.length ? bytesPerValue * groups * (number('PCOUNT', 0) + product(stored)) : 0;
		if (!Number.isSafeInteger(dataBytes)) { return false; }
		const picture = compressed ? axes('Z') : stored;
		const isTable = /^'(?:BINTABLE|TABLE)/.test(header.cards.get('XTENSION') ?? '');
		if ((compressed || !isTable) && picture.length >= 2 && product(picture) > 0) {
			if (picture[0] * picture[1] > SCENE_MIN_PIXELS || Math.max(picture[0], picture[1]) > 32_767) { return true; }
			return dataBytes / product(picture.slice(2)) * 2 <= size;
		}
		start = header.end + Math.ceil(dataBytes / BLOCK) * BLOCK;
	}
	return false;
}

/** The rows of tiles in a FITS file of one tile-compressed image and little else; 0 for other files. */
export function fitsTileRows(file: Uint8Array): number {
	if (String.fromCharCode(...file.subarray(0, 9)) !== 'SIMPLE  =') { return 0; }
	const start = file.subarray(0, DATASET_PROBE_BYTES);
	const primary = fitsCards(start, 0);
	const table = primary && fitsCards(start, primary.end);
	if (table?.cards.get('ZIMAGE') !== 'T') { return 0; }
	const number = (key: string, missing: number) => Number(table.cards.get(key) ?? missing);
	const pixels = number('ZNAXIS1', 0) * number('ZNAXIS2', 0);
	let samples = 1;
	for (let axis = 1; axis <= Math.min(number('ZNAXIS', 0), 999); axis++) { samples *= number(`ZNAXIS${axis}`, 0); }
	const end = table.end + number('NAXIS1', 0) * number('NAXIS2', 0) + number('PCOUNT', 0);
	// Other planes and images are quicker to reach in a worker that keeps the file.
	if (samples !== pixels || pixels > SCENE_MIN_PIXELS || end * 2 < file.length) { return 0; }
	return Math.ceil(number('ZNAXIS2', 0) / number('ZTILE2', 1)) || 0;
}

/** Where `pattern` first occurs in `bytes`, or -1. */
function find(bytes: Uint8Array, pattern: number[]): number {
	for (let at = bytes.indexOf(pattern[0]); at >= 0; at = bytes.indexOf(pattern[0], at + 1)) {
		if (pattern.every((byte, i) => bytes[at + i] === byte)) { return at; }
	}
	return -1;
}

const NATIVE_DICOM_SYNTAXES = new Set(['1.2.840.10008.1.2', '1.2.840.10008.1.2.1', '1.2.840.10008.1.2.2']);

/**
 * Whether a DICOM file has several frames and says early on where each one is:
 * uncompressed, or compressed with an offset table. Only a hint that spares
 * other files the attempt; Rust reads the header properly.
 */
function dicomFramesCanBeFound(bytes: Uint8Array): boolean {
	const text = (at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length)).replace(/[\0 ]+$/, '');
	const syntaxAt = find(bytes, [0x02, 0, 0x10, 0, 0x55, 0x49]);
	if (text(128, 4) !== 'DICM' || syntaxAt < 0) { return false; }
	const syntax = text(syntaxAt + 8, bytes[syntaxAt + 6]);
	const bigEndian = syntax === '1.2.840.10008.1.2.2';
	const framesAt = find(bytes, bigEndian ? [0, 0x28, 0, 0x08] : [0x28, 0, 0x08, 0]);
	if (framesAt < 0) { return false; }
	// The length is the last byte before the value in every encoding of it.
	const explicit = text(framesAt + 4, 2) === 'IS';
	const length = bytes[framesAt + (explicit ? (bigEndian ? 7 : 6) : 4)];
	if (!(Number(text(framesAt + 8, Math.min(length, 12))) > 1)) { return false; }
	if (NATIVE_DICOM_SYNTAXES.has(syntax)) { return true; }
	// JPEG XL (.110 to .112) decodes in a module that is handed the whole file.
	if (/\.4\.11[0-2]$/.test(syntax)) { return false; }
	const pixelsAt = find(bytes, [0xe0, 0x7f, 0x10, 0, 0x4f]);
	const tableAt = pixelsAt + 12;
	return pixelsAt >= 0 && (find(bytes, [0xe0, 0x7f, 0x01, 0, 0x4f, 0x56]) >= 0
		|| (tableAt + 8 <= bytes.length && bytes.subarray(tableAt + 4, tableAt + 8).some(byte => byte > 0)));
}

/** Whether a `size`-byte file starting with `prefix` opens by range. */
export function readsInRanges(prefix: Uint8Array | undefined, size: number): boolean {
	if (!prefix || size < DATASET_RANGE_MIN_BYTES) { return false; }
	const magic = String.fromCharCode(...prefix.subarray(0, 9));
	// NetCDF files hold several variables, mostly with a time axis.
	if (/^CDF[\x01\x02\x05]/.test(magic)) { return true; }
	if (magic.startsWith('\x89HDF\r\n\x1a\n')) { return size >= HDF5_RANGE_MIN_BYTES; }
	if (size >= DICOM_RANGE_MIN_BYTES && dicomFramesCanBeFound(prefix)) { return true; }
	return magic === 'SIMPLE  =' && fitsHasMoreThanOnePlane(prefix, size);
}

/**
 * How many images a TIFF holds, of which only one is shown at a time: the pages
 * of a stack or the levels of a pyramid. Counts up to one more than `limit`.
 * 0 when a directory cannot be read; `read` returns fewer bytes at the end.
 */
export async function countTiffImages(
	read: (offset: number, length: number) => Uint8Array | Promise<Uint8Array>,
	limit: number,
	singleImage?: (width: number, height: number, mayBeFloat32: boolean) => void,
): Promise<number> {
	const viewOf = async (offset: number, length: number) => {
		const bytes = await read(offset, length);
		return bytes.length === length ? new DataView(bytes.buffer, bytes.byteOffset, length) : null;
	};
	const header = await viewOf(0, 16);
	const order = header?.getUint16(0);
	if (!header || (order !== 0x4949 && order !== 0x4d4d)) { return 0; }
	const little = order === 0x4949;
	const version = header.getUint16(2, little);
	if (version !== 42 && version !== 43) { return 0; }
	const big = version === 43;
	const [countBytes, entryBytes, offsetBytes] = big ? [8, 20, 8] : [2, 12, 4];
	const offsetAt = (view: DataView, at: number) => big ? Number(view.getBigUint64(at, little)) : view.getUint32(at, little);
	let images = 0;
	for (let offset = offsetAt(header, big ? 8 : 4); offset;) {
		if (++images > limit) { break; }
		const start = await viewOf(offset, countBytes);
		const entries = start ? (big ? Number(start.getBigUint64(0, little)) : start.getUint16(0, little)) : 0;
		if (!entries || entries > 4096) { return 0; }
		const directory = await viewOf(offset + countBytes, entries * entryBytes + offsetBytes);
		if (!directory) { return 0; }
		// SubIFDs are the smaller levels of an OME-TIFF, unless they belong to a
		// thumbnail (NewSubfileType 1), as the raw image of a DNG does.
		// One directory can also stand for a stack: MetaMorph (33629), volumes
		// (32997), and ImageJ and tifffile, which say so in the description.
		let thumbnail = false, nested = false, stack = false;
		let width: number | undefined, height: number | undefined;
		let bits: number | undefined, channels: number | undefined;
		for (let entry = 0; images === 1 && entry < entries; entry++) {
			const tag = directory.getUint16(entry * entryBytes, little);
			if (tag === 254) { thumbnail = (directory.getUint32(entry * entryBytes + entryBytes - offsetBytes, little) & 1) === 1; }
			if (singleImage && (tag === 256 || tag === 257 || tag === 258 || tag === 277)) {
				// Only unambiguous inline unsigned values are a hint.
				// Duplicate or unsupported fields keep the normal preview probe.
				const at = entry * entryBytes;
				const type = directory.getUint16(at + 2, little);
				const value = at + entryBytes - offsetBytes;
				const field = offsetAt(directory, at + 4) !== 1 ? 0
					: type === 3 ? directory.getUint16(value, little)
					: type === 4 ? directory.getUint32(value, little)
					: big && type === 16 ? offsetAt(directory, value) : 0;
				if (tag === 256) { width = width === undefined ? field : 0; }
				if (tag === 257) { height = height === undefined ? field : 0; }
				if (tag === 258) { bits = bits === undefined ? field : 0; }
				if (tag === 277) { channels = channels === undefined ? field : 0; }
			}
			if (tag === 330) { nested = true; }
			if (tag === 33629 || tag === 32997) { stack = true; }
			if (tag === 270) {
				const at = offsetAt(directory, entry * entryBytes + entryBytes - offsetBytes);
				const text = String.fromCharCode(...await read(at, 512));
				stack ||= /^ImageJ=[^\0]*\nimages=\d/.test(text) || /^\{"shape"[^\0]*"truncated": true/.test(text);
			}
		}
		if (nested) { return thumbnail ? 1 : 2; }
		offset = offsetAt(directory, entries * entryBytes);
		if (images === 1 && !offset && stack) { return 2; }
		if (images === 1 && !offset && width && height) {
			singleImage?.(width, height, (!bits || bits === 32) && (!channels || channels === 1));
		}
	}
	return images;
}

const MAX_CANVAS_PIXELS = 16_384 * 16_384;
// Above this size a single 8-bit channel could exceed the canvas limit.
export const RAW_PREVIEW_MIN_BYTES = MAX_CANVAS_PIXELS;

/** Use the directory walk to avoid starting a host worker for an image
 * that fits the full-resolution limit. Rust still chooses
 * the decode path and checks all layout and pixel data. */
export async function localTiffRead(
	read: (offset: number, length: number) => Uint8Array | Promise<Uint8Array>,
	size: number,
): Promise<'immediate' | 'ranges-only' | 'raw-preview'> {
	if (size < TIFF_RANGE_MIN_BYTES) { return 'immediate'; }
	let preview = size > RAW_PREVIEW_MIN_BYTES;
	const images = await countTiffImages(read, TIFF_RANGE_MAX_DIRECTORIES, preview ? (width, height, mayBeFloat32) => {
		// See FloatStripPlan::needs_scalar_preview and MAX_CANVAS_SIDE.
		preview = width > 32_767 || height > 32_767 || width * height > (mayBeFloat32 ? 130_000_000 : MAX_CANVAS_PIXELS);
	} : undefined);
	if (images > 1 && images <= TIFF_RANGE_MAX_DIRECTORIES) { return 'ranges-only'; }
	return preview ? 'raw-preview' : 'immediate';
}
