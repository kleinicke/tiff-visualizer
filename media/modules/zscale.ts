/**
 * The zscale display range of IRAF and DS9: the values a straight line fitted
 * to the sorted samples spans, steepened by the contrast. A few saturated stars
 * or hot pixels do not move it, unlike the plain maximum. The constants and the
 * rejection rule are those of astropy's `ZScaleInterval`.
 *
 * Computed here rather than in the decoder because it needs samples of the
 * whole picture, and a large one arrives as bands or as a reduced overview.
 */
const SAMPLES = 1000;
const CONTRAST = 0.25;
const MAX_REJECT = 0.5;
const MIN_PIXELS = 5;
const REJECT_SIGMA = 2.5;
const MAX_ITERATIONS = 5;

function gcd(a: number, b: number): number {
	return b === 0 ? a : gcd(b, a % b);
}

/**
 * About `SAMPLES` finite samples spread over the picture, sorted. The step has
 * no common factor with the row length, so they do not share a few columns.
 */
function sample(data: ArrayLike<number>, rowLength: number): Float64Array {
	let step = Math.max(1, Math.floor(data.length / SAMPLES));
	while (gcd(step, Math.max(1, rowLength)) !== 1) { step++; }
	const spread: number[] = [];
	for (let i = 0; i < data.length; i += step) {
		if (Number.isFinite(data[i])) { spread.push(data[i]); }
	}
	// A frame that is mostly blank: spread the samples over its finite ones.
	if (step > 1 && spread.length < SAMPLES / 4) {
		let finite = 0;
		for (let i = 0; i < data.length; i++) { if (Number.isFinite(data[i])) { finite++; } }
		const every = Math.max(1, Math.floor(finite / SAMPLES));
		spread.length = 0;
		for (let i = 0, seen = 0; i < data.length; i++) {
			if (Number.isFinite(data[i]) && seen++ % every === 0) { spread.push(data[i]); }
		}
	}
	return Float64Array.from(spread).sort();
}

/** The limits for sorted samples. */
export function zscaleLimits(samples: Float64Array): { min: number; max: number } {
	const count = samples.length;
	const first = samples[0], last = samples[count - 1];
	const minGood = Math.max(MIN_PIXELS, Math.floor(count * MAX_REJECT));
	const grow = Math.max(1, Math.floor(count * 0.01));
	const after = Math.floor((grow - 1) / 2);
	let bad = new Uint8Array(count);
	let good = count, lastGood = count + 1, slope = 0;
	for (let pass = 0; pass < MAX_ITERATIONS && good < lastGood && good >= minGood; pass++) {
		let meanX = 0, meanY = 0;
		for (let i = 0; i < count; i++) { if (!bad[i]) { meanX += i; meanY += samples[i]; } }
		meanX /= good;
		meanY /= good;
		let variance = 0, covariance = 0;
		for (let i = 0; i < count; i++) {
			if (!bad[i]) { variance += (i - meanX) ** 2; covariance += (i - meanX) * (samples[i] - meanY); }
		}
		slope = variance > 0 ? covariance / variance : 0;
		const residual = (i: number) => samples[i] - (meanY + slope * (i - meanX));
		// The residuals of a least-squares line average to zero.
		let squares = 0;
		for (let i = 0; i < count; i++) { if (!bad[i]) { squares += residual(i) ** 2; } }
		const threshold = REJECT_SIGMA * Math.sqrt(squares / good);
		const marked = bad.map((flag, i) => flag || Math.abs(residual(i)) > threshold ? 1 : 0);
		// Reject the neighbours of a rejected sample as well.
		bad = marked.map((_, i) => marked.subarray(Math.max(0, i + after + 1 - grow), i + after + 1).includes(1) ? 1 : 0);
		lastGood = good;
		good = bad.reduce((sum, flag) => sum + (flag ? 0 : 1), 0);
	}
	if (good < minGood) { return { min: first, max: last }; }
	slope /= CONTRAST;
	const center = Math.floor((count - 1) / 2);
	const median = (samples[center] + samples[Math.floor(count / 2)]) / 2;
	return { min: Math.max(first, median - (center - 1) * slope), max: Math.min(last, median + (count - center) * slope) };
}

/** The zscale range of `data`, or null when it is blank or flat and the full range has to do. */
export function zscale(data: ArrayLike<number>, rowLength: number): { min: number; max: number } | null {
	const samples = sample(data, rowLength);
	if (!samples.length) { return null; }
	const { min, max } = zscaleLimits(samples);
	return max > min ? { min, max } : null;
}
