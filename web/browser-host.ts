import { HEADER_BLOCK } from '../media/modules/tiff-read-limits.js';
import { isNpyStack } from '../media/modules/npy-header.js';
import { registerZarrFiles, releaseZarrFiles, ResourceFiles } from '../media/modules/zarr-files.js';
import { readZarrDocuments } from '../media/modules/zarr-folder.js';
import { droppedFolder, pickedFolder, zarrDatasets } from './zarr-folder.js';
import { readRememberedLayouts, type RememberedLayout } from '../shared/raw-layout.js';
import { isFolderImage, isImageFileName, POINT_CLOUD_FORMATS, resolveFormat } from '../media/modules/format-registry.js';
import { nextNanColor } from '../media/modules/nan-color.js';
import { COLORMAPS, DISPLAY_COLORMAPS } from '../media/modules/colormap-choices.js';
import { positionOfFrame, withPlaneSources } from '../shared/dataset';
import { sourceNameFromPath } from '../shared/cell-paths';
import { parseAutomationRequest, type HostToViewerMessage, type ViewerToHostMessage } from '../shared/viewer-protocol';
import { defaultDisplayMode, defaultDisplaySettings, numpyRangeModes, setDisplayMode, type DisplaySettings } from '../shared/display-settings';
import { formatNumber, formatRange } from '../shared/number-format';
import { pngNeedsWorker } from '../media/modules/png-header.js';
import { setSiblingLookup, siblingUrl, startSelectedSource, startSelectedTiff, STREAMED_TIFF_MIN_BYTES } from '../media/modules/selected-file.js';
import { sharedTiffModule } from '../media/modules/shared-tiff-module.js';
import { countTiffImages } from '../media/modules/ranged-datasets.js';
import { offeredRanges } from '../media/modules/auto-ranges.js';
import { installPythonHost } from './python-host';
import { flushSync, hydrate, mount } from 'svelte';
import App from './App.svelte';
import JetBrainsApp from './JetBrainsApp.svelte';
import DisplayForm from './DisplayForm.svelte';
import ImageTabs from './ImageTabs.svelte';
import { mountView } from '../ui/mount.js';
import { unmount } from 'svelte';

import { installEmbeddedImageHost, notifyEmbeddedImageHost } from './embedded-host.js';
import { setupAppInstall } from './app-install.js';
import {
  createDicomFrameDataset,
  createOmeDataset,
  findDatasetPlane,
  type BrowserDatasetManifest,
} from './browser-dataset.js';
import { linkedFileCandidates, readLinkedPaths } from '../shared/linked-files.js';
import { describeRemoteImageUrlProblem, normalizeRemoteImageUrl } from '../src/util/remoteImageUrl.js';
import { buildDicomManifest, readDicomImageHeader, skippedFilesNote, type DicomFolderImage } from '../src/util/dicomManifest.js';
import { normalizeUrlHistory, rememberUrl, UrlHistoryCursor } from '../src/util/urlHistory.js';
import {
  IMAGE_HEADER_PROBE_BYTES,
  ImageHeaderHttpError,
  sniffImageFormat,
  probeRemoteImage,
  filenameForDetectedFormat,
} from '../src/util/imageFormatSniffer.js';



interface BrowserFileEntry {
  sourceUrl?: string;
  sourceETag?: string;
  sourceHeader?: Uint8Array;
  remoteProbe?: { bytes: Uint8Array; size: number };
  name: string;
  size: number | null;
  file?: File;
  url: string;
  resourceUri: string;
  ownsObjectUrl: boolean;
  /** Content-derived registry hint; valid even when the name is misleading. */
  formatHint?: string;
  /** A DICOM folder opened as one tab: its dataset and the member URLs it owns. */
  dataset?: BrowserDatasetManifest;
  datasetUrls?: string[];
}

interface ViewerSettings extends DisplaySettings {
  nanColor?: string;
  colorPickerShowModified?: boolean;
  showScaleBar?: boolean;
  showColorBar?: boolean;
  showPatientSides?: boolean;
  gpuAcceleration?: boolean;
  resourceUri?: string;
  src?: string;
  [key: string]: any;
}

// Mount synchronously before the host binds native file and message handlers.
declare const __JETBRAINS_BUILD__: boolean;
const embeddedIde = __JETBRAINS_BUILD__ || new URLSearchParams(location.search).get('host') === 'jetbrains';
if (embeddedIde) document.documentElement.classList.add('jetbrains-host');
/** One side of the website's side-by-side compare, framed by the main page. */
const comparePane = !embeddedIde && window.parent !== window
  && new URLSearchParams(location.search).get('pane') === 'compare';
if (comparePane) document.documentElement.classList.add('web-compare-pane');
// The website build ships App's markup prerendered (scripts/build-web.mjs) so
// it paints before this script runs; hydrate that markup instead of replacing it.
if (embeddedIde || document.body.dataset.prerendered !== 'app') {
  document.body.querySelectorAll(':scope > :not(script)').forEach(node => node.remove());
  flushSync(() => mount(embeddedIde ? JetBrainsApp : App, { target: document.body }));
} else {
  flushSync(() => hydrate(App, { target: document.body }));
}
const toolbar = document.querySelector<HTMLElement>('.web-toolbar')!;
const toolbarObserver = new ResizeObserver(() => {
  document.documentElement.style.setProperty('--web-toolbar-bottom', `${Math.max(0, toolbar.getBoundingClientRect().bottom) + 12}px`);
});
if (toolbar) toolbarObserver.observe(toolbar);

const STORAGE_STATE = 'scientific-image-visualizer.webview-state';
const STORAGE_THEME = 'scientific-image-visualizer.theme';
const STORAGE_SCROLL_TO_ZOOM = 'scientific-image-visualizer.scroll-to-zoom';
const STORAGE_KEEP_PLANE_RANGE = 'scientific-image-visualizer.keep-plane-range';
const STORAGE_NETCDF_NORTH_UP = 'scientific-image-visualizer.netcdf-north-up';
const STORAGE_RAW_LAYOUTS = 'scientific-image-visualizer.raw-layouts';
const STORAGE_URL_HISTORY = 'scientific-image-visualizer.url-history';
/** Beside the formats' settings in a JetBrains session. */
const RAW_LAYOUTS_KEY = 'raw-layouts';
const KEEP_PLANE_RANGE_KEY = 'keep-plane-range';
const POINT_CLOUD_URL = 'https://3d.f-kleinicke.de/';
const POINT_CLOUD_ORIGIN = new URL(POINT_CLOUD_URL).origin;
/** Files whose first bytes the page wants beside them, to read the rest plane by plane. */
const HEADER_FIRST = /\.(?:nii|npy|nrrd|mha|mrcs?|ccp4|safetensors|pth?|mat)$/i;
const SUPPORTED_FORMATS_TOOLTIP = 'TIFF/OME-TIFF, EXR, PFM, Sintel DPT, NPY/NPZ, NIfTI, NRRD, MetaImage (.mha), MRC, safetensors, PyTorch (.pt), MATLAB (.mat), PNG, JPEG, WebP, AVIF, HEIC (needs an HEVC decoder on the computer), camera raw (DNG, CR2, CR3, NEF, ARW, RAF and others), HDR, JPEG XL, JPEG XR, JPEG 2000, SGI RGB, TGA, BMP, ICO, PPM/PGM/PBM/PAM, FITS, DICOM, NetCDF, CZI, ND2, LIF, SDT, ORA, KRA, PSD/PSB, XCF, and Affinity Photo';
// The JetBrains host injects its session state into the page: each editor runs
// on its own loopback origin, so localStorage would start empty every time.
const ideInitialState: { document?: any; formats?: Record<string, ViewerSettings> } | null =
  embeddedIde ? ((window as any).__scientificIdeState || {}) : null;
const formatSettings = new Map<string, ViewerSettings>(
  Object.entries(ideInitialState?.formats || {}).filter(([, value]) => value && typeof value === 'object'),
);
const ideSaveTimers = new Map<'document' | 'formats', number>();

/** Saves to the JetBrains session (debounced); the website keeps its own storage. */
function saveIdeState(target: 'document' | 'formats'): void {
  if (!embeddedIde) return;
  window.clearTimeout(ideSaveTimers.get(target));
  ideSaveTimers.set(target, window.setTimeout(() => flushIdeState(target), 250));
}

function flushIdeState(target: 'document' | 'formats', keepalive = false): void {
  ideSaveTimers.delete(target);
  let body: string;
  if (target === 'document') {
    body = JSON.stringify(state || {});
  } else {
    // Settings are per format; the file-specific source fields are not.
    const formats: Record<string, ViewerSettings> = {};
    for (const [format, settings] of formatSettings) {
      if (!format) continue;
      const { resourceUri: _resourceUri, src: _src, ...shared } = settings;
      formats[format] = shared;
    }
    body = JSON.stringify(formats);
  }
  void fetch(`../state/${target}`, { method: 'PUT', body, keepalive }).catch(() => undefined);
}

if (embeddedIde) {
  window.addEventListener('pagehide', () => {
    for (const target of [...ideSaveTimers.keys()]) {
      window.clearTimeout(ideSaveTimers.get(target));
      flushIdeState(target, true);
    }
  });
}
let files: BrowserFileEntry[] = [];
let urlHistory = normalizeUrlHistory(readJson(STORAGE_URL_HISTORY));
const urlHistoryCursor = new UrlHistoryCursor(urlHistory);
let fileIndex = 0;
let showingOverview = true;
let currentFormat = '';
let copiedPosition: any = null;
let state: any = (ideInitialState ? ideInitialState.document : comparePane ? null : readJson(STORAGE_STATE)) || {};
/** The image chosen with "Select for compare", kept until its tab closes. */
let compareBase: BrowserFileEntry | null = null;
let showScaleBar = true;
let showColorBar = false;
let showPatientSides = true;
let currentSettings = baseSettings();
let pendingImportKind: 'imagej' | 'sidecar' = 'sidecar';
let dragDepth = 0;
let currentSize = '';
let currentPixel = '';
let currentZoom: number | 'fit' = 'fit';
let currentFormatInfo: any = null;
let currentStats: { min: number; max: number; label?: string } | null = null;
/** Set while Auto mode measures the image for a range centered on zero. */
let centerWhenMeasured = false;
let currentDataset: BrowserDatasetManifest | null = null;
let currentDatasetSeries = 0;
let currentDatasetCoordinates: Record<string, number> = {};
let layersActive = false;
const loadingLog: string[] = [];
let loadingLogArmed = false;
type ControlPopoverKind = 'normalization' | 'gamma' | 'exposure' | 'zoom' | 'colormap' | 'decodeColormap' | 'export';
type ExportOption = { format: string; colorBar?: boolean; compatible: boolean; label?: string; description?: string; detail?: string };
/** What the viewer offered for the export popover. */
let pendingExportOptions: ExportOption[] = [];
let activeControlPopover: ControlPopoverKind | null = null;

function baseSettings(): ViewerSettings {
  return {
    ...defaultDisplaySettings(''),
    nanColor: 'black',
    colorPickerShowModified: false,
    showScaleBar,
    showColorBar,
    showPatientSides,
    scrollToZoom: readScrollToZoom(),
    netcdfNorthUp: readNetcdfNorthUp(),
    keepPlaneRange: readKeepPlaneRange(),
    gpuAcceleration: true,
    plyVisualizerInstalled: true,
    extensionVersion: 'web-1',
    vscodeVersion: 'browser',
    surfaceMode: 'editor',
  };
}

/** The extension's `tiffVisualizer.scrollToZoom` preference, kept in this browser. */
function readScrollToZoom(): boolean {
  // On the website and in JetBrains plain scrolling zooms until the user turns
  // it off under More; VS Code keeps its own default (off).
  try { return localStorage.getItem(STORAGE_SCROLL_TO_ZOOM) !== 'false'; } catch { return true; }
}

/** The extension's `tiffVisualizer.netcdfNorthUp` preference, on unless turned off here. */
function readNetcdfNorthUp(): boolean {
  // JetBrains editors keep it with the NetCDF display settings of the IDE session.
  if (embeddedIde) return formatSettings.get('netcdf')?.netcdfNorthUp !== false;
  try { return localStorage.getItem(STORAGE_NETCDF_NORTH_UP) !== 'false'; } catch { return true; }
}

/** The extension's `tiffVisualizer.keepPlaneRange` preference, off unless turned on here. */
function readKeepPlaneRange(): boolean {
  // JetBrains editors keep it with the settings of the IDE session.
  if (embeddedIde) return formatSettings.get(KEEP_PLANE_RANGE_KEY)?.keepPlaneRange === true;
  try { return localStorage.getItem(STORAGE_KEEP_PLANE_RANGE) === 'true'; } catch { return false; }
}

/** How files without a header were described before. */
function readRawLayouts(): RememberedLayout[] {
  // JetBrains editors keep it with the settings of the IDE session.
  return readRememberedLayouts(embeddedIde ? formatSettings.get(RAW_LAYOUTS_KEY)?.rawLayouts : readJson(STORAGE_RAW_LAYOUTS));
}

