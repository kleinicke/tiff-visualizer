/** Tells XML and JSON documents from other texts; `document-tree.ts` reads them. */
export type DocumentKind = 'xml' | 'json';

/** What kind of document `text` starts and ends like; null for any other text. */
export function documentKind(text: string): DocumentKind | null {
	// A long value is looked at from its ends only.
	const start = text.slice(0, 200).trimStart();
	const end = text.slice(-200).trimEnd().replace(/\0+$/, '').trimEnd();
	if (/^<[?!a-z_]/i.test(start) && end.endsWith('>')) { return 'xml'; }
	return (start.startsWith('{') && end.endsWith('}')) || (start.startsWith('[') && end.endsWith(']')) ? 'json' : null;
}

/** Shorter values are read where they are. */
const WORTH_OPENING_CHARACTERS = 80;

/** Whether a value of the metadata reads better as a document of its own. One that is `cut` shows only its start. */
export function opensAsDocument(value: string, cut = false): boolean {
	return value.length >= WORTH_OPENING_CHARACTERS && (cut ? /^\s*(<[?!a-z_]|\{|\[\s*[{["])/i.test(value) : documentKind(value) !== null);
}
