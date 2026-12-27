"use strict";

import { externalCodecName } from './external-codec.js';

/**
 * Why a decode worker could not return an image. Only a failure without one of
 * these (no worker, a module that did not load, a missing codec) is worth
 * another decoder; the others are the answer about the file.
 *
 * - `refused`: the decoder read the file and reported an error.
 * - `crashed`: the decoder stopped, or ran out of memory.
 * - `timeout`: the decode was stopped at the time limit.
 */
export type DecodeFailure = 'refused' | 'crashed' | 'timeout';

/** A decoder that never saw the file: its module is absent or did not start. */
export class DecoderUnavailableError extends Error {}

export function failureMessage(error: unknown): string {
	return String((error instanceof Error ? error.message : error) || 'decode failed');
}

const OUT_OF_MEMORY = /array buffer allocation failed|invalid (typed )?array (buffer )?length|out of memory/i;

export function decodeFailure(error: unknown): DecodeFailure | undefined {
	if (error instanceof Error && error.cause) { return decodeFailure(error.cause); }
	if (error instanceof DecoderUnavailableError || externalCodecName(error)
		|| error instanceof WebAssembly.CompileError || error instanceof WebAssembly.LinkError) { return undefined; }
	if (error instanceof WebAssembly.RuntimeError) { return 'crashed'; }
	return error instanceof RangeError && OUT_OF_MEMORY.test(error.message) ? 'crashed' : 'refused';
}

/** What to tell the user when the decoder itself gave up; another one would not do better. */
export function crashMessage(error: unknown): string {
	return `The decoder stopped unexpectedly on this file, which may be damaged or need more memory than is available (${failureMessage(error)})`;
}
