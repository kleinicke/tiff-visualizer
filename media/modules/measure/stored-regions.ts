/**
 * Regions a microscope file stores beside its pictures (Nikon ND2): shapes,
 * and binary layers with the objects found in each plane. They are read when
 * the Measure panel is open, drawn only when asked for, and become ordinary
 * ROIs on request.
 */
import { decodeMaskRuns } from './roi-io.js';
import type { RoiManager } from './roi-manager.js';
import type { Roi } from './types.js';

interface StoredShape {
	kind: 'rect' | 'ellipse' | 'polygon' | 'line' | 'polyline' | 'point';
	name?: string;
	color?: string;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	angle?: number;
	points?: number[];
	/** Its place rests on a part of the format that no description settles. */
	unconfirmed?: boolean;
}

interface StoredObject { id: number; x: number; y: number; width: number; height: number; runs: number[] }

interface StoredLayer { name: string; color?: string; objects: StoredObject[]; error?: string }

export interface StoredRegionsData { rois: StoredShape[]; skippedRois: number; layers: StoredLayer[] }

export interface StoredRegionsSource {
	/** Changes with the file and the shown plane. */
	key: string;
	width: number;
	height: number;
	read(): Promise<StoredRegionsData>;
}

export interface StoredRegionsView {
	rois: number;
	layers: { name: string; color: string; count: number; shown: boolean; error?: string }[];
}

export interface StoredRegionsHost {
	source(): StoredRegionsSource | null;
	manager: RoiManager;
	showMask(canvas: HTMLCanvasElement | null): void;
	changed(): void;
	hint(text: string): void;
}

const LAYER_COLOR = '#ff3c3c';
const MASK_OPACITY = 0.45;
/** Objects are stored as masks of their bounding boxes; together they stay below this. */
const MAX_MASK_BYTES = 500_000_000;

/** Paint the inside runs of `object`, which count along the rows of its box. */
function paintObject(ctx: CanvasRenderingContext2D, object: StoredObject): void {
	let at = 0;
	object.runs.forEach((length, index) => {
		const end = at + length;
		// Odd entries lie inside the object. A run can go on in the next row.
		while (index % 2 && at < end) {
			const column = at % object.width;
			const count = Math.min(end - at, object.width - column);
			ctx.fillRect(object.x + column, object.y + Math.floor(at / object.width), count, 1);
			at += count;
		}
		at = end;
	});
}

export class StoredRegions {
	private key = '';
	private data: StoredRegionsData | null = null;
	private size = { width: 0, height: 0 };
	/** Layers drawn over the image, by position in the file's list; kept from plane to plane. */
	private shown = new Set<number>();
	private file = '';

	constructor(private readonly host: StoredRegionsHost) {}

	/** Follow the shown plane. */
	sync(): void {
		const source = this.host.source();
		if (source?.key === this.key) {
			this.paint();
			return;
		}
		this.key = source?.key ?? '';
		this.data = null;
		this.host.showMask(null);
		if (!source) { return; }
		const file = source.key.slice(0, source.key.lastIndexOf('|'));
		if (file !== this.file) {
			this.file = file;
			this.shown.clear();
		}
		this.size = { width: source.width, height: source.height };
		source.read().then(data => {
			if (this.key !== source.key) { return; }
			this.data = data;
			this.paint();
			this.host.changed();
		}, (error: unknown) => {
			// Another plane was asked for meanwhile, or the regions are damaged:
			// opening the panel again tries once more.
			if (this.key === source.key) { this.key = ''; }
			console.warn('Stored regions could not be read:', error);
		});
	}

	/** What the panel lists, or null when the file has nothing to offer. */
	view(): StoredRegionsView | null {
		const data = this.data;
		if (!data || (!data.rois.length && !data.layers.length)) { return null; }
		return {
			rois: data.rois.length,
			layers: data.layers.map((layer, index) => ({
				name: layer.name, color: layer.color || LAYER_COLOR, count: layer.objects.length, shown: this.shown.has(index), error: layer.error,
			})),
		};
	}

	toggleLayer(index: number): void {
		if (!this.shown.delete(index)) { this.shown.add(index); }
		this.paint();
		this.host.changed();
	}

	addRois(): void {
		const data = this.data;
		if (!data?.rois.length) { return; }
		const { manager } = this.host;
		manager.addMany(data.rois.map((shape, index): Roi => {
			const { unconfirmed: _unconfirmed, name, ...rest } = shape;
			return { ...rest, id: manager.nextId(), name: name || `Region ${index + 1}`, source: 'imported' } as Roi;
		}), { select: false });
		const notes = [`Added ${data.rois.length} stored ${data.rois.length === 1 ? 'region' : 'regions'}.`];
		if (data.skippedRois) { notes.push(`${data.skippedRois} of a kind this viewer does not have were left out.`); }
		if (data.rois.some(shape => shape.unconfirmed)) {
			notes.push('Check where outlines and rotated shapes lie: that part of the format is not documented.');
		}
		this.host.hint(notes.join(' '));
	}

	addLayer(index: number): void {
		const layer = this.data?.layers[index];
		if (!layer?.objects.length) { return; }
		const bytes = layer.objects.reduce((sum, object) => sum + object.width * object.height, 0);
		if (bytes > MAX_MASK_BYTES) {
			this.host.hint(`The objects of ${layer.name} are too large to add as ROIs.`);
			return;
		}
		const { manager } = this.host;
		manager.addMany(layer.objects.map(({ id, x, y, width, height, runs }): Roi => ({
			kind: 'mask', id: manager.nextId(), name: `${layer.name} ${id}`, group: layer.name, color: layer.color, source: 'imported',
			x, y, width, height, mask: decodeMaskRuns(runs, width * height),
		})), { select: false });
		this.host.hint(`Added ${layer.objects.length} objects of ${layer.name}.`);
	}

	private paint(): void {
		const layers = this.data?.layers.filter((layer, index) => this.shown.has(index) && layer.objects.length) ?? [];
		if (!layers.length) {
			this.host.showMask(null);
			return;
		}
		const canvas = document.createElement('canvas');
		canvas.width = this.size.width;
		canvas.height = this.size.height;
		const ctx = canvas.getContext('2d');
		if (!ctx) { return; }
		ctx.globalAlpha = MASK_OPACITY;
		for (const layer of layers) {
			ctx.fillStyle = layer.color || LAYER_COLOR;
			for (const object of layer.objects) { paintObject(ctx, object); }
		}
		this.host.showMask(canvas);
	}
}
