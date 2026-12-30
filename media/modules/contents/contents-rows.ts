/** The list of a file's contents as rows of the Metadata panel's tree. */
import type { TagEntry } from '../tiff-tag-utils.js';
import type { ContentsEntry, ContentsList } from './contents-types.js';

/** Whether a linked file is there; undefined while nobody knows. */
export type LinkStates = ReadonlyMap<string, boolean>;

/** What a click on an entry does. */
export type EntryAction = 'show' | 'table' | 'text' | 'save' | 'link';

export const actionOf = (entry: ContentsEntry): EntryAction | null =>
	entry.kind === 'link' ? 'link'
		: entry.kind === 'image' && entry.select ? 'show'
			: entry.kind === 'text' ? 'text'
				: entry.kind === 'file' ? 'save'
					: entry.table ? 'table' : null;

const HINTS: Record<EntryAction, string> = {
	show: 'Click to show it as the image',
	table: 'Click to open the table',
	text: 'Click to read it',
	save: 'Click to save it as a file',
	link: 'Click to open what it links to',
};

/** Kinds named beside the entry; a group and a plain value explain themselves. */
const LABELLED: ReadonlySet<string> = new Set(['image', 'table', 'curve', 'text', 'link', 'file']);

/** Whether the list says more than the picture and its own metadata do. */
export function isWorthListing({ entries }: ContentsList): boolean {
	return entries.length > 1 || entries.some(entry => !['image', 'group'].includes(entry.kind));
}

function linkText({ target }: ContentsEntry, states: LinkStates): string {
	if (!target?.file) { return target?.place ?? ''; }
	const state = states.get(target.file);
	return `${target.file}${target.place ? `, ${target.place}` : ''}${state === false ? ' (not found)' : ''}`;
}

/** The rows, and the entry of each (undefined for its attributes). */
export function contentsRows(list: ContentsList, states: LinkStates, run: (entry: ContentsEntry, action: EntryAction) => void): { rows: TagEntry[], entries: (ContentsEntry | undefined)[] } {
	const rows: TagEntry[] = [];
	const entries: (ContentsEntry | undefined)[] = [];
	const add = (row: Omit<TagEntry, 'tag' | 'group'>, entry?: ContentsEntry): void => {
		rows.push({ tag: null, group: '', ...row });
		entries.push(entry);
	};
	// Every group opened, unless that makes the list long.
	const small = list.entries.length <= 100;
	list.entries.forEach((entry, index) => {
		const { depth, attributes = [] } = entry;
		const action = actionOf(entry);
		const tableOfImage = entry.kind === 'image' && entry.table;
		const holds = attributes.length > 0 || tableOfImage || (list.entries[index + 1]?.depth ?? 0) > depth;
		const value = entry.kind === 'link' ? linkText(entry, states) : [entry.kind === 'text' ? '' : entry.value, entry.info, entry.note].filter(Boolean).join(', ');
		add({
			name: entry.name, value, depth,
			vr: LABELLED.has(entry.kind) ? entry.kind : undefined,
			kind: holds ? 'sequence' : 'element',
			startsOpen: entry.kind === 'group' && (small || depth === 0) && (list.entries[index + 1]?.depth ?? 0) > depth,
			open: action ? { hint: HINTS[action], run: () => run(entry, action) } : undefined,
		}, entry);
		if (tableOfImage) {
			add({ name: 'Values as a table', value: '', depth: depth + 1, kind: 'element', open: { hint: HINTS.table, run: () => run(entry, 'table') } });
		}
		if (attributes.length && entry.kind === 'group') {
			// Those of a group stay out of the way of what is in it.
			add({ name: 'Attributes', value: attributes.length.toLocaleString(), depth: depth + 1, kind: 'sequence', startsOpen: false });
		}
		const below = depth + (entry.kind === 'group' ? 2 : 1);
		for (const [name, text] of attributes) { add({ name, value: text, depth: below, kind: 'element' }); }
	});
	return { rows, entries };
}
