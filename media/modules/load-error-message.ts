/**
 * Rewords decoder and network failures for the error view.
 *
 * Decoders report what they hit, in their own terms; the reader needs to know
 * what is wrong with the file and what to do next. Messages that already say
 * so pass through unchanged.
 */

const TRUNCATED = /failed to fill whole buffer|invalid: reference to missing bytes/g;
/** How Chromium, Firefox and Safari word a fetch the browser refused or lost. */
const FETCH_FAILED = /Failed to fetch|NetworkError when attempting to fetch resource|Load failed/;
const NOT_A_TIFF = /TIFF signature not found/;

export const GENERIC_LOAD_ERROR = 'An error occurred while loading the image.';

export function describeLoadError(message: string): string {
	if (!message) { return GENERIC_LOAD_ERROR; }
	if (NOT_A_TIFF.test(message)) {
		// Both TIFF decoders fail on the first bytes; their two wordings add nothing.
		return 'This is not a TIFF file, or its header is damaged: the file does not start with a TIFF signature. '
			+ 'If it is another image format, give it the matching file extension.';
	}
	// Rust's I/O wording for a short read says nothing about the file.
	const reworded = message.replace(TRUNCATED, 'the file ends early (it is truncated or damaged)');
	if (FETCH_FAILED.test(reworded)) {
		// A cross-origin refusal reaches script without a reason, so the advice
		// has to cover the whole class.
		return `${reworded}. The host could not be reached, or it does not allow this page to read its files. `
			+ 'Downloading the file and opening the local copy always works.';
	}
	return reworded;
}