function saveRawLayouts(layouts: RememberedLayout[]): void {
  if (embeddedIde) {
    formatSettings.set(RAW_LAYOUTS_KEY, { ...baseSettings(), rawLayouts: layouts });
    saveIdeState('formats');
  } else {
    try { localStorage.setItem(STORAGE_RAW_LAYOUTS, JSON.stringify(layouts)); } catch { /* storage unavailable */ }
  }
}

function defaultsForFormat(format: string): ViewerSettings {
  return { ...baseSettings(), ...defaultDisplaySettings(format) };
}

function readJson(key: string): any {
  try {
    const value = localStorage.getItem(key);
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

function saveUrlHistory(url: string): void {
  urlHistory = rememberUrl(urlHistory, url);
  urlHistoryCursor.setHistory(urlHistory);
  try { localStorage.setItem(STORAGE_URL_HISTORY, JSON.stringify(urlHistory)); } catch { /* storage unavailable */ }
}

function installUrlHistoryNavigation(input: HTMLInputElement): void {
  input.addEventListener('keydown', event => {
    const value = event.key === 'ArrowUp'
      ? urlHistoryCursor.previous(input.value)
      : event.key === 'ArrowDown'
        ? urlHistoryCursor.next()
        : null;
    if (value === null) { return; }
    event.preventDefault();
    input.value = value;
    input.setSelectionRange(value.length, value.length);
  });
  input.addEventListener('input', () => urlHistoryCursor.reset());
}

function sendToViewer(message: HostToViewerMessage): void {
  window.postMessage(message, window.location.origin);
}

function showToast(message: string): void {
  const region = document.getElementById('web-toast-region');
  if (!region || !message) return;
  const toast = document.createElement('div');
  toast.className = 'web-toast';
  toast.textContent = message;
  region.appendChild(toast);
  // Long messages (what went wrong and what to do) need longer than a status line.
  window.setTimeout(() => toast.remove(), Math.max(4200, message.length * 70));
}

/** A 0-byte file has nothing to decode; say which one instead of opening an error tab. */
function emptyFilesMessage(names: string[]): string {
  if (names.length === 1) return `${names[0]} is empty (0 bytes), so there is nothing to display.`;
  const listed = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  return `${names.length} files are empty (0 bytes) and were skipped: ${listed}.`;
}

function renderLoadingLog(): void {
  const output = document.getElementById('web-log-output');
  if (!output) return;
  if (loadingLog.length === 0) {
    output.replaceChildren(Object.assign(document.createElement('span'), {
      className: 'web-log-empty',
      textContent: 'Open an image to record its loading times.',
    }));
    return;
  }
  output.textContent = loadingLog.join('\n');
  output.scrollTop = output.scrollHeight;
}

function appendLoadingLog(message: unknown): void {
  const line = String(message || '').trim();
  if (!line) return;
  loadingLog.push(line);
  renderLoadingLog();
}

function setLoadingLogOpen(open: boolean): void {
  const panel = document.getElementById('web-log-panel') as HTMLElement | null;
  if (!panel) return;
  panel.hidden = !open;
  if (open) {
    renderLoadingLog();
    panel.querySelector<HTMLElement>('.web-log-close')?.focus();
  }
}

function formatOpenedImageLine(value: any): string | null {
  const entry = files[fileIndex];
  if (!entry || !value) return null;
  const width = Number(value.width);
  const height = Number(value.height);
  const channels = Number(value.samplesPerPixel ?? value.channels);
  const bits = Number(value.bitsPerSample);
  const dimensions = Number.isFinite(channels) && channels > 0
    ? `${channels}x${width}x${height}`
    : `${width}x${height}`;
  const bitDepth = Number.isFinite(bits) ? `${bits}-bit` : 'unknown bit depth';
  const sourceSize = entry.size === null ? 'remote' : formatLogBytes(entry.size);
  return `📂 Opened 1: ${entry.name} (${dimensions}, ${bitDepth}, ${sourceSize})`;
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 ** 3) return `${(size / 1024 ** 2).toFixed(1)} MB`;
  return `${(size / 1024 ** 3).toFixed(2)} GB`;
}

function formatLogBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(2)} KB`;
  return `${(size / 1024 ** 2).toFixed(2)} MB`;
}

function normalizationLabel(): string {
  const normalization = currentSettings.normalization;
  if (normalization.autoNormalize) {
    return currentStats ? `${currentStats.label || 'Auto-Norm'}: ${formatRange(currentStats.min, currentStats.max)}` : 'Auto-Norm';
  }
  if (normalization.gammaMode) return 'Gamma-Norm';
  return `Norm: ${formatRange(normalization.min, normalization.max)}`;
}

function syncReadout(): void {
  const size = document.getElementById('web-status-size');
  const readout = currentPixel || currentSize || '—';
  if (size && size.textContent !== readout) size.textContent = readout;
}

function syncStatusBar(): void {
  const bytes = document.getElementById('web-status-bytes');
  const zoom = document.getElementById('web-status-zoom');
  const normalization = document.getElementById('web-status-normalization');
  const gamma = document.getElementById('web-status-gamma');
  const exposure = document.getElementById('web-status-exposure');
  const layers = document.getElementById('web-status-layers');
  const pointCloud = document.querySelector('[data-web-point-cloud]') as HTMLButtonElement | null;
  syncReadout();
  if (bytes) {
    const entry = files[fileIndex];
    bytes.textContent = entry ? (entry.size === null ? entry.formatHint === 'zarr' ? 'Folder' : 'Remote' : formatBytes(entry.size)) : '—';
  }
  if (zoom) zoom.textContent = currentZoom === 'fit' ? 'Whole Image' : `${Math.round(currentZoom * 100)}%`;
  if (normalization) {
    normalization.textContent = normalizationLabel();
    const mode = currentSettings.normalization.autoNormalize ? currentStats?.label && currentStats.label !== 'Full range'
        ? `Auto-normalize: the range "${currentStats.label}" fills the display range` : 'Auto-normalize: the image minimum and maximum fill the display range'
      : currentSettings.normalization.gammaMode ? 'Gamma and exposure mode: the complete sample range is displayed'
      : 'Manual display range';
    normalization.title = `${mode}. Click to change normalization settings.`;
  }
  if (gamma) {
    gamma.textContent = `γ: ${currentSettings.gamma.in.toFixed(1)}→${currentSettings.gamma.out.toFixed(1)}`;
    gamma.hidden = !currentSettings.normalization.gammaMode;
  }
  if (exposure) {
    const value = currentSettings.brightness.offset;
    exposure.textContent = `Exposure: ${value >= 0 ? '+' : ''}${value.toFixed(1)} EV`;
    exposure.hidden = !currentSettings.normalization.gammaMode;
  }
  if (layers) layers.setAttribute('aria-pressed', String(layersActive));
  if (pointCloud) {
    pointCloud.hidden = !files[fileIndex] || !POINT_CLOUD_FORMATS.includes(currentFormatInfo?.formatType || '');
  }
  document.body.classList.toggle('web-image-zoomed', currentZoom !== 'fit');
  notifyEmbeddedImageHost();
}

async function openCurrentAsPointCloud(): Promise<void> {
  const entry = files[fileIndex];
  if (!entry || !POINT_CLOUD_FORMATS.includes(currentFormatInfo?.formatType || '')) {
    showToast('This image format cannot be opened as a point cloud.');
    return;
  }

  // Keep this call synchronous with the click so Safari does not classify the
  // new viewer tab as an unsolicited popup.
  const target = window.open(POINT_CLOUD_URL, '_blank');
  if (!target) {
    showToast('Allow pop-ups for this site to open the 3D viewer.');
    return;
  }

  showToast('Opening this image in the 3D viewer…');
  const handoffId = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const dataPromise = entry.file
    ? entry.file.arrayBuffer()
    : fetch(entry.url, { mode: 'cors', redirect: 'follow' }).then(async response => {
      if (!response.ok) throw new Error(`the server answered ${response.status} ${response.statusText}`);
      return response.arrayBuffer();
    });
  let settled = false;

  const finish = () => {
    settled = true;
    window.clearInterval(probeTimer);
    window.clearTimeout(timeoutTimer);
    window.removeEventListener('message', receiveReady);
  };
  const receiveReady = async (event: MessageEvent) => {
    if (
      settled || event.origin !== POINT_CLOUD_ORIGIN || event.source !== target ||
      event.data?.type !== 'scientific-image-viewer-ready' || event.data?.id !== handoffId
    ) return;
    finish();
    try {
      const data = await dataPromise;
      target.postMessage({
        type: 'scientific-image-depth',
        id: handoffId,
        fileName: entry.name,
        data,
      }, POINT_CLOUD_ORIGIN, [data]);
    } catch (error) {
      target.close();
      showToast(`Could not open the 3D viewer: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  window.addEventListener('message', receiveReady);
  const sendProbe = () => {
    if (target.closed) {
      finish();
      return;
    }
    target.postMessage({ type: 'scientific-image-handoff-probe', id: handoffId }, POINT_CLOUD_ORIGIN);
  };
  const probeTimer = window.setInterval(sendProbe, 250);
  const timeoutTimer = window.setTimeout(() => {
    if (settled) return;
    finish();
    showToast('The 3D viewer opened, but the automatic image handoff timed out.');
  }, 15000);
  sendProbe();
}

/** Name the file on screen in the settings: in a dataset, that of the shown plane. */
function nameShownSource(): void {
  const plane = currentDataset && findDatasetPlane(currentDataset, currentDatasetSeries, currentDatasetCoordinates)?.plane;
  const entry = files[fileIndex];
  if (plane) {
    currentSettings.resourceUri = plane.resourceUri;
    currentSettings.src = plane.src;
  } else if (entry) {
    currentSettings.resourceUri = entry.resourceUri;
    currentSettings.src = entry.url;
  }
}

// A global preference can arrive after the next tab opens. Send only the
// changed preference so its reply cannot reload the previous file.
function sendCurrentSettings(reason: string, update: Partial<ViewerSettings> = currentSettings): void {
  nameShownSource();
  formatSettings.set(currentFormat, structuredClone(currentSettings));
  saveIdeState('formats');
  sendToViewer({ type: 'updateSettings', settings: update, reason });
  syncStatusBar();
}

let controlForm: ReturnType<typeof mount> | null = null;
/** `returnFocus` is for closes made from the keyboard or the form, so the next Tab continues from the status entry. */
function closeControlPopover(returnFocus = false): void {
  const popover = document.getElementById('web-control-popover');
  const opener = returnFocus && activeControlPopover && popover?.contains(document.activeElement)
    ? document.querySelector<HTMLElement>(`[data-status-action="${activeControlPopover}"]`) : null;
  if (controlForm) { void unmount(controlForm); controlForm = null; }
  if (popover) popover.hidden = true;
  activeControlPopover = null;
  opener?.focus({ preventScroll: true });
}

function centerRangeOnZero(range: { min: number; max: number }): void {
  const span = Math.max(Math.abs(range.min), Math.abs(range.max));
  currentSettings.normalization = { min: -span, max: span, autoNormalize: false, gammaMode: false };
  sendCurrentSettings('browser-normalization');
}

