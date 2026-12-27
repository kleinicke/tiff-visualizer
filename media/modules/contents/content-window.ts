/** The window over the viewer that shows one text or one table of the open file. */
import ContentWindowView from '../../../ui/components/contents/ContentWindow.svelte';
import { mountView } from '../../../ui/mount.js';
import { documentKind, type DocumentKind } from './document-kind.js';
import { documentRows, indentedDocument } from './document-tree.js';
import type { MarkPlace } from './contents-types.js';
import { findPlace } from './table-marks.js';
import type { TableSource } from './table-source.js';
import type { TagEntry } from '../tiff-tag-utils.js';

export interface TextContent {
	/** Null for a text that is no XML or JSON document. */
	kind: DocumentKind | null;
	text: string;
	/** The document as a tree; null when it is none, or cannot be read. */
	rows: TagEntry[] | null;
}

export interface ContentWindowModel {
	visible: boolean;
	title: string;
	/** What is going on, or what went wrong. */
	status: string;
	text: TextContent | null;
	table: TableSource | null;
	/** Positions in a table of a FITS file are named by its conventions. */
	fits: boolean;
	/** Counts the arrivals of rows, which the table itself does not announce. */
	version: number;
	/** The columns that say where each row is; null until known or chosen. */
	place: MarkPlace | null;
	marked: boolean;
	/** What the marks show, or why there are none. */
	marks: string;
	selectedRow: number;
	/** Rises when the table should scroll to the selected row. */
	reveal: number;
	close: () => void;
	mark: (place: MarkPlace | null) => void;
	selectRow: (row: number) => void;
}

interface Actions {
	/** Mark the rows in the picture; null takes the marks away. `unasked` for a table that has just been opened. */
	mark: (place: MarkPlace | null, unasked: boolean) => void;
	selectRow: (row: number) => void;
	closed: () => void;
}

/** More rings may hide the picture, so they wait to be asked for. */
const MARKED_UNASKED_ROWS = 20_000;

export class ContentWindow {
	private view: ReturnType<typeof mountView<ContentWindowModel>> | null = null;
	private model: ContentWindowModel;

	constructor(private readonly actions: Actions) { this.model = this.empty(); }

	private empty(): ContentWindowModel {
		return {
			visible: false, title: '', status: '', text: null, table: null, fits: false, version: 0, place: null, marked: false, marks: '', selectedRow: -1, reveal: 0,
			close: () => this.close(),
			mark: place => {
				this.publish({ marked: !!place, place: place ?? this.model.place, marks: '' });
				this.actions.mark(place, false);
			},
			selectRow: row => { this.publish({ selectedRow: row }); this.actions.selectRow(row); },
		};
	}

	private publish(change: Partial<ContentWindowModel>): void {
		this.model = { ...this.model, ...change };
		if (this.view) { this.view.update(this.model); }
		else if (this.model.visible) { this.view = mountView(ContentWindowView, this.model); }
	}

	get selectedRow(): number { return this.model.selectedRow; }

	close(): void {
		if (!this.model.visible) { return; }
		this.actions.closed();
		this.publish(this.empty());
	}

	showText(title: string, text: Promise<string>): void {
		this.actions.closed();
		const opened: ContentWindowModel = { ...this.empty(), visible: true, title, status: 'Reading…' };
		this.publish(opened);
		const { close } = opened;
		const current = (): boolean => this.model.visible && this.model.close === close;
		text.then(whole => {
			if (!current()) { return; }
			const kind = documentKind(whole);
			this.publish({ status: '', text: { kind, text: kind ? indentedDocument(whole, kind) : whole, rows: kind && documentRows(whole, kind) } });
		}, error => { if (current()) { this.publish({ status: error instanceof Error ? error.message : String(error) }); } });
	}

	showTable(table: TableSource, fits: boolean): void {
		this.publish({ ...this.empty(), visible: true, title: table.entry.name, table, fits, status: 'Reading…' });
		table.open();
	}

	/** Rows of the table have arrived. */
	refresh(): void {
		const { table, version, fits } = this.model;
		if (!table) { return; }
		const place = version === 0 ? findPlace(table.columns, fits) : this.model.place;
		this.publish({ version: version + 1, status: table.error, place });
		// A catalog is opened to see its objects. Columns that merely may be positions are left to the reader.
		if (version === 0 && place && fits && table.total <= MARKED_UNASKED_ROWS) { this.actions.mark(place, true); }
	}

	setMarks(marks: string, marked: boolean): void { this.publish({ marks, marked }); }

	/** Select a row from outside the table, and scroll to it. */
	selectRow(row: number): void { this.publish({ selectedRow: row, reveal: this.model.reveal + 1 }); }

	/** Whether the window lies over a point of the page. */
	covers(x: number, y: number): boolean {
		const rect = document.querySelector('.content-window')?.getBoundingClientRect();
		return !!rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
	}
}
