"use strict";

import { releaseBuffer } from './release-buffer.js';
import type { TiffExactSamples } from './tiff-format-utils.js';
import { sharedTiffModule } from './shared-tiff-module.js';
/**
 * Parallel TIFF decoding across a pool of workers, one range of units each.
 *
 * Blocks in a TIFF are compressed independently, so a contiguous run of them is
 * a self-contained unit of work. A UNIT here is one strip, or one whole tile
 * ROW: both are full-width bands of the image, so a worker's output drops into
 * the assembled image at a single offset. (A single tile would not qualify —
 * it covers only part of each row it touches.)
 *
 * `tiff_float_strip_plan` reports the layout from the IFD alone; this module
 * slices the file per worker so each one receives ONLY its own units'
 * compressed bytes (total bytes crossing the worker boundary is one file's
 * worth, not one copy per worker), then assembles the returned samples.
 *
 * Eligibility is decided in Rust: the plan is returned only for byte-aligned
 * layouts with predictor 1/2/3 and a supported block codec. Separate planes
 * are grouped into spatial bands in the plan. Orientation is fused into each
 * worker result, and common 8-bit CMYK is converted per range by the same Rust
 * routine as the whole-image path. Palette and CFA remain on that normal path.
 *
 * Falls back to `null` for anything it cannot handle; the caller then uses the
 * ordinary single-worker path.
 */
import { planHdr, type HdrPlan } from './hdr-plan.js';
import { cropDetailSamples, isPackedTiffRgb, nativeTiffLayout, nativeTiffRaster, previewCarrier, sampleRawPreview } from './native-tiff.js';
import type { TiffPageSource } from './ranged-tiff.js';
import { tiffFirstIfdPrefix, tiffMetadataBytes, type TiffImageStream } from './tiff-stream-prefix.js';
import type { CziTile } from './czi-tiles.js';
import {
	MAX_PARALLEL_TIFF_WORKERS,
	MIN_PARALLEL_TIFF_PIXELS,
	MIN_PARALLEL_TIFF_STRIPS,
	TIFF_COMPRESSION_PACKBITS,
	parallelTiffWorkerCount,
	shouldUseParallelTiffPlan,
} from './tiff-parallel-policy.js';

/** Cap the pool: more workers than this stops helping and costs memory. */
const MAX_WORKERS = MAX_PARALLEL_TIFF_WORKERS;
/** Ranges per worker for a TIFF decoded while its file is still arriving. */
const STREAMED_RANGES_PER_WORKER = 4;

/**
 * Which typed array the decoded samples arrive in.
 *
 * Mirrors `pickTiffArrayCtor` in tiff-processor: float or signed or >16-bit
 * needs a Float32Array carrier; other integers use the narrowest array that
 * holds the depth. Matching it matters twice over — the processor can then use
 * the interleaved buffer directly instead of rebuilding it, and the WebGL
 * renderer accepts integer data only in a Uint16Array.
 */
function carrierFor(bitsPerSample: number, sampleFormat: number): 'u8' | 'u16' | 'f32' | null {
	if (sampleFormat === 1 && bitsPerSample === 8) { return 'u8'; }
	if (sampleFormat === 1 && bitsPerSample === 16) { return 'u16'; }
	if (sampleFormat === 3 && bitsPerSample === 32) { return 'f32'; }
	// Signed, half-float, 64-bit and >16-bit integers all need widening, which
	// the f32 conversion path in Rust already does.
	return null;
}

/** Below this the page faults are too cheap to be worth moving. */
const PREFAULT_MIN_BYTES = 16 * 1024 * 1024;
/** Decoded bytes per EXR ZIP pool job; see decodeExrZipBlocks. */
const EXR_JOB_BYTES = 8 * 1024 * 1024;
/** Decoded bytes per HDR scanline pool job; see poolLanes. */
const HDR_JOB_BYTES = 8 * 1024 * 1024;

interface RowJob { first: number; last: number }

/** Split one worker's range into jobs of about `bytes` of output each. */
function rowJobs(range: RowJob, outputBytes: (index: number) => number, bytes: number): RowJob[] {
	const jobs: RowJob[] = [];
	for (let first = range.first; first < range.last;) {
		let last = first;
		let total = 0;
		do { total += outputBytes(last); last++; }
		while (last < range.last && total < bytes);
		jobs.push({ first, last });
		first = last;
	}
	return jobs;
}

/**
 * Run each worker's range as a lane of small jobs, two in flight, landing
 * every part as it arrives. Compared with one job per range, a worker holds a
 * few jobs' input and samples instead of its whole share twice over, and the
 * main thread never holds every worker's samples next to the output. Input
 * for a job is gathered only when it is dispatched. `onGathered` runs once
 * every lane has dispatched or stopped. Rejects with the first failure after
 * that lane's own jobs settle; other lanes stop dispatching.
 */
async function poolLanes(
	lanes: RowJob[][],
	dispatch: (job: RowJob, workerIndex: number) => Promise<any>,
	land: (job: RowJob, part: any) => void,
	onGathered?: () => void,
): Promise<void> {
	let open = lanes.length;
	let failed = false;
	const lane = async (queue: RowJob[], workerIndex: number) => {
		const inFlight: { job: RowJob; part: Promise<any> }[] = [];
		let gathered = false;
		const gather = () => { if (!gathered) { gathered = true; if (--open === 0) { onGathered?.(); } } };
		try {
			while (queue.length || inFlight.length) {
				while (!failed && queue.length && inFlight.length < 2) {
					const job = queue.shift()!;
					inFlight.push({ job, part: dispatch(job, workerIndex) });
				}
				if (!queue.length || failed) { gather(); }
				if (!inFlight.length) { break; }
				const { job, part } = inFlight.shift()!;
				land(job, await part);
			}
		} catch (error) {
			failed = true;
			await Promise.allSettled(inFlight.map(entry => entry.part));
			throw error;
		} finally { gather(); }
	};
	await Promise.all(lanes.map((queue, index) => lane(queue, index)));
}

/** Commits a fresh buffer's pages by writing zero (its current value) once per page. */
function prefaultPages(array: Float32Array | Uint16Array | Uint8Array): void {
	const stride = 4096 / array.BYTES_PER_ELEMENT;
	for (let i = 0; i < array.length; i += stride) { array[i] = 0; }
}

export interface StripParallelResult {
	width: number;
	height: number;
	channels: number;
	bitsPerSample: number;
	sampleFormat: number;
	compression: number;
	predictor: number;
	planarConfiguration: number;
	rowsPerStrip: number;
	stripCount: number;
	stripByteCountTotal: number;
	stripByteCountMax: number;
	directDecode: boolean;
	mislabeledJpeg?: boolean;
	/** Tile geometry when the file was tiled; both zero for strips. */
	tileWidth: number;
	tileLength: number;
	tileCount: number;
	photometricInterpretation: number;
	pageCount: number;
	allTagsJson: string;
	omeXml: string | undefined;
	geoJson: string | undefined;
	pageDirectoryJson: string | undefined;
	data: Float32Array | Uint16Array | Uint8Array;
	/** int32/uint32/float64 samples in `data`'s layout, when f32 rounds one of them. */
	exactData?: TiffExactSamples;
	/** Per-channel planes in `data`'s carrier, when the image has more than one channel. */
	planes?: Array<Float32Array | Uint16Array | Uint8Array>;
	min: number;
	max: number;
	workers: number;
	timings: { name: string, durationMs: number }[];
}

type PoolWorker = {
	worker: Worker;
	pending: Map<number, { resolve(value: any): void; reject(error: Error): void; signal?: AbortSignal }>;
};

class StripDecodePool {
	private _workers: PoolWorker[] = [];
	private _blobUrl: string | null = null;
	private _module: WebAssembly.Module | null = null;
	private _bootPromise: Promise<boolean> | null = null;
	private _nextId = 1;

	get size(): number { return this._workers.length; }

	/** How many workers `ensure(undefined, desiredWorkers)` boots. */
	targetSize(desiredWorkers = MAX_WORKERS): number {
		const cores = (globalThis.navigator as any)?.hardwareConcurrency || 4;
		// Leave a core for the UI thread and the ordinary decode worker. Two is
		// still worthwhile for two sufficiently expensive independent strips.
		return Math.max(2, Math.min(MAX_WORKERS, desiredWorkers, cores - 1));
	}

	/** Spawn or grow the pool to the useful size; safe to call repeatedly. */
	async ensure(compiledModule?: WebAssembly.Module, desiredWorkers = MAX_WORKERS): Promise<boolean> {
		if (compiledModule) { this._module = compiledModule; }
		const target = this.targetSize(desiredWorkers);
		if (this._workers.length >= target) { return true; }
		// Concurrent opens can request different sizes. Only one caller
		// grows the pool at a time, even if several awaited the same boot.
		while (this._bootPromise) {
			if (!await this._bootPromise) { return false; }
			if (this.size >= target) { return true; }
		}
		this._bootPromise = this._boot(target).catch(error => {
			console.warn('[StripPool] Could not start workers:', error);
			if (!this.size && this._blobUrl) {
				URL.revokeObjectURL(this._blobUrl);
				this._blobUrl = null;
			}
			return this.size >= 2;
		}).finally(() => { this._bootPromise = null; });
		return this._bootPromise;
	}

	private async _boot(target: number): Promise<boolean> {
		// In the website this code lives in a chunk and in the IDE it
		// can live in the entry module. Prefer the host's explicit URL.
		const candidates = [
			(globalThis as any).__tiffVisualizerVendorAssets?.workers?.['stripDecodeWorker.bundle.js'],
			new URL('../stripDecodeWorker.bundle.js', import.meta.url).href,
			new URL('./stripDecodeWorker.bundle.js', import.meta.url).href,
		].filter((url): url is string => typeof url === 'string' && url.length > 0);
		if (!this._blobUrl) {
			let source: string | null = null;
			for (const url of candidates) {
				try {
					const response = await fetch(url);
					if (response.ok) { source = await response.text(); break; }
				} catch { /* try next candidate */ }
			}
			if (!source) { throw new Error('stripDecodeWorker.bundle.js not found'); }
			this._blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
		}

		// Compiled once and instantiated N times: the main thread can fetch
		// webview-resource URLs, the blob workers cannot. Retained across a
		// retire/respawn cycle so only instantiation is repaid.
		if (this._module) {
			return this._spawn(this._module, target);
		}
		this._module = await sharedTiffModule();
		if (this._module) { return this._spawn(this._module, target); }
		const wasmUrls = [
			(globalThis as any).__tiffVisualizerVendorAssets?.wasm,
			new URL('./wasm/tiff-wasm.wasm', import.meta.url).href,
			new URL('../wasm/tiff-wasm.wasm', import.meta.url).href,
		].filter((url): url is string => typeof url === 'string' && url.length > 0);
		let compiled: WebAssembly.Module | null = null;
		for (const url of wasmUrls) {
			try {
				const response = await fetch(url);
				if (response.ok) { compiled = await WebAssembly.compile(await response.arrayBuffer()); break; }
			} catch { /* try next candidate */ }
		}
		if (!compiled) { throw new Error('tiff-wasm.wasm not found for the strip pool'); }
		this._module = compiled;
		return this._spawn(compiled, target);
	}

