import { paddedSampleText } from './number-text.js';
import { imageRaster, retainedBytes, type ActiveImage, type DecodedSnapshot } from './active-image.js';
"use strict";
import { NormalizationHelper, ImageRenderer, ImageStatsCalculator } from './normalization-helper.js';
import { resolveNanColor } from './nan-color.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import { WebGL2FloatRenderer } from './webgl2-float-renderer.js';
import { parseAllTagsJson } from './tiff-tag-utils.js';
import type { ImageSettings } from './settings-manager.js';
import type { SettingsManager } from './settings-manager.js';
import type { TagEntry } from './tiff-tag-utils.js';
import type { DeferredRenderOptions, RenderOptions, Stats } from './types.js';
import { incompleteImage, incompleteImageText, reportIncompleteImage } from './incomplete-image.js';
import { decodeExrLocal } from './main-thread-decode.js';
import { isColorPicture } from './exr-color.js';
import { convertToSrgb } from './light-view.js';
import { shownWith, type ViewSwitch } from './view-switches.js';
import { exrFrame, placeInFrame, type ExrFrame } from './exr-frame.js';
import { tryParallelExrDecode } from './exr-parallel-decode.js';

type VsCodeApi = { postMessage: (msg: any) => any };

/**
 * Shape of the raw EXR data cached on the processor instance:
 * - width, height
 * - data: Float32Array | Uint16Array
 * - channels: 1 (grayscale), 3 (RGB), or 4 (RGBA)
 * - type: the file's sample type (1014 = uint32, 1015 = float32, 1016 = float16)
 * - format: Color format (1023 = RGBA, 1028 = Red/Grayscale)
 */
interface ExrImageData {
	width: number;
	height: number;
	data: Float32Array | Uint16Array;
	channels: number;
	type: number;
	format: number;
	isFloat: boolean;
	/** The samples of an integer image with values that `data` rounds. */
	exactData?: Uint32Array;
	channelNames: string[];
	/**
	 * RGB without an alpha channel, stored as three samples per pixel. The
	 * viewer still shows the opaque alpha it always reported, so the readout,
	 * channel counts and source-sample consumers are unchanged.
	 */
	impliedAlpha: boolean;
	/** Chromaticities of a colour picture that is not in Rec. 709: x and y of red, green, blue and white. */
	primaries?: Float32Array;
	/** `data` in sRGB primaries, while the picture is shown converted. */
	converted?: Float32Array;
	/** The file stores a part of this frame; `framed` when `data` holds the whole frame. */
	frame?: ExrFrame & { storedWidth: number; storedHeight: number; framed: boolean };
}

/** The coordinates in the text of a `chromaticities` attribute, unless they are those of the screen. */
function otherPrimaries(chromaticities: string): Float32Array | undefined {
	if (!chromaticities || chromaticities.startsWith('Rec. 709')) { return undefined; }
	const points = chromaticities.slice(chromaticities.indexOf('red ')).match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)?.map(Number);
	// Some writers leave the attribute empty; a white point has a height.
	return points?.length === 8 && points[7] > 0 ? Float32Array.from(points) : undefined;
}

/** Three.js's codes for the sample types, which the decoder reports. */
const UINT_TYPE = 1014;
const HALF_TYPE = 1016;

function sampleTypeName(type: number | undefined): 'uint32' | 'float16' | 'float32' {
	return type === UINT_TYPE ? 'uint32' : type === HALF_TYPE ? 'float16' : 'float32';
}

/** Largest file kept in memory while its channels are browsed. */
const MAX_KEPT_SOURCE_BYTES = 128 * 1024 * 1024;

/**
 * EXR Processor Module
 * Handles OpenEXR image processing, normalization, and HDR tone mapping
 */
