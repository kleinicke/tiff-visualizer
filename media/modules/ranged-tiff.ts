"use strict";

import { parsePageDirectory, type TiffPageEntry } from './tiff-pages.js';
import { HEADER_BLOCK, MemoryByteSource, type CachedByteSource, type Slice, type TiffByteSource } from './tiff-byte-source.js';

interface IndexTable { tag: number; count: number; offset: number; itemBytes: number }

/** What `remote_tiff_ifd` says about one directory. */
interface DirectoryPlan {
	length: number;
	nextOffset: number;
	planes: number;
	tables: IndexTable[];
	values: Slice[];
	subIfds: { count: number, offset: number, itemBytes: number } | null;
	/** The Orientation tag: how a decoded page is turned and mirrored. */
	orientation: number;
	/** Old-style JPEG: tags point at pieces of the image outside the block index. */
	scattered: boolean;
	/** Width, height, samples, bits, photometric, subfile type, tile size, rows per strip, SubIFDs. */
	facts: number[];
}

interface Page {
	offset: number;
	ifd: Uint8Array;
	plan: DirectoryPlan;
	parent: number;
	/** For a plane of a stack behind a single directory: where its strips stand. */
	plane?: { offset: number, bytes: number, stripBytes: number };
}

export interface Rect { x: number; y: number; width: number; height: number }

/** The payload of the rebuilt TIFF, without a second copy of the pixels. */
export interface TiffPageSource {
	header: Uint8Array<ArrayBuffer>;
	total: number;
	read(offset: number, length: number): Promise<ArrayBuffer>;
}

interface PageRead {
	direct?: TiffPageSource;
	assemble(): Promise<TiffPart>;
}

/** A TIFF of its own with the blocks around a rectangle of one page. */
export interface TiffPart extends Rect {
	bytes: Uint8Array<ArrayBuffer>;
	/** A rebuilt page stores the directory, values and block index before the pixels. */
	header?: Uint8Array<ArrayBuffer>;
}

const MAX_DIRECTORIES = 4096;
/** More levels than this below one page is a damaged file, not a pyramid. */
const MAX_LEVELS = 64;
/** Directories that are requested before their predecessors have been read. */
const READ_AHEAD = 8;
/** Neighbouring blocks are read together across a gap of this many bytes. */
const MERGE_GAP = 4 * 1024;
const MERGE_BYTES = 4 * 1024 * 1024;
/** Blocks of directory bytes `moveTo` hands over at most (8 MB). */
const MOVED_BLOCKS = 512;

/** A rectangle of a page as it is shown, in the pixels the file stores. */
function toStored({ x, y, width, height }: Rect, orientation: number, stored: { width: number, height: number }): Rect {
	const turned = orientation >= 5 ? { x: y, y: x, width: height, height: width } : { x, y, width, height };
	return mirror(turned, orientation, stored);
}

/** The opposite of `toStored`. */
function toShown(rect: Rect, orientation: number, stored: { width: number, height: number }): Rect {
	const { x, y, width, height } = mirror(rect, orientation, stored);
	return orientation >= 5 ? { x: y, y: x, width: height, height: width } : { x, y, width, height };
}

function mirror({ x, y, width, height }: Rect, orientation: number, stored: { width: number, height: number }): Rect {
	return {
		x: [2, 3, 7, 8].includes(orientation) ? stored.width - x - width : x,
		y: [3, 4, 6, 7].includes(orientation) ? stored.height - y - height : y,
		width, height,
	};
}

/** Join byte ranges that (nearly) touch, so that a row of tiles is one request. */
export function mergeSlices(slices: Slice[]): { offset: number, length: number, members: number[] }[] {
	const order = slices.map((_, index) => index).sort((a, b) => slices[a].offset - slices[b].offset);
	const merged: { offset: number, length: number, members: number[] }[] = [];
	for (const index of order) {
		const { offset, length } = slices[index];
		const last = merged[merged.length - 1];
		const end = last ? last.offset + last.length : 0;
		if (last && offset - end <= MERGE_GAP && offset + length - last.offset <= MERGE_BYTES) {
			last.length = Math.max(last.length, offset + length - last.offset);
			last.members.push(index);
		} else {
			merged.push({ offset, length, members: [index] });
		}
	}
	return merged;
}

