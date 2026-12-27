"use strict";
/**
 * One member of the shared TIFF-strip / EXR-ZIP decode pool.
 *
 * Each instance owns its own WASM module, decodes a contiguous run of units —
 * strips, or whole tile rows — from only that run's compressed bytes, and
 * transfers the samples back. There is no shared memory and no coordination
 * between workers: blocks in a TIFF are independently compressed, so a range is
 * a complete unit of work.
 *
 * The WASM arrives as a precompiled `WebAssembly.Module` from the orchestrator
 * (compiled once, instantiated N times) because this runs from a blob URL and
 * cannot fetch webview-resource URLs itself.
 */
import initTiffWasm, { decode_czi_tile, decode_dicom_from_parts, decode_exr_blocks_selected, decode_fits_ranged, decode_exr_zip_f32_blocks_selected, decode_exr_zip_f32_blocks_stats, decode_hdr_rows, decode_hdr_rgbe_rows, decode_psd_composite_rows, decode_tiff_float_strip_range_stats, decode_tiff_preview_range, decode_tiff_strip_range_raw_stats, decode_jpeg2000_from_parts, jpeg2000_code_block_part } from './wasm/tiff-wasm.js';
import { cropDetailSamples } from './modules/native-tiff.js';
import { orientTiffRange } from './modules/tiff-orientation-range.js';
import { takeTiffExactSamples, type TiffExactSamples } from './modules/tiff-format-utils.js';
import { decodeCziTileWithWasm, decodeDicomFromPartsWithWasm, decodeJpeg2000FromPartsWithWasm, decodeRangedWithWasm } from './modules/wasm-decoders.js';

let ready: Promise<unknown> | null = null;

/**
 * Split an interleaved band into its channel planes, laid out plane after
 * plane in one buffer. Done here, in parallel across the pool, so the main
 * thread only has to `set` each plane's band instead of de-interleaving the
 * whole image in one serial loop.
 */
function splitPlanes<T extends Float32Array | Uint16Array | Uint8Array>(samples: T, channels: number): T {
	const pixels = samples.length / channels;
	const planes = new (samples.constructor as any)(samples.length) as T;
	for (let c = 0; c < channels; c++) {
		const base = c * pixels;
		for (let i = 0, j = c; i < pixels; i++, j += channels) {
			planes[base + i] = samples[j];
		}
	}
	return planes;
}

/** At most this many rows, or about this much output, per WASM call in `decodeExrZipRange`. */
const EXR_CHUNK_ROWS = 64;
const EXR_CHUNK_BYTES = 4 * 1024 * 1024;

/**
 * One worker's EXR ZIP blocks, decoded a few at a time straight into the
 * range's output. Each block is an independent zlib stream, so the samples
 * equal one call over the whole range; but the WASM heap, which never
 * shrinks, holds only a chunk's compressed bytes and samples rather than the
 * whole range's, and no per-call JS copy is left behind as garbage.
 * Several channels come back interleaved as displayed (`selection`).
 */
