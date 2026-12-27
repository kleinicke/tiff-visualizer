import { applyDisplayTransform, displayTransform, profileName, profileTransform, type DisplayTransform } from './icc-display.js';
import { sampleText } from './number-text.js';
import { imageRaster, type ActiveImage } from './active-image.js';
import { DecodeWorkerClient } from './decode-worker-client.js';
import { ImageRenderer, ImageStatsCalculator, NormalizationHelper } from './normalization-helper.js';
import type { DecodedLayeredPreview, LayeredDocumentFormat, LayeredDocumentSummary, LayeredPixelArray } from './layered-document.js';
import type { DeferredRenderOptions } from './types.js';
import { PerfTrace } from './perf-trace.js';
import { planPsdLayerSection, readPsdLayerSection, readPsdLayerSectionBuffer } from './psd-layer-section.js';

type VsCodeApi = { postMessage: (msg: any) => any };

type PsdPool = Promise<{ strips: typeof import('./strip-parallel-decode.js'); wasm: any }>;

function startPsdPool(): PsdPool {
	const tools = Promise.all([import('./strip-parallel-decode.js'), import('./tiff-wasm-wrapper.js')])
		.then(async ([strips, wrapper]) => {
			strips.prewarmStripPool();
			return { strips, wasm: wrapper.getWasmModuleSync() || await wrapper.getWasmModule() };
		});
	tools.catch(() => {});
	return tools;
}

async function decoderModule(): Promise<any> {
	const wrapper = await import('./tiff-wasm-wrapper.js');
	return wrapper.getWasmModuleSync() || await wrapper.getWasmModule();
}

async function decodeLayeredLocally(format: LayeredDocumentFormat, buffer: ArrayBuffer, options?: Record<string, any>) {
	const url = (window as any).__tiffVisualizerVendorAssets?.layeredPreviewFallback;
	if (!url) { throw new Error('Layered preview fallback asset is unavailable'); }
	const decoder = await import(url) as typeof import('./layered-preview-decoders.js');
	return decoder.decodeLayeredPreview(format, buffer, options || {});
}

/** Notes the document's colour profile, and whether the viewer can show its colours. */
function describeProfile(decoded: DecodedLayeredPreview): DecodedLayeredPreview {
	const { iccProfile, iccChannels, bitDepth } = decoded;
	if (!iccProfile) { return decoded; }
	const applied = bitDepth !== 32 && profileTransform(iccProfile, iccChannels ?? 3);
	return { ...decoded, metadata: { ...decoded.metadata, colorProfile: `${profileName(iccProfile) || 'unnamed'}${applied ? '' : ' (not applied)'}` } };
}

/** How to show samples in the document's colours; 32-bit ones are linear light and stay as they are. */
function documentDisplay({ iccProfile, iccChannels, bitDepth }: DecodedLayeredPreview): DisplayTransform | undefined {
	return (iccProfile && bitDepth !== 32 && displayTransform(iccProfile, iccChannels ?? 3)) || undefined;
}

/**
 * How two RGBA rasters of one size differ, over at most 256 x 256 evenly
 * spaced pixels, both seen on white: the share of pixels off by more than one
 * of 255 steps, and the largest difference in those steps.
 */
export function compareRasters(flattened: LayeredPixelArray, composed: LayeredPixelArray, width: number, height: number, bitDepth: number): { differentPixelRatio: number; maximumDifference: number } | undefined {
	if (flattened.length !== width * height * 4 || composed.length !== flattened.length) { return undefined; }
	const scale = 255 / (bitDepth === 32 ? 1 : bitDepth === 16 ? 65535 : 255);
	const columns = Math.min(256, width), rows = Math.min(256, height);
	let different = 0, maximumDifference = 0;
	const onWhite = (data: LayeredPixelArray, at: number, channel: number) => {
		const alpha = data[at + 3] * scale / 255;
		return data[at + channel] * scale * alpha + 255 * (1 - alpha);
	};
	for (let row = 0; row < rows; row++) {
		const y = Math.floor((row + 0.5) * height / rows);
		for (let column = 0; column < columns; column++) {
			const at = (y * width + Math.floor((column + 0.5) * width / columns)) * 4;
			let difference = 0;
			for (let channel = 0; channel < 3; channel++) { difference = Math.max(difference, Math.abs(onWhite(flattened, at, channel) - onWhite(composed, at, channel))); }
			if (difference > 1) { different++; }
			maximumDifference = Math.max(maximumDifference, difference);
		}
	}
	return { differentPixelRatio: different / (rows * columns), maximumDifference: Math.round(maximumDifference) };
}

