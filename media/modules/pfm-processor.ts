import { sampleText } from './number-text.js';
import { imageRaster, retainedBytes, type ActiveImage, type DecodedSnapshot } from './active-image.js';
"use strict";
import { NormalizationHelper, ImageRenderer, ImageStatsCalculator } from './normalization-helper.js';
import { resolveNanColor } from './nan-color.js';
import { DecodeWorkerClient, type DecodeWorkerLike } from './decode-worker-client.js';
import { readDpt } from './sintel-depth.js';
import { decodePfmLocal } from './main-thread-decode.js';
import { decodeNativePfmFast } from './fast-raw-decoders.js';
import { WebGL2FloatRenderer } from './webgl2-float-renderer.js';
import { extraMetadataFields, reportIncompleteImage } from './incomplete-image.js';
import type { SettingsManager, ImageSettings } from './settings-manager.js';
import type { DeferredRenderOptions } from './types.js';
import type { AutoRange } from './auto-ranges.js';
import { applyDisplayTransform, type DisplayTransform } from './icc-display.js';
import { mirrorDisplay, mirrorSamples } from './white-is-zero.js';

type VsCodeApi = { postMessage: (msg: any) => any };

type DisplaySamples = Float32Array | Uint8Array | Uint16Array;

interface RawImageData {
    width: number;
    height: number;
    /** Samples of an unsigned 8- or 16-bit source may keep that type; they display as the f32 values do. */
    data: DisplaySamples;
    /** `data` at full precision when float32 rounds some sample; readouts and measurements use it. */
    exactData?: Float64Array;
    channels: number;
    /** The fourth sample is opacity (PF4). */
    lastBandIsAlpha?: boolean;
    metadata?: Record<string, any>;
    formatLabel?: string;
}

interface PendingRenderData {
    displayData: DisplaySamples;
    width: number;
    height: number;
    channels: number;
}

/**
 * PFM Processor for TIFF Visualizer
 * Supports grayscale (Pf) and RGB (PF) portable float map files
 */
export class PfmProcessor {
  captureDecoded(): DecodedSnapshot | null {
      const raw = this._lastRaw;
      if (!raw?.data)
          return null;
      const { width, height } = raw;
      const decodedStats = this._decodedStats;
      return { width, height, bytes: retainedBytes(raw, decodedStats), restore: () => {
              this._lastRaw = raw;
              this._decodedStats = decodedStats;
              this._cachedStats = undefined;
              this._isInitialLoad = true;
              this._pendingRenderData = { displayData: raw.data, width: raw.width, height: raw.height, channels: raw.channels };
          } };
  }

  resetForNewFile(): void {
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this._lastRaw = null;
  }

  get activeImage(): ActiveImage {
      return { stats: this._cachedStats, histogram: this._lastRenderHistogram, raster: imageRaster(this._lastRaw, { isFloat: true, typeMax: 1 }),
          readPixel: (x, y, width, height) => this.getColorAtPixel(x, y, width, height), pixelDisplay: 'float' };
  }

    settingsManager: SettingsManager;
    vscode: VsCodeApi;
    _lastRaw: RawImageData | null; // { width, height, data: Float32Array }
    _pendingRenderData: PendingRenderData | null; // Store data waiting for format-specific settings
    _isInitialLoad: boolean; // Track if this is the first render
    _cachedStats: { min: number, max: number } | undefined; // Cache for min/max stats (only used in stats mode)
    /** Stats computed by the Rust decoder for the current `_lastRaw` (see
     * `DecodedArray::finalize_stats` in crates/image-decoders/src/lib.rs). Consumed
     * by `_toImageDataFloat` instead of rescanning with `ImageStatsCalculator`. */
    _decodedStats: { min: number, max: number } | undefined;
    _lastRenderHistogram: any;
    _lastRenderUsedWebGL: boolean;
    _webglRenderer: WebGL2FloatRenderer;
    /** Set before each load; aborts the fetch when a newer image switch supersedes it */
    loadSignal: AbortSignal | undefined;
    /** How to show samples whose file carries another colour profile than sRGB. */
    _displayTransform: DisplayTransform | undefined;
    /** Off-thread decoder, set by imagePreview.js; null falls back to local decoding */
    decodeWorker: DecodeWorkerLike | null;

