"use strict";

/**
 * Re-decode a file whose codec the core WebAssembly module does not carry.
 *
 * The core reports such a codec with an `[external-codec:NAME]` error while
 * reading the file's header, before any pixel work. Only that error reaches
 * here: any other failure is a real decode failure, and retrying it would
 * download a couple of megabytes to fail the same way.
 *
 * This is the MAIN-THREAD fallback. The decode worker normally finishes such
 * a file itself: it asks the page for the compiled module and decodes with the
 * source it already holds (`decodeAnyCodec` in `decode-worker.ts`). Only when
 * no worker is available, or its attempt fails, does the file reach this code,
 * whose glue lives in a code-split chunk fetched alongside the module.
 *
 * The formats listed are exactly the containers that can carry a heavy codec:
 *
 *   TIFF   JPEG 2000 (34712, 33003-5), JPEG XR (34934, 22610), LERC (34887),
 *          LZMA (34925), WebP (50001, 34927), lossless and 12-bit JPEG (7)
 *   DICOM  JPEG 2000 (.4.90/.91), JPEG-LS (.4.80/.81), lossless JPEG (.4.57/.70),
 *          12-bit JPEG Extended (.4.51)
 *   CZI    JPEG XR subblocks
 *   JXR    the standalone file, which IS a JPEG XR codestream
 *   JP2    the standalone file, which IS a JPEG 2000 codestream
 *   NetCDF NetCDF-4, which is HDF5 underneath (classic CDF files never need it)
 *   EXR    HTJ2K chunks (OpenEXR 3.4+), retried by `ExrProcessor` itself
 *
 * Everything else — PNG, HDR, NumPy, NetPBM, PFM, FITS, ND2, LIF
 * — has no codec outside the core, so a failure there is never retried.
 */

import type { CodecModule } from './codec-wasm-wrapper.js';
import {
	decodeCziWithWasm,
	decodeDicomWithWasm,
	decodeExrWithWasm,
	decodeJpeg2000WithWasm,
	decodeJpegxrWithWasm,
	decodeNetcdfWithWasm,
} from './wasm-decoders.js';
import type { DecodeContext } from './wasm-decoders.js';

/** Formats whose decode can be retried in the codec module. */
export const CODEC_FALLBACK_FORMATS: ReadonlySet<string> =
	new Set(['tiff', 'dicom', 'czi', 'jxr', 'jp2', 'netcdf', 'exr']);

/**
 * Decode `format` with the already-initialized codec module.
 *
 * TIFF is not handled here: `TiffWasmProcessor.decode` retries itself with the
 * codec module's exports, because it also builds tags and reports timings,
 * none of which should exist twice.
 */
export function decodeNonTiffWithCodecModule(
	wasm: CodecModule,
	format: string,
	buffer: ArrayBuffer,
	options: Record<string, any>,
	context: DecodeContext,
) {
	switch (format) {
		case 'dicom':
			return decodeDicomWithWasm(
				wasm.decode_dicom_fast, buffer, Number(options?.frameIndex || 0), context);
		case 'czi':
			return decodeCziWithWasm(wasm.decode_czi_fast, buffer, options || {}, context);
		case 'jxr':
			return decodeJpegxrWithWasm(wasm.decode_jpegxr_fast, buffer, context);
		case 'jp2':
			return decodeJpeg2000WithWasm(wasm.decode_jpeg2000_fast, buffer, context, options);
		case 'netcdf':
			return decodeNetcdfWithWasm(wasm.decode_netcdf_fast, buffer, options || {}, context);
		case 'exr':
			return decodeExrWithWasm(wasm.decode_exr_channels, buffer, options || {}, context);
		default:
			throw new Error(`${format} has no codec-module decoder`);
	}
}
