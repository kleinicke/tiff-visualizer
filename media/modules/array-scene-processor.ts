/**
 * A `ScientificArrayProcessor` whose picture may be too large to hold whole.
 * It then shows a reduced overview and serves finer levels region by region
 * through the same `PyramidScene` large TIFFs use.
 *
 * The scene contract (shared with TiffProcessor): `pageDirectory` lists the
 * levels (index 0 the full plane, overviews by reduction), `pageIndex` is the
 * level shown as the base canvas, `renderRegion` renders a rectangle of a
 * level with the image-wide statistics, and the readout methods answer from
 * decoded samples only. A subclass supplies `readSceneRegion`, and may keep the
 * loaded samples itself (`keepRegion`, `loadedSamples`).
 */
import type { ScientificDecodedImage } from './types.js';
import type { PlaneProjection } from './plane-projection.js';
import { ScientificArrayProcessor } from './scientific-array-processor.js';
import { ImageRenderer, NormalizationHelper } from './normalization-helper.js';
import type { DecodedSnapshot } from './active-image.js';
import type { TiffPageEntry } from './tiff-pages.js';

const REGION_CACHE_MAX_BYTES = 96 * 1024 * 1024;
const READOUT_BLOCK = 256;

export type SceneRect = { x: number, y: number, width: number, height: number };
export interface SceneRegion {
	width: number;
	height: number;
	channels: number;
	data: Float32Array | Uint8Array | Uint16Array;
	/** `data` at full precision, where float32 rounds it. */
	exactData?: Float64Array;
}
interface CachedRegion { level: number, x: number, y: number, width: number, height: number, channels: number, data: ArrayLike<number>, bytes: number }

export abstract class ArraySceneProcessor extends ScientificArrayProcessor {
	private _regionCache = new Map<string, CachedRegion>();
	private _regionCacheBytes = 0;
	/** Changes when another picture is loaded; late answers for the old one are dropped. */
	protected sceneGeneration = 0;

	/** Levels of the plane shown as a scene; empty when the plane is decoded whole. */
	pageDirectory: TiffPageEntry[] = [];
	pageIndex = 0;
	readonly isRangedSource = false;
	readonly isProgressiveRemoteBase = false;
	readonly hasGeneratedPreview = false;
	_lastStatistics: { min: number, max: number } | null = null;

	get isScene(): boolean { return this.pageDirectory.length > 1; }

	/** Only planes held whole can be put together. */
	projectionAxes(): string[] {
		return this.isScene ? [] : super.projectionAxes();
	}

	protected async _project(src: string, shown: ScientificDecodedImage, projection?: PlaneProjection): Promise<ScientificDecodedImage> {
		return Array.isArray(shown.metadata?.imageSize) ? shown : super._project(src, shown, projection);
	}

	/** A scene holds one level and its loaded regions, not the whole plane. */
	captureDecoded(): DecodedSnapshot | null {
		return this.isScene ? null : super.captureDecoded();
	}

	/** The samples of `rect`, in coordinates of the level reduced by `factor`. */
	protected abstract readSceneRegion(factor: number, rect: SceneRect, signal: AbortSignal | undefined, level: number): Promise<SceneRegion | null>;

	/** A region could not be read; its part of the picture keeps the overview's detail. */
	protected regionFailed(_error: unknown): void { }

	/** One pixel's samples as the readout shows them. */
	protected abstract formatSamples(samples: number[]): string;

	resetForNewFile(): void {
		super.resetForNewFile();
		this.clearScene();
	}

	protected clearScene(): void {
		this.pageDirectory = [];
		this.pageIndex = 0;
		this._lastStatistics = null;
		this._regionCache.clear();
		this._regionCacheBytes = 0;
		this.sceneGeneration++;
	}

	/** List a `width` x `height` plane at `factors`, of which `overview` is drawn first. */
	protected setSceneLevels(width: number, height: number, channels: number, factors: number[], overview: number): void {
		this.pageDirectory = factors.map((factor, index) => ({
			index,
			width: Math.ceil(width / factor),
			height: Math.ceil(height / factor),
			samplesPerPixel: channels,
			subfileType: index === 0 ? 0 : 1,
			kind: index === 0 ? 'image' : 'overview',
			parent: index === 0 ? null : 0,
			reduction: factor,
			subIfdCount: 0,
			blockWidth: 512,
			blockHeight: 512,
		}));
		this.pageIndex = factors.indexOf(overview);
	}

