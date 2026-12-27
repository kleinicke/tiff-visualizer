/**
 * Viewer side of the design experiments (shared/experiments.ts). Each switch
 * is off by default, and off leaves the viewer exactly as it was: every
 * function here returns early or removes what it added.
 */
import { applyExperimentAttributes, experimentOn, normalizeExperiments, type Experiments } from '../../shared/experiments';

type Post = (message: { type: 'executeCommand'; command: string }) => void;

/** Where the viewer runs; only the website and JetBrains get the single-key shortcuts. */
function host(): 'vscode' | 'web' | 'jetbrains' {
	if (document.documentElement.classList.contains('jetbrains-host')) return 'jetbrains';
	return document.body.classList.contains('web-app') ? 'web' : 'vscode';
}

function isTyping(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false;
	if (target.isContentEditable) return true;
	if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
	return target instanceof HTMLInputElement && !['range', 'checkbox', 'radio', 'button'].includes(target.type);
}

/** G/I/A outside VS Code, only with `browserShortcuts` on. */
export function installExperimentKeys(post: Post): void {
	document.addEventListener('keydown', event => {
		if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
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

// --- entry point ------------------------------------------------------------------

let applied = '';

/**
 * Applies the host's switches. Returns true when they changed, so the caller
 * can redraw what depends on them (the histogram colours).
 */
export function applyViewerExperiments(value: Experiments | undefined): boolean {
	// Settings without the field (the website's static first settings) leave
	// the switches as the host set them on the page.
	if (value === undefined) return false;
	const experiments = normalizeExperiments(value);
	const key = JSON.stringify(experiments);
	const changed = key !== applied;
	applied = key;
	applyExperimentAttributes(experiments);
	updateLandmarks();
	return changed;
}
