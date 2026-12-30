import * as vscode from 'vscode';
import { readZarrDocuments } from '../../media/modules/zarr-folder';
import { zarrFolder } from './zarrFolder';
import { canWriteBeside } from './urlDownloads';
import { Utils } from 'vscode-uri';
import { linkedFileCandidates, readLinkedPaths } from '../../shared/linked-files';
import { isImageFileName } from '../../media/modules/format-registry';
import { locateLinkedFile } from '../util/linkedFiles';
import { answerCellRequest, configuredSources, imageSampleName, specFor } from '../cells/cellFiles';
import { ImagePreview } from './imagePreview';
import { PreviewState } from '../mediaPreview';
import type { ViewerToHostMessage } from '../../shared/viewer-protocol';
import { SizeStatusBarEntry } from './sizeStatusBarEntry';

export interface MessageHandler {
	handle(message: any, preview: ImagePreview): void;
}

export class MessageRouter {
	private readonly handlers = new Map<ViewerToHostMessage['type'], MessageHandler>();

	constructor(
		private readonly sizeStatusBarEntry: SizeStatusBarEntry,
		private readonly preview: ImagePreview
	) {
		this.registerHandlers();
	}

	private registerHandlers(): void {
		this.handlers.set('size', new SizeMessageHandler());
		this.handlers.set('zoom', new ZoomMessageHandler());
		this.handlers.set('pixelFocus', new PixelFocusMessageHandler(this.sizeStatusBarEntry));
		this.handlers.set('pixelBlur', new PixelBlurMessageHandler(this.sizeStatusBarEntry));
		this.handlers.set('stats', new StatsMessageHandler());
		this.handlers.set('robustRange', new RobustRangeMessageHandler());
		this.handlers.set('displayRange', new DisplayRangeMessageHandler());
		this.handlers.set('formatInfo', new FormatInfoMessageHandler());
		this.handlers.set('didGetLayerExportCompatibility', new LayerExportCompatibilityMessageHandler());
		this.handlers.set('didExportLayerDocument', new ExportLayerDocumentMessageHandler());
		this.handlers.set('get-initial-data', new InitialDataMessageHandler());
		this.handlers.set('refresh-status', new RefreshStatusMessageHandler());
		this.handlers.set('show-error', new ShowErrorMessageHandler());
		this.handlers.set('comparisonStateResponse', new ComparisonStateResponseMessageHandler());
		this.handlers.set('toggleImage', new ToggleImageMessageHandler());
		this.handlers.set('toggleImageReverse', new ToggleImageReverseMessageHandler());
		this.handlers.set('removeFromCollection', new RemoveFromCollectionMessageHandler());
		this.handlers.set('jumpToCollectionIndex', new JumpToCollectionIndexMessageHandler());
		this.handlers.set('navigateDataset', new NavigateDatasetMessageHandler());
		this.handlers.set('registerOmeDataset', new RegisterOmeDatasetMessageHandler());
		this.handlers.set('registerDicomFrames', new RegisterDicomFramesMessageHandler());
		this.handlers.set('restorePeerImage', new RestorePeerImageMessageHandler());
		this.handlers.set('histogramVisibilityChanged', new HistogramVisibilityChangedMessageHandler());
		this.handlers.set('metadataVisibilityChanged', new MetadataVisibilityChangedMessageHandler());
		this.handlers.set('viewSwitchesChanged', new ViewSwitchesChangedMessageHandler());
		this.handlers.set('histogramPositionChanged', new HistogramPositionChangedMessageHandler());
		this.handlers.set('histogramScaleModeChanged', new HistogramScaleModeChangedMessageHandler());
		this.handlers.set('executeCommand', new ExecuteCommandMessageHandler());
		this.handlers.set('layerModeChanged', new LayerModeChangedMessageHandler());
		this.handlers.set('resolveLayerUris', new ResolveLayerUrisMessageHandler());
		this.handlers.set('requestInitialLayers', new RequestInitialLayersMessageHandler());
		this.handlers.set('log', new LogMessageHandler());
		this.handlers.set('positionCopied', new PositionCopiedMessageHandler());
		this.handlers.set('rawLayoutsChanged', new RawLayoutsMessageHandler());
		this.handlers.set('readZarrDocuments', new ZarrDocumentsMessageHandler());
		this.handlers.set('findLinkedFiles', new FindLinkedFilesMessageHandler());
		this.handlers.set('openLinkedFile', new OpenLinkedFileMessageHandler());
		this.handlers.set('showMessage', new ShowMessageMessageHandler());
		this.handlers.set('measureSaveText', new MeasureSaveTextMessageHandler());
		this.handlers.set('measureSaveBinary', new MeasureSaveBinaryMessageHandler());
		this.handlers.set('measureSaveSidecar', new MeasureSaveSidecarMessageHandler());
		this.handlers.set('measureRequestImport', new MeasureRequestImportMessageHandler());
		this.handlers.set('resolveCell', new CellFileMessageHandler(false));
		this.handlers.set('browseCell', new CellFileMessageHandler(true));
		this.handlers.set('configuredCells', new ConfiguredCellsMessageHandler());
		this.handlers.set('measureCheckSidecar', new MeasureCheckSidecarMessageHandler());
	}

