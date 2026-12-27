"use strict";
/**
 * Shared Rust/WASM decode entry points for PFM, NetPBM (PBM/PGM/PPM), NPY/NPZ,
 * FITS, classic NetCDF, DICOM, CZI, EXR and more.
 *
 * The Rust crate in `wasm/tiff-decoder` is the complete, authoritative decoder
 * for every variant. Common binary NetPBM, native float32 NPY, and native-endian
 * PFM files may use a conservative TypedArray hot path first; unsupported inputs
 * are returned untouched to this Rust path. There is exactly one copy of the Rust result
 * assembly — this file. Both Rust callers use it:
 *
 *   - `media/decode-worker.ts`, the normal off-thread path;
 *   - the format processors' main-thread path, taken when the decode worker is
 *     unavailable or lacks a module (see
 *     `DecodeWorkerClient.decodeWithFallback`).
 *
 * The two callers differ ONLY in how the wasm module gets initialized, so the
 * functions here take the already-initialized decode function as an argument
 * rather than importing it. The worker initializes via its own
 * `tiffWasmInitPromise`; the main thread reuses the cached module from
 * `tiff-wasm-wrapper.ts`'s `initWasm()`. Neither creates a second instance.
 *
 * All seven Rust decoders now return the same unified `DecodedArray` struct
 * (see `crates/image-decoders/src/lib.rs`), so there is exactly one assembly
 * function — `assembleDecoded` — instead of one per format. `sample_kind`
 * tells it which of the three `take_data_as_*` getters actually holds data.
 *
 * IMPORTANT: the wasm results' `take_data_as_f32()` / `take_data_as_u8()` /
 * `take_data_as_u16()` are DESTRUCTIVE — a second call returns an EMPTY
 * vector. `assembleDecoded` calls exactly one of them, exactly once. Two real
 * bugs in this project have come from calling them twice; do not "helpfully"
 * re-read the data anywhere downstream.
 */

export type DecodeTiming = { name: string, durationMs: number };

import type { CziTile } from './czi-tiles.js';
import { exifOrientation, orientSamples } from './exif-orientation.js';
import { missingRows } from './incomplete-image.js';
import { requireSampleCount } from './sample-count.js';
import { findJpegExifBlob } from './tiff-tag-utils.js';
import { takePaletteIndices, takeTiffExactSamples } from './tiff-format-utils.js';

/** Where the decode ran, used only for the human-readable `decodedWith` tag. */
export type DecodeContext = 'worker' | 'main';

function tag(format: string, context: DecodeContext): string {
	return `rust-${format}-wasm (${context === 'worker' ? 'worker' : 'main thread'})`;
}

/** Both precise PNG paths keep the source sample range, including packed gray. */
export function decodePngSamples(
	buffer: ArrayBuffer, decode: (bytes: Uint8Array) => any, packed: boolean, context: DecodeContext,
) {
	const started = performance.now();
	const result = decode(new Uint8Array(buffer));
	try {
		const decodedData = packed ? result.take_data() : result.take_data_as_u16();
		return {
			width: result.width, height: result.height, depth: result.bit_depth, ctype: result.color_type,
			decodedData,
			incomplete: missingRows(result.rows_present, result.height),
			decodedWith: tag('png', context),
			decodeTimings: [{ name: packed ? 'decode-png-low-rust' : 'decode-png16-rust', durationMs: performance.now() - started }],
		};
	} finally { result.free(); }
}

type PngDecodeInto<T> = (bytes: Uint8Array, allocate: (width: number, height: number, channels: number, colorType: number) => T) => number | undefined;

/**
 * `decodePngSamples` with the samples written by Rust into an array allocated
 * here a band of rows at a time: the image is never held in the WebAssembly
 * heap, which cannot shrink, nor copied out of it. Returns null, having
 * decoded nothing, for a PNG Rust streams only whole (tRNS, interlaced,
 * indexed): pass that to `decodePngSamples`.
 */
function decodePngInto<T extends Uint8Array | Uint16Array>(
	buffer: ArrayBuffer, decodeInto: PngDecodeInto<T>, Samples: new (length: number) => T, depth: 8 | 16, context: DecodeContext,
) {
	const started = performance.now();
	let shape: { width: number, height: number, ctype: number, decodedData: T } | undefined;
	const rowsPresent = decodeInto(new Uint8Array(buffer), (width, height, channels, ctype) => {
		shape = { width, height, ctype, decodedData: new Samples(width * height * channels) };
		return shape.decodedData;
	});
	if (!rowsPresent || !shape) return null;
	return {
		width: shape.width, height: shape.height, depth, ctype: shape.ctype,
		decodedData: shape.decodedData,
		incomplete: missingRows(rowsPresent, shape.height),
		decodedWith: tag('png', context),
		decodeTimings: [{ name: `decode-png${depth}-rust`, durationMs: performance.now() - started }],
	};
}

