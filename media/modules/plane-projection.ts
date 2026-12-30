/**
 * Projections: one picture of all planes along an axis (Z, T, a detector axis).
 *
 * Planes are added one after another, so a stack of any depth needs only the
 * accumulator beside the plane being read. Large planes use the shared WASM
 * instance in bounded chunks. Small planes and hosts without WASM use the
 * decoder's arrays directly.
 */
import { PerfTrace } from './perf-trace.js';
import { ImageStatsCalculator } from './normalization-helper.js';
import { getWasmModule, getWasmModuleSync } from './tiff-wasm-wrapper.js';
import type { ScientificDecodedImage } from './types.js';

export const PROJECTION_METHODS = ['max', 'mean', 'sum', 'min'] as const;
export type ProjectionMethod = typeof PROJECTION_METHODS[number];
export const PROJECTION_NAMES: Record<ProjectionMethod, string> = { max: 'Maximum', mean: 'Mean', sum: 'Sum', min: 'Minimum' };

export interface PlaneProjection {
	axis: string;
	method: ProjectionMethod;
}

/** Axes that count planes of one picture; channels, positions and scenes are not. */
const PROJECTABLE_AXIS = /^(?:[ZTHRIVUW]|Frame|Page|Axis \d+)$/;

/** The axes of a decoder's `selectors` that can be projected. */
export function projectableAxes(metadata: Record<string, any> | null | undefined): string[] {
	const selectors: any[] = Array.isArray(metadata?.selectors) ? metadata!.selectors : [];
	return selectors.filter(selector => PROJECTABLE_AXIS.test(String(selector?.name)) && Number(selector.size) > 1).map(selector => String(selector.name));
}

/** A projection from saved state, or undefined when it is not one. */
export function readProjection(value: any): PlaneProjection | undefined {
	return typeof value?.axis === 'string' && PROJECTION_METHODS.includes(value.method) ? { axis: value.axis, method: value.method } : undefined;
}

type Samples = ScientificDecodedImage['data'] | Float64Array | Uint32Array | Int32Array;

// At most two 512 KiB spans and one 256 KiB count span cross the WASM
// boundary at a time. Integer inputs reuse one conversion buffer.
const SPAN = 65536;
const NO_GAPS = new Uint32Array(0);

/** NaN counts as no sample: it neither wins a maximum nor lowers a mean. */
class ProjectionAccumulator {
	private values: Float32Array | Float64Array;
	private planes = 0;
	private missing?: Uint32Array;
	private scratch?: Float32Array | Float64Array;

	constructor(private readonly method: ProjectionMethod, length: number, exact = false) {
		this.values = method === 'sum' || method === 'mean' || exact ? new Float64Array(length) : new Float32Array(length);
	}

	add(plane: Samples, exact = false): void {
		// A lossless display plane does not need its own exact array. Another
		// plane of this same stack may have a value outside float32 precision.
		if (exact && this.values instanceof Float32Array) { this.values = new Float64Array(this.values); }
		const { values, method } = this;
		const length = values.length;
		const adds = method === 'sum' || method === 'mean';
		const wasm = length >= SPAN && getWasmModuleSync();
		if (!adds && !this.planes) {
			values.set(plane);
		} else if (wasm?.projection_sum_f32) {
			this.addChunks(plane, adds, wasm);
		} else if (adds) {
			// Normally every pixel contributes. Count only gaps, allocating a
			// count plane only when the first one occurs.
			for (let i = 0; i < length; i++) {
				const value = plane[i];
				if (value === value) { values[i] += value; }
				else { (this.missing ??= new Uint32Array(length))[i]++; }
			}
		} else if (method === 'max') {
			for (let i = 0; i < length; i++) {
				const value = plane[i], best = values[i];
				if (value > best || best !== best) { values[i] = value; }
			}
		} else {
			for (let i = 0; i < length; i++) {
				const value = plane[i], best = values[i];
				if (value < best || best !== best) { values[i] = value; }
			}
		}
		this.planes++;
	}

