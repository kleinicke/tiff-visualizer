import { sampleText } from './number-text.js';
import { imageRaster, retainedBytes, type ActiveImage, type DecodedSnapshot } from './active-image.js';
"use strict";
import { NormalizationHelper, ImageRenderer, ImageStatsCalculator } from './normalization-helper.js';
import type { HdrPlan } from './hdr-plan.js';
import { extraMetadataFields, reportIncompleteImage, type IncompleteImage } from './incomplete-image.js';
import { resolveNanColor } from './nan-color.js';
import { DecodeWorkerClient, type DecodeWorkerLike } from './decode-worker-client.js';
import { WebGL2FloatRenderer } from './webgl2-float-renderer.js';
import { decodeHdrParallel, prewarmStripPool, type HdrSamples } from './strip-parallel-decode.js';
import { getWasmModule, getWasmModuleSync } from './tiff-wasm-wrapper.js';
import { decodeHdrLocal } from './main-thread-decode.js';
import { PerfTrace } from './perf-trace.js';
import { parseAllTagsJson } from './tiff-tag-utils.js';
import type { SettingsManager, ImageSettings } from './settings-manager.js';
import type { TagEntry } from './tiff-tag-utils.js';
import type { DeferredRenderOptions, RenderOptions, Stats } from './types.js';

type HdrRaster = HdrSamples & { width: number; height: number; channels: number; incomplete?: IncompleteImage };

type VsCodeApi = { postMessage: (msg: any) => any };

/** Avoid loading page WASM for small standalone files. Highly compressed images can still be large. */
const PARALLEL_HDR_MIN_BYTES = 1024 * 1024;

/**
 * The scanline walk copied the whole file into the worker's WebAssembly heap,
 * which never shrinks. Past the decode worker's own retirement size, replace
 * the worker rather than keep that heap for the session.
 */
function retireAfterLargePlan(worker: DecodeWorkerLike | null | undefined, source: ArrayBuffer): void {
    if (source.byteLength >= 64 * 1024 * 1024) { worker?.retireAfterDecode?.(); }
}

/**
 * HDR (Radiance RGBE) Processor for TIFF Visualizer.
 * Rust decodes every path (worker, scanline pool and main-thread fallback)
 * to tightly packed RGB.
 */
export class HdrProcessor {
    captureDecoded(): DecodedSnapshot | null {
        const raw = this._lastRaw;
        if (!raw) return null;
        const tags = this._lastAllTags;
        return { width: raw.width, height: raw.height, bytes: retainedBytes(raw, tags), restore: () => {
            this.resetForNewFile();
            this._lastRaw = raw;
            this._lastAllTags = tags;
            this._pendingRenderData = raw;
        } };
    }

    resetForNewFile(): void {
        this._isInitialLoad = true;
        this._pendingRenderData = null;
        this._lastRaw = null;
        this._lastAllTags = [];
        this._cachedStats = undefined;
        this._lastRenderHistogram = null;
        this._lastDecodeInfo = null;
    }

    get activeImage(): ActiveImage {
        const raw = this._lastRaw;
        return {
            stats: this._cachedStats, histogram: this._lastRenderHistogram,
            // A pointer move needs only one RGBE pixel, not the full float raster.
            get raster() { return imageRaster(raw, { isFloat: true, typeMax: 1 }); },
            readPixel: (x, y, width, height) => this.getColorAtPixel(x, y, width, height),
            pixelDisplay: 'float'
        };
    }

    settingsManager: SettingsManager;
    vscode: VsCodeApi;
    _lastRaw: HdrRaster | null;
    /** HDR header lines, for the Metadata panel (Rust decode path only) */
    _lastAllTags: TagEntry[];
    _pendingRenderData: HdrRaster | null;
    _isInitialLoad: boolean;
    _cachedStats: Stats | undefined;
    _lastRenderHistogram: any;
    _lastRenderUsedWebGL: boolean;
    _webglRenderer: WebGL2FloatRenderer;
    loadSignal: AbortSignal | undefined;
    decodeWorker: DecodeWorkerClient | null;
    /** Engine for the [Perf] line; set only when the scanline pool decoded the file. */
    _lastDecodeInfo: { engine: string; durationMs: number } | null;