export function decodePng16Into(buffer: ArrayBuffer, decodeInto: PngDecodeInto<Uint16Array>, context: DecodeContext) {
	return decodePngInto(buffer, decodeInto, Uint16Array, 16, context);
}

/** As {@link decodePng16Into}, for 8-bit samples. */
export function decodePng8Into(buffer: ArrayBuffer, decodeInto: PngDecodeInto<Uint8Array>, context: DecodeContext) {
	return decodePngInto(buffer, decodeInto, Uint8Array, 8, context);
}

function timing(format: string, startedAt: number): DecodeTiming[] {
	// The name matters: `DecodeWorkerClient` recognizes `decode-${format}-rust`
	// when attributing worker time.
	return [{ name: `decode-${format}-rust`, durationMs: performance.now() - startedAt }];
}

/**
 * Reads the raster out of a `DecodedArray` result via whichever
 * `take_data_as_*` getter `sample_kind` says actually holds data
 * (0 = f32, 1 = u8, 2 = u16, 3 = native-endian u16 bytes). Called exactly
 * once per result.
 */
function takeDecodedData(result: any, reusableBuffer?: ArrayBuffer): Float32Array | Uint8Array | Uint16Array {
	const length = Number(result.data_len || 0);
	// The raster keeps the whole buffer it views alive, so writing a small
	// result into a much larger source (an f64 or ASCII file decoded to f32/u8)
	// would retain the source for as long as the image is open. Reuse only
	// when the result fills most of it; otherwise take a right-sized copy.
	const resultBytes = length * (result.sample_kind === 1 ? 1 : result.sample_kind === 0 ? 4 : 2);
	if (reusableBuffer && reusableBuffer.byteLength - resultBytes > Math.max(resultBytes / 8, 1 << 20)) {
		reusableBuffer = undefined;
	}
	if (reusableBuffer && Number.isSafeInteger(length) && length >= 0) {
		const sourceOffset = Number(result.source_data_offset || 0);
		if (result.can_reuse_source === true && result.sample_kind === 0 &&
			Number.isSafeInteger(sourceOffset) && sourceOffset >= 0 && sourceOffset % 4 === 0 &&
			sourceOffset + length * 4 <= reusableBuffer.byteLength && typeof result.discard_data === 'function') {
			const target = new Float32Array(reusableBuffer, sourceOffset, length);
			result.discard_data();
			return target;
		}
			switch (result.sample_kind) {
			case 1:
				if (reusableBuffer.byteLength >= length && typeof result.copy_data_as_u8_into === 'function') {
					const target = new Uint8Array(reusableBuffer, 0, length);
					result.copy_data_as_u8_into(target);
					return target;
				}
				break;
			case 2:
				if (reusableBuffer.byteLength >= length * 2 && typeof result.copy_data_as_u16_into === 'function') {
					const target = new Uint16Array(reusableBuffer, 0, length);
					result.copy_data_as_u16_into(target);
					return target;
				}
				break;
			case 3:
				if (reusableBuffer.byteLength >= length * 2 && typeof result.copy_data_as_u8_into === 'function') {
					const bytes = new Uint8Array(reusableBuffer, 0, length * 2);
					result.copy_data_as_u8_into(bytes);
					return new Uint16Array(reusableBuffer, 0, length);
				}
				break;
			default:
				if (reusableBuffer.byteLength >= length * 4 && typeof result.copy_data_as_f32_into === 'function') {
					const target = new Float32Array(reusableBuffer, 0, length);
					result.copy_data_as_f32_into(target);
					return target;
				}
		}
	}
	switch (result.sample_kind) {
		case 1: return result.take_data_as_u8();
		case 2: return result.take_data_as_u16();
		case 3: {
			const bytes = result.take_data_as_u8() as Uint8Array;
			return new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
		}
		default: return result.take_data_as_f32();
	}
}

type ScientificSamples = Float32Array | Uint8Array | Uint16Array;

/**
 * Formats whose consumers take unsigned 8- and 16-bit samples as such. CZI is
 * not one: its regions are stitched and shown as f32 tiles.
 */
const NARROWED_FORMATS: ReadonlySet<string> = new Set(['fits', 'netcdf', 'dicom', 'nd2', 'lif', 'sdt', 'jxr', 'jp2', 'sgi']);

