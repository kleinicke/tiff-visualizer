"use strict";

/**
 * Decode Web Worker for TIFF Visualizer.
 *
 * Runs the CPU-heavy format decoders off the webview UI thread so pixel
 * decoding never blocks input handling or painting. The main thread sends a
 * file's bytes with ownership transferred; the worker decodes them and
 * transfers the decoded typed arrays back — zero copies in either direction.
 *
 * Only pure-data decoders live here. Formats whose decode path needs DOM APIs
 * (8-bit PNG/JPEG and WebP/AVIF/BMP/ICO via the native Image element, TGA,
 * JXL) or that already decode off-thread
 * keep their existing processors. Every format handled here also keeps its
 * local decoder as a fallback: on any worker error the input bytes are
 * transferred back so the caller can decode locally without refetching.
 */

import { gunzipNative } from './modules/gunzip.js';
import { rgbaRange } from './modules/finite-range.js';
import { scalarRange } from './modules/scalar-range.js';
import { takeTiffExactSamples, takeTiffPageNotes, tiffFormatTypeFor } from './modules/tiff-format-utils.js';
import { isPackedTiffRgb, nativeTiffRaster } from './modules/native-tiff.js';
import { tiffMetadataBytes } from './modules/tiff-stream-prefix.js';
import { planHdr } from './modules/hdr-plan.js';
import initTiffWasm, { tiff_rgba_range, camera_raw_plan_ranged, decode_tga_rgba, decode_bmp_rgba, decode_sgi_fast, decode_czi_fast, decode_nd2_ranged, decode_fits_ranged, gunzip, decode_netcdf_ranged, decode_npy_ranged, decode_volume_ranged, decode_lif_ranged, czi_layout, czi_attachments, czi_region_plan, decode_czi_region, decode_czi_tile, decode_lif_fast, decode_nd2_fast, decode_sdt_fast, decode_dicom_fast, dicom_jpeg2000_frame, dicom_jpeg2000_frame_ranged, decode_dicom_ranged, decode_exr_channels, exr_zip_f32_plan_channels, decode_fits_plane, decode_hdr_fast, hdr_scanline_plan, decode_netcdf_fast, decode_npy_display_fast, decode_pfm_display_fast, decode_png16_fast, decode_ppm_display_fast, decode_tiff, decode_tiff_fast, decode_tiff_page, decode_tiff_page_fast, decode_tiff_region, decode_tiff_preview, tiff_preview_reduction, TiffRegionDecoder, NumpyDataset, VolumeDataset, SdtViews, tiff_float_strip_plan, tiff_strip_metadata, swap_sample_bytes, tiff_page_count, tiff_page_directory } from './wasm/tiff-wasm.js';
// The JPEG XL decoder is its own wasm-pack module. Importing the glue costs a
// few KB of bundle; the ~2.8 MB payload is only handed over for a .jxl file or
// for a TIFF or DICOM file with JPEG XL inside it.
import initJxlWasm, {
	decode_dicom_fast as jxl_decode_dicom_fast, decode_dicom_ranged as jxl_decode_dicom_ranged, decode_jxl_plane,
	decode_tiff_fast as jxl_decode_tiff_fast, decode_tiff_page_fast as jxl_decode_tiff_page_fast, tiff_page_count as jxl_tiff_page_count,
} from './wasm/jxl-wasm.js';
import initCodecWasm, {
	czi_layout as codec_czi_layout, czi_region_plan as codec_czi_region_plan, decode_czi_region as codec_decode_czi_region, decode_czi_tile as codec_decode_czi_tile,
	decode_czi_fast as codec_decode_czi_fast, decode_dicom_fast as codec_decode_dicom_fast, decode_dicom_ranged as codec_decode_dicom_ranged,
	decode_exr_channels as codec_decode_exr_channels, decode_jpeg2000_fast, Jpeg2000Source, decode_jpeg_lossless_fast, decode_jpegxr_fast,
	decode_netcdf_fast as codec_decode_netcdf_fast, decode_netcdf_ranged as codec_decode_netcdf_ranged, decode_tiff as codec_decode_tiff,
	decode_tiff_page as codec_decode_tiff_page, ZarrDataset, read_contents_ranged, decode_tiff_preview as codec_decode_tiff_preview,
	tiff_page_count as codec_tiff_page_count, tiff_preview_reduction as codec_tiff_preview_reduction,
} from './wasm/codec-wasm.js';
import { decodeFaxDisplay, takeTiffRegion, decodeHdrWithWasm, decodeRgbaRasterWithWasm, decodeSgiWithWasm, decodeCziWithWasm, decodeCziRegionWithWasm, decodeRangedWithWasm, decodeLifWithWasm, decodeNd2WithWasm, decodeSdtWithWasm, decodeDicomWithWasm, decodeExrWithWasm, exrChannelGroup, exrChannelLabel, parseExrChannelMetadata, decodeFitsWithWasm, decodeCodedJpegWithWasm, decodeJpeg2000WithWasm, decodeJpeg2000RegionWithWasm, decodeJpegxrWithWasm, decodeJxlWithWasm, decodeNetcdfWithWasm, decodeNpyWithWasm, decodeNumpySelectedWithWasm, decodePfmWithWasm, decodePpmWithWasm, decodeCziTileWithWasm, decodeZarrRegionWithWasm, readContentsWithWasm } from './modules/wasm-decoders.js';
import { MIN_PARALLEL_TIFF_PIXELS, MIN_PARALLEL_TIFF_STRIPS, shouldUseParallelTiffPlan } from './modules/tiff-parallel-policy.js';
import { chooseOpenLevel, parsePageDirectory } from './modules/tiff-pages.js';
import { inspectTiffRoot } from './modules/scene/tiff-subifd.js';
import { externalCodecName } from './modules/external-codec.js';
import { NO_ZARR_DOCUMENTS } from './modules/zarr-files.js';
import { isTensorFormat } from './modules/format-registry.js';
import { requireSampleCount } from './modules/sample-count.js';
import { DecoderUnavailableError, decodeFailure, failureMessage } from './modules/decode-failure.js';
import { FAILED_DECODE_RETIRE_BYTES } from './modules/wasm-recovery.js';

// This file runs as a Web Worker entry point. The "dom" lib (see
// media/tsconfig.json) types `self` as `Window & typeof globalThis`, which
// doesn't match the DedicatedWorkerGlobalScope API used here (e.g. the
// two-argument `postMessage(message, transferList)` overload, or assigning
// `onmessage` directly). Adding the `webworker` lib would conflict with
// `dom`, so `self` is pragmatically typed as `any` instead.
declare const self: any;
let tiffWasmReady = false;
/** Linear memories of the instantiated WASM modules, for growth accounting. */
const wasmMemories = new Set<WebAssembly.Memory>();

function wasmMemoryBytes(): number {
	let total = 0;
	for (const memory of wasmMemories) { total += memory.buffer.byteLength; }
	return total;
}

function trackMemory<T extends { memory?: WebAssembly.Memory }>(output: T): T {
	if (output?.memory) { wasmMemories.add(output.memory); }
	return output;
}
let tiffWasmInitPromise: Promise<void> | null = null;
const TIFF_WASM_INIT_TIMEOUT_MS = 3000;

/**
 * JPEG XL lives in a separate module, so unlike the TIFF one it is NOT
 * initialized when the worker starts. The main thread compiles it — blob
 * workers cannot fetch webview-resource URLs — and sends it in a `jxl-module`
 * message immediately before the first standalone JXL decode, or when a TIFF
 * or DICOM file turns out to need it (`need-jxl-module`).
 */
let jxlWasmModule: WebAssembly.Module | null = null;
/** Decodes waiting for the page to hand over the JPEG XL module. */
let jxlModuleWaiters: Array<() => void> = [];
let jxlWasmInitPromise: Promise<void> | null = null;
const JXL_WASM_INIT_TIMEOUT_MS = 15000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	return Promise.race([
		promise,
		new Promise<T>((_, reject) => setTimeout(() => reject(new Error(message)), ms)),
	]);
}

/**
 * @param buffer - Bytes fetched by the webview
 * @param urls - Candidate URLs for ordinary browser workers
 */
