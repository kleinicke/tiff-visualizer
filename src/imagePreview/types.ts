import type { RememberedLayout } from '../../shared/raw-layout';
import * as vscode from 'vscode';
import { ImageSettingsManager } from './imageSettings';
import { AppStateManager } from './appStateManager';
import type { AutomationArguments, AutomationOperation } from '../../shared/viewer-protocol';

export type LayerExportFormat = 'png' | 'ora' | 'xcf' | 'kra' | 'psd';
export interface LayerExportOption {
	format: LayerExportFormat;
	/** Appends the intensity color bar beside the image. */
	colorBar?: boolean;
	label: string;
	description: string;
	detail: string;
	compatible: boolean;
}
export interface LayerExportResult {
	format: LayerExportFormat;
	payload?: string;
	warnings: string[];
	error?: string;
}

/**
 * What a command can ask of whichever viewer is in front. Every member is
 * optional: a viewer implements the commands that make sense for it, and a
 * command reports when the front viewer does not.
 */
export interface IViewerCommandTarget {
	toggleScaleBar?(): void;
}

/** What a viewer that is not an image preview needs from the manager: session settings and a way to become the command target. */
export interface IViewerRegistry {
	readonly settingsManager: Pick<ImageSettingsManager, 'getShowScaleBar' | 'toggleScaleBar' | 'onDidChangeSettings'>;
	registerViewer(target: IViewerCommandTarget, panel: vscode.WebviewPanel): void;
}

/** Results of one open. Reuse these only while planning that same read. */
export interface ResourceProbe {
	stat?: vscode.FileStat & { localRevision?: string };
	prefix?: Uint8Array;
}

export interface IImagePreviewManager {
	readonly settingsManager: ImageSettingsManager;
	getExportUri(image: vscode.Uri, fileName: string): vscode.Uri | undefined;
	readonly appStateManager: AppStateManager;
	getNormalizationConfig(): any;
	getGammaConfig(): any;
	getBrightnessConfig(): any;
	setTempNormalization(min: number, max: number): void;
	setDisplayRange(min: number, max: number, final: boolean): void;
	resetDisplayRange(mode?: 'auto' | 'gamma'): void;
	setAutoNormalize(enabled: boolean): void;
	setGammaMode(enabled: boolean): void;
	setTempGamma(gammaIn: number, gammaOut: number): void;
	setTempBrightness(offset: number): void;
	setComparisonBase(uri: vscode.Uri | undefined): void;
	getComparisonBase(): vscode.Uri | undefined;
	/** How files without a header were described before, the newest first. */
	readonly rawLayouts: RememberedLayout[];
	rememberRawLayouts(layouts: unknown): void;
	setResourceFormatHint(uri: vscode.Uri, formatHint: string): void;
	getResourceFormatHint(uri: vscode.Uri): string | undefined;
	/** Correct a misleading filename and return the file information used to identify it. */
	statResource(uri: vscode.Uri): Promise<NonNullable<ResourceProbe['stat']>>;
	identifyResource(uri: vscode.Uri): Promise<ResourceProbe>;
	updateAllPreviews(): void;
	refreshActiveMode(): void;
}

export interface IImagePreview extends IViewerCommandTarget {
	readonly resource: vscode.Uri;
	readonly viewColumn: vscode.ViewColumn | undefined;
	updatePreview(): void;
	isPreviewActive(): boolean;
	setImageSize(size: string): void;
	getImageSize(): string | undefined;
	setImageZoom(zoom: any): void;
	zoomIn(): void;
	zoomOut(): void;
	copyImage(): void;
	requestDepthPlane(): Promise<Uint8Array>;
	automate(operation: AutomationOperation, args?: AutomationArguments): Promise<unknown>;
	resetZoom(): void;
	getLayerExportCompatibility(): Promise<LayerExportOption[] | undefined>;
	exportLayerDocument(format: LayerExportFormat, colorBar?: boolean): Promise<LayerExportResult | undefined>;
	startComparison(peerUri: vscode.Uri): void;
	updateStatusBar(): void;
	/** The range Auto mode draws this image over; undefined until its statistics are known. */
	readonly imageRange: { min: number; max: number } | undefined;
	/** Asks the viewer for the range without outliers, which then becomes the manual one. */
	applyRobustRange(): void;
	/** Resolves with the range once Auto mode has measured it, or undefined when that takes too long. */
	measuredImageRange(): Promise<{ min: number; max: number } | undefined>;
	readonly imageCollection: readonly vscode.Uri[];
	getCurrentImage(): vscode.Uri;
	addToImageCollection(uri: vscode.Uri): Promise<boolean>;
	ensureLocalResourceRoots(uris: vscode.Uri[]): void;
	addLayerImages(uris: vscode.Uri[]): void;
	getViewMode(): 'layers' | 'collection' | 'normal';
	setLayerMode(active: boolean): void;
	resolveLayerUris(resourceUris: string[]): void;
	pastePosition(): void;
	jumpToCollectionIndex(index: number): void;
	removeCurrentFromCollection(): void;
	getManager(): IImagePreviewManager;
	toggleHistogram(): void;
	toggleMetadata(): void;
	toggleMeasure(): void;
	toggleChannels(): void;
	toggleCells(): void;
	toggleScaleBar(): void;
	toggleColorBar(): void;
	toggleOrientationLetters(): void;
}
