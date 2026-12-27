import * as vscode from 'vscode';
import { tiffTypeMin, tiffTypeMax } from '../../media/modules/tiff-format-utils';
import { formatRange } from '../../shared/number-format';
import { PreviewStatusBarEntry } from '../ownedStatusBarEntry';

const NORMALIZATION_RANGE_COMMAND_ID = 'tiffVisualizer.setNormalizationRange';

interface SampleFormatInfo {
	bitsPerSample?: number;
	sampleFormat?: number;
	typeMin?: number;
	typeMax?: number;
	/** White of gamma mode where a camera fills only part of the sample type. */
	gammaMax?: number;
}

/** Use decoder bounds when present. Other formats report TIFF sample codes. */
export function sampleBounds(info: SampleFormatInfo) {
	const bits = info.bitsPerSample || 8;
	const format = info.sampleFormat ?? 1;
	return {
		min: info.typeMin ?? tiffTypeMin(format, bits),
		max: info.typeMax ?? tiffTypeMax(format, bits),
	};
}

export class NormalizationStatusBarEntry extends PreviewStatusBarEntry {

	private _imageRealMin: number | undefined;
	private _imageRealMax: number | undefined;

	/** Names a displayed range that is not the image's minimum and maximum. */
	private _rangeLabel: string | undefined;

	private _normMin: number | undefined;
	private _normMax: number | undefined;
	private _rgbAs24BitMode: boolean = false;
	private _normalizedFloatMode: boolean = false;
	private _sampleFormat: number | undefined;
	private _typeMin: number | undefined;
	private _typeMax: number | undefined;
	private _gammaMax: number | undefined;

	constructor() {
		super(
			'tiffVisualizer.normalization',
			'Image Normalization',
			vscode.StatusBarAlignment.Right,
			101
		);
		this.entry.command = NORMALIZATION_RANGE_COMMAND_ID;
	}

	public show(autoNormalize?: boolean, gammaMode?: boolean) {
		let text = '';

		// Determine the normalization range based on data type
		const isFloat = this._sampleFormat === 3;
		const typeMinValue = this._typeMin ?? 0;
		const typeMaxValue = this._typeMax ?? 1;
		const normalized = this._normalizedFloatMode && !isFloat && typeMaxValue > typeMinValue;

		if (autoNormalize) {
			// Show the actual image range when auto-normalizing
			if (this._rgbAs24BitMode && this._imageRealMax !== undefined && this._imageRealMax > 1000) {
				// For 24-bit mode with large values, use integer formatting
				text = `Auto-Norm: [${Math.round(this._imageRealMin ?? 0)}, ${Math.round(this._imageRealMax ?? 16777215)}]`;
			} else if (normalized) {
				const span = typeMaxValue - typeMinValue;
				const minNorm = ((this._imageRealMin ?? typeMinValue) - typeMinValue) / span;
				const maxNorm = ((this._imageRealMax ?? typeMaxValue) - typeMinValue) / span;
				text = `Auto-Norm: ${formatRange(minNorm, maxNorm)}`;
			} else {
				text = `Auto-Norm: ${formatRange(this._imageRealMin ?? 0, this._imageRealMax ?? 1)}`;
			}
		} else if (gammaMode) {
			// For gamma mode, don't show the range in the main text (only in tooltip)
			text = `Gamma-Norm`;
		} else {
			// Manual normalization - show the user-set range as-is
			if (this._rgbAs24BitMode && (this._normMax ?? 1) > 1000) {
				// For 24-bit mode with large values, use integer formatting
				text = `Norm: [${Math.round(this._normMin ?? 0)}, ${Math.round(this._normMax ?? 16777215)}]`;
			} else {
				// For all other cases, show the values as entered by the user
				text = `Norm: ${formatRange(this._normMin ?? 0, this._normMax ?? 1)}`;
			}
		}

		if (autoNormalize && this._rangeLabel) { text = text.replace('Auto-Norm', this._rangeLabel); }

		// Build tooltip with image range and normalization information
		let tooltip = '';
		if (this._imageRealMin !== undefined && this._imageRealMax !== undefined) {
			tooltip = `${this._rangeLabel ? `Display range (${this._rangeLabel})` : 'Image Range'}: ${formatRange(this._imageRealMin, this._imageRealMax)}\n`;
		}

		// Add normalization range to tooltip
		if (gammaMode) {
			// For gamma mode, show normalization range in tooltip
			if (this._rgbAs24BitMode) {
				tooltip += `Normalization: [0, 16777215]\n`;
			} else if (normalized) {
				tooltip += 'Normalization: [0, 1]\n';
			} else if (isFloat) {
				tooltip += `Normalization: ${formatRange(typeMinValue, typeMaxValue)}\n`;
			} else {
				tooltip += `Normalization: [${typeMinValue}, ${this._gammaMax ?? typeMaxValue}]\n`;
			}
		} else if (!autoNormalize && this._normMin !== undefined && this._normMax !== undefined) {
			// For manual mode, show the normalization range in tooltip as well
			tooltip += `Normalization: ${formatRange(this._normMin, this._normMax)}\n`;
		}

		tooltip += '\n';
		if (autoNormalize) {
			tooltip += 'Auto-normalize enabled - Click to change normalization settings';
		} else if (gammaMode) {
			tooltip += 'Gamma/Brightness mode enabled - Click to change normalization settings';
		} else {
			tooltip += 'Click to set custom normalization range for floating-point images';
		}

		this.showItem(this, text);
		this.entry.tooltip = tooltip;
	}

	/** The label of the range Auto mode shows, when it is not the minimum and maximum. */
	public get rangeLabel(): string | undefined { return this._rangeLabel; }

	/** The range Auto mode shows the image with. */
	public get shownRange(): { min?: number; max?: number; label?: string } {
		return { min: this._imageRealMin, max: this._imageRealMax, label: this._rangeLabel };
	}

	public updateImageStats(min: number, max: number, label?: string) {
		this._rangeLabel = label;
		this._imageRealMin = min;
		this._imageRealMax = max;
	}

	public updateNormalization(min: number | null, max: number | null) {
		this._normMin = min ?? undefined;
		this._normMax = max ?? undefined;
	}

	public setRgbAs24BitMode(enabled: boolean) {
		this._rgbAs24BitMode = enabled;
	}

	public setNormalizedFloatMode(enabled: boolean) {
		this._normalizedFloatMode = enabled;
	}

	public updateFormatInfo(formatInfo: { bitsPerSample: number, sampleFormat: number, typeMin?: number, typeMax?: number, gammaMax?: number }) {
		const bounds = sampleBounds(formatInfo);
		this._sampleFormat = formatInfo.sampleFormat;
		this._typeMin = bounds.min;
		this._typeMax = bounds.max;
		this._gammaMax = formatInfo.gammaMax;
	}
}
