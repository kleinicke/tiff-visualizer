/**
 * The files of an opened Zarr folder. In an IDE they are resources below the
 * folder's own address, and the host lists the metadata documents; the browser
 * version registers the picked or dropped folder here.
 */
export type ZarrPart = { key: string, length?: number } & ({ end?: true } | { offset?: number });

/** What the worker answers when it lost the folder's metadata: it restarted or opened other folders. */
export const NO_ZARR_DOCUMENTS = '[no-zarr-documents]';

export interface ZarrFiles {
	documents(signal?: AbortSignal): Promise<Record<string, string>>;
	/** A file or part of it, or null if it does not exist. */
	read(part: ZarrPart, signal?: AbortSignal): Promise<Uint8Array | null>;
}

// The browser host and the viewer are separate bundles in one page.
const page = globalThis as typeof globalThis & { __zarrFolders?: Map<string, ZarrFiles> };

export function registerZarrFiles(src: string, files: ZarrFiles): void {
	(page.__zarrFolders ??= new Map()).set(src, files);
}

export function releaseZarrFiles(src: string): void { page.__zarrFolders?.delete(src); }

const DOCUMENTS_TIMEOUT_MS = 120_000;

/** Ask the host for the metadata documents of the folder it shows as `resource`. */
function requestDocuments(vscode: { postMessage: (message: any) => any }, resource: string, signal?: AbortSignal): Promise<Record<string, string>> {
	return new Promise((resolve, reject) => {
		const finish = (settle: () => void) => {
			clearTimeout(timer);
			window.removeEventListener('message', answered);
			signal?.removeEventListener('abort', aborted);
			settle();
		};
		const answered = ({ data }: MessageEvent) => {
			if (data?.type !== 'zarrDocuments' || data.resource !== resource) { return; }
			finish(() => data.documents ? resolve(data.documents) : reject(new Error(data.error || 'The folder could not be read')));
		};
		const aborted = () => finish(() => reject(new DOMException('Load superseded', 'AbortError')));
		const timer = setTimeout(() => finish(() => reject(new Error('The folder could not be read in time'))), DOCUMENTS_TIMEOUT_MS);
		window.addEventListener('message', answered);
		signal?.addEventListener('abort', aborted, { once: true });
		vscode.postMessage({ type: 'readZarrDocuments', resource });
	});
}

/** A folder whose files have addresses below `src`. */
export class ResourceFiles implements ZarrFiles {
	private readonly _sizes = new Map<string, number>();
	/** The last file read whole because its host answers no ranges. */
	private _whole: { key: string, bytes: Uint8Array } | null = null;

	constructor(private readonly src: string, readonly documents: ZarrFiles['documents']) {}

	private _fetch(key: string, signal?: AbortSignal, range?: string): Promise<Response> {
		const [path, query] = this.src.split('?');
		const url = `${path.replace(/\/+$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}${query ? `?${query}` : ''}`;
		return fetch(url, { signal, ...(range ? { headers: { Range: range } } : {}) });
	}

	private async _bytes(key: string, signal?: AbortSignal, start?: number, length = 0): Promise<Uint8Array | null> {
		if (start !== undefined && this._whole?.key === key) { return this._whole.bytes.subarray(start, start + length); }
		const response = await this._fetch(key, signal, start === undefined ? undefined : `bytes=${start}-${start + length - 1}`);
		if (response.status === 404) { return null; }
		if (!response.ok) { throw new Error(`${key} could not be read (${response.status})`); }
		let range: { total: number, length: number } | undefined;
		if (response.status === 206) {
			// Older VS Code versions send a complete shard with status 206,
			// even for the one-byte probe. Only slice it when the range and
			// the body both confirm that we have every byte.
			const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
			const from = Number(match?.[1]), end = Number(match?.[2]) + 1, total = Number(match?.[3]);
			const whole = from === 0 && end === total;
			if (!Number.isSafeInteger(total) || end <= from ||
				(!whole && (from !== start || end !== Math.min(start + length, total)))) {
				await response.body?.cancel();
				throw new Error(`${key} returned an invalid chunk range`);
			}
			range = { total, length: end - from };
		}
		const bytes = new Uint8Array(await response.arrayBuffer());
		if (range && bytes.length !== range.length) { throw new Error(`${key} returned an incomplete chunk range`); }
		if (start === undefined) { return bytes; }
		this._sizes.set(key, range?.total ?? bytes.length);
		if (range && bytes.length !== range.total) { return bytes; }
		this._whole = { key, bytes };
		return bytes.subarray(start, start + length);
	}

	async read(part: ZarrPart, signal?: AbortSignal): Promise<Uint8Array | null> {
		const { key, length } = part;
		if (!length) { return this._bytes(key, signal); }
		if ('offset' in part && part.offset !== undefined) { return this._bytes(key, signal, part.offset, length); }
		// VS Code answers no request for the end of a file, only for a range.
		if (!this._sizes.has(key) && await this._bytes(key, signal, 0, 1) === null) { return null; }
		return this._bytes(key, signal, Math.max(0, this._sizes.get(key)! - length), length);
	}
}

export function openZarrFiles(src: string, resource: string, vscode: { postMessage: (message: any) => any }): ZarrFiles {
	return page.__zarrFolders?.get(src)
		?? new ResourceFiles(src, signal => requestDocuments(vscode, resource, signal));
}
