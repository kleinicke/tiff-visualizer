import * as vscode from 'vscode';
import type { ZarrFolder } from '../../media/modules/zarr-folder';

/** The folder `root`, of any file system VS Code can reach. */
export function zarrFolder(root: vscode.Uri): ZarrFolder {
	const at = (path: string) => path ? vscode.Uri.joinPath(root, path) : root;
	return {
		async list(path) {
			const entries = await vscode.workspace.fs.readDirectory(at(path));
			return entries.map(([name, type]) => ({ name, directory: (type & vscode.FileType.Directory) !== 0 }));
		},
		async text(path) {
			try {
				return new TextDecoder().decode(await vscode.workspace.fs.readFile(at(path)));
			} catch {
				return null;
			}
		},
	};
}
