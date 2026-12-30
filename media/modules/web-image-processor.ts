import { imageRaster, type ActiveImage } from './active-image.js';
import { bootstrapImageFor } from './bootstrap-image.js';
"use strict";
import { NormalizationHelper, ImageRenderer, ImageStatsCalculator, packRgb24 } from './normalization-helper.js';
import type { SettingsManager, ImageSettings } from './settings-manager.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import { decodeBmp24 } from './bmp-fast.js';
import { decodeBmpLocal, decodeIconLocal } from './main-thread-decode.js';
import { extensionOf } from './format-registry.js';
import { extraMetadataFields, reportIncompleteImage } from './incomplete-image.js';
import { hdrLight, nitsReader, type HdrEncoding, type LightPixels } from './light-view.js';
import { shownWith, type ViewSwitch } from './view-switches.js';
import { findWebpExifBlob, latin1Decode } from './tiff-tag-utils.js';
import { exifOrientation } from './exif-orientation.js';
import type { DeferredRenderOptions, Stats } from './types.js';
import { readResourceHead } from './jpeg-process.js';
import { Film, frameMetadata } from './animation.js';
import { decodeStraightAlpha } from './straight-alpha-decode.js';

type VsCodeApi = { postMessage: (msg: any) => any };

/** Enough of an AVIF file for the properties of its pictures. */
const AVIF_HEAD_BYTES = 65536;

/** Enough of a WebP or AVIF file to tell whether it is an animation. */
const ANIMATION_HEAD_BYTES = 64;

function isAnimation(head: Uint8Array, formatType: string): boolean {
  const text = latin1Decode(head);
  return formatType === 'webp'
    // The extended header, its first byte of flags.
    ? text.slice(12, 16) === 'VP8X' && (head[20] & 2) !== 0
    // The brands an AVIF names in its first box.
    : text.slice(0, head[2] << 8 | head[3]).includes('avis');
}

