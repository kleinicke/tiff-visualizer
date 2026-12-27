"use strict";

import { loadPako } from './lazy-vendor-loader.js';

/** More text than anyone reads in the panel; a few kilobytes can inflate to gigabytes. */
const MAX_TEXT_BYTES = 1 << 20;

/** Inflate a zlib stream to UTF-8 text, stopping at `MAX_TEXT_BYTES`. */
async function inflateText(bytes: Uint8Array): Promise<string> {
	const NativeDecompressionStream = (globalThis as any).DecompressionStream;
	if (typeof NativeDecompressionStream !== 'function') {
		return new TextDecoder('utf-8').decode((await loadPako()).inflate(bytes));
	}
	const source = new Blob([bytes as BlobPart]).stream();
	const inflated: ReadableStream<Uint8Array> = source.pipeThrough(new NativeDecompressionStream('deflate'));
	const reader = inflated.getReader();
	const decoder = new TextDecoder('utf-8');
	let text = '';
	let length = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) { return text + decoder.decode(); }
		text += decoder.decode(value.subarray(0, MAX_TEXT_BYTES - length), { stream: true });
		length += value.length;
		if (length > MAX_TEXT_BYTES) {
			void reader.cancel().catch((): void => undefined);
			return `${text}… (cut after 1 MB)`;
		}
	}
}

/**
 * Shared helpers for the TIFF tag/metadata dump surfaced in the Metadata panel.
 *
 * The Rust/WASM decoder (default path) walks the raw IFD generically and
 * returns every tag it finds — including Exif/GPS sub-IFD tags — as a JSON
 * string via `TiffResult.all_tags_json`. `parseAllTagsJson` just parses that.
 *
 * The geotiff.js fallback path (used when the Rust decoder rejects a TIFF
 * variant) doesn't expose an equivalent raw-tag walk, so `buildTagsFromGeotiffImage`
 * enumerates whatever geotiff.js already parsed into `image.fileDirectory` /
 * `image.geoKeys` generically — no curated tag list on this path either.
 */

export interface TagEntry {
	tag: number | null;
	name: string;
	group: string;
	value: string;
	/** Displayed tag number, e.g. `(0010,0010)` for DICOM. */
	id?: string;
	/** Value representation (DICOM VR). */
	vr?: string;
	/** Nesting level in a tree of tags; children follow their parent. */
	depth?: number;
	/** `sequence` and `item` rows can be expanded. */
	kind?: 'element' | 'sequence' | 'item';
	private?: boolean;
	/** `value` is shortened; `loadFull` reads the whole value. */
	loadFull?: () => Promise<string>;
}