function decodeExrZipRange(job: any): { samples: Float32Array, min: number, max: number } {
	const blob = new Uint8Array(job.blob);
	const counts = new Uint32Array(job.counts);
	const rows = new Uint32Array(job.rows);
	const width = Number(job.width);
	const kinds = job.selection ? new Uint32Array(job.kinds) : null;
	const selection = job.selection ? new Int32Array(job.selection) : null;
	// All but ZIP16 scanlines decode with the part's header and block rows.
	const header = job.header ? new Uint8Array(job.header) : null;
	const yCoordinates = job.yCoordinates ? new Int32Array(job.yCoordinates) : null;
	if (header && (!selection || !yCoordinates || yCoordinates.length !== counts.length)) { throw new Error('EXR block job without its headers'); }
	// `rows` has one entry per row of tiles, `counts` one per tile.
	const across = counts.length / rows.length;
	if (!Number.isInteger(across)) { throw new Error('EXR block job with an incomplete row of tiles'); }
	const rowValues = width * (selection ? selection.length : 1);
	let totalRows = 0;
	for (const count of rows) { totalRows += count; }
	const samples = new Float32Array(totalRows * rowValues);
	let min = Infinity;
	let max = -Infinity;
	let first = 0;
	let blobAt = 0;
	let rowAt = 0;
	while (first < rows.length) {
		let last = first;
		let chunkBytes = 0;
		let chunkRows = 0;
		do {
			for (let block = last * across; block < (last + 1) * across; block++) { chunkBytes += counts[block]; }
			chunkRows += rows[last];
			last++;
		} while (last < rows.length && chunkRows < EXR_CHUNK_ROWS && chunkRows * rowValues * 4 < EXR_CHUNK_BYTES);
		const part = blob.subarray(blobAt, blobAt + chunkBytes);
		const target = samples.subarray(rowAt * rowValues, (rowAt + chunkRows) * rowValues);
		const decoded = header
			? decode_exr_blocks_selected(header, part, counts.subarray(first * across, last * across), yCoordinates!.subarray(first * across, last * across), width, kinds!, selection!)
			: selection
			? decode_exr_zip_f32_blocks_selected(part, counts.subarray(first, last), rows.subarray(first, last), width, kinds!, selection)
			: decode_exr_zip_f32_blocks_stats(part, counts.subarray(first, last), rows.subarray(first, last), width);
		try {
			const copied = selection
				? decoded.copy_data_into(target)
				: decoded.copy_data_into(new Uint8Array(target.buffer, target.byteOffset, target.byteLength)) / 4;
			if (copied !== target.length) { throw new Error('EXR ZIP chunk decoded to an unexpected size'); }
			if (decoded.min < min) { min = decoded.min; }
			if (decoded.max > max) { max = decoded.max; }
		} finally { decoded.free(); }
		blobAt += chunkBytes;
		rowAt += chunkRows;
		first = last;
	}
	return { samples, min, max };
}

/**
 * One worker's Radiance scanlines, packed as RGBE, decoded a chunk of rows
 * at a time into the range's output (see `decodeExrZipRange`). Scanlines
 * are independent; `rowOffsets` delimits them within the blob.
 */
function decodeHdrRgbeRange(job: any): { samples: Uint8Array, min: number, max: number } {
	const blob = new Uint8Array(job.blob);
	const rowOffsets = new Float64Array(job.rowOffsets);
	const width = Number(job.width);
	const rows = Number(job.rows);
	if (rowOffsets.length !== rows + 1 || rowOffsets[rows] !== blob.length) { throw new Error('Invalid HDR row offsets'); }
	const rowBytes = width * 4;
	const chunkRows = Math.max(1, Math.min(EXR_CHUNK_ROWS, Math.floor(EXR_CHUNK_BYTES / rowBytes)));
	const samples = new Uint8Array(rows * rowBytes);
	let min = Infinity;
	let max = -Infinity;
	for (let first = 0; first < rows; first += chunkRows) {
		const last = Math.min(rows, first + chunkRows);
		const decoded = decode_hdr_rgbe_rows(blob.subarray(rowOffsets[first], rowOffsets[last]), width, last - first);
		try {
			const copied = decoded.copy_data_into(samples.subarray(first * rowBytes, last * rowBytes));
			if (copied !== (last - first) * rowBytes) { throw new Error('HDR chunk decoded to an unexpected size'); }
			if (decoded.min < min) { min = decoded.min; }
			if (decoded.max > max) { max = decoded.max; }
		} finally { decoded.free(); }
	}
	return { samples, min, max };
}

/** Attach channel planes when the orchestrator asked for them and they can be placed by band. */
function withPlanes(oriented: { samples: any, transposed: boolean }, job: any): { message: Record<string, unknown>, transfer: ArrayBuffer[] } {
	const channels = job.outputChannels || job.channels;
	const transfer: ArrayBuffer[] = [oriented.samples.buffer];
	if (!job.planes || channels < 2 || oriented.transposed) {
		return { message: oriented, transfer };
	}
	const planes = splitPlanes(oriented.samples, channels);
	transfer.push(planes.buffer);
	return { message: { ...oriented, planes }, transfer };
}

