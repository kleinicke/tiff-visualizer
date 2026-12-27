import { hdrEncoding, type HdrEncoding } from './light-view.js';
import { getWasmModule } from './tiff-wasm-wrapper.js';

/** CICP numbers of the matrices WebCodecs names. */
const MATRICES: Readonly<Record<string, number>> = { rgb: 0, bt709: 1, unspecified: 2, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };
/** CICP transfers the page draws as sRGB; samples in others need converting to look right. */
const SRGB_LIKE = new Set([1, 2, 6, 13]);
const MAX_PIXELS = 64_000_000;
const ROWS_PER_CALL = 256;

/**
 * The samples of an opaque 10 or 12-bit AVIF still at their stored depth,
 * which `<img>` and canvas reduce to 8: the browser's own decoder hands out
 * its Y'CbCr planes, and Rust converts them. Null leaves the file to the
 * canvas: transparency, animations, turned pictures, and colours that are not
 * sRGB (a wide gamut, PQ or HLG), which the browser converts for display.
 * With `hdr`, only PQ and HLG pictures are read, with what their samples mean.
 */
export async function decodeDeepAvif(bytes: ArrayBuffer, hdr = false): Promise<{ data: Uint16Array; width: number; height: number; bits: number; hdr?: HdrEncoding } | null> {
	if (typeof ImageDecoder !== 'function') { return null; }
	const wasm = await getWasmModule();
	if (typeof wasm?.yuv_rows_to_rgb16 !== 'function') { return null; }
	// WebCodecs names no transfer for PQ, HLG and others, so the file's own code decides.
	const { rows, icc, cicp: [primaries, transfer] = [2, 2] }: { rows: [string, string][]; icc?: unknown; cicp?: [number, number] } = JSON.parse(wasm.image_details(new Uint8Array(bytes), 'avif'));
	if (icc || rows.some(([name]) => name === 'Rotation' || name === 'Mirrored' || name === 'Animation')) { return null; }

	const decoder = new ImageDecoder({ data: bytes, type: 'image/avif', colorSpaceConversion: 'none' });
	let frame: VideoFrame | null = null;
	try {
		frame = (await decoder.decode()).image;
		const [, subsampling, depth] = /^I4(20|22|44)P(10|12)$/.exec(String(frame.format)) ?? [];
		const rect = frame.visibleRect;
		const { matrix, fullRange } = frame.colorSpace;
		const coefficients = MATRICES[matrix ?? 'unspecified'];
		if (!depth || !rect || coefficients === undefined || rect.width * rect.height > MAX_PIXELS) { return null; }
		// The planes become RGB of the full range below.
		const encoding = hdr ? hdrEncoding(primaries, transfer, true) : undefined;
		if (hdr ? !encoding : (primaries !== 1 && primaries !== 2) || !SRGB_LIKE.has(transfer)) { return null; }
		const { width, height } = rect;
		const planes = new ArrayBuffer(frame.allocationSize());
		const layout = await frame.copyTo(planes);
		const bits = Number(depth);
		const halvedColumns = subsampling !== '44', halvedRows = subsampling === '20';
		const chromaHeight = halvedRows ? Math.ceil(height / 2) : height;
		const planeRows = (plane: number, first: number, end: number) =>
			new Uint16Array(planes, layout[plane].offset + first * layout[plane].stride, (end - first) * layout[plane].stride / 2);
		const strides = Uint32Array.from(layout, plane => plane.stride / 2);
		const data = new Uint16Array(width * height * 3);
		for (let first = 0; first < height; first += ROWS_PER_CALL) {
			const end = Math.min(height, first + ROWS_PER_CALL);
			// Interpolating halved rows reaches one past either end.
			const chromaFirst = halvedRows ? Math.max(0, (first >> 1) - 1) : first;
			const chromaEnd = halvedRows ? Math.min(chromaHeight, (end >> 1) + 1) : end;
			data.set(wasm.yuv_rows_to_rgb16(
				planeRows(0, first, end), planeRows(1, chromaFirst, chromaEnd), planeRows(2, chromaFirst, chromaEnd),
				strides, first, end, chromaFirst, width, height, halvedColumns, halvedRows, bits, coefficients, fullRange === true,
			), first * width * 3);
		}
		return { data, width, height, bits, ...(encoding ? { hdr: encoding } : {}) };
	} finally {
		frame?.close();
		decoder.close();
	}
}