	private addChunks(plane: Samples, adds: boolean, wasm: typeof import('../wasm/tiff-wasm.js')): void {
		const wide = adds ? plane instanceof Float64Array || plane instanceof Uint32Array || plane instanceof Int32Array
			: this.values instanceof Float64Array;
		const Input = wide ? Float64Array : Float32Array;
		for (let start = 0; start < plane.length; start += SPAN) {
			const source = plane.subarray(start, start + SPAN);
			let part: Float32Array | Float64Array;
			if (source instanceof Input) {
				part = source;
			} else {
				if (!(this.scratch instanceof Input)) { this.scratch = new Input(SPAN); }
				this.scratch.set(source);
				part = this.scratch.subarray(0, source.length);
			}
			const dest = this.values.subarray(start, start + SPAN);
			if (!adds) {
				if (dest instanceof Float64Array && part instanceof Float64Array) {
					wasm.projection_extrema_f64(dest, part, this.method === 'max');
				} else if (dest instanceof Float32Array && part instanceof Float32Array) {
					wasm.projection_extrema_f32(dest, part, this.method === 'max');
				} else { throw new Error('Projection sample precision changed within a plane'); }
				continue;
			}
			const counts = this.missing?.subarray(start, start + SPAN) ?? NO_GAPS;
			// Sum and mean always accumulate in double precision.
			const gaps = part instanceof Float64Array
				? wasm.projection_sum_f64(dest as Float64Array, part, counts)
				: wasm.projection_sum_f32(dest as Float64Array, part, counts);
			if (gaps) {
				// Only the first span with a gap needs a second look. Subsequent
				// spans update the counters as they add each sample.
				const missing = this.missing = new Uint32Array(this.values.length);
				for (let i = 0; i < part.length; i++) {
					if (Number.isNaN(part[i])) { missing[start + i] = 1; }
				}
			}
		}
	}

	/** Call once, after the last plane. */
	finish(): { values: Float32Array | Float64Array; validCount?: number; rounded?: boolean } {
		const { values, planes, missing, method } = this;
		const finish = values.length >= SPAN && getWasmModuleSync()?.projection_finish_f64;
		if (finish && values instanceof Float64Array) {
			let validCount = 0, rounded = false;
			for (let start = 0; start < values.length; start += SPAN) {
				const span = values.subarray(start, start + SPAN);
				const gaps = missing?.subarray(start, start + SPAN) ?? NO_GAPS;
				const summary = finish(span, gaps, planes, method === 'mean');
				validCount += summary & 0x7fffffff;
				rounded ||= summary >= 0x80000000;
			}
			return { values, validCount, rounded };
		}
		if (missing) {
			for (let i = 0; i < values.length; i++) {
				const count = planes - missing[i];
				if (!count) { values[i] = NaN; } else if (method === 'mean') { values[i] /= count; }
			}
		} else if (method === 'mean') {
			for (let i = 0; i < values.length; i++) { values[i] /= planes; }
		}
		return { values };
	}
}

type Domain = ScientificDecodedImage['numericDomain'];

/** TIFF pages of equal dimensions can store samples at different precisions.
 * Keep the widest type, or use floating point for a mix of numeric kinds. */
function commonDomain(a: Domain, b: Domain): Domain {
	if (a.sampleFormat === b.sampleFormat) { return a.bitsPerSample >= b.bitsPerSample ? a : b; }
	return {
		sampleFormat: 3, bitsPerSample: 64, sourceNumericType: 'float64',
		typeMin: Math.min(a.typeMin, b.typeMin), typeMax: Math.max(a.typeMax, b.typeMax),
	};
}

/** The numeric range of a projection of `planes` planes of `domain`. */
function projectedDomain(domain: ScientificDecodedImage['numericDomain'], method: ProjectionMethod, planes: number): ScientificDecodedImage['numericDomain'] {
	const integer = domain.sampleFormat !== 3;
	if (!integer || method === 'max' || method === 'min') { return domain; }
	return method === 'mean'
		? { ...domain, bitsPerSample: 32, sampleFormat: 3, sourceNumericType: 'float32' }
		: { ...domain, bitsPerSample: 32, sourceNumericType: domain.typeMin < 0 ? 'int32' : 'uint32', typeMin: domain.typeMin * planes, typeMax: domain.typeMax * planes };
}

/**
 * Project the axis through `shown`, a decoded plane, whose siblings `decode`
 * supplies. Planes that were never stored are left out rather than counted as
 * black. Returns `shown` when the axis does not exist here.
 */