export class ExrProcessor {
  captureDecoded(): DecodedSnapshot | null {
      const raw = this.rawExrData;
      if (!raw?.data)
          return null;
      const { width, height } = raw;
      const tags = this._lastAllTags;
      const metadata = this.metadata;
      const preferred = this.preferredChannelLabel;
      // Picking another layer since makes a decode show that layer instead.
      return { width, height, bytes: retainedBytes(raw, tags, metadata), stillCurrent: () => this.preferredChannelLabel === preferred
              && (!raw.primaries || !!raw.converted === shownWith.convertPrimaries)
              && (!raw.frame || raw.frame.framed === shownWith.fullFrame), restore: () => {
              this.rawExrData = raw;
              this._lastAllTags = tags;
              this.metadata = metadata;
              this._cachedStats = undefined;
              this._isInitialLoad = true;
              this._pendingRenderData = {
                  width: raw.width,
                  height: raw.height,
                  data: raw.data,
                  channels: raw.channels,
                  type: raw.type,
                  format: raw.format
              };
          } };
  }

  resetForNewFile(): void {
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this.rawExrData = undefined; this._cachedStats = undefined;
    this.metadata = {};
    this._pickedSource = null;
  }

  renderWithSettings(options: DeferredRenderOptions = {}): ImageData | null {
    return this.updateSettings(this.settingsManager.settings, options);
  }

  get activeImage(): ActiveImage {
      const raw = this.rawExrData;
      return { stats: this._cachedStats, histogram: this._lastRenderHistogram, raster: imageRaster(raw && { ...raw, data: raw.exactData ?? raw.data }, { isFloat: true, typeMax: 1, sourceNumericType: sampleTypeName(raw?.type) }),
          // Integers are drawn through the float path as well.
          display: raw ? { channels: raw.channels, isFloat: true } : undefined,
          readPixel: (x, y) => {
              if (this.isOutsideStoredPart(x, y)) { return 'not stored'; }
              const values = this.getPixelValue(x, y);
              const text = raw?.type === UINT_TYPE ? String : paddedSampleText;
              return values ? Array.from(values, (v: number, i) => `${i === 3 && values.length === 4 ? 'α:' : ''}${text(v)}`).join(' ') : '';
          }, pixelDisplay: 'float', impliedAlpha: raw?.impliedAlpha ? 1 : undefined, premultipliedAlpha: raw?.channels === 4 || raw?.channels === 2 };
  }

	settingsManager: SettingsManager;
	vscode: VsCodeApi;
	/** Title of the plane-navigation overlay, which drives the "Channels" selector. */
	readonly config = { formatLabel: 'EXR' } as const;
	/**
	 * The Rust decoder's "Channels" selector (`selectors` / `selectedIndices`,
	 * the contract CZI/ND2/LIF/SDT share): the default display first, then
	 * each other layer or channel of the file.
	 */
	metadata: Record<string, any> = {};
	/**
	 * The "Channels" label last picked (empty: the default display), shown
	 * by name in the next file that has it. It lives as long as the viewer.
	 */
	preferredChannelLabel = '';
	/**
	 * Remember a "Channels" pick when it is made, not when its decode finishes:
	 * a file switch already on its way aborts that decode, and the next file
	 * should still open on the layer the user picked last.
	 */
	notePlanePick(selector: string, index: number, labels?: readonly string[]): void {
		if (selector !== 'Channels') return;
		if (index <= 0) this.preferredChannelLabel = '';
		else if (typeof labels?.[index] === 'string') this.preferredChannelLabel = labels[index];
	}
	/**
	 * The open file's bytes, kept from the first channel picked by hand: who
	 * picks one picks more, and need not wait for the file again each time.
	 */
	private _pickedSource: { src: string; bytes: ArrayBuffer } | null = null;
	_lastRaw: any;
	/** EXR header attributes, for the Metadata panel (Rust decode path only) */
	_lastAllTags: TagEntry[];
	_pendingRenderData: any;
	_isInitialLoad: boolean;
	_cachedStats: Stats | undefined;
	/**
	 * The shown image's range is known but the host has not been told yet: the
	 * decoder supplies it, so no scan in this processor would report it.
	 */
	_statsUnreported = false;
	_lastRenderHistogram: any;
	_lastRenderUsedWebGL: boolean;
	_webglRenderer: WebGL2FloatRenderer;
	loadSignal: AbortSignal | undefined;
	decodeWorker: DecodeWorkerClient | null;
	rawExrData?: ExrImageData;
	_lastDecodeInfo: { engine: string; durationMs: number } | null;

