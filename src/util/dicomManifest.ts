import type { DatasetAxis, DatasetManifest, DatasetPlane, DatasetSeries } from '../../shared/dataset';

interface ElementLocation { offset: number; length: number; vr: string; }

export interface DicomImageHeader {
	studyUid: string;
	seriesUid: string;
	sopUid: string;
	seriesNumber?: number;
	seriesDescription?: string;
	studyDate?: string;
	studyDescription?: string;
	instanceNumber?: number;
	acquisitionNumber?: number;
	/** Trigger Time (0018,1060) in ms: the phase of a cardiac series. */
	triggerTime?: number;
	/** Diffusion b-value (0018,9087) in s/mm². */
	bValue?: number;
	/** Content Time, else Acquisition Time, in seconds since midnight. */
	time?: number;
	temporalPosition?: number;
	echoNumber?: number;
	modality?: string;
	frameOfReferenceUid?: string;
	position?: number[];
	orientation?: number[];
	/**
	 * Pixel Spacing (0028,0030) as [between rows, between columns] in mm.
	 *
	 * Read for the 3D bridge, not for the 2D viewer: position and orientation
	 * alone only pin down slice *order*, and a volume handed to a 3D viewer
	 * without in-plane millimetres is unmeasurable.
	 */
	pixelSpacing?: number[];
	/** Slice Thickness (0018,0050) in mm. Ignores gaps, so it is only a fallback. */
	sliceThickness?: number;
	windowCenter?: number;
	windowWidth?: number;
	photometricInterpretation?: string;
	rows?: number;
	columns?: number;
	frames: number;
	/** Slices tiled into the image, for a Siemens mosaic. */
	mosaicSlices?: number;
	/** Columns and rows of the picture the frames are tiles of, for a whole-slide image small enough to put together. */
	slideSize?: [number, number];
	transferSyntax: string;
	hasPixelData: boolean;
}

const LONG_VR = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UN', 'UR', 'UT', 'UV']);

const IMPLICIT_LITTLE = '1.2.840.10008.1.2';
const EXPLICIT_LITTLE = '1.2.840.10008.1.2.1';
const EXPLICIT_BIG = '1.2.840.10008.1.2.2';
const DEFLATED = '1.2.840.10008.1.2.1.99';

/** Transfer syntaxes the image decoder opens (`parse_dicom_context` in dicom.rs). */
export const DECODABLE_TRANSFER_SYNTAXES: ReadonlySet<string> = new Set([
	IMPLICIT_LITTLE, EXPLICIT_LITTLE, EXPLICIT_BIG, DEFLATED,
	'1.2.840.10008.1.2.1.98', '1.2.840.10008.1.2.8.1', // native and deflated frames in items
	'1.2.840.10008.1.2.4.50', '1.2.840.10008.1.2.4.51', // JPEG Baseline, Extended
	'1.2.840.10008.1.2.4.53', '1.2.840.10008.1.2.4.55', // progressive JPEG
	'1.2.840.10008.1.2.4.57', '1.2.840.10008.1.2.4.70', // lossless JPEG
	'1.2.840.10008.1.2.4.80', '1.2.840.10008.1.2.4.81', // JPEG-LS
	'1.2.840.10008.1.2.4.90', '1.2.840.10008.1.2.4.91', // JPEG 2000
	'1.2.840.10008.1.2.4.201', '1.2.840.10008.1.2.4.202', '1.2.840.10008.1.2.4.203', // HTJ2K
	'1.2.840.10008.1.2.4.110', '1.2.840.10008.1.2.4.111', '1.2.840.10008.1.2.4.112', // JPEG XL
	'1.2.840.10008.1.2.5', // RLE
]);

function ascii(bytes: Uint8Array, offset: number, length: number): string {
	let out = '';
	const end = Math.min(bytes.length, offset + length);
	for (let i = offset; i < end; i++) { out += String.fromCharCode(bytes[i]); }
	return out;
}

