"use strict";

/**
 * What a TIFF's images ARE, as opposed to how many there are.
 *
 * The Rust decoder classifies the IFD chain (see
 * `crates/image-decoders/src/formats/tiff/pages.rs`, which is where the
 * NewSubfileType reading lives and the only place it should live). This module
 * is the consumer side: parse that JSON, and answer the two questions the UI
 * asks of it — "is this a pyramid or a stack of pages?" and "which entry do I
 * decode for a given zoom?".
 *
 * The distinction matters because a pyramid's later images are the SAME data,
 * downsampled. Anything that reports values — pixel inspection, statistics,
 * measurement, export — must read the full-resolution page, never a level that
 * was chosen for display speed.
 */

import { CANVAS_SAFE_AXIS } from './canvas-limits.js';
import { omeCoordinatesToIfd, omeIfdToCoordinates, type OmeMetadata } from './ome-tiff.js';

export type TiffPageKind = 'image' | 'overview' | 'mask';

export interface TiffPageEntry {
	/** In-memory overview; never pass this entry to a TIFF page decoder. */
	generated?: boolean;
	/** A generated overview of a black-and-white scan. */
	lineArt?: boolean;
	/** Display-only detail, synthesized from this real source page. */
	sourceIndex?: number;
	/** Use this intermediate fax grid only when the preferred tiles exceed the cache. */
	cacheFallback?: boolean;
	/** Index in the IFD chain — what `decode_tiff_page` takes. */
	index: number;
	width: number;
	height: number;
	samplesPerPixel: number;
	subfileType: number;
	kind: TiffPageKind;
	/** For an overview or mask, the page it belongs to. */
	parent: number | null;
	/** Linear downsample factor against the parent (2 = half size). */
	reduction: number;
	/** Overviews hung off tag 330, counted but not yet selectable. */
	subIfdCount: number;
	/**
	 * The smallest independently decodable unit of this level — a tile, or the
	 * full width by RowsPerStrip. A region read costs whole blocks, so this is
	 * what a requested rectangle snaps to.
	 */
	blockWidth: number;
	blockHeight: number;
}

export function parsePageDirectory(json: string | undefined | null): TiffPageEntry[] {
	if (!json) { return []; }
	let parsed: unknown;
	try { parsed = JSON.parse(json); } catch { return []; }
	if (!Array.isArray(parsed)) { return []; }
	return parsed
		.filter((entry): entry is Record<string, any> => !!entry && typeof entry === 'object')
		.map(entry => ({
			index: Number(entry.index) || 0,
			...(entry.generated === true ? { generated: true } : {}),
			...(entry.lineArt === true ? { lineArt: true } : {}),
			width: Number(entry.width) || 0,
			height: Number(entry.height) || 0,
			samplesPerPixel: Number(entry.samplesPerPixel) || 1,
			subfileType: Number(entry.subfileType) || 0,
			kind: (entry.kind === 'overview' || entry.kind === 'mask') ? entry.kind : 'image',
			parent: entry.parent === null || entry.parent === undefined ? null : Number(entry.parent),
			reduction: Math.max(1, Number(entry.reduction) || 1),
			subIfdCount: Number(entry.subIfdCount) || 0,
			blockWidth: Math.max(1, Number(entry.blockWidth) || Number(entry.width) || 1),
			blockHeight: Math.max(1, Number(entry.blockHeight) || Number(entry.height) || 1),
		}));
}

/** The entries that are pages in their own right, in chain order. */
export function imagePages(directory: TiffPageEntry[]): TiffPageEntry[] {
	return Array.isArray(directory) ? directory.filter(entry => entry.kind === 'image') : [];
}

/**
 * The resolution levels available for one page: the page itself first, then
 * its overviews largest-first. A file with no overviews yields just the page,
 * which lets callers treat "no pyramid" as the one-level case rather than a
 * separate branch.
 */
export function levelsForPage(directory: TiffPageEntry[], pageIndex: number): TiffPageEntry[] {
	if (!Array.isArray(directory)) { return []; }
	const page = directory.find(entry => entry.index === pageIndex && entry.kind === 'image');
	if (!page) { return []; }
	const overviews = directory
		.filter(entry => entry.kind === 'overview' && entry.parent === page.index)
		.sort((a, b) => b.width - a.width || b.height - a.height);
	return [page, ...overviews];
}

