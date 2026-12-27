import { parseNpyHeader } from './npy-header.js';
import { swapSamples, type SwapBytes } from './swap-samples.js';

import { finiteRange as integerRange } from './finite-range.js';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/**
 * Zero-copy hot paths for formats whose native representation already matches
 * a JavaScript TypedArray. These deliberately cover only the common binary
 * cases; callers retain the full Rust decoder as the compatibility fallback.
 */

function isWhitespace(byte: number): boolean {
	return byte === 32 || (byte >= 9 && byte <= 13);
}

const isLineEnd = (byte: number) => byte === 10 || byte === 13;

/**
 * The first `count` header tokens and the offset behind the last one, or null
 * when the file ends first. Whitespace and `#` comments separate them.
 */
function headerTokens(bytes: Uint8Array, count: number): { tokens: string[], offset: number } | null {
	const tokens: string[] = [];
	let offset = 0;
	while (tokens.length < count) {
		while (offset < bytes.length) {
			if (bytes[offset] === 35) {
				while (offset < bytes.length && !isLineEnd(bytes[offset])) offset++;
			} else if (isWhitespace(bytes[offset])) offset++;
			else break;
		}
		const start = offset;
		while (offset < bytes.length && !isWhitespace(bytes[offset]) && bytes[offset] !== 35) offset++;
		// Longer than any number a header holds: not a header.
		if (start === offset || offset - start > 64) return null;
		tokens.push(String.fromCharCode(...bytes.subarray(start, offset)));
	}
	return { tokens, offset };
}

interface NetpbmHeader { width: number; height: number; channels: number; maxval: number; rasterOffset: number; formatLabel: string }

/** The header of an ordinary P5 or P6 file; null leaves it to the Rust decoder. */
function netpbmHeader(bytes: Uint8Array): NetpbmHeader | null {
	const header = headerTokens(bytes, 4);
	if (!header) return null;
	const [magic, width, height, maxval] = header.tokens;
	if ((magic !== 'P5' && magic !== 'P6') || !isWhitespace(bytes[header.offset])) return null;
	const channels = magic === 'P6' ? 3 : 1;
	let rasterOffset = header.offset + 1;
	// CRLF is one separator, common in files produced on Windows, unless the
	// LF is needed as the first sample.
	if (bytes[header.offset] === 13 && bytes[rasterOffset] === 10
		&& bytes.length - rasterOffset !== Number(width) * Number(height) * channels * (Number(maxval) > 255 ? 2 : 1)) rasterOffset++;
	return { width: Number(width), height: Number(height), channels, maxval: Number(maxval), rasterOffset,
		formatLabel: magic === 'P6' ? 'PPM (Binary)' : 'PGM (Binary)' };
}

const PAM_CHANNELS: Readonly<Record<string, number>> = {
	BLACKANDWHITE: 1, GRAYSCALE: 1, RGB: 3, BLACKANDWHITE_ALPHA: 2, GRAYSCALE_ALPHA: 2, RGB_ALPHA: 4,
};

/** The header of a P7 file with a standard tuple type; null leaves it to the Rust decoder. */
function pamHeader(bytes: Uint8Array): NetpbmHeader | null {
	const text = String.fromCharCode(...bytes.subarray(0, 1024));
	const end = /\nENDHDR[ \t\r]*\n/.exec(text);
	if (!end || !/^P7\s/.test(text)) return null;
	const fields = new Map<string, string>();
	for (const line of text.slice(3, end.index).split('\n')) {
		if (!line.trim() || line.trimStart().startsWith('#')) continue;
		const field = /^\s*(WIDTH|HEIGHT|DEPTH|MAXVAL|TUPLTYPE)\s+(\w+)\s*$/.exec(line);
		if (!field || fields.has(field[1])) return null;
		fields.set(field[1], field[2]);
	}
	const type = fields.get('TUPLTYPE') ?? '';
	const channels = PAM_CHANNELS[type];
	if (!channels || Number(fields.get('DEPTH')) !== channels) return null;
	return { width: Number(fields.get('WIDTH')), height: Number(fields.get('HEIGHT')), channels, maxval: Number(fields.get('MAXVAL')),
		rasterOffset: end.index + end[0].length, formatLabel: `PAM (${type})` };
}

