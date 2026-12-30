import { defaultDisplayMode } from '../../shared/display-settings';
import * as vscode from 'vscode';
import { Utils } from 'vscode-uri';
import { BinarySizeStatusBarEntry } from '../binarySizeStatusBarEntry';
import { SizeStatusBarEntry } from './sizeStatusBarEntry';
import { ZoomStatusBarEntry } from './zoomStatusBarEntry';
import { formatRange } from '../../shared/number-format';
import { NormalizationStatusBarEntry } from './normalizationStatusBarEntry';
import { GammaStatusBarEntry } from './gammaStatusBarEntry';
import { BrightnessStatusBarEntry } from './brightnessStatusBarEntry';
import { LayersStatusBarEntry } from './layersStatusBarEntry';
import { HistogramStatusBarEntry } from './histogramStatusBarEntry';
import { ColorPickerModeStatusBarEntry } from './colorPickerModeStatusBarEntry';
import { ImageSettingsManager } from './imageSettings';
import { AppStateManager } from './appStateManager';
import { WebviewStartup } from './webviewStartup';
import { canWriteBeside } from './urlDownloads';
import { ImagePreview } from './imagePreview';
import type { IImagePreview, IImagePreviewManager, IViewerCommandTarget, IViewerRegistry, ResourceProbe } from './types';
import { getOutputChannel } from '../extension';
import { fileRevision, localSourceStat, readLocalPrefix } from './source-push';
import { dptLayout } from '../../media/modules/sintel-depth';
import { contentFormatMismatch } from '../util/contentFormat';
import { IMAGE_HEADER_PROBE_BYTES } from '../util/imageFormatSniffer';
import { readRememberedLayouts, type RememberedLayout } from '../../shared/raw-layout';

const RAW_LAYOUTS_STORAGE_KEY = 'rawLayouts';

// Stored position state for cross-webview paste position feature
export interface CopiedPositionState {
	relativeX: number;  // Viewport center as a fraction of image width; may be outside 0-1.
	relativeY: number;  // Viewport center as a fraction of image height; may be outside 0-1.
	scale: number | 'fit';
	sourceWidth: number;
	sourceHeight: number;
}

export class ImagePreviewManager implements vscode.CustomReadonlyEditorProvider, IImagePreviewManager, IViewerRegistry {

	private readonly webviewStartup = new WebviewStartup(vscode);

	public static readonly viewType = 'tiffVisualizer.previewEditor';
	// Standalone webview panel type for the dedicated Layers window.
	public static readonly layerViewType = 'tiffVisualizer.layerView';

	// Export the viewType to ensure it's preserved in the build
	public static getViewType() {
		return this.viewType;
	}

	private readonly _previews = new Set<IImagePreview>();
	/** Content-derived hints for resources whose URL/path is misleading. */
	private readonly _resourceFormatHints = new Map<string, string>();
	/** Those of `_resourceFormatHints` that came from the file's own bytes. */
	private readonly _contentFormatHints = new Set<string>();
	private _activePreview: IImagePreview | undefined;
	/** The viewer commands act on: the active image preview, or another viewer (Xenium) registered through `registerViewer`. */
	private _activeViewer: IViewerCommandTarget | undefined;
	private readonly _settingsManager = new ImageSettingsManager();
	private readonly _appStateManager = new AppStateManager();
	private _hasActivePreviewClearTimer: ReturnType<typeof setTimeout> | undefined;
	
	// Stored position for cross-webview paste position feature
	private _copiedPositionState: CopiedPositionState | undefined;