/**
 * The page an IFD belongs to: itself when it is a page, its parent when it is
 * an overview or a mask. Lets the UI answer "which image am I looking at?"
 * without caring which level is currently decoded.
 */
export function pageOwningIfd(directory: TiffPageEntry[], ifdIndex: number): number {
	if (!Array.isArray(directory)) { return ifdIndex; }
	const entry = directory.find(item => item.index === ifdIndex);
	if (!entry) { return ifdIndex; }
	return entry.kind === 'image' ? entry.index : (entry.parent ?? entry.index);
}

/** The full-resolution page a pyramid level reduces, or null for any other IFD. */
export function overviewParent(directory: TiffPageEntry[], ifdIndex: number): number | null {
	const entry = Array.isArray(directory) ? directory.find(item => item.index === ifdIndex) : undefined;
	return entry?.kind === 'overview' ? entry.parent : null;
}

/** Whether this file stores any page at more than one resolution. */
export function isPyramidal(directory: TiffPageEntry[]): boolean {
	// Callers reach for this on a processor that may not have opened a TIFF at
	// all, so an absent directory is a legitimate "no", not a programming error.
	return Array.isArray(directory) && directory.some(entry => entry.kind === 'overview');
}

/**
 * Pick the smallest level whose pixels still cover `displayWidth` on screen.
 *
 * Decoding a level below the display size would show interpolated pixels the
 * file did not contain, so the rule is one-directional: never choose a level
 * coarser than what is being displayed. `oversample` guards the boundary —
 * at 1.0 a window one pixel wider than a level forces the level above it,
 * which thrashes on a slow drag.
 *
 * Returns the full-resolution page when nothing smaller qualifies, and null
 * when the page is not in the directory at all.
 */
export function levelForDisplayWidth(
	directory: TiffPageEntry[],
	pageIndex: number,
	displayWidth: number,
	oversample = 1.0,
): TiffPageEntry | null {
	return levelForDisplaySize(levelsForPage(directory, pageIndex), displayWidth * oversample, 0);
}

/** At zoom time both dimensions are known. Several portrait levels can have the same rounded width. */
export function levelForDisplaySize(
	levels: readonly TiffPageEntry[],
	displayWidth: number,
	displayHeight: number,
): TiffPageEntry | null {
	if (levels.length === 0) { return null; }
	if (!Number.isFinite(displayWidth) || displayWidth <= 0) { return levels[0]; }
	// Levels descend from full resolution. Keep the cheapest one covering both axes.
	let chosen = levels[0];
	for (const level of levels) {
		if (!level.cacheFallback && level.width >= displayWidth && level.height >= displayHeight) { chosen = level; }
	}
	return chosen;
}

/**
 * Beyond this many pixels, a full-resolution decode is slow enough to notice
 * and is skipped in favour of a level that matches the window.
 *
 * The number is a judgement, not a measurement of one machine: a 120-megapixel
 * Sentinel-2 band takes about four seconds to decode and draw, a 30-megapixel
 * one about one. Below the threshold the wait is not worth trading real values
 * for, above it the reader is looking at a fit-to-window view where a matched
 * level is visually identical anyway.
 */
export const FULL_RESOLUTION_PIXEL_BUDGET = 40_000_000;
/** Above this size the viewer uses a stable overview plus streamed viewport tiles. */
export const LARGE_PYRAMID_SCENE_THRESHOLD = 50_000_000;

/**
 * The level to decode when a pyramidal file is FIRST opened.
 *
 * Two things are true at once, and this is where they are reconciled. At
 * fit-to-window a level matched to the window is VISUALLY identical to full
 * resolution, so decoding the whole 10980x10980 band to draw 900 pixels of it
 * is waste the reader feels as a four-second wait. But the values under the
 * cursor come from whatever was decoded, so a reduced level is an approximate
 * readout — which is not something to do behind someone's back.
 *
 * So: full resolution whenever it is displayable AND cheap enough that nobody
 * waits for it. Past `FULL_RESOLUTION_PIXEL_BUDGET`, or when it cannot be
 * displayed at all, take the level that matches the window — and the caller is
 * expected to SAY so, both in the log and in the pixel readout. Zooming in
 * then refines back towards full resolution, which is where the missing detail
 * would actually become visible.
 *
 * Returns null when the page has no levels at all.
 */
