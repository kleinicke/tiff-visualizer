/**
 * A number typed into an input box. The whole text must be the number:
 * `parseFloat` read "0,5" as 0 and "12px" as 12 without a word. A decimal comma
 * ("0,5", as German and many other locales write it) is accepted when the text
 * has no point; non-finite values are not numbers here. Returns NaN otherwise.
 */
export function parseUserNumber(text: string): number {
	let value = text.trim();
	if (!value) {
		return NaN;
	}
	if (!value.includes('.') && /^[+-]?\d*,\d+(?:e[+-]?\d+)?$/i.test(value)) {
		value = value.replace(',', '.');
	}
	const number = Number(value);
	return Number.isFinite(number) ? number : NaN;
}

/** The input box message for text that is not a usable number, or null. */
export function userNumberError(text: string, check?: (value: number) => string | null): string | null {
	const value = parseUserNumber(text);
	if (Number.isNaN(value)) {
		return 'Please enter a valid number, such as 0.5 or 0,5.';
	}
	return check ? check(value) : null;
}
