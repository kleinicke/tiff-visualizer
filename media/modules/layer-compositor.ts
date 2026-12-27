/**
 * Layer compositor for the GIMP-style layer stack.
 *
 * The compositor is intentionally framework-free and DOM-free so it can be
 * imported both by the webview and by Node-based unit tests. It works entirely
 * in float space: layers are combined into a single Float32Array which is then
 * handed to `ImageRenderer.render()` for visualization. Keeping everything in
 * one float buffer is what lets the pixel inspector, histogram, gamma and PNG
 * export keep working on the composite for free.
 *
 * Design decisions (see issue #2 discussion):
 *  - Arithmetic blend modes (add/subtract/difference/multiply/divide/min/max/
 *    average) operate on RAW float values, so `error = image - gt` is exact.
 *  - `normal` blends with per-layer opacity (display-style transparency).
 *  - Layers may have different sizes; they are positioned by a per-layer
 *    (offsetX, offsetY). The canvas size is provided by the caller (defaults to
 *    the background layer). Negative offsets / overhang are allowed.
 *  - A per-pixel coverage flag distinguishes "no layer overlaps here" (stays
 *    no-data) from "a layer has an actual NaN value here". A non-finite channel
 *    propagates whenever it has non-zero compositing weight. Only zero alpha,
 *    opacity, clipping, or mask coverage shields the composite from it.
 */

export type AdjustmentChannel = { shadowInput?: number; highlightInput?: number; shadowOutput?: number; highlightOutput?: number; midtoneInput?: number } | { input: number; output: number }[];
export type MixerChannel = { red?: number; green?: number; blue?: number; constant?: number };
export type BalanceRange = { cyanRed?: number; magentaGreen?: number; yellowBlue?: number };
export type GradientStop = { position: number; color: { r: number; g: number; b: number } };
export type LayerAdjustment =
	| { type: 'levels'; rgb?: AdjustmentChannel; red?: AdjustmentChannel; green?: AdjustmentChannel; blue?: AdjustmentChannel }
	| { type: 'curves'; rgb?: AdjustmentChannel; red?: AdjustmentChannel; green?: AdjustmentChannel; blue?: AdjustmentChannel }
	| { type: 'hue/saturation'; master?: Record<string, number>; reds?: Record<string, number>; yellows?: Record<string, number>; greens?: Record<string, number>; cyans?: Record<string, number>; blues?: Record<string, number>; magentas?: Record<string, number>; colorize?: { hue: number; saturation: number; lightness: number }; colorizeEnabled?: boolean }
	| { type: 'brightness/contrast'; brightness?: number; contrast?: number; useLegacy?: boolean }
	| { type: 'exposure'; exposure?: number; offset?: number; gamma?: number }
	| { type: 'invert' }
	| { type: 'channel mixer'; monochrome?: boolean; red?: MixerChannel; green?: MixerChannel; blue?: MixerChannel; gray?: MixerChannel }
	| { type: 'color balance'; shadows?: BalanceRange; midtones?: BalanceRange; highlights?: BalanceRange; preserveLuminosity?: boolean }
	| { type: 'black & white'; reds?: number; yellows?: number; greens?: number; cyans?: number; blues?: number; magentas?: number }
	| { type: 'threshold'; level?: number }
	| { type: 'posterize'; levels?: number }
	| { type: 'gradient map'; stops?: GradientStop[]; reverse?: boolean };

export interface Layer {
	id?: string;
	name?: string;
	uri?: string;
	/** First-class compositor node type. Raster is the backwards-compatible default. */
	kind?: 'raster' | 'group' | 'adjustment';
	adjustment?: LayerAdjustment;
	/** Parent group id. Group children remain in the manager's ordered flat list. */
	parentId?: string;
	/** Source-document hierarchy metadata used by the Layers panel. */
	groupPath?: string[];
	groupIds?: string[];
	sourceNodeId?: string;
	sourceSupport?: 'native' | 'cached-raster' | 'approximate' | 'inspect-only' | 'unsupported';
	sourceBlendMode?: string;
	/** Raw pixel data (interleaved by channel). */
	data?: ArrayLike<number>;
	width: number;
	height: number;
	/** 1, 2, 3 or 4. Two-channel data is gray+alpha; RGBA is four-channel. */
	channels: number;
	/** Original numeric representation when it matters for lossless document round-trips. */
	sourceNumericType?: 'uint8' | 'int8' | 'uint16' | 'int16' | 'uint32' | 'int32' | 'float16' | 'float32' | 'float64';
	/** Whether the source was floating point. */
	isFloat?: boolean;
	/** 255 / 65535 / 1.0 — used for visualization. */
	typeMax?: number;
	/** Canvas x of the layer's left edge (may be negative). */
	offsetX?: number;
	/** Canvas y of the layer's top edge (may be negative). */
	offsetY?: number;
	/** 0..1, default 1. */
	opacity?: number;
	/** One of BLEND_MODES, default 'normal'. */
	blendMode?: string;
	/** Default true. */
	visible?: boolean;
	/** Restrict this node to the alpha of the nearest unclipped sibling below it. */
	clipped?: boolean;
	/** Non-destructive grayscale/alpha mask attached to this node. */
	rasterMask?: {
		data: ArrayLike<number>;
		width: number;
		height: number;
		channels?: number;
		typeMax?: number;
		offsetX?: number;
		offsetY?: number;
		invert?: boolean;
	};
	/** Only for blendMode 'mask'. */
	maskCondition?: { op: string; threshold?: number };
	/** UI state used to restore clipping after temporarily using Brightness Mask mode. */
	maskPreviousClipped?: boolean;
}

export interface CompositeResult {
	data: Float32Array;
	width: number;
	height: number;
	/** 1, 3 or 4. */
	channels: number;
	isFloat: boolean;
	typeMax: number;
	stats: { min: number; max: number };
	/** Number of pixels that had at least one layer. */
	coveredCount: number;
}

/**
 * Blend mode metadata. `arithmetic: true` means the mode combines raw float
 * values; `arithmetic: false` is display-style alpha blending. Both preserve
 * non-finite contributing values.
 */
export const BLEND_MODES: { id: string; label: string; arithmetic: boolean; mask?: boolean }[] = [
	{ id: 'normal', label: 'Normal', arithmetic: false },
	{ id: 'multiply', label: 'Multiply', arithmetic: false },
	{ id: 'screen', label: 'Screen', arithmetic: false },
	{ id: 'overlay', label: 'Overlay', arithmetic: false },
	{ id: 'darken', label: 'Darken', arithmetic: false },
	{ id: 'lighten', label: 'Lighten', arithmetic: false },
	{ id: 'difference', label: 'Difference', arithmetic: false },
	{ id: 'exclusion', label: 'Exclusion', arithmetic: false },
	{ id: 'add', label: 'Add', arithmetic: true },
	{ id: 'subtract', label: 'Subtract', arithmetic: true },
	{ id: 'raw-difference', label: 'Difference (raw)', arithmetic: true },
	{ id: 'raw-multiply', label: 'Multiply (raw)', arithmetic: true },
	{ id: 'divide', label: 'Divide', arithmetic: true },
	{ id: 'min', label: 'Darken (min)', arithmetic: true },
	{ id: 'max', label: 'Lighten (max)', arithmetic: true },
	{ id: 'average', label: 'Average', arithmetic: true },
	{ id: 'mask', label: 'Brightness Mask', arithmetic: false, mask: true },
];