export function chooseOpenLevel(
	directory: TiffPageEntry[],
	pageIndex: number,
	displayWidth: number,
	canDisplay: (width: number, height: number) => boolean,
	oversample = 1,
	pixelBudget = FULL_RESOLUTION_PIXEL_BUDGET,
): TiffPageEntry | null {
	const levels = levelsForPage(directory, pageIndex);
	if (levels.length === 0) { return null; }
	const full = levels[0];
	if (canDisplay(full.width, full.height) && full.width * full.height <= pixelBudget) {
		return full;
	}

	const wanted = levelForDisplayWidth(directory, pageIndex, displayWidth, oversample) ?? full;
	// Walk down from the window-sized choice until something is displayable;
	// levels descend in size, so this stops at the largest one that works.
	const startIndex = Math.max(0, levels.indexOf(wanted));
	for (const level of levels.slice(startIndex)) {
		if (canDisplay(level.width, level.height)) { return level; }
	}
	return null;
}

/**
 * A range-backed COG can establish context from its cheapest complete overview
 * and stream the window-matched blocks next. Local files keep `chooseOpenLevel`
 * because their bytes are already resident and a second-stage read saves no IO.
 */
export function chooseRemoteOpenLevel(
	directory: TiffPageEntry[],
	pageIndex: number,
	displayWidth: number,
	canDisplay: (width: number, height: number) => boolean,
	pixelBudget = FULL_RESOLUTION_PIXEL_BUDGET,
): TiffPageEntry | null {
	const ordinary = chooseOpenLevel(directory, pageIndex, displayWidth, canDisplay, 1, pixelBudget);
	const levels = levelsForPage(directory, pageIndex);
	const full = levels[0];
	if (!full || full.width * full.height <= LARGE_PYRAMID_SCENE_THRESHOLD) { return ordinary; }
	return [...levels].reverse().find(level => canDisplay(level.width, level.height)) || ordinary;
}

/**
 * What the display side tells the decoder about the view it is opening into.
 *
 * Plain numbers, because the decision is made in the decode worker — where the
 * bytes and the decoder already are — and a "can this be drawn?" predicate
 * cannot cross that boundary. The main thread measures the limits once (it has
 * the canvas) and sends the answers.
 */
export interface TiffLevelHint {
	/** Device pixels the image will span at fit-to-window. */
	displayWidth: number;
	/** Largest canvas axis this browser accepts. */
	maxAxis: number;
	/** Largest canvas area, in pixels. */
	maxArea: number;
	/** Largest ImageData backing store, in bytes. */
	maxBytes: number;
	/** Past this many pixels, full resolution is not decoded on open. */
	pixelBudget: number;
}

/** Samples that `spreadBlocks` may name in all, so that huge blocks stay few. */
const SPREAD_SAMPLE_LIMIT = 16_000_000;

/** About nine stored blocks spread evenly over a page, to judge its values by. */
export function spreadBlocks(page: Pick<TiffPageEntry, 'width' | 'height' | 'blockWidth' | 'blockHeight' | 'samplesPerPixel'>): DisplayBlock[] {
	const blockWidth = Math.min(page.blockWidth || page.width, page.width);
	const blockHeight = Math.min(page.blockHeight || page.height, page.height);
	const across = Math.ceil(page.width / blockWidth);
	const down = Math.ceil(page.height / blockHeight);
	const limit = Math.max(1, Math.min(9, Math.floor(SPREAD_SAMPLE_LIMIT / (blockWidth * blockHeight * Math.max(1, page.samplesPerPixel)))));
	const columns = Math.min(across, limit < 9 ? Math.max(1, Math.floor(Math.sqrt(limit))) : 3);
	const rows = Math.min(down, Math.floor(limit / columns));
	const blocks: DisplayBlock[] = [];
	for (let row = 0; row < rows; row++) {
		const y = Math.floor((2 * row + 1) / (2 * rows) * down) * blockHeight;
		for (let column = 0; column < columns; column++) {
			const x = Math.floor((2 * column + 1) / (2 * columns) * across) * blockWidth;
			blocks.push({ x, y, width: Math.min(blockWidth, page.width - x), height: Math.min(blockHeight, page.height - y) });
		}
	}
	return blocks;
}

/** "Full", "1/2", "1/4" … — how a level is named in the UI and the log. */
export function levelLabel(level: TiffPageEntry): string {
	const scale = level.reduction <= 1 ? 'Full' : `1/${level.reduction}`;
	return `${scale} · ${level.width}x${level.height}`;
}

