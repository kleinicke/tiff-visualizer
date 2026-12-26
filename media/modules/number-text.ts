"use strict";

/**
 * How stored float samples are written out. Readouts use plain decimal notation
 * with six decimals on purpose; the rule here only steps in where that would
 * drop the digits of a small value: a flux of 1.6e-17 is not "0". Display
 * ranges have their own text, see `shared/number-format.ts`.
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
