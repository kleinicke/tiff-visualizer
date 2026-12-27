/**
 * What the open file holds besides its picture: the list in the Metadata
 * panel, the window that shows a text or a table of it, and the rings that
 * mark a table's rows in the picture. Loaded when it is first needed.
 */
import { DecodeWorkerClient } from '../decode-worker-client.js';
import type { ViewerToHostMessage } from '../../../shared/viewer-protocol.js';
import type { TagEntry } from '../tiff-tag-utils.js';
import { ImageCellsOverlay } from '../cells/image-cells-overlay.js';
import { ContentWindow } from './content-window.js';
import { ContentsReader } from './contents-reader.js';
import { actionOf, contentsRows, isWorthListing, type EntryAction } from './contents-rows.js';
import type { ContentsEntry, ContentsList, MarkPlace } from './contents-types.js';
import { clearance, freePoint } from './free-point.js';
import { TableMarks } from './table-marks.js';
import { TableSource } from './table-source.js';

export interface FileContentsHost {
	postMessage: (message: ViewerToHostMessage) => void;
	/** Show another part of the file as the picture. */
	show: (selection: NonNullable<ContentsEntry['select']>) => void;
	/** Which part the picture is; null when there is none. */
	shown: () => NonNullable<ContentsEntry['select']> | null;
	getImageElement: () => HTMLElement | null;
	getImageSize: () => { width: number, height: number } | null;
	/** Whether the picture shows its rows in reverse of the stored order. */
	rowsReversed: () => boolean;
	/** Viewer pixels taken by the host's own fixed chrome. */
	getInsets: () => { top: number, bottom: number };
	/** Move a point (0 to 1 across the picture, or beyond it) to the middle of the view. */
	centerOn: (x: number, y: number) => void;
	/** The list changed: render the Metadata panel again. */
	onChange: () => void;
}

export interface ContentsModel {
	/** What is going on, or what went wrong; '' when the list is there. */
	status: string;
	rows: TagEntry[];
	/** The row of the part on screen, or -1. */
	active: number;
	/** How many entries there are. */
	count: number;
	note: string;
}

export class FileContents {
	/** Where the bytes of the listed file are, which also names it. */
	private src = '';
	/** A worker of its own: stepping through planes ends the decodes of the viewer's. */
	private readonly worker = new DecodeWorkerClient();
	private reader: ContentsReader | null = null;
	private listing: Promise<ContentsList | null> | null = null;
	private list: ContentsList | null = null;
	private error = '';
	private built: ReturnType<typeof contentsRows> | null = null;
	private links = new Map<string, boolean>();
	private readonly window: ContentWindow;
	private readonly overlay: ImageCellsOverlay;
	private marks: TableMarks | null = null;
	/** The picture the marks were made for. */
	private markedPicture = '';
	private table: TableSource | null = null;
	private place: MarkPlace | null = null;

	constructor(private readonly host: FileContentsHost) {
		this.overlay = new ImageCellsOverlay(host);
		this.window = new ContentWindow({
			mark: (place, unasked) => { void this.mark(place, unasked); },
			selectRow: row => this.selectRow(row),
			closed: () => { this.table = null; this.clearMarks(); },
		});
	}

	/** The list of the file at `src`, read once; null when there is nothing worth listing or it cannot be read. */
	open(src: string): Promise<ContentsList | null> {
		if (src === this.src && this.listing) { return this.listing; }
		this.close();
		this.src = src;
		const reader = this.reader = new ContentsReader(src, this.worker);
		this.listing = reader.list().then((list): ContentsList | null => {
			if (this.reader !== reader) { return null; }
			this.list = isWorthListing(list) ? list : { ...list, entries: [] };
			this.askForLinks();
			return this.list.entries.length ? this.list : null;
		}, (error: unknown): null => {
			if (this.reader !== reader) { return null; }
			this.error = error instanceof Error ? error.message : String(error);
			return null;
		}).finally(() => { if (this.reader === reader) { this.host.onChange(); } });
		return this.listing;
	}