/** Binary NetPBM viewed in place. Null leaves the unusual, damaged and multi-image files to the Rust decoder. */
export function decodeBinaryNetpbmFast(buffer: ArrayBuffer, swap?: SwapBytes) {
	if (!IS_LITTLE_ENDIAN) return null;
	const started = performance.now();
	const bytes = new Uint8Array(buffer);
	if (bytes[0] !== 80 || bytes[1] < 53 || bytes[1] > 55) return null;
	const header = bytes[1] === 55 ? pamHeader(bytes) : netpbmHeader(bytes);
	if (!header) return null;
	const { width, height, channels, maxval, rasterOffset, formatLabel } = header;
	const samples = width * height * channels;
	const bytesPerSample = maxval > 255 ? 2 : 1;
	const rasterBytes = samples * bytesPerSample;
	if (!Number.isSafeInteger(width) || width <= 0 || !Number.isSafeInteger(height) || height <= 0 ||
		!Number.isInteger(maxval) || maxval < 1 || maxval > 65535 ||
		!Number.isSafeInteger(rasterBytes) || rasterOffset + rasterBytes > bytes.length) return null;
	// Another image follows; Rust counts them.
	if (bytes[rasterOffset + rasterBytes] === 80) return null;
	let data: Uint8Array | Uint16Array;
	if (bytesPerSample === 1) {
		data = bytes.subarray(rasterOffset, rasterOffset + rasterBytes);
	} else if (swap) {
		// NetPBM transfers ownership of this buffer. Only an odd byte
		// offset requires moving samples before creating the final view.
		const aligned = rasterOffset % 2 === 0 ? rasterOffset : 0;
		if (aligned === 0) bytes.copyWithin(0, rasterOffset, rasterOffset + rasterBytes);
		swapSamples(bytes.subarray(aligned, aligned + rasterBytes), 2, swap);
		data = new Uint16Array(buffer, aligned, samples);
	} else {
		// Swap two big-endian samples per word. Only move the raster when
		// the header ends between 32-bit words.
		const aligned = rasterOffset % 4 === 0 ? rasterOffset : 0;
		if (aligned === 0) { bytes.copyWithin(0, rasterOffset, rasterOffset + rasterBytes); }
		const pairs = new Uint32Array(buffer, aligned, Math.floor(rasterBytes / 4));
		for (let i = 0; i < pairs.length; i++) {
			const value = pairs[i];
			pairs[i] = ((value & 0x00ff00ff) << 8) | ((value & 0xff00ff00) >>> 8);
		}
		data = new Uint16Array(buffer, aligned, samples);
		if ((samples & 1) !== 0) {
			const i = samples - 1;
			const value = data[i];
			data[i] = ((value & 0xff) << 8) | (value >>> 8);
		}
	}
	return {
		width, height, channels, data,
		numericDomain: {
			bitsPerSample: maxval > 255 ? 16 : 8,
			sampleFormat: 1,
			typeMin: 0,
			typeMax: maxval,
			sourceNumericType: maxval > 255 ? 'uint16' : 'uint8',
		},
		stats: undefined as { min: number, max: number } | undefined,
		metadata: {},
		formatLabel,
		decodedWith: 'javascript-zero-copy (worker)',
		decodeTimings: [{ name: swap && bytesPerSample === 2 ? 'decode-ppm-wasm-swap' : 'decode-ppm-js-zero-copy', durationMs: performance.now() - started }],
	};
}

/**
 * Finite min/max and finite/non-finite counts over the first `scanned`
 * channels of each pixel. Skip non-finite samples before either comparison
 * so even a single infinity never forces a second pass. Strict comparisons
 * preserve the sign of the first zero on a tie.
 */
