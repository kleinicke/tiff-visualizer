/**
 * The metadata documents of a Zarr folder, for every host that can list a
 * folder. Chunks can number in the hundred thousands, so a folder that holds
 * an array is never listed.
 */
export interface ZarrFolder {
	/** The entries of a folder, by its path below the opened one. */
	list(path: string): Promise<{ name: string, directory: boolean }[]>;
	/** The text of a file, or null if there is none. */
	text(path: string): Promise<string | null>;
}

const DOCUMENTS = ['zarr.json', '.zmetadata', '.zgroup', '.zarray', '.zattrs'] as const;
/** Folders searched for arrays; a plate of 384 wells with four fields each fits. */
const MAX_FOLDERS = 10_000;
/** Folders without a document of their own, one inside the other, that are searched. */
const MAX_PLAIN_DEPTH = 2;
const PARALLEL = 16;

const below = (folder: string, name: string) => folder ? `${folder}/${name}` : name;

/** Whether `text` is a document that already holds those of everything below. */
function isSummary(name: string, text: string): boolean {
	if (name === '.zmetadata') { return true; }
	try { return !!JSON.parse(text).consolidated_metadata?.metadata; } catch { return false; }
}

function isArray(name: string, text: string): boolean {
	if (name === '.zarray') { return true; }
	try { return name === 'zarr.json' && JSON.parse(text).node_type === 'array'; } catch { return false; }
}

async function documentsIn(folder: ZarrFolder, path: string): Promise<[string, string][]> {
	const texts = await Promise.all(DOCUMENTS.map(async (name): Promise<[string, string | null]> => [name, await folder.text(below(path, name))]));
	return texts.filter((entry): entry is [string, string] => entry[1] !== null);
}

/** Every metadata document of the folder, by path; empty if it is no Zarr folder. */
export async function readZarrDocuments(folder: ZarrFolder): Promise<Record<string, string>> {
	const documents: Record<string, string> = {};
	const waiting: { path: string, plain: number }[] = [{ path: '', plain: 0 }];
	let searched = 0;
	while (waiting.length && searched < MAX_FOLDERS) {
		const batch = waiting.splice(0, PARALLEL);
		searched += batch.length;
		const found = await Promise.all(batch.map(async ({ path, plain }) => {
			const own = await documentsIn(folder, path);
			for (const [name, text] of own) { documents[below(path, name)] = text; }
			if (own.some(([name, text]) => isSummary(name, text) || isArray(name, text))) { return []; }
			const depth = own.length ? 0 : plain + 1;
			// The opened folder must be Zarr itself.
			if (depth > MAX_PLAIN_DEPTH || (!path && !own.length)) { return []; }
			return (await folder.list(path)).filter(entry => entry.directory && !entry.name.startsWith('.'))
				.map(entry => ({ path: below(path, entry.name), plain: depth }));
		}));
		waiting.push(...found.flat());
	}
	return documents;
}

/** The Zarr folders meant by an opened folder: itself, or those directly inside it. */
export async function findZarrFolders(folder: ZarrFolder): Promise<string[]> {
	if ((await documentsIn(folder, '')).length) { return ['']; }
	const inside = (await folder.list('')).filter(entry => entry.directory && !entry.name.startsWith('.')).slice(0, 500);
	const found: string[] = [];
	for (let at = 0; at < inside.length; at += PARALLEL) {
		const hits = await Promise.all(inside.slice(at, at + PARALLEL).map(async ({ name }) => (await documentsIn(folder, name)).length ? [name] : []));
		found.push(...hits.flat());
	}
	return found.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
