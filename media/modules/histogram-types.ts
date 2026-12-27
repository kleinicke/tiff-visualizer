import type { ImageSettings } from '../../shared/viewer-settings';

export interface BinStats {
	minBin: number;
	maxBin: number;
	meanBin: number;
	total: number;
}

export interface HistogramData {
	r: Uint32Array;
	g: Uint32Array;
	b: Uint32Array;
	luminance: Uint32Array;
	nanCount: number;
	stats: { r: BinStats, g: BinStats, b: BinStats, luminance: BinStats };
}

export interface HistogramOptions {
	rawData?: ArrayLike<number> | null;
	planarData?: ArrayLike<number>[] | null;
	channels?: number;
	settings?: ImageSettings;
	isFloat?: boolean;
	typeMin?: number;
	nodataValue?: number;
	typeMax?: number;
	/** White of gamma mode where it is below `typeMax`. */
	gammaMax?: number;
	stats?: { min: number, max: number } | null;
	lut?: Uint8Array | null;
	sampleStep?: number;
	/** Bin over this part of the value axis instead of the display range. */
	axis?: { min: number, max: number } | null;
	/** Always scan the samples (reference path; skips the integer count table). */
	forceScan?: boolean;
	/** Scan only these pixels (end exclusive); used with `carry`. */
	range?: { start: number, end: number };
	/** Running bins and stats a sliced exact scan continues; see `updateInSlices`. */
	carry?: HistogramCarry;
}

/** Bins and running [min, max, sum, count] of a sliced exact scan so far. */
export interface HistogramCarry {
	r: Uint32Array;
	g: Uint32Array;
	b: Uint32Array;
	nanCount: number;
	statsR: [number, number, number, number];
	statsG: [number, number, number, number];
	statsB: [number, number, number, number];
}

export interface OriginalStats {
	r: { min: number, max: number, mean: number, total: number };
	g: { min: number, max: number, mean: number, total: number };
	b: { min: number, max: number, mean: number, total: number };
}

export interface HistogramSnapshot {
  histogramData: HistogramData;
  originalStats?: OriginalStats;
  valueRange?: { min: number; max: number; isFloat: boolean };
}
