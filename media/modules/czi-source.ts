/**
 * Ranged access to a Zeiss CZI file. Opening reads the 512-byte file header,
 * the subblock directory and the metadata segment (a few hundred KB even for
 * a 1.4 GB mosaic); each view then reads only the subblocks it needs, at the
 * stored pyramid level it asks for. The VS Code webview and the standalone
 * viewer's blob: URLs both answer HTTP Range requests with 206; a source that
 * does not is reported as unavailable and the caller reads the file whole.
 *
 * Parsing, planning and decoding are Rust (`formats/czi.rs`) in the decode
 * worker; this module only moves bytes. JPEG XR subblocks need the
 * heavy-codec module, which the worker client hands over on demand.
 */
import type { DecodeWorkerLike } from './decode-worker-client.js';
import { DecoderVerdict, readRange } from './ranged-source.js';
import { cziTilePool } from './strip-parallel-decode.js';
import { cziTileRect, CziTileCache, drawCziTile, rectsMeet, type CziDamage, type CziTile } from './czi-tiles.js';

const HEAD_BYTES = 512;
/** First read of a segment whose size is not known yet. */
const SEGMENT_PROBE_BYTES = 256 * 1024;
/** A planned subblock range runs to the next known segment, which can be far. */
const SUBBLOCK_PROBE_BYTES = 4 * 1024 * 1024;
const PARALLEL_READS = 6;

/** An attachment directory: its header and 100 entries, far more than ZEN writes. */
const ATTACHMENT_DIRECTORY_BYTES = 32 + 256 + 100 * 128;
/** Before an attachment's data: the segment header, its size and a copy of its directory entry. */
const ATTACHMENT_HEAD_BYTES = 32 + 256;
/** Every CZI has a `Thumbnail` of the picture itself, which shows nothing new. */
const SLIDE_PHOTO = /^(?:Label|SlidePreview|Prescan)$/i;

export interface CziAttachment { name: string; type: string; position: number }

export interface DecodedPhoto {
	width: number; height: number; channels: number;
	data: ArrayLike<number>;
	numericDomain: { typeMax: number };
	stats?: { min: number, max: number };
}

export interface CziLayout {
	width: number;
	height: number;
	channels: number;
	bitsPerSample: number;
	sampleFormat: 1 | 2 | 3;
	typeMin: number;
	typeMax: number;
	sourceNumericType: string;
	/** Stored pyramid reduction factors of this plane, 1 first. */
	factors: number[];
	needsJpegXr: boolean;
	metadataJson: string;
}

export interface CziRegionRequest {
	indices: Record<string, number>;
	/** Output pixel spacing in full-resolution pixels (a stored factor reads that level). */
	factor: number;
	/** Full-resolution rectangle from the plane's top-left; the whole plane when absent. */
	rect?: { x: number, y: number, width: number, height: number };
}

/** The subblocks of one plane at one reduction (Rust `czi_region_plan`). */
interface CziPlan {
	width: number;
	height: number;
	/** Reduction of the stored level the subblocks belong to. */
	sourceFactor: number;
	/** Position and length of each subblock's bytes, in drawing order. */
	ranges: [number, number][];
	/** Its full-resolution rectangle [x, y, width, height]. */
	rects: [number, number, number, number][];
	/** What Rust `decode_czi_tile` needs to know of the plane and the subblock. */
	plane: unknown;
	entries: unknown[];
}

interface CziLevel extends CziPlan { key: string; factor: number; tiles: ReturnType<typeof cziTileRect>[] }

/** A decoder of single subblocks, and how many of its jobs run at once. */
interface TileDecoder { lanes: number; decode: (optionsJson: string, bytes: Uint8Array) => Promise<CziTile> }

export interface CziOverview {
	width: number; height: number; channels: number; data: Float32Array;
	stats: { min: number, max: number };
	notice?: string;
}

const isDamage = (tile: CziTile | CziDamage): tile is CziDamage => 'damaged' in tile;

