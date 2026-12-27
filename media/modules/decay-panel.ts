/**
 * Decay curves of a lifetime (FLIM) image: photon counts over time of the pixel
 * under the pointer, beside those of the selected ROIs or the whole image.
 */
import { mountView } from '../../ui/mount.js';
import DecayCurve from '../../ui/components/DecayCurve.svelte';
import { rasterizeRoi } from './measure/geometry.js';
import { isAreaKind, type Roi } from './measure/types.js';

export interface DecaySource {
	/** Changes when the curves do: another file, block or detector channel. */
	key: string;
	width: number;
	height: number;
	/** Nanoseconds per time bin. */
	binWidth: number;
	/** The time bin on screen, or null when the image shows another view. */
	shownBin: number | null;
	/** Counts per time bin, summed over rows of pixels (`y, x, length`). */
	curve(spans: Uint32Array): Promise<Float64Array>;
	showBin(bin: number): void;
}

export interface DecayPanelHost {
	source(): DecaySource | null;
	selectedRois(): Roi[];
}

export interface DecayCurveView {
	label: string;
	counts: Float64Array;
	photons: number;
	/** Mean arrival time in nanoseconds, as the image's own view has it. */
	mean: number;
}

export interface DecayModel {
	visible: boolean;
	/** The pixel under the pointer, then the ROIs or the image. */
	curves: (DecayCurveView | null)[];
	binWidth: number;
	shownBin: number | null;
	log: boolean;
	status: string;
	setLog(log: boolean): void;
	showBin(bin: number): void;
	copy(): void;
	close(): void;
}

/** Rows of pixels covered by any of the ROIs; a pixel in two of them counts once. */
export function roiSpans(rois: readonly Roi[], width: number, height: number): Uint32Array {
	const covered = new Uint8Array(width * height);
	for (const roi of rois) {
		const mask = rasterizeRoi(roi, width, height);
		for (let y = 0; y < mask.height; y++) {
			for (let x = 0; x < mask.width; x++) {
				if (mask.mask[y * mask.width + x]) { covered[(mask.y + y) * width + mask.x + x] = 1; }
			}
		}
	}
	const spans: number[] = [];
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (!covered[y * width + x]) { continue; }
			const start = x;
			while (x < width && covered[y * width + x]) { x++; }
			spans.push(y, start, x - start);
		}
	}
	return Uint32Array.from(spans);
}

function describe(label: string, counts: Float64Array, binWidth: number): DecayCurveView {
	let photons = 0, weighted = 0;
	counts.forEach((count, bin) => { photons += count; weighted += count * bin; });
	return { label, counts, photons, mean: weighted / photons * binWidth };
}

export function decayCsv(curves: readonly (DecayCurveView | null)[], binWidth: number): string {
	const shown = curves.filter(curve => curve !== null);
	const header = ['time_ns', ...shown.map(curve => `"${curve.label.replace(/"/g, '""')}"`)];
	const bins = Math.max(0, ...shown.map(curve => curve.counts.length));
	const rows = Array.from({ length: bins }, (_, bin) => [Number((bin * binWidth).toPrecision(9)), ...shown.map(curve => curve.counts[bin])].join(','));
	return [header.join(','), ...rows].join('\n');
}

const PIXEL = 0, REGION = 1;

export class DecayPanel {
	private view: ReturnType<typeof mountView<DecayModel>> | null = null;
	private visible = false;
	private log = true;
	private status = '';
	private key = '';
	private curves: (DecayCurveView | null)[] = [null, null];
	/** The newest request per curve while one is being read. */
	private waiting: ({ label: string, spans: Uint32Array } | null)[] = [null, null];
	private reading = [false, false];
	private pixel = '';

	constructor(private host: DecayPanelHost) {}

	isVisible(): boolean { return this.visible; }

	toggle(): void {
		this.visible = !this.visible;
		if (this.visible) { this.key = ''; this.refresh(); } else { this.render(); }
	}

	/** The image, its position or the selection changed. */
	refresh(): void {
		if (!this.visible) { return; }
		const source = this.host.source();
		if (!source) { this.visible = false; this.key = ''; this.render(); return; }
		if (source.key !== this.key) {
			this.key = source.key;
			this.curves = [null, null];
			this.waiting = [null, null];
			this.pixel = '';
			this.status = '';
		}
		this.selectionChanged();
	}

	selectionChanged(): void {
		const source = this.visible && this.host.source();
		if (!source) { return; }
		const rois = this.host.selectedRois().filter(roi => isAreaKind(roi.kind));
		const spans = roiSpans(rois, source.width, source.height);
		if (spans.length) {
			this.request(REGION, rois.length === 1 ? rois[0].name || 'ROI' : `${rois.length} ROIs`, spans);
		} else {
			this.request(REGION, 'Whole image', Uint32Array.from({ length: source.height * 3 }, (_, i) => [i / 3, 0, source.width][i % 3]));
		}
		this.render();
	}

	pointAt(x: number, y: number): void {
		if (!this.visible || this.pixel === `${x},${y}`) { return; }
		this.pixel = `${x},${y}`;
		this.request(PIXEL, `Pixel ${x}, ${y}`, Uint32Array.of(y, x, 1));
	}

	/** One read per curve at a time; then the newest position. */
	private request(slot: number, label: string, spans: Uint32Array): void {
		this.waiting[slot] = { label, spans };
		if (!this.reading[slot]) { void this.read(slot); }
	}

	private async read(slot: number): Promise<void> {
		this.reading[slot] = true;
		try {
			for (let next = this.waiting[slot]; next && this.visible; next = this.waiting[slot]) {
				this.waiting[slot] = null;
				const source = this.host.source();
				if (!source) { return; }
				const { key } = this;
				try {
					const counts = await source.curve(next.spans);
					if (key !== this.key) { continue; }
					this.curves[slot] = describe(next.label, counts, source.binWidth);
					this.status = '';
				} catch (error) {
					if (key !== this.key) { continue; }
					this.status = `The curve could not be read: ${error instanceof Error ? error.message : String(error)}`;
				}
				this.render();
			}
		} finally {
			this.reading[slot] = false;
		}
	}

	private render(): void {
		if (!this.view && !this.visible) { return; }
		const source = this.host.source();
		const model: DecayModel = {
			visible: this.visible && !!source,
			curves: [...this.curves],
			binWidth: source?.binWidth ?? 1,
			shownBin: source?.shownBin ?? null,
			log: this.log,
			status: this.status,
			setLog: log => { this.log = log; this.render(); },
			showBin: bin => source?.showBin(bin),
			copy: () => {
				navigator.clipboard.writeText(decayCsv(this.curves, source?.binWidth ?? 1)).then(
					() => { this.status = 'Copied as CSV'; this.render(); },
					() => { this.status = 'The clipboard is not available'; this.render(); });
			},
			close: () => { this.visible = false; this.render(); },
		};
		if (this.view) { this.view.update(model); } else { this.view = mountView(DecayCurve, model); }
	}
}
