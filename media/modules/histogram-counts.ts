/**
 * Exact per-value counts for 8/16-bit integer samples.
 *
 * For Uint8/Uint16 carriers the histogram is a pure function of "how many
 * samples hold each value": display bins, original min/max/sum and counts all
 * derive from it. Counting once per image/plane lets every later settings
 * change (range, gamma, brightness, normalization) skip the full-sample scan.
 */

export type CountableArray = Uint8Array | Uint8ClampedArray | Uint16Array;

export interface IntegerCounts {
	/** Per source channel, indexed by sample value. */
	counts: Uint32Array[];
	/** Number of samples per channel. */
	samples: number;
}

export function isCountable(data: ArrayLike<number> | null | undefined): data is CountableArray {
	return data instanceof Uint8Array || data instanceof Uint8ClampedArray || data instanceof Uint16Array;
}

interface Entry {
	sources: readonly CountableArray[];
	channels: number;
	interleaved: boolean;
	fingerprint: number;
	value: IntegerCounts;
}

const cache = new WeakMap<object, Entry>();

/**
 * Cheap guard against a buffer being rewritten in place under the same
 * identity: hash a strided sample of every source.
 */
function fingerprint(sources: readonly CountableArray[]): number {
	let h = 2166136261;
	for (const data of sources) {
		const step = Math.max(1, Math.floor(data.length / 2048));
		for (let i = 0; i < data.length; i += step) {
			h = Math.imul(h ^ data[i], 16777619);
		}
		h = Math.imul(h ^ data.length, 16777619);
	}
	return h >>> 0;
}

function sameSources(a: readonly CountableArray[], b: readonly CountableArray[]): boolean {
	return a.length === b.length && a.every((array, i) => array === b[i]);
}

function lookup(
	sources: readonly CountableArray[], channels: number, interleaved: boolean,
): Entry | null {
	const entry = cache.get(sources[0]);
	if (!entry || entry.channels !== channels || entry.interleaved !== interleaved
		|| !sameSources(entry.sources, sources) || entry.fingerprint !== fingerprint(sources)) {
		return null;
	}
	return entry;
}

/** Does a valid count table already exist for this layout? */
export function hasIntegerCounts(
	sources: readonly CountableArray[], channels: number, interleaved: boolean,
): boolean {
	return lookup(sources, channels, interleaved) !== null;
}

/**
 * Counts for `sources`: either planar arrays (one channel each) or a single
 * interleaved array with `channels` samples per pixel (the first
 * min(channels, 3) are counted).
 */
export function getIntegerCounts(
	sources: readonly CountableArray[], channels: number, interleaved: boolean,
): IntegerCounts {
	const hit = lookup(sources, channels, interleaved);
	if (hit) { return hit.value; }

	const size = (data: CountableArray) => (data instanceof Uint16Array ? 65536 : 256);
	let value: IntegerCounts;
	if (interleaved) {
		const data = sources[0];
		const used = Math.min(channels, 3);
		const counts = Array.from({ length: used }, () => new Uint32Array(size(data)));
		const samples = data.length / channels;
		if (used === 1) {
			const c0 = counts[0];
			for (let i = 0; i < data.length; i++) { c0[data[i]]++; }
		} else if (used === 2) {
			const [c0, c1] = counts;
			for (let i = 0; i < data.length; i += channels) { c0[data[i]]++; c1[data[i + 1]]++; }
		} else {
			const [c0, c1, c2] = counts;
			for (let i = 0; i < data.length; i += channels) {
				c0[data[i]]++; c1[data[i + 1]]++; c2[data[i + 2]]++;
			}
		}
		value = { counts, samples };
	} else {
		const counts = sources.slice(0, 3).map(data => {
			const c = new Uint32Array(size(data));
			for (let i = 0; i < data.length; i++) { c[data[i]]++; }
			return c;
		});
		value = { counts, samples: sources[0].length };
	}
	cache.set(sources[0], {
		sources: sources.slice(), channels, interleaved, fingerprint: fingerprint(sources), value,
	});
	return value;
}
