/**
 * Partial reads of a local file for decoders that need only part of it.
 *
 * The VS Code webview resource server and the standalone viewer's blob: URLs
 * both answer HTTP Range requests with 206. `readRange` reads one range;
 * `RangedFile` drives decoders written against Rust's `SparseFile`
 * (formats/scientific_common.rs): the worker decodes from the pieces read so
 * far, and a decoder that needs more answers `[need-range:OFFSET:LENGTH]`,
 * once or several times, which is read and the decode retried. Small pieces (headers, chunk maps,
 * metadata) stay cached per file, so a plane change usually costs one read.
 */
import { NPY_RANGE_MIN_BYTES, NPZ_END_BYTES, NPZ_RANGE_MIN_BYTES, npzOpensInRanges } from './npy-header.js';
import { DATASET_PROBE_BYTES, DATASET_RANGE_MIN_BYTES, DICOM_PROBE_BYTES, DICOM_RANGE_MIN_BYTES, readsInRanges } from './ranged-datasets.js';
import type { DecodeWorkerLike } from './decode-worker-client.js';
import { selectedFile, selectedSourceReadStarted, type RangeSource } from './selected-file.js';

export class RangeUnavailable extends Error {}

/** The decoder has read what it needed and refuses the file: reading more does not help. */
export class DecoderVerdict extends Error {}

export async function readRange(src: string, position: number, length: number, signal?: AbortSignal): Promise<{ bytes: Uint8Array, total: number }> {
	const response = await fetch(src, { headers: { Range: `bytes=${position}-${position + length - 1}` }, signal });
	if (response.status !== 206) {
		// Never read a whole-file 200 body just to discard it.
		void response.body?.cancel().catch((): void => undefined);
		throw new RangeUnavailable(`Range request answered ${response.status}`);
	}
	const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
	const total = Number(range?.[3]);
	const expected = Math.min(length, total - position);
	if (!Number.isSafeInteger(total) || expected <= 0 || Number(range?.[1]) !== position
		|| Number(range?.[2]) !== position + expected - 1) {
		void response.body?.cancel().catch((): void => undefined);
		throw new RangeUnavailable('Invalid Content-Range');
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.length !== expected) { throw new RangeUnavailable('Incomplete range'); }
	return { bytes, total };
}

/**
 * `length` bytes of `src` from `position`: through the selected file's own
 * source when it has one (a browser File, the JetBrains editor source),
 * otherwise as an HTTP Range read. Rejects when neither can serve it.
 */
export async function readFileRange(src: string, position: number, length: number, signal?: AbortSignal): Promise<{ bytes: Uint8Array, total: number }> {
	const source = selectedFile(src)?.source;
	return source
		? { bytes: await source.read(position, length, signal), total: source.size }
		: readRange(src, position, length, signal);
}

/** The first bytes of `src`, up to `limit` of them. */
export async function readFileStart(src: string, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
	const size = selectedFile(src)?.source?.size;
	return (await readFileRange(src, 0, Math.min(limit, size ?? limit), signal)).bytes;
}

const NEED_RANGE = /\[need-range:(\d+):(\d+)\]/g;
/** Ranges of one request that are read at the same time. */
const PARALLEL_READS = 8;
/** Pieces up to this size are kept for later decodes of the same file. */
const RETAINED_PIECE_BYTES = 4 * 1024 * 1024;
const RETAINED_TOTAL_BYTES = 64 * 1024 * 1024;
/** The same for lists and tables, whose every request sends the kept pieces along. */
const CONTENTS_PIECE_BYTES = 256 * 1024;
const CONTENTS_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_ROUND_TRIPS = 1024;

interface Piece { offset: number, bytes: Uint8Array }

export class RangedFile {
	readonly src: string;
	readonly size: number;
	private _retained: Piece[] = [];
	/**
	 * The last piece too large to retain. It is sent along only when a decode
	 * asks for bytes inside it: channels interleaved in one frame need no
	 * second read, and other planes do not pay for the copy.
	 */
	private _lastLarge: Piece | null = null;
	/** Bytes read so far, for the load's `[Perf]` line. */
	bytesRead = 0;
	/** Round trips of the last decode. */
	lastRoundTrips = 0;
	lastWorkerMs = 0;

	private constructor(src: string, size: number, private readonly source?: RangeSource,
		private readonly retainedPieceBytes = RETAINED_PIECE_BYTES, private readonly retainedTotalBytes = RETAINED_TOTAL_BYTES,
		/** Whether a decoder may ask for the whole of a large file. */
		private readonly readsWhole = false) {
		this.src = src;
		this.size = size;
	}

	/** A file already in memory, for handing workers only the parts they ask for; `contents` as `openContents`. */
	static ofBuffer(buffer: ArrayBuffer, contents = false): RangedFile {
		const source = {
			size: buffer.byteLength,
			read: async (start: number, length: number) => new Uint8Array(buffer, start, length),
		};
		const range = source as unknown as RangeSource;
		return contents ? new RangedFile('', buffer.byteLength, range, CONTENTS_PIECE_BYTES, CONTENTS_TOTAL_BYTES, true)
			: new RangedFile('', buffer.byteLength, range);
	}

