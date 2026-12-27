import type { ImageSettings } from '../../shared/viewer-settings';
import type { ViewerToHostMessage } from '../../shared/viewer-protocol';
import type { HistogramOptions } from './histogram-types';
import { NormalizationHelper } from './normalization-helper.js';

export interface ValueRange { min: number; max: number }
export type RangeEnd = 'low' | 'high';
type DisplayRangeMessage = Extract<ViewerToHostMessage, { type: 'displayRange' }>;

/** What the two handles on the histogram show: the plotted axis and the range on it. */
export interface RangeHandles {
	axis: ValueRange;
	low: number;
	high: number;
	integer: boolean;
	/** The range was set by hand, so there is an automatic one to go back to. */
	manual: boolean;
}

/** Most pixels a search for the lowest and highest sample reads. */
const RANGE_SCAN_PIXELS = 2_000_000;
/** How long to wait for the host to apply a range before showing what is really set. */
const APPLY_TIMEOUT_MS = 400;

const scannedRanges = new WeakMap<object, { nodata: number | undefined; range: ValueRange | null }>();

/** Lowest and highest sample of the plotted channels, read once per decoded buffer. */
export function sampleRange(options: HistogramOptions): ValueRange | null {
	const planes = options.planarData?.slice(0, 3) ?? (options.rawData ? [options.rawData] : []);
	const key = planes[0] as object | undefined;
	if (!key) { return null; }
	const known = scannedRanges.get(key);
	if (known && known.nodata === options.nodataValue) { return known.range; }
	const channels = options.planarData ? 1 : options.channels || 3;
	const used = Math.min(channels, 3);
	let min = Infinity, max = -Infinity;
	for (const data of planes) {
		const stride = channels * Math.max(1, Math.ceil(data.length / channels / RANGE_SCAN_PIXELS));
		for (let pixel = 0; pixel < data.length; pixel += stride) {
			for (let channel = 0; channel < used; channel++) {
				const value = data[pixel + channel];
				if (!Number.isFinite(value) || value === options.nodataValue) { continue; }
				if (value < min) { min = value; }
				if (value > max) { max = value; }
			}
		}
	}
	const range = min <= max ? { min, max } : null;
	scannedRanges.set(key, { nodata: options.nodataValue, range });
	return range;
}

/**
 * The part of the value axis to plot around a display range. It holds every
 * sample, so values outside the range stay visible, unless the range is so
 * narrow (below a seventh of the axis) that its two handles would sit on top
 * of each other. Then it reaches three range widths to either side.
 */
export function plottedAxis(range: ValueRange, samples: ValueRange | null, integer: boolean): ValueRange {
	const width = range.max - range.min;
	const min = Math.max(Math.min(samples?.min ?? range.min, range.min), range.min - 3 * width);
	const max = Math.min(Math.max(samples?.max ?? range.max, range.max), range.max + 3 * width);
	return integer ? { min: Math.floor(min), max: Math.ceil(max) } : { min, max };
}

/** A dragged value: whole for integer images, else to about a thousandth of the axis. */
export function roundOnAxis(value: number, axis: ValueRange, integer: boolean): number {
	if (value <= axis.min) { return axis.min; }
	if (value >= axis.max) { return axis.max; }
	if (integer) { return Math.round(value); }
	const digits = 3 - Math.floor(Math.log10(axis.max - axis.min));
	if (digits < 0) { return Math.round(value / 10 ** -digits) * 10 ** -digits; }
	return digits > 100 ? value : Number(value.toFixed(digits));
}

/** Move one end of the range without letting it reach the other one. */
export function movedRange(handles: RangeHandles, end: RangeEnd, value: number): ValueRange {
	const { axis, low, high, integer } = handles;
	const gap = integer ? 1 : (axis.max - axis.min) / 500;
	const target = roundOnAxis(value, axis, integer);
	return end === 'low'
		? { min: Math.min(target, Math.max(axis.min, high - gap)), max: high }
		: { min: low, max: Math.max(target, Math.min(axis.max, low + gap)) };
}

/**
 * The display range as the histogram's handles edit it. The host owns the
 * range: a drag posts one value at a time and sends the next once the image
 * was drawn with it, and the plot keeps still meanwhile.
 */
export class HistogramRange {
	handles: RangeHandles | null = null;
	/** Set while a handle moves. */
	private drag: { mode?: 'auto' | 'gamma'; start: ValueRange } | null = null;
	private queued: ValueRange | null = null;
	private sent: ValueRange | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	/** The last mode that was not a manual range, and the image it belongs to. */
	private automatic: { mode: 'auto' | 'gamma'; resource?: string } | null = null;

	constructor(
		private readonly settings: () => ImageSettings,
		private readonly post: (message: DisplayRangeMessage) => void,
		/** The handles moved: show them. */
		private readonly changed: () => void,
		/** The range has settled: bin the samples again. */
		private readonly settled: () => void,
	) {}