const superseded = () => new DOMException('Load superseded', 'AbortError');

/** Bytes 24..32 of a segment header: the size of its data after the 32-byte header. */
function segmentLength(bytes: Uint8Array): number {
	if (bytes.length < 32) { return bytes.length; }
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	// Some writers leave the used size at 0, which means all that is allocated.
	const used = Number(view.getBigInt64(24, true)) || Number(view.getBigInt64(16, true));
	return 32 + Math.max(0, used);
}

export class CziSource {
	readonly src: string;
	readonly size: number;
	readonly directory: ArrayBuffer;
	readonly metadata: ArrayBuffer;
	readonly boundaries: number[];
	private readonly _layouts = new Map<string, CziLayout>();
	private readonly _worker: DecodeWorkerLike;
	/** The plans of recent levels, whole: a slide's directory takes a while to search. */
	private readonly _levels = new Map<string, Promise<CziLevel>>();
	private readonly _tiles = new CziTileCache();
	/** Ranges read by this source, for the load's `[Perf]` line. */
	bytesRead = 0;

	private _attachments: Promise<CziAttachment[]> | null = null;

	private constructor(src: string, size: number, directory: ArrayBuffer, metadata: ArrayBuffer, boundaries: number[], worker: DecodeWorkerLike, private readonly _attachmentsPosition: number) {
		this.src = src;
		this.size = size;
		this.directory = directory;
		this.metadata = metadata;
		this.boundaries = boundaries;
		this._worker = worker;
	}

	/**
	 * Open `src` for ranged reads, or null when its host answers no ranges, it
	 * is not a CZI with a subblock directory, or there is no decode worker.
	 */
	static async open(src: string, worker: DecodeWorkerLike | null | undefined, signal?: AbortSignal): Promise<CziSource | null> {
		try {
			const booting = worker?.whenBooting?.();
			if (booting) { await booting; }
			if (!worker?.canDecode('czi-layout')) { return null; }
			const { bytes: head, total } = await readRange(src, 0, HEAD_BYTES, signal);
			if (!(total > 0) || head.length < 32 + 0x50) { return null; }
			const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
			if (new TextDecoder().decode(head.subarray(0, 10)) !== 'ZISRAWFILE') { return null; }
			// ZISRAWFILE data: FilePart at 0x30, DirectoryPosition 0x34, MetadataPosition 0x3c,
			// UpdatePending 0x44, AttachmentDirectoryPosition 0x48.
			if (view.getInt32(32 + 0x30, true) !== 0) { return null; }
			const directoryPosition = Number(view.getBigInt64(32 + 0x34, true));
			const metadataPosition = Number(view.getBigInt64(32 + 0x3c, true));
			const attachmentsPosition = Number(view.getBigInt64(32 + 0x48, true));
			if (!(directoryPosition > 0 && directoryPosition < total)) { return null; }
			let bytesRead = head.length;
			const readSegment = async (position: number): Promise<Uint8Array> => {
				const probe = (await readRange(src, position, Math.min(SEGMENT_PROBE_BYTES, total - position), signal)).bytes;
				bytesRead += probe.length;
				const length = Math.min(segmentLength(probe), total - position);
				if (length <= probe.length) { return probe.subarray(0, length); }
				const rest = (await readRange(src, position + probe.length, length - probe.length, signal)).bytes;
				bytesRead += rest.length;
				const whole = new Uint8Array(length);
				whole.set(probe);
				whole.set(rest, probe.length);
				return whole;
			};
			const [directory, metadata] = await Promise.all([
				readSegment(directoryPosition),
				metadataPosition > 0 && metadataPosition < total ? readSegment(metadataPosition) : Promise.resolve(new Uint8Array(0)),
			]);
			const copy = (bytes: Uint8Array) => bytes.slice().buffer as ArrayBuffer;
			const source = new CziSource(src, total, copy(directory), copy(metadata),
				[directoryPosition, metadataPosition, attachmentsPosition].filter(position => position > 0), worker, attachmentsPosition);
			source.bytesRead = bytesRead;
			return source;
		} catch (error) {
			if (signal?.aborted) { throw error; }
			return null;
		}
	}

