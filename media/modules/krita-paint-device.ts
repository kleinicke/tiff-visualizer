/**
 * Krita paint devices: the pixels of a layer or mask as a stream of 64 x 64
 * tiles, each LZF-compressed on its own (KisTiledDataManager, KisTileCompressor2).
 */

/**
 * How a Krita colour space stores a pixel. `order` lists the sample index of
 * R, G, B and A (gray and alpha; C, M, Y, K and alpha; L, a, b and alpha). U8
 * and U16 RGB is BGRA, float RGB is RGBA; samples are little-endian. Float
 * spaces default to a linear profile.
 */
interface KritaPixelFormat {
	bytes: 1 | 2 | 4;
	order: readonly number[];
	model: 'mask' | 'gray' | 'rgb' | 'cmyk' | 'lab';
	float?: boolean;
}

const BGRA = [2, 1, 0, 3], RGBA = [0, 1, 2, 3], GRAY_ALPHA = [0, 1], CMYK_ALPHA = [0, 1, 2, 3, 4];

/** Keyed by the colour space ids of Krita's LCMS engine; 8-bit CMYK is "CMYK", 16-bit Lab "LABA". */
const PIXEL_FORMATS: Record<string, KritaPixelFormat> = {
	RGBA: { bytes: 1, order: BGRA, model: 'rgb' },
	RGBA16: { bytes: 2, order: BGRA, model: 'rgb' },
	RGBAF16: { bytes: 2, order: RGBA, model: 'rgb', float: true },
	RGBAF32: { bytes: 4, order: RGBA, model: 'rgb', float: true },
	GRAYA: { bytes: 1, order: GRAY_ALPHA, model: 'gray' },
	GRAYAU16: { bytes: 2, order: GRAY_ALPHA, model: 'gray' },
	GRAYAF16: { bytes: 2, order: GRAY_ALPHA, model: 'gray', float: true },
	GRAYAF32: { bytes: 4, order: GRAY_ALPHA, model: 'gray', float: true },
	CMYK: { bytes: 1, order: CMYK_ALPHA, model: 'cmyk' },
	CMYKAU16: { bytes: 2, order: CMYK_ALPHA, model: 'cmyk' },
	LABAU8: { bytes: 1, order: RGBA, model: 'lab' },
	LABA: { bytes: 2, order: RGBA, model: 'lab' },
	mask: { bytes: 1, order: [0], model: 'mask' },
};

/** Selections and transparency masks: one 8-bit sample. */
export const KRITA_MASK = 'mask';

/** What a colour space loses here: `reduced` float samples, `converted` colours. */
export function kritaColorSpaceLoss(id: string): 'reduced' | 'converted' | undefined {
	const format = PIXEL_FORMATS[id];
	return format?.float ? 'reduced' : format?.model === 'cmyk' || format?.model === 'lab' ? 'converted' : undefined;
}

export interface KritaRaster {
	/** RGBA with 8 or 16 bits per sample, or one byte per pixel for masks. */
	data: Uint8Array | Uint16Array;
	typeMax: 255 | 65535;
	x: number;
	y: number;
	width: number;
	height: number;
}

interface Tile { x: number; y: number; payload: Uint8Array }

const TILE_SIZE = 64, TILE_PIXELS = TILE_SIZE * TILE_SIZE;
// One decoder for every line: a stream has a header line per tile.
const ASCII_DECODER = new TextDecoder('ascii');
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function readLine(bytes: Uint8Array, state: { offset: number }): string {
	const start = state.offset;
	while (state.offset < bytes.length && bytes[state.offset] !== 10) { state.offset++; }
	const line = ASCII_DECODER.decode(bytes.subarray(start, state.offset)).replace(/\r$/, '');
	if (state.offset < bytes.length) { state.offset++; }
	return line;
}