	private async _spawn(compiled: WebAssembly.Module, target: number): Promise<boolean> {
		const count = Math.max(0, target - this._workers.length);
		const booted = await Promise.all(Array.from({ length: count }, () => new Promise<PoolWorker | null>(resolve => {
			const worker = new Worker(this._blobUrl!, { type: 'module' });
			const failBoot = () => {
				clearTimeout(timer);
				worker.terminate();
				resolve(null);
			};
			const timer = setTimeout(failBoot, 20000);
			worker.onmessage = (event) => {
				if (event.data?.type !== 'ready') { return; }
				if (event.data.error) { failBoot(); return; }
				clearTimeout(timer);
				const entry: PoolWorker = { worker, pending: new Map() };
				worker.onmessage = ({ data }) => {
					const request = entry.pending.get(data?.id);
					if (!request) { return; }
					entry.pending.delete(data.id);
					if (data.error) { request.reject(new Error(data.error)); }
					else { request.resolve(data); }
				};
				worker.onerror = worker.onmessageerror = () => {
					this._workers = this._workers.filter(other => other !== entry);
					worker.terminate();
					for (const request of entry.pending.values()) { request.reject(new Error('Strip worker failed')); }
					entry.pending.clear();
				};
				resolve(entry);
			};
			worker.onerror = worker.onmessageerror = failBoot;
			try { worker.postMessage({ type: 'init', tiffWasmModule: compiled }); }
			catch { failBoot(); }
		})));
		this._workers.push(...booted.filter((w): w is PoolWorker => w !== null));
		if (!this._workers.length) { throw new Error('no strip workers booted'); }
		console.log(`[StripPool] Ready with ${this._workers.length} workers`);
		return true;
	}

	/** Run `job` on worker `index`, or on the one with the least to do, until `signal` ends it. */
	async run(job: Record<string, unknown>, transfer: Transferable[], index?: number, signal?: AbortSignal,
		workerTimes?: Map<Worker, number>): Promise<any> {
		// Another load can retire the pool while this range waits for bytes.
		if (!this.size && !await this.ensure()) { throw new Error('Strip pool unavailable'); }
		const entry = index === undefined
			? this._workers.reduce((least, worker) => worker.pending.size < least.pending.size ? worker : least)
			: this._workers[index % this._workers.length];
		signal?.throwIfAborted();
		signal?.addEventListener('abort', () => this._stop(signal), { once: true });
		const id = this._nextId++;
		const part = await new Promise<any>((resolve, reject) => {
			entry.pending.set(id, { resolve, reject, signal });
			try { entry.worker.postMessage({ id, ...job }, transfer); }
			catch (error) { entry.pending.delete(id); reject(error); }
		});
		// A streamed file can send several ranges to the same worker. Count
		// actual assignments even if the pool grows or retires during a read.
		if (workerTimes) {
			workerTimes.set(entry.worker, (workerTimes.get(entry.worker) ?? 0) + (Number(part.ms) || 0));
		}
		return part;
	}

	/**
	 * End the jobs of a load nobody waits for any more. WebAssembly cannot be
	 * interrupted, so their workers are terminated, except those that also
	 * hold a job of another load; `ensure` replaces them.
	 */
	private _stop(signal: AbortSignal) {
		this._workers = this._workers.filter(entry => {
			const requests = [...entry.pending.values()];
			if (!requests.length || requests.some(request => request.signal !== signal)) { return true; }
			entry.worker.terminate();
			entry.pending.clear();
			for (const request of requests) { request.reject(signal.reason); }
			return false;
		});
	}

	/**
	 * Terminate the idle workers other than the one at `keep`, which stays at
	 * index 0 for the work that follows; `ensure` grows the pool again later.
	 */
	trimTo(keep: number) {
		if (this._bootPromise || !this._workers.length) { return; }
		const kept = this._workers[keep % this._workers.length];
		this._workers = [kept, ...this._workers.filter(entry => {
			if (entry === kept) { return false; }
			if (entry.pending.size) { return true; }
			entry.worker.terminate();
			return false;
		})];
	}

	/**
	 * Terminate every pool worker and allow a fresh pool to boot later.
	 *
	 * WebAssembly linear memory grows but never shrinks, so N workers whose
	 * heaps each expanded to hold a slice of a 100-500MB raster retain that
	 * memory for the session. The main thread's following WebGL upload then
	 * contends with it -- measured at 10240x10240, keeping the pool alive more
	 * than doubled `webgl-texture-upload` (201ms -> 491ms), eating most of the
	 * decode win. The compiled module is kept so respawning is cheap.
	 */
	retire() {
		// Overlapping loads share workers. Terminating one with pending
		// requests would leave the next image waiting forever.
		if (this._bootPromise || this._workers.some(entry => entry.pending.size)) { return false; }
		for (const entry of this._workers) { entry.worker.terminate(); }
		this._workers = [];
		return true;
	}
}

const pool = new StripDecodePool();
/** Extended codecs use their own instances so the core EXR/TIFF pool remains warm. */
const codecPool = new StripDecodePool();

/** Small, persistent heaps for interactive detail; never share the retiring full-raster pool. */
const detailPool = new StripDecodePool();
const detailPlans = new WeakMap<ArrayBuffer, { job: Record<string, any>, offsets: Float64Array, counts: Float64Array, tables?: Uint8Array } | null>();
let nextDetailWorker = 0;

/** Interleaved 8/16-bit RGB(A), or JPEG YCbCr that decodes to RGB: Rust's `needs_color_preview` layouts. */
function isColorPreviewPlan(plan: any): boolean {
	return plan.sample_format === 1 && [8, 16].includes(plan.bits_per_sample)
		&& ((plan.photometric_interpretation === 2 && [3, 4].includes(plan.channels))
			|| (plan.photometric_interpretation === 6 && plan.channels === 3 && plan.compression === 7 && plan.bits_per_sample === 8));
}

function detailPlan(plan: any, offsets: Float64Array, counts: Float64Array) {
	if (plan && plan.planar_configuration === 1 && plan.orientation === 1
		&& ((plan.channels === 1 && ((plan.bits_per_sample === 32 && plan.sample_format === 3)
			|| (plan.sample_format === 1 && [8, 16].includes(plan.bits_per_sample) && plan.photometric_interpretation <= 1)))
			|| isColorPreviewPlan(plan))
		&& (plan.tile_width || plan.width) * (plan.tile_length || Math.min(plan.rows_per_strip, plan.height)) <= 8_000_000) {
		return {
			offsets, counts, tables: plan.compression === 7 ? plan.jpeg_tables : undefined,
			job: {
				width: plan.width, height: plan.height, channels: plan.channels,
				bitsPerSample: plan.bits_per_sample, sampleFormat: plan.sample_format,
				compression: plan.compression, predictor: plan.predictor,
				rowsPerStrip: plan.rows_per_strip, littleEndian: plan.little_endian,
				tileWidth: plan.tile_width, tileLength: plan.tile_length,
				planarConfiguration: 1, orientation: 1,
				photometricInterpretation: plan.photometric_interpretation,
				lercAdditionalCompression: plan.lerc_additional_compression || 0,
			},
		};
	}
	return null;
}

/**
 * Decode a tile or a bounded run of strips for a generated overview of page zero.
 * The worker returns only the requested crop, including for single-pixel picks.
 * Requests crossing tile boundaries use the general region decoder.
 */
export async function tryParallelTiffDetail(
	buffer: ArrayBuffer, wasm: any,
	rect: { x: number, y: number, width: number, height: number },
	signal?: AbortSignal,
	file?: { size: number; read: (offset: number, length: number) => Promise<Uint8Array | null> | null },
): Promise<any | null> {
	if (signal?.aborted) { return null; }
	if (!detailPlans.has(buffer)) {
		let plan: any;
		let retained: NonNullable<ReturnType<typeof detailPlans.get>> | null = null;
		try {
			plan = wasm.tiff_float_strip_plan(await tiffMetadataBytes(new Uint8Array(buffer)));
			if (plan) { retained = detailPlan(plan, plan.offsets, plan.counts); }
		} catch { /* Unsupported plan: use the region decoder. */ }
		finally { plan?.free(); }
		detailPlans.set(buffer, retained);
	}
	const plan = detailPlans.get(buffer);
	if (!plan) { return null; }
	const { job, offsets, counts } = plan;
	if (![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) ||
		rect.width <= 0 || rect.height <= 0 || rect.x < 0 || rect.y < 0 ||
		rect.x + rect.width > job.width || rect.y + rect.height > job.height) { return null; }
	const width = job.tileWidth || job.width;
	const height = job.tileLength || job.rowsPerStrip;
	const column = Math.floor(rect.x / width);
	const row = Math.floor(rect.y / height);
	const crop = { ...rect, x: rect.x % width, y: rect.y % height };
	if (crop.x + crop.width > width || (job.tileWidth && crop.y + crop.height > height)) { return null; }
	const blocks = Math.ceil((crop.y + crop.height) / height);
	if (blocks > 1 && blocks * width * height > 8_000_000) { return null; }
	const index = row * Math.ceil(job.width / width) + column;
	let packedLength = 0;
	for (let i = index; i < index + blocks; i++) {
		const offset = offsets[i], count = counts[i];
		if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(count) || offset < 0 || count < 0
			|| (!count && file) || count > 0xffffffff || offset + count > (file?.size ?? buffer.byteLength)) { return null; }
		if (file && offset !== offsets[index] + packedLength) { return null; }
		packedLength += count;
		if ((file || blocks > 1) && packedLength > 64 * 1024 * 1024) { return null; }
	}
	const offset = offsets[index];
	// For native strips the rows have known byte addresses. Copy only the
	// visible pixels, even for an interleaved or multi-strip crop. Byte
	// copies preserve NaN payloads, misalignment and the caller's source.
	if (!file && job.compression === 1 && job.predictor === 1 && (job.littleEndian || job.bitsPerSample === 8)
		&& new Uint8Array(Uint16Array.of(1).buffer)[0] === 1) {
		const Carrier = previewCarrier(job.bitsPerSample);
		const pixelBytes = Carrier.BYTES_PER_ELEMENT * job.channels;
		const stride = width * pixelBytes;
		const rowBytes = rect.width * pixelBytes;
		const rowsIn = (i: number) => job.tileWidth ? height : Math.min(height, job.height - (row + i) * height);
		// Padded and sparse blocks keep the regular block decoder.
		let exact = true;
		for (let i = 0; i < blocks; i++) {
			if (counts[index + i] !== rowsIn(i) * stride) { exact = false; break; }
		}
		if (exact) {
			const bytes = new Uint8Array(buffer);
			const data = new Carrier(rect.width * rect.height * job.channels);
			const dest = new Uint8Array(data.buffer);
			let at = 0;
			for (let i = 0; i < blocks; i++) {
				const first = i ? 0 : crop.y;
				const last = Math.min(rowsIn(i), crop.y + crop.height - i * height);
				let start = offsets[index + i] + first * stride + crop.x * pixelBytes;
				for (let y = first; y < last; y++, start += stride) {
					dest.set(bytes.subarray(start, start + rowBytes), at);
					at += rowBytes;
				}
			}
			return { width: rect.width, height: rect.height, channels: job.channels,
				bitsPerSample: job.bitsPerSample, sampleFormat: job.sampleFormat, blocksDecoded: blocks,
				data: data instanceof Float32Array ? data : new Float32Array(data) };
		}
	}
	try {
		const activePool = typeof Worker === 'undefined' ? null : await tiffPool(job.compression, 4, detailPool);
		if ((!activePool && !file) || signal?.aborted) { return null; }
		let blob: Uint8Array<ArrayBuffer>, rangeCounts: Uint32Array<ArrayBuffer>;
		if (file) {
			const bytes = await file.read(offset, packedLength);
			if (!bytes || signal?.aborted || bytes.byteLength !== packedLength || job.tileWidth || plan.tables) { return null; }
			blob = bytes.byteOffset === 0 && bytes.buffer instanceof ArrayBuffer && bytes.buffer.byteLength === packedLength
				? new Uint8Array(bytes.buffer) : bytes.slice();
			rangeCounts = Uint32Array.from(counts.subarray(index, index + blocks));
		} else {
			({ blob, rangeCounts } = packTiffRange(new Uint8Array(buffer), offsets, counts, index, index + blocks, plan.tables));
		}
		// A tile includes its padded edge pixels. Decode it as a one-tile
		// image so the normal Rust path also handles sparse tiles.
		const layout = job.tileWidth ? { ...job, width, height, rowsPerStrip: height, blocksAcross: 1 } : job;
		if (!activePool) {
			// A file-backed preview has no full source for the ordinary region
			// fallback. Reuse its bounded scalar kernel at unit resolution.
			const decoded = wasm.decode_tiff_preview_range(blob, rangeCounts, row, job.width, job.height,
				1, job.bitsPerSample, job.compression, job.rowsPerStrip, job.predictor, job.sampleFormat,
				job.littleEndian, 1, 1, 0, 0, 1, 0, job.photometricInterpretation, 1);
			try {
				const data = cropDetailSamples(decoded.take_data(), job.width, crop);
				return { width: rect.width, height: rect.height, channels: 1, bitsPerSample: job.bitsPerSample,
					sampleFormat: job.sampleFormat, blocksDecoded: blocks, data };
			} finally { decoded.free(); }
		}
		const part = await activePool.run({ ...layout, crop, raw: true,
			firstStrip: job.tileWidth ? 0 : row, blob: blob.buffer, counts: rangeCounts.buffer },
			[blob.buffer, rangeCounts.buffer], nextDetailWorker++);
		if (signal?.aborted) { return null; }
		if (part.samples?.length !== rect.width * rect.height * job.channels) { return null; }
		return { width: rect.width, height: rect.height, channels: job.channels,
			bitsPerSample: job.bitsPerSample, sampleFormat: job.sampleFormat,
			blocksDecoded: blocks, data: part.samples };
	} catch (error) {
		console.warn('[DetailPool] Strip failed, using region decoder:', error);
		return null;
	}
}

