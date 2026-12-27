"use strict";

import {
	convexHull,
	distanceToPolyline,
	feretDiameters,
	fitEllipse,
	maskPerimeter,
	pixelCorners,
	polygonArea,
	polygonPerimeter,
	polylineLength,
	rasterizeRoi,
	roiOutline,
} from './geometry.js';
import { EXACT_MAX_PIXELS, roiReach, scaleRoi } from './reduced.js';
import {
	channelSamples,
	isAreaKind,
	isLineKind,
	measuredSampleAt,
	type Calibration,
	type LineRoi,
	type MeasurementRow,
	type MeasurementSource,
	type PointRoi,
	type Roi,
	type RoiMask,
} from './types.js';

/**
 * Turning an ROI into numbers.
 *
 * Two invariants hold throughout:
 *
 * 1. **Intensity statistics run on raw sample values.** Never on the displayed
 *    canvas, never after normalisation/gamma/colormap. A measurement that
 *    changes when the user drags the brightness slider is worthless, and
 *    silently reporting display values is a well-known source of wrong numbers
 *    in other tools.
 * 2. **Non-finite samples are excluded, not coerced.** NaN and ±Infinity are
 *    counted separately and reported, using the same `Number.isFinite` guard
 *    the render and histogram paths use. A declared no-data value is excluded
 *    and counted with them, as those paths also do. Treating NaN as 0 would quietly bias
 *    every mean in a float image.
 */

export interface IntensityStats {
	count: number;
	nonFiniteCount: number;
	mean: number;
	stdDev: number;
	min: number;
	max: number;
	sum: number;
	median: number;
	mode: number;
	skewness: number;
	kurtosis: number;
	/** Intensity-weighted centre, in image pixels. */
	centerOfMassX: number;
	centerOfMassY: number;
}

const EMPTY_STATS: IntensityStats = {
	count: 0, nonFiniteCount: 0, mean: NaN, stdDev: NaN, min: NaN, max: NaN,
	sum: 0, median: NaN, mode: NaN, skewness: NaN, kurtosis: NaN,
	centerOfMassX: NaN, centerOfMassY: NaN,
};

/**
 * Intensity statistics over a rasterised region for one channel.
 *
 * Mean and variance use Welford's algorithm: a naive sum of squares loses most
 * of its significant digits on 32-bit float images whose values sit far from
 * zero, which is common for scientific data stored in physical units.
 */