/** The tiles of a stream, at their place on the canvas. */
function readTiles(bytes: Uint8Array, pixelSize: number, at: { x: number; y: number }): Tile[] {
	const state = { offset: 0 };
	const version = readLine(bytes, state);
	if (version !== 'VERSION 2') { throw new Error(`Unsupported Krita tile stream: ${version || 'missing version'}`); }
	const [width, height, storedSize, count] = [0, 1, 2, 3].map(() => Number(readLine(bytes, state).split(/\s+/)[1]));
	if (width !== TILE_SIZE || height !== TILE_SIZE || storedSize !== pixelSize || !Number.isSafeInteger(count) || count < 0 || count > 1_000_000) {
		throw new Error(`Unsupported Krita tile geometry or pixel size (${width}x${height}, ${storedSize} B)`);
	}
	const tiles: Tile[] = [];
	for (let index = 0; index < count; index++) {
		const parts = readLine(bytes, state).split(',');
		if (parts.length !== 4 || parts[2] !== 'LZF') { throw new Error('Invalid Krita tile header'); }
		const x = Number(parts[0]) + at.x, y = Number(parts[1]) + at.y, size = Number(parts[3]);
		if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(size) || size < 1 || state.offset + size > bytes.length) {
			throw new Error('Invalid Krita tile payload size');
		}
		tiles.push({ x, y, payload: bytes.subarray(state.offset, state.offset + size) });
		state.offset += size;
	}
	return tiles;
}

/** Standard LZF, filling `output` exactly. */
function decodeLzf(input: Uint8Array, output: Uint8Array): void {
	let ip = 0, op = 0;
	while (ip < input.length && op < output.length) {
		const control = input[ip++];
		if (control < 32) {
			const length = control + 1;
			if (ip + length > input.length || op + length > output.length) { throw new Error('Invalid Krita LZF literal'); }
			for (let i = 0; i < length; i++) { output[op++] = input[ip++]; }
			continue;
		}
		let length = control >> 5;
		let reference = op - ((control & 0x1f) << 8) - 1;
		if (length === 7) { if (ip >= input.length) { throw new Error('Invalid Krita LZF length'); } length += input[ip++]; }
		if (ip >= input.length) { throw new Error('Invalid Krita LZF back-reference'); }
		reference -= input[ip++]; length += 2;
		if (reference < 0 || op + length > output.length) { throw new Error('Invalid Krita LZF range'); }
		for (let i = 0; i < length; i++) { output[op++] = output[reference++]; }
	}
	if (op !== output.length) { throw new Error(`Krita LZF tile decoded to ${op} bytes instead of ${output.length}`); }
}

function halfToFloat(bits: number): number {
	const sign = bits & 0x8000 ? -1 : 1, exponent = (bits >> 10) & 31, fraction = bits & 1023;
	if (exponent === 31) { return fraction ? NaN : sign * Infinity; }
	return sign * (exponent ? 2 ** (exponent - 15) * (1 + fraction / 1024) : 2 ** -14 * (fraction / 1024));
}

function encodeSrgb(linear: number): number {
	return linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
}

