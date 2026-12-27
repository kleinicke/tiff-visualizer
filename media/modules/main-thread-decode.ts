"use strict";
/**
 * Main-thread Rust/WASM decode path for the formats that have no
 * TypeScript parser: EXR, HDR, TGA, PFM, NetPBM, NPY/NPZ, FITS, NetCDF, DICOM, CZI, ND2, LIF and SDT.
 *
 * `DecodeWorkerClient.decodeWithFallback` runs these when the decode worker is
 * unavailable or its response is not ok. That used to be where the TypeScript
 * parsers lived; now the same Rust code runs, just on this thread, so there is
 * still exactly ONE implementation of every decoder.
 *
 * The wasm module comes from `tiff-wasm-wrapper.ts`'s cached `initWasm()` —
 * the same instance the TIFF path already uses — and the result assembly comes
 * from `wasm-decoders.ts`, shared verbatim with the worker. Nothing here is a
 * second implementation of anything.
 *
 * This module is imported ONLY by the format processors, never by
 * `decode-worker.ts`: the worker has its own init and must not pull the
 * wrapper (and its geotiff.js dependencies) into the worker bundle.
 */
import { initWasm } from './tiff-wasm-wrapper.js';
import { initJxlDecoder } from './jxl-wasm-wrapper.js';
import { isTensorFormat } from './format-registry.js';
import {
	decodeHdrWithWasm,
	decodeIconWithWasm, decodeRgbaRasterWithWasm,
	decodeSgiWithWasm,
	decodeCziWithWasm,
	decodeLifWithWasm,
	decodeNd2WithWasm,
	decodeSdtWithWasm,
	decodeDicomWithWasm,
	decodeExrWithWasm,
	decodeFitsWithWasm,
	decodeJpegxrWithWasm,
	decodeJpeg2000WithWasm,
	jpeg2000View,
	decodeJxlWithWasm,
	decodeNetcdfWithWasm,
	decodeNpyWithWasm,
	decodeNumpySelectedWithWasm,
	decodePfmWithWasm,
	decodePpmWithWasm,
} from './wasm-decoders.js';

/**
 * `initWasm()` resolves to null when the module fails to load. These formats
 * have no other decoder, so that is a hard error with an actionable message
 * rather than a silent degradation.
 */
export async function requireWasm(format: string): Promise<any> {
	const wasm = await initWasm();
	if (!wasm) {
		throw new Error(
			`Cannot decode ${format}: the Rust/WASM decoder failed to load. ` +
			`${format} is decoded exclusively by WebAssembly in this extension.`);
	}
	return wasm;
}

export async function decodePfmLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	const wasm = await requireWasm('PFM');
	return decodePfmWithWasm(wasm.decode_pfm_display_fast, buffer, 'main', options.topDown !== false);
}

export async function decodeHdrLocal(buffer: ArrayBuffer) {
	const wasm = await requireWasm('HDR');
	return decodeHdrWithWasm(wasm.decode_hdr_fast, buffer, 'main');
}

export async function decodeTgaLocal(buffer: ArrayBuffer) {
	const wasm = await requireWasm('TGA');
	return decodeRgbaRasterWithWasm(wasm.decode_tga_rgba, 'tga', buffer, 'main');
}

export async function decodeBmpLocal(buffer: ArrayBuffer) {
	const wasm = await requireWasm('BMP');
	return decodeRgbaRasterWithWasm(wasm.decode_bmp_rgba, 'bmp', buffer, 'main');
}

/** One picture of an icon or cursor file, the largest without `picture`. */
export async function decodeIconLocal(buffer: ArrayBuffer, picture?: number) {
	const wasm = await requireWasm('ICO');
	return decodeIconWithWasm(wasm.decode_icon, buffer, picture, 'main');
}

/** HTJ2K files need the codec module, which `withCodecFallback` loads. */
export async function decodeExrLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	return withCodecFallback('exr', buffer, options, async () => {
		if (options.externalCodec) { throw new Error(`[external-codec:${options.externalCodec}]`); }
		const wasm = await requireWasm('EXR');
		return decodeExrWithWasm(wasm.decode_exr_channels, buffer, options, 'main');
	});
}

