/**
 * Reads what a file holds besides its picture: the list, texts, rows of
 * tables and columns. Rust (`formats/contents.rs`, in the codec module) says
 * which bytes it needs, so a table of gigabytes costs the rows on screen.
 */
import type { DecodeWorkerLike } from '../decode-worker-client.js';
import { DecoderVerdict, RangedFile } from '../ranged-source.js';
import { gunzipNative } from '../gunzip.js';
import { fetchSource } from '../selected-file.js';
import type { ContentsList, MarkPlace, TableRows } from './contents-types.js';

/** Largest file read whole when its host answers no range requests. */
const WHOLE_FILE_MAX_BYTES = 512 * 1024 * 1024;

interface Answer { contents: unknown, numbers: Float64Array, bytes: Uint8Array }

async function wholeFile(src: string, signal: AbortSignal): Promise<ArrayBuffer> {
	const response = await fetchSource(src, signal);
	const length = Number(response.headers.get('content-length'));
	if (!response.ok || length > WHOLE_FILE_MAX_BYTES) {
		void response.body?.cancel().catch((): void => undefined);
		throw new Error(response.ok ? 'The file is too large to read whole' : `The file could not be read (${response.status})`);
	}
	return response.arrayBuffer();
}

export class ContentsReader {
	private file: Promise<RangedFile> | null = null;
	private readonly controller = new AbortController();

	constructor(private readonly src: string, private readonly worker: DecodeWorkerLike) { }

	/** Stop reading; every request still under way rejects. */
	dispose(): void { this.controller.abort(); }

	private async open(): Promise<RangedFile> {
		const { signal } = this.controller;
		const ranged = await RangedFile.openContents(this.src, signal);
		if (ranged && !ranged.isGzip) { return ranged; }
		const buffer = await wholeFile(this.src, signal);
		return RangedFile.ofBuffer(await gunzipNative(buffer) ?? buffer, true);
	}

	private async ask(request: Record<string, unknown>, keep = true): Promise<Answer> {
		this.file ??= this.open();
		this.file.catch(() => { this.file = null; });
		const file = await this.file;
		await this.worker.start();
		try {
			return await file.decode(this.worker, 'contents', request, this.controller.signal, keep) as Answer;
		} catch (error) {
			throw error instanceof DecoderVerdict ? new Error(error.message.replace(/^Error: /, '')) : error;
		}
	}

	async list(): Promise<ContentsList> {
		return (await this.ask({ op: 'list' })).contents as ContentsList;
	}

	async text(id: string): Promise<string> {
		return ((await this.ask({ op: 'text', id }, false)).contents as { text: string }).text;
	}

	/** The bytes of an embedded file. */
	async embedded(id: string): Promise<Uint8Array> {
		return (await this.ask({ op: 'file', id }, false)).bytes;
	}

	async rows(id: string, first: number, count: number): Promise<TableRows> {
		return (await this.ask({ op: 'table', id, first, count })).contents as TableRows;
	}

	/** One number per row of a column, or the values in the cell of `row`. */
	async column(id: string, column: number, total: number, row?: number): Promise<Float64Array> {
		if (row !== undefined) { return (await this.ask({ op: 'column', id, column, row, count: 1 })).numbers; }
		return this.inParts(total, 1, (first, count) => ({ op: 'column', id, column, first, count }));
	}

	/** `x, y` of each row in the picture `picture`, from its left and top edge. */
	marks(id: string, place: MarkPlace, picture: string, total: number): Promise<Float64Array> {
		const origin = place.unit === 'sky' ? {} : { origin: place.unit === 'from-1' ? 1 : 0 };
		return this.inParts(total, 2, (first, count) => ({ op: 'marks', id, picture, x: place.x, y: place.y, ...origin, first, count }));
	}

	/** A request that may answer for fewer rows than it was asked for, repeated until all are there. */
	private async inParts(total: number, width: number, request: (first: number, count: number) => Record<string, unknown>): Promise<Float64Array> {
		const numbers = new Float64Array(total * width);
		for (let first = 0; first < total;) {
			const part = (await this.ask(request(first, total - first))).numbers;
			if (part.length < width) { return numbers.slice(0, first * width); }
			numbers.set(part, first * width);
			first += Math.floor(part.length / width);
		}
		return numbers;
	}
}
