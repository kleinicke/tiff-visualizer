import type { ImageSettings } from '../../shared/viewer-settings';
import type { ViewerToHostMessage } from '../../shared/viewer-protocol';
import { formatNumber } from '../../shared/number-format';
import RangeHint from '../../ui/components/RangeHint.svelte';
import { mountView } from '../../ui/mount.js';
import type { ActiveImage } from './active-image';
import { channelSamples, type MeasurementSource } from './measure/types.js';
import { NormalizationHelper } from './normalization-helper.js';
import { robustRange } from './robust-range.js';

/** Displayed levels (0 black, 1 white) up to and from which a picture looks empty. */
const NEARLY_BLACK = 0.1, NEARLY_WHITE = 0.9;
/** Below this share of the full range, the few outliers would still leave the picture flat. */
const OUTLIERS_DOMINATE = 0.3;

export interface RangeSuggestion {
	min: number;
	max: number;
	/** False when a few outliers lie outside, which the automatic range would include. */
	all: boolean;
}

/** Lowest and highest sample, without alpha and missing values. */
function fullRange(source: MeasurementSource): { min: number; max: number } | null {
	const channels = source.channels === 2 || source.channels === 4 ? source.channels - 1 : source.channels;
	let min = Infinity, max = -Infinity;
	for (let channel = 0; channel < channels; channel++) {
		const { array, stride, offset } = channelSamples(source, channel);
		if (!array) { continue; }
		for (let index = offset; index < array.length; index += stride) {
			const value = Number(array[index]);
			if (!Number.isFinite(value) || value === source.nodataValue) { continue; }
			if (value < min) { min = value; }
			if (value > max) { max = value; }
		}
	}
	return min < max ? { min, max } : null;
}

/**
 * The range that brings out a picture shown nearly black or white over the
 * range its number type allows. Null when the picture is visible as it is,
 * when all samples are the same, and for modes with a range of their own.
 * An 8-bit color picture is a photo: a dark one was stored dark.
 */
export function suggestRange(source: MeasurementSource, typeMin: number, settings: ImageSettings): RangeSuggestion | null {
	if (!settings.normalization?.gammaMode || settings.normalization.autoNormalize || settings.rgbAs24BitGrayscale
		|| (settings.displayColormap ?? 'none') !== 'none' || settings.debayer?.enabled) { return null; }
	const bytes = !source.isFloat && source.typeMax <= 255;
	const stored = source.channels === 4 ? source.storedChannels ?? 4 : source.channels;
	if (bytes && stored >= 3) { return null; }
	const level = (value: number) => {
		const share = Math.max(0, Math.min(1, (value - typeMin) / (source.typeMax - typeMin)));
		return Math.min(1, NormalizationHelper.applyGammaAndBrightness(share, settings));
	};
	const common = robustRange(source);
	const range = common ?? fullRange(source);
	if (!range) { return null; }
	const black = level(range.max) <= NEARLY_BLACK;
	// A white byte image is a blank page; floats are white where they exceed 1.
	const white = !bytes && (level(range.min) >= NEARLY_WHITE
		|| (source.isFloat && range.max > source.typeMax && level(robustRange(source, 0.05)?.min ?? 0) >= NEARLY_WHITE));
	if (!black && !white) { return null; }
	const full = common ? fullRange(source) : range;
	if (!full) { return null; }
	const all = range.max - range.min >= OUTLIERS_DOMINATE * (full.max - full.min);
	return all ? { ...full, all } : { ...range, all };
}

/**
 * A quick look at the painted picture, so that the samples of an ordinary one
 * are never read. A WebGL canvas may read as transparent, which decides nothing.
 */
export function looksEmpty(picture: Element | null | undefined): boolean {
	const size = 128;
	const context = picture ? new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true }) : null;
	if (!picture || !context) { return false; }
	context.imageSmoothingEnabled = false;
	try { context.drawImage(picture as HTMLCanvasElement, 0, 0, size, size); } catch { return true; }
	const { data } = context.getImageData(0, 0, size, size);
	let visible = 0;
	for (let index = 0; index < data.length; index += 4) {
		const brightest = Math.max(data[index], data[index + 1], data[index + 2]);
		const darkest = Math.min(data[index], data[index + 1], data[index + 2]);
		if (data[index + 3] > 0 && brightest > 40 && darkest < 215) { visible++; }
	}
	return visible < size * size * 0.05;
}

export interface RangeHintModel { text: string; fit: () => void; close: () => void }
type DisplayRangeMessage = Extract<ViewerToHostMessage, { type: 'displayRange' }>;

/** The line over a nearly black or white picture, with one button that fits the range. */
export class RangeHintOverlay {
	private view: ReturnType<typeof mountView<RangeHintModel>> | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	/** Images whose display the user set, or whose hint was used. */
	private readonly answered = new Set<string>();
	private closed = false;
	private shownMode = '';

	constructor(
		private readonly settings: () => ImageSettings,
		/** The image on screen, or null while its own values are not what is shown. */
		private readonly image: () => ActiveImage | null,
		private readonly post: (message: DisplayRangeMessage) => void,
	) {}

	/** The image, its plane or its display settings changed. */
	update(): void {
		if (this.view && this.mode() !== this.shownMode) {
			this.answered.add(this.resource());
			this.hide();
		}
		if (this.timer !== null) { clearTimeout(this.timer); }
		// After the first paint: reading the samples must not delay the picture.
		this.timer = setTimeout(() => { this.timer = null; this.check(); }, 120);
	}

	hide(): void { this.view?.dispose(); this.view = null; }
	dispose(): void { if (this.timer !== null) { clearTimeout(this.timer); } this.hide(); }

	private resource(): string { return this.settings().resourceUri ?? ''; }
	private mode(): string {
		const { normalization, gamma, brightness } = this.settings();
		return JSON.stringify([this.resource(), normalization, gamma, brightness]);
	}

	private check(): void {
		const settings = this.settings();
		const suggestion = this.closed || this.answered.has(this.resource()) || !settings.normalization?.gammaMode ? null : this.suggest(settings);
		this.hide();
		if (!suggestion) { return; }
		const { min, max, all } = suggestion;
		this.shownMode = this.mode();
		this.view = mountView(RangeHint, {
			text: `${all ? 'Values' : 'Most values'} run from ${formatNumber(min)} to ${formatNumber(max)}`,
			fit: () => {
				this.answered.add(this.resource());
				this.hide();
				this.post({ type: 'displayRange', value: all ? null : { min, max }, mode: all ? 'auto' : undefined, final: true });
			},
			close: () => { this.closed = true; this.hide(); },
		});
	}

	private suggest(settings: ImageSettings): RangeSuggestion | null {
		const image = this.image();
		const raster = image?.raster;
		if (!image || !raster?.width || !raster.height) { return null; }
		const isFloat = image.display?.isFloat ?? raster.isFloat;
		return suggestRange({ ...raster, typeMax: image.display?.gammaMax ?? raster.typeMax, isFloat, nodataValue: image.nodataValue, storedChannels: image.storedChannels }, image.typeMin ?? 0, settings);
	}
}