async function initTiffDecoder(moduleOrBuffer: WebAssembly.Module | ArrayBuffer | null | undefined, urls: string[]) {
	if (moduleOrBuffer instanceof WebAssembly.Module || moduleOrBuffer?.byteLength) {
		try {
			await withTimeout(
				initTiffWasm({ module_or_path: moduleOrBuffer }).then(trackMemory),
				TIFF_WASM_INIT_TIMEOUT_MS,
				'TIFF WASM byte initialization timed out',
			);
			tiffWasmReady = true;
			return;
		} catch (error) {
			console.warn('[DecodeWorker] TIFF WASM byte initialization failed', error);
		}
	}
	for (const url of urls || []) {
		try {
			await withTimeout(
				initTiffWasm({ module_or_path: url }).then(trackMemory),
				TIFF_WASM_INIT_TIMEOUT_MS,
				'TIFF WASM URL initialization timed out',
			);
			tiffWasmReady = true;
			return;
		} catch (error) {
			console.warn('[DecodeWorker] TIFF WASM init failed for', url, error);
		}
	}
}

/**
 * Instantiate the JPEG XL module the main thread handed over. Failing here is
 * not fatal: `decodeWithFallback` runs the same decoder on the main thread,
 * where the payload can be fetched directly.
 */
async function requireJxlWasm(): Promise<void> {
	if (!jxlWasmModule) {
		throw new DecoderUnavailableError(
			'Cannot decode JPEG XL: its WASM module was not delivered to the decode worker.');
	}
	if (!jxlWasmInitPromise) {
		jxlWasmInitPromise = (async (): Promise<void> => {
			try {
				await withTimeout(
					initJxlWasm({ module_or_path: jxlWasmModule }).then(trackMemory),
					JXL_WASM_INIT_TIMEOUT_MS,
					'JPEG XL WASM initialization timed out',
				);
			} catch (error) {
				// Clear the promise so a later open retries instead of being
				// stuck with one rejected attempt for the life of the worker.
				jxlWasmInitPromise = null;
				throw new DecoderUnavailableError(failureMessage(error));
			}
		})();
	}
	await jxlWasmInitPromise;
}

/**
 * Decode a TIFF with the Rust/WASM decoder, mirroring TiffWasmProcessor.decode
 * and additionally deinterleaving the per-channel rasters off-thread. Preserve
 * compact unsigned carriers: widening uint8/uint16 to f32 makes later feature
 * scans and rendering rebuild the integer buffer we started with.
 */
/**
 * Which page to decode when the caller asked for a pyramidal file's best level
 * rather than a specific page.
 *
 * Decided HERE, in the worker that already holds the bytes and the decoder,
 * rather than on the main thread: reading the IFD chain there would mean
 * instantiating the wasm module for files that have no pyramid at all, so every
 * ordinary TIFF would pay for a feature only large multi-resolution ones use.
 * Here it is one IFD walk in a worker that is about to parse the file anyway.
 *
 * `hint` carries the display constraints as plain numbers, because the
 * "can this be drawn?" test involves a canvas the worker does not have.
 */
function chooseLevelForHint(bytes: Uint8Array, hint: TiffLevelHint | undefined): number {
	if (!hint || typeof tiff_page_directory !== 'function') { return 0; }
	let directory;
	try {
		directory = parsePageDirectory(tiff_page_directory(bytes));
	} catch {
		return 0;
	}
	// Not a pyramid: nothing to choose, and nothing has been spent but an
	// IFD walk.
	if (directory.length < 2) { return 0; }
	const canDisplay = (width: number, height: number) =>
		width <= hint.maxAxis && height <= hint.maxAxis
		&& width * height <= hint.maxArea
		&& width * height * 4 <= hint.maxBytes;
	const chosen = chooseOpenLevel(directory, 0, hint.displayWidth, canDisplay, 1, hint.pixelBudget);
	return chosen ? chosen.index : 0;
}

interface TiffLevelHint {
	displayWidth: number;
	maxAxis: number;
	maxArea: number;
	maxBytes: number;
	pixelBudget: number;
}

function decodeTiffWasm(buffer: ArrayBuffer, pageIndex = 0, levelHint?: TiffLevelHint, metadata: Uint8Array = new Uint8Array(buffer), module: 'core' | 'codec' | 'jxl' = 'core') {
	if (module === 'core' && !tiffWasmReady) {
		throw new DecoderUnavailableError('TIFF WASM decoder not initialized');
	}
	const codec = module === 'codec';
	const jxl = module === 'jxl';
	const tiffPageCount = jxl ? jxl_tiff_page_count : codec ? codec_tiff_page_count : tiff_page_count;
	// The codec module's files have always reported a range over every stored
	// sample, alpha included. The fast variants leave it to the viewer.
	const tiffPageFast = jxl ? jxl_decode_tiff_page_fast : codec ? codec_decode_tiff_page : decode_tiff_page_fast;
	const tiffPage = codec ? codec_decode_tiff_page : decode_tiff_page;
	const tiffFast = jxl ? jxl_decode_tiff_fast : codec ? codec_decode_tiff : decode_tiff_fast;
	const tiffPlain = codec ? codec_decode_tiff : decode_tiff;
	const tiffPreview = codec ? codec_decode_tiff_preview : decode_tiff_preview;
	// Its previews read regions, which JPEG XL blocks do not have.
	const previewReduction = jxl ? () => 0 : codec ? codec_tiff_preview_reduction : tiff_preview_reduction;
	const timings = [];
	let phaseStart = performance.now();
	const bytes = new Uint8Array(buffer);
	// A level hint only applies to an unqualified open; an explicit page is a
	// request for THAT page.
	if (pageIndex === 0 && levelHint) { pageIndex = chooseLevelForHint(metadata, levelHint); }
	const generatedPreview = (pageIndex === 0 || pageIndex === 1) && previewReduction(metadata) > 0;
	const pageCount = generatedPreview ? 2 : (typeof tiffPageCount === 'function' ? tiffPageCount(metadata) : 1);
	if (pageIndex < 0 || pageIndex >= pageCount) {
		throw new Error(`TIFF page index ${pageIndex} is out of range (page count: ${pageCount})`);
	}
	if (generatedPreview) { pageIndex = 1; }
	const result = generatedPreview ? tiffPreview(bytes) : pageIndex > 0 && typeof tiffPageFast === 'function'
		? tiffPageFast(bytes, pageIndex)
		: pageIndex > 0 && typeof tiffPage === 'function'
			? tiffPage(bytes, pageIndex)
			: typeof tiffFast === 'function'
				? tiffFast(bytes)
				: tiffPlain(bytes);
	let now = performance.now();
	timings.push({ name: 'decode-wasm-rust', durationMs: now - phaseStart });
	if (Number.isFinite(result.timing_metadata_ms)) {
		timings.push({ name: 'decode-rust-metadata', durationMs: result.timing_metadata_ms });
	}
	if (Number.isFinite(result.timing_decode_ms)) {
		timings.push({ name: 'decode-rust-read-image', durationMs: result.timing_decode_ms });
	}
	if (Number.isFinite(result.timing_convert_ms)) {
		timings.push({ name: 'decode-rust-convert-pack', durationMs: result.timing_convert_ms });
	}
	if (Number.isFinite(result.timing_stats_ms)) {
		timings.push({ name: 'decode-rust-stats', durationMs: result.timing_stats_ms });
	}
	if (Number.isFinite(result.timing_pack_ms)) {
		timings.push({ name: 'decode-rust-pack', durationMs: result.timing_pack_ms });
	}
	if (result.direct_decode) {
		timings.push({ name: 'decode-rust-direct', durationMs: 1 });
	}

	phaseStart = now;
	const width = result.width;
	const height = result.height;
	const channels = result.channels;
	const sampleKind = Number(result.sample_kind ?? 0);
	// Channel planes are split in Rust, before the data is moved out: the
	// JavaScript loop below took ~450 ms on a 100M-pixel RGB image.
	let planeStore: Uint8Array | Float32Array | null = null;
	const packedRgb = isPackedTiffRgb(channels, result.photometric_interpretation, result.sample_format, result.bits_per_sample)
		&& (sampleKind === 1 || sampleKind === 3);
	if (channels > 1 && !packedRgb) {
		if ((sampleKind === 1 || sampleKind === 3) && typeof result.planes_u8 === 'function') {
			planeStore = result.planes_u8();
		} else if (sampleKind === 0 && typeof result.planes_f32 === 'function') {
			planeStore = result.planes_f32();
		}
		if (planeStore && planeStore.length === 0) { planeStore = null; }
	}
	let data: Float32Array | Uint16Array | Uint8Array;
	if ((sampleKind === 1 || sampleKind === 3) && typeof result.take_data_as_u8 === 'function') {
		const bytes = result.take_data_as_u8() as Uint8Array;
		data = sampleKind === 3
			? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
			: bytes;
	} else {
		data = typeof result.take_data_as_f32 === 'function'
			? result.take_data_as_f32()
			: result.get_data_as_f32();
	}
	requireSampleCount('tiff', data.length, width, height, channels);
	const exactData = takeTiffExactSamples(result);
	now = performance.now();
	timings.push({ name: `decode-wasm-take-${sampleKind === 1 ? 'u8' : sampleKind === 3 ? 'u16' : 'f32'}`, durationMs: now - phaseStart });

	phaseStart = now;
	const rasters: Array<Float32Array | Uint16Array | Uint8Array> = [];
	const pixelCount = width * height;
	const planeCarrier = planeStore && (sampleKind === 3
		? new Uint16Array(planeStore.buffer, planeStore.byteOffset, planeStore.byteLength / 2)
		: planeStore);
	if (channels === 1) {
		rasters.push(data);
	} else if (planeCarrier && planeCarrier.length === pixelCount * channels) {
		for (let c = 0; c < channels; c++) {
			rasters.push(planeCarrier.subarray(c * pixelCount, (c + 1) * pixelCount));
		}
	} else if (!packedRgb) {
		const Carrier = data.constructor as { new(length: number): Float32Array | Uint16Array | Uint8Array };
		for (let c = 0; c < channels; c++) {
			const channel = new Carrier(pixelCount);
			for (let i = 0; i < pixelCount; i++) {
				channel[i] = data[i * channels + c];
			}
			rasters.push(channel);
		}
	}
	now = performance.now();
	timings.push({ name: 'decode-wasm-deinterleave', durationMs: now - phaseStart });

	return {
		pageIndex,
		pageCount,
		width,
		height,
		channels,
		bitsPerSample: result.bits_per_sample,
		sampleFormat: result.sample_format,
		sampleKind,
		compression: result.compression,
		predictor: result.predictor,
		photometricInterpretation: result.photometric_interpretation,
		planarConfiguration: result.planar_configuration,
		rowsPerStrip: result.rows_per_strip,
		stripCount: result.strip_count,
		stripByteCountTotal: Number(result.strip_byte_count_total || 0),
		stripByteCountMax: Number(result.strip_byte_count_max || 0),
		tileWidth: result.tile_width,
		tileLength: result.tile_length,
		tileCount: result.tile_count,
		directDecode: result.direct_decode,
		data,
		...(exactData ? { exactData } : {}),
		...takeTiffPageNotes(result),
		...(result.incomplete_json ? { incomplete: JSON.parse(result.incomplete_json) } : {}),
		rasters,
		min: result.min_value,
		max: result.max_value,
		allTagsJson: result.all_tags_json,
		omeXml: result.ome_xml || undefined,
		geoJson: result.geo_json || undefined,
		pageDirectoryJson: result.page_directory_json || undefined,
		decodedWith: generatedPreview ? 'wasm (bounded preview)' : 'wasm (worker)',
		decodeTimings: timings,
	};
}