	/** Another file is open: forget this one, its window and its marks. */
	close(): void {
		if (this.reader) {
			this.reader.dispose();
			this.worker.stop();
		}
		this.reader = null;
		this.src = '';
		this.listing = null;
		this.list = null;
		this.error = '';
		this.built = null;
		this.links = new Map();
		this.window.close();
	}

	/** Open the only text or table of a file that has nothing else to look at. */
	openOnly(): void {
		const shown = this.list?.entries.filter(entry => ['show', 'table', 'text'].includes(actionOf(entry) ?? '')) ?? [];
		if (shown.length === 1) { this.run(shown[0], actionOf(shown[0])!); }
	}

	redraw(): void { this.overlay.scheduleRedraw(); }

	/** A new picture of the same file is on screen: marks belong to the one they were made for. */
	pictureChanged(): void {
		if (this.place && this.table && this.picture()?.id !== this.markedPicture) { void this.mark(this.place); }
		this.redraw();
	}

	/** Which linked files the host found (`linkedFiles`). */
	onLinkedFiles(src: string, found: Record<string, boolean>): void {
		if (src !== this.src) { return; }
		this.links = new Map(Object.entries(found));
		this.built = null;
		this.host.onChange();
	}

	model(src: string): ContentsModel | null {
		if (src !== this.src) { return null; }
		if (!this.list) {
			const status = this.error ? `The contents could not be listed: ${this.error}` : 'Reading what the file holds…';
			return { status, rows: [], active: -1, count: 0, note: '' };
		}
		if (!this.list.entries.length) { return null; }
		this.built ??= contentsRows(this.list, this.links, (entry, action) => this.run(entry, action));
		const shown = this.picture();
		const { entries, note, truncated } = this.list;
		return {
			status: '', rows: this.built.rows, active: shown ? this.built.entries.indexOf(shown) : -1, count: entries.length,
			note: [note, truncated ? `Only the first ${entries.length.toLocaleString()} are listed` : ''].filter(Boolean).join('. '),
		};
	}

	/** Open a text of the metadata, such as the XML of an OME-TIFF, in the window. */
	readText(title: string, text: string): void { this.window.showText(title, Promise.resolve(text)); }

	/** The entry the picture on screen is. */
	private picture(): ContentsEntry | undefined {
		const shown = this.host.shown();
		if (!shown) { return undefined; }
		return this.list?.entries.find(({ select }) => select && (select.variableName !== undefined
			? select.variableName === shown.variableName
			: Object.entries(select.indices ?? {}).every(([axis, index]) => (shown.indices?.[axis] ?? 0) === index)));
	}

	private run(entry: ContentsEntry, action: EntryAction): void {
		// The panel may still show the file that was open before.
		if (!this.list?.entries.includes(entry)) { return; }
		switch (action) {
			case 'show': this.host.show(entry.select!); break;
			case 'text': this.window.showText(entry.name, this.reader!.text(entry.id)); break;
			case 'table': this.openTable(entry); break;
			case 'save': void this.save(entry); break;
			case 'link': this.follow(entry); break;
		}
	}

	private openTable(entry: ContentsEntry): void {
		this.clearMarks();
		const table = new TableSource(entry, this.reader!, () => { if (this.table === table) { this.window.refresh(); } });
		this.table = table;
		this.window.showTable(table, this.isFits());
	}

	/** Entries of a FITS file are named by their position in it. */
	private isFits(): boolean { return /^\d+@\d+$/.test(this.list?.entries[0]?.id ?? ''); }