	constructor(settingsManager: SettingsManager, vscode: VsCodeApi) {
		this.settingsManager = settingsManager;
		this.vscode = vscode;
		this._lastRaw = null; // { width, height, data: Float32Array }
		this._lastAllTags = [];
		this._pendingRenderData = null; // Store data waiting for format-specific settings
		this._isInitialLoad = true; // Track if this is the first render
		this._cachedStats = undefined; // Cache for min/max stats (only used in stats mode)
		this._lastRenderHistogram = null;
		this._lastRenderUsedWebGL = false;
		this._webglRenderer = new WebGL2FloatRenderer();
		this.loadSignal = undefined; // Set before each load; aborts the fetch when a newer image switch supersedes it
		this.decodeWorker = null; // Off-thread decoder, set by imagePreview.js; null falls back to local decoding
		this._lastDecodeInfo = null;
	}

	/**
	 * Clamp a value between min and max
	 */
	clamp(value: number, min: number, max: number): number {
		return Math.min(Math.max(value, min), max);
	}

	/**
	 * Get NaN color based on settings
	 */
	_getNanColor(settings: ImageSettings): { r: number; g: number; b: number; a: number } {
		// One resolver for every format; see nan-color.ts.
		return resolveNanColor(settings);
	}



	/**
	 * Process EXR file from URL
	 */
	async load(src: string, options: { indices?: Record<string, number> } = {}): Promise<{ canvas: HTMLCanvasElement; imageData: ImageData; exrData: ExrImageData }> {
		const loadSignal = this.loadSignal;
		// Which "Channels" group to show; 0 is the file's default display.
		const requestedGroup = Number(options.indices?.Channels ?? 0);
		const channelGroup = Number.isInteger(requestedGroup) && requestedGroup > 0 ? requestedGroup : 0;
		// A picked group is shown as asked. Opening another file (the next
		// frame of a render sequence) shows the layer last picked, by name,
		// when that file has it.
		const picked = options.indices?.Channels !== undefined;
		const channelLabel = picked ? '' : this.preferredChannelLabel;
		// The local fallback is the same decoder: a file the worker found
		// damaged is damaged there too.
		const decodeOptions = { channelGroup, channelLabel, skipLocalWhenDamaged: true };
		try {
			this._lastDecodeInfo = null;
			// Invalidate stats cache for new image
			this._cachedStats = undefined;

			// The page bootstrap's speculative decode shows the default group.
			const speculative = channelGroup === 0 && !channelLabel
				? await DecodeWorkerClient.takeSpeculativeDecode(src, loadSignal, 'exr')
				: null;
			let exrResult: any;
			if (speculative?.ok) {
				exrResult = speculative.result;
			} else {
				if (!picked) { this._pickedSource = null; }
				// Decoding takes the buffer it is given, so the kept bytes are copied.
				const kept = this._pickedSource?.src === src ? this._pickedSource.bytes.slice(0) : null;
				let buffer = kept ?? (speculative?.buffer instanceof ArrayBuffer
					? speculative.buffer
					: await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'exr'));
				if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
				if (picked && !kept && !this._isInitialLoad) {
					this._pickedSource = buffer.byteLength <= MAX_KEPT_SOURCE_BYTES ? { src, bytes: buffer.slice(0) } : null;
				}
				let parallel: Awaited<ReturnType<typeof tryParallelExrDecode>> | null = null;
				try {
					parallel = await tryParallelExrDecode(buffer, this.decodeWorker, decodeOptions);
				} catch (error) {
					console.warn('[ExrProcessor] Parallel ZIP path failed, using the full decoder:', error);
				}
				if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
				if (parallel?.result) {
					exrResult = parallel.result;
				} else {
					buffer = parallel?.source instanceof ArrayBuffer && parallel.source.byteLength
						? parallel.source
						: buffer.byteLength ? buffer : await DecodeWorkerClient.fetchArrayBuffer(src, loadSignal, 'exr');
					// Planning a large file the block path cannot take (PIZ, B44,
					// tiles...) retires the worker to release the source it copied,
					// and its restart is only scheduled. Start it now, or the decode
					// below finds no worker and parses on the main thread instead.
					const worker = this.decodeWorker;
					if (worker && !worker.canDecode('exr')) {
						await (worker.whenBooting?.() ?? worker.start()).catch((): void => undefined);
						if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
					}
					// HTJ2K files (OpenEXR 3.4+) need the codec module's JPEG 2000
					// decoder; the worker asks for it and uses the same Rust EXR
					// reader. The main thread does so only if that fails.
					exrResult = await DecodeWorkerClient.decodeWithFallback(
						this.decodeWorker, 'exr', buffer, src, loadSignal, decodeExrLocal, decodeOptions);
				}
			}
			if (exrResult.decodedWith) {
				const decodeTimings = Array.isArray(exrResult.decodeTimings) ? exrResult.decodeTimings : [];
				const durationMs = decodeTimings.reduce((sum: number, timing: any) => {
					const value = Number(timing?.durationMs);
					return sum + (Number.isFinite(value) ? value : 0);
				}, 0);
				this._lastDecodeInfo = { engine: String(exrResult.decodedWith), durationMs };
			}

			let { width, height, data, exactData } = exrResult;
			const { format, type, channelNames, displayedChannels } = exrResult;
			this._lastAllTags = parseAllTagsJson(exrResult.allTagsJson);
			this.metadata = exrResult.metadata && typeof exrResult.metadata === 'object' ? exrResult.metadata : {};
			if (picked) {
				const shown = Number(this.metadata.selectedIndices?.Channels ?? 0);
				this.preferredChannelLabel = shown > 0 && typeof this.metadata.channelGroup === 'string' ? this.metadata.channelGroup : '';
			}

			// Determine channels based on format
			// RGBAFormat = 1023, RedFormat = 1028
			let channels: number;
			const pixelCount = width * height;
			if (Array.isArray(displayedChannels) && displayedChannels.length > 0 && data.length === pixelCount * displayedChannels.length) {
				channels = displayedChannels.length;
			} else if (format === 1023) { // RGBA
				channels = 4;
			} else if (format === 1028) { // Red (grayscale)
				channels = 1;
			} else {
				// Fallback: try to detect from data length
				const totalValues = data.length;
				channels = totalValues / pixelCount;
			}

			// The Rust decoder stores RGB without alpha as three samples per pixel
			// instead of padding a constant 1.0; RGBA output is always 1023 too.
			const impliedAlpha = format === 1023 && channels === 3;
			const shownChannels = impliedAlpha ? 4 : channels;

			const place = exrFrame(width, height, this._attribute('dataWindow'), this._attribute('displayWindow'));
			const frame = place && { ...place, storedWidth: width, storedHeight: height, framed: shownWith.fullFrame };
			if (frame?.framed) {
				const fill = { alpha: channels === 2 || channels === 4, integers: type === UINT_TYPE };
				data = placeInFrame(data, width, channels, frame, fill);
				if (exactData instanceof Uint32Array) {
					exactData = placeInFrame(exactData, width, channels, frame, fill, new Uint32Array(frame.width * frame.height * channels));
				}
				({ width, height } = frame);
			}

			// Create canvas
			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;

			// The Rust decoder computes min/max over the same channel convention as
			// calculateFloatStats while packing, so the JS scan below can be
			// skipped. Guarded on the channel count agreeing: the Rust range was
			// scanned over its own output_channels, and if this processor derived
			// a different count the scanned-channel sets could differ.
			const decoded = exrResult as { stats?: { min: number, max: number }, channels?: number };
			const decodedStats = (decoded.stats
				&& Number.isFinite(decoded.stats.min) && Number.isFinite(decoded.stats.max)
				&& (decoded.channels === undefined || decoded.channels === channels))
				? { min: decoded.stats.min, max: decoded.stats.max }
				: undefined;
			this._cachedStats = decodedStats;
			// A comparison peer reports nothing (see channelChange below).
			this._statsUnreported = this._isInitialLoad || options.indices !== undefined;

			// Store raw EXR data for pixel inspection and re-rendering
			this.rawExrData = {
				width,
				height,
				data: data, // Float32Array or Uint16Array
				...(exactData instanceof Uint32Array ? { exactData } : {}),
				...(frame ? { frame } : {}),
				channels,
				type,
				format,
				isFloat: true, // EXR is always floating point
				channelNames: channelNames || [], // Original EXR channel names
				impliedAlpha
			};
			const primaries = isColorPicture(displayedChannels) && channels >= 3 && data instanceof Float32Array
				? otherPrimaries(this._attribute('chromaticities')) : undefined;
			if (primaries) {
				this.rawExrData.primaries = primaries;
				if (shownWith.convertPrimaries) { await this._convertPrimaries(true); }
				if (loadSignal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
			}

			// Send format information to VS Code BEFORE rendering. A "Channels"
			// change re-sends it (not as an initial load) so the status bar
			// follows the shown channels, as other plane-navigated formats do.
			// A comparison peer (loaded without a selection) reports nothing.
			const channelChange = !this._isInitialLoad && options.indices !== undefined;
			if (this.vscode && channelChange) {
				this.vscode.postMessage({ type: 'formatInfo', value: this._formatInfo(width, height, shownChannels, type, channelNames, displayedChannels, false) });
			}
			if (this.vscode && this._isInitialLoad) {
				this.vscode.postMessage({ type: 'formatInfo', value: this._formatInfo(width, height, shownChannels, type, channelNames, displayedChannels, true) });
				reportIncompleteImage(this.vscode, exrResult.incomplete);

				// Store pending render data - will render when settings are updated
				this._pendingRenderData = { width, height, data, channels, type, format };

				// Return placeholder - actual rendering happens when settings update
				const placeholderImageData = new ImageData(1, 1);
				return {
					canvas: canvas,
					imageData: placeholderImageData,
					exrData: this.rawExrData
				};
			}

			// If not initial load, render immediately with current settings
			const imageData = this.renderExrToCanvas(this.settingsManager.settings);
			if (channelChange) { this.vscode?.postMessage({ type: 'refresh-status' }); }

			return {
				canvas: canvas,
				imageData: imageData,
				exrData: this.rawExrData
			};

		} catch (error) {
			if ((error as { name?: string } | null)?.name !== 'AbortError') {
				console.error('Error processing EXR:', error);
			}
			throw error;
		}
	}

