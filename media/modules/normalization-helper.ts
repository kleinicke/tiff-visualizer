"use strict";

import { finiteRange, rgbaByteRange } from './finite-range.js';
import { PerfTrace } from './perf-trace.js';
import { LABEL_COLORMAP } from './colormap-choices.js';
import { getColormapLut, labelColorIndex } from './colormaps.js';
import { demosaicPlane, extractViewWithStats, shouldDebayer } from './debayer.js';
import type { ImageSettings } from './settings-manager.js';
import { getWasmModuleSync } from './tiff-wasm-wrapper.js';
import type { CanvasBands, RenderOptions } from './types.js';

/** Convert unsigned RGB samples into the depth code used by the RGB24 shader. */
export function packRgb24(r: number, g: number, b: number, sixteenBit: boolean): number {
    if (sixteenBit) {
        return (Math.round(r / 257) << 16) | (Math.round(g / 257) << 8) | Math.round(b / 257);
    }
    return (r << 16) | (g << 8) | b;
}

/** Float carriers store byte-valued RGB depth channels, including signed
 * and wide integer sources. Match the WebGL clamp and rounding rules. */
export function packFloatRgb24(r: number, g: number, b: number): number {
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) { return NaN; }
    return packRgb24(Math.round(Math.max(0, Math.min(255, r))),
        Math.round(Math.max(0, Math.min(255, g))), Math.round(Math.max(0, Math.min(255, b))), false);
}

type ByteSamples = Uint8Array | Uint8ClampedArray;

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/**
 * Byte samples the table renderer below can take: a real 8-bit carrier (so
 * every sample is a finite integer in 0..255) holding all the pixels, with no
 * nodata sentinel, whose test spans the channels of a pixel. Returns null for
 * anything else, which keeps the general per-pixel loops.
 */
function byteSamples(data: ArrayLike<number>, pixels: number, channels: number, nodataValue: number): ByteSamples | null {
    if (!LITTLE_ENDIAN || !Number.isNaN(nodataValue)) { return null; }
    if (channels !== 1 && channels !== 3 && channels !== 4) { return null; }
    if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) { return null; }
    return data.length >= pixels * channels ? data : null;
}

/**
 * Render 8-bit samples whose output bytes depend on one input byte each.
 *
 * The general loops spend most of their time re-deciding the channel layout
 * and testing every sample for NaN and nodata, none of which can vary for a
 * byte carrier: 67 megapixels of RGBA took 315-700 ms there and 150 ms here.
 * `color` and `alpha` hold what those loops would store for each of the 256
 * sample values, so the pixels are the same by construction.
 */
function renderByteTables(data: ByteSamples, width: number, height: number, channels: number,
    color: ArrayLike<number>, alpha: ArrayLike<number> | null, target?: ImageData): ImageData {
    const pixels = width * height;
    const out = target?.data ?? new Uint8ClampedArray(pixels * 4);
    const out32 = new Uint32Array(out.buffer);
    // One word per sample value and channel position, so a pixel is three or
    // four lookups and one store.
    const red = new Uint32Array(256), green = new Uint32Array(256), blue = new Uint32Array(256), cover = new Uint32Array(256);
    for (let value = 0; value < 256; value++) {
        const c = color[value] & 255;
        red[value] = c;
        green[value] = c << 8;
        blue[value] = c << 16;
        cover[value] = ((alpha ? alpha[value] : 255) << 24) >>> 0;
    }
    const opaque = 0xff000000;
    if (channels === 1) {
        const gray = new Uint32Array(256);
        for (let value = 0; value < 256; value++) { gray[value] = (opaque | red[value] | green[value] | blue[value]) >>> 0; }
        for (let i = 0; i < pixels; i++) { out32[i] = gray[data[i]]; }
    } else if (channels === 3) {
        for (let i = 0, s = 0; i < pixels; i++, s += 3) {
            out32[i] = (opaque | red[data[s]] | green[data[s + 1]] | blue[data[s + 2]]) >>> 0;
        }
    } else if (data.byteOffset % 4 === 0) {
        const words = new Uint32Array(data.buffer, data.byteOffset, pixels);
        for (let i = 0; i < pixels; i++) {
            const word = words[i];
            out32[i] = (red[word & 255] | green[(word >>> 8) & 255] | blue[(word >>> 16) & 255] | cover[word >>> 24]) >>> 0;
        }
    } else {
        for (let i = 0, s = 0; i < pixels; i++, s += 4) {
            out32[i] = (red[data[s]] | green[data[s + 1]] | blue[data[s + 2]] | cover[data[s + 3]]) >>> 0;
        }
    }
    return target ?? new ImageData(out, width, height);
}

/** What the general loops store for an alpha sample, for each sample value. */
function byteAlphaTable(alphaFromExtraSample: boolean, alphaScale: number): Uint8ClampedArray {
    const table = new Uint8ClampedArray(256);
    for (let value = 0; value < 256; value++) { table[value] = alphaFromExtraSample ? Math.round(value * alphaScale) : 255; }
    return table;
}

/** The 16-bit counterpart of `byteSamples`: a real Uint16Array carrier. */
function wordSamples(data: ArrayLike<number>, pixels: number, channels: number, nodataValue: number): Uint16Array | null {
    if (!LITTLE_ENDIAN || !Number.isNaN(nodataValue)) { return null; }
    if (channels !== 1 && channels !== 3 && channels !== 4) { return null; }
    if (!(data instanceof Uint16Array)) { return null; }
    return data.length >= pixels * channels ? data : null;
}

/**
 * Render 16-bit samples through one table entry per sample value, like
 * `renderByteTables`. A colour setting the WebGL renderer declines (a
 * colormap on RGB) drew a 25-megapixel RGB16 PNG through the general loop in
 * ~190 ms; the tables take ~45 ms. `color` and `alpha` are built from the
 * general loops' expressions and stored in a Uint8ClampedArray, as the loops
 * store them, so the pixels are identical by construction. A separate
 * function keeps the byte loops monomorphic.
 */
function renderWordTables(data: Uint16Array, width: number, height: number, channels: number,
    color: Uint8Array | Uint8ClampedArray, alpha: Uint8Array | Uint8ClampedArray | null, target?: ImageData): ImageData {
    const pixels = width * height;
    const out = target?.data ?? new Uint8ClampedArray(pixels * 4);
    const out32 = new Uint32Array(out.buffer);
    const opaque = 0xff000000;
    if (channels === 1) {
        // Replicate one byte into the R, G and B fields.
        for (let i = 0; i < pixels; i++) {
            out32[i] = (opaque | color[data[i]] * 0x010101) >>> 0;
        }
    } else if (channels === 3) {
        for (let i = 0, s = 0; i < pixels; i++, s += 3) {
            out32[i] = (opaque | color[data[s]] | (color[data[s + 1]] << 8) | (color[data[s + 2]] << 16)) >>> 0;
        }
    } else if (alpha) {
        for (let i = 0, s = 0; i < pixels; i++, s += 4) {
            out32[i] = (color[data[s]] | (color[data[s + 1]] << 8) | (color[data[s + 2]] << 16) | (alpha[data[s + 3]] << 24)) >>> 0;
        }
    } else {
        for (let i = 0, s = 0; i < pixels; i++, s += 4) {
            out32[i] = (opaque | color[data[s]] | (color[data[s + 1]] << 8) | (color[data[s + 2]] << 16)) >>> 0;
        }
    }
    return target ?? new ImageData(out, width, height);
}

/** What the 16-bit general loops store for an alpha sample, per sample value;
 * null when they store 255 for every value. */
function wordAlphaTable(alphaFromExtraSample: boolean, alphaScale: number): Uint8ClampedArray | null {
    if (!alphaFromExtraSample) { return null; }
    const table = new Uint8ClampedArray(65536);
    for (let value = 0; value < 65536; value++) { table[value] = Math.round(value * alphaScale); }
    return table;
}

/**
 * Helper class for normalization, gamma, and brightness corrections.
 * Centralizes logic for range calculation and LUT generation.
 */
export class NormalizationHelper {
    /**
     * Calculate the normalization range (min/max) based on settings and stats.
     * @param settings - Image settings
     * @param stats - Image statistics {min, max}
     * @param typeMax - Maximum value for the data type (e.g., 255, 65535, or 1.0 for float)
     * @param isFloat - Whether the image data is floating point
     * @param typeMin - Minimum value for the source numeric domain
     * @returns Calculated min/max range
     */
    static getNormalizationRange(settings: ImageSettings, stats: { min: number, max: number } | null | undefined, typeMax: number, isFloat = false, typeMin = 0): { min: number, max: number } {
        let normMin: number, normMax: number;

        if (settings.normalization && settings.normalization.autoNormalize) {
            // Auto-normalize: use stats
            // Fallback to 0-typeMax if stats are missing/invalid
            normMin = (stats && Number.isFinite(stats.min)) ? stats.min : typeMin;
            normMax = (stats && Number.isFinite(stats.max)) ? stats.max : typeMax;
        } else if (settings.normalization && settings.normalization.gammaMode) {
            // Gamma mode: use full range of the type
            normMin = typeMin;
            normMax = typeMax;
        } else if (settings.normalization && (settings.normalization.min !== undefined && settings.normalization.max !== undefined)) {
            // Manual mode: use user-specified range
            normMin = settings.normalization.min;
            normMax = settings.normalization.max;

            // If normalized float mode is enabled for integer images, scale up the range
            // (User provides 0.0-1.0, we map to 0-typeMax)
            if (settings.normalizedFloatMode && !isFloat) {
                const typeRange = typeMax - typeMin;
                normMin = typeMin + normMin * typeRange;
                normMax = typeMin + normMax * typeRange;
            }
        } else {
            // Default fallback (usually behaves like gamma mode)
            normMin = typeMin;
            normMax = typeMax;
        }

        return { min: normMin, max: normMax };
    }

