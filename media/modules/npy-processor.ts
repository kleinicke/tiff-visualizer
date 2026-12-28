import type { ImageLoadResult } from './image-load.js';
import { projectableAxes, projectPlanes } from './plane-projection.js';
import { sampleText } from './number-text.js';
import { imageRaster, retainedBytes, type ActiveImage, type DecodedSnapshot } from './active-image.js';
import type { LayerInput } from './layer-manager';
"use strict";
import { NormalizationHelper, ImageRenderer, ImageStatsCalculator, packFloatRgb24, packRgb24 } from './normalization-helper.js';
import { resolveNanColor } from './nan-color.js';
import { KEPT_RANGE } from './auto-ranges.js';
import { HeldRange, planeQuantity } from './held-range.js';
import { DecodeWorkerClient, type DecodeWorkerLike } from './decode-worker-client.js';
import { RangedFile, RangeUnavailable, readFileRange, readRange } from './ranged-source.js';
import { selectedFile } from './selected-file.js';
import { ciftiScenePlane, npyScenePlane, type NpyPlane } from './npy-header.js';
import { npySceneFactors, readNpyRegion, scanNpyPlane, type NpyReader, type NpyRect } from './npy-scene.js';
import type { TiffPageEntry } from './tiff-pages.js';
import { PerfTrace } from './perf-trace.js';
import { decodeNumpySelectedLocal, requireWasm } from './main-thread-decode.js';
import { sampleRawPreview } from './native-tiff.js';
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
    /** `data` at full precision when float32 rounds some sample; readouts and measurements use it. */
    exactData?: Float64Array;
    dtype: string;
    numericDomain: NumericDomain;
    channels: number;
}

