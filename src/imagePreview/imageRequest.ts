import type { IncomingMessage } from 'http';
import type { ImageRequest, ImageResponse } from '../util/imageFormatSniffer';

/** The browser build removes this branch and all three Node imports. */
function nodeHttp() {
	if (typeof process !== 'undefined' && process.versions?.node) {
		return {
			http: require('http') as typeof import('http'),
			https: require('https') as typeof import('https'),
			consumers: require('stream/consumers') as typeof import('stream/consumers'),
		};
	}
	throw new Error('This host cannot download images');
}

/** VS Code 1.80 runs its desktop extension host on Node 16 without Fetch.
 * Keep HTTP in the host so the webview never needs extra network permissions. */
export const fetchImage: ImageRequest = async (url, init) => {
	if (typeof fetch === 'function') { return fetch(url, init); }
	const { http, https, consumers } = nodeHttp();
	// Range offsets need to refer to the file the decoder reads.
	const headers = { ...init.headers, 'Accept-Encoding': 'identity' };
	let target = new URL(url);
	for (let redirects = 0; redirects <= 20; redirects++) {
		if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
			throw new Error('Expected an HTTP or HTTPS image URL without embedded credentials');
		}
		const client = target.protocol === 'https:' ? https : http;
		const response = await new Promise<IncomingMessage>((resolve, reject) => {
			// VS Code 1.80 can drop the signal passed in the HTTP options.
			// Keep cancellation connected until the response body closes.
			const { signal } = init;
			if (signal?.aborted) { reject(new Error('Image request aborted')); return; }
			const request = client.get(target, { headers }, resolve).once('error', reject);
			if (signal) {
				const abort = () => request.destroy(new Error('Image request aborted'));
				signal.addEventListener('abort', abort, { once: true });
				request.once('close', () => signal.removeEventListener('abort', abort));
			}
		});
		const location = response.headers.location;
		if (!location || ![301, 302, 303, 307, 308].includes(response.statusCode!)) {
			const encoding = response.headers['content-encoding'];
			if (encoding && encoding.toLowerCase() !== 'identity' && response.statusCode! < 300) {
				response.destroy();
				throw new Error('The server applied compression to the requested image bytes');
			}
			return asImageResponse(response, consumers);
		}
		response.destroy();
		target = new URL(location, target);
	}
	throw new Error('Too many image redirects');
};

/** A 200 reply to the header probe may be the only download a URL allows.
 * Leave the stream untouched until its owner chooses a prefix or the full file. */
function asImageResponse(response: IncomingMessage, consumers: typeof import('stream/consumers')): ImageResponse {
	const status = response.statusCode!;
	const cancel = async () => { response.destroy(); };
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText: response.statusMessage || '',
		headers: {
			get(name) {
				const value = response.headers[name.toLowerCase()];
				return Array.isArray(value) ? value.join(', ') : value ?? null;
			},
		},
		body: {
			cancel,
			getReader() {
				const chunks = response[Symbol.asyncIterator]();
				return { read: () => chunks.next(), cancel };
			},
		},
		arrayBuffer: () => consumers.arrayBuffer(response),
	};
}
