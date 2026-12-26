"use strict";

/**
 * How stored samples and value ranges are written out. Readouts use plain
 * decimal notation with six decimals on purpose; the rules here only step in
 * where that would drop the digits of a small value: a flux of 1.6e-17 is not
 * "0", and a range up to 0.0004 is not "0.00".
 */

/** Values from here on keep at least three significant digits in six decimals. */
const FIXED_NOTATION_FROM = 1e-3;

/** A small value six decimals would misstate, with six significant digits; else null. */
function smallValueText(value: number): string | null {
	if (value === 0 || !(Math.abs(value) < FIXED_NOTATION_FROM)) { return null; }
	const precise = Number(value.toPrecision(6));
	return Number(value.toFixed(6)) === precise ? null : String(precise);
}

/** A float sample without trailing zeros: 0.25, 0.0000123457, 1.61e-17, NaN, Inf. */
export function sampleText(value: number): string {
	if (Number.isNaN(value)) { return 'NaN'; }
	if (value === Infinity) { return 'Inf'; }
	if (value === -Infinity) { return '-Inf'; }
	return smallValueText(value) ?? parseFloat(value.toFixed(6)).toString();
}

/** The same with all six decimals, for readouts that keep a steady width. */
export function paddedSampleText(value: number): string {
	return smallValueText(value) ?? value.toFixed(6);
}

/** "[0.00, 1.00]", with more digits where two decimals make distinct ends equal. */
export function rangeText(min: number, max: number): string {
	const fixed = `[${min.toFixed(2)}, ${max.toFixed(2)}]`;
	if (min === max) { return min !== 0 && Number(min.toFixed(2)) === 0 ? `[${sampleText(min)}, ${sampleText(max)}]` : fixed; }
	if (Number(min.toFixed(2)) !== Number(max.toFixed(2))) { return fixed; }
	for (let digits = 3; digits <= 17; digits++) {
		const low = Number(min.toPrecision(digits)), high = Number(max.toPrecision(digits));
		if (low !== high) { return `[${low}, ${high}]`; }
	}
	return `[${min}, ${max}]`;
}
