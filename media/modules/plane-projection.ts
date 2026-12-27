/**
 * Projections: one picture of all planes along an axis (Z, T, a detector axis).
 *
 * Planes are added one after another, so a stack of any depth needs only the
 * accumulator beside the plane being read. The loops run on the decoder's own
 * arrays; handing each plane to WebAssembly would copy it first, which costs
 * about as much as the loop.
 */
import { ImageStatsCalculator } from './normalization-helper.js';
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

type Samples = ArrayLike<number>;

/** NaN counts as no sample: it neither wins a maximum nor lowers a mean. */
export class ProjectionAccumulator {
	private readonly values: Float32Array | Float64Array;
	private readonly counts: Uint32Array | null;

	constructor(private readonly method: ProjectionMethod, length: number, exact = false) {
		const adds = method === 'sum' || method === 'mean';
		this.values = adds ? new Float64Array(length) : (exact ? new Float64Array(length) : new Float32Array(length)).fill(NaN);
		this.counts = adds ? new Uint32Array(length) : null;
	}

	add(plane: Samples): void {
		const { values, counts, method } = this;
		const length = values.length;
		if (counts) {
			for (let i = 0; i < length; i++) {
				const value = plane[i];
				if (value === value) { values[i] += value; counts[i]++; }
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
	}

	/** Call once, after the last plane. */
	finish(): Float32Array | Float64Array {
		const { values, counts, method } = this;
		if (counts) {
			for (let i = 0; i < values.length; i++) {
				if (!counts[i]) { values[i] = NaN; } else if (method === 'mean') { values[i] /= counts[i]; }
			}
		}
		return values;
	}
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
	const accumulator = new ProjectionAccumulator(projection.method, shown.data.length, !!shown.exactData);
	let used = 0, missing = 0, unreadable = 0, failure: unknown;
	for (let index = 0; index < total; index++) {
		if (index !== current) { host.onProgress?.(index, total); }
		let plane = shown;
		if (index !== current) {
			try {
				plane = await decode(index);
			} catch (error) {
				if (host.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) { throw error; }
				failure = error;
				unreadable++;
				continue;
			}
		}
		if (host.signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		if (plane.metadata?.frameMissing) { missing++; continue; }
		if (plane.width !== shown.width || plane.height !== shown.height || plane.channels !== shown.channels) { unreadable++; continue; }
		accumulator.add(plane.exactData ?? plane.data);
		used++;
	}
	if (!used) { throw failure ?? new Error(`No plane along ${projection.axis} could be read`); }
	if (unreadable) { console.warn('[Projection] planes left out:', unreadable, failure); }

	const values = accumulator.finish();
	const data = values instanceof Float32Array ? values : new Float32Array(values);
	// Sums of integers can need more digits than float32 has; means are float32 by nature.
	const exact = values instanceof Float64Array && (projection.method !== 'mean' || !!shown.exactData)
		&& values.some((value, i) => value === value && data[i] !== value) ? values : undefined;
	const left = [
		missing ? `${missing} not in the file` : '',
		unreadable ? `${unreadable} could not be read` : '',
	].filter(Boolean).join(', ');
	const { exactData: _exactData, ...rest } = shown;
	let validCount = 0;
	for (let i = 0; i < values.length; i++) { if (Number.isFinite(values[i])) { validCount++; } }
	return {
		...rest,
		data,
		...(exact ? { exactData: exact as Float64Array<ArrayBuffer> } : {}),
		stats: ImageStatsCalculator.calculateFloatStats(data, shown.width, shown.height, shown.channels),
		validCount,
		nonFiniteCount: values.length - validCount,
		numericDomain: projectedDomain(shown.numericDomain, projection.method, used),
		metadata: {
			...metadata,
			frameMissing: undefined,
			projection,
			notice: `${PROJECTION_NAMES[projection.method]} of ${used} planes along ${selector.label ?? projection.axis}${left ? ` (${left})` : ''}`,
		},
	};
}
