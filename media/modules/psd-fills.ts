/**
 * Pixels that a Photoshop document describes instead of storing them: solid
 * and gradient fills, and vector masks saved without their rendered version.
 *
 * Photoshop documents neither its gradient geometry nor its colour ramps. What
 * is drawn here follows psd-tools (MIT licence), which measured both against
 * Photoshop; test/goldens/psd-fills.json holds what it makes of a set of fills.
 */

type Rgb = [number, number, number];

export interface FillRect { x: number; y: number; width: number; height: number }

const clamp01 = (value: number): number => value >= 0 ? Math.min(1, value) : 0;

/** All from 0 to 1, as ag-psd scales them. */
function hsbToRgb(hue: number, saturation: number, brightness: number): Rgb {
	const sector = ((hue * 6) % 6 + 6) % 6, s = clamp01(saturation), b = clamp01(brightness);
	const channel = (shift: number) => {
		const k = (shift + sector) % 6;
		return b * (1 - s * Math.max(0, Math.min(k, 4 - k, 1)));
	};
	return [channel(5), channel(3), channel(1)];
}

const toLinear = (value: number) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const toEncoded = (value: number) => value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;

/** CIE Lab with Photoshop's D50 white to sRGB. */
function labToRgb(lightness: number, a: number, b: number): Rgb {
	const fy = (lightness + 16) / 116, inverse = (t: number) => t > 6 / 29 ? t * t * t : (t - 4 / 29) * (108 / 841);
	const x = 0.9642 * inverse(fy + a / 500), y = inverse(fy), z = 0.8249 * inverse(fy - b / 200);
	return [
		3.1338561 * x - 1.6168667 * y - 0.4906146 * z,
		-0.9787684 * x + 1.9161415 * y + 0.0334540 * z,
		0.0719453 * x - 0.2289914 * y + 1.4052427 * z,
	].map(value => clamp01(toEncoded(clamp01(value)))) as Rgb;
}

/** A colour as ag-psd reads it from a descriptor, from 0 to 1; undefined for unknown kinds. */
export function psdFillColor(color: any): Rgb | undefined {
	if (!color) { return undefined; }
	const has = (...keys: string[]) => keys.every(key => Number.isFinite(color[key]));
	if (has('r', 'g', 'b')) { return [clamp01(color.r / 255), clamp01(color.g / 255), clamp01(color.b / 255)]; }
	if (has('fr', 'fg', 'fb')) { return [clamp01(color.fr), clamp01(color.fg), clamp01(color.fb)]; }
	if (has('h', 's', 'b')) { return hsbToRgb(color.h, color.s, color.b); }
	if (has('c', 'm', 'y', 'k')) {
		const light = 1 - clamp01(color.k / 255);
		return [(1 - clamp01(color.c / 255)) * light, (1 - clamp01(color.m / 255)) * light, (1 - clamp01(color.y / 255)) * light];
	}
	if (has('l', 'a', 'b')) {
		// ag-psd scales a and b to -1..1, by 128 below and 127 above zero.
		const chroma = (value: number) => value * (value < 0 ? 128 : 127);
		return labToRgb(color.l * 100, chroma(color.a), chroma(color.b));
	}
	if (has('k')) { const gray = 1 - clamp01(color.k / 255); return [gray, gray, gray]; }
	return undefined;
}

// OKLab, in which "Perceptual" and "Smooth" gradients mix.
const LMS = [[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]];
const LAB = [[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099], [0.0259040371, 0.7827717662, -0.8086757660]];
const LAB_TO_LMS = invert(LAB), LMS_TO_RGB = invert(LMS);

function invert(m: number[][]): number[][] {
	const cofactor = (r: number, c: number) => m[(r + 1) % 3][(c + 1) % 3] * m[(r + 2) % 3][(c + 2) % 3] - m[(r + 1) % 3][(c + 2) % 3] * m[(r + 2) % 3][(c + 1) % 3];
	const determinant = m[0][0] * cofactor(0, 0) + m[0][1] * cofactor(0, 1) + m[0][2] * cofactor(0, 2);
	return [0, 1, 2].map(r => [0, 1, 2].map(c => cofactor(c, r) / determinant));
}
const multiply = (m: number[][], v: number[]): number[] => m.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);