/**
 * A TIFF read in ranges: its directories at once, its pixel data block by
 * block. This class only moves bytes. Rust reads the directories, relates the
 * pages to each other and writes the header of the small TIFF that carries the
 * requested blocks, which the ordinary decoders then open.
 */
export class RangedTiff {
	/** Pages in file order, then levels that are stored as SubIFDs. Sizes are those of the turned page. */
	readonly pageDirectory: TiffPageEntry[];
	/** The same with the sizes the file stores. */
	private readonly stored: TiffPageEntry[];
	/** Images of the main chain; `pageDirectory` may hold SubIFDs after them. */
	readonly chainLength: number;

	private constructor(
		private source: TiffByteSource,
		private readonly wasm: any,
		private readonly fileHeader: Uint8Array,
		private readonly littleEndian: boolean,
		private readonly pages: Page[],
	) {
		this.chainLength = pages.filter(page => page.parent < 0).length;
		this.stored = parsePageDirectory(wasm.remote_tiff_page_directory(
			Float64Array.from(pages.flatMap(page => [...page.plan.facts, page.parent]))));
		this.pageDirectory = this.stored.map((entry, index) => {
			const orientation = pages[index].plan.orientation;
			return orientation >= 5 && orientation <= 8
				? { ...entry, width: entry.height, height: entry.width, blockWidth: entry.blockHeight, blockHeight: entry.blockWidth } : entry;
		});
	}

	/** Bytes of the file, once the source knows. */
	get fileSize(): number | null { return this.source.fileSize; }

	static async open(source: TiffByteSource, wasm: any, signal?: AbortSignal): Promise<RangedTiff> {
		const header = new Uint8Array(await source.header(0, 16, signal));
		const layout = JSON.parse(wasm.remote_tiff_header(header));
		const readPage = async (offset: number, parent: number): Promise<Page> => {
			let data = new Uint8Array(await source.header(offset, 8, signal));
			let plan = JSON.parse(wasm.remote_tiff_ifd(header, data, offset));
			if (data.length < plan.length) {
				data = new Uint8Array(await source.header(offset, plan.length, signal));
				plan = JSON.parse(wasm.remote_tiff_ifd(header, data, offset));
			}
			if (!plan.tables) { throw new Error('Truncated TIFF directory'); }
			return { offset, ifd: data, plan, parent };
		};
		const pages: Page[] = [];
		const visited = new Set<number>();
		let previous = 0, distance = 0;
		for (let offset = layout.firstOffset; offset;) {
			signal?.throwIfAborted();
			// Pages of one size stand at equal distances: read ahead.
			if (distance > HEADER_BLOCK && offset - previous === distance) {
				for (let ahead = 1; ahead <= READ_AHEAD; ahead++) {
					void source.header(offset + ahead * distance, 8, signal).catch((): void => undefined);
				}
			}
			distance = offset - previous;
			previous = offset;
			if (visited.has(offset) || pages.length >= MAX_DIRECTORIES) { throw new Error('Invalid TIFF directory chain'); }
			visited.add(offset);
			const page = await readPage(offset, -1);
			pages.push(page);
			offset = page.plan.nextOffset;
		}
		// Levels of a pyramidal OME-TIFF hang off their page instead of standing
		// in the chain. A SubIFD can also be another image, such as the raw data
		// behind a camera's thumbnail; only smaller ones marked as reduced count.
		const nested = await Promise.all(pages.map(async ({ plan }, parent) => {
			if (!plan.subIfds?.count || plan.subIfds.count > MAX_LEVELS || ![4, 8].includes(plan.subIfds.itemBytes)) { return []; }
			try {
				const { offset, count, itemBytes } = plan.subIfds;
				const offsets = wasm.remote_tiff_index_values(
					new Uint8Array(await source.header(offset, count * itemBytes, signal)), itemBytes, layout.littleEndian) as Float64Array;
				const levels = await Promise.all(Array.from(offsets, at => readPage(at, parent)));
				return levels.every(level => (level.plan.facts[5] & 1) === 1 && level.plan.facts[0] < plan.facts[0]) ? levels : [];
			} catch (error) {
				signal?.throwIfAborted();
				console.warn('[RangedTIFF] SubIFDs could not be read:', error);
				return [];
			}
		}));
		console.log(`[RangedTIFF] Read ${pages.length} pages and ${nested.flat().length} nested levels`);
		const tiff = new RangedTiff(source, wasm, header, layout.littleEndian, [...pages, ...nested.flat()]);
		if (tiff.pages.length > 1) { return tiff; }
		const planes = await tiff.planesBehindPage(signal);
		return planes.length > 1 ? new RangedTiff(source, wasm, header, layout.littleEndian, planes) : tiff;
	}