export function measureIntensity(
	source: MeasurementSource,
	region: RoiMask,
	channel: number,
): IntensityStats {
	if (region.count === 0) { return { ...EMPTY_STATS }; }

	const values = new Float64Array(region.count);
	let n = 0;
	let nonFinite = 0;
	let min = Infinity;
	let max = -Infinity;
	let mean = 0;
	let m2 = 0;
	let sum = 0;
	let weightedX = 0;
	let weightedY = 0;
	let weightSum = 0;

	// measuredSampleAt with its storage lookup hoisted out of the sweep.
	const { array: samples, stride, offset } = channelSamples(source, channel);
	const nodata = source.nodataValue;
	const sourceWidth = source.width;
	for (let row = 0; row < region.height; row++) {
		const imageY = region.y + row;
		for (let col = 0; col < region.width; col++) {
			if (!region.mask[row * region.width + col]) { continue; }
			const imageX = region.x + col;
			const sample = samples ? Number(samples[(imageY * sourceWidth + imageX) * stride + offset]) : NaN;
			const value = sample === nodata ? NaN : sample;
			if (!Number.isFinite(value)) { nonFinite++; continue; }

			values[n] = value;
			n++;
			sum += value;
			if (value < min) { min = value; }
			if (value > max) { max = value; }
			const delta = value - mean;
			mean += delta / n;
			m2 += delta * (value - mean);

			// Negative samples would flip the weighting; offsetting by the running
			// minimum is not possible in one pass, so the centre of mass is
			// computed from a second pass below when any negative value occurs.
			weightedX += value * imageX;
			weightedY += value * imageY;
			weightSum += value;
		}
	}

	if (n === 0) { return { ...EMPTY_STATS, nonFiniteCount: nonFinite }; }

	const variance = n > 1 ? m2 / (n - 1) : 0;
	const stdDev = Math.sqrt(Math.max(0, variance));

	// Higher moments need a second pass; they are cheap next to the mask walk.
	let m3 = 0;
	let m4 = 0;
	for (let i = 0; i < n; i++) {
		const d = values[i] - mean;
		m3 += d * d * d;
		m4 += d * d * d * d;
	}
	const populationVariance = m2 / n;
	const sigma = Math.sqrt(Math.max(0, populationVariance));
	const skewness = sigma > 0 ? (m3 / n) / (sigma * sigma * sigma) : 0;
	const kurtosis = sigma > 0 ? (m4 / n) / (populationVariance * populationVariance) - 3 : 0;

	// Reorders `values`, which nothing below reads again.
	const { median, mode } = medianAndMode(values, n, min, max);

	// If any sample is negative, redo the centre of mass with the minimum shifted
	// to zero so weights stay non-negative and the result stays inside the ROI.
	let comX = weightSum !== 0 ? weightedX / weightSum : NaN;
	let comY = weightSum !== 0 ? weightedY / weightSum : NaN;
	if (min < 0) {
		let shiftedWeight = 0;
		let shiftedX = 0;
		let shiftedY = 0;
		for (let row = 0; row < region.height; row++) {
			const imageY = region.y + row;
			for (let col = 0; col < region.width; col++) {
				if (!region.mask[row * region.width + col]) { continue; }
				const imageX = region.x + col;
				const sample = samples ? Number(samples[(imageY * sourceWidth + imageX) * stride + offset]) : NaN;
				const value = sample === nodata ? NaN : sample;
				if (!Number.isFinite(value)) { continue; }
				const weight = value - min;
				shiftedWeight += weight;
				shiftedX += weight * imageX;
				shiftedY += weight * imageY;
			}
		}
		comX = shiftedWeight > 0 ? shiftedX / shiftedWeight : NaN;
		comY = shiftedWeight > 0 ? shiftedY / shiftedWeight : NaN;
	}

	return {
		count: n,
		nonFiniteCount: nonFinite,
		mean,
		stdDev,
		min,
		max,
		sum,
		median,
		mode,
		skewness,
		kurtosis,
		centerOfMassX: comX,
		centerOfMassY: comY,
	};
}

/** Whole-number samples spanning at most this many values are counted, not sorted. */
const COUNTING_RANGE = 1 << 20;

/**
 * Median and mode of the first `n` finite `values`, exactly as sorting them
 * and reading `estimateMode` would give, signed zeros included, without the
 * O(n log n) sort: a full-image ROI on a 6000x6000 image spent 4.4 s sorting.
 * Whole numbers over a modest range are counted; other data selects the median
 * in linear time and bins the mode, which needs no order. Whole numbers over a
 * wide range still sort, because their exact mode needs runs.
 *
 * `min`/`max` are the running extremes the caller found. Reorders `values`.
 */