/** Readout blocks and tiles of a matrix shown as a scene, newest last. */
/** Samples kept for readouts: full precision where float32 would round them. */
interface SceneRegion { level: number, x: number, y: number, width: number, height: number, data: Float32Array | Float64Array | Uint8Array | Uint16Array, bytes: number }
const SCENE_CACHE_MAX_BYTES = 96 * 1024 * 1024;
const READOUT_BLOCK = 256;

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

    /**
     * A matrix too large to decode whole opens as a scene (the contract
     * CziProcessor documents): `pageDirectory` lists halvings of the plane,
     * `pageIndex` is the one shown as the base canvas, and finer levels are
     * read from the file rectangle by rectangle (npy-scene.ts).
     */
    pageDirectory: TiffPageEntry[] = [];
    pageIndex = 0;
    readonly isRangedSource = false;
    readonly isProgressiveRemoteBase = false;
    readonly hasGeneratedPreview = false;
    readonly hasLocalFilePreview = false;
    _lastStatistics: { min: number, max: number } | null = null;
    private _scene: { plane: NpyPlane, reader: NpyReader } | null = null;
    private _sceneRegions = new Map<string, SceneRegion>();
    private _sceneRegionBytes = 0;
    private _sceneGeneration = 0;

    get isScene(): boolean { return (this.pageDirectory?.length ?? 0) > 1; }

    private _clearScene(): void {
        this.pageDirectory = [];
        this.pageIndex = 0;
        this._lastStatistics = null;
        this._scene = null;
        this._sceneRegions = new Map();
        this._sceneRegionBytes = 0;
        this._sceneGeneration = (this._sceneGeneration ?? 0) + 1;
    }

    /** Decode a small NPY built from stored bytes with the ordinary decoder. */
    private async _decodePiece(buffer: ArrayBuffer, signal?: AbortSignal): Promise<any> {
        const worker = this.decodeWorker;
        const booting = worker && !worker.canDecode('npy') ? worker.whenBooting?.() : null;
        if (booting) { await booting; }
        const response = worker?.canDecode('npy') ? await worker.decode('npy', buffer, {}) : null;
        if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        if (response?.ok) { return response.result; }
        if (response) { throw new Error(String(response.error || 'NPY decode failed')); }
        return decodeNumpySelectedLocal(buffer, {});
    }

    /** The overview of `src` when it is a matrix too large to open whole. */
    private async _openScene(src: string, planeOf: typeof npyScenePlane, signal?: AbortSignal) {
        const selected = selectedFile(src);
        const source = selected?.source;
        try {
            const started = performance.now();
            const { bytes, total } = selected?.header && selected.header.length >= 10 && source
                ? { bytes: selected.header, total: source.size }
                : await readFileRange(src, 0, 4096, signal);
            const plane = planeOf(bytes, total);
            if (!plane) { return null; }
            const reader: NpyReader = source
                ? { read: (offset, length, s) => source.read(offset, length, s), readRows: source.readRows?.bind(source) }
                : { read: async (offset, length, s) => (await readRange(src, offset, length, s)).bytes };
            const factors = npySceneFactors(plane.width, plane.height);
            const overview = factors[factors.length - 1];
            const width = Math.ceil(plane.width / overview);
            const height = Math.ceil(plane.height / overview);
            void this.decodeWorker?.start();
            // Read every sample once where Rust's sampler takes the dtype as
            // stored, so the range covers the whole array; otherwise read only
            // the overview's rows and use their range.
            // An overview of the whole array (factor 1) is the array itself: decode
            // it as one piece, which also keeps full-precision samples.
            const scan = overview > 1
                ? await scanNpyPlane(await requireWasm('NumPy'), sampleRawPreview, reader, plane, overview, signal)
                : null;
            const piece = await readNpyRegion(reader, plane, overview, scan ? { x: 0, y: 0, width: 1, height: 1 } : { x: 0, y: 0, width, height }, signal);
            const bytesRead = (scan?.bytesRead ?? 0) + piece.bytesRead;
            PerfTrace.detail('npy-scene-read', performance.now() - started);
            PerfTrace.note('npy-scene-bytes', `${(bytesRead / 1048576).toFixed(1)}MB of ${(total / 1048576).toFixed(0)}MB`);
            const parsed = await this._decodePiece(piece.buffer, signal);
            PerfTrace.mark('decode-worker(npy)');
            if (scan) {
                // The decoder supplied the numeric domain and metadata of the
                // dtype; the samples and range are the scan's.
                Object.assign(parsed, { width, height, data: scan.data,
                    stats: scan.min <= scan.max ? { min: scan.min, max: scan.max } : undefined });
                // The exact copy, if any, was of the one-sample piece.
                delete parsed.exactData;
            }
            PerfTrace.note('npy-scene-range', scan ? 'all samples' : 'overview samples');
            return { parsed, plane, reader, factors };
        } catch (error) {
            if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) { throw error; }
            if (!(error instanceof RangeUnavailable)) { console.warn('[NPY] reading the matrix in pieces failed:', error); }
            return null;
        }
    }

    private _installScene(scene: { plane: NpyPlane, reader: NpyReader, factors: number[] }, parsed: any): void {
        const { plane, factors } = scene;
        this._scene = { plane, reader: scene.reader };
        this.pageDirectory = factors.map((factor, index) => ({
            index,
            width: Math.ceil(plane.width / factor),
            height: Math.ceil(plane.height / factor),
            samplesPerPixel: plane.channels,
            subfileType: index === 0 ? 0 : 1,
            kind: index === 0 ? 'image' : 'overview',
            parent: index === 0 ? null : 0,
            reduction: factor,
            subIfdCount: 0,
            blockWidth: 512,
            blockHeight: 512,
        }));
        this.pageIndex = factors.length - 1;
        this._lastStatistics = parsed.stats ? { ...parsed.stats } : null;
        this.metadata = { ...this.metadata, pyramidLevels: factors.length, displayedLevelReduction: factors[factors.length - 1] };
        this._keepSceneRegion(this.pageIndex, 0, 0, parsed.width, parsed.height, parsed.exactData ?? parsed.data);
    }

    private _keepSceneRegion(level: number, x: number, y: number, width: number, height: number, data: SceneRegion['data']): void {
        const bytes = data.byteLength;
        if (!(bytes > 0) || bytes > SCENE_CACHE_MAX_BYTES) { return; }
        const key = `${level}:${x}:${y}:${width}:${height}`;
        const previous = this._sceneRegions.get(key);
        if (previous) { this._sceneRegionBytes -= previous.bytes; }
        this._sceneRegions.delete(key);
        this._sceneRegions.set(key, { level, x, y, width, height, data, bytes });
        this._sceneRegionBytes += bytes;
        while (this._sceneRegionBytes > SCENE_CACHE_MAX_BYTES) {
            // The overview stays: it is visible under every detail tile.
            const oldest = [...this._sceneRegions.entries()].find(([, region]) => region.level !== this.pageIndex);
            if (!oldest) { break; }
            this._sceneRegions.delete(oldest[0]);
            this._sceneRegionBytes -= oldest[1].bytes;
        }
    }

    private _readKept(level: number, x: number, y: number): string | null {
        for (const [key, region] of this._sceneRegions) {
            if (region.level !== level || x < region.x || y < region.y || x >= region.x + region.width || y >= region.y + region.height) { continue; }
            this._sceneRegions.delete(key);
            this._sceneRegions.set(key, region);
            return this._formatPixel(region.data, (y - region.y) * region.width + (x - region.x));
        }
        return null;
    }

    private async _decodeSceneRegion(levelIndex: number, rect: NpyRect, signal?: AbortSignal) {
        const level = this.pageDirectory[levelIndex];
        const scene = this._scene;
        if (!scene || !level) { return null; }
        const generation = this._sceneGeneration;
        const piece = await readNpyRegion(scene.reader, scene.plane, Math.max(1, level.reduction), rect, signal);
        if (generation !== this._sceneGeneration) { return null; }
        const decoded = await this._decodePiece(piece.buffer, signal);
        if (generation !== this._sceneGeneration || !decoded?.data?.length) { return null; }
        this._keepSceneRegion(levelIndex, rect.x, rect.y, decoded.width, decoded.height, decoded.exactData ?? decoded.data);
        return decoded as { width: number, height: number, data: Float32Array | Uint8Array | Uint16Array };
    }

    /** Best value already read at a full-resolution coordinate, finest level first. Never reads. */
    readCachedScenePixel(x: number, y: number): { value: string, exact: boolean } | null {
        for (const level of this.pageDirectory) {
            const reduction = Math.max(1, level.reduction);
            // A coarser level holds the stored element at its grid points only.
            const value = this._readKept(level.index, Math.floor(x / reduction), Math.floor(y / reduction));
            if (value !== null) { return { value, exact: reduction === 1 || (Math.floor(x) % reduction === 0 && Math.floor(y) % reduction === 0) }; }
        }
        return null;
    }

    /** The stored samples in a rectangle of the full array, for measuring. */
    async readFullRegion(rect: NpyRect) {
        const region = await this._decodeSceneRegion(0, rect);
        return region && { ...region, channels: this._lastRaw?.channels || 1 };
    }

    /** The stored value at a full-resolution coordinate; reads and keeps the block around it. */
    async readFullResolutionPixel(x: number, y: number): Promise<string | null> {
        const storedX = Math.floor(x);
        const storedY = Math.floor(y);
        const kept = this._readKept(0, storedX, storedY);
        if (kept !== null) { return kept; }
        const full = this.pageDirectory[0];
        if (!full || storedX < 0 || storedY < 0 || storedX >= full.width || storedY >= full.height) { return null; }
        const rect = { x: Math.floor(storedX / READOUT_BLOCK) * READOUT_BLOCK, y: Math.floor(storedY / READOUT_BLOCK) * READOUT_BLOCK, width: 0, height: 0 };
        rect.width = Math.min(READOUT_BLOCK, full.width - rect.x);
        rect.height = Math.min(READOUT_BLOCK, full.height - rect.y);
        try {
            return await this._decodeSceneRegion(0, rect) ? this._readKept(0, storedX, storedY) : null;
        } catch (error) {
            console.warn('[NPY] region read failed:', error);
            return null;
        }
    }

    /** A level rectangle rendered with the statistics of the overview, as the scene paints it. */
    async renderRegion(levelIndex: number, rect: NpyRect, signal?: AbortSignal): Promise<ImageData | null> {
        try {
            const region = await this._decodeSceneRegion(levelIndex, rect, signal);
            if (!region || signal?.aborted || !this._lastRaw) { return null; }
            const settings = this.settingsManager.settings;
            const channels = this._lastRaw.channels || 1;
            const numericDomain = this._lastRaw.numericDomain;
            const isFloat = (numericDomain?.sampleFormat ?? 3) === 3;
            const rgbAs24BitMode = (settings.rgbAs24BitGrayscale ?? false) && channels === 3;
            const stats = this._keptRange() || this._cachedStats || this._decodedStats || this._lastStatistics || { min: 0, max: 1 };
            return ImageRenderer.render(region.data, region.width, region.height, channels, isFloat, stats, settings, {
                nanColor: this._getNanColor(settings),
                rgbAs24BitGrayscale: rgbAs24BitMode,
                flipY: false,
                typeMin: rgbAs24BitMode || isFloat ? 0 : numericDomain?.typeMin ?? 0,
                typeMax: rgbAs24BitMode ? 0xffffff : isFloat ? undefined : numericDomain?.typeMax,
            } as RenderOptions);
        } catch (error) {
            if (!signal?.aborted) { console.warn('[NPY] region read failed:', error); }
            return null;
        }
    }

    async renderRegionCanvas(levelIndex: number, rect: NpyRect, signal?: AbortSignal): Promise<ImageData | null> {
        return this.renderRegion(levelIndex, rect, signal);
    }

  captureDecoded(): DecodedSnapshot | null {
      const raw = this._lastRaw;
      if (!raw || this.isScene || this.metadata?.selectors?.length) { return null; }
      const metadata = this.metadata || {};
      const decodedStats = this._decodedStats;
      return { width: raw.width, height: raw.height, bytes: retainedBytes(raw, metadata, decodedStats), restore: () => {
          this._clearScene();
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
    this._clearScene();
    this.metadata = {};
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this._lastRaw = null;
  }

  /** The range kept from plane to plane (`keepPlaneRange`). */
  heldRange = new HeldRange();
  private _postedKeptRange = false;

  setAutoRange(label: string): void {
      if (label !== KEPT_RANGE) { this.heldRange.refit(); }
  }

  /** The range Auto mode keeps for the shown plane, null when it uses its own. */
  private _keptRange(): { min: number, max: number } | null {
      const { selectedIndices, projection } = this.metadata ?? {};
      if (!selectedIndices) { return null; }
      const settings = this.settingsManager.settings;
      return NormalizationHelper.needsStats(settings) && !(settings.rgbAs24BitGrayscale && this._lastRaw?.channels === 3)
          ? this.heldRange.at(JSON.stringify([selectedIndices, projection]), planeQuantity(this.metadata)) : null;
  }

  get activeImage(): ActiveImage {
      return { stats: this._keptRange() ?? this._cachedStats, histogram: this._lastRenderHistogram, typeMin: this._lastRaw?.numericDomain?.typeMin, raster: imageRaster(this._lastRaw && { ...this._lastRaw, data: this._lastRaw.exactData ?? this._lastRaw.data }, this._lastRaw?.numericDomain ? { isFloat: this._lastRaw.numericDomain.sampleFormat === 3, typeMax: this._lastRaw.numericDomain.typeMax, sourceNumericType: this._lastRaw.numericDomain.sourceNumericType as LayerInput['sourceNumericType'] } : npyTypeInfo(this._lastRaw?.dtype)),
          ...(typeof this.metadata?.unit === 'string' && this.metadata.unit ? { unit: this.metadata.unit } : {}),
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
    /** Set for an NPZ archive that may open by range; it decodes the ranges. */
    archiveWorker: DecodeWorkerLike | null = null;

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

    /** Told which plane a projection is reading. */
    onProjectionProgress: ((done: number, total: number) => void) | null = null;

    /** The axes whose planes can be shown as one picture. */
    projectionAxes(): string[] {
        return this._lastRaw && !this.isScene ? projectableAxes(this.metadata) : [];
    }

    private async _decode(src: string, decodeOptions: Record<string, any>, loadSignal?: AbortSignal) {
        const computeStats = NormalizationHelper.needsStats(this.settingsManager.settings);
        const rangedWorker = this.archiveWorker ?? (decodeOptions.rawVolume || decodeOptions.rangedNpy ? this.decodeWorker : null);
        if (rangedWorker && this._workerCachedSource !== src) {
            const format = decodeOptions.rawVolume ? 'volume' : 'npy';
            const cached = this._rangedFile?.src === src ? this._rangedFile : undefined;
            const before = cached?.bytesRead || 0;
            try {
                const file = cached || (this.archiveWorker ? await RangedFile.openArchive(src, loadSignal)
                    : await RangedFile.openArray(src, format, loadSignal));
                if (file) {
                    await rangedWorker.start();
                    loadSignal?.throwIfAborted();
                    if (rangedWorker.canDecode(`${format}-ranged`)) {
                        const result = await file.decode(rangedWorker, format, { ...decodeOptions, computeStats }, loadSignal);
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
        this._workerCachedSource = parsed.sourceRetained !== false && (parsed.metadata?.arrays || decodeOptions.volumeFormat) ? src : '';
        return parsed;
    }

    async load(src: string, decodeOptions: Record<string, any> = {}): Promise<ImageLoadResult> {
        const loadSignal = this.loadSignal;
        this._cachedStats = undefined;
        this._cachedStatsRgb24Mode = false;
        // Once a volume is open slice by slice it is no single matrix.
        const planeOf = decodeOptions.rawVolume ? (this._rangedFile?.src === src || this._workerCachedSource === src ? null : ciftiScenePlane)
            : decodeOptions.rangedNpy ? npyScenePlane : null;
        const scene = planeOf ? await this._openScene(src, planeOf, loadSignal) : null;
        const { projection, carryPlane, ...planeOptions } = decodeOptions;
        let parsed = scene ? scene.parsed : await this._decode(src, planeOptions, loadSignal);
        // The file's axes are known only now, so its own first plane was read before.
        const carried = scene ? null : carryPlane?.(parsed.metadata);
        if (carried) { parsed = await this._decode(src, { ...planeOptions, indices: { ...planeOptions.indices, ...carried } }, loadSignal); }
        if (projection && !scene) {
            const indices = parsed.metadata?.selectedIndices || {};
            parsed = await projectPlanes(parsed, projection,
                index => this._decode(src, { ...planeOptions, indices: { ...indices, [projection.axis]: index } }, loadSignal),
                { signal: loadSignal, onProgress: (done, total) => this.onProjectionProgress?.(done, total) });
        }
        loadSignal?.throwIfAborted();
        this._clearScene();
        this.metadata = parsed.metadata || {};
        const { data, width, height, metadata, numericDomain, channels, stats } = parsed;
        // The numpy dtype string (e.g. "<f4") is user-visible display info,
        // not part of the DecodedArray schema — it travels through
        // `metadata.dtype` (see crates/image-decoders/src/formats/npy.rs).
        const dtype: string = (metadata && metadata.dtype) || '';
        const previous = this._lastRaw?.numericDomain;
        if (previous && (previous.sampleFormat !== numericDomain.sampleFormat || previous.bitsPerSample !== numericDomain.bitsPerSample)) { this._isInitialLoad = true; }
        this._lastRaw = { width, height, data, dtype, numericDomain, channels, ...(parsed.exactData ? { exactData: parsed.exactData } : {}) };
        // Stats computed once inside the Rust decoder (DecodedArray::finalize_stats).
        // Only valid for the plain (non-rgbAs24BitGrayscale) render — see
        // _toImageDataFloat, which recomputes in JS when that mode is on.
        this._decodedStats = stats;
        if (scene) { this._installScene(scene, parsed); }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        // Send format info BEFORE rendering (for deferred rendering)
        this._postFormatInfo(scene ? scene.plane.width : width, scene ? scene.plane.height : height, decodeOptions.volumeFormat || 'NPY/NPZ');
        if (this._isInitialLoad) {
            this._pendingRenderData = { data, width, height };
            // Return placeholder
            const placeholderImageData = new ImageData(1, 1);
            return { canvas, imageData: placeholderImageData };
        }

        return {
            canvas, imageData: null,
            renderPlane: (targetCanvas?: HTMLCanvasElement) => {
                const imageData = this._toImageDataFloat(data, width, height, { targetCanvas });
                this.vscode.postMessage({ type: 'refresh-status' });
                return { imageData, usedWebGL: this._lastRenderUsedWebGL };
            },
        };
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

        if (NormalizationHelper.needsStats(settings) && !rgbAs24BitMode) {
            const kept = this._keptRange();
            if (kept) {
                this.vscode?.postMessage({ type: 'stats', value: { ...kept, label: KEPT_RANGE } });
            } else if (this._postedKeptRange && stats) {
                this.vscode?.postMessage({ type: 'stats', value: stats });
            }
            this._postedKeptRange = !!kept;
            stats = kept ?? stats;
            this.heldRange.drawn(stats);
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
        const { width, height, data, exactData } = this._lastRaw;
        if (width !== naturalWidth || height !== naturalHeight) return '';
        // RGB-as-24-bit packs the carrier's samples; every other readout
        // shows the full-precision values when there are any.
        const rgbAs24 = (this.settingsManager.settings.rgbAs24BitGrayscale ?? false) && this._lastRaw.channels === 3;
        return this._formatPixel(exactData && !rgbAs24 ? exactData : data, y * width + x);
    }

    /** The readout text of pixel `pixelIdx` of `data`, a raster with this array's channels and dtype. */
    private _formatPixel(data: Float32Array | Float64Array | Uint8Array | Uint16Array, pixelIdx: number): string {
        if (!this._lastRaw) return '';
        const { channels, numericDomain } = this._lastRaw;
        const settings = this.settingsManager.settings;
        const rgbAs24BitMode = (settings.rgbAs24BitGrayscale ?? false) && channels === 3;
        const normalizedFloatMode = settings.normalizedFloatMode;
        const formatNumber = sampleText;

        if (rgbAs24BitMode) {
            // RGB as 24-bit grayscale: show combined value
            const srcIdx = pixelIdx * 3;
            const combined24bit = data instanceof Float32Array || data instanceof Float64Array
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
                ...this.metadata, sides: undefined,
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
