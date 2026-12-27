"use strict";

/**
 * Colour profiles of files whose stored samples the viewer reads itself.
 *
 * The browser turns a tagged image into sRGB when it draws it, so its pixels
 * are no longer the file's. The samples are therefore decoded separately, and
 * after the display range and gamma have been applied the rendered bytes go
 * through the file's profile here (or in the WebGL shader), so the picture
 * keeps the colours the browser shows. Covers the profiles made of tone curves
 * and a matrix (Display P3, Adobe RGB, camera and scanner profiles) and grey
 * tone curves; table-based ones, such as CMYK, stay with the browser.
 */
export interface DisplayTransform {
	/** Linear light per rendered byte: 256 texels of RGBA (alpha unused). */
	curves: Float32Array;
	/** Linear profile colours to linear sRGB, column by column as GLSL reads it. */
	matrix: Float32Array;
	/** The name the profile gives itself. */
	name: string;
}

/** XYZ relative to D50, the ICC connection space, to linear sRGB. */
const D50_TO_SRGB = [
	[3.1341359, -1.6172208, -0.4906625],
	[-0.9787955, 1.9161414, 0.0334540],
	[0.0719453, -0.2289914, 1.4052427],
];

const encodeSrgb = (v: number): number => v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;

/** Output byte for a linear value in steps of 1/65535. */
let encoded: Uint8Array | null = null;
function encodeTable(): Uint8Array {
	encoded ??= Uint8Array.from({ length: 65536 }, (_, i) => Math.round(encodeSrgb(i / 65535) * 255));
	return encoded;
}

/** A `curv` or `para` tone curve as a function of 0..1, or null. */
function toneCurve(view: DataView, at: number, length: number): ((x: number) => number) | null {
	if (length < 12) { return null; }
	const type = view.getUint32(at);
	const fixed = (index: number) => view.getInt32(at + 12 + 4 * index) / 65536;
	if (type === 0x63757276) { // 'curv'
		const count = view.getUint32(at + 8);
		if (count === 0) { return x => x; }
		if (length < 12 + 2 * count) { return null; }
		if (count === 1) {
			const gamma = view.getUint16(at + 12) / 256;
			return x => x ** gamma;
		}
		const value = (i: number) => view.getUint16(at + 12 + 2 * i) / 65535;
		return x => {
			const position = x * (count - 1);
			const i = Math.min(count - 2, Math.floor(position));
			return value(i) + (value(i + 1) - value(i)) * (position - i);
		};
	}
	if (type !== 0x70617261) { return null; } // 'para'
	const kind = view.getUint16(at + 8);
	if (kind > 4 || length < 12 + 4 * [1, 3, 4, 5, 7][kind]) { return null; }
	const [g, a, b, c, d, e, f] = Array.from({ length: [1, 3, 4, 5, 7][kind] }, (_, i) => fixed(i));
	switch (kind) {
		case 0: return x => x ** g;
		case 1: return x => x >= -b / a ? (a * x + b) ** g : 0;
		case 2: return x => x >= -b / a ? (a * x + b) ** g + c : c;
		case 3: return x => x >= d ? (a * x + b) ** g : c * x;
		default: return x => x >= d ? (a * x + b) ** g + e : c * x + f;
	}
}

/** The description of a profile, from its v2 `desc` or v4 `mluc` element. */
function describe(view: DataView, at: number, length: number): string {
	const type = view.getUint32(at);
	let text = '';
	if (type === 0x64657363 && length > 12) {
		const end = Math.min(length, 12 + view.getUint32(at + 8));
		for (let i = 12; i < end; i++) { text += String.fromCharCode(view.getUint8(at + i)); }
	} else if (type === 0x6d6c7563 && length >= 28) {
		const start = view.getUint32(at + 24);
		const end = Math.min(length - 1, start + view.getUint32(at + 20));
		for (let i = start; i < end; i += 2) { text += String.fromCharCode(view.getUint16(at + i)); }
	}
	return text.replace(/\0.*$/s, '').trim();
}