/**
 * Rebuilds the shared decoded-image shape from a `DecodedArray` result. All
 * six Rust decoders (PFM, NetPBM, NPY/NPZ, FITS, NetCDF, DICOM) funnel
 * through here — the struct is the same shape regardless of format, so this
 * is the ONE place that reads it.
 *
 * `T` narrows `data`'s type per caller: formats that always decode to
 * `Float32Array` pass `T = Float32Array` to keep `data` concretely typed for
 * consumers instead of the full `Float32Array | Uint8Array | Uint16Array`
 * union `takeDecodedData` can return in general. The dataset formats decode
 * to f32 too, but hand 8- and 16-bit unsigned samples over in their own type
 * (`ScientificSamples`, see `narrow_integers` in the Rust `DecodedArray`). `N` narrows
 * `sourceNumericType` similarly: only NPY can produce `'float16'` (a half
 * numpy dtype has no other honest representation in this union), so its
 * caller widens `N` to include it while FITS/NetCDF/DICOM/PFM/NetPBM keep the
 * narrower 8-value union `ScientificDecodedImage` expects.
 */
function assembleDecoded<
	T extends Float32Array | Uint8Array | Uint16Array,
	N extends string = 'uint8' | 'int8' | 'uint16' | 'int16' | 'uint32' | 'int32' | 'float32' | 'float64',
>(
	result: any, format: string, context: DecodeContext, startedAt: number, statsReady = true,
	reusableBuffer?: ArrayBuffer,
) {
	if (NARROWED_FORMATS.has(format)) { result.narrow_integers?.(); }
	const data = takeDecodedData(result, reusableBuffer) as T;
	requireSampleCount(format, data.length, result.width, result.height, result.channels);
	const metadata = JSON.parse(result.metadata_json);
	// Full-precision samples for readouts, present only when the float32
	// carrier rounds some value (float64, 64-bit and large 32-bit integers).
	const exactData: Float64Array | undefined = result.has_exact === true ? result.take_exact_f64() : undefined;
	return {
		width: result.width as number,
		height: result.height as number,
		channels: result.channels as number,
		data,
		...(exactData ? { exactData } : {}),
		metadata,
		numericDomain: {
			bitsPerSample: result.bits_per_sample as number,
			sampleFormat: result.sample_format as 1 | 2 | 3,
			typeMin: result.type_min as number,
			typeMax: result.type_max as number,
			sourceNumericType: result.source_numeric_type as N,
		},
		// Array/scientific decoders compute this eagerly. PFM/NetPBM's display
		// entry points skip it because their initial gamma mode does not consume
		// stats; those processors calculate it lazily if the mode changes. A
		// range that leaves out a cut file's missing rows only the decoder knows.
		stats: statsReady || metadata.incomplete ? { min: result.data_min as number, max: result.data_max as number } : undefined,
		nonFiniteCount: result.non_finite_count as number,
		validCount: result.valid_count as number,
		formatLabel: result.format_label as string,
		decodedWith: tag(format, context),
		decodeTimings: timing(format, startedAt),
	};
}

/**
 * `assembleDecoded` for a format whose source the worker may keep for the
 * next plane (`sourceCacheKey`). With other planes or variables to step to, the source must
 * stay as it is, so the raster gets its own buffer. With none there is no next
 * request: the raster may take the source buffer over, and `sourceRetained`
 * tells the worker and the page that the file is no longer held.
 */
function assembleCached<T extends Float32Array | Uint8Array | Uint16Array>(
	result: any, format: string, context: DecodeContext, startedAt: number,
	buffer: ArrayBuffer, options: Record<string, any> | undefined,
) {
	const cached = !!options?.sourceCacheKey;
	const metadata = cached ? JSON.parse(result.metadata_json) : null;
	// `imageSize`: a picture too large to decode whole, read region by region.
	const steps = metadata?.selectors?.length > 0 || metadata?.variables?.length > 1 || !!metadata?.imageSize;
	const decoded = assembleDecoded<T>(result, format, context, startedAt, true, steps ? undefined : buffer);
	return cached && !steps ? { ...decoded, sourceRetained: false } : decoded;
}

/**
 * PFM. `topDown` is always true in practice — row 0 must end up topmost for
 * the canvas — but it stays an explicit argument because the Rust decoder
 * supports both and the conformance suite exercises both.
 */
export function decodePfmWithWasm(
	decodePfmFast: (bytes: Uint8Array, topDown: boolean) => any,
	buffer: ArrayBuffer,
	context: DecodeContext,
	topDown = true,
) {
	const startedAt = performance.now();
	const result = decodePfmFast(new Uint8Array(buffer), topDown);
	return assembleDecoded<Float32Array>(result, 'pfm', context, startedAt, false, buffer);
}

/** NetPBM. The carrier is u16 only when the header's maxval exceeds 255. */
export function decodePpmWithWasm(
	decodePpmFast: (bytes: Uint8Array, band?: number) => any,
	buffer: ArrayBuffer,
	context: DecodeContext,
	options: { band?: number } = {},
) {
	const startedAt = performance.now();
	const result = decodePpmFast(new Uint8Array(buffer), options.band);
	return assembleDecoded<Uint8Array | Uint16Array>(result, 'ppm', context, startedAt, false, buffer);
}