export async function decodePpmLocal(buffer: ArrayBuffer, options: { band?: number } = {}) {
	const wasm = await requireWasm('NetPBM');
	return decodePpmWithWasm(wasm.decode_ppm_display_fast, buffer, 'main', options);
}

export async function decodeNpyLocal(buffer: ArrayBuffer) {
	const wasm = await requireWasm('NPY');
	return decodeNpyWithWasm(wasm.decode_npy_display_fast, buffer, 'main');
}

/**
 * JPEG XL. This one does NOT go through `requireWasm`: its decoder is a
 * separate module (see `jxl-wasm-wrapper.ts`), initialized on first use.
 */
export async function decodeJxlLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	const wasm = await initJxlDecoder();
	return decodeJxlWithWasm(wasm.decode_jxl_plane, buffer, 'main', options);
}

/**
 * Run `attempt`, and if it fails only because the core module lacks a codec,
 * run it again against the matching lazy codec module.
 *
 * The `[external-codec:…]` check is what keeps this cheap: any other failure
 * propagates untouched rather than downloading another module to fail the
 * same way.
 */
async function withCodecFallback<T>(
	format: string,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	attempt: () => Promise<T>,
): Promise<T> {
	try {
		return await attempt();
	} catch (error) {
		// Imported dynamically, and with a literal specifier so esbuild can
		// resolve it at build time: this keeps the codec module's wasm-pack
		// glue in a chunk of its own. A static import merges it into the chunk
		// the NumPy, PFM and NetPBM processors share, and those formats have no
		// heavy codec to decode.
		const { externalCodecName, initCodecDecoder } = await import('./codec-wasm-wrapper.js');
		const { decodeNonTiffWithCodecModule } = await import('./codec-fallback.js');
		const codec = externalCodecName(error);
		if (!codec) { throw error; }
		if (codec === 'JPEG XL' && format === 'dicom') {
			const { initJxlDecoder } = await import('./jxl-wasm-wrapper.js');
			const wasm = await initJxlDecoder();
			return decodeDicomWithWasm(
				wasm.decode_dicom_fast, buffer, Number(options.frameIndex || 0), 'main') as T;
		}
		const wasm = await initCodecDecoder();
		return decodeNonTiffWithCodecModule(wasm, format, buffer, options, 'main') as T;
	}
}

/**
 * Standalone JPEG XR. The decoder lives ONLY in the heavy-codec module — a
 * `.jxr` file is a JPEG XR codestream and nothing else, so there is no attempt
 * to make first.
 */
export async function decodeJxrLocal(buffer: ArrayBuffer) {
	const { initCodecDecoder } = await import('./codec-wasm-wrapper.js');
	const wasm = await initCodecDecoder();
	return decodeJpegxrWithWasm(wasm.decode_jpegxr_fast, buffer, 'main');
}

/**
 * Standalone JPEG 2000. Like `.jxr` above, the decoder lives ONLY in the
 * heavy-codec module — a `.jp2` is a JPEG 2000 codestream and nothing else —
 * so there is no core attempt to make first.
 */
export async function decodeJp2Local(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	const { initCodecDecoder } = await import('./codec-wasm-wrapper.js');
	const { decodeJpeg2000BlocksParallel } = await import('./strip-parallel-decode.js');
	const startedAt = performance.now();
	const parallel = await decodeJpeg2000BlocksParallel(buffer, { view: jpeg2000View(options), signal: options.signal });
	if (parallel) {
		const { decoded } = parallel;
		decoded.decodeTimings = [
			{ name: 'decode-jp2-rust', durationMs: performance.now() - startedAt },
			{ name: `decode-jp2-blocks-${parallel.workers}-workers`, durationMs: performance.now() - startedAt - parallel.finishMs },
			{ name: 'decode-jp2-slowest-worker', durationMs: parallel.slowestWorkerMs },
			{ name: 'decode-jp2-finish-worker', durationMs: parallel.finishMs },
		];
		return decoded as ReturnType<typeof decodeJpeg2000WithWasm>;
	}
	// Too small to split, or the pool failed: one call, in the decode worker
	// when there is one.
	const response = await options.decodeInWorker?.(buffer);
	if (response?.ok) { return response.result as ReturnType<typeof decodeJpeg2000WithWasm>; }
	if (response && (response.reason || !response.buffer?.byteLength)) { throw new Error(response.error); }
	const wasm = await initCodecDecoder();
	return decodeJpeg2000WithWasm(wasm.decode_jpeg2000_fast, response?.buffer ?? buffer, 'main', options);
}