	constructor(
		private readonly extensionRoot: vscode.Uri,
		private readonly sizeStatusBarEntry: SizeStatusBarEntry,
		private readonly binarySizeStatusBarEntry: BinarySizeStatusBarEntry,
		private readonly zoomStatusBarEntry: ZoomStatusBarEntry,
		private readonly normalizationStatusBarEntry: NormalizationStatusBarEntry,
		private readonly gammaStatusBarEntry: GammaStatusBarEntry,
		private readonly brightnessStatusBarEntry: BrightnessStatusBarEntry,
		private readonly layersStatusBarEntry: LayersStatusBarEntry,
		private readonly histogramStatusBarEntry: HistogramStatusBarEntry,
		private readonly colorPickerModeStatusBarEntry: ColorPickerModeStatusBarEntry,
		private readonly extensionVersion: string,
		private readonly storage: vscode.Memento,
		private readonly globalStorageUri: vscode.Uri,
	) {
		// Listen for active editor changes to hide status bar items when switching away
		// This handles text editors
		vscode.window.onDidChangeActiveTextEditor(() => {
			this.hideStatusBarIfNotActive();
		});

		// Listen for active tab changes to handle all editor types (including image viewers)
		vscode.window.tabGroups.onDidChangeTabs(() => {
			this.hideStatusBarIfNotActive();
		});

		// Also listen for tab group changes
		vscode.window.tabGroups.onDidChangeTabGroups(() => {
			this.hideStatusBarIfNotActive();
		});
	}

	/**
	 * Hide status bar entries if no active TIFF preview is showing
	 */
	private hideStatusBarIfNotActive(): void {
		// If no active preview or the active editor is not our custom editor, hide all items
		if (!this._activePreview || !this._activePreview.isPreviewActive()) {
			this.sizeStatusBarEntry.forceHide();
			this.binarySizeStatusBarEntry.forceHide();
			this.zoomStatusBarEntry.forceHide();
			this.normalizationStatusBarEntry.forceHide();
			this.gammaStatusBarEntry.forceHide();
			this.brightnessStatusBarEntry.forceHide();
			this.layersStatusBarEntry.hide();
			this.histogramStatusBarEntry.hide();
			this.colorPickerModeStatusBarEntry.hide();
		}
	}

	/** Suggest a copy beside the displayed image, never inside our download cache. */
	public getExportUri(image: vscode.Uri, fileName: string): vscode.Uri | undefined {
		const name = fileName.split(/[\\/]/).pop();
		if (!name || name === '.' || name === '..') { return undefined; }
		const storage = this.globalStorageUri;
		const cached = image.scheme === storage.scheme && image.authority === storage.authority
			&& image.path.startsWith(storage.path + '/');
		const folder = !cached && canWriteBeside(image)
			? Utils.dirname(image.with({ query: '', fragment: '' }))
			: vscode.workspace.workspaceFolders?.find(f => canWriteBeside(f.uri))?.uri;
		if (!folder) { return undefined; }
		if (name.toLowerCase() !== Utils.basename(image).toLowerCase()) {
			return vscode.Uri.joinPath(folder, name);
		}
		const dot = name.lastIndexOf('.');
		const copy = dot > 0 ? `${name.slice(0, dot)}-export${name.slice(dot)}` : `${name}-export`;
		return vscode.Uri.joinPath(folder, copy);
	}

	public get settingsManager(): ImageSettingsManager {
		return this._settingsManager;
	}

	/** How files without a header were described before, the newest first. */
	public get rawLayouts(): RememberedLayout[] {
		return readRememberedLayouts(this.storage.get(RAW_LAYOUTS_STORAGE_KEY));
	}

	public rememberRawLayouts(layouts: unknown): void {
		void this.storage.update(RAW_LAYOUTS_STORAGE_KEY, readRememberedLayouts(layouts));
	}

	public setResourceFormatHint(uri: vscode.Uri, formatHint: string): void {
		this._contentFormatHints.delete(uri.toString());
		this._resourceFormatHints.set(uri.toString(), formatHint);
	}

	/** A retained tab only needs the revision to check whether its file changed. */
	public async statResource(uri: vscode.Uri): Promise<NonNullable<ResourceProbe['stat']>> {
		const local = await localSourceStat(uri);
		return local ? {
			type: vscode.FileType.File, size: local.size, mtime: local.mtimeMs, ctime: local.ctimeMs,
			localRevision: fileRevision(local),
		} : await vscode.workspace.fs.stat(uri);
	}