const BLEND_MODE_IDS = new Set(BLEND_MODES.map(m => m.id));
const ARITHMETIC_MODES = new Set(BLEND_MODES.filter(m => m.arithmetic).map(m => m.id));
const DOCUMENT_MODES = new Set(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference', 'exclusion']);

/** Whether every compositor draws this document mode as it is meant. */
export function isDocumentBlendMode(mode: string): boolean { return DOCUMENT_MODES.has(mode); }

/**
 * The mode an imported layer is drawn with: document modes only, since a PSD
 * "subtract" or "divide" is Photoshop's blend and not the viewer's raw
 * arithmetic mode of the same id. The original stays in `sourceBlendMode`.
 */
export function importedBlendMode(mode: string | undefined): string {
	return mode && DOCUMENT_MODES.has(mode) ? mode : 'normal';
}

/** Mask condition operators shown in the UI. */
export const MASK_CONDITIONS = [
	{ id: 'gt', label: 'brighter than', needsThreshold: true },
	{ id: 'ge', label: 'at least', needsThreshold: true },
	{ id: 'lt', label: 'darker than', needsThreshold: true },
	{ id: 'le', label: 'at most', needsThreshold: true },
	{ id: 'eq', label: 'equal to', needsThreshold: true },
	{ id: 'isfinite', label: 'is finite', needsThreshold: false },
	{ id: 'isnan', label: 'is NaN/Inf', needsThreshold: false },
];

export function isArithmeticMode(mode: string): boolean {
	return ARITHMETIC_MODES.has(mode);
}

/**
 * Evaluate a mask condition: returns true where the content below should be
 * KEPT (visible), false where it should be hidden.
 * @param v Mask layer value at the pixel.
 */
export function evalMaskCondition(v: number, cond: { op: string; threshold?: number } | undefined): boolean {
	if (!cond) { return true; }
	const t = cond.threshold ?? 0;
	switch (cond.op) {
		case 'gt': return v > t;
		case 'ge': return v >= t;
		case 'lt': return v < t;
		case 'le': return v <= t;
		case 'eq': return v === t;
		case 'isfinite': return Number.isFinite(v);
		case 'isnan': return !Number.isFinite(v);
		default: return true;
	}
}

/**
 * Combine two raw channel values according to a blend mode.
 * Callers handle coverage and opacity; this is the pure value combination.
 * @param below  Accumulated value beneath this layer.
 * @param src    This layer's value.
 */
export function blendValue(below: number, src: number, mode: string): number {
	switch (mode) {
		case 'add': return below + src;
		case 'subtract': return below - src;
		case 'difference':
		case 'raw-difference': return Math.abs(below - src);
		case 'raw-multiply': return below * src;
		case 'divide': return src === 0 ? NaN : below / src;
		case 'min': return Math.min(below, src);
		case 'max': return Math.max(below, src);
		case 'average': return (below + src) * 0.5;
		case 'normal':
		default:
			return src;
	}
}

/** Photoshop/OpenRaster-style blend math in the node's native value range. */
export function blendDocumentValue(below: number, src: number, mode: string, typeMax = 1): number {
	const max = Number.isFinite(typeMax) && typeMax > 0 ? typeMax : 1;
	switch (mode) {
		case 'multiply': return below * src / max;
		case 'screen': return max - ((max - below) * (max - src) / max);
		case 'overlay': return below <= max * 0.5
			? 2 * below * src / max
			: max - 2 * (max - below) * (max - src) / max;
		case 'darken': return Math.min(below, src);
		case 'lighten': return Math.max(below, src);
		case 'difference': return Math.abs(below - src);
		case 'exclusion': return below + src - 2 * below * src / max;
		case 'normal':
		default: return src;
	}
}

/**
 * Interpolate two channels without allowing an invalid contributing value to
 * disappear. Exact endpoints are handled first so zero-weight values genuinely
 * do not contribute (for example, an opaque source shields invalid data below).
 */
function strictLerp(below: number, src: number, sourceWeight: number): number {
	if (sourceWeight <= 0) { return below; }
	if (sourceWeight >= 1) { return src; }
	return Number.isFinite(below) && Number.isFinite(src)
		? below + (src - below) * sourceWeight
		: NaN;
}

function compositeNormalChannel(below: number, src: number, sourceAlpha: number, destinationAlpha: number, outputAlpha: number): number {
	if (destinationAlpha <= 0 || sourceAlpha >= 1) { return src; }
	if (!Number.isFinite(below) || !Number.isFinite(src)) { return NaN; }
	return (src * sourceAlpha + below * destinationAlpha * (1 - sourceAlpha)) / outputAlpha;
}

function compositeDocumentChannel(below: number, src: number, mode: string, sourceAlpha: number, destinationAlpha: number, outputAlpha: number, typeMax: number): number {
	if (destinationAlpha <= 0) { return src; }
	if (mode === 'normal') { return compositeNormalChannel(below, src, sourceAlpha, destinationAlpha, outputAlpha); }
	if (!Number.isFinite(below) || !Number.isFinite(src)) { return NaN; }
	const blended = blendDocumentValue(below, src, mode, typeMax);
	return ((1 - sourceAlpha) * destinationAlpha * below
		+ (1 - destinationAlpha) * sourceAlpha * src
		+ destinationAlpha * sourceAlpha * blended) / outputAlpha;
}

/** Store an invalid, visibly covered pixel. Returns one when coverage is new. */
function coverInvalidPixel(data: Float32Array, covered: Float32Array, pixel: number, dataIndex: number, channels: number): number {
	const wasCovered = covered[pixel] > 0;
	const colorChannels = channels === 4 ? 3 : channels;
	for (let channel = 0; channel < colorChannels; channel++) { data[dataIndex + channel] = NaN; }
	covered[pixel] = 1;
	if (channels === 4) { data[dataIndex + 3] = 1; }
	return wasCovered ? 0 : 1;
}

/**
 * Determine the composite channel count: 3 if any visible layer is colour,
 * otherwise 1.
 */
function compositeChannels(visibleLayers: Layer[]): number {
	if (visibleLayers.some(layer => ARITHMETIC_MODES.has(layer.blendMode ?? 'normal'))) {
		return visibleLayers.some(layer => layer.channels >= 3) ? 3 : 1;
	}
	if (visibleLayers.some(layer => layer.channels === 2 || layer.channels === 4)) { return 4; }
	return visibleLayers.some(layer => layer.channels >= 3) ? 3 : 1;
}

/**
 * Read a layer's channel values at local pixel (lx, ly) into `out`, broadcasting
 * grayscale to colour and truncating colour-with-alpha to the composite channels.
 * @param out  Scratch array of length outChannels.
 */
function sampleLayer(layer: Layer, lx: number, ly: number, outChannels: number, out: Float32Array, valueScale = 1): void {
	const base = (ly * layer.width + lx) * layer.channels;
	const layerData = layer.data!;
	if (layer.channels === 1) {
		const v = layerData[base] * valueScale;
		for (let c = 0; c < outChannels; c++) out[c] = c === 3 ? layer.typeMax || 1 : v;
	} else if (layer.channels === 2) {
		const gray = layerData[base] * valueScale;
		for (let c = 0; c < outChannels; c++) out[c] = c === 3 ? layerData[base + 1] : gray;
	} else {
		for (let c = 0; c < outChannels; c++) {
			// If the layer has fewer channels than the composite, replicate the last.
			const value = layerData[base + Math.min(c, layer.channels - 1)];
			out[c] = c === 3 ? value : value * valueScale;
		}
	}
}

/**
 * Fast path for the overwhelmingly common interactive case: display-style
 * normal blending. Avoids per-pixel scratch arrays and per-channel dispatch.
 */
function compositeNormalLayerFast(layer: Layer, data: Float32Array, covered: Float32Array, outChannels: number, canvasWidth: number, xStart: number, yStart: number, xEnd: number, yEnd: number, offsetX: number, offsetY: number, opacity: number, coveredCount: number, outputTypeMax: number): number {
	const srcData = layer.data!;
	const layerChannels = layer.channels;
	const opaque = opacity >= 1;
	const valueScale = outputTypeMax / (layer.typeMax || outputTypeMax);

	if (outChannels === 4 && layerChannels <= 2) {
		for (let y = yStart; y < yEnd; y++) {
			let pixel = y * canvasWidth + xStart;
			let di = pixel * 4;
			let si = ((y - offsetY) * layer.width + (xStart - offsetX)) * layerChannels;
			for (let x = xStart; x < xEnd; x++, pixel++, di += 4, si += layerChannels) {
				const sourceAlpha = layerChannels === 2 ? Number(srcData[si + 1]) / (layer.typeMax || outputTypeMax) : 1;
				if (!Number.isFinite(sourceAlpha)) {
					coveredCount += coverInvalidPixel(data, covered, pixel, di, 4);
					continue;
				}
				const sa = Math.max(0, Math.min(1, sourceAlpha * opacity));
				if (sa <= 0) { continue; }
				const gray = Number(srcData[si]) * valueScale;
				const da = covered[pixel], oa = sa + da * (1 - sa);
				if (da <= 0) {
					data[di] = data[di + 1] = data[di + 2] = gray;
					coveredCount++;
				} else {
					data[di] = compositeNormalChannel(data[di], gray, sa, da, oa);
					data[di + 1] = compositeNormalChannel(data[di + 1], gray, sa, da, oa);
					data[di + 2] = compositeNormalChannel(data[di + 2], gray, sa, da, oa);
				}
				covered[pixel] = oa;
				data[di + 3] = oa;
			}
		}
		return coveredCount;
	}

	if (outChannels === 4 && layerChannels >= 3) {
		for (let y = yStart; y < yEnd; y++) {
			let pixel = y * canvasWidth + xStart;
			let di = pixel * 4;
			let si = ((y - offsetY) * layer.width + (xStart - offsetX)) * layerChannels;
			for (let x = xStart; x < xEnd; x++, pixel++, di += 4, si += layerChannels) {
				const sourceAlpha = layerChannels === 4 ? Number(srcData[si + 3]) / (layer.typeMax || 255) : 1;
				if (!Number.isFinite(sourceAlpha)) {
					coveredCount += coverInvalidPixel(data, covered, pixel, di, 4);
					continue;
				}
				const sa = Math.max(0, Math.min(1, sourceAlpha * opacity));
				if (sa <= 0) { continue; }
				const da = covered[pixel];
				const oa = sa + da * (1 - sa);
				const s0 = srcData[si] * valueScale, s1 = srcData[si + 1] * valueScale, s2 = srcData[si + 2] * valueScale;
				if (da <= 0) {
					data[di] = s0; data[di + 1] = s1; data[di + 2] = s2;
					coveredCount++;
				} else {
					data[di] = compositeNormalChannel(data[di], s0, sa, da, oa);
					data[di + 1] = compositeNormalChannel(data[di + 1], s1, sa, da, oa);
					data[di + 2] = compositeNormalChannel(data[di + 2], s2, sa, da, oa);
				}
				covered[pixel] = oa;
				data[di + 3] = oa; // normalized until the final typeMax is known
			}
		}
		return coveredCount;
	}

	if (outChannels === 1 && layerChannels === 1) {
		for (let y = yStart; y < yEnd; y++) {
			let pixel = y * canvasWidth + xStart;
			let si = (y - offsetY) * layer.width + (xStart - offsetX);
			for (let x = xStart; x < xEnd; x++, pixel++, si++) {
				const s = srcData[si] * valueScale;
				if (!covered[pixel]) {
					data[pixel] = s;
					covered[pixel] = 1;
					coveredCount++;
				} else {
					data[pixel] = strictLerp(data[pixel], s, opacity);
				}
			}
		}
		return coveredCount;
	}

	if (outChannels === 3 && layerChannels === 1) {
		for (let y = yStart; y < yEnd; y++) {
			let pixel = y * canvasWidth + xStart;
			let di = pixel * 3;
			let si = (y - offsetY) * layer.width + (xStart - offsetX);
			for (let x = xStart; x < xEnd; x++, pixel++, di += 3, si++) {
				const s = srcData[si] * valueScale;
				if (!covered[pixel]) {
					data[di] = s;
					data[di + 1] = s;
					data[di + 2] = s;
					covered[pixel] = 1;
					coveredCount++;
				} else {
					if (opaque) {
						data[di] = s;
						data[di + 1] = s;
						data[di + 2] = s;
					} else {
						data[di] = strictLerp(data[di], s, opacity);
						data[di + 1] = strictLerp(data[di + 1], s, opacity);
						data[di + 2] = strictLerp(data[di + 2], s, opacity);
					}
				}
			}
		}
		return coveredCount;
	}

	if (outChannels === 3 && layerChannels === 4) {
		for (let y = yStart; y < yEnd; y++) {
			let pixel = y * canvasWidth + xStart;
			let di = pixel * 3;
			let si = ((y - offsetY) * layer.width + (xStart - offsetX)) * 4;
			for (let x = xStart; x < xEnd; x++, pixel++, di += 3, si += 4) {
				const rawAlpha = Number(srcData[si + 3]) / (layer.typeMax || 255);
				if (!Number.isFinite(rawAlpha)) {
					coveredCount += coverInvalidPixel(data, covered, pixel, di, 3);
					continue;
				}
				const alpha = Math.max(0, Math.min(1, rawAlpha * opacity));
				if (alpha <= 0) { continue; }
				const s0 = srcData[si] * valueScale, s1 = srcData[si + 1] * valueScale, s2 = srcData[si + 2] * valueScale;
				if (!covered[pixel]) {
					data[di] = s0; data[di + 1] = s1; data[di + 2] = s2;
					covered[pixel] = 1; coveredCount++;
				} else {
					data[di] = strictLerp(data[di], s0, alpha);
					data[di + 1] = strictLerp(data[di + 1], s1, alpha);
					data[di + 2] = strictLerp(data[di + 2], s2, alpha);
				}
			}
		}
		return coveredCount;
	}

	if (outChannels === 3 && layerChannels >= 3) {
		for (let y = yStart; y < yEnd; y++) {
			let pixel = y * canvasWidth + xStart;
			let di = pixel * 3;
			let si = ((y - offsetY) * layer.width + (xStart - offsetX)) * layerChannels;
			for (let x = xStart; x < xEnd; x++, pixel++, di += 3, si += layerChannels) {
				const s0 = srcData[si] * valueScale;
				const s1 = srcData[si + 1] * valueScale;
				const s2 = srcData[si + 2] * valueScale;
				if (!covered[pixel]) {
					data[di] = s0;
					data[di + 1] = s1;
					data[di + 2] = s2;
					covered[pixel] = 1;
					coveredCount++;
				} else if (opaque) {
					data[di] = s0;
					data[di + 1] = s1;
					data[di + 2] = s2;
				} else {
					data[di] = strictLerp(data[di], s0, opacity);
					data[di + 1] = strictLerp(data[di + 1], s1, opacity);
					data[di + 2] = strictLerp(data[di + 2], s2, opacity);
				}
			}
		}
	}

	return coveredCount;
}

/** Fast path for full-document RGBA creative layers using common blend modes. */
function compositeDocumentLayerFast(layer: Layer, data: Float32Array, covered: Float32Array, mode: string, opacity: number, coveredCount: number, outputTypeMax: number): number {
	const source = layer.data!, maximum = layer.typeMax || outputTypeMax, valueScale = outputTypeMax / maximum;
	for (let pixel = 0, offset = 0; pixel < covered.length; pixel++, offset += 4) {
		const sourceAlpha = Math.max(0, Math.min(1, Number(source[offset + 3]) / maximum * opacity));
		if (!Number.isFinite(sourceAlpha)) {
			coveredCount += coverInvalidPixel(data, covered, pixel, offset, 4);
			continue;
		}
		if (sourceAlpha <= 0) { continue; }
		const destinationAlpha = covered[pixel];
		const outputAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);
		if (destinationAlpha <= 0) {
			data[offset] = source[offset] * valueScale; data[offset + 1] = source[offset + 1] * valueScale; data[offset + 2] = source[offset + 2] * valueScale;
			coveredCount++;
		} else {
			for (let channel = 0; channel < 3; channel++) {
				const foreground = Number(source[offset + channel]) * valueScale, background = data[offset + channel];
				data[offset + channel] = compositeDocumentChannel(
					background, foreground, mode, sourceAlpha, destinationAlpha, outputAlpha, outputTypeMax);
			}
		}
		covered[pixel] = outputAlpha;
		data[offset + 3] = outputAlpha;
	}
	return coveredCount;
}