/**
 * NPY/NPZ. The Rust entry point dispatches internally between a plain `.npy`
 * and a `.npz` archive on the ZIP local-file-header signature, so there is no
 * separate NPZ function here.
 */
export function decodeNpyWithWasm(
	decodeNpyFast: (bytes: Uint8Array) => any,
	buffer: ArrayBuffer,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeNpyFast(new Uint8Array(buffer));
	return assembleDecoded<Float32Array, 'uint8' | 'int8' | 'uint16' | 'int16' | 'uint32' | 'int32' | 'float16' | 'float32' | 'float64'>(
		result, 'npy', context, startedAt, true, buffer);
}

/**
 * Standalone JPEG XR. Unlike the other array decoders this one can produce
 * 8-, 16- or 32-bit samples depending on the file's pixel format, but they all
 * arrive as f32 like FITS and friends, so the shared assembly applies.
 */
/**
 * Standalone JPEG XL. Unlike every other decoder here, `decodeJxlPlane` comes
 * from a DIFFERENT WebAssembly module (`wasm/jxl-decoder`, fetched on demand),
 * but returns a result of the same shape. `options.indices` selects a frame of
 * an animation or a channel beyond the colours. `displayProfile` is the ICC
 * profile the samples are shown with, when they are not sRGB.
 */
export function decodeJxlWithWasm(
	decodeJxlPlane: (bytes: Uint8Array, optionsJson: string) => any,
	buffer: ArrayBuffer,
	context: DecodeContext,
	options: Record<string, any> = {},
) {
	const startedAt = performance.now();
	const result = decodeJxlPlane(new Uint8Array(buffer), JSON.stringify({ indices: options.indices }));
	const displayProfile = result.take_display_profile() as Uint8Array;
	const decoded = assembleCached<ScientificSamples>(result, 'jxl', context, startedAt, buffer, options);
	return displayProfile.length ? { ...decoded, displayProfile } : decoded;
}

/** Lossless JPEG, JPEG-LS and 12-bit JPEG, as 8- or 16-bit samples. */
export function decodeCodedJpegWithWasm(
	decodeJpegLosslessFast: (bytes: Uint8Array) => any,
	buffer: ArrayBuffer,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeJpegLosslessFast(new Uint8Array(buffer));
	return assembleDecoded<Uint8Array | Uint16Array>(result, 'jpeg-lossless', context, startedAt, false);
}

/**
 * The samples a browser-drawn JPEG stores, before any colour profile, turned
 * upright as the browser shows them. `channels` is 1 or 3.
 */
export function decodeJpegSamplesWithWasm(
	decodeJpegSamples: (bytes: Uint8Array, channels: number) => any,
	buffer: ArrayBuffer,
	channels: number,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const bytes = new Uint8Array(buffer);
	const result = decodeJpegSamples(bytes, channels);
	try {
		const samples: Uint8Array = result.take_data_as_u8();
		return {
			...orientSamples(samples, result.width, result.height, channels, exifOrientation(findJpegExifBlob(bytes))),
			decodedWith: tag('jpeg', context),
			decodeTimings: [{ name: 'decode-jpeg-rust', durationMs: performance.now() - startedAt }],
		};
	} finally { result.free(); }
}

export function decodeJpegxrWithWasm(
	decodeJpegxrFast: (bytes: Uint8Array) => any,
	buffer: ArrayBuffer,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeJpegxrFast(new Uint8Array(buffer));
	return assembleDecoded<ScientificSamples>(result, 'jxr', context, startedAt);
}

/**
 * The components to show of a JPEG 2000 with more than four of them: the
 * position of the decoder's `Component` selector, or its own choice.
 */
export function jpeg2000View(options: Record<string, any> | undefined): number | undefined {
	const position = options?.indices?.Component;
	return Number.isInteger(position) ? position : undefined;
}

export function decodeJpeg2000WithWasm(
	decodeJpeg2000Fast: (bytes: Uint8Array, view?: number) => any,
	buffer: ArrayBuffer,
	context: DecodeContext,
	options?: Record<string, any>,
) {
	const startedAt = performance.now();
	const result = decodeJpeg2000Fast(new Uint8Array(buffer), jpeg2000View(options));
	return assembleDecoded<ScientificSamples>(result, 'jp2', context, startedAt);
}

/** A rectangle of a JPEG 2000 the codec module keeps; `options.jp2Scene` says which. */
export function decodeJpeg2000RegionWithWasm(
	source: { region(reduction: number, x: number, y: number, width: number, height: number, view?: number): any },
	options: Record<string, any>,
) {
	const startedAt = performance.now();
	const { reduction, region: [x, y, width, height] } = options.jp2Scene;
	const result = source.region(reduction, x, y, width, height, jpeg2000View(options));
	return assembleDecoded<ScientificSamples>(result, 'jp2', 'worker', startedAt);
}

