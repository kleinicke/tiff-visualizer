/**
 * The rows of a table that lists objects, as rings on the picture. Which
 * columns hold the positions is known by the names common catalogs use.
 */
import type { MarkPlace, TableColumn } from './contents-types.js';

/** Column pairs in pixels, and the number their programs give the first pixel. */
const PIXEL_COLUMNS: readonly (readonly [x: string, y: string, unit?: 'from-0' | 'from-1'])[] = [
	// SExtractor.
	['xwin_image', 'ywin_image', 'from-1'], ['x_image', 'y_image', 'from-1'], ['xpsf_image', 'ypsf_image', 'from-1'],
	// photutils and other Python tools, also when they write FITS.
	['xcentroid', 'ycentroid', 'from-0'], ['x_centroid', 'y_centroid', 'from-0'], ['x_fit', 'y_fit', 'from-0'], ['x_peak', 'y_peak', 'from-0'],
	['centroid_x', 'centroid_y', 'from-0'], ['x_0', 'y_0', 'from-0'],
	['x', 'y'], ['xpos', 'ypos'], ['x_pos', 'y_pos'], ['x_pix', 'y_pix'], ['xpix', 'ypix'], ['x_pixel', 'y_pixel'], ['xpixel', 'ypixel'],
	['xcen', 'ycen'], ['x_cen', 'y_cen'], ['xc', 'yc'], ['cx', 'cy'], ['xcenter', 'ycenter'], ['x_center', 'y_center'],
	['pos_x', 'pos_y'], ['column', 'row'], ['col', 'row'],
];
const SKY_COLUMNS: readonly (readonly [lon: string, lat: string])[] = [
	['ra', 'dec'], ['raj2000', 'dej2000'], ['_raj2000', '_dej2000'], ['ra_icrs', 'de_icrs'], ['raj2000', 'decj2000'],
	['alphawin_j2000', 'deltawin_j2000'], ['alpha_j2000', 'delta_j2000'], ['ra_deg', 'dec_deg'], ['ra_j2000', 'dec_j2000'], ['radeg', 'decdeg'],
];

/**
 * The columns that say where each row is. In a FITS file (`fits`) a pixel
 * position counts from 1 unless its program is known to do otherwise.
 */
export function findPlace(columns: readonly TableColumn[], fits: boolean): MarkPlace | null {
	const names = columns.map(column => column.numeric && column.values === 1 ? column.name.toLowerCase().trim() : '');
	for (const [first, second, unit] of PIXEL_COLUMNS) {
		const x = names.indexOf(first), y = names.indexOf(second);
		if (x >= 0 && y >= 0) { return { x, y, unit: unit ?? (fits ? 'from-1' : 'from-0') }; }
	}
	if (!fits) { return null; }
	for (const [lon, lat] of SKY_COLUMNS) {
		const x = names.indexOf(lon), y = names.indexOf(lat);
		if (x >= 0 && y >= 0) { return { x, y, unit: 'sky' }; }
	}
	return null;
}

/** Rings drawn at once; with more in view, an even part of them is. */
const MAX_DRAWN = 20_000;
const RADIUS_PX = 7;
const PICK_PX = 10;
/** A yellow that few colormaps end in, over a dark ring that holds on bright images. */
const MARK_COLOR = '#ffd400';
const SELECTED_COLOR = '#ff4f9a';

export class TableMarks {
	private hidden = false;
	/** The marked row; -1 for none. */
	selected = -1;

	/** `positions` holds `x, y` of each row in image pixels, `onPick` runs for a clicked ring. */
	constructor(private readonly positions: Float64Array, private readonly onPick: (row: number) => void) { }

	isHidden(): boolean { return this.hidden; }
	setHidden(hidden: boolean): void { this.hidden = hidden; }

	/** Rows whose position is inside a picture of this size. */
	countIn(width: number, height: number): number {
		let count = 0;
		for (let at = 0; at < this.positions.length; at += 2) {
			if (this.positions[at] >= 0 && this.positions[at] <= width && this.positions[at + 1] >= 0 && this.positions[at + 1] <= height) { count++; }
		}
		return count;
	}

	/** Where a row is, or null when it has no position. */
	at(row: number): { x: number, y: number } | null {
		const x = this.positions[row * 2], y = this.positions[row * 2 + 1];
		return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
	}

	/** Draw in image coordinates; `scale` is device pixels per image pixel. */
	draw(context: CanvasRenderingContext2D, _view: unknown, scale: number): void {
		const dpr = window.devicePixelRatio || 1;
		const { a, d, e, f } = context.getTransform();
		const { width, height } = context.canvas;
		const margin = RADIUS_PX * dpr;
		const visible: number[] = [];
		for (let at = 0; at < this.positions.length; at += 2) {
			const x = this.positions[at] * a + e, y = this.positions[at + 1] * d + f;
			if (x >= -margin && y >= -margin && x <= width + margin && y <= height + margin) { visible.push(x, y); }
		}
		// From here on in device pixels: a ring keeps its size at every zoom.
		context.save();
		context.setTransform(1, 0, 0, 1, 0, 0);
		// Close together when zoomed out: smaller, so that the picture shows.
		const radius = Math.max(2.5, Math.min(RADIUS_PX, RADIUS_PX * Math.sqrt(400 / Math.max(400, visible.length / 2)), RADIUS_PX * Math.max(0.5, scale))) * dpr;
		const step = Math.ceil(visible.length / 2 / MAX_DRAWN) * 2;
		context.beginPath();
		for (let at = 0; at < visible.length; at += step) {
			context.moveTo(visible[at] + radius, visible[at + 1]);
			context.arc(visible[at], visible[at + 1], radius, 0, 2 * Math.PI);
		}
		this.stroke(context, MARK_COLOR, 1.25 * dpr);
		const chosen = this.selected >= 0 ? this.at(this.selected) : null;
		if (chosen) {
			context.beginPath();
			context.arc(chosen.x * a + e, chosen.y * d + f, (RADIUS_PX + 3) * dpr, 0, 2 * Math.PI);
			this.stroke(context, SELECTED_COLOR, 2.25 * dpr);
		}
		context.restore();
	}

	private stroke(context: CanvasRenderingContext2D, color: string, width: number): void {
		context.strokeStyle = 'rgba(0, 0, 0, 0.55)';
		context.lineWidth = width * 2.2;
		context.stroke();
		context.strokeStyle = color;
		context.lineWidth = width;
		context.stroke();
	}

	/** Select the ring at a clicked image position; `radius` image pixels are close enough. */
	pick(point: { x: number, y: number }, radius: number): boolean {
		let best = -1, nearest = radius * radius;
		for (let at = 0; at < this.positions.length; at += 2) {
			const distance = (this.positions[at] - point.x) ** 2 + (this.positions[at + 1] - point.y) ** 2;
			if (distance <= nearest) { nearest = distance; best = at / 2; }
		}
		if (best < 0) { return false; }
		this.selected = best;
		this.onPick(best);
		return true;
	}

	onClick(point: { x: number, y: number }, _event: MouseEvent, scale = 1): boolean { return this.pick(point, PICK_PX / scale); }
}
