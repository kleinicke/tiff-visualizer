import { imageRaster, type ActiveImage, type DecodedSnapshot } from './active-image.js';
import type { LayerInput } from './layer-manager';
"use strict";
import { NormalizationHelper, ImageRenderer, ImageStatsCalculator, packFloatRgb24, packRgb24 } from './normalization-helper.js';
import { resolveNanColor } from './nan-color.js';
import { DecodeWorkerClient, type DecodeWorkerLike } from './decode-worker-client.js';
import { RangedFile, RangeUnavailable } from './ranged-source.js';
import { PerfTrace } from './perf-trace.js';
import { decodeNumpySelectedLocal } from './main-thread-decode.js';
import { WebGL2FloatRenderer } from './webgl2-float-renderer.js';
import type { SettingsManager, ImageSettings } from './settings-manager.js';
import type { DeferredRenderOptions, RenderOptions } from './types.js';

type VsCodeApi = { postMessage: (msg: any) => any };

/** Mirrors the `numericDomain` shape `wasm-decoders.ts`'s `assembleDecoded`
 * reads off the Rust `DecodedArray` struct: `sampleFormat` 1=uint, 2=int,
 * 3=float (the TIFF convention). */
interface NumericDomain {
    bitsPerSample: number;
    sampleFormat: number;
    typeMin: number;
    typeMax: number;
    sourceNumericType: string;
}

interface RawImageData {
    width: number;
    height: number;
    data: Float32Array | Uint8Array | Uint16Array;
    dtype: string;
    numericDomain: NumericDomain;
    channels: number;
}

interface PendingRenderData {
    data: Float32Array | Uint8Array | Uint16Array;
    width: number;
    height: number;
}

/**
 * NPY/NPZ Processor for TIFF Visualizer
 * Parses NumPy .npy and .npz files and renders them to ImageData
 */
export class NpyProcessor {
    readonly config = { formatLabel: 'NPY/NPZ' };
    metadata: Record<string, any> = {};
    private _rangedFile?: RangedFile;
    private _workerCachedSource = '';

  captureDecoded(): DecodedSnapshot | null {
      const raw = this._lastRaw;
      if (!raw || this.metadata?.selectors?.length) { return null; }
      const metadata = this.metadata || {};
      const decodedStats = this._decodedStats;
      return { width: raw.width, height: raw.height, restore: () => {
          this._lastRaw = raw;
          this.metadata = metadata;
          this._decodedStats = decodedStats;
          this._cachedStats = undefined;
          this._cachedStatsRgb24Mode = false;
          this._isInitialLoad = true;
          this._pendingRenderData = { data: raw.data, width: raw.width, height: raw.height };
      } };
  }

  resetForNewFile(): void {
    this._rangedFile = undefined;
    this._workerCachedSource = '';
    this.metadata = {};
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this._lastRaw = null;
  }

  get activeImage(): ActiveImage {
      return { stats: this._cachedStats, histogram: this._lastRenderHistogram, typeMin: this._lastRaw?.numericDomain?.typeMin, raster: imageRaster(this._lastRaw, this._lastRaw?.numericDomain ? { isFloat: this._lastRaw.numericDomain.sampleFormat === 3, typeMax: this._lastRaw.numericDomain.typeMax, sourceNumericType: this._lastRaw.numericDomain.sourceNumericType as LayerInput['sourceNumericType'] } : npyTypeInfo(this._lastRaw?.dtype)),
          readPixel: (x, y, width, height) => this.getColorAtPixel(x, y, width, height), pixelDisplay: 'float' };
  }