	private _attribute(name: string): string {
		return String(this._lastAllTags.find(tag => tag.name === name)?.value ?? '');
	}

	/** Show a colour picture in other primaries as sRGB, or as stored again. */
	private async _convertPrimaries(on: boolean): Promise<boolean> {
		const raw = this.rawExrData;
		if (!raw?.primaries || !(raw.data instanceof Float32Array)) { return false; }
		shownWith.convertPrimaries = on;
		raw.converted = on ? raw.converted ?? await convertToSrgb(raw.data, raw.channels, raw.primaries) : undefined;
		return true;
	}

	/** Height of the file's pixels relative to their width. */
	private get _storedPixelAspect(): number {
		const widthToHeight = Number(this._attribute('pixelAspectRatio'));
		return widthToHeight >= 0.05 && widthToHeight <= 20 && Math.abs(widthToHeight - 1) > 0.001 ? 1 / widthToHeight : 1;
	}

	get pixelAspect(): number { return shownWith.pixelShape ? this._storedPixelAspect : 1; }

	/** Whether the pixel belongs to the frame but not to the part the file stores. */
	isOutsideStoredPart(x: number, y: number): boolean {
		const frame = this.rawExrData?.frame;
		return !!frame?.framed && (x < frame.x || y < frame.y || x >= frame.x + frame.storedWidth || y >= frame.y + frame.storedHeight);
	}