const EXTENDED_TIFF_COMPRESSIONS = new Set([
	34887, // LERC
	34925, // LZMA
	34712, 33003, 33004, 33005, // JPEG 2000 variants
	34934, 22610, // JPEG XR variants
	50001, // WebP
]);

/** Use the extended build for the same codecs at every resolution. */
async function tiffPool(compression: number, desiredWorkers: number, primary = pool) {
	let activePool = primary;
	if (EXTENDED_TIFF_COMPRESSIONS.has(compression)) {
		try {
			const { codecWasmModule } = await import('./codec-wasm-wrapper.js');
			const compiled = await codecWasmModule();
			activePool = codecPool;
			if (!await activePool.ensure(compiled, desiredWorkers)) { return null; }
		} catch (error) {
			console.warn('[StripPool] Extended codec module unavailable, falling back:', error);
			return null;
		}
	} else if (!await activePool.ensure(undefined, desiredWorkers)) {
		return null;
	}
	if (activePool.size < 2) { return null; }
	return activePool;
}

/**
 * Start booting the pool without waiting for it.
 *
 * Cold opens are the common case, and the pool's cost is almost all startup:
 * fetching the worker bundle, compiling the WASM once, and instantiating it in
 * N workers. Kicked off alongside the file fetch (which takes 100-300ms on its
 * own) that cost overlaps with work that had to happen anyway instead of being
 * paid serially before the first decode.
 */
export function prewarmStripPool(): void {
	void pool.ensure();
}

export interface ExrZipBlockPlan {
	width: number;
	height: number;
	dataY: number;
	counts: Uint32Array;
	yCoordinates: Int32Array;
	/**
	 * Every block joined, or the planned file itself when `offsets` says where
	 * each block starts in it. Either way each worker receives a copy of only
	 * its own blocks, and the pool empties this field once every copy has been
	 * dispatched, so a plan does not keep the file alive through the decode.
	 */
	compressed: Uint8Array;
	offsets?: Uint32Array;
	/** Decoded bytes per pool job; tests shrink it to split ranges into several jobs. */
	jobBytes?: number;
	/** Each channel's pixel type in the blocks (0 u32, 1 half, 2 float); one float when absent. */
	channelKinds?: Uint32Array;
	/** Displayed channels as indices into the block's channels (-1: 1.0), interleaved per pixel. */
	selection?: Int32Array;
	/** OpenEXR compression id; 3 (ZIP16) when absent. */
	compression?: number;
	/** Scanlines per block; 16 (ZIP16) when absent. */
	linesPerBlock?: number;
	/** Blocks side by side: the tiles in a row of tiles, 1 when absent. */
	blocksAcross?: number;
	/** The shown part's header; without one the blocks are ZIP16 scanlines. */
	header?: Uint8Array;
}

export interface HdrSamples {
	/** Scientific consumers always receive the whole-file decoder's RGB floats. */
	readonly data: Float32Array;
	rgbe?: Uint8Array;
	scales?: Float32Array;
	range?: { min: number; max: number };
}

/** Keep the packed image independent of the source file and worker jobs.
 * Expand only for CPU rendering, layers or analysis, in bounded WASM chunks. */
function hdrSamples(output: Uint8Array | Float32Array, wasm: any): HdrSamples {
	if (output instanceof Float32Array) { return { data: output }; }
	let expanded: Float32Array | undefined;
	return {
		rgbe: output, scales: wasm.hdr_exponent_scales(),
		get data() {
			if (!expanded) {
				const rgb = new Float32Array(output.length / 4 * 3);
				const chunk = 4 * 1024 * 1024;
				for (let pos = 0; pos < output.length; pos += chunk) {
					rgb.set(wasm.expand_hdr_rgbe(output.subarray(pos, pos + chunk)), pos / 4 * 3);
				}
				expanded = rgb;
			}
			return expanded;
		},
	};
}

export interface ParallelHdrResult {
	width: number;
	height: number;
	exposure: number;
	gamma: number;
	allTagsJson: string;
	samples: HdrSamples;
	workers: number;
	timings: { name: string, durationMs: number }[];
}

/**
 * Decode a Radiance HDR across the shared pool. Its RLE scanlines are
 * independent but unindexed, so `hdr_scanline_plan` walks them once without
 * writing pixels, and each worker decodes a run of scanlines from exactly its
 * bytes with the same code as the whole-file decode. Returns null when the
 * image is too small to be worth it or anything fails; the caller then
 * decodes the file whole.
 */
export async function decodeHdrParallel(
	buffer: ArrayBuffer, wasm: any, packed = false, prepared?: HdrPlan, jobBytes = HDR_JOB_BYTES,
): Promise<ParallelHdrResult | null> {
	const bytes = new Uint8Array(buffer);
	const planStart = performance.now();
	const plan = prepared ?? planHdr(bytes, wasm?.hdr_scanline_plan);
	if (!plan) return null;
	const { width, height, offsets, exposure, gamma, allTagsJson } = plan;
	const timings = prepared ? [] : [{ name: 'hdr-plan', durationMs: performance.now() - planStart }];
	if (height < MIN_PARALLEL_TIFF_STRIPS || width * height < MIN_PARALLEL_TIFF_PIXELS) { return null; }
	if (!await pool.ensure() || pool.size < 2) { return null; }

	// Same cost model as the TIFF strips: compressed plus half the decoded bytes.
	const workerCount = Math.min(pool.size, height);
	const rowCost = (y: number) => offsets[y + 1] - offsets[y] + 0.5 * width * 12;
	let totalCost = 0;
	for (let y = 0; y < height; y++) { totalCost += rowCost(y); }
	const target = totalCost / workerCount;
	const ranges: { first: number; last: number }[] = [];
	let cursor = 0;
	for (let workerIndex = 0; workerIndex < workerCount && cursor < height; workerIndex++) {
		const maxEnd = height - (workerCount - workerIndex - 1);
		let end = cursor;
		let cost = 0;
		while (end < maxEnd && (cost < target || end === cursor)) { cost += rowCost(end++); }
		if (workerIndex === workerCount - 1) { end = height; }
		ranges.push({ first: cursor, last: end });
		cursor = end;
	}

	const started = performance.now();
	let min = Infinity, max = -Infinity;
	const stride = packed ? 4 : 3;
	const output = packed ? new Uint8Array(width * height * stride) : new Float32Array(width * height * stride);
	const dispatch = (job: RowJob, workerIndex: number) => {
		const blob = bytes.slice(offsets[job.first], offsets[job.last]);
		// Where each scanline starts within the blob, so the worker can decode
		// a few rows per call instead of holding the whole job in WASM.
		const rowOffsets = new Float64Array(job.last - job.first + 1);
		for (let y = job.first; y <= job.last; y++) { rowOffsets[y - job.first] = offsets[y] - offsets[job.first]; }
		return pool.run({
			kind: 'hdr-rows', packed, blob: blob.buffer, width, rows: job.last - job.first, rowOffsets: rowOffsets.buffer,
		}, [blob.buffer, rowOffsets.buffer], workerIndex);
	};
	const rowBytes = width * stride * output.BYTES_PER_ELEMENT;
	const running = poolLanes(ranges.map(range => rowJobs(range, () => rowBytes, jobBytes)), dispatch, (job, part) => {
		if (part.samples.length !== (job.last - job.first) * width * stride ||
			part.samples.constructor !== output.constructor) { throw new Error('Invalid HDR worker result'); }
		if (packed) {
			min = Math.min(min, part.min);
			max = Math.max(max, part.max);
		}
		output.set(part.samples, job.first * width * stride);
		releaseBuffer(part.samples);
	});
	// The first jobs are dispatched and no part can land before this task
	// ends, so commit the output's pages while the workers decode (see the
	// TIFF strips' prefault).
	if (output.byteLength >= PREFAULT_MIN_BYTES) {
		const prefaultStart = performance.now();
		prefaultPages(output);
		timings.push({ name: 'hdr-prefault', durationMs: performance.now() - prefaultStart });
	}
	try {
		await running;
	} catch (error) {
		console.warn('[StripPool] HDR scanline decode failed, falling back:', error);
		return null;
	}
	timings.push({ name: 'hdr-workers', durationMs: performance.now() - started });
	if (output.byteLength >= 64 * 1024 * 1024) {
		pool.retire();
	}
	const samples = hdrSamples(output, wasm);
	if (min <= max) { samples.range = { min, max }; }
	return { width, height, exposure, gamma, allTagsJson, samples, workers: ranges.length, timings };
}

/** As the layered decoders' limit for one picture. */
const MAX_PSD_COMPOSITE_BYTES = 600 * 1024 * 1024;

export interface ParallelPsdResult {
	width: number;
	height: number;
	/**
	 * RGBA, the samples of ag-psd's composite. A 16 or 32-bit one without
	 * stored alpha is RGB: at 100 megapixels the fourth sample is 200 MB.
	 */
	data: Uint8ClampedArray | Uint16Array | Float32Array;
	channels: 3 | 4;
	bitDepth: 8 | 16 | 32;
	workers: number;
	timings: { name: string; durationMs: number }[];
}

/**
 * The composite of an RGB or grayscale PSD/PSB, its rows split across
 * the pool (see `psd_composite_plan`). Every range's bytes are copied out of
 * `buffer` before this first awaits anything, the pool's boot included, so
 * `onSourceCopied` may hand the buffer to another thread while the pool
 * starts. Null when the document is not eligible, the pool is unavailable, or
 * any row fails (ag-psd then decodes it, as before).
 */
