/**
 * Byte ranges of a remote file through the extension host. A web page may read
 * another server only when that server allows it (CORS); the extension host is
 * not a web page. Only a host that sets `remoteRangeHost` answers.
 */

type HostChannel = { postMessage: (message: unknown) => unknown };

/** Also covers a host that went away. */
const ANSWER_TIMEOUT_MS = 120_000;

let channel: HostChannel | null = null;
let nextId = 1;

export function setHostRangeChannel(host: HostChannel | null): void {
	channel = host;
}

export function hostRangeAvailable(): boolean {
	return channel !== null;
}

/** The host's answer in the form `fetch` gives. Rejects when the host cannot reach the server either. */
export function fetchRangeThroughHost(url: string, offset: number, length: number, signal?: AbortSignal): Promise<Response> {
	const host = channel;
	if (!host) { return Promise.reject(new TypeError('no host to read through')); }
	if (signal?.aborted) { return Promise.reject(signal.reason); }
	const id = `remote-range-${nextId++}`;
	return new Promise((resolve, reject) => {
		const finish = (settle: () => void) => {
			clearTimeout(timer);
			window.removeEventListener('message', onMessage);
			signal?.removeEventListener('abort', onAbort);
			settle();
		};
		const onMessage = ({ data }: MessageEvent) => {
			if (data?.type !== 'remoteRangeResult' || data.id !== id) { return; }
			finish(() => {
				if (!data.status) { reject(new TypeError(String(data.error || 'the host could not read the file'))); return; }
				const headers = new Headers();
				if (data.contentRange) { headers.set('content-range', data.contentRange); }
				if (data.retryAfter) { headers.set('retry-after', data.retryAfter); }
				resolve(new Response(data.bytes ? new Uint8Array(data.bytes) : null,
					{ status: data.status, statusText: data.statusText || '', headers }));
			});
		};
		const cancel = () => host.postMessage({ type: 'remoteRangeCancel', id });
		const onAbort = () => finish(() => { cancel(); reject(signal!.reason); });
		const timer = setTimeout(() => finish(() => { cancel(); reject(new TypeError('the host did not answer')); }), ANSWER_TIMEOUT_MS);
		window.addEventListener('message', onMessage);
		signal?.addEventListener('abort', onAbort, { once: true });
		host.postMessage({ type: 'remoteRangeRequest', id, url, offset, length });
	});
}