export class LayeredPreviewProcessor {
  resetForNewFile(): void {
    this._isInitialLoad = true;
    this._pendingRenderData = null;
    this.reset();
  }

  get activeImage(): ActiveImage {
      const raw = this.shownRaw;
      return { stats: this._cachedStats, raster: imageRaster(raw ? { ...raw, data: this.activeData() } : null, { isFloat: raw?.sampleFormat === 3, typeMax: raw?.sampleFormat === 3 ? 1 : raw?.bitDepth === 16 ? 65535 : 255 }),
          readPixel: (x, y, width, height) => this.getColorAtPixel(x, y, width, height), pixelDisplay: 'native' };
  }

	settingsManager: any;
	vscode: VsCodeApi;
	decodeWorker: DecodeWorkerClient | null = null;
	loadSignal: AbortSignal | undefined;
	_isInitialLoad = true;
	_pendingRenderData: boolean | null = null;
	_lastRenderUsedWebGL = false;
	_lastRaw: DecodedLayeredPreview | null = null;
	document: LayeredDocumentSummary | null = null;
	metadata: Record<string, string | number | boolean> = {};
	_cachedStats: { min: number; max: number } | undefined;
	previewMode: 'integrated' | 'reconstructed' = 'integrated';
	/** The names of a PSD/PSB's stored channels, when some of them do not show in its picture. */
	channelNames: string[] = [];
	/** The stored channel on screen; -1 is the picture. */
	selectedChannel = -1;
	private _channelRaw: DecodedLayeredPreview | null = null;
	private _channelToken = 0;
	private _previewDisplay: DisplayTransform | undefined;
	/** The document's colours to sRGB, for what is drawn from its layers. */
	layersDisplay: DisplayTransform | undefined;
	decodeEditableLayers = true;
	onLayersReady: ((decoded: DecodedLayeredPreview) => void) | null = null;
	/**
	 * Whether the viewer shows (or is about to restore) the Layers view. A
	 * document's layer rasters are decoded only then: each can be canvas-sized
	 * RGBA, three of them for a 5000² document hold 300 MB.
	 */
	layersWanted: () => boolean = () => true;
	private _source: { src: string; format: LayeredDocumentFormat; signal: AbortSignal | undefined } | null = null;
	private _deferredDecodeToken = 0;
	private _deferredLayersPromise: Promise<void> | null = null;
	private _parkedLayerDecode: (() => void) | null = null;

	constructor(settingsManager: any, vscode: VsCodeApi) {
		this.settingsManager = settingsManager;
		this.vscode = vscode;
	}

