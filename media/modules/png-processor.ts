import { experimentOn } from './experiment-flag.js';
import { imageRaster, retainedBytes, type ActiveImage, type DecodedSnapshot } from './active-image.js';
import { bootstrapImageFor } from './bootstrap-image.js';
"use strict";
import { NormalizationHelper, ImageRenderer, packRgb24, ImageStatsCalculator } from './normalization-helper.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import { WebGL2FloatRenderer, noteCanvas2d } from './webgl2-float-renderer.js';
import { PerfTrace } from './perf-trace.js';
import { findJpegExifBlob, parsePngChunks, TagEntry } from './tiff-tag-utils.js';
import { DeferredRenderOptions } from './types.js';
import { decodePngSamples } from './wasm-decoders.js';
import { loadUpng } from './lazy-vendor-loader.js';
import { decodeStraightAlpha } from './straight-alpha-decode.js';
import { JPEG_HEAD_BYTES, jpegProcess, readResourceHead, type JpegProcess } from './jpeg-process.js';
import { jpegReadbackOffThreadExact, readJpegPixelsOffThread } from './jpeg-readback.js';

interface RawImageData {
    width: number;
    height: number;
    data: Uint8Array | Uint8ClampedArray | Uint16Array;
    channels: number;
    /** Source layout before the browser expands grayscale pixels to RGBA. */
    sourceChannels?: number;
    bitDepth: number;
    maxValue: number;
    /** If true, data is RGBA format; if false, data is raw channel format */
    isRgbaFormat: boolean;
    /** Whether the image actually has a meaningful alpha channel (native API path only) */
    hasAlpha?: boolean;
    /** Original ImageData from getImageData for zero-copy fast path */
    originalImageData?: ImageData;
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
}

function rawFromReadback(lazy: LazyNativeReadback, originalImageData: ImageData): RawImageData {
    const { width, height, sourceChannels } = lazy;
    return { width, height, sourceChannels, data: originalImageData.data,
        channels: 4, bitDepth: 8, maxValue: 255, isRgbaFormat: true, hasAlpha: false, originalImageData };
}

/** Cache one readback, even if a measurement precedes the first adjustment. */
function nativePixels(lazy: LazyNativeReadback): RawImageData {
    if (lazy.raw) return lazy.raw;
    const { ctx, image, width, height } = lazy;
    const startedAt = performance.now();
    ctx.drawImage(image, 0, 0);
    const raw = lazy.raw = rawFromReadback(lazy, ctx.getImageData(0, 0, width, height));
    PerfTrace.detail('native-readback-main', performance.now() - startedAt);
    return raw;
}

/**
 * PNG Processor for TIFF Visualizer using UPNG.js
 * Supports proper uint16 PNG handling and grayscale/RGB channel detection
 */
