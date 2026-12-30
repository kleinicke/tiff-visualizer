import { distinctChannelColors, type ChannelAxis } from './channel-axis.js';
import type { ImageLoadResult } from './image-load.js';
import { projectableAxes, projectPlanes, type PlaneProjection } from './plane-projection.js';
import { imageRaster, retainedBytes, type ActiveImage, type DecodedSnapshot } from './active-image.js';
"use strict";

import { PfmProcessor } from './pfm-processor.js';
import { extraMetadataFields, reportIncompleteImage } from './incomplete-image.js';
import { DecodeWorkerClient, type DecodeWorkerLike } from './decode-worker-client.js';
import { DecoderVerdict, RangedFile } from './ranged-source.js';
import { extensionOf } from './format-registry.js';
import { isSourceOffered } from './pushed-source.js';
import { displayTransform } from './icc-display.js';
import { PerfTrace } from './perf-trace.js';
import { decodeJpeg2000BlocksParallel, minParallelJpeg2000Bytes } from './strip-parallel-decode.js';
import type { SettingsManager } from './settings-manager.js';
import type { DeferredRenderOptions } from './types.js';
import type { ScientificDecodedImage } from './types.js';
import type { TagEntry } from './tiff-tag-utils.js';
import { pictureFormat } from '../../shared/display-settings.js';
import { autoRanges, KEPT_RANGE, FIT_PLANE, type AutoRange } from './auto-ranges.js';
import { HeldRange, planeQuantity } from './held-range.js';

/** The attributes a decoder reports with a plane: `[{ group, entries: [[name, value]] }]`. */
function attributeTags(groups: unknown): TagEntry[] {
	if (!Array.isArray(groups)) { return []; }
	return groups.flatMap(({ group, entries }: { group: string, entries: [string, unknown][] }) =>
		entries.map(([name, value]): TagEntry => ({ tag: null, name, group, value: Array.isArray(value) ? value.join(', ') : String(value) })));
}

type VsCodeApi = { postMessage: (msg: any) => any };

interface Jpeg2000Frame { header: Uint8Array; codestream: Uint8Array; frameIndex: number }

/**
 * Decode a DICOM frame's codestream on the codec pool; null when the pool is
 * unavailable or refuses it, and one worker then says what is wrong.
 */
async function decodeJpeg2000Frame({ header, codestream, frameIndex }: Jpeg2000Frame): Promise<ScientificDecodedImage | null> {
	const started = performance.now();
	try {
		const parallel = await decodeJpeg2000BlocksParallel(codestream.buffer as ArrayBuffer, { dicom: { header, frameIndex } });
		if (!parallel) { return null; }
		PerfTrace.mark('decode-dicom-jp2-shares');
		PerfTrace.detail(`decode-dicom-jp2-${parallel.workers}-workers`, performance.now() - started);
		PerfTrace.detail('decode-dicom-jp2-slowest-worker', parallel.slowestWorkerMs);
		PerfTrace.detail('decode-dicom-jp2-finish-worker', parallel.finishMs);
		return parallel.decoded;
	} catch (error) {
		console.warn('[DICOM] shared JPEG 2000 decode failed, decoding in one worker:', error);
		return null;
	}
}