	public handle(message: any): void {
		const handler = this.handlers.get(message.type);
		if (handler) {
			handler.handle(message, this.preview);
		} else {
			// Previously an unregistered type was dropped without a trace, so a
			// webview posting a message nobody listened for looked identical to
			// one that was handled. That is how 'show-error' went unnoticed:
			// the webview reported failures the user never saw.
			console.warn(`[MessageRouter] No handler registered for webview message type: ${message.type}`);
		}
	}
}

class SizeMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.setImageSize(message.value);
		preview.updateStatusBar();
	}
}

class ZoomMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.setImageZoom(message.value);
		preview.updateStatusBar();
	}
}

class PixelFocusMessageHandler implements MessageHandler {
	constructor(private readonly sizeStatusBarEntry: SizeStatusBarEntry) {}

	handle(message: any, preview: ImagePreview): void {
		if (preview.isPreviewActive()) {
			this.sizeStatusBarEntry.showPixelPosition(preview, message.value);
		}
	}
}

class PixelBlurMessageHandler implements MessageHandler {
	constructor(private readonly sizeStatusBarEntry: SizeStatusBarEntry) {}

	handle(message: any, preview: ImagePreview): void {
		if (preview.isPreviewActive()) {
			this.sizeStatusBarEntry.hidePixelPosition(preview);
			this.sizeStatusBarEntry.show(preview, preview.getImageSize() || '');
		}
	}
}


class StatsMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.setImageStats(message.value);
		if (!message.value) { return; }
		preview.updateStatusBar();
	}
}

/** The answer to `requestRobustRange`: the user asked for this range, so it becomes the manual one. */
class RobustRangeMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		if (!preview.isPreviewActive()) { return; }
		if (!message.value) {
			vscode.window.showInformationMessage('Almost all pixels have the same value, so the display range stays as it is.');
			return;
		}
		const manager = preview.getManager();
		manager.setAutoNormalize(false);
		manager.setGammaMode(false);
		manager.setTempNormalization(message.value.min, message.value.max);
		preview.updateStatusBar();
	}
}

/** A range the user set on the image itself, or the switch to an automatic one. */
class DisplayRangeMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		if (!preview.isPreviewActive()) { return; }
		if (message.value) {
			const { min, max } = message.value;
			if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) { return; }
			preview.getManager().setDisplayRange(min, max, message.final !== false);
		} else {
			preview.getManager().resetDisplayRange(message.mode === 'auto' || message.mode === 'gamma' ? message.mode : undefined);
		}
		preview.updateStatusBar();
	}
}

class FormatInfoMessageHandler implements MessageHandler {
	private formatFileSize(bytes: number): string {
		const kb = 1024;
		const mb = kb * 1024;
		if (bytes < kb) { return `${bytes} B`; }
		if (bytes < mb) { return `${(bytes / kb).toFixed(2)} KB`; }
		return `${(bytes / mb).toFixed(2)} MB`;
	}

