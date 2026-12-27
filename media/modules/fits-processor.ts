/**
 * FITS images. One too large to hold whole (survey mosaics, stitched solar
 * images) opens on an overview of every n-th sample and loads detail on zoom:
 * the decoder reads a region from only its rows or its compressed tiles
 * (`region` in `crates/image-decoders/src/formats/fits.rs`).
 */
import { ArraySceneProcessor, type SceneRect } from './array-scene-processor.js';
import { decodeFitsBands } from './fits-bands.js';
import { npySceneFactors } from './npy-scene.js';
import { sampleText } from './number-text.js';
import type { ScientificDecodedImage } from './types.js';
import { zscale } from './zscale.js';

/** Stored bytes read for one strip of the overview. */
const STRIP_BYTES = 8 * 1024 * 1024;

export class FitsProcessor extends ArraySceneProcessor {
	private _options: Record<string, any> = {};

	async load(src: string, decodeOptions: Record<string, any> = {}) {
		return super.load(src, { ...decodeOptions, scene: true, color: true });
	}

	protected async finishLoad(decoded: ScientificDecodedImage, decodeOptions: Record<string, any>) {
		const size = decoded.metadata.imageSize;
		this.clearScene();
		if (!Array.isArray(size)) { return super.finishLoad(decoded, decodeOptions); }
		// The decoder answered with one sample: too large to decode whole.
		const [width, height] = size.map(Number);
		this._options = { indices: decodeOptions.indices, color: true };
		const factors = npySceneFactors(width, height);
		const overview = factors[factors.length - 1];
		const plane = await this._readOverview(width, height, overview, decoded, this.loadSignal);
		if (overview > 1) {
			this.setSceneLevels(width, height, plane.channels, factors, overview);
			plane.metadata = { ...plane.metadata, pyramidLevels: factors.length, displayedLevelReduction: overview };
		}
		const result = this._adoptDecoded(plane, { width, height });
		if (this.isScene) { this.keepOverviewRange(); }
		return result;
	}

	_adoptDecoded(decoded: ScientificDecodedImage, formatInfoSize?: { width: number, height: number }) {
		// Auto mode's default for sky images (auto-ranges.ts), from the picture as a whole.
		const range = zscale(decoded.data, decoded.width * decoded.channels);
		return super._adoptDecoded(range ? { ...decoded, metadata: { ...decoded.metadata, zscale: range } } : decoded, formatInfoSize);
	}

	/** The plane reduced by `factor`, read in strips so that no more than one is in memory. */
	private async _readOverview(fullWidth: number, fullHeight: number, factor: number, sample: ScientificDecodedImage, signal?: AbortSignal): Promise<ScientificDecodedImage> {
		const width = Math.ceil(fullWidth / factor);
		const height = Math.ceil(fullHeight / factor);
		const { channels } = sample;
		const rowBytes = fullWidth * channels * sample.numericDomain.bitsPerSample / 8;
		const rows = Math.max(1, Math.floor(STRIP_BYTES / rowBytes));
		const data = new Float32Array(width * height * channels);
		const stats = { min: Infinity, max: -Infinity };
		for (let y = 0; y < height; y += rows) {
			const strip = await this.readSceneRegion(factor, { x: 0, y, width, height: Math.min(rows, height - y) }, signal);
			data.set(strip.data, y * width * channels);
			if (strip.stats && strip.stats.min <= strip.stats.max) {
				stats.min = Math.min(stats.min, strip.stats.min);
				stats.max = Math.max(stats.max, strip.stats.max);
			}
		}
		return { ...sample, width, height, data, exactData: undefined, stats: stats.min <= stats.max ? stats : undefined } as ScientificDecodedImage;
	}

	protected readSceneRegion(factor: number, rect: SceneRect, signal?: AbortSignal): Promise<ScientificDecodedImage> {
		return this.decodeAgain({ ...this._options, region: { ...rect, factor } }, signal);
	}

	/** Pictures shown as a scene are read region by region instead. */
	protected async decodeInParts(buffer: ArrayBuffer, options: Record<string, any>, signal?: AbortSignal): Promise<ScientificDecodedImage | null> {
		return options.region ? null : decodeFitsBands(buffer, options, signal);
	}

	/** Where a pixel lies as DS9 and other FITS programs count: from 1 at the bottom left. */
	fitsPosition(x: number, y: number): string {
		const height = this.pageDirectory[0]?.height ?? this._lastRaw?.height ?? 0;
		return `FITS ${x + 1},${height - y}`;
	}

	protected formatSamples(samples: number[]): string {
		return samples.map(sampleText).join(' ');
	}
}