function openControlPopover(kind: ControlPopoverKind): void {
  const popover = document.getElementById('web-control-popover') as HTMLElement | null;
  const title = document.getElementById('web-control-title');
  const content = document.getElementById('web-control-content');
  if (!popover || !title || !content) return;
  if (!popover.hidden && activeControlPopover === kind) {
    closeControlPopover();
    return;
  }
  activeControlPopover = kind;
  if (controlForm) void unmount(controlForm);
  let submit: (event: SubmitEvent) => void;
  const isSingleChannelInteger = (currentFormatInfo?.samplesPerPixel ?? 1) === 1 && currentFormatInfo?.sampleFormat !== 3;

  // In these two modes a range is in converted units, not the image's own values.
  const convertedValues = currentSettings.normalizedFloatMode || currentSettings.rgbAs24BitGrayscale;
  const imageRange = currentStats && currentStats.min < currentStats.max && !convertedValues ? { ...currentStats } : null;
  const canCenterOnZero = !convertedValues && (imageRange
    ? imageRange.min < 0 && imageRange.max > 0
    : currentFormatInfo?.sampleFormat === 2 || currentFormatInfo?.sampleFormat === 3);

  if (kind === 'normalization') {
    title.textContent = 'Image normalization';
    submit = event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget as HTMLFormElement);
      const selectedMode = String(data.get('mode') || 'auto');
      const minimum = Number(data.get('minimum'));
      const maximum = Number(data.get('maximum'));
      if (selectedMode === 'manual' && (!Number.isFinite(minimum) || !Number.isFinite(maximum) || maximum <= minimum)) {
        showToast('The maximum display value must be greater than the minimum.');
        return;
      }
      centerWhenMeasured = false;
      if (selectedMode === 'robust') {
        sendToViewer({ type: 'requestRobustRange' });
        closeControlPopover(true);
        return;
      }
      if (selectedMode === 'centered') {
        if (isSingleChannelInteger) currentSettings.normalizedFloatMode = false;
        if (imageRange) centerRangeOnZero(imageRange);
        else {
          // The image's own range is only measured for Auto mode.
          centerWhenMeasured = true;
          setDisplayMode(currentSettings, 'auto');
          sendCurrentSettings('browser-normalization');
        }
        closeControlPopover(true);
        return;
      }
      currentSettings.normalization = {
        min: selectedMode === 'manual' ? minimum : currentSettings.normalization.min,
        max: selectedMode === 'manual' ? maximum : currentSettings.normalization.max,
        autoNormalize: selectedMode === 'auto',
        gammaMode: selectedMode === 'gamma',
      };
      if (isSingleChannelInteger) currentSettings.normalizedFloatMode = data.get('normalizedFloat') === 'on';
      const range = data.get('autoRange');
      if (selectedMode === 'auto' && range) sendToViewer({ type: 'setAutoRange', label: String(range) });
      sendCurrentSettings('browser-normalization');
      closeControlPopover(true);
    };
  } else if (kind === 'gamma') {
    title.textContent = 'Gamma correction';
    submit = event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget as HTMLFormElement);
      const gammaIn = Number(data.get('gammaIn'));
      const gammaOut = Number(data.get('gammaOut'));
      if (!(gammaIn > 0) || !(gammaOut > 0)) { showToast('Gamma values must be greater than zero.'); return; }
      currentSettings.gamma = { in: gammaIn, out: gammaOut };
      setDisplayMode(currentSettings, 'gamma');
      sendCurrentSettings('browser-gamma');
      closeControlPopover(true);
    };
  } else if (kind === 'exposure') {
    title.textContent = 'Exposure';
    submit = event => {
      event.preventDefault();
      const exposure = Number(new FormData(event.currentTarget as HTMLFormElement).get('exposure'));
      if (!Number.isFinite(exposure)) { showToast('Enter a valid exposure value.'); return; }
      currentSettings.brightness = { offset: exposure };
      setDisplayMode(currentSettings, 'gamma');
      sendCurrentSettings('browser-exposure');
      closeControlPopover(true);
    };
  } else if (kind === 'colormap') {
    title.textContent = 'Apply colormap';
    submit = event => {
      event.preventDefault();
      const colormap = String(new FormData(event.currentTarget as HTMLFormElement).get('colormap') || 'none');
      currentSettings.displayColormap = colormap;
      sendToViewer({ type: 'setDisplayColormap', colormap });
      closeControlPopover(true);
    };
  } else if (kind === 'decodeColormap') {
    title.textContent = 'Decode colormap to values';
    submit = event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget as HTMLFormElement);
      const min = Number(data.get('minimum'));
      const max = Number(data.get('maximum'));
      if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
        showToast('The value at the end must be greater than the value at the start.');
        return;
      }
      sendToViewer({ type: 'convertColormapToFloat', colormap: String(data.get('colormap') || 'viridis'), min, max,
        logarithmic: data.get('logarithmic') === 'on', inverted: data.get('inverted') === 'on' });
      closeControlPopover(true);
    };
  } else if (kind === 'export') {
    title.textContent = 'Export current view';
    submit = event => {
      event.preventDefault();
      const option = pendingExportOptions[Number(new FormData(event.currentTarget as HTMLFormElement).get('format'))];
      if (!option?.compatible) { showToast('Choose a format to export.'); return; }
      sendToViewer({ type: 'exportLayerDocument', format: option.format, colorBar: !!option.colorBar });
      closeControlPopover(true);
    };
  } else {
    title.textContent = 'Zoom';
    submit = event => {
      event.preventDefault();
      const raw = String(new FormData(event.currentTarget as HTMLFormElement).get('scale') || 'fit');
      sendToViewer({ type: 'setScale', scale: raw === 'fit' ? 'fit' : Number(raw) });
      closeControlPopover(true);
    };
  }
  controlForm = flushSync(() => mount(DisplayForm, { target: content, props: { kind, settings: structuredClone(currentSettings), zoom: currentZoom, isSingleChannelInteger, imageRange, canCenterOnZero, canSkipOutliers: !convertedValues, submit,
    autoRanges: offeredRanges(currentFormatInfo, currentStats), autoRange: currentStats?.label,
    colormaps: kind === 'colormap' ? DISPLAY_COLORMAPS : COLORMAPS,
    activeColormap: currentSettings.displayColormap && currentSettings.displayColormap !== 'none' ? currentSettings.displayColormap : 'viridis',
    exportOptions: pendingExportOptions, exportChoice: preferredExport(pendingExportOptions),
    step: (direction: 'zoomIn' | 'zoomOut') => sendToViewer({ type: direction }) } }));
  popover.hidden = false;
  (content.querySelector('input, select') as HTMLElement | null)?.focus();
}

/** The IDE asks where to save; downloads in its embedded browser depend on the IDE version and platform. */
function exportToIde(fileName: string, bytes: Uint8Array): void {
  void fetch(`../export?name=${encodeURIComponent(fileName)}`, { method: 'PUT', body: bytes.slice() })
    .then(response => { if (!response.ok) throw new Error(`status ${response.status}`); })
    .catch(error => showToast(`Could not export ${fileName}: ${error instanceof Error ? error.message : error}`));
}