	async load(src: string, format: LayeredDocumentFormat) {
		const signal = this.loadSignal;
		this._parkedLayerDecode = null;
		const splitLayeredDecode = this.decodeEditableLayers &&
			(format === 'psd' || format === 'psb' || format === 'ora' || format === 'kra'
				// An XCF's picture is its layers: decode them once if they are wanted now.
				|| format === 'xcf' && !this.layersWanted());
		// The composite of a PSD/PSB decodes on the strip pool; boot it (and the
		// WebAssembly it plans with) while the file is read.
		const psdPool = splitLayeredDecode && (format === 'psd' || format === 'psb') ? startPsdPool() : null;
		let buffer = await DecodeWorkerClient.fetchArrayBuffer(src, signal, format);
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		this._showPicture();
		this.channelNames = format === 'psd' || format === 'psb' ? await this._readChannelNames(buffer) : [];
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		let decoded: DecodedLayeredPreview | null = null;
		if (psdPool) {
			const parallel = await this._decodePsdPreviewParallel(psdPool, buffer, src, format, signal);
			decoded = parallel.decoded;
			buffer = parallel.buffer;
		}
		let layersUnavailable = false, layersDecoded = false;
		if (!decoded) {
			try {
				decoded = await DecodeWorkerClient.decodeWithFallback(
					this.decodeWorker, format, buffer.byteLength ? buffer : await DecodeWorkerClient.fetchArrayBuffer(src, signal, format), src, signal,
					(localBuffer, options) => decodeLayeredLocally(format, localBuffer, options),
					splitLayeredDecode ? { previewOnly: true } : {},
				);
			} catch (error) {
				// ag-psd refuses Lab, duotone and multichannel documents outright;
				// their composite still decodes in Rust, without layers.
				const unsupportedMode = (format === 'psd' || format === 'psb') && /Color mode not supported/i.test(String((error as Error)?.message ?? error));
				if (!unsupportedMode) { throw error; }
				decoded = await this._decodePsdCompositeOnly(src, format, signal, String((error as Error)?.message ?? error));
				layersUnavailable = true;
			}
		}
		if (splitLayeredDecode && decoded.document.compositeMissing) {
			const composed = await this._composeFromLayers(src, format, signal, buffer.byteLength ? buffer : undefined, decoded);
			layersDecoded = composed !== decoded;
			decoded = composed;
			if (layersDecoded) { buffer = new ArrayBuffer(0); }
		}
		decoded = describeProfile(decoded);
		this._previewDisplay = this.layersDisplay = documentDisplay(decoded);
		this._cachedStats = undefined;
		this._lastRaw = decoded;
		this._source = { src, format, signal };
		this.previewMode = 'integrated';
		this.document = decoded.document;
		this.metadata = decoded.metadata || {};
		this._postFormatInfo(decoded);
		// A buffer still attached here (the PSD path keeps it) saves reading the
		// whole document again for its layers.
		if (layersDecoded) {
			const token = ++this._deferredDecodeToken, ready = decoded;
			setTimeout(() => { if (token === this._deferredDecodeToken && !signal?.aborted) { this.onLayersReady?.(ready); } }, 0);
		} else if (splitLayeredDecode && !layersUnavailable) {
			if (!this.layersWanted()) {
				// Read the file again if the Layers view opens; holding the source
				// until then would cost as much as decoding.
				this._parkedLayerDecode = () => this._startDeferredLayerDecode(src, format, signal, undefined, true);
			} else {
				this._startDeferredLayerDecode(src, format, signal, buffer.byteLength ? buffer : undefined);
			}
		}
		const canvas = document.createElement('canvas');
		canvas.width = decoded.width;
		canvas.height = decoded.height;
		if (this._isInitialLoad) {
			this._pendingRenderData = true;
			return { canvas, imageData: new ImageData(1, 1) };
		}
		return { canvas, imageData: this.renderWithSettings() };
	}

