/**
 * Colours of a camera's sensor values (`camera-raw-processor.ts`).
 *
 * Display only: black and white level, white balance, interpolation, colour
 * matrix, brightness, sRGB curve and the viewer's own display settings are
 * applied while drawing. The stored mosaic stays untouched for the readout,
 * the statistics and the measurements. `photo-renderer.ts` does the work on
 * the graphics card; `developOnCpu` gives the same picture without one.
 */
import { getColormapLut } from './colormaps.js';
import { shouldDebayer, type DebayerSettings } from './debayer.js';
import { ImageRenderer, NormalizationHelper } from './normalization-helper.js';
import type { ImageSettings } from './settings-manager.js';
import { getWasmModuleSync } from './tiff-wasm-wrapper.js';

export interface Mosaic {
	data: Uint16Array;
	width: number;
	height: number;
	/** The largest value the samples can hold. */
	typeMax: number;
}

/** Everything drawing needs besides the mosaic. */
export interface Development {
	/** `mosaic` shows each site's own value. */
	algorithm: 'nearest' | 'bilinear' | 'malvar' | 'mosaic';
	pattern: string;
	offsetX: number;
	offsetY: number;
	black: number;
	white: number;
	gains: [number, number, number];
	/** Three rows of four: display colours from the colours of the filters. */
	matrix: Float32Array;
	/** Display byte per linear value from 0 to 65535. */
	table: Uint8Array;
	/** For a view of single values, their colours by display byte. */
	colormap: string;
}

/** Rows of a photo developed in one go; keeps the WebAssembly memory small. */
const BAND_ROWS = 256;
/** The rows an interpolation looks up and down at most. */
const MARGIN = 3;

function srgb(linear: number): number {
	return linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
}

let lastTable: { colors: ArrayLike<number>; table: Uint8Array } | null = null;

/** Linear light to display bytes: the sRGB curve, then gamma and brightness as set for any 16-bit picture. */
function displayTable(settings: ImageSettings): Uint8Array {
	const gammaMode = { ...settings, displayColormap: 'none', debayer: undefined, rgbAs24BitGrayscale: false,
		normalization: { min: 0, max: 65535, autoNormalize: false, gammaMode: !!settings.normalization?.gammaMode } } as ImageSettings;
	const colors = ImageRenderer.colorTables(new Uint16Array(3), 1, 1, 3, false, { min: 0, max: 65535 }, gammaMode, { typeMax: 65535 })!.color;
	if (lastTable && lastTable.colors.length === colors.length && colors.every((value, at) => value === lastTable!.colors[at])) { return lastTable.table; }
	const table = new Uint8Array(65536);
	for (let value = 0; value < 65536; value++) { table[value] = colors[Math.round(srgb(value / 65535) * 65535)]; }
	lastTable = { colors, table };
	return table;
}

/**
 * How `settings` show the mosaic. In the gamma mode the levels are those of
 * the debayer settings; a range, chosen or automatic, takes their place.
 */
export function planDevelopment(settings: ImageSettings, debayer: DebayerSettings, typeMax: number,
	stats?: { min: number, max: number } | null, gains?: { r: number, g: number, b: number }): Development {
	const interpolated = shouldDebayer(debayer, 1);
	let { blackLevel: black, whiteLevel: white } = debayer;
	let exposure = debayer.exposure ?? 1;
	if (!settings.normalization?.gammaMode) {
		({ min: black, max: white } = NormalizationHelper.getNormalizationRange(settings, stats, typeMax));
		exposure = 1;
	} else if (white <= black) {
		black = 0;
		white = typeMax;
	}
	const matrix = new Float32Array(12);
	const channel = ['r', 'g', 'b', 'i'].indexOf(debayer.view);
	for (let row = 0; row < 3; row++) {
		for (let column = 0; column < 3; column++) {
			matrix[row * 4 + column] = exposure * (debayer.matrix?.[row * 3 + column] ?? (row === column ? 1 : 0));
		}
		if (!interpolated || channel >= 0) {
			matrix.fill(0, row * 4, row * 4 + 4);
			matrix[row * 4 + Math.max(0, channel)] = exposure;
		}
	}
	const single = !interpolated || channel >= 0;
	const { r, g, b } = gains ?? { r: debayer.gainR, g: debayer.gainG, b: debayer.gainB };
	return {
		algorithm: interpolated ? debayer.algorithm : 'mosaic',
		pattern: debayer.pattern, offsetX: debayer.offsetX, offsetY: debayer.offsetY,
		black, white: Math.max(white, black + 1), gains: [r, g, b], matrix, table: displayTable(settings),
		colormap: single && settings.displayColormap ? settings.displayColormap : 'none',
	};
}

/** The whole picture without a graphics card, a band of rows at a time. */
export function developOnCpu({ data, width, height }: Mosaic, how: Development): ImageData {
	const wasm = getWasmModuleSync();
	if (!wasm) { throw new Error('The WebAssembly module that calculates the colors is not loaded.'); }
	const image = new ImageData(width, height);
	const margin = how.algorithm === 'mosaic' ? 0 : MARGIN;
	for (let start = 0; start < height; start += BAND_ROWS) {
		const rows = Math.min(BAND_ROWS, height - start);
		const first = Math.max(0, start - margin);
		const end = Math.min(height, start + rows + margin);
		image.data.set(wasm.develop_mosaic_rows(data.subarray(first * width, end * width), width, start - first, rows,
			how.pattern, how.algorithm, how.offsetX, how.offsetY + first, how.black, how.white, ...how.gains, how.matrix, how.table), start * width * 4);
	}
	const colors = how.colormap === 'none' ? null : getColormapLut(how.colormap);
	if (colors) {
		for (let at = 0; at < image.data.length; at += 4) {
			const color = image.data[at] * 3;
			image.data[at] = colors[color];
			image.data[at + 1] = colors[color + 1];
			image.data[at + 2] = colors[color + 2];
		}
	}
	return image;
}
