/** What a curve of a table's column looks like: its ranges, and a path of a few points per pixel however many rows there are. */

export interface Curve {
	/** Null when the rows themselves are the horizontal axis. */
	x: Float64Array | null;
	y: Float64Array;
	/** Smallest and largest value of each axis. */
	xRange: [number, number];
	yRange: [number, number];
	/** Whether `x` never goes back, so that the curve can be thinned and searched. */
	ordered: boolean;
}

function range(values: Float64Array): [number, number] | null {
	let low = Infinity, high = -Infinity;
	for (const value of values) {
		if (Number.isFinite(value)) { if (value < low) { low = value; } if (value > high) { high = value; } }
	}
	return low <= high ? [low, high] : null;
}

/** The curve of `y` over `x` (or over the row numbers); null when there is nothing to draw. */
export function curveOf(y: Float64Array, x: Float64Array | null): Curve | null {
	const yRange = range(y);
	const xRange: [number, number] | null = x ? range(x) : [0, Math.max(1, y.length - 1)];
	if (!yRange || !xRange || !y.length) { return null; }
	let ordered = true;
	if (x) {
		for (let row = 1; row < x.length && ordered; row++) { ordered = x[row] >= x[row - 1]; }
	}
	const widen = ([low, high]: [number, number]): [number, number] => low === high ? [low - (Math.abs(low) || 1) * 0.5, high + (Math.abs(high) || 1) * 0.5] : [low, high];
	return { x, y, xRange: widen(xRange), yRange: widen(yRange), ordered };
}

/** Rows drawn one by one; more of an unordered curve are left out evenly. */
const MAX_LOOSE_ROWS = 50_000;

/**
 * Draw the curve into a `width` × `height` area. An ordered one with more rows
 * than pixels becomes one stroke per pixel from its lowest to its highest
 * value there, so that no peak is lost. Rows without a value leave a gap.
 */
export function traceCurve(context: Pick<CanvasRenderingContext2D, 'moveTo' | 'lineTo'>, curve: Curve, width: number, height: number): void {
	const { x, y, xRange, yRange, ordered } = curve;
	const atX = (row: number) => ((x ? x[row] : row) - xRange[0]) / (xRange[1] - xRange[0]) * width;
	const atY = (value: number) => height - (value - yRange[0]) / (yRange[1] - yRange[0]) * height;
	const thin = ordered && y.length > width * 3;
	const step = !ordered && y.length > MAX_LOOSE_ROWS ? Math.ceil(y.length / MAX_LOOSE_ROWS) : 1;
	let pen = false;
	for (let row = 0; row < y.length; row += step) {
		const across = atX(row);
		if (!Number.isFinite(y[row]) || !Number.isFinite(across)) { pen = false; continue; }
		if (!thin) {
			if (pen) { context.lineTo(across, atY(y[row])); }
			else {
				context.moveTo(across, atY(y[row]));
				// A row between two gaps is a dot.
				context.lineTo(across, atY(y[row]) + 0.01);
			}
			pen = true;
			continue;
		}
		const pixel = Math.floor(across);
		let low = y[row], high = y[row], last = y[row], end = row + 1;
		for (; end < y.length && Math.floor(atX(end)) === pixel && Number.isFinite(y[end]); end++) {
			last = y[end];
			if (last < low) { low = last; } else if (last > high) { high = last; }
		}
		if (pen) { context.lineTo(pixel + 0.5, atY(y[row])); } else { context.moveTo(pixel + 0.5, atY(y[row])); }
		context.lineTo(pixel + 0.5, atY(low));
		context.lineTo(pixel + 0.5, atY(high));
		context.lineTo(pixel + 0.5, atY(last));
		pen = true;
		row = end - 1;
	}
}

/** The row whose place on the horizontal axis is nearest to `position` (0 to 1). */
export function rowNear(curve: Curve, position: number): number {
	const { x, y, xRange, ordered } = curve;
	const value = xRange[0] + position * (xRange[1] - xRange[0]);
	if (!x) { return Math.max(0, Math.min(y.length - 1, Math.round(value))); }
	if (ordered) {
		let low = 0, high = x.length - 1;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (x[middle] < value) { low = middle + 1; } else { high = middle; }
		}
		return low > 0 && value - x[low - 1] < x[low] - value ? low - 1 : low;
	}
	let best = 0;
	for (let row = 1; row < x.length; row++) {
		if (Math.abs(x[row] - value) < Math.abs(x[best] - value) || !Number.isFinite(x[best])) { best = row; }
	}
	return best;
}
