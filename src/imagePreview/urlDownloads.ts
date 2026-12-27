import * as vscode from 'vscode';
import { downloadPath, staleDownloads, type StoredDownload } from '../util/urlDownloads';

const downloadsFolder = (context: vscode.ExtensionContext) => vscode.Uri.joinPath(context.globalStorageUri, 'downloads');

/** Every downloaded file, also those directly in the folder, where older versions put them. */
async function listDownloads(folder: vscode.Uri): Promise<StoredDownload[]> {
	let entries: [string, vscode.FileType][];
	try { entries = await vscode.workspace.fs.readDirectory(folder); } catch { return []; }
	const found = await Promise.all(entries.map(async ([name, type]) => {
		const uri = vscode.Uri.joinPath(folder, name);
		if (type === vscode.FileType.Directory) { return listDownloads(uri); }
		try {
			const { size, mtime } = await vscode.workspace.fs.stat(uri);
			return [{ id: uri.toString(), size, mtime }];
		} catch { return []; }
	}));
	return found.flat();
}

/** Files that a tab shows. */
function openFiles(): Set<string> {
	const open = new Set<string>();
	for (const { input } of vscode.window.tabGroups.all.flatMap(group => group.tabs)) {
		if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText) { open.add(input.uri.toString()); }
	}
	return open;
}

async function deleteDownloads(context: vscode.ExtensionContext, downloads: readonly StoredDownload[]): Promise<void> {
	const root = downloadsFolder(context).toString();
	for (const { id } of downloads) {
		const file = vscode.Uri.parse(id);
		await vscode.workspace.fs.delete(file).then(undefined, () => {});
		const folder = vscode.Uri.joinPath(file, '..');
		// Fails, as it should, while the folder holds another file.
		if (folder.toString() !== root) { await vscode.workspace.fs.delete(folder).then(undefined, () => {}); }
	}
}

export async function storeDownload(context: vscode.ExtensionContext, url: string, name: string, bytes: Uint8Array): Promise<vscode.Uri> {
	const [folderName, fileName] = await downloadPath(url, name);
	const folder = vscode.Uri.joinPath(downloadsFolder(context), folderName);
	await vscode.workspace.fs.createDirectory(folder);
	const uri = vscode.Uri.joinPath(folder, fileName);
	await vscode.workspace.fs.writeFile(uri, bytes);
	return uri;
}

/** Delete old downloads, and the oldest while there are too many. */
export async function pruneDownloads(context: vscode.ExtensionContext, keep?: vscode.Uri): Promise<void> {
	const inUse = openFiles();
	if (keep) { inUse.add(keep.toString()); }
	await deleteDownloads(context, staleDownloads(await listDownloads(downloadsFolder(context)), Date.now(), inUse));
}

/** The "Clear Downloaded Images" command. Returns what was done, for the log. */
export async function clearDownloads(context: vscode.ExtensionContext): Promise<string> {
	const inUse = openFiles();
	const downloads = await listDownloads(downloadsFolder(context));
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
	await deleteDownloads(context, unused);
	return `deleted ${describe(unused)}`;
}