function readElement(view: DataView, bytes: Uint8Array, offset: number, explicit: boolean, little: boolean) {
	if (offset + 8 > view.byteLength) { return null; }
	const group = view.getUint16(offset, little);
	const element = view.getUint16(offset + 2, little);
	let vr = '';
	let length: number;
	let valueOffset: number;
	if (explicit) {
		vr = ascii(bytes, offset + 4, 2);
		// An unknown VR is read as a short element, as the image decoder does.
		if (LONG_VR.has(vr)) {
			if (offset + 12 > view.byteLength) { return null; }
			length = view.getUint32(offset + 8, little);
			valueOffset = offset + 12;
		} else {
			length = view.getUint16(offset + 6, little);
			valueOffset = offset + 8;
		}
	} else {
		length = view.getUint32(offset + 4, little);
		valueOffset = offset + 8;
	}
	return { group, element, tag: group * 0x10000 + element, vr, length, valueOffset };
}

function skipUndefinedValue(view: DataView, bytes: Uint8Array, start: number, explicit: boolean, little: boolean, endElement = 0xe0dd): number {
	let offset = start;
	while (offset + 8 <= view.byteLength) {
		const group = view.getUint16(offset, little);
		const element = view.getUint16(offset + 2, little);
		if (group === 0xfffe) {
			const length = view.getUint32(offset + 4, little);
			if (element === endElement) { return offset + 8; }
			if (element === 0xe000) {
				offset = length === 0xffffffff
					? skipUndefinedValue(view, bytes, offset + 8, explicit, little, 0xe00d)
					: offset + 8 + length;
				continue;
			}
			offset += 8;
			continue;
		}
		const nested = readElement(view, bytes, offset, explicit, little);
		if (!nested) { return view.byteLength; }
		offset = nested.length === 0xffffffff
			? skipUndefinedValue(view, bytes, nested.valueOffset, explicit && nested.vr !== 'UN', little)
			: nested.valueOffset + nested.length;
	}
	return view.byteLength;
}

function parseNumbers(value: string): number[] | undefined {
	const values = value.split('\\').map(Number);
	return values.length > 0 && values.every(Number.isFinite) ? values : undefined;
}

/** Character sets of the free-text tags; Latin-1 stands in for the others. */
const TEXT_ENCODINGS: Record<string, string> = {
	'ISO_IR 101': 'iso-8859-2', 'ISO_IR 109': 'iso-8859-3', 'ISO_IR 110': 'iso-8859-4', 'ISO_IR 144': 'iso-8859-5',
	'ISO_IR 127': 'iso-8859-6', 'ISO_IR 126': 'iso-8859-7', 'ISO_IR 138': 'iso-8859-8', 'ISO_IR 148': 'windows-1254',
	'ISO_IR 166': 'windows-874', 'ISO_IR 13': 'shift_jis', 'ISO_IR 192': 'utf-8',
	'ISO 2022 IR 87': 'iso-2022-jp', 'ISO 2022 IR 149': 'euc-kr', GB18030: 'gb18030', GBK: 'gbk',
};

/** `named`: a file meta group was found, so `transferSyntax` is the file's own. */
interface DicomPreamble { offset: number; named: boolean; transferSyntax: string }

const VRS = new Set('AE AS AT CS DA DS DT FD FL IS LO LT OB OD OF OL OV OW PN SH SL SQ SS ST SV TM UC UI UL UN UR US UT UV'.split(' '));

/** The file meta group: where the dataset starts and how it is encoded. */
function readPreamble(view: DataView, bytes: Uint8Array): DicomPreamble | null {
	// The group follows the 128-byte preamble and `DICM`; some files lack the
	// preamble, others both.
	let offset = bytes.byteLength >= 132 && ascii(bytes, 128, 4) === 'DICM' ? 132 : ascii(bytes, 0, 4) === 'DICM' ? 4 : 0;
	if (offset === 0) {
		// Without the magic word only a dataset that opens with one of the
		// lowest groups is worth reading further: other files need no scan.
		const group = view.getUint16(0, true);
		if (group !== 0x0002 && group !== 0x0008) { return null; }
		if (group === 0x0008 || !VRS.has(ascii(bytes, 4, 2))) {
			return { offset, named: false, transferSyntax: IMPLICIT_LITTLE };
		}
	}
	let transferSyntax = IMPLICIT_LITTLE;
	while (offset + 8 <= bytes.byteLength) {
		const el = readElement(view, bytes, offset, true, true);
		if (!el || el.group !== 0x0002) { break; }
		if (el.tag === 0x00020010) {
			transferSyntax = ascii(bytes, el.valueOffset, el.length).replace(/[\0 ]+$/g, '');
		}
		offset = el.valueOffset + el.length;
	}
	return { offset, named: true, transferSyntax };
}