function downloadBytes(fileName: string, bytes: Uint8Array, type = 'application/octet-stream'): void {
  if (embeddedIde) { exportToIde(fileName, bytes); return; }
  const payload = bytes.slice().buffer as ArrayBuffer;
  const url = URL.createObjectURL(new Blob([payload], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "scan.tif" exports as "scan-export.png", so several exports stay tellable apart in Downloads. */
function exportFileName(sourceName: string | undefined, format: unknown): string {
  const stem = (sourceName || '').split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '').trim();
  return `${stem || 'scientific-image'}-export.${typeof format === 'string' && format ? format : 'bin'}`;
}

function bytesFromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function collectionState() {
  // Website files are navigated exclusively through the toolbar tabs. Keeping
  // the shared viewer collection at one item prevents its arrow-key handler
  // from switching website tabs.
  return { totalImages: files.length > 0 ? 1 : 0, currentIndex: 0, show: false };
}

function updateCollectionOverlay(): void {
  sendToViewer({ type: 'updateImageCollectionOverlay', data: collectionState() });
}

function updateTabScrollControls(): void {
  const tabList = document.getElementById('web-image-tabs');
  const previous = document.getElementById('web-image-tabs-previous') as HTMLButtonElement | null;
  const next = document.getElementById('web-image-tabs-next') as HTMLButtonElement | null;
  if (!tabList || !previous || !next) return;
  const overflowing = tabList.scrollWidth > tabList.clientWidth + 1;
  previous.hidden = !overflowing;
  next.hidden = !overflowing;
  previous.disabled = !overflowing || tabList.scrollLeft <= 1;
  next.disabled = !overflowing || tabList.scrollLeft + tabList.clientWidth >= tabList.scrollWidth - 1;
}

const tabTarget = document.getElementById('web-image-tabs');
const tabsView = tabTarget ? mountView(ImageTabs, { entries: [] as { name: string; title: string }[], index: 0, overview: true,
  select: (index: number) => { if (showingOverview || index !== fileIndex) switchTo(index); },
  close: (index: number) => closeImageAt(index, true),
}, tabTarget) : null;
function renderImageTabs(): void {
  const tabList = document.getElementById('web-image-tabs');
  const tabShell = document.getElementById('web-image-tabs-shell');
  if (!tabList || !tabShell) return;
  tabShell.hidden = files.length === 0;
  tabsView?.update({ entries: files.map(entry => ({ name: entry.name, title: entry.size === null ? `${entry.name} · remote` : `${entry.name} · ${formatBytes(entry.size)}` })),
    index: fileIndex, overview: showingOverview,
    select: index => { if (showingOverview || index !== fileIndex) switchTo(index); },
    close: index => closeImageAt(index, true),
  });
  tabList.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  window.requestAnimationFrame(updateTabScrollControls);
}

function closeImageAt(index: number, restoreFocus = false): void {
  if (index < 0 || index >= files.length) return;
  const closingActiveImage = index === fileIndex;
  const [removed] = files.splice(index, 1);
  if (removed.ownsObjectUrl) { URL.revokeObjectURL(removed.url); }
  releaseZarrFiles(removed.url);
  for (const url of removed.datasetUrls || []) { if (url !== removed.url) URL.revokeObjectURL(url); }
  if (files.length === 0) {
    fileIndex = 0;
    showOverview();
    return;
  }
  if (index < fileIndex) fileIndex--;
  if (showingOverview) {
    fileIndex = Math.min(fileIndex, files.length - 1);
    renderImageTabs();
  } else if (closingActiveImage) {
    switchTo(Math.min(index, files.length - 1));
  } else {
    renderImageTabs();
    updateCollectionOverlay();
    syncStatusBar();
  }
  if (restoreFocus) {
    document.querySelector<HTMLElement>('.web-image-tab-select[aria-selected="true"]')?.focus();
  }
}

function showOverview(): void {
  showingOverview = true;
  currentDataset = null;
  currentDatasetCoordinates = {};
  currentFormatInfo = null;
  currentStats = null;
  currentSize = '';
  currentPixel = '';
  currentZoom = 'fit';
  closeControlPopover();
  document.body.classList.remove('web-has-image', 'web-image-zoomed');
  updateSourceUrl();
  sendToViewer({ type: 'setDataset', manifest: null, seriesIndex: 0, coordinates: {} });
  sendToViewer({ type: 'clearImage' });
  renderImageTabs();
  updateCollectionOverlay();
  syncStatusBar();
}

// Native PNG/JPEG and browser image paths decide whether to defer pixel
// readback before sending formatInfo. Use this file's policy at that point.
function nativeDisplaySettings(hint?: string) {
  if (!hint || !['png', 'jpg', 'webp', 'avif', 'heic', 'bmp', 'ico'].includes(hint)) return undefined;
  const { normalization, gamma, brightness, rgbAs24BitGrayscale, scale24BitFactor, normalizedFloatMode, displayColormap } =
    formatSettings.get(hint) || defaultsForFormat(hint);
  return { normalization, gamma, brightness, rgbAs24BitGrayscale, scale24BitFactor, normalizedFloatMode,
    displayColormap: displayColormap ?? 'none' };
}

function switchTo(index: number, preserveDataset = false, resetView = false): void {
  if (files.length === 0) return;
  resetView ||= showingOverview;
  showingOverview = false;
  fileIndex = (index + files.length) % files.length;
  const entry = files[fileIndex];
  // Compile alongside the first local TIFF's lazy module imports. Embedded
  // editors already started this work while reading the selected file.
  if (entry.file && entry.file.size < STREAMED_TIFF_MIN_BYTES && entry.formatHint === 'tiff') void sharedTiffModule();
  updateSourceUrl(entry.sourceUrl);
  if (!preserveDataset && currentDataset) {
    currentDataset = null;
    currentDatasetCoordinates = {};
    sendToViewer({ type: 'setDataset', manifest: null, seriesIndex: 0, coordinates: {} });
  }
  document.body.classList.add('web-has-image');
  renderImageTabs();
  sendToViewer({
    type: 'switchToImage',
    uri: entry.url,
    resourceUri: entry.resourceUri,
    file: entry.file,
    sourceETag: entry.sourceETag,
    sourceHeader: entry.remoteProbe?.bytes ?? entry.sourceHeader,
    rangedNpy: isNpyStack(entry.sourceHeader, entry.size || 0),
    sourceSize: entry.remoteProbe?.size ?? entry.size ?? undefined,
    rawLayouts: readRawLayouts(),
    npyStats: /\.npy$/i.test(entry.name) ? numpyRangeModes(format => formatSettings.get(format) || defaultsForFormat(format)) : undefined,
    initialDisplay: nativeDisplaySettings(entry.formatHint),
    zoomState: resetView ? { scale: 'fit', x: 0, y: 0 } : undefined,
    loadStartTime: Date.now(),
    collection: collectionState(),
    formatHint: entry.formatHint,
  });
  // The range belongs to this open only. Switching back must see a new revision.
  delete entry.remoteProbe;
  if (entry.dataset && !preserveDataset) {
    // A DICOM folder tab: its series navigation applies to the plane just requested.
    const first = entry.dataset.initialSeriesIndex || 0;
    setDataset(entry.dataset, first, { ...entry.dataset.series[first]?.planes[0]?.coordinates });
  }
  updateCollectionOverlay();
  syncStatusBar();
}

function updateSourceUrl(source?: string): void {
  const url = new URL(window.location.href);
  // A redundant history write triggers same-document navigation while the
  // viewer is importing its decoder. Also preserve unrelated query encoding.
  const current = url.searchParams.getAll('source');
  if (!url.searchParams.has('url') && (source ? current.length === 1 && current[0] === source : !current.length)) return;
  url.searchParams.delete('url');
  if (source) url.searchParams.set('source', source);
  else url.searchParams.delete('source');
  window.history.replaceState(window.history.state, '', url);
}

async function openFiles(selected: File[], sourceUrl?: string): Promise<void> {
  const nextFiles = selected.filter(file => file.size > 0);
  const emptyNames = selected.filter(file => file.size === 0).map(file => file.name);
  if (emptyNames.length > 0) showToast(emptyFilesMessage(emptyNames));
  if (nextFiles.length === 0) {
    if (emptyNames.length === 0) showToast('No files were selected.');
    return;
  }
  // A LAS X project opens as one dataset; the files it consists of come after it.
  nextFiles.sort((a, b) => Number(/\.xlef$/i.test(b.name)) - Number(/\.xlef$/i.test(a.name)));
  const detected = await Promise.all(nextFiles.map(async file => {
    try {
      const prefix = new Uint8Array(await file.slice(0, IMAGE_HEADER_PROBE_BYTES).arrayBuffer());
      const format = sniffImageFormat(prefix, file.name);
      const name = sourceUrl && format ? filenameForDetectedFormat(file.name, format) : file.name;
      return { hint: format?.hint, name, header: HEADER_FIRST.test(name) ? prefix : pngNeedsWorker(prefix) ? prefix.slice(0, 29) : undefined };
    } catch { return undefined; }
  }));
  openEntries(nextFiles.map((file, index) => ({
    file,
    name: detected[index]?.name ?? file.name,
    size: file.size,
    url: URL.createObjectURL(file),
    resourceUri: detected[index]?.name ?? file.name,
    sourceUrl,
    ownsObjectUrl: true,
    formatHint: detected[index]?.hint,
    sourceHeader: detected[index]?.header,
  })));
}

/** The web file picker, range-backed URLs and embedded hosts share one open operation. */
function openEntries(entries: BrowserFileEntry[]): void {
  if (currentDataset) sendToViewer({ type: 'setDataset', manifest: null, seriesIndex: 0, coordinates: {} });
  const firstNewIndex = files.length;
  files.push(...entries);
  currentDataset = null;
  currentDatasetCoordinates = {};
  currentFormatInfo = null;
  currentStats = null;
  currentSize = '';
  currentPixel = '';
  switchTo(firstNewIndex, false, true);
}

/** Only the IDE server's selected file is addressable. Keep its private URL
 * out of history and use the local decoder, including for non-COG TIFFs. */
async function openSelectedFile(): Promise<void> {
  if (new URLSearchParams(location.search).has('folder')) { await openSelectedFolder(); return; }
  // The header and decoder can load while the viewer starts, but the selection
  // is a window message: posted before the viewer's module graph has installed
  // its listener, it is lost and the view stays empty. DOMContentLoaded is not
  // enough, since the viewer's chunks are still loading then.
  const ready = viewerListening;
  const url = new URL('../source', location.href).href;
  const [header, filename] = await Promise.all([
    fetch(url, { headers: { Range: `bytes=0-${IMAGE_HEADER_PROBE_BYTES - 1}` }, redirect: 'error' }),
    fetch('../filename', { redirect: 'error' }),
  ]);
  if (header.status === 416) throw new Error('The selected file is empty or unavailable.');
  const range = /^bytes 0-(\d+)\/(\d+)$/.exec(header.headers.get('Content-Range') || '');
  if (!filename.ok || header.status !== 206 || !range) {
    await header.body?.cancel();
    throw new Error('Could not read the selected file header.');
  }
  const size = Number(range[2]);
  const [name, bytes] = await Promise.all([filename.text(), header.arrayBuffer()]);
  if (!name || !Number.isSafeInteger(size) || size <= 0 ||
      bytes.byteLength !== Math.min(size, IMAGE_HEADER_PROBE_BYTES) || Number(range[1]) !== bytes.byteLength - 1) {
    throw new Error('Incomplete file header.');
  }
  // A file no decoder knows was opened on request: ask for its layout.
  const formatHint = sniffImageFormat(new Uint8Array(bytes), name)?.hint ?? (resolveFormat(name) ? undefined : 'raw');
  const sourceETag = header.headers.get('ETag') ?? undefined;
  const precisePng = formatHint === 'png' && pngNeedsWorker(new Uint8Array(bytes));
  if (precisePng) { void sharedTiffModule(); }
  if (formatHint === 'tiff') {
    void sharedTiffModule();
    // A large file of several images opens from its directories and the one on
    // screen (`TiffProcessor._openFileRanges`): reading it whole here would
    // hold the file anyway.
    const prefix = new Uint8Array(bytes);
    if (size < STREAMED_TIFF_MIN_BYTES || await countTiffImages((offset, length) => prefix.subarray(offset, offset + length), 1) < 2) {
      startSelectedTiff(url, size, sourceETag);
    }
  } else if (!(formatHint === 'npy' && isNpyStack(new Uint8Array(bytes), size))) {
    // An NPY stack opens one plane at a time by range (`rangedNpy`), so
    // reading it whole here would only hold the file for nothing.
    startSelectedSource(url, size, formatHint, sourceETag);
  }
  await ready;
  openEntries([{ name, size, url, resourceUri: name, ownsObjectUrl: false,
    sourceETag,
    sourceHeader: precisePng || HEADER_FIRST.test(name) ? new Uint8Array(bytes) : undefined,
    formatHint }]);
}

/** The Zarr folder an IDE serves instead of a file. */
async function openSelectedFolder(): Promise<void> {
  const at = (path: string) => new URL(`../${path.split('/').map(encodeURIComponent).join('/')}`, location.href).href;
  const read = async (path: string) => {
    const response = await fetch(at(path), { redirect: 'error' });
    if (response.ok) return response.text();
    if (response.status === 404) return null;
    throw new Error(`${path} could not be read (${response.status}).`);
  };
  const url = at('folder');
  registerZarrFiles(url, new ResourceFiles(url, () => readZarrDocuments({
    text: path => read(`folder/${path}`),
    list: async path => (await read(`entries/${path}`) ?? '').split('\n').filter(Boolean)
      .map(name => ({ name: name.replace(/\/$/, ''), directory: name.endsWith('/') })),
  })));
  const name = await read('filename') || 'Zarr';
  await viewerListening;
  openEntries([{ name: `${name}/`, size: null, url, resourceUri: name, ownsObjectUrl: false, formatHint: 'zarr' }]);
}

/**
 * Open a picked folder as one DICOM dataset, as the extension's "Open Folder
 * as DICOM Dataset" does: read each file's header, group series and order
 * slices with the shared builder, and show the folder as a single tab.
 * Members stay local blob: URLs and decode only when their plane is shown.
 */
/** Paths of files read from a dropped folder; picked folders carry `webkitRelativePath`. */
const droppedPaths = new WeakMap<File, string>();
function folderPath(file: File): string {
  return droppedPaths.get(file) || file.webkitRelativePath || file.name;
}

/** `path` read from the folder of the file at `base`; undefined above the top folder. */
function pathFrom(base: string, path: string): string | undefined {
  const parts = base.split('/').slice(0, -1);
  for (const part of path.split('/')) {
    if (part === '..') { if (!parts.length) return undefined; parts.pop(); }
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

/** The files a dataset names, among the opened ones or, in the IDE, beside the opened one. */
setSiblingLookup((uri, path) => {
  if (embeddedIde) {
    const base = new URL('../sibling/', location.href).href;
    const target = pathFrom(uri.startsWith(base) ? decodeURIComponent(uri.slice(base.length)) : '', path);
    return target && base + target.split('/').map(encodeURIComponent).join('/');
  }
  const from = files.find(entry => entry.url === uri)?.file;
  const lower = (text: string) => text.toLowerCase();
  const target = from && pathFrom(folderPath(from), path);
  const same = files.find(entry => entry.file && target && lower(folderPath(entry.file)) === lower(target));
  // Files picked one by one have names only.
  return (same ?? files.find(entry => entry.file && folderPath(entry.file) === entry.name && lower(entry.name) === lower(path.split('/').pop()!)))?.url;
});

/** Returns false when the folder holds no DICOM images, without reporting it. */
async function openDicomFolder(selected: File[], quietWhenEmpty = false): Promise<boolean> {
  const candidates = selected.filter(file => file.size > 132);
  if (candidates.length === 0) { if (!quietWhenEmpty) showToast('The selected folder contains no files.'); return false; }
  const folderName = folderPath(candidates[0]).split('/')[0] || 'DICOM folder';
  showToast(`Scanning ${candidates.length} files for DICOM images…`);
  const images: (DicomFolderImage & { file: File })[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, candidates.length) }, async () => {
    while (next < candidates.length) {
      const file = candidates[next++];
      try {
        const header = await readDicomImageHeader(file.size, async length =>
          new Uint8Array(await file.slice(0, length).arrayBuffer()));
        const relativePath = folderPath(file);
        if (header?.hasPixelData) images.push({ resourceUri: relativePath, path: relativePath, header, file });
      } catch {
        // Mixed-content folders are expected; other files are ignored.
      }
    }
  }));
  if (images.length === 0 && quietWhenEmpty) return false;
  let manifest;
  try {
    manifest = buildDicomManifest(images, folderName, folderName);
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error));
    return true;
  }
  const urls = new Map(images.map(image => [image.resourceUri, URL.createObjectURL(image.file)]));
  const dataset = withPlaneSources(manifest, resourceUri => urls.get(resourceUri)!);
  const firstPlane = dataset.series[dataset.initialSeriesIndex || 0].planes[0];
  const firstFile = images.find(image => image.resourceUri === firstPlane.resourceUri)!.file;
  files.push({
    name: `${folderName}/`,
    size: images.reduce((total, image) => total + image.file.size, 0),
    file: firstFile,
    url: firstPlane.src,
    resourceUri: firstPlane.resourceUri,
    ownsObjectUrl: true,
    formatHint: 'dicom',
    dataset,
    datasetUrls: [...urls.values()],
  });
  currentFormatInfo = null;
  switchTo(files.length - 1, false, true);
  const planeCount = dataset.series.reduce((total, series) => total + series.planes.length, 0);
  showToast(`Opened ${dataset.series.length} series (${planeCount} planes) from ${folderName}.${skippedFilesNote(manifest)}`);
  return true;
}

/** Open Zarr datasets as tabs, the first one shown. */
function openZarrDatasets(datasets: { name: string, url: string }[]): boolean {
  if (datasets.length === 0) return false;
  openEntries(datasets.map(({ name, url }) => ({ name: `${name}/`, size: null, url, resourceUri: name, ownsObjectUrl: false, formatHint: 'zarr' })));
  return true;
}

/** Every file below the dropped folders, with its path from the dropped folder. */
async function readDroppedFolders(entries: FileSystemDirectoryEntry[], limit = 10_000): Promise<File[]> {
  const files: File[] = [];
  const walk = async (directory: FileSystemDirectoryEntry, prefix: string): Promise<void> => {
    const reader = directory.createReader();
    for (;;) {
      // readEntries returns the listing in batches until it answers empty.
      const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (batch.length === 0) return;
      for (const entry of batch) {
        if (files.length >= limit || entry.name.startsWith('.')) continue;
        const path = `${prefix}/${entry.name}`;
        if (entry.isDirectory) {
          await walk(entry as FileSystemDirectoryEntry, path);
        } else {
          const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
          droppedPaths.set(file, path);
          files.push(file);
        }
      }
    }
  };
  for (const entry of entries) await walk(entry, entry.name);
  return files;
}

/** A dropped folder opens as a DICOM dataset when it holds one, else its images open as tabs. */
async function openDrop(transfer: DataTransfer | null): Promise<void> {
  if (!transfer) return;
  const entries = Array.from(transfer.items || []).map(item => item.webkitGetAsEntry?.() ?? null);
  const folders = entries.filter((entry): entry is FileSystemDirectoryEntry => !!entry?.isDirectory);
  const plainFiles = Array.from(transfer.files).filter((_, index) => !entries[index]?.isDirectory);
  if (folders.length === 0) { await openFiles(plainFiles); return; }
  // A folder that cannot be searched for Zarr metadata is treated like any other.
  const zarrIn = async (itselfOnly: boolean) =>
    (await Promise.all(folders.map(folder => zarrDatasets(droppedFolder(folder), itselfOnly).catch(() => [])))).flat();
  let contents: File[];
  try {
    if (plainFiles.length === 0) {
      // A Zarr folder can hold more files than anyone would want listed.
      const zarr = await zarrIn(true);
      if (zarr.length === folders.length) { openZarrDatasets(zarr); return; }
    }
    contents = await readDroppedFolders(folders);
  } catch {
    showToast('The browser could not read the dropped folder.');
    return;
  }
  if (folders.length === 1 && plainFiles.length === 0 && await openDicomFolder(contents, true)) return;
  // Extensionless names are left out here: inside a folder they are rarely images.
  const images = [...plainFiles, ...contents.filter(file => isFolderImage(file.name))].filter(file =>
    isImageFileName(file.name));
  if (images.length === 0 && openZarrDatasets(await zarrIn(false))) return;
  if (images.length === 0) { showToast('The dropped folder contains no supported images.'); return; }
  await openFiles(images);
}

