import { imageRaster, type ActiveImage } from './active-image.js';
"use strict";
import { decodeTgaLocal } from './main-thread-decode.js';
import { NormalizationHelper, ImageRenderer, ImageStatsCalculator } from './normalization-helper.js';
import { resolveNanColor } from './nan-color.js';
import { DecodeWorkerClient, type DecodeWorkerLike } from './decode-worker-client.js';
import { extraMetadataFields, reportIncompleteImage, type IncompleteImage } from './incomplete-image.js';
import type { SettingsManager, ImageSettings } from './settings-manager.js';
import type { Stats } from './types.js';

type VsCodeApi = { postMessage: (msg: any) => any };

/**
 * Targa (TGA) Processor for TIFF Visualizer.
 * Common layouts expand on the fast raw worker (tga-fast.ts);
 * everything else decodes in Rust. Both return 4-channel RGBA whatever the
 * source depth, so the original depth and whether the source has an alpha
 * channel are kept to display correct pixel values and alpha visibility.
 */
export class TgaProcessor {
  resetForNewFile(): void {
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this._lastRaw = null;
  }

  get activeImage(): ActiveImage {
      const raw = this._lastRaw;
      return { stats: this._cachedStats, raster: imageRaster(raw, { isFloat: false, typeMax: 255 }),
          // The RGBA expansion hides how many channels the file stores; report
          // those so a grey or RGB Targa inspects as 1 or 3 samples, not 4.
          storedChannels: raw ? (raw.originalIsGrey ? 1 : 3) + (raw.hasAlpha ? 1 : 0) : undefined,
          readPixel: (x, y, width, height) => this.getColorAtPixel(x, y, width, height), pixelDisplay: 'byte' };
  }

    decodeWorker: DecodeWorkerLike | null = null;
    settingsManager: SettingsManager;
    vscode: VsCodeApi;
    _lastRaw: {
        width: number;
        height: number;
        data: Uint8ClampedArray;
        channels: number;
        bitDepth: number;
        maxValue: number;
        originalBitDepth: number;
        originalIsGrey: boolean;
        hasAlpha: boolean;
        originalImageData: ImageData;
        incomplete?: IncompleteImage;
        firstRow?: number;
    } | null;
    _pendingRenderData: boolean | null;
    _isInitialLoad: boolean;
    _cachedStats: Stats | undefined;
    private _cachedStatsRgb24 = false;
    loadSignal: AbortSignal | undefined;

    constructor(settingsManager: SettingsManager, vscode: VsCodeApi) {
        this.settingsManager = settingsManager;
        this.vscode = vscode;
        this._lastRaw = null;
        this._pendingRenderData = null;
        this._isInitialLoad = true;
        this._cachedStats = undefined;
        this.loadSignal = undefined; // Set before each load; aborts the fetch when a newer image switch supersedes it
    }

