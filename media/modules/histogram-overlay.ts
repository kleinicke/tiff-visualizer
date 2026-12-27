import type { BinStats, HistogramData, HistogramOptions, OriginalStats, HistogramSnapshot, HistogramCarry } from './histogram-types';
import Histogram from '../../ui/components/Histogram.svelte';
import { mountView } from '../../ui/mount.js';
"use strict";

import { PerfTrace } from './perf-trace.js';
import { getIntegerCounts, hasIntegerCounts, signedPlaneCounts, isCountable, type CountableArray } from './histogram-counts.js';
import { ImageRenderer, NormalizationHelper } from './normalization-helper.js';
import type { SettingsManager } from './settings-manager.js';
import { HistogramRange, type RangeHandles } from './histogram-range.js';
import type { HistogramHighlight } from './histogram-highlight.js';

interface VsCodeApi {
	postMessage: (msg: any) => any;
}

/**
 * Histogram Overlay Module
 * Provides interactive histogram visualization for images
 */
/** Channel statistics take their colour from the theme, so they stay readable on light panels. */
const HISTOGRAM_STAT_COLORS = ['var(--histogram-stat-red, #ff6666)', 'var(--histogram-stat-green, #66ff66)', 'var(--histogram-stat-blue, #6666ff)'];

export interface HistogramUi {
  host: HistogramOverlay;
  tooltipTitle: string;
  tooltipRows: { text: string; color: string | null }[];
  statsRows: { text: string; color?: string }[];
  nanCount: number;
  handles: RangeHandles | null;
  highlighting: boolean;
}
export class HistogramOverlay {
  private view!: ReturnType<typeof mountView<HistogramUi>>;
  private ui: HistogramUi = { host: this, tooltipTitle: '', tooltipRows: [], statsRows: [], nanCount: 0, handles: null, highlighting: false };
	settingsManager: SettingsManager;
	vscode: VsCodeApi;
	overlay: HTMLDivElement | null;
	canvas: HTMLCanvasElement | null;
	ctx: CanvasRenderingContext2D | null;
	isVisible: boolean;
	histogramData: HistogramData | null;
	numBins: number;
	scaleMode: 'linear' | 'sqrt';
	valueRange: { min: number, max: number, isFloat: boolean };
	originalStats: OriginalStats | null;
	hoveredBin: number;
	tooltip: HTMLDivElement | null;
	minLabel: HTMLSpanElement | null;
	maxLabel: HTMLSpanElement | null;
	themeObserver!: MutationObserver;
	/** The two handles that set the display range. */
	readonly range: HistogramRange;
	/** Lights up the pixels of the bar under the pointer. */
	highlight: HistogramHighlight | null = null;

	/**
	 * @param settingsManager
	 * @param vscode
	 * @param onRangeSettled Bin the image again after a handle was released.
	 */
	constructor(settingsManager: SettingsManager, vscode: VsCodeApi, onRangeSettled: () => void = () => {}) {
		this.settingsManager = settingsManager;
		this.vscode = vscode;

		this.overlay = null;
		this.canvas = null;
		this.ctx = null;
		this.isVisible = false;
		this.histogramData = null;
		this.numBins = 256;
		this.scaleMode = 'sqrt';

		// Value range for bin labeling (set during computation)
		this.valueRange = { min: 0, max: 255, isFloat: false };
		// Original value stats (before gamma/brightness transformation)
		this.originalStats = null;

		// UI state
		this.hoveredBin = -1;

		this.tooltip = null;
		this.minLabel = null;
		this.maxLabel = null;

		this.range = new HistogramRange(() => this.settingsManager.settings, message => this.vscode.postMessage(message),
			() => { this.showHandles(); this.updateRangeLabels(); }, onRangeSettled);
		this.createOverlay();
	}

	/**
	 * Create the histogram overlay DOM structure
	 */
	createOverlay(): void {
		this.view = mountView(Histogram, this.ui);
    this.ctx = this.canvas!.getContext('2d');

		// Observe theme changes
		this.themeObserver = new MutationObserver(() => {
			this.render();
			this.updateStatsDisplay();
		});
		this.themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
	}

	/**
	 * Handle mouse move over canvas
	 * @param e
	 */
	handleMouseMove(e: MouseEvent): void {
		if (!this.histogramData || !this.canvas) return;

		const rect = this.canvas.getBoundingClientRect();
		const scaleX = this.canvas.width / rect.width;
		const x = (e.clientX - rect.left) * scaleX;
		const width = this.canvas.width;
		const padding = 5;
		const graphWidth = width - 2 * padding;

		// Calculate bin index
		// x = padding + binIndex * binWidth
		// binIndex = (x - padding) / binWidth
		const binWidth = graphWidth / this.numBins;
		let binIndex = Math.floor((x - padding) / binWidth);

		// Clamp bin index
		binIndex = Math.max(0, Math.min(binIndex, this.numBins - 1));

		if (this.hoveredBin !== binIndex) {
			this.hoveredBin = binIndex;
			this.render();
		}

		this.highlight?.point(this.channelHistograms.length ? -1 : binIndex, this.range.handles?.axis);

		// Update tooltip
		this.updateTooltip(e.clientX, e.clientY, binIndex);
	}

	/**
	 * Handle mouse leave canvas
	 */
	handleMouseLeave(): void {
		this.highlight?.point(-1);
		this.hoveredBin = -1;
		if (this.tooltip) this.tooltip.style.display = 'none';
		this.render();
	}

	/**
	 * Format a value for display based on whether it's float or integer
	 * @param value - The value to format
	 * @param isFloat - Whether to format as float
	 * @returns Formatted value
	 */
	formatValue(value: number, isFloat: boolean): string {
		if (isFloat) {
			// For float values, use appropriate precision
			if (Math.abs(value) < 0.001 || Math.abs(value) >= 1000) {
				return value.toExponential(2);
			}
			return value.toPrecision(4);
		}
		return Math.round(value).toString();
	}

	/**
	 * Convert bin index to original value
	 * @param binIndex - Bin index (0-255)
	 * @returns Original value
	 */
	binToValue(binIndex: number): number {
		const { min, max } = this.valueRange;
		return min + (binIndex / 255) * (max - min);
	}