    /**
     * Whether rendering needs exact data min/max for the current settings.
     * Manual range and gamma-mode renders can use their configured/full range
     * without scanning the image first.
     * @param settings
     */
    static needsStats(settings: ImageSettings): boolean {
        return !settings.normalization?.gammaMode && settings.normalization?.autoNormalize !== false;
    }

    /**
     * Apply gamma and brightness corrections to a normalized value (0-1).
     * @param normalized - Value in range 0-1
     * @param settings - Settings object with gamma and brightness
     * @returns Corrected value (may be outside [0,1])
     */
    static applyGammaAndBrightness(normalized: number, settings: ImageSettings): number {
        const gammaIn = settings.gamma?.in ?? 1.0;
        const gammaOut = settings.gamma?.out ?? 1.0;
        const exposureStops = settings.brightness?.offset ?? 0;

        // Apply input gamma (linearize)
        let linear = Math.pow(normalized, gammaIn);

        // Apply exposure (brightness)
        linear *= Math.pow(2, exposureStops);

        // Apply output gamma (encode)
        const output = Math.pow(linear, 1.0 / gammaOut);

        return output;
    }

    /**
     * Generate a lookup table for gamma and brightness corrections.
     * @param settings - Settings object
     * @param bitDepth - Bit depth (8 or 16)
     * @param maxValue - Maximum input value (255 or 65535)
     * @param normMin - Normalization minimum
     * @param normMax - Normalization maximum
     * @returns LUT array mapping input values to output 0-255
     */
    static generateLut(settings: ImageSettings, bitDepth: number, maxValue: number, normMin: number, normMax: number): Uint8Array {
        const perfStart = performance.now();
        const lutSize = maxValue + 1;
        const lut = new Uint8Array(lutSize);
        const range = normMax - normMin;
        const invRange = range > 0 ? 1.0 / range : 0;

        for (let i = 0; i < lutSize; i++) {
            // Map input value to normalized float range
            const value = i;
            let normalized = (value - normMin) * invRange;

            // Apply gamma and brightness
            normalized = this.applyGammaAndBrightness(normalized, settings);

            // Clamp and convert to 0-255
            const output = Math.round(Math.max(0, Math.min(1, normalized)) * 255);
            lut[i] = output;
        }

        console.log(`[LUT] ${bitDepth}-bit LUT generation took ${(performance.now() - perfStart).toFixed(2)}ms`);
        return lut;
    }

    /**
     * Check if the transformation is identity (no effective gamma/brightness changes).
     * Identity occurs when gammaIn === gammaOut (they cancel out) and brightness is 0.
     * This is because (value^gammaIn)^(1/gammaOut) = value when gammaIn === gammaOut.
     * @param settings - Settings object
     * @returns True if identity transformation
     */
    static isIdentityTransformation(settings: ImageSettings): boolean {
        const gammaIn = settings.gamma?.in ?? 1.0;
        const gammaOut = settings.gamma?.out ?? 1.0;
        const exposureStops = settings.brightness?.offset ?? 0;

        // Identity when gammaIn equals gammaOut (they cancel) and no brightness adjustment
        return Math.abs(gammaIn - gammaOut) < 0.001 &&
            Math.abs(exposureStops) < 0.001;
    }

    /**
     * Calculate the effective input range that maps to the visible output range (0-1).
     * Values outside this range will be clipped to 0 or 1.
     * This allows skipping expensive calculations for clipped pixels.
     *
     * @param settings - Image settings
     * @param normMin - Normalization minimum
     * @param normMax - Normalization maximum
     * @returns Effective input range
     */
    static getEffectiveVisualizationRange(settings: ImageSettings, normMin: number, normMax: number): { min: number, max: number } {
        const gammaIn = settings.gamma?.in ?? 1.0;
        const gammaOut = settings.gamma?.out ?? 1.0;
        const exposureStops = settings.brightness?.offset ?? 0;
        const range = normMax - normMin;

        // If identity transform, effective range is just the normalization range
        if (this.isIdentityTransformation(settings)) {
            return { min: normMin, max: normMax };
        }

        // We want to find input values V such that:
        // Output(V) = 0  =>  V_min
        // Output(V) = 1  =>  V_max

        // The forward transform is:
        // 1. normalized = (V - normMin) / range
        // 2. linear = normalized ^ gammaIn
        // 3. exposed = linear * 2^exposure
        // 4. output = exposed ^ (1/gammaOut)

        // Reversing for Output = 0:
        // 0 = exposed ^ (1/gammaOut) => exposed = 0
        // 0 = linear * 2^exposure => linear = 0
        // 0 = normalized ^ gammaIn => normalized = 0
        // 0 = (V - normMin) / range => V = normMin
        // So V_min is always normMin (unless we have negative exposure/gamma weirdness, but usually 0 maps to 0)
        const vMin = normMin;

        // Reversing for Output = 1:
        // 1 = exposed ^ (1/gammaOut) => exposed = 1
        // 1 = linear * 2^exposure => linear = 1 / 2^exposure = 2^(-exposure)
        // linear = normalized ^ gammaIn => normalized = linear ^ (1/gammaIn)
        // normalized = (2^(-exposure)) ^ (1/gammaIn)
        // V = normalized * range + normMin

        const exposureFactor = Math.pow(2, exposureStops);
        // If exposure is very high, we see very dark things. If exposure is low, we only see bright things.

        // Let's trace back from Output=1
        // exposed = 1
        // linear = 1 / exposureFactor
        const linearThreshold = 1.0 / exposureFactor;

        // normalized = linearThreshold ^ (1/gammaIn)
        const normalizedThreshold = Math.pow(linearThreshold, 1.0 / gammaIn);

        // V = normalizedThreshold * range + normMin
        const vMax = normalizedThreshold * range + normMin;

        return { min: vMin, max: vMax };
    }
}

/**
 * Centralized statistics calculator for image data.
 * Eliminates duplication across processors.
 */
export class ImageStatsCalculator {
    /**
     * Calculate min/max statistics for float data.
     * @param data - Image data
     * @param width - Image width
     * @param height - Image height
     * @param channels - Number of channels
     * @returns Statistics
     */
    static calculateFloatStats(data: Float32Array | Uint8Array | Uint16Array, width: number, height: number, channels: number): { min: number, max: number } {
        const perfStart = performance.now();

        let minVal = Infinity;
        let maxVal = -Infinity;

        const len = width * height;
        if (channels === 1 || channels === 3) {
            const values = data.length === len * channels ? data : data.subarray(0, len * channels);
            const range = finiteRange(values, undefined, getWasmModuleSync()?.scalarRange);
            minVal = range.min;
            maxVal = range.max;
        } else {
            // channels === 2 is gray+alpha: scan only the gray sample (channel
            // 0), not the alpha channel, so alpha values don't skew the data
            // range used for normalization. channels >= 3 scans the first 3
            // (RGB, ignoring any alpha/extra samples beyond that).
            const scanChannels = channels === 2 ? 1 : Math.min(channels, 3);
            for (let i = 0; i < len; i++) {
                const base = i * channels;
                for (let c = 0; c < scanChannels; c++) {
                    const val = data[base + c];
                    if (val === val && val !== Infinity && val !== -Infinity) {
                        if (val < minVal) minVal = val;
                        if (val > maxVal) maxVal = val;
                    }
                }
            }
        }

        console.log(`[Stats] Float stats calculation took ${(performance.now() - perfStart).toFixed(2)}ms`);
        PerfTrace.mark('stats');
        return { min: minVal, max: maxVal };
    }

    /**
     * Calculate min/max statistics for integer data.
     * @param data - Image data
     * @param width - Image width
     * @param height - Image height
     * @param channels - Number of channels
     * @returns Statistics
     */
    static calculateIntegerStats(data: Uint8Array | Uint8ClampedArray | Uint16Array | Float32Array, width: number, height: number, channels: number, rgbAs24Bit = false): { min: number, max: number } {
        let minVal = Infinity;
        let maxVal = -Infinity;

        const len = width * height;
        if (rgbAs24Bit && channels >= 3) {
            const sixteenBit = data instanceof Uint16Array;
            const floats = data instanceof Float32Array;
            for (let i = 0; i < len; i++) {
                const idx = i * channels;
                const val24 = floats ? packFloatRgb24(data[idx], data[idx + 1], data[idx + 2])
                    : packRgb24(data[idx], data[idx + 1], data[idx + 2], sixteenBit);
                if (val24 < minVal) minVal = val24;
                if (val24 > maxVal) maxVal = val24;
            }
        } else if ((channels === 1 || channels === 3) && data.length === len * channels &&
            (data instanceof Uint16Array || data instanceof Uint8Array || data instanceof Uint8ClampedArray)) {
            const range = finiteRange(data, undefined, getWasmModuleSync()?.scalarRange);
            minVal = range.min;
            maxVal = range.max;
        } else if (channels === 4 && data.length >= len * 4 && (data instanceof Uint8Array || data instanceof Uint8ClampedArray)) {
            // RGBA bytes (PNG/JPEG/WebP readbacks): the colour samples only, as below.
            const range = rgbaByteRange(data, len);
            minVal = range.min;
            maxVal = range.max;
        } else if (channels === 1) {
            for (let i = 0; i < len; i++) {
                const val = data[i];
                if (val < minVal) minVal = val;
                if (val > maxVal) maxVal = val;
            }
        } else {
            // See calculateFloatStats: channels === 2 is gray+alpha, scan only
            // the gray sample so alpha doesn't skew the normalization range.
            const scanChannels = channels === 2 ? 1 : Math.min(channels, 3);
            for (let i = 0; i < len; i++) {
                const base = i * channels;
                for (let c = 0; c < scanChannels; c++) {
                    const val = data[base + c];
                    if (val < minVal) minVal = val;
                    if (val > maxVal) maxVal = val;
                }
            }
        }

        PerfTrace.mark('stats');
        return { min: minVal, max: maxVal };
    }