	/**
	 * PSD/PSB preview: the composite rows on the strip pool, byte for byte
	 * ag-psd's, while the layered worker parses only the document structure.
	 * Returns null to use the ordinary ag-psd preview, with a buffer that is
	 * still readable (refetched if the worker already took it).
	 */
	private async _decodePsdPreviewParallel(
		psdPool: PsdPool,
		buffer: ArrayBuffer,
		src: string,
		format: LayeredDocumentFormat,
		signal: AbortSignal | undefined,
	): Promise<{ decoded: DecodedLayeredPreview | null; buffer: ArrayBuffer }> {
		const tools = await psdPool.catch((): null => null);
		if (!tools) { return { decoded: null, buffer }; }
		let structure: Promise<DecodedLayeredPreview> | null = null;
		const composite = await tools.strips.decodePsdCompositeParallel(buffer, tools.wasm, () => {
			structure = DecodeWorkerClient.decodeWithFallback(
				this.decodeWorker, format, buffer, src, signal,
				(localBuffer, options) => decodeLayeredLocally(format, localBuffer, options),
				{ previewOnly: true, skipComposite: true, returnSource: true },
			);
			structure.catch(() => {});
		});
		const result = structure ? await (structure as Promise<DecodedLayeredPreview & { sourceBuffer?: ArrayBuffer }>).catch((): null => null) : null;
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		const { sourceBuffer, ...parsed } = result || {} as DecodedLayeredPreview & { sourceBuffer?: ArrayBuffer };
		if (sourceBuffer instanceof ArrayBuffer) { buffer = sourceBuffer; }
		if (composite && result && parsed.width === composite.width && parsed.height === composite.height) {
			for (const timing of composite.timings) { PerfTrace.detail(timing.name, timing.durationMs); }
			PerfTrace.note('psd-composite', `${composite.workers} strip workers`);
			return {
				buffer,
				decoded: {
					...parsed,
					data: composite.data,
					channels: composite.channels,
					metadata: { ...parsed.metadata, decoder: `rust-psd-composite (${composite.workers} strip workers) + ag-psd` },
				},
			};
		}
		// The worker took the bytes and did not hand them back.
		if (!buffer.byteLength) { buffer = await DecodeWorkerClient.fetchArrayBuffer(src, signal, format); }
		return { decoded: null, buffer };
	}

	/**
	 * The picture of a document saved without its flattened image, composed
	 * from its layers, which come along for the Layers view. The placeholder
	 * stays, and says so, when no layer can be drawn.
	 */
	private async _composeFromLayers(
		src: string,
		format: LayeredDocumentFormat,
		signal: AbortSignal | undefined,
		source: ArrayBuffer | undefined,
		placeholder: DecodedLayeredPreview,
	): Promise<DecodedLayeredPreview> {
		if (placeholder.document.rasterLayerCount) {
			try {
				const composed = await this._decodeReconstruction(src, format, signal, source);
				if (composed.document.previewKind === 'reconstructed') { return composed; }
			} catch (error) {
				if (signal?.aborted) { throw error; }
				console.warn(`[LayeredPreview] ${format.toUpperCase()} layers could not be composed:`, error);
			}
		}
		if (!placeholder.data.length) { throw new Error(`${format.toUpperCase()} contains no flattened image, and its layers could not be drawn`); }
		const { width, height, document } = placeholder;
		document.warnings.unshift(format === 'psd' || format === 'psb'
			? 'Saved without a flattened image ("Maximize Compatibility" off), and its layers could not be drawn; this is the placeholder in the file'
			: `Saved without a flattened image, and its layers could not be drawn; this is a ${width}x${height} thumbnail`);
		document.previewIsAuthoritative = false;
		return placeholder;
	}

	/** The document's layers and their composite, decoded together in the worker. */
	private async _decodeReconstruction(src: string, format: LayeredDocumentFormat, signal: AbortSignal | undefined, source?: ArrayBuffer): Promise<DecodedLayeredPreview> {
		const buffer = source || await DecodeWorkerClient.fetchArrayBuffer(src, signal, `${format}-layers`);
		const decoded = await DecodeWorkerClient.decodeWithFallback(
			this.decodeWorker, format, buffer, src, signal,
			(localBuffer, options) => decodeLayeredLocally(format, localBuffer, options),
			{ layersOnly: true, reconstruct: true },
		);
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		return decoded;
	}