export async function decodePsdCompositeParallel(
	buffer: ArrayBuffer,
	wasm: any,
	onSourceCopied?: () => void,
): Promise<ParallelPsdResult | null> {
	if (typeof wasm?.psd_composite_plan !== 'function') { return null; }
	const bytes = new Uint8Array(buffer);
	const planStart = performance.now();
	let plan: any;
	try { plan = wasm.psd_composite_plan(bytes); } catch { return null; }
	const width: number = plan.width;
	const height: number = plan.height;
	const targets: Uint8Array = plan.targets;
	const grayscale: boolean = plan.grayscale;
	const lab: boolean = plan.lab === true;
	const globalAlpha: boolean = plan.global_alpha;
	const compression: number = plan.compression;
	const bitDepth: 8 | 16 | 32 = plan.depth;
	const offsets: Float64Array = plan.row_offsets;
	const counts: Uint32Array = plan.row_counts;
	plan.free?.();
	const timings = [{ name: 'psd-plan', durationMs: performance.now() - planStart }];
	const outputChannels = bitDepth === 8 || targets.includes(3) ? 4 : 3;
	if (height < MIN_PARALLEL_TIFF_STRIPS || width * height < MIN_PARALLEL_TIFF_PIXELS
		|| width * height * outputChannels * bitDepth / 8 > MAX_PSD_COMPOSITE_BYTES) { return null; }

	// The ranges are cut and copied (and the source handed on) while the pool
	// may still be booting; a smaller pool runs several ranges per worker.
	const channels = targets.length;
	const workerCount = Math.min(pool.size || pool.targetSize(), height);
	const rowCost = (y: number) => {
		let cost = 0.5 * width * 4 * bitDepth / 8;
		for (let c = 0; c < channels; c++) { cost += counts[c * height + y]; }
		return cost;
	};
	let totalCost = 0;
	for (let y = 0; y < height; y++) { totalCost += rowCost(y); }
	const target = totalCost / workerCount;
	const ranges: { first: number; last: number }[] = [];
	let cursor = 0;
	for (let workerIndex = 0; workerIndex < workerCount && cursor < height; workerIndex++) {
		const maxEnd = height - (workerCount - workerIndex - 1);
		let end = cursor;
		let cost = 0;
		while (end < maxEnd && (cost < target || end === cursor)) { cost += rowCost(end++); }
		if (workerIndex === workerCount - 1) { end = height; }
		ranges.push({ first: cursor, last: end });
		cursor = end;
	}

	const started = performance.now();
	const jobs = ranges.map(range => {
		const rows = range.last - range.first;
		const rangeCounts = new Uint32Array(channels * rows);
		let total = 0;
		for (let c = 0; c < channels; c++) {
			for (let y = 0; y < rows; y++) {
				const count = counts[c * height + range.first + y];
				rangeCounts[c * rows + y] = count;
				total += count;
			}
		}
		const blob = new Uint8Array(total);
		for (let c = 0, at = 0; c < channels; c++) {
			for (let y = 0; y < rows; y++) {
				const offset = offsets[c * height + range.first + y];
				const count = rangeCounts[c * rows + y];
				blob.set(bytes.subarray(offset, offset + count), at);
				at += count;
			}
		}
		return { range, rows, rangeCounts, blob };
	});
	timings.push({ name: 'psd-copy-ranges', durationMs: performance.now() - started });
	onSourceCopied?.();
	const ensureStart = performance.now();
	if (!await pool.ensure() || pool.size < 2) { return null; }
	timings.push({ name: 'psd-await-pool', durationMs: performance.now() - ensureStart });
	const Samples = bitDepth === 32 ? Float32Array : bitDepth === 16 ? Uint16Array : Uint8ClampedArray;
	const output = new Samples(width * height * outputChannels);
	let slowest = 0;
	try {
		await Promise.all(jobs.map(async (job, workerIndex) => {
			const part = await pool.run({
				kind: 'psd-rows', depth: bitDepth, blob: job.blob.buffer, counts: job.rangeCounts, width, rows: job.rows,
				targets, compression, globalAlpha, grayscale, lab,
			}, [job.blob.buffer, job.rangeCounts.buffer], workerIndex);
			slowest = Math.max(slowest, Number(part.ms) || 0);
			const rows: Uint8Array = part.rgba;
			output.set(new Samples(rows.buffer as ArrayBuffer, rows.byteOffset, rows.byteLength / Samples.BYTES_PER_ELEMENT), job.range.first * width * outputChannels);
			releaseBuffer(part.rgba);
		}));
	} catch (error) {
		console.warn('[StripPool] PSD composite decode failed, falling back:', error);
		return null;
	}
	timings.push({ name: 'psd-workers', durationMs: performance.now() - started });
	timings.push({ name: 'psd-slowest-worker', durationMs: slowest });
	// Each worker's heap grew by its band's source copy and RGBA output and
	// never shrinks; after a large composite, retiring the pool returns that
	// (the next decode boots it again, which costs less than the decode).
	if (output.byteLength >= 64 * 1024 * 1024 && pool.retire()) { timings.push({ name: 'strip-pool-retired', durationMs: 0 }); }
	return { width, height, data: output, channels: outputChannels, bitDepth, workers: ranges.length, timings };
}

/**
 * The bounded preview of a very large single-page float TIFF (see
 * `tiff_preview_reduction`), decoded across the pool. Each worker decodes its
 * strips one unit at a time and keeps only the preview grid and the range, so
 * no thread ever holds the full-resolution image; the ranges concatenate to
 * exactly `decode_tiff_preview`'s pixels. Returns the same fields the decode
 * worker returns for a generated preview, or null to let it decode instead.
 */
export async function tryParallelTiffPreview(
	buffer: ArrayBuffer | Uint8Array,
	wasm: any,
	stream?: TiffImageStream,
	onDispatched?: () => void,
): Promise<Record<string, any> | null> {
	if (typeof wasm?.tiff_preview_header !== 'function' || typeof wasm?.tiff_float_strip_plan !== 'function') { return null; }
	// With a stream, `buffer` is only the verified IFD prefix; blocks are read
	// from the stream once they have arrived (see tryStreamingStripParallelDecode).
	const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
	const planStart = performance.now();
	const metadata = stream ? bytes : await tiffMetadataBytes(bytes);
	const reduction = Number(wasm.tiff_preview_reduction?.(metadata) || 0);
	if (reduction <= 0) { return null; }
	let plan: any;
	let header: any;
	try {
		try {
			plan = wasm.tiff_float_strip_plan(metadata);
			if (!plan || !plan.strip_count) { return null; }
			header = wasm.tiff_preview_header(metadata);
		} catch { return null; }
		if (!header) { return null; }
		if (plan.compression === 1 && typeof wasm.decode_tiff_preview_range === 'function') {
			const raw = nativeTiffLayout(plan, stream?.total ?? bytes.byteLength);
			if (raw) {
				return await decodeRawPreview(buffer, bytes, plan, raw, header, wasm, reduction, planStart, stream, onDispatched);
			}
		}
		return await decodePreviewPlan(buffer, bytes, plan, header, reduction, planStart, stream, onDispatched);
	} finally {
		plan?.free();
		header?.free();
	}
}

// A throttled webview can stretch each setTimeout(0) into a full second.
// Let the browser process input without putting preview work behind timers.
function yieldToViewer(): Promise<void> {
	const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
	if (scheduler?.yield) { return scheduler.yield(); }
	return new Promise(resolve => {
		const { port1, port2 } = new MessageChannel();
		port1.onmessage = () => {
			port1.close();
			port2.close();
			resolve();
		};
		port2.postMessage(null);
	});
}

/**
 * A contiguous uncompressed TIFF needs no worker-side decompression. Feed the Rust
 * sampler directly from the incoming buffer in small bands. This avoids
 * copying the entire file into worker messages, then into eight WASM heaps.
 */
async function decodeRawPreview(
	buffer: ArrayBuffer | Uint8Array, bytes: Uint8Array, plan: any,
	raw: NonNullable<ReturnType<typeof nativeTiffLayout>>, header: any, wasm: any,
	reduction: number, planStart: number, stream?: TiffImageStream, onDispatched?: () => void,
) {
	const { first, width, height } = raw;
	const started = performance.now();
	let sliceStart = started;
	let sampled;
	try {
		sampled = await sampleRawPreview(wasm, width, height, reduction, async (offset, length) => {
			const start = first + offset;
			const end = start + length;
			if (stream && stream.received < end) {
				await stream.whenAvailable(end);
				sliceStart = performance.now();
			} else if (performance.now() - sliceStart >= 6) {
				// Already buffered: allow input and paint between bursts.
				await yieldToViewer();
				sliceStart = performance.now();
			}
			const source = stream ? stream.bytes : bytes;
			if (!source || stream?.error) { throw new Error('Raw preview source unavailable'); }
			return source.subarray(start, end);
		}, raw.bits, raw.channels);
	} catch (error) {
		console.warn('[TIFF] Raw preview failed, falling back:', error);
		return null;
	}
	const source = stream?.bytes?.buffer ?? buffer;
	if (source instanceof ArrayBuffer) { detailPlans.set(source, detailPlan(plan, plan.offsets, raw.counts)); }
	onDispatched?.();
	return previewResult(header, sampled.data, sampled.min, sampled.max, 'wasm (bounded raw preview)', [
		{ name: 'preview-plan', durationMs: started - planStart },
		{ name: 'preview-raw', durationMs: performance.now() - started },
	]);
}

