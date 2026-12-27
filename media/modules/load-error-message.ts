/**
 * Rewords decoder and network failures for the error view.
 *
 * Decoders report what they hit, in their own terms; the reader needs to know
 * what is wrong with the file and what to do next. Messages that already say
 * so pass through unchanged.
 */

const TRUNCATED = /failed to fill whole buffer|invalid: reference to missing bytes/g;
/**
 * How browsers word a fetch they refused or lost. The text is not standardised
 * (only the TypeError is), and it reaches this module as a string, so the list
 * is deliberately wide: Chromium "Failed to fetch"; Firefox "NetworkError when
 * attempting to fetch resource."; Safari "Load failed", or one of its system
 * network sentences; Node-based hosts "fetch failed"; older polyfills "Network
 * request failed".
 */
const FETCH_FAILED = new RegExp([
	'Failed to fetch',
	'NetworkError when attempting to fetch resource',
	'Load failed',
	'fetch failed',
	'Network request failed',
	'The network connection was lost',
	'The Internet connection appears to be offline',
	'A server with the specified hostname could not be found',
	'Could not connect to the server',
].join('|'), 'i');
const NOT_A_TIFF = /TIFF signature not found|Not a TIFF file/;

export const GENERIC_LOAD_ERROR = 'An error occurred while loading the image.';

/** Shown instead of a decoder error when the file has no bytes at all. */
export function emptyFileMessage(resource: string): string {
	const raw = resource.split(/[?#]/)[0].split(/[\\/]/).pop() || '';
	let name = raw;
	try { name = decodeURIComponent(raw); } catch { /* keep the encoded name */ }
	return `${name || 'This file'} is empty (0 bytes), so there is nothing to display.`;
}

export function describeLoadError(message: string): string {
	if (!message) { return GENERIC_LOAD_ERROR; }
	if (NOT_A_TIFF.test(message)) {
		// Both TIFF decoders fail on the first bytes; their two wordings add nothing.
		return 'This is not a TIFF file, or its header is damaged: the file does not start with a TIFF signature. '
			+ 'If it is another image format, give it the matching file extension.';
	}
	if (/\bunreachable\b|memory access out of bounds/.test(message) && !/stopped unexpectedly/.test(message)) {
		return `The decoder stopped unexpectedly on this file, which may be damaged or need more memory than is available (${message})`;
	}
	// Rust's I/O wording for a short read says nothing about the file.
	const reworded = message.replace(TRUNCATED, 'the file ends early (it is truncated or damaged)');
	if (FETCH_FAILED.test(reworded)) {
		// A cross-origin refusal reaches script without a reason, so the advice
		// has to cover the whole class.
		return `${reworded.replace(/\.$/, '')}. The host could not be reached, or it does not allow this page to read its files. `
			+ 'Downloading the file and opening the local copy always works.';
	}
	return reworded;
}