export function medianAndMode(
	values: Float64Array,
	n: number,
	min: number,
	max: number,
): { median: number; mode: number } {
	if (n === 0) { return { median: NaN, mode: NaN }; }
	let integral = true;
	let negatives = 0;
	let negativeZeros = 0;
	for (let i = 0; i < n; i++) {
		const value = values[i];
		if (integral && !Number.isInteger(value)) { integral = false; }
		if (value < 0) { negatives++; } else if (value === 0 && 1 / value < 0) { negativeZeros++; }
	}
	// Ascending order puts -0 before +0; a zero's sign follows its position.
	const signed = (value: number, index: number) =>
		value === 0 && index >= negatives && index < negatives + negativeZeros ? -0 : value === 0 ? 0 : value;
	const lower = n % 2 === 1 ? (n - 1) / 2 : n / 2 - 1;
	const upper = n % 2 === 1 ? lower : n / 2;
	const median = (a: number, b: number) => n % 2 === 1 ? signed(a, lower) : (signed(a, lower) + signed(b, upper)) / 2;
	const flatMode = (fallback: () => number) =>
		!Number.isFinite(min) || !Number.isFinite(max) ? NaN : max === min ? min : fallback();

	if (integral && max - min < COUNTING_RANGE) {
		const counts = new Uint32Array(max - min + 1);
		for (let i = 0; i < n; i++) { counts[values[i] - min]++; }
		let lowerValue = NaN;
		let upperValue = NaN;
		let best = 0;
		for (let bin = 0, seen = 0; bin < counts.length; bin++) {
			const count = counts[bin];
			if (count === 0) { continue; }
			if (seen <= lower && lower < seen + count) { lowerValue = min + bin; }
			if (seen <= upper && upper < seen + count) { upperValue = min + bin; }
			if (count > counts[best]) { best = bin; }
			seen += count;
		}
		// The last element of the winning run: +0 if the run holds one.
		const modeValue = min + best;
		const mode = modeValue === 0 ? (counts[best] > negativeZeros ? 0 : -0) : modeValue;
		return { median: median(lowerValue, upperValue), mode: flatMode(() => mode) };
	}
	if (integral) {
		const sorted = values.slice(0, n).sort();
		return { median: median(sorted[lower], sorted[upper]), mode: estimateMode(sorted, n, min, max) };
	}
	const upperValue = selectKth(values, n, upper);
	let lowerValue = upperValue;
	if (lower !== upper) {
		// Everything before the selected index is no larger than it.
		lowerValue = -Infinity;
		for (let i = 0; i < upper; i++) { if (values[i] > lowerValue) { lowerValue = values[i]; } }
	}
	// No fractional sample means estimateMode's binning; that needs no order.
	return { median: median(lowerValue, upperValue), mode: flatMode(() => binnedMode(values, n, min, max)) };
}

/** The `k`-th smallest of `values[0..n)` by value, partially reordering them. */
function selectKth(values: Float64Array, n: number, k: number): number {
	let lo = 0;
	let hi = n - 1;
	let rounds = 0;
	const limit = 2 * Math.ceil(Math.log2(n + 1)) + 16;
	while (hi > lo) {
		if (hi - lo < 32 || ++rounds > limit) {
			values.subarray(lo, hi + 1).sort();
			return values[k];
		}
		const x = values[lo], y = values[(lo + hi) >>> 1], z = values[hi];
		const pivot = x < y ? (y < z ? y : x < z ? z : x) : (x < z ? x : y < z ? z : y);
		// Three-way partition keeps repeated values from degrading the split.
		let lt = lo, i = lo, gt = hi;
		while (i <= gt) {
			const value = values[i];
			if (value < pivot) { values[i] = values[lt]; values[lt] = value; lt++; i++; }
			else if (value > pivot) { values[i] = values[gt]; values[gt] = value; gt--; }
			else { i++; }
		}
		if (k < lt) { hi = lt - 1; } else if (k > gt) { lo = gt + 1; } else { return pivot; }
	}
	return values[k];
}

/**
 * Most frequent value. Whole-number samples (integer images, labels, counts)
 * report the exact most frequent value, as ImageJ does for 8- and 16-bit
 * images; ties go to the smallest value. Fractional data, where no two
 * samples need repeat, is binned at 256 levels like ImageJ's float mode.
 */
function estimateMode(sorted: Float64Array, n: number, min: number, max: number): number {
	if (n === 0 || !Number.isFinite(min) || !Number.isFinite(max)) { return NaN; }
	if (max === min) { return min; }
	const exact = exactIntegerMode(sorted, n);
	if (exact !== null) { return exact; }
	return binnedMode(sorted, n, min, max);
}

