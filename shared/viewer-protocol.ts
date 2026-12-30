import type { RememberedLayout } from './raw-layout';
import type { DatasetManifest, DicomFrameLayout, ViewerDatasetPlane } from './dataset';
import type { ViewSwitches, ImageSettings } from './viewer-settings';

export type ZoomState = { scale: number | string; x?: number; y?: number; offsetX?: number; offsetY?: number };
export type CopiedPosition = { relativeX: number; relativeY: number; sourceWidth: number; sourceHeight: number; scale: number | string };
export type CollectionState = { totalImages: number; currentIndex: number; show: boolean; [key: string]: unknown };
export type FormatInfo = { width?: number; height?: number; samplesPerPixel?: number; bitsPerSample?: number; sampleFormat?: number; formatType?: string; isInitialLoad?: boolean; [key: string]: unknown };

type MessageMap<M> = { [K in keyof M]: { type: K } & M[K] }[keyof M];
type Empty = Record<never, never>;
export interface AutomationArguments {
  x?: number; y?: number; width?: number; height?: number; name?: string;
  settings?: ImageSettings; zoom?: number | 'fit';
}
export type AutomationOperation = 'inspect' | 'pixel' | 'region' | 'capture' | 'measurements' | 'display';
export type AutomationRequest = { type: 'automationRequest'; id: string; operation: AutomationOperation; args: AutomationArguments };

export type HostToViewerMessage = AutomationRequest | MessageMap<{
  requestDepthPlane: { id: string };
  /** Answered by `robustRange`. */
  requestRobustRange: Empty;
  /** PNG bytes for a `systemDecodeRequest`, or why there are none; consumed by system-decode.ts. */
  systemDecodeResult: { id: string; bytes?: Uint8Array; error?: string };
  /** The answer to `readZarrDocuments`: the text of each metadata file by path, or why there is none; consumed by zarr-files.ts. */
  zarrDocuments: { resource: string; documents?: Record<string, string>; error?: string };
  /** Which of the files named in `findLinkedFiles` are there; one the host cannot look for is left out. */
  linkedFiles: { resource: string; found: Record<string, boolean> };
  /** The server's answer to a `remoteRangeRequest`, or why there is none; consumed by host-range.ts. */
  remoteRangeResult: { id: string; status?: number; statusText?: string; contentRange?: string; retryAfter?: string; bytes?: Uint8Array; error?: string };
  /** Whether the image's tab is showing; a hidden one gives its GPU memory back. */
  viewVisibility: { visible: boolean };
  clearImage: Empty; setScale: { scale: number | string };
  addLayerImages: { images: { src: string; resourceUri: string }[] };
  layerUrisResolved: { map: Record<string, string> };
  zoomIn: Empty; zoomOut: Empty; resetZoom: Empty; copyImage: Empty;
  getLayerExportCompatibility: Empty; exportLayerDocument: { format: string; colorBar?: boolean };
  'start-comparison': { peerUri: string }; showContextMenu: { x?: number; y?: number };
  pastePosition: { state?: CopiedPosition | null };
  updateSettings: { settings: ImageSettings; reason?: string; isInitialRender?: boolean };
  /** Picks one of `autoRanges` (media/modules/auto-ranges.ts) for the shown image. */
  setAutoRange: { label: string };
  updateLoadStartTime: { timestamp: number }; updateImageCollectionOverlay: { data: CollectionState };
  setDataset: { manifest: DatasetManifest<ViewerDatasetPlane> | null; seriesIndex?: number; coordinates?: Record<string, number> };
  getComparisonState: Empty;
  restoreComparisonState: { state: { peerUris: string[]; isShowingPeer: boolean } };
  switchToImage: { uri: string; resourceUri: string; formatHint?: string; loadStartTime?: number; zoomState?: ZoomState; collection?: CollectionState;
    /** Browser File handles are structured-cloned. The URL remains the cache key. */
    file?: File;
    sourceSize?: number;
    sourceRevision?: string;
    sourceETag?: string;
    sourceHeader?: Uint8Array;
    rangedNpy?: boolean;
    /** What `rawLayoutsChanged` told the host, perhaps from another page. */
    rawLayouts?: RememberedLayout[];
    npyStats?: { float: boolean; uint: boolean };
    /** Known before decoding when the header determines the display format. */
    initialDisplay?: Pick<ImageSettings, 'normalization' | 'gamma' | 'brightness' | 'rgbAs24BitGrayscale' | 'scale24BitFactor' | 'normalizedFloatMode' | 'displayColormap'>;
    /** The host pushes this local file by token. Ranged TIFFs accept only `sourceRangeRequest`. */
    source?: { token: string; size: number; mtime: number; previewToken?: string } };
  /** The collection's next image, pushed on request once the current one has loaded. */
  prefetchSource: { uri: string; token: string; size: number; mtime: number; revision?: string };
  switchToDatasetPlane: { uri: string; resourceUri: string; formatHint?: string; seriesIndex?: number; coordinates?: Record<string, number>; pageIndex?: number; frameIndex?: number };
  toggleHistogram: Empty; toggleMetadata: Empty; toggleScaleBar: { shown?: boolean }; toggleColorBar: { shown: boolean }; toggleOrientationLetters: { shown: boolean }; toggleChannels: Empty; toggleCells: Empty; toggleMeasure: Empty;
  cellSource: { requestId: number; spec?: unknown; error?: string; cancelled?: boolean };
  configuredCellSources: { resource: string; specs: unknown[] };
  measureHint: { text: string }; measureImportResult: { kind: 'imagej' | 'sidecar'; bytes: number[]; fileName?: string; automatic?: boolean };
  restoreHistogramState: { isVisible: boolean; scaleMode?: 'linear' | 'sqrt'; position?: { left: number; top: number } };
  restoreMetadataState: { isVisible: boolean };
  requestHistogram: Empty; convertColormapToFloat: { colormap: string; min: number; max: number; inverted?: boolean; logarithmic?: boolean };
  revertToOriginal: Empty; setDisplayColormap: { colormap: string }; toggleDebayer: Empty;
  /** Image source bytes pushed by the host; consumed by the webview bootstrap. */
  sourceChunk: { token: string; offset: number; bytes?: Uint8Array; error?: string;
    rawPreview?: { head: Uint8Array; pixels: Uint8Array; min: number; max: number } };
  rawRegion: { token: string; id: number; bytes?: Uint8Array };
  /** A byte range of a pushed source, in file order; consumed by pushed-source.ts. */
  sourceRangeChunk: { token: string; id: number; offset: number; bytes?: Uint8Array; error?: string; expired?: boolean };
}>;

