import { channelSamples, type MeasurementSource } from './measure/types.js';

/** Share of the samples left out at each end, as the Channels panel's Auto does. */
const CLIPPED = 0.001;
/** Enough samples for a steady 0.1% tail; larger images are read at even steps. */
const MAX_SAMPLES = 1_000_000;

/**
 * The range that holds all but the lowest and highest 0.1% of the samples, so
 * a few hot pixels do not flatten the picture. Colour channels count together,
 * an alpha channel does not. Null when nearly all samples are the same.
 */
export function robustRange(source: MeasurementSource, clipped = CLIPPED): { min: number; max: number } | null {
	const pixels = source.width * source.height;
	const channels = source.channels === 2 || source.channels === 4 ? source.channels - 1 : source.channels;
	let step = Math.max(1, Math.ceil(pixels * channels / MAX_SAMPLES));
	// Stepping by a divisor of the width would read the same columns in every row.
	while (step > 1 && source.width % step === 0) { step++; }
	const values: number[] = [];
	for (let channel = 0; channel < channels; channel++) {
		const { array, stride, offset } = channelSamples(source, channel);
		if (!array) { continue; }
		for (let pixel = 0; pixel < pixels; pixel += step) {
			const value = Number(array[pixel * stride + offset]);
			if (Number.isFinite(value) && value !== source.nodataValue) { values.push(value); }
		}
	}
	const sorted = Float64Array.from(values).sort();
	const last = sorted.length - 1;
	const min = sorted[Math.round(last * clipped)];
	const max = sorted[Math.round(last * (1 - clipped))];
	return max > min ? { min, max } : null;
}