/** estimateMode's 256-level binning for fractional data; any order of samples. */
function binnedMode(samples: Float64Array, n: number, min: number, max: number): number {
	const bins = 256;
	const counts = new Int32Array(bins);
	const scale = bins / (max - min);
	for (let i = 0; i < n; i++) {
		let bin = Math.floor((samples[i] - min) * scale);
		if (bin >= bins) { bin = bins - 1; }
		if (bin < 0) { bin = 0; }
		counts[bin]++;
	}
	let bestBin = 0;
	for (let i = 1; i < bins; i++) { if (counts[i] > counts[bestBin]) { bestBin = i; } }
	return min + (bestBin + 0.5) / scale;
}

/** The most frequent value of sorted whole numbers, or null if any is fractional. */
function exactIntegerMode(sorted: Float64Array, n: number): number | null {
	let best = sorted[0], bestRun = 0, run = 0;
	for (let i = 0; i < n; i++) {
		const value = sorted[i];
		if (!Number.isInteger(value)) { return null; }
		run = i > 0 && value === sorted[i - 1] ? run + 1 : 1;
		if (run > bestRun) { bestRun = run; best = value; }
	}
	return best;
}

/**
 * Calibrated arc length at each profile sample. `distance` is in pixels along
 * the polyline; with pixels that are not square a segment's calibrated length
 * depends on its direction, so it cannot be one factor times the pixel distance.
 */
export function calibratedProfileDistances(
	points: number[],
	distance: ArrayLike<number>,
	pixelWidth: number,
	pixelHeight: number,
): Float64Array {
	const n = Math.floor(points.length / 2);
	const result = new Float64Array(distance.length);
	let segment = 0;
	let pixelStart = 0;
	let calibratedStart = 0;
	for (let s = 0; s < distance.length; s++) {
		for (;;) {
			if (segment + 1 >= n) { break; }
			const dx = points[(segment + 1) * 2] - points[segment * 2];
			const dy = points[(segment + 1) * 2 + 1] - points[segment * 2 + 1];
			const pixelLength = Math.hypot(dx, dy);
			const calibratedLength = Math.hypot(dx * pixelWidth, dy * pixelHeight);
			const last = segment + 2 >= n;
			if (distance[s] <= pixelStart + pixelLength || last) {
				const t = pixelLength > 0 ? (distance[s] - pixelStart) / pixelLength : 0;
				result[s] = calibratedStart + t * calibratedLength;
				break;
			}
			pixelStart += pixelLength;
			calibratedStart += calibratedLength;
			segment++;
		}
	}
	return result;
}

/**
 * Sample values along a line ROI.
 *
 * A `lineWidth` above 1 averages a perpendicular band, which is the standard
 * way to suppress noise in a profile without blurring the image itself. Samples
 * use bilinear interpolation except when the line is axis-aligned and one pixel
 * wide, where exact pixel values are returned — interpolating there would
 * invent values a user can otherwise verify with the pixel inspector.
 */