// The pool already packed these strips into an aligned, transferable buffer.
// Require exact per-strip lengths so padding or a short strip still reaches Rust.
function packedFloatStripView(job: any): Float32Array | null {
	if (!job.raw || job.compression !== 1 || job.predictor !== 1 || !job.littleEndian
		|| job.sampleFormat !== 3 || job.bitsPerSample !== 32 || job.channels !== 1
		|| job.tileWidth || job.planarConfiguration !== 1 || job.orientation !== 1
		|| job.photometricInterpretation !== 1 || new Uint8Array(Uint16Array.of(1).buffer)[0] !== 1) {
		return null;
	}
	const counts = new Uint32Array(job.counts);
	let length = 0;
	for (let i = 0; i < counts.length; i++) {
		const rows = Math.min(job.rowsPerStrip, job.height - (job.firstStrip + i) * job.rowsPerStrip);
		if (rows <= 0 || counts[i] !== rows * job.width * 4) { return null; }
		length += counts[i];
	}
	return length === job.blob.byteLength ? new Float32Array(job.blob) : null;
}

/** Render regions use a float carrier, exact for unsigned 8/16-bit samples. */
function sendDetail(job: any, samples: Float32Array | Uint8Array | Uint16Array, started: number) {
	const result = cropDetailSamples(samples, job.width, job.crop, job.outputChannels || job.channels || 1);
	(self as any).postMessage({ id: job.id, samples: result, ms: performance.now() - started }, [result.buffer]);
}