export class PngProcessor {
  captureDecoded(): DecodedSnapshot | null {
      const raw = this._lastRaw;
      if (!raw?.data || raw.bitDepth <= 8)
          return null;
      const { width, height } = raw;
      const tags = this._lastAllTags;
      return { width, height, bytes: retainedBytes(raw, tags), restore: () => {
              this._lastRaw = raw;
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
  }

  get activeImage(): ActiveImage {
      const raw = this._lastRaw;
      const lazy = this._lazyNativeReadback;
      return {
          stats: this._cachedStats,
          sampleHistogram: () => lazy?.format === 'JPEG' ? this.getLazyNativeHistogramImageData(1_000_000) : null,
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
    _lastRenderReusedOriginalImageData: boolean;
    _lastRenderUsedWebGL: boolean;
    _webglRenderer: WebGL2FloatRenderer;
    _lazyNativeReadback: LazyNativeReadback | null;
    /** Set before each load; aborts the fetch when a newer image switch supersedes it */
    loadSignal: AbortSignal | undefined;
    /** Off-thread decoder, set by imagePreview.js; null falls back to local decoding */
    decodeWorker: DecodeWorkerClient | null;
    /** Embedded Exif/text tags, for the Metadata panel */
    _lastAllTags: TagEntry[];
    /** Set by imagePreview.js; called when an async embedded-metadata fetch (JPEG Exif) resolves after the image is already displayed */
    onMetadataTagsReady: (() => void) | null;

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
        this._lastAllTags = [];
        this.onMetadataTagsReady = null;
    }

    /**
     * Process PNG/JPEG file - uses native API for 8-bit PNGs and all JPEGs, UPNG for 16-bit PNGs
     * Note: JPEG handling is included here since JPEGs are always 8-bit and use the same native Image API path
     * @param src - Source URI
     */
    async load(src: string): Promise<{ canvas: HTMLCanvasElement, imageData: ImageData | null, canvasAlreadyRendered?: boolean, lazyPixelData?: boolean, displayElement?: HTMLElement }> {
        const loadSignal = this.loadSignal;
        loadSignal?.throwIfAborted();
        // JPEG files always use native browser Image API (they don't support 16-bit)
        const isJpeg = /\.jpe?g$/i.test(src.split(/[?#]/, 1)[0]);

        this._lastAllTags = [];
        if (isJpeg) {
            // Only the frame header is read here: a cancelled prefix read, so
            // the native decode below still gets the resource to itself.
            const head = await readResourceHead(src, JPEG_HEAD_BYTES, loadSignal);
            loadSignal?.throwIfAborted();
            const process = jpegProcess(head);
            if (process.kind !== 'native') { return this._loadNonNativeJpeg(src, process); }
            // Give the visible native decode first access to the resource.
            // Starting an independent full-file Exif fetch first made the two
            // reads contend and delayed first paint for large JPEGs.
            const result = await this._processWithNativeAPI(src, { isJpeg: true });
            if (!loadSignal?.aborted) { this._scheduleJpegExifTags(src, loadSignal); }
            return result;
        }

        // For PNG files, detect bit depth and choose appropriate loader
        // A JPEG the browser cannot draw must report its own error: falling
        // back to the native path below would show the same empty canvas.
        let nonNativeJpeg = false;
        try {
            // Invalidate stats cache for new image
            this._cachedStats = undefined;
            this._cachedStatsRgb24Mode = false;

            const arrayBuffer = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'png');
            loadSignal?.throwIfAborted();
            // The standalone host uses extensionless blob URLs. Identify JPEG
            // from the resident bytes and reuse them for embedded metadata.
            const bytes = new Uint8Array(arrayBuffer);
            if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
                const process = jpegProcess(bytes.subarray(0, JPEG_HEAD_BYTES));
                if (process.kind !== 'native') {
                    nonNativeJpeg = true;
                    return await this._loadNonNativeJpeg(src, process, arrayBuffer);
                }
                const exif = findJpegExifBlob(bytes);
                if (exif) this._scheduleEmbeddedExifTags(exif.slice(), loadSignal, false);
                return this._processWithNativeAPI(src, { isJpeg: true, encodedBytes: arrayBuffer });
            }
            const { exifBlob, textEntries, hasTransparency, animated, colorManaged } = await parsePngChunks(bytes);
            loadSignal?.throwIfAborted();
            this._lastAllTags = textEntries.map(({ name, value }): TagEntry => ({ tag: null, name, group: 'PNG', value }));
            if (exifBlob) {
				// The decode worker takes ownership of arrayBuffer below. Preserve only
				// the small Exif payload and decode it after first paint; TIFF/WASM glue
				// is otherwise an unnecessary startup dependency for ordinary PNGs.
				this._scheduleEmbeddedExifTags(exifBlob.slice(), loadSignal, true);
            }
            if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }

            // Quick bit depth detection from PNG IHDR chunk (just reads byte 24)
            const bitDepth = this._detectPngBitDepth(arrayBuffer);
            // For 8-bit images, use native browser API for better performance.
            // Not when the file carries gAMA, cHRM or iCCP: the browser converts
            // those samples (a stored 1 reads back as 13 with gAMA 1.0), and the
            // picker, histogram and exports must see what the file stores.
            const exactEight = bitDepth === 8 && colorManaged === true && !animated;
            if ((bitDepth === 8 || bitDepth === null) && !exactEight) {
                // The bytes are already resident for IHDR/metadata inspection.
                // Decode this exact buffer through Chromium instead of making
                // the Image element fetch the same resource a second time.
                const channels = this._detectPngChannels(arrayBuffer);
                const opaque = bitDepth === 8 && (channels === 1 || channels === 3) && !hasTransparency && !animated;
                return this._processWithNativeAPI(src, { encodedBytes: arrayBuffer, encodedChannels: channels, opaquePng: opaque, straightAlpha: bitDepth === 8 && !opaque && !animated });
            }

			// Ordinary 8-bit PNGs never pay for the multi-megabyte decode worker.
			// Start it only for precise 16-bit or packed samples.
			await this.decodeWorker?.start();
			if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }

			// Decode with the precise Rust worker. Only a rejected/unsupported
			// 16-bit PNG loads UPNG locally as the compatibility fallback.
            const packed = bitDepth < 8;
            const png = await DecodeWorkerClient.decodeWithFallback(
                this.decodeWorker, packed ? 'png-low' : exactEight ? 'png8' : 'png16', arrayBuffer, src, loadSignal,
                async (b) => {
                    if (!packed) return (await loadUpng()).decode(b);
                    // UPNG returns packed bytes, including row padding. Never
                    // expose those bytes as if each one represented a pixel.
                    const { getWasmModule } = await import('./tiff-wasm-wrapper.js');
                    const wasm = await getWasmModule();
                    loadSignal?.throwIfAborted();
                    return decodePngSamples(b, wasm.decode_png_low, true, 'main');
                });
            loadSignal?.throwIfAborted();
            if (png.wasmFallbackReason) {
                console.warn('[PngProcessor] Rust PNG decoder fell back to UPNG:', png.wasmFallbackReason);
            }

            /*
            png = {
                width: number,
                height: number,
                depth: 1 | 2 | 4 | 8 | 16,  // Bit depth!
                ctype: 0 | 2 | 3 | 4 | 6,   // Color type
                data: ArrayBuffer,           // Raw pixel data
                tabs: {...}                  // Metadata chunks
            }

            Color types:
            0 = Grayscale
            2 = RGB
            3 = Palette (we'll convert to RGB)
            4 = Grayscale + Alpha
            6 = RGBA
            */

            const width = png.width;
            const height = png.height;
            let pngBitDepth = png.depth;
            const colorType = png.ctype;

            // Determine channels
            let channels;
            switch (colorType) {
                case 0: channels = 1; break; // Grayscale
                case 2: channels = 3; break; // RGB
                case 3: channels = 3; break; // Palette → RGB
                case 4: channels = 2; break; // Gray + Alpha
                case 6: channels = 4; break; // RGBA
                default: channels = 3;
            }

            // Convert palette images to RGBA8
            let rawData;
            if (png.decodedData instanceof Uint8Array) {
                rawData = png.decodedData;
            } else if (png.decodedData instanceof Uint16Array && pngBitDepth === 8) {
                // The exact 8-bit path shares the 16-bit carrier; keep uint8.
                rawData = Uint8Array.from(png.decodedData);
            } else if (colorType === 3) {
				const rgba = (await loadUpng()).toRGBA8(png);
                loadSignal?.throwIfAborted();
                rawData = new Uint8Array(rgba[0]); // First frame
                channels = 4;
                pngBitDepth = 8;
            } else {
                // Use raw data - may be uint8 or uint16!
                if (pngBitDepth === 16) {
                    if (png.decodedData instanceof Uint16Array) {
                        rawData = png.decodedData;
                    } else {
                        const swapStart = performance.now();
                        // PNG stores uint16 in big-endian format, need to swap bytes
                        const uint8Data = new Uint8Array(png.data);
                        const uint16Data = new Uint16Array(uint8Data.length / 2);

                        // Swap bytes from big-endian to little-endian
                        let src = 0;
                        for (let i = 0; i < uint16Data.length; i++, src += 2) {
                            uint16Data[i] = (uint8Data[src] << 8) | uint8Data[src + 1];
                        }
                        PerfTrace.detail('png16-main-byte-swap', performance.now() - swapStart);
                        rawData = uint16Data;
                    }
                } else {
                    rawData = new Uint8Array(png.data);
                }
            }

            // A decoder that stops at a truncated or corrupt stream (the UPNG
            // fallback does) returns fewer samples than the header promises.
            // Report it rather than showing a blank image as if it were valid.
            const expectedSamples = width * height * channels;
            if (rawData.length < expectedSamples) {
                const reason = png.wasmFallbackReason ? ` (${png.wasmFallbackReason})` : '';
                const truncated = new Error(`The PNG image data ends early: ${rawData.length.toLocaleString()} of ${expectedSamples.toLocaleString()} samples${reason}`);
                truncated.name = 'TruncatedPngError';
                throw truncated;
            }

            // Store raw data
            this._lastRaw = {
                width,
                height,
                data: rawData,
                channels,
                bitDepth: pngBitDepth,
                maxValue: 2 ** pngBitDepth - 1,
                isRgbaFormat: false  // UPNG path stores raw channel format
            };

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;

            // The tiny bootstrap has already painted the browser's native PNG.
            // Keep that exact element for identity display while retaining the
            // precise decoded samples for the picker, histogram and any later
            // settings render. This avoids a visually pointless img→canvas swap.
            const bootstrapImage = bootstrapImageFor(src);
            // One 16-bit channel may open with settings of its own, so it waits for them.
            const ownSettings = channels === 1 && pngBitDepth === 16 && experimentOn('autoRange16BitGray');
            if (bootstrapImage && !ownSettings && this.canDisplayNativeForSettings(this.settingsManager.settings)) {
                this._postFormatInfo(width, height, channels, pngBitDepth, 'PNG');
                this._pendingRenderData = false;
                this._isInitialLoad = false;
                return { canvas, imageData: null, canvasAlreadyRendered: true, displayElement: bootstrapImage };
            }

            // Send format info BEFORE rendering (for deferred rendering)
            if (this._isInitialLoad) {
                this._postFormatInfo(width, height, channels, bitDepth, 'PNG');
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
            if ((error as Error)?.name === 'AbortError' || (error as Error)?.name === 'TruncatedPngError' || nonNativeJpeg) throw error;
            console.error('PNG processing failed, falling back to browser Image API:', error);
            return this._processWithNativeAPI(src);
        }
    }

    /**
     * A JPEG coding process browsers cannot decode. Lossless JPEG (process
     * 14, as scientific cameras and DICOM use) and 12-bit sequential JPEG
     * decode in the Rust heavy-codec module with their true precision, so a
     * 12-bit image keeps 4095 as its type maximum; the other processes fail
     * by name.
     */
    async _loadNonNativeJpeg(
        src: string,
        process: Exclude<JpegProcess, { kind: 'native' }>,
        encoded?: ArrayBuffer,
    ): Promise<{ canvas: HTMLCanvasElement, imageData: ImageData | null }> {
        if (process.kind === 'unsupported') {
            throw new Error(`This JPEG uses ${process.description}, which browsers cannot decode.`);
        }
        const loadSignal = this.loadSignal;
        this._cachedStats = undefined;
        this._cachedStatsRgb24Mode = false;
        const arrayBuffer = encoded ?? await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'jpeg-lossless');
        loadSignal?.throwIfAborted();
        const { initCodecDecoder } = await import('./codec-wasm-wrapper.js');
        const wasm = await initCodecDecoder();
        loadSignal?.throwIfAborted();
        const startedAt = performance.now();
        const result = wasm.decode_jpeg_lossless_fast(new Uint8Array(arrayBuffer));
        let samples: Uint16Array;
        let width: number, height: number, bits: number, typeMax: number, channels: number;
        try {
            width = result.width;
            height = result.height;
            // Greyscale, or the components of a colour frame interleaved.
            channels = result.channels;
            bits = result.bits_per_sample;
            typeMax = result.type_max;
            samples = result.take_data_as_u16();
        } finally {
            result.free?.();
        }
        PerfTrace.detail('jpeg-lossless-decode', performance.now() - startedAt);
        this._lastRaw = {
            width, height, data: samples, channels, bitDepth: 16, maxValue: typeMax, isRgbaFormat: false,
        };
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        this._postFormatInfo(width, height, channels, bits, process.kind === 'lossless' ? 'Lossless JPEG' : 'JPEG');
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
            if (exifBlob) { this._scheduleEmbeddedExifTags(exifBlob.slice(), loadSignal, false); }
            // The same bytes feed the worker readback; the Exif payload is a copy.
            if (lazy && lazy === this._lazyNativeReadback) { this._prefetchNativePixels(lazy, arrayBuffer, loadSignal); }
        } catch (error) {
            console.warn('[PngProcessor] Failed to read JPEG Exif tags:', error);
        }
    }

    /**
     * Process image using native browser Image API (for 8-bit PNGs and JPEGs)
     * @param src - Source URI
     */
    async _processWithNativeAPI(src: string, {
        encodedBytes, encodedChannels, opaquePng = false, isJpeg = false, straightAlpha = false
    }: { encodedBytes?: ArrayBuffer, encodedChannels?: number | null, opaquePng?: boolean, isJpeg?: boolean, straightAlpha?: boolean } = {}): Promise<{ canvas: HTMLCanvasElement, imageData: ImageData | null, canvasAlreadyRendered?: boolean, lazyPixelData?: boolean, displayElement?: HTMLElement }> {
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
                    canvas.width = image.naturalWidth;
                    canvas.height = image.naturalHeight;

                    const format = isJpeg ? 'JPEG' : 'PNG';

                    // Keep the native image on screen. Avoid copying four bytes
                    // per pixel until a full-resolution consumer needs them.
                    const lazyPng = opaquePng && this.canDisplayNativeForSettings(this.settingsManager.settings);
                    if ((lazyPng || isJpeg) && (bootstrapImage || canvas.width * canvas.height > 100_000)) {
                        image.classList.add('scale-to-fit');
                        this._lastRaw = null;
                        this._cachedStats = undefined;
                        this._cachedStatsRgb24Mode = false;
                        const sourceChannels = encodedChannels ?? 3;
                        const lazy: LazyNativeReadback = { image, canvas, ctx, width: canvas.width, height: canvas.height, format, sourceChannels };
                        this._lazyNativeReadback = lazy;
                        // The object URL's Blob holds its own copy of these bytes.
                        if (isJpeg && encodedBytes) { this._schedulePrefetchNativePixels(lazy, encodedBytes, signal); }
                        this._postFormatInfo(canvas.width, canvas.height, sourceChannels, 8, format);
                        this._pendingRenderData = false;
                        this._isInitialLoad = false;
                        resolve({ canvas, imageData: null, canvasAlreadyRendered: true, lazyPixelData: true, displayElement: image });
                        return;
                    }

                    const straight = straightPixels ? await straightPixels : null;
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
                    this._lastRaw = {
                        width: canvas.width,
                        height: canvas.height,
                        data: rawData,
                        channels: 4,
                        sourceChannels: isJpeg ? 3 : encodedChannels ?? undefined,
                        bitDepth: 8,
                        maxValue: 255,
                        isRgbaFormat: true,
                        hasAlpha,
                        originalImageData: imageData
                    };

                    const reportedChannels = isJpeg ? 3 : encodedChannels || (hasAlpha ? 4 : 3);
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

        const { width, height, data, channels, bitDepth, maxValue, originalImageData } = this._lastRaw;
        const settings = this.settingsManager.settings;
        const isFloat = false; // PNG is always integer

        // Ultra-fast path: If we have the original ImageData from getImageData and no processing is needed, return it directly
        // This is a zero-copy optimization for the common case: 8-bit PNG/JPEG with no normalization or effects
        const isIdentity = NormalizationHelper.isIdentityTransformation(settings);
        const isGammaMode = settings.normalization?.gammaMode || false;
        const rgbAs24BitMode = settings.rgbAs24BitGrayscale && channels >= 3;

        if (originalImageData &&
            isGammaMode &&
            isIdentity &&
            !rgbAs24BitMode &&
            bitDepth === 8) {
            // Can use original ImageData directly - no processing needed
            this._lastRenderReusedOriginalImageData = true;
            return originalImageData;
        }

        // Calculate stats if needed
        if (this._cachedStatsRgb24Mode !== rgbAs24BitMode) {
            this._cachedStats = undefined;
        }
        let stats: { min: number, max: number } | undefined = this._cachedStats;
        if (!stats && NormalizationHelper.needsStats(settings)) {
            stats = ImageStatsCalculator.calculateIntegerStats(data as any, width, height, channels, rgbAs24BitMode);
            this._cachedStats = stats;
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
            typeMax: rgbAs24BitMode ? 16777215 : maxValue
        };
        const typeMax = rgbAs24BitMode ? 16777215 : maxValue;
        const alphaMax = channels === 4 && this._lastRaw.hasAlpha !== false ? maxValue : undefined;
        // A colormap leaves a colour image's colours alone; the GPU then draws
        // through the CPU renderer's own tables, so its bytes are the CPU's.
        const hasColormap = !!settings.displayColormap && settings.displayColormap !== 'none';
        const tables = hasColormap && channels >= 3 && !alphaMax
            ? ImageRenderer.colorTables(data, width, height, channels, isFloat, stats, settings, options) : null;
        const exactColorTable = tables ? { color: tables.color, bits: tables.bits } : undefined;
        if (renderOptions.targetCanvas && this._webglRenderer.canRender({
            data: data as Uint8Array | Uint16Array,
            width,
            height,
            channels,
            isFloat: false,
            settings,
            alphaMax,
            exactColorTable
        })) {
            const rendered = this._webglRenderer.render(renderOptions.targetCanvas, {
                data: data as Uint16Array,
                width,
                height,
                channels,
                isFloat: false,
                min: (stats && Number.isFinite(stats.min)) ? stats.min : 0,
                max: (stats && Number.isFinite(stats.max)) ? stats.max : typeMax,
                typeMax,
                alphaMax,
                exactColorTable,
                settings,
                nanColor: { r: 0, g: 0, b: 0 }
            });
            if (rendered) {
                this._lastRenderUsedWebGL = true;
                return renderOptions.placeholderImageData || new ImageData(1, 1);
            }
        }

        return ImageRenderer.render(
            data,
            width,
            height,
            channels,
            isFloat,
            stats,
            settings,
            options
        );
    }
    /**
     * Read a large JPEG's pixels in a worker (see jpeg-readback.ts) so that
     * the first range, colormap or measurement does not decode it on this
     * thread. Only for files whose worker readback is byte-identical; any
     * failure leaves the main-thread readback in place. Takes `buffer`.
     */
    _prefetchNativePixels(lazy: LazyNativeReadback, buffer: ArrayBuffer, signal: AbortSignal | undefined): void {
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

    _ensureLazyNativeImageData(): ImageData | null {
        if (this._lastRaw?.originalImageData) return this._lastRaw.originalImageData;
        if (!this._lazyNativeReadback) return null;
        this._lastRaw = nativePixels(this._lazyNativeReadback);
        this._lazyNativeReadback = null;
        return this._lastRaw.originalImageData!;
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
        if (!this._lastRaw && !this._ensureLazyNativeImageData()) return null;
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
        const raw = this._lastRaw ?? this._lazyNativeReadback?.raw;
        if (!raw) return '';
        const { width, height, data, channels, bitDepth, maxValue, hasAlpha, sourceChannels, isRgbaFormat } = raw;
        if (width !== naturalWidth || height !== naturalHeight) return '';

        const pixelIdx = y * width + x;
        const dataIdx = pixelIdx * channels;
        const settings = this.settingsManager.settings;

        if (dataIdx >= 0 && dataIdx < data.length) {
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
    _postFormatInfo(width: number, height: number, channels: number, bitDepth: number, formatLabel: string): void {
        if (!this.vscode) return;

        // Per-format settings key: a lossless JPEG is still a JPEG file and
        // shares the JPEG settings, not the PNG ones.
        const isJpeg = formatLabel === 'JPEG' || formatLabel === 'Lossless JPEG';
        const formatType = isJpeg ? 'jpg' : 'png';

        this.vscode.postMessage({
            type: 'formatInfo',
            value: {
                width,
                height,
                compression: isJpeg ? formatLabel : 'Deflate',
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
