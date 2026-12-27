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

import {
	adjustmentTables, adjustmentTableSize, evaluateCurvePoints, packHueAdjustment, prepareHueAdjustment, sampleSteps,
	type PreparedHue, type PreparedHueBand,
} from './layer-adjustment-math.js';

export { evaluateCurvePoints };

export type AdjustmentChannel = { shadowInput?: number; highlightInput?: number; shadowOutput?: number; highlightOutput?: number; midtoneInput?: number } | { input: number; output: number }[];
export type MixerChannel = { red?: number; green?: number; blue?: number; constant?: number };
export type BalanceRange = { cyanRed?: number; magentaGreen?: number; yellowBlue?: number };
export type GradientStop = { position: number; color: { r: number; g: number; b: number } };
export type LayerAdjustment =
	| { type: 'levels'; rgb?: AdjustmentChannel; red?: AdjustmentChannel; green?: AdjustmentChannel; blue?: AdjustmentChannel }
	| { type: 'curves'; rgb?: AdjustmentChannel; red?: AdjustmentChannel; green?: AdjustmentChannel; blue?: AdjustmentChannel }
	| { type: 'hue/saturation'; master?: Record<string, number>; reds?: Record<string, number>; yellows?: Record<string, number>; greens?: Record<string, number>; cyans?: Record<string, number>; blues?: Record<string, number>; magentas?: Record<string, number>; colorize?: { hue: number; saturation: number; lightness: number }; colorizeEnabled?: boolean }
	| { type: 'brightness/contrast'; brightness?: number; contrast?: number; useLegacy?: boolean; /** Which program's curve the two values belong to; Photoshop's when absent. */ formula?: 'gimp' }
	| { type: 'exposure'; exposure?: number; offset?: number; gamma?: number }
	| { type: 'invert' }
	| { type: 'channel mixer'; monochrome?: boolean; red?: MixerChannel; green?: MixerChannel; blue?: MixerChannel; gray?: MixerChannel }
	| { type: 'color balance'; shadows?: BalanceRange; midtones?: BalanceRange; highlights?: BalanceRange; preserveLuminosity?: boolean }
	| { type: 'black & white'; reds?: number; yellows?: number; greens?: number; cyans?: number; blues?: number; magentas?: number; useTint?: boolean; tintColor?: { r: number; g: number; b: number } }
	| { type: 'threshold'; level?: number }
	| { type: 'posterize'; levels?: number; /** GIMP rounds to the nearest level, Photoshop cuts the range in equal parts. */ formula?: 'gimp' }
	| { type: 'gradient map'; stops?: GradientStop[]; reverse?: boolean };

/** GIMP's per-layer composite settings, for document modes. */
export interface LayerCompositing {
	/** Mix by alpha and opacity in linear light. */
	linearMix?: boolean;
	/** Apply the blend mode's formula to linear light. */
	linearBlend?: boolean;
	/** Draw only where something is below, and leave its alpha as it is. */
	keepsAlpha?: boolean;
	/** With `keepsAlpha`: mix by GIMP 2.8's rule, which weighs the lower of both alphas. */
	legacyAlpha?: boolean;
	/** Blend with GIMP 2.10's formulas, whose results may leave the range. */
	unclamped?: boolean;
}

/** `LayerCompositing` as the bits that Rust and the shaders read; 0 for none. */
export function compositingFlags(compositing: LayerCompositing | undefined): number {
	return compositing ? (compositing.linearMix ? 1 : 0) | (compositing.linearBlend ? 2 : 0) | (compositing.keepsAlpha ? 4 : 0)
		| (compositing.legacyAlpha ? 8 : 0) | (compositing.unclamped ? 16 : 0) : 0;
}

/** Whether a layer's result can leave the range of its samples, which byte surfaces would cut off. */
export function blendsUnclamped(layer: Layer): boolean {
	return !!layer.compositing?.unclamped && (layer.blendMode || 'normal') !== 'normal';
}

/** A sample as a display shows it, to compare what a GPU drew: far outside the range GPU numbers are coarse. */
export function shownValue(value: number, unclamped: boolean): number {
	return unclamped ? Math.max(0, Math.min(1, value)) : value;
}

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
	/** How a GIMP layer meets the ones below; absent for the usual blending of stored values. */
	compositing?: LayerCompositing;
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
	/**
	 * Set by `resolvePassThroughGroups` on a group whose children composite onto
	 * what lies below it; opacity and mask then mix that result with it.
	 */
	mixesBackdrop?: boolean;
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
export const BLEND_MODES: { id: string; label: string; arithmetic: boolean; mask?: boolean; gimp?: boolean }[] = [
	{ id: 'normal', label: 'Normal', arithmetic: false },
	{ id: 'multiply', label: 'Multiply', arithmetic: false },
	{ id: 'screen', label: 'Screen', arithmetic: false },
	{ id: 'overlay', label: 'Overlay', arithmetic: false },
	{ id: 'darken', label: 'Darken', arithmetic: false },
	{ id: 'lighten', label: 'Lighten', arithmetic: false },
	{ id: 'difference', label: 'Difference', arithmetic: false },
	{ id: 'exclusion', label: 'Exclusion', arithmetic: false },
	{ id: 'color burn', label: 'Color Burn', arithmetic: false },
	{ id: 'linear burn', label: 'Linear Burn', arithmetic: false },
	{ id: 'darker color', label: 'Darker Color', arithmetic: false },
	{ id: 'color dodge', label: 'Color Dodge', arithmetic: false },
	{ id: 'linear dodge', label: 'Linear Dodge', arithmetic: false },
	{ id: 'lighter color', label: 'Lighter Color', arithmetic: false },
	{ id: 'soft light', label: 'Soft Light', arithmetic: false },
	{ id: 'hard light', label: 'Hard Light', arithmetic: false },
	{ id: 'vivid light', label: 'Vivid Light', arithmetic: false },
	{ id: 'linear light', label: 'Linear Light', arithmetic: false },
	{ id: 'pin light', label: 'Pin Light', arithmetic: false },
	{ id: 'hard mix', label: 'Hard Mix', arithmetic: false },
	{ id: 'photoshop-subtract', label: 'Subtract (Photoshop)', arithmetic: false },
	{ id: 'photoshop-divide', label: 'Divide (Photoshop)', arithmetic: false },
	{ id: 'hue', label: 'Hue', arithmetic: false },
	{ id: 'saturation', label: 'Saturation', arithmetic: false },
	{ id: 'color', label: 'Color', arithmetic: false },
	{ id: 'luminosity', label: 'Luminosity', arithmetic: false },
	{ id: 'add', label: 'Add', arithmetic: true },
	{ id: 'subtract', label: 'Subtract', arithmetic: true },
	{ id: 'raw-difference', label: 'Difference (raw)', arithmetic: true },
	{ id: 'raw-multiply', label: 'Multiply (raw)', arithmetic: true },
	{ id: 'divide', label: 'Divide', arithmetic: true },
	{ id: 'min', label: 'Darken (min)', arithmetic: true },
	{ id: 'max', label: 'Lighten (max)', arithmetic: true },
	{ id: 'average', label: 'Average', arithmetic: true },
	{ id: 'mask', label: 'Brightness Mask', arithmetic: false, mask: true },
	{ id: 'gimp soft light', label: 'Soft Light (GIMP)', arithmetic: false, gimp: true },
	{ id: 'gimp grain extract', label: 'Grain Extract', arithmetic: false, gimp: true },
	{ id: 'gimp grain merge', label: 'Grain Merge', arithmetic: false, gimp: true },
	{ id: 'gimp hue', label: 'HSV Hue', arithmetic: false, gimp: true },
	{ id: 'gimp saturation', label: 'HSV Saturation', arithmetic: false, gimp: true },
	{ id: 'gimp color', label: 'HSL Color', arithmetic: false, gimp: true },
	{ id: 'gimp value', label: 'HSV Value', arithmetic: false, gimp: true },
	{ id: 'gimp luma darken', label: 'Luma Darken Only', arithmetic: false, gimp: true },
	{ id: 'gimp luma lighten', label: 'Luma Lighten Only', arithmetic: false, gimp: true },
	{ id: 'gimp luminance', label: 'Luminance', arithmetic: false, gimp: true },
	{ id: 'gimp lch hue', label: 'LCh Hue', arithmetic: false, gimp: true },
	{ id: 'gimp lch chroma', label: 'LCh Chroma', arithmetic: false, gimp: true },
	{ id: 'gimp lch color', label: 'LCh Color', arithmetic: false, gimp: true },
	{ id: 'gimp lch lightness', label: 'LCh Lightness', arithmetic: false, gimp: true },
];