/** The dataset of a deflated file, as far as `bytes` reaches. */
async function inflateDataset(bytes: Uint8Array): Promise<Uint8Array> {
	const stream = new DecompressionStream('deflate-raw');
	const writer = stream.writable.getWriter();
	// A cut stream rejects here too; what was inflated until then is used.
	writer.write(bytes as Uint8Array<ArrayBuffer>).then(() => writer.close()).catch(() => undefined);
	const reader = stream.readable.getReader();
	const chunks: Uint8Array[] = [];
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) { break; }
			chunks.push(value);
		}
	} catch { /* a cut or damaged stream: keep its start */ }
	const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
	let at = 0;
	for (const chunk of chunks) { out.set(chunk, at); at += chunk.byteLength; }
	return out;
}

const HEADER_PREFIXES = [64 * 1024, 1024 * 1024];

/**
 * Reads the image header of one file through `read(length)`, which returns its
 * first bytes: a short prefix first, more only when the header runs past it.
 * Null when the file is not DICOM.
 */
export async function readDicomImageHeader(size: number, read: (length: number) => Promise<Uint8Array>): Promise<DicomImageHeader | null> {
	for (const length of [...HEADER_PREFIXES.filter(prefix => prefix < size), size]) {
		const data = await read(length);
		const complete = length === size;
		if (data.byteLength < 8) { return null; }
		const preamble = readPreamble(new DataView(data.buffer, data.byteOffset, data.byteLength), data);
		if (!preamble) { return null; }
		let header: DicomImageHeader | null | undefined;
		if (preamble.transferSyntax === DEFLATED) {
			const dataset = await inflateDataset(data.subarray(preamble.offset));
			header = parseDataset(dataset, { ...preamble, offset: 0 }, complete);
		} else {
			header = parseDataset(data, preamble, complete);
		}
		if (header !== undefined) { return header; }
	}
	return null;
}

/** Parse only technical tags needed to assemble an image series. Deflated files need `readDicomImageHeader`. */
export function parseDicomImageHeader(data: Uint8Array): DicomImageHeader | null {
	if (data.byteLength < 8) { return null; }
	const preamble = readPreamble(new DataView(data.buffer, data.byteOffset, data.byteLength), data);
	if (!preamble || preamble.transferSyntax === DEFLATED) { return null; }
	return parseDataset(data, preamble, true) ?? null;
}

/** Largest whole-slide picture the decoder puts together. */
const SLIDE_MAX_PIXELS = 25_000_000;

/** `NumberOfImagesInMosaic` of a Siemens CSA header, 0 when it is not there. */
function csaMosaicSlices(header: Uint8Array): number {
	const at = ascii(header, 0, header.byteLength).indexOf('NumberOfImagesInMosaic\0');
	const item = at + 64 + 20;
	if (at < 0 || item + 16 > header.byteLength) { return 0; }
	const length = new DataView(header.buffer, header.byteOffset, header.byteLength).getUint32(item + 4, true);
	return Number(ascii(header, item + 16, Math.min(length, 64)).replace(/\0.*$/, '').trim()) || 0;
}

