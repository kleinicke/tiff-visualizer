import { releaseBuffer } from './release-buffer.js';
import { swapSamples, type SwapBytes } from './swap-samples.js';

/** Ordinary integer RGB and RGBA have no independently selectable data bands.
 * Keep only the interleaved buffer shared by rendering and sample consumers. */
export function isPackedTiffRgb(channels: number, photo: number, format: number, bits: number) {
	return (channels === 3 || channels === 4) && photo === 2 && format === 1 && (bits === 8 || bits === 16);
}

/**
 * Rust validates the TIFF and supplies the block directory. A byte-addressed
 * preview needs contiguous little-endian bands. A complete raster can also
 * assemble separate strips or padded tiles and swap byte order afterwards.
 */
export function nativeTiffLayout(plan: any, sourceLength: number, wholeRaster = false) {
	if (!plan || plan.compression !== 1 || plan.predictor !== 1
		|| plan.orientation !== 1 || plan.planar_configuration !== 1
		|| (!wholeRaster && (!plan.little_endian || plan.tile_width))
		|| new Uint8Array(Uint16Array.of(1).buffer)[0] !== 1) { return null; }
	const bits = plan.bits_per_sample;
	const format = plan.sample_format;
	const channels = plan.channels;
	const photo = plan.photometric_interpretation;
	if (!(channels === 1 && photo <= 1) && !isPackedTiffRgb(channels, photo, format, bits)) { return null; }
	const Carrier = format === 1 && bits === 8 ? Uint8Array
		: format === 1 && bits === 16 ? Uint16Array
			: format === 3 && bits === 32 ? Float32Array : null;
	if (!Carrier) { return null; }

	const { width, height, offsets, counts } = plan;
	const rows = plan.rows_per_strip;
	const first = offsets[0];
	const length = width * height * channels;
	const pixelBytes = channels * Carrier.BYTES_PER_ELEMENT;
	const byteLength = length * Carrier.BYTES_PER_ELEMENT;
	const tileWidth = plan.tile_width || 0;
	const tileLength = plan.tile_length || 0;
	const across = tileWidth ? Math.ceil(width / tileWidth) : 1;
	if (!width || !height || !rows || !Number.isSafeInteger(byteLength)
		|| byteLength > sourceLength || counts.length !== offsets.length
		|| offsets.length !== across * Math.ceil(height / rows)) { return null; }
	let scattered = false;
	if (tileWidth) {
		// Each stored tile includes right and bottom padding. Sparse and
		// variable-sized blocks retain the ordinary Rust decoder.
		const size = tileWidth * tileLength * pixelBytes;
		if (rows !== tileLength || !Number.isSafeInteger(size) || size > sourceLength) { return null; }
		for (let i = 0; i < offsets.length; i++) {
			if (counts[i] !== size || !Number.isSafeInteger(offsets[i])
				|| offsets[i] < 0 || offsets[i] > sourceLength - size) { return null; }
		}
	} else {
		const rowBytes = width * pixelBytes;
		for (let i = 0; i < offsets.length; i++) {
			const offset = offsets[i];
			const size = Math.min(rows, height - i * rows) * rowBytes;
			if (counts[i] !== size || !Number.isSafeInteger(offset)
				|| offset < 0 || offset > sourceLength - size) { return null; }
			if (offset !== first + i * rows * rowBytes) { scattered = true; }
		}
		// A preview reads by row offset. Only a complete raster may gather
		// disjoint strips in the order given by the directory.
		if (scattered && !wholeRaster) { return null; }
	}
	return { Carrier, width, height, channels, photo, bits, format, first, length, byteLength, rows, counts,
		offsets, tileWidth, tileLength, pixelBytes, across, scattered };
}

/** Copy runs of adjacent strips directly to the final, aligned allocation.
 * Byte copies preserve NaN payloads and leave the original TIFF intact. */
function assembleStrips(buffer: ArrayBuffer, layout: NonNullable<ReturnType<typeof nativeTiffLayout>>) {
	const { byteLength, offsets, counts } = layout;
	const output = new Uint8Array(byteLength);
	let dst = 0;
	for (let i = 0; i < offsets.length;) {
		const start = offsets[i];
		let length = counts[i++];
		while (i < offsets.length && offsets[i] === start + length) { length += counts[i++]; }
		output.set(new Uint8Array(buffer, start, length), dst);
		dst += length;
	}
	return output.buffer;
}

/** Copy views of the original tile rows directly into the final buffer.
 * Use bytes throughout to keep float payload bits intact. */