/** Draws a decoded picture, which it closes, the way Exif `orientation` says it is meant to be seen, and reads it back. */
export function drawUpright(bitmap: ImageBitmap, orientation: number, canvas: HTMLCanvasElement): ImageData {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not get canvas context');
  const { width: w, height: h } = bitmap;
  const swap = orientation >= 5;
  canvas.width = swap ? h : w;
  canvas.height = swap ? w : h;
  // Exif orientations 2-8 as canvas transforms of the stored w x h image.
  const transforms: Record<number, [number, number, number, number, number, number]> = {
    2: [-1, 0, 0, 1, w, 0], 3: [-1, 0, 0, -1, w, h], 4: [1, 0, 0, -1, 0, h],
    5: [0, 1, 1, 0, 0, 0], 6: [0, 1, -1, 0, h, 0], 7: [0, -1, -1, 0, h, w], 8: [0, -1, 1, 0, 0, w],
  };
  if (transforms[orientation]) ctx.setTransform(...transforms[orientation]);
  ctx.drawImage(bitmap, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  bitmap.close();
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Web Image Processor for TIFF Visualizer.
 * Handles native browser formats: WebP, AVIF, BMP, ICO.
 *
 * BMPs are read here: 24-bit rows directly (bmp-fast.ts), other layouts in Rust
 * on the decode worker. The other formats, and BMPs with a colour profile, are
 * decoded via the browser's Image element and canvas.getImageData(), which
 * always returns 4-channel RGBA regardless of the source color space.
 * We scan the alpha channel to detect whether the image actually carries
 * transparency so the pixel inspector only shows α: when meaningful.
 */
export class WebImageProcessor {
  resetForNewFile(): void {
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this._lastRaw = null;
    this._hdr = null;
    this.film?.close();
    this.film = null;
  }

  get activeImage(): ActiveImage {
      const raw = this._lastRaw;
      return { stats: this._cachedStats, raster: imageRaster(raw, { isFloat: false, typeMax: raw?.maxValue ?? 255 }),
          // Pixels are RGBA here; an image without transparency stores (and
          // inspects as) three samples, or one when a BMP's palette is grey,
          // as the format info reports.
          storedChannels: raw ? (raw.isGrey ? 1 : 3) + (raw.hasAlpha ? 1 : 0) : undefined,
          readPixel: (x, y, width, height) => this.getColorAtPixel(x, y, width, height), pixelDisplay: 'byte' };
  }

    settingsManager: SettingsManager;
    vscode: VsCodeApi;
    _lastRaw: {
        width: number;
        height: number;
        /** RGBA, or the RGB samples of an AVIF of more than 8 bits. */
        data: Uint8ClampedArray | Uint16Array;
        channels: 1 | 3 | 4;
        bitDepth: number;
        maxValue: number;
        hasAlpha: boolean;
        isGrey?: boolean;
        /** The 8-bit samples as they are drawn without any setting. */
        originalImageData?: ImageData;
        /** For the stored samples of a PQ or HLG picture: how it is drawn. */
        light?: LightPixels & { nits: (pixel: ArrayLike<number>) => string };
    } | null;
    /** The open file when it is a PQ or HLG AVIF, with the browser's 8-bit conversion of it. */
    private _hdr: { src: string; formatName: string; converted: NonNullable<WebImageProcessor['_lastRaw']> } | null = null;
    _pendingRenderData: boolean | null;
    _isInitialLoad: boolean;
    _cachedStats: Stats | undefined;
    private _cachedStatsRgb24 = false;
    loadSignal: AbortSignal | undefined;
    /** Off-thread decoder for the BMP layouts not read here. */
    decodeWorker: DecodeWorkerClient | null = null;

    constructor(settingsManager: SettingsManager, vscode: VsCodeApi) {
        this.settingsManager = settingsManager;
        this.vscode = vscode;
        this._lastRaw = null;
        this._pendingRenderData = null;
        this._isInitialLoad = true;
        this._cachedStats = undefined;
        this.loadSignal = undefined; // Set before each load; superseded loads are discarded by the caller's generation check
    }

    /** The open file's frames when it is an animation the browser can take apart. */
    film: Film | null = null;
    /** An icon's pictures or an animation's frames, for the navigation controls, or what a cut BMP misses. */
    metadata: Record<string, any> = {};
    /** The first row a cut BMP holds; most store the last one first. */
    private _firstRow = 0;
    metadataFields(): Record<string, string> {
        const { incomplete, animation } = this.metadata;
        return { ...extraMetadataFields({ incomplete }), ...(animation ? { Animation: animation } : {}) };
    }
    get config() { return { formatLabel: this.film ? 'Animation' : 'Icon' }; }

    async load(src: string, options: { indices?: Record<string, number> } = {}): Promise<{ canvas: HTMLCanvasElement; imageData: ImageData | null; canvasAlreadyRendered?: boolean; displayElement?: HTMLElement }> {
        // What the contents were recognised as, else the extension of the
        // resource name; not of `src`, as the standalone viewer loads blob: URLs.
        const { formatHint, resourceUri } = this.settingsManager.settings;
        const extension = formatHint || extensionOf(String(resourceUri || src));
        let formatName = 'WebP';
        let formatType = 'webp';
        if (extension === 'avif') { formatName = 'AVIF'; formatType = 'avif'; }
        else if (extension === 'bmp' || extension === 'dib') { formatName = 'BMP'; formatType = 'bmp'; }
        else if (extension === 'ico' || extension === 'cur') { formatName = 'ICO'; formatType = 'ico'; }

        this._cachedStats = undefined;
        this.metadata = {};
        this._firstRow = 0;
        this._hdr = null;

        if (formatType === 'ico') {
            const icon = await this._loadIcon(src, options.indices?.Picture);
            if (icon) return icon;
        }
        // Read BMP rows directly, even behind a native first paint:
        // waiting for Chromium's <img> decode of a large BMP is far slower
        // (over a second for 75 MB in VS Code) than reading the rows here.
        if (formatType === 'bmp') {
            const direct = await this._loadBmpDirect(src);
            if (direct) return direct;
        }
        // Chromium applies Exif orientation to JPEG and PNG but not to WebP,
        // so a WebP photo from a rotated camera showed sideways. Read its
        // orientation alongside the decode and draw it upright ourselves.
        if (formatType === 'webp' || formatType === 'avif') {
            const animated = await this._loadAnimated(src, formatName, formatType, options.indices?.Frame);
            if (animated) return animated;
        }
        const coding = formatType === 'avif' ? this._avifCoding(src) : Promise.resolve({ bits: 8, hdr: false });
        const orientation = formatType === 'webp' ? this._webpOrientation(src) : Promise.resolve(1);
        const bootstrapImage = bootstrapImageFor(src);
        const image = bootstrapImage || new Image();
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Could not get canvas context');

        return new Promise((resolve, reject) => {
            let settled = false;
            const onLoad = async () => {
                if (settled) return;
                settled = true;
                try {
                    const turn = await orientation;
                    const { bits, hdr } = await coding;
                    const deep = bits > 8 && !hdr ? await this._deepAvif(src, image) : null;
                    if (deep) {
                        this._lastRaw = { ...deep, channels: 3, bitDepth: deep.bits, maxValue: 2 ** deep.bits - 1, hasAlpha: false };
                        canvas.width = deep.width;
                        canvas.height = deep.height;
                        resolve(this._keepsNative(bootstrapImage)
                            ? this._finishNative(bootstrapImage!, canvas, false, formatName, formatType)
                            : this._finishDecoded(canvas, false, formatName, formatType));
                        return;
                    }
                    if (bits > 8) formatName = `${formatName}, ${bits}-bit source`;
                    if (turn > 1) {
                        resolve(await this._loadOriented(src, turn, canvas, formatName, formatType));
                        return;
                    }
                    canvas.width = image.naturalWidth;
                    canvas.height = image.naturalHeight;
                    ctx.drawImage(image, 0, 0);

                    let imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                    let rawData = imageData.data;

                    // Determine whether this image actually uses the alpha channel.
                    // If every alpha byte is 255, the image is opaque RGB — don't show α:.
                    let hasAlpha = false;
                    for (let i = 3; i < rawData.length; i += 4) {
                        if (rawData[i] < 255) { hasAlpha = true; break; }
                    }
                    // The canvas readback is premultiplied, which rounds colour
                    // under partial alpha; read the stored samples instead.
                    if (hasAlpha) {
                        const straight = await this._straightAlpha(src, formatType, canvas.width, canvas.height);
                        if (straight) { imageData = straight; rawData = straight.data; }
                    }

                    this._lastRaw = {
                        width: canvas.width,
                        height: canvas.height,
                        data: rawData,
                        channels: 4, // canvas.getImageData always returns RGBA
                        bitDepth: 8,
                        maxValue: 255,
                        hasAlpha,
                        originalImageData: imageData
                    };

                    if (hdr) {
                        this._hdr = { src, formatName, converted: this._lastRaw };
                        if (shownWith.interpretHdr) await this._readLight();
                    }
                    if (this._keepsNative(bootstrapImage)) {
                        resolve(this._finishNative(image, canvas, hasAlpha, formatName, formatType));
                        return;
                    }

                    resolve(this._finishDecoded(canvas, hasAlpha, formatName, formatType));
                } catch (error) {
                    reject(error);
                }
            };

            const onError = () => {
                if (settled) return;
                settled = true;
                reject(new Error(
                    `Failed to load ${formatName} image. ` +
                    `Check that ${formatName} is supported by your VS Code/Electron version.`
                ));
            };

            image.addEventListener('load', () => void onLoad(), { once: true });
            image.addEventListener('error', onError, { once: true });
            if (bootstrapImage?.complete) {
                queueMicrotask(() => bootstrapImage.naturalWidth > 0 ? void onLoad() : onError());
            } else if (!bootstrapImage) {
                image.src = src;
            }
        });
    }

    /**
     * One frame of an animated WebP or AVIF, the first when none is named; null
     * leaves a still picture, or a browser that hands out no frames, to `<img>`.
     */
    private async _loadAnimated(src: string, formatName: string, formatType: string, held: number | undefined): Promise<{ canvas: HTMLCanvasElement; imageData: ImageData } | null> {
        const { loadSignal } = this;
        if (!this.film) {
            const mime = `image/${formatType}`;
            try {
                if (!isAnimation(await readResourceHead(src, ANIMATION_HEAD_BYTES, loadSignal), formatType)) return null;
                const bytes = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, formatType);
                // Frames arrive unturned; a camera writes no animations.
                if (formatType === 'webp' && exifOrientation(findWebpExifBlob(new Uint8Array(bytes))) > 1) return null;
                const film = await Film.open(bytes, mime);
                if (loadSignal?.aborted) film?.close();
                loadSignal?.throwIfAborted();
                this.film = film;
            } catch (error) {
                if (loadSignal?.aborted) throw error;
            }
            if (!this.film) return null;
        }
        const { film } = this;
        const index = Math.min(held ?? 0, film.count - 1);
        const canvas = await film.canvas(index);
        const { width, height } = canvas;
        const drawn = canvas.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height).data;
        const hasAlpha = drawn.some((value, at) => (at & 3) === 3 && value < 255);
        // Only under transparency does the canvas change the stored colours.
        const stored = hasAlpha ? await film.samples(index) : null;
        const metadata = await frameMetadata(film, film.count, index, held !== undefined);
        const { bits } = formatType === 'avif' ? await this._avifCoding(src) : { bits: 8 };
        loadSignal?.throwIfAborted();
        // The page's own <img> plays on its own and cannot be stopped.
        bootstrapImageFor(src);
        const data = stored?.width === width && stored.height === height ? stored.data : drawn;
        const result = this._finishRaster({ width, height, data }, false, hasAlpha,
            bits > 8 ? `${formatName}, ${bits}-bit source` : formatName, formatType);
        this.metadata = metadata;
        return result;
    }

    /** Whether the image the page already shows is what the settings ask for. */
    private _keepsNative(bootstrapImage: HTMLImageElement | null | undefined): boolean {
        const { settings } = this.settingsManager;
        return !!bootstrapImage && !this._lastRaw?.light &&
            settings.normalization?.gammaMode === true &&
            NormalizationHelper.isIdentityTransformation(settings) &&
            settings.rgbAs24BitGrayscale !== true &&
            (!settings.displayColormap || settings.displayColormap === 'none');
    }

    private _finishNative(image: HTMLImageElement, canvas: HTMLCanvasElement, hasAlpha: boolean, formatName: string, formatType: string): { canvas: HTMLCanvasElement; imageData: null; canvasAlreadyRendered: true; displayElement: HTMLElement } {
        this._postFormatInfo(canvas.width, canvas.height, hasAlpha ? 4 : 3, this._lastRaw?.bitDepth ?? 8, formatName, formatType);
        this._pendingRenderData = false;
        this._isInitialLoad = false;
        return { canvas, imageData: null, canvasAlreadyRendered: true, displayElement: image };
    }

    /** Show the stored samples of a PQ or HLG AVIF as light. False, changing nothing, when they cannot be read. */
    private async _readLight(): Promise<boolean> {
        const hdr = this._hdr;
        if (!hdr) return false;
        const { width, height } = hdr.converted;
        const deep = await this._deepAvif(hdr.src, { naturalWidth: width, naturalHeight: height }, true);
        if (!deep?.hdr) return false;
        const light = { ...await hdrLight(deep.data, 3, deep.bits, deep.hdr), nits: await nitsReader(deep.hdr, deep.bits) };
        if (hdr !== this._hdr) return false;
        this._lastRaw = { width, height, data: deep.data, channels: 3, bitDepth: deep.bits, maxValue: 2 ** deep.bits - 1, hasAlpha: false, light };
        return true;
    }

    /** "Interpret as Light" for a PQ or HLG AVIF; it also brings the stored values into the readout. */
    get viewSwitches(): ViewSwitch[] {
        const hdr = this._hdr;
        if (!hdr) return [];
        return [{ name: 'interpretHdr', label: 'Interpret as Light (HDR)', on: !!this._lastRaw?.light, set: async on => {
            if (on && !await this._readLight()) return false;
            if (hdr !== this._hdr) return false;
            shownWith.interpretHdr = on;
            if (!on) this._lastRaw = hdr.converted;
            this._cachedStats = undefined;
            const { width, height, bitDepth, hasAlpha } = this._lastRaw!;
            this._postFormatInfo(width, height, hasAlpha ? 4 : 3, bitDepth, on ? 'AVIF' : hdr.formatName, 'avif');
            return true;
        } }];
    }

    /** An AVIF's 10 or 12-bit samples, or null to read the 8-bit canvas. */
    private async _deepAvif(src: string, image: { naturalWidth: number; naturalHeight: number }, hdr = false) {
        const { loadSignal } = this;
        try {
            const { decodeDeepAvif } = await import('./deep-avif.js');
            const deep = await decodeDeepAvif(await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'avif'), hdr);
            loadSignal?.throwIfAborted();
            return deep && deep.width === image.naturalWidth && deep.height === image.naturalHeight ? deep : null;
        } catch (error) {
            if (loadSignal?.aborted) throw error;
            console.warn('[WebImageProcessor] Reading the AVIF through an 8-bit canvas:', error);
            return null;
        }
    }

    /** Straight-alpha samples of the file, or null to keep the canvas readback. */
    async _straightAlpha(src: string, formatType: string, width: number, height: number): Promise<ImageData | null> {
        try {
            if (formatType === 'ico') return null; // ImageDecoder does not read icons.
            const buffer = await DecodeWorkerClient.fetchArrayBuffer(src, this.loadSignal, formatType);
            const decoded = await decodeStraightAlpha(buffer, `image/${formatType}`);
            if (!decoded || decoded.width !== width || decoded.height !== height) return null;
            return new ImageData(decoded.data, width, height);
        } catch {
            return null;
        }
    }

    /**
     * Bits per sample an AVIF file stores, 8 when that is not found (the
     * browser hands out 8 whatever the file holds), and whether they are PQ or HLG.
     */
    async _avifCoding(src: string): Promise<{ bits: number; hdr: boolean }> {
        try {
            const head = await readResourceHead(src, AVIF_HEAD_BYTES, this.loadSignal);
            const text = latin1Decode(head);
            const at = text.indexOf('av1C');
            // colr: nclx, then primaries, transfer and matrix with 16 bits each.
            const color = text.indexOf('colrnclx');
            const transfer = color < 0 ? 0 : head[color + 10] << 8 | head[color + 11];
            // av1C: version, profile and level, then tier, high_bitdepth, twelve_bit.
            const flags = at < 0 ? 0 : head[at + 6];
            return { bits: flags & 0x40 ? (flags & 0x20 ? 12 : 10) : 8, hdr: !!(flags & 0x40) && (transfer === 16 || transfer === 18) };
        } catch {
            return { bits: 8, hdr: false };
        }
    }

    /** The Exif orientation (1-8) of a WebP file, 1 when it has none. */
    async _webpOrientation(src: string): Promise<number> {
        try {
            const bytes = new Uint8Array(await DecodeWorkerClient.fetchArrayBuffer(src, this.loadSignal, 'webp'));
            return exifOrientation(findWebpExifBlob(bytes));
        } catch {
            return 1;
        }
    }

    /**
     * Decode without the browser's own orientation handling and draw the
     * pixels the way Exif `orientation` says the image is meant to be seen.
     */
    async _loadOriented(src: string, orientation: number, canvas: HTMLCanvasElement,
        formatName: string, formatType: string): Promise<{ canvas: HTMLCanvasElement; imageData: ImageData }> {
        const buffer = await DecodeWorkerClient.fetchArrayBuffer(src, this.loadSignal, formatType);
        const bitmap = await createImageBitmap(new Blob([buffer], { type: `image/${formatType}` }), { imageOrientation: 'none' });
        const imageData = drawUpright(bitmap, orientation, canvas);
        let hasAlpha = false;
        for (let i = 3; i < imageData.data.length; i += 4) {
            if (imageData.data[i] < 255) { hasAlpha = true; break; }
        }
        this._lastRaw = {
            width: canvas.width,
            height: canvas.height,
            data: imageData.data,
            channels: 4,
            bitDepth: 8,
            maxValue: 255,
            hasAlpha,
            originalImageData: imageData,
        };
        return this._finishDecoded(canvas, hasAlpha, formatName, formatType);
    }

    async _loadBmpDirect(src: string): Promise<{ canvas: HTMLCanvasElement; imageData: ImageData | null } | null> {
        const loadSignal = this.loadSignal;
        const buffer = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'bmp');
        if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
        const decoded = decodeBmp24(buffer) ?? await this._decodeBmp(buffer, src, loadSignal);
        if (!decoded) return null;
        const { originalIsGrey: isGrey = false, hasAlpha = false, hasEncoding = false, incomplete, firstRow = 0 } =
            decoded as Partial<Awaited<ReturnType<typeof decodeBmpLocal>>>;
        if (incomplete) {
            this.metadata = { incomplete };
            this._firstRow = firstRow;
            if (this._isInitialLoad) { reportIncompleteImage(this.vscode, incomplete); }
        }
        return this._finishRaster(decoded, isGrey, hasAlpha, 'BMP', 'bmp', hasEncoding ? 'RLE' : 'None');
    }

    /**
     * One picture of an icon file, the largest when none is named; null leaves
     * the file to the browser, which shows only that one.
     */
    async _loadIcon(src: string, picture: number | undefined): Promise<{ canvas: HTMLCanvasElement; imageData: ImageData | null } | null> {
        const loadSignal = this.loadSignal;
        try {
            const buffer = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'ico');
            const icon = await decodeIconLocal(buffer, picture);
            loadSignal?.throwIfAborted();
            if (icon.names.length > 1) {
                this.metadata = {
                    selectors: [{ name: 'Picture', size: icon.names.length, value: icon.picture, labels: icon.names }],
                    selectedIndices: { Picture: icon.picture },
                };
            }
            return this._finishRaster(icon, false, icon.hasAlpha, 'ICO', 'ico');
        } catch (error) {
            if (loadSignal?.aborted) throw error;
            console.warn('[WebImageProcessor] The browser reads this icon:', error);
            return null;
        }
    }

    /** Take over an RGBA8 raster decoded here, and show or defer it. */
    _finishRaster({ width, height, data }: { width: number; height: number; data: Uint8ClampedArray }, isGrey: boolean, hasAlpha: boolean,
        formatName: string, formatType: string, compression?: string): { canvas: HTMLCanvasElement; imageData: ImageData } {
        const imageData = new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height);
        this._lastRaw = {
            width,
            height,
            data: imageData.data,
            channels: 4,
            bitDepth: 8,
            maxValue: 255,
            hasAlpha,
            isGrey,
            originalImageData: imageData,
        };
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        return this._finishDecoded(canvas, hasAlpha, formatName, formatType, compression);
    }

    /** Palettes, bit masks and run lengths in Rust, or null to leave the file to the browser. */
    async _decodeBmp(buffer: ArrayBuffer, src: string, loadSignal: AbortSignal | undefined) {
        try {
            await this.decodeWorker?.start();
            loadSignal?.throwIfAborted();
            return await DecodeWorkerClient.decodeWithFallback(this.decodeWorker, 'bmp', buffer, src, loadSignal, decodeBmpLocal);
        } catch (error) {
            // Chromium shows a file without pixels as a blank image.
            if (loadSignal?.aborted || /pixel data is missing/.test(String(error))) throw error;
            return null;
        }
    }

    /** Format info, then the deferred placeholder or the rendered image, for `_lastRaw`. */
    _finishDecoded(canvas: HTMLCanvasElement, hasAlpha: boolean, formatName: string, formatType: string, compression?: string): { canvas: HTMLCanvasElement; imageData: ImageData } {
        this._postFormatInfo(canvas.width, canvas.height, (this._lastRaw?.isGrey ? 1 : 3) + (hasAlpha ? 1 : 0), this._lastRaw?.bitDepth ?? 8, formatName, formatType, compression);
        if (this._isInitialLoad) {
            this._pendingRenderData = true;
            return { canvas, imageData: new ImageData(1, 1) };
        }
        const processedImageData = this._renderToImageData();
        if (this.vscode) {
            this.vscode.postMessage({ type: 'refresh-status' });
        }
        return { canvas, imageData: processedImageData };
    }

    _renderToImageData(_options: DeferredRenderOptions = {}): ImageData {
        if (!this._lastRaw) return new ImageData(1, 1);
        const { width, height, data, channels, maxValue, originalImageData } = this._lastRaw;
        const settings = this.settingsManager.settings;
        const isGammaMode = settings.normalization?.gammaMode || false;
        const isIdentity = NormalizationHelper.isIdentityTransformation(settings);
        const rgbAs24BitMode = !!settings.rgbAs24BitGrayscale && channels >= 3;

        const hasColormap = !!settings.displayColormap && settings.displayColormap !== 'none';
        // Gamma and brightness work on the light; ranges are in stored values.
        if (this._lastRaw.light && isGammaMode && !hasColormap && !rgbAs24BitMode) {
            const { light } = this._lastRaw;
            return ImageRenderer.render(light.data, width, height, light.channels, true, { min: 0, max: 1 }, settings, { typeMax: 1 });
        }

        // Zero-copy fast path
        if (originalImageData && isGammaMode && isIdentity && !rgbAs24BitMode) {
            return originalImageData;
        }

        let stats = this._cachedStatsRgb24 === rgbAs24BitMode ? this._cachedStats : undefined;
        if (!stats && NormalizationHelper.needsStats(settings)) {
            // Missing rows hold zeros that are not samples of the image.
            const rows = this.metadata.incomplete?.present ?? height, line = width * channels;
            stats = ImageStatsCalculator.calculateIntegerStats(data.subarray(this._firstRow * line, (this._firstRow + rows) * line), width, rows, channels, rgbAs24BitMode);
            this._cachedStatsRgb24 = rgbAs24BitMode;
            this._cachedStats = stats;
            if (this.vscode) {
                this.vscode.postMessage({ type: 'stats', value: stats });
            }
        }


        return ImageRenderer.render(
            data,
            width,
            height,
            channels,
            false, // isFloat
            stats,
            settings,
            { rgbAs24BitGrayscale: rgbAs24BitMode, typeMax: rgbAs24BitMode ? 16777215 : maxValue }
        );
    }

    renderWithSettings(options: DeferredRenderOptions = {}): ImageData | null {
        if (!this._lastRaw) return null;
        return this._renderToImageData(options);
    }

    getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
        if (!this._lastRaw) return '';
        const { width, height, data, channels, hasAlpha, isGrey, light } = this._lastRaw;
        if (width !== naturalWidth || height !== naturalHeight) return '';

        const dataIdx = (y * width + x) * channels;
        if (dataIdx < 0 || dataIdx + channels > data.length) return '';

        const r = data[dataIdx];
        const g = data[dataIdx + 1];
        const b = data[dataIdx + 2];
        const a = data[dataIdx + 3];
        const settings = this.settingsManager.settings;
        if (light) return `${r} ${g} ${b} (${light.nits([r, g, b])})`;

        if (isGrey) {
            return hasAlpha ? `${r} α:${(a / 255).toFixed(2)}` : r.toString();
        }

        if (settings.rgbAs24BitGrayscale) {
            const combined24bit = packRgb24(r, g, b, data instanceof Uint16Array);
            const scaleFactor = settings.scale24BitFactor || 1000;
            const scaledValue = (combined24bit / scaleFactor).toFixed(3);
            if (hasAlpha) {
                return `${scaledValue} α:${(a / 255).toFixed(2)}`;
            }
            return scaledValue;
        }

        if (hasAlpha) {
            return `${r.toString().padStart(3, '0')} ${g.toString().padStart(3, '0')} ${b.toString().padStart(3, '0')} α:${(a / 255).toFixed(2)}`;
        }
        return `${r.toString().padStart(3, '0')} ${g.toString().padStart(3, '0')} ${b.toString().padStart(3, '0')}`;
    }

    _postFormatInfo(width: number, height: number, channels: number, bitDepth: number, formatLabel: string, formatType: string,
        compression = formatType === 'bmp' ? 'None' : 'Lossy/Lossless') {
        if (!this.vscode) return;
        this.vscode.postMessage({
            type: 'formatInfo',
            value: {
                width,
                height,
                compression,
                predictor: 1,
                photometricInterpretation: channels >= 3 ? 2 : 1,
                planarConfig: 1,
                samplesPerPixel: channels,
                bitsPerSample: bitDepth,
                sampleFormat: 1,
                ...(bitDepth > 8 ? { typeMin: 0, typeMax: 2 ** bitDepth - 1 } : {}),
                formatLabel: `${formatLabel} (${bitDepth}-bit)`,
                formatType,
                isInitialLoad: this._isInitialLoad
            }
        });
    }

    performDeferredRender(options: DeferredRenderOptions = {}): ImageData | null {
        if (!this._pendingRenderData || !this._lastRaw) return null;
        this._pendingRenderData = null;
        this._isInitialLoad = false;
        const imageData = this._renderToImageData(options);
        if (this.vscode) {
            this.vscode.postMessage({ type: 'refresh-status' });
        }
        return imageData;
    }
}
