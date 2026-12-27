import * as vscode from 'vscode';

import type { ColorSwitches } from '../../shared/viewer-settings';
import { defaultDisplaySettings, copyDisplaySettings, setDisplayMode, type DisplaySettings as ImageSettings, type ImageFormatType } from '../../shared/display-settings';
export type { DisplaySettings as ImageSettings, ImageFormatType, NormalizationSettings, GammaSettings, BrightnessSettings } from '../../shared/display-settings';

export interface ImageStats {
	min: number;
	max: number;
}

export interface UIState {
	zoom: any;
	imageSize: string | undefined;
	formatInfo: any;
	pixelPosition: any;
}

export interface StatusBarState {
	activePreview: any;
	visibleEntries: Set<string>;
}

export interface HistogramState {
	isVisible: boolean;
	position?: { top: number; left: number };
	scaleMode: 'linear' | 'sqrt';
}

// Events emitted by the state manager
export interface AppStateEvents {
	'settings:changed': ImageSettings;
	'ui:changed': UIState;
	'stats:changed': ImageStats;
	'preview:activated': any;
	'preview:deactivated': any;
}

/**
 * Centralized state manager for the TIFF Visualizer extension.
 * Handles all application state including image settings, UI state, and coordination.
 */
export class AppStateManager {
	private readonly _onDidChangeSettings = new vscode.EventEmitter<ImageSettings>();
	private readonly _onDidChangeUI = new vscode.EventEmitter<UIState>();
	private readonly _onDidChangeStats = new vscode.EventEmitter<ImageStats>();
	private readonly _onDidActivatePreview = new vscode.EventEmitter<any>();
	private readonly _onDidDeactivatePreview = new vscode.EventEmitter<any>();
	private readonly _onDidChangeHistogramState = new vscode.EventEmitter<HistogramState>();

	// Public event emitters
	public readonly onDidChangeSettings = this._onDidChangeSettings.event;
	public readonly onDidChangeUI = this._onDidChangeUI.event;
	public readonly onDidChangeStats = this._onDidChangeStats.event;
	public readonly onDidActivatePreview = this._onDidActivatePreview.event;
	public readonly onDidDeactivatePreview = this._onDidDeactivatePreview.event;
	public readonly onDidChangeHistogramState = this._onDidChangeHistogramState.event;

	// State storage
	private _imageSettings: ImageSettings = defaultDisplaySettings();

	private _uiState: UIState = {
		zoom: 'fit',
		imageSize: undefined,
		formatInfo: undefined,
		pixelPosition: undefined
	};

	private _imageStats: ImageStats | undefined;
	private _statusBarState: StatusBarState = {
		activePreview: undefined,
		visibleEntries: new Set()
	};

	// Global histogram state (persists across all images)
	private _histogramState: HistogramState = {
		isVisible: false,
		position: undefined,
		scaleMode: 'sqrt'
	};

	// Per-format settings cache
	private _formatSettingsCache: Map<ImageFormatType, ImageSettings> = new Map();
	private _currentFormat: ImageFormatType | undefined;

	// Getters for readonly access
	public get imageSettings(): Readonly<ImageSettings> {
		return this._imageSettings;
	}

	public get uiState(): Readonly<UIState> {
		return this._uiState;
	}

	public get imageStats(): Readonly<ImageStats> | undefined {
		return this._imageStats;
	}

	public get activePreview(): any {
		return this._statusBarState.activePreview;
	}

	public get currentFormat(): ImageFormatType | undefined {
		return this._currentFormat;
	}

	public get histogramState(): Readonly<HistogramState> {
		return this._histogramState;
	}

	/**
	 * Whether the Metadata panel is open. Session-scoped like the histogram:
	 * a file opened in a new tab, or a tab whose webview reloads, shows the
	 * panel when it was last left open.
	 */
	private _metadataVisible = false;

	public get metadataVisible(): boolean {
		return this._metadataVisible;
	}

	public setMetadataVisible(isVisible: boolean): void {
		this._metadataVisible = isVisible;
	}

	/**
	 * The color switches of the context menu (light-view.ts). Session-scoped: a
	 * file opened in another tab starts with them as they were last set.
	 */
	private _colorSwitches: Readonly<ColorSwitches> = { interpretHdr: false, convertPrimaries: false };

	public get colorSwitches(): Readonly<ColorSwitches> {
		return this._colorSwitches;
	}

