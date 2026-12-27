/**
 * The place of a file's contents in the viewer: decides when they are read
 * (the Metadata panel is open, or the file has no picture) and loads the code
 * for it then, so that opening an image costs nothing.
 */
import type { DecoderKind } from '../format-registry.js';
import type { ContentsModel, FileContents, FileContentsHost } from './file-contents.js';
import type { ContentsList } from './contents-types.js';

/** Formats whose files hold more than pictures. */
const KINDS: ReadonlySet<DecoderKind | undefined> = new Set<DecoderKind>(['fits', 'netcdf', 'dicom', 'czi', 'nd2', 'lif']);

export interface ContentsSlotHost extends FileContentsHost {
	/** Where the bytes of the open file are, and its format; undefined while the view is made of several. */
	source: () => { src: string, kind: DecoderKind | undefined } | undefined;
}

export class ContentsSlot {
	private contents: FileContents | null = null;
	private loading: Promise<FileContents> | null = null;
	/** Source of the file whose contents were asked for, perhaps before `contents` is there. */
	private asked = '';

	constructor(private readonly host: ContentsSlotHost) { }

	private load(): Promise<FileContents> {
		return this.loading ??= import('./file-contents.js').then(({ FileContents: Contents }) => this.contents = new Contents(this.host));
	}

	private list(): Promise<ContentsList | null> | null {
		const source = this.host.source();
		if (!source?.src || !KINDS.has(source.kind)) { return null; }
		const { src } = source;
		this.asked = src;
		return this.load().then(contents => this.asked === src ? contents.open(src) : null);
	}

	/** The list for the Metadata panel, which is read now if it was not before; null for a file that holds only a picture. */
	model(): ContentsModel | null {
		// A DICOM file with a picture holds nothing else, and a series has one file per slice.
		if (this.host.source()?.kind === 'dicom' && this.host.shown()) { return null; }
		const reading = this.list();
		if (!reading) { return null; }
		void reading.catch(error => console.warn('[Contents] could not be loaded', error));
		return this.contents?.model(this.asked) ?? null;
	}

	/**
	 * What to say about a file that failed to open as a picture. Without any
	 * picture in it, its only text or table is opened instead. Null when it
	 * holds nothing else that can be shown.
	 */
	async explainFailure(): Promise<string | null> {
		const list = await this.list();
		if (!list) { return null; }
		if (list.entries.some(({ kind, select }) => kind === 'image' && select)) { return 'The rest of what this file holds is listed in the Metadata panel.'; }
		this.contents?.openOnly();
		return 'There is no image in this file. What it holds is listed in the Metadata panel.';
	}

	/** Open a text of the metadata in the window for texts. */
	read(title: string, text: string): void { void this.load().then(contents => contents.readText(title, text)); }

	onLinkedFiles(src: string, found: Record<string, boolean>): void { this.contents?.onLinkedFiles(src, found); }
	/** The zoom changed. */
	redraw(): void { this.contents?.redraw(); }
	/** Another picture of the file is on screen. */
	pictureChanged(): void { this.contents?.pictureChanged(); }

	/** The file at `src` is opening: forget any other. */
	leave(src: string): void {
		if (this.asked === src) { return; }
		this.asked = '';
		this.contents?.close();
	}
}