	/**
	 * Update tooltip content and position
	 * @param clientX
	 * @param clientY
	 * @param binIndex
	 */
	updateTooltip(clientX: number, clientY: number, binIndex: number): void {
		if (!this.histogramData || binIndex < 0) return;

		const rCount = this.histogramData.r[binIndex] ?? 0;
		const gCount = this.histogramData.g[binIndex] ?? 0;
		const bCount = this.histogramData.b[binIndex] ?? 0;

		if (!this.tooltip) return;



		// Calculate the value range for this bin
		const { min, max, isFloat } = this.valueRange;
		const totalRange = max - min;
		const binWidth = totalRange / 256;
		const binStart = min + binIndex * binWidth;
		const binEnd = binStart + binWidth;

		let tooltipTitle = '';
		
		// Check if we have a 1:1 mapping (256 integer values for 256 bins)
		// This is true when: range is 255 (0-255) or 65535 (0-65535) and not float
		const isOneToOne = !isFloat && (totalRange === 255 || totalRange === 256);
		
		if (isFloat) {
			// Float: always show range
			tooltipTitle = `Value: ${this.formatValue(binStart, true)} - ${this.formatValue(binEnd, true)}`;
		} else if (isOneToOne) {
			// 1:1 mapping (e.g., uint8 0-255): show single value
			tooltipTitle = `Value: ${binIndex + Math.round(min)}`;
		} else {
			// Integer with range mapping: show range
			const startInt = Math.floor(binStart);
			const endInt = Math.floor(binEnd);
			if (startInt === endInt) {
				tooltipTitle = `Value: ${startInt}`;
			} else {
				tooltipTitle = `Value: ${startInt} - ${endInt}`;
			}
		}
    const isGrayscale = rCount === gCount && gCount === bCount;
    const row = (label: string, count: number, color: string | null) => ({ text: `${label}: ${count.toLocaleString()}`, color });
    this.ui = { ...this.ui, tooltipTitle, tooltipRows: isGrayscale ? [row('Count', rCount, null)] : [row('R', rCount, '#ff8888'), row('G', gCount, '#88ff88'), row('B', bCount, '#8888ff')] };
    this.view.update(this.ui);

		this.tooltip.style.display = 'block';

		// Position tooltip near mouse but keep within viewport
		if (!this.overlay) return;
		const overlayRect = this.overlay.getBoundingClientRect();
		const tooltipX = clientX - overlayRect.left + 10;
		const tooltipY = clientY - overlayRect.top + 10;

		this.tooltip.style.left = `${tooltipX}px`;
		this.tooltip.style.top = `${tooltipY}px`;
	}

	/**
	 * Show the histogram overlay
	 * @param skipNotification - Skip sending visibility notification (used when restoring state)
	 */
	show(skipNotification = false): void {
		this.isVisible = true;
		if (this.overlay) this.overlay.style.display = 'flex';
		if (!skipNotification) {
			this.vscode.postMessage({ type: 'histogramVisibilityChanged', isVisible: true });
		}
	}

	/**
	 * Hide the histogram overlay
	 * @param skipNotification - Skip sending visibility notification (used when restoring state)
	 */
	hide(skipNotification = false): void {
		this.highlight?.clear();
		this.isVisible = false;
		if (this.overlay) this.overlay.style.display = 'none';
		if (!skipNotification) {
			this.vscode.postMessage({ type: 'histogramVisibilityChanged', isVisible: false });
		}
	}

	/**
	 * Toggle histogram visibility
	 */
	toggle(): void {
		if (this.isVisible) {
			this.hide();
		} else {
			this.show();
		}
	}

	toggleHighlight(): void {
		if (!this.highlight) { return; }
		this.highlight.setEnabled(!this.highlight.enabled);
		this.ui = { ...this.ui, highlighting: this.highlight.enabled };
		this.view.update(this.ui);
	}

	/**
	 * Toggle between linear and sqrt scale
	 */
	toggleScaleMode(button: HTMLElement): void {
		const modes: ('linear' | 'sqrt')[] = ['linear', 'sqrt'];
		const currentIndex = modes.indexOf(this.scaleMode);
		this.scaleMode = modes[(currentIndex + 1) % modes.length];

		let label = 'Linear';
		if (this.scaleMode === 'sqrt') label = 'Sqrt';

		button.textContent = `${label} Mode`;
		this.render();
		
		// Notify extension of scale mode change for global persistence
		this.vscode.postMessage({
			type: 'histogramScaleModeChanged',
			mode: this.scaleMode
		});
	}

	private signedCounts(options: HistogramOptions, build: boolean): Uint32Array | null {
		if (options.isFloat || options.channels !== 1 || options.forceScan
			|| (options.typeMin !== -32768 && options.typeMin !== -128)) { return null; }
		const data = options.planarData?.[0] ?? options.rawData;
		return data instanceof Float32Array && data.length >= 65536 ? signedPlaneCounts(data, build) : null;
	}

	/**
	 * Describe how an 8/16-bit integer source maps onto the R/G/B histogram
	 * slots, mirroring the layout rules of the scan in `computeHistogram`.
	 * Returns null for anything the count table cannot reproduce exactly
	 * (float or wider carriers, ragged planes, partial trailing pixels).
	 */
	private integerCountLayout(options: HistogramOptions): {
		sources: CountableArray[]; channels: number; interleaved: boolean;
		slotSource: [number, number, number]; slotCounted: [boolean, boolean, boolean]; gray: boolean;
	} | null {
		// Independent channel counts cannot identify a pixel with nodata in another band.
		if (options.nodataValue !== undefined && options.channels !== 1) { return null; }
		const { rawData, planarData } = options;
		if (planarData) {
			const n = planarData.length;
			if (n === 0) { return null; }
			const len = planarData[0].length;
			const used = planarData.slice(0, Math.min(n, 3));
			if (!used.every(plane => isCountable(plane) && plane.length === len)) { return null; }
			const sources = used as CountableArray[];
			if (n === 1) {
				return { sources, channels: 1, interleaved: false, slotSource: [0, 0, 0], slotCounted: [true, false, false], gray: true };
			}
			return { sources, channels: n, interleaved: false, slotSource: [0, 1, n > 2 ? 2 : 0], slotCounted: [true, true, true], gray: false };
		}
		if (!rawData || !isCountable(rawData)) { return null; }
		const channels = options.channels || 3;
		if (!Number.isInteger(channels) || channels < 1 || rawData.length % channels !== 0) { return null; }
		if (channels === 1) {
			return { sources: [rawData], channels, interleaved: true, slotSource: [0, 0, 0], slotCounted: [true, false, false], gray: true };
		}
		return {
			sources: [rawData], channels, interleaved: true,
			slotSource: [0, 1, channels > 2 ? 2 : 0], slotCounted: [true, true, channels > 2], gray: false,
		};
	}

	/**
	 * True when an exact count table for this data already exists, so a
	 * histogram can be computed exactly without any scan of the samples.
	 */
	hasExactCounts(options: HistogramOptions): boolean {
		if (this.signedCounts(options, false)) { return true; }
		const layout = this.integerCountLayout(options);
		return !!layout && hasIntegerCounts(layout.sources, layout.channels, layout.interleaved);
	}