	private async logOpenedImage(value: any, preview: ImagePreview): Promise<void> {
		const output = require('../extension').getOutputChannel();
		let size = '';
		let resource = preview.resource;
		try {
			resource = value.resourceUri ? vscode.Uri.parse(value.resourceUri) : preview.resource;
			const stat = await vscode.workspace.fs.stat(resource);
			size = this.formatFileSize(stat.size);
		} catch {
			// Size reporting must never interfere with opening an image. Schemes
			// without stat support retain the previous log format.
		}
		const channelCount = Number(value.samplesPerPixel ?? value.channels);
		const dimensions = Number.isFinite(channelCount) && channelCount > 0
			? `${channelCount}x${value.width}x${value.height}`
			: `${value.width}x${value.height}`;
		const sizeSuffix = size ? `, ${size}` : '';
		// A preview restored without a resource, and a message carrying no
		// resourceUri, leave nothing to name the file after. That must not turn
		// an informational log line into a throw: this runs inside the
		// formatInfo handler, and throwing here skips the initial-render
		// updateSettings reply below, so the image never draws.
		const resourcePath = resource?.path ?? '';
		let fileName = resourcePath.split('/').pop() || resourcePath || 'image';
		try { fileName = decodeURIComponent(fileName); } catch { /* keep encoded filename */ }
		output.appendLine(`📂 Opened 1: ${fileName} (${dimensions}, ${value.bitsPerSample}-bit${sizeSuffix})`);
	}

	handle(message: any, preview: ImagePreview): void {
		// For the status bar and the commands, of any format.
		preview.setImageDescription(message.value);
		// Set the format type for per-format settings
		if (message.value && message.value.formatType) {
			preview.getManager().appStateManager.setImageFormat(message.value.formatType);
			// Track the format in this preview instance
			preview.setCurrentFormat(message.value.formatType);

			// Log format detection (only on initial load to avoid duplicate logs)
			if (message.value.isInitialLoad) {
				void this.logOpenedImage(message.value, preview);
			}
		}

		// If this is initial load, send settings back with render trigger
		if (message.value && message.value.isInitialLoad) {
			const settings = preview.getManager().appStateManager.imageSettings;
			preview.getWebview().postMessage({
				type: 'updateSettings',
				settings: settings,
				reason: 'initial-format-settings',
				isInitialRender: true  // Trigger deferred rendering
			});
		}
	}
}

class LayerExportCompatibilityMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.fireLayerExportCompatibilityEvent(Array.isArray(message.options) ? message.options : []);
	}
}

class ExportLayerDocumentMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.fireLayerExportEvent({
			format: message.format,
			payload: message.payload,
			warnings: Array.isArray(message.warnings) ? message.warnings : [],
			error: message.error,
		});
	}
}

class InitialDataMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		// Send global histogram state to new webview
		const histogramState = preview.getManager().appStateManager.histogramState;
		preview.getWebview().postMessage({
			type: 'restoreHistogramState',
			isVisible: histogramState.isVisible,
			position: histogramState.position,
			scaleMode: histogramState.scaleMode
		});
		preview.getWebview().postMessage({
			type: 'restoreMetadataState',
			isVisible: preview.getManager().appStateManager.metadataVisible,
		});
		// Sync status bar to reflect current global histogram visibility
		preview.syncHistogramStatusBar(histogramState.isVisible);
		// The collection can grow before VS Code has a page to deliver to.
		if (preview.imageCollection.length > 1) { preview.updateImageCollectionOverlay(); }
		preview.sendDatasetManifest();
	}
}

class RegisterDicomFramesMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.registerDicomFrames(Number(message.frames || 1), message.frameLabels, message.frameLayout);
	}
}

/**
 * Surfaces a webview-side failure as a VS Code notification.
 *
 * The webview cannot show notifications itself, so without this the message
 * only reached the output channel and the developer console — where a user
 * never looks. They just saw a blank image and no explanation. Several call
 * sites in `media/imagePreview.ts` have been posting this type for a while
 * with nothing listening for it.
 */
class ShowErrorMessageHandler implements MessageHandler {
	handle(message: any, _preview: ImagePreview): void {
		const text = String(message?.message || 'The image could not be displayed.');
		void vscode.window.showErrorMessage(text);
	}
}

class RefreshStatusMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.updateStatusBar();
	}
}

class ToggleImageMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.toggleToNextImage();
	}
}

class ToggleImageReverseMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.toggleToPreviousImage();
	}
}

class RemoveFromCollectionMessageHandler implements MessageHandler {
	handle(_message: any, preview: ImagePreview): void {
		preview.removeCurrentFromCollection();
	}
}

class JumpToCollectionIndexMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		if (typeof message.index === 'number') {
			preview.jumpToCollectionIndex(message.index);
		}
	}
}

class NavigateDatasetMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		if (typeof message.seriesIndex === 'number' && message.coordinates && typeof message.coordinates === 'object') {
			preview.navigateDataset(message.seriesIndex, message.coordinates);
		}
	}
}

class RegisterOmeDatasetMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		void preview.registerOmeDataset(message.dataset);
	}
}


class ComparisonStateResponseMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		// Store the comparison state for later restoration
		(preview as any)._currentComparisonState = message.state;
	}
}

class RestorePeerImageMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		// Add restored peer image to image collection
		const peerUri = message.peerUri;
		if (peerUri) {
			const uri = vscode.Uri.parse(peerUri);
			preview.addToImageCollection(uri);
		}
	}
}

class HistogramVisibilityChangedMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		const isVisible = message.isVisible;
		preview.updateHistogramVisibility(isVisible);
	}
}

class MetadataVisibilityChangedMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.getManager().appStateManager.setMetadataVisible(!!message.isVisible);
	}
}

class ViewSwitchesChangedMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.getManager().appStateManager.setViewSwitches(message.switches ?? {});
	}
}

class HistogramPositionChangedMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		if (message.position) {
			preview.getManager().appStateManager.setHistogramPosition(message.position);
		}
	}
}

class HistogramScaleModeChangedMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		if (message.mode) {
			preview.getManager().appStateManager.setHistogramScaleMode(message.mode);
		}
	}
}

class ExecuteCommandMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		if (message.command) {
			vscode.commands.executeCommand(message.command);
		}
	}
}

class LayerModeChangedMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.setLayerMode(!!message.active);
	}
}

class ResolveLayerUrisMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		if (Array.isArray(message.resourceUris)) {
			preview.resolveLayerUris(message.resourceUris);
		}
	}
}

class RequestInitialLayersMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.sendInitialLayers();
	}
}

/** How the user described a file without a header, for the next one. */
class RawLayoutsMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		preview.getManager().rememberRawLayouts(message.layouts);
	}
}

/** The metadata of the Zarr folder a page shows; it reads the chunks itself. */
class ZarrDocumentsMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		const webview = preview.getWebview();
		const { resource } = message;
		void (async () => {
			try {
				const uri = vscode.Uri.parse(String(resource), true);
				if (preview.getManager().getResourceFormatHint(uri) !== 'zarr' && !/\.zarr$/i.test(uri.path)) { throw new Error('This is no opened Zarr folder'); }
				await webview.postMessage({ type: 'zarrDocuments', resource, documents: await readZarrDocuments(zarrFolder(uri)) });
			} catch (error) {
				await webview.postMessage({ type: 'zarrDocuments', resource, error: error instanceof Error ? error.message : String(error) });
			}
		})();
	}
}

class LogMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		if (message.value) {
			const output = require('../extension').getOutputChannel();
			output.appendLine(message.value);
		}
	}
}

/**
 * Surface a short webview-side notice through the VS Code notification API.
 *
 * The webview has no notification surface of its own, so anything it needs to
 * tell the user about a command they just ran — a toggle that could not do
 * anything, for instance — has to come back out here.
 */
class ShowMessageMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		const text = String(message.message || '').trim();
		if (!text) { return; }
		if (message.level === 'warning') { vscode.window.showWarningMessage(text); }
		else if (message.level === 'error') { vscode.window.showErrorMessage(text); }
		else { vscode.window.showInformationMessage(text); }
	}
}

class PositionCopiedMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		// Store the copied position in the manager for cross-webview paste
		if (message.state) {
			const manager = preview.getManager();
			if ('setCopiedPosition' in manager) {
				(manager as any).setCopiedPosition(message.state);
			}
		}
	}
}


// ---------------------------------------------------------------------------
// Measurement file I/O
// ---------------------------------------------------------------------------