    constructor(settingsManager: SettingsManager, vscode: VsCodeApi) {
        this.settingsManager = settingsManager;
        this.vscode = vscode;
        this._lastRaw = null;
        this._lastAllTags = [];
        this._pendingRenderData = null;
        this._isInitialLoad = true;
        this._cachedStats = undefined;
        this._lastRenderHistogram = null;
        this._lastRenderUsedWebGL = false;
        this._webglRenderer = new WebGL2FloatRenderer();
        this.loadSignal = undefined; // Set before each load; aborts the fetch when a newer image switch supersedes it
        this.decodeWorker = null; // Off-thread decoder, set by imagePreview.js; null falls back to local decoding
        this._lastDecodeInfo = null;
    }

    async load(src: string) {
        const loadSignal = this.loadSignal;
        this._lastDecodeInfo = null;
        // Decoded in the decode worker when available, locally otherwise; both
        // return { shape:[width,height], exposure, gamma, data } with RGB data.
        // Large local files can overlap the pool startup with the bootstrap
        // worker's RLE scan. Leave small images on their single worker.
        const warmup = (globalThis as any).__tiffVisualizerDecoderWarmup;
        if (warmup?.imageSourceUri === src && warmup.speculativeFormat === 'hdr' &&
            !warmup.speculativeDecodeClaimed && warmup.speculativeDecodeMetrics?.fileBytes >= 16 * 1024 * 1024) {
            prewarmStripPool();
        }
        const speculative = await DecodeWorkerClient.takeSpeculativeDecode(src, loadSignal, 'hdr');
        let parsed: any;
        if (speculative?.ok && speculative.result?.deferToParallelHdr && speculative.sourceBuffer instanceof ArrayBuffer) {
            // Smaller highly compressed files can also pass the pixel gate.
            for (const timing of speculative.result.decodeTimings ?? []) {
                PerfTrace.detail(timing.name, timing.durationMs);
            }
            prewarmStripPool();
            retireAfterLargePlan(this.decodeWorker, speculative.sourceBuffer);
            parsed = await this._decodeParallelOrWhole(speculative.sourceBuffer, src, loadSignal, speculative.result.hdrPlan);
        } else if (speculative?.ok) {
            parsed = speculative.result;
        } else {
            const buffer = speculative?.buffer instanceof ArrayBuffer
                ? speculative.buffer
                : await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'hdr');
            if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
            // Without a bootstrap decode (the standalone viewer, or no speculation),
            // large files still go to the scanline pool; the pool applies its own size gates.
            parsed = buffer.byteLength >= PARALLEL_HDR_MIN_BYTES
                ? await this._planInWorkerThenDecode(buffer, src, loadSignal)
                : await DecodeWorkerClient.decodeWithFallback(
                    this.decodeWorker, 'hdr', buffer, src, loadSignal, decodeHdrLocal);
        }
        if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        const width = parsed.shape[0];
        const height = parsed.shape[1];
        this._lastAllTags = parseAllTagsJson(parsed.allTagsJson);

        const samples: HdrSamples = parsed.samples || { data: parsed.data };

        const channels = 3;
        const renderChannels = 3;

        this._cachedStats = undefined;
        this._lastRaw = {
            width, height, channels: renderChannels, rgbe: samples.rgbe, scales: samples.scales, range: samples.range,
            incomplete: parsed.incomplete,
            get data() { return samples.data; },
        };

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        if (this._isInitialLoad) {
            reportIncompleteImage(this.vscode, parsed.incomplete);
            this._postFormatInfo(width, height, channels, 'HDR');
            this._pendingRenderData = this._lastRaw;
            return { canvas, imageData: new ImageData(1, 1) };
        }

