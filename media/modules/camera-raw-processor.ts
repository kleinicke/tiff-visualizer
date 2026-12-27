import type { ActiveImage } from './active-image.js';
import { DEFAULT_DEBAYER, getPatternGrid, invalidateDebayerCache, type DebayerSettings } from './debayer.js';
import { DecodeWorkerClient, type DecodeWorkerLike } from './decode-worker-client.js';
import type { DeferredRenderOptions } from './types.js';
import { ImageStatsCalculator, NormalizationHelper } from './normalization-helper.js';
import { PerfTrace } from './perf-trace.js';
import { developOnCpu, planDevelopment } from './photo-develop.js';
import { PhotoRenderer } from './photo-renderer.js';
import { RangedFile, readFileRange } from './ranged-source.js';
import { selectedFile } from './selected-file.js';
import type { SettingsManager } from './settings-manager.js';
import { requestSystemDecode, systemDecodeAvailable } from './system-decode.js';
import { drawUpright, WebImageProcessor } from './web-image-processor.js';

type VsCodeApi = { postMessage: (message: any) => any };
type Loaded = Awaited<ReturnType<WebImageProcessor['load']>>;

/** What `camera_raw_plan` (camera_raw.rs) finds without reading the sensor values. */
interface Plan {
	previews: Array<{ offset: number; length: number; width: number; height: number }>;
	orientation: number;
	camera?: string;
	sensorWidth?: number;
	sensorHeight?: number;
}

/** The answer of camera-raw-worker.ts; see `Sensor::metadata` in wasm/raw-decoder. */
interface SensorPhoto {
	width: number;
	height: number;
	/** 1 for a mosaic or a monochrome sensor, 3 for finished colours. */
	channels: number;
	data: Uint16Array;
	pattern?: string;
	offsetX?: number;
	offsetY?: number;
	black: number;
	white: number;
	gains: [number, number, number];
	matrix?: number[];
	exposure: number;
	bits: number;
	camera: string;
	fields: Array<[string, string]>;
}

const DECODE_TIMEOUT_MS = 2 * 60_000;
const SITE_NAMES = ['R', 'G', 'B', ''];

/** Pixels on the longer side; a photo with only a smaller JPEG opens with its sensor values. */
const SMALL_PREVIEW = 640;

const VIEWS = { preview: 'Embedded JPEG', sensor: 'Sensor values', system: 'Converted by macOS' } as const;
type View = keyof typeof VIEWS;

let rawModule: Promise<{ module: WebAssembly.Module; worker: string }> | null = null;

/** The decoder and its worker's source, fetched once, when somebody asks for sensor values. */
function loadDecoder() {
	return rawModule ??= (async () => {
		const assets = (globalThis as any).__tiffVisualizerVendorAssets;
		const read = async (configured: string | undefined, name: string): Promise<Response> => {
			for (const url of [configured, new URL(`./${name}`, import.meta.url).href, new URL(`../${name}`, import.meta.url).href]) {
				const response = url ? await fetch(url).catch((): null => null) : null;
				if (response?.ok) { return response; }
			}
			throw new Error(`The decoder for sensor values (${name}) could not be loaded.`);
		};
		const [bytes, source] = await Promise.all([
			read(assets?.rawWasm, 'wasm/raw-wasm.wasm').then(response => response.arrayBuffer()),
			read(assets?.workers?.['cameraRawWorker.bundle.js'], 'cameraRawWorker.bundle.js').then(response => response.text()),
		]);
		return { module: await WebAssembly.compile(bytes), worker: source };
	})().catch(error => { rawModule = null; throw error; });
}

async function decodeSensor(file: ArrayBuffer, signal?: AbortSignal): Promise<SensorPhoto> {
	const { module, worker: source } = await loadDecoder();
	signal?.throwIfAborted();
	// Webviews cannot start a worker from a resource URL.
	const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
	const worker = new Worker(url, { type: 'module' });
	let timer: ReturnType<typeof setTimeout> | undefined;
	let onAbort = () => { /* set below */ };
	try {
		return await new Promise<SensorPhoto>((resolve, reject) => {
			onAbort = () => reject(signal!.reason);
			signal?.addEventListener('abort', onAbort, { once: true });
			timer = setTimeout(() => reject(new Error('Reading the sensor values took too long and was stopped.')), DECODE_TIMEOUT_MS);
			worker.onerror = event => reject(new Error(event.message || 'The decoder for sensor values stopped.'));
			worker.onmessage = ({ data }) => data.ok ? resolve(data.photo) : reject(new Error(/unreachable/.test(data.error)
				? 'The decoder for sensor values stopped at this file. It may be damaged.' : data.error.replace(/^Error: /, '')));
			worker.postMessage({ module, file }, [file]);
		});
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', onAbort);
		worker.terminate();
		URL.revokeObjectURL(url);
	}
}