export function sampleLineProfile(
	source: MeasurementSource,
	roi: LineRoi,
	channel: number,
): { distance: Float64Array; value: Float64Array } {
	const points = roi.points || [];
	const n = Math.floor(points.length / 2);
	if (n < 2) { return { distance: new Float64Array(0), value: new Float64Array(0) }; }
	if (source.fullSize) {
		const { width, height } = source.fullSize;
		const line = scaleRoi(roi, source.width / width, source.height / height) as LineRoi;
		const profile = sampleLineProfile({ ...source, fullSize: undefined }, line, channel);
		const toImage = polylineLength(points) / (polylineLength(line.points) || 1);
		return { ...profile, distance: profile.distance.map(distance => distance * toImage) };
	}

	const lineWidth = Math.max(1, Math.round(roi.lineWidth || 1));
	const totalLength = polylineLength(points);
	const sampleCount = Math.max(2, Math.round(totalLength) + 1);
	const distance = new Float64Array(sampleCount);
	const value = new Float64Array(sampleCount);

	// Cumulative arc length per vertex, so a parameter maps to the right segment.
	const cumulative = new Float64Array(n);
	for (let i = 1; i < n; i++) {
		cumulative[i] = cumulative[i - 1] + Math.hypot(
			points[i * 2] - points[(i - 1) * 2],
			points[i * 2 + 1] - points[(i - 1) * 2 + 1],
		);
	}

	let segment = 0;
	for (let s = 0; s < sampleCount; s++) {
		const target = (s / (sampleCount - 1)) * totalLength;
		while (segment + 2 < n && cumulative[segment + 1] < target) { segment++; }
		const segStart = cumulative[segment];
		const segEnd = cumulative[segment + 1];
		const t = segEnd > segStart ? (target - segStart) / (segEnd - segStart) : 0;
		const ax = points[segment * 2], ay = points[segment * 2 + 1];
		const bx = points[(segment + 1) * 2], by = points[(segment + 1) * 2 + 1];
		// ROI coordinates put pixel i over [i, i + 1); the sampler puts its
		// centre at i. Without the shift a line through the middle of a row
		// read half of the next row as well.
		const px = ax + t * (bx - ax) - 0.5;
		const py = ay + t * (by - ay) - 0.5;

		let accumulated = 0;
		let used = 0;
		if (lineWidth <= 1) {
			const v = sampleBilinear(source, px, py, channel);
			if (Number.isFinite(v)) { accumulated = v; used = 1; }
		} else {
			// Unit normal of this segment.
			const dx = bx - ax, dy = by - ay;
			const len = Math.hypot(dx, dy) || 1;
			const nx = -dy / len, ny = dx / len;
			for (let k = 0; k < lineWidth; k++) {
				const offset = k - (lineWidth - 1) / 2;
				const v = sampleBilinear(source, px + nx * offset, py + ny * offset, channel);
				if (Number.isFinite(v)) { accumulated += v; used++; }
			}
		}
		distance[s] = target;
		value[s] = used > 0 ? accumulated / used : NaN;
	}

	return { distance, value };
}

/** Bilinear sample with edge clamping; returns NaN outside the image. */
export function sampleBilinear(source: MeasurementSource, x: number, y: number, channel: number): number {
	if (!(x >= -0.5) || !(y >= -0.5) || x > source.width - 0.5 || y > source.height - 0.5) { return NaN; }
	const fx = Math.min(Math.max(x, 0), source.width - 1);
	const fy = Math.min(Math.max(y, 0), source.height - 1);
	const x0 = Math.floor(fx);
	const y0 = Math.floor(fy);
	const x1 = Math.min(x0 + 1, source.width - 1);
	const y1 = Math.min(y0 + 1, source.height - 1);
	const tx = fx - x0;
	const ty = fy - y0;

	const v00 = measuredSampleAt(source, x0, y0, channel);
	const v10 = measuredSampleAt(source, x1, y0, channel);
	const v01 = measuredSampleAt(source, x0, y1, channel);
	const v11 = measuredSampleAt(source, x1, y1, channel);
	// Interpolating across a NaN would spread it; fall back to nearest instead.
	if (!Number.isFinite(v00) || !Number.isFinite(v10) || !Number.isFinite(v01) || !Number.isFinite(v11)) {
		return measuredSampleAt(source, Math.round(fx), Math.round(fy), channel);
	}
	const top = v00 + tx * (v10 - v00);
	const bottom = v01 + tx * (v11 - v01);
	return top + ty * (bottom - top);
}

/**
 * The channel-independent part of an area ROI's row (raster, size, shape
 * descriptors), computed once and shared by every channel measured.
 */