	get viewSwitches(): ViewSwitch[] {
		const raw = this.rawExrData;
		if (!raw) { return []; }
		const offered: ViewSwitch[] = [];
		if (raw.frame) {
			offered.push({ name: 'fullFrame', label: 'Show Full Frame', on: raw.frame.framed, reloads: true, set: async on => {
				shownWith.fullFrame = on;
				return true;
			} });
		}
		if (this._storedPixelAspect !== 1) {
			offered.push({ name: 'pixelShape', label: 'Show Real Pixel Shape', on: shownWith.pixelShape, set: async on => {
				shownWith.pixelShape = on;
				return true;
			} });
		}
		if (raw.primaries) {
			offered.push({ name: 'convertPrimaries', label: 'Convert Colors to sRGB', on: !!raw.converted, set: on => this._convertPrimaries(on) });
		}
		return offered;
	}

	/** The Metadata panel's summary; every header attribute is listed below it. */
	metadataFields(): Record<string, string> {
		const raw = this.rawExrData;
		if (!raw) { return {}; }
		const attribute = (name: string) => this._attribute(name);
		const fields: Record<string, string> = {
			'Dimensions': `${raw.width} x ${raw.height}`,
			'Channels': String(raw.impliedAlpha ? 4 : raw.channels),
			'Channel Names': raw.channelNames.join(', ') || 'n/a',
			'Precision': raw.type === HALF_TYPE ? 'half (float16)' : sampleTypeName(raw.type),
		};
		const incomplete = incompleteImage(this.metadata.incomplete);
		if (incomplete) { fields['Incomplete'] = incompleteImageText(incomplete); }
		if (attribute('compression')) { fields['Compression'] = attribute('compression'); }
		// Said only where the image is not simply the whole picture.
		const dataWindow = attribute('dataWindow');
		const displayWindow = attribute('displayWindow');
		if (dataWindow && dataWindow !== displayWindow) { fields['Data Window'] = `${dataWindow} in ${displayWindow}${raw.frame?.framed ? ', shown in the full frame' : ''}`; }
		const aspect = attribute('pixelAspectRatio');
		if (aspect && aspect !== '1') { fields['Pixel Aspect Ratio'] = `${aspect} (shown ${this.pixelAspect === 1 ? 'with square pixels' : 'in this shape'})`; }
		const primaries = attribute('chromaticities');
		if (primaries && !primaries.startsWith('Rec. 709')) { fields['Primaries'] = `${primaries.replace(/: .*/, '')} (${raw.converted ? 'shown as sRGB' : 'shown without conversion'})`; }
		return fields;
	}