/**
 * Camera raw photos. They open with the finished JPEG the camera stored
 * beside the sensor values, for which only that part of the file is read. The
 * sensor values load when they are chosen, or when there is no JPEG.
 */
export class CameraRawProcessor extends WebImageProcessor {
	/** For finding the JPEG; reads sensor values in a worker of its own. */
	planWorker: DecodeWorkerLike | null = null;
	/** Puts the photo's own levels and colours into the debayer settings, and takes them out again. */
	onDebayerSettings: (settings: DebayerSettings | undefined) => void = () => { /* set by the viewer */ };
	_webglRenderer = new PhotoRenderer();
	_lastRenderUsedWebGL = false;
	_lastDecodeInfo: { engine: string; durationMs: number } | null = null;
	private _targetCanvas: HTMLCanvasElement | undefined;
	private _plan: Plan | null = null;
	private _view: View = 'preview';
	private _photo: SensorPhoto | null = null;
	/** The debayer settings from before this photo; null while they are still in force. */
	private _before: { settings: DebayerSettings | undefined } | null = null;
	private _grayWorld: { key: string; gains: { r: number; g: number; b: number } } | null = null;

	constructor(settingsManager: SettingsManager, vscode: VsCodeApi) {
		super(settingsManager, vscode);
	}

	resetForNewFile(): void {
		super.resetForNewFile();
		this._plan = null;
		this._photo = null;
		this._grayWorld = null;
		this.metadata = {};
		if (this._before) {
			this.onDebayerSettings(this._before.settings);
			this._before = null;
		}
	}

	get config() { return { formatLabel: 'Camera raw' }; }

	get activeImage(): ActiveImage {
		const photo = this._photo;
		if (!photo) { return super.activeImage; }
		const { width, height, data, pattern } = photo;
		return {
			raster: { data, width, height, channels: 1, isFloat: false, typeMax: this._typeMax(), sourceNumericType: 'uint16' },
			stats: this._cachedStats, storedChannels: 1, cfaPattern: pattern,
			readPixel: (x, y, w, h) => this.getColorAtPixel(x, y, w, h), pixelDisplay: 'native',
		};
	}

	metadataFields(): Record<string, string> {
		const { camera, sensorWidth, sensorHeight } = this._plan ?? {};
		const name = this._photo?.camera || camera;
		return {
			...super.metadataFields(),
			...(name ? { Camera: name } : {}),
			...(sensorWidth && sensorHeight ? { Sensor: `${sensorWidth} x ${sensorHeight}` } : {}),
			...(this._photo ? Object.fromEntries(this._photo.fields) : {}),
			Shown: VIEWS[this._view],
		};
	}

	async load(src: string, options: { indices?: Record<string, number> } = {}): Promise<Loaded> {
		const signal = this.loadSignal;
		this._cachedStats = undefined;
		this._lastRenderUsedWebGL = false;
		this._plan ??= await this._findPreviews(src, signal);
		signal?.throwIfAborted();
		const views = (['preview', 'sensor', 'system'] as const).filter(view =>
			view === 'preview' ? this._plan!.previews.length > 0 : view === 'sensor' || systemDecodeAvailable());
		const asked = views[options.indices?.View ?? -1];
		let view = asked ?? (this._onlyThumbnail() ? 'sensor' : views[0]);
		const start = performance.now();
		const read = (view: View) => view === 'sensor' ? this._loadSensor(src, signal)
			: view === 'system' ? this._loadConverted(src, signal) : this._loadPreview(src, signal);
		const picture = await read(view).catch(error => {
			signal?.throwIfAborted();
			// The camera may be unknown to the decoder; a small picture is better than none.
			if (asked || view === views[0]) { throw error; }
			console.warn('[CameraRaw] Showing the small JPEG:', error);
			view = views[0];
			return read(view);
		});
		signal?.throwIfAborted();
		// Only now, so that a view that cannot be loaded leaves the shown one intact.
		this._view = view;
		this._lastDecodeInfo = { engine: VIEWS[view], durationMs: performance.now() - start };
		const index = views.indexOf(view);
		this.metadata = views.length > 1 ? {
			selectors: [{ name: 'View', size: views.length, value: index, labels: views.map(name => VIEWS[name]) }],
			selectedIndices: { View: index },
		} : {};
		return picture();
	}

	private _onlyThumbnail(): boolean {
		const { previews: [largest], sensorWidth = 0, sensorHeight = 0 } = this._plan!;
		const side = largest ? Math.max(largest.width, largest.height) : 0;
		return side > 0 && side < SMALL_PREVIEW && side < Math.max(sensorWidth, sensorHeight) / 2;
	}

