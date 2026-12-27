/**
 * Zeiss CZI through ranged reads (`czi-source.ts`). A plane of an ordinary
 * file decodes from only its own subblocks; a mosaic too large to hold whole
 * opens at a stored pyramid level that fits the window and serves finer
 * levels region by region through the same `PyramidScene` large TIFFs use.
 * Without range support or a decode worker it reads the file whole, as before.
 *
 * The scene contract (shared with TiffProcessor): `pageDirectory` lists the
 * levels (index 0 the full plane, overviews by reduction), `pageIndex` is the
 * level shown as the base canvas, `renderRegion` renders a rectangle of a
 * level with the image-wide statistics, and the readout methods answer from
 * decoded samples only.
 */
import { ScientificArrayProcessor } from './scientific-array-processor.js';
import { CziSource, type CziLayout } from './czi-source.js';
import { DecoderVerdict } from './ranged-source.js';
import { ImageRenderer, NormalizationHelper } from './normalization-helper.js';
import type { DecodedSnapshot } from './active-image.js';
import type { TiffPageEntry } from './tiff-pages.js';
import { PerfTrace } from './perf-trace.js';

/** Planes above this many pixels open as a pyramid scene. */
const SCENE_MIN_PIXELS = 50_000_000;
/** The overview: the finest level whose plane stays within this many pixels. */
const OVERVIEW_MAX_PIXELS = 8_000_000;
const READOUT_BLOCK = 256;

type Rect = { x: number, y: number, width: number, height: number };
/** Reads a pixel of a level from the subblocks at hand; null when its subblock is not. */
type CachedLevel = (x: number, y: number) => number[] | null;

export class CziProcessor extends ScientificArrayProcessor {
	private _source: CziSource | null = null;
	private _sourceTried = '';
	private _damageReported = '';
	private _indices: Record<string, number> = {};
	private _layout: CziLayout | null = null;
	/** The levels painted so far, by index, for the readout. */
	private _cachedLevels = new Map<number, CachedLevel>();
	private _sceneGeneration = 0;

	/** Levels of the plane shown as a scene; empty when the plane is decoded whole. */
	pageDirectory: TiffPageEntry[] = [];
	pageIndex = 0;
	readonly isRangedSource = false;
	readonly isProgressiveRemoteBase = false;
	readonly hasGeneratedPreview = false;
	/** The scene asks for its missing blocks one by one, so each paints when it is ready. */
	readonly streamsBlocks = true;
	_lastStatistics: { min: number, max: number } | null = null;

	get isScene(): boolean { return this.pageDirectory.length > 1; }

	/** A scene holds one stored level and its loaded regions, not the whole plane. */
	captureDecoded(): DecodedSnapshot | null {
		return this.isScene ? null : super.captureDecoded();
	}

	resetForNewFile(): void {
		super.resetForNewFile();
		this._clearScene();
	}