/** Stored strips can fit the pixel budget but be too long for a canvas to draw. */
export function scenePageDirectory(directory: TiffPageEntry[], fileBacked = false): TiffPageEntry[] {
	const levels = withGeneratedLevels(directory, fileBacked);
	// Split only the display grid. The decoder still needs the file's block sizes.
	const oversized = (level: TiffPageEntry) => Math.min(level.width, level.blockWidth) > CANVAS_SAFE_AXIS
		|| Math.min(level.height, level.blockHeight) > CANVAS_SAFE_AXIS;
	// A single-level image paints into one backing canvas. Keep its native reads intact.
	if (!levels.some(oversized) || !isPyramidal(levels)) { return levels; }
	return levels.map(level => oversized(level)
		? { ...level, blockWidth: Math.min(level.blockWidth, 2048), blockHeight: Math.min(level.blockHeight, 2048) }
		: level);
}

/** Intermediate display tiles for generated previews; never decode these as TIFF IFDs. */
function withGeneratedLevels(directory: TiffPageEntry[], fileBacked: boolean): TiffPageEntry[] {
	const base = directory.find(level => level.generated);
	const source = base && directory.find(level => level.index === base.parent);
	if (!base || !source || source.blockWidth <= 0 || source.blockHeight <= 0) { return directory; }
	const stripped = source.blockWidth === source.width;
	let full = source;
	if (base.lineArt && !stripped) {
		// Fax tiles can be as small as 64x64. Group neighbouring tiles for
		// display so intermediate levels need neither thousands of canvases
		// nor a single full-resolution raster of the whole viewport.
		let { blockWidth, blockHeight } = source;
		while (blockWidth < 1024 && blockWidth < source.width && 2 * blockWidth * blockHeight <= 1_048_576) { blockWidth *= 2; }
		while (blockHeight < 1024 && blockHeight < source.height && 2 * blockWidth * blockHeight <= 1_048_576) { blockHeight *= 2; }
		full = { ...source, blockWidth, blockHeight };
	}
	// A strip can be just one row, or an odd row count that never
	// coincides with a half-scale boundary by itself. Combine complete
	// adjacent strips to align display pixels and amortize worker dispatch.
	const detailRows = (reduction: number) => {
		let rows = full.blockHeight;
		if (stripped) {
			while (rows % reduction && 2 * rows * full.width <= 8_000_000) { rows *= 2; }
			while (rows < 64 && 2 * rows * full.width <= 1_048_576) { rows *= 2; }
		}
		return rows;
	};
	const extra: TiffPageEntry[] = [];
	for (let reduction = 2; reduction < base.reduction; reduction *= 2) {
		const rows = detailRows(reduction);
		if (rows % reduction !== 0 || (!stripped && full.blockWidth % reduction !== 0)) { continue; }
		extra.push({ ...full, index: -reduction, parent: full.index, kind: 'overview',
			generated: true, sourceIndex: full.index, reduction,
			width: Math.ceil(full.width / reduction), height: Math.ceil(full.height / reduction),
			blockWidth: Math.ceil(full.blockWidth / reduction), blockHeight: rows / reduction });
	}
	// On a 4K display, just above the overview scale, the next power
	// of two can need more than 32 MP. Fax runs can also be averaged in
	// groups of three. Align each request with both the source blocks
	// and that grid so neighbouring requests never decode the same block.
	if (base.lineArt && base.reduction % 4 === 0) {
		const reduction = 3 * base.reduction / 4;
		const span = (stored: number, grouped: number) => 3 * stored * Math.max(1, Math.round(grouped / (3 * stored)));
		const columns = stripped ? full.width : span(source.blockWidth, full.blockWidth);
		const rows = span(source.blockHeight, detailRows(base.reduction / 2));
		if (rows % reduction === 0 && (stripped || columns % reduction === 0) && columns * rows <= 8_000_000) {
			extra.push({ ...full, index: -reduction, parent: full.index, kind: 'overview',
				generated: true, sourceIndex: full.index, reduction, cacheFallback: true,
				width: Math.ceil(full.width / reduction), height: Math.ceil(full.height / reduction),
				blockWidth: Math.ceil(columns / reduction), blockHeight: rows / reduction });
		}
	}
	if (!stripped) {
		return [...directory.map(level => level === source ? full : level), ...extra];
	}
	// Smaller display columns limit offscreen samples read and rendered for
	// file-backed previews. Keep wider tiles for in-memory compressed strips
	// where decoding a missing column can require another full strip decode.
	// A 20480-wide strip otherwise exhausts 32 MP at just 1563 visible rows.
	return [...directory, ...extra].map(level =>
		level === full || level.sourceIndex !== undefined
			? { ...level, blockWidth: Math.min(fileBacked ? 1024 : 2048, level.width),
				blockHeight: level === full ? detailRows(1) : level.blockHeight } : level);
}

