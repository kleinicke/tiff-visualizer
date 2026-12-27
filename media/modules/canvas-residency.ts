import { canvasContextLost, giveUpWebGL, releaseCanvasContext, setWebGLContextLostHandler } from './webgl2-float-renderer.js';

/**
 * How long an image stays hidden before its WebGL context is handed back.
 *
 * The images of all tabs share one renderer process. Chromium keeps a limited
 * number of WebGL contexts there (16, or 32 in newer versions) and takes the
 * oldest away for the next one; its canvas then stays blank. A context also
 * holds the image as a texture and as a canvas, about 0.8 GB for 8192x8192
 * floats. The samples stay in memory, so showing the tab again only draws.
 * The delay keeps quick tab switches from paying that.
 */
export const RELEASE_HIDDEN_AFTER_MS = 10000;

/** A context lost again this soon while visible is a GPU that cannot hold it. */
const LOST_AGAIN_MS = 10000;

export interface CanvasResidencyHost {
	canvas(): HTMLCanvasElement | null;
	/** False while a load or export needs the canvas. */
	canRelease(): boolean;
	/** Draw the current image again, on a new canvas when this one is lost. */
	redraw(): Promise<void>;
}

/** Releases the GPU memory of a hidden image and redraws whatever lost its context. */
export class CanvasResidency {
	private hidden = false;
	private timer: ReturnType<typeof setInterval> | undefined;
	private drawing: Promise<void> | null = null;
	private lastLoss = -Infinity;

	constructor(private readonly host: CanvasResidencyHost) {
		setWebGLContextLostHandler(canvas => {
			if (canvas !== this.host.canvas() || this.hidden) { return; }
			const now = performance.now();
			if (now - this.lastLoss < LOST_AGAIN_MS) { giveUpWebGL(); }
			this.lastLoss = now;
			void this.ensureDrawn();
		});
	}

	/** Hidden without pixels on its canvas: drawing can wait until it is shown. */
	get parked(): boolean {
		return this.hidden && !this.drawing && canvasContextLost(this.host.canvas());
	}

	setVisible(visible: boolean): void {
		if (this.hidden === !visible) { return; }
		this.hidden = !visible;
		clearInterval(this.timer);
		if (visible) {
			this.report('shown');
			void this.ensureDrawn();
			return;
		}
		// Repeats, because a hidden image can be drawn again for an export.
		this.timer = setInterval(() => {
			this.report(this.drawing ? 'skipped: drawing'
				: this.host.canRelease() ? releaseCanvasContext(this.host.canvas()) : 'skipped: loading');
		}, RELEASE_HIDDEN_AFTER_MS);
		this.report('waiting');
	}

	/** What became of the last release, for memory measurements of a real window. */
	private report(outcome: string): void {
		document.documentElement.dataset.canvasRelease = outcome;
	}

	/** Resolves once the canvas holds the image; at once if it never lost it. */
	ensureDrawn(): Promise<void> {
		if (this.drawing) { return this.drawing; }
		if (!canvasContextLost(this.host.canvas())) { return Promise.resolve(); }
		// Assigned before the redraw starts, which asks whether it is `parked`.
		this.drawing = Promise.resolve().then(() => this.host.redraw()).finally(() => { this.drawing = null; });
		return this.drawing;
	}
}
