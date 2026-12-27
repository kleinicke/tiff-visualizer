/**
 * The subblocks of a CZI scene, decoded one per job and kept for a while.
 *
 * A subblock decodes only as a whole, while the scene asks for its 512-pixel
 * blocks one by one. Blocks that share a subblock share its job, a small pan
 * finds its subblocks still here, and a block paints as soon as its own ones
 * have arrived. Jobs start in the order they were asked for (the blocks nearest
 * the viewport centre first); one that waits until every view that wanted it is
 * gone never starts.
 *
 * Each subblock lies on the plane's grid of its reduction (formats/czi.rs
 * `decode_czi_tile`). `composeTiles` copies them in drawing order, so where a
 * mosaic overlaps, the same tile lies on top as in the decode of a whole plane.
 */

/** Decoded subblocks kept beyond the views that wait for them. */
const CACHE_MAX_BYTES = 128 * 1024 * 1024;

export type CziSamples = Float32Array | Uint8Array | Uint16Array;

export interface CziTile {
	x: number; y: number; width: number; height: number;
	channels: number;
	/** In the source type for 8 and 16-bit integers, float32 otherwise. */
	samples: CziSamples;
	/** Range of the stored samples. */
	min: number; max: number;
	/** Whether the subblock held all its rows and columns. */
	complete: boolean;
}

/** A subblock that cannot be decoded; reading it again does not help. */
export interface CziDamage { damaged: string }

type Rect = { x: number, y: number, width: number, height: number };

interface Entry {
	result: Promise<CziTile | CziDamage>;
	value?: CziTile | CziDamage;
	bytes: number;
	/** The views waiting for it; an unabortable one is `undefined`. */
	wanted: Set<AbortSignal | undefined>;
}

const aborted = () => new DOMException('Load superseded', 'AbortError');

export class CziTileCache {
	private readonly _entries = new Map<string, Entry>();
	private readonly _waiting: { entry: Entry, start: () => void }[] = [];
	private _running = 0;
	private _bytes = 0;

	/** `lanes`: how many jobs may run at once. */
	constructor(public lanes = 2, private readonly _maxBytes = CACHE_MAX_BYTES) {}

	/** The subblock `key`, decoded by `decode` unless it is here or on its way. */
	get(key: string, decode: () => Promise<CziTile | CziDamage>, signal?: AbortSignal): Promise<CziTile | CziDamage> {
		let entry = this._entries.get(key);
		if (entry) {
			this._entries.delete(key);
			entry.wanted.add(signal);
		} else {
			entry = { result: null!, bytes: 0, wanted: new Set([signal]) };
			entry.result = this._run(key, entry, decode);
			// Every caller awaits it; a rejection after they all left is no news.
			entry.result.catch((): void => undefined);
		}
		this._entries.set(key, entry);
		return entry.result;
	}

	/** The subblock if it has been decoded, without asking for it. */
	peek(key: string): CziTile | CziDamage | undefined { return this._entries.get(key)?.value; }

	clear(): void {
		this._entries.clear();
		this._bytes = 0;
	}

	private async _run(key: string, entry: Entry, decode: () => Promise<CziTile | CziDamage>): Promise<CziTile | CziDamage> {
		const current = () => this._entries.get(key) === entry;
		try {
			if (this._running >= this.lanes) {
				await new Promise<void>(start => this._waiting.push({ entry, start }));
			} else {
				this._running++;
			}
			try {
				if ([...entry.wanted].every(signal => signal?.aborted)) { throw aborted(); }
				const value = await decode();
				if (current()) {
					entry.value = value;
					entry.bytes = 'samples' in value ? value.samples.byteLength : 0;
					this._bytes += entry.bytes;
					this._evict(entry);
				}
				return value;
			} finally {
				const next = this._waiting.shift();
				if (next) { next.start(); } else { this._running--; }
			}
		} catch (error) {
			// The next view may try again.
			if (current()) { this._entries.delete(key); }
			throw error;
		} finally {
			entry.wanted.clear();
		}
	}

	private _evict(keep: Entry): void {
		for (const [key, entry] of this._entries) {
			if (this._bytes <= this._maxBytes) { return; }
			if (!entry.bytes || entry === keep) { continue; }
			this._entries.delete(key);
			this._bytes -= entry.bytes;
		}
	}
}

/** The output pixels of `factor` whose sample points lie in `rect`, a tile's full-resolution rectangle. */
export function cziTileRect([x, y, width, height]: [number, number, number, number], factor: number): Rect {
	const x0 = Math.ceil(Math.max(x, 0) / factor);
	const y0 = Math.ceil(Math.max(y, 0) / factor);
	return { x: x0, y: y0, width: Math.ceil((x + width) / factor) - x0, height: Math.ceil((y + height) / factor) - y0 };
}

export function rectsMeet(a: Rect, b: Rect): boolean {
	return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Copy `tile`'s part of `rect` into `output`, which holds that rectangle. */
export function drawCziTile(output: Float32Array, rect: Rect, tile: CziTile): void {
	const { channels, samples } = tile;
	const x0 = Math.max(rect.x, tile.x), x1 = Math.min(rect.x + rect.width, tile.x + tile.width);
	const y0 = Math.max(rect.y, tile.y), y1 = Math.min(rect.y + rect.height, tile.y + tile.height);
	if (x0 >= x1) { return; }
	for (let y = y0; y < y1; y++) {
		const from = ((y - tile.y) * tile.width + x0 - tile.x) * channels;
		output.set(samples.subarray(from, from + (x1 - x0) * channels), ((y - rect.y) * rect.width + x0 - rect.x) * channels);
	}
}
