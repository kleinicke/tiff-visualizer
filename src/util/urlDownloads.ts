/** Rules for the images that "Open Image from URL" downloads; no VS Code APIs. */

export const DOWNLOADS_MAX_BYTES = 1024 ** 3;
export const DOWNLOADS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface StoredDownload {
	/** Unique, such as the file's URI. */
	id: string;
	size: number;
	mtime: number;
}

/**
 * Folder and file name for a download. The folder belongs to the whole URL:
 * the bands of satellite scenes, for example, have the same names in each.
 */
export async function downloadPath(url: string, name: string): Promise<[folder: string, file: string]> {
	// Older desktop hosts expose Web Crypto only from the Node module.
	const webCrypto = typeof process !== 'undefined' && process.versions?.node && !globalThis.crypto?.subtle
		? (require('crypto') as typeof import('crypto')).webcrypto : globalThis.crypto;
	const digest = new Uint8Array(await webCrypto.subtle.digest('SHA-256', new TextEncoder().encode(url)));
	const folder = Array.from(digest.subarray(0, 6), byte => byte.toString(16).padStart(2, '0')).join('');
	return [folder, safeFileName(name)];
}

/** The server chose this name: it must stay one file name, on every system. */
function safeFileName(name: string): string {
	// eslint-disable-next-line no-control-regex
	const safe = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+|[. ]+$/g, '');
	if (safe.length <= 120) { return safe || 'image'; }
	const suffix = /\.[^.]{1,12}$/.exec(safe)?.[0] ?? '';
	return safe.slice(0, 120 - suffix.length) + suffix;
}

/** What to delete, oldest first, to keep the downloads within age and size. `inUse` ones stay. */
export function staleDownloads(downloads: readonly StoredDownload[], now: number, inUse: ReadonlySet<string>): StoredDownload[] {
	let total = downloads.reduce((sum, { size }) => sum + size, 0);
	const stale: StoredDownload[] = [];
	for (const download of [...downloads].sort((a, b) => a.mtime - b.mtime)) {
		if (inUse.has(download.id)) { continue; }
		if (now - download.mtime <= DOWNLOADS_MAX_AGE_MS && total <= DOWNLOADS_MAX_BYTES) { break; }
		stale.push(download);
		total -= download.size;
	}
	return stale;
}