	/** Without a worker, or for a host that cannot read parts of a file, no previews are found and the sensor values show. */
	private async _findPreviews(src: string, signal?: AbortSignal): Promise<Plan> {
		const none: Plan = { previews: [], orientation: 1 };
		try {
			const source = selectedFile(src)?.source;
			const file = source ? RangedFile.ofSource(src, source)
				: await RangedFile.open(src, signal) ?? RangedFile.ofBuffer(await DecodeWorkerClient.fetchArrayBuffer(src, signal, 'camera-raw'));
			await this.planWorker?.start();
			signal?.throwIfAborted();
			const plan = this.planWorker ? await file.decode(this.planWorker, 'camera-raw', {}, signal) as Plan : none;
			PerfTrace.mark('camera-raw-plan');
			PerfTrace.note('camera-raw-plan-bytes', `${(file.bytesRead / 1024).toFixed(0)}KB of ${(file.size / 1048576).toFixed(1)}MB`);
			return plan;
		} catch (error) {
			signal?.throwIfAborted();
			console.warn('[CameraRaw] No embedded JPEG found:', error);
			return none;
		}
	}

	private async _loadPreview(src: string, signal?: AbortSignal): Promise<() => Loaded> {
		const { previews: [{ offset, length }], orientation } = this._plan!;
		const { bytes } = await readFileRange(src, offset, length, signal).catch(async (error): Promise<{ bytes: Uint8Array }> => {
			signal?.throwIfAborted();
			console.warn('[CameraRaw] Reading the whole file for its JPEG:', error);
			return { bytes: new Uint8Array(await DecodeWorkerClient.fetchArrayBuffer(src, signal, 'camera-raw'), offset, length) };
		});
		PerfTrace.mark('fetch(camera-raw-jpeg)');
		return this._picture(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), orientation, 'embedded JPEG');
	}

	/** The computer's own converter, which already turns the picture upright. */
	private async _loadConverted(src: string, signal?: AbortSignal): Promise<() => Loaded> {
		const file = new Uint8Array(await DecodeWorkerClient.fetchArrayBuffer(src, signal, 'camera-raw'));
		const png = await requestSystemDecode(file, signal, String(this.settingsManager.settings.resourceUri || src));
		return this._picture(new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }), 1, 'converted by macOS');
	}

	private async _picture(file: Blob, orientation: number, label: string): Promise<() => Loaded> {
		const bitmap = await createImageBitmap(file, { imageOrientation: 'none' });
		const canvas = document.createElement('canvas');
		const image = drawUpright(bitmap, orientation, canvas);
		PerfTrace.mark('decode-camera-raw-jpeg');
		return () => {
			this._photo = null;
			this._lastRaw = { width: image.width, height: image.height, data: image.data, channels: 4, bitDepth: 8, maxValue: 255, hasAlpha: false, originalImageData: image };
			return this._finishDecoded(canvas, false, `Camera raw, ${label}`, 'camera-raw');
		};
	}

	private async _loadSensor(src: string, signal?: AbortSignal): Promise<() => Loaded> {
		const file = await DecodeWorkerClient.fetchArrayBuffer(src, signal, 'camera-raw');
		const photo = await decodeSensor(file, signal);
		// Draws without a graphics card, and finds ranges.
		await import('./tiff-wasm-wrapper.js').then(({ getWasmModule }) => getWasmModule());
		PerfTrace.mark('decode-camera-raw-sensor');
		return () => {
			const { width, height, data } = photo;
			const canvas = document.createElement('canvas');
			canvas.width = width;
			canvas.height = height;
			invalidateDebayerCache();
			if (photo.channels === 3) {
				// Some cameras store smaller raw photos without a mosaic; their colours are already finished.
				this._photo = null;
				this._lastRaw = { width, height, data, channels: 3, bitDepth: 16, maxValue: 65535, hasAlpha: false };
				return this._finishDecoded(canvas, false, 'Camera raw, sensor colors', 'camera-raw');
			}
			this._photo = photo;
			this._lastRaw = { width, height, data, channels: 1, bitDepth: photo.bits, maxValue: 2 ** photo.bits - 1, hasAlpha: false, isGrey: true };
			this._adoptPhotoSettings(photo);
			return this._finishDecoded(canvas, false, 'Camera raw, sensor values', 'camera-raw');
		};
	}

	private _adoptPhotoSettings(photo: SensorPhoto): void {
		const current = this.settingsManager.settings.debayer;
		// A reloaded tab brings back what was changed for this very photo.
		if (current?.matrix && String(current.matrix) === String(photo.matrix ?? [])) {
			this._before ??= { settings: undefined };
			return;
		}
		if (this._before) { return; }
		this._before = { settings: current?.matrix ? undefined : current };
		const [gainR, gainG, gainB] = photo.gains;
		this.onDebayerSettings({
			...DEFAULT_DEBAYER, pattern: photo.pattern ?? DEFAULT_DEBAYER.pattern,
			offsetX: photo.offsetX ?? 0, offsetY: photo.offsetY ?? 0, view: photo.pattern ? 'rgb' : 'mosaic',
			gainR, gainG, gainB, blackLevel: photo.black, whiteLevel: photo.white,
			matrix: photo.matrix ?? [], exposure: photo.exposure,
		});
	}

	private _typeMax(): number {
		return 2 ** (this._photo?.bits ?? 16) - 1;
	}

	/** Red, green and blue as bright as each other on average, for the panel's automatic balance. */
	private _autoGains(photo: SensorPhoto, { pattern, offsetX, offsetY, blackLevel }: DebayerSettings) {
		const key = [pattern, offsetX, offsetY, blackLevel].join('|');
		if (this._grayWorld?.key === key) { return this._grayWorld.gains; }
		const { grid, period } = getPatternGrid(pattern);
		const sums = [0, 0, 0, 0], counts = [0, 0, 0, 0];
		const { data, width, height } = photo;
		// An odd step meets every colour equally often.
		const step = Math.max(1, Math.floor(Math.sqrt(width * height / 4e6))) | 1;
		for (let y = 0; y < height; y += step) {
			for (let x = 0; x < width; x += step) {
				const channel = grid[(y + offsetY) % period * period + (x + offsetX) % period];
				sums[channel] += data[y * width + x] - blackLevel;
				counts[channel]++;
			}
		}
		const [r, g, b, other] = sums.map((sum, channel) => counts[channel] ? sum / counts[channel] : 0);
		const reference = g > 0 ? g : other;
		const gain = (mean: number) => mean > 0 && reference > 0 ? reference / mean : 1;
		const gains = { r: gain(r), g: gain(g), b: gain(b) };
		this._grayWorld = { key, gains };
		return gains;
	}

	/** The mosaic goes straight to the new canvas, where the graphics card can draw it. */
	_finishDecoded(...args: Parameters<WebImageProcessor['_finishDecoded']>): Awaited<ReturnType<WebImageProcessor['load']>> & { imageData: ImageData } {
		const [canvas] = args;
		this._targetCanvas = canvas;
		const done = super._finishDecoded(...args);
		this._targetCanvas = undefined;
		if (this._lastRenderUsedWebGL || !this._photo) { return { ...done, canvasAlreadyRendered: this._lastRenderUsedWebGL }; }
		// Asking for the graphics card may have left the canvas without a way to draw on it otherwise.
		const blank = document.createElement('canvas');
		blank.width = canvas.width;
		blank.height = canvas.height;
		return { ...done, canvas: blank };
	}

	_renderToImageData(options: DeferredRenderOptions = {}): ImageData {
		this._lastRenderUsedWebGL = false;
		const photo = this._photo;
		if (!photo) { return super._renderToImageData(); }
		const { settings } = this.settingsManager;
		const { data, width, height } = photo;
		if (!this._cachedStats && NormalizationHelper.needsStats(settings)) {
			this._cachedStats = ImageStatsCalculator.calculateIntegerStats(data, width, height, 1, false);
			this.vscode?.postMessage({ type: 'stats', value: this._cachedStats });
		}
		const debayer = settings.debayer ?? DEFAULT_DEBAYER;
		const mosaic = { data, width, height, typeMax: this._typeMax() };
		const how = planDevelopment(settings, debayer, mosaic.typeMax, this._cachedStats, debayer.autoWb ? this._autoGains(photo, debayer) : undefined);
		const target = options.targetCanvas ?? this._targetCanvas;
		if (target && this._webglRenderer.develop(target, mosaic, how, settings)) {
			this._lastRenderUsedWebGL = true;
			return options.placeholderImageData || new ImageData(1, 1);
		}
		return developOnCpu(mosaic, how);
	}

	/** The balance the last picture was drawn with, for the debayer panel. */
	get autoGains() { return this._photo && this._grayWorld ? this._grayWorld.gains : null; }

	getColorAtPixel(x: number, y: number, naturalWidth: number, naturalHeight: number): string {
		const photo = this._photo;
		if (!photo) { return super.getColorAtPixel(x, y, naturalWidth, naturalHeight); }
		const { data, width, height, pattern } = photo;
		if (width !== naturalWidth || height !== naturalHeight || x < 0 || y < 0 || x >= width || y >= height) { return ''; }
		const value = String(data[y * width + x]);
		if (!pattern) { return value; }
		const { grid, period } = getPatternGrid(pattern);
		return `${value} ${SITE_NAMES[grid[(y + photo.offsetY!) % period * period + (x + photo.offsetX!) % period]]}`;
	}
}