	/**
	 * The axis to bin over, and the handles that go with it. Null where the
	 * histogram does not plot the image's own values: converted units, or a
	 * gamma curve or exposure that shapes the bins.
	 */
	plan(options: HistogramOptions, ownValues = !!(options.rawData || options.planarData)): ValueRange | null {
		this.handles = null;
		const settings = options.settings ?? this.settings();
		const mode = settings.normalization?.autoNormalize ? 'auto' : settings.normalization?.gammaMode ? 'gamma' : null;
		if (mode) { this.automatic = { mode, resource: settings.resourceUri }; }
		const integer = !options.isFloat;
		if (!ownValues || settings.rgbAs24BitGrayscale || (settings.normalizedFloatMode && integer)) { return null; }
		if (mode === 'gamma' && !NormalizationHelper.isIdentityTransformation(settings)) { return null; }
		const typeMin = options.typeMin ?? 0, typeMax = (mode === 'gamma' && options.gammaMax) || (options.typeMax ?? (integer ? 255 : 1));
		const range = NormalizationHelper.getNormalizationRange(settings, options.stats, typeMax, !integer, typeMin);
		if (!(range.min < range.max) || !Number.isFinite(range.max - range.min)) { return null; }
		// All 256 values of a byte image fit the plot one by one.
		const samples = mode === 'gamma' ? null : mode === null && integer && typeMax - typeMin <= 255
			? { min: typeMin, max: typeMax } : sampleRange(options);
		const axis = mode === 'gamma' ? range : plottedAxis(range, samples, integer);
		this.handles = { axis, low: range.min, high: range.max, integer, manual: mode === null };
		return axis;
	}

	/** Called whenever the image was drawn; true while the plot has to keep still. */
	keepStill(): boolean {
		if (this.drag) { this.sendQueued(); return true; }
		if (this.sent && !this.isApplied(this.sent)) { return true; }
		this.finish();
		return false;
	}

	begin(): void {
		const { handles } = this;
		if (!handles) { return; }
		this.drag = { mode: handles.manual ? undefined : this.automatic?.mode, start: { min: handles.low, max: handles.high } };
	}

	move(end: RangeEnd, value: number): void {
		if (!this.handles || !this.drag) { return; }
		this.show(movedRange(this.handles, end, value));
		this.queued = { min: this.handles.low, max: this.handles.high };
		if (!this.sent) { this.sendQueued(); }
	}

	end(): void {
		const { handles } = this;
		if (!this.drag || !handles) { return; }
		this.drag = null;
		this.commit({ min: handles.low, max: handles.high });
	}

	/** Give up a drag and show what was set before it. */
	cancel(): void {
		const { drag } = this;
		if (!drag) { return; }
		this.drag = null;
		if (drag.mode) { this.backTo(drag.mode); }
		else { this.show(drag.start); this.commit(drag.start); }
	}

	/** One step of the keyboard. */
	step(end: RangeEnd, fraction: number): void {
		const { handles } = this;
		if (!handles || this.drag) { return; }
		const size = Math.max((handles.axis.max - handles.axis.min) * Math.abs(fraction), handles.integer ? 1 : 0);
		const range = movedRange(handles, end, (end === 'low' ? handles.low : handles.high) + Math.sign(fraction) * size);
		if (range.min === handles.low && range.max === handles.high) { return; }
		this.show(range);
		this.commit(range);
	}

	/** Back to the automatic range that this image had, or else to its format's own. */
	reset(): void {
		if (this.drag || !this.handles?.manual) { return; }
		this.backTo(this.automatic?.resource === this.settings().resourceUri ? this.automatic?.mode : undefined);
	}

	dispose(): void { this.drag = null; this.finish(); }

	private show(range: ValueRange): void {
		if (!this.handles) { return; }
		this.handles = { ...this.handles, low: range.min, high: range.max, manual: true };
		this.changed();
	}

	private backTo(mode?: 'auto' | 'gamma'): void {
		this.finish();
		this.post({ type: 'displayRange', value: null, mode, final: true });
	}

	private commit(range: ValueRange): void {
		this.queued = null;
		this.send(range, true);
		if (this.isApplied(range)) { this.finish(); this.settled(); }
	}

	private sendQueued(): void {
		const range = this.queued;
		this.queued = null;
		this.clearTimer();
		this.sent = null;
		if (range) { this.send(range, false); }
	}

	private send(range: ValueRange, final: boolean): void {
		this.clearTimer();
		this.sent = range;
		this.timer = setTimeout(() => {
			this.timer = null;
			if (this.drag) { this.sendQueued(); return; }
			this.sent = null;
			this.settled();
		}, APPLY_TIMEOUT_MS);
		this.post({ type: 'displayRange', value: range, final });
	}

	private isApplied(range: ValueRange): boolean {
		const { normalization } = this.settings();
		return !!normalization && !normalization.autoNormalize && !normalization.gammaMode && normalization.min === range.min && normalization.max === range.max;
	}

	private clearTimer(): void { if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; } }
	private finish(): void { this.clearTimer(); this.sent = null; this.queued = null; }
}