async function decodeTiff(buffer: ArrayBuffer, pageIndex = 0, levelHint?: TiffLevelHint, metadata?: Uint8Array) {
	if (tiffWasmInitPromise) {
		// WASM is preferred, but a slow or wedged initialization must never
		// delay handing unsupported inputs back to the webview fallback.
		await withTimeout(tiffWasmInitPromise, TIFF_WASM_INIT_TIMEOUT_MS, 'TIFF WASM init wait timed out')
			.catch(error => console.warn('[DecodeWorker]', error));
	}
	try {
		return decodeTiffWasm(buffer, pageIndex, levelHint, metadata ?? await tiffMetadataBytes(new Uint8Array(buffer)));
	} catch (error) {
		const message = String((error instanceof Error ? error.message : error) || 'WASM decode failed');
		throw new Error(message, { cause: error });
	}
}

/**
 * Decode a viewport rectangle while the source stays resident in this worker.
 * The client supplies `sourceCacheKey`, so only the first request transfers the
 * file. The returned samples are raw and exact; display normalization remains
 * on the main thread beside the ordinary TIFF renderer.
 */
async function decodeTiffRegion(buffer: ArrayBuffer, options: Record<string, any>) {
	await requireWasm('TIFF region');
	const rect = options.rect || {};
	const cacheKey = options.sourceCacheKey ? String(options.sourceCacheKey) : '';
	let decoder: TiffRegionDecoder | null = null;
	if (cacheKey) {
		if (tiffRegionDecoder?.key !== cacheKey) {
			tiffRegionDecoder?.decoder.free();
			tiffRegionDecoder = null;
			if (!buffer.byteLength) {
				throw new Error('TIFF region source is not cached in the decode worker');
			}
			tiffRegionDecoder = {
				key: cacheKey,
				decoder: new TiffRegionDecoder(new Uint8Array(buffer)),
			};
		}
		decoder = tiffRegionDecoder.decoder;
	}
	if (decoder && options.faxReduction) {
		return decodeFaxDisplay(decoder, Number(options.pageIndex || 0), rect, options.faxReduction);
	}
	const region = decoder
		? decoder.decode(
			Number(options.pageIndex || 0),
			Number(rect.x || 0),
			Number(rect.y || 0),
			Number(rect.width || 0),
			Number(rect.height || 0),
		)
		: decode_tiff_region(
			new Uint8Array(buffer),
			Number(options.pageIndex || 0),
			Number(rect.x || 0),
			Number(rect.y || 0),
			Number(rect.width || 0),
			Number(rect.height || 0),
		);
	return takeTiffRegion(region);
}

/**
 * Let the tiny bootstrap worker decide only the route for pool-worthy TIFFs.
 * Parsing the IFD takes a few milliseconds and prevents an early whole-image
 * decode from preempting the much faster strip pool. Files below the shared
 * pool thresholds continue directly into the ordinary worker decoder.
 */
/**
 * Whether an HDR is large enough for the page's scanline pool, by the same
 * gates the pool applies, read off the resolution line of the text header.
 */
function hdrWorthParallel(buffer: ArrayBuffer): boolean {
	const head = new TextDecoder('latin1').decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 8192)));
	const match = /^-Y\s+(\d+)\s+\+X\s+(\d+)\s*$/m.exec(head);
	// The pool's plan refuses XYZ colours; do not send the file to the page for that.
	if (!match || /^FORMAT=\s*32-bit_rle_xyze/m.test(head)) { return false; }
	const height = Number(match[1]), width = Number(match[2]);
	return height >= MIN_PARALLEL_TIFF_STRIPS && width * height >= MIN_PARALLEL_TIFF_PIXELS;
}