    constructor(settingsManager: SettingsManager, vscode: VsCodeApi) {
        this.settingsManager = settingsManager;
        this.vscode = vscode;
        this._lastRaw = null;
        this._pendingRenderData = null;
        this._isInitialLoad = true;
        this._cachedStats = undefined;
        this._decodedStats = undefined;
        this._lastRenderHistogram = null;
        this._lastRenderUsedWebGL = false;
        this._webglRenderer = new WebGL2FloatRenderer();
        this.loadSignal = undefined;
        this.decodeWorker = null;
    }

    private async decode(src: string, loadSignal: AbortSignal | undefined, dpt: boolean) {
        if (dpt) {
            // The samples start at an aligned offset and need neither a scan
            // nor PFM's vertical flip. Keep a view on the original buffer.
            const buffer = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'dpt');
            if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
            return { ...readDpt(buffer), channels: 1, formatLabel: 'DPT', metadata: { Depth: 'Metres' } };
        }
        const speculative = await DecodeWorkerClient.takeSpeculativeDecode(src, loadSignal, 'pfm');
        let decoded: any;
        if (speculative?.ok) {
            decoded = speculative.result;
        } else {
            const buffer = speculative?.buffer instanceof ArrayBuffer
                ? speculative.buffer
                : await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'pfm');
            if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
            // Parse in the decode worker when available, locally otherwise.
            decoded = await DecodeWorkerClient.decodeWithFallback(
                this.decodeWorker, 'pfm', buffer, src, loadSignal,
                (b: ArrayBuffer) => decodeNativePfmFast(b) || decodePfmLocal(b, { topDown: true }));
        }
        return decoded;
    }

    async load(src: string, options?: { dpt?: boolean }) {
        const loadSignal = this.loadSignal;
        const decoded = await this.decode(src, loadSignal, !!options?.dpt);
        if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        const { width, height, channels, data, stats, metadata = {}, numericDomain, formatLabel } = decoded;
        const displayData = data;

        // Invalidate stats cache for new image; adopt the decoder's stats.
        this._cachedStats = undefined;
        this._decodedStats = stats;

        this._lastRaw = { width, height, data: displayData, channels, lastBandIsAlpha: channels === 4, metadata, formatLabel };

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        // Send format info BEFORE rendering (for deferred rendering)
        const label = formatLabel || 'PFM';
        const bitsPerSample = numericDomain?.bitsPerSample ?? 32;
        if (this._isInitialLoad) {
            reportIncompleteImage(this.vscode, metadata.incomplete);
            this._postFormatInfo(width, height, channels, label, bitsPerSample);
            this._pendingRenderData = { displayData, width, height, channels };
            // Return placeholder
            const placeholderImageData = new ImageData(1, 1);
            return { canvas, imageData: placeholderImageData };
        }

        // Non-initial loads - render immediately
        this._postFormatInfo(width, height, channels, label, bitsPerSample);
        const imageData = this._toImageDataFloat(displayData, width, height, channels);
        this.vscode.postMessage({ type: 'refresh-status' });
        return { canvas, imageData };
    }

    _toImageDataFloat(data: DisplaySamples, width: number, height: number, channels: number = 1, renderOptions: DeferredRenderOptions = {}): ImageData {
        this._lastRenderHistogram = null;
        this._lastRenderUsedWebGL = false;
        let settings: ImageSettings = this.settingsManager.settings;
        const isGammaMode = settings.normalization?.gammaMode || false;
        const typeMin = renderOptions.typeMin ?? 0;
        const typeMax = renderOptions.typeMax ?? 1;
        const gammaMax = isGammaMode ? renderOptions.gammaMax : undefined;

        // Calculate lazily only if the user selects a stats-based mode. The
        // calculator uses the shared Rust/WASM statistics kernel when ready.
        let stats: { min: number, max: number } | undefined = this._cachedStats;
        if (!stats && NormalizationHelper.needsStats(settings)) {
            stats = this._decodedStats || ImageStatsCalculator.calculateFloatStats(data, width, height, channels);
            this._cachedStats = stats;

            if (this.vscode && stats) {
                this.vscode.postMessage({ type: 'stats', value: stats });
            }
        }

        // A range the file suggests (auto-ranges.ts) stands in for the minimum
        // and maximum in Auto mode only.
        const suggested = NormalizationHelper.needsStats(settings) ? this._suggestedRange() : null;
        if (suggested || this._postedRangeLabel) {
            const label = suggested?.label ?? '';
            const shown = suggested?.range ?? stats;
            if (shown) { this.vscode?.postMessage({ type: 'stats', value: { ...shown, ...(label ? { label } : {}) } }); }
            this._postedRangeLabel = label;
        }
        stats = suggested?.range ?? stats;
        if (NormalizationHelper.needsStats(settings)) { this._rangeDrawn(stats); }

        // A display-only inversion (DICOM MONOCHROME1) paints mirrored samples,
        // so the picker, statistics and measurements keep the stored values.
        const mirror = this._displayMirror(typeMin, typeMax);
        if (mirror) {
            const mirrored = mirrorDisplay({ ...mirror, settings, stats: stats ?? null });
            settings = mirrored.settings;
            // The shader mirrors one channel only.
            if (channels !== 1) { data = mirrorSamples(data, channels, mirror.pivot); }
            stats = mirrored.stats ?? undefined;
        }
        // A render-time histogram would count the mirrored values.
        const collectHistogram = renderOptions.collectHistogram === true && !mirror;

        const nanColor = this._getNanColor(settings);
        const display = this._displayTransform;
        // Coverage when the file declares its fourth sample as opacity.
        const extraSamplesAreAlpha = renderOptions.extraSamplesAreAlpha ?? this._lastRaw?.lastBandIsAlpha;
        const alphaMax = channels === 4 && extraSamplesAreAlpha === true ? typeMax : undefined;
        if (renderOptions.targetCanvas && this._webglRenderer.canRender({
            data,
            width,
            height,
            channels,
            isFloat: true,
            settings,
            alphaMax,
            collectHistogram,
            displayTransform: display
        })) {
            const rendered = this._webglRenderer.render(renderOptions.targetCanvas, {
                data,
                width,
                height,
                min: (stats && Number.isFinite(stats.min)) ? stats.min : 0,
                max: (stats && Number.isFinite(stats.max)) ? stats.max : 1,
                typeMin,
                typeMax: gammaMax ?? typeMax,
                alphaMax,
                settings,
                nanColor,
                displayTransform: display,
                mirrorPivot: channels === 1 ? mirror?.pivot : undefined,
                channels
            });
            if (rendered) {
                this._lastRenderUsedWebGL = true;
                return renderOptions.placeholderImageData || new ImageData(1, 1);
            }
        }

        if (mirror && channels === 1) { data = mirrorSamples(data, channels, mirror.pivot); }

        // Use centralized ImageRenderer
        const options: { nanColor: { r: number, g: number, b: number }, collectHistogram: boolean, typeMin: number, typeMax: number, gammaMax?: number, extraSamplesAreAlpha?: boolean, renderHistogramResult?: any } = {
            nanColor,
            collectHistogram,
            typeMin,
            typeMax,
            gammaMax,
            extraSamplesAreAlpha,
        };
        const imageData = ImageRenderer.render(
            data,
            width,
            height,
            channels,
            true, // isFloat (float32)
            stats || { min: 0, max: 1 },
            settings,
            options
        );
        this._lastRenderHistogram = options.renderHistogramResult || null;
        // Not a colormap's colours, nor a packed value shown as grey.
        const hasColormap = !!settings.displayColormap && settings.displayColormap !== 'none';
        if (display && !(settings.rgbAs24BitGrayscale && channels >= 3) && !(hasColormap && channels === 1)) { applyDisplayTransform(imageData.data, display); }
        return imageData;
    }

    /** The label of the suggested range the host was last told about. */
    _postedRangeLabel = '';

    /** Subclasses whose files suggest a display range answer with the one Auto mode uses. */
    _suggestedRange(): AutoRange | null {
        return null;
    }

    /** Auto mode draws with `range`; subclasses with planes may keep it for the next one. */
    _rangeDrawn(_range: { min: number, max: number } | undefined): void { }

    /**
     * Subclasses whose source asks for an inverted display return the mirror
     * pivot (the sum of the type range ends) here; null paints stored values.
     */
    _displayMirror(_typeMin: number, _typeMax: number): { pivot: number, isFloat: boolean } | null {
        return null;
    }

    getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
        if (!this._lastRaw) return '';
        const { width, height, channels } = this._lastRaw;
        const data = this._lastRaw.exactData ?? this._lastRaw.data;
        if (width !== naturalWidth || height !== naturalHeight) return '';

        const idx = y * width + x;

        const formatValue = sampleText;

        if (channels === 3 || channels === 4) {
            // RGB data - return space-separated values
            const baseIdx = idx * channels;
            if (baseIdx >= 0 && baseIdx + channels - 1 < data.length) {
                const r = data[baseIdx];
                const g = data[baseIdx + 1];
                const b = data[baseIdx + 2];
                const color = `${formatValue(r)} ${formatValue(g)} ${formatValue(b)}`;
                return channels === 4 ? `${color} α:${formatValue(data[baseIdx + 3])}` : color;
            }
        } else {
            // Grayscale data
            const value = data[idx];
            return formatValue(value);
        }
        return '';
    }

    /** What the header says beyond the size, for the metadata panel. */
    metadataFields(): Record<string, string> {
        return extraMetadataFields(this._lastRaw?.metadata);
    }

    _getNanColor(settings: any): { r: number, g: number, b: number, a: number } {
        // One resolver for every format; see nan-color.ts.
        return resolveNanColor(settings);
    }

    _postFormatInfo(width: number, height: number, channels: number, formatLabel: string, bitsPerSample = 32): void {
        if (!this.vscode) return;
        this.vscode.postMessage({
            type: 'formatInfo',
            value: {
                width,
                height,
                compression: '1',
                predictor: 3,
                photometricInterpretation: channels >= 3 ? 2 : 1,
                planarConfig: 1,
                samplesPerPixel: channels,
                bitsPerSample,
                sampleFormat: 3,
                formatLabel,
                formatType: channels === 1 ? 'pfm-gray' : 'pfm', // For per-format settings
                isInitialLoad: this._isInitialLoad // Signal that this is the first load
            }
        });
    }

    /**
     * Perform the initial render if it was deferred
     * Called when format-specific settings have been applied
     * @returns The rendered image data, or null if no pending render
     */
    performDeferredRender(renderOptions: DeferredRenderOptions = {}): ImageData | null {
        if (!this._pendingRenderData) {
            return null;
        }

        const { displayData, width, height, channels } = this._pendingRenderData;
        this._pendingRenderData = null;
        this._isInitialLoad = false;

        // Now render with the correct format-specific settings
        const imageData = this._toImageDataFloat(displayData, width, height, channels, renderOptions);

        // Force status refresh
        this.vscode.postMessage({ type: 'refresh-status' });

        return imageData;
    }

    /**
     * Re-render PFM with current settings (for real-time updates)
     */
    renderWithSettings(renderOptions: DeferredRenderOptions = {}): ImageData | null {
        if (!this._lastRaw) return null;
        const { width, height, data, channels } = this._lastRaw;
        return this._toImageDataFloat(data, width, height, channels, renderOptions);
    }

    _flipImageVertically(data: Float32Array, width: number, height: number, channels: number = 1): Float32Array {
        const flipped = new Float32Array(data.length);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                if (channels === 3) {
                    // RGB data - flip each channel
                    const srcIdx = (y * width + x) * 3;
                    const dstIdx = ((height - 1 - y) * width + x) * 3;
                    flipped[dstIdx] = data[srcIdx];         // R
                    flipped[dstIdx + 1] = data[srcIdx + 1]; // G
                    flipped[dstIdx + 2] = data[srcIdx + 2]; // B
                } else {
                    // Grayscale data
                    const srcIdx = y * width + x;
                    const dstIdx = (height - 1 - y) * width + x;
                    flipped[dstIdx] = data[srcIdx];
                }
            }
        }
        return flipped;
    }
}