	private async _request(format: string, buffer: ArrayBuffer, options: Record<string, any>): Promise<any> {
		const response = await this._worker.decode(format, buffer, {
			...options,
			key: this.src,
			// Sent every time: a worker restarted by navigation keeps nothing.
			directory: this.directory,
			metadata: this.metadata,
		});
		if (!response?.ok) { throw new DecoderVerdict(String(response?.error || `CZI ${format} failed`)); }
		return response.result;
	}

	/** The photos of the slide's label and of the whole slide; none in most files. Read once. */
	slidePhotos(): Promise<CziAttachment[]> {
		return this._attachments ??= (async () => {
			const position = this._attachmentsPosition;
			if (!(position > 0 && position < this.size)) { return []; }
			const { bytes } = await readRange(this.src, position, Math.min(ATTACHMENT_DIRECTORY_BYTES, this.size - position));
			const response = await this._worker.decode('czi-attachments', bytes.slice().buffer as ArrayBuffer, {});
			const attachments: CziAttachment[] = response?.ok ? response.result.attachments : [];
			return attachments.filter(({ name, type }) => SLIDE_PHOTO.test(name) && /^(?:CZI|JPE?G)$/i.test(type));
		})();
	}

	/** The picture in an attachment: a JPEG, or a small CZI of its own. */
	async readPhoto(attachment: CziAttachment): Promise<Blob | DecodedPhoto> {
		const { bytes: head } = await readRange(this.src, attachment.position, ATTACHMENT_HEAD_BYTES);
		if (head.length < ATTACHMENT_HEAD_BYTES || new TextDecoder().decode(head.subarray(0, 12)) !== 'ZISRAWATTACH') { throw new Error('the attachment is damaged'); }
		const length = new DataView(head.buffer, head.byteOffset).getInt32(32, true);
		const start = attachment.position + ATTACHMENT_HEAD_BYTES;
		if (!(length > 0 && start + length <= this.size)) { throw new Error('the file ends inside it'); }
		const { bytes } = await readRange(this.src, start, length);
		if (!/^CZI$/i.test(attachment.type)) { return new Blob([bytes.slice()], { type: 'image/jpeg' }); }
		const response = await this._worker.decode('czi', bytes.slice().buffer as ArrayBuffer, {});
		if (!response?.ok) { throw new Error(String(response?.error || 'decode worker unavailable')); }
		return response.result;
	}

	async layout(indices: Record<string, number>): Promise<CziLayout> {
		const key = JSON.stringify(indices || {});
		const cached = this._layouts.get(key);
		if (cached) { return cached; }
		const layout = await this._request('czi-layout', new ArrayBuffer(0), { indices }) as CziLayout;
		this._layouts.set(key, layout);
		return layout;
	}

	/**
	 * Decode one region: plan it in the worker, read the planned subblock
	 * ranges, decode. Resolves to the worker's decoded-array result (Float32
	 * samples, numeric domain, statistics).
	 */
	async region(request: CziRegionRequest, signal?: AbortSignal): Promise<any> {
		const layout = await this.layout(request.indices);
		const options = {
			indices: request.indices,
			factor: Math.max(1, Math.round(request.factor)),
			...(request.rect ? { rect: request.rect } : {}),
			fileSize: this.size,
			boundaries: this.boundaries,
			codec: layout.needsJpegXr,
		};
		const plan = await this._request('czi-plan', new ArrayBuffer(0), options);
		if (signal?.aborted) { throw new DOMException('Load superseded', 'AbortError'); }
		const ranges = plan.ranges as [number, number][];
		const parts: Uint8Array[] = new Array(ranges.length);
		let next = 0;
		const readNext = async (): Promise<void> => {
			while (next < ranges.length) {
				const index = next++;
				parts[index] = await this._readSubblock(ranges[index], signal);
			}
		};
		await Promise.all(Array.from({ length: Math.min(PARALLEL_READS, ranges.length) }, readNext));
		if (signal?.aborted) { throw superseded(); }
		const total = parts.reduce((sum, part) => sum + part.length, 0);
		const blob = new Uint8Array(total);
		const offsets = new Uint32Array(parts.length);
		let at = 0;
		parts.forEach((part, index) => { offsets[index] = at; blob.set(part, at); at += part.length; });
		const result = await this._request('czi-region', blob.buffer, { ...options, offsets: Array.from(offsets) });
		result.sourceFactor = plan.sourceFactor;
		return result;
	}

