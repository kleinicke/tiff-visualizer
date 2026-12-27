"use strict";
/**
 * Single source of truth for "what kind of file is this, and who decodes it".
 *
 * This used to be spread across a fifteen-branch `if/else` chain in
 * `imagePreview.ts`, a `switch` in `decode-worker.ts`, the `customEditors`
 * selectors in package.json, and several ad-hoc regexes. Adding a format meant
 * editing all of them with no compiler help if you missed one, and the answer
 * to "which decoder handles this file?" was not written down anywhere — it had
 * to be reconstructed by reading the chain in order, where earlier branches
 * silently shadow later ones.
 *
 * WHAT THIS IS NOT: `ImageFormatType` in `appStateManager.ts` (`tiff-float`,
 * `npy-uint`, ...) is deliberately absent here. Those are per-format RENDERING
 * SETTINGS keys chosen from the DECODED DATA — the same `.tif` is `tiff-float`
 * or `tiff-int-signed` depending on its sample format. Extension routing and
 * settings keys are different questions and folding them together would be
 * wrong.
 */

/** How a file's bytes get turned into pixels. */
export type DecoderKind =
	| 'tiff'
	| 'exr'
	| 'pfm'
	| 'netpbm'
	| 'png'
	| 'npy'
	| 'hdr'
	| 'tga'
	| 'sgi'
	| 'web-image'
	| 'heic'
	| 'camera-raw'
	| 'jxl'
	| 'jxr'
	| 'jp2'
	| 'fits'
	| 'dicom'
	| 'netcdf'
	| 'czi'
	| 'nd2'
	| 'lif'
	| 'sdt'
	| 'zarr'
	| 'layered';

export interface FormatEntry {
	/** Stable identifier, also the decode-worker `format` string where one exists. */
	readonly kind: DecoderKind;
	/** Lower-case extensions WITHOUT the leading dot. */
	readonly extensions: readonly string[];
	/** Human-readable name used in logs and diagnostics. */
	readonly label: string;
	/**
	 * Layered creative documents share one processor and pass this discriminator
	 * to it; `undefined` for every other kind.
	 */
	readonly layeredFormat?: 'ora' | 'kra' | 'psd' | 'psb' | 'xcf' | 'affinity';
	/** An `npy` entry read by a decoder of its own (see `isTensorFormat`), in ranges when it is large. */
	readonly volume?: true;
}

/**
 * Order matters only for documentation: lookup is by exact extension, so
 * entries cannot shadow one another the way the old `if/else` chain could.
 */