    settingsManager: SettingsManager;
    vscode: VsCodeApi;
    _lastRaw: RawImageData | null; // { width, height, data: Float32Array | Uint8Array | Uint16Array, dtype: string, numericDomain, channels }
    _pendingRenderData: PendingRenderData | null; // Store data waiting for format-specific settings
    _isInitialLoad: boolean; // Track if this is the first render
    _cachedStats: { min: number, max: number } | undefined; // Cache for min/max stats (only used in stats mode)
    _cachedStatsRgb24Mode: boolean; // Track whether cached stats were computed in rgb24 mode
    /** Stats computed by the Rust decoder for the current `_lastRaw` (see
     * `DecodedArray::finalize_stats` in crates/image-decoders/src/lib.rs). Only
     * valid for the plain (non-rgbAs24BitGrayscale) render. */
    _decodedStats: { min: number, max: number } | undefined;
    _lastRenderHistogram: any;
    _lastRenderUsedWebGL: boolean;
    _webglRenderer: WebGL2FloatRenderer;
    /** Set before each load; aborts the fetch when a newer image switch supersedes it */
    loadSignal: AbortSignal | undefined;
    /** Off-thread decoder, set by imagePreview.js; null falls back to local decoding */
    decodeWorker: DecodeWorkerLike | null;

    constructor(settingsManager: SettingsManager, vscode: VsCodeApi) {
        this.settingsManager = settingsManager;
        this.vscode = vscode;
        this._lastRaw = null;
        this._pendingRenderData = null;
        this._isInitialLoad = true;
        this._cachedStats = undefined;
        this._cachedStatsRgb24Mode = false;
        this._decodedStats = undefined;
        this._lastRenderHistogram = null;
        this._lastRenderUsedWebGL = false;
        this._webglRenderer = new WebGL2FloatRenderer();
        this.loadSignal = undefined;
        this.decodeWorker = null;
    }