function finiteRange(data: Float32Array, stride: number, scanned: number) {
	let min = Infinity, max = -Infinity, nonFinite = 0;
	const flat = stride === scanned;
	const end = flat ? data.length : Math.floor(data.length / stride) * stride;
	if (flat) {
		for (let i = 0; i < end; i++) {
			const value = data[i];
			if (!Number.isFinite(value)) { nonFinite++; continue; }
			if (value < min) min = value;
			if (value > max) max = value;
		}
	} else {
		for (let base = 0; base < end; base += stride) {
			for (let channel = 0; channel < scanned; channel++) {
				const value = data[base + channel];
				if (!Number.isFinite(value)) { nonFinite++; continue; }
				if (value < min) min = value;
				if (value > max) max = value;
			}
		}
	}
	const scannedSamples = flat ? end : (end / stride) * scanned;
	return { min, max, validCount: scannedSamples - nonFinite, nonFiniteCount: nonFinite };
}

type ScalarScan = (data: Float32Array | Uint16Array | Uint8Array) => ReturnType<typeof finiteRange>;

/**
 * The one stored `.npy` member of an NPZ archive (`np.savez`): where its bytes
 * start, how many there are, and its array name, read from the ZIP directory
 * as `NumpyDataset`'s `directory()` reads it. Null for every archive the Rust
 * dataset must open instead: several members, compression, ZIP64 or
 * encryption, or a name that is not valid UTF-8.
 */
export function storedNpzMember(buffer: ArrayBuffer): { offset: number, size: number, name: string } | null {
	const n = buffer.byteLength;
	if (n < 52) return null;
	const view = new DataView(buffer);
	if (view.getUint32(0, true) !== 0x04034b50) return null;
	let end = -1;
	for (let i = n - 22; i >= Math.max(0, n - 65557); i--) {
		if (view.getUint32(i, true) === 0x06054b50 && i + 22 + view.getUint16(i + 20, true) === n) { end = i; break; }
	}
	if (end < 0 || view.getUint16(end + 4, true) || view.getUint16(end + 6, true) || view.getUint16(end + 10, true) !== 1) return null;
	const cursor = view.getUint32(end + 16, true);
	if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) return null;
	const flags = view.getUint16(cursor + 8, true), method = view.getUint16(cursor + 10, true);
	const compressed = view.getUint32(cursor + 20, true), size = view.getUint32(cursor + 24, true);
	const nameLength = view.getUint16(cursor + 28, true), local = view.getUint32(cursor + 42, true);
	if ((flags & 1) || method !== 0 || compressed !== size || size === 0xffffffff || local === 0xffffffff
		|| cursor + 46 + nameLength > end || local + 30 > n || view.getUint32(local, true) !== 0x04034b50) return null;
	const name = new TextDecoder().decode(new Uint8Array(buffer, cursor + 46, nameLength));
	if (name.includes('\ufffd') || !/\.npy$/i.test(name)) return null;
	const offset = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
	if (offset + size > n) return null;
	return { offset, size, name: name.slice(0, -4) };
}