/** CIE Lab (D50, as in ICC profiles) to encoded sRGB, unclipped. */
function labToSrgb(lightness: number, a: number, b: number, out: number[]): void {
	const fy = (lightness + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
	const inverse = (t: number) => t > 6 / 29 ? t * t * t : (t - 4 / 29) * (108 / 841);
	const x = 0.9642 * inverse(fx), y = inverse(fy), z = 0.8249 * inverse(fz);
	// XYZ (D50) to linear sRGB, Bradford-adapted.
	out[0] = encodeSrgb(3.1338561 * x - 1.6168667 * y - 0.4906146 * z);
	out[1] = encodeSrgb(-0.9787684 * x + 1.9161415 * y + 0.0334540 * z);
	out[2] = encodeSrgb(0.0719453 * x - 0.2289914 * y + 1.4052427 * z);
}

type Samples = Uint8Array | Uint16Array | Float32Array;
/** One stored pixel of `samples` as RGBA (or a mask byte) in `output`. */
type PixelWriter = (samples: Samples, at: number, output: Uint8Array | Uint16Array, target: number) => void;
/** `count` pixels in a row. */
type RowWriter = (samples: Samples, at: number, output: Uint8Array | Uint16Array, target: number, count: number) => void;

/** Masks and integer RGB, the bulk of most documents, without a call per pixel. */
function rowWriter(format: KritaPixelFormat, typeMax: number): RowWriter {
	if (format.model === 'mask') { return (samples, at, output, target, count) => output.set(samples.subarray(at, at + count), target); }
	if (format.model === 'rgb' && !format.float) {
		return (samples, at, output, target, count) => {
			for (const end = at + count * 4; at < end; at += 4, target += 4) {
				output[target] = samples[at + 2]; output[target + 1] = samples[at + 1];
				output[target + 2] = samples[at]; output[target + 3] = samples[at + 3];
			}
		};
	}
	const write = pixelWriter(format, typeMax), size = format.order.length;
	return (samples, at, output, target, count) => {
		for (let i = 0; i < count; i++) { write(samples, at + i * size, output, target + i * 4); }
	};
}

function pixelWriter(format: KritaPixelFormat, typeMax: number): PixelWriter {
	const { order, model } = format;
	if (model === 'mask') { return (samples, at, output, target) => { output[target] = samples[at]; }; }
	if (format.float) {
		// Linear light, shown as 8-bit sRGB.
		const value = (sample: number) => format.bytes === 2 ? halfToFloat(sample) : sample;
		const byte = (sample: number) => Number.isFinite(sample) ? Math.max(0, Math.min(255, Math.round(sample * 255))) : 0;
		const colour = (sample: number) => { const linear = value(sample); return byte(linear > 0 ? encodeSrgb(linear) : linear); };
		return (samples, at, output, target) => {
			for (let c = 0; c < 3; c++) { output[target + c] = colour(samples[at + (model === 'gray' ? order[0] : order[c])]); }
			output[target + 3] = byte(value(samples[at + order[order.length - 1]]));
		};
	}
	if (model === 'gray') {
		return (samples, at, output, target) => {
			output[target] = output[target + 1] = output[target + 2] = samples[at + order[0]];
			output[target + 3] = samples[at + order[1]];
		};
	}
	if (model === 'cmyk') {
		return (samples, at, output, target) => {
			const light = (typeMax - samples[at + 3]) / typeMax;
			for (let c = 0; c < 3; c++) { output[target + c] = Math.round((typeMax - samples[at + c]) * light); }
			output[target + 3] = samples[at + 4];
		};
	}
	if (model === 'lab') {
		const rgb = [0, 0, 0], chroma = typeMax === 255 ? 1 : 257;
		return (samples, at, output, target) => {
			labToSrgb(samples[at] * 100 / typeMax, samples[at + 1] / chroma - 128, samples[at + 2] / chroma - 128, rgb);
			for (let c = 0; c < 3; c++) { output[target + c] = Math.max(0, Math.min(typeMax, Math.round(rgb[c] * typeMax))); }
			output[target + 3] = samples[at + 3];
		};
	}
	const [red, green, blue, alpha] = order;
	return (samples, at, output, target) => {
		output[target] = samples[at + red]; output[target + 1] = samples[at + green];
		output[target + 2] = samples[at + blue]; output[target + 3] = samples[at + alpha];
	};
}

/** `bytes` (a whole number of pixels) as samples in the machine's byte order. */
function sampleView(bytes: Uint8Array, format: KritaPixelFormat): Samples {
	if (format.bytes === 1) { return bytes; }
	const aligned = bytes.byteOffset % format.bytes ? bytes.slice() : bytes;
	const count = aligned.length / format.bytes;
	const Typed = format.bytes === 2 ? Uint16Array : Float32Array;
	if (LITTLE_ENDIAN) { return new Typed(aligned.buffer as ArrayBuffer, aligned.byteOffset, count); }
	const view = new DataView(aligned.buffer, aligned.byteOffset, aligned.length), samples = new Typed(count);
	for (let i = 0; i < count; i++) { samples[i] = format.bytes === 2 ? view.getUint16(i * 2, true) : view.getFloat32(i * 4, true); }
	return samples;
}

/** One pixel stored in a Krita colour space, as RGBA; undefined for unknown spaces or missing bytes. */
export function kritaPixel(bytes: Uint8Array | undefined, colorSpace: string): { data: Uint8Array | Uint16Array; typeMax: 255 | 65535 } | undefined {
	const format = PIXEL_FORMATS[colorSpace];
	const size = format ? format.order.length * format.bytes : 0;
	if (!format || !bytes || bytes.length < size) { return undefined; }
	const typeMax = format.bytes === 2 && !format.float ? 65535 : 255;
	const channels = format.model === 'mask' ? 1 : 4;
	const data = typeMax === 255 ? new Uint8Array(channels) : new Uint16Array(channels);
	pixelWriter(format, typeMax)(sampleView(bytes.subarray(0, size), format), 0, data, 0);
	return { data, typeMax };
}

/** Fills `data` with one pixel: written once, then doubled. */
export function fillWithPixel(data: Uint8Array | Uint16Array, pixel: ArrayLike<number>): void {
	if (!data.length) { return; }
	data.set(pixel, 0);
	for (let filled = pixel.length; filled < data.length; filled *= 2) {
		data.copyWithin(filled, 0, Math.min(filled, data.length - filled));
	}
}

/**
 * A paint device at the extent of its tiles on the canvas, or the whole canvas
 * when the pixels outside the tiles are visible. Krita splits a tile into byte
 * planes (every pixel's first byte, then every second byte, ...) before it
 * compresses it, but stores a tile it could not shrink as plain interleaved
 * pixels. Tile coordinates count from the device's own origin, which `at` places
 * on the canvas. `reserve` hears the size of the raster before it is allocated.
 */
export function decodeKritaPaintDevice(
	bytes: Uint8Array, canvasWidth: number, canvasHeight: number, colorSpace: string,
	at: { x: number; y: number }, defaultPixel?: Uint8Array, reserve?: (bytes: number) => void,
): KritaRaster {
	const format = PIXEL_FORMATS[colorSpace];
	if (!format) { throw new Error(`colour space ${colorSpace} is not supported`); }
	const samplesPerPixel = format.order.length, pixelSize = samplesPerPixel * format.bytes;
	const channels = format.model === 'mask' ? 1 : 4;
	const typeMax = format.bytes === 2 && !format.float ? 65535 : 255;
	const tiles = readTiles(bytes, pixelSize, at)
		.filter(tile => tile.x < canvasWidth && tile.y < canvasHeight && tile.x + TILE_SIZE > 0 && tile.y + TILE_SIZE > 0);

	const outside = kritaPixel(defaultPixel, colorSpace)?.data;
	let left = 0, top = 0, right = canvasWidth, bottom = canvasHeight;
	if (!outside?.[channels - 1]) {
		left = canvasWidth; top = canvasHeight; right = 0; bottom = 0;
		for (const tile of tiles) {
			left = Math.min(left, Math.max(0, tile.x)); right = Math.max(right, Math.min(canvasWidth, tile.x + TILE_SIZE));
			top = Math.min(top, Math.max(0, tile.y)); bottom = Math.max(bottom, Math.min(canvasHeight, tile.y + TILE_SIZE));
		}
		// An empty device keeps one transparent pixel, so that the layer stays listed.
		if (!tiles.length) { left = 0; top = 0; right = 1; bottom = 1; }
	}
	const width = right - left, height = bottom - top;
	reserve?.(width * height * channels * (typeMax === 255 ? 1 : 2));
	const data = typeMax === 255 ? new Uint8Array(width * height * channels) : new Uint16Array(width * height * channels);
	if (outside?.some(value => value)) { fillWithPixel(data, outside); }

	const write = rowWriter(format, typeMax);
	const planes = new Uint8Array(TILE_PIXELS * pixelSize), interleaved = pixelSize === 1 ? planes : new Uint8Array(planes.length);
	const unpacked = sampleView(interleaved, format);
	for (const { x, y, payload } of tiles) {
		let samples = unpacked;
		if (payload[0] === 0) {
			if (payload.length !== interleaved.length + 1) { throw new Error('Invalid raw Krita tile size'); }
			samples = sampleView(payload.subarray(1), format);
		} else if (payload[0] === 1) {
			decodeLzf(payload.subarray(1), planes);
			for (let plane = 0; pixelSize > 1 && plane < pixelSize; plane++) {
				const base = plane * TILE_PIXELS;
				for (let pixel = 0, target = plane; pixel < TILE_PIXELS; pixel++, target += pixelSize) { interleaved[target] = planes[base + pixel]; }
			}
			if (!LITTLE_ENDIAN) { samples = sampleView(interleaved, format); }
		} else { throw new Error(`Unsupported Krita tile compression flag: ${payload[0]}`); }
		// The tile's columns that land on the image, the same for every row.
		const firstX = Math.max(0, left - x), lastX = Math.min(TILE_SIZE, right - x);
		const lastY = Math.min(TILE_SIZE, bottom - y);
		for (let row = Math.max(0, top - y); row < lastY; row++) {
			write(samples, (row * TILE_SIZE + firstX) * samplesPerPixel, data, ((y + row - top) * width + x + firstX - left) * channels, lastX - firstX);
		}
	}
	return { data, typeMax, x: left, y: top, width, height };
}