const SPACES: Record<string, { into: (rgb: number[]) => number[]; outOf: (mixed: number[]) => number[] }> = {
	srgb: { into: rgb => rgb, outOf: mixed => mixed },
	linear: { into: rgb => rgb.map(toLinear), outOf: mixed => mixed.map(value => toEncoded(clamp01(value))) },
	oklab: {
		into: rgb => multiply(LAB, multiply(LMS, rgb.map(toLinear)).map(Math.cbrt)),
		outOf: mixed => multiply(LMS_TO_RGB, multiply(LAB_TO_LMS, mixed).map(value => value ** 3)).map(value => toEncoded(clamp01(value))),
	},
};

interface Stop { at: number; value: number[] }
type Ramp = (position: number) => number[];

/** Straight mixes between stops, each segment leaning towards smoothstep by `bend`. */
function segmentRamp(stops: Stop[], space: string, bend: number): Ramp {
	const { into, outOf } = SPACES[space], values = stops.map(stop => into(stop.value));
	return position => {
		// Two stops at one place are a hard edge; the later one starts there.
		let index = 0;
		while (index < stops.length - 2 && stops[index + 1].at <= position) { index++; }
		const from = stops[index].at, span = stops[index + 1].at - from;
		const linear = span > 0 ? clamp01((position - from) / span) : position >= from ? 1 : 0;
		const share = (1 - bend) * linear + bend * linear * linear * (3 - 2 * linear);
		return outOf(values[index].map((value, channel) => value + share * (values[index + 1][channel] - value))).map(clamp01);
	};
}

/**
 * The "Smooth" method: a cubic Hermite spline of position and OKLab colour
 * through the stops and the middle of each segment, its end tangents fitted to
 * Photoshop by psd-tools.
 */
function splineRamp(stops: Stop[]): Ramp {
	const points: number[][] = [];
	const nodes = stops.map(stop => [stop.at, ...SPACES.oklab.into(stop.value)]);
	nodes.forEach((node, index) => {
		const before = nodes[index - 1];
		if (before && node[0] > before[0]) { points.push(node.map((value, axis) => (value + before[axis]) / 2)); }
		points.push(node);
	});
	const chords = points.slice(1).map((point, index) => point.map((value, axis) => value - points[index][axis]));
	const flat = (chord: number[]) => chord.slice(1).every(value => Math.abs(value) < 1e-9);
	const tangents = points.map((_, index) => {
		const before = chords[index - 1], after = chords[index];
		if (!before || !after) { return (after || before).map((value, axis) => value * (axis ? 0.45 : 0.75)); }
		const rootBefore = Math.sqrt(before[0]), rootAfter = Math.sqrt(after[0]), total = rootBefore + rootAfter;
		const share = total > 0 ? rootAfter / total : 0.5, level = flat(before) || flat(after);
		return before.map((value, axis) => axis && level ? 0 : share * (flat(before) ? 0 : value) + (1 - share) * (flat(after) ? 0 : after[axis]));
	});
	const steps = Math.max(16, Math.floor(2048 / chords.length));
	const positions: number[] = [], colors: number[][] = [];
	chords.forEach((_, piece) => {
		for (let step = 0; step < steps; step++) {
			const t = step / (steps - 1), t2 = t * t, t3 = t2 * t;
			const value = points[piece].map((start, axis) => (2 * t3 - 3 * t2 + 1) * start + (t3 - 2 * t2 + t) * tangents[piece][axis]
				+ (3 * t2 - 2 * t3) * points[piece + 1][axis] + (t3 - t2) * tangents[piece + 1][axis]);
			const position = Math.max(points[piece][0], Math.min(points[piece + 1][0], value[0]));
			positions.push(Math.max(position, positions[positions.length - 1] ?? position));
			colors.push(SPACES.oklab.outOf(value.slice(1)));
		}
	});
	return position => {
		let low = 0, high = positions.length - 1;
		if (position <= positions[0]) { return colors[0]; }
		if (position >= positions[high]) { return colors[high]; }
		while (high - low > 1) { const middle = (low + high) >> 1; if (positions[middle] <= position) { low = middle; } else { high = middle; } }
		const span = positions[high] - positions[low], share = span > 0 ? (position - positions[low]) / span : 0;
		return colors[low].map((value, channel) => value + share * (colors[high][channel] - value));
	};
}

