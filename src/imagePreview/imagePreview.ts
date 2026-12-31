import { getCellIdColumns } from '../cells/cellIdColumns';
import { needsDisplayRange, numpyRangeModes } from '../../shared/display-settings';
import type { AutomationArguments, AutomationOperation, HostToViewerMessage } from '../../shared/viewer-protocol';
import type { ChannelDefaults } from '../../shared/viewer-settings';
import * as vscode from 'vscode';
import type { NanColorName } from '../../media/modules/nan-color';
import { Utils } from 'vscode-uri';
import { BinarySizeStatusBarEntry } from '../binarySizeStatusBarEntry';
import { MediaPreview, PreviewState } from '../mediaPreview';
import { escapeAttribute, getNonce } from '../util/dom';
import { SizeStatusBarEntry } from './sizeStatusBarEntry';
import { Scale, ZoomStatusBarEntry } from './zoomStatusBarEntry';
import { NormalizationStatusBarEntry } from './normalizationStatusBarEntry';
import { GammaStatusBarEntry } from './gammaStatusBarEntry';
import { BrightnessStatusBarEntry } from './brightnessStatusBarEntry';
import { LayersStatusBarEntry } from './layersStatusBarEntry';
import { HistogramStatusBarEntry } from './histogramStatusBarEntry';
import { ColorPickerModeStatusBarEntry } from './colorPickerModeStatusBarEntry';
import { MessageRouter } from './messageHandlers';
import type { IImagePreviewManager, ResourceProbe, LayerExportFormat, LayerExportOption, LayerExportResult } from './types';
import type { ImageFormatType, ImageSettings } from './appStateManager';
import { dicomFrameSeries, findDatasetPlane, omeSeries, planeAt, positionOfFrame, positionOfPage, withPlaneSources, type DatasetManifest, type DatasetPlane } from '../../shared/dataset';
import { parseOmeDatasetXml, tiffImageDescription } from './omeMetadataFile';
import { pngNeedsWorker } from '../../media/modules/png-header';
import { isNpyStack, NPZ_END_BYTES, NPZ_RANGE_MIN_BYTES, npzOpensInRanges } from '../../media/modules/npy-header';
import { DATASET_PROBE_BYTES, DATASET_RANGE_MIN_BYTES, DICOM_PROBE_BYTES, DICOM_RANGE_MIN_BYTES, readsInRanges, TIFF_RANGE_MIN_BYTES, RAW_PREVIEW_MIN_BYTES, localTiffRead } from '../../media/modules/ranged-datasets';
import { offeredRanges, type AutoRange } from '../../media/modules/auto-ranges';
import { isRawVolume, opensUnwrapped, processorModulesFor, resolveFormat, unwrappedPath, volumeFormatOf, type DecoderKind } from '../../media/modules/format-registry';
import { VIEWER_INBOX_GLOBAL, VIEWER_INBOX_SCRIPT } from '../../shared/viewer-inbox';
import { canPushSource, readLocalEnd, readLocalPrefix, matchesRevision, withLocalFile, PREFETCH_MAX_BYTES, PUSHED_SOURCE_MIN_BYTES, pushSource, pushSourceRange, startRawPreview, readRawRegion, type RawLayout } from './source-push';
import { decodeWithSystem, hasSystemImageDecoder } from './system-image-decoder';
import { fetchRemoteRange } from './remoteRange';

// Extended settings for webview (includes preview-local display settings).
interface WebviewImageSettings extends ImageSettings {
	nanColor: NanColorName;
	colorPickerShowModified: boolean;
	scanBarcodes: boolean;
	gpuAcceleration: boolean;
	scrollToZoom: boolean;
	fitUpscale: boolean;
	scaleBarAnchorToImage: boolean;
	navigationShortcuts: Record<string, string[]>;
	channelDefaults: ChannelDefaults;
	cellsAutoOpenPanel: 'auto' | 'always' | 'never';
	cellIdCols: string[];
}

/** Decoded by the general decode worker, which is worth starting with the page. */
const SCIENTIFIC_ARRAY_KINDS: ReadonlySet<DecoderKind> = new Set<DecoderKind>([
	'sgi', 'fits', 'dicom', 'netcdf', 'czi', 'nd2', 'lif', 'sdt', 'jxr', 'jp2', 'zarr']);
/** See `sourceIsReadWhole`; raw volumes, though `npy`, are the exception. */
const READ_WHOLE_KINDS: ReadonlySet<DecoderKind> = new Set<DecoderKind>([
	'netpbm', 'pfm', 'npy', 'exr', 'hdr', 'tga', 'sgi', 'fits', 'dicom', 'netcdf', 'sdt', 'jxl', 'jxr', 'jp2', 'layered']);

function nativeFormatForPath(path: string): ImageFormatType | undefined {
	if (/\.a?png$/i.test(path)) { return 'png'; }
	if (/\.(?:jpe?g|jpe|jfif|jif|jps|mpo|thm|jls)$/i.test(path)) { return 'jpg'; }
	if (/\.webp$/i.test(path)) { return 'webp'; }
	if (/\.avif$/i.test(path)) { return 'avif'; }
	if (/\.(?:bmp|dib)$/i.test(path)) { return 'bmp'; }
	if (/\.(?:ico|cur)$/i.test(path)) { return 'ico'; }
	return undefined;
}

function canUseNativeFirstPaint(settings: ImageSettings, surfaceMode: 'editor' | 'layers'): boolean {
	return surfaceMode === 'editor' &&
		settings.normalization.gammaMode === true &&
		settings.normalization.autoNormalize === false &&
		Math.abs(settings.gamma.in - settings.gamma.out) < 0.001 &&
		Math.abs(settings.brightness.offset) < 0.001 &&
		settings.rgbAs24BitGrayscale !== true;
}

/** TIFFs at least this large are streamed so decoding can start before the read ends. */
const STREAMED_TIFF_MIN_BYTES = 8 * 1024 * 1024;
function sourceRevision(stat: ResourceProbe['stat']): string | undefined {
	return stat?.localRevision ?? (stat && `${stat.size}|${stat.mtime}|${stat.ctime}`);
}

type SourceStart = 'immediate' | 'raw-preview' | 'on-request' | 'ranges-only';
let modulePreloadMapLoad: Promise<Record<string, string[]>> | undefined;