        this._postFormatInfo(width, height, channels, 'HDR');
        const imageData = this._toImageDataFloat(this._lastRaw);
        if (this.vscode) {
            this.vscode.postMessage({ type: 'refresh-status' });
        }
        return { canvas, imageData };
    }

    /**
     * Walk the scanlines in the decode worker, as the bootstrap decode does.
     * The walk copies the whole file into a WebAssembly heap, and the page's
     * own heap never shrinks: planning here would keep a file-sized block of
     * memory for the rest of the session. A worker that planned a large file
     * is retired afterwards for the same reason. A worker that judges the image too small for the pool
     * decodes it whole; without a worker the page plans it as before.
     */
    async _planInWorkerThenDecode(buffer: ArrayBuffer, src: string, loadSignal: AbortSignal | undefined): Promise<any> {
        const worker = this.decodeWorker;
        if (worker && !worker.canDecode('hdr')) { await worker.whenBooting?.(); }
        const pending = worker?.decode('hdr', buffer, { preferParallelHdr: true, returnSource: true });
        if (!pending) { return this._decodeParallelOrWhole(buffer, src, loadSignal); }
        const response = await pending;
        if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        if (response?.ok && !response.result?.deferToParallelHdr) { return response.result; }
        const source = response?.sourceBuffer instanceof ArrayBuffer && response.sourceBuffer.byteLength ? response.sourceBuffer
            : response?.buffer instanceof ArrayBuffer && response.buffer.byteLength ? response.buffer
                : await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'hdr');
        const plan: HdrPlan | undefined = response?.ok ? response.result.hdrPlan ?? undefined : undefined;
        if (!plan) {
            return DecodeWorkerClient.decodeWithFallback(worker, 'hdr', source, src, loadSignal, decodeHdrLocal);
        }
        for (const timing of response.result.decodeTimings ?? []) { PerfTrace.detail(timing.name, timing.durationMs); }
        retireAfterLargePlan(worker, source);
        prewarmStripPool();
        return this._decodeParallelOrWhole(source, src, loadSignal, plan);
    }

    /**
     * Scanline ranges across the strip pool. The source stays intact (the pool
     * copies each range), so a declined or failed parallel decode can still
     * decode it whole.
     */
    async _decodeParallelOrWhole(source: ArrayBuffer, src: string, loadSignal: AbortSignal | undefined, prepared?: HdrPlan): Promise<any> {
        const mainWasm = getWasmModuleSync() || await getWasmModule();
        const parallelStart = performance.now();
        if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        const packed = typeof WebGL2RenderingContext !== 'undefined' && this.settingsManager.settings.gpuAcceleration !== false;
        const parallel = await decodeHdrParallel(source, mainWasm, packed, prepared);
        if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        if (!parallel) {
            return DecodeWorkerClient.decodeWithFallback(
                this.decodeWorker, 'hdr', source, src, loadSignal, decodeHdrLocal);
        }
        PerfTrace.mark('decode-worker(hdr)');
        for (const timing of parallel.timings) { PerfTrace.detail(timing.name, timing.durationMs); }
        const decodedWith = `rust-hdr-wasm (${parallel.workers} scanline workers)`;
        const durationMs = performance.now() - parallelStart;
        this._lastDecodeInfo = { engine: decodedWith, durationMs };
        return {
            shape: [parallel.width, parallel.height], channels: 3,
            exposure: parallel.exposure, gamma: parallel.gamma,
            samples: parallel.samples, allTagsJson: parallel.allTagsJson,
            decodedWith, durationMs,
        };
    }

    _toImageDataFloat(raw: HdrRaster, renderOptions: DeferredRenderOptions = {}): ImageData {
        const { width, height, channels: renderChannels, rgbe, scales } = raw;
        this._lastRenderHistogram = null;
        this._lastRenderUsedWebGL = false;
        const settings = this.settingsManager.settings;

        let stats = this._cachedStats;
        if (!stats && NormalizationHelper.needsStats(settings)) {
            // Calculate stats over RGB channels only (ignore alpha at index 3)
            stats = raw.range ?? ImageStatsCalculator.calculateFloatStats(raw.data, width, height, renderChannels);
            this._cachedStats = stats;
            if (this.vscode) {
                this.vscode.postMessage({ type: 'stats', value: stats });
            }
        }
        const nanColor = this._getNanColor(settings);
        // A packed RGBE texture carries four bytes per pixel. The shader
        // samples the same exponent table as the Rust float decoder.
        const webglData = renderChannels === 3 ? rgbe ?? raw.data : null;
        if (webglData && renderOptions.targetCanvas && this._webglRenderer.canRender({
            data: webglData, rgbeScales: scales,
            width,
            height,
            channels: 3,
            isFloat: true,
            settings
        })) {
            const rendered = this._webglRenderer.render(renderOptions.targetCanvas, {
                data: webglData, rgbeScales: scales,
                width,
                height,
                channels: 3,
                isFloat: true,
                min: (stats && Number.isFinite(stats.min)) ? stats.min : 0,
                max: (stats && Number.isFinite(stats.max)) ? stats.max : 1,
                typeMax: 1.0,
                settings,
                nanColor
            });
            if (rendered) {
                this._lastRenderUsedWebGL = true;
                return renderOptions.placeholderImageData || new ImageData(1, 1);
            }
        }

        const options: RenderOptions = {
            nanColor,
            collectHistogram: renderOptions.collectHistogram === true
        };

        const imageData = ImageRenderer.render(
            raw.data,
            width,
            height,
            renderChannels,
            true, // isFloat
            stats || { min: 0, max: 1 },
            settings,
            options
        );
        this._lastRenderHistogram = options.renderHistogramResult || null;
        return imageData;
    }

    /** What the metadata panel adds to the header lines. */
    metadataFields(): Record<string, string> {
        return extraMetadataFields({ incomplete: this._lastRaw?.incomplete });
    }

    /** Statistics for the metadata panel, without expanding packed pixels to floats for them. */
    extendedStats() {
        const raw = this._lastRaw;
        if (!raw) return null;
        const { rgbe, scales, width, height, channels } = raw;
        return rgbe && scales
            ? ImageStatsCalculator.calculateExtendedStats(rgbe, width, height, channels, scales)
            : ImageStatsCalculator.calculateExtendedStats(raw.data, width, height, channels);
    }

    _getNanColor(settings: ImageSettings): { r: number; g: number; b: number } {
        return resolveNanColor(settings);
    }

    getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
        if (!this._lastRaw) return '';
        const { width, height, channels, rgbe, scales } = this._lastRaw;
        if (width !== naturalWidth || height !== naturalHeight ||
            !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= width || y >= height) return '';

        const pixel = y * width + x;
        const value = (channel: number) => rgbe && scales
            ? Math.fround(rgbe[pixel * 4 + channel] * scales[rgbe[pixel * 4 + 3]])
            : this._lastRaw!.data[pixel * channels + channel];

        const fmt = sampleText;

        return `${fmt(value(0))} ${fmt(value(1))} ${fmt(value(2))}`;
    }

    _postFormatInfo(width: number, height: number, channels: number, formatLabel: string) {
        if (!this.vscode) return;
        this.vscode.postMessage({
            type: 'formatInfo',
            value: {
                width,
                height,
                compression: 'RLE',
                predictor: 1,
                photometricInterpretation: 2,
                planarConfig: 1,
                samplesPerPixel: channels,
                bitsPerSample: 32,
                sampleFormat: 3,
                formatLabel,
                formatType: 'hdr',
                isInitialLoad: this._isInitialLoad
            }
        });
    }

    performDeferredRender(renderOptions: DeferredRenderOptions = {}): ImageData | null {
        if (!this._pendingRenderData) return null;
        const raw = this._pendingRenderData;
        this._pendingRenderData = null;
        this._isInitialLoad = false;
        const imageData = this._toImageDataFloat(raw, renderOptions);
        if (this.vscode) {
            this.vscode.postMessage({ type: 'refresh-status' });
        }
        return imageData;
    }

    renderWithSettings(renderOptions: DeferredRenderOptions = {}): ImageData | null {
        if (!this._lastRaw) return null;
        return this._toImageDataFloat(this._lastRaw, renderOptions);
    }
}