async function decodeTiffSpeculatively(buffer: ArrayBuffer, pageIndex = 0, rangeFormats?: string[]) {
	// The viewer reads the levels of a SubIFD pyramid by themselves.
	if (inspectTiffRoot(new Uint8Array(buffer))?.subIfdOffsets.length) {
		return { deferToParallelTiff: true, width: 0, height: 0, stripCount: 0, decodeTimings: [] };
	}
	const metadata = await tiffMetadataBytes(new Uint8Array(buffer));
	if (pageIndex === 0) {
		if (tiffWasmInitPromise) {
			await withTimeout(tiffWasmInitPromise, TIFF_WASM_INIT_TIMEOUT_MS, 'TIFF WASM init wait timed out')
				.catch(error => console.warn('[DecodeWorker]', error));
		}
		if (tiffWasmReady && typeof tiff_float_strip_plan === 'function') {
			const started = performance.now();
			let plan;
			try {
				plan = tiff_float_strip_plan(metadata);
				const parallel = shouldUseParallelTiffPlan(plan, buffer.byteLength);
				// Compressed parallel candidates already defer to the main
				// planner, which checks preview eligibility before dispatch.
				const preview = (!parallel || plan?.compression === 1) && tiff_preview_reduction(metadata) > 0;
				if (!preview) {
					const native = nativeTiffRaster(buffer, metadata, plan, tiff_strip_metadata, started, swap_sample_bytes);
					if (native) {
						// Exclude the fourth sample for RGBA. The viewer already
						// invalidates decoder extrema that coincide with GDAL_NODATA.
						if (rangeFormats?.includes(tiffFormatTypeFor(native.sampleFormat, native.bitsPerSample, native.channels))) {
							const start = performance.now();
							const { min, max } = native.channels === 4
								? rgbaRange(native.data, undefined, tiff_rgba_range)
								: scalarRange(native.data);
							native.min = min;
							native.max = max;
							native.decodeTimings.push({ name: 'decode-tiff-wasm-range', durationMs: performance.now() - start });
						}
						return { ...native, decodedWith: native.decodedWith + ' (worker)' };
					}
				}
				if (preview || parallel) {
					return {
						deferToParallelTiff: true,
						width: Number(plan?.width || 0),
						height: Number(plan?.height || 0),
						stripCount: Number(plan?.strip_count || 0),
						decodeTimings: [{ name: 'decode-tiff-route-plan', durationMs: performance.now() - started }],
					};
				}
			} catch { /* the normal decoder retains all compatibility fallbacks */ }
			finally { plan?.free(); }
		}
	}
	return decodeTiff(buffer, pageIndex, undefined, metadata);
}

function decodeExrWasm(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	if (!tiffWasmReady || typeof decode_exr_channels !== 'function') {
		throw new DecoderUnavailableError('EXR WASM decoder not initialized');
	}
	return decodeExrWithWasm(decode_exr_channels, buffer, options, 'worker');
}

async function decodeExr(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	if (tiffWasmInitPromise) {
		await withTimeout(tiffWasmInitPromise, TIFF_WASM_INIT_TIMEOUT_MS, 'WASM init wait timed out')
			.catch(error => console.warn('[DecodeWorker]', error));
	}
	try {
		return decodeExrWasm(buffer, options);
	} catch (error) {
		const message = String((error instanceof Error ? error.message : error) || 'WASM EXR decode failed');
		throw new Error(message, { cause: error });
	}
}

function planExrZip(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	if (!tiffWasmReady || typeof exr_zip_f32_plan_channels !== 'function') {
		throw new DecoderUnavailableError('EXR ZIP planner is not initialized');
	}
	const started = performance.now();
	const group = exrChannelGroup(options);
	const plan = exr_zip_f32_plan_channels(new Uint8Array(buffer), group, exrChannelLabel(options));
	if (!plan) {
		return { supported: false, source: buffer };
	}
	try {
		return {
			supported: true,
			source: buffer,
			width: plan.width,
			height: plan.height,
			dataY: plan.data_y,
			channelName: plan.channel_name,
			channelNames: Array.from(plan.channel_names as string[]),
			channelKinds: plan.channel_kinds,
			selection: plan.selection,
			displayedChannels: Array.from(plan.displayed_names as string[]),
			counts: plan.counts,
			yCoordinates: plan.y_coordinates,
			allTagsJson: plan.all_tags_json,
			metadata: parseExrChannelMetadata(plan.metadata_json),
			offsets: plan.offsets,
			compression: plan.compression,
			linesPerBlock: plan.lines_per_block,
			blocksAcross: plan.blocks_across,
			// Empty for ZIP16 scanlines, which decode without it.
			header: plan.take_header(),
			planMs: performance.now() - started,
		};
	} finally {
		plan.free();
	}
}

async function decodeHdr(buffer: ArrayBuffer) {
	if (tiffWasmInitPromise) {
		await withTimeout(tiffWasmInitPromise, TIFF_WASM_INIT_TIMEOUT_MS, 'WASM init wait timed out')
			.catch(error => console.warn('[DecodeWorker]', error));
	}
	if (!tiffWasmReady || typeof decode_hdr_fast !== 'function') {
		throw new DecoderUnavailableError('HDR WASM decoder not initialized');
	}
	// A file Rust rejects is reported as such; there is no second parser.
	return decodeHdrWithWasm(decode_hdr_fast, buffer, 'worker');
}

function decodePng16Wasm(buffer: ArrayBuffer) {
	if (!tiffWasmReady || typeof decode_png16_fast !== 'function') {
		throw new DecoderUnavailableError('PNG WASM decoder not initialized');
	}
	const timings = [];
	let phaseStart = performance.now();
	const result = decode_png16_fast(new Uint8Array(buffer));
	let now = performance.now();
	timings.push({ name: 'decode-png16-rust', durationMs: now - phaseStart });
	if (Number.isFinite(result.timing_read_info_ms)) {
		timings.push({ name: 'decode-png16-rust-info', durationMs: result.timing_read_info_ms });
	}
	if (Number.isFinite(result.timing_decode_ms)) {
		timings.push({ name: 'decode-png16-rust-frame', durationMs: result.timing_decode_ms });
	}
	if (Number.isFinite(result.timing_convert_ms)) {
		timings.push({ name: 'decode-png16-rust-to-u16', durationMs: result.timing_convert_ms });
	}

	phaseStart = now;
	const decodedData = result.take_data_as_u16();
	now = performance.now();
	timings.push({ name: 'decode-png16-rust-transfer-u16', durationMs: now - phaseStart });
	return {
		width: result.width,
		height: result.height,
		depth: result.bit_depth,
		ctype: result.color_type,
		decodedData,
		decodedWith: 'rust-png-wasm (worker)',
		decodeTimings: timings
	};
}

async function decodePng16(buffer: ArrayBuffer) {
	if (tiffWasmInitPromise) {
		await withTimeout(tiffWasmInitPromise, TIFF_WASM_INIT_TIMEOUT_MS, 'WASM init wait timed out')
			.catch(error => console.warn('[DecodeWorker]', error));
	}
	try {
		return decodePng16Wasm(buffer);
	} catch (error) {
		const message = String((error instanceof Error ? error.message : error) || 'WASM PNG decode failed');
		throw new Error(message, { cause: error });
	}
}

/**
 * This is the complete Rust/WASM path for PFM, NetPBM, NPY/NPZ, FITS, NetCDF,
 * DICOM and CZI. A small outer worker accelerates only the common raw-memory
 * layouts of the first three and returns unsupported inputs here untouched.
 * There is no second general TypeScript parser, so a WASM failure after that
 * dispatch is a hard error rather than a silent compatibility downgrade.
 *
 * The result assembly lives in `modules/wasm-decoders.ts` and is shared with
 * the main-thread path in the format processors, so neither side can drift.
 */
async function requireWasm(format: string): Promise<void> {
	if (tiffWasmInitPromise) {
		await withTimeout(tiffWasmInitPromise, TIFF_WASM_INIT_TIMEOUT_MS, 'WASM init wait timed out')
			.catch(error => console.warn('[DecodeWorker]', error));
	}
	if (!tiffWasmReady) {
		throw new DecoderUnavailableError(
			`Cannot decode ${format}: the Rust/WASM decoder failed to initialize. ` +
			`${format} is decoded exclusively by WebAssembly in this extension.`);
	}
}

async function decodePfm(buffer: ArrayBuffer) {
	await requireWasm('PFM');
	return decodePfmWithWasm(decode_pfm_display_fast, buffer, 'worker');
}

async function decodePpm(buffer: ArrayBuffer, options: { band?: number }) {
	await requireWasm('NetPBM');
	return decodePpmWithWasm(decode_ppm_display_fast, buffer, 'worker', options);
}