self.onmessage = async (event: MessageEvent) => {
	const message = event.data as any;

	if (message?.type === 'init') {
		try {
			ready = initTiffWasm({ module_or_path: message.tiffWasmModule || message.tiffWasmBuffer });
			await ready;
			(self as any).postMessage({ type: 'ready' });
		} catch (error) {
			(self as any).postMessage({ type: 'ready', error: String((error as Error)?.message || error) });
		}
		return;
	}

	const job = message;
	try {
		await ready;
		const started = performance.now();
		if (job.kind === 'tiff-preview') {
			const decoded = decode_tiff_preview_range(
				new Uint8Array(job.blob), new Uint32Array(job.counts), job.firstStrip,
				job.width, job.height, job.channels, job.bitsPerSample, job.compression, job.rowsPerStrip,
				job.predictor, job.sampleFormat, job.littleEndian, job.planarConfiguration || 1, job.orientation || 1,
				job.tileWidth || 0, job.tileLength || 0, job.blocksAcross || 1, job.lercAdditionalCompression || 0,
				job.photometricInterpretation || 1, job.reduction,
			);
			const min = decoded.min;
			const max = decoded.max;
			const samples = decoded.take_data();
			decoded.free();
			(self as any).postMessage({ id: job.id, samples, min, max, ms: performance.now() - started }, [samples.buffer]);
			return;
		}
		if (job.kind === 'jp2-blocks') {
			// This worker's share of a JPEG 2000's code blocks (codec module only).
			const coefficients = jpeg2000_code_block_part(new Uint8Array(job.blob), job.part, job.parts, job.view, job.reduction);
			(self as any).postMessage({ id: job.id, coefficients, ms: performance.now() - started }, [coefficients.buffer]);
			return;
		}
		if (job.kind === 'jp2-finish') {
			// The wavelet, colour and output stages over every share. Here rather
			// than on the page: their WASM heap (~19 bytes per sample) never
			// shrinks, and this worker is terminated after the image is done.
			const parts = (job.parts as ArrayBuffer[]).map(part => new Float32Array(part));
			const lengths = Uint32Array.from(parts, part => part.length);
			const coefficients = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
			for (let i = 0, offset = 0; i < parts.length; offset += parts[i++].length) { coefficients.set(parts[i], offset); }
			parts.length = 0;
			const decoded = job.dicom
				? decodeDicomFromPartsWithWasm(decode_dicom_from_parts, job.dicom, job.blob, coefficients, lengths, 'worker', started)
				: decodeJpeg2000FromPartsWithWasm(decode_jpeg2000_from_parts, job.blob, coefficients, lengths, 'worker', started, job.view, job.reduction);
			(self as any).postMessage({ id: job.id, decoded, ms: performance.now() - started },
				[decoded.data.buffer, ...(decoded.exactData ? [decoded.exactData.buffer] : [])]);
			return;
		}
		if (job.kind === 'fits-band') {
			// Some tile rows of a compressed FITS picture (fits-bands.ts), or
			// the ranges of the file they still need, as an error.
			const decoded = decodeRangedWithWasm(decode_fits_ranged, 'fits', job.blob, job.options, 'worker');
			const transfer = [decoded.data.buffer, ...(decoded.exactData ? [decoded.exactData.buffer] : [])];
			(self as any).postMessage({ id: job.id, decoded, ms: performance.now() - started }, transfer);
			return;
		}
		if (job.kind === 'czi-tile') {
			const tile = decodeCziTileWithWasm(decode_czi_tile, job.optionsJson, job.blob);
			(self as any).postMessage({ id: job.id, tile, ms: performance.now() - started }, [tile.samples.buffer]);
			return;
		}
		if (job.kind === 'hdr-rows' && job.packed && job.rowOffsets) {
			const { samples, min, max } = decodeHdrRgbeRange(job);
			(self as any).postMessage({ id: job.id, samples, min, max, ms: performance.now() - started }, [samples.buffer]);
			return;
		}
		if (job.kind === 'hdr-rows') {
			const blob = new Uint8Array(job.blob);
			const packed = job.packed ? decode_hdr_rgbe_rows(blob, job.width, job.rows) : null;
			try {
				const samples = packed ? packed.take_data() : decode_hdr_rows(blob, job.width, job.rows);
				(self as any).postMessage({
					id: job.id, samples, min: packed?.min, max: packed?.max, ms: performance.now() - started,
				}, [samples.buffer]);
			} finally { packed?.free(); }
			return;
		}
		if (job.kind === 'psd-rows') {
			const rgba = decode_psd_composite_rows(
				new Uint8Array(job.blob), new Uint32Array(job.counts), job.width, job.rows,
				new Uint8Array(job.targets), job.compression, job.globalAlpha, job.grayscale, job.lab === true, job.depth, true,
			);
			(self as any).postMessage({ id: job.id, rgba, ms: performance.now() - started }, [rgba.buffer]);
			return;
		}
		if (job.kind === 'exr-zip') {
			const { samples, min, max } = decodeExrZipRange(job);
			(self as any).postMessage({ id: job.id, samples, min, max, ms: performance.now() - started }, [samples.buffer]);
			return;
		}
		// `raw` asks for native little-endian sample bytes, which the caller
		// wraps in the carrier its pipeline wants (Uint8/Uint16/Float32) with no
		// conversion. Half floats and >16-bit integers still need widening, so
		// those keep the f32 path.
		const packed = packedFloatStripView(job);
		if (packed && job.crop) { return sendDetail(job, packed, started); }
		if (job.raw && !packed) {
			const outputChannels = job.outputChannels || job.channels;
			// Rust splits the planes before orientation, so it can only do so
			// for an image that needs none; the others are split after orienting.
			const rustPlanes = !!job.planes && outputChannels > 1 && (job.orientation || 1) === 1;
			const decoded = decode_tiff_strip_range_raw_stats(
				new Uint8Array(job.blob),
				new Uint32Array(job.counts),
				job.firstStrip,
				job.width,
				job.height,
				job.channels,
				job.bitsPerSample,
				job.compression,
				job.rowsPerStrip,
				job.predictor,
				job.sampleFormat,
				job.littleEndian,
				job.planarConfiguration || 1,
				job.orientation || 1,
				job.tileWidth || 0,
				job.tileLength || 0,
				job.blocksAcross || 1,
				job.lercAdditionalCompression || 0,
				job.photometricInterpretation || 1,
				rustPlanes ? outputChannels : 0,
			);
			// The min/max scan runs in Rust while the samples are still hot; it
			// is the same scan as the JavaScript fallback below.
			const hasRange = decoded.has_range;
			let rmin = decoded.min;
			let rmax = decoded.max;
			const bytes = decoded.take_data();
			const planeBytes = rustPlanes ? decoded.take_planes() : null;
			decoded.free();
			const asCarrier = (raw: Uint8Array) => job.bitsPerSample === 8
				? raw
				: job.sampleFormat === 3
					? new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4)
					: new Uint16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
			const view = asCarrier(bytes);
			if (job.crop) { return sendDetail(job, view, started); }
			if (!hasRange) {
				rmin = Infinity;
				rmax = -Infinity;
				let nonFinite = false;
				for (let i = 0; i < view.length; i++) {
					const value = view[i];
					if (value < rmin) { rmin = value; }
					if (value > rmax) { rmax = value; }
					if (value !== value) { nonFinite = true; }
				}
				if (nonFinite || !Number.isFinite(rmin) || !Number.isFinite(rmax)) {
					rmin = Infinity; rmax = -Infinity;
					for (let i = 0; i < view.length; i++) {
						const value = view[i];
						if (Number.isFinite(value)) {
							if (value < rmin) { rmin = value; }
							if (value > rmax) { rmax = value; }
						}
					}
				}
			}
			const oriented = orientTiffRange(view, job.width, job.height, job.outputChannels || job.channels,
				job.firstStrip * job.rowsPerStrip, job.orientation || 1);
			const { message, transfer } = planeBytes
				? { message: { ...oriented, planes: asCarrier(planeBytes) }, transfer: [oriented.samples.buffer, planeBytes.buffer] }
				: withPlanes(oriented, job);
			(self as any).postMessage({ id: job.id, ...message, min: rmin, max: rmax, ms: performance.now() - started },
				transfer);
			return;
		}
		// Min/max over this range only; the orchestrator combines them. Converted
		// ranges get finite extrema from Rust alongside the samples; the packed
		// view lives outside WASM memory, so it keeps the JS scan.
		let samples: Float32Array;
		let exact: TiffExactSamples | undefined;
		let min = Infinity;
		let max = -Infinity;
		if (packed) {
			samples = packed;
			for (let i = 0; i < samples.length; i++) {
				const value = samples[i];
				if (value < min && value !== -Infinity) { min = value; }
				if (value > max && value !== Infinity) { max = value; }
			}
		} else {
			const converted = decode_tiff_float_strip_range_stats(
				new Uint8Array(job.blob),
				new Uint32Array(job.counts),
				job.firstStrip,
				job.width,
				job.height,
				job.channels,
				job.bitsPerSample,
				job.compression,
				job.rowsPerStrip,
				job.predictor,
				job.sampleFormat,
				job.littleEndian,
				job.planarConfiguration || 1,
				job.orientation || 1,
				job.tileWidth || 0,
				job.tileLength || 0,
				job.blocksAcross || 1,
				job.lercAdditionalCompression || 0,
				job.photometricInterpretation || 1,
			);
			try {
				min = converted.min;
				max = converted.max;
				samples = converted.take_data();
				// int32/uint32/float64 samples f32 rounds, kept for readouts.
				exact = takeTiffExactSamples(converted, job.sampleFormat);
			} finally { converted.free(); }
		}
		const oriented = orientTiffRange(samples, job.width, job.height, job.outputChannels || job.channels,
			job.firstStrip * job.rowsPerStrip, job.orientation || 1);
		const { message, transfer } = withPlanes(oriented, job);
		if (exact) {
			const orientedExact = orientTiffRange(exact, job.width, job.height, job.outputChannels || job.channels,
				job.firstStrip * job.rowsPerStrip, job.orientation || 1).samples;
			message.exact = orientedExact;
			transfer.push(orientedExact.buffer as ArrayBuffer);
		}
		(self as any).postMessage({ id: job.id, ...message, min, max, ms: performance.now() - started },
			transfer);
	} catch (error) {
		(self as any).postMessage({ id: job.id, error: String((error as Error)?.message || error) });
	} finally {
		// The job's compressed bytes are spent; a reply that reused them has
		// already moved them out. Freed now, not at this worker's next collection.
		releaseArrayBuffer(job?.blob);
	}
};

function releaseArrayBuffer(buffer: unknown): void {
	if (buffer instanceof ArrayBuffer && !(buffer as any).detached && buffer.byteLength > 0) {
		(buffer as any).transfer?.(0);
	}
}
