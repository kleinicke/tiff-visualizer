"use strict";

import type { ActiveImage } from './active-image.js';
import type { ImageSettings } from './settings-manager.js';
import { LABEL_COLORMAP } from './colormap-choices.js';
import { getColormapLut } from './colormaps.js';
import { shouldDebayer } from './debayer.js';
import { NormalizationHelper } from './normalization-helper.js';

/**
 * The intensity color bar: which colour stands for which value.
 *
 * The bar's axis is linear in value and spans the current display range; its
 * colours go through the renderer's own transfer (gamma, exposure, colormap),
 * so a pixel of a given value has the colour the bar shows at that value. The
 * model and layout are free of the DOM; `ColorBarOverlay` places the bar beside
 * the image and `withColorBar` appends it to exported pixels.
 */

export interface ColorBarModel {
	/** RGB triples from the low end of the range to the high end. */
	colors: Uint8ClampedArray;
	ticks: { /** 0 at the low end, 1 at the high end. */ position: number; label: string }[];
}

const COLOR_STEPS = 1024;

/** How many channels are displayed as intensity; more than two means colour. */
function displayedChannels(image: ActiveImage): number {
	return image.display?.channels ?? image.storedChannels ?? image.raster?.channels ?? 0;
}

/** Null when no single value stands behind each displayed colour, or the range is empty. */
export function colorBarModel(image: ActiveImage | null | undefined, settings: ImageSettings): ColorBarModel | null {
	const raster = image?.raster;
	if (!image || !raster || shouldDebayer(settings.debayer, raster.channels)) { return null; }
	const isFloat = image.display?.isFloat ?? raster.sourceNumericType?.startsWith('float') ?? raster.isFloat;
	const rendered = image.display?.channels ?? raster.channels;
	const rgb24 = !!settings.rgbAs24BitGrayscale && rendered >= 3 && !isFloat;
	if (!rgb24 && displayedChannels(image) > 2) { return null; }

	const typeMin = rgb24 ? 0 : image.typeMin ?? 0;
	const typeMax = rgb24 ? 0xffffff : raster.typeMax ?? 1;
	const range = NormalizationHelper.getNormalizationRange(settings, image.stats,
		(settings.normalization?.gammaMode && !rgb24 && image.display?.gammaMax) || typeMax, isFloat, typeMin);
	if (!Number.isFinite(range.min) || !Number.isFinite(range.max) || range.max <= range.min) { return null; }

	// Labels use the units of the pixel readout.
	const toLabel = rgb24 ? (value: number) => value / (settings.scale24BitFactor || 1000)
		: settings.normalizedFloatMode && !isFloat ? (value: number) => (value - typeMin) / (typeMax - typeMin)
		: (value: number) => value;
	// The renderer colours only images it draws from one channel.
	const colormap = rendered === 1 ? settings.displayColormap : undefined;
	// Label colours follow the number itself; they form no scale.
	if (colormap === LABEL_COLORMAP) { return null; }
	return {
		colors: rampColors(settings, colormap, !!image.display?.inverted),
		ticks: colorBarTicks(toLabel(range.min), toLabel(range.max)),
	};
}

/** The renderer's colour for evenly spaced values across the display range. */
function rampColors(settings: ImageSettings, colormap: string | undefined, inverted: boolean): Uint8ClampedArray {
	// As in ImageRenderer: gamma and exposure apply in gamma mode only.
	const transfer = !!settings.normalization?.gammaMode && !NormalizationHelper.isIdentityTransformation(settings);
	const lut = colormap && colormap !== 'none' ? getColormapLut(colormap) : null;
	const colors = new Uint8ClampedArray(COLOR_STEPS * 3);
	for (let i = 0; i < COLOR_STEPS; i++) {
		const position = i / (COLOR_STEPS - 1);
		let value = inverted ? 1 - position : position;
		if (transfer) { value = NormalizationHelper.applyGammaAndBrightness(value, settings); }
		const intensity = Math.round(Math.max(0, Math.min(1, value)) * 255);
		for (let c = 0; c < 3; c++) { colors[i * 3 + c] = lut ? lut[intensity * 3 + c] : intensity; }
	}
	return colors;
}

