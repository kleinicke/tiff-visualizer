/**
 * Files that store each channel as a plane of its own.
 *
 * OME-TIFF and ImageJ stacks keep channels on separate pages, CZI, ND2 and LIF
 * behind a `C` selector. The image on screen is then one channel, and the
 * composite needs its siblings at the same Z, T and position. A `ChannelAxis`
 * says what those siblings are and how to decode one, so that everything above
 * it (Channels panel, composite, solo) is the same for all of them.
 */
import type { ChannelPlane } from './channel-composite.js';
import { fetchSource } from './selected-file.js';
import { levelsForPage, pageOwningIfd, type TiffPageEntry } from './tiff-pages.js';
import { omeCoordinatesToIfd, omeIfdToCoordinates, omeMissingPlaneMessage, type OmeMetadata } from './ome-tiff.js';

export interface DecodedChannel {
	data: ArrayLike<number>;
	width: number;
	height: number;
	/** Interleaved samples per pixel; the first one is taken. */
	channels: number;
	/** What the decoder has to say about this plane, e.g. that it was never stored. */
	notice?: string;
}

export interface ChannelAxis {
	count: number;
	/** The channel on screen. */
	current: number;
	/** What the file calls the channels, by index; may have gaps. */
	names: (string | undefined)[];
	/** The colours the file shows them in, by index; may have gaps. */
	colors: (string | undefined)[];
	/** The position on every axis but this one. The planes of all channels stay valid while it is the same. */
	position: string;
	/** Why the file holds no plane of a channel at this position, or null when it does. */
	missing?(channel: number): string | null;
	decode(channel: number, signal?: AbortSignal): Promise<DecodedChannel | null>;
}

/**
 * The file's colours, unless it gives every channel the same one: grey for all
 * is how a program shows one channel at a time, and would make a composite in
 * which no channel can be told from another.
 */
export function distinctChannelColors(colors: (string | undefined)[]): (string | undefined)[] {
	return colors.length > 1 && new Set(colors.map(color => color?.toLowerCase())).size === 1 ? [] : colors;
}

/** Decode every channel. Null when a newer load made the result useless. */
export async function loadChannelPlanes(axis: ChannelAxis, host: {
	isCurrent(): boolean;
	onStatus(text: string): void;
	signal?: AbortSignal;
}): Promise<{ planes: ChannelPlane[], status: string | null } | null> {
	const planes: ChannelPlane[] = [];
	const notes: string[] = [];
	let failed = 0;
	let missing = 0;
	for (let channel = 0; channel < axis.count; channel++) {
		if (host.signal?.aborted || !host.isCurrent()) { return null; }
		const why = axis.missing?.(channel);
		if (why) { missing++; notes.push(`${why}.`); continue; }
		host.onStatus(`Loading channel ${channel + 1} of ${axis.count}…`);
		let decoded: DecodedChannel | null = null;
		try {
			decoded = await axis.decode(channel, host.signal);
		} catch (error) {
			if (host.signal?.aborted || !host.isCurrent()) { return null; }
			console.warn('[Channels] Could not decode channel', channel, error);
		}
		if (host.signal?.aborted || !host.isCurrent()) { return null; }
		if (!decoded?.data || !decoded.width || !decoded.height) { failed++; continue; }
		const name = axis.names[channel] || `Channel ${channel + 1}`;
		if (decoded.notice) { notes.push(`${name}: ${decoded.notice}.`); }
		const pixels = decoded.width * decoded.height;
		const stride = decoded.channels || 1;
		// These samples are read-only. Keep an existing float plane when
		// it owns the whole buffer, never a small view into a large stack.
		const samples = decoded.data;
		let data: Float32Array;
		if (stride === 1 && samples instanceof Float32Array && samples.length === pixels
			&& samples.buffer.byteLength === samples.byteLength) {
			data = samples;
		} else {
			data = new Float32Array(pixels);
			if (stride === 1) { data.set(samples); } else {
				for (let p = 0; p < pixels; p++) { data[p] = Number(samples[p * stride]); }
			}
		}
		planes.push({ index: channel, name, data, width: decoded.width, height: decoded.height });
	}
	if (host.signal?.aborted || !host.isCurrent()) { return null; }
	const note = missing > 3 ? `${missing} of ${axis.count} channels are not in this file.` : notes.join(' ');
	if (planes.length < 2) {
		return { planes: [], status: failed || !missing
			? `Could not load the channels of this image (${failed} of ${axis.count} channels failed to decode).`
			: note };
	}
	const omitted = failed ? `${failed} of ${axis.count} channels could not be decoded and are omitted.` : '';
	return { planes, status: [omitted, note].filter(Boolean).join(' ') || null };
}

