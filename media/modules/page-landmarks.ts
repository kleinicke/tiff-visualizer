/**
 * Names for screen readers: a visually hidden page heading with the file name
 * (the website has its own heading in the toolbar) and the displayed image
 * labelled as an image.
 */
let heading: HTMLHeadingElement | null = null;
let labelled: HTMLElement | null = null;

/** "file:///a/b/scan%201.tif?x" → "scan 1.tif". */
export function fileNameOf(resource: string): string | undefined {
	const last = resource.split('?')[0].split(/[\\/]/).pop() || '';
	try { return decodeURIComponent(last) || undefined; } catch { return last || undefined; }
}

export function updateLandmarks(image: HTMLElement | null, resource: string): void {
	const name = fileNameOf(resource) || 'Image';
	const websiteHeading = document.body.classList.contains('web-app') && !document.documentElement.classList.contains('jetbrains-host');
	if (!websiteHeading) {
		if (!heading) {
			heading = document.createElement('h1');
			heading.className = 'visually-hidden';
			document.body.prepend(heading);
		}
		heading.textContent = name;
	}
	if (labelled && labelled !== image) {
		labelled.removeAttribute('role');
		labelled.removeAttribute('aria-label');
	}
	labelled = image;
	if (image) {
		image.setAttribute('role', 'img');
		image.setAttribute('aria-label', `Image: ${name}`);
	}
}