async function decodePreviewPlan(
	buffer: ArrayBuffer | Uint8Array, bytes: Uint8Array, plan: any, header: any,
	reduction: number, planStart: number, stream?: TiffImageStream, onDispatched?: () => void,
) {
	const stripCount: number = plan.strip_count;
	const activePool = await tiffPool(plan.compression, Math.min(MAX_WORKERS, stripCount));
	if (!activePool) { return null; }
	const timings = [{ name: 'preview-plan', durationMs: performance.now() - planStart }];

	const offsets: Float64Array = plan.offsets;
	const counts: Float64Array = plan.counts;
	const blocksPerUnit: number = plan.blocks_per_unit || 1;
	const tileWidth: number = plan.tile_width || 0;
	const tileLength: number = plan.tile_length || 0;
	const rowsPerUnit: number = tileLength > 0 ? tileLength : plan.rows_per_strip;
	const unitPixels = tileLength > 0 ? (plan.blocks_across || 1) * tileWidth * tileLength : plan.width * plan.rows_per_strip;
	// A bounded preview returns only sampled rows and columns. For Deflate
	// with floating-point prediction the compressed bytes dominate: on the
	// 419 MP image, 5 MiB strips took ~2 ms in flat areas and ~6.5 ms in
	// detailed areas (~0.75 MiB compressed). Balance that fixed work as
	// ~0.35 MiB of compressed data. Full raster uploads have a different cost.
	const deflate = plan.compression === 8 || plan.compression === 32946;
	const decodedCost = (deflate && plan.predictor === 3 ? 0.07 : 0.5) * unitPixels * 4;
	const unitCost = (i: number) => {
		let total = decodedCost;
		for (let b = 0; b < blocksPerUnit; b++) { total += counts[i * blocksPerUnit + b]; }
		return total;
	};
	// While the file is still arriving, the last range can start only once
	// the read ends, so its whole decode follows the read. Smaller ranges,
	// dealt round-robin in file order, start sooner and leave a shorter tail.
	const workerCount = Math.min(activePool.size, stripCount);
	const rangeCount = Math.min(stripCount, stream ? workerCount * STREAMED_RANGES_PER_WORKER : workerCount);
	let totalCost = 0;
	for (let i = 0; i < stripCount; i++) { totalCost += unitCost(i); }
	const target = totalCost / rangeCount;
	const ranges: { first: number, last: number }[] = [];
	let cursor = 0;
	for (let r = 0; r < rangeCount && cursor < stripCount; r++) {
		const maxEnd = stripCount - (rangeCount - r - 1);
		let end = cursor;
		let acc = 0;
		while (end < maxEnd && (acc < target || end === cursor)) { acc += unitCost(end++); }
		if (r === rangeCount - 1) { end = stripCount; }
		ranges.push({ first: cursor, last: end });
		cursor = end;
	}

	if (stream) {
		for (let i = 0; i < counts.length; i++) {
			if (offsets[i] + counts[i] > stream.total) { return null; }
		}
	}
	const previewWidth: number = header.width;
	const previewHeight: number = header.height;
	const Carrier = previewCarrier(plan.bits_per_sample, plan.sample_format);
	const previewChannels: number = header.channels || 1;
	const data = new Carrier(previewWidth * previewHeight * previewChannels);
	const tables = plan.compression === 7 ? plan.jpeg_tables : undefined;
	let dispatched = 0;
	let min = Infinity;
	let max = -Infinity;
	// A failed stream can leave jobs waiting for bytes after the WASM plan
	// has been freed. Snapshot the layout before dispatch.
	const layout = {
		width: plan.width, height: plan.height, channels: plan.channels,
		bitsPerSample: plan.bits_per_sample, compression: plan.compression,
		rowsPerStrip: plan.rows_per_strip, predictor: plan.predictor, sampleFormat: plan.sample_format,
		littleEndian: plan.little_endian, planarConfiguration: plan.planar_configuration || 1,
		orientation: plan.orientation || 1, tileWidth, tileLength, blocksAcross: plan.blocks_across || 1,
		lercAdditionalCompression: plan.lerc_additional_compression || 0,
		photometricInterpretation: plan.photometric_interpretation || 1, reduction,
	};
	const workerTimes = new Map<Worker, number>();
	const started = performance.now();
	try {
		await Promise.all(ranges.map(async (range, index) => {
			const firstBlock = range.first * blocksPerUnit;
			const lastBlock = range.last * blocksPerUnit;
			let source = bytes;
			if (stream) {
				let rangeEnd = 0;
				for (let i = firstBlock; i < lastBlock; i++) {
					rangeEnd = Math.max(rangeEnd, offsets[i] + counts[i]);
				}
				await stream.whenAvailable(rangeEnd);
				source = stream.bytes!;
				if (source.byteLength === 0) { throw new Error('stream bytes were released'); }
			}
			const { blob, rangeCounts } = packTiffRange(source, offsets, counts, firstBlock, lastBlock, tables);
			if (++dispatched === ranges.length) { onDispatched?.(); }
			const part = await activePool.run({
				kind: 'tiff-preview', blob: blob.buffer, counts: rangeCounts.buffer, firstStrip: range.first,
				...layout,
			}, [blob.buffer, rangeCounts.buffer], index, undefined, workerTimes);
			// This range's first preview row: the grid rows before its first source row.
			data.set(part.samples, Math.ceil(range.first * rowsPerUnit / reduction) * previewWidth * previewChannels);
			releaseBuffer(part.samples);
			if (part.min < min) { min = part.min; }
			if (part.max > max) { max = part.max; }
		}));
	} catch (error) {
		console.warn('[StripPool] Bounded preview decode failed, falling back:', error);
		return null;
	}
	// Reuse the validated prefix plan on first zoom. Replanning from the
	// retained file would copy hundreds of MB into the main WASM heap.
	const source = stream?.bytes?.buffer ?? buffer;
	if (source instanceof ArrayBuffer) { detailPlans.set(source, detailPlan(plan, offsets, counts)); }
	timings.push({ name: 'preview-workers', durationMs: performance.now() - started });
	timings.push({ name: 'preview-slowest-worker', durationMs: Math.max(0, ...workerTimes.values()) });
	return previewResult(header, data, min, max, `wasm (bounded preview, ${workerTimes.size} workers)`, timings);
}

export function warmDetailPool() {
	if (typeof Worker !== 'undefined') { void detailPool.ensure(undefined, 4); }
}

export function previewResult(header: any, data: Float32Array | Uint8Array | Uint16Array, min: number, max: number,
	decodedWith: string, timings: { name: string; durationMs: number }[]) {
	const result = {
		pageIndex: 1,
		pageCount: 2,
		width: header.width,
		height: header.height,
		channels: header.channels || 1,
		bitsPerSample: header.bits_per_sample,
		sampleFormat: header.sample_format,
		sampleKind: data instanceof Uint8Array ? 1 : data instanceof Uint16Array ? 3 : 0,
		compression: header.compression,
		predictor: header.predictor,
		photometricInterpretation: header.photometric_interpretation,
		planarConfiguration: header.planar_configuration,
		rowsPerStrip: header.rows_per_strip,
		stripCount: header.strip_count,
		stripByteCountTotal: Number(header.strip_byte_count_total || 0),
		stripByteCountMax: Number(header.strip_byte_count_max || 0),
		tileWidth: header.tile_width,
		tileLength: header.tile_length,
		tileCount: header.tile_count,
		directDecode: header.direct_decode,
		data,
		// Colour previews stay interleaved, as a packed RGB decode does.
		...((header.channels || 1) === 1 ? { rasters: [data] } : {}),
		min,
		max,
		allTagsJson: header.all_tags_json,
		omeXml: header.ome_xml || undefined,
		geoJson: header.geo_json || undefined,
		pageDirectoryJson: header.page_directory_json || undefined,
		...(header.mislabeled_jpeg ? { mislabeledJpeg: true } : {}),
		decodedWith,
		decodeTimings: timings,
	};
	return result;
}

/** Decode independently compressed EXR blocks across the shared pool. */
export async function decodeExrZipBlocks(plan: ExrZipBlockPlan): Promise<{
	data: Float32Array;
	min: number;
	max: number;
	workers: number;
	durationMs: number;
	channels: number;
} | null> {
	const { width, height, dataY } = plan;
	// ZIP16 scanline blocks need nothing but their bytes; every other block
	// needs the part's header in its job.
	const zip16 = !plan.header?.length;
	if (zip16 && (plan.compression ?? 3) !== 3) { return null; }
	const lines = plan.linesPerBlock ?? 16;
	// A row of tiles covers whole rows of the image, so it is handed out as one
	// block here; `chunkCounts` still has each tile's size.
	const across = plan.blocksAcross ?? 1;
	const chunkCounts = plan.counts;
	if (chunkCounts.length % across !== 0 || chunkCounts.length !== plan.yCoordinates.length) { return null; }
	const counts = across === 1 ? chunkCounts : new Uint32Array(chunkCounts.length / across);
	const yCoordinates = across === 1 ? plan.yCoordinates : new Int32Array(counts.length);
	if (across > 1) {
		for (let index = 0; index < counts.length; index++) {
			yCoordinates[index] = plan.yCoordinates[index * across];
			for (let tile = 0; tile < across; tile++) { counts[index] += chunkCounts[index * across + tile]; }
		}
	}
	let compressed = plan.compressed;
	const fileOffsets = plan.offsets?.length ? plan.offsets : null;
	const kinds = plan.channelKinds ?? Uint32Array.of(2);
	const channelCount = kinds.length;
	// One float channel shown as it is stored keeps the plain path; anything
	// else is selected, converted and interleaved by the workers.
	const plain = zip16 && channelCount === 1 && kinds[0] === 2 && (!plan.selection || (plan.selection.length === 1 && plan.selection[0] === 0));
	const selection = plain ? null : plan.selection ?? Int32Array.of(0);
	const rowBytes = Array.from(kinds).reduce((sum, kind) => sum + (kind === 1 ? 2 : 4), 0) * width;
	const outChannels = selection ? selection.length : 1;
	// Work follows the stored samples: every channel of every pixel is inflated.
	// A few tall blocks (DWAB holds 256 rows) are worth splitting as well.
	if (counts.length < 2 || counts.length * lines < MIN_PARALLEL_TIFF_STRIPS * 16
		|| width * height * (plan.channelKinds?.length ?? 1) < MIN_PARALLEL_TIFF_PIXELS) { return null; }
	if (!await pool.ensure() || pool.size < 2) { return null; }

	const rows = new Uint32Array(counts.length);
	const offsets = new Uint32Array(counts.length);
	let totalCompressed = 0;
	for (let index = 0; index < counts.length; index++) {
		const row = yCoordinates[index] - dataY;
		if (row !== index * lines || row >= height) { return null; }
		rows[index] = Math.min(lines, height - row);
		offsets[index] = totalCompressed;
		totalCompressed += counts[index];
	}
	if (fileOffsets) {
		if (fileOffsets.length !== chunkCounts.length) { return null; }
		for (let index = 0; index < chunkCounts.length; index++) {
			if (fileOffsets[index] + chunkCounts[index] > compressed.byteLength) { return null; }
		}
	} else if (totalCompressed !== compressed.byteLength) { return null; }

	// Same cost model as the TIFF strips below: compressed plus half the decoded bytes.
	const workerCount = Math.min(pool.size, counts.length);
	const blockCost = (index: number) => counts[index] + 0.5 * rows[index] * rowBytes;
	let totalCost = 0;
	for (let index = 0; index < counts.length; index++) { totalCost += blockCost(index); }
	const target = totalCost / workerCount;
	const ranges: { first: number; last: number }[] = [];
	let cursor = 0;
	for (let workerIndex = 0; workerIndex < workerCount && cursor < counts.length; workerIndex++) {
		const remainingWorkers = workerCount - workerIndex;
		const maxEnd = counts.length - (remainingWorkers - 1);
		let end = cursor;
		let cost = 0;
		while (end < maxEnd && (cost < target || end === cursor)) { cost += blockCost(end++); }
		if (workerIndex === workerCount - 1) { end = counts.length; }
		ranges.push({ first: cursor, last: end });
		cursor = end;
	}

	// Each worker takes its range in jobs of about EXR_JOB_BYTES of output
	// (see poolLanes). The file stays until the last job has gathered its blocks.
	const jobBytes = plan.jobBytes ?? EXR_JOB_BYTES;
	const dispatch = (job: RowJob, workerIndex: number) => {
		const blobStart = offsets[job.first];
		const last = job.last - 1;
		const blobEnd = offsets[last] + counts[last];
		let blob: Uint8Array;
		if (fileOffsets) {
			// Gather this job's blocks out of the file, skipping the block
			// headers between them, into the same layout as a joined plan.
			blob = new Uint8Array(blobEnd - blobStart);
			for (let index = job.first * across, at = 0; index < job.last * across; index++) {
				const start = fileOffsets[index];
				blob.set(compressed.subarray(start, start + chunkCounts[index]), at);
				at += chunkCounts[index];
			}
		} else {
			blob = compressed.slice(blobStart, blobEnd);
		}
		const jobCounts = chunkCounts.slice(job.first * across, job.last * across);
		const jobRows = rows.slice(job.first, job.last);
		const header = zip16 ? undefined : plan.header!.slice();
		const jobY = zip16 ? undefined : plan.yCoordinates.slice(job.first * across, job.last * across);
		return pool.run({
			kind: 'exr-zip',
			blob: blob.buffer,
			counts: jobCounts.buffer,
			rows: jobRows.buffer,
			width,
			kinds: selection ? Array.from(kinds) : undefined,
			selection: selection ? Array.from(selection) : undefined,
			header: header?.buffer,
			yCoordinates: jobY?.buffer,
		}, [blob.buffer, jobCounts.buffer, jobRows.buffer, ...(header && jobY ? [header.buffer, jobY.buffer] : [])], workerIndex);
	};

	const started = performance.now();
	const output = new Float32Array(width * height * outChannels);
	let min = Infinity;
	let max = -Infinity;
	const running = poolLanes(
		ranges.map(range => rowJobs(range, index => rows[index] * width * outChannels * 4, jobBytes)),
		dispatch,
		(job, part) => {
			output.set(part.samples, (yCoordinates[job.first] - dataY) * width * outChannels);
			releaseBuffer(part.samples);
			if (part.min < min) { min = part.min; }
			if (part.max > max) { max = part.max; }
		},
		() => { compressed = plan.compressed = new Uint8Array(0); },
	);
	// Commit output pages while the first jobs inflate, before any part lands.
	if (output.byteLength >= PREFAULT_MIN_BYTES) { prefaultPages(output); }
	try {
		await running;
	} catch (error) {
		console.warn('[StripPool] EXR ZIP range failed, falling back:', error);
		return null;
	}
	const durationMs = performance.now() - started;
	if (output.byteLength >= 64 * 1024 * 1024) {
		pool.retire();
	}
	return { data: output, min, max, workers: ranges.length, durationMs, channels: outChannels };
}

