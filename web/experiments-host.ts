/**
 * Website and JetBrains side of the design experiments (shared/experiments.ts):
 * where the switches are kept, the dialog that flips them, and the host-owned
 * pieces of the experiments that change the toolbar and the More menu.
 *
 * With every switch off the page is as it was; the only addition is the
 * "Experiments…" entry that opens the dialog.
 */
import {
  applyExperimentAttributes, experimentOn, experimentsForHost, experimentsFromQuery, normalizeExperiments,
  type ExperimentHost, type Experiments,
} from '../shared/experiments';

const STORAGE_EXPERIMENTS = 'scientific-image-visualizer.experiments';
/** JetBrains keeps them with the per-format settings, under a key no format uses. */
export const IDE_EXPERIMENTS_KEY = '@experiments';

let current: Experiments = {};
let host: ExperimentHost = 'web';
let onChange: (experiments: Experiments) => void = () => undefined;
let persistIde: () => void = () => undefined;

/**
 * Reads the stored switches, then lets `?experiments=` turn more on for this
 * page only (handy for sharing a link that shows one experiment).
 */
export function initExperiments(options: {
  host: ExperimentHost;
  ideStored?: unknown;
  onChange: (experiments: Experiments) => void;
  persistIde: () => void;
}): Experiments {
  host = options.host;
  onChange = options.onChange;
  persistIde = options.persistIde;
  let stored: unknown = options.ideStored;
  if (host === 'web') {
    try { stored = JSON.parse(localStorage.getItem(STORAGE_EXPERIMENTS) || '{}'); } catch { stored = {}; }
  }
  current = { ...normalizeExperiments(stored), ...experimentsFromQuery(location.search) };
  applyExperimentAttributes(current);
  return { ...current };
}

export function experiments(): Experiments {
  return { ...current };
}

function setExperiment(key: string, on: boolean): void {
  const next = { ...current, [key]: on };
  current = normalizeExperiments(next);
  if (host === 'web') {
    try { localStorage.setItem(STORAGE_EXPERIMENTS, JSON.stringify(current)); } catch { /* storage unavailable */ }
  } else {
    persistIde();
  }
  applyExperimentAttributes(current);
  onChange({ ...current });
}

let dialog: HTMLDialogElement | null = null;

/** One checkbox per switch this host has, each applied as soon as it is ticked. */
export function openExperimentsDialog(): void {
  dialog?.remove();
  const element = document.createElement('dialog');
  element.className = 'web-experiments-dialog';
  element.setAttribute('aria-labelledby', 'web-experiments-title');
  const title = document.createElement('strong');
  title.id = 'web-experiments-title';
  title.textContent = 'Design experiments';
  const intro = document.createElement('p');
  intro.textContent = 'Proposed design changes, each off by default. They apply at once and are kept in this '
    + (host === 'web' ? 'browser.' : 'IDE session.');
  const list = document.createElement('div');
  list.className = 'web-experiments-list';
  for (const experiment of experimentsForHost(host)) {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.name = experiment.key;
    box.checked = current[experiment.key as keyof Experiments] === true;
    box.addEventListener('change', () => setExperiment(experiment.key, box.checked));
    const text = document.createElement('span');
    const name = document.createElement('b');
    name.textContent = experiment.title;
    const summary = document.createElement('small');
    summary.textContent = experiment.summary;
    text.append(name, summary);
    label.append(box, text);
    list.append(label);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  close.addEventListener('click', () => element.close());
  element.addEventListener('close', () => { element.remove(); if (dialog === element) dialog = null; });
  element.append(title, intro, list, close);
  document.body.append(element);
  dialog = element;
  element.showModal();
  list.querySelector('input')?.focus();
}

// --- More menu: grouping, compact phone toolbar, shortcut entry ------------------

const GROUPS: [string, string[]][] = [
  ['File', ['install', 'open-url', 'tiffVisualizer.openDicomFolder', 'tiffVisualizer.copyImage', 'tiffVisualizer.exportLayers', 'tiffVisualizer.openAsPointCloud']],
  ['Compare', ['tiffVisualizer.selectForCompare', 'tiffVisualizer.compareWithSelected']],
  ['Analyze', ['tiffVisualizer.toggleDebayer', 'tiffVisualizer.toggleCells']],
  ['View', ['tiffVisualizer.toggleNanColor', 'tiffVisualizer.toggleScrollToZoom', 'theme', 'tiffVisualizer.resetAllSettings']],
  ['Help', ['shortcuts', 'experiments', 'loading-log', 'source']],
];

let originalOrder: Element[] | null = null;
let compactUrlEntry: HTMLButtonElement | null = null;

/**
 * `compactPhoneToolbar`: a More entry standing in for the toolbar's Open URL,
 * which CSS hides on narrow screens with an image open. Created only while
 * the switch is on, so the menu otherwise never repeats the toolbar.
 */
function syncCompactUrlEntry(menu: HTMLElement): void {
  if (!experimentOn('compactPhoneToolbar')) {
    compactUrlEntry?.remove();
    return;
  }
  if (!compactUrlEntry) {
    compactUrlEntry = document.createElement('button');
    compactUrlEntry.type = 'button';
    compactUrlEntry.className = 'web-more-compact-url';
    compactUrlEntry.textContent = 'Open URL…';
    // The toolbar button owns the dialog and closes the menu.
    compactUrlEntry.addEventListener('click', () => document.querySelector<HTMLElement>('.web-actions [data-web-action="open-url"]')?.click());
  }
  menu.prepend(compactUrlEntry);
}

function entryKey(entry: Element): string {
  const element = entry as HTMLElement;
  return element.dataset.webCommand || element.dataset.webAction || (element.tagName === 'A' ? 'source' : '');
}

/** Shows the entries owned by a switch and orders the menu for `groupedMoreMenu`. */
export function updateMoreMenu(menu: HTMLElement | null): void {
  if (!menu) return;
  menu.querySelectorAll<HTMLElement>('[data-experiment-only]').forEach(entry => {
    entry.hidden = !experimentOn(entry.dataset.experimentOnly as never);
  });
  originalOrder ??= Array.from(menu.children).filter(entry => entry !== compactUrlEntry);
  menu.querySelectorAll('.web-more-heading').forEach(heading => heading.remove());
  if (!experimentOn('groupedMoreMenu')) {
    for (const entry of originalOrder) menu.append(entry);
    syncCompactUrlEntry(menu);
    return;
  }
  const placed = new Set<Element>();
  for (const [name, keys] of GROUPS) {
    const entries = originalOrder.filter(entry => keys.includes(entryKey(entry)));
    entries.sort((a, b) => keys.indexOf(entryKey(a)) - keys.indexOf(entryKey(b)));
    const heading = document.createElement('div');
    heading.className = 'web-more-heading';
    heading.setAttribute('role', 'presentation');
    heading.textContent = name;
    menu.append(heading, ...entries);
    entries.forEach(entry => placed.add(entry));
  }
  for (const entry of originalOrder) if (!placed.has(entry)) menu.append(entry);
  syncCompactUrlEntry(menu);
}
