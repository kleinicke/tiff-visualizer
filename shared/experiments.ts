/**
 * Design experiments: proposals that change something users see, each behind
 * its own switch so they can be compared in the real viewer before deciding.
 *
 * Every switch defaults to off, and off is today's behavior. VS Code reads them
 * from `tiffVisualizer.experiments.<key>`; the website and JetBrains read the
 * Experiments dialog (More › Experiments… / Options › Experiments…) and
 * `?experiments=key1,key2` (or `?experiments=all`) in the page address.
 *
 * Adding one: add an entry here, a boolean `tiffVisualizer.experiments.<key>`
 * in package.json (test/experiments-test.js checks the two agree), and read it
 * with `experimentOn(key)` in the viewer or the host.
 */
export type ExperimentHost = 'vscode' | 'web' | 'jetbrains';

export interface ExperimentDefinition {
  key: string;
  title: string;
  /** What changes visibly when the switch is on. */
  summary: string;
  hosts: readonly ExperimentHost[];
}

export const EXPERIMENTS = [
  { key: 'shortcutHints', title: 'Keyboard shortcut hints',
    summary: 'Menus show each entry\'s key, and "Keyboard Shortcuts" (also the ? key) lists them all.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'pageLandmarks', title: 'Page heading and landmarks',
    summary: 'Adds a screen-reader heading naming the image and labels the image as one region. Nothing changes visually.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'websiteWheelZoom', title: 'Website: wheel zooms by default',
    summary: 'On the website, plain scrolling zooms until you turn "Toggle scroll to zoom" off once.',
    hosts: ['web'] },
  { key: 'jetbrainsWheelZoom', title: 'JetBrains: wheel zooms by default',
    summary: 'In JetBrains IDEs, plain scrolling zooms until you turn "Toggle Scroll to Zoom" off.',
    hosts: ['jetbrains'] },
  { key: 'browserShortcuts', title: 'Single-key shortcuts outside VS Code',
    summary: 'G toggles the Histogram, I the Metadata panel and A the Measure panel on the website and in JetBrains, where Ctrl/Cmd+H and M belong to the browser.',
    hosts: ['web', 'jetbrains'] },
  { key: 'colormapPopover', title: 'Colormap popover',
    summary: '"Apply Colormap" and "Decode Colormap to Float" open one form with a list instead of typed prompts and five dialogs.',
    hosts: ['web', 'jetbrains'] },
  { key: 'exportFormatChoice', title: 'Choose the export format',
    summary: '"Export current view" asks which format to write instead of always writing PNG.',
    hosts: ['web', 'jetbrains'] },
  { key: 'panelTiling', title: 'Panels do not cover each other',
    summary: 'The Metadata panel stops above the Histogram instead of lying over it.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'compactPhoneToolbar', title: 'Compact phone toolbar',
    summary: 'On narrow screens with an image open, "Open URL" moves into More so the image tabs keep their names.',
    hosts: ['web'] },
  { key: 'accessibleImageTabs', title: 'Image tabs without nested buttons',
    summary: 'The website\'s tab × becomes part of its tab (closed by click, middle click or Delete), so the tab list holds only tabs.',
    hosts: ['web'] },
  { key: 'groupedMoreMenu', title: 'Grouped More menu with Debayer and Cells',
    summary: 'The website\'s More menu gets File, Compare, Analyze, View and Help headings and gains Debayer… and Cells… entries.',
    hosts: ['web'] },
  { key: 'lightHistogramColors', title: 'Light-theme histogram colours',
    summary: 'In light themes the R, G and B histograms overlap as translucent tints instead of turning black where they meet.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'currentNameInExports', title: 'Current name in exports',
    summary: 'Export warnings and written ORA/KRA documents say "Scientific Image Visualizer" instead of "TIFF Visualizer".',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'walkthrough', title: 'Getting-started walkthrough',
    summary: 'Adds a "Get started with Scientific Image Visualizer" walkthrough to VS Code\'s Welcome page.',
    hosts: ['vscode'] },
  { key: 'exrGamma', title: 'EXR renders open with gamma',
    summary: 'Colour EXR images open in gamma mode (linear light, 0 to 1, gamma 1.0 to 2.2) instead of stretched from the darkest to the brightest pixel. Depth, normals and ids keep the automatic range.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'autoRange16BitGray', title: '16-bit grey PNG and PGM open with an automatic range',
    summary: 'One-channel 16-bit PNG and PGM files are stretched to the values they hold instead of 0 to 65535. Colour and 8-bit files stay as they are.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'autoRangeFloatGray', title: 'One-channel float images open with an automatic range',
    summary: 'One-channel PFM and float TIFF files are stretched to the values they hold instead of 0 to 1. Colour files stay as they are.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'fitsZscale', title: 'FITS opens with the zscale range',
    summary: 'Auto uses the zscale range known from DS9, so a few bright stars do not turn the sky black. The normalization menu also offers the full range.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'dicomFileWindow', title: 'DICOM opens with the window stored in the file',
    summary: 'Auto uses the first window (centre and width) the DICOM file names. The normalization menu lists its other windows and the full range.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'netcdfNorthUp', title: 'NetCDF maps are drawn north up',
    summary: 'Maps whose latitudes run from south to north are turned over, so north is at the top. The pixel readout also names the stored row.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'niftiMiddleSlice', title: 'NIfTI volumes open on the middle slice',
    summary: 'A NIfTI volume opens on the middle Z slice instead of the first one, which is often empty.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'netcdfMapAxes', title: 'NetCDF maps are drawn with latitude down',
    summary: 'Maps stored as longitude by latitude are drawn with longitude across and latitude down, instead of lying on their side. Works together with north up.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'fitsColor', title: 'Colour FITS opens in colour',
    summary: 'A FITS file with three planes for red, green and blue opens as one colour picture. A selector still shows each colour alone. Three frequencies or times stay a stack.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'fitsCoordinates', title: 'FITS pixel readout as in DS9',
    summary: 'The pixel readout of FITS images also names the FITS position, counted from 1 at the bottom left, as DS9 and other astronomy programs do.',
    hosts: ['vscode', 'web', 'jetbrains'] },
  { key: 'holdPlaneRange', title: 'Keep the brightness range while stepping through planes',
    summary: 'In Auto mode every plane of a FITS, NetCDF, NIfTI, NumPy, DICOM or microscopy file keeps the range of the plane before it, so brightness can be compared. The normalization menu fits the shown plane again. TIFF pages are not included.',
    hosts: ['vscode', 'web', 'jetbrains'] },
] as const satisfies readonly ExperimentDefinition[];