	/**
	 * Look at the first bytes of a local file and, when they are another format
	 * than its name says, set its format hint. A hint a command gave stays.
	 */
	public async identifyResource(uri: vscode.Uri): Promise<ResourceProbe> {
		const key = uri.toString();
		const hasCommandHint = () => this._resourceFormatHints.has(key) && !this._contentFormatHints.has(key);
		const probe: ResourceProbe = {};
		let mismatch: ReturnType<typeof contentFormatMismatch> = null;
		try {
			const stat = await this.statResource(uri);
			// The only folders that open are Zarr ones, also in a restored window.
			if (stat.type & vscode.FileType.Directory) {
				if (!hasCommandHint()) { this._resourceFormatHints.set(key, 'zarr'); }
				return probe;
			}
			probe.stat = stat;
			if (hasCommandHint()) { return probe; }
			probe.prefix = await readLocalPrefix(uri, IMAGE_HEADER_PROBE_BYTES);
			mismatch = probe.prefix ? contentFormatMismatch(uri.path, probe.prefix) : null;
		} catch { /* the ordinary open reports an unreadable file */ }
		if (hasCommandHint()) { return probe; }
		if (mismatch) {
			if (this._resourceFormatHints.get(key) !== mismatch.hint) {
				getOutputChannel().appendLine(`[Format] ${Utils.basename(uri)} contains ${mismatch.label} data; opening it as such`);
			}
			this._contentFormatHints.add(key);
			this._resourceFormatHints.set(key, mismatch.hint);
		} else if (this._contentFormatHints.delete(key)) {
			this._resourceFormatHints.delete(key);
		}
		return probe;
	}

	public getResourceFormatHint(uri: vscode.Uri): string | undefined {
		return this._resourceFormatHints.get(uri.toString());
	}

	public get appStateManager(): AppStateManager {
		return this._appStateManager;
	}

	public getNormalizationConfig() {
		return this._appStateManager.imageSettings.normalization;
	}

	public getGammaConfig() {
		return this._appStateManager.imageSettings.gamma;
	}

	public getBrightnessConfig() {
		return this._appStateManager.imageSettings.brightness;
	}

	/**
	 * Ensures the active preview's format is set as current before modifying settings.
	 * This prevents commands from accidentally modifying the wrong format's settings.
	 */
	private ensureActivePreviewFormat(): void {
		if (this._activePreview && 'getCurrentFormat' in this._activePreview) {
			const format = (this._activePreview as any).getCurrentFormat();
			if (format && format !== this._appStateManager.currentFormat) {
				this._appStateManager.setImageFormat(format);
			}
		}
	}

	public setTempNormalization(min: number, max: number) {
		this.ensureActivePreviewFormat();
		const format = this._appStateManager.currentFormat;
		getOutputChannel().appendLine(`[${format}] Normalization: ${formatRange(min, max)}`);
		this._appStateManager.updateNormalization(min, max);
	}

	/** Set a manual range in one step; only the last one of a drag is logged. */
	public setDisplayRange(min: number, max: number, final: boolean) {
		this.ensureActivePreviewFormat();
		if (final) { getOutputChannel().appendLine(`[${this._appStateManager.currentFormat}] Normalization: ${formatRange(min, max)}`); }
		this._appStateManager.setManualRange(min, max);
	}

	/** Leave a manual range for `mode`, or for the mode the format opens in. */
	public resetDisplayRange(mode?: 'auto' | 'gamma') {
		this.ensureActivePreviewFormat();
		const format = this._appStateManager.currentFormat;
		const target = mode ?? defaultDisplayMode(format);
		getOutputChannel().appendLine(`[${format}] Display range reset: ${target}`);
		if (target === 'auto') { this._appStateManager.setAutoNormalize(true); } else { this._appStateManager.setGammaMode(true); }
	}

	public setAutoNormalize(enabled: boolean) {
		this.ensureActivePreviewFormat();
		const format = this._appStateManager.currentFormat;
		getOutputChannel().appendLine(`[${format}] Auto-normalize: ${enabled ? 'ON' : 'OFF'}`);
		this._appStateManager.setAutoNormalize(enabled);
	}