async function decodeNpy(buffer: ArrayBuffer) {
	await requireWasm('NPY');
	return decodeNpyWithWasm(decode_npy_display_fast, buffer, 'worker');
}

async function decodeJxl(buffer: ArrayBuffer, options: Record<string, any>) {
	await requireJxlWasm();
	return decodeJxlWithWasm(decode_jxl_plane, buffer, 'worker', options);
}

/**
 * Standalone JPEG XR. Its decoder lives ONLY in the heavy-codec module — a
 * `.jxr` file is a JPEG XR codestream and nothing else — so this always
 * reports the codec rather than attempting a decode the core cannot do. The
 * client sees the request, delivers the module and re-issues.
 */
async function decodeJxr(_buffer: ArrayBuffer): Promise<never> {
	throw new Error(
		'[external-codec:JPEG XR] a .jxr file needs the JPEG XR decoder, which is not in this build');
}

/**
 * Standalone JPEG 2000, for the same reason as `decodeJxr` above: a `.jp2` is
 * a JPEG 2000 codestream, whose decoder is only in the heavy-codec module.
 */
async function decodeJp2(_buffer: ArrayBuffer): Promise<never> {
	throw new Error(
		'[external-codec:JPEG 2000] a .jp2 file needs the JPEG 2000 decoder, which is not in this build');
}

/** The file inside a gzip-compressed one (`modules/gzip-source.ts`). */
async function decodeGzip(buffer: ArrayBuffer): Promise<{ data: ArrayBuffer }> {
	const plain = await gunzipNative(buffer);
	if (plain) { return { data: plain }; }
	await requireWasm('gzip');
	return { data: gunzip(new Uint8Array(buffer)).buffer };
}

async function decodeFits(buffer: ArrayBuffer, options: Record<string, any>) {
	await requireWasm('FITS');
	const plain = await gunzipNative(buffer);
	// Every further plane then starts from the uncompressed file.
	if (plain && sourceCache?.buffer === buffer) { sourceCache.buffer = plain; }
	return decodeFitsWithWasm(decode_fits_plane, plain || buffer, options, 'worker');
}

async function decodeNetcdf(buffer: ArrayBuffer, options: Record<string, any>) {
	await requireWasm('NetCDF');
	return decodeNetcdfWithWasm(decode_netcdf_fast, buffer, options, 'worker');
}

async function decodeDicom(buffer: ArrayBuffer, frameIndex: number) {
	await requireWasm('DICOM');
	// `decode_dicom_fast` now decodes JPEG Baseline and RLE Lossless Pixel
	// Data natively (JPEG Baseline through the shared zune-jpeg), so the TS-side
	// codestream extraction + shared zune-jpeg fallback that used to catch
	// the `requires codec: jpeg-baseline` error here is gone.
	return decodeDicomWithWasm(decode_dicom_fast, buffer, frameIndex, 'worker');
}

async function decodeNd2(buffer: ArrayBuffer, options: Record<string, any>) {
	await requireWasm('ND2');
	return decodeNd2WithWasm(decode_nd2_fast, buffer, options, 'worker');
}

async function decodeLif(buffer: ArrayBuffer, options: Record<string, any>) {
	await requireWasm('LIF');
	return decodeLifWithWasm(decode_lif_fast, buffer, options, 'worker');
}

async function decodeSdt(buffer: ArrayBuffer, options: Record<string, any>) {
	await requireWasm('SDT');
	const key = String(options.sourceCacheKey || '');
	if (!key) { return decodeSdtWithWasm(decode_sdt_fast, buffer, options, 'worker'); }
	sdtViews ??= { key, decoder: new SdtViews() };
	if (options.curveSpans) { return { curve: sdtViews.decoder.curve(new Uint8Array(buffer), JSON.stringify({ indices: options.indices }), options.curveSpans) }; }
	return decodeSdtWithWasm((bytes, json) => sdtViews!.decoder.decode(bytes, json), buffer, options, 'worker');
}

async function decodeCzi(buffer: ArrayBuffer, options: Record<string, any>) {
	await requireWasm('CZI');
	return decodeCziWithWasm(decode_czi_fast, buffer, options, 'worker');
}

/**
 * Ranged CZI access (media/modules/czi-source.ts). The page reads the
 * directory once and only the subblocks each view needs; the worker keeps the
 * directory per file and answers the layout, the byte plan and the region
 * decode. JPEG XR subblocks need the heavy-codec module, which the page sends
 * as `codec-module` before the first such request.
 */
let codecWasmCompiled: WebAssembly.Module | null = null;
let codecWasmInitPromise: Promise<void> | null = null;
const cziDirectories = new Map<string, { directory: Uint8Array, metadata: Uint8Array }>();

async function requireCodecWasm(): Promise<void> {
	if (!codecWasmInitPromise) {
		if (!codecWasmCompiled) { throw new DecoderUnavailableError('The heavy-codec module was not provided to the decode worker'); }
		codecWasmInitPromise = initCodecWasm({ module_or_path: codecWasmCompiled }).then((output: { memory?: WebAssembly.Memory }): void => { trackMemory(output); });
		codecWasmInitPromise.catch((): void => { codecWasmInitPromise = null; });
	}
	await codecWasmInitPromise;
}

async function cziFunctions(options: Record<string, any>) {
	if (options.codec) {
		await requireCodecWasm();
		return { layout: codec_czi_layout, plan: codec_czi_region_plan, region: codec_decode_czi_region, tile: codec_decode_czi_tile };
	}
	await requireWasm('CZI');
	return { layout: czi_layout, plan: czi_region_plan, region: decode_czi_region, tile: decode_czi_tile };
}

function cziDirectory(options: Record<string, any>) {
	const key = String(options.key || '');
	if (options.directory instanceof ArrayBuffer) {
		cziDirectories.delete(key);
		cziDirectories.set(key, {
			directory: new Uint8Array(options.directory),
			metadata: options.metadata instanceof ArrayBuffer ? new Uint8Array(options.metadata) : new Uint8Array(0),
		});
		while (cziDirectories.size > 4) { cziDirectories.delete(cziDirectories.keys().next().value as string); }
	}
	const entry = cziDirectories.get(key);
	if (!entry) { throw new Error('CZI directory is not cached in the decode worker'); }
	return entry;
}

function cziRangedOptions(options: Record<string, any>) {
	const { key: _key, directory: _directory, metadata: _metadata, codec: _codec, offsets: _offsets, ...rest } = options;
	return rest;
}

async function cziLayout(options: Record<string, any>) {
	const { directory, metadata } = cziDirectory(options);
	const fns = await cziFunctions(options);
	return JSON.parse(fns.layout(directory, metadata, JSON.stringify(cziRangedOptions(options))));
}

async function cziPlan(options: Record<string, any>) {
	const { directory } = cziDirectory(options);
	const fns = await cziFunctions(options);
	return JSON.parse(fns.plan(directory, JSON.stringify(cziRangedOptions(options))));
}

async function cziRegion(buffer: ArrayBuffer, options: Record<string, any>) {
	const { directory } = cziDirectory(options);
	const fns = await cziFunctions(options);
	return decodeCziRegionWithWasm(fns.region, directory, cziRangedOptions(options), buffer, new Uint32Array(options.offsets || []), 'worker');
}

/** One subblock where the strip pool cannot run. */
async function cziTile(buffer: ArrayBuffer, options: Record<string, any>) {
	return decodeCziTileWithWasm((await cziFunctions(options)).tile, options.tile, buffer);
}

/**
 * Formats the codec module can finish when the core module reports a codec it
 * does not carry. JPEG 2000 files are absent: the page first splits them
 * across the strip pool, and asks for this decode with `codec` if it cannot.
 * It asks for the JPEGs no browser draws (`jpeg-lossless`) the same way.
 */
const CODEC_FORMATS = new Set(['tiff', 'exr', 'dicom', 'dicom-ranged', 'netcdf', 'netcdf-ranged', 'czi', 'jxr']);
/** The cached source (`sourceCacheKey`) known to need the codec module. */
let codecSourceKey = '';
/** Decodes waiting for the page to hand over the codec module. */
let codecModuleWaiters: Array<() => void> = [];