export function decodeNativeNpyFast(buffer: ArrayBuffer, statsMode: boolean | { float: boolean, uint: boolean } = true, datasetMode = false, scan?: ScalarScan) {
	if (!IS_LITTLE_ENDIAN) return null;
	const started = performance.now();
	// A single stored array in an NPZ is a .npy file inside the archive; it
	// takes the same zero-copy path from its offset.
	const member = datasetMode && buffer.byteLength >= 4 && new Uint8Array(buffer, 0, 1)[0] === 0x50 ? storedNpzMember(buffer) : null;
	const base = member?.offset ?? 0;
	const end = member ? base + member.size : buffer.byteLength;
	if (end - base < 6 || new Uint8Array(buffer, base, 1)[0] !== 0x93) return null;
	const parsed = parseNpyHeader(buffer, base, end - base);
	if (!parsed || (parsed.shape.length !== 2 && parsed.shape.length !== 3)) return null;
	const { shape, dtype } = parsed;
	let dataOffset = base + parsed.dataOffset;
	// Stacks, layout selectors, empty axes and other NPZ archives stay in the
	// persistent Rust dataset. A standalone 2D matrix needs no navigation.
	if (datasetMode && (shape.length !== 2 || shape.some(d => d === 0))) return null;
	const [height, width, shapeChannels = 1] = shape;
	if (shapeChannels !== 1 && shapeChannels !== 3 && shapeChannels !== 4) return null;
	const float64 = dtype === '<f8' || dtype === '=f8';
	const Carrier = float64 ? Float64Array : dtype === '<f4' || dtype === '=f4' ? Float32Array
		: datasetMode && ['|u1', '<u1', '=u1'].includes(dtype) ? Uint8Array
		: datasetMode && (dtype === '<u2' || dtype === '=u2') ? Uint16Array : null;
	if (!Carrier) return null;
	const samples = width * height * shapeChannels;
	const size = Carrier.BYTES_PER_ELEMENT;
	if (!Number.isSafeInteger(samples) || dataOffset + samples * size > end) return null;
	if (dataOffset % size) {
		// A .npy pads its header to align the samples, but the ZIP headers
		// before a member do not. Move the samples back over the already
		// parsed header instead of copying them into a second buffer.
		if (!member) return null;
		const aligned = dataOffset - dataOffset % size;
		new Uint8Array(buffer).copyWithin(aligned, dataOffset, dataOffset + samples * size);
		dataOffset = aligned;
	}
	if (float64) {
		// Samples float32 would round keep the file's own float64 view for
		// readouts beside a narrowed copy; otherwise narrow in place.
		const source = new Float64Array(buffer, dataOffset, samples);
		if (float64Rounds(source)) { return npyResult(Float32Array.from(source), source); }
		try { return npyResult(narrowFloat64InPlace(buffer, dataOffset, samples)); }
		catch (error) {
			// The file bytes are no longer float64: the caller must not hand
			// this buffer to the Rust fallback.
			throw Object.assign(error instanceof Error ? error : new Error(String(error)), { sourceConsumed: true });
		}
	}
	return npyResult(new (Carrier as Float32ArrayConstructor | Uint8ArrayConstructor | Uint16ArrayConstructor)(buffer, dataOffset, samples));

	function npyResult(data: Float32Array | Uint8Array | Uint16Array, exactData?: Float64Array) {
		const computeStats = typeof statsMode === 'boolean' ? statsMode
			: data instanceof Float32Array ? statsMode.float : statsMode.uint;
		let stats: { min: number, max: number } | undefined;
		let validCount: number | undefined, nonFiniteCount: number | undefined;
		const scalarScan = computeStats && shapeChannels === 1 ? scan : undefined;
		if (computeStats) {
			const range = scalarScan ? scalarScan(data)
				: data instanceof Float32Array ? finiteRange(data, shapeChannels, shapeChannels >= 3 ? 3 : 1)
				: { ...integerRange(data), validCount: samples, nonFiniteCount: 0 };
			stats = { min: range.min, max: range.max };
			validCount = range.validCount;
			nonFiniteCount = range.nonFiniteCount;
	}
	return {
		width, height, channels: shapeChannels, data,
		...(exactData ? { exactData } : {}),
		// Keep the same metadata as NumpyDataset, even when the source
		// returns with the samples and no worker retains a dataset handle.
		metadata: datasetMode ? {
			dtype, shape, array: member?.name ?? 'array', fortranOrder: false,
			arrays: [{ name: member?.name ?? 'array', shape, dtype }], selectors: [] as never[],
			selectorResets: { Array: ['Layout', 'Field'] }, selectedIndices: { Array: 0, Layout: 0 },
		} : { dtype },
		sourceRetained: false,
		formatLabel: 'NumPy',
		numericDomain: {
			bitsPerSample: size * 8, sampleFormat: size >= 4 ? 3 : 1, typeMin: 0,
			typeMax: size >= 4 ? 1 : size === 2 ? 65535 : 255,
			sourceNumericType: float64 ? 'float64' : size === 4 ? 'float32' : size === 2 ? 'uint16' : 'uint8',
		},
		stats,
		validCount,
		nonFiniteCount,
		decodedWith: float64 ? 'javascript-in-place (worker)' : 'javascript-zero-copy (worker)',
		decodeTimings: [{ name: scalarScan ? 'decode-npy-wasm-range' : float64 ? 'decode-npy-js-in-place' : 'decode-npy-js-zero-copy', durationMs: performance.now() - started }],
	};
	}
}

/** Whether any sample changes when narrowed to float32 (NaN aside). */
function float64Rounds(samples: Float64Array): boolean {
	for (let i = 0; i < samples.length; i++) {
		const value = samples[i];
		if (Math.fround(value) !== value && value === value) return true;
	}
	return false;
}

