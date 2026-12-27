import * as vscode from 'vscode';
import { Utils } from 'vscode-uri';
import type { DatasetManifest } from '../../shared/dataset';
import { buildDicomManifest, parseDicomImageHeader, readDicomImageHeader, type DicomImageHeader } from '../util/dicomManifest';
import { readLocalPrefix } from './source-push';

export { buildDicomManifest, parseDicomImageHeader, type DicomImageHeader };

/** The website reads at most this many files of a dropped folder, too. */
const MAX_FILES = 10_000;

/** Every file below `folder`: discs and archive exports nest patients, studies and series. */
async function listFiles(folder: vscode.Uri, isCancelled?: () => boolean): Promise<vscode.Uri[]> {
	const files: vscode.Uri[] = [];
	const folders = [folder];
	for (let current = folders.shift(); current && files.length < MAX_FILES && !isCancelled?.(); current = folders.shift()) {
		let entries: [string, vscode.FileType][];
		try {
			entries = await vscode.workspace.fs.readDirectory(current);
		} catch (error) {
			if (current === folder) { throw error; }
			continue; // an unreadable subfolder does not hide the others
		}
		for (const [name, type] of entries) {
			if (name.startsWith('.')) { continue; }
			const uri = Utils.joinPath(current, name);
			// A linked folder may lead back to its parent, so only real ones are followed.
			if (type === vscode.FileType.Directory) { folders.push(uri); }
			else if ((type & vscode.FileType.File) !== 0) { files.push(uri); }
		}
	}
	return files.slice(0, MAX_FILES);
}

async function readHeader(uri: vscode.Uri): Promise<DicomImageHeader | null> {
	if (uri.scheme !== 'file') {
		const data = await vscode.workspace.fs.readFile(uri);
		return readDicomImageHeader(data.byteLength, async length => data.subarray(0, length));
	}
	const { size } = await vscode.workspace.fs.stat(uri);
	return readDicomImageHeader(size, async length =>
		(length < size ? await readLocalPrefix(uri, length) : undefined) ?? vscode.workspace.fs.readFile(uri));
}

export async function scanDicomFolder(
	folder: vscode.Uri,
	progress?: (done: number, total: number, name: string) => void,
	isCancelled?: () => boolean,
): Promise<DatasetManifest> {
	const files = await listFiles(folder, isCancelled);
	const images: { uri: vscode.Uri; header: DicomImageHeader }[] = [];
	let next = 0;
	const workerCount = Math.min(8, files.length);
	await Promise.all(Array.from({ length: workerCount }, async () => {
		while (true) {
			const index = next++;
			if (index >= files.length || isCancelled?.()) { return; }
			const uri = files[index];
			try {
				const header = await readHeader(uri);
				if (header?.hasPixelData) { images.push({ uri, header }); }
			} catch {
				// Mixed-content folders are expected; non-DICOM files are ignored.
			}
			progress?.(index + 1, files.length, Utils.basename(uri));
		}
	}));
	if (isCancelled?.()) { throw new Error('DICOM folder scan cancelled'); }

	return buildDicomManifest(
		images.map(({ uri, header }) => ({ resourceUri: uri.toString(), path: uri.path, header })),
		folder.toString(),
		Utils.basename(folder),
	);
}