	/**
	 * The composite alone of a PSD/PSB whose colour mode ag-psd refuses (Lab,
	 * duotone, multichannel), decoded in Rust; Lab is converted to sRGB.
	 */
	private async _decodePsdCompositeOnly(
		src: string,
		format: LayeredDocumentFormat,
		signal: AbortSignal | undefined,
		reason: string,
	): Promise<DecodedLayeredPreview> {
		const wasm = await decoderModule();
		const bytes = new Uint8Array(await DecodeWorkerClient.fetchArrayBuffer(src, signal, format));
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		if (typeof wasm?.decode_psd_composite !== 'function') { throw new Error(reason); }
		const composite = wasm.decode_psd_composite(bytes);
		const { width, height } = composite as { width: number; height: number };
		const bitDepth = composite.depth === 16 ? 16 : 8;
		const lab = composite.lab === true;
		const gray = composite.grayscale === true;
		const inks: number = composite.inks;
		const samples: Uint8Array = composite.take_data();
		composite.free?.();
		// 16-bit documents keep their samples: little-endian u16 RGBA.
		const data = bitDepth === 16
			? new Uint16Array(samples.buffer, samples.byteOffset, samples.byteLength / 2)
			: new Uint8ClampedArray(samples.buffer, samples.byteOffset, samples.byteLength);
		const colorMode = lab ? 'Lab' : inks ? 'Multichannel' : gray ? 'Duotone / multichannel (first channel)' : 'RGB';
		const warnings = [
			lab
				? 'Lab composite converted to sRGB without the embedded profile; editable layers are unavailable for this colour mode'
				: inks
					? `Shown as its ${inks} inks printed on white; editable layers are unavailable for this colour mode`
					: 'Shown as the first channel in gray; editable layers are unavailable for this colour mode',
		];
		const psb = format === 'psb';
		return {
			width, height, channels: 4, bitDepth, sampleFormat: 1, data,
			formatLabel: `${psb ? 'Photoshop PSB' : 'Photoshop PSD'} composite`,
			formatType: format,
			document: {
				format, width, height, bitDepth, colorMode,
				previewKind: 'integrated', previewIsAuthoritative: true,
				previewWidth: width, previewHeight: height,
				layerCount: 0, root: [], warnings,
			},
			metadata: { colorMode, bitDepth, layerCount: 0, previewAuthoritative: true, decoder: 'rust-psd-composite' },
		};
	}

	/** The stored channels of a PSD/PSB; empty when the picture already shows all of them. */
	private async _readChannelNames(buffer: ArrayBuffer): Promise<string[]> {
		try {
			const list = (await decoderModule()).psd_channels(new Uint8Array(buffer));
			const names: string[] = list.names;
			const hidden = names.length > Math.max(1, list.in_picture);
			list.free();
			return hidden ? names : [];
		} catch {
			// The document itself may still open, or says what is wrong with it.
			return [];
		}
	}

	private _showPicture(): void {
		this._channelToken++;
		this.selectedChannel = -1;
		this._channelRaw = null;
	}

	/** Shows one stored channel in gray, or the picture for -1; false when nothing changed. */
	async selectChannel(index: number): Promise<boolean> {
		if (index === this.selectedChannel) { return false; }
		const raw = this._lastRaw, source = this._source;
		if (!raw || !source || index >= this.channelNames.length) { return false; }
		if (index < 0) {
			this._showPicture();
			this._cachedStats = undefined;
			return true;
		}
		const previous = this.selectedChannel, token = ++this._channelToken;
		this.selectedChannel = index;
		try {
			const [wasm, buffer] = await Promise.all([decoderModule(), DecodeWorkerClient.fetchArrayBuffer(source.src, source.signal, source.format)]);
			if (token !== this._channelToken) { return false; }
			const channel = wasm.decode_psd_channel(new Uint8Array(buffer), index);
			const { width, height, depth } = channel as { width: number; height: number; depth: number };
			const samples: Uint8Array = channel.take_data();
			channel.free();
			const data = depth === 32 ? new Float32Array(samples.buffer) : depth === 16 ? new Uint16Array(samples.buffer) : samples;
			this._channelRaw = { ...raw, width, height, channels: 1, bitDepth: depth, sampleFormat: depth === 32 ? 3 : 1, data };
			this._cachedStats = undefined;
			return true;
		} catch (error) {
			if (token === this._channelToken) { this.selectedChannel = previous; }
			throw error;
		}
	}