export interface ScientificArrayProcessorConfig {
	workerFormat: 'sgi' | 'fits' | 'dicom' | 'netcdf' | 'czi' | 'nd2' | 'lif' | 'sdt' | 'zarr' | 'jxr' | 'jp2' | 'jxl' | 'jpeg';
	/**
	 * Keep the source bytes in the decode worker between requests. Worth it for
	 * formats where one file is decoded repeatedly to show different planes, and
	 * only safe when the parser copies out of the buffer instead of aliasing it.
	 */
	cacheSourceInWorker?: boolean;
	/**
	 * Decode from partial reads (`ranged-source.ts`) with the worker's
	 * `<ranged>-ranged` format: only the parts of the file a plane needs are
	 * read. Falls back to reading the file whole when ranges are unavailable.
	 */
	ranged?: 'nd2' | 'lif' | 'fits' | 'netcdf' | 'dicom';
	/**
	 * Let several workers share a large JPEG 2000 frame. DICOM only: the
	 * decode worker hands such a frame over instead of decoding it alone.
	 */
	sharesJpeg2000?: boolean;
	formatLabel: string;
	formatType: 'sgi' | 'fits' | 'dicom' | 'netcdf' | 'czi' | 'nd2' | 'lif' | 'sdt' | 'zarr' | 'jxr' | 'jp2' | 'jxl' | 'jpg' | 'png';
	/**
	 * Report a different format type for some files. JPEG XL is the only user:
	 * an 8-bit .jxl is a photograph and wants gamma mode, while a float .jxl
	 * carries scene-referred values that gamma mode's [0, 1] would clip, so the
	 * two need different per-format defaults. Every other format here answers
	 * with one type regardless of what it decoded.
	 */
	formatTypeFor?: (numericDomain: ScientificDecodedImage['numericDomain']) => string;
	parse: (buffer: ArrayBuffer, options?: Record<string, any>) => ScientificDecodedImage | Promise<ScientificDecodedImage>;
	/**
	 * Read the file's complete tag listing for the Metadata panel. Called only
	 * while the panel is open, once per file; DICOM is the user.
	 */
	metadataTags?: (src: string) => Promise<{ tags: TagEntry[], note?: string }>;
}

/** Samples held with their rows in reverse of the stored order (`netcdfNorthUp`). */
const reversedRows = new WeakSet<object>();

/** Reverse the order of the rows in place. */
function reverseRows(data: ScientificDecodedImage['data'] | Float64Array, rowLength: number): void {
	const spare = data.slice(0, rowLength);
	for (let top = 0, bottom = data.length - rowLength; top < bottom; top += rowLength, bottom -= rowLength) {
		spare.set(data.subarray(top, top + rowLength));
		data.copyWithin(top, bottom, bottom + rowLength);
		data.set(spare, bottom);
	}
}

/**
 * Shared renderer/lifecycle adapter for self-describing arrays.
 *
 * Most members are scientific dataset formats with plane navigation; JPEG XR
 * and JPEG XL are here because they are the same shape of problem — a Rust
 * decode returning samples of whatever type the file declares — minus the
 * navigation, which costs nothing when the decoder reports no selectors.
 */
export class ScientificArrayProcessor extends PfmProcessor {
  captureDecoded(): DecodedSnapshot | null {
      if (!this._lastRaw?.data)
          return null;
      const loadedSrc = this._loadedSrc;
      const raw = { image: this._lastRaw, metadata: { ...this.metadata }, numericDomain: { ...this.numericDomain } };
      const { width, height } = raw.image;
      const decodedStats = this._decodedStats;
      const displayTransform = this._displayTransform;
      return { width, height, bytes: retainedBytes(raw, decodedStats), restore: () => {
              const image = raw.image;
              if (!image?.data) {
                  return;
              }
              this._lastRaw = image;
              this._loadedSrc = loadedSrc;
              this.metadata = raw.metadata;
              this.numericDomain = raw.numericDomain;
              this._decodedStats = decodedStats;
              this._displayTransform = displayTransform;
              this._orientRows();
              this._cachedStats = undefined;
              this._isInitialLoad = true;
              this._pendingRenderData = { displayData: image.data, width: image.width, height: image.height, channels: image.channels };
          } };
  }

  resetForNewFile(): void {
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this._lastRaw = null;
    this._postedRangeLabel = '';
    if (!this._keepRangeChoice) { this._rangeChoice = ''; }
  }

  /** The label picked from `autoRanges`; empty is the first one. It belongs to the open file. */
  _rangeChoice = '';
  _keepRangeChoice = false;

  /** The ranges Auto mode can use for the shown image, the default first. */
  get autoRanges(): AutoRange[] {
      return this._lastRaw ? autoRanges(this.metadata) : [];
  }

  setAutoRange(label: string): void {
      if (label === KEPT_RANGE) { return; }
      if (label !== FIT_PLANE.label) { this._rangeChoice = label; }
      this.heldRange.refit();
  }

  /** The range kept from plane to plane (`keepPlaneRange`). */
  heldRange = new HeldRange();

  _rangeDrawn(range: { min: number, max: number } | undefined): void {
      this.heldRange.drawn(range);
  }