export class ImagePreview extends MediaPreview {
	private readonly depthRequests = new Map<string, { resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

	public requestDepthPlane(): Promise<Uint8Array> {
		if (this.previewState !== PreviewState.Active) return Promise.reject(new Error('Focus the depth image before opening it as a point cloud.'));
		const id = getNonce();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { this.depthRequests.delete(id); reject(new Error('The image viewer did not respond to the depth export request.')); }, 30000);
			this.depthRequests.set(id, { resolve, reject, timer });
			this.postViewerMessage({ type: 'requestDepthPlane', id });
		});
	}

	private readonly automationRequests = new Map<string, { resolve: (result: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

	/**
	 * Runs one viewer automation operation (the same contract the browser host,
	 * Python and MCP use) against this preview. The viewer waits for decoding
	 * to finish before answering.
	 */
	public automate(operation: AutomationOperation, args: AutomationArguments = {}): Promise<unknown> {
		const id = getNonce();
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => { this.automationRequests.delete(id); reject(new Error(`The image viewer did not answer the ${operation} request.`)); }, 30000);
			this.automationRequests.set(id, { resolve, reject, timer });
			void this.postViewerMessage({ type: 'automationRequest', id, operation, args });
		});
	}

	private postViewerMessage(message: HostToViewerMessage): Thenable<boolean> {
		if (this.isDisposed) { return Promise.resolve(false); }
		return this._webviewEditor.webview.postMessage(message);
	}

	private _imageSize: string | undefined;
	private _imageZoom: Scale | undefined;
	private _currentFormat: import('./appStateManager').ImageFormatType | undefined;

	// Image collection management
	private _imageCollection: vscode.Uri[] = [];
	private readonly _remoteRanges = new Map<string, AbortController>();
	private _currentImageIndex: number = 0;
	// True while the Layers compositing panel is active for this view. A view is
	// either a layer view or a collection, never both.
	private _isLayerView: boolean = false;
	// 'layers' when this preview is the dedicated, retained Layers window.
	private _surfaceMode: 'editor' | 'layers' = 'editor';
	private _preloadedImageData: Map<string, { uri: vscode.Uri; webviewUri: string; loaded: boolean }> = new Map();
	private _currentComparisonState: { peerUris: string[]; isShowingPeer: boolean } | undefined;
	private _datasetManifest: DatasetManifest | undefined;
	// Folder datasets cannot be reconstructed from one of their single-frame files.
	private readonly _collectionDatasets = new Map<string, DatasetManifest>();
	private _datasetSeriesIndex = 0;
	private _datasetCoordinates: Record<string, number> = {};
	private _datasetCurrentResource: vscode.Uri | undefined;

	private readonly _sizeStatusBarEntry: SizeStatusBarEntry;
	private readonly _zoomStatusBarEntry: ZoomStatusBarEntry;
	private readonly _normalizationStatusBarEntry: NormalizationStatusBarEntry;
	private readonly _gammaStatusBarEntry: GammaStatusBarEntry;
	private readonly _brightnessStatusBarEntry: BrightnessStatusBarEntry;
	private readonly _layersStatusBarEntry: LayersStatusBarEntry;
	private readonly _histogramStatusBarEntry: HistogramStatusBarEntry;
	private readonly _colorPickerModeStatusBarEntry: ColorPickerModeStatusBarEntry;
	private readonly _messageRouter: MessageRouter;

	private readonly _onDidGetLayerExportCompatibility = this._register(new vscode.EventEmitter<LayerExportOption[]>());
	public readonly onDidGetLayerExportCompatibility = this._onDidGetLayerExportCompatibility.event;
	private readonly _onDidExportLayerDocument = this._register(new vscode.EventEmitter<LayerExportResult>());
	public readonly onDidExportLayerDocument = this._onDidExportLayerDocument.event;

	private _openTimestamp: number = 0;
	private _latestRenderToken?: string;
	/** The sources the page may still request (its first image, recent switches), by token. */
	private readonly _pushableSources = new Map<string, { resource: vscode.Uri; size: number; start: SourceStart; version?: number | string }>();
	private _sourcePushGeneration = 0;
	/** The byte-range push in progress (a PSD's layer section); a newer request or page stops it. */
	private _rangePushGeneration = 0;
	private _rangePush: { token: string; id: number } = { token: '', id: NaN };
	private _rawPreview: ReturnType<typeof startRawPreview> = null;
	// Like the decoded cache in the page, keep only the current and previous
	// layouts. No open descriptors or source rasters stay in the host.
	private readonly _rawFiles = new Map<string, { resource: vscode.Uri; layout: RawLayout }>();
	private _switchGeneration = 0;
	private _lastSwitch?: { generation: number; revision?: string };
	private _pageInitialized = false;
	/** +1 or -1: the next image in this direction is prefetched. */
	private _switchDirection = 1;
	private _lastPrefetchKey = '';

	public setOpenTimestamp(timestamp: number) {
		this._openTimestamp = timestamp;
		this.postViewerMessage({
			type: 'updateLoadStartTime',
			timestamp: timestamp
		});
	}

	constructor(
		private readonly extensionRoot: vscode.Uri,
		resource: vscode.Uri,
		webviewEditor: vscode.WebviewPanel,
		sizeStatusBarEntry: SizeStatusBarEntry,
		binarySizeStatusBarEntry: BinarySizeStatusBarEntry,
		zoomStatusBarEntry: ZoomStatusBarEntry,
		normalizationStatusBarEntry: NormalizationStatusBarEntry,
		gammaStatusBarEntry: GammaStatusBarEntry,
		brightnessStatusBarEntry: BrightnessStatusBarEntry,
		layersStatusBarEntry: LayersStatusBarEntry,
		histogramStatusBarEntry: HistogramStatusBarEntry,
		colorPickerModeStatusBarEntry: ColorPickerModeStatusBarEntry,
		private readonly _manager: IImagePreviewManager,
		openTimestamp?: number,
		surfaceMode: 'editor' | 'layers' = 'editor',
		private readonly _extensionVersion = 'unknown',
		private _initialProbe?: ResourceProbe,
	) {
		super(extensionRoot, resource, webviewEditor, binarySizeStatusBarEntry);
		this._openTimestamp = openTimestamp || Date.now();
		this._surfaceMode = surfaceMode;
		// A dedicated Layers window is always a layer view (collections disabled).
		if (surfaceMode === 'layers') {
			this._isLayerView = true;
		}

		this._sizeStatusBarEntry = sizeStatusBarEntry;
		this._zoomStatusBarEntry = zoomStatusBarEntry;
		this._normalizationStatusBarEntry = normalizationStatusBarEntry;
		this._gammaStatusBarEntry = gammaStatusBarEntry;
		this._brightnessStatusBarEntry = brightnessStatusBarEntry;
		this._layersStatusBarEntry = layersStatusBarEntry;
		this._histogramStatusBarEntry = histogramStatusBarEntry;
		this._colorPickerModeStatusBarEntry = colorPickerModeStatusBarEntry;
		this._messageRouter = new MessageRouter(this._sizeStatusBarEntry, this);

		this._register(webviewEditor.webview.onDidReceiveMessage(message => {
			if (message?.type === 'depthPlaneResult') {
				const request = this.depthRequests.get(message.id);
				if (!request) return;
				this.depthRequests.delete(message.id); clearTimeout(request.timer);
				if (message.error) request.reject(new Error(String(message.error)));
				else if (!(message.bytes instanceof Uint8Array) || message.bytes.length < 10) request.reject(new Error('The viewer returned invalid depth data.'));
				else request.resolve(message.bytes);
				return;
			}
			if (message?.type === 'automationResult') {
				const request = this.automationRequests.get(message.id);
				if (!request) return;
				this.automationRequests.delete(message.id); clearTimeout(request.timer);
				if (message.error) request.reject(new Error(String(message.error)));
				else request.resolve(message.result);
				return;
			}
			if (message?.type === 'systemDecodeRequest') {
				const id = String(message.id);
				void decodeWithSystem(new Uint8Array(message.bytes), String(message.extension ?? '')).then(
					bytes => this.postViewerMessage({ type: 'systemDecodeResult', id, bytes }),
					error => this.postViewerMessage({ type: 'systemDecodeResult', id, error: error instanceof Error ? error.message : String(error) }));
				return;
			}
			if (message?.type === 'remoteRangeRequest') {
				void this.onRemoteRangeRequest(message);
				return;
			}
			if (message?.type === 'remoteRangeCancel') {
				this._remoteRanges.get(String(message.id))?.abort();
				return;
			}
			if (message?.type === 'sourceRequest') {
				void this.onSourceRequest(message);
				return;
			}
			if (message?.type === 'sourceRangeRequest' || message?.type === 'sourceRangeCancel') {
				this.onSourceRangeRequest(message);
				return;
			}
			if (message?.type === 'rawRegionRequest') {
				const { id, token } = message;
				if (!Number.isSafeInteger(id) || typeof token !== 'string') { return; }
				const file = this._rawFiles.get(token);
				if (!file) {
					void this.postViewerMessage({ type: 'rawRegion', token, id });
					return;
				}
				void readRawRegion(file.resource, file.layout, message).catch(() => undefined).then(bytes => {
					void this.postViewerMessage({ type: 'rawRegion', token, id, bytes: this._rawFiles.get(token) === file ? bytes : undefined });
				});
				return;
			}
			if (message?.type === 'get-initial-data') {
				// A new page starts from the original URI. An ordinary refocus
				// retains the page, including its zoom, planes and decoded tiles.
				if (this._pageInitialized) { void this.refreshCollection(true); }
				this._pageInitialized = true;
			}
			this._messageRouter.handle(message);
		}));

		this._register(this._zoomStatusBarEntry.onDidChangeScale(e => {
			if (this.previewState === PreviewState.Active) {
				this.postViewerMessage({ type: 'setScale', scale: e.scale });
			}
		}));

		let visible = webviewEditor.visible;
		this._register(webviewEditor.onDidChangeViewState(() => {
			if (webviewEditor.visible !== visible) {
				visible = webviewEditor.visible;
				void this.postViewerMessage({ type: 'viewVisibility', visible });
			}
			if (webviewEditor.active) { this.describeImageToHost(); }
			this.updateStatusBar();

			// Also update the global state
			this.updateState();

			// Restore histogram state and image collection when webview becomes active
			if (webviewEditor.active && webviewEditor.visible) {
				this.sendHistogramState();
				void this.refreshCollection();
			}
		}));

		// Single unified settings update handler
		const updateSettings = (reason: string) => {
			// Get current settings from both managers. A visible preview of another
			// format than the active one keeps its own format's display settings.
			const display = this._currentFormat
				? this._manager.appStateManager.getSettingsForFormat(this._currentFormat)
				: this._manager.appStateManager.imageSettings;
			// Update status bar entries
			this._gammaStatusBarEntry.updateGamma(this._manager.appStateManager.imageSettings.gamma.in, this._manager.appStateManager.imageSettings.gamma.out);
			this._brightnessStatusBarEntry.updateBrightness(this._manager.appStateManager.imageSettings.brightness.offset);
			this._sizeStatusBarEntry.updateColorPickerMode(this._manager.settingsManager.getColorPickerShowModified());
			this._layersStatusBarEntry.show();

			// Create full settings object
			const webviewSettings = {
				normalization: display.normalization,
				gamma: display.gamma,
				brightness: display.brightness,
				rgbAs24BitGrayscale: display.rgbAs24BitGrayscale,
				scale24BitFactor: display.scale24BitFactor,
				normalizedFloatMode: display.normalizedFloatMode,
				colorPickerShowModified: this._manager.settingsManager.getColorPickerShowModified(),
				nanColor: this._manager.settingsManager.getNanColor(),
				showScaleBar: this._manager.settingsManager.getShowScaleBar(),
				showColorBar: this._manager.settingsManager.getShowColorBar(),
				showPatientSides: this._manager.settingsManager.getShowPatientSides(),
				scanBarcodes: this._manager.settingsManager.getScanBarcodes(),
				navigationShortcuts: vscode.workspace.getConfiguration('tiffVisualizer').get<Record<string, string[]>>('navigationShortcuts', {}),
				gpuAcceleration: this.getGpuAccelerationEnabled(),
				scrollToZoom: this.getScrollToZoom(),
				netcdfNorthUp: this.getNetcdfNorthUp(),
				keepPlaneRange: this.getKeepPlaneRange(),
				fitUpscale: this.getFitUpscale(),
				scaleBarAnchorToImage: this.getScaleBarAnchorToImage(),
				channelDefaults: this.getChannelDefaults(),
				cellsAutoOpenPanel: this.getCellsAutoOpenPanel(),
				cellIdCols: getCellIdColumns()
			};

			// Send to webview once
			this.sendSettingsUpdate(webviewSettings, reason);
			this.updateStatusBar();
		};

		// Subscribe to both managers but use single update function.
		this._register(this._manager.settingsManager.onDidChangeSettings(() => updateSettings('preview-settings-changed')));
		// Per-format settings (normalization, gamma, brightness) only apply if format matches
		this._register(this._manager.appStateManager.onDidChangeSettings(() => {
			// Only update if settings are for our format (prevents cross-format contamination)
			if (this._currentFormat === this._manager.appStateManager.currentFormat) {
				updateSettings('format-settings-changed');
			}
		}));
		this._register(vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('tiffVisualizer.navigationShortcuts')
				|| e.affectsConfiguration('tiffVisualizer.gpuAcceleration')
				|| e.affectsConfiguration('tiffVisualizer.scrollToZoom')
				|| e.affectsConfiguration('tiffVisualizer.fitUpscale')
				|| e.affectsConfiguration('tiffVisualizer.netcdfNorthUp')
				|| e.affectsConfiguration('tiffVisualizer.keepPlaneRange')
				|| e.affectsConfiguration('tiffVisualizer.scaleBar.anchorToImage')
				|| e.affectsConfiguration('tiffVisualizer.channels')
				|| e.affectsConfiguration('tiffVisualizer.cells.autoOpenPanel')
				|| e.affectsConfiguration('tiffVisualizer.cells.cellIdCol')) {
				updateSettings('configuration-changed');
			}
		}));

		// Initialize the image collection with the current image
		this._imageCollection = [this.resource];

		// Add the first image to preloaded data tracking
		const webviewUri = this._webviewEditor.webview.asWebviewUri(this.resource);
		this._preloadedImageData.set(this.resource.toString(), {
			uri: this.resource,
			webviewUri: webviewUri.toString(),
			loaded: false
		});

		void this.render();
	}

	protected override onResourceChange(): void {
		// The panel watches the file that opened it. While browsing another
		// entry, replacing that file must leave the visible image alone.
		if (this._imageCollection[this._currentImageIndex]?.toString() !== this.resource.toString()) { return; }
		if (this._imageCollection.length > 1) {
			this.switchToImageAtIndex(this._currentImageIndex);
		} else {
			super.onResourceChange();
		}
	}

	public override dispose(): void {
		if (this.isDisposed) { return; }
		// MediaPreview disposes the panel listeners as soon as the tab closes.
		// A second onDidDispose listener can disappear before it runs.
		for (const request of this.depthRequests.values()) {
			clearTimeout(request.timer);
			request.reject(new Error('The image preview was closed during depth export.'));
		}
		this.depthRequests.clear();
		for (const request of this.automationRequests.values()) {
			clearTimeout(request.timer);
			request.reject(new Error('The image preview was closed.'));
		}
		this.automationRequests.clear();
		this.cancelRemoteRanges();
		this._switchGeneration++;
		this._sourcePushGeneration++;
		this._rangePushGeneration++;
		this.cancelRawPreview();
		this._pushableSources.clear();
		this._rawFiles.clear();
		if (this.previewState === PreviewState.Active) {
			this._sizeStatusBarEntry.hide(this);
			this._zoomStatusBarEntry.hide(this);
			this._normalizationStatusBarEntry.forceHide();
			this._gammaStatusBarEntry.hide();
			this._brightnessStatusBarEntry.hide();
			this._layersStatusBarEntry.hide();
			this._histogramStatusBarEntry.hide();
			this._colorPickerModeStatusBarEntry.hide();
		}
		super.dispose();
	}

	public get viewColumn() {
		return this._webviewEditor.viewColumn;
	}

	public zoomIn() {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'zoomIn' });
		}
	}

	public zoomOut() {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'zoomOut' });
		}
	}

	public copyImage() {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'copyImage' });
		}
	}

	public pastePosition() {
		if (this.previewState === PreviewState.Active) {
			// Get the stored position from the manager (shared across all webviews)
			const manager = this._manager as any;
			if (manager.getCopiedPosition) {
				const positionState = manager.getCopiedPosition();
				if (positionState) {
					this.postViewerMessage({
						type: 'pastePosition',
						state: positionState
					});
				} else {
					// No position copied - let webview show error
					this.postViewerMessage({ type: 'pastePosition' });
				}
			} else {
				this.postViewerMessage({ type: 'pastePosition' });
			}
		}
	}

	public resetZoom() {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'resetZoom' });
		}
	}

	public async getLayerExportCompatibility(): Promise<LayerExportOption[] | undefined> {
		if (this.previewState !== PreviewState.Active) { return undefined; }
		return new Promise(resolve => {
			const subscription = this.onDidGetLayerExportCompatibility(options => { subscription.dispose(); resolve(options); });
			this.postViewerMessage({ type: 'getLayerExportCompatibility' });
		});
	}

	public async exportLayerDocument(format: LayerExportFormat, colorBar = false): Promise<LayerExportResult | undefined> {
		if (this.previewState !== PreviewState.Active) { return undefined; }
		return new Promise(resolve => {
			const subscription = this.onDidExportLayerDocument(result => {
				if (result.format !== format) { return; }
				subscription.dispose(); resolve(result);
			});
			this.postViewerMessage({ type: 'exportLayerDocument', format, colorBar });
		});
	}

	public startComparison(peerUri: vscode.Uri) {
		if (this.previewState === PreviewState.Active) {
			// Update comparison state
			if (!this._currentComparisonState) {
				this._currentComparisonState = { peerUris: [], isShowingPeer: false };
			}
			if (!this._currentComparisonState.peerUris.includes(peerUri.toString())) {
				this._currentComparisonState.peerUris.push(peerUri.toString());
			}

			this.postViewerMessage({ type: 'start-comparison', peerUri: peerUri.toString() });
		}
	}

	public updatePreview() {
		// Instead of full render (which reloads HTML), just send updated settings
		// This allows fast parameter updates without HTML reload
		this.sendCurrentSettings();
	}

	private sendCurrentSettings() {
		// Create full settings object
		const webviewSettings = {
			normalization: this._manager.appStateManager.imageSettings.normalization,
			gamma: this._manager.appStateManager.imageSettings.gamma,
			brightness: this._manager.appStateManager.imageSettings.brightness,
			rgbAs24BitGrayscale: this._manager.appStateManager.imageSettings.rgbAs24BitGrayscale,
			scale24BitFactor: this._manager.appStateManager.imageSettings.scale24BitFactor,
			normalizedFloatMode: this._manager.appStateManager.imageSettings.normalizedFloatMode,
			nanColor: this._manager.settingsManager.getNanColor(),
			colorPickerShowModified: this._manager.settingsManager.getColorPickerShowModified(),
			showScaleBar: this._manager.settingsManager.getShowScaleBar(),
			showColorBar: this._manager.settingsManager.getShowColorBar(),
			showPatientSides: this._manager.settingsManager.getShowPatientSides(),
			scanBarcodes: this._manager.settingsManager.getScanBarcodes(),
			navigationShortcuts: vscode.workspace.getConfiguration('tiffVisualizer').get<Record<string, string[]>>('navigationShortcuts', {}),
			gpuAcceleration: this.getGpuAccelerationEnabled(),
			scrollToZoom: this.getScrollToZoom(),
			netcdfNorthUp: this.getNetcdfNorthUp(),
			keepPlaneRange: this.getKeepPlaneRange(),
			fitUpscale: this.getFitUpscale(),
				scaleBarAnchorToImage: this.getScaleBarAnchorToImage(),
			channelDefaults: this.getChannelDefaults(),
			cellsAutoOpenPanel: this.getCellsAutoOpenPanel(),
			cellIdCols: getCellIdColumns()
		};

		// Send to webview
		this.sendSettingsUpdate(webviewSettings, 'preview-refresh');
	}

	private getGpuAccelerationEnabled(): boolean {
		return vscode.workspace
			.getConfiguration('tiffVisualizer')
			.get<boolean>('gpuAcceleration', true);
	}

	private getScaleBarAnchorToImage(): boolean {
		return vscode.workspace.getConfiguration('tiffVisualizer.scaleBar').get<boolean>('anchorToImage', true);
	}

	private getFitUpscale(): boolean {
		return vscode.workspace.getConfiguration('tiffVisualizer').get<boolean>('fitUpscale', true);
	}

	private getNetcdfNorthUp(): boolean {
		return vscode.workspace.getConfiguration('tiffVisualizer').get<boolean>('netcdfNorthUp', true);
	}

	private getKeepPlaneRange(): boolean {
		return vscode.workspace.getConfiguration('tiffVisualizer').get<boolean>('keepPlaneRange', false);
	}

	private getScrollToZoom(): boolean {
		return vscode.workspace.getConfiguration('tiffVisualizer').get<boolean>('scrollToZoom', false);
	}

	private getChannelDefaults(): ChannelDefaults {
		const config = vscode.workspace.getConfiguration('tiffVisualizer.channels');
		return {
			autoComposite: config.get<boolean>('autoComposite', false),
			autoOpenPanel: config.get<boolean>('autoOpenPanel', false),
			colorsByName: config.get<Record<string, string>>('colorsByName', {}),
			colorsByNumber: config.get<Record<string, string>>('colorsByNumber', {}),
			groups: config.get<Record<string, unknown>>('groups', {}),
		};
	}

	private getCellsAutoOpenPanel(): 'auto' | 'always' | 'never' {
		const value = vscode.workspace.getConfiguration('tiffVisualizer.cells').get<string>('autoOpenPanel', 'auto');
		return value === 'always' || value === 'never' ? value : 'auto';
	}

	public setImageSize(size: string): void {
		this._imageSize = size;
	}

	public getImageSize(): string | undefined {
		return this._imageSize;
	}

	public setImageZoom(zoom: Scale): void {
		this._imageZoom = zoom;
	}

	public setCurrentFormat(format: import('./appStateManager').ImageFormatType): void {
		this._currentFormat = format;
	}

	/** What the viewer reported about the shown image (its `formatInfo`). */
	private _imageDescription: Record<string, unknown> | undefined;

	public setImageDescription(info: Record<string, unknown> | undefined): void {
		this._imageDescription = info;
		this.describeImageToHost();
	}

	/** The range the image is shown with in Auto mode, with its name if it has one. */
	private _shownRange: { min: number; max: number; label?: string } | undefined;

	/**
	 * The status bar and the commands describe one image, while every tab has
	 * its own: tell them about this one when it reports news or becomes active.
	 */
	private describeImageToHost(): void {
		if (!this._webviewEditor.active) { return; }
		const info = this._imageDescription as Parameters<SizeStatusBarEntry['updateFormatInfo']>[0] | undefined;
		if (info) {
			this._sizeStatusBarEntry.updateFormatInfo(info);
			const { bitsPerSample, sampleFormat } = info;
			if (bitsPerSample !== undefined && sampleFormat !== undefined) {
				this._normalizationStatusBarEntry.updateFormatInfo({ ...info, bitsPerSample, sampleFormat });
			}
			this._manager.appStateManager.setFormatInfo(info);
		}
		if (this._shownRange) {
			const { min, max, label } = this._shownRange;
			this._manager.settingsManager.updateImageStats(min, max);
			this._normalizationStatusBarEntry.updateImageStats(min, max, label);
		}
	}

	/** The ranges Auto mode can use for the shown image, the default first; empty when only its minimum and maximum. */
	public getAutoRanges(): AutoRange[] {
		return offeredRanges(this._imageDescription, this._shownRange ?? {});
	}

	public setAutoRange(label: string): void {
		this.postViewerMessage({ type: 'setAutoRange', label });
	}

	public getCurrentFormat(): import('./appStateManager').ImageFormatType | undefined {
		return this._currentFormat;
	}

	public getNormalizationStatusBarEntry(): NormalizationStatusBarEntry {
		return this._normalizationStatusBarEntry;
	}

	public getSizeStatusBarEntry(): SizeStatusBarEntry {
		return this._sizeStatusBarEntry;
	}

	public getWebview(): vscode.Webview {
		return this._webviewEditor.webview;
	}

	public fireLayerExportCompatibilityEvent(options: LayerExportOption[]): void {
		this._onDidGetLayerExportCompatibility.fire(options);
	}

	public fireLayerExportEvent(result: LayerExportResult): void {
		this._onDidExportLayerDocument.fire(result);
	}

	public getManager(): IImagePreviewManager {
		return this._manager;
	}

	public isPreviewActive(): boolean {
		return this.previewState === PreviewState.Active;
	}

	public updateHistogramVisibility(isVisible: boolean): void {
		this._histogramStatusBarEntry.updateVisibility(isVisible);
		// Update global histogram state
		this._manager.appStateManager.setHistogramVisible(isVisible);
	}

	/**
	 * Sync the histogram status bar entry with the current visibility state.
	 * Unlike updateHistogramVisibility, this doesn't update the global state.
	 */
	public syncHistogramStatusBar(isVisible: boolean): void {
		this._histogramStatusBarEntry.updateVisibility(isVisible);
	}

	public toggleHistogram(): void {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'toggleHistogram' });
		}
	}

	public toggleMetadata(): void {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'toggleMetadata' });
		}
	}

	public toggleMeasure(): void {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'toggleMeasure' });
		}
	}

	public toggleChannels(): void {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'toggleChannels' });
		}
	}

	public toggleCells(): void {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'toggleCells' });
		}
	}

	public toggleScaleBar(): void {
		// Flip the SESSION flag rather than telling one webview to flip its own
		// copy. The settings-changed event then pushes the new value to every
		// open preview, and any preview created later starts from it — which is
		// what makes the choice stick for the session instead of resetting the
		// next time a webview is built.
		const shown = this._manager.settingsManager.toggleScaleBar();
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'toggleScaleBar', shown });
		}
	}

	public toggleOrientationLetters(): void {
		const shown = this._manager.settingsManager.toggleOrientationLetters();
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'toggleOrientationLetters', shown });
		}
	}

	public toggleColorBar(): void {
		const shown = this._manager.settingsManager.toggleColorBar();
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'toggleColorBar', shown });
		}
	}

	/**
	 * Send the global histogram state to the webview.
	 * Called when the webview becomes active to restore histogram visibility.
	 */
	private sendHistogramState(): void {
		const histogramState = this._manager.appStateManager.histogramState;
		this.postViewerMessage({
			type: 'restoreHistogramState',
			isVisible: histogramState.isVisible,
			position: histogramState.position,
			scaleMode: histogramState.scaleMode
		});
		this.postViewerMessage({
			type: 'restoreMetadataState',
			isVisible: this._manager.appStateManager.metadataVisible,
		});
		// Also update the status bar to reflect the current state
		this._histogramStatusBarEntry.updateVisibility(histogramState.isVisible);
	}

	// Image collection management methods
	public get imageCollection(): readonly vscode.Uri[] {
		return this._imageCollection;
	}

	/** The image currently displayed (the active collection entry, or the resource). */
	public getCurrentImage(): vscode.Uri {
		if (this._datasetCurrentResource) { return this._datasetCurrentResource; }
		return this._imageCollection[this._currentImageIndex] ?? this.resource;
	}

	/**
	 * The dataset currently open, if this preview is showing one.
	 *
	 * Exposed so commands can act on what the user is already looking at — the
	 * 3D volume export in particular, which would otherwise make them pick the
	 * same folder a second time and re-scan it.
	 */
	public get datasetManifest(): DatasetManifest | undefined {
		return this._datasetManifest;
	}

	/** Which series of `datasetManifest` is on screen. */
	public get datasetSeriesIndex(): number {
		return this._datasetSeriesIndex;
	}

	public setDatasetManifest(manifest: DatasetManifest): void {
		this._datasetManifest = manifest;
		const entry = this._imageCollection[this._currentImageIndex] || this.resource;
		this._collectionDatasets.set(entry.toString(), manifest);
		this._datasetSeriesIndex = Math.max(0, Math.min(manifest.series.length - 1, manifest.initialSeriesIndex || 0));
		this._datasetCoordinates = { ...(manifest.initialCoordinates || {}) };
		const resources = manifest.series.flatMap(series => series.planes.map(plane => vscode.Uri.parse(plane.resourceUri)));
		this.ensureLocalResourceRoots(resources);
		this.sendDatasetManifest();
	}

	public sendDatasetManifest(): void {
		if (!this._datasetManifest) { return; }
		const manifest = withPlaneSources(this._datasetManifest, resourceUri =>
			this._webviewEditor.webview.asWebviewUri(vscode.Uri.parse(resourceUri)).toString());
		this.postViewerMessage({
			type: 'setDataset',
			manifest,
			seriesIndex: this._datasetSeriesIndex,
			coordinates: this._datasetCoordinates,
		});
	}

	/** Promote a directly opened multi-frame DICOM object to the shared dataset UI. */
	public registerDicomFrames(frameCount: number, frameLabels?: unknown, frameLayout?: unknown): void {
		if (this._datasetManifest) { return; }
		const resource = this.getCurrentImage();
		const series = dicomFrameSeries(resource.toString(), frameCount, frameLabels, frameLayout);
		if (!series) { return; }
		// The file opened on its first stored frame, which may be any slice.
		const { seriesIndex, coordinates } = positionOfFrame(series, 0);
		this.setDatasetManifest({
			id: `dicom-frames-${resource.toString()}`,
			kind: 'dicom',
			label: Utils.basename(resource),
			series,
			initialSeriesIndex: seriesIndex,
			initialCoordinates: coordinates,
		});
	}

	public navigateDataset(seriesIndex: number, coordinates: Record<string, number>): void {
		const manifest = this._datasetManifest;
		if (!manifest) { return; }
		const found = findDatasetPlane(manifest, seriesIndex, coordinates);
		if (!found) {
			vscode.window.showWarningMessage('No image plane is available at that dataset position.');
			return;
		}
		const { plane, series, seriesIndex: safeSeriesIndex, coordinates: safeCoordinates } = found;
		const previous = safeSeriesIndex === this._datasetSeriesIndex ? this._datasetCoordinates : undefined;
		this._datasetSeriesIndex = safeSeriesIndex;
		this._datasetCoordinates = safeCoordinates;
		this._datasetCurrentResource = vscode.Uri.parse(plane.resourceUri);
		this.sendDatasetPlane(plane);
		// A series of one file per slice: offer the next slice along the axis
		// just stepped, so stepping on reads nothing (as collections do).
		const axis = previous && series.axes.find(candidate => (previous[candidate.key] ?? 0) !== safeCoordinates[candidate.key]);
		if (axis && previous) {
			const step = Math.sign(safeCoordinates[axis.key] - (previous[axis.key] ?? 0));
			const wanted = { ...safeCoordinates, [axis.key]: safeCoordinates[axis.key] + step };
			const next = planeAt(series, wanted);
			if (next && next.resourceUri !== plane.resourceUri) {
				const resource = vscode.Uri.parse(next.resourceUri);
				this.offerPrefetchOf(resource, this._webviewEditor.webview.asWebviewUri(resource).toString(), this._switchGeneration);
			}
		}
	}

	public async registerOmeDataset(description: any): Promise<void> {
		if (this._datasetManifest || !description) { return; }
		const generation = this._switchGeneration;
		const currentResource = description.currentResourceUri ? vscode.Uri.parse(description.currentResourceUri) : this.getCurrentImage();
		const baseDirectory = Utils.dirname(currentResource);
		const resolveFile = (fileName: string | undefined): vscode.Uri | undefined => {
			if (!fileName) { return currentResource; }
			const normalized = String(fileName).replace(/\\/g, '/');
			if (normalized.startsWith('/') || normalized.split('/').includes('..')) { return undefined; }
			const resolved = Utils.joinPath(baseDirectory, ...normalized.split('/').filter(Boolean));
			const basePath = baseDirectory.path.endsWith('/') ? baseDirectory.path : `${baseDirectory.path}/`;
			return resolved.path.startsWith(basePath) ? resolved : undefined;
		};

		if (description.metadataFile) {
			const metadataResource = resolveFile(String(description.metadataFile));
			if (!metadataResource) {
				vscode.window.showWarningMessage('OME BinaryOnly metadata reference is outside the image folder and was not opened.');
				return;
			}
			try {
				const bytes = await vscode.workspace.fs.readFile(metadataResource);
				const lower = metadataResource.path.toLowerCase();
				const xml = lower.endsWith('.ome') || lower.endsWith('.xml')
					? new TextDecoder('utf-8').decode(bytes)
					: tiffImageDescription(bytes);
				const parsed = parseOmeDatasetXml(xml);
				if (!parsed) { throw new Error('referenced file contains no OME Image metadata'); }
				if (description.metadataUuid && parsed.uuid && description.metadataUuid !== parsed.uuid) {
					throw new Error(`metadata UUID mismatch (expected ${description.metadataUuid}, found ${parsed.uuid})`);
				}
				description = {
					...description,
					uuid: parsed.uuid || description.metadataUuid,
					series: parsed.series,
				};
			} catch (error) {
				vscode.window.showWarningMessage(`Could not load referenced OME metadata '${description.metadataFile}': ${error instanceof Error ? error.message : String(error)}`);
				return;
			}
		}

		const seriesDescriptions: any[] = Array.isArray(description.series)
			? description.series
			: Array.isArray(description.planes) ? [description] : [];
		if (seriesDescriptions.length === 0) { return; }
		const planes: any[] = seriesDescriptions.flatMap((series: any) => series.planes || []);
		const resources = new Map<any, vscode.Uri | undefined>(planes.map(plane => [plane, resolveFile(plane.fileName)]));
		const availability = new Map<string, boolean>();
		const uniqueResources = new Map<string, vscode.Uri>();
		for (const resource of resources.values()) {
			if (resource) { uniqueResources.set(resource.toString(), resource); }
		}
		await Promise.all([...uniqueResources.values()].map(async resource => {
			try { await vscode.workspace.fs.stat(resource); availability.set(resource.toString(), true); }
			catch { availability.set(resource.toString(), false); }
		}));
		const datasetSeries = omeSeries(seriesDescriptions, plane => {
			const resourceUri = resources.get(plane)?.toString();
			return resourceUri && availability.get(resourceUri) ? resourceUri : undefined;
		});
		if (datasetSeries.length === 0) { return; }
		const availablePlaneCount = datasetSeries.reduce((sum, series) => sum + series.planes.length, 0);
		const missing = planes.length - availablePlaneCount;
		const initial = positionOfPage(datasetSeries, currentResource.toString(), description.currentPageIndex);
		const manifest: DatasetManifest = {
			id: `ome-${description.uuid || seriesDescriptions[0]?.imageId || currentResource.toString()}`,
			kind: 'ome-tiff',
			label: description.imageName || seriesDescriptions[0]?.imageName || Utils.basename(baseDirectory),
			series: datasetSeries,
			initialSeriesIndex: initial.seriesIndex,
			initialCoordinates: initial.coordinates,
		};
		if (generation !== this._switchGeneration) { return; }
		this.setDatasetManifest(manifest);
		if (missing > 0) {
			vscode.window.showWarningMessage(`OME dataset opened with ${missing} unavailable plane mapping${missing === 1 ? '' : 's'}.`);
		}
	}

	private sendDatasetPlane(plane: DatasetPlane): void {
		const resource = vscode.Uri.parse(plane.resourceUri);
		this.postViewerMessage({
			type: 'switchToDatasetPlane',
			uri: this._webviewEditor.webview.asWebviewUri(resource).toString(),
			resourceUri: resource.toString(),
			formatHint: plane.format,
			pageIndex: plane.pageIndex,
			frameIndex: plane.frameIndex,
			seriesIndex: this._datasetSeriesIndex,
			coordinates: this._datasetCoordinates,
		});
	}

	/**
	 * Images to add as layers once the webview is ready (used when a Layers
	 * window is opened with extra images, e.g. a whole collection).
	 */
	private _initialLayers: vscode.Uri[] = [];
	public setInitialLayers(uris: vscode.Uri[]): void {
		this._initialLayers = uris;
	}

	/** Send the queued initial layers to the webview (once it has loaded). */
	public sendInitialLayers(): void {
		if (this._initialLayers.length > 0) {
			const uris = this._initialLayers;
			this._initialLayers = [];
			this.addLayerImages(uris);
		}
	}

	/**
	 * Ensure the webview's localResourceRoots cover the directories of the given
	 * URIs, reassigning webview.options at most once. Reassigning options reloads
	 * the webview, so callers should pass a whole batch to avoid repeated reloads,
	 * and this is a no-op when every folder is already covered.
	 */
	public ensureLocalResourceRoots(uris: vscode.Uri[]): void {
		const currentRoots = this._webviewEditor.webview.options.localResourceRoots ?? [];
		const toAdd: vscode.Uri[] = [];
		const isCovered = (dir: vscode.Uri): boolean => {
			return [...currentRoots, ...toAdd].some(root => {
				if (root.scheme !== dir.scheme || root.authority !== dir.authority) {
					return false;
				}
				const rootPath = root.path.endsWith('/') ? root.path : `${root.path}/`;
				return dir.path === root.path || dir.path.startsWith(rootPath);
			});
		};
		for (const uri of uris) {
			const dir = Utils.dirname(uri).with({ query: '', fragment: '' });
			if (!isCovered(dir)) {
				toAdd.push(dir);
			}
		}
		if (toAdd.length > 0) {
			this._webviewEditor.webview.options = {
				...this._webviewEditor.webview.options,
				localResourceRoots: [...currentRoots, ...toAdd],
			};
		}
	}

	/**
	 * The exclusive mode of this view. A preview is either a layer-compositing
	 * view or an image collection, never both.
	 */
	public getViewMode(): 'layers' | 'collection' | 'normal' {
		if (this._isLayerView) { return 'layers'; }
		if (this._imageCollection.length > 1) { return 'collection'; }
		return 'normal';
	}

	/** Called when the webview reports the Layers panel opened/closed. */
	public setLayerMode(active: boolean): void {
		this._isLayerView = active;
		this._manager.refreshActiveMode();
	}

	/**
	 * Convert layer resource URIs to webview-safe URIs so the webview can re-fetch
	 * them when restoring a layer stack after a reload. Ensures the folders are in
	 * localResourceRoots first.
	 */
	public resolveLayerUris(resourceUris: string[]): void {
		const uris = resourceUris.map(s => vscode.Uri.parse(s));

		const currentRoots = this._webviewEditor.webview.options.localResourceRoots ?? [];
		const rootsToAdd = uris
			.map(u => Utils.dirname(u).with({ query: '', fragment: '' }))
			.filter(dir => !currentRoots.some(r => r.toString() === dir.toString()));
		if (rootsToAdd.length > 0) {
			this._webviewEditor.webview.options = {
				...this._webviewEditor.webview.options,
				localResourceRoots: [...currentRoots, ...rootsToAdd],
			};
		}

		const map: { [key: string]: string } = {};
		for (const u of uris) {
			map[u.toString()] = this._webviewEditor.webview.asWebviewUri(u).toString();
		}
		this.postViewerMessage({ type: 'layerUrisResolved', map });
	}

	public getSurfaceMode(): 'editor' | 'layers' {
		return this._surfaceMode;
	}

	/** Bring this preview's tab to the foreground. */
	public reveal(): void {
		this._webviewEditor.reveal();
	}

	/**
	 * Send images to the webview to be decoded and added as layers. Reuses
	 * ensureLocalResourceRoots so the webview can fetch files outside the initial folder.
	 * @param uris Image resources to add as layers.
	 */
	public addLayerImages(uris: vscode.Uri[]): void {
		if (uris.length === 0) { return; }
		if (this._imageCollection.length > 1) {
			vscode.window.showWarningMessage('Layers are not available for a multi-image collection.');
			return;
		}
		this.ensureLocalResourceRoots(uris);
		const images = uris.map(u => ({
			src: this._webviewEditor.webview.asWebviewUri(u).toString(),
			resourceUri: u.toString(),
		}));
		this.postViewerMessage({ type: 'addLayerImages', images });
	}

	/** Returns true if the image was added, false if it was already in the collection. */
	public async addToImageCollection(uri: vscode.Uri): Promise<boolean> {
		if (this._isLayerView) {
			// This view is a layer composition — collections are disabled here.
			return false;
		}
		if (this._imageCollection.some(img => img.toString() === uri.toString())) {
			return false;
		}

		this._imageCollection.push(uri);
		// Adding a second image makes this a collection — keep the menu state in sync.
		this._manager.refreshActiveMode();

		// Make sure the webview can fetch this image's folder. Reassigning
		// webview.options reloads the webview, so this is a no-op when the folder
		// is already covered (e.g. it's inside the workspace).
		this.ensureLocalResourceRoots([uri]);

		// Start preloading the image data (async, don't wait)
		this.preloadImageData(uri);
		this.offerPrefetch(this._switchGeneration);
		// Update overlay immediately
		this.updateImageCollectionOverlay();
		return true;
	}

	public jumpToCollectionIndex(index: number): void {
		if (index < 0 || index >= this._imageCollection.length || index === this._currentImageIndex) {
			return;
		}
		this.saveCurrentZoomState();
		this.switchToImageAtIndex(index);
	}

	public removeCurrentFromCollection(): void {
		if (this._imageCollection.length <= 1) {
			return; // Can't remove the only image
		}

		const removedKey = this._imageCollection[this._currentImageIndex].toString();
		this._imageCollection.splice(this._currentImageIndex, 1);
		this._preloadedImageData.delete(removedKey);
		this._collectionDatasets.delete(removedKey);

		// If we removed the last item, step back one index
		if (this._currentImageIndex >= this._imageCollection.length) {
			this._currentImageIndex = this._imageCollection.length - 1;
		}

		this.switchToImageAtIndex(this._currentImageIndex);
	}


	public toggleToNextImage(): void {
		if (this._imageCollection.length <= 1) {
			return; // No other images to toggle to
		}

		// Save current zoom/position state
		this.saveCurrentZoomState();

		// Move to next image (cycle back to 0 if at end)
		this._switchDirection = 1;
		this._currentImageIndex = (this._currentImageIndex + 1) % this._imageCollection.length;

		// Update current resource and reload
		this.switchToImageAtIndex(this._currentImageIndex);
	}

	public toggleToPreviousImage(): void {
		if (this._imageCollection.length <= 1) {
			return; // No other images to toggle to
		}

		// Save current zoom/position state
		this.saveCurrentZoomState();

		// Move to previous image (cycle to end if at beginning)
		this._switchDirection = -1;
		this._currentImageIndex = (this._currentImageIndex - 1 + this._imageCollection.length) % this._imageCollection.length;

		// Update current resource and reload
		this.switchToImageAtIndex(this._currentImageIndex);
	}

	private async preloadImageData(uri: vscode.Uri): Promise<void> {
		const key = uri.toString();
		const webviewUri = this._webviewEditor.webview.asWebviewUri(uri);

		// Store the webview URI for later use
		this._preloadedImageData.set(key, {
			uri: uri,
			webviewUri: webviewUri.toString(),
			loaded: false
		});
	}

	private saveCurrentZoomState(): void {
		if (this.previewState === PreviewState.Active) {
			this.postViewerMessage({ type: 'getComparisonState' });
		}
	}

	/** The watcher covers the original document. Check the other entries
	 * when the user returns, without reopening an unchanged, retained view. */
	private async refreshCollection(reloaded = false): Promise<void> {
		this.updateImageCollectionOverlay();
		const entry = this._imageCollection[this._currentImageIndex];
		const last = this._lastSwitch;
		if (!entry || entry.toString() === this.resource.toString() || last?.generation !== this._switchGeneration) { return; }
		if (!reloaded && last.revision) {
			const stat = await this._manager.statResource(entry).catch(() => undefined);
			if (last.revision === sourceRevision(stat) || last.generation !== this._switchGeneration
				|| this.previewState === PreviewState.Disposed) { return; }
		}
		this.switchToImageAtIndex(this._currentImageIndex);
	}

	private switchToImageAtIndex(index: number): void {
		if (index < 0 || index >= this._imageCollection.length) {
			return;
		}

		this._currentImageIndex = index;
		const newResource = this._imageCollection[index];
		const cacheKey = newResource.toString();
		const cachedData = this._preloadedImageData.get(cacheKey);
		const loadStartTime = Date.now();
		const generation = ++this._switchGeneration;
		void this.sourceOffer(newResource).then(({ source, rangedNpy, revision, binarySize }) => {
			// A later switch has already been sent.
			if (generation !== this._switchGeneration || this.previewState === PreviewState.Disposed) { return; }
			this._lastSwitch = { generation, revision };
			this.setBinarySize(binarySize);
			this.postSwitchToImage(newResource, cachedData?.webviewUri, loadStartTime, source, rangedNpy, revision);
			this.offerPrefetch(generation);
		});
	}

	/**
	 * Offers the next collection image in the direction of travel; the viewer
	 * requests it once the current one has loaded, so the next switch reads
	 * nothing.
	 */
	private offerPrefetch(generation: number): void {
		const count = this._imageCollection.length;
		if (count < 2) { return; }
		const resource = this._imageCollection[(this._currentImageIndex + this._switchDirection + count) % count];
		this.offerPrefetchOf(resource, this.collectionWebviewUri(resource), generation);
	}

	/** Offer `resource` (shown at `uri`) for the viewer to read while it is idle. */
	private offerPrefetchOf(resource: vscode.Uri, uri: string, generation: number): void {
		void this.pushableStat(resource, PREFETCH_MAX_BYTES).then(stat => {
			if (!stat || stat.rangedNpy || generation !== this._switchGeneration) { return; }
			// The viewer already holds (or is fetching) this exact file.
			const key = `${resource.toString()}|${stat.size}|${stat.revision ?? stat.mtime}`;
			if (key === this._lastPrefetchKey) { return; }
			this._lastPrefetchKey = key;
			const token = getNonce();
			this.registerPushableSource(token, resource, stat.size, 'immediate', stat.revision ?? stat.mtime);
			this.postViewerMessage({ type: 'prefetchSource', uri, token, ...stat });
		});
	}

	private collectionWebviewUri(resource: vscode.Uri): string {
		return this._preloadedImageData.get(resource.toString())?.webviewUri
			|| this._webviewEditor.webview.asWebviewUri(resource).toString();
	}

	private postSwitchToImage(newResource: vscode.Uri, webviewUri: string | undefined, loadStartTime: number, source: { token: string; size: number; mtime: number; previewToken?: string } | undefined, rangedNpy?: boolean, revision?: string): void {
		// Dataset navigation belongs to the outgoing entry, not the collection.
		this._datasetManifest = undefined;
		this._datasetCurrentResource = undefined;
		this._datasetSeriesIndex = 0;
		this._datasetCoordinates = {};
		// Send switch request to webview
		this.postViewerMessage({
			type: 'switchToImage',
			uri: webviewUri || this._webviewEditor.webview.asWebviewUri(newResource).toString(),
			resourceUri: newResource.toString(),
			formatHint: this._manager.getResourceFormatHint(newResource),
			loadStartTime,
			collection: {
				currentIndex: this._currentImageIndex,
				totalImages: this._imageCollection.length,
				show: this._imageCollection.length > 1
			},
			source, rangedNpy, sourceRevision: revision,
			rawLayouts: this._manager.rawLayouts,
		});

		const dataset = this._collectionDatasets.get(newResource.toString());
		if (dataset) { this.setDatasetManifest(dataset); }

		// Update overlay
		this.updateImageCollectionOverlay();

		// Restore comparison state after the image loads (zoom is handled webview-side)
		setTimeout(() => {
			if (this._currentComparisonState && this._currentComparisonState.peerUris.length > 0) {
				this.postViewerMessage({
					type: 'restoreComparisonState',
					state: this._currentComparisonState
				});
			}
		}, 300);
	}

	public updateImageCollectionOverlay(): void {
		// A visible editor beside the active one still owns its collection.
		if (this.previewState !== PreviewState.Disposed) {
			const overlayData = {
				totalImages: this._imageCollection.length,
				currentIndex: this._currentImageIndex,
				show: this._imageCollection.length > 1
			};

			this.postViewerMessage({
				type: 'updateImageCollectionOverlay',
				data: overlayData
			});
		}
	}

	private sendSettingsUpdate(settings: WebviewImageSettings, reason: string): void {
		// Send to both Active and Visible previews (for multi-preview support)
		if (this.previewState === PreviewState.Active || this.previewState === PreviewState.Visible) {
			// Use the currently displayed image URI (not always the original resource when
			// using the image collection). This prevents settings updates from triggering
			// a full reload when the webview is showing a different image in the collection.
			const currentResource = this.getCurrentImage();
			const uri = this._webviewEditor.webview.asWebviewUri(currentResource);
			const webviewSafeSettings = {
				...settings,
				resourceUri: currentResource.toString(),
				src: uri.toString()
			};

			this.postViewerMessage({
				type: 'updateSettings',
				settings: webviewSafeSettings,
				reason
			});
		}
	}

	private _imageRange: { min: number; max: number } | undefined;

	public get imageRange() {
		return this._imageRange;
	}

	public setImageStats(stats: { min: number; max: number; label?: string } | null | undefined) {
		this._imageRange = stats && stats.min < stats.max ? { min: stats.min, max: stats.max } : undefined;
		if (!stats) { return; }
		this._shownRange = stats;
		this.describeImageToHost();
		for (const resolve of this._imageRangeWaiters.splice(0)) { resolve(this._imageRange); }
	}

	private readonly _imageRangeWaiters: ((range: { min: number; max: number } | undefined) => void)[] = [];

	public applyRobustRange(): void {
		void this.postViewerMessage({ type: 'requestRobustRange' });
	}

	public measuredImageRange(): Promise<{ min: number; max: number } | undefined> {
		if (this._imageRange) { return Promise.resolve(this._imageRange); }
		return new Promise(resolve => {
			const timer = setTimeout(() => resolve(undefined), 15000);
			this._imageRangeWaiters.push(range => { clearTimeout(timer); resolve(range); });
		});
	}

	public updateStatusBar() {
		if (this.previewState !== PreviewState.Active) {
			this._sizeStatusBarEntry.hide(this);
			this._zoomStatusBarEntry.hide(this);
			this._normalizationStatusBarEntry.forceHide();
			this._gammaStatusBarEntry.hide();
			this._brightnessStatusBarEntry.hide();
			this._layersStatusBarEntry.hide();
			this._histogramStatusBarEntry.hide();
			return;
		}

		if (this._webviewEditor.active && this._webviewEditor.visible) {
			this._sizeStatusBarEntry.show(this, this._imageSize || '');
			this._zoomStatusBarEntry.show(this, this._imageZoom || 'fit');

			// Show the Layers button while a preview is active.
			this._layersStatusBarEntry.show();

			// Always show normalization controls for all image formats
			const normSettings = this._manager.appStateManager.imageSettings.normalization;
			this._normalizationStatusBarEntry.setRgbAs24BitMode(
				this._manager.appStateManager.imageSettings.rgbAs24BitGrayscale
			);
			this._normalizationStatusBarEntry.setNormalizedFloatMode(
				this._manager.appStateManager.imageSettings.normalizedFloatMode
			);
			this._normalizationStatusBarEntry.updateNormalization(
				normSettings.min,
				normSettings.max
			);
			this._normalizationStatusBarEntry.show(
				normSettings.autoNormalize,
				normSettings.gammaMode
			);

			// Show gamma/brightness controls when in gamma mode
			if (normSettings.gammaMode) {
				this._gammaStatusBarEntry.updateGamma(this._manager.appStateManager.imageSettings.gamma.in, this._manager.appStateManager.imageSettings.gamma.out);
				this._brightnessStatusBarEntry.updateBrightness(this._manager.appStateManager.imageSettings.brightness.offset);
				this._gammaStatusBarEntry.show();
				this._brightnessStatusBarEntry.show();
			} else {
				this._gammaStatusBarEntry.hide();
				this._brightnessStatusBarEntry.hide();
			}
		}

		// Always show histogram button
		this._histogramStatusBarEntry.show();
	}

	protected override async getWebviewContents(nonce = getNonce()): Promise<string> {
		const version = Date.now().toString();

		// Detect format from file extension for HTML generation
		// Note: We do NOT call setImageFormat() here to avoid premature format switching
		// The webview will report the actual format via formatInfo message
		// Only the size: a 0-byte file still goes through the normal load, and the
		// viewer's error view uses it to say the file is empty.
		const initial = this._initialProbe;
		this._initialProbe = undefined;
		const { stat, prefix } = initial ?? await this._manager.identifyResource(this.resource);
		// A slow filesystem can finish probing after the tab has closed.
		if (this.isDisposed) { return ''; }
		const sourceSize = stat?.size;
		if (nonce === this._latestRenderToken && this._imageCollection[this._currentImageIndex] === this.resource) {
			this.setBinarySize(sourceSize);
		}
		const formatHint = this._manager.getResourceFormatHint(this.resource);
		const kind = resolveFormat(this.resource.path, formatHint)?.kind;
		// A hint names the content, which decides over the name throughout the startup.
		const lower = formatHint ? `.${formatHint.toLowerCase()}` : unwrappedPath(this.resource.path).toLowerCase();
		// The page unpacks these before a decoder sees them, so none may start on the compressed bytes.
		const packed = opensUnwrapped(this.resource.path);
		const isTiff = kind === 'tiff';
		const remoteTiffUrl = isTiff && !packed && /^(?:https?)$/.test(this.resource.scheme)
			? this.resource.toString()
			: undefined;
		const isPfm = kind === 'pfm' && !lower.endsWith('.dpt');
		const isNetpbm = /\.(?:ppm|pbm|pnm|pam)$/.test(lower);
		const isNpy = lower.endsWith('.npy') || lower.endsWith('.npz') || !!volumeFormatOf(lower);
		const isExr = kind === 'exr';
		const isHdr = kind === 'hdr';
		const isScientificArray = !!kind && SCIENTIFIC_ARRAY_KINDS.has(kind);
		const isLayeredDocument = kind === 'layered';
		// A content-identified TIFF whose URL happens to end in .jpg must never
		// take the browser's native-JPEG bootstrap. The TIFF hint has higher
		// authority than the path throughout the complete startup pipeline.
		const nativeFormat = isTiff ? undefined : nativeFormatForPath(lower);
		const targetImageSettings = nativeFormat
			? this._manager.appStateManager.getSettingsForFormat(nativeFormat)
			: this._manager.appStateManager.imageSettings;
		const nativeFirstPaint = !!nativeFormat && canUseNativeFirstPaint(targetImageSettings, this._surfaceMode);

		// Merge settings from both managers:
		// - normalization, gamma, brightness, rgbAs24BitGrayscale, scale24BitFactor, normalizedFloatMode from appStateManager (per-format)
		// - nan color / color-picker mode from preview settings
		const settings = {
			normalization: targetImageSettings.normalization,
			gamma: targetImageSettings.gamma,
			brightness: targetImageSettings.brightness,
			rgbAs24BitGrayscale: targetImageSettings.rgbAs24BitGrayscale,
			scale24BitFactor: targetImageSettings.scale24BitFactor,
			normalizedFloatMode: targetImageSettings.normalizedFloatMode,
			nanColor: this._manager.settingsManager.getNanColor(),
			colorPickerShowModified: this._manager.settingsManager.getColorPickerShowModified(),
			showScaleBar: this._manager.settingsManager.getShowScaleBar(),
			showColorBar: this._manager.settingsManager.getShowColorBar(),
			showPatientSides: this._manager.settingsManager.getShowPatientSides(),
			scanBarcodes: this._manager.settingsManager.getScanBarcodes(),
			viewSwitches: this._manager.appStateManager.viewSwitches,
			systemImageDecoder: hasSystemImageDecoder(),
			remoteRangeHost: true,
			rawLayouts: this._manager.rawLayouts,
			plyVisualizerInstalled: !!vscode.extensions.getExtension('kleinicke.ply-visualizer'),
			navigationShortcuts: vscode.workspace.getConfiguration('tiffVisualizer').get<Record<string, string[]>>('navigationShortcuts', {}),
			gpuAcceleration: this.getGpuAccelerationEnabled(),
			scrollToZoom: this.getScrollToZoom(),
			netcdfNorthUp: this.getNetcdfNorthUp(),
			keepPlaneRange: this.getKeepPlaneRange(),
			fitUpscale: this.getFitUpscale(),
				scaleBarAnchorToImage: this.getScaleBarAnchorToImage(),
			channelDefaults: this.getChannelDefaults(),
			cellsAutoOpenPanel: this.getCellsAutoOpenPanel(),
			cellIdCols: getCellIdColumns()
		};

		const cspSource = this._webviewEditor.webview.cspSource;

		const uri = this._webviewEditor.webview.asWebviewUri(this.resource);
		const workspaceUri = vscode.workspace.getWorkspaceFolder(this.resource)?.uri ?? this.resource;
		const folderUri = this._webviewEditor.webview.asWebviewUri(workspaceUri);

		// Extend settings with required properties for JavaScript
		const extendedSettings = {
			...settings,
			sourceSize,
			sourceRevision: sourceRevision(stat),
			resourceUri: this.resource.toString(),
			src: uri.toString(),
			remoteTiffUrl,
			formatHint,
			rangedNpy: false,
			tiffRangeToken: undefined as string | undefined,
			folder: folderUri.toString(),
			version: version,
			surfaceMode: this._surfaceMode, // 'layers' = dedicated Layers window
			extensionVersion: this._extensionVersion,
			vscodeVersion: vscode.version,
			loadStartTime: this._openTimestamp // For total elapsed time measurement (captured when file was opened)
		};

		const componentCssUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'imagePreview.bundle.css'));
		const cssUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'imagePreview.css'));
		const jsUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'imagePreview.bundle.js'));
		const decodeWorkerUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'decodeWorker.bundle.js'));
		const fastRawWorkerUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'fastRawWorker.bundle.js'));
		const layeredDecodeWorkerUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'layeredDecodeWorker.bundle.js'));
		const pngDecodeWorkerUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'pngDecodeWorker.bundle.js'));
		const stripDecodeWorkerUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'stripDecodeWorker.bundle.js'));
		const wasmUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'wasm', 'tiff-wasm.wasm'));
		// The JPEG XL decoder is a separate module; naming it here costs nothing,
		// and nothing fetches it until a .jxl is opened.
		const jxlWasmUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'wasm', 'jxl-wasm.wasm'));
		const codecWasmUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'wasm', 'codec-wasm.wasm'));
		// The bundle's own chunks, and those of the processor family this format
		// will import, fetched in parallel instead of one import level at a time.
		// JPEG and PNG can show their first frame before the application starts.
		// Leave the resource bridge free for those image bytes until then.
		const imageFirst = nativeFirstPaint && (nativeFormat === 'png' || nativeFormat === 'jpg');
		const preloadMap: Record<string, string[]> = imageFirst ? {} : await this.modulePreloadMap();
		const preloadChunks = new Set([
			...(preloadMap[''] || []),
			...processorModulesFor(resolveFormat(this.resource.path, formatHint)?.kind ?? 'png').flatMap(name => preloadMap[name] || []),
		]);
		const modulePreloads = [...preloadChunks].map(chunk =>
			`<link rel="modulepreload" href="${escapeAttribute(this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', ...chunk.split('/'))).toString())}" nonce="${nonce}">`
		).join('\n\t');
		const geotiffUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'geotiff.min.js'));
		const pakoUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'pako.min.js'));
		const layeredPreviewFallbackUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'layeredPreviewFallback.bundle.js'));
		const layerDocumentWriterUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'layerDocumentWriter.bundle.js'));
		const imagejRoiUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'imagejRoi.bundle.js'));
		// Named here so the Cells section can read a segmentation, table or mask; nothing fetches either until a file is added.
		const cellsWorkerUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'xeniumCellsWorker.bundle.js'));
		const tileWorkerUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'xeniumTileWorker.bundle.js'));
		const transcriptsWasmUri = this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'wasm', 'transcripts-wasm.wasm'));
		const vendorAssets = {
			wasm: wasmUri.toString(),
			barcode: {
				worker: this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'barcodeWorker.bundle.js')).toString(),
				wasm: this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'wasm', 'tapirscan.wasm')).toString(),
			},
			workers: {
				'decodeWorker.bundle.js': decodeWorkerUri.toString(),
				'fastRawWorker.bundle.js': fastRawWorkerUri.toString(),
				'layeredDecodeWorker.bundle.js': layeredDecodeWorkerUri.toString(),
				'pngDecodeWorker.bundle.js': pngDecodeWorkerUri.toString(),
				'stripDecodeWorker.bundle.js': stripDecodeWorkerUri.toString(),
				'cameraRawWorker.bundle.js': this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'cameraRawWorker.bundle.js')).toString(),
				'xeniumCellsWorker.bundle.js': cellsWorkerUri.toString(),
				'xeniumTileWorker.bundle.js': tileWorkerUri.toString(),
			},
			transcriptsWasm: transcriptsWasmUri.toString(),
			jxlWasm: jxlWasmUri.toString(),
			codecWasm: codecWasmUri.toString(),
			// Fetched when the sensor values of a camera raw photo are asked for.
			rawWasm: this._webviewEditor.webview.asWebviewUri(this.extensionResource('media', 'wasm', 'raw-wasm.wasm')).toString(),
			geotiff: geotiffUri.toString(),
			pako: pakoUri.toString(),
			layeredPreviewFallback: layeredPreviewFallbackUri.toString(),
			layerDocumentWriter: layerDocumentWriterUri.toString(),
			imagejRoi: imagejRoiUri.toString(),
			nonce,
		};
		// An NPZ is usually one stored array, which the fast raw worker views in
		// place; the page starts the Rust worker for other archives.
		const warmFastRawDecoder = lower.endsWith('.tga') || /\.p[pna]m$/.test(lower) || /\.pf[m4]$/.test(lower) || lower.endsWith('.npy') || lower.endsWith('.npz');
		// Bitmaps and half floats have no in-place view.
		const warmGeneralDecoder = isTiff || /\.(?:pbm|phm)$/.test(lower) || lower.endsWith('.npz') || !!volumeFormatOf(lower) || isExr || isHdr || isScientificArray;
		const warmPng = kind === 'png' && pngNeedsWorker(prefix);
		const warmDecoderBundleName = warmPng ? 'pngDecodeWorker.bundle.js'
			: isLayeredDocument ? 'layeredDecodeWorker.bundle.js'
			: warmFastRawDecoder ? 'fastRawWorker.bundle.js'
			: warmGeneralDecoder ? 'decodeWorker.bundle.js' : null;
		const warmDecoderUri = warmDecoderBundleName && vendorAssets.workers[warmDecoderBundleName];
		const speculativeDecodeFormat = packed ? null
			: isTiff ? 'tiff'
			: lower.endsWith('.tga') ? 'tga'
			: isNetpbm ? 'ppm'
			: isPfm ? 'pfm'
				: lower.endsWith('.npy') || lower.endsWith('.npz') ? 'npy'
					: isHdr ? 'hdr'
							: null;
		let warmSourceRead = warmPng || this.sourceIsReadWhole(this.resource);
		// Large TIFFs are read as a stream into a buffer of the file's size, so the
		// strip pool can start decoding ranges whose bytes have arrived while the
		// rest is still being read. The size comes from the host because webview
		// resource responses carry no Content-Length.
		// Local sources are pushed by the host (see source-push.ts) instead.
		let streamSourceBytes = 0;
		let sourceStart: SourceStart = 'immediate';
		let pushedSourceBytes = 0;
		const pushable = warmSourceRead && canPushSource(this.resource);
		if (stat && warmSourceRead && (isTiff || pushable)) {
			try {
				const { size } = stat;
				streamSourceBytes = isTiff && !packed && size >= STREAMED_TIFF_MIN_BYTES ? size : 0;
				if (pushable) { sourceStart = await this.localSourceStart(this.resource, size, prefix); }
				if (sourceStart === 'ranges-only') {
					extendedSettings.rangedNpy = true;
					if (isTiff) {
						this.registerPushableSource(nonce, this.resource, size, 'ranges-only', stat.localRevision ?? stat.mtime);
						extendedSettings.tiffRangeToken = nonce;
					}
					warmSourceRead = false;
					streamSourceBytes = 0;
				}
				pushedSourceBytes = warmSourceRead && pushable && size >= PUSHED_SOURCE_MIN_BYTES ? size : 0;
			} catch { /* stream nothing; the ordinary read still works */ }
		}
		// A native PNG can be visible before the exact samples are needed.
		// Starting two reads at once competes with the first frame. The page
		// requests the source as the viewer starts after the native preview.
		const deferPng = warmPng && nativeFirstPaint;
		if (pushedSourceBytes > 0) {
			this.registerPushableSource(nonce, this.resource, pushedSourceBytes, deferPng ? 'on-request' : sourceStart, stat?.localRevision ?? stat?.mtime);
		}
		// The page requests the PNG itself. Other pushes start in render().
		const hostPushes = pushedSourceBytes > 0 && !deferPng;
		// The previous editor's display mode says nothing about a new NPY.
		// Let the worker select the correct mode once it reads the dtype.
		const speculativeStats = speculativeDecodeFormat === 'npy'
			? numpyRangeModes(format => this._manager.appStateManager.getSettingsForFormat(format))
			: needsDisplayRange(targetImageSettings);
		const rangeFormats = isTiff ? (['tiff-int', 'tiff-uint16', 'tiff-float', 'tiff-float-gray'] as const).filter(format => {
			const display = this._manager.appStateManager.getSettingsForFormat(format);
			return needsDisplayRange(display) && !display.rgbAs24BitGrayscale;
		}) : null;
		// Only large PPM byte swaps and NumPy range scans warm up optional WASM.
		// Header parsing and transferring samples never require the module.
		const warmRawWasm = pushedSourceBytes >= 16 * 1024 * 1024 && (speculativeDecodeFormat === 'ppm'
			|| (typeof speculativeStats !== 'boolean' && (speculativeStats.float || speculativeStats.uint)));
		const decoderWarmup = warmSourceRead ? /* js */`
		(function () {
			const imageSourceUri = ${JSON.stringify(uri.toString())};
			const sourceReadMetrics = {};
			// A progressive view of the source while it is read, for large TIFFs:
			// the strip pool dispatches each range once its bytes have arrived.
			// The bootstrap decode below must not take (transfer) the buffer while
			// the viewer may still be copying ranges out of it, so it waits for
			// releaseImageStream(), which the viewer calls when it is done or
			// when it claims that decode.
			const streamBytes = ${streamSourceBytes};
			let releaseImageStream = () => {};
			const imageStreamReleased = streamBytes > 0 ? new Promise(resolve => { releaseImageStream = resolve; }) : null;
			// Local sources arrive as sourceChunk messages from the host, in file
			// order, tagged with this page's token.
			const pushedBytes = ${pushedSourceBytes};
			const pushToken = ${JSON.stringify(pushedSourceBytes > 0 ? nonce : null)};
			// acquireVsCodeApi() works once per page; the viewer reuses this one.
			const vscodeApi = pushedBytes > 0 ? (window.__tiffVisualizerBootstrap?.vscode || acquireVsCodeApi()) : null;
			if (vscodeApi) window.__tiffVisualizerVsCodeApi = vscodeApi;
			// The inbox keeps chunks that arrive before this script runs.
			const hostPushes = ${hostPushes};
			const inbox = window.${VIEWER_INBOX_GLOBAL};
			const createStream = total => ({
				total,
				received: 0,
				bytes: null,
				error: null,
				waiters: [],
				whenAvailable(end) {
					if (this.error) return Promise.reject(this.error);
					if (this.rawPreview || this.received >= Math.min(end, this.total)) return Promise.resolve();
					return new Promise((resolve, reject) => this.waiters.push({ end, resolve, reject }));
				},
				settle() {
					const pending = this.waiters;
					this.waiters = [];
					for (const waiter of pending) {
						if (this.error) waiter.reject(this.error);
						else if (this.rawPreview || this.received >= Math.min(waiter.end, this.total)) waiter.resolve();
						else this.waiters.push(waiter);
					}
				}
			});
			const imageStream = streamBytes > 0 ? createStream(streamBytes) : null;
			if (imageStream) imageStream.mayHaveFilePreview = ${sourceStart === 'raw-preview'};
			const readPushed = stream => new Promise((resolve, reject) => {
				let bytes = null;
				let idle = 0;
				let retries = 0;
				let done = false;
				const finish = error => {
					done = true;
					clearTimeout(idle);
					window.removeEventListener('message', onChunk);
					if (error) reject(error); else resolve(bytes.buffer);
				};
				// Ask from the first missing byte; a request replaces the host's
				// previous push. Chunks that stop arriving are asked for again.
				const stalled = () => {
					if (++retries > 3) finish(new Error('pushed image source stalled'));
					else request();
				};
				const request = () => {
					clearTimeout(idle);
					idle = setTimeout(stalled, 5000);
					vscodeApi.postMessage({ type: 'sourceRequest', token: pushToken, offset: stream.received,
						allowPreview: stream === imageStream && !retries && stream.mayHaveFilePreview });
				};
				function onChunk(event) {
					const chunk = event.data;
					if (chunk?.type !== 'sourceChunk' || chunk.token !== pushToken) return;
					if (chunk.error) return finish(new Error(chunk.error));
					if (chunk.rawPreview && stream === imageStream && !stream.received) {
						stream.rawPreview = { ...chunk.rawPreview, token: pushToken };
						// No resident source. The token authorizes original sample reads.
						bytes = new Uint8Array(0);
						stream.settle();
						finish(null);
						return;
					}
					// A chunk of a push this page has since replaced.
					if (chunk.offset !== stream.received) return;
					if (!(chunk.bytes instanceof Uint8Array) || !chunk.bytes.byteLength) {
						return finish(new Error('invalid source chunk'));
					}
					const count = chunk.bytes.byteLength;
					if (stream.received + count > stream.total) {
						return finish(new Error('pushed image source is larger than announced'));
					}
					// A single complete, independently owned chunk is already the source.
					if (!bytes && count === stream.total && chunk.bytes.byteOffset === 0
						&& chunk.bytes.buffer.byteLength === stream.total) {
						bytes = chunk.bytes;
					} else {
						bytes ||= new Uint8Array(stream.total);
						bytes.set(chunk.bytes, chunk.offset);
						// Only copied, independently owned pieces can be freed.
						// The first paint can precede garbage collection by seconds.
						if (!chunk.bytes.byteOffset && count === chunk.bytes.buffer.byteLength) {
							try { chunk.bytes.buffer.transfer?.(0); } catch { /* Not detachable. */ }
						}
					}
					stream.bytes = bytes;
					stream.received += count;
					stream.settle();
					if (stream.received === bytes.byteLength) finish(null);
					else { retries = 0; clearTimeout(idle); idle = setTimeout(request, 5000); }
				}
				window.addEventListener('message', onChunk);
				// Chunks that arrived before this listener, in order, in the same task.
				const isOwnChunk = message => message?.type === 'sourceChunk' && message.token === pushToken;
				for (const data of inbox ? inbox.claim(isOwnChunk) : []) {
					if (done) break;
					onChunk({ data });
				}
				if (done) return;
				// Ask only if the host is not pushing already, or once it stalls.
				if (hostPushes) { if (!idle) idle = setTimeout(stalled, 5000); }
				else request();
			});
			const imageBufferPromise = (async () => {
				if (pushedBytes > 0) {
					const readStart = performance.now();
					try {
						const buffer = await readPushed(imageStream || createStream(pushedBytes));
						sourceReadMetrics.responseMs = 0;
						sourceReadMetrics.arrayBufferMs = performance.now() - readStart;
						if (imageStream) setTimeout(releaseImageStream, 5000);
						return buffer;
					} catch (error) {
						if (imageStream) {
							// As for a failed fetch below: the viewer falls back to an ordinary read.
							imageStream.error = error instanceof Error ? error : new Error(String(error));
							imageStream.settle();
							releaseImageStream();
							throw imageStream.error;
						}
						// Otherwise read the resource the ordinary way.
					}
				}
				const responseStart = performance.now();
				const response = await fetch(imageSourceUri);
				sourceReadMetrics.responseMs = performance.now() - responseStart;
				if (!response.ok) throw new Error('image source warmup failed');
				const readStart = performance.now();
				if (imageStream && response.body) {
					try {
						const bytes = new Uint8Array(imageStream.total);
						imageStream.bytes = bytes;
						const reader = response.body.getReader();
						for (;;) {
							const { done, value } = await reader.read();
							if (done) break;
							if (imageStream.received + value.byteLength > bytes.byteLength) throw new Error('image grew while it was read');
							bytes.set(value, imageStream.received);
							imageStream.received += value.byteLength;
							imageStream.settle();
						}
						if (imageStream.received !== bytes.byteLength) throw new Error('image shrank while it was read');
						// Safety net: every range has been copied long before this,
						// even if the viewer never released the stream itself.
						setTimeout(releaseImageStream, 5000);
						sourceReadMetrics.arrayBufferMs = performance.now() - readStart;
						return bytes.buffer;
					} catch (error) {
						// Fail every pending range; the viewer falls back to an ordinary read.
						imageStream.error = error instanceof Error ? error : new Error(String(error));
						imageStream.settle();
						releaseImageStream();
						throw imageStream.error;
					}
				}
				const buffer = await response.arrayBuffer();
				sourceReadMetrics.arrayBufferMs = performance.now() - readStart;
				return buffer;
			})();
			const sourcePromise = ${warmDecoderUri ? `fetch(${JSON.stringify(warmDecoderUri)}).then(response => {
				if (!response.ok) throw new Error('decode worker warmup failed');
				return response.text();
			})` : 'null'};
			// Layered documents use it too: embedded PNGs decode in Rust on their
			// worker, and a PSD composite on the strip pool.
			const wasmResourcePromise = ${warmGeneralDecoder || warmPng || isLayeredDocument || warmRawWasm ? `fetch(${JSON.stringify(wasmUri.toString())}).then(response => {
				if (!response.ok) throw new Error('decoder WASM warmup failed');
				return { compileResponse: response.clone(), bytesResponse: response };
			})` : 'null'};
			let wasmBytesPromise = null;
			const getWasmBytes = wasmResourcePromise ? () => {
				wasmBytesPromise ||= wasmResourcePromise.then(resource => resource.bytesResponse.arrayBuffer());
				return wasmBytesPromise;
			} : null;
			const wasmModulePromise = wasmResourcePromise ? wasmResourcePromise.then(async resource => {
				const fallbackResponse = resource.compileResponse.clone();
				if (typeof WebAssembly.compileStreaming === 'function') {
					try {
						return await WebAssembly.compileStreaming(Promise.resolve(resource.compileResponse));
					} catch { /* incorrect MIME or unsupported response: use bytes below */ }
				}
				return WebAssembly.compile(await fallbackResponse.arrayBuffer());
			}) : null;
			const readyWorkerPromise = sourcePromise ? Promise.all([
				sourcePromise,
				wasmModulePromise ? wasmModulePromise.catch(() => null) : Promise.resolve(null)
			]).then(async ([source, wasmModule]) => {
				// A transferable compiled module is sufficient. Read and copy the
				// 3 MB payload only on the compile fallback path.
				const wasmBytes = !wasmModule && getWasmBytes && !${warmRawWasm} ? await getWasmBytes() : null;
				return new Promise((resolve, reject) => {
				const blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
				const worker = ${warmFastRawDecoder ? 'new Worker(blobUrl)' : `new Worker(blobUrl, { type: 'module' })`};
				const timeout = setTimeout(() => {
					worker.terminate();
					URL.revokeObjectURL(blobUrl);
					reject(new Error('decode worker warmup timed out'));
				}, 20000);
				worker.onerror = event => {
					clearTimeout(timeout);
					worker.terminate();
					URL.revokeObjectURL(blobUrl);
					reject(new Error(event.message || 'decode worker warmup failed'));
				};
				worker.onmessage = event => {
					if (event.data?.type !== 'ready') return;
					clearTimeout(timeout);
					worker.onmessage = null;
					worker.onerror = null;
					resolve({ worker, blobUrl, caps: event.data.caps || {}, wasmModule });
				};
				const wasmBuffer = wasmModule || !wasmBytes ? null : wasmBytes.slice(0);
				// An XCF preview composites in bands on the layered worker's own
				// workers; they boot while the file arrives.
				const initMessage = { type: 'init', tiffWasmModule: wasmModule, tiffWasmBuffer: wasmBuffer, prewarmBands: ${lower.endsWith('.xcf')} };
				worker.postMessage(initMessage, wasmBuffer ? [wasmBuffer] : []);
				});
			}) : null;
			const speculativeFormat = ${JSON.stringify(speculativeDecodeFormat)};
			const speculativeDecodeMetrics = { fileBytes: pushedBytes };
			const speculativeDecodePromise = speculativeFormat && readyWorkerPromise
				? Promise.all([readyWorkerPromise, imageBufferPromise, imageStreamReleased]).then(([adopted, buffer, streamed]) => new Promise(resolve => {
					// The stream has already decoded this IFD. Keep the original buffer
					// here instead of sending the entire file through WASM to plan it again.
					if (imageStream && buffer.byteLength === 0) {
						speculativeDecodeMetrics.fileBytes = streamBytes;
						resolve({ ok: true, result: { deferToParallelTiff: true } });
						return;
					}
					if (streamed === 'decoded') {
						speculativeDecodeMetrics.fileBytes = buffer.byteLength;
						resolve({ ok: true, sourceBuffer: buffer, result: { deferToParallelTiff: true } });
						return;
					}
					const id = 0;
					// TIFF page navigation and decoder fallback need the source bytes
					// after the decode. Rather than copying them before the transfer
					// (a full-file copy on the critical path), the worker transfers its
					// untouched input back as \`sourceBuffer\` (\`returnSource\`).
					const timeout = setTimeout(() => resolve({
						ok: false,
						error: 'speculative decode timed out'
					}), 30000);
					speculativeDecodeMetrics.start = performance.now();
					speculativeDecodeMetrics.fileBytes = buffer.byteLength;
					adopted.worker.onmessage = event => {
						if (event.data?.id !== id) return;
						clearTimeout(timeout);
						speculativeDecodeMetrics.end = performance.now();
						speculativeDecodeMetrics.durationMs = speculativeDecodeMetrics.end - speculativeDecodeMetrics.start;
						adopted.worker.onmessage = null;
						resolve(event.data);
					};
					try {
						adopted.worker.postMessage({
							id,
							format: speculativeFormat,
							buffer,
							options: {
								numpyDataset: speculativeFormat === 'npy',
								computeStats: ${JSON.stringify(speculativeStats)},
								rangeFormats: ${JSON.stringify(rangeFormats)},
								preferParallelTiff: speculativeFormat === 'tiff',
								preferParallelHdr: speculativeFormat === 'hdr',
								returnSource: speculativeFormat === 'tiff' || speculativeFormat === 'hdr'
							}
						}, [buffer]);
					} catch (error) {
						clearTimeout(timeout);
						resolve({
							ok: false,
							error: String(error),
							buffer
						});
					}
				}))
				: null;
			// Adopting the worker replaces its message handler, so ownership passes
			// to the viewer only after the bootstrap decode response has arrived.
			const workerPromise = readyWorkerPromise && speculativeDecodePromise
				? Promise.all([readyWorkerPromise, speculativeDecodePromise]).then(([adopted]) => adopted)
				: readyWorkerPromise;
			// Consume failures here as well as in DecodeWorkerClient so an optional
			// warmup never becomes an unhandled rejection.
			sourcePromise?.catch(() => {});
			imageBufferPromise.catch(() => {});
			wasmModulePromise?.catch(() => {});
			speculativeDecodePromise?.catch(() => {});
			if (imageStream) imageStream.nativeWorker = !!speculativeDecodePromise;
			workerPromise?.catch(() => {});
			window.__tiffVisualizerDecoderWarmup = {
				bundleName: ${JSON.stringify(warmDecoderBundleName)},
				imageSourceUri,
				// The host also pushes byte ranges of this source on request (pushed-source.ts).
				pushToken,
				pushedBytes,
				imageBufferPromise,
				imageStream,
				releaseImageStream,
				sourceReadMetrics,
				imageBufferClaimed: false,
				speculativeFormat,
				speculativeDecodePromise,
				speculativeDecodeMetrics,
				speculativeDecodeClaimed: false,
				sourcePromise,
				wasmBytesPromise,
				getWasmBytes,
				wasmModulePromise,
				workerPromise
			};
		}());` : '';
		const decoderWarmupScript = decoderWarmup && !deferPng ? `<script nonce="${nonce}">${decoderWarmup}</script>` : '';
		const appScripts = [jsUri.toString()];
		const staticScripts = appScripts.map((scriptUri, index) =>
			`<script${index === appScripts.length - 1 ? ' type="module"' : ''} src="${escapeAttribute(scriptUri)}" nonce="${nonce}"></script>`
		).join('\n\t');
		const bootstrapScript = nativeFirstPaint ? /* html */`
	<script nonce="${nonce}">
		(function () {
			const vscode = window.__tiffVisualizerVsCodeApi || acquireVsCodeApi();
			const image = document.getElementById('native-fast-preview');
			const persisted = vscode.getState() || {};
			const stateAllowsNative = !persisted.colormapConversionState &&
				(!persisted.displayColormap || persisted.displayColormap === 'none') &&
				!persisted.debayer && !persisted.compositeEnabled &&
				!(Array.isArray(persisted.layers) && (persisted.layers.length > 1 || persisted.layerActive));
			window.__tiffVisualizerBootstrap = {
				vscode,
				nativeImage: stateAllowsNative ? image : null,
				visibleTotalMs: null
			};

			let appStarted = false;
			const scripts = ${JSON.stringify(appScripts)};
			function startApp() {
				if (appStarted) return;
				appStarted = true;
				${deferPng ? decoderWarmup : ''}
				let index = 0;
				const loadNext = () => {
					if (index >= scripts.length) return;
					const script = document.createElement('script');
					const isApp = index === scripts.length - 1;
					script.src = scripts[index++];
					script.nonce = ${JSON.stringify(nonce)};
					if (isApp) script.type = 'module';
					script.addEventListener('load', loadNext, { once: true });
					script.addEventListener('error', loadNext, { once: true });
					document.body.append(script);
				};
				loadNext();
			}

			if (!stateAllowsNative || !image) {
				image?.remove();
				startApp();
				return;
			}
			const showThenStart = () => {
				document.body.classList.remove('loading');
				document.body.classList.add('ready');
				requestAnimationFrame(() => requestAnimationFrame(() => {
					// The first frame had an opportunity to reach the screen. Keep
					// the same click/open origin as the existing total measurement.
					window.__tiffVisualizerBootstrap.visibleTotalMs = Math.max(0, Date.now() - ${this._openTimestamp});
					startApp();
				}));
				setTimeout(startApp, 100);
			};
			// A complete cached image may still have a load event queued.
			if (image.complete) {
				if (image.naturalWidth > 0) showThenStart();
				else startApp();
			} else {
				image.addEventListener('load', showThenStart, { once: true });
				image.addEventListener('error', startApp, { once: true });
			}
		}());
	</script>` : '';

		return /* html */`<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<script nonce="${nonce}">${VIEWER_INBOX_SCRIPT}</script>

	<!-- Disable pinch zooming -->
	<meta name="viewport"
		content="width=device-width, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no">

	<title>Image Preview</title>

	<link rel="stylesheet" href="${escapeAttribute(cssUri.toString())}" type="text/css" media="screen" nonce="${nonce}">

	<link rel="stylesheet" href="${escapeAttribute(componentCssUri.toString())}" nonce="${nonce}">

	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob: ${cspSource}; script-src 'nonce-${nonce}' ${cspSource} 'wasm-unsafe-eval' 'unsafe-eval'; worker-src blob:;style-src ${cspSource} 'nonce-${nonce}'; connect-src ${cspSource} blob: https: http:;">
	<meta id="image-preview-settings" data-settings="${escapeAttribute(JSON.stringify(extendedSettings))}" data-resource="${escapeAttribute(uri.toString())}" data-folder="${escapeAttribute(folderUri.toString())}" data-version="${escapeAttribute(version)}">
	${modulePreloads}
</head>
<body class="container image${nativeFirstPaint ? ' loading' : ''}">
	<div class="loading-indicator" aria-label="Loading image"></div>
	<div class="image-load-error">
		<p>${vscode.l10n.t("An error occurred while loading the image.")}</p>
		<button type="button" class="measure-button" data-open-raw hidden>${vscode.l10n.t("Open as raw data…")}</button>
	</div>
	${nativeFirstPaint ? `<img id="native-fast-preview" class="scale-to-fit" data-format="${nativeFormat}" src="${escapeAttribute(uri.toString())}" alt="">` : ''}

	<script nonce="${nonce}">
		// Add error handler for module loading
		window.addEventListener('error', function(e) {
			console.error('TIFF Visualizer: Script error:', e.error, e.filename, e.lineno, e.colno);
		});

		window.addEventListener('unhandledrejection', function(e) {
			console.error('TIFF Visualizer: Unhandled promise rejection:', e.reason);
		});
	</script>

	<script nonce="${nonce}">window.__tiffVisualizerVendorAssets = ${JSON.stringify(vendorAssets)};</script>
	${decoderWarmupScript}
	${bootstrapScript || staticScripts}
</body>
</html>`;
	}

	protected override async render(): Promise<void> {
		try {
			const token = getNonce();
			this._latestRenderToken = token;
			const content = await this.getWebviewContents(token);
			if (this.isDisposed || this.previewState === PreviewState.Disposed || token !== this._latestRenderToken) {
				this._pushableSources.delete(token);
				return;
			}
			this._webviewEditor.webview.html = content;
			// Requests already in flight from the old document must not
			// supersede this page's transfer. Switches inside a page can
			// still retry and prefetch until the page itself is replaced.
			for (const previous of this._pushableSources.keys()) {
				if (previous !== token) { this._pushableSources.delete(previous); }
			}
			// The replaced page's push, if any, stops; the new page holds no prefetch.
			this.cancelRemoteRanges();
			this._sourcePushGeneration++;
			this._rangePushGeneration++;
			this.cancelRawPreview();
			this._rawFiles.clear();
			this._lastPrefetchKey = '';
			this.updateStatusBar();
			// Push the page's source while it boots; its inbox keeps the chunks
			// until the bootstrap listens (shared/viewer-inbox.ts).
			const source = this._pushableSources.get(token);
			if (source && source.start !== 'on-request' && source.start !== 'ranges-only') {
				void this.onSourceRequest({ token, offset: 0, allowPreview: true });
			}
		} catch (error) {
			console.error('TIFF Visualizer render error:', error);
		}
	}

	/** Stop any superseded host preview job. */
	private cancelRawPreview() {
		this._rawPreview?.cancel();
		this._rawPreview = null;
	}

	/**
	 * Starts the transfer at render time or on the page's request after a
	 * native preview. A retry resumes at the first missing byte after a
	 * 5 s stall. Each request replaces the push before it.
	 */
	private async onSourceRequest(message: { token?: unknown; offset?: unknown; allowPreview?: boolean }): Promise<void> {
		const token = typeof message.token === 'string' ? message.token : '';
		const source = this._pushableSources.get(token);
		const offset = message.offset;
		if (!source || source.start === 'ranges-only' || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset >= source.size) { return; }
		const generation = ++this._sourcePushGeneration;
		const current = () => generation === this._sourcePushGeneration && this.previewState !== PreviewState.Disposed;
		const allowPreview = message.allowPreview === true && !offset && source.start === 'raw-preview';
		this.cancelRawPreview();
		if (allowPreview) {
			try {
				const job = startRawPreview(source.resource, source.size, this.extensionResource('media', 'wasm', 'tiff-wasm.wasm').fsPath);
				this._rawPreview = job;
				const result = await job?.result;
				if (!current()) { return; }
				if (result && matchesRevision(result.layout, source.version)) {
					const { layout, data, head, min, max } = result;
					// Keep the current and previous image, as ImageNavigation does.
					// Reopening one file must supersede its older crop token.
					for (const [previous, file] of this._rawFiles) {
						if (file.resource.fsPath === source.resource.fsPath) { this._rawFiles.delete(previous); }
					}
					this._rawFiles.set(token, { resource: source.resource, layout });
					if (this._rawFiles.size > 2) { this._rawFiles.delete(this._rawFiles.keys().next().value!); }
					const posted = await this.postViewerMessage({ type: 'sourceChunk', token, offset,
						rawPreview: { head, pixels: new Uint8Array(data.buffer), min, max } });
					if (posted) { return; }
					this._rawFiles.delete(token);
				}
			} catch { /* Optional host preview. Continue with the normal source. */ }
			finally { if (current()) { this._rawPreview = null; } }
		}
		if (current()) { void pushSource(this._webviewEditor.webview, source.resource, token, source.size, offset, current, source.version); }
	}

	/**
	 * Pushes part of a source the page may request (`sourceRangeRequest`): a
	 * PSD layer section or a contiguous TIFF raster. It runs beside
	 * the whole-file pushes; each range request or `sourceRangeCancel`
	 * replaces the range push before it. A request the host cannot serve is
	 * answered with an error, so a stale token cannot strand the viewer.
	 */
	private onSourceRangeRequest(message: { type?: unknown; token?: unknown; id?: unknown; offset?: unknown; length?: unknown }): void {
		const token = typeof message.token === 'string' ? message.token : '';
		const id = message.id;
		if (typeof id !== 'number' || !Number.isSafeInteger(id)) { return; }
		if (message.type !== 'sourceRangeRequest') {
			// Only the push it names; an older request's cancel must not stop a newer one.
			if (token === this._rangePush.token && id === this._rangePush.id) { this._rangePushGeneration++; }
			return;
		}
		const { offset, length } = message;
		const source = this._pushableSources.get(token);
		const webview = this._webviewEditor.webview;
		if (!source || typeof offset !== 'number' || typeof length !== 'number'
			|| !Number.isSafeInteger(offset) || !Number.isSafeInteger(length)
			|| offset < 0 || length < 1 || offset + length > source.size) {
			void this.postViewerMessage({ type: 'sourceRangeChunk', token, id, offset: typeof offset === 'number' ? offset : 0,
				error: 'no such source range', expired: !source }).then(undefined, () => { /* The page has gone away. */ });
			return;
		}
		// A late request from a replaced page cannot cancel a valid one.
		const generation = ++this._rangePushGeneration;
		this._rangePush = { token, id };
		const current = () => generation === this._rangePushGeneration && this.previewState !== PreviewState.Disposed;
		void pushSourceRange(webview, source.resource, source.size, token, id, offset, length, current, source.version);
	}

	private cancelRemoteRanges(): void {
		for (const controller of this._remoteRanges.values()) { controller.abort(); }
		this._remoteRanges.clear();
	}

	/** Reads a range of an image that is open here; the page cannot send the host anywhere else. */
	private async onRemoteRangeRequest(message: { id?: unknown; url?: unknown; offset?: unknown; length?: unknown }): Promise<void> {
		const id = String(message.id);
		const resource = [this.resource, ...this._imageCollection].find(uri =>
			/^https?$/.test(uri.scheme) && uri.toString() === message.url);
		const controller = new AbortController();
		this._remoteRanges.set(id, controller);
		const answer = resource
			? await fetchRemoteRange(resource.toString(), Number(message.offset), Number(message.length), controller.signal)
			: { error: 'this image is not open' };
		// A replacement page starts numbering requests from one again.
		if (this._remoteRanges.get(id) !== controller) { return; }
		this._remoteRanges.delete(id);
		if (!controller.signal.aborted && this.previewState !== PreviewState.Disposed) {
			void this.postViewerMessage({ type: 'remoteRangeResult', id, ...answer });
		}
	}

	private registerPushableSource(token: string, resource: vscode.Uri, size: number, start: SourceStart = 'immediate', version?: number | string): void {
		this._pushableSources.set(token, { resource, size, start, version });
		// The page's first image, the latest switch and prefetch are all it can still ask for.
		for (const oldest of this._pushableSources.keys()) {
			if (this._pushableSources.size <= 4) { break; }
			this._pushableSources.delete(oldest);
		}
	}

	/**
	 * Whether the viewer reads this file whole (rather than through an image
	 * element or in ranges): the formats the page bootstrap warms a decoder and
	 * the source read for, plus PGM, PBM and TGA, whose cheaper decoders run on
	 * the page itself, and the codestream and microscopy formats the decode
	 * worker reads on demand (JPEG XL/XR/2000, ND2, LIF, SDT).
	 */
	private sourceIsReadWhole(resource: vscode.Uri): boolean {
		const formatHint = this._manager.getResourceFormatHint(resource);
		const kind = resolveFormat(resource.path, formatHint)?.kind;
		if (kind === 'tiff') {
			// Remote TIFFs are read in ranges.
			return !/^(?:https?)$/.test(resource.scheme);
		}
		// Raw volumes (NIfTI, NRRD, ...), CZI, ND2 and LIF are absent: the page reads only the parts of them a
		// plane needs (czi-source.ts, ranged-source.ts), never the whole file.
		return !!kind && READ_WHOLE_KINDS.has(kind) && !isRawVolume(resource.path, formatHint);
	}

	private async localSourceStart(resource: vscode.Uri, size: number, prefix?: Uint8Array): Promise<SourceStart> {
		if (size >= TIFF_RANGE_MIN_BYTES && resolveFormat(resource.path, this._manager.getResourceFormatHint(resource))?.kind === 'tiff'
			&& !opensUnwrapped(resource.path)) {
			return await withLocalFile(resource, read => localTiffRead(read, size), prefix)
				?? (size > RAW_PREVIEW_MIN_BYTES ? 'raw-preview' : 'immediate');
		}
		return await this.opensInRanges(resource, size, prefix) ? 'ranges-only' : 'immediate';
	}

	/** Whether the page reads this file in ranges, one plane at a time, so the host must not push it whole. */
	private async opensInRanges(resource: vscode.Uri, size: number, prefix?: Uint8Array): Promise<boolean> {
		if (size >= DATASET_RANGE_MIN_BYTES && /\.(?:fits|fit|fts|fz|nc|nc4|cdf|h5|hdf5)$/i.test(resource.path)) {
			return readsInRanges(await readLocalPrefix(resource, DATASET_PROBE_BYTES), size);
		}
		// DICOM files often have no extension, or another one.
		if (size >= DICOM_RANGE_MIN_BYTES && resolveFormat(resource.path, this._manager.getResourceFormatHint(resource))?.kind === 'dicom') {
			return readsInRanges(await readLocalPrefix(resource, DICOM_PROBE_BYTES), size);
		}
		if (/\.npz$/i.test(resource.path)) {
			return size >= NPZ_RANGE_MIN_BYTES
				&& npzOpensInRanges(prefix ?? await readLocalPrefix(resource, 10), await readLocalEnd(resource, NPZ_END_BYTES), size);
		}
		if (!/\.npy$/i.test(resource.path)) { return false; }
		return isNpyStack(prefix ?? await readLocalPrefix(resource, 4096), size);
	}

	/** Offers local collection images for a whole push or, for TIFF stacks, page reads. */
	private async sourceOffer(resource: vscode.Uri) {
		const generation = this._switchGeneration;
		const probe = await this._manager.identifyResource(resource);
		const binarySize = probe.stat?.size;
		const revision = sourceRevision(probe.stat);
		const stat = await this.pushableStat(resource, Infinity, probe);
		if (generation !== this._switchGeneration || !stat
			|| (stat.rangedNpy && resolveFormat(resource.path, this._manager.getResourceFormatHint(resource))?.kind !== 'tiff')) {
			return { source: undefined, rangedNpy: stat?.rangedNpy, revision, binarySize };
		}
		const token = getNonce();
		this.registerPushableSource(token, resource, stat.size, stat.start, stat.revision ?? stat.mtime);
		let previewToken: string | undefined;
		if (stat.start === 'raw-preview' && stat.revision) {
			for (const [previous, file] of this._rawFiles) {
				if (file.resource.toString() !== resource.toString() || !matchesRevision(file.layout, stat.revision)) { continue; }
				this._rawFiles.delete(previous);
				this._rawFiles.set(previous, file);
				previewToken = previous;
				break;
			}
		}
		return { source: { token, size: stat.size, mtime: stat.mtime, previewToken }, rangedNpy: stat.rangedNpy, revision, binarySize };
	}

	/** Size and mtime of a local, whole-read file worth pushing (1 MB to `maxBytes`). */
	private async pushableStat(resource: vscode.Uri, maxBytes = Infinity, probe?: ResourceProbe) {
		const { stat, prefix } = probe ?? await this._manager.identifyResource(resource);
		if (!stat || !canPushSource(resource) || !this.sourceIsReadWhole(resource)) { return undefined; }
		try {
			const { size, mtime } = stat;
			if (size < PUSHED_SOURCE_MIN_BYTES || size > maxBytes) { return undefined; }
			const start = await this.localSourceStart(resource, size, prefix);
			return { size, mtime, revision: stat.localRevision, start, rangedNpy: start === 'ranges-only' };
		} catch {
			return undefined;
		}
	}

	private modulePreloadMap(): Promise<Record<string, string[]>> {
		modulePreloadMapLoad ??= Promise.resolve(vscode.workspace.fs.readFile(this.extensionResource('media', 'chunks', 'preload.json')))
			.then(bytes => JSON.parse(new TextDecoder().decode(bytes)), () => ({}));
		return modulePreloadMapLoad;
	}

	private extensionResource(...parts: string[]) {
		return vscode.Uri.joinPath(this.extensionRoot, ...parts);
	}
}
