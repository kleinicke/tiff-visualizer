/**
 * Measuring an image too large to hold whole, of which a smaller level is
 * decoded. ROIs are in pixels of the whole image. Shape and position are
 * measured there; intensities come from the smaller level at first and from the
 * stored pixels once the rectangle around the ROI has been read.
 */
import { roiBounds, roiOutline } from './geometry.js';
import type { Calibration, LineRoi, MaskRoi, MeasurementRow, PointRoi, PolygonRoi, RectRoi, Roi } from './types.js';

export interface Rect { x: number; y: number; width: number; height: number }

/** ROIs of at most this many pixels are measured on the stored pixels. */
export const EXACT_MAX_PIXELS = 16_000_000;

/** The pixels of a `width` × `height` image that an ROI can touch, or null outside it. */
export function roiReach(roi: Roi, { width, height }: { width: number; height: number }): Rect | null {
	const outline = roi.kind === 'rect' || roi.kind === 'ellipse' ? roiOutline(roi) : [];
	const bounds = roiBounds(outline.length ? { ...roi, kind: 'polygon', points: outline } as PolygonRoi : roi);
	// A line averages a band around it, and samples between pixel centres.
	const margin = 1 + ((roi as LineRoi).lineWidth ?? 0) / 2;
	const x = Math.max(0, Math.floor(bounds.x - margin)), y = Math.max(0, Math.floor(bounds.y - margin));
	const right = Math.min(width, Math.ceil(bounds.x + bounds.width + margin)), bottom = Math.min(height, Math.ceil(bounds.y + bounds.height + margin));
	return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

const mapPoints = (points: number[], place: (value: number, axis: number) => number) => points.map((value, i) => place(value, i % 2));

/** The ROI in the pixels of a level that is `sx` by `sy` times the size of the image. */
export function scaleRoi(roi: Roi, sx: number, sy: number): Roi {
	const scale = [sx, sy];
	switch (roi.kind) {
		case 'rect':
		case 'ellipse':
			// A turned shape is no longer one of its kind when the axes scale differently.
			return roi.angle
				? { ...roi, kind: 'polygon', points: mapPoints(roiOutline(roi), (value, axis) => value * scale[axis]) } as PolygonRoi
				: { ...roi, x: roi.x * sx, y: roi.y * sy, width: roi.width * sx, height: roi.height * sy };
		case 'mask': return scaleMask(roi, sx, sy);
		// Points name a pixel by its index, not by a position in it.
		case 'point': return { ...roi, points: mapPoints(roi.points, (value, axis) => Math.floor((Math.round(value) + 0.5) * scale[axis])) };
		case 'line':
		case 'polyline': return { ...roi, points: mapPoints(roi.points, (value, axis) => value * scale[axis]), lineWidth: (roi.lineWidth ?? 1) * Math.sqrt(sx * sy) };
		default: return { ...roi, points: mapPoints(roi.points, (value, axis) => value * scale[axis]) };
	}
}

function scaleMask(roi: MaskRoi, sx: number, sy: number): MaskRoi {
	const x = Math.floor(roi.x * sx), y = Math.floor(roi.y * sy);
	const width = Math.ceil((roi.x + roi.width) * sx) - x, height = Math.ceil((roi.y + roi.height) * sy) - y;
	const mask = new Uint8Array(width * height);
	for (let row = 0; row < height; row++) {
		const from = Math.floor((y + row + 0.5) / sy) - roi.y;
		if (from < 0 || from >= roi.height) { continue; }
		for (let column = 0; column < width; column++) {
			const at = Math.floor((x + column + 0.5) / sx) - roi.x;
			if (at >= 0 && at < roi.width) { mask[row * width + column] = roi.mask[from * roi.width + at]; }
		}
	}
	return { ...roi, x, y, width, height, mask };
}

/** The ROI relative to a rectangle of the image that starts at `x`, `y`. */
export function roiWithin(roi: Roi, { x, y }: Rect): Roi {
	if (roi.kind === 'rect' || roi.kind === 'ellipse' || roi.kind === 'mask') {
		return { ...roi, x: roi.x - x, y: roi.y - y } as RectRoi;
	}
	const start = [x, y];
	return { ...roi, points: mapPoints((roi as PointRoi).points, (value, axis) => value - start[axis]) } as Roi;
}

/** Turn a row measured in that rectangle back into one of the image. */
export function rowOfImage(row: MeasurementRow, { x, y }: Rect, calibration: Calibration): MeasurementRow {
	const moved = { ...row };
	const move = (keys: (keyof MeasurementRow)[], by: number) => {
		for (const key of keys) { if (typeof moved[key] === 'number') { (moved[key] as number) += by; } }
	};
	move(['bx', 'centroidX', 'centerOfMassX', 'feretX'], x * (calibration.pixelWidth || 1));
	move(['by', 'centroidY', 'centerOfMassY', 'feretY'], y * (calibration.pixelHeight || 1));
	return moved;
}