function assembleTiles(buffer: ArrayBuffer, layout: NonNullable<ReturnType<typeof nativeTiffLayout>>) {
	const { width, height, tileWidth, tileLength, offsets, pixelBytes, across, byteLength } = layout;
	const output = new Uint8Array(byteLength);
	const stride = width * pixelBytes;
	const pitch = tileWidth * pixelBytes;
	for (let i = 0; i < offsets.length; i++) {
		const x = (i % across) * tileWidth;
		const y = Math.floor(i / across) * tileLength;
		const bytes = Math.min(tileWidth, width - x) * pixelBytes;
		const rows = Math.min(tileLength, height - y);
		let src = offsets[i], dst = y * stride + x * pixelBytes;
		for (let row = 0; row < rows; row++, src += pitch, dst += stride) {
			output.set(new Uint8Array(buffer, src, bytes), dst);
		}
	}
	return output.buffer;
}

/**
 * The raster of an uncompressed image straight from the file. With
 * `pageIndex`, `plan` and `readTags` describe that page of a multi-image file,
 * which is copied out rather than viewed: a view would keep every other page
 * alive for as long as this one is displayed or cached.
 */
export function nativeTiffRaster(
	buffer: ArrayBuffer, metadata: Uint8Array, plan: any,
	readTags: (bytes: Uint8Array) => any, started: number,
	swap?: SwapBytes, pageIndex?: number, payloadOffset = 0,
) {
	const layout = nativeTiffLayout(plan, buffer.byteLength + payloadOffset, !!swap);
	if (!layout) { return null; }
	const { Carrier, width, height, channels, photo, bits, format, length, byteLength, rows, counts, tileWidth, tileLength } = layout;
	const first = layout.first - payloadOffset;
	if (payloadOffset && (first !== 0 || byteLength !== buffer.byteLength || tileWidth || layout.scattered)) { return null; }
	const tags = readTags(metadata);
	try {
		if ((pageIndex === undefined && tags.page_count !== 1) || tags.photometric_interpretation !== photo) { return null; }
		// Do not slide pixels down over the header. Navigation and metadata
		// consumers still expect the exact source file after worker transfer.
		const swapWidth = !plan.little_endian && bits > 8 ? bits / 8 : 0;
		const aligned = tags.page_count === 1 && !tileWidth && !layout.scattered
			&& !swapWidth && first % Carrier.BYTES_PER_ELEMENT === 0;
		const data = aligned ? new Carrier(buffer, first, length)
			: new Carrier(tileWidth ? assembleTiles(buffer, layout)
				: layout.scattered ? assembleStrips(buffer, layout) : buffer.slice(first, first + byteLength));
		if (swapWidth === 2 || swapWidth === 4) {
			swapSamples(new Uint8Array(data.buffer), swapWidth, swap!);
		}
		const [decodedWith, name] = tileWidth ? ['native TIFF tiles', 'decode-tiff-native-tiles']
			: layout.scattered ? ['native TIFF strips', 'decode-tiff-native-strips']
			: aligned ? ['native TIFF view', 'decode-tiff-native-view']
			: swapWidth ? ['TIFF byte swap', 'decode-tiff-byte-swap']
			: ['native TIFF aligned copy', 'decode-tiff-aligned-copy'];
		return {
			pageIndex: pageIndex ?? 0, pageCount: tags.page_count, width, height, channels,
			bitsPerSample: bits, sampleFormat: format, sampleKind: bits === 8 ? 1 : bits === 16 ? 3 : 0,
			compression: 1, predictor: 1, photometricInterpretation: photo, planarConfiguration: 1,
			rowsPerStrip: tags.rows_per_strip ?? (tileWidth ? height : rows), stripCount: tileWidth ? 0 : counts.length,
			stripByteCountTotal: tileWidth ? 0 : byteLength, stripByteCountMax: tileWidth ? 0 : counts[0],
			tileWidth, tileLength, tileCount: tileWidth ? counts.length : 0,
			directDecode: !tileWidth, data, rasters: channels === 1 ? [data] : [], min: NaN, max: NaN,
			allTagsJson: tags.all_tags_json, omeXml: tags.ome_xml || undefined,
			geoJson: tags.geo_json || undefined, pageDirectoryJson: tags.page_directory_json || undefined,
			decodedWith,
			decodeTimings: [{ name, durationMs: performance.now() - started }],
		};
	} finally { tags.free(); }
}

/** Rust's scalar preview routes preserve the source's unsigned domain; other samples are floats. */
export function previewCarrier(bits: number, sampleFormat = bits === 32 ? 3 : 1) {
	return sampleFormat !== 1 ? Float32Array : bits === 8 ? Uint8Array : bits === 16 ? Uint16Array : Float32Array;
}

interface PreviewPart {
	min: number;
	max: number;
	take_data(): Float32Array;
	free(): void;
}