export async function projectPlanes(
	shown: ScientificDecodedImage,
	projection: PlaneProjection,
	decode: (index: number) => Promise<ScientificDecodedImage>,
	host: { signal?: AbortSignal, onProgress?: (done: number, total: number) => void },
): Promise<ScientificDecodedImage> {
	const metadata = shown.metadata || {};
	if (!projectableAxes(metadata).includes(projection.axis)) { return shown; }
	const selector = metadata.selectors.find((entry: any) => entry.name === projection.axis);
	const total = Number(selector.size);
	const current = Number(metadata.selectedIndices?.[projection.axis]) || 0;
	host.signal?.throwIfAborted();
	// Some readers time their own fetch and decode. Charge only the time
	// they have left unmarked to obtaining the source planes.
	PerfTrace.mark('projection-planes');
	// The first plane may come from a worker. Start the page module alongside
	// the next read, keeping projection available even if it cannot load.
	if (shown.data.length >= SPAN && !getWasmModuleSync()) { void getWasmModule(); }
	const accumulator = new ProjectionAccumulator(projection.method, shown.data.length, !!shown.exactData);
	PerfTrace.mark('projection');
	let used = 0, missing = 0, unreadable = 0, failure: unknown;
	let hasExact = false;
	let domain: Domain | undefined;
	for (let index = 0; index < total; index++) {
		host.signal?.throwIfAborted();
		if (index !== current) { host.onProgress?.(index, total); }
		let plane = shown;
		if (index !== current) {
			try {
				plane = await decode(index);
			} catch (error) {
				if (host.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) { throw error; }
				PerfTrace.mark('projection-planes');
				failure = error;
				unreadable++;
				continue;
			}
		}
		if (host.signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		if (index !== current) { PerfTrace.mark('projection-planes'); }
		if (plane.metadata?.frameMissing) { missing++; continue; }
		const samples = plane.exactData ?? plane.data;
		if (plane.width !== shown.width || plane.height !== shown.height || plane.channels !== shown.channels
			|| samples.length !== shown.data.length) { unreadable++; continue; }
		domain = domain ? commonDomain(domain, plane.numericDomain) : plane.numericDomain;
		hasExact ||= !!plane.exactData;
		accumulator.add(samples, !!plane.exactData);
		PerfTrace.mark('projection');
		used++;
	}
	if (!used || !domain) { throw failure ?? new Error(`No plane along ${projection.axis} could be read`); }
	if (unreadable) { console.warn('[Projection] planes left out:', unreadable, failure); }

	const result = accumulator.finish();
	const { values } = result;
	const data = values instanceof Float32Array ? values : new Float32Array(values);
	PerfTrace.mark('projection');
	// Keep the full result only if a readout would lose precision. Count
	// finite values in the same pass, even when float32 overflows.
	// The scalar scan already counts finite samples. Use that result only
	// when it includes all channels and the carrier has not lost precision.
	const range = values instanceof Float32Array && values.length >= 1 << 20 && (shown.channels === 1 || shown.channels === 3)
		? getWasmModuleSync()?.scalarRange(data) : null;
	let validCount = 0;
	let rounded = false;
	if (result.validCount !== undefined) {
		validCount = result.validCount;
		rounded = !!result.rounded && (projection.method !== 'mean' || hasExact);
	} else if (range) {
		validCount = range.validCount;
		PerfTrace.mark('stats');
	} else if (values instanceof Float64Array && (projection.method !== 'mean' || hasExact)) {
		for (let i = 0; i < values.length; i++) {
			const value = values[i];
			if (Number.isFinite(value)) {
				validCount++;
				if (data[i] !== value) { rounded = true; }
			}
		}
	} else {
		for (let i = 0; i < values.length; i++) { if (Number.isFinite(values[i])) { validCount++; } }
	}
	const left = [
		missing ? `${missing} not in the file` : '',
		unreadable ? `${unreadable} could not be read` : '',
	].filter(Boolean).join(', ');
	const { exactData: _exactData, ...rest } = shown;
	return {
		...rest,
		data,
		...(rounded ? { exactData: values as Float64Array<ArrayBuffer> } : {}),
		stats: range ? { min: range.min, max: range.max } : ImageStatsCalculator.calculateFloatStats(data, shown.width, shown.height, shown.channels),
		validCount,
		nonFiniteCount: values.length - validCount,
		numericDomain: projectedDomain(domain, projection.method, used),
		metadata: {
			...metadata,
			frameMissing: undefined,
			projection,
			notice: `${PROJECTION_NAMES[projection.method]} of ${used} planes along ${selector.label ?? projection.axis}${left ? ` (${left})` : ''}`,
		},
	};
}
