/**
 * Zeiss CZI through ranged reads (`czi-source.ts`). A plane of an ordinary
 * file decodes from only its own subblocks; a mosaic too large to hold whole
 * opens at a stored pyramid level that fits the window and serves finer
 * levels region by region through the same `PyramidScene` large TIFFs use.
 * Without range support or a decode worker it reads the file whole, as before.
 */
import { ArraySceneProcessor, type SceneRect, type SceneRegion } from './array-scene-processor.js';
import { CziSource, type CziLayout } from './czi-source.js';
import { photoCanvas, type SlidePhoto } from './czi-photos.js';
import { DecoderVerdict } from './ranged-source.js';
import { PerfTrace } from './perf-trace.js';

/**
 * Planes with more samples than this open as a pyramid scene: 200 MB decoded,
 * 50 megapixels of grey or 16.7 of colour.
 */
const SCENE_MIN_SAMPLES = 50_000_000;
/** Up to this many pixels, pointing at one reads its stored value even where only the overview is loaded. */
const EXACT_READOUT_MAX_PIXELS = 50_000_000;
/** The overview: the finest level whose plane stays within this many pixels. */
const OVERVIEW_MAX_PIXELS = 8_000_000;

const PHOTO_NAMES: Record<string, string> = { label: 'Label', slidepreview: 'Whole slide', prescan: 'Prescan' };

/** Reads a pixel of a level from the subblocks at hand; null when its subblock is not. */
type CachedLevel = (x: number, y: number) => number[] | null;

export class CziProcessor extends ArraySceneProcessor {
	private _source: CziSource | null = null;
	private _sourceTried = '';
	private _damageReported = '';
	private _indices: Record<string, number> = {};
	private _layout: CziLayout | null = null;
	/** The levels painted so far, by index, for the readout. */
	private _cachedLevels = new Map<number, CachedLevel>();

	/** The scene asks for its missing blocks one by one, so each paints when it is ready. */
	readonly streamsBlocks = true;

	/** See EXACT_READOUT_MAX_PIXELS. */
	get readsExactOnHover(): boolean {
		const layout = this._layout;
		return !!layout && layout.width * layout.height <= EXACT_READOUT_MAX_PIXELS;
	}

	protected clearScene(): void {
		super.clearScene();
		this._cachedLevels.clear();
	}