export interface BandWindow {
	/** Shared only by windows that can seek after proving the unsigned range. */
	range?: { min: number; max: number };
	start: number;
	end: number;
	data: Float32Array<ArrayBuffer> | Uint16Array<ArrayBuffer> | Uint8Array<ArrayBuffer>;
}

export function previewRows(width: number) {
	return Math.max(1, Math.floor(1_048_576 / width));
}

type BandDecoder = (offset: number, length: number, counts: Uint32Array, first: number, rows: number) => Promise<PreviewPart>;

/** One sampler for desktop file reads and in-memory webview streams. Rust
 * computes the finite range over every source sample, including those off
 * the preview grid. A callback may reuse its storage after each band. */
async function sampleBands(width: number, height: number, step: number, bits: number, decode: BandDecoder,
	compressed?: NonNullable<ReturnType<typeof compressedPreviewLayout>>, access?: BandWindow | 'seekable', channels = 1) {
	const window = access === 'seekable' ? undefined : access;
	// Interleaved colour keeps whole pixels: `channels` samples per grid point.
	const stride = Math.ceil(width / step) * channels;
	const Carrier = previewCarrier(bits);
	const data = window?.data ?? new Carrier(stride * Math.ceil(height / step));
	const rowBytes = width * channels * Carrier.BYTES_PER_ELEMENT;
	const rows = compressed?.strips.rows ?? previewRows(width * channels);
	const units = window?.end ?? Math.ceil(height / rows);
	const range = window?.range ?? { min: Infinity, max: -Infinity };
	function store(part: PreviewPart, y: number) {
		try {
			const samples = part.take_data();
			data.set(samples, Math.ceil(y / step) * stride);
			releaseBuffer(samples);
			if (part.min < range.min) { range.min = part.min; }
			if (part.max > range.max) { range.max = part.max; }
		} finally { part.free(); }
	}
	for (let i = window?.start ?? 0; i < units;) {
		let last = i + 1;
		let offset: number, length: number, counts: Uint32Array;
		if (compressed) {
			const { starts, across } = compressed.strips;
			while (last < units && starts[last + 1] - starts[i] <= 4 * 1024 * 1024) { last++; }
			offset = starts[i] - compressed.first;
			length = starts[last] - starts[i];
			counts = Uint32Array.from(compressed.counts.subarray(i * across, last * across));
		} else {
			offset = i * rows * rowBytes;
			length = Math.min(rows, height - i * rows) * rowBytes;
			counts = Uint32Array.of(length);
		}
		store(await decode(offset, length, counts, i, rows), i * rows);
		i = last;
		// Once both unsigned limits have been seen, no remaining sample
		// can change Auto. Seek to each remaining preview row directly.
		// A one-row band keeps the grid anchored to the original image.
		if ((access === 'seekable' || window?.range) && !compressed && step >= 4
			&& (bits === 8 || bits === 16) && range.min === 0 && range.max === 2 ** bits - 1) {
			const count = Uint32Array.of(rowBytes);
			for (let y = Math.ceil(i * rows / step) * step; y < Math.min(units * rows, height); y += step) {
				store(await decode(y * rowBytes, rowBytes, count, y, 1), y);
			}
			break;
		}
	}
	return { data, min: range.min, max: range.max };
}

/** Sample a contiguous little-endian raster: one sample per pixel, or
 * `channels` interleaved 8- or 16-bit samples. */
export function sampleRawPreview(wasm: any, width: number, height: number, step: number,
	read: (offset: number, length: number) => Uint8Array | Promise<Uint8Array>, bits = 32, channels = 1) {
	return sampleBands(width, height, step, bits, async (offset, length, counts, i, rows) => {
		const band = await read(offset, length);
		if (band.length !== length) { throw new Error('Short raw TIFF band'); }
		return wasm.decode_tiff_preview_range(band, counts, i, width, height, channels, bits, 1, rows,
			1, bits === 32 ? 3 : 1, true, 1, 1, 0, 0, 1, 0, channels > 1 ? 2 : 1, step);
	}, undefined, undefined, channels);
}

/** Barely compressed strips and uncompressed tiles can be sampled while
 * reading sequentially. Each band is one strip or one complete tile row.
 * More expensive compressed rasters still use the parallel webview pool. */