/**
 * Suggest a file next to the image for measurements, or in the workspace for a URL.
 *
 * Keeping results beside the data is the point of doing this inside an editor —
 * the CSV, the ROI sidecar, and the image end up in the same folder and the
 * same commit, instead of in whatever directory a separate application happened
 * to be pointed at.
 */
async function writeMeasurementFile(
	preview: ImagePreview,
	fileName: string,
	bytes: Uint8Array,
	options: { open?: boolean } = {},
): Promise<void> {
	let target: vscode.Uri | undefined;
	try {
		const defaultUri = preview.getManager().getExportUri(preview.getCurrentImage(), fileName);
		target = await vscode.window.showSaveDialog({ defaultUri });
		if (!target) { return; }
		await vscode.workspace.fs.writeFile(target, bytes);
	} catch (error) {
		vscode.window.showErrorMessage(`Could not write ${fileName}: ${error}`);
		return;
	}
	if (options.open) {
		// Opening the result as an ordinary editor tab is what makes it
		// diffable and copyable without a detour through another application.
		//
		// Beside, and without stealing focus: replacing the image editor would
		// hide the preview, and coming back to a hidden preview re-navigates a
		// multi-image collection, which resets the measurement session the
		// export was made from. Keeping both visible avoids that entirely.
		const document = await vscode.workspace.openTextDocument(target);
		await vscode.window.showTextDocument(document, {
			preview: false,
			viewColumn: vscode.ViewColumn.Beside,
			preserveFocus: true,
		});
	} else {
		vscode.window.showInformationMessage(`Saved ${vscode.workspace.asRelativePath(target)}`);
	}
}

class MeasureSaveTextMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		const bytes = new TextEncoder().encode(String(message.content ?? ''));
		void writeMeasurementFile(preview, String(message.fileName || 'results.csv'), bytes, {
			open: message.open !== false,
		});
	}
}

class MeasureSaveBinaryMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		// The webview cannot transfer a typed array, so bytes arrive as a plain
		// number array and are rebuilt here.
		const bytes = Uint8Array.from(Array.isArray(message.bytes) ? message.bytes : []);
		void writeMeasurementFile(preview, String(message.fileName || 'export.bin'), bytes);
	}
}

/**
 * Save beside a writable image. A remote or read-only image needs a save dialog.
 *
 * The path is derived from the image name (`image.tif.rois.json`) precisely so
 * that reopening the image can find it again; prompting for a location every
 * time would break that convention and make the file just another loose export.
 */
class MeasureSaveSidecarMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		const image = preview.getCurrentImage();
		const bytes = new TextEncoder().encode(String(message.content ?? ''));
		if (!canWriteBeside(image)) {
			void writeMeasurementFile(preview, `${Utils.basename(image)}.rois.json`, bytes);
			return;
		}
		const target = image.with({ path: `${image.path}.rois.json` });
		void (async () => {
			try {
				await vscode.workspace.fs.writeFile(target, bytes);
				preview.getWebview().postMessage({
					type: 'measureHint',
					text: `Saved ${vscode.workspace.asRelativePath(target)}`,
				});
			} catch (error) {
				vscode.window.showErrorMessage(`Could not save ROIs: ${error}`);
			}
		})();
	}
}

/** Locate a cell file for the Cells panel: a typed path, or (browse) the file dialog. */
class CellFileMessageHandler implements MessageHandler {
	constructor(private readonly browse: boolean) { }
	handle(message: any, preview: ImagePreview): void {
		const webview = preview.getWebview();
		const image = preview.getCurrentImage();
		void answerCellRequest(webview, message.requestId, Utils.dirname(image), webview.options.localResourceRoots ?? [], this.browse ? null : typeof message.text === 'string' ? message.text : '', imageSampleName(image));
	}
}

/** The cell files named in settings.json for this image, resolved for the Cells panel. */
class ConfiguredCellsMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		const webview = preview.getWebview();
		const image = preview.getCurrentImage();
		void (async () => {
			try {
				const roots = webview.options.localResourceRoots ?? [];
				const entries = await configuredSources(Utils.dirname(image), imageSampleName(image));
				const specs = await Promise.all(entries.map(async entry => ({ ...await specFor(entry.name, entry.kind, entry.path, entry.uri, webview, roots, false), parent: entry.parent })));
				await webview.postMessage({ type: 'configuredCellSources', resource: message.resource, specs });
			} catch (error) {
				console.error('[Cells] could not read the configured cell files', error);
			}
		})();
	}
}