function measureAreaGeometry(
	roi: Roi,
	source: MeasurementSource,
	pixelWidth: number,
	pixelHeight: number,
): { region: RoiMask; geometry: Partial<MeasurementRow> } {
	const region = rasterizeRoi(roi, source.width, source.height);
	const geometry: Partial<MeasurementRow> = {};
	geometry.pixelCount = region.count;
	geometry.area = region.count * pixelWidth * pixelHeight;
	geometry.bx = region.x * pixelWidth;
	geometry.by = region.y * pixelHeight;
	geometry.width = region.width * pixelWidth;
	geometry.height = region.height * pixelHeight;

	if (region.count === 0) { return { region, geometry }; }

	// Perimeter: analytic for shapes that have one, traced for raster regions.
	if (roi.kind === 'rect' || roi.kind === 'polygon' || roi.kind === 'freehand') {
		geometry.perimeter = polygonPerimeter(roiOutline(roi), pixelWidth, pixelHeight);
	} else if (roi.kind === 'ellipse') {
		geometry.perimeter = polygonPerimeter(roiOutline(roi), pixelWidth, pixelHeight);
	} else {
		geometry.perimeter = maskPerimeter(region, pixelWidth, pixelHeight);
	}

	const ellipse = fitEllipse(region, pixelWidth, pixelHeight);
	geometry.major = ellipse.major;
	geometry.minor = ellipse.minor;
	geometry.angle = ellipse.angle;
	geometry.centroidX = ellipse.centroidX * pixelWidth;
	geometry.centroidY = ellipse.centroidY * pixelHeight;

	// Hull-derived descriptors come from the outline for vector ROIs and from
	// the traced contour for raster ones, so both see a real boundary.
	const outline = roi.kind === 'mask' ? pixelCorners(roiOutline(roi)) : roiOutline(roi);
	if (outline.length >= 6) {
		const feret = feretDiameters(outline, pixelWidth, pixelHeight);
		geometry.feret = feret.feret;
		geometry.minFeret = feret.minFeret;
		geometry.feretAngle = feret.feretAngle;
		geometry.feretX = feret.feretX * pixelWidth;
		geometry.feretY = feret.feretY * pixelHeight;

		const hull = convexHull(outline);
		const hullArea = polygonArea(hull, pixelWidth, pixelHeight);
		geometry.solidity = hullArea > 0 ? (geometry.area as number) / hullArea : NaN;
	}

	if (geometry.perimeter && geometry.perimeter > 0) {
		// Clamped at 1: digitisation can push a near-circular region marginally
		// above it, and reporting circularity > 1 only ever confuses.
		geometry.circularity = Math.min(1, (4 * Math.PI * (geometry.area as number)) / (geometry.perimeter * geometry.perimeter));
	}
	if (geometry.minor && geometry.minor > 0) { geometry.aspectRatio = (geometry.major as number) / geometry.minor; }
	if (geometry.major && geometry.major > 0) {
		geometry.roundness = (4 * (geometry.area as number)) / (Math.PI * geometry.major * geometry.major);
	}

	return { region, geometry };
}

/**
 * Measure one ROI on one channel, producing a fully populated row.
 *
 * Geometry is calibrated here; intensities deliberately are not, because a
 * pixel value in µm-calibrated space is still just a pixel value.
 */
