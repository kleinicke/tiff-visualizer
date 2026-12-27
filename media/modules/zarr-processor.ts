/**
 * Zarr and OME-Zarr folders (`zarr-source.ts`). A plane of an ordinary array
 * is read whole; a larger one opens at a stored resolution that fits the
 * window and serves finer ones region by region, like a large CZI.
 */
import { ArraySceneProcessor, type SceneRect, type SceneRegion } from './array-scene-processor.js';
import { DecoderVerdict } from './ranged-source.js';
import { PerfTrace } from './perf-trace.js';
import { openZarrFiles } from './zarr-files.js';
import { ZarrSource, type ZarrLevel } from './zarr-source.js';

/** Planes with more samples than this open as a pyramid scene, as for CZI. */
const SCENE_MIN_SAMPLES = 50_000_000;
/** The overview: the finest level whose plane stays within this many pixels. */
const OVERVIEW_MAX_PIXELS = 8_000_000;

export class ZarrProcessor extends ArraySceneProcessor {
	private _source: ZarrSource | null = null;
	private _sourceTried = '';
	private _indices: Record<string, number> = {};
	private _damageReported = '';

	/** Called by the viewer when the user opens the same folder again. */
	resetForNewFile(): void {
		super.resetForNewFile();
		this._sourceTried = '';
	}

	private _open(src: string): ZarrSource {
		if (!this._source || this._sourceTried !== src) {
			if (!this.decodeWorker) { throw new Error('The decoder for Zarr could not start'); }
			this._sourceTried = src;
			this._source = new ZarrSource(openZarrFiles(src, this.settingsManager.settings.resourceUri || src, this.vscode), this.decodeWorker);
		}
		return this._source;
	}

	channelAxis() { return this.isScene ? null : super.channelAxis(); }

	_decodePlane(src: string, decodeOptions: Record<string, any>) {
		return this._open(src).region(decodeOptions.indices || {}, 1, undefined, this.loadSignal);
	}

	async load(src: string, decodeOptions: Record<string, any> = {}) {
		const signal = this.loadSignal;
		const indices: Record<string, number> = { ...(decodeOptions.indices || {}) };
		const source = this._open(src);
		const started = performance.now();
		const layout = await source.layout(indices, signal);
		const [full] = layout.levels;
		const scene = full.width * full.height * layout.channels > SCENE_MIN_SAMPLES ? sceneLevels(layout.levels) : [1];
		const pixels = (factor: number) => (full.width / factor) * (full.height / factor);
		const overview = scene.find(factor => pixels(factor) <= OVERVIEW_MAX_PIXELS) ?? scene[scene.length - 1];
		let decoded = await source.region(indices, overview, undefined, signal);
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		PerfTrace.detail('zarr-read+decode', performance.now() - started);
		PerfTrace.note('zarr-files', `${source.filesRead} files, ${(source.bytesRead / 1048576).toFixed(1)}MB`);
		if (scene.length === 1) { decoded = await this._project(src, decoded, decodeOptions.projection); }
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }

		this.clearScene();
		this._indices = indices;
		this._loadedSrc = src;
		if (scene.length > 1) {
			this.setSceneLevels(full.width, full.height, layout.channels, scene, overview);
			decoded.metadata = { ...decoded.metadata, pyramidLevels: scene.length, displayedLevelReduction: overview };
		}
		const result = this._adoptDecoded(decoded, scene.length > 1 ? { width: full.width, height: full.height } : undefined);
		if (this.isScene) { this.keepOverviewRange(); }
		return result;
	}

	protected formatSamples(samples: number[]): string {
		const integer = this.numericDomain.sampleFormat !== 3;
		return samples.map(value => Number.isNaN(value) ? 'NaN' : integer ? String(value) : value.toPrecision(4)).join(' ');
	}

	protected async readSceneRegion(factor: number, rect: SceneRect, signal: AbortSignal | undefined): Promise<SceneRegion | null> {
		return this._source ? this._source.region(this._indices, factor, rect, signal) : null;
	}

	protected regionFailed(error: unknown): void {
		// Blurred detail must not pass for all there is. Once per folder.
		if (error instanceof DecoderVerdict && this._damageReported !== this._sourceTried) {
			this._damageReported = this._sourceTried;
			this.vscode.postMessage({ type: 'showMessage', level: 'warning', message: `Part of this Zarr image cannot be read at full detail: ${error.message}` });
		}
	}
}

/** The stored reductions, and further halvings if none is small enough for an overview. */
function sceneLevels(levels: ZarrLevel[]): number[] {
	const factors = levels.map(level => level.factor);
	const [full] = levels;
	let coarsest = factors[factors.length - 1];
	while ((full.width / coarsest) * (full.height / coarsest) > OVERVIEW_MAX_PIXELS) {
		coarsest *= 2;
		factors.push(coarsest);
	}
	return factors;
}