/** The header, null for a damaged one, or undefined when `bytes` is a prefix that ends inside it. */
function parseDataset(bytes: Uint8Array, preamble: DicomPreamble, complete: boolean): DicomImageHeader | null | undefined {
	const { named, transferSyntax } = preamble;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = preamble.offset;
	const encoding = { explicit: transferSyntax !== IMPLICIT_LITTLE, little: transferSyntax !== EXPLICIT_BIG };
	// Without a meta group nothing names the encoding, and some writers declare
	// one and then write the other: the first VR tells.
	const vr = ascii(bytes, offset + 4, 2);
	encoding.explicit = !named || encoding.explicit ? /^[A-Z]{2}$/.test(vr) : VRS.has(vr);

	const tags = new Map<number, ElementLocation>();
	let hasPixelData = false;
	while (offset + 8 <= bytes.byteLength) {
		const el = readElement(view, bytes, offset, encoding.explicit, encoding.little);
		if (!el) { break; }
		if (el.tag === 0x7fe00010 || el.tag === 0x7fe00008 || el.tag === 0x7fe00009) {
			hasPixelData = true;
			break;
		}
		if (el.length === 0xffffffff) {
			offset = skipUndefinedValue(view, bytes, el.valueOffset, encoding.explicit && el.vr !== 'UN', encoding.little);
			continue;
		}
		if (el.valueOffset + el.length > bytes.byteLength) { return complete ? null : undefined; }
		tags.set(el.tag, { offset: el.valueOffset, length: el.length, vr: el.vr });
		offset = el.valueOffset + el.length;
	}
	if (!hasPixelData && !complete) { return undefined; }

	const text = (tag: number): string => {
		const el = tags.get(tag);
		return el ? ascii(bytes, el.offset, el.length).replace(/[\0 ]+$/g, '') : '';
	};
	const number = (tag: number): number | undefined => {
		const value = text(tag).split('\\')[0].trim();
		const parsed = Number(value);
		return value && Number.isFinite(parsed) ? parsed : undefined;
	};
	const ushort = (tag: number): number | undefined => {
		const el = tags.get(tag);
		return el && el.length >= 2 ? view.getUint16(el.offset, encoding.little) : undefined;
	};

	const double = (tag: number): number | undefined => {
		const el = tags.get(tag);
		return el && el.length >= 8 ? view.getFloat64(el.offset, encoding.little) : undefined;
	};
	const charset = text(0x00080005).split('\\').map(name => name.trim()).filter(Boolean).pop() || '';
	const label = (tag: number): string | undefined => {
		const el = tags.get(tag);
		if (!el) { return undefined; }
		const name = TEXT_ENCODINGS[charset];
		let value = text(tag);
		if (name) {
			try { value = new TextDecoder(name).decode(bytes.subarray(el.offset, el.offset + el.length)); } catch { /* keep Latin-1 */ }
		}
		// eslint-disable-next-line no-control-regex
		return value.replace(/[\x00-\x1f]+/g, ' ').trim() || undefined;
	};
	const time = (tag: number): number | undefined => {
		const match = /^(\d{2}):?(\d{2})?:?(\d{2}(?:\.\d+)?)?/.exec(text(tag).trim());
		return match ? Number(match[1]) * 3600 + Number(match[2] || 0) * 60 + Number(match[3] || 0) : undefined;
	};

	/** As the decoder finds them (`dicom_mosaic.rs`), which then takes frame 1 for the first slice. */
	const mosaicSlices = (): number | undefined => {
		if (!text(0x00080008).split('\\').some(part => part.trim() === 'MOSAIC') || (number(0x00280008) ?? 1) > 1) { return undefined; }
		const csa = tags.get(0x00291010);
		const slices = ushort(0x0019100a) || (csa ? csaMosaicSlices(bytes.subarray(csa.offset, csa.offset + csa.length)) : 0);
		const side = Math.ceil(Math.sqrt(slices));
		return slices > 1 && (ushort(0x00280010) || 1) % side === 0 && (ushort(0x00280011) || 1) % side === 0 ? slices : undefined;
	};

	/** As the decoder decides (`dicom_slide.rs`), which then takes the frame after the last tile for the picture. */
	const slideSize = (): [number, number] | undefined => {
		const ulong = (tag: number): number => {
			const el = tags.get(tag);
			return el?.length === 4 ? view.getUint32(el.offset, encoding.little) : 0;
		};
		const [columns, rows] = [ulong(0x00480006), ulong(0x00480007)];
		const [width, height] = [ushort(0x00280011) || 0, ushort(0x00280010) || 0];
		const frames = number(0x00280008) ?? 1;
		if (!(frames > 1 && width && height && columns && rows) || (columns <= width && rows <= height) || columns * rows > SLIDE_MAX_PIXELS) { return undefined; }
		const complete = frames % (Math.ceil(columns / width) * Math.ceil(rows / height)) === 0;
		return complete || text(0x00209311).trim() === 'TILED_SPARSE' ? [columns, rows] : undefined;
	};

	const studyUid = text(0x0020000d);
	const seriesUid = text(0x0020000e);
	if (!named && !studyUid && !seriesUid && !hasPixelData) { return null; }
	return {
		studyUid,
		seriesUid,
		sopUid: text(0x00080018),
		seriesNumber: number(0x00200011),
		seriesDescription: label(0x0008103e) || label(0x00181030),
		studyDate: text(0x00080020).trim() || undefined,
		studyDescription: label(0x00081030),
		instanceNumber: number(0x00200013),
		acquisitionNumber: number(0x00200012),
		triggerTime: number(0x00181060),
		bValue: double(0x00189087),
		time: time(0x00080033) ?? time(0x00080032),
		temporalPosition: number(0x00200100),
		echoNumber: number(0x00180086),
		modality: text(0x00080060) || undefined,
		frameOfReferenceUid: text(0x00200052) || undefined,
		position: parseNumbers(text(0x00200032)),
		orientation: parseNumbers(text(0x00200037)),
		pixelSpacing: parseNumbers(text(0x00280030)),
		sliceThickness: number(0x00180050),
		windowCenter: number(0x00281050),
		windowWidth: number(0x00281051),
		photometricInterpretation: text(0x00280004) || undefined,
		rows: ushort(0x00280010),
		columns: ushort(0x00280011),
		frames: Math.max(1, Math.trunc(number(0x00280008) || 1)),
		mosaicSlices: mosaicSlices(),
		slideSize: slideSize(),
		transferSyntax,
		hasPixelData,
	};
}

