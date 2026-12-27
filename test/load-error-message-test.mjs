/**
 * The error view's wording: what is wrong with the file and what to do next,
 * instead of a decoder's internal terms.
 *
 * Run with: node test/load-error-message-test.mjs (after `npm run compile:quick`)
 */
import assert from 'node:assert/strict';
import { describeLoadError, emptyFileMessage, GENERIC_LOAD_ERROR } from '../out/media/modules/load-error-message.js';

assert.equal(describeLoadError(''), GENERIC_LOAD_ERROR, 'no message falls back to the generic line');

// VS Code opens a 0-byte file through the normal decoder; the view names it instead of a TIFF signature error.
assert.equal(emptyFileMessage('file:///Users/me/data/my%20scan.tif'), 'my scan.tif is empty (0 bytes), so there is nothing to display.');
assert.equal(emptyFileMessage('vscode-resource://x/a/b.png?version=3'), 'b.png is empty (0 bytes), so there is nothing to display.');
assert.equal(emptyFileMessage(''), 'This file is empty (0 bytes), so there is nothing to display.');

const notTiff = describeLoadError('Failed to load TIFF: Failed to create decoder: format error: TIFF signature not found (the geotiff.js fallback also failed: Invalid byte order value.)');
assert.match(notTiff, /not a TIFF file/);
assert.doesNotMatch(notTiff, /geotiff\.js|byte order/, 'the two decoders\' own wordings are dropped');

assert.equal(
	describeLoadError('Failed to load TIFF: Failed to create decoder: failed to fill whole buffer'),
	'Failed to load TIFF: Failed to create decoder: the file ends early (it is truncated or damaged)');
assert.match(describeLoadError('Failed to decode EXR: invalid: reference to missing bytes'), /ends early/);

for (const browserWording of [
	'Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'fetch failed', 'TypeError: failed to fetch',
	'Network request failed', 'The network connection was lost.', 'The Internet connection appears to be offline.',
	'A server with the specified hostname could not be found.', 'Could not connect to the server.',
]) {
	const message = describeLoadError(`Failed to load TIFF: ${browserWording}`);
	assert.ok(message.startsWith(`Failed to load TIFF: ${browserWording.replace(/\.$/, '')}. The host`), 'the original failure stays visible, with one full stop');
	assert.match(message, /opening the local copy always works/, `${browserWording} gets the next step`);
}

assert.match(describeLoadError('unreachable'), /stopped unexpectedly.*\(unreachable\)/, 'a crash is explained');
assert.equal(describeLoadError('The decoder stopped unexpectedly on this file (unreachable)'), 'The decoder stopped unexpectedly on this file (unreachable)');

const untouched = 'Unsupported TIFF compression: 34892';
assert.equal(describeLoadError(untouched), untouched, 'messages that already explain themselves pass through');
console.log('✅ load error messages name the problem and the next step');