/**
 * A decoder for single CZI subblocks (czi-source.ts) on the pool, or null
 * where no pool of at least two workers can run. `decode` takes the bytes over.
 */
export async function cziTilePool(codec: boolean): Promise<{ size: number, decode: (optionsJson: string, bytes: Uint8Array) => Promise<CziTile> } | null> {
	const activePool = codec ? codecPool : pool;
	try {
		const module = codec ? await (await import('./codec-wasm-wrapper.js')).codecWasmModule() : undefined;
		if (!await activePool.ensure(module)) { return null; }
	} catch { return null; }
	if (activePool.size < 2) { return null; }
	return {
		size: activePool.size,
		decode: async (optionsJson, bytes) => {
			const blob = (bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice()).buffer;
			return (await activePool.run({ kind: 'czi-tile', optionsJson, blob }, [blob])).tile;
		},
	};
}

/**
 * The pool for the bands of one tile-compressed FITS picture (fits-bands.ts),
 * or null when it is unavailable. `done` ends the picture: a large one leaves
 * expanded heaps, which are released before the upload as for TIFF.
 */
export async function fitsBandPool() {
	if (!await pool.ensure() || pool.size < 2) { return null; }
	return {
		size: pool.size,
		run: (job: Record<string, unknown>, transfer: Transferable[], index: number) => pool.run({ kind: 'fits-band', ...job }, transfer, index),
		done: (bytes: number) => { if (bytes >= 32 * 1024 * 1024) { pool.retire(); } },
	};
}

/** Whether the JPEG 2000 decoder named a reason, rather than its worker failing. */
export const isJpeg2000Refusal = (error: unknown): boolean =>
	/^(?:JPEG 2000|Not a JPEG 2000)/.test(error instanceof Error ? error.message : String(error));

/** Below this a JPEG 2000 decodes faster in one go than the pool boots. */
const MIN_PARALLEL_JPEG2000_BYTES = 1024 * 1024;

/** The threshold in use; tests lower it to run the committed (small) samples this way. */
export function minParallelJpeg2000Bytes(): number {
	return (globalThis as any).__tiffVisualizerJp2SharesMinBytes ?? MIN_PARALLEL_JPEG2000_BYTES;
}

/**
 * Decode a standalone JPEG 2000 on the codec pool, or with `dicom` the frame
 * of a DICOM file, whose header then says what the samples mean.
 *
 * Tier-1 decoding is nearly all of the time and every code block is
 * independent, so worker `k` of `n` decodes the blocks at positions `k`, `k +
 * n`, ... in decoding order and returns their dequantized coefficients. One
 * worker's `decode_jpeg2000_from_parts` then puts every block back and runs
 * the unchanged wavelet, colour and output stages, so the samples are exactly
 * the single-call decode's. That last step needs ~19 bytes of WASM heap per
 * sample, which never shrinks: in a pool worker it is released when the pool
 * retires, where on the page it stayed until the viewer closed. Null when the
 * file is small, or the pool is unavailable or lost a worker: the caller then
 * decodes in one call. What the decoder itself refuses is thrown, because the
 * one call would only refuse it again.
 */
export async function decodeJpeg2000BlocksParallel(buffer: ArrayBuffer, options: {
	view?: number;
	/** Halvings of the picture. */
	reduction?: number;
	dicom?: { header: Uint8Array; frameIndex: number };
	/** Ends the decode, whose workers are replaced for the next one. */
	signal?: AbortSignal;
} = {}): Promise<{
	decoded: any;
	workers: number;
	slowestWorkerMs: number;
	finishMs: number;
} | null> {
	const { view, reduction, dicom, signal } = options;
	if (buffer.byteLength < minParallelJpeg2000Bytes()) { return null; }
	try {
		const { codecWasmModule } = await import('./codec-wasm-wrapper.js');
		if (!await codecPool.ensure(await codecWasmModule())) { return null; }
	} catch { return null; }
	const parts = codecPool.size;
	if (parts < 2) { return null; }
	let shares: { coefficients: Float32Array; ms: number }[];
	try {
		// Every worker reads the whole codestream; each gets its own copy.
		shares = await Promise.all(Array.from({ length: parts }, (_, part) => {
			const blob = buffer.slice(0);
			return codecPool.run({ kind: 'jp2-blocks', blob, part, parts, view, reduction }, [blob], part, signal);
		}));
	} catch (error) {
		if (signal?.aborted || isJpeg2000Refusal(error)) { throw error; }
		console.warn('[StripPool] JPEG 2000 code-block share failed, decoding in one call:', error);
		return null;
	}
	let total = 0;
	let slowestWorkerMs = 0;
	for (const share of shares) {
		total += share.coefficients.length;
		slowestWorkerMs = Math.max(slowestWorkerMs, share.ms);
	}
	// A large image's finish needs far more heap than a share; the other
	// workers' heaps are released first rather than with the pool.
	const large = total * 4 >= 64 * 1024 * 1024;
	if (large) { codecPool.trimTo(0); }
	let finished: { decoded: any; ms: number };
	try {
		// The shares move on to the finishing worker without a copy here.
		const blob = buffer.slice(0);
		const shareBuffers = shares.map(share => share.coefficients.buffer);
		finished = await codecPool.run({ kind: 'jp2-finish', blob, parts: shareBuffers, view, reduction, dicom }, [blob, ...shareBuffers], 0, signal);
	} catch (error) {
		if (signal?.aborted || isJpeg2000Refusal(error)) { throw error; }
		console.warn('[StripPool] JPEG 2000 finish failed, decoding in one call:', error);
		return null;
	} finally {
		// Release the expanded worker heaps before the large upload, as for TIFF.
		if (large) { codecPool.retire(); }
	}
	console.log(`[StripPool] JPEG 2000 code blocks decoded in ${parts} shares`);
	return { decoded: finished.decoded, workers: parts, slowestWorkerMs, finishMs: finished.ms };
}

/**
 * Decode a TIFF that is still being read, dispatching each worker's range as
 * soon as its bytes have arrived, so the decode overlaps the read instead of
 * following it. A TIFF too large to display whole yields its bounded preview
 * (`preview`, the decode worker's result shape); others their strips. Only for single-image files whose first IFD, with every value
 * it points at, can be read from the start of the stream; anything else
 * returns null and the caller waits for the whole file as before.
 *
 * `onDispatched` runs once no range will read the stream any more, after
 * which the bootstrap may hand the buffer to another thread.
 */
export type StreamedTiffDecode =
	| { strips: StripParallelResult; preview?: undefined }
	| { preview: Record<string, any>; strips?: undefined };

export async function tryStreamingStripParallelDecode(
	stream: TiffImageStream,
	wasm: any,
	onDispatched?: () => void,
): Promise<StreamedTiffDecode | null> {
	try {
		await stream.whenAvailable(16);
		if (stream.rawPreview) {
			const { head, pixels, min, max } = stream.rawPreview;
			const header = wasm.tiff_preview_header(head);
			try {
				if (!header) { return null; }
				if (header.compression !== 1) { warmDetailPool(); }
				const Carrier = previewCarrier(header.bits_per_sample, header.sample_format);
				const size = Carrier.BYTES_PER_ELEMENT;
				if (pixels.byteLength !== header.width * header.height * (header.channels || 1) * size) { return null; }
				const data = pixels.byteOffset % size || !(pixels.buffer instanceof ArrayBuffer) ? new Carrier(pixels.slice().buffer)
					: new Carrier(pixels.buffer, pixels.byteOffset, pixels.byteLength / size);
				return { preview: previewResult(header, data, min ?? Infinity, max ?? -Infinity, 'wasm (local file preview)', []) };
			} finally { header?.free(); }
		}
		const prefix = await tiffFirstIfdPrefix(stream);
		if (!prefix?.singleImage || !stream.bytes) { return null; }
		await stream.whenAvailable(prefix.needed);
		const head = prefix.metadata();
		let result: StreamedTiffDecode;
		if (wasm?.tiff_preview_reduction?.(head) > 0) {
			const preview = await tryParallelTiffPreview(head, wasm, stream, onDispatched);
			if (!preview) { return null; }
			result = { preview };
		} else {
			const strips = await tryStripParallelDecode(head, wasm, stream, onDispatched);
			if (!strips) { return null; }
			result = { strips };
		}
		// An IFD can put every strip before the last chunk. A failed
		// revision check there invalidates even a completed decode.
		await stream.whenAvailable(stream.total);
		return result;
	} catch (error) {
		console.warn('[StripPool] Streaming decode unavailable, waiting for the whole file:', error);
		return null;
	} finally {
		onDispatched?.();
	}
}

/**
 * Pack one independent range into its final transfer buffer. JPEG Technote 2
 * stores shared tables ending in EOI, followed by blocks beginning with SOI.
 * Remove the adjacent markers as in Rust build_jpeg. Counting first avoids
 * allocating a temporary JPEG per block and copying every block twice.
 */
export function packTiffRange(
	source: Uint8Array, offsets: Float64Array, counts: Float64Array,
	firstBlock: number, lastBlock: number, tables?: Uint8Array | null,
) {
	const head = tables && tables.length >= 2 && tables[tables.length - 2] === 0xff && tables[tables.length - 1] === 0xd9
		? tables.subarray(0, tables.length - 2) : tables;
	const rangeCounts = new Uint32Array(lastBlock - firstBlock);
	let length = 0;
	for (let i = firstBlock; i < lastBlock; i++) {
		// A sparse tile is a zero block, even with shared JPEG tables.
		if (!counts[i]) { continue; }
		const start = offsets[i];
		const skip = head?.length && counts[i] >= 2 && source[start] === 0xff && source[start + 1] === 0xd8 ? 2 : 0;
		const size = counts[i] + (head?.length ?? 0) - skip;
		if (size > 0xffffffff) { throw new RangeError('TIFF block exceeds worker capacity'); }
		rangeCounts[i - firstBlock] = size;
		length += size;
	}
	const blob = new Uint8Array(length);
	let position = 0;
	for (let i = firstBlock; i < lastBlock; i++) {
		if (!counts[i]) { continue; }
		if (head?.length) { blob.set(head, position); position += head.length; }
		const size = rangeCounts[i - firstBlock] - (head?.length ?? 0);
		const end = offsets[i] + counts[i];
		blob.set(source.subarray(end - size, end), position);
		position += size;
	}
	return { blob, rangeCounts };
}

/**
 * A complete source can back a native view without any worker copies.
 * A stream must keep its old fallback because the owner can still transfer it.
 */
export async function decodeCompleteTiffStrips(buffer: ArrayBuffer, metadata: Uint8Array, wasm: any) {
	const started = performance.now();
	const plan = wasm.tiff_float_strip_plan?.(metadata);
	if (!plan) { return null; }
	try {
		// Page 0 of a multi-image file is copied out, as later pages are.
		const native = nativeTiffRaster(buffer, metadata, plan, wasm.tiff_strip_metadata, started, wasm.swap_sample_bytes, 0);
		if (native || !shouldUseParallelTiffPlan(plan, buffer.byteLength)) { return native; }
		return await decodeStripPlan(new Uint8Array(buffer), metadata, wasm, plan, started);
	} finally { plan.free(); }
}