	/** Keep the adopted overview's range, which every detail tile is drawn with. */
	protected keepOverviewRange(): void {
		this._lastStatistics = this._decodedStats ? { ...this._decodedStats } : null;
	}

	/** Keep a loaded region for the readout. */
	protected keepRegion(level: number, x: number, y: number, region: SceneRegion): void {
		const { width, height, channels } = region;
		const data = region.exactData ?? region.data;
		const bytes = data.byteLength;
		if (!(bytes > 0) || bytes > REGION_CACHE_MAX_BYTES) { return; }
		const key = `${level}:${x}:${y}:${width}:${height}`;
		const previous = this._regionCache.get(key);
		if (previous) { this._regionCacheBytes -= previous.bytes; }
		this._regionCache.delete(key);
		this._regionCache.set(key, { level, x, y, width, height, channels, data, bytes });
		this._regionCacheBytes += bytes;
		for (const [oldest, { bytes: freed }] of this._regionCache) {
			if (this._regionCacheBytes <= REGION_CACHE_MAX_BYTES) { break; }
			this._regionCache.delete(oldest);
			this._regionCacheBytes -= freed;
		}
	}

	/** A pixel of a level from the regions loaded so far, or null. */
	protected loadedSamples(level: number, x: number, y: number): number[] | null {
		for (const [key, region] of this._regionCache) {
			if (region.level !== level || x < region.x || y < region.y || x >= region.x + region.width || y >= region.y + region.height) { continue; }
			this._regionCache.delete(key);
			this._regionCache.set(key, region);
			const offset = ((y - region.y) * region.width + (x - region.x)) * region.channels;
			return Array.from({ length: region.channels }, (_, channel) => region.data[offset + channel]);
		}
		return null;
	}

	private _readCached(level: number, x: number, y: number): string | null {
		const raw = this._lastRaw;
		if (level === this.pageIndex && raw) {
			if (x < 0 || y < 0 || x >= raw.width || y >= raw.height) { return null; }
			const data = raw.exactData ?? raw.data;
			const offset = (y * raw.width + x) * raw.channels;
			return this.formatSamples(Array.from({ length: raw.channels }, (_, channel) => data[offset + channel]));
		}
		const samples = this.loadedSamples(level, x, y);
		return samples && this.formatSamples(samples);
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

	/** Exact full-resolution value; decodes and keeps the block around it. */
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

	/** The stored samples in a rectangle of the full plane, for measuring. */
	async readFullRegion(rect: SceneRect) {
		const region = await this._decodeLevelRegion(0, rect);
		return region && { ...region, data: region.exactData ?? region.data };
	}

	private async _decodeLevelRegion(levelIndex: number, rect: SceneRect, signal?: AbortSignal): Promise<SceneRegion | null> {
		const level = this.pageDirectory[levelIndex];
		if (!level) { return null; }
		const generation = this.sceneGeneration;
		const decoded = await this.readSceneRegion(Math.max(1, level.reduction), rect, signal, levelIndex);
		if (generation !== this.sceneGeneration || signal?.aborted || !decoded?.data?.length) { return null; }
		this.keepRegion(levelIndex, rect.x, rect.y, decoded);
		return decoded;
	}

	/** A level rectangle rendered with the image-wide statistics, as the scene paints it. */
	async renderRegion(levelIndex: number, rect: SceneRect, signal?: AbortSignal): Promise<ImageData | null> {
		try {
			const region = await this._decodeLevelRegion(levelIndex, rect, signal);
			if (!region || signal?.aborted) { return null; }
			const settings = this.settingsManager.settings;
			const suggested = NormalizationHelper.needsStats(settings) ? this._suggestedRange()?.range : undefined;
			const stats = suggested || this._cachedStats || this._decodedStats || this._lastStatistics || undefined;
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
				console.warn(`[${this.config.formatLabel}] region decode failed:`, error);
				this.regionFailed(error);
			}
			return null;
		}
	}

	async renderRegionCanvas(levelIndex: number, rect: SceneRect, signal?: AbortSignal): Promise<ImageData | null> {
		return this.renderRegion(levelIndex, rect, signal);
	}
}
