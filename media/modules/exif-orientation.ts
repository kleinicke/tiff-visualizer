/** The Orientation (1-8) of a TIFF-structured Exif block, 1 when it has none. */
export function exifOrientation(blob: Uint8Array | null | undefined): number {
	if (!blob || blob.length < 14) { return 1; }
	const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
	const little = view.getUint16(0) === 0x4949;
	const directory = view.getUint32(4, little);
	if (directory + 2 > blob.length) { return 1; }
	const count = view.getUint16(directory, little);
	for (let i = 0; i < count; i++) {
		const entry = directory + 2 + i * 12;
		if (entry + 12 > blob.length) { break; }
		if (view.getUint16(entry, little) !== 274) { continue; }
		const value = view.getUint16(entry + 8, little);
		return value >= 1 && value <= 8 ? value : 1;
	}
	return 1;
}

/**
 * Turn interleaved samples the way Exif `orientation` says the image is meant
 * to be seen, as the browser turns its own decode of the file.
 */
export function orientSamples<T extends Uint8Array | Uint8ClampedArray | Uint16Array>(
	data: T, width: number, height: number, channels: number, orientation: number,
): { data: T; width: number; height: number } {
	if (orientation < 2 || orientation > 8) { return { data, width, height }; }
	const swap = orientation >= 5;
	const outWidth = swap ? height : width;
	const outHeight = swap ? width : height;
	const out = new (data.constructor as new (length: number) => T)(width * height * channels);
	// The stored pixel shown at the top left, and the steps to the pixels
	// right of and below it.
	const right = swap ? width : 1;
	const down = swap ? 1 : width;
	const flipX = orientation === 2 || orientation === 3 || orientation === 6 || orientation === 7;
	const flipY = orientation === 3 || orientation === 4 || orientation === 7 || orientation === 8;
	const stepX = flipX ? -right : right;
	const stepY = flipY ? -down : down;
	const first = (flipX ? (outWidth - 1) * right : 0) + (flipY ? (outHeight - 1) * down : 0);
	let target = 0;
	for (let y = 0; y < outHeight; y++) {
		let pixel = first + y * stepY;
		for (let x = 0; x < outWidth; x++, pixel += stepX) {
			const source = pixel * channels;
			for (let c = 0; c < channels; c++) { out[target++] = data[source + c]; }
		}
	}
	return { data: out, width: outWidth, height: outHeight };
}
