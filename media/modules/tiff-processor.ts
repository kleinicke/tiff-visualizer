import { reportIncompleteImage } from './incomplete-image.js';
import { imageRaster, retainedBytes, type ActiveImage, type DecodedSnapshot } from './active-image.js';
import type { LayerInput } from './layer-manager';
import { mirrorDisplay, mirrorSamples } from './white-is-zero.js';
"use strict";
import { autoRanges, FIT_PLANE, KEPT_RANGE, type AutoRange } from './auto-ranges.js';
import { hideMaskedPixels, MASKED_SAMPLES_MAX } from './tiff-mask.js';
import { NormalizationHelper, ImageRenderer, packFloatRgb24, packRgb24 } from './normalization-helper.js';
import { resolveNanColor } from './nan-color.js';
import { decodeFaxDisplay, takeTiffRegion } from './wasm-decoders.js';
import { TiffWasmProcessor, getWasmModule, getWasmModuleSync } from './tiff-wasm-wrapper.js';
import { announceCfaDetection, isDeclaredCfa } from './debayer.js';
import { fetchSource, largeTiffSource, readParallel, selectedFile, selectedTiffReadStarted, smallTiffSource, takeRemoteHeader, takeSelectedTiff, STREAMED_TIFF_MIN_BYTES } from './selected-file.js';
import { tryFilePreview, readFileRegion, type ScalarFileLayout } from './file-tiff-preview.js';
import { type TiffImageStream, readResponseAsStream, decodeTiffStream, tiffMetadataBytes, tiffDirectoriesImageFromSource } from './tiff-stream-prefix.js';
import { prewarmStripPool, decodeCompleteTiffStrips, decodeDirectPage, decodeTiffPageStrips, tryParallelTiffDetail, tryParallelTiffPreview, tryStreamingStripParallelDecode, type StripParallelResult } from './strip-parallel-decode.js';
import { offeredRangeSize, readPushedBytes, readPushedRegion, takePushedTiffStream } from './pushed-source.js';
import { openGeotiffFallback, TiffRangeSource } from './remote-tiff-source.js';
import { FileByteSource, MemoryByteSource, TiffRasterReadError } from './tiff-byte-source.js';
import { RangedTiff, type TiffPart } from './ranged-tiff.js';
import { readFileRange } from './ranged-source.js';
import { PerfTrace } from './perf-trace.js';
import { WebGL2FloatRenderer, canvasContextLost } from './webgl2-float-renderer.js';
import { parseAllTagsJson, buildTagsFromGeotiffImage, parseGdalNodata, nodataForSamples, parseBitsPerSample, parseExtraSamplesAreAlpha, TagEntry } from './tiff-tag-utils.js';
import { chooseOpenLevel, chooseRemoteOpenLevel, levelsForPage, overviewParent, pageOwningIfd, parsePageDirectory, spreadBlocks, tiffPlaneAxes, TiffPageEntry } from './tiff-pages.js';
import type { TiffLevelHint } from './tiff-pages.js';
import { applyBandScaling, bandDescription, hasBandScaling, parseGdalMetadata, GdalMetadata } from './gdal-metadata.js';
import { parseGeoReference, type GeoReference } from './geo-reference.js';
import { SettingsManager, ImageSettings } from './settings-manager.js';
import { DeferredRenderOptions, RenderOptions, Stats } from './types.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import { crashMessage, decodeFailure, failureMessage } from './decode-failure.js';
import { externalCodecName } from './external-codec.js';
import { findOmeXmlInTags, OmeBinaryOnly, OmeMetadata, parseOmeBinaryOnly, parseOmeXml, omeIfdToCoordinates, parseImageJLabels, parseImageJMetadata, parseImageJRanges, type SavedRange } from './ome-tiff.js';
import { loadGeoTiff } from './lazy-vendor-loader.js';
import { tiffFormatTypeFor, tiffNeedsFloatCarrier, tiffTypeMax, tiffTypeMin, type PaletteIndexPlane, type TiffExactSamples } from './tiff-format-utils.js';
import { isPackedTiffRgb } from './native-tiff.js';
import { projectPlanes, type PlaneProjection } from './plane-projection.js';
import { finiteRange, mergeRanges, rgbaRange } from './finite-range.js';
import { HeldRange } from './held-range.js';
export { tiffFormatTypeFor, tiffNeedsFloatCarrier, tiffTypeMax, tiffTypeMin } from './tiff-format-utils.js';

interface VsCodeApi {
	postMessage: (msg: any) => any;
}

interface TiffLayoutInfo {
	rowsPerStrip?: number;
	stripCount?: number;
	stripByteCountTotal?: number;
	stripByteCountMax?: number;
	tileWidth?: number;
	tileLength?: number;
	tileCount?: number;
	directDecode?: boolean;
}

interface CachedRegionSamples {
	pageIndex: number;
	x: number;
	y: number;
	width: number;
	height: number;
	channels: number;
	sampleFormat: number;
	bitsPerSample?: number;
	/** Interleaved samples. Full-resolution fax tiles use one byte per pixel. */
	data?: Float32Array | Uint8Array;
	/** Interleaved stored samples, where the float carrier rounds some of them. */
	exactData?: TiffExactSamples;
	/** Native planar arrays returned by geotiff.js for remote COG regions. */
	planes?: ArrayLike<number>[];
	/** The class numbers behind the colours of a palette image. */
	paletteIndex?: PaletteIndexPlane;
	bytes: number;
}

// A 50 MP single-band uint16 overview is ~96 MiB. The pyramid scene can retain
// another 32 MP of visible detail, which is ~61 MiB in the same source format.
// This fits both while remaining bounded for multi-band or exceptional scenes.
const REGION_SAMPLE_CACHE_MAX_BYTES = 160 * 1024 * 1024;

/**
 * Typed array used to carry interleaved TIFF pixel data. See
 * `tiffNeedsFloatCarrier` for which sample kinds require a Float32Array
 * carrier. Remaining unsigned integer samples (<=16 bit) use the smallest
 * unsigned array that can hold the full bit depth without truncating (e.g.
 * 12-bit needs Uint16Array, not Uint8Array, or values above 255 wrap mod 256).
 */
function pickTiffArrayCtor(sampleFormat: number | number[], bitsPerSample: number): Float32ArrayConstructor | Uint16ArrayConstructor | Uint8ArrayConstructor {
	if (tiffNeedsFloatCarrier(sampleFormat, bitsPerSample)) { return Float32Array; }
	return bitsPerSample > 8 ? Uint16Array : Uint8Array;
}

/** geotiff.js returns planes. A matching scalar plane is already the
 * display raster. Signed or wide samples still need the wider carrier. */
function displayRaster(
	Carrier: ReturnType<typeof pickTiffArrayCtor>, rasters: ArrayLike<ArrayLike<number>>,
	pixels: number, channels: number,
) {
	if (channels === 1) {
		const plane = rasters[0];
		if (plane instanceof Carrier && plane.length === pixels) { return plane; }
		const data = new Carrier(pixels);
		data.set(plane);
		return data;
	}
	const data = new Carrier(pixels * channels);
	for (let i = 0; i < pixels; i++) {
		for (let c = 0; c < channels; c++) { data[i * channels + c] = rasters[c][i]; }
	}
	return data;
}

/**
 * TIFF Processor Module
 * Handles TIFF image processing, normalization, and data extraction
 */
/**
 * Bytes an uncompressed, stripped TIFF page needs but its strips do not hold
 * within the file (0 when complete, or for compressed and tiled pages).
 */
export function missingUncompressedStripBytes(
	fileDirectory: Record<string, any>, width: number, height: number, fileLength: number,
): number {
	const offsets = fileDirectory.StripOffsets;
	const counts = fileDirectory.StripByteCounts;
	if (Number(fileDirectory.Compression ?? 1) !== 1 || !offsets?.length || !counts?.length || fileDirectory.TileWidth) {
		return 0;
	}
	const samples = Number(fileDirectory.SamplesPerPixel || 1);
	const bits = [...(fileDirectory.BitsPerSample?.length ? fileDirectory.BitsPerSample : [fileDirectory.BitsPerSample || 1])]
		.slice(0, samples).map(Number);
	const planar = Number(fileDirectory.PlanarConfiguration || 1) === 2;
	const rowBytes = planar
		? bits.reduce((sum, b) => sum + Math.ceil(width * b / 8), 0)
		: Math.ceil(width * bits.reduce((sum, b) => sum + b, 0) / 8);
	const needed = rowBytes * height;
	let held = 0;
	for (let i = 0; i < offsets.length; i++) {
		held += Math.max(0, Math.min(Number(counts[i] ?? 0), fileLength - Number(offsets[i])));
	}
	return Math.max(0, needed - held);
}

/** A sample as the readout prints it. A float64 sample needs up to 17 digits;
 * four would hide what the file stores. Float32 keeps the established four. */
function formatStoredSample(value: number, sampleFormat: number, bitsPerSample: number | undefined): string {
	return sampleFormat === 3 && bitsPerSample !== 64 ? value.toPrecision(4) : String(value);
}

/** One channel of the rectangle `rect` out of samples that cover `part`. */
function cropPlane(source: any, part: { x: number, y: number, width: number }, rect: { x: number, y: number, width: number, height: number }, stride = 1, channel = 0) {
	const plane = new source.constructor(rect.width * rect.height);
	for (let row = 0, to = 0; row < rect.height; row++) {
		let from = ((rect.y - part.y + row) * part.width + rect.x - part.x) * stride + channel;
		for (let column = 0; column < rect.width; column++, from += stride) { plane[to++] = source[from]; }
	}
	return plane;
}

/** Keep the pool's physical layout and page notes when adapting its samples to the viewer. */
function fromStripPool({ workers, timings, planes, ...page }: StripParallelResult, streamed: boolean) {
	return {
		...page,
		pageIndex: 0,
		rasters: planes,
		decodedWith: `wasm (${workers} ${page.tileLength ? 'tile-row' : 'strip'} workers${streamed ? ', streamed' : ''})`,
		decodeTimings: timings,
	};
}