/** The smallest and largest finite sample; the workers' own range is of float32 samples. */
function finiteRange(samples: TiffExactSamples): { min: number, max: number } {
	let min = Infinity;
	let max = -Infinity;
	for (const value of samples) {
		if (!Number.isFinite(value)) { continue; }
		if (value < min) { min = value; }
		if (value > max) { max = value; }
	}
	return { min, max };
}

/**
 * One page of a complete multi-image TIFF from that page's own blocks: copied
 * straight out of the file when it is stored contiguous and uncompressed, or
 * packed into ranges for the strip pool. The ordinary page decode hands the
 * decode worker a copy of the whole file, which WebAssembly copies again into
 * memory that never shrinks, for every page the viewer steps to. A page too
 * small to split goes to one pool worker whole. Null when the page has no strip
 * plan; the caller then decodes it the ordinary way.
 */
export async function decodeTiffPageStrips(buffer: ArrayBuffer, metadata: Uint8Array, wasm: any, pageIndex: number) {
	if (typeof wasm?.tiff_float_strip_plan_page !== 'function' || typeof wasm.tiff_strip_metadata_page !== 'function') { return null; }
	const started = performance.now();
	let plan: any;
	try {
		plan = wasm.tiff_float_strip_plan_page(metadata, pageIndex);
		// Rust inspects JPEG markers for lossless or mislabeled RGB blocks
		// and verifies JPEG 2000 tile dimensions. Other codecs need only the
		// directory for both planning and tags, often KB instead of MB.
		if (plan && metadata.byteLength < buffer.byteLength && needsImageBlocks(plan.compression)) {
			plan.free();
			metadata = new Uint8Array(buffer);
			plan = wasm.tiff_float_strip_plan_page(metadata, pageIndex);
		}
	} catch { return null; }
	if (!plan) { return null; }
	try {
		const readTags = (bytes: Uint8Array) => wasm.tiff_strip_metadata_page(bytes, pageIndex);
		const native = nativeTiffRaster(buffer, metadata, plan, readTags, started, wasm.swap_sample_bytes, pageIndex);
		if (native) { return native; }
		let encoded = 0;
		for (const count of plan.counts as Float64Array) { encoded += count; }
		if (shouldUseParallelTiffPlan(plan, encoded)) {
			return await decodeStripPlan(new Uint8Array(buffer), metadata, wasm, plan, started, undefined, undefined, pageIndex);
		}
		// A strip outside the file would be decoded from zeros; the ordinary
		// decode reports it.
		const { offsets, counts }: { offsets: Float64Array, counts: Float64Array } = plan;
		if (offsets.some((offset, i) => offset + counts[i] > buffer.byteLength)) { return null; }
		const decoded = await decodeStripPlan(new Uint8Array(buffer), metadata, wasm, plan, started, undefined, undefined, pageIndex, 1);
		if (!decoded) { return null; }
		// Keep the decoder range for extended codecs. The integer RGBA
		// range excludes alpha. Preserve unrounded extrema for wide data.
		// Other codecs leave the range to the viewer.
		if (!EXTENDED_TIFF_COMPRESSIONS.has(plan.compression)) { return { ...decoded, min: NaN, max: NaN }; }
		return decoded.exactData ? { ...decoded, ...finiteRange(decoded.exactData) } : decoded;
	} finally { plan.free(); }
}

function needsImageBlocks(compression: number): boolean {
	return compression === 7 || (compression >= 33003 && compression <= 33005) || compression === 34712;
}

/** Direct reads for a page already stored in the order expected by its synthetic IFD. */
export async function decodeDirectPage(source: TiffPageSource, wasm: any) {
	if (typeof wasm?.tiff_float_strip_plan_page !== 'function' || typeof wasm.tiff_strip_metadata_page !== 'function') { return null; }
	const started = performance.now();
	const { header, total } = source;
	const length = total - header.byteLength;
	let plan: any;
	try { plan = wasm.tiff_float_strip_plan_page(header, 0); } catch { return null; }
	if (!plan) { return null; }
	try {
		if (plan.compression === 1) {
			const layout = nativeTiffLayout(plan, total);
			if (!layout || layout.first !== header.byteLength || layout.byteLength !== length || length > 128 * 1024 * 1024) { return null; }
			const pixels = await source.read(header.byteLength, length);
			return nativeTiffRaster(pixels, header, plan, b => wasm.tiff_strip_metadata_page(b, 0), started, undefined, 0, header.byteLength);
		}
		if (needsImageBlocks(plan.compression) || !shouldUseParallelTiffPlan(plan, length, true)) { return null; }
		// Each worker will own a complete sequence of adjacent blocks.
		const offsets: Float64Array = plan.offsets, counts: Float64Array = plan.counts;
		if (offsets.length !== counts.length) { return null; }
		let at = header.byteLength;
		for (let i = 0; i < offsets.length; i++) {
			if (!counts[i] || offsets[i] !== at || counts[i] > 0xffffffff) { return null; }
			at += counts[i];
		}
		if (at !== total) { return null; }
		const result = await decodeStripPlan(header, header, wasm, plan, started, source);
		// PackBits used one worker here. As before, let the viewer measure
		// the range without counting an alpha channel.
		return result && plan.compression === TIFF_COMPRESSION_PACKBITS ? { ...result, min: NaN, max: NaN } : result;
	} finally { plan.free(); }
}

/** Decode the complete file or the verified prefix of a still-arriving stream. */
export async function tryStripParallelDecode(
	buffer: ArrayBuffer | Uint8Array,
	wasm: any,
	stream?: TiffImageStream,
	onDispatched?: () => void,
): Promise<StripParallelResult | null> {
	if (!wasm || typeof wasm.tiff_float_strip_plan !== 'function') { return null; }
	const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
	const planStart = performance.now();
	const metadata = stream ? bytes : await tiffMetadataBytes(bytes);
	let plan: any;
	try { plan = wasm.tiff_float_strip_plan(metadata); } catch { return null; }
	if (!plan) { return null; }
	try {
		if (!shouldUseParallelTiffPlan(plan, stream?.total ?? bytes.byteLength, !!stream)) { return null; }
		// Defer contiguous native data until the complete file has a stable
		// owner. A view created here could detach during bootstrap transfer.
		if (stream) {
			const layout = nativeTiffLayout(plan, stream.total, !!wasm.swap_sample_bytes);
			// A browser stream can already decode separate strips and find
			// their range as they arrive. Only defer those when a bootstrap
			// worker is waiting to assemble them off the main thread.
			if (layout && (!layout.scattered || stream.nativeWorker)) { return null; }
		}
		return await decodeStripPlan(bytes, metadata, wasm, plan, planStart, stream, onDispatched);
	} finally { plan.free(); }
}

let nextPageWorker = 0;