/**
 * Narrow little-endian float64 samples to the viewer's f32 carrier inside the
 * file's own buffer, as the Rust decoder's `as f32` does (round to nearest,
 * overflow to infinity, NaN stays NaN). Writing sample i only overwrites
 * bytes of source sample i/2, which has already been read, so no second
 * file-sized buffer is needed. The buffer is then cut to the narrowed samples,
 * which detaches `buffer`: send the returned array's buffer, not the input.
 */
function narrowFloat64InPlace(buffer: ArrayBuffer, dataOffset: number, samples: number): Float32Array {
	const source = new Float64Array(buffer, dataOffset, samples);
	const target = new Float32Array(buffer, dataOffset, samples);
	for (let i = 0; i < samples; i++) target[i] = source[i];
	const end = dataOffset + samples * 4;
	const transfer = (buffer as ArrayBuffer & { transfer?: (length: number) => ArrayBuffer }).transfer;
	if (typeof transfer === 'function') {
		return new Float32Array(transfer.call(buffer, end), dataOffset, samples);
	}
	// Older engines cannot cut a buffer: copy the narrowed samples out, so the
	// file buffer is released once the caller drops it, unlike a view of it.
	return target.slice();
}

const PFM_CHANNELS: Readonly<Record<string, number>> = { Pf: 1, PF: 3, PF4: 4 };

/**
 * Fast display path for ordinary float32 PFM files. PFM stores rows bottom-up.
 * Swap raw words to preserve signed zero and NaN payload bits without row
 * scratch space or per-row views. Half-float files, unusual headers and
 * damaged files remain the Rust decoder's responsibility.
 */
export function decodeNativePfmFast(buffer: ArrayBuffer) {
	if (!IS_LITTLE_ENDIAN) return null;
	const started = performance.now();
	const bytes = new Uint8Array(buffer);
	const header = headerTokens(bytes, 4);
	const channels = header && PFM_CHANNELS[header.tokens[0]];
	if (!header || !channels) return null;
	const [width, height, scale] = header.tokens.slice(1).map(token => /^[-+.\deE]+$/.test(token) ? Number(token) : NaN);
	let offset = header.offset;
	if (bytes[offset] === 13 && bytes[offset + 1] === 10) offset += 2;
	else if (isLineEnd(bytes[offset])) offset++;
	else return null;
	const samples = width * height * channels;
	const rasterBytes = samples * 4;
	if (!Number.isFinite(scale) || scale === 0 || !Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
		|| !Number.isSafeInteger(rasterBytes) || offset + rasterBytes > bytes.length) return null;
	const aligned = offset % 4 === 0 ? offset : 0;
	if (!aligned) { bytes.copyWithin(0, offset, offset + rasterBytes); }
	const words = new Uint32Array(buffer, aligned, samples);
	const stride = width * channels;
	for (let top = 0, bottom = samples - stride; top < bottom; top += stride, bottom -= stride) {
		for (let x = 0; x < stride; x++) {
			const value = words[top + x];
			words[top + x] = words[bottom + x];
			words[bottom + x] = value;
		}
	}
	// A positive scale means big-endian samples.
	const bigEndian = scale > 0;
	if (bigEndian) {
		for (let i = 0; i < samples; i++) {
			const value = words[i];
			const pairs = ((value & 0x00ff00ff) << 8) | ((value >>> 8) & 0x00ff00ff);
			words[i] = (pairs << 16) | (pairs >>> 16);
		}
	}
	const metadata: Record<string, string> = {};
	if (Math.abs(scale) !== 1) metadata['Scale'] = `${Math.abs(scale)} (not applied)`;
	if (bigEndian) metadata['Byte Order'] = 'big endian';
	return {
		width, height, channels, metadata,
		data: new Float32Array(buffer, aligned, samples),
		numericDomain: { bitsPerSample: 32, sampleFormat: 3, typeMin: 0, typeMax: 1, sourceNumericType: 'float32' },
		stats: undefined as { min: number, max: number } | undefined,
		formatLabel: '',
		decodedWith: 'javascript-zero-copy (worker)',
		decodeTimings: [{ name: 'decode-pfm-js-zero-copy', durationMs: performance.now() - started }],
	};
}