/** Both ends of the range, and round (1-2-5) values between them. */
export function colorBarTicks(low: number, high: number, target = 5): ColorBarModel['ticks'] {
	const span = high - low;
	const magnitude = 10 ** Math.floor(Math.log10(span / target));
	const step = magnitude * ([1, 2, 5].find(factor => span / (magnitude * factor) <= target) ?? 10);
	const format = tickFormatter(Math.max(Math.abs(low), Math.abs(high)), step);
	const ticks = [{ position: 0, label: format(low, 2) }];
	for (let n = Math.ceil(low / step); n * step < high; n++) {
		const position = (n * step - low) / span;
		// Leave room for the labels at the ends.
		if (position > 0.1 && position < 0.9) { ticks.push({ position, label: format(n * step, 0) }); }
	}
	ticks.push({ position: 1, label: format(high, 2) });
	return ticks;
}

/** Enough digits to tell neighbouring ticks apart; `extra` more for the ends, which are rarely round. */
function tickFormatter(largest: number, step: number): (value: number, extra: number) => string {
	const decimals = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
	const significant = Math.max(1, Math.ceil(Math.log10(largest / step)));
	const exponential = (largest >= 1e6 || largest < 1e-3) && significant <= 6;
	return (value, extra) => {
		if (value === 0) { return '0'; }
		if (exponential) { return value.toExponential(Math.min(20, significant + extra)).replace(/\.?0+e/, 'e').replace('e+', 'e'); }
		const text = value.toFixed(Math.min(20, decimals + extra));
		const trimmed = extra && text.includes('.') ? text.replace(/\.?0+$/, '') : text;
		return Number(trimmed) === 0 ? '0' : trimmed;
	};
}

interface ColorBarStyle { ink: string; background: string }
const SCREEN_STYLE: ColorBarStyle = { ink: '#ffffff', background: 'rgba(0, 0, 0, 0.7)' };
/** Black on white, as figures in papers and slides are usually set. */
const EXPORT_STYLE: ColorBarStyle = { ink: '#000000', background: '#ffffff' };

const fontOf = (size: number) => `${size}px sans-serif`;

/** Width the bar needs, from the label widths at this font size. */
function colorBarWidth(ctx: CanvasRenderingContext2D, model: ColorBarModel, fontSize: number): number {
	ctx.font = fontOf(fontSize);
	const labels = Math.max(...model.ticks.map(tick => ctx.measureText(tick.label).width));
	return Math.ceil(fontSize * 3 + labels);
}

/** Fill a `width` × `height` area (in device pixels) with the bar and its labels. */
function paintColorBar(ctx: CanvasRenderingContext2D, model: ColorBarModel, width: number, height: number, fontSize: number, style: ColorBarStyle): void {
	ctx.clearRect(0, 0, width, height);
	ctx.fillStyle = style.background;
	ctx.fillRect(0, 0, width, height);
	const line = Math.max(1, Math.round(fontSize / 12));
	const left = Math.round(fontSize * 0.7), barWidth = Math.round(fontSize * 1.2);
	const top = Math.round(fontSize * 0.8), barHeight = Math.max(1, Math.round(height) - 2 * top);
	const steps = model.colors.length / 3;
	for (let row = 0; row < barHeight; row++) {
		const at = 3 * Math.round((1 - (barHeight > 1 ? row / (barHeight - 1) : 0)) * (steps - 1));
		ctx.fillStyle = `rgb(${model.colors[at]}, ${model.colors[at + 1]}, ${model.colors[at + 2]})`;
		ctx.fillRect(left, top + row, barWidth, 1);
	}
	ctx.strokeStyle = ctx.fillStyle = style.ink;
	ctx.lineWidth = line;
	ctx.strokeRect(left - line / 2, top - line / 2, barWidth + line, barHeight + line);
	ctx.font = fontOf(fontSize);
	ctx.textBaseline = 'middle';
	// A short bar has no room for every label; the ends always keep theirs.
	const spacing = Math.min(...model.ticks.slice(1).map((tick, index) => tick.position - model.ticks[index].position)) * barHeight;
	const endsOnly = spacing < fontSize * 1.2;
	model.ticks.forEach((tick, index) => {
		const end = index === 0 || index === model.ticks.length - 1;
		if (!end && endsOnly) { return; }
		const y = top + (1 - tick.position) * (barHeight - 1);
		ctx.fillRect(left + barWidth, Math.round(y - line / 2), Math.round(fontSize * 0.35), line);
		ctx.fillText(tick.label, left + barWidth + Math.round(fontSize * 0.6), y);
	});
}