/**
 * JPEG 2000 finished from the code-block shares pool workers entropy-decoded
 * (`decodeJpeg2000BlocksParallel`); the samples equal `decodeJpeg2000WithWasm`'s.
 */
export function decodeJpeg2000FromPartsWithWasm(
	decodeFromParts: (bytes: Uint8Array, coefficients: Float32Array, lengths: Uint32Array, view?: number, reduction?: number) => any,
	buffer: ArrayBuffer,
	coefficients: Float32Array,
	lengths: Uint32Array,
	context: DecodeContext,
	startedAt: number,
	view?: number,
	reduction?: number,
) {
	const result = decodeFromParts(new Uint8Array(buffer), coefficients, lengths, view, reduction);
	return assembleDecoded<ScientificSamples>(result, 'jp2', context, startedAt);
}

/**
 * FITS: the first image HDU, at the cube plane `options.indices` selects
 * (`{"Axis 3": k}`) when the module has `decode_fits_plane`.
 */
export function decodeFitsWithWasm(
	decodeFitsPlane: (bytes: Uint8Array, optionsJson: string) => any,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeFitsPlane(new Uint8Array(buffer), JSON.stringify(options || {}));
	return assembleCached<ScientificSamples>(result, 'fits', context, startedAt, buffer, options);
}

export function decodeNetcdfWithWasm(
	decodeNetcdfFast: (bytes: Uint8Array, optionsJson: string) => any,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeNetcdfFast(new Uint8Array(buffer), JSON.stringify(options || {}));
	return assembleCached<ScientificSamples>(result, 'netcdf', context, startedAt, buffer, options);
}

/**
 * DICOM decoding, native and compressed alike. `decode_dicom_fast` decodes
 * JPEG Baseline and RLE Lossless Pixel Data natively (via
 * the same zune-jpeg the TIFF path uses, plus a PackBits reader for RLE); JPEG
 * 2000, JPEG-LS, lossless JPEG and Deflated Explicit VR decode too. Any other
 * compressed transfer syntax is rejected with a descriptive error.
 */
export function decodeDicomWithWasm(
	decodeDicomFast: (bytes: Uint8Array, frameIndex: number) => any,
	buffer: ArrayBuffer,
	frameIndex: number,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeDicomFast(new Uint8Array(buffer), frameIndex >>> 0);
	return assembleDecoded<ScientificSamples>(result, 'dicom', context, startedAt);
}

/** Finishes a JPEG 2000 frame whose code blocks other workers decoded. */
export function decodeDicomFromPartsWithWasm(
	decodeFromParts: (header: Uint8Array, codestream: Uint8Array, frameIndex: number, coefficients: Float32Array, lengths: Uint32Array) => any,
	frame: { header: Uint8Array; frameIndex: number },
	codestream: ArrayBuffer,
	coefficients: Float32Array,
	lengths: Uint32Array,
	context: DecodeContext,
	startedAt: number,
) {
	const result = decodeFromParts(frame.header, new Uint8Array(codestream), frame.frameIndex, coefficients, lengths);
	return assembleDecoded<ScientificSamples>(result, 'dicom', context, startedAt);
}

/**
 * Zeiss CZI. `decode_czi_fast` walks the subblock directory (falling back to
 * a full segment scan) and assembles the plane matching `options.indices`
 * (per-axis Z/C/T/... coordinates); unspecified axes default to their first
 * coordinate. Compressed subblocks are rejected with a descriptive error.
 */
export function decodeCziWithWasm(
	decodeCziFast: (bytes: Uint8Array, optionsJson: string) => any,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeCziFast(new Uint8Array(buffer), JSON.stringify(options || {}));
	return assembleDecoded<Float32Array>(result, 'czi', context, startedAt);
}

/**
 * A decoder run on part of a file (Rust `SparseFile`): `buffer` holds the
 * pieces read so far back to back, `options.rangedOffsets`/`rangedLengths`
 * where each came from, `options.fileSize` the whole file's size. A decoder
 * that needs more throws `[need-range:OFFSET:LENGTH]` (see ranged-source.ts).
 */
export function decodeRangedWithWasm(
	decodeRanged: (blob: Uint8Array, offsets: Float64Array, lengths: Uint32Array, fileSize: number, optionsJson: string) => any,
	format: string,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const { rangedOffsets, rangedLengths, fileSize, ...rest } = options || {};
	const result = decodeRanged(new Uint8Array(buffer), new Float64Array(rangedOffsets || []), new Uint32Array(rangedLengths || []),
		Number(fileSize) || 0, JSON.stringify(rest));
	return assembleDecoded<Float32Array | Uint8Array | Uint16Array>(result, format, context, startedAt);
}