/** Whether the file starts like a NetCDF-4 one, which only the codec module reads. */
function isHdf5(source: ArrayBuffer): boolean {
	return source.byteLength >= 8 && new DataView(source).getUint32(0) === 0x89484446;
}

/** The Zarr folders opened last: two can be compared side by side. */
const zarrDatasets = new Map<string, ZarrDataset>();

function decodeZarr(buffer: ArrayBuffer, options: Record<string, any>) {
	const key = String(options.key);
	if (typeof options.documents === 'string') {
		zarrDatasets.get(key)?.free();
		zarrDatasets.delete(key);
		zarrDatasets.set(key, new ZarrDataset(options.documents));
		for (const [oldest, dataset] of zarrDatasets) {
			if (zarrDatasets.size <= 2) { break; }
			zarrDatasets.delete(oldest);
			dataset.free();
		}
	}
	const dataset = zarrDatasets.get(key);
	if (!dataset) { throw new Error(NO_ZARR_DOCUMENTS); }
	return options.call === 'describe' ? JSON.parse(dataset.describe(options.request)) : decodeZarrRegionWithWasm(dataset, options, buffer, 'worker');
}

/** The layout or a region of a large JPEG 2000 (`modules/jp2-processor.ts`), whose file the codec module keeps. */
function decodeJp2Scene(buffer: ArrayBuffer, options: Record<string, any>) {
	if (!jp2Source) { jp2Source = { key: options.sourceCacheKey, source: new Jpeg2000Source(new Uint8Array(buffer)) }; }
	const { source } = jp2Source;
	return options.jp2Scene.layout ? { layout: Array.from(source.layout()) } : decodeJpeg2000RegionWithWasm(source, options);
}

async function decodeWithCodecModule(format: string, buffer: ArrayBuffer, options: Record<string, any> = {}): Promise<any> {
	await requireCodecWasm();
	switch (format) {
		case 'tiff': return decodeTiffWasm(buffer, Number(options.pageIndex || 0), options.levelHint, await tiffMetadataBytes(new Uint8Array(buffer)), 'codec');
		case 'exr': return decodeExrWithWasm(codec_decode_exr_channels, buffer, options, 'worker');
		case 'dicom': return decodeDicomWithWasm(codec_decode_dicom_fast, buffer, Number(options.frameIndex || 0), 'worker');
		case 'dicom-ranged': return decodeRangedWithWasm(codec_decode_dicom_ranged, 'dicom', buffer, options, 'worker');
		case 'netcdf': return decodeNetcdfWithWasm(codec_decode_netcdf_fast, buffer, options, 'worker');
		case 'netcdf-ranged': return decodeRangedWithWasm(codec_decode_netcdf_ranged, 'netcdf', buffer, options, 'worker');
		case 'czi': return decodeCziWithWasm(codec_decode_czi_fast, buffer, options, 'worker');
		case 'jxr': return decodeJpegxrWithWasm(decode_jpegxr_fast, buffer, 'worker');
		case 'jp2': return options.jp2Scene ? decodeJp2Scene(buffer, options) : decodeJpeg2000WithWasm(decode_jpeg2000_fast, buffer, 'worker', options);
		case 'zarr': return decodeZarr(buffer, options);
		case 'contents-ranged': return readContentsWithWasm(read_contents_ranged, buffer, options);
		case 'jpeg-lossless': return decodeCodedJpegWithWasm(decode_jpeg_lossless_fast, buffer, 'worker');
		default: throw new Error(`${format} has no codec-module decoder`);
	}
}

/**
 * Decode, and when only a codec of the heavy-codec module is missing, ask the
 * page for that module and finish here, with the source this worker already
 * holds. If the module cannot be had, the missing codec is reported and the
 * page's own fallback takes over; what the module says about the file is final. Only `DecodeWorkerClient` can answer the
 * request; it says so with `suppliesCodec`.
 */
async function decodeAnyCodec(id: number, format: string, source: ArrayBuffer, options: Record<string, any> | undefined, suppliesCodec: boolean): Promise<any> {
	if (options?.codec && (format === 'jp2' || format === 'jpeg-lossless')) { return decodeWithCodecModule(format, source, options); }
	const cacheKey = String(options?.sourceCacheKey || '');
	let missing: unknown;
	const ranged = format.endsWith('-ranged');
	if ((format === 'zarr' || format === 'contents-ranged') && suppliesCodec) {
		missing = new Error(`${format} needs the codec module`);
	} else if (ranged && suppliesCodec && isHdf5(source)) {
		missing = new Error('HDF5 needs the codec module');
	} else if (!cacheKey || codecSourceKey !== cacheKey) {
		try { return await decodeFormat(format, source, options); }
		catch (error) {
			const codec = externalCodecName(error);
			// JPEG XL has a module of its own.
			if (codec === 'JPEG XL' && suppliesCodec && JXL_FORMATS.has(format)) {
				return decodeWithJxlModule(id, format, source, options, error);
			}
			if (!codec || codec === 'JPEG XL' || !suppliesCodec || !CODEC_FORMATS.has(format)) { throw error; }
			if (codec === 'JPEG 2000' && (format === 'dicom' || format === 'dicom-ranged') && options?.jpeg2000SharesMinBytes !== undefined) {
				const frame = dicomJpeg2000Frame(source, options);
				if (frame) { return frame; }
			}
			missing = error;
		}
	}
	try {
		if (!codecWasmCompiled) {
			await new Promise<void>(resolve => {
				codecModuleWaiters.push(resolve);
				self.postMessage({ type: 'need-codec-module', id });
			});
		}
		await requireCodecWasm();
	} catch (error) {
		codecSourceKey = '';
		if (!missing) { return decodeFormat(format, source, options); }
		console.warn('[DecodeWorker] Codec module unavailable:', error);
		throw missing;
	}
	try {
		const result = await decodeWithCodecModule(format, source, options);
		codecSourceKey = cacheKey;
		return result;
	} catch (error) {
		codecSourceKey = '';
		// It may ask for more of the file, which is no verdict.
		if (ranged) { throw error; }
		// Pages or frames of one file may use different codecs.
		if (externalCodecName(error) === 'JPEG XL' && JXL_FORMATS.has(format)) {
			return decodeWithJxlModule(id, format, source, options, error);
		}
		if (externalCodecName(error)) { throw missing ?? error; }
		throw error;
	}
}

/** Containers whose blocks or frames may be JPEG XL. */
const JXL_FORMATS = new Set(['tiff', 'dicom', 'dicom-ranged']);

/** Finish a file that failed with `missing` for want of the JPEG XL module. */
async function decodeWithJxlModule(id: number, format: string, buffer: ArrayBuffer, options: Record<string, any> = {}, missing: unknown): Promise<any> {
	if (!jxlWasmModule) {
		await new Promise<void>(resolve => {
			jxlModuleWaiters.push(resolve);
			self.postMessage({ type: 'need-jxl-module', id });
		});
	}
	try {
		await requireJxlWasm();
	} catch (error) {
		console.warn('[DecodeWorker] JPEG XL module unavailable:', error);
		throw missing;
	}
	switch (format) {
		case 'tiff': return decodeTiffWasm(buffer, Number(options.pageIndex || 0), options.levelHint, await tiffMetadataBytes(new Uint8Array(buffer)), 'jxl');
		case 'dicom': return decodeDicomWithWasm(jxl_decode_dicom_fast, buffer, Number(options.frameIndex || 0), 'worker');
		default: return decodeRangedWithWasm(jxl_decode_dicom_ranged, 'dicom', buffer, options, 'worker');
	}
}

/** A large JPEG 2000 frame for the page to decode in several workers. */
function dicomJpeg2000Frame(source: ArrayBuffer, options: Record<string, any>) {
	const frameIndex = Number(options.frameIndex || 0);
	const minBytes = Number(options.jpeg2000SharesMinBytes);
	const frame = options.rangedOffsets
		? dicom_jpeg2000_frame_ranged(new Uint8Array(source), new Float64Array(options.rangedOffsets), new Uint32Array(options.rangedLengths), options.fileSize, frameIndex, minBytes)
		: dicom_jpeg2000_frame(new Uint8Array(source), frameIndex, minBytes);
	if (!frame) { return null; }
	const jpeg2000Frame = { header: frame.take_header(), codestream: frame.take_codestream(), frameIndex };
	frame.free();
	return { jpeg2000Frame };
}