/** The elements of a profile by their four-letter name. */
function profileTags(view: DataView): Map<string, { at: number; length: number }> | null {
	if (view.byteLength < 132 || view.getUint32(36) !== 0x61637370) { return null; } // 'acsp'
	const tags = new Map<string, { at: number; length: number }>();
	const count = Math.min(view.getUint32(128), (view.byteLength - 132) / 12 | 0);
	for (let i = 0; i < count; i++) {
		const entry = 132 + 12 * i;
		const name = String.fromCharCode(...[0, 1, 2, 3].map(k => view.getUint8(entry + k)));
		const at = view.getUint32(entry + 4);
		const length = view.getUint32(entry + 8);
		if (length >= 8 && at + length <= view.byteLength) { tags.set(name, { at, length }); }
	}
	return tags;
}

export function profileName(profile: Uint8Array): string {
	const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
	const tag = profileTags(view)?.get('desc');
	return tag ? describe(view, tag.at, tag.length) : '';
}

/**
 * How to show samples of `channels` components (1 or 3) tagged with `profile`.
 * Null when the profile needs more than curves and a matrix, does not fit the
 * samples, or means sRGB within one level, where the browser changes nothing.
 */
export function displayTransform(profile: Uint8Array, channels: number): DisplayTransform | null {
	const transform = profileTransform(profile, channels);
	return transform && changesColours(transform, channels) ? transform : null;
}

/** The transform of a profile made of curves and a matrix, also where it changes nothing; null for others. */
export function profileTransform(profile: Uint8Array, channels: number): DisplayTransform | null {
	const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
	const tags = profileTags(view);
	// The browser ignores a profile of a later version or for another white.
	const white = tags && [68, 72, 76].map(at => view.getInt32(at) / 65536);
	if (!white || view.getUint8(8) > 4 || [0.9642, 1, 0.8249].some((v, i) => Math.abs(white[i] - v) > 0.01)) { return null; }
	if (!tags || tags.has('A2B0') || view.getUint32(20) !== 0x58595a20) { return null; } // PCS 'XYZ '
	const space = view.getUint32(16);
	const grey = channels === 1 && space === 0x47524159; // 'GRAY'
	if (!grey && !(channels === 3 && space === 0x52474220)) { return null; } // 'RGB '

	const curves = new Float32Array(1024);
	const matrix = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
	for (const [c, name] of ['r', 'g', 'b'].entries()) {
		const tag = tags.get(grey ? 'kTRC' : `${name}TRC`);
		const curve = tag && toneCurve(view, tag.at, tag.length);
		if (!curve) { return null; }
		for (let i = 0; i < 256; i++) { curves[4 * i + c] = curve(i / 255); }
		if (grey) { continue; }
		const colorant = tags.get(`${name}XYZ`);
		if (!colorant || colorant.length < 20) { return null; }
		const xyz = [0, 1, 2].map(k => view.getInt32(colorant.at + 8 + 4 * k) / 65536);
		for (let row = 0; row < 3; row++) {
			matrix[3 * c + row] = D50_TO_SRGB[row].reduce((sum, factor, k) => sum + factor * xyz[k], 0);
		}
	}
	if (![...curves, ...matrix].every(Number.isFinite)) { return null; }
	return { curves, matrix, name: profileName(profile) };
}

function changesColours(transform: DisplayTransform, channels: number): boolean {
	const probe = new Uint8ClampedArray(4 * 4 * 256);
	for (let i = 0; i < 256; i++) {
		probe.set([i, i, i, 255, i, 0, 0, 255, 0, i, 0, 255, 0, 0, i, 255], 16 * i);
	}
	const seen = probe.slice();
	applyDisplayTransform(seen, transform);
	const colours = channels === 1 ? 1 : 4;
	return seen.some((v, i) => (i >> 2) % 4 < colours && Math.abs(v - probe[i]) > 1);
}

/** Turn rendered RGBA bytes, encoded as the profile says, into sRGB in place. */
export function applyDisplayTransform(rgba: Uint8ClampedArray, { curves, matrix: m }: DisplayTransform): void {
	const encode = encodeTable();
	const byte = (v: number) => encode[v <= 0 ? 0 : v >= 1 ? 65535 : (v * 65535 + 0.5) | 0];
	for (let i = 0; i < rgba.length; i += 4) {
		const r = curves[4 * rgba[i]];
		const g = curves[4 * rgba[i + 1] + 1];
		const b = curves[4 * rgba[i + 2] + 2];
		rgba[i] = byte(m[0] * r + m[3] * g + m[6] * b);
		rgba[i + 1] = byte(m[1] * r + m[4] * g + m[7] * b);
		rgba[i + 2] = byte(m[2] * r + m[5] * g + m[8] * b);
	}
}
