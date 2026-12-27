/**
 * An overview of a microscopy file's series or stage positions: a small
 * picture of each, read as its tile scrolls into view. A click shows the series.
 */
import { mountView } from '../../ui/mount.js';
import SeriesOverview from '../../ui/components/SeriesOverview.svelte';
import { robustRange } from './robust-range.js';
import type { ScientificDecodedImage } from './types.js';

export interface SeriesSource {
	/** The file; tiles are kept as long as it stays open. */
	resource: string;
	/** What the axis counts, in the plural. */
	title: string;
	axis: string;
	names: string[];
	current: number;
	decode(indices: Record<string, number>): Promise<ScientificDecodedImage>;
}

export interface SeriesTile {
	name: string;
	/** Size, planes and channels. */
	detail: string;
	canvas: HTMLCanvasElement | null;
	error: string;
}

export interface SeriesOverviewModel {
	visible: boolean;
	title: string;
	tiles: SeriesTile[];
	current: number;
	/** The tile came into view: read its picture. */
	want(index: number): void;
	show(index: number): void;
	close(): void;
}

const TILE_PIXELS = 160;
const RETRY_MS = 150;

export class SeriesOverviewPanel {
	private view: ReturnType<typeof mountView<SeriesOverviewModel>> | null = null;
	private source: SeriesSource | null = null;
	private wanted: number[] = [];
	private reading = false;
	private readonly model: SeriesOverviewModel = {
		visible: false, title: '', tiles: [], current: 0,
		want: index => this.want(index),
		show: index => this.host.show(this.source!.axis, index),
		close: () => this.close(),
	};

	constructor(private readonly host: { source(): SeriesSource | null, show(axis: string, index: number): void }) {}

	isVisible(): boolean { return this.model.visible; }

	open(): void {
		const source = this.host.source();
		if (!source) { return; }
		if (this.source?.resource !== source.resource) {
			this.wanted = [];
			this.model.tiles = source.names.map((name): SeriesTile => ({ name, detail: '', canvas: null, error: '' }));
		}
		this.source = source;
		this.model.title = source.title;
		this.model.current = source.current;
		this.model.visible = true;
		this.render();
		void this.readWanted();
	}

	close(): void {
		if (!this.model.visible) { return; }
		this.model.visible = false;
		this.render();
	}

	/** Another plane or file is on screen. */
	sync(): void {
		if (!this.source) { return; }
		const source = this.host.source();
		if (source?.resource !== this.source.resource) {
			this.source = null;
			this.wanted = [];
			this.model.tiles = [];
			this.close();
			return;
		}
		this.source = source;
		if (this.model.current !== source.current) {
			this.model.current = source.current;
			this.render();
		}
	}

	private want(index: number): void {
		const tile = this.model.tiles[index];
		if (!tile || tile.canvas || tile.error || this.wanted.includes(index)) { return; }
		this.wanted.push(index);
		void this.readWanted();
	}

	/** One tile at a time, so that stepping through the file stays quick. */
	private async readWanted(): Promise<void> {
		if (this.reading) { return; }
		this.reading = true;
		try {
			while (this.source && this.model.visible && this.wanted.length) {
				const { resource } = this.source;
				const index = this.wanted[0];
				let result: Partial<SeriesTile>;
				try {
					result = await readTile(this.source, index);
				} catch (error) {
					// The viewer moved to another plane, which goes first.
					if ((error as { name?: string } | null)?.name === 'AbortError') {
						await new Promise(resolve => setTimeout(resolve, RETRY_MS));
						continue;
					}
					result = { error: error instanceof Error ? error.message : String(error) };
				}
				if (this.source?.resource !== resource) { continue; }
				this.wanted.shift();
				this.model.tiles = this.model.tiles.map((tile, at) => at === index ? { ...tile, ...result } : tile);
				this.render();
			}
		} finally {
			this.reading = false;
		}
	}

	private render(): void {
		const model = { ...this.model };
		if (this.view) { this.view.update(model); } else { this.view = mountView(SeriesOverview, model); }
	}
}

/** The middle of the stack at the first time point, in the first channel. */
async function readTile(source: SeriesSource, index: number): Promise<Partial<SeriesTile>> {
	let decoded = await source.decode({ [source.axis]: index });
	const selectors: { name: string, size: number }[] = decoded.metadata?.selectors ?? [];
	const depth = selectors.find(selector => selector.name === 'Z')?.size ?? 1;
	if (depth > 2) { decoded = await source.decode({ [source.axis]: index, Z: Math.floor(depth / 2) }); }
	const axes = selectors.filter(selector => selector.name !== source.axis && selector.size > 1).map(({ name, size }) => `${name} ${size}`);
	return { canvas: tileCanvas(decoded), detail: [`${decoded.width} × ${decoded.height}`, ...axes].join(' · ') };
}

/** `image` reduced to a tile: each pixel is the mean of the samples it covers. */
function tileCanvas(image: ScientificDecodedImage): HTMLCanvasElement {
	const { width, height, channels, data, numericDomain } = image;
	const scale = Math.max(1, width / TILE_PIXELS, height / TILE_PIXELS);
	const columns = Math.max(1, Math.round(width / scale)), rows = Math.max(1, Math.round(height / scale));
	const colour = channels >= 3;
	const { typeMin, typeMax } = numericDomain;
	const range = (colour && typeMax === 255 ? null
		: robustRange({ width, height, channels, data, isFloat: numericDomain.sampleFormat === 3, typeMax })) ?? { min: typeMin, max: typeMax };
	const canvas = document.createElement('canvas');
	canvas.width = columns; canvas.height = rows;
	const out = new ImageData(columns, rows);
	for (let row = 0; row < rows; row++) {
		const top = Math.floor(row * height / rows), bottom = Math.max(top + 1, Math.floor((row + 1) * height / rows));
		for (let column = 0; column < columns; column++) {
			const left = Math.floor(column * width / columns), right = Math.max(left + 1, Math.floor((column + 1) * width / columns));
			const at = (row * columns + column) * 4;
			for (let c = 0; c < (colour ? 3 : 1); c++) {
				let sum = 0, count = 0;
				for (let y = top; y < bottom; y++) {
					for (let x = left; x < right; x++) {
						const value = data[(y * width + x) * channels + c];
						if (Number.isFinite(value)) { sum += value; count++; }
					}
				}
				out.data[at + c] = count ? (sum / count - range.min) / (range.max - range.min) * 255 : 0;
			}
			if (!colour) { out.data[at + 1] = out.data[at + 2] = out.data[at]; }
			out.data[at + 3] = 255;
		}
	}
	canvas.getContext('2d')!.putImageData(out, 0, 0);
	return canvas;
}