    private async _decode(src: string, decodeOptions: Record<string, any>, loadSignal?: AbortSignal) {
        const computeStats = NormalizationHelper.needsStats(this.settingsManager.settings);
        if ((decodeOptions.rawNifti || decodeOptions.rangedNpy) && this.decodeWorker && this._workerCachedSource !== src) {
            const format = decodeOptions.rawNifti ? 'nifti' : 'npy';
            const cached = this._rangedFile?.src === src ? this._rangedFile : undefined;
            const before = cached?.bytesRead || 0;
            try {
                const file = cached || await RangedFile.openArray(src, format, loadSignal);
                if (file) {
                    await this.decodeWorker.start();
                    loadSignal?.throwIfAborted();
                    if (this.decodeWorker.canDecode(`${format}-ranged`)) {
                        const result = await file.decode(this.decodeWorker, format, { ...decodeOptions, computeStats }, loadSignal);
                        this._rangedFile = file;
                        this._workerCachedSource = '';
                        PerfTrace.note(`${format}-ranged-bytes`, String(file.bytesRead - before));
                        PerfTrace.markWithTail(`fetch(${format})`, `decode-worker(${format})`, file.lastWorkerMs);
                        return result;
                    }
                }
            } catch (error) {
                if (loadSignal?.aborted || !(error instanceof RangeUnavailable)) { throw error; }
            }
        }
        const speculative = await DecodeWorkerClient.takeSpeculativeDecode(src, loadSignal, 'npy');
        const reuseSource = this._workerCachedSource === src && this.decodeWorker?.canDecode('npy');
        const buffer = speculative?.ok || reuseSource
            ? new ArrayBuffer(0)
            : speculative?.buffer instanceof ArrayBuffer
                ? speculative.buffer
                : await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'npy');
        if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        const options = { ...decodeOptions, numpyDataset: true, sourceCacheKey: src,
            computeStats };
        let parsed;
        try {
            parsed = speculative?.ok ? speculative.result : await DecodeWorkerClient.decodeWithFallback(
                this.decodeWorker, 'npy', buffer, src, loadSignal,
                (bytes: ArrayBuffer, opts?: Record<string, any>) => decodeNumpySelectedLocal(bytes, opts), options);
        } catch (error) {
            this._workerCachedSource = '';
            throw error;
        }
        if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        this._workerCachedSource = parsed.sourceRetained !== false && (parsed.metadata?.arrays || decodeOptions.niftiDataset) ? src : '';
        return parsed;
    }

    async load(src: string, decodeOptions: Record<string, any> = {}) {
        const loadSignal = this.loadSignal;
        this._cachedStats = undefined;
        this._cachedStatsRgb24Mode = false;
        const parsed = await this._decode(src, decodeOptions, loadSignal);
        loadSignal?.throwIfAborted();
        this.metadata = parsed.metadata || {};
        const { data, width, height, metadata, numericDomain, channels, stats } = parsed;
        // The numpy dtype string (e.g. "<f4") is user-visible display info,
        // not part of the DecodedArray schema — it travels through
        // `metadata.dtype` (see crates/image-decoders/src/formats/npy.rs).
        const dtype: string = (metadata && metadata.dtype) || '';
        const previous = this._lastRaw?.numericDomain;
        if (previous && (previous.sampleFormat !== numericDomain.sampleFormat || previous.bitsPerSample !== numericDomain.bitsPerSample)) { this._isInitialLoad = true; }
        this._lastRaw = { width, height, data, dtype, numericDomain, channels };
        // Stats computed once inside the Rust decoder (DecodedArray::finalize_stats).
        // Only valid for the plain (non-rgbAs24BitGrayscale) render — see
        // _toImageDataFloat, which recomputes in JS when that mode is on.
        this._decodedStats = stats;

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        // Send format info BEFORE rendering (for deferred rendering)
        this._postFormatInfo(width, height, decodeOptions.niftiDataset ? 'NIfTI' : 'NPY/NPZ');
        if (this._isInitialLoad) {
            this._pendingRenderData = { data, width, height };
            // Return placeholder
            const placeholderImageData = new ImageData(1, 1);
            return { canvas, imageData: placeholderImageData };
        }

        // Non-initial loads - render immediately
        const imageData = this._toImageDataFloat(data, width, height);
        this.vscode.postMessage({ type: 'refresh-status' });
        return { canvas, imageData };
    }

    _toImageDataFloat(data: Float32Array | Uint8Array | Uint16Array, width: number, height: number, renderOptions: DeferredRenderOptions = {}): ImageData {
        this._lastRenderHistogram = null;
        this._lastRenderUsedWebGL = false;
        const channels = this._lastRaw?.channels || 1;
        const settings = this.settingsManager.settings;
        const rgbAs24BitMode = (settings.rgbAs24BitGrayscale ?? false) && channels === 3;
        const numericDomain = this._lastRaw?.numericDomain;
        const isFloat = (numericDomain?.sampleFormat ?? 3) === 3;
        const isGammaMode = settings.normalization?.gammaMode || false;

        // Calculate stats if needed (for auto-normalize or just to have them)
        if (this._cachedStatsRgb24Mode !== rgbAs24BitMode) {
            this._cachedStats = undefined;
        }
        let stats: { min: number, max: number } | undefined = this._cachedStats;

        if (!stats && NormalizationHelper.needsStats(settings)) {
            if (rgbAs24BitMode) {
                // rgbAs24BitGrayscale packs channels into a different value space
                // than the decoder scanned (see DecodedArray::finalize_stats), so
                // its stats don't apply here. Recompute in JS rather than trying
                // to make this wasm-synchronous — see CLAUDE.md/task notes on
                // this being an intentionally JS-only path.
                stats = ImageStatsCalculator.calculateIntegerStats(data, width, height, channels, true);
            } else {
                // Already computed once inside the Rust decoder.
                stats = this._decodedStats || (data instanceof Float32Array
                    ? ImageStatsCalculator.calculateFloatStats(data, width, height, channels)
                    : ImageStatsCalculator.calculateIntegerStats(data, width, height, channels, false));
            }
            this._cachedStats = stats;
            this._cachedStatsRgb24Mode = rgbAs24BitMode;

            if (this.vscode && stats) {
                this.vscode.postMessage({ type: 'stats', value: stats });
            }
        }

        const nanColor = this._getNanColor(settings);

        // Determine typeMax for integer types. The Rust decoder already
        // parsed the dtype (see crates/image-decoders/src/formats/npy.rs's
        // `numeric_info_from_dtype`), so this reads its result instead of
        // re-deriving it from the dtype string here.
        const typeMax = rgbAs24BitMode ? 0xffffff : isFloat ? undefined : numericDomain?.typeMax;
        const effectiveTypeMax = typeMax ?? 1.0;
        const typeMin = rgbAs24BitMode || isFloat ? 0 : numericDomain?.typeMin ?? 0;

        if (renderOptions.targetCanvas && this._webglRenderer.canRender({
            data,
            width,
            height,
            channels,
            isFloat,
            settings,
            collectHistogram: renderOptions.collectHistogram === true
        })) {
            const rendered = this._webglRenderer.render(renderOptions.targetCanvas, {
                data,
                width,
                height,
                min: (stats && Number.isFinite(stats.min)) ? stats.min : typeMin,
                max: (stats && Number.isFinite(stats.max)) ? stats.max : effectiveTypeMax,
                typeMin, typeMax: effectiveTypeMax,
                alphaMax: channels === 4 ? effectiveTypeMax : undefined,
                settings,
                nanColor,
                channels,
                isFloat
            });
            if (rendered) {
                this._lastRenderUsedWebGL = true;
                return renderOptions.placeholderImageData || new ImageData(1, 1);
            }
        }

        // Create options object
        const options: RenderOptions = {
            nanColor: nanColor,
            rgbAs24BitGrayscale: rgbAs24BitMode,
            flipY: false, // NPY is usually top-down
            typeMin, typeMax,
            collectHistogram: renderOptions.collectHistogram === true
        };

        const imageData = ImageRenderer.render(
            data,
            width,
            height,
            channels,
            isFloat,
            stats || { min: 0, max: 1 },
            settings,
            options
        );
        this._lastRenderHistogram = options.renderHistogramResult || null;
        return imageData;
    }


    /**
     * Re-render NPY with current settings (for real-time updates)
     */
    renderWithSettings(renderOptions: DeferredRenderOptions = {}): ImageData | null {
        if (!this._lastRaw) return null;
        const { width, height, data } = this._lastRaw;
        return this._toImageDataFloat(data, width, height, renderOptions);
    }

    getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
        if (!this._lastRaw) return '';
        const { width, height, data, channels, numericDomain } = this._lastRaw;
        if (width !== naturalWidth || height !== naturalHeight) return '';

        const pixelIdx = y * width + x;
        const settings = this.settingsManager.settings;
        const rgbAs24BitMode = (settings.rgbAs24BitGrayscale ?? false) && channels === 3;
        const normalizedFloatMode = settings.normalizedFloatMode;
        const formatNumber = (n: number) => {
            if (Number.isNaN(n)) return 'NaN';
            if (n === Infinity) return 'Inf';
            if (n === -Infinity) return '-Inf';
            return parseFloat(n.toFixed(6)).toString();
        };

        if (rgbAs24BitMode) {
            // RGB as 24-bit grayscale: show combined value
            const srcIdx = pixelIdx * 3;
            const combined24bit = data instanceof Float32Array
                ? packFloatRgb24(data[srcIdx], data[srcIdx + 1], data[srcIdx + 2])
                : packRgb24(data[srcIdx], data[srcIdx + 1], data[srcIdx + 2], data instanceof Uint16Array);

            // Apply scale factor for display
            const scaleFactor = settings.scale24BitFactor || 1000;
            const scaledValue = (combined24bit / scaleFactor).toFixed(3);
            return scaledValue;
        } else if (channels === 3) {
            // RGB data - return space-separated values (avoid scientific notation)
            const srcIdx = pixelIdx * 3;
            const r = data[srcIdx + 0];
            const g = data[srcIdx + 1];
            const b = data[srcIdx + 2];
            return `${formatNumber(r)} ${formatNumber(g)} ${formatNumber(b)}`;
        } else if (channels === 4) {
            // RGBA data - return space-separated values with α: prefix for alpha
            const srcIdx = pixelIdx * 4;
            const r = data[srcIdx + 0];
            const g = data[srcIdx + 1];
            const b = data[srcIdx + 2];
            const a = data[srcIdx + 3];
            return `${formatNumber(r)} ${formatNumber(g)} ${formatNumber(b)} α:${formatNumber(a)}`;
        } else {
            // Grayscale data
            const value = data[pixelIdx];
            if (normalizedFloatMode && numericDomain && numericDomain.sampleFormat !== 3 && Number.isFinite(value)) {
                const { typeMin, typeMax } = numericDomain;
                return formatNumber((value - typeMin) / (typeMax - typeMin));
            }
            return formatNumber(value);
        }
        return '';
    }

    /**
     * Send format info to VS Code
     * @param width - Image width
     * @param height - Image height
     * @param formatLabel - Format label
     */
    _postFormatInfo(width: number, height: number, formatLabel: string): void {
        if (!this.vscode) return;

        // Bit depth and sample format come straight from the Rust decoder's
        // parsed dtype (see crates/image-decoders/src/formats/npy.rs's
        // `numeric_info_from_dtype`) instead of re-deriving them here.
        const numericDomain = this._lastRaw?.numericDomain;
        const bitsPerSample = numericDomain?.bitsPerSample ?? 32;
        const sampleFormat = numericDomain?.sampleFormat ?? 3; // 1=uint, 2=int, 3=float

        const channels = this._lastRaw?.channels || 1;

        // Determine specific NPY format type for per-format settings
        let formatType = 'npy';
        if (sampleFormat === 3) {
            formatType = 'npy-float';
        } else if (sampleFormat === 1 || sampleFormat === 2) {
            formatType = 'npy-uint';
        }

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
                sampleFormat,
                ...this.metadata,
                typeMin: numericDomain?.typeMin, typeMax: numericDomain?.typeMax,
                floatCarrier: this._lastRaw?.data instanceof Float32Array,
                formatLabel,
                formatType, // For per-format settings: 'npy-float' or 'npy-uint'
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

        const { data, width, height } = this._pendingRenderData;
        this._pendingRenderData = null;
        this._isInitialLoad = false;

        // Now render with the correct format-specific settings
        const imageData = this._toImageDataFloat(data, width, height, renderOptions);

        // Force status refresh so normalization UI appears
        this.vscode.postMessage({ type: 'refresh-status' });

        return imageData;
    }

    /**
     * Get NaN color from settings
     */
    _getNanColor(settings: any): { r: number, g: number, b: number, a: number } {
        // One resolver for every format, including the hex string and object
        // forms this path has always accepted; see nan-color.ts.
        return resolveNanColor(settings);
    }
}

	function npyTypeInfo(dtype?: string): { isFloat: boolean, typeMax: number, sourceNumericType: LayerInput['sourceNumericType'] } {
		const d = String(dtype || '').toLowerCase();
		const compact = d.match(/^[<>=|]?([fiu])(\d+)$/);
		const bits = compact ? Number(compact[2]) * 8 : parseInt(d.replace(/\D/g, ''), 10) || 8;
		if (d.includes('f')) {
			return { isFloat: true, typeMax: 1.0, sourceNumericType: bits <= 16 ? 'float16' : bits <= 32 ? 'float32' : 'float64' };
		}
		const signed = compact ? compact[1] === 'i' : d.includes('i') && !d.includes('u');
		const sourceNumericType: LayerInput['sourceNumericType'] = `${signed ? 'int' : 'uint'}${bits <= 8 ? 8 : bits <= 16 ? 16 : 32}` as LayerInput['sourceNumericType'];
		return { isFloat: false, typeMax: bits >= 16 ? 65535 : 255, sourceNumericType };
	}
