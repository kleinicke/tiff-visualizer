"use strict";

function primarySampleFormat(sampleFormat: number | number[]): number {
	return Array.isArray(sampleFormat) ? sampleFormat[0] : sampleFormat;
}

export function tiffNeedsFloatCarrier(sampleFormat: number | number[], bitsPerSample: number): boolean {
	const format = primarySampleFormat(sampleFormat);
	return format === 3 || format === 2 || bitsPerSample > 16;
}

export function tiffTypeMin(sampleFormat: number | number[], bitsPerSample: number): number {
	return primarySampleFormat(sampleFormat) === 2 ? -(2 ** (bitsPerSample - 1)) : 0;
}

export function tiffTypeMax(sampleFormat: number | number[], bitsPerSample: number): number {
	const format = primarySampleFormat(sampleFormat);
	if (format === 3) { return 1.0; }
	if (format === 2) { return Math.pow(2, bitsPerSample - 1) - 1; }
	return Math.pow(2, bitsPerSample) - 1;
}

export function tiffFormatTypeFor(sampleFormat: number | number[], bitsPerSample?: number, samplesPerPixel?: number): 'tiff-float' | 'tiff-float-gray' | 'tiff-int-signed' | 'tiff-int-wide' | 'tiff-uint16' | 'tiff-int' {
	const format = primarySampleFormat(sampleFormat);
	// One channel of float samples is a measurement; color is a picture in 0..1.
	if (format === 3) { return samplesPerPixel === 1 ? 'tiff-float-gray' : 'tiff-float'; }
	if (format === 2) { return 'tiff-int-signed'; }
	if (bitsPerSample === 16) { return 'tiff-uint16'; }
	if ((bitsPerSample || 0) > 16) { return 'tiff-int-wide'; }
	return 'tiff-int';
}

/** Stored int32, uint32 or float64 samples that the Float32 carrier rounds. */
export type TiffExactSamples = Int32Array | Uint32Array | Float64Array;

/**
 * The stored samples a WASM TIFF result kept because f32 rounds some of them
 * (`has_exact` / `take_exact_bytes`), viewed in their own type without a copy.
 * Read after `take_data_as_f32`; undefined when the carrier is already exact.
 * A strip-range result carries no sample format, so its caller passes one.
 */
export function takeTiffExactSamples(result: any, sampleFormat: number | number[] = result?.sample_format): TiffExactSamples | undefined {
	if (result?.has_exact !== true || typeof result.take_exact_bytes !== 'function') { return undefined; }
	let bytes = result.take_exact_bytes() as Uint8Array<ArrayBuffer>;
	if (!bytes?.byteLength) { return undefined; }
	if (bytes.byteOffset % 8 !== 0) { bytes = bytes.slice(); }
	const format = primarySampleFormat(sampleFormat);
	const Type = format === 3 ? Float64Array : format === 2 ? Int32Array : Uint32Array;
	return new Type(bytes.buffer, bytes.byteOffset, bytes.byteLength / Type.BYTES_PER_ELEMENT);
}