/** What the OME axis needs from the TIFF processor. */
interface OmePages {
	omeMetadata: OmeMetadata | null;
	/** The page on screen, or a level of its pyramid. */
	pageIndex: number;
	pageDirectory: TiffPageEntry[];
	pageCount: number;
	rawTiffData?: { data?: ArrayLike<number>, ifd: { width: number, height: number, t277?: number } } | null;
	projection?: { axis: string, method: string };
	/** Projected as the page on screen is. */
	decodeStoredPage(page: number, signal?: AbortSignal): Promise<DecodedChannel | null>;
}

/** The C axis of an OME-TIFF or ImageJ stack, whose channels are pages. */
export function omeChannelAxis(
	tiff: OmePages,
	src: string,
	worker: { canDecode(format: string): boolean, start(): Promise<unknown>, decode(format: string, buffer: ArrayBuffer, options: Record<string, unknown>): Promise<any> | null },
): ChannelAxis | null {
	const ome = tiff.omeMetadata;
	if (!ome || !(ome.planeSizeC > 1) || !src) { return null; }
	const shownPage = pageOwningIfd(tiff.pageDirectory, tiff.pageIndex);
	const at = omeIfdToCoordinates(ome, shownPage);
	// The other channels are taken at the pyramid level on screen.
	const level = levelsForPage(tiff.pageDirectory, shownPage).findIndex(entry => entry.index === tiff.pageIndex);
	const pageOf = (c: number) => {
		const page = omeCoordinatesToIfd(ome, { ...at, c }, tiff.pageCount);
		return page === null ? null : levelsForPage(tiff.pageDirectory, page)[level]?.index ?? page;
	};
	// One read of the file serves every channel. The worker hands the bytes
	// back untouched (`returnSource`), so a 41-channel stack costs one fetch
	// rather than 41 full downloads of the whole file.
	let fileBytes: ArrayBuffer | null = null;
	return {
		count: ome.planeSizeC,
		current: at.c,
		names: Array.from(ome.channels || [], channel => channel?.name || undefined),
		colors: Array.from(ome.channels || [], channel => channel?.colorCss || undefined),
		position: `z${at.z}|t${at.t}|level${Math.max(0, level)}${tiff.projection ? `|${tiff.projection.axis}-${tiff.projection.method}` : ''}`,
		missing: c => pageOf(c) === null ? omeMissingPlaneMessage(ome, 'C', { ...at, c }) : null,
		async decode(c, signal) {
			signal?.throwIfAborted();
			const page = pageOf(c)!;
			const shown = tiff.rawTiffData;
			// The visible page is already decoded; re-decoding it would be
			// pure waste on every navigation.
			if (page === tiff.pageIndex && shown?.data) {
				return { data: shown.data, width: shown.ifd.width, height: shown.ifd.height, channels: shown.ifd.t277 || 1 };
			}
			// The open file's other pages decode from their own strips, with
			// no second read of the file and no copy of it for the worker.
			const stored = await tiff.decodeStoredPage(page, signal);
			signal?.throwIfAborted();
			if (stored) { return stored; }
			if (!fileBytes) {
				fileBytes = await (await fetchSource(src, signal)).arrayBuffer();
				signal?.throwIfAborted();
			}
			// The visible page may have been decoded without the worker.
			if (!worker.canDecode('tiff')) { await worker.start(); signal?.throwIfAborted(); }
			const pending = worker.decode('tiff', fileBytes, { pageIndex: page, returnSource: true });
			fileBytes = null;
			const result = pending ? await pending : null;
			signal?.throwIfAborted();
			if (result?.sourceBuffer?.byteLength) { fileBytes = result.sourceBuffer; }
			if (result?.ok && result.result?.data) { return result.result; }
			console.warn('[Channels] Decode of channel page failed', page, result?.error);
			return null;
		},
	};
}