function sortedStops(stops: any[] | undefined, value: (stop: any) => number[] | undefined): Stop[] | undefined {
	const list = (stops || []).map(stop => ({ at: Number(stop.location) || 0, value: value(stop) }));
	if (!list.length || list.some(stop => !stop.value)) { return undefined; }
	const sorted = (list as Stop[]).sort((a, b) => a.at - b.at);
	return sorted.length > 1 ? sorted : [{ ...sorted[0], at: 0 }, { ...sorted[0], at: 1 }];
}

/** Colour and opacity along a gradient, or undefined for noise gradients and unreadable stops. */
function gradientRamps(fill: any, mixesRgb: boolean): { color: Ramp; opacity?: Ramp } | undefined {
	const colors = fill.type === 'solid' ? sortedStops(fill.colorStops, stop => psdFillColor(stop.color)) : undefined;
	if (!colors) { return undefined; }
	// Documents from before Photoshop 2022 name no method: all were Classic.
	const method = mixesRgb ? fill.interpolationMethod ?? 'classic' : 'plain';
	const bend = ['classic', 'perceptual', 'linear'].includes(method) ? clamp01(fill.smoothness ?? 1) / 2 : 0;
	const space = method === 'perceptual' ? 'oklab' : method === 'linear' ? 'linear' : 'srgb';
	const color = method === 'smooth' && colors.length <= 1024 ? splineRamp(colors) : segmentRamp(colors, space, bend);
	const opacities = sortedStops(fill.opacityStops, stop => [clamp01(Number(stop.opacity))]);
	return { color, opacity: opacities && segmentRamp(opacities, 'srgb', method === 'classic' ? bend : 0) };
}

/** Rounded down, but not off a pixel that is missed by a rounding error. */
const wholePixel = (value: number) => Math.floor(value + 1e-3);

/**
 * Where a gradient's ramp starts and ends: the line crosses the middle of its
 * box at its angle and ends where the box does. Photoshop rounds the middle and
 * the ends to whole pixels. All styles but linear start in the middle.
 */
function gradientLine(box: FillRect, fill: any): { x: number; y: number; dx: number; dy: number } {
	const angle = (Number(fill.angle) || 0) * Math.PI / 180, scale = Number.isFinite(fill.scale) ? Number(fill.scale) : 1;
	const width = Math.max(1, box.width), height = Math.max(1, box.height);
	const x = box.x + width * (0.5 + (Number(fill.offset?.x) || 0)), y = box.y + height * (0.5 + (Number(fill.offset?.y) || 0));
	let dx = Math.cos(angle), dy = -Math.sin(angle);
	const half = 0.5 / Math.max(Math.abs(dx) / width, Math.abs(dy) / height);
	dx *= half; dy *= half;
	const middle = [wholePixel(x), wholePixel(y)];
	let start = [wholePixel(x - dx), wholePixel(y - dy)], end = [wholePixel(x + dx), wholePixel(y + dy)];
	if (scale !== 1) {
		const across = Math.trunc(dx * scale + (dx < 0 || Object.is(dx, -0) ? -1e-3 : 1e-3)), along = Math.trunc(dy * scale + (dy < 0 || Object.is(dy, -0) ? -1e-3 : 1e-3));
		start = [middle[0] - across, middle[1] - along]; end = [middle[0] + across, middle[1] + along];
	}
	const centered = (fill.style ?? 'linear') !== 'linear', origin = centered ? middle : start;
	if (origin[0] !== end[0] || origin[1] !== end[1]) { return { x: origin[0], y: origin[1], dx: end[0] - origin[0], dy: end[1] - origin[1] }; }
	// Rounding leaves no line.
	dx *= scale; dy *= scale;
	return centered ? { x, y, dx, dy } : { x: x - dx, y: y - dy, dx: 2 * dx, dy: 2 * dy };
}

