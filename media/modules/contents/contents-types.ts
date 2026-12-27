/** What `formats/contents.rs` answers: a file's contents besides its picture. */

export type ContentsKind = 'group' | 'image' | 'table' | 'curve' | 'text' | 'value' | 'link' | 'file' | 'other';

export interface ContentsEntry {
	/** Names the entry in a request. */
	id: string;
	name: string;
	kind: ContentsKind;
	depth: number;
	/** Size and type, such as `2,000 rows × 5 columns`. */
	info?: string;
	/** A single value, or the start of a text. */
	value?: string;
	/** Why it cannot be shown, or what to know about it. */
	note?: string;
	attributes?: [name: string, value: string][];
	/** Its rows can be read, also for a small picture. */
	table?: boolean;
	/** How the image decoder is told to show it. */
	select?: { variableName?: string, indices?: Record<string, number> };
	/** For a link: the file (empty for this one) and the place in it. */
	target?: { file: string, place: string };
}

export interface ContentsList {
	entries: ContentsEntry[];
	truncated: boolean;
	note?: string;
}

export interface TableColumn {
	name: string;
	unit: string;
	/** The stored type, such as `float32`. */
	type: string;
	description: string;
	numeric: boolean;
	/** Values in one cell. */
	values: number;
}

export interface TableRows {
	columns: TableColumn[];
	/** Rows in the whole table. */
	total: number;
	first: number;
	rows: string[][];
}

/** Where a table's rows are in the picture: two of its columns and how they count. */
export interface MarkPlace {
	x: number;
	y: number;
	/** The number of the first pixel, or sky positions in degrees. */
	unit: 'from-0' | 'from-1' | 'sky';
}