function rasterMaskFactor(layer: Layer, canvasX: number, canvasY: number): number {
	const mask = layer.rasterMask;
	if (!mask) { return 1; }
	const mx = canvasX - Math.round(mask.offsetX ?? layer.offsetX ?? 0);
	const my = canvasY - Math.round(mask.offsetY ?? layer.offsetY ?? 0);
	if (mx < 0 || my < 0 || mx >= mask.width || my >= mask.height) { return mask.invert ? 1 : 0; }
	const channels = Math.max(1, mask.channels ?? 1);
	const value = Number(mask.data[(my * mask.width + mx) * channels]);
	let factor = Number.isFinite(value) ? value / (mask.typeMax || 255) : 0;
	factor = Math.max(0, Math.min(1, factor));
	return mask.invert ? 1 - factor : factor;
}

function sourceAlphaAt(layer: Layer, canvasX: number, canvasY: number): number {
	const lx = canvasX - Math.round(layer.offsetX ?? 0);
	const ly = canvasY - Math.round(layer.offsetY ?? 0);
	if (lx < 0 || ly < 0 || lx >= layer.width || ly >= layer.height || !layer.data) { return 0; }
	const base = (ly * layer.width + lx) * layer.channels;
	const coverage = rasterMaskFactor(layer, canvasX, canvasY) * Math.max(0, Math.min(1, layer.opacity ?? 1));
	if (coverage <= 0) { return 0; }
	const alpha = layer.channels === 2 || layer.channels === 4
		? Number(layer.data[base + layer.channels - 1]) / (layer.typeMax || 255)
		: 1;
	if (!Number.isFinite(alpha)) { return NaN; }
	return Math.max(0, Math.min(1, alpha * coverage));
}

function layerAlphaSurface(layer: Layer, canvasWidth: number, canvasHeight: number): Float32Array {
	const alpha = new Float32Array(canvasWidth * canvasHeight);
	const xStart = Math.max(0, Math.round(layer.offsetX ?? 0));
	const yStart = Math.max(0, Math.round(layer.offsetY ?? 0));
	const xEnd = Math.min(canvasWidth, Math.round(layer.offsetX ?? 0) + layer.width);
	const yEnd = Math.min(canvasHeight, Math.round(layer.offsetY ?? 0) + layer.height);
	for (let y = yStart; y < yEnd; y++) for (let x = xStart; x < xEnd; x++) {
		alpha[y * canvasWidth + x] = sourceAlphaAt(layer, x, y);
	}
	return alpha;
}

type GroupSurfaceCacheEntry = { snapshots: LayerSnapshot[]; width: number; height: number; surface: CompositeResult };
const groupSurfaceCache = new WeakMap<Layer, GroupSurfaceCacheEntry>();
const compositorCacheStats = { groupHits: 0, groupMisses: 0, clippingHits: 0, clippingMisses: 0 };

export function getLayerCompositorCacheStats(): Readonly<typeof compositorCacheStats> {
	return { ...compositorCacheStats };
}

export function resetLayerCompositorCacheStats(): void {
	compositorCacheStats.groupHits = 0;
	compositorCacheStats.groupMisses = 0;
	compositorCacheStats.clippingHits = 0;
	compositorCacheStats.clippingMisses = 0;
}