	/** What is on screen: the picture, or the selected channel. */
	get shownRaw(): DecodedLayeredPreview | null { return this._channelRaw || this._lastRaw; }

	private _startDeferredLayerDecode(
		src: string,
		format: LayeredDocumentFormat,
		signal: AbortSignal | undefined,
		source?: ArrayBuffer,
		immediately = false,
	): void {
		const token = ++this._deferredDecodeToken;
		// On request (Layers opening) the read starts now, ahead of the work
		// the click does on this thread; after a load, once the load returns.
		const stale = () => signal?.aborted || token !== this._deferredDecodeToken;
		const decode = async () => {
			// The layers of a PSD/PSB read from its layer and mask section alone;
			// anything that needs more of the file reads it whole below.
			let decoded = !source && (format === 'psd' || format === 'psb')
				? await this._decodePsdLayerSection(src, format, signal, stale)
				: null;
			if (stale()) { return; }
			if (!decoded) {
				const buffer = source || await DecodeWorkerClient.fetchArrayBuffer(src, signal, `${format}-layers`);
				if (stale()) { return; }
				decoded = await DecodeWorkerClient.decodeWithFallback(
					this.decodeWorker, format, buffer, src, signal,
					(localBuffer, options) => decodeLayeredLocally(format, localBuffer, options),
					{ layersOnly: true },
				);
			}
			if (stale() || !this._lastRaw) { return; }
			const preview = this._lastRaw;
			decoded = describeProfile(decoded);
			this.layersDisplay = documentDisplay(decoded);
			this._lastRaw = {
				...decoded,
				data: preview.data,
				channels: preview.channels,
				integratedData: preview.integratedData || preview.data,
			};
			this.document = decoded.document;
			this.metadata = decoded.metadata || {};
			this.onLayersReady?.(this._lastRaw);
		};
		const started = immediately ? decode() : new Promise<void>(resolve => setTimeout(resolve, 0)).then(decode);
		this._deferredLayersPromise = started.catch(error => {
			if (!signal?.aborted && token === this._deferredDecodeToken) {
				console.warn(`[LayeredPreview] Deferred ${format.toUpperCase()} layer decode failed:`, error);
			}
		}).finally(() => {
			if (token === this._deferredDecodeToken) { this._deferredLayersPromise = null; }
		});
	}

	/** The layers decoded from the layer and mask section, or null to read the whole file. */
	private async _decodePsdLayerSection(
		src: string,
		format: LayeredDocumentFormat,
		signal: AbortSignal | undefined,
		stale: () => boolean,
	): Promise<DecodedLayeredPreview | null> {
		try {
			const plan = await planPsdLayerSection(src, signal);
			if (!plan || stale()) { return null; }
			const options = { layersOnly: true, layerSectionOnly: true };
			// The worker decodes each layer as soon as its bytes are in.
			const stream = this.decodeWorker?.decodeStreamed(format, plan.length, options);
			if (stream) {
				stream.send(plan.head.slice());
				try {
					await readPsdLayerSection(src, plan, chunk => stream.send(chunk), signal);
					stream.end();
				} catch (error) {
					stream.end(String((error as Error)?.message ?? error));
					throw error;
				}
				const response = await stream.response;
				return response?.ok ? response.result : null;
			}
			// Every failure of this decode reads as a damaged file, which keeps
			// it off the main thread; the whole file then decodes as usual.
			return await DecodeWorkerClient.decodeWithFallback(
				this.decodeWorker, format, await readPsdLayerSectionBuffer(src, plan, signal), src, signal,
				(localBuffer, localOptions) => decodeLayeredLocally(format, localBuffer, localOptions),
				{ ...options, skipLocalWhenDamaged: true },
			);
		} catch (error) {
			if (signal?.aborted) { throw error; }
			return null;
		}
	}