async function decodeFormat(format: string, buffer: ArrayBuffer, options: Record<string, any> = {}) {
	switch (format) {
		case 'tiff':
			return options.preferParallelTiff
				? decodeTiffSpeculatively(buffer, Number(options.pageIndex || 0), options.rangeFormats)
				: decodeTiff(buffer, Number(options.pageIndex || 0), options.levelHint);
		case 'tiff-region':
			return decodeTiffRegion(buffer, options);
		case 'exr':
			return decodeExr(buffer, options);
		case 'exr-zip-plan':
			return planExrZip(buffer, options);
		case 'npy':
			if (options?.numpyDataset) {
				if (!numpyDataset || numpyDataset.key !== options.sourceCacheKey) {
					numpyDataset?.decoder.free();
					numpyDataset = null;
					if (options.volumeFormat && !isTensorFormat(options.volumeFormat)) {
						const volume = openVolume(buffer, options.sourceCacheKey, options.rawLayout);
						numpyDataset = { key: options.sourceCacheKey, decoder: volume };
						unpackBetweenRequests(numpyDataset, volume);
					} else {
						numpyDataset = { key: options.sourceCacheKey, decoder: new NumpyDataset(new Uint8Array(buffer)) };
					}
				}
				const decoded: any = decodeNumpySelectedWithWasm(json => numpyDataset!.decoder.decode(json), options, 'worker');
				// The dataset keeps a copy of the file in this heap for the next
				// slice, array, layout or component. With none of those to choose
				// there is no next request, so release it and say so.
				const selectors = decoded?.metadata?.selectors;
				if (!options.volumeFormat && Array.isArray(selectors) && selectors.length === 0
					&& (decoded.metadata.arrays?.length ?? 1) <= 1) {
					numpyDataset.decoder.free();
					numpyDataset = null;
					decoded.sourceRetained = false;
				}
				return decoded;
			}
			return decodeNpy(buffer);
		case 'pfm':
			return decodePfm(buffer);
		case 'ppm':
			return decodePpm(buffer, options);
		case 'png16':
			return decodePng16(buffer);
		case 'hdr':
			// A large HDR decodes faster as scanline ranges across the strip
			// pool, which only the page can drive; hand it back untouched.
			if (options?.preferParallelHdr && hdrWorthParallel(buffer)) {
				// Walk the RLE once while the viewer starts. The index is
				// independent of WASM memory and transfers beside the source.
				const started = performance.now();
				const hdrPlan = tiffWasmReady && options.returnSource ? planHdr(new Uint8Array(buffer), hdr_scanline_plan) : null;
				return { deferToParallelHdr: true, hdrPlan,
					decodeTimings: hdrPlan ? [{ name: 'hdr-plan-worker', durationMs: performance.now() - started }] : [] };
			}
			return decodeHdr(buffer);
		case 'jxl':
			return decodeJxl(buffer, options);
		case 'jxr':
			return decodeJxr(buffer);
		case 'jp2':
			return decodeJp2(buffer);
		case 'fits':
			return decodeFits(buffer, options);
		case 'gzip':
			return decodeGzip(buffer);
		case 'dicom':
			return decodeDicom(buffer, Number(options.frameIndex || 0));
		case 'netcdf':
			return decodeNetcdf(buffer, options);
		case 'czi':
			return decodeCzi(buffer, options);
		case 'czi-layout':
			return cziLayout(options);
		case 'czi-attachments':
			await requireWasm('CZI');
			return { attachments: JSON.parse(czi_attachments(new Uint8Array(buffer))) };
		case 'czi-plan':
			return cziPlan(options);
		case 'czi-region':
			return cziRegion(buffer, options);
		case 'czi-tile':
			return cziTile(buffer, options);
		case 'npy-ranged':
			await requireWasm('NumPy');
			return decodeRangedWithWasm(decode_npy_ranged, 'npy', buffer, options, 'worker');
		case 'volume-ranged':
			await requireWasm('volume');
			return decodeRangedWithWasm(isTensorFormat(options.volumeFormat) ? decode_npy_ranged : decode_volume_ranged, 'volume', buffer, options, 'worker');
		case 'camera-raw-ranged':
			await requireWasm('camera raw');
			return JSON.parse(camera_raw_plan_ranged(new Uint8Array(buffer), new Float64Array(options.rangedOffsets), new Uint32Array(options.rangedLengths), options.fileSize));
		case 'nd2-ranged':
			await requireWasm('ND2');
			return decodeRangedWithWasm(decode_nd2_ranged, 'nd2', buffer, options, 'worker');
		case 'fits-ranged':
			await requireWasm('FITS');
			return decodeRangedWithWasm(decode_fits_ranged, 'fits', buffer, options, 'worker');
		case 'dicom-ranged':
			await requireWasm('DICOM');
			return decodeRangedWithWasm(decode_dicom_ranged, 'dicom', buffer, options, 'worker');
		case 'netcdf-ranged':
			await requireWasm('NetCDF');
			return decodeRangedWithWasm(decode_netcdf_ranged, 'netcdf', buffer, options, 'worker');
		case 'lif-ranged':
			await requireWasm('LIF');
			return decodeRangedWithWasm(decode_lif_ranged, 'lif', buffer, options, 'worker');
		case 'nd2':
			return decodeNd2(buffer, options);
		case 'lif':
			return decodeLif(buffer, options);
		case 'tga':
			await requireWasm('TGA');
			return decodeRgbaRasterWithWasm(decode_tga_rgba, 'tga', buffer, 'worker');
		case 'bmp':
			await requireWasm('BMP');
			return decodeRgbaRasterWithWasm(decode_bmp_rgba, 'bmp', buffer, 'worker');
		case 'sgi':
			await requireWasm('SGI RGB');
			return decodeSgiWithWasm(decode_sgi_fast, buffer, 'worker');
		case 'sdt':
			return decodeSdt(buffer, options);
		default:
			throw new DecoderUnavailableError(`Unknown decode format: ${format}`);
	}
}

/**
 * Collect every distinct ArrayBuffer reachable from a decode result so its
 * typed arrays are transferred (zero-copy) instead of structured-cloned.
 */
function collectTransferables(value: any, buffers: Set<ArrayBuffer> = new Set(), depth = 0): ArrayBuffer[] {
	if (value === null || value === undefined || depth > 4) {
		return [...buffers];
	}
	if (value instanceof ArrayBuffer) {
		buffers.add(value);
	} else if (ArrayBuffer.isView(value)) {
		if (value.buffer instanceof ArrayBuffer) {
			buffers.add(value.buffer);
		}
	} else if (Array.isArray(value)) {
		for (const item of value) {
			collectTransferables(item, buffers, depth + 1);
		}
	} else if (typeof value === 'object' && value.constructor === Object) {
		for (const key of Object.keys(value)) {
			collectTransferables(value[key], buffers, depth + 1);
		}
	}
	return [...buffers];
}

/**
 * Bytes of the most recently decoded source, retained for formats that decode
 * one plane per request. A CZI stack re-decodes the same ~100MB file every time
 * the user steps Z, and refetching plus re-transferring it dominates the decode
 * itself. Only one entry is kept, so a different file simply evicts it.
 */
let numpyDataset: { key: string, decoder: NumpyDataset | VolumeDataset } | null = null;
/** The last compressed volume that turned out damaged after its first plane was shown. */
let damagedVolume = '';
/** About 25 ms of work, the longest a request waits for it. */
const UNPACK_STEP_BYTES = 4 * 1024 * 1024;

function openVolume(buffer: ArrayBuffer, key: string, rawLayout?: object): VolumeDataset {
	const volume = new VolumeDataset(new Uint8Array(buffer), rawLayout && JSON.stringify({ rawLayout }));
	if (key === damagedVolume) {
		// The damage is behind the first planes: look there before showing them.
		try {
			while (volume.unpack_more(0xffffffff)) { /* above 4 GB, in parts */ }
		} catch (error) {
			volume.free();
			throw error;
		}
	}
	return volume;
}