	/**
	 * Compute histogram from raw image data.
	 * OPTIMIZED: Uses LUT for integers, TypedArrays, and inlined processing.
	 * Processes ALL pixels (no sampling) for exact results.
	 *
	 * @param imageData - Canvas ImageData (fallback if no raw data)
	 * @param options
	 */
	computeHistogram(imageData: ImageData | null, options: HistogramOptions = {}): HistogramData | null {
		if (!imageData && !options.rawData && !options.planarData) return null;

		const startTime = performance.now();
		const sampleStep = Math.max(1, Math.floor(options.sampleStep || 1));

		// A sliced exact scan (`range` + `carry`) continues the bins and running
		// stats of the slices before it, in the same order as one full scan.
		const carry = options.carry;
		const rangeStart = options.range?.start ?? 0;
		const rangeEnd = options.range?.end ?? Infinity;

		// Use TypedArrays for bins (much faster than regular arrays)
		const histR = carry?.r ?? new Uint32Array(256);
		const histG = carry?.g ?? new Uint32Array(256);
		const histB = carry?.b ?? new Uint32Array(256);
		const histLum = new Uint32Array(256);
		let nanCount = carry?.nanCount ?? 0;

		const settings = options.settings || this.settingsManager.settings;
		const isGammaMode = settings.normalization?.gammaMode || false;
		const isFloat = options.isFloat || false;
		const typeMin = options.typeMin ?? 0;
		const typeMax = options.typeMax ?? (isFloat ? 1.0 : 255);
		const nodata = options.nodataValue ?? NaN;
		let { min: normMin, max: normMax } = NormalizationHelper.getNormalizationRange(
			settings, options.stats, (isGammaMode && options.gammaMax) || typeMax, isFloat, typeMin);
		if (options.axis) { ({ min: normMin, max: normMax } = options.axis); }

		this.valueRange = { min: normMin, max: normMax, isFloat: isFloat };

		const range = normMax - normMin;
		const invRange = range > 0 ? 1.0 / range : 0;

		const hasRawData = !!(options.rawData || options.planarData);
		let totalPixels = 0;
		if (options.planarData) {
			totalPixels = options.planarData[0].length;
		} else if (options.rawData) {
			totalPixels = options.rawData.length / (options.channels || 3);
		} else if (imageData) {
			totalPixels = imageData.width * imageData.height;
		}

		// Track stats
		let origMinR = Infinity, origMaxR = -Infinity, origSumR = 0, origCountR = 0;
		let origMinG = Infinity, origMaxG = -Infinity, origSumG = 0, origCountG = 0;
		let origMinB = Infinity, origMaxB = -Infinity, origSumB = 0, origCountB = 0;
		if (carry) {
			[origMinR, origMaxR, origSumR, origCountR] = carry.statsR;
			[origMinG, origMaxG, origSumG, origCountG] = carry.statsG;
			[origMinB, origMaxB, origSumB, origCountB] = carry.statsB;
		}

		const transform = isGammaMode && hasRawData && !NormalizationHelper.isIdentityTransformation(settings);
		const useIntegerLUT = transform && !isFloat && typeMin === 0 && typeMax <= 65535;
		const useFloatLUT = transform && !useIntegerLUT;
		const intTypeMax = typeMax > 255 ? 65535 : 255;
		const floatLut = useFloatLUT ? ImageRenderer.floatDisplayLut(settings, normMin, normMax) : null;
		const floatToLutScale = floatLut?.scale ?? 0;
		const safeLut = (options.lut ?? floatLut?.lut ?? (useIntegerLUT
			? ImageRenderer.displayLut(settings, intTypeMax === 255 ? 8 : 16, intTypeMax, normMin, normMax)
			: null)) as Uint8Array;
		if (transform) { PerfTrace.mark('histogram-lut'); }

		// 8/16-bit integer data: derive everything from exact per-value counts
		// (built once per image). The counts are exact, so a sampled request
		// is only served from them when they already exist; a cold sampled
		// request keeps the cheap strided scan.
		const signed = carry ? null : this.signedCounts(options, sampleStep === 1);
		const countLayout = options.forceScan || carry ? null : this.integerCountLayout(options);
		const useCounts = !!countLayout
			&& (sampleStep === 1 || hasIntegerCounts(countLayout.sources, countLayout.channels, countLayout.interleaved));

		if (signed || (useCounts && countLayout)) {
			const counts = signed ? [signed] : getIntegerCounts(countLayout!.sources, countLayout!.channels, countLayout!.interleaved).counts;
			const binned: Uint32Array[] = [];
			const stat: { min: number, max: number, sum: number, count: number }[] = [];
			for (const table of counts) {
				const hist = new Uint32Array(256);
				let min = Infinity, max = -Infinity, sum = 0, count = 0;
				for (let index = 0; index < table.length; index++) {
					const c = table[index];
					if (c === 0) { continue; }
					const v = signed ? index - 32768 : index;
					if (v === nodata) { nanCount += c; continue; }
					let bin: number;
					if (useIntegerLUT) {
						bin = safeLut[Math.max(0, Math.min(intTypeMax, v | 0))];
					} else if (useFloatLUT) {
						bin = safeLut[Math.max(0, Math.min(65535, Math.round((v - normMin) * floatToLutScale)))];
					} else {
						bin = Math.max(0, Math.min(255, Math.round((v - normMin) * invRange * 255)));
					}
					hist[bin] += c;
					if (v < min) min = v;
					if (v > max) max = v;
					sum += v * c;
					count += c;
				}
				binned.push(hist);
				stat.push({ min, max, sum, count });
			}
			const { slotSource, slotCounted, gray } = countLayout ?? { slotSource: [0, 0, 0], slotCounted: [true, false, false], gray: true };
			histR.set(binned[slotSource[0]]);
			histG.set(binned[slotSource[1]]);
			histB.set(binned[slotSource[2]]);
			const none = { min: Infinity, max: -Infinity, sum: 0, count: 0 };
			const pick = (slot: number) => (slotCounted[slot] || gray ? stat[slotSource[slot]] : none);
			({ min: origMinR, max: origMaxR, sum: origSumR, count: origCountR } = pick(0));
			({ min: origMinG, max: origMaxG, sum: origSumG, count: origCountG } = pick(1));
			({ min: origMinB, max: origMaxB, sum: origSumB, count: origCountB } = pick(2));
		} else if (options.rawData || options.planarData) {
			const { rawData, planarData } = options;
			const channels = options.channels || 3;
			const isGrayscale = channels === 1 || (planarData && planarData.length === 1);

			if (isGrayscale) {
				const grayData = planarData ? planarData[0] : rawData;
				if (grayData) {
					const begin = rangeStart;
					const len = Math.min(grayData.length, rangeEnd);
					if (useIntegerLUT) {
						for (let i = begin; i < len; i += sampleStep) {
							const value = grayData[i];
							if (!Number.isFinite(value) || value === nodata) { nanCount++; continue; }
							histR[safeLut[Math.max(0, Math.min(intTypeMax, value | 0))]]++;
							if (value < origMinR) origMinR = value;
							if (value > origMaxR) origMaxR = value;
							origSumR += value;
							origCountR++;
						}
					} else if (useFloatLUT) {
						for (let i = begin; i < len; i += sampleStep) {
							const value = grayData[i];
							if (!Number.isFinite(value) || value === nodata) { nanCount++; continue; }
							const lutIdx = Math.max(0, Math.min(65535, Math.round((value - normMin) * floatToLutScale)));
							histR[safeLut[lutIdx]]++;
							if (value < origMinR) origMinR = value;
							if (value > origMaxR) origMaxR = value;
							origSumR += value;
							origCountR++;
						}
					} else {
						for (let i = begin; i < len; i += sampleStep) {
							const value = grayData[i];
							if (!Number.isFinite(value) || value === nodata) { nanCount++; continue; }
							const bin = Math.max(0, Math.min(255, Math.round((value - normMin) * invRange * 255)));
							histR[bin]++;
							if (value < origMinR) origMinR = value;
							if (value > origMaxR) origMaxR = value;
							origSumR += value;
							origCountR++;
						}
					}
					histG.set(histR);
					histB.set(histR);
				}
			} else if (planarData) {
				const begin = rangeStart;
				const len = Math.min(planarData[0].length, rangeEnd);
				const rCh = planarData[0];
				const gCh = planarData.length > 1 ? planarData[1] : rCh;
				const bCh = planarData.length > 2 ? planarData[2] : rCh;

				if (useIntegerLUT) {
					// Fast path: integer data with LUT - process ALL pixels
				for (let i = begin; i < len; i += sampleStep) {
						const rv = rCh[i], gv = gCh[i], bv = bCh[i];
						if (!Number.isFinite(rv) || !Number.isFinite(gv) || !Number.isFinite(bv) || rv === nodata || gv === nodata || bv === nodata) { nanCount++; continue; }
						
						histR[safeLut[Math.max(0, Math.min(intTypeMax, rv | 0))]]++;
						histG[safeLut[Math.max(0, Math.min(intTypeMax, gv | 0))]]++;
						histB[safeLut[Math.max(0, Math.min(intTypeMax, bv | 0))]]++;
						
						if (rv < origMinR) origMinR = rv;
						if (rv > origMaxR) origMaxR = rv;
						origSumR += rv; origCountR++;
						if (!isGrayscale) {
							if (gv < origMinG) origMinG = gv;
							if (gv > origMaxG) origMaxG = gv;
							origSumG += gv; origCountG++;
							if (bv < origMinB) origMinB = bv;
							if (bv > origMaxB) origMaxB = bv;
							origSumB += bv; origCountB++;
						}
					}
				} else if (useFloatLUT) {
					// Float data with LUT - quantize to 16-bit and lookup
					for (let i = begin; i < len; i += sampleStep) {
						const rv = rCh[i], gv = gCh[i], bv = bCh[i];
						if (!Number.isFinite(rv) || !Number.isFinite(gv) || !Number.isFinite(bv) || rv === nodata || gv === nodata || bv === nodata) { nanCount++; continue; }
						
						// Quantize to 0-65535 and lookup in LUT
						const rIdx = Math.max(0, Math.min(65535, Math.round((rv - normMin) * floatToLutScale)));
						const gIdx = Math.max(0, Math.min(65535, Math.round((gv - normMin) * floatToLutScale)));
						const bIdx = Math.max(0, Math.min(65535, Math.round((bv - normMin) * floatToLutScale)));
						
						histR[safeLut[rIdx]]++;
						histG[safeLut[gIdx]]++;
						histB[safeLut[bIdx]]++;
						
						if (rv < origMinR) origMinR = rv;
						if (rv > origMaxR) origMaxR = rv;
						origSumR += rv; origCountR++;
						if (!isGrayscale) {
							if (gv < origMinG) origMinG = gv;
							if (gv > origMaxG) origMaxG = gv;
							origSumG += gv; origCountG++;
							if (bv < origMinB) origMinB = bv;
							if (bv > origMaxB) origMaxB = bv;
							origSumB += bv; origCountB++;
						}
				}
			} else {
					// Non-gamma mode (no transformation needed) - process ALL pixels
					for (let i = begin; i < len; i += sampleStep) {
						const rv = rCh[i], gv = gCh[i], bv = bCh[i];
						if (!Number.isFinite(rv) || !Number.isFinite(gv) || !Number.isFinite(bv) || rv === nodata || gv === nodata || bv === nodata) { nanCount++; continue; }
						
						// Just normalize to 0-255 bins
						const rBin = Math.max(0, Math.min(255, Math.round((rv - normMin) * invRange * 255)));
						const gBin = Math.max(0, Math.min(255, Math.round((gv - normMin) * invRange * 255)));
						const bBin = Math.max(0, Math.min(255, Math.round((bv - normMin) * invRange * 255)));
						
						histR[rBin]++;
						histG[gBin]++;
						histB[bBin]++;
						
						if (rv < origMinR) origMinR = rv;
						if (rv > origMaxR) origMaxR = rv;
						origSumR += rv; origCountR++;
						if (!isGrayscale) {
							if (gv < origMinG) origMinG = gv;
							if (gv > origMaxG) origMaxG = gv;
							origSumG += gv; origCountG++;
							if (bv < origMinB) origMinB = bv;
							if (bv > origMaxB) origMaxB = bv;
							origSumB += bv; origCountB++;
						}
					}
				}
			} else if (rawData) {
				const begin = rangeStart * channels;
				const len = Math.min(rawData.length, rangeEnd * channels);

				if (useIntegerLUT) {
					// Fast path with LUT - process ALL pixels
				for (let i = begin; i < len; i += channels * sampleStep) {
						const rv = rawData[i];
						const gv = channels > 1 ? rawData[i + 1] : rv;
						const bv = channels > 2 ? rawData[i + 2] : rv;
						if (!Number.isFinite(rv) || !Number.isFinite(gv) || !Number.isFinite(bv) || rv === nodata || gv === nodata || bv === nodata) { nanCount++; continue; }
						
						histR[safeLut[Math.max(0, Math.min(intTypeMax, rv | 0))]]++;
						histG[safeLut[Math.max(0, Math.min(intTypeMax, gv | 0))]]++;
						histB[safeLut[Math.max(0, Math.min(intTypeMax, bv | 0))]]++;
						
						if (rv < origMinR) origMinR = rv;
						if (rv > origMaxR) origMaxR = rv;
						origSumR += rv; origCountR++;
						if (channels > 1) {
							if (gv < origMinG) origMinG = gv;
							if (gv > origMaxG) origMaxG = gv;
							origSumG += gv; origCountG++;
							if (channels > 2) {
								if (bv < origMinB) origMinB = bv;
								if (bv > origMaxB) origMaxB = bv;
								origSumB += bv; origCountB++;
							}
				}
			}
				} else if (useFloatLUT) {
					// Float data with LUT - quantize and lookup
					for (let i = begin; i < len; i += channels * sampleStep) {
						const rv = rawData[i];
						const gv = channels > 1 ? rawData[i + 1] : rv;
						const bv = channels > 2 ? rawData[i + 2] : rv;
						if (!Number.isFinite(rv) || !Number.isFinite(gv) || !Number.isFinite(bv) || rv === nodata || gv === nodata || bv === nodata) { nanCount++; continue; }
						
						const rIdx = Math.max(0, Math.min(65535, Math.round((rv - normMin) * floatToLutScale)));
						const gIdx = Math.max(0, Math.min(65535, Math.round((gv - normMin) * floatToLutScale)));
						const bIdx = Math.max(0, Math.min(65535, Math.round((bv - normMin) * floatToLutScale)));
						
						histR[safeLut[rIdx]]++;
						histG[safeLut[gIdx]]++;
						histB[safeLut[bIdx]]++;
						
						if (rv < origMinR) origMinR = rv;
						if (rv > origMaxR) origMaxR = rv;
						origSumR += rv; origCountR++;
						if (channels > 1) {
							if (gv < origMinG) origMinG = gv;
							if (gv > origMaxG) origMaxG = gv;
							origSumG += gv; origCountG++;
							if (channels > 2) {
								if (bv < origMinB) origMinB = bv;
								if (bv > origMaxB) origMaxB = bv;
								origSumB += bv; origCountB++;
							}
						}
					}
				} else {
					// Non-gamma mode - just normalize to bins
					for (let i = begin; i < len; i += channels * sampleStep) {
						const rv = rawData[i];
						const gv = channels > 1 ? rawData[i + 1] : rv;
						const bv = channels > 2 ? rawData[i + 2] : rv;
						if (!Number.isFinite(rv) || !Number.isFinite(gv) || !Number.isFinite(bv) || rv === nodata || gv === nodata || bv === nodata) { nanCount++; continue; }
						
						const rBin = Math.max(0, Math.min(255, Math.round((rv - normMin) * invRange * 255)));
						const gBin = Math.max(0, Math.min(255, Math.round((gv - normMin) * invRange * 255)));
						const bBin = Math.max(0, Math.min(255, Math.round((bv - normMin) * invRange * 255)));
						
						histR[rBin]++;
						histG[gBin]++;
						histB[bBin]++;
						
						if (rv < origMinR) origMinR = rv;
						if (rv > origMaxR) origMaxR = rv;
						origSumR += rv; origCountR++;
						if (channels > 1) {
							if (gv < origMinG) origMinG = gv;
							if (gv > origMaxG) origMaxG = gv;
							origSumG += gv; origCountG++;
							if (channels > 2) {
								if (bv < origMinB) origMinB = bv;
								if (bv > origMaxB) origMaxB = bv;
								origSumB += bv; origCountB++;
							}
						}
					}
				}
			}

			// For grayscale, copy R stats to G and B
			if (isGrayscale) {
				origMinG = origMinB = origMinR;
				origMaxG = origMaxB = origMaxR;
				origSumG = origSumB = origSumR;
				origCountG = origCountB = origCountR;
			}
		} else if (imageData) {
			// Fallback: use 8-bit Canvas ImageData (already transformed)
			this.valueRange = { min: 0, max: 255, isFloat: false };
			const data = imageData.data;
			const len = data.length;
			
			// Process ALL pixels
			for (let i = 0; i < len; i += 4 * sampleStep) {
				if (data[i + 3] === 0) continue;
				const rv = data[i], gv = data[i + 1], bv = data[i + 2];
				histR[rv]++; histG[gv]++; histB[bv]++;
				
				if (rv < origMinR) origMinR = rv;
				if (rv > origMaxR) origMaxR = rv;
				origSumR += rv; origCountR++;
				if (gv < origMinG) origMinG = gv;
				if (gv > origMaxG) origMaxG = gv;
				origSumG += gv; origCountG++;
				if (bv < origMinB) origMinB = bv;
				if (bv > origMaxB) origMaxB = bv;
				origSumB += bv; origCountB++;
			}
		}

		if (carry) {
			carry.nanCount = nanCount;
			carry.statsR = [origMinR, origMaxR, origSumR, origCountR];
			carry.statsG = [origMinG, origMaxG, origSumG, origCountG];
			carry.statsB = [origMinB, origMaxB, origSumB, origCountB];
		}
		PerfTrace.mark(sampleStep > 1 ? 'histogram-sampled-scan' : 'histogram-scan');

		// Calculate bin-based stats
		const calculateBinStats = (hist: Uint32Array) => {
			let minBin = 0, maxBin = 255, sum = 0, count = 0;
			for (let i = 0; i < 256; i++) {
				if (hist[i] > 0) {
					if (count === 0) minBin = i;
					maxBin = i;
				sum += i * hist[i];
				count += hist[i];
			}
			}
			return { minBin, maxBin, meanBin: count > 0 ? sum / count : 0, total: count };
		};

		// Store original value statistics
		this.originalStats = {
			r: { min: origCountR > 0 ? origMinR : 0, max: origCountR > 0 ? origMaxR : 0, mean: origCountR > 0 ? origSumR / origCountR : 0, total: origCountR },
			g: { min: origCountG > 0 ? origMinG : 0, max: origCountG > 0 ? origMaxG : 0, mean: origCountG > 0 ? origSumG / origCountG : 0, total: origCountG },
			b: { min: origCountB > 0 ? origMinB : 0, max: origCountB > 0 ? origMaxB : 0, mean: origCountB > 0 ? origSumB / origCountB : 0, total: origCountB }
		};

		// Luminance histogram
		const isGrayscale = histR.every((v, i) => v === histG[i] && v === histB[i]);
		if (isGrayscale) {
			histLum.set(histR);
		} else {
			for (let i = 0; i < 256; i++) {
				histLum[i] = Math.round(0.299 * histR[i] + 0.587 * histG[i] + 0.114 * histB[i]);
			}
		}

		if (!carry) console.log(`[Histogram] ${(performance.now() - startTime).toFixed(1)}ms (${totalPixels} pixels${sampleStep > 1 ? `, sampled every ${sampleStep}` : ''})`);
		PerfTrace.mark('histogram-stats');

		return {
			r: histR, g: histG, b: histB, luminance: histLum,
			nanCount,
			stats: {
				r: calculateBinStats(histR),
				g: calculateBinStats(histG),
				b: calculateBinStats(histB),
				luminance: calculateBinStats(histLum)
			}
		};
	}

