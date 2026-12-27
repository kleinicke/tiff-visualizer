/**
 * The mathematics of layer adjustments, shared by every compositor.
 *
 * An adjustment that maps each channel on its own (levels, curves,
 * brightness/contrast, exposure, invert) becomes three lookup tables here, so
 * the TypeScript, Rust, WebGL2 and WebGPU compositors only sample tables. The
 * adjustments that mix channels are described by one parameter layout, listed
 * at `directAdjustment`, which those compositors evaluate per pixel.
 *
 * The formulas follow what Photoshop stores in its own composites. The modern
 * brightness/contrast curve, the legacy one, the exposure exponent and the
 * order of the hue/saturation steps come from the measurements in psd-tools
 * (https://github.com/psd-tools/psd-tools, MIT, Copyright (c) 2019 Kota Yamaguchi).
 */
import type { AdjustmentChannel, GradientStop, LayerAdjustment } from './layer-compositor.js';

type CurvePoint = { input: number; output: number };
type HueAdjustment = Extract<LayerAdjustment, { type: 'hue/saturation' }>;
type DirectAdjustment = Extract<LayerAdjustment, { type: 'channel mixer' | 'color balance' | 'black & white' | 'threshold' | 'posterize' | 'gradient map' }>;

function clamp(value: number, low: number, high: number): number { return Math.max(low, Math.min(high, value)); }

/**
 * A natural cubic spline through the control points, as Photoshop draws its
 * curves: 0..255 to 0..255, constant beyond the first and last point.
 */
export function curveThroughPoints(channel: CurvePoint[]): (input: number) => number {
	const points = channel.filter(point => Number.isFinite(point.input) && Number.isFinite(point.output)).sort((a, b) => a.input - b.input)
		.filter((point, index, all) => index === 0 || point.input !== all[index - 1].input);
	const count = points.length;
	if (!count) { return input => input; }
	// Second derivatives: a tridiagonal system, zero at both ends.
	const bend = new Float64Array(count), upper = new Float64Array(count);
	for (let index = 1; index < count - 1; index++) {
		const before = points[index].input - points[index - 1].input, after = points[index + 1].input - points[index].input;
		const slopes = (points[index + 1].output - points[index].output) / after - (points[index].output - points[index - 1].output) / before;
		const pivot = 2 * (before + after) - before * upper[index - 1];
		upper[index] = after / pivot;
		bend[index] = (6 * slopes - before * bend[index - 1]) / pivot;
	}
	for (let index = count - 2; index > 0; index--) { bend[index] -= upper[index] * bend[index + 1]; }
	return input => {
		if (input <= points[0].input) { return clamp(points[0].output, 0, 255); }
		if (input >= points[count - 1].input) { return clamp(points[count - 1].output, 0, 255); }
		let index = 1;
		while (input > points[index].input) { index++; }
		const low = points[index - 1], high = points[index], span = high.input - low.input;
		const right = (input - low.input) / span, left = 1 - right;
		return clamp(left * low.output + right * high.output
			+ ((left ** 3 - left) * bend[index - 1] + (right ** 3 - right) * bend[index]) * span * span / 6, 0, 255);
	};
}

/** One value of `curveThroughPoints`, for callers that need only a few. */
export function evaluateCurvePoints(channel: CurvePoint[], input: number): number {
	return curveThroughPoints(channel)(input);
}

type UnitCurve = (value: number) => number;

function channelCurve(channel: AdjustmentChannel | undefined): UnitCurve | null {
	if (!channel) { return null; }
	if (Array.isArray(channel)) {
		const curve = curveThroughPoints(channel);
		return value => curve(value * 255) / 255;
	}
	const low = channel.shadowInput ?? 0, high = channel.highlightInput ?? 255;
	const gamma = clamp(channel.midtoneInput ?? 1, 0.01, 9.99);
	const outputLow = channel.shadowOutput ?? 0, outputHigh = channel.highlightOutput ?? 255;
	return value => {
		const normalized = clamp((value * 255 - low) / Math.max(1e-6, high - low), 0, 1);
		return (outputLow + Math.pow(normalized, 1 / gamma) * (outputHigh - outputLow)) / 255;
	};
}

function gimpBrightnessContrast(brightness: number, contrast: number): UnitCurve {
	const shift = brightness / 200, slant = Math.tan((clamp(contrast / 100, -1, 1) + 1) * Math.PI / 4);
	return value => {
		const shifted = shift < 0 ? value * (1 + shift) : value + (1 - value) * shift;
		return clamp((shifted - 0.5) * slant + 0.5, 0, 1);
	};
}

/** A line through middle gray, the only form before Photoshop CS3. */
function legacyBrightnessContrast(brightness: number, contrast: number): UnitCurve {
	const shift = brightness / 255, pivot = 127 / 255;
	return contrast > 0
		? value => clamp((value + shift - pivot) * 100 / Math.max(1e-6, 100 - contrast) + pivot, 0, 1)
		: value => clamp((value - pivot) * (100 + contrast) / 100 + pivot + shift, 0, 1);
}