/**
 * A copy of `image` with the bar on a white strip to its right. The image's
 * own pixels are copied unchanged. An image too short for readable labels is
 * centred on a taller white page.
 */
export function withColorBar(image: ImageData, model: ColorBarModel): ImageData {
	const fontSize = Math.max(11, Math.round(Math.min(image.height / 25, (image.width + image.height) / 50)));
	const height = Math.max(image.height, 96);
	const strip = document.createElement('canvas');
	let ctx = strip.getContext('2d', { willReadFrequently: true });
	if (!ctx) { throw new Error('Could not draw the color bar'); }
	strip.width = colorBarWidth(ctx, model, fontSize);
	strip.height = height;
	ctx = strip.getContext('2d', { willReadFrequently: true })!;
	paintColorBar(ctx, model, strip.width, height, fontSize, EXPORT_STYLE);
	const bar = ctx.getImageData(0, 0, strip.width, height);

	const width = image.width + strip.width;
	const out = new ImageData(width, height);
	const offsetY = Math.floor((height - image.height) / 2);
	if (height > image.height) { out.data.fill(255); }
	for (let y = 0; y < image.height; y++) {
		out.data.set(image.data.subarray(y * image.width * 4, (y + 1) * image.width * 4), (y + offsetY) * width * 4);
	}
	for (let y = 0; y < height; y++) {
		out.data.set(bar.data.subarray(y * bar.width * 4, (y + 1) * bar.width * 4), (y * width + image.width) * 4);
	}
	return out;
}

/** Top-left corner as fractions of the viewer. */
export interface ColorBarPosition { x: number; y: number }

interface Area { left: number; top: number; right: number; bottom: number }

/** Beside the image when there is room, otherwise over its right edge; always inside the viewer. */
export function placeColorBar(image: Area, viewer: Area, width: number, position: ColorBarPosition | null): { x: number; y: number; height: number } {
	const gap = SCREEN_GAP;
	const top = Math.max(image.top, viewer.top + gap), bottom = Math.min(image.bottom, viewer.bottom - gap);
	const available = Math.max(0, viewer.bottom - viewer.top - 2 * gap);
	const height = Math.round(Math.min(available, Math.max(120, Math.min(400, bottom - top))));
	const wantedX = position ? position.x * viewer.right : image.right + gap;
	const wantedY = position ? position.y * viewer.bottom : (top + bottom - height) / 2;
	const inset = position ? 0 : gap;
	return {
		x: Math.round(Math.max(viewer.left, Math.min(viewer.right - width - inset, wantedX))),
		y: Math.round(Math.max(viewer.top + inset, Math.min(viewer.bottom - height - inset, wantedY))),
		height,
	};
}

const SCREEN_FONT_SIZE = 11;
/** Space between the bar and the image, and between the bar and the viewer's edge. */
const SCREEN_GAP = 10;
/** Room is reserved in steps, so a label gaining a digit rarely resizes the image. */
const ROOM_STEP = 16;

export interface ColorBarHost {
	getImageElement: () => HTMLElement | null;
	/** Viewer pixels taken by the host's own fixed chrome. */
	getInsets: () => { top: number; bottom: number };
	/** A drag ended or the position was reset: persist it. */
	onPositionChanged: () => void;
	/** Viewer pixels a fitted image should leave free on its right; 0 when the bar is hidden or was moved by hand. */
	onRoomChanged: (room: number) => void;
}

/** The bar on screen. Drag it to move it; double-click returns it beside the image. */
export class ColorBarOverlay {
	private readonly root = document.createElement('div');
	private readonly canvas = document.createElement('canvas');
	private model: ColorBarModel | null = null;
	private position: ColorBarPosition | null = null;
	private drag: { x: number; y: number } | null = null;
	private handle = 0;
	private room = 0;
	/** What the canvas holds, so scrolling only moves it. */
	private painted: { model: ColorBarModel; height: number; dpr: number } | null = null;