/** A file's list of contents, a text, rows, a column or an embedded file (`formats/contents.rs`), from the parts of it that were read. */
export function readContentsWithWasm(
	readContents: (blob: Uint8Array, offsets: Float64Array, lengths: Uint32Array, fileSize: number, requestJson: string) => any,
	buffer: ArrayBuffer,
	options: Record<string, any>,
) {
	const { rangedOffsets, rangedLengths, fileSize, ...request } = options;
	const answer = readContents(new Uint8Array(buffer), new Float64Array(rangedOffsets), new Uint32Array(rangedLengths), Number(fileSize), JSON.stringify(request));
	try {
		const json: string = answer.json;
		return { contents: json ? JSON.parse(json) : null, numbers: answer.take_numbers() as Float64Array, bytes: answer.take_bytes() as Uint8Array };
	} finally { answer.free(); }
}

/**
 * One region of a CZI plane from only the subblocks it needs (ranged access,
 * see `media/modules/czi-source.ts`). `blob` holds the planned byte ranges in
 * plan order, `offsets` where each starts. The plane's metadata comes from
 * the layout step, so the result's own metadata is empty.
 */
export function decodeCziRegionWithWasm(
	decodeCziRegion: (directory: Uint8Array, optionsJson: string, blob: Uint8Array, offsets: Uint32Array) => any,
	directory: Uint8Array,
	options: Record<string, any>,
	blob: ArrayBuffer,
	offsets: Uint32Array,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeCziRegion(directory, JSON.stringify(options || {}), new Uint8Array(blob), offsets);
	return assembleDecoded<Float32Array>(result, 'czi', context, startedAt);
}

/** A rectangle of a Zarr folder's plane from the parts of files read for it (`zarr-source.ts`). */
export function decodeZarrRegionWithWasm(
	dataset: { region: (optionsJson: string, partsJson: string, blob: Uint8Array) => any },
	options: Record<string, any>, blob: ArrayBuffer, context: DecodeContext,
) {
	const startedAt = performance.now();
	return assembleDecoded<ScientificSamples>(dataset.region(options.request, options.parts, new Uint8Array(blob)), 'zarr', context, startedAt);
}

/** One subblock of a CZI scene (czi-tiles.ts), by itself. */
export function decodeCziTileWithWasm(
	decodeCziTile: (optionsJson: string, blob: Uint8Array) => any,
	optionsJson: string,
	blob: ArrayBuffer,
): CziTile {
	const tile = decodeCziTile(optionsJson, new Uint8Array(blob));
	try {
		const bytes: Uint8Array = tile.take_bytes();
		const samples = tile.bytes_per_sample === 1 ? bytes
			: tile.bytes_per_sample === 2 ? new Uint16Array(bytes.buffer) : new Float32Array(bytes.buffer);
		requireSampleCount('czi', samples.length, tile.width, tile.height, tile.channels);
		return {
			x: tile.x, y: tile.y, width: tile.width, height: tile.height, channels: tile.channels,
			samples, min: tile.min, max: tile.max, complete: tile.complete,
		};
	} finally { tile.free(); }
}

/**
 * Nikon ND2. `decode_nd2_fast` reads the chunk map, resolves `options.indices`
 * (T/P/Z/C) against the experiment loop structure and returns that one frame.
 * Legacy (pre-2012) containers and Nikon's compressed modes are rejected with
 * a descriptive error rather than decoded incorrectly.
 */
export function decodeNd2WithWasm(
	decodeNd2Fast: (bytes: Uint8Array, optionsJson: string) => any,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeNd2Fast(new Uint8Array(buffer), JSON.stringify(options || {}));
	return assembleDecoded<ScientificSamples>(result, 'nd2', context, startedAt);
}

/**
 * Leica LIF. `decode_lif_fast` reads the XML header, indexes the memory
 * blocks and assembles one plane of one series; `options.indices.S` selects
 * the series, the remaining axes (Z/T/M/C) the plane within it.
 */
export function decodeLifWithWasm(
	decodeLifFast: (bytes: Uint8Array, optionsJson: string) => any,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeLifFast(new Uint8Array(buffer), JSON.stringify(options || {}));
	return assembleDecoded<ScientificSamples>(result, 'lif', context, startedAt);
}

/** Becker & Hickl SDT: integrated intensity, mean-arrival, or time-bin view. */
export function decodeSdtWithWasm(
	decodeSdtFast: (bytes: Uint8Array, optionsJson: string) => any,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	context: DecodeContext,
) {
	const startedAt = performance.now();
	const result = decodeSdtFast(new Uint8Array(buffer), JSON.stringify(options || {}));
	return assembleDecoded<ScientificSamples>(result, 'sdt', context, startedAt);
}

/**
 * Radiance HDR to packed RGB float32. Shared by the decode worker and the
 * main-thread fallback, so both report the same shape, metadata and timings.
 */
/** The "Channels" selector choice a load asks for; 0 is the default display. */
export function exrChannelGroup(options: Record<string, any>): number {
	const group = Number(options?.channelGroup ?? 0);
	return Number.isInteger(group) && group > 0 ? group : 0;
}