/** Plain-text summary for the clipboard, like the extension's image information. */
async function copyImageInfo(): Promise<void> {
  const entry = files[fileIndex];
  if (!entry || showingOverview) { showToast('Open an image first.'); return; }
  const info = currentFormatInfo || {};
  const lines = [
    `File: ${entry.name}`,
    info.width && info.height ? `Size: ${info.width} × ${info.height}` : currentSize ? `Size: ${currentSize}` : '',
    info.formatType ? `Format: ${info.formatType}` : '',
    info.samplesPerPixel ? `Channels: ${info.samplesPerPixel}` : '',
    info.bitsPerSample ? `Bits per sample: ${info.bitsPerSample}` : '',
    currentStats ? `${currentStats.label && currentStats.label !== 'Full range' ? `Display range (${currentStats.label})` : 'Value range'}: ${formatNumber(currentStats.min)} to ${formatNumber(currentStats.max)}` : '',
    entry.size !== null ? `File size: ${formatBytes(entry.size)}` : '',
  ].filter(Boolean);
  try {
    await navigator.clipboard.writeText(lines.join('\n'));
    showToast('Image information copied to clipboard.');
  } catch {
    showToast('The browser could not copy the image information.');
  }
}

/** The extension's "Add cells" dialog: the picked table or mask, handed over as bytes. */
async function answerCellBrowse(requestId: number): Promise<void> {
  const file = await new Promise<File | null>(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.parquet,.tif,.tiff,.geotiff,.csv,.tsv';
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
  if (!file) { sendToViewer({ type: 'cellSource', requestId, cancelled: true }); return; }
  try {
    const bytes = await file.arrayBuffer();
    sendToViewer({ type: 'cellSource', requestId, spec: { name: sourceNameFromPath(file.name), kind: 'unknown', path: file.name, found: true, bytes } });
  } catch (error) {
    sendToViewer({ type: 'cellSource', requestId, error: error instanceof Error ? error.message : String(error) });
  }
}

/** An opened file that the shown one names as `path`. */
const linkedEntry = (path: string): number => {
  const url = files[fileIndex] && siblingUrl(files[fileIndex].url, path);
  return url ? files.findIndex(entry => entry.url === url) : -1;
};

/** Say which linked files are there. The website knows only the files it was given, the IDE also those beside them. */
async function findLinkedFiles(resource: string, paths: string[]): Promise<void> {
  const shown = files[fileIndex];
  const found = await Promise.all(paths.map(async path => {
    if (linkedEntry(path) >= 0) return [path, true] as const;
    const url = embeddedIde && shown && linkedFileCandidates(path).length ? siblingUrl(shown.url, path) : undefined;
    const response = url ? await fetch(url, { headers: { Range: 'bytes=0-0' }, redirect: 'error' }).catch((): null => null) : null;
    void response?.body?.cancel();
    return response?.ok ? [path, true] as const : null;
  }));
  sendToViewer({ type: 'linkedFiles', resource, found: Object.fromEntries(found.filter(each => each !== null)) });
}

/** Show a linked file that is open already, or ask for it: a page reads only the files the user picks. */
function openLinkedFile(path: string): void {
  const index = linkedEntry(path);
  if (index >= 0) { switchTo(index); return; }
  const name = path.split(/[\\/]/).pop() || path;
  if (embeddedIde) { showToast(`This links to “${path}”. Open it from the Project view.`); return; }
  showToast(`Choose “${name}” to open the linked file.`);
  const input = document.getElementById('web-file-input') as HTMLInputElement | null;
  if (input) { delete input.dataset.mode; input.click(); }
}

/** What a compare pane needs to open an entry itself, or null when it cannot. */
function compareSource(entry: BrowserFileEntry): { name: string; file?: File; url?: string } | null {
  if (entry.dataset) return null;
  if (entry.file) return { name: entry.name, file: entry.file };
  if (/^https?:/i.test(entry.url)) return { name: entry.name, url: entry.url };
  return null;
}

function selectForCompare(): void {
  const entry = files[fileIndex];
  if (!entry || showingOverview) { showToast('Open an image first.'); return; }
  if (!compareSource(entry)) { showToast('DICOM folders cannot be compared side by side yet.'); return; }
  compareBase = entry;
  showToast(`${entry.name} selected. Open another image and choose “Compare side by side with selected”.`);
}

/**
 * The extension compares by opening two full editors beside each other. The
 * website does the same with two complete viewers framed in this page: each
 * side keeps its own decoding, display settings, inspection and viewport.
 */
function compareWithSelected(): void {
  const current = files[fileIndex];
  if (!compareBase || !files.includes(compareBase)) {
    compareBase = null;
    showToast('Select an image for comparison first.');
    return;
  }
  if (!current || showingOverview || current === compareBase) {
    showToast('Open a different image before comparing with the selected image.');
    return;
  }
  const left = compareSource(current);
  const right = compareSource(compareBase);
  if (!left || !right) { showToast('DICOM folders cannot be compared side by side yet.'); return; }
  openCompare(left, right);
}

function openCompare(...sources: Array<{ name: string; file?: File; url?: string }>): void {
  const view = document.getElementById('web-compare') as HTMLElement | null;
  if (!view) return;
  closeCompare?.();
  const frames = ['left', 'right'].map(side => document.getElementById(`web-compare-${side}`) as HTMLIFrameElement);
  ['left', 'right'].forEach((side, index) => {
    const label = document.getElementById(`web-compare-${side}-name`);
    if (label) label.textContent = sources[index].name;
  });
  view.hidden = false;
  // An iframe's window proxy survives its navigation, so the pane can be keyed now.
  const pending = new Map(frames.map((frame, index) => [frame.contentWindow, sources[index]]));
  const onReady = (event: MessageEvent) => {
    if (event.origin !== location.origin || event.data?.type !== 'scientific-compare-ready') return;
    const source = pending.get(event.source as Window);
    if (!source) return;
    pending.delete(event.source as Window);
    (event.source as Window).postMessage({ type: 'scientific-compare-open', ...source }, location.origin);
    if (pending.size === 0) window.removeEventListener('message', onReady);
  };
  window.addEventListener('message', onReady);
  for (const frame of frames) frame.src = './?pane=compare';
  closeCompare = () => {
    window.removeEventListener('message', onReady);
    for (const frame of frames) frame.src = 'about:blank';
    view.hidden = true;
    closeCompare = null;
  };
}
let closeCompare: (() => void) | null = null;

if (comparePane) {
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.origin !== location.origin) return;
    const message = event.data;
    if (message?.type !== 'scientific-compare-open') return;
    if (message.file instanceof File) void openFiles([message.file]);
    else if (typeof message.url === 'string') void openUrl(message.url);
  });
  document.addEventListener('DOMContentLoaded', () => {
    window.parent.postMessage({ type: 'scientific-compare-ready' }, location.origin);
  });
}

function pickFolder(open: (files: File[]) => void): void {
  const input = document.createElement('input');
  input.type = 'file';
  input.webkitdirectory = true;
  input.addEventListener('change', () => { open(Array.from(input.files || [])); }, { once: true });
  input.click();
}

async function openZarrFolder(selected: File[]): Promise<void> {
  if (!openZarrDatasets(await zarrDatasets(pickedFolder(selected, folderPath)))) {
    showToast('The selected folder holds no Zarr metadata (zarr.json, .zgroup or .zarray).');
  }
}

/**
 * Open an image straight from an https:// link.
 *
 * TIFF stays as a remote URL when its host supports byte ranges, so the shared
 * range-backed path reads metadata, an overview, then visible detail tiles.
 * TIFF hosts returning full responses and decoders for other formats
 * still need one contiguous buffer, so those URLs become a File and follow the
 * same path as a dropped local image.
 *
 * The bytes go from the host to this tab and nowhere else — no server of ours
 * sits in between, which also means a host that refuses cross-origin reads
 * cannot be worked around from here. Say so plainly rather than appearing to
 * fail for no reason.
 */
async function openUrl(rawUrl: string): Promise<void> {
  const trimmed = normalizeRemoteImageUrl(rawUrl);
  const problem = describeRemoteImageUrlProblem(trimmed);
  if (problem) { showToast(problem); return; }
  // Accept what people actually paste: a full link, a bare host and path
  // (which every browser address bar treats as https), or a path on this host.
  const candidate = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('.')
    ? trimmed
    : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate, window.location.href);
  } catch {
    showToast('That does not look like a URL.');
    return;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    showToast('Only http:// and https:// links can be opened.');
    return;
  }

  const encodedName = parsed.pathname.split('/').filter(Boolean).pop() || 'image';
  let name = encodedName;
  try { name = decodeURIComponent(encodedName); } catch { /* retain the server's spelling */ }
  const canonicalUrl = parsed.toString();
  saveUrlHistory(canonicalUrl);
  const visibleInput = document.getElementById('web-url-input') as HTMLInputElement | null;
  if (visibleInput) { visibleInput.value = canonicalUrl; }

  // A link in the address bar can answer before the viewer has started; an
  // image posted to it earlier would be lost and leave the page empty.
  const ready = viewerListening;
  const suffixSaysTiff = /\.(?:tif|tiff|tf2|tf8|btf|geotiff|svs|qptiff|scn|stk|lsm)$/i.test(parsed.pathname);
  let probe: Awaited<ReturnType<typeof probeRemoteImage>> | undefined;
  const probeController = new AbortController();
  const probeTimeout = window.setTimeout(() => probeController.abort(), 5_000);
  try {
    probe = await probeRemoteImage(canonicalUrl, probeController.signal, {
      keepFullResponse: true, rangeBytes: suffixSaysTiff ? HEADER_BLOCK : undefined,
    });
  } catch (error) {
    // A rejected range can still be readable through the normal loader.
    // Other HTTP failures must reach the user before TIFF routing loses the status.
    if (error instanceof ImageHeaderHttpError && error.status !== 416) {
      showToast(`${name}: the server answered ${error.status} ${error.statusText}.`);
      return;
    }
    console.info('[WebHost] Header probe unavailable; using URL suffix', error);
  } finally {
    window.clearTimeout(probeTimeout);
  }

  const detected = probe?.format;
  if (probe?.supportsRanges !== false && (detected?.hint === 'tiff' || (!detected && suffixSaysTiff))) {
    showToast(`Opening ${name}…`);
    await ready;
    openEntries([{
      name,
      size: null,
      url: canonicalUrl,
      resourceUri: canonicalUrl,
      sourceUrl: canonicalUrl,
      ownsObjectUrl: false,
      formatHint: detected?.hint || 'tiff',
      remoteProbe: probe?.initialRange,
    }]);
    return;
  }

  showToast(`Downloading ${name}…`);
  try {
    const response = probe?.fullResponse ?? await fetch(canonicalUrl, { mode: 'cors', redirect: 'follow' });
    if (!response.ok) {
      showToast(`${name}: the server answered ${response.status} ${response.statusText}.`);
      return;
    }
    // A link to the page that shows an image is a common paste; its HTML would
    // otherwise open as a tab that only says ".html is not an image format".
    if (!detected && /^text\/html\b/i.test(response.headers.get('content-type') || '')) {
      showToast(`${name} is a web page, not an image file. Use the direct link to the file (it usually ends in .tif, .png or similar).`);
      return;
    }
    const blob = await response.blob();
    if (blob.size === 0) {
      showToast(`${name} is empty (0 bytes), so there is nothing to display.`);
      return;
    }
    await openFiles([new File([blob], name, { type: blob.type || 'application/octet-stream' })], canonicalUrl);
  } catch (error) {
    // A cross-origin refusal reaches script as an opaque TypeError with no
    // detail — the browser deliberately withholds the reason — so this message
    // has to cover the whole class rather than report what happened.
    console.warn('[WebHost] URL open failed', error);
    showToast(`Could not read ${name}. The address may be wrong or unreachable, or the host may not allow other sites to read its files; `
      + 'downloading the file and opening it here always works.');
  }
}

function addLayerFiles(selected: File[]): void {
  const images = selected.filter(file => file.size > 0).map(file => ({
    resourceUri: file.name,
    src: URL.createObjectURL(file),
  }));
  if (images.length > 0) sendToViewer({ type: 'addLayerImages', images });
}

function setDataset(manifest: BrowserDatasetManifest, seriesIndex = 0, coordinates: Record<string, number> = {}): void {
  currentDataset = manifest;
  currentDatasetSeries = seriesIndex;
  currentDatasetCoordinates = { ...coordinates };
  sendToViewer({ type: 'setDataset', manifest, seriesIndex, coordinates });
}

function registerDicomFrames(frameCount: unknown, frameLabels?: unknown, frameLayout?: unknown): void {
  const entry = files[fileIndex];
  if (!entry) return;
  const manifest = createDicomFrameDataset({ name: entry.name, url: entry.url }, frameCount, frameLabels, frameLayout);
  if (!manifest) return;
  // The file opened on its first stored frame, which may be any slice.
  const { seriesIndex, coordinates } = positionOfFrame(manifest.series, 0);
  setDataset(manifest, seriesIndex, coordinates);
}