	/** The `formatInfo` the host's status bar and per-format settings read. */
	_formatInfo(width: number, height: number, channels: number, type: number, channelNames: string[] | undefined, displayedChannels: string[] | undefined, isInitialLoad: boolean) {
		return {
			width,
			height,
			channels,
			samplesPerPixel: channels,
			bitsPerSample: type === HALF_TYPE ? 16 : 32,
			sampleFormat: type === UINT_TYPE ? 1 : 3,
			dataType: sampleTypeName(type),
			// Integers are drawn through the float path, black at 0 and white at 1.
			...(type === UINT_TYPE ? { floatCarrier: true, typeMin: 0, typeMax: 1 } : {}),
			isHdr: true,
			formatLabel: 'EXR',
			formatType: isColorPicture(displayedChannels) ? 'exr-color' : 'exr-float', // For per-format settings
			isInitialLoad, // The first load waits for the host's settings
			channelNames: channelNames || [], // All channel names in file
			displayedChannels: displayedChannels || [], // Channels actually being displayed
		};
	}

	/**
	 * Render EXR data to canvas with current settings
	 */
	renderExrToCanvas(settings: ImageSettings, renderOptions: DeferredRenderOptions = {}): ImageData {
		this._lastRenderHistogram = null;
		this._lastRenderUsedWebGL = false;
		if (!this.rawExrData) {
			throw new Error('No EXR data loaded');
		}

		const { width, height, channels, impliedAlpha, converted } = this.rawExrData;
		const data = converted ?? this.rawExrData.data;
		const isGammaMode = settings.normalization?.gammaMode || false;

		// Calculate stats if needed (for auto-normalize or just to have them)
		let stats: Stats | undefined = this._cachedStats;
		if (!stats && NormalizationHelper.needsStats(settings)) {
			stats = ImageStatsCalculator.calculateFloatStats(this.rawExrData.data as Float32Array, width, height, channels);
			this._cachedStats = stats;
			this._statsUnreported = true;
		}
		if (stats && this._statsUnreported && NormalizationHelper.needsStats(settings)) {
			this._statsUnreported = false;
			// Send stats to VS Code for status bar display
			if (this.vscode) {
				this.vscode.postMessage({ type: 'stats', value: stats });
			}

			// Only update settings if auto-normalize is enabled (don't overwrite manual values!)
			const isAutoNormalize = settings.normalization?.autoNormalize !== false;
			if (isAutoNormalize && this.settingsManager && this.settingsManager.settings.normalization) {
				this.settingsManager.settings.normalization.min = stats.min;
				this.settingsManager.settings.normalization.max = stats.max;
			}
		}

		const nanColor = this._getNanColor(settings);

		if (renderOptions.targetCanvas && this._webglRenderer.canRender({
			data,
			width,
			height,
			channels,
			isFloat: true,
			settings,
			collectHistogram: renderOptions.collectHistogram === true && !converted
		})) {
			const rendered = this._webglRenderer.render(renderOptions.targetCanvas, {
				data,
				width,
				height,
				min: (stats && Number.isFinite(stats.min)) ? stats.min : 0,
				max: (stats && Number.isFinite(stats.max)) ? stats.max : 1,
				typeMax: 1.0,
				// The CPU renderer treats a fourth channel as alpha; match it. An
				// implied alpha keeps the same alpha-capable canvas, which the
				// browser scales slightly differently from an opaque one.
				alphaMax: channels === 4 || impliedAlpha ? 1.0 : undefined,
				premultipliedAlpha: channels === 4,
				settings,
				nanColor,
				channels
			});
			if (rendered) {
				this._lastRenderUsedWebGL = true;
				return renderOptions.placeholderImageData || new ImageData(1, 1);
			}
		}

		// Create options object
		const options: RenderOptions = {
			nanColor: nanColor,
			// OpenEXR colours already contain their alpha.
			premultipliedAlpha: true,
			collectHistogram: renderOptions.collectHistogram === true && !converted
		};

		const imageData = ImageRenderer.render(
			data,
			width,
			height,
			channels,
			true, // isFloat
			stats || { min: 0, max: 1 },
			settings,
			options
		);
		this._lastRenderHistogram = options.renderHistogramResult || null;

		return imageData;
	}

	/**
	 * Get pixel value at coordinates for inspection
	 * Returns raw HDR values
	 */
	getPixelValue(x: number, y: number): number[] | null {
		if (!this.rawExrData) return null;

		const { width, height, channels } = this.rawExrData;
		const data = this.rawExrData.exactData ?? this.rawExrData.data;
		if (x < 0 || x >= width || y < 0 || y >= height) return null;

		const dataIndex = (y * width + x) * channels;
		const values: number[] = [];
		for (let i = 0; i < channels; i++) {
			values.push(data[dataIndex + i]);
		}
		if (this.rawExrData.impliedAlpha) { values.push(1); }
		return values;
	}

	/**
	 * Update rendering with new settings (called when settings change)
	 */
	updateSettings(settings: ImageSettings, renderOptions: DeferredRenderOptions = {}): ImageData | null {
		if (this._pendingRenderData && this._isInitialLoad) {
			// First render after initial load - use pending data
			const imageData = this.renderExrToCanvas(settings, renderOptions);
			this._isInitialLoad = false;
			this._pendingRenderData = null;

			return imageData;
		} else if (this.rawExrData) {
			// Re-render with new settings
			return this.renderExrToCanvas(settings, renderOptions);
		}
		return null;
	}
}
