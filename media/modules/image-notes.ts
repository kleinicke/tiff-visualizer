/** One plane of notes, marks or regions a file keeps apart from its pixels (see dicom_overlay.rs). */
export interface ImageNotes {
	name: string;
	/** An area instead of text and lines. */
	region: boolean;
	columns: number;
	rows: number;
	/** Where the plane's first pixel lies on the image. */
	x: number;
	y: number;
	/** Lengths of clear and drawn pixels in turn, row by row. */
	runs: number[];
}

const NOTE_COLOR = '#ffd60a';
const REGION_COLOR = '#38d9ff';

/** The horizontal lines, in image pixels, that `notes` draws. */
export function noteSpans({ columns, x, y, runs }: ImageNotes): [x: number, y: number, length: number][] {
	const spans: [number, number, number][] = [];
	let at = 0;
	runs.forEach((run, index) => {
		if (index % 2 === 0) { at += run; return; }
		for (let left = run; left > 0;) {
			const column = at % columns;
			const length = Math.min(left, columns - column);
			spans.push([x + column, y + Math.floor(at / columns), length]);
			at += length;
			left -= length;
		}
	});
	return spans;
}

/** What to call the planes in a menu. */
export function noteNames(planes: readonly ImageNotes[]): string {
	return [...new Set(planes.map(plane => plane.name).filter(Boolean))].join(', ').slice(0, 40);
}

/** The planes over the displayed image, on a canvas of their own: no pixel of the image changes. */
export class ImageNotesOverlay {
	private readonly root = document.createElement('div');
	private readonly canvas = document.createElement('canvas');
	private planes: readonly ImageNotes[] | null = null;
	private handle = 0;

	constructor(private readonly getImageElement: () => HTMLElement | null) {
		this.root.className = 'image-notes-overlay';
		this.root.hidden = true;
		this.root.append(this.canvas);
		document.body.append(this.root);
		window.addEventListener('scroll', () => this.scheduleRedraw(), { capture: true, passive: true });
		window.addEventListener('resize', () => this.scheduleRedraw());
	}

	/** Null hides them. */
	setNotes(planes: readonly ImageNotes[] | null, width = 0, height = 0): void {
		if (planes !== this.planes) {
			this.planes = planes;
			if (planes) { this.paint(planes, width, height); }
		}
		this.scheduleRedraw();
	}

	scheduleRedraw(): void {
		if (this.handle || (!this.planes && this.root.hidden)) { return; }
		this.handle = requestAnimationFrame(() => { this.handle = 0; this.place(); });
	}

	private paint(planes: readonly ImageNotes[], width: number, height: number): void {
		this.canvas.width = width;
		this.canvas.height = height;
		const ctx = this.canvas.getContext('2d');
		if (!ctx) { return; }
		for (const plane of planes) {
			ctx.fillStyle = plane.region ? REGION_COLOR : NOTE_COLOR;
			for (const [x, y, length] of noteSpans(plane)) { ctx.fillRect(x, y, length, 1); }
		}
	}

	private place(): void {
		const image = this.planes ? this.getImageElement()?.getBoundingClientRect() : undefined;
		this.root.hidden = !image?.width || !image.height;
		if (!image || this.root.hidden) { return; }
		const { style } = this.root;
		style.left = `${image.left}px`;
		style.top = `${image.top}px`;
		style.width = `${image.width}px`;
		style.height = `${image.height}px`;
		// Thin lines must not drop out of a reduced picture.
		this.canvas.style.imageRendering = image.width < this.canvas.width ? 'auto' : 'pixelated';
	}
}