	public setGammaMode(enabled: boolean) {
		this.ensureActivePreviewFormat();
		const format = this._appStateManager.currentFormat;
		getOutputChannel().appendLine(`[${format}] Gamma mode: ${enabled ? 'ON' : 'OFF'}`);
		this._appStateManager.setGammaMode(enabled);
	}

	public setTempGamma(gammaIn: number, gammaOut: number) {
		this.ensureActivePreviewFormat();
		const format = this._appStateManager.currentFormat;
		getOutputChannel().appendLine(`[${format}] Gamma: in=${gammaIn.toFixed(2)}, out=${gammaOut.toFixed(2)}`);
		this._appStateManager.updateGamma(gammaIn, gammaOut);
	}

	public setTempBrightness(offset: number) {
		this.ensureActivePreviewFormat();
		const format = this._appStateManager.currentFormat;
		getOutputChannel().appendLine(`[${format}] Brightness: ${offset >= 0 ? '+' : ''}${offset}`);
		this._appStateManager.updateBrightness(offset);
	}

	public setComparisonBase(uri: vscode.Uri | undefined) {
		this._settingsManager.setComparisonBase(uri);
	}

	public getComparisonBase(): vscode.Uri | undefined {
		return this._settingsManager.comparisonBaseUri;
	}

	/**
	 * Store copied position state for cross-webview paste position feature
	 */
	public setCopiedPosition(state: CopiedPositionState): void {
		this._copiedPositionState = state;
		getOutputChannel().appendLine(`Position copied: (${(state.relativeX * 100).toFixed(1)}%, ${(state.relativeY * 100).toFixed(1)}%) at ${state.scale === 'fit' ? 'fit' : (state.scale * 100).toFixed(0) + '%'} zoom from ${state.sourceWidth}×${state.sourceHeight} image`);
	}

	/**
	 * Get the stored position state for pasting
	 */
	public getCopiedPosition(): CopiedPositionState | undefined {
		return this._copiedPositionState;
	}

	/**
	 * Check if a position has been copied
	 */
	public hasPositionCopied(): boolean {
		return this._copiedPositionState !== undefined;
	}

	public updateAllPreviews() {
		// Only update previews that match the current format
		const currentFormat = this._appStateManager.currentFormat;

		for (const preview of this._previews) {
			// Check if this preview matches the current format
			if ('getCurrentFormat' in preview) {
				const previewFormat = (preview as any).getCurrentFormat();
				if (previewFormat === currentFormat) {
					preview.updatePreview();
				}
			} else {
				// Fallback: update preview if format can't be determined
				preview.updatePreview();
			}
		}
	}

	public async openCustomDocument(uri: vscode.Uri) {
		return { uri, dispose: () => { } };
	}

	public async resolveCustomEditor(
		document: vscode.CustomDocument,
		webviewEditor: vscode.WebviewPanel,
		token: vscode.CancellationToken,
	): Promise<void> {
		const openTimestamp = Date.now();
		let probe: ResourceProbe | undefined;
		const { uri } = document;
		if (/\.dpt$/i.test(uri.path)) {
			// VS Code picks editors by filename. The same suffix is used for
			// Sintel depth, spectroscopy tables and presentation templates.
			probe = await this.identifyResource(uri);
			if (token.isCancellationRequested) { return; }
			if (probe.prefix && probe.stat && !this.getResourceFormatHint(uri)) {
				try { dptLayout(probe.prefix, probe.stat.size); }
				catch {
					await this.openInStandardEditor(uri, webviewEditor);
					return;
				}
			}
		}

		const startupDelay = this.webviewStartup.track(webviewEditor, document.uri);
		this.createPreview(ImagePreview, this.extensionRoot, document, webviewEditor, openTimestamp, 'editor', probe);
		return startupDelay;
	}