export async function decodeFitsLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	const wasm = await requireWasm('FITS');
	return decodeFitsWithWasm(wasm.decode_fits_plane, buffer, options, 'main');
}

/** Classic CDF in the core module; NetCDF-4 (HDF5) retries in the codec module. */
export async function decodeNetcdfLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	return withCodecFallback('netcdf', buffer, options, async () => {
		const wasm = await requireWasm('NetCDF');
		return decodeNetcdfWithWasm(wasm.decode_netcdf_fast, buffer, options, 'main');
	});
}

export async function decodeDicomLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	return withCodecFallback('dicom', buffer, options, () => decodeDicomCore(buffer, options));
}

/** Every DICOM data element as JSON (`formats/dicom_tags.rs`). */
export async function dicomTagsLocal(bytes: Uint8Array): Promise<string> {
	const wasm = await requireWasm('DICOM');
	return wasm.dicom_tags(bytes);
}

/** One row of `dicomTagsLocal`'s listing with its value in full. */
export async function dicomTagValueLocal(bytes: Uint8Array, index: number): Promise<string> {
	const wasm = await requireWasm('DICOM');
	return wasm.dicom_tag_value(bytes, index);
}

async function decodeDicomCore(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	const wasm = await requireWasm('DICOM');
	return decodeDicomWithWasm(wasm.decode_dicom_fast, buffer, Number(options.frameIndex || 0), 'main');
}

export async function decodeNd2Local(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	const wasm = await requireWasm('ND2');
	return decodeNd2WithWasm(wasm.decode_nd2_fast, buffer, options, 'main');
}

export async function decodeLifLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	const wasm = await requireWasm('LIF');
	return decodeLifWithWasm(wasm.decode_lif_fast, buffer, options, 'main');
}

export async function decodeSdtLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	const wasm = await requireWasm('SDT');
	if (options.curveSpans) {
		const views = new wasm.SdtViews();
		try { return { curve: views.curve(new Uint8Array(buffer), JSON.stringify({ indices: options.indices }), options.curveSpans) } as any; } finally { views.free(); }
	}
	return decodeSdtWithWasm(wasm.decode_sdt_fast, buffer, options, 'main');
}

export async function decodeCziLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
	return withCodecFallback('czi', buffer, options, async () => {
		const wasm = await requireWasm('CZI');
		return decodeCziWithWasm(wasm.decode_czi_fast, buffer, options, 'main');
	});
}

export async function decodeSgiLocal(buffer: ArrayBuffer) {
	const wasm = await requireWasm('SGI RGB');
	return decodeSgiWithWasm(wasm.decode_sgi_fast, buffer, 'main');
}

export async function decodeNumpySelectedLocal(buffer: ArrayBuffer, options: Record<string, any> = {}) {
    const wasm = await requireWasm('NumPy');
    if (options.volumeFormat && !isTensorFormat(options.volumeFormat)) {
        const dataset = new wasm.VolumeDataset(new Uint8Array(buffer), options.rawLayout && JSON.stringify({ rawLayout: options.rawLayout }));
        try {
            // All of a compressed volume, so that damage anywhere is reported.
            while (dataset.unpack_more(0xffffffff)) { /* above 4 GB, in parts */ }
            return decodeNumpySelectedWithWasm(json => dataset.decode(json), options, 'main');
        } finally { dataset.free(); }
    }
    return decodeNumpySelectedWithWasm(json => wasm.decode_numpy_selected(new Uint8Array(buffer), json), options, 'main');
}