	private async _readSubblock([position, length]: [number, number], signal?: AbortSignal): Promise<Uint8Array> {
		const probe = (await readRange(this.src, position, Math.min(length, SUBBLOCK_PROBE_BYTES), signal)).bytes;
		const needed = Math.min(segmentLength(probe), length);
		let bytes = probe.subarray(0, Math.min(needed, probe.length));
		if (needed > probe.length) {
			const rest = (await readRange(this.src, position + probe.length, needed - probe.length, signal)).bytes;
			bytes = new Uint8Array(needed);
			bytes.set(probe);
			bytes.set(rest, probe.length);
		}
		this.bytesRead += bytes.length;
		return bytes;
	}

	/** All subblocks of a plane at `factor`. */
	private _level(indices: Record<string, number>, factor: number): Promise<CziLevel> {
		const key = `${factor}:${JSON.stringify(indices || {})}`;
		let level = this._levels.get(key);
		if (!level) {
			level = (async () => {
				const { needsJpegXr } = await this.layout(indices);
				const plan = await this._request('czi-plan', new ArrayBuffer(0), {
					indices, factor, fileSize: this.size, boundaries: this.boundaries, codec: needsJpegXr,
				}) as CziPlan;
				return { ...plan, key, factor, tiles: plan.rects.map(rect => cziTileRect(rect, factor)) };
			})();
			level.catch(() => this._levels.delete(key));
			this._levels.set(key, level);
			if (this._levels.size > 12) { this._levels.delete(this._levels.keys().next().value as string); }
		}
		return level;
	}

	/** The strip pool, or the decode worker where the pool cannot run. */
	private async _tileDecoder(codec: boolean): Promise<TileDecoder> {
		const inWorker = async (tile: string, bytes: Uint8Array): Promise<CziTile> => {
			const response = await this._worker.decode('czi-tile', bytes.slice().buffer, { tile, codec });
			if (!response?.ok) { throw new DecoderVerdict(String(response?.error || 'CZI subblock failed')); }
			return response.result;
		};
		const pool = await cziTilePool(codec);
		if (!pool) { return { lanes: 2, decode: inWorker }; }
		return {
			// Two more read their bytes while every worker decodes.
			lanes: pool.size + 2,
			decode: async (tile, bytes) => {
				// The pool takes the bytes over; a worker that dies takes them along.
				try { return await pool.decode(tile, bytes.slice()); }
				catch { return inWorker(tile, bytes); }
			},
		};
	}

	private async _decodeTile(level: CziLevel, index: number, decoder: TileDecoder): Promise<CziTile | CziDamage> {
		const bytes = await this._readSubblock(level.ranges[index]);
		const options = { plane: level.plane, entry: level.entries[index], factor: level.factor, sourceFactor: level.sourceFactor };
		try {
			return await decoder.decode(JSON.stringify(options), bytes);
		} catch (error) {
			return { damaged: error instanceof Error ? error.message : String(error) };
		}
	}