function dot(a: number[], b: number[]): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Distance along the slice normal of `orientation`, the one of the series' first image. */
function slicePosition(header: DicomImageHeader, orientation: number[] | undefined): number | undefined {
	if (!header.position || header.position.length < 3 || !header.orientation || !orientation || orientation.length < 6) { return undefined; }
	const [rx, ry, rz, cx, cy, cz] = orientation;
	const normal = [ry * cz - rz * cy, rz * cx - rx * cz, rx * cy - ry * cx];
	return dot(header.position, normal);
}

/** Row and column directions within about 0.1 degree: rounding differs between the slices of some series. */
function sameOrientation(a: number[] | undefined, b: number[] | undefined): boolean {
	if (!a || !b || a.length < 6 || b.length < 6) { return (a?.length ?? 0) < 6 && (b?.length ?? 0) < 6; }
	return [0, 3].every(start => {
		const [u, v] = [a.slice(start, start + 3), b.slice(start, start + 3)];
		const distance = Math.hypot(u[0] - v[0], u[1] - v[1], u[2] - v[2]);
		return distance < 0.0018;
	});
}

/** What can tell images at one slice position apart, in the order it is tried. */
const REPEAT_ATTRIBUTES: { label: string; value: (header: DicomImageHeader) => number | undefined; named: boolean }[] = [
	{ label: 'Trigger time (ms)', value: header => header.triggerTime, named: true },
	{ label: 'b-value', value: header => header.bValue, named: true },
	{ label: 'Volume', value: header => header.acquisitionNumber, named: false },
	{ label: 'Volume', value: header => header.time, named: false },
	{ label: 'Volume', value: header => header.instanceNumber, named: false },
];

/**
 * Tells images apart that share every coordinate: the volumes of an fMRI
 * series, diffusion weightings, cardiac phases. `cells` holds the images of
 * each position. Returns the rank of every image and the axis for it, or null
 * when no position repeats.
 */
