/**
 * Small, conservative image signature detector shared by the extension host
 * and the standalone browser. It only returns a format when the leading bytes
 * are distinctive enough to override a filename. Ambiguous/headerless formats
 * deliberately return null and retain extension/native-browser routing.
 */

import { extensionOf, FORMATS } from '../../media/modules/format-registry';

const CAMERA_RAW = FORMATS.find(entry => entry.kind === 'camera-raw')!.extensions;

export interface DetectedImageFormat {
	/** A format-registry hint (normally its canonical extension). */
	hint: string;
	/** Extension used when a downloaded object needs a decoder-readable name. */
	extension: string;
	label: string;
}

export const IMAGE_HEADER_PROBE_BYTES = 4096;

function has(bytes: Uint8Array, offset: number, values: readonly number[]): boolean {
	if (offset < 0 || offset + values.length > bytes.length) { return false; }
	return values.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
	if (offset < 0 || offset + length > bytes.length) { return ''; }
	let value = '';
	for (let index = offset; index < offset + length; index++) {
		value += String.fromCharCode(bytes[index]);
	}
	return value;
}

function detected(hint: string, extension: string, label: string): DetectedImageFormat {
	return { hint, extension, label };
}

const DICOM_VR = new Set(('AE AS AT CS DA DS DT FD FL IS LO LT OB OD OF OL OV OW PN SH SL SQ SS ST SV TM UC UI UL UN UR US UT UV').split(' '));

/** Older DICOM files start with the first element instead of the 128-byte preamble. */
function isDicomWithoutPreamble(bytes: Uint8Array): boolean {
	if (bytes.length < 20) { return false; }
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const group = view.getUint16(0, true);
	const element = view.getUint16(2, true);
	if (!(group === 2 && element <= 0x16) && !(group === 8 && element <= 0x18)) { return false; }
	const vr = ascii(bytes, 4, 2);
	if (DICOM_VR.has(vr)) { return true; }
	// Without VRs only the lengths speak: the next element has to follow in order.
	const length = view.getUint32(4, true);
	const next = 8 + length;
	return length % 2 === 0 && length <= 1024 && next + 4 <= bytes.length
		&& view.getUint16(next, true) === group && view.getUint16(next + 2, true) > element;
}

/** `BM` alone also starts ordinary text; the info header's size confirms it. */
function isBmp(bytes: Uint8Array): boolean {
	return ascii(bytes, 0, 2) === 'BM' && [12, 16, 40, 52, 56, 64, 108, 124].includes(bytes[14]) && has(bytes, 15, [0, 0, 0]);
}

/** 00 00 01 00 is also raw 16-bit data (0, 1); an icon's directory follows it. */
function isIco(bytes: Uint8Array): boolean {
	if (!has(bytes, 0, [0x00, 0x00, 0x01, 0x00]) || bytes.length < 22) { return false; }
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const count = view.getUint16(4, true);
	return count >= 1 && count <= 256 && bytes[9] === 0 && view.getUint16(10, true) <= 1 && view.getUint16(12, true) <= 32
		&& view.getUint32(14, true) > 0 && view.getUint32(18, true) >= 6 + count * 16;
}

function sniffZip(bytes: Uint8Array): DetectedImageFormat | null {
	// ORA and KRA require an uncompressed `mimetype` first ZIP member. NPZ
	// normally starts with an .npy member. We inspect only that local header;
	// classifying every PK file as one of these formats would be dangerous.
	if (!has(bytes, 0, [0x50, 0x4b, 0x03, 0x04]) || bytes.length < 30) { return null; }
	const method = bytes[8] | (bytes[9] << 8);
	const nameLength = bytes[26] | (bytes[27] << 8);
	const extraLength = bytes[28] | (bytes[29] << 8);
	const name = ascii(bytes, 30, nameLength).replace(/\\/g, '/').toLowerCase();
	const payloadOffset = 30 + nameLength + extraLength;
	if (name === 'mimetype' && method === 0) {
		const payload = ascii(bytes, payloadOffset, Math.max(0, Math.min(64, bytes.length - payloadOffset)));
		if (payload.startsWith('image/openraster')) { return detected('ora', 'ora', 'OpenRaster'); }
		if (payload.startsWith('application/x-krita')) { return detected('kra', 'kra', 'Krita'); }
	}
	// The folder is named after the file; `data.pkl` comes first in every torch.save archive.
	if (/^(?:[^/]+\/)?data\.pkl$/.test(name)) { return detected('pt', 'pt', 'PyTorch'); }
	if (/(^|\/)[^/]+\.npy$/i.test(name)) { return detected('npz', 'npz', 'NumPy archive'); }
	return null;
}