function compressedPreviewLayout(plan: any, start: number, end: number) {
	const tiled = !!plan?.tile_width;
	if (!plan || !(tiled ? plan.compression === 1 && plan.little_endian : [8, 32946, 32773, 50000].includes(plan.compression))
		|| plan.predictor !== 1 || plan.channels !== 1 || plan.orientation !== 1
		|| plan.planar_configuration !== 1 || plan.photometric_interpretation > 1) { return null; }
	const { width, height, rows_per_strip: strip, bits_per_sample: bits, offsets, counts } = plan;
	const tileWidth = tiled ? plan.tile_width : 0;
	const rows = tiled ? plan.tile_length : strip;
	const across = tiled ? Math.ceil(width / tileWidth) : 1;
	const Carrier = previewCarrier(bits);
	// Stored tiles include their padding. Sparse or short tiles keep the pool.
	const tileBytes = tileWidth * rows * Carrier.BYTES_PER_ELEMENT;
	if (!((plan.sample_format === 3 && bits === 32) || (plan.sample_format === 1 && (bits === 8 || bits === 16)))
		|| !width || !height || !rows || rows * (tiled ? across * tileWidth : width) > 8_000_000
		|| offsets.length !== across * Math.ceil(height / rows)
		|| offsets.length !== counts.length || offsets[0] < start) { return null; }
	const first = offsets[0];
	let cursor = first;
	for (let i = 0; i < counts.length; i++) {
		if (!Number.isSafeInteger(cursor) || offsets[i] !== cursor || !Number.isSafeInteger(counts[i]) || counts[i] <= 0
			|| counts[i] > 32 * 1024 * 1024 || (tiled && counts[i] !== tileBytes)) { return null; }
		cursor += counts[i];
		if (!Number.isSafeInteger(cursor) || cursor > end) { return null; }
	}
	if (cursor - first < width * height * Carrier.BYTES_PER_ELEMENT * 0.98) { return null; }
	const units = offsets.length / across;
	const starts = new Float64Array(units + 1);
	for (let i = 0; i < units; i++) { starts[i] = offsets[i * across]; }
	starts[units] = cursor;
	return { width, height, first, bits, byteLength: cursor - first, compression: plan.compression,
		sampleFormat: plan.sample_format, littleEndian: plan.little_endian, counts,
		strips: { starts, rows, across, tileWidth } };
}

/** One eligibility check for the desktop worker and both browser hosts.
 * Only accept a single contiguous raster disjoint from the metadata.
 * `color` also accepts interleaved RGB(A) strips, for hosts whose detail reads
 * handle more than one sample per pixel. */
export function scalarPreviewLayout(plan: any, size: number, prefix: {
	tailOffset: number; headerBytes: number; needed: number;
}, color = false) {
	const start = prefix.tailOffset ? prefix.headerBytes : prefix.needed;
	const end = prefix.tailOffset || size;
	const raw = nativeTiffLayout(plan, size);
	if (!raw) { return compressedPreviewLayout(plan, start, end); }
	if ((raw.channels !== 1 && !color) || raw.first < start || raw.first + raw.byteLength > end) { return null; }
	const { first, width, height, bits, byteLength, channels } = raw;
	return { first, width, height, bits, byteLength, channels };
}

interface FilePreviewInput {
	readonly memory: WebAssembly.Memory;
	input_ptr(length: number): number;
	sample(counts: Uint32Array, first: number, rows: number, step: number): PreviewPart;
	free(): void;
}

/** Takes ownership of the decoder input. Recreate the view after each
 * await since unrelated WASM allocations can replace the memory buffer. */
export async function sampleFilePreview(input: FilePreviewInput, layout: NonNullable<ReturnType<typeof scalarPreviewLayout>>, step: number,
	fill: (offset: number, length: number, view: () => Uint8Array) => void | Promise<void>, access: BandWindow | 'seekable') {
	try {
		const memory = input.memory;
		return await sampleBands(layout.width, layout.height, step, layout.bits, async (offset, length, counts, i, rows) => {
			const address = input.input_ptr(length);
			await fill(offset, length, () => new Uint8Array(memory.buffer, address, length));
			return input.sample(counts, i, rows, step);
		}, 'strips' in layout ? layout : undefined, access, 'channels' in layout ? layout.channels : 1);
	} finally { input.free(); }
}

/** Match the exact picker carrier both with and without a worker. */
export function cropDetailSamples(samples: Float32Array | Uint8Array | Uint16Array, stride: number,
	crop: { x: number; y: number; width: number; height: number }, channels = 1) {
	const { x, y, width, height } = crop;
	if (x + width > stride || (y + height) * stride * channels > samples.length) {
		throw new Error('TIFF detail crop exceeds decoded block');
	}
	let result = samples;
	if (!(samples instanceof Float32Array) || width !== stride || width * height * channels !== samples.length) {
		// Interleaved pixels are cropped whole: `channels` samples each.
		const rowSamples = width * channels;
		result = new Float32Array(rowSamples * height);
		for (let row = 0; row < height; row++) {
			const start = ((y + row) * stride + x) * channels;
			result.set(samples.subarray(start, start + rowSamples), row * rowSamples);
		}
	}
	return result;
}