	private async openInStandardEditor(uri: vscode.Uri, panel: vscode.WebviewPanel): Promise<void> {
		const group = vscode.window.tabGroups.all.find(g => g.viewColumn === panel.viewColumn);
		const tab = group?.tabs.find(t => t.input instanceof vscode.TabInputCustom &&
			t.input.viewType === ImagePreviewManager.viewType && t.input.uri.toString() === uri.toString());
		await vscode.commands.executeCommand('vscode.openWith', uri, 'default', {
			viewColumn: panel.viewColumn, preserveFocus: !panel.active, preview: tab?.isPreview,
		});
		// A pinned tab stays open alongside the replacement unless disposed.
		panel.dispose();
	}

	public createPreview(
		PreviewClass: any,
		extensionRoot: vscode.Uri,
		document: vscode.CustomDocument,
		webviewEditor: vscode.WebviewPanel,
		openTimestamp?: number,
		surfaceMode: 'editor' | 'layers' = 'editor',
		initialProbe?: ResourceProbe,
	): any {
		const preview = new PreviewClass(extensionRoot, document.uri, webviewEditor, this.sizeStatusBarEntry, this.binarySizeStatusBarEntry, this.zoomStatusBarEntry, this.normalizationStatusBarEntry, this.gammaStatusBarEntry, this.brightnessStatusBarEntry, this.layersStatusBarEntry, this.histogramStatusBarEntry, this.colorPickerModeStatusBarEntry, this, openTimestamp, surfaceMode, this.extensionVersion, initialProbe);
		this._previews.add(preview);
		this.setActivePreview(preview);

		webviewEditor.onDidDispose(() => {
			this._previews.delete(preview);
			if (this._activePreview === preview) {
				this.setActivePreview(undefined);
			}
		});

		webviewEditor.onDidChangeViewState(() => {
			if (webviewEditor.active) {
				this.setActivePreview(preview);
				this.setMenuVisibility(true);
			} else {
				// Do NOT clear _activePreview on focus loss — QuickPicks, permission dialogs,
				// and other transient UI steal focus temporarily. Keep the last-known active
				// preview so commands still work when focus returns.
				// Menu visibility is cleared with a short delay so the Explorer context menu
				// has time to evaluate before the context key goes false.
				this.scheduleMenuVisibilityClear();
			}
		});

		return preview;
	}

