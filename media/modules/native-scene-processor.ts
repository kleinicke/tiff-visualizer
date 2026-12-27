/**
 * A JPEG or opaque PNG with more pixels than a canvas can hold (panoramas,
 * scans). The browser decodes and shows such a file, but reading it back
 * through one canvas returns zeros. Here every part is read on its own: a
 * reduced picture first, then the stored samples of the regions in view or
 * being measured, through the scene large TIFFs use.
 */
import { ArraySceneProcessor, type SceneRect, type SceneRegion } from './array-scene-processor.js';
import { canvasAreaLimit } from './canvas-limits.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import { jpegTags } from './jpeg-info.js';
import { npySceneFactors, OVERVIEW_MAX_PIXELS } from './npy-scene.js';
import { extractExifTagsFromBlob } from './tiff-wasm-wrapper.js';
import { findJpegExifBlob, type TagEntry } from './tiff-tag-utils.js';

export interface OversizedImage {
	image: HTMLImageElement;
	/** Of the file; the browser returns gray as three equal ones. */
	channels: number;
	format: 'JPEG' | 'PNG';
	/** Text entries of a PNG; a JPEG's are read when asked for. */
	tags: TagEntry[];
}

export class NativeSceneProcessor extends ArraySceneProcessor {
	private _oversized: OversizedImage | null = null;

	/** The picture `load` shows next. */
	adopt(oversized: OversizedImage): void {
		const jpeg = oversized.format === 'JPEG';
		this._oversized = oversized;
		this.config = {
			...this.config,
			formatLabel: oversized.format,
			formatType: jpeg ? 'jpg' : 'png',
			metadataTags: jpeg ? readJpegTags : undefined,
		};
	}

	resetForNewFile(): void {
		super.resetForNewFile();
		this._oversized = null;
	}

	async load(src: string) {
		const { image, channels: stored, tags } = this._oversized!;
		const { naturalWidth: width, naturalHeight: height } = image;
		const factors = npySceneFactors(width, height, Math.min(OVERVIEW_MAX_PIXELS, canvasAreaLimit()));
		const overview = factors[factors.length - 1];
		const size = { width: Math.ceil(width / overview), height: Math.ceil(height / overview) };
		const rgba = this._draw(overview, { x: 0, y: 0, ...size });
		// A colour profile can tint what the file stores as gray.
		const channels = stored === 1 && isGray(rgba) ? 1 : 3;
		const data = packed(rgba, channels);
		let min = 255;
		let max = 0;
		for (const value of data) {
			if (value < min) { min = value; }
			if (value > max) { max = value; }
		}
		this.clearScene();
		this._loadedSrc = src;
		this.setSceneLevels(width, height, channels, factors, overview);
		const result = this._adoptDecoded({
			...size, channels, data, stats: { min, max },
			metadata: { width, height, channels, bitsPerSample: 8, displayedLevelReduction: overview, tags },
			nonFiniteCount: 0, validCount: data.length,
			numericDomain: { bitsPerSample: 8, sampleFormat: 1, typeMin: 0, typeMax: 255, sourceNumericType: 'uint8' },
		}, { width, height });
		this.keepOverviewRange();
		return result;
	}

	protected async readSceneRegion(factor: number, rect: SceneRect): Promise<SceneRegion | null> {
		if (!this._oversized) { return null; }
		const { channels } = this._lastRaw!;
		return { width: rect.width, height: rect.height, channels, data: packed(this._draw(factor, rect), channels) };
	}

	/** `rect` of the picture reduced by `factor`; at 1 the samples as the browser decodes them. */
	private _draw(factor: number, { x, y, width, height }: SceneRect): Uint8ClampedArray {
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext('2d', { willReadFrequently: true });
		if (!context) { throw new Error('Could not get canvas context'); }
		context.imageSmoothingEnabled = factor > 1;
		context.imageSmoothingQuality = 'high';
		context.drawImage(this._oversized!.image, x * factor, y * factor, width * factor, height * factor, 0, 0, width, height);
		return context.getImageData(0, 0, width, height).data;
	}

	protected formatSamples(samples: number[]): string {
		return samples.map(value => samples.length > 1 ? String(value).padStart(3, '0') : String(value)).join(' ');
	}
}

function isGray(rgba: Uint8ClampedArray): boolean {
	for (let i = 0; i < rgba.length; i += 4) {
		if (rgba[i] !== rgba[i + 1] || rgba[i] !== rgba[i + 2]) { return false; }
	}
	return true;
}

function packed(rgba: Uint8ClampedArray, channels: number): Uint8Array {
	const samples = new Uint8Array(rgba.length / 4 * channels);
	for (let from = 0, to = 0; from < rgba.length; from += 4) {
		for (let channel = 0; channel < channels; channel++) { samples[to++] = rgba[from + channel]; }
	}
	return samples;
}

async function readJpegTags(src: string) {
	const bytes = new Uint8Array(await DecodeWorkerClient.fetchArrayBuffer(src, undefined, 'jpeg-exif'));
	const exif = findJpegExifBlob(bytes);
	return { tags: [...jpegTags(bytes), ...(exif ? await extractExifTagsFromBlob(exif.slice()) : [])] };
}
