/**
 * Which FITS, NetCDF and TIFF files open by range, reading only the plane on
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
 * cube, or an image followed by further extensions. A single image is faster
 * to read whole.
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
			return dataBytes / product(picture.slice(2)) * 2 <= size;
		}
		start = header.end + Math.ceil(dataBytes / BLOCK) * BLOCK;
	}
	return false;
}

/** Whether a `size`-byte file starting with `prefix` opens by range. */
export function readsInRanges(prefix: Uint8Array | undefined, size: number): boolean {
	if (!prefix || size < DATASET_RANGE_MIN_BYTES) { return false; }
	const magic = String.fromCharCode(...prefix.subarray(0, 9));
	// NetCDF files hold several variables, mostly with a time axis.
	if (/^CDF[\x01\x02\x05]/.test(magic)) { return true; }
	if (magic.startsWith('\x89HDF\r\n\x1a\n')) { return size >= HDF5_RANGE_MIN_BYTES; }
	return magic === 'SIMPLE  =' && fitsHasMoreThanOnePlane(prefix, size);
}

/**
 * How many images a TIFF holds, of which only one is shown at a time: the pages
 * of a stack or the levels of a pyramid. Counts up to one more than `limit`.
 * 0 when a directory cannot be read; `read` returns fewer bytes at the end.
 */
export async function countTiffImages(read: (offset: number, length: number) => Uint8Array | Promise<Uint8Array>, limit: number): Promise<number> {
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
		let thumbnail = false, nested = false;
		for (let entry = 0; images === 1 && entry < entries; entry++) {
			const tag = directory.getUint16(entry * entryBytes, little);
			if (tag === 254) { thumbnail = (directory.getUint32(entry * entryBytes + entryBytes - offsetBytes, little) & 1) === 1; }
			if (tag === 330) { nested = true; }
		}
		if (nested) { return thumbnail ? 1 : 2; }
		offset = offsetAt(directory, entries * entryBytes);
	}
	return images;
}

/** Whether a local TIFF of `size` bytes opens by range in an editor that otherwise sends it whole. */
export async function tiffReadsInRanges(read: (offset: number, length: number) => Promise<Uint8Array>, size: number): Promise<boolean> {
	if (size < TIFF_RANGE_MIN_BYTES) { return false; }
	const images = await countTiffImages(read, TIFF_RANGE_MAX_DIRECTORIES);
	return images > 1 && images <= TIFF_RANGE_MAX_DIRECTORIES;
}
