import { imageRaster, retainedBytes, type ActiveImage, type DecodedSnapshot } from './active-image.js';
import type { LayerInput } from './layer-manager';
import { mirrorDisplay, mirrorSamples } from './white-is-zero.js';
"use strict";
import { NormalizationHelper, ImageRenderer, packFloatRgb24, packRgb24 } from './normalization-helper.js';
import { resolveNanColor } from './nan-color.js';
import { takeTiffRegion } from './wasm-decoders.js';
import { TiffWasmProcessor, getWasmModule, getWasmModuleSync } from './tiff-wasm-wrapper.js';
import { announceCfaDetection, isDeclaredCfa } from './debayer.js';
import { largeTiffSource, readParallel, selectedFile, selectedTiffReadStarted, smallTiffSource, takeSelectedTiff, STREAMED_TIFF_MIN_BYTES } from './selected-file.js';
import { tryFilePreview, readFileRegion, type ScalarFileLayout } from './file-tiff-preview.js';
import { readResponseAsStream, decodeTiffStream, tiffMetadataBytes, tiffDirectoriesImageFromSource } from './tiff-stream-prefix.js';
import { prewarmStripPool, decodeCompleteTiffStrips, decodeTiffPageStrips, tryParallelTiffDetail, tryParallelTiffPreview, tryStreamingStripParallelDecode, type StripParallelResult } from './strip-parallel-decode.js';
import { readPushedBytes, readPushedRegion } from './pushed-source.js';
import { openGeotiffFallback, TiffRangeSource } from './remote-tiff-source.js';
import { RangedTiff, type TiffPart } from './ranged-tiff.js';
import { readFileRange } from './ranged-source.js';
import { PerfTrace } from './perf-trace.js';
import { WebGL2FloatRenderer } from './webgl2-float-renderer.js';
import { parseAllTagsJson, buildTagsFromGeotiffImage, parseGdalNodata, nodataForSamples, parseBitsPerSample, parseExtraSamplesAreAlpha, TagEntry } from './tiff-tag-utils.js';
import { linkSubIfdOverviews } from './scene/tiff-subifd.js';
import { chooseOpenLevel, chooseRemoteOpenLevel, levelsForPage, overviewParent, pageOwningIfd, parsePageDirectory, TiffPageEntry } from './tiff-pages.js';
import type { TiffLevelHint } from './tiff-pages.js';
import { applyBandScaling, bandDescription, hasBandScaling, parseGdalMetadata, GdalMetadata } from './gdal-metadata.js';
import { parseGeoReference, type GeoReference } from './geo-reference.js';
import { SettingsManager, ImageSettings } from './settings-manager.js';
import { DeferredRenderOptions, RenderOptions, Stats } from './types.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import { findOmeXmlInTags, OmeBinaryOnly, OmeMetadata, parseOmeBinaryOnly, parseOmeXml, parseImageJLabels, parseImageJMetadata } from './ome-tiff.js';
import { loadGeoTiff } from './lazy-vendor-loader.js';
import { tiffFormatTypeFor, tiffNeedsFloatCarrier, tiffTypeMax, tiffTypeMin } from './tiff-format-utils.js';
import { isPackedTiffRgb } from './native-tiff.js';
import { finiteRange, mergeRanges } from './finite-range.js';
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
	/** Interleaved float carrier used by the local WASM decoder. */
	data?: Float32Array;
	/** Native planar arrays returned by geotiff.js for remote COG regions. */
	planes?: ArrayLike<number>[];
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
      omeMetadata: this.omeMetadata, omeBinaryOnly: this.omeBinaryOnly, omeXml: this.omeXml,
      _scalarLayout: this._scalarLayout, _rawFileToken: this._rawFileToken, _fileStrips: this._fileStrips, _sourceBuffer: this._sourceBuffer, _sourceBufferSrc: this._sourceBufferSrc, _pagedFile: this._pagedFile,
      _remoteTiff: this._remoteTiff, _remoteTiffUrl: this._remoteTiffUrl,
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

  resetForNewFile(): void {
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this.rawTiffData = null; this._lastStatistics = null; this._convertedFloatData = null;
  }

  renderWithSettings(options: DeferredRenderOptions = {}): Promise<ImageData> | null {
    const raw = this.rawTiffData;
    return raw ? this.renderTiffWithSettings(raw.image, raw.rasters, options) : null;
  }

  get activeImage(): ActiveImage {
      const ifd = this.rawTiffData?.ifd;
      return { typeMin: ifd && tiffTypeMin(ifd.t339, ifd.t258), nodataValue: this._gdalNodata,
          stats: this._lastStatistics, histogram: this._lastRenderHistogram,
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
	_rawFileToken: string | null = null;
	private _fileStrips: { head: ArrayBuffer; size: number } | null = null;
	_sourceBuffer: ArrayBuffer | null;
	_sourceBufferSrc: string | null;
	/**
	 * A stack of plain pages whose retained file was let go: its directory
	 * stand-in, and the file's size, for reading a page's own bytes by range.
	 */
	_pagedFile: { src: string, total: number, metadata: Uint8Array } | null = null;
	_remoteTiff: RangedTiff | null = null;
	_remoteTiffUrl: string | null = null;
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
		this._pagedFile = null;
		this.omeMetadata = null;
		this.omeBinaryOnly = null;
		this.omeXml = null;
		this.geoReference = null;
	}

	/** True when pixels are fetched lazily from an HTTP Range-backed COG. */
	get isRemoteSource(): boolean {
		return !!this._remoteTiff && !!this._remoteTiffUrl;
	}

	/** The initial remote overview is being filled block-by-block by the view. */
	get isProgressiveRemoteBase(): boolean {
		return !!this.rawTiffData?.progressiveRemote;
	}

	/** The directory stand-in of a retained file, built once per file. */
	private _sourceMetadata = new WeakMap<ArrayBuffer, Uint8Array>();

	private async _metadataOf(buffer: ArrayBuffer): Promise<Uint8Array> {
		let metadata = this._sourceMetadata.get(buffer);
		if (!metadata) {
			metadata = await tiffMetadataBytes(new Uint8Array(buffer));
			this._sourceMetadata.set(buffer, metadata);
		}
		return metadata;
	}

	/**
	 * A stack of plain pages (no pyramid levels, generated previews or SubIFDs)
	 * needs its retained file only to decode other pages, and each page can be
	 * read by itself: keep the directory stand-in and let the file go, as a
	 * single image does. Only where ranged reads of `src` work, every page so
	 * far had a strip plan, and nothing has replaced the file meanwhile.
	 */
	private async _releaseSourceOfPagedFile(src: string): Promise<void> {
		const buffer = this._sourceBuffer;
		const plain = this.pageCount > 1 && this.pageDirectory.length === this.pageCount
			&& this.pageDirectory.every(entry => entry.reduction === 1 && !entry.generated && entry.subIfdCount === 0);
		if (!buffer?.byteLength || !plain || this._remoteTiff || this.hasLocalFilePreview || this._sourceBufferSrc !== src) { return; }
		try {
			const wasm = getWasmModuleSync() || await getWasmModule();
			if (typeof wasm?.tiff_float_strip_plan_page !== 'function') { return; }
			const metadata = await this._metadataOf(buffer);
			// The whole file came back: its directories could not be packed.
			if (metadata.byteLength === buffer.byteLength) { return; }
			const plan = wasm.tiff_float_strip_plan_page(metadata, this.pageIndex);
			if (!plan) { return; }
			plan.free();
			const { bytes, total } = await readFileRange(src, 0, 1);
			if (bytes.length !== 1 || total !== buffer.byteLength || bytes[0] !== new Uint8Array(buffer, 0, 1)[0]) { return; }
			if (this._sourceBuffer !== buffer || this._sourceBufferSrc !== src) { return; }
			this._pagedFile = { src, total, metadata };
			this._sourceBuffer = null;
		} catch {
			// No ranged reads: keep the file.
		}
	}

	/**
	 * Open a large stack picked from disk (a browser File, or the JetBrains
	 * editor's file) by reading only its directories and the requested page,
	 * landing directly in the state `_releaseSourceOfPagedFile` reaches after
	 * a whole read: the file was read in full only to be let go once the
	 * first page showed (a 500 MB stack peaked at 840 MB). Plain stacks only,
	 * as there; null otherwise, and when the host already reads it whole.
	 */
	private async _openStackByRanges(src: string, pageIndex: number, signal?: AbortSignal) {
		const selection = selectedFile(src);
		const total = selection?.source.size ?? 0;
		if (!selection || total < STREAMED_TIFF_MIN_BYTES || selectedTiffReadStarted(src)) { return null; }
		try {
			const wasm = getWasmModuleSync() || await getWasmModule();
			if (typeof wasm?.tiff_float_strip_plan_page !== 'function' || typeof wasm.tiff_page_directory !== 'function') { return null; }
			const metadata = await tiffDirectoriesImageFromSource(total,
				(offset, length) => selection.source.read(offset, length, signal));
			if (!metadata) { return null; }
			const directory = parsePageDirectory(wasm.tiff_page_directory(metadata));
			const plain = directory.length > 1 && directory.every(entry =>
				entry.kind === 'image' && entry.reduction === 1 && !entry.generated && entry.subIfdCount === 0);
			if (!plain) { return null; }
			this._pagedFile = { src, total, metadata };
			const result = await this._decodePageByRanges(pageIndex, signal);
			if (!result) { this._pagedFile = null; }
			return result;
		} catch (error) {
			this._pagedFile = null;
			if ((error as any)?.name === 'AbortError') { throw error; }
			return null;
		}
	}

	/**
	 * One page of a released stack from its own bytes: one ranged read of the
	 * span its blocks occupy, placed at its offset in an otherwise untouched
	 * file-sized buffer (zero pages that cost no memory) so the ordinary page
	 * decoder reads it as from the file. Null whenever the page needs more.
	 */
	private async _decodePageByRanges(pageIndex: number, signal?: AbortSignal) {
		const paged = this._pagedFile;
		if (!paged) { return null; }
		try {
			const wasm = getWasmModuleSync() || await getWasmModule();
			const plan = wasm?.tiff_float_strip_plan_page?.(paged.metadata, pageIndex);
			if (!plan) { return null; }
			let start = Infinity;
			let end = 0;
			try {
				const offsets: Float64Array = plan.offsets;
				const counts: Float64Array = plan.counts;
				for (let i = 0; i < offsets.length; i++) {
					if (!counts[i]) { continue; }
					start = Math.min(start, offsets[i]);
					end = Math.max(end, offsets[i] + counts[i]);
				}
			} finally { plan.free(); }
			// Pages interleaved through the file would read most of it per page.
			if (!(end > start) || end > paged.total || end - start > paged.total / 2) { return null; }
			const readStart = performance.now();
			const { bytes, total } = await readFileRange(paged.src, start, end - start, signal);
			if (total !== paged.total || bytes.length !== end - start) { return null; }
			const readMs = performance.now() - readStart;
			const file = new ArrayBuffer(paged.total);
			new Uint8Array(file, start, bytes.length).set(bytes);
			const decodeStart = performance.now();
			const decoded = await decodeTiffPageStrips(file, paged.metadata, wasm, pageIndex);
			return decoded ? { decoded: decoded as any, readMs, decodeMs: performance.now() - decodeStart } : null;
		} catch (error) {
			if ((error as any)?.name === 'AbortError') { throw error; }
			console.warn('[TiffProcessor] Ranged page read failed, reading the whole file:', error);
			return null;
		}
	}

	/**
	 * Another page of the open multi-image file, decoded from its own strips
	 * out of the retained file, as page changes are. Null when the page needs
	 * the decode worker (no strip plan, a generated preview) or no file is kept.
	 */
	async decodeStoredPage(pageIndex: number): Promise<{ data: Float32Array | Uint16Array | Uint8Array, width: number, height: number, channels: number } | null> {
		const buffer = this._sourceBuffer;
		if (!buffer?.byteLength && this._pagedFile && this._pagedFile.src === this._sourceBufferSrc) {
			const paged = await this._decodePageByRanges(pageIndex);
			const decoded = paged?.decoded;
			return decoded ? { data: decoded.data, width: decoded.width, height: decoded.height, channels: decoded.channels } : null;
		}
		if (!buffer?.byteLength || this.pageCount <= 1 || this._remoteTiff) { return null; }
		try {
			const wasm = getWasmModuleSync() || await getWasmModule();
			if (!wasm || buffer !== this._sourceBuffer) { return null; }
			const metadata = await this._metadataOf(buffer);
			if (pageIndex === 1 && Number(wasm.tiff_preview_reduction?.(metadata) || 0) > 0) { return null; }
			const decoded = await decodeTiffPageStrips(buffer, metadata, wasm, pageIndex);
			return decoded ? { data: decoded.data, width: decoded.width, height: decoded.height, channels: decoded.channels } : null;
		} catch (error) {
			console.warn('[TiffProcessor] Stored page decode failed, using the decode worker:', error);
			return null;
		}
	}

	/**
	 * The retained file serves page changes, reduced levels and region reads.
	 * A file holding one image that is now decoded at full resolution needs
	 * none of them, and keeping its compressed bytes beside the samples costs
	 * up to the file's size for as long as the image is open. `_sourceBufferSrc`
	 * stays, so the file still counts as the one open; anything that does need
	 * the bytes again reads them as on a first open.
	 */
	private _releaseSourceOfSingleImage(): void {
		const single = this.pageCount === 1 && this.pageDirectory.length <= 1
			&& this.pageDirectory.every(entry => entry.reduction === 1 && !entry.generated && entry.subIfdCount === 0);
		if (single && !this.hasLocalFilePreview && !this._remoteTiff) {
			this._sourceBuffer = null;
		}
	}

	get hasLocalFilePreview(): boolean {
		return !!this._rawFileToken || !!this._scalarLayout;
	}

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
		if (!(data instanceof Float32Array) || !(width > 0) || !(height > 0) || !(channels > 0)) { return; }
		const sourceRasters = Array.from(region?.sourceRasters || []) as ArrayLike<number>[];
		const nativePlanes = sourceRasters.length === channels
			&& sourceRasters.every(plane => ArrayBuffer.isView(plane));
		const planes = nativePlanes ? sourceRasters : undefined;
		const bytes = planes
			? planes.reduce((total, plane) => total + (plane as ArrayBufferView).byteLength, 0)
			: data.byteLength;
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
			planes,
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
			sampleFormat: cached.sampleFormat, bitsPerSample: cached.bitsPerSample, data: cached.data };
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
				: match.region.data?.[pixelOffset * match.region.channels + channel];
			samples.push(Number(value));
		}
		const declared = this._formatDeclaredSamples(samples, match.region.sampleFormat, match.region.bitsPerSample);
		if (declared !== null) { return declared; }
		return samples
			.map(value => match!.region.sampleFormat === 3 ? value.toPrecision(4) : String(value))
			.join(' ');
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
	 * Clamp a value between min and max
	 */
	clamp(value: number, min: number, max: number): number {
		return Math.min(Math.max(value, min), max);
	}

	private _setOmeXml(xml: string | undefined | null): void {
		const description = xml || this._lastAllTags.find(tag => tag.tag === 270 || tag.name === 'ImageDescription')?.value || '';
		if (!description) { return; }
		this.omeBinaryOnly = parseOmeBinaryOnly(description);
		const ome = parseOmeXml(description);
		if (ome) { this.omeXml = description; this.omeMetadata = ome; return; }
		const dimension = (id: number, name: string) => Number(this._lastAllTags.find(tag => tag.tag === id || tag.name === name)?.value);
		this.omeMetadata = this.omeMetadata || parseImageJMetadata(description,
			dimension(256, 'ImageWidth'), dimension(257, 'ImageLength'), this.pageCount,
			parseImageJLabels(this._lastAllTags));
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
		if (this._gdalNodata !== undefined && values[0] === this._gdalNodata) {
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
			return this._processRemoteTiff(remoteUrl, pageIndex, levelHint, startTime);
		}
		this._remoteTiff = null;
		this._remoteTiffUrl = null;
		let decodeInfo: { engine: string, durationMs: number } | null = null;
		try {
			if (this._sourceBufferSrc !== src) {
				this._pagedFile = null;
				this.displayBand = 0;
				this.displayRgbBands = null;
				this._clearRegionSampleCache();
				this._regionSourceGeneration++;
				this._regionWorkerPrimed = false;
				this.omeMetadata = null;
				this.omeBinaryOnly = null;
				this.omeXml = null;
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
			/** The whole file, when the standalone viewer read it as a stream. */
			let streamedSource: ArrayBuffer | null = null;
			let streamedReadMs = 0;
			const warmupFor = (globalThis as any).__tiffVisualizerDecoderWarmup?.imageSourceUri;
			const openedByRanges = this._sourceBufferSrc !== src && warmupFor !== src
				? await this._openStackByRanges(src, pageIndex, loadSignal) : null;
			if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
			if (openedByRanges) {
				PerfTrace.note('tiff-open', 'directories and page by range');
			} else if (pageIndex !== 0) {
				(globalThis as any).__tiffVisualizerDecoderWarmup?.releaseImageStream?.();
			} else {
				const warmup = (globalThis as any).__tiffVisualizerDecoderWarmup;
				const stream = warmup?.imageSourceUri === src && !warmup.speculativeDecodeClaimed ? warmup.imageStream : null;
				if (stream) {
					const streamStart = performance.now();
					const mainWasm = getWasmModuleSync() || await getWasmModule();
					const decoded = mainWasm
						? await tryStreamingStripParallelDecode(stream, mainWasm)
						: null;
					streamed = decoded?.strips ?? null;
					streamedPreview = decoded?.preview ?? null;
					if (streamedPreview && stream.rawPreview) {
						rawFileToken = stream.rawPreview.token;
						rawFileSize = stream.total;
						if (streamedPreview.compression !== 1) {
							fileStrips = { head: stream.rawPreview.head.slice().buffer, size: rawFileSize };
						}
					}
					warmup.releaseImageStream?.(decoded ? 'decoded' : undefined);
					streamedMs = performance.now() - streamStart;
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
							const response = await fetch(src, { signal: loadSignal });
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
			const speculative = pageIndex === 0 && !openedByRanges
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
			let pagedResult: Awaited<ReturnType<TiffProcessor['_decodePageByRanges']>> = null;
			const speculativeSource = speculative?.sourceBuffer instanceof ArrayBuffer
				? speculative.sourceBuffer
				: speculative?.buffer instanceof ArrayBuffer ? speculative.buffer : null;
			this._scalarLayout = scalarLayout;
			this._rawFileToken = rawFileToken;
			this._fileStrips = fileStrips;
			if (openedByRanges) {
				// Only the directories and this page were read.
				this._sourceBuffer = null;
				this._sourceBufferSrc = src;
				buffer = new ArrayBuffer(0);
				pagedResult = openedByRanges;
				readDuration = openedByRanges.readMs;
			} else if (rawFileToken || scalarLayout) {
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
			} else if (this._sourceBufferSrc === src && this._pagedFile?.src === src
				&& (pagedResult = await this._decodePageByRanges(pageIndex, loadSignal))) {
				// A page of a stack whose file was let go: read only that page.
				buffer = new ArrayBuffer(0);
				readDuration = pagedResult.readMs;
			} else {
				this._pagedFile = null;
				const readStart = performance.now();
				const sourceBuffer = await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'tiff');
				readDuration = performance.now() - readStart;
				// Keep one immutable source copy so changing pages never refetches the
				// whole TIFF. The per-decode slice can safely be transferred to the worker.
				this._sourceBuffer = sourceBuffer;
				this._sourceBufferSrc = src;
				buffer = sourceBuffer;
			}
			// Overviews stored as SubIFDs (OME-TIFF pyramids, tifffile's
			// `subifds=`) join the IFD chain of this in-memory source, so the
			// open level, zoom refinement and region reads treat them exactly
			// like a pyramid stored as reduced-resolution pages.
			if (buffer.byteLength && linkSubIfdOverviews(new Uint8Array(buffer))) {
				PerfTrace.note('tiff-subifd-levels', 'linked');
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
				if ((streamedSource || scalarLayout) && (streamed || streamedPreview)) {
					PerfTrace.markWithTail('fetch', 'decode-wasm-strip-pool', streamedMs);
				} else if (pagedResult) {
					// The page's range read, then its decode.
					PerfTrace.markWithTail('fetch', 'workers' in pagedResult.decoded ? 'decode-wasm-strip-pool' : 'decode-wasm-local', pagedResult.decodeMs);
				} else { PerfTrace.mark('fetch'); }
			}

			const withinDisplayLimits = (width: number, height: number) => !levelHint
				|| (width <= levelHint.maxAxis && height <= levelHint.maxAxis
					&& width * height <= levelHint.maxArea
					&& width * height * 4 <= levelHint.maxBytes);
			if (levelHint && bootstrapWasmResult && pageIndex === 0
				&& !withinDisplayLimits(Number(bootstrapWasmResult.width), Number(bootstrapWasmResult.height))) {
				const directory = parsePageDirectory(bootstrapWasmResult.pageDirectoryJson);
				const chosen = chooseOpenLevel(directory, 0, levelHint.displayWidth, withinDisplayLimits,
					1, levelHint.pixelBudget);
				if (chosen && chosen.index !== 0) {
					console.log(`[TiffProcessor] Bootstrap decode is not displayable; reopening at level `
						+ `1/${chosen.reduction} (${chosen.width}x${chosen.height})`);
					PerfTrace.note('tiff-open-level', `1/${chosen.reduction} ${chosen.width}x${chosen.height}`);
					pageIndex = chosen.index;
					this.pageIndex = chosen.index;
					bootstrapWasmResult = null;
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

			/** The page record of an image the strip pool decoded. */
			const fromStripPool = (parallel: StripParallelResult, page: number) => ({
				pageIndex: page,
				pageCount: parallel.pageCount,
				width: parallel.width,
				height: parallel.height,
				channels: parallel.channels,
				bitsPerSample: parallel.bitsPerSample,
				sampleFormat: parallel.sampleFormat,
				compression: parallel.compression,
				predictor: parallel.predictor,
				photometricInterpretation: parallel.photometricInterpretation,
				planarConfiguration: parallel.planarConfiguration,
				// A tiled file decodes a tile ROW per unit, so report
				// the real layout rather than the unit geometry.
				rowsPerStrip: parallel.tileLength ? undefined : parallel.rowsPerStrip,
				stripCount: parallel.tileLength ? undefined : parallel.stripCount,
				tileWidth: parallel.tileWidth,
				tileLength: parallel.tileLength,
				tileCount: parallel.tileCount,
				directDecode: true,
				data: parallel.data,
				...(parallel.exactData ? { exactData: parallel.exactData } : {}),
				rasters: parallel.planes,
				min: parallel.min,
				max: parallel.max,
				allTagsJson: parallel.allTagsJson,
				omeXml: parallel.omeXml,
				geoJson: parallel.geoJson,
				pageDirectoryJson: parallel.pageDirectoryJson,
				decodedWith: `wasm (${parallel.workers} ${parallel.tileLength ? 'tile-row' : 'strip'} workers${streamed ? ', streamed' : ''})`,
				decodeTimings: parallel.timings,
			});

			if (!wasmResult && pagedResult) {
				const paged = pagedResult.decoded;
				wasmResult = 'workers' in paged ? fromStripPool(paged, pageIndex) : paged;
				decodeInfo = { engine: wasmResult.decodedWith, durationMs: pagedResult.decodeMs };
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
					if (metadata && levelHint) {
						// The plan below describes PAGE 0, so a pyramidal file
						// whose best level is an overview must not take this
						// path — it would decode the full-resolution page in
						// parallel, which is the work being avoided. Deciding
						// here costs an IFD walk (about 2 ms on a 40 MB file) on
						// a module this branch has already loaded; a file with
						// no pyramid falls straight through.
						const chosen = this._chooseOpenLevel(mainWasm, metadata, levelHint);
						if (chosen > 0) {
							pageIndex = chosen;
							this.pageIndex = chosen;
						}
					}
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
							wasmResult = fromStripPool(decoded, 0);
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
			// Any later page of a multi-image file: decoded from its own blocks
			// rather than by sending the decode worker the whole file again.
			// Page 1 of a file with a generated preview is that preview, which
			// only the worker builds.
			if (!wasmResult && pageIndex > 0 && buffer.byteLength > 0) {
				try {
					const mainWasm = getWasmModuleSync() || await getWasmModule();
					const metadata = mainWasm ? await this._metadataOf(buffer) : null;
					loadSignal?.throwIfAborted();
					const generatedPreview = pageIndex === 1 && Number(mainWasm?.tiff_preview_reduction?.(metadata) || 0) > 0;
					if (metadata && !generatedPreview) {
						const pageStart = performance.now();
						const decoded = await decodeTiffPageStrips(buffer, metadata, mainWasm, pageIndex);
						loadSignal?.throwIfAborted();
						if (decoded && 'rasters' in decoded) {
							wasmResult = decoded;
							decodeInfo = { engine: decoded.decodedWith, durationMs: performance.now() - pageStart };
							PerfTrace.mark('decode-wasm-local');
						} else if (decoded && 'workers' in decoded) {
							wasmResult = fromStripPool(decoded, pageIndex);
							decodeInfo = { engine: wasmResult.decodedWith, durationMs: performance.now() - pageStart };
							PerfTrace.mark('decode-wasm-strip-pool');
							for (const timing of decoded.timings) {
								PerfTrace.detail(String(timing.name), Number(timing.durationMs) || 0);
							}
						}
					}
				} catch (error) {
					if ((error as any)?.name === 'AbortError') { throw error; }
					console.warn('[TiffProcessor] Page decode from its own strips failed, using the normal path:', error);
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
				const workerResponse = await this.decodeWorker.decode('tiff', buffer.slice(0), { pageIndex });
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
					if (wasmResult.wasmFallbackReason) {
						console.warn('[TiffProcessor] Worker used geotiff.js because WASM rejected the TIFF:', wasmResult.wasmFallbackReason);
						this.vscode?.postMessage({
							type: 'log',
							value: `[TiffProcessor] WASM rejected TIFF; using geotiff.js worker fallback: ${wasmResult.wasmFallbackReason}`,
						});
					}
					PerfTrace.mark(decodedWith.startsWith('geotiff.js') ? 'decode-geotiff-worker' : 'decode-wasm-worker');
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
					if (workerResponse?.reason === 'timeout') { throw new Error(workerResponse.error); }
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
					console.warn('[TiffProcessor] WASM decoding failed, falling back to geotiff.js:', wasmError);
					// Disable WASM for the rest of the session — a failure can leave
					// the module in an indeterminate state after a panic. A missing
					// codec is the exception: nothing is wrong with the module, the
					// file simply needs one this build does not have, and the next
					// file may well decode fine.
					if (!/\[external-codec:/.test(String((wasmError as any)?.message ?? wasmError))) {
						this._wasmAvailable = false;
					}
					wasmResult = null;
				}
			}

			loadSignal?.throwIfAborted();
			if (wasmResult) {
				try {
					return await this._installDecoded(wasmResult, decodeInfo!, startTime, () => {
						this.pageIndex = Number(wasmResult.pageIndex ?? pageIndex);
						this.pageCount = Math.max(1, Number(wasmResult.pageCount ?? 1));
						this.pageDirectory = parsePageDirectory(wasmResult.pageDirectoryJson);
						this._releaseSourceOfSingleImage();
						void this._releaseSourceOfPagedFile(src);
					});
				} catch (wasmError) {
					console.warn('[TiffProcessor] WASM decoding failed, falling back to geotiff.js:', wasmError);
					// Keep WHY the real decoder refused the file. If geotiff.js
					// then fails too, the Rust message is the one that actually
					// explains the file ("invalid code in LZW stream"), while
					// geotiff.js tends to fail later and less informatively —
					// reporting only the fallback's error told the user nothing.
					this._lastWasmFailure = String(wasmError instanceof Error ? wasmError.message : wasmError);
					// Disable WASM for the rest of the session — a failure can leave
					// the module in an indeterminate state after a panic.
					this._wasmAvailable = false;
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
					const refetched = await fetch(src, { signal: loadSignal });
					localBuffer = await refetched.arrayBuffer();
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
				const formatType = tiffFormatTypeFor(sampleFormat, bitsPerSample);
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
						...this._omeFormatInfo()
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
			&& (wasmResult.data instanceof Uint8Array || wasmResult.data instanceof Uint16Array)) {
			// No duplicate channel buffers. The histogram, renderer and picker
			// all accept the same interleaved RGB samples.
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
			...(wasmResult.progressiveRemote ? { progressiveRemote: true } : {}),
		};
		if (Number.isFinite(wasmResult.min) && Number.isFinite(wasmResult.max)) {
			this._lastStatistics = { min: wasmResult.min, max: wasmResult.max };
			this._lastStatisticsRgb24Mode = false;
		}
		this._lastAllTags = parseAllTagsJson(wasmResult.allTagsJson);
		this._setOmeXml(wasmResult.omeXml || findOmeXmlInTags(this._lastAllTags));
		this.geoReference = parseGeoReference((wasmResult as any).geoJson);
		this.rawTiffData.ome = this.omeMetadata;
		this._gdalNodata = nodataForSamples(parseGdalNodata(this._lastAllTags), this.rawTiffData?.data);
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
			const formatType = tiffFormatTypeFor(sampleFormat, bitsPerSample);
			this._pendingRenderData = { image, rasters, progressiveRemote: wasmResult.progressiveRemote };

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
					...this._omeFormatInfo()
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

	/**
	 * Open a TIFF over HTTP ranges. The complete file is never read: its
	 * directories come first, then the blocks of the page or level to show,
	 * which the same decoders take as a small TIFF of their own.
	 */
	private async _processRemoteTiff(
		url: string,
		pageIndex: number,
		levelHint: TiffLevelHint | undefined,
		startTime: number,
	): Promise<{ canvas: HTMLCanvasElement, imageData: ImageData, tiffData: any, decodeInfo: { engine: string, durationMs: number } }> {
		const signal = this.loadSignal;
		if (this._remoteTiffUrl !== url || !this._remoteTiff) {
			this.displayBand = 0;
			this.displayRgbBands = null;
			this._clearRegionSampleCache();
			const previous = this._remoteTiff;
			this._remoteTiff = null;
			this._remoteTiffUrl = null;
			await previous?.close();
			const wasm = getWasmModuleSync() || await getWasmModule();
			signal?.throwIfAborted();
			if (!wasm) { throw new Error('The TIFF decoder could not start'); }
			prewarmStripPool();
			void this.decodeWorker?.start();
			const bytes = new TiffRangeSource(url, signal);
			let source: RangedTiff;
			try {
				source = await RangedTiff.open(bytes, wasm, signal);
				signal?.throwIfAborted();
			} catch (error) {
				await bytes.close();
				throw error;
			}
			this._remoteTiff = source;
			this._remoteTiffUrl = url;
			this.pageDirectory = source.pageDirectory;
			this.omeMetadata = null;
			this.omeBinaryOnly = null;
			this.omeXml = null;
			this._scalarLayout = null;
			this._rawFileToken = null;
			this._fileStrips = null;
			this._sourceBuffer = null;
			this._sourceBufferSrc = null;
			this._pagedFile = null;
			this._regionSourceGeneration++;
			this._regionWorkerPrimed = false;
		}

		const tiff = this._remoteTiff;
		tiff.setLoadSignal(signal);
		if (levelHint && pageIndex === 0 && this.pageDirectory.length > 1) {
			const canDisplay = (width: number, height: number) =>
				width <= levelHint.maxAxis && height <= levelHint.maxAxis
					&& width * height <= levelHint.maxArea
					&& width * height * 4 <= levelHint.maxBytes;
			const chosen = chooseRemoteOpenLevel(this.pageDirectory, 0, levelHint.displayWidth,
				canDisplay, levelHint.pixelBudget);
			if (chosen) { pageIndex = chosen.index; }
		}
		const page = this.pageDirectory[pageIndex];
		if (!page) {
			throw new Error(`TIFF page index ${pageIndex} is out of range (page count: ${tiff.chainLength})`);
		}

		const decodeStart = performance.now();
		// A very large lowest overview is not a useful atomic unit. Mount its
		// correctly sized canvas from metadata and let the view request its stored
		// blocks. Ordinary remote TIFFs keep the existing whole-image fast path.
		const progressiveRemote = !!levelHint && page.width * page.height > levelHint.pixelBudget;
		// A stack's OME description stands on its first page.
		const describesItself = pageIndex === 0 || page.parent === 0;
		const [metadata, first, decoded] = await Promise.all([
			tiff.metadata(pageIndex, signal),
			describesItself ? null : tiff.metadata(0, signal),
			progressiveRemote ? null : this._decodeRemotePage(tiff, pageIndex, signal),
		]);
		signal?.throwIfAborted();
		const result = {
			...(decoded ?? await this._describeProgressivePage(tiff, page, metadata.allTagsJson, signal)),
			allTagsJson: metadata.allTagsJson,
			omeXml: (first ?? metadata).omeXml,
			geoJson: metadata.geoJson,
			progressiveRemote,
		};
		signal?.throwIfAborted();
		result.decodedWith = `${result.decodedWith || 'wasm'} (HTTP ranges)`;
		PerfTrace.mark('decode-tiff-ranges');
		PerfTrace.note('tiff-byte-source', 'HTTP Range');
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

	/** Decode a whole remote page; geotiff.js reads one that the Rust decoder refuses. */
	private async _decodeRemotePage(tiff: RangedTiff, pageIndex: number, signal?: AbortSignal): Promise<any> {
		try {
			return await this._decodeTiffPart(await tiff.read(pageIndex, null, signal), signal);
		} catch (error) {
			signal?.throwIfAborted();
			// geotiff.js numbers only the main chain, and cannot supply missing bytes.
			const reason = error instanceof Error ? error.message : String(error);
			if (pageIndex >= tiff.chainLength || /ends early|TIFF request failed|byte ranges/.test(reason)) { throw error; }
			console.warn('[TiffProcessor] Remote TIFF needs geotiff.js:', error);
			try {
				const fallback = await openGeotiffFallback(this._remoteTiffUrl!, await loadGeoTiff(), signal);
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
			decoded = await decodeTiffPageStrips(part.bytes.buffer, part.bytes, wasm, 0);
			if (decoded && 'workers' in decoded) {
				decoded = { ...decoded, rasters: decoded.planes, decodedWith: `wasm (${decoded.workers} workers)` };
			}
		} catch (error) {
			signal?.throwIfAborted();
			console.warn('[TiffProcessor] Strip pool could not decode a remote part:', error);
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
		const channels = packedRgb ? 3 : rastersCopy.length;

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
		const allIntegerCarriers = !!packedRgb || rastersCopy.length > 0 && rastersCopy.every(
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
				const sixteenBit = (packedRgb ?? rastersCopy[0]) instanceof Uint16Array;
				let min = Infinity, max = -Infinity;
				for (let i = 0; i < width * height; i++) {
					const r = packedRgb ? packedRgb[3 * i] : rastersCopy[0][i];
					const g = packedRgb ? packedRgb[3 * i + 1] : rastersCopy[1][i];
					const b = packedRgb ? packedRgb[3 * i + 2] : rastersCopy[2][i];
					if (r === nodata || g === nodata || b === nodata ||
						!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) { continue; }
					const combined = isFloat ? packFloatRgb24(r, g, b) : packRgb24(r, g, b, sixteenBit);
					if (combined < min) { min = combined; }
					if (combined > max) { max = combined; }
				}
				stats = { min, max };
			} else if (packedRgb) {
				stats = finiteRange(packedRgb, nodata);
			} else {
				// Gray+alpha and RGBA exclude alpha from normalization.
				const scanChannels = channels === 2 ? 1 : Math.min(channels, 3);
				const planeRanges = [];
				for (let i = 0; i < scanChannels; i++) {
					planeRanges.push(finiteRange(rastersCopy[i], nodata));
				}
				stats = mergeRanges(planeRanges);
			}

			this._lastStatistics = stats;
			this._lastStatisticsRgb24Mode = currentRgb24Mode;
			PerfTrace.mark('stats');
		}

		// Send stats to VS Code
		if (this.vscode && stats) {
			this.vscode.postMessage({ type: 'stats', value: stats });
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
			(isFloat
				? storedData instanceof Float32Array
				: (bitsPerSample > 8
					? storedData instanceof Uint16Array
					: (storedData instanceof Uint8Array || storedData instanceof Uint8ClampedArray)));

		if (canUseStoredInterleaved) {
			interleavedData = storedData;
			PerfTrace.mark('interleave-skipped');
		} else {
			if (isFloat) {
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

	/**
	 * The page index to open at, from a directory read through an
	 * already-initialized module. 0 means "the file as it is" — no pyramid, or
	 * one whose full resolution is the right thing to show.
	 */
	_chooseOpenLevel(wasm: any, metadata: Uint8Array, hint: TiffLevelHint): number {
		if (typeof wasm?.tiff_page_directory !== 'function') { return 0; }
		let directory: TiffPageEntry[] = [];
		try {
			directory = parsePageDirectory(wasm.tiff_page_directory(metadata));
		} catch {
			return 0;
		}
		if (directory.length < 2) { return 0; }
		const canDisplay = (width: number, height: number) =>
			width <= hint.maxAxis && height <= hint.maxAxis
			&& width * height <= hint.maxArea
			&& width * height * 4 <= hint.maxBytes;
		const chosen = chooseOpenLevel(directory, 0, hint.displayWidth, canDisplay, 1, hint.pixelBudget);
		if (!chosen || chosen.index === 0) { return 0; }
		console.log(`[TiffProcessor] Opening at level 1/${chosen.reduction} (${chosen.width}x${chosen.height}): `
			+ `full resolution is either not displayable or larger than is worth decoding for this window`);
		PerfTrace.note('tiff-open-level', `1/${chosen.reduction} ${chosen.width}x${chosen.height}`);
		return chosen.index;
	}

	/**
	 * The value stored at one pixel of the FULL-resolution page, read directly
	 * from the file.
	 *
	 * While a pyramid's reduced level is on screen, every value the viewer can
	 * show comes from that level — an average of several stored pixels. That is
	 * fine for finding your way around and wrong for reading a measurement off
	 * the screen; the image overlay reports the display resolution.
	 * A rectangle read makes the true value affordable: one block, a couple of
	 * milliseconds, however large the page is.
	 *
	 * `x`/`y` are in the coordinates of the level currently displayed; they are
	 * scaled up by that level's reduction. Returns null when the file's layout
	 * is not one that can be read a region at a time, or when anything fails —
	 * a caveated value is better than a wrong one, and the caller keeps what it
	 * already had.
	 */
	async readStoredPixel(x: number, y: number): Promise<string | null> {
		if (!this._sourceBuffer && !this._remoteTiff && !this.hasLocalFilePreview) { return null; }
		const current = this.pageDirectory.find(entry => entry.index === this.pageIndex);
		if (!current || current.reduction <= 1 || !Number.isFinite(x) || !Number.isFinite(y)
			|| x < 0 || y < 0 || x >= current.width || y >= current.height) { return null; }
		const full = this.pageDirectory.find(entry => entry.index === (current.parent ?? 0));
		if (!full) { return null; }
		// Choose the centre of the represented block. A partial final block
		// can be narrower than half the reduction, even just one pixel.
		const centre = (coord: number, extent: number) => {
			const first = Math.floor(coord) * current.reduction;
			return Math.floor(first + Math.min(current.reduction, extent - first) / 2);
		};
		return this.readFullResolutionPixel(centre(x, full.width), centre(y, full.height));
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
			const samples = Array.from((region.data as Float32Array).subarray(offset, offset + region.channels));
			if (samples.length !== region.channels) { return null; }
			const declared = this._formatDeclaredSamples(samples, region.sampleFormat, region.bitsPerSample);
			if (declared !== null) { return declared; }
			const sampleFormat = Number(region.sampleFormat ?? this.rawTiffData?.ifd?.t339);
			return samples
				.map(value => sampleFormat === 3 ? value.toPrecision(4) : String(value))
				.join(' ');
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
	): Promise<any | null> {
		if (this._remoteTiff && this._remoteTiffUrl) {
			const source = this._remoteTiff;
			const result = await this._decodeRemoteRegionRaw(pageIndex, rect, signal);
			return source === this._remoteTiff && !signal?.aborted ? result : null;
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
		if (requestedBuffer && pageIndex === 0 && this.hasGeneratedPreview && !signal?.aborted) {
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
					{ pageIndex, rect, sourceCacheKey: sourceKey },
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
	private async _decodeRemoteRegionRaw(
		pageIndex: number,
		rect: { x: number, y: number, width: number, height: number },
		signal?: AbortSignal,
	): Promise<any | null> {
		try {
			const tiff = this._remoteTiff!;
			const page = this.pageDirectory[pageIndex];
			const x = Math.max(0, Math.min(Math.floor(rect.x), page.width - 1));
			const y = Math.max(0, Math.min(Math.floor(rect.y), page.height - 1));
			const width = Math.max(1, Math.min(Math.ceil(rect.width), page.width - x));
			const height = Math.max(1, Math.min(Math.ceil(rect.height), page.height - y));
			if (signal?.aborted) { return null; }
			const retained = this._regionSampleCache.get(`${pageIndex}:${x}:${y}:${width}:${height}`);
			let planes = retained?.planes;
			let bitsPerSample = Number(retained?.bitsPerSample);
			let sampleFormat = Number(retained?.sampleFormat);
			if (!planes) {
				const part = await tiff.read(pageIndex, { x, y, width, height }, signal || this.loadSignal);
				const decoded = await this._decodeTiffPart(part, signal || this.loadSignal);
				if (decoded.width !== part.width || decoded.height !== part.height) { throw new Error('TIFF region has an unexpected size'); }
				bitsPerSample = Number(decoded.bitsPerSample);
				sampleFormat = Number(decoded.sampleFormat);
				// Stored values, not the rounded float32 copy, are what the picker reads.
				const samples = decoded.exactData ?? decoded.data;
				const channels = Number(decoded.channels);
				planes = Array.from({ length: channels }, (_, channel) => {
					const plane = new samples.constructor(width * height);
					for (let row = 0, to = 0; row < height; row++) {
						let from = ((y - part.y + row) * part.width + x - part.x) * channels + channel;
						for (let column = 0; column < width; column++, from += channels) { plane[to++] = samples[from]; }
					}
					return plane;
				});
			}
			const channels = planes!.length;
			const data = new Float32Array(width * height * channels);
			for (let channel = 0; channel < channels; channel++) {
				const plane = planes![channel];
				for (let pixel = 0, to = channel; pixel < plane.length; pixel++, to += channels) { data[to] = plane[pixel]; }
			}
			return { width, height, channels, data, sourceRasters: planes, bitsPerSample, sampleFormat, blocksDecoded: undefined };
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
	async renderRegion(pageIndex: number, rect: { x: number, y: number, width: number, height: number }, signal?: AbortSignal): Promise<ImageData | null> {
		return this._renderRegion(pageIndex, rect, signal, false) as Promise<ImageData | null>;
	}

	async renderRegionCanvas(pageIndex: number, rect: { x: number, y: number, width: number, height: number }, signal?: AbortSignal): Promise<ImageData | HTMLCanvasElement | null> {
		return this._renderRegion(pageIndex, rect, signal, true) as Promise<ImageData | HTMLCanvasElement | null>;
	}

	private async _renderRegion(
		pageIndex: number,
		rect: { x: number, y: number, width: number, height: number },
		signal: AbortSignal | undefined,
		preferCanvas: boolean,
	): Promise<ImageData | HTMLCanvasElement | null> {
		if (!this._sourceBuffer && !this._remoteTiff && !this.hasLocalFilePreview) { return null; }
		try {
			const generation = this._regionSourceGeneration;
			const region = this._retainedRenderRegion(pageIndex, rect)
				|| await this._decodeRegionRaw(pageIndex, rect, signal);
			if (!region || signal?.aborted || generation !== this._regionSourceGeneration) { return null; }
			const width = Number(region.width);
			const height = Number(region.height);
			const channels = Number(region.channels);
			const data = region.data as Float32Array;
			if (!data.length) { return null; }
			this._cacheRegionSamples(pageIndex, Math.floor(rect.x), Math.floor(rect.y), region);
			if (!this._regionSampleCache.has(`${pageIndex}:${Math.floor(rect.x)}:${Math.floor(rect.y)}:${width}:${height}`)) {
				this._regionRenderKeys.delete(`${pageIndex}:${rect.x}:${rect.y}:${rect.width}:${rect.height}`);
			} else {
				if (this._regionRenderKeys.size >= 256) { this._regionRenderKeys.clear(); }
				this._regionRenderKeys.set(`${pageIndex}:${rect.x}:${rect.y}:${rect.width}:${rect.height}`,
					`${pageIndex}:${Math.floor(rect.x)}:${Math.floor(rect.y)}:${width}:${height}`);
			}

			const settings = this.settingsManager.settings;
			const bitsPerSample = this.rawTiffData?.ifd?.t258 ?? region.bitsPerSample;
			const sampleFormat = this.rawTiffData?.ifd?.t339 ?? region.sampleFormat;
			const bandCount = this.selectableBandCount;
			const selectedBand = bandCount > 1
				? Math.min(channels - 1, Math.max(0, this.displayBand))
				: 0;
			let renderChannels = channels;
			let renderData = data;
			if (bandCount > 1 && channels > 1) {
				// Region decoders return an interleaved Float32 carrier. Extract only
				// the selected plane for display, while the all-band native planes stay
				// resident in the picker cache above.
				const bands = this.displayRgbBands || [selectedBand];
				renderChannels = bands.length;
				renderData = new Float32Array(width * height * renderChannels);
				for (let pixel = 0; pixel < width * height; pixel++) {
					for (let c = 0; c < renderChannels; c++) renderData[pixel * renderChannels + c] = data[pixel * channels + bands[c]];
				}
			}
			const rgb24 = !!settings.rgbAs24BitGrayscale && renderChannels >= 3;
			const floatCarrier = tiffNeedsFloatCarrier(sampleFormat, bitsPerSample);
			const uint16Samples = !floatCarrier && bitsPerSample > 8;
			if (rgb24 !== this._lastStatisticsRgb24Mode) { this._lastStatistics = null; }
			if (!this._lastStatistics && NormalizationHelper.needsStats(settings)) {
				// Freeze a representative viewport block as the provisional range.
				// All later tiles use it, avoiding seams without a whole-scene stats
				// pass before the first visible pixels.
				const scanChannels = renderChannels === 2 ? 1 : Math.min(renderChannels, 3);
				let min = Infinity;
				let max = -Infinity;
				for (let pixel = 0; pixel < width * height; pixel++) {
					if (rgb24) {
						const i = pixel * renderChannels;
						const r = renderData[i], g = renderData[i + 1], b = renderData[i + 2];
						if (r === this._gdalNodata || g === this._gdalNodata || b === this._gdalNodata) { continue; }
						const value = floatCarrier ? packFloatRgb24(r, g, b) : packRgb24(r, g, b, uint16Samples);
						if (value < min) { min = value; }
						if (value > max) { max = value; }
						continue;
					}
					for (let channel = 0; channel < scanChannels; channel++) {
						const value = renderData[pixel * renderChannels + channel];
						if (!Number.isFinite(value) || value === this._gdalNodata) { continue; }
						if (value < min) { min = value; }
						if (value > max) { max = value; }
					}
				}
				if (Number.isFinite(min) && Number.isFinite(max)) {
					this._lastStatistics = { min, max };
					this._lastStatisticsRgb24Mode = rgb24;
					this.vscode?.postMessage?.({ type: 'stats', value: this._lastStatistics });
				}
			}
			if (signal?.aborted) { return null; }
			// Reuse one GPU context/program, then snapshot into a 2D tile before
			// the next async job can reuse it. Original picker samples are untouched.
			const typeMin = rgb24 ? 0 : tiffTypeMin(sampleFormat, bitsPerSample);
			const typeMax = rgb24 ? 0xffffff : tiffTypeMax(sampleFormat, bitsPerSample);
			const floatSamples = (Array.isArray(sampleFormat) ? sampleFormat[0] : sampleFormat) === 3;
			const gpuParams = { data: renderData, width, height, channels: renderChannels,
				isFloat: floatSamples, settings, typeMin, typeMax,
				min: this._lastStatistics?.min ?? 0, max: this._lastStatistics?.max ?? 1,
				nanColor: this._getNanColor(settings), nodataValue: this._gdalNodata };
			// The CPU colormap works on quantized grayscale bytes; preserve that
			// exact mapping until the shared GPU colormap has the same contract.
			if (preferCanvas && renderChannels === 1
				&& (!settings.displayColormap || settings.displayColormap === 'none')
				&& this._regionWebglRenderer.canRender(gpuParams)) {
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
				renderData, width, height, renderChannels,
				floatSamples,
				// The whole image's statistics, not this rectangle's: auto-
				// normalizing a patch to its own range would make it disagree
				// with the image it sits on.
				this._lastStatistics || { min: 0, max: 1 },
				settings,
				{
					nanColor: this._getNanColor(settings),
					uint16Samples, rgbAs24BitGrayscale: rgb24,
					typeMin, typeMax,
					extraSamplesAreAlpha: bandCount > 1 ? false : this._extraSamplesAreAlpha,
					nodataValue: this._gdalNodata,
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

		// A float64 sample needs up to 17 digits; four would hide what the
		// file stores. Float32 keeps the established four.
		const formatFloat = (value: number) => bitsPerSample === 64 ? String(value) : value.toPrecision(4);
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