    /**
     * On-demand extended statistics (mean/std/valid & non-finite counts) for
     * the Metadata panel. Not part of the hot render path — computed once
     * when the panel is opened, using the same first-3-channels scan
     * convention as calculateFloatStats/calculateIntegerStats above.
     */
    static calculateExtendedStats(data: ArrayLike<number>, width: number, height: number, channels: number, rgbeScales?: Float32Array): { min: number, max: number, mean: number, std: number, validCount: number, nonFiniteCount: number, totalCount: number } {
        let minVal = Infinity;
        let maxVal = -Infinity;
        let sum = 0;
        let sumSq = 0;
        let validCount = 0;
        let nonFiniteCount = 0;

        const len = width * height;
        // channels === 2 is gray+alpha: scan only the gray sample (channel 0).
        const scanChannels = (channels === 1 || channels === 2) ? 1 : Math.min(channels, 3);
        // Packed RGBE holds three mantissas and their shared exponent per pixel.
        const stride = rgbeScales ? 4 : channels;
        for (let i = 0; i < len; i++) {
            const base = i * stride;
            const scale = rgbeScales ? rgbeScales[data[base + 3]] : 1;
            for (let c = 0; c < scanChannels; c++) {
                const val = data[base + c] * scale;
                if (Number.isFinite(val)) {
                    if (val < minVal) minVal = val;
                    if (val > maxVal) maxVal = val;
                    sum += val;
                    sumSq += val * val;
                    validCount++;
                } else {
                    nonFiniteCount++;
                }
            }
        }

        const mean = validCount > 0 ? sum / validCount : NaN;
        const variance = validCount > 0 ? Math.max(0, sumSq / validCount - mean * mean) : NaN;
        return {
            min: validCount > 0 ? minVal : NaN,
            max: validCount > 0 ? maxVal : NaN,
            mean,
            std: Math.sqrt(variance),
            validCount,
            nonFiniteCount,
            totalCount: len * scanChannels
        };
    }
}

/**
 * Centralized image renderer for all data types (uint8, uint16, float32).
 * Handles normalization, gamma/brightness correction, and NaN handling.
 */
export class ImageRenderer {
    /**
     * Build the histogram payload consumed by HistogramOverlay from a histogram
     * collected during a render pass.
     * @private
     */
    static _finishSingleChannelRenderHistogram(hist: Uint32Array, nanCount: number, valueRange: { min: number, max: number, isFloat: boolean }, original: { min: number, max: number, sum: number, count: number }): any {
        const histG = new Uint32Array(hist);
        const histB = new Uint32Array(hist);
        const histLum = new Uint32Array(hist);
        const calculateBinStats = (h: Uint32Array) => {
            let minBin = 0, maxBin = 255, sum = 0, count = 0;
            for (let i = 0; i < 256; i++) {
                if (h[i] > 0) {
                    if (count === 0) minBin = i;
                    maxBin = i;
                    sum += i * h[i];
                    count += h[i];
                }
            }
            return { minBin, maxBin, meanBin: count > 0 ? sum / count : 0, total: count };
        };
        const binStats = calculateBinStats(hist);
        const mean = original.count > 0 ? original.sum / original.count : 0;
        const min = original.count > 0 ? original.min : 0;
        const max = original.count > 0 ? original.max : 0;
        return {
            histogramData: {
                r: hist,
                g: histG,
                b: histB,
                luminance: histLum,
                nanCount,
                stats: {
                    r: binStats,
                    g: binStats,
                    b: binStats,
                    luminance: binStats
                }
            },
            originalStats: {
                r: { min, max, mean, total: original.count },
                g: { min, max, mean, total: original.count },
                b: { min, max, mean, total: original.count }
            },
            valueRange
        };
    }

    /**
     * Render typed array to ImageData with normalization and corrections.
     * @param data - Image data
     * @param width - Image width
     * @param height - Image height
     * @param channels - Number of channels (1, 3, or 4)
     * @param isFloat - Whether data is floating point (float16 or float32)
     * @param stats - Image statistics
     * @param settings - Normalization/gamma/brightness settings
     * @param options - Additional options
     * @returns Rendered image data
     */
    static render(data: Uint8Array | Uint16Array | Float32Array | ArrayLike<number>, width: number, height: number, channels: number, isFloat: boolean, stats: { min: number, max: number } | null | undefined, settings: ImageSettings, options: RenderOptions = {}): ImageData {
        const perfStart = performance.now();

        // Debayer a CFA mosaic before anything else. This is a non-destructive
        // view transform on the same footing as displayColormap: the caller's
        // plane is never modified, and the demosaiced buffer is cached so that
        // gamma/brightness/normalization changes do not re-run interpolation.
        // Only single-channel data qualifies (see shouldDebayer), so enabling
        // the mode cannot corrupt an already-demosaiced image.
        if (shouldDebayer(settings?.debayer, channels)) {
            const debayer = settings.debayer!;
            const demosaiced = demosaicPlane(data, width, height, debayer);
            // While only display settings change, the demosaic, its sliced view
            // and the view's stats all come from the debayer cache.
            const view = extractViewWithStats(demosaiced, debayer.view,
                (sliced, viewChannels) => ImageStatsCalculator.calculateFloatStats(sliced, width, height, viewChannels));
            data = view.data;
            channels = view.channels;
            // Demosaic always emits float, and black/white levelling rescales
            // into 0..1 -- so the incoming stats and typeMax no longer describe
            // this buffer and must be recomputed.
            isFloat = true;
            if (debayer.whiteLevel > debayer.blackLevel) {
                options = { ...options, typeMax: 1.0, typeMin: 0 };
            }
            stats = view.stats;
        }

        const result = this._renderInternal(data, width, height, channels, isFloat, stats, settings, options);
        if (options.collectHistogram && options.renderHistogramResult?.valueRange) {
            options.renderHistogramResult.valueRange.isFloat = isFloat;
        }

        // Apply a display colormap (pseudocolor) to single-channel images. This is
        // a non-destructive render-time step: the grayscale intensity already
        // written by the render paths is used as the colormap index. NaN pixels
        // (rendered as nanColor) are left untouched. Applied before flipY since
        // flipping only reorders rows. Works for every format and for layers,
        // because they all funnel through this method.
        if (channels === 1 && settings && settings.displayColormap && settings.displayColormap !== 'none') {
            this._applyDisplayColormap(result, data, isFloat, settings.displayColormap, options.nodataValue);
        }

        if (options.flipY) {
            const flipped = this._flipY(result);
            console.log(`[Render] Total render time: ${(performance.now() - perfStart).toFixed(2)}ms (with flip)`);
            PerfTrace.mark('render');
            return flipped;
        }
        console.log(`[Render] Total render time: ${(performance.now() - perfStart).toFixed(2)}ms`);
        PerfTrace.mark('render');
        return result;
    }

    // A zoom can draw dozens of strips with the same transfer function.
    // Keep only the last table, keyed by values because settings mutate in place.
    private static lastLut?: { key: string, values: Uint8Array };

    static displayLut(settings: ImageSettings, bits: number, max: number, low: number, high: number) {
        const key = [bits, max, low, high, settings.gamma?.in ?? 1, settings.gamma?.out ?? 1,
            settings.brightness?.offset ?? 0].join('/');
        if (this.lastLut?.key === key) { return this.lastLut.values; }
        const values = NormalizationHelper.generateLut(settings, bits, max, low, high);
        this.lastLut = { key, values };
        return values;
    }

    /** Apply exposure through the input range and gamma through the table.
     * The histogram and CPU renderer must quantize the same way. */
    static floatDisplayLut(settings: ImageSettings, min: number, max: number) {
        const { min: low, max: high } = NormalizationHelper.getEffectiveVisualizationRange(settings, min, max);
        const lutSettings = { ...settings, brightness: { ...settings.brightness, offset: 0 } };
        return {
            lut: this.displayLut(lutSettings, 16, 65535, 0, 65535),
            low, scale: high > low ? 65535 / (high - low) : 0,
        };
    }

