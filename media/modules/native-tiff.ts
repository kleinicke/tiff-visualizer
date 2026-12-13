import { swapSamples, type SwapBytes } from './swap-samples.js';

/** Ordinary integer RGB has no independently selectable data bands or alpha.
 * Keep only the interleaved buffer shared by rendering and sample consumers. */
export function isPackedTiffRgb(channels: number, photo: number, format: number, bits: number) {
	return channels === 3 && photo === 2 && format === 1 && (bits === 8 || bits === 16);
}

/**
 * A contiguous grayscale or RGB raster can stay in the transferred source. Rust still
 * validates the TIFF layout and provides all tags. Only accept tightly packed
 * strips, including a possibly shorter final strip. Byte-addressed
 * preview bands can start anywhere. Whole rasters use one aligned copy if
 * the first sample starts between typed-array boundaries or needs a byte swap.
 */
export function nativeTiffLayout(plan: any, sourceLength: number, allowSwap = false) {
	if (!plan || plan.compression !== 1 || plan.predictor !== 1 || plan.tile_width
		|| plan.orientation !== 1 || plan.planar_configuration !== 1
		|| (!plan.little_endian && !allowSwap)
		|| new Uint8Array(Uint16Array.of(1).buffer)[0] !== 1) { return null; }
	const bits = plan.bits_per_sample;
	const format = plan.sample_format;
	const channels = plan.channels;
	const photo = plan.photometric_interpretation;
	if (!(channels === 1 && photo === 1) && !isPackedTiffRgb(channels, photo, format, bits)) { return null; }
	const Carrier = format === 1 && bits === 8 ? Uint8Array
		: format === 1 && bits === 16 ? Uint16Array
			: format === 3 && bits === 32 ? Float32Array : null;
	if (!Carrier) { return null; }

	const { width, height, offsets, counts } = plan;
	const rows = plan.rows_per_strip;
	const first = offsets[0];
	const length = width * height * channels;
	const byteLength = length * Carrier.BYTES_PER_ELEMENT;
	if (!width || !height || !rows || !Number.isSafeInteger(byteLength)
		|| !Number.isSafeInteger(first) || first < 0
		|| first + byteLength > sourceLength || offsets.length !== Math.ceil(height / rows)
		|| counts.length !== offsets.length) { return null; }
	const rowBytes = width * channels * Carrier.BYTES_PER_ELEMENT;
	for (let i = 0; i < offsets.length; i++) {
		if (offsets[i] !== first + i * rows * rowBytes
			|| counts[i] !== Math.min(rows, height - i * rows) * rowBytes) { return null; }
	}
	return { Carrier, width, height, channels, photo, bits, format, first, length, byteLength, rows, counts };
}

export function nativeTiffRaster(
	buffer: ArrayBuffer, metadata: Uint8Array, plan: any,
	readTags: (bytes: Uint8Array) => any, started: number,
	swap?: SwapBytes,
) {
	const layout = nativeTiffLayout(plan, buffer.byteLength, !!swap);
	if (!layout) { return null; }
	const { Carrier, width, height, channels, photo, bits, format, first, length, byteLength, rows, counts } = layout;
	const tags = readTags(metadata);
	try {
		if (tags.page_count !== 1 || tags.photometric_interpretation !== photo) { return null; }
		// Do not slide pixels down over the header. Navigation and metadata
		// consumers still expect the exact source file after worker transfer.
		const swapWidth = !plan.little_endian && bits > 8 ? bits / 8 : 0;
		const aligned = !swapWidth && first % Carrier.BYTES_PER_ELEMENT === 0;
		const data = aligned ? new Carrier(buffer, first, length)
			: new Carrier(buffer.slice(first, first + byteLength));
		if (swapWidth === 2 || swapWidth === 4) {
			swapSamples(new Uint8Array(data.buffer), swapWidth, swap!);
		}
		return {
			pageIndex: 0, pageCount: 1, width, height, channels,
			bitsPerSample: bits, sampleFormat: format, sampleKind: bits === 8 ? 1 : bits === 16 ? 3 : 0,
			compression: 1, predictor: 1, photometricInterpretation: photo, planarConfiguration: 1,
			rowsPerStrip: rows, stripCount: counts.length, stripByteCountTotal: byteLength,
			stripByteCountMax: counts[0], tileWidth: 0, tileLength: 0, tileCount: 0,
			directDecode: true, data, rasters: channels === 1 ? [data] : [], min: NaN, max: NaN,
			allTagsJson: tags.all_tags_json, omeXml: tags.ome_xml || undefined,
			geoJson: tags.geo_json || undefined, pageDirectoryJson: tags.page_directory_json || undefined,
			decodedWith: aligned ? 'native TIFF view' : swapWidth ? 'TIFF byte swap' : 'native TIFF aligned copy',
			decodeTimings: [{ name: aligned ? 'decode-tiff-native-view' : swapWidth ? 'decode-tiff-byte-swap' : 'decode-tiff-aligned-copy', durationMs: performance.now() - started }],
		};
	} finally { tags.free(); }
}

/** Rust's scalar preview routes preserve the source's unsigned domain. */
export function previewCarrier(bits: number) {
	return bits === 8 ? Uint8Array : bits === 16 ? Uint16Array : Float32Array;
}

/** One sampler for desktop file reads and in-memory webview streams. Rust
 * computes the finite range over every source sample, including those off
 * the preview grid. A callback may reuse its storage after each band. */
export async function sampleRawPreview(wasm: any, width: number, height: number, step: number,
	read: (offset: number, length: number) => Uint8Array | Promise<Uint8Array>, bits = 32) {
	const stride = Math.ceil(width / step);
	const Carrier = previewCarrier(bits);
	const data = new Carrier(stride * Math.ceil(height / step));
	const rowBytes = width * Carrier.BYTES_PER_ELEMENT;
	const rows = Math.max(1, Math.floor(1_048_576 / width));
	let min = Infinity, max = -Infinity;
	for (let y = 0; y < height; y += rows) {
		const length = Math.min(rows, height - y) * rowBytes;
		const band = await read(y * rowBytes, length);
		if (band.length !== length) { throw new Error('Short raw TIFF band'); }
		const part = wasm.decode_tiff_preview_range(band, Uint32Array.of(length),
			y / rows, width, height, 1, bits, 1, rows, 1, bits === 32 ? 3 : 1, true, 1, 1, 0, 0, 1, 0, 1, step);
		try {
			data.set(part.take_data(), Math.ceil(y / step) * stride);
			if (part.min < min) { min = part.min; }
			if (part.max > max) { max = part.max; }
		} finally { part.free(); }
	}
	return { data, min, max };
}