export type ViewerToHostMessage = MessageMap<{
  depthPlaneResult: { id: string; bytes?: Uint8Array; error?: string };
  automationResult: { id: string; result?: unknown; error?: string };
  'get-initial-data': Empty; ready: Empty;
  /** Decode this file with a tool of the host's operating system; sent only when it offers one. */
  systemDecodeRequest: { id: string; bytes: Uint8Array; extension?: string };
  /** Read a range of an open remote image that the page itself may not; sent only when the host offers it. */
  remoteRangeRequest: { id: string; url: string; offset: number; length: number };
  remoteRangeCancel: { id: string };
  /** From the webview bootstrap: push the page's source from `offset` on. */
  sourceRequest: { token: string; offset: number; allowPreview?: boolean };
  rawRegionRequest: { token: string; id: number; x: number; y: number; width: number; height: number };
  /** Push bytes `offset..offset + length` of the source behind `token`; replaces any earlier range push. */
  sourceRangeRequest: { token: string; id: number; offset: number; length: number };
  sourceRangeCancel: { token: string; id: number };
  measureCheckSidecar: Empty; requestInitialLayers: Empty;
  restorePeerImage: { peerUri: string }; error: { message: string }; notifyRevert: { message: string }; 'reopen-as-text': Empty;
  'show-loading': Empty; 'comparison-ready': Empty; formatInfo: { value: FormatInfo };
  size: { value: string }; zoom: { value: number | string }; pixelFocus: { value: string }; pixelBlur: Empty;
  /** The range without the few lowest and highest samples; null when there is none. */
  robustRange: { value: { min: number; max: number } | null };
  /**
   * A range the user set on the image itself; `final` is false while a drag
   * still moves. Null switches to `mode`, or without one to the format's own.
   */
  displayRange: { value: { min: number; max: number } | null; mode?: 'auto' | 'gamma'; final: boolean };
  /** `label` names a range other than the image's minimum and maximum. */
  stats: { value: { min: number; max: number; label?: string } }; 'refresh-status': Empty;
  executeCommand: { command: string }; toggleImage: Empty; toggleImageReverse: Empty;
  jumpToCollectionIndex: { index: number }; removeFromCollection: Empty;
  registerDicomFrames: { frames: number; frameLabels?: string[]; frameLayout?: DicomFrameLayout };
  registerOmeDataset: { dataset: Record<string, unknown> };
  navigateDataset: { seriesIndex: number; coordinates: Record<string, number> };
  resolveLayerUris: { resourceUris: string[] };
  'show-error': { message: string }; showMessage: { message: string; level?: 'info' | 'warning' | 'error' };
  /** How files without a header were described, for the host to keep; the newest first. */
  rawLayoutsChanged: { layouts: RememberedLayout[] };
  /** Ask for the metadata documents of the Zarr folder shown as `resource`. */
  readZarrDocuments: { resource: string };
  /** Look for the files that the one shown as `resource` names; answered by `linkedFiles`. */
  findLinkedFiles: { resource: string; paths: string[] };
  /** Open a file that the one shown as `resource` names. */
  openLinkedFile: { resource: string; path: string };
  positionCopied: { state: CopiedPosition }; layerModeChanged: { active: boolean };
  didGetLayerExportCompatibility: { options: { format: string; colorBar?: boolean; compatible: boolean; label?: string; description?: string; detail?: string }[] };
  didExportLayerDocument: { format?: string; payload?: string; error?: string; warnings?: string[] };
  measureSaveText: { fileName: string; content: string; open?: boolean };
  measureSaveBinary: { fileName: string; bytes: number[] };
  measureSaveSidecar: { content: string }; measureRequestImport: { kind: 'imagej' | 'sidecar' };
  log: { value: string };
  comparisonStateResponse: { state: { peerUris: string[]; isShowingPeer: boolean } };
  measureVisibilityChanged: { isVisible: boolean }; histogramVisibilityChanged: { isVisible: boolean };
  histogramPositionChanged: { position: { left: number; top: number } }; histogramScaleModeChanged: { mode: 'linear' | 'sqrt' };
  /** Only the switch that was used: other tabs may have set the other one. */
  viewSwitchesChanged: { switches: Partial<ViewSwitches> };
  metadataVisibilityChanged: { isVisible: boolean }; channelsVisibilityChanged: { isVisible: boolean };
  resolveCell: { requestId: number; text: string }; browseCell: { requestId: number };
  configuredCells: { resource: string };
}>;

