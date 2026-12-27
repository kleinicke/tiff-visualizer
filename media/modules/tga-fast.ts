/**
 * An accelerator for the TGA layouts nearly every file uses: 24/32-bit colour,
 * 8-bit grey and 8-bit indices into a 24/32-bit colour map, plain or run-length
 * encoded, rows stored left to right. It writes one 32-bit word per pixel along
 * each row (plain colour from whole-word reads, so a 5120² 24-bit image expands
 * in ~30 ms) on the fast raw worker, which starts without WebAssembly.
 * Everything else (15/16-bit, right-to-left rows, damaged files) returns null
 * and keeps its buffer for the Rust decoder
 * (`crates/image-decoders/src/formats/tga.rs`), whose output this matches
 * byte for byte: BGR(A) to RGBA, alpha 255 without an alpha channel, the
 * 32-bit alpha byte kept unless it is unused, bottom-up rows flipped.
 */

/** The header fields the expansion reads. */
export interface TgaLayout {
	width: number;
	height: number;
	pixelDepth: number;
	flags: number;
	isGreyColor: boolean;
	hasColorMap: boolean;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/**
 * Write `pixels` (the uncompressed pixel bytes after the header) into `out`, a
 * width × height RGBA buffer. Returns false, writing nothing, when the layout
 * is not one handled here.
 */
export function expandTgaPixels(header: TgaLayout, pixels: Uint8Array, out: Uint8ClampedArray): boolean {
	const { width, height, pixelDepth, isGreyColor, hasColorMap } = header;
	const origin = (header.flags & 0x30) >> 4;
	// Origins 1 and 3 store each row right to left.
	if (!LITTLE_ENDIAN || hasColorMap || origin === 1 || origin === 3) { return false; }
	const bytes = pixelDepth >> 3;
	const supported = isGreyColor ? pixelDepth === 8 : pixelDepth === 24 || pixelDepth === 32;
	if (!supported || out.length !== width * height * 4 || out.byteOffset % 4 !== 0) { return false; }
	const rowBytes = width * bytes;
	if (pixels.length < rowBytes * height) { return false; }
	const words = new Uint32Array(out.buffer, out.byteOffset, width * height);
	// Unaligned little-endian words: three hold four BGR pixels.
	const view = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength);
	const topDown = origin === 2;
	for (let row = 0; row < height; row++) {
		const y = topDown ? row : height - 1 - row;
		let source = row * rowBytes;
		let target = y * width;
		const end = target + width;
		if (pixelDepth === 24) {
			const end4 = target + (width & ~3);
			for (; target < end4; target += 4, source += 12) {
				const w0 = view.getUint32(source, true), w1 = view.getUint32(source + 4, true), w2 = view.getUint32(source + 8, true);
				words[target] = 0xff000000 | ((w0 & 0xff) << 16) | (w0 & 0xff00) | ((w0 >>> 16) & 0xff);
				words[target + 1] = 0xff000000 | ((w0 >>> 24) << 16) | ((w1 & 0xff) << 8) | ((w1 >>> 8) & 0xff);
				words[target + 2] = 0xff000000 | (((w1 >>> 16) & 0xff) << 16) | ((w1 >>> 24) << 8) | (w2 & 0xff);
				words[target + 3] = 0xff000000 | ((w2 & 0xff00) << 8) | ((w2 >>> 8) & 0xff00) | (w2 >>> 24);
			}
			for (; target < end; target++, source += 3) {
				words[target] = 0xff000000 | (pixels[source] << 16) | (pixels[source + 1] << 8) | pixels[source + 2];
			}
		} else if (pixelDepth === 32) {
			for (; target < end; target++, source += 4) {
				const bgra = view.getUint32(source, true);
				words[target] = (bgra & 0xff00ff00) | ((bgra & 0xff) << 16) | ((bgra >>> 16) & 0xff);
			}
		} else {
			for (; target < end; target++, source++) {
				words[target] = 0xff000000 | (pixels[source] * 0x010101);
			}
		}
	}
	return true;
}

/** The header, read only far enough to choose the fast path. */
function readHeader(bytes: Uint8Array) {
	if (bytes.length < 18) { return null; }
	const u16 = (at: number) => bytes[at] | (bytes[at + 1] << 8);
	const runLength = bytes[2] >= 9;
	const imageType = runLength ? bytes[2] - 8 : bytes[2];
	if (imageType < 1 || imageType > 3) { return null; }
	return {
		idLength: bytes[0], imageType, runLength,
		mapFirst: u16(3), mapLength: bytes[1] === 1 ? u16(5) : 0, mapDepth: bytes[7],
		width: u16(12), height: u16(14), pixelDepth: bytes[16], flags: bytes[17],
		isGreyColor: imageType === 3, hasColorMap: imageType === 1,
	};
}