function repeatAxis(cells: DicomFolderImage[][]): { ranks: Map<DicomFolderImage, number>; label: string; size: number; valueLabels?: string[] } | null {
	const size = Math.max(...cells.map(cell => cell.length));
	if (size < 2) { return null; }
	const attribute = REPEAT_ATTRIBUTES.find(({ value }) => cells.every(cell => {
		const values = cell.map(image => value(image.header));
		return cell.length < 2 || (values.every(entry => entry !== undefined) && new Set(values).size === cell.length);
	}));
	const ranks = new Map<DicomFolderImage, number>();
	for (const cell of cells) {
		// The images arrive in instance and file name order, which stays when
		// no attribute separates them.
		const ordered = attribute
			? [...cell].sort((a, b) => (attribute.value(a.header) ?? 0) - (attribute.value(b.header) ?? 0))
			: cell;
		ordered.forEach((image, rank) => ranks.set(image, rank));
	}
	if (!attribute?.named) { return { ranks, label: 'Volume', size }; }
	// The values name the steps only when they are the same at every position.
	const values = [...new Set(cells.flat().map(image => attribute.value(image.header)!))].sort((a, b) => a - b);
	const shared = values.length === size && cells.every(cell => cell.length === size);
	return { ranks, label: attribute.label, size, ...(shared ? { valueLabels: values.map(String) } : {}) };
}

function safeId(value: string): string {
	let hash = 2166136261;
	for (let i = 0; i < value.length; i++) { hash = Math.imul(hash ^ value.charCodeAt(i), 16777619); }
	return (hash >>> 0).toString(16);
}

export interface DicomFolderImage {
	/** Identifies the file to the host: a URI string in VS Code, a relative path on the website. */
	resourceUri: string;
	/** Path used for natural ordering and file-name tie-breaks. */
	path: string;
	header: DicomImageHeader;
}

/** Names a study when a folder holds several: its description and date, else its number. */
function studyLabel(header: DicomImageHeader, index: number): string {
	const date = /^(\d{4})(\d{2})(\d{2})$/.exec(header.studyDate || '');
	return [header.studyDescription, date ? `${date[1]}-${date[2]}-${date[3]}` : undefined].filter(Boolean).join(' ')
		|| `Study ${index + 1}`;
}

/** Added to a host's "opened" message when some files were left out. */
export function skippedFilesNote(manifest: DatasetManifest): string {
	const count = manifest.skippedFiles || 0;
	return count > 0 ? ` ${count} DICOM file${count === 1 ? '' : 's'} with an unsupported compression, such as video, ${count === 1 ? 'was' : 'were'} left out.` : '';
}

function basename(path: string): string {
	return path.replace(/\/+$/, '').split('/').pop() || path;
}

/**
 * Groups DICOM images into series and orders slices, frames, time points and
 * echoes. Host-independent: the VS Code folder command and the website's
 * folder picker both build their dataset here.
 */