	public setColorSwitches({ interpretHdr, convertPrimaries }: Partial<ColorSwitches>): void {
		this._colorSwitches = {
			interpretHdr: interpretHdr ?? this._colorSwitches.interpretHdr,
			convertPrimaries: convertPrimaries ?? this._colorSwitches.convertPrimaries,
		};
	}

	// Histogram State Management
	public setHistogramVisible(isVisible: boolean): void {
		if (this._histogramState.isVisible !== isVisible) {
			this._histogramState.isVisible = isVisible;
			this._onDidChangeHistogramState.fire(this._histogramState);
		}
	}

	public setHistogramPosition(position: { top: number; left: number } | undefined): void {
		this._histogramState.position = position;
		this._onDidChangeHistogramState.fire(this._histogramState);
	}

	public setHistogramScaleMode(mode: 'linear' | 'sqrt'): void {
		if (this._histogramState.scaleMode !== mode) {
			this._histogramState.scaleMode = mode;
			this._onDidChangeHistogramState.fire(this._histogramState);
		}
	}

	// Image Settings Management
	public updateNormalization(min: number, max: number): void {
		if (this._imageSettings.normalization.min !== min || this._imageSettings.normalization.max !== max) {
			this._imageSettings.normalization.min = min;
			this._imageSettings.normalization.max = max;
			this._emitSettingsChanged();
		}
	}

	/** Switch to a manual range and set it, as one change. */
	public setManualRange(min: number, max: number): void {
		const { normalization } = this._imageSettings;
		if (!normalization.autoNormalize && !normalization.gammaMode && normalization.min === min && normalization.max === max) { return; }
		setDisplayMode(this._imageSettings, 'manual');
		normalization.min = min;
		normalization.max = max;
		this._emitSettingsChanged();
	}

	public setAutoNormalize(enabled: boolean): void {
		if (this._imageSettings.normalization.autoNormalize !== enabled) {
			setDisplayMode(this._imageSettings, enabled ? 'auto' : 'manual');
			this._emitSettingsChanged();
		}
	}

	public setGammaMode(enabled: boolean): void {
		if (this._imageSettings.normalization.gammaMode !== enabled) {
			setDisplayMode(this._imageSettings, enabled ? 'gamma' : 'manual');
			this._emitSettingsChanged();
		}
	}

	public updateGamma(gammaIn: number, gammaOut: number): void {
		if (this._imageSettings.gamma.in !== gammaIn || this._imageSettings.gamma.out !== gammaOut) {
			this._imageSettings.gamma.in = gammaIn;
			this._imageSettings.gamma.out = gammaOut;
			this._emitSettingsChanged();
		}
	}

	public updateBrightness(offset: number): void {
		if (this._imageSettings.brightness.offset !== offset) {
			this._imageSettings.brightness.offset = offset;
			this._emitSettingsChanged();
		}
	}

	public setRgbAs24BitGrayscale(enabled: boolean, scaleFactor?: number): void {
		if (this._imageSettings.rgbAs24BitGrayscale !== enabled) {
			this._imageSettings.rgbAs24BitGrayscale = enabled;

			// Update scale factor if provided
			if (scaleFactor !== undefined) {
				this._imageSettings.scale24BitFactor = scaleFactor;
			}

			// When enabling 24-bit mode, use auto-normalize by default
			if (enabled) {
				// Enable auto-normalize mode for 24-bit (user requirement)
				this._imageSettings.normalization.autoNormalize = true;
				this._imageSettings.normalization.gammaMode = false;
			} else if (!enabled) {
				// When disabling 24-bit mode, switch back to gamma mode
				this._imageSettings.normalization.autoNormalize = false;
				this._imageSettings.normalization.gammaMode = true;
				this._imageSettings.normalization.min = 0;
				this._imageSettings.normalization.max = 255;
			}

			this._emitSettingsChanged();
		}
	}

	public setScale24BitFactor(factor: number): void {
		if (this._imageSettings.scale24BitFactor !== factor) {
			this._imageSettings.scale24BitFactor = factor;
			this._emitSettingsChanged();
		}
	}

	public setNormalizedFloatMode(enabled: boolean): void {
		if (this._imageSettings.normalizedFloatMode !== enabled) {
			this._imageSettings.normalizedFloatMode = enabled;
			this._emitSettingsChanged();
		}
	}