/** Render group children to an isolated surface and replace each group with it. */
function materializeGroupSurfaces(layers: Layer[], canvasWidth: number, canvasHeight: number, parentId?: string, ancestors = new Set<string>()): Layer[] {
	const siblings = layers.filter(layer => (layer.parentId || undefined) === parentId);
	const output: Layer[] = [];
	for (let index = 0; index < siblings.length; index++) {
		const node = siblings[index];
		if (node.kind !== 'group') {
			if (node.data || (node.kind === 'adjustment' && node.adjustment)) { output.push(node); }
			continue;
		}
		const id = node.id || '';
		if (!id || ancestors.has(id)) { continue; }
		const nextAncestors = new Set(ancestors); nextAncestors.add(id);
		const children = materializeGroupSurfaces(layers, canvasWidth, canvasHeight, id, nextAncestors);
		const snapshots = children.map(child => takeLayerSnapshot(child));
		const cached = groupSurfaceCache.get(node);
		let surface: CompositeResult;
		if (cached && cached.width === canvasWidth && cached.height === canvasHeight && snapshotsMatch(cached.snapshots, snapshots)) {
			compositorCacheStats.groupHits++;
			surface = cached.surface;
		} else {
			compositorCacheStats.groupMisses++;
			surface = compositeFlat(children, canvasWidth, canvasHeight);
			groupSurfaceCache.set(node, { snapshots, width: canvasWidth, height: canvasHeight, surface });
		}
		// A group with no visible pixel layer (empty, or every child hidden)
		// contributes nothing, and neither do the layers clipped to it. Its
		// surface has no colour channels to offer either: an empty composite is
		// a one-channel no-data image, which would turn an RGBA parent stack
		// into NaN. Drop the clipped followers with it, so none can attach to an
		// unrelated sibling below. (This depends only on the layer tree, never
		// on coverage, so row bands and regions decide it like the full canvas.)
		if (!children.some(child => child.visible !== false && (child.opacity ?? 1) > 0 && child.data)) {
			while (siblings[index + 1]?.clipped) { index++; }
			continue;
		}
		output.push({
			...node,
			kind: 'raster',
			parentId: undefined,
			data: surface.data,
			width: canvasWidth,
			height: canvasHeight,
			channels: surface.channels,
			isFloat: surface.isFloat,
			typeMax: surface.typeMax,
			offsetX: node.offsetX ?? 0,
			offsetY: node.offsetY ?? 0,
		});
	}
	return output;
}

export function evaluateCurvePoints(channel: { input: number; output: number }[], input: number): number {
	const points = channel.filter(point => Number.isFinite(point.input) && Number.isFinite(point.output)).sort((a, b) => a.input - b.input)
		.filter((point, index, all) => index === 0 || point.input !== all[index - 1].input);
	if (!points.length) { return input; }
	if (input <= points[0].input) { return points[0].output; }
	for (let index = 1; index < points.length; index++) if (input <= points[index].input) {
			const low = points[index - 1], high = points[index], span = high.input - low.input;
			if (!span) { return high.output; }
			const before = points[Math.max(0, index - 2)], after = points[Math.min(points.length - 1, index + 1)];
			const slope = (a: typeof low, b: typeof low) => (b.output - a.output) / Math.max(1e-6, b.input - a.input);
			const segmentSlope = slope(low, high);
			let lowTangent = index === 1 ? segmentSlope : (slope(before, low) + segmentSlope) / 2;
			let highTangent = index === points.length - 1 ? segmentSlope : (segmentSlope + slope(high, after)) / 2;
			// Photoshop-style smooth curves must remain monotone between monotone
			// control points; suppress spline overshoot around extrema.
			if (!segmentSlope || lowTangent * segmentSlope < 0) { lowTangent = 0; }
			if (!segmentSlope || highTangent * segmentSlope < 0) { highTangent = 0; }
			const t = (input - low.input) / span, t2 = t * t, t3 = t2 * t;
			const output = (2 * t3 - 3 * t2 + 1) * low.output + (t3 - 2 * t2 + t) * span * lowTangent
				+ (-2 * t3 + 3 * t2) * high.output + (t3 - t2) * span * highTangent;
			return Math.max(Math.min(low.output, high.output), Math.min(Math.max(low.output, high.output), output));
		}
	return points[points.length - 1].output;
}

function adjustmentCurve(value: number, channel: AdjustmentChannel | undefined, typeMax: number): number {
	if (!channel) { return value; }
	if (Array.isArray(channel)) {
		return evaluateCurvePoints(channel, value * 255 / typeMax) * typeMax / 255;
	}
	const input = value * 255 / typeMax;
	const low = channel.shadowInput ?? 0, high = channel.highlightInput ?? 255;
	const gamma = Math.max(0.01, channel.midtoneInput ?? 1);
	const normalized = Math.max(0, Math.min(1, (input - low) / Math.max(1e-6, high - low)));
	const outputLow = channel.shadowOutput ?? 0, outputHigh = channel.highlightOutput ?? 255;
	return (outputLow + Math.pow(normalized, 1 / gamma) * (outputHigh - outputLow)) * typeMax / 255;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
	const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
	let hue = 0; const lightness = (max + min) / 2;
	if (delta) { hue = 60 * (max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4); }
	const saturation = delta ? delta / (1 - Math.abs(2 * lightness - 1)) : 0;
	return [(hue + 360) % 360, saturation, lightness];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
	const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
	const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
	return [r + m, g + m, b + m];
}

function hueRangeWeight(hue: number, center: number): number {
	const distance = Math.abs(((hue - center + 540) % 360) - 180);
	return distance <= 30 ? 1 : distance >= 60 ? 0 : (60 - distance) / 30;
}

/** One hue/saturation band, with everything that does not depend on the pixel resolved up front. */
type PreparedHueBand = {
	hue: number; saturationStep: number; lightnessStep: number;
	center: number;
	/** Whether a..d edges are configured (normalized to ascend); otherwise the default band around `center`. */
	configured: boolean;
	a: number; b: number; c: number; d: number;
};
type PreparedHue = {
	kind: 'hue';
	colorize: { hue: number; saturation: number; delta: number } | null;
	master: PreparedHueBand | null;
	bands: PreparedHueBand[];
};
type PreparedAdjustment = { kind: 'lut'; tables: Float32Array[] }
	| PreparedHue
	| { kind: 'direct'; value: Exclude<LayerAdjustment, { type: 'levels' | 'curves' | 'hue/saturation' }> };
const preparedAdjustmentCache = new WeakMap<object, Map<number, PreparedAdjustment>>();

function prepareAdjustment(adjustment: LayerAdjustment, typeMax: number): PreparedAdjustment {
	// Prepared on every composite, never cached: callers may edit an
	// adjustment object in place, and this snapshot of its values would go
	// stale. It runs once per layer, not per pixel, so it costs nothing.
	if (adjustment.type === 'hue/saturation') { return prepareHueAdjustment(adjustment); }
	let byMaximum = preparedAdjustmentCache.get(adjustment as object);
	if (!byMaximum) { byMaximum = new Map(); preparedAdjustmentCache.set(adjustment as object, byMaximum); }
	const cached = byMaximum.get(typeMax);
	if (cached) { return cached; }
	let prepared: PreparedAdjustment;
	if (adjustment.type === 'levels' || adjustment.type === 'curves') {
		const names = ['red', 'green', 'blue'] as const;
		const tables = names.map(name => {
			const table = new Float32Array(256);
			for (let input = 0; input < 256; input++) {
				const value = input * typeMax / 255;
				table[input] = adjustmentCurve(adjustmentCurve(value, adjustment.rgb, typeMax), adjustment[name], typeMax);
			}
			return table;
		});
		prepared = { kind: 'lut', tables };
	} else { prepared = { kind: 'direct', value: adjustment }; }
	byMaximum.set(typeMax, prepared);
	return prepared;
}

function prepareHueBand(settings: Record<string, number> | undefined, center: number): PreparedHueBand | null {
	if (!settings) { return null; }
	const configured = ['a', 'b', 'c', 'd'].every(name => Number.isFinite(settings[name]));
	let a = 0, b = 0, c = 0, d = 0;
	if (configured) {
		a = settings.a; b = settings.b; c = settings.c; d = settings.d;
		while (b < a) { b += 360; } while (c < b) { c += 360; } while (d < c) { d += 360; }
	}
	return { hue: settings.hue || 0, saturationStep: (settings.saturation || 0) / 100, lightnessStep: (settings.lightness || 0) / 100, center, configured, a, b, c, d };
}

function prepareHueAdjustment(adjustment: Extract<LayerAdjustment, { type: 'hue/saturation' }>): PreparedHue {
	const colorize = adjustment.colorize && adjustment.colorizeEnabled !== false
		? {
			hue: (adjustment.colorize.hue + 360) % 360,
			saturation: Math.max(0, Math.min(1, adjustment.colorize.saturation / 100)),
			delta: Math.max(-1, Math.min(1, adjustment.colorize.lightness / 100)),
		}
		: null;
	const ranges: [keyof typeof adjustment, number][] = [['reds', 0], ['yellows', 60], ['greens', 120], ['cyans', 180], ['blues', 240], ['magentas', 300]];
	const bands: PreparedHueBand[] = [];
	for (const [name, center] of ranges) {
		const band = prepareHueBand(adjustment[name] as Record<string, number> | undefined, center);
		if (band) { bands.push(band); }
	}
	return { kind: 'hue', colorize, master: prepareHueBand(adjustment.master as Record<string, number> | undefined, 0), bands };
}