	/** The planes of a stack that has a directory for the first one only, as ImageJ writes large ones. */
	private async planesBehindPage(signal?: AbortSignal): Promise<Page[]> {
		const [page] = this.pages;
		const size = this.source.fileSize;
		const index = (tag: number) => page.plan.tables.find(table => table.tag === tag);
		if (!size || !index(273) || !index(279)) { return []; }
		const stack: Float64Array = this.wasm.remote_tiff_stack_planes(this.fileHeader, page.ifd, await this.values(page, signal));
		if (!stack.length) { return []; }
		const [offsets, counts] = await Promise.all([273, 279].map(async tag => {
			const { offset, count, itemBytes } = index(tag)!;
			return this.wasm.remote_tiff_index_values(
				new Uint8Array(await this.source.header(offset, count * itemBytes, signal)), itemBytes, this.littleEndian) as Float64Array;
		}));
		const held: number = this.wasm.remote_tiff_stack_planes_held(stack, offsets, counts, size);
		const [, stripBytes, bytes] = stack;
		return Array.from({ length: held }, (_, plane) => ({ ...page, plane: { offset: offsets[0] + plane * bytes, bytes, stripBytes } }));
	}

	/** The page with the mask of page `index` at the same size, or null. */
	maskOf(index: number): number | null {
		const page = this.pageDirectory[index];
		if (!page || page.kind === 'mask') { return null; }
		const owner = page.kind === 'overview' ? page.parent : page.index;
		const turn = (at: number) => this.pages[at].plan.orientation || 1;
		return this.pageDirectory.find(entry => entry.kind === 'mask' && entry.parent === owner && entry.samplesPerPixel === 1
			&& entry.width === page.width && entry.height === page.height && turn(entry.index) === turn(index))?.index ?? null;
	}

	get inMemory(): boolean { return this.source instanceof MemoryByteSource; }

	/** Go on reading from `file`, which holds the same bytes, and hand it the directories. */
	async moveTo(file: CachedByteSource): Promise<void> {
		const starts = new Set<number>([0]);
		for (const { plan } of this.pages) {
			const tables = plan.tables.map(({ offset, count, itemBytes }) => ({ offset, length: count * itemBytes }));
			for (const { offset, length } of [...plan.values, ...tables]) {
				for (let at = offset - offset % HEADER_BLOCK; at < offset + length && starts.size < MOVED_BLOCKS; at += HEADER_BLOCK) { starts.add(at); }
			}
		}
		for (const start of starts) { file.seed(start, await this.source.header(start, HEADER_BLOCK)); }
		this.source = file;
	}

	/** Load whose cancellation ends reads shared between views. */
	setLoadSignal(signal?: AbortSignal): void { this.source.setLoadSignal?.(signal); }
	close(): Promise<void> { return this.source.close(); }

	private page(index: number): Page {
		const page = this.pages[index];
		if (!page) { throw new Error(`TIFF page index ${index} is out of range (page count: ${this.pages.length})`); }
		return page;
	}

	/** The values a directory stores outside itself, joined as Rust expects them. */
	private async values(page: Page, signal?: AbortSignal): Promise<Uint8Array> {
		const parts = await Promise.all(page.plan.values.map(async ({ offset, length }) => {
			const part = new Uint8Array(await this.source.header(offset, length, signal));
			if (part.length !== length) { throw new Error('Truncated TIFF directory value'); }
			return part;
		}));
		const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
		let at = 0;
		for (const part of parts) { joined.set(part, at); at += part.length; }
		return joined;
	}