    /** RGB24 is one unsigned depth value, regardless of the source carrier. */
    static _renderRgb24(data: ArrayLike<number>, width: number, height: number, channels: number,
        min: number, max: number, options: RenderOptions, gamma?: ImageSettings): ImageData {
        const out = new Uint8ClampedArray(width * height * 4);
        const invalid = options.nanColor || { r: 255, g: 0, b: 255 };
        const alpha = (invalid as { a?: number }).a ?? 255;
        const nodata = options.nodataValue ?? NaN;
        const invRange = max > min ? 1 / (max - min) : 0;
        const sixteenBit = options.uint16Samples || data instanceof Uint16Array;
        const floats = !sixteenBit && !(data instanceof Uint8Array || data instanceof Uint8ClampedArray);
        for (let i = 0, p = 0; p < out.length; i += channels, p += 4) {
            const r = data[i], g = data[i + 1], b = data[i + 2];
            const depth = floats ? packFloatRgb24(r, g, b) : packRgb24(r, g, b, sixteenBit);
            if (!Number.isFinite(depth) || r === nodata || g === nodata || b === nodata) {
                out[p] = invalid.r; out[p + 1] = invalid.g; out[p + 2] = invalid.b; out[p + 3] = alpha;
                continue;
            }
            let value = (depth - min) * invRange;
            if (gamma) { value = NormalizationHelper.applyGammaAndBrightness(value, gamma); }
            out[p] = out[p + 1] = out[p + 2] = Math.round(Math.max(0, Math.min(1, value)) * 255);
            out[p + 3] = 255;
        }
        return new ImageData(out, width, height);
    }

    /** The range and loop `_renderInternal` uses for these arguments. */
    static _renderPlan(data: ArrayLike<number>, channels: number, isFloat: boolean, stats: { min: number, max: number } | null | undefined, settings: ImageSettings, options: RenderOptions) {
        // Determine typeMax based on data type
        let typeMax: number;
        const typeMin = options.typeMin ?? 0;
        const rgb24 = !!options.rgbAs24BitGrayscale && channels >= 3;
        const sixteenBit = !!options.uint16Samples || data instanceof Uint16Array;
        if (rgb24) {
            typeMax = 0xffffff;
        } else if (options.typeMax !== undefined) {
            typeMax = options.typeMax;
        } else if (isFloat) {
            typeMax = 1.0;
        } else if (sixteenBit) {
            typeMax = 65535;
        } else {
            typeMax = 255;
        }

        // Check mode first
        const isGammaMode = settings.normalization?.gammaMode || false;
        const whiteLevel = rgb24 ? typeMax : options.gammaMax ?? typeMax;

        // Early optimization: In gamma mode with identity transform, skip stats calculation
        // and use full type range directly (no need for actual data min/max)
        const isIdentity = NormalizationHelper.isIdentityTransformation(settings);

        let min: number, max: number;
        if (isGammaMode && isIdentity) {
            // Gamma mode + identity: use full type range, no stats needed
            min = typeMin;
            max = whiteLevel;
        } else {
            // Other modes: need to calculate proper normalization range from stats
            const range = NormalizationHelper.getNormalizationRange(
                settings, stats, isGammaMode ? whiteLevel : typeMax, isFloat && !rgb24, typeMin
            );
            min = range.min;
            max = range.max;
        }
        // A signed or wide integer in Float32 storage needs float arithmetic
        // after the manual range has been mapped in integer sample units.
        const useFloatPath = isFloat || (data instanceof Float32Array && !options.uint16Samples && (typeMax > 255 || typeMin < 0));
        // Gamma and brightness go through a table except for the identity.
        const useLut = isGammaMode && !isIdentity;
        return { min, max, rgb24, sixteenBit, useFloatPath, useLut };
    }

    /** A single lookup table per image, one reusable RGBA band. The last
     * band may cover fewer rows, so upload only the rectangle just written. */
    static canvasBands(data: ArrayLike<number>, width: number, height: number, channels: number, isFloat: boolean,
        stats: { min: number, max: number }, settings: ImageSettings, options: RenderOptions): CanvasBands | null {
        if (options.flipY || options.collectHistogram || width <= 0 || height <= 0) { return null; }
        if (!(data instanceof Uint16Array || data instanceof Uint8Array || data instanceof Uint8ClampedArray)) { return null; }
        const tables = this.colorTables(data, width, height, channels, isFloat, stats, settings, options);
        if (!tables) { return null; }
        const { color, alpha } = tables;
        // Up to 1 MiB of RGBA data, with at least one complete row.
        const rows = Math.min(height, Math.max(1, Math.floor(1024 * 1024 / (width * 4))));
        return {
            width, height,
            draw(context) {
                const band = new ImageData(new Uint8ClampedArray(rows * width * 4), width, rows);
                for (let y = 0; y < height; y += rows) {
                    const count = Math.min(height - y, rows);
                    const start = y * width * channels;
                    if (data instanceof Uint16Array) {
                        renderWordTables(data.subarray(start), width, count, channels, color, alpha, band);
                    } else {
                        renderByteTables(data.subarray(start), width, count, channels, color, alpha, band);
                    }
                    context.putImageData(band, 0, y, 0, 0, width, count);
                }
            },
        };
    }

    /**
     * The tables used to render integer samples. One output byte per value for the colour
     * samples, and for the fourth sample. Null when it would take its general
     * loops instead (float or RGB24 display, a nodata value, a short buffer).
     * A display colormap leaves colour images unchanged, so the WebGL renderer
     * draws one through these tables and paints exactly the CPU's bytes.
     */
    static colorTables(data: ArrayLike<number>, width: number, height: number, channels: number, isFloat: boolean,
        stats: { min: number, max: number } | null | undefined, settings: ImageSettings, options: RenderOptions = {}):
        { color: Uint8Array | Uint8ClampedArray, alpha: Uint8Array | Uint8ClampedArray | null, bits: 8 | 16 } | null {
        if (channels !== 1 && channels !== 3 && channels !== 4) { return null; }
        if (channels === 1 && settings?.displayColormap && settings.displayColormap !== 'none') { return null; }
        if (shouldDebayer(settings?.debayer, channels)) { return null; }
        const plan = this._renderPlan(data, channels, isFloat, stats, settings, options);
        if (plan.rgb24 || plan.useFloatPath) { return null; }
        const nodataValue = options.nodataValue ?? NaN;
        const alphaFromExtraSample = options.extraSamplesAreAlpha !== false;
        if (plan.sixteenBit) {
            if (!wordSamples(data, width * height, channels, nodataValue)) { return null; }
            const color = plan.useLut ? this._uint16LutTable(settings, plan.min, plan.max) : this._uint16DirectTable(plan.min, plan.max);
            if (!color) { return null; }
            const alpha = channels === 4 ? wordAlphaTable(alphaFromExtraSample, 255 / (options.typeMax || 65535)) : null;
            return { color, alpha, bits: 16 };
        }
        if (!byteSamples(data, width * height, channels, nodataValue)) { return null; }
        const color = plan.useLut ? this._uint8LutTable(settings, plan.min, plan.max) : this._uint8DirectTable(plan.min, plan.max);
        const alpha = channels === 4 ? byteAlphaTable(alphaFromExtraSample, 255 / (options.typeMax || 255)) : null;
        return { color, alpha, bits: 8 };
    }

    /** Output byte per 16-bit sample value for a plain range (`_renderUint16Direct`). */
    static _uint16DirectTable(min: number, max: number): Uint8ClampedArray {
        const range = max - min;
        const invRange = range > 0 ? 255.0 / range : 0;
        const table = new Uint8ClampedArray(65536);
        for (let value = 0; value < 65536; value++) {
            table[value] = Math.round((Math.max(min, Math.min(max, value)) - min) * invRange);
        }
        return table;
    }

    /** The gamma table `_renderUint16WithLUT` indexes; null if it is not one entry per sample value. */
    static _uint16LutTable(settings: ImageSettings, min: number, max: number): Uint8Array | null {
        const normMin = Math.round(Math.max(0, Math.min(65535, min)));
        const normMax = Math.round(Math.max(0, Math.min(65535, max)));
        const lut = this.displayLut(settings, 16, 65535, normMin, normMax);
        return lut.length === 65536 ? lut : null;
    }

    /** Output byte per 8-bit sample value for a plain range (`_renderUint8Direct`). */
    static _uint8DirectTable(min: number, max: number): Uint8ClampedArray {
        const table = new Uint8ClampedArray(256);
        const range = max - min;
        const invRange = range > 0 ? 255.0 / range : 0;
        for (let value = 0; value < 256; value++) {
            table[value] = min === 0 && max === 255 ? value : Math.round((Math.max(min, Math.min(max, value)) - min) * invRange);
        }
        return table;
    }

    /** The gamma table `_renderUint8WithLUT` indexes. */
    static _uint8LutTable(settings: ImageSettings, min: number, max: number): Uint8Array {
        const normMin = Math.round(Math.max(0, Math.min(255, min)));
        const normMax = Math.round(Math.max(0, Math.min(255, max)));
        return this.displayLut(settings, 8, 255, normMin, normMax);
    }

    /**
     * Turn drawn colours that already contain their alpha into the straight
     * ones a canvas and a PNG hold, in place: over black, each pixel then shows
     * exactly the colour it was drawn in. Light without coverage (a flame with
     * alpha 0) gets the alpha its brightness needs, instead of vanishing. The
     * shader in webgl2-float-renderer.ts does the same.
     */
    static withoutMultipliedAlpha(pixels: Uint8ClampedArray, data: ArrayLike<number>, channels: number): void {
        for (let p = 0, i = 0; p < pixels.length; p += 4, i += channels) {
            // No value and no coverage: nothing is there, whatever colour stands for a missing value.
            if (data[i + channels - 1] === 0 && !Number.isFinite(data[i])) { pixels[p] = pixels[p + 1] = pixels[p + 2] = pixels[p + 3] = 0; continue; }
            const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
            const alpha = Math.max(pixels[p + 3], r, g, b);
            if (alpha === 0 || alpha === 255) { pixels[p + 3] = alpha; continue; }
            pixels[p] = Math.floor(r * 255 / alpha + 0.5);
            pixels[p + 1] = Math.floor(g * 255 / alpha + 0.5);
            pixels[p + 2] = Math.floor(b * 255 / alpha + 0.5);
            pixels[p + 3] = alpha;
        }
    }