	private async save(entry: ContentsEntry): Promise<void> {
		try {
			const bytes = await this.reader!.embedded(entry.id);
			const extension = /\.\w+$/.exec(entry.id)?.[0] ?? '';
			const name = entry.name.replace(/[\\/:*?"<>|]+/g, '_');
			this.host.postMessage({ type: 'measureSaveBinary', fileName: name.toLowerCase().endsWith(extension) ? name : name + extension, bytes: Array.from(bytes) });
		} catch (error) {
			this.host.postMessage({ type: 'showMessage', level: 'error', message: `${entry.name} could not be read: ${error instanceof Error ? error.message : String(error)}` });
		}
	}

	private follow(entry: ContentsEntry, steps = 0): void {
		const { file, place } = entry.target!;
		if (file) { this.host.postMessage({ type: 'openLinkedFile', resource: this.src, path: file }); return; }
		// A link may lead to a link, and in a circle.
		const target = this.list!.entries.find(({ id }) => id === place);
		const action = target && (target.kind === 'link' ? 'link' : target.table || target.select || target.kind === 'text' ? 'follow' : null);
		if (target && action === 'link' && steps < 8) { this.follow(target, steps + 1); return; }
		if (target && action === 'follow') {
			this.run(target, target.select ? 'show' : target.kind === 'text' ? 'text' : 'table');
			return;
		}
		this.host.postMessage({ type: 'showMessage', level: 'info', message: target ? `${entry.name} links to ${place}${target.value ? ` (${target.value})` : ''}.` : `${entry.name} links to ${place}, which is not in this file.` });
	}

	private askForLinks(): void {
		const paths = [...new Set(this.list!.entries.flatMap(({ target }) => target?.file ? [target.file] : []))];
		if (paths.length) { this.host.postMessage({ type: 'findLinkedFiles', resource: this.src, paths: paths.slice(0, 1000) }); }
	}

	private clearMarks(): void {
		this.overlay.clear();
		this.marks = null;
		this.markedPicture = '';
		this.place = null;
	}

	/**
	 * Mark the rows of the open table by two of its columns; null takes the
	 * marks away. `unasked` marks show only when some row is in the picture.
	 */
	private async mark(place: MarkPlace | null, unasked = false): Promise<void> {
		const { table } = this;
		this.clearMarks();
		if (!place || !table) { return; }
		const say = (text: string): void => { if (!unasked) { this.window.setMarks(text, true); } };
		const size = this.host.getImageSize();
		const picture = this.picture();
		this.place = place;
		if (!size || !picture) { say('There is no picture to mark'); return; }
		this.markedPicture = picture.id;
		say('Reading the positions…');
		let positions: Float64Array;
		try { positions = await this.reader!.marks(table.entry.id, place, picture.id, table.total); }
		catch (error) {
			if (this.place === place) { say(error instanceof Error ? error.message : String(error)); }
			return;
		}
		if (this.place !== place || this.table !== table) { return; }
		if (this.host.rowsReversed()) {
			for (let at = 1; at < positions.length; at += 2) { positions[at] = size.height - positions[at]; }
		}
		const marks = new TableMarks(positions, row => this.window.selectRow(row));
		const inside = marks.countIn(size.width, size.height);
		if (unasked && !inside) { return; }
		marks.selected = this.window.selectedRow;
		this.marks = marks;
		this.overlay.add(marks);
		this.window.setMarks(`${inside.toLocaleString()} of ${table.total.toLocaleString()} rows are in the picture`, true);
	}

	/** Mark the row chosen in the table, and bring it into view. */
	private selectRow(row: number): void {
		if (!this.marks) { return; }
		this.marks.selected = row;
		this.redraw();
		const point = this.marks.at(row);
		const size = this.host.getImageSize();
		const rect = this.host.getImageElement()?.getBoundingClientRect();
		if (!point || !size || !rect || point.x < 0 || point.y < 0 || point.x > size.width || point.y > size.height) { return; }
		const at = { x: rect.left + point.x / size.width * rect.width, y: rect.top + point.y / size.height * rect.height };
		const { innerWidth, innerHeight } = window;
		const insets = this.host.getInsets();
		const view = { left: 0, top: insets.top, right: innerWidth, bottom: innerHeight - insets.bottom };
		const panels = [...document.querySelectorAll('.metadata-panel, .dataset-overlay')].map(panel => panel.getBoundingClientRect()).filter(panel => panel.width > 0);
		if (clearance(at, view, panels) < 24) {
			const free = freePoint(at, view, panels);
			this.host.centerOn(point.x / size.width - (free.x - innerWidth / 2) / rect.width, point.y / size.height - (free.y - innerHeight / 2) / rect.height);
		}
	}
}