/**
 * The JetBrains host opens one file, but serves the other members of its
 * multi-file OME-TIFF from the same directory on request. Register them as
 * lazy same-origin URLs: a member is only read when its plane is viewed.
 */
function addIdeSiblings(description: any): void {
  const known = new Set(files.map(entry => entry.name));
  for (const series of description.series) {
    for (const plane of Array.isArray(series?.planes) ? series.planes : []) {
      const name = String(plane?.fileName || '').replace(/\\/g, '/').split('/').pop() || '';
      if (!name || known.has(name)) continue;
      known.add(name);
      files.push({
        name,
        size: null,
        url: new URL(`../sibling/${encodeURIComponent(name)}`, location.href).href,
        resourceUri: name,
        ownsObjectUrl: false,
      });
    }
  }
}

function registerOmeDataset(description: any): void {
  if (!description || !Array.isArray(description.series)) {
    if (description?.metadataFile) {
      showToast('Select the OME metadata file and all referenced TIFF files together to open this fileset in the browser.');
    }
    return;
  }
  const current = files[fileIndex];
  if (embeddedIde) addIdeSiblings(description);
  const result = createOmeDataset(
    description,
    files.map(entry => ({ name: entry.name, url: entry.url })),
    current ? { name: current.name, url: current.url } : undefined,
  );
  if (!result) {
    showToast('The referenced OME-TIFF files were not selected. Open all members of the fileset together.');
    return;
  }
  setDataset(result.manifest, result.seriesIndex, result.coordinates);
}

function navigateDataset(seriesIndexValue: unknown, coordinatesValue: unknown): void {
  if (!currentDataset) return;
  const selected = findDatasetPlane(currentDataset, seriesIndexValue, coordinatesValue);
  if (!selected) { showToast('No image plane is available at that dataset position.'); return; }
  const { plane, seriesIndex, coordinates } = selected;
  currentDatasetSeries = seriesIndex;
  currentDatasetCoordinates = coordinates;
  const matchingIndex = files.findIndex(entry => entry.name === plane.resourceUri);
  if (matchingIndex >= 0) fileIndex = matchingIndex;
  sendToViewer({
    type: 'switchToDatasetPlane',
    uri: plane.src,
    resourceUri: plane.resourceUri,
    formatHint: plane.format,
    pageIndex: plane.pageIndex,
    frameIndex: plane.frameIndex,
    seriesIndex,
    coordinates,
  });
  renderImageTabs();
  syncStatusBar();
}

function handleFormatInfo(message: Extract<ViewerToHostMessage, { type: 'formatInfo' }>): void {
  const format = String(message.value?.formatType || 'unknown');
  const formatChanged = !!currentFormat && currentFormat !== format;
  if (formatChanged) {
    formatSettings.set(currentFormat, structuredClone(currentSettings));
  }
  currentFormat = format;
  currentFormatInfo = message.value || null;
  if (message.value?.isInitialLoad) {
    const openedLine = formatOpenedImageLine(message.value);
    if (openedLine) {
      loadingLogArmed = true;
      appendLoadingLog(openedLine);
    }
  }
  currentSettings = structuredClone(formatSettings.get(format) || defaultsForFormat(format));
  nameShownSource();
  if (message.value?.isInitialLoad) {
    sendToViewer({
      type: 'updateSettings',
      settings: currentSettings,
      reason: 'browser-format-settings',
      isInitialRender: true,
    });
  } else if (formatChanged) {
    // Another layer of an open EXR may have settings of its own (color or data).
    sendCurrentSettings('browser-format-settings');
  }
  syncStatusBar();
}

/** A colour bar on screen is part of the view, so the PNG that includes it comes first. */
function preferredExport(options: ExportOption[]): number {
  const index = options.findIndex(option => option.format === 'png' && option.compatible && !!option.colorBar === showColorBar);
  return index >= 0 ? index : Math.max(0, options.findIndex(option => option.compatible));
}

function executeCommand(command: string): void {
  const directMessages: Record<string, HostToViewerMessage> = {
    'tiffVisualizer.copyImage': { type: 'copyImage' },
    'tiffVisualizer.pastePosition': { type: 'pastePosition', state: copiedPosition },
    'tiffVisualizer.toggleHistogram': { type: 'toggleHistogram' },
    'tiffVisualizer.toggleChannels': { type: 'toggleChannels' },
    'tiffVisualizer.toggleMeasure': { type: 'toggleMeasure' },
    'tiffVisualizer.toggleMetadata': { type: 'toggleMetadata' },
    'tiffVisualizer.revertToOriginal': { type: 'revertToOriginal' },
  };
  directMessages['tiffVisualizer.zoomIn'] = { type: 'zoomIn' };
  directMessages['tiffVisualizer.zoomOut'] = { type: 'zoomOut' };
  directMessages['tiffVisualizer.resetZoom'] = { type: 'resetZoom' };
  directMessages['tiffVisualizer.toggleDebayer'] = { type: 'toggleDebayer' };
  directMessages['tiffVisualizer.toggleCells'] = { type: 'toggleCells' };
  if (directMessages[command]) {
    sendToViewer(directMessages[command]);
    return;
  }
  if (command === 'tiffVisualizer.toggleScaleBar') {
    showScaleBar = !showScaleBar;
    currentSettings.showScaleBar = showScaleBar;
    for (const settings of formatSettings.values()) { settings.showScaleBar = showScaleBar; }
    sendToViewer({ type: 'toggleScaleBar', shown: showScaleBar });
  } else if (command === 'tiffVisualizer.toggleColorBar') {
    showColorBar = !showColorBar;
    currentSettings.showColorBar = showColorBar;
    for (const settings of formatSettings.values()) { settings.showColorBar = showColorBar; }
    sendToViewer({ type: 'toggleColorBar', shown: showColorBar });
  } else if (command === 'tiffVisualizer.toggleOrientationLetters') {
    showPatientSides = !showPatientSides;
    currentSettings.showPatientSides = showPatientSides;
    for (const settings of formatSettings.values()) { settings.showPatientSides = showPatientSides; }
    sendToViewer({ type: 'toggleOrientationLetters', shown: showPatientSides });
  } else if (command === 'tiffVisualizer.browseAndAddToCollection') {
    document.getElementById('web-file-input')?.click();
  } else if (command === 'tiffVisualizer.addLayer') {
    const input = document.getElementById('web-file-input') as HTMLInputElement | null;
    if (input) {
      input.dataset.mode = 'layers';
      input.click();
    }
  } else if (command === 'tiffVisualizer.toggleLayers') {
    const input = document.getElementById('web-file-input') as HTMLInputElement | null;
    if (input) {
      input.dataset.mode = 'layers';
      input.click();
    }
  } else if (command === 'tiffVisualizer.exportLayers') {
    sendToViewer({ type: 'getLayerExportCompatibility' });
  } else if (command === 'tiffVisualizer.toggleNanColor') {
    currentSettings.nanColor = nextNanColor(currentSettings.nanColor);
    sendCurrentSettings('browser-nan-color');
  } else if (command === 'tiffVisualizer.toggleBarcodeScanning') {
    currentSettings.scanBarcodes = !currentSettings.scanBarcodes;
    sendCurrentSettings('browser-barcodes');
  } else if (command === 'tiffVisualizer.toggleColorPickerMode') {
    currentSettings.colorPickerShowModified = !currentSettings.colorPickerShowModified;
    sendCurrentSettings('browser-color-picker');
  } else if (command === 'tiffVisualizer.toggleRgb24Mode') {
    currentSettings.rgbAs24BitGrayscale = !currentSettings.rgbAs24BitGrayscale;
    sendCurrentSettings('browser-rgb24-mode');
  } else if (command === 'tiffVisualizer.applyColormap') {
    openControlPopover('colormap');
  } else if (command === 'tiffVisualizer.convertColormapToFloat') {
    openControlPopover('decodeColormap');
  } else if (command === 'tiffVisualizer.toggleScrollToZoom') {
    const enabled = !readScrollToZoom();
    try { localStorage.setItem(STORAGE_SCROLL_TO_ZOOM, String(enabled)); } catch { /* storage unavailable */ }
    currentSettings.scrollToZoom = enabled;
    for (const settings of formatSettings.values()) settings.scrollToZoom = enabled;
    sendCurrentSettings('browser-scroll-to-zoom', { scrollToZoom: enabled });
    showToast(enabled ? 'Scroll to zoom on: the wheel zooms and dragging pans.' : 'Scroll to zoom off: hold Ctrl (⌥ on Mac) to zoom with the wheel.');
  } else if (command === 'tiffVisualizer.toggleNetcdfNorthUp') {
    const enabled = !currentSettings.netcdfNorthUp;
    try { localStorage.setItem(STORAGE_NETCDF_NORTH_UP, String(enabled)); } catch { /* storage unavailable */ }
    currentSettings.netcdfNorthUp = enabled;
    for (const settings of formatSettings.values()) settings.netcdfNorthUp = enabled;
    sendCurrentSettings('browser-netcdf-north-up', { netcdfNorthUp: enabled });
    showToast(enabled ? 'NetCDF maps are shown with north at the top.' : 'NetCDF maps are shown in their stored row order.');
  } else if (command === 'tiffVisualizer.toggleKeepPlaneRange') {
    const enabled = !currentSettings.keepPlaneRange;
    if (embeddedIde) formatSettings.set(KEEP_PLANE_RANGE_KEY, { ...baseSettings() });
    else try { localStorage.setItem(STORAGE_KEEP_PLANE_RANGE, String(enabled)); } catch { /* storage unavailable */ }
    currentSettings.keepPlaneRange = enabled;
    for (const settings of formatSettings.values()) settings.keepPlaneRange = enabled;
    sendCurrentSettings('browser-keep-plane-range', { keepPlaneRange: enabled });
    showToast(enabled ? 'Brightness stays the same from plane to plane. "Fit this plane" in the range menu sets a new range.' : 'Every plane gets its own brightness range.');
  } else if (command === 'tiffVisualizer.resetAllSettings') {
    if (!window.confirm('Reset all display settings to defaults? This clears the normalization, gamma and brightness kept for every image format.')) return;
    formatSettings.clear();
    currentSettings = defaultsForFormat(currentFormat);
    sendCurrentSettings('browser-reset-all');
    showToast('All display settings have been reset to defaults.');
  } else if (command === 'tiffVisualizer.copyImageInfo') {
    void copyImageInfo();
  } else if (command === 'tiffVisualizer.setNormalizationRange') {
    openControlPopover('normalization');
  } else if (command === 'tiffVisualizer.setGamma') {
    openControlPopover('gamma');
  } else if (command === 'tiffVisualizer.setBrightness') {
    openControlPopover('exposure');
  } else if (command === 'tiffVisualizer.openImageFromUrl') {
    document.querySelector<HTMLElement>('[data-web-action="open-url"]')?.click();
  } else if (command === 'tiffVisualizer.showDocumentation') {
    window.open('/guide.html', '_blank', 'noopener');
  } else if (command === 'tiffVisualizer.selectForCompare') {
    selectForCompare();
  } else if (command === 'tiffVisualizer.compareWithSelected') {
    compareWithSelected();
  } else if (command === 'tiffVisualizer.openDicomFolder') {
    pickFolder(files => { void openDicomFolder(files); });
  } else if (command === 'tiffVisualizer.openZarrFolder') {
    pickFolder(files => { void openZarrFolder(files); });
  } else if (command === 'tiffVisualizer.openAsPointCloud') {
    void openCurrentAsPointCloud();
  } else {
    showToast('That action currently requires the VS Code extension.');
  }
}

/** Settles when the viewer has installed its message listener ('get-initial-data'). */
let markViewerListening: () => void = () => {};
const viewerListening = new Promise<void>(resolve => { markViewerListening = resolve; });

