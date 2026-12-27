/**
 * Which FITS and NetCDF files open by range, reading only the plane on screen
 * (`ranged-source.ts`), and which are read whole. The extension host asks the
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
/** How much of the start of a file `readsInRanges` wants to see. */
export const DATASET_PROBE_BYTES = 64 * 1024;

/** Pictures above this many pixels are shown through regions (fits.rs). */
const SCENE_MIN_PIXELS = 130_000_000;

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

/** Whether a `size`-byte file starting with `prefix` opens by range. */
export function readsInRanges(prefix: Uint8Array | undefined, size: number): boolean {
	if (!prefix || size < DATASET_RANGE_MIN_BYTES) { return false; }
	const magic = String.fromCharCode(...prefix.subarray(0, 9));
	// NetCDF files hold several variables, mostly with a time axis.
	if (/^CDF[\x01\x02\x05]/.test(magic)) { return true; }
	if (magic.startsWith('\x89HDF\r\n\x1a\n')) { return size >= HDF5_RANGE_MIN_BYTES; }
	return magic === 'SIMPLE  =' && fitsHasMoreThanOnePlane(prefix, size);
}