/** The modes to offer for a layer or group; those only GIMP has appear where a file brought them. */
export function selectableBlendModes(current: string | undefined, group = false): typeof BLEND_MODES {
	return BLEND_MODES.filter(mode => (!mode.gimp || mode.id === current) && !(group && mode.mask));
}

const BLEND_MODE_IDS = new Set(BLEND_MODES.map(m => m.id));
const ARITHMETIC_MODES = new Set(BLEND_MODES.filter(m => m.arithmetic).map(m => m.id));
/**
 * The document modes, as Photoshop names them, with the numbers the Rust,
 * WebGL2 and WebGPU compositors know them by (8 to 16 are the raw arithmetic
 * and mask modes). Photoshop's Subtract and Divide have ids of their own
 * because the raw modes had the plain names first.
 */
export const DOCUMENT_MODE_NUMBERS = new Map<string, number>([
	['normal', 0], ['multiply', 1], ['screen', 2], ['overlay', 3], ['darken', 4], ['lighten', 5], ['difference', 6], ['exclusion', 7],
	['color burn', 17], ['linear burn', 18], ['darker color', 19], ['color dodge', 20], ['linear dodge', 21], ['lighter color', 22],
	['soft light', 23], ['hard light', 24], ['vivid light', 25], ['linear light', 26], ['pin light', 27], ['hard mix', 28],
	['photoshop-subtract', 29], ['photoshop-divide', 30], ['hue', 31], ['saturation', 32], ['color', 33], ['luminosity', 34],
	// 35 is taken: the GPU compositors mix pass-through groups with it.
	['gimp soft light', 36], ['gimp grain extract', 37], ['gimp grain merge', 38],
	['gimp hue', 39], ['gimp saturation', 40], ['gimp color', 41], ['gimp value', 42],
	['gimp luma darken', 43], ['gimp luma lighten', 44], ['gimp luminance', 45],
	['gimp lch hue', 46], ['gimp lch chroma', 47], ['gimp lch color', 48], ['gimp lch lightness', 49],
]);
/** Modes that choose or mix whole colors, not channels. */
const WHOLE_COLOR_MODES = new Set(['darker color', 'lighter color', 'hue', 'saturation', 'color', 'luminosity',
	'gimp hue', 'gimp saturation', 'gimp color', 'gimp value', 'gimp luma darken', 'gimp luma lighten', 'gimp luminance',
	'gimp lch hue', 'gimp lch chroma', 'gimp lch color', 'gimp lch lightness']);

/** Whether every compositor draws this document mode as it is meant. */
export function isDocumentBlendMode(mode: string): boolean { return DOCUMENT_MODE_NUMBERS.has(mode); }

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
		case 'normal': return src;
		default: return blendUnitValue(below / max, src / max, mode) * max;
	}
}

/**
 * The modes that brighten and darken by dividing or by halves, on the unit
 * range. They follow Photoshop, also where its rounding decides:
 * `blend_document_unit` in document.rs is the same, term for term.
 */
function blendUnitValue(b: number, s: number, mode: string): number {
	switch (mode) {
		case 'color burn': return b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s);
		case 'linear burn': return Math.max(0, b + s - 1);
		case 'color dodge': return b <= 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s));
		case 'linear dodge': return Math.min(1, b + s);
		case 'soft light': {
			if (s <= 0.5) { return b - (1 - 2 * s) * b * (1 - b); }
			const lifted = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
			return b + (2 * s - 1) * (lifted - b);
		}
		case 'hard light': return s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s);
		// Unlike Color Burn and Color Dodge, black and white of the layer win here.
		case 'vivid light': return s <= 0 ? 0 : s >= 1 ? 1
			: s <= 0.5 ? 1 - Math.min(1, (1 - b) / (2 * s)) : Math.min(1, b / (2 * (1 - s)));
		case 'linear light': return Math.max(0, Math.min(1, b + 2 * s - 1));
		case 'pin light': return s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1);
		// A sum of exactly one is white only over the lighter half.
		case 'hard mix': return b + s > 1 + 1e-5 || b + s >= 1 - 1e-5 && b > 0.5 ? 1 : 0;
		case 'photoshop-subtract': return Math.max(0, b - s);
		case 'photoshop-divide': return s <= 0 ? (b <= 0 ? 0 : 1) : Math.min(1, b / s);
		case 'gimp soft light': return (1 - b) * (b * s) + b * (1 - (1 - b) * (1 - s));
		case 'gimp grain extract': return Math.max(0, Math.min(1, b - s + 128 / 255));
		case 'gimp grain merge': return Math.max(0, Math.min(1, b + s - 128 / 255));
		default: return s;
	}
}

/** GIMP's division: nothing stays nothing, and no result is infinite. */
function safeDivide(a: number, b: number): number { return Math.abs(a) <= 1e-6 ? 0 : Math.max(-1e6, Math.min(1e6, a / b)); }

/** `blendUnitValue` with the formulas of `LayerCompositing.unclamped`; `blend_unclamped_unit` in document.rs is the same. */
function blendUnclampedUnit(b: number, s: number, mode: string): number {
	switch (mode) {
		case 'color burn': return 1 - safeDivide(1 - b, s);
		case 'linear burn': return b + s - 1;
		case 'color dodge': return safeDivide(b, 1 - s);
		case 'linear dodge': return b + s;
		case 'vivid light': return s <= 0.5 ? Math.max(0, 1 - safeDivide(1 - b, 2 * s)) : Math.min(1, safeDivide(b, 2 * (1 - s)));
		case 'linear light': return b + 2 * s - 1;
		case 'hard mix': return b + s < 1 ? 0 : 1;
		case 'photoshop-subtract': return b - s;
		case 'photoshop-divide': return safeDivide(b, s);
		case 'gimp grain extract': return b - s + 0.5;
		case 'gimp grain merge': return b + s - 0.5;
		default: return blendDocumentValue(b, s, mode);
	}
}

type Color = [number, number, number];

/** A color with its spread of channels set, darkest channel at zero. */
function withSaturation(color: Color, saturation: number): Color {
	const low = Math.min(color[0], color[1], color[2]), high = Math.max(color[0], color[1], color[2]);
	const scale = high > low ? saturation / (high - low) : 0;
	return [(color[0] - low) * scale, (color[1] - low) * scale, (color[2] - low) * scale];
}

function saturationOf(color: Color): number { return Math.max(color[0], color[1], color[2]) - Math.min(color[0], color[1], color[2]); }