	/**
	 * A rectangle of a scene level, in that level's pixels, from the subblocks
	 * it touches. Fails when none of them can be read.
	 */
	async sceneRegion(indices: Record<string, number>, factor: number,
		rect: { x: number, y: number, width: number, height: number }, signal?: AbortSignal,
	): Promise<{ width: number, height: number, channels: number, data: Float32Array }> {
		const [level, { channels, needsJpegXr }] = await Promise.all([this._level(indices, factor), this.layout(indices)]);
		const decoder = await this._tileDecoder(needsJpegXr);
		if (signal?.aborted) { throw superseded(); }
		this._tiles.lanes = decoder.lanes;
		const touched = level.tiles.flatMap((tile, index) => rectsMeet(tile, rect) ? [index] : []);
		const tiles = await Promise.all(touched.map(index =>
			this._tiles.get(`${level.key}:${index}`, () => this._decodeTile(level, index, decoder), signal)));
		if (signal?.aborted) { throw superseded(); }
		const damage = tiles.filter(isDamage);
		if (damage.length && damage.length === tiles.length) { throw new DecoderVerdict(damage[0].damaged); }
		const data = new Float32Array(rect.width * rect.height * channels);
		for (const tile of tiles) { if (!isDamage(tile)) { drawCziTile(data, rect, tile); } }
		return { width: rect.width, height: rect.height, channels, data };
	}

	/** The samples of a scene level's pixel if its subblock is at hand. Never reads. */
	async cachedLevel(indices: Record<string, number>, factor: number): Promise<(x: number, y: number) => number[] | null> {
		const [level, { channels }] = await Promise.all([this._level(indices, factor), this.layout(indices)]);
		return (x, y) => {
			for (let index = level.tiles.length - 1; index >= 0; index--) {
				if (!rectsMeet(level.tiles[index], { x, y, width: 1, height: 1 })) { continue; }
				const tile = this._tiles.peek(`${level.key}:${index}`);
				if (!tile) { return null; }
				if (isDamage(tile) || x >= tile.x + tile.width || y >= tile.y + tile.height) { continue; }
				const at = ((y - tile.y) * tile.width + x - tile.x) * channels;
				return Array.from(tile.samples.subarray(at, at + channels));
			}
			return null;
		};
	}

	/**
	 * A whole plane at `factor`, drawn while its subblocks arrive, so that only
	 * a few of them are in memory at once however large the plane is.
	 */
	async overview(indices: Record<string, number>, factor: number, signal?: AbortSignal): Promise<CziOverview> {
		const [level, layout] = await Promise.all([this._level(indices, factor), this.layout(indices)]);
		const decoder = await this._tileDecoder(layout.needsJpegXr);
		if (signal?.aborted) { throw superseded(); }
		const rect = { x: 0, y: 0, width: level.width, height: level.height };
		const data = new Float32Array(rect.width * rect.height * layout.channels);
		const stats = { min: Infinity, max: -Infinity };
		const total = level.tiles.length;
		const damaged: string[] = [];
		let short = 0;
		// Tiles that arrive early wait here for those drawn below them.
		const arrived = new Map<number, CziTile | CziDamage>();
		let drawn = 0;
		let next = 0;
		const lane = async (): Promise<void> => {
			while (next < total && !signal?.aborted) {
				const index = next++;
				arrived.set(index, await this._decodeTile(level, index, decoder));
				for (let tile = arrived.get(drawn); tile; tile = arrived.get(drawn)) {
					arrived.delete(drawn++);
					if (isDamage(tile)) { damaged.push(tile.damaged); continue; }
					drawCziTile(data, rect, tile);
					stats.min = Math.min(stats.min, tile.min);
					stats.max = Math.max(stats.max, tile.max);
					if (!tile.complete) { short++; }
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(decoder.lanes, total) }, lane));
		if (signal?.aborted) { throw superseded(); }
		if (total && damaged.length === total) { throw new DecoderVerdict(damaged[0]); }
		const notice = [
			damaged.length ? `${damaged.length} of ${total} tiles could not be read (${damaged[0]})` : '',
			short ? `${short} of ${total} tiles are incomplete` : '',
		].filter(Boolean).join('. ');
		return {
			width: level.width, height: level.height, channels: layout.channels, data,
			stats: stats.min <= stats.max ? stats : { min: 0, max: 0 },
			...(notice ? { notice } : {}),
		};
	}
}