	/**
	 * Update histogram with new data
	 * @param imageData
	 * @param options
	 */
	update(imageData: ImageData | null, options: HistogramOptions = {}): void {
		if (!options.axis) { this.range.handles = null; }
		this.histogramData = this.computeHistogram(imageData, options);
		if (this.isVisible) {
			this.render();
		}
	}

	/**
	 * Exact histogram of raw samples, scanned in slices that yield to the event
	 * loop in between, so settings changes stay responsive on large float
	 * images. Bins and stats equal one full scan: the slices run in order and
	 * continue the same running sums. Integer data that the count tables serve
	 * is computed in one call, since that builds the table it reuses later.
	 * Resolves false, leaving the shown histogram untouched, once `isCurrent`
	 * says a newer request replaced this one.
	 */
	async updateInSlices(options: HistogramOptions, isCurrent: () => boolean, slicePixels = 500_000): Promise<boolean> {
		const { rawData, planarData } = options;
		const total = planarData ? (planarData[0]?.length ?? 0) : rawData ? Math.ceil(rawData.length / (options.channels || 3)) : 0;
		const counted = !options.forceScan && (!!this.integerCountLayout(options)
			|| (!options.isFloat && options.channels === 1 && (options.typeMin === -32768 || options.typeMin === -128)));
		if (counted || total <= slicePixels) {
			this.update(null, options);
			return true;
		}
		const carry: HistogramCarry = {
			r: new Uint32Array(256), g: new Uint32Array(256), b: new Uint32Array(256), nanCount: 0,
			statsR: [Infinity, -Infinity, 0, 0], statsG: [Infinity, -Infinity, 0, 0], statsB: [Infinity, -Infinity, 0, 0],
		};
		const shownStats = this.originalStats;
		const shownRange = this.valueRange;
		const startTime = performance.now();
		let result: HistogramData | null = null;
		for (let start = 0; start < total; start += slicePixels) {
			if (start > 0) {
				// The intermediate slices must not leak partial stats into a render.
				this.originalStats = shownStats;
				this.valueRange = shownRange;
				await yieldToEventLoop();
				if (!isCurrent()) { return false; }
			}
			result = this.computeHistogram(null, { ...options, range: { start, end: start + slicePixels }, carry });
		}
		console.log(`[Histogram] ${(performance.now() - startTime).toFixed(1)}ms in slices (${total} pixels)`);
		this.histogramData = result;
		if (this.isVisible) {
			this.render();
		}
		return true;
	}