function record(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
/** Validate requests at the automation boundary before interpreting coordinates/settings. */
export function parseAutomationRequest(value: unknown): AutomationRequest {
  if (!record(value) || value.type !== 'automationRequest' || typeof value.id !== 'string' || !value.id) throw new Error('Invalid automation request');
  if (!['inspect', 'pixel', 'region', 'capture', 'measurements', 'display'].includes(String(value.operation))) throw new Error('Unknown image operation');
  const args = value.args ?? {};
  if (!record(args)) throw new Error('Automation arguments must be an object');
  for (const key of ['x', 'y', 'width', 'height']) if (args[key] !== undefined && (!Number.isInteger(args[key]) || Number(args[key]) < (key === 'width' || key === 'height' ? 1 : 0))) throw new Error(`Invalid ${key}`);
  if (value.operation === 'pixel' || value.operation === 'region') {
    for (const key of value.operation === 'pixel' ? ['x','y'] : ['x','y','width','height']) if (args[key] === undefined) throw new Error(`Missing ${key}`);
  }
  if (args.name !== undefined && typeof args.name !== 'string') throw new Error('Invalid region name');
  if (args.zoom !== undefined && args.zoom !== 'fit' && (typeof args.zoom !== 'number' || !Number.isFinite(args.zoom) || args.zoom <= 0)) throw new Error('Invalid zoom');
  if (value.operation === 'display') {
    if (!record(args.settings)) throw new Error('Display settings must be an object');
    for (const [group, keys] of [['normalization',['min','max']], ['gamma',['in','out']], ['brightness',['offset']]] as const) {
      const setting = args.settings[group];
      if (setting === undefined) continue;
      if (!record(setting) || keys.some(key => typeof setting[key] !== 'number' || !Number.isFinite(setting[key]))) throw new Error(`Invalid ${group}`);
    }
  }
  return { type: 'automationRequest', id: value.id, operation: value.operation as AutomationOperation, args: args as AutomationArguments };
}

export interface PythonArguments extends AutomationArguments {
  index?: number; exposure?: number; gamma?: [number, number]; value_range?: [number, number]; auto?: boolean;
}
export type PythonOperation = AutomationOperation | 'select';
export function parsePythonCommand(value: unknown): { id: string; operation: PythonOperation; arguments: PythonArguments } {
  if (!record(value) || typeof value.id !== 'string' || !value.id || !record(value.arguments)) throw new Error('Invalid Python command');
  const args = value.arguments;
  const operation = value.operation;
  if (operation === 'select') {
    if (!Number.isInteger(args.index) || Number(args.index) < 0) throw new Error('Invalid image index');
  } else if (operation === 'display') {
    if (args.exposure !== undefined && (typeof args.exposure !== 'number' || !Number.isFinite(args.exposure))) throw new Error('Invalid exposure');
    for (const name of ['gamma', 'value_range']) {
      const pair = args[name];
      if (pair === undefined) continue;
      if (!Array.isArray(pair) || pair.length !== 2 || pair.some(value => typeof value !== 'number' || !Number.isFinite(value))) throw new Error(`Invalid ${name}`);
      if (name === 'gamma' ? pair.some(value => value <= 0) : pair[1] <= pair[0]) throw new Error(`Invalid ${name}`);
    }
    if (args.auto !== undefined && typeof args.auto !== 'boolean') throw new Error('Invalid auto normalization flag');
    parseAutomationRequest({ type: 'automationRequest', id: value.id, operation: 'display', args: { settings: {}, zoom: args.zoom } });
  } else {
    parseAutomationRequest({ type: 'automationRequest', id: value.id, operation, args });
  }
  return { id: value.id, operation: operation as PythonOperation, arguments: args as PythonArguments };
}