	constructor(private readonly host: ColorBarHost) {
		this.root.className = 'color-bar-overlay';
		this.root.title = 'Drag to move the color bar; double-click to put it back beside the image';
		this.root.hidden = true;
		this.root.append(this.canvas);
		document.body.append(this.root);
		window.addEventListener('scroll', () => this.scheduleRedraw(), { capture: true, passive: true });
		window.addEventListener('resize', () => this.scheduleRedraw());
		// The image below zooms on click and pans on drag.
		for (const type of ['mousedown', 'click', 'dblclick']) { this.root.addEventListener(type, event => event.stopPropagation()); }
		this.root.addEventListener('dblclick', () => this.commit(null));
		this.root.addEventListener('pointerdown', event => {
			if (event.button !== 0) { return; }
			const bounds = this.root.getBoundingClientRect();
			this.drag = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
			this.root.setPointerCapture(event.pointerId);
		});
		this.root.addEventListener('pointermove', event => {
			if (!this.drag) { return; }
			const viewer = this.viewer();
			this.position = {
				x: Math.max(0, Math.min(1, (event.clientX - this.drag.x) / viewer.right)),
				y: Math.max(0, Math.min(1, (event.clientY - this.drag.y) / viewer.bottom)),
			};
			this.scheduleRedraw();
		});
		this.root.addEventListener('lostpointercapture', () => {
			this.drag = null;
			this.updateRoom();
			this.host.onPositionChanged();
		});
	}

	/** Null hides the bar. */
	setModel(model: ColorBarModel | null): void {
		if (!model && !this.model) { return; }
		this.model = model;
		this.updateRoom();
		this.scheduleRedraw();
	}

	getPosition(): ColorBarPosition | null { return this.position; }

	setPosition(position: ColorBarPosition | null): void {
		this.position = position && Number.isFinite(position.x) && Number.isFinite(position.y) ? { x: position.x, y: position.y } : null;
		this.updateRoom();
		this.scheduleRedraw();
	}

	scheduleRedraw(): void {
		if (this.handle || (!this.model && this.root.hidden)) { return; }
		this.handle = requestAnimationFrame(() => { this.handle = 0; this.redraw(); });
	}

	/** Only grows while the bar stays, so changing the display range does not make the image shake. */
	private updateRoom(): void {
		const ctx = this.model && !this.position ? this.canvas.getContext('2d') : null;
		const needed = ctx && this.model ? colorBarWidth(ctx, this.model, SCREEN_FONT_SIZE) + 2 * SCREEN_GAP : 0;
		const room = needed && Math.max(this.room, Math.ceil(needed / ROOM_STEP) * ROOM_STEP);
		if (room === this.room) { return; }
		this.room = room;
		this.host.onRoomChanged(room);
	}

	private commit(position: ColorBarPosition | null): void {
		this.setPosition(position);
		this.host.onPositionChanged();
	}

	private viewer(): Area {
		const insets = this.host.getInsets();
		return { left: 0, top: insets.top, right: Math.max(1, document.documentElement.clientWidth), bottom: Math.max(1, window.innerHeight - insets.bottom) };
	}

	private redraw(): void {
		const image = this.host.getImageElement()?.getBoundingClientRect();
		const ctx = this.canvas.getContext('2d');
		this.root.hidden = !this.model || !image?.width || !image.height || !ctx;
		if (this.root.hidden || !this.model || !image || !ctx) { return; }
		const dpr = window.devicePixelRatio || 1;
		const fontSize = SCREEN_FONT_SIZE * dpr;
		const width = colorBarWidth(ctx, this.model, fontSize);
		const { x, y, height } = placeColorBar(image, this.viewer(), width / dpr, this.position);
		this.root.style.left = `${x}px`;
		this.root.style.top = `${y}px`;
		if (this.painted?.model === this.model && this.painted.height === height && this.painted.dpr === dpr) { return; }
		this.canvas.width = width;
		this.canvas.height = Math.round(height * dpr);
		this.canvas.style.width = `${width / dpr}px`;
		this.canvas.style.height = `${height}px`;
		paintColorBar(ctx, this.model, width, this.canvas.height, fontSize, SCREEN_STYLE);
		this.painted = { model: this.model, height, dpr };
	}
}