	/** Rendering bins over the display range; the handles may need a wider axis. */
	canUsePrecomputed({ valueRange }: HistogramSnapshot, axis: { min: number, max: number } | null | undefined): boolean {
		if (!axis || !valueRange) { return true; }
		const tolerance = (axis.max - axis.min) * 1e-6;
		return Math.abs(valueRange.min - axis.min) <= tolerance && Math.abs(valueRange.max - axis.max) <= tolerance;
	}

	/**
	 * Use a histogram computed during image rendering.
	 * @param precomputed
	 */
	updateFromPrecomputed(precomputed: HistogramSnapshot): void {
		this.histogramData = precomputed.histogramData;
		if (precomputed.originalStats) {
			this.originalStats = precomputed.originalStats;
		}
		if (precomputed.valueRange) {
			this.valueRange = precomputed.valueRange;
		}
		if (this.isVisible) {
			this.render();
		}
	}

	/**
	 * Show one histogram per channel, each over that channel's own display range.
	 *
	 * A separate path from the RGB binning above, because the question is
	 * different. That one describes the *rendered* image, so it bins everything
	 * on one axis. Here each channel has its own black and white point — the
	 * whole premise of compositing — so a shared axis would put a dim channel in
	 * the leftmost few pixels and say nothing useful about it. Each curve is
	 * therefore drawn against its own range and tinted with its own colour, and
	 * the display range is marked so the sliders in the Channels panel and the
	 * distribution can be read together.
	 */
	updateFromChannels(channels: {
		name: string;
		color: string;
		min: number;
		max: number;
		visible: boolean;
		data: ArrayLike<number>;
	}[]): void {
		this.channelHistograms = [];
		const BINS = 256;

		for (const channel of channels) {
			if (!channel.visible) { continue; }
			const counts = new Int32Array(BINS);
			const span = channel.max - channel.min;
			const scale = span !== 0 ? BINS / span : 0;
			// Subsample large planes: the shape of a distribution is not improved
			// by binning every one of sixteen million samples, and the overlay
			// redraws on every slider move.
			const step = Math.max(1, Math.floor(channel.data.length / 500_000));
			let total = 0;
			for (let i = 0; i < channel.data.length; i += step) {
				const value = Number(channel.data[i]);
				if (!Number.isFinite(value)) { continue; }
				let bin = Math.floor((value - channel.min) * scale);
				// Out-of-range samples land in the end bins rather than being
				// dropped, so clipping is visible as a spike instead of silently
				// vanishing.
				if (bin < 0) { bin = 0; }
				if (bin >= BINS) { bin = BINS - 1; }
				counts[bin]++;
				total++;
			}
			this.channelHistograms.push({
				name: channel.name,
				color: channel.color,
				min: channel.min,
				max: channel.max,
				counts,
				total,
			});
		}

		if (this.isVisible) { this.render(); }
	}