/** `blend_document_color` in document.rs, term for term; values in the type range. */
export function blendDocumentColor(below: Color, src: Color, mode: string, typeMax = 1, unclamped = false): Color {
	const max = Number.isFinite(typeMax) && typeMax > 0 ? typeMax : 1;
	if (mode === 'darker color') { return documentLuminosity(src) < documentLuminosity(below) ? src : below; }
	if (mode === 'lighter color') { return documentLuminosity(src) > documentLuminosity(below) ? src : below; }
	const b: Color = [below[0] / max, below[1] / max, below[2] / max], s: Color = [src[0] / max, src[1] / max, src[2] / max];
	const result = mode.startsWith('gimp ') ? blendGimpColor(b, s, mode, unclamped)
		: mode === 'hue' ? withLuminosity(withSaturation(s, saturationOf(b)), documentLuminosity(b))
		: mode === 'saturation' ? withLuminosity(withSaturation(b, saturationOf(s)), documentLuminosity(b))
			: mode === 'color' ? withLuminosity(s, documentLuminosity(b)) : withLuminosity(b, documentLuminosity(s));
	return [result[0] * max, result[1] * max, result[2] * max];
}

function gimpLuminance(color: Color): number { return 0.2224884 * color[0] + 0.71690369 * color[1] + 0.06060791 * color[2]; }

/** A color stretched and moved, which keeps its hue. */
function scaled(color: Color, scale: number, offset: number): Color { return [color[0] * scale + offset, color[1] * scale + offset, color[2] * scale + offset]; }

/**
 * GIMP's modes that change one property of a color: `blend_gimp_color` in
 * document.rs, term for term. The LCh modes and Luminance take linear light.
 */
function blendGimpColor(b: Color, s: Color, mode: string, unclamped: boolean): Color {
	const bHigh = Math.max(b[0], b[1], b[2]), bLow = Math.min(b[0], b[1], b[2]), sHigh = Math.max(s[0], s[1], s[2]), sLow = Math.min(s[0], s[1], s[2]);
	switch (mode) {
		case 'gimp luma darken': return gimpLuminance(b) <= gimpLuminance(s) ? b : s;
		case 'gimp luma lighten': return gimpLuminance(b) >= gimpLuminance(s) ? b : s;
		case 'gimp luminance': return scaled(b, safeDivide(gimpLuminance(s), gimpLuminance(b)), 0);
		case 'gimp hue': {
			if (sHigh - sLow <= 1e-6) { return b; }
			const scale = (bHigh - bLow) / (sHigh - sLow);
			return scaled(s, scale, bHigh - sHigh * scale);
		}
		case 'gimp saturation': {
			const saturation = sHigh > 0 ? (sHigh - sLow) / sHigh : 0;
			// GIMP 2.8 takes gray for red.
			if (bHigh - bLow <= 1e-6) { return unclamped ? [bHigh, bHigh, bHigh] : [bHigh, bHigh * (1 - saturation), bHigh * (1 - saturation)]; }
			const scale = saturation * bHigh / (bHigh - bLow);
			return scaled(b, scale, (1 - scale) * bHigh);
		}
		case 'gimp value': return bHigh > 1e-6 ? scaled(b, sHigh / bHigh, 0) : [sHigh, sHigh, sHigh];
		case 'gimp color': {
			const bLight = (bHigh + bLow) / 2, sLight = (sHigh + sLow) / 2;
			if (sLight <= 1e-6 || 1 - sLight <= 1e-6) { return [bLight, bLight, bLight]; }
			const scale = Math.min(bLight, 1 - bLight) / Math.min(sLight, 1 - sLight);
			return scaled(s, scale, bLight - sLight * scale);
		}
	}
	const [bL, bA, bB] = linearToLab(b), [sL, sA, sB] = linearToLab(s);
	if (mode === 'gimp lch lightness') { return labToLinear([sL, bA, bB]); }
	if (mode === 'gimp lch color') { return labToLinear([bL, sA, sB]); }
	const bChroma = Math.sqrt(bA * bA + bB * bB), sChroma = Math.sqrt(sA * sA + sB * sB);
	if (mode === 'gimp lch hue') { return sChroma > 1e-3 ? labToLinear([bL, bChroma * sA / sChroma, bChroma * sB / sChroma]) : b; }
	return bChroma > 1e-3 ? labToLinear([bL, sChroma * bA / bChroma, sChroma * bB / bChroma]) : b;
}

/**
 * The third or fifth root by Newton's method, from above. `Math.cbrt` and
 * `Math.pow` differ between engines and from Rust's in the last bit.
 */
function rootOf(x: number, degree: 3 | 5): number {
	for (let y = Math.max(1, Math.sqrt(x)); ;) {
		const square = y * y, next = ((degree - 1) * y + x / (degree === 3 ? square : square * square)) / degree;
		if (!(next < y)) { return y; }
		y = next;
	}
}

/** Linear sRGB to CIE Lab with its D50 white, and back. */
function linearToLab(color: Color): Color {
	const [r, g, b] = color;
	const x = labCurve(0.4360747 / 0.96422 * r + 0.3850649 / 0.96422 * g + 0.1430804 / 0.96422 * b);
	const y = labCurve(0.2225045 * r + 0.7168786 * g + 0.0606169 * b);
	const z = labCurve(0.0139322 / 0.82521 * r + 0.0971045 / 0.82521 * g + 0.7141733 / 0.82521 * b);
	return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

function labToLinear(lab: Color): Color {
	const fy = (lab[0] + 16) / 116, x = 0.96422 * labCurveInverse(fy + lab[1] / 500), y = labCurveInverse(fy), z = 0.82521 * labCurveInverse(fy - lab[2] / 200);
	return [
		3.1338561 * x - 1.6168667 * y - 0.4906146 * z,
		-0.9787684 * x + 1.9161415 * y + 0.033454 * z,
		0.0719453 * x - 0.2289914 * y + 1.4052427 * z,
	];
}

function labCurve(v: number): number { return v > 216 / 24389 ? rootOf(v, 3) : (24389 / 27 * v + 16) / 116; }
function labCurveInverse(v: number): number { return v > 6 / 29 ? v * v * v : (116 * v - 16) * 27 / 24389; }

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
	return compositeBlended(below, src, blendDocumentValue(below, src, mode, typeMax), sourceAlpha, destinationAlpha, outputAlpha);
}

function compositeBlended(below: number, src: number, blended: number, sourceAlpha: number, destinationAlpha: number, outputAlpha: number): number {
	return ((1 - sourceAlpha) * destinationAlpha * below
		+ (1 - destinationAlpha) * sourceAlpha * src
		+ destinationAlpha * sourceAlpha * blended) / outputAlpha;
}

/** `compositeDocumentChannel` for one of `WHOLE_COLOR_MODES`; one invalid channel leaves no color to compare. */
function compositeWholeColor(data: Float32Array, at: number, src: Color, channels: number, mode: string, sourceAlpha: number, destinationAlpha: number, outputAlpha: number, typeMax: number): void {
	const single = channels < 3;
	const below: Color = [data[at], data[at + (single ? 0 : 1)], data[at + (single ? 0 : 2)]];
	const valid = below.every(Number.isFinite) && src.every(Number.isFinite);
	const blended = valid ? blendDocumentColor(below, src, mode, typeMax) : src;
	for (let channel = 0; channel < (single ? 1 : 3); channel++) {
		data[at + channel] = valid ? compositeBlended(below[channel], src[channel], blended[channel], sourceAlpha, destinationAlpha, outputAlpha) : NaN;
	}
}

const LIGHT_STEPS = 16384;
let lightTables: { decode: Float64Array; encode: Float64Array } | null = null;

/** sRGB to linear light and back, at `LIGHT_STEPS` + 1 even steps; also Rust's tables. */
function getLightTables(): { decode: Float64Array; encode: Float64Array } {
	return lightTables ??= {
		decode: Float64Array.from({ length: LIGHT_STEPS + 1 }, (_, i) => srgbToLinear(i / LIGHT_STEPS)),
		encode: Float64Array.from({ length: LIGHT_STEPS + 1 }, (_, i) => linearToSrgb(i / LIGHT_STEPS)),
	};
}