async function decodeStripPlan(
	bytes: Uint8Array, metadata: Uint8Array, wasm: any, plan: any, planStart: number,
	stream?: TiffImageStream | TiffPageSource, onDispatched?: () => void, pageIndex = 0,
	desiredWorkers = parallelTiffWorkerCount(plan),
): Promise<StripParallelResult | null> {
	const stripCount: number = plan.strip_count;
	const width: number = plan.width;
	const height: number = plan.height;

	const activePool = await tiffPool(plan.compression, desiredWorkers);
	if (!activePool) { return null; }

	const channels: number = Number(plan.photometric_interpretation) === 5 ? 3 : plan.channels;
	const offsets: Float64Array = plan.offsets;
	const counts: Float64Array = plan.counts;
	const rowsPerStrip: number = plan.rows_per_strip;
	// One entry per unit for a stripped file; one per tile for a tiled one.
	const blocksPerUnit: number = plan.blocks_per_unit || 1;
	const tileWidth: number = plan.tile_width || 0;
	const tileLength: number = plan.tile_length || 0;
	const blocksAcross: number = plan.blocks_across || 1;
	const lercAdditionalCompression: number = plan.lerc_additional_compression || 0;
	/** Compressed bytes of unit `i`, summed over the blocks it covers. */
	const unitBytes = (i: number) => {
		let total = 0;
		for (let b = 0; b < blocksPerUnit; b++) { total += counts[i * blocksPerUnit + b]; }
		return total;
	};
	const timings: { name: string, durationMs: number }[] = [
		{ name: 'strip-plan', durationMs: performance.now() - planStart },
	];

	// Snapshot the tags before dispatch can release the source buffer.
	const metaStart = performance.now();
	let meta;
	try {
		const tags = pageIndex === 0 ? wasm.tiff_strip_metadata(metadata) : wasm.tiff_strip_metadata_page(metadata, pageIndex);
		try {
			meta = {
				rows_per_strip: tags.rows_per_strip,
				photometric_interpretation: tags.photometric_interpretation, page_count: tags.page_count,
				all_tags_json: tags.all_tags_json, ome_xml: tags.ome_xml,
				geo_json: tags.geo_json, page_directory_json: tags.page_directory_json,
				mislabeled_jpeg: tags.mislabeled_jpeg,
			};
		} finally { tags.free(); }
		timings.push({ name: 'strip-metadata', durationMs: performance.now() - metaStart });
	} catch { return null; }

	// Balance by estimated COST, not strip count or compressed bytes alone. A
	// unit's decode time grows with its compressed bytes (entropy decoding) AND
	// its decoded bytes (inflate output, predictor, copies). Compressed bytes
	// alone overloaded one worker on high-ratio files: on a 5120x5120 RGB8
	// Deflate image the slowest of 8 workers took 23 ms against 14 ms for an
	// even split. Half a cost unit per decoded byte was the best weight across
	// the benchmark corpus (Deflate f32/u16/RGB8, predictors 1/2/3, LZW).
	const workerCount = Math.min(activePool.size, stripCount, desiredWorkers);
	const unitPixels = tileLength > 0 ? blocksAcross * tileWidth * tileLength : width * rowsPerStrip;
	const decodedPerUnit = unitPixels * plan.channels * Math.max(1, plan.bits_per_sample / 8);
	const unitCost = (i: number) => unitBytes(i) + 0.5 * decodedPerUnit;
	let totalBytes = 0;
	for (let i = 0; i < stripCount; i++) { totalBytes += unitCost(i); }
	// As for streamed previews: finer ranges start while the file arrives.
	// PackBits is cheap enough that two ranges per worker keep dispatch low.
	const perWorker = plan.compression === TIFF_COMPRESSION_PACKBITS ? 2 : STREAMED_RANGES_PER_WORKER;
	const rangeCount = Math.min(stripCount, stream ? workerCount * perWorker : workerCount);
	const targetPerRange = totalBytes / rangeCount;

	const ranges: { first: number, last: number }[] = [];
	let cursor = 0;
	for (let w = 0; w < rangeCount && cursor < stripCount; w++) {
		let acc = 0;
		let end = cursor;
		// Always leave at least one strip for each remaining range.
		const maxEnd = stripCount - (rangeCount - w - 1);
		while (end < maxEnd && (acc < targetPerRange || end === cursor)) {
			acc += unitCost(end);
			end++;
		}
		if (w === rangeCount - 1) { end = stripCount; }
		ranges.push({ first: cursor, last: end });
		cursor = end;
	}

	// Report the physical layout. A worker unit may group a row of tiles
	// or a strip from every plane, neither of which is a single stored strip.
	let stripByteCountTotal = 0;
	let stripByteCountMax = 0;
	for (let i = 0; i < counts.length; i++) {
		if (stream && offsets[i] + counts[i] > stream.total) { return null; }
		if (!tileWidth) {
			stripByteCountTotal += counts[i];
			stripByteCountMax = Math.max(stripByteCountMax, counts[i]);
		}
	}
	const raw = carrierFor(plan.bits_per_sample, plan.sample_format);
	// JPEG blocks reach the workers as complete streams; they carry no tables.
	const jpegTables: Uint8Array | null = Number(plan.compression) === 7 ? plan.jpeg_tables : null;
	// Only split bands that need planar consumers. Transposed orientations
	// cannot be placed band by band and are split by the caller if needed.
	const orientationTag = Number(plan.orientation || 1);
	const photometricInterpretation = Number(plan.compression) === 7 && meta?.photometric_interpretation === 6
		? 2 : meta?.photometric_interpretation ?? 1;
	const wantPlanes = channels > 1 && !(orientationTag >= 5 && orientationTag <= 8)
		&& !isPackedTiffRgb(channels, photometricInterpretation, plan.sample_format, plan.bits_per_sample);
	// Waiting ranges can outlive a failed sibling and its freed WASM plan.
	const layout = {
		width, height, channels: plan.channels,
		outputChannels: channels,
		bitsPerSample: plan.bits_per_sample,
		compression: plan.compression,
		rowsPerStrip,
		predictor: plan.predictor,
		sampleFormat: plan.sample_format,
		littleEndian: plan.little_endian,
		planarConfiguration: plan.planar_configuration || 1,
		orientation: plan.orientation || 1,
		tileWidth, tileLength, blocksAcross,
		lercAdditionalCompression,
		photometricInterpretation: plan.photometric_interpretation || 1,
		planes: wantPlanes,
	};
	const workerTimes = new Map<Worker, number>();
	const dispatchStart = performance.now();
	let dispatched = 0;
	let readFailed = false;
	// Several small pages or map tiles can decode at once, one worker each.
	const firstWorker = ranges.length === 1 ? nextPageWorker++ : 0;
	const jobs = ranges.map(async (range, index) => {
		// Blocks, not units: a tile row contributes `blocksPerUnit` of them.
		const firstBlock = range.first * blocksPerUnit;
		const lastBlock = range.last * blocksPerUnit;
		let blob: Uint8Array, rangeCounts: Uint32Array;
		if (stream && 'read' in stream) {
			const start = offsets[firstBlock];
			const end = offsets[lastBlock - 1] + counts[lastBlock - 1];
			try {
				blob = new Uint8Array(await stream.read(start, end - start));
			} catch (error) {
				// A refused or stale range must never be retried as another page.
				readFailed = true;
				throw error;
			}
			rangeCounts = new Uint32Array(counts.subarray(firstBlock, lastBlock));
		} else {
			let source = bytes;
			if (stream && 'whenAvailable' in stream) {
				let rangeEnd = 0;
				for (let i = firstBlock; i < lastBlock; i++) {
					rangeEnd = Math.max(rangeEnd, offsets[i] + counts[i]);
				}
				await stream.whenAvailable(rangeEnd);
				source = stream.bytes!;
				// An earlier range may have triggered a fallback transfer.
				if (source.byteLength === 0) { throw new Error('stream bytes were released'); }
			}
			({ blob, rangeCounts } = packTiffRange(source, offsets, counts, firstBlock, lastBlock, jpegTables));
		}
		if (++dispatched === ranges.length) { onDispatched?.(); }
		return activePool.run({
			raw: !!raw,
			blob: blob.buffer,
			counts: rangeCounts.buffer,
			firstStrip: range.first,
			...layout,
		}, [blob.buffer, rangeCounts.buffer], firstWorker + index, undefined, workerTimes);
	});

	// Copy each range in as it ARRIVES rather than after Promise.all: the
	// workers finish at different times, so the copies hide behind the ranges
	// still decoding instead of running as one serial pass at the end.
	const orientation = Number(plan.orientation || 1);
	const transposed = orientation >= 5 && orientation <= 8;
	const outputWidth = transposed ? height : width;
	const outputHeight = transposed ? width : height;
	const total = outputWidth * outputHeight * channels;
	let data: Float32Array | Uint16Array | Uint8Array =
		raw === 'u8' ? new Uint8Array(total)
			: raw === 'u16' ? new Uint16Array(total)
				: new Float32Array(total);
	const planePixels = outputWidth * outputHeight;
	const planes = wantPlanes
		? Array.from({ length: channels }, () => new (data.constructor as any)(planePixels) as typeof data)
		: undefined;
	// A fresh large buffer is committed page by page on first write, and those
	// faults, not the copy, were most of `strip-assemble`: 400 MB took ~235 ms
	// to fill fresh against ~35 ms once committed. The main thread is idle
	// while the workers decode, so commit the pages now. Nothing has been
	// copied in yet (results arrive on later tasks); only when every range was
	// dispatched synchronously, so a streamed read is never held up.
	// Uncompressed ranges finish before the faults would (43 ms against 54 ms
	// on 100 MB), which would put them back on the critical path.
	if (dispatched === ranges.length && data.byteLength >= PREFAULT_MIN_BYTES && Number(plan.compression) !== 1) {
		const prefaultStart = performance.now();
		prefaultPages(data);
		if (planes) { for (const plane of planes) { prefaultPages(plane); } }
		timings.push({ name: 'strip-prefault', durationMs: performance.now() - prefaultStart });
	}
	// A streamed read dispatches as bytes arrive and the main thread is mostly
	// waiting for them, so commit the pages a slice at a time between chunks.
	// Copies land in arbitrary order, so slices already copied into are skipped.
	const copiedBands: Array<[number, number]> = [];
	let assembled = false;
	let prefaultMs = 0;
	if (dispatched < ranges.length && !transposed && data.byteLength >= PREFAULT_MIN_BYTES && Number(plan.compression) !== 1) {
		const sliceElements = (4 * 1024 * 1024) / data.BYTES_PER_ELEMENT;
		const arrays = [data, ...(planes || [])];
		void (async () => {
			for (const array of arrays) {
				const scale = array === data ? 1 : channels;
				for (let start = 0; start < array.length && !assembled; start += sliceElements) {
					const end = Math.min(array.length, start + sliceElements);
					if (!copiedBands.some(([from, to]) => from < end * scale && to > start * scale)) {
						const sliceStart = performance.now();
						prefaultPages(array.subarray(start, end));
						prefaultMs += performance.now() - sliceStart;
					}
					await new Promise(resolve => setTimeout(resolve, 0));
				}
			}
		})();
	}
	let min = Infinity;
	let max = -Infinity;
	let copyMs = 0;
	/** Copies one range's samples (or the stored samples) to its place. */
	const place = (target: ArrayLike<number> & { set(values: ArrayLike<number>, offset: number): void },
		samples: Float32Array | Uint16Array | Uint8Array | TiffExactSamples, part: any) => {
		if (part.transposed) {
			const bandWidth = Number(part.bandWidth);
			const destinationStart = Number(part.destinationStart);
			for (let row = 0; row < outputHeight; row++) {
				const sourceStart = row * bandWidth * channels;
				const destination = (row * outputWidth + destinationStart) * channels;
				target.set(samples.subarray(sourceStart, sourceStart + bandWidth * channels), destination);
			}
		} else {
			target.set(samples, Number(part.destinationStart) * width * channels);
		}
	};
	// int32/uint32/float64 ranges whose samples f32 rounds send them as
	// `exact`. The first one allocates the stored-sample image; ranges without
	// are exact in the carrier and are copied over from it once all arrived.
	let exactData: TiffExactSamples | undefined;
	const carrierExactParts: any[] = [];
	try {
		await Promise.all(jobs.map(async (job, index) => {
			const part = await job;
			const copyStart = performance.now();
			if (part.exact) {
				exactData ??= new (part.exact.constructor as new (length: number) => TiffExactSamples)(total);
				place(exactData, part.exact, part);
				releaseBuffer(part.exact);
			} else {
				carrierExactParts.push({ transposed: part.transposed, bandWidth: part.bandWidth,
					destinationStart: part.destinationStart, length: part.samples.length });
			}
			if (part.transposed) {
				place(data, part.samples, part);
			} else {
				const bandStart = Number(part.destinationStart) * width * channels;
				copiedBands.push([bandStart, bandStart + part.samples.length]);
				data.set(part.samples, bandStart);
				if (planes) {
					const bandPixels = part.samples.length / channels;
					const at = Number(part.destinationStart) * width;
					for (let c = 0; c < channels; c++) {
						planes[c].set(part.planes.subarray(c * bandPixels, (c + 1) * bandPixels), at);
					}
				}
			}
			releaseBuffer(part.samples);
			releaseBuffer(part.planes);
			copyMs += performance.now() - copyStart;
			if (part.min < min) { min = part.min; }
			if (part.max > max) { max = part.max; }
		}));
	} catch (error) {
		if (readFailed) { throw error; }
		console.warn('[StripPool] Range decode failed, falling back:', error);
		return null;
	} finally {
		assembled = true;
	}
	if (exactData) {
		const exactStart = performance.now();
		const copy = (start: number, length: number) => exactData!.set(data.subarray(start, start + length), start);
		for (const part of carrierExactParts) {
			if (part.transposed) {
				const bandValues = Number(part.bandWidth) * channels;
				for (let row = 0; row < outputHeight; row++) {
					copy((row * outputWidth + Number(part.destinationStart)) * channels, bandValues);
				}
			} else {
				copy(Number(part.destinationStart) * width * channels, part.length);
			}
		}
		timings.push({ name: 'strip-exact', durationMs: performance.now() - exactStart });
	}
	if (prefaultMs > 0) { timings.push({ name: 'strip-prefault-streamed', durationMs: prefaultMs }); }
	timings.push({ name: 'strip-workers', durationMs: performance.now() - dispatchStart });
	// Active decode time across all ranges assigned to the busiest worker.
	timings.push({ name: 'strip-slowest-worker', durationMs: Math.max(0, ...workerTimes.values()) });
	// Sum of the copies themselves; most of this is off the critical path now.
	timings.push({ name: 'strip-assemble', durationMs: copyMs });

	if (orientation !== 1) { timings.push({ name: 'orientation-fused', durationMs: 0 }); }

	// Retire the pool before returning so its expanded WASM heaps are released
	// on this task, ahead of the caller's WebGL upload. Same reasoning as the
	// decode worker's `retireWorker`, and the same 64MB threshold.
	if (data.byteLength >= 64 * 1024 * 1024) {
		if (activePool.retire()) { timings.push({ name: 'strip-pool-retired', durationMs: 0 }); }
	}

	return {
		tileWidth, tileLength,
		tileCount: tileWidth > 0 ? counts.length : 0,
		width: outputWidth, height: outputHeight, channels,
		bitsPerSample: plan.bits_per_sample,
		sampleFormat: plan.sample_format,
		compression: plan.compression,
		predictor: plan.predictor,
		planarConfiguration: plan.planar_configuration || 1,
		rowsPerStrip: meta.rows_per_strip,
		stripCount: tileWidth ? 0 : counts.length,
		stripByteCountTotal, stripByteCountMax,
		directDecode: plan.compression === 1 && !tileWidth,
		// JPEG decodes YCbCr to RGB, as the whole-image path reports it.
		photometricInterpretation,
		pageCount: meta?.page_count ?? 1,
		allTagsJson: meta?.all_tags_json ?? '[]',
		omeXml: meta?.ome_xml || undefined,
		geoJson: meta?.geo_json || undefined,
		pageDirectoryJson: meta?.page_directory_json || undefined,
		...(meta?.mislabeled_jpeg ? { mislabeledJpeg: true } : {}),
		data,
		...(exactData ? { exactData } : {}),
		planes,
		min, max,
		workers: workerTimes.size,
		timings,
	};
}