	private _clearScene(): void {
		this.pageDirectory = [];
		this.pageIndex = 0;
		this._lastStatistics = null;
		this._cachedLevels.clear();
		this._sceneGeneration++;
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
			this._clearScene();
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
			this._clearScene();
			return super.load(src, decodeOptions);
		}
	}

	channelAxis() {
		return this.isScene ? null : super.channelAxis();
	}

	async _decodePlane(src: string, decodeOptions: Record<string, any>) {
		const source = this._sourceTried === src ? this._source : null;
		return source
			? await source.region({ indices: decodeOptions.indices || {}, factor: 1 }, this.loadSignal)
			: super._decodePlane(src, decodeOptions);
	}

	private async _loadCziRanged(source: CziSource, src: string, decodeOptions: Record<string, any>) {
		const signal = this.loadSignal;
		const indices: Record<string, number> = { ...(decodeOptions.indices || {}) };
		const started = performance.now();
		const layout = await source.layout(indices);
		const metadata = JSON.parse(layout.metadataJson || '{}');
		const factors = layout.factors?.length ? layout.factors : [1];
		const full = layout.width * layout.height;
		const sceneFactors = full > SCENE_MIN_PIXELS ? sceneLevels(layout.width, layout.height, factors) : [1];
		const overview = sceneFactors.find(factor => (layout.width / factor) * (layout.height / factor) <= OVERVIEW_MAX_PIXELS)
			?? sceneFactors[sceneFactors.length - 1];
		const decoded = sceneFactors.length > 1
			? await this._decodeOverview(source, layout, indices, overview, signal)
			: await source.region({ indices, factor: 1 }, signal);
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		PerfTrace.detail('czi-ranged-read+decode', performance.now() - started);
		PerfTrace.note('czi-ranged-bytes', `${(source.bytesRead / 1048576).toFixed(1)}MB of ${(source.size / 1048576).toFixed(0)}MB`);

		this._clearScene();
		this._indices = indices;
		this._layout = layout;
		this._loadedSrc = src;
		this._workerCachedSource = '';
		if (sceneFactors.length > 1) {
			this.pageDirectory = sceneFactors.map((factor, index) => ({
				index,
				width: Math.ceil(layout.width / factor),
				height: Math.ceil(layout.height / factor),
				samplesPerPixel: layout.channels,
				subfileType: index === 0 ? 0 : 1,
				kind: index === 0 ? 'image' : 'overview',
				parent: index === 0 ? null : 0,
				reduction: factor,
				subIfdCount: 0,
				blockWidth: 512,
				blockHeight: 512,
			}));
			this.pageIndex = sceneFactors.indexOf(overview);
			metadata.pyramidLevels = sceneFactors.length;
			metadata.displayedLevelReduction = overview;
		}
		decoded.metadata = { ...metadata, ...(decoded.metadata || {}) };
		const result = this._adoptDecoded(decoded, { width: layout.width, height: layout.height });
		if (this.isScene) {
			this._lastStatistics = this._decodedStats ? { ...this._decodedStats } : null;
		}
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

	private _formatSamples(samples: number[]): string {
		const integer = this.numericDomain.sampleFormat !== 3;
		return samples.map(value => Number.isNaN(value) ? 'NaN' : integer ? String(value) : value.toPrecision(4)).join(' ');
	}

	private _readCached(level: number, x: number, y: number): string | null {
		const raw = this._lastRaw;
		if (level === this.pageIndex && raw) {
			if (x < 0 || y < 0 || x >= raw.width || y >= raw.height) { return null; }
			const at = (y * raw.width + x) * raw.channels;
			return this._formatSamples(Array.from(raw.data.subarray(at, at + raw.channels) as ArrayLike<number>));
		}
		const samples = this._cachedLevels.get(level)?.(x, y);
		return samples ? this._formatSamples(samples) : null;
	}

	/** Best already-decoded value at a full-resolution coordinate, finest level first. Never reads. */
	readCachedScenePixel(x: number, y: number): { value: string, exact: boolean } | null {
		for (const level of this.pageDirectory) {
			const reduction = Math.max(1, level.reduction);
			const value = this._readCached(level.index, Math.floor(x / reduction), Math.floor(y / reduction));
			if (value !== null) { return { value, exact: reduction === 1 }; }
		}
		return null;
	}

	/** Exact full-resolution value; decodes and keeps the subblocks around it. */
	async readFullResolutionPixel(x: number, y: number): Promise<string | null> {
		const storedX = Math.floor(x);
		const storedY = Math.floor(y);
		const cached = this._readCached(0, storedX, storedY);
		if (cached !== null) { return cached; }
		const full = this.pageDirectory[0];
		if (!full || storedX < 0 || storedY < 0 || storedX >= full.width || storedY >= full.height) { return null; }
		const rect = {
			x: Math.floor(storedX / READOUT_BLOCK) * READOUT_BLOCK,
			y: Math.floor(storedY / READOUT_BLOCK) * READOUT_BLOCK,
			width: 0, height: 0,
		};
		rect.width = Math.min(READOUT_BLOCK, full.width - rect.x);
		rect.height = Math.min(READOUT_BLOCK, full.height - rect.y);
		const region = await this._decodeLevelRegion(0, rect);
		return region ? this._readCached(0, storedX, storedY) : null;
	}

	async readStoredPixel(x: number, y: number): Promise<string | null> {
		const reduction = this.pageDirectory[this.pageIndex]?.reduction ?? 1;
		return this.isScene ? this.readFullResolutionPixel(x * reduction, y * reduction) : null;
	}

	private async _decodeLevelRegion(levelIndex: number, rect: Rect, signal?: AbortSignal): Promise<{ width: number, height: number, channels: number, data: Float32Array } | null> {
		const level = this.pageDirectory[levelIndex];
		const source = this._source;
		if (!source || !level) { return null; }
		const generation = this._sceneGeneration;
		const factor = Math.max(1, level.reduction);
		const decoded = await source.sceneRegion(this._indices, factor, rect, signal);
		const cached = await source.cachedLevel(this._indices, factor);
		if (generation !== this._sceneGeneration || signal?.aborted) { return null; }
		this._cachedLevels.set(levelIndex, cached);
		return decoded;
	}

	/** A level rectangle rendered with the image-wide statistics, as the scene paints it. */
	async renderRegion(levelIndex: number, rect: Rect, signal?: AbortSignal): Promise<ImageData | null> {
		try {
			const region = await this._decodeLevelRegion(levelIndex, rect, signal);
			if (!region || signal?.aborted) { return null; }
			const settings = this.settingsManager.settings;
			const stats = this._cachedStats || this._decodedStats || this._lastStatistics || undefined;
			return ImageRenderer.render(
				region.data, region.width, region.height, region.channels, true,
				NormalizationHelper.needsStats(settings) && stats ? stats : (stats || { min: 0, max: 1 }),
				settings,
				{
					nanColor: this._getNanColor(settings),
					typeMin: this.numericDomain.typeMin,
					typeMax: this.numericDomain.typeMax,
				} as any,
			);
		} catch (error) {
			if (!signal?.aborted) {
				console.warn('[CZI] region decode failed:', error);
				// Blurred detail must not pass for all there is. Once per file.
				if (error instanceof DecoderVerdict && this._damageReported !== this._sourceTried) {
					this._damageReported = this._sourceTried;
					this.vscode.postMessage({ type: 'showMessage', level: 'warning', message: `Part of this CZI cannot be read at full detail: ${error.message}` });
				}
			}
			return null;
		}
	}

	async renderRegionCanvas(levelIndex: number, rect: Rect, signal?: AbortSignal): Promise<ImageData | null> {
		return this.renderRegion(levelIndex, rect, signal);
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