/** Weight of a hue within the prepared band and its feathered edges. */
function preparedBandWeight(hue: number, band: PreparedHueBand): number {
	if (!band.configured) { return hueRangeWeight(hue, band.center); }
	const a = band.a, b = band.b, c = band.c, d = band.d;
	let weight = 0;
	for (let candidate = hue - 360; candidate <= hue + 720; candidate += 360) {
		if (candidate < a || candidate > d) { continue; }
		weight = Math.max(weight, candidate < b ? (candidate - a) / Math.max(1e-6, b - a)
			: candidate <= c ? 1 : (d - candidate) / Math.max(1e-6, d - c));
	}
	return Math.max(0, Math.min(1, weight));
}

function sampleAdjustmentLut(table: Float32Array, value: number, typeMax: number): number {
	const position = Math.max(0, Math.min(255, value * 255 / typeMax));
	const low = Math.floor(position), high = Math.min(255, low + 1), fraction = position - low;
	return table[low] + (table[high] - table[low]) * fraction;
}

function clampUnit(value: number): number { return Math.max(0, Math.min(1, value)); }

function sampleGradient(stops: GradientStop[] | undefined, value: number, reverse = false): [number, number, number] {
	const defaults: GradientStop[] = [{ position: 0, color: { r: 0, g: 0, b: 0 } }, { position: 1, color: { r: 255, g: 255, b: 255 } }];
	const sorted = (stops?.length ? stops : defaults).map(stop => ({ ...stop, position: clampUnit(stop.position) })).sort((a, b) => a.position - b.position);
	const position = reverse ? 1 - value : value;
	if (position <= sorted[0].position) { const color = sorted[0].color; return [color.r / 255, color.g / 255, color.b / 255]; }
	for (let index = 1; index < sorted.length; index++) if (position <= sorted[index].position) {
		const low = sorted[index - 1], high = sorted[index], amount = (position - low.position) / Math.max(1e-6, high.position - low.position);
		return [low.color.r + (high.color.r - low.color.r) * amount, low.color.g + (high.color.g - low.color.g) * amount,
			low.color.b + (high.color.b - low.color.b) * amount].map(channel => channel / 255) as [number, number, number];
	}
	const color = sorted[sorted.length - 1].color; return [color.r / 255, color.g / 255, color.b / 255];
}

function applyDirectAdjustment(adjustment: Extract<PreparedAdjustment, { kind: 'direct' }>['value'], red: number, green: number, blue: number): [number, number, number] {
	let r = red, g = green, b = blue;
	const luminance = () => 0.2126 * r + 0.7152 * g + 0.0722 * b;
	if (adjustment.type === 'brightness/contrast') {
		const brightness = (adjustment.brightness || 0) / 100, contrast = Math.max(-0.99, Math.min(0.99, (adjustment.contrast || 0) / 100));
		const factor = (1 + contrast) / (1 - contrast);
		r = (r - 0.5) * factor + 0.5 + brightness; g = (g - 0.5) * factor + 0.5 + brightness; b = (b - 0.5) * factor + 0.5 + brightness;
	} else if (adjustment.type === 'exposure') {
		const multiplier = Math.pow(2, adjustment.exposure || 0), offset = adjustment.offset || 0, gamma = Math.max(0.01, adjustment.gamma ?? 1);
		r = Math.pow(Math.max(0, r * multiplier + offset), 1 / gamma); g = Math.pow(Math.max(0, g * multiplier + offset), 1 / gamma); b = Math.pow(Math.max(0, b * multiplier + offset), 1 / gamma);
	} else if (adjustment.type === 'invert') { r = 1 - r; g = 1 - g; b = 1 - b; }
	else if (adjustment.type === 'channel mixer') {
		const mix = (channel: MixerChannel | undefined, fallback: MixerChannel) => {
			const value = channel || fallback;
			return r * (value.red ?? 0) / 100 + g * (value.green ?? 0) / 100 + b * (value.blue ?? 0) / 100 + (value.constant ?? 0) / 100;
		};
		if (adjustment.monochrome) { const gray = mix(adjustment.gray, { red: 40, green: 40, blue: 20 }); r = g = b = gray; }
		else [r, g, b] = [mix(adjustment.red, { red: 100 }), mix(adjustment.green, { green: 100 }), mix(adjustment.blue, { blue: 100 })];
	} else if (adjustment.type === 'color balance') {
		const originalLightness = rgbToHsl(r, g, b)[2], light = luminance();
		const weights = [{ value: adjustment.shadows, weight: clampUnit((0.5 - light) * 2) }, { value: adjustment.midtones, weight: 1 - Math.abs(light - 0.5) * 2 }, { value: adjustment.highlights, weight: clampUnit((light - 0.5) * 2) }];
		for (const { value, weight } of weights) if (value && weight > 0) {
			r += (value.cyanRed || 0) / 100 * weight; g += (value.magentaGreen || 0) / 100 * weight; b += (value.yellowBlue || 0) / 100 * weight;
		}
		if (adjustment.preserveLuminosity) { const [hue, saturation] = rgbToHsl(clampUnit(r), clampUnit(g), clampUnit(b)); [r, g, b] = hslToRgb(hue, saturation, originalLightness); }
	} else if (adjustment.type === 'black & white') {
		const [hue, saturation] = rgbToHsl(r, g, b), centers = [0, 60, 120, 180, 240, 300];
		const values = [adjustment.reds ?? 40, adjustment.yellows ?? 60, adjustment.greens ?? 40, adjustment.cyans ?? 60, adjustment.blues ?? 20, adjustment.magentas ?? 80];
		let weighted = 0, total = 0;
		for (let index = 0; index < centers.length; index++) { const weight = hueRangeWeight(hue, centers[index]); weighted += values[index] * weight; total += weight; }
		const gray = luminance() + (((total ? weighted / total : 50) - 50) / 100) * saturation * 0.5; r = g = b = gray;
	} else if (adjustment.type === 'threshold') { const value = luminance() * 255 >= (adjustment.level ?? 128) ? 1 : 0; r = g = b = value; }
	else if (adjustment.type === 'posterize') {
		const levels = Math.max(2, Math.min(255, Math.round(adjustment.levels ?? 4))), quantize = (value: number) => Math.round(value * (levels - 1)) / (levels - 1);
		r = quantize(r); g = quantize(g); b = quantize(b);
	} else if (adjustment.type === 'gradient map') { [r, g, b] = sampleGradient(adjustment.stops, clampUnit(luminance()), adjustment.reverse); }
	return [clampUnit(r), clampUnit(g), clampUnit(b)];
}

function applyAdjustmentPixel(data: Float32Array, index: number, channels: number, prepared: PreparedAdjustment, typeMax: number, amount: number): void {
	const colorChannels = channels === 4 ? 3 : channels;
	if (prepared.kind === 'lut') {
		for (let channel = 0; channel < colorChannels; channel++) {
			const original = data[index + channel], adjusted = sampleAdjustmentLut(prepared.tables[Math.min(channel, 2)], original, typeMax);
			data[index + channel] = original + (adjusted - original) * amount;
		}
		return;
	}
	if (prepared.kind === 'direct') {
		if (colorChannels >= 3) {
			const originalRed = data[index], originalGreen = data[index + 1], originalBlue = data[index + 2];
			const adjusted = applyDirectAdjustment(prepared.value, originalRed / typeMax, originalGreen / typeMax, originalBlue / typeMax);
			data[index] = originalRed + (adjusted[0] * typeMax - originalRed) * amount;
			data[index + 1] = originalGreen + (adjusted[1] * typeMax - originalGreen) * amount;
			data[index + 2] = originalBlue + (adjusted[2] * typeMax - originalBlue) * amount;
		}
		return;
	}
	if (colorChannels >= 3) {
		// rgbToHsl, the band adjustments and hslToRgb, inlined over locals so a
		// pixel allocates nothing; the arithmetic is unchanged, term for term.
		const originalRed = data[index], originalGreen = data[index + 1], originalBlue = data[index + 2];
		const r = originalRed / typeMax, g = originalGreen / typeMax, b = originalBlue / typeMax;
		const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
		let hue = 0;
		let lightness = (max + min) / 2;
		if (delta) { hue = 60 * (max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4); }
		let saturation = delta ? delta / (1 - Math.abs(2 * lightness - 1)) : 0;
		hue = (hue + 360) % 360;
		if (prepared.colorize) {
			hue = prepared.colorize.hue;
			saturation = prepared.colorize.saturation;
			const shift = prepared.colorize.delta;
			lightness = shift < 0 ? lightness * (1 + shift) : lightness + (1 - lightness) * shift;
		} else {
			const sourceHue = hue;
			const master = prepared.master;
			if (master) {
				hue = (hue + master.hue * 1 + 360) % 360;
				saturation = Math.max(0, Math.min(1, saturation + master.saturationStep * 1));
				lightness = Math.max(0, Math.min(1, lightness + master.lightnessStep * 1));
			}
			const bands = prepared.bands;
			for (let bandIndex = 0; bandIndex < bands.length; bandIndex++) {
				const band = bands[bandIndex];
				const weight = preparedBandWeight(sourceHue, band);
				if (weight <= 0) { continue; }
				hue = (hue + band.hue * weight + 360) % 360;
				saturation = Math.max(0, Math.min(1, saturation + band.saturationStep * weight));
				lightness = Math.max(0, Math.min(1, lightness + band.lightnessStep * weight));
			}
		}
		const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation, x = chroma * (1 - Math.abs((hue / 60) % 2 - 1)), m = lightness - chroma / 2;
		let red: number, green: number, blue: number;
		if (hue < 60) { red = chroma; green = x; blue = 0; }
		else if (hue < 120) { red = x; green = chroma; blue = 0; }
		else if (hue < 180) { red = 0; green = chroma; blue = x; }
		else if (hue < 240) { red = 0; green = x; blue = chroma; }
		else if (hue < 300) { red = x; green = 0; blue = chroma; }
		else { red = chroma; green = 0; blue = x; }
		const adjustedRed = (red + m) * typeMax, adjustedGreen = (green + m) * typeMax, adjustedBlue = (blue + m) * typeMax;
		data[index] = originalRed + (adjustedRed - originalRed) * amount;
		data[index + 1] = originalGreen + (adjustedGreen - originalGreen) * amount;
		data[index + 2] = originalBlue + (adjustedBlue - originalBlue) * amount;
	}
}

