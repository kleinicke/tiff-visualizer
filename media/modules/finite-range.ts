"use strict";

/**
 * Min/max of the finite samples of one plane, skipping an optional nodata
 * sentinel. Returns {min: Infinity, max: -Infinity} when nothing qualifies, as
 * the generic loop it replaces did.
 *
 * Each carrier gets its own loop body on purpose. One shared loop that sees
 * Uint8Array, Uint16Array and Float32Array in turn goes polymorphic and costs
 * ~4.5 ns/sample; a loop that only ever sees one element kind costs ~1.3 ns
 * (9M samples: 41 ms against 12 ms). Integer carriers cannot hold NaN or
 * Infinity, so those tests are skipped for them.
 */
export interface FiniteRange { min: number; max: number }

const EMPTY = (): FiniteRange => ({ min: Infinity, max: -Infinity });

function rangeUint8(raster: Uint8Array | Uint8ClampedArray, nodata: number | undefined): FiniteRange {
	let lo = 255, hi = 0;
	if (nodata === undefined) {
		// Once both representable extrema are present the range is exact.
		// Check at chunk boundaries so the hot loop stays branch-free.
		for (let base = 0; base < raster.length; base += 32768) {
			const end = Math.min(raster.length, base + 32768);
			for (let j = base; j < end; j++) {
				const v = raster[j];
				lo = Math.min(lo, v);
				hi = Math.max(hi, v);
			}
			if (lo === 0 && hi === 255) { break; }
		}
	} else {
		for (let j = 0; j < raster.length; j++) {
			const v = raster[j];
			if (v === nodata) { continue; }
			if (v < lo) { lo = v; }
			if (v > hi) { hi = v; }
		}
	}
	// lo > hi only if no sample was kept (a kept sample leaves lo <= hi).
	return lo > hi ? EMPTY() : { min: lo, max: hi };
}

function rangeUint16(raster: Uint16Array, nodata: number | undefined): FiniteRange {
	let lo = 65535, hi = 0;
	if (nodata === undefined) {
		// Once both representable extrema are present the range is exact.
		// Check at chunk boundaries so the hot loop stays branch-free.
		for (let base = 0; base < raster.length; base += 32768) {
			const end = Math.min(raster.length, base + 32768);
			for (let j = base; j < end; j++) {
				const v = raster[j];
				lo = Math.min(lo, v);
				hi = Math.max(hi, v);
			}
			if (lo === 0 && hi === 65535) { break; }
		}
	} else {
		for (let j = 0; j < raster.length; j++) {
			const v = raster[j];
			if (v === nodata) { continue; }
			if (v < lo) { lo = v; }
			if (v > hi) { hi = v; }
		}
	}
	return lo > hi ? EMPTY() : { min: lo, max: hi };
}

function rangeFloat32(raster: Float32Array, nodata: number | undefined): FiniteRange {
	let lo = Infinity, hi = -Infinity;
	const skip = nodata === undefined ? NaN : nodata;
	for (let j = 0; j < raster.length; j++) {
		const v = raster[j];
		// Ordered comparisons skip NaN. Only a new extreme needs
		// checking against infinity and the excluded value.
		if (v < lo && v !== -Infinity && v !== skip) { lo = v; }
		if (v > hi && v !== Infinity && v !== skip) { hi = v; }
	}
	return { min: lo, max: hi };
}

function rangeGeneric(raster: ArrayLike<number>, nodata: number | undefined): FiniteRange {
	let lo = Infinity, hi = -Infinity;
	for (let j = 0; j < raster.length; j++) {
		const v = raster[j];
		if (v === v && v !== Infinity && v !== -Infinity && v !== nodata) {
			if (v < lo) { lo = v; }
			if (v > hi) { hi = v; }
		}
	}
	return { min: lo, max: hi };
}

type ScalarScan = typeof import('./scalar-range.js').scalarRange;

/** Reuse the worker's bounded scan when the page already has a WASM module.
 * A finite nodata sentinel must be excluded from the range explicitly. */