/** Photoshop's present form: a contrast spline and a brightness bend at 45 degrees to it. */
function brightnessContrast(brightness: number, contrast: number): UnitCurve {
	const amount = brightness / 150, size = 1025;
	const contrastCurve = curveThroughPoints([
		{ input: 0, output: 0 }, { input: 63, output: 63 - contrast / 4 },
		{ input: 191, output: 191 + contrast / 4 }, { input: 255, output: 255 },
	]);
	const strength = Math.abs(amount);
	const inputs = new Float64Array(size), outputs = new Float64Array(size);
	for (let index = 0; index < size; index++) {
		const t = index / (size - 1);
		const bend = 0.5 * (strength * (1.65 * t ** 0.35 - t ** 10) + (1 - strength) * (1.96 * t ** 0.4 + t ** 4) + t ** 1.25);
		const shift = amount * t * (1 - t) * bend;
		inputs[index] = t - shift;
		outputs[index] = contrastCurve(t * 255) / 255 + shift;
	}
	return value => {
		let low = 0, high = size - 1;
		while (high - low > 1) { const middle = (low + high) >> 1; if (inputs[middle] <= value) { low = middle; } else { high = middle; } }
		const part = clamp((value - inputs[low]) / Math.max(1e-12, inputs[high] - inputs[low]), 0, 1);
		return clamp(outputs[low] + (outputs[high] - outputs[low]) * part, 0, 1);
	};
}

/** The exponent Photoshop's exposure works with, near that of sRGB. */
const EXPOSURE_ENCODING = 2.2;

function sharedCurve(adjustment: LayerAdjustment): UnitCurve | null {
	if (adjustment.type === 'invert') { return value => 1 - value; }
	if (adjustment.type === 'brightness/contrast') {
		const brightness = adjustment.brightness || 0, contrast = adjustment.contrast || 0;
		return adjustment.formula === 'gimp' ? gimpBrightnessContrast(brightness, contrast)
			: adjustment.useLegacy ? legacyBrightnessContrast(brightness, contrast) : brightnessContrast(brightness, contrast);
	}
	if (adjustment.type === 'exposure') {
		const multiplier = 2 ** (adjustment.exposure || 0), offset = adjustment.offset || 0;
		const exponent = 1 / clamp(adjustment.gamma ?? 1, 0.01, 9.99) / EXPOSURE_ENCODING;
		return value => clamp(value ** EXPOSURE_ENCODING * multiplier + offset, 0, 1) ** exponent;
	}
	return null;
}

/** Entries per channel: every 8-bit value, or enough for a smooth 16-bit or float ramp. */
export function adjustmentTableSize(typeMax: number): number { return typeMax === 255 ? 256 : 4096; }

/**
 * Tables for red, green and blue, one after the other, over the unit range and
 * scaled to `outputMax`; null for an adjustment that is not per channel. The
 * channels' own curves run before the one they share.
 */
export function adjustmentTables(adjustment: LayerAdjustment, size: number, outputMax = 1): Float32Array | null {
	const layered = adjustment.type === 'levels' || adjustment.type === 'curves';
	const shared = layered ? channelCurve(adjustment.rgb) : sharedCurve(adjustment);
	if (!layered && !shared) { return null; }
	const tables = new Float32Array(size * 3);
	(['red', 'green', 'blue'] as const).forEach((name, channel) => {
		const own = layered ? channelCurve(adjustment[name]) : null;
		for (let index = 0; index < size; index++) {
			let value = index / (size - 1);
			if (own) { value = own(value); }
			if (shared) { value = shared(value); }
			tables[channel * size + index] = value * outputMax;
		}
	});
	return tables;
}

/** A gradient map as tables for red, green and blue over the unit range. */
export function gradientTables(source: GradientStop[] | undefined, reverse: boolean | undefined, size = 256): Float32Array {
	const stops = (source?.length ? source : [{ position: 0, color: { r: 0, g: 0, b: 0 } }, { position: 1, color: { r: 255, g: 255, b: 255 } }])
		.map(stop => ({ ...stop, position: clamp(stop.position, 0, 1) })).sort((a, b) => a.position - b.position);
	const tables = new Float32Array(size * 3);
	for (let index = 0; index < size; index++) {
		const position = reverse ? 1 - index / (size - 1) : index / (size - 1);
		let above = stops.findIndex(stop => position <= stop.position);
		if (above < 0) { above = stops.length - 1; }
		const high = stops[above], low = position >= high.position ? high : stops[Math.max(0, above - 1)];
		const amount = low === high ? 0 : (position - low.position) / Math.max(1e-6, high.position - low.position);
		(['r', 'g', 'b'] as const).forEach((name, channel) => {
			tables[channel * size + index] = (low.color[name] + (high.color[name] - low.color[name]) * amount) / 255;
		});
	}
	return tables;
}

/**
 * The adjustments that mix channels, as an operation and its numbers:
 *
 * | operation | numbers |
 * | --- | --- |
 * | 5 channel mixer | monochrome?, then red, green, blue and gray as four percentages each (red, green, blue, constant) |
 * | 6 color balance | shadows, midtones and highlights as three percentages each, preserve luminosity? |
 * | 7 black & white | red, yellow, green, cyan, blue and magenta percentages, tint?, tint red, green, blue (0..1) |
 * | 8 threshold | level (0..255), highest sample value |
 * | 9 posterize | levels, highest sample value, round to the nearest level? |
 * | 10 gradient map | `gradientTables` with 256 entries |
 */