export function measureRoi(
	roi: Roi,
	source: MeasurementSource,
	calibration: Calibration,
	channel: number,
	/** Shared across the channels of one ROI so its geometry is computed once. */
	shared?: { shape?: { region: RoiMask; geometry: Partial<MeasurementRow> } },
): MeasurementRow {
	if (source.fullSize) { return measureReduced(roi, source, source.fullSize, calibration, channel); }
	const pixelWidth = calibration.pixelWidth || 1;
	const pixelHeight = calibration.pixelHeight || 1;

	const row: MeasurementRow = {
		roiId: roi.id,
		roiName: roi.name,
		roiKind: roi.kind,
		group: roi.group,
		channel,
		page: source.page,
		fileName: source.fileName,
	};

	if (roi.kind === 'point') {
		const points = (roi as PointRoi).points || [];
		const count = Math.floor(points.length / 2);
		row.pixelCount = count;
		if (count > 0) {
			let sumX = 0, sumY = 0;
			let intensitySum = 0;
			let finite = 0;
			let nonFinite = 0;
			let min = Infinity, max = -Infinity;
			for (let i = 0; i < count; i++) {
				const px = Math.round(points[i * 2]);
				const py = Math.round(points[i * 2 + 1]);
				sumX += px; sumY += py;
				const value = measuredSampleAt(source, px, py, channel);
				if (Number.isFinite(value)) {
					intensitySum += value;
					finite++;
					if (value < min) { min = value; }
					if (value > max) { max = value; }
				} else {
					nonFinite++;
				}
			}
			// Pixel centres, as for area ROIs.
			row.centroidX = (sumX / count + 0.5) * pixelWidth;
			row.centroidY = (sumY / count + 0.5) * pixelHeight;
			row.mean = finite > 0 ? intensitySum / finite : NaN;
			row.min = finite > 0 ? min : NaN;
			row.max = finite > 0 ? max : NaN;
			row.nonFiniteCount = nonFinite;
		}
		return row;
	}

	if (isLineKind(roi.kind)) {
		const line = roi as LineRoi;
		row.length = polylineLength(line.points || [], pixelWidth, pixelHeight);
		const profile = sampleLineProfile(source, line, channel);
		let sum = 0, finite = 0, min = Infinity, max = -Infinity;
		let mean = 0, m2 = 0;
		let nonFinite = 0;
		for (let i = 0; i < profile.value.length; i++) {
			const v = profile.value[i];
			if (!Number.isFinite(v)) { nonFinite++; continue; }
			finite++;
			sum += v;
			if (v < min) { min = v; }
			if (v > max) { max = v; }
			const delta = v - mean;
			mean += delta / finite;
			m2 += delta * (v - mean);
		}
		row.pixelCount = finite;
		row.nonFiniteCount = nonFinite;
		row.mean = finite > 0 ? mean : NaN;
		row.stdDev = finite > 1 ? Math.sqrt(m2 / (finite - 1)) : 0;
		row.min = finite > 0 ? min : NaN;
		row.max = finite > 0 ? max : NaN;
		row.rawIntegratedDensity = sum;
		// The angle of a straight line is worth reporting; a polyline has none.
		const points = line.points || [];
		if (points.length === 4) {
			let angle = Math.atan2(-(points[3] - points[1]) * pixelHeight, (points[2] - points[0]) * pixelWidth) * 180 / Math.PI;
			if (angle < 0) { angle += 180; }
			row.angle = angle;
		}
		return row;
	}

	if (!isAreaKind(roi.kind)) { return row; }

	const shape = shared?.shape ?? measureAreaGeometry(roi, source, pixelWidth, pixelHeight);
	if (shared) { shared.shape = shape; }
	const { region } = shape;
	Object.assign(row, shape.geometry);
	if (region.count === 0) { return row; }

	const intensity = measureIntensity(source, region, channel);
	row.mean = intensity.mean;
	row.stdDev = intensity.stdDev;
	row.min = intensity.min;
	row.max = intensity.max;
	row.median = intensity.median;
	row.mode = intensity.mode;
	row.skewness = intensity.skewness;
	row.kurtosis = intensity.kurtosis;
	row.nonFiniteCount = intensity.nonFiniteCount;
	row.rawIntegratedDensity = intensity.sum;
	row.integratedDensity = (row.area as number) * intensity.mean;
	// Weighted pixel indices; their centres are half a pixel in.
	row.centerOfMassX = (intensity.centerOfMassX + 0.5) * pixelWidth;
	row.centerOfMassY = (intensity.centerOfMassY + 0.5) * pixelHeight;

	return row;
}

