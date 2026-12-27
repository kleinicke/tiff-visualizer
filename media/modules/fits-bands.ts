/**
 * A tile-compressed FITS picture (`.fits.fz`) decoded as bands of whole tile
 * rows on the strip worker pool. Every tile is compressed on its own, so the
 * bands put together equal the single decode sample for sample
 * (`bands_make_up_the_whole_picture` in fits.rs).
 *
 * Each worker is handed only the bytes its band needs: it asks for the header,
 * its part of the tile table and its tiles through the ranged-read protocol
 * (ranged-source.ts), answered here from the file in memory.
 */
import type { DecodeWorkerLike } from './decode-worker-client.js';
import { RangedFile } from './ranged-source.js';
import { fitsTileRows } from './ranged-datasets.js';
import { PerfTrace } from './perf-trace.js';
import type { ScientificDecodedImage } from './types.js';

/** Below this one worker is done before a pool has started. */
const MIN_BYTES = 6 * 1024 * 1024;

type Band = ScientificDecodedImage & { nonFiniteCount?: number, validCount?: number };

/** The bands, first rows first, as one picture. Null when a tile was damaged. */
export function joinFitsBands(bands: Band[]): Band | null {
	const [first] = bands;
	const { imageSize, imageRow: _row, ...metadata } = first.metadata;
	const [width, height] = imageSize.map(Number);
	const rowLength = width * first.channels;
	if (bands.some(band => band.metadata.decodeWarning)) { return null; }
	// One band may hold only values its narrower type can carry.
	const Carrier: any = bands.every(band => band.data.constructor === first.data.constructor) ? first.data.constructor : Float32Array;
	const data = new Carrier(rowLength * height);
	const exactData = bands.some(band => band.exactData) ? new Float64Array(rowLength * height) : undefined;
	const stats = { min: Infinity, max: -Infinity };
	let rows = 0;
	for (const band of bands) {
		if (band.metadata.imageRow !== rows || band.width !== width) { return null; }
		data.set(band.data, rows * rowLength);
		exactData?.set(band.exactData ?? band.data, rows * rowLength);
		if (band.stats && band.stats.min <= band.stats.max) {
			stats.min = Math.min(stats.min, band.stats.min);
			stats.max = Math.max(stats.max, band.stats.max);
		}
		rows += band.height;
	}
	if (rows !== height) { return null; }
	const total = (count: 'nonFiniteCount' | 'validCount') => bands.reduce((sum, band) => sum + (band[count] ?? 0), 0);
	return {
		...first, width, height, data, exactData, metadata,
		stats: stats.min <= stats.max ? stats : first.stats,
		nonFiniteCount: total('nonFiniteCount'), validCount: total('validCount'),
	};
}

/** Null when `buffer` is better decoded by one worker, which then also reports any error. */
export async function decodeFitsBands(buffer: ArrayBuffer, options: Record<string, any>, signal?: AbortSignal): Promise<Band | null> {
	// Tests lower the limit to run the committed (small) samples this way.
	const minBytes = (globalThis as any).__tiffVisualizerFitsBandsMinBytes ?? MIN_BYTES;
	if (buffer.byteLength < minBytes) { return null; }
	const tileRows = fitsTileRows(new Uint8Array(buffer));
	if (tileRows < 2) { return null; }
	const { fitsBandPool } = await import('./strip-parallel-decode.js');
	const lanes = await fitsBandPool();
	if (!lanes || signal?.aborted) { return null; }
	const { run, done } = lanes;
	const count = Math.min(lanes.size, tileRows);
	const file = RangedFile.ofBuffer(buffer);
	const started = performance.now();
	try {
		const bands: Band[] = await Promise.all(Array.from({ length: count }, (_, index) => {
			const worker: DecodeWorkerLike = {
				start: () => Promise.resolve(),
				canDecode: () => true,
				decode: async (_format, blob, bandOptions) => {
					try { return { ok: true, result: (await run({ blob, options: bandOptions }, [blob], index)).decoded }; }
					catch (error) { return { ok: false, error: String((error as Error)?.message ?? error) }; }
				},
			};
			// The first band of the file holds the bottom rows.
			return file.decode(worker, 'fits', { indices: options.indices, color: options.color, band: [count - 1 - index, count] }, signal, false);
		}));
		const joined = joinFitsBands(bands);
		if (!joined) { return null; }
		const durationMs = performance.now() - started;
		console.log(`[StripPool] FITS tiles decoded in ${count} bands`);
		PerfTrace.mark('decode-worker(fits)');
		PerfTrace.detail(`decode-fits-bands-${count}-workers`, durationMs);
		return { ...joined, decodeTimings: [{ name: `decode-fits-bands-${count}-workers`, durationMs }] } as Band;
	} catch (error) {
		if (signal?.aborted) { throw error; }
		console.warn('[StripPool] FITS band failed, decoding in one worker:', error);
		return null;
	} finally {
		done(buffer.byteLength);
	}
}
