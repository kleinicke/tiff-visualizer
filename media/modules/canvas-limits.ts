/** Conservative per-axis limit for canvases shared across viewer hosts. */
export const CANVAS_SAFE_AXIS = 16_384;

/** Chromium does not back a 2D canvas with more pixels than this: drawing does nothing and reads return zeros. */
export const MAX_CANVAS_AREA = 268_435_456;

/** The same limit, which tests lower to open a small sample as a picture no canvas holds. */
export const canvasAreaLimit = (): number =>
	(globalThis as { __tiffVisualizerMaxCanvasArea?: number }).__tiffVisualizerMaxCanvasArea ?? MAX_CANVAS_AREA;