/** The curves beyond white, which only the unclamped formulas reach. */
function brightToLinear(v: number): number {
	const x = (v + 0.055) / 1.055, root = rootOf(x, 5);
	return x * x * root * root;
}
function brightToSrgb(v: number): number {
	const root = rootOf(v, 3);
	return 1.055 * root * Math.sqrt(Math.sqrt(root)) - 0.055;
}
function srgbToLinear(v: number): number { return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }
function linearToSrgb(v: number): number { return v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055; }

function lookUpLight(table: Float64Array, value: number): number {
	const position = value * LIGHT_STEPS, i = Math.min(LIGHT_STEPS - 1, Math.floor(position));
	return table[i] + (table[i + 1] - table[i]) * (position - i);
}

/**
 * Composite one source color as `compositingFlags` say; the alphas are above
 * zero and the output alpha is the union's or, with `keepsAlpha`, the
 * destination's. `blended_with_light` in exact.rs is the same, term for term.
 */
function compositeWithLight(data: Float32Array, at: number, channels: number, src: Color, mode: string, flags: number, sourceAlpha: number, destinationAlpha: number, typeMax: number): void {
	const single = channels < 3, count = single ? 1 : 3;
	const below: Color = [data[at], data[at + (single ? 0 : 1)], data[at + (single ? 0 : 2)]];
	if (!below.every(Number.isFinite) || !src.every(Number.isFinite)) {
		for (let channel = 0; channel < count; channel++) { data[at + channel] = NaN; }
		return;
	}
	const { decode, encode } = getLightTables(), unclamped = (flags & 16) !== 0, linearMix = (flags & 1) !== 0, linearBlend = (flags & 2) !== 0;
	const toLight = (v: number) => (v < 0 ? v / typeMax / 12.92 : v <= typeMax ? lookUpLight(decode, v / typeMax) : brightToLinear(v / typeMax)) * typeMax;
	const fromLight = (v: number) => (v < 0 ? v / typeMax * 12.92 : v <= typeMax ? lookUpLight(encode, v / typeMax) : brightToSrgb(v / typeMax)) * typeMax;
	const channel = (b: number, s: number) => unclamped ? blendUnclampedUnit(b / typeMax, s / typeMax, mode) * typeMax : blendDocumentValue(b, s, mode, typeMax);
	const blend = (b: Color, s: Color): Color => WHOLE_COLOR_MODES.has(mode) ? blendDocumentColor(b, s, mode, typeMax, unclamped)
		: [channel(b[0], s[0]), channel(b[1], s[1]), channel(b[2], s[2])];
	const lightBelow = below.map(toLight) as Color, lightSource = src.map(toLight) as Color;
	let blended = linearBlend ? blend(lightBelow, lightSource) : blend(below, src);
	if (linearBlend !== linearMix) { blended = blended.map(linearMix ? toLight : fromLight) as Color; }
	const under = linearMix ? lightBelow : below, over = linearMix ? lightSource : src;
	const outputAlpha = sourceAlpha + destinationAlpha * (1 - sourceAlpha);
	for (let channel = 0; channel < count; channel++) {
		const mixed = flags & 4
			? under[channel] * (1 - sourceAlpha) + blended[channel] * sourceAlpha
			: compositeBlended(under[channel], over[channel], blended[channel], sourceAlpha, destinationAlpha, outputAlpha);
		data[at + channel] = linearMix ? fromLight(mixed) : mixed;
	}
}

/** The share GIMP 2.8 gives a layer over an alpha below: `weight` is the layer's alpha with its opacity and masks, `alpha` without. */
function legacyWeight(weight: number, alpha: number, below: number): number {
	const shared = below < alpha ? weight / alpha * below : weight;
	return shared / (below + (1 - below) * shared);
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
	const source = layer.data!, maximum = layer.typeMax || outputTypeMax, valueScale = outputTypeMax / maximum, wholeColor = WHOLE_COLOR_MODES.has(mode);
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
		} else if (wholeColor) {
			compositeWholeColor(data, offset, [Number(source[offset]) * valueScale, Number(source[offset + 1]) * valueScale, Number(source[offset + 2]) * valueScale],
				4, mode, sourceAlpha, destinationAlpha, outputAlpha, outputTypeMax);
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
	const alpha = pixelAlphaAt(layer, base);
	if (!Number.isFinite(alpha)) { return NaN; }
	return Math.max(0, Math.min(1, alpha * coverage));
}