  /** Runs `step`, which opens another slice of the same series, with the picked range kept. */
  keepRangeChoice(step: () => void): void {
      this._keepRangeChoice = true;
      try { step(); } finally { this._keepRangeChoice = false; }
  }

  _suggestedRange(): AutoRange | null {
      const { selectedIndices, frameIndex, variable, projection } = this.metadata;
      const held = this._lastRaw && this.heldRange.at(JSON.stringify([this._loadedSrc, selectedIndices, frameIndex, variable, projection]), planeQuantity(this.metadata));
      if (held) { return { label: KEPT_RANGE, range: held }; }
      const ranges = this.autoRanges;
      return ranges.find(range => range.label === this._rangeChoice) ?? ranges[0] ?? null;
  }

  get activeImage(): ActiveImage {
      // DICOM Pixel Padding: pixels outside the scanned area. The decoder leaves
      // them out of the value range; statistics and the histogram do so too.
      const { unit, uptake, paddingMin, paddingMax } = this.metadata;
      return { stats: this._suggestedRange()?.range ?? this._cachedStats, histogram: this._lastRenderHistogram, typeMin: this.numericDomain.typeMin,
          ...(typeof unit === 'string' ? { unit } : {}),
          ...(typeof uptake?.factor === 'number' ? { uptakeFactor: uptake.factor } : {}),
          ...(typeof paddingMin === 'number' && paddingMin === paddingMax ? { nodataValue: paddingMin } : {}),
          // Every sample type is drawn through the float path; see _toImageDataFloat.
          display: this._lastRaw ? { channels: this._lastRaw.channels, isFloat: true, inverted: !!this._displayMirror(this.numericDomain.typeMin, this.numericDomain.typeMax), gammaMax: this._gammaMaximum() } : undefined,
          ...(this._labels ? { labels: imageRaster({ ...this._lastRaw!, data: this._labels, channels: 1 }, { isFloat: false, typeMax: 65535, sourceNumericType: 'uint16' }) } : {}),
          raster: imageRaster(this._lastRaw && { ...this._lastRaw, data: this._labels ? this._lastRaw.data : this._lastRaw.exactData ?? this._lastRaw.data }, { isFloat: true, typeMax: this.numericDomain.typeMax, sourceNumericType: this.numericDomain.sourceNumericType }),
          readPixel: (x, y, width, height) => this.getColorAtPixel(x, y, width, height), pixelDisplay: 'float', cfaPattern: this.metadata.cfaPattern };
  }

	config: ScientificArrayProcessorConfig;
	metadata: Record<string, any> = {};
	/**
	 * The label numbers of a palette segmentation (DICOM label map), which the
	 * decoder hands over beside the colours it paints them with.
	 */
	get _labels(): Float64Array | undefined {
		return this.metadata.labelNames ? this._lastRaw?.exactData : undefined;
	}

	getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
		const labels = this._labels;
		if (!labels || !this._lastRaw) {
			const value = super.getColorAtPixel(x, y, naturalWidth, naturalHeight);
			// A turned map also names the row the value has in the file.
			if (!value || !this.rowsReversed) { return value; }
			const [rowAxis] = this.metadata.pictureAxes ?? [];
			return `${value} (${rowAxis ? `${rowAxis} index` : 'stored row'} ${naturalHeight - 1 - y})`;
		}
		if (this._lastRaw.width !== naturalWidth || this._lastRaw.height !== naturalHeight) { return ''; }
		const label = labels[y * naturalWidth + x];
		if (label === undefined) { return ''; }
		const name = this.metadata.labelNames[label];
		return name ? `${label} (${name})` : String(label);
	}

	/** Source key the decode worker is believed to still hold, if any. */
	_workerCachedSource = '';
	numericDomain: ScientificDecodedImage['numericDomain'] = {
		bitsPerSample: 32,
		sampleFormat: 3,
		typeMin: 0,
		typeMax: 1,
		sourceNumericType: 'float32',
	};

	constructor(settingsManager: SettingsManager, vscode: VsCodeApi, config: ScientificArrayProcessorConfig) {
		super(settingsManager, vscode);
		this.config = config;
	}

	/** The file the current plane was decoded from. */
	_loadedSrc = '';
	/** The file whose `decodeWarning` was shown last. */
	_warnedSrc = '';
	_metadataTags: { src: string, header?: { tags: TagEntry[], note?: string }, error?: string } | null = null;

	/**
	 * The file's full tag listing for the Metadata panel, if this format has
	 * one. The first call for a file starts the read and answers with a note;
	 * `onReady` runs when the listing (or its failure) arrives. `src` names a
	 * file that has a header but no picture to load.
	 */
	metadataTags(onReady: () => void, src = this._loadedSrc): { tags: TagEntry[], note?: string } {
		const read = this.config.metadataTags;
		if (!read || !src) { return { tags: Array.isArray(this.metadata.tags) ? this.metadata.tags : attributeTags(this.metadata.attributes) }; }
		if (this._metadataTags?.src !== src) {
			const entry: NonNullable<ScientificArrayProcessor['_metadataTags']> = { src };
			this._metadataTags = entry;
			read(src)
				.then(header => { entry.header = header; }, error => { entry.error = String(error?.message || error); })
				.finally(() => { if (this._metadataTags === entry) { onReady(); } });
		}
		const entry = this._metadataTags!;
		if (entry.header) { return entry.header; }
		if (entry.error) { return { tags: [], note: `Could not read the full header: ${entry.error}` }; }
		return { tags: [], note: 'Reading the full header…' };
	}

	_rangedFile: RangedFile | null = null;
	_rangedTried = '';

	async load(src: string, decodeOptions: Record<string, any> = {}) {
		const { projection, ...planeOptions } = decodeOptions;
		const decoded = await this._project(src, await this._decodePlane(src, planeOptions), projection);
		this._loadedSrc = src;
		return this.finishLoad(decoded, decodeOptions);
	}

	/** Told which plane a projection is reading. */
	onProjectionProgress: ((done: number, total: number) => void) | null = null;

	/** The axes whose planes can be shown as one picture. */
	projectionAxes(): string[] {
		// The time bins of a lifetime histogram have their own modes.
		return this._lastRaw && this.config.workerFormat !== 'sdt' ? projectableAxes(this.metadata) : [];
	}

	/** SDT: photon counts per time bin at the shown block and channel, summed over rows of pixels (`y, x, length`). */
	async decayCurve(curveSpans: Uint32Array): Promise<Float64Array> {
		const decoded = await this.decodeAgain({ indices: this.metadata.selectedIndices, curveSpans });
		return (decoded as unknown as { curve: Float64Array }).curve;
	}

	/** `shown` with its siblings along the projected axis, or `shown` itself without a projection. */
	protected async _project(src: string, shown: ScientificDecodedImage, projection?: PlaneProjection): Promise<ScientificDecodedImage> {
		if (!projection) { return shown; }
		const indices = shown.metadata?.selectedIndices as Record<string, number> || {};
		return projectPlanes(shown, projection,
			index => this._decodePlane(src, { indices: { ...indices, [projection.axis]: index } }),
			{ signal: this.loadSignal, onProgress: (done, total) => this.onProjectionProgress?.(done, total) });
	}

	/**
	 * The channels of a file that stores each one behind the `C` selector, for
	 * the composite; null when the shown plane is the whole picture. A colour
	 * plane, or a mosaic shown level by level, has no axis.
	 */
	channelAxis(): ChannelAxis | null {
		const raw = this._lastRaw;
		const src = this._loadedSrc;
		const selector = this.metadata.selectors?.find((entry: { name: string }) => entry.name === 'C');
		if (!raw || !src || raw.channels !== 1 || !(selector?.size > 1)) { return null; }
		const { C: current = 0, ...position } = this.metadata.selectedIndices as Record<string, number> || {};
		const projection: PlaneProjection | undefined = this.metadata.projection;
		// Any plane of the projected axis stands for all of them.
		if (projection) { delete position[projection.axis]; }
		return {
			count: selector.size,
			current,
			names: this.metadata.channelNames || selector.labels || [],
			colors: distinctChannelColors((this.metadata.channelColors || []).map((color: string) => color || undefined)),
			position: JSON.stringify({ ...position, projection }),
			decode: async channel => {
				const decoded = channel === current ? { ...raw, metadata: this.metadata }
					: await this._project(src, await this._decodePlane(src, { indices: { ...position, C: channel } }), projection);
				return { data: decoded.data, width: decoded.width, height: decoded.height, channels: decoded.channels, notice: decoded.metadata?.notice };
			},
		};
	}

	/** Decode one plane without showing it. */
	async _decodePlane(src: string, decodeOptions: Record<string, any>): Promise<ScientificDecodedImage> {
		const signal = this.loadSignal;
		if (this.config.ranged && this.decodeWorker) {
			const decoded = await this._loadRanged(src, decodeOptions);
			if (decoded) { return decoded; }
		}
		return this._decodeWhole(src, decodeOptions, signal);
	}

	/** Show what `load` decoded. A subclass may read more of the picture first. */
	protected async finishLoad(decoded: ScientificDecodedImage, _decodeOptions: Record<string, any>) {
		return this._adoptDecoded(decoded);
	}

	/** Decode the loaded file with other options, reading it as `load` did. Keeps nothing. */
	protected async decodeAgain(decodeOptions: Record<string, any>, signal?: AbortSignal): Promise<ScientificDecodedImage> {
		return this._rangedFile && this.decodeWorker
			? this._rangedFile.decode(this.decodeWorker, this.config.ranged!, decodeOptions, signal, false)
			: this._decodeWhole(this._loadedSrc, decodeOptions, signal);
	}

	/** Decode on several workers, leaving `buffer` as it is, or null to use one. */
	protected async decodeInParts(_buffer: ArrayBuffer, _decodeOptions: Record<string, any>, _signal?: AbortSignal): Promise<ScientificDecodedImage | null> {
		return null;
	}

	private async _decodeWhole(src: string, decodeOptions: Record<string, any>, signal?: AbortSignal): Promise<ScientificDecodedImage> {
		// When the worker still holds this file, send no bytes at all: refetching
		// a large stack per plane costs far more than the decode does. On a miss
		// the worker fails the request and decodeWithFallback refetches.
		const cacheKey = this.config.cacheSourceInWorker ? src : '';
		const reuseWorkerSource = !!cacheKey
			&& this._workerCachedSource === cacheKey
			&& !!this.decodeWorker?.canDecode(this.config.workerFormat);
		this.decodeWorker?.prepare?.(this.config.workerFormat);
		const buffer = reuseWorkerSource
			? new ArrayBuffer(0)
			: await DecodeWorkerClient.fetchArrayBuffer(src, signal, this.config.workerFormat);
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		const split = reuseWorkerSource ? null : await this.decodeInParts(buffer, decodeOptions, signal);
		if (split) {
			this._workerCachedSource = '';
			return split;
		}
		const options = cacheKey ? { ...decodeOptions, sourceCacheKey: cacheKey } : decodeOptions;
		const decode = (bytes: ArrayBuffer, extra: Record<string, any> = {}) => DecodeWorkerClient.decodeWithFallback(
			this.decodeWorker,
			this.config.workerFormat,
			bytes,
			src,
			signal,
			(localBuffer, opts) => this.config.parse(localBuffer, opts),
			{ ...options, ...extra },
		);
		let decoded: ScientificDecodedImage;
		try {
			decoded = await decode(buffer, this.config.sharesJpeg2000 && cacheKey ? { jpeg2000SharesMinBytes: minParallelJpeg2000Bytes() } : {});
			const { jpeg2000Frame } = decoded as { jpeg2000Frame?: Jpeg2000Frame };
			if (jpeg2000Frame) {
				// The worker kept the file, so it can still decode the frame alone.
				decoded = await decodeJpeg2000Frame(jpeg2000Frame) ?? await decode(new ArrayBuffer(0));
				if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
			}
		} catch (error) {
			// Never let a stale cache assumption strand the next load.
			this._workerCachedSource = '';
			throw error;
		}
		// The worker lets go of a file that holds a single plane.
		this._workerCachedSource = decoded.sourceRetained === false ? '' : cacheKey;
		return decoded;
	}

	/** The ranged decode of `src`, or null to read it whole instead. */
	async _loadRanged(src: string, decodeOptions: Record<string, any>): Promise<ScientificDecodedImage | null> {
		const signal = this.loadSignal;
		const worker = this.decodeWorker!;
		const booting = worker.whenBooting?.();
		if (booting) { await booting; }
		if (!worker.canDecode(`${this.config.ranged}-ranged`)) { return null; }
		if (this._rangedTried !== src) {
			this._rangedTried = src;
			// A file the host already sends whole needs no reads of its own.
			this._rangedFile = this.config.ranged === 'nd2' ? await RangedFile.open(src, signal)
				: this.config.ranged === 'lif' ? await this._openLeica(src, worker, signal)
				: isSourceOffered(src) ? null : await (this.config.ranged === 'dicom' ? RangedFile.openDicom(src, signal) : RangedFile.openDataset(src, signal));
		}
		const file = this._rangedFile;
		if (!file) { return null; }
		const started = performance.now();
		const readBefore = file.bytesRead;
		try {
			const decode = (extra: Record<string, any> = {}) => file.decode(worker, this.config.ranged!, { ...decodeOptions, ...extra }, signal);
			let decoded = await decode(this.config.sharesJpeg2000 ? { jpeg2000SharesMinBytes: minParallelJpeg2000Bytes() } : {});
			if (decoded.jpeg2000Frame) {
				decoded = await decodeJpeg2000Frame(decoded.jpeg2000Frame) ?? await decode();
				signal?.throwIfAborted();
			}
			PerfTrace.detail(`${this.config.ranged}-ranged-read+decode`, performance.now() - started);
			PerfTrace.note(`${this.config.ranged}-ranged-bytes`, `${((file.bytesRead - readBefore) / 1048576).toFixed(1)}MB of ${(file.size / 1048576).toFixed(0)}MB in ${file.lastRoundTrips} reads`);
			this._workerCachedSource = '';
			return decoded;
		} catch (error) {
			if (signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) { throw error; }
			// The same decoder gives the same answer for the whole file.
			if (error instanceof DecoderVerdict) { throw error; }
			console.warn(`[${this.config.formatLabel}] ranged read failed, reading the file whole:`, error);
			this._rangedFile = null;
			return null;
		}
	}

	/** A LIF or LOF, or the files of a LAS X project, whose XML begins with none of the binary signatures. */
	private async _openLeica(src: string, worker: DecodeWorkerLike, signal?: AbortSignal): Promise<RangedFile | null> {
		const file = await RangedFile.open(src, signal);
		// Old VS Code resource servers send the entire file for every Range.
		// Without a usable probe, a project still needs its XML and siblings.
		const isProject = file ? [0x3c, 0xef, 0xfe, 0xff].includes(file.firstByte ?? 0)
			: ['xlef', 'xlcf', 'xlif'].includes(extensionOf(this.settingsManager.settings.resourceUri || src));
		if (!isProject) { return file; }
		const { openLasXProject } = await import('./las-x-project.js');
		const { file: project, missing } = await openLasXProject(src, worker, signal, !!file);
		if (missing.length) {
			const more = missing.length > 3 ? ` and ${missing.length - 3} more` : '';
			this.vscode.postMessage({ type: 'showMessage', level: 'warning',
				message: `This LAS X project is shown without the images whose files could not be read: ${missing.slice(0, 3).join(', ')}${more}` });
		}
		return project;
	}

	/** Whether the shown rows are the stored ones in reverse order. */
	get rowsReversed(): boolean { return !!this._lastRaw && reversedRows.has(this._lastRaw.data); }

	/** `netcdfNorthUp` asks for other rows and columns than the decoder was asked for. */
	get mapOutdated(): boolean {
		return this.rowOrderOutdated || !!(this.settingsManager.settings.netcdfNorthUp === false ? this.metadata.pictureAxes : this.metadata.sidewaysMap);
	}

	/** A map stored from the south pole up is drawn with north at the top, unless `netcdfNorthUp` is off. */
	get rowOrderOutdated(): boolean {
		const reverse = this.metadata.rowsSouthFirst === true && this.settingsManager.settings.netcdfNorthUp !== false;
		return !!this._lastRaw && reverse !== this.rowsReversed;
	}

	private _orientRows(): void {
		if (!this._lastRaw || !this.rowOrderOutdated) { return; }
		const { data, exactData, width, channels } = this._lastRaw;
		const reversed = this.rowsReversed;
		reverseRows(data, width * channels);
		if (exactData) { reverseRows(exactData, width * channels); }
		if (reversed) { reversedRows.delete(data); } else { reversedRows.add(data); }
	}

	/** Keep a decoded plane and hand the viewer its canvas (deferred on first load). */
	_adoptDecoded(decoded: ScientificDecodedImage, formatInfoSize?: { width: number, height: number }): ImageLoadResult {
		this._cachedStats = undefined;
		this._decodedStats = decoded.stats;
		this.metadata = decoded.metadata || {};
		this.numericDomain = decoded.numericDomain;
		this._displayTransform = decoded.displayProfile
			? displayTransform(decoded.displayProfile, decoded.channels === 4 ? 3 : decoded.channels) ?? undefined : undefined;
		this._lastRaw = {
			width: decoded.width,
			height: decoded.height,
			data: decoded.data,
			...(decoded.exactData ? { exactData: decoded.exactData } : {}),
			channels: decoded.channels,
		};
		this._orientRows();

		// A picture with missing parts must not pass for a complete one.
		if (this.metadata.decodeWarning && this._warnedSrc !== this._loadedSrc) {
			this.vscode.postMessage({ type: 'showMessage', level: 'warning', message: this.metadata.decodeWarning });
		}
		if (this._warnedSrc !== this._loadedSrc) { reportIncompleteImage(this.vscode, this.metadata.incomplete); }
		this._warnedSrc = this._loadedSrc;

		const canvas = document.createElement('canvas');
		canvas.width = decoded.width;
		canvas.height = decoded.height;
		this._postScientificFormatInfo(formatInfoSize ? { ...decoded, ...formatInfoSize } : decoded);

		if (this._isInitialLoad) {
			this._pendingRenderData = {
				displayData: decoded.data,
				width: decoded.width,
				height: decoded.height,
				channels: decoded.channels,
			};
			return { canvas, imageData: new ImageData(1, 1) };
		}

		return {
			canvas, imageData: null,
			renderPlane: (targetCanvas?: HTMLCanvasElement) => {
				const imageData = this._toImageDataFloat(decoded.data, decoded.width, decoded.height, decoded.channels, this._withNumericDomain({ targetCanvas }));
				this.vscode.postMessage({ type: 'refresh-status' });
				return { imageData, usedWebGL: this._lastRenderUsedWebGL };
			},
		};
	}

	/** The metadata panel lists `metadata` itself; only its objects are worded here. */
	metadataFields(): Record<string, string> {
		const { incomplete, uptake } = this.metadata;
		return {
			...extraMetadataFields({ incomplete }),
			...(uptake ? { SUV: uptake.missing ? `not available: ${uptake.missing}` : `value × ${Number(uptake.factor.toPrecision(6))} (${uptake.basis})` } : {}),
		};
	}

	_postScientificFormatInfo(decoded: Pick<ScientificDecodedImage, 'width' | 'height' | 'channels'> & { metadata?: Record<string, any> }) {
		// The attributes, Exif tags and XML are only for the metadata panel, overlays and sides for the image.
		const { overlays: _overlays, sides: _sides, attributes: _attributes, tags: _tags, xml: _xml, ...metadata } = decoded.metadata || this.metadata;
		// More than four JPEG 2000 components, or a fourth that is not opacity: bands, not a colour picture.
		const bands = metadata.extraSamplesAreAlpha === false || metadata.components > 4;
		this.vscode.postMessage({
			type: 'formatInfo',
			value: {
				width: decoded.width,
				height: decoded.height,
				compression: 'none',
				photometricInterpretation: decoded.channels >= 3 ? 2 : 1,
				planarConfig: 1,
				samplesPerPixel: decoded.channels,
				bitsPerSample: this.numericDomain.bitsPerSample,
				sampleFormat: this.numericDomain.sampleFormat,
				typeMin: this.numericDomain.typeMin,
				typeMax: this.numericDomain.typeMax,
				gammaMax: this._gammaMaximum(),
				sourceNumericType: this.numericDomain.sourceNumericType,
				floatCarrier: true,
				formatLabel: this.config.formatLabel,
				formatType: this.config.formatTypeFor?.(this.numericDomain) ?? pictureFormat(this.config.formatType, {
					...this.numericDomain, channels: bands ? 1 : decoded.channels, hdrWhite: metadata.hdrWhite, palette: metadata.paletteEntries,
				}),
				isInitialLoad: this._isInitialLoad,
				...metadata,
			},
		});
	}

	/**
	 * DICOM MONOCHROME1 means the lowest value is white. The decoder keeps the
	 * stored (rescaled) samples so the picker and statistics report what the
	 * file holds; only the display is inverted across the full value range.
	 * A colormap is a value-to-colour key of its own and reads stored values.
	 */
	_displayMirror(typeMin: number, typeMax: number): { pivot: number, isFloat: boolean } | null {
		if (this.metadata?.photometric !== 'MONOCHROME1') { return null; }
		const colormap = this.settingsManager.settings.displayColormap;
		if (colormap && colormap !== 'none') { return null; }
		if (!Number.isFinite(typeMin) || !Number.isFinite(typeMax) || typeMax <= typeMin) { return null; }
		return { pivot: typeMin + typeMax, isFloat: this.numericDomain.sampleFormat === 3 };
	}

	renderWithSettings(renderOptions: DeferredRenderOptions = {}): ImageData | null {
		if (!this._lastRaw) { return null; }
		const { width, height, data, channels } = this._lastRaw;
		return this._toImageDataFloat(data, width, height, channels, this._withNumericDomain(renderOptions));
	}

	/** The white of gamma mode where it is not the largest value of the sample type. */
	_gammaMaximum(): number | undefined {
		return typeof this.metadata.hdrWhite === 'number' ? this.metadata.hdrWhite : this._cameraMaximum();
	}

	/**
	 * The largest value a 9 to 15-bit camera can store, for samples kept in 16
	 * bits: the white of gamma mode. Undefined if a sample is above it, as some
	 * processing leaves the camera's bit depth in the file, and for a scene,
	 * whose samples are not all known.
	 */
	_cameraMaximum(): number | undefined {
		const bits = Number(this.metadata.significantBits);
		const { sampleFormat, bitsPerSample } = this.numericDomain;
		if (sampleFormat !== 1 || bitsPerSample !== 16 || !(bits > 8 && bits < 16) || this.metadata.pyramidLevels) { return undefined; }
		const maximum = 2 ** bits - 1;
		const brightest = this._decodedStats?.max;
		return brightest !== undefined && brightest <= maximum ? maximum : undefined;
	}

	/**
	 * The samples display as float32 whatever type carries them (integers of up
	 * to 16 bits may arrive as such), so nothing downstream infers the type
	 * range from the carrier — `_toImageDataFloat` falls back to
	 * [0, 1], the float default. Every render this class performs must therefore
	 * state the decoded domain explicitly.
	 */
	_withNumericDomain(renderOptions: DeferredRenderOptions): DeferredRenderOptions {
		return {
			...renderOptions,
			typeMin: this.numericDomain.typeMin,
			typeMax: this.numericDomain.typeMax,
			gammaMax: this._gammaMaximum(),
			// A band beyond the colours is opacity only if the file says so.
			...(typeof this.metadata.extraSamplesAreAlpha === 'boolean'
				? { extraSamplesAreAlpha: this.metadata.extraSamplesAreAlpha } : {}),
		};
	}

	/**
	 * The initial render is deferred until the extension has applied this
	 * format's default settings, and the base implementation passes the
	 * caller's options through untouched. That loses the numeric domain, which
	 * matters for the one default that consumes it: an integer JPEG XL opens in
	 * gamma mode, whose range IS the type range, so a uint16 image normalized
	 * against [0, 1] rendered white above a value of 1. The formats that open
	 * in auto-normalize took their range from the data statistics instead and
	 * hid the same omission.
	 */
	performDeferredRender(renderOptions: DeferredRenderOptions = {}): ImageData | null {
		// The first image is decoded before the host has sent its settings.
		this._orientRows();
		return super.performDeferredRender(this._withNumericDomain(renderOptions));
	}
}