/** The place on the ramp, before clamping, of a pixel at `x`, `y` from the start of the line. */
function gradientPosition(style: string, dx: number, dy: number): ((x: number, y: number) => number) | undefined {
	const unit = 1 / (dx * dx + dy * dy);
	switch (style) {
		case 'linear': return (x, y) => (x * dx + y * dy) * unit;
		case 'reflected': return (x, y) => Math.abs(x * dx + y * dy) * unit;
		case 'radial': return (x, y) => Math.hypot(x * dx + y * dy, y * dx - x * dy) * unit;
		case 'angle': {
			const turn = (value: number) => { const part = value / (2 * Math.PI) % 1; return part < 0 ? part + 1 : part; };
			const center = turn(-Math.atan2(dy, dx));
			return (x, y) => x || y ? turn(Math.atan2(y * dx - x * dy, x * dx + y * dy)) : center;
		}
		case 'diamond': {
			let sideX = (dx + dy) / 2, sideY = (dy - dx) / 2;
			const wholeX = Math.ceil(sideX), wholeY = Math.ceil(sideY);
			if (wholeX || wholeY) { sideX = wholeX; sideY = wholeY; }
			const side = 1 / (sideX * sideX + sideY * sideY);
			return (x, y) => Math.max(Math.abs(x * sideX + y * sideY), Math.abs(y * sideX - x * sideY)) * side;
		}
		default: return undefined;
	}
}

/** Steps of the colour table that stands in for a ramp: finer than 16 bits need. */
const RAMP_STEPS = 65536;

/**
 * The pixels of a solid or gradient fill over `rect`, as RGBA with `typeMax`;
 * the gradient is laid out across `anchor`. Undefined where the fill is a
 * pattern, a noise gradient or not readable. `colorMode` is the document's:
 * grayscale (1) and duotone (8) take the fill's luminance.
 */
export function paintPsdFill(fill: any, rect: FillRect, anchor: FillRect, typeMax: 255 | 65535, colorMode = 3): Uint8Array | Uint16Array | undefined {
	const gray = colorMode === 1 || colorMode === 8;
	const allocate = (pixels: number) => typeMax === 255 ? new Uint8Array(pixels * 4) : new Uint16Array(pixels * 4);
	const store = (target: Uint8Array | Uint16Array, at: number, color: number[], opacity: number) => {
		const [r, g, b] = gray ? new Array(3).fill(0.299 * color[0] + 0.587 * color[1] + 0.114 * color[2]) : color;
		target[at] = Math.round(r * typeMax); target[at + 1] = Math.round(g * typeMax); target[at + 2] = Math.round(b * typeMax);
		target[at + 3] = Math.round(opacity * typeMax);
	};
	if (fill?.type === 'color') {
		const color = psdFillColor(fill.color);
		if (!color) { return undefined; }
		const data = allocate(rect.width * rect.height);
		store(data, 0, color, 1);
		for (let filled = 4; filled < data.length; filled *= 2) { data.copyWithin(filled, 0, Math.min(filled, data.length - filled)); }
		return data;
	}
	const ramps = fill && gradientRamps(fill, colorMode === 3), line = ramps && gradientLine(anchor, fill);
	const position = line && gradientPosition(fill.style ?? 'linear', line.dx, line.dy);
	if (!ramps || !line || !position || ![line.x, line.y, line.dx, line.dy].every(Number.isFinite)) { return undefined; }
	const data = allocate(rect.width * rect.height);
	const table = allocate(RAMP_STEPS + 1), ready = new Uint8Array(RAMP_STEPS + 1);
	for (let row = 0, target = 0; row < rect.height; row++) {
		// A pixel takes the ramp's value at its top left corner.
		const y = rect.y + row - line.y;
		for (let column = 0; column < rect.width; column++, target += 4) {
			let at = clamp01(position(rect.x + column - line.x, y));
			if (fill.reverse) { at = 1 - at; }
			const step = Math.round(at * RAMP_STEPS), source = step * 4;
			if (!ready[step]) { store(table, source, ramps.color(at), ramps.opacity ? ramps.opacity(at)[0] : 1); ready[step] = 1; }
			data[target] = table[source]; data[target + 1] = table[source + 1]; data[target + 2] = table[source + 2]; data[target + 3] = table[source + 3];
		}
	}
	return data;
}