export function directAdjustment(adjustment: DirectAdjustment, typeMax: number): { operation: number; parameters: Float32Array } {
	const mixer = (channel: Record<string, number> | undefined, fallback: Record<string, number>) => {
		const value = channel || fallback;
		return [value.red ?? 0, value.green ?? 0, value.blue ?? 0, value.constant ?? 0];
	};
	const balance = (value: Record<string, number> | undefined) => [value?.cyanRed || 0, value?.magentaGreen || 0, value?.yellowBlue || 0];
	switch (adjustment.type) {
		case 'channel mixer':
			return {
				operation: 5,
				parameters: new Float32Array([
					adjustment.monochrome ? 1 : 0,
					...mixer(adjustment.red, { red: 100 }), ...mixer(adjustment.green, { green: 100 }),
					...mixer(adjustment.blue, { blue: 100 }), ...mixer(adjustment.gray, { red: 40, green: 40, blue: 20 }),
				]),
			};
		case 'color balance':
			return {
				operation: 6,
				parameters: new Float32Array([
					...balance(adjustment.shadows), ...balance(adjustment.midtones), ...balance(adjustment.highlights),
					adjustment.preserveLuminosity ? 1 : 0,
				]),
			};
		case 'black & white': {
			const tint = adjustment.useTint ? adjustment.tintColor : undefined;
			return {
				operation: 7,
				parameters: new Float32Array([
					adjustment.reds ?? 40, adjustment.yellows ?? 60, adjustment.greens ?? 40,
					adjustment.cyans ?? 60, adjustment.blues ?? 20, adjustment.magentas ?? 80,
					tint ? 1 : 0, (tint?.r ?? 0) / 255, (tint?.g ?? 0) / 255, (tint?.b ?? 0) / 255,
				]),
			};
		}
		case 'threshold':
			return { operation: 8, parameters: new Float32Array([adjustment.level ?? 128, sampleSteps(typeMax)]) };
		case 'posterize':
			return { operation: 9, parameters: new Float32Array([adjustment.levels ?? 4, sampleSteps(typeMax), adjustment.formula === 'gimp' ? 1 : 0]) };
		case 'gradient map':
			return { operation: 10, parameters: gradientTables(adjustment.stops, adjustment.reverse) };
	}
}

/**
 * The integer range the step functions round to first. Photoshop works on
 * integers, and a sample that opacity left between two of them must not decide
 * a step by a rounding error.
 */
export function sampleSteps(typeMax: number): number { return typeMax === 255 ? 255 : 65535; }

/** One hue/saturation band, with everything that does not depend on the pixel resolved up front. */
export type PreparedHueBand = {
	hue: number; saturationStep: number; lightnessStep: number;
	center: number;
	/** Whether a..d edges are configured (normalized to ascend); otherwise the default band around `center`. */
	configured: boolean;
	a: number; b: number; c: number; d: number;
};
export type PreparedHue = {
	kind: 'hue';
	colorize: { hue: number; saturation: number; delta: number } | null;
	master: PreparedHueBand | null;
	bands: PreparedHueBand[];
};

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

export function prepareHueAdjustment(adjustment: HueAdjustment): PreparedHue {
	const colorize = adjustment.colorize && adjustment.colorizeEnabled !== false
		? {
			hue: (adjustment.colorize.hue + 360) % 360,
			saturation: clamp(adjustment.colorize.saturation / 100, 0, 1),
			delta: clamp(adjustment.colorize.lightness / 100, -1, 1),
		}
		: null;
	const ranges: [keyof HueAdjustment, number][] = [['reds', 0], ['yellows', 60], ['greens', 120], ['cyans', 180], ['blues', 240], ['magentas', 300]];
	const bands: PreparedHueBand[] = [];
	for (const [name, center] of ranges) {
		const band = prepareHueBand(adjustment[name] as Record<string, number> | undefined, center);
		// A band without a change costs time for every pixel and does nothing.
		if (band && (band.hue || band.saturationStep || band.lightnessStep)) { bands.push(band); }
	}
	return { kind: 'hue', colorize, master: prepareHueBand(adjustment.master, 0), bands };
}

/** `PreparedHue` as the flat numbers that Rust's `Hue::read` takes. */
export function packHueAdjustment(prepared: PreparedHue): Float64Array {
	const { colorize, master, bands } = prepared;
	const pack = (band: PreparedHueBand | null) => band
		? [band.hue, band.saturationStep, band.lightnessStep, band.center, band.configured ? 1 : 0, band.a, band.b, band.c, band.d]
		: [0, 0, 0, 0, 0, 0, 0, 0, 0];
	return Float64Array.from([
		colorize ? 1 : 0, colorize?.hue ?? 0, colorize?.saturation ?? 0, colorize?.delta ?? 0,
		master ? 1 : 0, ...pack(master), ...bands.flatMap(pack),
	]);
}
