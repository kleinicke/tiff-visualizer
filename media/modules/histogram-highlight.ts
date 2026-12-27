import type { ImageSettings } from '../../shared/viewer-settings';
import { imageHistogram, type ActiveImage } from './active-image.js';
import { ImageRenderer, NormalizationHelper } from './normalization-helper.js';

/** Values from `low` up to, but not including, `high`. */
export interface ValueInterval { low: number; high: number }

const BINS = 256;
/** Work between two looks at the pointer, in samples. */
const SLICE_SAMPLES = 4_000_000;
/** Up to this many samples one pass is quick enough to answer without a preview. */
const DIRECT_SAMPLES = 8_000_000;
const LIT = 0xffd62bff; // #ff2bd6, a color that no colormap of the viewer uses
const DIMMED = 0x8c000000; // black at 55%

/**
 * The values the histogram counts in `bin`. The bars follow from the display
 * range (and, with a gamma curve or exposure, from the display table), so
 * nothing has to be stored per pixel. The outer bars also hold what is clipped.
 * `axis` is what the bars span when the plot reaches past the display range.
 */
export function binInterval(bin: number, image: ActiveImage, settings: ImageSettings, axis?: { min: number; max: number } | null): ValueInterval | null {
	const options = imageHistogram(image);
	const isFloat = options.isFloat ?? false, typeMin = options.typeMin ?? 0, typeMax = options.typeMax ?? (isFloat ? 1 : 255);
	const gammaMode = settings.normalization?.gammaMode ?? false;
	const { min, max } = axis ?? NormalizationHelper.getNormalizationRange(settings, options.stats, (gammaMode && options.gammaMax) || typeMax, isFloat, typeMin);
	if (!(max > min)) { return null; }
	const open = (low: number, high: number, first: boolean, last: boolean) => ({ low: first ? -Infinity : low, high: last ? Infinity : high });
	if (!gammaMode || NormalizationHelper.isIdentityTransformation(settings)) {
		const at = (edge: number) => min + (edge - 0.5) / (BINS - 1) * (max - min);
		return open(at(bin), at(bin + 1), bin === 0, bin === BINS - 1);
	}
	// The table rises, so the samples of one bar are one run of its entries.
	const integers = !isFloat && typeMin === 0 && typeMax <= 65535;
	const tableMax = integers && typeMax <= 255 ? 255 : 65535;
	const float = integers ? null : ImageRenderer.floatDisplayLut(settings, min, max);
	const lut = float?.lut ?? ImageRenderer.displayLut(settings, tableMax === 255 ? 8 : 16, tableMax, min, max);
	const from = lut.indexOf(bin), to = lut.lastIndexOf(bin);
	if (from < 0) { return null; }
	const at = (index: number) => float ? min + (index - 0.5) / float.scale : index;
	return open(at(from), at(to + 1), from === 0, to === lut.length - 1);
}

interface View {
	/** The image in client pixels. */
	left: number; top: number; width: number; height: number;
	/** The part of it to cover, in client pixels. */
	clip: { left: number; top: number; right: number; bottom: number };
	/** Device pixels per client pixel. */
	density: number;
}

/** Marks the samples of one interval in a picture no larger than the screen area it covers. */
export class HighlightScan {
	readonly pixels: Uint32Array<ArrayBuffer>;
	readonly columns: number;
	readonly rows: number;
	/** Image pixels covered: `x0` to `x1` and `y0` to `y1`. */
	readonly area: { x0: number; y0: number; x1: number; y1: number };
	matches = 0;
	private row: number;
	private readonly column: Uint16Array;
	private readonly planes: ArrayLike<number>[];
	private readonly stride: number;
	private readonly nodata: number;

	constructor(image: ActiveImage, private readonly interval: ValueInterval, view: View) {
		const raster = image.raster!;
		const { width, height } = raster;
		const { clip } = view;
		const x = (client: number) => (client - view.left) / view.width * width, y = (client: number) => (client - view.top) / view.height * height;
		this.area = {
			x0: Math.max(0, Math.floor(x(clip.left))), x1: Math.min(width, Math.ceil(x(clip.right))),
			y0: Math.max(0, Math.floor(y(clip.top))), y1: Math.min(height, Math.ceil(y(clip.bottom))),
		};
		const across = Math.max(0, this.area.x1 - this.area.x0), down = Math.max(0, this.area.y1 - this.area.y0);
		this.columns = Math.min(across, Math.ceil(across / width * view.width * view.density));
		this.rows = Math.min(down, Math.ceil(down / height * view.height * view.density));
		this.pixels = new Uint32Array(this.columns * this.rows).fill(DIMMED);
		this.column = Uint16Array.from({ length: across }, (_, index) => Math.floor(index * this.columns / across));
		this.row = this.area.y0;
		const channels = Math.min(raster.channels === 2 ? 1 : raster.channels, 3);
		this.planes = image.planar ? Array.from(image.planar).slice(0, 3)
			: Array.from({ length: raster.data ? channels : 0 }, () => raster.data!);
		this.stride = image.planar ? 1 : raster.channels;
		this.nodata = image.nodataValue ?? NaN;
		this.width = width;
	}
	private readonly width: number;

