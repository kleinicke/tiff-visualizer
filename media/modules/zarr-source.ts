/**
 * An opened Zarr folder. Rust (`formats/zarr.rs`) in the decode worker keeps
 * the metadata and the chunks decoded last, and names the parts of files a
 * rectangle needs; this module reads them and asks again.
 */
import type { DecodeWorkerLike } from './decode-worker-client.js';
import type { ScientificDecodedImage } from './types.js';
import { NO_ZARR_DOCUMENTS, type ZarrFiles, type ZarrPart } from './zarr-files.js';
import { DecoderVerdict } from './ranged-source.js';

const NEED_CHUNKS = '[need-chunks]';
const PARALLEL_READS = 16;
/** Chunks read and decoded in one go; a larger plane is put together from bands. */
const BAND_CHUNKS = 64;
/** Bands under way at once, so that reading one overlaps with decoding another. */
const PARALLEL_BANDS = 2;
/** The documents, the index of the shards and the chunks, and one to spare. */
const MAX_TRIPS = 5;

export interface ZarrLevel { factor: number, width: number, height: number, chunkWidth: number, chunkHeight: number }
export interface ZarrLayout { metadata: Record<string, any>, channels: number, levels: ZarrLevel[] }
export type ZarrRect = { x: number, y: number, width: number, height: number };
type Indices = Record<string, number>;

const superseded = () => new DOMException('Load superseded', 'AbortError');

/** `bands`, one above the other, as one picture. */
function stack(bands: ScientificDecodedImage[]): ScientificDecodedImage {
	const [first] = bands;
	if (bands.length === 1) { return first; }
	const height = bands.reduce((sum, band) => sum + band.height, 0);
	const samples = first.width * height * first.channels;
	const data = new (first.data.constructor as new (length: number) => Float32Array)(samples);
	// Only bands with samples float32 would round carry the exact ones.
	const exactData = bands.some(band => band.exactData) ? new Float64Array(samples) : undefined;
	let at = 0;
	for (const band of bands) {
		data.set(band.data as Float32Array, at);
		exactData?.set(band.exactData ?? band.data, at);
		at += band.data.length;
	}
	const ranges = bands.flatMap(band => band.stats && band.stats.min <= band.stats.max ? [band.stats] : []);
	const warning = bands.find(band => band.metadata?.decodeWarning)?.metadata?.decodeWarning;
	return {
		...first, height, data: data as ScientificDecodedImage['data'], exactData,
		metadata: { ...first.metadata, ...(warning ? { decodeWarning: warning } : {}) },
		stats: ranges.length ? { min: Math.min(...ranges.map(r => r.min)), max: Math.max(...ranges.map(r => r.max)) } : first.stats,
	};
}

export class ZarrSource {
	private static _count = 0;
	/** Names the folder in the worker; a folder opened again may have changed. */
	private readonly _key = `zarr-${++ZarrSource._count}`;
	private _documents: Promise<string> | null = null;
	private readonly _layouts = new Map<string, Promise<ZarrLayout>>();
	/** For the load's `[Perf]` line. */
	bytesRead = 0;
	filesRead = 0;

	constructor(private readonly files: ZarrFiles, private readonly worker: DecodeWorkerLike) {}

	private async _call(call: 'describe' | 'region', request: Record<string, any>, signal?: AbortSignal): Promise<any> {
		const parts: (ZarrPart & { size?: number })[] = [];
		const pieces: Uint8Array[] = [];
		let documents: string | undefined;
		for (let trip = 0; trip < MAX_TRIPS; trip++) {
			const blob = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
			let at = 0;
			for (const piece of pieces) { blob.set(piece, at); at += piece.length; }
			const booting = this.worker.whenBooting?.();
			if (booting) { await booting; }
			const response = await this.worker.decode('zarr', blob.buffer, { key: this._key, call, request: JSON.stringify(request), parts: JSON.stringify(parts), documents });
			if (signal?.aborted) { throw superseded(); }
			if (!response) { throw new Error('The decoder for Zarr could not start'); }
			if (response.ok) { return response.result; }
			const reason = String(response.error || 'Zarr decode failed');
			if (reason.includes(NO_ZARR_DOCUMENTS)) {
				// Not tied to this request's signal: every later one needs them.
				this._documents ??= this.files.documents().then(JSON.stringify);
				this._documents.catch(() => { this._documents = null; });
				documents = await this._documents;
				if (signal?.aborted) { throw superseded(); }
				continue;
			}
			documents = undefined;
			const list = reason.indexOf(NEED_CHUNKS);
			if (list < 0) { throw new DecoderVerdict(reason); }
			const needed: ZarrPart[] = JSON.parse(reason.slice(list + NEED_CHUNKS.length));
			for (let first = 0; first < needed.length; first += PARALLEL_READS) {
				const batch = needed.slice(first, first + PARALLEL_READS);
				const read = await Promise.all(batch.map(part => this.files.read(part, signal)));
				if (signal?.aborted) { throw superseded(); }
				read.forEach((bytes, i) => {
					parts.push(bytes ? { ...batch[i], size: bytes.length } : batch[i]);
					if (bytes) { pieces.push(bytes); this.bytesRead += bytes.length; this.filesRead++; }
				});
			}
		}
		throw new Error('The Zarr chunks could not be read');
	}

	/** The selected plane without its samples. */
	layout(indices: Indices, signal?: AbortSignal): Promise<ZarrLayout> {
		const key = JSON.stringify(indices);
		let layout = this._layouts.get(key);
		if (!layout) {
			layout = this._call('describe', { indices }, signal);
			this._layouts.set(key, layout);
			layout.catch(() => this._layouts.delete(key));
			if (this._layouts.size > 64) { this._layouts.delete(this._layouts.keys().next().value!); }
		}
		return layout;
	}

	/**
	 * The plane reduced by `factor`, or `rect` of it in its own pixels. It is
	 * read from the coarsest stored level that `factor` is a multiple of.
	 */
	async region(indices: Indices, factor = 1, rect?: ZarrRect, signal?: AbortSignal): Promise<ScientificDecodedImage> {
		const { levels } = await this.layout(indices, signal);
		let at = 0;
		levels.forEach((level, i) => { if (factor % level.factor === 0) { at = i; } });
		const level = levels[at];
		const step = factor / level.factor;
		const { x, y, width, height } = rect ?? { x: 0, y: 0, width: Math.ceil(level.width / step), height: Math.ceil(level.height / step) };
		const columns = Math.ceil((width * step) / level.chunkWidth) + 1;
		// Whole rows of chunks, so that no chunk is needed by two bands.
		const chunkRows = Math.max(1, level.chunkHeight / step);
		const rowsOfChunks = Math.max(1, Math.floor(BAND_CHUNKS / columns));
		const tops = [y];
		for (let row = Math.floor(y / chunkRows) + rowsOfChunks; row * chunkRows < y + height; row += rowsOfChunks) {
			const top = Math.ceil(row * chunkRows);
			if (top > tops[tops.length - 1] && top < y + height) { tops.push(top); }
		}
		const bands: ScientificDecodedImage[] = new Array(tops.length);
		let next = 0;
		await Promise.all(Array.from({ length: Math.min(PARALLEL_BANDS, tops.length) }, async () => {
			while (next < tops.length) {
				const band = next++;
				const top = tops[band];
				const bottom = tops[band + 1] ?? y + height;
				bands[band] = await this._call('region', { indices, level: at, step, x, y: top, width, height: bottom - top }, signal);
			}
		}));
		return stack(bands);
	}
}