/** Measure an ROI of an image of which only a smaller level is decoded; see `reduced.ts`. */
function measureReduced(
	roi: Roi, level: MeasurementSource, full: { width: number; height: number }, calibration: Calibration, channel: number,
): MeasurementRow {
	const pixelWidth = calibration.pixelWidth || 1;
	const pixelHeight = calibration.pixelHeight || 1;
	const sx = level.width / full.width, sy = level.height / full.height;
	const plain: MeasurementSource = { ...level, fullSize: undefined };
	const scaled = scaleRoi(roi, sx, sy);
	const row = measureRoi(scaled, plain, { ...calibration, pixelWidth: pixelWidth / sx, pixelHeight: pixelHeight / sy }, channel);
	row.roiKind = roi.kind;
	const stored = (samples: number | undefined) => Math.round((samples ?? 0) / (sx * sy));
	if (roi.kind === 'point') {
		const count = row.pixelCount ?? 0;
		const mean = (axis: number) => roi.points.reduce((sum, value, i) => i % 2 === axis && i < count * 2 ? sum + Math.round(value) : sum, 0) / count;
		if (count) {
			row.centroidX = (mean(0) + 0.5) * pixelWidth;
			row.centroidY = (mean(1) + 0.5) * pixelHeight;
		}
	} else if (isLineKind(roi.kind)) {
		row.pixelCount = Math.round(polylineLength((roi as LineRoi).points || [])) + 1;
		row.rawIntegratedDensity = (row.mean ?? NaN) * row.pixelCount;
	} else {
		const reach = roiReach(roi, full);
		if (!reach || reach.width * reach.height <= EXACT_MAX_PIXELS) {
			Object.assign(row, measureAreaGeometry(roi, { ...plain, ...full }, pixelWidth, pixelHeight).geometry);
		} else {
			row.pixelCount = stored(row.pixelCount);
		}
		if (row.mean === undefined && row.pixelCount && reach) {
			// Smaller than one pixel of the level: the one that covers it.
			const x = Math.floor((reach.x + reach.width / 2) * sx), y = Math.floor((reach.y + reach.height / 2) * sy);
			row.mean = row.min = row.max = row.median = row.mode = measuredSampleAt(plain, x, y, channel);
			row.stdDev = 0;
		}
		row.nonFiniteCount = stored(row.nonFiniteCount);
		row.integratedDensity = (row.area ?? NaN) * (row.mean ?? NaN);
		row.rawIntegratedDensity = (row.mean ?? NaN) * (row.pixelCount ?? NaN);
	}
	row.intensityReduction = Math.round(1 / Math.sqrt(sx * sy));
	if (!channelSamples(plain, channel).array?.length) {
		// Nothing decoded yet: the image is shown block by block.
		for (const key of INTENSITY_KEYS) { delete row[key]; }
	}
	return row;
}

const INTENSITY_KEYS: (keyof MeasurementRow)[] = ['mean', 'stdDev', 'min', 'max', 'median', 'mode', 'skewness', 'kurtosis',
	'integratedDensity', 'rawIntegratedDensity', 'nonFiniteCount', 'centerOfMassX', 'centerOfMassY'];

/** Measure every ROI against every requested channel. */
export function measureAll(
	rois: Roi[],
	source: MeasurementSource,
	calibration: Calibration,
	channels: number[],
): MeasurementRow[] {
	const rows: MeasurementRow[] = [];
	for (const roi of rois) {
		const shared = {};
		for (const channel of channels) {
			rows.push(measureRoi(roi, source, calibration, channel, shared));
		}
	}
	return rows;
}

/** Distance in image pixels from a point to an ROI's outline. */
export function distanceToRoi(roi: Roi, x: number, y: number): number {
	const outline = roiOutline(roi);
	if (outline.length < 4) {
		if (outline.length === 2) { return Math.hypot(outline[0] - x, outline[1] - y); }
		return Infinity;
	}
	if (isAreaKind(roi.kind)) {
		const closed = outline.concat([outline[0], outline[1]]);
		return distanceToPolyline(closed, x, y);
	}
	return distanceToPolyline(outline, x, y);
}
