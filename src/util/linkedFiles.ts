import * as vscode from 'vscode';
import { Utils } from 'vscode-uri';
import { isRooted, linkedFileCandidates } from '../../shared/linked-files';

/** The file that `image` names as `path`, at that path or beside `image`; undefined when it is not there or not to be looked for. */
export async function locateLinkedFile(image: vscode.Uri, path: string): Promise<vscode.Uri | undefined> {
	for (const candidate of linkedFileCandidates(path)) {
		const uri = isRooted(candidate)
			? image.with({ path: candidate.startsWith('/') ? candidate : `/${candidate}` })
			: Utils.joinPath(Utils.dirname(image), candidate);
		try {
			const { type } = await vscode.workspace.fs.stat(uri);
			if (type & vscode.FileType.File) { return uri; }
		} catch { /* the next place, or none */ }
	}
	return undefined;
}
