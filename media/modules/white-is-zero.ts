/**
 * `WhiteIsZero` TIFFs keep their stored values for the picker, histogram and
 * measurements; only what is painted is inverted. Rather than teach every CPU
 * and GPU render path to do that, this hands them a mirrored copy (`pivot - v`)
 * with the display range mirrored to match.
 */
import type { ImageSettings } from './settings-manager.js';

type Samples = Uint8Array | Uint16Array | Float32Array;
type Range = { min: number, max: number };

export function mirrorWhiteIsZero(source: {
	data: Samples,
	channels: number,
	isFloat: boolean,
	/** Value that is painted black: the type maximum, or 1 for float. */
	pivot: number,
	settings: ImageSettings,
	stats: Range | null,
	nodata: number | undefined,
}): { data: Samples, settings: ImageSettings, stats: Range | null, nodata: number | undefined } {
	const { data, channels, isFloat, pivot, settings, stats, nodata } = source;
	const mirrored = data.slice();
	// Two channels are gray plus alpha; alpha is coverage, not intensity.
	const alphaStride = channels === 2 ? 2 : 0;
	for (let i = 0; i < mirrored.length; i++) {
		if (alphaStride && i % alphaStride === 1) { continue; }
		mirrored[i] = pivot - data[i];
	}
	const mirror = (range: Range, about: number): Range => ({ min: about - range.max, max: about - range.min });
	const normalization = settings.normalization;
	// A typed-in range is in 0..1 rather than sample units in normalized mode.
	const rangePivot = settings.normalizedFloatMode && !isFloat ? 1 : pivot;
	return {
		data: mirrored,
		settings: normalization?.min !== undefined && normalization.max !== undefined
			? { ...settings, normalization: { ...normalization, ...mirror(normalization as Range, rangePivot) } }
			: settings,
		stats: stats && mirror(stats, pivot),
		nodata: nodata === undefined ? undefined : pivot - nodata,
	};
}