	/** Bytes put together from several files (las-x-project.ts). */
	static ofSource(src: string, source: RangeSource): RangedFile {
		return new RangedFile(src, source.size, source);
	}

	/** The first byte, where `open` has read it. */
	firstByte?: number;

	/** Open `src` for ranged reads, or null when its host answers none. */
	static async open(src: string, signal?: AbortSignal): Promise<RangedFile | null> {
		try {
			const { bytes, total } = await readRange(src, 0, 1, signal);
			if (!(total > 0) || bytes.length !== 1) { return null; }
			const file = new RangedFile(src, total);
			file.firstByte = bytes[0];
			return file;
		} catch (error) {
			if (signal?.aborted) { throw error; }
			return null;
		}
	}

	/** Seed the header only. Rust computes and checks the selected plane offset. */
	static async openArray(src: string, format: 'npy' | 'volume', signal?: AbortSignal): Promise<RangedFile | null> {
		const { source, header } = selectedFile(src) || {};
		const minimum = format === 'npy' ? NPY_RANGE_MIN_BYTES : 8 * 1024 * 1024;
		// 544 covers a NIfTI-2 header (540 bytes plus the extension flag), so
		// neither version needs a second read for its header.
		const length = format === 'npy' ? 4096 : 544;
		if (source && source.size < minimum) { return null; }
		const { bytes, total } = source
			? { bytes: header && header.length >= length ? header.subarray(0, length) : await source.read(0, length, signal), total: source.size }
			: await readRange(src, 0, length, signal);
		if (total < minimum || (bytes[0] === 0x1f && bytes[1] === 0x8b)) { return null; }
		const file = new RangedFile(src, total, source);
		file._retain({ offset: 0, bytes });
		file.bytesRead = bytes.length;
		return file;
	}

	/** Open the NPZ archive `src` when `npzOpensInRanges` says so, or null to read it whole. */
	static async openArchive(src: string, signal?: AbortSignal): Promise<RangedFile | null> {
		const source = selectedFile(src)?.source;
		if ((source && source.size < NPZ_RANGE_MIN_BYTES) || selectedSourceReadStarted(src)) { return null; }
		try {
			const { bytes: start, total } = await readFileRange(src, 0, 4096, signal);
			if (total < NPZ_RANGE_MIN_BYTES) { return null; }
			// The directory of nearly every archive lies in its last 64 KB,
			// which is what Rust searches for it.
			const length = 65557;
			const { bytes: end } = await readFileRange(src, total - length, length, signal);
			if (!npzOpensInRanges(start, end.subarray(length - NPZ_END_BYTES), total)) { return null; }
			const file = new RangedFile(src, total, source);
			file._retain({ offset: 0, bytes: start });
			file._retain({ offset: total - length, bytes: end });
			file.bytesRead = start.length + end.length;
			return file;
		} catch (error) {
			if (signal?.aborted) { throw error; }
			return null;
		}
	}

	/**
	 * Open `src` when `readsInRanges` says so, or null to read it whole. Its
	 * planes are read again when they are shown again; only headers and small
	 * tables are kept.
	 */
	static async openDataset(src: string, signal?: AbortSignal, minimum = DATASET_RANGE_MIN_BYTES,
		probeBytes = DATASET_PROBE_BYTES, retainedPieceBytes = 1024 * 1024): Promise<RangedFile | null> {
		const source = selectedFile(src)?.source;
		if (source && source.size < minimum) { return null; }
		try {
			const { bytes, total } = source
				? { bytes: await source.read(0, probeBytes, signal), total: source.size }
				: await readRange(src, 0, probeBytes, signal);
			if (!readsInRanges(bytes, total)) { return null; }
			const file = new RangedFile(src, total, source, retainedPieceBytes);
			file._retain({ offset: 0, bytes });
			file.bytesRead = bytes.length;
			return file;
		} catch (error) {
			if (signal?.aborted) { throw error; }
			return null;
		}
	}

	/** Open a file of any size to list its contents (contents/contents-reader.ts), or null when its host answers no ranges. */
	static async openContents(src: string, signal?: AbortSignal): Promise<RangedFile | null> {
		const source = selectedFile(src)?.source;
		try {
			const { bytes, total } = await readFileRange(src, 0, Math.min(DATASET_PROBE_BYTES, source?.size ?? DATASET_PROBE_BYTES), signal);
			const file = new RangedFile(src, total, source, CONTENTS_PIECE_BYTES, CONTENTS_TOTAL_BYTES, true);
			file._retain({ offset: 0, bytes });
			return file;
		} catch (error) {
			if (signal?.aborted) { throw error; }
			return null;
		}
	}

	/** Whether the start that was read is that of a gzip file, which has to be unpacked whole. */
	get isGzip(): boolean {
		const start = this._retained.find(piece => piece.offset === 0)?.bytes;
		return start?.[0] === 0x1f && start[1] === 0x8b;
	}