/** A "Channels" label to show when the file has it, such as `ViewLayer.Depth.Z`. */
export function exrChannelLabel(options: Record<string, any>): string {
	return typeof options?.channelLabel === 'string' ? options.channelLabel : '';
}

/** The "Channels" selector a Rust EXR result or plan describes, if any. */
export function parseExrChannelMetadata(json: unknown): Record<string, any> | undefined {
	if (typeof json !== 'string' || !json) { return undefined; }
	try { return JSON.parse(json); } catch { return undefined; }
}

/** Pixels interleaved per `pack_pixels` call. */
const EXR_BAND_PIXELS = 256 * 1024;

/**
 * A planar EXR result interleaved band by band straight out of WASM memory.
 * WASM memory never shrinks, so interleaving the whole image there (and then
 * copying it out) held the image twice beside its decoded channels: 200 MB
 * more at the peak of a 4096x4096 RGB file.
 */
function interleaveExrInBands(result: any): Float32Array {
	const channels = result.channels;
	const pixels = result.width * result.height;
	const data = new Float32Array(pixels * channels);
	for (let first = 0; first < pixels; first += EXR_BAND_PIXELS) {
		const count = Math.min(EXR_BAND_PIXELS, pixels - first);
		const at = result.pack_pixels(first, count);
		data.set(new Float32Array(result.memory.buffer, at, count * channels), first * channels);
	}
	return data;
}

/**
 * Decode an EXR with `decode_exr_channels` of the core module (in the decode
 * worker) or of the codec module (HTJ2K files).
 */
export function decodeExrWithWasm(
	decodeExrChannels: (bytes: Uint8Array, group: number, label: string, planar: boolean) => any,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	context: DecodeContext,
) {
	const timings = [];
	let phaseStart = performance.now();
	const result = decodeExrChannels(new Uint8Array(buffer), exrChannelGroup(options), exrChannelLabel(options), true);
	let now = performance.now();
	timings.push({ name: 'decode-exr-rust', durationMs: now - phaseStart });
	if (Number.isFinite(result.timing_read_ms)) {
		timings.push({ name: 'decode-exr-read-image', durationMs: result.timing_read_ms });
	}
	if (Number.isFinite(result.timing_pack_ms)) {
		timings.push({ name: 'decode-exr-pack', durationMs: result.timing_pack_ms });
	}

	phaseStart = now;
	const data = result.planar ? interleaveExrInBands(result) : result.take_data_as_f32();
	requireSampleCount('exr', data.length, result.width, result.height, result.channels);
	now = performance.now();
	timings.push({ name: 'decode-exr-to-f32', durationMs: now - phaseStart });

	const channelNames = String(result.channel_names_csv || '').split(',').filter(Boolean);
	const displayedChannels = String(result.displayed_channels_csv || '').split(',').filter(Boolean);
	const metadata = parseExrChannelMetadata(result.metadata_json);
	const exactData: Uint32Array = result.take_exact_u32();
	const decoded = {
		width: result.width,
		height: result.height,
		data,
		format: result.format,
		// Integer ids too large for the f32 samples; see ExrImageData.
		...(exactData.length ? { exactData } : {}),
		type: result.data_type,
		channelNames,
		displayedChannels,
		shape: [result.width, result.height],
		allTagsJson: result.all_tags_json,
		metadata,
		incomplete: metadata?.incomplete,
		// Range computed by the Rust pack pass; the processor uses it instead of
		// re-scanning every sample in JavaScript.
		stats: { min: result.data_min, max: result.data_max },
		channels: result.channels,
		decodedWith: tag('exr', context),
		decodeTimings: timings,
	};
	// The decoded channels a planar result still holds go back to WASM now.
	result.free?.();
	return decoded;
}

export function decodeHdrWithWasm(
	decodeHdrFast: (bytes: Uint8Array) => any, buffer: ArrayBuffer, context: DecodeContext,
) {
	const timings = [];
	let phaseStart = performance.now();
	const result = decodeHdrFast(new Uint8Array(buffer));
	try {
		let now = performance.now();
		timings.push({ name: 'decode-hdr-rust', durationMs: now - phaseStart });

		phaseStart = now;
		const data: Float32Array = result.take_data_as_f32();
		const metadata: Float64Array = result.take_metadata_as_f64();
		now = performance.now();
		timings.push({ name: 'decode-hdr-transfer-f32', durationMs: now - phaseStart });
		const [
			width = 0,
			height = 0,
			exposure = 1,
			gamma = 1,
			timingHeader = NaN,
			timingDecode = NaN,
			timingConvert = NaN,
			present = 0,
			total = 0,
		] = metadata;
		requireSampleCount('hdr', data.length, width, height, result.channels);
		if (Number.isFinite(timingHeader)) {
			timings.push({ name: 'decode-hdr-header', durationMs: timingHeader });
		}
		if (Number.isFinite(timingDecode)) {
			timings.push({ name: 'decode-hdr-rle', durationMs: timingDecode });
		}
		if (Number.isFinite(timingConvert)) {
			timings.push({ name: 'decode-hdr-to-f32', durationMs: timingConvert });
		}
		return {
			shape: [width, height],
			channels: result.channels,
			exposure,
			gamma,
			data,
			allTagsJson: result.all_tags_json,
			...(present < total ? { incomplete: { present, total, unit: 'rows' as const } } : {}),
			decodedWith: `rust-hdr-wasm (${context})`,
			decodeTimings: timings,
		};
	} finally { result.free(); }
}

