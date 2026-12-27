/**
 * `WhiteIsZero` TIFFs keep their stored values for the picker, histogram and
 * measurements; only what is painted is inverted. The samples are painted as
 * `pivot - v` over a display range mirrored to match. The shader subtracts by
 * itself (`mirrorPivot`), so a range change reuses its texture; the CPU
 * renderer is handed a mirrored copy.
 */
import type { ImageSettings } from './settings-manager.js';

type Samples = Uint8Array | Uint16Array | Float32Array;
type Range = { min: number, max: number };

/** The samples as painted, for renderers that cannot subtract on their own. */
export function mirrorSamples<T extends Samples>(data: T, channels: number, pivot: number): T {
	const mirrored = data.slice() as T;
	// Two channels are gray plus alpha; alpha is coverage, not intensity.
	const alphaStride = channels === 2 ? 2 : 0;
	for (let i = 0; i < mirrored.length; i++) {
		if (alphaStride && i % alphaStride === 1) { continue; }
		mirrored[i] = pivot - data[i];
	}
	return mirrored;
}

/** The display range that goes with mirrored samples. */
export function mirrorDisplay(source: {
	isFloat: boolean,
	/** Sum of the minimum and maximum sample values, or 1 for float. */
	pivot: number,
	settings: ImageSettings,
	stats: Range | null,
}): { settings: ImageSettings, stats: Range | null } {
	const { isFloat, pivot, settings, stats } = source;
	const mirror = (range: Range, about: number): Range => ({ min: about - range.max, max: about - range.min });
	const normalization = settings.normalization;
	// A typed-in range is in 0..1 rather than sample units in normalized mode.
	const rangePivot = settings.normalizedFloatMode && !isFloat ? 1 : pivot;
	return {
		settings: normalization?.min !== undefined && normalization.max !== undefined
			? { ...settings, normalization: { ...normalization, ...mirror(normalization as Range, rangePivot) } }
			: settings,
		stats: stats && mirror(stats, pivot),
	};
}