function handleViewerMessage(message: ViewerToHostMessage): void {
  switch (message.type) {
    case 'automationResult': {
      const pending = automationRequests.get(message.id);
      if (pending) { automationRequests.delete(message.id); clearTimeout(pending.timer); if (message.error) pending.reject(new Error(message.error)); else pending.resolve(message.result); }
      break;
    }
    case 'get-initial-data':
      markViewerListening();
      sendToViewer({ type: 'restoreHistogramState', isVisible: false, scaleMode: 'sqrt' });
      updateCollectionOverlay();
      break;
    case 'formatInfo':
      handleFormatInfo(message);
      break;
    case 'size':
      currentSize = String(message.value || '');
      syncReadout();
      notifyEmbeddedImageHost();
      break;
    case 'zoom':
      currentZoom = message.value === 'fit' ? 'fit' : Number(message.value || 1);
      syncStatusBar();
      break;
    case 'pixelFocus':
    case 'pixelBlur': {
      const pixel = message.type === 'pixelFocus' ? String(message.value || '') : '';
      if (currentPixel === pixel) break;
      currentPixel = pixel;
      syncReadout();
      notifyEmbeddedImageHost();
      break;
    }
    case 'robustRange':
      if (message.value) {
        currentSettings.normalization = { ...message.value, autoNormalize: false, gammaMode: false };
        sendCurrentSettings('browser-normalization');
      } else showToast('Almost all pixels have the same value, so the display range stays as it is.');
      break;
    case 'displayRange': {
      const range = message.value;
      if (range) {
        if (!(range.min < range.max)) break;
        currentSettings.normalization = { min: range.min, max: range.max, autoNormalize: false, gammaMode: false };
      } else setDisplayMode(currentSettings, message.mode ?? defaultDisplayMode(currentFormat));
      sendCurrentSettings('browser-normalization');
      break;
    }
    case 'stats':
      currentStats = message.value && Number.isFinite(Number(message.value.min)) && Number.isFinite(Number(message.value.max))
        ? { min: Number(message.value.min), max: Number(message.value.max), label: message.value.label }
        : null;
      if (centerWhenMeasured) {
        centerWhenMeasured = false;
        if (currentStats && currentStats.min < currentStats.max) centerRangeOnZero(currentStats);
      }
      syncStatusBar();
      break;
    case 'refresh-status':
      syncStatusBar();
      break;
    case 'executeCommand':
      executeCommand(String(message.command || ''));
      break;
    case 'toggleImage':
    case 'toggleImageReverse':
    case 'jumpToCollectionIndex':
      // Website image tabs are intentionally click-only.
      break;
    case 'removeFromCollection': {
      closeImageAt(fileIndex);
      break;
    }
    case 'registerDicomFrames':
      registerDicomFrames(message.frames, message.frameLabels, message.frameLayout);
      break;
    case 'registerOmeDataset':
      registerOmeDataset(message.dataset);
      break;
    case 'navigateDataset':
      navigateDataset(message.seriesIndex, message.coordinates);
      break;
    case 'resolveLayerUris': {
      const map: Record<string, string> = {};
      for (const resourceUri of Array.isArray(message.resourceUris) ? message.resourceUris : []) {
        const entry = files.find(candidate => candidate.name === resourceUri || resourceUri.endsWith(`/${candidate.name}`));
        if (entry) map[resourceUri] = entry.url;
      }
      sendToViewer({ type: 'layerUrisResolved', map });
      break;
    }
    case 'show-error':
    case 'showMessage':
      showToast(String(message.message || 'The image could not be displayed.'));
      break;
    case 'positionCopied':
      copiedPosition = message.state;
      break;
    case 'rawLayoutsChanged':
      saveRawLayouts(readRememberedLayouts(message.layouts));
      break;
    case 'layerModeChanged':
      layersActive = !!message.active;
      syncStatusBar();
      break;
    case 'didGetLayerExportCompatibility': {
      const options: ExportOption[] = Array.isArray(message.options) ? message.options : [];
      const compatible = options.filter(option => option.compatible);
      if (!compatible.length) { showToast('No compatible export format is available for this view.'); break; }
      if (compatible.length === 1) {
        sendToViewer({ type: 'exportLayerDocument', format: compatible[0].format, colorBar: !!compatible[0].colorBar });
        break;
      }
      // Several formats: each says what it keeps, and the one matching the view is chosen first.
      pendingExportOptions = options;
      openControlPopover('export');
      break;
    }
    case 'didExportLayerDocument':
      if (message.error) showToast(String(message.error));
      else if (message.payload) downloadBytes(exportFileName(files[fileIndex]?.name, message.format), bytesFromBase64(message.payload));
      break;
    case 'measureSaveText':
      downloadBytes(String(message.fileName || 'results.csv'), new TextEncoder().encode(String(message.content || '')), 'text/plain;charset=utf-8');
      break;
    case 'measureSaveBinary':
      downloadBytes(String(message.fileName || 'export.bin'), Uint8Array.from(message.bytes || []));
      break;
    case 'measureSaveSidecar':
      downloadBytes(`${files[fileIndex]?.name || 'image'}.rois.json`, new TextEncoder().encode(String(message.content || '')), 'application/json');
      break;
    case 'browseCell':
      void answerCellBrowse(message.requestId);
      break;
    case 'resolveCell':
      // Typed paths need a filesystem; the page reads only files the user picks.
      sendToViewer({ type: 'cellSource', requestId: message.requestId, error: 'On the website, choose the cell file with Browse… instead of typing a path.' });
      break;
    case 'findLinkedFiles':
      void findLinkedFiles(message.resource, readLinkedPaths(message.paths));
      break;
    case 'openLinkedFile':
      openLinkedFile(String(message.path || ''));
      break;
    case 'configuredCells':
      // settings.json cell sources are an extension feature; nothing is configured here.
      break;
    case 'measureRequestImport': {
      pendingImportKind = message.kind === 'imagej' ? 'imagej' : 'sidecar';
      const input = document.getElementById('web-import-input') as HTMLInputElement | null;
      if (input) {
        input.accept = pendingImportKind === 'imagej' ? '.roi,.zip' : '.json';
        input.click();
      }
      break;
    }
    case 'log':
      if (message.value) {
        console.info(message.value);
        if (loadingLogArmed) appendLoadingLog(message.value);
      }
      break;
    // Nothing to do here. Listed rather than defaulted, so that a message added
    // to the protocol does not compile until this host has decided about it.
    case 'ready':
    case 'comparisonStateResponse':
    case 'restorePeerImage':
    case 'requestInitialLayers':
    case 'measureCheckSidecar':
    case 'remoteRangeRequest': // Never sent: a web page has no host that could read more than it.
    case 'remoteRangeCancel':
    case 'systemDecodeRequest': // Never sent: this host offers no system converter.
    case 'depthPlaneResult':
    case 'sourceRequest':
    case 'rawRegionRequest':
    case 'sourceRangeRequest':
    case 'sourceRangeCancel':
    case 'error':
    case 'notifyRevert':
    case 'reopen-as-text':
    case 'show-loading':
    case 'comparison-ready':
    case 'histogramVisibilityChanged':
    case 'histogramPositionChanged':
    case 'histogramScaleModeChanged':
    case 'measureVisibilityChanged':
    case 'metadataVisibilityChanged':
    case 'viewSwitchesChanged': // The page keeps them for its next files.
    case 'channelsVisibilityChanged':
    // Picked and dropped folders are read in the page (zarr-folder.ts).
    case 'readZarrDocuments':
      break;
    default:
      message satisfies never;
  }
}

(window as any).acquireVsCodeApi = () => ({
  postMessage(message: ViewerToHostMessage) {
    handleViewerMessage(message);
    return Promise.resolve(true);
  },
  setState(nextState: any) {
    state = nextState || {};
    if (embeddedIde) saveIdeState('document');
    else if (comparePane) { /* the main page owns the saved view state */ }
    else try { localStorage.setItem(STORAGE_STATE, JSON.stringify(state)); } catch { /* storage unavailable */ }
    return state;
  },
  getState() {
    return state;
  },
});

function applyTheme(theme: 'dark' | 'light'): void {
  const light = theme === 'light';
  document.documentElement.classList.toggle('web-light', light);
  document.documentElement.classList.toggle('vscode-dark', !light);
  document.body.classList.toggle('vscode-dark', !light);
  document.body.classList.toggle('vscode-light', light);
  localStorage.setItem(STORAGE_THEME, theme);
  const button = document.querySelector('[data-web-action="theme"]');
  if (button) button.textContent = light ? '✓ Light theme' : 'Light theme';
}