export function finiteRange(raster: ArrayLike<number>, nodata?: number, scan?: ScalarScan): FiniteRange {
	if (scan && raster.length >= 1 << 20 && !Number.isFinite(nodata)
		&& (raster instanceof Float32Array || raster instanceof Uint16Array || raster instanceof Uint8Array)) {
		const { min, max } = scan(raster);
		return { min, max };
	}
	if (raster instanceof Uint16Array) { return rangeUint16(raster, nodata); }
	if (raster instanceof Uint8Array || raster instanceof Uint8ClampedArray) { return rangeUint8(raster, nodata); }
	if (raster instanceof Float32Array) { return rangeFloat32(raster, nodata); }
	return rangeGeneric(raster, nodata);
}

/**
 * Min/max over the colour samples of the first `pixels` RGBA byte pixels,
 * skipping alpha. The general per-channel loop took ~195 ms for a 25 MP JPEG
 * in VS Code; whole-word reads and the same early exit as `rangeUint8` (once
 * 0 and 255 are both present the range is exact) make it a few milliseconds
 * for most photographs and less than half the time at worst.
 */
export function rgbaByteRange(raster: Uint8Array | Uint8ClampedArray, pixels: number): FiniteRange {
	let lo = 255, hi = 0;
	const aligned = raster.byteOffset % 4 === 0 && new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
	const words = aligned ? new Uint32Array(raster.buffer, raster.byteOffset, pixels) : null;
	for (let base = 0; base < pixels; base += 8192) {
		const end = Math.min(pixels, base + 8192);
		if (words) {
			for (let i = base; i < end; i++) {
				const w = words[i];
				const r = w & 255, g = (w >>> 8) & 255, b = (w >>> 16) & 255;
				lo = Math.min(lo, r, g, b);
				hi = Math.max(hi, r, g, b);
			}
		} else {
			for (let i = base, s = base * 4; i < end; i++, s += 4) {
				const r = raster[s], g = raster[s + 1], b = raster[s + 2];
				lo = Math.min(lo, r, g, b);
				hi = Math.max(hi, r, g, b);
			}
		}
		if (lo === 0 && hi === 255) { break; }
	}
	return lo > hi ? EMPTY() : { min: lo, max: hi };
}

/** RGB extrema from packed TIFF samples. The decoder also uses this range
 * for each strip and preview. Use bounded chunks for native file views. */
export function rgbaRange(data: Uint8Array | Uint16Array | Float32Array, nodata?: number,
	scan?: (bytes: Uint8Array, bits: number) => Float64Array): FiniteRange {
	let min = Infinity, max = -Infinity;
	if (nodata === undefined && !(data instanceof Float32Array)) {
		if (scan && data.byteLength >= 1 << 20) {
			const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
			const bits = data.BYTES_PER_ELEMENT * 8;
			const step = 512 * 1024;
			for (let start = 0; start < bytes.length; start += step) {
				const [lo, hi] = scan(bytes.subarray(start, start + step), bits);
				if (lo < min) { min = lo; }
				if (hi > max) { max = hi; }
				if (min === 0 && max === 2 ** bits - 1) { break; }
			}
			return { min, max };
		}
		if (data instanceof Uint8Array) { return rgbaByteRange(data, data.length / 4); }
	}
	// A finite nodata marker or a masked-out float sample needs an explicit check.
	for (let i = 0; i < data.length; i += 4) {
		for (let c = 0; c < 3; c++) {
			const v = data[i + c];
			if (v === nodata || !Number.isFinite(v)) { continue; }
			if (v < min) { min = v; }
			if (v > max) { max = v; }
		}
	}
	return { min, max };
}

/** Combine ranges of several planes. */
export function mergeRanges(ranges: FiniteRange[]): FiniteRange {
	let min = Infinity, max = -Infinity;
	for (const r of ranges) {
		if (r.min < min) { min = r.min; }
		if (r.max > max) { max = r.max; }
	}
	return { min, max };
}
