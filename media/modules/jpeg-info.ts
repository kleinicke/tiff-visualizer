"use strict";

import { profileName } from './icc-display.js';
import { jpegSegments } from './jpeg-process.js';
import type { TagEntry } from './tiff-tag-utils.js';

const ICC = 'ICC_PROFILE\0';

const text = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes);
const startsWith = (bytes: Uint8Array, at: number, prefix: string) =>
	Array.from(prefix, (c, i) => bytes[at + i] === c.charCodeAt(0)).every(Boolean);

/** The ICC profile of a JPEG, joined from its APP2 parts; null if incomplete. */
export function readJpegIccProfile(bytes: Uint8Array): Uint8Array | null {
	const parts: Uint8Array[] = [];
	let count = 0;
	for (const { marker, start, end } of jpegSegments(bytes)) {
		if (marker !== 0xe2 || end > bytes.length || end - start < 14 || !startsWith(bytes, start, ICC)) { continue; }
		parts[bytes[start + 12] - 1] = bytes.subarray(start + 14, end);
		count = bytes[start + 13];
	}
	if (!count || parts.length !== count || Array.from(parts).some(part => !part)) { return null; }
	if (count === 1) { return parts[0]; }
	const profile = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) { profile.set(part, at); at += part.length; }
	return profile;
}

/** The luminance table of the standard's annex K, in zigzag order, at quality 50. */
const STANDARD_LUMINANCE = [
	16, 11, 12, 14, 12, 10, 16, 14, 13, 14, 18, 17, 16, 19, 24, 40, 26, 24, 22, 22, 24, 49, 35, 37, 29, 40, 58, 51, 61, 60, 57, 51,
	56, 55, 64, 72, 92, 78, 64, 68, 87, 69, 55, 56, 80, 109, 81, 87, 95, 98, 103, 104, 103, 62, 77, 113, 121, 112, 100, 120, 92, 101, 103, 99,
];

/** libjpeg's quality setting whose luminance table is closest in scale. */
function quality(table: number[]): number {
	const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
	const scale = 100 * total(table) / total(STANDARD_LUMINANCE);
	return Math.round(Math.min(100, Math.max(1, scale <= 100 ? (200 - scale) / 2 : 5000 / scale)));
}

const CODING: Record<number, string> = {
	0xc0: 'Baseline', 0xc1: 'Extended sequential', 0xc2: 'Progressive', 0xc3: 'Lossless',
	0xc9: 'Sequential, arithmetic coding', 0xca: 'Progressive, arithmetic coding', 0xf7: 'JPEG-LS',
};

/** `4:2:0` and the like, from the sampling factors of the first two components. */
function subsampling(bytes: Uint8Array, start: number): string {
	const [h, v, ch, cv] = [bytes[start + 7] >> 4, bytes[start + 7] & 15, bytes[start + 10] >> 4, bytes[start + 10] & 15];
	const names: Record<string, string> = { '1x1': '4:4:4', '2x1': '4:2:2', '2x2': '4:2:0', '1x2': '4:4:0', '4x1': '4:1:1', '4x2': '4:1:0' };
	const ratio = `${h / ch}x${v / cv}`;
	return names[ratio] ?? ratio;
}

/** What the header of a JPEG says besides Exif, for the Metadata panel. */
export function jpegTags(bytes: Uint8Array): TagEntry[] {
	const tags: TagEntry[] = [];
	const add = (name: string, value: string) => { tags.push({ tag: null, name, group: 'JPEG', value }); };
	let luminance: number[] | null = null;
	let lossy = false;
	for (const { marker, start, end } of jpegSegments(bytes)) {
		if (end > bytes.length) { break; }
		if (CODING[marker]) {
			lossy = marker !== 0xc3 && marker !== 0xf7;
			add('Coding', CODING[marker]);
			if (lossy && bytes[start + 5] === 3 && end - start >= 15) { add('Chroma subsampling', subsampling(bytes, start)); }
		} else if (marker === 0xdb) {
			for (let at = start; at < end;) {
				const wide = bytes[at] >> 4;
				if ((bytes[at] & 15) === 0 && at + 65 + 64 * wide <= end) {
					luminance = Array.from({ length: 64 }, (_, i) => wide ? (bytes[at + 1 + 2 * i] << 8) | bytes[at + 2 + 2 * i] : bytes[at + 1 + i]);
				}
				at += 65 + 64 * wide;
			}
		} else if (marker === 0xfe) {
			const comment = text(bytes.subarray(start, end)).replace(/\0+$/, '').trim();
			if (comment) { add('Comment', comment); }
		} else if (marker === 0xe0 && end - start >= 12 && startsWith(bytes, start, 'JFIF\0') && bytes[start + 7]) {
			const [x, y] = [(bytes[start + 8] << 8) | bytes[start + 9], (bytes[start + 10] << 8) | bytes[start + 11]];
			if (x && y) { add('Density', `${x === y ? x : `${x} x ${y}`} pixels per ${bytes[start + 7] === 1 ? 'inch' : 'cm'}`); }
		}
	}
	if (lossy && luminance) { add('Quality', `about ${quality(luminance)} of 100 (estimated from the quantization)`); }
	const profile = readJpegIccProfile(bytes);
	if (profile) { add('Colour profile', profileName(profile) || 'unnamed'); }
	return tags;
}