document.addEventListener('DOMContentLoaded', () => {
  if (!embeddedIde) setupAppInstall(openFiles, showToast);
  applyTheme(localStorage.getItem(STORAGE_THEME) === 'light' ? 'light' : 'dark');
  const fileInput = document.getElementById('web-file-input') as HTMLInputElement;
  const importInput = document.getElementById('web-import-input') as HTMLInputElement;
  const moreMenu = document.getElementById('web-more-menu') as HTMLElement;
  const moreButton = document.querySelector('[data-web-action="more"]') as HTMLButtonElement;
  const controlPopover = document.getElementById('web-control-popover') as HTMLElement;
  const logPanel = document.getElementById('web-log-panel') as HTMLElement;
  const imageTabs = document.getElementById('web-image-tabs') as HTMLElement;
  const previousImageTabs = document.getElementById('web-image-tabs-previous') as HTMLButtonElement;
  const nextImageTabs = document.getElementById('web-image-tabs-next') as HTMLButtonElement;

  document.querySelector<HTMLAnchorElement>('.web-brand')?.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    moreMenu.hidden = true;
    moreButton.setAttribute('aria-expanded', 'false');
    showOverview();
  });

  document.querySelectorAll('[data-web-action="open"]').forEach(button => {
    button.addEventListener('click', () => {
      delete fileInput.dataset.mode;
      fileInput.click();
    });
  });
  const urlForm = document.getElementById('web-url-form') as HTMLFormElement | null;
  document.querySelectorAll<HTMLButtonElement>('[data-example-url]').forEach(button => {
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await openUrl(button.dataset.exampleUrl || ''); }
      finally { button.disabled = false; }
    });
  });
  const urlInput = document.getElementById('web-url-input') as HTMLInputElement | null;
  const urlDialog = document.getElementById('web-url-dialog') as HTMLDialogElement | null;
  const urlDialogForm = document.getElementById('web-url-dialog-form') as HTMLFormElement | null;
  const urlDialogInput = document.getElementById('web-url-dialog-input') as HTMLInputElement | null;
  if (urlInput) { installUrlHistoryNavigation(urlInput); }
  if (urlDialogInput) { installUrlHistoryNavigation(urlDialogInput); }
  urlForm?.addEventListener('submit', event => {
    event.preventDefault();
    void openUrl(urlInput?.value || '');
  });
  urlDialogForm?.addEventListener('submit', event => {
    event.preventDefault();
    const entered = urlDialogInput?.value || '';
    if (!entered.trim()) { return; }
    urlDialog?.close();
    void openUrl(entered);
  });
  document.querySelector('[data-web-action="close-url-dialog"]')?.addEventListener('click', () => urlDialog?.close());
  document.querySelectorAll('[data-web-action="open-url"]').forEach(button => {
    button.addEventListener('click', () => {
      // In the More menu, so close it the way the other entries do.
      moreMenu.hidden = true;
      moreButton.setAttribute('aria-expanded', 'false');
      if (!urlDialog || !urlDialogInput) { return; }
      urlHistoryCursor.reset();
      urlDialogInput.value = urlInput?.value || urlHistory[urlHistory.length - 1] || '';
      urlDialog.showModal();
      urlDialogInput.focus();
      urlDialogInput.setSelectionRange(urlDialogInput.value.length, urlDialogInput.value.length);
    });
  });

  // ?url=… opens a link directly, which is what makes a viewer address
  // shareable: a catalogue entry, a chat message, a bookmark.
  const query = new URLSearchParams(window.location.search);
  const requested = query.get('source') || query.get('url');
  if (requested) {
    if (urlInput) { urlInput.value = requested; }
    void openUrl(requested);
  }

  document.querySelectorAll('[data-viewer-message]').forEach(button => {
    button.addEventListener('click', () => {
      const type = (button as HTMLElement).dataset.viewerMessage;
      if (type === 'zoomIn' || type === 'zoomOut' || type === 'resetZoom' || type === 'copyImage') sendToViewer({ type });
    });
  });
  document.querySelectorAll('[data-status-action]').forEach(button => {
    button.addEventListener('click', () => {
      const action = (button as HTMLElement).dataset.statusAction;
      if (action === 'normalization' || action === 'gamma' || action === 'exposure' || action === 'zoom') {
        openControlPopover(action);
      } else if (action === 'options') {
        const menu = document.querySelector('.custom-context-menu');
        if (menu) {
          menu.dispatchEvent(new Event('dismiss'));
          return;
        }
        const anchor = (button as HTMLElement).getBoundingClientRect();
        sendToViewer({ type: 'showContextMenu', x: anchor.left, y: anchor.top });
      } else if (action === 'layers') {
        executeCommand('tiffVisualizer.toggleLayers');
      }
    });
  });
  // Options and Layers act on a displayed image. On the error view they would
  // open a menu of entries that do nothing, so they step aside and say why.
  const imageOnlyStatus = Array.from(document.querySelectorAll<HTMLButtonElement>('#web-status-options, #web-status-layers'));
  const imageOnlyTitles = imageOnlyStatus.map(button => button.title);
  const syncErrorState = () => {
    const failed = document.body.classList.contains('error');
    imageOnlyStatus.forEach((button, index) => {
      if (button.disabled === failed) return;
      button.disabled = failed;
      button.title = failed ? 'Not available: this image could not be opened' : imageOnlyTitles[index];
    });
  };
  new MutationObserver(syncErrorState).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  syncErrorState();
  document.querySelector('[data-web-action="copy-load-error"]')?.addEventListener('click', async () => {
    const message = document.querySelector('.image-load-error p')?.textContent?.trim() || '';
    const name = files[fileIndex]?.name;
    try {
      await navigator.clipboard.writeText(name ? `${name}: ${message}` : message);
      showToast('Error message copied.');
    } catch {
      showToast('The browser could not copy the message. Select the text and copy it instead.');
    }
  });
  document.querySelectorAll('[data-web-command]').forEach(button => {
    button.addEventListener('click', () => {
      executeCommand((button as HTMLElement).dataset.webCommand || '');
      moreMenu.hidden = true;
      moreButton.setAttribute('aria-expanded', 'false');
    });
  });
  document.querySelectorAll('[data-supported-formats]').forEach(element => {
    element.setAttribute('title', SUPPORTED_FORMATS_TOOLTIP);
    element.setAttribute('aria-label', `${element.textContent?.trim() || 'Supported formats'}: ${SUPPORTED_FORMATS_TOOLTIP}`);
  });
  moreButton?.addEventListener('click', event => {
    event.stopPropagation();
    moreMenu.hidden = !moreMenu.hidden;
    const scrollToZoom = moreMenu.querySelector('[data-web-command="tiffVisualizer.toggleScrollToZoom"]');
    if (scrollToZoom) scrollToZoom.textContent = readScrollToZoom() ? '✓ Scroll to zoom' : 'Scroll to zoom';
    const northUp = moreMenu.querySelector('[data-web-command="tiffVisualizer.toggleNetcdfNorthUp"]');
    if (northUp) northUp.textContent = `${readNetcdfNorthUp() ? '✓ ' : ''}North up for NetCDF maps`;
    const keepRange = moreMenu.querySelector('[data-web-command="tiffVisualizer.toggleKeepPlaneRange"]');
    if (keepRange) keepRange.textContent = `${readKeepPlaneRange() ? '✓ ' : ''}Keep brightness between planes`;
    moreButton.setAttribute('aria-expanded', String(!moreMenu.hidden));
  });
  document.querySelector('[data-web-action="close-compare"]')?.addEventListener('click', () => closeCompare?.());
  document.querySelector('[data-web-action="theme"]')?.addEventListener('click', () => {
    applyTheme(document.documentElement.classList.contains('web-light') ? 'dark' : 'light');
    moreMenu.hidden = true;
    moreButton.setAttribute('aria-expanded', 'false');
  });
  document.querySelector('[data-web-action="loading-log"]')?.addEventListener('click', () => {
    setLoadingLogOpen(true);
    moreMenu.hidden = true;
    moreButton.setAttribute('aria-expanded', 'false');
  });
  document.querySelector('[data-web-action="close-loading-log"]')?.addEventListener('click', () => setLoadingLogOpen(false));
  document.querySelector('[data-web-action="clear-loading-log"]')?.addEventListener('click', () => {
    loadingLog.length = 0;
    renderLoadingLog();
  });
  document.querySelector('[data-web-action="copy-loading-log"]')?.addEventListener('click', async () => {
    if (loadingLog.length === 0) return;
    try {
      await navigator.clipboard.writeText(loadingLog.join('\n'));
      showToast('Loading log copied.');
    } catch {
      showToast('The browser could not copy the loading log.');
    }
  });
  document.addEventListener('click', event => {
    if (moreMenu && !moreMenu.hidden && !moreMenu.contains(event.target as Node) && event.target !== moreButton) {
      moreMenu.hidden = true;
      moreButton.setAttribute('aria-expanded', 'false');
    }
    const target = event.target;
    const clickedStatusControl = target instanceof Element && !!target.closest('[data-status-action]');
    if (!controlPopover.hidden && !controlPopover.contains(target as Node) && !clickedStatusControl) {
      closeControlPopover();
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && moreMenu && !moreMenu.hidden) {
      // Focus goes back to the button that opened the menu, or it would be
      // left on an item that is no longer shown.
      const focusWasInside = moreMenu.contains(document.activeElement);
      moreMenu.hidden = true;
      moreButton.setAttribute('aria-expanded', 'false');
      if (focusWasInside || document.activeElement === document.body) moreButton.focus();
      return;
    }
    if (event.key === 'Escape' && !controlPopover.hidden) closeControlPopover(true);
    // Up/Down walk the More menu like any menu; Tab keeps working.
    if (moreMenu && !moreMenu.hidden && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)
      && (document.activeElement === moreButton || moreMenu.contains(document.activeElement))) {
      const entries = Array.from(moreMenu.querySelectorAll<HTMLElement>('button, a')).filter(entry => !entry.hidden && entry.getClientRects().length > 0);
      const current = entries.indexOf(document.activeElement as HTMLElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? entries.length - 1
        : event.key === 'ArrowDown' ? (current + 1) % entries.length : (current <= 0 ? entries.length - 1 : current - 1);
      event.preventDefault();
      entries[next]?.focus();
    }
    if (event.key === 'Escape' && logPanel && !logPanel.hidden) setLoadingLogOpen(false);
    else if (event.key === 'Escape' && closeCompare) closeCompare();
  });
  imageTabs?.addEventListener('scroll', updateTabScrollControls, { passive: true });
  previousImageTabs?.addEventListener('click', () => {
    imageTabs.scrollBy({ left: -Math.max(180, imageTabs.clientWidth * 0.7), behavior: 'smooth' });
  });
  nextImageTabs?.addEventListener('click', () => {
    imageTabs.scrollBy({ left: Math.max(180, imageTabs.clientWidth * 0.7), behavior: 'smooth' });
  });
  window.addEventListener('resize', updateTabScrollControls);
  imageTabs?.addEventListener('keydown', event => {
    const target = event.target as HTMLElement;
    const index = Number(target.dataset.imageIndex);
    if (!Number.isInteger(index)) return;
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      closeImageAt(index, true);
    }
  });
  fileInput.addEventListener('change', () => {
    const selected = Array.from(fileInput.files || []);
    if (fileInput.dataset.mode === 'layers') addLayerFiles(selected);
    else openFiles(selected);
    fileInput.value = '';
    delete fileInput.dataset.mode;
  });
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    if (file) {
      sendToViewer({
        type: 'measureImportResult',
        kind: pendingImportKind,
        fileName: file.name,
        bytes: Array.from(new Uint8Array(await file.arrayBuffer())),
      });
    }
    importInput.value = '';
  });

  window.addEventListener('dragenter', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragDepth++;
    document.body.classList.add('web-drag-active');
  });
  window.addEventListener('dragover', event => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  });
  window.addEventListener('dragleave', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) document.body.classList.remove('web-drag-active');
  });
  window.addEventListener('drop', event => {
    event.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('web-drag-active');
    void openDrop(event.dataTransfer);
  });
  syncStatusBar();
});


// Native IDE controls share the browser host's settings and command semantics.
installEmbeddedImageHost({
  openSelectedFile,
  snapshot: () => ({
    ready: !!files[fileIndex],
    readout: [currentPixel || currentSize, currentZoom === 'fit' ? 'Fit' : `${Math.round(currentZoom * 100)}%`, document.getElementById('web-status-bytes')?.textContent].filter(Boolean).join('  |  '),
    normalization: currentSettings.normalization,
    gamma: currentSettings.gamma,
    exposure: currentSettings.brightness.offset,
    modifiedPicker: !!currentSettings.colorPickerShowModified,
    size: currentSize,
    pixel: currentPixel,
    zoom: currentZoom,
    fileSize: files[fileIndex]?.size ?? null,
    stats: currentStats,
    statusItems: ['size', 'options', 'layers', 'exposure', 'gamma', 'normalization', 'zoom', 'bytes'].map(id => {
      const element = document.getElementById(`web-status-${id}`);
      return { id, text: element?.textContent || '', visible: !!element && !element.hidden, tooltip: element?.title || '' };
    }),
  }),
  adjust(name, values) {
    if (!values.every(Number.isFinite)) return;
    if (name === 'zoom' && values.length === 1 && values[0] > 0 && values[0] <= 200) {
      sendToViewer({ type: 'setScale', scale: values[0] });
      return;
    }
    if (name === 'gamma' && values.length === 2 && values.every(v => v > 0)) {
      currentSettings.gamma = { in: values[0], out: values[1] };
      setDisplayMode(currentSettings, 'gamma');
    } else if (name === 'exposure' && values.length === 1 && Math.abs(values[0]) <= 16) {
      currentSettings.brightness = { offset: values[0] };
      setDisplayMode(currentSettings, 'gamma');
    } else if (name === 'range' && values.length === 2 && values[0] < values[1]) {
      currentSettings.normalization = { min: values[0], max: values[1], autoNormalize: false, gammaMode: false };
    } else if (name === 'gammaMode') {
      setDisplayMode(currentSettings, 'gamma');
    } else if (name === 'auto') {
      setDisplayMode(currentSettings, 'auto');
    } else return;
    sendCurrentSettings('embedded-controls');
  },
  command(name) {
    if (name === 'fit') sendToViewer({ type: 'setScale', scale: 'fit' });
    else if (name === 'zoomIn' || name === 'zoomOut') sendToViewer({ type: name });
    else executeCommand(`tiffVisualizer.${name}`);
  },
  statusAction(name) {
    if (name === 'normalization' || name === 'gamma' || name === 'exposure' || name === 'zoom') {
      openControlPopover(name);
    } else if (name === 'options') {
      const menu = document.querySelector('.custom-context-menu');
      if (menu) menu.dispatchEvent(new Event('dismiss'));
      else sendToViewer({ type: 'showContextMenu', x: Math.max(0, innerWidth - 280), y: innerHeight - 8 });
    } else if (name === 'layers') executeCommand('tiffVisualizer.toggleLayers');
  },
  theme: applyTheme,
});


const automationRequests = new Map<string, { resolve: (result: any) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
function automationRequest(operation: string, args: Record<string, any> = {}): Promise<any> {
  return new Promise((resolve,reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { automationRequests.delete(id); reject(new Error('Image renderer did not respond within 15 seconds')); }, 15000);
    automationRequests.set(id, {resolve,reject,timer});
    sendToViewer(parseAutomationRequest({type:'automationRequest',id,operation,args}));
  });
}
async function waitForAutomationImage() {
  const deadline = performance.now()+15000;
  for (;;) {
    // A file the viewer could not open fails now with its message, rather
    // than after the full wait with a generic one. A failed page of a stack
    // keeps 'ready', so this comes first.
    if (document.body.classList.contains('error')) {
      const message = document.querySelector('.image-load-error p')?.textContent?.trim();
      throw new Error(message || 'The viewer could not open this image.');
    }
    if (currentFormatInfo && document.body.classList.contains('ready')) break;
    if (performance.now()>deadline) throw new Error('Image did not decode within 15 seconds. Check the viewer error message or choose a supported image.');
    await new Promise(resolve=>setTimeout(resolve,50));
  }
}
if (!embeddedIde) document.addEventListener('DOMContentLoaded', () => installPythonHost({
  open: async selected => {
    while (files.length) closeImageAt(files.length-1);
    await openFiles(selected);
  },
  execute: async (operation,args) => {
    await waitForAutomationImage();
    if (operation==='select') {
      if (args.index === undefined || !Number.isInteger(args.index)||args.index<0||args.index>=files.length) throw new Error('Image index is out of range');
      currentFormatInfo=null;
      switchTo(args.index);
      await waitForAutomationImage();
    } else if (operation==='display') {
      if (args.exposure!==undefined) currentSettings.brightness={offset:args.exposure};
      if (args.gamma!==undefined) currentSettings.gamma={in:args.gamma[0],out:args.gamma[1]};
      if (args.exposure!==undefined||args.gamma!==undefined) currentSettings.normalization={...currentSettings.normalization,autoNormalize:false,gammaMode:true};
      if (args.value_range!==undefined) currentSettings.normalization={min:args.value_range[0],max:args.value_range[1],autoNormalize:false,gammaMode:false};
      if (args.auto!==undefined) currentSettings.normalization={...currentSettings.normalization,autoNormalize:args.auto,gammaMode:false};
      await automationRequest('display',{settings:currentSettings,zoom:args.zoom});
      syncStatusBar();
    } else if (!['inspect','pixel','capture','measurements','region'].includes(operation)) throw new Error(`Unknown operation: ${operation}`);
    const result = await automationRequest(['display','select'].includes(operation)?'inspect':operation,args);
    return {...result, file:files[fileIndex]?.name, index:fileIndex, count:files.length, format:currentFormatInfo, stats:currentStats};
  },
}));

// The website: compile the shared image decoder while the visitor chooses a
// file, so the first open does not wait for its 2 MB download. Every format
// that decodes in a worker uses it (`sharedTiffModule`), not only TIFF.
// Embedded IDEs start it as soon as the selected file's header is known.
if (!embeddedIde) {
  const warmDecoder = () => void sharedTiffModule();
  if (typeof requestIdleCallback === 'function') requestIdleCallback(warmDecoder, { timeout: 3000 });
  else setTimeout(warmDecoder, 1000);
}