export const FORMATS: readonly FormatEntry[] = [
	{ kind: 'tiff', label: 'TIFF', extensions: ['tif', 'tiff', 'tf2', 'tf8', 'btf', 'geotiff', 'svs', 'qptiff', 'scn', 'stk', 'lsm'] },
	{ kind: 'exr', label: 'OpenEXR', extensions: ['exr'] },
	{ kind: 'pfm', label: 'PFM', extensions: ['pfm', 'phm', 'pf4'] },
	// Sintel depth is a single plane in native image order. Use the same
	// display, measurements and cache as grayscale PFM.
	{ kind: 'pfm', label: 'DPT', extensions: ['dpt'] },
	{ kind: 'netpbm', label: 'NetPBM', extensions: ['ppm', 'pgm', 'pbm', 'pnm', 'pam'] },
	{ kind: 'png', label: 'PNG/JPEG', extensions: ['png', 'apng', 'jpg', 'jpeg', 'jpe', 'jfif', 'jif', 'jps', 'mpo', 'thm', 'jls'] },
	{ kind: 'npy', label: 'NumPy', extensions: ['npy', 'npz'] },
	// Volumes behind a header of their own share NumPy's plane navigation.
	{ kind: 'npy', label: 'NIfTI', extensions: ['nii'], volume: true },
	{ kind: 'npy', label: 'NRRD', extensions: ['nrrd'], volume: true },
	{ kind: 'npy', label: 'MetaImage', extensions: ['mha'], volume: true },
	{ kind: 'npy', label: 'MRC', extensions: ['mrc', 'mrcs', 'ccp4'], volume: true },
	// Tensors of machine learning tools and MATLAB variables, listed like the members of an NPZ.
	{ kind: 'npy', label: 'safetensors', extensions: ['safetensors'], volume: true },
	{ kind: 'npy', label: 'PyTorch', extensions: ['pt', 'pth'], volume: true },
	{ kind: 'npy', label: 'MATLAB', extensions: ['mat'], volume: true },
	// Samples without a header: the user says how they are laid out (raw-files.ts).
	{ kind: 'npy', label: 'Raw data', extensions: ['raw'], volume: true },
	{ kind: 'hdr', label: 'Radiance HDR', extensions: ['hdr', 'rgbe', 'xyze'] },
	{ kind: 'sgi', label: 'SGI RGB', extensions: ['rgb', 'rgba', 'sgi', 'bw'] },
	{ kind: 'tga', label: 'TGA', extensions: ['tga', 'icb', 'vda'] },
	{ kind: 'web-image', label: 'Browser image', extensions: ['webp', 'avif', 'bmp', 'dib', 'ico', 'cur'] },
	// Decoded by the computer's own HEVC decoder; the viewer ships none.
	{ kind: 'heic', label: 'HEIC', extensions: ['heic', 'heif', 'hif'] },
	// The JPEG the camera stored; the sensor values load on request. Cameras' own
	// `.raw` files share their name with headerless samples and stay with those.
	{ kind: 'camera-raw', label: 'Camera raw', extensions: ['dng', 'cr2', 'cr3', 'nef', 'nrw', 'arw', 'srf', 'sr2', 'raf', 'rw2', 'rwl', 'orf', 'ori', 'pef', 'srw', '3fr', 'fff', 'iiq', 'mrw', 'erf', 'dcr', 'kdc', 'mef', 'mos'] },
	{ kind: 'jxl', label: 'JPEG XL', extensions: ['jxl'] },
	{ kind: 'jxr', label: 'JPEG XR', extensions: ['jxr', 'wdp', 'hdp'] },
	// Both spellings: the boxed JP2/JPX container and the bare codestream.
	// `.jp2` is how every Sentinel-2 band ships inside a .SAFE product.
	{ kind: 'jp2', label: 'JPEG 2000', extensions: ['jp2', 'jpf', 'jpx', 'j2k', 'j2c', 'jpc', 'jph', 'jhc'] },
	{ kind: 'fits', label: 'FITS', extensions: ['fits', 'fit', 'fts', 'fz', 'ftz'] },
	{ kind: 'dicom', label: 'DICOM', extensions: ['dcm', 'dicom'] },
	{ kind: 'netcdf', label: 'NetCDF', extensions: ['nc', 'nc4', 'cdf'] },
	// The container NetCDF-4 is built on, without its conventions.
	{ kind: 'netcdf', label: 'HDF5', extensions: ['h5', 'hdf5'] },
	{ kind: 'czi', label: 'Zeiss CZI', extensions: ['czi'] },
	{ kind: 'nd2', label: 'Nikon ND2', extensions: ['nd2'] },
	{ kind: 'lif', label: 'Leica LIF', extensions: ['lif', 'lof', 'xlef', 'xlcf', 'xlif'] },
	{ kind: 'sdt', label: 'Becker & Hickl SDT', extensions: ['sdt'] },
	// A folder, which opens through its own command (zarr-source.ts).
	{ kind: 'zarr', label: 'Zarr', extensions: ['zarr'] },
	{ kind: 'layered', label: 'OpenRaster', extensions: ['ora'], layeredFormat: 'ora' },
	{ kind: 'layered', label: 'Krita', extensions: ['kra', 'krz'], layeredFormat: 'kra' },
	{ kind: 'layered', label: 'Photoshop', extensions: ['psd', 'pdd', 'psdt'], layeredFormat: 'psd' },
	{ kind: 'layered', label: 'Photoshop Large', extensions: ['psb'], layeredFormat: 'psb' },
	{ kind: 'layered', label: 'GIMP XCF', extensions: ['xcf'], layeredFormat: 'xcf' },
	{ kind: 'layered', label: 'Affinity', extensions: ['afphoto', 'afdesign', 'afpub', 'af'], layeredFormat: 'affinity' },
];