	/** As `openDataset`; the header of a file with thousands of frames is long and needed for each. */
	static openDicom(src: string, signal?: AbortSignal): Promise<RangedFile | null> {
		return this.openDataset(src, signal, DICOM_RANGE_MIN_BYTES, DICOM_PROBE_BYTES, RETAINED_TOTAL_BYTES);
	}

	private async _read(offset: number, length: number, signal?: AbortSignal): Promise<Piece> {
		const { bytes, total } = this.source
			? { bytes: await this.source.read(offset, length, signal), total: this.source.size }
			: await readRange(this.src, offset, length, signal);
		if (total !== this.size || bytes.length !== length) { throw new RangeUnavailable('File size changed'); }
		this.bytesRead += bytes.length;
		return { offset, bytes };
	}

	private _retain(piece: Piece): void {
		if (piece.bytes.length > this.retainedPieceBytes) { return; }
		// A longer start of the file replaces the ones read before it.
		this._retained = this._retained.filter(kept => kept.offset !== piece.offset || kept.bytes.length > piece.bytes.length);
		this._retained.push(piece);
		let total = this._retained.reduce((sum, p) => sum + p.bytes.length, 0);
		while (total > this.retainedTotalBytes && this._retained.length > 1) {
			total -= this._retained.shift()!.bytes.length;
		}
	}

	/**
	 * Decode with `format` in the worker (`<format>-ranged`), reading what the
	 * decoder asks for and keeping small pieces for later decodes unless `keep`
	 * is false. Resolves to the worker's result. Rejects with a
	 * `DecoderVerdict` when the decoder refuses the file, and with
	 * `RangeUnavailable` when the file should be read whole instead.
	 */
	async decode(worker: DecodeWorkerLike, format: string, options: Record<string, any>, signal?: AbortSignal, keep = true): Promise<any> {
		const fresh: Piece[] = [];
		let beforeLastTrip = 0;
		let workerMs = 0;
		for (let trip = 0; trip <= MAX_ROUND_TRIPS; trip++) {
			const pieces = [...this._retained, ...fresh];
			const total = pieces.reduce((sum, piece) => sum + piece.bytes.length, 0);
			const blob = new Uint8Array(total);
			const offsets: number[] = [];
			const lengths: number[] = [];
			let at = 0;
			for (const piece of pieces) {
				blob.set(piece.bytes, at);
				offsets.push(piece.offset);
				lengths.push(piece.bytes.length);
				at += piece.bytes.length;
			}
			const started = performance.now();
			const response = await worker.decode(`${format}-ranged`, blob.buffer, {
				...options, rangedOffsets: offsets, rangedLengths: lengths, fileSize: this.size,
			});
			workerMs += performance.now() - started;
			if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
			if (!response) { throw new RangeUnavailable('Decode worker unavailable'); }
			if (response.ok) {
				this.lastRoundTrips = trip;
				this.lastWorkerMs = workerMs;
				// Keep only the headers for arrays. Repacking earlier planes
				// on every slider change would copy the entire volume. The
				// last trip reads the samples, those before it an archive's
				// directory and headers, or a DICOM file's offset table.
				if (keep && (format === 'npy' || format === 'volume' || format === 'dicom')) {
					for (const piece of fresh.slice(0, beforeLastTrip)) { this._retain(piece); }
				} else if (keep) {
					for (const piece of fresh) { this._retain(piece); }
					const large = fresh.filter(piece => piece.bytes.length > RETAINED_PIECE_BYTES);
					if (large.length) { this._lastLarge = large.length === 1 ? large[0] : null; }
				}
				return response.result;
			}
			const needed = [...String(response.error || '').matchAll(NEED_RANGE)].map(need => ({ offset: Number(need[1]), length: Number(need[2]) }));
			if (!needed.length) { throw new DecoderVerdict(String(response.error || `${format} decode failed`)); }
			const large = this._lastLarge;
			const inLarge = ({ offset, length }: { offset: number, length: number }): boolean =>
				!!large && !fresh.includes(large) && offset >= large.offset && offset + length <= large.offset + large.bytes.length;
			const missing = needed.filter(need => !inLarge(need));
			if (missing.length < needed.length) { fresh.push(large!); }
			// A decoder that searches the whole file would search it again for
			// every plane; the whole-file path keeps it in the worker.
			if (!this.readsWhole && missing.some(({ length }) => length === this.size && length > RETAINED_PIECE_BYTES)) {
				throw new RangeUnavailable(`${format} needs the whole file`);
			}
			beforeLastTrip = fresh.length;
			for (let first = 0; first < missing.length; first += PARALLEL_READS) {
				fresh.push(...await Promise.all(missing.slice(first, first + PARALLEL_READS)
					.map(({ offset, length }) => this._read(offset, length, signal))));
			}
		}
		throw new RangeUnavailable(`${format} needed more than ${MAX_ROUND_TRIPS} reads`);
	}
}
