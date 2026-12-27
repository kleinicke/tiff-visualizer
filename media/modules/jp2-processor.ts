/**
 * Standalone JPEG 2000. A picture too large to hold whole opens reduced, from
 * only its lower wavelet levels, and loads detail on zoom: the decoder reads a
 * region from only the code blocks it depends on
 * (`window.rs` in `crates/hayro-jpeg2000`), sample for sample as in the whole
 * decode. The decode worker keeps the file for that.
 */
import { ArraySceneProcessor, type SceneRect } from './array-scene-processor.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import { decodeJpeg2000BlocksParallel } from './strip-parallel-decode.js';
import { jpeg2000View } from './wasm-decoders.js';
import { sampleText } from './number-text.js';
import { PerfTrace } from './perf-trace.js';
import type { ScientificDecodedImage } from './types.js';

/** Pictures above this many pixels open as a scene. */
const SCENE_MIN_PIXELS = 50_000_000;
/** The overview: the finest level within this many pixels. */
const OVERVIEW_MAX_PIXELS = 8_000_000;
const MAX_CANVAS_SIDE = 32_767;

/** Tests lower it to open the committed (small) samples as a scene. */
const sceneMinPixels = (): number => (globalThis as any).__tiffVisualizerJp2SceneMinPixels ?? SCENE_MIN_PIXELS;

interface Jp2Scene { src: string; width: number; height: number; factors: number[] }

/**
 * The settings key of a decoded file. Eight-bit colour is a photograph, shown
 * as stored like a PNG; gray, deeper and signed samples are usually
 * measurements and open on their own range. So does a file with a component
 * selector (more than four components), whose first three are not known to be
 * colours, and which must not change its mapping from one component to the next.
 */
export function jp2FormatType(domain: ScientificDecodedImage['numericDomain'], channels: number, metadata: Record<string, any>): 'jp2' | 'jp2-color' {
	const color = channels >= 3 && domain.sampleFormat === 1 && domain.typeMax <= 255 && !metadata.selectors;
	return color ? 'jp2-color' : 'jp2';
}

export class Jp2Processor extends ArraySceneProcessor {
	/** The file being opened, and the one shown as a scene with its selected components. */
	private _opening = '';
	private _scene = { src: '', options: {} as Record<string, any> };

	protected async decodeInParts(buffer: ArrayBuffer, options: Record<string, any>, signal?: AbortSignal): Promise<ScientificDecodedImage | null> {
		const pixels = codestreamPixels(new Uint8Array(buffer));
		if (!(pixels > sceneMinPixels())) { return null; }
		await this.decodeWorker?.whenBooting?.();
		if (!this.decodeWorker?.canDecode('jp2')) { return null; }
		const src = this._opening;
		try {
			const { layout } = await this._ask(src, buffer.slice(0), { layout: true }, signal);
			const [width, height, reductions] = layout as number[];
			let reduction = 0;
			while (reduction < reductions && !fitsOverview(width, height, 2 ** reduction)) { reduction++; }
			if (reduction === 0 || !fitsOverview(width, height, 2 ** reduction, pixels)) { return null; }
			const factor = 2 ** reduction;
			const started = performance.now();
			const parallel = await decodeJpeg2000BlocksParallel(buffer, { view: jpeg2000View(options), reduction, signal });
			signal?.throwIfAborted();
			const overview = parallel?.decoded ?? await this._ask(src, new ArrayBuffer(0),
				{ reduction, region: [0, 0, Math.ceil(width / factor), Math.ceil(height / factor)] }, signal, options);
			PerfTrace.detail('decode-jp2-overview', performance.now() - started);
			const factors = Array.from({ length: reduction + 1 }, (_, index) => 2 ** index);
			return { ...overview, scene: { src, width, height, factors } satisfies Jp2Scene };
		} catch (error) {
			if (signal?.aborted) { throw error; }
			console.warn('[JPEG 2000] reduced opening failed, decoding the whole picture:', error);
			return null;
		}
	}

	async _decodePlane(src: string, decodeOptions: Record<string, any>) {
		this._opening = src;
		return super._decodePlane(src, decodeOptions);
	}

	protected async finishLoad(decoded: ScientificDecodedImage & { scene?: Jp2Scene }, decodeOptions: Record<string, any>) {
		this.clearScene();
		const { scene, ...plane } = decoded;
		if (!scene) { return super.finishLoad(plane, decodeOptions); }
		const { src, width, height, factors } = scene;
		const overview = factors[factors.length - 1];
		this._scene = { src, options: { indices: decodeOptions.indices } };
		this.setSceneLevels(width, height, plane.channels, factors, overview);
		plane.metadata = { ...plane.metadata, width, height, displayedLevelReduction: overview };
		const result = this._adoptDecoded(plane, { width, height });
		this.keepOverviewRange();
		return result;
	}

	protected readSceneRegion(factor: number, rect: SceneRect, signal?: AbortSignal): Promise<ScientificDecodedImage> {
		return this._ask(this._scene.src, new ArrayBuffer(0),
			{ reduction: Math.log2(factor), region: [rect.x, rect.y, rect.width, rect.height] }, signal, this._scene.options);
	}

	/** Ask the worker that keeps the file; without `bytes` it is sent again if the worker let it go. */
	private _ask(src: string, bytes: ArrayBuffer, jp2Scene: Record<string, unknown>, signal?: AbortSignal, options: Record<string, any> = {}): Promise<any> {
		return DecodeWorkerClient.decodeWithFallback(this.decodeWorker, 'jp2', bytes, src, signal, () => {
			throw new Error('the decode worker is not available');
		}, { indices: options.indices, codec: true, sourceCacheKey: src, jp2Scene });
	}

	protected formatSamples(samples: number[]): string {
		return samples.map(sampleText).join(' ');
	}
}

function fitsOverview(width: number, height: number, factor: number, maxPixels = Math.min(OVERVIEW_MAX_PIXELS, sceneMinPixels())): boolean {
	const [w, h] = [Math.ceil(width / factor), Math.ceil(height / factor)];
	return w * h <= maxPixels && w <= MAX_CANVAS_SIDE && h <= MAX_CANVAS_SIDE;
}

/**
 * Pixels of the first codestream by its SIZ marker, 0 when it is not near the
 * start. Only decides whether to ask the decoder for the layout.
 */
function codestreamPixels(bytes: Uint8Array): number {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const end = Math.min(bytes.length, 1 << 20) - 24;
	for (let at = 0; at < end; at++) {
		if (bytes[at] === 0xff && view.getUint32(at) === 0xff4fff51) {
			return (view.getUint32(at + 8) - view.getUint32(at + 16)) * (view.getUint32(at + 12) - view.getUint32(at + 20));
		}
	}
	return 0;
}