export function parseAllTagsJson(json: string | undefined | null): TagEntry[] {
	if (!json) { return []; }
	try {
		const parsed = JSON.parse(json);
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

/** The file's BitsPerSample (tag 258) for the first sample, or 0 if not listed. */
export function parseBitsPerSample(tags: TagEntry[]): number {
	const entry = tags?.find(tag => tag?.tag === 258 || tag?.name === 'BitsPerSample');
	return Number(/\d+/.exec(String(entry?.value ?? ''))?.[0] ?? 0);
}

/**
 * Extract the GDAL_NODATA sentinel (TIFF tag 42113) from a parsed tag list,
 * if present. The Rust/WASM path carries the numeric tag id (42113, printed
 * as "GdalNodata" by the tiff crate, or "Unknown(42113)" if unrecognized);
 * the geotiff.js fallback path has no numeric ids (`buildTagsFromGeotiffImage`
 * sets tag: null) but names it "GDAL_NODATA" after its fileDirectory key —
 * so match the id when present and otherwise the name (case-insensitive
 * "nodata", or the id embedded in the Unknown(id) fallback form).
 */
export function parseGdalNodata(tags: TagEntry[]): number | undefined {
	if (!Array.isArray(tags)) { return undefined; }
	for (const tag of tags) {
		const name = String(tag?.name || '');
		const unknownMatch = /unknown\((\d+)\)/i.exec(name);
		const matchesByNumber = tag?.tag === 42113 ||
			(!!unknownMatch && Number(unknownMatch[1]) === 42113);
		if (!/nodata/i.test(name) && !matchesByNumber) { continue; }
		const value = parseFloat(String(tag.value));
		if (Number.isFinite(value)) { return value; }
	}
	return undefined;
}

/**
 * The GDAL_NODATA sentinel as it appears among `data`'s samples. GDAL compares
 * a Float32 band with the sentinel cast to float, and GDAL_NODATA is text such
 * as "-3.4e+38" whose double never equals a 32-bit sample: the value is
 * rounded to float32 whenever the samples are held as float32.
 */
export function nodataForSamples(nodata: number | undefined, data: unknown): number | undefined {
	if (nodata === undefined) { return undefined; }
	const first = Array.isArray(data) ? data[0] : data;
	return first instanceof Float32Array ? Math.fround(nodata) : nodata;
}

/**
 * Whether the samples beyond the colour samples are alpha, from ExtraSamples
 * (TIFF tag 338). Values 1 (associated) and 2 (unassociated) are alpha; 0 is
 * "unspecified", which is what GDAL writes for an ordinary multi-band raster.
 *
 * Returns undefined when the file says nothing, leaving the caller's default
 * in place — an absent tag on a 2-sample image is genuinely ambiguous, and
 * gray+alpha is the commoner reading outside the geospatial world.
 *
 * Matching follows `parseGdalNodata`: the numeric id on the Rust/WASM path,
 * the name on the geotiff.js fallback path (which carries no ids).
 */
export function parseExtraSamplesAreAlpha(tags: TagEntry[]): boolean | undefined {
	if (!Array.isArray(tags)) { return undefined; }
	for (const tag of tags) {
		const name = String(tag?.name || '');
		const unknownMatch = /unknown\((\d+)\)/i.exec(name);
		const matchesByNumber = tag?.tag === 338 ||
			(!!unknownMatch && Number(unknownMatch[1]) === 338);
		if (!/^extrasamples$/i.test(name) && !matchesByNumber) { continue; }
		// The tag is a list, one entry per extra sample. Any entry claiming
		// alpha makes the last sample alpha for display purposes.
		const values = String(tag.value).split(/[,\s]+/)
			.map(part => Number(part))
			.filter(value => Number.isFinite(value));
		if (values.length === 0) { return undefined; }
		if (values.some(value => value === 1 || value === 2)) { return true; }
		// Unknown vendor values do not declare independent scientific bands.
		return values.every(value => value === 0) ? false : undefined;
	}
	return undefined;
}

function stringifyTagValue(value: any): string {
	if (value === null || value === undefined) { return ''; }
	if (Array.isArray(value) || ArrayBuffer.isView(value)) {
		return Array.from(value as ArrayLike<any>).join(', ');
	}
	if (typeof value === 'object') {
		try { return JSON.stringify(value); } catch { return String(value); }
	}
	return String(value);
}

/** Tags GDAL stores only on the full-resolution page, by geotiff.js name. */
const FULL_RESOLUTION_TAG_NAMES = new Set(['ModelPixelScale', 'ModelTiepoint', 'ModelTransformation', 'GeoKeyDirectory', 'GeoDoubleParams', 'GeoAsciiParams', 'GDAL_METADATA']);
/** Also taken from there, unless the level carries its own. */
const INHERITED_TAG_NAMES = new Set(['ImageDescription', 'GDAL_NODATA']);

/**
 * Enumerate every tag geotiff.js has already parsed for an image, generically
 * (no curated subset) — used only on the geotiff.js compatibility fallback
 * path, since the Rust/WASM decoder path has its own raw-IFD walk.
 * @param image - geotiff.js GeoTIFFImage instance
 *
 * For a pyramid level, `fullImage` is the page it reduces. Its placement and
 * band metadata apply to the level too, as in Rust's `extract_page_tags_json`.
 */
export function buildTagsFromGeotiffImage(image: any, fullImage: any = image): TagEntry[] {
	const out: TagEntry[] = [];
	let fileDirectory = image?.fileDirectory || {};
	if (fullImage && fullImage !== image) {
		const full = fullImage.fileDirectory || {};
		const pick = (from: any, keep: (name: string) => boolean) => Object.fromEntries(Object.entries(from).filter(([name]) => keep(name)));
		fileDirectory = {
			...pick(full, name => INHERITED_TAG_NAMES.has(name)),
			...pick(fileDirectory, name => !FULL_RESOLUTION_TAG_NAMES.has(name)),
			...pick(full, name => FULL_RESOLUTION_TAG_NAMES.has(name)),
		};
	}
	for (const [name, rawValue] of Object.entries(fileDirectory)) {
		out.push({ tag: null, name, group: 'TIFF', value: stringifyTagValue(rawValue) });
	}
	// geotiff.js resolves the GeoKeyDirectory into a plain object when present.
	let geoKeys = null;
	try { geoKeys = typeof fullImage?.getGeoKeys === 'function' ? fullImage.getGeoKeys() : fullImage?.geoKeys; } catch { /* not a GeoTIFF */ }
	if (geoKeys && typeof geoKeys === 'object') {
		for (const [name, rawValue] of Object.entries(geoKeys)) {
			out.push({ tag: null, name, group: 'GeoKeys', value: stringifyTagValue(rawValue) });
		}
	}
	return out;
}

/**
 * Flatten an arbitrary nested metadata object
 * into {tag,name,group,value} rows, generically — nested plain objects
 * become dotted name prefixes (e.g. "lens.MinFocal"), so every field the
 * decoder returns is included, however deeply nested, without a curated list
 * of known fields. Binary sample blobs (e.g. an embedded ICC profile) are
 * skipped since they aren't meaningful as text.
 */
export function flattenObjectToTags(obj: any, group: string): TagEntry[] {
	const out: TagEntry[] = [];

	function walk(prefix: string, value: any): void {
		if (value === null || value === undefined) { return; }
		if (value instanceof Date) {
			out.push({ tag: null, name: prefix, group, value: value.toISOString() });
			return;
		}
		if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
			const typedArray = value as unknown as Uint8Array;
			if (typedArray.length > 64) { return; } // binary blob, not useful as text
			out.push({ tag: null, name: prefix, group, value: stringifyTagValue(typedArray) });
			return;
		}
		if (Array.isArray(value)) {
			out.push({ tag: null, name: prefix, group, value: stringifyTagValue(value) });
			return;
		}
		if ((value as any)?.lazyTiffIndex) {
			out.push({ tag: null, name: prefix, group, value: `${(value as any).length} entries (loaded on demand)` });
			return;
		}
		if (typeof value === 'object') {
			for (const [key, v] of Object.entries(value)) {
				walk(prefix ? `${prefix}.${key}` : key, v);
			}
			return;
		}
		out.push({ tag: null, name: prefix, group, value: String(value) });
	}

	walk('', obj);
	return out;
}

/**
 * Locate a JPEG's embedded Exif blob (the APP1 segment's payload, minus its
 * "Exif\0\0" prefix) by scanning markers linearly. Returns the raw TIFF-
 * structured bytes ready for the WASM decoder's generic tag walker, or null
 * if the file isn't a JPEG or carries no Exif APP1 segment.
 */
export function findJpegExifBlob(bytes: Uint8Array): Uint8Array | null {
	if (!(bytes instanceof Uint8Array) || bytes.length < 4) { return null; }
	if (bytes[0] !== 0xFF || bytes[1] !== 0xD8) { return null; } // not a JPEG (no SOI)

	let offset = 2;
	while (offset + 4 <= bytes.length) {
		if (bytes[offset] !== 0xFF) { break; } // not a marker — malformed, stop scanning
		const marker = bytes[offset + 1];
		offset += 2;
		// Markers with no payload: TEM (0x01) and RST0-7 (0xD0-0xD7).
		if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) { continue; }
		if (marker === 0xD9) { break; } // EOI
		if (marker === 0xDA) { break; } // SOS — entropy-coded data follows, no more markers to scan
		if (offset + 2 > bytes.length) { break; }
		const segmentLength = (bytes[offset] << 8) | bytes[offset + 1]; // includes these 2 length bytes
		const payloadStart = offset + 2;
		const payloadEnd = offset + segmentLength;
		if (segmentLength < 2 || payloadEnd > bytes.length) { break; }

		if (marker === 0xE1 && payloadEnd - payloadStart >= 6) { // APP1
			const sig = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00]; // "Exif\0\0"
			let matches = true;
			for (let i = 0; i < 6; i++) {
				if (bytes[payloadStart + i] !== sig[i]) { matches = false; break; }
			}
			if (matches) {
				return bytes.subarray(payloadStart + 6, payloadEnd);
			}
		}
		offset = payloadEnd;
	}
	return null;
}