/** The alpha of the layer's sample at `base`, without opacity and masks. */
function pixelAlphaAt(layer: Layer, base: number): number {
	return layer.channels === 2 || layer.channels === 4 ? Number(layer.data![base + layer.channels - 1]) / (layer.typeMax || 255) : 1;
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

/** A composited stack and where it lies on the canvas. */
type PlacedSurface = { surface: CompositeResult; x: number; y: number };
type GroupSurfaceCacheEntry = PlacedSurface & { snapshots: LayerSnapshot[]; width: number; height: number };

/** Kept group and clipping surfaces may take this much; the ones used longest ago go first. */
const SURFACE_BUDGET_BYTES = 512 * 1024 * 1024;
const keptSurfaces: { owner: WeakRef<Layer>; cache: WeakMap<Layer, unknown>; bytes: number }[] = [];

/** Note the use of a cached surface, and drop others beyond the budget. */
function keepSurface(cache: WeakMap<Layer, unknown>, owner: Layer, bytes: number): void {
	let total = bytes;
	for (let index = keptSurfaces.length - 1; index >= 0; index--) {
		const kept = keptSurfaces[index], layer = kept.owner.deref();
		if (layer && !(layer === owner && kept.cache === cache) && total + kept.bytes <= SURFACE_BUDGET_BYTES) { total += kept.bytes; continue; }
		if (layer && layer !== owner) { kept.cache.delete(layer); }
		keptSurfaces.splice(index, 1);
	}
	keptSurfaces.push({ owner: new WeakRef(owner), cache, bytes });
}

const croppedCopies = new WeakMap<Layer, Layer>();

/**
 * Composite a stack on just the part of the canvas that `extent` covers.
 * RGBA only: other surfaces mark what is not covered with NaN, so they stay
 * canvas-sized. So do those that return to the stack in an arithmetic `mode`,
 * which counts transparent samples too.
 */
function compositeWithin(mode: string | undefined, extent: Layer[], stack: Layer[], canvasWidth: number, canvasHeight: number, compose: (layers: Layer[], width: number, height: number) => CompositeResult): PlacedSurface {
	const visible = (layer: Layer) => layer.visible !== false && (layer.opacity ?? 1) > 0 && !!layer.data;
	let left = canvasWidth, top = canvasHeight, right = 0, bottom = 0;
	for (const layer of extent.filter(visible)) {
		const x = Math.round(layer.offsetX ?? 0), y = Math.round(layer.offsetY ?? 0);
		left = Math.min(left, Math.max(0, x)); top = Math.min(top, Math.max(0, y));
		right = Math.max(right, Math.min(canvasWidth, x + layer.width)); bottom = Math.max(bottom, Math.min(canvasHeight, y + layer.height));
	}
	const width = right - left, height = bottom - top;
	if (width <= 0 || height <= 0 || width * height > 0.75 * canvasWidth * canvasHeight
		|| !DOCUMENT_MODE_NUMBERS.has(mode ?? 'normal') || compositeChannels(stack.filter(visible)) !== 4) {
		return { surface: compose(stack, canvasWidth, canvasHeight), x: 0, y: 0 };
	}
	const surface = compose(stack.map(layer => copyWith(layer, -left, -top, {}, croppedCopies)), width, height);
	return surface.channels === 4 ? { surface, x: left, y: top } : { surface: compose(stack, canvasWidth, canvasHeight), x: 0, y: 0 };
}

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
/** What a `mixesBackdrop` group was last composited from, by group. */
const backdropCache = new WeakMap<Layer, { snapshots: LayerSnapshot[]; backdrop: Layer; mixed?: { snapshots: LayerSnapshot[]; group: LayerSnapshot; layer: Layer } }>();

/** A finished RGBA surface as the only layer of a stack. */
function surfaceLayer(id: string | undefined, surface: CompositeResult): Layer {
	return {
		id, kind: 'raster', data: surface.data, width: surface.width, height: surface.height, channels: 4,
		isFloat: surface.isFloat, typeMax: surface.typeMax, offsetX: 0, offsetY: 0, opacity: 1, blendMode: 'normal', visible: true,
	};
}

/** Everything composited so far, or undefined if nothing is there or it holds no alpha. */
function backdropOf(group: Layer, output: Layer[], canvasWidth: number, canvasHeight: number): Layer | undefined {
	if (!output.some(layer => layer.visible !== false && (layer.opacity ?? 1) > 0 && layer.data)) { return undefined; }
	const snapshots = output.map(layer => takeLayerSnapshot(layer)), cached = backdropCache.get(group);
	if (cached && cached.backdrop.width === canvasWidth && cached.backdrop.height === canvasHeight && snapshotsMatch(cached.snapshots, snapshots)) {
		compositorCacheStats.groupHits++;
		return cached.backdrop;
	}
	compositorCacheStats.groupMisses++;
	const surface = compositeFlat(output, canvasWidth, canvasHeight);
	if (surface.channels !== 4) { return undefined; }
	const backdrop = surfaceLayer(group.id, surface);
	backdropCache.set(group, { snapshots, backdrop });
	keepSurface(backdropCache, group, 2 * surface.data.byteLength);
	return backdrop;
}

function mixedBackdrop(group: Layer, backdrop: Layer, onto: Layer[], canvasWidth: number, canvasHeight: number): Layer {
	const cached = backdropCache.get(group)!, snapshots = onto.map(layer => takeLayerSnapshot(layer)), own = takeLayerSnapshot(group);
	if (cached.mixed && snapshotsMatch(cached.mixed.snapshots, snapshots) && snapshotsMatch([cached.mixed.group], [own])) { return cached.mixed.layer; }
	const result = compositeFlat(onto, canvasWidth, canvasHeight);
	mixPassThrough(backdrop.data as Float32Array, result.data, group, canvasWidth, canvasHeight);
	const layer = surfaceLayer(group.id, result);
	cached.mixed = { snapshots, group: own, layer };
	return layer;
}

/**
 * Take a pass-through group's opacity and mask into account: `result`, the
 * group's children composited onto `backdrop`, becomes a mix of both. Colors
 * count by their alpha. Both are RGBA surfaces of the canvas.
 */
export function mixPassThrough(backdrop: Float32Array, result: Float32Array, group: Layer, canvasWidth: number, canvasHeight: number): void {
	const opacity = Math.max(0, Math.min(1, group.opacity ?? 1));
	for (let y = 0, at = 0; y < canvasHeight; y++) {
		for (let x = 0; x < canvasWidth; x++, at += 4) {
			const amount = opacity * rasterMaskFactor(group, x, y);
			if (amount >= 1) { continue; }
			const below = backdrop[at + 3] * (1 - amount), above = amount > 0 ? result[at + 3] * amount : 0, alpha = below + above;
			for (let channel = at; channel < at + 3; channel++) {
				result[channel] = alpha <= 0 ? 0 : ((below > 0 ? backdrop[channel] * below : 0) + (above > 0 ? result[channel] * above : 0)) / alpha;
			}
			result[at + 3] = alpha;
		}
	}
}

function materializeGroupSurfaces(layers: Layer[], canvasWidth: number, canvasHeight: number, parentId?: string, ancestors = new Set<string>(), below: Layer[] = []): Layer[] {
	const siblings = layers.filter(layer => (layer.parentId || undefined) === parentId);
	let output: Layer[] = [...below];
	for (let index = 0; index < siblings.length; index++) {
		const node = siblings[index];
		if (node.kind !== 'group') {
			if (node.data || (node.kind === 'adjustment' && node.adjustment)) { output.push(node); }
			continue;
		}
		const id = node.id || '';
		if (!id || ancestors.has(id)) { continue; }
		const nextAncestors = new Set(ancestors); nextAncestors.add(id);
		if (node.mixesBackdrop && node.visible !== false && (node.opacity ?? 1) > 0) {
			const backdrop = backdropOf(node, output, canvasWidth, canvasHeight);
			// Over nothing, passing through and being isolated are the same.
			if (backdrop) {
				const onto = materializeGroupSurfaces(layers, canvasWidth, canvasHeight, id, nextAncestors, [backdrop]);
				output = [mixedBackdrop(node, backdrop, onto, canvasWidth, canvasHeight)];
				continue;
			}
		}
		const children = materializeGroupSurfaces(layers, canvasWidth, canvasHeight, id, nextAncestors);
		const snapshots = children.map(child => takeLayerSnapshot(child));
		const cached = groupSurfaceCache.get(node);
		let placed: PlacedSurface;
		if (cached && cached.width === canvasWidth && cached.height === canvasHeight && snapshotsMatch(cached.snapshots, snapshots)) {
			compositorCacheStats.groupHits++;
			placed = cached;
		} else {
			compositorCacheStats.groupMisses++;
			placed = compositeWithin(node.blendMode, children, children, canvasWidth, canvasHeight, compositeFlat);
			groupSurfaceCache.set(node, { ...placed, snapshots, width: canvasWidth, height: canvasHeight });
		}
		const { surface } = placed;
		keepSurface(groupSurfaceCache, node, surface.data.byteLength);
		// A group with no visible pixel layer (empty, every child hidden, or
		// only layers clipped to a hidden one)
		// contributes nothing, and neither do the layers clipped to it. Its
		// surface has no colour channels to offer either: an empty composite is
		// a one-channel no-data image, which would turn an RGBA parent stack
		// into NaN. Drop the clipped followers with it, so none can attach to an
		// unrelated sibling below. (This depends only on the layer tree, never
		// on coverage, so row bands and regions decide it like the full canvas.)
		if (!children.some(child => child.visible !== false && (child.opacity ?? 1) > 0 && child.data && !child.clipped)) {
			while (siblings[index + 1]?.clipped) { index++; }
			continue;
		}
		output.push({
			...node,
			kind: 'raster',
			parentId: undefined,
			data: surface.data,
			width: surface.width,
			height: surface.height,
			channels: surface.channels,
			isFloat: surface.isFloat,
			typeMax: surface.typeMax,
			offsetX: Math.round(node.offsetX ?? 0) + placed.x,
			offsetY: Math.round(node.offsetY ?? 0) + placed.y,
			// The mask stays where it was; without a place it is the group's.
			rasterMask: node.rasterMask && { ...node.rasterMask, offsetX: node.rasterMask.offsetX ?? node.offsetX ?? 0, offsetY: node.rasterMask.offsetY ?? node.offsetY ?? 0 },
		});
	}
	return output;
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

type PreparedAdjustment = { kind: 'lut'; /** Red, green and blue, `size` entries each, in sample values. */ tables: Float32Array; size: number }
	| PreparedHue
	| { kind: 'direct'; value: LayerAdjustment; steps: number };
/** By adjustment object, with the settings each was prepared from: callers may edit one in place. */
const preparedAdjustmentCache = new WeakMap<object, { typeMax: number; settings: string; prepared: PreparedAdjustment }>();

function prepareAdjustment(adjustment: LayerAdjustment, typeMax: number): PreparedAdjustment {
	if (adjustment.type === 'hue/saturation') { return prepareHueAdjustment(adjustment); }
	const settings = JSON.stringify(adjustment), cached = preparedAdjustmentCache.get(adjustment);
	if (cached?.typeMax === typeMax && cached.settings === settings) { return cached.prepared; }
	const size = adjustmentTableSize(typeMax), tables = adjustmentTables(adjustment, size, typeMax);
	const prepared: PreparedAdjustment = tables ? { kind: 'lut', tables, size } : { kind: 'direct', value: adjustment, steps: sampleSteps(typeMax) };
	preparedAdjustmentCache.set(adjustment, { typeMax, settings, prepared });
	return prepared;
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

function sampleAdjustmentLut(tables: Float32Array, start: number, size: number, value: number, typeMax: number): number {
	const last = size - 1, position = Math.max(0, Math.min(last, value * last / typeMax));
	const low = Math.floor(position), high = Math.min(last, low + 1), fraction = position - low;
	return tables[start + low] + (tables[start + high] - tables[start + low]) * fraction;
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

/** The luminosity of Photoshop and of the PDF blend modes, on encoded values. */
function documentLuminosity([r, g, b]: [number, number, number]): number { return 0.3 * r + 0.59 * g + 0.11 * b; }

/** A color moved to a luminosity, desaturated as far as it leaves the range. */
function withLuminosity(color: [number, number, number], luminosity: number): [number, number, number] {
	const shift = luminosity - documentLuminosity(color);
	const [r, g, b] = color.map(value => value + shift), low = Math.min(r, g, b), high = Math.max(r, g, b);
	const scale = Math.min(1, low < 0 ? luminosity / (luminosity - low) : 1, high > 1 ? (1 - luminosity) / (high - luminosity) : 1);
	return [r, g, b].map(value => clampUnit(luminosity + (value - luminosity) * scale)) as [number, number, number];
}

function applyDirectAdjustment({ value: adjustment, steps }: Extract<PreparedAdjustment, { kind: 'direct' }>, red: number, green: number, blue: number): [number, number, number] {
	let r = red, g = green, b = blue;
	const luminance = () => 0.2126 * r + 0.7152 * g + 0.0722 * b;
	if (adjustment.type === 'channel mixer') {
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
		// The gray is the darkest channel plus the saturated part, weighted by
		// the two sliders between which the hue lies.
		const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
		const sliders = [adjustment.reds ?? 40, adjustment.yellows ?? 60, adjustment.greens ?? 40, adjustment.cyans ?? 60, adjustment.blues ?? 20, adjustment.magentas ?? 80];
		const sextant = delta ? ((max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4) + 6) % 6 : 0;
		const low = Math.floor(sextant), weight = sliders[low] + (sliders[(low + 1) % 6] - sliders[low]) * (sextant - low);
		const gray = clampUnit(min + delta * weight / 100);
		if (adjustment.useTint && adjustment.tintColor) {
			const { tintColor } = adjustment;
			return withLuminosity([tintColor.r / 255, tintColor.g / 255, tintColor.b / 255], gray);
		}
		r = g = b = gray;
	} else if (adjustment.type === 'threshold') {
		const gray = Math.floor(documentLuminosity([r, g, b]) * steps + 0.5) / steps;
		r = g = b = gray * 255 + 1e-3 >= (adjustment.level ?? 128) ? 1 : 0;
	} else if (adjustment.type === 'posterize') {
		const levels = Math.max(2, Math.min(255, Math.round(adjustment.levels ?? 4)));
		const quantize = adjustment.formula === 'gimp'
			? (value: number) => Math.floor(clampUnit(value) * (levels - 1) + 0.5) / (levels - 1)
			: (value: number) => Math.floor(Math.floor(clampUnit(value) * steps + 0.5) / (steps + 1) * levels + 1e-3) / (levels - 1);
		r = quantize(r); g = quantize(g); b = quantize(b);
	} else if (adjustment.type === 'gradient map') { [r, g, b] = sampleGradient(adjustment.stops, clampUnit(luminance()), adjustment.reverse); }
	return [clampUnit(r), clampUnit(g), clampUnit(b)];
}

function applyAdjustmentPixel(data: Float32Array, index: number, channels: number, prepared: PreparedAdjustment, typeMax: number, amount: number): void {
	const colorChannels = channels === 4 ? 3 : channels;
	if (prepared.kind === 'lut') {
		for (let channel = 0; channel < colorChannels; channel++) {
			const original = data[index + channel], adjusted = sampleAdjustmentLut(prepared.tables, Math.min(channel, 2) * prepared.size, prepared.size, original, typeMax);
			data[index + channel] = original + (adjusted - original) * amount;
		}
		return;
	}
	if (prepared.kind === 'direct') {
		if (colorChannels >= 3) {
			const originalRed = data[index], originalGreen = data[index + 1], originalBlue = data[index + 2];
			const adjusted = applyDirectAdjustment(prepared, originalRed / typeMax, originalGreen / typeMax, originalBlue / typeMax);
			data[index] = originalRed + (adjusted[0] * typeMax - originalRed) * amount;
			data[index + 1] = originalGreen + (adjusted[1] * typeMax - originalGreen) * amount;
			data[index + 2] = originalBlue + (adjusted[2] * typeMax - originalBlue) * amount;
		}
		return;
	}
	if (colorChannels >= 3) {
		// rgbToHsl, the band adjustments and hslToRgb, inlined over locals so a
		// pixel allocates nothing. `Hue::apply` in exact.rs repeats this term for term.
		const originalRed = data[index], originalGreen = data[index + 1], originalBlue = data[index + 2];
		const { colorize, master, bands } = prepared;
		let r = originalRed / typeMax, g = originalGreen / typeMax, b = originalBlue / typeMax;
		const veil = colorize || !master ? 0 : master.lightnessStep;
		if (veil > 0) { r = r * (1 - veil) + veil; g = g * (1 - veil) + veil; b = b * (1 - veil) + veil; }
		else if (veil < 0) { r = r * (1 + veil); g = g * (1 + veil); b = b * (1 + veil); }
		const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
		let hue = 0;
		let lightness = (max + min) / 2;
		if (delta) { hue = 60 * (max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4); }
		let saturation = delta ? delta / (1 - Math.abs(2 * lightness - 1)) : 0;
		hue = (hue + 360) % 360;
		if (colorize) {
			hue = colorize.hue;
			saturation = colorize.saturation;
			const shift = colorize.delta;
			lightness = shift < 0 ? lightness * (1 + shift) : lightness + (1 - lightness) * shift;
		} else {
			let turn = 0, light = 0, vivid = 0;
			for (let bandIndex = 0; bandIndex < bands.length; bandIndex++) {
				const band = bands[bandIndex];
				const weight = preparedBandWeight(hue, band);
				if (weight <= 0) { continue; }
				turn += band.hue * weight;
				light = Math.max(-1, Math.min(1, light + band.lightnessStep * weight));
				const step = band.saturationStep * weight;
				vivid = vivid > 0 && step > 0 ? vivid + step - vivid * step : Math.max(-1, Math.min(1, vivid + step));
			}
			if (light !== 0) {
				// The lightness of a color range works on HSV: up removes
				// saturation, down darkens in proportion to it.
				let value = lightness + saturation * Math.min(lightness, 1 - lightness);
				let purity = value > 0 ? 2 * (1 - lightness / value) : 0;
				if (light > 0) { purity = purity * (1 - light); }
				else {
					value = value * (1 + light * purity);
					const inverse = 1 / (purity + 1e-3), divisor = -light - inverse + 1e-3;
					purity = divisor === 0 ? 1 : clampUnit(1 + (inverse - 1) / divisor);
				}
				lightness = value * (1 - purity / 2);
				const room = Math.min(lightness, 1 - lightness);
				saturation = room > 0 ? (value - lightness) / room : 0;
			}
			const base = master ? master.saturationStep : 0;
			saturation = clampUnit(base > 0 ? saturation / (1 - base + 0.01) : saturation * (1 + base));
			saturation = clampUnit(vivid > 0 ? saturation / (1 - vivid + 0.01) : saturation * (1 + vivid));
			lightness = clampUnit(lightness);
			hue = (((hue + turn + (master ? master.hue : 0)) % 360) + 360) % 360;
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
	compositing: LayerCompositing | undefined;
	mask: Layer['rasterMask']; maskData: ArrayLike<number> | undefined;
};

type ClippingSurfaceCacheEntry = GroupSurfaceCacheEntry;
const clippingSurfaceCache = new WeakMap<Layer, ClippingSurfaceCacheEntry>();

function takeLayerSnapshot(layer: Layer, clippingBase = false): LayerSnapshot {
	return {
		id: layer.id, data: layer.data, adjustment: layer.adjustment, visible: clippingBase ? true : layer.visible, opacity: clippingBase ? 1 : layer.opacity,
		blendMode: clippingBase ? 'normal' : layer.blendMode, offsetX: layer.offsetX, offsetY: layer.offsetY, clipped: clippingBase ? false : layer.clipped,
		width: layer.width, height: layer.height, channels: layer.channels, isFloat: layer.isFloat, typeMax: layer.typeMax,
		maskCondition: layer.maskCondition, compositing: clippingBase ? undefined : layer.compositing,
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
			|| a.maskCondition !== b.maskCondition || a.compositing !== b.compositing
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
		if (!layers.slice(index + 1, end).some(layer => layer.visible !== false && (layer.opacity ?? 1) > 0)) { output.push(base); index = end; continue; }
		const stack = layers.slice(index, end), snapshots = stack.map((layer, stackIndex) => takeLayerSnapshot(layer, stackIndex === 0));
		const cached = clippingSurfaceCache.get(base);
		let placed: PlacedSurface;
		if (cached && cached.width === canvasWidth && cached.height === canvasHeight && snapshotsMatch(cached.snapshots, snapshots)) {
			compositorCacheStats.clippingHits++;
			placed = cached;
		} else {
			compositorCacheStats.clippingMisses++;
			const internalBase: Layer = { ...base, visible: true, opacity: 1, blendMode: 'normal', compositing: undefined, clipped: false };
			// The clipped layers show only where the base is.
			placed = compositeWithin(base.blendMode, [internalBase], [internalBase, ...stack.slice(1)], canvasWidth, canvasHeight, compositePrepared);
			clippingSurfaceCache.set(base, { ...placed, snapshots, width: canvasWidth, height: canvasHeight });
		}
		const { surface } = placed;
		keepSurface(clippingSurfaceCache, base, surface.data.byteLength);
		output.push({
			...base,
			data: surface.data,
			width: surface.width,
			height: surface.height,
			channels: surface.channels,
			isFloat: surface.isFloat,
			typeMax: surface.typeMax,
			offsetX: placed.x,
			offsetY: placed.y,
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
	add_normal_u16(source: Uint16Array, width: number, height: number, offsetX: number, offsetY: number, opacity: number, valueScale: number, alphaDivisor: number): void;
	add_document_u8(source: ArrayLike<number>, mode: number, opacity: number, maximum: number, valueScale: number): void;
	add_document_f32(source: Float32Array, mode: number, opacity: number, maximum: number, valueScale: number): void;
	add_document_u16(source: Uint16Array, mode: number, opacity: number, maximum: number, valueScale: number): void;
	clip_to_u8(source: ArrayLike<number>, width: number, height: number, offsetX: number, offsetY: number, coverage: number, alphaDivisor: number): void;
	clip_to_f32(source: Float32Array, width: number, height: number, offsetX: number, offsetY: number, coverage: number, alphaDivisor: number): void;
	add_blended_u8(source: ArrayLike<number>, width: number, height: number, offsetX: number, offsetY: number, mode: number, opacity: number, valueScale: number, alphaDivisor: number, clipped: boolean): void;
	add_blended_f32(source: Float32Array, width: number, height: number, offsetX: number, offsetY: number, mode: number, opacity: number, valueScale: number, alphaDivisor: number, clipped: boolean): void;
	add_blended_u16(source: Uint16Array, width: number, height: number, offsetX: number, offsetY: number, mode: number, opacity: number, valueScale: number, alphaDivisor: number, clipped: boolean): void;
	set_mask(data: ArrayLike<number>, width: number, height: number, channels: number, typeMax: number, offsetX: number, offsetY: number, invert: boolean): void;
	clear_mask(): void;
	clear_clip(): void;
	has_clip(): boolean;
	apply_lut(tables: Float32Array, opacity: number, clipped: boolean): void;
	apply_hue(parameters: Float64Array, opacity: number, clipped: boolean): void;
	finish(): void;
	/** `compositingFlags` for the next blended layers, and the light tables they need. */
	set_compositing(flags: number, decode: Float64Array, encode: Float64Array): void;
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

/**
 * `compositePrepared`'s steps for `ExactRgbaComposite`, or null when a layer
 * needs a path it does not have: arithmetic and mask modes, other channel
 * counts or sample types, masks that are not bytes, and the direct adjustments.
 */
const NO_TABLES = { decode: new Float64Array(), encode: new Float64Array() };

function planExactRgba(visibleLayers: Layer[], canvasWidth: number, canvasHeight: number, outputTypeMax: number): ((target: ExactRgbaComposite) => void)[] | null {
	const steps: ((target: ExactRgbaComposite) => void)[] = [];
	for (let layerIndex = 0; layerIndex < visibleLayers.length; layerIndex++) {
		const layer = visibleLayers[layerIndex];
		const mask = layer.rasterMask;
		if (mask) {
			const { data: maskData, width: maskWidth, height: maskHeight } = mask, channels = Math.max(1, mask.channels ?? 1);
			if (!(maskData instanceof Uint8Array || maskData instanceof Uint8ClampedArray) || maskData.length < maskWidth * maskHeight * channels) { return null; }
			const maskX = Math.round(mask.offsetX ?? layer.offsetX ?? 0), maskY = Math.round(mask.offsetY ?? layer.offsetY ?? 0);
			steps.push(target => target.set_mask(maskData, maskWidth, maskHeight, channels, mask.typeMax || 255, maskX, maskY, !!mask.invert));
		} else if (visibleLayers[layerIndex - 1]?.rasterMask) {
			steps.push(target => target.clear_mask());
		}
		const offsetX = Math.round(layer.offsetX ?? 0);
		const offsetY = Math.round(layer.offsetY ?? 0);
		const opacity = Math.max(0, Math.min(1, layer.opacity ?? 1));
		const mode = BLEND_MODE_IDS.has(layer.blendMode ?? 'normal') ? (layer.blendMode ?? 'normal') : 'normal';
		const clipped = !!layer.clipped;
		if (layer.kind === 'adjustment' && layer.adjustment) {
			const prepared = prepareAdjustment(layer.adjustment, outputTypeMax);
			let apply: (target: ExactRgbaComposite) => void;
			if (prepared.kind === 'lut') {
				const { tables } = prepared;
				apply = target => target.apply_lut(tables, opacity, clipped);
			} else if (prepared.kind === 'hue') {
				const parameters = packHueAdjustment(prepared);
				apply = target => target.apply_hue(parameters, opacity, clipped);
			} else { return null; }
			// A clipped layer without a clipping base is skipped; adjustments
			// never become a clipping base themselves.
			steps.push(target => { if (!clipped || target.has_clip()) { apply(target); } });
			continue;
		}
		const data = layer.data;
		const bytes = data instanceof Uint8Array || data instanceof Uint8ClampedArray;
		if (!(bytes || data instanceof Float32Array || data instanceof Uint16Array) || layer.channels !== 4
			|| data.length !== layer.width * layer.height * 4) { return null; }
		const { width, height } = layer;
		const flags = compositingFlags(layer.compositing), plain = !mask && !clipped && !flags;
		if (mode === 'normal' && plain) {
			const valueScale = outputTypeMax / (layer.typeMax || outputTypeMax), alphaDivisor = layer.typeMax || 255;
			steps.push(bytes
				? target => target.add_normal_u8(data, width, height, offsetX, offsetY, opacity, valueScale, alphaDivisor)
				: data instanceof Uint16Array ? target => target.add_normal_u16(data, width, height, offsetX, offsetY, opacity, valueScale, alphaDivisor)
				: target => target.add_normal_f32(data as Float32Array, width, height, offsetX, offsetY, opacity, valueScale, alphaDivisor));
		} else if (plain && DOCUMENT_MODE_NUMBERS.has(mode) && offsetX === 0 && offsetY === 0 && width === canvasWidth && height === canvasHeight) {
			const maximum = layer.typeMax || outputTypeMax, valueScale = outputTypeMax / maximum, modeId = DOCUMENT_MODE_NUMBERS.get(mode)!;
			steps.push(bytes
				? target => target.add_document_u8(data, modeId, opacity, maximum, valueScale)
				: data instanceof Uint16Array ? target => target.add_document_u16(data, modeId, opacity, maximum, valueScale)
				: target => target.add_document_f32(data as Float32Array, modeId, opacity, maximum, valueScale));
		} else if (DOCUMENT_MODE_NUMBERS.has(mode)) {
			const valueScale = outputTypeMax / (layer.typeMax || outputTypeMax), alphaDivisor = layer.typeMax || 255, modeId = DOCUMENT_MODE_NUMBERS.get(mode)!;
			steps.push(target => {
				if (clipped && !target.has_clip()) { return; }
				const { decode, encode } = flags ? getLightTables() : NO_TABLES;
				target.set_compositing(flags, decode, encode);
				if (bytes) { target.add_blended_u8(data, width, height, offsetX, offsetY, modeId, opacity, valueScale, alphaDivisor, clipped); }
				else if (data instanceof Uint16Array) { target.add_blended_u16(data, width, height, offsetX, offsetY, modeId, opacity, valueScale, alphaDivisor, clipped); }
				else { target.add_blended_f32(data as Float32Array, width, height, offsetX, offsetY, modeId, opacity, valueScale, alphaDivisor, clipped); }
			});
		} else { return null; }
		// Layers clipped to the same base share its surface.
		if (clipped) { continue; }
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
		const documentBlend = DOCUMENT_MODE_NUMBERS.has(mode);
		const isMask = mode === 'mask', wholeColor = WHOLE_COLOR_MODES.has(mode);
		const xStart = Math.max(0, offsetX), yStart = Math.max(0, offsetY);
		const xEnd = Math.min(canvasWidth, offsetX + layer.width), yEnd = Math.min(canvasHeight, offsetY + layer.height);
		const clipSurface = layer.clipped ? clippingBase : null, flags = compositingFlags(layer.compositing);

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
		if (mode === 'normal' && !layer.rasterMask && !layer.clipped && !flags) {
			coveredCount = compositeNormalLayerFast(layer, data, covered, outChannels, canvasWidth, xStart, yStart, xEnd, yEnd, offsetX, offsetY, opacity, coveredCount, outputTypeMax);
		} else if (documentBlend && outChannels === 4 && layer.channels === 4 && !layer.rasterMask && !layer.clipped && !flags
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
					let sourceAlpha = ownAlpha * clippedAlpha;
					if (sourceAlpha <= 0) { continue; }
					const destinationAlpha = covered[pixel];
					if (!destinationAlpha && flags & 4) { continue; }
					if (flags & 8) { sourceAlpha = legacyWeight(sourceAlpha, pixelAlphaAt(layer, (ly * layer.width + lx) * layer.channels), destinationAlpha); }
					const outputAlpha = flags & 4 ? destinationAlpha : sourceAlpha + destinationAlpha * (1 - sourceAlpha);
					const colorChannels = outChannels === 4 ? 3 : outChannels;
					const second = colorChannels < 3 ? 0 : 1;
					if (flags && destinationAlpha > 0) {
						compositeWithLight(data, di, outChannels, [src[0], src[second], src[2 * second]], mode, flags, sourceAlpha, destinationAlpha, outputTypeMax);
					} else if (wholeColor && destinationAlpha > 0) {
						compositeWholeColor(data, di, [src[0], src[second], src[2 * second]], outChannels, mode, sourceAlpha, destinationAlpha, outputAlpha, outputTypeMax);
					} else for (let c = 0; c < colorChannels; c++) {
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
 * Whether a pass-through group acts on what lies below it. Clipping across the
 * group boundary makes it an isolated group, as in Photoshop.
 */
function passesThrough(group: Layer, next: Layer | undefined, children: Layer[] | undefined): boolean {
	return isPassThroughGroup(group) && (group.blendMode || 'normal') === 'normal'
		&& group.visible !== false && !group.clipped && !next?.clipped && !children?.[0]?.clipped;
}

/** With Normal layers alone, an isolated group gives the same result for less work. */
function dependsOnBackdrop(child: Layer): boolean {
	return !child.clipped && (child.kind === 'adjustment' || !!child.mixesBackdrop || (child.blendMode || 'normal') !== 'normal');
}

const passThroughCopies = new WeakMap<Layer, Layer>();

/**
 * A changed copy of a layer. The same object comes back while the layer lives,
 * so group and clipping surface caches (keyed by layer object) keep hitting,
 * and it follows edits, which change the layer in place.
 */
function copyWith(layer: Layer, dx: number, dy: number, changes: Partial<Layer>, copies = passThroughCopies): Layer {
	const mask = layer.rasterMask, previous = copies.get(layer);
	let rasterMask: Layer['rasterMask'] = mask && {
		...mask, offsetX: (mask.offsetX ?? layer.offsetX ?? 0) + dx, offsetY: (mask.offsetY ?? layer.offsetY ?? 0) + dy,
	};
	const last = previous?.rasterMask;
	if (rasterMask && last && Object.entries({ ...last, ...rasterMask }).every(([key, value]) => last[key as keyof typeof last] === value)) { rasterMask = last; }
	const copy = { ...layer, offsetX: (layer.offsetX || 0) + dx, offsetY: (layer.offsetY || 0) + dy, rasterMask, ...changes };
	if (previous) { return Object.assign(previous, copy); }
	copies.set(layer, copy);
	return copy;
}

function moveIntoParent(layer: Layer, parentId: string | undefined, dx: number, dy: number): Layer {
	return (layer.parentId || undefined) === parentId && !dx && !dy ? layer : copyWith(layer, dx, dy, { parentId, mixesBackdrop: false });
}

/**
 * Replace every opaque pass-through group by its children, re-parented in its
 * place: their blend modes and adjustments then act on everything below the
 * group, as they do in the source application. A group with partial opacity or
 * a mask stays and is marked `mixesBackdrop`, if that makes a difference.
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
			if (expandable && passesThrough(node, siblings[index + 1], childrenOf.get(id))) {
				const childX = dx + (node.offsetX || 0), childY = dy + (node.offsetY || 0);
				if ((node.opacity ?? 1) >= 1 && !node.rasterMask) {
					visit(id, targetParent, childX, childY, nextAncestors);
					continue;
				}
				const at = output.length;
				// Its offset moves its children and mask, not the mixed surface.
				output.push(copyWith(node, dx, dy, { parentId: targetParent, offsetX: 0, offsetY: 0, mixesBackdrop: true }));
				visit(id, id, childX, childY, nextAncestors);
				if (output.slice(at + 1).some(child => child.parentId === id && dependsOnBackdrop(child))) { continue; }
				output.length = at;
				output.push(moveIntoParent(node, targetParent, dx, dy));
				visit(id, id, 0, 0, nextAncestors);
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
