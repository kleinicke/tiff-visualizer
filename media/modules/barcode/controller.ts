/**
 * Optional barcode scanning of the displayed image.
 *
 * At most one scan is pending: a new image drops the waiting timer and kills a
 * running worker (the scan itself is synchronous and cannot be interrupted), so
 * skipping quickly through images never builds a queue.
 *
 * The scan reads the displayed picture, so it sees what the user sees, including
 * the current range and gamma of float or 16-bit data. It never touches the
 * decoded samples.
 */
import { formatName } from './format-names';
import type { BarcodeHit, BarcodeWorkerRequest, BarcodeWorkerResponse } from './protocol';

const SETTLE_MS = 300;
const MAX_SCAN_PIXELS = 40_000_000;

export interface BarcodeHost {
	/** What is on screen, in full resolution. */
	getPicture(): HTMLCanvasElement | HTMLImageElement | null;
	getImageElement(): HTMLElement | null;
	getAssets(): { worker?: string; wasm?: string };
	notify(message: string, type: 'success' | 'error'): void;
}

/** A result card and its code's bounds as fractions of the image. */
interface Card {
	node: HTMLElement;
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export class BarcodeController {
	private enabled = false;
	private timer = 0;
	private generation = 0;
	private worker: Worker | null = null;
	private busy = false;
	private blobUrl = '';
	private wasm: Promise<ArrayBuffer> | null = null;
	private layer: HTMLDivElement | null = null;
	private cards: Card[] = [];
	private frame = 0;
	private lastRect = '';
	/** Report "nothing found" only for the scan the user asked for. */
	private reportEmpty = false;

	constructor(private readonly host: BarcodeHost) {}

	setEnabled(enabled: boolean): void {
		if (enabled === this.enabled) { return; }
		this.enabled = enabled;
		this.reportEmpty = enabled;
		if (enabled) { this.schedule(); } else { this.clear(); }
	}

	/** A new frame is on screen. */
	imageShown(): void {
		this.clear();
		if (this.enabled) { this.schedule(); }
	}

	/** Forget the current image: hide results and drop pending work. */
	clear(): void {
		this.generation++;
		window.clearTimeout(this.timer);
		if (this.busy) { this.stopWorker(); }
		cancelAnimationFrame(this.frame);
		this.layer?.remove();
		this.layer = null;
		this.cards = [];
		this.lastRect = '';
	}

	private schedule(): void {
		window.clearTimeout(this.timer);
		const generation = ++this.generation;
		this.timer = window.setTimeout(() => {
			this.scan(generation).catch(error => {
				if (generation !== this.generation) { return; }
				this.stopWorker();
				console.warn('[Barcode] Scan failed:', error);
				this.host.notify(`Barcode scan failed: ${error instanceof Error ? error.message : error}`, 'error');
			});
		}, SETTLE_MS);
	}

	private async scan(generation: number): Promise<void> {
		const picture = this.host.getPicture();
		if (!picture) { return; }
		// An <img> reports its size on the page as width and height.
		const [fullWidth, fullHeight] = picture instanceof HTMLImageElement
			? [picture.naturalWidth, picture.naturalHeight] : [picture.width, picture.height];
		if (!fullWidth || !fullHeight) { return; }

		const scale = Math.min(1, Math.sqrt(MAX_SCAN_PIXELS / (fullWidth * fullHeight)));
		const width = Math.max(1, Math.round(fullWidth * scale));
		const height = Math.max(1, Math.round(fullHeight * scale));
		const copy = new OffscreenCanvas(width, height);
		const context = copy.getContext('2d', { willReadFrequently: true });
		if (!context) { throw new Error('No 2D context for scanning'); }
		// Transparent pixels must read as paper, not as black bars.
		context.fillStyle = '#fff';
		context.fillRect(0, 0, width, height);
		context.drawImage(picture, 0, 0, width, height);
		const pixels = context.getImageData(0, 0, width, height).data.buffer as ArrayBuffer;

		const assets = this.host.getAssets();
		if (!assets.worker || !assets.wasm) { throw new Error('Scanner files are not available in this host'); }
		let wasm: ArrayBuffer | undefined;
		if (!this.worker) {
			this.wasm ||= fetchOk(assets.wasm).then(response => response.arrayBuffer());
			const [bytes, source] = await Promise.all([
				this.wasm.catch(error => { this.wasm = null; throw error; }),
				fetchOk(assets.worker).then(response => response.text()),
			]);
			if (generation !== this.generation) { return; }
			this.blobUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
			this.worker = new Worker(this.blobUrl, { type: 'module' });
			wasm = bytes.slice(0);
		}

		const worker = this.worker;
		this.busy = true;
		const response = await new Promise<BarcodeWorkerResponse>((resolve, reject) => {
			worker.onmessage = event => resolve(event.data as BarcodeWorkerResponse);
			worker.onerror = event => reject(new Error(event.message || 'Scanner worker failed'));
			const request: BarcodeWorkerRequest = { id: generation, wasm, pixels, width, height };
			worker.postMessage(request, wasm ? [pixels, wasm] : [pixels]);
		});
		if (generation !== this.generation) { return; }
		this.busy = false;
		if (response.error !== undefined) { throw new Error(response.error); }

		const report = this.reportEmpty;
		this.reportEmpty = false;
		if (response.hits.length) { this.show(response.hits, width, height); }
		else if (report) { this.host.notify('No barcodes found', 'success'); }
	}

	private stopWorker(): void {
		this.worker?.terminate();
		this.worker = null;
		this.busy = false;
		if (this.blobUrl) { URL.revokeObjectURL(this.blobUrl); this.blobUrl = ''; }
	}

	private show(hits: BarcodeHit[], width: number, height: number): void {
		const layer = element('div', 'barcode-overlay');
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
		svg.setAttribute('preserveAspectRatio', 'none');
		layer.append(svg);

		this.cards = hits.map(hit => {
			const name = formatName(hit.format);
			const polygon = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
			polygon.setAttribute('points', hit.polygon.map(point => point.join(',')).join(' '));
			svg.append(polygon);

			const card = element('div', 'barcode-card');
			const title = element('div', 'barcode-title');
			const copy = button('Copy', () => this.copy(hit.text, `${name} text`));
			title.append(element('span', '', name), copy);
			card.append(title, element('div', 'barcode-text', hit.text));
			// Selecting or scrolling the text must not pan the image.
			isolate(card);
			card.addEventListener('mouseenter', () => polygon.classList.add('active'));
			card.addEventListener('mouseleave', () => polygon.classList.remove('active'));
			layer.append(card);

			const xs = hit.polygon.map(point => point[0] / width);
			const ys = hit.polygon.map(point => point[1] / height);
			return { node: card, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
		});

		document.body.append(layer);
		this.layer = layer;
		this.follow();
	}

	private copy(text: string, what: string): void {
		navigator.clipboard.writeText(text).then(
			() => this.host.notify(`Copied ${what}`, 'success'),
			() => this.host.notify('Could not copy to the clipboard', 'error'),
		);
	}

	/** Track the image through zoom, pan, scroll and resize while results show. */
	private follow(): void {
		const element = this.host.getImageElement();
		if (!this.layer || !element) { return; }
		const rect = element.getBoundingClientRect();
		const key = `${rect.left},${rect.top},${rect.width},${rect.height},${window.innerWidth},${window.innerHeight}`;
		if (key !== this.lastRect) {
			this.lastRect = key;
			Object.assign(this.layer.style, {
				left: `${rect.left}px`, top: `${rect.top}px`,
				width: `${rect.width}px`, height: `${rect.height}px`,
			});
			for (const card of this.cards) { placeCard(card, rect); }
		}
		this.frame = requestAnimationFrame(() => this.follow());
	}
}

/**
 * Put a card under its code. While the code is on screen the card stays there
 * too: above the code if there is no room below, and inside the side edges.
 */
function placeCard({ node, left, right, top, bottom }: Card, image: DOMRect): void {
	const x = image.left + left * image.width;
	const above = image.top + top * image.height;
	const below = image.top + bottom * image.height;
	const { offsetWidth: width, offsetHeight: height } = node;
	const visible = x < window.innerWidth && image.left + right * image.width > 0
		&& above < window.innerHeight && below > 0;
	let cardX = x;
	let cardY = below + 4;
	if (visible) {
		cardX = Math.max(4, Math.min(x, window.innerWidth - width - 4));
		if (cardY + height > window.innerHeight) {
			cardY = above - height - 4 >= 0 ? above - height - 4 : window.innerHeight - height - 4;
		}
	}
	node.style.left = `${cardX - image.left}px`;
	node.style.top = `${cardY - image.top}px`;
}

/**
 * True when a copy or context-menu event belongs to a result card, so the
 * viewer must leave it alone instead of copying the image or opening its menu.
 */
export function isBarcodeResultsEvent(event: Event): boolean {
	const inPanel = (node: Node | null | undefined) =>
		!!(node instanceof Element ? node : node?.parentElement)?.closest('.barcode-card');
	const selection = window.getSelection();
	return inPanel(event.target as Node | null) || (event.type === 'copy' && !!selection && !selection.isCollapsed && inPanel(selection.anchorNode));
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (className) { node.className = className; }
	if (text) { node.textContent = text; }
	return node;
}

/** Keep pointer events away from the image's zoom and pan handling. */
function isolate(node: HTMLElement): void {
	for (const type of ['mousedown', 'mouseup', 'click', 'dblclick']) {
		node.addEventListener(type, event => event.stopPropagation());
	}
}

function button(label: string, action: () => void): HTMLButtonElement {
	const node = element('button', '', label);
	node.type = 'button';
	node.addEventListener('click', action);
	return node;
}

async function fetchOk(url: string): Promise<Response> {
	const response = await fetch(url);
	if (!response.ok) { throw new Error(`${url}: HTTP ${response.status}`); }
	return response;
}