/** The camera raw formats with a signature of their own; the others look like any TIFF. */
function sniffCameraRaw(bytes: Uint8Array): string | null {
	if (ascii(bytes, 0, 4) === 'II*\0' && ascii(bytes, 8, 2) === 'CR') { return 'cr2'; }
	if (ascii(bytes, 4, 8) === 'ftypcrx ') { return 'cr3'; }
	if (ascii(bytes, 0, 15) === 'FUJIFILMCCD-RAW') { return 'raf'; }
	if (/^(?:IIR[OS]|MMOR)$/.test(ascii(bytes, 0, 4))) { return 'orf'; }
	if (ascii(bytes, 0, 4) === 'IIU\0') { return 'rw2'; }
	if (ascii(bytes, 0, 4) === '\0MRM') { return 'mrw'; }
	return null;
}

/** `name`, the file's or a URL's, tells most camera raw photos from the TIFF files they are built like. */
export function sniffImageFormat(bytes: Uint8Array, name = ''): DetectedImageFormat | null {
	const detected = sniffContent(bytes);
	const extension = extensionOf(name);
	return detected?.hint === 'tiff' && CAMERA_RAW.includes(extension) ? { hint: extension, extension, label: 'Camera raw' } : detected;
}

function sniffContent(bytes: Uint8Array): DetectedImageFormat | null {
	// DICOM's 128-byte preamble is application-defined, and PS3.10 7.1 names a
	// TIFF header there as a use: such "dual personality" files start with
	// `II*\0`/`MM\0*`. The `DICM` marker after the preamble is the stronger
	// signature, so it is checked before any magic at offset 0.
	if (ascii(bytes, 128, 4) === 'DICM') { return detected('dicom', 'dcm', 'DICOM'); }
	const camera = sniffCameraRaw(bytes);
	if (camera) { return detected(camera, camera, 'Camera raw'); }
	if (has(bytes, 0, [0x49, 0x49, 0x2a, 0x00]) || has(bytes, 0, [0x4d, 0x4d, 0x00, 0x2a])
		|| has(bytes, 0, [0x49, 0x49, 0x2b, 0x00]) || has(bytes, 0, [0x4d, 0x4d, 0x00, 0x2b])) {
		return detected('tiff', 'tif', 'TIFF');
	}
	if (has(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
		return detected('png', 'png', 'PNG');
	}
	if (has(bytes, 0, [0xff, 0xd8, 0xff])) { return detected('jpg', 'jpg', 'JPEG'); }
	if (has(bytes, 0, [0x76, 0x2f, 0x31, 0x01])) { return detected('exr', 'exr', 'OpenEXR'); }
	if (has(bytes, 0, [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59])) { return detected('npy', 'npy', 'NumPy'); }
	if (ascii(bytes, 0, 10) === '#?RADIANCE' || ascii(bytes, 0, 6) === '#?RGBE') {
		return detected('hdr', 'hdr', 'Radiance HDR');
	}
	if (/^P(?:[FH]4?|[fh])\s/.test(ascii(bytes, 0, 4))) {
		return detected('pfm', 'pfm', 'PFM');
	}
	if (bytes[0] === 0x50 && bytes[1] >= 0x31 && bytes[1] <= 0x37 && /\s/.test(ascii(bytes, 2, 1))) {
		const extension = bytes[1] === 0x31 || bytes[1] === 0x34 ? 'pbm'
			: bytes[1] === 0x32 || bytes[1] === 0x35 ? 'pgm' : bytes[1] === 0x37 ? 'pam' : 'ppm';
		return detected(extension, extension, 'NetPBM');
	}
	if (bytes.length >= 12 && has(bytes, 0, [0x01, 0xda]) && bytes[2] <= 1
		&& (bytes[3] === 1 || bytes[3] === 2) && bytes[4] === 0 && bytes[5] >= 1 && bytes[5] <= 3) {
		return detected('rgb', 'rgb', 'SGI RGB');
	}
	if (isBmp(bytes)) { return detected('bmp', 'bmp', 'BMP'); }
	if (isIco(bytes)) { return detected('ico', 'ico', 'ICO'); }
	if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
		return detected('webp', 'webp', 'WebP');
	}
	if (ascii(bytes, 4, 4) === 'ftyp') {
		const brands = ascii(bytes, 8, Math.min(48, bytes.length - 8));
		if (/(?:avif|avis)/.test(brands)) { return detected('avif', 'avif', 'AVIF'); }
		if (/heic|heix|heim|heis|mif1/.test(brands)) { return detected('heic', 'heic', 'HEIC'); }
	}
	if (has(bytes, 0, [0xff, 0x0a]) || has(bytes, 0, [0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a])) {
		return detected('jxl', 'jxl', 'JPEG XL');
	}
	if (has(bytes, 0, [0x49, 0x49, 0xbc, 0x01])) { return detected('jxr', 'jxr', 'JPEG XR'); }
	if (has(bytes, 0, [0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50, 0x20, 0x20, 0x0d, 0x0a, 0x87, 0x0a])
		|| has(bytes, 0, [0xff, 0x4f, 0xff, 0x51])) {
		return detected('jp2', 'jp2', 'JPEG 2000');
	}
	if (ascii(bytes, 0, 9) === 'SIMPLE  =' || ascii(bytes, 0, 9) === 'XTENSION=') {
		return detected('fits', 'fits', 'FITS');
	}
	if (isDicomWithoutPreamble(bytes)) { return detected('dicom', 'dcm', 'DICOM'); }
	if (ascii(bytes, 0, 3) === 'CDF' && [1, 2, 5].includes(bytes[3])) {
		return detected('netcdf', 'nc', 'NetCDF');
	}
	// HDF5, which NetCDF-4 is; a user block (MATLAB 7.3) moves the signature.
	if ([0, 512, 1024, 2048].some(at => has(bytes, at, [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]))) {
		return detected('nc4', 'nc4', 'HDF5 / NetCDF-4');
	}
	if (ascii(bytes, 344, 4) === 'n+1\0' || ascii(bytes, 4, 8) === 'n+2\0\r\n\x1a\n') {
		return detected('nii', 'nii', 'NIfTI');
	}
	if (/^NRRD000\d$/.test(ascii(bytes, 0, 8))) { return detected('nrrd', 'nrrd', 'NRRD'); }
	// Versions 5 to 7; a 7.3 file is HDF5 behind the same text.
	if (has(bytes, 124, [0, 1, 0x49, 0x4d]) || has(bytes, 124, [1, 0, 0x4d, 0x49])) { return detected('mat', 'mat', 'MATLAB'); }
	// The length of a JSON header below 2^24 bytes, then the header itself.
	if (has(bytes, 3, [0, 0, 0, 0, 0]) && /^\{\s*"/.test(ascii(bytes, 8, 8))) { return detected('safetensors', 'safetensors', 'safetensors'); }
	if (/^(?:ObjectType|NDims) *= *(?:Image|\d)/.test(ascii(bytes, 0, 24))) { return detected('mha', 'mha', 'MetaImage'); }
	// The volume's machine stamp follows, which old writers left empty.
	if (/^MAP[ \0]$/.test(ascii(bytes, 208, 4))) { return detected('mrc', 'mrc', 'MRC'); }
	if (ascii(bytes, 0, 10) === 'ZISRAWFILE') { return detected('czi', 'czi', 'Zeiss CZI'); }
	if (has(bytes, 0, [0xda, 0xce, 0xbe, 0x0a])) { return detected('nd2', 'nd2', 'Nikon ND2'); }
	// Bytes 4-7 hold the length of the XML header block, which begins with 0x2a.
	if (has(bytes, 0, [0x70, 0x00, 0x00, 0x00]) && bytes[8] === 0x2a) {
		return detected('lif', 'lif', 'Leica LIF');
	}
	// SDT: the header marker, and an information text right behind the 42-byte header.
	if (has(bytes, 32, [0x55, 0x55]) && has(bytes, 2, [42, 0, 0, 0])) {
		return detected('sdt', 'sdt', 'Becker & Hickl SDT');
	}
	if (ascii(bytes, 0, 4) === '8BPS' && (has(bytes, 4, [0x00, 0x01]) || has(bytes, 4, [0x00, 0x02]))) {
		return bytes[5] === 0x02 ? detected('psb', 'psb', 'Photoshop Large') : detected('psd', 'psd', 'Photoshop');
	}
	if (ascii(bytes, 0, 9) === 'gimp xcf ') { return detected('xcf', 'xcf', 'GIMP XCF'); }
	return sniffZip(bytes);
}

/** Only the response operations the desktop and browser image readers share. */
export interface ImageResponse {
	readonly ok: boolean;
	readonly status: number;
	readonly statusText: string;
	readonly headers: Pick<Headers, 'get'>;
	readonly body: {
		cancel(): Promise<void>;
		getReader(): {
			read(): Promise<{ done?: boolean; value?: Uint8Array }>;
			cancel(): Promise<void>;
		};
	} | null;
	arrayBuffer(): Promise<ArrayBuffer>;
}

export type ImageRequest<T extends ImageResponse = ImageResponse> = (url: string, init: {
	signal?: AbortSignal;
	headers?: Record<string, string>;
	cache?: 'no-store';
	redirect: 'follow';
}) => Promise<T>;

/** Read at most `limit` bytes even when a server ignores the Range request. */
export async function readResponsePrefix(response: ImageResponse, limit = IMAGE_HEADER_PROBE_BYTES): Promise<Uint8Array> {
	if (!response.body) {
		const bytes = new Uint8Array(await response.arrayBuffer());
		return bytes.subarray(0, limit);
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		while (length < limit) {
			const { done, value } = await reader.read();
			if (done) { break; }
			if (!value?.length) { continue; }
			const keep = value.subarray(0, Math.min(value.length, limit - length));
			chunks.push(keep);
			length += keep.length;
		}
	} finally {
		try { await reader.cancel(); } catch { /* the response may already be complete */ }
	}
	const prefix = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) { prefix.set(chunk, offset); offset += chunk.length; }
	return prefix;
}

export class ImageHeaderHttpError extends Error {
	constructor(readonly status: number, readonly statusText: string) {
		super(`header probe returned ${status} ${statusText}`);
		this.name = 'ImageHeaderHttpError';
	}
}

export async function sniffRemoteImageFormat(url: string, signal?: AbortSignal): Promise<DetectedImageFormat | null> {
	return (await probeRemoteImage(url, signal)).format;
}

interface ProbeOptions { keepFullResponse?: boolean; rangeBytes?: number }

export function probeRemoteImage(url: string, signal?: AbortSignal, options?: ProbeOptions) {
	return probeImageHeader(fetch, url, signal, options);
}

/** Check actual range behavior: Accept-Ranges alone is not reliable. */
export async function probeImageHeader<T extends ImageResponse>(request: ImageRequest<T>, url: string, signal?: AbortSignal, options?: ProbeOptions): Promise<{
	format: DetectedImageFormat | null;
	supportsRanges: boolean;
	fullResponse?: T;
	initialRange?: { bytes: Uint8Array; size: number };
}> {
	const length = options?.rangeBytes ?? IMAGE_HEADER_PROBE_BYTES;
	const response = await request(url, {
		signal,
		redirect: 'follow',
		cache: 'no-store',
		headers: { Range: `bytes=0-${length - 1}`, Accept: '*/*' },
	});
	if (!response.ok) {
		void response.body?.cancel().catch((): void => undefined);
		throw new ImageHeaderHttpError(response.status, response.statusText);
	}
	// Only callers about to download the whole file may take ownership of
	// a 200 body. Keep ordinary format probes bounded, even on large files.
	if (options?.keepFullResponse && response.status === 200 && !/^text\/html\b/i.test(response.headers.get('content-type') || '')) {
		return { format: null, supportsRanges: false, fullResponse: response };
	}
	if (options?.rangeBytes && response.status === 206) {
		// Read one extra byte to detect oversized bodies. A hidden or inconsistent
		// Content-Range is usable for sniffing only, never for decoding.
		const bytes = await readResponsePrefix(response, length + 1);
		const format = sniffImageFormat(bytes.subarray(0, IMAGE_HEADER_PROBE_BYTES), url);
		const match = /^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
		const size = Number(match?.[2]);
		if (match && Number.isSafeInteger(size) && size > 0 && bytes.length === Math.min(size, length)
			&& Number(match[1]) === bytes.length - 1) {
			return { format, supportsRanges: true, initialRange: { bytes, size } };
		}
		return { format, supportsRanges: true };
	}
	return { format: sniffImageFormat(await readResponsePrefix(response), url), supportsRanges: response.status === 206 };
}

const FORMAT_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
	...Object.fromEntries(CAMERA_RAW.map(extension => [extension, CAMERA_RAW])),
	tiff: ['tif', 'tiff', 'tf2', 'tf8', 'btf', 'geotiff', 'svs', 'qptiff', 'scn', 'stk', 'lsm'], png: ['png', 'apng'], jpg: ['jpg', 'jpeg', 'jpe', 'jfif', 'jif', 'jps', 'mpo', 'thm', 'jls'],
	exr: ['exr'], npy: ['npy'], npz: ['npz'], hdr: ['hdr', 'rgbe', 'xyze'], pfm: ['pfm', 'phm', 'pf4'],
	ppm: ['ppm', 'pnm'], pgm: ['pgm', 'pnm'], pbm: ['pbm', 'pnm'], pam: ['pam', 'pnm'], bmp: ['bmp', 'dib'], ico: ['ico', 'cur'],
	webp: ['webp'], avif: ['avif'], heic: ['heic', 'heif', 'hif'], jxl: ['jxl'], jxr: ['jxr', 'wdp', 'hdp'],
	nii: ['nii'], nrrd: ['nrrd'], mha: ['mha'], mrc: ['mrc', 'mrcs', 'ccp4'], safetensors: ['safetensors'], pt: ['pt', 'pth'], mat: ['mat'], nc4: ['nc', 'nc4', 'cdf', 'h5', 'hdf5'],
	jp2: ['jp2', 'jpf', 'jpx', 'j2k', 'j2c', 'jpc', 'jph', 'jhc'], fits: ['fits', 'fit', 'fts', 'fz', 'ftz', 'fits.gz', 'fit.gz', 'fts.gz'],
	dicom: ['dcm', 'dicom'], netcdf: ['nc', 'nc4', 'cdf', 'h5', 'hdf5'], czi: ['czi'], nd2: ['nd2'],
	rgb: ['rgb', 'rgba', 'sgi', 'bw'], lif: ['lif', 'lof', 'xlef', 'xlcf', 'xlif'], ora: ['ora'], kra: ['kra', 'krz'], psd: ['psd', 'pdd', 'psdt'], psb: ['psb'], xcf: ['xcf'],
};

export function filenameForDetectedFormat(name: string, format: DetectedImageFormat): string {
	const lower = name.toLowerCase();
	const matches = (FORMAT_EXTENSIONS[format.hint] || [format.extension])
		.some(extension => lower.endsWith(`.${extension}`));
	return matches ? name : `${name || 'image'}.${format.extension}`;
}