/** Straight pieces of one subpath, within 0.002 pixels of its curves, as x, y pairs. */
function flattenSubpath(path: any): number[] {
	const knots: number[][] = path.knots.map((knot: any) => knot.points), points: number[] = [];
	const count = path.open ? knots.length - 1 : knots.length;
	for (let index = 0; index < count; index++) {
		// A knot holds the handle before it, itself and the handle after it.
		const [, , x0, y0, x1, y1] = knots[index], [x2, y2, x3, y3] = knots[(index + 1) % knots.length];
		const second = Math.max(Math.hypot(x0 - 2 * x1 + x2, y0 - 2 * y1 + y2), Math.hypot(x1 - 2 * x2 + x3, y1 - 2 * y2 + y3));
		const straight = x0 === x1 && y0 === y1 && x2 === x3 && y2 === y3;
		const steps = straight ? 1 : Math.max(1, Math.min(1000, Math.ceil(Math.sqrt(0.75 * second / 0.002)) || 1));
		for (let step = 0; step < steps; step++) {
			const t = step / steps, s = 1 - t;
			points.push(s * s * s * x0 + 3 * s * s * t * x1 + 3 * s * t * t * x2 + t * t * t * x3, s * s * s * y0 + 3 * s * s * t * y1 + 3 * s * t * t * y2 + t * t * t * y3);
		}
	}
	if (path.open) { points.push(knots[count][2], knots[count][3]); }
	return points;
}

/**
 * Adds the signed area to the right of a segment to each pixel it crosses, as
 * font rasterizers do: a running sum along a row then gives the winding number.
 */
function accumulateSegment(sums: Float64Array, stride: number, width: number, height: number, x0: number, y0: number, x1: number, y1: number): void {
	if (y0 === y1) { return; }
	const direction = y0 < y1 ? 1 : -1;
	if (direction < 0) { [x0, y0, x1, y1] = [x1, y1, x0, y0]; }
	const slope = (x1 - x0) / (y1 - y0);
	const last = Math.min(height, Math.ceil(y1));
	for (let row = Math.max(0, Math.floor(y0)); row < last; row++) {
		const top = Math.max(y0, row), bottom = Math.min(y1, row + 1);
		if (bottom <= top) { continue; }
		let from = x0 + (top - y0) * slope, to = x0 + (bottom - y0) * slope;
		if (from > to) { [from, to] = [to, from]; }
		const rise = (bottom - top) * direction, base = row * stride;
		const firstCell = Math.floor(from), lastCell = Math.max(firstCell, Math.ceil(to) - 1);
		if (lastCell < 0) { sums[base] += rise; continue; }
		if (firstCell >= width) { continue; }
		// The share of the rise in each cell between the two ends, and how much
		// of the cell lies right of it.
		const perX = to > from ? rise / (to - from) : 0;
		if (from < 0) { sums[base] += -from * perX; }
		for (let cell = Math.max(0, firstCell); cell <= lastCell && cell < width; cell++) {
			const left = Math.max(from, cell), right = Math.min(to, cell + 1);
			const part = to > from ? (right - left) * perX : rise, share = (left + right) / 2 - cell;
			sums[base + cell] += part * (1 - share); sums[base + cell + 1] += part * share;
		}
	}
}

/**
 * The coverage of a vector mask from 0 to 255 over `rect`, or undefined if it
 * hides nothing. Paths fill by the even-odd rule, whichever way they wind.
 */
