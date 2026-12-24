import * as vscode from 'vscode';
import { Utils } from 'vscode-uri';
import type { DatasetManifest } from '../../shared/dataset';
import { buildDicomManifest, parseDicomImageHeader, type DicomImageHeader } from '../util/dicomManifest';

export { buildDicomManifest, parseDicomImageHeader, type DicomImageHeader };

export async function scanDicomFolder(
	folder: vscode.Uri,
	progress?: (done: number, total: number, name: string) => void,
	isCancelled?: () => boolean,
): Promise<DatasetManifest> {
	const entries = await vscode.workspace.fs.readDirectory(folder);
	const files = entries.filter(([, type]) => (type & vscode.FileType.File) !== 0);
	const images: { uri: vscode.Uri; header: DicomImageHeader }[] = [];
	let next = 0;
	const workerCount = Math.min(8, files.length);
	await Promise.all(Array.from({ length: workerCount }, async () => {
		while (true) {
			const index = next++;
			if (index >= files.length || isCancelled?.()) { return; }
			const [name] = files[index];
			try {
				const uri = Utils.joinPath(folder, name);
				const data = await vscode.workspace.fs.readFile(uri);
				const header = parseDicomImageHeader(data);
				if (header?.hasPixelData) { images.push({ uri, header }); }
			} catch {
				// Mixed-content folders are expected; non-DICOM files are ignored.
			}
			progress?.(index + 1, files.length, name);
		}
	}));
	if (isCancelled?.()) { throw new Error('DICOM folder scan cancelled'); }

	return buildDicomManifest(
		images.map(({ uri, header }) => ({ resourceUri: uri.toString(), path: uri.path, header })),
		folder.toString(),
		Utils.basename(folder),
	);
}