export type ExperimentKey = typeof EXPERIMENTS[number]['key'];
export type Experiments = Partial<Record<ExperimentKey, boolean>>;

const KEYS = new Set<string>(EXPERIMENTS.map(experiment => experiment.key));

export function isExperimentKey(value: string): value is ExperimentKey {
  return KEYS.has(value);
}

/** Keeps only known keys with boolean values; anything else is dropped. */
export function normalizeExperiments(value: unknown): Experiments {
  const result: Experiments = {};
  if (!value || typeof value !== 'object') return result;
  for (const [key, on] of Object.entries(value as Record<string, unknown>)) {
    if (isExperimentKey(key) && on === true) result[key] = true;
  }
  return result;
}

/** `?experiments=a,b` or `?experiments=all`; unknown names are ignored. */
export function experimentsFromQuery(search: string): Experiments {
  const raw = new URLSearchParams(search).get('experiments');
  if (raw === null) return {};
  const names = raw.split(',').map(name => name.trim()).filter(Boolean);
  const result: Experiments = {};
  for (const experiment of EXPERIMENTS) {
    if (names.includes('all') || names.includes(experiment.key)) result[experiment.key] = true;
  }
  return result;
}

export function experimentsForHost(host: ExperimentHost): ExperimentDefinition[] {
  return EXPERIMENTS.filter(experiment => (experiment.hosts as readonly ExperimentHost[]).includes(host));
}

function attributeName(key: ExperimentKey): string {
  return `data-experiment-${key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`;
}

/**
 * Mirrors the switches onto `<html>` as `data-experiment-*` attributes, so CSS
 * and code in any bundle read one source. Off removes the attribute.
 */
export function applyExperimentAttributes(experiments: Experiments, root: HTMLElement = document.documentElement): void {
  for (const experiment of EXPERIMENTS) {
    root.toggleAttribute(attributeName(experiment.key), experiments[experiment.key] === true);
  }
}

/** True when the switch is on in this document. Safe in workers (always false there). */
export function experimentOn(key: ExperimentKey): boolean {
  return typeof document !== 'undefined' && document.documentElement.hasAttribute(attributeName(key));
}