/** The colour of each 8-bit index as an RGBA word, or null for other maps. */
function readColorMap(bytes: Uint8Array, start: number, first: number, length: number, depth: number): Uint32Array | null {
	const entry = depth >> 3;
	if (!length || (depth !== 24 && depth !== 32) || start + length * entry > bytes.length) { return null; }
	const words = new Uint32Array(256).fill(0xff000000);
	for (let i = 0; i < length && first + i < 256; i++) {
		const at = start + i * entry;
		words[first + i] = ((depth === 32 ? bytes[at + 3] : 255) << 24) | (bytes[at] << 16) | (bytes[at + 1] << 8) | bytes[at + 2];
	}
	return words;
}

/** Write indexed or run-length encoded pixels; false when the data ends early. */
function expandWords(
	body: Uint8Array, runLength: boolean, bytes: number, colors: Uint32Array | null,
	width: number, height: number, topDown: boolean, words: Uint32Array,
): boolean {
	const read = (at: number): number => colors ? colors[body[at]]
		: bytes === 1 ? 0xff000000 | (body[at] * 0x010101)
			: ((bytes === 4 ? body[at + 3] : 255) << 24) | (body[at] << 16) | (body[at + 1] << 8) | body[at + 2];
	let source = 0, packet = 0, repeat = false, word = 0;
	for (let row = 0; row < height; row++) {
		let target = (topDown ? row : height - 1 - row) * width;
		const end = target + width;
		while (target < end) {
			// A packet may continue from the previous row.
			if (packet === 0) {
				if (runLength) {
					if (source >= body.length) { return false; }
					const code = body[source++];
					repeat = code >= 128;
					packet = (code & 127) + 1;
				} else {
					packet = width * height;
				}
				if (source + (repeat ? 1 : packet) * bytes > body.length) { return false; }
				if (repeat) { word = read(source); source += bytes; }
			}
			const count = Math.min(packet, end - target);
			if (repeat) {
				words.fill(word, target, target + count);
				target += count;
			} else {
				for (const stop = target + count; target < stop; target++, source += bytes) { words[target] = read(source); }
			}
			packet -= count;
		}
	}
	return true;
}

/** The TGA 2.0 extension area's word on alpha: 0-2 none, 3 straight, 4 premultiplied. */
function attributesType(bytes: Uint8Array): number | null {
	const footer = bytes.length - 26;
	if (footer < 0 || String.fromCharCode(...bytes.subarray(footer + 8, footer + 25)) !== 'TRUEVISION-XFILE.') { return null; }
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const area = view.getUint32(footer, true);
	if (area === 0 || area + 495 > bytes.length || view.getUint16(area, true) < 495) { return null; }
	return bytes[area + 494];
}

/** Make the image opaque when its alpha channel is unused; returns whether it is used. */
function keepAlpha(bytes: Uint8Array, words: Uint32Array): boolean {
	const type = attributesType(bytes);
	const used = type === 3 || ((type === null || type > 3) && words.some(word => word >>> 24 !== 0));
	if (!used) { for (let i = 0; i < words.length; i++) { words[i] |= 0xff000000; } }
	return used;
}

/**
 * Decode a common-layout TGA, or return null so the caller hands the
 * untouched buffer to Rust.
 */
export function decodeTgaFast(buffer: ArrayBuffer) {
	const bytes = new Uint8Array(buffer);
	const header = readHeader(bytes);
	if (!header || !header.width || !header.height || (header.flags & 0x10) || !LITTLE_ENDIAN) { return null; }
	const { width, height, pixelDepth, isGreyColor, hasColorMap, runLength, mapLength, mapDepth } = header;
	if (isGreyColor || hasColorMap ? pixelDepth !== 8 : pixelDepth !== 24 && pixelDepth !== 32) { return null; }
	const mapStart = 18 + header.idLength;
	const colors = hasColorMap ? readColorMap(bytes, mapStart, header.mapFirst, mapLength, mapDepth) : null;
	if (hasColorMap && !colors) { return null; }
	const body = bytes.subarray(mapStart + mapLength * Math.ceil(mapDepth / 8));
	// A packet holds at most 128 pixels, so a tiny file cannot ask for a huge image.
	const stored = runLength ? Math.floor(width * height / 128) * (1 + (pixelDepth >> 3)) : width * height * (pixelDepth >> 3);
	if (body.length < stored) { return null; }
	const data = new Uint8ClampedArray(width * height * 4);
	const words = new Uint32Array(data.buffer);
	const done = runLength || colors
		? expandWords(body, runLength, pixelDepth >> 3, colors, width, height, (header.flags & 0x20) !== 0, words)
		: expandTgaPixels(header, body, data);
	if (!done) { return null; }
	const stored32 = hasColorMap ? mapDepth === 32 : pixelDepth === 32;
	return {
		width, height, data, originalBitDepth: pixelDepth, originalIsGrey: isGreyColor,
		hasEncoding: runLength, hasAlpha: stored32 && keepAlpha(bytes, words),
	};
}