    async load(src: string) {
        const loadSignal = this.loadSignal;
        try {
            this._cachedStats = undefined;

            const speculative = await DecodeWorkerClient.takeSpeculativeDecode(src, loadSignal, 'tga');
            let decoded: Awaited<ReturnType<typeof decodeTgaLocal>>;
            if (speculative?.ok) {
                decoded = speculative.result;
            } else {
                const buffer = speculative?.buffer instanceof ArrayBuffer ? speculative.buffer
                    : await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'tga');
                if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
                decoded = await DecodeWorkerClient.decodeWithFallback(
                    this.decodeWorker, 'tga', buffer, src, loadSignal, decodeTgaLocal);
            }
            if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
            const { width, height, originalBitDepth, originalIsGrey, hasEncoding } = decoded;
            const imageData = new ImageData(decoded.data, width, height);

            // Whether the source carries alpha comes from the file: 32-bit
            // colour, 16-bit grey, or a declared 16-bit or colour-map alpha,
            // unless the channel is unused.
            const hasAlpha = decoded.hasAlpha;

            this._lastRaw = {
                width,
                height,
                data: imageData.data,
                channels: 4, // always decoded to RGBA
                bitDepth: 8,
                maxValue: 255,
                originalBitDepth,
                originalIsGrey,
                hasAlpha,
                originalImageData: imageData,
                incomplete: decoded.incomplete,
                firstRow: decoded.firstRow
            };
            if (this._isInitialLoad) { reportIncompleteImage(this.vscode, decoded.incomplete); }

            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;

            // Logical channel count for format info (alpha only if actually present)
            const logicalChannels = (originalIsGrey ? 1 : 3) + (hasAlpha ? 1 : 0);

            if (this._isInitialLoad) {
                this._postFormatInfo(width, height, logicalChannels, originalBitDepth, hasEncoding);
                this._pendingRenderData = true;
				// The deferred settings response paints the real ImageData. A full-size
				// blank placeholder allocated another 100MB at 5120² and the handler
				// uploaded it before immediately replacing it.
				return { canvas, imageData: new ImageData(1, 1) };
            }

            this._postFormatInfo(width, height, logicalChannels, originalBitDepth, hasEncoding);
            const processedImageData = this._renderToImageData();
            if (this.vscode) {
                this.vscode.postMessage({ type: 'refresh-status' });
            }
            return { canvas, imageData: processedImageData };
        } catch (error) {
            if (error instanceof DOMException && error.name === 'AbortError') throw error;
            const msg = error instanceof Error ? error.message : String(error);
            throw new Error(`Failed to process TGA image: ${msg}`);
        }
    }

    metadataFields(): Record<string, string> { return extraMetadataFields({ incomplete: this._lastRaw?.incomplete }); }

    _renderToImageData(): ImageData {
        if (!this._lastRaw) return new ImageData(1, 1);

        const { width, height, data, channels, originalImageData, incomplete, firstRow = 0 } = this._lastRaw;
        const settings = this.settingsManager.settings;
        const isIdentity = NormalizationHelper.isIdentityTransformation(settings);
        const isGammaMode = settings.normalization?.gammaMode || false;
        const rgbAs24BitMode = !!settings.rgbAs24BitGrayscale && channels >= 3;

        // Zero-copy fast path
        if (originalImageData && isGammaMode && isIdentity && !rgbAs24BitMode) {
            return originalImageData;
        }

        let stats = this._cachedStatsRgb24 === rgbAs24BitMode ? this._cachedStats : undefined;
        if (!stats && NormalizationHelper.needsStats(settings)) {
            // Missing rows hold zeros that are not samples of the image.
            const rows = incomplete?.present ?? height, line = width * channels;
            stats = ImageStatsCalculator.calculateIntegerStats(data.subarray(firstRow * line, (firstRow + rows) * line), width, rows, channels, rgbAs24BitMode);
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
            { rgbAs24BitGrayscale: rgbAs24BitMode }
        );
    }

    renderWithSettings(): ImageData | null {
        if (!this._lastRaw) return null;
        return this._renderToImageData();
    }

    getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
        if (!this._lastRaw) return '';
        const { width, height, data, originalBitDepth, originalIsGrey, hasAlpha } = this._lastRaw;
        if (width !== naturalWidth || height !== naturalHeight || !Number.isInteger(x) || !Number.isInteger(y) ||
            x < 0 || y < 0 || x >= width || y >= height) return '';

        const pixelIdx = y * width + x;
        const dataIdx = pixelIdx * 4; // RGBA
        const settings = this.settingsManager.settings;

        if (dataIdx < 0 || dataIdx + 3 >= data.length) return '';

        const r = data[dataIdx];
        const g = data[dataIdx + 1];
        const b = data[dataIdx + 2];
        const a = data[dataIdx + 3];

        if (originalIsGrey) {
            // r == g == b == grey value
            if (hasAlpha) {
                return `${r} α:${(a / 255).toFixed(2)}`;
            }
            return r.toString();
        }

        if (settings.rgbAs24BitGrayscale) {
            const combined24bit = (r << 16) | (g << 8) | b;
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

    _getNanColor(settings: ImageSettings): { r: number; g: number; b: number } {
        // TGA is always integer — NaN cannot occur. Kept for interface consistency.
        return resolveNanColor(settings);
    }

    _postFormatInfo(width: number, height: number, channels: number, bitDepth: number, hasEncoding: boolean) {
        if (!this.vscode) return;
        this.vscode.postMessage({
            type: 'formatInfo',
            value: {
                width,
                height,
                compression: hasEncoding ? 'RLE' : 'None',
                predictor: 1,
                photometricInterpretation: channels >= 3 ? 2 : 1,
                planarConfig: 1,
                samplesPerPixel: channels,
                bitsPerSample: bitDepth,
                sampleFormat: 1,
                formatLabel: `TGA (${bitDepth}-bit)`,
                formatType: 'tga',
                isInitialLoad: this._isInitialLoad
            }
        });
    }

    performDeferredRender(): ImageData | null {
        if (!this._pendingRenderData || !this._lastRaw) return null;
        this._pendingRenderData = null;
        this._isInitialLoad = false;
        const imageData = this._renderToImageData();
        if (this.vscode) {
            this.vscode.postMessage({ type: 'refresh-status' });
        }
        return imageData;
    }
}
