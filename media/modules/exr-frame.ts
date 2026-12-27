/**
 * An EXR file stores the data window, which may be a part of the frame that the
 * display window names. This puts the stored part at its place in the frame.
 */

/** Inclusive corners, as the header holds them. */
export interface ExrWindow { left: number; top: number; right: number; bottom: number }

/** Where the stored part lies in the frame, in pixels of the frame. */
export interface ExrFrame { width: number; height: number; x: number; y: number }

/** A frame of more pixels than this is not built for a smaller stored part. */
const MAX_FRAME_PIXELS = 1 << 27;

/** The corners in the text of a window attribute: "120,40 to 1799,1039 (1680 x 1000)". */
export function parseExrWindow(text: string): ExrWindow | undefined {
	const match = /^(-?\d+),(-?\d+) to (-?\d+),(-?\d+)/.exec(text);
	if (!match) { return undefined; }
	const [left, top, right, bottom] = match.slice(1).map(Number);
	return right >= left && bottom >= top ? { left, top, right, bottom } : undefined;
}

/**
 * The frame that holds a picture of `width` x `height`, or undefined when the
 * picture already fills it. Pixels stored outside the display window (overscan)
 * widen the frame instead of being cut off.
 */
export function exrFrame(width: number, height: number, dataWindow: string, displayWindow: string): ExrFrame | undefined {
	const data = parseExrWindow(dataWindow), display = parseExrWindow(displayWindow);
	// The windows may be those of another part of the file.
	if (!data || !display || data.right - data.left + 1 !== width || data.bottom - data.top + 1 !== height) { return undefined; }
	const left = Math.min(data.left, display.left), top = Math.min(data.top, display.top);
	const frame = {
		width: Math.max(data.right, display.right) - left + 1,
		height: Math.max(data.bottom, display.bottom) - top + 1,
		x: data.left - left, y: data.top - top,
	};
	if (frame.width === width && frame.height === height) { return undefined; }
	return frame.width * frame.height <= Math.max(MAX_FRAME_PIXELS, width * height * 4) ? frame : undefined;
}

/**
 * Copy `samples` into the frame. Around them is no measurement (NaN), which the
 * range, the histogram and measurements leave out; with an alpha channel it is
 * transparent as well. Integer ids have no such value and get 0.
 */
export function placeInFrame(samples: ArrayLike<number>, width: number, channels: number, frame: ExrFrame, options: { alpha: boolean; integers: boolean }): Float32Array;
export function placeInFrame(samples: ArrayLike<number>, width: number, channels: number, frame: ExrFrame, options: { alpha: boolean; integers: boolean }, out: Uint32Array): Uint32Array;
export function placeInFrame<T extends Float32Array | Uint32Array>(samples: ArrayLike<number>, width: number, channels: number, frame: ExrFrame,
	{ alpha, integers }: { alpha: boolean; integers: boolean }, out: T = new Float32Array(frame.width * frame.height * channels) as T): T {
	if (!integers) {
		out.fill(NaN);
		if (alpha) { for (let i = channels - 1; i < out.length; i += channels) { out[i] = 0; } }
	}
	const row = width * channels;
	const source = samples as Float32Array;
	for (let y = 0, from = 0; from < source.length; y++, from += row) {
		out.set(source.subarray(from, from + row), ((frame.y + y) * frame.width + frame.x) * channels);
	}
	return out;
}