/**
 * The Exif payload of a WebP file's `EXIF` chunk, without the optional
 * "Exif\0\0" prefix some writers add, or null. Only extended (VP8X) files
 * can carry one, and their header flags say whether they do.
 */
export function findWebpExifBlob(bytes: Uint8Array): Uint8Array | null {
	if (!(bytes instanceof Uint8Array) || bytes.length < 30) { return null; }
	const tag = (at: number) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
	if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP' || tag(12) !== 'VP8X') { return null; }
	if ((bytes[20] & 0x08) === 0) { return null; } // VP8X flags: no Exif metadata
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 12;
	while (offset + 8 <= bytes.length) {
		const size = view.getUint32(offset + 4, true);
		const start = offset + 8;
		const end = start + size;
		if (end > bytes.length) { break; }
		if (tag(offset) === 'EXIF') {
			const hasPrefix = size >= 6 && tag(start) === 'Exif' && bytes[start + 4] === 0 && bytes[start + 5] === 0;
			return bytes.subarray(hasPrefix ? start + 6 : start, end);
		}
		offset = end + (size & 1); // chunks are padded to an even length
	}
	return null;
}

function latin1Decode(bytes: Uint8Array): string {
	let s = '';
	for (let i = 0; i < bytes.length; i++) { s += String.fromCharCode(bytes[i]); }
	return s;
}