	// Per-format Settings Management
	public setImageFormat(format: ImageFormatType): void {
		// Re-activating a preview of the same format does not change settings.
		// Avoid emitting a duplicate update that would make the webview re-render
		// an already-visible image.
		if (this._currentFormat === format) {
			return;
		}

		// Save current settings for the previous format
		if (this._currentFormat) {
			this._formatSettingsCache.set(this._currentFormat, copyDisplaySettings(this._imageSettings));
		}

		this._currentFormat = format;

		// Load settings for the new format
		const cachedSettings = this._formatSettingsCache.get(format);
		if (cachedSettings) {
			this._imageSettings = copyDisplaySettings(cachedSettings);
			this._emitSettingsChanged();
		} else {
			// Use default settings for this format
			const defaults = defaultDisplaySettings(format);
			this._imageSettings = defaults;
			this._emitSettingsChanged();
		}
	}

	/**
	 * Return the settings that would be selected for a format without changing
	 * the active preview. HTML generation uses this to decide whether a native
	 * browser image is visually identical to the configured render before the
	 * webview has reported its decoded format.
	 */
	public getSettingsForFormat(format: ImageFormatType): ImageSettings {
		if (this._currentFormat === format) {
			return copyDisplaySettings(this._imageSettings);
		}
		const cached = this._formatSettingsCache.get(format);
		return copyDisplaySettings(cached || defaultDisplaySettings(format));
	}


	// UI State Management
	public setImageZoom(zoom: any): void {
		if (this._uiState.zoom !== zoom) {
			this._uiState.zoom = zoom;
			this._emitUIChanged();
		}
	}

	public setImageSize(size: string | undefined): void {
		if (this._uiState.imageSize !== size) {
			this._uiState.imageSize = size;
			this._emitUIChanged();
		}
	}

	public setFormatInfo(formatInfo: any): void {
		if (this._uiState.formatInfo !== formatInfo) {
			this._uiState.formatInfo = formatInfo;
			this._emitUIChanged();
		}
	}

	public setPixelPosition(position: any): void {
		if (this._uiState.pixelPosition !== position) {
			this._uiState.pixelPosition = position;
			this._emitUIChanged();
		}
	}

	// Image Stats Management
	public updateImageStats(min: number, max: number): void {
		if (!this._imageStats || this._imageStats.min !== min || this._imageStats.max !== max) {
			this._imageStats = { min, max };
			this._onDidChangeStats.fire(this._imageStats);
		}
	}

	// Preview Management
	public setActivePreview(preview: any): void {
		const wasActive = this._statusBarState.activePreview;
		this._statusBarState.activePreview = preview;

		if (wasActive !== preview) {
			if (wasActive) {
				this._onDidDeactivatePreview.fire(wasActive);
			}
			if (preview) {
				this._onDidActivatePreview.fire(preview);
			}
		}
	}

	// Status Bar Coordination
	public registerStatusBarEntry(entryId: string): void {
		this._statusBarState.visibleEntries.add(entryId);
	}

	public unregisterStatusBarEntry(entryId: string): void {
		this._statusBarState.visibleEntries.delete(entryId);
	}

	public isStatusBarEntryRegistered(entryId: string): boolean {
		return this._statusBarState.visibleEntries.has(entryId);
	}

	public hideAllStatusBarEntries(): void {
		// This will be implemented with the status bar refactoring
		// For now, emit deactivation event
		if (this._statusBarState.activePreview) {
			this._onDidDeactivatePreview.fire(this._statusBarState.activePreview);
		}
	}

	// Private event emitters
	private _emitSettingsChanged(): void {
		this._onDidChangeSettings.fire(this._imageSettings);
	}

	private _emitUIChanged(): void {
		this._onDidChangeUI.fire(this._uiState);
	}

	// Cache Management
	public clearAllCaches(): void {
		this._formatSettingsCache.clear();
	}

	public resetToDefaults(format?: ImageFormatType): void {
		if (format) {
			// Reset specific format
			this._formatSettingsCache.delete(format);
			if (this._currentFormat === format) {
				this._imageSettings = defaultDisplaySettings(format);
				this._emitSettingsChanged();
			}
		} else {
			// Reset all
			this._formatSettingsCache.clear();
			if (this._currentFormat) {
				this._imageSettings = defaultDisplaySettings(this._currentFormat);
				this._emitSettingsChanged();
			}
		}
	}

	// Disposal
	public dispose(): void {
		this._onDidChangeSettings.dispose();
		this._onDidChangeUI.dispose();
		this._onDidChangeStats.dispose();
		this._onDidActivatePreview.dispose();
		this._onDidDeactivatePreview.dispose();
		this._onDidChangeHistogramState.dispose();
	}
}