	private _postFormatInfo(decoded: DecodedLayeredPreview): void {
		this.vscode.postMessage({
			type: 'formatInfo',
			value: {
				width: decoded.width,
				height: decoded.height,
				compression: 'document-defined',
				photometricInterpretation: 2,
				planarConfig: 1,
				samplesPerPixel: decoded.channels,
				bitsPerSample: decoded.bitDepth,
				sampleFormat: decoded.sampleFormat,
				formatLabel: decoded.formatLabel,
				// 32-bit Photoshop files hold linear light, the others the colours of the screen.
				formatType: decoded.bitDepth === 32 && (decoded.formatType === 'psd' || decoded.formatType === 'psb') ? `${decoded.formatType}-float` : decoded.formatType,
				isInitialLoad: this._isInitialLoad,
				layerCount: decoded.document.layerCount,
				previewKind: decoded.document.previewKind,
				previewIsAuthoritative: decoded.document.previewIsAuthoritative,
				previewWarnings: decoded.document.warnings,
				...decoded.metadata,
			},
		});
	}

	private _render(data: LayeredPixelArray, renderOptions: DeferredRenderOptions = {}): ImageData {
		const raw = this.shownRaw;
		if (!raw) { return new ImageData(1, 1); }
		const isFloat = raw.sampleFormat === 3;
		let stats = this._cachedStats;
		if (!stats && NormalizationHelper.needsStats(this.settingsManager.settings)) {
			stats = isFloat
				? ImageStatsCalculator.calculateFloatStats(data as Float32Array, raw.width, raw.height, raw.channels)
				: ImageStatsCalculator.calculateIntegerStats(data as any, raw.width, raw.height, raw.channels, false);
			this._cachedStats = stats;
			this.vscode.postMessage({ type: 'stats', value: stats });
		}
		const typeMax = isFloat ? 1 : raw.bitDepth === 16 ? 65535 : 255;
		const rgb24 = this.settingsManager.settings.rgbAs24BitGrayscale === true;
		const display = rgb24 || this._channelRaw ? undefined : this.previewMode === 'reconstructed' ? this.layersDisplay : this._previewDisplay;
		const normalization = this.settingsManager.settings.normalization;
		const identityEightBitRgba =
			raw.bitDepth === 8 && raw.channels === 4 &&
			(data instanceof Uint8Array || data instanceof Uint8ClampedArray) &&
			!renderOptions.collectHistogram &&
			!rgb24 &&
			(!this.settingsManager.settings.displayColormap || this.settingsManager.settings.displayColormap === 'none') &&
			NormalizationHelper.isIdentityTransformation(this.settingsManager.settings) &&
			(normalization?.gammaMode === true ||
				(normalization?.autoNormalize === false && normalization.min === 0 && normalization.max === 255));
		if (identityEightBitRgba) {
			const bytes = data as Uint8Array | Uint8ClampedArray;
			const clamped = bytes.buffer instanceof ArrayBuffer && !display
				? new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.byteLength)
				: new Uint8ClampedArray(bytes);
			if (display) { applyDisplayTransform(clamped, display); }
			return new ImageData(clamped, raw.width, raw.height);
		}
		const rendered = ImageRenderer.render(data, raw.width, raw.height, raw.channels, isFloat, stats, this.settingsManager.settings, {
			typeMax,
			collectHistogram: renderOptions.collectHistogram === true,
		});
		if (display) { applyDisplayTransform(rendered.data, display); }
		return rendered;
	}

	renderWithSettings(renderOptions: DeferredRenderOptions = {}): ImageData | null {
		if (!this._lastRaw) { return null; }
		this._lastRenderUsedWebGL = false;
		return this._render(this.activeData(), renderOptions);
	}

	/** Whether the composed layers can be shown beside the flattened image of an OpenRaster file. */
	hasReconstruction(): boolean {
		const raw = this._lastRaw;
		return !!raw?.reconstructedData || (raw?.formatType === 'ora' && raw.document.previewKind === 'merged' && !raw.document.compositeMissing && !!raw.document.rasterLayerCount);
	}

	/** Parked or running: the document's editable layers are still to come. */
	hasDeferredLayersPending(): boolean { return this._deferredLayersPromise !== null || this._parkedLayerDecode !== null; }

	/** Start the layer decode parked by `load`; false if none is parked. */
	requestDeferredLayers(): boolean {
		const start = this._parkedLayerDecode;
		if (!start) { return false; }
		this._parkedLayerDecode = null;
		start();
		return true;
	}

	activeData(): LayeredPixelArray {
		if (!this._lastRaw) { return new Uint8Array(); }
		if (this._channelRaw) { return this._channelRaw.data; }
		return this.previewMode === 'reconstructed' && this._lastRaw.reconstructedData
			? this._lastRaw.reconstructedData
			: this._lastRaw.integratedData || this._lastRaw.data;
	}

	/** Composes the layers when they are first asked for; false when nothing changed. */
	async setPreviewMode(mode: 'integrated' | 'reconstructed'): Promise<boolean> {
		if (this.previewMode === mode || (mode === 'reconstructed' && !this.hasReconstruction())) { return false; }
		if (mode === 'reconstructed' && !this._lastRaw!.reconstructedData) {
			const preview = this._lastRaw!, source = this._source;
			if (!source) { return false; }
			this._parkedLayerDecode = null;
			const token = ++this._deferredDecodeToken;
			const composed = describeProfile(await this._decodeReconstruction(source.src, source.format, source.signal));
			if (token !== this._deferredDecodeToken || this._lastRaw !== preview || !composed.reconstructedData) { return false; }
			this.layersDisplay = documentDisplay(composed);
			this._lastRaw = { ...composed, width: preview.width, height: preview.height, data: preview.data };
			this.document = composed.document;
			this.metadata = composed.metadata || {};
			this.document.reconstruction = compareRasters(preview.data, composed.reconstructedData, preview.width, preview.height, preview.bitDepth);
			this.onLayersReady?.(this._lastRaw);
		}
		this.previewMode = mode;
		this._showPicture();
		this._cachedStats = undefined;
		return true;
	}

	performDeferredRender(renderOptions: DeferredRenderOptions = {}): ImageData | null {
		if (!this._pendingRenderData || !this._lastRaw) { return null; }
		this._pendingRenderData = null;
		this._isInitialLoad = false;
		const imageData = this.renderWithSettings(renderOptions);
		this.vscode.postMessage({ type: 'refresh-status' });
		return imageData;
	}

	getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
		const raw = this.shownRaw;
		if (!raw || raw.width !== naturalWidth || raw.height !== naturalHeight || x < 0 || y < 0 || x >= raw.width || y >= raw.height) { return ''; }
		const base = (y * raw.width + x) * raw.channels;
		const values: number[] = [];
		const data = this.activeData();
		for (let channel = 0; channel < raw.channels; channel++) { values.push(Number(data[base + channel])); }
		const fmt = (value: number) => raw.sampleFormat === 3 ? sampleText(value) : String(value);
		if (values.length === 4) { return `${fmt(values[0])} ${fmt(values[1])} ${fmt(values[2])} α:${fmt(values[3])}`; }
		return values.map(fmt).join(' ');
	}

	reset(): void {
		this._source = null;
		this._deferredDecodeToken++;
		this._deferredLayersPromise = null;
		this._parkedLayerDecode = null;
		this._lastRaw = null;
		this.document = null;
		this._previewDisplay = this.layersDisplay = undefined;
		this.metadata = {};
		this._pendingRenderData = null;
		this._cachedStats = undefined;
		this._isInitialLoad = true;
		this.previewMode = 'integrated';
		this._showPicture();
		this.channelNames = [];
	}
}
