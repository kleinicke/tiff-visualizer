import { imageRaster, retainedBytes, type ActiveImage, type DecodedSnapshot } from './active-image.js';
import { Film, frameMetadata } from './animation.js';
import { bootstrapImageFor } from './bootstrap-image.js';
"use strict";
import { NormalizationHelper, ImageRenderer, packRgb24, ImageStatsCalculator } from './normalization-helper.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import { WebGL2FloatRenderer, noteCanvas2d } from './webgl2-float-renderer.js';
import { PerfTrace } from './perf-trace.js';
import { applyDisplayTransform, displayTransform, type DisplayTransform } from './icc-display.js';
import { jpegTags, readJpegIccProfile } from './jpeg-info.js';
import { canvasAreaLimit } from './canvas-limits.js';
import type { ImageLoadResult } from './image-load.js';
import { extraMetadataFields, reportIncompleteImage, type IncompleteImage } from './incomplete-image.js';
import { findJpegExifBlob, parsePngChunks, TagEntry } from './tiff-tag-utils.js';
import { DeferredRenderOptions } from './types.js';
import { decodeCodedJpegWithWasm, decodeJpegSamplesWithWasm, decodePng16Into, decodePng8Into, decodePngSamples } from './wasm-decoders.js';
import { exifOrientation, orientSamples } from './exif-orientation.js';
import { hdrEncoding, hdrLight, nitsReader, type HdrEncoding, type LightPixels } from './light-view.js';
import { shownWith, type ViewSwitch } from './view-switches.js';
import { fetchSource, selectedFile } from './selected-file.js';
import { pngNeedsWorker } from './png-header.js';
import { PaletteIndex } from './palette-index.js';
import { decodeStraightAlpha } from './straight-alpha-decode.js';
import { JPEG_HEAD_BYTES, jpegProcess, readResourceHead, type JpegProcess } from './jpeg-process.js';
import { jpegReadbackOffThreadExact, readJpegPixelsOffThread } from './jpeg-readback.js';

type Samples = Uint8Array | Uint8ClampedArray | Uint16Array;

interface RawImageData {
    width: number;
    height: number;
    data: Samples;
    channels: number;
    /** Source layout before the browser expands grayscale pixels to RGBA. */
    sourceChannels?: number;
    bitDepth: number;
    maxValue: number;
    /** If true, data is RGBA format; if false, data is raw channel format */
    isRgbaFormat: boolean;
    /** Whether the image actually has a meaningful alpha channel (native API path only) */
    hasAlpha?: boolean;
    /** Bits per sample the file states, where `bitDepth` is the carrier's. */
    precision?: number;
    /** How a JPEG the browser cannot draw is coded, for the Metadata panel. */
    coding?: string;
    /** The file ends before the image does; the missing rows are 0. */
    incomplete?: IncompleteImage;
    /** For the indices of a palette PNG: the same pixels in their colours. */
    painted?: RawImageData;
    /** The picture on screen, where the browser converted the colours of these samples. */
    converted?: { image: HTMLImageElement | HTMLCanvasElement; pixels?: RawImageData };
    /** Set for PQ and HLG samples; `light` is their picture while it is shown. */
    hdr?: HdrEncoding;
    light?: LightPixels & { nits: (pixel: ArrayLike<number>) => string };
    /** Turns rendered samples into sRGB when a colour profile says they are something else. */
    display?: DisplayTransform;
    /** Original ImageData from getImageData for zero-copy fast path */
    originalImageData?: ImageData;
}

/** Larger images stay the browser's own element until samples are needed. */
const NATIVE_ELEMENT_PIXELS = 100_000;

/** Stored channels by PNG colour type. */
const CHANNELS_BY_COLOR_TYPE: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