export function buildDicomManifest(found: DicomFolderImage[], id: string, label: string): DatasetManifest {
	const images = found.filter(image => DECODABLE_TRANSFER_SYNTAXES.has(image.header.transferSyntax));
	const skippedFiles = found.length - images.length;
	if (images.length === 0) {
		throw new Error(skippedFiles > 0
			? `The DICOM files in this folder use a compression the viewer cannot open, such as video (${[...new Set(found.map(image => image.header.transferSyntax))].join(', ')}).`
			: 'No DICOM images with pixel data were found in this folder.');
	}
	// Copies with a different filename are common when users add a .dcm suffix.
	// SOP Instance UID identifies the image object and prevents duplicate slices.
	const uniqueImages = new Map<string, DicomFolderImage>();
	for (const image of [...images].sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))) {
		// Some anonymisers write one UID into every slice, so a copy must also
		// agree on where it belongs.
		const { sopUid, instanceNumber, position } = image.header;
		const key = sopUid ? `${sopUid}|${instanceNumber ?? ''}|${position?.join('\\') ?? ''}` : image.resourceUri;
		if (!uniqueImages.has(key)) { uniqueImages.set(key, image); }
	}
	const groups = new Map<string, DicomFolderImage[]>();
	const orientations = new Map<string, number[][]>();
	for (const image of uniqueImages.values()) {
		const h = image.header;
		const geometry = `${h.rows || 0}x${h.columns || 0}`;
		const identity = h.seriesUid || `${h.studyUid}|series-${h.seriesNumber ?? '?'}`;
		const prefix = `${identity}|${h.frameOfReferenceUid || ''}|${geometry}`;
		const known = orientations.get(prefix) || [];
		let index = known.findIndex(orientation => sameOrientation(orientation, h.orientation));
		if (index < 0) { index = known.push(h.orientation || []) - 1; }
		orientations.set(prefix, known);
		const orientation = known[index].length >= 6
			? known[index].slice(0, 6).map(value => value.toFixed(4)).join('\\') : 'unknown-orientation';
		const key = `${prefix}|${orientation}|${index}`;
		const group = groups.get(key) || [];
		group.push(image);
		groups.set(key, group);
	}

	const studyKey = (h: DicomImageHeader): string => `${h.studyDate || ''}|${h.studyUid}`;
	const studies = [...new Set([...groups.values()].map(group => studyKey(group[0].header)))].sort();
	const orderedGroups = [...groups.entries()].sort(([, a], [, b]) =>
		studies.indexOf(studyKey(a[0].header)) - studies.indexOf(studyKey(b[0].header))
		|| (a[0].header.seriesNumber ?? Number.MAX_SAFE_INTEGER) - (b[0].header.seriesNumber ?? Number.MAX_SAFE_INTEGER));
	const series: DatasetSeries[] = orderedGroups.flatMap(([groupId, group], groupIndex) => {
		const orientation = group[0].header.orientation;
		group.sort((a, b) => {
			const aPosition = slicePosition(a.header, orientation);
			const bPosition = slicePosition(b.header, orientation);
			if (aPosition !== undefined && bPosition !== undefined && Math.abs(aPosition - bPosition) > 1e-6) {
				return aPosition - bPosition;
			}
			return (a.header.instanceNumber ?? Number.MAX_SAFE_INTEGER) - (b.header.instanceNumber ?? Number.MAX_SAFE_INTEGER)
				|| basename(a.path).localeCompare(basename(b.path), undefined, { numeric: true });
		});
		const first = group[0].header;
		const temporalValues = [...new Set(group.map(image => image.header.temporalPosition).filter((value): value is number => value !== undefined))].sort((a, b) => a - b);
		const echoValues = [...new Set(group.map(image => image.header.echoNumber).filter((value): value is number => value !== undefined))].sort((a, b) => a - b);
		const hasTemporalAxis = temporalValues.length > 1;
		const hasEchoAxis = echoValues.length > 1;
		const positions = group.map(image => slicePosition(image.header, orientation));
		const allHavePositions = positions.every((value): value is number => value !== undefined);
		const positionValues = allHavePositions
			? [...new Set((positions as number[]).map(value => Number(value.toFixed(5))))].sort((a, b) => a - b)
			: [];
		const rankWithinDimension = new Map<string, number>();
		const nextRank = new Map<string, number>();
		const hasFrameAxis = group.some(image => image.header.frames > 1);
		const maxFrames = Math.max(...group.map(image => image.header.frames));
		const cells = new Map<string, DicomFolderImage[]>();
		const located = group.map((image, index) => {
			const t = hasTemporalAxis ? Math.max(0, temporalValues.indexOf(image.header.temporalPosition!)) : 0;
			const echo = hasEchoAxis ? Math.max(0, echoValues.indexOf(image.header.echoNumber!)) : 0;
			let z: number;
			if (allHavePositions) {
				z = positionValues.indexOf(Number((positions[index] as number).toFixed(5)));
			} else if (hasTemporalAxis || hasEchoAxis) {
				const dimensionKey = `${t},${echo}`;
				const instanceKey = `${dimensionKey}:${image.header.instanceNumber ?? index}`;
				if (!rankWithinDimension.has(instanceKey)) {
					rankWithinDimension.set(instanceKey, nextRank.get(dimensionKey) || 0);
					nextRank.set(dimensionKey, (nextRank.get(dimensionKey) || 0) + 1);
				}
				z = rankWithinDimension.get(instanceKey)!;
			} else {
				z = index;
			}
			const baseCoordinates: Record<string, number> = { z };
			if (hasTemporalAxis) { baseCoordinates.t = t; }
			if (hasEchoAxis) { baseCoordinates.echo = echo; }
			const cellKey = `${z},${t},${echo}`;
			const cell = cells.get(cellKey);
			if (cell) { cell.push(image); } else { cells.set(cellKey, [image]); }
			return { image, baseCoordinates };
		});
		const repeat = repeatAxis([...cells.values()]);
		const planes: DatasetPlane[] = located.flatMap(({ image, baseCoordinates }) => {
			if (repeat) { baseCoordinates.repeat = repeat.ranks.get(image)!; }
			return Array.from({ length: image.header.frames }, (_, frameIndex) => ({
				coordinates: { ...baseCoordinates, ...(hasFrameAxis ? { frame: frameIndex } : {}) },
				resourceUri: image.resourceUri,
				format: 'dicom' as const,
				frameIndex,
			}));
		});
		const zSize = Math.max(1, ...planes.map(plane => plane.coordinates.z + 1));
		const seriesNumber = first.seriesNumber ?? groupIndex + 1;
		const otherAxes: DatasetAxis[] = [
			...(hasTemporalAxis ? [{ key: 't', label: 'Time', size: temporalValues.length, valueLabels: temporalValues.map(String) }] : []),
			...(hasEchoAxis ? [{ key: 'echo', label: 'Echo', size: echoValues.length, valueLabels: echoValues.map(String) }] : []),
			...(repeat ? [{ key: 'repeat', label: repeat.label, size: repeat.size, ...(repeat.valueLabels ? { valueLabels: repeat.valueLabels } : {}) }] : []),
		];
		const stored: DatasetSeries = {
			id: `dicom-series-${safeId(groupId)}`,
			label: [
				...(studies.length > 1 ? [studyLabel(first, studies.indexOf(studyKey(first)))] : []),
				`Series ${seriesNumber}`,
				...(first.modality ? [first.modality] : []),
				...(first.seriesDescription ? [first.seriesDescription] : []),
			].join(' · '),
			axes: [
				...(zSize > 1 || !hasFrameAxis ? [{ key: 'z', label: 'Slice', size: zSize }] : []),
				...(hasFrameAxis ? [{ key: 'frame', label: 'Frame', size: maxFrames }] : []),
				...otherAxes,
			],
			planes,
		};
		// Whole-slide images: every zoom level that can be shown in one picture, the finest first.
		const levels = group.flatMap(image => image.header.slideSize ? [{ image, size: image.header.slideSize }] : [])
			.sort((a, b) => b.size[0] * b.size[1] - a.size[0] * a.size[1]);
		if (levels.length > 0) {
			return [stored, {
				id: `${stored.id}-slide`,
				label: `${stored.label} · whole slide`,
				axes: [{ key: 'level', label: 'Zoom level', size: levels.length, valueLabels: levels.map(({ size }) => size.join(' × ')) }],
				planes: levels.map(({ image }, level) => ({ coordinates: { level }, resourceUri: image.resourceUri, format: 'dicom' as const, frameIndex: image.header.frames })),
			}];
		}
		// Siemens mosaics: the slices within them as a series of their own.
		const slices = first.mosaicSlices;
		if (!slices || zSize > 1 || hasFrameAxis || group.some(image => image.header.mosaicSlices !== slices)) { return [stored]; }
		return [stored, {
			id: `${stored.id}-slices`,
			label: `${stored.label} · single slices`,
			axes: [{ key: 'z', label: 'Slice', size: slices }, ...otherAxes],
			planes: planes.flatMap(plane => Array.from({ length: slices }, (_, z) =>
				({ ...plane, coordinates: { ...plane.coordinates, z }, frameIndex: z + 1 }))),
		}];
	});

	// Open the series with the most images in it: the first by number is often an
	// overview scan. Slices taken out of mosaics and slide levels do not count.
	const imagesOf = (entry: DatasetSeries): number => /-(?:slide|slices)$/.test(entry.id) ? 0 : entry.axes[0].size;
	const initialSeriesIndex = series.reduce((best, entry, index) => imagesOf(entry) > imagesOf(series[best]) ? index : best, 0);

	return {
		id: `dicom-${safeId(id)}`,
		kind: 'dicom',
		label,
		series,
		initialSeriesIndex,
		initialCoordinates: { ...series[initialSeriesIndex].planes[0].coordinates },
		...(skippedFiles > 0 ? { skippedFiles } : {}),
	};
}
