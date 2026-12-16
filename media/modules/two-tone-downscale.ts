import { afterGpuWork } from './webgl-sync.js';
import { readWebGLCanvasPixels } from './webgl2-float-renderer.js';

/**
 * Keeps thin lines visible when a black-and-white scan or mask is shown much
 * smaller than it is.
 *
 * Browsers shrink a canvas by sampling a few source pixels, so below half size
 * one-pixel lines and fine text drop out. Image backgrounds are filtered over
 * all their pixels. While a two-colour image is that small, this paints a
 * half-size average of the canvas as its CSS background and moves the canvas
 * content out of view. The canvas pixels, which picking and export read, are
 * not touched.
 */

/** Below this many screen pixels per image pixel, plain canvas scaling skips pixels. */
const SMOOTH_BELOW_SCALE = 0.5;
const REPAINT_DELAY_MS = 60;
const SAMPLED_ROWS = 64;

interface Watched {
	/** Increases with every paint; anything derived from an older one is discarded. */
	version: number;
	/** The caller knows this is black-and-white, even if the pixels are grey averages. */
	lineArt: boolean;
	twoTone: { version: number, value: boolean } | null;
	shownVersion: number;
	url: string | null;
	timer: number | undefined;
}

export class TwoToneDownscale {
	private readonly watched = new WeakMap<HTMLCanvasElement, Watched>();

	/**
	 * Call once the canvas has been painted, never before: asking an unpainted
	 * canvas for a context would fix its type. Safe to call again.
	 *
	 * `lineArt` smooths a canvas whatever its colours are, for the averaged
	 * overview of a black-and-white scan.
	 */
	watch(canvas: HTMLCanvasElement, lineArt = false): void {
		const existing = this.watched.get(canvas);
		if (existing) {
			existing.lineArt = lineArt;
			existing.version++;
			this.schedule(canvas, existing);
			return;
		}
		// Other pyramid bases are colour slides and scalar rasters.
		if (!lineArt && canvas.classList.contains('pyramid-base')) { return; }
		const context = canvas.getContext('2d') ?? canvas.getContext('webgl2');
		if (!context) { return; }

		const state: Watched = { version: 0, lineArt, twoTone: null, shownVersion: -1, url: null, timer: undefined };
		this.watched.set(canvas, state);
		const paintMethods = context instanceof CanvasRenderingContext2D
			? ['putImageData', 'drawImage', 'clearRect', 'fillRect']
			: ['drawArrays', 'drawElements', 'clear'];
		const methods = context as unknown as Record<string, (...args: unknown[]) => void>;
		for (const name of paintMethods) {
			const paint = methods[name].bind(context);
			methods[name] = (...args: unknown[]) => {
				paint(...args);
				// Show the live pixels at once rather than an outdated copy.
				state.version++;
				this.clear(canvas, state);
				this.schedule(canvas, state);
			};
		}
		new ResizeObserver(() => this.schedule(canvas, state)).observe(canvas);
	}

	/** Drop the stand-in of a canvas that is about to be replaced. */
	release(canvas: HTMLCanvasElement): void {
		const state = this.watched.get(canvas);
		if (!state) { return; }
		state.version++;
		window.clearTimeout(state.timer);
		this.clear(canvas, state);
	}

	private schedule(canvas: HTMLCanvasElement, state: Watched): void {
		window.clearTimeout(state.timer);
		state.timer = window.setTimeout(() => this.update(canvas, state), REPAINT_DELAY_MS);
	}

	private update(canvas: HTMLCanvasElement, state: Watched, gpuReady = false): void {
		const scale = Math.min(canvas.clientWidth / canvas.width, canvas.clientHeight / canvas.height)
			* window.devicePixelRatio;
		// A detached canvas measures zero and gives its copy back here.
		if (!(scale > 0 && scale < SMOOTH_BELOW_SCALE)) {
			this.clear(canvas, state);
			return;
		}
		if (!state.lineArt && state.twoTone?.version !== state.version) {
			// The first row read can otherwise block the UI for the rest of a
			// large upload. A repaint or release invalidates the pending sample.
			const gl = !gpuReady && canvas.getContext('webgl2');
			if (gl) {
				const version = state.version;
				afterGpuWork(gl, () => state.version === version, () => this.update(canvas, state, true));
				return;
			}
			state.twoTone = { version: state.version, value: looksTwoTone(canvas) };
		}
		if (!state.lineArt && !state.twoTone?.value) {
			this.clear(canvas, state);
			return;
		}
		if (state.url && state.shownVersion === state.version) { return; }

		// Halving with bilinear filtering averages each 2x2 block exactly.
		const half = document.createElement('canvas');
		half.width = Math.max(1, Math.floor(canvas.width / 2));
		half.height = Math.max(1, Math.floor(canvas.height / 2));
		const context = half.getContext('2d');
		if (!context) { return; }
		context.drawImage(canvas, 0, 0, half.width * 2, half.height * 2, 0, 0, half.width, half.height);

		const version = state.version;
		half.toBlob(blob => {
			half.width = half.height = 0;
			if (!blob || version !== state.version) { return; }
			const url = URL.createObjectURL(blob);
			// Decode first, so the content is not hidden before its stand-in can be drawn.
			const probe = new Image();
			probe.src = url;
			void probe.decode().then(() => {
				if (version !== state.version) {
					URL.revokeObjectURL(url);
					return;
				}
				this.clear(canvas, state);
				state.url = url;
				state.shownVersion = version;
				Object.assign(canvas.style, {
					backgroundImage: `url("${url}")`,
					backgroundSize: 'contain',
					backgroundPosition: 'center',
					backgroundRepeat: 'no-repeat',
					backgroundOrigin: 'content-box',
					objectPosition: '-1000000px 0',
				});
				canvas.dataset.smoothed = 'true';
			}, () => URL.revokeObjectURL(url));
		});
	}

	private clear(canvas: HTMLCanvasElement, state: Watched): void {
		if (!state.url) { return; }
		URL.revokeObjectURL(state.url);
		state.url = null;
		for (const property of ['background-image', 'background-size', 'background-position',
			'background-repeat', 'background-origin', 'object-position']) {
			canvas.style.removeProperty(property);
		}
		delete canvas.dataset.smoothed;
	}
}

/**
 * At most two colours in rows spread over the canvas. Reading all of it back
 * from the GPU takes seconds for large scans, and a wrong yes only smooths an
 * image that did not need it.
 */
function looksTwoTone(canvas: HTMLCanvasElement): boolean {
	const context = canvas.getContext('2d');
	const gl = context ? null : canvas.getContext('webgl2');
	const buffer = new Uint8Array(canvas.width * 4);
	let first: number | undefined;
	let second: number | undefined;
	const rows = Math.min(SAMPLED_ROWS, canvas.height);
	for (let i = 0; i < rows; i++) {
		const y = Math.floor((i + 0.5) * canvas.height / rows);
		let data: Uint8Array | Uint8ClampedArray = buffer;
		if (context) {
			data = context.getImageData(0, y, canvas.width, 1).data;
		} else if (gl) {
			readWebGLCanvasPixels(canvas, gl, 0, y, canvas.width, 1, buffer);
		} else {
			return false;
		}
		for (const pixel of new Uint32Array(data.buffer)) {
			if (pixel === first || pixel === second) { continue; }
			if (first === undefined) { first = pixel; } else if (second === undefined) { second = pixel; } else { return false; }
		}
	}
	return true;
}