	/** Leave per-channel mode and go back to describing the rendered image. */
	clearChannelHistograms(): void {
		if (this.channelHistograms.length === 0) { return; }
		this.channelHistograms = [];
		if (this.isVisible) { this.render(); }
	}

	private channelHistograms: {
		name: string;
		color: string;
		min: number;
		max: number;
		counts: Int32Array;
		total: number;
	}[] = [];

	/**
	 * Draw the per-channel curves.
	 *
	 * Returns false when there is nothing in per-channel mode, so `render()` can
	 * fall through to the ordinary path.
	 */
	private renderChannelHistograms(): boolean {
		if (this.channelHistograms.length === 0 || !this.ctx || !this.canvas) { return false; }

		const ctx = this.ctx;
		const width = this.canvas.width;
		const height = this.canvas.height;
		const padding = 5;
		const graphWidth = width - 2 * padding;
		const graphHeight = height - 2 * padding;

		ctx.clearRect(0, 0, width, height);

		const useSqrt = this.scaleMode === 'sqrt';
		for (const channel of this.channelHistograms) {
			let peak = 1;
			for (let i = 0; i < channel.counts.length; i++) {
				if (channel.counts[i] > peak) { peak = channel.counts[i]; }
			}
			const scaleCount = (count: number) => {
				const normalised = count / peak;
				return (useSqrt ? Math.sqrt(normalised) : normalised) * graphHeight;
			};

			ctx.strokeStyle = channel.color;
			ctx.lineWidth = 1.25;
			ctx.globalAlpha = 0.9;
			ctx.beginPath();
			for (let bin = 0; bin < channel.counts.length; bin++) {
				const x = padding + (bin / (channel.counts.length - 1)) * graphWidth;
				const y = padding + graphHeight - scaleCount(channel.counts[bin]);
				if (bin === 0) { ctx.moveTo(x, y); } else { ctx.lineTo(x, y); }
			}
			ctx.stroke();

			// A translucent fill makes overlapping channels readable; outlines
			// alone become a tangle past two or three.
			ctx.globalAlpha = 0.18;
			ctx.fillStyle = channel.color;
			ctx.lineTo(padding + graphWidth, padding + graphHeight);
			ctx.lineTo(padding, padding + graphHeight);
			ctx.closePath();
			ctx.fill();
			ctx.globalAlpha = 1;
		}

		// Each curve already spans its own range, so the axis is "0 % to 100 % of
		// this channel's display range" and the same for all of them.
		ctx.fillStyle = 'rgba(160, 160, 160, 0.85)';
		ctx.font = '9px var(--vscode-editor-font-family, monospace)';
		ctx.textAlign = 'left';
		ctx.fillText('black point', padding + 1, height - 1);
		ctx.textAlign = 'right';
		ctx.fillText('white point', padding + graphWidth - 1, height - 1);

		return true;
	}