    static _renderInternal(data: ArrayLike<number>, width: number, height: number, channels: number, isFloat: boolean, stats: { min: number, max: number } | null | undefined, settings: ImageSettings, options: RenderOptions = {}): ImageData {
        const { min, max, rgb24, sixteenBit, useFloatPath, useLut } = this._renderPlan(data, channels, isFloat, stats, settings, options);
        if (rgb24) {
            return this._renderRgb24(data, width, height, channels, min, max, options, useLut ? settings : undefined);
        }
        if (useFloatPath) {
            const image = useLut
                ? this._renderFloatWithLUT(data, width, height, channels, min, max, settings, options)
                : this._renderFloatDirect(data, width, height, channels, min, max, options);
            if (options.premultipliedAlpha && options.extraSamplesAreAlpha !== false && (channels === 4 || channels === 2)) {
                this.withoutMultipliedAlpha(image.data, data, channels);
            }
            return image;
        }
        if (sixteenBit) {
            return useLut
                ? this._renderUint16WithLUT(data, width, height, channels, min, max, settings, options)
                : this._renderUint16Direct(data, width, height, channels, min, max, options);
        }
        return useLut
            ? this._renderUint8WithLUT(data, width, height, channels, min, max, settings, options)
            : this._renderUint8Direct(data, width, height, channels, min, max, options);
    }

    /**
     * Flip ImageData vertically
     * @param imageData
     */
    static _flipY(imageData: ImageData): ImageData {
        const width = imageData.width;
        const height = imageData.height;
        const data = imageData.data;
        const lineSize = width * 4;
        const tempLine = new Uint8ClampedArray(lineSize);

        for (let y = 0; y < height / 2; y++) {
            const topOffset = y * lineSize;
            const bottomOffset = (height - 1 - y) * lineSize;

            // Copy top line to temp
            tempLine.set(data.subarray(topOffset, topOffset + lineSize));

            // Copy bottom to top
            data.copyWithin(topOffset, bottomOffset, bottomOffset + lineSize);

            // Copy temp to bottom
            data.set(tempLine, bottomOffset);
        }
        return imageData;
    }

    /**
     * Remap a freshly-rendered single-channel (grayscale) ImageData through a
     * colormap, in place. The grayscale value of each pixel (out[p], 0-255) is
     * used as the lookup index. Pixels whose source value is non-finite were
     * rendered as nanColor and are skipped so they keep their NaN color.
     * @private
     * @param imageData
     * @param data - original single-channel source data
     * @param isFloat - whether source can contain NaN/Inf
     * @param colormapName
     */
    static _applyDisplayColormap(imageData: ImageData, data: ArrayLike<number>, isFloat: boolean, colormapName: string, nodataValue?: number): void {
        const lut = getColormapLut(colormapName);
        if (!lut) { return; }
        const out = imageData.data;
        const n = imageData.width * imageData.height;
        const labels = colormapName === LABEL_COLORMAP;
        for (let i = 0; i < n; i++) {
            // Only float sources can hold NaN/Inf; integer sources never do.
            if (isFloat && !Number.isFinite(data[i])) { continue; }
            // A no-data sentinel was drawn in the no-value colour, like NaN, and
            // keeps it, as on the GPU.
            if (data[i] === nodataValue) { continue; }
            const p = i * 4;
            // The grayscale intensity (r === g === b), or the label itself, as index.
            const ci = (labels ? labelColorIndex(data[i]) : out[p]) * 3;
            out[p] = lut[ci];
            out[p + 1] = lut[ci + 1];
            out[p + 2] = lut[ci + 2];
            // alpha (out[p + 3]) preserved
        }
    }


    /**
     * Render float32 data directly (no gamma/brightness, just normalization).
     * Used in non-gamma mode or identity transform in gamma mode.
     * @private
     */
    static _renderFloatDirect(data: ArrayLike<number>, width: number, height: number, channels: number, min: number, max: number, options: RenderOptions): ImageData {
        const out = new Uint8ClampedArray(width * height * 4);
        const nanColor = options.nanColor || { r: 255, g: 0, b: 255 }; // Magenta default
        // 'transparent' draws a pixel with no value as a hole rather than a
        // colour, so a layer underneath shows through and an exported PNG
        // carries a real hole. Every other choice is opaque.
        const nanAlpha = (nanColor as { a?: number }).a === undefined ? 255 : (nanColor as { a?: number }).a as number;
        // A sample beyond the colour samples is alpha only when the file
        // says so; see `extraSamplesAreAlpha` in types.ts. Hoisted out of
        // the pixel loop.
        const alphaMax = options.typeMax || 1;
        const alphaFromExtraSample = options.extraSamplesAreAlpha !== false;
        // A nodata sentinel is data the file says is absent, not a very low
        // measurement — drawing it as a dark pixel invents coverage that does
        // not exist. Defaulting to NaN makes the per-pixel test below false for
        // every file that declares none, at the cost of one comparison.
        const nodataValue = options.nodataValue ?? NaN;
        const range = max - min;
        const invRange = range > 0 ? 1.0 / range : 0;
        const collectHistogram = options.collectHistogram === true && channels === 1;
        const renderHist = collectHistogram ? new Uint32Array(256) : null;
        let renderHistNanCount = 0;
        const renderOriginal = { min: Infinity, max: -Infinity, sum: 0, count: 0 };

        if (channels === 1) {
            for (let i = 0; i < width * height; i++) {
                const p = i * 4;
                const value = data[i];
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    out[p] = nanColor.r;
                    out[p + 1] = nanColor.g;
                    out[p + 2] = nanColor.b;
                    out[p + 3] = nanAlpha;
                    if (renderHist) { renderHistNanCount++; }
                    continue;
                }

                const normalized = (value - min) * invRange;
                const intensity = Math.round(Math.max(0, Math.min(1, normalized)) * 255);
                out[p] = intensity;
                out[p + 1] = intensity;
                out[p + 2] = intensity;
                out[p + 3] = 255;

                if (renderHist) {
                    renderHist[intensity]++;
                    if (value < renderOriginal.min) renderOriginal.min = value;
                    if (value > renderOriginal.max) renderOriginal.max = value;
                    renderOriginal.sum += value;
                    renderOriginal.count++;
                }
            }

            if (renderHist) {
                options.renderHistogramResult = this._finishSingleChannelRenderHistogram(
                    renderHist,
                    renderHistNanCount,
                    { min, max, isFloat: true },
                    renderOriginal
                );
            }

            return new ImageData(out, width, height);
        }