export interface PngChunkMetadata {
	/** Native readback must account for transparency and animation. */
	hasTransparency?: boolean;
	animated?: boolean;
	/** A browser decode converts the stored samples to sRGB. */
	colorManaged?: boolean;
	/** raw TIFF-structured bytes from the eXIf chunk, if present */
	exifBlob: Uint8Array | null;
	/** What the other chunks say about the samples, then tEXt/zTXt/iTXt keyword+text pairs */
	textEntries: { name: string; value: string }[];
}

/** The colour chunks of a PNG, by name. */
type PngColorChunks = Partial<Record<'cICP' | 'iCCP' | 'sRGB' | 'gAMA' | 'cHRM', Uint8Array>>;

function u32At(bytes: Uint8Array, at: number): number {
	return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(at, false);
}

/**
 * Whether Chromium converts the samples of an 8-bit PNG. It uses the first of
 * cICP, iCCP, sRGB and gAMA (with cHRM) that is present, leaves a gamma within
 * 5 % of 1/2.2 alone, and ignores cHRM on its own.
 */
function browserConvertsColor(color: PngColorChunks): boolean {
	if (color.cICP) { return String([...color.cICP]) !== '1,13,0,1'; }
	if (color.iCCP) { return true; }
	if (color.sRGB || !color.gAMA) { return false; }
	return !!color.cHRM || Math.abs(u32At(color.gAMA, 0) / 100000 * 2.2 - 1) >= 0.05;
}

const PNG_INTENTS = ['Perceptual', 'Relative colorimetric', 'Saturation', 'Absolute colorimetric'];
const CICP_PRIMARIES: Record<number, string> = { 1: 'BT.709', 9: 'BT.2020', 11: 'DCI-P3', 12: 'Display P3' };
const CICP_TRANSFERS: Record<number, string> = { 1: 'BT.709', 8: 'Linear', 13: 'sRGB', 16: 'PQ', 18: 'HLG' };

/** A chunk that describes the samples, as a metadata row, or null for any other. */
function describePngChunk(type: string, chunk: Uint8Array): { name: string; value: string } | null {
	const scaled = (at: number, unit: number) => String(u32At(chunk, at) / unit);
	switch (type) {
		case 'sBIT': return { name: 'Significant bits', value: [...chunk].join(' ') };
		case 'pHYs': {
			const [x, y] = [u32At(chunk, 0), u32At(chunk, 4)];
			if (!x || !y) { return null; }
			// 1: pixels per metre; otherwise only the ratio is known.
			if (chunk[8] !== 1) { return { name: 'Pixel aspect ratio', value: `${y}:${x}` }; }
			const size = (perMetre: number) => Number((1e6 / perMetre).toPrecision(6));
			return { name: 'Pixel size', value: `${size(x)} × ${size(y)} µm (${Math.round(x * 0.0254)} dpi)` };
		}
		case 'gAMA': return { name: 'Gamma', value: scaled(0, 100000) };
		case 'cHRM': return { name: 'Chromaticities (white, red, green, blue)',
			value: [0, 8, 16, 24].map(at => `${scaled(at, 100000)} ${scaled(at + 4, 100000)}`).join(', ') };
		case 'sRGB': return { name: 'sRGB intent', value: PNG_INTENTS[chunk[0]] ?? String(chunk[0]) };
		case 'iCCP': return { name: 'ICC profile', value: latin1Decode(chunk.subarray(0, chunk.indexOf(0))) };
		case 'cICP': return { name: 'Color encoding (cICP)',
			value: `${CICP_PRIMARIES[chunk[0]] ?? `primaries ${chunk[0]}`}, ${CICP_TRANSFERS[chunk[1]] ?? `transfer ${chunk[1]}`}, ${chunk[3] ? 'full' : 'limited'} range` };
		case 'mDCV': return { name: 'Mastering luminance', value: `${scaled(20, 10000)} to ${scaled(16, 10000)} cd/m²` };
		case 'cLLI': return { name: 'Content light level', value: `maximum ${scaled(0, 10000)}, frame average ${scaled(4, 10000)} cd/m²` };
		default: return null;
	}
}

