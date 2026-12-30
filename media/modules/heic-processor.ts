import { DecodeWorkerClient } from './decode-worker-client.js';
import { decodeHeic, HevcUnavailableError, hevcUnavailableMessage, type HeicPlan } from './heic-decoder.js';
import { PerfTrace } from './perf-trace.js';
import { requestSystemDecode, systemDecodeAvailable } from './system-decode.js';
import { WebImageProcessor } from './web-image-processor.js';

type Loaded = { canvas: HTMLCanvasElement; imageData: ImageData | null };

/**
 * HEIC photos. Everything after the decode (display settings, readout,
 * statistics) is the ordinary 8-bit browser image path.
 */
export class HeicProcessor extends WebImageProcessor {
    _lastDecodeInfo: { engine: string; durationMs: number } | null = null;

    async load(src: string): Promise<Loaded> {
        this._cachedStats = undefined;
        this._lastDecodeInfo = null;
        const signal = this.loadSignal;
        const [file, wasm] = await Promise.all([
            DecodeWorkerClient.fetchArrayBuffer(src, signal, 'heic').then(buffer => new Uint8Array(buffer)),
            import('./tiff-wasm-wrapper.js').then(module => module.getWasmModule()),
        ]);
        signal?.throwIfAborted();
        if (!wasm) throw new Error('The HEIC container reader (WebAssembly) could not be loaded.');
        let plan: HeicPlan;
        // wasm-bindgen throws the decoder's message as a plain string.
        try { plan = JSON.parse(wasm.heic_plan(file)); } catch (error) { throw new Error(String(error)); }
        PerfTrace.mark('heic-container');

        const start = performance.now();
        // A hardware video decoder can expand the grey auxiliary picture
        // from video range and clip distinct opacity values to 255. Prefer
        // the host's whole-image converter for files with transparency.
        const systemFirst = !!plan.alpha && systemDecodeAvailable();
        let engine = systemFirst ? 'system image converter' : 'browser HEVC decoder';
        let decoded: { image: ImageData; hasAlpha: boolean };
        try {
            decoded = systemFirst ? await this._systemDecode(file, signal) : await decodeHeic(file, plan, signal);
        } catch (error) {
            signal?.throwIfAborted();
            if (systemFirst) {
                engine = 'browser HEVC decoder';
                try { decoded = await decodeHeic(file, plan, signal); }
                catch (fallback) { throw fallback instanceof HevcUnavailableError ? error : fallback; }
            } else {
                if (!(error instanceof HevcUnavailableError)) throw error;
                console.warn(`[HEIC] ${error.message}; ${systemDecodeAvailable() ? 'asking the system converter' : 'no system converter here'}`);
                decoded = await this._systemDecode(file, signal);
                engine = 'system image converter';
            }
        }
        signal?.throwIfAborted();
        PerfTrace.mark('decode-heic');
        this._lastDecodeInfo = { engine, durationMs: performance.now() - start };

        const { image, hasAlpha } = decoded;
        this._lastRaw = {
            width: image.width, height: image.height, data: image.data,
            channels: 4, bitDepth: 8, maxValue: 255, hasAlpha, originalImageData: image,
        };
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const name = plan.bitDepth > 8 ? `HEIC, ${plan.bitDepth}-bit source` : 'HEIC';
        return this._finishDecoded(canvas, hasAlpha, name, 'heic');
    }

    async _systemDecode(file: Uint8Array, signal?: AbortSignal): Promise<{ image: ImageData; hasAlpha: boolean }> {
        const png = systemDecodeAvailable()
            ? await requestSystemDecode(file, signal).catch(error => {
                signal?.throwIfAborted();
                throw new Error(hevcUnavailableMessage(navigator.userAgent, error instanceof Error ? error.message : String(error)));
            })
            : null;
        if (!png) throw new Error(hevcUnavailableMessage(navigator.userAgent));
        const bitmap = await createImageBitmap(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
        const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Could not get canvas context');
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close();
        const image = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
        let hasAlpha = false;
        for (let i = 3; i < image.data.length && !hasAlpha; i += 4) hasAlpha = image.data[i] < 255;
        return { image, hasAlpha };
    }
}