type LayerSnapshot = {
	id: string | undefined; data: ArrayLike<number> | undefined; adjustment: LayerAdjustment | undefined;
	visible: boolean | undefined; opacity: number | undefined; blendMode: string | undefined;
	offsetX: number | undefined; offsetY: number | undefined; clipped: boolean | undefined;
	width: number; height: number; channels: number; isFloat: boolean | undefined; typeMax: number | undefined;
	maskCondition: Layer['maskCondition'];
	mask: Layer['rasterMask']; maskData: ArrayLike<number> | undefined;
};

type ClippingSurfaceCacheEntry = { snapshots: LayerSnapshot[]; width: number; height: number; surface: CompositeResult };
const clippingSurfaceCache = new WeakMap<Layer, ClippingSurfaceCacheEntry>();

function takeLayerSnapshot(layer: Layer, clippingBase = false): LayerSnapshot {
	return {
		id: layer.id, data: layer.data, adjustment: layer.adjustment, visible: clippingBase ? true : layer.visible, opacity: clippingBase ? 1 : layer.opacity,
		blendMode: clippingBase ? 'normal' : layer.blendMode, offsetX: layer.offsetX, offsetY: layer.offsetY, clipped: clippingBase ? false : layer.clipped,
		width: layer.width, height: layer.height, channels: layer.channels, isFloat: layer.isFloat, typeMax: layer.typeMax,
		maskCondition: layer.maskCondition,
		mask: layer.rasterMask, maskData: layer.rasterMask?.data,
	};
}

function snapshotsMatch(left: LayerSnapshot[], right: LayerSnapshot[]): boolean {
	if (left.length !== right.length) { return false; }
	for (let index = 0; index < left.length; index++) {
		const a = left[index], b = right[index];
		if (a.id !== b.id || a.data !== b.data || a.adjustment !== b.adjustment || a.visible !== b.visible || a.opacity !== b.opacity
			|| a.blendMode !== b.blendMode || a.offsetX !== b.offsetX || a.offsetY !== b.offsetY || a.clipped !== b.clipped
			|| a.width !== b.width || a.height !== b.height || a.channels !== b.channels || a.isFloat !== b.isFloat || a.typeMax !== b.typeMax
			|| a.maskCondition !== b.maskCondition
			|| a.mask !== b.mask || a.maskData !== b.maskData) { return false; }
	}
	return true;
}

/**
 * Turn a base plus its contiguous clipped siblings into one reusable surface.
 * Adjustments therefore affect the base before the base blend mode is applied
 * to the parent stack, matching PSD clipping-group scope.
 */
function materializeClippingSurfaces(layers: Layer[], canvasWidth: number, canvasHeight: number): Layer[] {
	const output: Layer[] = [];
	for (let index = 0; index < layers.length;) {
		const base = layers[index];
		if (base.clipped || !base.data) { output.push(base); index++; continue; }
		let end = index + 1;
		while (end < layers.length && layers[end].clipped) { end++; }
		if (end === index + 1) { output.push(base); index++; continue; }
		const stack = layers.slice(index, end), snapshots = stack.map((layer, stackIndex) => takeLayerSnapshot(layer, stackIndex === 0));
		const cached = clippingSurfaceCache.get(base);
		let surface: CompositeResult;
		if (cached && cached.width === canvasWidth && cached.height === canvasHeight && snapshotsMatch(cached.snapshots, snapshots)) {
			compositorCacheStats.clippingHits++;
			surface = cached.surface;
		} else {
			compositorCacheStats.clippingMisses++;
			const internalBase: Layer = { ...base, visible: true, opacity: 1, blendMode: 'normal', clipped: false };
			surface = compositePrepared([internalBase, ...stack.slice(1)], canvasWidth, canvasHeight);
			clippingSurfaceCache.set(base, { snapshots, width: canvasWidth, height: canvasHeight, surface });
		}
		output.push({
			...base,
			data: surface.data,
			width: canvasWidth,
			height: canvasHeight,
			channels: surface.channels,
			isFloat: surface.isFloat,
			typeMax: surface.typeMax,
			offsetX: 0,
			offsetY: 0,
			rasterMask: undefined,
			clipped: false,
		});
		index = end;
	}
	return output;
}

function compositeFlat(layers: Layer[], canvasWidth: number, canvasHeight: number): CompositeResult {
	return compositePrepared(materializeClippingSurfaces(layers, canvasWidth, canvasHeight), canvasWidth, canvasHeight);
}

/**
 * The core WebAssembly's `ExactRgbaComposite`: `compositePrepared` for its
 * common RGBA paths, bit for bit (f32 storage, f64 arithmetic in the same
 * order; wasm/tiff-decoder/src/compositor/exact.rs).
 */
export interface ExactRgbaComposite {
	add_normal_u8(source: ArrayLike<number>, width: number, height: number, offsetX: number, offsetY: number, opacity: number, valueScale: number, alphaDivisor: number): void;
	add_normal_f32(source: Float32Array, width: number, height: number, offsetX: number, offsetY: number, opacity: number, valueScale: number, alphaDivisor: number): void;
	add_document_u8(source: ArrayLike<number>, mode: number, opacity: number, maximum: number, valueScale: number): void;
	add_document_f32(source: Float32Array, mode: number, opacity: number, maximum: number, valueScale: number): void;
	clip_to_u8(source: ArrayLike<number>, width: number, height: number, offsetX: number, offsetY: number, coverage: number, alphaDivisor: number): void;
	clip_to_f32(source: Float32Array, width: number, height: number, offsetX: number, offsetY: number, coverage: number, alphaDivisor: number): void;
	clear_clip(): void;
	has_clip(): boolean;
	apply_lut(tables: Float32Array, opacity: number, clipped: boolean): void;
	apply_hue(parameters: Float64Array, opacity: number, clipped: boolean): void;
	finish(): void;
	readonly covered_count: number;
	readonly min: number;
	readonly max: number;
	take_data(): Float32Array;
	free(): void;
}
export type ExactRgbaCompositeClass = new (width: number, height: number, typeMax: number) => ExactRgbaComposite;

let exactRgba: ExactRgbaCompositeClass | null = null;

/**
 * Composite eligible RGBA stacks with the core WebAssembly (identical output,
 * several times faster than cold JavaScript); null composites in JavaScript only.
 */
export function setExactRgbaCompositor(implementation: ExactRgbaCompositeClass | null): void {
	exactRgba = implementation;
}

/** `blend.rs` mode numbers of the document modes. */
const EXACT_DOCUMENT_MODES = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference', 'exclusion'];

function packHueBand(band: PreparedHueBand | null): number[] {
	return band
		? [band.hue, band.saturationStep, band.lightnessStep, band.center, band.configured ? 1 : 0, band.a, band.b, band.c, band.d]
		: [0, 0, 0, 0, 0, 0, 0, 0, 0];
}

/**
 * `compositePrepared`'s steps for `ExactRgbaComposite`, or null when a layer
 * needs a path it does not have: masks, clipped pixel layers, arithmetic and
 * mask modes, other channel counts or sample types, offset or partial
 * document-mode layers, and the direct adjustments.
 */