/** Whether the files that the shown one links to are there, for the list in the Metadata panel. */
class FindLinkedFilesMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		const image = preview.getCurrentImage();
		void (async () => {
			const paths = readLinkedPaths(message.paths);
			const found = await Promise.all(paths.map(async path => [path, !!await locateLinkedFile(image, path)] as const));
			await preview.getWebview().postMessage({ type: 'linkedFiles', resource: message.resource, found: Object.fromEntries(found) });
		})();
	}
}

/** Open a file that the shown one links to: an image in this viewer, anything else as VS Code would. */
class OpenLinkedFileMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		const path = typeof message.path === 'string' ? message.path : '';
		void (async () => {
			const uri = await locateLinkedFile(preview.getCurrentImage(), path);
			if (!uri) {
				void vscode.window.showWarningMessage(linkedFileCandidates(path).length
					? `The linked file “${path}” was not found, neither at that path nor beside this file.`
					: `The link “${path}” is not to a file on this computer, so it is not opened.`);
				return;
			}
			if (isImageFileName(uri.path)) { await vscode.commands.executeCommand('vscode.openWith', uri, 'tiffVisualizer.previewEditor'); }
			else { await vscode.commands.executeCommand('vscode.open', uri); }
		})().catch(error => { void vscode.window.showErrorMessage(`Could not open “${path}”: ${error}`); });
	}
}

class MeasureRequestImportMessageHandler implements MessageHandler {
	handle(message: any, preview: ImagePreview): void {
		const kind = message.kind === 'imagej' ? 'imagej' : 'sidecar';
		void (async () => {
			const image = preview.getCurrentImage();
			// Offer the conventional sidecar first, so the common case is one
			// click rather than a directory hunt.
			const defaultUri = kind === 'sidecar' && canWriteBeside(image)
				? image.with({ path: `${image.path}.rois.json` })
				: preview.getManager().getExportUri(image, kind === 'sidecar' ? `${Utils.basename(image)}.rois.json` : 'RoiSet.zip');
			const picked = await vscode.window.showOpenDialog({
				defaultUri,
				canSelectMany: false,
				openLabel: kind === 'imagej' ? 'Import ROIs' : 'Load ROIs',
				filters: kind === 'imagej'
					? { 'ImageJ ROIs': ['roi', 'zip'] }
					: { 'ROI sidecar': ['json'] },
			});
			if (!picked || picked.length === 0) { return; }
			try {
				const bytes = await vscode.workspace.fs.readFile(picked[0]);
				preview.getWebview().postMessage({
					type: 'measureImportResult',
					kind,
					fileName: picked[0].path.split('/').pop() || '',
					bytes: Array.from(bytes),
				});
			} catch (error) {
				vscode.window.showErrorMessage(`Could not read the ROI file: ${error}`);
			}
		})();
	}
}

/**
 * Look for `image.tif.rois.json` beside the image and offer it to the webview.
 *
 * Silence when there is nothing to load: an image without a sidecar must not
 * produce a message, an error, or a prompt. The webview decides whether to apply
 * what comes back — it will not overwrite ROIs the user is working on.
 */
class MeasureCheckSidecarMessageHandler implements MessageHandler {
	handle(_message: any, preview: ImagePreview): void {
		void (async () => {
			const image = preview.getCurrentImage();
			if (/^https?$/.test(image.scheme)) { return; }
			const sidecar = image.with({ path: `${image.path}.rois.json` });
			let bytes: Uint8Array;
			try {
				bytes = await vscode.workspace.fs.readFile(sidecar);
			} catch {
				// No sidecar. This is the common case and is not a problem.
				return;
			}
			preview.getWebview().postMessage({
				type: 'measureImportResult',
				kind: 'sidecar',
				automatic: true,
				fileName: sidecar.path.split('/').pop() || '',
				bytes: Array.from(bytes),
			});
		})();
	}
}