/**
 * TGA or BMP to RGBA8 in Rust: every depth, colour map and row order. Direct
 * readers expand the most common layouts themselves (`tga-fast.ts` on the fast
 * raw worker, `bmp-fast.ts`) and delegate the rest here.
 */
export function decodeRgbaRasterWithWasm(
	decode: (bytes: Uint8Array) => any, format: 'tga' | 'bmp' | 'icon', buffer: ArrayBuffer, context: DecodeContext,
) {
	const started = performance.now();
	const result = decode(new Uint8Array(buffer));
	try {
		const rgba: Uint8Array = result.take_rgba();
		requireSampleCount('tga', rgba.length, result.width, result.height, 4);
		return {
			width: result.width as number,
			height: result.height as number,
			data: new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength),
			originalBitDepth: result.pixel_depth as number,
			originalIsGrey: result.is_grey as boolean,
			hasEncoding: result.run_length as boolean,
			hasAlpha: result.has_alpha as boolean,
			incomplete: missingRows(result.rows_present, result.height),
			firstRow: result.first_row as number,
			decodedWith: `rust-${format}-wasm (${context})`,
			decodeTimings: [{ name: `decode-${format}-rust`, durationMs: performance.now() - started }],
		};
	} finally { result.free(); }
}

/** One picture of an icon file, the largest when `index` is undefined, and the names of all. */
export function decodeIconWithWasm(
	decodeIcon: (bytes: Uint8Array, index: number | undefined, describe: (index: number, names: string) => void) => any,
	buffer: ArrayBuffer, index: number | undefined, context: DecodeContext,
) {
	let picture = 0;
	let names: string[] = [];
	const raster = decodeRgbaRasterWithWasm(
		bytes => decodeIcon(bytes, index, (at, text) => { picture = at; names = text.split('\n'); }), 'icon', buffer, context);
	return { ...raster, picture, names };
}

export function decodeSgiWithWasm(
	decodeSgiFast: (bytes: Uint8Array) => any, buffer: ArrayBuffer, context: DecodeContext,
) {
	const startedAt = performance.now();
	return assembleDecoded<ScientificSamples>(decodeSgiFast(new Uint8Array(buffer)), 'sgi', context, startedAt, true, buffer);
}

/** Dataset navigation owns its source; never overwrite or transfer that cache. */
export function decodeNumpySelectedWithWasm(
    decode: (options: string) => any,
    options: Record<string, any>,
    context: DecodeContext,
) {
    const startedAt = performance.now();
    return assembleDecoded<Float32Array | Uint8Array | Uint16Array>(
        decode(JSON.stringify(options)), options.volumeFormat ? 'volume' : 'npy', context, startedAt);
}

/** Keep exact line art and area-averaged display tiles in byte form. */
export function decodeFaxDisplay(
    decoder: { decode_fax_display(page: number, x: number, y: number, width: number, height: number, reduction: number): Uint8Array },
    pageIndex: number, rect: { x: number, y: number, width: number, height: number }, reduction: number,
) {
    const data = decoder.decode_fax_display(pageIndex, rect.x, rect.y, rect.width, rect.height, reduction);
    const width = Math.ceil(rect.width / reduction), height = Math.ceil(rect.height / reduction);
    if (data.length !== width * height) { throw new Error('Unexpected fax tile dimensions'); }
    return { width, height, channels: 1, bitsPerSample: 8, sampleFormat: 1, data };
}

/** Copy the owned samples out once and release the small WASM result too. */
export function takeTiffRegion(region: any) {
	try {
		const data = region.take_data_as_f32() as Float32Array;
		const exactData = takeTiffExactSamples(region);
		const paletteIndex = takePaletteIndices(region);
		return {
			width: Number(region.width),
			height: Number(region.height),
			channels: Number(region.channels),
			bitsPerSample: Number(region.bits_per_sample),
			sampleFormat: Number(region.sample_format),
			blocksDecoded: Number(region.blocks_decoded),
			data,
			...(exactData ? { exactData } : {}),
			...(paletteIndex ? { paletteIndex } : {}),
		};
	} finally { region.free(); }
}