	/**
	 * Render the histogram to canvas
	 */
	render(): void {
		if (this.renderChannelHistograms()) { this.range.handles = null; this.showHandles(); return; }
		if (!this.histogramData || !this.ctx || !this.canvas) return;

		const width = this.canvas.width;
		const height = this.canvas.height;
		const padding = 5;
		const graphHeight = height - 2 * padding;
		const graphWidth = width - 2 * padding;

		// Check if dark theme
		const bgColor = getComputedStyle(document.body).getPropertyValue('--vscode-editor-background') || '#1e1e1e';
		let isDarkTheme = true;

		// Simple brightness check
		if (bgColor.startsWith('#')) {
			const r = parseInt(bgColor.substr(1, 2), 16);
			const g = parseInt(bgColor.substr(3, 2), 16);
			const b = parseInt(bgColor.substr(5, 2), 16);
			isDarkTheme = (r + g + b) < 384; // < 128 * 3
		} else if (bgColor.startsWith('rgb')) {
			const rgb = bgColor.match(/\d+/g);
			if (rgb && rgb.length >= 3) {
				isDarkTheme = (parseInt(rgb[0]) + parseInt(rgb[1]) + parseInt(rgb[2])) < 384;
			}
		}

		// Clear canvas
		this.ctx.fillStyle = bgColor;
		this.ctx.fillRect(0, 0, width, height);

		// Always use combined RGB histogram
		const histograms = [this.histogramData.r, this.histogramData.g, this.histogramData.b];
		// Use lighter colors for light theme to avoid "too black" look in multiply mode
		const colors = isDarkTheme
			? ['rgba(255, 100, 100, 0.5)', 'rgba(100, 255, 100, 0.5)', 'rgba(100, 100, 255, 0.5)']
			: ['rgba(255, 180, 180, 0.8)', 'rgba(180, 255, 180, 0.8)', 'rgba(180, 180, 255, 0.8)'];

		// Find max value for scaling
		let maxValue = 0;
		for (const hist of histograms) {
			let channelMax = 0;
			for (let i = 0; i < hist.length; i++) {
				if (hist[i] > channelMax) {
					channelMax = hist[i];
				}
			}
			maxValue = Math.max(maxValue, channelMax);
		}

		// Apply scale
		const scaleValue = (val: number) => {
			if (this.scaleMode === 'sqrt') {
				return Math.sqrt(val); // Square root
			}
			return val;
		};

		const scaledMax = scaleValue(maxValue);

		// Setup context for styles
		this.ctx.shadowBlur = 0;
		// Dark theme: screen (additive, overlaps go white/grey). Light theme:
		// pure RGB multiplied on a light panel turns every overlap black, so
		// draw translucent tints over each other and keep each outline readable.
		const lightTints = !isDarkTheme;
		this.ctx.globalCompositeOperation = isDarkTheme ? 'screen' : 'source-over';

		const binWidth = graphWidth / this.numBins;

		for (let h = 0; h < histograms.length; h++) {
			const hist = histograms[h];
			let color = colors[h];

			// Adjust colors for smooth style
			// Pure RGB for additive blending to work correctly (R+G=Y, R+G+B=W)
			if (h === 0) color = '#ff0000'; // Red
			else if (h === 1) color = '#00ff00'; // Green
			else if (h === 2) color = '#0000ff'; // Blue
			else color = '#888888'; // Luminance
			if (lightTints) color = ['rgba(214, 39, 40, 0.35)', 'rgba(44, 160, 44, 0.35)', 'rgba(31, 119, 180, 0.35)'][h] ?? color;

			this.ctx.fillStyle = color;
			this.ctx.strokeStyle = color;
			this.ctx.lineWidth = 2;
			this.ctx.beginPath();

			// Smooth (Curve based)
			this.ctx.moveTo(padding, height - padding); // Start at bottom-left

			// Collect points for smoothing
			const points: { x: number, y: number }[] = [];
			points.push({ x: padding, y: height - padding }); // Start point

			for (let i = 0; i < this.numBins; i++) {
				const x = padding + i * binWidth + (binWidth / 2);
				const scaledValue = scaleValue(hist[i]);
				// Scale to 95% of height as requested
				const barHeight = scaledMax > 0 ? (scaledValue / scaledMax) * graphHeight * 0.95 : 0;
				const y = height - padding - barHeight;
				points.push({ x, y });
			}

			points.push({ x: padding + graphWidth, y: height - padding }); // End point

			// Draw smooth curve using quadratic bezier curves
			if (points.length > 2) {
				this.ctx.moveTo(points[0].x, points[0].y);

				for (let i = 1; i < points.length - 2; i++) {
					const xc = (points[i].x + points[i + 1].x) / 2;
					const yc = (points[i].y + points[i + 1].y) / 2;
					this.ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
				}

				// Curve through the last two points
				this.ctx.quadraticCurveTo(
					points[points.length - 2].x,
					points[points.length - 2].y,
					points[points.length - 1].x,
					points[points.length - 1].y
				);
			} else {
				// Fallback for not enough points
				for (const p of points) {
					this.ctx.lineTo(p.x, p.y);
				}
			}

			this.ctx.lineTo(padding + graphWidth, height - padding); // Ensure closed loop at bottom right
			this.ctx.lineTo(padding, height - padding); // Ensure closed loop at bottom left
			this.ctx.closePath();

			// Smooth mode (normal blending)
			this.ctx.fill();
			if (lightTints) { this.ctx.strokeStyle = color.replace(/0\.35\)$/, '0.9)'); this.ctx.lineWidth = 1.5; }
			this.ctx.stroke();
		}

		// Reset context effects
		this.ctx.shadowBlur = 0;
		this.ctx.globalCompositeOperation = 'source-over';

		// Highlight hovered bin
		if (this.hoveredBin >= 0 && this.hoveredBin < this.numBins) {
			const x = padding + this.hoveredBin * binWidth;

			// Draw a brighter highlight over the hovered bin
			this.ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
			this.ctx.fillRect(x, padding, Math.max(1, binWidth - 0.5), graphHeight);

			// Draw a vertical line indicator
			this.ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
			this.ctx.lineWidth = 1;
			this.ctx.beginPath();
			this.ctx.moveTo(x + binWidth / 2, padding);
			this.ctx.lineTo(x + binWidth / 2, height - padding);
			this.ctx.stroke();
		}