function planExactRgba(visibleLayers: Layer[], canvasWidth: number, canvasHeight: number, outputTypeMax: number): ((target: ExactRgbaComposite) => void)[] | null {
	const steps: ((target: ExactRgbaComposite) => void)[] = [];
	for (let layerIndex = 0; layerIndex < visibleLayers.length; layerIndex++) {
		const layer = visibleLayers[layerIndex];
		if (layer.rasterMask) { return null; }
		const offsetX = Math.round(layer.offsetX ?? 0);
		const offsetY = Math.round(layer.offsetY ?? 0);
		const opacity = Math.max(0, Math.min(1, layer.opacity ?? 1));
		const mode = BLEND_MODE_IDS.has(layer.blendMode ?? 'normal') ? (layer.blendMode ?? 'normal') : 'normal';
		const clipped = !!layer.clipped;
		if (layer.kind === 'adjustment' && layer.adjustment) {
			const prepared = prepareAdjustment(layer.adjustment, outputTypeMax);
			let apply: (target: ExactRgbaComposite) => void;
			if (prepared.kind === 'lut') {
				const tables = new Float32Array(768);
				prepared.tables.forEach((table, index) => tables.set(table, index * 256));
				apply = target => target.apply_lut(tables, opacity, clipped);
			} else if (prepared.kind === 'hue') {
				const colorize = prepared.colorize;
				const parameters = Float64Array.from([
					colorize ? 1 : 0, colorize?.hue ?? 0, colorize?.saturation ?? 0, colorize?.delta ?? 0,
					prepared.master ? 1 : 0, ...packHueBand(prepared.master), ...prepared.bands.flatMap(packHueBand),
				]);
				apply = target => target.apply_hue(parameters, opacity, clipped);
			} else { return null; }
			// A clipped layer without a clipping base is skipped; adjustments
			// never become a clipping base themselves.
			steps.push(target => { if (!clipped || target.has_clip()) { apply(target); } });
			continue;
		}
		const data = layer.data;
		const bytes = data instanceof Uint8Array || data instanceof Uint8ClampedArray;
		if (!(bytes || data instanceof Float32Array) || layer.channels !== 4 || clipped
			|| data.length !== layer.width * layer.height * 4) { return null; }
		const { width, height } = layer;
		if (mode === 'normal') {
			const valueScale = outputTypeMax / (layer.typeMax || outputTypeMax), alphaDivisor = layer.typeMax || 255;
			steps.push(bytes
				? target => target.add_normal_u8(data, width, height, offsetX, offsetY, opacity, valueScale, alphaDivisor)
				: target => target.add_normal_f32(data as Float32Array, width, height, offsetX, offsetY, opacity, valueScale, alphaDivisor));
		} else if (DOCUMENT_MODES.has(mode) && offsetX === 0 && offsetY === 0 && width === canvasWidth && height === canvasHeight) {
			const maximum = layer.typeMax || outputTypeMax, valueScale = outputTypeMax / maximum, modeId = EXACT_DOCUMENT_MODES.indexOf(mode);
			steps.push(bytes
				? target => target.add_document_u8(data, modeId, opacity, maximum, valueScale)
				: target => target.add_document_f32(data as Float32Array, modeId, opacity, maximum, valueScale));
		} else { return null; }
		// `layerAlphaSurface` of this layer when the next one clips to it.
		if (visibleLayers[layerIndex + 1]?.clipped) {
			const coverage = 1 * Math.max(0, Math.min(1, layer.opacity ?? 1)), alphaDivisor = layer.typeMax || 255;
			steps.push(bytes
				? target => target.clip_to_u8(data, width, height, offsetX, offsetY, coverage, alphaDivisor)
				: target => target.clip_to_f32(data as Float32Array, width, height, offsetX, offsetY, coverage, alphaDivisor));
		} else {
			steps.push(target => target.clear_clip());
		}
	}
	return steps;
}

/** `compositePrepared` through `ExactRgbaComposite`, or null where it does not apply. */
function compositeExactRgba(visibleLayers: Layer[], canvasWidth: number, canvasHeight: number, outputTypeMax: number): CompositeResult | null {
	if (!exactRgba) { return null; }
	const steps = planExactRgba(visibleLayers, canvasWidth, canvasHeight, outputTypeMax);
	if (!steps) { return null; }
	let target: ExactRgbaComposite | null = null;
	try {
		target = new exactRgba(canvasWidth, canvasHeight, outputTypeMax);
		for (const step of steps) { step(target); }
		target.finish();
		const isFloat = visibleLayers.some(l => l.isFloat) || visibleLayers.some(l => ARITHMETIC_MODES.has(l.blendMode ?? 'normal'));
		return {
			data: target.take_data(), width: canvasWidth, height: canvasHeight, channels: 4, isFloat, typeMax: outputTypeMax,
			stats: { min: target.min, max: target.max }, coveredCount: target.covered_count,
		};
	} catch (error) {
		console.warn('[LayerCompositor] WebAssembly composite failed, compositing in JavaScript:', error);
		return null;
	} finally {
		target?.free();
	}
}

function compositePrepared(layers: Layer[], canvasWidth: number, canvasHeight: number): CompositeResult {
	const visibleLayers = layers.filter(l => l && l.visible !== false && (l.opacity ?? 1) > 0 && (l.data || (l.kind === 'adjustment' && l.adjustment)));
	const outChannels = visibleLayers.length ? compositeChannels(visibleLayers) : 1;
	const outputTypeMax = visibleLayers.find(layer => layer.data)?.typeMax ?? 1;
	if (outChannels === 4) {
		const exact = compositeExactRgba(visibleLayers, canvasWidth, canvasHeight, outputTypeMax);
		if (exact) { return exact; }
	}
	const pixelCount = canvasWidth * canvasHeight;
	const data = new Float32Array(pixelCount * outChannels);
	// Scientific scalar/RGB composites use NaN to represent uncovered no-data.
	// Authored RGBA documents have a distinct representation for the same area:
	// transparent black. Keeping the zero-initialized RGBA buffer preserves that
	// distinction for rendering, pixel inspection, and export.
	if (outChannels !== 4) { data.fill(NaN); }
	const covered = new Float32Array(pixelCount);
	const src = new Float32Array(outChannels);
	let coveredCount = 0;
	let clippingBase: Float32Array | null = null;

	for (let layerIndex = 0; layerIndex < visibleLayers.length; layerIndex++) {
		const layer = visibleLayers[layerIndex];
		const offsetX = Math.round(layer.offsetX ?? 0);
		const offsetY = Math.round(layer.offsetY ?? 0);
		const opacity = Math.max(0, Math.min(1, layer.opacity ?? 1));
		const mode = BLEND_MODE_IDS.has(layer.blendMode ?? 'normal') ? (layer.blendMode ?? 'normal') : 'normal';
		const arithmetic = ARITHMETIC_MODES.has(mode);
		const documentBlend = DOCUMENT_MODES.has(mode);
		const isMask = mode === 'mask';
		const xStart = Math.max(0, offsetX), yStart = Math.max(0, offsetY);
		const xEnd = Math.min(canvasWidth, offsetX + layer.width), yEnd = Math.min(canvasHeight, offsetY + layer.height);
		const clipSurface = layer.clipped ? clippingBase : null;

		if (layer.clipped && !clipSurface) { continue; }
		if (layer.kind === 'adjustment' && layer.adjustment) {
			const max = outputTypeMax;
			const prepared = prepareAdjustment(layer.adjustment, max);
			for (let y = 0; y < canvasHeight; y++) for (let x = 0; x < canvasWidth; x++) {
				const pixel = y * canvasWidth + x;
				if (!covered[pixel]) { continue; }
				// A clipped adjustment changes the owning layer's straight colour
				// fully wherever that layer has coverage. Its fractional alpha is
				// applied once when the isolated clipping surface is blended into
				// its parent; multiplying filter strength by alpha here weakens the
				// effect and applies the same coverage a second time.
				const clipCoverage = clipSurface ? (clipSurface[pixel] > 0 ? 1 : 0) : 1;
				const amount = opacity * rasterMaskFactor(layer, x, y) * clipCoverage;
				if (amount > 0) { applyAdjustmentPixel(data, pixel * outChannels, outChannels, prepared, max, amount); }
			}
			continue;
		}
		if (mode === 'normal' && !layer.rasterMask && !layer.clipped) {
			coveredCount = compositeNormalLayerFast(layer, data, covered, outChannels, canvasWidth, xStart, yStart, xEnd, yEnd, offsetX, offsetY, opacity, coveredCount, outputTypeMax);
		} else if (documentBlend && outChannels === 4 && layer.channels === 4 && !layer.rasterMask && !layer.clipped
			&& offsetX === 0 && offsetY === 0 && layer.width === canvasWidth && layer.height === canvasHeight) {
			coveredCount = compositeDocumentLayerFast(layer, data, covered, mode, opacity, coveredCount, outputTypeMax);
		} else {
			for (let y = yStart; y < yEnd; y++) {
				const ly = y - offsetY;
				for (let x = xStart; x < xEnd; x++) {
					const lx = x - offsetX, pixel = y * canvasWidth + x, di = pixel * outChannels;
					const valueScale = !arithmetic && !isMask ? outputTypeMax / (layer.typeMax || outputTypeMax) : 1;
					sampleLayer(layer, lx, ly, outChannels, src, valueScale);
					if (isMask) {
						const maskValue = layer.channels >= 3
							? 0.2126 * src[0] + 0.7152 * src[1] + 0.0722 * src[2]
							: src[0];
						if (covered[pixel] && !evalMaskCondition(maskValue, layer.maskCondition)) {
							for (let c = 0; c < outChannels; c++) { data[di + c] = outChannels === 4 ? 0 : NaN; }
							covered[pixel] = 0; coveredCount--;
						}
						continue;
					}
					const maskAlpha = rasterMaskFactor(layer, x, y);
					const clippedAlpha = clipSurface ? clipSurface[pixel] : 1;
					if (arithmetic) {
						const effectiveOpacity = opacity * maskAlpha * clippedAlpha;
						if (effectiveOpacity <= 0) { continue; }
						if (!covered[pixel]) {
							for (let c = 0; c < outChannels; c++) { data[di + c] = src[c]; }
							covered[pixel] = 1; coveredCount++;
							continue;
						}
						for (let c = 0; c < outChannels; c++) {
							const below = data[di + c], result = blendValue(below, src[c], mode);
							data[di + c] = effectiveOpacity >= 1 ? result
								: Number.isFinite(result) && Number.isFinite(below) ? below + (result - below) * effectiveOpacity : NaN;
						}
						continue;
					}
					if (!documentBlend) { continue; }
					const ownAlpha = sourceAlphaAt(layer, x, y);
					if (ownAlpha <= 0 || clippedAlpha <= 0) { continue; }
					if (!Number.isFinite(ownAlpha) || !Number.isFinite(clippedAlpha)) {
						coveredCount += coverInvalidPixel(data, covered, pixel, di, outChannels);
						continue;
					}
					const sourceAlpha = ownAlpha * clippedAlpha;
					if (sourceAlpha <= 0) { continue; }
					const destinationAlpha = covered[pixel];
					const outputAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);
					const colorChannels = outChannels === 4 ? 3 : outChannels;
					for (let c = 0; c < colorChannels; c++) {
						const s = src[c], below = data[di + c];
						data[di + c] = compositeDocumentChannel(
							below, s, mode, sourceAlpha, destinationAlpha, outputAlpha, outputTypeMax);
					}
					if (!destinationAlpha) { coveredCount++; }
					covered[pixel] = outputAlpha;
					if (outChannels === 4) { data[di + 3] = outputAlpha; }
				}
			}
		}

		if (!layer.clipped) {
			clippingBase = visibleLayers[layerIndex + 1]?.clipped ? layerAlphaSurface(layer, canvasWidth, canvasHeight) : null;
		}
	}

	const isFloat = visibleLayers.some(l => l.isFloat) || visibleLayers.some(l => ARITHMETIC_MODES.has(l.blendMode ?? 'normal'));
	const typeMax = outputTypeMax;
	if (outChannels === 4) {
		for (let pixel = 0; pixel < pixelCount; pixel++) { data[pixel * 4 + 3] *= typeMax; }
	}
	let min = Infinity, max = -Infinity;
	const colorChannels = outChannels === 4 ? 3 : outChannels;
	for (let pixel = 0; pixel < pixelCount; pixel++) {
		// Transparent RGBA storage is finite zero, but it must not affect image
		// statistics any more than an uncovered NaN scientific pixel does.
		if (!covered[pixel]) { continue; }
		for (let channel = 0; channel < colorChannels; channel++) {
			const value = data[pixel * outChannels + channel];
			if (Number.isFinite(value)) { min = Math.min(min, value); max = Math.max(max, value); }
		}
	}
	if (min === Infinity) { min = 0; max = 0; }
	return { data, width: canvasWidth, height: canvasHeight, channels: outChannels, isFloat, typeMax, stats: { min, max }, coveredCount };
}

