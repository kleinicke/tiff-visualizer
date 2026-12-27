import * as vscode from 'vscode';
import { nextNanColor, type NanColorName } from '../../media/modules/nan-color';
import type { ImageStats } from './appStateManager';

export class ImageSettingsManager {
	private readonly _onDidChangeSettings = new vscode.EventEmitter<void>();
	public readonly onDidChangeSettings = this._onDidChangeSettings.event;

	private _imageStats: ImageStats | undefined;
	private _comparisonBaseUri: vscode.Uri | undefined;
	private _nanColor: NanColorName = 'black';
	private _scanBarcodes = false;
	private _colorPickerShowModified: boolean = false;
	/**
	 * Whether the idle scale bar is drawn, for the whole session.
	 *
	 * It used to live only on the webview's overlay object, so it reset to "on"
	 * every time a webview was created — opening another image, or VS Code
	 * reloading the view after a tab move. Turning it off is a deliberate
	 * choice about how the user wants to read images, not a per-file one, so it
	 * belongs beside the other session preferences here.
	 */
	private _showScaleBar: boolean = true;
	/** Whether the intensity color bar is drawn, for the whole session. */
	private _showColorBar: boolean = false;
	/** Letters for the patient's sides on medical slices; also session-only. */
	private _showPatientSides: boolean = true;

	public get imageStats(): Readonly<ImageStats> | undefined {
		return this._imageStats;
	}

	public get comparisonBaseUri(): vscode.Uri | undefined {
		return this._comparisonBaseUri;
	}

	/**
	 * Cycle how pixels with no value are drawn: black, then fuchsia, then
	 * transparent. Three states rather than two because "absent" is a real
	 * third answer — a transparent hole lets a layer underneath show through
	 * and exports as a hole, which is what GDAL and QGIS do with nodata.
	 */
	public toggleNanColor(): void {
		this._nanColor = nextNanColor(this._nanColor);
		this._fireSettingsChanged();
	}

	public getNanColor(): NanColorName {
		return this._nanColor;
	}

	public toggleScanBarcodes(): boolean {
		this._scanBarcodes = !this._scanBarcodes;
		this._fireSettingsChanged();
		return this._scanBarcodes;
	}

	public getScanBarcodes(): boolean {
		return this._scanBarcodes;
	}

	public toggleColorPickerShowModified(): void {
		this._colorPickerShowModified = !this._colorPickerShowModified;
		this._fireSettingsChanged();
	}

	public getColorPickerShowModified(): boolean {
		return this._colorPickerShowModified;
	}

	public toggleScaleBar(): boolean {
		this._showScaleBar = !this._showScaleBar;
		this._fireSettingsChanged();
		return this._showScaleBar;
	}

	public getShowScaleBar(): boolean {
		return this._showScaleBar;
	}

	public toggleColorBar(): boolean {
		this._showColorBar = !this._showColorBar;
		this._fireSettingsChanged();
		return this._showColorBar;
	}

	public getShowColorBar(): boolean {
		return this._showColorBar;
	}

	public toggleOrientationLetters(): boolean {
		this._showPatientSides = !this._showPatientSides;
		this._fireSettingsChanged();
		return this._showPatientSides;
	}

	public getShowPatientSides(): boolean {
		return this._showPatientSides;
	}

	public updateImageStats(min: number, max: number): void {
		if (!this._imageStats || this._imageStats.min !== min || this._imageStats.max !== max) {
			this._imageStats = { min, max };
			// Image stats change doesn't trigger settings change event
		}
	}

	public setComparisonBase(uri: vscode.Uri | undefined): void {
		this._comparisonBaseUri = uri;
		vscode.commands.executeCommand('setContext', 'tiffVisualizer.hasComparisonImage', !!uri);
	}

	private _fireSettingsChanged(): void {
		this._onDidChangeSettings.fire();
	}

	public dispose(): void {
		this._onDidChangeSettings.dispose();
	}
} 