const BY_EXTENSION: ReadonlyMap<string, FormatEntry> = (() => {
	const map = new Map<string, FormatEntry>();
	for (const entry of FORMATS) {
		for (const extension of entry.extensions) {
			if (map.has(extension)) {
				// Two entries claiming one extension is a registry bug, not a
				// runtime condition — surface it rather than picking silently.
				throw new Error(`format-registry: '.${extension}' is claimed by both `
					+ `'${map.get(extension)!.label}' and '${entry.label}'`);
			}
			map.set(extension, entry);
		}
	}
	return map;
})();

/** Gzip-compressed files that open like the format inside, by its extension. */
const GZIPPED = ['nii', 'fits', 'fit', 'fts'];
/** The same for the formats whose decoders read only the file inside (`gzip-source.ts`). */
const GZIP_WRAPPED = ['tif', 'tiff', 'exr', 'pfm', 'ppm', 'pgm', 'pbm', 'pam', 'npy', 'nc', 'dcm', 'mrc', 'xcf'];

/** Two-part suffixes the viewer opens besides `allExtensions()`, such as `nii.gz`. */
export const COMPOUND_EXTENSIONS: readonly string[] = [...GZIPPED, ...GZIP_WRAPPED].map(extension => `${extension}.gz`);

/** The format a `name.<extension>.gz` file holds, if it is one that opens compressed. */
function gzippedFormat(path: string): FormatEntry | undefined {
	const inner = gzippedExtension(path);
	return GZIPPED.includes(inner) || GZIP_WRAPPED.includes(inner) ? BY_EXTENSION.get(inner) : undefined;
}

function gzippedExtension(path: string): string {
	return /\.([a-z]+)\.gz$/i.exec(path)?.[1].toLowerCase() ?? '';
}

