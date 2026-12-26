/**
 * Viewer side of the design experiments (shared/experiments.ts). Each switch
 * is off by default, and off leaves the viewer exactly as it was: every
 * function here returns early or removes what it added.
 */
import { applyExperimentAttributes, experimentOn, normalizeExperiments, type Experiments } from '../../shared/experiments.js';

type Post = (message: { type: 'executeCommand'; command: string }) => void;

/** Where the viewer runs; only the website and JetBrains get the single-key shortcuts. */
function host(): 'vscode' | 'web' | 'jetbrains' {
	if (document.documentElement.classList.contains('jetbrains-host')) return 'jetbrains';
	return document.body.classList.contains('web-app') ? 'web' : 'vscode';
}

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

/** Keys of the panel toggles, as this host actually binds them. */
const SHORTCUTS: Record<string, { vscode?: string; browser?: string }> = {
	'tiffVisualizer.toggleHistogram': { vscode: isMac ? '⌘H' : 'Ctrl+H', browser: 'G' },
	'tiffVisualizer.toggleMetadata': { vscode: isMac ? '⌘M' : 'Ctrl+M', browser: 'I' },
	'tiffVisualizer.toggleMeasure': { vscode: isMac ? '⇧⌘M' : 'Ctrl+Shift+M', browser: 'A' },
	'tiffVisualizer.copyImageInfo': { vscode: isMac ? '⇧⌘I' : 'Ctrl+Shift+I' },
	'tiffVisualizer.copyImage': { vscode: isMac ? '⌘C' : 'Ctrl+C', browser: isMac ? '⌘C' : 'Ctrl+C' },
	'tiffVisualizer.pastePosition': { vscode: isMac ? '⌘V' : 'Ctrl+V', browser: isMac ? '⌘V' : 'Ctrl+V' },
};

/** The key shown beside a menu entry, or undefined when hints are off or the host has none. */
export function menuShortcut(command: string): string | undefined {
	if (!experimentOn('shortcutHints')) return undefined;
	const entry = SHORTCUTS[command];
	if (!entry) return undefined;
	if (host() === 'vscode') return entry.vscode;
	// G/I/A exist only with their own switch; Ctrl/Cmd+C and V always work.
	if (entry.browser && entry.browser.length === 1 && !experimentOn('browserShortcuts')) return undefined;
	return entry.browser;
}

function shortcutRows(): [string, string][] {
	const web = host() !== 'vscode';
	const rows: [string, string][] = [];
	const panel = (command: string, label: string) => {
		const key = web ? (experimentOn('browserShortcuts') ? SHORTCUTS[command].browser : undefined) : SHORTCUTS[command].vscode;
		if (key) rows.push([key, label]);
	};
	panel('tiffVisualizer.toggleHistogram', 'Toggle Histogram');
	panel('tiffVisualizer.toggleMetadata', 'Toggle Metadata Panel');
	panel('tiffVisualizer.toggleMeasure', 'Toggle Measure Panel');
	if (!web) rows.push([SHORTCUTS['tiffVisualizer.copyImageInfo'].vscode!, 'Copy Image Information']);
	rows.push(
		[isMac ? '⌘C' : 'Ctrl+C', 'Copy image and position'],
		[isMac ? '⌘V' : 'Ctrl+V', 'Paste position'],
		[isMac ? '⌥ + wheel' : 'Ctrl + wheel', 'Zoom (plain wheel with Scroll to Zoom on)'],
		['← / →', 'Previous / next image or page'],
		['[ / ]', 'Previous / next plane, channel or slice'],
		['C', 'Switch to the compared image'],
		['V R E P F L N W B', 'Measure tools (while the Measure panel is open)'],
		['M / O', 'Mask overlay / ROI outlines (Measure panel open)'],
		['H (hold)', 'Peek at the image without overlays (Measure panel open)'],
		['?', 'This list'],
	);
	return rows;
}

let shortcutDialog: HTMLDialogElement | null = null;

/** The complete list of keys, opened by "Keyboard Shortcuts" or `?`. */
export function showShortcutList(): void {
	shortcutDialog?.remove();
	const dialog = document.createElement('dialog');
	dialog.className = 'experiment-shortcut-list';
	dialog.setAttribute('aria-labelledby', 'experiment-shortcut-title');
	const title = document.createElement('h2');
	title.id = 'experiment-shortcut-title';
	title.textContent = 'Keyboard shortcuts';
	const table = document.createElement('table');
	for (const [key, label] of shortcutRows()) {
		const row = table.insertRow();
		const keyCell = row.insertCell();
		const kbd = document.createElement('kbd');
		kbd.textContent = key;
		keyCell.append(kbd);
		row.insertCell().textContent = label;
	}
	const close = document.createElement('button');
	close.type = 'button';
	close.textContent = 'Close';
	close.addEventListener('click', () => dialog.close());
	dialog.addEventListener('close', () => { dialog.remove(); if (shortcutDialog === dialog) shortcutDialog = null; });
	dialog.append(title, table, close);
	document.body.append(dialog);
	shortcutDialog = dialog;
	dialog.showModal();
	close.focus();
}

function isTyping(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	if (target.isContentEditable) return true;
	if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
	return target instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(target.type);
}