	async load(src: string, decodeOptions: Record<string, any> = {}) {
		const signal = this.loadSignal;
		if (this._sourceTried !== src) {
			this._sourceTried = src;
			this._source = await CziSource.open(src, this.decodeWorker, signal);
		}
		const source = this._source;
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		if (!source) {
			this.clearScene();
			return super.load(src, decodeOptions);
		}
		try {
			return await this._loadCziRanged(source, src, decodeOptions);
		} catch (error) {
			if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) { throw error; }
			// The decoder has seen this plane's bytes; the whole file holds no
			// others. Only a damaged directory is searched for tiles there.
			if (error instanceof DecoderVerdict && !error.message.includes('directory is damaged')) { throw error; }
			console.warn('[CZI] ranged read failed, reading the file whole:', error);
			this._source = null;
			// A failed transfer may work for the next plane.
			if (!(error instanceof DecoderVerdict)) { this._sourceTried = ''; }
			this.clearScene();
			return super.load(src, decodeOptions);
		}
	}

	/** The slide's label and overview photos, as pictures; empty for most files. */
	async slidePhotos(): Promise<SlidePhoto[]> {
		// An image restored from the cache was not opened through a source.
		const source = this._source?.src === this._loadedSrc ? this._source : await CziSource.open(this._loadedSrc, this.decodeWorker);
		if (!source) { return []; }
		return (await source.slidePhotos()).map(attachment => ({
			name: PHOTO_NAMES[attachment.name.toLowerCase()] || attachment.name,
			read: async () => photoCanvas(await source.readPhoto(attachment)),
		}));
	}

	channelAxis() {
		return this.isScene ? null : super.channelAxis();
	}

	async _decodePlane(src: string, decodeOptions: Record<string, any>) {
		const source = this._sourceTried === src ? this._source : null;
		if (!source) { return super._decodePlane(src, decodeOptions); }
		const indices = decodeOptions.indices || {};
		const decoded = await source.region({ indices, factor: 1 }, this.loadSignal);
		decoded.metadata = { ...JSON.parse((await source.layout(indices)).metadataJson || '{}'), ...decoded.metadata };
		return decoded;
	}

	private async _loadCziRanged(source: CziSource, src: string, decodeOptions: Record<string, any>) {
		const signal = this.loadSignal;
		const indices: Record<string, number> = { ...(decodeOptions.indices || {}) };
		const started = performance.now();
		const layout = await source.layout(indices);
		const metadata = JSON.parse(layout.metadataJson || '{}');
		const factors = layout.factors?.length ? layout.factors : [1];
		const samples = layout.width * layout.height * layout.channels;
		const sceneFactors = samples > SCENE_MIN_SAMPLES ? sceneLevels(layout.width, layout.height, factors) : [1];
		const overview = sceneFactors.find(factor => (layout.width / factor) * (layout.height / factor) <= OVERVIEW_MAX_PIXELS)
			?? sceneFactors[sceneFactors.length - 1];
		let decoded = sceneFactors.length > 1
			? await this._decodeOverview(source, layout, indices, overview, signal)
			: await source.region({ indices, factor: 1 }, signal);
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		PerfTrace.detail('czi-ranged-read+decode', performance.now() - started);
		PerfTrace.note('czi-ranged-bytes', `${(source.bytesRead / 1048576).toFixed(1)}MB of ${(source.size / 1048576).toFixed(0)}MB`);
		if (decodeOptions.projection && sceneFactors.length === 1) {
			decoded.metadata = { ...metadata, ...(decoded.metadata || {}) };
			decoded = await this._project(src, decoded, decodeOptions.projection);
		}

		this.clearScene();
		this._indices = indices;
		this._layout = layout;
		this._loadedSrc = src;
		this._workerCachedSource = '';
		if (sceneFactors.length > 1) {
			this.setSceneLevels(layout.width, layout.height, layout.channels, sceneFactors, overview);
			metadata.pyramidLevels = sceneFactors.length;
			metadata.displayedLevelReduction = overview;
		}
		decoded.metadata = { ...metadata, ...(decoded.metadata || {}) };
		const result = this._adoptDecoded(decoded, { width: layout.width, height: layout.height });
		if (this.isScene) { this.keepOverviewRange(); }
		return result;
	}

	/** The overview, drawn subblock by subblock, in the shape of a decoded plane. */
	private async _decodeOverview(source: CziSource, layout: CziLayout, indices: Record<string, number>, factor: number, signal?: AbortSignal): Promise<any> {
		const overview = await source.overview(indices, factor, signal);
		return {
			width: overview.width, height: overview.height, channels: overview.channels, data: overview.data,
			metadata: overview.notice ? { notice: overview.notice } : {},
			numericDomain: {
				bitsPerSample: layout.bitsPerSample, sampleFormat: layout.sampleFormat,
				typeMin: layout.typeMin, typeMax: layout.typeMax, sourceNumericType: layout.sourceNumericType,
			},
			stats: overview.stats,
		};
	}

	protected formatSamples(samples: number[]): string {
		const integer = this.numericDomain.sampleFormat !== 3;
		return samples.map(value => Number.isNaN(value) ? 'NaN' : integer ? String(value) : value.toPrecision(4)).join(' ');
	}

	/** The source keeps the subblocks it decoded; no second copy is made here. */
	protected keepRegion(): void { }

	protected loadedSamples(level: number, x: number, y: number): number[] | null {
		return this._cachedLevels.get(level)?.(x, y) ?? null;
	}

	protected async readSceneRegion(factor: number, rect: SceneRect, signal: AbortSignal | undefined, level: number): Promise<SceneRegion | null> {
		const source = this._source;
		if (!source) { return null; }
		const generation = this.sceneGeneration;
		const decoded = await source.sceneRegion(this._indices, factor, rect, signal);
		const cached = await source.cachedLevel(this._indices, factor);
		if (generation !== this.sceneGeneration || signal?.aborted) { return null; }
		this._cachedLevels.set(level, cached);
		return decoded;
	}

	protected regionFailed(error: unknown): void {
		// Blurred detail must not pass for all there is. Once per file.
		if (error instanceof DecoderVerdict && this._damageReported !== this._sourceTried) {
			this._damageReported = this._sourceTried;
			this.vscode.postMessage({ type: 'showMessage', level: 'warning', message: `Part of this CZI cannot be read at full detail: ${error.message}` });
		}
	}
}

/**
 * Scene levels for a plane: the stored pyramid factors, extended by halvings
 * read from the finest available level when the file stores none small enough
 * for an overview (a large mosaic without a pyramid still opens).
 */
function sceneLevels(width: number, height: number, stored: number[]): number[] {
	const factors = [...new Set([1, ...stored])].sort((a, b) => a - b);
	let coarsest = factors[factors.length - 1];
	while ((width / coarsest) * (height / coarsest) > OVERVIEW_MAX_PIXELS) {
		coarsest *= 2;
		factors.push(coarsest);
	}
	return factors;
}
