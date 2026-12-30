import { fetchImage } from './imageRequest';

/** One byte range of a remote file, for a page whose own request CORS refuses. */
export interface RemoteRangeResult {
	status?: number;
	statusText?: string;
	contentRange?: string;
	retryAfter?: string;
	bytes?: Uint8Array;
	error?: string;
}

/** Larger than any request of the viewer: it merges neighbouring blocks up to a few MB. */
const MAX_RANGE_BYTES = 512 * 1024 * 1024;

/** Fetches `offset..offset + length`; a server that ignores the range is not read to its end. */
export async function fetchRemoteRange(url: string, offset: number, length: number, signal?: AbortSignal): Promise<RemoteRangeResult> {
	if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 1 || length > MAX_RANGE_BYTES) {
		return { error: 'invalid byte range' };
	}
	try {
		const response = await fetchImage(url, { headers: { Range: `bytes=${offset}-${offset + length - 1}` }, redirect: 'follow', signal });
		const answer: RemoteRangeResult = {
			status: response.status, statusText: response.statusText,
			contentRange: response.headers.get('content-range') ?? undefined,
			retryAfter: response.headers.get('retry-after') ?? undefined,
		};
		if (response.status !== 206) {
			await response.body?.cancel();
			return answer;
		}
		return { ...answer, bytes: new Uint8Array(await response.arrayBuffer()) };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}