/** `?` for the list, and G/I/A outside VS Code; each only with its switch on. */
export function installExperimentKeys(post: Post): void {
	document.addEventListener('keydown', event => {
		if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
		if (event.key === '?' && experimentOn('shortcutHints')) {
			event.preventDefault();
			showShortcutList();
			return;
		}
		if (event.shiftKey || event.repeat || host() === 'vscode' || !experimentOn('browserShortcuts')) return;
		// Physical keys, so a German or French layout presses the same place.
		const command = ({ KeyG: 'tiffVisualizer.toggleHistogram', KeyI: 'tiffVisualizer.toggleMetadata', KeyA: 'tiffVisualizer.toggleMeasure' } as Record<string, string>)[event.code];
		if (!command) return;
		event.preventDefault();
		post({ type: 'executeCommand', command });
	});
}

// --- page heading and landmarks ---------------------------------------------

let heading: HTMLHeadingElement | null = null;
let landmarkImage: HTMLElement | null = null;
let landmarkName: string | undefined;

/** "file:///a/b/scan%201.tif?x" → "scan 1.tif". */
function fileNameOf(resource: string): string | undefined {
	const last = resource.split('?')[0].split(/[\\/]/).pop() || '';
	try { return decodeURIComponent(last) || undefined; } catch { return last || undefined; }
}

/** A visually hidden heading naming the image, and the image labelled as one. */
export function updateLandmarks(image?: HTMLElement | null, resource?: string): void {
	if (image !== undefined) landmarkImage = image;
	if (resource !== undefined) landmarkName = fileNameOf(resource);
	const canvas = landmarkImage?.isConnected ? landmarkImage : null;
	if (!experimentOn('pageLandmarks')) {
		heading?.remove();
		heading = null;
		document.querySelectorAll('[data-experiment-landmark]').forEach(element => {
			element.removeAttribute('role');
			element.removeAttribute('aria-label');
			element.removeAttribute('data-experiment-landmark');
		});
		return;
	}
	const name = landmarkName || 'Image';
	// The website already has its own page heading in the toolbar.
	if (host() !== 'web') {
		if (!heading) {
			heading = document.createElement('h1');
			heading.className = 'experiment-visually-hidden';
			document.body.prepend(heading);
		}
		heading.textContent = name;
	}
	document.querySelectorAll('[data-experiment-landmark]').forEach(element => {
		if (element === canvas) return;
		element.removeAttribute('role'); element.removeAttribute('aria-label'); element.removeAttribute('data-experiment-landmark');
	});
	if (canvas) {
		canvas.setAttribute('role', 'img');
		canvas.setAttribute('aria-label', `Image: ${name}`);
		canvas.setAttribute('data-experiment-landmark', '');
	}
}

// --- panel tiling -------------------------------------------------------------

let tilingObserver: MutationObserver | null = null;
let tilingFrame = 0;

function tilePanels(): void {
	tilingFrame = 0;
	const metadata = document.querySelector<HTMLElement>('.metadata-panel');
	const histogram = document.querySelector<HTMLElement>('.histogram-overlay');
	if (!metadata) return;
	if (!experimentOn('panelTiling')) { metadata.style.removeProperty('max-height'); return; }
	const shown = (element: HTMLElement | null) => !!element && getComputedStyle(element).display !== 'none';
	if (!shown(metadata) || !shown(histogram)) { metadata.style.removeProperty('max-height'); return; }
	metadata.style.removeProperty('max-height');
	const top = metadata.getBoundingClientRect();
	const bottom = histogram!.getBoundingClientRect();
	const sideBySide = top.right <= bottom.left || bottom.right <= top.left;
	if (sideBySide || top.top >= bottom.top) return;
	// Stop above the histogram; below 160 px the metadata would be unusable,
	// so a very short window keeps the overlap rather than a sliver.
	const room = Math.floor(bottom.top - top.top - 12);
	if (room < top.height) metadata.style.maxHeight = `${Math.max(160, room)}px`;
}

function scheduleTiling(): void {
	if (!tilingFrame) tilingFrame = requestAnimationFrame(tilePanels);
}

function updateTiling(): void {
	if (experimentOn('panelTiling') && !tilingObserver) {
		tilingObserver = new MutationObserver(scheduleTiling);
		tilingObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
		window.addEventListener('resize', scheduleTiling);
	} else if (!experimentOn('panelTiling') && tilingObserver) {
		tilingObserver.disconnect();
		tilingObserver = null;
		window.removeEventListener('resize', scheduleTiling);
	}
	scheduleTiling();
}

// --- entry point ------------------------------------------------------------------

let applied = '';

/**
 * Applies the host's switches. Returns true when they changed, so the caller
 * can redraw what depends on them (the histogram colours).
 */
export function applyViewerExperiments(value: Experiments | undefined): boolean {
	// Settings without the field (the website's static first settings) leave
	// the switches as the host set them on the page.
	if (value === undefined) { updateTiling(); return false; }
	const experiments = normalizeExperiments(value);
	const key = JSON.stringify(experiments);
	const changed = key !== applied;
	applied = key;
	applyExperimentAttributes(experiments);
	updateLandmarks();
	updateTiling();
	return changed;
}