/** Composite an ordered stack (index 0 = bottom), including isolated and pass-through groups. */
export function composite(layers: Layer[], canvasWidth: number, canvasHeight: number): CompositeResult {
	return compositeFlat(materializeGroupSurfaces(resolvePassThroughGroups(layers), canvasWidth, canvasHeight), canvasWidth, canvasHeight);
}

const PASS_THROUGH_MODES = new Set(['pass through', 'pass-through', 'passthrough']);

/** A group imported as pass-through (PSD, XCF, KRA and OpenRaster "auto" isolation). */
export function isPassThroughGroup(layer: Layer): boolean {
	return layer.kind === 'group' && PASS_THROUGH_MODES.has((layer.sourceBlendMode || '').toLowerCase());
}

/**
 * Whether a pass-through group composites exactly like its children placed
 * directly in the parent stack. Opacity below one, a group mask or clipping
 * across the group boundary need the backdrop-aware form, which stays
 * approximated by an isolated surface.
 */
function flattensPassThrough(group: Layer, next: Layer | undefined, children: Layer[] | undefined): boolean {
	return isPassThroughGroup(group) && (group.blendMode || 'normal') === 'normal' && (group.opacity ?? 1) >= 1
		&& group.visible !== false && !group.rasterMask && !group.clipped && !next?.clipped && !children?.[0]?.clipped;
}

const passThroughMoves = new WeakMap<Layer, { parentId: string | undefined; dx: number; dy: number; layer: Layer }>();

function moveIntoParent(layer: Layer, parentId: string | undefined, dx: number, dy: number): Layer {
	if ((layer.parentId || undefined) === parentId && !dx && !dy) { return layer; }
	// Reuse the moved object while the source layer is unchanged, so group and
	// clipping surface caches (keyed by layer object) keep hitting.
	const cached = passThroughMoves.get(layer);
	if (cached && cached.parentId === parentId && cached.dx === dx && cached.dy === dy) { return cached.layer; }
	const moved: Layer = {
		...layer, parentId,
		offsetX: (layer.offsetX || 0) + dx, offsetY: (layer.offsetY || 0) + dy,
		rasterMask: layer.rasterMask ? {
			...layer.rasterMask,
			offsetX: (layer.rasterMask.offsetX ?? layer.offsetX ?? 0) + dx,
			offsetY: (layer.rasterMask.offsetY ?? layer.offsetY ?? 0) + dy,
		} : undefined,
	};
	passThroughMoves.set(layer, { parentId, dx, dy, layer: moved });
	return moved;
}

/**
 * Replace every pass-through group that can be flattened exactly by its
 * children, re-parented in its place: their blend modes and adjustments then
 * act on everything below the group, as they do in the source application.
 * Group offsets are folded into the moved children. Returns the input array
 * when the stack has no pass-through group.
 */
export function resolvePassThroughGroups(layers: Layer[]): Layer[] {
	if (!layers.some(isPassThroughGroup)) { return layers; }
	const childrenOf = new Map<string | undefined, Layer[]>();
	for (const layer of layers) {
		const key = layer.parentId || undefined;
		const siblings = childrenOf.get(key);
		if (siblings) { siblings.push(layer); } else { childrenOf.set(key, [layer]); }
	}
	const output: Layer[] = [];
	const visit = (sourceParent: string | undefined, targetParent: string | undefined, dx: number, dy: number, ancestors: Set<string>): void => {
		const siblings = childrenOf.get(sourceParent) || [];
		for (let index = 0; index < siblings.length; index++) {
			const node = siblings[index], id = node.id;
			const expandable = node.kind === 'group' && !!id && !ancestors.has(id);
			const nextAncestors = expandable ? new Set(ancestors).add(id as string) : ancestors;
			if (expandable && flattensPassThrough(node, siblings[index + 1], childrenOf.get(id))) {
				visit(id, targetParent, dx + (node.offsetX || 0), dy + (node.offsetY || 0), nextAncestors);
				continue;
			}
			output.push(moveIntoParent(node, targetParent, dx, dy));
			if (expandable) { visit(id, id, 0, 0, nextAncestors); }
		}
	};
	visit(undefined, undefined, 0, 0, new Set());
	return output;
}

export interface CompositeRegion { x: number; y: number; width: number; height: number }

/**
 * Recompose a canvas sub-rectangle. Layer pixels remain shared; only placement
 * and mask coordinates are translated into the region-local coordinate space.
 * This is used by the worker's dirty-region cache for localized raster edits.
 */
export function compositeRegion(layers: Layer[], canvasWidth: number, canvasHeight: number, requested: CompositeRegion): CompositeResult {
	const x = Math.max(0, Math.min(canvasWidth, Math.floor(requested.x)));
	const y = Math.max(0, Math.min(canvasHeight, Math.floor(requested.y)));
	const width = Math.max(0, Math.min(canvasWidth - x, Math.ceil(requested.width)));
	const height = Math.max(0, Math.min(canvasHeight - y, Math.ceil(requested.height)));
	if (!width || !height) { return composite([], Math.max(1, width), Math.max(1, height)); }
	const groups = new Map(layers.filter(layer => layer.kind === 'group' && layer.id)
		.map(layer => [layer.id as string, layer]));
	const groupTranslation = (layer: Layer): { x: number; y: number } => {
		let parentId = layer.parentId, dx = 0, dy = 0;
		const visited = new Set<string>();
		while (parentId && !visited.has(parentId)) {
			visited.add(parentId);
			const parent = groups.get(parentId);
			if (!parent) { break; }
			dx += parent.offsetX || 0; dy += parent.offsetY || 0;
			parentId = parent.parentId;
		}
		return { x: dx, y: dy };
	};
	const translated = layers.map(layer => {
		const inherited = groupTranslation(layer);
		// Group movement is folded into every descendant. The materialized group
		// surface itself then sits at the local origin, avoiding a second offset.
		const ownX = layer.kind === 'group' ? 0 : (layer.offsetX || 0) + inherited.x - x;
		const ownY = layer.kind === 'group' ? 0 : (layer.offsetY || 0) + inherited.y - y;
		return {
			...layer,
			offsetX: ownX,
			offsetY: ownY,
			rasterMask: layer.rasterMask ? {
				...layer.rasterMask,
				offsetX: (layer.rasterMask.offsetX ?? layer.offsetX ?? 0) + inherited.x - x,
				offsetY: (layer.rasterMask.offsetY ?? layer.offsetY ?? 0) + inherited.y - y,
			} : undefined,
		};
	});
	return composite(translated, width, height);
}

/**
 * Default offset that centers a layer of the given size on the canvas.
 */
export function centeredOffset(layerWidth: number, layerHeight: number, canvasWidth: number, canvasHeight: number): { offsetX: number; offsetY: number } {
	return {
		offsetX: Math.round((canvasWidth - layerWidth) / 2),
		offsetY: Math.round((canvasHeight - layerHeight) / 2),
	};
}
