import * as vscode from 'vscode';
import { downloadPath, staleDownloads, type StoredDownload } from '../util/urlDownloads';

const downloadsFolder = (context: vscode.ExtensionContext) => vscode.Uri.joinPath(context.globalStorageUri, 'downloads');

/** Range-backed TIFFs and read-only providers need a separate save location. */
export function canWriteBeside(uri: vscode.Uri): boolean {
	return !/^https?$/.test(uri.scheme) && vscode.workspace.fs.isWritableFileSystem(uri.scheme) !== false;
}

// The same directory can contain a user's ROI sidecar, measurements or PNG
// export. Only files recorded when the extension wrote them belong to cleanup.
const stampKey = (uri: vscode.Uri) => 'urlDownload:' + uri.toString();
type DownloadStamp = Pick<StoredDownload, 'size' | 'mtime'>;

async function unchangedDownload(context: vscode.ExtensionContext, uri: vscode.Uri): Promise<StoredDownload | undefined> {
	const stamp = context.globalState.get<DownloadStamp>(stampKey(uri));
	if (!stamp) { return; }
	try {
		const { type, size, mtime } = await vscode.workspace.fs.stat(uri);
		if (type === vscode.FileType.File && size === stamp.size && mtime === stamp.mtime) {
			return { id: uri.toString(), size, mtime };
		}
	} catch { /* Missing or inaccessible. Leave it alone. */ }
}

async function listDownloads(context: vscode.ExtensionContext): Promise<StoredDownload[]> {
	const root = downloadsFolder(context);
	const entries = async (uri: vscode.Uri) => {
		try { return await vscode.workspace.fs.readDirectory(uri); } catch { return []; }
	};
	const folders = (await entries(root)).filter(([name, type]) => type === vscode.FileType.Directory && /^[0-9a-f]{12}$/.test(name));
	const found = await Promise.all(folders.map(async ([name]) => {
		const folder = vscode.Uri.joinPath(root, name);
		const files = (await entries(folder)).filter(([, type]) => type === vscode.FileType.File);
		return Promise.all(files.map(([file]) => unchangedDownload(context, vscode.Uri.joinPath(folder, file))));
	}));
	return found.flat().filter((file): file is StoredDownload => !!file);
}

/** Files that a tab shows. */
function openFiles(dirtyOnly = false): Set<string> {
	const open = new Set<string>();
	for (const { input, isDirty } of vscode.window.tabGroups.all.flatMap(group => group.tabs)) {
		if (dirtyOnly && !isDirty) { continue; }
		if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText) { open.add(input.uri.toString()); }
	}
	return open;
}

async function deleteDownloads(context: vscode.ExtensionContext, downloads: readonly StoredDownload[]): Promise<number> {
	let deleted = 0;
	for (const { id, size, mtime } of downloads) {
		const file = vscode.Uri.parse(id);
		// The file may have been opened, edited or refreshed during confirmation.
		const current = await unchangedDownload(context, file);
		if (!current || current.size !== size || current.mtime !== mtime || openFiles().has(id)) { continue; }
		try { await vscode.workspace.fs.delete(file, { recursive: false }); }
		catch { continue; }
		deleted++;
		await context.globalState.update(stampKey(file), undefined);
		const folder = vscode.Uri.joinPath(file, '..');
		// A directory with measurements or other files must survive.
		try {
			if ((await vscode.workspace.fs.readDirectory(folder)).length === 0) {
				await vscode.workspace.fs.delete(folder, { recursive: false });
			}
		} catch { /* Another download can reuse the folder. */ }
	}
	return deleted;
}

/**
 * Refresh only an unmodified download. A previous version may have saved an
 * export under the name the server now wants, even in this URL's own folder.
 */
async function downloadTarget(context: vscode.ExtensionContext, folder: vscode.Uri, fileName: string): Promise<vscode.Uri> {
	// Treat case and Unicode aliases as occupied on all file systems.
	const key = (name: string) => name.normalize().toLowerCase();
	const entries = await vscode.workspace.fs.readDirectory(folder);
	const taken = new Set(entries.map(([name]) => key(name)));
	const dirty = new Set([...openFiles(true)].map(key));
	for (let n = 1; ; n++) {
		const name = n === 1 ? fileName : `${n}-${fileName}`;
		const uri = vscode.Uri.joinPath(folder, name);
		if (dirty.has(key(uri.toString()))) { continue; }
		if (!taken.has(key(name)) || await unchangedDownload(context, uri)) {
			return uri;
		}
	}
}

export async function storeDownload(context: vscode.ExtensionContext, url: string, name: string, bytes: Uint8Array): Promise<vscode.Uri> {
	const [folderName, fileName] = await downloadPath(url, name);
	const folder = vscode.Uri.joinPath(downloadsFolder(context), folderName);
	await vscode.workspace.fs.createDirectory(folder);
	const uri = await downloadTarget(context, folder, fileName);
	await vscode.workspace.fs.writeFile(uri, bytes);
	try {
		const { size, mtime } = await vscode.workspace.fs.stat(uri);
		await context.globalState.update(stampKey(uri), { size, mtime });
	} catch { /* Keep the image usable even if cleanup cannot track it. */ }
	return uri;
}

/** Delete old downloads, and the oldest while there are too many. */
export async function pruneDownloads(context: vscode.ExtensionContext, keep?: vscode.Uri): Promise<void> {
	const inUse = openFiles();
	if (keep) { inUse.add(keep.toString()); }
	await deleteDownloads(context, staleDownloads(await listDownloads(context), Date.now(), inUse));
}

/** The "Clear Downloaded Images" command. Returns what was done, for the log. */
export async function clearDownloads(context: vscode.ExtensionContext): Promise<string> {
	const inUse = openFiles();
	const downloads = await listDownloads(context);
	const unused = downloads.filter(({ id }) => !inUse.has(id));
	const describe = (files: readonly StoredDownload[]) => `${files.length} downloaded ${files.length === 1 ? 'image' : 'images'}`
		+ ` (${(files.reduce((sum, { size }) => sum + size, 0) / (1024 * 1024)).toFixed(1)} MB)`;
	const kept = downloads.length - unused.length;
	const note = kept ? ` ${kept} still open in a tab ${kept === 1 ? 'is' : 'are'} kept.` : '';
	if (unused.length === 0) {
		void vscode.window.showInformationMessage(`There are no downloaded images to delete.${note}`);
		return 'nothing to delete';
	}
	const choice = await vscode.window.showWarningMessage(
		`Delete ${describe(unused)}?`,
		{ modal: true, detail: `These are copies that Open Image from URL made.${note}` },
		'Delete',
	);
	if (choice !== 'Delete') { return 'cancelled'; }
	const count = await deleteDownloads(context, unused);
	return `deleted ${count}`;
}
