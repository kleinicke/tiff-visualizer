/**
 * Keyboard shortcut hints: the key shown beside context-menu entries, and the
 * complete list opened by the "Keyboard Shortcuts" entry or the `?` key.
 */

type Host = 'vscode' | 'web' | 'jetbrains';

/** Where the viewer runs; Ctrl/Cmd panel keys are VS Code keybindings only. */
function host(): Host {
	if (document.documentElement.classList.contains('jetbrains-host')) return 'jetbrains';
	return document.body.classList.contains('web-app') ? 'web' : 'vscode';
}

const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

/** Keys of the commands as each host actually binds them. */
const SHORTCUTS: Record<string, { vscode?: string; browser?: string }> = {
	// No Cmd+H / Cmd+M on a Mac: there they hide and minimize the window.
	'tiffVisualizer.toggleHistogram': { vscode: isMac ? undefined : 'Ctrl+H', browser: 'G' },
	'tiffVisualizer.toggleMetadata': { vscode: isMac ? undefined : 'Ctrl+M', browser: 'I' },
	'tiffVisualizer.toggleMeasure': { vscode: isMac ? '⇧⌘M' : 'Ctrl+Shift+M', browser: 'A' },
	'tiffVisualizer.copyImageInfo': { vscode: isMac ? '⇧⌘I' : 'Ctrl+Shift+I' },
	'tiffVisualizer.copyImage': { vscode: isMac ? '⌘C' : 'Ctrl+C', browser: isMac ? '⌘C' : 'Ctrl+C' },
	'tiffVisualizer.pastePosition': { vscode: isMac ? '⌘V' : 'Ctrl+V', browser: isMac ? '⌘V' : 'Ctrl+V' },
};

/** The key shown beside a menu entry, or undefined when this host binds none. */
export function menuShortcut(command: string): string | undefined {
	const entry = SHORTCUTS[command];
	if (!entry) return undefined;
	return host() === 'vscode' ? entry.vscode ?? entry.browser : entry.browser;
}

function shortcutRows(): [string, string][] {
	const vscode = host() === 'vscode';
	const rows: [string, string][] = [];
	// The same single letters everywhere; VS Code also keeps its Ctrl/Cmd keys.
	const both = (command: string) => vscode && SHORTCUTS[command].vscode ? `${SHORTCUTS[command].browser} or ${SHORTCUTS[command].vscode}` : SHORTCUTS[command].browser!;
	rows.push(
		[both('tiffVisualizer.toggleHistogram'), 'Toggle Histogram'],
		[both('tiffVisualizer.toggleMetadata'), 'Toggle Metadata Panel'],
		[both('tiffVisualizer.toggleMeasure'), 'Toggle Measure Panel'],
	);
	if (vscode) rows.push([SHORTCUTS['tiffVisualizer.copyImageInfo'].vscode!, 'Copy Image Information']);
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
	dialog.className = 'shortcut-list';
	dialog.setAttribute('aria-labelledby', 'shortcut-list-title');
	const title = document.createElement('h2');
	title.id = 'shortcut-list-title';
	title.textContent = 'Keyboard shortcuts';
	const table = document.createElement('table');
	for (const [key, label] of shortcutRows()) {
		const row = table.insertRow();
		const kbd = document.createElement('kbd');
		kbd.textContent = key;
		row.insertCell().append(kbd);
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

/** `?` opens the shortcut list unless a text field has focus. */
export function installShortcutListKey(): void {
	document.addEventListener('keydown', event => {
		if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
		if (event.key !== '?') return;
		event.preventDefault();
		showShortcutList();
	});
}

/** Single letters for the panels, the same on every host and keyboard layout. */
const PANEL_KEYS: Record<string, string> = {
	g: 'tiffVisualizer.toggleHistogram',
	i: 'tiffVisualizer.toggleMetadata',
	a: 'tiffVisualizer.toggleMeasure',
};

/**
 * G, I and A toggle the Histogram, Metadata and Measure panels while the image
 * has focus. The letter typed counts, not its position, so German and French
 * layouts press the key labelled G, I or A.
 */
export function installPanelKeys(post: (message: { type: 'executeCommand'; command: string }) => void): void {
	document.addEventListener('keydown', event => {
		if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.repeat || isTyping(event.target)) return;
		const command = PANEL_KEYS[event.key.toLowerCase()];
		if (!command) return;
		event.preventDefault();
		post({ type: 'executeCommand', command });
	});
}