/**
 * Scan a PNG byte stream's chunks for the eXIf chunk (a raw Exif/TIFF blob,
 * no "Exif\0\0" prefix — unlike JPEG's APP1) and any tEXt/zTXt/iTXt text
 * chunks (PNG's own native key/value metadata), decompressing zTXt/iTXt
 * payloads. Malformed/unsupported individual chunks
 * are skipped rather than aborting the whole scan.
 */
export async function parsePngChunks(bytes: Uint8Array): Promise<PngChunkMetadata> {
	const result: PngChunkMetadata = { exifBlob: null, textEntries: [] };
	const color: PngColorChunks = {};
	const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
	if (!(bytes instanceof Uint8Array) || bytes.length < 8) { return result; }
	for (let i = 0; i < 8; i++) {
		if (bytes[i] !== sig[i]) { return result; }
	}

	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 8;
	while (offset + 12 <= bytes.length) {
		const length = view.getUint32(offset, false);
		const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
		const dataStart = offset + 8;
		const dataEnd = dataStart + length;
		if (dataEnd + 4 > bytes.length) { break; }
		const chunk = bytes.subarray(dataStart, dataEnd);

		try {
			const described = describePngChunk(type, chunk);
			if (described) { result.textEntries.push(described); }
			if (type === 'tRNS') {
				result.hasTransparency = true;
			} else if (type === 'acTL') {
				result.animated = true;
			} else if (type === 'cICP' || type === 'iCCP' || type === 'sRGB' || type === 'gAMA' || type === 'cHRM') {
				color[type] = chunk;
			} else if (type === 'eXIf') {
				result.exifBlob = chunk;
			} else if (type === 'tEXt') {
				const nullIdx = chunk.indexOf(0);
				if (nullIdx >= 0) {
					result.textEntries.push({
						name: latin1Decode(chunk.subarray(0, nullIdx)),
						value: latin1Decode(chunk.subarray(nullIdx + 1))
					});
				}
			} else if (type === 'zTXt') {
				const nullIdx = chunk.indexOf(0);
				if (nullIdx >= 0) {
					const keyword = latin1Decode(chunk.subarray(0, nullIdx));
					const compressed = chunk.subarray(nullIdx + 2); // skip null + 1-byte compression method
					const text = await inflateText(compressed);
					result.textEntries.push({ name: keyword, value: text });
				}
			} else if (type === 'iTXt') {
				let p = chunk.indexOf(0);
				const keyword = latin1Decode(chunk.subarray(0, p));
				const compressionFlag = chunk[p + 1];
				p += 3; // null + compression flag + compression method
				const langEnd = chunk.indexOf(0, p);
				p = langEnd + 1;
				const translatedEnd = chunk.indexOf(0, p);
				p = translatedEnd + 1;
				const textBytes = chunk.subarray(p);
				const text = compressionFlag === 1
					? await inflateText(textBytes)
					: new TextDecoder('utf-8').decode(textBytes);
				result.textEntries.push({ name: keyword, value: text });
			} else if (type === 'IEND') {
				break;
			}
		} catch {
			// Skip malformed/unsupported individual chunk, keep scanning.
		}

		offset = dataEnd + 4; // skip CRC
	}
	result.colorManaged = browserConvertsColor(color);
	return result;
}