	/**
	 * Open a dedicated, retained Layers view for an image. It is a
	 * standalone webview panel running the same preview app in 'layers' mode —
	 * so it gets the status bar, pixel inspector, histogram and zoom for free —
	 * but with a custom tab title and kept in memory across tab switches.
	 * @param resource The base image (defines the canvas and the tab title).
	 * @param additionalLayers Extra images to stack on top once the view loads.
	 */
	public openLayerView(resource: vscode.Uri, additionalLayers: vscode.Uri[] = []): void {
		// Include the extra layers' folders up front so adding them never has to
		// reassign webview.options (which would reload the window).
		const roots = [
			Utils.dirname(resource).with({ query: '', fragment: '' }),
			this.extensionRoot,
			...(vscode.workspace.workspaceFolders?.map(f => f.uri) ?? []),
			...additionalLayers.map(u => Utils.dirname(u).with({ query: '', fragment: '' })),
		];
		const panel = vscode.window.createWebviewPanel(
			ImagePreviewManager.layerViewType,
			`Layers — ${Utils.basename(resource)}`,
			vscode.ViewColumn.Active,
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: roots,
			},
		);
		const document: vscode.CustomDocument = { uri: resource, dispose: () => { } };
		const preview = this.createPreview(ImagePreview, this.extensionRoot, document, panel, Date.now(), 'layers');
		if (additionalLayers.length > 0 && preview && 'setInitialLayers' in preview) {
			(preview as any).setInitialLayers(additionalLayers);
		}
	}

	/**
	 * Re-attach a Layers window that VS Code restored after a restart (via the
	 * WebviewPanelSerializer). The panel already exists; we wire an ImagePreview
	 * to it and the webview restores its layer stack from persisted state.
	 */
	public reviveLayerView(panel: vscode.WebviewPanel, resource: vscode.Uri): void {
		panel.title = `Layers — ${Utils.basename(resource)}`;
		const document: vscode.CustomDocument = { uri: resource, dispose: () => { } };
		this.createPreview(ImagePreview, this.extensionRoot, document, panel, Date.now(), 'layers');
	}

	public get activePreview() {
		return this._activePreview;
	}

	public get activeViewer(): IViewerCommandTarget | undefined {
		return this._activeViewer;
	}

	/**
	 * Make a viewer that is not an image preview the target of shared commands
	 * while its tab is in front. Like image previews, it keeps that role when
	 * focus leaves for a QuickPick, and hands it back when its tab closes.
	 */
	public registerViewer(target: IViewerCommandTarget, panel: vscode.WebviewPanel): void {
		this._activeViewer = target;
		panel.onDidChangeViewState(() => {
			if (panel.active) { this._activeViewer = target; }
		});
		panel.onDidDispose(() => {
			if (this._activeViewer === target) { this._activeViewer = this._activePreview; }
		});
	}

	public getPreviewFor(resource: vscode.Uri, viewColumn?: vscode.ViewColumn): IImagePreview | undefined {
		for (const preview of this._previews) {
			if (preview.resource.toString() === resource.toString()) {
				if (!viewColumn || preview.viewColumn === viewColumn) {
					return preview;
				}
			}
		}
		return undefined;
	}

	private setActivePreview(value: IImagePreview | undefined): void {
		const previous = this._activePreview;
		this._activePreview = value;
		if (value || this._activeViewer === previous) { this._activeViewer = value; }

		// When switching to a new preview, load its format settings into AppStateManager
		if (value && 'getCurrentFormat' in value) {
			const format = (value as any).getCurrentFormat();
			if (format) {
				// Update the open timestamp to now when the preview becomes active
				if (value && 'setOpenTimestamp' in value) {
					(value as any).setOpenTimestamp(Date.now());
				}

				// Log when opening a new file (or switching back to it)
				const resource = (value as any).resource;
				if (resource) {
					const fileName = resource.path.split('/').pop() || resource.path;
					getOutputChannel().appendLine(`📂 Reopened: ${fileName}`);
				}

				// Switch AppStateManager to this preview's format
				// This will load the cached settings for this format
				this._appStateManager.setImageFormat(format);

				// Update the status bar to reflect the new format's settings
				if ('updateStatusBar' in value) {
					(value as any).updateStatusBar();
				}
			}
		}

		if (value) {
			this.setMenuVisibility(true);
		} else {
			this.setMenuVisibility(this._previews.size > 0);
		}
		this.refreshActiveMode();
	}

	/**
	 * Publish the active preview's exclusive mode (layers / collection / normal)
	 * as a context key so the Explorer menus can show the right "Add" action.
	 */
	public refreshActiveMode(): void {
		const mode = this._activePreview && 'getViewMode' in this._activePreview
			? (this._activePreview as any).getViewMode()
			: 'normal';
		vscode.commands.executeCommand('setContext', 'tiffVisualizer.activeMode', mode);
	}

	private setMenuVisibility(visible: boolean): void {
		if (this._hasActivePreviewClearTimer) {
			clearTimeout(this._hasActivePreviewClearTimer);
			this._hasActivePreviewClearTimer = undefined;
		}
		vscode.commands.executeCommand('setContext', 'tiffVisualizer.hasActivePreview', visible);
	}

	private scheduleMenuVisibilityClear(): void {
		if (this._hasActivePreviewClearTimer) {
			clearTimeout(this._hasActivePreviewClearTimer);
		}
		this._hasActivePreviewClearTimer = setTimeout(() => {
			this._hasActivePreviewClearTimer = undefined;
			const anyActive = Array.from(this._previews).some(p => p.isPreviewActive());
			vscode.commands.executeCommand('setContext', 'tiffVisualizer.hasActivePreview', anyActive);
		}, 300);
	}
}
