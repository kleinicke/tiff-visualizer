/**
 * Normalize image links copied out of another viewer's query string.
 *
 * A copied `url` value can look like `https%3A%2F%2F…tiff&zoom=12`: the
 * image URL is percent-encoded, while the source viewer's own state follows
 * it as ordinary query parameters. In that shape, literal query separators
 * cannot belong to the encoded image URL, so discard them before decoding.
 * Normal URLs are returned untouched, including their own query strings.
 */
export function normalizeRemoteImageUrl(rawUrl: string): string {
	const trimmed = rawUrl.trim();
	if (!/^https?%3a%2f%2f/i.test(trimmed)) {
		return trimmed;
	}

	// Some catalogue/share surfaces additionally Markdown-escape underscores.
	// A WHATWG URL treats those backslashes as path separators, so remove the
	// presentation escaping before parsing the actual URL.
	const encodedUrl = trimmed.split(/[?&#]/, 1)[0].replace(/\\_/g, '_');
	try {
		return decodeURIComponent(encodedUrl);
	} catch {
		// Let the caller's normal URL validation report malformed input.
		return trimmed;
	}
}

/**
 * What is wrong with text typed into an "open from link" field, or null when it
 * can be tried. A URL parser accepts almost anything once a scheme is put in
 * front ("not a url" becomes a host), and the request then fails slowly and
 * without a reason, so the obvious slips are named before any request is made.
 */
export function describeRemoteImageUrlProblem(rawUrl: string): string | null {
	const text = rawUrl.trim();
	if (!text) {
		return 'Enter a link to an image first, for example https://example.com/scene.tif.';
	}
	if (/\s/.test(text)) {
		return 'A link cannot contain spaces. Paste the full address of the image file.';
	}
	const scheme = /^([a-z][a-z0-9+.-]*):(?!\d)/i.exec(text)?.[1].toLowerCase();
	if (scheme === 'file') {
		return 'A file:// link points at this computer, which a web page may not read. Use “Open files” or drop the file here instead.';
	}
	if (scheme && scheme !== 'http' && scheme !== 'https') {
		return `Only http:// and https:// links can be opened, not ${scheme}://.`;
	}
	// A path on the current host is the caller's business.
	if (!scheme && (text.startsWith('/') || text.startsWith('.'))) {
		return null;
	}
	const host = text.replace(/^https?:\/\//i, '').split(/[/?#]/, 1)[0].replace(/^[^@]*@/, '').replace(/:\d*$/, '');
	const looksLikeHost = host === 'localhost' || /^\[[0-9a-f:.]+\]$/i.test(host) || /^[^.]+(\.[^.]+)+$/.test(host);
	if (!looksLikeHost) {
		return `“${text}” does not look like a link. It needs a host name, for example https://example.com/scene.tif.`;
	}
	return null;
}
