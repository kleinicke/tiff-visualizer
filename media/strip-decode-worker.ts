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
import initTiffWasm, { decode_czi_region, decode_exr_zip_f32_blocks_selected, decode_exr_zip_f32_blocks_stats, decode_hdr_rows, decode_hdr_rgbe_rows, decode_psd_composite_rows, decode_tiff_float_strip_range, decode_tiff_preview_range, decode_tiff_strip_range_raw_stats } from './wasm/tiff-wasm.js';
import { orientTiffRange } from './modules/tiff-orientation-range.js';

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
	const { x, y, width, height } = job.crop;
	if (x + width > job.width || (y + height) * job.width > samples.length) {
		throw new Error('TIFF detail crop exceeds decoded block');
	}
	let result = samples;
	if (!(samples instanceof Float32Array) || width !== job.width || width * height !== samples.length) {
		result = new Float32Array(width * height);
		for (let row = 0; row < height; row++) {
			const start = (y + row) * job.width + x;
			result.set(samples.subarray(start, start + width), row * width);
		}
	}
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
		if (job.kind === 'czi-tile') {
			// One CZI subblock into the output pixels it covers (czi-source.ts merges).
			const decoded = decode_czi_region(new Uint8Array(job.directory), job.optionsJson,
				new Uint8Array(job.blob), Uint32Array.of(0));
			const width = decoded.width;
			const height = decoded.height;
			const channels = decoded.channels;
			const samples = decoded.take_data_as_f32();
			decoded.free();
			(self as any).postMessage({ id: job.id, samples, width, height, channels, ms: performance.now() - started }, [samples.buffer]);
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
				new Uint8Array(job.targets), job.compression, job.globalAlpha, job.grayscale,
			);
			(self as any).postMessage({ id: job.id, rgba, ms: performance.now() - started }, [rgba.buffer]);
			return;
		}
		if (job.kind === 'exr-zip' && job.selection) {
			// Several channels: the displayed ones interleaved, and their range.
			const decoded = decode_exr_zip_f32_blocks_selected(
				new Uint8Array(job.blob), new Uint32Array(job.counts), new Uint32Array(job.rows),
				job.width, new Uint32Array(job.kinds), new Int32Array(job.selection),
			);
			const min = decoded.min;
			const max = decoded.max;
			const samples = decoded.take_data();
			decoded.free();
			(self as any).postMessage({ id: job.id, samples, min, max, ms: performance.now() - started }, [samples.buffer]);
			return;
		}
		if (job.kind === 'exr-zip') {
			// Decoded and scanned for its finite min/max in Rust, while hot.
			const decoded = decode_exr_zip_f32_blocks_stats(
				new Uint8Array(job.blob),
				new Uint32Array(job.counts),
				new Uint32Array(job.rows),
				job.width,
			);
			const min = decoded.min;
			const max = decoded.max;
			const bytes = decoded.take_data();
			decoded.free();
			const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
			(self as any).postMessage(
				{ id: job.id, samples, min, max, ms: performance.now() - started },
				[bytes.buffer],
			);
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
		const samples = packed ?? decode_tiff_float_strip_range(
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
		// Min/max over this range only; the orchestrator combines them. Doing it
		// here keeps the stats pass parallel and off the main thread.
		let min = Infinity;
		let max = -Infinity;
		for (let i = 0; i < samples.length; i++) {
			const value = samples[i];
			if (value < min && value !== -Infinity) { min = value; }
			if (value > max && value !== Infinity) { max = value; }
		}
		const oriented = orientTiffRange(samples, job.width, job.height, job.outputChannels || job.channels,
			job.firstStrip * job.rowsPerStrip, job.orientation || 1);
		const { message, transfer } = withPlanes(oriented, job);
		(self as any).postMessage({ id: job.id, ...message, min, max, ms: performance.now() - started },
			transfer);
	} catch (error) {
		(self as any).postMessage({ id: job.id, error: String((error as Error)?.message || error) });
	}
};