	/** Read about `samples` more samples, or every `step`th row and column. True once all are read. */
	advance(samples = Infinity, step = 1): boolean {
		const { x0, x1, y0, y1 } = this.area;
		const { planes, stride, column, pixels, columns, nodata, width } = this;
		const { low, high } = this.interval;
		const across = x1 - x0;
		if (!across || y1 <= y0) { return true; }
		const last = Math.min(y1, this.row + Math.max(1, Math.ceil(samples / (across * planes.length))) * step);
		for (; this.row < last; this.row += step) {
			const target = Math.floor((this.row - y0) * this.rows / (y1 - y0)) * columns;
			for (let channel = 0; channel < planes.length; channel++) {
				const data = planes[channel];
				const offset = stride === 1 ? 0 : channel;
				let at = (this.row * width + x0) * stride + offset;
				for (let index = 0; index < across; index += step, at += stride * step) {
					const value = data[at];
					if (value >= low && value < high && value !== nodata) { pixels[target + column[index]] = LIT; this.matches++; }
				}
			}
		}
		return this.row >= y1;
	}
}

/** Lights up the pixels of the histogram bar under the pointer, over a dimmed image. */
export class HistogramHighlight {
	enabled = false;
	private canvas: HTMLCanvasElement | null = null;
	private bin = -1;
	private axis: { min: number; max: number } | null = null;
	private frame = 0;
	private request = 0;

	constructor(
		private readonly settings: () => ImageSettings,
		/** The image on screen and its element, or null while they do not show one another. */
		private readonly source: () => { image: ActiveImage; element: HTMLElement } | null,
	) {
		for (const type of ['scroll', 'resize', 'blur'] as const) { window.addEventListener(type, this.clear, { passive: true }); }
	}

	setEnabled(enabled: boolean): void { this.enabled = enabled; if (!enabled) { this.clear(); } }

	/** Show the pixels of one bar on the plotted `axis`; -1 shows none. */
	point(bin: number, axis: { min: number; max: number } | null = null): void {
		if (!this.enabled || (bin === this.bin && axis?.min === this.axis?.min && axis?.max === this.axis?.max)) { return; }
		if (bin < 0) { this.clear(); return; }
		this.bin = bin;
		this.axis = axis;
		this.request++;
		if (!this.frame) { this.frame = requestAnimationFrame(() => { this.frame = 0; void this.draw(); }); }
	}

	readonly clear = (): void => {
		this.bin = -1;
		this.request++;
		if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0; }
		this.canvas?.remove();
		this.canvas = null;
	};

	dispose(): void {
		this.clear();
		for (const type of ['scroll', 'resize', 'blur'] as const) { window.removeEventListener(type, this.clear); }
	}

	private async draw(): Promise<void> {
		const request = this.request;
		const source = this.source();
		const interval = source?.image.raster ? binInterval(this.bin, source.image, this.settings(), this.axis) : null;
		if (!source || !interval) { this.clear(); return; }
		const start = performance.now();
		const { left, top, width, height } = source.element.getBoundingClientRect();
		const clip = { left: Math.max(0, left), top: Math.max(0, top), right: Math.min(innerWidth, left + width), bottom: Math.min(innerHeight, top + height) };
		if (clip.right <= clip.left || clip.bottom <= clip.top) { this.clear(); return; }
		const view = { left, top, width, height, clip, density: devicePixelRatio || 1 };
		const scan = new HighlightScan(source.image, interval, view);
		const { x0, x1, y0, y1 } = scan.area;
		const raster = source.image.raster!;
		const samples = (x1 - x0) * (y1 - y0) * Math.min(raster.channels, 3);
		let previewed = 0;
		if (samples > DIRECT_SAMPLES) {
			// A coarse picture first, so the light follows the pointer; every pixel after that.
			const preview = new HighlightScan(source.image, interval, view);
			preview.advance(Infinity, Math.max(2, Math.ceil(Math.sqrt(samples / 1_000_000))));
			this.paint(preview, view, raster.width, raster.height);
			previewed = performance.now() - start;
			await pause();
		}
		while (request === this.request && !scan.advance(SLICE_SAMPLES)) { await pause(); }
		if (request !== this.request) { return; }
		this.paint(scan, view, raster.width, raster.height);
		console.log(`[Perf] Histogram highlight ${(performance.now() - start).toFixed(1)}ms${previewed ? `, first light after ${previewed.toFixed(1)}ms` : ''} (${samples} samples, ${scan.matches} lit)`);
	}

	private paint(scan: HighlightScan, view: View, width: number, height: number): void {
		if (!scan.columns || !scan.rows) { return; }
		if (!this.canvas) {
			this.canvas = document.createElement('canvas');
			this.canvas.className = 'histogram-highlight';
			this.canvas.setAttribute('aria-hidden', 'true');
			document.body.append(this.canvas);
		}
		const { canvas } = this;
		const { x0, x1, y0, y1 } = scan.area;
		canvas.width = scan.columns;
		canvas.height = scan.rows;
		canvas.style.left = `${view.left + x0 / width * view.width}px`;
		canvas.style.top = `${view.top + y0 / height * view.height}px`;
		canvas.style.width = `${(x1 - x0) / width * view.width}px`;
		canvas.style.height = `${(y1 - y0) / height * view.height}px`;
		canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(scan.pixels.buffer), scan.columns, scan.rows), 0, 0);
	}
}

/** Let the pointer and the screen have a turn. */
function pause(): Promise<void> {
	return new Promise(resolve => {
		const channel = new MessageChannel();
		channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
		channel.port2.postMessage(null);
	});
}