type DisplayBlock = { x: number, y: number, width: number, height: number };

/** Preserve centre-first row order, decoding only the span of missing columns. */
export function groupStripColumns(missing: DisplayBlock[], rawStride = 0, reduction = 1): DisplayBlock[] {
	const rows = new Map<number, DisplayBlock>();
	for (const tile of missing) {
		const row = rows.get(tile.y);
		if (!row) {
			rows.set(tile.y, { ...tile });
		} else {
			const right = Math.max(row.x + row.width, tile.x + tile.width);
			row.x = Math.min(row.x, tile.x);
			row.width = right - row.x;
		}
	}
	const ordered = [...rows.values()];
	if (!rawStride || ordered.length <= 2) { return ordered; }

	// Host-backed raw files need no decompression per strip. Keep the centre
	// request small, then amortize file opens and IPC over adjacent equal
	// spans. Bound both the strided read and the expanded float raster.
	const batches = [ordered[0]];
	rows.delete(ordered[0].y);
	const ends = new Map([...rows.values()].map(row => [row.y + row.height, row]));
	for (const row of ordered) {
		if (!rows.delete(row.y)) { continue; }
		ends.delete(row.y + row.height);
		const maxRows = Math.min(4_000_000 / (rawStride * reduction),
			524_288 / (row.width * reduction * reduction));
		const matches = (next?: DisplayBlock) => next && next.x === row.x && next.width === row.width
			&& row.height + next.height <= maxRows;
		for (;;) {
			const below = rows.get(row.y + row.height);
			const above = ends.get(row.y);
			const next = matches(below) ? below : matches(above) ? above : undefined;
			if (!next) { break; }
			rows.delete(next.y);
			ends.delete(next.y + next.height);
			row.y = Math.min(row.y, next.y);
			row.height += next.height;
		}
		batches.push(row);
	}
	return batches;
}

/**
 * A newly visible VS Code webview can still have its timers coalesced to
 * one second. Let a frame dispatch local detail once the same quiet period
 * has elapsed. Keep the timer for views where frames are suspended.
 */
export function scheduleDetailAfterGesture(delay: number, refine: () => void): () => void {
	const deadline = performance.now() + delay;
	let frame: number | undefined;
	const cancel = () => {
		window.clearTimeout(timer);
		if (frame !== undefined) { window.cancelAnimationFrame(frame); }
	};
	const run = () => {
		cancel();
		refine();
	};
	const checkFrame = () => {
		if (performance.now() >= deadline) { run(); }
		else { frame = window.requestAnimationFrame(checkFrame); }
	};
	const timer = window.setTimeout(run, delay);
	if (delay <= 32) { frame = window.requestAnimationFrame(checkFrame); }
	return cancel;
}

export interface TiffPlaneAxis {
	name: string;
	/** Position of the page on screen. */
	current: number;
	/** The page at each position; null where the file has none. */
	pages: (number | null)[];
}

/**
 * The axes along which the pages of a file are planes of one stack: Z and T as
 * its OME or ImageJ description says, or the pages themselves when they are
 * alike and hold one channel. Files with pyramid levels have none.
 */
export function tiffPlaneAxes(directory: TiffPageEntry[], ome: OmeMetadata | null, pageIndex: number, pageCount: number): TiffPlaneAxis[] {
	if (pageCount < 2 || isPyramidal(directory)) { return []; }
	if (ome) {
		const at = omeIfdToCoordinates(ome, pageIndex);
		return ([['Z', ome.sizeZ, at.z], ['T', ome.sizeT, at.t]] as const).filter(([, size]) => size > 1).map(([name, size, current]) => ({
			name, current,
			pages: Array.from({ length: size }, (_, index) => omeCoordinatesToIfd(ome, { ...at, [name.toLowerCase()]: index }, pageCount)),
		}));
	}
	const first = directory[0];
	const alike = directory.length === pageCount && directory.every(page => page.kind === 'image'
		&& page.width === first.width && page.height === first.height && page.samplesPerPixel === 1);
	return alike ? [{ name: 'Page', current: pageIndex, pages: directory.map(page => page.index) }] : [];
}