export function rasterizeVectorMask(vectorMask: any, rect: FillRect): Uint8Array | undefined {
	const paths: any[] = vectorMask?.paths || [];
	if (!paths.length && !vectorMask?.fillStartsWithAllPixels !== !!vectorMask?.invert) { return undefined; }
	// Subpaths without an operation of their own belong to the one before.
	const components: any[][] = [];
	for (const path of paths) {
		if (path.operation === undefined && components.length) { components[components.length - 1].push(path); } else { components.push([path]); }
	}
	const { width, height } = rect, stride = width + 1;
	const coverage = new Float32Array(width * height), sums = new Float64Array(stride * height);
	if (!paths.length && vectorMask.fillStartsWithAllPixels) { coverage.fill(1); }
	components.forEach((component, order) => {
		sums.fill(0);
		for (const path of component) {
			if (path.knots.length < 2) { continue; }
			const points = flattenSubpath(path);
			if (!points.every(Number.isFinite)) { continue; }
			for (let index = 0; index < points.length; index += 2) {
				const next = (index + 2) % points.length;
				accumulateSegment(sums, stride, width, height, points[index] - rect.x, points[index + 1] - rect.y, points[next] - rect.x, points[next + 1] - rect.y);
			}
		}
		const operation = component[0].operation ?? 'combine';
		const startsFull = order === 0 && (operation === 'subtract' || operation === 'intersect');
		for (let row = 0, target = 0; row < height; row++) {
			let winding = 0;
			for (let column = 0; column < width; column++, target++) {
				winding += sums[row * stride + column];
				const plane = 1 - Math.abs(Math.abs(winding) % 2 - 1), below = startsFull ? 1 - coverage[target] : coverage[target];
				coverage[target] = operation === 'exclude' ? below + plane - 2 * below * plane
					: operation === 'subtract' ? Math.max(0, below - plane)
						: operation === 'intersect' ? below * plane : below + plane - below * plane;
			}
		}
	});
	const inverted = !!vectorMask.invert;
	return Uint8Array.from(coverage, value => Math.round(clamp01(inverted ? 1 - value : value) * 255));
}

/** The extremes of one axis of a cubic curve between its ends. */
function curveExtremes(p0: number, p1: number, p2: number, p3: number): number[] {
	const a = -p0 + 3 * p1 - 3 * p2 + p3, b = 2 * (p0 - 2 * p1 + p2), c = p1 - p0, root = Math.sqrt(b * b - 4 * a * c);
	const at = Math.abs(a) < 1e-12 ? [-c / b] : [(-b + root) / (2 * a), (-b - root) / (2 * a)];
	return at.filter(t => t > 0 && t < 1).map(t => { const s = 1 - t; return s * s * s * p0 + 3 * s * s * t * p1 + 3 * s * t * t * p2 + t * t * t * p3; });
}

/** The bounds of a vector mask's curves in document pixels, or undefined without any. */
export function vectorMaskBounds(vectorMask: any): FillRect | undefined {
	const bounds = [Infinity, Infinity, -Infinity, -Infinity];
	for (const path of vectorMask?.paths || []) {
		path.knots.forEach(({ points }: { points: number[] }, index: number) => {
			const next = path.knots[index + 1]?.points ?? (path.open ? undefined : path.knots[0].points);
			for (const axis of [0, 1]) {
				const extremes = next ? curveExtremes(points[2 + axis], points[4 + axis], next[axis], next[2 + axis]) : [];
				bounds[axis] = Math.min(bounds[axis], points[2 + axis], ...extremes);
				bounds[2 + axis] = Math.max(bounds[2 + axis], points[2 + axis], ...extremes);
			}
		});
	}
	// Paths are stored in steps of a 2^24th of the document, so a point on a
	// pixel's edge can miss it by that much.
	const [left, top, right, bottom] = bounds.map(value => Math.abs(value - Math.round(value)) < 3e-4 ? Math.round(value) : value);
	return left <= right && top <= bottom ? { x: left, y: top, width: right - left, height: bottom - top } : undefined;
}