/** The name a file is referred to by in OME-XML, from its URI. */
function resourceFileName(uri: string | undefined): string | undefined {
	const name = String(uri || '').split(/[?#]/)[0].split('/').pop();
	try { return name && decodeURIComponent(name); } catch { return name; }
}

/** Largest cut local file that is read whole to show the part it holds. */
const PARTIAL_IMAGE_MAX_BYTES = 1024 ** 3;
/** Largest raster the geotiff.js fallback decodes: Chromium's maximum canvas area. */
const GEOTIFF_FALLBACK_MAX_PIXELS = 16384 * 16384;

export class TiffProcessor {
  captureDecoded(): DecodedSnapshot | null {
    const raw = this.rawTiffData;
    if (!raw?.image || !raw.rasters) return null;
    // These values describe the source, not the renderer or a worker's residency.
    const retained = {
      rawTiffData: raw, displayBand: this.displayBand, displayRgbBands: this.displayRgbBands,
      _lastStatistics: this._lastStatistics, _lastStatisticsRgb24Mode: this._lastStatisticsRgb24Mode,
      _convertedFloatData: this._convertedFloatData, pageIndex: this.pageIndex, pageCount: this.pageCount,
      pageDirectory: this.pageDirectory, geoReference: this.geoReference, gdalMetadata: this.gdalMetadata,
      _lastAllTags: this._lastAllTags, _gdalNodata: this._gdalNodata, _extraSamplesAreAlpha: this._extraSamplesAreAlpha,
      omeMetadata: this.omeMetadata, omeBinaryOnly: this.omeBinaryOnly, omeXml: this.omeXml, _imageJRanges: this._imageJRanges, _rangeChoice: this._rangeChoice, _showsMasked: this._showsMasked,
      _scalarLayout: this._scalarLayout, _rawFileToken: this._rawFileToken, _fileStrips: this._fileStrips, _sourceBuffer: this._sourceBuffer, _sourceBufferSrc: this._sourceBufferSrc,
      projection: this.projection, projectionNotice: this.projectionNotice,
      _rangedTiff: this._rangedTiff, _rangedSrc: this._rangedSrc, _rangedRemotely: this._rangedRemotely,
    };
    return { width: raw.image.getWidth(), height: raw.image.getHeight(), bytes: retainedBytes(retained), restore: () => {
      Object.assign(this, retained);
      this._regionSourceGeneration++;
      this._regionWorkerPrimed = false;
      this._regionRenderKeys.clear();
      this._regionSampleCache.clear();
      this._regionSampleCacheBytes = 0;
      this._lastRenderHistogram = null;
      this._lastRenderUsedWebGL = false;
      this._isInitialLoad = true;
      this._pendingRenderData = { image: raw.image, rasters: raw.rasters };
    } };
  }

  /** Show the pixels that a mask page declares to be outside the scene, until the next file. */
  private _showsMasked = false;

  /** Whether the shown page has a mask that can hide pixels: 'hidden', 'shown', or null without one. */
  get maskedPixels(): 'hidden' | 'shown' | null {
    // A page shown block by block holds no samples of its own.
    const samples = this.rawTiffData?.data?.length;
    if (samples === undefined || this._maskPage(this.pageIndex, samples) === null) { return null; }
    return this._showsMasked ? 'shown' : 'hidden';
  }

  /** Takes effect when the page is loaded again. */
  showMaskedPixels(show: boolean): void {
    this._showsMasked = show;
    this._clearRegionSampleCache();
    this._regionSourceGeneration++;
  }

  private _maskPage(pageIndex: number, samples: number): number | null {
    return samples <= MASKED_SAMPLES_MAX ? this._rangedTiff?.maskOf(pageIndex) ?? null : null;
  }

  /** The mask of a page or of a rectangle in it, not 0 inside the scene; null when nothing is to be hidden. */
  private async _readMask(pageIndex: number, rect: { x: number, y: number, width: number, height: number } | null, signal?: AbortSignal): Promise<ArrayLike<number> | null> {
    const page = this.pageDirectory[pageIndex];
    const { width, height } = rect ?? page ?? { width: 0, height: 0 };
    const mask = this._showsMasked || !page ? null : this._maskPage(pageIndex, width * height * page.samplesPerPixel);
    if (mask === null) { return null; }
    try {
      const part = await this._rangedTiff!.read(mask, rect, signal);
      const decoded = await this._decodeTiffPart(part, signal);
      return rect ? cropPlane(decoded.data, part, rect) : decoded.data;
    } catch (error) {
      signal?.throwIfAborted();
      console.warn('[TiffProcessor] The mask could not be read, showing all pixels:', error);
      return null;
    }
  }

  /** The display range each channel of an ImageJ file was saved with (ome-tiff.ts). */
  private _imageJRanges: (SavedRange | null)[] = [];
  /** The label picked from `autoRanges`; empty is the first one. It belongs to the open file. */
  private _rangeChoice = '';

  /** The ranges Auto mode can use for the shown page, the default first. */
  get autoRanges(): AutoRange[] {
    return autoRanges(this._rangeInfo());
  }

  setAutoRange(label: string): void {
    if (label === KEPT_RANGE) { return; }
    if (label !== FIT_PLANE.label) { this._rangeChoice = label; }
    this.heldRange.refit();
  }

  /** The saved range of the shown page, as the hosts get it to offer it. */
  private _rangeInfo(): { imageJRange?: SavedRange } {
    return this.rawTiffData?.savedRange ? { imageJRange: this.rawTiffData.savedRange } : {};
  }

  /** The saved range of page `pageIndex`, unless its samples are colours or another quantity. */
  private _savedRange(channels: number): SavedRange | undefined {
    const ranges = this._imageJRanges;
    if (channels !== 1 || !ranges.length || (this.projection && !['max', 'min', 'mean'].includes(this.projection.method))) { return undefined; }
    const page = pageOwningIfd(this.pageDirectory, this.pageIndex);
    const channel = ranges.length > 1 && this.omeMetadata ? omeIfdToCoordinates(this.omeMetadata, page).c : 0;
    return ranges[channel] ?? undefined;
  }

  /** The kept or picked range in place of the minimum and maximum, for Auto mode. */
  private _suggestedRange(): AutoRange | null {
    const kept = this._keptRange();
    if (kept) { return { label: KEPT_RANGE, range: kept }; }
    const ranges = this.autoRanges;
    if (!ranges.length || !NormalizationHelper.needsStats(this.settingsManager.settings)) { return null; }
    return ranges.find(range => range.label === this._rangeChoice) ?? ranges[0] ?? null;
  }

  /** The settings kept for the image. An 8-bit one opens in Auto mode when it has a range to show. */
  private _formatType(sampleFormat: number | number[], bitsPerSample: number, channels: number) {
    const type = tiffFormatTypeFor(sampleFormat, bitsPerSample, channels);
    return type === 'tiff-int' && this.rawTiffData?.savedRange ? 'tiff-int-saved-range' : type;
  }

  resetForNewFile(): void {
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this.projection = undefined; this.projectionNotice = '';
    this.rawTiffData = null; this._lastStatistics = null; this._convertedFloatData = null;
    // A previous-image snapshot owns any source it can restore. A cache miss
    // must reopen even the same URL with the current revision and byte stream.
    this._sourceBuffer = null;
    this._sourceBufferSrc = null;
    this._scalarLayout = null;
    this._rawFileToken = null;
    this._fileStrips = null;
    this._rangedTiff = null;
    this._rangedSrc = null;
    this._rangedRemotely = false;
    this.pageDirectory = [];
    this._regionSourceGeneration++;
    this._regionWorkerPrimed = false;
    this._clearRegionSampleCache();
  }

  renderWithSettings(options: DeferredRenderOptions = {}): Promise<ImageData> | null {
    const raw = this.rawTiffData;
    return raw ? this.renderTiffWithSettings(raw.image, raw.rasters, options) : null;
  }

  /** The range kept from page to page (`keepPlaneRange`). */
  heldRange = new HeldRange();

  /** The range Auto mode keeps for the shown page and bands, null when it uses their own. */
  private _keptRange(): Stats | null {
    const settings = this.settingsManager.settings;
    const ifd = this.rawTiffData?.ifd;
    if (!ifd || !NormalizationHelper.needsStats(settings)) { return null; }
    const page = pageOwningIfd(this.pageDirectory, this.pageIndex);
    const entry = this.pageDirectory.find(candidate => candidate.index === page);
    const bands = [this.displayBand, this.displayRgbBands, !!settings.rgbAs24BitGrayscale];
    // A page of another size or sample type, or another channel, is another picture.
    const channel = this.omeMetadata ? omeIfdToCoordinates(this.omeMetadata, page).c : 0;
    return this.heldRange.at(JSON.stringify([settings.src, page, this.projection, bands]),
      JSON.stringify([entry?.width, entry?.height, ifd.t277, ifd.t258, ifd.t339, bands, channel]));
  }

  get activeImage(): ActiveImage {
      const ifd = this.rawTiffData?.ifd;
      return { typeMin: ifd && tiffTypeMin(ifd.t339, ifd.t258), nodataValue: this._gdalNodata,
          stats: this._suggestedRange()?.range ?? this._lastStatistics, histogram: this._lastRenderHistogram,
          display: ifd && { channels: this.selectableBandCount > 1 ? (this.displayRgbBands ? 3 : 1) : ifd.t277 || 1, inverted: this.paintsInverted() },
          planar: this.rawTiffData?.rasters?.length ? this.rawTiffData.rasters : undefined,
          page: this.rawTiffData?.ifd.pageIndex, pageCount: this.rawTiffData?.ifd.pageCount,
          raster: this.imageRaster(), readPixel: (x, y, width, height) => this.getColorAtPixel(x, y, width, height), pixelDisplay: 'tiff' };
  }
  /**
   * WhiteIsZero is a display convention: paint a mirrored copy. A colormap
   * is a value-to-colour key of its own, so it reads the stored values.
   * 1-bit pages already decode to display bytes; they report 8 bits, so
   * ask the file's own BitsPerSample tag.
   */
  private paintsInverted(): boolean {
      if (this.rawTiffData?.ifd?.t262 !== 0) { return false; }
      const settings = this.settingsManager.settings;
      return parseBitsPerSample(this._lastAllTags) > 1
          && (!settings.displayColormap || settings.displayColormap === 'none')
          && !settings.rgbAs24BitGrayscale;
  }
  private imageRaster(): ActiveImage['raster'] {
      const raw = this.rawTiffData;
      if (!raw || !raw.data || !raw.ifd) {
          return null;
      }
      const ifd = raw.ifd;
      // Signed integer samples and wide (>16-bit) unsigned integer samples
      // (t339 === 2, or bitsPerSample > 16) are carried in a Float32Array too
      // (see tiff-processor.js tiffNeedsFloatCarrier/pickTiffArrayCtor), so
      // they route through the same float compositing path as true IEEE
      // float data.
      const isFloat = tiffNeedsFloatCarrier(ifd.t339, ifd.t258);
      const typeMax = tiffTypeMax(ifd.t339, ifd.t258);
      const sampleFormat = Array.isArray(ifd.t339) ? ifd.t339[0] : ifd.t339;
      const bits = Array.isArray(ifd.t258) ? ifd.t258[0] : ifd.t258;
      const sourceNumericType: LayerInput['sourceNumericType'] = sampleFormat === 3
          ? bits <= 16 ? 'float16' : bits <= 32 ? 'float32' : 'float64'
          : `${sampleFormat === 2 ? 'int' : 'uint'}${bits <= 8 ? 8 : bits <= 16 ? 16 : 32}` as LayerInput['sourceNumericType'];
      // Measurements, automation samples, layers and the histogram read the
      // stored values, as the readout does and as NPY's exactData is used;
      // the renderer keeps the Float32 carrier in rawTiffData.data.
      return imageRaster({ data: raw.exactData ?? raw.data, width: ifd.width, height: ifd.height, channels: ifd.t277 }, { isFloat, typeMax, sourceNumericType });
  }

	/** A local file the host leaves to the viewer to read in parts. */
	unpushedSrc: string | null = null;
	settingsManager: SettingsManager;
	vscode: VsCodeApi;
	rawTiffData: any;
	_pendingRenderData: { image: any, rasters: any, progressiveRemote?: boolean } | null;
	_isInitialLoad: boolean;
	_lastImageData: ImageData | null;
	_lastStatistics: Stats | null;
	_lastStatisticsRgb24Mode: boolean;
	_lastRenderHistogram: any;
	_lastAllTags: TagEntry[];
	_lastRenderUsedWebGL: boolean;
	_gdalNodata: number | undefined;
	_extraSamplesAreAlpha: boolean | undefined;
	/** Zero-based data band shown for non-colour, multi-sample TIFFs. */
	displayBand: number;
	displayRgbBands: [number, number, number] | null = null;
	/**
	 * Every image in the file, classified. `pageCount` counts IFDs; this says
	 * which of them are pages and which are pyramid levels of an earlier one.
	 */
	pageDirectory: TiffPageEntry[];
	/**
	 * GDAL's per-band scale, offset, description and unit (tag 42112). Applied
	 * to REPORTED values only; the render pipeline stays in file units.
	 */
	gdalMetadata: GdalMetadata | null;
	_convertedFloatData: { floatData: Float32Array, width?: number, height?: number, min?: number, max?: number } | null;
	loadSignal: AbortSignal | undefined;
	decodeWorker: DecodeWorkerClient | null;
	_wasmProcessor: TiffWasmProcessor;
	_webglRenderer: WebGL2FloatRenderer;
	private _regionWebglRenderer = new WebGL2FloatRenderer();
	private _regionGpuCanvas: HTMLCanvasElement | null = null;
	_wasmAvailable: boolean;
	_wasmInitPromise: Promise<boolean> | null;
	pageIndex: number;
	pageCount: number;
	private _scalarLayout: ScalarFileLayout | null = null;
	private _rawFileToken: string | null = null;
	private _fileStrips: { head: ArrayBuffer; size: number } | null = null;
	_sourceBuffer: ArrayBuffer | null;
	_sourceBufferSrc: string | null;
	/**
	 * The file as pages and blocks that are read one by one: every remote file,
	 * and every local one that holds several images (stacks and pyramids).
	 */
	_rangedTiff: RangedTiff | null = null;
	/** URL or source URI of `_rangedTiff`. */
	_rangedSrc: string | null = null;
	private _rangedRemotely = false;
	/** Worker-side source residency for repeated viewport/pixel region reads. */
	_regionSourceGeneration = 0;
	_regionWorkerPrimed = false;
	_regionDecodeQueue: Promise<void> = Promise.resolve();
	/** Raw values for recently rendered regions, used by the exact color picker. */
	private _regionSampleCache = new Map<string, CachedRegionSamples>();
	/** Requested rectangle -> `_regionSampleCache` key, so a settings-only re-render skips the decode. */
	private _regionRenderKeys = new Map<string, string>();
	private _regionSampleCacheBytes = 0;
	private _regionSampleCacheMaxBytes = REGION_SAMPLE_CACHE_MAX_BYTES;
	/** Why the Rust decoder refused the current file, if it did. */
	_lastWasmFailure = '';
	omeMetadata: OmeMetadata | null;
	omeBinaryOnly: OmeBinaryOnly | null;
	omeXml: string | null;
	/** GeoTIFF georeferencing for the decoded page, or null for a plain TIFF. */
	geoReference: GeoReference | null;

	constructor(settingsManager: SettingsManager, vscode: VsCodeApi) {
		this.settingsManager = settingsManager;
		this.vscode = vscode;
		this.rawTiffData = null;
		this._pendingRenderData = null; // Store data waiting for format-specific settings
		this._isInitialLoad = true; // Track if this is the first render
		this._lastImageData = null; // Store the last rendered image data for fast parameter updates
		this._lastStatistics = null; // Cache min/max statistics
		this._lastStatisticsRgb24Mode = false; // Track whether cached stats were computed in rgb24 mode
		this._lastRenderHistogram = null; // Histogram computed during render when requested
		this._lastAllTags = []; // Every TIFF/Exif/GPS tag found in the current file, for the Metadata panel
		this._lastRenderUsedWebGL = false; // True when the latest render drew directly to the canvas
		this._gdalNodata = undefined; // GDAL_NODATA sentinel (tag 42113), excluded from auto-normalize stats
		// ExtraSamples (tag 338): whether the samples past the colour samples
		// are alpha. undefined = the file did not say.
		this._extraSamplesAreAlpha = undefined;
		this.displayBand = 0;
		this.displayRgbBands = null;
		this.pageDirectory = [];
		this.gdalMetadata = null;
		this._convertedFloatData = null; // Cache converted float data for analysis
		this.loadSignal = undefined; // Set before each load; aborts the fetch when a newer image switch supersedes it
		this.decodeWorker = null; // Off-thread decoder, set by imagePreview.js; null falls back to local decoding

		// WASM decoder
		this._wasmProcessor = new TiffWasmProcessor();
		this._webglRenderer = new WebGL2FloatRenderer();
		this._wasmAvailable = false;
		this._wasmInitPromise = null;
		this.pageIndex = 0;
		this.pageCount = 1;
		this._sourceBuffer = null;
		this._sourceBufferSrc = null;
		this.omeMetadata = null;
		this.omeBinaryOnly = null;
		this.omeXml = null;
		this.geoReference = null;
	}

	/** Show all planes along an axis of the page's stack as one picture, from the next load on. */
	projection: PlaneProjection | undefined;
	/** What the projection on screen holds, or how far its reading is. */
	projectionNotice = '';
	/** Told which plane a projection is reading. */
	onProjectionProgress: ((done: number, total: number) => void) | null = null;

	/**
	 * The axes whose planes can be shown as one picture. Pages with levels or
	 * parts of their own are drawn from those, so they stay single planes, and
	 * a nodata value would win a maximum.
	 */
	projectionAxes(): string[] {
		const raw = this.rawTiffData;
		if (!this._rangedTiff || this._rangedRemotely || !raw?.data?.length || this.hasGeneratedPreview || this.hasLocalFilePreview
			|| this._gdalNodata !== undefined || raw.masked || Number(raw.ifd?.t262) === 0) { return []; }
		return tiffPlaneAxes(this.pageDirectory, this.omeMetadata, this.pageIndex, this.pageCount).map(axis => axis.name);
	}

	/** `decoded`, the samples of page `pageIndex`, projected as `projection` says. */
	private async _projectPage(decoded: any, pageIndex: number, onProgress?: (done: number, total: number) => void, signal?: AbortSignal): Promise<any> {
		const tiff = this._rangedTiff;
		const projection = this.projection;
		const axis = projection && tiffPlaneAxes(this.pageDirectory, this.omeMetadata, pageIndex, this.pageCount).find(entry => entry.name === projection.axis);
		if (!tiff || !axis || !projection || !decoded?.data?.length) { return decoded; }
		const asPlane = (page: any) => ({
			data: page.data, exactData: page.exactData, width: page.width, height: page.height, channels: page.channels,
			numericDomain: { bitsPerSample: page.bitsPerSample, sampleFormat: page.sampleFormat,
				typeMin: tiffTypeMin(page.sampleFormat, page.bitsPerSample), typeMax: tiffTypeMax(page.sampleFormat, page.bitsPerSample) },
			metadata: { selectors: [{ name: axis.name, size: axis.pages.length }], selectedIndices: { [axis.name]: axis.current } },
		}) as any;
		const shown = asPlane(decoded);
		const projected = await projectPlanes(shown, projection, async index => {
			const page = axis.pages[index];
			if (page === null) { return { ...shown, metadata: { frameMissing: true } }; }
			return asPlane(await this._decodeRangedPage(tiff, page, signal));
		}, { signal, onProgress });
		// Colours of several planes have no palette index of their own.
		const { rasters: _rasters, exactData: _exactData, paletteIndex: _paletteIndex, ...rest } = decoded;
		const { bitsPerSample, sampleFormat } = projected.numericDomain;
		// In a mixed stack, the winning value can need a wider type than the
		// plane on screen. Never narrow values into the visible plane's buffer.
		const Carrier = projection.method === 'max' || projection.method === 'min'
			? pickTiffArrayCtor(sampleFormat, bitsPerSample) : Float32Array;
		return {
			...rest, bitsPerSample, sampleFormat,
			data: Carrier === Float32Array || decoded.data instanceof Float32Array ? projected.data : new Carrier(projected.data),
			...(projected.exactData ? { exactData: projected.exactData } : {}),
			min: projected.stats?.min, max: projected.stats?.max,
			projection, projectionNotice: projected.metadata.notice,
		};
	}

	/** Whether the blocks of a page can be read one by one. */
	get isRangedSource(): boolean {
		return !!this._rangedTiff && !!this._rangedSrc;
	}

	/** The initial remote overview is being filled block-by-block by the view. */
	get isProgressiveRemoteBase(): boolean {
		return !!this.rawTiffData?.progressiveRemote;
	}

	/** Close the file that is read block by block, if any, and forget it. */
	private async _closeRanged(): Promise<void> {
		const previous = this._rangedTiff;
		this._rangedTiff = null;
		this._rangedSrc = null;
		await previous?.close();
	}

	/** Read the pages and blocks of the open file through `tiff` from here on. */
	private _adoptRanged(tiff: RangedTiff, src: string, remote: boolean): void {
		this._rangedTiff = tiff;
		this._rangedSrc = src;
		this._rangedRemotely = remote;
		this.pageDirectory = tiff.pageDirectory;
		this._scalarLayout = null;
		this._rawFileToken = null;
		this._fileStrips = null;
		this._sourceBuffer = null;
		this._sourceBufferSrc = remote ? null : src;
		this._regionSourceGeneration++;
		this._regionWorkerPrimed = false;
	}

	/**
	 * Open a local file that holds several images by reading its directories
	 * only. A single image, a small file and one that the host already sends
	 * whole are left to the ordinary read.
	 */
	private async _openFileRanges(src: string, signal?: AbortSignal): Promise<void> {
		const selection = selectedFile(src);
		if (selection ? selection.source.size < STREAMED_TIFF_MIN_BYTES || selectedTiffReadStarted(src) : src !== this.unpushedSrc) { return; }
		let tiff: RangedTiff | null = null;
		try {
			const wasm = getWasmModuleSync() || await getWasmModule();
			if (!wasm) { return; }
			const total = selection?.source.size ?? offeredRangeSize(src) ?? (await readFileRange(src, 0, 1, signal)).total;
			tiff = await RangedTiff.open(new FileByteSource(src, total, signal), wasm, signal);
		} catch (error) {
			signal?.throwIfAborted();
			console.warn('[TiffProcessor] The file cannot be read in parts:', error);
		}
		if (tiff && tiff.pageDirectory.length > 1) {
			this._adoptRanged(tiff, src, false);
			PerfTrace.note('tiff-byte-source', 'file ranges');
		} else {
			await tiff?.close();
		}
	}

	/** Relate the images of a file that was read whole, if it holds several. */
	private async _openBufferRanges(src: string, buffer: ArrayBuffer): Promise<void> {
		try {
			const wasm = getWasmModuleSync() || await getWasmModule();
			const tiff = wasm ? await RangedTiff.open(new MemoryByteSource(buffer), wasm) : null;
			if (tiff && tiff.pageDirectory.length > 1) { this._adoptRanged(tiff, src, false); }
		} catch (error) {
			console.warn('[TiffProcessor] The images of the file cannot be read one by one:', error);
		}
	}

	/**
	 * A file of several images that was read whole needs its bytes only for
	 * other pages and levels, which can be read when they are asked for. Let
	 * the file go wherever ranged reads of `src` work.
	 */
	private async _releaseRangedBuffer(src: string, size: number): Promise<void> {
		const tiff = this._rangedTiff;
		if (!tiff || !tiff.inMemory) { return; }
		try {
			const { bytes, total } = await readFileRange(src, 0, 1);
			if (bytes.length !== 1 || total !== size || this._rangedTiff !== tiff) { return; }
			await tiff.moveTo(new FileByteSource(src, total));
		} catch {
			// No ranged reads: keep the file.
		}
	}

	/**
	 * Another page of the open multi-image file, decoded from its own blocks,
	 * as page changes are.
	 */
	async decodeStoredPage(pageIndex: number, signal?: AbortSignal): Promise<{ data: Float32Array | Uint16Array | Uint8Array, width: number, height: number, channels: number } | null> {
		const tiff = this._rangedTiff;
		if (!tiff || this._rangedRemotely) { return null; }
		try {
			const [decoded, mask] = await Promise.all([
				this._decodeRangedPage(tiff, pageIndex, signal),
				this._readMask(pageIndex, null, signal),
			]);
			signal?.throwIfAborted();
			return await this._projectPage(mask ? hideMaskedPixels(decoded, mask) : decoded, pageIndex, undefined, signal);
		} catch (error) {
			signal?.throwIfAborted();
			if (error instanceof TiffRasterReadError) { throw error; }
			console.warn('[TiffProcessor] Page could not be read:', error);
			return null;
		}
	}

	/**
	 * The retained file serves region reads of an image shown reduced.
	 * A file holding one image that is now decoded at full resolution needs
	 * none of them, and keeping its compressed bytes beside the samples costs
	 * up to the file's size for as long as the image is open. `_sourceBufferSrc`
	 * stays, so the file still counts as the one open; anything that does need
	 * the bytes again reads them as on a first open.
	 */
	private _releaseSourceOfSingleImage(): void {
		const single = this.pageCount === 1 && this.pageDirectory.length <= 1
			&& this.pageDirectory.every(entry => entry.reduction === 1 && !entry.generated && entry.subIfdCount === 0);
		if (single && !this.hasLocalFilePreview && !this._rangedTiff) {
			this._sourceBuffer = null;
		}
	}

	get hasLocalFilePreview(): boolean {
		return !!this._rawFileToken || !!this._scalarLayout;
	}

	/** The page a navigation request must name, even when showing a synthetic overview. */
	get sourcePageIndex(): number {
		const page = this.pageDirectory.find(entry => entry.index === this.pageIndex);
		return page?.generated ? page.parent ?? this.pageIndex : this.pageIndex;
	}

	/** The host must still serve exact crops for a file-backed overview. */
	get previewToken(): string | undefined { return this._rawFileToken ?? undefined; }

	get hasGeneratedPreview(): boolean {
		return this.pageDirectory.some(entry => entry.generated === true);
	}

	/**
	 * Number of independently viewable data bands in the current TIFF.
	 * RGB/RGBA and genuine gray+alpha images are colour layouts, not band
	 * stacks. TIFF/GDAL writes ExtraSamples=0 for additional data samples;
	 * named GDAL samples are also strong evidence when that tag is absent.
	 */
	get selectableBandCount(): number {
		const ifd = this.rawTiffData?.ifd;
		const samples = Math.max(1, Number(ifd?.t277 || 1));
		if (samples < 2) { return 0; }
		const photometric = Number(ifd?.t262);
		const grayscale = photometric === 0 || photometric === 1;
		const hasNamedExtraBand = !!this.gdalMetadata?.bands.some(band => band.sample > 0);
		if (!grayscale || this._extraSamplesAreAlpha === true) { return 0; }
		return this._extraSamplesAreAlpha === false || hasNamedExtraBand ? samples : 0;
	}

	/** Select a data band without modifying or discarding decoded samples. */
	setDisplayBand(index: number): boolean {
		const count = this.selectableBandCount;
		if (count < 2 || !Number.isFinite(index)) { return false; }
		const next = Math.min(count - 1, Math.max(0, Math.floor(index)));
		if (next === this.displayBand && !this.displayRgbBands) { return false; }
		this.displayRgbBands = null;
		this.displayBand = next;
		// Auto-normalization is per displayed band. Keeping the previous band's
		// range would make the switch misleading even though the pixels are right.
		this._lastStatistics = null;
		this._lastRenderHistogram = null;
		return true;
	}

	setDisplayRgbBands(bands: [number, number, number]): boolean {
		const count = this.selectableBandCount;
		if (count < 2 || bands.some(band => !Number.isInteger(band) || band < 0 || band >= count)) return false;
		if (this.displayRgbBands?.every((band, index) => band === bands[index])) return false;
		this.displayRgbBands = [...bands];
		this._lastStatistics = null; this._lastRenderHistogram = null;
		return true;
	}

	private _clearRegionSampleCache(): void {
		this._regionRenderKeys.clear();
		this._regionSampleCache.clear();
		this._regionSampleCacheBytes = 0;
	}

	private _cacheRegionSamples(pageIndex: number, x: number, y: number, region: any): void {
		const data = region?.data;
		const width = Number(region?.width);
		const height = Number(region?.height);
		const channels = Number(region?.channels);
		if (!(data instanceof Float32Array || data instanceof Uint8Array) || !(width > 0) || !(height > 0) || !(channels > 0)) { return; }
		const sourceRasters = Array.from(region?.sourceRasters || []) as ArrayLike<number>[];
		const nativePlanes = sourceRasters.length === channels
			&& sourceRasters.every(plane => ArrayBuffer.isView(plane));
		const planes = nativePlanes ? sourceRasters : undefined;
		const paletteIndex: PaletteIndexPlane | undefined = region.paletteIndex;
		const bytes = (paletteIndex?.byteLength ?? 0) + (planes
			? planes.reduce((total, plane) => total + (plane as ArrayBufferView).byteLength, 0)
			: data.byteLength + (region.exactData?.byteLength || 0));
		if (!(bytes > 0) || bytes > this._regionSampleCacheMaxBytes) { return; }
		const key = `${pageIndex}:${x}:${y}:${width}:${height}`;
		const previous = this._regionSampleCache.get(key);
		if (previous) { this._regionSampleCacheBytes -= previous.bytes; }
		this._regionSampleCache.delete(key);
		this._regionSampleCache.set(key, {
			pageIndex, x, y, width, height, channels,
			sampleFormat: Number(region.sampleFormat),
			bitsPerSample: Number(region.bitsPerSample),
			data: planes ? undefined : data,
			exactData: planes ? undefined : region.exactData,
			planes,
			paletteIndex,
			bytes,
		});
		this._regionSampleCacheBytes += bytes;
		while (this._regionSampleCacheBytes > this._regionSampleCacheMaxBytes) {
			// The base canvas remains visible around finer tiles throughout a zoom
			// transition, so its raw samples must have the same lifetime. Evict old
			// detail first; only evict base samples if the base itself exceeds the
			// hard cache budget.
			const oldest = [...this._regionSampleCache.entries()]
				.find(([, cached]) => cached.pageIndex !== this.pageIndex)
				|| this._regionSampleCache.entries().next().value as [string, CachedRegionSamples] | undefined;
			if (!oldest) { break; }
			this._regionSampleCache.delete(oldest[0]);
			this._regionSampleCacheBytes -= oldest[1].bytes;
		}
	}

	/**
	 * The decoded samples of a rectangle already rendered once. Display settings
	 * never change the decode, so a gamma/range change re-renders from these
	 * instead of decoding the file again; null once the cache has evicted them.
	 */
	private _retainedRenderRegion(pageIndex: number, rect: { x: number, y: number, width: number, height: number }): any | null {
		const cacheKey = this._regionRenderKeys.get(`${pageIndex}:${rect.x}:${rect.y}:${rect.width}:${rect.height}`);
		const cached = cacheKey === undefined ? undefined : this._regionSampleCache.get(cacheKey);
		if (!cached?.data || cached.pageIndex !== pageIndex) { return null; }
		this._regionSampleCache.delete(cacheKey!);
		this._regionSampleCache.set(cacheKey!, cached);
		return { width: cached.width, height: cached.height, channels: cached.channels,
			sampleFormat: cached.sampleFormat, bitsPerSample: cached.bitsPerSample, data: cached.data, exactData: cached.exactData,
			paletteIndex: cached.paletteIndex };
	}

	private _readCachedPagePixel(pageIndex: number, x: number, y: number): string | null {
		if (!Number.isFinite(x) || !Number.isFinite(y)) { return null; }
		const storedX = Math.floor(x);
		const storedY = Math.floor(y);
		let match: { key: string, region: CachedRegionSamples } | null = null;
		for (const [key, region] of this._regionSampleCache) {
			if (region.pageIndex !== pageIndex || storedX < region.x || storedY < region.y
				|| storedX >= region.x + region.width || storedY >= region.y + region.height) { continue; }
			match = { key, region };
		}
		if (!match) { return null; }
		// Reading is use: keep a tile under the cursor at the MRU end.
		this._regionSampleCache.delete(match.key);
		this._regionSampleCache.set(match.key, match.region);
		const localX = storedX - match.region.x;
		const localY = storedY - match.region.y;
		const pixelOffset = localY * match.region.width + localX;
		const samples: number[] = [];
		for (let channel = 0; channel < match.region.channels; channel++) {
			const value = match.region.planes
				? match.region.planes[channel]?.[pixelOffset]
				: (match.region.exactData ?? match.region.data)?.[pixelOffset * match.region.channels + channel];
			samples.push(Number(value));
		}
		const declared = this._formatDeclaredSamples(samples, match.region.sampleFormat, match.region.bitsPerSample);
		if (declared !== null) { return declared; }
		const { sampleFormat, bitsPerSample } = match.region;
		return this._withPaletteIndex(match.region.paletteIndex?.[pixelOffset],
			samples.map(value => formatStoredSample(value, sampleFormat, bitsPerSample)).join(' '));
	}

	/** Return an exact stored value synchronously when its rendered full tile is resident. */
	readCachedFullResolutionPixel(x: number, y: number): string | null {
		const current = this.pageDirectory.find(entry => entry.index === this.pageIndex);
		const pageIndex = current?.parent ?? this.pageIndex;
		return this._readCachedPagePixel(pageIndex, x, y);
	}

	/**
	 * Best already-rendered value at a full-scene coordinate, finest level first.
	 * This never performs IO: cursor motion reports the finest source sample that
	 * viewport streaming has already made resident.
	 */
	readCachedScenePixel(x: number, y: number): { value: string, exact: boolean, note?: string } | null {
		const page = pageOwningIfd(this.pageDirectory, this.pageIndex);
		const levels = levelsForPage(this.pageDirectory, page);
		for (const level of levels) {
			const reduction = Math.max(1, level.reduction);
			const value = this._readCachedPagePixel(
				level.index,
				Math.floor(x / reduction),
				Math.floor(y / reduction),
			);
			if (value === null) { continue; }
			return {
				value,
				exact: reduction === 1,

			};
		}
		// Whole-decoded local TIFF levels already have their native samples in
		// rawTiffData. Preserve the old picker's zero-IO path for those images.
		const current = this.pageDirectory.find(entry => entry.index === this.pageIndex);
		const raw = this.rawTiffData?.data;
		if (current && raw?.length) {
			const reduction = Math.max(1, current.reduction);
			const levelX = Math.floor(x / reduction);
			const levelY = Math.floor(y / reduction);
			if (levelX >= 0 && levelY >= 0 && levelX < current.width && levelY < current.height) {
				const value = this.getColorAtPixel(levelX, levelY, current.width, current.height);
				if (value) {
					return {
						value,
						exact: reduction === 1,

					};
				}
			}
		}
		return null;
	}

	private _ensureLocalWasm(): Promise<boolean> {
		if (!this._wasmInitPromise) {
			this._wasmInitPromise = this._wasmProcessor.init().then(available => {
				this._wasmAvailable = available;
				return available;
			}).catch(err => {
				console.warn('[TiffProcessor] WASM initialization failed:', err);
				this._wasmAvailable = false;
				return false;
			});
		}
		return this._wasmInitPromise;
	}

	/**
	 * Keep why the Rust decoder refused a file: when geotiff.js then fails too,
	 * its message explains the file less well. A decoder that stopped or ran
	 * out of memory is not followed by a slower one; the error ends the load.
	 */
	private _noteLocalFailure(error: unknown): void {
		if (error instanceof DOMException && error.name === 'AbortError') { throw error; }
		if (decodeFailure(error) === 'crashed') {
			// A panic can leave the module in an indeterminate state.
			this._wasmAvailable = false;
			throw new Error(crashMessage(error), { cause: error });
		}
		console.warn('[TiffProcessor] WASM decoding failed, falling back to geotiff.js:', error);
		if (!externalCodecName(error)) { this._lastWasmFailure = failureMessage(error); }
	}

	/**
	 * Clamp a value between min and max
	 */
	clamp(value: number, min: number, max: number): number {
		return Math.min(Math.max(value, min), max);
	}

	/** `tags` are those of the page with the description, which is the first one of a stack. */
	private _setOmeXml(xml: string | undefined | null, tags = this._lastAllTags): void {
		const description = xml || tags.find(tag => tag.tag === 270 || tag.name === 'ImageDescription')?.value || '';
		if (!description) { return; }
		this.omeBinaryOnly = parseOmeBinaryOnly(description);
		const dimension = (id: number, name: string) => Number(tags.find(tag => tag.tag === id || tag.name === name)?.value);
		const ome = parseOmeXml(description, {
			samplesPerPixel: dimension(277, 'SamplesPerPixel') || undefined,
			fileName: resourceFileName(this.settingsManager.settings.resourceUri),
		});
		if (ome) { this.omeXml = description; this.omeMetadata = ome; return; }
		this.omeMetadata = this.omeMetadata || parseImageJMetadata(description,
			dimension(256, 'ImageWidth'), dimension(257, 'ImageLength'), this.pageCount,
			parseImageJLabels(tags));
		if (!this._imageJRanges.length) { this._imageJRanges = parseImageJRanges(description, tags); }
	}

	/**
	 * Get NaN color from settings
	 */
	_getNanColor(settings: any): { r: number, g: number, b: number, a: number } {
		// One resolver for every format; see nan-color.ts.
		return resolveNanColor(settings);
	}

	/**
	 * How a pixel reads when the FILE says something about its samples: a
	 * nodata sentinel, or a per-band scale and offset. Returns null when the
	 * file declares neither and the caller should fall back to its own
	 * type-based formatting.
	 *
	 * Shared by the ordinary readout and by the exact region read, so a value
	 * cannot mean one thing when it comes from the displayed level and another
	 * when it comes from the file.
	 */
	_formatDeclaredSamples(values: number[], format?: number, bits?: number): string | null {
		// A pixel holding the nodata sentinel has no measurement to report.
		// Printing the sentinel scaled ("-32.768") reads as a real reading; the
		// render already draws these in the nodata/NaN colour.
		if ((this._gdalNodata !== undefined && values[0] === this._gdalNodata)
			|| (Number.isNaN(values[0]) && this.maskedPixels === 'hidden')) {
			return 'nodata';
		}
		if (!hasBandScaling(this.gdalMetadata)) {
			const settings = this.settingsManager.settings;
			if (values.length === 1 && settings.normalizedFloatMode) {
				const source = format ?? this.rawTiffData?.ifd?.t339 ?? 1;
				const depth = bits ?? this.rawTiffData?.ifd?.t258;
				if (depth && (Array.isArray(source) ? source[0] : source) !== 3) {
					const low = tiffTypeMin(source, depth);
					return ((values[0] - low) / (tiffTypeMax(source, depth) - low)).toPrecision(4);
				}
			}
			if (values.length < 3 || !settings.rgbAs24BitGrayscale) { return null; }
			const [r, g, b] = values;
			if (g === this._gdalNodata || b === this._gdalNodata) { return 'nodata'; }
			const depth = bits || this.rawTiffData?.ifd?.t258 || 8;
			const combined = tiffNeedsFloatCarrier(format ?? this.rawTiffData?.ifd?.t339 ?? 1, depth)
				? packFloatRgb24(r, g, b) : packRgb24(r, g, b, depth > 8);
			return (combined / (settings.scale24BitFactor || 1000)).toFixed(3);
		}
		return values
			.map((value, sample) => applyBandScaling(this.gdalMetadata, sample, value))
			.map(value => Number(value.toPrecision(6)).toString())
			.join(' ');
	}

	_getTiffLayoutInfo(source: any): TiffLayoutInfo {
		if (!source) { return {}; }
		if (source.fileDirectory) {
			const fd = source.fileDirectory;
			const byteCounts = (Array.isArray(fd.StripByteCounts) || ArrayBuffer.isView(fd.StripByteCounts)) ? fd.StripByteCounts : [];
			const tileCounts = fd.TileByteCounts || [];
			let stripByteCountTotal = 0;
			let stripByteCountMax = 0;
			for (const value of byteCounts) {
				const numeric = Number(value || 0);
				stripByteCountTotal += numeric;
				if (numeric > stripByteCountMax) { stripByteCountMax = numeric; }
			}
			return {
				rowsPerStrip: fd.RowsPerStrip,
				stripCount: fd.StripByteCounts?.length || undefined,
				stripByteCountTotal: byteCounts.length ? stripByteCountTotal : undefined,
				stripByteCountMax: byteCounts.length ? stripByteCountMax : undefined,
				tileWidth: fd.TileWidth,
				tileLength: fd.TileLength,
				tileCount: tileCounts.length || undefined
			};
		}
		return {
			rowsPerStrip: source.rowsPerStrip,
			stripCount: source.stripCount,
			stripByteCountTotal: source.stripByteCountTotal,
			stripByteCountMax: source.stripByteCountMax,
			tileWidth: source.tileWidth,
			tileLength: source.tileLength,
			tileCount: source.tileCount,
			directDecode: source.directDecode
		};
	}

	_logTiffLayout(layout: TiffLayoutInfo): void {
		const parts = [];
		if (layout.rowsPerStrip) { parts.push(`rows/strip=${layout.rowsPerStrip}`); }
		if (layout.stripCount) { parts.push(`strips=${layout.stripCount}`); }
		if (layout.stripByteCountMax) { parts.push(`maxStripBytes=${layout.stripByteCountMax}`); }
		if (layout.tileCount) { parts.push(`tiles=${layout.tileCount}`); }
		if (layout.tileWidth && layout.tileLength) { parts.push(`tile=${layout.tileWidth}x${layout.tileLength}`); }
		if (layout.directDecode) { parts.push('direct-uncompressed-path=yes'); }
		if (parts.length) {
			console.log(`[TiffProcessor] TIFF layout: ${parts.join(', ')}`);
		}
	}

	/**
	 * Process TIFF file from URL
	 * @param src - TIFF file URL
	 */
	/**
	 * How the caller wants a pyramidal file opened. The processor cannot know
	 * how big the window is or what this browser will put on a canvas, so the
	 * display side supplies both as NUMBERS — the decision is made in the decode
	 * worker, and a predicate cannot cross that boundary.
	 */
	async load(
		src: string,
		pageIndex = 0,
		levelHint?: TiffLevelHint,
	): Promise<{ canvas: HTMLCanvasElement, imageData: ImageData, tiffData: any, decodeInfo: { engine: string, durationMs: number } }> {
		const startTime = performance.now();
		// Comparison loads and direct page requests can bypass resetForNewFile.
		// A fast decoder may omit extrema, so discard the previous range first.
		this._lastStatistics = null;
		this._convertedFloatData = null;
		this._lastWasmFailure = '';
		this._lastRenderHistogram = null;
		const loadSignal = this.loadSignal;
		const remoteUrl = this.settingsManager.settings.remoteTiffUrl;
		if (remoteUrl) {
			if (this._rangedSrc !== remoteUrl || !this._rangedTiff) { await this._openRemote(remoteUrl, loadSignal); }
			return this._loadRanged(pageIndex, levelHint, startTime);
		}
		if (this._rangedSrc !== src) { await this._closeRanged(); }
		let decodeInfo: { engine: string, durationMs: number } | null = null;
		try {
			if (this._sourceBufferSrc !== src) {
				this.displayBand = 0;
				this.displayRgbBands = null;
				this._clearRegionSampleCache();
				this._regionSourceGeneration++;
				this._regionWorkerPrimed = false;
				this.omeMetadata = null;
				this.omeBinaryOnly = null;
				this.omeXml = null;
				this._imageJRanges = [];
				this._rangeChoice = '';
				this._showsMasked = false;
				this.geoReference = null;
				// Whole-file facts: a new file has a different pyramid, or none.
				this.pageDirectory = [];
				this.gdalMetadata = null;
			}
			// A large TIFF that is still being read decodes while it arrives: the
			// strip pool dispatches each range once its bytes are in. The
			// bootstrap decode waits for that dispatch to finish before it takes
			// the buffer, then hands the complete file back as the source.
			let streamed: StripParallelResult | null = null;
			let streamedPreview: Record<string, any> | null = null;
			let streamedMs = 0;
			let scalarLayout: ScalarFileLayout | null = null;
			let rawFileToken: string | null = null;
			let rawFileSize = 0;
			let fileStrips = null;
			/** The whole file after a streamed read, unless the host supplied a preview. */
			let streamedSource: ArrayBuffer | null = null;
			let streamedReadMs = 0;
			const warmupFor = (globalThis as any).__tiffVisualizerDecoderWarmup?.imageSourceUri;
			if (this._sourceBufferSrc !== src && warmupFor !== src) { await this._openFileRanges(src, loadSignal); }
			if (this._rangedTiff) {
				const result = await this._tryRanged(pageIndex, levelHint, startTime);
				if (result) { return result; }
			}
			if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
			if (pageIndex !== 0) {
				(globalThis as any).__tiffVisualizerDecoderWarmup?.releaseImageStream?.();
			} else {
				const warmup = (globalThis as any).__tiffVisualizerDecoderWarmup;
				const initial = warmup?.imageSourceUri === src && !warmup.speculativeDecodeClaimed ? warmup.imageStream : null;
				const streamStart = performance.now();
				const pushed = !initial && this._sourceBufferSrc !== src
					? takePushedTiffStream(src, STREAMED_TIFF_MIN_BYTES, loadSignal) : null;
				const stream: TiffImageStream | undefined = initial ?? pushed?.stream;
				if (stream) {
					const decode = async (input: TiffImageStream) => {
						const mainWasm = getWasmModuleSync() || await getWasmModule();
						return mainWasm ? tryStreamingStripParallelDecode(input, mainWasm) : null;
					};
					let decoded;
					if (pushed) {
						try {
							const result = await decodeTiffStream(pushed, decode);
							decoded = result.decoded;
							streamedSource = result.buffer.byteLength ? result.buffer : null;
							streamedReadMs = result.readEnd - streamStart;
							streamedMs = result.decodeTailMs;
						} catch (error) {
							loadSignal?.throwIfAborted();
							// The ordinary URI read below can recover a failed push.
							console.warn('[TIFF] Collection stream unavailable', error);
						}
					} else {
						decoded = await decode(stream);
						warmup.releaseImageStream?.(decoded ? 'decoded' : undefined);
						streamedMs = performance.now() - streamStart;
					}
					streamed = decoded?.strips ?? null;
					streamedPreview = decoded?.preview ?? null;
					if (streamedPreview && stream.rawPreview) {
						rawFileToken = stream.rawPreview.token;
						rawFileSize = stream.total;
						if (streamedPreview.compression !== 1) {
							fileStrips = { head: stream.rawPreview.head.slice().buffer, size: rawFileSize };
						}
					}
					if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
				} else if (!warmup && this._sourceBufferSrc !== src &&
					// A small browser File can use the cancellable FileReader
					// below. IDE sources still need their revision-checked stream.
					!(selectedFile(src)?.file && smallTiffSource(src)) &&
					(src.startsWith('blob:') || (typeof location !== 'undefined' && src.startsWith(location.origin + '/')))) {
					// Browser files and same-origin IDE responses can use the same
					// streaming strip decoder as a pushed desktop source.
					const readStart = performance.now();
					const file = largeTiffSource(src);
					if (file) {
						const wasm = getWasmModuleSync() || await getWasmModule();
						try {
							const result = wasm && await tryFilePreview(file, wasm, loadSignal);
							if (result) {
								scalarLayout = result.layout;
								rawFileSize = file.size;
								streamedPreview = result.preview;
								streamedMs = result.decodeMs;
							}
						} catch (error) {
							loadSignal?.throwIfAborted();
							console.warn('[TIFF] File preview unavailable, using the normal decoder', error);
						}
					}
					if (!scalarLayout) {
						// The range probe declined. Start ordinary workers while
						// reading the source, as for a smaller browser file.
						if (file) {
							prewarmStripPool();
							void this.decodeWorker?.start();
						}
						let read = await takeSelectedTiff(src, loadSignal) ?? readParallel(selectedFile(src)?.source, loadSignal);
						if (!read) {
							const response = await fetchSource(src, loadSignal);
							if (!response.ok) { throw new Error(`Could not read TIFF (HTTP ${response.status})`); }
							const total = Number(response.headers.get('Content-Length') || 0);
							if (response.body && total >= STREAMED_TIFF_MIN_BYTES) {
								read = readResponseAsStream(response.body, total);
							} else {
								streamedSource = await response.arrayBuffer();
								streamedReadMs = performance.now() - readStart;
							}
						}
						if (read) {
							const result = await decodeTiffStream(read, async stream => {
								if (stream.total < STREAMED_TIFF_MIN_BYTES) { return null; }
								const mainWasm = getWasmModuleSync() || await getWasmModule();
								return mainWasm ? tryStreamingStripParallelDecode(stream, mainWasm) : null;
							});
							streamedSource = result.buffer;
							streamedReadMs = result.readEnd - readStart;
							streamed = result.decoded?.strips ?? null;
							streamedPreview = result.decoded?.preview ?? null;
							streamedMs = result.decoded ? result.decodeTailMs : 0;
						}
					}
					if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
				}
			}
			const speculative = pageIndex === 0
				? await DecodeWorkerClient.takeSpeculativeDecode(src, loadSignal, 'tiff', streamed || streamedPreview ? streamedMs : 0)
				: null;
			// A desktop preview has no full source buffer. Release the bootstrap
			// message after adoption so it cannot pin a second copy of the pixels.
			const bootstrap = (globalThis as any).__tiffVisualizerDecoderWarmup;
			if (bootstrap?.imageSourceUri === src && bootstrap.imageStream?.rawPreview) {
				bootstrap.imageStream.rawPreview = undefined;
				bootstrap.imageBufferClaimed = true;
			}
			const deferredToParallel = speculative?.ok && speculative.result?.deferToParallelTiff === true;
			let bootstrapWasmResult: any = speculative?.ok && !deferredToParallel ? speculative.result : null;
			if (streamed || streamedPreview) {
				PerfTrace.note('decode-tiff-bootstrap', 'reused streamed decode');
			} else if (deferredToParallel) {
				PerfTrace.note('decode-tiff-bootstrap', `parallel route (${Number(speculative.result?.stripCount || 0)} strips)`);
			}
			// `buffer` IS the retained source (`this._sourceBuffer`), not a copy:
			// the strip pool and the WASM planners only read it, and copying a
			// 77 MB file here sat on the critical path of every open. Any path that
			// transfers or hands it to a library takes its own copy below.
			let buffer: ArrayBuffer;
			let readDuration = 0;
			const speculativeSource = speculative?.sourceBuffer instanceof ArrayBuffer
				? speculative.sourceBuffer
				: speculative?.buffer instanceof ArrayBuffer ? speculative.buffer : null;
			this._scalarLayout = scalarLayout;
			this._rawFileToken = rawFileToken;
			this._fileStrips = fileStrips;
			if (rawFileToken || scalarLayout) {
				this._sourceBuffer = null;
				this._sourceBufferSrc = src;
				buffer = new ArrayBuffer(0);
			} else if (speculativeSource?.byteLength) {
				// The bootstrap kept this copy before transferring its decode copy.
				// Retain it for page changes and fallbacks exactly as the ordinary
				// fetch path does.
				this._sourceBuffer = speculativeSource;
				this._sourceBufferSrc = src;
				buffer = speculativeSource;
			} else if (streamedSource) {
				this._sourceBuffer = streamedSource;
				this._sourceBufferSrc = src;
				buffer = streamedSource;
				readDuration = streamedReadMs;
			} else if (this._sourceBufferSrc === src && this._sourceBuffer) {
				buffer = this._sourceBuffer;
				PerfTrace.mark('tiff-source-cache-hit');
			} else {
				const readStart = performance.now();
				const sourceBuffer = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'tiff');
				readDuration = performance.now() - readStart;
				// Keep one immutable source copy so changing pages never refetches the
				// whole TIFF. The per-decode slice can safely be transferred to the worker.
				this._sourceBuffer = sourceBuffer;
				this._sourceBufferSrc = src;
				buffer = sourceBuffer;
			}
			const megabytes = (rawFileSize || buffer.byteLength) / (1024 * 1024);
			PerfTrace.note('fetch-tiff-bytes', `${megabytes.toFixed(1)}MB`);
			if (readDuration > 0) {
				PerfTrace.note('fetch-tiff-arrayBuffer-rate', `${(megabytes / (readDuration / 1000)).toFixed(0)}MB/s`);
			}
			if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
			const fetchTime = performance.now() - startTime;
			console.log(`[TiffProcessor] Fetch time: ${fetchTime.toFixed(2)}ms`);
			if (!speculative) {
				if ((streamedSource || scalarLayout || rawFileToken) && (streamed || streamedPreview)) {
					PerfTrace.markWithTail('fetch', 'decode-wasm-strip-pool', streamedMs);
				} else { PerfTrace.mark('fetch'); }
			}

			const withinDisplayLimits = (width: number, height: number) => !levelHint
				|| (width <= levelHint.maxAxis && height <= levelHint.maxAxis
					&& width * height <= levelHint.maxArea
					&& width * height * 4 <= levelHint.maxBytes);
			// Pages and levels of a file with several images are read one by one,
			// unless the one to show is already decoded.
			if (buffer.byteLength && !streamedPreview) {
				await this._openBufferRanges(src, buffer);
				if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
				const shown = !this.projection && (streamed || (bootstrapWasmResult && withinDisplayLimits(Number(bootstrapWasmResult.width), Number(bootstrapWasmResult.height))));
				if (this._rangedTiff && !shown) {
					const result = await this._tryRanged(pageIndex, levelHint, startTime);
					if (result) {
						void this._releaseRangedBuffer(src, buffer.byteLength);
						return result;
					}
					this._sourceBuffer = buffer;
					this._sourceBufferSrc = src;
				}
			}

			// Check if we should use WASM decoder
			const settings = this.settingsManager.settings;
			const use24BitMode = settings.rgbAs24BitGrayscale || false;

			// Try the decode worker first: the same Rust/WASM decoder, but off
			// the UI thread so big decodes don't freeze input handling or
			// painting. On failure the worker transfers the bytes back and we
			// fall straight through to geotiff.js — retrying the identical
			// WASM decoder locally would just fail again.
			// Wait for worker startup so an early load does not take a
			// synchronous main-thread decoder merely because boot is in flight.
			const deferWorker = !!smallTiffSource(src);
			if (!bootstrapWasmResult && !streamed && !streamedPreview && !deferWorker && this.decodeWorker && !this.decodeWorker.canDecode('tiff')) {
				await Promise.race([
					this.decodeWorker.start(),
					new Promise(resolve => setTimeout(resolve, 500)),
				]);
			}
			if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
			let wasmResult: any = bootstrapWasmResult;
			let workerTiffFailed = false;
			/** The worker refused only because the core module lacks a codec. */
			let workerNeedsCodecModule = false;
			if (wasmResult) {
				const decodedWith = wasmResult.decodedWith || 'wasm (bootstrap worker)';
				decodeInfo = {
					engine: decodedWith,
					durationMs: Number(speculative?.bootstrapDecodeDurationMs || 0),
				};
				if (Array.isArray(wasmResult.decodeTimings)) {
					for (const timing of wasmResult.decodeTimings) {
						const durationMs = Number(timing?.durationMs);
						if (Number.isFinite(durationMs)) {
							PerfTrace.detail(String(timing.name || 'decode-worker-detail'), durationMs);
						}
					}
				}
			}

			// Strip-parallel path: for large, byte-aligned strip/tile TIFFs
			// (predictor 1/2/3, including separate planes and orientation)
			// the strips are independently compressed, so a pool of workers can
			// decode disjoint ranges concurrently. Rust decides eligibility --
			// tiff_float_strip_plan returns nothing for any other shape -- and
			// this returns null whenever the pool is unavailable or the file is
			// too small to be worth it, leaving the normal route untouched.
			// A 26 MP TIFF can compress below 100 KiB. Honor the worker's
			// plan and let the standalone viewer check decoded dimensions too.
			if (!wasmResult && pageIndex === 0) {
				try {
					const mainWasm = getWasmModuleSync() || await getWasmModule();
					// A streamed decode already checked, on its single IFD, what the
					// level choice and preview gate below check on the whole file.
					const metadata = mainWasm && !streamed && !streamedPreview
						? await tiffMetadataBytes(new Uint8Array(buffer)) : null;
					if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
					const previewReduction = streamed || !mainWasm ? 0 : streamedPreview ? 1 : Number(mainWasm.tiff_preview_reduction?.(metadata) || 0);
					if (mainWasm && pageIndex === 0 && previewReduction > 0) {
						// Too large to display whole: the bounded preview (page 1 of
						// the generated pyramid), decoded across the pool rather than
						// by one worker reading every block of the full image.
						const previewStart = performance.now() - streamedMs;
						const preview = streamedPreview ?? await tryParallelTiffPreview(buffer, mainWasm);
						if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
						if (preview) {
							wasmResult = preview;
							pageIndex = 1;
							this.pageIndex = 1;
							PerfTrace.note('tiff-open-level', 'page 1');
							decodeInfo = { engine: preview.decodedWith, durationMs: performance.now() - previewStart };
							PerfTrace.mark('decode-wasm-strip-pool');
							for (const timing of preview.decodeTimings) {
								PerfTrace.detail(String(timing.name), Number(timing.durationMs) || 0);
							}
						}
					}
					if (mainWasm && pageIndex === 0 && previewReduction === 0) {
						const parallelStart = performance.now() - streamedMs;
						const decoded = streamed ?? await decodeCompleteTiffStrips(buffer, metadata!, mainWasm);
						if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
						if (decoded && 'rasters' in decoded) {
							wasmResult = decoded;
							decodeInfo = { engine: decoded.decodedWith, durationMs: performance.now() - parallelStart };
							PerfTrace.mark('decode-wasm-local');
						} else if (decoded && 'workers' in decoded) {
							wasmResult = fromStripPool(decoded, !!streamed);
							// localBuffer is cleared after its declaration below.
							decodeInfo = { engine: wasmResult.decodedWith, durationMs: performance.now() - parallelStart };
							PerfTrace.mark('decode-wasm-strip-pool');
							for (const timing of decoded.timings) {
								PerfTrace.detail(String(timing.name), Number(timing.durationMs) || 0);
							}
							console.log(`[TiffProcessor] Strip-parallel decode: ${decodeInfo.durationMs.toFixed(2)}ms across ${decoded.workers} workers`);
						}
					}
				} catch (error) {
					if ((error as any)?.name === 'AbortError') { throw error; }
					console.warn('[TiffProcessor] Strip-parallel decode failed, using the normal path:', error);
					wasmResult = null;
				}
			}
			let localBuffer: ArrayBuffer | null = buffer;
			// The strip pool already produced the pixels; drop the retained copy
			// so the geotiff.js fallback path below is not entered with stale bytes.
			if (wasmResult) { localBuffer = null; }
			// 24-bit grayscale is a post-decode reinterpretation (combine R/G/B
			// into one value), handled later in renderTiff/ImageRenderer, so the
			// Rust/WASM decoder can decode these images like any other RGB TIFF.
			const workerBooting = !wasmResult && this.decodeWorker
				? (deferWorker ? this.decodeWorker.start() : this.decodeWorker.whenBooting?.())
				: null;
			if (workerBooting) { await workerBooting; }
			loadSignal?.throwIfAborted();
			if (!wasmResult && this.decodeWorker?.canDecode('tiff')) {
				const workerStart = performance.now();
				let workerResponse = await this.decodeWorker.decode('tiff', buffer.slice(0), { pageIndex });
				if (workerResponse?.reason === 'crashed' && workerResponse.workerWasUsed && !loadSignal?.aborted) {
					// Earlier files may have filled that worker's memory.
					await this.decodeWorker.start();
					workerResponse = await this.decodeWorker.decode('tiff', buffer.slice(0), { pageIndex });
				}
				if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
				if (workerResponse?.ok) {
					wasmResult = workerResponse.result;
					localBuffer = null;
					// A level hint lets the worker pick a page; adopt what it
					// decoded so the UI and every later navigation agree with it.
					const decodedPage = Number(wasmResult.pageIndex);
					if (Number.isFinite(decodedPage) && decodedPage !== pageIndex) {
						console.log(`[TiffProcessor] Opened at level index ${decodedPage}: full resolution `
							+ `is either not displayable or larger than is worth decoding for this window`);
						PerfTrace.note('tiff-open-level', `page ${decodedPage}`);
						pageIndex = decodedPage;
						this.pageIndex = decodedPage;
					}
					const decodedWith = wasmResult.decodedWith || 'wasm (worker)';
					decodeInfo = { engine: decodedWith, durationMs: performance.now() - workerStart };
					console.log(`[TiffProcessor] Worker TIFF decode time: ${decodeInfo.durationMs.toFixed(2)}ms (${decodedWith})`);
					PerfTrace.mark('decode-wasm-worker');
					if (Array.isArray(wasmResult.decodeTimings)) {
						let measuredWorkerTime = 0;
						for (const timing of wasmResult.decodeTimings) {
							const durationMs = Number(timing?.durationMs);
							if (!Number.isFinite(durationMs)) { continue; }
							measuredWorkerTime += durationMs;
							PerfTrace.detail(String(timing.name || 'decode-worker-detail'), durationMs);
						}
						PerfTrace.detail('decode-worker-transfer+overhead', decodeInfo.durationMs - measuredWorkerTime);
					}
				} else {
					// geotiff.js would take longer and more memory, on this thread.
					if (workerResponse?.reason === 'timeout') { throw new Error(workerResponse.error); }
					if (workerResponse?.reason === 'crashed') { throw new Error(crashMessage(workerResponse.error)); }
					workerTiffFailed = true;
					localBuffer = (workerResponse?.buffer && workerResponse.buffer.byteLength > 0) ? workerResponse.buffer : null;
					// A codec the core module does not carry is NOT a reason to
					// reach for geotiff.js. Its decoder registry is a strict
					// subset of the Rust decoder's: for JPEG 2000, JPEG XR or
					// LZMA it would fail too, and for LERC it would quietly
					// decode through a second implementation this project does
					// not treat as authoritative. Take the local WASM path
					// instead — `TiffWasmProcessor.decode` retries in the
					// heavy-codec module itself.
					workerNeedsCodecModule = /\[external-codec:/.test(String(workerResponse?.error ?? ''));
					// The Rust reason ("strip runs past the end of the file")
					// explains the file; geotiff.js tends to fail later and
					// less usefully, so keep it for the error the user sees.
					if (!workerNeedsCodecModule && workerResponse?.error) {
						this._lastWasmFailure = String(workerResponse.error);
					}
					console.warn(
						workerNeedsCodecModule
							? '[TiffProcessor] Worker decode needs an external codec module:'
							: '[TiffProcessor] Worker decode failed, falling back to geotiff.js:',
						workerResponse?.error);
				}
			}

			if (!wasmResult && (!workerTiffFailed || workerNeedsCodecModule) && !this.decodeWorker?.canDecode('tiff')) {
				await this._ensureLocalWasm();
			}
			if (workerNeedsCodecModule) { await this._ensureLocalWasm(); }
			const useWasm = !wasmResult && (!workerTiffFailed || workerNeedsCodecModule) && this._wasmAvailable;
			console.log(`[TiffProcessor] Decode decision: worker=${!!wasmResult}, wasmAvailable=${this._wasmAvailable}, 24BitMode=${use24BitMode}, willUseWasm=${useWasm}`);

			// Local WASM decoding when the worker isn't available
			if (useWasm && localBuffer) {
				try {
					const decodeStart = performance.now();
					// Use a copy so a WASM failure/memory-growth cannot invalidate the
					// original buffer that the geotiff.js fallback path needs below.
					wasmResult = await this._wasmProcessor.decode(localBuffer.slice(0), pageIndex);
					const decodeTime = performance.now() - decodeStart;
					decodeInfo = { engine: 'wasm (main thread)', durationMs: decodeTime };
					console.log(`[TiffProcessor] WASM decode time: ${decodeTime.toFixed(2)}ms`);
					PerfTrace.mark('decode-wasm-local');
				} catch (wasmError) {
					this._noteLocalFailure(wasmError);
					wasmResult = null;
				}
			}

			loadSignal?.throwIfAborted();
			if (wasmResult) {
				try {
					if (this._rangedTiff) {
						const mask = await this._readMask(Number(wasmResult.pageIndex ?? pageIndex), null, loadSignal);
						if (mask) { wasmResult = hideMaskedPixels(wasmResult, mask); }
					}
					return await this._installDecoded(wasmResult, decodeInfo!, startTime, () => {
						this.pageIndex = Number(wasmResult.pageIndex ?? pageIndex);
						this.pageCount = this._rangedTiff?.chainLength ?? Math.max(1, Number(wasmResult.pageCount ?? 1));
						if (this._rangedTiff) {
							void this._releaseRangedBuffer(src, buffer.byteLength);
						} else {
							this.pageDirectory = parsePageDirectory(wasmResult.pageDirectoryJson);
							this._releaseSourceOfSingleImage();
						}
					});
				} catch (wasmError) {
					this._noteLocalFailure(wasmError);
					// Fall through to geotiff.js implementation below
				}
			}

			// Fallback to geotiff.js (or if WASM not available/failed)
			if (!localBuffer || localBuffer.byteLength === 0) {
				// The bytes were transferred to the worker. Reuse the immutable source
				// cache; refetch only if it was cleared (rare error path).
				if (this._sourceBufferSrc === src && this._sourceBuffer) {
					localBuffer = this._sourceBuffer.slice(0);
				} else {
					localBuffer = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'tiff');
				}
			}
			const decodeStart = performance.now();
			let tiff;
			try {
				const GeoTIFF = await loadGeoTiff();
				tiff = await GeoTIFF.fromArrayBuffer(localBuffer === this._sourceBuffer ? localBuffer.slice(0) : localBuffer);
			} catch (fallbackError) {
				throw new Error(this._lastWasmFailure
					? `${this._lastWasmFailure} (the geotiff.js fallback also failed: ${fallbackError instanceof Error ? fallbackError.message : fallbackError})`
					: String(fallbackError instanceof Error ? fallbackError.message : fallbackError));
			}
			const pageCount = Math.max(1, await tiff.getImageCount());
			loadSignal?.throwIfAborted();
			this.pageCount = pageCount;
			if (pageIndex < 0 || pageIndex >= this.pageCount) {
				throw new Error(`TIFF page index ${pageIndex} is out of range (page count: ${this.pageCount})`);
			}
			this.pageIndex = pageIndex;
			const image = await tiff.getImage(pageIndex);
			const firstImage = pageIndex === 0 ? image : await tiff.getImage(0);
			const parentIndex = overviewParent(this.pageDirectory, pageIndex);
			const fullImage = parentIndex === null ? image : await tiff.getImage(parentIndex);
			loadSignal?.throwIfAborted();
			const firstDescription = String(firstImage?.fileDirectory?.ImageDescription || '');
			this._setOmeXml(firstDescription);
			const sampleFormat = image.getSampleFormat();

			// Post format info to VS Code
			const width = image.getWidth();
			const height = image.getHeight();

			const fileDir = image.fileDirectory || {};
			const compression = fileDir.Compression || 'Unknown';
			const predictor = fileDir.Predictor;
			const photometricInterpretation = fileDir.PhotometricInterpretation;
			const planarConfig = fileDir.PlanarConfiguration;
			const layoutInfo = this._getTiffLayoutInfo(image);
			this._logTiffLayout(layoutInfo);

			// geotiff.js allocates the whole declared raster up front, so a damaged
			// header claiming 60000 x 60000 pixels would reserve gigabytes that the
			// page keeps. Nothing past the largest canvas could be shown anyway.
			if (!(width * height <= GEOTIFF_FALLBACK_MAX_PIXELS)) {
				throw new Error(`the TIFF declares ${width} x ${height} pixels, more than the fallback decoder can display`);
			}
			// geotiff.js zero-fills uncompressed strips that the file does not
			// hold, so a cut-off or damaged file would show invented pixels.
			const missing = missingUncompressedStripBytes(fileDir, width, height, localBuffer.byteLength);
			if (missing > 0) {
				throw new Error(`the TIFF image data ends early: ${missing} bytes of uncompressed strips are missing`);
			}

			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;

			const rasters = await image.readRasters({ signal: loadSignal });
			loadSignal?.throwIfAborted();
			const decodeTime = performance.now() - decodeStart;
			decodeInfo = {
				engine: use24BitMode ? 'geotiff.js (main thread, 24-bit mode)' : 'geotiff.js (main thread)',
				durationMs: decodeTime,
			};
			console.log(`[TiffProcessor] geotiff.js decode time: ${decodeTime.toFixed(2)}ms`);
			PerfTrace.mark('decode-geotiff');

			const samplesPerPixel = image.getSamplesPerPixel();
			const bitsPerSample = image.getBitsPerSample();

			// Choose the correct typed array based on sample format and bits per sample
			const ArrayCtor = pickTiffArrayCtor(sampleFormat, bitsPerSample);
			const data = displayRaster(ArrayCtor, rasters, width * height, samplesPerPixel);
			PerfTrace.mark('interleave-raw');

			this.projection = undefined;
			this.projectionNotice = '';
			// Store TIFF data for pixel inspection and re-rendering
			this.rawTiffData = {
				image: image,
				rasters: rasters,
				ifd: {
					width,
					height,
					t339: Array.isArray(sampleFormat) ? sampleFormat[0] : sampleFormat, // SampleFormat
					t277: samplesPerPixel, // SamplesPerPixel
					t284: 1, // PlanarConfiguration (chunky)
					t258: bitsPerSample, // BitsPerSample
					t262: photometricInterpretation,
					pageIndex: this.pageIndex,
					pageCount: this.pageCount
				},
				data: data
			};
			this._lastAllTags = buildTagsFromGeotiffImage(image, fullImage);
			this._setOmeXml(findOmeXmlInTags(this._lastAllTags));
			this.rawTiffData.ome = this.omeMetadata;
			this.rawTiffData.savedRange = this._savedRange(samplesPerPixel);
			this._gdalNodata = nodataForSamples(parseGdalNodata(this._lastAllTags), this.rawTiffData?.data);
			this._extraSamplesAreAlpha = parseExtraSamplesAreAlpha(this._lastAllTags);
			// geotiff.js exposes no NewSubfileType walk, so it cannot BUILD a page
			// directory — but a directory describes the FILE, not the decode
			// that produced it, and this path can be reached for one level of a
			// file whose other levels went through Rust. Clearing it there
			// turned the Level control into a page selector mid-session, which
			// is exactly the confusion the classification exists to prevent.
			// Any directory already read for this file is therefore kept; the
			// source check at the top of load clears it when the file
			// actually changes.
			this.gdalMetadata = parseGdalMetadata(this._lastAllTags);
			if (this.selectableBandCount > 1) { this._lastStatistics = null; }

			// Send format information to VS Code BEFORE rendering
			// This allows the extension to apply format-specific settings first
			if (this.vscode && this._isInitialLoad) {
				const formatType = this._formatType(sampleFormat, bitsPerSample, samplesPerPixel);
				this._pendingRenderData = { image, rasters };

				this.vscode.postMessage({
					type: 'formatInfo',
					value: {
						width: width,
						height: height,
						sampleFormat: sampleFormat,
						compression: compression,
						predictor: predictor,
						photometricInterpretation: photometricInterpretation,
						planarConfig: planarConfig,
						samplesPerPixel: image.getSamplesPerPixel(),
						bitsPerSample: image.getBitsPerSample(),
						...layoutInfo,
						formatType: formatType, // For per-format settings
						isInitialLoad: true, // Signal that this is the first load
						decodedWith: use24BitMode ? 'geotiff.js (24-bit mode)' : 'geotiff.js',
						pageIndex: this.pageIndex,
						pageCount: this.pageCount,
						...this._omeFormatInfo(), ...this._rangeInfo()
					}
				});

				// Return placeholder - actual rendering happens when settings update
				const placeholderImageData = new ImageData(1, 1);
				return { canvas, imageData: placeholderImageData, tiffData: this.rawTiffData, decodeInfo };
			}

			// Non-initial loads or if no vscode (render immediately)
			const imageData = await this.renderTiff(image, rasters);
			const totalTime = performance.now() - startTime;
			console.log(`[TiffProcessor] Total geotiff.js processing time: ${totalTime.toFixed(2)}ms`);
			return { canvas, imageData, tiffData: this.rawTiffData, decodeInfo };
		} catch (error) {
			// A newer open cancels this one; that is not a decoding problem.
			if ((error as { name?: string } | null)?.name === 'AbortError') throw error;
			console.error('Error processing TIFF:', error);
			const message = error instanceof Error ? error.message : String(error);
			if (this._lastWasmFailure && !(error instanceof DOMException) && !message.includes(this._lastWasmFailure)) {
				throw new Error(`${this._lastWasmFailure} (the geotiff.js fallback also failed: ${message})`, { cause: error });
			}
			throw error;
		}
	}

	/**
	 * Show an image the Rust decoder produced, from a local file or over HTTP:
	 * its samples, tags, placement and format information. `adopt` records which
	 * page of which file it is, once the samples have been accepted.
	 */
	private async _installDecoded(
		wasmResult: any,
		decodeInfo: { engine: string, durationMs: number },
		startTime: number,
		adopt: () => void,
	): Promise<{ canvas: HTMLCanvasElement, imageData: ImageData, tiffData: any, decodeInfo: { engine: string, durationMs: number } }> {
		adopt();
		this.projection = wasmResult.projection;
		this.projectionNotice = wasmResult.projectionNotice ?? '';
		// Convert WASM result to format compatible with existing code
		const width = wasmResult.width;
		const height = wasmResult.height;
		const samplesPerPixel = wasmResult.channels;
		const bitsPerSample = wasmResult.bitsPerSample;
		const sampleFormat = wasmResult.sampleFormat;

		// Per-channel rasters: the worker already deinterleaved them
		// off-thread; the local WASM path deinterleaves here.
		let rasters: Array<Float32Array | Uint16Array | Uint8Array>;
		if (isPackedTiffRgb(samplesPerPixel, wasmResult.photometricInterpretation, sampleFormat, bitsPerSample)
			&& (wasmResult.masked || wasmResult.data instanceof Uint8Array || wasmResult.data instanceof Uint16Array)) {
			// No duplicate channel buffers. The histogram, renderer and picker
			// all accept the same interleaved RGB or RGBA samples.
			rasters = [];
		} else if (wasmResult.rasters) {
			rasters = wasmResult.rasters;
		} else if (samplesPerPixel === 1) {
			rasters = [wasmResult.data];
		} else {
			rasters = [];
			const Carrier = wasmResult.data.constructor as
				{ new(length: number): Float32Array | Uint16Array | Uint8Array };
			// Deinterleave for compatibility with existing rendering code
			for (let c = 0; c < samplesPerPixel; c++) {
				const channel = new Carrier(width * height);
				for (let i = 0; i < width * height; i++) {
					channel[i] = wasmResult.data[i * samplesPerPixel + c];
				}
				rasters.push(channel);
			}
			PerfTrace.mark('deinterleave');
		}

		// Store interleaved data
		const data = wasmResult.data;

		// Use metadata from WASM (no need to parse again with geotiff.js!)
		const compression = wasmResult.compression;
		const predictor = wasmResult.predictor;
		const photometricInterpretation = wasmResult.photometricInterpretation;
		const planarConfig = wasmResult.planarConfiguration;
		// PhotometricInterpretation 32803 means the file declares itself
		// a CFA mosaic, so the debayer panel can offer itself. Most
		// machine-vision TIFFs are untagged grayscale, so a negative
		// here proves nothing -- the user picks the pattern manually.
		announceCfaDetection(isDeclaredCfa(photometricInterpretation));
		const layoutInfo = this._getTiffLayoutInfo(wasmResult);
		console.log(`[TiffProcessor] Using metadata from WASM: compression=${compression}, predictor=${predictor}`);
		this._logTiffLayout(layoutInfo);

		// Store TIFF data for pixel inspection and re-rendering
		// Create a minimal image-like object for compatibility
		const image = {
			getWidth: () => width,
			getHeight: () => height,
			getSamplesPerPixel: () => samplesPerPixel,
			getBitsPerSample: () => bitsPerSample,
			getSampleFormat: () => sampleFormat
		};

		this.rawTiffData = {
			image: image,
			rasters: rasters,
			ifd: {
				width,
				height,
				t339: sampleFormat,
				t277: samplesPerPixel,
				t284: 1, // Planar config (chunky)
				t258: bitsPerSample,
				t262: photometricInterpretation,
				pageIndex: this.pageIndex,
				pageCount: this.pageCount
			},
			data: data,
			// Stored samples the Float32 carrier rounds; see _storedSamplesAt.
			...(wasmResult.exactData ? { exactData: wasmResult.exactData } : {}),
			...(wasmResult.paletteIndex ? { paletteIndex: wasmResult.paletteIndex } : {}),
			...(wasmResult.mislabeledJpeg ? { mislabeledJpeg: true } : {}),
			...(wasmResult.masked ? { masked: true } : {}),
			...(wasmResult.progressiveRemote ? { progressiveRemote: true } : {}),
			...(wasmResult.incomplete ? { incomplete: wasmResult.incomplete } : {}),
		};
		if (Number.isFinite(wasmResult.min) && Number.isFinite(wasmResult.max)) {
			this._lastStatistics = { min: wasmResult.min, max: wasmResult.max };
			this._lastStatisticsRgb24Mode = false;
		}
		this._lastAllTags = parseAllTagsJson(wasmResult.allTagsJson);
		this._setOmeXml(wasmResult.omeXml || findOmeXmlInTags(this._lastAllTags),
			wasmResult.firstTagsJson ? parseAllTagsJson(wasmResult.firstTagsJson) : this._lastAllTags);
		this.geoReference = parseGeoReference((wasmResult as any).geoJson);
		this.rawTiffData.ome = this.omeMetadata;
		this.rawTiffData.savedRange = this._savedRange(samplesPerPixel);
		// The sentinel of a palette image is an index, and these are its colours.
		this._gdalNodata = this._showsPaletteColors(samplesPerPixel) ? undefined
			: nodataForSamples(parseGdalNodata(this._lastAllTags), this.rawTiffData?.data);
		this._extraSamplesAreAlpha = parseExtraSamplesAreAlpha(this._lastAllTags);
		this.gdalMetadata = parseGdalMetadata(this._lastAllTags);
		if (this.selectableBandCount > 1) { this._lastStatistics = null; }
		if (this._gdalNodata !== undefined && this._lastStatistics &&
			(this._lastStatistics.min === this._gdalNodata || this._lastStatistics.max === this._gdalNodata)) {
			// WASM's fast min/max scan doesn't know about GDAL_NODATA, so the
			// sentinel can end up reported as the image's min or max. Drop the
			// cached stats so renderTiffWithSettings recomputes them below with
			// the nodata value excluded.
			this._lastStatistics = null;
		}

		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		// Send format information to VS Code
		if (this.vscode && this._isInitialLoad) {
			const formatType = this._formatType(sampleFormat, bitsPerSample, samplesPerPixel);
			this._pendingRenderData = { image, rasters, progressiveRemote: wasmResult.progressiveRemote };
			reportIncompleteImage(this.vscode, wasmResult.incomplete);

			this.vscode.postMessage({
				type: 'formatInfo',
				value: {
					width,
					height,
					sampleFormat,
					compression,
					predictor,
					photometricInterpretation,
					planarConfig,
					samplesPerPixel,
					bitsPerSample,
					...layoutInfo,
					formatType,
					isInitialLoad: true,
					decodedWith: wasmResult.decodedWith || 'wasm',
					pageIndex: this.pageIndex,
					pageCount: this.pageCount,
					...this._omeFormatInfo(), ...this._rangeInfo()
				}
			});

			return { canvas, imageData: new ImageData(1, 1), tiffData: this.rawTiffData, decodeInfo };
		}

		if (wasmResult.progressiveRemote) {
			// The canvas waits for its first block; no empty RGBA copy of it.
			this._isInitialLoad = false;
			return { canvas, imageData: new ImageData(1, 1), tiffData: this.rawTiffData, decodeInfo };
		}
		const imageData = await this.renderTiff(image, rasters);
		const totalTime = performance.now() - startTime;
		console.log(`[TiffProcessor] Total WASM processing time: ${totalTime.toFixed(2)}ms`);
		return { canvas, imageData, tiffData: this.rawTiffData, decodeInfo };
	}

	/** Open a TIFF over HTTP ranges: its directories, never the whole file. */
	private async _openRemote(url: string, signal?: AbortSignal): Promise<void> {
		this.displayBand = 0;
		this.displayRgbBands = null;
		this._clearRegionSampleCache();
		await this._closeRanged();
		const wasm = getWasmModuleSync() || await getWasmModule();
		signal?.throwIfAborted();
		if (!wasm) { throw new Error('The TIFF decoder could not start'); }
		prewarmStripPool();
		void this.decodeWorker?.start();
		const bytes = new TiffRangeSource(url, signal);
		const initial = takeRemoteHeader(url);
		if (initial) { bytes.seedHeader(initial); }
		try {
			const tiff = await RangedTiff.open(bytes, wasm, signal);
			signal?.throwIfAborted();
			this._adoptRanged(tiff, url, true);
		} catch (error) {
			await bytes.close();
			throw error;
		}
		this.omeMetadata = null;
		this.omeBinaryOnly = null;
		this.omeXml = null;
		this._imageJRanges = [];
		this._rangeChoice = '';
		this._showsMasked = false;
		PerfTrace.note('tiff-byte-source', 'HTTP Range');
	}

	/** Show an image of a local file by its own blocks, or null to decode the whole file instead. */
	private async _tryRanged(pageIndex: number, levelHint: TiffLevelHint | undefined, startTime: number) {
		try {
			return await this._loadRanged(pageIndex, levelHint, startTime);
		} catch (error) {
			if ((error as any)?.name === 'AbortError') { throw error; }
			this.loadSignal?.throwIfAborted();
			if (error instanceof TiffRasterReadError) { throw error; }
			// The whole file has no more bytes than its parts, but its decoder can
			// show an image that is not all there. Too much to try for a huge file.
			if (/ends early/.test(String((error as any)?.message))
				&& !((this._rangedTiff?.fileSize ?? Infinity) <= PARTIAL_IMAGE_MAX_BYTES)) { throw error; }
			console.warn('[TiffProcessor] The page cannot be read by its blocks, reading the whole file:', error);
			this._lastWasmFailure = error instanceof Error ? error.message : String(error);
			await this._closeRanged();
			return null;
		}
	}

	/**
	 * Show a page or level of the file in `_rangedTiff`: its blocks are read
	 * and given to the same decoders as a small TIFF of their own.
	 */
	private async _loadRanged(
		pageIndex: number,
		levelHint: TiffLevelHint | undefined,
		startTime: number,
	): Promise<{ canvas: HTMLCanvasElement, imageData: ImageData, tiffData: any, decodeInfo: { engine: string, durationMs: number } }> {
		const signal = this.loadSignal;
		const tiff = this._rangedTiff!;
		const remote = this._rangedRemotely;
		tiff.setLoadSignal(signal);
		const canDisplay = (width: number, height: number) => !levelHint
			|| (width <= levelHint.maxAxis && height <= levelHint.maxAxis
				&& width * height <= levelHint.maxArea
				&& width * height * 4 <= levelHint.maxBytes);
		if (levelHint) {
			const chosen = remote
				? chooseRemoteOpenLevel(this.pageDirectory, pageIndex, levelHint.displayWidth, canDisplay, levelHint.pixelBudget)
				: chooseOpenLevel(this.pageDirectory, pageIndex, levelHint.displayWidth, canDisplay, 1, levelHint.pixelBudget);
			if (chosen && chosen.index !== pageIndex) {
				PerfTrace.note('tiff-open-level', `1/${chosen.reduction} ${chosen.width}x${chosen.height}`);
				pageIndex = chosen.index;
			}
		}
		const page = this.pageDirectory[pageIndex];
		if (!page) {
			throw new Error(`TIFF page index ${pageIndex} is out of range (page count: ${tiff.chainLength})`);
		}

		const decodeStart = performance.now();
		// A very large lowest overview is not a useful atomic unit. Mount its
		// correctly sized canvas from metadata and let the view request its stored
		// blocks. Ordinary remote TIFFs keep the existing whole-image fast path.
		const progressiveRemote = !!levelHint && (remote
			? page.width * page.height > levelHint.pixelBudget : !canDisplay(page.width, page.height));
		// A stack's OME description stands on its first page.
		const describesItself = pageIndex === 0 || page.parent === 0;
		const [metadata, first, pixels, mask] = await Promise.all([
			tiff.metadata(pageIndex, signal),
			describesItself ? null : tiff.metadata(0, signal),
			progressiveRemote ? null : this._decodeRangedPage(tiff, pageIndex, signal),
			progressiveRemote ? null : this._readMask(pageIndex, null, signal),
		]);
		signal?.throwIfAborted();
		const decoded = pixels && mask ? hideMaskedPixels(pixels, mask) : pixels;
		let result = {
			...(decoded ?? await this._describeProgressivePage(tiff, page, metadata.allTagsJson, signal)),
			allTagsJson: metadata.allTagsJson,
			omeXml: (first ?? metadata).omeXml,
			firstTagsJson: first?.allTagsJson,
			geoJson: metadata.geoJson,
			progressiveRemote,
		};
		PerfTrace.mark('decode-tiff-ranges');
		if (this.projection && !remote && !progressiveRemote) {
			// The stack's axes stand in the description, which a restored tab has not read yet.
			this.pageCount = tiff.chainLength;
			if (!this.omeMetadata) {
				this._lastAllTags = parseAllTagsJson(result.allTagsJson);
				this._setOmeXml(result.omeXml || findOmeXmlInTags(this._lastAllTags), first ? parseAllTagsJson(first.allTagsJson) : this._lastAllTags);
			}
			result = await this._projectPage(result, pageIndex, (done, total) => this.onProjectionProgress?.(done, total), signal);
		}
		signal?.throwIfAborted();
		result.decodedWith = `${result.decodedWith || 'wasm'}${remote ? ' (HTTP ranges)' : ''}`;
		return this._installDecoded(result, { engine: result.decodedWith, durationMs: performance.now() - decodeStart }, startTime, () => {
			this.pageIndex = pageIndex;
			this.pageCount = tiff.chainLength;
			this._lastStatistics = null;
		});
	}

	/** Channels and sample type of a page whose blocks are read later, one view at a time. */
	private async _describeProgressivePage(tiff: RangedTiff, page: TiffPageEntry, allTagsJson: string, signal?: AbortSignal): Promise<any> {
		const tags = parseAllTagsJson(allTagsJson);
		const number = (id: number, missing: number) => {
			const value = /\d+/.exec(tags.find(tag => tag.tag === id)?.value ?? '');
			return value ? Number(value[0]) : missing;
		};
		const photometric = number(262, 1);
		let layout = { channels: page.samplesPerPixel, bitsPerSample: number(258, 1), sampleFormat: number(339, 1), photometricInterpretation: photometric };
		// Palettes, YCbCr, CMYK and packed bits decode to another layout than the
		// tags name, so ask the decoder about one block.
		if (photometric > 2 || layout.bitsPerSample < 8) {
			const { bitsPerSample, channels, sampleFormat, photometricInterpretation } =
				await this._decodeTiffPart(await tiff.read(page.index, { x: 0, y: 0, width: 1, height: 1 }, signal), signal);
			layout = { channels, bitsPerSample, sampleFormat, photometricInterpretation };
		}
		const tiled = tags.some(tag => tag.tag === 322);
		const ArrayCtor = pickTiffArrayCtor(layout.sampleFormat, layout.bitsPerSample);
		return {
			...layout,
			width: page.width, height: page.height,
			data: new ArrayCtor(0), rasters: [],
			compression: number(259, 1), predictor: number(317, 1), planarConfiguration: number(284, 1),
			...(tiled ? { tileWidth: page.blockWidth, tileLength: page.blockHeight } : { rowsPerStrip: page.blockHeight }),
		};
	}

	/** Decode a whole page; geotiff.js reads a remote one that the Rust decoder refuses. */
	private async _decodeRangedPage(tiff: RangedTiff, pageIndex: number, signal?: AbortSignal): Promise<any> {
		try {
			const source = await tiff.prepare(pageIndex, null, signal);
			if (source.direct && !this._rangedRemotely) {
				const result = await decodeDirectPage(source.direct, getWasmModuleSync());
				signal?.throwIfAborted();
				if (result) { return 'workers' in result ? fromStripPool(result, true) : result; }
			}
			return await this._decodeTiffPart(await source.assemble(), signal);
		} catch (error) {
			signal?.throwIfAborted();
			// geotiff.js numbers only the main chain, and cannot supply missing bytes.
			const reason = error instanceof Error ? error.message : String(error);
			if (!this._rangedRemotely || pageIndex >= tiff.chainLength || /ends early|TIFF request failed|byte ranges/.test(reason)) { throw error; }
			console.warn('[TiffProcessor] Remote TIFF needs geotiff.js:', error);
			try {
				const fallback = await openGeotiffFallback(this._rangedSrc!, await loadGeoTiff(), signal);
				const image = await fallback.getImage(pageIndex);
				const width = image.getWidth(), height = image.getHeight(), channels = image.getSamplesPerPixel();
				if (!(width * height <= GEOTIFF_FALLBACK_MAX_PIXELS)) { throw error; }
				const rasters = await image.readRasters({ signal });
				const format = image.getSampleFormat();
				const sampleFormat = Number(Array.isArray(format) ? format[0] : format);
				const bitsPerSample = image.getBitsPerSample();
				return {
					width, height, channels, bitsPerSample, sampleFormat,
					rasters: Array.from(rasters),
					data: displayRaster(pickTiffArrayCtor(sampleFormat, bitsPerSample), rasters, width * height, channels),
					compression: image.fileDirectory.Compression,
					predictor: image.fileDirectory.Predictor,
					photometricInterpretation: image.fileDirectory.PhotometricInterpretation,
					planarConfiguration: image.fileDirectory.PlanarConfiguration,
					...this._getTiffLayoutInfo(image),
					decodedWith: 'geotiff.js',
				};
			} catch (fallbackError) {
				signal?.throwIfAborted();
				if (fallbackError === error) { throw error; }
				throw new Error(`${reason} (the geotiff.js fallback also failed: ${fallbackError instanceof Error ? fallbackError.message : fallbackError})`, { cause: error });
			}
		}
	}

	/** Decode blocks that arrived as a TIFF of their own, off the UI thread where possible. */
	private async _decodeTiffPart(part: TiffPart, signal?: AbortSignal): Promise<any> {
		const wasm = getWasmModuleSync() || await getWasmModule();
		let decoded: any = null;
		try {
			decoded = await decodeTiffPageStrips(part.bytes.buffer, part.header ?? part.bytes, wasm, 0);
			if (decoded && 'workers' in decoded) {
				decoded = fromStripPool(decoded, false);
			}
		} catch (error) {
			signal?.throwIfAborted();
			console.warn('[TiffProcessor] Strip pool could not decode the blocks:', error);
		}
		signal?.throwIfAborted();
		let buffer = part.bytes.buffer;
		let reason = '';
		if (!decoded && this.decodeWorker) {
			await this.decodeWorker.whenBooting?.();
			const response = this.decodeWorker.canDecode('tiff') ? await this.decodeWorker.decode('tiff', buffer, { pageIndex: 0 }) : null;
			signal?.throwIfAborted();
			if (response?.ok) {
				decoded = response.result;
			} else if (response) {
				reason = String(response.error);
				if (response.buffer?.byteLength) { buffer = response.buffer; }
				// Only a missing codec is worth another try on this thread.
				if (!/\[external-codec:/.test(reason) || !buffer.byteLength) { throw new Error(reason); }
			}
		}
		if (!decoded) {
			if (!await this._ensureLocalWasm()) { throw new Error(reason || 'The TIFF decoder could not start'); }
			decoded = await this._wasmProcessor.decode(buffer, 0);
			signal?.throwIfAborted();
		}
		return decoded;
	}

	_omeFormatInfo(): Record<string, any> {
		const ome = this.omeMetadata;
		if (!ome) { return {}; }
		return {
			isOmeTiff: true,
			formatLabel: 'OME-TIFF',
			omeSizeC: ome.planeSizeC,
			omeSizeZ: ome.sizeZ,
			omeSizeT: ome.sizeT,
			dimensionOrder: ome.dimensionOrder,
			channelNames: ome.channels.map(channel => channel.name),
			physicalSizeX: ome.physicalSizeX,
			physicalSizeXUnit: ome.physicalSizeXUnit,
			physicalSizeY: ome.physicalSizeY,
			physicalSizeYUnit: ome.physicalSizeYUnit,
			physicalSizeZ: ome.physicalSizeZ,
			physicalSizeZUnit: ome.physicalSizeZUnit,
		};
	}

	/**
	 * Render TIFF data to ImageData with current settings
	 * @param image - GeoTIFF image object
	 * @param rasters - Raster data
	 */
	async renderTiffWithSettings(image: any, rasters: any, renderOptions: DeferredRenderOptions = {}): Promise<ImageData> {
		this._lastRenderHistogram = null;
		this._lastRenderUsedWebGL = false;
		const settings = this.settingsManager.settings;
		const width = image.getWidth();
		const height = image.getHeight();
		const sampleFormat = image.getSampleFormat();
		const bitsPerSample = image.getBitsPerSample();
		const bandCount = this.selectableBandCount;
		const selectedBand = bandCount > 1
			? Math.min(bandCount - 1, Math.max(0, this.displayBand))
			: 0;
		// Rasters are already planar. Selecting a scientific band is therefore a
		// zero-copy view of one decoded plane; the original multi-band buffer stays
		// intact for the picker, measurement tools, and another band switch.
		const rastersCopy = bandCount > 1 && this.displayRgbBands
			? this.displayRgbBands.map(band => rasters[band])
			: bandCount > 1 && rasters?.[selectedBand]
			? [rasters[selectedBand]]
			: rasters;
		const renderSampleFormat = bandCount > 1 && Array.isArray(sampleFormat)
			? (sampleFormat[selectedBand] ?? sampleFormat[0])
			: sampleFormat;
		PerfTrace.mark('raster-copy-skipped');
		const packedRgb = rastersCopy.length === 0 ? this.rawTiffData?.data : undefined;
		const channels = packedRgb ? image.getSamplesPerPixel() : rastersCopy.length;

		const showNorm = Array.isArray(renderSampleFormat) ? renderSampleFormat.includes(3) : renderSampleFormat === 3;
		// Signed integer samples and wide (>16-bit) unsigned integer samples are
		// both carried in a Float32Array (see tiffNeedsFloatCarrier/pickTiffArrayCtor)
		// — an unsigned Uint16/Uint8 carrier can't represent negative values, and
		// there's no unsigned carrier wider than Uint16Array in use here — so they
		// route through the same float rendering path as true IEEE float data.
		let isFloat = showNorm || tiffNeedsFloatCarrier(renderSampleFormat, bitsPerSample);

		// Integer samples can still arrive in a Float32Array carrier — geotiff.js
		// hands back floats, and signed/wide integers need one (see
		// tiffNeedsFloatCarrier) — and such a carrier CAN hold Infinity. When it
		// does, rendering must take the float path so nanColor applies. But when
		// every plane is a genuine integer typed array, no element can be
		// non-finite, so the scan is guaranteed to find nothing: skip it rather
		// than walk every sample (54ms on a 5120x5120 RGB8 image).
		const allIntegerCarriers = !!packedRgb || this.rawTiffData?.masked || rastersCopy.length > 0 && rastersCopy.every(
			(plane: any) => ArrayBuffer.isView(plane)
				&& !(plane instanceof Float32Array)
				&& !(plane instanceof Float64Array));
		if (!isFloat && allIntegerCarriers) {
			PerfTrace.mark('finite-scan-skipped');
		} else if (!isFloat) {
			outer:
			for (let i = 0; i < rastersCopy.length; i++) {
				for (let j = 0; j < rastersCopy[i].length; j++) {
					if (!Number.isFinite(rastersCopy[i][j])) {
						isFloat = true;
						break outer;
					}
				}
			}
			PerfTrace.mark('finite-scan');
		}

		// Calculate stats if needed (for auto-normalize or just to have them)
		const currentRgb24Mode = !!settings.rgbAs24BitGrayscale && channels >= 3;
		// Invalidate cached stats if rgb24 mode changed (stats are computed differently per mode)
		if (this._lastStatisticsRgb24Mode !== currentRgb24Mode) {
			this._lastStatistics = null;
		}
		let stats: Stats | null = this._lastStatistics;
		// GDAL_NODATA sentinel (e.g. -32768), if the file declares one — excluded
		// from auto-normalize stats below so it can't drag the visible range down
		// to a value that never actually appears in the rendered image.
		const nodata = this._gdalNodata;

		if (!stats && NormalizationHelper.needsStats(settings)) {
			if (currentRgb24Mode && channels >= 3) {
				const sixteenBit = bitsPerSample > 8;
				let min = Infinity, max = -Infinity;
				for (let i = 0; i < width * height; i++) {
					const r = packedRgb ? packedRgb[channels * i] : rastersCopy[0][i];
					const g = packedRgb ? packedRgb[channels * i + 1] : rastersCopy[1][i];
					const b = packedRgb ? packedRgb[channels * i + 2] : rastersCopy[2][i];
					if (r === nodata || g === nodata || b === nodata ||
						!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) { continue; }
					const combined = isFloat ? packFloatRgb24(r, g, b) : packRgb24(r, g, b, sixteenBit);
					if (combined < min) { min = combined; }
					if (combined > max) { max = combined; }
				}
				stats = { min, max };
			} else if (packedRgb && channels === 4) {
				stats = rgbaRange(packedRgb, nodata, getWasmModuleSync()?.tiff_rgba_range);
			} else if (packedRgb) {
				stats = finiteRange(packedRgb, nodata, getWasmModuleSync()?.scalarRange);
			} else {
				// Gray+alpha and RGBA exclude alpha from normalization.
				const scanChannels = channels === 2 ? 1 : Math.min(channels, 3);
				const planeRanges = [];
				for (let i = 0; i < scanChannels; i++) {
					planeRanges.push(finiteRange(rastersCopy[i], nodata, getWasmModuleSync()?.scalarRange));
				}
				stats = mergeRanges(planeRanges);
			}

			this._lastStatistics = stats;
			this._lastStatisticsRgb24Mode = currentRgb24Mode;
			PerfTrace.mark('stats');
		}

		// A range the file was saved with stands in for the minimum and maximum
		// in Auto mode (auto-ranges.ts); 24-bit values are not its samples.
		const offered = this._suggestedRange();
		const suggested = currentRgb24Mode && offered?.label !== KEPT_RANGE ? null : offered;
		stats = suggested?.range ?? stats;
		if (NormalizationHelper.needsStats(settings)) { this.heldRange.drawn(stats); }

		// Send stats to VS Code
		if (this.vscode && stats) {
			this.vscode.postMessage({ type: 'stats', value: { ...stats, ...(suggested ? { label: suggested.label } : {}) } });
		}

		const nanColor = this._getNanColor(settings);

		// Reuse the interleaved samples unless the display selects different bands.

		let interleavedData: Float32Array | Uint16Array | Uint8Array;
		const len = width * height;
		const storedData = bandCount > 1 ? rastersCopy[0] : this.rawTiffData?.data;
		// Unsigned integer carriers use Uint16Array for any bit depth above 8 (not
		// just exactly 16) so 9-15 bit samples (e.g. 12-bit) don't truncate — see
		// pickTiffArrayCtor.
		const canUseStoredInterleaved =
			storedData &&
			storedData.length === len * channels &&
			(isFloat || this.rawTiffData?.masked
				? storedData instanceof Float32Array
				: (bitsPerSample > 8
					? storedData instanceof Uint16Array
					: (storedData instanceof Uint8Array || storedData instanceof Uint8ClampedArray)));

		if (canUseStoredInterleaved) {
			interleavedData = storedData;
			PerfTrace.mark('interleave-skipped');
		} else {
			if (isFloat || this.rawTiffData?.masked) {
				interleavedData = new Float32Array(len * channels);
			} else if (bitsPerSample > 8) {
				interleavedData = new Uint16Array(len * channels);
			} else {
				interleavedData = new Uint8Array(len * channels);
			}

			// Interleave
			if (channels === 1) {
				interleavedData.set(rastersCopy[0]);
			} else {
				for (let i = 0; i < len; i++) {
					for (let c = 0; c < channels; c++) {
						interleavedData[i * channels + c] = rastersCopy[c][i];
					}
				}
			}
			PerfTrace.mark('interleave');
		}

		// The numeric domain comes from the tags. A Float32Array can also
		// carry signed integers or wide unsigned samples.
		const typeMin = currentRgb24Mode ? 0 : tiffTypeMin(renderSampleFormat, bitsPerSample);
		const typeMax = currentRgb24Mode ? 0xffffff : tiffTypeMax(renderSampleFormat, bitsPerSample);
		const floatSamples = showNorm || (isFloat && !tiffNeedsFloatCarrier(renderSampleFormat, bitsPerSample));

		const inverted = this.paintsInverted();
		const pivot = typeMin + typeMax;
		const display = inverted ? mirrorDisplay({ settings, stats, isFloat: showNorm, pivot }) : { settings, stats };
		// The shader mirrors one channel by itself.
		const shaderMirrors = inverted && channels === 1;
		if (inverted && !shaderMirrors) { interleavedData = mirrorSamples(interleavedData, channels, pivot); }
		// A render-time histogram would count the mirrored values.
		const collectHistogram = renderOptions.collectHistogram === true && !inverted;

		const options: RenderOptions = {
			nanColor: nanColor,
			rgbAs24BitGrayscale: settings.rgbAs24BitGrayscale,
			uint16Samples: !!this.rawTiffData?.masked && !isFloat && bitsPerSample > 8,
			typeMin, typeMax,
			collectHistogram,
			extraSamplesAreAlpha: bandCount > 1 ? false : this._extraSamplesAreAlpha,
			nodataValue: inverted && this._gdalNodata !== undefined ? pivot - this._gdalNodata : this._gdalNodata
		};

		const targetCanvas = renderOptions.targetCanvas;
		if (targetCanvas && this._webglRenderer.canRender({
			data: interleavedData,
			width,
			height,
			channels,
			isFloat: floatSamples,
			settings: display.settings,
			collectHistogram
		})) {
			const rendered = this._webglRenderer.render(targetCanvas, {
				data: interleavedData as Float32Array,
				width,
				height,
				// Must be forwarded: _getTextureFormat treats a MISSING isFloat as
				// float (`isFloat !== false`), so omitting it gave integer data an
				// r32f texture, failed the upload and silently fell back to the CPU
				// renderer -- ~190ms on a 5120x5120 uint16 image.
				isFloat: floatSamples,
				min: (display.stats && Number.isFinite(display.stats.min)) ? display.stats.min : typeMin,
				max: (display.stats && Number.isFinite(display.stats.max)) ? display.stats.max : typeMax,
				typeMin, typeMax,
				alphaMax: channels === 4 && options.extraSamplesAreAlpha !== false ? typeMax : undefined,
				settings: display.settings,
				nanColor,
				// Same rule as the CPU path: a nodata sentinel is absence, not a
				// dark measurement. Without this the GPU and CPU renderers would
				// disagree on the same file.
				nodataValue: shaderMirrors ? this._gdalNodata : options.nodataValue,
				mirrorPivot: shaderMirrors ? pivot : undefined,
				channels
			});
			if (rendered) {
				this._lastRenderUsedWebGL = true;
				this._lastRenderHistogram = null;
				return renderOptions.placeholderImageData || new ImageData(1, 1);
			}
		}

		const painted = shaderMirrors ? mirrorSamples(interleavedData, channels, pivot) : interleavedData;
		if (shaderMirrors) { PerfTrace.mark('white-is-zero'); }
		// Avoid a full temporary RGBA allocation on large CPU fallbacks.
		// Callers that need the ImageData itself still get a complete frame.
		if (renderOptions.deferBands && width * height >= 16 * 1024 * 1024) {
			const bands = ImageRenderer.canvasBands(painted, width, height, channels, floatSamples,
				display.stats || { min: 0, max: 1 }, display.settings, options);
			if (bands) {
				renderOptions.deferBands(bands);
				return renderOptions.placeholderImageData || new ImageData(1, 1);
			}
		}
		const imageData = ImageRenderer.render(
			painted,
			width,
			height,
			channels,
			floatSamples,
			display.stats || { min: 0, max: 1 },
			display.settings,
			options
		);
		this._lastRenderHistogram = options.renderHistogramResult || null;
		return imageData;
	}

	/** The stored samples in a rectangle of the full page, for measuring. */
	async readFullRegion(rect: { x: number, y: number, width: number, height: number }): Promise<{ width: number, height: number, channels: number, data?: Float32Array | TiffExactSamples, planar?: ArrayLike<number>[] } | null> {
		const region = await this._decodeRegionRaw(pageOwningIfd(this.pageDirectory, this.pageIndex), rect);
		if (!region?.data?.length) { return null; }
		const { width, height, channels, sourceRasters } = region;
		const data = region.exactData ?? region.data;
		return sourceRasters?.length === channels ? { width, height, channels, planar: sourceRasters } : { width, height, channels, data };
	}

	/** Exact full-resolution value for a stable pyramid-scene coordinate. */
	async readFullResolutionPixel(x: number, y: number): Promise<string | null> {
		const current = this.pageDirectory.find(entry => entry.index === this.pageIndex);
		const page = current?.parent ?? this.pageIndex;
		const storedX = Math.floor(x);
		const storedY = Math.floor(y);
		const full = this.pageDirectory.find(entry => entry.index === page);
		if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 ||
			(full && (storedX >= full.width || storedY >= full.height))) { return null; }
		const generation = this._regionSourceGeneration;
		const cached = this.readCachedFullResolutionPixel(storedX, storedY);
		if (cached !== null) { return cached; }
		try {
			// TIFF decoders pay for an entire stored block even when asked for one
			// pixel. Keep that work: one first read can then serve every following
			// mouse position in the same tile synchronously. Very wide strips stay
			// on the 1x1 path so inspection cannot allocate an enormous band.
			const blockWidth = Math.max(1, Number(full?.blockWidth || 1));
			const blockHeight = Math.max(1, Number(full?.blockHeight || 1));
			const cacheWholeBlock = blockWidth * blockHeight * Math.max(1, Number(full?.samplesPerPixel || 1)) <= 2_000_000;
			const rect = cacheWholeBlock ? {
				x: Math.floor(storedX / blockWidth) * blockWidth,
				y: Math.floor(storedY / blockHeight) * blockHeight,
				width: Math.min(blockWidth, Math.max(1, Number(full?.width || storedX + 1) - Math.floor(storedX / blockWidth) * blockWidth)),
				height: Math.min(blockHeight, Math.max(1, Number(full?.height || storedY + 1) - Math.floor(storedY / blockHeight) * blockHeight)),
			} : { x: storedX, y: storedY, width: 1, height: 1 };
			const region = await this._decodeRegionRaw(page, rect);
			if (generation !== this._regionSourceGeneration || !region?.data?.length) { return null; }
			this._cacheRegionSamples(page, rect.x, rect.y, region);
			const retained = this.readCachedFullResolutionPixel(storedX, storedY);
			if (retained !== null) { return retained; }
			// A block too large for the cache still has a precise pixel offset.
			const offset = ((storedY - rect.y) * region.width + storedX - rect.x) * region.channels;
			const samples = Array.from<number>((region.exactData ?? region.data).subarray(offset, offset + region.channels));
			if (samples.length !== region.channels) { return null; }
			const declared = this._formatDeclaredSamples(samples, region.sampleFormat, region.bitsPerSample);
			if (declared !== null) { return declared; }
			const sampleFormat = Number(region.sampleFormat ?? this.rawTiffData?.ifd?.t339);
			return this._withPaletteIndex(region.paletteIndex?.[offset / region.channels],
				samples.map(value => formatStoredSample(value, sampleFormat, region.bitsPerSample)).join(' '));
		} catch {
			return null;
		}
	}

	/**
	 * Generated-preview strips use the bounded detail pool. Other region work
	 * is serialized through one worker, retaining its source for later requests.
	 */
	private async _decodeRegionRaw(
		pageIndex: number,
		rect: { x: number, y: number, width: number, height: number },
		signal?: AbortSignal,
		faxReduction = 0,
	): Promise<any | null> {
		if (this._rangedTiff && this._rangedSrc) {
			const source = this._rangedTiff;
			const result = await this._decodeRangedRegion(pageIndex, rect, signal);
			return source === this._rangedTiff && !signal?.aborted ? result : null;
		}
		if (this._scalarLayout && pageIndex === 0) {
			const layout = this._scalarLayout;
			const result = await readFileRegion(layout, rect, signal);
			return layout === this._scalarLayout && !signal?.aborted ? result : null;
		}
		if (this._rawFileToken && pageIndex === 0) {
			const token = this._rawFileToken;
			if (this._fileStrips) {
				const { head, size } = this._fileStrips;
				const wasm = getWasmModuleSync() || await getWasmModule();
				const part = await tryParallelTiffDetail(head, wasm, rect, signal, {
					size, read: () => readPushedBytes(token, rect, signal),
				});
				return token === this._rawFileToken && !signal?.aborted ? part : null;
			}
			const bitsPerSample = this.rawTiffData?.ifd?.t258 ?? 32;
			const channels = this.rawTiffData?.ifd?.t277 ?? 1;
			const data = await readPushedRegion(token, rect, signal, bitsPerSample, channels);
			if (!data || signal?.aborted || token !== this._rawFileToken) { return null; }
			return { width: rect.width, height: rect.height, data, channels, bitsPerSample, sampleFormat: bitsPerSample === 32 ? 3 : 1 };
		}
		const requestedBuffer = this._sourceBuffer;
		const requestedGeneration = this._regionSourceGeneration;
		if (requestedBuffer && !faxReduction && pageIndex === 0 && this.hasGeneratedPreview && !signal?.aborted) {
			const wasm = getWasmModuleSync() || await getWasmModule();
			const parallel = await tryParallelTiffDetail(requestedBuffer, wasm, rect, signal);
			if (signal?.aborted || requestedGeneration !== this._regionSourceGeneration
				|| requestedBuffer !== this._sourceBuffer) { return null; }
			if (parallel) { return parallel; }
		}
		let resolveResult: (value: any | null) => void = () => {};
		const result = new Promise<any | null>(resolve => { resolveResult = resolve; });
		this._regionDecodeQueue = this._regionDecodeQueue.then(async () => {
			const buffer = requestedBuffer;
			if (signal?.aborted || !buffer || requestedGeneration !== this._regionSourceGeneration
				|| buffer !== this._sourceBuffer) {
				resolveResult(null);
				return;
			}
			const sourceKey = `${this._sourceBufferSrc || 'tiff'}#regions-${this._regionSourceGeneration}`;

			if (this.decodeWorker && !this.decodeWorker.canDecode('tiff-region')) {
				await Promise.race([
					this.decodeWorker.start(),
					new Promise(resolve => setTimeout(resolve, 750)),
				]);
			}
			if (signal?.aborted || requestedGeneration !== this._regionSourceGeneration) {
				resolveResult(null);
				return;
			}
			if (this.decodeWorker?.canDecode('tiff-region')) {
				const request = async (includeSource: boolean) => this.decodeWorker!.decode(
					'tiff-region',
					includeSource ? buffer.slice(0) : new ArrayBuffer(0),
					{ pageIndex, rect, sourceCacheKey: sourceKey, faxReduction },
				);
				let response = await request(!this._regionWorkerPrimed);
				// A worker can have restarted, or its single source cache can have
				// been replaced by another format between requests.
				if (!response?.ok && this._regionWorkerPrimed) {
					this._regionWorkerPrimed = false;
					response = await request(true);
				}
				if (response?.ok) {
					this._regionWorkerPrimed = true;
					resolveResult(response.result);
					return;
				}
			}

			// Compatibility fallback for webviews where workers cannot start.
			try {
				const wasm = getWasmModuleSync() || await getWasmModule();
				if (!wasm || typeof wasm.decode_tiff_region !== 'function') {
					resolveResult(null);
					return;
				}
				if (faxReduction) {
					const decoder = new wasm.TiffRegionDecoder(new Uint8Array(buffer));
					try { resolveResult(decodeFaxDisplay(decoder, pageIndex, rect, faxReduction)); }
					finally { decoder.free(); }
					return;
				}
				const region = wasm.decode_tiff_region(
					new Uint8Array(buffer), pageIndex, rect.x, rect.y, rect.width, rect.height);
				resolveResult(takeTiffRegion(region));
			} catch {
				resolveResult(null);
			}
		}).catch(() => { resolveResult(null); });
		return result;
	}

	/** Read and decode only the remote blocks intersecting one rectangle. */
	private async _decodeRangedRegion(
		pageIndex: number,
		rect: { x: number, y: number, width: number, height: number },
		signal?: AbortSignal,
	): Promise<any | null> {
		try {
			const tiff = this._rangedTiff!;
			const page = this.pageDirectory[pageIndex];
			const x = Math.max(0, Math.min(Math.floor(rect.x), page.width - 1));
			const y = Math.max(0, Math.min(Math.floor(rect.y), page.height - 1));
			const width = Math.max(1, Math.min(Math.ceil(rect.width), page.width - x));
			const height = Math.max(1, Math.min(Math.ceil(rect.height), page.height - y));
			if (signal?.aborted) { return null; }
			const retained = this._regionSampleCache.get(`${pageIndex}:${x}:${y}:${width}:${height}`);
			let planes = retained?.planes;
			let paletteIndex = retained?.paletteIndex;
			let bitsPerSample = Number(retained?.bitsPerSample);
			let sampleFormat = Number(retained?.sampleFormat);
			if (!planes) {
				const reading = this._readMask(pageIndex, { x, y, width, height }, signal || this.loadSignal);
				// Awaited below; a failure of the picture itself comes first.
				reading.catch((): void => undefined);
				const part = await tiff.read(pageIndex, { x, y, width, height }, signal || this.loadSignal);
				const decoded = await this._decodeTiffPart(part, signal || this.loadSignal);
				if (decoded.width !== part.width || decoded.height !== part.height) { throw new Error('TIFF region has an unexpected size'); }
				bitsPerSample = Number(decoded.bitsPerSample);
				sampleFormat = Number(decoded.sampleFormat);
				// Stored values, not the rounded float32 copy, are what the picker reads.
				const samples = decoded.exactData ?? decoded.data;
				const channels = Number(decoded.channels);
				const shown = { x, y, width, height };
				planes = Array.from({ length: channels }, (_, channel) => cropPlane(samples, part, shown, channels, channel));
				if (decoded.paletteIndex) { paletteIndex = cropPlane(decoded.paletteIndex, part, shown); }
				const mask = await reading;
				if (mask) {
					planes = planes.map(plane => {
						const exact = samples instanceof Float32Array || samples.BYTES_PER_ELEMENT < 4 ? Float32Array.from(plane) : Float64Array.from(plane);
						return exact.map((value, pixel) => mask[pixel] ? value : NaN);
					});
				}
				// The metadata of an image shown block by block was read without its blocks.
				if (decoded.mislabeledJpeg && this.rawTiffData) { this.rawTiffData.mislabeledJpeg = true; }
			}
			const channels = planes!.length;
			const data = new Float32Array(width * height * channels);
			for (let channel = 0; channel < channels; channel++) {
				const plane = planes![channel];
				for (let pixel = 0, to = channel; pixel < plane.length; pixel++, to += channels) { data[to] = plane[pixel]; }
			}
			return { width, height, channels, data, sourceRasters: planes, bitsPerSample, sampleFormat, blocksDecoded: undefined,
				...(paletteIndex ? { paletteIndex } : {}) };
		} catch (error) {
			if (!signal?.aborted && !this.loadSignal?.aborted) { console.warn('[TiffProcessor] Remote region could not be read:', error); }
			return null;
		}
	}

	/**
	 * Decode one rectangle of one level and render it with the CURRENT display
	 * settings, so it can be laid over the coarse image without a visible seam.
	 *
	 * The same normalization, gamma and statistics as the main render: a patch
	 * that normalized itself would be a different picture of the same data,
	 * brighter or darker than what surrounds it, which is worse than no patch.
	 */
	async renderRegion(pageIndex: number, rect: { x: number, y: number, width: number, height: number }, signal?: AbortSignal, faxReduction = 0): Promise<ImageData | null> {
		return this._renderRegion(pageIndex, rect, signal, false, faxReduction) as Promise<ImageData | null>;
	}

	async renderRegionCanvas(pageIndex: number, rect: { x: number, y: number, width: number, height: number }, signal?: AbortSignal): Promise<ImageData | HTMLCanvasElement | null> {
		return this._renderRegion(pageIndex, rect, signal, true) as Promise<ImageData | HTMLCanvasElement | null>;
	}

	/** The bands of a region that are on display; its other bands stay in the picker's cache. */
	private _shownBands(region: any): { channels: number, data: Float32Array | Uint8Array } {
		const channels = Number(region.channels);
		const data = region.data as Float32Array | Uint8Array;
		if (!(this.selectableBandCount > 1 && channels > 1)) { return { channels, data }; }
		const bands = this.displayRgbBands || [Math.min(channels - 1, Math.max(0, this.displayBand))];
		const shown = new Float32Array(data.length / channels * bands.length);
		for (let to = 0, from = 0; to < shown.length; from += channels) {
			for (const band of bands) { shown[to++] = data[from + band]; }
		}
		return { channels: bands.length, data: shown };
	}

	/** The smallest and largest displayed value of a region, without nodata and non-finite ones. */
	private _regionRange(region: any, rgb24: boolean, floatCarrier: boolean, uint16Samples: boolean): { min: number, max: number } {
		const { channels, data } = this._shownBands(region);
		const scanChannels = channels === 2 ? 1 : Math.min(channels, 3);
		const nodata = this._gdalNodata;
		let min = Infinity;
		let max = -Infinity;
		for (let i = 0; i < data.length; i += channels) {
			if (rgb24) {
				const r = data[i], g = data[i + 1], b = data[i + 2];
				if (r === nodata || g === nodata || b === nodata) { continue; }
				const value = floatCarrier ? packFloatRgb24(r, g, b) : packRgb24(r, g, b, uint16Samples);
				if (value < min) { min = value; }
				if (value > max) { max = value; }
				continue;
			}
			for (let channel = 0; channel < scanChannels; channel++) {
				const value = data[i + channel];
				if (!Number.isFinite(value) || value === nodata) { continue; }
				if (value < min) { min = value; }
				if (value > max) { max = value; }
			}
		}
		return { min, max };
	}

	/**
	 * Stored blocks spread over a page besides `shown`, read at once. They stay in
	 * the picker's cache, from which the view paints them later without another request.
	 */
	private async _spreadRegions(pageIndex: number, shown: { x: number, y: number }, signal?: AbortSignal): Promise<any[]> {
		const page = this.pageDirectory[pageIndex];
		if (!page) { return []; }
		const blocks = spreadBlocks(page).filter(block => block.x !== shown.x || block.y !== shown.y);
		const regions = await Promise.all(blocks.map(async rect => {
			const region = await this._decodeRegionRaw(pageIndex, rect, signal);
			if (region) { this._cacheRegionSamples(pageIndex, rect.x, rect.y, region); }
			return region;
		}));
		return regions.filter(region => region?.data?.length);
	}

	private async _renderRegion(
		pageIndex: number,
		rect: { x: number, y: number, width: number, height: number },
		signal: AbortSignal | undefined,
		preferCanvas: boolean,
		faxReduction = 0,
	): Promise<ImageData | HTMLCanvasElement | null> {
		if (!this._sourceBuffer && !this._rangedTiff && !this.hasLocalFilePreview) { return null; }
		try {
			const generation = this._regionSourceGeneration;
			// One block may be all water or cloud, so an image that is shown block
			// by block takes its range from blocks across all of it. They are
			// requested beside the first one, which waits for them.
			const saved = this._suggestedRange();
			const spread = !saved?.range && !this._lastStatistics && this.isProgressiveRemoteBase && NormalizationHelper.needsStats(this.settingsManager.settings)
				? this._spreadRegions(pageIndex, rect, signal) : null;
			// Reduced fax tiles contain area averages for display only. Never
			// use them as source samples, even if the coordinates coincide.
			const region = (faxReduction <= 1 && this._retainedRenderRegion(pageIndex, rect))
				|| await this._decodeRegionRaw(pageIndex, rect, signal, faxReduction);
			if (!region || signal?.aborted || generation !== this._regionSourceGeneration) { return null; }
			const width = Number(region.width);
			const height = Number(region.height);
			if (!region.data.length) { return null; }
			if (faxReduction <= 1) {
				this._cacheRegionSamples(pageIndex, Math.floor(rect.x), Math.floor(rect.y), region);
				if (!this._regionSampleCache.has(`${pageIndex}:${Math.floor(rect.x)}:${Math.floor(rect.y)}:${width}:${height}`)) {
					this._regionRenderKeys.delete(`${pageIndex}:${rect.x}:${rect.y}:${rect.width}:${rect.height}`);
				} else {
					if (this._regionRenderKeys.size >= 256) { this._regionRenderKeys.clear(); }
					this._regionRenderKeys.set(`${pageIndex}:${rect.x}:${rect.y}:${rect.width}:${rect.height}`,
						`${pageIndex}:${Math.floor(rect.x)}:${Math.floor(rect.y)}:${width}:${height}`);
				}
			}

			const settings = this.settingsManager.settings;
			const bitsPerSample = this.rawTiffData?.ifd?.t258 ?? region.bitsPerSample;
			const sampleFormat = this.rawTiffData?.ifd?.t339 ?? region.sampleFormat;
			const bandCount = this.selectableBandCount;
			const { channels: renderChannels, data: renderData } = this._shownBands(region);
			const rgb24 = !!settings.rgbAs24BitGrayscale && renderChannels >= 3;
			const floatCarrier = tiffNeedsFloatCarrier(sampleFormat, bitsPerSample);
			const uint16Samples = !floatCarrier && bitsPerSample > 8;
			if (rgb24 !== this._lastStatisticsRgb24Mode) { this._lastStatistics = null; }
			if (saved?.range) {
				this.heldRange.drawn(saved.range);
				this.vscode?.postMessage?.({ type: 'stats', value: { ...saved.range, label: saved.label } });
			} else if (!this._lastStatistics && NormalizationHelper.needsStats(settings)) {
				// Freeze a provisional range. All later tiles use it, avoiding seams
				// without a whole-scene stats pass before the first visible pixels.
				const sampled = [region, ...await spread ?? []];
				if (signal?.aborted || generation !== this._regionSourceGeneration) { return null; }
				let min = Infinity;
				let max = -Infinity;
				for (const part of sampled) {
					const found = this._regionRange(part, rgb24, floatCarrier, uint16Samples);
					min = Math.min(min, found.min);
					max = Math.max(max, found.max);
				}
				if (Number.isFinite(min) && Number.isFinite(max)) {
					this._lastStatistics = { min, max };
					this._lastStatisticsRgb24Mode = rgb24;
					this.heldRange.drawn({ min, max });
					this.vscode?.postMessage?.({ type: 'stats', value: { min, max, ...(saved ? { label: saved.label } : {}) } });
				}
			}
			if (signal?.aborted) { return null; }
			// Reuse one GPU context/program, then snapshot into a 2D tile before
			// the next async job can reuse it. Original picker samples are untouched.
			const typeMin = rgb24 ? 0 : tiffTypeMin(sampleFormat, bitsPerSample);
			const typeMax = rgb24 ? 0xffffff : tiffTypeMax(sampleFormat, bitsPerSample);
			const floatSamples = (Array.isArray(sampleFormat) ? sampleFormat[0] : sampleFormat) === 3;
			// A tile is mirrored like the picture around it (see renderTiffWithSettings).
			const inverted = this.paintsInverted();
			const pivot = typeMin + typeMax;
			const range = saved?.range ?? this._lastStatistics;
			const display = inverted ? mirrorDisplay({ settings, stats: range, isFloat: floatSamples, pivot }) : { settings, stats: range };
			const shaderMirrors = inverted && renderChannels === 1;
			const gpuParams = { data: renderData, width, height, channels: renderChannels,
				isFloat: floatSamples, settings: display.settings, typeMin, typeMax,
				min: display.stats?.min ?? 0, max: display.stats?.max ?? 1,
				nanColor: this._getNanColor(settings), nodataValue: this._gdalNodata,
				mirrorPivot: shaderMirrors ? pivot : undefined };
			// The CPU colormap works on quantized grayscale bytes; preserve that
			// exact mapping until the shared GPU colormap has the same contract.
			if (preferCanvas && renderChannels === 1
				&& (!settings.displayColormap || settings.displayColormap === 'none')
				&& this._regionWebglRenderer.canRender(gpuParams)) {
				// Taken away by the browser for another tab: only a new canvas draws.
				if (canvasContextLost(this._regionGpuCanvas)) { this._regionGpuCanvas = null; }
				this._regionGpuCanvas ||= document.createElement('canvas');
				if (this._regionWebglRenderer.render(this._regionGpuCanvas, gpuParams)) {
					const tile = document.createElement('canvas');
					tile.width = width; tile.height = height;
					const context = tile.getContext('2d');
					if (context) {
						context.drawImage(this._regionGpuCanvas, 0, 0);
						tile.dataset.renderBackend = 'webgl';
						return tile;
					}
				}
			}
			return ImageRenderer.render(
				inverted ? mirrorSamples(renderData, renderChannels, pivot) : renderData, width, height, renderChannels,
				floatSamples,
				// The whole image's statistics, not this rectangle's: auto-
				// normalizing a patch to its own range would make it disagree
				// with the image it sits on.
				display.stats || { min: 0, max: 1 },
				display.settings,
				{
					nanColor: this._getNanColor(settings),
					uint16Samples, rgbAs24BitGrayscale: rgb24,
					typeMin, typeMax,
					extraSamplesAreAlpha: bandCount > 1 ? false : this._extraSamplesAreAlpha,
					nodataValue: inverted && this._gdalNodata !== undefined ? pivot - this._gdalNodata : this._gdalNodata,
				},
			);
		} catch {
			return null;
		}
	}

	async renderTiff(image: any, rasters: any, renderOptions: DeferredRenderOptions = {}): Promise<ImageData> {
		return this.renderTiffWithSettings(image, rasters, renderOptions);
	}

	/**
	 * Get color at specific pixel coordinates
	 */
	getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
		// Check for converted colormap data first
		if (this._convertedFloatData) {
			const pixelIndex = y * naturalWidth + x;
			const floatValue = this._convertedFloatData.floatData[pixelIndex];
			return floatValue === undefined ? '' : floatValue.toPrecision(6);
		}

		if (!this.rawTiffData || !Number.isFinite(x) || !Number.isFinite(y)
			|| x < 0 || y < 0 || x >= naturalWidth || y >= naturalHeight) {
			return '';
		}
		return this._withPaletteIndex(this.rawTiffData.paletteIndex?.[y * naturalWidth + x],
			this._samplesText(x, y, naturalWidth, naturalHeight));
	}

	/** Whether the samples are the colours that a palette gives the stored indices. */
	private _showsPaletteColors(channels: number): boolean {
		const photometric = this._lastAllTags.find(tag => tag.tag === 262)?.value;
		return channels >= 3 && Number(/\d+/.exec(String(photometric ?? ''))?.[0]) === 3;
	}

	/** A palette pixel's colour with the class number that the file stores for it, as for a palette PNG. */
	private _withPaletteIndex(index: number | undefined, color: string): string {
		return index === undefined || !color || color === 'nodata' ? color : `index ${index} (${color})`;
	}

	/** The decoded samples of one pixel inside the image. */
	private _samplesText(x: number, y: number, naturalWidth: number, naturalHeight: number): string {

		const ifd = this.rawTiffData.ifd;
		const data = this.rawTiffData.data;
		if (!ifd || !data?.length) { return ''; }
		const pixelIndex = y * naturalWidth + x;
		const format = ifd.t339; // SampleFormat
		const samples = ifd.t277;
		const bitsPerSample = ifd.t258;
		const settings = this.settingsManager.settings;

		// GDAL's per-band scale/offset (tag 42112) is what makes a stored 1234
		// mean 1.234. Reporting the raw number here would put this viewer at
		// odds with every other reader of the same file, so the readout — and
		// only the readout — is in the file's declared units.
		const rawSamples = this._storedSamplesAt(pixelIndex, naturalWidth * naturalHeight);
		if (!rawSamples) { return ''; }
		const declared = this._formatDeclaredSamples(rawSamples, format, bitsPerSample);
		if (declared !== null) { return declared; }

		const formatFloat = (value: number) => formatStoredSample(value, 3, bitsPerSample);
		if (samples === 1) { // Grayscale
			const value = rawSamples[0];

			return format === 3 ? formatFloat(value) : value.toString();
		} else if (samples === 2) { // Gray plus alpha or an unspecified extra sample
			const formatSample = (value: number) =>
				format === 3 ? formatFloat(value) : value.toString();
			const extraLabel = this._extraSamplesAreAlpha === true ? "α" : "C2";
			const [gray, alpha] = rawSamples;

			if (settings.normalizedFloatMode && format !== 3) {
				const min = tiffTypeMin(format, bitsPerSample);
				const span = tiffTypeMax(format, bitsPerSample) - min;
				return `${((gray - min) / span).toPrecision(4)} ${extraLabel}:${((alpha - min) / span).toPrecision(4)}`;
			}

			return `${formatSample(gray)} ${extraLabel}:${formatSample(alpha)}`;
		} else if (samples >= 3) {
			const values = rawSamples.map(value =>
				format === 3 ? formatFloat(value) : (format === 2 ? value.toString() : value.toString().padStart(3, '0')));

			if (format === 3) {
				return values.join(' ');
			} else {
				return values.slice(0, 3).join(' ');
			}
		}

		return '';
	}

	/**
	 * One pixel's stored samples, in the file's values. int32, uint32 and
	 * float64 samples ride in a Float32Array carrier, which rounds integers
	 * above 2^24 and every float64 beyond seven digits; where it does, the
	 * decoder's exact copy (`exactData`, same layout) or geotiff.js's native
	 * rasters supply the value instead.
	 */
	private _storedSamplesAt(pixelIndex: number, planeSize: number): number[] | null {
		const raw = this.rawTiffData;
		const samples = Number(raw.ifd.t277) || 1;
		const planar = raw.ifd.t284 === 2;
		const exact: ArrayLike<number> | undefined = raw.exactData;
		const rasters: ArrayLike<number>[] | undefined = raw.rasters;
		const nativeRasters = Array.isArray(rasters) && rasters.length === samples
			&& rasters.every(plane => plane instanceof Int32Array || plane instanceof Uint32Array || plane instanceof Float64Array);
		const values: number[] = [];
		for (let i = 0; i < samples; i++) {
			const index = planar ? pixelIndex + i * planeSize : pixelIndex * samples + i;
			const value = exact ? exact[index] : nativeRasters ? rasters![i][pixelIndex] : raw.data[index];
			if (value === undefined) { return null; }
			values.push(value);
		}
		return values;
	}

	/**
	 * Fast parameter update - DISABLED to prevent double-correction
	 * We always re-render from raw TIFF data to ensure correct gamma/brightness application
	 * @param existingImageData - Current image data
	 * @returns Always returns null to force full re-render
	 */
	async fastParameterUpdate(existingImageData: ImageData): Promise<ImageData | null> {
		// Fast update is disabled because it causes double-application of corrections
		// and produces incorrect results (white/black flash, wrong colors).
		// Always return null to force a full re-render from raw TIFF data.
		return null;
	}

	/**
	 * Perform the initial render if it was deferred
	 * Called when format-specific settings have been applied
	 * @returns The rendered image data, or null if no pending render
	 */
	async performDeferredRender(renderOptions: DeferredRenderOptions = {}): Promise<ImageData | null> {
		const perfStart = performance.now();
		if (!this._pendingRenderData) {
			return null;
		}

		const { image, rasters, progressiveRemote } = this._pendingRenderData;
		this._pendingRenderData = null;
		this._isInitialLoad = false;
		if (progressiveRemote) {
			// The view owns the block stream. The tiny placeholder exists only to
			// complete the settings handshake; no full-size empty RGBA copy is made.
			return renderOptions.placeholderImageData || new ImageData(1, 1);
		}

		// Now render with the correct format-specific settings
		const imageData = await this.renderTiff(image, rasters, renderOptions);
		console.log(`[TiffProcessor] Deferred render took ${(performance.now() - perfStart).toFixed(2)}ms`);
		return imageData;
	}
}