	/** Tags, map position and layout of a page. A level is described with the page it reduces. */
	async metadata(index: number, signal?: AbortSignal): Promise<{ allTagsJson: string, omeXml: string, geoJson: string }> {
		const page = this.page(index);
		const entry = this.pageDirectory[index];
		const parent = entry?.kind === 'overview' && entry.parent !== null ? this.pages[entry.parent] : null;
		const empty = new Uint8Array(0);
		const [parentValues, values] = await Promise.all([
			parent ? this.values(parent, signal) : empty, this.values(page, signal),
		]);
		const file = this.wasm.remote_tiff_metadata_file(this.fileHeader, parent?.ifd ?? empty, parentValues, page.ifd, values);
		const tags = this.wasm.tiff_strip_metadata_page(file, parent ? 1 : 0);
		try {
			// The block index is read in parts as the view needs it.
			const listed = JSON.parse(tags.all_tags_json).map((tag: { tag: number | null, value: string }) => {
				const table = page.plan.tables.find(entry => entry.tag === tag.tag);
				return table ? { ...tag, value: `${table.count} values, not read in full` } : tag;
			});
			return { allTagsJson: JSON.stringify(listed), omeXml: tags.ome_xml, geoJson: tags.geo_json };
		} finally { tags.free(); }
	}

	/**
	 * Read the blocks of a page that touch `shown`, or the whole page. The
	 * result covers whole blocks; its position is in pixels of the page.
	 */
	async read(index: number, shown: Rect | null, signal?: AbortSignal): Promise<TiffPart> {
		return (await this.prepare(index, shown, signal)).assemble();
	}

	/** Inspect the block index without reading the pixels. The caller may use
	 * the source ranges directly or ask for an independent TIFF of the page. */
	async prepare(index: number, shown: Rect | null, signal?: AbortSignal): Promise<PageRead> {
		const page = this.page(index);
		const { width, height, blockWidth, blockHeight } = this.stored[index];
		const { orientation } = page.plan;
		if (page.plan.scattered && this.source.fileSize) {
			const length = this.source.fileSize;
			return { assemble: () => this.wholeFile(page, length, signal) };
		}
		const rect = shown && toStored(shown, orientation, { width, height });
		const column = rect ? Math.floor(rect.x / blockWidth) : 0;
		const row = rect ? Math.floor(rect.y / blockHeight) : 0;
		const across = Math.ceil(width / blockWidth);
		const down = Math.ceil(height / blockHeight);
		const columns = rect ? Math.min(across, Math.ceil((rect.x + rect.width) / blockWidth)) - column : across;
		const rows = rect ? Math.min(down, Math.ceil((rect.y + rect.height) / blockHeight)) - row : down;
		if (!(columns > 0 && rows > 0 && column >= 0 && row >= 0)) { throw new Error('TIFF region is outside the page'); }

		const table = (tags: number[]) => {
			const found = page.plan.tables.find(entry => tags.includes(entry.tag));
			if (!found) { throw new Error('TIFF page has no block index'); }
			return found;
		};
		const planeStrips = ({ offset, bytes, stripBytes }: NonNullable<Page['plane']>) => {
			const starts = Float64Array.from({ length: rows }, (_, i) => (row + i) * stripBytes);
			return { offsets: starts.map(start => offset + start), counts: starts.map(start => Math.min(stripBytes, bytes - start)) };
		};
		const strips = page.plane && planeStrips(page.plane);
		const [offsets, counts, values] = await Promise.all([
			strips ? strips.offsets
				: this.index(table([273, 324]), { column, row, columns, rows, across, down, planes: page.plan.planes }, signal),
			strips ? strips.counts
				: this.index(table([279, 325]), { column, row, columns, rows, across, down, planes: page.plan.planes }, signal),
			this.values(page, signal),
		]);
		signal?.throwIfAborted();
		const head: Uint8Array<ArrayBuffer> = this.wasm.remote_tiff_page_head(this.fileHeader, page.ifd, values,
			Uint32Array.of(column, row, columns, rows), counts);
		// A direct read is possible only when the physical blocks have exactly
		// the same order and spacing as their offsets in the rebuilt directory.
		let contiguous = !shown;
		let total = head.length;
		const origin = offsets[0] - head.length;
		for (let block = 0; block < counts.length; block++) {
			if (!counts[block] || offsets[block] !== total + origin) { contiguous = false; }
			total += counts[block];
		}
		const direct = contiguous && total - head.length >= 8 * 1024 * 1024
			? this.pageSource(head, total, origin, signal) : undefined;

		const assemble = async () => {
			const bytes = new Uint8Array(total);
			bytes.set(head);
			// A block that a sparse file never wrote has no bytes to ask for.
			const slices: Slice[] = [];
			const targets: number[] = [];
			let at = head.length;
			counts.forEach((length, block) => {
				if (length) { slices.push({ offset: offsets[block], length }); targets.push(at); at += length; }
			});
			await Promise.all(mergeSlices(slices).map(async request => {
				const [data] = await this.source.fetch([request], signal);
				const part = new Uint8Array(data);
				if (part.length !== request.length) { throw new Error('the TIFF image data ends early'); }
				for (const member of request.members) {
					const start = slices[member].offset - request.offset;
					bytes.set(part.subarray(start, start + slices[member].length), targets[member]);
				}
			}));
			const x = column * blockWidth, y = row * blockHeight;
			const part = { x, y, width: Math.min(width - x, columns * blockWidth), height: Math.min(height - y, rows * blockHeight) };
			return { bytes, header: bytes.subarray(0, head.length), ...toShown(part, orientation, { width, height }) };
		};
		return { direct, assemble };
	}