/** Whether the viewer has to unpack this file before a decoder reads it. */
export function opensUnwrapped(path: string): boolean {
	return GZIP_WRAPPED.includes(gzippedExtension(path.split(/[?#]/, 1)[0]));
}

/** `path` without the `.gz` of a file the viewer unpacks. */
export function unwrappedPath(path: string): string {
	return opensUnwrapped(path) ? path.replace(/\.gz(?=$|[?#])/i, '') : path;
}

/** Every extension the viewer claims, sorted — used to check package.json. */
export function allExtensions(): string[] {
	return [...BY_EXTENSION.keys()].sort();
}

/** True for a file name some decoder claims. Extensionless names are not: they could be anything. */
export function isImageFileName(name: string): boolean {
	return !!gzippedFormat(name) || BY_EXTENSION.has(extensionOf(name));
}

/** Formats known by two to four small numbers, which also begin ordinary raw samples. */
const WEAK_SIGNATURES: ReadonlySet<string> = new Set(['bmp', 'ico', 'jxl', 'rgb']);

/** Whether a file found in a folder is taken along. Raw data is not: it has to be described first, and cameras put `.raw` beside their pictures. */
export function isFolderImage(name: string): boolean {
	return isImageFileName(name) && BY_EXTENSION.get(extensionOf(name))?.label !== 'Raw data';
}

/** Extension of `path` without the dot, lower-cased; '' when there is none. */
export function extensionOf(path: string): string {
	// URI queries carry Git revisions (or URL tokens), never file extensions.
	// Leave plain filenames alone: '?' and '#' can be literal filename characters.
	if (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) {
		try { path = new URL(path).pathname; } catch { /* Treat malformed URIs as paths. */ }
	}
	const name = path.split('/').pop() || '';
	const dot = name.lastIndexOf('.');
	return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * Resolves the decoder for a resource.
 *
 * `formatHint` wins when present: the extension host uses it to open a file
 * whose name does not describe its contents (a DICOM instance exported without
 * an extension, or a page of an already-identified TIFF).
 *
 * An extensionless file is treated as DICOM, matching the long-standing
 * behaviour that lets extensionless DICOM studies open. That heuristic used to
 * live as the trailing condition of a long `else if` chain, where it was easy
 * to read as a general catch-all; it is deliberate and narrow.
 */
export function resolveFormat(path: string, formatHint?: string): FormatEntry | null {
	if (formatHint) {
		const normalizedHint = formatHint.replace(/^\./, '').toLowerCase();
		// Header sniffing uses a concrete canonical extension as its hint. That is
		// important for the layered formats, which share one decoder kind but need
		// distinct document parsers. Existing dataset messages continue to pass a
		// kind (`tiff` or `dicom`) and remain valid.
		const hinted = BY_EXTENSION.get(normalizedHint)
			|| FORMATS.find(entry => entry.kind === normalizedHint);
		if (hinted && !(WEAK_SIGNATURES.has(normalizedHint) && extensionOf(path) === 'raw')) { return hinted; }
	}
	const pathname = path.split(/[?#]/, 1)[0].toLowerCase();
	const gzipped = gzippedFormat(pathname);
	if (gzipped) { return gzipped; }
	const extension = extensionOf(path);
	if (!extension) {
		return FORMATS.find(entry => entry.kind === 'dicom') || null;
	}
	return BY_EXTENSION.get(extension) || null;
}

/** The volume format of `path` (or of its recognised content), or '' for any other file. */
export function volumeFormatOf(path: string, formatHint?: string): string {
	const entry = resolveFormat(path, formatHint);
	return entry?.volume ? entry.label : '';
}

/** Whether `path` is a volume whose slices can be read without unpacking the file first, as far as its name tells. */
export function isRawVolume(path: string, formatHint?: string): boolean {
	return !!volumeFormatOf(path, formatHint) && (!!formatHint || !/\.gz(?:[?#]|$)/i.test(path));
}

/** Whether `label`, a loaded image's format, is one of the volume formats. */
export function isVolumeFormat(label: string | null | undefined): boolean {
	return FORMATS.some(entry => entry.volume && entry.label === label);
}

/** Whether `label` is a format whose tensors the NumPy decoder lists as arrays. */
export function isTensorFormat(label: string | null | undefined): boolean {
	return label === 'safetensors' || label === 'PyTorch' || label === 'MATLAB';
}

/** Formats whose decoded data can be opened as a point cloud, by settings key. */
export const POINT_CLOUD_FORMATS: readonly string[] = [
	'tiff-float', 'tiff-float-gray', 'tiff-int', 'tiff-int-saved-range', 'tiff-int-signed', 'tiff-int-wide', 'tiff-uint16',
	'pfm', 'pfm-gray', 'npy', 'npy-float', 'npy-uint', 'png',
];

/**
 * What to tell the user when a file reached the browser's own image decoder
 * and that refused it too. A name no decoder claims is the usual reason, and
 * saying so is more useful than "an error occurred".
 */
export function undecodableImageMessage(path: string, formatHint?: string): string {
	if (resolveFormat(path, formatHint)) {
		return 'This file could not be decoded as an image. It may be damaged or empty.';
	}
	const extension = extensionOf(path);
	return extension
		? `".${extension}" files are not an image format this viewer can open, and the file's contents were not recognised as one either.`
		: 'This file was not recognised as an image format this viewer can open.';
}

/** True for the TIFF family, including the BigTIFF spellings. */
export function isTiffPath(path: string): boolean {
	return resolveFormat(path)?.kind === 'tiff';
}

/** The layered-document discriminator for `path`, or null if it is not one. */
export function layeredFormatOf(path: string): FormatEntry['layeredFormat'] | null {
	const entry = resolveFormat(path);
	return entry?.kind === 'layered' ? entry.layeredFormat! : null;
}

/**
 * The lazily imported webview modules a decoder kind's processor family needs.
 * The viewer imports exactly these in `ensureProcessorFamily`; the host lists
 * their chunks as modulepreload links so a fresh webview fetches them at once.
 * A wrong entry only costs a wasted local fetch, never a wrong decode.
 */
export function processorModulesFor(kind: DecoderKind): readonly string[] {
	switch (kind) {
		case 'tiff': return ['tiff-processor', 'tiff-wasm-wrapper', 'strip-parallel-decode'];
		case 'exr': return ['exr-processor', 'strip-parallel-decode'];
		case 'npy': return ['npy-processor'];
		case 'pfm': return ['pfm-processor'];
		case 'netpbm': return ['ppm-processor'];
		case 'hdr': return ['hdr-processor'];
		case 'zarr': return ['zarr-processor'];
		case 'sgi': case 'fits': case 'dicom': case 'netcdf': case 'czi': case 'nd2':
		case 'lif': case 'sdt': case 'jxr': case 'jp2': case 'jxl':
			return ['scientific-array-processor', 'czi-processor', 'main-thread-decode'];
		default: return [];
	}
}
