/**
 * Two switches for how colours reach the screen, both off by default. They
 * change what is drawn; every readout, range and export of samples keeps the
 * stored values. A switch stays on for the next files until it is turned off.
 *
 * - `interpretHdr`: PQ and HLG pictures by the light they stand for.
 * - `convertPrimaries`: EXR files in other primaries (ACES...) as sRGB.
 */
import type { ColorSwitches } from '../../shared/viewer-settings';
import { getWasmModule } from './tiff-wasm-wrapper.js';

export const lightView: ColorSwitches = { interpretHdr: false, convertPrimaries: false };

/** One of the switches, as the open image offers it in the context menu. */
export interface ColorSwitch {
	name: keyof ColorSwitches;
	label: string;
	on: boolean;
	/** Resolves to false when the picture cannot be shown that way. */
	set(on: boolean): Promise<boolean>;
}

export interface HdrEncoding {
	/** CICP transfer characteristics: 16 is PQ, 18 is HLG. */
	transfer: 16 | 18;
	/** x and y of red, green, blue and white. */
	primaries: Float32Array;
	fullRange: boolean;
}

/** A picture drawn in place of the stored samples: gamma 2.2, 1 is white paper. */
export interface LightPixels {
	data: Float32Array;
	channels: number;
}

const D65 = [0.3127, 0.3290];
const PRIMARIES: Readonly<Record<number, readonly number[]>> = {
	1: [0.64, 0.33, 0.30, 0.60, 0.15, 0.06, ...D65],
	9: [0.708, 0.292, 0.170, 0.797, 0.131, 0.046, ...D65],
	11: [0.680, 0.320, 0.265, 0.690, 0.150, 0.060, 0.314, 0.351],
	12: [0.680, 0.320, 0.265, 0.690, 0.150, 0.060, ...D65],
};
/** Samples per call: what WebAssembly copies at a time stays small. */
const SAMPLES_PER_CALL = 1 << 20;

/** The encoding a CICP code names, or undefined when it is not a known HDR one. */
export function hdrEncoding(primaries: number, transfer: number, fullRange: boolean): HdrEncoding | undefined {
	const points = PRIMARIES[primaries];
	return points && (transfer === 16 || transfer === 18) ? { transfer, primaries: Float32Array.from(points), fullRange } : undefined;
}

/** Run `convert` over whole pixels a band at a time; `shown` channels come out for `channels`. */
function inBands<T extends Float32Array | Uint16Array | Uint8Array | Uint8ClampedArray>(
	samples: T, channels: number, shown: number, convert: (band: T) => Float32Array,
): Float32Array {
	const pixels = Math.floor(samples.length / channels), step = Math.floor(SAMPLES_PER_CALL / channels);
	const out = new Float32Array(pixels * shown);
	for (let first = 0; first < pixels; first += step) {
		out.set(convert(samples.subarray(first * channels, Math.min(pixels, first + step) * channels) as T), first * shown);
	}
	return out;
}

/** `samples` of a PQ or HLG picture as the light they stand for. */
export async function hdrLight(samples: Uint8Array | Uint8ClampedArray | Uint16Array, channels: number, bits: number,
	{ transfer, primaries, fullRange }: HdrEncoding): Promise<LightPixels> {
	const wasm = await getWasmModule();
	if (!wasm) { throw new Error('WebAssembly is not available'); }
	const shown = channels === 2 ? 4 : channels;
	return { channels: shown, data: inBands(samples, channels, shown, band =>
		wasm.hdr_to_display(band instanceof Uint16Array ? band : Uint16Array.from(band), channels, transfer, primaries, bits, fullRange)) };
}

/** `, 812 nits` for a pixel's stored samples, once a light picture has loaded the decoder. */
export async function nitsReader({ transfer, primaries, fullRange }: HdrEncoding, bits: number): Promise<(pixel: ArrayLike<number>) => string> {
	const wasm = await getWasmModule();
	return pixel => {
		const nits: number = wasm.hdr_pixel_nits(Uint16Array.from(pixel), transfer, primaries, bits, fullRange);
		return `${nits < 10 ? nits.toPrecision(2) : Math.round(nits)} nits`;
	};
}

/** Linear RGB(A) in other primaries as linear sRGB. */
export async function convertToSrgb(samples: Float32Array, channels: number, primaries: Float32Array): Promise<Float32Array> {
	const wasm = await getWasmModule();
	if (!wasm) { throw new Error('WebAssembly is not available'); }
	return inBands(samples, channels, channels, band => wasm.linear_rgb_to_srgb(band, channels, primaries));
}