/**
 * Unpack the rest of a large compressed volume while no request waits, so
 * that any later plane is there at once.
 */
function unpackBetweenRequests(dataset: { key: string }, volume: VolumeDataset): void {
	setTimeout(() => {
		if (dataset !== numpyDataset) { return; }
		try {
			if (volume.unpack_more(UNPACK_STEP_BYTES)) { unpackBetweenRequests(dataset, volume); }
		} catch {
			// The next request sends the file again and is told what is wrong.
			damagedVolume = dataset.key;
			volume.free();
			numpyDataset = null;
		}
	}, 0);
}
let sourceCache: { key: string, buffer: ArrayBuffer } | null = null;
/** The open SDT file's last block, decompressed for the next time bin or mode. */
let sdtViews: { key: string, decoder: SdtViews } | null = null;
/** The large JPEG 2000 file whose regions are being read. */
let jp2Source: { key: string, source: Jpeg2000Source } | null = null;
let tiffRegionDecoder: { key: string, decoder: TiffRegionDecoder } | null = null;

self.onmessage = async (event: MessageEvent<any>) => {
	const msg = event.data;
	// Set synchronously, before this handler yields: the decode message for the
	// .jxl that prompted it is already queued behind this one.
	if (msg.type === 'jxl-module') {
		// Null when the page could not load it: the waiting decodes then fail.
		jxlWasmModule = msg.jxlModule;
		for (const resolve of jxlModuleWaiters.splice(0)) { resolve(); }
		return;
	}
	if (msg.type === 'codec-module') {
		// Null when the page could not load it: the waiting decodes then fail.
		codecWasmCompiled = msg.codecModule;
		for (const resolve of codecModuleWaiters.splice(0)) { resolve(); }
		return;
	}
	if (msg.type === 'init') {
		tiffWasmInitPromise = initTiffDecoder(msg.tiffWasmModule || msg.tiffWasmBuffer, msg.tiffWasmUrls);
		await tiffWasmInitPromise;
		self.postMessage({ type: 'ready', caps: { tiff: tiffWasmReady, tiffWasm: tiffWasmReady } });
		return;
	}

	const { id, format, buffer, options } = msg;
	const cacheKey = options?.sourceCacheKey ? String(options.sourceCacheKey) : '';
	let servedFromCache = false;
	const memoryBefore = wasmMemoryBytes();
	try {
		let source: ArrayBuffer = buffer;
		if (numpyDataset && (format !== 'npy' || !options?.numpyDataset || numpyDataset.key !== cacheKey || buffer?.byteLength)) {
			numpyDataset.decoder.free();
			numpyDataset = null;
		}
		if (sdtViews && (format !== 'sdt' || sdtViews.key !== cacheKey || buffer?.byteLength)) {
			sdtViews.decoder.free();
			sdtViews = null;
		}
		if (jp2Source && (!options?.jp2Scene || jp2Source.key !== cacheKey || buffer?.byteLength)) {
			jp2Source.source.free();
			jp2Source = null;
		}
		const cachedNumpy = format === 'npy' && options?.numpyDataset && numpyDataset?.key === cacheKey;
		const cachedTiffRegion = format === 'tiff-region'
			&& !!cacheKey
			&& tiffRegionDecoder?.key === cacheKey;
		if (cacheKey && format !== 'tiff-region' && !options?.numpyDataset && !options?.jp2Scene) {
			if (tiffRegionDecoder?.key !== cacheKey) {
				tiffRegionDecoder?.decoder.free();
				tiffRegionDecoder = null;
			}
			if (!source?.byteLength && sourceCache?.key === cacheKey) {
				source = sourceCache.buffer;
				servedFromCache = true;
			} else if (source?.byteLength) {
				sourceCache = { key: cacheKey, buffer: source };
			}
			if (!source?.byteLength) {
				// The caller withheld the bytes expecting a cache that is gone.
				throw new Error('Source bytes are not cached in the decode worker');
			}
		} else if (cacheKey) {
			// TIFF regions, NumPy datasets and JPEG 2000 scenes own their source in WASM. Keeping
			// the transferred ArrayBuffer too would double large-file memory.
			if (options?.numpyDataset && tiffRegionDecoder) {
				tiffRegionDecoder.decoder.free();
				tiffRegionDecoder = null;
			}
			sourceCache = null;
			if (!source?.byteLength && !cachedTiffRegion && !cachedNumpy && !jp2Source) {
				throw new Error('Source bytes are not cached in the decode worker');
			}
		}
		const result = await decodeAnyCodec(id, format, source, options, msg.suppliesCodec === true);
		const transferables = collectTransferables(result);
		// WebAssembly linear memory grows but cannot shrink. Keeping a worker
		// whose heap expanded for a 100-500 MB one-shot raster alive makes the
		// main thread's following WebGL upload contend with that retained heap.
		// Ask the client to retire it after the transfer. Cached multi-plane
		// sources (currently CZI) deliberately keep their worker and source.
		// A request that left nothing cached (a NumPy array with no slices to
		// choose) counts by the file it copied in as well as by its result.
		const keepsSource = !!cacheKey && result?.sourceRetained !== false;
		if (cacheKey && !keepsSource) { sourceCache = null; }
		const largeInput = (buffer?.byteLength ?? 0) >= 64 * 1024 * 1024;
		const retireWorker = !keepsSource && (transferables.some(item => item.byteLength >= 64 * 1024 * 1024)
			|| (!!cacheKey && largeInput));
		// One page of a large multi-page file is a small result, but decoding it
		// copied the whole file into this heap. Release that once the viewer
		// stops asking, so stepping through pages keeps a warm worker.
		const retireWhenIdle = !keepsSource && !retireWorker && largeInput;
		// `sourceCached` tells the caller it may withhold the bytes next time.
		// Decoders that opt in must copy out of the source rather than aliasing
		// it, since the cached buffer outlives the response.
		// `returnSource` hands the caller's untouched input back, so it need not
		// copy the file before transferring it here. A native TIFF view shares
		// the unmodified source, so send both references with a single transfer.
		const returnSource = !!options?.returnSource && !cacheKey && !servedFromCache
			&& buffer?.byteLength > 0 && (format === 'tiff' || !transferables.includes(buffer));
		if (returnSource && !transferables.includes(buffer)) { transferables.push(buffer); }
		self.postMessage({ id, ok: true, result, sourceCached: keepsSource, retireWorker, retireWhenIdle, ...(returnSource ? { sourceBuffer: buffer } : {}) }, transferables);
	} catch (error) {
		const message = failureMessage(error);
		const reason = decodeFailure(error);
		const failure = { id, ok: false, error: message, reason };
		// WASM memory never shrinks. A corrupt header can make a decoder reserve
		// hundreds of MB before it fails; keeping that heap for the life of the
		// worker would cost it for every later file. Retire the worker instead,
		// as after a crash, which can leave the module in a bad state.
		const retireWorker = reason === 'crashed' || wasmMemoryBytes() - memoryBefore >= FAILED_DECODE_RETIRE_BYTES;
		// A failure involving the cache invalidates it: the caller has no bytes
		// of its own to fall back on and must refetch.
		if (cacheKey) {
			numpyDataset?.decoder.free();
			numpyDataset = null;
			sdtViews?.decoder.free();
			sdtViews = null;
			jp2Source?.source.free();
			jp2Source = null;
			sourceCache = null;
			if (tiffRegionDecoder?.key === cacheKey) {
				tiffRegionDecoder.decoder.free();
				tiffRegionDecoder = null;
			}
		}
		try {
			// Never transfer the cached buffer back — the caller did not send it,
			// and detaching it would corrupt an entry another request may hold.
			if (servedFromCache || !buffer?.byteLength) {
				self.postMessage({ ...failure, retireWorker });
			} else {
				self.postMessage({ ...failure, buffer, retireWorker }, [buffer]);
			}
		} catch {
			self.postMessage({ ...failure, retireWorker });
		}
	}
};