function isPngSignature(bytes: Uint8Array): boolean {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

interface LazyNativeReadback {
    sourceChannels: number;
    raw?: RawImageData;
    image: HTMLImageElement;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    tempCanvas?: HTMLCanvasElement;
    tempCtx?: CanvasRenderingContext2D | null;
    width: number;
    height: number;
    format: string;
    /** The worker readback (jpeg-readback.ts) while it runs; it fills `raw`. */
    prefetch?: Promise<void>;
    /** Set for a file whose colour profile the browser applies: `raw` then waits for the stored samples. */
    display?: DisplayTransform;
    /** Ends `prefetch` when the stored samples have arrived or cannot. */
    settle?: () => void;
}

/**
 * The grey levels of a readback the browser expanded to RGBA, or null when a
 * pixel turns out to have colour (a profile can tint neutral samples).
 */
function greySamples(rgba: Uint8ClampedArray): Uint8Array | null {
    const grey = new Uint8Array(rgba.length / 4);
    for (let i = 0, p = 0; i < grey.length; i++, p += 4) {
        const value = rgba[p];
        if (rgba[p + 1] !== value || rgba[p + 2] !== value) return null;
        grey[i] = value;
    }
    return grey;
}

/** Set when the browser converts this JPEG's colours; CMYK stays its business. */
function jpegDisplay(bytes: Uint8Array, components: number | undefined): DisplayTransform | undefined {
    if (components !== 1 && components !== 3) return undefined;
    const profile = readJpegIccProfile(bytes);
    return (profile && displayTransform(profile, components)) ?? undefined;
}

function rawFromReadback(lazy: LazyNativeReadback, originalImageData: ImageData): RawImageData {
    const { width, height, sourceChannels } = lazy;
    // One stored channel stays one channel: a colormap, the statistics and
    // the layers then see a scalar image, at a quarter of the memory.
    const grey = sourceChannels === 1 ? greySamples(originalImageData.data) : null;
    if (grey) {
        return { width, height, sourceChannels, data: grey, channels: 1, bitDepth: 8, maxValue: 255, isRgbaFormat: false };
    }
    return { width, height, sourceChannels: sourceChannels === 1 ? 3 : sourceChannels, data: originalImageData.data,
        channels: 4, bitDepth: 8, maxValue: 255, isRgbaFormat: true, hasAlpha: false, originalImageData };
}

/** Cache one readback, even if a measurement precedes the first adjustment. */
function nativePixels(lazy: LazyNativeReadback): RawImageData {
    if (lazy.raw) return lazy.raw;
    const { ctx, image, width, height } = lazy;
    const startedAt = performance.now();
    ctx.drawImage(image, 0, 0);
    const raw = rawFromReadback(lazy, ctx.getImageData(0, 0, width, height));
    // While the stored samples are on their way, converted ones only stand in.
    if (!lazy.settle) lazy.raw = raw;
    PerfTrace.detail('native-readback-main', performance.now() - startedAt);
    return raw;
}

/** Fill in `raw.light`. */
async function readLight(raw: RawImageData): Promise<void> {
    if (!raw.hdr || raw.light) return;
    const { data, channels, bitDepth, hdr } = raw;
    raw.light = { ...await hdrLight(data, channels, bitDepth, hdr), nits: await nitsReader(hdr, bitDepth) };
}

/** The light of an HDR picture in the shape it is drawn in; null when it is not shown. */
function lightPixels({ light, width, height, hasAlpha }: RawImageData): Omit<RawImageData, 'data'> & { data: Float32Array } | null {
    return light ? { width, height, data: light.data, channels: light.channels, bitDepth: 32, maxValue: 1,
        isRgbaFormat: false, hasAlpha } : null;
}

/** The picture as the browser decodes it, or null when it cannot. */
async function browserImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement | null> {
    const image = new Image();
    // A native image request cannot carry the IDE revision header.
    const url = selectedFile(src)?.tag ? URL.createObjectURL(await (await fetchSource(src, signal)).blob()) : null;
    try {
        image.src = url ?? src;
        await image.decode();
    } catch { return null; }
    finally { if (url) URL.revokeObjectURL(url); }
    return image;
}

/** The browser's conversion of `raw` to sRGB as pixels, read once; null when it shows the samples as stored. */
function convertedPixels({ converted, width, height, channels }: RawImageData): RawImageData | null {
    if (!converted) return null;
    if (converted.pixels) return converted.pixels;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(converted.image, 0, 0);
    const originalImageData = ctx.getImageData(0, 0, width, height);
    return converted.pixels = { width, height, data: originalImageData.data, channels: 4, bitDepth: 8, maxValue: 255,
        isRgbaFormat: true, hasAlpha: channels === 2 || channels === 4, originalImageData };
}

/**
 * PNG and JPEG. The browser decodes 8-bit files; the Rust decoder reads
 * 16-bit, packed and colour-tagged PNGs, whose stored samples it would change.
 */
export class PngProcessor {
  captureDecoded(): DecodedSnapshot | null {
      const raw = this._lastRaw;
      if (!raw?.data || raw.bitDepth <= 8 || this._frames)
          return null;
      const { width, height } = raw;
      const tags = this._lastAllTags;
      const { light } = raw;
      // The switch may have been used since.
      return { width, height, bytes: retainedBytes(raw, tags), stillCurrent: () => !raw.hdr || (raw.light === light && !!light === shownWith.interpretHdr), restore: () => {
              this._lastRaw = raw;
              this._palette = null;
              this._lastAllTags = tags;
              this._cachedStats = undefined;
              this._cachedStatsRgb24Mode = false;
              this._isInitialLoad = true;
              this._pendingRenderData = true;
          } };
  }

  resetForNewFile(): void {
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this._lastRaw = null; this._lazyNativeReadback = null;
    this._palette = null;
    this._frames?.free();
    this._frames = null;
    this.film?.close();
    this.film = null;
    this.metadata = {};
  }

  get activeImage(): ActiveImage {
      const raw = this._lastRaw;
      const lazy = this._lazyNativeReadback;
      return {
          // Ranges found on the painted colours do not describe the indices.
          stats: raw?.painted && this._statsData !== raw.data ? undefined : this._cachedStats,
          sampleHistogram: () => lazy?.format === 'JPEG' && !(lazy.display && lazy.raw) ? this.getLazyNativeHistogramImageData(1_000_000) : null,
          // Mouse movement needs just one pixel. Analysis, layers and the
          // PNG histogram still receive the complete original raster.
          get raster() {
              const pixels = raw ?? (lazy ? nativePixels(lazy) : null);
              return imageRaster(pixels, { isFloat: false, typeMax: pixels?.maxValue || 255 });
          },
          get storedChannels() {
              const pixels = raw ?? (lazy ? nativePixels(lazy) : null);
              if (!pixels?.isRgbaFormat || !pixels.sourceChannels) return undefined;
              // A tRNS key or palette alpha shows up as transparency in the
              // expansion even though the colour type has no alpha channel.
              const alpha = pixels.hasAlpha !== false;
              if (pixels.sourceChannels === 1) return alpha ? 2 : 1;
              if (pixels.sourceChannels === 3) return alpha ? 4 : 3;
              return pixels.sourceChannels;
          },
          readPixel: (x, y, width, height) => this.getColorAtPixel(x, y, width, height), pixelDisplay: 'byte'
      };
  }

  metadataFields(): Record<string, string> {
      const { animation } = this.metadata;
      return { ...extraMetadataFields({ incomplete: this._lastRaw?.incomplete }), ...(animation ? { Animation: animation } : {}) };
  }

  /** The frames of an animated PNG at their stored depth, read in Rust. */
  private _frames: { count: number, read(index: number): any, free(): void } | null = null;
  /** The same frames as the browser plays them, where it hands them out. */
  film: Film | null = null;
  /** An animation's frames for the navigation controls; empty for a still picture. */
  metadata: Record<string, any> = {};
  readonly config = { formatLabel: 'Animation' };

  /** Whether the open PNG is an animation whose frames can be read one by one. */
  private async _openFrames(bytes: ArrayBuffer): Promise<boolean> {
      if (this._frames) return true;
      const signal = this.loadSignal;
      try {
          const { getWasmModule } = await import('./tiff-wasm-wrapper.js');
          const wasm = await getWasmModule();
          signal?.throwIfAborted();
          const frames = new wasm.PngFrames(new Uint8Array(bytes));
          if (frames.count < 2) { frames.free(); return false; }
          this._frames = frames;
          const film = await Film.open(bytes, 'image/png');
          if (signal?.aborted) film?.close();
          signal?.throwIfAborted();
          this.film = film?.count === frames.count ? film : null;
          if (film && !this.film) film.close();
          return true;
      } catch (error) {
          signal?.throwIfAborted();
          console.warn('[PngProcessor] Showing the first frame of the animation only:', error);
          return false;
      }
  }

  get rawForMetadata(): RawImageData | null {
      const lazy = this._lazyNativeReadback;
      return this._lastRaw ?? (lazy ? nativePixels(lazy) : null);
  }

    settingsManager: any;
    vscode: any;
    _lastRaw: RawImageData | null;
    _pendingRenderData: boolean | null;
    _isInitialLoad: boolean;
    _cachedStats: { min: number, max: number } | undefined;
    _cachedStatsRgb24Mode: boolean;
    /** The samples `_cachedStats` was found on. */
    private _statsData: unknown = null;
    /** The class numbers behind the colours of a palette PNG. */
    _palette: PaletteIndex | null = null;
    _lastRenderReusedOriginalImageData: boolean;
    _lastRenderUsedWebGL: boolean;
    _webglRenderer: WebGL2FloatRenderer;
    _lazyNativeReadback: LazyNativeReadback | null;
    /** Set before each load; aborts the fetch when a newer image switch supersedes it */
    loadSignal: AbortSignal | undefined;
    /** Off-thread decoder, set by imagePreview.js; null falls back to local decoding */
    decodeWorker: DecodeWorkerClient | null;
    /** The general decode worker, for the JPEGs of the codec module. */
    codecWorker: DecodeWorkerClient | null;
    /** Embedded Exif/text tags, for the Metadata panel */
    _lastAllTags: TagEntry[];
    /** Set by imagePreview.js; called when an async embedded-metadata fetch (JPEG Exif) resolves after the image is already displayed */
    onMetadataTagsReady: (() => void) | null;
    /** Called when the stored samples replace the browser's colour-converted ones. */
    onStoredSamplesReady: (() => void) | null;
    /** Called when the palette indices can be read out. */
    onPaletteIndexReady: (() => void) | null = null;

    constructor(settingsManager: any, vscode: any) {
        this.settingsManager = settingsManager;
        this.vscode = vscode;
        this._lastRaw = null;
        this._pendingRenderData = null;
        this._isInitialLoad = true;
        this._cachedStats = undefined;
        this._cachedStatsRgb24Mode = false;
        this._lastRenderReusedOriginalImageData = false;
        this._lastRenderUsedWebGL = false;
        this._webglRenderer = new WebGL2FloatRenderer();
        this._lazyNativeReadback = null;
        this.loadSignal = undefined;
        this.decodeWorker = null;
        this.codecWorker = null;
        this._lastAllTags = [];
        this.onMetadataTagsReady = null;
        this.onStoredSamplesReady = null;
    }

    /**
     * Process PNG/JPEG file - uses native API for 8-bit PNGs and all JPEGs, Rust for the others
     * Note: JPEG handling is included here since JPEGs are always 8-bit and use the same native Image API path
     * @param src - Source URI
     */
    async load(src: string, options: { indices?: Record<string, number> } = {}): Promise<ImageLoadResult> {
        const loadSignal = this.loadSignal;
        loadSignal?.throwIfAborted();
        // JPEG files always use native browser Image API (they don't support 16-bit)
        const isJpeg = /\.(?:jpe?g|jpe|jfif|jif|jps|mpo|thm)$/i.test(src.split(/[?#]/, 1)[0]);

        this._lastAllTags = [];
        this._palette = null;
        if (isJpeg) {
            // Only the frame header is read here: a cancelled prefix read, so
            // the native decode below still gets the resource to itself.
            const head = await readResourceHead(src, JPEG_HEAD_BYTES, loadSignal);
            loadSignal?.throwIfAborted();
            // A PNG with a .jpg name may hold 16-bit samples: decode it as a PNG.
            if (!isPngSignature(head)) {
                let process = jpegProcess(head);
                let encoded: ArrayBuffer | undefined;
                if (process.kind === 'native' && process.incomplete && head.length === JPEG_HEAD_BYTES) {
                    // Metadata fills the prefix; the frame header comes later.
                    encoded = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'jpeg-head');
                    loadSignal?.throwIfAborted();
                    process = jpegProcess(new Uint8Array(encoded));
                }
                if (process.kind !== 'native') { return this._loadNonNativeJpeg(src, process, encoded); }
                // Give the visible native decode first access to the resource.
                // Starting an independent full-file Exif fetch first made the two
                // reads contend and delayed first paint for large JPEGs.
                const result = await this._processWithNativeAPI(src, { isJpeg: true, encodedChannels: process.components === 1 ? 1 : 3, display: jpegDisplay(encoded ? new Uint8Array(encoded) : head, process.components) });
                if (!loadSignal?.aborted) { this._scheduleJpegExifTags(src, loadSignal); }
                return result;
            }
        }

        // For PNG files, detect bit depth and choose appropriate loader
        // A JPEG the browser cannot draw must report its own error: falling
        // back to the native path below would show the same empty canvas.
        let nonNativeJpeg = false;
        let receivedSource = false;
        try {
            // Invalidate stats cache for new image
            this._cachedStats = undefined;
            this._cachedStatsRgb24Mode = false;

            // The browser and IDE have already probed the selected file. Boot
            // during the read and join the same worker below if still needed.
            if (pngNeedsWorker(selectedFile(src)?.header)) { void this.decodeWorker?.start(); }
            const arrayBuffer = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'png');
            receivedSource = true;
            loadSignal?.throwIfAborted();
            // The standalone host uses extensionless blob URLs. Identify JPEG
            // from the resident bytes and reuse them for embedded metadata.
            const bytes = new Uint8Array(arrayBuffer);
            if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
                const process = jpegProcess(bytes);
                if (process.kind !== 'native') {
                    nonNativeJpeg = true;
                    return await this._loadNonNativeJpeg(src, process, arrayBuffer);
                }
                void this._reportCutJpeg(bytes, loadSignal);
                const exif = findJpegExifBlob(bytes);
                this._lastAllTags = jpegTags(bytes);
                if (exif) this._scheduleEmbeddedExifTags(exif.slice(), loadSignal, true);
                return this._processWithNativeAPI(src, { isJpeg: true, encodedBytes: arrayBuffer, encodedChannels: process.components === 1 ? 1 : 3, display: jpegDisplay(bytes, process.components) });
            }
            const { exifBlob, textEntries, hasTransparency, animated, colorManaged, cicp, complete } = await parsePngChunks(bytes);
            loadSignal?.throwIfAborted();
            this._lastAllTags = textEntries.map(({ name, value }): TagEntry => ({ tag: null, name, group: 'PNG', value }));
            if (exifBlob) {
				// The decode worker takes ownership of arrayBuffer below. Preserve only
				// the small Exif payload and decode it after first paint; TIFF/WASM glue
				// is otherwise an unnecessary startup dependency for ordinary PNGs.
				this._scheduleEmbeddedExifTags(exifBlob.slice(), loadSignal, true);
            }
            // The browser turns its decode upright; the exact samples follow it.
            const orientation = exifOrientation(exifBlob);
            if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }

            if (bytes[25] === 3 && !animated) { this._palette = new PaletteIndex(src, orientation, this.decodeWorker, loadSignal); }

            // Quick bit depth detection from PNG IHDR chunk (just reads byte 24)
            const bitDepth = this._detectPngBitDepth(arrayBuffer);
            // For 8-bit images, use native browser API for better performance.
            // Not when the browser would convert the samples to sRGB (a stored 1
            // reads back as 13 with gAMA 1.0): the picker, histogram and
            // exports must see what the file stores.
            // Nor for a file cut short, whose missing rows the browser draws or
            // refuses without a word; only it shows part of an interlaced one.
            const cutShort = !complete && bytes[28] === 0;
            const exactEight = bitDepth === 8 && (colorManaged === true || cutShort) && !animated;
            const held = options.indices?.Frame;
            const frames = animated && await this._openFrames(arrayBuffer) ? this._frames : null;
            const frame = frames ? Math.min(held ?? 0, frames.count - 1) : 0;
            if ((bitDepth === 8 || bitDepth === null) && !exactEight && !frames) {
                // The bytes are already resident for IHDR/metadata inspection.
                // Decode this exact buffer through Chromium instead of making
                // the Image element fetch the same resource a second time.
                const channels = this._detectPngChannels(arrayBuffer);
                const opaque = bitDepth === 8 && (channels === 1 || channels === 3) && !hasTransparency && !animated;
                return this._processWithNativeAPI(src, { encodedBytes: arrayBuffer, encodedChannels: channels, opaquePng: opaque, straightAlpha: bitDepth === 8 && !opaque && !animated, orientation });
            }

			// Ordinary 8-bit PNGs never pay for the multi-megabyte decode worker.
			// Start it only for precise 16-bit or packed samples.
			if (!frames) { await this.decodeWorker?.start(); }
			if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }

			// Decode with the precise Rust worker, or the same decoder here when
			// the worker could not start. Palettes expand to RGB(A) bytes.
            const packed = bitDepth < 8 || bytes[25] === 3;
            const png = frames ? decodePngSamples(arrayBuffer, () => frames.read(frame), false, 'main') : await DecodeWorkerClient.decodeWithFallback(
                this.decodeWorker, packed ? 'png-low' : exactEight ? 'png8' : 'png16', arrayBuffer, src, loadSignal,
                async (b) => {
                    const { getWasmModule } = await import('./tiff-wasm-wrapper.js');
                    const wasm = await getWasmModule();
                    loadSignal?.throwIfAborted();
                    if (packed) return decodePngSamples(b, wasm.decode_png_low, true, 'main');
                    return (exactEight ? decodePng8Into(b, wasm.decode_png8_into, 'main') : decodePng16Into(b, wasm.decode_png16_into, 'main'))
                        ?? decodePngSamples(b, exactEight ? wasm.decode_png_samples_fast : wasm.decode_png16_fast, false, 'main');
                }, { skipLocalWhenDamaged: true });
            loadSignal?.throwIfAborted();

            const pngBitDepth: number = png.depth;
            // Colour types 0, 2, 4 and 6; the decoder has expanded palettes (3).
            const channels = CHANNELS_BY_COLOR_TYPE[png.ctype] ?? 3;
            const samples: Uint8Array | Uint16Array = pngBitDepth <= 8 && png.decodedData instanceof Uint16Array
                // The whole-frame 8-bit path shares the 16-bit carrier; keep uint8.
                ? Uint8Array.from(png.decodedData)
                : png.decodedData;
            const { data: rawData, width, height } = orientSamples(samples, png.width, png.height, channels, orientation);

            // Store raw data
            this._lastRaw = {
                width,
                height,
                data: rawData,
                channels,
                bitDepth: pngBitDepth,
                maxValue: 2 ** pngBitDepth - 1,
                isRgbaFormat: false,
                ...(png.incomplete ? { incomplete: png.incomplete } : {})
            };
            if (this._isInitialLoad) { reportIncompleteImage(this.vscode, png.incomplete); }
            this.metadata = frames ? await frameMetadata(this.film, frames.count, frame, held !== undefined) : {};
            loadSignal?.throwIfAborted();
            const hdr = cicp && hdrEncoding(cicp[0], cicp[1], cicp[3] === 1);
            if (hdr) {
                this._lastRaw.hdr = hdr;
                if (shownWith.interpretHdr) { await readLight(this._lastRaw); }
                loadSignal?.throwIfAborted();
            }

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;

            // The tiny bootstrap has already painted the browser's native PNG.
            // Keep that exact element for identity display while retaining the
            // precise decoded samples for the picker, histogram and any later
            // settings render. This avoids a visually pointless img→canvas swap.
            const nativeImage = bootstrapImageFor(src);
            // Of an animation the page shows one frame at a time itself.
            const bootstrapImage = frames ? null : nativeImage;
            if (bootstrapImage && !png.incomplete && colorManaged && !animated) { this._lastRaw.converted = { image: bootstrapImage }; }
            // Without a bootstrap (the website, the next file of a collection)
            // an HDR picture still opens in the browser's colours: its codes
            // drawn as they are look flat and grey.
            else if (frames && (colorManaged || hdr)) {
                const image = await this.film?.canvas(frame);
                loadSignal?.throwIfAborted();
                if (image?.width === width && image.height === height) { this._lastRaw.converted = { image }; }
            }
            else if (hdr && !png.incomplete && !animated) {
                const image = await browserImage(src, loadSignal);
                loadSignal?.throwIfAborted();
                if (image?.naturalWidth === width && image.naturalHeight === height) { this._lastRaw.converted = { image }; }
            }
            if (bootstrapImage && !png.incomplete && !this._lastRaw.light && this.canDisplayNativeForSettings(this.settingsManager.settings)) {
                this._postFormatInfo(width, height, channels, pngBitDepth, 'PNG');
                this._pendingRenderData = false;
                this._isInitialLoad = false;
                return { canvas, imageData: null, canvasAlreadyRendered: true, displayElement: bootstrapImage };
            }

            // Send format info BEFORE rendering (for deferred rendering)
            if (this._isInitialLoad) {
                this._postFormatInfo(width, height, channels, pngBitDepth, 'PNG');
                this._pendingRenderData = true; // Flag that _lastRaw is ready for deferred render
                // Return placeholder
                const placeholderImageData = new ImageData(1, 1);
                return { canvas, imageData: placeholderImageData };
            }

            // Non-initial loads - render immediately
            this._postFormatInfo(width, height, channels, pngBitDepth, 'PNG');
            const imageData = this._renderToImageData();
            this.vscode.postMessage({ type: 'refresh-status' });
            return { canvas, imageData };
        } catch (error) {
            loadSignal?.throwIfAborted();
            // The browser decodes PNG to 8 bits and stops at the same missing
            // bytes, so it cannot rescue a truncated file; report why instead.
            if ((error as Error)?.name === 'AbortError' || /unexpected end of file/i.test(String((error as Error)?.message)) || nonNativeJpeg) throw error;
            // A failed IDE read cannot be retried through an unversioned
            // image URL. A decoder failure can still use the same revision.
            const versioned = !!selectedFile(src)?.tag;
            if (versioned && !receivedSource) { throw error; }
            console.error('PNG processing failed, falling back to browser Image API:', error);
            return this._processWithNativeAPI(src, versioned
                ? { encodedBytes: await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'png') } : undefined);
        }
    }

    /**
     * A JPEG coding process browsers cannot decode. Lossless JPEG (process
     * 14, as scientific cameras and DICOM use), JPEG-LS, arithmetic coding and
     * 12-bit JPEG decode in the Rust heavy-codec module with their true
     * precision, so a 12-bit image keeps 4095 as its type maximum; the other
     * processes fail by name.
     */
    async _loadNonNativeJpeg(
        src: string,
        process: Exclude<JpegProcess, { kind: 'native' }>,
        encoded?: ArrayBuffer,
    ): Promise<{ canvas: HTMLCanvasElement, imageData: ImageData | null }> {
        if (process.kind === 'unsupported') {
            throw new Error(`This JPEG uses ${process.description}, which this viewer does not support.`);
        }
        const loadSignal = this.loadSignal;
        this._cachedStats = undefined;
        this._cachedStatsRgb24Mode = false;
        const arrayBuffer = encoded ?? await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'jpeg-lossless');
        loadSignal?.throwIfAborted();
        // The worker takes the bytes over; keep the small Exif block.
        const exif = findJpegExifBlob(new Uint8Array(arrayBuffer))?.slice();
        this._lastAllTags = jpegTags(new Uint8Array(arrayBuffer));
        await this.codecWorker?.start();
        if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        const decoded = await DecodeWorkerClient.decodeWithFallback(
            this.codecWorker, 'jpeg-lossless', arrayBuffer, src, loadSignal,
            async (buffer: ArrayBuffer) => {
                const { initCodecDecoder } = await import('./codec-wasm-wrapper.js');
                const wasm = await initCodecDecoder();
                loadSignal?.throwIfAborted();
                return decodeCodedJpegWithWasm(wasm.decode_jpeg_lossless_fast, buffer, 'main');
            }, { codec: true }) as ReturnType<typeof decodeCodedJpegWithWasm>;
        loadSignal?.throwIfAborted();
        // Greyscale, or the components of a colour frame interleaved.
        const { channels, metadata } = decoded;
        // The browser turns the JPEGs it draws upright; so do these.
        const { data, width, height } = orientSamples(decoded.data, decoded.width, decoded.height, channels, exifOrientation(exif));
        const { bitsPerSample: bits, typeMax } = decoded.numericDomain;
        const label = process.kind === 'extended' || process.kind === 'arithmetic' ? 'JPEG' : process.kind === 'jpeg-ls' ? 'JPEG-LS' : 'Lossless JPEG';
        const coding = metadata.maxError > 0 ? `${label}, near-lossless with a maximum error of ${metadata.maxError}` : label;
        this._lastRaw = {
            width, height, data, channels, bitDepth: data instanceof Uint8Array ? 8 : 16, precision: bits, coding,
            // No JPEG process has opacity: further components are plain samples.
            maxValue: typeMax, isRgbaFormat: false, hasAlpha: false,
        };
        if (exif) { this._scheduleEmbeddedExifTags(exif, loadSignal, true); }
        if (metadata.decodeWarning) {
            this.vscode.postMessage({ type: 'showMessage', level: 'warning', message: metadata.decodeWarning });
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        this._postFormatInfo(width, height, channels, bits, label, coding);
        if (this._isInitialLoad) {
            this._pendingRenderData = true;
            return { canvas, imageData: new ImageData(1, 1) };
        }
        const imageData = this._renderToImageData();
        this.vscode.postMessage({ type: 'refresh-status' });
        return { canvas, imageData };
    }

    /**
     * Embedded JPEG metadata needs a second byte consumer, but it is not part
     * of first paint or pixel picking. Let Chromium finish the visible image
     * and the viewer controls before asking for the cached resource bytes.
     */
    _scheduleJpegExifTags(src: string, loadSignal: AbortSignal | undefined): void {
        const load = () => {
            if (!loadSignal?.aborted) { void this._loadJpegExifTags(src, loadSignal); }
        };
        const requestIdle = (globalThis as typeof globalThis & {
            requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
        }).requestIdleCallback;
        if (requestIdle) {
            requestIdle(load, { timeout: 1000 });
        } else {
            setTimeout(load, 250);
        }
    }

    /**
     * The browser fills the missing part of a cut-off JPEG with grey and says
     * nothing. Costs two byte reads for a file that ends as it should.
     */
    async _reportCutJpeg(bytes: Uint8Array, loadSignal: AbortSignal | undefined): Promise<void> {
        if (bytes.length < 4 || (bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9)) { return; }
        // The worker readback may take the bytes over meanwhile.
        const copy = bytes.slice();
        try {
            const { jpegDamageNote } = await import('./tiff-wasm-wrapper.js');
            const message = await jpegDamageNote(copy);
            if (message && !loadSignal?.aborted) { this.vscode.postMessage({ type: 'showMessage', level: 'warning', message }); }
        } catch (error) {
            console.warn('[PngProcessor] Could not check a JPEG without an end marker:', error);
        }
    }

	_scheduleEmbeddedExifTags(exifBlob: Uint8Array, loadSignal: AbortSignal | undefined, append: boolean): void {
		const load = async () => {
			if (loadSignal?.aborted) { return; }
			try {
				const { extractExifTagsFromBlob } = await import('./tiff-wasm-wrapper.js');
				const tags = await extractExifTagsFromBlob(exifBlob);
				if (loadSignal?.aborted) { return; }
				this._lastAllTags = append ? [...this._lastAllTags, ...tags] : tags;
				this.onMetadataTagsReady?.();
			} catch (error) {
				console.warn('[PngProcessor] Failed to read embedded Exif tags:', error);
			}
		};
		const requestIdle = (globalThis as typeof globalThis & {
			requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
		}).requestIdleCallback;
		if (requestIdle) {
			requestIdle(() => { void load(); }, { timeout: 1000 });
		} else {
			setTimeout(() => { void load(); }, 250);
		}
	}

    /**
     * Fetch a JPEG's bytes and, if it carries an Exif APP1 segment, decode it
     * into tags for the Metadata panel. Runs independently of (and doesn't
     * delay) the visible native-Image decode/display path above.
     */
    async _loadJpegExifTags(src: string, loadSignal: AbortSignal | undefined): Promise<void> {
        try {
            const lazy = this._lazyNativeReadback;
            const arrayBuffer = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'jpeg-exif');
            if (loadSignal?.aborted) { return; }
            const exifBlob = findJpegExifBlob(new Uint8Array(arrayBuffer));
            this._lastAllTags = jpegTags(new Uint8Array(arrayBuffer));
            this.onMetadataTagsReady?.();
            if (exifBlob) { this._scheduleEmbeddedExifTags(exifBlob.slice(), loadSignal, true); }
            await this._reportCutJpeg(new Uint8Array(arrayBuffer), loadSignal);
            // The same bytes feed the worker readback; the Exif payload is a copy.
            if (lazy && lazy === this._lazyNativeReadback) { this._prefetchNativePixels(lazy, arrayBuffer, loadSignal); }
        } catch (error) {
            this._lazyNativeReadback?.settle?.();
            console.warn('[PngProcessor] Failed to read JPEG Exif tags:', error);
        }
    }

    /**
     * Process image using native browser Image API (for 8-bit PNGs and JPEGs)
     * @param src - Source URI
     */
    async _processWithNativeAPI(src: string, {
        encodedBytes, encodedChannels, opaquePng = false, isJpeg = false, straightAlpha = false, orientation = 1, display
    }: { orientation?: number, display?: DisplayTransform, encodedBytes?: ArrayBuffer, encodedChannels?: number | null, opaquePng?: boolean, isJpeg?: boolean, straightAlpha?: boolean } = {}): Promise<ImageLoadResult> {
        const signal = this.loadSignal;
        signal?.throwIfAborted();
        const bootstrapImage = bootstrapImageFor(src);
        const image = bootstrapImage || new Image();
        const canvas = document.createElement('canvas');
        canvas.classList.add('scale-to-fit');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });

        if (!ctx) {
            throw new Error('Could not get canvas context');
        }
        // A settings render then offers WebGL a fresh canvas instead of failing
        // on this one and switching the GPU renderer off for the session.
        noteCanvas2d(canvas);

        // Started alongside the element's own decode; awaited only for the
        // full readback below, never by the lazy opaque path.
        const straightPixels = straightAlpha && encodedBytes ? decodeStraightAlpha(encodedBytes, 'image/png') : null;
        const objectUrl = encodedBytes && !bootstrapImage
            ? URL.createObjectURL(new Blob([encodedBytes], { type: isJpeg ? 'image/jpeg' : 'image/png' }))
            : null;
        return new Promise((resolve, reject) => {
            let settled = false;
            const cleanup = () => {
                signal?.removeEventListener('abort', onAbort);
                image.removeEventListener('load', onLoad);
                image.removeEventListener('error', onError);
                if (objectUrl) URL.revokeObjectURL(objectUrl);
            };
            const onAbort = () => {
                if (settled) return;
                settled = true;
                cleanup();
                if (!bootstrapImage) image.removeAttribute('src');
                reject(new DOMException('Load superseded', 'AbortError'));
            };
            const onLoad = () => {
                if (settled) return;
                settled = true;
                void finishLoad();
            };
            const finishLoad = async () => {
                try {
                    if ((isJpeg || opaquePng) && image.naturalWidth * image.naturalHeight > canvasAreaLimit()) {
                        resolve({ canvas, imageData: null, oversized: { image, channels: encodedChannels ?? 3, format: isJpeg ? 'JPEG' : 'PNG', tags: this._lastAllTags } });
                        return;
                    }
                    canvas.width = image.naturalWidth;
                    canvas.height = image.naturalHeight;

                    const format = isJpeg ? 'JPEG' : 'PNG';

                    // Keep the native image on screen. Avoid copying four bytes
                    // per pixel until a full-resolution consumer needs them.
                    const lazyPng = opaquePng && this.canDisplayNativeForSettings(this.settingsManager.settings);
                    if ((lazyPng || isJpeg) && (bootstrapImage || display || canvas.width * canvas.height > NATIVE_ELEMENT_PIXELS)) {
                        image.classList.add('scale-to-fit');
                        this._lastRaw = null;
                        this._cachedStats = undefined;
                        this._cachedStatsRgb24Mode = false;
                        const sourceChannels = encodedChannels ?? 3;
                        const lazy: LazyNativeReadback = { image, canvas, ctx, width: canvas.width, height: canvas.height, format, sourceChannels, display };
                        if (display) {
                            lazy.prefetch = new Promise(resolvePrefetch => {
                                lazy.settle = () => { lazy.prefetch = lazy.settle = undefined; resolvePrefetch(); };
                                signal?.addEventListener('abort', () => lazy.settle?.(), { once: true });
                            });
                        }
                        this._lazyNativeReadback = lazy;
                        // The object URL's Blob holds its own copy of these bytes.
                        if (isJpeg && encodedBytes) { this._schedulePrefetchNativePixels(lazy, encodedBytes, signal); }
                        this._postFormatInfo(canvas.width, canvas.height, sourceChannels, 8, format);
                        this._pendingRenderData = false;
                        this._isInitialLoad = false;
                        resolve({ canvas, imageData: null, canvasAlreadyRendered: true, lazyPixelData: true, displayElement: image });
                        return;
                    }

                    const stored = straightPixels ? await straightPixels : null;
                    const straight = stored && orientSamples(stored.data, stored.width, stored.height, 4, orientation);
                    if (signal?.aborted) throw new DOMException('Load superseded', 'AbortError');
                    let imageData: ImageData;
                    if (straight && straight.width === canvas.width && straight.height === canvas.height) {
                        imageData = new ImageData(straight.data, straight.width, straight.height);
                    } else {
                        ctx.drawImage(image, 0, 0);
                        imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                    }
                    const rawData = imageData.data;

                    // JPEG cannot carry alpha — skip the scan
                    let hasAlpha = false;
                    if (!isJpeg && !opaquePng) {
                        for (let i = 3; i < rawData.length; i += 4) {
                            if (rawData[i] < 255) {
                                hasAlpha = true;
                                break;
                            }
                        }
                    }

                    this._cachedStats = undefined;
                    this._cachedStatsRgb24Mode = false;
                    const grey = encodedChannels === 1 && !hasAlpha ? greySamples(rawData) : null;
                    this._lastRaw = {
                        width: canvas.width,
                        height: canvas.height,
                        data: grey ?? rawData,
                        channels: grey ? 1 : 4,
                        sourceChannels: encodedChannels === 1 && !hasAlpha && !grey ? 3 : encodedChannels ?? (isJpeg ? 3 : undefined),
                        bitDepth: 8,
                        maxValue: 255,
                        isRgbaFormat: !grey,
                        hasAlpha: grey ? undefined : hasAlpha,
                        // Lets a small image keep the canvas already drawn.
                        originalImageData: grey && grey.length > NATIVE_ELEMENT_PIXELS ? undefined : imageData
                    };

                    const reportedChannels = encodedChannels || (hasAlpha ? 4 : 3);
                    this._postFormatInfo(canvas.width, canvas.height, reportedChannels, 8, format);

                    if (bootstrapImage && this.canDisplayNativeForSettings(this.settingsManager.settings)) {
                        this._pendingRenderData = false;
                        this._isInitialLoad = false;
                        resolve({ canvas, imageData: null, canvasAlreadyRendered: true, displayElement: image });
                        return;
                    }
                    this._pendingRenderData = true;

                    resolve({ canvas, imageData, canvasAlreadyRendered: true });
                } catch (error) {
                    reject(error);
                } finally {
                    cleanup();
                }
            };

            const onError = () => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(new Error('Failed to load image'));
            };

            signal?.addEventListener('abort', onAbort, { once: true });
            image.addEventListener('load', onLoad, { once: true });
            image.addEventListener('error', onError, { once: true });
            if (bootstrapImage?.complete) {
                queueMicrotask(() => bootstrapImage.naturalWidth > 0 ? onLoad() : onError());
            } else if (!bootstrapImage) {
                image.src = objectUrl || src;
            }
        });
    }

    canDisplayNativeForSettings(settings: any): boolean {
        const isGammaMode = settings.normalization?.gammaMode || false;
        const isIdentity = NormalizationHelper.isIdentityTransformation(settings);
        const rgbAs24BitMode = settings.rgbAs24BitGrayscale === true;
        const hasColormap = !!settings.displayColormap && settings.displayColormap !== 'none';
        return isGammaMode && isIdentity && !rgbAs24BitMode && !hasColormap;
    }

    /**
     * Render raw image data to ImageData with gamma/brightness corrections
     */
    _renderToImageData(renderOptions: DeferredRenderOptions = {}): ImageData {
        if (!this._lastRaw) return new ImageData(1, 1);
        this._lastRenderReusedOriginalImageData = false;
        this._lastRenderUsedWebGL = false;

        const settings = this.settingsManager.settings;
        const hasColormap = !!settings.displayColormap && settings.displayColormap !== 'none';
        // Palette indices keep their colours until a colormap paints them.
        const stored = hasColormap ? this._lastRaw : this._lastRaw.painted ?? this._lastRaw;
        // Gamma and brightness start from the picture on screen, which the
        // browser may have converted. A range is given in stored values.
        const adjustsPicture = settings.normalization?.gammaMode && !hasColormap && !settings.rgbAs24BitGrayscale;
        const raw = (adjustsPicture && (lightPixels(stored) ?? convertedPixels(stored))) || stored;
        const { width, height, data, channels, bitDepth, maxValue, originalImageData, display } = raw;
        const isFloat = data instanceof Float32Array; // PNG is always integer; its light is not

        // Ultra-fast path: If we have the original ImageData from getImageData and no processing is needed, return it directly
        // This is a zero-copy optimization for the common case: 8-bit PNG/JPEG with no normalization or effects
        const isIdentity = NormalizationHelper.isIdentityTransformation(settings);
        const isGammaMode = settings.normalization?.gammaMode || false;
        const rgbAs24BitMode = settings.rgbAs24BitGrayscale && channels >= 3;

        if (originalImageData &&
            isGammaMode &&
            isIdentity &&
            !rgbAs24BitMode &&
            !(channels === 1 && hasColormap) &&
            bitDepth === 8) {
            // Can use original ImageData directly - no processing needed.
            // The load has drawn its own samples on the canvas already, not the browser's conversion.
            this._lastRenderReusedOriginalImageData = raw === stored;
            return originalImageData;
        }

        // Calculate stats if needed
        if (this._cachedStatsRgb24Mode !== rgbAs24BitMode || this._statsData !== data) {
            this._cachedStats = undefined;
        }
        let stats: { min: number, max: number } | undefined = this._cachedStats;
        if (!stats && NormalizationHelper.needsStats(settings)) {
            // Missing rows hold zeros that are not samples of the image.
            const rows = raw.incomplete?.present ?? height;
            stats = ImageStatsCalculator.calculateIntegerStats(data.subarray(0, rows * width * channels) as any, width, rows, channels, rgbAs24BitMode);
            this._cachedStats = stats;
            this._statsData = data;
            this._cachedStatsRgb24Mode = rgbAs24BitMode;
            if (this.vscode) {
                this.vscode.postMessage({ type: 'stats', value: stats });
            }
        }

        // For gamma mode, provide dummy stats (renderer uses full type range)
        if (isGammaMode && !stats) {
            stats = { min: 0, max: rgbAs24BitMode ? 16777215 : maxValue };
        }

        // Create options object
        const options = {
            rgbAs24BitGrayscale: settings.rgbAs24BitGrayscale && channels >= 3,
            typeMax: rgbAs24BitMode ? 16777215 : maxValue,
            ...(raw.hasAlpha === false ? { extraSamplesAreAlpha: false } : {})
        };
        const typeMax = rgbAs24BitMode ? 16777215 : maxValue;
        const alphaMax = channels === 4 && raw.hasAlpha !== false ? maxValue : undefined;
        // A colormap leaves a colour image's colours alone; the GPU then draws
        // through the CPU renderer's own tables, so its bytes are the CPU's.
        const tables = hasColormap && channels >= 3 && !alphaMax
            ? ImageRenderer.colorTables(data, width, height, channels, isFloat, stats, settings, options) : null;
        const exactColorTable = tables ? { color: tables.color, bits: tables.bits } : undefined;
        if (renderOptions.targetCanvas && this._webglRenderer.canRender({
            data: data as Uint8Array | Uint16Array | Float32Array,
            width,
            height,
            channels,
            isFloat,
            settings,
            alphaMax,
            exactColorTable,
            displayTransform: display
        })) {
            const rendered = this._webglRenderer.render(renderOptions.targetCanvas, {
                data: data as Uint8Array | Uint16Array | Float32Array,
                width,
                height,
                channels,
                isFloat,
                min: (stats && Number.isFinite(stats.min)) ? stats.min : 0,
                max: (stats && Number.isFinite(stats.max)) ? stats.max : typeMax,
                typeMax,
                alphaMax,
                exactColorTable,
                displayTransform: display,
                settings,
                nanColor: { r: 0, g: 0, b: 0 }
            });
            if (rendered) {
                this._lastRenderUsedWebGL = true;
                return renderOptions.placeholderImageData || new ImageData(1, 1);
            }
        }

        const rendered = ImageRenderer.render(
            data,
            width,
            height,
            channels,
            isFloat,
            stats,
            settings,
            options
        );
        // Not a colormap's colours, nor a packed value shown as grey.
        if (display && !rgbAs24BitMode && !(hasColormap && channels === 1)) applyDisplayTransform(rendered.data, display);
        return rendered;
    }
    /**
     * Read a large JPEG's pixels in a worker (see jpeg-readback.ts) so that
     * the first range, colormap or measurement does not decode it on this
     * thread. Only for files whose worker readback is byte-identical; any
     * failure leaves the main-thread readback in place. Takes `buffer`.
     */
    _prefetchNativePixels(lazy: LazyNativeReadback, buffer: ArrayBuffer, signal: AbortSignal | undefined): void {
        if (lazy.settle) { void this._readStoredSamples(lazy, buffer, signal); return; }
        if (lazy.raw || lazy.prefetch || lazy.format !== 'JPEG' || signal?.aborted) return;
        if (!jpegReadbackOffThreadExact(new Uint8Array(buffer))) return;
        const startedAt = performance.now();
        lazy.prefetch = readJpegPixelsOffThread(buffer, signal).then(imageData => {
            lazy.prefetch = undefined;
            if (!imageData || lazy.raw || imageData.width !== lazy.width || imageData.height !== lazy.height) return;
            lazy.raw = rawFromReadback(lazy, imageData);
            PerfTrace.detail('native-readback-worker', performance.now() - startedAt);
        });
    }

    /**
     * Decode what the file stores where the browser shows, and reads back,
     * colours converted from the file's profile. Takes `buffer`.
     */
    async _readStoredSamples(lazy: LazyNativeReadback, buffer: ArrayBuffer, signal: AbortSignal | undefined): Promise<void> {
        const startedAt = performance.now();
        const channels = lazy.sourceChannels === 1 ? 1 : 3;
        try {
            await this.decodeWorker?.start();
            const { data, width, height } = await DecodeWorkerClient.decodeWithFallback(
                this.decodeWorker, 'jpeg', buffer, lazy.image.src, signal,
                async (bytes) => {
                    const { getWasmModule } = await import('./tiff-wasm-wrapper.js');
                    const wasm = await getWasmModule();
                    signal?.throwIfAborted();
                    return decodeJpegSamplesWithWasm(wasm.decode_jpeg_samples, bytes, channels, 'main');
                }, { channels });
            if (signal?.aborted || width !== lazy.width || height !== lazy.height) return;
            lazy.raw = { width, height, data, channels, bitDepth: 8, maxValue: 255, isRgbaFormat: false, display: lazy.display };
            PerfTrace.detail('stored-jpeg-samples', performance.now() - startedAt);
        } catch (error) {
            if (!signal?.aborted) console.warn('[PngProcessor] Showing the browser\'s colour-converted JPEG values:', error);
        } finally {
            lazy.settle?.();
        }
        if (lazy.raw && lazy === this._lazyNativeReadback) this.onStoredSamplesReady?.();
    }

    /** After first paint, as the Exif read does in the extension host. */
    _schedulePrefetchNativePixels(lazy: LazyNativeReadback, buffer: ArrayBuffer, signal: AbortSignal | undefined): void {
        const start = () => {
            if (lazy === this._lazyNativeReadback) this._prefetchNativePixels(lazy, buffer, signal);
        };
        const requestIdle = (globalThis as typeof globalThis & {
            requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
        }).requestIdleCallback;
        if (requestIdle) requestIdle(start, { timeout: 1000 });
        else setTimeout(start, 250);
    }

    /** Settles once a running worker readback has delivered or given up. */
    nativePixelsReady(): Promise<void> {
        return this._lazyNativeReadback?.prefetch ?? Promise.resolve();
    }

    hasLazyNativeReadback(): boolean {
        return !!this._lazyNativeReadback;
    }

    canUseLazyNativeCanvasForSettings(settings: any): boolean {
        if (!this._lazyNativeReadback) return false;
        return this.canDisplayNativeForSettings(settings);
    }

    /** Turn a lazily shown image into samples; false when there is none. */
    _ensureNativeSamples(): boolean {
        if (this._lastRaw) return true;
        if (!this._lazyNativeReadback) return false;
        this._lastRaw = nativePixels(this._lazyNativeReadback);
        this._lazyNativeReadback = null;
        return true;
    }

    getLazyNativeHistogramImageData(maxPixels = 1_000_000): ImageData | null {
        if (!this._lazyNativeReadback) return null;
        const { image, width, height } = this._lazyNativeReadback;
        const pixelCount = width * height;
        const scale = pixelCount > maxPixels ? Math.sqrt(maxPixels / pixelCount) : 1;
        const sampleWidth = Math.max(1, Math.round(width * scale));
        const sampleHeight = Math.max(1, Math.round(height * scale));
        const sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = sampleWidth;
        sampleCanvas.height = sampleHeight;
        const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
        if (!sampleCtx) return null;
        sampleCtx.drawImage(image, 0, 0, sampleWidth, sampleHeight);
        return sampleCtx.getImageData(0, 0, sampleWidth, sampleHeight);
    }

    renderWithSettings(renderOptions: DeferredRenderOptions = {}): ImageData | null {
        if (!this._ensureNativeSamples()) return null;
        return this._renderToImageData(renderOptions);
    }

    /**
     * Get color value at specific pixel coordinates
     * @param x - X coordinate
     * @param y - Y coordinate
     * @param naturalWidth - Image width
     * @param naturalHeight - Image height
     * @returns Formatted color string
     */
    getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
        const color = this._colorAtPixel(x, y, naturalWidth, naturalHeight);
        const raw = this._lastRaw;
        if (raw?.light && color) {
            const at = (y * raw.width + x) * raw.channels;
            return `${color} (${raw.light.nits(raw.data.subarray(at, at + raw.channels))})`;
        }
        const palette = this._palette;
        if (!palette || !color) return color;
        const { plane } = palette;
        if (plane) {
            const index = x >= 0 && x < plane.width ? plane.data[y * plane.width + x] : undefined;
            return index === undefined ? color : `index ${index} (${color})`;
        }
        void palette.read().then(ready => { if (ready && palette === this._palette) this.onPaletteIndexReady?.(); });
        return color;
    }

    /** "Interpret as Light" for a PQ or HLG picture. */
    get viewSwitches(): ViewSwitch[] {
        const raw = this._lastRaw?.painted ?? this._lastRaw;
        if (!raw?.hdr) return [];
        return [{ name: 'interpretHdr', label: 'Interpret as Light (HDR)', on: !!raw.light, set: async on => {
            shownWith.interpretHdr = on;
            if (on) await readLight(raw);
            else raw.light = undefined;
            return true;
        } }];
    }

    /** Whether the open image has a palette whose indices can be shown. */
    get hasPalette(): boolean { return !!this._palette; }

    /** Whether the palette indices, not the colours, are the samples. */
    get showsPaletteIndex(): boolean { return !!this._lastRaw?.painted; }

    /**
     * Make the palette indices the samples that the histogram, measurements
     * and colormaps read, or go back to the colours. False when nothing changed.
     */
    async showPaletteIndex(show: boolean): Promise<boolean> {
        const palette = this._palette;
        const plane = show ? await palette?.read() : null;
        if (!palette || palette !== this._palette || show === this.showsPaletteIndex || !this._ensureNativeSamples()) return false;
        const raw = this._lastRaw!;
        if (plane && (plane.width !== raw.width || plane.height !== raw.height)) return false;
        if (show && !plane) return false;
        this._lastRaw = plane ? { ...plane, channels: 1, maxValue: 2 ** plane.bitDepth - 1, isRgbaFormat: false,
            incomplete: raw.incomplete, painted: raw } : raw.painted!;
        this._cachedStats = undefined;
        const { width, height, channels, sourceChannels, bitDepth } = this._lastRaw;
        this._postFormatInfo(width, height, plane ? 1 : sourceChannels ?? channels, bitDepth, 'PNG');
        return true;
    }

    _colorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
        if (!this._lastRaw && this._lazyNativeReadback && !this._lazyNativeReadback.raw) {
            const lazy = this._lazyNativeReadback;
            if (lazy.width !== naturalWidth || lazy.height !== naturalHeight) return '';
            if (!lazy.tempCanvas) {
                lazy.tempCanvas = document.createElement('canvas');
                lazy.tempCanvas.width = 1;
                lazy.tempCanvas.height = 1;
                lazy.tempCtx = lazy.tempCanvas.getContext('2d', { willReadFrequently: true });
            }
            if (!lazy.tempCtx) return '';
            lazy.tempCtx.clearRect(0, 0, 1, 1);
            lazy.tempCtx.drawImage(lazy.image, x, y, 1, 1, 0, 0, 1, 1);
            const pixel = lazy.tempCtx.getImageData(0, 0, 1, 1).data;
            if (lazy.sourceChannels === 1) {
                return this.settingsManager.settings.normalizedFloatMode ? (pixel[0] / 255).toPrecision(4) : String(pixel[0]);
            }
            return `${pixel[0].toString().padStart(3, '0')} ${pixel[1].toString().padStart(3, '0')} ${pixel[2].toString().padStart(3, '0')}`;
        }
        const raw = this._lastRaw?.painted ?? this._lastRaw ?? this._lazyNativeReadback?.raw;
        if (!raw) return '';
        const { width, height, data, channels, bitDepth, maxValue, hasAlpha, sourceChannels, isRgbaFormat } = raw;
        if (width !== naturalWidth || height !== naturalHeight) return '';

        const pixelIdx = y * width + x;
        const dataIdx = pixelIdx * channels;
        const settings = this.settingsManager.settings;

        if (dataIdx >= 0 && dataIdx < data.length) {
            // Two or four components without opacity: every stored value.
            if (hasAlpha === false && !isRgbaFormat && channels !== 3 && channels !== 1 && !settings.rgbAs24BitGrayscale) {
                return Array.from(data.subarray(dataIdx, dataIdx + channels), value =>
                    settings.normalizedFloatMode ? (value / maxValue).toPrecision(4) : String(value)).join(' ');
            }
            const grayscale = channels === 1 || (isRgbaFormat && sourceChannels === 1);
            if (grayscale && !hasAlpha) {
                // Grayscale
                const value = data[dataIdx];

                // Check if normalized float mode is enabled
                if (settings.normalizedFloatMode) {
                    // Convert uint to normalized float (0-1)
                    const normalized = value / maxValue;
                    return normalized.toPrecision(4);
                }

                // Normal mode - show actual bit depth value
                return value.toString();
            } else if (channels === 2 || (isRgbaFormat && (sourceChannels === 1 || sourceChannels === 2))) {
                // Grayscale + Alpha
                const maxVal = maxValue;
                const gray = data[dataIdx];
                const alpha = data[dataIdx + (isRgbaFormat ? 3 : 1)];
                return `${gray} α:${(alpha / maxVal).toFixed(2)}`;
            } else if (channels === 3 || channels === 4) {
                // RGB or RGBA
                const r = data[dataIdx];
                const g = data[dataIdx + 1];
                const b = data[dataIdx + 2];

                // If RGB as 24-bit grayscale is enabled, show combined value
                if (settings.rgbAs24BitGrayscale && channels >= 3) {
                    const combined24bit = packRgb24(r, g, b, bitDepth === 16);

                    // Apply scale factor for display
                    const scaleFactor = settings.scale24BitFactor || 1000;
                    const scaledValue = (combined24bit / scaleFactor).toFixed(3);

                    if (channels === 4 && hasAlpha !== false) {
                        const maxVal = bitDepth === 16 ? 65535 : 255;
                        const a = data[dataIdx + 3];
                        return `${scaledValue} α:${(a / maxVal).toFixed(2)}`;
                    } else {
                        return scaledValue;
                    }
                }

                // Normal mode - show RGB values
                // hasAlpha=false means native API returned RGBA but image has no real alpha
                const showAlpha = channels === 4 && hasAlpha !== false;
                if (!showAlpha) {
                    if (bitDepth === 16) {
                        return `${r} ${g} ${b}`;
                    } else {
                        return `${r.toString().padStart(3, '0')} ${g.toString().padStart(3, '0')} ${b.toString().padStart(3, '0')}`;
                    }
                } else {
                    // RGBA
                    const maxVal = bitDepth === 16 ? 65535 : 255;
                    const a = data[dataIdx + 3];
                    if (bitDepth === 16) {
                        return `${r} ${g} ${b} α:${(a / maxVal).toFixed(2)}`;
                    } else {
                        return `${r.toString().padStart(3, '0')} ${g.toString().padStart(3, '0')} ${b.toString().padStart(3, '0')} α:${(a / maxVal).toFixed(2)}`;
                    }
                }
            }
        }
        return '';
    }

    /**
     * Post format information to VS Code
     */
    _postFormatInfo(width: number, height: number, channels: number, bitDepth: number, formatLabel: string, coding = formatLabel): void {
        if (!this.vscode) return;

        // Per-format settings key: a lossless JPEG is still a JPEG file and
        // shares the JPEG settings, not the PNG ones.
        const isJpeg = formatLabel !== 'PNG';
        const formatType = isJpeg ? 'jpg' : 'png';

        this.vscode.postMessage({
            type: 'formatInfo',
            value: {
                width,
                height,
                compression: isJpeg ? coding : 'Deflate',
                predictor: 1,
                photometricInterpretation: channels >= 3 ? 2 : 1,
                planarConfig: 1,
                samplesPerPixel: channels,
                bitsPerSample: bitDepth,
                sampleFormat: 1, // Unsigned integer
                formatLabel: `${formatLabel} (${bitDepth}-bit)`,
                formatType: formatType, // 'png' or 'jpg' for independent settings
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
        if (!this._pendingRenderData || !this._lastRaw) {
            return null;
        }

        this._pendingRenderData = null;
        this._isInitialLoad = false;

        PerfTrace.mark('png-deferred-render-start');
        // Render with the correct format-specific settings
        const imageData = this._renderToImageData(renderOptions);

        // Force status refresh
        this.vscode.postMessage({ type: 'refresh-status' });

        return imageData;
    }

    /**
     * Detect PNG bit depth by reading the IHDR chunk
     * @param arrayBuffer - PNG file data
     * @returns Bit depth (1, 2, 4, 8, or 16), or null if detection fails
     */
    _detectPngBitDepth(arrayBuffer: ArrayBuffer): number | null {
        try {
            const data = new Uint8Array(arrayBuffer);

            // PNG signature: 137 80 78 71 13 10 26 10
            if (data.length < 26 || data[0] !== 137 || data[1] !== 80 || data[2] !== 78 || data[3] !== 71) {
                console.warn('PNG: Invalid PNG signature');
                return null;
            }

            // IHDR chunk starts at byte 8
            // Structure: [length:4][type:4="IHDR"][data:13][crc:4]
            // IHDR data: [width:4][height:4][bitDepth:1][colorType:1][compression:1][filter:1][interlace:1]
            const bitDepth = data[24]; // Bit depth is at offset 24

            return bitDepth;
        } catch (error) {
            console.error('PNG: Failed to detect bit depth:', error);
            return null;
        }
    }

	_detectPngChannels(arrayBuffer: ArrayBuffer): number | null {
		const data = new Uint8Array(arrayBuffer);
		if (data.length < 26 || data[0] !== 137 || data[1] !== 80 || data[2] !== 78 || data[3] !== 71) {
			return null;
		}
		// PNG IHDR color type: grayscale, RGB, palette, grayscale+alpha, RGBA.
		return ({ 0: 1, 2: 3, 3: 3, 4: 2, 6: 4 } as Record<number, number>)[data[25]] ?? null;
	}
}