	private pageSource(header: Uint8Array<ArrayBuffer>, total: number, origin: number, signal?: AbortSignal): TiffPageSource {
		return {
			header, total,
			read: async (start, length) => {
				signal?.throwIfAborted();
				if (start < header.length || length <= 0 || start + length > total) { throw new RangeError('Outside the TIFF page'); }
				const pushed = start === header.length && start + length === total
					? this.source.pushRaster?.(start + origin, length, signal) : null;
				const buffer = pushed ? await pushed : (await this.source.fetch([{ offset: start + origin, length }], signal))[0];
				if (buffer.byteLength !== length) { throw new Error('the TIFF image data ends early'); }
				signal?.throwIfAborted();
				return buffer;
			},
		};
	}

	/** The complete file, with the page as its first one. */
	private async wholeFile(page: Page, length: number, signal?: AbortSignal): Promise<TiffPart> {
		const [data] = await this.source.fetch([{ offset: 0, length }], signal);
		const bytes = new Uint8Array(data).slice();
		if (bytes.length !== length) { throw new Error('the TIFF image data ends early'); }
		new DataView(bytes.buffer).setUint32(4, page.offset, this.littleEndian);
		const { width, height } = this.pageDirectory[this.pages.indexOf(page)];
		return { bytes, x: 0, y: 0, width, height };
	}

	/** Entries of a block index for a window, row by row and plane by plane. */
	private async index(table: IndexTable, window: { column: number, row: number, columns: number, rows: number, across: number, down: number, planes: number },
		signal?: AbortSignal): Promise<Float64Array> {
		const { column, row, columns, rows, across, down, planes } = window;
		const result = new Float64Array(columns * rows * planes);
		// Full rows follow each other in the index and are one read.
		const [runs, perRun] = columns === across ? [1, columns * rows] : [rows, columns];
		await Promise.all(Array.from({ length: runs * planes }, async (_, i) => {
			const plane = Math.floor(i / runs);
			const first = plane * across * down + (row + i % runs) * across + column;
			if (first + perRun > table.count) { throw new Error('TIFF block index out of bounds'); }
			const length = perRun * table.itemBytes;
			const bytes = new Uint8Array(await this.source.header(table.offset + first * table.itemBytes, length, signal));
			if (bytes.length !== length) { throw new Error('Truncated TIFF block index'); }
			result.set(this.wasm.remote_tiff_index_values(bytes, table.itemBytes, this.littleEndian), i * perRun);
		}));
		return result;
	}
}