        for (let i = 0; i < width * height; i++) {
            let r = 0, g = 0, b = 0, alpha = 255;

            if (channels === 1) {
                const value = data[i];
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    r = nanColor.r;
                    g = nanColor.g;
                    b = nanColor.b;
                    alpha = nanAlpha;
                    renderHistNanCount++;
                } else {
                    const normalized = (value - min) * invRange;
                    const intensity = Math.round(Math.max(0, Math.min(1, normalized)) * 255);
                    r = g = b = intensity;
                    if (renderHist) {
                        renderHist[intensity]++;
                        if (value < renderOriginal.min) renderOriginal.min = value;
                        if (value > renderOriginal.max) renderOriginal.max = value;
                        renderOriginal.sum += value;
                        renderOriginal.count++;
                    }
                }
            } else if (channels === 3) {
                const idx = i * 3;
                const rVal = data[idx];
                const gVal = data[idx + 1];
                const bVal = data[idx + 2];

                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    r = nanColor.r;
                    g = nanColor.g;
                    b = nanColor.b;
                    alpha = nanAlpha;
                } else {
                    r = Math.round(Math.max(0, Math.min(1, (rVal - min) * invRange)) * 255);
                    g = Math.round(Math.max(0, Math.min(1, (gVal - min) * invRange)) * 255);
                    b = Math.round(Math.max(0, Math.min(1, (bVal - min) * invRange)) * 255);
                }
            } else if (channels === 4) {
                const idx = i * 4;
                const rVal = data[idx];
                const gVal = data[idx + 1];
                const bVal = data[idx + 2];
                const aVal = data[idx + 3];

                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    r = nanColor.r;
                    g = nanColor.g;
                    b = nanColor.b;
                    alpha = nanAlpha;
                } else {
                    r = Math.round(Math.max(0, Math.min(1, (rVal - min) * invRange)) * 255);
                    g = Math.round(Math.max(0, Math.min(1, (gVal - min) * invRange)) * 255);
                    b = Math.round(Math.max(0, Math.min(1, (bVal - min) * invRange)) * 255);
                    if (alphaFromExtraSample && Number.isFinite(aVal)) {
                        alpha = Math.round(Math.max(0, Math.min(1, aVal / alphaMax)) * 255);
                    }
                }
            } else if (channels === 2) {
                // Two samples: value = data[i*2]. The second is alpha only
                // when the file declares it so, else a data band, shown opaque.
                const idx = i * 2;
                const value = data[idx];
                const aVal = data[idx + 1];
                const p = i * 4;
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    out[p] = nanColor.r;
                    out[p + 1] = nanColor.g;
                    out[p + 2] = nanColor.b;
                    out[p + 3] = nanAlpha;
                    continue;
                }
                const intensity = Math.round(Math.max(0, Math.min(1, (value - min) * invRange)) * 255);
                out[p] = intensity;
                out[p + 1] = intensity;
                out[p + 2] = intensity;
                out[p + 3] = alphaFromExtraSample ? (Number.isFinite(aVal) ? Math.round(Math.max(0, Math.min(1, aVal / alphaMax)) * 255) : 255) : 255;
                continue;
            } else if (channels > 4) {
                // Extra samples beyond the first 3 are display-ignored (but
                // remain in `data` for pixel inspection); use the first 3 as
                // RGB with stride `channels`, rendered opaque.
                const idx = i * channels;
                const rVal = data[idx];
                const gVal = data[idx + 1];
                const bVal = data[idx + 2];
                const p = i * 4;
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    out[p] = nanColor.r;
                    out[p + 1] = nanColor.g;
                    out[p + 2] = nanColor.b;
                    out[p + 3] = nanAlpha;
                } else {
                    out[p] = Math.round(Math.max(0, Math.min(1, (rVal - min) * invRange)) * 255);
                    out[p + 1] = Math.round(Math.max(0, Math.min(1, (gVal - min) * invRange)) * 255);
                    out[p + 2] = Math.round(Math.max(0, Math.min(1, (bVal - min) * invRange)) * 255);
                    out[p + 3] = 255;
                }
                continue;
            }

            const p = i * 4;
            out[p] = r;
            out[p + 1] = g;
            out[p + 2] = b;
            out[p + 3] = alpha;
        }

        if (renderHist) {
            options.renderHistogramResult = this._finishSingleChannelRenderHistogram(
                renderHist,
                renderHistNanCount,
                { min, max, isFloat: true },
                renderOriginal
            );
        }

        return new ImageData(out, width, height);
    }

    /**
     * Render float32 data with gamma/brightness using 16-bit LUT.
     * Used in gamma mode with non-identity transform.
     * @private
     */
    static _renderFloatWithLUT(data: ArrayLike<number>, width: number, height: number, channels: number, min: number, max: number, settings: ImageSettings, options: RenderOptions): ImageData {
        const out = new Uint8ClampedArray(width * height * 4);
        const nanColor = options.nanColor || { r: 255, g: 0, b: 255 };
        // 'transparent' draws a pixel with no value as a hole rather than a
        // colour, so a layer underneath shows through and an exported PNG
        // carries a real hole. Every other choice is opaque.
        const nanAlpha = (nanColor as { a?: number }).a === undefined ? 255 : (nanColor as { a?: number }).a as number;
        // A sample beyond the colour samples is alpha only when the file
        // says so; see `extraSamplesAreAlpha` in types.ts. Hoisted out of
        // the pixel loop.
        const alphaMax = options.typeMax || 1;
        const alphaFromExtraSample = options.extraSamplesAreAlpha !== false;
        // A nodata sentinel is data the file says is absent, not a very low
        // measurement — drawing it as a dark pixel invents coverage that does
        // not exist. Defaulting to NaN makes the per-pixel test below false for
        // every file that declares none, at the cost of one comparison.
        const nodataValue = options.nodataValue ?? NaN;

        const { lut, low: vMin, scale: invVRange } = this.floatDisplayLut(settings, min, max);
        const collectHistogram = options.collectHistogram === true && channels === 1;
        const renderHist = collectHistogram ? new Uint32Array(256) : null;
        let renderHistNanCount = 0;
        const renderOriginal = { min: Infinity, max: -Infinity, sum: 0, count: 0 };

        if (channels === 1) {
            for (let i = 0; i < width * height; i++) {
                const p = i * 4;
                const value = data[i];
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    out[p] = nanColor.r;
                    out[p + 1] = nanColor.g;
                    out[p + 2] = nanColor.b;
                    out[p + 3] = nanAlpha;
                    if (renderHist) { renderHistNanCount++; }
                    continue;
                }

                const lutIdx = Math.round(Math.max(0, Math.min(65535, (value - vMin) * invVRange)));
                const intensity = lut[lutIdx];
                out[p] = intensity;
                out[p + 1] = intensity;
                out[p + 2] = intensity;
                out[p + 3] = 255;

                if (renderHist) {
                    renderHist[intensity]++;
                    if (value < renderOriginal.min) renderOriginal.min = value;
                    if (value > renderOriginal.max) renderOriginal.max = value;
                    renderOriginal.sum += value;
                    renderOriginal.count++;
                }
            }

            if (renderHist) {
                options.renderHistogramResult = this._finishSingleChannelRenderHistogram(
                    renderHist,
                    renderHistNanCount,
                    { min, max, isFloat: true },
                    renderOriginal
                );
            }

            return new ImageData(out, width, height);
        }

        for (let i = 0; i < width * height; i++) {
            let r = 0, g = 0, b = 0, alpha = 255;

            if (channels === 1) {
                const value = data[i];
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    r = nanColor.r;
                    g = nanColor.g;
                    b = nanColor.b;
                    alpha = nanAlpha;
                    renderHistNanCount++;
                } else {
                    const lutIdx = Math.round(Math.max(0, Math.min(65535, (value - vMin) * invVRange)));
                    r = g = b = lut[lutIdx];
                    if (renderHist) {
                        renderHist[r]++;
                        if (value < renderOriginal.min) renderOriginal.min = value;
                        if (value > renderOriginal.max) renderOriginal.max = value;
                        renderOriginal.sum += value;
                        renderOriginal.count++;
                    }
                }
            } else if (channels === 3) {
                const idx = i * 3;
                const rVal = data[idx];
                const gVal = data[idx + 1];
                const bVal = data[idx + 2];

                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    r = nanColor.r;
                    g = nanColor.g;
                    b = nanColor.b;
                    alpha = nanAlpha;
                } else {
                    const rIdx = Math.round(Math.max(0, Math.min(65535, (rVal - vMin) * invVRange)));
                    const gIdx = Math.round(Math.max(0, Math.min(65535, (gVal - vMin) * invVRange)));
                    const bIdx = Math.round(Math.max(0, Math.min(65535, (bVal - vMin) * invVRange)));
                    r = lut[rIdx];
                    g = lut[gIdx];
                    b = lut[bIdx];
                }
            } else if (channels === 4) {
                const idx = i * 4;
                const rVal = data[idx];
                const gVal = data[idx + 1];
                const bVal = data[idx + 2];
                const aVal = data[idx + 3];

                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    r = nanColor.r;
                    g = nanColor.g;
                    b = nanColor.b;
                    alpha = nanAlpha;
                } else {
                    const rIdx = Math.round(Math.max(0, Math.min(65535, (rVal - vMin) * invVRange)));
                    const gIdx = Math.round(Math.max(0, Math.min(65535, (gVal - vMin) * invVRange)));
                    const bIdx = Math.round(Math.max(0, Math.min(65535, (bVal - vMin) * invVRange)));
                    r = lut[rIdx];
                    g = lut[gIdx];
                    b = lut[bIdx];
                    if (alphaFromExtraSample && Number.isFinite(aVal)) {
                        alpha = Math.round(Math.max(0, Math.min(1, aVal / alphaMax)) * 255);
                    }
                }
            } else if (channels === 2) {
                // Two samples: value = data[i*2]. The second is alpha only
                // when the file declares it so, else a data band, shown opaque.
                const idx = i * 2;
                const value = data[idx];
                const aVal = data[idx + 1];
                const p = i * 4;
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    out[p] = nanColor.r;
                    out[p + 1] = nanColor.g;
                    out[p + 2] = nanColor.b;
                    out[p + 3] = nanAlpha;
                    continue;
                }
                const lutIdx = Math.round(Math.max(0, Math.min(65535, (value - vMin) * invVRange)));
                const intensity = lut[lutIdx];
                out[p] = intensity;
                out[p + 1] = intensity;
                out[p + 2] = intensity;
                out[p + 3] = alphaFromExtraSample ? (Number.isFinite(aVal) ? Math.round(Math.max(0, Math.min(1, aVal / alphaMax)) * 255) : 255) : 255;
                continue;
            } else if (channels > 4) {
                // Extra samples beyond the first 3 are display-ignored (but
                // remain in `data` for pixel inspection); use the first 3 as
                // RGB with stride `channels`, rendered opaque.
                const idx = i * channels;
                const rVal = data[idx];
                const gVal = data[idx + 1];
                const bVal = data[idx + 2];
                const p = i * 4;
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    out[p] = nanColor.r;
                    out[p + 1] = nanColor.g;
                    out[p + 2] = nanColor.b;
                    out[p + 3] = nanAlpha;
                } else {
                    const rIdx = Math.round(Math.max(0, Math.min(65535, (rVal - vMin) * invVRange)));
                    const gIdx = Math.round(Math.max(0, Math.min(65535, (gVal - vMin) * invVRange)));
                    const bIdx = Math.round(Math.max(0, Math.min(65535, (bVal - vMin) * invVRange)));
                    out[p] = lut[rIdx];
                    out[p + 1] = lut[gIdx];
                    out[p + 2] = lut[bIdx];
                    out[p + 3] = 255;
                }
                continue;
            }

            const p = i * 4;
            out[p] = r;
            out[p + 1] = g;
            out[p + 2] = b;
            out[p + 3] = alpha;
        }

        if (renderHist) {
            options.renderHistogramResult = this._finishSingleChannelRenderHistogram(
                renderHist,
                renderHistNanCount,
                { min, max, isFloat: true },
                renderOriginal
            );
        }

        return new ImageData(out, width, height);
    }

    /**
     * Render uint16 data directly (no gamma, just normalization).
     * @private
     */
    static _renderUint16Direct(data: ArrayLike<number>, width: number, height: number, channels: number, min: number, max: number, options: RenderOptions = {}): ImageData {
        const nanColor = options.nanColor || { r: 255, g: 0, b: 255 };
        // 'transparent' draws a pixel with no value as a hole rather than a
        // colour, so a layer underneath shows through and an exported PNG
        // carries a real hole. Every other choice is opaque.
        const nanAlpha = (nanColor as { a?: number }).a === undefined ? 255 : (nanColor as { a?: number }).a as number;
        // A sample beyond the colour samples is alpha only when the file
        // says so; see `extraSamplesAreAlpha` in types.ts. Hoisted out of
        // the pixel loop.
        const alphaFromExtraSample = options.extraSamplesAreAlpha !== false;
        const alphaScale = 255 / (options.typeMax || 65535);
        // A nodata sentinel is data the file says is absent, not a very low
        // measurement — drawing it as a dark pixel invents coverage that does
        // not exist. Defaulting to NaN makes the per-pixel test below false for
        // every file that declares none, at the cost of one comparison.
        const nodataValue = options.nodataValue ?? NaN;

        const range = max - min;
        const invRange = range > 0 ? 255.0 / range : 0;

        const words = wordSamples(data, width * height, channels, nodataValue);
        if (words) {
            // The same expression as the loop below, once per sample value.
            return renderWordTables(words, width, height, channels, this._uint16DirectTable(min, max),
                channels === 4 ? wordAlphaTable(alphaFromExtraSample, alphaScale) : null);
        }

        const out = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < width * height; i++) {
            let r = 0, g = 0, b = 0, alpha = 255;

            if (channels === 1) {
                const value = data[i];
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = g = b = Math.round((Math.max(min, Math.min(max, value)) - min) * invRange);
            } else if (channels === 3) {
                const idx = i * 3;
                const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = Math.round((Math.max(min, Math.min(max, rVal)) - min) * invRange);
                g = Math.round((Math.max(min, Math.min(max, gVal)) - min) * invRange);
                b = Math.round((Math.max(min, Math.min(max, bVal)) - min) * invRange);
            } else if (channels === 4) {
                const idx = i * 4;
                const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = Math.round((Math.max(min, Math.min(max, rVal)) - min) * invRange);
                g = Math.round((Math.max(min, Math.min(max, gVal)) - min) * invRange);
                b = Math.round((Math.max(min, Math.min(max, bVal)) - min) * invRange);

                const p = i * 4;
                out[p] = r;
                out[p + 1] = g;
                out[p + 2] = b;
                out[p + 3] = alphaFromExtraSample ? Math.round(data[idx + 3] * alphaScale) : 255;
                continue;
            } else if (channels === 2) {
                // Two samples: value = data[i*2]. The second is alpha only
                // when the file declares it so, else a data band, shown opaque.
                const idx = i * 2;
                const value = data[idx], aVal = data[idx + 1];
                const p = i * 4;
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                const intensity = Math.round((Math.max(min, Math.min(max, value)) - min) * invRange);
                out[p] = intensity;
                out[p + 1] = intensity;
                out[p + 2] = intensity;
                out[p + 3] = alphaFromExtraSample ? (Number.isFinite(aVal) ? Math.round(aVal * alphaScale) : 255) : 255;
                continue;
            } else if (channels > 4) {
                // Extra samples beyond the first 3 are display-ignored (but
                // remain in `data` for pixel inspection); use the first 3 as
                // RGB with stride `channels`, rendered opaque.
                const idx = i * channels;
                const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                const p = i * 4;
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                out[p] = Math.round((Math.max(min, Math.min(max, rVal)) - min) * invRange);
                out[p + 1] = Math.round((Math.max(min, Math.min(max, gVal)) - min) * invRange);
                out[p + 2] = Math.round((Math.max(min, Math.min(max, bVal)) - min) * invRange);
                out[p + 3] = 255;
                continue;
            }

            const p = i * 4;
            out[p] = r;
            out[p + 1] = g;
            out[p + 2] = b;
            out[p + 3] = alpha;
        }

        return new ImageData(out, width, height);
    }

    /**
     * Render uint16 data with gamma/brightness using LUT.
     * @private
     */
    static _renderUint16WithLUT(data: ArrayLike<number>, width: number, height: number, channels: number, min: number, max: number, settings: ImageSettings, options: RenderOptions = {}): ImageData {
        const nanColor = options.nanColor || { r: 255, g: 0, b: 255 };
        // 'transparent' draws a pixel with no value as a hole rather than a
        // colour, so a layer underneath shows through and an exported PNG
        // carries a real hole. Every other choice is opaque.
        const nanAlpha = (nanColor as { a?: number }).a === undefined ? 255 : (nanColor as { a?: number }).a as number;
        // A sample beyond the colour samples is alpha only when the file
        // says so; see `extraSamplesAreAlpha` in types.ts. Hoisted out of
        // the pixel loop.
        const alphaFromExtraSample = options.extraSamplesAreAlpha !== false;
        const alphaScale = 255 / (options.typeMax || 65535);
        // A nodata sentinel is data the file says is absent, not a very low
        // measurement — drawing it as a dark pixel invents coverage that does
        // not exist. Defaulting to NaN makes the per-pixel test below false for
        // every file that declares none, at the cost of one comparison.
        const nodataValue = options.nodataValue ?? NaN;

        // Generate 16-bit LUT
        const normMin = Math.round(Math.max(0, Math.min(65535, min)));
        const normMax = Math.round(Math.max(0, Math.min(65535, max)));
        const lut = this.displayLut(settings, 16, 65535, normMin, normMax);

        // A Uint16Array sample is at most 65535, so the loop below reads
        // lut[value] for every sample: the table itself.
        const words = lut.length === 65536 ? wordSamples(data, width * height, channels, nodataValue) : null;
        if (words) {
            return renderWordTables(words, width, height, channels, lut,
                channels === 4 ? wordAlphaTable(alphaFromExtraSample, alphaScale) : null);
        }

        const out = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < width * height; i++) {
            let r = 0, g = 0, b = 0, alpha = 255;

            if (channels === 1) {
                const value = data[i];
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = g = b = lut[Math.min(65535, value)];
            } else if (channels === 3) {
                const idx = i * 3;
                const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = lut[Math.min(65535, rVal)];
                g = lut[Math.min(65535, gVal)];
                b = lut[Math.min(65535, bVal)];
            } else if (channels === 4) {
                const idx = i * 4;
                const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = lut[Math.min(65535, rVal)];
                g = lut[Math.min(65535, gVal)];
                b = lut[Math.min(65535, bVal)];

                const p = i * 4;
                out[p] = r;
                out[p + 1] = g;
                out[p + 2] = b;
                out[p + 3] = alphaFromExtraSample ? Math.round(data[idx + 3] * alphaScale) : 255;
                continue;
            } else if (channels === 2) {
                // Two samples: value = data[i*2]. The second is alpha only
                // when the file declares it so, else a data band, shown opaque.
                const idx = i * 2;
                const value = data[idx], aVal = data[idx + 1];
                const p = i * 4;
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                const intensity = lut[Math.min(65535, value)];
                out[p] = intensity;
                out[p + 1] = intensity;
                out[p + 2] = intensity;
                out[p + 3] = alphaFromExtraSample ? (Number.isFinite(aVal) ? Math.round(aVal * alphaScale) : 255) : 255;
                continue;
            } else if (channels > 4) {
                // Extra samples beyond the first 3 are display-ignored (but
                // remain in `data` for pixel inspection); use the first 3 as
                // RGB with stride `channels`, rendered opaque.
                const idx = i * channels;
                const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                const p = i * 4;
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                out[p] = lut[Math.min(65535, rVal)];
                out[p + 1] = lut[Math.min(65535, gVal)];
                out[p + 2] = lut[Math.min(65535, bVal)];
                out[p + 3] = 255;
                continue;
            }

            const p = i * 4;
            out[p] = r;
            out[p + 1] = g;
            out[p + 2] = b;
            out[p + 3] = alpha;
        }

        return new ImageData(out, width, height);
    }

    /**
     * Render uint8 data directly (no gamma, just normalization).
     * @private
     */
    static _renderUint8Direct(data: ArrayLike<number>, width: number, height: number, channels: number, min: number, max: number, options: RenderOptions = {}): ImageData {
        const nanColor = options.nanColor || { r: 255, g: 0, b: 255 };
        // 'transparent' draws a pixel with no value as a hole rather than a
        // colour, so a layer underneath shows through and an exported PNG
        // carries a real hole. Every other choice is opaque.
        const nanAlpha = (nanColor as { a?: number }).a === undefined ? 255 : (nanColor as { a?: number }).a as number;
        // A sample beyond the colour samples is alpha only when the file
        // says so; see `extraSamplesAreAlpha` in types.ts. Hoisted out of
        // the pixel loop.
        const alphaFromExtraSample = options.extraSamplesAreAlpha !== false;
        const alphaScale = 255 / (options.typeMax || 255);
        // A nodata sentinel is data the file says is absent, not a very low
        // measurement — drawing it as a dark pixel invents coverage that does
        // not exist. Defaulting to NaN makes the per-pixel test below false for
        // every file that declares none, at the cost of one comparison.
        const nodataValue = options.nodataValue ?? NaN;

        const bytes = byteSamples(data, width * height, channels, nodataValue);
        if (bytes) {
            // The same expressions as the loops below, once per sample value.
            return renderByteTables(bytes, width, height, channels, this._uint8DirectTable(min, max),
                channels === 4 ? byteAlphaTable(alphaFromExtraSample, alphaScale) : null);
        }
        const out = new Uint8ClampedArray(width * height * 4);

        if (min === 0 && max === 255) {
            // Ultra-fast path: direct copy for full range
            for (let i = 0; i < width * height; i++) {
                const p = i * 4;
                if (channels === 1) {
                    const value = data[i];
                    if ((!Number.isFinite(value) || value === nodataValue)) {
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    out[p] = out[p + 1] = out[p + 2] = value;
                } else if (channels === 3) {
                    const idx = i * 3;
                    const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                    if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    out[p] = rVal;
                    out[p + 1] = gVal;
                    out[p + 2] = bVal;
                } else if (channels === 4) {
                    const idx = i * 4;
                    const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                    if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    out[p] = rVal;
                    out[p + 1] = gVal;
                    out[p + 2] = bVal;
                    out[p + 3] = alphaFromExtraSample ? Math.round(data[idx + 3] * alphaScale) : 255;
                    continue;
                } else if (channels === 2) {
                    // Two samples: value = data[i*2]. The second is alpha only
                // when the file declares it so, else a data band, shown opaque.
                    const idx = i * 2;
                    const value = data[idx], aVal = data[idx + 1];
                    if ((!Number.isFinite(value) || value === nodataValue)) {
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    out[p] = out[p + 1] = out[p + 2] = value;
                    out[p + 3] = alphaFromExtraSample ? Math.round(aVal * alphaScale) : 255;
                    continue;
                } else if (channels > 4) {
                    // Extra samples beyond the first 3 are display-ignored
                    // (but remain in `data` for pixel inspection); use the
                    // first 3 as RGB with stride `channels`, rendered opaque.
                    const idx = i * channels;
                    const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                    if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    out[p] = rVal;
                    out[p + 1] = gVal;
                    out[p + 2] = bVal;
                }
                out[p + 3] = 255;
            }
        } else {
            // Normalize to custom range
            const range = max - min;
            const invRange = range > 0 ? 255.0 / range : 0;

            for (let i = 0; i < width * height; i++) {
                let r = 0, g = 0, b = 0, alpha = 255;

                if (channels === 1) {
                    const value = data[i];
                    if ((!Number.isFinite(value) || value === nodataValue)) {
                        const p = i * 4;
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    r = g = b = Math.round((Math.max(min, Math.min(max, value)) - min) * invRange);
                } else if (channels === 3) {
                    const idx = i * 3;
                    const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                    if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                        const p = i * 4;
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    r = Math.round((Math.max(min, Math.min(max, rVal)) - min) * invRange);
                    g = Math.round((Math.max(min, Math.min(max, gVal)) - min) * invRange);
                    b = Math.round((Math.max(min, Math.min(max, bVal)) - min) * invRange);
                } else if (channels === 4) {
                    const idx = i * 4;
                    const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                    if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                        const p = i * 4;
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    r = Math.round((Math.max(min, Math.min(max, rVal)) - min) * invRange);
                    g = Math.round((Math.max(min, Math.min(max, gVal)) - min) * invRange);
                    b = Math.round((Math.max(min, Math.min(max, bVal)) - min) * invRange);

                    const p = i * 4;
                    out[p] = r;
                    out[p + 1] = g;
                    out[p + 2] = b;
                    out[p + 3] = alphaFromExtraSample ? Math.round(data[idx + 3] * alphaScale) : 255;
                    continue;
                } else if (channels === 2) {
                    // Two samples: value = data[i*2]. The second is alpha only
                // when the file declares it so, else a data band, shown opaque.
                    const idx = i * 2;
                    const value = data[idx], aVal = data[idx + 1];
                    if ((!Number.isFinite(value) || value === nodataValue)) {
                        const p = i * 4;
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    r = g = b = Math.round((Math.max(min, Math.min(max, value)) - min) * invRange);
                    const p = i * 4;
                    out[p] = r;
                    out[p + 1] = g;
                    out[p + 2] = b;
                    out[p + 3] = alphaFromExtraSample ? Math.round(aVal * alphaScale) : 255;
                    continue;
                } else if (channels > 4) {
                    // Extra samples beyond the first 3 are display-ignored
                    // (but remain in `data` for pixel inspection); use the
                    // first 3 as RGB with stride `channels`, rendered opaque.
                    const idx = i * channels;
                    const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                    if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                        const p = i * 4;
                        out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                        continue;
                    }
                    r = Math.round((Math.max(min, Math.min(max, rVal)) - min) * invRange);
                    g = Math.round((Math.max(min, Math.min(max, gVal)) - min) * invRange);
                    b = Math.round((Math.max(min, Math.min(max, bVal)) - min) * invRange);
                }

                const p = i * 4;
                out[p] = r;
                out[p + 1] = g;
                out[p + 2] = b;
                out[p + 3] = alpha;
            }
        }

        return new ImageData(out, width, height);
    }

    /**
     * Render uint8 data with gamma/brightness using LUT.
     * @private
     */
    static _renderUint8WithLUT(data: ArrayLike<number>, width: number, height: number, channels: number, min: number, max: number, settings: ImageSettings, options: RenderOptions = {}): ImageData {
        const nanColor = options.nanColor || { r: 255, g: 0, b: 255 };
        // 'transparent' draws a pixel with no value as a hole rather than a
        // colour, so a layer underneath shows through and an exported PNG
        // carries a real hole. Every other choice is opaque.
        const nanAlpha = (nanColor as { a?: number }).a === undefined ? 255 : (nanColor as { a?: number }).a as number;
        // A sample beyond the colour samples is alpha only when the file
        // says so; see `extraSamplesAreAlpha` in types.ts. Hoisted out of
        // the pixel loop.
        const alphaFromExtraSample = options.extraSamplesAreAlpha !== false;
        const alphaScale = 255 / (options.typeMax || 255);
        // A nodata sentinel is data the file says is absent, not a very low
        // measurement — drawing it as a dark pixel invents coverage that does
        // not exist. Defaulting to NaN makes the per-pixel test below false for
        // every file that declares none, at the cost of one comparison.
        const nodataValue = options.nodataValue ?? NaN;

        // Generate 8-bit LUT
        const normMin = Math.round(Math.max(0, Math.min(255, min)));
        const normMax = Math.round(Math.max(0, Math.min(255, max)));
        const lut = this.displayLut(settings, 8, 255, normMin, normMax);

        const bytes = byteSamples(data, width * height, channels, nodataValue);
        if (bytes) {
            return renderByteTables(bytes, width, height, channels, lut,
                channels === 4 ? byteAlphaTable(alphaFromExtraSample, alphaScale) : null);
        }
        const out = new Uint8ClampedArray(width * height * 4);

        for (let i = 0; i < width * height; i++) {
            let r = 0, g = 0, b = 0, alpha = 255;

            if (channels === 1) {
                const value = data[i];
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = g = b = lut[value];
            } else if (channels === 3) {
                const idx = i * 3;
                const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = lut[rVal];
                g = lut[gVal];
                b = lut[bVal];
            } else if (channels === 4) {
                const idx = i * 4;
                const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = lut[rVal];
                g = lut[gVal];
                b = lut[bVal];

                const p = i * 4;
                out[p] = r;
                out[p + 1] = g;
                out[p + 2] = b;
                out[p + 3] = alphaFromExtraSample ? Math.round(data[idx + 3] * alphaScale) : 255;
                continue;
            } else if (channels === 2) {
                // Two samples: value = data[i*2]. The second is alpha only
                // when the file declares it so, else a data band, shown opaque.
                const idx = i * 2;
                const value = data[idx], aVal = data[idx + 1];
                if ((!Number.isFinite(value) || value === nodataValue)) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = g = b = lut[value];

                const p = i * 4;
                out[p] = r;
                out[p + 1] = g;
                out[p + 2] = b;
                out[p + 3] = alphaFromExtraSample ? Math.round(aVal * alphaScale) : 255;
                continue;
            } else if (channels > 4) {
                // Extra samples beyond the first 3 are display-ignored (but
                // remain in `data` for pixel inspection); use the first 3 as
                // RGB with stride `channels`, rendered opaque.
                const idx = i * channels;
                const rVal = data[idx], gVal = data[idx + 1], bVal = data[idx + 2];
                if (!Number.isFinite(rVal) || !Number.isFinite(gVal) || !Number.isFinite(bVal)
                    || rVal === nodataValue || gVal === nodataValue || bVal === nodataValue) {
                    const p = i * 4;
                    out[p] = nanColor.r; out[p + 1] = nanColor.g; out[p + 2] = nanColor.b; out[p + 3] = nanAlpha;
                    continue;
                }
                r = lut[rVal];
                g = lut[gVal];
                b = lut[bVal];
            }

            const p = i * 4;
            out[p] = r;
            out[p + 1] = g;
            out[p + 2] = b;
            out[p + 3] = alpha;
        }

        return new ImageData(out, width, height);
    }
}