		// Update stats display
		this.updateStatsDisplay();
		PerfTrace.mark('histogram-draw');
	}

	/**
	 * Update statistics display - shows stats in original value units
	 */
	updateStatsDisplay(): void {
		if (!this.histogramData) return;

		const statsEl = document.getElementById('histogram-stats');
		if (!statsEl) return;

		// Use original value stats if available, otherwise fall back to bin stats
		const origStats = this.originalStats;
		const { isFloat } = this.valueRange;

		// Check if image is grayscale (all channels have same stats)
		const isGrayscale = origStats && 
			Math.abs(origStats.r.min - origStats.g.min) < 0.001 && 
			Math.abs(origStats.g.min - origStats.b.min) < 0.001 &&
			Math.abs(origStats.r.max - origStats.g.max) < 0.001 && 
			Math.abs(origStats.g.max - origStats.b.max) < 0.001;



		// Helper to format stat values
		const formatStat = (value: number) => {
			if (isFloat) {
				if (Math.abs(value) < 0.001 || Math.abs(value) >= 10000) {
					return value.toExponential(2);
				}
				return value.toPrecision(4);
			}
			return Math.round(value).toString();
		};

    let statsRows: HistogramUi['statsRows'] = [];
    const createLine = (values: string[], colors: string[] = []) => values.map((text, index) => ({ text, color: colors[index] }));

		// For grayscale images, show single channel stats, otherwise show RGB
		if (isGrayscale && origStats) {
			const s = origStats.r;
			statsRows = createLine([
				`Min: ${formatStat(s.min)}`,
				`Max: ${formatStat(s.max)}`,
				`Mean: ${formatStat(s.mean)}`
			]);
		} else if (origStats) {
			// Show RGB stats in original values
			statsRows = createLine([
				`R: ${formatStat(origStats.r.min)}-${formatStat(origStats.r.max)} μ=${formatStat(origStats.r.mean)}`,
				`G: ${formatStat(origStats.g.min)}-${formatStat(origStats.g.max)} μ=${formatStat(origStats.g.mean)}`,
				`B: ${formatStat(origStats.b.min)}-${formatStat(origStats.b.max)} μ=${formatStat(origStats.b.mean)}`
			], HISTOGRAM_STAT_COLORS);
		} else {
			// Fallback to bin-based stats (when no raw data available)
			const stats = this.histogramData.stats;
			statsRows = createLine([
				`R: ${stats.r.minBin}-${stats.r.maxBin} μ=${formatStat(stats.r.meanBin)}`,
				`G: ${stats.g.minBin}-${stats.g.maxBin} μ=${formatStat(stats.g.meanBin)}`,
				`B: ${stats.b.minBin}-${stats.b.maxBin} μ=${formatStat(stats.b.meanBin)}`
			], HISTOGRAM_STAT_COLORS);
		}
		this.ui = { ...this.ui, statsRows, nanCount: this.histogramData.nanCount, handles: this.range.handles };
    this.view.update(this.ui);

		// Update picker background and position
		const bgColor = getComputedStyle(document.body).getPropertyValue('--vscode-editor-background') || '#1e1e1e';
		let isDarkTheme = true;
		if (bgColor.startsWith('#')) {
			const r = parseInt(bgColor.substr(1, 2), 16);
			const g = parseInt(bgColor.substr(3, 2), 16);
			const b = parseInt(bgColor.substr(5, 2), 16);
			isDarkTheme = (r + g + b) < 384;
		} else if (bgColor.startsWith('rgb')) {
			const rgb = bgColor.match(/\d+/g);
			if (rgb && rgb.length >= 3) {
				isDarkTheme = (parseInt(rgb[0]) + parseInt(rgb[1]) + parseInt(rgb[2])) < 384;
			}
		}

		// Set background color based on theme
		statsEl.style.backgroundColor = isDarkTheme ? 'rgba(0, 0, 0, 0.8)' : 'rgba(255, 255, 255, 0.8)';
		statsEl.style.color = isDarkTheme ? '#ffffff' : '#000000';

		statsEl.style.left = 'auto';
		statsEl.style.right = 'auto';
		statsEl.style.marginLeft = '0';
		statsEl.style.marginRight = '0';

		// Update min/max labels at bottom of histogram
		this.updateRangeLabels();
	}

	/** A limit of the display range as the labels show it. */
	formatLimit(value: number): string {
		const { min, max, isFloat } = this.valueRange;
		if (!isFloat) { return Math.round(value).toString(); }
		if (Math.abs(min) < 0.001 && Math.abs(max) < 10) { return value.toPrecision(3); }
		return Math.abs(max) >= 10000 || Math.abs(min) >= 10000 ? value.toExponential(1) : value.toPrecision(4);
	}

	/**
	 * Show the display range below the histogram, each limit under its handle.
	 * Without handles the plot spans exactly that range.
	 */
	updateRangeLabels(): void {
		const { minLabel, maxLabel } = this;
		if (!minLabel || !maxLabel) return;
		const { min, max } = this.valueRange;
		const { handles } = this.range;
		minLabel.textContent = this.formatLimit(handles?.low ?? min);
		maxLabel.textContent = this.formatLimit(handles?.high ?? max);
		const width = minLabel.parentElement?.clientWidth ?? 0;
		const at = (value: number) => (value - min) / (max - min || 1) * width;
		const low = handles ? at(handles.low) : 0, high = handles ? at(handles.high) : width;
		const lowWidth = minLabel.offsetWidth, highWidth = maxLabel.offsetWidth;
		// Centred on the handles, inside the panel and clear of each other.
		const gap = 8;
		let left = Math.max(0, Math.min(low - lowWidth / 2, width - lowWidth - gap - highWidth));
		let right = Math.min(width - highWidth, Math.max(high - highWidth / 2, lowWidth + gap));
		const overlap = left + lowWidth + gap - right;
		if (overlap > 0) {
			left = Math.max(0, left - overlap / 2);
			right = Math.min(width - highWidth, left + lowWidth + gap);
			left = right - gap - lowWidth;
		}
		minLabel.style.transform = `translateX(${left}px)`;
		maxLabel.style.transform = `translateX(${right - (width - highWidth)}px)`;
	}

	private showHandles(): void {
		if (this.ui.handles === this.range.handles) { return; }
		this.ui = { ...this.ui, handles: this.range.handles };
		this.view.update(this.ui);
	}

  dispose(): void { this.highlight?.dispose(); this.range.dispose(); this.themeObserver.disconnect(); this.view.dispose(); }

	/**
	 * Get current visibility state
	 */
	getVisibility(): boolean {
		return this.isVisible;
	}

	/**
	 * Set the position of the histogram overlay
	 * @param left - Left position in pixels
	 * @param top - Top position in pixels
	 */
	setPosition(left: number, top: number): void {
		if (this.overlay) {
			this.overlay.style.left = `${left}px`;
			this.overlay.style.top = `${top}px`;
			this.overlay.style.right = 'auto';
			this.overlay.style.bottom = 'auto';
		}
	}

	/**
	 * Get the current position of the histogram overlay
	 */
	getPosition(): { left: number, top: number } | null {
		if (this.overlay) {
			const rect = this.overlay.getBoundingClientRect();
			return { left: rect.left, top: rect.top };
		}
		return null;
	}

	/**
	 * Set the scale mode (linear or sqrt)
	 * @param mode
	 */
	setScaleMode(mode: 'linear' | 'sqrt'): void {
		if (mode === 'linear' || mode === 'sqrt') {
			this.scaleMode = mode;
			// Update button text
			const button = this.overlay?.querySelector('.histogram-scale');
			if (button) {
				button.textContent = mode === 'sqrt' ? 'Sqrt' : 'Linear';
			}
			this.render();
		}
	}

	/**
	 * Get the current scale mode
	 */
	getScaleMode(): 'linear' | 'sqrt' {
		return this.scaleMode;
	}
}

/** Yield one task: a message, not a timer, so long chains are not clamped to 4 ms. */
function yieldToEventLoop(): Promise<void> {
	return new Promise(resolve => {
		const channel = new MessageChannel();
		channel.port1.onmessage = () => { channel.port1.close(); resolve(); };
		channel.port2.postMessage(null);
	});
}
