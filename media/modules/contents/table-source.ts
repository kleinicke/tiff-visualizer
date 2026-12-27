/**
 * The rows of one table, read by the page as they come into view. A reader
 * scrolling fast past thousands of pages asks for the ones it stops at only.
 */
import type { ContentsReader } from './contents-reader.js';
import type { ContentsEntry, TableColumn } from './contents-types.js';

const PAGE_ROWS = 200;
const KEPT_PAGES = 60;

export class TableSource {
	columns: TableColumn[] = [];
	total = 0;
	error = '';
	private readonly pages = new Map<number, string[][]>();
	private readonly numbers = new Map<string, Promise<Float64Array>>();
	private wanted: number[] = [];
	private reading = false;

	/** `onChange` runs when rows (or an error) have arrived. */
	constructor(readonly entry: ContentsEntry, private readonly reader: ContentsReader, private readonly onChange: () => void) { }

	/** Read the first rows, which also say what the columns are. */
	open(): void { this.want(0, 1); }

	/** The cells of a row, or null while it is being read. */
	row(index: number): string[] | null {
		return this.pages.get(Math.floor(index / PAGE_ROWS))?.[index % PAGE_ROWS] ?? null;
	}

	/** Have rows `first` to `end` read, and no longer those asked for before. */
	want(first: number, end: number): void {
		this.wanted = [];
		for (let page = Math.floor(first / PAGE_ROWS); page * PAGE_ROWS < end; page++) {
			if (!this.pages.has(page)) { this.wanted.push(page); }
		}
		void this.pump();
	}

	private async pump(): Promise<void> {
		if (this.reading) { return; }
		this.reading = true;
		try {
			while (this.wanted.length) {
				const page = this.wanted.shift()!;
				const answer = await this.reader.rows(this.entry.id, page * PAGE_ROWS, PAGE_ROWS);
				this.columns = answer.columns;
				this.total = answer.total;
				let rows = answer.rows;
				// Rows of many megabytes come a few at a time.
				while (rows.length && rows.length < Math.min(PAGE_ROWS, answer.total - page * PAGE_ROWS)) {
					const more = await this.reader.rows(this.entry.id, page * PAGE_ROWS + rows.length, PAGE_ROWS - rows.length);
					if (!more.rows.length) { break; }
					rows = [...rows, ...more.rows];
				}
				this.pages.set(page, rows);
				if (this.pages.size > KEPT_PAGES) { this.pages.delete(this.pages.keys().next().value!); }
				this.error = '';
				this.onChange();
			}
		} catch (error) {
			this.wanted = [];
			this.error = error instanceof Error ? error.message : String(error);
			this.onChange();
		} finally { this.reading = false; }
	}

	/** A column's numbers, one per row, or the values in the cell of `row`. */
	column(index: number, row?: number): Promise<Float64Array> {
		const key = `${index}:${row ?? ''}`;
		let numbers = this.numbers.get(key);
		if (!numbers) {
			numbers = this.reader.column(this.entry.id, index, this.total, row);
			this.numbers.set(key, numbers);
			numbers.catch(() => this.numbers.delete(key));
			if (this.numbers.size > 8) { this.numbers.delete(this.numbers.keys().next().value!); }
		}
		return numbers;
	}
}
